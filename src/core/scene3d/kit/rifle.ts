// Stylized rifle (B96, Impact track): a deliberately low-detail sport / range rifle silhouette built from Scene3D
// primitives (extruded side profiles for the stock, pistol grip and magazine, boxes for the receiver and
// handguard, cylinders for the barrel, muzzle device and scope). Rifle frame: +X = toward the muzzle, +Y = up,
// +Z = the rifle's right side (the ejection port side); the root sits under the receiver above the grip. Empty
// socket nodes mark the points other kit parts use: `<id>-grip` (the right hand), `<id>-support` (the left hand on
// the handguard), `<id>-butt` (the shoulder pocket), `<id>-muzzle` (the flash) and `<id>-port` (casing ejection).
// Every size scales with `length` (overall, scene units). Pure.

import type { Vec2, Vec3 } from '../../mat4';
import { makeMaterial, makeNodeTransform } from '../edit';
import type { Scene3D, Scene3DMeshSource, Scene3DNode } from '../types';
import type { RifleSockets } from './humanoid';

export const RIFLE_SOCKETS = ['grip', 'support', 'butt', 'muzzle', 'port'] as const;
export type RifleSocket = typeof RIFLE_SOCKETS[number];

export interface RifleColors { body: Vec3; stock: Vec3; metal: Vec3 }
export const RIFLE_DEFAULT_COLORS: RifleColors = { body: [0.09, 0.09, 0.1], stock: [0.09, 0.09, 0.1], metal: [0.22, 0.23, 0.25] };

export interface RifleOptions {
  /** Overall length, scene units (default 0.96: 0.55 x a 1.75 character). */
  length: number;
  /** 'scope' (a scope on two mounts) or 'iron' (front + rear iron sights). */
  sight: 'scope' | 'iron';
  colors: RifleColors;
}

// Unit geometry (x from the butt -0.36 to the muzzle 0.70; overall 1.06 units of `length / 1.06`).
const UNIT = 1.06;
const SOCKET_POS: Record<RifleSocket, Vec3> = {
  grip: [-0.012, -0.05, 0],
  support: [0.22, 0.03, 0],
  butt: [-0.36, -0.035, 0],
  muzzle: [0.7, 0.035, 0],
  port: [0.07, 0.035, 0.024],
};
const GRIP_RADIUS = 0.02;
const HANDGUARD_HALF = 0.025;

export const rifleSocketId = (rifleId: string, s: RifleSocket) => `${rifleId}-${s}`;

/** The default sockets for a rifle of `length` (in the rifle root's frame). */
export function rifleDefaultSockets(length: number): RifleSockets {
  const k = length / UNIT;
  const sc = (v: Vec3): Vec3 => [v[0] * k, v[1] * k, v[2] * k];
  return { grip: sc(SOCKET_POS.grip), support: sc(SOCKET_POS.support), butt: sc(SOCKET_POS.butt), muzzle: sc(SOCKET_POS.muzzle), gripRadius: GRIP_RADIUS * k, supportRadius: HANDGUARD_HALF * k };
}

function staticNum(p: { defaultValue: unknown } | undefined, fallback: number): number {
  return p && typeof p.defaultValue === 'number' && Number.isFinite(p.defaultValue) ? p.defaultValue : fallback;
}

/** A kit rifle's sockets read from the scene (null when `rifleId` is not a kit rifle: its sockets are missing). */
export function readRifleSockets(scene: Scene3D, rifleId: string): RifleSockets | null {
  const byId = new Map(scene.nodes.map((n) => [n.id, n]));
  const pos = (s: RifleSocket): Vec3 | null => {
    const n = byId.get(rifleSocketId(rifleId, s));
    if (!n || n.parentId !== rifleId) return null;
    return [staticNum(n.transform.positionX, 0), staticNum(n.transform.positionY, 0), staticNum(n.transform.positionZ, 0)];
  };
  const grip = pos('grip'), support = pos('support'), butt = pos('butt'), muzzle = pos('muzzle');
  if (!grip || !support || !butt || !muzzle) return null;
  const k = Math.hypot(muzzle[0] - butt[0], muzzle[1] - butt[1]) / Math.hypot(SOCKET_POS.muzzle[0] - SOCKET_POS.butt[0], SOCKET_POS.muzzle[1] - SOCKET_POS.butt[1]);
  return { grip, support, butt, muzzle, gripRadius: GRIP_RADIUS * k, supportRadius: HANDGUARD_HALF * k };
}

/** Root ids of every kit rifle in the scene. */
export function rifleIds(scene: Scene3D): string[] {
  return scene.nodes.filter((n) => readRifleSockets(scene, n.id) !== null).map((n) => n.id);
}

/**
 * The rifle's nodes, root first: `<rifleId>` at `position` / `rotation` (degrees) under `parentId`, its meshes
 * and its five socket nodes.
 */
export function buildRifleNodes(rifleId: string, name: string, o: RifleOptions, parentId: string | null, position: Vec3, rotation: Vec3): Scene3DNode[] {
  const k = o.length / UNIT;
  const id = (p: string) => `${rifleId}-${p}`;
  const out: Scene3DNode[] = [];
  const node = (nid: string, label: string, parent: string | null, pos: Vec3, rot: Vec3 = [0, 0, 0], mesh?: Scene3DMeshSource, color?: Vec3): void => {
    const n: Scene3DNode = { id: nid, name: label, parentId: parent, visible: true, transform: makeNodeTransform(nid, pos, rot) };
    if (mesh) { n.mesh = mesh; n.material = makeMaterial(nid, color ?? o.colors.body); }
    out.push(n);
  };
  const P = (pts: Vec2[]): Vec2[] => pts.map((p) => [p[0] * k, p[1] * k]);
  const S = (v: Vec3): Vec3 => [v[0] * k, v[1] * k, v[2] * k];
  const box = (w: number, h: number, d: number): Scene3DMeshSource => ({ kind: 'box', width: w * k, height: h * k, depth: d * k });
  const cyl = (r: number, len: number, seg = 10): Scene3DMeshSource => ({ kind: 'cylinder', radiusTop: r * k, radiusBottom: r * k, height: len * k, segments: seg });
  const alongX: Vec3 = [0, 0, -90];

  node(rifleId, name, parentId, position, rotation);
  node(id('stock'), 'Stock', rifleId, [0, 0, 0], [0, 0, 0], { kind: 'extrude', points: P([[-0.36, 0.025], [-0.1, 0.03], [-0.06, 0.012], [-0.06, -0.03], [-0.12, -0.042], [-0.36, -0.105]]), depth: 0.04 * k }, o.colors.stock);
  node(id('receiver'), 'Receiver', rifleId, S([0.04, 0.03, 0]), [0, 0, 0], box(0.24, 0.06, 0.045));
  node(id('grip-mesh'), 'Pistol grip', rifleId, [0, 0, 0], [0, 0, 0], { kind: 'extrude', points: P([[-0.022, 0.002], [0.028, 0.002], [0.004, -0.112], [-0.048, -0.106]]), depth: 0.034 * k });
  node(id('magazine'), 'Magazine', rifleId, [0, 0, 0], [0, 0, 0], { kind: 'extrude', points: P([[0.05, 0.002], [0.11, 0.002], [0.128, -0.14], [0.074, -0.152]]), depth: 0.03 * k });
  node(id('handguard'), 'Handguard', rifleId, S([0.3, 0.03, 0]), [0, 0, 0], box(0.28, HANDGUARD_HALF * 2, 0.05));
  node(id('barrel'), 'Barrel', rifleId, S([0.56, 0.035, 0]), alongX, cyl(0.011, 0.24, 8), o.colors.metal);
  node(id('brake'), 'Muzzle brake', rifleId, S([0.68, 0.035, 0]), alongX, cyl(0.017, 0.04, 8), o.colors.metal);
  if (o.sight === 'scope') {
    node(id('scope'), 'Scope', rifleId, S([0.07, 0.108, 0]), alongX, cyl(0.02, 0.2), o.colors.metal);
    node(id('scope-front'), 'Scope bell (front)', rifleId, S([0.18, 0.108, 0]), alongX, { kind: 'cylinder', radiusTop: 0.028 * k, radiusBottom: 0.021 * k, height: 0.05 * k, segments: 10 }, o.colors.metal);
    node(id('scope-rear'), 'Scope bell (rear)', rifleId, S([-0.045, 0.108, 0]), alongX, { kind: 'cylinder', radiusTop: 0.021 * k, radiusBottom: 0.025 * k, height: 0.035 * k, segments: 10 }, o.colors.metal);
    node(id('mount-front'), 'Scope mount (front)', rifleId, S([0.13, 0.075, 0]), [0, 0, 0], box(0.02, 0.035, 0.03), o.colors.body);
    node(id('mount-rear'), 'Scope mount (rear)', rifleId, S([0.0, 0.075, 0]), [0, 0, 0], box(0.02, 0.035, 0.03), o.colors.body);
  } else {
    node(id('sight-rear'), 'Rear sight', rifleId, S([0.0, 0.075, 0]), [0, 0, 0], box(0.03, 0.03, 0.02), o.colors.metal);
    node(id('sight-front'), 'Front sight', rifleId, S([0.42, 0.075, 0]), [0, 0, 0], box(0.012, 0.04, 0.008), o.colors.metal);
  }
  for (const s of RIFLE_SOCKETS) node(rifleSocketId(rifleId, s), `${name} ${s} socket`, rifleId, S(SOCKET_POS[s]));
  return out;
}
