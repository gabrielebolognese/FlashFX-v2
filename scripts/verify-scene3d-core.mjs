// Acceptance harness for B94, the Scene3D layer foundation (src/core/scene3d/*). Bundles the REAL pure engine
// (mesh builders, orbit camera, evaluation, reference shading, edit ops, load sanitizer), core/mat4, the real
// core/interpolation.ts resolveFrame, the factory, trackPlacement.shiftLayerKeyframes and the real project
// serialization (validation.ts), then asserts with node:assert:
//  - mat4 inverse / transpose / normal matrix / det3;
//  - mesh validity for every primitive (flat and smooth): finite data, unit normals, no degenerate triangles,
//    counter-clockwise winding that agrees with the outward normals, watertight (every welded edge used once
//    in each direction; the plane is the only open mesh), positive signed volume equal to the analytic volume
//    of the polyhedron, exact bounds; flat facets; polygon validation; the mesh cache;
//  - hierarchy (world = parent x local, hidden parents hide children, cycles never hang);
//  - the orbit camera: eye placement, y-up projection, roll direction, orthonormal views, fov scale, and a
//    tight near / far that puts every visible vertex inside clip depth 0..1;
//  - scene time: identity from the in-point, speed segments (slow, freeze, reverse), node / light keys on scene
//    time while the camera stays on comp time, read-back of segments;
//  - frame purity (scrambled scrub = identical resolved frames; rebuilt meshes byte-identical);
//  - draw list (opaque first, transparent back to front, zero scale / hidden / opacity 0 dropped, mirrored,
//    mvp = viewProjection x world), lights, the reference shading;
//  - edit ops (ids, parents, merges, keyed refusals, removal, caps, key paths);
//  - save / load and the .ffx round trip (scene payload unchanged, idempotent, same resolved frames), and
//    the sanitizer on corrupt input; shiftLayerKeyframes leaves scene-time keys alone.
//   node scripts/verify-scene3d-core.mjs   (or: npm run verify:scene3d-core)

import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'scene3d-core-verify-'));
let passed = 0;
function check(name, fn) { fn(); passed++; console.log(`  ok ${name}`); }
const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg ?? ''} expected ${b}, got ${a} (eps ${eps})`);

try {
  const outfile = join(tmp, 'bundle.mjs');
  await build({
    stdin: {
      contents: `
        export * as mat4 from './src/core/mat4';
        export * as meshes from './src/core/scene3d/meshes';
        export * as cam from './src/core/scene3d/camera';
        export * as ev from './src/core/scene3d/evaluate';
        export * as shading from './src/core/scene3d/shading';
        export * as edit from './src/core/scene3d/edit';
        export * as san from './src/core/scene3d/sanitize';
        export { resolveFrame, evaluateNumber } from './src/core/interpolation';
        export { evaluateKeyframed } from './src/core/keyframeEval';
        export { createComposition, createScene3DLayer, createKeyframe, createRectangleLayer } from './src/core/factory';
        export { shiftLayerKeyframes } from './src/core/trackPlacement';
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
  const { mat4, meshes, cam, ev, shading, edit, san, resolveFrame, evaluateNumber, evaluateKeyframed, createComposition, createScene3DLayer, createKeyframe, createRectangleLayer, shiftLayerKeyframes, serializeDocument, deserializeDocument } = M;
  const evalPure = (p, f) => evaluateKeyframed(p, f);

  // ---------------------------------------------------------------------------------------------
  // mat4
  // ---------------------------------------------------------------------------------------------
  const rngSeed = (s) => () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  const rnd = rngSeed(7);
  const randomModel = () => mat4.composeModel([rnd() * 10 - 5, rnd() * 10 - 5, rnd() * 10 - 5], [rnd() * 6, rnd() * 6, rnd() * 6], [0.2 + rnd() * 3, 0.2 + rnd() * 3, 0.2 + rnd() * 3], [0, 0, 0]);
  check('mat4: invert(M) x M = I, transpose involution, singular -> null', () => {
    for (let k = 0; k < 50; k++) {
      const m = randomModel();
      const inv = mat4.invert(m);
      assert.ok(inv);
      const id = mat4.multiply(inv, m);
      for (let i = 0; i < 16; i++) near(id[i], i % 5 === 0 ? 1 : 0, 1e-9, `I[${i}]`);
      assert.deepEqual(mat4.transpose(mat4.transpose(m)), m);
    }
    const proj = mat4.perspective(0.8, 1.5, 0.1, 100);
    const pi = mat4.invert(proj);
    const idp = mat4.multiply(proj, pi);
    for (let i = 0; i < 16; i++) near(idp[i], i % 5 === 0 ? 1 : 0, 1e-9, `P I[${i}]`);
    assert.equal(mat4.invert(mat4.scale(1, 0, 1)), null);
    assert.ok(mat4.invert(mat4.multiply(mat4.translate(1e6, -1e6, 1e6), mat4.scale(1e-3, 1e-3, 1e-3))), 'a big translation never makes a small-scale matrix singular');
  });
  check('mat4: normal matrix keeps normals perpendicular under non-uniform scale; det3 sign = mirroring', () => {
    const m = mat4.composeModel([1, 2, 3], [0.3, 0.7, 0.1], [3, 0.5, 1.7], [0, 0, 0]);
    const nm = mat4.normalMatrix(m);
    // A surface tangent t and normal n (t . n = 0) stay perpendicular after M t and N n.
    const t = [1, 1, 0], n = [1, -1, 0.5];
    const mt = mat4.transformPoint(m, ...t); const m0 = mat4.transformPoint(m, 0, 0, 0);
    const tw = [mt[0] - m0[0], mt[1] - m0[1], mt[2] - m0[2]];
    const nw = [nm[0] * n[0] + nm[4] * n[1] + nm[8] * n[2], nm[1] * n[0] + nm[5] * n[1] + nm[9] * n[2], nm[2] * n[0] + nm[6] * n[1] + nm[10] * n[2]];
    near(tw[0] * nw[0] + tw[1] * nw[1] + tw[2] * nw[2], 0, 1e-9, 'perpendicular');
    assert.ok(mat4.det3(m) > 0);
    assert.ok(mat4.det3(mat4.scale(-1, 1, 1)) < 0);
  });

  // ---------------------------------------------------------------------------------------------
  // Meshes
  // ---------------------------------------------------------------------------------------------
  const q = (v) => Math.round(v * 1e5);
  /** Full topology + geometry audit of a mesh. Returns { volume, area }. */
  function audit(mesh, { closed = true, label = '' } = {}) {
    const P = mesh.positions, N = mesh.normals, I = mesh.indices;
    assert.equal(P.length, mesh.vertexCount * 3, `${label} positions`);
    assert.equal(N.length, mesh.vertexCount * 3, `${label} normals`);
    assert.equal(I.length, mesh.triangleCount * 3, `${label} indices`);
    for (let i = 0; i < P.length; i++) assert.ok(Number.isFinite(P[i]) && Number.isFinite(N[i]), `${label} finite`);
    for (let v = 0; v < mesh.vertexCount; v++) near(Math.hypot(N[v * 3], N[v * 3 + 1], N[v * 3 + 2]), 1, 1e-5, `${label} unit normal`);
    const weld = new Map();
    const wid = (v) => { const k = `${q(P[v * 3])},${q(P[v * 3 + 1])},${q(P[v * 3 + 2])}`; if (!weld.has(k)) weld.set(k, weld.size); return weld.get(k); };
    const directed = new Map();
    let volume = 0, area = 0;
    const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
    for (let v = 0; v < mesh.vertexCount; v++) for (let k = 0; k < 3; k++) { min[k] = Math.min(min[k], P[v * 3 + k]); max[k] = Math.max(max[k], P[v * 3 + k]); }
    for (let k = 0; k < 3; k++) { near(mesh.bounds.min[k], min[k], 1e-6, `${label} bounds min`); near(mesh.bounds.max[k], max[k], 1e-6, `${label} bounds max`); }
    for (let t = 0; t < I.length; t += 3) {
      const [a, b, c] = [I[t], I[t + 1], I[t + 2]];
      assert.ok(a < mesh.vertexCount && b < mesh.vertexCount && c < mesh.vertexCount, `${label} index range`);
      const pa = [P[a * 3], P[a * 3 + 1], P[a * 3 + 2]], pb = [P[b * 3], P[b * 3 + 1], P[b * 3 + 2]], pc = [P[c * 3], P[c * 3 + 1], P[c * 3 + 2]];
      const e1 = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]], e2 = [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]];
      const cr = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
      const len = Math.hypot(...cr);
      assert.ok(len > 1e-10, `${label} degenerate triangle ${t / 3}`);
      area += len / 2;
      for (const v of [a, b, c]) {
        const d = (cr[0] * N[v * 3] + cr[1] * N[v * 3 + 1] + cr[2] * N[v * 3 + 2]) / len;
        assert.ok(d > 0, `${label} winding disagrees with the normal at triangle ${t / 3} (dot ${d})`);
      }
      volume += (pa[0] * (pb[1] * pc[2] - pb[2] * pc[1]) - pa[1] * (pb[0] * pc[2] - pb[2] * pc[0]) + pa[2] * (pb[0] * pc[1] - pb[1] * pc[0])) / 6;
      const w = [wid(a), wid(b), wid(c)];
      for (let e = 0; e < 3; e++) {
        const key = `${w[e]}>${w[(e + 1) % 3]}`;
        directed.set(key, (directed.get(key) ?? 0) + 1);
      }
    }
    let boundary = 0;
    for (const [key, n] of directed) {
      assert.equal(n, 1, `${label} directed edge ${key} used ${n} times (inconsistent winding / non-manifold)`);
      const [x, y] = key.split('>');
      if (!directed.has(`${y}>${x}`)) boundary++;
    }
    if (closed) {
      assert.equal(boundary, 0, `${label} has ${boundary} open edges`);
      assert.ok(volume > 0, `${label} signed volume ${volume} (inward winding)`);
    }
    assert.equal(mesh.closed, closed, `${label} closed flag`);
    return { volume, area, boundary };
  }
  const prism = (S, r) => 0.5 * S * r * r * Math.sin((2 * Math.PI) / S);

  check('meshes: box - 12 triangles, watertight, volume = w x h x d, exact bounds, outward normals', () => {
    const m = meshes.buildScene3DMesh({ kind: 'box', width: 2, height: 1, depth: 3 });
    assert.equal(m.triangleCount, 12);
    assert.equal(m.vertexCount, 24);
    const { volume, area } = audit(m, { label: 'box' });
    near(volume, 6, 1e-6, 'box volume');
    near(area, 2 * (2 + 6 + 3), 1e-6, 'box area');
    assert.deepEqual([...m.bounds.min], [-1, -0.5, -1.5]);
  });
  check('meshes: plane - open quad facing +Y in y = 0, 4 boundary edges', () => {
    const m = meshes.buildScene3DMesh({ kind: 'plane', width: 4, depth: 2 });
    const { area, boundary } = audit(m, { closed: false, label: 'plane' });
    near(area, 8, 1e-9, 'plane area');
    assert.equal(boundary, 4);
    for (let v = 0; v < m.vertexCount; v++) { assert.equal(m.positions[v * 3 + 1], 0); assert.deepEqual([...m.normals.slice(v * 3, v * 3 + 3)], [0, 1, 0]); }
  });
  check('meshes: sphere / cylinder / cone / capsule are watertight with the analytic polyhedron volume (flat + smooth)', () => {
    for (const smooth of [false, true]) {
      for (const S of [3, 6, 16]) {
        const cyl = meshes.buildScene3DMesh({ kind: 'cylinder', radiusTop: 0.5, radiusBottom: 0.5, height: 2, segments: S }, smooth);
        near(audit(cyl, { label: `cylinder S${S}` }).volume, prism(S, 0.5) * 2, 1e-5, 'cylinder volume');
        const cone = meshes.buildScene3DMesh({ kind: 'cone', radius: 0.8, height: 1.5, segments: S }, smooth);
        near(audit(cone, { label: `cone S${S}` }).volume, (prism(S, 0.8) * 1.5) / 3, 1e-5, 'cone volume');
        const frustum = meshes.buildScene3DMesh({ kind: 'cylinder', radiusTop: 0.2, radiusBottom: 0.6, height: 1, segments: S }, smooth);
        const a1 = prism(S, 0.2), a2 = prism(S, 0.6);
        near(audit(frustum, { label: `frustum S${S}` }).volume, (1 / 3) * (a1 + a2 + Math.sqrt(a1 * a2)), 1e-5, 'frustum volume');
        const inverted = meshes.buildScene3DMesh({ kind: 'cylinder', radiusTop: 0.6, radiusBottom: 0, height: 1, segments: S }, smooth);
        near(audit(inverted, { label: `inverted cone S${S}` }).volume, prism(S, 0.6) / 3, 1e-5, 'inverted cone volume');
      }
      const sph = meshes.buildScene3DMesh({ kind: 'sphere', radius: 1, segments: 32, rings: 16 }, smooth);
      const vs = audit(sph, { label: 'sphere' }).volume;
      assert.ok(vs < (4 / 3) * Math.PI && vs > 0.95 * (4 / 3) * Math.PI, `sphere volume ${vs} inside the sphere, close to it`);
      const low = audit(meshes.buildScene3DMesh({ kind: 'sphere', radius: 1, segments: 8, rings: 4 }, smooth), { label: 'low sphere' }).volume;
      assert.ok(low < vs, 'a finer sphere encloses more volume');
      const cap = meshes.buildScene3DMesh({ kind: 'capsule', radius: 0.5, length: 1, segments: 24, rings: 6 }, smooth);
      const vc = audit(cap, { label: 'capsule' }).volume;
      const ideal = Math.PI * 0.25 * 1 + (4 / 3) * Math.PI * 0.125;
      assert.ok(vc < ideal && vc > 0.95 * ideal, `capsule volume ${vc} vs ${ideal}`);
      near(cap.bounds.max[1], 1, 1e-6, 'capsule top');
      near(cap.bounds.min[1], -1, 1e-6, 'capsule bottom');
      const ball = meshes.buildScene3DMesh({ kind: 'capsule', radius: 0.5, length: 0, segments: 12, rings: 4 }, smooth);
      audit(ball, { label: 'capsule length 0' });
    }
  });
  check('meshes: flat shading splits every triangle with its face normal; smooth sphere normals are radial', () => {
    const flat = meshes.buildScene3DMesh({ kind: 'sphere', radius: 2, segments: 10, rings: 6 }, false);
    assert.equal(flat.vertexCount, flat.triangleCount * 3);
    for (let t = 0; t < flat.triangleCount; t++) {
      const n0 = flat.normals.slice(t * 9, t * 9 + 3);
      assert.deepEqual([...flat.normals.slice(t * 9 + 3, t * 9 + 6)], [...n0]);
      assert.deepEqual([...flat.normals.slice(t * 9 + 6, t * 9 + 9)], [...n0]);
    }
    const smooth = meshes.buildScene3DMesh({ kind: 'sphere', radius: 2, segments: 10, rings: 6 }, true);
    assert.ok(smooth.vertexCount < flat.vertexCount);
    for (let v = 0; v < smooth.vertexCount; v++) {
      for (let k = 0; k < 3; k++) near(smooth.normals[v * 3 + k], smooth.positions[v * 3 + k] / 2, 1e-6, 'radial normal');
    }
    // Box / plane / extrude are faceted already: smooth does not change them.
    assert.equal(meshes.scene3dMeshKey({ kind: 'box', width: 1, height: 1, depth: 1 }, true), meshes.scene3dMeshKey({ kind: 'box', width: 1, height: 1, depth: 1 }, false));
  });
  check('meshes: extrude - convex, concave and holed polygons in either winding are watertight, volume = area x depth', () => {
    const square = [[-1, -1], [1, -1], [1, 1], [-1, 1]];
    const hole = [[-0.5, -0.5], [-0.5, 0.5], [0.5, 0.5], [0.5, -0.5]];
    const ring = meshes.normalizeMeshSource({ kind: 'extrude', points: square, holes: [hole], depth: 0.4 });
    near(audit(meshes.buildScene3DMesh(ring), { label: 'holed square' }).volume, (4 - 1) * 0.4, 1e-6, 'holed volume');
    const ringRev = meshes.normalizeMeshSource({ kind: 'extrude', points: [...square].reverse(), holes: [[...hole].reverse()], depth: 0.4 });
    near(audit(meshes.buildScene3DMesh(ringRev), { label: 'holed square reversed' }).volume, 1.2, 1e-6, 'reversed volume');
    const L = [[0, 0], [2, 0], [2, 0.5], [0.5, 0.5], [0.5, 2], [0, 2]];
    near(audit(meshes.buildScene3DMesh(meshes.normalizeMeshSource({ kind: 'extrude', points: L, depth: 1 })), { label: 'L' }).volume, 1 + 0.75, 1e-6, 'L volume');
    // Two holes ("8"-like), a closing duplicate point and a collinear point.
    const eight = meshes.normalizeMeshSource({ kind: 'extrude', points: [[0, 0], [1, 0], [2, 0], [2, 3], [0, 3], [0, 0]], holes: [[[0.5, 0.5], [1.5, 0.5], [1.5, 1.3], [0.5, 1.3]], [[0.5, 1.7], [1.5, 1.7], [1.5, 2.5], [0.5, 2.5]]], depth: 0.5 });
    near(audit(meshes.buildScene3DMesh(eight), { label: 'two holes' }).volume, (6 - 0.8 - 0.8) * 0.5, 1e-6, 'two-hole volume');
    const caps = meshes.buildScene3DMesh(ring);
    near(caps.bounds.max[2], 0.2, 1e-6, 'front cap at +depth/2');
    near(caps.bounds.min[2], -0.2, 1e-6, 'back cap at -depth/2');
  });
  check('meshes: normalizeMeshSource validates (bowtie, hole outside, sizes) and clamps counts', () => {
    assert.throws(() => meshes.normalizeMeshSource({ kind: 'extrude', points: [[0, 0], [1, 1], [1, 0], [0, 1]] }), /crosses itself/);
    assert.throws(() => meshes.normalizeMeshSource({ kind: 'extrude', points: [[0, 0], [1, 0], [1, 1], [0, 1]], holes: [[[2, 2], [3, 2], [3, 3]]] }), /not inside/);
    assert.throws(() => meshes.normalizeMeshSource({ kind: 'extrude', points: [[0, 0], [2, 0], [2, 2], [0, 2]], holes: [[[1, 1], [3, 1], [3, 1.5]]] }), /touches or crosses/);
    assert.throws(() => meshes.normalizeMeshSource({ kind: 'extrude', points: [[0, 0], [1, 1], [2, 2]] }), /not on one line/);
    assert.deepEqual(meshes.normalizeMeshSource({ kind: 'extrude', points: [[0, 0], [1, 0], [2, 0], [2, 2], [0, 2]] }).points, [[0, 0], [2, 0], [2, 2], [0, 2]], 'collinear point dropped');
    assert.throws(() => meshes.normalizeMeshSource({ kind: 'box', width: -1 }), /width must be > 0/);
    assert.throws(() => meshes.normalizeMeshSource({ kind: 'teapot' }), /mesh kind must be one of/);
    assert.throws(() => meshes.normalizeMeshSource({ kind: 'cylinder', radiusTop: 0, radiusBottom: 0 }), /radiusTop or radiusBottom/);
    assert.deepEqual(meshes.normalizeMeshSource({ kind: 'sphere', segments: 2.4, rings: 1000 }), { kind: 'sphere', radius: 0.5, segments: 3, rings: 64 });
    assert.deepEqual(meshes.normalizeMeshSource({ kind: 'box', width: 2 }), { kind: 'box', width: 2, height: 1, depth: 1 });
  });
  check('meshes: cache returns the same object; a rebuild is byte-identical; flat and smooth are distinct entries', () => {
    const src = { kind: 'capsule', radius: 0.3, length: 0.8, segments: 12, rings: 3 };
    const a = meshes.getScene3DMesh(src, false);
    assert.equal(meshes.getScene3DMesh({ ...src }, false), a);
    assert.notEqual(meshes.getScene3DMesh(src, true), a);
    const b = meshes.buildScene3DMesh(src, false);
    assert.deepEqual([...b.positions], [...a.positions]);
    assert.deepEqual([...b.indices], [...a.indices]);
  });

  // ---------------------------------------------------------------------------------------------
  // Scenes, hierarchy, camera
  // ---------------------------------------------------------------------------------------------
  const W = 1080, H = 1920, FPS = 30;
  function evalScene(scene, frame, { inPoint = 0, w = W, h = H } = {}) {
    return ev.evaluateScene3D({ scene, frame, inPoint, fps: FPS, width: w, height: h, evalNumber: evalPure });
  }
  const pt = (m, p) => { const r = mat4.transformPoint(m, p[0], p[1], p[2]); return [r[0], r[1], r[2]]; };

  check('hierarchy: world = parent x local (rotation + offset + scale), hidden parent hides its children', () => {
    let s = edit.createDefaultScene3D('empty');
    ({ scene: s } = edit.addScene3DNode(s, { id: 'arm', rotation: [0, 90, 0], position: [0, 1, 0], scale: 2 }));
    ({ scene: s } = edit.addScene3DNode(s, { id: 'hand', parentId: 'arm', position: [1, 0, 0], mesh: { kind: 'box' } }));
    const r = evalScene(s, 0);
    const p = pt(r.worlds.hand, [0, 0, 0]);
    near(p[0], 0, 1e-9); near(p[1], 1, 1e-9); near(p[2], -2, 1e-9); // +X turned 90 about Y = -Z, doubled
    assert.equal(r.items.length, 1);
    s = edit.updateScene3DNode(s, 'arm', { visible: false });
    assert.equal(evalScene(s, 0).items.length, 0, 'hidden parent hides the child');
    // A raw parent cycle (never produced by the editor) does not hang and still evaluates.
    const cyc = structuredClone(s);
    cyc.nodes[0].parentId = 'hand';
    cyc.nodes[0].visible = true;
    const rc = evalScene(cyc, 0);
    assert.ok(rc.worlds.arm && rc.worlds.hand);
  });

  const defaultScene = edit.createDefaultScene3D('default');
  check('camera: orbit eye placement (azimuth 0 on +Z, 90 on +X, elevation up), basis orthonormal and right-handed', () => {
    const P = { target: [1, 2, 3], distance: 5, azimuth: 0, elevation: 0, roll: 0, fov: 40 };
    assert.deepEqual(cam.orbitEye(P).map((v) => Math.round(v * 1e9) / 1e9), [1, 2, 8]);
    const e90 = cam.orbitEye({ ...P, azimuth: 90 });
    near(e90[0], 6, 1e-9); near(e90[2], 3, 1e-9);
    const up = cam.orbitEye({ ...P, elevation: 90 });
    near(up[1], 7, 1e-9);
    for (let k = 0; k < 40; k++) {
      const p = { target: [0, 0, 0], distance: 1 + rnd() * 9, azimuth: rnd() * 720 - 360, elevation: rnd() * 180 - 90, roll: rnd() * 360 - 180, fov: 30 };
      const { back, right, up: u } = cam.orbitBasis(p);
      const d = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
      near(d(right, right), 1, 1e-9); near(d(u, u), 1, 1e-9); near(d(back, back), 1, 1e-9);
      near(d(right, u), 0, 1e-9); near(d(right, back), 0, 1e-9); near(d(u, back), 0, 1e-9);
      const cr = [right[1] * u[2] - right[2] * u[1], right[2] * u[0] - right[0] * u[2], right[0] * u[1] - right[1] * u[0]];
      for (let i = 0; i < 3; i++) near(cr[i], back[i], 1e-9, 'right x up = back');
      const v = cam.orbitView(p);
      const eyeV = pt(v, cam.orbitEye(p));
      for (let i = 0; i < 3; i++) near(eyeV[i], 0, 1e-9, 'eye at the view origin');
      const tV = pt(v, p.target);
      near(tV[2], -p.distance, 1e-9, 'target straight ahead');
    }
  });
  check('camera: y-up projection (up = top of the frame), right = right, roll positive turns the picture clockwise, fov scale', () => {
    const p = { target: [0, 0, 0], distance: 4, azimuth: 0, elevation: 0, roll: 0, fov: 50 };
    const c = cam.resolveOrbitCamera(p, 1, [{ min: [-1, -1, -1], max: [1, 1, 1], world: mat4.identity() }]);
    const ndc = (wp) => { const r = mat4.transformPoint(c.viewProjection, wp[0], wp[1], wp[2]); return [r[0] / r[3], r[1] / r[3], r[2] / r[3]]; };
    const upN = ndc([0, 1, 0]);
    assert.ok(upN[1] > 0 && Math.abs(upN[0]) < 1e-9, 'world +Y projects up');
    near(upN[1], 1 / (4 * Math.tan((25 * Math.PI) / 180)), 1e-9, 'fov scale');
    assert.ok(ndc([1, 0, 0])[0] > 0, 'world +X projects right at azimuth 0');
    const rolled = cam.resolveOrbitCamera({ ...p, roll: 20 }, 1, [{ min: [-1, -1, -1], max: [1, 1, 1], world: mat4.identity() }]);
    const r = mat4.transformPoint(rolled.viewProjection, 1, 0, 0);
    assert.ok(r[0] / r[3] > 0 && r[1] / r[3] < 0, 'a point right of the target drops below the centre: the picture turns clockwise');
    const top = cam.resolveOrbitCamera({ ...p, elevation: 90 }, 1, []);
    for (const x of top.view) assert.ok(Number.isFinite(x), 'looking straight down never degenerates');
  });
  check('camera: tight near / far - every visible vertex lands inside clip depth 0..1, the range hugs the scene', () => {
    for (const az of [0, 25, 140, 300]) {
      for (const el of [-30, 15, 80]) {
        const s = edit.setScene3DCamera(defaultScene, { azimuth: az, elevation: el, distance: 7 });
        const r = evalScene(s, 0);
        let dMin = Infinity, dMax = -Infinity;
        for (const it of r.items) {
          const mv = mat4.multiply(r.camera.view, it.world);
          for (let v = 0; v < it.mesh.vertexCount; v++) {
            const [x, y, z] = [it.mesh.positions[v * 3], it.mesh.positions[v * 3 + 1], it.mesh.positions[v * 3 + 2]];
            const c = mat4.transformPoint(it.mvp, x, y, z);
            assert.ok(c[3] > 0, 'in front of the camera');
            const zc = c[2] / c[3];
            assert.ok(zc >= 0 && zc <= 1, `clip depth ${zc} at az ${az} el ${el}`);
            const d = -mat4.transformPoint(mv, x, y, z)[2];
            dMin = Math.min(dMin, d); dMax = Math.max(dMax, d);
          }
        }
        assert.ok(r.camera.far / r.camera.near < 1e4 + 1e-6);
        // Box + plane bounds corners ARE vertices, so the range hugs the real depths (0.1 % + 1e-4 padding).
        assert.ok(r.camera.near <= dMin && r.camera.near >= dMin * 0.998 - 2e-4, `near ${r.camera.near} hugs the closest vertex ${dMin} (az ${az} el ${el})`);
        assert.ok(r.camera.far >= dMax && r.camera.far <= dMax * 1.002 + 2e-4, `far ${r.camera.far} hugs the farthest vertex ${dMax}`);
      }
    }
    // Inside the geometry: near clamps to far / 1e4 (behind-camera geometry is clipped), no NaN.
    const inside = edit.setScene3DCamera(defaultScene, { distance: 0.1, target: [0, 0.6, 0] });
    const ri = evalScene(inside, 0);
    near(ri.camera.near, ri.camera.far / 1e4, 1e-9, 'near floor');
    // No meshes: a range around the distance.
    const empty = evalScene(edit.createDefaultScene3D('empty'), 0);
    assert.ok(empty.items.length === 0 && empty.camera.near > 0 && empty.camera.far > empty.camera.near);
  });

  // ---------------------------------------------------------------------------------------------
  // Scene time
  // ---------------------------------------------------------------------------------------------
  function spinner() {
    let s = edit.createDefaultScene3D('empty');
    ({ scene: s } = edit.addScene3DNode(s, { id: 'spin', mesh: { kind: 'box' } }));
    s.nodes[0].transform.rotationY = { ...s.nodes[0].transform.rotationY, keyframes: [createKeyframe(0, 0), createKeyframe(60, 360)] };
    s.camera.azimuth = { ...s.camera.azimuth, keyframes: [createKeyframe(10, 0), createKeyframe(70, 90)] };
    s.lights[1].intensity = { ...s.lights[1].intensity, keyframes: [createKeyframe(0, 0), createKeyframe(30, 3)] };
    return s;
  }
  const rotY = (r) => Math.atan2(r.worlds.spin[8], r.worlds.spin[0]) * 180 / Math.PI;
  check('scene time: identity counts seconds from the in-point; node + light keys are scene frames, the camera keys comp frames', () => {
    const s = spinner();
    const r = evalScene(s, 25, { inPoint: 10 });
    near(r.sceneTime, 0.5, 1e-12); near(r.sceneFrame, 15, 1e-9);
    near(rotY(r), 90, 1e-6, 'node at scene frame 15 of 60 = 90 deg');
    near(r.lights.find((l) => l.id === 'key').color[0], 1.5, 1e-9, 'light intensity at scene frame 15');
    near(ev.cameraParamsAt(s.camera, 25, evalPure).azimuth, 22.5, 1e-9, 'camera at comp frame 25');
  });
  check('scene time: speed segments (quarter speed, freeze, reverse) drive nodes + lights; the camera ignores them', () => {
    const base = spinner();
    const time = edit.sceneTimeFromSpeed([{ frame: 30, speed: 0.25 }, { frame: 50, speed: 0 }, { frame: 70, speed: -1 }], 0, 100, FPS);
    const s = { ...base, time };
    const at = (f) => ev.sceneSecondsAt(s, f, 0, FPS, evalPure);
    near(at(15), 0.5, 1e-12); near(at(30), 1, 1e-12); near(at(40), 1 + 0.25 / 3, 1e-12); near(at(50), 1 + 0.5 / 3, 1e-12);
    near(at(60), at(50), 1e-12, 'freeze'); near(at(80), at(70) - 1 / 3, 1e-12, 'backwards');
    near(rotY(evalScene(s, 40)), 32.5 * 6 - 360, 1e-6, 'node at scene frame 32.5 = 195 deg (atan2 wraps to -165)');
    assert.deepEqual(evalScene(s, 55).worlds.spin, evalScene(s, 65).worlds.spin, 'a freeze holds the scene');
    near(ev.cameraParamsAt(s.camera, 55, evalPure).azimuth, ev.cameraParamsAt(base.camera, 55, evalPure).azimuth, 0, 'camera keeps comp time');
    assert.notDeepEqual(evalScene(s, 55).camera.view, evalScene(s, 65).camera.view, 'the camera keeps moving through the freeze');
    assert.deepEqual(edit.speedSegmentsFromTime(time, FPS), [{ frame: 30, speed: 0.25 }, { frame: 50, speed: 0 }, { frame: 70, speed: -1 }]);
    assert.equal(edit.sceneTimeFromSpeed([{ frame: 20, speed: 1 }], 0, 100, FPS), undefined, 'all 1x = identity');
    assert.throws(() => edit.sceneTimeFromSpeed([{ frame: 0, speed: 1000 }], 0, 100, FPS), /-64..64/);
  });

  // ---------------------------------------------------------------------------------------------
  // resolveFrame integration + frame purity
  // ---------------------------------------------------------------------------------------------
  function sceneComp() {
    const comp = createComposition('S3D', { width: W, height: H, frameRate: FPS, durationFrames: 120, backgroundColor: [0, 0, 0, 1] });
    const layer = createScene3DLayer('3D Scene', W, H, 100, 'default');
    layer.inPoint = 10;
    layer.outPoint = 110;
    let s = layer.scene3d;
    ({ scene: s } = edit.addScene3DNode(s, { id: 'pivot', position: [0, 0.6, 0] }));
    ({ scene: s } = edit.addScene3DNode(s, { id: 'ball', parentId: 'pivot', mesh: { kind: 'sphere', segments: 12, rings: 8 }, position: [1.5, 0, 0], material: { baseColor: '#3366ff', pattern: { kind: 'check', color: '#ffffff', scale: 0.2 } } }));
    ({ scene: s } = edit.addScene3DNode(s, { id: 'glass', mesh: { kind: 'cylinder' }, position: [-1.5, 0.5, 0], material: { opacity: 0.5 } }));
    ({ scene: s } = edit.addScene3DLight(s, { kind: 'point', id: 'bulb', nodeId: 'ball', position: [0, 0.5, 0], range: 3 }));
    s.nodes.find((n) => n.id === 'pivot').transform.rotationY.keyframes = [createKeyframe(0, 0), createKeyframe(90, 270)];
    s.camera.azimuth.keyframes = [createKeyframe(10, 0), createKeyframe(100, 120)];
    s = { ...s, time: edit.sceneTimeFromSpeed([{ frame: 40, speed: 0.5 }], layer.inPoint, layer.outPoint, FPS) };
    layer.scene3d = s;
    comp.layers = [createRectangleLayer('bg', W / 2, H / 2, 200, 200, [1, 0, 0, 1], 120), layer];
    return { comp, layer };
  }
  const plain = (r) => JSON.stringify(r, (_k, v) => (ArrayBuffer.isView(v) ? Array.from(v) : v));
  check('resolveFrame: a scene3d layer resolves to a scene3d payload (clock, camera, lights, draw list) in its time range only', () => {
    const { comp } = sceneComp();
    const r = resolveFrame(comp, 25);
    const l = r.layers.find((x) => x.layerType === 'scene3d');
    assert.ok(l && l.scene3d);
    near(l.scene3d.sceneTime, 0.5, 1e-9);
    assert.equal(l.scene3d.width, W); assert.equal(l.scene3d.height, H);
    assert.deepEqual(l.scene3d.items.map((i) => i.nodeId), ['ground', 'cube', 'ball', 'glass'], 'opaque in node order, then transparent');
    assert.ok(l.scene3d.lights.some((x) => x.id === 'bulb'));
    assert.equal(resolveFrame(comp, 5).layers.find((x) => x.layerType === 'scene3d'), undefined, 'before the in-point');
    assert.ok(r.layers.some((x) => x.layerType === 'shape'), 'other layers still resolve');
  });
  check('frame purity: a scrambled scrub resolves byte-identical frames', () => {
    const { comp } = sceneComp();
    const frames = [12, 97, 40, 41, 13, 70, 12, 108, 55, 97];
    const first = new Map();
    for (const f of frames) {
      const s = plain(resolveFrame(comp, f).layers.find((x) => x.layerType === 'scene3d'));
      if (first.has(f)) assert.equal(s, first.get(f), `frame ${f} differs on the second visit`);
      else first.set(f, s);
    }
    const again = sceneComp().comp;
    for (const f of [12, 70]) assert.equal(plain(resolveFrame(again, f).layers.find((x) => x.layerType === 'scene3d').scene3d), plain(resolveFrame(comp, f).layers.find((x) => x.layerType === 'scene3d').scene3d));
  });
  check('draw list: mvp = viewProjection x world, mirrored on negative scale, zero scale / opacity 0 dropped, transparent back to front', () => {
    let s = edit.createDefaultScene3D('empty');
    ({ scene: s } = edit.addScene3DNode(s, { id: 'a', mesh: { kind: 'box' }, position: [0, 0, -3], material: { opacity: 0.5 } }));
    ({ scene: s } = edit.addScene3DNode(s, { id: 'b', mesh: { kind: 'box' }, position: [0, 0, 2], material: { opacity: 0.5 } }));
    ({ scene: s } = edit.addScene3DNode(s, { id: 'c', mesh: { kind: 'box' }, scale: [-1, 1, 1] }));
    ({ scene: s } = edit.addScene3DNode(s, { id: 'd', mesh: { kind: 'box' }, scale: 0 }));
    ({ scene: s } = edit.addScene3DNode(s, { id: 'e', mesh: { kind: 'box' }, material: { opacity: 0 } }));
    s = edit.setScene3DCamera(s, { azimuth: 0, elevation: 0, target: [0, 0, 0], distance: 8 });
    const r = evalScene(s, 0);
    assert.deepEqual(r.items.map((i) => i.nodeId), ['c', 'a', 'b'], 'opaque c, then a (far) before b (near)');
    assert.equal(r.items[0].mirrored, true);
    assert.equal(r.items[1].mirrored, false);
    for (const it of r.items) {
      const want = mat4.multiply(r.camera.viewProjection, it.world);
      for (let i = 0; i < 16; i++) near(it.mvp[i], want[i], 1e-9);
      const inv = mat4.invert(it.world);
      const nm = mat4.transpose(inv);
      for (let i = 0; i < 16; i++) near(it.normalMatrix[i], nm[i], 1e-9);
    }
  });
  check('lights: directional direction from azimuth / elevation, point light follows its node, off / zero intensity dropped', () => {
    let s = edit.createDefaultScene3D('empty');
    s = edit.updateScene3DLight(s, 'key', { azimuth: 0, elevation: 0 });
    s = edit.updateScene3DLight(s, 'rim', { enabled: false });
    ({ scene: s } = edit.addScene3DNode(s, { id: 'm', position: [2, 0, 0], rotation: [0, 0, 90] }));
    ({ scene: s } = edit.addScene3DLight(s, { kind: 'point', id: 'p', nodeId: 'm', position: [1, 0, 0] }));
    ({ scene: s } = edit.addScene3DLight(s, { kind: 'directional', id: 'dark', intensity: 0 }));
    const r = evalScene(s, 0);
    assert.deepEqual(r.lights.map((l) => l.id), ['ambient', 'key', 'p']);
    const key = r.lights[1];
    near(key.direction[2], 1, 1e-12, 'azimuth 0 = from +Z');
    const p = r.lights[2].position;
    near(p[0], 2, 1e-9); near(p[1], 1, 1e-9); near(p[2], 0, 1e-9); // +X rotated 90 about Z = +Y, offset by the node
  });
  check('shading reference: lit side brighter, shading 0 = flat colour, emissive adds, patterns alternate, rim on the edges', () => {
    const lights = [{ id: 'k', kind: 'directional', color: [1, 1, 1], direction: [0, 1, 0] }, { id: 'a', kind: 'ambient', color: [0.2, 0.2, 0.2] }];
    const mat = { baseColor: [0.5, 0.5, 0.5], pattern: null, shading: 1, emissive: [0, 0, 0], opacity: 1 };
    const top = shading.shadeScene3DPoint(mat, [0, 0, 0], [0, 0, 0], [0, 1, 0], [0, 0, 5], lights);
    const side = shading.shadeScene3DPoint(mat, [0, 0, 0], [0, 0, 0], [1, 0, 0], [0, 0, 5], lights);
    near(top.rgb[0], 0.6, 1e-12); near(side.rgb[0], 0.1, 1e-12);
    assert.deepEqual(shading.shadeScene3DPoint({ ...mat, shading: 0 }, [0, 0, 0], [0, 0, 0], [1, 0, 0], [0, 0, 5], lights).rgb, [0.5, 0.5, 0.5]);
    near(shading.shadeScene3DPoint({ ...mat, emissive: [1, 0, 0] }, [0, 0, 0], [0, 0, 0], [1, 0, 0], [0, 0, 5], lights).rgb[0], 1.1, 1e-12);
    const chk = { kind: 'check', color: [1, 1, 1], scale: 1 };
    assert.notDeepEqual(shading.patternAlbedo([0, 0, 0], chk, [0.5, 0.5, 0.5]), shading.patternAlbedo([0, 0, 0], chk, [1.5, 0.5, 0.5]));
    assert.deepEqual(shading.patternAlbedo([0, 0, 0], chk, [0.5, 0.5, 0.5]), shading.patternAlbedo([0, 0, 0], chk, [2.5, 0.5, 0.5]));
    const plaid = { kind: 'plaid', color: [1, 0, 0], color2: [0, 0, 1], scale: 1, width: 0.5, axis: 'x' };
    assert.deepEqual(shading.patternAlbedo([0, 0, 0], plaid, [0, 0, 0]), [0, 0, 1], 'both bands cross');
    assert.deepEqual(shading.patternAlbedo([0, 0, 0], plaid, [0.5, 0, 0]), [1, 0, 0], 'one band');
    assert.deepEqual(shading.patternAlbedo([0, 0, 0], plaid, [0.5, 0.5, 0]), [0, 0, 0], 'no band');
    const rim = [{ id: 'r', kind: 'rim', color: [1, 1, 1], direction: [0, 0, -1], power: 2 }];
    const edge = shading.lightAt([1, 0, 0], [0, 0, 0], [0, 0, 5], rim)[0];
    const facing = shading.lightAt([0, 0, 1], [0, 0, 0], [0, 0, 5], rim)[0];
    assert.ok(edge > 0.4 && facing === 0, `rim lights the silhouette (${edge}) not the face toward the camera (${facing})`);
    const bulb = [{ id: 'p', kind: 'point', color: [1, 1, 1], position: [0, 1, 0], range: 2 }];
    near(shading.lightAt([0, 1, 0], [0, 0, 0], [0, 0, 5], bulb)[0], 0.5625, 1e-12, 'point falloff (1 - (1/2)^2)^2');
    assert.equal(shading.lightAt([0, 1, 0], [0, -2, 0], [0, 0, 5], bulb)[0], 0, 'beyond range');
  });

  // ---------------------------------------------------------------------------------------------
  // Edit ops
  // ---------------------------------------------------------------------------------------------
  check('edit: ids, parents, merges, kind change, keyed refusal, removal + light detach, caps, readable errors', () => {
    let s = edit.createDefaultScene3D('empty');
    let id;
    ({ scene: s, nodeId: id } = edit.addScene3DNode(s, { mesh: { kind: 'box' } })); assert.equal(id, 'box-1');
    ({ scene: s, nodeId: id } = edit.addScene3DNode(s, { mesh: { kind: 'box', width: 3 } })); assert.equal(id, 'box-2');
    ({ scene: s, nodeId: id } = edit.addScene3DNode(s, {})); assert.equal(id, 'group-1');
    assert.throws(() => edit.addScene3DNode(s, { id: 'box-1' }), /already used/);
    assert.throws(() => edit.addScene3DNode(s, { id: 'key' }), /already used/, 'nodes and lights share ids');
    assert.throws(() => edit.addScene3DNode(s, { id: '9lives' }), /must start with a letter/);
    assert.throws(() => edit.addScene3DNode(s, { parentId: 'nope' }), /no node "nope".*box-1/);
    assert.throws(() => edit.addScene3DNode(s, { material: { opacity: 0.5 } }), /group\) has no material/);
    s = edit.updateScene3DNode(s, 'box-1', { parentId: 'group-1' });
    s = edit.updateScene3DNode(s, 'box-2', { parentId: 'box-1' });
    assert.throws(() => edit.updateScene3DNode(s, 'group-1', { parentId: 'box-2' }), /cannot be parented/);
    s = edit.updateScene3DNode(s, 'box-2', { mesh: { depth: 4 } });
    assert.deepEqual(s.nodes[1].mesh, { kind: 'box', width: 3, height: 1, depth: 4 }, 'same kind merges');
    s = edit.updateScene3DNode(s, 'box-2', { mesh: { kind: 'sphere', radius: 2 } });
    assert.deepEqual(s.nodes[1].mesh, { kind: 'sphere', radius: 2, segments: 16, rings: 10 }, 'kind change = defaults + patch');
    s = edit.updateScene3DNode(s, 'box-2', { material: { baseColor: '#ff0000', pattern: { kind: 'stripe', color: [0, 0, 1], axis: 'x' } } });
    assert.deepEqual(s.nodes[1].material.baseColor, [1, 0, 0]);
    s.nodes[1].transform.positionX.keyframes = [createKeyframe(0, 0), createKeyframe(10, 1)];
    assert.throws(() => edit.updateScene3DNode(s, 'box-2', { position: [1, 2, 3] }), /keyframed.*scene3d\.nodes\.box-2\.transform\.positionX/);
    const before = JSON.stringify(s);
    assert.throws(() => edit.updateScene3DNode(s, 'box-2', { position: [1, 2, 3] }));
    assert.equal(JSON.stringify(s), before, 'a refused edit changes nothing');
    ({ scene: s } = edit.addScene3DLight(s, { kind: 'point', id: 'muzzle', nodeId: 'box-2' }));
    const res = edit.removeScene3DNode(s, 'box-1');
    assert.deepEqual(res.removed, ['box-1', 'box-2']);
    assert.equal(res.scene.lights.find((l) => l.id === 'muzzle').nodeId, undefined, 'detached');
    assert.throws(() => edit.updateScene3DLight(s, 'key', { position: [0, 0, 0] }), /for point lights/);
    assert.throws(() => edit.updateScene3DLight(s, 'key', { kind: 'point' }), /kind cannot change/);
    let full = edit.createDefaultScene3D('empty');
    for (let k = 0; k < 5; k++) ({ scene: full } = edit.addScene3DLight(full, { kind: 'point' }));
    assert.throws(() => edit.addScene3DLight(full, { kind: 'point' }), /at most 8 lights/);
    assert.throws(() => edit.setScene3DCamera(s, { fov: 200 }), /1\.\.170/);
    assert.throws(() => edit.setScene3DCamera(s, { distance: 0 }), /> 0/);
    assert.throws(() => edit.addScene3DNode(s, { mesh: { kind: 'box' }, material: { baseColor: 'red' } }), /hex colour/);
  });
  check('edit: keyframe paths - ids resolve to indices, node shorthands expand, optional channels are created on first key', () => {
    const s = edit.createDefaultScene3D('default');
    assert.equal(edit.canonicalScene3DPath(s, 'scene3d.nodes.cube.transform.rotationY'), 'scene3d.nodes.1.transform.rotationY');
    assert.equal(edit.canonicalScene3DPath(s, 'scene3d.nodes.cube.rotationY'), 'scene3d.nodes.1.transform.rotationY');
    assert.equal(edit.canonicalScene3DPath(s, 'scene3d.nodes.cube.opacity'), 'scene3d.nodes.1.material.opacity');
    assert.equal(edit.canonicalScene3DPath(s, 'scene3d.lights.rim.intensity'), 'scene3d.lights.2.intensity');
    assert.equal(edit.canonicalScene3DPath(s, 'scene3d.nodes.0.transform.positionY'), 'scene3d.nodes.0.transform.positionY');
    assert.equal(edit.canonicalScene3DPath(s, 'scene3d.camera.azimuth'), 'scene3d.camera.azimuth');
    const t = edit.prepareScene3DKeyPath(s, 'scene3d.time');
    assert.ok(t.scene.time && t.scene.time.keyframes.length === 0 && !s.time);
    const sx = edit.prepareScene3DKeyPath(s, 'scene3d.nodes.cube.scaleX');
    assert.equal(sx.path, 'scene3d.nodes.1.transform.scaleX');
    assert.equal(sx.scene.nodes[1].transform.scaleX.defaultValue, 1);
    assert.equal(edit.prepareScene3DKeyPath(s, 'transform.position'), null);
    assert.ok(edit.scene3dKeyPaths(s).includes('scene3d.nodes.cube.material.emissiveIntensity'));
  });

  // ---------------------------------------------------------------------------------------------
  // Persistence
  // ---------------------------------------------------------------------------------------------
  check('save / load + .ffx round trip: the scene payload survives unchanged, idempotent, same resolved frames', () => {
    const { comp, layer } = sceneComp();
    let s = layer.scene3d;
    ({ scene: s } = edit.addScene3DNode(s, { id: 'logo', mesh: { kind: 'extrude', points: [[-1, -1], [1, -1], [1, 1], [-1, 1]], holes: [[[-0.4, -0.4], [-0.4, 0.4], [0.4, 0.4], [0.4, -0.4]]], depth: 0.2 }, smooth: false, scale: [1, 2, 1], material: { pattern: { kind: 'plaid', color: '#aa2222', color2: '#331111', scale: 0.3, width: 0.25, axis: 'y' }, emissiveColor: '#ffaa00', emissiveIntensity: 0.5 } }));
    s.nodes.find((n) => n.id === 'ball').smooth = true;
    s.nodes.find((n) => n.id === 'logo').material.emissiveIntensity.keyframes = [{ ...createKeyframe(0, 0), interpolation: 'bezier', handleIn: [0.4, 0], handleOut: [0.6, 1], easing: 'easeOutCubic' }, createKeyframe(12, 4)];
    layer.scene3d = s;
    const doc = { version: 2, rootCompositionId: comp.id, scenes: [comp.id], compositions: { [comp.id]: comp } };
    const ffx = JSON.stringify({ format: 'flashfx-project', ffxVersion: 1, scene: serializeDocument(doc), assets: [], preview: null });
    const loaded = deserializeDocument(JSON.parse(ffx).scene);
    const l1 = loaded.compositions[comp.id].layers.find((l) => l.type === 'scene3d');
    assert.ok(l1, 'the scene3d layer survives load (not stripped)');
    assert.deepEqual(l1.scene3d, layer.scene3d, 'scene payload unchanged');
    const again = deserializeDocument(serializeDocument(loaded));
    assert.deepEqual(again.compositions[comp.id], loaded.compositions[comp.id], 'second round trip identical');
    for (const f of [11, 45, 80]) {
      const a = resolveFrame(comp, f).layers.find((x) => x.layerType === 'scene3d').scene3d;
      const b = resolveFrame(loaded.compositions[comp.id], f).layers.find((x) => x.layerType === 'scene3d').scene3d;
      assert.equal(plain(b), plain(a), `frame ${f} resolves the same after load`);
    }
  });
  check('sanitizer: corrupt input never crashes - ids renamed, cycles broken, bad mesh -> group, bad keys dropped, ranges clamped', () => {
    const raw = {
      nodes: [
        { id: 'a', parentId: 'b', mesh: { kind: 'box', width: 2 }, transform: { positionX: { keyframes: [{ frame: 0, value: 1 }, { frame: NaN, value: 2 }, { frame: 5, value: 'x' }, { frame: 3, value: 9, interpolation: 'warp' }] } } },
        { id: 'b', parentId: 'a', mesh: { kind: 'extrude', points: [[0, 0], [1, 1], [1, 0], [0, 1]] } },
        { id: 'a', mesh: { kind: 'sphere', segments: 9999 }, material: { baseColor: [2, -1, 0.5], opacity: { defaultValue: 7, keyframes: [] }, pattern: { kind: 'zigzag' } } },
        { id: '1bad', parentId: 'ghost' },
        'not a node',
      ],
      lights: [{ kind: 'laser' }, { kind: 'rim', elevation: 400, power: 99 }, { kind: 'point', nodeId: 'a', range: -3 }],
      camera: { fov: { defaultValue: 900, keyframes: [{ frame: 0, value: -5 }] }, distance: -2 },
      time: { keyframes: [{ frame: 0, value: 0 }, { frame: 30, value: Infinity }] },
    };
    const s = san.sanitizeScene3D(raw);
    assert.deepEqual(s.nodes.map((n) => n.id), ['a', 'b', 'node-1', 'node-2']);
    const roots = s.nodes.filter((n) => n.parentId === null).map((n) => n.id);
    assert.ok(roots.includes('a') || roots.includes('b'), 'the a <-> b cycle is broken');
    assert.equal(s.nodes[3].parentId, null, 'dangling parent -> root');
    assert.deepEqual(s.nodes[0].transform.positionX.keyframes.map((k) => [k.frame, k.value, k.interpolation]), [[0, 1, 'linear'], [3, 9, 'linear']]);
    assert.equal(s.nodes[1].mesh, undefined, 'self-crossing extrude dropped, node kept as a group');
    assert.equal(s.nodes[2].mesh.segments, 128);
    assert.deepEqual(s.nodes[2].material.baseColor, [1, 0, 0.5]);
    assert.equal(s.nodes[2].material.opacity.defaultValue, 1);
    assert.equal(s.nodes[2].material.pattern, undefined);
    assert.deepEqual(s.lights.map((l) => l.kind), ['rim', 'point']);
    assert.equal(s.lights[0].elevation, 90); assert.equal(s.lights[0].power, 16);
    assert.equal(s.lights[1].range, 1e-3); assert.equal(s.lights[1].nodeId, 'a');
    assert.equal(s.camera.fov.defaultValue, 170); assert.equal(s.camera.fov.keyframes[0].value, 1);
    assert.equal(s.camera.distance.defaultValue, 1e-3);
    assert.deepEqual(s.time.keyframes.map((k) => k.frame), [0]);
    // It evaluates.
    const r = evalScene(s, 3);
    assert.ok(Array.isArray(r.items));
    assert.deepEqual(san.sanitizeScene3D(null), edit.createDefaultScene3D('empty'));
    // A valid scene is a fixed point of the sanitizer.
    const { layer } = sceneComp();
    assert.deepEqual(san.sanitizeScene3D(JSON.parse(JSON.stringify(layer.scene3d))), layer.scene3d);
  });
  check('shiftLayerKeyframes: moving a scene3d clip shifts the camera + time curve (comp frames), not node / light keys (scene frames)', () => {
    const { layer } = sceneComp();
    const shifted = shiftLayerKeyframes(layer, 20);
    assert.deepEqual(shifted.scene3d.nodes, layer.scene3d.nodes);
    assert.deepEqual(shifted.scene3d.lights, layer.scene3d.lights);
    assert.deepEqual(shifted.scene3d.camera.azimuth.keyframes.map((k) => k.frame), [30, 120]);
    assert.deepEqual(shifted.scene3d.time.keyframes.map((k) => k.frame), layer.scene3d.time.keyframes.map((k) => k.frame + 20));
    // Moved together with its in-point, the scene plays identically relative to the clip.
    const moved = { ...shifted, inPoint: layer.inPoint + 20, outPoint: layer.outPoint + 20 };
    for (const f of [15, 50, 90]) {
      const a = ev.evaluateScene3D({ scene: layer.scene3d, frame: f, inPoint: layer.inPoint, fps: FPS, width: W, height: H, evalNumber: evalPure });
      const b = ev.evaluateScene3D({ scene: moved.scene3d, frame: f + 20, inPoint: moved.inPoint, fps: FPS, width: W, height: H, evalNumber: evalPure });
      assert.equal(plain(b), plain(a), `clip-relative frame ${f}`);
    }
  });
  check('renderer + store wiring: the renderer draws scene3d through its mesh pre-pass + the image bucket (B95), own track type', () => {
    const renderer = readFileSync('src/engine/renderer.ts', 'utf8');
    // (B100 passes the texture provider for textured surfaces as a fifth argument.)
    assert.match(renderer, /this\.scene3d\.render\(device, gpu\.format, layer\.id, layer\.scene3d(, sceneTextures\(layer\.id\))?\)/);
    assert.match(renderer, /if \(sceneViews\.has\(layer\.id\)\) imageLayers\.push\(\{ index: i, layer \}\);/);
    const store = readFileSync('src/store/editor.ts', 'utf8');
    assert.match(store, /case 'scene3d': return 'scene3d';/);
    const validation = readFileSync('src/project-system/services/validation.ts', 'utf8');
    assert.match(validation, /case 'scene3d':/);
  });

  console.log(`\nverify:scene3d-core - ${passed} checks passed`);
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
