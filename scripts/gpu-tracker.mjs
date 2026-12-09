// gpu:tracker (B99): the point tracker through the real MCP path, on a SYNTHETIC clip (ffmpeg: a textured disc that
// moves along a curved path and turns 1.5 degrees a frame over a static textured background, a flat occluder over
// it on source frames 34-39; ground truth analytic), with the real WebCodecs decode, the real resolver and the real
// renderer:
//   1. clear argument errors (not a video layer, a point off the picture, unknown option, rotation without point2);
//   2. agent.trackPoint forward -> a new controller layer: every tracked frame within 0.5 source px of the analytic
//      point, the occluded frames flagged lost (never keyed), re-acquired after; the controller's keys == the track;
//      one undo step;
//   3. pixel proof on a ROTATED, non-uniformly scaled clip: a red marker keyed by the track (offset none) is drawn
//      by render_frame on the analytic feature position (the source -> comp mapping is the renderer's);
//   4. two points + rotation / scale: rotation keys follow the disc's turn, scale stays 1;
//   5. backward tracking (end before start); 6. a retimed clip (speed 0.5) tracks the source frames it shows;
//   7. export_project -> import_project keeps the keys and the frame renders byte-identical.
// Optional local-only founder run: FLASHFX_FOUNDER_CLIP=<path> tracks a point near the muzzle over comp frames
// 90-270 and prints notes (frames written to the OS temp dir only; nothing committed).
// Writes only to the OS temp dir. Local only (Chrome + a GPU + ffmpeg):  npm run gpu:tracker
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectFlashFx } from '../mcp/examples/lib/mcp-client.mjs';
import { decodePng } from './lib/mcp-pixels.mjs';

const OUT = process.env.FLASHFX_GPU_OUT ?? join(tmpdir(), 'flashfx-gpu-tracker');
mkdirSync(OUT, { recursive: true });
const SW = 360, SH = 640, FPS = 30, FRAMES = 60, R = 75;
const OCC = [34, 39];
/** Disc centre (geq pixel index space) and turn (rad) at source frame n. */
const cxAt = (n) => 130 + 3 * n + 25 * Math.sin(n / 9);
const cyAt = (n) => 330 + 30 * Math.sin(n / 13);
const angAt = (n) => n * 0.026;
/** An object point (u, v) of the disc in continuous source px (pixel X covers [X, X + 1)). */
const objAt = (n, u, v) => {
  const a = angAt(n);
  return [cxAt(n) + u * Math.cos(a) - v * Math.sin(a) + 0.5, cyAt(n) + u * Math.sin(a) + v * Math.cos(a) + 0.5];
};
const CLIP = join(OUT, 'synthetic-turning-disc.mp4');
if (!existsSync(CLIP)) {
  const cx = '(130+3*N+25*sin(N/9))', cy = '(330+30*sin(N/13))', a = '(N*0.026)';
  const u = `((X-${cx})*cos(${a})+(Y-${cy})*sin(${a}))`, v = `((Y-${cy})*cos(${a})-(X-${cx})*sin(${a}))`;
  const inside = `lte(pow(X-${cx}\\,2)+pow(Y-${cy}\\,2)\\,${R * R})`;
  const occ = `between(N\\,${OCC[0]}\\,${OCC[1]})*between(X\\,150\\,300)*between(Y\\,290\\,400)`;
  const disc = `150+40*sin(${u}/5)*cos(${v}/7)+30*sin((${u}+2*${v})/11)+20*cos((2*${u}-${v})/13)`;
  const bg = '70+30*sin(X/6)*cos(Y/8)+20*sin((X+2*Y)/19)';
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `color=c=gray:size=${SW}x${SH}:rate=${FPS}`, '-t', String(FRAMES / FPS),
    '-vf', `format=yuv444p,geq=lum='if(${occ}\\,128+10*sin(Y/20)\\,if(${inside}\\,${disc}\\,${bg}))':cb='if(${occ}\\,128\\,if(${inside}\\,90\\,128))':cr='if(${occ}\\,128\\,if(${inside}\\,110\\,128))',format=yuv420p`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '30', '-crf', '10', CLIP]);
}

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log(`  ok ${name}`); };

console.log('gpu:tracker');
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
const idOf = (r) => (typeof r.result === 'string' ? r.result : r.activeLayerId);
/** The red marker's centroid in a render (render px == comp px at width 1080). */
const red = (img) => {
  let sx = 0, sy = 0, n = 0;
  for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
    const i = (y * img.width + x) * 4;
    if (img.px[i] > 200 && img.px[i + 1] < 90 && img.px[i + 2] < 90) { sx += x + 0.5; sy += y + 0.5; n++; }
  }
  return n ? [sx / n, sy / n, n] : [NaN, NaN, 0];
};
const occluded = (f) => f >= OCC[0] && f <= OCC[1];

try {
  await mcp.call('create_project', { name: 'B99 point tracker', format: 'short', frameRate: FPS, durationFrames: 90, uiMode: 'pro' }, { timeoutMs: 400000 });
  const imp = await mcp.call('import_media', { path: CLIP }, { timeoutMs: 600000 });
  const clipId = imp.activeLayerId;
  await run('agent.setClipTiming', { layerId: clipId, timing: { startFrame: 0, sourceStart: 0, durationFrames: FRAMES, speed: 1 } });
  const clip = await layer(clipId);
  const P = clip.transform.position.defaultValue, S = clip.transform.scale.defaultValue;
  const toComp = (p, rotDeg = 0, sc = S, pos = P) => {
    const lx = (p[0] - SW / 2) * sc[0], ly = (p[1] - SH / 2) * sc[1], r = rotDeg * Math.PI / 180;
    return [pos[0] + lx * Math.cos(r) - ly * Math.sin(r), pos[1] + lx * Math.sin(r) + ly * Math.cos(r)];
  };
  check(`setup: clip ${SW}x${SH} at (${P.join(', ')}) scale ${S.join(' x ')}`, () => assert.ok(S[0] > 1 && S[1] > 1));

  // 1. argument errors
  const shapeId = idOf(await run('editor.addShapeLayer', { opts: { type: 'rectangle', x: 100, y: 100, width: 40, height: 40, name: 'not video' } }));
  const c0 = toComp(objAt(0, 0, 0));
  const eShape = await runErr('agent.trackPoint', { layerId: shapeId, x: 10, y: 10, startFrame: 0, endFrame: 5 });
  const eOff = await runErr('agent.trackPoint', { layerId: clipId, x: -500, y: 10, startFrame: 0, endFrame: 5 });
  const eOpt = await runErr('agent.trackPoint', { layerId: clipId, x: c0[0], y: c0[1], startFrame: 0, endFrame: 5, options: { speed: 2 } });
  const eRot = await runErr('agent.trackPoint', { layerId: clipId, x: c0[0], y: c0[1], startFrame: 0, endFrame: 5, options: { rotation: true } });
  const eFrame = await runErr('agent.trackPoint', { layerId: clipId, x: c0[0], y: c0[1], startFrame: 80, endFrame: 5 });
  await run('history.undo', {});
  check('clear argument errors: a shape layer, a point off the picture, an unknown option, rotation without point2, a start outside the clip', () => {
    assert.match(eShape, /needs a video layer/);
    assert.match(eOff, /outside the video picture/);
    assert.match(eOpt, /unknown option "speed"/);
    assert.match(eRot, /need a second point/);
    assert.match(eFrame, /outside the clip/);
  });

  // 2. forward -> a new controller
  const t0 = Date.now();
  const fwd = (await run('agent.trackPoint', { layerId: clipId, x: c0[0], y: c0[1], startFrame: 0, endFrame: FRAMES - 1 }, 3600000)).result;
  const secs = (Date.now() - t0) / 1000;
  const errs = fwd.track.filter((s) => s.ok).map((s) => { const g = objAt(s.frame, 0, 0); return Math.hypot(s.sourceX - g[0], s.sourceY - g[1]); });
  const lostFrames = fwd.track.filter((s) => !s.ok).map((s) => s.frame);
  const ctrl = await layer(fwd.applied.layerId);
  const keys = ctrl.transform.position.keyframes;
  check(`forward track (${fwd.frames} frames in ${secs.toFixed(1)} s, ${fwd.trackWidth}x${fwd.trackHeight}): ${fwd.tracked} tracked within ${Math.max(...errs).toFixed(3)} source px (mean ${(errs.reduce((a, b) => a + b, 0) / errs.length).toFixed(3)}), lost ${JSON.stringify(fwd.lostRanges)} (occluder ${OCC.join('-')}), confidence ${fwd.minConfidence}..1`, () => {
    assert.equal(fwd.direction, 'forward');
    assert.ok(Math.max(...errs) < 0.5);
    for (let f = OCC[0]; f <= OCC[1]; f++) assert.ok(lostFrames.includes(f), `frame ${f} must be lost`);
    assert.ok(lostFrames.every((f) => f >= OCC[0] - 1 && f <= OCC[1] + 1), `only the occluded frames are lost: ${lostFrames}`);
    assert.ok(fwd.track.filter((s) => s.frame > OCC[1] + 1).every((s) => s.ok), 're-acquired after the occluder');
  });
  check(`the new controller "${ctrl.name}" (${ctrl.type}) carries ${keys.length} position keys == the tracked comp positions, none on lost frames`, () => {
    assert.equal(ctrl.type, 'group');
    assert.equal(keys.length, fwd.tracked);
    const byFrame = new Map(fwd.track.map((s) => [s.frame, s]));
    for (const k of keys) {
      const s = byFrame.get(k.frame);
      assert.ok(s && s.ok, `key on frame ${k.frame}`);
      assert.ok(Math.hypot(k.value[0] - s.x, k.value[1] - s.y) < 0.01);
    }
  });
  await run('history.undo', {});
  const afterUndo = (await mcp.call('get_state')).layers.some((l) => l.id === fwd.applied.layerId);
  await run('history.redo', {});
  const afterRedo = (await mcp.call('get_state')).layers.some((l) => l.id === fwd.applied.layerId);
  check(`one undo step: undo removes the controller (${!afterUndo}), redo brings it back (${afterRedo})`, () => { assert.equal(afterUndo, false); assert.equal(afterRedo, true); });

  // 3. pixel proof on a rotated, non-uniformly scaled clip
  const ROT = 12, SC = [S[0] * 0.95, S[1] * 1.05], POS = [P[0] + 30, P[1] - 40];
  await run('editor.updateLayerProperty', { layerId: clipId, path: 'transform.rotation.defaultValue', value: ROT });
  await run('editor.updateLayerProperty', { layerId: clipId, path: 'transform.scale.defaultValue', value: SC });
  await run('editor.updateLayerProperty', { layerId: clipId, path: 'transform.position.defaultValue', value: POS });
  const markerId = idOf(await run('editor.addShapeLayer', { opts: { type: 'rectangle', x: 200, y: 200, width: 14, height: 14, name: 'marker', fill: [1, 0, 0, 1] } }));
  await run('agent.bringToFront', { layerIds: [markerId] });
  const m0 = toComp(objAt(0, 0, 0), ROT, SC, POS);
  const onMarker = (await run('agent.trackPoint', { layerId: clipId, x: m0[0], y: m0[1], startFrame: 0, endFrame: FRAMES - 1, targetLayerId: markerId, options: { offset: 'none' } }, 3600000)).result;
  const rows = [];
  for (const f of [0, 17, 31, 52]) {
    const [x, y, n] = red((await render(`marker-f${f}`, f)).img);
    const g = toComp(objAt(f, 0, 0), ROT, SC, POS);
    rows.push({ f, d: Math.hypot(x - g[0], y - g[1]), n });
  }
  check(`render_frame: the marker keyed by the track sits on the feature of a rotated (${ROT} deg) / scaled (${SC.map((v) => v.toFixed(2)).join(' x ')}) clip: ${rows.map((r) => `f${r.f} ${r.d.toFixed(2)} px`).join(', ')} (0.5 source px = ${(0.5 * SC[0]).toFixed(2)} comp px)`, () => {
    assert.equal(onMarker.applied.target, 'layer');
    for (const r of rows) { assert.ok(r.n > 50, `marker visible on f${r.f}`); assert.ok(r.d < 0.5 * Math.max(...SC) + 1, `f${r.f}: ${r.d}`); }
  });

  // 4. two points + rotation / scale
  const pa = toComp(objAt(0, -35, 0), ROT, SC, POS), pb = toComp(objAt(0, 35, 0), ROT, SC, POS);
  const twoRes = (await run('agent.trackPoint', { layerId: clipId, x: pa[0], y: pa[1], startFrame: 0, endFrame: 30, options: { point2: pb, rotation: true, scale: true, name: 'Turn tracker' } }, 3600000)).result;
  const tl = await layer(twoRes.applied.layerId);
  const rk = tl.transform.rotation.keyframes, sk = tl.transform.scale.keyframes;
  // Expected in COMP space: the clip's non-uniform scale makes the comp-space line turn / stretch differently from
  // the disc's turn in source px, so the truth is the analytic comp points' line.
  const line = (f) => { const a = toComp(objAt(f, -35, 0), ROT, SC, POS), b = toComp(objAt(f, 35, 0), ROT, SC, POS); return [b[0] - a[0], b[1] - a[1]]; };
  const l0 = line(0);
  const expRot = (f) => { const l = line(f); let d = (Math.atan2(l[1], l[0]) - Math.atan2(l0[1], l0[0])) * 180 / Math.PI; d -= 360 * Math.round(d / 360); return d; };
  const expSc = (f) => Math.hypot(...line(f)) / Math.hypot(...l0);
  const rotErr = Math.max(...rk.map((k) => Math.abs(k.value - expRot(k.frame))));
  const scErr = Math.max(...sk.map((k) => Math.abs(k.value[0] - expSc(k.frame))));
  check(`two points: rotation keys follow the line between them (${rk.length} keys, 0 -> ${rk[rk.length - 1].value.toFixed(2)} deg vs ${expRot(30).toFixed(2)}; worst ${rotErr.toFixed(3)} deg), scale too (${sk[sk.length - 1].value[0].toFixed(4)} vs ${expSc(30).toFixed(4)}; worst ${scErr.toFixed(4)})`, () => {
    assert.deepEqual(twoRes.applied.channels, ['position', 'rotation', 'scale']);
    assert.ok(rotErr < 0.5 && scErr < 0.01);
  });

  // 5. backward
  const pEnd = toComp(objAt(FRAMES - 1, 0, 0), ROT, SC, POS);
  const bwd = (await run('agent.trackPoint', { layerId: clipId, x: pEnd[0], y: pEnd[1], startFrame: FRAMES - 1, endFrame: 0, options: { target: 'none' } }, 3600000)).result;
  const be = bwd.track.filter((s) => s.ok).map((s) => { const g = objAt(s.frame, 0, 0); return Math.hypot(s.sourceX - g[0], s.sourceY - g[1]); });
  check(`backward (59 -> 0, no keys): ${bwd.tracked} tracked within ${Math.max(...be).toFixed(3)} source px, lost ${JSON.stringify(bwd.lostRanges)}, first sample frame ${bwd.track[0].frame}`, () => {
    assert.equal(bwd.direction, 'backward');
    assert.equal(bwd.applied, null);
    assert.equal(bwd.track[0].frame, FRAMES - 1);
    assert.ok(Math.max(...be) < 0.5);
    assert.ok(bwd.track.filter((s) => s.frame < OCC[0] - 1).every((s) => s.ok), 're-acquired below the occluder');
  });

  // 7. .ffx round trip (before re-timing the clip)
  const before = await render('before-reload-f17', 17);
  const FFX = join(OUT, 'tracker.ffx');
  await mcp.call('export_project', { path: FFX }, { timeoutMs: 600000 });
  await mcp.call('import_project', { path: FFX }, { timeoutMs: 600000 });
  const st2 = await mcp.call('get_state');
  const marker2 = await layer(st2.layers.find((l) => l.name === 'marker').id);
  const after = await render('after-reload-f17', 17);
  check(`export_project -> import_project keeps the marker's ${marker2.transform.position.keyframes.length} track keys; f17 renders byte-identical (${readFileSync(after.path).equals(readFileSync(before.path))})`, () => {
    assert.equal(marker2.transform.position.keyframes.length, onMarker.tracked);
    assert.ok(readFileSync(after.path).equals(readFileSync(before.path)));
  });

  // 6. a retimed clip tracks the source frames it shows
  const clip2 = st2.layers.find((l) => l.type === 'video');
  await run('agent.setClipTiming', { layerId: clip2.id, timing: { startFrame: 0, sourceStart: 0, durationFrames: 80, speed: 0.5 } });
  const half = (await run('agent.trackPoint', { layerId: clip2.id, x: m0[0], y: m0[1], startFrame: 0, endFrame: 40, options: { target: 'none' } }, 3600000)).result;
  const he = half.track.filter((s) => s.ok).map((s) => { const g = objAt(Math.floor(s.sourceFrame + 1e-6), 0, 0); return Math.hypot(s.sourceX - g[0], s.sourceY - g[1]); });
  check(`speed 0.5: comp 0-40 tracks source ${half.sourceStart}-${half.sourceEnd}; the frames repeat in pairs; within ${Math.max(...he).toFixed(3)} source px of the frame each shows`, () => {
    assert.deepEqual([half.sourceStart, half.sourceEnd], [0, 20]);
    assert.equal(half.track[2].sourceX, half.track[3].sourceX);
    assert.ok(Math.max(...he) < 0.5);
  });

  // optional: the founder clip (local only, nothing committed)
  const founder = process.env.FLASHFX_FOUNDER_CLIP;
  if (founder && existsSync(founder)) {
    await mcp.call('create_project', { name: 'B99 founder track', format: 'short', frameRate: FPS, durationFrames: 300, uiMode: 'pro' }, { timeoutMs: 400000 });
    const fi = await mcp.call('import_media', { path: founder }, { timeoutMs: 600000 });
    const fid = fi.activeLayerId;
    await run('agent.setClipTiming', { layerId: fid, timing: { startFrame: 0, sourceStart: 0, durationFrames: 300, speed: 1 } });
    const fl = await layer(fid);
    const fw = fl.video.sourceWidth, fh = fl.video.sourceHeight;
    const sx = Number(process.env.FLASHFX_FOUNDER_X ?? 0.77 * fw), sy = Number(process.env.FLASHFX_FOUNDER_Y ?? 0.37 * fh);
    const tf = Date.now();
    const fr = (await run('agent.trackPoint', { layerId: fid, x: sx, y: sy, startFrame: 90, endFrame: 270, options: { space: 'source', target: 'none', featureSize: Number(process.env.FLASHFX_FOUNDER_FEATURE ?? 21) } }, 3600000)).result;
    const fsecs = (Date.now() - tf) / 1000;
    const ok = fr.track.filter((s) => s.ok);
    const xs = ok.map((s) => s.sourceX), ys = ok.map((s) => s.sourceY);
    const near = (f) => fr.track.filter((s) => Math.abs(s.frame - f) <= 3).map((s) => `${s.frame}:${s.ok ? `${s.sourceX.toFixed(1)},${s.sourceY.toFixed(1)}@${s.confidence.toFixed(2)}` : 'lost'}`).join(' ');
    check(`founder clip (local): source point (${sx.toFixed(1)}, ${sy.toFixed(1)}) of ${fw}x${fh}, comp 90-270 in ${fsecs.toFixed(1)} s: ${fr.tracked} / ${fr.frames} tracked, lost ${JSON.stringify(fr.lostRanges)}, confidence ${fr.minConfidence}..1 (mean ${fr.meanConfidence}); path x ${Math.min(...xs).toFixed(1)}..${Math.max(...xs).toFixed(1)}, y ${Math.min(...ys).toFixed(1)}..${Math.max(...ys).toFixed(1)}; around shot 108: ${near(108)}; 174: ${near(174)}; 258: ${near(258)}; warnings ${JSON.stringify(fr.warnings)}`, () => {
      assert.equal(fr.frames, 181);
    });
  }
} finally {
  await mcp.close();
}
console.log(`\ngpu:tracker - ${passed} checks passed`);
