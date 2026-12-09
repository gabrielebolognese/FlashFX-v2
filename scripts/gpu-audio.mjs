// gpu:audio (B93): the audio toolkit through the REAL app, local only (Chrome + ffmpeg on PATH):
//
//  A. Preview limiter parity (headless page, no MCP): the AudioWorklet the preview splices into the master
//     (engine/audio/limiterNode.ts) processes a loud test signal in an OfflineAudioContext sample-for-sample
//     like the export's limitChannels (core/audio/limiter.ts), and audioTransport splices it in.
//  B. Export (MCP -> agent.exportMp4 -> exportToMp4): agent.generateSound places an impact so its hit lands on
//     frame 45 and a reverse tail whose swell ends on frame 90; the exported MP4's audio (ffmpeg decode) has the
//     transient on frame 45 within 1 ms and the tail ending on frame 90; two stacked 0 dBFS impacts stay under
//     the -1 dBFS master limiter.
//  C. Video audio follows the picture: a synthetic clip with 1 kHz bursts at whole source seconds, trimmed to
//     start 0.5 s into the source at 2x speed on frame 15 (the old offset maths put it 1/srcFps * startOffset off
//     and ignored the speed): every burst lands at 15/30 + (s - 0.5) / 2 within 1 ms; reversed, the bursts play
//     backwards at 4.5 - s.
//
//   npm run gpu:audio
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectFlashFx } from '../mcp/examples/lib/mcp-client.mjs';
import { bundleEntry, makeTempDir, runInHeadlessChrome } from './lib/headless-gpu.mjs';

const OUT = join(tmpdir(), 'flashfx-gpu-audio');
mkdirSync(OUT, { recursive: true });
const SR = 48000;
const FPS = 30;

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log(`  ✓ ${name}`); };

/** Decode an MP4's audio to 48 kHz stereo float (interleaved -> [L, R]). */
function decodeAudio(path) {
  const raw = execFileSync('ffmpeg', ['-loglevel', 'error', '-i', path, '-vn', '-f', 'f32le', '-ac', '2', '-ar', String(SR), '-'], { maxBuffer: 256 << 20 });
  const f = new Float32Array(raw.buffer, raw.byteOffset, raw.byteLength / 4);
  const n = f.length / 2;
  const L = new Float32Array(n); const R = new Float32Array(n);
  for (let i = 0; i < n; i++) { L[i] = f[2 * i]; R[i] = f[2 * i + 1]; }
  return [L, R];
}
const absMax = (a, from = 0, to = a.length) => { let m = 0; for (let i = Math.max(0, from); i < Math.min(a.length, to); i++) m = Math.max(m, Math.abs(a[i])); return m; };
/** Onsets: first sample over `thr` after at least `quietMs` below it. */
function onsets(a, thr, quietMs = 60) {
  const res = []; const quiet = Math.round((quietMs / 1000) * SR); let last = -Infinity;
  for (let i = 0; i < a.length; i++) {
    if (Math.abs(a[i]) > thr) { if (i - last > quiet) res.push(i); last = i; }
  }
  return res;
}

console.log('gpu:audio');

// ---------------------------------------------------------------------------------------------
// A. preview limiter worklet == export limiter
// ---------------------------------------------------------------------------------------------
{
  const dir = makeTempDir('gpu-audio-');
  try {
    await bundleEntry(`
      import { createLimiterNode } from '@/engine/audio/limiterNode';
      import { limitChannels } from '@/core/audio/limiter';
      import { audioTransport } from '@/engine/audio/audioTransport';
      window.__audioParity = async () => {
        const sr = 48000, n = 48000;
        const L = new Float32Array(n), R = new Float32Array(n);
        let x = 12345;
        const rnd = () => { x ^= x << 13; x >>>= 0; x ^= x >>> 17; x ^= x << 5; x >>>= 0; return x / 4294967296 * 2 - 1; };
        for (let i = 0; i < n; i++) { L[i] = rnd() * 1.8; R[i] = rnd() * 0.6; }
        for (let i = 3000; i < n; i += 9001) { L[i] = 6; R[i + 2] = -5; }
        const ctx = new OfflineAudioContext(2, n + 1024, sr);
        const node = await createLimiterNode(ctx, true, -1);
        if (!node) return { error: 'no AudioWorklet' };
        const buf = ctx.createBuffer(2, n, sr);
        buf.copyToChannel(L, 0); buf.copyToChannel(R, 1);
        const src = ctx.createBufferSource(); src.buffer = buf;
        src.connect(node); node.connect(ctx.destination); src.start(0);
        const out = await ctx.startRendering();
        const oL = out.getChannelData(0), oR = out.getChannelData(1);
        const [rL, rR] = limitChannels([L, R], sr, { ceilingDb: -1 });
        // Find the worklet's latency (expected 239 = 5 ms - 1 sample) and compare.
        let bestLag = -1, bestDiff = Infinity;
        for (let lag = 200; lag <= 300; lag++) {
          let d = 0; for (let i = 0; i < 4000; i++) d = Math.max(d, Math.abs(oL[i + lag] - rL[i]));
          if (d < bestDiff) { bestDiff = d; bestLag = lag; }
        }
        let maxDiff = 0, peak = 0;
        for (let i = 0; i < n - 300; i++) {
          maxDiff = Math.max(maxDiff, Math.abs(oL[i + bestLag] - rL[i]), Math.abs(oR[i + bestLag] - rR[i]));
          peak = Math.max(peak, Math.abs(oL[i]), Math.abs(oR[i]));
        }
        // The live preview graph splices the limiter in once the worklet loads.
        audioTransport.getContext();
        let spliced = false;
        for (let t = 0; t < 50 && !spliced; t++) { await new Promise((r) => setTimeout(r, 100)); spliced = audioTransport.hasLimiter(); }
        return { lag: bestLag, maxDiff, peak, spliced };
      };
    `, dir);
    const { value } = await runInHeadlessChrome({ dir, expression: `(async () => { await import('/bundle.js'); return await window.__audioParity(); })()` });
    assert.ok(value && !value.error, `worklet: ${value?.error}`);
    check(`preview AudioWorklet limiter == export limitChannels sample for sample (latency ${value.lag} samples, max diff ${value.maxDiff}, peak ${value.peak.toFixed(4)})`, () => {
      assert.equal(value.lag, 239);
      assert.equal(value.maxDiff, 0);
      assert.ok(value.peak <= 0.8912510, `peak ${value.peak} over -1 dBFS`);
    });
    check('the preview master graph splices the limiter in (audioTransport.hasLimiter)', () => assert.equal(value.spliced, true));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// ---------------------------------------------------------------------------------------------
// B + C. through the MCP: generate / place / export, video sync
// ---------------------------------------------------------------------------------------------
const CLIP = join(OUT, 'bursts.mp4');
if (!existsSync(CLIP)) {
  // 6 s, 30 fps picture with the frame number; audio = 4 ms 1 kHz bursts at every whole second (stereo, 48 kHz).
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y',
    '-f', 'lavfi', '-i', `testsrc2=size=320x240:rate=${FPS}`,
    '-f', 'lavfi', '-i', `aevalsrc=exprs='0.8*sin(2*PI*1000*t)*lt(mod(t\\,1)\\,0.004)|0.8*sin(2*PI*1000*t)*lt(mod(t\\,1)\\,0.004)':s=${SR}:d=6`,
    '-t', '6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '30', '-c:a', 'aac', '-b:a', '192k', CLIP]);
}
// Where the source file itself puts its bursts after a decode (the AAC priming handling of the decoder).
const srcBursts = onsets(decodeAudio(CLIP)[0], 0.1, 300).map((i) => i / SR);

const mcp = await connectFlashFx({ server: process.env.FLASHFX_SERVER ?? 'dev' });
try {
  await mcp.call('create_project', { name: 'B93 audio', format: 'short', frameRate: FPS, durationFrames: 120, clipLength: 'comp', uiMode: 'pro' }, { timeoutMs: 400000 });
  const run = async (actionId, args) => {
    const r = await mcp.action(actionId, args, { timeoutMs: 300000 });
    assert.ok(r && r.ok !== false && !r.error, `${actionId} failed: ${JSON.stringify(r?.error ?? r)}`);
    return r.result;
  };
  const impact = await run('agent.generateSound', { options: { kind: 'impact', preset: 'tight', hitFrame: 45, seed: 3 } });
  const tail = await run('agent.generateSound', { options: { kind: 'reverseTail', preset: 'short', hitFrame: 90, seed: 4 } });
  const loudA = await run('agent.generateSound', { options: { kind: 'impact', preset: 'heavy', peakDb: 0, hitFrame: 20, seed: 9 } });
  const loudB = await run('agent.generateSound', { options: { kind: 'impact', preset: 'heavy', peakDb: 0, hitFrame: 20, seed: 9 } });
  check(`agent.generateSound returns an asset + places the clip so the hit lands on the frame (impact in ${impact.inPoint}, tail in ${tail.inPoint} + ${tail.hitFrames} frames)`, () => {
    assert.ok(impact.assetId && impact.layerId);
    assert.equal(impact.inPoint, 45);
    assert.equal(impact.hitFrames, 0);
    assert.equal(tail.inPoint + tail.hitFrames, 90);
    assert.ok(loudA.layerId && loudB.layerId && loudA.layerId !== loudB.layerId);
  });

  const MP4 = join(OUT, 'sfx.mp4');
  const exp = await mcp.call('export_mp4', { path: MP4, width: 270, includeAudio: true }, { timeoutMs: 900000 });
  assert.ok(exp && !exp.error, `export failed: ${JSON.stringify(exp?.error)}`);
  const [L, R] = decodeAudio(MP4);
  const at = (frame) => Math.round((frame / FPS) * SR);
  const hits = onsets(L.map((v, i) => Math.max(Math.abs(v), Math.abs(R[i]))), 0.02, 100);
  const hit45 = hits.find((i) => Math.abs(i - at(45)) < 0.05 * SR);
  check(`exported transient lands on frame 45 within 1 ms (onset ${(hit45 / SR * 1000).toFixed(2)} ms vs ${(45 / FPS * 1000).toFixed(2)} ms; source-file decode offset ${(srcBursts[0] * 1000).toFixed(2)} ms)`, () => {
    assert.ok(hit45 !== undefined, `no onset near frame 45 (onsets ${hits.map((i) => (i / SR).toFixed(4))})`);
    assert.ok(Math.abs(hit45 - at(45)) <= 0.001 * SR, `onset ${hit45 - at(45)} samples off`);
  });
  let tailEnd = -1;
  for (let i = at(80); i < at(95); i++) if (Math.max(Math.abs(L[i]), Math.abs(R[i])) > 0.02) tailEnd = i;
  check(`the reverse tail swells into frame 90 and stops there (last loud sample ${((tailEnd - at(90)) / SR * 1000).toFixed(2)} ms from frame 90)`, () => {
    assert.ok(Math.abs(tailEnd - at(90)) <= 0.003 * SR, `tail ends ${tailEnd - at(90)} samples from frame 90`);
    assert.ok(absMax(L, at(89), at(90)) > 4 * absMax(L, at(62), at(63)), `rising into the hit (${absMax(L, at(62), at(63)).toFixed(4)} -> ${absMax(L, at(89), at(90)).toFixed(4)})`);
  });
  const peak20 = Math.max(absMax(L, at(19), at(26)), absMax(R, at(19), at(26)));
  check(`two stacked 0 dBFS impacts (+6 dB summed) stay under the -1 dBFS master limiter after AAC (peak ${(20 * Math.log10(peak20)).toFixed(2)} dBFS)`, () => {
    assert.ok(peak20 < Math.pow(10, -0.4 / 20), `peak ${peak20}`);
    assert.ok(peak20 > 0.7, 'and the limiter did not just mute it');
  });

  // ---- C. video audio follows the picture ----
  await mcp.call('create_project', { name: 'B93 video sync', format: 'short', frameRate: FPS, durationFrames: 120, clipLength: 'comp', uiMode: 'pro' }, { timeoutMs: 400000 });
  const imp = await mcp.call('import_media', { path: CLIP, fit: false }, { timeoutMs: 600000 });
  const vid = imp.activeLayerId;
  assert.ok(vid, 'video placed');
  await run('agent.setClipTiming', { layerId: vid, timing: { startFrame: 15, sourceStart: 0.5, speed: 2 } });
  const MP4B = join(OUT, 'sync2x.mp4');
  const expB = await mcp.call('export_mp4', { path: MP4B, width: 160, includeAudio: true }, { timeoutMs: 900000 });
  assert.ok(expB && !expB.error, `export failed: ${JSON.stringify(expB?.error)}`);
  const got2x = onsets(decodeAudio(MP4B)[0], 0.1, 150).map((i) => i / SR);
  // The source's own decode offset (srcBursts[k] - k) is part of the source, so the expectation uses the
  // decoded source burst times: comp = 15/30 + (srcTime - 0.5) / 2.
  const want2x = srcBursts.filter((s) => s > 0.55 && s < 5.9).map((s) => 15 / FPS + (s - 0.5) / 2);
  check(`2x clip trimmed to 0.5 s on frame 15: every burst on the picture's time within 1 ms (${got2x.map((t) => t.toFixed(4)).join(', ')})`, () => {
    assert.ok(want2x.length >= 4, `expected bursts ${want2x}`);
    for (const w of want2x) {
      const g = got2x.find((t) => Math.abs(t - w) < 0.05);
      assert.ok(g !== undefined, `no burst near ${w.toFixed(4)} s`);
      assert.ok(Math.abs(g - w) <= 0.001, `burst at ${g.toFixed(5)} s, picture time ${w.toFixed(5)} s (${((g - w) * 1000).toFixed(2)} ms)`);
    }
  });

  await run('agent.setClipTiming', { layerId: vid, timing: { startFrame: 0, sourceStart: 0.5, sourceEnd: 4.5, speed: 1, reversed: true } });
  const MP4C = join(OUT, 'reversed.mp4');
  const expC = await mcp.call('export_mp4', { path: MP4C, width: 160, includeAudio: true }, { timeoutMs: 900000 });
  assert.ok(expC && !expC.error, `export failed: ${JSON.stringify(expC?.error)}`);
  const gotRev = onsets(decodeAudio(MP4C)[0], 0.1, 150).map((i) => i / SR);
  // Reversed: comp t plays source 4.5 - t, so a burst [s, s + 4 ms) plays over [4.5 - s - 4 ms, 4.5 - s).
  const wantRev = srcBursts.filter((s) => s > 0.55 && s < 4.45).map((s) => 4.5 - s - 0.004);
  check(`reversed clip: the bursts play backwards on the picture's time within 1 ms (${gotRev.map((t) => t.toFixed(4)).join(', ')})`, () => {
    assert.ok(wantRev.length >= 3);
    for (const w of wantRev) {
      const g = gotRev.find((t) => Math.abs(t - w) < 0.05);
      assert.ok(g !== undefined, `no burst near ${w.toFixed(4)} s`);
      assert.ok(Math.abs(g - w) <= 0.001, `burst at ${g.toFixed(5)} s, expected ${w.toFixed(5)} s (${((g - w) * 1000).toFixed(2)} ms)`);
    }
  });

  // ---- Extract Audio: the clip's sound as it plays (reversed here) -> a WAV asset + an audio layer, clip muted ----
  const ex = await run('agent.extractAudio', { target: vid });
  const vLayer = await run('agent.getLayer', { layerId: vid });
  const aLayer = await run('agent.getLayer', { layerId: ex.layerId });
  const MP4D = join(OUT, 'extracted.mp4');
  const expD = await mcp.call('export_mp4', { path: MP4D, width: 160, includeAudio: true }, { timeoutMs: 900000 });
  assert.ok(expD && !expD.error, `export failed: ${JSON.stringify(expD?.error)}`);
  const gotEx = onsets(decodeAudio(MP4D)[0], 0.1, 150).map((i) => i / SR);
  check(`agent.extractAudio on the reversed clip: new asset + audio layer over the clip (${aLayer.inPoint}..${aLayer.outPoint}), clip muted, bursts still on the picture's time (${gotEx.map((t) => t.toFixed(4)).join(', ')})`, () => {
    assert.ok(ex.assetId && ex.layerId && ex.mutedVideo === true);
    assert.equal(vLayer.video.muted, true);
    assert.equal(aLayer.type, 'audio');
    assert.equal(aLayer.inPoint, vLayer.inPoint);
    assert.equal(aLayer.outPoint, vLayer.outPoint);
    assert.equal(gotEx.length, wantRev.length, `${gotEx.length} bursts, expected ${wantRev.length} (none doubled, none lost)`);
    for (const w of wantRev) {
      const g = gotEx.find((t) => Math.abs(t - w) < 0.05);
      assert.ok(g !== undefined && Math.abs(g - w) <= 0.001, `burst near ${w.toFixed(4)} s: ${g}`);
    }
  });
  const seg = await run('agent.extractAudio', { target: imp.result.assetId, options: { startSec: 1.5, endSec: 3.5 } });
  check(`agent.extractAudio on the video ASSET with a range: a ${seg.durationSec.toFixed(3)} s audio asset`, () => {
    assert.ok(seg.assetId && !seg.layerId);
    assert.ok(Math.abs(seg.durationSec - 2) < 0.002);
  });
  await run('editor.removeLayer', { id: ex.layerId });

  // ---- the impact-sound recipe, live: the tail built from the clip's own sound at the hit ----
  const before = (await mcp.call('get_state')).layers.filter((l) => l.type === 'audio').length;
  const rec = await mcp.call('apply_recipe', { id: 'impact-sound', params: { tailFrom: vid }, startFrame: 60 }, { timeoutMs: 600000 });
  assert.ok(rec && !rec.error && !rec.isError, `apply_recipe failed: ${JSON.stringify(rec?.error ?? rec)}`);
  const audio = (await mcp.call('get_state')).layers.filter((l) => l.type === 'audio');
  check(`recipe impact-sound builds 4 placed sounds (tail from the clip, boom, crack, whoosh) around frame 60 (${audio.slice(before).map((l) => `${l.name}@${l.inPoint}`).join(', ')})`, () => {
    assert.equal(audio.length - before, 4);
    const added = audio.slice(before);
    assert.ok(added.some((l) => /Boom/.test(l.name) && l.inPoint === 60), 'boom starts on the hit');
    assert.ok(added.some((l) => /Impact/.test(l.name) && l.inPoint === 60), 'crack starts on the hit');
    const tl = added.find((l) => /Reverse Tail/.test(l.name));
    assert.ok(tl && tl.outPoint === 60, `the reverse tail ends on the hit (${tl?.inPoint}..${tl?.outPoint})`);
    const wh = added.find((l) => /Whoosh/.test(l.name));
    assert.ok(wh && wh.inPoint < 56 && wh.outPoint > 56, 'the whoosh straddles its peak 4 frames before the hit');
  });
} finally {
  await mcp.close();
}
console.log(`gpu:audio - ${passed} checks passed`);
