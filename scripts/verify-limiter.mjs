// Acceptance harness for the B93 lookahead brickwall limiter (src/core/audio/limiter.ts), the one the
// export master runs offline (limitChannels) and the preview master runs in an AudioWorklet (the same
// createLookaheadLimiter, shipped by its source text). Bundles the real TS with esbuild and asserts:
// never exceeds the ceiling, the lookahead catches a single-sample transient (the gain is already down
// before it arrives, by the limiter not the safety clamp), transparent below the ceiling (bit-exact),
// release recovery, stereo link, latency, block streaming == offline, and the worklet path: the function
// rebuilt from its own toString() (also from a MINIFIED bundle) gives identical samples.
//   node scripts/verify-limiter.mjs   (or: npm run verify:limiter)

import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'limiter-verify-'));
let passed = 0;
function check(name, fn) { fn(); passed++; console.log(`  ok ${name}`); }

const SR = 48000;
/** Deterministic test noise (xorshift), [-1, 1). */
function noise(n, seed = 1, amp = 1) {
  let x = seed >>> 0 || 1;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; out[i] = ((x / 4294967296) * 2 - 1) * amp; }
  return out;
}
const maxAbs = (a) => { let m = 0; for (let i = 0; i < a.length; i++) m = Math.max(m, Math.abs(a[i])); return m; };

try {
  const entry = "export * from './src/core/audio/limiter.ts';";
  const outfile = join(tmp, 'limiter.mjs');
  await build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'ts', sourcefile: 'entry.ts' }, bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent' });
  const minfile = join(tmp, 'limiter.min.mjs');
  await build({ stdin: { contents: entry, resolveDir: process.cwd(), loader: 'ts', sourcefile: 'entry.ts' }, bundle: true, format: 'esm', platform: 'browser', target: 'es2020', minify: true, outfile: minfile, logLevel: 'silent' });
  const M = await import(pathToFileURL(outfile).href);
  const Mmin = await import(pathToFileURL(minfile).href);
  const { createLookaheadLimiter, limitChannels, ceilingLinear, lookaheadSamples, DEFAULT_LIMITER } = M;
  const CEIL = ceilingLinear(-1);

  check('defaults: -1 dBFS ceiling, 5 ms lookahead (240 samples at 48 kHz), latency = D - 1', () => {
    assert.equal(DEFAULT_LIMITER.ceilingDb, -1);
    assert.equal(DEFAULT_LIMITER.lookaheadMs, 5);
    assert.ok(Math.abs(CEIL - 0.891250938) < 1e-8);
    assert.equal(lookaheadSamples(5, SR), 240);
    assert.equal(createLookaheadLimiter(SR, CEIL, 240, 0.08).latency, 239);
    assert.equal(ceilingLinear(5), 1, 'ceiling clamps to 0 dBFS');
  });

  check('never exceeds the ceiling: loud noise (peaks 4.0) + isolated spikes, at -1 and -6 dBFS', () => {
    const L = noise(SR * 2, 3, 4); const R = noise(SR * 2, 9, 2.5);
    for (let i = 1000; i < L.length; i += 7919) { L[i] = 12; R[i + 3] = -9; }
    for (const db of [-1, -6, -0.1]) {
      const [oL, oR] = limitChannels([L, R], SR, { ceilingDb: db });
      const c = ceilingLinear(db);
      assert.ok(maxAbs(oL) <= c && maxAbs(oR) <= c, `peak ${Math.max(maxAbs(oL), maxAbs(oR))} > ceiling ${c} (${db} dBFS)`);
      assert.equal(oL.length, L.length);
    }
  });

  check('transparent below the ceiling: a -3 dBFS programme comes out bit-identical (time-aligned)', () => {
    const L = noise(SR, 5, 0.7); const R = noise(SR, 6, 0.65);
    const [oL, oR] = limitChannels([L, R], SR);
    assert.deepEqual(oL, L);
    assert.deepEqual(oR, R);
  });

  check('lookahead catches a single-sample transient: gain is down BEFORE it (by the limiter, not the clamp), back up after', () => {
    const n = SR;
    const L = new Float32Array(n); const R = new Float32Array(n);
    for (let i = 0; i < n; i++) { L[i] = R[i] = 0.3 * Math.sin((2 * Math.PI * 220 * i) / SR); }
    const k = 20000;
    L[k] = 3; R[k] = 3;
    const D = lookaheadSamples(5, SR);
    const lim = createLookaheadLimiter(SR, CEIL, D, 0.08);
    const oL = new Float32Array(n + lim.latency); const oR = new Float32Array(n + lim.latency);
    const gains = new Float64Array(n + lim.latency);
    const iL = new Float32Array(n + lim.latency); iL.set(L);
    const iR = new Float32Array(n + lim.latency); iR.set(R);
    for (let i = 0; i < n + lim.latency; i++) {
      lim.process(iL.subarray(i, i + 1), iR.subarray(i, i + 1), oL.subarray(i, i + 1), oR.subarray(i, i + 1), 1);
      gains[i] = lim.lastGain();
    }
    const lat = lim.latency;
    const gAt = (j) => gains[j + lat]; // gain applied to input sample j
    assert.ok(Math.abs(oL[k + lat]) <= CEIL, 'the spike is under the ceiling');
    assert.ok(3 * gAt(k) <= CEIL + 1e-6, `the GAIN alone brings the spike to the ceiling (${3 * gAt(k)})`);
    assert.ok(gAt(k - Math.floor(D / 2)) < 0.8, `gain already reducing half a window before the spike (${gAt(k - Math.floor(D / 2))})`);
    assert.ok(gAt(k - D - 2) > 0.999999, `no reduction more than one window early (${gAt(k - D - 2)})`);
    // Smooth attack: no gain step larger than a box-filter step.
    let maxStep = 0; for (let j = k - D; j <= k; j++) maxStep = Math.max(maxStep, Math.abs(gAt(j) - gAt(j - 1)));
    assert.ok(maxStep <= 1 / D + 1e-9, `attack is a smooth ramp (max step ${maxStep})`);
    // Release: recovers toward 1 (80 ms time constant).
    assert.ok(gAt(k + Math.round(0.4 * SR)) > 0.99, `recovered after 400 ms (${gAt(k + Math.round(0.4 * SR))})`);
    assert.ok(gAt(k + Math.round(0.02 * SR)) < 0.9, 'release is gradual, not instant');
    // The sine around it stays under the ceiling and below it is untouched far away.
    assert.ok(Math.abs(oL[100 + lat] - L[100]) < 1e-9);
  });

  check('stereo link: a spike on the left ducks the right channel by the same gain', () => {
    const n = 4000;
    const L = new Float32Array(n).fill(0.2); const R = new Float32Array(n).fill(0.2);
    L[2000] = 4;
    const [oL, oR] = limitChannels([L, R], SR);
    assert.ok(oR[2000] < 0.2 * 0.5, `right ducked with the left (${oR[2000]})`);
    assert.ok(Math.abs(oR[2000] / R[2000] - oL[2000] / L[2000]) < 1e-5, 'same gain on both channels');
    assert.ok(Math.abs(oL[1999] / L[1999] - oR[1999] / R[1999]) < 1e-5, 'and on the samples before it');
  });

  check('streaming in 128-sample blocks (the worklet) == offline limitChannels, shifted by the latency', () => {
    const L = noise(SR, 11, 2); const R = noise(SR, 12, 1.5);
    const [offL, offR] = limitChannels([L, R], SR);
    const D = lookaheadSamples(5, SR);
    const lim = createLookaheadLimiter(SR, CEIL, D, 0.08);
    const total = L.length + lim.latency;
    const iL = new Float32Array(total); iL.set(L);
    const iR = new Float32Array(total); iR.set(R);
    const oL = new Float32Array(total); const oR = new Float32Array(total);
    for (let i = 0; i < total; i += 128) {
      const m = Math.min(128, total - i);
      lim.process(iL.subarray(i, i + m), iR.subarray(i, i + m), oL.subarray(i, i + m), oR.subarray(i, i + m), m);
    }
    assert.deepEqual(oL.slice(lim.latency), offL);
    assert.deepEqual(oR.slice(lim.latency), offR);
  });

  check('worklet path: rebuilt from its own source text (also from a minified es2020 bundle) it gives identical samples', () => {
    const L = noise(20000, 21, 3); const R = noise(20000, 22, 3);
    const run = (factory) => {
      const lim = factory(SR, CEIL, 240, 0.08);
      const oL = new Float32Array(L.length); const oR = new Float32Array(R.length);
      lim.process(L, R, oL, oR, L.length);
      return [oL, oR];
    };
    const ref = run(createLookaheadLimiter);
    for (const fn of [createLookaheadLimiter, Mmin.createLookaheadLimiter]) {
      const src = fn.toString();
      assert.ok(!/__publicField|__name|require\(/.test(src), 'no bundler helpers in the shipped source');
      const rebuilt = new Function(`return (${src});`)();
      const got = run(rebuilt);
      assert.deepEqual(got[0], ref[0]);
      assert.deepEqual(got[1], ref[1]);
    }
  });

  check('setCeiling changes the ceiling live; mono input limits as dual-mono', () => {
    const lim = createLookaheadLimiter(SR, CEIL, 48, 0.05);
    const x = noise(8000, 31, 2);
    const o = new Float32Array(8000);
    lim.setCeiling(0.25);
    lim.process(x, x, o, new Float32Array(8000), 8000);
    assert.ok(maxAbs(o) <= 0.25);
    const [mono] = limitChannels([x], SR);
    assert.ok(maxAbs(mono) <= CEIL);
    assert.equal(limitChannels([x], SR).length, 1);
  });

  console.log(`verify:limiter - ${passed} checks passed`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
