// Acceptance harness for B96, the Scene3D content kit (src/core/scene3d/kit/*, the rock / text3d meshes, the soft
// fade). Bundles the REAL pure engine with the installed esbuild (plus the real src/text/outlineText.ts, its fetch
// served from public/fonts) and asserts with node:assert:
//  - rig forward kinematics: the humanoid's joints / parts, a grounded rest + stand pose, the aim pose (both hands
//    on the rifle within 1e-6, bore along the character's front, butt in the shoulder pocket, feet flat on y = 0),
//    the recoil pose (muzzle rise), other proportions, keyed poses (scene frames, short-way angles), refusals;
//  - casings: the analytic bounces decay, never go below the ground, are continuous at every contact, settle flat
//    (axis horizontal); determinism (scrambled scrub, rebuilt, a new trigger leaves the others alone); scene-time
//    scaling (a 0.5x scene shows at comp frame 2n what the 1x scene shows at n); future triggers emit nothing;
//  - debris (rocks above the ground, camera-facing soft dust that fades out), flash (life, light pulse, the
//    8-light cap the shader holds), piece / emitter / trigger caps;
//  - extruded text from the bundled Bebas Neue + Oswald: watertight with the holes of O / A / R open, an i keeps
//    its dot, chamfer watertight and smaller, normalize round trip; the rock mesh;
//  - soft fade maths + GPU packing, transparent sorting, edit-op rules, templates, save / load + .ffx round trip
//    and the sanitizer on corrupt emitters.
//   node scripts/verify-scene3d-kit.mjs   (or: npm run verify:scene3d-kit)

import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'scene3d-kit-verify-'));
let passed = 0;
function check(name, fn) { fn(); passed++; console.log(`  ok ${name}`); }
async function checkAsync(name, fn) { await fn(); passed++; console.log(`  ok ${name}`); }
const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg ?? ''} expected ${b}, got ${a} (eps ${eps})`);

try {
  const outfile = join(tmp, 'bundle.mjs');
  await build({
    stdin: {
      contents: `
        export * as mat4 from './src/core/mat4';
        export * as meshes from './src/core/scene3d/meshes';
        export * as ev from './src/core/scene3d/evaluate';
        export * as shading from './src/core/scene3d/shading';
        export * as pack from './src/core/scene3d/gpuPack';
        export * as edit from './src/core/scene3d/edit';
        export * as san from './src/core/scene3d/sanitize';
        export * as em from './src/core/scene3d/kit/emitters';
        export * as hum from './src/core/scene3d/kit/humanoid';
        export * as rifle from './src/core/scene3d/kit/rifle';
        export * as ops from './src/core/scene3d/kit/ops';
        export * as text3d from './src/core/scene3d/kit/text3d';
        export * as tpl from './src/core/scene3d/kit/templates';
        export * as rig3d from './src/core/scene3d/kit/rig3d';
        export { outlineText } from './src/text/outlineText';
        export { resolveFrame } from './src/core/interpolation';
        export { evaluateKeyframed } from './src/core/keyframeEval';
        export { createComposition, createScene3DLayer } from './src/core/factory';
        export { serializeDocument, deserializeDocument } from './src/project-system/services/serialization';
      `,
      resolveDir: process.cwd(), loader: 'ts', sourcefile: 'entry.ts',
    },
    bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent',
  });
  if (typeof globalThis.Worker === 'undefined') {
    globalThis.Worker = class { postMessage() {} terminate() {} addEventListener() {} removeEventListener() {} set onmessage(_v) {} set onerror(_v) {} };
  }
  // outlineText fetches the bundled font by its public URL: serve it from public/.
  globalThis.fetch = async (url) => {
    const buf = readFileSync(join(process.cwd(), 'public', String(url).replace(/^\//, '')));
    return { ok: true, arrayBuffer: async () => buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) };
  };
  const M = await import(pathToFileURL(outfile).href);
  const { mat4, meshes, ev, shading, pack, edit, san, em, hum, rifle, ops, text3d, tpl, rig3d, outlineText, resolveFrame, evaluateKeyframed, createComposition, createScene3DLayer, serializeDocument, deserializeDocument } = M;
  const evalPure = (p, f) => evaluateKeyframed(p, f);
  const W = 320, H = 180, FPS = 30;
  const plain = (r) => JSON.stringify(r, (_k, v) => (ArrayBuffer.isView(v) ? Array.from(v) : v));
  const worldPt = (worlds, id, local = [0, 0, 0]) => mat4.transformPoint(worlds.get(id).world, ...local).slice(0, 3);
  const worldDir = (worlds, id, d) => { const w = worlds.get(id).world; const v = [w[0] * d[0] + w[4] * d[1] + w[8] * d[2], w[1] * d[0] + w[5] * d[1] + w[9] * d[2], w[2] * d[0] + w[6] * d[1] + w[10] * d[2]]; const l = Math.hypot(...v); return v.map((x) => x / l); };
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);
  const emptyScene = () => edit.createDefaultScene3D('empty');

  /** Lowest world y of a box mesh node's 8 corners. */
  function boxLow(scene, worlds, id) {
    const n = scene.nodes.find((x) => x.id === id);
    const { width: w, height: h, depth: d } = n.mesh;
    let low = Infinity;
    for (let k = 0; k < 8; k++) low = Math.min(low, worldPt(worlds, id, [(k & 1 ? 0.5 : -0.5) * w, (k & 2 ? 0.5 : -0.5) * h, (k & 4 ? 0.5 : -0.5) * d])[1]);
    return low;
  }

  // ---------------------------------------------------------------------------------------------
  // Humanoid rig
  // ---------------------------------------------------------------------------------------------
  function shooter(opts = {}) {
    let s = emptyScene();
    ({ scene: s } = ops.addScene3DHumanoid(s, { id: 'hero', rotationY: 90, ...opts }));
    ({ scene: s } = ops.addScene3DRifle(s, { id: 'gun', attachTo: 'hero' }));
    return s;
  }
  check('humanoid: 17 joint nodes + clothed parts under one root, valid parents, every id prefixed, a kit rig', () => {
    let s = emptyScene();
    let rigId;
    ({ scene: s, rigId } = ops.addScene3DHumanoid(s, {}));
    assert.equal(rigId, 'person-1');
    assert.ok(hum.isHumanoidRig(s, rigId));
    assert.deepEqual(hum.humanoidRigIds(s), [rigId]);
    const ids = new Set(s.nodes.map((n) => n.id));
    for (const j of hum.HUMANOID_JOINTS) assert.ok(ids.has(`${rigId}-${j}`), j);
    for (const n of s.nodes) {
      assert.ok(n.id === rigId || n.id.startsWith(`${rigId}-`), n.id);
      if (n.id !== rigId) assert.ok(ids.has(n.parentId), `${n.id} parent ${n.parentId}`);
    }
    for (const part of ['vest', 'shirt-front', 'abdomen', 'earcupL', 'earcupR', 'band', 'rip-thighL', 'rip-kneeR', 'bootL', 'soleR', 'toeL']) assert.ok(ids.has(`${rigId}-${part}`), part);
    const abd = s.nodes.find((n) => n.id === `${rigId}-abdomen`);
    assert.equal(abd.material.pattern.kind, 'plaid');
    const boot = s.nodes.find((n) => n.id === `${rigId}-bootL`), sole = s.nodes.find((n) => n.id === `${rigId}-soleL`);
    assert.notDeepEqual(boot.material.baseColor, sole.material.baseColor, 'two-tone boots');
    assert.ok(s.nodes.length > 50 && s.nodes.length < 80, `${s.nodes.length} nodes`);
    // Options drop the extras.
    const bare = ops.addScene3DHumanoid(emptyScene(), { earProtection: false, vest: false, rips: false }).scene;
    assert.ok(!bare.nodes.some((n) => /earcup|vest|rip-/.test(n.id)));
    assert.ok(bare.nodes.some((n) => n.id === 'person-1-torso'));
  });

  check('rig FK: rest and stand stand on y = 0 (both soles flat), rest pelvis = 0.52 x height, joints rigid', () => {
    for (const preset of ['rest', 'stand']) {
      let s = emptyScene();
      ({ scene: s } = ops.addScene3DHumanoid(s, { id: 'p', pose: preset, height: 1.8 }));
      const w = ev.evaluateNodeWorlds(s, 0, evalPure);
      near(boxLow(s, w, 'p-soleL'), 0, 1e-9, `${preset} left sole`);
      near(boxLow(s, w, 'p-soleR'), 0, 1e-9, `${preset} right sole`);
      if (preset === 'rest') near(s.nodes.find((n) => n.id === 'p-pelvis').transform.positionY.defaultValue, 0.52 * 1.8, 1e-9, 'rest pelvis');
      near(dist(worldPt(w, 'p-shoulderR'), worldPt(w, 'p-elbowR')), 0.17 * 1.8, 1e-9, 'upper arm length');
      near(dist(worldPt(w, 'p-kneeL'), worldPt(w, 'p-ankleL')), 0.23 * 1.8, 1e-9, 'shin length');
    }
  });

  const aimChecks = (s, label, riseDeg = 0) => {
    const w = ev.evaluateNodeWorlds(s, 0, evalPure);
    // Bore along the character's front (yaw 90 -> world +X), tilted up by the rise; rifle up stays vertical-ish.
    const bore = worldDir(w, 'gun', [1, 0, 0]);
    near(bore[0], Math.cos(riseDeg * Math.PI / 180), 1e-6, `${label} bore x`);
    near(bore[1], Math.sin(riseDeg * Math.PI / 180), 1e-6, `${label} bore y`);
    near(bore[2], 0, 1e-6, `${label} bore z`);
    const right = worldDir(w, 'gun', [0, 0, 1]);
    near(right[1], 0, 1e-6, `${label} no cant`);
    // Left hand: the palm (hand centre offset toward the palm by half its thickness + the handguard half-height)
    // sits on the support socket's axis point. Right hand: the rifle is attached to the wrist, so it holds it.
    const H = ops.humanoidHeight(s, 'hero');
    const sockets = rifle.readRifleSockets(s, 'gun');
    const handN = s.nodes.find((n) => n.id === 'hero-handL');
    const handPos = [handN.transform.positionX.defaultValue, handN.transform.positionY.defaultValue, handN.transform.positionZ.defaultValue];
    const supportInHand = [handPos[0] - (handN.mesh.width / 2 + sockets.supportRadius), handPos[1] * 0.85, handPos[2]];
    const palm = worldPt(w, 'hero-wristL', supportInHand);
    const support = worldPt(w, 'gun-support');
    assert.ok(dist(palm, support) < 1e-6, `${label} left palm on the handguard (off by ${dist(palm, support)})`);
    assert.equal(s.nodes.find((n) => n.id === 'gun').parentId, 'hero-wristR', 'rifle rides the right wrist');
    // Butt near the right shoulder (in the pocket: within a quarter of an upper arm of the joint).
    assert.ok(dist(worldPt(w, 'gun-butt'), worldPt(w, 'hero-shoulderR')) < 0.1 * H, `${label} butt at the shoulder`);
    // Feet: both soles flat on the ground.
    near(boxLow(s, w, 'hero-soleL'), 0, 1e-6, `${label} left sole`);
    near(boxLow(s, w, 'hero-soleR'), 0, 1e-6, `${label} right sole`);
    // Elbows bend the anatomical way (negative X), knees positive.
    for (const j of ['elbowL', 'elbowR']) assert.ok(s.nodes.find((n) => n.id === `hero-${j}`).transform.rotationX.defaultValue <= 1e-9, j);
    for (const j of ['kneeL', 'kneeR']) assert.ok(s.nodes.find((n) => n.id === `hero-${j}`).transform.rotationX.defaultValue >= -1e-9, j);
    // Rigid limbs.
    near(dist(worldPt(w, 'hero-elbowL'), worldPt(w, 'hero-wristL')), 0.15 * H, 1e-9, 'forearm length');
    return w;
  };

  check('aim pose: both hands reach the rifle (two-bone IK), bore along the character\'s front, butt in the shoulder pocket, soles flat', () => {
    let s = shooter();
    let report;
    ({ scene: s, report } = ops.setScene3DPose(s, 'hero', 'aim'));
    assert.deepEqual(report.reached, { right: true, left: true });
    near(report.groundError, 0, 1e-6, 'ground error');
    aimChecks(s, 'aim');
    // The head turns back onto the line: net torso + neck + head yaw ~ 0.
    const yaw = ['pelvis', 'spine', 'chest', 'neck', 'head'].reduce((a, j) => a + s.nodes.find((n) => n.id === `hero-${j}`).transform.rotationY.defaultValue, 0);
    near(yaw, 0, 1e-9, 'gaze along the bore');
  });

  check('recoil pose: the muzzle rises 7 degrees and the butt moves back along the bore; still in both hands', () => {
    let s = shooter();
    ({ scene: s } = ops.setScene3DPose(s, 'hero', 'aim'));
    const wa = ev.evaluateNodeWorlds(s, 0, evalPure);
    let report;
    ({ scene: s, report } = ops.setScene3DPose(s, 'hero', 'recoil'));
    assert.deepEqual(report.reached, { right: true, left: true });
    const wr = aimChecks(s, 'recoil', 7);
    assert.ok(worldPt(wr, 'gun-muzzle')[1] > worldPt(wa, 'gun-muzzle')[1] + 0.02, 'muzzle higher');
  });

  check('aim pose adapts to proportions (height 1.5 build 1.3, height 2.0 build 0.8, a different rifle length)', () => {
    for (const [o, len] of [[{ height: 1.5, build: 1.3 }, undefined], [{ height: 2, build: 0.8, headScale: 1.2 }, undefined], [{}, 0.85]]) {
      let s = emptyScene();
      ({ scene: s } = ops.addScene3DHumanoid(s, { id: 'hero', rotationY: 90, ...o }));
      ({ scene: s } = ops.addScene3DRifle(s, { id: 'gun', attachTo: 'hero', ...(len ? { length: len } : {}) }));
      let report;
      ({ scene: s, report } = ops.setScene3DPose(s, 'hero', 'aim'));
      assert.deepEqual(report.reached, { right: true, left: true }, JSON.stringify(o));
      aimChecks(s, JSON.stringify(o));
    }
  });

  check('keyed poses: keys at scene frames, the in-between interpolates, angles turn the short way; static on a keyed joint refuses', () => {
    let s = shooter();
    ({ scene: s } = ops.setScene3DPose(s, 'hero', 'stand', { frame: 0 }));
    ({ scene: s } = ops.setScene3DPose(s, 'hero', 'aim', { frame: 12, ease: 'linear' }));
    const ref = ops.setScene3DPose(shooter(), 'hero', 'aim').scene;
    const at12 = ev.evaluateNodeWorlds(s, 12, evalPure), static12 = ev.evaluateNodeWorlds(ref, 0, evalPure);
    for (const id of ['hero-wristL', 'gun-muzzle', 'hero-head']) assert.ok(dist(worldPt(at12, id), worldPt(static12, id)) < 1e-9, `${id} at the aim key`);
    for (const j of hum.HUMANOID_JOINTS) {
      const t = s.nodes.find((n) => n.id === `hero-${j}`).transform;
      for (const ch of ['rotationX', 'rotationY', 'rotationZ']) {
        const k = t[ch].keyframes;
        assert.equal(k.length, 2, `${j}.${ch} keys`);
        assert.ok(Math.abs(k[1].value - k[0].value) <= 180 + 1e-9, `${j}.${ch} short way (${k[0].value} -> ${k[1].value})`);
      }
    }
    const mid = ev.evaluateNodeWorlds(s, 6, evalPure);
    const a = worldPt(ev.evaluateNodeWorlds(s, 0, evalPure), 'gun-muzzle'), b = worldPt(at12, 'gun-muzzle'), m = worldPt(mid, 'gun-muzzle');
    assert.ok(m[1] > Math.min(a[1], b[1]) - 1e-9 && m[1] < Math.max(a[1], b[1]) + 1e-9, 'in-between muzzle height');
    assert.throws(() => ops.setScene3DPose(s, 'hero', 'rest'), /keyframed: pass \{ frame \}/);
    // Custom joint maps touch only what they name.
    const c = ops.setScene3DPose(ref, 'hero', { joints: { elbowR: [-90, 0, 0] } }).scene;
    assert.equal(c.nodes.find((n) => n.id === 'hero-elbowR').transform.rotationX.defaultValue, -90);
    assert.equal(c.nodes.find((n) => n.id === 'hero-elbowL').transform.rotationX.defaultValue, ref.nodes.find((n) => n.id === 'hero-elbowL').transform.rotationX.defaultValue);
    assert.throws(() => ops.setScene3DPose(ref, 'hero', { joints: { tail: [0, 0, 0] } }), /unknown joint "tail"/);
    assert.throws(() => ops.setScene3DPose(ref, 'ghost', 'aim'), /no humanoid "ghost"/);
    assert.throws(() => ops.setScene3DPose(ref, 'hero', 'dab'), /preset must be one of/);
  });

  check('rifle: sockets + meshes; a free rifle; ids collide -> refused; two emitters with no triggers; rifle in hand = the natural grip', () => {
    let s = emptyScene();
    let rifleId, emitterIds;
    ({ scene: s, rifleId, emitterIds } = ops.addScene3DRifle(s, { sight: 'iron' }));
    assert.equal(rifleId, 'rifle-1');
    assert.deepEqual(emitterIds, ['rifle-1-flash', 'rifle-1-casings']);
    assert.deepEqual(s.emitters.map((e) => [e.kind, e.nodeId, e.triggers.length]), [['flash', 'rifle-1-muzzle', 0], ['casings', 'rifle-1-port', 0]]);
    const sk = rifle.readRifleSockets(s, 'rifle-1');
    near(sk.muzzle[0] - sk.butt[0], 0.96 * (1.06 / 1.06), 1e-9, 'butt to muzzle = length');
    assert.ok(s.nodes.some((n) => n.id === 'rifle-1-sight-front'));
    assert.deepEqual(rifle.rifleIds(s), ['rifle-1']);
    assert.throws(() => ops.addScene3DRifle(s, { id: 'rifle-1' }), /already used/);
    assert.throws(() => ops.addScene3DRifle(s, { attachTo: 'nobody' }), /attachTo must be a humanoid/);
    assert.throws(() => ops.addScene3DRifle(s, { colors: { wood: '#fff' } }), /unknown rifle colour/);
    const noFx = ops.addScene3DRifle(emptyScene(), { effects: false });
    assert.equal(noFx.scene.emitters, undefined);
    assert.equal(noFx.emitterIds.length, 0);
  });

  // ---------------------------------------------------------------------------------------------
  // Casings: analytic ballistics
  // ---------------------------------------------------------------------------------------------
  check('ballistics: bounces decay (hop heights x restitution^2), never below the ground, continuous at every contact, at rest after', () => {
    const G = 9.81, e = 0.4;
    const plan = em.planBallistic({ p0: [0, 1.4, 0], v0: [0.4, 1.8, 1.6], gravity: G, restY: 0.01, restitution: e, friction: 0.35, omega: 12, flatRest: true });
    assert.ok(plan.bounces >= 3 && plan.bounces <= em.SCENE3D_MAX_BOUNCES, `${plan.bounces} bounces`);
    const segs = plan.segments;
    // Peak height of each hop after the first: v^2 / 2g with v = e x impact speed.
    for (let k = 2; k < segs.length; k++) {
      const h1 = segs[k - 1].v[1] ** 2 / (2 * G), h2 = segs[k].v[1] ** 2 / (2 * G);
      near(h2 / h1, e * e, 1e-9, `hop ${k} height ratio`);
    }
    let minY = Infinity;
    for (let i = 0; i <= 4000; i++) {
      const tau = (plan.restT + 0.5) * i / 4000;
      const st = em.sampleBallistic(plan, tau);
      minY = Math.min(minY, st.position[1]);
    }
    assert.ok(minY >= 0.01 - 1e-12, `centre never below rest height (min ${minY})`);
    for (let k = 0; k < segs.length; k++) {
      const t = segs[k].t1;
      const a = em.sampleBallistic(plan, t - 1e-9), b = em.sampleBallistic(plan, t + 1e-9);
      assert.ok(dist(a.position, b.position) < 1e-6, `continuous at contact ${k}`);
      near(a.theta, b.theta, 1e-5, `tumble continuous at contact ${k}`);
    }
    const r1 = em.sampleBallistic(plan, plan.restT + 0.01), r2 = em.sampleBallistic(plan, plan.restT + 5);
    assert.ok(r1.settled && r2.settled);
    assert.deepEqual(r1.position, r2.position);
    near(r1.position[1], 0.01, 1e-12, 'rests on the ground');
    near(Math.abs(Math.sin(r1.theta)), 0, 1e-9, 'flat at rest (theta multiple of pi)');
    // A start below the ground is lifted onto it; zero restitution = dead stop at the first contact.
    const dead = em.planBallistic({ p0: [0, -1, 0], v0: [1, 0, 0], gravity: G, restY: 0, restitution: 0, friction: 0, omega: 0, flatRest: false });
    assert.equal(dead.bounces, 1);
    near(dead.restT, 0, 1e-12, 'dead stop');
  });

  function casingScene(triggers = [0], params = {}) {
    let s = emptyScene();
    ({ scene: s } = ops.addScene3DEmitter(s, { id: 'brass', kind: 'casings', position: [0, 1.3, 0], direction: [0, 0.8, 1], triggers, seed: 7, params }));
    return s;
  }
  const expand = (s, sceneTime) => em.expandScene3DEmitters(s.emitters, { sceneTime, fps: FPS, camera: { right: [1, 0, 0], up: [0, 1, 0], back: [0, 0, 1] }, nodeWorldAt: (id, f) => ev.nodeWorldAt(s, id, f, evalPure) });

  check('casings: flat on the ground once settled (axis horizontal, centre at radius), centre always >= rest height; lifetime removes', () => {
    const s = casingScene([0], { count: 4 });
    const P = s.emitters[0].params;
    const radius = 0.11 * P.size;
    for (let f = 0; f <= 150; f++) {
      const { pieces } = expand(s, f / FPS);
      assert.equal(pieces.length, 4);
      for (const p of pieces) assert.ok(p.world[13] >= P.groundY + radius - 1e-9, `frame ${f} centre ${p.world[13]}`);
    }
    for (const p of expand(s, 20).pieces) {
      near(p.world[13], radius, 1e-9, 'resting centre');
      const axisY = p.world[5] / Math.hypot(p.world[4], p.world[5], p.world[6]);
      near(axisY, 0, 1e-9, 'casing axis horizontal at rest');
    }
    const timed = casingScene([0], { lifetime: 1 });
    assert.equal(expand(timed, 0.9).pieces.length, 1);
    assert.equal(expand(timed, 1.1).pieces.length, 0);
  });

  check('emitters: frame-pure (scrambled scrub == in order, rebuilt equal), a new trigger leaves the other trigger\'s pieces alone, future triggers emit nothing', () => {
    const s = casingScene([0, 20], { count: 3 });
    const frames = [0, 5, 13, 21, 40, 60, 3, 77, 21];
    const inOrder = [...frames].sort((a, b) => a - b).map((f) => [f, plain(expand(s, f / FPS))]);
    const shuffled = new Map(frames.map((f) => [f, plain(expand(s, f / FPS))]));
    for (const [f, v] of inOrder) assert.equal(shuffled.get(f), v, `frame ${f}`);
    assert.equal(expand(s, 10 / FPS).pieces.length, 3, 'the trigger at 20 has not fired at 10');
    const more = ops.addScene3DTriggers(s, [9]);
    const before = expand(s, 30 / FPS).pieces.filter((p) => p.id.startsWith('brass#20.'));
    const after = expand(more, 30 / FPS).pieces.filter((p) => p.id.startsWith('brass#20.'));
    assert.equal(plain(after), plain(before));
    assert.deepEqual(more.emitters[0].triggers, [0, 9, 20]);
    assert.equal(expand(casingScene([0], { count: 3 }), -0.01).pieces.length, 0);
  });

  check('scene time drives the pieces: a 0.5x scene at comp frame 2n == the 1x scene at n; reverse scene time revisits the same states', () => {
    const comp = createComposition('K', { width: W, height: H, frameRate: FPS, durationFrames: 200, backgroundColor: [0, 0, 0, 1] });
    const layer = createScene3DLayer('3D', W, H, 200, 'empty');
    layer.scene3d = casingScene([3], { count: 2 });
    comp.layers = [layer];
    const slow = JSON.parse(JSON.stringify(comp));
    slow.layers[0].scene3d.time = edit.sceneTimeFromSpeed([{ frame: 0, speed: 0.5 }], 0, 200, FPS);
    const items = (c, f) => resolveFrame(c, f).layers.find((l) => l.layerType === 'scene3d').scene3d.items.filter((it) => it.nodeId.startsWith('brass#')).map((it) => it.world);
    // Equal up to float rounding (the curve's interpolated seconds vs the identity clock differ in the last bit).
    const same = (a, b, label) => { assert.equal(a.length, b.length, label); a.forEach((m, i) => m.forEach((v, k) => near(v, b[i][k], 1e-9, label))); };
    for (const n of [3, 4, 7, 12, 25, 40]) same(items(slow, 2 * n), items(comp, n), `frame ${n}`);
    const rev = JSON.parse(JSON.stringify(comp));
    rev.layers[0].scene3d.time = { id: 's3d.scene.time', name: 'Scene Time', valueType: 'number', defaultValue: 0, keyframes: [{ frame: 0, value: 2, interpolation: 'linear', handleIn: [0, 0], handleOut: [0, 0] }, { frame: 60, value: 0, interpolation: 'linear', handleIn: [0, 0], handleOut: [0, 0] }] };
    // Reverse: comp frame 45 shows scene time 0.5 s = the forward scene at comp frame 15.
    same(items(rev, 45), items(comp, 15), 'reverse');
  });

  check('debris: rocks fly, bounce and settle above the ground; dust puffs face the camera, are soft + transparent and fade out after their life', () => {
    let s = emptyScene();
    ({ scene: s } = ops.addScene3DEmitter(s, { id: 'dirt', kind: 'debris', triggers: [0], params: { count: 20, dustCount: 8 } }));
    const P = s.emitters[0].params;
    const cam = { right: [0.8, 0, -0.6], up: [0, 1, 0], back: [0.6, 0, 0.8] };
    for (const t of [0, 0.05, 0.3, 0.9, 3]) {
      const { pieces } = em.expandScene3DEmitters(s.emitters, { sceneTime: t, fps: FPS, camera: cam, nodeWorldAt: () => null });
      const rocks = pieces.filter((p) => !p.id.includes('.d'));
      const dust = pieces.filter((p) => p.id.includes('.d'));
      assert.equal(rocks.length, 20);
      for (const r of rocks) assert.ok(r.world[13] >= P.groundY - 1e-9, `rock below ground at ${t}`);
      for (const d of dust) {
        assert.ok(shading.isScene3DTransparent(d.material) && d.material.soft.radius > 0);
        const n = [d.world[4], d.world[5], d.world[6]];
        const l = Math.hypot(...n);
        near((n[0] * cam.back[0] + n[1] * cam.back[1] + n[2] * cam.back[2]) / l, 1, 1e-9, 'puff faces the camera');
      }
      if (t >= P.dustLifetime * 1.3) assert.equal(dust.length, 0, `dust gone at ${t}`);
    }
    const settled = em.expandScene3DEmitters(s.emitters, { sceneTime: 30, fps: FPS, camera: cam, nodeWorldAt: () => null }).pieces;
    const settled2 = em.expandScene3DEmitters(s.emitters, { sceneTime: 60, fps: FPS, camera: cam, nodeWorldAt: () => null }).pieces;
    assert.equal(plain(settled), plain(settled2), 'rocks at rest stay put');
  });

  check('flash: lives `duration` scene frames from its trigger, fades + shrinks, pulses a point light; the light respects the 8-light cap', () => {
    let s = edit.createDefaultScene3D('empty');
    ({ scene: s } = ops.addScene3DEmitter(s, { id: 'fx', kind: 'flash', position: [0, 1, 0], direction: [1, 0, 0], triggers: [10], params: { duration: 3, spikes: 5 } }));
    const at = (f) => expand(s, f / FPS);
    assert.equal(at(9.9).pieces.length, 0);
    const a = at(10), b = at(11.5);
    assert.equal(a.pieces.length, 6, 'core + 5 spikes');
    assert.equal(a.lights.length, 1);
    assert.ok(b.lights[0].color[0] < a.lights[0].color[0], 'light decays');
    assert.ok(b.pieces[0].material.opacity < a.pieces[0].material.opacity, 'fades');
    assert.ok(Math.hypot(b.pieces[0].world[4], b.pieces[0].world[5], b.pieces[0].world[6]) < Math.hypot(a.pieces[0].world[4], a.pieces[0].world[5], a.pieces[0].world[6]), 'shrinks');
    assert.ok(a.pieces.every((p) => shading.isScene3DTransparent(p.material) && p.material.emissive[0] > 0));
    assert.equal(at(13).pieces.length, 0, 'gone after 3 frames');
    // The resolved scene: flash light joins after the scene lights; with 8 scene lights it is dropped.
    const r = ev.evaluateScene3D({ scene: s, frame: 10, inPoint: 0, fps: FPS, width: W, height: H, evalNumber: evalPure });
    assert.equal(r.lights.length, 4);
    assert.equal(r.lights[3].kind, 'point');
    let full = s;
    for (let i = 0; i < 5; i++) ({ scene: full } = edit.addScene3DLight(full, { kind: 'ambient', intensity: 0.01 }));
    const rf = ev.evaluateScene3D({ scene: full, frame: 10, inPoint: 0, fps: FPS, width: W, height: H, evalNumber: evalPure });
    assert.equal(rf.lights.length, 8);
    assert.ok(!rf.lights.some((l) => l.id.startsWith('fx#')), 'flash light dropped at the cap');
  });

  check('caps: 16 emitters, 64 triggers, 512 pieces per frame (deterministic cut), unknown params / kinds refused', () => {
    let s = emptyScene();
    for (let i = 0; i < em.SCENE3D_MAX_EMITTERS; i++) ({ scene: s } = ops.addScene3DEmitter(s, { kind: 'debris', triggers: Array.from({ length: 64 }, (_, k) => k * 0.25), params: { count: 64, dustCount: 32 } }));
    assert.throws(() => ops.addScene3DEmitter(s, { kind: 'flash' }), /at most 16 emitters/);
    assert.throws(() => ops.addScene3DTriggers(s, [99]), /at most 64 triggers/);
    const e1 = expand(s, 1), e2 = expand(s, 1);
    assert.equal(e1.pieces.length, em.SCENE3D_MAX_EMITTED);
    assert.equal(plain(e1), plain(e2));
    const r = ev.evaluateScene3D({ scene: s, frame: 30, inPoint: 0, fps: FPS, width: W, height: H, evalNumber: evalPure });
    assert.ok(r.items.length <= 1024);
    assert.throws(() => ops.addScene3DEmitter(emptyScene(), { kind: 'confetti' }), /kind must be casings, debris or flash/);
    assert.throws(() => ops.addScene3DEmitter(emptyScene(), { kind: 'casings', params: { bounciness: 1 } }), /unknown casings param "bounciness"/);
    assert.throws(() => ops.addScene3DEmitter(emptyScene(), { kind: 'casings', direction: [0, 0, 0] }), /must not be \[0, 0, 0\]/);
    assert.throws(() => ops.updateScene3DEmitter(casingScene(), 'brass', { kind: 'flash' }), /kind cannot change/);
    const clamped = ops.addScene3DEmitter(emptyScene(), { kind: 'casings', params: { count: 99, restitution: 3 } }).scene.emitters[0].params;
    assert.equal(clamped.count, 16);
    assert.equal(clamped.restitution, 0.95);
  });

  // ---------------------------------------------------------------------------------------------
  // Meshes: text3d + rock
  // ---------------------------------------------------------------------------------------------
  const q = (v) => Math.round(v * 1e6);
  function audit(mesh, label) {
    const P = mesh.positions, N = mesh.normals, I = mesh.indices;
    const weld = new Map();
    const wid = (v) => { const k = `${q(P[v * 3])},${q(P[v * 3 + 1])},${q(P[v * 3 + 2])}`; if (!weld.has(k)) weld.set(k, weld.size); return weld.get(k); };
    const directed = new Map();
    let volume = 0;
    for (let t = 0; t < I.length; t += 3) {
      const [a, b, c] = [I[t], I[t + 1], I[t + 2]];
      const pa = [P[a * 3], P[a * 3 + 1], P[a * 3 + 2]], pb = [P[b * 3], P[b * 3 + 1], P[b * 3 + 2]], pc = [P[c * 3], P[c * 3 + 1], P[c * 3 + 2]];
      const e1 = [pb[0] - pa[0], pb[1] - pa[1], pb[2] - pa[2]], e2 = [pc[0] - pa[0], pc[1] - pa[1], pc[2] - pa[2]];
      const cr = [e1[1] * e2[2] - e1[2] * e2[1], e1[2] * e2[0] - e1[0] * e2[2], e1[0] * e2[1] - e1[1] * e2[0]];
      const len = Math.hypot(...cr);
      assert.ok(len > 1e-14, `${label} degenerate triangle ${t / 3}`);
      for (const v of [a, b, c]) assert.ok((cr[0] * N[v * 3] + cr[1] * N[v * 3 + 1] + cr[2] * N[v * 3 + 2]) / len > 0, `${label} winding vs normal at ${t / 3}`);
      volume += (pa[0] * (pb[1] * pc[2] - pb[2] * pc[1]) - pa[1] * (pb[0] * pc[2] - pb[2] * pc[0]) + pa[2] * (pb[0] * pc[1] - pb[1] * pc[0])) / 6;
      const w = [wid(a), wid(b), wid(c)];
      for (let e = 0; e < 3; e++) { const key = `${w[e]}>${w[(e + 1) % 3]}`; directed.set(key, (directed.get(key) ?? 0) + 1); }
    }
    for (const [key, n] of directed) {
      assert.equal(n, 1, `${label} directed edge ${key} used ${n} times`);
      const [x, y] = key.split('>');
      assert.ok(directed.has(`${y}>${x}`), `${label} open edge ${key}`);
    }
    assert.ok(volume > 0, `${label} volume ${volume}`);
    assert.equal(mesh.closed, true);
    return volume;
  }
  async function textSource(text, font, weight = 400, size = 1, depth = 0.25, chamfer = 0) {
    const glyphs = await outlineText({ text, fontFamily: font, fontWeight: weight, fontSize: text3d.TEXT3D_FONT_PX, lineHeight: 1.1, letterSpacing: 0, textAlign: 'center' });
    assert.ok(glyphs && glyphs.length, `${font} outlines`);
    const { shapes, dropped } = text3d.text3dShapesFromGlyphs(glyphs, size);
    return { src: meshes.normalizeMeshSource({ kind: 'text3d', text, font, weight, size, depth, chamfer, shapes }), dropped, glyphs };
  }
  await checkAsync('3D text (Bebas Neue): "OAR" = 3 islands each with its counter open, watertight, centred, em-sized; chamfer watertight + smaller', async () => {
    const { src, dropped } = await textSource('OAR', 'Bebas Neue', 400, 1, 0.3, 0);
    assert.equal(dropped, 0);
    assert.equal(src.shapes.length, 3);
    for (const sh of src.shapes) assert.equal((sh.holes ?? []).length, 1, 'each of O, A, R keeps one counter');
    const m = meshes.buildScene3DMesh(src);
    const v0 = audit(m, 'OAR');
    near((m.bounds.min[0] + m.bounds.max[0]) / 2, 0, 0.02, 'centred x');
    near(m.bounds.max[2] - m.bounds.min[2], 0.3, 1e-9, 'depth');
    assert.ok(m.bounds.max[1] - m.bounds.min[1] > 0.5 && m.bounds.max[1] - m.bounds.min[1] < 1, 'cap height ~0.7 em');
    // A ray through the O's counter must miss the solid: the counter's centre is inside the hole ring.
    const O = src.shapes[0];
    const cx = O.holes[0].reduce((a, p) => a + p[0], 0) / O.holes[0].length, cy = O.holes[0].reduce((a, p) => a + p[1], 0) / O.holes[0].length;
    assert.ok(meshes.pointInScene3DRing([cx, cy], O.holes[0]) && meshes.pointInScene3DRing([cx, cy], O.outer));
    const ch = meshes.normalizeMeshSource({ ...src, chamfer: 0.02 });
    const mc = meshes.buildScene3DMesh(ch);
    const v1 = audit(mc, 'OAR chamfer');
    assert.ok(v1 < v0, `chamfer removes material (${v1} < ${v0})`);
    const used = meshes.text3dChamfers(ch);
    assert.ok(used.every((c) => c > 0), `chamfer applied on every glyph (${used})`);
    assert.ok(mc.triangleCount > m.triangleCount);
    // normalize round trip; chamfer clamped to 0.45 x depth.
    assert.deepEqual(meshes.normalizeMeshSource(JSON.parse(JSON.stringify(src))), src);
    assert.equal(meshes.normalizeMeshSource({ ...src, chamfer: 5 }).chamfer, 0.3 * 0.45);
    assert.throws(() => meshes.normalizeMeshSource({ kind: 'text3d', text: 'HI' }), /editor\.addScene3DText/);
  });
  await checkAsync('3D text (Oswald 700): an "i" keeps its dot as its own island, "B" has two counters, all watertight; a big chamfer shrinks on thin parts', async () => {
    const { src } = await textSource('iB', 'Oswald', 700, 2, 0.4, 0);
    const islands = src.shapes.map((s) => (s.holes ?? []).length).sort();
    assert.deepEqual(islands, [0, 0, 2], 'i stem + i dot + B (2 counters)');
    audit(meshes.buildScene3DMesh(src), 'iB');
    const big = meshes.normalizeMeshSource({ ...src, chamfer: 0.15 });
    audit(meshes.buildScene3DMesh(big), 'iB big chamfer');
    const used = meshes.text3dChamfers(big);
    assert.ok(used.some((c) => c < 0.15 - 1e-12), `thin parts get a smaller chamfer (${used})`);
  });
  check('rock mesh: a closed faceted solid, flat normals, deterministic per seed, detail multiplies the faces', () => {
    const a = meshes.buildScene3DMesh(meshes.normalizeMeshSource({ kind: 'rock', radius: 0.5, seed: 4, roughness: 0.6 }));
    audit(a, 'rock');
    assert.equal(a.triangleCount, 20);
    const b = meshes.buildScene3DMesh(meshes.normalizeMeshSource({ kind: 'rock', radius: 0.5, seed: 4, roughness: 0.6 }));
    assert.deepEqual(Array.from(a.positions), Array.from(b.positions));
    const c = meshes.buildScene3DMesh(meshes.normalizeMeshSource({ kind: 'rock', radius: 0.5, seed: 5, roughness: 0.6 }));
    assert.notDeepEqual(Array.from(a.positions), Array.from(c.positions));
    assert.equal(meshes.buildScene3DMesh(meshes.normalizeMeshSource({ kind: 'rock', detail: 2 })).triangleCount, 320);
    audit(meshes.buildScene3DMesh(meshes.normalizeMeshSource({ kind: 'rock', detail: 1, roughness: 0.6, seed: 9 })), 'rock d1');
    // Flat: every triangle's three vertices share its face normal.
    for (let t = 0; t < a.triangleCount; t++) for (let k = 0; k < 3; k++) near(a.normals[t * 9 + k], a.normals[t * 9 + 3 + k], 1e-7, 'flat');
  });

  // ---------------------------------------------------------------------------------------------
  // Shading / packing / draw list
  // ---------------------------------------------------------------------------------------------
  check('soft fade: 1 at the centre ... 0 at the radius (smoothstep), absent = 1; packed in item floats 62 / 63 (0 for every other item)', () => {
    const soft = { radius: 0.5, softness: 0.8 };
    near(shading.softFade(soft, [0, 0, 0]), 1, 1e-12);
    near(shading.softFade(soft, [0.1, 0, 0]), 1, 1e-12, 'inside the hard core');
    near(shading.softFade(soft, [0.5, 0, 0]), 0, 1e-12);
    const mid = shading.softFade(soft, [0.3, 0, 0]);
    near(mid, 0.5, 1e-12, 'half way through the feather');
    assert.equal(shading.softFade(undefined, [9, 9, 9]), 1);
    const mat = { baseColor: [1, 1, 1], pattern: null, shading: 0, emissive: [0, 0, 0], opacity: 1, soft };
    near(shading.shadeScene3DPoint(mat, [0.3, 0, 0], [0, 0, 0], [0, 1, 0], [0, 0, 5], []).alpha, 0.5, 1e-12);
    const out = new Float32Array(64);
    pack.packScene3DItem({ mvp: mat4.identity(), world: mat4.identity(), normalMatrix: mat4.identity(), material: mat }, out);
    near(out[62], 0.5, 1e-7); near(out[63], 0.8, 1e-7);
    pack.packScene3DItem({ mvp: mat4.identity(), world: mat4.identity(), normalMatrix: mat4.identity(), material: { ...mat, soft: undefined } }, out);
    assert.equal(out[62], 0); assert.equal(out[63], 0);
    assert.equal(shading.isScene3DTransparent({ ...mat, soft: undefined }), false);
    assert.equal(shading.isScene3DTransparent(mat), true);
  });

  check('draw list: emitted pieces join the items (opaque after the nodes, dust + flash in the back-to-front transparent pass); no emitters = the B95 list', () => {
    const s0 = tpl.createScene3DPreset('default');
    const r0 = ev.evaluateScene3D({ scene: s0, frame: 5, inPoint: 0, fps: FPS, width: W, height: H, evalNumber: evalPure });
    assert.deepEqual(r0.items.map((i) => i.nodeId), ['ground', 'cube']);
    const s = tpl.createScene3DPreset('impact');
    const r = ev.evaluateScene3D({ scene: s, frame: 6, inPoint: 0, fps: FPS, width: W, height: H, evalNumber: evalPure });
    const firstT = r.items.findIndex((i) => shading.isScene3DTransparent(i.material));
    assert.ok(firstT > 0);
    assert.ok(r.items.slice(0, firstT).every((i) => !shading.isScene3DTransparent(i.material)));
    assert.ok(r.items.slice(firstT).every((i) => shading.isScene3DTransparent(i.material)));
    for (let i = firstT + 1; i < r.items.length; i++) assert.ok(r.items[i - 1].depth >= r.items[i].depth, 'back to front');
    assert.ok(r.items.some((i) => i.nodeId.startsWith('impact#0.')), 'rocks');
    assert.ok(r.items.some((i) => i.nodeId.includes('.d')), 'dust');
  });

  // ---------------------------------------------------------------------------------------------
  // Templates, edit rules, persistence
  // ---------------------------------------------------------------------------------------------
  check('templates: "shooter" (humanoid aiming a rifle in hand, flash + casings with no triggers, camera on its right) and "impact"', () => {
    const s = tpl.createScene3DPreset('shooter');
    assert.ok(hum.isHumanoidRig(s, 'shooter'));
    assert.equal(s.nodes.find((n) => n.id === 'rifle').parentId, 'shooter-wristR');
    assert.deepEqual(s.emitters.map((e) => e.id), ['rifle-flash', 'rifle-casings']);
    assert.ok(s.emitters.every((e) => e.triggers.length === 0));
    assert.equal(s.camera.azimuth.defaultValue, 0);
    const w = ev.evaluateNodeWorlds(s, 0, evalPure);
    const bore = worldDir(w, 'rifle', [1, 0, 0]);
    near(bore[0], 1, 1e-6, 'aims at screen right (+X)');
    assert.deepEqual(tpl.SCENE3D_PRESETS, ['default', 'empty', 'shooter', 'impact']);
    const layer = createScene3DLayer('3D', W, H, 90, 'shooter');
    assert.ok(layer.scene3d.nodes.length > 60);
    const imp = tpl.createScene3DPreset('impact');
    assert.deepEqual(imp.emitters[0].triggers, [0]);
    assert.ok(imp.nodes.some((n) => n.mesh?.kind === 'rock'));
  });

  check('edit rules: emitters share the id namespace; removing a node detaches its emitters; removing the last emitter drops the list', () => {
    let s = shooter();
    assert.throws(() => edit.addScene3DNode(s, { id: 'gun-flash' }), /already used/);
    ({ scene: s } = edit.removeScene3DNode(s, 'gun'));
    assert.ok(s.emitters.every((e) => e.nodeId === undefined), 'emitters detached');
    s = ops.removeScene3DEmitter(s, 'gun-flash');
    s = ops.removeScene3DEmitter(s, 'gun-casings');
    assert.equal(s.emitters, undefined);
    assert.throws(() => ops.addScene3DTriggers(s, [1]), /no emitters/);
  });

  check('save / load + .ffx round trip: humanoid, posed rifle, emitters with triggers, text-free kit scene survive unchanged; same resolved frames', () => {
    const comp = createComposition('K', { width: W, height: H, frameRate: FPS, durationFrames: 120, backgroundColor: [0, 0, 0, 1] });
    const layer = createScene3DLayer('3D', W, H, 120, 'shooter');
    let s = layer.scene3d;
    s = ops.addScene3DTriggers(s, [5, 25], ['rifle-flash', 'rifle-casings']);
    ({ scene: s } = ops.setScene3DPose(s, 'shooter', 'recoil', { frame: 7 }));
    ({ scene: s } = ops.addScene3DEmitter(s, { id: 'dirt', kind: 'debris', position: [6, 0, 0], triggers: [9], params: { dustColor: '#8a7a66' } }));
    layer.scene3d = s;
    comp.layers = [layer];
    const doc = { version: 2, rootCompositionId: comp.id, scenes: [comp.id], compositions: { [comp.id]: comp } };
    const ffx = JSON.stringify({ format: 'flashfx-project', ffxVersion: 1, scene: serializeDocument(doc), assets: [], preview: null });
    const loaded = deserializeDocument(JSON.parse(ffx).scene);
    const l1 = loaded.compositions[comp.id].layers.find((l) => l.type === 'scene3d');
    assert.deepEqual(l1.scene3d, layer.scene3d);
    for (const f of [0, 6, 12, 40]) {
      const a = resolveFrame(comp, f).layers[0].scene3d, b = resolveFrame(loaded.compositions[comp.id], f).layers[0].scene3d;
      assert.equal(plain(b), plain(a), `frame ${f}`);
    }
  });

  await checkAsync('save / load: a text3d node round-trips (baked shapes kept; no font needed to resolve)', async () => {
    const { src } = await textSource('GO', 'Oswald', 400, 1, 0.2, 0.01);
    let s = emptyScene();
    ({ scene: s } = edit.addScene3DNode(s, { id: 'title', mesh: src }));
    const back = san.sanitizeScene3D(JSON.parse(JSON.stringify(s)));
    assert.deepEqual(back, s);
  });

  check('sanitizer: corrupt emitters - bad kinds dropped, ids de-duplicated, params clamped / defaulted, triggers cleaned, dangling nodes detached', () => {
    const raw = {
      nodes: [{ id: 'port', mesh: null }],
      emitters: [
        { id: 'port', kind: 'casings', nodeId: 'port', triggers: [5, 'x', 1, 5, NaN], params: { count: 1e9, speed: 'fast', color: [3, -1, 0.5], warp: 1 } },
        { kind: 'confetti' },
        { id: 'fx', kind: 'flash', nodeId: 'ghost', direction: [0, 0, 0], params: null },
        'junk',
      ],
    };
    const s = san.sanitizeScene3D(raw);
    assert.equal(s.emitters.length, 2);
    const [c, f] = s.emitters;
    assert.equal(c.id, 'casings-1', 'renamed (port is a node id)');
    assert.equal(c.nodeId, 'port');
    assert.deepEqual(c.triggers, [1, 5]);
    assert.equal(c.params.count, 16);
    assert.equal(c.params.speed, em.SCENE3D_EMITTER_DEFS.casings.speed.def);
    assert.deepEqual(c.params.color, [1, 0, 0.5]);
    assert.equal(c.params.warp, undefined);
    assert.equal(f.nodeId, undefined, 'dangling node detached');
    assert.deepEqual(f.direction, em.SCENE3D_EMITTER_DIRECTION.flash);
    assert.equal(f.params.duration, em.SCENE3D_EMITTER_DEFS.flash.duration.def);
    assert.deepEqual(san.sanitizeScene3D(JSON.parse(JSON.stringify(s))), s, 'idempotent');
  });

  check('rig3d: Euler round trip (Rz Ry Rx = composeModel), 3D two-bone IK reaches + bends toward the pole', () => {
    for (const r of [[10, 20, 30], [-80, 45, 170], [0, 89.9, 0], [123, -60, -10]]) {
      const m = rig3d.m3FromEuler(r);
      const back = rig3d.m3FromEuler(rig3d.eulerFromM3(m));
      for (let i = 0; i < 9; i++) near(back[i], m[i], 1e-9, `euler ${r}`);
      const cm = mat4.composeModel([0, 0, 0], r.map((d) => d * Math.PI / 180), [1, 1, 1], [0, 0, 0]);
      for (let rr = 0; rr < 3; rr++) for (let cc = 0; cc < 3; cc++) near(cm[cc * 4 + rr], m[rr * 3 + cc], 1e-12, 'same convention as composeModel');
    }
    const ik = rig3d.solveTwoBone3D([0, 0, 0], [0.5, -0.2, 0.1], 0.4, 0.35, [0, 0, -1]);
    assert.ok(ik.reachable);
    near(dist(ik.joint, [0, 0, 0]), 0.4, 1e-9); near(dist(ik.end, ik.joint), 0.35, 1e-9);
    assert.ok(dist(ik.end, [0.5, -0.2, 0.1]) < 1e-9);
    assert.ok(ik.joint[2] < 0, 'elbow toward the pole');
    const far = rig3d.solveTwoBone3D([0, 0, 0], [5, 0, 0], 0.4, 0.35, [0, 1, 0]);
    assert.equal(far.reachable, false);
    near(far.end[0], 0.75, 1e-6, 'straightens toward the target');
  });

  console.log(`\nverify:scene3d-kit - ${passed} checks passed`);
} catch (err) {
  console.error('\nverify:scene3d-kit FAILED:', err && err.stack ? err.stack : err);
  process.exitCode = 1;
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
