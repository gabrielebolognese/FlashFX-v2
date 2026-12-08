// Acceptance harness for the B92 Impact Shake keyframe assistant (src/core/impactShake.ts).
// Bundles the pure module + the shared keyframe evaluator (src/core/keyframeEval.ts, the curve the
// renderer draws) and asserts with node:assert: presets / clamps, decay envelope, determinism, recoil
// direction, frequency, additive over existing keys (exact outside the window, also between frames,
// across linear / hold / bezier / named-ease / spatial / separated / 0- and 1-key curves), settles
// exactly to rest, camera handling, purity.
//   node scripts/verify-impact-shake.mjs   (or: npm run verify:impact-shake)

import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'impact-shake-verify-'));
let passed = 0;
function check(name, fn) { fn(); passed++; console.log(`  ok ${name}`); }

const kf = (frame, value, extra = {}) => ({ frame, value, interpolation: 'linear', handleIn: [0, 0], handleOut: [0, 0], ...extra });
const vecProp = (keyframes, def = [0, 0], extra = {}) => ({ id: 'p', name: 'Position', valueType: 'vec2', defaultValue: def, keyframes, ...extra });
const numProp = (keyframes, def = 0) => ({ id: 'r', name: 'Rotation', valueType: 'number', defaultValue: def, keyframes });
const deepFreeze = (o) => { if (o && typeof o === 'object') { Object.freeze(o); for (const v of Object.values(o)) deepFreeze(v); } return o; };

try {
  const outfile = join(tmp, 'impactShake.mjs');
  await build({
    stdin: {
      contents: "export * from './src/core/impactShake.ts'; export { evaluateKeyframed } from './src/core/keyframeEval.ts';",
      resolveDir: process.cwd(), loader: 'ts', sourcefile: 'entry.ts',
    },
    bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent',
  });
  const M = await import(pathToFileURL(outfile).href);
  const { resolveImpactShake, impactShakeAt, bakeAdditive, shakePosition, shakeNumberAdd, shakeMultiply, applyImpactShakeToLayer, evaluateKeyframed, IMPACT_SHAKE_PRESETS } = M;
  const CTX = { fps: 30, compWidth: 1080, compHeight: 1920 };
  const R = (opts, ctx = CTX) => resolveImpactShake(opts, ctx);
  const asV = (v) => (typeof v === 'number' ? [v, v] : v);

  // Evaluate the original vs the shaken property; within the window the result must be base + offset on
  // every frame, outside it identical to the original (also at fractional frames).
  function assertAdditive(orig, shaken, r, pick, opts = {}) {
    const lo = opts.lo ?? r.restFrame, hi = opts.hi ?? r.endFrame;
    const from = opts.from ?? lo - 40, to = opts.to ?? hi + 40;
    for (let f = from; f <= to; f++) {
      const b = asV(evaluateKeyframed(orig, f)), s = asV(evaluateKeyframed(shaken, f));
      const o = pick(impactShakeAt(r, f), b);
      assert.ok(Math.abs(s[0] - o[0]) < 1e-9 && Math.abs(s[1] - o[1]) < 1e-9, `frame ${f}: ${s} != base + shake ${o}`);
    }
    for (let f = from; f < to; f += 0.37) {
      if (f > lo && f < hi) continue;
      const b = asV(evaluateKeyframed(orig, f)), s = asV(evaluateKeyframed(shaken, f));
      assert.ok(Math.abs(s[0] - b[0]) < 1e-9 && Math.abs(s[1] - b[1]) < 1e-9, `outside the window at ${f.toFixed(2)}: ${s} != ${b}`);
    }
  }
  const addPos = (s, b) => [b[0] + s.dx, b[1] + s.dy];

  // ---- presets, options, clamps ----
  check('presets resolve; light < medium < heavy in size and length', () => {
    const l = R({ startFrame: 10, preset: 'light' }), m = R({ startFrame: 10, preset: 'medium' }), h = R({ startFrame: 10, preset: 'heavy' });
    for (const k of ['amplitude', 'rotation', 'recoil', 'durationFrames', 'halfLife']) assert.ok(l[k] < m[k] && m[k] < h[k], k);
    assert.equal(m.amplitude, IMPACT_SHAKE_PRESETS.medium.amplitude * 1080, 'amplitude scales with the comp short side');
    assert.equal(m.durationFrames, Math.round(IMPACT_SHAKE_PRESETS.medium.durationSec * 30));
    assert.equal(m.restFrame, 9); assert.equal(m.endFrame, 10 + m.durationFrames);
    assert.equal(R({ startFrame: 10 }).preset, 'medium', 'default preset');
    assert.equal(R({ startFrame: 10, preset: 'nope' }).preset, 'medium', 'unknown preset falls back');
  });
  check('explicit options override the preset; strength scales the amounts only', () => {
    const r = R({ startFrame: 4.6, preset: 'heavy', amplitude: 10, recoil: 30, rotation: 2, scalePunch: 0.1, durationFrames: 20, halfLife: 5, frequency: 9, direction: -90, strength: 1.5, seed: 7 });
    assert.equal(r.startFrame, 5, 'start rounded to a frame');
    assert.equal(r.amplitude, 15); assert.equal(r.recoil, 45); assert.equal(r.rotation, 3); assert.ok(Math.abs(r.scalePunch - 0.15) < 1e-12);
    assert.equal(r.durationFrames, 20); assert.equal(r.halfLife, 5); assert.equal(r.frequency, 9); assert.equal(r.direction, 270); assert.equal(r.seed, 7);
  });
  check('clamps: frequency <= fps / 2, duration >= 2, half-life >= 0.5; bad input -> null', () => {
    const r = R({ startFrame: 0, frequency: 500, durationFrames: 0, halfLife: 0 });
    assert.equal(r.frequency, 15); assert.equal(r.durationFrames, 2); assert.equal(r.halfLife, 0.5);
    assert.equal(R({ startFrame: NaN }), null);
    assert.equal(R({}), null);
    assert.equal(R({ startFrame: 0 }, { fps: 0, compWidth: 100, compHeight: 100 }), null);
  });

  // ---- the signal ----
  check('rest before the hit and from the end frame on; kicked on the hit frame', () => {
    const r = R({ startFrame: 30, preset: 'medium' });
    for (const f of [-5, 0, 29, 29.99, r.endFrame, r.endFrame + 0.5, r.endFrame + 100]) assert.deepEqual(impactShakeAt(r, f), { dx: 0, dy: 0, rotation: 0, scale: 1 }, `frame ${f}`);
    const s = impactShakeAt(r, 30);
    assert.ok(Math.hypot(s.dx, s.dy) > r.recoil * 0.3 && s.scale > 1, 'displaced + punched on the hit frame');
  });
  check('decay envelope: |offset| <= amplitude x 2^(-t / halfLife), peaks shrink third by third', () => {
    const r = R({ startFrame: 0, durationFrames: 60, halfLife: 12, recoil: 0, rotation: 0, scalePunch: 0, amplitude: 50, frequency: 6, seed: 3 });
    const peak = [0, 0, 0];
    for (let f = 0; f < 60; f++) {
      const s = impactShakeAt(r, f);
      const bound = 50 * Math.pow(2, -f / 12) + 1e-9;
      assert.ok(Math.abs(s.dx) <= bound && Math.abs(s.dy) <= bound, `frame ${f} exceeds the envelope`);
      const third = Math.floor(f / 20);
      peak[third] = Math.max(peak[third], Math.abs(s.dx), Math.abs(s.dy));
    }
    assert.ok(peak[0] > peak[1] && peak[1] > peak[2], `peaks ${peak.map((p) => p.toFixed(2))}`);
    // The taper drives it to exactly 0 at the end even with a long half-life.
    const slow = R({ startFrame: 0, durationFrames: 20, halfLife: 1000, recoil: 10, amplitude: 10, rotation: 1, scalePunch: 0.1 });
    const last = impactShakeAt(slow, 19.999);
    assert.ok(Math.abs(last.dx) < 1e-4 && Math.abs(last.dy) < 1e-4 && Math.abs(last.rotation) < 1e-4 && Math.abs(last.scale - 1) < 1e-4, 'tapers to 0 at the end');
  });
  check('determinism: same options -> identical samples and keys; another seed -> different', () => {
    const o = { startFrame: 12, preset: 'heavy', seed: 42 };
    const a = R(o), b = R(o);
    const fs = Array.from({ length: 40 }, (_, i) => 10 + i * 0.5);
    assert.deepEqual(fs.map((f) => impactShakeAt(a, f)), fs.map((f) => impactShakeAt(b, f)));
    const p = vecProp([kf(0, [100, 100]), kf(60, [400, 200])]);
    assert.deepEqual(shakePosition(p, a), shakePosition(p, b));
    const c = R({ ...o, seed: 43 });
    assert.notDeepEqual(fs.map((f) => impactShakeAt(a, f)), fs.map((f) => impactShakeAt(c, f)));
  });
  check('frame purity: sampling order does not matter', () => {
    const r = R({ startFrame: 5, preset: 'medium', seed: 9 });
    const fs = Array.from({ length: 30 }, (_, i) => 5 + i * 0.7);
    const fwd = new Map(fs.map((f) => [f, impactShakeAt(r, f)]));
    for (const f of [...fs].reverse()) assert.deepEqual(impactShakeAt(r, f), fwd.get(f));
  });
  check('X, Y and rotation are independent streams', () => {
    const r = R({ startFrame: 0, durationFrames: 90, halfLife: 1e6, recoil: 0, amplitude: 1, rotation: 1, frequency: 4, seed: 5 });
    const xs = [], ys = [], rs = [];
    for (let f = 0; f < 45; f++) { const s = impactShakeAt(r, f); xs.push(s.dx); ys.push(s.dy); rs.push(s.rotation); }
    const corr = (a, b) => { const ma = a.reduce((x, y) => x + y) / a.length, mb = b.reduce((x, y) => x + y) / b.length; let n = 0, da = 0, db = 0; for (let i = 0; i < a.length; i++) { n += (a[i] - ma) * (b[i] - mb); da += (a[i] - ma) ** 2; db += (b[i] - mb) ** 2; } return n / Math.sqrt(da * db); };
    assert.ok(Math.abs(corr(xs, ys)) < 0.9 && Math.abs(corr(xs, rs)) < 0.9 && Math.abs(corr(ys, rs)) < 0.9, 'streams not in lockstep');
  });
  check('frequency: one zero crossing per half cycle', () => {
    const r = R({ startFrame: 0, durationFrames: 60, halfLife: 1e6, recoil: 0, amplitude: 10, rotation: 0, frequency: 10, seed: 11 }, { fps: 60, compWidth: 1080, compHeight: 1080 });
    let crossings = 0, prev = impactShakeAt(r, 0).dx;
    for (let f = 0.25; f < 33; f += 0.25) { const v = impactShakeAt(r, f).dx; if (Math.sign(v) !== Math.sign(prev) && v !== 0) crossings++; prev = v; }
    // 33 frames at 60 fps = 0.55 s at 10 Hz = 11 crossings (+-1 for the phase at the ends); the taper keeps the sign.
    assert.ok(crossings >= 10 && crossings <= 12, `crossings ${crossings}`);
  });
  check('recoil direction: the kick goes the requested way on the first frames', () => {
    const pure = R({ startFrame: 0, preset: 'medium', amplitude: 0, rotation: 0, direction: 180 });
    for (let f = 0; f < pure.durationFrames - 1; f++) { const s = impactShakeAt(pure, f); assert.ok(s.dx < 0 && Math.abs(s.dy) < 1e-9, `frame ${f}`); }
    assert.ok(Math.abs(impactShakeAt(pure, 0).dx + pure.recoil) < 1e-9, 'full kick on the hit frame');
    const down = impactShakeAt(R({ startFrame: 0, amplitude: 0, recoil: 20, direction: 90 }), 0);
    assert.ok(down.dy > 19.99 && Math.abs(down.dx) < 1e-9, 'direction 90 = down (Y-down comp)');
    // With the preset noise on, the hit frame still kicks the right way for every seed (recoil > amplitude).
    for (let seed = 0; seed < 200; seed++) {
      assert.ok(impactShakeAt(R({ startFrame: 0, preset: 'medium', seed }), 0).dx < 0, `seed ${seed} right-to-left`);
      assert.ok(impactShakeAt(R({ startFrame: 0, preset: 'heavy', direction: 270, seed }), 0).dy < 0, `seed ${seed} upward`);
    }
  });

  // ---- additive bake ----
  const r20 = R({ startFrame: 20, durationFrames: 18, preset: 'heavy', seed: 2 });
  check('additive on a linear segment: exact outside the window, base + shake inside, keys kept', () => {
    const orig = vecProp([kf(0, [100, 100]), kf(100, [900, 500])]);
    const out = shakePosition(orig, r20);
    assertAdditive(orig, out, r20, addPos, { from: -10, to: 110 });
    assert.equal(out.keyframes[0], orig.keyframes[0], 'key before the window untouched');
    assert.equal(out.keyframes[out.keyframes.length - 1], orig.keyframes[1], 'key after the window untouched');
    assert.equal(out.keyframes.length, 2 + (r20.endFrame - r20.restFrame + 1), 'one key per frame across the window');
  });
  check('additive on a hold segment: the hold before and after the window survives (incl. the jump)', () => {
    const orig = vecProp([kf(0, [50, 50], { interpolation: 'hold' }), kf(80, [700, 300]), kf(120, [0, 0])]);
    const out = shakePosition(orig, r20);
    assertAdditive(orig, out, r20, addPos, { from: -5, to: 130 });
    assert.equal(out.keyframes.find((k) => k.frame === r20.endFrame).interpolation, 'hold', 'end key continues the hold');
  });
  check('additive on a bezier / named-ease segment: the whole segment is resampled, outside untouched', () => {
    const orig = vecProp([kf(-30, [0, 0]), kf(10, [100, 100], { interpolation: 'bezier', handleOut: [0.6, 0], handleIn: [0.2, 1] }), kf(50, [600, 300], { easing: 'easeOutElastic' }), kf(90, [200, 800]), kf(130, [0, 0])]);
    const out = shakePosition(orig, r20);
    // rest 19 sits in the bezier segment 10..50 and end 38 too: the bake spans 10..50 exactly.
    assertAdditive(orig, out, r20, addPos, { lo: 10, hi: 50, from: -40, to: 140 });
    const bakedFrames = out.keyframes.map((k) => k.frame).filter((f) => f >= 10 && f <= 50);
    assert.equal(bakedFrames.length, 41, 'per-frame keys 10..50');
    const k50 = out.keyframes.find((k) => k.frame === 50);
    assert.equal(k50.easing, 'easeOutElastic', 'the window-end key keeps its outgoing named ease');
    const k10 = out.keyframes.find((k) => k.frame === 10);
    assert.deepEqual(k10.handleIn, [0.2, 1], 'the window-start key keeps its incoming handle');
    assert.equal(k10.interpolation, 'linear');
  });
  check('additive on a curved (spatial) motion path: resampled whole, no loops outside', () => {
    const orig = vecProp([kf(0, [0, 0], { spatialOut: [200, 0] }), kf(60, [400, 400], { spatialIn: [0, -200], spatialOut: [0, 300] }), kf(100, [0, 800], { spatialIn: [300, 0] })]);
    const out = shakePosition(orig, r20);
    assertAdditive(orig, out, r20, addPos, { lo: 0, hi: 60, from: -10, to: 110 });
    const k60 = out.keyframes.find((k) => k.frame === 60);
    assert.deepEqual(k60.spatialOut, [0, 300], 'outgoing spatial tangent kept');
    assert.equal(k60.spatialIn, undefined, 'incoming spatial tangent dropped (that segment is baked)');
  });
  check('window boundaries on existing keys: their outer sides are preserved', () => {
    const orig = vecProp([kf(0, [0, 0], { interpolation: 'bezier', handleOut: [0.5, 0], handleIn: [0, 0] }), kf(r20.restFrame, [300, 100], { handleIn: [0.3, 1] }), kf(r20.endFrame, [500, 200], { interpolation: 'bezier', handleOut: [0.1, 0.9] }), kf(80, [0, 0], { handleIn: [0.7, 0.2] })]);
    const out = shakePosition(orig, r20);
    assertAdditive(orig, out, r20, addPos, { from: -10, to: 90 });
  });
  check('no keys: the bake holds the default before and after', () => {
    const orig = vecProp([], [540, 960]);
    const out = shakePosition(orig, r20);
    assertAdditive(orig, out, r20, addPos);
  });
  check('one key after the window: the default holds until it (no ramp into it)', () => {
    const orig = vecProp([kf(70, [100, 100], { spatialIn: [50, 50] })], [540, 960]);
    const out = shakePosition(orig, r20);
    assertAdditive(orig, out, r20, addPos, { from: 0, to: 90 });
    assert.equal(out.keyframes.find((k) => k.frame === 70).spatialIn, undefined, 'the unused tangent is dropped (no loop)');
  });
  check('one key before the window, and a last key with an unused outgoing tangent', () => {
    const orig = vecProp([kf(5, [100, 100], { spatialOut: [80, 0], easing: 'easeOutBack' })], [0, 0]);
    const out = shakePosition(orig, r20);
    assertAdditive(orig, out, r20, addPos, { from: 0, to: 70 });
  });
  check('separate dimensions: each axis keyed on its own list, exact outside', () => {
    const orig = vecProp([], [0, 0], { separated: true, keyframesX: [kf(0, 0), kf(60, 600, { easing: 'easeInOutCubic' }), kf(90, 300)], keyframesY: [kf(10, 500, { interpolation: 'hold' }), kf(70, 100)] });
    const out = shakePosition(orig, r20);
    assert.equal(out.keyframes.length, 0, 'the combined list stays unused');
    assertAdditive(orig, out, r20, addPos, { lo: 0, hi: 60, from: -10, to: 100 });
  });
  check('rotation adds, scale multiplies (a flipped layer stays flipped), settles exactly', () => {
    const rot = numProp([kf(0, 10), kf(100, 90)]);
    const out = shakeNumberAdd(rot, r20, (s) => s.rotation);
    assertAdditive(rot, out, r20, (s, b) => [b[0] + s.rotation, b[1] + s.rotation], { from: -10, to: 110 });
    const sc = vecProp([kf(0, [-1, 1]), kf(100, [-2, 2])], [1, 1]);
    const outS = shakeMultiply(sc, r20);
    assertAdditive(sc, outS, r20, (s, b) => [b[0] * s.scale, b[1] * s.scale], { from: -10, to: 110 });
    const atHit = evaluateKeyframed(outS, r20.startFrame);
    assert.ok(atHit[0] < -1 && atHit[1] > 1, 'punch grows |scale|, keeps the sign');
  });
  check('settles exactly to rest: from the end frame on the value is bit-identical to the original', () => {
    const orig = vecProp([kf(0, [123.456, 789.012]), kf(37, [3.3, 4.4], { easing: 'easeOutQuad' }), kf(200, [9, 9])]);
    const out = shakePosition(orig, r20);
    // end 38 falls in the eased segment 37..200, so that segment is resampled: every FRAME from the end on
    // is bit-identical (base + exactly 0), and past the segment every time is.
    for (let f = r20.endFrame; f <= 210; f++) assert.deepEqual(evaluateKeyframed(out, f), evaluateKeyframed(orig, f), `frame ${f}`);
    for (let f = 200; f < 210; f += 0.25) assert.deepEqual(evaluateKeyframed(out, f), evaluateKeyframed(orig, f), `frame ${f}`);
    // Before the hit the linear segment 0..37 is split at the rest key: equal up to float rounding.
    for (let f = -20; f <= r20.restFrame; f += 0.5) {
      const a = evaluateKeyframed(out, f), b = evaluateKeyframed(orig, f);
      assert.ok(Math.abs(a[0] - b[0]) < 1e-9 && Math.abs(a[1] - b[1]) < 1e-9, `frame ${f}`);
    }
    const kEnd = out.keyframes.find((k) => k.frame === r20.endFrame);
    assert.deepEqual(kEnd.value, evaluateKeyframed(orig, r20.endFrame), 'the end key IS the rest value');
  });
  check('bakeAdditive: keys sorted, unique frames, linear inside the window', () => {
    const keys = bakeAdditive([kf(50, 1), kf(-10, 0), kf(25, 3)], 19, 38, (f) => f);
    const fr = keys.map((k) => k.frame);
    assert.ok(fr.every((f, i) => i === 0 || f > fr[i - 1]), 'strictly increasing');
    assert.ok(keys.filter((k) => k.frame > 19 && k.frame < 38).every((k) => k.interpolation === 'linear' && !k.easing && !k.spatialIn && !k.spatialOut));
  });

  // ---- layers ----
  const posKeys = { id: 'tp', name: 'Position', valueType: 'vec2', defaultValue: [540, 960], keyframes: [] };
  const base = (type, extra = {}) => ({
    id: `L_${type}`, type, name: type, parentId: null, trackId: null, visible: true, locked: false, blendMode: 'normal', inPoint: 0, outPoint: 300,
    transform: { position: posKeys, rotation: numProp([]), scale: vecProp([], [1, 1]), anchorPoint: vecProp([], [0, 0]), opacity: numProp([], 1) },
    ...extra,
  });
  check('layer: position / rotation / scale keyed, the input is not mutated', () => {
    const layer = deepFreeze(base('shape'));
    const r = R({ startFrame: 10, preset: 'heavy' });
    const res = applyImpactShakeToLayer(layer, r);
    assert.deepEqual(res.channels, ['transform.position', 'transform.rotation', 'transform.scale']);
    assert.equal(res.skipped, undefined);
    assert.ok(res.layer.transform.position.keyframes.length > 10 && res.layer.transform.rotation.keyframes.length > 10 && res.layer.transform.scale.keyframes.length > 10);
    assert.equal(res.layer.transform.opacity, layer.transform.opacity, 'other channels untouched');
    const light = applyImpactShakeToLayer(layer, R({ startFrame: 10, preset: 'light' }));
    assert.deepEqual(light.channels, ['transform.position', 'transform.rotation'], 'light has no scale punch');
  });
  check('layer: precomp and group (camera null) take it like any layer', () => {
    const r = R({ startFrame: 10, preset: 'medium' });
    for (const t of ['precomp', 'group', 'video', 'text']) {
      const res = applyImpactShakeToLayer(base(t), r);
      assert.ok(res.channels.includes('transform.position'), t);
      const s = impactShakeAt(r, 10);
      const p = evaluateKeyframed(res.layer.transform.position, 10);
      assert.ok(Math.abs(p[0] - (540 + s.dx)) < 1e-9 && Math.abs(p[1] - (960 + s.dy)) < 1e-9, `${t} moves with the picture`);
    }
  });
  check('layer: a camera moves the opposite way (the picture kicks in `direction`) and punches its zoom', () => {
    const cam = base('camera', { camera: { zoom: numProp([], 1500) } });
    const r = R({ startFrame: 10, preset: 'heavy', direction: 180 });
    const res = applyImpactShakeToLayer(cam, r);
    assert.deepEqual(res.channels, ['transform.position', 'transform.rotation', 'camera.zoom']);
    const s = impactShakeAt(r, 10);
    const p = evaluateKeyframed(res.layer.transform.position, 10);
    assert.ok(Math.abs(p[0] - (540 - s.dx)) < 1e-9 && p[0] > 540, 'the eye moves right so the picture kicks left');
    assert.ok(Math.abs(evaluateKeyframed(res.layer.camera.zoom, 10) - 1500 * s.scale) < 1e-9 && s.scale > 1, 'zoom punch-in');
    assert.equal(res.layer.transform.scale, cam.transform.scale, 'camera transform scale untouched');
  });
  check('layer: audio / adjustment / all-zero amounts are skipped with a reason', () => {
    const r = R({ startFrame: 10 });
    for (const t of ['audio', 'adjustment']) { const res = applyImpactShakeToLayer(base(t), r); assert.ok(res.skipped && res.channels.length === 0 && res.layer.type === t, t); }
    const zero = applyImpactShakeToLayer(base('shape'), R({ startFrame: 10, strength: 0 }));
    assert.ok(zero.skipped && zero.channels.length === 0);
  });

  console.log(`\nverify:impact-shake - ${passed} checks passed`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
