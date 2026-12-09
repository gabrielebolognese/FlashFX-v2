// Acceptance harness for the B99 point tracker (core/tracking/pointTracker.ts) and its bake maths
// (core/tracking/trackBake.ts). Bundles the real TS with esbuild and asserts with node:assert on SYNTHETIC
// footage rendered analytically (band-limited textures, so a sub-pixel shift is exact; ground truth known):
//  - a textured patch moving along a curved sub-pixel path over a textured background: every frame within 0.5 px,
//    also with sensor noise, also with fast motion (pyramid + search), also tracked BACKWARD;
//  - a slowly rotating / scaling patch (template update) and a 300-frame run (no drift: the reference correction);
//  - occlusion: an occluder covers the feature: the covered frames are flagged lost (never a wrong "tracked"), the
//    point is re-acquired after, within 0.5 px; a 40% partial cover never drags it off (< 1 px) and it snaps back
//    when it clears (the reference correction); a feature that leaves the frame ends the track;
//  - a flat / edge-only patch is reported as a weak feature;
//  - the bake maths: source <-> comp placement (rotation, non-uniform scale, anchor) == the renderer's formula,
//    the source span / blended sampling, keyframes with offset modes, two-point rotation + scale (unwrapped),
//    lost frames skipped, parent-space conversion, merging into existing keys, option sanitizing;
//  - determinism: the same frames give a bit-identical track.
//   node scripts/verify-tracker.mjs   (or: npm run verify:tracker)

import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'tracker-verify-'));
let passed = 0;
function check(name, fn) { fn(); passed++; console.log(`  ok ${name}`); }

/** Deterministic pseudo-random (the house mulberry32), for test data only. */
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => { a = (a + 0x6d2b79f5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

/** A band-limited texture: a sum of random sinusoids (wavelengths 5..36 px), 0..1-ish around 0.5. */
function texture(seed, count = 14) {
  const rnd = mulberry32(seed);
  const waves = [];
  for (let i = 0; i < count; i++) {
    const lambda = 5 + 31 * rnd() ** 1.5;
    const ang = rnd() * Math.PI;
    const k = (2 * Math.PI) / lambda;
    waves.push([k * Math.cos(ang), k * Math.sin(ang), rnd() * 2 * Math.PI, (0.4 + 0.6 * rnd()) / count]);
  }
  return (x, y) => { let s = 0; for (const [kx, ky, ph, a] of waves) s += a * Math.sin(kx * x + ky * y + ph); return 0.5 + 1.6 * s; };
}

/**
 * Render a W x H luma frame: background texture, a textured disc (radius R, object texture in its own rotated /
 * scaled frame) centred at c, an optional occluder rectangle, optional Gaussian noise. Sampled at pixel centres
 * (x + 0.5): continuous coordinates match the tracker's convention.
 */
function renderFrame({ W, H, bg, obj, c, R, rot = 0, scale = 1, occ = null, noise = 0, rnd = null, bgShift = [0, 0] }) {
  const data = new Float32Array(W * H);
  const cs = Math.cos(-rot), sn = Math.sin(-rot);
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const x = i + 0.5, y = j + 0.5;
      let v = bg(x - bgShift[0], y - bgShift[1]) * 0.6 + 0.2;
      const dx = x - c[0], dy = y - c[1];
      const d = Math.hypot(dx, dy);
      const edge = Math.max(0, Math.min(1, R * scale - d + 0.5));
      if (edge > 0) {
        const u = (dx * cs - dy * sn) / scale, w = (dx * sn + dy * cs) / scale;
        v = v * (1 - edge) + edge * (obj(u, w) * 0.8 + 0.1);
      }
      if (occ && x >= occ[0] && x < occ[2] && y >= occ[1] && y < occ[3]) v = 0.5 + 0.25 * Math.sin(x / 9) * Math.cos(y / 13);
      let L = v * 255;
      if (noise && rnd) { const u1 = Math.max(1e-12, rnd()), u2 = rnd(); L += noise * Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2); }
      data[j * W + i] = L;
    }
  }
  return { w: W, h: H, data };
}

try {
  const outfile = join(tmp, 'bundle.mjs');
  await build({
    stdin: {
      contents: `
        export * from './src/core/tracking/pointTracker.ts';
        export * as B from './src/core/tracking/trackBake.ts';
        export * as M from './src/core/tracking/matchMove.ts';
      `,
      resolveDir: process.cwd(),
      loader: 'ts',
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    outfile,
    logLevel: 'silent',
    alias: { '@': join(process.cwd(), 'src') },
  });
  const T = await import(pathToFileURL(outfile).href);

  console.log('verify:tracker');

  // ---- 1. a curved sub-pixel path, clean
  const W = 320, H = 240, N = 60;
  const bg = texture(11), obj = texture(23);
  const path = (t) => [110 + 70 * Math.sin(t * 0.05) + 0.37 * t, 120 + 40 * Math.sin(t * 0.083 + 0.4) - 0.21 * t];
  const errs = (samples, truth) => samples.map((s, i) => Math.hypot(s.x - truth(i)[0], s.y - truth(i)[1]));
  const clean = [];
  for (let t = 0; t < N; t++) clean.push(renderFrame({ W, H, bg, obj, c: path(t), R: 26 }));
  {
    const { samples, quality } = T.trackSequence(clean, path(0)[0], path(0)[1]);
    const e = errs(samples, path);
    check(`curved sub-pixel path (${N} frames, up to ${Math.max(...samples.slice(1).map((s, i) => Math.hypot(path(i + 1)[0] - path(i)[0], path(i + 1)[1] - path(i)[1]))).toFixed(1)} px / frame): max error ${Math.max(...e).toFixed(3)} px, mean ${(e.reduce((a, b) => a + b, 0) / e.length).toFixed(3)} px, all tracked (texture ${quality.texture.toFixed(4)}, cornerness ${quality.cornerness.toFixed(2)})`, () => {
      assert.ok(samples.every((s, i) => s.status === (i === 0 ? 'reference' : 'tracked')), samples.map((s) => s.status[0]).join(''));
      assert.ok(Math.max(...e) < 0.5);
    });
  }

  // ---- 2. with noise
  {
    const rnd = mulberry32(5);
    const noisy = [];
    for (let t = 0; t < N; t++) noisy.push(renderFrame({ W, H, bg, obj, c: path(t), R: 26, noise: 8, rnd }));
    const { samples } = T.trackSequence(noisy, path(0)[0], path(0)[1]);
    const e = errs(samples, path);
    const conf = samples.slice(1).map((s) => s.confidence);
    check(`with sensor noise (sigma 8 levels): max error ${Math.max(...e).toFixed(3)} px, mean ${(e.reduce((a, b) => a + b, 0) / e.length).toFixed(3)} px, confidence ${Math.min(...conf).toFixed(3)}..${Math.max(...conf).toFixed(3)}`, () => {
      assert.ok(samples.every((s, i) => i === 0 || s.status === 'tracked'), samples.map((s) => s.status[0]).join(''));
      assert.ok(Math.max(...e) < 0.5);
    });
  }

  // ---- 3. fast motion
  {
    const fast = (t) => [60 + 22 * t, 120 + 30 * Math.sin(t * 0.7)];
    const frames = [];
    for (let t = 0; t < 10; t++) frames.push(renderFrame({ W: 360, H: 240, bg, obj, c: fast(t), R: 26 }));
    const { samples } = T.trackSequence(frames, fast(0)[0], fast(0)[1], { searchRadius: 48 });
    const e = errs(samples, fast);
    check(`fast motion (22 px / frame + 21 px vertical swings, search 48): max error ${Math.max(...e).toFixed(3)} px`, () => {
      assert.ok(samples.every((s, i) => i === 0 || s.status === 'tracked'), samples.map((s) => s.status[0]).join(''));
      assert.ok(Math.max(...e) < 0.5);
    });
  }

  // ---- 4. backward
  {
    const rev = clean.slice().reverse();
    const truth = (i) => path(N - 1 - i);
    const { samples } = T.trackSequence(rev, truth(0)[0], truth(0)[1]);
    const e = errs(samples, truth);
    check(`tracked backward (from the last frame to the first): max error ${Math.max(...e).toFixed(3)} px`, () => {
      assert.ok(samples.every((s, i) => i === 0 || s.status === 'tracked'));
      assert.ok(Math.max(...e) < 0.5);
    });
  }

  // ---- 5. occlusion
  {
    const lin = (t) => [70 + 3.1 * t, 118 + 0.6 * t];
    const frames = [];
    for (let t = 0; t < 50; t++) {
      const occ = t >= 20 && t <= 27 ? [100, 60, 190, 200] : null;
      frames.push(renderFrame({ W, H, bg, obj, c: lin(t), R: 26, occ }));
    }
    const { samples } = T.trackSequence(frames, lin(0)[0], lin(0)[1]);
    const statuses = samples.map((s) => s.status[0]).join('');
    const after = samples.slice(29).map((s, i) => Math.hypot(s.x - lin(29 + i)[0], s.y - lin(29 + i)[1]));
    const wrong = samples.filter((s, i) => s.status === 'tracked' && Math.hypot(s.x - lin(i)[0], s.y - lin(i)[1]) > 1);
    check(`occlusion (an occluder covers the feature on frames 20-27): statuses ${statuses}; no wrong "tracked" frame (${wrong.length}); re-acquired after, max error ${Math.max(...after).toFixed(3)} px`, () => {
      for (let i = 20; i <= 27; i++) assert.equal(samples[i].status, 'lost', `frame ${i} must be lost`);
      assert.equal(wrong.length, 0);
      assert.ok(samples.slice(29).every((s) => s.status === 'tracked'));
      assert.ok(Math.max(...after) < 0.5);
    });
  }

  // ---- 5b. occlusion of a TURNING feature: re-acquired through the predicted turn across the gap
  {
    const c = (t) => [80 + 3 * t, 120 + 10 * Math.sin(t / 9)];
    const frames = [];
    for (let t = 0; t < 50; t++) frames.push(renderFrame({ W, H, bg, obj, c: c(t), R: 30, rot: t * 0.026, occ: t >= 30 && t <= 35 ? [120, 70, 220, 170] : null }));
    const { samples } = T.trackSequence(frames, c(0)[0], c(0)[1]);
    const statuses = samples.map((s) => s.status[0]).join('');
    const after = samples.slice(36).map((s, i) => Math.hypot(s.x - c(36 + i)[0], s.y - c(36 + i)[1]));
    check(`occlusion of a feature turning 1.5 deg / frame (covered 30-35, 9 deg turned meanwhile): ${statuses}; re-acquired, max error after ${Math.max(...after).toFixed(3)} px`, () => {
      for (let i = 30; i <= 35; i++) assert.equal(samples[i].status, 'lost', `frame ${i}`);
      assert.ok(samples.slice(36).every((s) => s.status === 'tracked'));
      assert.ok(Math.max(...after) < 0.5);
    });
  }

  // ---- 6. rotating + scaling feature (the patch follows appearance change), and a long run without drift
  {
    const c = (t) => [160 + 50 * Math.cos(t * 0.04), 120 + 35 * Math.sin(t * 0.05)];
    const frames = [];
    for (let t = 0; t < 120; t++) frames.push(renderFrame({ W, H, bg, obj, c: c(t), R: 30, rot: t * 0.012, scale: 1 + 0.25 * Math.sin(t * 0.03) }));
    const { samples } = T.trackSequence(frames, c(0)[0], c(0)[1]);
    const e = errs(samples, c);
    check(`rotating (0.7 deg / frame, 82 deg total) and scaling (0.75..1.25) feature: max error ${Math.max(...e).toFixed(3)} px over ${frames.length} frames`, () => {
      assert.ok(samples.every((s, i) => i === 0 || s.status === 'tracked'), samples.map((s) => s.status[0]).join(''));
      assert.ok(Math.max(...e) < 0.5);
    });
    const rnd = mulberry32(77);
    const longPath = (t) => [160 + 60 * Math.sin(t * 0.021), 120 + 40 * Math.sin(t * 0.033 + 1)];
    const long = [];
    for (let t = 0; t < 300; t++) long.push(renderFrame({ W, H, bg, obj, c: longPath(t), R: 26, noise: 5, rnd }));
    const r = T.trackSequence(long, longPath(0)[0], longPath(0)[1]);
    const el = errs(r.samples, longPath);
    const last = el.slice(-30);
    check(`300 noisy frames: no drift (error at the end ${Math.max(...last).toFixed(3)} px, max ${Math.max(...el).toFixed(3)} px)`, () => {
      assert.ok(r.samples.every((s, i) => i === 0 || s.status === 'tracked'));
      assert.ok(Math.max(...el) < 0.5);
    });
  }

  // ---- 7. a partial occlusion is never tracked wrong; a feature that leaves the picture ends the track
  {
    const lin = (t) => [70 + 3.1 * t, 118];
    const frames = [];
    for (let t = 0; t < 40; t++) frames.push(renderFrame({ W, H, bg, obj, c: lin(t), R: 26, occ: t >= 15 && t <= 22 ? [0, 0, W, 116] : null }));
    const { samples } = T.trackSequence(frames, lin(0)[0], lin(0)[1]);
    const during = samples.slice(15, 23).map((s, i) => (s.status === 'tracked' ? Math.hypot(s.x - lin(15 + i)[0], s.y - lin(15 + i)[1]) : 0));
    const after = samples.slice(23).map((s, i) => Math.hypot(s.x - lin(23 + i)[0], s.y - lin(23 + i)[1]));
    check(`40% of the patch covered (frames 15-22, the top hidden by a static occluder): never dragged off (worst ${Math.max(...during).toFixed(3)} px while covered), back on the feature the frame it clears (worst after ${Math.max(...after).toFixed(3)} px)`, () => {
      assert.ok(Math.max(...during) < 1);
      assert.ok(samples.slice(23).every((s) => s.status === 'tracked'));
      assert.ok(Math.max(...after) < 0.05);
    });
    const exit = (t) => [250 + 12 * t, 120];
    const out = [];
    for (let t = 0; t < 14; t++) out.push(renderFrame({ W, H, bg, obj, c: exit(t), R: 26 }));
    const r = T.trackSequence(out, exit(0)[0], exit(0)[1], { maxLostFrames: 3 });
    const statuses = r.samples.map((s) => s.status[0]).join('');
    check(`a feature that leaves the picture (12 px / frame to the right): tracked while inside, then lost / ended, never tracked outside (${statuses})`, () => {
      for (let i = 0; i < r.samples.length; i++) if (r.samples[i].status === 'tracked') assert.ok(Math.hypot(r.samples[i].x - exit(i)[0], r.samples[i].y - exit(i)[1]) < 0.5 && exit(i)[0] < W, `frame ${i}`);
      assert.equal(r.samples[r.samples.length - 1].status, 'ended');
      assert.ok(r.samples.slice(1, 4).every((s) => s.status === 'tracked'));
    });
  }

  // ---- 8. weak features + determinism + options
  {
    const flat = { w: 64, h: 64, data: new Float32Array(64 * 64).fill(120) };
    const tf = new T.PointTracker();
    const sf = tf.start(T.buildPyramid(flat, tf.levels), 32, 32);
    const edge = { w: 96, h: 96, data: new Float32Array(96 * 96).map((_, i) => ((i % 96) < 48 ? 40 : 200)) };
    const te = new T.PointTracker();
    te.start(T.buildPyramid(edge, te.levels), 48, 48);
    const tex = new T.PointTracker();
    tex.start(T.buildPyramid(clean[0], tex.levels), path(0)[0], path(0)[1]);
    check(`weak features: a flat patch ends at once (${sf.status}); a straight edge has cornerness ${te.featureQuality.cornerness.toFixed(3)} (< ${T.WEAK_FEATURE.cornerness}); the textured disc ${tex.featureQuality.cornerness.toFixed(2)} / texture ${tex.featureQuality.texture.toFixed(4)}`, () => {
      assert.equal(sf.status, 'ended');
      assert.ok(te.featureQuality.cornerness < T.WEAK_FEATURE.cornerness);
      assert.ok(tex.featureQuality.cornerness > T.WEAK_FEATURE.cornerness && tex.featureQuality.texture > T.WEAK_FEATURE.texture);
    });
    const a1 = T.trackSequence(clean.slice(0, 20), path(0)[0], path(0)[1]).samples;
    const a2 = T.trackSequence(clean.slice(0, 20), path(0)[0], path(0)[1]).samples;
    check('deterministic: the same frames give a bit-identical track', () => assert.deepEqual(a1, a2));
    const o = T.sanitizeTrackerOptions({ featureRadius: 1000, searchRadius: -5, minConfidence: 0.95, reacquireConfidence: 0.5, maxFbError: NaN });
    check(`options sanitized + pyramid depth (radius 12 / search 40 -> ${T.pyramidLevelsFor({ featureRadius: 12, searchRadius: 40 })} levels; 12 / 4 -> ${T.pyramidLevelsFor({ featureRadius: 12, searchRadius: 4 })})`, () => {
      assert.deepEqual([o.featureRadius, o.searchRadius, o.minConfidence, o.reacquireConfidence, o.maxFbError], [48, 4, 0.95, 0.95, 1]);
      assert.equal(T.pyramidLevelsFor({ featureRadius: 12, searchRadius: 40 }), 4);
      assert.equal(T.pyramidLevelsFor({ featureRadius: 12, searchRadius: 4 }), 1);
      assert.throws(() => new T.PointTracker().start([clean[0]], 10, 10), /pyramid has 1 levels/);
    });
  }

  // ---- 9. the bake maths
  const { B, M } = T;
  {
    // The renderer's quad formula, written out independently (core/anchor.ts + the image vertex shader):
    // world = R(rot) (local - anchorIn) + anchorIn + posIn, local = (uv - 0.5) * size * scale, with the AE anchor a
    // compensated as anchorIn = S a, posIn = P - S a.
    const P = [640, 360], S = [1.7, -0.6], rotDeg = 23, a = [30, -12], W2 = 478, H2 = 850;
    const placement = { positionX: P[0] - S[0] * a[0], positionY: P[1] - S[1] * a[1], rotation: rotDeg, scaleX: S[0], scaleY: S[1], anchorX: S[0] * a[0], anchorY: S[1] * a[1] };
    const shader = (sx, sy) => {
      const lx = (sx / W2 - 0.5) * W2 * S[0] - placement.anchorX, ly = (sy / H2 - 0.5) * H2 * S[1] - placement.anchorY;
      const r = rotDeg * Math.PI / 180;
      return [Math.cos(r) * lx - Math.sin(r) * ly + placement.anchorX + placement.positionX, Math.sin(r) * lx + Math.cos(r) * ly + placement.anchorY + placement.positionY];
    };
    let worst = 0, worstInv = 0;
    for (const [sx, sy] of [[0, 0], [W2, H2], [100.25, 700.5], [W2 / 2 + a[0], H2 / 2 + a[1]]]) {
      const c = B.sourceToComp(placement, W2, H2, sx, sy);
      const ref = shader(sx, sy);
      worst = Math.max(worst, Math.hypot(c[0] - ref[0], c[1] - ref[1]));
      const back = B.compToSource(placement, W2, H2, c[0], c[1]);
      worstInv = Math.max(worstInv, Math.hypot(back[0] - sx, back[1] - sy));
    }
    const anchorAt = B.sourceToComp(placement, W2, H2, W2 / 2 + a[0], H2 / 2 + a[1]);
    check(`source <-> comp placement == the renderer's quad formula (rotation, flipped non-uniform scale, anchor): ${worst.toExponential(1)} px, inverse ${worstInv.toExponential(1)} px; the anchor sits on position (${anchorAt.map((v) => v.toFixed(6)).join(', ')})`, () => {
      assert.ok(worst < 1e-9 && worstInv < 1e-9);
      assert.ok(Math.abs(anchorAt[0] - P[0]) < 1e-9 && Math.abs(anchorAt[1] - P[1]) < 1e-9);
      assert.equal(B.compToSource({ ...placement, scaleX: 0 }, W2, H2, 1, 1), null);
    });
  }
  {
    const views = [
      { frame: 10, position: 40, shown: 40, blended: false },
      { frame: 11, position: 40.4, shown: 40, blended: true },
      { frame: 12, position: 43, shown: 43, blended: false },
      { frame: 13, position: 38.5, shown: 38, blended: true },
    ];
    const span = B.trackSourceSpan(views, 0, 1000);
    const pts = new Map([[38, { x: 0, y: 0, confidence: 0.9 }], [39, { x: 10, y: 20, confidence: 0.95 }], [40, { x: 20, y: 40, confidence: 1 }], [41, { x: 30, y: 60, confidence: 0.8 }]]);
    const at = (f) => pts.get(f) ?? null;
    const mid = B.sourcePointAt(views[1], at);
    const half = B.sourcePointAt(views[3], at);
    check(`source span + blended sampling: span ${span.lo}-${span.hi} (ref ${span.ref}); position 40.4 blends frames 40 / 41 -> (${mid.x.toFixed(2)}, ${mid.y.toFixed(2)}); an untracked neighbour gives null`, () => {
      assert.deepEqual(span, { ref: 40, lo: 38, hi: 43 });
      assert.ok(Math.abs(mid.x - 24) < 1e-9 && Math.abs(mid.y - 48) < 1e-9 && mid.confidence === 0.8);
      assert.ok(Math.abs(half.x - 5) < 1e-9 && Math.abs(half.y - 10) < 1e-9);
      assert.equal(B.sourcePointAt(views[2], at), null);
      assert.equal(B.sourcePointAt({ frame: 0, position: 41.5, shown: 41, blended: true }, at), null);
      assert.deepEqual(B.trackSourceSpan([{ frame: 0, position: 5, shown: 5, blended: false }], 0, 3), { ref: 3, lo: 3, hi: 3 });
    });
  }
  {
    // One point: offset modes, lost frames skipped, frame order.
    const a = [
      { frame: 20, x: 100, y: 200, ok: true, confidence: 1 },
      { frame: 21, x: 103, y: 198, ok: true, confidence: 0.9 },
      { frame: 22, x: 0, y: 0, ok: false, confidence: 0 },
      { frame: 23, x: 109, y: 194, ok: true, confidence: 0.95 },
    ];
    const pose = { position: [300, 50], rotation: 10, scale: [2, 2] };
    const keep = B.buildTrackKeys(a, null, 0, pose);
    const snap = B.buildTrackKeys(a, null, 0, pose, { offset: 'none' });
    const off = B.buildTrackKeys(a, null, 0, pose, { offset: [5, -5] });
    const back = B.buildTrackKeys(a.slice().reverse(), null, 3, pose);
    check(`one-point keys: "keep" moves the target with the point from where it is (${JSON.stringify(keep.position.map((k) => k.value))}), "none" snaps it on, [dx, dy] offsets it; lost frame 22 skipped; backward samples key in frame order`, () => {
      assert.deepEqual(keep.position.map((k) => k.frame), [20, 21, 23]);
      assert.deepEqual(keep.position.map((k) => k.value), [[300, 50], [303, 48], [309, 44]]);
      assert.ok(keep.position.every((k) => k.ease === 'linear'));
      assert.deepEqual([keep.keyed, keep.skipped, keep.rotation, keep.scale], [3, 1, undefined, undefined]);
      assert.deepEqual(snap.position.map((k) => k.value), [[100, 200], [103, 198], [109, 194]]);
      assert.deepEqual(off.position[2].value, [114, 189]);
      assert.deepEqual(back.position.map((k) => k.frame), [20, 21, 23]);
      assert.deepEqual(back.position.map((k) => k.value), keep.position.map((k) => k.value));
      assert.throws(() => B.buildTrackKeys([{ ...a[0], ok: false }], null, 0, pose), /reference frame is not tracked/);
    });
  }
  {
    // Two points: a rig rotating 3 x 120 degrees (crosses +-180) and scaling; the target keeps its offset rigidly.
    const n = 13;
    const A = [], Bt = [];
    const centre = [500, 400];
    for (let i = 0; i < n; i++) {
      const ang = (i * 30) * Math.PI / 180, s = 1 + 0.05 * i;
      const pa = [centre[0] + 40 * i + s * 60 * Math.cos(ang), centre[1] + s * 60 * Math.sin(ang)];
      const pb = [centre[0] + 40 * i - s * 60 * Math.cos(ang), centre[1] - s * 60 * Math.sin(ang)];
      A.push({ frame: 100 + i, x: pa[0], y: pa[1], ok: i !== 5, confidence: 1 });
      Bt.push({ frame: 100 + i, x: pb[0], y: pb[1], ok: true, confidence: 1 });
    }
    const pose = { position: [560 + 20, 400 + 30], rotation: 15, scale: [0.5, 0.8] };
    const k = B.buildTrackKeys(A, Bt, 0, pose, { rotation: true, scale: true });
    const rot = k.rotation.map((q) => q.value);
    // Expected: the target point (centre + (80, 30)) carried rigidly: p(i) = centre_i + s R (target - centre_0).
    let worst = 0;
    k.position.forEach((q) => {
      const i = q.frame - 100, ang = (i * 30) * Math.PI / 180, s = 1 + 0.05 * i;
      const d = [pose.position[0] - centre[0], pose.position[1] - centre[1]];
      const exp = [centre[0] + 40 * i + s * (d[0] * Math.cos(ang) - d[1] * Math.sin(ang)), centre[1] + s * (d[0] * Math.sin(ang) + d[1] * Math.cos(ang))];
      worst = Math.max(worst, Math.hypot(q.value[0] - exp[0], q.value[1] - exp[1]));
    });
    const posOnly = B.buildTrackKeys(A, Bt, 0, pose);
    check(`two points: rotation unwrapped through +-180 (${rot.slice(-3).map((v) => v.toFixed(1)).join(', ')} deg), uniform scale ${k.scale[k.scale.length - 1].value.map((v) => v.toFixed(3)).join(' x ')}, the target carried rigidly (${worst.toExponential(1)} px); frame 105 lost on one point -> skipped; without rotation / scale only position`, () => {
      assert.ok(worst < 1e-9);
      assert.deepEqual(k.rotation.map((q) => q.frame), k.position.map((q) => q.frame));
      assert.ok(!k.position.some((q) => q.frame === 105) && k.skipped === 1);
      k.rotation.forEach((q) => assert.ok(Math.abs(q.value - (15 + (q.frame - 100) * 30)) < 1e-9, `frame ${q.frame}: ${q.value}`));
      const last = k.scale[k.scale.length - 1].value;
      assert.ok(Math.abs(last[0] - 0.5 * 1.6) < 1e-9 && Math.abs(last[1] - 0.8 * 1.6) < 1e-9);
      assert.equal(posOnly.rotation, undefined);
      assert.ok(Math.abs(posOnly.position[1].value[0] - (A[1].x + pose.position[0] - A[0].x)) < 1e-9);
    });
    assert.ok(Math.abs(B.unwrapDegrees(170, -175) - 185) < 1e-9 && Math.abs(B.unwrapDegrees(-170, 175) + 185) < 1e-9);
  }
  {
    // Parent space: a target parented to a rotated / scaled / moving controller.
    const parentAt = (f) => B.composeChain({ x: 10, y: 20, rotation: 0, scaleX: 1, scaleY: 1 }, { x: 200 + f, y: 100, rotation: 30 + f, scaleX: 2, scaleY: 0.5 });
    const p = [123.4, -56.7];
    const round = B.chainToComp(parentAt(3), B.compToChain(parentAt(3), p));
    const a = [{ frame: 0, x: 400, y: 300, ok: true, confidence: 1 }, { frame: 1, x: 410, y: 305, ok: true, confidence: 1 }];
    const local = B.buildTrackKeys(a, null, 0, { position: [400, 300], rotation: 0, scale: [1, 1] }, { toLocal: (f, q) => B.compToChain(parentAt(f), q) });
    const comp1 = B.chainToComp(parentAt(1), local.position[1].value);
    check(`parent space: comp -> parent-local -> comp round trip ${Math.hypot(round[0] - p[0], round[1] - p[1]).toExponential(1)} px; keys written in the parent's space land on the track in comp (${comp1.map((v) => v.toFixed(6)).join(', ')})`, () => {
      assert.ok(Math.hypot(round[0] - p[0], round[1] - p[1]) < 1e-9);
      assert.ok(Math.abs(comp1[0] - 410) < 1e-9 && Math.abs(comp1[1] - 305) < 1e-9);
    });
  }
  {
    const existing = [{ frame: 0, v: 'a' }, { frame: 10, v: 'b' }, { frame: 15, v: 'c' }, { frame: 40, v: 'd' }];
    const merged = B.mergeKeysInRange(existing, [{ frame: 12, v: 'x' }, { frame: 13, v: 'y' }, { frame: 20, v: 'z' }]);
    const ranges = B.lostRanges([{ frame: 5, ok: false }, { frame: 1, ok: true }, { frame: 3, ok: false }, { frame: 4, ok: false }, { frame: 9, ok: false }, { frame: 2, ok: true }]);
    check(`keys merged into a property: existing keys inside the tracked range replaced, outside kept (${merged.map((k) => k.v).join('')}); lost ranges ${JSON.stringify(ranges)}`, () => {
      assert.deepEqual(merged.map((k) => k.v), ['a', 'b', 'x', 'y', 'z', 'd']);
      assert.deepEqual(ranges, [[3, 5], [9, 9]]);
      assert.deepEqual(B.mergeKeysInRange(existing, []).map((k) => k.v), ['a', 'b', 'c', 'd']);
    });
    // matchMove's twoPointTransform is what the rotation / scale ride on.
    const t = M.twoPointTransform([0, 0], [10, 0], [5, 5], [5, 25]);
    assert.ok(Math.abs(t.rotation - 90) < 1e-9 && Math.abs(t.scale - 2) < 1e-9);
  }

  console.log(`\nverify:tracker - ${passed} checks passed`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
