// Acceptance harness for the pure half of B95 (the Scene3D GPU render): the uniform packing the WGSL mesh pass
// reads (src/core/scene3d/gpuPack.ts) and the CPU raster twin the gpu:scene3d harness compares the GPU against
// (src/core/scene3d/raycast.ts). Bundles the real modules (+ the real SCENE3D_WGSL string from
// engine/scene3dRenderer.ts) and asserts with node:assert:
//  - the WGSL ItemU / SceneU / Light structs lay out (WGSL alignment rules) exactly at the offsets gpuPack
//    writes, and their sizes equal SCENE3D_ITEM_BYTES / SCENE3D_SCENE_FLOATS x 4;
//  - scene block: eye, light count (capped at 8), kind codes, direction / position, range, rim power;
//  - item block: mvp, world, normal-matrix columns, material, pattern codes + the per-kind axis / width defaults
//    shading.ts uses, colour2 fallback, the stride of packScene3DItems;
//  - the raycast twin: pixel -> NDC, the centre ray hits the cube's front face with the outward normal, back
//    faces are culled (a camera inside a closed box sees nothing, a plane is invisible from below), mirrored
//    items still show their outward faces, depth order, transparency only in front of the opaque hit and in
//    draw order, near / far clipping, premultiplied output, agreement with the projection of a vertex, purity.
//   node scripts/verify-scene3d-render.mjs   (or: npm run verify:scene3d-render)

import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'scene3d-render-verify-'));
let passed = 0;
function check(name, fn) { fn(); passed++; console.log(`  ok ${name}`); }
const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg ?? ''} expected ${b}, got ${a} (eps ${eps})`);

try {
  const outfile = join(tmp, 'bundle.mjs');
  await build({
    stdin: {
      contents: `
        export * as pack from './src/core/scene3d/gpuPack';
        export * as ray from './src/core/scene3d/raycast';
        export * as ev from './src/core/scene3d/evaluate';
        export * as edit from './src/core/scene3d/edit';
        export * as shading from './src/core/scene3d/shading';
        export * as mat4 from './src/core/mat4';
        export { evaluateKeyframed } from './src/core/keyframeEval';
        export { SCENE3D_WGSL } from './src/engine/scene3dRenderer';
      `,
      resolveDir: process.cwd(), loader: 'ts', sourcefile: 'entry.ts',
    },
    bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent',
  });
  const M = await import(pathToFileURL(outfile).href);
  const { pack, ray, ev, edit, shading, mat4 } = M;
  const evalNumber = (p, f) => (p.keyframes.length ? M.evaluateKeyframed(p, f) : p.defaultValue);
  const W = 320, H = 180;
  const resolve = (scene, frame = 0) => ev.evaluateScene3D({ scene, frame, inPoint: 0, fps: 30, width: W, height: H, evalNumber });
  const add = (scene, spec) => edit.addScene3DNode(scene, spec).scene;

  // ---- WGSL layout ----
  const SIZES = { f32: [4, 4], vec4f: [16, 16], mat4x4f: [64, 16] };
  function structLayout(name, extra = {}) {
    const m = M.SCENE3D_WGSL.match(new RegExp(`struct ${name}\\s*\\{([^}]*)\\}`));
    assert.ok(m, `struct ${name} in SCENE3D_WGSL`);
    let off = 0, maxAlign = 0;
    const fields = {};
    for (const part of m[1].split(/,(?![^<]*>)/).map((x) => x.trim()).filter(Boolean)) {
      const [fname, ftype] = part.split(':').map((x) => x.trim());
      const arr = ftype.match(/^array<(\w+),\s*(\d+)>$/);
      const [size, align] = arr ? [extra[arr[1]].size * Number(arr[2]), extra[arr[1]].align] : (SIZES[ftype] ?? [extra[ftype].size, extra[ftype].align]);
      off = Math.ceil(off / align) * align;
      fields[fname] = off;
      off += size;
      maxAlign = Math.max(maxAlign, align);
    }
    return { fields, size: Math.ceil(off / maxAlign) * maxAlign, align: maxAlign };
  }
  const light = structLayout('Light');
  const sceneU = structLayout('SceneU', { Light: light });
  const itemU = structLayout('ItemU');
  check(`WGSL Light (${light.size} B) / SceneU (${sceneU.size} B) match the scene block (${pack.SCENE3D_SCENE_FLOATS} floats)`, () => {
    assert.deepEqual(light.fields, { color: 0, vec: 16, params: 32 });
    assert.equal(light.size, 48);
    assert.deepEqual(sceneU.fields, { eye: 0, info: 16, lights: 32 });
    assert.equal(sceneU.size, pack.SCENE3D_SCENE_FLOATS * 4);
    assert.ok(M.SCENE3D_WGSL.includes(`array<Light, ${pack.SCENE3D_GPU_LIGHTS}>`));
  });
  check(`WGSL ItemU (${itemU.size} B) matches the item block offsets (= SCENE3D_ITEM_BYTES ${pack.SCENE3D_ITEM_BYTES})`, () => {
    assert.deepEqual(itemU.fields, { mvp: 0, world: 64, n0: 128, n1: 144, n2: 160, base: 176, emissive: 192, pat: 208, pat2: 224, patParams: 240 });
    assert.equal(itemU.size, pack.SCENE3D_ITEM_BYTES);
    assert.equal(pack.SCENE3D_ITEM_BYTES, 256, 'one default dynamic-offset alignment slot');
  });

  // ---- a scene to pack ----
  let scene = edit.createDefaultScene3D('default');
  scene = edit.addScene3DLight(scene, { kind: 'point', color: [1, 0.5, 0.25], intensity: 2, position: [0.5, 1, 1], range: 3 }).scene;
  scene = edit.updateScene3DLight(scene, 'rim', { power: 3 });
  scene = add(scene, { id: 'striped', mesh: { kind: 'box', width: 1, height: 1, depth: 1 }, position: [2, 0.5, 0], material: { baseColor: [0.1, 0.2, 0.3], shading: 0.7, emissiveColor: [1, 0, 0], emissiveIntensity: 0.5, opacity: 0.4, pattern: { kind: 'stripe', color: [1, 1, 1], scale: 0.2 } } });
  scene = add(scene, { id: 'plaid', mesh: { kind: 'box', width: 1, height: 1, depth: 1 }, position: [-2, 0.5, 0], material: { pattern: { kind: 'plaid', color: [0, 0, 1], scale: 0.3 } } });
  const rs = resolve(scene);

  check('scene block: eye, light count, kinds, directions / positions, range, rim power', () => {
    const s = pack.packScene3DScene(rs);
    assert.equal(s.length, pack.SCENE3D_SCENE_FLOATS);
    for (let k = 0; k < 3; k++) near(s[k], rs.camera.eye[k], 1e-5);
    assert.equal(s[4], rs.lights.length);
    rs.lights.forEach((l, i) => {
      const o = 8 + 12 * i;
      assert.equal(s[o + 3], pack.SCENE3D_LIGHT_KIND_CODE[l.kind]);
      for (let k = 0; k < 3; k++) near(s[o + k], l.color[k], 1e-6);
      const v = l.kind === 'point' ? l.position : l.direction;
      if (v) for (let k = 0; k < 3; k++) near(s[o + 4 + k], v[k], 1e-6);
      if (l.kind === 'point') near(s[o + 7], 3, 1e-6);
      if (l.kind === 'rim') near(s[o + 8], 3, 1e-6);
    });
    assert.deepEqual(Object.values(pack.SCENE3D_LIGHT_KIND_CODE), [0, 1, 2, 3]);
  });
  check('scene block: lights past 8 are dropped (count capped), unused slots stay zero', () => {
    const many = { ...rs, lights: Array.from({ length: 11 }, (_, i) => ({ id: 'l' + i, kind: 'ambient', color: [0.1, 0.1, 0.1] })) };
    const s = pack.packScene3DScene(many);
    assert.equal(s[4], 8);
    const few = pack.packScene3DScene({ ...rs, lights: [rs.lights[0]] });
    for (let i = 8 + 12; i < few.length; i++) assert.equal(few[i], 0);
  });
  check('item block: mvp, world, normal-matrix columns, material', () => {
    const it = rs.items.find((x) => x.nodeId === 'striped');
    const out = new Float32Array(64);
    pack.packScene3DItem(it, out);
    for (let k = 0; k < 16; k++) { near(out[k], it.mvp[k], 1e-6 * Math.max(1, Math.abs(it.mvp[k]))); near(out[16 + k], it.world[k], 1e-6); }
    for (let c = 0; c < 3; c++) for (let r = 0; r < 3; r++) near(out[32 + c * 4 + r], it.normalMatrix[c * 4 + r], 1e-6);
    assert.equal(out[35], 0); assert.equal(out[39], 0); assert.equal(out[43], 0);
    assert.deepEqual([...out.slice(44, 48)].map((v) => +v.toFixed(5)), [0.1, 0.2, 0.3, 0.7]);
    assert.deepEqual([...out.slice(48, 52)].map((v) => +v.toFixed(5)), [0.5, 0, 0, 0.4]);
  });
  check('item block: pattern codes + the axis / width defaults shading.ts uses; colour2 falls back to colour', () => {
    const st = new Float32Array(64), pl = new Float32Array(64), none = new Float32Array(64);
    pack.packScene3DItem(rs.items.find((x) => x.nodeId === 'striped'), st);
    pack.packScene3DItem(rs.items.find((x) => x.nodeId === 'plaid'), pl);
    pack.packScene3DItem(rs.items.find((x) => x.nodeId === 'cube'), none);
    assert.equal(st[55], 2); assert.equal(st[60], 1); near(st[61], 0.5, 1e-7); near(st[59], 0.2, 1e-7);
    assert.equal(pl[55], 3); assert.equal(pl[60], 0); near(pl[61], 0.3, 1e-7);
    assert.deepEqual([...pl.slice(56, 59)], [0, 0, 1], 'plaid colour2 = colour when absent');
    assert.equal(none[55], 0);
    assert.deepEqual(pack.patternGpuParams({ kind: 'check', color: [1, 1, 1], scale: 0 }), { kind: 1, axis: 0, width: 0.3, scale: 1e-6 });
    assert.deepEqual(pack.patternGpuParams({ kind: 'stripe', color: [1, 1, 1], scale: 2, axis: 'z', width: 0.1 }), { kind: 2, axis: 2, width: 0.1, scale: 2 });
  });
  check('packScene3DItems: one block per item at the given stride (min 64 floats)', () => {
    const a = pack.packScene3DItems(rs.items, 128);
    assert.equal(a.length, rs.items.length * 128);
    const single = new Float32Array(64);
    pack.packScene3DItem(rs.items[2], single);
    assert.deepEqual([...a.slice(256, 256 + 64)], [...single]);
    assert.equal(pack.packScene3DItems(rs.items, 8).length, rs.items.length * 64);
    assert.equal(pack.packScene3DItems([], 64).length, 64);
  });

  // ---- raycast twin ----
  check('pixel -> NDC: centres map inside (-1, 1), y up', () => {
    assert.deepEqual(ray.scene3dPixelNdc(W, H, 0, 0), [-1, 1]);
    assert.deepEqual(ray.scene3dPixelNdc(W, H, W, H), [1, -1]);
    assert.deepEqual(ray.scene3dPixelNdc(W, H, W / 2, H / 2), [0, 0]);
  });
  let cubeOnly = edit.createDefaultScene3D('empty');
  cubeOnly = edit.setScene3DCamera(cubeOnly, { distance: 5, elevation: 0, azimuth: 0, target: [0, 0, 0] });
  cubeOnly = add(cubeOnly, { id: 'c', mesh: { kind: 'box', width: 1, height: 1, depth: 1 }, material: { baseColor: [1, 0, 0], shading: 0 } });
  const rc = resolve(cubeOnly);
  check('the centre ray hits the cube front face at distance 4.5 with the outward normal +Z', () => {
    const h = ray.raycastScene3D(rc, 0, 0);
    assert.ok(h.opaque);
    near(h.opaque.worldPos[2], 0.5, 1e-9);
    near(h.opaque.normal[2], 1, 1e-9);
    near(Math.hypot(...h.opaque.objectPos.slice(0, 2)), 0, 1e-9);
    assert.deepEqual(ray.shadeScene3DPixel(rc, 0, 0), [1, 0, 0, 1]);
    assert.deepEqual(ray.shadeScene3DPixel(rc, 0.95, 0.95), [0, 0, 0, 0], 'background = transparent');
  });
  check('agreement with the projection: a ray just inside a projected cube corner hits it, just outside misses', () => {
    const c = mat4.transformPoint(rc.camera.viewProjection, 0.5, 0.5, 0.5);
    const nx = c[0] / c[3], ny = c[1] / c[3];
    assert.ok(ray.raycastScene3D(rc, nx * 0.98, ny * 0.98).opaque);
    assert.equal(ray.raycastScene3D(rc, nx * 1.02, ny * 1.02).opaque, null);
  });
  check('back faces are culled: a camera inside a closed box sees nothing; a plane is invisible from below', () => {
    let inside = edit.createDefaultScene3D('empty');
    inside = edit.setScene3DCamera(inside, { distance: 0.2 });
    inside = add(inside, { mesh: { kind: 'box', width: 3, height: 3, depth: 3 } });
    assert.equal(ray.raycastScene3D(resolve(inside), 0, 0).opaque, null);
    let ground = edit.createDefaultScene3D('empty');
    ground = add(ground, { mesh: { kind: 'plane', width: 4, depth: 4 } });
    assert.ok(ray.raycastScene3D(resolve(edit.setScene3DCamera(ground, { elevation: 30 })), 0, 0).opaque, 'seen from above');
    assert.equal(ray.raycastScene3D(resolve(edit.setScene3DCamera(ground, { elevation: -30 })), 0, 0).opaque, null, 'culled from below');
  });
  check('a mirrored item (negative scale) shows its outward faces with outward normals', () => {
    let m = edit.createDefaultScene3D('empty');
    m = edit.setScene3DCamera(m, { distance: 5, elevation: 0, azimuth: 0, target: [0, 0, 0] });
    m = add(m, { mesh: { kind: 'box', width: 1, height: 1, depth: 1 }, scale: [-1, 1, 1] });
    const r = resolve(m);
    assert.equal(r.items[0].mirrored, true);
    const h = ray.raycastScene3D(r, 0, 0).opaque;
    assert.ok(h);
    near(h.worldPos[2], 0.5, 1e-9);
    near(h.normal[2], 1, 1e-9);
  });
  check('depth order: the nearer box wins whatever the node order', () => {
    let d = edit.createDefaultScene3D('empty');
    d = edit.setScene3DCamera(d, { distance: 6, elevation: 0, azimuth: 0, target: [0, 0, 0] });
    d = add(d, { id: 'far', mesh: { kind: 'box', width: 2, height: 2, depth: 0.2 }, position: [0, 0, -1] });
    d = add(d, { id: 'near', mesh: { kind: 'box', width: 0.5, height: 0.5, depth: 0.2 }, position: [0, 0, 1] });
    assert.equal(ray.raycastScene3D(resolve(d), 0, 0).opaque.item.nodeId, 'near');
    const swapped = { ...d, nodes: [d.nodes[1], d.nodes[0]] };
    assert.equal(ray.raycastScene3D(resolve(swapped), 0, 0).opaque.item.nodeId, 'near');
  });
  check('transparency: only in front of the opaque hit, blended in draw order (back to front), premultiplied', () => {
    let t = edit.createDefaultScene3D('empty');
    t = edit.setScene3DCamera(t, { distance: 6, elevation: 0, azimuth: 0, target: [0, 0, 0] });
    t = add(t, { id: 'wall', mesh: { kind: 'box', width: 3, height: 3, depth: 0.2 }, position: [0, 0, 0], material: { baseColor: [0, 0, 1], shading: 0 } });
    t = add(t, { id: 'behind', mesh: { kind: 'box', width: 1, height: 1, depth: 0.1 }, position: [0, 0, -1], material: { baseColor: [0, 1, 0], shading: 0, opacity: 0.5 } });
    t = add(t, { id: 'front1', mesh: { kind: 'box', width: 1, height: 1, depth: 0.1 }, position: [0, 0, 1], material: { baseColor: [1, 0, 0], shading: 0, opacity: 0.5 } });
    t = add(t, { id: 'front2', mesh: { kind: 'box', width: 1, height: 1, depth: 0.1 }, position: [0, 0, 2], material: { baseColor: [1, 1, 1], shading: 0, opacity: 0.25 } });
    const r = resolve(t);
    const h = ray.raycastScene3D(r, 0, 0);
    assert.equal(h.opaque.item.nodeId, 'wall');
    assert.deepEqual(h.transparent.map((x) => x.item.nodeId), ['front1', 'front2'], 'behind is hidden by the wall');
    const c = ray.shadeScene3DPixel(r, 0, 0);
    // blue, then red at 0.5, then white at 0.25.
    const exp = [0.5 * 0.75 + 0.25, 0.25, 0.5 * 0.75 + 0.25, 1];
    for (let k = 0; k < 4; k++) near(c[k], exp[k], 1e-12);
    let alone = edit.createDefaultScene3D('empty');
    alone = edit.setScene3DCamera(alone, { distance: 6, elevation: 0, azimuth: 0, target: [0, 0, 0] });
    alone = add(alone, { mesh: { kind: 'box', width: 1, height: 1, depth: 0.1 }, material: { baseColor: [1, 0.5, 0], shading: 0, opacity: 0.4 } });
    const a = ray.shadeScene3DPixel(resolve(alone), 0, 0);
    for (const [k, v] of [[0, 0.4], [1, 0.2], [2, 0], [3, 0.4]]) near(a[k], v, 1e-12);
  });
  check('shading at a hit == shading.ts with the hit point / normal (emissive clamped, lights applied)', () => {
    const r = resolve(edit.createDefaultScene3D('default'));
    let n = 0;
    for (let y = -0.8; y <= 0.8; y += 0.2) for (let x = -0.8; x <= 0.8; x += 0.2) {
      const h = ray.raycastScene3D(r, x, y).opaque;
      if (!h) continue;
      const s = shading.shadeScene3DPoint(h.item.material, h.objectPos, h.worldPos, h.normal, r.camera.eye, r.lights);
      const px = ray.shadeScene3DPixel(r, x, y);
      for (let k = 0; k < 3; k++) near(px[k], Math.min(1, Math.max(0, s.rgb[k])), 1e-12);
      n++;
    }
    assert.ok(n > 20);
  });
  check('near / far: hits outside the camera depth range are clipped like the GPU', () => {
    const r = { ...rc, camera: { ...rc.camera, far: 4.4 } };
    assert.equal(ray.raycastScene3D(r, 0, 0).opaque, null);
    const r2 = { ...rc, camera: { ...rc.camera, near: 4.6 } };
    assert.equal(ray.raycastScene3D(r2, 0, 0).opaque, null);
    assert.ok(ray.raycastScene3D(rc, 0, 0).opaque);
  });
  check('purity: the same scene and pixel give the same result (cached preparation changes nothing)', () => {
    const r = resolve(scene, 7);
    const a = [], b = [];
    for (let i = 0; i < 50; i++) a.push(ray.shadeScene3DPixel(r, (i % 10) / 5 - 0.9, Math.floor(i / 10) / 3 - 0.6));
    const r2 = resolve(scene, 7);
    for (let i = 0; i < 50; i++) b.push(ray.shadeScene3DPixel(r2, (i % 10) / 5 - 0.9, Math.floor(i / 10) / 3 - 0.6));
    assert.deepEqual(a, b);
  });

  console.log(`\nverify:scene3d-render: all ${passed} checks passed`);
} catch (err) {
  console.error('\nverify:scene3d-render FAILED:', err && err.stack ? err.stack : err);
  process.exitCode = 1;
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
