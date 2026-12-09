// Scene3D orbit camera (B94): orbit params -> view / projection with a tight near / far. Pure; reuses
// core/mat4.ts (column-major, right-handed, WebGPU clip depth 0..1). The scene is Y-UP (see types.ts), so the
// world up is +Y here, unlike core/camera3d.ts whose world is the comp's y-down pixel space.

import type { Mat4, Vec3 } from '../mat4';
import { multiply, perspective, transformPoint } from '../mat4';
import type { ResolvedScene3DCamera } from './types';

const DEG = Math.PI / 180;

export interface OrbitCameraParams {
  target: Vec3;
  distance: number;
  /** degrees */
  azimuth: number;
  elevation: number;
  roll: number;
  /** vertical field of view, degrees */
  fov: number;
}

export const SCENE3D_FOV_MIN = 1;
export const SCENE3D_FOV_MAX = 170;
export const SCENE3D_DISTANCE_MIN = 1e-3;

/** Unit vector from the target to the eye. */
export function orbitBack(azimuthDeg: number, elevationDeg: number): Vec3 {
  const az = azimuthDeg * DEG, el = elevationDeg * DEG;
  return [Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)];
}

/** The camera basis: `back` (target -> eye), `right` and `up`, rolled. Right comes straight from the azimuth
 *  (horizontal, perpendicular to the view's ground track), so looking straight down never degenerates. */
export function orbitBasis(p: OrbitCameraParams): { back: Vec3; right: Vec3; up: Vec3 } {
  const back = orbitBack(p.azimuth, p.elevation);
  const az = p.azimuth * DEG;
  const r0: Vec3 = [Math.cos(az), 0, -Math.sin(az)];
  // up0 = back x right0 (at azimuth 0, elevation 0: +Y).
  const u0: Vec3 = [back[1] * r0[2] - back[2] * r0[1], back[2] * r0[0] - back[0] * r0[2], back[0] * r0[1] - back[1] * r0[0]];
  const rl = p.roll * DEG, c = Math.cos(rl), s = Math.sin(rl);
  const right: Vec3 = [c * r0[0] + s * u0[0], c * r0[1] + s * u0[1], c * r0[2] + s * u0[2]];
  const up: Vec3 = [-s * r0[0] + c * u0[0], -s * r0[1] + c * u0[1], -s * r0[2] + c * u0[2]];
  return { back, right, up };
}

export function clampOrbit(p: OrbitCameraParams): OrbitCameraParams {
  return {
    target: p.target,
    distance: Math.max(SCENE3D_DISTANCE_MIN, Number.isFinite(p.distance) ? p.distance : 1),
    azimuth: Number.isFinite(p.azimuth) ? p.azimuth : 0,
    elevation: Number.isFinite(p.elevation) ? p.elevation : 0,
    roll: Number.isFinite(p.roll) ? p.roll : 0,
    fov: Math.min(SCENE3D_FOV_MAX, Math.max(SCENE3D_FOV_MIN, Number.isFinite(p.fov) ? p.fov : 35)),
  };
}

export function orbitEye(p: OrbitCameraParams): Vec3 {
  const b = orbitBack(p.azimuth, p.elevation);
  return [p.target[0] + b[0] * p.distance, p.target[1] + b[1] * p.distance, p.target[2] + b[2] * p.distance];
}

/** World -> camera matrix (rows right / up / back, the camera looks down its -Z). */
export function orbitView(p: OrbitCameraParams): Mat4 {
  const { back, right, up } = orbitBasis(p);
  const eye = orbitEye(p);
  const d = (a: Vec3) => a[0] * eye[0] + a[1] * eye[1] + a[2] * eye[2];
  return [
    right[0], up[0], back[0], 0,
    right[1], up[1], back[1], 0,
    right[2], up[2], back[2], 0,
    -d(right), -d(up), -d(back), 1,
  ];
}

/** Ratio cap far / near: keeps a depth24 buffer's precision usable (1e4 ~ 0.1 % of the range per step at far). */
export const SCENE3D_MAX_DEPTH_RATIO = 1e4;

/**
 * The tightest near / far that keeps every given world-space box in front of the camera inside the clip
 * depth range: the view-space depths of the boxes' 8 corners, padded by 0.1 % (+ 1e-4). Geometry behind the
 * camera is clipped (near never drops below far / SCENE3D_MAX_DEPTH_RATIO). No geometry in front: a range
 * around the orbit distance.
 */
export function tightDepthRange(view: Mat4, boxes: { min: Vec3; max: Vec3; world: Mat4 }[], distance: number): { near: number; far: number } {
  let minD = Infinity, maxD = -Infinity;
  for (const box of boxes) {
    const m = multiply(view, box.world);
    for (let k = 0; k < 8; k++) {
      const x = k & 1 ? box.max[0] : box.min[0];
      const y = k & 2 ? box.max[1] : box.min[1];
      const z = k & 4 ? box.max[2] : box.min[2];
      const depth = -transformPoint(m, x, y, z)[2];
      if (depth < minD) minD = depth;
      if (depth > maxD) maxD = depth;
    }
  }
  if (!Number.isFinite(maxD) || maxD <= 0) {
    const d = Math.max(SCENE3D_DISTANCE_MIN, distance);
    return { near: d / 100, far: d * 100 };
  }
  const far = maxD * 1.001 + 1e-4;
  const near = Math.max(minD * 0.999 - 1e-4, far / SCENE3D_MAX_DEPTH_RATIO);
  return { near, far };
}

/** Full camera payload for one frame. */
export function resolveOrbitCamera(raw: OrbitCameraParams, aspect: number, boxes: { min: Vec3; max: Vec3; world: Mat4 }[]): ResolvedScene3DCamera {
  const p = clampOrbit(raw);
  const view = orbitView(p);
  const { near, far } = tightDepthRange(view, boxes, p.distance);
  const fovY = p.fov * DEG;
  const projection = perspective(fovY, aspect, near, far);
  const { right, up } = orbitBasis(p);
  return {
    view,
    projection,
    viewProjection: multiply(projection, view),
    eye: orbitEye(p),
    target: [p.target[0], p.target[1], p.target[2]],
    right,
    up,
    fovY,
    near,
    far,
    aspect,
  };
}
