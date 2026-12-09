// Acceptance harness for the B23 destruction engines + the B101 shatter render (pure). Bundles
// core/destruction/{fracture,cardDance,shatter}.ts (+ the mask packer / CPU coverage twin, resolveFrame and the
// persistence path) and asserts with node:assert: Voronoi shards partition the rect, a frame-pure explosion
// trajectory, the card-dance grid + stagger; then B101: piece masks at rest tile the layer's pixels EXACTLY
// (CPU twin of the mask WGSL, every pixel centre covered once), a moving piece's mask stays on its content
// (mask outline == the stamp's own placement of the outline), blast radius / gravity / fade / cards, the layer's
// own masks ride along, the slot budget, resolveFrame expansion (texture sharing ids, in place, frame-pure),
// sanitize + persistence + clip moves. The GPU side is npm run gpu:shatter.
//   node scripts/verify-destruction.mjs   (or: npm run verify:destruction)

import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Text measurement in node (the resolveFrame text checks): a fixed-advance stand-in for the canvas.
globalThis.OffscreenCanvas = class { constructor(w, h) { this.width = w; this.height = h; } getContext() { return { font: '', textBaseline: 'top', measureText: (s) => ({ width: s.length * 10, actualBoundingBoxLeft: 0, actualBoundingBoxRight: s.length * 10, actualBoundingBoxAscent: 8, actualBoundingBoxDescent: 2 }), setTransform() {}, fillText() {}, strokeText() {}, fillRect() {}, clearRect() {}, save() {}, restore() {}, scale() {}, translate() {} }; } };

const tmp = mkdtempSync(join(tmpdir(), 'destruction-verify-'));
let passed = 0;
function check(name, fn) { fn(); passed++; console.log(`  ✓ ${name}`); }
const near = (a, b, tol) => Math.abs(a - b) <= tol;

async function bundleStdin(contents, name) {
  const outfile = join(tmp, name);
  await build({ stdin: { contents, resolveDir: process.cwd(), sourcefile: 'entry.ts', loader: 'ts' }, bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent' });
  if (typeof globalThis.Worker === 'undefined') {
    globalThis.Worker = class { postMessage() {} terminate() {} addEventListener() {} removeEventListener() {} set onmessage(_v) {} set onerror(_v) {} };
  }
  return import(pathToFileURL(outfile).href);
}

async function bundle(entry, name) {
  const outfile = join(tmp, name);
  await build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent' });
  return import(pathToFileURL(outfile).href);
}

// point-in-polygon (ray cast) for the harness
function inPoly(pt, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1], xj = poly[j][0], yj = poly[j][1];
    if ((yi > pt[1]) !== (yj > pt[1]) && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

try {
  const F = await bundle('src/core/destruction/fracture.ts', 'fracture.mjs');
  const C = await bundle('src/core/destruction/cardDance.ts', 'cardDance.mjs');
  const { fractureVoronoi, polygonArea, shardExplode } = F;
  const { tileGrid, tileMapValue, cardDanceTransform } = C;

  const W = 400, H = 300;

  check('Voronoi shards: each site lies inside its own cell; areas sum to the rect', () => {
    const shards = fractureVoronoi(W, H, 24, 123);
    assert.ok(shards.length >= 20 && shards.length <= 24, `shard count ${shards.length}`);
    for (const s of shards) {
      assert.ok(s.polygon.length >= 3);
      assert.ok(inPoly(s.site, s.polygon), 'site inside its cell');
    }
    const total = shards.reduce((sum, s) => sum + polygonArea(s.polygon), 0);
    assert.ok(near(total, W * H, W * H * 0.02), `cells tile the rect (sum ${total} ~ ${W * H})`);
  });

  check('fracture is deterministic per seed; different seed differs', () => {
    const a = fractureVoronoi(W, H, 16, 7);
    const b = fractureVoronoi(W, H, 16, 7);
    assert.deepEqual(a.map((s) => s.site), b.map((s) => s.site));
    const c = fractureVoronoi(W, H, 16, 8);
    assert.notDeepEqual(a.map((s) => s.site), c.map((s) => s.site));
  });

  check('shardExplode: rest before startFrame; flies outward; frame-pure; fades out', () => {
    const shards = fractureVoronoi(W, H, 12, 3);
    const origin = [0, 0];
    const p = { startFrame: 10, duration: 60, strength: 400, gravity: 500, spin: 180, fps: 30 };
    // a shard whose centroid is to the right of origin flies +x
    const rightShard = shards.reduce((best, s) => (s.centroid[0] > best.centroid[0] ? s : best), shards[0]);
    const idx = shards.indexOf(rightShard);
    assert.deepEqual(shardExplode(rightShard, idx, origin, 5, p), { dx: 0, dy: 0, rotation: 0, opacity: 1 });
    const t = shardExplode(rightShard, idx, origin, 40, p);
    assert.ok(t.dx > 0, `flies +x (dx=${t.dx})`);
    assert.ok(t.opacity < 1 && t.opacity >= 0, 'fading');
    assert.deepEqual(shardExplode(rightShard, idx, origin, 40, p), t, 'frame-pure');
  });

  check('tileGrid covers the layer with cols*rows tiles + full UV coverage', () => {
    const tiles = tileGrid(W, H, 4, 3);
    assert.equal(tiles.length, 12);
    const area = tiles.reduce((s, t) => s + t.width * t.height, 0);
    assert.ok(near(area, W * H, 1e-6), 'tiles cover the layer');
    // UV spans 0..1
    assert.ok(Math.min(...tiles.map((t) => t.u0)) === 0 && Math.max(...tiles.map((t) => t.u1)) === 1);
  });

  check('card map orders tiles (leftToRight increases with column)', () => {
    const tiles = tileGrid(W, H, 4, 1);
    const vals = tiles.map((t) => tileMapValue(t, 4, 1, 'leftToRight'));
    for (let i = 1; i < vals.length; i++) assert.ok(vals[i] > vals[i - 1], 'monotonic L->R');
    assert.ok(tileMapValue(tiles[0], 4, 1, 'random') >= 0 && tileMapValue(tiles[0], 4, 1, 'random') <= 1);
  });

  check("card-dance 'in': settled frame = identity (layer reassembles); before start = displaced", () => {
    const tiles = tileGrid(W, H, 3, 3);
    const p = { cols: 3, rows: 3, map: 'leftToRight', startFrame: 0, tileDuration: 20, stagger: 30, direction: 'in', distance: 200, fps: 30 };
    // long after everything settles -> identity for every tile
    for (const t of tiles) {
      const tr = cardDanceTransform(t, 500, p);
      assert.ok(near(tr.dx, 0, 1e-6) && near(tr.dy, 0, 1e-6) && near(tr.rotation, 0, 1e-6), 'settled = no offset');
      assert.ok(near(tr.opacity, 1, 1e-6) && near(tr.scale, 1, 1e-6), 'settled = full opacity/scale');
    }
    // before its start a tile is displaced/faded
    const last = tiles[tiles.length - 1];
    const early = cardDanceTransform(last, -5, p);
    assert.ok(Math.hypot(early.dx, early.dy) > 1 && early.opacity < 0.5, 'not yet assembled');
    // frame-pure
    assert.deepEqual(cardDanceTransform(last, 12, p), cardDanceTransform(last, 12, p));
  });

  // ── B101: shatter render ────────────────────────────────────────────────────────────────────────────
  const B = await bundleStdin(`
    export * from './src/core/destruction/shatter';
    export { packMaskSlots, maskStackCoverage, freeformSlotNeed, FREEFORM_MASK_TYPE, MASK_SLOT_FLOATS } from './src/core/maskCoverage';
    export { maskPathToComp } from './src/core/maskPath';
    export { resolveFrame } from './src/core/interpolation';
    export { createComposition, createImageLayer, createVideoLayer, createTextLayer, createMask, createKeyframe } from './src/core/factory';
    export { shiftLayerKeyframes } from './src/core/trackPlacement';
    export { validateComposition } from './src/project-system/services/validation';
  `, 'shatter.mjs');
  const {
    sanitizeShatter, SHATTER_DEFAULTS, MAX_SHATTER_PIECES, MAX_SHATTER_STAMPS, shatterPieces, layerToComp, compToLayer, expandShatter,
    pieceMask, packMaskSlots, maskStackCoverage, freeformSlotNeed, FREEFORM_MASK_TYPE, MASK_SLOT_FLOATS, maskPathToComp,
    resolveFrame, createComposition, createImageLayer, createVideoLayer, createTextLayer, createMask, shiftLayerKeyframes, validateComposition,
    rigidPoint, pieceRigid,
  } = B;

  const world = { positionX: 300, positionY: 220, rotation: 17, scaleX: 1.3, scaleY: 0.8, anchorX: 12, anchorY: -7, opacity: 1, positionZ: 0, rotationX: 0, rotationY: 0 };
  const BW = 160, BH = 100;
  const imgEntry = (id = 'L') => ({ id, visible: true, blendMode: 'normal', transform: { ...world }, image: { assetId: 'a', sourceWidth: BW, sourceHeight: BH, filters: {}, colorCorrection: {}, effects: [] }, layerType: 'image' });
  const sh = (o) => sanitizeShatter({ ...SHATTER_DEFAULTS, ...o });
  const job = (s, frame, extra = {}) => ({ shatter: s, frame, fps: 30, world, boxW: BW, boxH: BH, margin: 0, entries: [imgEntry()], ...extra });
  const blockOf = (masks) => { const b = new Float32Array(8 * MASK_SLOT_FLOATS); const n = packMaskSlots(masks, b, 0); return { b, n }; };

  check('B101 sanitize: defaults fill, numbers clamp, pieces <= 64, cols x rows <= 64, bad input -> undefined', () => {
    const s = sanitizeShatter({ pieces: 999, cols: 16, rows: 16, force: -5, mode: 'nope', order: 'zigzag', impactX: 'x' });
    assert.equal(s.pieces, MAX_SHATTER_PIECES);
    assert.ok(s.cols * s.rows <= MAX_SHATTER_PIECES, `${s.cols} x ${s.rows}`);
    assert.equal(s.force, 0);
    assert.equal(s.mode, 'shatter');
    assert.equal(s.order, SHATTER_DEFAULTS.order);
    assert.equal(s.impactX, 0.5);
    assert.equal(sanitizeShatter(null), undefined);
    assert.equal(sanitizeShatter([1]), undefined);
    assert.deepEqual(sanitizeShatter(SHATTER_DEFAULTS), { ...SHATTER_DEFAULTS });
  });

  check('B101 layerToComp == the renderer vertex placement; compToLayer inverts it', () => {
    // vs = R(rot) (local - anchor) + anchor + pos, local = (uv - 0.5) * size * scale
    for (const [u, v] of [[0, 0], [1, 0], [0.3, 0.7], [1, 1]]) {
      const lx = (u - 0.5) * BW * world.scaleX - world.anchorX, ly = (v - 0.5) * BH * world.scaleY - world.anchorY;
      const r = world.rotation * Math.PI / 180;
      const ex = lx * Math.cos(r) - ly * Math.sin(r) + world.anchorX + world.positionX;
      const ey = lx * Math.sin(r) + ly * Math.cos(r) + world.anchorY + world.positionY;
      const [x, y] = layerToComp(world, [(u - 0.5) * BW, (v - 0.5) * BH]);
      assert.ok(near(x, ex, 1e-9) && near(y, ey, 1e-9));
      const back = compToLayer(world, [x, y]);
      assert.ok(near(back[0], (u - 0.5) * BW, 1e-9) && near(back[1], (v - 0.5) * BH, 1e-9));
    }
  });

  check('B101 shards tile the layer EXACTLY at rest: every pixel centre covered by exactly one piece (CPU mask twin)', () => {
    const s = sh({ pieces: 24, seed: 7, force: 0, spin: 0, gravity: 0, startFrame: 10 });
    const stamps = expandShatter(job(s, 11)); // past the impact, but nothing moves: drawn as pieces at rest
    assert.equal(stamps.length, shatterPieces(s, BW, BH, 0).length);
    const blocks = stamps.map((st) => blockOf(st.masks));
    for (const { b, n } of blocks) {
      assert.equal(Math.round(b[0]), FREEFORM_MASK_TYPE);
      assert.equal(Math.round(b[5]), 1, 'packed as a polyline');
      assert.ok(n <= 8);
    }
    let inside = 0, bad = 0, holes = 0;
    for (let y = 100; y < 360; y++) {
      for (let x = 150; x < 460; x++) {
        const px = x + 0.5, py = y + 0.5;
        const P = compToLayer(world, [px, py]);
        if (Math.abs(P[0]) >= BW / 2 || Math.abs(P[1]) >= BH / 2) continue;
        inside++;
        let sum = 0, cover = 1;
        for (const { b, n } of blocks) { const a = maskStackCoverage(b, 0, n, px, py); sum += a; cover *= 1 - a; }
        if (Math.abs(sum - 1) > 1e-6) bad++;
        if (1 - cover < 1 - 1e-6) holes++;
      }
    }
    assert.ok(inside > 10000, `pixels inside ${inside}`);
    assert.ok(bad <= Math.ceil(inside * 0.001), `${bad} / ${inside} pixel centres not covered exactly once`);
    assert.ok(holes <= Math.ceil(inside * 0.001), `${holes} holes`);
    // ...and the stamps sit exactly on the source (bit-identical transforms, no masks of its own moved)
    for (const st of stamps) assert.deepEqual(st.transform, world);
  });

  check('B101 a moving piece keeps its content: mask outline == the stamp placing the piece outline (rotation + scale)', () => {
    const s = sh({ pieces: 16, seed: 3, startFrame: 0, force: 700, spin: 540, gravity: 900 });
    const pieces = shatterPieces(s, BW, BH, 0);
    const stamps = expandShatter(job(s, 9));
    assert.ok(stamps.length > 0);
    let maxErr = 0;
    for (const st of stamps) {
      const idx = Number(st.id.split('#s')[1]);
      const clip = st.masks[st.masks.length - 1];
      const outline = maskPathToComp(clip.vertices, { cx: clip.centerX, cy: clip.centerY, sx: clip.sizeX, sy: clip.sizeY, rotation: clip.rotation });
      pieces[idx].polygon.forEach((P, k) => {
        const viaStamp = layerToComp(st.transform, P);
        maxErr = Math.max(maxErr, Math.hypot(viaStamp[0] - outline[k].position[0], viaStamp[1] - outline[k].position[1]));
      });
      assert.ok(st.transform.rotation !== world.rotation || st.transform.positionX !== world.positionX, 'piece moved');
      assert.ok(clip.feather > 0 && clip.feather <= 0.5, 'a moving edge is anti-aliased');
    }
    assert.ok(maxErr < 1e-6, `max outline error ${maxErr}`);
    // cards scale pieces about their pivot: same invariant
    const c = sh({ mode: 'cards', cols: 4, rows: 3, startFrame: 0, direction: 'out', tileFrames: 20, stagger: 10 });
    const cp = shatterPieces(c, BW, BH, 0);
    const cs = expandShatter(job(c, 8));
    for (const st of cs) {
      const idx = Number(st.id.split('#s')[1]);
      const clip = st.masks[st.masks.length - 1];
      const outline = maskPathToComp(clip.vertices, { cx: clip.centerX, cy: clip.centerY, sx: clip.sizeX, sy: clip.sizeY, rotation: clip.rotation });
      cp[idx].polygon.forEach((P, k) => {
        const v = layerToComp(st.transform, P);
        assert.ok(Math.hypot(v[0] - outline[k].position[0], v[1] - outline[k].position[1]) < 1e-6);
      });
    }
  });

  check('B101 rest + frame purity: null before / at the impact; scrubbing order never changes a frame', () => {
    const s = sh({ pieces: 20, seed: 11, startFrame: 30 });
    assert.equal(expandShatter(job(s, 10)), null);
    assert.equal(expandShatter(job(s, 30)), null);
    const a = JSON.stringify(expandShatter(job(s, 47)));
    expandShatter(job(s, 90)); expandShatter(job(s, 31)); expandShatter(job(sh({ pieces: 20, seed: 12, startFrame: 30 }), 47));
    assert.equal(JSON.stringify(expandShatter(job(s, 47))), a);
    assert.notEqual(JSON.stringify(expandShatter(job(sh({ pieces: 20, seed: 12, startFrame: 30 }), 47))), a, 'the seed changes the layout');
  });

  check('B101 blast: shards fly away from the impact point, gravity pulls down, fade holds then clears', () => {
    const s = sh({ pieces: 24, seed: 5, startFrame: 0, impactX: 0.2, impactY: 0.5, spin: 0, gravity: 0, fadeFrames: 40 });
    const pieces = shatterPieces(s, BW, BH, 0);
    const impact = layerToComp(world, [(0.2 - 0.5) * BW, 0]);
    const at = (f, ss = s) => expandShatter(job(ss, f));
    for (const st of at(10)) {
      const p = pieces[Number(st.id.split('#s')[1])];
      const pivot = layerToComp(world, p.pivot);
      const moved = [st.transform.positionX - world.positionX, st.transform.positionY - world.positionY];
      const out = [pivot[0] - impact[0], pivot[1] - impact[1]];
      assert.ok(moved[0] * out[0] + moved[1] * out[1] > 0, 'flies outward');
      assert.equal(st.transform.opacity, 1, 'full opacity in the first half of the fade');
    }
    const g = sh({ ...s, gravity: 2000, force: 0 });
    const dy = (f) => at(f, g)[0].transform.positionY - world.positionY;
    assert.ok(near(dy(20) / dy(10), 4, 1e-6), `gravity is quadratic (${dy(20) / dy(10)})`);
    const late = at(30);
    assert.ok(late.every((st) => st.transform.opacity < 1 && st.transform.opacity > 0), 'fading');
    assert.equal(at(40).length, 0, 'gone at fadeFrames');
    assert.ok(at(400, sh({ ...s, fadeFrames: 0 })).length > 0, 'fadeFrames 0 = never fade');
  });

  check('B101 motion blur: a static layer with motion blur on -> each flying shard streaks along its own flight, resting ones stay sharp', () => {
    const s = sh({ pieces: 20, seed: 6, startFrame: 0, radius: 60, impactX: 0.1, impactY: 0.1 });
    const blurCtx = { shutter: 180, phase: 0, prevFrame: 9, prevWorld: world };
    const stamps = expandShatter(job(s, 10, { blur: blurCtx, mainIds: new Set(['L']) }));
    const flying = stamps.filter((st) => st.transform.positionX !== world.positionX || st.transform.rotation !== world.rotation);
    const resting = stamps.filter((st) => !flying.includes(st));
    assert.ok(flying.length > 0 && resting.length > 0);
    for (const st of flying) {
      assert.ok(st.motionBlur, 'a flying shard carries a blur');
      const prev = expandShatter(job(s, 9)).find((p) => p.id === st.id);
      assert.ok(near(st.motionBlur.vx, (st.transform.positionX + st.transform.anchorX) - (prev.transform.positionX + prev.transform.anchorX), 1e-6), 'velocity = its own frame-to-frame motion');
    }
    for (const st of resting) assert.equal(st.motionBlur, undefined);
    assert.ok(expandShatter(job(s, 10)).every((st) => st.motionBlur === undefined), 'no blur without the layer motion blur');
  });

  check('B101 blast radius: shards beyond it stay in place (exact source transform), the ones inside fly', () => {
    const s = sh({ pieces: 40, seed: 9, startFrame: 0, impactX: 0.1, impactY: 0.1, radius: 70 });
    const stamps = expandShatter(job(s, 15));
    const stay = stamps.filter((st) => st.transform.positionX === world.positionX && st.transform.positionY === world.positionY && st.transform.rotation === world.rotation);
    assert.ok(stay.length > 0 && stay.length < stamps.length, `${stay.length} of ${stamps.length} stay`);
    for (const st of stay) assert.equal(st.masks[st.masks.length - 1].feather, 0, 'a resting piece keeps a hard edge');
  });

  check('B101 cards: out = rest before the start, tiles leave in order; in = invisible before, the layer after', () => {
    const out = sh({ mode: 'cards', cols: 4, rows: 2, order: 'leftToRight', direction: 'out', startFrame: 10, tileFrames: 10, stagger: 20 });
    assert.equal(expandShatter(job(out, 5)), null);
    const mid = expandShatter(job(out, 16));
    assert.equal(mid.length, 8);
    const moved = (st) => Math.hypot(st.transform.positionX - world.positionX, st.transform.positionY - world.positionY) > 1e-9 || st.transform.rotation !== world.rotation;
    const byCol = (st) => Number(st.id.split('#s')[1]) % 4;
    assert.ok(mid.filter((st) => byCol(st) === 0).every(moved), 'first column moving');
    assert.ok(mid.filter((st) => byCol(st) === 3).every((st) => !moved(st)), 'last column still at rest');
    const inn = sh({ ...out, direction: 'in' });
    assert.deepEqual(expandShatter(job(inn, 5)), [], 'nothing visible before the tiles fly in');
    assert.equal(expandShatter(job(inn, 200)), null, 'settled: the layer itself');
  });

  check('B101 the layer\'s own masks ride along with each piece; piece mask last + intersect; budget fits', () => {
    const s = sh({ pieces: 12, seed: 2, startFrame: 0, spin: 720 });
    const own = { type: 'ellipse', centerX: 310, centerY: 225, sizeX: 120, sizeY: 80, rotation: 5, feather: 2, invert: false, opacity: 1, points: 6, innerRadius: 10, mode: 'add', expansion: 1 };
    const e = { ...imgEntry(), masks: [own, { ...own, mode: 'subtract', centerX: 290 }] };
    const stamps = expandShatter(job(s, 12, { entries: [e] }));
    const pieces = shatterPieces(s, BW, BH, 0);
    for (const st of stamps) {
      assert.equal(st.masks.length, 3);
      const clip = st.masks[2];
      assert.equal(clip.mode, 'intersect');
      assert.ok(clip.polygon === true && clip.vertices.length >= 3);
      const p = pieces[Number(st.id.split('#s')[1])];
      const motion = { dx: clip.centerX - layerToComp(world, p.pivot)[0], dy: clip.centerY - layerToComp(world, p.pivot)[1], rotation: clip.rotation - world.rotation, scale: 1, opacity: 1 };
      const rigid = pieceRigid(p, world, motion);
      const c = rigidPoint(rigid, [own.centerX, own.centerY]);
      assert.ok(near(st.masks[0].centerX, c[0], 1e-6) && near(st.masks[0].centerY, c[1], 1e-6), 'own mask moved with the piece');
      assert.ok(near(st.masks[0].rotation, own.rotation + motion.rotation, 1e-9));
      const { b, n } = blockOf(st.masks);
      assert.ok(n <= 8);
      // the piece outline is encoded whole (polyline, exact vertex count) after the two parametric masks
      assert.equal(Math.round(b[2 * MASK_SLOT_FLOATS]), FREEFORM_MASK_TYPE);
      assert.equal(Math.round(b[2 * MASK_SLOT_FLOATS + 4]), clip.vertices.length);
      assert.equal(Math.round(b[2 * MASK_SLOT_FLOATS + 5]), 1);
    }
    assert.equal(freeformSlotNeed(8, true), 3);
    assert.equal(freeformSlotNeed(8), 6, 'non-polygon masks pack as before');
    // three big freeform masks of the layer's own: trailing ones are dropped before the piece outline is ever reduced
    const path = (cx) => ({ ...own, type: 'rectangle', centerX: cx, vertices: Array.from({ length: 10 }, (_, k) => ({ position: [0.5 * Math.cos(k * 0.63), 0.5 * Math.sin(k * 0.63)], handleIn: [0.05, 0], handleOut: [-0.05, 0], vertexType: 'smooth' })) });
    const busy = expandShatter(job(s, 12, { entries: [{ ...imgEntry(), masks: [path(300), path(310), path(320)] }] }));
    for (const st of busy) {
      const clip = st.masks[st.masks.length - 1];
      const { b, n } = blockOf(st.masks);
      let slot = 0;
      for (let k = 0; k < st.masks.length - 1; k++) slot += Math.max(1, Math.round(b[slot * MASK_SLOT_FLOATS + 10]));
      assert.ok(slot < n, 'the piece mask is packed');
      assert.equal(Math.round(b[slot * MASK_SLOT_FLOATS + 5]), 1, 'as a polyline');
      assert.equal(Math.round(b[slot * MASK_SLOT_FLOATS + 4]), clip.vertices.length, 'with every vertex');
    }
  });

  check('B101 multi-draw layers (glyph stamps): pieces culled per draw, stamp cap, entry-major ids + pieceOf', () => {
    const s = sh({ pieces: 64, seed: 4, startFrame: 0, force: 10, spin: 0, gravity: 0 });
    const glyph = (j, x) => ({ id: `T#g${j}`, visible: true, blendMode: 'normal', layerType: 'text',
      transform: { ...world, positionX: x, rotation: 0, scaleX: 1, scaleY: 1, anchorX: 0, anchorY: 0 },
      text: { measuredWidth: 10, measuredHeight: 14, fontSize: 12, strokeWidth: 0 } });
    const entries = [glyph(0, 220), glyph(1, 380)];
    const stamps = expandShatter(job(s, 2, { entries, world: { ...world, rotation: 0, scaleX: 1, scaleY: 1, anchorX: 0, anchorY: 0 } }));
    const g0 = stamps.filter((st) => st.pieceOf === 'T#g0'), g1 = stamps.filter((st) => st.pieceOf === 'T#g1');
    assert.ok(g0.length > 0 && g0.length < 64 && g1.length > 0 && g1.length < 64, `culled: ${g0.length}, ${g1.length}`);
    assert.ok(stamps.indexOf(g1[0]) > stamps.indexOf(g0[g0.length - 1]), 'entry-major');
    assert.ok(stamps.every((st) => /#g\d#s\d+$/.test(st.id)));
    const many = Array.from({ length: 10 }, (_, j) => ({ ...imgEntry(`L${j}`) }));
    assert.equal(expandShatter(job(s, 2, { entries: many })).length, MAX_SHATTER_STAMPS);
  });

  check('B101 resolveFrame: a shattered image expands in place after the impact, pieces share its id, frame-pure', () => {
    const SET = { width: 640, height: 480, frameRate: 30, durationFrames: 120, backgroundColor: [0, 0, 0, 1] };
    const comp = createComposition('S', SET);
    const below = createImageLayer('Below', 320, 240, 'b', 640, 480, 'image/png', 0, 120);
    const img = createImageLayer('Pane', 320, 240, 'a', 300, 200, 'image/png', 0, 120);
    const above = createImageLayer('Above', 100, 100, 'c', 50, 50, 'image/png', 0, 120);
    img.shatter = sh({ pieces: 10, seed: 1, startFrame: 20 });
    comp.layers = [below, img, above];
    const ids = (f) => resolveFrame(comp, f).layers.map((l) => l.id);
    const before = ids(20);
    assert.ok(before.includes(img.id) && before.length === 3);
    const after = resolveFrame(comp, 26).layers;
    const pieceIds = after.filter((l) => l.pieceOf === img.id);
    assert.equal(pieceIds.length, 10);
    const order = after.map((l) => l.pieceOf ?? l.id);
    assert.deepEqual([...new Set(order)], before, 'pieces sit in the layer\'s place in the stack');
    const a = JSON.stringify(resolveFrame(comp, 33).layers);
    resolveFrame(comp, 80); resolveFrame(comp, 21);
    assert.equal(JSON.stringify(resolveFrame(comp, 33).layers), a, 'frame-pure');
    // 3D layers are left alone
    img.is3D = true;
    assert.ok(resolveFrame(comp, 26).layers.some((l) => l.id === img.id));
  });

  check('B101 resolveFrame: video pieces + frame-mix overlay keep their texture keys; text breaks its box', () => {
    const SET = { width: 640, height: 480, frameRate: 30, durationFrames: 120, backgroundColor: [0, 0, 0, 1] };
    const comp = createComposition('V', SET);
    const vid = createVideoLayer('Clip', 320, 240, 'v', 320, 180, 10, 30, 120);
    vid.shatter = sh({ pieces: 6, seed: 2, startFrame: 5 });
    const txt = createTextLayer('Word', 300, 200, 'SHATTER', 120);
    txt.shatter = sh({ mode: 'cards', cols: 4, rows: 1, startFrame: 0, direction: 'out', stagger: 0, tileFrames: 30 });
    comp.layers = [vid, txt];
    const rf = resolveFrame(comp, 12).layers;
    const vp = rf.filter((l) => l.layerType === 'video');
    assert.equal(vp.length, 6);
    assert.ok(vp.every((l) => l.pieceOf === vid.id && l.video.assetId === 'v'));
    const tp = rf.filter((l) => l.layerType === 'text');
    assert.equal(tp.length, 4);
    assert.ok(tp.every((l) => l.pieceOf === txt.id && l.text.content === 'SHATTER'));
  });

  check('B101 persistence: validateComposition keeps a sanitized shatter; clip moves shift its start frame', () => {
    const SET = { width: 640, height: 480, frameRate: 30, durationFrames: 120, backgroundColor: [0, 0, 0, 1] };
    const comp = createComposition('P', SET);
    const img = createImageLayer('Pane', 320, 240, 'a', 300, 200, 'image/png', 0, 120);
    img.shatter = { ...SHATTER_DEFAULTS, startFrame: 40, pieces: 300 };
    comp.layers = [img];
    const back = validateComposition(JSON.parse(JSON.stringify(comp)));
    assert.equal(back.layers[0].shatter.startFrame, 40);
    assert.equal(back.layers[0].shatter.pieces, MAX_SHATTER_PIECES);
    const moved = shiftLayerKeyframes(img, 15);
    assert.equal(moved.shatter.startFrame, 55);
    assert.equal(img.shatter.startFrame, 40, 'input untouched');
    const plain = createImageLayer('P2', 0, 0, 'a', 10, 10, 'image/png', 0, 10);
    assert.equal(validateComposition(JSON.parse(JSON.stringify({ ...comp, layers: [plain] }))).layers[0].shatter, undefined);
  });

  console.log(`\n✓ all ${passed} checks passed`);
} catch (err) {
  console.error('\n✖ destruction harness failed:', err && err.stack ? err.stack : err);
  process.exitCode = 1;
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
