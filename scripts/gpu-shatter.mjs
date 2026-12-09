// gpu:shatter (B101): the shatter / card-dance render on real WebGPU. NOT part of `npm test` (CI has no GPU):
//   node scripts/gpu-shatter.mjs   (or: npm run gpu:shatter)
//
// Part A - the real offscreen WebGPURenderer (the export / render_frame renderer), frames resolved by the real
// resolveFrame, read back byte-exact over an opaque black clear:
//  1. Every shader module compiles; no validation errors anywhere.
//  2. The impact frame (the layer untouched) is byte-identical to the layer without the modifier.
//  3. ASSEMBLED: the pieces at rest (past the impact, zero force / spin / gravity, so the layer is drawn as N masked
//     stamps) == the layer itself, for an opaque rotated / scaled / anchored image, a half-transparent image (no
//     double compositing at the seams), a video (pieces share ONE texture), a precomp (rendered ONCE per frame for
//     all its pieces), a text layer (its ink overhang is covered) and an Add-blended image (pieces flatten as one
//     blend group).
//  4. EXPLODED == the CPU prediction: every pixel of an exploded frame (shards flown, spun, faded; a blast radius
//     leaving pieces in place; the layer's own ellipse mask riding along; card-dance tiles scaled and spun) equals
//     the over-composite of the resolved stamps computed on the CPU (inverse stamp placement -> bilinear sample of
//     the source picture, x the CPU twin of the mask shader on the stamp's packed masks); gaps show the background.
//  5. Scrubbing order never changes a frame; motion blur streaks the flying shards.
//  6. Frames without a shattered layer are byte-identical to the pre-batch renderer (pinned commit, renderer.ts +
//     maskCoverage.ts bundled side by side).
//  7. The real Shatter section (Animate tab) + store + agent.shatterLayer through the whitelist: one undo step per
//     edit, impactComp lands on the layer box, clear errors.
// Part B - the real app through the MCP (dev server): agent.shatterLayer on an imported picture: render_frame at the
// impact frame == before, an exploded frame shows gaps, one undo step, export_project -> import_project renders
// byte-identical, export_mp4 == render_frame; a shattered VIDEO clip renders its pieces in the export.
import assert from 'node:assert/strict';
import { execFileSync, execSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { bundleEntry, findChrome, makeTempDir, withHeadlessPage, ROOT } from './lib/headless-gpu.mjs';

// The last commit before B101 touched the renderer / the mask packer.
const BASELINE_COMMIT = '1f21da3';
const fwd = (p) => p.replace(/\\/g, '/').replace(/\/$/, '');
const ROOT_F = fwd(ROOT);

const PAGE = (baselinePath) => String.raw`
import { WebGPURenderer } from '@/engine/renderer';
${baselinePath ? `import { WebGPURenderer as BaselineRenderer } from '${baselinePath}';` : 'const BaselineRenderer = null;'}
import { resolveFrame } from '@/core/interpolation';
import { createComposition, createImageLayer, createTextLayer, createPrecompLayer, createVideoLayer, createCircleLayer, createMask } from '@/core/factory';
import { mediaAssetManager } from '@/engine/media/assetManager';
import { sanitizeShatter, SHATTER_DEFAULTS, compToLayer } from '@/core/destruction/shatter';
import { packMaskSlots, maskStackCoverage } from '@/core/maskCoverage';
import { defaultRangeSelector } from '@/text/rangeSelector';

const W = 512, H = 320, PW = 240, PH = 160; // W * 4 must be a multiple of 256 (copyTextureToBuffer bytesPerRow)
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
// Render a resolved frame into our own texture (opaque black clear, no comp background) through the real entry.
async function renderExact(r, frame) {
  const gpu = r.offscreenGpu, dev = gpu.device;
  const tex = dev.createTexture({ size: [W, H], format: gpu.format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
  dev.pushErrorScope('validation');
  r.renderFrameUnsafe(frame, 'offscreen', { targetView: tex.createView(), targetW: W, targetH: H, clearAlpha: 1, depth: 1 });
  await dev.queue.onSubmittedWorkDone();
  const err = await dev.popErrorScope();
  const px = await readTex(dev, tex, gpu.format);
  tex.destroy();
  return { px, err: err ? err.message : null };
}
const diffStats = (a, b) => {
  let n = 0, n2 = 0, max = 0, sum = 0, at = null;
  for (let i = 0; i < a.length; i += 4) {
    let d = 0;
    for (let c = 0; c < 3; c++) d = Math.max(d, Math.abs(a[i + c] - b[i + c]));
    if (d > 0) n++;
    if (d > 2) n2++;
    if (d > max) { max = d; at = [(i / 4) % W, Math.floor(i / 4 / W)]; }
    sum += d;
  }
  return { n, n2, max, mean: Math.round((sum / (a.length / 4)) * 1000) / 1000, at };
};

// ── test media ──
function paneCanvas(alpha) {
  const c = new OffscreenCanvas(PW, PH), g = c.getContext('2d');
  const gr = g.createLinearGradient(0, 0, PW, 0);
  gr.addColorStop(0, '#e03020'); gr.addColorStop(0.5, '#20b060'); gr.addColorStop(1, '#3040e0');
  g.globalAlpha = alpha; g.fillStyle = gr; g.fillRect(0, 0, PW, PH);
  const v = g.createLinearGradient(0, 0, 0, PH);
  v.addColorStop(0, 'rgba(255,255,255,0.5)'); v.addColorStop(1, 'rgba(0,0,0,0.4)');
  g.fillStyle = v; g.fillRect(0, 0, PW, PH);
  const rg = g.createRadialGradient(150, 70, 4, 150, 70, 46);
  rg.addColorStop(0, 'rgba(255,240,120,1)'); rg.addColorStop(1, 'rgba(255,240,120,0)');
  g.fillStyle = rg; g.fillRect(0, 0, PW, PH);
  g.globalAlpha = alpha; g.fillStyle = '#101010'; g.fillRect(30, 20, 14, 120); g.fillRect(70, 100, 120, 12);
  if (alpha < 1) g.clearRect(180, 110, 40, 30);
  return c;
}
function videoCanvas(n) {
  const c = new OffscreenCanvas(PW, PH), g = c.getContext('2d');
  for (let i = 0; i < 8; i++) { g.fillStyle = 'hsl(' + ((i * 45 + n * 7) % 360) + ', 75%, ' + (35 + i * 4) + '%)'; g.fillRect(i * 30, 0, 30, PH); }
  g.fillStyle = '#ffffff'; g.beginPath(); g.arc(60 + n * 2, 80, 26, 0, Math.PI * 2); g.fill();
  return c;
}

let r = null, base = null, out = null, ctx = null, subComps = null, paneData = null;
const compOf = (layers, settings = {}) => {
  const comp = createComposition('t', { width: W, height: H, frameRate: 30, durationFrames: 120, backgroundColor: [0, 0, 0, 1], ...settings });
  for (const l of comp.background.layers) l.enabled = false;
  comp.layers = layers;
  return comp;
};
const resolve = (layers, frame, settings) => resolveFrame(compOf(layers, settings), frame, ctx);
const pane = (asset = 'pane') => {
  const l = createImageLayer('pane', 250, 165, asset, PW, PH, 'png', 0, 120);
  l.transform.rotation.defaultValue = 17;
  l.transform.scale.defaultValue = [1.2, 0.85];
  l.transform.anchorPoint.defaultValue = [10, -6];
  return l;
};
const withShatter = (l, o) => ({ ...structuredClone(l), shatter: sanitizeShatter({ ...SHATTER_DEFAULTS, ...o }) });
const REST = { startFrame: 5, force: 0, spin: 0, gravity: 0, fadeFrames: 0, pieces: 32, seed: 3 };

// CPU prediction of a frame: the over-composite of every resolved stamp (all are opaque-pane image stamps here).
function predict(frame) {
  const pred = new Float32Array(W * H * 3);
  const edge = new Uint8Array(W * H);
  const stamps = frame.layers.map((l) => {
    const block = new Float32Array(96);
    const n = packMaskSlots(l.masks, block, 0);
    return { t: l.transform, block, n };
  });
  const sample = (u, v) => {
    const x = Math.min(PW - 1, Math.max(0, u * PW - 0.5)), y = Math.min(PH - 1, Math.max(0, v * PH - 0.5));
    const x0 = Math.floor(x), y0 = Math.floor(y), x1 = Math.min(PW - 1, x0 + 1), y1 = Math.min(PH - 1, y0 + 1), fx = x - x0, fy = y - y0;
    const at = (xx, yy, c) => paneData[(yy * PW + xx) * 4 + c] / 255;
    return [0, 1, 2].map((c) => (at(x0, y0, c) * (1 - fx) + at(x1, y0, c) * fx) * (1 - fy) + (at(x0, y1, c) * (1 - fx) + at(x1, y1, c) * fx) * fy);
  };
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const px = x + 0.5, py = y + 0.5, o = (y * W + x) * 3;
      for (const s of stamps) {
        const P = compToLayer(s.t, [px, py]);
        const dx = (PW / 2 - Math.abs(P[0])) * Math.abs(s.t.scaleX), dy = (PH / 2 - Math.abs(P[1])) * Math.abs(s.t.scaleY);
        if (dx > -1 && dy > -1 && (dx < 1 || dy < 1)) edge[y * W + x] = 1;
        if (dx <= 0 || dy <= 0) continue;
        const a = s.t.opacity * maskStackCoverage(s.block, 0, s.n, px, py);
        if (!(a > 0)) continue;
        const c = sample(P[0] / PW + 0.5, P[1] / PH + 0.5);
        for (let k = 0; k < 3; k++) pred[o + k] = c[k] * a + pred[o + k] * (1 - a);
      }
    }
  }
  return { pred, edge };
}
function compareToPrediction(px, { pred, edge }) {
  let n = 0, max = 0, sum = 0, over3 = 0, at = null;
  const errs = [];
  for (let i = 0; i < W * H; i++) {
    if (edge[i]) continue;
    let d = 0;
    for (let k = 0; k < 3; k++) d = Math.max(d, Math.abs(px[i * 4 + k] - pred[i * 3 + k] * 255));
    n++; sum += d; errs.push(d);
    if (d > 3) over3++;
    if (d > max) { max = d; at = [i % W, Math.floor(i / W)]; }
  }
  errs.sort((a, b) => a - b);
  return { n, max: Math.round(max * 100) / 100, mean: Math.round((sum / n) * 1000) / 1000, p999: Math.round(errs[Math.floor(errs.length * 0.999)] * 100) / 100, over3, at };
}

window.__sh = async (stage) => {
  const t0 = performance.now();
  let res = null;
  try { res = await STAGES[stage](); } catch (e) { res = { thrown: String(e && e.stack || e) }; }
  return { res, ms: Math.round(performance.now() - t0) };
};
window.__shOut = () => out;

const STAGES = {
  async setup() {
    if (!navigator.gpu || !(await navigator.gpu.requestAdapter())) return { noAdapter: true };
    r = new WebGPURenderer();
    if (!(await r.initializeOffscreen(W, H))) return { initFailed: true };
    if (BaselineRenderer) { base = new BaselineRenderer(); if (!(await base.initializeOffscreen(W, H))) base = null; }
    out = { info: {}, assembled: {}, impactFrame: null, twin: {}, share: {}, purity: null, blur: null, identity: {} };
    const opaque = paneCanvas(1), half = paneCanvas(0.6);
    paneData = opaque.getContext('2d').getImageData(0, 0, PW, PH).data;
    const bdc = new OffscreenCanvas(W, H);
    bdc.getContext('2d').drawImage(videoCanvas(3), 0, 0, W, H);
    const bmp = { pane: await createImageBitmap(opaque), half: await createImageBitmap(half), bd: await createImageBitmap(bdc) };
    const origGet = mediaAssetManager.getImageBitmap.bind(mediaAssetManager);
    mediaAssetManager.getImageBitmap = (id) => bmp[id] ?? origGet(id);
    const frameSource = { getFrame: (_asset, n) => new VideoFrame(videoCanvas(n), { timestamp: n * 33333 }) };
    r.setVideoFrameSource(frameSource);
    if (base) base.setVideoFrameSource(frameSource);
    subComps = new Map();
    ctx = { getComposition: (id) => subComps.get(id) ?? null };
    return { ok: true, baseline: !!base };
  },

  async assembled() {
    const cases = {
      'opaque image (rotated, scaled, anchored)': () => [pane()],
      'half-transparent image with a hole': () => [pane('half')],
      'add-blended image over a backdrop': () => [createImageLayer('bd', W / 2, H / 2, 'bd', W, H, 'png', 0, 120), Object.assign(pane(), { blendMode: 'add' })],
      'video (frame 8 of the clip)': () => { const v = createVideoLayer('clip', 240, 160, 'vid', PW, PH, 4, 30, 120); v.transform.rotation.defaultValue = -9; return [v]; },
      'precomp (circle + text)': () => {
        const sub = compOf([createCircleLayer('c', 200, 150, 70, [0.9, 0.5, 0.1, 1], 120), createTextLayer('t', 260, 170, 'Pc', 120, [0.3, 1, 0.8, 1])]);
        subComps.set(sub.id, sub);
        const p = createPrecompLayer('pc', sub.id, 120);
        p.transform.position.defaultValue = [W / 2, H / 2];
        p.transform.rotation.defaultValue = 6;
        return [p];
      },
      'text (italic overhang, per-glyph animator)': () => {
        const t = createTextLayer('word', 240, 160, 'Shatter fx', 120, [1, 0.85, 0.3, 1]);
        t.animOverrides.fontSize.defaultValue = 64;
        t.content.spans[0].style.fontStyle = 'italic';
        t.animators = [{ enabled: true, splitMode: 'character', selector: { ...defaultRangeSelector() }, delta: { rotation: 0 } }];
        return [t];
      },
    };
    for (const [name, make] of Object.entries(cases)) {
      console.log('[progress] assembled: ' + name);
      const layers = make();
      const plain = await renderExact(r, resolve(layers, 8));
      // Text: fewer pieces (each glyph stamp is cut by every piece it touches; 256 stamps per layer at most).
      const opts = name.startsWith('text') ? { ...REST, pieces: 16 } : REST;
      const shLayers = layers.map((l, i) => (i === layers.length - 1 ? withShatter(l, opts) : l));
      const frame = resolve(shLayers, 8);
      const pieces = frame.layers.filter((l) => l.pieceOf).length;
      let nested = 0;
      const orig = r.renderFrameUnsafe;
      r.renderFrameUnsafe = function (f, t, o) { if (o && o.depth === 2) nested++; return orig.call(this, f, t, o); };
      const shat = await renderExact(r, frame);
      delete r.renderFrameUnsafe;
      const videoKeys = [...r.videoTex.textures.keys()];
      let covered = 0;
      for (let i = 0; i < plain.px.length; i += 4) if (plain.px[i] + plain.px[i + 1] + plain.px[i + 2] > 0) covered++;
      out.assembled[name] = { err: plain.err || shat.err, pieces, covered, ...diffStats(plain.px, shat.px), nested, videoKeys };
    }
    // The impact frame itself: the plain draw (no pieces).
    const p0 = await renderExact(r, resolve([pane()], 5));
    const f5 = resolve([withShatter(pane(), { ...REST, force: 900, spin: 360, gravity: 1800 })], 5);
    const s0 = await renderExact(r, f5);
    out.impactFrame = { pieces: f5.layers.filter((l) => l.pieceOf).length, ...diffStats(p0.px, s0.px), err: p0.err || s0.err };
    return true;
  },

  async twins() {
    const cases = {
      'shatter: flown, spun, faded (frame 14)': [withShatter(pane(), { startFrame: 5, pieces: 28, seed: 9, force: 420, spin: 300, gravity: 900, fadeFrames: 24, impactX: 0.35, impactY: 0.55 }), 14],
      'shatter: blast radius (some pieces stay)': [withShatter(pane(), { startFrame: 5, pieces: 40, seed: 2, force: 500, spin: 200, gravity: 600, radius: 90, impactX: 0.2, impactY: 0.3, fadeFrames: 0 }), 12],
      'shatter: the layer\'s own ellipse mask rides along': [(() => { const l = pane(); const m = createMask('ellipse', 250, 165, 220, 150); m.feather.defaultValue = 4; l.masks = [m]; return withShatter(l, { startFrame: 5, pieces: 20, seed: 4, force: 300, spin: 500, gravity: 0, fadeFrames: 0 }); })(), 13],
      'cards: tiles scaled + spun in order (frame 16)': [withShatter(pane(), { mode: 'cards', cols: 6, rows: 4, startFrame: 5, order: 'diagonal', direction: 'out', distance: 160, tileFrames: 14, stagger: 12 }), 16],
    };
    for (const [name, [layer, f]] of Object.entries(cases)) {
      console.log('[progress] twin: ' + name);
      const frame = resolve([layer], f);
      const g = await renderExact(r, frame);
      const p = predict(frame);
      const cmp = compareToPrediction(g.px, p);
      // gaps: pixel centres the plain layer covered that no piece covers now -> exactly the black background
      const plainFrame = resolve([{ ...layer, shatter: undefined }], f);
      const plain = await renderExact(r, plainFrame);
      let gaps = 0, gapBad = 0;
      for (let i = 0; i < W * H; i++) {
        if (p.edge[i]) continue;
        const was = plain.px[i * 4] + plain.px[i * 4 + 1] + plain.px[i * 4 + 2] > 30;
        const now = p.pred[i * 3] + p.pred[i * 3 + 1] + p.pred[i * 3 + 2];
        if (was && now === 0) { gaps++; if (g.px[i * 4] + g.px[i * 4 + 1] + g.px[i * 4 + 2] !== 0) gapBad++; }
      }
      out.twin[name] = { err: g.err, stamps: frame.layers.length, gaps, gapBad, ...cmp };
    }
    return true;
  },

  async share() {
    const v = withShatter(createVideoLayer('clip', 240, 160, 'vid', PW, PH, 4, 30, 120), { startFrame: 2, pieces: 24, seed: 5, force: 300, spin: 120, gravity: 300, fadeFrames: 0 });
    const frame = resolve([v], 10);
    await renderExact(r, frame);
    out.share.video = { pieces: frame.layers.length, keys: [...r.videoTex.textures.keys()], id: v.id };
    const sub = compOf([createCircleLayer('c', 200, 150, 70, [0.2, 0.6, 1, 1], 120)]);
    subComps.set(sub.id, sub);
    const pc = withShatter(createPrecompLayer('pc', sub.id, 120), { startFrame: 2, pieces: 30, seed: 6, force: 300, fadeFrames: 0 });
    pc.transform.position.defaultValue = [W / 2, H / 2];
    const pf = resolve([pc], 10);
    let nested = 0;
    const orig = r.renderFrameUnsafe;
    r.renderFrameUnsafe = function (f, t, o) { if (o && o.depth === 2) nested++; return orig.call(this, f, t, o); };
    const g = await renderExact(r, pf);
    delete r.renderFrameUnsafe;
    out.share.precomp = { pieces: pf.layers.length, nested, err: g.err, pool: [...r.precompTexPool.keys()].filter((k) => k.startsWith(pc.id)) };
    return true;
  },

  async purity() {
    const l = withShatter(pane(), { startFrame: 5, pieces: 30, seed: 8, force: 500, spin: 400, gravity: 900, fadeFrames: 40 });
    const a = await renderExact(r, resolve([l], 17));
    await renderExact(r, resolve([l], 40)); await renderExact(r, resolve([l], 6)); await renderExact(r, resolve([l], 25));
    const b = await renderExact(r, resolve([l], 17));
    out.purity = { ...diffStats(a.px, b.px), err: a.err || b.err };
    // motion blur on the flying shards
    const mb = { ...structuredClone(l), motionBlur: true };
    const sharp = await renderExact(r, resolve([l], 12, { shutterAngle: 180 }));
    const blurred = await renderExact(r, resolve([mb], 12, { shutterAngle: 180 }));
    const restSharp = await renderExact(r, resolve([l], 5, { shutterAngle: 180 }));
    const restBlur = await renderExact(r, resolve([mb], 5, { shutterAngle: 180 }));
    const fm = resolve([mb], 12, { shutterAngle: 180 });
    out.blur = { flying: diffStats(sharp.px, blurred.px), rest: diffStats(restSharp.px, restBlur.px), withBlur: fm.layers.filter((x) => x.motionBlur).length, pieces: fm.layers.length, err: sharp.err || blurred.err };
    return true;
  },

  async identity() {
    if (!base) return { skipped: true };
    const path = () => {
      const m = createMask('rectangle', 250, 160, 200, 120);
      m.vertices = [[-0.5, -0.5], [0.4, -0.45], [0.5, 0.3], [0, 0.5], [-0.45, 0.2]].map((p, i) => ({ position: p, handleIn: i === 2 ? [-0.05, -0.1] : [0, 0], handleOut: i === 2 ? [0.05, 0.1] : [0, 0], vertexType: i === 2 ? 'smooth' : 'corner' }));
      m.feather.defaultValue = 3;
      return m;
    };
    const cases = {
      'image + parametric and path masks': () => { const l = pane(); l.masks = [createMask('ellipse', 240, 150, 180, 120), path()]; return [l]; },
      'half-transparent image, add over a backdrop': () => [createImageLayer('bd', W / 2, H / 2, 'bd', W, H, 'png', 0, 120), Object.assign(pane('half'), { blendMode: 'add' })],
      'video': () => [createVideoLayer('clip', 240, 160, 'vid', PW, PH, 4, 30, 120)],
      'precomp': () => { const sub = compOf([createCircleLayer('c', 200, 150, 70, [0.9, 0.5, 0.1, 1], 120)]); subComps.set(sub.id, sub); const p = createPrecompLayer('pc', sub.id, 120); p.transform.position.defaultValue = [W / 2, H / 2]; return [p]; },
      'glyph-stamped text, screen blend': () => { const t = createTextLayer('word', 240, 160, 'Glyphs', 120, [1, 0.6, 0.3, 1]); t.animOverrides.fontSize.defaultValue = 56; t.blendMode = 'screen'; t.animators = [{ enabled: true, splitMode: 'character', selector: { ...defaultRangeSelector() }, delta: { position: [0, 10], rotation: 15 } }]; return [createImageLayer('bd', W / 2, H / 2, 'bd', W, H, 'png', 0, 120), t]; },
    };
    for (const [name, make] of Object.entries(cases)) {
      const frame = resolve(make(), 8);
      const a = await renderExact(r, frame);
      const b = await renderExact(base, frame);
      out.identity[name] = { ...diffStats(a.px, b.px), err: a.err || b.err };
    }
    return true;
  },

  async compile() {
    const errs = [];
    for (const { m } of MODULES) {
      const info = await m.getCompilationInfo();
      for (const msg of info.messages) if (msg.type === 'error') errs.push(msg.message);
    }
    out.info.modules = MODULES.length;
    out.info.compileErrors = errs;
    return true;
  },
};
`;

const UI_ENTRY = String.raw`
import React from 'react';
import { createRoot } from 'react-dom/client';
import { ShatterSection } from '@/ui/panels/ShatterSection';
import { useEditorStore } from '@/store/editor';
import { useHistoryStore } from '@/store/history';
import { useTimelineStore } from '@/store/timeline';
import { runAgentAction } from '@/agent/runtime';
import { createImageLayer, createRectangleLayer, createTextLayer } from '@/core/factory';
document.body.style.margin = '0';
let ids = {};
const layer = (id) => useEditorStore.getState().composition.layers.find((l) => l.id === id);
const click = (pred) => { const b = Array.from(document.querySelectorAll('button')).find(pred); if (!b) return false; b.click(); return true; };
window.__ui = {
  setup() {
    const st = useEditorStore.getState();
    const img = createImageLayer('pane', 300, 200, 'pane', 240, 160, 'png', 0, 120);
    img.transform.rotation.defaultValue = 30;
    img.transform.scale.defaultValue = [2, 1];
    const shape = createRectangleLayer('box', 100, 100, 50, 50, [1, 0, 0, 1], 120);
    const text = createTextLayer('word', 300, 300, 'Break', 120);
    useEditorStore.setState({ composition: { ...st.composition, settings: { ...st.composition.settings, width: 640, height: 480 }, layers: [img, shape, text] } });
    useTimelineStore.setState({ currentFrame: 12 });
    ids = { img: img.id, shape: shape.id, text: text.id };
    const host = document.createElement('div');
    host.style.cssText = 'width:360px;';
    document.body.appendChild(host);
    createRoot(host).render(React.createElement(ShatterSection, { layerId: img.id }));
    return { ok: true };
  },
  shatterButton() { return click((b) => b.textContent.includes('Shatter at the playhead')); },
  cardsButton() { return click((b) => b.textContent.trim() === 'Cards'); },
  removeButton() { return click((b) => b.getAttribute('title') === 'Remove shatter'); },
  shatter(id = ids.img) { return layer(id)?.shatter ?? null; },
  history() { return useHistoryStore.getState().undoStack.map((c) => c.label); },
  undo() { useHistoryStore.getState().undo(); return true; },
  texts() { return document.body.textContent; },
  async agent(actionId, args) { const res = await runAgentAction(actionId, args); return res.ok ? { ok: true, result: res.result } : { ok: false, error: res.error }; },
  ids() { return ids; },
};
`;

if (!findChrome()) {
  console.error('✖ gpu:shatter needs Chrome/Chromium/Edge with WebGPU (set CHROME_PATH).');
  process.exit(2);
}
let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log(`  ✓ ${name}`); };
const dir = makeTempDir('gpu-shatter-');

try {
  if (!process.env.GPU_SHATTER_NO_RENDERER) {
    console.log('gpu:shatter - part A (renderer)');
    let baselinePath = null;
    if (!process.env.GPU_SHATTER_NO_BASELINE) try {
      const git = (p) => execSync(`git show ${BASELINE_COMMIT}:${p}`, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      const ren = git('src/engine/renderer.ts')
        .replace(/from '\.\.\/core\/maskCoverage'/g, `from './maskCoverage-baseline'`)
        .replace(/from '\.\.\//g, `from '${ROOT_F}/src/`)
        .replace(/from '\.\/(?!maskCoverage-baseline)/g, `from '${ROOT_F}/src/engine/`);
      const mc = git('src/core/maskCoverage.ts').replace(/from '\.\//g, `from '${ROOT_F}/src/core/`);
      baselinePath = `${fwd(dir)}/renderer-baseline.ts`;
      writeFileSync(baselinePath, ren);
      writeFileSync(`${fwd(dir)}/maskCoverage-baseline.ts`, mc);
    } catch (e) {
      console.warn(`  (baseline ${BASELINE_COMMIT} unavailable - skipping the byte-identity checks: ${e.message.split('\n')[0]})`);
    }
    await bundleEntry(PAGE(baselinePath), dir);
    const { value, logs } = await withHeadlessPage({ dir, timeoutMs: 900000 }, async (page) => {
      await page.evaluate(`import('/bundle.js').then(() => true)`);
      const times = [];
      for (const name of ['setup', 'assembled', 'twins', 'share', 'purity', 'identity', 'compile']) {
        const st = await page.evaluate(`window.__sh(${JSON.stringify(name)})`);
        times.push(`${name} ${st.ms}`);
        if (process.env.GPU_SHATTER_PROGRESS) console.log(`  .. ${name} ${st.ms} ms`);
        if (st.res && st.res.thrown) throw new Error(`stage ${name} threw: ${st.res.thrown}`);
        if (name === 'setup' && (!st.res || !st.res.ok)) return { value: st.res, logs: page.logs };
      }
      console.log(`  (stage times ms: ${times.join(', ')})`);
      return { value: await page.evaluate('window.__shOut()'), logs: page.logs };
    });
    if (!value || value.noAdapter) throw new Error('no WebGPU adapter in headless Chrome');
    if (value.initFailed) throw new Error('offscreen renderer init failed');
    if (process.env.GPU_SHATTER_DUMP) console.log(JSON.stringify(value, null, 1));

    check(`every shader module compiles (${value.info.modules} modules)`, () => assert.deepEqual(value.info.compileErrors, []));
    const I = value.impactFrame;
    check(`the impact frame draws the layer itself (${I.pieces} pieces): byte-identical to the layer without the modifier`, () => {
      assert.equal(I.err, null);
      assert.equal(I.pieces, 0);
      assert.equal(I.n, 0);
    });
    for (const [name, a] of Object.entries(value.assembled)) {
      // A piece pair can only disagree on a pixel centre that sits ON their shared edge (both half covered): a
      // handful of "tie" pixels. A flattened blend group may also round by 1-2 levels (8-bit group texture).
      check(`assembled pieces == the layer: ${name} (${a.pieces} pieces over ${a.covered} px: ${a.n2} px off by more than 2/255 (seam ties), ${a.n} by any amount, mean ${a.mean}${a.nested ? `; precomp rendered ${a.nested}x` : ''}${a.videoKeys.length ? `; video textures [${a.videoKeys.length}]` : ''})`, () => {
        assert.equal(a.err, null);
        assert.ok(a.pieces >= 16, `pieces ${a.pieces}`);
        assert.ok(a.covered > 1500, 'the layer covers pixels');
        assert.ok(a.n2 <= Math.max(6, Math.ceil(a.covered * 0.0005)), `${a.n2} pixels differ by > 2 (worst at ${JSON.stringify(a.at)}, ${a.max}/255)`);
        assert.ok(a.mean <= 0.05, `mean ${a.mean}`);
        if (name.startsWith('precomp')) assert.equal(a.nested, 1, 'the precomp renders once for all its pieces');
        if (name.startsWith('video')) assert.equal(a.videoKeys.length, 1, 'one video texture for all pieces');
      });
    }
    for (const [name, t] of Object.entries(value.twin)) {
      check(`exploded frame == the CPU prediction: ${name} (${t.stamps} stamps; max ${t.max}/255, 99.9th pct ${t.p999}, mean ${t.mean} over ${t.n} px; ${t.gaps} gap px show the background)`, () => {
        assert.equal(t.err, null);
        assert.ok(t.p999 <= 2.5, `p99.9 ${t.p999}`);
        assert.ok(t.over3 <= Math.ceil(t.n * 0.0005), `${t.over3} px over 3/255 (worst ${t.max} at ${JSON.stringify(t.at)})`);
        assert.ok(t.mean <= 0.25);
        assert.ok(t.gaps > 300, 'the exploded frame shows gaps');
        assert.equal(t.gapBad, 0, 'gaps are exactly the background');
      });
    }
    const S = value.share;
    check(`pieces share the source draw: ${S.video.pieces} video pieces -> one texture ([${S.video.keys.join(', ')}]); ${S.precomp.pieces} precomp pieces -> the nested comp rendered ${S.precomp.nested}x into one pooled texture`, () => {
      assert.deepEqual(S.video.keys, [S.video.id]);
      assert.ok(S.video.pieces >= 16);
      assert.equal(S.precomp.err, null);
      assert.equal(S.precomp.nested, 1);
      assert.deepEqual(S.precomp.pool, [S.precomp.pool[0]]);
    });
    check(`frame-pure: an exploded frame renders byte-identical after scrubbing elsewhere (${value.purity.n} px differ)`, () => {
      assert.equal(value.purity.err, null);
      assert.equal(value.purity.n, 0);
    });
    const B = value.blur;
    check(`motion blur streaks the flying shards (${B.withBlur} of ${B.pieces} pieces carry a blur; ${B.flying.n} px change, mean ${B.flying.mean}) and leaves the resting layer sharp (${B.rest.n} px)`, () => {
      assert.equal(B.err, null);
      assert.ok(B.withBlur > 0);
      assert.ok(B.flying.n > 500);
      assert.equal(B.rest.n, 0);
    });
    const ids = Object.entries(value.identity);
    if (ids.length === 0) console.log('  - byte-identity vs the pre-batch renderer skipped (baseline unavailable)');
    for (const [name, d] of ids) {
      check(`no shatter = the pre-batch renderer (${BASELINE_COMMIT}), byte-identical: ${name}`, () => {
        assert.equal(d.err, null);
        assert.equal(d.n, 0, `max ${d.max} at ${JSON.stringify(d.at)}`);
      });
    }
    const gpuErrors = logs.filter((l) => /WGSL|validation|GPUValidationError|Invalid ShaderModule/i.test(l));
    check('no WebGPU validation / WGSL errors logged by the page', () => assert.deepEqual(gpuErrors, []));

    // ── 7. UI + store + agent ──
    const uiDir = join(dir, 'ui');
    mkdirSync(uiDir);
    await bundleEntry(UI_ENTRY, uiDir);
    const ui = await withHeadlessPage({ dir: uiDir, timeoutMs: 300000 }, async (page) => {
      const ev = (expr) => page.evaluate(expr);
      const settle = () => ev('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r(true))))');
      const o = {};
      o.setup = await ev(`(async () => { await import('/bundle.js'); return window.__ui.setup(); })()`);
      await settle();
      o.clicked = await ev('window.__ui.shatterButton()');
      await settle();
      o.afterAdd = { sh: await ev('window.__ui.shatter()'), history: await ev('window.__ui.history()') };
      o.cards = await ev('window.__ui.cardsButton()');
      await settle();
      o.afterCards = { mode: (await ev('window.__ui.shatter()'))?.mode, text: (await ev('window.__ui.texts()')).includes('Columns') };
      o.removed = await ev('window.__ui.removeButton()');
      await settle();
      o.afterRemove = { sh: await ev('window.__ui.shatter()'), history: await ev('window.__ui.history()') };
      await ev('window.__ui.undo()');
      await settle();
      o.afterUndo = await ev('window.__ui.shatter()');
      const id = (await ev('window.__ui.ids()'));
      o.agentShape = await ev(`window.__ui.agent('agent.shatterLayer', { layerId: ${JSON.stringify(id.shape)}, options: { startFrame: 3 } })`);
      o.agentUnknown = await ev(`window.__ui.agent('agent.shatterLayer', { layerId: ${JSON.stringify(id.text)}, options: { startFrame: 3, blast: 2 } })`);
      o.agentNoStart = await ev(`window.__ui.agent('agent.shatterLayer', { layerId: ${JSON.stringify(id.text)}, options: { pieces: 10 } })`);
      // impactComp at the layer's centre + 60 px along its rotated x axis (scale 2): u = 0.5 + 30 / 240
      const cx = 300 + 60 * Math.cos(Math.PI / 6), cy = 200 + 60 * Math.sin(Math.PI / 6);
      o.agentComp = await ev(`window.__ui.agent('agent.shatterLayer', { layerId: ${JSON.stringify(id.img)}, options: { startFrame: 20, mode: 'shatter', impactComp: [${cx}, ${cy}], pieces: 99 } })`);
      o.historyEnd = await ev('window.__ui.history()');
      o.agentNull = await ev(`window.__ui.agent('agent.shatterLayer', { layerId: ${JSON.stringify(id.img)}, options: null })`);
      o.finalSh = await ev('window.__ui.shatter()');
      o.logs = page.logs.filter((l) => /^(error|exception)/.test(l));
      return o;
    });
    check(`UI: "Shatter at the playhead" adds the modifier at frame 12 in one undo step ("${ui.afterAdd.history.at(-1)}"); Cards switches the mode + fields; the trash removes it; undo restores it`, () => {
      assert.equal(ui.setup.ok, true);
      assert.equal(ui.clicked, true);
      assert.equal(ui.afterAdd.sh.startFrame, 12);
      assert.equal(ui.afterAdd.sh.mode, 'shatter');
      assert.deepEqual(ui.afterAdd.history, ['Shatter']);
      assert.equal(ui.afterCards.mode, 'cards');
      assert.equal(ui.afterCards.text, true);
      assert.equal(ui.afterRemove.sh, null);
      assert.equal(ui.afterRemove.history.at(-1), 'Remove Shatter');
      assert.equal(ui.afterUndo?.mode, 'cards');
    });
    check(`agent.shatterLayer: clear errors (shape: "${String(ui.agentShape.error).slice(0, 60)}..."; unknown option; missing startFrame)`, () => {
      assert.equal(ui.agentShape.ok, false);
      assert.match(ui.agentShape.error, /image, video, precomp and text/);
      assert.match(ui.agentUnknown.error, /unknown option\(s\) blast/);
      assert.match(ui.agentNoStart.error, /startFrame" is required/);
    });
    check(`agent.shatterLayer: impactComp lands on the layer box (u ${ui.agentComp.result?.impact?.u?.toFixed(4)}, v ${ui.agentComp.result?.impact?.v?.toFixed(4)}), pieces clamped to 64 with a warning, one undo step; null removes it`, () => {
      assert.equal(ui.agentComp.ok, true);
      const res = ui.agentComp.result;
      assert.ok(Math.abs(res.impact.u - (0.5 + 30 / 240)) < 1e-6 && Math.abs(res.impact.v - 0.5) < 1e-6);
      assert.equal(res.pieces, 64);
      assert.match(res.warnings.join(' '), /clamped to 64/);
      assert.deepEqual(res.box, { width: 240, height: 160 });
      assert.equal(ui.historyEnd.at(-1), 'Shatter');
      assert.equal(ui.agentNull.ok, true);
      assert.equal(ui.finalSh, null);
    });
    check('UI: no React / runtime errors logged', () => assert.deepEqual(ui.logs, []));
  }

  // ── Part B: the real app through the MCP ──
  if (!process.env.GPU_SHATTER_NO_MCP) {
    console.log('gpu:shatter - part B (MCP)');
    const { connectFlashFx } = await import('../mcp/examples/lib/mcp-client.mjs');
    const { decodePng } = await import('./lib/mcp-pixels.mjs');
    const OUT = process.env.FLASHFX_GPU_OUT ?? join(tmpdir(), 'flashfx-gpu-shatter');
    mkdirSync(OUT, { recursive: true });
    const PIC = join(OUT, 'synthetic-picture.png');
    const CLIP = join(OUT, 'synthetic-clip.mp4');
    if (!existsSync(PIC)) execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=400x300:rate=1', '-frames:v', '1', PIC]);
    if (!existsSync(CLIP)) execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'testsrc2=size=320x240:rate=30', '-t', '2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '15', '-crf', '12', CLIP]);
    const mcp = await connectFlashFx({ server: process.env.FLASHFX_SERVER ?? 'dev' });
    const render = async (name, frame, width = 640) => {
      const path = join(OUT, `${name}.png`);
      await mcp.call('render_frame', { frame, width, path, inline: false }, { timeoutMs: 300000 });
      return { path, img: decodePng(readFileSync(path)) };
    };
    const run = async (actionId, args) => {
      const res = await mcp.action(actionId, args, {});
      assert.equal(res.ok, true, `${actionId}: ${JSON.stringify(res).slice(0, 800)}`);
      return res;
    };
    const mad = (a, b) => { let s = 0; for (let i = 0; i < a.length; i += 4) s += Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]); return s / (a.length / 4 * 3); };
    const exportFrame = (mp4, n) => execFileSync('ffmpeg', ['-loglevel', 'error', '-i', mp4, '-vf', `select=eq(n\\,${n}),scale=640:360:in_color_matrix=bt709:in_range=tv`, '-vframes', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { maxBuffer: 64 << 20 });
    try {
      await mcp.call('create_project', { name: 'B101 shatter', format: 'long', frameRate: 30, durationFrames: 60, uiMode: 'pro' }, { timeoutMs: 400000 });
      const imp = await mcp.call('import_media', { path: PIC }, { timeoutMs: 600000 });
      const picId = imp.activeLayerId;
      const before20 = await render('before-f20', 20);
      const before32 = await render('before-f32', 32);
      const st = await run('agent.shatterLayer', { layerId: picId, options: { startFrame: 20, impactComp: [1100, 500], pieces: 30, seed: 4, force: 1200, spin: 300, gravity: 1500, fadeFrames: 0 } });
      const at20 = await render('shatter-f20', 20);
      const at32 = await render('shatter-f32', 32);
      check(`agent.shatterLayer through the MCP: ${st.result.pieces} pieces, impact (${st.result.impact.u.toFixed(3)}, ${st.result.impact.v.toFixed(3)}) in the box; render_frame at the impact frame == before (byte-identical ${readFileSync(at20.path).equals(readFileSync(before20.path))}); frame 32 differs (mean ${mad(at32.img.px, before32.img.px).toFixed(1)}/255)`, () => {
        assert.equal(st.result.pieces, 30);
        assert.ok(st.result.impact.u > 0 && st.result.impact.u < 1);
        assert.ok(readFileSync(at20.path).equals(readFileSync(before20.path)));
        assert.ok(mad(at32.img.px, before32.img.px) > 3);
      });
      await run('history.undo', {});
      const undone32 = await render('undone-f32', 32);
      check(`one undo step removes the shatter (frame 32 == the plain layer again: ${readFileSync(undone32.path).equals(readFileSync(before32.path))})`, () => {
        assert.ok(readFileSync(undone32.path).equals(readFileSync(before32.path)));
      });
      await run('history.redo', {});
      const FFX = join(OUT, 'shatter.ffx');
      await mcp.call('export_project', { path: FFX }, { timeoutMs: 600000 });
      await mcp.call('import_project', { path: FFX }, { timeoutMs: 600000 });
      const reloaded = await render('reloaded-f32', 32);
      check(`export_project -> import_project keeps the shatter: frame 32 renders byte-identical (${readFileSync(reloaded.path).equals(readFileSync(at32.path))})`, () => {
        assert.ok(readFileSync(reloaded.path).equals(readFileSync(at32.path)));
      });
      const MP4 = join(OUT, 'shatter.mp4');
      await mcp.call('export_mp4', { path: MP4, width: 640, height: 360, includeAudio: false }, { timeoutMs: 1800000 });
      const ex32 = exportFrame(MP4, 32);
      const madEx = mad(ex32, at32.img.px);
      check(`export_mp4 renders the shards like render_frame (frame 32 mean abs diff ${madEx.toFixed(2)}/255)`, () => assert.ok(madEx < 6));

      // a shattered VIDEO clip: the pieces keep playing their own frames, in render_frame and the export
      const st0 = await mcp.call('get_state');
      for (const l of st0.layers) await run('editor.removeLayer', { id: l.id });
      const vimp = await mcp.call('import_media', { path: CLIP }, { timeoutMs: 600000 });
      const clipId = vimp.activeLayerId;
      await run('agent.setClipTiming', { layerId: clipId, timing: { startFrame: 0, sourceStart: 0, durationFrames: 60, speed: 1 } });
      const plainV = await render('clip-f40', 40);
      await run('agent.shatterLayer', { layerId: clipId, options: { startFrame: 10, pieces: 24, force: 0, spin: 0, gravity: 0, fadeFrames: 0 } });
      const restV = await render('clip-rest-f40', 40);
      await run('agent.shatterLayer', { layerId: clipId, options: { force: 700, spin: 200, gravity: 900 } });
      const flyV = await render('clip-fly-f40', 40);
      const MP4V = join(OUT, 'shatter-video.mp4');
      await mcp.call('export_mp4', { path: MP4V, width: 640, height: 360, includeAudio: false }, { timeoutMs: 1800000 });
      const exV = exportFrame(MP4V, 40);
      const restMad = mad(restV.img.px, plainV.img.px), flyMad = mad(flyV.img.px, plainV.img.px), exMad = mad(exV, flyV.img.px);
      check(`a shattered video clip: pieces at rest == the clip at frame 40 (mean ${restMad.toFixed(3)}/255); flying pieces differ (${flyMad.toFixed(1)}); the export matches render_frame (${exMad.toFixed(2)}/255)`, () => {
        assert.ok(restMad < 0.05);
        assert.ok(flyMad > 3);
        assert.ok(exMad < 6);
      });
    } finally {
      await mcp.close?.();
    }
  }
  console.log(`\n✓ all ${passed} GPU checks passed`);
} catch (err) {
  console.error('\n✖ gpu:shatter failed:', err && err.stack ? err.stack : err);
  process.exitCode = 1;
}
