// Acceptance harness for B93 video-audio sync (src/core/audio/videoAudio.ts): a video clip's audio follows
// the PICTURE's source time. Bundles the real plan + renderer AND the real core/interpolation.ts
// resolveFrame, and asserts with node:assert:
//  - the plan's source time at every comp frame lands in the same source frame the picture shows
//    (resolveFrame's ResolvedVideo.sourceFrame) for constant speed (0.5x / 1x / 2x / 6x, source fps != comp
//    fps, trimmed startOffset), reverse, and an animated Time Remap (speed ramp, freeze span, backwards);
//  - modes: native for forward constant speed in [0.25, 4], rendered for reverse / remap / extreme speed,
//    silent for a frozen clip;
//  - renderPlanAudio: clicks at known source times come out where the picture shows that source time
//    (within 1 output sample) at 2x, 0.5x, reversed and through a remap; frozen spans are silent; a hold
//    jump is a declicked cut; outside the source is silent; mono sources play on both channels.
//   node scripts/verify-video-audio.mjs   (or: npm run verify:video-audio)

import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'video-audio-verify-'));
let passed = 0;
function check(name, fn) { fn(); passed++; console.log(`  ok ${name}`); }

try {
  const outfile = join(tmp, 'bundle.mjs');
  await build({
    stdin: {
      contents: `
        export * from './src/core/audio/videoAudio.ts';
        export { resolveFrame, evaluateNumber } from './src/core/interpolation';
        export { createComposition, createVideoLayer, createKeyframe } from './src/core/factory';
        export { serializeDocument, deserializeDocument } from './src/project-system/services/serialization';
      `,
      resolveDir: process.cwd(), loader: 'ts', sourcefile: 'entry.ts',
    },
    bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent',
  });
  if (typeof globalThis.Worker === 'undefined') {
    globalThis.Worker = class { postMessage() {} terminate() {} addEventListener() {} removeEventListener() {} set onmessage(_v) {} set onerror(_v) {} };
  }
  const M = await import(pathToFileURL(outfile).href);
  const { videoAudioPlan, planSourceSecondsAt, renderPlanAudio, videoLayerAudioTiming, videoAudioPlanKey, resolveFrame, evaluateNumber, createComposition, createVideoLayer, createKeyframe, serializeDocument, deserializeDocument } = M;

  /** A comp with one video clip; `patch(video)` edits the clip. */
  function clip({ compFps = 30, srcFps = 25, srcDur = 20, inPoint = 12, outPoint = 132, startOffset = 0, rate = 1, ...rest } = {}) {
    const comp = createComposition('A/V', { width: 640, height: 360, frameRate: compFps, durationFrames: 400, backgroundColor: [0, 0, 0, 1] });
    const layer = createVideoLayer('clip', 320, 180, 'asset_x', 640, 360, srcDur, srcFps, outPoint - inPoint);
    layer.inPoint = inPoint;
    layer.outPoint = outPoint;
    layer.video = { ...layer.video, startOffset, playbackRate: rate, ...rest };
    comp.layers = [layer];
    return { comp, layer, compFps, srcFps, srcDur };
  }
  const pictureFrame = (comp, f) => resolveFrame(comp, f).layers.find((l) => l.layerType === 'video')?.video?.sourceFrame;
  const planOf = (c) => videoAudioPlan(videoLayerAudioTiming(c.layer, c.compFps, (f) => evaluateNumber(c.layer.video.timeRemap, f)));

  /** At every comp frame, the plan's source time falls inside the source frame the picture draws. */
  function assertFollowsPicture(c, label) {
    const plan = planOf(c);
    const total = Math.round(c.srcDur * c.srcFps);
    let compared = 0;
    for (let f = c.layer.inPoint; f < c.layer.outPoint; f++) {
      const s = planSourceSecondsAt(plan, f / c.compFps);
      assert.ok(s !== null, `${label}: no source time at frame ${f}`);
      const want = pictureFrame(c.comp, f);
      // Inside the drawn source frame [want, want + 1) (1e-6 frame of float slack on the boundaries; the
      // picture clamps to the first / last frame, where the audio is silent past the source).
      const pos = Math.max(0, Math.min(total - 1, s * c.srcFps));
      assert.ok(pos >= want - 1e-6 && pos < want + 1 + 1e-6, `${label}: frame ${f} audio at source frame ${pos.toFixed(6)} (${s.toFixed(4)} s), picture shows ${want}`);
      compared++;
    }
    return { plan, compared };
  }

  check('constant speed (0.5x, 1x, 2x, 6x; 25 fps source in a 30 fps comp; trimmed startOffset): audio source time == the picture, every frame', () => {
    for (const rate of [0.5, 1, 2, 6]) {
      for (const startOffset of [0, 37]) {
        const c = clip({ rate, startOffset, srcDur: 40 });
        const { plan } = assertFollowsPicture(c, `${rate}x off ${startOffset}`);
        assert.equal(plan.mode, rate <= 4 ? 'native' : 'rendered');
        assert.equal(plan.segments.length, 1);
        // The OLD audio offset (startOffset / sourceFrameRate, no speed) is wrong whenever speed != 1 or fps differ.
        const old = startOffset / c.srcFps;
        if (startOffset > 0) assert.ok(Math.abs(plan.segments[0].srcStart - old) > 0.05, `old offset ${old} != picture ${plan.segments[0].srcStart}`);
      }
    }
  });

  check('24 fps comp, 60 fps source, 1.5x: still frame-exact; plan.clipStart/clipEnd = in/out over the comp fps', () => {
    const c = clip({ compFps: 24, srcFps: 60, rate: 1.5, startOffset: 10, inPoint: 5, outPoint: 101 });
    const { plan } = assertFollowsPicture(c, '24/60');
    assert.equal(plan.clipStart, 5 / 24);
    assert.equal(plan.clipEnd, 101 / 24);
  });

  check('reverse: rendered, rate = -speed, audio source time == the picture (playing backwards) every frame', () => {
    for (const rate of [1, 2]) {
      const c = clip({ rate, reversed: true, startOffset: 15 });
      const { plan } = assertFollowsPicture(c, `reversed ${rate}x`);
      assert.equal(plan.mode, 'rendered');
      assert.equal(plan.segments[0].rate, -rate);
    }
  });

  check('freeze: silent; freeze + Time Remap: the remap wins (as in the picture)', () => {
    assert.equal(planOf(clip({ freezeSourceFrame: 40 })).mode, 'silent');
    const remap = { id: 'r', name: 'Time Remap', valueType: 'number', defaultValue: 0, keyframes: [createKeyframe(12, 1), createKeyframe(132, 5)] };
    const c = clip({ freezeSourceFrame: 40, timeRemap: remap });
    const { plan } = assertFollowsPicture(c, 'freeze+remap');
    assert.equal(plan.mode, 'rendered');
  });

  check('Time Remap: a straight line merges into ONE segment; a bezier speed ramp, a flat (freeze) span and a descending (backwards) span follow the picture', () => {
    const lin = { id: 'r', name: 'Time Remap', valueType: 'number', defaultValue: 0, keyframes: [createKeyframe(12, 2), createKeyframe(132, 6)] };
    const c1 = clip({ timeRemap: lin });
    const { plan: p1 } = assertFollowsPicture(c1, 'linear remap');
    assert.equal(p1.segments.length, 1);
    assert.ok(Math.abs(p1.segments[0].rate - 1) < 1e-9);
    const ramp = { id: 'r', name: 'Time Remap', valueType: 'number', defaultValue: 0, keyframes: [
      { ...createKeyframe(12, 0), interpolation: 'bezier', handleOut: [0.6, 0], handleIn: [0, 0] },
      { ...createKeyframe(60, 4), interpolation: 'linear' },
      createKeyframe(80, 4), // flat = freeze
      createKeyframe(110, 2.5), // backwards
      createKeyframe(132, 3.2),
    ] };
    const c2 = clip({ timeRemap: ramp, srcDur: 10 });
    const { plan: p2 } = assertFollowsPicture(c2, 'ramp remap');
    assert.ok(p2.segments.length > 10, 'per-frame pieces through the ease');
    assert.ok(p2.segments.some((s) => s.rate === 0), 'a frozen piece');
    assert.ok(p2.segments.some((s) => s.rate < 0), 'a backwards piece');
  });

  const SR = 48000;
  /** A source with short symmetric Hann clicks (peak 1 on one sample, `half` samples each side) at the given source times. */
  function clickSource(dur, clicks, srcRate = 44100, half = 24) {
    const ch = new Float32Array(Math.round(dur * srcRate));
    for (const t of clicks) {
      const c = Math.round(t * srcRate);
      for (let j = -half; j <= half; j++) if (c + j >= 0 && c + j < ch.length) ch[c + j] = 0.5 + 0.5 * Math.cos((Math.PI * j) / half);
    }
    // The clicks' real source times (quantized to the source's samples).
    return { channels: [ch], sampleRate: srcRate, clicks: clicks.map((t) => Math.round(t * srcRate) / srcRate) };
  }
  /** Output sample indexes of the click peaks (local maxima above 0.3). */
  function peaks(out) {
    const res = [];
    for (let i = 1; i < out.length - 1; i++) if (Math.abs(out[i]) > 0.3 && Math.abs(out[i]) >= Math.abs(out[i - 1]) && Math.abs(out[i]) > Math.abs(out[i + 1])) res.push(i);
    return res;
  }
  /** Where (output sample) the plan plays source time `s`, searching the clip. */
  function whenPlays(plan, s) {
    const hits = [];
    for (const seg of plan.segments) {
      if (seg.rate === 0) continue;
      const t = seg.compStart + (s - seg.srcStart) / seg.rate;
      if (t >= seg.compStart - 1e-9 && t < seg.compEnd) hits.push((t - plan.clipStart) * SR);
    }
    return hits;
  }

  check('renderPlanAudio: clicks land where the picture shows their source time (within 1 sample) at 2x, 0.5x and reversed', () => {
    for (const [label, opts] of [['2x', { rate: 2 }], ['0.5x', { rate: 0.5 }], ['reversed', { rate: 1, reversed: true }], ['8x', { rate: 6 }]]) {
      const c = clip({ ...opts, srcDur: 30, startOffset: 20 });
      const plan = planOf(c);
      const s0 = planSourceSecondsAt(plan, plan.clipStart + 0.01), s1 = planSourceSecondsAt(plan, plan.clipEnd - 0.01);
      const lo = Math.min(s0, s1), hi = Math.max(s0, s1);
      const clicks = [lo + (hi - lo) * 0.21, lo + (hi - lo) * 0.5, lo + (hi - lo) * 0.83];
      const src = clickSource(30, clicks);
      const [L, R] = renderPlanAudio(src, plan, SR);
      assert.equal(L.length, Math.round((plan.clipEnd - plan.clipStart) * SR));
      const got = peaks(L);
      const want = src.clicks.flatMap((s) => whenPlays(plan, s)).sort((a, b) => a - b);
      assert.equal(got.length, want.length, `${label}: ${got.length} clicks, expected ${want.length}`);
      got.forEach((g, i) => assert.ok(Math.abs(g - want[i]) <= 1, `${label}: click ${i} at sample ${g}, expected ${want[i].toFixed(2)}`));
      assert.deepEqual(L, R, 'mono source on both channels');
    }
  });

  check('renderPlanAudio through a remap: clicks follow the curve; the frozen span is silent; the backwards span plays backwards', () => {
    const remap = { id: 'r', name: 'Time Remap', valueType: 'number', defaultValue: 0, keyframes: [
      createKeyframe(12, 0.5), createKeyframe(52, 2.5), createKeyframe(72, 2.5), createKeyframe(102, 1.5), createKeyframe(132, 3),
    ] };
    const c = clip({ timeRemap: remap, srcDur: 5 });
    const plan = planOf(c);
    const src = clickSource(5, [1.0, 2.0, 2.75]);
    const [L] = renderPlanAudio(src, plan, SR);
    const got = peaks(L);
    const want = src.clicks.flatMap((s) => whenPlays(plan, s)).sort((a, b) => a - b);
    assert.equal(got.length, want.length, `got ${got.length} clicks, want ${want.length} (2.0 plays forward and again backwards, 2.75 later)`);
    got.forEach((g, i) => assert.ok(Math.abs(g - want[i]) <= 1, `click ${i} at ${g}, expected ${want[i].toFixed(2)}`));
    // Frozen span: frames 52..72 -> silent.
    const a = Math.round((52 / 30 - plan.clipStart) * SR) + 200, b = Math.round((72 / 30 - plan.clipStart) * SR) - 200;
    for (let i = a; i < b; i++) assert.equal(L[i], 0, 'frozen span is silent');
  });

  check('a hold jump in a remap is a cut (silent frame) with declick fades, never a fast-forward chirp', () => {
    const remap = { id: 'r', name: 'Time Remap', valueType: 'number', defaultValue: 0, keyframes: [
      { ...createKeyframe(12, 1), interpolation: 'hold' }, createKeyframe(60, 4), createKeyframe(132, 6.4),
    ] };
    const c = clip({ timeRemap: remap, srcDur: 10 });
    const plan = planOf(c);
    const tone = new Float32Array(10 * 44100);
    for (let i = 0; i < tone.length; i++) tone[i] = Math.sin((2 * Math.PI * 440 * i) / 44100);
    const [L] = renderPlanAudio({ channels: [tone], sampleRate: 44100 }, plan, SR);
    // Before frame 59 the hold plays at rate 0 (silent); 59->60 jumps 1 -> 4 s (cut, silent); then rate 2.4/(72 frames)... audible.
    const jumpStart = Math.round((59 / 30 - plan.clipStart) * SR);
    assert.ok(L.slice(0, jumpStart).every((x) => x === 0), 'the held span is silent');
    let maxStep = 0;
    for (let i = jumpStart; i < L.length; i++) maxStep = Math.max(maxStep, Math.abs(L[i] - L[i - 1]));
    assert.ok(maxStep < 0.2, `no click at the cut (largest sample step ${maxStep.toFixed(3)})`);
    assert.ok(Math.max(...L.slice(jumpStart + 3000, jumpStart + 6000).map(Math.abs)) > 0.9, 'audible after the cut');
  });

  check('outside the source is silent; a silent plan renders zeros; the plan key changes with the timing', () => {
    const c = clip({ rate: 1, startOffset: 0, srcDur: 1 });
    const plan = planOf(c);
    const tone = new Float32Array(44100).fill(0.5);
    const [L] = renderPlanAudio({ channels: [tone], sampleRate: 44100 }, plan, SR);
    assert.ok(L[Math.round(0.5 * SR)] > 0.4, 'inside the source');
    assert.equal(L[Math.round(2 * SR)], 0, 'past the source end');
    const frozen = planOf(clip({ freezeSourceFrame: 3 }));
    assert.ok(renderPlanAudio({ channels: [tone], sampleRate: 44100 }, frozen, SR)[0].every((x) => x === 0));
    assert.notEqual(videoAudioPlanKey('a', plan, SR), videoAudioPlanKey('a', planOf(clip({ rate: 1.01, srcDur: 1 })), SR));
    assert.equal(videoAudioPlanKey('a', plan, SR), videoAudioPlanKey('a', planOf(clip({ rate: 1, srcDur: 1 })), SR));
  });

  check("save / load keeps a video clip's keyed volume and the master limiter (and the shutter / min-duration settings that used to be stripped)", () => {
    const c = clip({});
    c.layer.video.volume = { id: 'v', name: 'Volume', valueType: 'number', defaultValue: 0.5, keyframes: [createKeyframe(20, 1), createKeyframe(40, 0.25)] };
    c.comp.settings = { ...c.comp.settings, masterLimiter: { enabled: false, ceilingDb: -3 }, shutterAngle: 270, shutterPhase: -90, motionBlurSamples: 24, minimumDurationFrames: 333 };
    const doc = { version: 1, rootCompositionId: c.comp.id, compositions: { [c.comp.id]: c.comp } };
    const back = deserializeDocument((serializeDocument(doc)));
    const comp = back.compositions[back.rootCompositionId];
    const v = comp.layers.find((l) => l.type === 'video');
    assert.equal(v.video.volume.defaultValue, 0.5);
    assert.deepEqual(v.video.volume.keyframes.map((k) => [k.frame, k.value]), [[20, 1], [40, 0.25]]);
    assert.deepEqual(comp.settings.masterLimiter, { enabled: false, ceilingDb: -3 });
    assert.equal(comp.settings.shutterAngle, 270);
    assert.equal(comp.settings.shutterPhase, -90);
    assert.equal(comp.settings.motionBlurSamples, 24);
    assert.equal(comp.settings.minimumDurationFrames, 333);
    const plain = clip({});
    const back2 = deserializeDocument((serializeDocument({ version: 1, rootCompositionId: plain.comp.id, compositions: { [plain.comp.id]: plain.comp } })));
    const c2 = back2.compositions[back2.rootCompositionId];
    assert.equal(c2.layers[0].video.volume, undefined, 'no volume stays absent (unity)');
    assert.equal(c2.settings.masterLimiter, undefined, 'no limiter settings stay absent (on at -1 dBFS)');
    assert.deepEqual(deserializeDocument((serializeDocument({ version: 1, rootCompositionId: plain.comp.id, compositions: { [plain.comp.id]: { ...plain.comp, settings: { ...plain.comp.settings, masterLimiter: { ceilingDb: -99, enabled: 'x' } } } } }))).compositions[plain.comp.id].settings.masterLimiter, { ceilingDb: -24 }, 'sanitized');
  });

  console.log(`verify:video-audio - ${passed} checks passed`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
