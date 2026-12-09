// gpu:matte (B97): Create Silhouette Matte through the real MCP path, on a SYNTHETIC clip (ffmpeg: a person-like
// figure, head + body, moving 6 px per source frame over a busy colour texture; ground truth is analytic), with the
// REAL segmentation model (onnx-community/ormbg-ONNX through transformers.js in the matte worker, WebGPU), the real
// WebCodecs decode / encode and the real renderer:
//   1. argument errors are clear (non-video layer, unknown option, bad model);
//   2. agent.createSilhouetteMatte on a clip playing at 0.5x bakes the 30 source frames it shows into a frame-aligned
//      matte video asset (480x854, no closing frame: the range reaches the source end) and puts the matte layer
//      directly above the clip as its luma track matte (one undo step);
//   3. matte quality + alignment: with the track matte cleared the matte layer draws on top; at six comp frames the
//      thresholded matte has IoU >= 0.94 with the analytic figure at the source frame the clip shows (floor(f / 2)),
//      clearly better than at the neighbouring source frames, and its centroid is within 1.5 source px of the truth
//      (one frame off = 6 px);
//   4. the track-matte composite: inside the figure the matted frame is the footage, outside it is the background;
//   5. the asset as a plain layer (mode 'layer') and an inverted track matte (lumaInv);
//   6. undo removes the matte layer AND the track matte in one step, redo restores both;
//   7. export_project -> import_project keeps the matte asset, layer and track matte (byte-identical frame);
//   8. export_mp4 (the real exporter) matches render_frame with the matte applied;
//   9. a model that cannot load (VITE_MODELS_BASE_URL pointing at a dead host, fresh browser profile) fails with a
//      clear "could not be loaded" error instead of producing a matte.
// The model downloads on first use (about 90 MB, cached in the persistent profile below). Writes only to the OS temp
// dir; commits nothing. Local only (Chrome + a GPU + ffmpeg + network on first run):  npm run gpu:matte
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectFlashFx } from '../mcp/examples/lib/mcp-client.mjs';
import { decodePng } from './lib/mcp-pixels.mjs';

const OUT = process.env.FLASHFX_GPU_OUT ?? join(tmpdir(), 'flashfx-gpu-matte');
const PROFILE = process.env.FLASHFX_MATTE_PROFILE ?? join(tmpdir(), 'flashfx-gpu-matte-profile');
mkdirSync(OUT, { recursive: true });
const SW = 480, SH = 854, FPS = 30, FRAMES = 30;
const CY = 470, RX = 78, RY = 190, HEAD_R = 58, HEAD_DY = 250;
const cxAt = (n) => 120 + 6 * n;
/** Inside the figure at source frame n (source px centre coordinates). */
const inFigure = (n, x, y) => {
  const cx = cxAt(n);
  return ((x - cx) / RX) ** 2 + ((y - CY) / RY) ** 2 <= 1 || (x - cx) ** 2 + (y - (CY - HEAD_DY)) ** 2 <= HEAD_R ** 2;
};
const CLIP = join(OUT, 'synthetic-figure.mp4');
if (!existsSync(CLIP)) {
  const cx = '(120+6*N)';
  const body = `lte(pow((X-${cx})/${RX}\\,2)+pow((Y-${CY})/${RY}\\,2)\\,1)`;
  const head = `lte(pow(X-${cx}\\,2)+pow(Y-(${CY}-${HEAD_DY})\\,2)\\,pow(${HEAD_R}\\,2))`;
  const inside = `bitor(${body}\\,${head})`;
  execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', `color=c=gray:size=${SW}x${SH}:rate=${FPS}`, '-t', String(FRAMES / FPS),
    '-vf', `format=yuv444p,geq=lum='if(${inside}\\,205-0.12*(Y-${CY})\\,70+45*sin(X/6)*cos(Y/8)+25*sin((X+2*Y)/19))':cb='if(${inside}\\,108\\,128+38*sin(X/29+Y/41))':cr='if(${inside}\\,165\\,128+38*cos(Y/23-X/37))',format=yuv420p`,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-g', '30', '-crf', '14', CLIP]);
}

let passed = 0;
const check = (name, fn) => { fn(); passed++; console.log(`  ✓ ${name}`); };

console.log('gpu:matte');
let mcp = await connectFlashFx({ server: process.env.FLASHFX_SERVER ?? 'dev', extraArgs: ['--profile', PROFILE] });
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
  await mcp.call('create_project', { name: 'B97 silhouette matte', format: 'short', frameRate: FPS, durationFrames: 90, uiMode: 'pro' }, { timeoutMs: 400000 });
  const imp = await mcp.call('import_media', { path: CLIP }, { timeoutMs: 600000 });
  const clipId = imp.activeLayerId;
  await run('agent.setClipTiming', { layerId: clipId, timing: { startFrame: 0, sourceStart: 0, durationFrames: 60, speed: 0.5 } });
  const clip = await layer(clipId);
  const P = clip.transform.position.defaultValue;
  const S = clip.transform.scale.defaultValue;
  /** Render px (width 1080 == comp px) -> source px. */
  const toSrc = (u, v) => [(u + 0.5 - P[0]) / S[0] + SW / 2, (v + 0.5 - P[1]) / S[1] + SH / 2];
  const lum = (img, i) => 0.2126 * img.px[i * 4] + 0.7152 * img.px[i * 4 + 1] + 0.0722 * img.px[i * 4 + 2];
  /** Thresholded mask of an image + the analytic truth at source frame n, over the clip's footprint. */
  function compare(img, n, pick) {
    let inter = 0, uni = 0, sx = 0, cnt = 0;
    for (let v = 0; v < img.height; v += 2) {
      for (let u = 0; u < img.width; u += 2) {
        const [x, y] = toSrc(u, v);
        if (x < 0 || y < 0 || x >= SW || y >= SH) continue;
        const a = pick(img, v * img.width + u);
        const b = inFigure(n, x, y);
        if (a && b) inter++;
        if (a || b) uni++;
        if (a) { sx += x; cnt++; }
      }
    }
    return { iou: uni ? inter / uni : 1, cx: cnt ? sx / cnt : NaN };
  }
  const figureColour = (img, i) => { const r = img.px[i * 4], g = img.px[i * 4 + 1], b = img.px[i * 4 + 2]; return r > 180 && r - b > 25 && g > 130; };
  const plain = (await render('clip-f21', 21)).img;
  const mapCheck = compare(plain, 10, figureColour);
  check(`setup: the 0.5x clip spans f${clip.inPoint}-${clip.outPoint}, comp px map onto source px (figure colour vs truth at source frame 10: IoU ${mapCheck.iou.toFixed(3)})`, () => {
    assert.deepEqual([clip.inPoint, clip.outPoint, clip.video.playbackRate], [0, 60, 0.5]);
    assert.ok(mapCheck.iou > 0.95, 'the harness mapping is right');
  });

  // 1. argument errors
  const shape = await run('editor.addShapeLayer', { opts: { type: 'rectangle', x: 100, y: 100, width: 40, height: 40, name: 'not video' } });
  const shapeId = typeof shape.result === 'string' ? shape.result : shape.activeLayerId;
  const eShape = await runErr('agent.createSilhouetteMatte', { layerId: shapeId });
  const eOpt = await runErr('agent.createSilhouetteMatte', { layerId: clipId, options: { blur: 3 } });
  const eModel = await runErr('agent.createSilhouetteMatte', { layerId: clipId, options: { model: 'cat' } });
  await run('history.undo', {});
  check(`clear argument errors: non-video ("${eShape.slice(0, 70)}..."), unknown option, bad model`, () => {
    assert.match(eShape, /needs a video layer/);
    assert.match(eOpt, /unknown option "blur"/);
    assert.match(eModel, /"model" must be one of person, portrait/);
  });

  // 2. the bake
  const t0 = Date.now();
  const bake = (await run('agent.createSilhouetteMatte', { layerId: clipId, options: { model: 'person' } }, 3600000)).result;
  const secs = (Date.now() - t0) / 1000;
  const st = await mcp.call('get_state');
  const ids = st.layers.map((l) => l.id);
  const srcNow = await layer(clipId);
  const matte = await layer(bake.layerId);
  const order = (id) => st.tracks.find((t) => t.id === st.layers.find((l) => l.id === id).trackId)?.order;
  check(`agent.createSilhouetteMatte: ${bake.bakedFrames} source frames (${bake.startFrame}-${bake.endFrame}) on ${bake.backend}/${bake.dtype} in ${secs.toFixed(1)} s (${(secs / bake.bakedFrames).toFixed(2)} s a frame incl. model load), ${bake.width}x${bake.height} asset of ${bake.totalFrames} frames, coverage ${bake.meanCoverage}; matte layer directly above the clip (track ${order(bake.layerId)} over ${order(clipId)}), clip track matte "${srcNow.trackMatte}"`, () => {
    assert.deepEqual([bake.startFrame, bake.endFrame, bake.bakedFrames, bake.totalFrames, bake.width, bake.height], [0, 29, 30, 30, SW, SH]);
    assert.equal(bake.model, 'person');
    assert.equal(bake.emptyFrameCount, 0);
    assert.ok(Math.abs(bake.meanCoverage - 0.1394) < 0.01, `coverage ${bake.meanCoverage} vs the analytic 0.1394`);
    assert.equal(bake.trackMatte, 'luma');
    assert.equal(srcNow.trackMatte, 'luma');
    assert.ok(ids.includes(bake.layerId));
    assert.ok(order(bake.layerId) < order(clipId), 'the matte track draws above the clip track');
    assert.deepEqual([matte.inPoint, matte.outPoint, matte.video.playbackRate, matte.video.startOffset, matte.video.muted, matte.video.assetId],
      [srcNow.inPoint, srcNow.outPoint, srcNow.video.playbackRate, srcNow.video.startOffset, true, bake.assetId]);
  });

  // 3. matte quality + alignment (track matte cleared: the matte layer draws on top as white on black)
  await run('editor.setTrackMatte', { layerId: clipId });
  const rows = [];
  for (const f of [3, 10, 21, 33, 46, 59]) {
    const img = (await render(`matte-f${f}`, f)).img;
    const n = Math.floor(f / 2);
    const white = (im, i) => lum(im, i) >= 128;
    const at = compare(img, n, white);
    const prev = n > 0 ? compare(img, n - 1, white).iou : 0;
    const next = n < FRAMES - 1 ? compare(img, n + 1, white).iou : 0;
    rows.push({ f, n, iou: at.iou, prev, next, dx: at.cx - cxAt(n) });
  }
  await run('history.undo', {});
  check(`matte vs the analytic figure at the source frame the clip shows: ${rows.map((r) => `f${r.f}->#${r.n} IoU ${r.iou.toFixed(3)} (±1: ${r.prev.toFixed(2)}/${r.next.toFixed(2)}) dx ${r.dx.toFixed(2)}`).join('; ')}`, () => {
    for (const r of rows) {
      assert.ok(r.iou >= 0.94, `f${r.f}: IoU ${r.iou}`);
      assert.ok(r.iou - Math.max(r.prev, r.next) >= 0.03, `f${r.f}: aligned frame must beat its neighbours`);
      assert.ok(Math.abs(r.dx) <= 1.5, `f${r.f}: centroid off by ${r.dx} source px`);
    }
  });

  // 4. the composite
  const matted = (await render('matted-f21', 21)).img;
  await run('editor.updateLayerProperty', { layerId: clipId, path: 'visible', value: false });
  const bg = (await render('background-f21', 21)).img;
  await run('history.undo', {});
  const diff = (a, b, i) => Math.max(Math.abs(a.px[i * 4] - b.px[i * 4]), Math.abs(a.px[i * 4 + 1] - b.px[i * 4 + 1]), Math.abs(a.px[i * 4 + 2] - b.px[i * 4 + 2]));
  let inOk = 0, inN = 0, outOk = 0, outN = 0;
  for (let v = 0; v < 1920; v += 3) for (let u = 0; u < 1080; u += 3) {
    const [x, y] = toSrc(u, v);
    if (x < 0 || y < 0 || x >= SW || y >= SH) continue;
    const i = v * 1080 + u;
    const deep = inFigure(10, x, y) && inFigure(10, x - 4, y) && inFigure(10, x + 4, y) && inFigure(10, x, y - 4) && inFigure(10, x, y + 4);
    const far = !inFigure(10, x, y) && !inFigure(10, x - 4, y) && !inFigure(10, x + 4, y) && !inFigure(10, x, y - 4) && !inFigure(10, x, y + 4);
    if (deep) { inN++; if (diff(matted, plain, i) <= 10) inOk++; }
    if (far) { outN++; if (diff(matted, bg, i) <= 10) outOk++; }
  }
  check(`luma track matte composite at f21: inside the figure ${(100 * inOk / inN).toFixed(1)}% of ${inN} px are the footage, outside ${(100 * outOk / outN).toFixed(1)}% of ${outN} px are the background`, () => {
    assert.ok(inOk / inN >= 0.98);
    assert.ok(outOk / outN >= 0.98);
  });

  // 5. the asset as a plain aligned layer (mode 'layer'), then undone
  const asLayer = await run('editor.addSilhouetteMatteLayer', { sourceLayerId: clipId, matteAssetId: bake.assetId, opts: { mode: 'layer', name: 'glow source' } });
  const plainLayerImg = (await render('plain-matte-layer-f21', 21)).img;
  const plainSrc = await layer(clipId);
  await run('history.undo', {});
  const plainWhite = compare(plainLayerImg, 10, (im, i) => lum(im, i) >= 128).iou;
  check(`mode "layer": the asset as a plain layer aligned on the clip (white figure IoU ${plainWhite.toFixed(3)}, layer ${asLayer.result}), the clip keeps its matte "${plainSrc.trackMatte}"`, () => {
    assert.ok(plainWhite >= 0.94);
    assert.equal(plainSrc.trackMatte, 'luma');
  });

  // 6. one undo step removes the bake's matte layer AND the track matte; redo puts both back
  await run('history.undo', {});
  const s0 = await mcp.call('get_state');
  const c0 = await layer(clipId);
  await run('history.redo', {});
  const s1 = await mcp.call('get_state');
  const c1 = await layer(clipId);
  check(`undo: matte layer + track matte gone in one step (${s0.layers.length} layers, clip trackMatte ${c0.trackMatte ?? 'none'}); redo: both back (${s1.layers.length} layers, "${c1.trackMatte}")`, () => {
    assert.ok(!s0.layers.some((l) => l.id === bake.layerId));
    assert.equal(c0.trackMatte ?? null, null);
    assert.ok(s1.layers.some((l) => l.id === bake.layerId));
    assert.equal(c1.trackMatte, 'luma');
  });

  // inverted track matte from the same asset (on a clean stack), then undone
  await run('history.undo', {});
  await run('editor.addSilhouetteMatteLayer', { sourceLayerId: clipId, matteAssetId: bake.assetId, opts: { invert: true } });
  const inv = await layer(clipId);
  const invImg = (await render('inverted-f21', 21)).img;
  await run('history.undo', {});
  let invIn = 0, invInN = 0, invOut = 0, invOutN = 0;
  for (let v = 0; v < 1920; v += 3) for (let u = 0; u < 1080; u += 3) {
    const [x, y] = toSrc(u, v);
    if (x < 0 || y < 0 || x >= SW || y >= SH) continue;
    const i = v * 1080 + u;
    const deep = inFigure(10, x, y) && inFigure(10, x - 4, y) && inFigure(10, x + 4, y) && inFigure(10, x, y - 4) && inFigure(10, x, y + 4);
    const far = !inFigure(10, x, y) && !inFigure(10, x - 4, y) && !inFigure(10, x + 4, y) && !inFigure(10, x, y - 4) && !inFigure(10, x, y + 4);
    if (deep) { invInN++; if (diff(invImg, bg, i) <= 10) invIn++; }
    if (far) { invOutN++; if (diff(invImg, plain, i) <= 10) invOut++; }
  }
  check(`invert: trackMatte "${inv.trackMatte}" shows everything but the figure (figure ${(100 * invIn / invInN).toFixed(1)}% background, rest ${(100 * invOut / invOutN).toFixed(1)}% footage)`, () => {
    assert.equal(inv.trackMatte, 'lumaInv');
    assert.ok(invIn / invInN >= 0.98 && invOut / invOutN >= 0.98);
  });

  const none = (await run('agent.createSilhouetteMatte', { layerId: clipId, options: { model: 'person', apply: 'none', startFrame: 20, endFrame: 21 } }, 3600000)).result;
  const sNone = await mcp.call('get_state');
  check(`apply "none" bakes only an asset (source frames ${none.startFrame}-${none.endFrame} for comp f20-21 at 0.5x, ${none.totalFrames} frames incl. the closing black one, no layer added: ${sNone.layers.length} layer)`, () => {
    assert.deepEqual([none.startFrame, none.endFrame, none.totalFrames, none.layerId], [10, 10, 12, undefined]);
    assert.equal(sNone.layers.length, 1);
  });
  const placed = (await run('editor.addSilhouetteMatteLayer', { sourceLayerId: clipId, matteAssetId: bake.assetId })).result;
  const before = await render('before-reload-f21', 21);

  // 7. .ffx round trip
  const FFX = join(OUT, 'matte.ffx');
  await mcp.call('export_project', { path: FFX }, { timeoutMs: 600000 });
  await mcp.call('import_project', { path: FFX }, { timeoutMs: 600000 });
  const st2 = await mcp.call('get_state');
  const clip2 = st2.layers.find((l) => l.name === clip.name);
  const matte2 = st2.layers.find((l) => l.id !== clip2.id && /matte/.test(l.name));
  const c2 = await layer(clip2.id);
  const m2 = await layer(matte2.id);
  const after = await render('after-reload-f21', 21);
  check(`export_project -> import_project keeps the matte asset (${m2.video.assetId}), layer (${placed} -> ${matte2.id}) and track matte "${c2.trackMatte}"; the frame renders byte-identical (${readFileSync(after.path).equals(readFileSync(before.path))})`, () => {
    assert.equal(c2.trackMatte, 'luma');
    assert.ok(m2.video.assetId && m2.video.assetId !== c2.video.assetId);
    assert.ok(readFileSync(after.path).equals(readFileSync(before.path)));
  });

  // 8. real export
  const MP4 = join(OUT, 'matte-export.mp4');
  await mcp.call('export_mp4', { path: MP4, width: 540, height: 960, includeAudio: false }, { timeoutMs: 1800000 });
  const ex = execFileSync('ffmpeg', ['-loglevel', 'error', '-i', MP4, '-vf', 'select=eq(n\\,21),scale=540:960:in_color_matrix=bt709:in_range=tv', '-vframes', '1', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { maxBuffer: 64 << 20 });
  const ref = (await render('export-ref-f21', 21, 540)).img;
  let s = 0;
  for (let i = 0; i < ex.length; i += 4) s += Math.abs(ex[i] - ref.px[i]) + Math.abs(ex[i + 1] - ref.px[i + 1]) + Math.abs(ex[i + 2] - ref.px[i + 2]);
  const madExport = s / (ex.length / 4 * 3);
  check(`export_mp4 with the silhouette matte matches render_frame (mean abs diff ${madExport.toFixed(2)} / 255)`, () => {
    assert.ok(madExport < 8);
  });
} finally {
  await mcp.close();
}

// 9. a model that cannot load: a fresh profile and a dead model host
process.env.VITE_MODELS_BASE_URL = 'http://127.0.0.1:9/';
mcp = await connectFlashFx({ server: 'dev' });
delete process.env.VITE_MODELS_BASE_URL;
try {
  await mcp.call('create_project', { name: 'B97 no model', format: 'short', frameRate: FPS, durationFrames: 30, uiMode: 'pro' }, { timeoutMs: 400000 });
  const imp = await mcp.call('import_media', { path: CLIP }, { timeoutMs: 600000 });
  const r = await mcp.call('run_action', { actionId: 'agent.createSilhouetteMatte', args: { layerId: imp.activeLayerId } }, { allowError: true, timeoutMs: 900000 });
  const msg = String(r.error ?? JSON.stringify(r));
  const st = await mcp.call('get_state');
  check(`no model, no fake matte: "${msg.slice(0, 140)}..." (${st.layers.length} layer, no matte added)`, () => {
    assert.match(msg, /could not be loaded/);
    assert.ok(!st.layers.some((l) => /matte/.test(l.name)));
  });
} finally {
  await mcp.close();
}
console.log(`\ngpu:matte - ${passed} checks passed`);
