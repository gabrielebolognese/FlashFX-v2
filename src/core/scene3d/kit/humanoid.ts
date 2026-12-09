// Low-poly humanoid generator + pose rig (B96, Impact track). One call builds a jointed character as ordinary
// Scene3D nodes: 17 empty joint nodes (pelvis / spine / chest / neck / head, shoulders / elbows / wrists, hips /
// knees / ankles) under a root, each carrying flat-shaded meshes (capsules, boxes, low spheres) dressed as a range
// shooter: plaid shirt (procedural plaid pattern), dark vest, jeans with lighter rip patches, two-tone boots and
// ear-protection cups + band. Posing = the joint nodes' rotation channels (keyframable like any node); the pose
// presets (rest / stand / aim / recoil) are solved per character: 'aim' grounds the feet, then places the rifle
// butt in the right shoulder pocket and solves both arms with two-bone IK so the right hand holds the grip and
// the left hand the handguard (using the rifle attached to the right hand, or the default rifle).
//
// Rig conventions (the character's own frame, before its root's yaw): it faces +Z, its left is +X, y up, feet on
// y = 0 at the root. Joint rotations are node rotations (degrees, X then Y then Z): rotationX tips a joint's +Y
// end forward (spine / neck / head bend forward; a hanging arm or leg swings BACK, so negative raises it
// forward; knees bend with positive X, elbows with negative X), rotationY twists about the bone (the torso and
// head turn toward the character's left with positive Y), rotationZ tips the +Y end toward the character's
// right (a hanging left arm lifts out sideways with positive Z, a right arm with negative Z). Pure.

import type { Vec3 } from '../../mat4';
import { makeMaterial, makeNodeTransform } from '../edit';
import type { Scene3D, Scene3DMeshSource, Scene3DNode, Scene3DPattern } from '../types';
import type { M3 } from './rig3d';
import { eulerFromM3, m3Apply, m3Cols, m3FromEuler, m3Mul, m3T, solveTwoBone3D, v3 } from './rig3d';

export const HUMANOID_JOINTS = [
  'pelvis', 'spine', 'chest', 'neck', 'head',
  'shoulderL', 'elbowL', 'wristL', 'shoulderR', 'elbowR', 'wristR',
  'hipL', 'kneeL', 'ankleL', 'hipR', 'kneeR', 'ankleR',
] as const;
export type HumanoidJoint = typeof HUMANOID_JOINTS[number];

export const HUMANOID_POSE_PRESETS = ['rest', 'stand', 'aim', 'recoil'] as const;
export type HumanoidPosePreset = typeof HUMANOID_POSE_PRESETS[number];

export interface HumanoidColors {
  skin: Vec3; hair: Vec3;
  shirt: Vec3; shirtLines: Vec3; shirtCross: Vec3;
  vest: Vec3; jeans: Vec3; rips: Vec3;
  boots: Vec3; soles: Vec3;
  earPro: Vec3; band: Vec3;
}

export const HUMANOID_DEFAULT_COLORS: HumanoidColors = {
  skin: [0.84, 0.64, 0.5], hair: [0.18, 0.12, 0.08],
  shirt: [0.6, 0.11, 0.1], shirtLines: [0.1, 0.07, 0.07], shirtCross: [0.04, 0.03, 0.03],
  vest: [0.13, 0.14, 0.13], jeans: [0.2, 0.3, 0.48], rips: [0.62, 0.68, 0.77],
  boots: [0.27, 0.17, 0.1], soles: [0.6, 0.47, 0.31],
  earPro: [0.17, 0.21, 0.15], band: [0.06, 0.06, 0.06],
};

export interface HumanoidOptions {
  /** Standing height, scene units (default 1.75). */
  height: number;
  /** Girth (0.7..1.4, default 1). */
  build: number;
  /** Head size factor (0.8..1.3, default 1). */
  headScale: number;
  colors: HumanoidColors;
  earProtection: boolean;
  vest: boolean;
  rips: boolean;
}

/** Joint offsets (each in its parent joint's frame, rest pose) and part sizes for a height / build. */
export function humanoidDims(height: number, build: number, headScale: number) {
  const H = height, B = build, hs = headScale;
  const bw = 0.9 + 0.1 * B;
  const hipY = 0.52 * H, kneeY = 0.285 * H, ankleY = 0.055 * H;
  return {
    H, B, hs, bw, hipY, ankleY,
    offsets: {
      pelvis: [0, hipY, 0], spine: [0, 0.1 * H, 0], chest: [0, 0.13 * H, 0], neck: [0, 0.08 * H, 0], head: [0, 0.045 * H, 0],
      shoulderL: [0.115 * H * bw, 0.055 * H, 0], elbowL: [0, -0.17 * H, 0], wristL: [0, -0.15 * H, 0],
      shoulderR: [-0.115 * H * bw, 0.055 * H, 0], elbowR: [0, -0.17 * H, 0], wristR: [0, -0.15 * H, 0],
      hipL: [0.052 * H * bw, 0, 0], kneeL: [0, -(hipY - kneeY), 0], ankleL: [0, -(kneeY - ankleY), 0],
      hipR: [-0.052 * H * bw, 0, 0], kneeR: [0, -(hipY - kneeY), 0], ankleR: [0, -(kneeY - ankleY), 0],
    } as Record<HumanoidJoint, Vec3>,
    /** The hand box (child of a wrist): centre below the wrist, thin across the palm (x). */
    hand: { pos: [0, -0.05 * H, 0] as Vec3, size: [0.026 * H, 0.09 * H, 0.046 * H] as Vec3 },
    /** The sole box (child of an ankle). */
    sole: { pos: [0, -0.045 * H, 0.035 * H] as Vec3, size: [0.08 * H * bw, 0.02 * H, 0.16 * H] as Vec3 },
  };
}

const PARENT: Record<HumanoidJoint, HumanoidJoint | null> = {
  pelvis: null, spine: 'pelvis', chest: 'spine', neck: 'chest', head: 'neck',
  shoulderL: 'chest', elbowL: 'shoulderL', wristL: 'elbowL', shoulderR: 'chest', elbowR: 'shoulderR', wristR: 'elbowR',
  hipL: 'pelvis', kneeL: 'hipL', ankleL: 'kneeL', hipR: 'pelvis', kneeR: 'hipR', ankleR: 'kneeR',
};

export const humanoidJointId = (rigId: string, joint: HumanoidJoint) => `${rigId}-${joint}`;

/** Whether `rigId` is the root of a kit humanoid in this scene (every joint node present under it). */
export function isHumanoidRig(scene: Scene3D, rigId: string): boolean {
  const ids = new Set(scene.nodes.map((n) => n.id));
  return ids.has(rigId) && HUMANOID_JOINTS.every((j) => ids.has(humanoidJointId(rigId, j)));
}

/** Root ids of every kit humanoid in the scene. */
export function humanoidRigIds(scene: Scene3D): string[] {
  const ids = new Set(scene.nodes.map((n) => n.id));
  return scene.nodes.map((n) => n.id).filter((id) => HUMANOID_JOINTS.every((j) => ids.has(humanoidJointId(id, j))));
}

// ---------------------------------------------------------------------------------------------
// Builder
// ---------------------------------------------------------------------------------------------

function mk(id: string, name: string, parentId: string | null, pos: Vec3, opts: { rot?: Vec3; scale?: number | Vec3; mesh?: Scene3DMeshSource; color?: Vec3; pattern?: Scene3DPattern } = {}): Scene3DNode {
  const n: Scene3DNode = { id, name, parentId, visible: true, transform: makeNodeTransform(id, pos, opts.rot ?? [0, 0, 0], opts.scale ?? 1) };
  if (opts.mesh) {
    n.mesh = opts.mesh;
    n.material = makeMaterial(id, opts.color ?? [0.8, 0.8, 0.8]);
    if (opts.pattern) n.material.pattern = opts.pattern;
  }
  return n;
}

const box = (w: number, h: number, d: number): Scene3DMeshSource => ({ kind: 'box', width: w, height: h, depth: d });
const capsule = (r: number, len: number): Scene3DMeshSource => ({ kind: 'capsule', radius: r, length: Math.max(0, len), segments: 8, rings: 2 });

/**
 * The humanoid's nodes (rest pose: standing straight, arms hanging), root first. Ids: `<rigId>` (root, at
 * `position`, yawed by `rotationY` degrees) and `<rigId>-<part>`; joints are `<rigId>-<joint>`.
 */
export function buildHumanoidNodes(rigId: string, name: string, o: HumanoidOptions, position: Vec3 = [0, 0, 0], rotationY = 0): Scene3DNode[] {
  const d = humanoidDims(o.height, o.build, o.headScale);
  const { H, B, hs, bw } = d;
  const C = o.colors;
  const id = (p: string) => `${rigId}-${p}`;
  const plaid: Scene3DPattern = { kind: 'plaid', color: C.shirtLines, color2: C.shirtCross, scale: 0.075 * H / 1.75, width: 0.28 };
  const out: Scene3DNode[] = [];
  const J = (j: HumanoidJoint, label: string) => out.push(mk(id(j), label, PARENT[j] ? id(PARENT[j]!) : rigId, d.offsets[j]));
  const M = (part: string, label: string, parent: string, pos: Vec3, mesh: Scene3DMeshSource, color: Vec3, extra: { rot?: Vec3; scale?: number | Vec3; pattern?: Scene3DPattern } = {}) =>
    out.push(mk(id(part), label, id(parent), pos, { ...extra, mesh, color }));

  out.push(mk(rigId, name, null, position, { rot: [0, rotationY, 0] }));
  J('pelvis', 'Pelvis');
  M('hips', 'Hips', 'pelvis', [0, 0.01 * H, 0], box(0.19 * H * bw, 0.09 * H, 0.12 * H * B), C.jeans);
  J('spine', 'Spine');
  M('abdomen', 'Abdomen', 'spine', [0, 0, 0], box(0.17 * H * bw, 0.11 * H, 0.105 * H * B), C.shirt, { pattern: plaid });
  J('chest', 'Chest');
  if (o.vest) {
    M('vest', 'Vest', 'chest', [0, -0.012 * H, 0], box(0.205 * H * bw, 0.165 * H, 0.125 * H * B), C.vest);
    M('shirt-front', 'Shirt (front)', 'chest', [0, 0.005 * H, 0.0625 * H * B], box(0.05 * H, 0.15 * H, 0.012 * H), C.shirt, { pattern: plaid });
  } else {
    M('torso', 'Torso', 'chest', [0, -0.005 * H, 0], box(0.2 * H * bw, 0.15 * H, 0.12 * H * B), C.shirt, { pattern: plaid });
  }
  J('neck', 'Neck');
  M('neck-mesh', 'Neck (skin)', 'neck', [0, 0.02 * H, 0], { kind: 'cylinder', radiusTop: 0.028 * H, radiusBottom: 0.03 * H, height: 0.065 * H, segments: 8 }, C.skin);
  J('head', 'Head');
  const headR = 0.062 * H * hs;
  M('head-mesh', 'Head (skin)', 'head', [0, 0.06 * H * hs, 0.004 * H], { kind: 'sphere', radius: headR, segments: 10, rings: 7 }, C.skin, { scale: [1, 1.15, 1.06] });
  M('hair', 'Hair', 'head', [0, 0.078 * H * hs, -0.01 * H], { kind: 'sphere', radius: headR * 1.04, segments: 10, rings: 6 }, C.hair, { scale: [1.02, 0.86, 1.04] });
  M('nose', 'Nose', 'head', [0, 0.052 * H * hs, 0.064 * H * hs], box(0.014 * H, 0.022 * H, 0.022 * H), C.skin);
  if (o.earProtection) {
    for (const s of [1, -1] as const) {
      const side = s > 0 ? 'L' : 'R';
      M(`earcup${side}`, `Ear cup ${side}`, 'head', [s * 0.068 * H * hs, 0.058 * H * hs, 0], { kind: 'cylinder', radiusTop: 0.034 * H * hs, radiusBottom: 0.034 * H * hs, height: 0.03 * H * hs, segments: 10 }, C.earPro, { rot: [0, 0, 90] });
      M(`strap${side}`, `Ear band side ${side}`, 'head', [s * 0.071 * H * hs, 0.1 * H * hs, 0], box(0.009 * H * hs, 0.07 * H * hs, 0.016 * H * hs), C.band);
    }
    M('band', 'Ear band', 'head', [0, 0.136 * H * hs, 0], box(0.15 * H * hs, 0.011 * H * hs, 0.018 * H * hs), C.band);
  }
  for (const s of [1, -1] as const) {
    const side = s > 0 ? 'L' : 'R';
    const sh = `shoulder${side}` as HumanoidJoint, el = `elbow${side}` as HumanoidJoint, wr = `wrist${side}` as HumanoidJoint;
    const ua = -d.offsets[el][1], fa = -d.offsets[wr][1];
    J(sh, `Shoulder ${side}`);
    M(`upperarm${side}`, `Upper arm ${side}`, sh, [0, -ua / 2, 0], capsule(0.03 * H * B, ua - 0.04 * H * B), C.shirt, { pattern: plaid });
    J(el, `Elbow ${side}`);
    M(`forearm${side}`, `Forearm ${side}`, el, [0, -fa / 2, 0], capsule(0.026 * H * B, fa - 0.035 * H * B), C.shirt, { pattern: plaid });
    J(wr, `Wrist ${side}`);
    M(`hand${side}`, `Hand ${side}`, wr, d.hand.pos, box(d.hand.size[0], d.hand.size[1], d.hand.size[2]), C.skin);
  }
  for (const s of [1, -1] as const) {
    const side = s > 0 ? 'L' : 'R';
    const hp = `hip${side}` as HumanoidJoint, kn = `knee${side}` as HumanoidJoint, an = `ankle${side}` as HumanoidJoint;
    const th = -d.offsets[kn][1], sn = -d.offsets[an][1];
    const rT = 0.042 * H * B, rS = 0.035 * H * B;
    J(hp, `Hip ${side}`);
    M(`thigh${side}`, `Thigh ${side}`, hp, [0, -th / 2, 0], capsule(rT, th - 0.03 * H), C.jeans);
    if (o.rips) M(`rip-thigh${side}`, `Rip (thigh) ${side}`, hp, [s * 0.006 * H, -th * 0.58, rT - 0.007 * H], box(0.034 * H, 0.024 * H, 0.016 * H), C.rips);
    J(kn, `Knee ${side}`);
    M(`shin${side}`, `Shin ${side}`, kn, [0, -sn / 2, 0], capsule(rS, sn - 0.03 * H), C.jeans);
    if (o.rips) M(`rip-knee${side}`, `Rip (knee) ${side}`, kn, [0, -0.025 * H, rS - 0.006 * H], box(0.03 * H, 0.03 * H, 0.016 * H), C.rips);
    J(an, `Ankle ${side}`);
    M(`boot${side}`, `Boot ${side}`, an, [0, -0.012 * H, 0.025 * H], box(0.074 * H * bw, 0.07 * H, 0.13 * H), C.boots);
    M(`toe${side}`, `Toe cap ${side}`, an, [0, -0.03 * H, 0.085 * H], box(0.077 * H * bw, 0.045 * H, 0.04 * H), C.soles);
    M(`sole${side}`, `Sole ${side}`, an, d.sole.pos, box(d.sole.size[0], d.sole.size[1], d.sole.size[2]), C.soles);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Poses
// ---------------------------------------------------------------------------------------------

export interface HumanoidPose {
  /** Joint rotations (degrees, node X / Y / Z). */
  joints: Partial<Record<HumanoidJoint, Vec3>>;
  /** The pelvis height in the root's frame (feet on the ground for the presets). Absent = unchanged. */
  pelvisY?: number;
}

export interface PoseSolveReport {
  pose: HumanoidPose;
  /** Hands reached their rifle targets (aim / recoil). */
  reached: { right: boolean; left: boolean };
  /** Lowest sole point after grounding (0 = on the ground). */
  groundError: number;
}

/** Static number of a channel (its default value; keyed channels read their value at scene frame 0). */
function staticNum(p: { defaultValue: unknown; keyframes: { frame: number; value: unknown }[] } | undefined, fallback: number): number {
  if (!p) return fallback;
  const v = p.keyframes.length ? p.keyframes[0].value : p.defaultValue;
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function nodePos(n: Scene3DNode | undefined, fallback: Vec3): Vec3 {
  if (!n) return fallback;
  const t = n.transform;
  return [staticNum(t.positionX, fallback[0]), staticNum(t.positionY, fallback[1]), staticNum(t.positionZ, fallback[2])];
}

function nodeRot(n: Scene3DNode | undefined): Vec3 {
  if (!n) return [0, 0, 0];
  const t = n.transform;
  return [staticNum(t.rotationX, 0), staticNum(t.rotationY, 0), staticNum(t.rotationZ, 0)];
}

/** A rifle socket set read from the scene (kit/rifle.ts ids), in the rifle root's frame. */
export interface RifleSockets { grip: Vec3; support: Vec3; butt: Vec3; muzzle: Vec3; gripRadius: number; supportRadius: number }

/** What the pose solver knows about a rig: its joint offsets and part sizes, read from the scene. */
interface RigInfo {
  off: Record<HumanoidJoint, Vec3>;
  H: number;
  hand: { pos: Vec3; size: Vec3 };
  sole: { pos: Vec3; size: Vec3 };
  pelvisXZ: [number, number];
}

function boxSize(n: Scene3DNode | undefined, fallback: Vec3): Vec3 {
  return n?.mesh?.kind === 'box' ? [n.mesh.width, n.mesh.height, n.mesh.depth] : fallback;
}

function rigInfo(scene: Scene3D, rigId: string): RigInfo {
  const byId = new Map(scene.nodes.map((n) => [n.id, n]));
  const pelvis = byId.get(humanoidJointId(rigId, 'pelvis'));
  // Height from the shin (0.23 H): a pose moves the pelvis, never a joint offset.
  const shin = v3.len(nodePos(byId.get(humanoidJointId(rigId, 'ankleL')), [0, -0.4025, 0]));
  const H = shin > 1e-6 ? shin / 0.23 : 1.75;
  const d = humanoidDims(H, 1, 1);
  const hipY = d.hipY;
  const off = {} as Record<HumanoidJoint, Vec3>;
  for (const j of HUMANOID_JOINTS) off[j] = nodePos(byId.get(humanoidJointId(rigId, j)), d.offsets[j]);
  const handN = byId.get(`${rigId}-handR`), soleL = byId.get(`${rigId}-soleL`);
  const pp = nodePos(pelvis, [0, hipY, 0]);
  return {
    off, H,
    hand: { pos: nodePos(handN, d.hand.pos), size: boxSize(handN, d.hand.size) },
    sole: { pos: nodePos(soleL, d.sole.pos), size: boxSize(soleL, d.sole.size) },
    pelvisXZ: [pp[0], pp[2]],
  };
}

/** Joint frames (rotation + position in the ROOT's frame) for a pose: forward kinematics over the joint tree. */
function jointFrames(info: RigInfo, rot: Record<HumanoidJoint, Vec3>, pelvisY: number): Record<HumanoidJoint, { R: M3; p: Vec3 }> {
  const out = {} as Record<HumanoidJoint, { R: M3; p: Vec3 }>;
  for (const j of HUMANOID_JOINTS) {
    const par = PARENT[j];
    const local = m3FromEuler(rot[j]);
    if (!par) out[j] = { R: local, p: [info.pelvisXZ[0], pelvisY, info.pelvisXZ[1]] };
    else {
      const P = out[par];
      out[j] = { R: m3Mul(P.R, local), p: v3.add(P.p, m3Apply(P.R, info.off[j])) };
    }
  }
  return out;
}

/** Lowest sole corner (root frame y) for a pose. */
function lowestSole(info: RigInfo, frames: Record<HumanoidJoint, { R: M3; p: Vec3 }>, side: 'L' | 'R'): number {
  const f = frames[side === 'L' ? 'ankleL' : 'ankleR'];
  let min = Infinity;
  for (let k = 0; k < 8; k++) {
    const c: Vec3 = [
      info.sole.pos[0] + (k & 1 ? 0.5 : -0.5) * info.sole.size[0],
      info.sole.pos[1] + (k & 2 ? 0.5 : -0.5) * info.sole.size[1],
      info.sole.pos[2] + (k & 4 ? 0.5 : -0.5) * info.sole.size[2],
    ];
    min = Math.min(min, v3.add(f.p, m3Apply(f.R, c))[1]);
  }
  return min;
}

const ZERO: Vec3 = [0, 0, 0];

function fullRot(joints: Partial<Record<HumanoidJoint, Vec3>>): Record<HumanoidJoint, Vec3> {
  const r = {} as Record<HumanoidJoint, Vec3>;
  for (const j of HUMANOID_JOINTS) r[j] = joints[j] ? [...joints[j]!] as Vec3 : [...ZERO] as Vec3;
  return r;
}

/** Lower the pelvis so the lowest sole touches y = 0; when one foot would hover, bend the OTHER (lower) leg's knee
 *  a little more (its ankle keeping the sole's pitch) until both soles are down (bisection, up to 60 degrees). */
function groundPose(info: RigInfo, rot: Record<HumanoidJoint, Vec3>): { pelvisY: number; err: number } {
  const lowFor = (r: Record<HumanoidJoint, Vec3>) => {
    const f = jointFrames(info, r, 0);
    return { L: lowestSole(info, f, 'L'), R: lowestSole(info, f, 'R') };
  };
  let s = lowFor(rot);
  if (Math.abs(s.L - s.R) > 1e-7) {
    const side = s.L < s.R ? 'L' : 'R';
    const knee = `knee${side}` as HumanoidJoint, ankle = `ankle${side}` as HumanoidJoint;
    const k0 = rot[knee], a0 = rot[ankle];
    const at = (extra: number) => ({ ...rot, [knee]: [k0[0] + extra, k0[1], k0[2]] as Vec3, [ankle]: [a0[0] - extra, a0[1], a0[2]] as Vec3 });
    let lo = 0, hi = 60; // extra knee bend, degrees
    for (let it = 0; it < 48; it++) {
      const mid = (lo + hi) / 2;
      const t = lowFor(at(mid));
      const lower = side === 'L' ? t.R - t.L : t.L - t.R; // > 0: this foot is still the lower one
      if (lower > 0) lo = mid; else hi = mid;
    }
    const r = at((lo + hi) / 2);
    rot[knee] = r[knee];
    rot[ankle] = r[ankle];
    s = lowFor(rot);
  }
  const low = Math.min(s.L, s.R);
  return { pelvisY: -low, err: Math.abs(s.L - s.R) };
}

/** Torso / head / leg angles of the aiming stance (the arms are solved). Bladed: hips turned 45 degrees and the
 *  chest 55 degrees toward the character's right (the left shoulder forward, toward the target), head turned
 *  back onto the line of the bore and tilted onto the stock. */
const AIM_BASE: Partial<Record<HumanoidJoint, Vec3>> = {
  pelvis: [0, -45, 0], spine: [4, -5, 0], chest: [3, -5, 0], neck: [4, 26, 0], head: [10, 29, 11],
  hipL: [-14, 0, 5], kneeL: [12, 0, 0], ankleL: [2, 0, -5],
  hipR: [10, 0, -6], kneeR: [9, 0, 0], ankleR: [-19, 0, 6],
};

/** Default rifle sockets for a character height (kit/rifle.ts geometry at its default length 0.55 H). */
export type RifleSocketReader = (scene: Scene3D, rifleId: string) => RifleSockets | null;

/**
 * The rifle in the RIGHT hand's frame for a natural pistol-grip hold: the palm (the hand's +X at rest) faces the
 * rifle's left, the fingers point forward along the rifle tilted 20 degrees down, the grip axis sits in the closed
 * fist. Returns the rifle root's rotation + position in the wrist frame (what attaching sets on the rifle node).
 */
export function rifleInRightHand(handPos: Vec3, handSize: Vec3, sockets: RifleSockets): { R: M3; t: Vec3; euler: Vec3 } {
  const tilt = 20 * Math.PI / 180;
  // Hand axes in RIFLE space.
  const Xh: Vec3 = [0, 0, -1];
  const fingers: Vec3 = [Math.cos(tilt), -Math.sin(tilt), 0];
  const Yh: Vec3 = [-fingers[0], -fingers[1], -fingers[2]];
  const Zh = v3.cross(Xh, Yh);
  const Rhr = m3Cols(Xh, Yh, Zh); // hand -> rifle
  const gripInHand: Vec3 = [handPos[0] + 0.6 * (handSize[0] / 2 + sockets.gripRadius), handPos[1], handPos[2]];
  const wristInRifle = v3.sub(sockets.grip, m3Apply(Rhr, gripInHand));
  const R = m3T(Rhr); // rifle -> hand
  const t = v3.mul(m3Apply(R, wristInRifle), -1);
  return { R, t, euler: eulerFromM3(R) };
}

export interface AimOptions {
  /** Muzzle rise, degrees (recoil kick). */
  rise?: number;
  /** Butt pushed back along the bore, scene units (recoil). */
  pushBack?: number;
  /** Extra torso lean back, degrees (recoil). */
  lean?: number;
}

/**
 * Solve the aiming pose for a rig: grounded stance, rifle butt in the right shoulder pocket aimed along the
 * character's +Z (rise tilts it up), both arms by two-bone IK onto the rifle. `rifle` = the attached rifle's
 * sockets + its transform in the right wrist frame (null = the default rifle held naturally).
 */
export function solveAimPose(scene: Scene3D, rigId: string, rifle: { sockets: RifleSockets; inHand: { R: M3; t: Vec3 } } | null, defaults: RifleSockets, opts: AimOptions = {}): PoseSolveReport {
  const info = rigInfo(scene, rigId);
  const H = info.H;
  const rot = fullRot(AIM_BASE);
  if (opts.lean) { rot.spine = [rot.spine[0] - opts.lean * 0.5, rot.spine[1], rot.spine[2]]; rot.chest = [rot.chest[0] - opts.lean * 0.5, rot.chest[1], rot.chest[2]]; }
  const g = groundPose(info, rot);
  const frames = jointFrames(info, rot, g.pelvisY);
  const sockets = rifle?.sockets ?? defaults;
  const inHand = rifle?.inHand ?? rifleInRightHand(info.hand.pos, info.hand.size, sockets);

  // The rifle frame: bore along +Z (tilted up by rise), its up = world up, its right side = the character's right.
  const rise = ((opts.rise ?? 0) * Math.PI) / 180;
  const Xr: Vec3 = [0, Math.sin(rise), Math.cos(rise)];
  const Yr = v3.norm(v3.sub([0, 1, 0], v3.mul(Xr, Xr[1])));
  const Zr = v3.cross(Xr, Yr);
  const Rr = m3Cols(Xr, Yr, Zr);
  const chest = frames.chest;
  const pocket = v3.sub(v3.add(frames.shoulderR.p, m3Apply(chest.R, [0.042 * H, -0.014 * H, 0.05 * H])), v3.mul(Xr, opts.pushBack ?? 0));
  const Or = v3.sub(pocket, m3Apply(Rr, sockets.butt));

  const out: Partial<Record<HumanoidJoint, Vec3>> = {};
  for (const j of HUMANOID_JOINTS) out[j] = rot[j];

  const solveArm = (side: 'L' | 'R', handR: M3, wristTarget: Vec3, pole: Vec3): boolean => {
    const sh = `shoulder${side}` as HumanoidJoint, el = `elbow${side}` as HumanoidJoint, wr = `wrist${side}` as HumanoidJoint;
    const S = frames[sh].p;
    const a = v3.len(info.off[el]), b = v3.len(info.off[wr]);
    const ik = solveTwoBone3D(S, wristTarget, a, b, pole);
    const u = v3.norm(v3.sub(ik.joint, S), [0, -1, 0]);
    const f = v3.norm(v3.sub(ik.end, ik.joint), u);
    let Zl = v3.sub(f, v3.mul(u, v3.dot(f, u)));
    if (v3.len(Zl) < 1e-9) Zl = v3.mul(v3.sub(pole, v3.mul(u, v3.dot(pole, u))), -1);
    Zl = v3.norm(Zl, [0, 0, 1]);
    const Yl: Vec3 = [-u[0], -u[1], -u[2]];
    const Xl = v3.cross(Yl, Zl);
    const Rsw = m3Cols(Xl, Yl, Zl);
    out[sh] = eulerFromM3(m3Mul(m3T(chest.R), Rsw));
    const theta = -Math.acos(Math.min(1, Math.max(-1, v3.dot(u, f))));
    out[el] = [theta * 180 / Math.PI, 0, 0];
    const Re = m3Mul(Rsw, m3FromEuler(out[el]!));
    out[wr] = eulerFromM3(m3Mul(m3T(Re), handR));
    return ik.reachable;
  };

  // Right hand: wherever holds the rifle at its in-hand transform.
  const RhR = m3Mul(Rr, m3T(inHand.R));
  const wristR = v3.sub(Or, m3Apply(RhR, inHand.t));
  const right = solveArm('R', RhR, wristR, [-1, -0.7, -0.25]);
  // Left hand: palm up under the handguard, fingers wrapping toward the rifle's right side, thumb along the bore.
  const RhL = m3Cols(v3.mul(Yr, -1), v3.mul(Zr, -1), Xr);
  const support = v3.add(Or, m3Apply(Rr, sockets.support));
  const supportInHand: Vec3 = [info.hand.pos[0] - (info.hand.size[0] / 2 + sockets.supportRadius), info.hand.pos[1] * 0.85, info.hand.pos[2]];
  const wristL = v3.sub(support, m3Apply(RhL, supportInHand));
  const left = solveArm('L', RhL, wristL, [0.35, -1, -0.35]);

  return { pose: { joints: out, pelvisY: g.pelvisY }, reached: { right, left }, groundError: g.err };
}

/** A preset pose (rest / stand / aim / recoil) solved for this rig. */
export function humanoidPresetPose(scene: Scene3D, rigId: string, preset: HumanoidPosePreset, rifle: { sockets: RifleSockets; inHand: { R: M3; t: Vec3 } } | null, defaults: RifleSockets): PoseSolveReport {
  if (preset === 'aim') return solveAimPose(scene, rigId, rifle, defaults);
  if (preset === 'recoil') return solveAimPose(scene, rigId, rifle, defaults, { rise: 7, pushBack: 0.012 * rigInfo(scene, rigId).H, lean: 3 });
  const info = rigInfo(scene, rigId);
  const joints: Partial<Record<HumanoidJoint, Vec3>> = preset === 'stand'
    ? { shoulderL: [2, 0, 7], shoulderR: [2, 0, -7], elbowL: [-10, 0, 0], elbowR: [-10, 0, 0], wristL: [0, 0, 0], wristR: [0, 0, 0], head: [2, 0, 0] }
    : {};
  const rot = fullRot(joints);
  const g = groundPose(info, rot);
  const pose: Partial<Record<HumanoidJoint, Vec3>> = {};
  for (const j of HUMANOID_JOINTS) pose[j] = rot[j];
  return { pose: { joints: pose, pelvisY: g.pelvisY }, reached: { right: true, left: true }, groundError: g.err };
}

/** Joint frames of a rig at its current static pose (root frame), for harnesses and the Inspector. */
export function humanoidJointFrames(scene: Scene3D, rigId: string, pose?: HumanoidPose): Record<HumanoidJoint, { R: M3; p: Vec3 }> {
  const info = rigInfo(scene, rigId);
  const byId = new Map(scene.nodes.map((n) => [n.id, n]));
  const rot = {} as Record<HumanoidJoint, Vec3>;
  for (const j of HUMANOID_JOINTS) rot[j] = pose?.joints[j] ?? nodeRot(byId.get(humanoidJointId(rigId, j)));
  const pelvisY = pose?.pelvisY ?? nodePos(byId.get(humanoidJointId(rigId, 'pelvis')), [0, info.off.pelvis[1], 0])[1];
  return jointFrames(info, rot, pelvisY);
}
