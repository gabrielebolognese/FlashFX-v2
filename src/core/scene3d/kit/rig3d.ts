// Rotation helpers for the Scene3D kit (B96): 3x3 rotations (row-major), the node Euler convention
// (R = Rz . Ry . Rx, degrees, exactly what core/mat4 composeModel builds) and a 3D two-bone IK built on the
// B25 analytic 2D solver (core/rig/rigging.ts solveTwoBone) in the plane of the chain and its pole. Pure.

import type { Vec3 } from '../../mat4';
import { solveTwoBone } from '../../rig/rigging';

/** Row-major 3x3: m[r * 3 + c]. */
export type M3 = number[];

const DEG = Math.PI / 180;

export const v3 = {
  add: (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]],
  sub: (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  mul: (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s],
  dot: (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  cross: (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  len: (a: Vec3) => Math.hypot(a[0], a[1], a[2]),
  norm(a: Vec3, fallback: Vec3 = [0, 1, 0]): Vec3 {
    const l = Math.hypot(a[0], a[1], a[2]);
    return l > 1e-12 ? [a[0] / l, a[1] / l, a[2] / l] : fallback;
  },
};

export function m3Identity(): M3 {
  return [1, 0, 0, 0, 1, 0, 0, 0, 1];
}

export function m3Mul(a: M3, b: M3): M3 {
  const o = new Array<number>(9);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) o[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
  return o;
}

export function m3T(a: M3): M3 {
  return [a[0], a[3], a[6], a[1], a[4], a[7], a[2], a[5], a[8]];
}

export function m3Apply(m: M3, v: Vec3): Vec3 {
  return [m[0] * v[0] + m[1] * v[1] + m[2] * v[2], m[3] * v[0] + m[4] * v[1] + m[5] * v[2], m[6] * v[0] + m[7] * v[1] + m[8] * v[2]];
}

/** The matrix whose COLUMNS are X, Y, Z. */
export function m3Cols(X: Vec3, Y: Vec3, Z: Vec3): M3 {
  return [X[0], Y[0], Z[0], X[1], Y[1], Z[1], X[2], Y[2], Z[2]];
}

export function m3Col(m: M3, c: number): Vec3 {
  return [m[c], m[3 + c], m[6 + c]];
}

/** Rz(z) . Ry(y) . Rx(x), degrees (the node rotation order: X first). */
export function m3FromEuler(r: Vec3): M3 {
  const [x, y, z] = [r[0] * DEG, r[1] * DEG, r[2] * DEG];
  const cx = Math.cos(x), sx = Math.sin(x), cy = Math.cos(y), sy = Math.sin(y), cz = Math.cos(z), sz = Math.sin(z);
  const Rx: M3 = [1, 0, 0, 0, cx, -sx, 0, sx, cx];
  const Ry: M3 = [cy, 0, sy, 0, 1, 0, -sy, 0, cy];
  const Rz: M3 = [cz, -sz, 0, sz, cz, 0, 0, 0, 1];
  return m3Mul(Rz, m3Mul(Ry, Rx));
}

/** Degrees [x, y, z] with Rz . Ry . Rx = m (y in -90..90; at the gimbal lock x = 0). */
export function eulerFromM3(m: M3): Vec3 {
  const sy = Math.min(1, Math.max(-1, -m[6]));
  const y = Math.asin(sy);
  let x: number, z: number;
  if (Math.abs(sy) < 0.999999) {
    x = Math.atan2(m[7], m[8]);
    z = Math.atan2(m[3], m[0]);
  } else {
    x = 0;
    z = Math.atan2(-m[1], m[4]);
  }
  const clean = (a: number) => { const d = a / DEG; return Math.abs(d) < 1e-9 ? 0 : d; };
  return [clean(x), clean(y), clean(z)];
}

/** Re-orthonormalize a near-rotation (Gram-Schmidt on its columns, X then Y). */
export function m3Orthonormal(m: M3): M3 {
  const X = v3.norm(m3Col(m, 0), [1, 0, 0]);
  let Y = m3Col(m, 1);
  Y = v3.norm(v3.sub(Y, v3.mul(X, v3.dot(X, Y))), [0, 1, 0]);
  return m3Cols(X, Y, v3.cross(X, Y));
}

/**
 * 3D two-bone IK: the joint (elbow / knee) position for a chain root -> joint -> end of lengths a, b reaching
 * `target`, bending toward `pole` (the joint sticks out on the pole's side). Solved in 2D (B25 solveTwoBone, law
 * of cosines) in the plane of root -> target and the pole. Unreachable targets straighten toward the target.
 */
export function solveTwoBone3D(root: Vec3, target: Vec3, a: number, b: number, pole: Vec3): { joint: Vec3; end: Vec3; reachable: boolean } {
  const d = v3.sub(target, root);
  const dl = v3.len(d);
  const ex = v3.norm(d, [0, -1, 0]);
  let ey = v3.sub(pole, v3.mul(ex, v3.dot(pole, ex)));
  if (v3.len(ey) < 1e-9) ey = Math.abs(ex[1]) < 0.9 ? v3.cross(ex, [0, 1, 0]) : v3.cross(ex, [1, 0, 0]);
  ey = v3.norm(ey);
  // 2D: root at the origin, target on +x, the pole side = +y. solveTwoBone's bendSign +1 bends to +y.
  const res = solveTwoBone([0, 0], [dl, 0], a, b, 1);
  const to3 = (p: [number, number]): Vec3 => v3.add(root, v3.add(v3.mul(ex, p[0]), v3.mul(ey, p[1])));
  let joint = to3(res.joint);
  // solveTwoBone's +1 side: make sure the joint ended up on the pole side.
  if (v3.dot(v3.sub(joint, root), ey) < 0) joint = to3([res.joint[0], -res.joint[1]]);
  return { joint, end: to3(res.end), reachable: res.reachable };
}
