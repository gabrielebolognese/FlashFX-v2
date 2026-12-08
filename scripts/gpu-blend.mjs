// GPU harness for content-layer blend modes (B90): Add / Screen / Multiply on image, video, precomp,
// particle, shape, pen-path and text layers. Runs in headless Chrome with WebGPU (scripts/lib/
// headless-gpu.mjs) - NOT part of `npm test` (CI has no GPU); run locally:
//   node scripts/gpu-blend.mjs   (or: npm run gpu:blend)
//
// Every scene renders on the REAL WebGPURenderer (the offscreen one = the export / render_frame renderer)
// into a texture we read back byte-exact (premultiplied, no canvas round trip), and is compared with the
// CPU twin core/effects/blendModes compositeLayerBlend, which runs the very same blend factors:
//   expected(x, y) = twin(below(x, y), alone(x, y), mode)
// where `below` is the backdrop rendered alone and `alone` is the layer rendered alone on transparent
// (its premultiplied contribution). Proves:
//  1. Every shader module compiles, incl. the premultiplied-output twins built for the blend variants.
//  2. Each mode x layer class == the twin (fast path), over an opaque AND a half-transparent backdrop
//     (the W3C alpha cases a precomp hits), and a multiply layer inside a precomp over nothing shows
//     as Normal (W3C).
//  3. The multipass path: a blended layer with glow, drop shadow, motion blur, layer Blur or a track
//     matte == the twin of its isolated composite.
//  4. Normal layers, unsupported modes (drawn as Normal) and the GPU pattern path render BYTE-IDENTICAL
//     to the pre-batch renderer (pinned commit below, bundled side by side), via the exact target and
//     the top-level renderFrame path; the pre-batch renderer ignored a content layer's add mode.
//  5. Lazy: frames without a blended layer compile nothing new; the first blended layer builds only its
//     own variant.
//  6. Frame-mix video under a blend mode splits the crossfade opacity (resolve).
//  7. The real Inspector's Blend dropdown + editor.setBlendMode (store + agent runtime): undoable,
//     unknown modes rejected, the "draws as Normal" hint for unsupported modes, renders.

import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { bundleEntry, findChrome, makeTempDir, runInHeadlessChrome, withHeadlessPage, ROOT } from './lib/headless-gpu.mjs';

// The last commit before B90 touched the renderer: Normal frames must be unchanged against it.
const BASELINE_COMMIT = '281e8b3';
const fwd = (p) => p.replace(/\\/g, '/').replace(/\/$/, '');
const ROOT_F = fwd(ROOT);

const PAGE_LIB = String.raw`
const W = 320, H = 180;
// Every shader module the page creates (init AND the lazily built blend variants), for compile checks.
const MODULES = [];
{
  const orig = GPUDevice.prototype.createShaderModule;
  GPUDevice.prototype.createShaderModule = function (desc) { const m = orig.call(this, desc); MODULES.push({ m, code: desc.code, device: this }); return m; };
}
// Read a render-target texture back as RGBA bytes (premultiplied, exactly what the renderer wrote).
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
// Render a resolved frame into our own texture through the renderer's real entry (the precomp target
// parameterisation: depth 1 so the comp background is optional and the clear can be transparent).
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
// The top-level path (renderFrame -> swapchain of the offscreen canvas), read through a 2D canvas.
async function renderTop(r, frame) {
  const dev = r.offscreenGpu.device;
  dev.pushErrorScope('validation');
  await r.renderFrameAsync(frame, 'offscreen');
  const err = await dev.popErrorScope();
  const c2 = new OffscreenCanvas(W, H), g = c2.getContext('2d');
  g.drawImage(r.getOffscreenCanvas(), 0, 0);
  return { px: g.getImageData(0, 0, W, H).data, err: err ? err.message : null };
}
const px01 = (px, i) => [px[i] / 255, px[i + 1] / 255, px[i + 2] / 255, px[i + 3] / 255];
// Max abs channel error (0..255) of a readback vs expected(i) -> premultiplied rgba 0..1.
function compare(px, expectAt) {
  let maxErr = 0, worst = null;
  for (let i = 0; i < px.length; i += 4) {
    const e = expectAt(i);
    for (let c = 0; c < 4; c++) { const d = Math.abs(px[i + c] - e[c] * 255); if (d > maxErr) { maxErr = d; worst = [((i / 4) % W), Math.floor(i / 4 / W), c, px[i + c], Math.round(e[c] * 255)]; } }
  }
  return { maxErr: Math.round(maxErr * 100) / 100, worst };
}
const diffPx = (a, b) => { let m = 0, at = -1; for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); if (d > m) { m = d; at = i; } } return { max: m, at: at < 0 ? null : [((at / 4) | 0) % W, ((at / 4) / W) | 0, at % 4] }; };
// How many pixels the layer covers (alpha > 10%) and how many the mode changed vs a Normal composite.
const coverage = (alone) => { let n = 0; for (let i = 3; i < alone.length; i += 4) if (alone[i] > 25) n++; return n; };
`;

const RENDER_ENTRY = (baselinePath) => String.raw`
import { WebGPURenderer } from '@/engine/renderer';
${baselinePath ? `import { WebGPURenderer as BaselineRenderer } from '${baselinePath}';` : 'const BaselineRenderer = null;'}
import { resolveFrame } from '@/core/interpolation';
import { createComposition, createRectangleLayer, createCircleLayer, createImageLayer, createTextLayer, createPrecompLayer, createVideoLayer, createParticleLayer, createPolygonLayer, createGenerativePatternLayer } from '@/core/factory';
import { mediaAssetManager } from '@/engine/media/assetManager';
import { compositeLayerBlend, compositeOver, LAYER_BLEND_KEYS } from '@/core/effects/blendModes';
import { createEmitterConfig } from '@/particles/presets';
import { defaultRangeSelector } from '@/text/rangeSelector';
import { DEFAULT_BLUR, DEFAULT_GLOW, DEFAULT_SHADOW } from '@/core/effectDefaults';
${PAGE_LIB}

// ── test media ──
async function backdropBitmap(alpha) {
  const c = new OffscreenCanvas(W, H), g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, W, 0);
  grad.addColorStop(0, '#d02010'); grad.addColorStop(0.35, '#18a050'); grad.addColorStop(0.7, '#2030c0'); grad.addColorStop(1, '#e0e0e0');
  g.globalAlpha = alpha; g.fillStyle = grad; g.fillRect(0, 0, W, H);
  g.fillStyle = '#000000'; for (let x = 0; x < W; x += 40) g.fillRect(x + 20, 0, 8, H);
  g.fillStyle = '#ffffff'; g.fillRect(0, 70, W, 12);
  if (alpha < 1) g.clearRect(0, 140, W, 40); // a fully transparent band at the bottom
  return createImageBitmap(c);
}
async function blobBitmap() {
  const c = new OffscreenCanvas(200, 140), g = c.getContext('2d');
  const rg = g.createRadialGradient(100, 70, 5, 100, 70, 70);
  rg.addColorStop(0, 'rgba(255, 200, 80, 1)'); rg.addColorStop(0.6, 'rgba(255, 90, 30, 0.7)'); rg.addColorStop(1, 'rgba(120, 20, 200, 0)');
  g.fillStyle = rg; g.fillRect(0, 0, 200, 140);
  return createImageBitmap(c);
}
function videoCanvas() {
  const c = new OffscreenCanvas(160, 90), g = c.getContext('2d');
  for (let i = 0; i < 8; i++) { g.fillStyle = 'hsl(' + (i * 45) + ', 80%, ' + (35 + i * 5) + '%)'; g.fillRect(i * 20, 0, 20, 90); }
  g.fillStyle = '#ffffff'; g.beginPath(); g.arc(80, 45, 22, 0, Math.PI * 2); g.fill();
  return c;
}

window.__blendGpu = async () => {
  if (!navigator.gpu || !(await navigator.gpu.requestAdapter())) return { noAdapter: true };
  const r = new WebGPURenderer();
  if (!(await r.initializeOffscreen(W, H))) return { initFailed: true };
  const out = { classes: {}, halfBackdrop: {}, insidePrecomp: {}, multipass: {}, identity: {}, top: {}, lazy: {}, frameMix: {}, info: {} };

  const bdBmp = await backdropBitmap(1), bdHalf = await backdropBitmap(0.5), blob = await blobBitmap();
  const origGet = mediaAssetManager.getImageBitmap.bind(mediaAssetManager);
  mediaAssetManager.getImageBitmap = (id) => (id === 'bd' ? bdBmp : id === 'bd-half' ? bdHalf : id === 'blob' ? blob : origGet(id));
  const vSrc = videoCanvas();
  const frameSource = { getFrame: () => new VideoFrame(vSrc, { timestamp: 0 }) };
  r.setVideoFrameSource(frameSource);

  const subComps = new Map();
  const ctx = { getComposition: (id) => subComps.get(id) ?? null };
  const compOf = (layers) => {
    const comp = createComposition('t', { width: W, height: H, frameRate: 30, durationFrames: 60, backgroundColor: [0, 0, 0, 1] });
    for (const l of comp.background.layers) l.enabled = false; // depth-1 renders: no comp background, transparent clear
    comp.layers = layers;
    return comp;
  };
  const resolve = (layers, frame = 0) => resolveFrame(compOf(layers), frame, ctx);
  const backdrop = (asset = 'bd') => createImageLayer('bd', W / 2, H / 2, asset, W, H, 'png', 0, 60);
  const withMode = (l, mode) => ({ ...structuredClone(l), blendMode: mode });

  // ── the layer classes ──
  const shape = (color = [1, 0.55, 0.15, 1]) => {
    const l = createRectangleLayer('shape', 160, 92, 150, 90, color, 60);
    l.shape.borderRadius.defaultValue = 28; l.transform.rotation.defaultValue = 12; l.transform.opacity.defaultValue = 0.8;
    return l;
  };
  const path = () => {
    const v = (x, y, hi = [0, 0], ho = [0, 0]) => ({ position: [x, y], handleIn: hi, handleOut: ho, vertexType: 'smooth' });
    const l = createPolygonLayer('path', 160, 90, [v(-90, -50, [0, 0], [40, -30]), v(80, -60), v(100, 40, [20, -20], [-10, 30]), v(-60, 60)], true, [0.2, 0.7, 1, 1], 60);
    l.transform.opacity.defaultValue = 0.85;
    return l;
  };
  const text = () => {
    const l = createTextLayer('text', 160, 90, 'BLEND', 60, [1, 0.85, 0.3, 1]);
    l.animOverrides.fontSize.defaultValue = 72;
    return l;
  };
  const image = () => createImageLayer('image', 160, 90, 'blob', 200, 140, 'png', 0, 60);
  const video = () => { const l = createVideoLayer('video', 160, 95, 'vid', 160, 90, 2, 30, 60); l.transform.opacity.defaultValue = 0.9; return l; };
  const particle = () => {
    const cfg = createEmitterConfig({ spawnRate: 160, maxParticles: 400, initialSpeed: { min: 40, max: 120 }, initialSize: { min: 6, max: 16 }, lifetime: { min: 1, max: 2 },
      colorOverLife: [{ t: 0, color: [1, 0.7, 0.2, 1] }, { t: 1, color: [0.9, 0.2, 0.6, 0.6] }] });
    const l = createParticleLayer('particle', W / 2, H / 2, 'custom', JSON.stringify(cfg), 60);
    l.particle.seed = 4242;
    return l;
  };
  const precomp = () => {
    const sub = compOf([createCircleLayer('c', 120, 90, 55, [0.9, 0.4, 1, 1], 60), Object.assign(createTextLayer('st', 200, 90, 'Pc', 60, [0.3, 1, 0.8, 1]), {})]);
    subComps.set(sub.id, sub);
    const l = createPrecompLayer('precomp', sub.id, 60);
    l.transform.position.defaultValue = [W / 2, H / 2];
    l.transform.opacity.defaultValue = 0.9;
    return l;
  };
  const CLASSES = { shape, path, text, image, video, particle, precomp };
  const FRAME = 20; // particles have spawned by then; every other layer is static

  // ── 2. each mode x class == twin (fast path) ──
  const below = await renderExact(r, resolve([backdrop()], FRAME));
  out.info.belowErr = below.err;
  for (const [name, make] of Object.entries(CLASSES)) {
    const l = make();
    const alone = await renderExact(r, resolve([l], FRAME));
    const res = { aloneErr: alone.err, coverage: coverage(alone.px), modes: {} };
    for (const key of LAYER_BLEND_KEYS) {
      const got = await renderExact(r, resolve([backdrop(), withMode(l, key)], FRAME));
      const normal = await renderExact(r, resolve([backdrop(), l], FRAME));
      res.modes[key] = { err: got.err, ...compare(got.px, (i) => compositeLayerBlend(px01(below.px, i), px01(alone.px, i), key)), vsNormal: diffPx(got.px, normal.px).max };
    }
    out.classes[name] = res;
  }

  // Half-transparent backdrop (alpha 0.5, a fully transparent band): the W3C alpha cases.
  {
    const belowH = await renderExact(r, resolve([backdrop('bd-half')], FRAME));
    const l = shape();
    const alone = await renderExact(r, resolve([l], FRAME));
    for (const key of LAYER_BLEND_KEYS) {
      const got = await renderExact(r, resolve([backdrop('bd-half'), withMode(l, key)], FRAME));
      out.halfBackdrop[key] = { err: got.err, ...compare(got.px, (i) => compositeLayerBlend(px01(belowH.px, i), px01(alone.px, i), key)) };
    }
  }

  // Glyph stamps: a text animator (per-glyph blur + tight tracking, so neighbouring glyph halos overlap)
  // makes one resolved layer per glyph. In a blend mode they are flattened first (a blend group), so an
  // overlap is blended once, like AE blends the whole text layer: == twin(below, the text alone).
  {
    const t = text();
    t.animators = [{ enabled: true, splitMode: 'character', selector: { ...defaultRangeSelector(), shape: 'square' }, delta: { blur: 3, tracking: -0.12 } }];
    const f = resolve([t], FRAME);
    const stamps = f.layers.filter((x) => x.id.startsWith(t.id + '#g')).length;
    const alone = await renderExact(r, f);
    out.glyphStamps = { stamps, coverage: coverage(alone.px), modes: {} };
    for (const key of LAYER_BLEND_KEYS) {
      const got = await renderExact(r, resolve([backdrop(), withMode(t, key)], FRAME));
      out.glyphStamps.modes[key] = { err: got.err, ...compare(got.px, (i) => compositeLayerBlend(px01(below.px, i), px01(alone.px, i), key)) };
    }
  }

  // Multiply inside a precomp: the sub-composition renders on a transparent target; the multiply circle
  // half over the square, half over nothing (where it must show as Normal).
  {
    const a = createRectangleLayer('a', 110, 90, 120, 120, [0.9, 0.8, 0.3, 1], 60);
    const b = createCircleLayer('b', 200, 90, 60, [0.3, 0.6, 1, 1], 60);
    const aA = await renderExact(r, resolve([a]));
    const bA = await renderExact(r, resolve([b]));
    const got = await renderExact(r, resolve([a, withMode(b, 'multiply')]));
    const overNothing = (() => { const i = (90 * W + 245) * 4; return got.px[i + 3]; })();
    out.insidePrecomp = { err: got.err, ...compare(got.px, (i) => compositeLayerBlend(px01(aA.px, i), px01(bA.px, i), 'multiply')), alphaOverNothing: overNothing, colourOverNothing: Array.from(got.px.slice((90 * W + 245) * 4, (90 * W + 245) * 4 + 3)) };
  }

  // ── 3. the multipass path (shape, every mode) ──
  {
    const dark = () => shape([0.55, 0.3, 0.12, 1]);
    const base = dark();
    const aloneNo = await renderExact(r, resolve([base], FRAME));
    const glowL = Object.assign(dark(), { id: base.id, glow: { ...DEFAULT_GLOW, mode: 'image', threshold: 0.1, intensity: 0.7, radius: 10, color: [1, 1, 1, 1] } });
    const aloneGlow = await renderExact(r, resolve([glowL], FRAME));
    const shadowL = Object.assign(dark(), { id: base.id, shadow: { ...DEFAULT_SHADOW, lightDistance: 18, blurRadius: 6, color: [0, 0, 0.2, 0.7] } });
    const shadowOnly = await renderExact(r, resolve([{ ...structuredClone(shadowL), shadow: { ...shadowL.shadow, onlyShadow: true } }], FRAME));
    const blurL = Object.assign(dark(), { id: base.id, blur: { ...DEFAULT_BLUR, type: 'gaussian', radius: 5, strength: 0, passes: 1 } });
    const aloneBlur = await renderExact(r, resolve([blurL], FRAME));
    // Motion blur: patch the resolved layer (renderer input), 14 px / frame to the right.
    const mbFrame = (layers) => { const f = resolve(layers, FRAME); const rl = f.layers.find((x) => x.id === base.id); rl.motionBlur = { pivotX: 160, pivotY: 92, vx: 14, vy: 0, scaleRateX: 0, scaleRateY: 0, omega: 0, shutter: 180, phase: 0 }; return f; };
    const aloneMB = await renderExact(r, mbFrame([base]));
    // Track matte: the matte source is the circle directly above the matted shape.
    const matteSrc = createCircleLayer('matte', 190, 92, 55, [1, 1, 1, 1], 60);
    const matted = Object.assign(dark(), { id: base.id, trackMatte: 'alpha' });
    const aloneMatted = await renderExact(r, resolve([matted, matteSrc], FRAME));
    const p = (img, i) => px01(img.px, i);
    for (const key of LAYER_BLEND_KEYS) {
      const m = {};
      const glow = await renderExact(r, resolve([backdrop(), withMode(glowL, key)], FRAME));
      m.glow = { err: glow.err, ...compare(glow.px, (i) => { const c = compositeLayerBlend(p(below, i), p(aloneNo, i), key); const g = p(aloneGlow, i), n = p(aloneNo, i); return [0, 1, 2].map((k) => Math.min(1, c[k] + g[k] - n[k])).concat([c[3]]); }), glowAdded: diffPx(aloneGlow.px, aloneNo.px).max };
      const sh = await renderExact(r, resolve([backdrop(), withMode(shadowL, key)], FRAME));
      m.shadow = { err: sh.err, ...compare(sh.px, (i) => compositeLayerBlend(compositeOver(p(below, i), p(shadowOnly, i)), p(aloneNo, i), key)), shadowCoverage: coverage(shadowOnly.px) };
      const mb = await renderExact(r, mbFrame([backdrop(), withMode(base, key)]));
      m.motionBlur = { err: mb.err, ...compare(mb.px, (i) => compositeLayerBlend(p(below, i), p(aloneMB, i), key)), streak: diffPx(aloneMB.px, aloneNo.px).max };
      const bl = await renderExact(r, resolve([backdrop(), withMode(blurL, key)], FRAME));
      m.layerBlur = { err: bl.err, ...compare(bl.px, (i) => compositeLayerBlend(p(below, i), p(aloneBlur, i), key)), blurred: diffPx(aloneBlur.px, aloneNo.px).max };
      const mt = await renderExact(r, resolve([backdrop(), withMode(matted, key), matteSrc], FRAME));
      m.trackMatte = { err: mt.err, ...compare(mt.px, (i) => compositeLayerBlend(p(below, i), p(aloneMatted, i), key)), matted: diffPx(aloneMatted.px, aloneNo.px).max };
      out.multipass[key] = m;
    }
  }

  // ── 4. byte-identity with the pre-batch renderer ──
  const Base = BaselineRenderer ? new BaselineRenderer() : null;
  if (Base && !(await Base.initializeOffscreen(W, H))) out.info.baselineInit = false;
  if (Base) {
    Base.setVideoFrameSource(frameSource);
    const same = async (name, layers, patch) => {
      const fa = resolve(layers, FRAME), fb = resolve(layers, FRAME);
      if (patch) { patch(fa); patch(fb); }
      const a = await renderExact(r, fa), b = await renderExact(Base, fb);
      out.identity[name] = { errA: a.err, errB: b.err, ...diffPx(a.px, b.px), coverage: coverage(a.px) };
    };
    await same('every class, Normal (fast path)', [backdrop(), image(), video(), particle(), precomp(), shape(), path(), text()]);
    {
      const g = Object.assign(shape(), { glow: { ...DEFAULT_GLOW, threshold: 0.2 }, shadow: { ...DEFAULT_SHADOW } });
      const t = Object.assign(text(), { blur: { ...DEFAULT_BLUR, type: 'gaussian', radius: 4, strength: 0, passes: 1 } });
      const im = image();
      const mt = Object.assign(path(), { trackMatte: 'alpha' }), src = createCircleLayer('src', 160, 90, 50, [1, 1, 1, 1], 60);
      await same('Normal multipass: glow + shadow, layer Blur, motion blur, track matte', [backdrop(), im, g, t, mt, src],
        (f) => { const rl = f.layers.find((x) => x.id === im.id); rl.motionBlur = { pivotX: 160, pivotY: 90, vx: 10, vy: 4, scaleRateX: 0, scaleRateY: 0, omega: 0, shutter: 180, phase: 0 }; });
    }
    await same('unsupported modes draw as Normal (overlay shape, lighten text, darken image, difference path, softLight video)',
      [backdrop(), withMode(image(), 'darken'), withMode(video(), 'softLight'), withMode(shape(), 'overlay'), withMode(path(), 'difference'), withMode(text(), 'lighten')]);
    {
      const pat = createGenerativePatternLayer('pat', 160, 90, 200, 120, JSON.stringify({ type: 'plasma' }), { scale: 1, rotation: 0, warp: 0, contrast: 1 }, 60);
      await same('GPU pattern layer in add mode (its own blend path, unchanged)', [backdrop(), withMode(pat, 'add')]);
    }
    // The pre-batch renderer drew a content layer in add mode exactly like Normal (the gap this closes).
    {
      const l = shape();
      const oldAdd = await renderExact(Base, resolve([backdrop(), withMode(l, 'add')], FRAME));
      const oldNormal = await renderExact(Base, resolve([backdrop(), l], FRAME));
      out.info.preBatchAddVsNormal = diffPx(oldAdd.px, oldNormal.px).max;
    }
    // Top-level path (renderFrame onto the offscreen canvas, comp background on): Normal identical.
    {
      const layers = [image(), shape(), path(), text()];
      const comp = compOf(layers); for (const l of comp.background.layers) l.enabled = true;
      const a = await renderTop(r, resolveFrame(comp, FRAME, ctx)), b = await renderTop(Base, resolveFrame(comp, FRAME, ctx));
      out.identity['top-level renderFrame, Normal'] = { errA: a.err, errB: b.err, ...diffPx(a.px, b.px), coverage: 1 };
    }
  }
  // Top-level path blends too (the call export / render_frame make): == the exact-target result.
  {
    const l = shape();
    for (const key of LAYER_BLEND_KEYS) {
      const layers = [backdrop(), withMode(l, key)];
      const a = await renderTop(r, resolve(layers, FRAME)), b = await renderExact(r, resolve(layers, FRAME));
      out.top[key] = { err: a.err, ...diffPx(a.px, b.px) };
    }
  }

  // ── 5. lazy: a fresh renderer compiles nothing new for Normal frames; one variant per first use ──
  {
    const r2 = new WebGPURenderer();
    await r2.initializeOffscreen(W, H);
    r2.setVideoFrameSource(frameSource);
    const dev2 = r2.offscreenGpu.device;
    const count = () => MODULES.filter((x) => x.device === dev2).length;
    const premul = () => MODULES.filter((x) => x.device === dev2 && x.code.includes('fn fsStraight(')).length;
    const afterInit = count();
    await renderExact(r2, resolve([backdrop(), shape(), text(), Object.assign(shape(), { glow: { ...DEFAULT_GLOW } })], FRAME));
    const afterNormal = count();
    await renderExact(r2, resolve([backdrop(), withMode(shape(), 'add')], FRAME));
    const afterShapeAdd = { modules: count(), premul: premul(), keys: [...(r2.offscreenGpu.layerBlend?.keys() ?? [])] };
    await renderExact(r2, resolve([backdrop(), withMode(shape(), 'add'), withMode(shape(), 'screen')], FRAME));
    const afterScreen = { modules: count(), premul: premul(), keys: [...(r2.offscreenGpu.layerBlend?.keys() ?? [])] };
    out.lazy = { afterInit, afterNormal, afterShapeAdd, afterScreen };
  }

  // ── 6. frame-mix video: a blended clip splits the crossfade opacity ──
  {
    const v = video();
    v.video.frameBlend = true; v.video.playbackRate = 0.5; v.video.sourceFrameRate = 30;
    const f = (mode) => resolve([withMode(v, mode)], 1).layers.filter((x) => x.layerType === 'video').map((x) => Math.round(x.transform.opacity * 1000) / 1000);
    out.frameMix = { normal: f('normal'), add: f('add'), screen: f('screen') };
  }

  // ── 1. every shader module compiled (init + lazily built variants, both renderers) ──
  const compileErrors = [];
  for (const { m } of MODULES) { const info = await m.getCompilationInfo(); for (const msg of info.messages) if (msg.type === 'error') compileErrors.push(msg.message + ' (line ' + msg.lineNum + ')'); }
  out.modules = MODULES.length;
  out.premulModules = MODULES.filter((x) => x.code.includes('fn fsStraight(')).length;
  out.compileErrors = compileErrors;
  out.variantKeys = [...(r.offscreenGpu.layerBlend?.entries() ?? [])].map(([k, v]) => k + (v ? '=' + v.length : '=null'));
  mediaAssetManager.getImageBitmap = origGet;
  return out;
};
`;

// ── 7. the real Inspector Blend dropdown + editor.setBlendMode through the store and the agent runtime ──
const UI_ENTRY = String.raw`
import React from 'react';
import { createRoot } from 'react-dom/client';
import { Inspector } from '@/ui/panels/Inspector';
import { useEditorStore } from '@/store/editor';
import { useHistoryStore } from '@/store/history';
import { runAgentAction } from '@/agent/runtime';
import { WebGPURenderer } from '@/engine/renderer';
import { resolveFrame } from '@/core/interpolation';
import { createRectangleLayer, createAudioLayer } from '@/core/factory';
${PAGE_LIB}

document.body.style.margin = '0';
let renderer = null, ids = {};
const blendSelect = () => {
  const label = Array.from(document.querySelectorAll('label')).find((l) => l.textContent.trim() === 'Blend');
  return label ? label.parentElement.querySelector('select') : null;
};
window.__ui = {
  async setup() {
    const st = useEditorStore.getState();
    const bg = createRectangleLayer('bg', W / 2, H / 2, W, H, [0.2, 0.3, 0.6, 1], 30);
    const s = createRectangleLayer('blend me', W / 2, H / 2, 160, 100, [0.9, 0.5, 0.2, 1], 30);
    const audio = createAudioLayer('a', 'aud', 1, 48000, 2, 30);
    const composition = { ...st.composition, settings: { ...st.composition.settings, width: W, height: H }, layers: [bg, s, ...(audio ? [audio] : [])] };
    useEditorStore.setState({ composition });
    useEditorStore.getState().selectLayer(s.id, false, 'canvas');
    ids = { bg: bg.id, s: s.id, audio: audio ? audio.id : null };
    const host = document.createElement('div');
    host.style.cssText = 'position:relative;width:420px;';
    document.body.appendChild(host);
    createRoot(host).render(React.createElement(Inspector));
    renderer = new WebGPURenderer();
    return { ok: await renderer.initializeOffscreen(W, H) };
  },
  select() { const el = blendSelect(); return el ? { value: el.value, options: Array.from(el.options).map((o) => o.value) } : null; },
  // Drive the real <select> the way a user's pick does: the native value setter + a change event.
  choose(mode) {
    const el = blendSelect();
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
    setter.call(el, mode);
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  },
  hint() { return Array.from(document.querySelectorAll('p')).some((p) => p.textContent.includes('Draws as Normal for now')); },
  mode(id = ids.s) { return useEditorStore.getState().composition.layers.find((l) => l.id === id)?.blendMode; },
  history() { return useHistoryStore.getState().undoStack.map((c) => c.label); },
  undo() { useHistoryStore.getState().undo(); },
  storeSet(id, mode) { useEditorStore.getState().setBlendMode(id ?? ids.s, mode); return this.mode(id ?? ids.s); },
  async agent(args) { const res = await runAgentAction('editor.setBlendMode', { layerId: ids.s, ...args }); return { ok: res.ok, error: res.ok ? null : res.error, mode: this.mode() }; },
  ids() { return ids; },
  async renderPx() {
    const frame = resolveFrame(useEditorStore.getState().composition, 0);
    const r = await renderExact(renderer, frame);
    const i = (90 * W + 160) * 4;
    return { err: r.err, centre: Array.from(r.px.slice(i, i + 4)) };
  },
};
`;

const chrome = findChrome();
if (!chrome) {
  console.error('✖ gpu:blend needs Chrome/Chromium/Edge with WebGPU (set CHROME_PATH).');
  process.exit(2);
}

const dir = makeTempDir('gpu-blend-');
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
  const { value, logs } = await runInHeadlessChrome({ dir, expression: `(async () => { await import('/bundle.js'); return await window.__blendGpu(); })()`, timeoutMs: 300000 });
  if (!value || value.noAdapter) throw new Error('no WebGPU adapter in headless Chrome');
  if (value.initFailed) throw new Error('offscreen renderer init failed');

  check(`all ${value.modules} shader modules compile, incl. ${value.premulModules} premultiplied-output blend twins (variants built: ${value.variantKeys.join(' ')})`, () => {
    assert.deepEqual(value.compileErrors, []);
    assert.ok(value.premulModules >= 4, 'shape, path, text and image twins were built');
    assert.ok(value.variantKeys.every((k) => !k.endsWith('=null')), 'no variant failed to build');
    assert.ok(value.variantKeys.includes('shape:multiply=2'), 'multiply is two steps');
  });

  const TOL = 2;
  for (const [cls, res] of Object.entries(value.classes)) {
    for (const [key, m] of Object.entries(res.modes)) {
      check(`${key} on a ${cls} layer == the twin (max err ${m.maxErr}/255; ${res.coverage} px covered; differs from Normal by up to ${m.vsNormal})`, () => {
        assert.equal(res.aloneErr, null);
        assert.equal(m.err, null);
        assert.ok(res.coverage > 300, `the ${cls} layer drew (${res.coverage} px)`);
        assert.ok(m.maxErr <= TOL, `max channel error ${m.maxErr} at [x, y, c, got, want] ${JSON.stringify(m.worst)}`);
        assert.ok(m.vsNormal > 20, `the mode is visible (differs from Normal by ${m.vsNormal})`);
      });
    }
  }
  for (const [key, m] of Object.entries(value.halfBackdrop)) {
    check(`${key} over a half-transparent backdrop (alpha 0.5 + a clear band) == the twin incl. alpha (max err ${m.maxErr}/255)`, () => {
      assert.equal(m.err, null);
      assert.ok(m.maxErr <= TOL, JSON.stringify(m.worst));
    });
  }
  for (const [key, m] of Object.entries(value.glyphStamps.modes)) {
    check(`${key} on a text layer drawn as ${value.glyphStamps.stamps} blurred, overlapping glyph stamps == the twin of the whole text (flattened once, max err ${m.maxErr}/255)`, () => {
      assert.ok(value.glyphStamps.stamps >= 5, 'one stamp per glyph');
      assert.ok(value.glyphStamps.coverage > 300);
      assert.equal(m.err, null);
      assert.ok(m.maxErr <= TOL, JSON.stringify(m.worst));
    });
  }
  check(`multiply inside a precomp (transparent target) == the twin; over nothing it shows as Normal (max err ${value.insidePrecomp.maxErr}/255, alpha there ${value.insidePrecomp.alphaOverNothing})`, () => {
    const s = value.insidePrecomp;
    assert.equal(s.err, null);
    assert.ok(s.maxErr <= TOL, JSON.stringify(s.worst));
    assert.equal(s.alphaOverNothing, 255);
    assert.ok(Math.abs(s.colourOverNothing[0] - 77) <= 2 && Math.abs(s.colourOverNothing[2] - 255) <= 2, JSON.stringify(s.colourOverNothing));
  });

  for (const [key, m] of Object.entries(value.multipass)) {
    for (const [fx, s] of Object.entries(m)) {
      const extra = s.glowAdded ?? s.shadowCoverage ?? s.streak ?? s.blurred ?? s.matted;
      check(`multipass: ${key} shape with ${fx} == the twin of its isolated composite (max err ${s.maxErr}/255; effect present: ${extra})`, () => {
        assert.equal(s.err, null);
        assert.ok(s.maxErr <= (fx === 'glow' ? 3 : TOL), `max channel error ${s.maxErr} at ${JSON.stringify(s.worst)}`);
        assert.ok(extra > 20, `${fx} actually changed the layer (${extra})`);
      });
    }
  }

  for (const [name, s] of Object.entries(value.identity)) {
    check(`byte-identical to the pre-batch renderer: ${name}`, () => {
      assert.equal(s.errA, null);
      assert.equal(s.errB, null);
      assert.ok(s.coverage > 0);
      assert.equal(s.max, 0, `differs by ${s.max} at [x, y, c] ${JSON.stringify(s.at)}`);
    });
  }
  if (value.info.preBatchAddVsNormal != null) {
    check(`the pre-batch renderer drew an add-mode shape exactly like Normal (diff ${value.info.preBatchAddVsNormal}): the gap this closes`, () => {
      assert.equal(value.info.preBatchAddVsNormal, 0);
    });
  }
  for (const [key, s] of Object.entries(value.top)) {
    check(`top-level renderFrame (the export / render_frame call) blends ${key} like the exact target (diff ${s.max})`, () => {
      assert.equal(s.err, null);
      assert.ok(s.max <= 1, JSON.stringify(s.at));
    });
  }

  check(`lazy: Normal frames compile nothing new (${value.lazy.afterInit} -> ${value.lazy.afterNormal} modules); the first add shape builds one twin (${value.lazy.afterShapeAdd.keys}), screen reuses it (${value.lazy.afterScreen.keys})`, () => {
    const l = value.lazy;
    assert.equal(l.afterNormal, l.afterInit);
    assert.equal(l.afterShapeAdd.premul, 1);
    assert.deepEqual(l.afterShapeAdd.keys, ['shape:add']);
    assert.equal(l.afterScreen.premul, 1, 'the twin module is shared across modes');
    assert.deepEqual(l.afterScreen.keys.sort(), ['shape:add', 'shape:screen']);
  });

  check(`frame-mix video: Normal keeps the over-crossfade ${JSON.stringify(value.frameMix.normal)}; add / screen split it ${JSON.stringify(value.frameMix.add)} ${JSON.stringify(value.frameMix.screen)}`, () => {
    assert.deepEqual(value.frameMix.normal, [0.9, 0.45]);
    assert.deepEqual(value.frameMix.add, [0.45, 0.45]);
    assert.deepEqual(value.frameMix.screen, [0.45, 0.45]);
  });

  // ── 7. UI + store + agent ──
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
    o.select = await ev('window.__ui.select()');
    o.normalPx = await ev('window.__ui.renderPx()');
    await ev("window.__ui.choose('add')");
    await settle();
    o.afterAdd = { mode: await ev('window.__ui.mode()'), history: await ev('window.__ui.history()'), hint: await ev('window.__ui.hint()'), select: await ev('window.__ui.select()') };
    o.addPx = await ev('window.__ui.renderPx()');
    await ev("window.__ui.choose('overlay')");
    await settle();
    o.afterOverlay = { mode: await ev('window.__ui.mode()'), hint: await ev('window.__ui.hint()') };
    o.overlayPx = await ev('window.__ui.renderPx()');
    await ev('window.__ui.undo()');
    await settle();
    o.afterUndo = { mode: await ev('window.__ui.mode()'), select: await ev('window.__ui.select()'), hint: await ev('window.__ui.hint()') };
    o.storeBogus = await ev("window.__ui.storeSet(null, 'bogus')");
    const ids = await ev('window.__ui.ids()');
    o.audioIgnored = ids.audio ? await ev(`window.__ui.storeSet(${JSON.stringify(ids.audio)}, 'add')`) : 'n/a';
    o.agentScreen = await ev("window.__ui.agent({ mode: 'screen' })");
    o.agentBogus = await ev("window.__ui.agent({ mode: 'lighter' })");
    o.historyEnd = await ev('window.__ui.history()');
    o.logs = page.logs.filter((l) => /^(error|exception)/.test(l));
    return o;
  });

  check('UI: the Blend dropdown lists all 13 modes on a shape layer', () => {
    assert.equal(ui.setup.ok, true);
    assert.ok(ui.select, 'Blend select found');
    assert.equal(ui.select.value, 'normal');
    assert.equal(ui.select.options.length, 13);
  });
  check(`UI: picking Add sets the layer's mode through editor.setBlendMode (one undo step "Set Blend Mode") and renders lighter (${ui.normalPx.centre} -> ${ui.addPx.centre})`, () => {
    assert.equal(ui.afterAdd.mode, 'add');
    assert.equal(ui.afterAdd.history.at(-1), 'Set Blend Mode');
    assert.equal(ui.afterAdd.select.value, 'add');
    assert.equal(ui.afterAdd.hint, false, 'no "draws as Normal" hint for a rendered mode');
    assert.equal(ui.addPx.err, null);
    assert.ok(ui.addPx.centre[0] >= ui.normalPx.centre[0] && ui.addPx.centre[2] > ui.normalPx.centre[2] + 40, 'add brightens the centre');
  });
  check('UI: an unsupported mode (Overlay) is stored, shows the "Draws as Normal for now" hint and renders as Normal; undo restores Add', () => {
    assert.equal(ui.afterOverlay.mode, 'overlay');
    assert.equal(ui.afterOverlay.hint, true);
    assert.deepEqual(ui.overlayPx.centre, ui.normalPx.centre);
    assert.equal(ui.afterUndo.mode, 'add');
    assert.equal(ui.afterUndo.select.value, 'add');
    assert.equal(ui.afterUndo.hint, false);
  });
  check('store: setBlendMode ignores unknown modes and layers without pixels (audio)', () => {
    assert.equal(ui.storeBogus, 'add');
    if (ui.audioIgnored !== 'n/a') assert.notEqual(ui.audioIgnored, 'add');
  });
  check(`agent: editor.setBlendMode runs through the whitelist (screen ok), an unknown mode is rejected with a hint (${ui.agentBogus.error})`, () => {
    assert.equal(ui.agentScreen.ok, true);
    assert.equal(ui.agentScreen.mode, 'screen');
    assert.equal(ui.agentBogus.ok, false);
    assert.match(String(ui.agentBogus.error), /must be one of/);
    assert.equal(ui.agentBogus.mode, 'screen');
  });
  check('UI: no React / runtime errors logged', () => {
    assert.deepEqual(ui.logs, []);
  });

  const gpuErrors = logs.filter((l) => /WGSL|validation|GPUValidationError|Invalid ShaderModule/i.test(l));
  check('no WebGPU validation / WGSL errors logged by the page', () => {
    assert.deepEqual(gpuErrors, []);
  });

  console.log(`\n✓ all ${passed} GPU checks passed`);
} catch (err) {
  console.error('\n✖ gpu:blend failed:', err && err.stack ? err.stack : err);
  process.exitCode = 1;
} finally {
  rmSync(dir, { recursive: true, force: true });
}
