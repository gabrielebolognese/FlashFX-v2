// gpu:flow-bake (B98): optical-flow slow motion through the real MCP path, on a SYNTHETIC clip (ffmpeg: a textured
// orange disc moving 12 px per source frame over a static textured background; the ground truth at any fractional
// source position is analytic), with the real WebCodecs decode / encode, the real flow workers and the real
// renderer:
//   1. argument errors are clear (agent.setTimeRemap / agent.bakeFlowFrames on a non-video layer, bad keys, bad
//      options);
//   2. agent.setTimeRemap writes a 5x slow-down (source frames 4 -> 14 over comp frames 0 -> 50) in one undo step;
//   3. agent.bakeFlowFrames picks factor 5 automatically, bakes source 4..14 (51 frames) into a video asset and
//      attaches it to the clip;
//   4. in-between accuracy: at comp frames between source frames the drawn disc sits where the analytic disc is at
//      that fractional position (centroid within 1 source px, a whole disc: no double image), while without the
//      bake the clip steps (the centroid lags by up to 9.6 px) and Frame Mix ghosts (the solid disc shrinks);
//   5. on an exact source frame the bake frame matches the source frame (no colour / position shift);
//   6. undo / redo of the bake; 7. export_project -> import_project keeps the bake (asset id remapped, the frame
//      renders byte-identical); 8. export_mp4 matches render_frame inside the bake range.
// Optional local-only founder run: FLASHFX_FOUNDER_CLIP=<path> slows its source frames 165-180 5x, bakes them and
// prints notes (frames written to the OS temp dir only; nothing committed).
// Writes only to the OS temp dir. Local only (Chrome + a GPU + ffmpeg):  npm run gpu:flow-bake
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectFlashFx } from '../mcp/examples/lib/mcp-client.mjs';
import { decodePng } from './lib/mcp-pixels.mjs';

const OUT = process.env.FLASHFX_GPU_OUT ?? join(tmpdir(), 'flashfx-gpu-flow-bake');
mkdirSync(OUT, { recursive: true });
const SW = 360, SH = 640, FPS = 30, FRAMES = 24;
const R = 55, CY = 320, V = 12;
/** Disc centre (continuous source px: pixel X spans [X, X + 1)) at a fractional source position. */
const discX = (p) => 70 + V * p + 0.5;
const DISC_AREA = Math.PI * R * R;
const CLIP = join(OUT, 'synthetic-disc.mp4');
if (!existsSync(CLIP)) {
  const cx = `(70+${V}*N)`;
  const inside = `lte(pow(X-${cx}\\,2)+pow(Y-${CY}\\,2)\\,pow(${R}\\,2))`;
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `color=c=gray:size=${SW}x${SH}:rate=${FPS}`, '-t', String(FRAMES / FPS),
    '-vf', `format=yuv444p,geq=lum='if(${inside}\\,190+25*sin((X-${cx})/4)*cos(Y/6)\\,70+45*sin(X/6)*cos(Y/8)+25*sin((X+2*Y)/19))':cb='if(${inside}\\,70\\,128+12*sin(X/29+Y/41))':cr='if(${inside}\\,190\\,128+12*cos(Y/23-X/37))',format=yuv420p`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '24', '-crf', '12', CLIP]);
}

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log(`  ok ${name}`); };

console.log('gpu:flow-bake');
const mcp = await connectFlashFx({ server: process.env.FLASHFX_SERVER ?? 'dev' });
const render = async (name, frame, width = 1080) => {
  const path = join(OUT, `${name}.png`);
  await mcp.call('render_frame', { frame, width, path, inline: false }, { timeoutMs: 300000 });
  return { path, img: decodePng(readFileSync(path)) };
};
const layer = async (id) => (await mcp.call('get_layer', { layerId: id })).result;
const run = async (actionId, args, timeoutMs) => {
  const r = await mcp.action(actionId, args, timeoutMs ? { timeoutMs } : {});
  assert.equal(r.ok, true, `${actionId}: ${JSON.stringify(r).slice(0, 800)}`);
  return r;
};
const runErr = async (actionId, args) => {
  const r = await mcp.call('run_action', { actionId, args }, { allowError: true });
  return String(r.error ?? JSON.stringify(r));
};

try {
  await mcp.call('create_project', { name: 'B98 flow slow motion', format: 'short', frameRate: FPS, durationFrames: 90, uiMode: 'pro' }, { timeoutMs: 400000 });
  const imp = await mcp.call('import_media', { path: CLIP }, { timeoutMs: 600000 });
  const clipId = imp.activeLayerId;
  await run('agent.setClipTiming', { layerId: clipId, timing: { startFrame: 0, sourceStart: 0, durationFrames: 60, speed: 1 } });
  const clip = await layer(clipId);
  const P = clip.transform.position.defaultValue;
  const S = clip.transform.scale.defaultValue;
  /** Render px (width 1080 == comp px) -> continuous source px. */
  const toSrc = (u, v) => [(u + 0.5 - P[0]) / S[0] + SW / 2, (v + 0.5 - P[1]) / S[1] + SH / 2];
  const pxArea = 1 / (S[0] * S[1]);
  /** The solid disc in a render: its centroid (source px) and area (source px^2). */
  function disc(img) {
    let sx = 0, sy = 0, n = 0;
    for (let v = 0; v < img.height; v++) {
      for (let u = 0; u < img.width; u++) {
        const i = (v * img.width + u) * 4;
        if (img.px[i] - img.px[i + 2] > 120 && img.px[i] > 150) {
          const [x, y] = toSrc(u, v);
          sx += x; sy += y; n++;
        }
      }
    }
    return { cx: n ? sx / n : NaN, cy: n ? sy / n : NaN, area: n * pxArea };
  }
  const mad = (a, b) => { let s = 0; for (let i = 0; i < a.px.length; i += 4) s += Math.abs(a.px[i] - b.px[i]) + Math.abs(a.px[i + 1] - b.px[i + 1]) + Math.abs(a.px[i + 2] - b.px[i + 2]); return s / (a.px.length / 4 * 3); };
  const d7 = disc((await render('plain-f7', 7)).img);
  check(`setup: the clip maps onto source px (disc at source frame 7: centroid ${d7.cx.toFixed(2)} vs ${discX(7).toFixed(2)}, area ${d7.area.toFixed(0)} vs ${DISC_AREA.toFixed(0)})`, () => {
    assert.ok(Math.abs(d7.cx - discX(7)) < 0.6, 'the harness mapping is right');
    assert.ok(Math.abs(d7.cy - (CY + 0.5)) < 0.6);
    assert.ok(Math.abs(d7.area / DISC_AREA - 1) < 0.05);
  });

  // 1. argument errors
  const shape = await run('editor.addShapeLayer', { opts: { type: 'rectangle', x: 100, y: 100, width: 40, height: 40, name: 'not video' } });
  const shapeId = typeof shape.result === 'string' ? shape.result : shape.activeLayerId;
  const eShape = await runErr('agent.setTimeRemap', { layerId: shapeId, keys: [{ frame: 0, seconds: 0 }] });
  const eBoth = await runErr('agent.setTimeRemap', { layerId: clipId, keys: [{ frame: 0, seconds: 0, sourceFrame: 1 }] });
  const eEmpty = await runErr('agent.setTimeRemap', { layerId: clipId, keys: [] });
  const eBakeShape = await runErr('agent.bakeFlowFrames', { layerId: shapeId });
  const eOpt = await runErr('agent.bakeFlowFrames', { layerId: clipId, options: { speed: 2 } });
  const eFactor = await runErr('agent.bakeFlowFrames', { layerId: clipId, options: { factor: 1 } });
  await run('history.undo', {});
  check('clear argument errors: remap / bake on a shape, a key with seconds AND sourceFrame, no keys, unknown option, factor 1', () => {
    assert.match(eShape, /Time Remap needs a video layer/);
    assert.match(eBoth, /exactly one of seconds \/ sourceFrame/);
    assert.match(eEmpty, /non-empty array/);
    assert.match(eBakeShape, /flow frames need a video layer/);
    assert.match(eOpt, /unknown option "speed"/);
    assert.match(eFactor, /"factor" must be an integer from 2 to 16/);
  });

  // 2. the 5x slow-down
  const remap = (await run('agent.setTimeRemap', { layerId: clipId, keys: [{ frame: 0, sourceFrame: 4 }, { frame: 50, sourceFrame: 14 }] })).result;
  const withRemap = await layer(clipId);
  await run('history.undo', {});
  const undone = await layer(clipId);
  await run('history.redo', {});
  check(`agent.setTimeRemap: 2 keys, source frames ${remap.sourceFrames.join('-')} over comp 0-50 in one undo step (undo: ${undone.video.timeRemap ? 'remap left' : 'no remap'})`, () => {
    assert.deepEqual(remap.sourceFrames, [4, 14]);
    assert.equal(withRemap.video.timeRemap.keyframes.length, 2);
    assert.ok(Math.abs(withRemap.video.timeRemap.keyframes[1].value - 14 / 30) < 1e-9);
    assert.equal(undone.video.timeRemap, undefined);
  });
  const pos = (f) => 4 + 0.2 * f;
  const stepped = disc((await render('stepped-f12', 12)).img);
  await run('editor.updateLayerProperty', { layerId: clipId, path: 'video.frameBlend', value: true });
  const mixed = disc((await render('mixed-f12', 12)).img);
  await run('history.undo', {});
  const srcF10 = (await render('source-f10', 10)).img;

  // 3. the bake
  const t0 = Date.now();
  const bake = (await run('agent.bakeFlowFrames', { layerId: clipId, options: { startFrame: 0, endFrame: 50 } }, 3600000)).result;
  const secs = (Date.now() - t0) / 1000;
  const baked = await layer(clipId);
  check(`agent.bakeFlowFrames: auto factor ${bake.factor} for the 5x stretch (slowest step ${bake.slowestStep.toFixed(3)}), source ${bake.startFrame}-${bake.endFrame} -> ${bake.totalFrames} frames ${bake.width}x${bake.height} (flow grid ${bake.flowWidth}x${bake.flowHeight}) in ${secs.toFixed(1)} s (${bake.secondsPerPair} s a pair in ${bake.workers} workers, ${bake.encoder}); motion ${bake.meanMotionPx} px mean / ${bake.maxMotionPx} px max, ${(bake.occluded * 100).toFixed(2)}% occluded; attached`, () => {
    assert.deepEqual([bake.factor, bake.startFrame, bake.endFrame, bake.totalFrames, bake.width, bake.height, bake.applied], [5, 4, 14, 51, SW, SH, true]);
    assert.deepEqual(baked.video.flowBake, { assetId: bake.assetId, startFrame: 4, endFrame: 14, factor: 5, quality: 'standard' });
    assert.ok(bake.maxMotionPx >= 10, `the 12 px disc motion is found (max ${bake.maxMotionPx} px)`);
    assert.ok(bake.meanMotionPx > 0.3 && bake.meanMotionPx < 6, `mostly static background (mean ${bake.meanMotionPx} px)`);
  });

  // 4. in-between accuracy
  const rows = [];
  for (const f of [11, 12, 13, 14, 27, 33]) {
    const d = disc((await render(`baked-f${f}`, f)).img);
    rows.push({ f, p: pos(f), dx: d.cx - discX(pos(f)), dy: d.cy - (CY + 0.5), area: d.area / DISC_AREA });
  }
  check(`in-betweens sit where the disc is at the fractional position: ${rows.map((r) => `f${r.f}@${r.p.toFixed(1)} dx ${r.dx.toFixed(2)} area ${(100 * r.area).toFixed(1)}%`).join('; ')}`, () => {
    for (const r of rows) {
      assert.ok(Math.abs(r.dx) <= 1 && Math.abs(r.dy) <= 1, `f${r.f}: centroid off by ${r.dx.toFixed(2)}, ${r.dy.toFixed(2)}`);
      assert.ok(Math.abs(r.area - 1) <= 0.08, `f${r.f}: a whole disc (area ${(100 * r.area).toFixed(1)}%)`);
    }
  });
  const bakedF12 = rows.find((r) => r.f === 12).area;
  check(`without the bake the clip steps (f12 shows source frame 6: centroid lags ${(discX(pos(12)) - stepped.cx).toFixed(2)} px) and Frame Mix ghosts (solid disc ${(100 * mixed.area / DISC_AREA).toFixed(1)}% vs ${(100 * bakedF12).toFixed(1)}% baked: the two half-strength crescents are not disc)`, () => {
    assert.ok(discX(pos(12)) - stepped.cx > 4, 'stepping lags the true position');
    assert.ok(bakedF12 - mixed.area / DISC_AREA >= 0.04, 'a cross-dissolve does not show one solid disc');
  });

  // 5. on an exact source frame the bake frame is the source frame
  const bakedF10 = (await render('baked-f10', 10)).img;
  const exactDiff = mad(bakedF10, srcF10);
  check(`on an exact source frame (f10 = source 6 = bake frame 10) the bake matches the source (mean abs diff ${exactDiff.toFixed(2)} / 255)`, () => {
    assert.ok(exactDiff < 3, 'no colour or position shift from the re-encode');
  });

  // 6. undo / redo
  await run('history.undo', {});
  const u = await layer(clipId);
  await run('history.redo', {});
  const r2 = await layer(clipId);
  check(`undo removes the bake (${u.video.flowBake ? 'still there' : 'gone'}), redo puts it back`, () => {
    assert.equal(u.video.flowBake, undefined);
    assert.equal(r2.video.flowBake.assetId, bake.assetId);
  });

  // 7. .ffx round trip
  const before = await render('before-reload-f12', 12);
  const FFX = join(OUT, 'flow.ffx');
  await mcp.call('export_project', { path: FFX }, { timeoutMs: 600000 });
  await mcp.call('import_project', { path: FFX }, { timeoutMs: 600000 });
  const st2 = await mcp.call('get_state');
  const clip2 = st2.layers.find((l) => l.name === clip.name);
  const c2 = await layer(clip2.id);
  const after = await render('after-reload-f12', 12);
  check(`export_project -> import_project keeps the bake (asset ${bake.assetId} -> ${c2.video.flowBake?.assetId}); f12 renders byte-identical (${readFileSync(after.path).equals(readFileSync(before.path))})`, () => {
    assert.ok(c2.video.flowBake && c2.video.flowBake.assetId !== c2.video.assetId);
    assert.deepEqual([c2.video.flowBake.startFrame, c2.video.flowBake.endFrame, c2.video.flowBake.factor], [4, 14, 5]);
    assert.ok(readFileSync(after.path).equals(readFileSync(before.path)));
  });

  // 8. real export
  const MP4 = join(OUT, 'flow-export.mp4');
  await mcp.call('export_mp4', { path: MP4, width: 540, height: 960, includeAudio: false }, { timeoutMs: 1800000 });
  const diffs = [];
  for (const f of [12, 27]) {
    const ex = execFileSync('ffmpeg', ['-loglevel', 'error', '-i', MP4, '-vf', `select=eq(n\\,${f}),scale=540:960:in_color_matrix=bt709:in_range=tv`, '-vframes', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { maxBuffer: 64 << 20 });
    const ref = (await render(`export-ref-f${f}`, f, 540)).img;
    diffs.push(mad({ px: ex }, ref));
  }
  check(`export_mp4 inside the bake range matches render_frame (mean abs diff ${diffs.map((d) => d.toFixed(2)).join(' / ')} / 255)`, () => {
    for (const d of diffs) assert.ok(d < 8);
  });

  // optional: the founder clip (local only, nothing committed)
  const founder = process.env.FLASHFX_FOUNDER_CLIP;
  if (founder && existsSync(founder)) {
    await mcp.call('create_project', { name: 'B98 founder flow', format: 'short', frameRate: FPS, durationFrames: 90, uiMode: 'pro' }, { timeoutMs: 400000 });
    const fi = await mcp.call('import_media', { path: founder }, { timeoutMs: 600000 });
    const fid = fi.activeLayerId;
    await run('agent.setClipTiming', { layerId: fid, timing: { startFrame: 0, sourceStart: 0, durationFrames: 80, speed: 1 } });
    await run('agent.setTimeRemap', { layerId: fid, keys: [{ frame: 0, sourceFrame: 165 }, { frame: 75, sourceFrame: 180 }] });
    const steppedJumps = [];
    let prevImg = null;
    for (let f = 10; f <= 20; f++) { const im = (await render(`founder-stepped-f${f}`, f, 540)).img; if (prevImg) steppedJumps.push(mad(im, prevImg)); prevImg = im; }
    const tf = Date.now();
    const fb = (await run('agent.bakeFlowFrames', { layerId: fid, options: { startFrame: 0, endFrame: 75 } }, 3600000)).result;
    const fsecs = (Date.now() - tf) / 1000;
    const bakedJumps = [];
    prevImg = null;
    for (let f = 10; f <= 20; f++) { const im = (await render(`founder-baked-f${f}`, f, 540)).img; if (prevImg) bakedJumps.push(mad(im, prevImg)); prevImg = im; }
    const spread = (a) => `${Math.min(...a).toFixed(2)}..${Math.max(...a).toFixed(2)}`;
    check(`founder clip (local): source ${fb.startFrame}-${fb.endFrame} x${fb.factor} -> ${fb.totalFrames} frames ${fb.width}x${fb.height} in ${fsecs.toFixed(1)} s (${fb.secondsPerPair} s a pair, ${fb.workers} workers); motion ${fb.meanMotionPx} px mean / ${fb.maxMotionPx} px max, ${(fb.occluded * 100).toFixed(2)}% occluded; frame-to-frame change f10-20 stepped ${spread(steppedJumps)} vs baked ${spread(bakedJumps)} (frames in ${OUT})`, () => {
      assert.equal(fb.factor, 5);
      assert.equal(fb.totalFrames, 76);
    });
  }
} finally {
  await mcp.close();
}
console.log(`\ngpu:flow-bake - ${passed} checks passed`);
