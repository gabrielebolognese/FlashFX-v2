// Acceptance harness for the B93 SFX synth (src/core/audio/sfxSynth.ts). Bundles the real TS with the
// installed esbuild and asserts with node:assert: option resolution (presets, clamps, errors),
// determinism + seed sensitivity, exact lengths, peak / RMS normalisation, envelope shapes per kind
// (boom decays and sweeps down, riser swells + rises in pitch, whoosh peaks at peakAt, impact is front-
// loaded, room tone is steady), whoosh pan direction, reverse tail ramps up into its end (synthetic and
// from a source clip), hit alignment to frame boundaries, purity (no Math.random / Date).
//   node scripts/verify-sfx-synth.mjs   (or: npm run verify:sfx-synth)

import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'sfx-synth-verify-'));
let passed = 0;
function check(name, fn) { fn(); passed++; console.log(`  ok ${name}`); }

const rms = (a, from = 0, to = a.length) => { let s = 0; for (let i = from; i < to; i++) s += a[i] * a[i]; return Math.sqrt(s / Math.max(1, to - from)); };
const peak = (a) => { let p = 0; for (let i = 0; i < a.length; i++) p = Math.max(p, Math.abs(a[i])); return p; };
const db = (x) => 20 * Math.log10(x);
/** Zero crossings per second in [from, to). */
const zcr = (a, sr, from, to) => { let z = 0; for (let i = from + 1; i < to; i++) if ((a[i - 1] < 0) !== (a[i] < 0)) z++; return (z * sr) / (to - from); };
/** RMS of `parts` equal windows. */
const windows = (a, parts) => { const w = Math.floor(a.length / parts); return Array.from({ length: parts }, (_, i) => rms(a, i * w, (i + 1) * w)); };

try {
  const outfile = join(tmp, 'sfx.mjs');
  await build({
    stdin: { contents: "export * from './src/core/audio/sfxSynth.ts';", resolveDir: process.cwd(), loader: 'ts', sourcefile: 'entry.ts' },
    bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent',
  });
  const M = await import(pathToFileURL(outfile).href);
  const { synthesizeSfx, resolveSfx, alignHitToFrame, placementForHit, SFX_KINDS, SFX_PRESETS, SFX_SAMPLE_RATE, sfxLabel } = M;
  const SR = SFX_SAMPLE_RATE;

  check('resolveSfx: defaults, presets, explicit overrides, clamps and errors', () => {
    const b = resolveSfx({ kind: 'boom' });
    assert.equal(b.preset, 'sub');
    assert.equal(b.lengthSec, 1.6);
    const c = resolveSfx({ kind: 'boom', preset: 'cinematic', decaySec: 0.5 });
    assert.equal(c.lengthSec, 2.6, 'preset fills the length');
    assert.equal(c.decaySec, 0.5, 'explicit knob overrides the preset');
    assert.equal(resolveSfx({ kind: 'whoosh', pan: 5 }).pan, 1, 'pan clamps to 1');
    assert.equal(resolveSfx({ kind: 'riser', lengthSec: 999 }).lengthSec, 30, 'length clamps to 30 s');
    assert.throws(() => resolveSfx({ kind: 'laser' }), /unknown sound kind/);
    assert.throws(() => resolveSfx({ kind: 'boom', preset: 'nope' }), /unknown boom preset/);
    assert.throws(() => resolveSfx({ kind: 'boom', startHz: 'x' }), /must be a number/);
    for (const k of SFX_KINDS) assert.ok(Object.keys(SFX_PRESETS[k]).length >= 3, `${k} has presets`);
    assert.equal(sfxLabel(c), 'Boom (cinematic)');
  });

  check('every kind and preset: deterministic, exact length, finite, normalised (peak or RMS)', () => {
    for (const kind of SFX_KINDS) {
      for (const preset of Object.keys(SFX_PRESETS[kind])) {
        const a = synthesizeSfx({ kind, preset, seed: 7 });
        const b = synthesizeSfx({ kind, preset, seed: 7 });
        assert.equal(a.channels.length, 2);
        assert.equal(a.channels[0].length, Math.round(a.params.lengthSec * SR), `${kind}/${preset} length`);
        assert.equal(a.channels[0].length, a.channels[1].length);
        assert.deepEqual(a.channels[0], b.channels[0], `${kind}/${preset} deterministic (L)`);
        assert.deepEqual(a.channels[1], b.channels[1], `${kind}/${preset} deterministic (R)`);
        for (const ch of a.channels) for (let i = 0; i < ch.length; i++) assert.ok(Number.isFinite(ch[i]), `${kind}/${preset} finite`);
        if (kind === 'roomTone') {
          const level = db(Math.sqrt((rms(a.channels[0]) ** 2 + rms(a.channels[1]) ** 2) / 2));
          assert.ok(Math.abs(level - a.params.levelDb) < 0.05, `${kind}/${preset} RMS ${level.toFixed(2)} vs ${a.params.levelDb}`);
        } else {
          const p = Math.max(peak(a.channels[0]), peak(a.channels[1]));
          assert.ok(Math.abs(db(p) - a.params.peakDb) < 0.01, `${kind}/${preset} peak ${db(p).toFixed(2)} vs ${a.params.peakDb}`);
        }
      }
    }
  });

  check('seed changes the noise; a different seed is a different sound', () => {
    for (const kind of ['whoosh', 'impact', 'roomTone', 'riser', 'reverseTail']) {
      const a = synthesizeSfx({ kind, seed: 1 }).channels[0];
      const b = synthesizeSfx({ kind, seed: 2 }).channels[0];
      let diff = 0; for (let i = 0; i < a.length; i++) diff += Math.abs(a[i] - b[i]);
      assert.ok(diff / a.length > 1e-4, `${kind}: seeds 1 and 2 differ (${diff / a.length})`);
    }
  });

  check('boom: hit at 0, attack within 10 ms, exponential decay, pitch sweeps down to endHz', () => {
    const s = synthesizeSfx({ kind: 'boom', click: 0, drive: 0 });
    const L = s.channels[0];
    assert.equal(s.hitSec, 0);
    let pi = 0; for (let i = 0; i < L.length; i++) if (Math.abs(L[i]) > Math.abs(L[pi])) pi = i;
    assert.ok(pi / SR < 0.012, `peak at ${(pi / SR * 1000).toFixed(1)} ms`);
    const early = rms(L, 0, Math.round(0.1 * SR)); const late = rms(L, Math.round(0.6 * SR), Math.round(0.7 * SR));
    assert.ok(late < early * 0.4, `decays (${late} vs ${early})`);
    const zEarly = zcr(L, SR, 0, Math.round(0.03 * SR)); const zLate = zcr(L, SR, Math.round(0.4 * SR), Math.round(0.8 * SR));
    assert.ok(zEarly > zLate * 1.5, `pitch falls (${zEarly.toFixed(0)} -> ${zLate.toFixed(0)} crossings/s)`);
    assert.ok(Math.abs(zLate / 2 - s.params.endHz) < 6, `settles near endHz (${(zLate / 2).toFixed(1)} Hz vs ${s.params.endHz})`);
    assert.ok(Math.abs(L[L.length - 1]) < 1e-3, 'tapers to silence');
  });

  check('riser: hit at its end, swells across the length, tone rises in pitch', () => {
    const s = synthesizeSfx({ kind: 'riser', noise: 0 });
    const L = s.channels[0];
    assert.ok(Math.abs(s.hitSec - s.durationSec) < 1e-12, 'hit = end');
    const w = windows(L, 5);
    for (let i = 1; i < w.length; i++) assert.ok(w[i] > w[i - 1], `window ${i} louder (${w.map((x) => x.toFixed(3))})`);
    const n = L.length;
    const zA = zcr(L, SR, Math.round(n * 0.3), Math.round(n * 0.4)); const zB = zcr(L, SR, Math.round(n * 0.85), Math.round(n * 0.95));
    assert.ok(zB > zA * 1.8, `pitch rises (${zA.toFixed(0)} -> ${zB.toFixed(0)})`);
  });

  check('whoosh: peaks at peakAt (hitSec), silent ends, pan +1 travels left to right, -1 right to left, 0 centred', () => {
    const s = synthesizeSfx({ kind: 'whoosh', pan: 1, peakAt: 0.6, lengthSec: 1 });
    const [L, R] = s.channels;
    const n = L.length;
    assert.ok(Math.abs(s.hitSec - 0.6 * (n - 1) / SR) < 1e-9, 'hitSec = peakAt x length');
    const w = windows(L.map((x, i) => Math.hypot(x, R[i])), 20);
    const maxI = w.indexOf(Math.max(...w));
    assert.ok(Math.abs((maxI + 0.5) / 20 - 0.6) <= 0.1, `envelope peaks near 0.6 (window ${maxI})`);
    assert.ok(w[0] < w[maxI] * 0.2 && w[19] < w[maxI] * 0.2, 'quiet at both ends');
    // Before the peak vs after it (it is centred AT the peak, where it passes the listener).
    const a = Math.round(n * 0.5), b = Math.round(n * 0.7);
    assert.ok(rms(L, 0, a) > rms(R, 0, a) * 1.5, `pan +1: starts left (${(rms(L, 0, a) / rms(R, 0, a)).toFixed(2)})`);
    assert.ok(rms(R, b, n) > rms(L, b, n) * 1.5, `pan +1: ends right (${(rms(R, b, n) / rms(L, b, n)).toFixed(2)})`);
    const m = synthesizeSfx({ kind: 'whoosh', pan: -1, peakAt: 0.6, lengthSec: 1 });
    assert.ok(rms(m.channels[1], 0, a) > rms(m.channels[0], 0, a) * 1.5, 'pan -1: starts right');
    assert.ok(rms(m.channels[0], b, n) > rms(m.channels[1], b, n) * 1.5, 'pan -1: ends left');
    const c = synthesizeSfx({ kind: 'whoosh', pan: 0 });
    const ratio = rms(c.channels[0]) / rms(c.channels[1]);
    assert.ok(Math.abs(ratio - 1) < 1e-6, `pan 0 is centred (${ratio})`);
  });

  check('impact: hit at 0, front-loaded (>90% of the energy in the first 120 ms), decays', () => {
    const s = synthesizeSfx({ kind: 'impact', thump: 0 });
    const L = s.channels[0];
    let total = 0, head = 0;
    for (let i = 0; i < L.length; i++) { total += L[i] * L[i]; if (i < 0.12 * SR) head += L[i] * L[i]; }
    assert.ok(head / total > 0.9, `front-loaded (${(head / total).toFixed(3)})`);
    assert.ok(rms(L, 0, Math.round(0.02 * SR)) > 10 * rms(L, Math.round(0.25 * SR), Math.round(0.3 * SR)));
  });

  check('room tone: steady level across the length (within 3 dB), quiet, low-passed (rumble darker than air)', () => {
    const s = synthesizeSfx({ kind: 'roomTone', lengthSec: 6 });
    const w = windows(s.channels[0].subarray(Math.round(0.2 * SR), s.channels[0].length - Math.round(0.2 * SR)), 6).map(db);
    assert.ok(Math.max(...w) - Math.min(...w) < 3, `steady (${w.map((x) => x.toFixed(1))})`);
    const air = synthesizeSfx({ kind: 'roomTone', preset: 'air' }).channels[0];
    const rumble = synthesizeSfx({ kind: 'roomTone', preset: 'rumble' }).channels[0];
    assert.ok(zcr(air, SR, 0, air.length) > 3 * zcr(rumble, SR, 0, rumble.length), 'rumble is darker than air');
    assert.ok(Math.abs(s.channels[0][0]) < 1e-9, 'fades in from silence');
  });

  check('reverse tail: hit at its end, ramps UP into the end (synthetic excitation)', () => {
    const s = synthesizeSfx({ kind: 'reverseTail' });
    const L = s.channels[0];
    assert.ok(Math.abs(s.hitSec - s.durationSec) < 1e-12);
    const w = windows(L, 8);
    for (let i = 3; i < 7; i++) assert.ok(w[i + 1] > w[i], `rising into the hit (${w.map((x) => x.toFixed(4))})`);
    assert.ok(w[7] > 4 * w[1], `last window much louder than the start (${w[7]} vs ${w[1]})`);
    const last = rms(L, L.length - Math.round(0.05 * SR) - Math.round(0.002 * SR), L.length - Math.round(0.002 * SR));
    assert.ok(last > 0.3 * Math.max(...w), 'loud right up to the hit (no pre-delay gap)');
  });

  check('reverse tail from a source clip: uses the source (differs from synthetic), any sample rate, still ramps up', () => {
    const srcRate = 44100;
    const src = new Float32Array(Math.round(0.4 * srcRate));
    for (let i = 0; i < src.length; i++) src[i] = Math.sin((2 * Math.PI * 330 * i) / srcRate) * Math.exp(-i / srcRate / 0.08);
    const a = synthesizeSfx({ kind: 'reverseTail' }, { channels: [src, src], sampleRate: srcRate });
    const b = synthesizeSfx({ kind: 'reverseTail' });
    let diff = 0; for (let i = 0; i < a.channels[0].length; i++) diff += Math.abs(a.channels[0][i] - b.channels[0][i]);
    assert.ok(diff / a.channels[0].length > 1e-3, 'source changes the tail');
    const w = windows(a.channels[0], 8);
    assert.ok(w[7] > 4 * w[1], `ramps up (${w.map((x) => x.toFixed(4))})`);
    const again = synthesizeSfx({ kind: 'reverseTail' }, { channels: [src], sampleRate: srcRate });
    assert.deepEqual(again.channels[0], a.channels[0], 'mono source == the same source as stereo, deterministic');
  });

  check('alignHitToFrame: the hit lands on an exact frame boundary (within half a sample) at 30 / 24 / 29.97 fps', () => {
    for (const kind of ['reverseTail', 'whoosh', 'riser', 'boom']) {
      for (const fps of [30, 24, 30000 / 1001, 60]) {
        const s = synthesizeSfx({ kind, lengthSec: 1.234 });
        const al = alignHitToFrame(s, fps);
        const hitSample = s.hitSec * SR + al.padSamples;
        const want = (al.hitFrames / fps) * SR;
        assert.ok(Math.abs(hitSample - want) <= 0.5 + 1e-6, `${kind} @ ${fps}: hit sample ${hitSample} vs frame boundary ${want}`);
        assert.equal(al.channels[0].length, s.channels[0].length + al.padSamples);
        if (al.padSamples > 0) assert.equal(al.channels[0][al.padSamples - 1], 0, 'padding is silence');
        assert.equal(al.channels[0][al.padSamples], s.channels[0][0]);
      }
    }
    const boom = alignHitToFrame(synthesizeSfx({ kind: 'boom' }), 30);
    assert.equal(boom.padSamples, 0);
    assert.equal(boom.hitFrames, 0);
  });

  check('placementForHit: clip start = hit frame - lead-in; near frame 0 the lead-in is skipped with startOffset', () => {
    assert.deepEqual(placementForHit(100, 54), { inPoint: 46, startOffset: 0 });
    assert.deepEqual(placementForHit(20, 54), { inPoint: 0, startOffset: 34 });
    assert.deepEqual(placementForHit(54, 54), { inPoint: 0, startOffset: 0 });
  });

  check('purity: no Math.random / Date in the synth source', () => {
    const src = readFileSync(join(process.cwd(), 'src/core/audio/sfxSynth.ts'), 'utf8').replace(/\/\/.*$/gm, '');
    assert.ok(!/Math\.random|Date\.now|new Date/.test(src));
  });

  console.log(`verify:sfx-synth - ${passed} checks passed`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
