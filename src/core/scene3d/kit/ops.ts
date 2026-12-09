// Scene3D content-kit edit operations (B96): add a humanoid, add a rifle (optionally in a humanoid's right hand,
// with its muzzle-flash + casing emitters), pose a humanoid (presets solved per character, or joint angles;
// static or keyed at a scene frame), and the emitter CRUD + trigger ops. Like edit.ts every op returns a NEW
// scene, never mutates its input and throws a readable Error (nothing applied) on a bad request. Pure.

import type { Vec3 } from '../../mat4';
import type { AnimatableProperty, Keyframe } from '../../types';
import { buildKeyframesFromSpecs, canonicalEase, easeSpecError, type KeyframeEaseSpec } from '../../keyframeSpecs';
import { checkNewScene3DId, freshScene3DId, parseSceneColor, scene3dIds, SCENE3D_MAX_NODES } from '../edit';
import type { Scene3D, Scene3DEmitter, Scene3DEmitterKind, Scene3DNode } from '../types';
import {
  isEmitterKind, normalizeEmitterParams, normalizeTriggers, SCENE3D_EMITTER_DIRECTION, SCENE3D_MAX_EMITTERS,
} from './emitters';
import {
  buildHumanoidNodes, HUMANOID_DEFAULT_COLORS, HUMANOID_JOINTS, HUMANOID_POSE_PRESETS, humanoidJointId, humanoidPresetPose, isHumanoidRig,
  rifleInRightHand, type HumanoidColors, type HumanoidJoint, type HumanoidPose, type HumanoidPosePreset, type PoseSolveReport,
} from './humanoid';
import { buildRifleNodes, readRifleSockets, RIFLE_DEFAULT_COLORS, rifleDefaultSockets, rifleSocketId, type RifleColors } from './rifle';
import { m3FromEuler } from './rig3d';

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function num(v: unknown, label: string, def: number, lo: number, hi: number): number {
  if (v === undefined) return def;
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${label} must be a finite number`);
  return Math.min(hi, Math.max(lo, v));
}

function vec3(v: unknown, label: string, def: Vec3): Vec3 {
  if (v === undefined) return [...def] as Vec3;
  if (!Array.isArray(v) || v.length !== 3 || !v.every((x) => typeof x === 'number' && Number.isFinite(x))) throw new Error(`${label} must be [x, y, z]`);
  return [v[0], v[1], v[2]];
}

function addNodes(scene: Scene3D, nodes: Scene3DNode[]): Scene3D {
  const used = scene3dIds(scene);
  for (const n of nodes) if (used.has(n.id)) throw new Error(`id "${n.id}" is already used in this scene (pick another id)`);
  if (scene.nodes.length + nodes.length > SCENE3D_MAX_NODES) throw new Error(`a scene holds at most ${SCENE3D_MAX_NODES} nodes (this adds ${nodes.length}, ${scene.nodes.length} exist)`);
  return { ...scene, nodes: [...scene.nodes, ...nodes] };
}

// ---------------------------------------------------------------------------------------------
// Humanoid
// ---------------------------------------------------------------------------------------------

export interface Scene3DHumanoidSpec {
  /** Root id (default `person-<n>`); parts are `<id>-<part>`, joints `<id>-<joint>`. */
  id?: string;
  name?: string;
  /** Root position (feet on y = this) and facing yaw, degrees (0 = faces +Z, 90 = faces +X). */
  position?: [number, number, number];
  rotationY?: number;
  height?: number;
  build?: number;
  headScale?: number;
  /** Clothing / skin colours ("#hex" or [r, g, b]); missing keys keep the defaults. */
  colors?: Partial<Record<keyof HumanoidColors, string | [number, number, number]>>;
  earProtection?: boolean;
  vest?: boolean;
  rips?: boolean;
  /** A pose preset to apply after building (default 'stand'). */
  pose?: HumanoidPosePreset;
}

export function addScene3DHumanoid(scene: Scene3D, spec: Scene3DHumanoidSpec = {}): { scene: Scene3D; rigId: string } {
  const s: Scene3DHumanoidSpec = isObj(spec) ? spec : {};
  const rigId = s.id !== undefined ? checkNewScene3DId(scene, s.id) : freshScene3DId(scene, 'person');
  const colors: HumanoidColors = { ...HUMANOID_DEFAULT_COLORS };
  if (s.colors !== undefined) {
    if (!isObj(s.colors)) throw new Error('colors must be an object like { shirt: "#8a1c1c" }');
    for (const [k, v] of Object.entries(s.colors)) {
      if (!(k in colors)) throw new Error(`unknown humanoid colour "${k}" (colours: ${Object.keys(colors).join(', ')})`);
      colors[k as keyof HumanoidColors] = parseSceneColor(v, `colors.${k}`);
    }
  }
  const pose = s.pose ?? 'stand';
  if (!(HUMANOID_POSE_PRESETS as readonly string[]).includes(pose)) throw new Error(`pose must be one of ${HUMANOID_POSE_PRESETS.join(', ')}`);
  const nodes = buildHumanoidNodes(rigId, typeof s.name === 'string' && s.name.trim() ? s.name.trim() : 'Person', {
    height: num(s.height, 'height', 1.75, 0.3, 5),
    build: num(s.build, 'build', 1, 0.7, 1.4),
    headScale: num(s.headScale, 'headScale', 1, 0.8, 1.3),
    colors,
    earProtection: s.earProtection !== false,
    vest: s.vest !== false,
    rips: s.rips !== false,
  }, vec3(s.position, 'position', [0, 0, 0]), num(s.rotationY, 'rotationY', 0, -36000, 36000));
  const next = addNodes(scene, nodes);
  return { scene: setScene3DPose(next, rigId, pose).scene, rigId };
}

// ---------------------------------------------------------------------------------------------
// Rifle
// ---------------------------------------------------------------------------------------------

export interface Scene3DRifleSpec {
  /** Root id (default `rifle-<n>`). */
  id?: string;
  name?: string;
  /** Overall length (default 0.55 x the holder's height, else 0.96). */
  length?: number;
  sight?: 'scope' | 'iron';
  colors?: Partial<Record<keyof RifleColors, string | [number, number, number]>>;
  /** Put it in this humanoid's right hand (a natural pistol-grip hold); poses then carry it. */
  attachTo?: string;
  /** Free rifle placement (ignored when attached): position + rotation (degrees). */
  position?: [number, number, number];
  rotation?: [number, number, number];
  /** Also add its muzzle-flash + casing emitters (`<id>-flash`, `<id>-casings`), no triggers yet. Default true. */
  effects?: boolean;
}

export function humanoidHeight(scene: Scene3D, rigId: string): number {
  const n = scene.nodes.find((x) => x.id === humanoidJointId(rigId, 'ankleL'));
  const y = n && typeof n.transform.positionY.defaultValue === 'number' ? Math.abs(n.transform.positionY.defaultValue) : 0;
  return y > 1e-6 ? y / 0.23 : 1.75;
}

function handBox(scene: Scene3D, rigId: string): { pos: Vec3; size: Vec3 } {
  const H = humanoidHeight(scene, rigId);
  const n = scene.nodes.find((x) => x.id === `${rigId}-handR`);
  const pos: Vec3 = n ? [n.transform.positionX.defaultValue as number, n.transform.positionY.defaultValue as number, n.transform.positionZ.defaultValue as number] : [0, -0.05 * H, 0];
  const size: Vec3 = n?.mesh?.kind === 'box' ? [n.mesh.width, n.mesh.height, n.mesh.depth] : [0.026 * H, 0.09 * H, 0.046 * H];
  return { pos, size };
}

export function addScene3DRifle(scene: Scene3D, spec: Scene3DRifleSpec = {}): { scene: Scene3D; rifleId: string; emitterIds: string[] } {
  const s: Scene3DRifleSpec = isObj(spec) ? spec : {};
  const rifleId = s.id !== undefined ? checkNewScene3DId(scene, s.id) : freshScene3DId(scene, 'rifle');
  let parentId: string | null = null;
  let position = vec3(s.position, 'position', [0, 1, 0]);
  let rotation = vec3(s.rotation, 'rotation', [0, 0, 0]);
  let length = 0.96;
  if (s.attachTo !== undefined) {
    if (typeof s.attachTo !== 'string' || !isHumanoidRig(scene, s.attachTo)) throw new Error(`attachTo must be a humanoid id (editor.addScene3DHumanoid returns one), got ${JSON.stringify(s.attachTo)}`);
    length = 0.55 * humanoidHeight(scene, s.attachTo);
  }
  length = num(s.length, 'length', length, 0.05, 20);
  if (s.sight !== undefined && s.sight !== 'scope' && s.sight !== 'iron') throw new Error('sight must be "scope" or "iron"');
  const colors: RifleColors = { ...RIFLE_DEFAULT_COLORS };
  if (s.colors !== undefined) {
    if (!isObj(s.colors)) throw new Error('colors must be an object like { body: "#1a1a1a" }');
    for (const [k, v] of Object.entries(s.colors)) {
      if (!(k in colors)) throw new Error(`unknown rifle colour "${k}" (colours: ${Object.keys(colors).join(', ')})`);
      colors[k as keyof RifleColors] = parseSceneColor(v, `colors.${k}`);
    }
    if (s.colors.body !== undefined && s.colors.stock === undefined) colors.stock = colors.body;
  }
  if (s.attachTo) {
    const hb = handBox(scene, s.attachTo);
    const grip = rifleInRightHand(hb.pos, hb.size, rifleDefaultSockets(length));
    parentId = humanoidJointId(s.attachTo, 'wristR');
    position = grip.t;
    rotation = grip.euler;
  }
  const nodes = buildRifleNodes(rifleId, typeof s.name === 'string' && s.name.trim() ? s.name.trim() : 'Rifle', { length, sight: s.sight ?? 'scope', colors }, parentId, position, rotation);
  let next = addNodes(scene, nodes);
  const emitterIds: string[] = [];
  if (s.effects !== false) {
    const flash = addScene3DEmitter(next, { id: `${rifleId}-flash`, name: 'Muzzle flash', kind: 'flash', nodeId: rifleSocketId(rifleId, 'muzzle'), params: { size: 0.34 * length } });
    next = flash.scene;
    const cas = addScene3DEmitter(next, { id: `${rifleId}-casings`, name: 'Casings', kind: 'casings', nodeId: rifleSocketId(rifleId, 'port'), params: { size: 0.062 * length } });
    next = cas.scene;
    emitterIds.push(flash.emitterId, cas.emitterId);
  }
  return { scene: next, rifleId, emitterIds };
}

/** The kit rifle in a humanoid's right hand: its sockets + its transform in the wrist frame. */
export function attachedRifle(scene: Scene3D, rigId: string) {
  const wrist = humanoidJointId(rigId, 'wristR');
  for (const n of scene.nodes) {
    if (n.parentId !== wrist) continue;
    const sockets = readRifleSockets(scene, n.id);
    if (!sockets) continue;
    const t = n.transform;
    const val = (p: AnimatableProperty) => (typeof p.defaultValue === 'number' ? p.defaultValue : 0);
    return { rifleId: n.id, sockets, inHand: { R: m3FromEuler([val(t.rotationX), val(t.rotationY), val(t.rotationZ)]), t: [val(t.positionX), val(t.positionY), val(t.positionZ)] as Vec3 } };
  }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Poses
// ---------------------------------------------------------------------------------------------

export interface Scene3DPoseOptions {
  /** Key the pose at this SCENE frame (rounded) instead of setting static values. */
  frame?: number;
  /** Ease of the keys' outgoing segments (default 'ease-in-out'). */
  ease?: KeyframeEaseSpec;
}

export type Scene3DPoseInput = HumanoidPosePreset | { joints?: Partial<Record<HumanoidJoint, [number, number, number]>>; pelvisY?: number };

/** Nearest equivalent angle (mod 360) to `ref`, so a keyed rotation turns the short way. */
function unwrap(v: number, ref: number): number {
  return v + 360 * Math.round((ref - v) / 360);
}

function nearestKeyValue(p: AnimatableProperty, frame: number): number | null {
  let best: Keyframe | null = null;
  for (const k of p.keyframes) if (!best || Math.abs(k.frame - frame) < Math.abs(best.frame - frame)) best = k;
  return best && typeof best.value === 'number' ? best.value : null;
}

/**
 * Pose a humanoid: a preset (rest / stand / aim / recoil, solved for this character and its attached rifle) or
 * joint angles ({ joints: { elbowR: [x, y, z] }, pelvisY }). Without `frame` the joints' static values change (a
 * keyed joint refuses: pass a frame); with `frame` every posed channel gets a key there (other keys kept, angles
 * unwrapped to turn the short way). Presets set every joint + the pelvis height; joint maps only what they name.
 */
export function setScene3DPose(scene: Scene3D, rigId: string, pose: Scene3DPoseInput, opts: Scene3DPoseOptions = {}): { scene: Scene3D; report: PoseSolveReport | null } {
  if (typeof rigId !== 'string' || !isHumanoidRig(scene, rigId)) {
    throw new Error(`no humanoid "${rigId}" in this scene (editor.addScene3DHumanoid adds one; its root id is the rig id)`);
  }
  let target: HumanoidPose;
  let report: PoseSolveReport | null = null;
  if (typeof pose === 'string') {
    if (!(HUMANOID_POSE_PRESETS as readonly string[]).includes(pose)) throw new Error(`pose preset must be one of ${HUMANOID_POSE_PRESETS.join(', ')}`);
    const rifle = attachedRifle(scene, rigId);
    report = humanoidPresetPose(scene, rigId, pose, rifle, rifleDefaultSockets(0.55 * humanoidHeight(scene, rigId)));
    target = report.pose;
  } else if (isObj(pose)) {
    target = { joints: {} };
    if (pose.joints !== undefined) {
      if (!isObj(pose.joints)) throw new Error('pose.joints must be an object like { elbowR: [-60, 0, 0] }');
      for (const [j, v] of Object.entries(pose.joints)) {
        if (!(HUMANOID_JOINTS as readonly string[]).includes(j)) throw new Error(`unknown joint "${j}" (joints: ${HUMANOID_JOINTS.join(', ')})`);
        target.joints[j as HumanoidJoint] = vec3(v, `pose.joints.${j}`, [0, 0, 0]);
      }
    }
    if (pose.pelvisY !== undefined) target.pelvisY = num(pose.pelvisY, 'pose.pelvisY', 0, -1e4, 1e4);
  } else {
    throw new Error(`pose must be a preset (${HUMANOID_POSE_PRESETS.join(', ')}) or { joints, pelvisY }`);
  }
  const frame = opts.frame;
  if (frame !== undefined && (typeof frame !== 'number' || !Number.isFinite(frame))) throw new Error('frame must be a finite scene frame');
  const ease = canonicalEase(opts.ease ?? 'ease-in-out');
  const err = easeSpecError(ease);
  if (err) throw new Error(`ease: ${err}`);

  const set = (p: AnimatableProperty, v: number, label: string): AnimatableProperty => {
    if (frame === undefined) {
      if (p.keyframes.length > 0) throw new Error(`${label} is keyframed: pass { frame } to key the pose there (or remove its keys)`);
      return { ...p, defaultValue: v };
    }
    const ref = nearestKeyValue(p, frame) ?? (typeof p.defaultValue === 'number' ? p.defaultValue : v);
    const value = label.includes('rotation') ? unwrap(v, ref) : v;
    return { ...p, keyframes: buildKeyframesFromSpecs([{ frame: Math.round(frame), value, ease: ease as KeyframeEaseSpec }], { expected: 'number', existing: p.keyframes, merge: true }) };
  };

  const index = new Map(scene.nodes.map((n, i) => [n.id, i]));
  const nodes = scene.nodes.slice();
  for (const [j, r] of Object.entries(target.joints) as [HumanoidJoint, Vec3][]) {
    const i = index.get(humanoidJointId(rigId, j))!;
    const n = nodes[i];
    const t = { ...n.transform };
    t.rotationX = set(t.rotationX, r[0], `joint ${j} rotationX`);
    t.rotationY = set(t.rotationY, r[1], `joint ${j} rotationY`);
    t.rotationZ = set(t.rotationZ, r[2], `joint ${j} rotationZ`);
    nodes[i] = { ...n, transform: t };
  }
  if (target.pelvisY !== undefined) {
    const i = index.get(humanoidJointId(rigId, 'pelvis'))!;
    const n = nodes[i];
    nodes[i] = { ...n, transform: { ...n.transform, positionY: set(n.transform.positionY, target.pelvisY, 'pelvis positionY') } };
  }
  return { scene: { ...scene, nodes }, report };
}

// ---------------------------------------------------------------------------------------------
// Emitters
// ---------------------------------------------------------------------------------------------

export interface Scene3DEmitterSpec {
  id?: string;
  name?: string;
  kind?: Scene3DEmitterKind;
  enabled?: boolean;
  /** Emit from this node (null on update = world space). */
  nodeId?: string | null;
  position?: [number, number, number];
  direction?: [number, number, number];
  /** Scene frames (replaces the list). */
  triggers?: number[];
  seed?: number;
  /** Kind parameters (merged over the current / default ones). */
  params?: Record<string, unknown>;
}

function emitterIndex(scene: Scene3D, id: string): number {
  const list = scene.emitters ?? [];
  const i = list.findIndex((e) => e.id === id);
  if (i < 0) throw new Error(`no emitter "${id}" in this scene (emitters: ${list.map((e) => e.id).join(', ') || 'none'})`);
  return i;
}

function checkNode(scene: Scene3D, nodeId: unknown): string {
  if (typeof nodeId !== 'string' || !scene.nodes.some((n) => n.id === nodeId)) {
    throw new Error(`nodeId must be a node of this scene (got ${JSON.stringify(nodeId)})`);
  }
  return nodeId;
}

function direction(v: unknown, def: Vec3): Vec3 {
  const d = vec3(v, 'direction', def);
  if (Math.hypot(d[0], d[1], d[2]) < 1e-9) throw new Error('direction must not be [0, 0, 0]');
  return d;
}

/** Build an emitter in the canonical field order (the sanitizer uses the same shape). */
export function makeEmitter(base: { id: string; name: string; kind: Scene3DEmitterKind; enabled: boolean; nodeId?: string; position: Vec3; direction: Vec3; triggers: number[]; seed: number; params: Record<string, unknown> }): Scene3DEmitter {
  return {
    id: base.id,
    name: base.name,
    kind: base.kind,
    enabled: base.enabled,
    ...(base.nodeId ? { nodeId: base.nodeId } : {}),
    position: base.position,
    direction: base.direction,
    triggers: base.triggers,
    seed: base.seed,
    params: base.params,
  } as unknown as Scene3DEmitter;
}

const KIND_LABEL: Record<Scene3DEmitterKind, string> = { casings: 'Casings', debris: 'Debris', flash: 'Muzzle flash' };

export function addScene3DEmitter(scene: Scene3D, spec: Scene3DEmitterSpec): { scene: Scene3D; emitterId: string } {
  if (!isObj(spec)) throw new Error('spec must be an object with at least { kind }');
  if (!isEmitterKind(spec.kind)) throw new Error('emitter kind must be casings, debris or flash');
  if ((scene.emitters ?? []).length >= SCENE3D_MAX_EMITTERS) throw new Error(`a scene holds at most ${SCENE3D_MAX_EMITTERS} emitters`);
  const kind = spec.kind;
  const id = spec.id !== undefined ? checkNewScene3DId(scene, spec.id) : freshScene3DId(scene, kind);
  const em = makeEmitter({
    id,
    name: typeof spec.name === 'string' && spec.name.trim() ? spec.name.trim() : KIND_LABEL[kind],
    kind,
    enabled: spec.enabled !== false,
    nodeId: spec.nodeId === undefined || spec.nodeId === null ? undefined : checkNode(scene, spec.nodeId),
    position: vec3(spec.position, 'position', [0, 0, 0]),
    direction: direction(spec.direction, SCENE3D_EMITTER_DIRECTION[kind]),
    triggers: normalizeTriggers(spec.triggers),
    seed: spec.seed === undefined ? 1 : Math.round(num(spec.seed, 'seed', 1, -2147483648, 4294967295)) >>> 0,
    params: normalizeEmitterParams(kind, spec.params) as unknown as Record<string, unknown>,
  });
  return { scene: { ...scene, emitters: [...(scene.emitters ?? []), em] }, emitterId: id };
}

export function updateScene3DEmitter(scene: Scene3D, emitterId: string, patch: Scene3DEmitterSpec): Scene3D {
  const i = emitterIndex(scene, emitterId);
  const old = scene.emitters![i];
  if (!isObj(patch)) throw new Error('patch must be an object');
  if (patch.id !== undefined && patch.id !== emitterId) throw new Error('an emitter id cannot change (remove it and add it again)');
  if (patch.kind !== undefined && patch.kind !== old.kind) throw new Error(`an emitter's kind cannot change (emitter "${emitterId}" is ${old.kind})`);
  let name = old.name;
  if (patch.name !== undefined) {
    if (typeof patch.name !== 'string' || !patch.name.trim()) throw new Error('name must be a non-empty string');
    name = patch.name.trim();
  }
  const nodeId = patch.nodeId === null ? undefined : patch.nodeId !== undefined ? checkNode(scene, patch.nodeId) : old.nodeId;
  const em = makeEmitter({
    id: old.id,
    name,
    kind: old.kind,
    enabled: patch.enabled !== undefined ? patch.enabled !== false : old.enabled,
    nodeId,
    position: patch.position !== undefined ? vec3(patch.position, 'position', old.position) : old.position,
    direction: patch.direction !== undefined ? direction(patch.direction, old.direction) : old.direction,
    triggers: patch.triggers !== undefined ? normalizeTriggers(patch.triggers) : old.triggers,
    seed: patch.seed !== undefined ? Math.round(num(patch.seed, 'seed', 1, -2147483648, 4294967295)) >>> 0 : old.seed,
    params: normalizeEmitterParams(old.kind, patch.params, old.params as unknown as Record<string, unknown>) as unknown as Record<string, unknown>,
  });
  const emitters = scene.emitters!.slice();
  emitters[i] = em;
  return { ...scene, emitters };
}

export function removeScene3DEmitter(scene: Scene3D, emitterId: string): Scene3D {
  emitterIndex(scene, emitterId);
  const emitters = scene.emitters!.filter((e) => e.id !== emitterId);
  const next: Scene3D = { ...scene };
  if (emitters.length) next.emitters = emitters;
  else delete next.emitters;
  return next;
}

/** Add trigger frames (scene frames) to emitters (default: every emitter). Existing triggers are kept. */
export function addScene3DTriggers(scene: Scene3D, frames: number[], emitterIds?: string[]): Scene3D {
  if (!Array.isArray(frames) || frames.length === 0) throw new Error('frames must be a non-empty array of scene frames');
  const list = scene.emitters ?? [];
  if (list.length === 0) throw new Error('this scene has no emitters (editor.addScene3DEmitter, or a rifle with effects)');
  const ids = emitterIds ?? list.map((e) => e.id);
  if (!Array.isArray(ids) || ids.length === 0) throw new Error('emitterIds must be a non-empty array of emitter ids');
  for (const id of ids) emitterIndex(scene, id);
  const want = new Set(ids);
  return {
    ...scene,
    emitters: list.map((e) => (want.has(e.id) ? { ...e, triggers: normalizeTriggers([...e.triggers, ...frames]) } : e)),
  };
}
