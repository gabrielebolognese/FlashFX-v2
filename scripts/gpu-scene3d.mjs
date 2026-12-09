// GPU harness for the B95 Scene3D mesh pass. Runs in headless Chrome with WebGPU (scripts/lib/headless-gpu.mjs) -
// NOT part of `npm test` (CI has no GPU); run locally:
//   node scripts/gpu-scene3d.mjs   (or: npm run gpu:scene3d)
//
// Every frame renders on the REAL WebGPURenderer (the offscreen one = the export / render_frame renderer) into a
// texture read back byte-exact. The reference is the CPU raster twin core/scene3d/raycast.ts (pixel rays through
// the resolved camera, back-face culling, depth test, transparency order) shading with core/scene3d/shading.ts.
// Proves:
//  1. The scene3d WGSL module compiles; the four pipelines build on the device.
//  2. The mesh pass == the twin on interior pixels (every MSAA sample on the same surface): the default scene,
//     a pattern / point-light / emissive / rim / mirrored-node / smooth-sphere scene and a transparent scene.
//  3. Depth occlusion (the nearer box wins although it is drawn first), the face toward the key light is
//     brighter, the background stays alpha 0 around the mesh, edges are premultiplied (no dark fringe over a
//     white background), a keyed camera orbit moves a marker exactly where the matrices project it.
//  4. Export parity: a second renderer (its own device, like the exporter) and repeated / out-of-order renders
//     give byte-identical pixels.
//  5. BYTE-IDENTICAL to the pre-batch renderer (pinned commit below, bundled side by side) for frames without a
//     scene3d layer (shape / text / image / precomp / blend / glow / motion blur / track matte).
//  6. The scene composites through the image bucket: transform, opacity, masks added by the real store actions
//     (editor.addMask + editor.addPathMask), track matte, corner pin via editor.setCornerPin (== the inverse
//     homography's bilinear sample), Add blend (== the B90 twin), exposure filter, effect stack (custom split tone
//     == its twin), glow, layer motion blur, and a scene inside a precomp.
//  7. UI: the real Inspector shows the Filters tab and the Blend dropdown on a scene3d layer, its Masks tab's
//     Add mask button adds a mask; the store routes an effect + blend mode onto it.

import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bundleEntry, findChrome, makeTempDir, withHeadlessPage, ROOT } from './lib/headless-gpu.mjs';

// The last commit before B95 touched the renderer (B94 review).
const BASELINE_COMMIT = 'ce50b56';
const fwd = (p) => p.replace(/\\/g, '/').replace(/\/$/, '');
const ROOT_F = fwd(ROOT);

const PAGE_LIB = String.raw`
const W = 320, H = 180;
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
// The scene layer's own mesh-pass texture (what the image bucket samples).
async function sceneTex(r, layerId) {
  const gpu = r.offscreenGpu;
  const st = r.scene3d.states.get(gpu.device);
  const t = st && st.targets.get(layerId);
  if (!t) return null;
  return await readTex(gpu.device, t.tex, gpu.format, t.w, t.h);
}
const diffPx = (a, b) => { let m = 0, at = -1, n = 0; for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); if (d > 0) n++; if (d > m) { m = d; at = i; } } return { max: m, n, at: at < 0 ? null : [((at / 4) | 0) % W, ((at / 4) / W) | 0, at % 4] }; };
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const pxAt = (px, x, y) => { const i = (y * W + x) * 4; return [px[i] / 255, px[i + 1] / 255, px[i + 2] / 255, px[i + 3] / 255]; };
const coverage = (px) => { let n = 0; for (let i = 3; i < px.length; i += 4) if (px[i] > 0) n++; return n; };
const bbox = (px, thr = 0) => { let x0 = W, y0 = H, x1 = -1, y1 = -1; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (px[(y * W + x) * 4 + 3] > thr) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); } return x1 < 0 ? null : [x0, y0, x1, y1]; };
`;

const RENDER_ENTRY = (baselinePath) => String.raw`
import { WebGPURenderer } from '@/engine/renderer';
${baselinePath ? `import { WebGPURenderer as BaselineRenderer } from '${baselinePath}';` : 'const BaselineRenderer = null;'}
import { resolveFrame } from '@/core/interpolation';
import { createComposition, createImageLayer, createRectangleLayer, createCircleLayer, createTextLayer, createPrecompLayer, createScene3DLayer } from '@/core/factory';
import { mediaAssetManager } from '@/engine/media/assetManager';
import { DEFAULT_GLOW } from '@/core/effectDefaults';
import { EFFECT_TYPE as T } from '@/core/effects/effectRegistry';
import { splitToneCustom } from '@/core/effects/impactEffects';
import { compositeLayerBlend } from '@/core/effects/blendModes';
import { addScene3DNode, addScene3DLight, updateScene3DLight, setScene3DCamera, createDefaultScene3D } from '@/core/scene3d/edit';
import { raycastScene3D, shadeScene3DPixel, scene3dPixelNdc } from '@/core/scene3d/raycast';
import { patternAlbedo } from '@/core/scene3d/shading';
import { transformPoint } from '@/core/mat4';
import { SCENE3D_WGSL } from '@/engine/scene3dRenderer';
import { useEditorStore } from '@/store/editor';
import { cornerPinHomography } from '@/core/cornerPin';
${PAGE_LIB}

// The standard 4x MSAA sample positions (pixel units) plus a ring a quarter pixel OUTSIDE the pixel: an edge
// that passes within a hair of a sample can land on either side after the rasterizer's fixed-point snapping,
// so a pixel only counts as interior with that safety margin.
const SAMPLES = [[0.375, 0.125], [0.875, 0.375], [0.125, 0.625], [0.625, 0.875],
  [-0.25, -0.25], [0.5, -0.25], [1.25, -0.25], [-0.25, 0.5], [1.25, 0.5], [-0.25, 1.25], [0.5, 1.25], [1.25, 1.25]];

// A pixel is "interior" when its centre and all the samples above see the same fragments (same opaque item
// with the same albedo and, for flat items, the same facet normal; the same transparent list): the GPU then
// resolves one fragment value, the one the twin computes at the centre.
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
  let maxErr = 0, worst = null, n = 0, bg = 0, bgBad = 0, hit = 0;
  const errs = [];
  for (let y = 0; y < H; y += step) for (let x = (y / step) % 2; x < W; x += step) {
    const ndc = scene3dPixelNdc(W, H, x + 0.5, y + 0.5);
    const key = surfaceKey(scene, ndc);
    let same = true;
    for (const [sx, sy] of SAMPLES) if (surfaceKey(scene, scene3dPixelNdc(W, H, x + sx, y + sy)) !== key) { same = false; break; }
    if (!same) continue;
    const i = (y * W + x) * 4;
    if (key === '-|') { bg++; if (px[i + 3] !== 0) bgBad++; continue; }
    hit++;
    const e = shadeScene3DPixel(scene, ndc[0], ndc[1]);
    n++;
    let pe = 0;
    for (let c = 0; c < 4; c++) { const d = Math.abs(px[i + c] - clamp01(e[c]) * 255); pe = Math.max(pe, d); if (d > maxErr) { maxErr = d; worst = [x, y, c, px[i + c], Math.round(clamp01(e[c]) * 2550) / 10, 'item ' + key.split(':')[0]]; } }
    errs.push(pe);
  }
  errs.sort((a, b) => a - b);
  const p99 = errs.length ? errs[Math.min(errs.length - 1, Math.floor(errs.length * 0.99))] : 0;
  return { maxErr: Math.round(maxErr * 100) / 100, p99: Math.round(p99 * 100) / 100, worst, n, bg, bgBad, hit };
}

let r = null, r2 = null, base = null, rich = null, richRun = null;
const out = { twin: {}, sem: {}, parity: {}, identity: {}, bucket: {}, info: {} };
const subComps = new Map();
const ctx = { getComposition: (id) => subComps.get(id) ?? null };
const compOf = (layers, bg = false) => {
  const comp = createComposition('t', { width: W, height: H, frameRate: 30, durationFrames: 60, backgroundColor: [0, 0, 0, 1] });
  if (!bg) for (const l of comp.background.layers) l.enabled = false;
  comp.layers = layers;
  return comp;
};
const resolve = (layers, frame = 0) => resolveFrame(compOf(layers), frame, ctx);
const kf = (frame, value) => ({ frame, value, interpolation: 'linear', handleIn: [0, 0], handleOut: [0, 0] });
const sceneLayer = (scene) => { const l = createScene3DLayer('scene', W, H, 60, 'empty'); l.scene3d = scene; return l; };
const addNode = (scene, spec) => addScene3DNode(scene, spec).scene;
const resolvedScene = (frame, id) => frame.layers.find((x) => x.id === id).scene3d;
const STAGES = {};
// Each stage runs as its own CDP evaluate (progress + a timeout per stage). A fresh device's first frame waits
// for the main renderer's own pipeline compiles (~16 s here), so each renderer is warmed in setup.
STAGES.setup = async () => {
  if (!navigator.gpu || !(await navigator.gpu.requestAdapter())) return { noAdapter: true };
  r = new WebGPURenderer();
  if (!(await r.initializeOffscreen(W, H))) return { initFailed: true };
  r2 = new WebGPURenderer();
  if (!(await r2.initializeOffscreen(W, H))) return { initFailed: true };
  base = BaselineRenderer ? new BaselineRenderer() : null;
  if (base && !(await base.initializeOffscreen(W, H))) return { initFailed: true };
  const PATTERN = new OffscreenCanvas(W, H);
  { const g = PATTERN.getContext('2d'); const grad = g.createLinearGradient(0, 0, W, H); grad.addColorStop(0, '#1a2a6c'); grad.addColorStop(0.5, '#b21f1f'); grad.addColorStop(1, '#fdbb2d'); g.fillStyle = grad; g.fillRect(0, 0, W, H); g.fillStyle = '#fff'; g.fillRect(40, 30, 60, 40); }
  const bitmaps = { pattern: await createImageBitmap(PATTERN) };
  const origGet = mediaAssetManager.getImageBitmap.bind(mediaAssetManager);
  mediaAssetManager.getImageBitmap = (id) => bitmaps[id] ?? origGet(id);
  // Warm every device (main pipelines compile on the first submit).
  for (const x of [r, r2, base]) if (x) await renderExact(x, resolve([createRectangleLayer('w', 10, 10, 4, 4, [1, 1, 1, 1], 60)]));
  return { ok: true, baseline: !!base };
};
STAGES.compile = async () => {
  {
    const dbg = (m) => { if (window.__S3D_DEBUG) console.log('[dbg] ' + m + ' ' + Math.round(performance.now())); };
    dbg('compile start');
    const fr = resolve([sceneLayer(createDefaultScene3D('default'))]);
    dbg('resolved');
    await renderExact(r, fr);
    dbg('rendered');
    // getCompilationInfo is queried ONCE per module: a second call on the same module never resolved in the
    // headless Chrome this was built on (the page then spins).
    const infos = [];
    for (const { m, code } of MODULES) infos.push({ code, info: await m.getCompilationInfo() });
    const mine = infos.find((x) => x.code === SCENE3D_WGSL);
    out.info.compiled = !!mine;
    out.info.compileErrors = mine ? mine.info.messages.filter((m) => m.type === 'error').map((m) => m.message) : ['scene3d module never created'];
    out.info.available = r.scene3d.isAvailable(r.offscreenGpu.device);
    out.info.allErrors = infos.flatMap((x) => x.info.messages.filter((m) => m.type === 'error').map((m) => m.message));
    dbg('infos');
    out.info.modules = MODULES.length;
  }

};
STAGES.twins = async () => {
  const twin = async (name, scene, frame = 0) => {
    const layer = sceneLayer(scene);
    const fr = resolve([layer], frame);
    const res = await renderExact(r, fr);
    const raw = await sceneTex(r, layer.id);
    const rs = resolvedScene(fr, layer.id);
    out.twin[name] = { err: res.err, items: rs.items.length, raw: raw ? compareScene(raw, rs) : null, composite: compareScene(res.px, rs), rawVsComposite: raw ? diffPx(raw, res.px) : null };
    return { layer, fr, res, raw, rs };
  };
  await twin('default scene (ground + cube, ambient / key / rim)', createDefaultScene3D('default'));
  rich = createDefaultScene3D('empty');
  rich = setScene3DCamera(rich, { distance: 7, elevation: 18, azimuth: 25, fov: 40 });
  rich = addNode(rich, { id: 'ground', mesh: { kind: 'plane', width: 9, depth: 9 }, material: { baseColor: [0.2, 0.22, 0.26], pattern: { kind: 'check', color: [0.32, 0.34, 0.4], scale: 0.75 } } });
  rich = addNode(rich, { id: 'plaidBox', mesh: { kind: 'box', width: 1.3, height: 1.6, depth: 1.1 }, position: [-1.6, 0.8, 0], rotation: [0, 35, 0], material: { baseColor: [0.62, 0.1, 0.1], pattern: { kind: 'plaid', color: [0.1, 0.1, 0.12], color2: [0.9, 0.85, 0.6], scale: 0.4, width: 0.25 } } });
  rich = addNode(rich, { id: 'stripeCyl', mesh: { kind: 'cylinder', radiusTop: 0.5, radiusBottom: 0.6, height: 1.6, segments: 10 }, position: [0.2, 0.8, -0.4], material: { baseColor: [0.2, 0.45, 0.85], pattern: { kind: 'stripe', color: [0.95, 0.95, 0.95], scale: 0.3, axis: 'y', width: 0.4 } } });
  rich = addNode(rich, { id: 'smoothBall', mesh: { kind: 'sphere', radius: 0.55, segments: 24, rings: 16 }, smooth: true, position: [1.7, 0.55, 0.6], material: { baseColor: [0.9, 0.75, 0.2] } });
  rich = addNode(rich, { id: 'mirrored', mesh: { kind: 'cone', radius: 0.4, height: 0.9, segments: 7 }, position: [0.9, 0.45, 1.6], scale: [-1, 1, 1], rotation: [0, 20, 0], material: { baseColor: [0.3, 0.8, 0.4] } });
  rich = addNode(rich, { id: 'glowCap', mesh: { kind: 'capsule', radius: 0.18, length: 0.5, segments: 8, rings: 3 }, position: [-0.5, 0.45, 1.4], rotation: [0, 0, 90], material: { baseColor: [0.1, 0.1, 0.1], shading: 0.3, emissiveColor: [1, 0.5, 0.1], emissiveIntensity: 0.8 } });
  rich = addScene3DLight(rich, { kind: 'point', color: [1, 0.6, 0.3], intensity: 1.4, position: [0.5, 1.2, 1.8], range: 4 }).scene;
  rich = updateScene3DLight(rich, 'rim', { intensity: 0.9, power: 1.5 });
  richRun = await twin('patterns (check / plaid / stripe), smooth sphere, mirrored cone, emissive, point + rim light', rich);
  let glass = createDefaultScene3D('default');
  glass = addNode(glass, { id: 'pane', mesh: { kind: 'box', width: 2.2, height: 1.2, depth: 0.1 }, position: [0.2, 0.7, 1.2], material: { baseColor: [0.3, 0.7, 1], opacity: 0.45, shading: 0.5 } });
  glass = addNode(glass, { id: 'ghost', mesh: { kind: 'sphere', radius: 0.45, segments: 12, rings: 8 }, position: [-0.6, 1.1, 1.7], material: { baseColor: [1, 0.3, 0.6], opacity: 0.6 } });
  await twin('transparent items (sorted back to front, depth-tested, no depth write)', glass);

};
STAGES.semantics = async () => {
  {
    // Depth: the NEAR red box is node 0 (drawn first), the far blue one node 1; overlapping in screen space.
    let s = createDefaultScene3D('empty');
    s = updateScene3DLight(s, 'key', { intensity: 0 }); s = updateScene3DLight(s, 'rim', { intensity: 0 });
    s = addNode(s, { id: 'near', mesh: { kind: 'box', width: 1, height: 1, depth: 1 }, position: [-0.25, 0, 1.2], material: { baseColor: [1, 0, 0], shading: 0 } });
    s = addNode(s, { id: 'far', mesh: { kind: 'box', width: 2, height: 2, depth: 1 }, position: [0.3, 0, -1], material: { baseColor: [0, 0, 1], shading: 0 } });
    const l = sceneLayer(s);
    const fr = resolve([l]);
    const res = await renderExact(r, fr);
    const rs = resolvedScene(fr, l.id);
    // Centre pixel of the near box's projection.
    const c = transformPoint(rs.camera.viewProjection, -0.25, 0, 1.7);
    const px = Math.round(((c[0] / c[3]) + 1) / 2 * W - 0.5), py = Math.round((1 - (c[1] / c[3])) / 2 * H - 0.5);
    out.sem.depth = { err: res.err, near: pxAt(res.px, px, py), farOnly: pxAt(res.px, Math.round(W * 0.68), Math.round(H * 0.5)), drawOrder: rs.items.map((i) => i.nodeId), twin: compareScene(res.px, rs) };
  }
  {
    // Faces toward the key light are brighter: a flat-shaded sphere lit only by a key from screen right
    // (azimuth 90) and a little ambient; the right half must be much brighter than the left half.
    let s = createDefaultScene3D('empty');
    s = setScene3DCamera(s, { target: [0, 0, 0], distance: 5, azimuth: 0, elevation: 0 });
    s = updateScene3DLight(s, 'key', { azimuth: 90, elevation: 10 });
    s = updateScene3DLight(s, 'rim', { intensity: 0 });
    s = updateScene3DLight(s, 'ambient', { intensity: 0.15 });
    s = addNode(s, { id: 'ball', mesh: { kind: 'sphere', radius: 1, segments: 16, rings: 10 }, material: { baseColor: [0.9, 0.9, 0.9] } });
    const fr = resolve([sceneLayer(s)]);
    const res = await renderExact(r, fr);
    let lit = 0, nl = 0, dark = 0, nd = 0;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 4; if (res.px[i + 3] < 255) continue;
      const lum = (0.2126 * res.px[i] + 0.7152 * res.px[i + 1] + 0.0722 * res.px[i + 2]) / 255;
      if (x > W / 2 + 6) { lit += lum; nl++; } else if (x < W / 2 - 6) { dark += lum; nd++; }
    }
    out.sem.keyLight = { err: res.err, lit: nl ? lit / nl : 0, dark: nd ? dark / nd : 0, nl, nd, twin: compareScene(res.px, fr.layers[0].scene3d) };
  }
  {
    // No dark fringe: an unlit white box over a WHITE background reads white everywhere; premultiplied invariant
    // (rgb <= alpha) holds in the mesh-pass texture.
    let s = createDefaultScene3D('empty');
    s = addNode(s, { id: 'w', mesh: { kind: 'box', width: 1.4, height: 1.4, depth: 1.4 }, rotation: [20, 37, 0], material: { baseColor: [1, 1, 1], shading: 0 } });
    const l = sceneLayer(s);
    const white = createRectangleLayer('white', W / 2, H / 2, W, H, [1, 1, 1, 1], 60);
    const res = await renderExact(r, resolve([white, l]));
    // (the white rectangle's own anti-aliased border is excluded: 2 px)
    let minC = 255; for (let y = 2; y < H - 2; y++) for (let x = 2; x < W - 2; x++) { const i = (y * W + x) * 4; minC = Math.min(minC, res.px[i], res.px[i + 1], res.px[i + 2]); }
    const alone = await renderExact(r, resolve([l]));
    const raw = await sceneTex(r, l.id);
    let premulBad = 0, edge = 0; for (let i = 0; i < raw.length; i += 4) { if (raw[i] > raw[i + 3] + 1 || raw[i + 1] > raw[i + 3] + 1 || raw[i + 2] > raw[i + 3] + 1) premulBad++; if (raw[i + 3] > 0 && raw[i + 3] < 255) edge++; }
    // Over black, an edge pixel's colour equals its coverage (white x alpha): un-premultiplied it stays white.
    let edgeDark = 0; for (let i = 0; i < alone.px.length; i += 4) { const a = alone.px[i + 3]; if (a > 8 && a < 247 && Math.abs(alone.px[i] - a) > 2) edgeDark++; }
    out.sem.fringe = { err: res.err, minOverWhite: minC, premulBad, edgePixels: edge, edgeDark, transparentCorner: alone.px[3] };
  }
  {
    // Keyed camera orbit: a red marker sphere at (1.5, 0, 0); azimuth 0 -> 90 over frames 0..10.
    let s = createDefaultScene3D('empty');
    s = updateScene3DLight(s, 'key', { intensity: 0 }); s = updateScene3DLight(s, 'rim', { intensity: 0 });
    s = addNode(s, { id: 'm', mesh: { kind: 'sphere', radius: 0.18, segments: 16, rings: 10 }, position: [1.5, 0, 0], material: { baseColor: [1, 0, 0], shading: 0 } });
    s = addNode(s, { id: 'pillar', mesh: { kind: 'box', width: 0.3, height: 2, depth: 0.3 }, material: { baseColor: [0.2, 0.2, 0.2], shading: 0 } });
    s.camera = { ...s.camera, azimuth: { ...s.camera.azimuth, keyframes: [kf(0, 0), kf(10, 90)] } };
    const l = sceneLayer(s);
    const at = {};
    for (const f of [0, 4, 10]) {
      const fr = resolve([l], f);
      const res = await renderExact(r, fr);
      const rs = fr.layers[0].scene3d;
      const c = transformPoint(rs.camera.viewProjection, 1.5, 0, 0);
      const expect = [((c[0] / c[3]) + 1) / 2 * W, (1 - (c[1] / c[3])) / 2 * H];
      let sx = 0, sy = 0, sw = 0;
      for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 4; const red = res.px[i] - res.px[i + 1]; if (red > 40) { sx += (x + 0.5) * red; sy += (y + 0.5) * red; sw += red; } }
      at[f] = { err: res.err, expect, got: sw ? [sx / sw, sy / sw] : null, azimuth: f };
    }
    out.sem.orbit = at;
  }

};
STAGES.parity = async () => {
  {
    const l = richRun.layer;
    const a = await renderExact(r2, resolve([l], 0));
    out.parity.secondDevice = { err: a.err, ...diffPx(a.px, richRun.res.px), coverage: coverage(a.px) };
    const k = sceneLayer(structuredClone(rich));
    k.scene3d.camera = { ...k.scene3d.camera, azimuth: { ...k.scene3d.camera.azimuth, keyframes: [kf(0, 0), kf(20, 60)] } };
    const f10a = await renderExact(r, resolve([k], 10));
    await renderExact(r, resolve([k], 0));
    await renderExact(r, resolve([k], 17));
    const f10b = await renderExact(r, resolve([k], 10));
    const f10c = await renderExact(r2, resolve([k], 10));
    const f0 = await renderExact(r, resolve([k], 0));
    out.parity.scrub = { repeat: diffPx(f10a.px, f10b.px), otherDevice: diffPx(f10a.px, f10c.px), moved: diffPx(f10a.px, f0.px).max };
  }

};
STAGES.identity = async () => {
  if (base) {
    const shape = () => { const l = createRectangleLayer('shape', 160, 92, 150, 90, [1, 0.55, 0.15, 1], 60); l.shape.borderRadius.defaultValue = 20; l.transform.rotation.defaultValue = 12; return l; };
    const text = () => { const l = createTextLayer('text', 160, 90, 'SCENE', 60, [1, 0.85, 0.3, 1]); l.animOverrides.fontSize.defaultValue = 64; return l; };
    const img = () => createImageLayer('img', W / 2, H / 2, 'pattern', W, H, 'png', 0, 60);
    const precomp = () => { const sub = compOf([createCircleLayer('c', 120, 90, 55, [0.9, 0.4, 1, 1], 60)]); subComps.set(sub.id, sub); const p = createPrecompLayer('p', sub.id, 60); p.transform.position.defaultValue = [W / 2, H / 2]; return p; };
    const scenes = {
      'image + shape + text (fast path)': () => [img(), shape(), text()],
      'precomp + Add-blend shape': () => [img(), precomp(), Object.assign(shape(), { blendMode: 'add' })],
      'glow + track matte (multipass)': () => [img(), Object.assign(shape(), { glow: { ...DEFAULT_GLOW, threshold: 0.2 } }), Object.assign(text(), { trackMatte: 'alpha' }), createCircleLayer('src', 160, 90, 50, [1, 1, 1, 1], 60)],
    };
    for (const [name, make] of Object.entries(scenes)) {
      const layers = make();
      const fa = resolve(layers, 3), fb = resolve(layers, 3);
      if (name.startsWith('glow')) { for (const f of [fa, fb]) { const rl = f.layers[0]; rl.motionBlur = { pivotX: 160, pivotY: 90, vx: 10, vy: 4, scaleRateX: 0, scaleRateY: 0, omega: 0, shutter: 180, phase: 0 }; } }
      const a = await renderExact(r, fa);
      const b = await renderExact(base, fb);
      out.identity[name] = { errA: a.err, errB: b.err, coverage: coverage(a.px), ...diffPx(a.px, b.px) };
    }
    // The top-level entry too (background on): a frame with no scene3d draws exactly as before.
    const bgComp = compOf([shape()], true);
    const fa = resolveFrame(bgComp, 0), fb = resolveFrame(bgComp, 0);
    const a = await renderExact(r, fa, 1), b = await renderExact(base, fb, 1);
    out.identity['with the comp background (clear alpha 1)'] = { errA: a.err, errB: b.err, coverage: coverage(a.px), ...diffPx(a.px, b.px) };
  }

};
STAGES.bucket = async () => {
  {
    const scene = createDefaultScene3D('default');
    const plainL = sceneLayer(scene);
    const plain = await renderExact(r, resolve([plainL]));
    const B = out.bucket;
    // Opacity 0.5: alpha halves on opaque pixels.
    const ol = sceneLayer(scene); ol.transform.opacity.defaultValue = 0.5;
    const o = await renderExact(r, resolve([ol]));
    let maxA = 0, worstA = 0; for (let i = 3; i < o.px.length; i += 4) if (plain.px[i] === 255) { maxA = Math.max(maxA, o.px[i]); worstA = Math.max(worstA, Math.abs(o.px[i] - 127.5)); }
    B.opacity = { err: o.err, maxA, worstA };
    // Masks and the corner pin go through the REAL store actions (editor.addMask / addPathMask / updateMaskProperty
    // / setCornerPin: the Inspector, mask pen and agent paths), never a hand-assigned layer field.
    const E = () => useEditorStore.getState();
    const storeScene = () => { const l = sceneLayer(scene); useEditorStore.setState({ composition: compOf([l]) }); return l.id; };
    const storeLayer = (id) => E().composition.layers.find((l) => l.id === id);
    // Mask: editor.addMask, then moved / sized over the left half; outside it nothing, inside unchanged.
    const mid = storeScene();
    E().addMask(mid, 'rectangle');
    const added = (storeLayer(mid).masks ?? []).length;
    const maskId = storeLayer(mid).masks?.[0]?.id;
    if (maskId) { E().updateMaskProperty(mid, maskId, 'position.defaultValue', [W * 0.25, H * 0.5]); E().updateMaskProperty(mid, maskId, 'size.defaultValue', [W * 0.5, H]); }
    const m = await renderExact(r, resolve([storeLayer(mid)]));
    let outside = 0, insideDiff = 0; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 4; if (x >= W / 2 + 1) outside = Math.max(outside, m.px[i + 3]); else if (x < W / 2 - 2) insideDiff = Math.max(insideDiff, ...[0, 1, 2, 3].map((c) => Math.abs(m.px[i + c] - plain.px[i + c]))); }
    B.mask = { err: m.err, added, outside, insideDiff, plainRight: coverage(plain.px) };
    // Path mask (the mask pen's commit): editor.addPathMask over the right half.
    const pid = storeScene();
    const pv = (x, y) => ({ position: [x, y], handleIn: [0, 0], handleOut: [0, 0], vertexType: 'corner' });
    const pathId = E().addPathMask(pid, [pv(W / 2, -2), pv(W + 2, -2), pv(W + 2, H + 2), pv(W / 2, H + 2)]);
    const pm = await renderExact(r, resolve([storeLayer(pid)]));
    let pOut = 0, pIn = 0; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 4; if (x < W / 2 - 1) pOut = Math.max(pOut, pm.px[i + 3]); else if (x >= W / 2 + 2) pIn = Math.max(pIn, ...[0, 1, 2, 3].map((c) => Math.abs(pm.px[i + c] - plain.px[i + c]))); }
    B.pathMask = { err: pm.err, pathId: !!pathId, masks: (storeLayer(pid).masks ?? []).length, outside: pOut, insideDiff: pIn };
    // Corner pin: editor.setCornerPin warps the full rendered frame onto a keystone quad. Every pinned pixel whose
    // pre-image (inverse homography) lands on a smooth patch of the unpinned frame == the bilinear sample there;
    // pixels whose pre-image is off the frame stay transparent.
    const cid = storeScene();
    const pins = { topLeft: [W * 0.3, 12], topRight: [W * 0.78, 4], bottomRight: [W - 6, H - 3], bottomLeft: [10, H - 14] };
    let pinThrew = null; try { E().setCornerPin(cid, pins); } catch (e) { pinThrew = String(e && e.message ? e.message : e); }
    const cl = storeLayer(cid);
    const cp = await renderExact(r, resolve([cl]));
    const Hi = cornerPinHomography([pins.topLeft, pins.topRight, pins.bottomRight, pins.bottomLeft], [[0, 0], [W, 0], [W, H], [0, H]]);
    const ch = (x, y, c) => plain.px[(y * W + x) * 4 + c];
    let pinErr = 0, pinN = 0, pinHit = 0, pinOutBad = 0, worstPin = null;
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const qx = x + 0.5, qy = y + 0.5, qw = Hi[6] * qx + Hi[7] * qy + Hi[8];
      const u = (Hi[0] * qx + Hi[1] * qy + Hi[2]) / qw, v = (Hi[3] * qx + Hi[4] * qy + Hi[5]) / qw;
      const i = (y * W + x) * 4;
      if (u < -1.5 || v < -1.5 || u > W + 1.5 || v > H + 1.5) { if (cp.px[i + 3] !== 0) pinOutBad++; continue; }
      const x0 = Math.floor(u - 0.5), y0 = Math.floor(v - 0.5);
      if (x0 < 1 || y0 < 1 || x0 + 2 >= W || y0 + 2 >= H) continue;
      let smooth = true, any = false;
      for (let c = 0; c < 4 && smooth; c++) { let lo = 255, hi = 0; for (let yy = y0 - 1; yy <= y0 + 2; yy++) for (let xx = x0 - 1; xx <= x0 + 2; xx++) { const val = ch(xx, yy, c); lo = Math.min(lo, val); hi = Math.max(hi, val); } if (hi - lo > 3) smooth = false; if (c === 3 && hi > 0) any = true; }
      if (!smooth) continue;
      const fx = u - 0.5 - x0, fy = v - 0.5 - y0;
      pinN++; if (any) pinHit++;
      for (let c = 0; c < 4; c++) {
        const e = (ch(x0, y0, c) * (1 - fx) + ch(x0 + 1, y0, c) * fx) * (1 - fy) + (ch(x0, y0 + 1, c) * (1 - fx) + ch(x0 + 1, y0 + 1, c) * fx) * fy;
        const d = Math.abs(cp.px[i + c] - e);
        if (d > pinErr) { pinErr = d; worstPin = [x, y, c, cp.px[i + c], Math.round(e * 10) / 10]; }
      }
    }
    B.cornerPin = { err: cp.err, threw: pinThrew, pinned: !!cl.cornerPin, resolved: !!resolve([cl]).layers[0].cornerPin, n: pinN, hit: pinHit, maxErr: Math.round(pinErr * 100) / 100, worst: worstPin, outBad: pinOutBad, before: coverage(plain.px), after: coverage(cp.px) };
    // Track matte: a circle above mattes the scene.
    const mt = Object.assign(sceneLayer(scene), { trackMatte: 'alpha' });
    const src = createCircleLayer('matte', W / 2, H / 2, 40, [1, 1, 1, 1], 60);
    const tm = await renderExact(r, resolve([mt, src]));
    B.matte = { err: tm.err, plain: coverage(plain.px), matted: coverage(tm.px), corner: Math.max(...[0, 1, 2, 3].map((c) => tm.px[(5 * W + 5) * 4 + c])), box: bbox(tm.px) };
    // Add blend over an image == the B90 twin.
    const below = await renderExact(r, resolve([createImageLayer('img', W / 2, H / 2, 'pattern', W, H, 'png', 0, 60)]));
    const add = await renderExact(r, resolve([createImageLayer('img', W / 2, H / 2, 'pattern', W, H, 'png', 0, 60), Object.assign(sceneLayer(scene), { blendMode: 'add' })]));
    let addErr = 0; for (let i = 0; i < add.px.length; i += 4) { const p = (img) => [img.px[i] / 255, img.px[i + 1] / 255, img.px[i + 2] / 255, img.px[i + 3] / 255]; const e = compositeLayerBlend(p(below), p(plain), 'add'); for (let c = 0; c < 4; c++) addErr = Math.max(addErr, Math.abs(add.px[i + c] - clamp01(e[c]) * 255)); }
    B.add = { err: add.err, maxErr: Math.round(addErr * 100) / 100, changed: diffPx(add.px, below.px).max };
    // Filters: exposure +1 doubles every opaque pixel.
    const fl = Object.assign(sceneLayer(scene), { filters: { exposure: 1 } });
    const fx = await renderExact(r, resolve([fl]));
    let expErr = 0; for (let i = 0; i < fx.px.length; i += 4) if (plain.px[i + 3] === 255) for (let c = 0; c < 3; c++) expErr = Math.max(expErr, Math.abs(fx.px[i + c] - Math.min(255, plain.px[i + c] * 2)));
    B.exposure = { err: fx.err, maxErr: expErr, changed: diffPx(fx.px, plain.px).max };
    // Effect stack: custom split tone == its twin on every opaque pixel.
    const ST = [0.8, 0x14 / 255, 0x17 / 255, 0x1f / 255, 1, 0xb8 / 255, 0];
    const el = Object.assign(sceneLayer(scene), { effects: [{ type: T.splitToneCustom, enabled: true, params: ST }] });
    const ef = await renderExact(r, resolve([el]));
    let stErr = 0; for (let i = 0; i < ef.px.length; i += 4) if (plain.px[i + 3] === 255) { const e = splitToneCustom([plain.px[i] / 255, plain.px[i + 1] / 255, plain.px[i + 2] / 255], ST); for (let c = 0; c < 3; c++) stErr = Math.max(stErr, Math.abs(ef.px[i + c] - clamp01(e[c]) * 255)); }
    B.effect = { err: ef.err, maxErr: Math.round(stErr * 100) / 100, changed: diffPx(ef.px, plain.px).max };
    // Glow adds light around the mesh.
    let bright = createDefaultScene3D('empty');
    bright = addNode(bright, { id: 'b', mesh: { kind: 'sphere', radius: 0.5, segments: 16, rings: 10 }, material: { baseColor: [1, 1, 1], shading: 0, emissiveColor: [1, 0.8, 0.4], emissiveIntensity: 1 } });
    const bl = sceneLayer(bright);
    const noGlow = await renderExact(r, resolve([bl]));
    // Transform: half scale, moved right: the scene's box halves and moves (a lone sphere, fully in frame).
    const tl = sceneLayer(bright); tl.transform.scale.defaultValue = [0.5, 0.5]; tl.transform.position.defaultValue = [W * 0.75, H * 0.5];
    const t = await renderExact(r, resolve([tl]));
    B.transform = { err: t.err, plain: bbox(noGlow.px), moved: bbox(t.px) };
    const gl = await renderExact(r, resolve([Object.assign(sceneLayer(bright), { glow: { ...DEFAULT_GLOW, threshold: 0.2, intensity: 1, radius: 14 } })]));
    // The glow adds light (premultiplied rgb) around the mesh: count lit pixels, not alpha.
    const litPx = (px) => { let n = 0; for (let i = 0; i < px.length; i += 4) if (px[i] > 4 || px[i + 1] > 4 || px[i + 2] > 4) n++; return n; };
    B.glow = { err: gl.err, before: litPx(noGlow.px), after: litPx(gl.px) };
    // Layer motion blur: the scene layer moves 40 px over a frame, motion blur on -> the coverage smears wider.
    const mbScene = (on) => { const l = sceneLayer(bright); l.transform.position = { ...l.transform.position, keyframes: [kf(4, [W / 2 - 20, H / 2]), kf(5, [W / 2 + 20, H / 2])] }; if (on) { l.motionBlur = true; l.motionBlurShutter = 180; } return l; };
    const still = await renderExact(r, resolve([mbScene(false)], 5));
    const blur = await renderExact(r, resolve([mbScene(true)], 5));
    const bs = bbox(still.px, 8), bb = bbox(blur.px, 8);
    B.motionBlur = { err: blur.err, still: bs, blurred: bb, hasMB: !!resolve([mbScene(true)], 5).layers[0].motionBlur };
    // A scene inside a precomp renders like at the top level.
    const sub = compOf([sceneLayer(scene)]); subComps.set(sub.id, sub);
    const pl = createPrecompLayer('p', sub.id, 60); pl.transform.position.defaultValue = [W / 2, H / 2];
    const pc = await renderExact(r, resolve([pl]));
    B.precomp = { err: pc.err, ...diffPx(pc.px, plain.px), coverage: coverage(pc.px) };
    // An empty scene draws nothing (and leaves the rest of the frame byte-identical).
    const img2 = createImageLayer('img', W / 2, H / 2, 'pattern', W, H, 'png', 0, 60);
    const withEmpty = await renderExact(r, resolve([img2, sceneLayer(createDefaultScene3D('empty'))]));
    const without = await renderExact(r, resolve([img2]));
    B.empty = { err: withEmpty.err, ...diffPx(withEmpty.px, without.px) };
  }

};
STAGES.perf = async () => {
  {
    let big = createDefaultScene3D('empty');
    for (let i = 0; i < 400; i++) big = addNode(big, { mesh: { kind: i % 2 ? 'box' : 'sphere', ...(i % 2 ? { width: 0.1, height: 0.1, depth: 0.1 } : { radius: 0.06, segments: 10, rings: 6 }) }, position: [((i % 20) - 10) * 0.25, (Math.floor(i / 20) - 10) * 0.18, 0], material: { baseColor: [(i % 7) / 7, 0.5, 0.8] } });
    const l = sceneLayer(big);
    const fr = resolve([l]);
    await renderExact(r, fr);
    const t0 = performance.now();
    for (let k = 0; k < 5; k++) await renderExact(r, fr);
    out.info.perf400 = Math.round((performance.now() - t0) / 5 * 10) / 10;
    out.info.items400 = fr.layers[0].scene3d.items.length;
  }
};
window.__s3d = async (name) => { const t0 = performance.now(); const res = await STAGES[name](); return { res: res ?? null, ms: Math.round(performance.now() - t0) }; };
window.__s3dOut = () => out;
`;

const UI_ENTRY = String.raw`
import React from 'react';
import { createRoot } from 'react-dom/client';
import { Inspector } from '@/ui/panels/Inspector';
import { useEditorStore } from '@/store/editor';
import { useHistoryStore } from '@/store/history';
import { EFFECT_TYPE as T } from '@/core/effects/effectRegistry';
const W = 320, H = 180;
let id = null;
const layer = () => useEditorStore.getState().composition.layers.find((l) => l.id === id);
window.__ui = {
  setup() {
    const st = useEditorStore.getState();
    useEditorStore.setState({ composition: { ...st.composition, settings: { ...st.composition.settings, width: W, height: H, durationFrames: 60 }, layers: [] } });
    id = useEditorStore.getState().addScene3DLayer({ preset: 'default' });
    useEditorStore.getState().selectLayer(id, false, 'canvas');
    const host = document.createElement('div');
    host.style.cssText = 'position:relative;width:460px;height:3000px;display:flex;';
    document.body.appendChild(host);
    createRoot(host).render(React.createElement(Inspector));
    return { ok: !!id };
  },
  tabs() { return Array.from(document.querySelectorAll('button')).map((b) => b.textContent.trim()).filter((t) => ['Properties', 'Filters', 'Effects', 'Masks', '3D Scene'].includes(t)); },
  clickTab(t) { const b = Array.from(document.querySelectorAll('button')).find((x) => x.textContent.trim() === t); if (!b) return false; b.click(); return true; },
  hasBlend() { return Array.from(document.querySelectorAll('label')).some((l) => l.textContent.trim() === 'Blend'); },
  hasFilterSearch() { return !!document.querySelector('input[placeholder="Search filters..."]'); },
  setBlend(mode) { useEditorStore.getState().setBlendMode(id, mode); return layer().blendMode; },
  addEffect() { useEditorStore.getState().setLayerEffectParam(id, T.vibrance, 0, 0.4); return (layer().effects ?? []).map((e) => e.type); },
  filter() { useEditorStore.getState().updateLayerProperty(id, 'filters.exposure', 0.5); return layer().filters; },
  history() { return useHistoryStore.getState().undoStack.map((c) => c.label); },
  clickTitle(t) { const b = Array.from(document.querySelectorAll('button')).find((x) => x.getAttribute('title') === t); if (!b) return false; b.click(); return true; },
  masks() { return (layer().masks ?? []).map((m) => m.type); },
};
`;

const chrome = findChrome();
if (!chrome) {
  console.error('✖ gpu:scene3d needs Chrome/Chromium/Edge with WebGPU (set CHROME_PATH).');
  process.exit(2);
}

const dir = makeTempDir('gpu-scene3d-');
let passed = 0;
function check(name, fn) { fn(); passed++; console.log(`  ✓ ${name}`); }

try {
  let baselinePath = null;
  if (!process.env.GPU_SCENE3D_NO_BASELINE) try {
    const src = execSync(`git show ${BASELINE_COMMIT}:src/engine/renderer.ts`, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const rewritten = src.replace(/from '\.\.\//g, `from '${ROOT_F}/src/`).replace(/from '\.\//g, `from '${ROOT_F}/src/engine/`);
    baselinePath = `${fwd(dir)}/renderer-baseline.ts`;
    writeFileSync(baselinePath, rewritten);
  } catch (e) {
    console.warn(`  (baseline ${BASELINE_COMMIT} unavailable - skipping the byte-identity checks: ${e.message.split('\n')[0]})`);
  }
  await bundleEntry(RENDER_ENTRY(baselinePath), dir);
  const { value, logs } = await withHeadlessPage({ dir, timeoutMs: 400000 }, async (page) => {
    await page.evaluate(`import('/bundle.js').then(() => { window.__S3D_DEBUG = ${!!process.env.GPU_SCENE3D_PROGRESS}; return true; })`);
    if (process.env.GPU_SCENE3D_PROGRESS) { const iv = setInterval(() => { const d = page.logs.filter((l) => l.includes('[dbg]')); if (d.length) { console.log(d.join(' | ')); page.logs.splice(0, page.logs.length, ...page.logs.filter((l) => !l.includes('[dbg]'))); } }, 2000); iv.unref(); }
    const times = [];
    for (const name of ['setup', 'compile', 'twins', 'semantics', 'parity', 'identity', 'bucket', 'perf']) {
      const st = await page.evaluate(`window.__s3d(${JSON.stringify(name)})`);
      times.push(`${name} ${st.ms}`);
      if (process.env.GPU_SCENE3D_PROGRESS) console.log(`  .. ${name} ${st.ms} ms`);
      if (name === 'setup' && (!st.res || !st.res.ok)) return { value: st.res, logs: page.logs };
    }
    console.log(`  (stage times ms: ${times.join(', ')})`);
    return { value: await page.evaluate('window.__s3dOut()'), logs: page.logs };
  });
  if (!value || value.noAdapter) throw new Error('no WebGPU adapter in headless Chrome');
  if (value.initFailed) throw new Error('offscreen renderer init failed');
  if (process.env.GPU_SCENE3D_DUMP) console.log(JSON.stringify(value, null, 1));

  const I = value.info;
  check(`the scene3d WGSL module compiles and its pipelines build (${I.modules} modules, no errors)`, () => {
    assert.equal(I.compiled, true);
    assert.deepEqual(I.compileErrors, []);
    assert.deepEqual(I.allErrors, []);
    assert.equal(I.available, true);
  });

  for (const [name, t] of Object.entries(value.twin)) {
    check(`mesh pass == CPU twin: ${name} (${t.items} items; max err ${t.raw?.maxErr}/255, 99th pct ${t.raw?.p99}/255 over ${t.raw?.n} interior px, ${t.raw?.bg} background px all alpha 0)`, () => {
      assert.equal(t.err, null);
      assert.ok(t.raw, 'mesh-pass texture present');
      assert.ok(t.raw.n > 1500, `compared ${t.raw.n} px`);
      // f32 vs f64: smooth normals near grazing (steep rim term) reach ~2.3/255; almost everything is within 1.
      assert.ok(t.raw.maxErr <= 3.01, JSON.stringify(t.raw.worst));
      assert.ok(t.raw.p99 <= 1.51, `99th percentile ${t.raw.p99}`);
      assert.equal(t.raw.bgBad, 0);
    });
    check(`composited through the image bucket == the same twin: ${name} (max err ${t.composite.maxErr}/255; texture vs frame max diff ${t.rawVsComposite?.max})`, () => {
      assert.ok(t.composite.maxErr <= 3.01 && t.composite.p99 <= 1.51, JSON.stringify(t.composite.worst));
      assert.equal(t.composite.bgBad, 0);
      assert.ok(t.rawVsComposite.max <= 1, 'the 1:1 composite reproduces the premultiplied texture');
    });
  }

  const S = value.sem;
  check(`depth test: the nearer red box wins although it is drawn first (${JSON.stringify(S.depth.drawOrder)}; centre ${S.depth.near.map((v) => v.toFixed(2))}; far box elsewhere ${S.depth.farOnly.map((v) => v.toFixed(2))})`, () => {
    assert.equal(S.depth.err, null);
    assert.deepEqual(S.depth.drawOrder, ['near', 'far']);
    assert.ok(S.depth.near[0] > 0.9 && S.depth.near[2] < 0.1, 'red in front');
    assert.ok(S.depth.farOnly[2] > 0.9 && S.depth.farOnly[0] < 0.1, 'blue behind');
    assert.ok(S.depth.twin.maxErr <= 2.01);
  });
  check(`faces toward the key light are brighter (key from screen right: right half lum ${S.keyLight.lit.toFixed(3)} over ${S.keyLight.nl} px vs left ${S.keyLight.dark.toFixed(3)} over ${S.keyLight.nd} px; == twin within ${S.keyLight.twin.maxErr}/255)`, () => {
    assert.equal(S.keyLight.err, null);
    assert.ok(S.keyLight.nl > 300 && S.keyLight.nd > 300);
    assert.ok(S.keyLight.lit > S.keyLight.dark * 3);
    assert.ok(S.keyLight.twin.maxErr <= 2.01);
  });
  check(`premultiplied edges: an unlit white box over white stays white (min channel ${S.fringe.minOverWhite}), rgb <= alpha in the texture (${S.fringe.premulBad} violations over ${S.fringe.edgePixels} AA edge px), edges over black = coverage (${S.fringe.edgeDark} off), corner alpha ${S.fringe.transparentCorner}`, () => {
    assert.equal(S.fringe.err, null);
    assert.ok(S.fringe.minOverWhite >= 254);
    assert.equal(S.fringe.premulBad, 0);
    assert.ok(S.fringe.edgePixels > 50, 'MSAA produced partial-coverage edge pixels');
    assert.equal(S.fringe.edgeDark, 0);
    assert.equal(S.fringe.transparentCorner, 0);
  });
  for (const [f, o] of Object.entries(S.orbit)) {
    check(`camera orbit (keyed azimuth) frame ${f}: the marker sits where the matrices project it (expected ${o.expect.map((v) => v.toFixed(2))}, got ${o.got?.map((v) => v.toFixed(2))})`, () => {
      assert.equal(o.err, null);
      assert.ok(o.got, 'marker visible');
      assert.ok(Math.hypot(o.got[0] - o.expect[0], o.got[1] - o.expect[1]) < 0.75);
    });
  }
  check(`camera orbit moves pixels (marker x ${S.orbit[0].got?.[0].toFixed(1)} -> ${S.orbit[10].got?.[0].toFixed(1)})`, () => {
    assert.ok(Math.abs(S.orbit[0].got[0] - S.orbit[10].got[0]) > 20);
  });

  const P = value.parity;
  check(`export parity: a second renderer on its own device gives byte-identical pixels (max diff ${P.secondDevice.max}, ${P.secondDevice.coverage} px drawn)`, () => {
    assert.equal(P.secondDevice.err, null);
    assert.equal(P.secondDevice.max, 0);
    assert.ok(P.secondDevice.coverage > 10000);
  });
  check(`frame purity: re-rendering frame 10 after scrubbing to 0 and 17 is byte-identical (${P.scrub.repeat.max}), also on the other device (${P.scrub.otherDevice.max}); the keyed camera moved the frame (${P.scrub.moved})`, () => {
    assert.equal(P.scrub.repeat.max, 0);
    assert.equal(P.scrub.otherDevice.max, 0);
    assert.ok(P.scrub.moved > 50);
  });

  for (const [name, s] of Object.entries(value.identity)) {
    check(`no scene3d layer: byte-identical to the pre-batch renderer (${name}; ${s.coverage} px drawn)`, () => {
      assert.equal(s.errA, null); assert.equal(s.errB, null);
      assert.ok(s.coverage > 1000);
      assert.equal(s.max, 0, `differs by ${s.max} at ${JSON.stringify(s.at)}`);
    });
  }

  const B = value.bucket;
  check(`layer transform: scale 0.5 + move right places the scene like an image (box ${JSON.stringify(B.transform.plain)} -> ${JSON.stringify(B.transform.moved)})`, () => {
    assert.equal(B.transform.err, null);
    const [a, b] = [B.transform.plain, B.transform.moved];
    const wa = a[2] - a[0], wb = b[2] - b[0];
    assert.ok(Math.abs(wb - wa / 2) <= 2, `width ${wa} -> ${wb}`);
    assert.ok(b[0] > a[0] + 40);
  });
  check(`layer opacity 0.5 halves alpha on opaque pixels (max alpha ${B.opacity.maxA}, worst |a - 127.5| ${B.opacity.worstA})`, () => {
    assert.equal(B.opacity.err, null);
    assert.ok(B.opacity.worstA <= 1);
  });
  check(`mask via editor.addMask: the action adds it (${B.mask.added}), nothing right of the mask (max alpha ${B.mask.outside}), unchanged inside (max diff ${B.mask.insideDiff})`, () => {
    assert.equal(B.mask.err, null);
    assert.equal(B.mask.added, 1, 'editor.addMask added a mask to the scene layer');
    assert.equal(B.mask.outside, 0);
    assert.ok(B.mask.insideDiff <= 1);
  });
  check(`path mask via editor.addPathMask (the mask pen): nothing left of the path (max alpha ${B.pathMask.outside}), unchanged inside (max diff ${B.pathMask.insideDiff})`, () => {
    assert.equal(B.pathMask.err, null);
    assert.equal(B.pathMask.pathId, true);
    assert.equal(B.pathMask.masks, 1);
    assert.equal(B.pathMask.outside, 0);
    assert.ok(B.pathMask.insideDiff <= 1);
  });
  check(`corner pin via editor.setCornerPin: the keystone warp == the inverse homography's bilinear sample of the unpinned frame (max err ${B.cornerPin.maxErr}/255 over ${B.cornerPin.n} smooth px, ${B.cornerPin.hit} on the mesh), off-quad px transparent (${B.cornerPin.outBad} bad), coverage ${B.cornerPin.before} -> ${B.cornerPin.after}`, () => {
    assert.equal(B.cornerPin.threw, null);
    assert.equal(B.cornerPin.err, null);
    assert.equal(B.cornerPin.pinned, true);
    assert.equal(B.cornerPin.resolved, true);
    assert.ok(B.cornerPin.hit > 1500, `compared ${B.cornerPin.hit} px on the mesh`);
    assert.ok(B.cornerPin.maxErr <= 3.01, JSON.stringify(B.cornerPin.worst));
    assert.equal(B.cornerPin.outBad, 0);
    assert.ok(B.cornerPin.after < B.cornerPin.before);
  });
  check(`track matte: a circle above mattes the scene (${B.matte.plain} -> ${B.matte.matted} px, box ${JSON.stringify(B.matte.box)})`, () => {
    assert.equal(B.matte.err, null);
    assert.ok(B.matte.matted > 1000 && B.matte.matted < B.matte.plain * 0.6);
    assert.equal(B.matte.corner, 0);
  });
  check(`Add blend over an image == the B90 twin (max err ${B.add.maxErr}/255, changed by up to ${B.add.changed})`, () => {
    assert.equal(B.add.err, null);
    assert.ok(B.add.maxErr <= 1.51);
    assert.ok(B.add.changed > 40);
  });
  check(`filters: exposure +1 doubles the rendered scene (max err ${B.exposure.maxErr}/255)`, () => {
    assert.equal(B.exposure.err, null);
    assert.ok(B.exposure.maxErr <= 1.01);
    assert.ok(B.exposure.changed > 20);
  });
  check(`effect stack: the custom split tone on the scene == its twin (max err ${B.effect.maxErr}/255)`, () => {
    assert.equal(B.effect.err, null);
    assert.ok(B.effect.maxErr <= 1.51);
    assert.ok(B.effect.changed > 20);
  });
  check(`glow spreads light around the mesh (${B.glow.before} -> ${B.glow.after} lit px)`, () => {
    assert.equal(B.glow.err, null);
    assert.ok(B.glow.after > B.glow.before * 1.2);
  });
  check(`layer motion blur smears the scene along its motion (box ${JSON.stringify(B.motionBlur.still)} -> ${JSON.stringify(B.motionBlur.blurred)})`, () => {
    assert.equal(B.motionBlur.err, null);
    assert.equal(B.motionBlur.hasMB, true);
    const ws = B.motionBlur.still[2] - B.motionBlur.still[0], wb = B.motionBlur.blurred[2] - B.motionBlur.blurred[0];
    assert.ok(wb > ws + 10, `width ${ws} -> ${wb}`);
    assert.ok(Math.abs((B.motionBlur.blurred[3] - B.motionBlur.blurred[1]) - (B.motionBlur.still[3] - B.motionBlur.still[1])) <= 3, 'no vertical smear');
  });
  check(`a scene inside a precomp renders like at the top level (max diff ${B.precomp.max}, ${B.precomp.coverage} px)`, () => {
    assert.equal(B.precomp.err, null);
    assert.ok(B.precomp.max <= 1);
    assert.ok(B.precomp.coverage > 10000);
  });
  check(`an empty scene draws nothing (frame byte-identical to the frame without it: ${B.empty.max})`, () => {
    assert.equal(B.empty.err, null);
    assert.equal(B.empty.max, 0);
  });

  // ── 7. UI ──
  const uiDir = join(dir, 'ui');
  mkdirSync(uiDir);
  await bundleEntry(UI_ENTRY, uiDir);
  const ui = await withHeadlessPage({ dir: uiDir, timeoutMs: 300000 }, async (page) => {
    const ev = (expr) => page.evaluate(expr);
    const settle = () => ev('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 3200, deviceScaleFactor: 1, mobile: false });
    const o = {};
    o.setup = await ev(`(async () => { await import('/bundle.js'); return window.__ui.setup(); })()`);
    await settle();
    o.tabs = await ev('window.__ui.tabs()');
    o.blend = await ev('window.__ui.hasBlend()');
    o.clickFilters = await ev("window.__ui.clickTab('Filters')");
    await settle();
    o.filterSearch = await ev('window.__ui.hasFilterSearch()');
    o.setBlend = await ev("window.__ui.setBlend('screen')");
    o.effect = await ev('window.__ui.addEffect()');
    o.filter = await ev('window.__ui.filter()');
    // The real Masks tab: "+" (Add mask) then Rectangle adds a mask to the scene layer.
    o.clickMasks = await ev("window.__ui.clickTab('Masks')");
    await settle();
    o.addMaskBtn = await ev("window.__ui.clickTitle('Add mask')");
    await settle();
    o.rectItem = await ev("window.__ui.clickTab('Rectangle')");
    await settle();
    o.uiMasks = await ev('window.__ui.masks()');
    o.history = await ev('window.__ui.history()');
    o.logs = page.logs.filter((l) => /^(error|exception)/.test(l));
    return o;
  });
  check(`UI: a scene3d layer shows the Filters / Effects / Masks / 3D Scene tabs (${JSON.stringify(ui.tabs)}) and the Blend dropdown`, () => {
    assert.equal(ui.setup.ok, true);
    for (const t of ['Filters', 'Effects', 'Masks', '3D Scene']) assert.ok(ui.tabs.includes(t), t);
    assert.equal(ui.blend, true);
  });
  check('UI: the Filters tab opens the filter panel on the scene', () => {
    assert.equal(ui.clickFilters, true);
    assert.equal(ui.filterSearch, true);
  });
  check(`store: blend mode (${ui.setBlend}), an effect (${JSON.stringify(ui.effect)}) and an exposure filter (${JSON.stringify(ui.filter)}) land on the scene layer as undo steps (${JSON.stringify(ui.history.slice(-3))})`, () => {
    assert.equal(ui.setBlend, 'screen');
    assert.deepEqual(ui.effect, [100]);
    assert.equal(ui.filter.exposure, 0.5);
    assert.ok(ui.history.includes('Set Blend Mode'));
  });
  check(`UI: the Masks tab's Add mask > Rectangle adds a mask to the scene layer (${JSON.stringify(ui.uiMasks)})`, () => {
    assert.equal(ui.clickMasks, true);
    assert.equal(ui.addMaskBtn, true);
    assert.equal(ui.rectItem, true);
    assert.deepEqual(ui.uiMasks, ['rectangle']);
    assert.ok(ui.history.includes('Add Mask'));
  });
  check('UI: no React / runtime errors logged', () => { assert.deepEqual(ui.logs, []); });

  const gpuErrors = logs.filter((l) => /WGSL|validation|GPUValidationError|Invalid ShaderModule|\[scene3d\]/i.test(l));
  check('no WebGPU validation / WGSL / scene3d errors logged by the page', () => { assert.deepEqual(gpuErrors, []); });

  console.log(`\n  (perf: a ${I.items400}-item scene renders + composites in ${I.perf400} ms per frame at ${320}x${180}, readback included)`);
  console.log(`\n✓ all ${passed} GPU checks passed`);
} catch (err) {
  console.error('\n✖ gpu:scene3d failed:', err && err.stack ? err.stack : err);
  process.exitCode = 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
