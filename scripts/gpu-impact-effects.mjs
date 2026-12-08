// GPU harness for the B91 impact finishing effects. Runs in headless Chrome with WebGPU
// (scripts/lib/headless-gpu.mjs) - NOT part of `npm test` (CI has no GPU); run locally:
//   node scripts/gpu-impact-effects.mjs   (or: npm run gpu:impact-effects)
//
// Every scene renders on the REAL WebGPURenderer (the offscreen one = the export / render_frame renderer)
// into a texture read back byte-exact, and is compared with the CPU twins in core/effects/impactEffects.ts
// fed with the layer's own texels (read back from a plain 1:1 render, so upload colour handling is the
// same on both sides). Proves:
//  1. Every shader module compiles (the image / video / adjustment shader with the new cases, the layer
//     Blur shader with fs_spin).
//  2. BYTE-IDENTICAL to the pre-batch renderer (pinned commit below, bundled side by side) for footage
//     without effects (plain, masked), an image with existing effects (incl. a 1-param film grain and a
//     1-param bulge), gaussian / radial layer Blur and an adjustment layer.
//  3. Video takes filters + the effect stack directly (exposure, split tone, upscale) == the twins.
//  4. Shockwave, halation, upscale, custom split tone == their twins; a keyed shockwave radius moves the
//     ring between two frames; the shockwave and halation also run on an adjustment layer (comp space,
//     premultiplied path) == the twins.
//  5. Grain v2: size gives correlated (coarse) grain, colour decorrelates the channels, frame-pure.
//  6. Spin blur: concentric rings around the centre stay sharp while spokes smear (radial does the
//     opposite); a keyed blur centre moves the sharp point.
//  7. Keyed exposure on an image follows 2^exposure per frame.
//  8. UI + agent: the real Filters tab on a VIDEO layer adds a shockwave (one undo step), the Applied
//     Effects param editor edits its radius, agent.shockwave keys a ring on an adjustment layer (invisible
//     before its start, visible after), applyLayerEffects goes direct on video, setLayerEffectParam fills
//     registry defaults.

import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bundleEntry, findChrome, makeTempDir, runInHeadlessChrome, withHeadlessPage, ROOT } from './lib/headless-gpu.mjs';

// The last commit before B91 touched the renderer.
const BASELINE_COMMIT = '36da129';
const fwd = (p) => p.replace(/\\/g, '/').replace(/\/$/, '');
const ROOT_F = fwd(ROOT);

const PAGE_LIB = String.raw`
const W = 320, H = 180;
const MODULES = [];
{
  const orig = GPUDevice.prototype.createShaderModule;
  GPUDevice.prototype.createShaderModule = function (desc) { const m = orig.call(this, desc); MODULES.push({ m, code: desc.code }); return m; };
}
async function readTex(device, tex, format) {
  const rb = device.createBuffer({ size: W * H * 4, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
  const enc = device.createCommandEncoder();
  enc.copyTextureToBuffer({ texture: tex }, { buffer: rb, bytesPerRow: W * 4 }, [W, H]);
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
const diffPx = (a, b) => { let m = 0, at = -1; for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); if (d > m) { m = d; at = i; } } return { max: m, at: at < 0 ? null : [((at / 4) | 0) % W, ((at / 4) / W) | 0, at % 4] }; };
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);
// Max abs channel error (0..255) over the pixels where keep(x, y), expected(x, y) -> rgba 0..1.
function compareTo(px, expectAt, keep = () => true) {
  let maxErr = 0, worst = null, n = 0;
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (!keep(x, y)) continue;
    const e = expectAt(x, y); if (!e) continue;
    n++;
    const i = (y * W + x) * 4;
    for (let c = 0; c < 4; c++) { const d = Math.abs(px[i + c] - clamp01(e[c]) * 255); if (d > maxErr) { maxErr = d; worst = [x, y, c, px[i + c], Math.round(clamp01(e[c]) * 255)]; } }
  }
  return { maxErr: Math.round(maxErr * 100) / 100, worst, n };
}
const pxAt = (px, x, y) => { const i = (y * W + x) * 4; return [px[i] / 255, px[i + 1] / 255, px[i + 2] / 255, px[i + 3] / 255]; };
`;

const RENDER_ENTRY = (baselinePath) => String.raw`
import { WebGPURenderer } from '@/engine/renderer';
${baselinePath ? `import { WebGPURenderer as BaselineRenderer } from '${baselinePath}';` : 'const BaselineRenderer = null;'}
import { resolveFrame } from '@/core/interpolation';
import { createComposition, createImageLayer, createVideoLayer, createAdjustmentLayer } from '@/core/factory';
import { mediaAssetManager } from '@/engine/media/assetManager';
import { DEFAULT_BLUR } from '@/core/effectDefaults';
import { EFFECT_TYPE as T } from '@/core/effects/effectRegistry';
import * as FX from '@/core/effects/impactEffects';
${PAGE_LIB}

function canvasOf(w, h, draw) { const c = new OffscreenCanvas(w, h); draw(c.getContext('2d'), w, h); return c; }
const PATTERN = canvasOf(W, H, (g) => {
  const grad = g.createLinearGradient(0, 0, W, H);
  grad.addColorStop(0, '#1a2a6c'); grad.addColorStop(0.5, '#b21f1f'); grad.addColorStop(1, '#fdbb2d');
  g.fillStyle = grad; g.fillRect(0, 0, W, H);
  g.strokeStyle = '#0b0b0b'; g.lineWidth = 2; for (let x = 0; x < W; x += 24) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); }
  for (let y = 0; y < H; y += 24) { g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }
  g.fillStyle = '#ffffff'; for (const [x, y, r] of [[60, 50, 6], [200, 120, 9], [250, 40, 4], [130, 140, 5]]) { g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2); g.fill(); }
  g.fillStyle = '#202020'; g.fillRect(150, 20, 40, 30);
});
const RINGS = canvasOf(W, H, (g) => { g.fillStyle = '#000'; g.fillRect(0, 0, W, H); g.strokeStyle = '#fff'; g.lineWidth = 3; for (let r = 8; r < 260; r += 12) { g.beginPath(); g.arc(96, 90, r, 0, Math.PI * 2); g.stroke(); } });
const SPOKES = canvasOf(W, H, (g) => { g.fillStyle = '#000'; g.fillRect(0, 0, W, H); g.strokeStyle = '#fff'; g.lineWidth = 3; for (let k = 0; k < 24; k++) { const a = k * Math.PI / 12; g.beginPath(); g.moveTo(96, 90); g.lineTo(96 + Math.cos(a) * 400, 90 + Math.sin(a) * 400); g.stroke(); } });
const SMALL = canvasOf(40, 24, (g) => {
  for (let y = 0; y < 24; y++) for (let x = 0; x < 40; x++) { g.fillStyle = 'rgb(' + ((x * 37 + y * 11) % 256) + ',' + ((x * 13 + y * 53) % 256) + ',' + (x < 20 ? 40 : 210) + ')'; g.fillRect(x, y, 1, 1); }
  g.fillStyle = '#ffffff'; g.fillRect(8, 8, 3, 8); g.fillStyle = '#000000'; g.fillRect(26, 4, 2, 16);
});
const VID = canvasOf(160, 90, (g) => {
  for (let i = 0; i < 8; i++) { g.fillStyle = 'hsl(' + (i * 45) + ', 80%, ' + (30 + i * 6) + '%)'; g.fillRect(i * 20, 0, 20, 90); }
  g.fillStyle = '#ffffff'; g.beginPath(); g.arc(80, 45, 18, 0, Math.PI * 2); g.fill();
  g.fillStyle = '#000000'; g.fillRect(10, 60, 30, 4);
});

window.__impactGpu = async () => {
  if (!navigator.gpu || !(await navigator.gpu.requestAdapter())) return { noAdapter: true };
  const r = new WebGPURenderer();
  if (!(await r.initializeOffscreen(W, H))) return { initFailed: true };
  const base = BaselineRenderer ? new BaselineRenderer() : null;
  if (base && !(await base.initializeOffscreen(W, H))) return { initFailed: true };
  const out = { identity: {}, video: {}, fx: {}, adjust: {}, grain: {}, spin: {}, keyed: {}, info: {} };

  const bitmaps = { pattern: await createImageBitmap(PATTERN), rings: await createImageBitmap(RINGS), spokes: await createImageBitmap(SPOKES), small: await createImageBitmap(SMALL) };
  const origGet = mediaAssetManager.getImageBitmap.bind(mediaAssetManager);
  mediaAssetManager.getImageBitmap = (id) => bitmaps[id] ?? origGet(id);
  const frameSource = { getFrame: () => new VideoFrame(VID, { timestamp: 0 }) };
  r.setVideoFrameSource(frameSource);
  if (base) base.setVideoFrameSource(frameSource);

  const compOf = (layers) => {
    const comp = createComposition('t', { width: W, height: H, frameRate: 30, durationFrames: 60, backgroundColor: [0, 0, 0, 1] });
    for (const l of comp.background.layers) l.enabled = false;
    comp.layers = layers;
    return comp;
  };
  const resolve = (layers, frame = 0) => resolveFrame(compOf(layers), frame);
  const img = (asset, w = W, h = H, x = W / 2, y = H / 2) => createImageLayer(asset, x, y, asset, w, h, 'png', 0, 60);
  const vid = (x = W / 2, y = H / 2) => createVideoLayer('v', x, y, 'vid', 160, 90, 2, 30, 60);
  const withFx = (l, effects) => ({ ...structuredClone(l), effects });
  const kf = (frame, value, interpolation = 'linear') => ({ frame, value, interpolation, handleIn: [0, 0], handleOut: [0, 0] });
  const track = (keys) => ({ id: 'k' + Math.random().toString(36).slice(2), name: 'k', valueType: 'number', defaultValue: 0, keyframes: keys });

  // ── 2. byte-identity vs the pre-batch renderer ──
  if (base) {
    const oldFx = withFx(img('pattern'), [{ type: T.vibrance, enabled: true, params: [0.4] }, { type: T.rgbSplit, enabled: true, params: [3] }, { type: T.filmGrain, enabled: true, params: [0.3] }, { type: T.bulge, enabled: true, params: [0.4] }]);
    const gauss = { ...img('pattern', 200, 112), blur: { ...DEFAULT_BLUR, enabled: true, type: 'gaussian', radius: 6 } };
    const radial = { ...img('pattern', 200, 112), blur: { ...DEFAULT_BLUR, enabled: true, type: 'radial', strength: 20, centerX: 0.4, centerY: 0.6 } };
    const adj = createAdjustmentLayer('adj', 60); adj.effects = [{ type: T.vibrance, enabled: true, params: [-0.6] }, { type: T.chromaticAberration, enabled: true, params: [4] }];
    const scaledVid = vid(); scaledVid.transform.scale.defaultValue = [1.6, 1.6]; scaledVid.transform.rotation.defaultValue = 9;
    const scenes = { 'plain video 1:1': [vid()], 'scaled + rotated video': [scaledVid], 'image with existing effects (vibrance, rgbSplit, 1-param grain, 1-param bulge)': [oldFx], 'gaussian layer Blur': [gauss], 'radial layer Blur': [radial], 'adjustment layer (vibrance + chromatic aberration) over an image': [img('pattern'), adj] };
    for (const [name, layers] of Object.entries(scenes)) {
      const a = await renderExact(r, resolve(layers, 7));
      const b = await renderExact(base, resolve(layers, 7));
      let cov = 0; for (let i = 3; i < a.px.length; i += 4) if (a.px[i] > 0) cov++;
      out.identity[name] = { errA: a.err, errB: b.err, coverage: cov, ...diffPx(a.px, b.px) };
    }
  }

  // Source texels: plain 1:1 renders (exactly what the texture holds; opaque).
  const srcPattern = (await renderExact(r, resolve([img('pattern')]))).px;
  const samplerOf = (px, w = W, h = H) => FX.bilinearSampler(FX.rgba8Loader(px, w, h), w, h);
  const sPattern = samplerOf(srcPattern);
  const uvOf = (x, y) => [(x + 0.5) / W, (y + 0.5) / H];
  const texel = [1 / W, 1 / H];

  // ── 3. video: filters + effect stack directly on the footage ──
  {
    const plain = (await renderExact(r, resolve([vid()]))).px;
    const inVid = (x, y) => x >= 80 && x < 240 && y >= 45 && y < 135;
    const ex = vid(); ex.filters = { exposure: 1 };
    const g1 = await renderExact(r, resolve([ex]));
    out.video.exposure = { err: g1.err, ...compareTo(g1.px, (x, y) => { const p = pxAt(plain, x, y); return [p[0] * 2, p[1] * 2, p[2] * 2, 1]; }, inVid), vsPlain: diffPx(g1.px, plain).max };
    const ST = [0.8, 0x14 / 255, 0x17 / 255, 0x1f / 255, 1, 0xb8 / 255, 0];
    const st = withFx(vid(), [{ type: T.splitToneCustom, enabled: true, params: ST }]);
    const g2 = await renderExact(r, resolve([st]));
    out.video.splitTone = { err: g2.err, ...compareTo(g2.px, (x, y) => { const p = pxAt(plain, x, y); return [...FX.splitToneCustom([p[0], p[1], p[2]], ST), 1]; }, inVid), vsPlain: diffPx(g2.px, plain).max };
    // Upscale on footage scaled 2x (the founder's 480p -> 1080p case): the twin reads the 1:1 texels.
    const vtex = new Uint8ClampedArray(160 * 90 * 4);
    for (let y = 0; y < 90; y++) for (let x = 0; x < 160; x++) vtex.set(plain.slice(((y + 45) * W + (x + 80)) * 4, ((y + 45) * W + (x + 80)) * 4 + 4), (y * 160 + x) * 4);
    const up = withFx(vid(), [{ type: T.upscale, enabled: true, params: [0.6, 0] }]); up.transform.scale.defaultValue = [2, 2];
    const bil = vid(); bil.transform.scale.defaultValue = [2, 2];
    const g3 = await renderExact(r, resolve([up]));
    const g3b = await renderExact(r, resolve([bil]));
    const load = FX.rgba8Loader(vtex, 160, 90);
    // quad 320 x 180 centred: uv = pixel centre / 320 x 180.
    out.video.upscale = { err: g3.err, ...compareTo(g3.px, (x, y) => FX.upscalePixel(load, 160, 90, uvOf(x, y), [0.6, 0], false)), vsBilinear: diffPx(g3.px, g3b.px).max };
    // Effect + filters + mask together still render.
    const combo = withFx(vid(), [{ type: T.halation, enabled: true, params: [1.2, 0.6, 10, 1, 0.29, 0.1] }, { type: T.vibrance, enabled: true, params: [0.3] }]); combo.filters = { contrast: 0.2 };
    out.video.combo = { err: (await renderExact(r, resolve([combo]))).err };
  }

  // ── 4. effects on an image == twins ──
  const fxScene = async (effects, frame = 0, extra = {}) => renderExact(r, resolve([{ ...withFx(img('pattern'), effects), ...extra }], frame));
  {
    const SW = [0.06, 0.45, 0.55, 0.3, 0.12, 0.6, 0.35];
    const g = await fxScene([{ type: T.shockwave, enabled: true, params: SW }]);
    out.fx.shockwave = { err: g.err, ...compareTo(g.px, (x, y) => FX.shockwavePixel(sPattern, pxAt(srcPattern, x, y), uvOf(x, y), W / H, SW, false)), vsPlain: diffPx(g.px, srcPattern).max };
    // Keyed radius: the ring moves between frames 0 and 12.
    const keyedL = withFx(img('pattern'), [{ type: T.shockwave, enabled: true, params: [0.06, 0.5, 0.5, 0.1, 0.08, 0.4, 0] }]);
    keyedL.animProps = { effectParams: { [T.shockwave + '_3']: track([kf(0, 0.1), kf(12, 0.6)]) } };
    const ringR = (px) => { let s = 0, n = 0; for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const i = (y * W + x) * 4; if (Math.abs(px[i] - srcPattern[i]) + Math.abs(px[i + 2] - srcPattern[i + 2]) > 30) { s += Math.hypot((x + 0.5 - W / 2) / H, (y + 0.5 - H / 2) / H); n++; } } return n ? s / n : 0; };
    const res = {};
    for (const f of [0, 12]) {
      const fr = resolve([keyedL], f);
      const p = fr.layers[0].image.effects[0].params;
      const gk = await renderExact(r, fr);
      res['f' + f] = { err: gk.err, radius: p[3], ringR: Math.round(ringR(gk.px) * 1000) / 1000, ...compareTo(gk.px, (x, y) => FX.shockwavePixel(sPattern, pxAt(srcPattern, x, y), uvOf(x, y), W / H, p, false)) };
    }
    out.fx.keyedShockwave = res;
    const HA = [1.4, 0.6, 14, 1, 0.29, 0.1];
    const gh = await fxScene([{ type: T.halation, enabled: true, params: HA }]);
    out.fx.halation = { err: gh.err, ...compareTo(gh.px, (x, y) => FX.halationPixel(sPattern, pxAt(srcPattern, x, y), uvOf(x, y), texel, HA, false)), vsPlain: diffPx(gh.px, srcPattern).max };
    const ST = [1, 0x14 / 255, 0x17 / 255, 0x1f / 255, 1, 0xb8 / 255, 0];
    const gs = await fxScene([{ type: T.splitToneCustom, enabled: true, params: ST }]);
    out.fx.splitTone = { err: gs.err, ...compareTo(gs.px, (x, y) => { const p = pxAt(srcPattern, x, y); return [...FX.splitToneCustom([p[0], p[1], p[2]], ST), 1]; }), vsPlain: diffPx(gs.px, srcPattern).max };
    // Upscale: a 40 x 24 image magnified 2.3x (non-integer, like 478 -> 1100 px footage), both kernels.
    const smallSrc = (await renderExact(r, resolve([img('small', 40, 24, 20, 12)]))).px;
    const stex = new Uint8ClampedArray(40 * 24 * 4);
    for (let y = 0; y < 24; y++) for (let x = 0; x < 40; x++) stex.set(smallSrc.slice((y * W + x) * 4, (y * W + x) * 4 + 4), (y * 40 + x) * 4);
    const sload = FX.rgba8Loader(stex, 40, 24);
    const qW = 40 * 2.3, qH = 24 * 2.3, left = W / 2 - qW / 2, top = H / 2 - qH / 2;
    const inside = (x, y) => x + 0.5 > left + 1 && x + 0.5 < left + qW - 1 && y + 0.5 > top + 1 && y + 0.5 < top + qH - 1;
    for (const [name, params] of [['catmullRom', [0.7, 0]], ['lanczos2', [0.3, 1]], ['bicubicOnly', [0, 0]]]) {
      const L = withFx(img('small', 40, 24), [{ type: T.upscale, enabled: true, params }]); L.transform.scale.defaultValue = [2.3, 2.3];
      const B = img('small', 40, 24); B.transform.scale.defaultValue = [2.3, 2.3];
      const gu = await renderExact(r, resolve([L]));
      const gb = await renderExact(r, resolve([B]));
      // Edge energy (sum of |horizontal step|) inside the quad: reconstruction + sharpen beat bilinear.
      const energy = (px) => { let e = 0; for (let y = 0; y < H; y++) for (let x = 1; x < W; x++) if (inside(x, y) && inside(x - 1, y)) { const i = (y * W + x) * 4; e += Math.abs(px[i] - px[i - 4]) + Math.abs(px[i + 1] - px[i - 3]); } return e; };
      out.fx['upscale_' + name] = { err: gu.err, ...compareTo(gu.px, (x, y) => FX.upscalePixel(sload, 40, 24, [(x + 0.5 - left) / qW, (y + 0.5 - top) / qH], params, false), inside), energy: energy(gu.px), energyBilinear: energy(gb.px) };
    }
  }

  // ── 4b. adjustment layer (comp space, premultiplied copy of the composite below) ──
  {
    const SW = [-0.05, 0.62, 0.4, 0.25, 0.1, 0.5, 0.3];
    const a1 = createAdjustmentLayer('adj', 60); a1.effects = [{ type: T.shockwave, enabled: true, params: SW }];
    const g = await renderExact(r, resolve([img('pattern'), a1]));
    out.adjust.shockwave = { err: g.err, ...compareTo(g.px, (x, y) => FX.shockwavePixel(sPattern, pxAt(srcPattern, x, y), uvOf(x, y), W / H, SW, true)), vsPlain: diffPx(g.px, srcPattern).max };
    const HA = [1.1, 0.55, 18, 1, 0.29, 0.1];
    const a2 = createAdjustmentLayer('adj', 60); a2.effects = [{ type: T.halation, enabled: true, params: HA }];
    const gh = await renderExact(r, resolve([img('pattern'), a2]));
    out.adjust.halation = { err: gh.err, ...compareTo(gh.px, (x, y) => FX.halationPixel(sPattern, pxAt(srcPattern, x, y), uvOf(x, y), texel, HA, true)), vsPlain: diffPx(gh.px, srcPattern).max };
  }

  // ── 5. grain v2 ──
  {
    const grey = canvasOf(W, H, (g) => { g.fillStyle = '#808080'; g.fillRect(0, 0, W, H); });
    bitmaps.grey = await createImageBitmap(grey);
    const stats = (px) => {
      // Correlation of the noise between horizontal neighbours, and between the R and B channels.
      const v = (x, y, c) => px[(y * W + x) * 4 + c] - 128;
      let sxy = 0, sxx = 0, rb = 0, rr = 0, bb = 0, mean = 0, n = 0;
      for (let y = 20; y < H - 20; y++) for (let x = 20; x < W - 21; x++) { const a = v(x, y, 1), b = v(x + 1, y, 1); sxy += a * b; sxx += a * a; const rv = v(x, y, 0), bv = v(x, y, 2); rb += rv * bv; rr += rv * rv; bb += bv * bv; mean += Math.abs(a); n++; }
      return { neighbour: Math.round((sxy / sxx) * 1000) / 1000, rbCorr: Math.round((rb / Math.sqrt(rr * bb)) * 1000) / 1000, meanAbs: Math.round((mean / n) * 100) / 100 };
    };
    const grain = async (params, frame) => (await renderExact(r, resolve([withFx(img('grey'), [{ type: T.filmGrain, enabled: true, params }])], frame))).px;
    const legacy = await grain([0.4], 7);
    const coarse = await grain([0.4, 4, 0], 7);
    const colour = await grain([0.4, 0, 1], 7);
    out.grain = { legacy: stats(legacy), coarse: stats(coarse), colour: stats(colour), samePure: diffPx(coarse, await grain([0.4, 4, 0], 7)).max, nextFrame: diffPx(coarse, await grain([0.4, 4, 0], 8)).max };
    if (base) {
      const b = await renderExact(base, resolve([withFx(img('grey'), [{ type: T.filmGrain, enabled: true, params: [0.4, 0, 0] }])], 7));
      out.grain.paddedLegacyVsBaseline = diffPx(b.px, legacy).max;
    }
  }

  // ── 6. spin blur ──
  {
    const blurred = async (asset, blur, frame = 0, anim) => {
      const l = { ...img(asset), blur: { ...DEFAULT_BLUR, enabled: true, ...blur } };
      if (anim) l.animProps = anim;
      return renderExact(r, resolve([l], frame));
    };
    const meanDiff = (a, b) => { let s = 0, n = 0; for (let y = 10; y < H - 10; y++) for (let x = 10; x < W - 10; x++) { const i = (y * W + x) * 4; s += Math.abs(a[i] - b[i]); n++; } return Math.round((s / n) * 100) / 100; };
    const rings = (await renderExact(r, resolve([img('rings')]))).px;
    const spokes = (await renderExact(r, resolve([img('spokes')]))).px;
    const spin = { type: 'spin', strength: 30, centerX: 96 / W, centerY: 0.5 };
    const zoom = { type: 'radial', strength: 30, centerX: 96 / W, centerY: 0.5 };
    const sr = await blurred('rings', spin), ss = await blurred('spokes', spin), zr = await blurred('rings', zoom), zs = await blurred('spokes', zoom);
    const off = await blurred('rings', { ...spin, centerX: 0.75 });
    out.spin = { err: sr.err || ss.err || zr.err || zs.err || off.err, spinRings: meanDiff(sr.px, rings), spinSpokes: meanDiff(ss.px, spokes), zoomRings: meanDiff(zr.px, rings), zoomSpokes: meanDiff(zs.px, spokes), spinRingsOffCentre: meanDiff(off.px, rings) };
    const anim = { blurCenterX: track([kf(0, 96 / W), kf(10, 0.75)]) };
    out.spin.keyedF0 = meanDiff((await blurred('rings', spin, 0, anim)).px, rings);
    out.spin.keyedF10 = meanDiff((await blurred('rings', spin, 10, anim)).px, rings);
  }

  // ── 7. keyed exposure ──
  {
    const l = img('pattern'); l.animProps = { filterExposure: track([kf(0, 0), kf(10, 1)]) };
    const res = {};
    for (const [f, e] of [[0, 0], [5, 0.5], [10, 1]]) {
      const g = await renderExact(r, resolve([l], f));
      res['f' + f] = { err: g.err, ...compareTo(g.px, (x, y) => { const p = pxAt(srcPattern, x, y); const k = Math.pow(2, e); return [p[0] * k, p[1] * k, p[2] * k, 1]; }) };
    }
    out.keyed.exposure = res;
  }

  const errs = [];
  for (const { m, code } of MODULES) { const info = await m.getCompilationInfo(); for (const msg of info.messages) if (msg.type === 'error') errs.push(msg.message + ' @' + msg.lineNum + ': ' + code.split('\n')[msg.lineNum - 1]); }
  out.compileErrors = errs;
  out.modules = MODULES.length;
  out.hasSpin = MODULES.some((x) => x.code.includes('fn fs_spin'));
  out.hasImpact = MODULES.some((x) => x.code.includes('fn impactShockwave'));
  return out;
};
`;

const UI_ENTRY = String.raw`
import React from 'react';
import { createRoot } from 'react-dom/client';
import { Inspector } from '@/ui/panels/Inspector';
import { useEditorStore } from '@/store/editor';
import { useHistoryStore } from '@/store/history';
import { runAgentAction } from '@/agent/runtime';
import { WebGPURenderer } from '@/engine/renderer';
import { resolveFrame } from '@/core/interpolation';
import { createImageLayer, createVideoLayer, createAdjustmentLayer } from '@/core/factory';
import { mediaAssetManager } from '@/engine/media/assetManager';
import { EFFECT_TYPE as T, getEffectDefByType } from '@/core/effects/effectRegistry';
${PAGE_LIB}

document.body.style.margin = '0';
let renderer = null, ids = {};
const layerById = (id) => useEditorStore.getState().composition.layers.find((l) => l.id === id);
const setNative = (el, value, ev) => {
  const proto = el instanceof HTMLSelectElement ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, String(value));
  el.dispatchEvent(new Event(ev, { bubbles: true }));
};
const rowInput = (labelText) => {
  const label = Array.from(document.querySelectorAll('label, span')).find((l) => l.textContent.trim() === labelText);
  if (!label) return null;
  let p = label.parentElement;
  for (let k = 0; k < 3 && p; k++) { const inp = p.querySelector('input[type=range]'); if (inp) return inp; p = p.parentElement; }
  return null;
};
window.__ui = {
  async setup() {
    const c = new OffscreenCanvas(W, H), g = c.getContext('2d');
    const grad = g.createLinearGradient(0, 0, W, 0); grad.addColorStop(0, '#203a80'); grad.addColorStop(1, '#f0a040'); g.fillStyle = grad; g.fillRect(0, 0, W, H);
    g.strokeStyle = '#000'; for (let x = 0; x < W; x += 20) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); }
    const bmp = await createImageBitmap(c);
    const orig = mediaAssetManager.getImageBitmap.bind(mediaAssetManager);
    mediaAssetManager.getImageBitmap = (id) => (id === 'bd' ? bmp : orig(id));
    const st = useEditorStore.getState();
    const bd = createImageLayer('bd', W / 2, H / 2, 'bd', W, H, 'png', 0, 60);
    const v = createVideoLayer('clip', W / 2, H / 2, 'vid', 160, 90, 2, 30, 60);
    const adj = createAdjustmentLayer('adj', 60);
    const composition = { ...st.composition, settings: { ...st.composition.settings, width: W, height: H, durationFrames: 60 }, layers: [bd, v, adj] };
    useEditorStore.setState({ composition });
    useEditorStore.getState().selectLayer(v.id, false, 'canvas');
    ids = { bd: bd.id, v: v.id, adj: adj.id };
    const host = document.createElement('div');
    host.style.cssText = 'position:relative;width:460px;height:3000px;display:flex;';
    document.body.appendChild(host);
    createRoot(host).render(React.createElement(Inspector));
    renderer = new WebGPURenderer();
    return { ok: await renderer.initializeOffscreen(W, H) };
  },
  openFilters() {
    const b = Array.from(document.querySelectorAll('button')).find((x) => x.textContent.trim() === 'Filters');
    if (!b) return false;
    b.click();
    return true;
  },
  search(q) {
    const inp = document.querySelector('input[placeholder="Search filters..."]');
    if (!inp) return false;
    setNative(inp, q, 'input');
    return true;
  },
  hasLabel(t) { return Array.from(document.querySelectorAll('label, span')).some((l) => l.textContent.trim() === t); },
  slide(labelText, value) { const inp = rowInput(labelText); if (!inp) return false; setNative(inp, value, 'input'); return true; },
  clickTitle(title) { const b = document.querySelector('button[title="' + title + '"]'); if (!b) return false; b.click(); return true; },
  effects(id = ids.v) { return (layerById(id).effects ?? []).map((e) => ({ type: e.type, params: e.params })); },
  history() { return useHistoryStore.getState().undoStack.map((c) => c.label); },
  undo() { useHistoryStore.getState().undo(); },
  ids() { return ids; },
  async agent(id, args) { const res = await runAgentAction(id, args); return { ok: res.ok, error: res.ok ? null : res.error, result: res.ok ? res.result : null }; },
  regDefaults(type) { return getEffectDefByType(type).defaults; },
  async renderAt(frame, hideAdj = false) {
    const comp = useEditorStore.getState().composition;
    const c2 = hideAdj ? { ...comp, layers: comp.layers.filter((l) => l.id !== ids.adj && l.id !== ids.v) } : { ...comp, layers: comp.layers.filter((l) => l.id !== ids.v) };
    const fr = resolveFrame(c2, frame);
    return await renderExact(renderer, fr);
  },
  async diffAt(frame) {
    const a = await this.renderAt(frame), b = await this.renderAt(frame, true);
    return { err: a.err || b.err, ...diffPx(a.px, b.px) };
  },
  adjParamsAt(frame) {
    const fr = resolveFrame(useEditorStore.getState().composition, frame);
    const l = fr.layers.find((x) => x.id === ids.adj);
    return l?.adjustment?.effects?.[0]?.params ?? null;
  },
};
`;

const chrome = findChrome();
if (!chrome) {
  console.error('✖ gpu:impact-effects needs Chrome/Chromium/Edge with WebGPU (set CHROME_PATH).');
  process.exit(2);
}

const dir = makeTempDir('gpu-impact-');
let passed = 0;
function check(name, fn) { fn(); passed++; console.log(`  ✓ ${name}`); }

try {
  let baselinePath = null;
  try {
    const src = execSync(`git show ${BASELINE_COMMIT}:src/engine/renderer.ts`, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    const rewritten = src.replace(/from '\.\.\//g, `from '${ROOT_F}/src/`).replace(/from '\.\//g, `from '${ROOT_F}/src/engine/`);
    baselinePath = `${fwd(dir)}/renderer-baseline.ts`;
    writeFileSync(baselinePath, rewritten);
  } catch (e) {
    console.warn(`  (baseline ${BASELINE_COMMIT} unavailable - skipping the byte-identity checks: ${e.message.split('\n')[0]})`);
  }
  await bundleEntry(RENDER_ENTRY(baselinePath), dir);
  const { value, logs } = await runInHeadlessChrome({ dir, expression: `(async () => { await import('/bundle.js'); return await window.__impactGpu(); })()`, timeoutMs: 300000 });
  if (!value || value.noAdapter) throw new Error('no WebGPU adapter in headless Chrome');
  if (value.initFailed) throw new Error('offscreen renderer init failed');

  check(`all ${value.modules} shader modules compile (image shader with the B91 cases: ${value.hasImpact}, layer Blur with fs_spin: ${value.hasSpin})`, () => {
    assert.deepEqual(value.compileErrors, []);
    assert.equal(value.hasImpact, true);
    assert.equal(value.hasSpin, true);
  });

  for (const [name, s] of Object.entries(value.identity)) {
    check(`byte-identical to the pre-batch renderer: ${name}`, () => {
      assert.equal(s.errA, null); assert.equal(s.errB, null);
      assert.ok(s.coverage > 1000, `drew (${s.coverage} px)`);
      assert.equal(s.max, 0, `differs by ${s.max} at [x, y, c] ${JSON.stringify(s.at)}`);
    });
  }

  const v = value.video;
  check(`video: a static exposure +1 filter doubles the footage (max err ${v.exposure.maxErr}/255 over ${v.exposure.n} px; changed by up to ${v.exposure.vsPlain})`, () => {
    assert.equal(v.exposure.err, null);
    assert.ok(v.exposure.maxErr <= 1.01, JSON.stringify(v.exposure.worst));
    assert.ok(v.exposure.vsPlain > 40);
  });
  check(`video: the custom split tone runs on the footage == the twin (max err ${v.splitTone.maxErr}/255)`, () => {
    assert.equal(v.splitTone.err, null);
    assert.ok(v.splitTone.maxErr <= 1.51, JSON.stringify(v.splitTone.worst));
    assert.ok(v.splitTone.vsPlain > 20);
  });
  check(`video: upscale on footage scaled 2x == the Catmull-Rom + CAS twin (max err ${v.upscale.maxErr}/255; differs from bilinear by up to ${v.upscale.vsBilinear})`, () => {
    assert.equal(v.upscale.err, null);
    assert.ok(v.upscale.maxErr <= 2.01, JSON.stringify(v.upscale.worst));
    assert.ok(v.upscale.vsBilinear > 10);
  });
  check('video: effects + filters together render without a validation error', () => { assert.equal(v.combo.err, null); });

  const f = value.fx;
  check(`shockwave on an image == the twin (max err ${f.shockwave.maxErr}/255; ring visible, up to ${f.shockwave.vsPlain})`, () => {
    assert.equal(f.shockwave.err, null);
    assert.ok(f.shockwave.maxErr <= 3.01, JSON.stringify(f.shockwave.worst));
    assert.ok(f.shockwave.vsPlain > 40);
  });
  check(`keyed shockwave radius: the ring moves out between frames 0 and 12 (radius ${f.keyedShockwave.f0.radius} -> ${f.keyedShockwave.f12.radius}, mean ring distance ${f.keyedShockwave.f0.ringR} -> ${f.keyedShockwave.f12.ringR}), both == the twin (${f.keyedShockwave.f0.maxErr}, ${f.keyedShockwave.f12.maxErr})`, () => {
    const a = f.keyedShockwave.f0, b = f.keyedShockwave.f12;
    assert.equal(a.err, null); assert.equal(b.err, null);
    assert.ok(Math.abs(a.radius - 0.1) < 1e-6 && Math.abs(b.radius - 0.6) < 1e-6);
    assert.ok(b.ringR > a.ringR + 0.2, 'the ring moved outward');
    assert.ok(a.maxErr <= 3.01 && b.maxErr <= 3.01, JSON.stringify([a.worst, b.worst]));
  });
  check(`halation on an image == the twin (max err ${f.halation.maxErr}/255; halo adds up to ${f.halation.vsPlain})`, () => {
    assert.equal(f.halation.err, null);
    assert.ok(f.halation.maxErr <= 3.01, JSON.stringify(f.halation.worst));
    assert.ok(f.halation.vsPlain > 20);
  });
  check(`custom split tone on an image == the twin (max err ${f.splitTone.maxErr}/255)`, () => {
    assert.equal(f.splitTone.err, null);
    assert.ok(f.splitTone.maxErr <= 1.51, JSON.stringify(f.splitTone.worst));
    assert.ok(f.splitTone.vsPlain > 30);
  });
  for (const k of ['catmullRom', 'lanczos2', 'bicubicOnly']) {
    const u = f['upscale_' + k];
    check(`upscale (${k}) of a 40 x 24 image magnified 2.3x == the twin (max err ${u.maxErr}/255 over ${u.n} px); edge energy ${u.energy} vs bilinear ${u.energyBilinear}`, () => {
      assert.equal(u.err, null);
      assert.ok(u.n > 3000);
      assert.ok(u.maxErr <= 2.01, JSON.stringify(u.worst));
      assert.ok(u.energy > u.energyBilinear * 1.02, 'crisper than bilinear');
    });
  }

  const a = value.adjust;
  check(`shockwave on an ADJUSTMENT layer (comp-space centre, premultiplied composite) == the twin (max err ${a.shockwave.maxErr}/255; visible ${a.shockwave.vsPlain})`, () => {
    assert.equal(a.shockwave.err, null);
    assert.ok(a.shockwave.maxErr <= 3.01, JSON.stringify(a.shockwave.worst));
    assert.ok(a.shockwave.vsPlain > 40);
  });
  check(`halation on an ADJUSTMENT layer == the twin (max err ${a.halation.maxErr}/255; visible ${a.halation.vsPlain})`, () => {
    assert.equal(a.halation.err, null);
    assert.ok(a.halation.maxErr <= 3.01, JSON.stringify(a.halation.worst));
    assert.ok(a.halation.vsPlain > 20);
  });

  const g = value.grain;
  check(`grain v2: legacy fine grain is uncorrelated (neighbour ${g.legacy.neighbour}, R/B ${g.legacy.rbCorr} = mono), size 4 is coarse (neighbour ${g.coarse.neighbour}), colour decorrelates R / B (${g.colour.rbCorr}); similar strength (${g.legacy.meanAbs} / ${g.coarse.meanAbs} / ${g.colour.meanAbs})`, () => {
    assert.ok(Math.abs(g.legacy.neighbour) < 0.15);
    assert.ok(g.legacy.rbCorr > 0.99, 'legacy grain is mono');
    assert.ok(g.coarse.neighbour > 0.6, 'coarse grain is spatially correlated');
    assert.ok(g.colour.rbCorr < 0.6, 'colour grain has independent channels');
    for (const s of [g.legacy, g.coarse, g.colour]) assert.ok(s.meanAbs > 3, 'visible');
  });
  check(`grain v2 is frame-pure (same frame twice: ${g.samePure}) and re-seeded per frame (next frame differs by ${g.nextFrame})${g.paddedLegacyVsBaseline !== undefined ? `; a 3-param [amount, 0, 0] grain == the pre-batch 1-param grain (${g.paddedLegacyVsBaseline})` : ''}`, () => {
    assert.equal(g.samePure, 0);
    assert.ok(g.nextFrame > 10);
    if (g.paddedLegacyVsBaseline !== undefined) assert.equal(g.paddedLegacyVsBaseline, 0);
  });

  const s = value.spin;
  check(`spin blur: rings around the centre stay sharp (mean diff ${s.spinRings}) while spokes smear (${s.spinSpokes}); radial (zoom) does the opposite (rings ${s.zoomRings}, spokes ${s.zoomSpokes})`, () => {
    assert.equal(s.err, null);
    assert.ok(s.spinSpokes > s.spinRings * 3, 'spin smears spokes, not rings');
    assert.ok(s.zoomRings > s.zoomSpokes * 3, 'zoom smears rings, not spokes');
    assert.ok(s.spinRingsOffCentre > s.spinRings * 3, 'off-centre the rings smear too');
  });
  check(`keyed blur centre: frame 0 centred on the rings (diff ${s.keyedF0}), frame 10 moved away (diff ${s.keyedF10})`, () => {
    assert.ok(Math.abs(s.keyedF0 - s.spinRings) < 0.5);
    assert.ok(s.keyedF10 > s.keyedF0 * 3);
  });

  const ke = value.keyed.exposure;
  check(`keyed exposure on an image: frames 0 / 5 / 10 == 2^0 / 2^0.5 / 2^1 (max err ${ke.f0.maxErr} / ${ke.f5.maxErr} / ${ke.f10.maxErr})`, () => {
    for (const k of ['f0', 'f5', 'f10']) { assert.equal(ke[k].err, null); assert.ok(ke[k].maxErr <= 1.01, JSON.stringify(ke[k].worst)); }
  });

  // ── 8. UI + agent ──
  const uiDir = join(dir, 'ui');
  mkdirSync(uiDir);
  await bundleEntry(UI_ENTRY, uiDir);
  const ui = await withHeadlessPage({ dir: uiDir, timeoutMs: 300000 }, async (page) => {
    const ev = (expr) => page.evaluate(expr);
    const settle = () => ev('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');
    await page.send('Emulation.setDeviceMetricsOverride', { width: 1000, height: 3200, deviceScaleFactor: 1, mobile: false });
    const o = {};
    o.setup = await ev(`(async () => { await import('/bundle.js'); return await window.__ui.setup(); })()`);
    await settle();
    o.openFilters = await ev('window.__ui.openFilters()');
    await settle();
    o.search = await ev("window.__ui.search('Shockwave')");
    await settle();
    o.hasShockwave = await ev("window.__ui.hasLabel('Shockwave')");
    o.slide = await ev("window.__ui.slide('Shockwave', 0.05)");
    await settle();
    o.afterSlide = { effects: await ev('window.__ui.effects()'), history: await ev('window.__ui.history()') };
    o.paramsBtn = await ev("window.__ui.clickTitle('Edit parameters')");
    await settle();
    o.hasCentre = await ev("window.__ui.hasLabel('Centre X')");
    o.slideRadius = await ev("window.__ui.slide('Radius', 0.6)");
    await settle();
    o.afterRadius = await ev('window.__ui.effects()');
    await ev('window.__ui.undo()'); await ev('window.__ui.undo()');
    await settle();
    o.afterUndo = await ev('window.__ui.effects()');
    const ids = await ev('window.__ui.ids()');
    o.agentSw = await ev(`window.__ui.agent('agent.shockwave', { layerId: ${JSON.stringify(ids.adj)}, options: { startFrame: 5, durationFrames: 10, centre: [160, 90], radius: 220, width: 22, amplitude: 9, lift: 0.3 } })`);
    o.adjParams = { f4: await ev('window.__ui.adjParamsAt(4)'), f10: await ev('window.__ui.adjParamsAt(10)'), f15: await ev('window.__ui.adjParamsAt(15)') };
    o.diff = { f4: await ev('window.__ui.diffAt(4)'), f10: await ev('window.__ui.diffAt(10)'), f20: await ev('window.__ui.diffAt(20)') };
    o.agentBad = await ev(`window.__ui.agent('agent.shockwave', { layerId: ${JSON.stringify(ids.adj)}, options: { startFrame: 5 } })`);
    o.applyVideo = await ev(`window.__ui.agent('agent.applyLayerEffects', { layerId: ${JSON.stringify(ids.v)}, effects: [{ effect: 'halation', params: [1] }] })`);
    o.setParam = await ev(`window.__ui.agent('editor.setLayerEffectParam', { layerId: ${JSON.stringify(ids.v)}, type: 318, paramIndex: 1, value: 1 })`);
    o.videoEffects = await ev(`window.__ui.effects(${JSON.stringify(ids.v)})`);
    o.upDefaults = await ev('window.__ui.regDefaults(318)');
    o.logs = page.logs.filter((l) => /^(error|exception)/.test(l));
    return o;
  });

  check('UI: a VIDEO layer shows the Filters tab; searching finds the Shockwave slider', () => {
    assert.equal(ui.setup.ok, true);
    assert.equal(ui.openFilters, true);
    assert.equal(ui.search, true);
    assert.equal(ui.hasShockwave, true);
  });
  check(`UI: dragging Shockwave adds effect 316 to the footage with the registry defaults (${JSON.stringify(ui.afterSlide.effects[0]?.params)}), one undo step "${ui.afterSlide.history.at(-1)}"`, () => {
    assert.equal(ui.slide, true);
    assert.equal(ui.afterSlide.effects.length, 1);
    assert.equal(ui.afterSlide.effects[0].type, 316);
    assert.deepEqual(ui.afterSlide.effects[0].params, [0.05, 0.5, 0.5, 0.25, 0.08, 0.3, 0]);
    assert.equal(ui.afterSlide.history.at(-1), 'Adjust Filter');
  });
  check('UI: Applied Effects > Edit parameters shows every shockwave param; the Radius slider sets param 3; undo restores', () => {
    assert.equal(ui.paramsBtn, true);
    assert.equal(ui.hasCentre, true);
    assert.equal(ui.slideRadius, true);
    assert.equal(ui.afterRadius[0].params[3], 0.6);
    assert.deepEqual(ui.afterUndo, []);
  });
  check(`agent: agent.shockwave keys a ring on an adjustment layer (${JSON.stringify(ui.agentSw.result?.keyPaths)}); radius ${ui.adjParams.f4?.[3]?.toFixed(3)} -> ${ui.adjParams.f10?.[3]?.toFixed(3)} -> ${ui.adjParams.f15?.[3]?.toFixed(3)}, push fades to ${ui.adjParams.f15?.[0]}`, () => {
    assert.equal(ui.agentSw.ok, true, ui.agentSw.error);
    assert.equal(ui.agentSw.result.effectType, 316);
    assert.ok(ui.adjParams.f4[3] < 0, 'before the start the ring sits inside the centre');
    assert.ok(ui.adjParams.f10[3] > 0 && ui.adjParams.f10[3] < ui.adjParams.f15[3]);
    assert.ok(Math.abs(ui.adjParams.f15[3] - 220 / 180) < 1e-6);
    assert.equal(ui.adjParams.f15[0], 0);
  });
  check(`agent: the shockwave is invisible before its start (diff vs no adjustment ${ui.diff.f4.max}), visible mid-way (${ui.diff.f10.max}), gone after (${ui.diff.f20.max})`, () => {
    for (const k of ['f4', 'f10', 'f20']) assert.equal(ui.diff[k].err, null);
    assert.ok(ui.diff.f4.max <= 1);
    assert.ok(ui.diff.f10.max > 30);
    assert.ok(ui.diff.f20.max <= 1);
  });
  check(`agent: a shockwave without durationFrames is rejected (${ui.agentBad.error})`, () => {
    assert.equal(ui.agentBad.ok, false);
    assert.match(String(ui.agentBad.error), /durationFrames/);
  });
  check(`agent: applyLayerEffects on a video goes direct (wrapped ${ui.applyVideo.result?.wrapped}); setLayerEffectParam without defaults fills the registry defaults (${JSON.stringify(ui.videoEffects)})`, () => {
    assert.equal(ui.applyVideo.ok, true, ui.applyVideo.error);
    assert.equal(ui.applyVideo.result.wrapped, false);
    assert.equal(ui.setParam.ok, true, ui.setParam.error);
    const up = ui.videoEffects.find((e) => e.type === 318);
    assert.deepEqual(up.params, [ui.upDefaults[0], 1]);
    assert.ok(ui.videoEffects.some((e) => e.type === 317));
  });
  check('UI: no React / runtime errors logged', () => { assert.deepEqual(ui.logs, []); });

  const gpuErrors = logs.filter((l) => /WGSL|validation|GPUValidationError|Invalid ShaderModule/i.test(l));
  check('no WebGPU validation / WGSL errors logged by the page', () => { assert.deepEqual(gpuErrors, []); });

  console.log(`\n✓ all ${passed} GPU checks passed`);
} catch (err) {
  console.error('\n✖ gpu:impact-effects failed:', err && err.stack ? err.stack : err);
  process.exitCode = 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
