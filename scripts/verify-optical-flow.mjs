// Acceptance harness for optical-flow retiming: the B6a helpers (core/opticalFlow.ts) and the B98 flow bake
// (core/flow/denseFlow.ts, frameInterp.ts, flowBake.ts) plus its resolver mapping. Bundles the real TS with
// esbuild (the real core/interpolation.ts resolveFrame and validation.ts included) and asserts with node:assert:
//  - the dense flow: median / cubic / resize primitives; synthetic translations (sub-pixel to 9 px), a 3-degree
//    rotation and a noisy translation recover the true field with a mean end-point error well under 0.5 px;
//  - interpolation: the synthesized mid-frame of a translation / rotation is >= 40 dB PSNR against the analytic
//    ground truth and far above a cross-dissolve; t = 0 / 1 return the source frames exactly; deterministic;
//  - occlusion: a textured square moving over a textured background: the forward-backward check flags the strip
//    it covers (in A) and uncovers (in B) and nothing far away; with true flows the occlusion-aware blend beats
//    the plain blend; with estimated flows the occlusion band still beats a cross-dissolve;
//  - the bake plan, bake-frame mapping, auto factor, sanitizer and the BT.709 I420 packing;
//  - through resolveFrame: inside the bake range the clip draws the bake asset at the right frame (constant slow
//    speed, Time Remap, Frame Mix between bake frames incl. its :fb overlay), the source path outside it is
//    byte-identical to a clip without a bake, videoLayerSourceFrame ignores the bake, validation keeps a valid
//    bake and drops a malformed one.
//   node scripts/verify-optical-flow.mjs   (or: npm run verify:optical-flow)

import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'flow-verify-'));
let passed = 0;
function check(name, fn) { fn(); passed++; console.log(`  ok ${name}`); }
const near = (a, b, eps = 1e-9) => Math.abs(a - b) <= eps;

/** Deterministic pseudo-random (the house mulberry32), for test data only. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

try {
  const outfile = join(tmp, 'bundle.mjs');
  await build({
    stdin: {
      contents: `
        export { warpT, flowFieldKey, shouldWarp } from './src/core/opticalFlow.ts';
        export * from './src/core/flow/denseFlow.ts';
        export * from './src/core/flow/frameInterp.ts';
        export * from './src/core/flow/flowBake.ts';
        export { resolveFrame, videoLayerSourceFrame, videoLayerSourcePosition } from './src/core/interpolation';
        export { createComposition, createVideoLayer, createKeyframe } from './src/core/factory';
        export { validateComposition } from './src/project-system/services/validation';
        export { toMatteLayer } from './src/core/matte/silhouetteMatte';
      `,
      resolveDir: process.cwd(), loader: 'ts', sourcefile: 'entry.ts',
    },
    bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent',
  });
  if (typeof globalThis.Worker === 'undefined') {
    globalThis.Worker = class { postMessage() {} terminate() {} addEventListener() {} removeEventListener() {} set onmessage(_v) {} set onerror(_v) {} };
  }
  const F = await import(pathToFileURL(outfile).href);

  // ---- B6a helpers
  check('warpT clamps to [0,1]', () => {
    assert.ok(near(F.warpT(0.3), 0.3));
    assert.ok(near(F.warpT(-1), 0));
    assert.ok(near(F.warpT(2), 1));
  });
  check('flowFieldKey: stable, and distinct per pair / resolution / quality', () => {
    const a = F.flowFieldKey('vid1', 10, 11, 1920, 1080, 1);
    assert.equal(a, F.flowFieldKey('vid1', 10, 11, 1920, 1080, 1));
    assert.notEqual(a, F.flowFieldKey('vid1', 11, 10, 1920, 1080, 1));
    assert.notEqual(a, F.flowFieldKey('vid1', 10, 11, 960, 540, 1));
    assert.notEqual(a, F.flowFieldKey('vid1', 10, 11, 1920, 1080, 2));
    assert.notEqual(a, F.flowFieldKey('vid2', 10, 11, 1920, 1080, 1));
  });
  check('shouldWarp: only flow mode, between two distinct frames, with real mix', () => {
    assert.equal(F.shouldWarp('flow', 10, 11, 0.5), true);
    assert.equal(F.shouldWarp('mix', 10, 11, 0.5), false);
    assert.equal(F.shouldWarp('flow', 10, 10, 0.5), false);
    assert.equal(F.shouldWarp('flow', 10, undefined, 0.5), false);
    assert.equal(F.shouldWarp('flow', 10, 11, 0), false);
    assert.equal(F.shouldWarp(undefined, 10, 11, 0.5), false);
  });

  // ---- synthetic footage: band-limited textures (exact at any sub-pixel offset)
  const texL = (x, y) => 0.5 + 0.18 * Math.sin(x / 5.3 + 0.9 * Math.sin(y / 13)) + 0.14 * Math.cos(y / 4.1 - x / 17) + 0.1 * Math.sin((x + 1.7 * y) / 3.1);
  const texC = (x, y, c) => 128 + 45 * Math.sin(x / 5.3 + 0.9 * Math.sin(y / 13) + c) + 35 * Math.cos(y / 4.1 - x / 17 + 2 * c) + 25 * Math.sin((x + 1.7 * y) / 3.1 + c * 3);
  const texF = (x, y, c) => 175 + 40 * Math.sin(x / 7.3 + y / 11.1 + c) + 35 * Math.cos(x / 4.7 - y / 9.9 + 1 + c) + 30 * Math.sin(x / 12.9 + 2 * c) * Math.cos(y / 5.3);
  const W = 240, H = 160;
  const plane = (fn) => { const a = new Float32Array(W * H); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) a[y * W + x] = fn(x, y); return a; };
  const frame = (fn) => { const a = new Uint8ClampedArray(W * H * 4); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const o = (y * W + x) * 4; for (let c = 0; c < 3; c++) a[o + c] = fn(x, y, c); a[o + 3] = 255; } return a; };
  const inner = (m) => (x, y) => x >= m && y >= m && x < W - m && y < H - m;

  check('primitives: 3x3 median == brute-force median; Catmull-Rom exact on pixels and on a linear ramp; area resize averages', () => {
    const rnd = mulberry32(7);
    const w = 13, h = 9;
    const src = new Float32Array(w * h).map(() => rnd());
    const med = F.medianFilter3(src, w, h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const win = [];
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) win.push(src[Math.min(h - 1, Math.max(0, y + dy)) * w + Math.min(w - 1, Math.max(0, x + dx))]);
      win.sort((a, b) => a - b);
      assert.equal(med[y * w + x], Math.fround(win[4]));
    }
    for (let i = 0; i < 20; i++) { const x = Math.floor(rnd() * w), y = Math.floor(rnd() * h); assert.ok(near(F.sampleCubic(src, w, h, x, y), src[y * w + x], 1e-6)); }
    const ramp = new Float32Array(w * h).map((_, i) => 0.1 * (i % w) + 0.03 * Math.floor(i / w));
    for (let i = 0; i < 20; i++) { const x = 1 + rnd() * (w - 3), y = 1 + rnd() * (h - 3); assert.ok(near(F.sampleCubic(ramp, w, h, x, y), 0.1 * x + 0.03 * y, 1e-5)); }
    const r = F.resizePlane(new Float32Array([0, 2, 4, 6, 1, 3, 5, 7]), 4, 2, 2, 1);
    assert.deepEqual(Array.from(r), [1.5, 5.5]);
  });

  const translations = [[0.4, -0.3], [1.5, 0.5], [3.4, -1.7], [9, 4]];
  check(`dense flow recovers synthetic translations (${translations.map((d) => d.join(',')).join(' / ')} px): mean end-point error < 0.1 px (spec 0.5), forward and backward`, () => {
    for (const [dx, dy] of translations) {
      const A = plane(texL), B = plane((x, y) => texL(x - dx, y - dy));
      const { fwd, bwd } = F.estimateFlowPair(A, B, W, H);
      const ef = F.endPointError(fwd, () => [dx, dy], inner(16));
      const eb = F.endPointError(bwd, () => [-dx, -dy], inner(16));
      assert.ok(ef.mean < 0.1 && eb.mean < 0.1, `(${dx}, ${dy}): EPE fwd ${ef.mean.toFixed(3)} bwd ${eb.mean.toFixed(3)}`);
    }
  });

  const rotFrame = (deg) => { const a = (deg * Math.PI) / 180, cx = W / 2, cy = H / 2; return (x, y, c) => { const dx = x - cx, dy = y - cy; return texC(cx + Math.cos(a) * dx + Math.sin(a) * dy, cy - Math.sin(a) * dx + Math.cos(a) * dy, c); }; };
  const rotTruth = (deg) => { const a = (deg * Math.PI) / 180, cx = W / 2, cy = H / 2; return (x, y) => { const dx = x - cx, dy = y - cy; return [cx + Math.cos(a) * dx - Math.sin(a) * dy - x, cy + Math.sin(a) * dx + Math.cos(a) * dy - y]; }; };
  check('dense flow recovers a 3-degree rotation about the centre (up to ~7 px at the corners): mean EPE < 0.5 px', () => {
    const lum = (rgba) => F.rgbaToLuma(rgba, W, H);
    const A = lum(frame(rotFrame(0))), B = lum(frame(rotFrame(3)));
    const e = F.endPointError(F.estimateFlow(A, B, W, H), rotTruth(3), inner(16));
    assert.ok(e.mean < 0.5, `rotation EPE ${e.mean.toFixed(3)}`);
    assert.ok(e.mean < 0.15, `rotation EPE ${e.mean.toFixed(3)} (measured ~0.03)`);
  });
  check('robust to sensor noise: a 2.6 px translation with +/-3 levels of seeded noise keeps the mean EPE < 0.5 px', () => {
    const rnd = mulberry32(42);
    const noisy = (fn) => plane((x, y) => fn(x, y) + (rnd() - 0.5) * (6 / 255));
    const A = noisy(texL), B = noisy((x, y) => texL(x - 2.6, y + 1.1));
    const e = F.endPointError(F.estimateFlow(A, B, W, H), () => [2.6, -1.1], inner(16));
    assert.ok(e.mean < 0.5, `noisy EPE ${e.mean.toFixed(3)}`);
  });

  /** Interpolate the mid frame of a synthetic pair; returns flow / mix PSNR vs the analytic truth. */
  function midFrame(mk, region, t = 0.5, occlusion = true) {
    const A = frame(mk(0)), B = frame(mk(1)), T = frame(mk(t));
    const pair = F.prepareFlowPair(F.rgbaToLuma(A, W, H), F.rgbaToLuma(B, W, H), W, H);
    const S = F.synthesizeFrame(A, B, W, H, F.intermediateField(pair, t, { occlusion }), t);
    return { flow: F.psnrRGB(S, T, W, H, region), mix: F.psnrRGB(F.mixFrame(A, B, t), T, W, H, region), pair, A, B, S };
  }
  check('interpolated mid-frames vs ground truth: translation 9,4 px and the 3-degree rotation >= 40 dB PSNR and >= 8 dB above Frame Mix; t = 0.25 too', () => {
    const tr = midFrame((t) => (x, y, c) => texC(x - 9 * t, y - 4 * t, c), inner(12));
    const rot = midFrame((t) => rotFrame(3 * t), inner(12));
    const q = midFrame((t) => (x, y, c) => texC(x - 9 * t, y - 4 * t, c), inner(12), 0.25);
    for (const [n, r] of [['translation', tr], ['rotation', rot], ['translation t=0.25', q]]) {
      assert.ok(r.flow >= 40, `${n}: flow ${r.flow.toFixed(2)} dB`);
      assert.ok(r.flow >= r.mix + 8, `${n}: flow ${r.flow.toFixed(2)} dB vs mix ${r.mix.toFixed(2)} dB`);
    }
    console.log(`     translation ${tr.flow.toFixed(1)} dB (mix ${tr.mix.toFixed(1)}), rotation ${rot.flow.toFixed(1)} dB (mix ${rot.mix.toFixed(1)}), t=0.25 ${q.flow.toFixed(1)} dB (mix ${q.mix.toFixed(1)})`);
  });
  check('synthesis is exact at the ends (t = 0 is frame A, t = 1 is frame B) and deterministic', () => {
    const mk = (t) => (x, y, c) => texC(x - 5 * t, y + 2 * t, c);
    const A = frame(mk(0)), B = frame(mk(1));
    const la = F.rgbaToLuma(A, W, H), lb = F.rgbaToLuma(B, W, H);
    const pair = F.prepareFlowPair(la, lb, W, H);
    // Byte comparisons via Buffer.compare: a failing deepEqual on 150k-element typed arrays builds a huge diff.
    const same = (a, b) => a.length === b.length && Buffer.compare(Buffer.from(a.buffer, a.byteOffset, a.byteLength), Buffer.from(b.buffer, b.byteOffset, b.byteLength)) === 0;
    assert.ok(same(F.synthesizeFrame(A, B, W, H, F.intermediateField(pair, 0), 0), A), 't = 0 is frame A');
    assert.ok(same(F.synthesizeFrame(A, B, W, H, F.intermediateField(pair, 1), 1), B), 't = 1 is frame B');
    const s1 = F.synthesizeFrame(A, B, W, H, F.intermediateField(pair, 0.4), 0.4);
    const pair2 = F.prepareFlowPair(la, lb, W, H);
    assert.ok(same(F.synthesizeFrame(A, B, W, H, F.intermediateField(pair2, 0.4), 0.4), s1), 'deterministic');
  });
  check('flow on a smaller grid (the bake quality setting) still interpolates the full frame: 120x80 grid for a 240x160 frame >= 36 dB', () => {
    const mk = (t) => (x, y, c) => texC(x - 6 * t, y - 3 * t, c);
    const A = frame(mk(0)), B = frame(mk(1)), T = frame(mk(0.5));
    const fw = 120, fh = 80;
    const pair = F.prepareFlowPair(F.rgbaToLumaResized(A, W, H, fw, fh), F.rgbaToLumaResized(B, W, H, fw, fh), fw, fh);
    const S = F.synthesizeFrame(A, B, W, H, F.intermediateField(pair, 0.5), 0.5);
    const p = F.psnrRGB(S, T, W, H, inner(12));
    assert.ok(p >= 36, `half-res flow ${p.toFixed(2)} dB`);
  });

  // ---- occlusion: a 50 px textured square moving 10 px right over a static textured background
  const SQ = { x0: 80, y0: 50, s: 50, d: 10 };
  const occScene = (t) => (x, y, c) => (x >= SQ.x0 + SQ.d * t && x < SQ.x0 + SQ.d * t + SQ.s && y >= SQ.y0 && y < SQ.y0 + SQ.s) ? texF(x - SQ.d * t, y, c) : texC(x, y, c);
  const band = (x, y) => x >= 70 && x < 150 && y >= 40 && y < 110;
  check('occlusion: the forward-backward check flags the strip the square covers (in A) and uncovers (in B), and nothing far from it', () => {
    const A = frame(occScene(0)), B = frame(occScene(1));
    const pair = F.prepareFlowPair(F.rgbaToLuma(A, W, H), F.rgbaToLuma(B, W, H), W, H);
    let lead = 0, ln = 0, trail = 0, tn = 0, far = 0, fn = 0;
    for (let y = 56; y < 94; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (x >= 131 && x < 139) { lead += pair.occA[i]; ln++; }
      if (x >= 81 && x < 89) { trail += pair.occB[i]; tn++; }
      if (x < 60 || x > 170) { far += pair.occA[i] + pair.occB[i]; fn += 2; }
    }
    assert.ok(lead / ln > 0.6, `covered strip flagged ${(lead / ln).toFixed(3)}`);
    assert.ok(trail / tn > 0.6, `uncovered strip flagged ${(trail / tn).toFixed(3)}`);
    assert.ok(far / fn < 0.01, `far pixels flagged ${(far / fn).toFixed(4)}`);
  });
  check('occlusion-aware blend: with the true flows it beats the plain blend by >= 5 dB in the occlusion band; with estimated flows the band beats Frame Mix by >= 3 dB', () => {
    const A = frame(occScene(0)), B = frame(occScene(1)), T = frame(occScene(0.5));
    const field = (inside, s) => { const u = new Float32Array(W * H), v = new Float32Array(W * H); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) if (inside(x, y)) u[y * W + x] = s; return { w: W, h: H, u, v }; };
    const inA = (x, y) => x >= SQ.x0 && x < SQ.x0 + SQ.s && y >= SQ.y0 && y < SQ.y0 + SQ.s;
    const inB = (x, y) => x >= SQ.x0 + SQ.d && x < SQ.x0 + SQ.d + SQ.s && y >= SQ.y0 && y < SQ.y0 + SQ.s;
    const truePair = F.flowPairFromFields(F.rgbaToLuma(A, W, H), F.rgbaToLuma(B, W, H), field(inA, SQ.d), field(inB, -SQ.d));
    const aware = F.psnrRGB(F.synthesizeFrame(A, B, W, H, F.intermediateField(truePair, 0.5), 0.5), T, W, H, band);
    const plain = F.psnrRGB(F.synthesizeFrame(A, B, W, H, F.intermediateField(truePair, 0.5, { occlusion: false }), 0.5), T, W, H, band);
    assert.ok(aware >= plain + 5, `true flows: aware ${aware.toFixed(2)} dB vs plain ${plain.toFixed(2)} dB`);
    const est = midFrame(occScene, band);
    assert.ok(est.flow >= est.mix + 3, `estimated: ${est.flow.toFixed(2)} dB vs mix ${est.mix.toFixed(2)} dB`);
    console.log(`     true flows aware ${aware.toFixed(1)} / plain ${plain.toFixed(1)} dB; estimated ${est.flow.toFixed(1)} dB vs Frame Mix ${est.mix.toFixed(1)} dB (band)`);
  });

  // ---- the bake plan and mapping
  check('planFlowBake: even output capped to 2048, flow grid per quality, frames = pairs x factor + 1, factor clamped, readable errors', () => {
    const p = F.planFlowBake({ frameCount: 468, fps: 30, width: 478, height: 850 }, { startFrame: 180, endFrame: 165 }, { factor: 5 });
    assert.deepEqual([p.startFrame, p.endFrame, p.pairs, p.factor, p.totalFrames, p.outWidth, p.outHeight, p.fps, p.quality], [165, 180, 15, 5, 76, 478, 850, 30, 'standard']);
    assert.deepEqual([p.flowWidth, p.flowHeight], [360, 640]);
    const big = F.planFlowBake({ frameCount: 100, fps: 60, width: 3841, height: 2161 }, { startFrame: 0, endFrame: 9 }, { factor: 40, quality: 'draft' });
    assert.equal(big.factor, 16);
    assert.equal(Math.max(big.outWidth, big.outHeight), 2048);
    assert.ok(big.outWidth % 2 === 0 && big.outHeight % 2 === 0);
    assert.equal(Math.max(big.flowWidth, big.flowHeight), 360);
    assert.equal(F.planFlowBake({ frameCount: 10, fps: 30, width: 200, height: 100 }, { startFrame: 0, endFrame: 9 }, { quality: 'high' }).flowWidth, 200, 'a grid never upsamples');
    assert.throws(() => F.planFlowBake({ frameCount: 10, fps: 30, width: 200, height: 100 }, { startFrame: 4, endFrame: 4 }), /at least 2 source frames/);
    assert.throws(() => F.planFlowBake({ frameCount: 9000, fps: 30, width: 200, height: 100 }, { startFrame: 0, endFrame: 700 }), /at most 600 source frames/);
    assert.throws(() => F.planFlowBake({ frameCount: 9000, fps: 30, width: 200, height: 100 }, { startFrame: 0, endFrame: 500 }, { factor: 16 }), /6000-frame limit/);
    assert.throws(() => F.planFlowBake({ frameCount: 1, fps: 30, width: 200, height: 100 }, { startFrame: 0, endFrame: 1 }), /fewer than 2/);
  });
  check('bakeFrameSource: bake frame k shows source frame startFrame + k / factor (exact source frames at multiples of the factor)', () => {
    const plan = { startFrame: 165, factor: 5, pairs: 15 };
    for (let k = 0; k <= 75; k++) {
      const { a, t } = F.bakeFrameSource(plan, k);
      assert.ok(near(a + t, 165 + k / 5, 1e-12), `k ${k}`);
      assert.ok(t >= 0 && t < 1);
      if (k % 5 === 0) assert.equal(t, 0);
    }
  });
  check('flowBakeFrames: source position -> bake frame (floor with float slack), null outside, Frame Mix splits between bake frames, end frame exact', () => {
    const bake = { startFrame: 10, endFrame: 20, factor: 5 };
    assert.equal(F.flowBakeFrames(bake, 9.99, false), null);
    assert.equal(F.flowBakeFrames(bake, 20.01, false), null);
    assert.deepEqual(F.flowBakeFrames(bake, 10, false), { frameA: 0 });
    assert.deepEqual(F.flowBakeFrames(bake, 20, false), { frameA: 50 });
    assert.deepEqual(F.flowBakeFrames(bake, 20, true), { frameA: 50 });
    assert.deepEqual(F.flowBakeFrames(bake, 10 + 0.6000000000000001 - 1e-15, false), { frameA: 3 }, '0.6 x 5 lands on bake frame 3');
    assert.deepEqual(F.flowBakeFrames(bake, 10.59999999999, false), { frameA: 3 }, 'float slack');
    assert.deepEqual(F.flowBakeFrames(bake, 10.5, false), { frameA: 2 });
    const m = F.flowBakeFrames(bake, 10.53, true);
    assert.equal(m.frameA, 2); assert.equal(m.frameB, 3); assert.ok(near(m.mix, 0.65, 1e-9));
    assert.deepEqual(F.flowBakeFrames(bake, 10.4, true), { frameA: 2 }, 'on a bake frame: no mix');
    assert.equal(F.flowBakeFrames({ startFrame: 5, endFrame: 5, factor: 4 }, 5, false), null, 'a degenerate bake never matches');
  });
  check('autoFlowFactor: from the slowest stretch (0.2 -> 5, 0.25 -> 4, 0.07 -> 15, 0.01 -> 16 cap), freezes ignored, real time -> 4', () => {
    assert.equal(F.autoFlowFactor([1, 0.2, 0.2, 1]), 5);
    assert.equal(F.autoFlowFactor([0.25]), 4);
    assert.equal(F.autoFlowFactor([0.07, 0.5]), 15);
    assert.equal(F.autoFlowFactor([0.01]), 16);
    assert.equal(F.autoFlowFactor([0.6]), 2);
    assert.equal(F.autoFlowFactor([0, 0, 1]), 4);
    assert.equal(F.autoFlowFactor([]), 4);
    assert.equal(F.autoFlowFactor([0.2 + 1e-12]), 5, 'float slack');
  });
  check('sanitizeFlowBake: keeps a valid reference (+ quality), rejects missing asset / bad range / bad factor', () => {
    assert.deepEqual(F.sanitizeFlowBake({ assetId: 'a', startFrame: 3, endFrame: 9, factor: 4, quality: 'high', junk: 1 }), { assetId: 'a', startFrame: 3, endFrame: 9, factor: 4, quality: 'high' });
    assert.deepEqual(F.sanitizeFlowBake({ assetId: 'a', startFrame: 3, endFrame: 9, factor: 4, quality: 'ultra' }), { assetId: 'a', startFrame: 3, endFrame: 9, factor: 4 });
    for (const bad of [null, 5, {}, { assetId: '', startFrame: 0, endFrame: 2, factor: 2 }, { assetId: 'a', startFrame: 4, endFrame: 4, factor: 2 }, { assetId: 'a', startFrame: -1, endFrame: 4, factor: 2 },
      { assetId: 'a', startFrame: 0, endFrame: 4, factor: 1 }, { assetId: 'a', startFrame: 0, endFrame: 4, factor: 17 }, { assetId: 'a', startFrame: 0.5, endFrame: 4, factor: 2 }]) {
      assert.equal(F.sanitizeFlowBake(bad), undefined, JSON.stringify(bad));
    }
  });
  check('rgbaToI420: limited-range BT.709 (black 16, white 235, neutral chroma 128) and it decodes back within 2 levels', () => {
    const w = 4, h = 2;
    const rgba = new Uint8ClampedArray(w * h * 4);
    // Left 2x2 block black, right 2x2 block white: neutral chroma in both.
    for (let i = 0; i < w * h; i++) { const v = (i % w) < 2 ? 0 : 255; rgba.set([v, v, v, 255], i * 4); }
    const yuv = F.rgbaToI420(rgba, w, h);
    assert.equal(yuv.length, w * h * 1.5);
    assert.equal(yuv[0], 16); assert.equal(yuv[2], 235); assert.equal(yuv[8], 128); assert.equal(yuv[9], 128); assert.equal(yuv[10], 128); assert.equal(yuv[11], 128);
    for (const [r, g, b] of [[200, 40, 30], [30, 160, 220], [128, 128, 128], [255, 0, 0]]) {
      const one = F.rgbaToI420(new Uint8ClampedArray([r, g, b, 255, r, g, b, 255, r, g, b, 255, r, g, b, 255]), 2, 2);
      const back = F.bt709ToRgb(one[0], one[4], one[5]);
      assert.ok(Math.abs(back[0] - r) <= 2 && Math.abs(back[1] - g) <= 2 && Math.abs(back[2] - b) <= 2, `${[r, g, b]} -> ${back.map(Math.round)}`);
    }
  });

  // ---- through the real resolver
  const { resolveFrame, videoLayerSourceFrame, videoLayerSourcePosition, createComposition, createVideoLayer, createKeyframe, validateComposition, toMatteLayer } = F;
  function clip(patch, inPoint = 0, outPoint = 120) {
    const comp = createComposition('B98', { width: 1080, height: 1920, frameRate: 30, durationFrames: 300, backgroundColor: [0, 0, 0, 1] });
    const layer = createVideoLayer('clip', 540, 960, 'asset_src', 478, 850, 15.6, 30, outPoint - inPoint);
    layer.inPoint = inPoint; layer.outPoint = outPoint;
    layer.video = { ...layer.video, ...patch };
    comp.layers = [layer];
    return { comp, layer };
  }
  const BAKE = { assetId: 'asset_bake', startFrame: 10, endFrame: 20, factor: 5 };
  check('resolveFrame: a 0.2x clip draws the bake at bake frame (position - 10) x 5 inside source 10..20, the source outside (byte-identical to no bake)', () => {
    const plain = clip({ playbackRate: 0.2, startOffset: 30 });
    const baked = clip({ playbackRate: 0.2, startOffset: 30, flowBake: BAKE });
    let inside = 0;
    for (let f = 0; f < 120; f++) {
      const pos = videoLayerSourcePosition(baked.layer, f, 30);
      const rv = resolveFrame(baked.comp, f).layers.find((l) => l.id === baked.layer.id).video;
      const pv = resolveFrame(plain.comp, f).layers.find((l) => l.id === plain.layer.id).video;
      if (pos >= 10 - 1e-9 && pos <= 20 + 1e-9) {
        inside++;
        assert.equal(rv.assetId, 'asset_bake', `f${f}`);
        assert.equal(rv.sourceFrame, Math.round((pos - 10) * 5), `f${f}: bake frame (pos ${pos})`);
        assert.equal(rv.sourceWidth, 478); assert.equal(rv.sourceHeight, 850);
      } else {
        assert.deepEqual(rv, pv, `f${f}: the source path is untouched`);
      }
      assert.equal(videoLayerSourceFrame(baked.layer, f, 30), pv.sourceFrame, `f${f}: videoLayerSourceFrame ignores the bake`);
    }
    assert.equal(inside, 51, 'source 10..20 at 0.2 frames per comp frame = 51 comp frames');
  });
  check('resolveFrame: Time Remap (eased 5x slow-down) maps into the bake; Frame Mix blends bake frames (its :fb overlay draws the bake too)', () => {
    const remap = { id: 'r', name: 'Time Remap', valueType: 'number', defaultValue: 0, keyframes: [
      { ...createKeyframe(0, 0.2), interpolation: 'linear' }, { ...createKeyframe(20, 12 / 30), interpolation: 'bezier', handleOut: [0.5, 0] },
      { ...createKeyframe(60, 20 / 30), interpolation: 'linear', handleIn: [0.5, 1] }, createKeyframe(80, 1.2),
    ] };
    const { comp, layer } = clip({ timeRemap: remap, flowBake: BAKE, frameBlend: true });
    let mixed = 0;
    for (let f = 0; f < 81; f++) {
      const pos = videoLayerSourcePosition(layer, f, 30);
      const r = resolveFrame(comp, f).layers;
      const rv = r.find((l) => l.id === layer.id).video;
      const fb = r.find((l) => l.id === `${layer.id}:fb`);
      if (pos >= 10 && pos <= 20) {
        const bp = (pos - 10) * 5;
        assert.equal(rv.assetId, 'asset_bake');
        assert.equal(rv.sourceFrame, Math.floor(bp + 1e-6), `f${f}`);
        if (rv.sourceFrameB != null) {
          mixed++;
          assert.equal(rv.sourceFrameB, rv.sourceFrame + 1);
          assert.ok(near(rv.blendMix, bp - rv.sourceFrame, 1e-9));
          assert.equal(rv.interp, 'mix');
          assert.ok(fb && fb.video.assetId === 'asset_bake' && fb.video.sourceFrame === rv.sourceFrameB, `f${f}: the :fb overlay draws bake frame B`);
        } else assert.ok(!fb);
      } else {
        assert.equal(rv.assetId, 'asset_src', `f${f}: outside the bake`);
      }
    }
    assert.ok(mixed > 10, `${mixed} comp frames mix between bake frames`);
  });
  check('a frozen clip, a matte copy and a clip without frame mix keep their paths; validation keeps a valid bake and drops a malformed one', () => {
    const frozen = clip({ freezeSourceFrame: 15, flowBake: BAKE });
    const fv = resolveFrame(frozen.comp, 40).layers.find((l) => l.id === frozen.layer.id).video;
    assert.deepEqual([fv.assetId, fv.sourceFrame], ['asset_src', 15], 'a freeze shows the source frame');
    const m = toMatteLayer(JSON.parse(JSON.stringify(clip({ flowBake: BAKE }).layer)), 'asset_matte', 'matte', 'matte');
    assert.equal(m.video.flowBake, undefined, 'the matte is aligned with the source, not the bake');
    const ok = validateComposition(JSON.parse(JSON.stringify(clip({ playbackRate: 0.2, flowBake: { ...BAKE, quality: 'draft' } }).comp)));
    assert.deepEqual(ok.layers[0].video.flowBake, { ...BAKE, quality: 'draft' });
    const bad = validateComposition(JSON.parse(JSON.stringify(clip({ flowBake: { ...BAKE, factor: 99 } }).comp)));
    assert.equal(bad.layers[0].video.flowBake, undefined);
  });

  console.log(`\nverify:optical-flow - all ${passed} checks passed`);
} catch (err) {
  console.error('\nverify:optical-flow failed:', err && err.stack ? err.stack : err);
  process.exitCode = 1;
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
