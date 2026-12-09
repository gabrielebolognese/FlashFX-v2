// GPU harness for the B96 Scene3D content kit. Runs in headless Chrome with WebGPU (scripts/lib/headless-gpu.mjs) -
// NOT part of `npm test` (CI has no GPU); run locally:
//   node scripts/gpu-scene3d-kit.mjs   (or: npm run gpu:scene3d-kit)
//
// Every frame renders on the REAL WebGPURenderer (the offscreen one = the export / render_frame renderer) and is
// read back byte-exact. Proves:
//  1. The scene3d WGSL (now with the soft fade) compiles; the pipelines build.
//  2. The mesh pass == the CPU raster twin (core/scene3d/raycast.ts + shading.ts) on interior pixels for kit
//     scenes: the shooter template (humanoid + rifle), a shot (muzzle flash + casings in flight), an impact (rocks
//     + soft dust puffs) and extruded 3D text baked in the page by the real outlineText from the bundled font.
//  3. Pixel semantics: the flash is bright at the muzzle on its trigger frame and gone (byte-identical to no
//     flash) after its duration; a casing shows brass at its projected centre in flight and at rest; the O's
//     counter in 3D text is see-through while its ring is solid; dust puffs have soft (partial alpha) interiors;
//     a 0.5x scene at comp frame 2n matches the 1x scene at n.
//  4. Export parity: a second renderer (own device) and out-of-order scrubs give byte-identical pixels.
//  5. BYTE-IDENTICAL to the pre-batch renderer + mesh pass (pinned commit below, bundled side by side) for frames
//     without a scene and for B95 scenes without kit pieces (the WGSL soft fade multiplies by exactly 1).
//  6. UI + agent: the Inspector's Kit panel adds a humanoid, poses it (Aim), adds a rifle in its hand, fires a shot
//     at the playhead and adds 3D text; the new agent actions run through the whitelist (runAgentAction).

import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { copyFileSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bundleEntry, findChrome, makeTempDir, withHeadlessPage, ROOT } from './lib/headless-gpu.mjs';

// The last commit before B96 (B95 review): renderer.ts + scene3dRenderer.ts as they shipped with B95.
const BASELINE_COMMIT = 'd32e4b0';
const fwd = (p) => p.replace(/\\/g, '/').replace(/\/$/, '');
const ROOT_F = fwd(ROOT);

const PAGE_LIB = String.raw`
const W = 320, H = 240;
const MODULES = [];
{
  const orig = GPUDevice.prototype.createShaderModule;
  GPUDevice.prototype.createShaderModule = function (desc) { const m = orig.call(this, desc); MODULES.push({ m, code: desc.code, label: desc.label }); return m; };
}
async function readTex(device, tex, format, w = W, h = H) {
  const rb = device.createBuffer({ size: w * h * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const enc = device.createCommandEncoder();
  enc.copyTextureToBuffer({ texture: tex }, { buffer: rb, bytesPerRow: w * 4 }, [w, h]);
  device.queue.submit([enc.finish()]);
  await rb.mapAsync(GPUMapMode.READ);
  const raw = new Uint8Array(rb.getMappedRange().slice(0));
  rb.unmap(); rb.destroy();
  if (format === 'bgra8unorm') for (let i = 0; i < raw.length; i += 4) { const b = raw[i]; raw[i] = raw[i + 2]; raw[i + 2] = b; }
  return raw;
}
async function renderExact(r, frame, clearAlpha = 0) {
  const gpu = r.offscreenGpu, dev = gpu.device;
  const tex = dev.createTexture({ size: [W, H], format: gpu.format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
  dev.pushErrorScope('validation');
  r.renderFrameUnsafe(frame, 'offscreen', { targetView: tex.createView(), targetW: W, targetH: H, clearAlpha, depth: 1 });
  await dev.queue.onSubmittedWorkDone();
  const err = await dev.popErrorScope();
  const px = await readTex(dev, tex, gpu.format);
  tex.destroy();
  return { px, err: err ? err.message : null };
}
async function sceneTex(r, layerId) {
  const gpu = r.offscreenGpu;
  const st = r.scene3d.states.get(gpu.device);
  const t = st && st.targets.get(layerId);
  if (!t) return null;
  return await readTex(gpu.device, t.tex, gpu.format, t.w, t.h);
}
const diffPx = (a, b) => { let m = 0, n = 0; for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); if (d > 0) n++; if (d > m) m = d; } return { max: m, n }; };
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const pxAt = (px, x, y) => { const i = (Math.round(y) * W + Math.round(x)) * 4; return [px[i], px[i + 1], px[i + 2], px[i + 3]]; };
const coverage = (px) => { let n = 0; for (let i = 3; i < px.length; i += 4) if (px[i] > 0) n++; return n; };
`;

const RENDER_ENTRY = (baselinePath) => String.raw`
import { WebGPURenderer } from '@/engine/renderer';
${baselinePath ? `import { WebGPURenderer as BaselineRenderer } from '${baselinePath}';` : 'const BaselineRenderer = null;'}
import { resolveFrame } from '@/core/interpolation';
import { createComposition, createRectangleLayer, createCircleLayer, createTextLayer, createScene3DLayer } from '@/core/factory';
import { addScene3DNode, createDefaultScene3D, setScene3DCamera, sceneTimeFromSpeed } from '@/core/scene3d/edit';
import { addScene3DEmitter, addScene3DTriggers, updateScene3DEmitter } from '@/core/scene3d/kit/ops';
import { createScene3DPreset } from '@/core/scene3d/kit/templates';
import { text3dShapesFromGlyphs, TEXT3D_FONT_PX } from '@/core/scene3d/kit/text3d';
import { outlineText } from '@/text/outlineText';
import { raycastScene3D, shadeScene3DPixel, scene3dPixelNdc } from '@/core/scene3d/raycast';
import { patternAlbedo } from '@/core/scene3d/shading';
import { transformPoint } from '@/core/mat4';
import { SCENE3D_WGSL } from '@/engine/scene3dRenderer';
${PAGE_LIB}

// The standard 4x MSAA sample positions plus a ring a quarter pixel outside the pixel (see gpu:scene3d).
const SAMPLES = [[0.375, 0.125], [0.875, 0.375], [0.125, 0.625], [0.625, 0.875],
  [-0.25, -0.25], [0.5, -0.25], [1.25, -0.25], [-0.25, 0.5], [1.25, 0.5], [-0.25, 1.25], [0.5, 1.25], [1.25, 1.25]];
function surfaceKey(scene, ndc) {
  const h = raycastScene3D(scene, ndc[0], ndc[1]);
  const part = (x) => {
    if (!x) return '-';
    const alb = patternAlbedo(x.item.material.baseColor, x.item.material.pattern, x.objectPos).map((v) => v.toFixed(3)).join(',');
    const flat = !(x.item.mesh.key.includes('"smooth"'));
    return x.index + ':' + alb + (flat ? ':' + x.normal.map((v) => v.toFixed(3)).join(',') : '');
  };
  return part(h.opaque) + '|' + h.transparent.map(part).join(';');
}
function compareScene(px, scene, step = 2) {
  let maxErr = 0, worst = null, n = 0, bg = 0, bgBad = 0, soft = 0;
  const errs = [];
  for (let y = 0; y < H; y += step) for (let x = (y / step) % 2; x < W; x += step) {
    const ndc = scene3dPixelNdc(W, H, x + 0.5, y + 0.5);
    const key = surfaceKey(scene, ndc);
    let same = true;
    for (const [sx, sy] of SAMPLES) if (surfaceKey(scene, scene3dPixelNdc(W, H, x + sx, y + sy)) !== key) { same = false; break; }
    if (!same) continue;
    const i = (y * W + x) * 4;
    if (key === '-|') { bg++; if (px[i + 3] !== 0) bgBad++; continue; }
    const e = shadeScene3DPixel(scene, ndc[0], ndc[1]);
    n++;
    if (e[3] > 0.02 && e[3] < 0.98) soft++;
    let pe = 0;
    for (let c = 0; c < 4; c++) { const d = Math.abs(px[i + c] - clamp01(e[c]) * 255); pe = Math.max(pe, d); if (d > maxErr) { maxErr = d; worst = [x, y, c, px[i + c], Math.round(clamp01(e[c]) * 2550) / 10, key.slice(0, 40)]; } }
    errs.push(pe);
  }
  errs.sort((a, b) => a - b);
  const p99 = errs.length ? errs[Math.min(errs.length - 1, Math.floor(errs.length * 0.99))] : 0;
  return { maxErr: Math.round(maxErr * 100) / 100, p99: Math.round(p99 * 100) / 100, worst, n, bg, bgBad, soft };
}

let r = null, r2 = null, base = null;
const out = { twin: {}, sem: {}, parity: {}, identity: {}, info: {} };
const compOf = (layers, bg = false) => {
  const comp = createComposition('t', { width: W, height: H, frameRate: 30, durationFrames: 120, backgroundColor: [0, 0, 0, 1] });
  if (!bg) for (const l of comp.background.layers) l.enabled = false;
  comp.layers = layers;
  return comp;
};
const resolve = (layers, frame = 0) => resolveFrame(compOf(layers), frame);
const sceneLayer = (scene, id) => { const l = createScene3DLayer('scene', W, H, 120, 'empty'); if (id) l.id = id; l.scene3d = scene; return l; };
const resolvedScene = (frame, id) => frame.layers.find((x) => x.id === id).scene3d;
const project = (scene, p) => { const c = transformPoint(scene.camera.viewProjection, p[0], p[1], p[2]); return [(c[0] / c[3] + 1) / 2 * W, (1 - c[1] / c[3]) / 2 * H]; };
const STAGES = {};
let textSrc = null;

STAGES.setup = async () => {
  if (!navigator.gpu || !(await navigator.gpu.requestAdapter())) return { noAdapter: true };
  r = new WebGPURenderer();
  if (!(await r.initializeOffscreen(W, H))) return { initFailed: true };
  r2 = new WebGPURenderer();
  if (!(await r2.initializeOffscreen(W, H))) return { initFailed: true };
  base = BaselineRenderer ? new BaselineRenderer() : null;
  if (base && !(await base.initializeOffscreen(W, H))) return { initFailed: true };
  for (const x of [r, r2, base]) if (x) await renderExact(x, resolve([createRectangleLayer('w', 10, 10, 4, 4, [1, 1, 1, 1], 60)]));
  // 3D text: the REAL outlineText fetches the bundled face (served at /fonts/) and the pure kit bakes it.
  const glyphs = await outlineText({ text: 'BOOM', fontFamily: 'Bebas Neue', fontWeight: 400, fontSize: TEXT3D_FONT_PX, lineHeight: 1.1, letterSpacing: 0, textAlign: 'center' });
  const { shapes, dropped } = text3dShapesFromGlyphs(glyphs ?? [], 1);
  textSrc = { kind: 'text3d', text: 'BOOM', font: 'Bebas Neue', weight: 400, size: 1, depth: 0.3, chamfer: 0.025, shapes };
  return { ok: true, baseline: !!base, glyphs: glyphs ? glyphs.length : 0, shapes: shapes.length, dropped, holes: shapes.map((s) => (s.holes ?? []).length) };
};

STAGES.compile = async () => {
  await renderExact(r, resolve([sceneLayer(createScene3DPreset('shooter'))]));
  const infos = [];
  for (const { m, code } of MODULES) infos.push({ code, info: await m.getCompilationInfo() });
  const mine = infos.find((x) => x.code === SCENE3D_WGSL);
  out.info.compiled = !!mine;
  out.info.compileErrors = mine ? mine.info.messages.filter((m) => m.type === 'error').map((m) => m.message) : ['scene3d module never created'];
  out.info.available = r.scene3d.isAvailable(r.offscreenGpu.device);
  out.info.allErrors = infos.flatMap((x) => x.info.messages.filter((m) => m.type === 'error').map((m) => m.message));
  out.info.modules = MODULES.length;
};

const shotScene = () => addScene3DTriggers(createScene3DPreset('shooter'), [2], ['rifle-flash', 'rifle-casings']);
const textScene = (straight = false) => {
  let s = createDefaultScene3D('empty');
  s = addScene3DNode(s, { id: 'title', mesh: textSrc, position: [0, 0, 0], rotation: [0, straight ? 0 : -18, 0], material: { baseColor: '#d9a521' } }).scene;
  return setScene3DCamera(s, { target: [0, 0, 0], distance: 3.4, azimuth: 0, elevation: straight ? 0 : 8, fov: 40 });
};

STAGES.twins = async () => {
  const twin = async (name, scene, frame = 0) => {
    const layer = sceneLayer(scene);
    const fr = resolve([layer], frame);
    const res = await renderExact(r, fr);
    const raw = await sceneTex(r, layer.id);
    const rs = resolvedScene(fr, layer.id);
    out.twin[name] = { err: res.err, items: rs.items.length, raw: raw ? compareScene(raw, rs) : null, coverage: raw ? coverage(raw) : 0 };
  };
  await twin('shooter template (humanoid + rifle in hand, aim pose)', createScene3DPreset('shooter'));
  await twin('a shot: muzzle flash (emissive, transparent) + casings leaving the port', shotScene(), 3);
  await twin('casings in flight, flash gone', shotScene(), 9);
  await twin('impact: rocks in flight + soft camera-facing dust puffs', createScene3DPreset('impact'), 8);
  await twin('extruded 3D text "BOOM" (Bebas Neue, chamfer 0.025)', textScene());
  // Dust alone over nothing (no ground behind it), so the soft fade shows as partial alpha in the frame.
  const dustOnly = updateScene3DEmitter({ ...createScene3DPreset('impact'), nodes: [] }, 'impact', { params: { count: 0, dustCount: 16 } });
  await twin('soft dust puffs alone (partial alpha from the soft fade)', dustOnly, 10);
};

STAGES.semantics = async () => {
  // Flash: bright at the muzzle on its trigger frame; after its duration the frame equals the scene without it.
  {
    const withFlash = addScene3DTriggers(createScene3DPreset('shooter'), [2], ['rifle-flash']);
    const layer = sceneLayer(withFlash, 'flashL');
    const fr = resolve([layer], 2);
    await renderExact(r, fr);
    const px = await sceneTex(r, 'flashL');
    const rs = resolvedScene(fr, 'flashL');
    const muzzle = rs.items.find((i) => i.nodeId === 'rifle-flash#2.0');
    const tip = project(rs, [muzzle.world[12], muzzle.world[13], muzzle.world[14]]);
    let bright = 0;
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) { const c = pxAt(px, tip[0] + dx, tip[1] + dy); bright = Math.max(bright, Math.min(c[0], c[1])); }
    const after = resolve([sceneLayer(withFlash, 'flashL')], 5.01 + 0.5);
    const none = resolve([sceneLayer(createScene3DPreset('shooter'), 'flashL')], 5.51);
    await renderExact(r, after); const pa = await sceneTex(r, 'flashL');
    await renderExact(r, none); const pn = await sceneTex(r, 'flashL');
    out.sem.flash = { bright, gone: diffPx(pa, pn).max, light: rs.lights.some((l) => l.id.startsWith('rifle-flash#')) };
  }
  // Casing close-up: brass at the projected centre in flight and at rest.
  {
    let s = createDefaultScene3D('empty');
    s = addScene3DNode(s, { id: 'ground', mesh: { kind: 'plane', width: 6, depth: 6 }, material: { baseColor: '#3a3631' } }).scene;
    s = addScene3DEmitter(s, { id: 'brass', kind: 'casings', position: [0, 0.45, 0], direction: [0.3, 1, 0.2], triggers: [0], seed: 3, params: { size: 0.12, speed: 1.6, spread: 0 } }).scene;
    s = setScene3DCamera(s, { target: [0.12, 0.15, 0.05], distance: 1.3, azimuth: 10, elevation: 25, fov: 40 });
    const samples = [];
    for (const f of [4, 10, 60]) {
      const layer = sceneLayer(s, 'brassL');
      const fr = resolve([layer], f);
      await renderExact(r, fr);
      const px = await sceneTex(r, 'brassL');
      const rs = resolvedScene(fr, 'brassL');
      const it = rs.items.find((i) => i.nodeId.startsWith('brass#'));
      const c = project(rs, [it.world[12], it.world[13], it.world[14]]);
      samples.push({ f, at: pxAt(px, c[0], c[1]), y: it.world[13] });
    }
    out.sem.casing = samples;
  }
  // Text: the first O's counter is see-through, its ring solid (seen straight on, so the counter's inner walls
  // do not cover it: the hole goes through the whole depth).
  {
    const s = textScene(true);
    const layer = sceneLayer(s, 'textL');
    const fr = resolve([layer], 0);
    await renderExact(r, fr);
    const px = await sceneTex(r, 'textL');
    const rs = resolvedScene(fr, 'textL');
    const w = rs.items[0].world;
    const O = textSrc.shapes[1];
    const hole = O.holes[0];
    const hc = [hole.reduce((a, p) => a + p[0], 0) / hole.length, hole.reduce((a, p) => a + p[1], 0) / hole.length];
    const z = 0.15;
    const toPx = (x, y) => project(rs, transformPoint(w, x, y, z).slice(0, 3));
    const ringPt = [(hole[0][0] + O.outer.reduce((best, p) => (Math.hypot(p[0] - hole[0][0], p[1] - hole[0][1]) < Math.hypot(best[0] - hole[0][0], best[1] - hole[0][1]) ? p : best), O.outer[0])[0]) / 2, 0];
    ringPt[1] = (hole[0][1] + O.outer.reduce((best, p) => (Math.hypot(p[0] - hole[0][0], p[1] - hole[0][1]) < Math.hypot(best[0] - hole[0][0], best[1] - hole[0][1]) ? p : best), O.outer[0])[1]) / 2;
    const hp = toPx(hc[0], hc[1]), rp = toPx(ringPt[0], ringPt[1]);
    out.sem.text = { holeAlpha: pxAt(px, hp[0], hp[1])[3], ringAlpha: pxAt(px, rp[0], rp[1])[3], hp, rp, coverage: coverage(px) };
  }
  // Slow motion: a 0.5x scene at comp frame 2n == the 1x scene at n (casings + flash follow the scene clock).
  {
    const fast = shotScene();
    const slow = { ...shotScene(), time: sceneTimeFromSpeed([{ frame: 0, speed: 0.5 }], 0, 120, 30) };
    const res = [];
    for (const n of [3, 6, 12]) {
      await renderExact(r, resolve([sceneLayer(fast, 'smL')], n)); const a = await sceneTex(r, 'smL');
      await renderExact(r, resolve([sceneLayer(slow, 'smL')], 2 * n)); const b = await sceneTex(r, 'smL');
      res.push(diffPx(a, b).max);
    }
    out.sem.slowmo = res;
  }
};

STAGES.parity = async () => {
  const s = shotScene();
  const frames = [3, 9, 20];
  const a = [], b = [];
  for (const f of frames) { const x = await renderExact(r, resolve([sceneLayer(s, 'pL')], f)); a.push(x.px); }
  for (const f of [...frames].reverse()) { const x = await renderExact(r2, resolve([sceneLayer(s, 'pL')], f)); b.unshift(x.px); }
  const again = await renderExact(r, resolve([sceneLayer(s, 'pL')], 9));
  out.parity = { device: a.map((p, i) => diffPx(p, b[i]).max), scrub: diffPx(again.px, a[1]).max, coverage: coverage(a[0]) };
};

STAGES.identity = async () => {
  if (!base) { out.identity.skipped = true; return; }
  const cases = {
    'shapes + text (no scene)': [createRectangleLayer('r', 100, 80, 120, 70, [0.9, 0.3, 0.2, 1], 60), createCircleLayer('c', 220, 140, 50, [0.2, 0.6, 1, 0.8], 60), createTextLayer('text', 160, 200, 'Hello', 60, [1, 0.85, 0.3, 1])],
    'B95 default scene (ground + cube)': [sceneLayer(createDefaultScene3D('default'), 'idA')],
    'B95 transparent pane over the default scene': [sceneLayer(addScene3DNode(createDefaultScene3D('default'), { id: 'pane', mesh: { kind: 'box', width: 2, height: 1.2, depth: 0.1 }, position: [0.2, 0.7, 1.2], material: { baseColor: '#4cb3ff', opacity: 0.45 } }).scene, 'idB')],
    'kit humanoid + rifle without emitter pieces (opaque meshes only)': [sceneLayer(createScene3DPreset('shooter'), 'idC')],
  };
  for (const [name, layers] of Object.entries(cases)) {
    const fr = resolve(layers, 0);
    const a = await renderExact(r, fr), b = await renderExact(base, fr);
    out.identity[name] = { ...diffPx(a.px, b.px), err: a.err || b.err, coverage: coverage(a.px) };
  }
};

STAGES.perf = async () => {
  const s = updateScene3DEmitter(addScene3DTriggers(createScene3DPreset('impact'), [1, 2, 3, 4], ['impact']), 'impact', { params: { count: 64, dustCount: 32 } });
  const fr = resolve([sceneLayer(s, 'perfL')], 10);
  await renderExact(r, fr);
  const t0 = performance.now();
  for (let i = 0; i < 5; i++) await renderExact(r, resolve([sceneLayer(s, 'perfL')], 10 + i));
  out.info.perf = { items: resolvedScene(fr, 'perfL').items.length, ms: Math.round((performance.now() - t0) / 5 * 10) / 10 };
};

window.__kit = async (name) => { const t = performance.now(); const res = await STAGES[name](); return { ms: Math.round(performance.now() - t), res }; };
window.__kitOut = () => out;
`;

const UI_ENTRY = String.raw`
import React from 'react';
import { createRoot } from 'react-dom/client';
import { Inspector } from '@/ui/panels/Inspector';
import { useEditorStore } from '@/store/editor';
import { useHistoryStore } from '@/store/history';
import { runAgentAction } from '@/agent/runtime';
const W = 320, H = 240;
let id = null;
const layer = () => useEditorStore.getState().composition.layers.find((l) => l.id === id);
const btn = (pred) => Array.from(document.querySelectorAll('button')).find(pred);
window.__ui = {
  setup() {
    const st = useEditorStore.getState();
    useEditorStore.setState({ composition: { ...st.composition, settings: { ...st.composition.settings, width: W, height: H, durationFrames: 90 }, layers: [] } });
    id = useEditorStore.getState().addScene3DLayer({ preset: 'empty' });
    useEditorStore.getState().selectLayer(id, false, 'canvas');
    const host = document.createElement('div');
    host.style.cssText = 'position:relative;width:460px;height:5000px;display:flex;';
    document.body.appendChild(host);
    createRoot(host).render(React.createElement(Inspector));
    return { ok: !!id };
  },
  clickText(t) { const b = btn((x) => x.textContent.trim() === t); if (!b) return false; b.click(); return true; },
  clickStarts(t) { const b = btn((x) => x.textContent.trim().startsWith(t)); if (!b) return false; b.click(); return true; },
  hasKit() { return !!document.querySelector('[data-kit-panel]'); },
  state() {
    const s = layer().scene3d;
    const node = (nid) => s.nodes.find((n) => n.id === nid);
    return {
      nodes: s.nodes.length,
      rigs: s.nodes.filter((n) => n.id.endsWith('-pelvis')).map((n) => n.id.replace(/-pelvis$/, '')),
      elbowR: node('person-1-elbowR') ? node('person-1-elbowR').transform.rotationX.defaultValue : null,
      rifleParent: node('rifle-1') ? node('rifle-1').parentId : null,
      emitters: (s.emitters ?? []).map((e) => [e.id, e.triggers]),
      text: s.nodes.filter((n) => n.mesh && n.mesh.kind === 'text3d').map((n) => [n.id, n.mesh.text, n.mesh.shapes.length]),
      panelEmitters: document.querySelectorAll('[data-emitter]').length,
      panelRigs: document.querySelectorAll('[data-rig]').length,
    };
  },
  history() { return useHistoryStore.getState().undoStack.map((c) => c.label); },
  async agent() {
    const run = (a, args) => runAgentAction(a, args);
    const out = {};
    const add = await run('editor.addScene3DLayer', { options: { preset: 'shooter' } });
    out.add = add.ok;
    const lid = add.result;
    out.trig = (await run('editor.addScene3DTriggers', { layerId: lid, frames: [3], emitterIds: ['rifle-flash', 'rifle-casings'] })).ok;
    const pose = await run('editor.setScene3DPose', { layerId: lid, rigId: 'shooter', pose: 'recoil', options: { frame: 5 } });
    out.pose = pose.ok ? pose.result : pose.error;
    const t = await run('editor.addScene3DText', { layerId: lid, spec: { text: 'GO', font: 'Oswald', weight: 700, chamfer: 0.02 } });
    out.text = t.ok ? t.result : t.error;
    out.textUpd = (await run('editor.updateScene3DText', { layerId: lid, nodeId: out.text, patch: { text: 'GO!' } })).ok;
    out.emitter = (await run('editor.addScene3DEmitter', { layerId: lid, spec: { kind: 'debris', position: [6, 0, 0], triggers: [8] } })).result;
    out.bad = (await run('editor.addScene3DEmitter', { layerId: lid, spec: { kind: 'confetti' } })).error;
    out.badFont = (await run('editor.addScene3DText', { layerId: lid, spec: { text: 'X', font: 'Comic Neue' } })).error;
    const L = useEditorStore.getState().composition.layers.find((l) => l.id === lid);
    out.final = { emitters: L.scene3d.emitters.map((e) => [e.id, e.triggers]), text: L.scene3d.nodes.filter((n) => n.mesh && n.mesh.kind === 'text3d').map((n) => n.mesh.text) };
    return out;
  },
};
`;

const chrome = findChrome();
if (!chrome) {
  console.error('✖ gpu:scene3d-kit needs Chrome/Chromium/Edge with WebGPU (set CHROME_PATH).');
  process.exit(2);
}

const dir = makeTempDir('gpu-scene3d-kit-');
let passed = 0;
function check(name, fn) { fn(); passed++; console.log(`  ✓ ${name}`); }
const copyFonts = (d) => { mkdirSync(join(d, 'fonts'), { recursive: true }); for (const f of ['bebas-neue-400.woff', 'oswald-400.woff', 'oswald-700.woff']) copyFileSync(join(ROOT, 'public', 'fonts', f), join(d, 'fonts', f)); };

try {
  let baselinePath = null;
  if (!process.env.GPU_KIT_NO_BASELINE) try {
    const rewrite = (src) => src.replace(/from '\.\.\//g, `from '${ROOT_F}/src/`).replace(/from '\.\/scene3dRenderer'/g, `from './scene3dRenderer-baseline'`).replace(/from '\.\/(?!scene3dRenderer-baseline)/g, `from '${ROOT_F}/src/engine/`);
    const ren = execSync(`git show ${BASELINE_COMMIT}:src/engine/renderer.ts`, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const s3d = execSync(`git show ${BASELINE_COMMIT}:src/engine/scene3dRenderer.ts`, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    baselinePath = `${fwd(dir)}/renderer-baseline.ts`;
    writeFileSync(baselinePath, rewrite(ren));
    writeFileSync(`${fwd(dir)}/scene3dRenderer-baseline.ts`, rewrite(s3d));
  } catch (e) {
    console.warn(`  (baseline ${BASELINE_COMMIT} unavailable - skipping the byte-identity checks: ${e.message.split('\n')[0]})`);
  }
  await bundleEntry(RENDER_ENTRY(baselinePath), dir);
  copyFonts(dir);
  const { value, logs } = await withHeadlessPage({ dir, timeoutMs: 600000 }, async (page) => {
    await page.evaluate(`import('/bundle.js').then(() => true)`);
    const times = [];
    let setup = null;
    for (const name of ['setup', 'compile', 'twins', 'semantics', 'parity', 'identity', 'perf']) {
      const st = await page.evaluate(`window.__kit(${JSON.stringify(name)})`);
      times.push(`${name} ${st.ms}`);
      if (process.env.GPU_KIT_PROGRESS) console.log(`  .. ${name} ${st.ms} ms`);
      if (name === 'setup') { setup = st.res; if (!st.res || !st.res.ok) return { value: st.res, logs: page.logs }; }
    }
    console.log(`  (stage times ms: ${times.join(', ')})`);
    return { value: { ...(await page.evaluate('window.__kitOut()')), setup }, logs: page.logs };
  });
  if (!value || value.noAdapter) throw new Error('no WebGPU adapter in headless Chrome');
  if (value.initFailed) throw new Error('offscreen renderer init failed');
  if (process.env.GPU_KIT_DUMP) console.log(JSON.stringify(value, null, 1));

  const I = value.info;
  check(`the scene3d WGSL module (with the B96 soft fade) compiles and its pipelines build (${I.modules} modules, no errors)`, () => {
    assert.equal(I.compiled, true);
    assert.deepEqual(I.compileErrors, []);
    assert.deepEqual(I.allErrors, []);
    assert.equal(I.available, true);
  });
  check(`the real outlineText baked "BOOM" from the bundled Bebas Neue in the page (${value.setup.glyphs} glyphs -> ${value.setup.shapes} islands, holes ${JSON.stringify(value.setup.holes)})`, () => {
    assert.equal(value.setup.glyphs, 4);
    assert.equal(value.setup.dropped, 0);
    assert.deepEqual(value.setup.holes, [2, 1, 1, 0], 'B two counters, O O one each, M none');
  });
  for (const [name, t] of Object.entries(value.twin)) {
    check(`mesh pass == CPU twin: ${name} (${t.items} items; max err ${t.raw?.maxErr}/255, 99th pct ${t.raw?.p99}/255 over ${t.raw?.n} interior px${t.raw?.soft ? `, ${t.raw.soft} partial-alpha` : ''}; ${t.raw?.bg} background px all alpha 0)`, () => {
      assert.equal(t.err, null);
      assert.ok(t.raw, 'the scene layer texture exists');
      assert.ok(t.raw.n > 300, `compared ${t.raw.n} px`);
      assert.ok(t.raw.maxErr <= 3.01, JSON.stringify(t.raw.worst));
      assert.ok(t.raw.p99 <= 1.51, `p99 ${t.raw.p99}`);
      assert.equal(t.raw.bgBad, 0);
    });
  }
  check(`soft dust: ${value.twin['soft dust puffs alone (partial alpha from the soft fade)'].raw.soft} interior px with partial alpha matched the twin's soft fade`, () => {
    assert.ok(value.twin['soft dust puffs alone (partial alpha from the soft fade)'].raw.soft > 100);
  });
  const S = value.sem;
  check(`flash: bright at the muzzle on its trigger frame (min(r, g) ${S.flash.bright}), a point light pulses, gone after its duration (max diff vs no flash ${S.flash.gone})`, () => {
    assert.ok(S.flash.bright >= 230);
    assert.equal(S.flash.light, true);
    assert.equal(S.flash.gone, 0);
  });
  check(`casing close-up: brass at the projected centre in flight and at rest (${S.casing.map((c) => `f${c.f} rgba(${c.at.join(',')}) y ${c.y.toFixed(3)}`).join('; ')})`, () => {
    for (const c of S.casing) {
      assert.equal(c.at[3], 255, `opaque at f${c.f}`);
      assert.ok(c.at[0] > c.at[2] + 25 && c.at[1] > c.at[2], `brass-ish at f${c.f}`);
    }
    assert.ok(S.casing[2].y < S.casing[0].y, 'came down');
  });
  check(`3D text: the O's counter is see-through (alpha ${S.text.holeAlpha}) while its ring is solid (alpha ${S.text.ringAlpha}); ${S.text.coverage} px drawn`, () => {
    assert.equal(S.text.holeAlpha, 0);
    assert.equal(S.text.ringAlpha, 255);
    assert.ok(S.text.coverage > 3000);
  });
  check(`slow motion: a 0.5x scene at comp frame 2n == the 1x scene at n (max diff per pair ${JSON.stringify(S.slowmo)})`, () => {
    for (const d of S.slowmo) assert.ok(d <= 1, `max diff ${d}`);
  });
  check(`export parity: a second renderer (own device) and an out-of-order scrub give byte-identical shot frames (${JSON.stringify(value.parity.device)}, scrub ${value.parity.scrub})`, () => {
    assert.deepEqual(value.parity.device, [0, 0, 0]);
    assert.equal(value.parity.scrub, 0);
    assert.ok(value.parity.coverage > 3000);
  });
  if (value.identity.skipped) console.log('  (byte-identity vs the pinned baseline skipped)');
  else for (const [name, d] of Object.entries(value.identity)) {
    check(`byte-identical to the pre-batch renderer + mesh pass (${BASELINE_COMMIT}): ${name} (${d.n} px differ, max ${d.max}; ${d.coverage} px drawn)`, () => {
      assert.equal(d.err, null);
      assert.equal(d.max, 0);
      assert.ok(d.coverage > 500);
    });
  }

  // ── UI + agent ──
  const uiDir = join(dir, 'ui');
  mkdirSync(uiDir);
  await bundleEntry(UI_ENTRY, uiDir);
  copyFonts(uiDir);
  const ui = await withHeadlessPage({ dir: uiDir, timeoutMs: 300000 }, async (page) => {
    const ev = (expr) => page.evaluate(expr);
    const settle = () => ev('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');
    const wait = (ms) => ev(`new Promise((r) => setTimeout(() => r(true), ${ms}))`);
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 5200, deviceScaleFactor: 1, mobile: false });
    const o = {};
    o.setup = await ev(`(async () => { await import('/bundle.js'); return window.__ui.setup(); })()`);
    await settle();
    o.tab = await ev("window.__ui.clickText('3D Scene')");
    await settle();
    o.kit = await ev('window.__ui.hasKit()');
    o.addHuman = await ev("window.__ui.clickText('+ Humanoid')");
    await settle();
    o.aim = await ev("window.__ui.clickText('Aim')");
    await settle();
    o.afterAim = await ev('window.__ui.state()');
    o.addRifle = await ev("window.__ui.clickText('+ Rifle')");
    await settle();
    o.shot = await ev("window.__ui.clickStarts('Shot at playhead')");
    await settle();
    o.addText = await ev("window.__ui.clickText('+ Text')");
    for (let i = 0; i < 40; i++) { await wait(100); const st = await ev('window.__ui.state()'); if (st.text.length) break; }
    await settle();
    o.final = await ev('window.__ui.state()');
    o.history = await ev('window.__ui.history()');
    o.agent = await ev('window.__ui.agent()');
    o.logs = page.logs.filter((l) => /^(error|exception)/.test(l));
    return o;
  });
  check(`UI: the 3D Scene tab shows the Kit panel; + Humanoid adds a rig (${JSON.stringify(ui.afterAim.rigs)}), Aim poses it (elbowR ${ui.afterAim.elbowR?.toFixed(1)} deg), the rig's pose row is listed`, () => {
    assert.equal(ui.setup.ok, true);
    assert.equal(ui.tab, true);
    assert.equal(ui.kit, true);
    assert.equal(ui.addHuman, true);
    assert.equal(ui.aim, true);
    assert.deepEqual(ui.afterAim.rigs, ['person-1']);
    assert.ok(ui.afterAim.elbowR < -20, 'the aim pose bent the right elbow');
    assert.equal(ui.afterAim.panelRigs, 1);
  });
  check(`UI: + Rifle goes into the humanoid's right hand (${ui.final.rifleParent}), Shot at playhead fires its flash + casings (${JSON.stringify(ui.final.emitters)}), + Text bakes 3D text from the font (${JSON.stringify(ui.final.text)}); undo steps ${JSON.stringify(ui.history.slice(-5))}`, () => {
    assert.equal(ui.addRifle, true);
    assert.equal(ui.final.rifleParent, 'person-1-wristR');
    assert.equal(ui.shot, true);
    assert.deepEqual(ui.final.emitters, [['rifle-1-flash', [0]], ['rifle-1-casings', [0]]]);
    assert.equal(ui.final.panelEmitters, 2);
    assert.equal(ui.addText, true);
    assert.equal(ui.final.text.length, 1);
    assert.equal(ui.final.text[0][1], 'IMPACT');
    assert.ok(ui.final.text[0][2] >= 6);
    for (const l of ['Add 3D Humanoid', 'Pose 3D Humanoid', 'Add 3D Rifle', 'Fire 3D Emitters', 'Add 3D Text']) assert.ok(ui.history.includes(l), l);
  });
  const A = ui.agent;
  check(`agent: the new actions run through the whitelist (shooter template, triggers, keyed recoil pose ${JSON.stringify(A.pose)}, async 3D text + re-bake ${JSON.stringify(A.final.text)}, debris emitter ${A.emitter}); bad kind / font refused`, () => {
    assert.equal(A.add, true);
    assert.equal(A.trig, true);
    assert.deepEqual(A.pose, { right: true, left: true });
    assert.equal(typeof A.text, 'string');
    assert.equal(A.textUpd, true);
    assert.deepEqual(A.final.text, ['GO!']);
    assert.equal(A.emitter, 'debris-1');
    assert.deepEqual(A.final.emitters, [['rifle-flash', [3]], ['rifle-casings', [3]], ['debris-1', [8]]]);
    assert.match(A.bad, /kind must be casings, debris or flash/);
    assert.match(A.badFont, /bundled font/);
  });
  check('UI: no React / runtime errors logged', () => { assert.deepEqual(ui.logs, []); });

  const gpuErrors = logs.filter((l) => /WGSL|validation|GPUValidationError|Invalid ShaderModule|\[scene3d\]/i.test(l));
  check('no WebGPU validation / WGSL / scene3d errors logged by the page', () => { assert.deepEqual(gpuErrors, []); });

  console.log(`\n  (perf: a ${I.perf.items}-item impact scene (4 bursts, 64 rocks + 32 puffs each) renders + composites in ${I.perf.ms} ms per frame at ${320}x${240}, readback included)`);
  console.log(`\n✓ all ${passed} GPU checks passed`);
} catch (err) {
  console.error('\n✖ gpu:scene3d-kit failed:', err && err.stack ? err.stack : err);
  process.exitCode = 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
