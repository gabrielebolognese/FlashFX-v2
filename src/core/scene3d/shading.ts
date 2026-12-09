// Scene3D reference shading (B94): what a surface point looks like under the scene's lights. This is the
// CPU definition of the material + light model the schema promises; B95's WGSL implements the same maths and
// its gpu:scene3d harness compares against these functions. Pure.
//
//   albedo  = pattern over baseColor at the OBJECT-space point (patterns stick to the mesh)
//   lit     = sum(ambient) + sum(directional: max(0, n.l)) + sum(rim: (1 - max(0, n.v))^power x clamp(n.l + 0.5))
//           + sum(point: max(0, n.l) x clamp(1 - (d / range)^2)^2)      (each term x the light's colour x intensity)
//   colour  = albedo x mix(1, lit, shading) + emissive                    alpha = opacity x soft fade
//   soft fade (B96 dust puffs) = smooth(clamp((radius - |objectPos|) / (radius x softness))), 1 without `soft`
// Straight (non-premultiplied) output, not clamped (the renderer clamps / premultiplies).

import type { Vec3 } from '../mat4';
import type { ResolvedScene3DLight, ResolvedScene3DMaterial, Scene3DDrawItem, Scene3DPattern } from './types';

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const AXIS = { x: 0, y: 1, z: 2 } as const;
/** Pattern phase offset (in cells) so faces lying exactly on a multiple of half a cell never straddle a boundary. */
const PHASE = 0.25;

function fract(v: number): number {
  return v - Math.floor(v);
}

/** The albedo at an object-space point. */
export function patternAlbedo(base: Vec3, pattern: Scene3DPattern | null, p: Vec3): Vec3 {
  if (!pattern) return base;
  const s = Math.max(1e-6, pattern.scale);
  if (pattern.kind === 'check') {
    const parity = (Math.floor(p[0] / s + PHASE) + Math.floor(p[1] / s + PHASE) + Math.floor(p[2] / s + PHASE)) & 1;
    return parity ? pattern.color : base;
  }
  const a = AXIS[pattern.axis ?? (pattern.kind === 'stripe' ? 'y' : 'x')];
  if (pattern.kind === 'stripe') {
    const w = pattern.width ?? 0.5;
    return fract(p[a] / s + PHASE) < w ? pattern.color : base;
  }
  const w = pattern.width ?? 0.3;
  const inA = fract(p[a] / s + PHASE) < w;
  const inB = fract(p[(a + 1) % 3] / s + PHASE) < w;
  if (inA && inB) return pattern.color2 ?? pattern.color;
  return inA || inB ? pattern.color : base;
}

/** Total light reaching a point with world normal `n` (unit) at world position `p`, seen from `eye`. */
export function lightAt(n: Vec3, p: Vec3, eye: Vec3, lights: ResolvedScene3DLight[]): Vec3 {
  const out: Vec3 = [0, 0, 0];
  const vx = eye[0] - p[0], vy = eye[1] - p[1], vz = eye[2] - p[2];
  const vl = Math.hypot(vx, vy, vz) || 1;
  const v: Vec3 = [vx / vl, vy / vl, vz / vl];
  for (const l of lights) {
    let k = 0;
    if (l.kind === 'ambient') k = 1;
    else if (l.kind === 'directional' && l.direction) k = Math.max(0, dot(n, l.direction));
    else if (l.kind === 'rim' && l.direction) k = Math.pow(1 - Math.max(0, dot(n, v)), l.power ?? 2) * clamp01(dot(n, l.direction) + 0.5);
    else if (l.kind === 'point' && l.position) {
      const dx = l.position[0] - p[0], dy = l.position[1] - p[1], dz = l.position[2] - p[2];
      const d = Math.hypot(dx, dy, dz);
      const ld: Vec3 = d > 0 ? [dx / d, dy / d, dz / d] : n;
      const f = clamp01(1 - (d / Math.max(1e-6, l.range ?? 5)) ** 2);
      k = Math.max(0, dot(n, ld)) * f * f;
    }
    out[0] += l.color[0] * k;
    out[1] += l.color[1] * k;
    out[2] += l.color[2] * k;
  }
  return out;
}

/** B96: the alpha factor of a soft-edged material at an object-space point (1 for a hard surface). Smoothstep of
 *  the distance from the object origin: 1 inside radius x (1 - softness), 0 at radius and beyond. */
export function softFade(soft: ResolvedScene3DMaterial['soft'], p: Vec3): number {
  if (!soft || !(soft.radius > 0)) return 1;
  const f = clamp01((soft.radius - Math.hypot(p[0], p[1], p[2])) / Math.max(1e-6, soft.radius * soft.softness));
  return f * f * (3 - 2 * f);
}

/** B100: a textured fragment with at least this alpha draws in the SOLID pass (depth write); below it, in the
 *  fringe pass after every opaque item (blended, depth-tested, no depth write). */
export const SCENE3D_ALPHA_SOLID = 0.999;

/** B100: whether an opaque textured item also needs the fringe pass (its picture may carry alpha, or its mesh
 *  fades at the edges). A video picture is opaque. */
export function scene3dNeedsFringe(item: Pick<Scene3DDrawItem, 'material' | 'mesh'>): boolean {
  const t = item.material.texture;
  if (!t || isScene3DTransparent(item.material) || !item.mesh.uvs) return false;
  return t.kind === 'image' || (item.mesh.minAlpha ?? 1) < 1;
}

/**
 * B100: a TEXTURED surface point: albedo = texel rgb x baseColor (the tint), lit like any surface (shading 0 =
 * the picture as it is), alpha = opacity x texel alpha x the mesh's vertex alpha. `texel` is straight rgba 0..1.
 */
export function shadeScene3DTexturedPoint(
  material: ResolvedScene3DMaterial, texel: readonly [number, number, number, number], vertexAlpha: number,
  worldPos: Vec3, worldNormal: Vec3, eye: Vec3, lights: ResolvedScene3DLight[],
): { rgb: Vec3; alpha: number } {
  const lit = lightAt(worldNormal, worldPos, eye, lights);
  const s = material.shading;
  const b = material.baseColor;
  return {
    rgb: [
      texel[0] * b[0] * (1 - s + s * lit[0]) + material.emissive[0],
      texel[1] * b[1] * (1 - s + s * lit[1]) + material.emissive[1],
      texel[2] * b[2] * (1 - s + s * lit[2]) + material.emissive[2],
    ],
    alpha: material.opacity * texel[3] * vertexAlpha,
  };
}

/** Whether an item draws in the transparent pass (blended back to front, no depth write). */
export function isScene3DTransparent(m: ResolvedScene3DMaterial): boolean {
  return m.opacity < 1 || (m.soft !== undefined && m.soft.radius > 0);
}

/** The straight colour + alpha of a surface point. `objectPos` drives the pattern, `worldPos` the lights. */
export function shadeScene3DPoint(
  material: ResolvedScene3DMaterial, objectPos: Vec3, worldPos: Vec3, worldNormal: Vec3, eye: Vec3, lights: ResolvedScene3DLight[],
): { rgb: Vec3; alpha: number } {
  const albedo = patternAlbedo(material.baseColor, material.pattern, objectPos);
  const lit = lightAt(worldNormal, worldPos, eye, lights);
  const s = material.shading;
  return {
    rgb: [
      albedo[0] * (1 - s + s * lit[0]) + material.emissive[0],
      albedo[1] * (1 - s + s * lit[1]) + material.emissive[1],
      albedo[2] * (1 - s + s * lit[2]) + material.emissive[2],
    ],
    alpha: material.opacity * softFade(material.soft, objectPos),
  };
}
