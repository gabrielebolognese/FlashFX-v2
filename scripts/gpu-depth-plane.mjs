// GPU harness for B100 (depth from a single frame + the Scene3D depth plane). Local only (Chrome with WebGPU; part B
// also needs ffmpeg + network on first run for the model). NOT part of `npm test`:  npm run gpu:depth-plane
//
// Part A - the REAL WebGPURenderer offscreen (the export / render_frame renderer) in headless Chrome, read back
// byte-exact (scripts/lib/headless-gpu.mjs):
//  1. the textured scene3d module compiles, its pipelines build, no module has errors;
//  2. the textured mesh pass == the CPU raster twin (core/scene3d/raycast.ts with the WebGPU-style bilinear sample)
//     on interior pixels: start view with strong relief, an orbited camera over fill / cut / fade edges with a
//     backdrop behind, a picture with alpha (solid + fringe passes), a transparent plane, a textured ground plane;
//  3. the start view IS the picture: the depth plane renders the same pixels as the plain image layer;
//  4. parallax: under a camera truck the near marker moves twice as far as the far one (depthScale 0.5), both
//     within a pixel of the analytic projection;
//  5. a VIDEO picture follows the video layer's own timing (0.5x, in-point, held outside the clip, the layer
//     hidden) and the container rotation (90 deg);
//  6. export parity (a second device) + out-of-order scrubs are byte-identical;
//  7. BYTE-IDENTICAL to the pre-batch renderer (renderer.ts + scene3dRenderer.ts at the pinned commit, bundled side
//     by side) for frames without a textured surface: untextured scenes, shapes / text / image, a video layer (the
//     refactored upload path), a scene inside a precomp;
//  8. UI: Inspector > 3D Scene shows the depth plane controls (depth scale, edges) and they edit the node; the
//     Image inspector shows the Depth buttons.
// Part B - the real app through the MCP (`npm run mcp:flashfx` stack) with the REAL model (Depth Anything V2 Small,
// transformers.js, WebGPU): agent.estimateDepth on a synthetic photo FlashFX renders itself (near sphere > far
// wall / cube), agent.addDepthPlane (one undo step, start view == the photo, a camera truck moves the near sphere
// more than the far cube), .ffx round trip, export_mp4 == render_frame, a video plane in time with its clip
// (render_frame and export), clear errors, a dead model host fails clearly.
// Optional local founder run: FLASHFX_FOUNDER_CLIP=<path> estimates depth on comp frame 100 of the founder clip and
// reports subject vs background depth + timings (writes only to the OS temp dir; nothing is committed).

import assert from 'node:assert/strict';
import { execFileSync, execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bundleEntry, findChrome, makeTempDir, withHeadlessPage, ROOT } from './lib/headless-gpu.mjs';

// The last commit before B100 touched the renderer (B99 review).
const BASELINE_COMMIT = '84ee273';
const fwd = (p) => p.replace(/\\/g, '/').replace(/\/$/, '');
const ROOT_F = fwd(ROOT);

const PAGE = (baselinePath) => String.raw`
import React from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { WebGPURenderer } from '@/engine/renderer';
${baselinePath ? `import { WebGPURenderer as BaselineRenderer } from '${baselinePath}';` : 'const BaselineRenderer = null;'}
import { resolveFrame, videoLayerSourceFrame } from '@/core/interpolation';
import { createComposition, createImageLayer, createRectangleLayer, createTextLayer, createVideoLayer, createPrecompLayer, createScene3DLayer, createKeyframe } from '@/core/factory';
import { mediaAssetManager } from '@/engine/media/assetManager';
import { videoDecoderPool } from '@/engine/video/videoDecoderPool';
import { addScene3DNode, setScene3DCamera, createDefaultScene3D, updateScene3DLight } from '@/core/scene3d/edit';
import { raycastScene3D, shadeScene3DPixel, scene3dPixelNdc } from '@/core/scene3d/raycast';
import { encodeDepthGrid, fitDepthPlaneToCamera, sampleRgbaBilinear, rotateTextureUV, depthPlanePoint } from '@/core/scene3d/depthPlane';
import { SCENE3D_TEX_WGSL } from '@/engine/scene3dRenderer';
import { useEditorStore } from '@/store/editor';
import { Scene3DInspector } from '@/ui/panels/Scene3DInspector';
import { DepthPanel } from '@/ui/panels/depth/DepthPanel';

const W = 320, H = 180;
const MODULES = [];
{
  const orig = GPUDevice.prototype.createShaderModule;
  GPUDevice.prototype.createShaderModule = function (desc) { const m = orig.call(this, desc); MODULES.push({ m, code: desc.code }); return m; };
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
async function renderExact(r, frame) {
  const gpu = r.offscreenGpu, dev = gpu.device;
  const tex = dev.createTexture({ size: [W, H], format: gpu.format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
  dev.pushErrorScope('validation');
  r.renderFrameUnsafe(frame, 'offscreen', { targetView: tex.createView(), targetW: W, targetH: H, clearAlpha: 0, depth: 1 });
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
  return t ? await readTex(gpu.device, t.tex, gpu.format, t.w, t.h) : null;
}
const diffPx = (a, b) => { let m = 0, n = 0; for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); if (d > 0) n++; if (d > m) m = d; } return { max: m, n }; };
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
const pxAt = (px, x, y) => { const i = (y * W + x) * 4; return [px[i], px[i + 1], px[i + 2], px[i + 3]]; };

// ---- synthetic pictures (straight RGBA kept for the twin) ----
const TEX = {};
const BITMAPS = {};
async function makePicture(id, w, h, paint) {
  const c = new OffscreenCanvas(w, h);
  const g = c.getContext('2d', { willReadFrequently: true });
  const img = g.createImageData(w, h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const p = paint(x, y); const i = (y * w + x) * 4; img.data[i] = p[0]; img.data[i + 1] = p[1]; img.data[i + 2] = p[2]; img.data[i + 3] = p[3] ?? 255; }
  g.putImageData(img, 0, 0);
  TEX[id] = { data: img.data, w, h };
  BITMAPS[id] = await createImageBitmap(c, { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
  return c;
}
// Video frames (coded 64 x 48, shown upright 48 x 64 with rotation 90): solid colour by index + a white coded corner.
const VID = { frames: [], data: [], w: 64, h: 48 };
const vidColour = (i) => [(i * 12) % 256, 255 - ((i * 12) % 256), (i * 37) % 256];
function makeVideoFrames(n) {
  for (let i = 0; i < n; i++) {
    const c = new OffscreenCanvas(VID.w, VID.h);
    const g = c.getContext('2d', { willReadFrequently: true });
    const [r0, g0, b0] = vidColour(i);
    g.fillStyle = 'rgb(' + r0 + ',' + g0 + ',' + b0 + ')'; g.fillRect(0, 0, VID.w, VID.h);
    g.fillStyle = '#fff'; g.fillRect(0, 0, VID.w / 2, VID.h / 2);
    VID.data.push(g.getImageData(0, 0, VID.w, VID.h).data);
    VID.frames.push(new VideoFrame(c, { timestamp: i * 33333 }));
  }
}
let ROT = 0;
const sampler = (tex, u, v) => {
  if (tex.kind === 'image') { const t = TEX[tex.assetId]; return t ? sampleRgbaBilinear(t.data, t.w, t.h, u, v) : null; }
  const d = VID.data[tex.sourceFrame];
  if (!d) return null;
  const [cu, cv] = rotateTextureUV(u, v, ROT);
  return sampleRgbaBilinear(d, VID.w, VID.h, cu, cv);
};

// ---- twin comparison on interior pixels ----
const SAMPLES = [[0.375, 0.125], [0.875, 0.375], [0.125, 0.625], [0.625, 0.875], [-0.25, -0.25], [0.5, -0.25], [1.25, -0.25], [-0.25, 0.5], [1.25, 0.5], [-0.25, 1.25], [0.5, 1.25], [1.25, 1.25]];
function frag(scene, ndc) {
  const h = raycastScene3D(scene, ndc[0], ndc[1], sampler);
  // A textured surface whose vertex alpha varies (fade edges) is piecewise linear per triangle: a pixel shared by two
  // triangles resolves each one's value extrapolated to the centre, so interior there means ONE triangle.
  const part = (x) => !x ? null : { key: x.index + (x.texel ? (x.alpha >= 0.999 ? 'S' : 'F') + ((x.item.mesh.minAlpha ?? 1) < 1 ? '#' + x.triangle : '') : (x.item.mesh.key.includes('"smooth"') ? '' : ':' + x.normal.map((v) => v.toFixed(3)).join(','))), uv: x.uv };
  return { o: part(h.opaque), t: h.transparent.map(part) };
}
function sameSurface(a, b) {
  const one = (p, q) => {
    if (!p || !q) return p === q;
    if (p.key !== q.key) return false;
    if (p.uv && q.uv && (Math.abs(p.uv[0] - q.uv[0]) > 0.02 || Math.abs(p.uv[1] - q.uv[1]) > 0.02)) return false;
    return true;
  };
  return one(a.o, b.o) && a.t.length === b.t.length && a.t.every((x, i) => one(x, b.t[i]));
}
function compareScene(px, scene, step = 2) {
  let maxErr = 0, worst = null, n = 0, bg = 0, bgBad = 0;
  const errs = [];
  for (let y = 0; y < H; y += step) for (let x = (y / step) % 2; x < W; x += step) {
    const ndc = scene3dPixelNdc(W, H, x + 0.5, y + 0.5);
    const f = frag(scene, ndc);
    let same = true;
    for (const [sx, sy] of SAMPLES) if (!sameSurface(frag(scene, scene3dPixelNdc(W, H, x + sx, y + sy)), f)) { same = false; break; }
    if (!same) continue;
    const i = (y * W + x) * 4;
    if (!f.o && f.t.length === 0) { bg++; if (px[i + 3] !== 0) bgBad++; continue; }
    const e = shadeScene3DPixel(scene, ndc[0], ndc[1], sampler);
    n++;
    let pe = 0;
    for (let c = 0; c < 4; c++) { const d = Math.abs(px[i + c] - clamp01(e[c]) * 255); pe = Math.max(pe, d); if (d > maxErr) { maxErr = d; worst = [x, y, c, px[i + c], Math.round(clamp01(e[c]) * 2550) / 10]; } }
    errs.push(pe);
  }
  errs.sort((a, b) => a - b);
  const p99 = errs.length ? errs[Math.min(errs.length - 1, Math.floor(errs.length * 0.99))] : 0;
  return { maxErr: Math.round(maxErr * 100) / 100, p99: Math.round(p99 * 100) / 100, worst, n, bg, bgBad };
}

let r = null, r2 = null, base = null;
const out = { info: {}, twin: {}, sem: {}, parity: {}, identity: {}, ui: {}, perf: {} };
const subComps = new Map();
const ctx = { getComposition: (id) => subComps.get(id) ?? null };
const compOf = (layers) => {
  const comp = createComposition('t', { width: W, height: H, frameRate: 30, durationFrames: 90, backgroundColor: [0, 0, 0, 1] });
  for (const l of comp.background.layers) l.enabled = false;
  comp.layers = layers;
  return comp;
};
const resolve = (layers, frame = 0) => resolveFrame(compOf(layers), frame, ctx);
const sceneLayer = (scene, id) => { const l = createScene3DLayer('scene', W, H, 90, 'empty'); if (id) l.id = id; l.scene3d = scene; return l; };
const C0 = { target: [0, 0, 0], distance: 6, azimuth: 0, elevation: 0, roll: 0, fov: 35 };
const gridOf = (cols, rows, f) => { const v = new Float32Array(cols * rows); for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) v[j * cols + i] = f(i / (cols - 1), j / (rows - 1)); return encodeDepthGrid(v, cols, rows); };
const RELIEF = () => gridOf(40, 30, (u, v) => 0.5 + 0.45 * Math.sin(u * 9) * Math.cos(v * 7));
const DISC = () => gridOf(48, 36, (u, v) => (Math.hypot((u - 0.4) * 4 / 3, v - 0.5) < 0.24 ? 0.9 : 0.1 + 0.1 * v));
const FOOT = { cx: 0.5, cy: 0.5, w: 240 / 320 };
function planeScene(grid, opts = {}) {
  const f = fitDepthPlaneToCamera(C0, W / H, opts.aspect ?? 4 / 3, opts.footprint === null ? undefined : (opts.footprint ?? FOOT));
  let s = setScene3DCamera(createDefaultScene3D('empty'), { ...C0, ...(opts.camera ?? {}) });
  if (opts.backdrop) s = addScene3DNode(s, { id: 'back', mesh: { kind: 'box', width: 30, height: 30, depth: 0.2 }, position: [0, 0, -4], material: { baseColor: [0.1, 0.2, 0.9], shading: 0 } }).scene;
  s = addScene3DNode(s, { id: 'dp', mesh: { kind: 'depthPlane', grid, width: f.width, aspect: opts.aspect ?? 4 / 3, fov: f.fov, offsetX: f.offsetX, offsetY: f.offsetY, depthScale: opts.depthScale ?? 0.6, edge: opts.edge ?? 'fill' }, position: f.position, rotation: f.rotation, material: { baseColor: [1, 1, 1], shading: 0, ...(opts.opacity !== undefined ? { opacity: opts.opacity } : {}), texture: opts.texture ?? { kind: 'image', assetId: 'pic' } } }).scene;
  return s;
}
const STAGES = {};
STAGES.setup = async () => {
  if (!navigator.gpu || !(await navigator.gpu.requestAdapter())) return { noAdapter: true };
  r = new WebGPURenderer();
  if (!(await r.initializeOffscreen(W, H))) return { initFailed: true };
  r2 = new WebGPURenderer();
  if (!(await r2.initializeOffscreen(W, H))) return { initFailed: true };
  base = BaselineRenderer ? new BaselineRenderer() : null;
  if (base && !(await base.initializeOffscreen(W, H))) return { initFailed: true };
  await makePicture('pic', 240, 180, (x, y) => [Math.round(128 + 100 * Math.sin(x / 37)), Math.round(40 + y), Math.round(128 + 100 * Math.cos((x + y) / 53))]);
  await makePicture('alpha', 240, 180, (x, y) => (x < 80 ? [230, 60, 40, 255] : x < 160 ? [40, 220, 90, 128] : [250, 250, 250, 0]));
  await makePicture('markers', 240, 180, (x, y) => (Math.hypot(x - 96, y - 90) < 7 ? [255, 0, 0] : Math.hypot(x - 192, y - 40) < 7 ? [0, 0, 255] : [110, 110, 110]));
  await makePicture('ground', 128, 128, (x, y) => [Math.round(60 + 150 * x / 127), Math.round(60 + 150 * y / 127), 90]);
  makeVideoFrames(24);
  const origGet = mediaAssetManager.getImageBitmap.bind(mediaAssetManager);
  mediaAssetManager.getImageBitmap = (id) => BITMAPS[id] ?? origGet(id);
  const src = { getFrame: (assetId, i) => (assetId === 'vid' ? VID.frames[i] ?? null : null) };
  for (const x of [r, r2, base]) if (x) { x.setVideoFrameSource(src); await renderExact(x, resolve([createRectangleLayer('w', 10, 10, 4, 4, [1, 1, 1, 1], 90)])); }
  return { ok: true, baseline: !!base };
};
STAGES.compile = async () => {
  const fr = resolve([sceneLayer(planeScene(RELIEF()))]);
  await renderExact(r, fr);
  const infos = [];
  for (const { m, code } of MODULES) infos.push({ code, info: await m.getCompilationInfo() });
  const mine = infos.find((x) => x.code === SCENE3D_TEX_WGSL);
  out.info.compiled = !!mine;
  out.info.compileErrors = mine ? mine.info.messages.filter((m) => m.type === 'error').map((m) => m.message) : ['textured module never created'];
  out.info.allErrors = infos.flatMap((x) => x.info.messages.filter((m) => m.type === 'error').map((m) => m.message));
  out.info.available = r.scene3d.isAvailable(r.offscreenGpu.device);
  out.info.texAvailable = r.scene3d.isTextureAvailable(r.offscreenGpu.device);
  out.info.modules = MODULES.length;
};
STAGES.twins = async () => {
  const twin = async (name, scene, frame = 0) => {
    const layer = sceneLayer(scene);
    const fr = resolve([layer], frame);
    const res = await renderExact(r, fr);
    const raw = await sceneTex(r, layer.id);
    const rs = fr.layers.find((x) => x.id === layer.id).scene3d;
    if (window.__ONLY_TWIN && !name.includes(window.__ONLY_TWIN)) return { raw, rs, res };
    out.twin[name] = { err: res.err, items: rs.items.length, raw: raw ? compareScene(raw, rs) : null };
    const wp = out.twin[name].raw && out.twin[name].raw.worst;
    if (window.__DEBUG_TWIN && wp) {
      const ndc = scene3dPixelNdc(W, H, wp[0] + 0.5, wp[1] + 0.5);
      const h = raycastScene3D(rs, ndc[0], ndc[1], sampler);
      const d = (x) => x && { i: x.index, tri: x.triangle, t: +x.t.toFixed(5), a: x.alpha !== undefined ? +x.alpha.toFixed(4) : null, va: x.vertexAlpha !== undefined ? +x.vertexAlpha.toFixed(4) : null, uv: x.uv && x.uv.map((v) => +v.toFixed(4)), texel: x.texel && x.texel.map((v) => Math.round(v * 255)) };
      out.twin[name].debug = { opaque: d(h.opaque), transparent: h.transparent.map(d), gpu: pxAt(raw, wp[0], wp[1]), twin: shadeScene3DPixel(rs, ndc[0], ndc[1], sampler).map((v) => Math.round(v * 2550) / 10) };
    }
    return { raw, rs, res };
  };
  const a = await twin('start view, strong relief (keep)', planeScene(RELIEF(), { edge: 'keep', depthScale: 0.8 }));
  // The start view IS the picture: every pixel of the picture footprint == the picture's bilinear sample there.
  let worst = 0, n = 0;
  for (let y = 2; y < H - 2; y++) for (let x = 42; x < 278; x++) {
    const u = (x + 0.5 - 40) / 240, v = (y + 0.5) / 180;
    const e = sampleRgbaBilinear(TEX.pic.data, 240, 180, u, v);
    const p = pxAt(a.raw, x, y);
    for (let c = 0; c < 3; c++) worst = Math.max(worst, Math.abs(p[c] - e[c] * 255));
    n++;
  }
  out.sem.startViewIsPicture = { worst: Math.round(worst * 100) / 100, n };
  const orbit = { azimuth: 16, elevation: 9, distance: 5.4 };
  await twin('orbited camera, fill edges (torn + backfilled), backdrop behind', planeScene(DISC(), { camera: orbit, backdrop: true }));
  await twin('orbited camera, cut edges (backdrop through the tear)', planeScene(DISC(), { camera: orbit, backdrop: true, edge: 'cut' }));
  await twin('orbited camera, fade edges (fringe pass)', planeScene(DISC(), { camera: orbit, backdrop: true, edge: 'fade' }));
  await twin('picture with alpha (solid / half / clear) over a backdrop', planeScene(RELIEF(), { backdrop: true, texture: { kind: 'image', assetId: 'alpha' }, depthScale: 0.4 }));
  await twin('transparent plane (opacity 0.6) over a backdrop', planeScene(DISC(), { backdrop: true, opacity: 0.6, camera: orbit }));
  let g = setScene3DCamera(createDefaultScene3D('empty'), { distance: 7, elevation: 25, azimuth: 20, fov: 40 });
  g = addScene3DNode(g, { id: 'ground', mesh: { kind: 'plane', width: 8, depth: 8 }, material: { shading: 1, texture: { kind: 'image', assetId: 'ground' } } }).scene;
  g = addScene3DNode(g, { id: 'cube', mesh: { kind: 'box', width: 1.2, height: 1.2, depth: 1.2 }, position: [0, 0.6, 0], material: { baseColor: [0.85, 0.65, 0.13] } }).scene;
  await twin('textured ground plane (interpolated UVs, lit) + an untextured cube', g);
};
STAGES.semantics = async () => {
  {
    // Start view == the plain image layer showing the same picture at the same place.
    const img = createImageLayer('pic', W / 2, H / 2, 'pic', 240, 180, 'image/png', 1, 90);
    const fi = await renderExact(r, resolve([img]));
    const fs = await renderExact(r, resolve([sceneLayer(planeScene(DISC(), { depthScale: 0.7 }))]));
    let worst = 0, sum = 0, n = 0;
    for (let y = 2; y < H - 2; y++) for (let x = 42; x < 278; x++) {
      const a = pxAt(fi.px, x, y), b = pxAt(fs.px, x, y);
      for (let c = 0; c < 3; c++) { const d = Math.abs(a[c] - b[c]); worst = Math.max(worst, d); sum += d; n++; }
    }
    out.sem.imageLayer = { worst, mean: Math.round((sum / n) * 1000) / 1000, err: fs.err };
  }
  {
    // Parallax under a camera truck: near red marker (depth 1) vs far blue marker (depth 0); depthScale 0.5.
    const grid = gridOf(48, 36, (u, v) => (Math.hypot((u - 0.4) * 4 / 3, v - 0.5) < 0.12 ? 1 : 0));
    let s = planeScene(grid, { depthScale: 0.5, texture: { kind: 'image', assetId: 'markers' } });
    s = { ...s, camera: { ...s.camera, targetX: { ...s.camera.targetX, keyframes: [createKeyframe(0, 0), createKeyframe(30, 0.35)] } } };
    const layer = sceneLayer(s);
    const blob = (px, want) => { let sx = 0, sy = 0, k = 0; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const p = pxAt(px, x, y); if (want(p)) { sx += x + 0.5; sy += y + 0.5; k++; } } return k ? [sx / k, sy / k, k] : null; };
    const red = (p) => p[0] > 180 && p[1] < 70 && p[2] < 70, blue = (p) => p[2] > 180 && p[0] < 70 && p[1] < 70;
    const proj = (fr, u, v, d) => { const rs = fr.layers.find((x) => x.id === layer.id).scene3d; const src = s.nodes.find((n) => n.id === 'dp').mesh; const p = depthPlanePoint(src, u, v, d); const it = rs.items.find((i) => i.nodeId === 'dp'); const m = it.mvp; const cx = m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], cy = m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13], cw = m[3] * p[0] + m[7] * p[1] + m[11] * p[2] + m[15]; return [(cx / cw + 1) / 2 * W, (1 - cy / cw) / 2 * H]; };
    const at = async (f) => { const fr = resolve([layer], f); const res = await renderExact(r, fr); return { fr, px: res.px, err: res.err }; };
    const f0 = await at(0), f30 = await at(30);
    const r0 = blob(f0.px, red), r1 = blob(f30.px, red), b0 = blob(f0.px, blue), b1 = blob(f30.px, blue);
    out.sem.parallax = {
      err: f0.err || f30.err, red: [r0, r1], blue: [b0, b1],
      // The dots are centred on texel centres (texel 96 -> u = 96.5 / 240).
      redProj: [proj(f0.fr, 96.5 / 240, 90.5 / 180, 1), proj(f30.fr, 96.5 / 240, 90.5 / 180, 1)],
      blueProj: [proj(f0.fr, 192.5 / 240, 40.5 / 180, 0), proj(f30.fr, 192.5 / 240, 40.5 / 180, 0)],
    };
  }
  {
    // A video picture: the frame the (hidden) video layer shows, through its own timing, rotated 90 deg upright.
    ROT = 90;
    const origRot = videoDecoderPool.getSourceRotation.bind(videoDecoderPool);
    videoDecoderPool.getSourceRotation = (id) => (id === 'vid' ? 90 : origRot(id));
    const clip = createVideoLayer('clip', W / 2, H / 2, 'vid', 48, 64, 24 / 30, 30, 30);
    clip.inPoint = 6; clip.outPoint = 36; clip.visible = false;
    clip.video = { ...clip.video, playbackRate: 0.5 };
    const s = planeScene(gridOf(12, 16, (u, v) => 0.3 + 0.3 * v), { aspect: 48 / 64, footprint: null, texture: { kind: 'video', layerId: clip.id }, depthScale: 0.3 });
    const layer = sceneLayer(s);
    const rows = [];
    for (const f of [0, 6, 7, 12, 21, 35, 60]) {
      const fr = resolveFrame(compOf([clip, layer]), f, ctx);
      const res = await renderExact(r, fr);
      const raw = await sceneTex(r, layer.id);
      const rs = fr.layers.find((x) => x.id === layer.id).scene3d;
      const want = videoLayerSourceFrame(clip, Math.max(6, Math.min(35, f)), 30);
      rows.push({ f, want, tex: rs.items[0]?.material.texture?.sourceFrame, low: pxAt(raw, W / 2, Math.round(H * 0.75)), corner: pxAt(raw, Math.round(W / 2 + 25), Math.round(H * 0.2)), twin: compareScene(raw, rs, 3), err: res.err });
    }
    out.sem.video = { rows, colours: rows.map((x) => vidColour(x.want)) };
    videoDecoderPool.getSourceRotation = origRot;
    ROT = 0;
  }
};
STAGES.parity = async () => {
  const frames = [
    ['start view', resolve([sceneLayer(planeScene(RELIEF()), 'pA')])],
    ['orbit + fill', resolve([sceneLayer(planeScene(DISC(), { camera: { azimuth: 16, elevation: 9 }, backdrop: true }), 'pB')])],
    ['alpha picture', resolve([sceneLayer(planeScene(RELIEF(), { texture: { kind: 'image', assetId: 'alpha' }, backdrop: true }), 'pC')])],
  ];
  const first = [];
  for (const [, fr] of frames) first.push((await renderExact(r, fr)).px);
  for (let i = 0; i < frames.length; i++) {
    const other = (await renderExact(r2, frames[i][1])).px;
    const again = (await renderExact(r, frames[frames.length - 1 - i][1])).px;
    out.parity[frames[i][0]] = { device: diffPx(first[i], other), scrub: diffPx(first[frames.length - 1 - i], again) };
  }
};
STAGES.identity = async () => {
  if (!base) { out.identity.skipped = true; return; }
  const cases = [];
  cases.push(['default scene3d (no texture)', [sceneLayer(createDefaultScene3D('default'))]]);
  let rich = setScene3DCamera(createDefaultScene3D('empty'), { distance: 7, elevation: 18, azimuth: 25, fov: 40 });
  rich = addScene3DNode(rich, { id: 'ground', mesh: { kind: 'plane', width: 9, depth: 9 }, material: { baseColor: [0.2, 0.22, 0.26], pattern: { kind: 'check', color: [0.32, 0.34, 0.4], scale: 0.75 } } }).scene;
  rich = addScene3DNode(rich, { id: 'box', mesh: { kind: 'box', width: 1.3, height: 1.6, depth: 1.1 }, position: [-1.6, 0.8, 0], material: { baseColor: [0.62, 0.1, 0.1], pattern: { kind: 'plaid', color: [0.1, 0.1, 0.12], scale: 0.4 } } }).scene;
  rich = addScene3DNode(rich, { id: 'ghost', mesh: { kind: 'sphere', radius: 0.5 }, position: [0.8, 0.9, 1], material: { baseColor: [1, 0.3, 0.6], opacity: 0.55 } }).scene;
  rich = updateScene3DLight(rich, 'rim', { intensity: 0.9 });
  cases.push(['planes + patterns + a transparent sphere (no texture)', [sceneLayer(rich)]]);
  cases.push(['shape + text + image (no scene)', [createRectangleLayer('a', 80, 60, 90, 50, [0.9, 0.3, 0.2, 1], 90), createTextLayer('text', 200, 120, 'Depth', 90), createImageLayer('pic', 160, 90, 'pic', 240, 180, 90)]]);
  const v = createVideoLayer('clip', W / 2, H / 2, 'vid', 64, 48, 24 / 30, 30, 30);
  cases.push(['video layer (refactored upload path)', [v]]);
  const inner = createComposition('inner', { width: W, height: H, frameRate: 30, durationFrames: 90, backgroundColor: [0, 0, 0, 0] });
  for (const l of inner.background.layers) l.enabled = false;
  inner.layers = [sceneLayer(createDefaultScene3D('default'))];
  subComps.set(inner.id, inner);
  const pc = createPrecompLayer('pc', inner.id, 90);
  pc.transform.position.defaultValue = [W / 2, H / 2];
  cases.push(['scene inside a precomp', [pc]]);
  for (const [name, layers] of cases) {
    for (const f of [0, 7]) {
      const fr = resolve(layers, f);
      const a = await renderExact(r, fr), b = await renderExact(base, fr);
      out.identity[name + ' f' + f] = { ...diffPx(a.px, b.px), err: a.err || b.err };
    }
  }
};
STAGES.ui = async () => {
  const s = planeScene(DISC());
  const layer = sceneLayer(s);
  const img = createImageLayer('pic', W / 2, H / 2, 'pic', 240, 180, 'image/png', 1, 90);
  const comp = compOf([layer, img]);
  useEditorStore.setState({ composition: comp });
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  flushSync(() => root.render(React.createElement('div', null, React.createElement(Scene3DInspector, { layer }), React.createElement(DepthPanel, { layer: img }))));
  await new Promise((res) => setTimeout(res, 50));
  const controls = host.querySelector('[data-depth-plane-controls]');
  out.ui.controls = !!controls;
  out.ui.text = controls ? controls.textContent.slice(0, 160) : null;
  const slider = host.querySelector('[data-depth-scale]');
  if (slider) {
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(slider, '30');
    slider.dispatchEvent(new Event('input', { bubbles: true }));
  }
  const cutBtn = controls ? [...controls.querySelectorAll('button')].find((b) => b.textContent === 'Cut') : null;
  cutBtn?.click();
  await new Promise((res) => setTimeout(res, 20));
  const node = useEditorStore.getState().composition.layers.find((l) => l.id === layer.id).scene3d.nodes.find((n) => n.id === 'dp');
  out.ui.after = { depthScale: node.mesh.depthScale, edge: node.mesh.edge, grid: node.mesh.grid.cols + 'x' + node.mesh.grid.rows };
  const depth = host.querySelector('[data-depth-panel]');
  out.ui.depthPanel = depth ? [...depth.querySelectorAll('button')].map((b) => b.textContent.trim()) : null;
  root.unmount();
};
STAGES.perf = async () => {
  const fr = resolve([sceneLayer(planeScene(gridOf(160, 120, (u, v) => 0.5 + 0.4 * Math.sin(u * 20) * Math.cos(v * 15)), { camera: { azimuth: 10 } }))]);
  await renderExact(r, fr);
  const t = performance.now();
  for (let i = 0; i < 5; i++) await renderExact(r, fr);
  out.perf.ms = Math.round((performance.now() - t) / 5 * 10) / 10;
};
window.__dp = async (name) => { const t = performance.now(); const res = await STAGES[name](); return { ms: Math.round(performance.now() - t), res }; };
window.__dpOut = () => out;
`;

if (!findChrome()) {
  console.error('✖ gpu:depth-plane needs Chrome/Chromium/Edge with WebGPU (set CHROME_PATH).');
  process.exit(2);
}

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log(`  ✓ ${name}`); };
const dir = makeTempDir('gpu-depth-plane-');
if (process.env.GPU_DEPTH_NO_RENDERER) console.log('gpu:depth-plane - part A skipped (GPU_DEPTH_NO_RENDERER)');
else {
  console.log('gpu:depth-plane - part A (renderer)');
  let baselinePath = null;
  if (!process.env.GPU_DEPTH_NO_BASELINE) try {
    const rewrite = (src) => src.replace(/from '\.\.\//g, `from '${ROOT_F}/src/`).replace(/from '\.\/scene3dRenderer'/g, `from './scene3dRenderer-baseline'`).replace(/from '\.\/(?!scene3dRenderer-baseline)/g, `from '${ROOT_F}/src/engine/`);
    const ren = execSync(`git show ${BASELINE_COMMIT}:src/engine/renderer.ts`, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const s3d = execSync(`git show ${BASELINE_COMMIT}:src/engine/scene3dRenderer.ts`, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    baselinePath = `${fwd(dir)}/renderer-baseline.ts`;
    writeFileSync(baselinePath, rewrite(ren));
    writeFileSync(`${fwd(dir)}/scene3dRenderer-baseline.ts`, rewrite(s3d));
  } catch (e) {
    console.warn(`  (baseline ${BASELINE_COMMIT} unavailable - skipping the byte-identity checks: ${e.message.split('\n')[0]})`);
  }
  await bundleEntry(PAGE(baselinePath), dir);
  const { value } = await withHeadlessPage({ dir, timeoutMs: 600000 }, async (page) => {
    await page.evaluate(`import('/bundle.js').then(() => { window.__ONLY_TWIN = ${JSON.stringify(process.env.GPU_DEPTH_ONLY_TWIN ?? '')}; window.__DEBUG_TWIN = ${!!process.env.GPU_DEPTH_DEBUG}; return true; })`);
    const times = [];
    const stages = process.env.GPU_DEPTH_STAGES ? process.env.GPU_DEPTH_STAGES.split(',') : ['setup', 'compile', 'twins', 'semantics', 'parity', 'identity', 'ui', 'perf'];
    for (const name of stages) {
      const st = await page.evaluate(`window.__dp(${JSON.stringify(name)})`);
      times.push(`${name} ${st.ms}`);
      if (process.env.GPU_DEPTH_PROGRESS) console.log(`  .. ${name} ${st.ms} ms`);
      if (name === 'setup' && (!st.res || !st.res.ok)) return { value: st.res };
    }
    console.log(`  (stage times ms: ${times.join(', ')})`);
    return { value: await page.evaluate('window.__dpOut()') };
  });
  if (!value || value.noAdapter) throw new Error('no WebGPU adapter in headless Chrome');
  if (value.initFailed) throw new Error('offscreen renderer init failed');
  if (process.env.GPU_DEPTH_DUMP) console.log(JSON.stringify(value, null, 1));
  const I = value.info;
  check(`the textured scene3d module compiles and its pipelines build (${I.modules} modules, no errors anywhere)`, () => {
    assert.equal(I.compiled, true);
    assert.deepEqual(I.compileErrors, []);
    assert.deepEqual(I.allErrors, []);
    assert.equal(I.available, true);
    assert.equal(I.texAvailable, true);
  });
  for (const [name, t] of Object.entries(value.twin)) {
    check(`textured mesh pass == CPU twin: ${name} (max err ${t.raw?.maxErr}/255, 99th pct ${t.raw?.p99}/255 over ${t.raw?.n} interior px; ${t.raw?.bg} background px alpha 0)`, () => {
      assert.equal(t.err, null);
      assert.ok(t.raw && t.raw.n > 500, 'enough interior pixels');
      assert.ok(t.raw.maxErr <= 3.5, JSON.stringify(t.raw.worst));
      assert.ok(t.raw.p99 <= 1.6);
      assert.equal(t.raw.bgBad, 0);
    });
  }
  const S = value.sem;
  check(`the start view IS the picture: every interior pixel == the picture's bilinear sample (worst ${S.startViewIsPicture.worst}/255 over ${S.startViewIsPicture.n} px, relief 0.8) and == the plain image layer (worst ${S.imageLayer.worst}, mean ${S.imageLayer.mean}/255)`, () => {
    assert.ok(S.startViewIsPicture.worst <= 2.5);
    assert.equal(S.imageLayer.err, null);
    assert.ok(S.imageLayer.worst <= 3 && S.imageLayer.mean <= 0.5);
  });
  const P = S.parallax;
  const dRed = Math.hypot(P.red[1][0] - P.red[0][0], P.red[1][1] - P.red[0][1]);
  const dBlue = Math.hypot(P.blue[1][0] - P.blue[0][0], P.blue[1][1] - P.blue[0][1]);
  const projErr = Math.max(...[0, 1].flatMap((k) => [Math.hypot(P.red[k][0] - P.redProj[k][0], P.red[k][1] - P.redProj[k][1]), Math.hypot(P.blue[k][0] - P.blueProj[k][0], P.blue[k][1] - P.blueProj[k][1])]));
  check(`parallax: a camera truck moves the near marker ${dRed.toFixed(2)} px and the far one ${dBlue.toFixed(2)} px (ratio ${(dRed / dBlue).toFixed(3)}, expected 2 at depthScale 0.5); every marker within ${projErr.toFixed(2)} px of its analytic projection`, () => {
    assert.equal(P.err, null);
    assert.ok(dBlue > 8, 'the far marker moves');
    assert.ok(Math.abs(dRed / dBlue - 2) < 0.08);
    assert.ok(projErr < 0.75);
  });
  const V = S.video;
  check(`a VIDEO picture follows its hidden layer's timing (0.5x from f6, held outside the clip): source frames ${V.rows.map((x) => `f${x.f}->${x.want}`).join(' ')}, rotated 90 deg upright (coded top-left corner shows top-right), == twin`, () => {
    V.rows.forEach((row, i) => {
      assert.equal(row.err, null);
      assert.equal(row.tex, row.want, `frame ${row.f} resolves source frame ${row.want}`);
      const want = V.colours[i];
      for (let c = 0; c < 3; c++) assert.ok(Math.abs(row.low[c] - want[c]) <= 3, `frame ${row.f} colour ${row.low} vs ${want}`);
      assert.ok(row.corner[0] > 245 && row.corner[1] > 245 && row.corner[2] > 245, `the white coded corner shows at the upright top-right (${row.corner})`);
      assert.ok(row.twin.maxErr <= 3.5 && row.twin.n > 200, JSON.stringify(row.twin));
    });
    assert.ok(new Set(V.rows.map((x) => x.want)).size >= 4);
  });
  check(`export parity: a second device and out-of-order scrubs give byte-identical depth-plane frames (${Object.keys(value.parity).join(', ')})`, () => {
    for (const p of Object.values(value.parity)) { assert.equal(p.device.max, 0); assert.equal(p.scrub.max, 0); }
  });
  if (value.identity.skipped) console.log('  - byte-identity vs the pinned renderer skipped (no baseline)');
  else check(`frames without a textured surface are byte-identical to the pre-batch renderer (${BASELINE_COMMIT}): ${Object.keys(value.identity).length} frames`, () => {
    for (const [k, d] of Object.entries(value.identity)) { assert.equal(d.err, null, k); assert.equal(d.max, 0, `${k}: ${d.n} bytes differ`); }
  });
  check(`UI: Inspector > 3D Scene shows the depth plane controls ("${value.ui.text?.slice(0, 60)}...") and they edit the node (depth scale ${value.ui.after.depthScale}, edge ${value.ui.after.edge}, grid kept ${value.ui.after.grid}); the Image inspector has ${JSON.stringify(value.ui.depthPanel)}`, () => {
    assert.equal(value.ui.controls, true);
    assert.equal(value.ui.after.depthScale, 0.3);
    assert.equal(value.ui.after.edge, 'cut');
    assert.equal(value.ui.after.grid, '48x36');
    assert.deepEqual(value.ui.depthPanel, ['Estimate depth map', 'Create 3D depth plane']);
  });
  console.log(`  (a 160 x 120 depth plane renders in ${value.perf.ms} ms at ${320} x ${180} headless)`);
}

if (process.env.GPU_DEPTH_NO_MCP) {
  console.log(`\ngpu:depth-plane - ${passed} checks passed (part B skipped)`);
  process.exit(0);
}

// ------------------------------------------------------------------------------------------------
// Part B: the real app through the MCP, with the real model.
// ------------------------------------------------------------------------------------------------
const { connectFlashFx } = await import('../mcp/examples/lib/mcp-client.mjs');
const { decodePng } = await import('./lib/mcp-pixels.mjs');
console.log('gpu:depth-plane - part B (MCP + real model)');
const OUT = process.env.FLASHFX_GPU_OUT ?? join(tmpdir(), 'flashfx-gpu-depth');
const PROFILE = process.env.FLASHFX_DEPTH_PROFILE ?? join(tmpdir(), 'flashfx-gpu-depth-profile');
mkdirSync(OUT, { recursive: true });
const CLIP = join(OUT, 'synthetic-colours.mp4');
if (!existsSync(CLIP)) {
  // Frame n is a flat colour that changes with n (with a soft vertical ramp so the picture is not featureless).
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=gray:size=320x240:rate=30', '-t', '2',
    '-vf', "format=yuv444p,geq=lum='60+6*N+0.1*Y':cb='128+40*sin(N/5)':cr='128+40*cos(N/7)',format=yuv420p", '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '15', '-crf', '12', CLIP]);
}
let mcp = await connectFlashFx({ server: process.env.FLASHFX_SERVER ?? 'dev', extraArgs: ['--profile', PROFILE] });
const render = async (name, frame, width = 640) => {
  const path = join(OUT, `${name}.png`);
  await mcp.call('render_frame', { frame, width, path, inline: false }, { timeoutMs: 300000 });
  return { path, img: decodePng(readFileSync(path)) };
};
const run = async (actionId, args, timeoutMs) => {
  const res = await mcp.action(actionId, args, timeoutMs ? { timeoutMs } : {});
  assert.equal(res.ok, true, `${actionId}: ${JSON.stringify(res).slice(0, 800)}`);
  return res;
};
const runErr = async (actionId, args) => {
  const res = await mcp.call('run_action', { actionId, args }, { allowError: true });
  return String(res.error ?? JSON.stringify(res));
};
const idOf = (res) => (typeof res.result === 'string' ? res.result : res.result?.layerId ?? res.activeLayerId);
const at = (img, x, y) => { const i = (y * img.width + x) * 4; return [img.px[i], img.px[i + 1], img.px[i + 2]]; };
const blob = (img, want) => { let sx = 0, sy = 0, k = 0; for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) if (want(at(img, x, y))) { sx += x; sy += y; k++; } return k ? [sx / k, sy / k, k] : null; };
const isRed = (p) => p[0] > 150 && p[1] < 70 && p[2] < 70;
const isGold = (p) => p[0] > 150 && p[1] > 95 && p[1] < 190 && p[2] < 70;
try {
  await mcp.call('create_project', { name: 'B100 depth plane', format: 'long', frameRate: 30, durationFrames: 60, uiMode: 'pro' }, { timeoutMs: 400000 });
  // 1. A synthetic photo FlashFX renders itself: a red sphere near the camera, the gold cube further back, a check
  //    wall far behind, a check ground receding.
  const scene = idOf(await run('editor.addScene3DLayer', { options: { preset: 'default' } }));
  await run('editor.updateScene3DNode', { layerId: scene, nodeId: 'ground', patch: { material: { pattern: { kind: 'check', color: [0.35, 0.37, 0.42], scale: 0.8 } } } });
  await run('editor.addScene3DNode', { layerId: scene, spec: { id: 'ball', mesh: { kind: 'sphere', radius: 0.45, segments: 32, rings: 20 }, smooth: true, position: [1.9, 0.8, 2.0], material: { baseColor: [0.85, 0.08, 0.06] } } });
  await run('editor.addScene3DNode', { layerId: scene, spec: { id: 'wall', mesh: { kind: 'box', width: 14, height: 6, depth: 0.2 }, position: [0, 3, -4.5], material: { baseColor: [0.55, 0.6, 0.7], pattern: { kind: 'check', color: [0.3, 0.33, 0.4], scale: 0.9 } } } });
  const photo = await render('photo', 0, 640);
  await run('editor.removeLayer', { id: scene });
  const imp = await mcp.call('import_media', { path: photo.path }, { timeoutMs: 600000 });
  const imgId = imp.activeLayerId;
  await run('editor.fitLayerToCanvas', { layerId: imgId });
  const ref = await render('photo-layer', 0, 640);
  const ball0 = blob(ref.img, isRed), cube0 = blob(ref.img, isGold);
  check(`setup: FlashFX rendered a 640 x 360 photo (near red sphere at ${ball0?.slice(0, 2).map(Math.round)}, far gold cube at ${cube0?.slice(0, 2).map(Math.round)}) and imported it as an image layer`, () => {
    assert.equal(photo.img.width, 640);
    assert.ok(ball0 && ball0[2] > 500 && cube0 && cube0[2] > 300);
  });

  // 2. argument errors
  const shapeId = idOf(await run('editor.addShapeLayer', { opts: { type: 'rectangle', x: 100, y: 100, width: 40, height: 40, name: 'not a picture' } }));
  const eShape = await runErr('agent.estimateDepth', { layerId: shapeId });
  const eOpt = await runErr('agent.addDepthPlane', { layerId: imgId, options: { blur: 2 } });
  const eEdge = await runErr('agent.addDepthPlane', { layerId: imgId, options: { edge: 'smear' } });
  const eScale = await runErr('agent.addDepthPlane', { layerId: imgId, options: { depthScale: 2 } });
  await run('editor.removeLayer', { id: shapeId });
  check('clear argument errors: a shape layer, an unknown option, a bad edge mode, depthScale out of range', () => {
    assert.match(eShape, /depth comes from an image or video layer/);
    assert.match(eOpt, /unknown option "blur"/);
    assert.match(eEdge, /"edge" must be one of fill, cut, fade, keep/);
    assert.match(eScale, /"depthScale" must be 0\.\.0\.95/);
  });

  // 3. agent.estimateDepth with the real model
  const est = (await run('agent.estimateDepth', { layerId: imgId }, 1800000)).result;
  const placed = idOf(await run('editor.addImageFromAsset', { assetId: est.assetId, x: 960, y: 540 }));
  await run('editor.fitLayerToCanvas', { layerId: placed });
  const dimg = (await render('depth-map', 0, 640)).img;
  await run('editor.removeLayer', { id: placed });
  const L = (p) => (p[0] + p[1] + p[2]) / 3;
  const mean = (cx, cy, rad) => { let s = 0, k = 0; for (let y = Math.round(cy - rad); y <= cy + rad; y++) for (let x = Math.round(cx - rad); x <= cx + rad; x++) { s += L(at(dimg, x, y)); k++; } return s / k / 255; };
  // The photo is fitted to the 16:9 comp, so a 640-wide render maps 1:1 onto its pixels.
  const pb = blob(photo.img, isRed), pc = blob(photo.img, isGold);
  const dBall = mean(pb[0], pb[1], 5), dCube = mean(pc[0], pc[1], 4), dWall = mean(320, 22, 6), dFloor = mean(80, 340, 6);
  check(`agent.estimateDepth (${est.model}, ${est.backend}/${est.dtype}, ${est.seconds} s, model out ${est.modelWidth} x ${est.modelHeight}) bakes a ${est.width} x ${est.height} depth map: near sphere ${dBall.toFixed(2)} > cube ${dCube.toFixed(2)} > far wall ${dWall.toFixed(2)}; near floor ${dFloor.toFixed(2)} > wall`, () => {
    assert.deepEqual([est.width, est.height, est.source, est.model], [640, 360, 'image', 'depth-anything-v2-small']);
    assert.ok(est.assetId);
    assert.ok(dBall > dCube + 0.05, 'sphere nearer than the cube');
    assert.ok(dCube > dWall + 0.05, 'cube nearer than the wall');
    assert.ok(dFloor > dWall + 0.1, 'the near floor nearer than the far wall');
  });

  // 4. agent.addDepthPlane (estimates again, one undo step, hides the source)
  const before = await mcp.call('get_state');
  const plane = (await run('agent.addDepthPlane', { layerId: imgId, options: { hideSource: true, depthScale: 0.8 } }, 1800000)).result;
  const st = await mcp.call('get_state');
  const sceneL = (await mcp.call('get_layer', { layerId: plane.sceneLayerId })).result;
  const node = sceneL.scene3d.nodes.find((n) => n.id === plane.nodeId);
  const srcAfter = (await mcp.call('get_layer', { layerId: imgId })).result;
  const start = await render('plane-f0', 0, 640);
  let sum = 0, n = 0, worst = 0;
  const box = [2, 2, 638, 358];
  for (let y = box[1]; y < box[3]; y++) for (let x = box[0]; x < box[2]; x++) { const a = at(start.img, x, y), b = at(ref.img, x, y); for (let c = 0; c < 3; c++) { const d = Math.abs(a[c] - b[c]); sum += d; n++; if (d > worst) worst = d; } }
  const startMad = sum / n;
  check(`agent.addDepthPlane (estimated ${plane.estimated}, ${plane.cols} x ${plane.rows} grid, ${plane.seconds} s): a new scene layer + "${node.name}" (edge ${node.mesh.edge}, depthScale ${node.mesh.depthScale}), the source hidden by opacity 0, and the start view == the photo (mean abs diff ${startMad.toFixed(2)}/255, worst ${worst})`, () => {
    assert.equal(plane.estimated, true);
    assert.equal(st.layers.length, before.layers.length + 1);
    assert.equal(node.mesh.kind, 'depthPlane');
    assert.equal(node.mesh.edge, 'fill');
    assert.equal(node.material.texture.kind, 'image');
    assert.equal(srcAfter.transform.opacity.defaultValue, 0, 'hidden by opacity 0 (a clip keeps its sound)');
    assert.ok(startMad < 1.5, 'start view mean diff');
  });
  await mcp.call('undo', {});
  const stU = await mcp.call('get_state');
  const srcUndo = (await mcp.call('get_layer', { layerId: imgId })).result;
  await mcp.call('redo', {});
  const stR = await mcp.call('get_state');
  check(`one undo step removes the plane layer AND unhides the source (${stU.layers.length} layers, opacity ${srcUndo.transform.opacity.defaultValue}); redo restores both`, () => {
    assert.equal(stU.layers.length, before.layers.length);
    assert.equal(srcUndo.transform.opacity.defaultValue, 1);
    assert.equal(stR.layers.length, before.layers.length + 1);
  });

  // 5. parallax: truck the scene camera sideways over 30 frames
  await run('editor.setKeyframes', { layerId: plane.sceneLayerId, propertyPath: 'scene3d.camera.targetX', keyframes: [{ frame: 0, value: 0 }, { frame: 30, value: 0.9 }] });
  const moved = await render('plane-f30', 30, 640);
  const ball1 = blob(moved.img, isRed), cube1 = blob(moved.img, isGold);
  const dB = Math.hypot(ball1[0] - ball0[0], ball1[1] - ball0[1]), dC = Math.hypot(cube1[0] - cube0[0], cube1[1] - cube0[1]);
  check(`parallax through the real app: a camera truck moves the near sphere ${dB.toFixed(1)} px and the farther cube ${dC.toFixed(1)} px`, () => {
    assert.ok(dC > 2, 'the cube moves');
    assert.ok(dB > dC * 1.1, 'the near sphere moves more');
  });

  // 6. .ffx round trip + real export
  const FFX = join(OUT, 'depth-plane.ffx');
  await mcp.call('export_project', { path: FFX }, { timeoutMs: 600000 });
  await mcp.call('import_project', { path: FFX }, { timeoutMs: 600000 });
  const after = await render('plane-f30-reloaded', 30, 640);
  // The bundle re-imports every asset under a fresh id: the plane's picture + its recorded depth map follow.
  const reloaded = (await mcp.call('get_state')).layers.find((l) => l.type === 'scene3d');
  const node2 = (await mcp.call('get_layer', { layerId: reloaded.id })).result.scene3d.nodes.find((x) => x.mesh?.kind === 'depthPlane');
  const depthAsset2 = node2.mesh.depthAssetId;
  check(`export_project -> import_project keeps the depth plane (grid, camera keys; picture + depth asset ids remapped ${est.assetId} -> ${depthAsset2}): frame 30 renders byte-identical (${readFileSync(after.path).equals(readFileSync(moved.path))})`, () => {
    assert.ok(readFileSync(after.path).equals(readFileSync(moved.path)));
    assert.ok(depthAsset2 && depthAsset2 !== est.assetId);
    assert.notEqual(node2.material.texture.assetId, node.material.texture.assetId);
  });
  const MP4 = join(OUT, 'depth-plane.mp4');
  await mcp.call('export_mp4', { path: MP4, width: 640, height: 360, includeAudio: false }, { timeoutMs: 1800000 });
  const ex = execFileSync('ffmpeg', ['-loglevel', 'error', '-i', MP4, '-vf', 'select=eq(n\\,30),scale=640:360:in_color_matrix=bt709:in_range=tv', '-vframes', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { maxBuffer: 64 << 20 });
  let s2 = 0;
  for (let i = 0; i < ex.length; i += 4) s2 += Math.abs(ex[i] - moved.img.px[i]) + Math.abs(ex[i + 1] - moved.img.px[i + 1]) + Math.abs(ex[i + 2] - moved.img.px[i + 2]);
  const madExport = s2 / (ex.length / 4 * 3);
  check(`export_mp4 with the depth plane matches render_frame (mean abs diff ${madExport.toFixed(2)}/255)`, () => assert.ok(madExport < 8));

  // 7. a video picture in time with its clip (render_frame + export)
  const vimp = await mcp.call('import_media', { path: CLIP }, { timeoutMs: 600000 });
  const clipId = vimp.activeLayerId;
  await run('agent.setClipTiming', { layerId: clipId, timing: { startFrame: 0, sourceStart: 0, durationFrames: 60, speed: 0.5 } });
  const st0 = await mcp.call('get_state');
  for (const l of st0.layers) if (l.id !== clipId) await run('editor.removeLayer', { id: l.id });
  const clipRef = [];
  for (const f of [0, 9, 21, 40, 59]) { const im = (await render(`clip-f${f}`, f, 640)).img; clipRef.push(at(im, 320, 180)); }
  const vplane = (await run('agent.addDepthPlane', { layerId: clipId, options: { depthAssetId: depthAsset2, hideSource: true, frame: 0 } }, 1800000)).result;
  const planeCol = [];
  for (const f of [0, 9, 21, 40, 59]) { const im = (await render(`vplane-f${f}`, f, 640)).img; planeCol.push(at(im, 320, 180)); }
  const vErr = Math.max(...planeCol.flatMap((p, i) => p.map((v, c) => Math.abs(v - clipRef[i][c]))));
  check(`a VIDEO depth plane (texture ${vplane.texture}, existing depth map, estimated ${vplane.estimated}) shows the clip's frame at every comp frame (0.5x): centre colours == the clip's own render within ${vErr} levels`, () => {
    assert.equal(vplane.texture, 'video');
    assert.equal(vplane.estimated, false);
    assert.ok(vErr <= 6);
    assert.ok(new Set(clipRef.map((c) => c.join(','))).size >= 4, 'the clip changes over time');
  });
  const MP4V = join(OUT, 'depth-plane-video.mp4');
  await mcp.call('export_mp4', { path: MP4V, width: 640, height: 360, includeAudio: false }, { timeoutMs: 1800000 });
  const exv = execFileSync('ffmpeg', ['-loglevel', 'error', '-i', MP4V, '-vf', 'select=eq(n\\,21),scale=640:360:in_color_matrix=bt709:in_range=tv', '-vframes', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { maxBuffer: 64 << 20 });
  const ref21 = (await render('vplane-f21-ref', 21, 640)).img;
  let s3 = 0;
  for (let i = 0; i < exv.length; i += 4) s3 += Math.abs(exv[i] - ref21.px[i]) + Math.abs(exv[i + 1] - ref21.px[i + 1]) + Math.abs(exv[i + 2] - ref21.px[i + 2]);
  const madV = s3 / (exv.length / 4 * 3);
  check(`export_mp4 decodes the video picture of the depth plane (frame 21 vs render_frame: mean abs diff ${madV.toFixed(2)}/255)`, () => assert.ok(madV < 8));

  // 8. optional founder run (local only, nothing committed)
  const founder = process.env.FLASHFX_FOUNDER_CLIP;
  if (founder && existsSync(founder)) {
    const fimp = await mcp.call('import_media', { path: founder }, { timeoutMs: 900000 });
    const fid = fimp.activeLayerId;
    const fest = (await run('agent.estimateDepth', { layerId: fid, options: { frame: 100 } }, 1800000)).result;
    const fl = idOf(await run('editor.addImageFromAsset', { assetId: fest.assetId, x: 960, y: 540 }));
    const fmap = (await render('founder-depth', 0, 640)).img;
    const fsrc = (await mcp.call('get_layer', { layerId: fl })).result;
    await run('editor.removeLayer', { id: fl });
    const fp = await run('agent.addDepthPlane', { layerId: fid, options: { depthAssetId: fest.assetId, frame: 100, hideSource: true } }, 1800000);
    console.log(`  (founder clip: depth at source frame ${fest.sourceFrame} in ${fest.seconds} s on ${fest.backend}/${fest.dtype}, map ${fest.width} x ${fest.height}, mean depth ${fest.meanDepth}; depth map render ${join(OUT, 'founder-depth.png')}; plane ${fp.result.cols} x ${fp.result.rows}; layer ${fsrc.name})`);
  }
} finally {
  await mcp.close();
}

// 9. a model that cannot load: a fresh profile and a dead model host
process.env.VITE_MODELS_BASE_URL = 'http://127.0.0.1:9/';
mcp = await connectFlashFx({ server: 'dev' });
delete process.env.VITE_MODELS_BASE_URL;
try {
  await mcp.call('create_project', { name: 'B100 no model', format: 'long', frameRate: 30, durationFrames: 30, uiMode: 'pro' }, { timeoutMs: 400000 });
  const imp = await mcp.call('import_media', { path: join(OUT, 'photo.png') }, { timeoutMs: 600000 });
  const res = await mcp.call('run_action', { actionId: 'agent.addDepthPlane', args: { layerId: imp.activeLayerId } }, { allowError: true, timeoutMs: 900000 });
  const msg = String(res.error ?? JSON.stringify(res));
  const st = await mcp.call('get_state');
  check(`no model, no fake depth: "${msg.slice(0, 120)}..." (${st.layers.length} layer, no plane added)`, () => {
    assert.match(msg, /could not be loaded/);
    assert.ok(!st.layers.some((l) => l.type === 'scene3d'));
  });
} finally {
  await mcp.close();
}
console.log(`\ngpu:depth-plane - ${passed} checks passed`);
