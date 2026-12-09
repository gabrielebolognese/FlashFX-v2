// Acceptance harness for the B97 silhouette matte bake (src/core/matte/silhouetteMatte.ts). Bundles the real
// pure core AND the real core/interpolation.ts resolveFrame, and asserts with node:assert:
//  - refine params sanitize; the bake plan (even output size capped to maxSize, work / infer / motion sizes,
//    the frame-aligned asset length with its black lead-in + closing black frame, range clamp / swap, the
//    frame cap, readable errors);
//  - boxMean == the brute-force clamped box blur (core/cleanup boxBlur1); bilinear resample;
//  - temporal smoothing: flicker on a still shot drops, a moving edge does not ghost with the motion guard
//    (and does without it), radius 0 / a lone frame are identity, the range edges use what exists;
//  - the colour guided filter snaps a soft low-res matte onto the footage edge (also an isoluminant
//    red / green edge only a COLOUR guide sees), refineMatteFrame levels / choke / spread / feather;
//  - the encode packing (limited-range I420, exact inverse) and the stats / IoU helpers;
//  - toMatteLayer: looks stripped, timing / transform kept, and through resolveFrame the matte layer shows
//    the SAME source frame index as its clip at every comp frame (2x trimmed, reversed, 29.97 fps source in
//    a 30 fps comp, an eased Time Remap with a freeze and a backwards span, a freeze frame, a frame-blended
//    clip), with no frame-mix ghost on the matte.
//   node scripts/verify-matte-bake.mjs   (or: npm run verify:matte-bake)

import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'matte-bake-verify-'));
let passed = 0;
function check(name, fn) { fn(); passed++; console.log(`  ok ${name}`); }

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
        export * from './src/core/matte/silhouetteMatte.ts';
        export { boxBlur1 } from './src/core/cleanup/cleanup';
        export { resolveFrame, videoLayerSourceFrame } from './src/core/interpolation';
        export { createComposition, createVideoLayer, createKeyframe } from './src/core/factory';
      `,
      resolveDir: process.cwd(), loader: 'ts', sourcefile: 'entry.ts',
    },
    bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent',
  });
  if (typeof globalThis.Worker === 'undefined') {
    globalThis.Worker = class { postMessage() {} terminate() {} addEventListener() {} removeEventListener() {} set onmessage(_v) {} set onerror(_v) {} };
  }
  const M = await import(pathToFileURL(outfile).href);
  const {
    MATTE_MODELS, MATTE_MODEL_IDS, DEFAULT_MATTE_MODEL, isMatteModelId, DEFAULT_MATTE_REFINE, sanitizeMatteRefine,
    planMatteBake, matteFrameKind, sourceFrameSpan, MATTE_MAX_BAKE_FRAMES, boxMean, resampleBilinear, motionLuma,
    motionTolerance, temporalSmoothAt, guidedFilterRGB, refineMatteFrame, grayToI420, i420LumaToMatte, matteFrameStats,
    matteIoU, toMatteLayer, isMatteApplyMode, MATTE_MODEL_INPUT, prepareModelInput, modelOutputToProbability, boxBlur1, resolveFrame, videoLayerSourceFrame, createComposition,
    createVideoLayer, createKeyframe,
  } = M;

  check('models: two permissively licensed transformers.js repos, person (ormbg) by default', () => {
    assert.deepEqual(MATTE_MODEL_IDS, ['person', 'portrait']);
    assert.equal(DEFAULT_MATTE_MODEL, 'person');
    assert.equal(MATTE_MODELS.person.repo, 'onnx-community/ormbg-ONNX');
    assert.equal(MATTE_MODELS.portrait.repo, 'Xenova/modnet');
    for (const id of MATTE_MODEL_IDS) assert.ok(['Apache-2.0', 'MIT'].includes(MATTE_MODELS[id].license), `${id} license`);
    assert.equal(isMatteModelId('person'), true);
    assert.equal(isMatteModelId('toString'), false);
    assert.equal(isMatteApplyMode('layer'), true);
    assert.equal(isMatteApplyMode('x'), false);
  });

  check('model input: nearest neighbour on an upscaled axis, box average on a downscaled one, planar CHW, mean / std; output readings', () => {
    assert.deepEqual(MATTE_MODEL_INPUT.person, { width: 1024, height: 1024, mean: [0, 0, 0], std: [1, 1, 1] });
    assert.equal(MATTE_MODEL_INPUT.portrait, undefined, 'MODNet keeps its shipped processor');
    // 2 x 2 RGBA: red, blue / green, white. Upscale x (2 -> 4), downscale y (2 -> 1).
    const rgba = Uint8ClampedArray.from([255, 0, 0, 255, 0, 0, 255, 255, 0, 255, 0, 255, 255, 255, 255, 255]);
    const t = prepareModelInput(rgba, 2, 2, { width: 4, height: 1, mean: [0, 0, 0], std: [1, 1, 1] });
    assert.equal(t.length, 12);
    const plane = (c) => Array.from(t.slice(c * 4, c * 4 + 4)).map((v) => Math.round(v * 1000) / 1000);
    assert.deepEqual(plane(0), [0.5, 0.5, 0.5, 0.5], 'R: x nearest (red|red|blue|blue) then y box average with (green|green|white|white)');
    assert.deepEqual(plane(1), [0.5, 0.5, 0.5, 0.5]);
    assert.deepEqual(plane(2), [0, 0, 1, 1]);
    // Pure upscale is exact pixel duplication (no blending at all).
    const up = prepareModelInput(rgba, 2, 2, { width: 6, height: 4, mean: [0, 0, 0], std: [1, 1, 1] });
    const r0 = Array.from(up.slice(0, 6)); assert.deepEqual(r0, [1, 1, 1, 0, 0, 0]);
    const vals = new Set(Array.from(up)); assert.ok([...vals].every((v) => v === 0 || v === 1), 'only source values');
    // A 3 -> 2 box downscale weights the straddled pixel by its overlap.
    const row = Uint8ClampedArray.from([0, 0, 0, 255, 255, 255, 255, 255, 30, 30, 30, 255]);
    const d = prepareModelInput(row, 3, 1, { width: 2, height: 1, mean: [0.5, 0.5, 0.5], std: [0.5, 0.5, 0.5] });
    const near = (a, b) => Math.abs(a - b) < 1e-6;
    assert.ok(near(d[0], ((255 / 3) / 255 - 0.5) / 0.5) && near(d[1], (((255 * 0.5 + 30) / 1.5) / 255 - 0.5) / 0.5), `box weights + normalization (${d[0]}, ${d[1]})`);
    const p = modelOutputToProbability([-2, 0, 0.4, 1.7], 4, 'probability');
    assert.deepEqual(Array.from(p).map((v) => Math.round(v * 100) / 100), [0, 0, 0.4, 1]);
    const l = modelOutputToProbability([0, 20, -20], 3, 'logits');
    assert.ok(near(l[0], 0.5) && l[1] > 0.999 && l[2] < 0.001);
  });

  check('sanitizeMatteRefine: defaults, clamps, integers, white kept above black', () => {
    assert.deepEqual(sanitizeMatteRefine(undefined), DEFAULT_MATTE_REFINE);
    const s = sanitizeMatteRefine({ smoothing: 9.4, motionGuard: -1, edgeRefine: 3, choke: 33.6, feather: -2, black: 0.7, white: 0.1 });
    assert.deepEqual(s, { smoothing: 4, motionGuard: 0, edgeRefine: 1, choke: 20, feather: 0, black: 0.7, white: 0.72 });
    assert.equal(sanitizeMatteRefine({ choke: -40 }).choke, -20);
    assert.equal(sanitizeMatteRefine({ smoothing: NaN }).smoothing, DEFAULT_MATTE_REFINE.smoothing);
  });

  check('planMatteBake: sizes (even, capped, aspect), frame-aligned asset length, black lead-in / closing frame', () => {
    const p = planMatteBake({ frameCount: 468, fps: 30, width: 478, height: 850 }, { startFrame: 90, endFrame: 300 });
    assert.deepEqual([p.outWidth, p.outHeight], [478, 850], 'a small source keeps its size');
    assert.deepEqual([p.startFrame, p.endFrame, p.bakedFrames, p.totalFrames], [90, 300, 211, 302], 'closing black frame at 301');
    assert.equal(Math.max(p.workWidth, p.workHeight), 512);
    assert.ok(Math.abs(p.workWidth / p.workHeight - 478 / 850) < 0.01);
    assert.deepEqual([p.inferWidth, p.inferHeight], [478, 850], 'infer size never upscales');
    assert.equal(Math.max(p.motionWidth, p.motionHeight), 128);
    assert.deepEqual([p.gfSubsample, p.gfRadius], [2, 4], 'the guided filter solves on the mask grid (850 / 512 -> 2)');
    assert.equal(p.keyInterval, 60);
    assert.ok(p.bitrate >= 500000 && p.bitrate <= 12000000);
    assert.equal(matteFrameKind(p, 89), 'black'); assert.equal(matteFrameKind(p, 90), 'matte');
    assert.equal(matteFrameKind(p, 300), 'matte'); assert.equal(matteFrameKind(p, 301), 'black');
    const end = planMatteBake({ frameCount: 468, fps: 30, width: 478, height: 850 }, { startFrame: 400, endFrame: 467 });
    assert.equal(end.totalFrames, 468, 'no closing frame when the range reaches the source end');
    const uhd = planMatteBake({ frameCount: 100, fps: 29.97, width: 3840, height: 2160 }, { startFrame: 50, endFrame: 10 });
    assert.deepEqual([uhd.outWidth, uhd.outHeight, uhd.startFrame, uhd.endFrame], [1920, 1080, 10, 50], 'capped to 1920, reversed range swapped');
    assert.deepEqual([uhd.inferWidth, uhd.inferHeight], [1024, 576]);
    assert.ok(uhd.gfSubsample >= 3 && uhd.gfRadius >= 7, `fast guided filter on a 4x work ratio (${uhd.gfSubsample}, ${uhd.gfRadius})`);
    const odd = planMatteBake({ frameCount: 10, fps: 24, width: 1001, height: 667 }, { startFrame: -5, endFrame: 99 }, { maxSize: 640 });
    assert.equal(odd.outWidth % 2, 0); assert.equal(odd.outHeight % 2, 0);
    assert.deepEqual([odd.startFrame, odd.endFrame, odd.totalFrames], [0, 9, 10], 'clamped into the source');
    assert.throws(() => planMatteBake({ frameCount: 5000, fps: 30, width: 640, height: 360 }, { startFrame: 0, endFrame: MATTE_MAX_BAKE_FRAMES }), /at most 1800 source frames/);
    assert.throws(() => planMatteBake({ frameCount: 0, fps: 30, width: 640, height: 360 }, { startFrame: 0, endFrame: 0 }), /no decodable frames/);
    assert.throws(() => planMatteBake({ frameCount: 10, fps: 30, width: 8, height: 360 }, { startFrame: 0, endFrame: 1 }), /too small/);
    assert.deepEqual(sourceFrameSpan([12, 7, 30, 7.9, NaN]), { startFrame: 7, endFrame: 30 });
    assert.equal(sourceFrameSpan([]), null);
  });

  check('boxMean == brute-force clamped box blur (boxBlur1) for radii 0..9 incl. wider than the image', () => {
    const rnd = mulberry32(7);
    const w = 13, h = 9;
    const src = new Float32Array(w * h).map(() => rnd());
    for (const r of [0, 1, 2, 5, 9]) {
      const a = boxMean(src, w, h, r);
      const b = boxBlur1(src, w, h, r);
      for (let i = 0; i < a.length; i++) assert.ok(Math.abs(a[i] - b[i]) < 1e-5, `r ${r} px ${i}: ${a[i]} vs ${b[i]}`);
    }
  });

  check('resampleBilinear: identity at the same size, constants stay, a linear ramp stays linear inside', () => {
    const src = Float32Array.from({ length: 16 }, (_, i) => i % 4);
    assert.deepEqual(Array.from(resampleBilinear(src, 4, 4, 4, 4)), Array.from(src));
    const c = resampleBilinear(new Float32Array(12).fill(0.3), 4, 3, 17, 11);
    for (const v of c) assert.ok(Math.abs(v - 0.3) < 1e-6);
    const ramp = resampleBilinear(Float32Array.from([0, 1, 2, 3]), 4, 1, 8, 1);
    for (let x = 1; x < 6; x++) assert.ok(Math.abs((ramp[x + 1] - ramp[x]) - 0.5) < 1e-6, 'slope 0.5 per output px');
  });

  // A W x H scene: a bright square (side S) on a dark textured ground; mask = the square.
  const W = 64, H = 48, S = 16;
  const square = (cx) => { const m = new Uint8Array(W * H); for (let y = 16; y < 16 + S; y++) for (let x = cx; x < cx + S; x++) if (x >= 0 && x < W) m[y * W + x] = 255; return m; };
  const sceneLuma = (cx) => { const l = new Uint8Array(W * H); const sq = square(cx); for (let i = 0; i < l.length; i++) l[i] = sq[i] ? 220 : 30 + ((i * 7) % 11); return l; };

  check('temporalSmoothAt: flicker on a still shot drops (frame-to-frame change and error), the stable interior stays', () => {
    const rnd = mulberry32(3);
    const masks = [];
    const motion = [];
    const truth = square(20);
    const edge = (x) => x === 19 || x === 20 || x === 35 || x === 36;
    for (let k = 0; k < 13; k++) {
      // The model's edge flickers: mostly near the truth, 30% of the time a wild value.
      const m = square(20);
      for (let i = 0; i < m.length; i++) {
        if (!edge(i % W)) continue;
        const j = rnd() < 0.3 ? 255 * rnd() : 40 * rnd();
        m[i] = Math.round(truth[i] ? 255 - j : j);
      }
      masks.push(m);
      motion.push(sceneLuma(20));
    }
    let dRaw = 0, dSm = 0, fRaw = 0, fSm = 0, n = 0;
    const sms = [];
    for (let i = 4; i <= 8; i++) sms.push(temporalSmoothAt(masks, motion, i, W, H, W, H, 3, 0.7));
    const sm = sms[2];
    for (let i = 0; i < W * H; i++) {
      if (!edge(i % W)) continue;
      // Misclassified at the 50% threshold (the levels step then removes the remaining bias).
      for (let k = 0; k < 5; k++) { dRaw += (masks[4 + k][i] >= 128) !== (truth[i] >= 128) ? 1 : 0; dSm += (sms[k][i] >= 0.5) !== (truth[i] >= 128) ? 1 : 0; }
      for (let k = 0; k < 4; k++) { fRaw += Math.abs(masks[5 + k][i] - masks[4 + k][i]) / 255; fSm += Math.abs(sms[k + 1][i] - sms[k][i]); }
      n++;
    }
    assert.ok(fSm < fRaw * 0.4, `frame-to-frame flicker ${(fSm / n / 4).toFixed(3)} << raw ${(fRaw / n / 4).toFixed(3)}`);
    assert.ok(dSm <= dRaw / 4, `edge pixels on the wrong side of 50%: ${(dSm / n / 5 * 100).toFixed(1)}% vs raw ${(dRaw / n / 5 * 100).toFixed(1)}%`);
    const toGray = (f) => Uint8Array.from(f, (v) => Math.round(v * 255));
    const interior = new Uint8Array(W * H).map((_, i) => (i % W > 21 && i % W < 34 ? truth[i] : 0));
    assert.ok(matteIoU(toGray(sm).map((v, i) => (i % W > 21 && i % W < 34 ? v : 0)), interior) === 1, 'the stable interior is unchanged');
  });

  check('temporalSmoothAt: a moving square does not ghost with the motion guard (and does without it)', () => {
    const masks = [], motion = [];
    for (let k = 0; k < 9; k++) { masks.push(square(4 + 5 * k)); motion.push(sceneLuma(4 + 5 * k)); }
    const truth = square(4 + 5 * 4);
    const g = (f) => Uint8Array.from(f, (v) => Math.round(v * 255));
    const guarded = g(temporalSmoothAt(masks, motion, 4, W, H, W, H, 4, 1));
    const plain = g(temporalSmoothAt(masks, motion, 4, W, H, W, H, 4, 0));
    const iouG = matteIoU(guarded, truth);
    const iouP = matteIoU(plain, truth, 40);
    assert.ok(iouG >= 0.97, `guarded IoU ${iouG.toFixed(3)}`);
    assert.ok(iouP < 0.8, `unguarded smoothing ghosts (IoU at a low threshold ${iouP.toFixed(3)})`);
    // A coarser motion grid (the bake's 128 px luma for a 512 px work size) still guards.
    const half = [];
    for (const l of motion) { const o = new Uint8Array((W / 2) * (H / 2)); for (let y = 0; y < H / 2; y++) for (let x = 0; x < W / 2; x++) o[y * (W / 2) + x] = l[(2 * y) * W + 2 * x]; half.push(o); }
    assert.ok(matteIoU(g(temporalSmoothAt(masks, half, 4, W, H, W / 2, H / 2, 4, 1)), truth) >= 0.95);
    assert.ok(motionTolerance(1) < motionTolerance(0.5) && motionTolerance(0.5) < motionTolerance(0));
  });

  check('temporalSmoothAt: radius 0 and a lone frame are identity; range edges use only what exists', () => {
    const masks = [square(10), square(30)];
    const id0 = temporalSmoothAt(masks, null, 1, W, H, 0, 0, 0, 0.7);
    for (let i = 0; i < W * H; i++) assert.equal(id0[i], masks[1][i] / 255);
    const lone = temporalSmoothAt([square(12)], null, 0, W, H, 0, 0, 4, 0);
    for (let i = 0; i < W * H; i++) assert.equal(lone[i], square(12)[i] / 255);
    const first = temporalSmoothAt([square(10), square(10), square(10)], null, 0, W, H, 0, 0, 4, 0);
    for (let i = 0; i < W * H; i++) assert.ok(Math.abs(first[i] - square(10)[i] / 255) < 1e-6, 'identical neighbours average to themselves');
  });

  // Guided filter test scene: an image edge between x = 39 and 40 (of 96); the "model" matte is a 6 px soft ramp
  // centred 1.5 px off that edge (what a low-res mask upsampled looks like).
  const GW = 96, GH = 24;
  const ramp = new Float32Array(GW * GH);
  for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) ramp[y * GW + x] = Math.min(1, Math.max(0, (x - 35.5) / 6));
  /** The largest single-pixel rise along the middle row: where it is and how big. */
  const maxStep = (m) => { let at = -1, best = -Infinity; for (let x = 0; x + 1 < GW; x++) { const d = m[12 * GW + x + 1] - m[12 * GW + x]; if (d > best) { best = d; at = x; } } return { at, step: best }; };
  function edgeImage(left, right) {
    const img = new Uint8ClampedArray(GW * GH * 4);
    for (let y = 0; y < GH; y++) for (let x = 0; x < GW; x++) { const c = x < 40 ? left : right; const o = (y * GW + x) * 4; img[o] = c[0]; img[o + 1] = c[1]; img[o + 2] = c[2]; img[o + 3] = 255; }
    return img;
  }

  check('guidedFilterRGB: a soft, offset matte gets a hard jump ON the footage edge (luma edge and an isoluminant colour edge)', () => {
    const before = maxStep(ramp);
    assert.ok(before.step < 0.17 + 1e-6);
    for (const [label, left, right] of [['dark / bright', [20, 20, 20], [230, 230, 230]], ['isoluminant red / green', [200, 40, 40], [70, 120, 70]]]) {
      for (const r of [4, 6]) {
        const after = maxStep(guidedFilterRGB(edgeImage(left, right), ramp, GW, GH, r, 4e-4, 1));
        assert.equal(after.at, 39, `${label} r${r}: the jump sits on the image edge (x ${after.at})`);
        assert.ok(after.step >= 0.55, `${label} r${r}: jump ${after.step.toFixed(2)} vs the ramp's ${before.step.toFixed(2)} per px`);
      }
    }
    // A flat guide carries no edge information: the result is just a smoothed copy (no sharpening).
    const flat = maxStep(guidedFilterRGB(edgeImage([90, 90, 90], [90, 90, 90]), ramp, GW, GH, 6, 4e-4, 1));
    assert.ok(flat.step <= before.step + 1e-6, `no edge in the guide, no sharpening (${flat.step.toFixed(3)})`);
    // The fast (subsampled) variant agrees on the edge position.
    const fast = maxStep(guidedFilterRGB(edgeImage([20, 20, 20], [230, 230, 230]), ramp, GW, GH, 6, 4e-4, 2));
    assert.ok(Math.abs(fast.at - 39) <= 1 && fast.step >= 0.4, `subsample 2: jump ${fast.step.toFixed(2)} at x ${fast.at}`);
  });

  check('refineMatteFrame: levels, edge refine on / off, choke shrinks, negative choke spreads, feather softens', () => {
    const base = { mask: ramp, workW: GW, workH: GH, guide: edgeImage([20, 20, 20], [230, 230, 230]), outW: GW, outH: GH, gfRadius: 4, gfSubsample: 1 };
    const R = (patch) => refineMatteFrame({ ...base, refine: sanitizeMatteRefine({ smoothing: 0, edgeRefine: 1, choke: 0, feather: 0, black: 0.35, white: 0.85, ...patch }) });
    const area = (g) => g.reduce((s, v) => s + (v >= 128 ? 1 : 0), 0);
    const soft = (g) => g.reduce((s, v) => s + (v > 5 && v < 250 ? 1 : 0), 0);
    const sharp = R({});
    const plain = R({ edgeRefine: 0 });
    assert.equal(soft(sharp), 0, 'edge refine + levels: a clean step');
    assert.ok(soft(plain) >= 2 * GH, `without edge refine the ramp stays soft (${soft(plain) / GH} px a row)`);
    assert.equal(area(sharp), (GW - 40) * GH, 'the step is exactly on the footage edge');
    // edgeRefine 0 == resample + levels exactly.
    for (let i = 0; i < GW * GH; i++) assert.equal(plain[i], Math.round(Math.min(1, Math.max(0, (ramp[i] - 0.35) / 0.5)) * 255));
    assert.equal(area(R({ choke: 3 })), area(sharp) - 3 * GH, 'choke 3 removes 3 columns');
    assert.equal(area(R({ choke: -3 })), area(sharp) + 3 * GH, 'choke -3 adds 3 columns');
    assert.ok(soft(R({ feather: 3 })) >= 6 * GH, 'feather 3 makes a ramp');
    // Upsampling from a smaller work mask with a hard step between half-res x 19 / 20 (full-res 39 / 40).
    const small = new Float32Array(48 * 12); for (let y = 0; y < 12; y++) for (let x = 0; x < 48; x++) small[y * 48 + x] = x >= 20 ? 1 : 0;
    const up = refineMatteFrame({ ...base, mask: small, workW: 48, workH: 12, refine: sanitizeMatteRefine({ edgeRefine: 1, feather: 0, choke: 0 }) });
    assert.equal(area(up), (GW - 40) * GH, 'the upsampled half-res mask lands on the edge');
    assert.ok(soft(up) <= GH, `and stays crisp (${soft(up)} soft px)`);
  });

  check('encode packing: limited-range I420 (Y 16..235, neutral chroma) and its exact inverse', () => {
    const gray = Uint8Array.from([0, 255, 128, 64, 1, 254, 200, 30]);
    const yuv = grayToI420(gray, 4, 2);
    assert.equal(yuv.length, 8 + 2 + 2);
    assert.equal(yuv[0], 16); assert.equal(yuv[1], 235);
    assert.deepEqual(Array.from(yuv.slice(8)), [128, 128, 128, 128]);
    for (let i = 0; i < 8; i++) assert.ok(Math.abs(i420LumaToMatte(yuv[i]) * 255 - gray[i]) <= 255 / 219 / 2 + 1e-9, `round trip ${gray[i]}`);
    assert.equal(i420LumaToMatte(0), 0); assert.equal(i420LumaToMatte(255), 1);
  });

  check('stats + IoU helpers', () => {
    const s = matteFrameStats(Uint8Array.from([0, 255, 255, 0]));
    assert.deepEqual(s, { coverage: 0.5, peak: 1 });
    assert.equal(matteFrameStats(new Uint8Array(4)).peak, 0);
    assert.equal(matteIoU(square(10), square(10)), 1);
    assert.ok(Math.abs(matteIoU(square(10), square(18)) - 8 / 24) < 1e-9);
    assert.equal(matteIoU(new Uint8Array(4), new Uint8Array(4)), 1);
    const l = motionLuma(Uint8ClampedArray.from([255, 255, 255, 255, 0, 0, 0, 255]), 2, 1);
    assert.deepEqual(Array.from(l), [170, 85]);
  });

  // ---- the matte layer through the real resolver
  function compWith(srcFps, srcDur, patch, inPoint = 12, outPoint = 132, compFps = 30) {
    const comp = createComposition('B97', { width: 1080, height: 1920, frameRate: compFps, durationFrames: 400, backgroundColor: [0, 0, 0, 1] });
    const layer = createVideoLayer('clip', 540, 960, 'asset_src', 478, 850, srcDur, srcFps, outPoint - inPoint);
    layer.inPoint = inPoint; layer.outPoint = outPoint;
    layer.video = { ...layer.video, ...patch };
    layer.transform.scale.defaultValue = [2.2, 2.2];
    layer.transform.rotation.keyframes = [createKeyframe(12, 0), createKeyframe(132, 15)];
    layer.transform.opacity.keyframes = [createKeyframe(12, 0.3), createKeyframe(30, 1)];
    comp.layers = [layer];
    return { comp, layer, compFps };
  }
  /** The looks toMatteLayer must drop (fake shapes: only their presence is checked, never resolved). */
  function dressed(layer) {
    return { ...layer, masks: [{ id: 'm1' }], effects: [{ id: 'fx', type: 'glitch', enabled: true, params: {} }], glow: { enabled: true },
      blendMode: 'screen', trackMatte: 'alpha', cornerPin: { enabled: false }, parentId: 'null_parent' };
  }

  check('toMatteLayer: looks / opacity / own matte / frame mix / volume dropped; timing, source fps + size, transform, parent, corner pin kept; muted', () => {
    const layer = dressed(compWith(30, 20, { startOffset: 9, playbackRate: 2, reversed: true, frameBlend: true, retimeInterp: 'flow', volume: { id: 'v', defaultValue: 1, keyframes: [] } }).layer);
    const clone = JSON.parse(JSON.stringify(layer));
    const m = toMatteLayer(clone, 'asset_matte', 'matte_1', 'clip matte');
    assert.equal(m.id, 'matte_1'); assert.equal(m.name, 'clip matte'); assert.equal(m.trackId, null);
    for (const k of ['masks', 'effects', 'glow', 'trackMatte', 'filters', 'shadow', 'blur', 'animProps', 'refineEdge']) assert.equal(m[k], undefined, k);
    assert.equal(m.blendMode, 'normal');
    assert.equal(m.transform.opacity.defaultValue, 1); assert.equal(m.transform.opacity.keyframes.length, 0);
    assert.deepEqual(m.transform.scale.defaultValue, [2.2, 2.2]);
    assert.equal(m.transform.rotation.keyframes.length, 2);
    assert.equal(m.parentId, 'null_parent'); assert.deepEqual(m.cornerPin, { enabled: false });
    assert.deepEqual([m.inPoint, m.outPoint], [12, 132]);
    const v = m.video;
    assert.deepEqual([v.assetId, v.sourceWidth, v.sourceHeight, v.sourceDuration, v.sourceFrameRate, v.startOffset, v.playbackRate, v.reversed, v.muted],
      ['asset_matte', 478, 850, 20, 30, 9, 2, true, true]);
    assert.equal(v.frameBlend, undefined); assert.equal(v.retimeInterp, undefined); assert.equal(v.volume, undefined);
    assert.equal(layer.masks.length, 1, 'the source layer is not touched');
  });

  check('through resolveFrame the matte shows the clip\'s source frame at EVERY comp frame (speed, reverse, 29.97 in 30, Time Remap, freeze, frame mix)', () => {
    const remap = { id: 'r', name: 'Time Remap', valueType: 'number', defaultValue: 0, keyframes: [
      { ...createKeyframe(12, 0.2), interpolation: 'bezier', handleOut: [0.6, 0], handleIn: [0, 0] },
      { ...createKeyframe(60, 4), interpolation: 'linear' },
      createKeyframe(80, 4), createKeyframe(110, 2.5), createKeyframe(132, 3.2),
    ] };
    const cases = [
      ['1x', 30, 20, {}],
      ['2x trimmed', 30, 20, { startOffset: 37, playbackRate: 2 }],
      ['0.5x reversed', 30, 20, { playbackRate: 0.5, reversed: true }],
      ['29.97 fps source, 1.25x', 30000 / 1001, 15.6, { playbackRate: 1.25, startOffset: 3 }],
      ['25 fps source', 25, 20, { startOffset: 11 }],
      ['Time Remap ease + freeze + backwards', 30, 10, { timeRemap: remap }],
      ['freeze frame', 30, 10, { freezeSourceFrame: 44 }],
      ['frame mix 0.4x', 30, 20, { playbackRate: 0.4, frameBlend: true }],
    ];
    let compared = 0;
    for (const [label, srcFps, srcDur, patch] of cases) {
      const { comp, layer, compFps } = compWith(srcFps, srcDur, patch);
      const matte = toMatteLayer(JSON.parse(JSON.stringify(layer)), 'asset_matte', 'matte_1', 'matte');
      comp.layers = [layer, matte];
      for (let f = layer.inPoint; f < layer.outPoint; f++) {
        const r = resolveFrame(comp, f).layers;
        const src = r.find((l) => l.id === layer.id);
        const mt = r.find((l) => l.id === 'matte_1');
        assert.ok(src?.video && mt?.video, `${label} f${f}: both resolve`);
        assert.equal(mt.video.assetId, 'asset_matte');
        assert.equal(mt.video.sourceFrame, src.video.sourceFrame, `${label} f${f}: matte frame ${mt.video.sourceFrame} vs clip ${src.video.sourceFrame}`);
        assert.equal(videoLayerSourceFrame(layer, f, compFps), src.video.sourceFrame, `${label} f${f}: videoLayerSourceFrame`);
        assert.equal(mt.video.sourceFrameB, undefined, `${label}: the matte never blends`);
        assert.ok(!r.some((l) => l.id === 'matte_1:fb'), `${label}: no frame-mix ghost of the matte`);
        compared++;
      }
    }
    assert.equal(compared, 8 * 120);
  });

  console.log(`\nverify:matte-bake - ${passed} checks passed`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
