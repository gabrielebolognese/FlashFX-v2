// Acceptance harness for the pure half of B100 (depth from a single frame + the Scene3D depth plane). Bundles the
// real modules (core/scene3d/depthPlane.ts, meshes, evaluate, raycast, gpuPack, sanitize, edit, the real
// core/interpolation.ts resolveFrame, codec/exportMath.ts and the WGSL strings of engine/scene3dRenderer.ts) and
// asserts with node:assert:
//  - the 16-bit grid codec + normalizeMeshSource validation;
//  - grid displacement: every vertex lies on the virtual camera's ray through its picture point (zero distortion
//    from the eye), depthScale 0 = flat, the nearest point at (1 - depthScale) x D, picture offsets;
//  - winding (front faces toward the eye), unit normals, UV mapping (u right, v down, corners);
//  - discontinuity cut / fade / keep on a step vs a smooth ramp of the same range;
//  - the depth-map maths: area resampling onto the vertex grid, robust normalization, grey round trip, the
//    twin's bilinear texture sample, the rotation remap (== the renderer's rotateSrcUV);
//  - placement: fitDepthPlaneToCamera faces the orbit camera, its virtual eye IS the camera eye, the picture
//    lands on the source footprint; through evaluateScene3D + the raycast twin the camera sees exactly the
//    picture (hit uv == screen uv) with strong relief, and a camera orbit moves near points more than far ones;
//  - textures: resolver plumbing in evaluate, the real resolveFrame maps a video layer's clip timing (speed,
//    in-point, hold outside the clip, hidden source, deleted source) onto the plane's picture;
//  - gpuPack (textured items carry no pattern), the twin's solid / fringe / blend passes, the sanitizer round
//    trip, the export decode / image collectors, the WGSL module layering.
//   node scripts/verify-depth-plane.mjs   (or: npm run verify:depth-plane)

import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'depth-plane-verify-'));
let passed = 0;
function check(name, fn) { fn(); passed++; console.log(`  ok ${name}`); }
const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg ?? ''} expected ${b}, got ${a} (eps ${eps})`);

try {
  const outfile = join(tmp, 'bundle.mjs');
  await build({
    stdin: {
      contents: `
        export * as dp from './src/core/scene3d/depthPlane';
        export * as meshes from './src/core/scene3d/meshes';
        export * as ev from './src/core/scene3d/evaluate';
        export * as ray from './src/core/scene3d/raycast';
        export * as pack from './src/core/scene3d/gpuPack';
        export * as edit from './src/core/scene3d/edit';
        export * as shading from './src/core/scene3d/shading';
        export * as cam from './src/core/scene3d/camera';
        export { sanitizeScene3D } from './src/core/scene3d/sanitize';
        export * as mat4 from './src/core/mat4';
        export { evaluateKeyframed } from './src/core/keyframeEval';
        export { resolveFrame, videoLayerSourceFrame, resolveScene3DTexture } from './src/core/interpolation';
        export { createComposition, createVideoLayer, createImageLayer, createScene3DLayer, createKeyframe, createPrecompLayer } from './src/core/factory';
        export { collectExportVideoDecodes, collectExportImageAssets } from './src/codec/exportMath';
        export { SCENE3D_WGSL, SCENE3D_TEX_WGSL } from './src/engine/scene3dRenderer';
        export * as models from './src/core/depth/depthModels';
      `,
      resolveDir: process.cwd(), loader: 'ts', sourcefile: 'entry.ts',
    },
    bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent',
  });
  // core/interpolation.ts constructs the (worker-backed) expression manager at import; no expressions run here.
  if (typeof globalThis.Worker === 'undefined') {
    globalThis.Worker = class { postMessage() {} terminate() {} addEventListener() {} removeEventListener() {} set onmessage(_v) {} set onerror(_v) {} };
  }
  const M = await import(pathToFileURL(outfile).href);
  const { dp, meshes, ev, ray, pack, edit, shading, cam, mat4 } = M;
  const evalNumber = (p, f) => (p.keyframes.length ? M.evaluateKeyframed(p, f) : p.defaultValue);
  // mulberry32 (house PRNG) for deterministic fixtures.
  const rng = (seed) => () => { seed |= 0; seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  const gridOf = (cols, rows, f) => { const v = new Float32Array(cols * rows); for (let j = 0; j < rows; j++) for (let i = 0; i < cols; i++) v[j * cols + i] = f(i, j); return dp.encodeDepthGrid(v, cols, rows); };
  const plane = (grid, over = {}) => meshes.normalizeMeshSource({ kind: 'depthPlane', grid, width: 4, aspect: 4 / 3, fov: 40, depthScale: 0.5, ...over });

  check('grid codec: uint16 round trip, malformed data refused, normalizeMeshSource validates + clamps with readable errors', () => {
    const r = rng(7);
    const vals = Array.from({ length: 37 * 23 }, () => r());
    const g = dp.encodeDepthGrid(vals, 37, 23);
    const back = dp.decodeDepthGrid(g);
    assert.equal(back.length, vals.length);
    for (let i = 0; i < vals.length; i++) near(back[i], vals[i], 0.5 / 65535 + 1e-7);
    assert.equal(dp.base64ToBytes('abc'), null);
    assert.equal(dp.base64ToBytes('ab$='), null);
    assert.deepEqual(Array.from(dp.base64ToBytes(dp.bytesToBase64(Uint8Array.from([0, 1, 2, 250, 251])))), [0, 1, 2, 250, 251]);
    assert.equal(dp.decodeDepthGrid({ cols: 37, rows: 22, data: g.data }), null, 'size mismatch');
    assert.throws(() => dp.encodeDepthGrid([0], 1, 1), /2\.\.256/);
    assert.throws(() => meshes.normalizeMeshSource({ kind: 'depthPlane' }), /baked from a depth map/);
    assert.throws(() => meshes.normalizeMeshSource({ kind: 'depthPlane', grid: { cols: 300, rows: 2, data: '' } }), /2\.\.256/);
    assert.throws(() => meshes.normalizeMeshSource({ kind: 'depthPlane', grid: { cols: 37, rows: 22, data: g.data } }), /base64 of 37 x 22/);
    assert.throws(() => plane(g, { edge: 'blur' }), /edge must be one of fill, cut, fade, keep/);
    const m = plane(g, { depthScale: 3, fov: 500, offsetX: 0 });
    assert.equal(m.depthScale, 0.95); assert.equal(m.fov, 150); assert.equal(m.edge, 'fill'); assert.equal(m.offsetX, undefined);
    assert.equal(m.edgeThreshold, dp.DEPTH_EDGE_THRESHOLD_DEFAULT);
  });

  const D_OF = (src) => dp.depthPlaneEyeDistance(src);
  check('zero distortion: every vertex sits on the virtual eye\'s ray through its own picture point (random relief, offsets)', () => {
    const r = rng(11);
    const src = plane(gridOf(21, 17, () => r()), { depthScale: 0.8, offsetX: 0.7, offsetY: -0.4 });
    const g = dp.buildDepthPlaneGeometry(src);
    const D = D_OF(src), H = dp.depthPlaneHeight(src);
    let worst = 0;
    for (let j = 0; j < 17; j++) for (let i = 0; i < 21; i++) {
      const id = j * 21 + i;
      const [x, y, z] = [g.positions[id * 3], g.positions[id * 3 + 1], g.positions[id * 3 + 2]];
      // Ray from (0, 0, D) through the vertex, hit z = 0.
      const t = D / (D - z);
      const px = x * t, py = y * t;
      const ex = 0.7 + (i / 20 - 0.5) * src.width, ey = -0.4 + (0.5 - j / 16) * H;
      worst = Math.max(worst, Math.abs(px - ex), Math.abs(py - ey));
      // And the relief: distance from the eye = D / q.
      const q = 1 + dp.decodeDepthGrid(src.grid)[id] * dp.depthPlaneK(0.8);
      near(Math.hypot(x, y, z - D) / Math.hypot(ex, ey, -D), 1 / q, 2e-5);
    }
    assert.ok(worst < 2e-5, `worst ${worst}`);
  });

  check('depthScale 0 = the flat picture in z = 0; a depth-1 point is (1 - depthScale) x D from the eye', () => {
    const flat = dp.buildDepthPlaneGeometry(plane(gridOf(5, 4, (i, j) => (i + j) / 7), { depthScale: 0 }));
    for (let k = 0; k < flat.positions.length; k += 3) assert.equal(flat.positions[k + 2], 0);
    near(flat.positions[0], -2, 1e-6); near(flat.positions[1], 1.5, 1e-6);
    for (const s of [0.25, 0.5, 0.9]) {
      const src = plane(gridOf(3, 3, (i, j) => (i === 1 && j === 1 ? 1 : 0)), { depthScale: s });
      const g = dp.buildDepthPlaneGeometry(src);
      near(dp.depthPlaneEyeDistance(src) - g.positions[4 * 3 + 2], (1 - s) * dp.depthPlaneEyeDistance(src), 1e-5, `scale ${s}`);
      near(dp.depthPlanePoint(src, 0.5, 0.5, 1)[2], g.positions[4 * 3 + 2], 1e-5);
    }
  });

  check('front faces toward the eye (every triangle CCW from it), unit normals (flat = +Z, a bump leans toward the eye), UVs u right / v down', () => {
    const r = rng(3);
    const src = plane(gridOf(30, 20, (i, j) => 0.5 + 0.4 * Math.sin(i / 4) * Math.cos(j / 5) + 0.02 * r()), { depthScale: 0.6, edge: 'keep' });
    const g = dp.buildDepthPlaneGeometry(src);
    const D = D_OF(src);
    for (let t = 0; t < g.indices.length; t += 3) {
      const P = (k) => [g.positions[g.indices[t + k] * 3], g.positions[g.indices[t + k] * 3 + 1], g.positions[g.indices[t + k] * 3 + 2]];
      const a = P(0), b = P(1), c = P(2);
      const e1 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], e2 = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
      const n = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
      assert.ok(n[0] * -a[0] + n[1] * -a[1] + n[2] * (D - a[2]) > 0, `triangle ${t / 3} faces away`);
    }
    for (let k = 0; k < g.normals.length; k += 3) {
      near(Math.hypot(g.normals[k], g.normals[k + 1], g.normals[k + 2]), 1, 1e-5);
      assert.ok(g.normals[k] * -g.positions[k] + g.normals[k + 1] * -g.positions[k + 1] + g.normals[k + 2] * (D - g.positions[k + 2]) > 0);
    }
    const f = dp.buildDepthPlaneGeometry(plane(gridOf(4, 3, () => 0.3)));
    for (let k = 0; k < f.normals.length; k += 3) assert.deepEqual([f.normals[k], f.normals[k + 1]].map((v) => Math.abs(v) < 1e-6), [true, true]);
    assert.deepEqual([g.uvs[0], g.uvs[1]], [0, 0]);
    assert.deepEqual([g.uvs[(30 * 20 - 1) * 2], g.uvs[(30 * 20 - 1) * 2 + 1]], [1, 1]);
    assert.ok(g.positions[0] < g.positions[3] && g.positions[1] > g.positions[30 * 3 + 1], 'u grows to the right, v downward');
  });

  check('discontinuities: a step is cut exactly along its column (cut / fade), the same range as a smooth ramp is kept, keep never cuts', () => {
    const cols = 9, rows = 5;
    const step = gridOf(cols, rows, (i) => (i < 4 ? 0.1 : 0.9));
    const cut = dp.buildDepthPlaneGeometry(plane(step, { depthScale: 0.5, edge: 'cut' }));
    assert.equal(cut.cut, 2 * (rows - 1));
    assert.equal(cut.indices.length / 3, 2 * (cols - 1) * (rows - 1) - 2 * (rows - 1));
    for (let t = 0; t < cut.indices.length; t += 3) {
      const cs = [0, 1, 2].map((k) => cut.indices[t + k] % cols);
      assert.ok(!(Math.min(...cs) === 3 && Math.max(...cs) === 4), 'no remaining triangle spans the step');
    }
    assert.ok([...cut.alphas].every((a) => a === 1) && cut.minAlpha === 1);
    const ramp = dp.buildDepthPlaneGeometry(plane(gridOf(160, 5, (i) => 0.1 + 0.8 * i / 159), { depthScale: 0.5, edge: 'cut' }));
    assert.equal(ramp.cut, 0, 'a smooth slope with the same total range is not torn');
    const keep = dp.buildDepthPlaneGeometry(plane(step, { edge: 'keep' }));
    assert.equal(keep.cut, 0); assert.equal(keep.indices.length / 3, 2 * (cols - 1) * (rows - 1));
    const high = dp.buildDepthPlaneGeometry(plane(step, { edgeThreshold: 0.9 }));
    assert.equal(high.cut, 0, 'a jump of 0.8 (k = 1) stays under a threshold of 0.9');
    const fade = dp.buildDepthPlaneGeometry(plane(step, { edge: 'fade' }));
    assert.equal(fade.cut, 2 * (rows - 1));
    for (let j = 0; j < rows; j++) {
      assert.equal(fade.alphas[j * cols + 3], 0); assert.equal(fade.alphas[j * cols + 4], 0);
      assert.equal(fade.alphas[j * cols + 1], 1); assert.equal(fade.alphas[j * cols + 6], 1);
    }
    assert.equal(fade.minAlpha, 0);
  });

  check('fill (default): every torn triangle is replaced by a back copy on the same eye rays at its far depth; no hole from the eye, far vertices shared', () => {
    const cols = 9, rows = 5;
    const step = gridOf(cols, rows, (i) => (i < 4 ? 0.1 : 0.9));
    const src = plane(step, { depthScale: 0.5 });
    assert.equal(src.edge, 'fill');
    const g = dp.buildDepthPlaneGeometry(src);
    assert.equal(g.cut, 2 * (rows - 1)); assert.equal(g.filled, g.cut);
    assert.equal(g.indices.length / 3, 2 * (cols - 1) * (rows - 1), 'as many triangles as the full grid');
    assert.equal(g.backVertices, rows, 'one back copy per near vertex along the step');
    assert.equal(g.positions.length / 3, cols * rows + rows);
    const D = D_OF(src), k = dp.depthPlaneK(0.5);
    for (let r = 0; r < rows; r++) {
      const b = cols * rows + r;
      const [x, , z] = [g.positions[b * 3], g.positions[b * 3 + 1], g.positions[b * 3 + 2]];
      const t = D / (D - z);
      near(x * t, (4 / 8 - 0.5) * src.width, 1e-5, 'back copy on its eye ray (x)');
      near(D - z, D / (1 + 0.1 * k), 1e-4, 'back copy at the far depth');
      near(g.uvs[b * 2], 0.5, 1e-7);
    }
    const back = new Set(Array.from({ length: rows }, (_, r) => cols * rows + r));
    let usesBack = 0;
    for (let t = 0; t < g.indices.length; t += 3) if ([0, 1, 2].some((q) => back.has(g.indices[t + q]))) usesBack++;
    assert.equal(usesBack, g.filled);
    // Coverage from the eye: every picture point hits an OPAQUE surface (twin, through a fitted scene).
    const c = { target: [0, 0, 0], distance: 6, azimuth: 0, elevation: 0, roll: 0, fov: 35 };
    const fit = dp.fitDepthPlaneToCamera(c, 320 / 180, 4 / 3, { cx: 0.5, cy: 0.5, w: 0.5 });
    const s3 = edit.setScene3DCamera(edit.createDefaultScene3D('empty'), c);
    for (const edgeMode of ['fill', 'cut']) {
      const sc = edit.addScene3DNode(s3, { id: 'p', mesh: { kind: 'depthPlane', grid: step, width: fit.width, aspect: 4 / 3, fov: fit.fov, depthScale: 0.5, edge: edgeMode }, material: { baseColor: [1, 1, 1], shading: 0, texture: { kind: 'image', assetId: 'a' } } }).scene;
      const rs = ev.evaluateScene3D({ scene: sc, frame: 0, inPoint: 0, fps: 30, width: 320, height: 180, evalNumber });
      let miss = 0;
      // The picture fills the centre half of the frame width (footprint w 0.5), aspect 4:3.
      const hh = 0.5 * 320 / (4 / 3) / 180;
      for (let a = 0; a < 400; a++) {
        const u = ((a % 20) + 0.5) / 20, v = (Math.floor(a / 20) + 0.5) / 20;
        const sx = 0.25 + u * 0.5, sy = 0.5 - hh / 2 + v * hh;
        if (!ray.raycastScene3D(rs, sx * 2 - 1, 1 - sy * 2, () => [1, 1, 1, 1]).opaque) miss++;
      }
      if (edgeMode === 'fill') assert.equal(miss, 0, 'fill leaves no hole from the eye');
      else assert.ok(miss > 0, 'cut leaves the torn cells open');
    }
  });

  check('depthGridFromMap: area average onto the vertices (a linear ramp is exact inside), top row = top, constant stays constant, finer grid = bilinear', () => {
    const w = 120, h = 90;
    const ramp = new Float32Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) ramp[y * w + x] = (x + 0.5) / w * 0.6 + (y + 0.5) / h * 0.3;
    const g = dp.depthGridFromMap(ramp, w, h, 13, 10);
    for (let j = 1; j < 9; j++) for (let i = 1; i < 12; i++) near(g[j * 13 + i], (i / 12) * 0.6 + (j / 9) * 0.3, 1e-5, `vertex ${i},${j}`);
    assert.ok(g[0] < g[9 * 13], 'the map\'s top row lands on the grid\'s top row');
    const c = dp.depthGridFromMap(new Float32Array(w * h).fill(0.37), w, h, 7, 5);
    for (const v of c) near(v, 0.37, 1e-6);
    const small = Float32Array.from([0, 1, 0, 1]);
    const up = dp.depthGridFromMap(small, 2, 2, 5, 5);
    near(up[2], 0.5, 1e-6); near(up[0], 0, 1e-6); near(up[4], 1, 1e-6);
    assert.deepEqual(dp.depthGridSize(16 / 9, 160), { cols: 160, rows: 90 }); // 159 x 89 cells keeps the aspect
    assert.deepEqual(dp.depthGridSize(478 / 850, 160), { cols: 90, rows: 160 });
    assert.deepEqual(dp.depthGridSize(1, 9999), { cols: 256, rows: 256 });
  });

  check('normalizeDepthMap: robust quantiles (a hot pixel does not squash the range), clamps, flat / NaN safe; grey PNG round trip within 1/255', () => {
    const n = 10000;
    const raw = new Float32Array(n);
    for (let i = 0; i < n; i++) raw[i] = i / (n - 1);
    raw[17] = 1e6; raw[18] = NaN;
    const out = dp.normalizeDepthMap(raw);
    assert.ok(out.every((v) => v >= 0 && v <= 1));
    near(out[n / 2], 0.5, 0.01, 'the median stays mid-range despite the outlier');
    assert.equal(out[18], 0);
    assert.equal(out[17], 1);
    assert.ok(dp.normalizeDepthMap(new Float32Array(50).fill(3)).every((v) => v === 0));
    const g = dp.rgbaToDepthMap(dp.depthMapToRgba(out), 100, 100);
    for (let i = 0; i < n; i += 37) near(g[i], out[i], 0.5 / 255 + 1e-6);
    const up = dp.resampleMapBilinear(Float32Array.from([0, 1]), 2, 1, 4, 1);
    assert.deepEqual(Array.from(up).map((v) => Math.round(v * 100) / 100), [0, 0.25, 0.75, 1]);
  });

  check('twin texture sample = WebGPU linear filter + clamp-to-edge; rotation remap == the renderer\'s rotateSrcUV, mirrored in the textured WGSL', () => {
    const rgba = Uint8ClampedArray.from([0, 0, 0, 255, 255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255]); // 2 x 2
    assert.deepEqual(dp.sampleRgbaBilinear(rgba, 2, 2, 0.25, 0.25), [0, 0, 0, 1]);
    assert.deepEqual(dp.sampleRgbaBilinear(rgba, 2, 2, 0.75, 0.25), [1, 0, 0, 1]);
    assert.deepEqual(dp.sampleRgbaBilinear(rgba, 2, 2, 0.5, 0.25).map((v) => Math.round(v * 1000) / 1000), [0.5, 0, 0, 1]);
    assert.deepEqual(dp.sampleRgbaBilinear(rgba, 2, 2, 0, 0), [0, 0, 0, 1], 'clamped to the edge texel');
    assert.deepEqual(dp.rotateTextureUV(0.2, 0.3, 0), [0.2, 0.3]);
    assert.deepEqual(dp.rotateTextureUV(0.2, 0.3, 90), [0.3, 0.8]);
    assert.deepEqual(dp.rotateTextureUV(0.2, 0.3, 180).map((v) => Math.round(v * 10) / 10), [0.8, 0.7]);
    assert.deepEqual(dp.rotateTextureUV(0.2, 0.3, 270), [0.7, 0.2]);
    assert.match(M.SCENE3D_TEX_WGSL, /r == 1\) \{ return vec2f\(uv\.y, 1\.0 - uv\.x\); \}/);
    assert.match(M.SCENE3D_TEX_WGSL, /r == 3\) \{ return vec2f\(1\.0 - uv\.y, uv\.x\); \}/);
  });

  const W = 320, H = 180;
  const sceneWith = (cameraSpec, nodeSpec) => {
    let s = edit.createDefaultScene3D('empty');
    s = edit.setScene3DCamera(s, cameraSpec);
    return edit.addScene3DNode(s, nodeSpec).scene;
  };
  const resolve = (scene, frame = 0, resolveTexture) => ev.evaluateScene3D({ scene, frame, inPoint: 0, fps: 30, width: W, height: H, evalNumber, ...(resolveTexture ? { resolveTexture } : {}) });
  const fitted = (camSpec, aspect, footprint) => dp.fitDepthPlaneToCamera({ target: camSpec.target, distance: camSpec.distance, azimuth: camSpec.azimuth, elevation: camSpec.elevation, fov: camSpec.fov }, W / H, aspect, footprint);
  const nodeFor = (f, grid, aspect, extra = {}) => ({ id: 'dp', mesh: { kind: 'depthPlane', grid, width: f.width, aspect, fov: f.fov, offsetX: f.offsetX, offsetY: f.offsetY, depthScale: 0.7, edge: 'keep', ...extra }, position: f.position, rotation: f.rotation, material: { baseColor: [1, 1, 1], shading: 0, texture: { kind: 'image', assetId: 'pic' } } });

  check('placement: the fitted plane faces the orbit camera, its virtual eye IS the camera eye, and the picture corners land on the footprint', () => {
    const r = rng(5);
    for (let k = 0; k < 6; k++) {
      const c = { target: [r() * 2 - 1, r(), r() - 0.5], distance: 3 + 5 * r(), azimuth: 360 * r() - 180, elevation: 70 * r() - 35, roll: 0, fov: 25 + 30 * r() };
      const aspect = 0.4 + 1.6 * r();
      const fp = { cx: 0.3 + 0.4 * r(), cy: 0.3 + 0.4 * r(), w: 0.2 + 0.3 * r() };
      const f = fitted(c, aspect, fp);
      const grid = gridOf(5, 5, () => 0);
      const scene = sceneWith(c, nodeFor(f, grid, aspect));
      const rs = resolve(scene);
      const item = rs.items[0];
      const src = scene.nodes[0].mesh;
      const eye = mat4.transformPoint(item.world, 0, 0, dp.depthPlaneEyeDistance(src));
      for (let a = 0; a < 3; a++) near(eye[a], rs.camera.eye[a], 1e-6, 'virtual eye');
      const proj = (u, v) => { const p = dp.depthPlanePoint(src, u, v, 0); const q = mat4.transformPoint(item.mvp, p[0], p[1], p[2]); return [((q[0] / q[3]) + 1) / 2, (1 - q[1] / q[3]) / 2]; };
      const tl = proj(0, 0), br = proj(1, 1);
      near((tl[0] + br[0]) / 2, fp.cx, 1e-6, 'centre x'); near((tl[1] + br[1]) / 2, fp.cy, 1e-6, 'centre y');
      near(br[0] - tl[0], fp.w, 1e-6, 'width');
      near((br[1] - tl[1]) * H, ((br[0] - tl[0]) * W) / aspect, 1e-4, 'aspect kept');
    }
    const contain = fitted({ target: [0, 0, 0], distance: 6, azimuth: 0, elevation: 0, fov: 35 }, 0.5);
    near(contain.fov, 35, 1e-9, 'a narrow picture fills the height');
    const wide = fitted({ target: [0, 0, 0], distance: 6, azimuth: 0, elevation: 0, fov: 35 }, 4);
    near(wide.width, 2 * 6 * Math.tan(17.5 * Math.PI / 180) * (W / H), 1e-9, 'a wide picture fills the width');
  });

  check('the camera sees exactly the picture: through evaluateScene3D + the raycast twin, the hit uv == the screen position\'s uv (strong random relief)', () => {
    const r = rng(9);
    const c = { target: [0.2, 0.5, -0.3], distance: 6, azimuth: 20, elevation: 10, roll: 0, fov: 35 };
    const aspect = 4 / 3;
    const fp = { cx: 0.45, cy: 0.55, w: 0.6 };
    const f = fitted(c, aspect, fp);
    const scene = sceneWith(c, nodeFor(f, gridOf(41, 31, (i, j) => 0.5 + 0.45 * Math.sin(i / 3 + r() * 0.2) * Math.cos(j / 4)), aspect));
    const rs = resolve(scene);
    const tlx = fp.cx - fp.w / 2, tly = fp.cy - (fp.w * W / aspect / H) / 2, hh = fp.w * W / aspect / H;
    let worst = 0, n = 0;
    for (let k = 0; k < 300; k++) {
      const u = 0.02 + 0.96 * r(), v = 0.02 + 0.96 * r();
      const sx = tlx + u * fp.w, sy = tly + v * hh;
      const hit = ray.raycastScene3D(rs, sx * 2 - 1, 1 - sy * 2, () => [1, 1, 1, 1]).opaque;
      assert.ok(hit && hit.uv, `pixel ${sx},${sy} hits the plane`);
      worst = Math.max(worst, Math.abs(hit.uv[0] - u), Math.abs(hit.uv[1] - v));
      n++;
    }
    assert.ok(worst < 1e-4, `worst uv error ${worst} over ${n} rays`);
  });

  check('parallax: under a keyed sideways camera truck, a near point moves on screen more than a far one, both exactly where the matrices project them', () => {
    const c = { target: [0, 0, 0], distance: 6, azimuth: 0, elevation: 0, roll: 0, fov: 35 };
    const f = fitted(c, 16 / 9);
    let scene = sceneWith(c, nodeFor(f, gridOf(3, 3, (i, j) => (i === 1 && j === 1 ? 1 : 0)), 16 / 9, { depthScale: 0.6 }));
    scene = { ...scene, camera: { ...scene.camera, targetX: { ...scene.camera.targetX, keyframes: [M.createKeyframe(0, 0), M.createKeyframe(30, 0.6)] } } };
    const src = scene.nodes[0].mesh;
    const screen = (rs, p) => { const q = mat4.transformPoint(rs.items[0].mvp, p[0], p[1], p[2]); return [((q[0] / q[3]) + 1) / 2 * W, (1 - q[1] / q[3]) / 2 * H]; };
    const nearP = dp.depthPlanePoint(src, 0.5, 0.5, 1), farP = dp.depthPlanePoint(src, 0.5 + 1e-9, 0.5, 0);
    const a = resolve(scene, 0), b = resolve(scene, 30);
    const dn = Math.hypot(screen(b, nearP)[0] - screen(a, nearP)[0], screen(b, nearP)[1] - screen(a, nearP)[1]);
    const df = Math.hypot(screen(b, farP)[0] - screen(a, farP)[0], screen(b, farP)[1] - screen(a, farP)[1]);
    // Truck by b: a point at distance z from the eye moves b x f / z px (f = focal length in px): near / far = D / ((1 - 0.6) D).
    assert.ok(df > 5, `far ${df.toFixed(2)} px`);
    near(dn / df, 1 / 0.4, 1e-3, 'parallax ratio = distance ratio');
    const g = b.items[0].mesh;
    const centre = [g.positions[4 * 3], g.positions[4 * 3 + 1], g.positions[4 * 3 + 2]];
    for (let k = 0; k < 3; k++) near(centre[k], nearP[k], 1e-5, 'the mesh vertex is the analytic near point');
  });

  check('evaluate: a textured surface takes its resolved picture; a missing source skips it; the default resolver passes images only; boxes ignore textures', () => {
    const c = { target: [0, 0, 0], distance: 6, azimuth: 0, elevation: 0, roll: 0, fov: 35 };
    const grid = gridOf(4, 4, () => 0.2);
    let scene = sceneWith(c, nodeFor(fitted(c, 1), grid, 1));
    scene = edit.addScene3DNode(scene, { id: 'box', mesh: { kind: 'box' }, position: [0, 0, 1], material: { texture: { kind: 'image', assetId: 'x' } } }).scene;
    const rs = resolve(scene);
    assert.deepEqual(rs.items.find((i) => i.nodeId === 'dp').material.texture, { kind: 'image', assetId: 'pic' });
    assert.equal(rs.items.find((i) => i.nodeId === 'box').material.texture, undefined);
    const gone = resolve(scene, 0, () => null);
    assert.deepEqual(gone.items.map((i) => i.nodeId), ['box']);
    const vid = edit.updateScene3DNode(scene, 'dp', { material: { texture: { kind: 'video', layerId: 'L1' } } });
    assert.deepEqual(resolve(vid).items.map((i) => i.nodeId), ['box'], 'no composition = the video picture cannot resolve');
    assert.equal(ev.meshTakesTexture({ kind: 'plane', width: 1, depth: 1 }), true);
    assert.equal(ev.meshTakesTexture({ kind: 'box', width: 1, height: 1, depth: 1 }), false);
    const pm = meshes.getScene3DMesh({ kind: 'plane', width: 2, depth: 4 });
    for (let i = 0; i < pm.vertexCount; i++) { near(pm.uvs[i * 2], pm.positions[i * 3] / 2 + 0.5, 1e-7); near(pm.uvs[i * 2 + 1], pm.positions[i * 3 + 2] / 4 + 0.5, 1e-7); }
    const src = scene.nodes[0].mesh;
    assert.equal(meshes.getScene3DMesh(src), meshes.getScene3DMesh(src), 'cached');
    assert.equal(meshes.getScene3DMesh(src).alphas.length, 16);
    assert.throws(() => edit.parseTexture({ kind: 'video' }), /layerId must be a non-empty string/);
    assert.throws(() => edit.parseTexture({ kind: 'gif', assetId: 'a' }), /kind must be image or video/);
    assert.equal(edit.updateScene3DNode(scene, 'dp', { material: { texture: null } }).nodes[0].material.texture, undefined);
    const patched = edit.updateScene3DNode(scene, 'dp', { mesh: { depthScale: 0.3, edge: 'fade' } }).nodes[0].mesh;
    assert.deepEqual([patched.depthScale, patched.edge, patched.grid], [0.3, 'fade', grid], 'a mesh patch keeps the baked grid');
  });

  check('resolveFrame: the plane shows the frame the VIDEO LAYER shows (0.5x speed, in-point, held outside the clip, hidden source); a deleted source draws nothing', () => {
    const comp = M.createComposition('B100', { width: W, height: H, frameRate: 30, durationFrames: 200, backgroundColor: [0, 0, 0, 1] });
    const clip = M.createVideoLayer('clip', W / 2, H / 2, 'asset_v', 478, 850, 10, 30, 60);
    clip.inPoint = 20; clip.outPoint = 80; clip.visible = false;
    clip.video = { ...clip.video, playbackRate: 0.5, startOffset: 3 };
    const sceneLayer = M.createScene3DLayer('s', W, H, 200, 'empty');
    const c = { target: [0, 0, 0], distance: 6, azimuth: 0, elevation: 0, roll: 0, fov: 35 };
    sceneLayer.scene3d = edit.addScene3DNode(edit.setScene3DCamera(sceneLayer.scene3d, c), { ...nodeFor(fitted(c, 478 / 850), gridOf(4, 6, () => 0.5), 478 / 850), material: { baseColor: [1, 1, 1], shading: 0, texture: { kind: 'video', layerId: clip.id } } }).scene;
    comp.layers = [clip, sceneLayer];
    for (const f of [0, 20, 21, 35, 50, 79, 80, 150]) {
      const rf = M.resolveFrame(comp, f);
      const tex = rf.layers.find((l) => l.id === sceneLayer.id).scene3d.items[0].material.texture;
      const held = Math.max(20, Math.min(79, f));
      assert.deepEqual([tex.kind, tex.assetId, tex.sourceFrame, tex.layerId], ['video', 'asset_v', M.videoLayerSourceFrame(clip, held, 30), clip.id], `frame ${f}`);
    }
    assert.notEqual(M.videoLayerSourceFrame(clip, 21, 30), M.videoLayerSourceFrame(clip, 79, 30));
    assert.ok(!M.resolveFrame(comp, 30).layers.some((l) => l.id === clip.id), 'the hidden source itself draws nothing');
    const noSrc = { ...comp, layers: [sceneLayer] };
    assert.equal(M.resolveFrame(noSrc, 30).layers.find((l) => l.id === sceneLayer.id).scene3d.items.length, 0);
  });

  check('gpuPack: a textured depth plane carries no pattern but its projection (rotation 52, eye 54, offsets, 1 / size) while an untextured item packs its pattern as before', () => {
    const c = { target: [0, 0, 0], distance: 6, azimuth: 0, elevation: 0, roll: 0, fov: 35 };
    let scene = sceneWith(c, nodeFor(fitted(c, 1), gridOf(3, 3, () => 0), 1));
    scene = edit.updateScene3DNode(scene, 'dp', { material: { pattern: { kind: 'check', color: [1, 0, 0], scale: 0.5 } } });
    scene = edit.addScene3DNode(scene, { id: 'b', mesh: { kind: 'box' }, material: { pattern: { kind: 'stripe', color: [0, 1, 0], scale: 0.3 } } }).scene;
    const rs = resolve(scene);
    const data = pack.packScene3DItems(rs.items);
    const ti = rs.items.findIndex((i) => i.nodeId === 'dp'), bi = rs.items.findIndex((i) => i.nodeId === 'b');
    assert.equal(pack.SCENE3D_ITEM_TEX_ROTATION, 52);
    const proj = rs.items[ti].mesh.projection;
    near(proj.eye, 6, 1e-9, 'the fitted plane eye distance is the camera distance');
    const got = Array.from(data.slice(ti * 64 + 52, ti * 64 + 59));
    const want = [0, 1, proj.eye, 0, 0, 1 / proj.width, 1 / proj.height];
    got.forEach((v, k) => near(v, want[k], 1e-5, `float ${52 + k}`));
    assert.deepEqual(Array.from(data.slice(bi * 64 + 52, bi * 64 + 56)), [0, 1, 0, 2]);
  });

  check('twin passes: solid texels compete in depth, a half-alpha texel blends in the fringe pass, alpha 0 is a hole, an opacity < 1 surface blends every texel', () => {
    const c = { target: [0, 0, 0], distance: 6, azimuth: 0, elevation: 0, roll: 0, fov: 35 };
    const f = fitted(c, W / H);
    let scene = sceneWith(c, nodeFor(f, gridOf(3, 3, () => 0), W / H));
    scene = edit.addScene3DNode(scene, { id: 'back', mesh: { kind: 'box', width: 20, height: 20, depth: 0.1 }, position: [0, 0, -3], material: { baseColor: [0, 0, 1], shading: 0 } }).scene;
    const rs = resolve(scene);
    const sample = (tex, u) => (u < 0.33 ? [1, 0, 0, 1] : u < 0.66 ? [0, 1, 0, 0.5] : [1, 1, 1, 0]);
    const at = (u) => ray.shadeScene3DPixel(rs, u * 2 - 1, 0, sample);
    assert.deepEqual(at(0.2).map((v) => Math.round(v * 1000) / 1000), [1, 0, 0, 1], 'solid picture');
    assert.deepEqual(at(0.5).map((v) => Math.round(v * 1000) / 1000), [0, 0.5, 0.5, 1], 'half-alpha green over the blue backdrop');
    assert.deepEqual(at(0.8).map((v) => Math.round(v * 1000) / 1000), [0, 0, 1, 1], 'a transparent texel shows what is behind');
    const hit = ray.raycastScene3D(rs, 0, 0, sample);
    assert.equal(hit.opaque.item.nodeId, 'back');
    assert.equal(hit.transparent[0].item.nodeId, 'dp');
    const ghost = resolve(edit.updateScene3DNode(scene, 'dp', { material: { opacity: 0.5 } }));
    assert.deepEqual(ray.shadeScene3DPixel(ghost, 0.2 * 2 - 1, 0, sample).map((v) => Math.round(v * 1000) / 1000), [0.5, 0, 0.5, 1]);
    assert.equal(shading.scene3dNeedsFringe(rs.items.find((i) => i.nodeId === 'dp')), true, 'an image picture may carry alpha');
    assert.equal(shading.SCENE3D_ALPHA_SOLID, 0.999);
    assert.match(M.SCENE3D_TEX_WGSL, /const ALPHA_SOLID: f32 = 0\.999;/);
  });

  check('sanitizer: a depth plane + texture round-trips unchanged; a bad texture is dropped; a corrupt grid turns the node into a group', () => {
    const c = { target: [0, 0, 0], distance: 6, azimuth: 0, elevation: 0, roll: 0, fov: 35 };
    const scene = sceneWith(c, nodeFor(fitted(c, 1.5, { cx: 0.4, cy: 0.6, w: 0.5 }), gridOf(6, 4, (i, j) => (i * j) / 15), 1.5, { edge: 'fade', depthAssetId: 'asset_depth' }));
    const json = JSON.parse(JSON.stringify(scene));
    assert.deepEqual(JSON.parse(JSON.stringify(M.sanitizeScene3D(json))), json);
    const bad = JSON.parse(JSON.stringify(scene));
    bad.nodes[0].material.texture = { kind: 'video', layerId: 42 };
    assert.equal(M.sanitizeScene3D(bad).nodes[0].material.texture, undefined);
    const corrupt = JSON.parse(JSON.stringify(scene));
    corrupt.nodes[0].mesh.grid.data = 'AAAA';
    assert.equal(M.sanitizeScene3D(corrupt).nodes[0].mesh, undefined);
  });

  check('export: video pictures on scene3d surfaces are decoded (nested precomps too); image pictures + image layers are loaded', () => {
    const tex = (t) => ({ layerType: 'scene3d', scene3d: { items: [{ material: { texture: t } }, { material: {} }] } });
    const layers = [
      tex({ kind: 'video', assetId: 'v1', sourceFrame: 12 }),
      { layerType: 'video', video: { assetId: 'v1', sourceFrame: 12 } },
      { layerType: 'precomp', precomp: { renderFrame: { layers: [tex({ kind: 'video', assetId: 'v2', sourceFrame: 3 }), tex({ kind: 'image', assetId: 'i2' })] } } },
      tex({ kind: 'image', assetId: 'i1' }),
      { layerType: 'image', image: { assetId: 'i3' } },
    ];
    assert.deepEqual(M.collectExportVideoDecodes(layers), [{ assetId: 'v1', frame: 12 }, { assetId: 'v2', frame: 3 }]);
    assert.deepEqual(M.collectExportImageAssets(layers), ['i2', 'i1', 'i3']);
  });

  check('WGSL layering: the textured module is the B95 module + textured entry points (B95 pipelines keep their exact source); model registry', () => {
    assert.ok(M.SCENE3D_TEX_WGSL.startsWith(M.SCENE3D_WGSL));
    for (const re of [/override TEX_MODE: u32 = 0u;/, /@vertex fn vsTex\(/, /@fragment fn fsTex\(/, /@group\(1\) @binding\(1\) var texImage: texture_2d<f32>;/]) assert.match(M.SCENE3D_TEX_WGSL, re);
    assert.ok(!M.SCENE3D_WGSL.includes('texImage'));
    assert.equal(M.models.DEPTH_MODELS[M.models.DEFAULT_DEPTH_MODEL].license, 'Apache-2.0');
    assert.equal(M.models.isDepthModelId('depth-anything-v2-small'), true);
    assert.equal(M.models.isDepthModelId('midas'), false);
    assert.deepEqual(M.models.depthInputSize(478, 850), { width: 478, height: 850 });
    assert.deepEqual(M.models.depthAssetSize(4000, 2000), { width: 2048, height: 1024 });
  });

  check('frame purity: building + resolving a depth plane twice gives identical bytes', () => {
    const c = { target: [0, 0, 0], distance: 6, azimuth: 10, elevation: 5, roll: 0, fov: 35 };
    const r = rng(1);
    const src = plane(gridOf(50, 30, () => r()), { edge: 'fade' });
    const a = meshes.buildScene3DMesh(src), b = meshes.buildScene3DMesh(src);
    assert.deepEqual([Buffer.from(a.positions.buffer).equals(Buffer.from(b.positions.buffer)), Buffer.from(a.indices.buffer).equals(Buffer.from(b.indices.buffer)), Buffer.from(a.alphas.buffer).equals(Buffer.from(b.alphas.buffer))], [true, true, true]);
    const scene = sceneWith(c, nodeFor(fitted(c, 5 / 3), src.grid, 5 / 3));
    assert.deepEqual(JSON.stringify(resolve(scene, 7).items[0].mvp), JSON.stringify(resolve(scene, 7).items[0].mvp));
    assert.ok(cam.orbitBack(0, 0)[2] === 1);
  });

  console.log(`\nverify:depth-plane - ${passed} checks passed`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
