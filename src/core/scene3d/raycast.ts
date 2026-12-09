// Scene3D CPU reference raster (B95): what the GPU mesh pass draws at one pixel, by casting the pixel's ray
// through the resolved camera into the draw list. Pure; the gpu:scene3d harness compares the real WebGPU
// output against it (depth order, facing, culling, transparency order and the shading of shading.ts).
//
// It mirrors the GPU pipeline exactly where it matters for a pixel centre: back faces are culled (a mirrored
// item's front faces are the ones that wind clockwise on screen), opaque items keep the nearest hit (depth
// test), transparent items (already sorted back to front by evaluateScene3D) blend over in draw order and
// only where they are nearer than the opaque hit (depth test without depth write). The output is
// PREMULTIPLIED, clamped like the shader: rgb = clamp(colour) x alpha.

import type { Mat4, Vec3 } from '../mat4';
import { invert, transformPoint } from '../mat4';
import { depthPlaneProjectUV } from './depthPlane';
import { isScene3DTransparent, scene3dNeedsFringe, SCENE3D_ALPHA_SOLID, shadeScene3DPoint, shadeScene3DTexturedPoint } from './shading';
import type { ResolvedScene3D, ResolvedScene3DCamera, ResolvedScene3DTexture, Scene3DDrawItem } from './types';

/** B100: the twin's texture lookup: straight rgba 0..1 of a resolved texture at (u, v) (v down), or null when the
 *  picture is unavailable (the GPU then skips the item). */
export type Scene3DTextureSampler = (tex: ResolvedScene3DTexture, u: number, v: number) => readonly [number, number, number, number] | null;

export interface Scene3DRay {
  origin: Vec3;
  /** Unit direction. */
  dir: Vec3;
}

export interface Scene3DHit {
  item: Scene3DDrawItem;
  /** Index into resolved.items. */
  index: number;
  triangle: number;
  /** Ray distance (world units). */
  t: number;
  objectPos: Vec3;
  worldPos: Vec3;
  /** Unit world-space shading normal (the interpolated vertex normal, like the shader). */
  normal: Vec3;
  /** B100 (meshes with UVs): the interpolated texture coordinate and vertex alpha. */
  uv?: [number, number];
  vertexAlpha?: number;
  /** B100 (textured items): the sampled texel and the fragment alpha (opacity x texel alpha x vertex alpha). */
  texel?: readonly [number, number, number, number];
  alpha?: number;
}

const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);
const EDGE_EPS = 1e-9;

function unproject(inv: Mat4, x: number, y: number, z: number): Vec3 {
  const p = transformPoint(inv, x, y, z);
  return [p[0] / p[3], p[1] / p[3], p[2] / p[3]];
}

const INVERSE_VP = new WeakMap<ResolvedScene3DCamera, Mat4 | null>();

/** The world ray through NDC (x, y) (y up, -1..1). */
export function scene3dRay(camera: ResolvedScene3DCamera, ndcX: number, ndcY: number): Scene3DRay | null {
  let inv = INVERSE_VP.get(camera);
  if (inv === undefined) { inv = invert(camera.viewProjection); INVERSE_VP.set(camera, inv); }
  if (!inv) return null;
  const near = unproject(inv, ndcX, ndcY, 0);
  const far = unproject(inv, ndcX, ndcY, 1);
  const d = sub(far, near);
  const l = Math.hypot(d[0], d[1], d[2]);
  if (!(l > 0)) return null;
  return { origin: near, dir: [d[0] / l, d[1] / l, d[2] / l] };
}

/** NDC of a raster pixel position (pixel centres at +0.5; y down in the raster, up in NDC). */
export function scene3dPixelNdc(width: number, height: number, px: number, py: number): [number, number] {
  return [(px / width) * 2 - 1, 1 - (py / height) * 2];
}

/** Per item: world-space vertices + a bounding sphere, computed once per resolved scene (a pixel raster casts
 *  many rays at the same scene; the cache is keyed weakly by the item object). */
interface PreparedItem { world: Float64Array; center: Vec3; radius2: number }
const PREPARED = new WeakMap<Scene3DDrawItem, PreparedItem>();

function prepare(item: Scene3DDrawItem): PreparedItem {
  const hit = PREPARED.get(item);
  if (hit) return hit;
  const { positions } = item.mesh;
  const w = item.world;
  const out = new Float64Array(positions.length);
  let cx = 0, cy = 0, cz = 0;
  const n = positions.length / 3;
  for (let i = 0; i < n; i++) {
    const q = transformPoint(w, positions[i * 3], positions[i * 3 + 1], positions[i * 3 + 2]);
    out[i * 3] = q[0]; out[i * 3 + 1] = q[1]; out[i * 3 + 2] = q[2];
    cx += q[0]; cy += q[1]; cz += q[2];
  }
  const center: Vec3 = n ? [cx / n, cy / n, cz / n] : [0, 0, 0];
  let r2 = 0;
  for (let i = 0; i < n; i++) {
    const dx = out[i * 3] - center[0], dy = out[i * 3 + 1] - center[1], dz = out[i * 3 + 2] - center[2];
    r2 = Math.max(r2, dx * dx + dy * dy + dz * dz);
  }
  const p = { world: out, center, radius2: r2 * 1.0001 + 1e-12 };
  PREPARED.set(item, p);
  return p;
}

/** The front-facing hits of the ray on an item (back faces culled like the GPU): the nearest one, or (`all`, B100)
 *  every one in primitive order (the order a draw call blends its fragments in). */
function rayHits(ray: Scene3DRay, item: Scene3DDrawItem, index: number, eye: Vec3, all: boolean): Scene3DHit[] {
  const prep = prepare(item);
  // Bounding-sphere rejection.
  const ox = prep.center[0] - ray.origin[0], oy = prep.center[1] - ray.origin[1], oz = prep.center[2] - ray.origin[2];
  const tc = ox * ray.dir[0] + oy * ray.dir[1] + oz * ray.dir[2];
  const d2 = ox * ox + oy * oy + oz * oz - tc * tc;
  if (d2 > prep.radius2) return [];
  const { positions, normals, indices, uvs, alphas } = item.mesh;
  const wv = prep.world;
  let best: Scene3DHit | null = null;
  const hits: Scene3DHit[] = [];
  const P = (vi: number): Vec3 => [wv[vi * 3], wv[vi * 3 + 1], wv[vi * 3 + 2]];
  for (let t = 0; t < indices.length / 3; t++) {
    const i0 = indices[t * 3], i1 = indices[t * 3 + 1], i2 = indices[t * 3 + 2];
    const a = P(i0), b = P(i1), c = P(i2);
    const e1 = sub(b, a), e2 = sub(c, a);
    // Outward geometric normal in world space (a mirrored world flips the winding).
    let gn = cross(e1, e2);
    if (item.mirrored) gn = [-gn[0], -gn[1], -gn[2]];
    // Back-face cull, as the GPU does: the face must point toward the eye.
    if (dot(gn, sub(eye, a)) <= 0) continue;
    // Moller-Trumbore.
    const pv = cross(ray.dir, e2);
    const det = dot(e1, pv);
    if (Math.abs(det) < 1e-14) continue;
    const id = 1 / det;
    const tv = sub(ray.origin, a);
    // A hair of tolerance so a ray exactly on an edge shared by two triangles is never lost to rounding
    // (the first, nearest triangle keeps it).
    const u = dot(tv, pv) * id;
    if (u < -EDGE_EPS || u > 1 + EDGE_EPS) continue;
    const qv = cross(tv, e1);
    const v = dot(ray.dir, qv) * id;
    if (v < -EDGE_EPS || u + v > 1 + EDGE_EPS) continue;
    const dist = dot(e2, qv) * id;
    if (dist <= 0 || (!all && best && dist >= best.t)) continue;
    const b0 = 1 - u - v;
    const op: Vec3 = [0, 1, 2].map((k) => b0 * positions[i0 * 3 + k] + u * positions[i1 * 3 + k] + v * positions[i2 * 3 + k]) as Vec3;
    const on: Vec3 = [0, 1, 2].map((k) => b0 * normals[i0 * 3 + k] + u * normals[i1 * 3 + k] + v * normals[i2 * 3 + k]) as Vec3;
    const nm = item.normalMatrix;
    const wn: Vec3 = [
      nm[0] * on[0] + nm[4] * on[1] + nm[8] * on[2],
      nm[1] * on[0] + nm[5] * on[1] + nm[9] * on[2],
      nm[2] * on[0] + nm[6] * on[1] + nm[10] * on[2],
    ];
    const nl = Math.hypot(wn[0], wn[1], wn[2]) || 1;
    const hit: Scene3DHit = {
      item, index, triangle: t, t: dist,
      objectPos: op,
      worldPos: [ray.origin[0] + ray.dir[0] * dist, ray.origin[1] + ray.dir[1] * dist, ray.origin[2] + ray.dir[2] * dist],
      normal: [wn[0] / nl, wn[1] / nl, wn[2] / nl],
    };
    if (uvs) {
      // A depth plane projects its picture from its virtual eye (the textured WGSL's surfaceUV); others interpolate.
      const proj = item.mesh.projection;
      hit.uv = proj
        ? depthPlaneProjectUV(proj, op[0], op[1], op[2])
        : [b0 * uvs[i0 * 2] + u * uvs[i1 * 2] + v * uvs[i2 * 2], b0 * uvs[i0 * 2 + 1] + u * uvs[i1 * 2 + 1] + v * uvs[i2 * 2 + 1]];
      hit.vertexAlpha = alphas ? b0 * alphas[i0] + u * alphas[i1] + v * alphas[i2] : 1;
    }
    // A ray through a shared edge / vertex hits every triangle around it at the same point: the GPU's raster rule
    // covers that sample once, so the first triangle keeps it.
    if (all) { if (!hits.some((h) => Math.abs(h.t - dist) <= 1e-9 * Math.max(1, dist))) hits.push(hit); }
    else best = hit;
  }
  return all ? hits : best ? [best] : [];
}

/** The nearest front-facing hit of the ray on an item (back faces culled like the GPU). */
function hitItem(ray: Scene3DRay, item: Scene3DDrawItem, index: number, eye: Vec3): Scene3DHit | null {
  return rayHits(ray, item, index, eye, false)[0] ?? null;
}

/**
 * The fragments a pixel ray produces: the nearest opaque hit and the blended hits in front of it, in draw order.
 * Hits outside the camera's near / far are clipped like the GPU. B100 textured items follow the GPU's passes: an
 * opaque textured item's fragments with alpha >= SCENE3D_ALPHA_SOLID compete for the opaque hit (depth write), its
 * lower-alpha fragments blend in the fringe pass right after every opaque item (item order, then primitive
 * order), and a transparent textured item blends every fragment with alpha > 0 in its sorted slot.
 */
export function raycastScene3D(scene: ResolvedScene3D, ndcX: number, ndcY: number, sampleTexture?: Scene3DTextureSampler): { opaque: Scene3DHit | null; transparent: Scene3DHit[] } {
  const ray = scene3dRay(scene.camera, ndcX, ndcY);
  if (!ray) return { opaque: null, transparent: [] };
  const eye = scene.camera.eye;
  const fwd: Vec3 = [scene.camera.target[0] - eye[0], scene.camera.target[1] - eye[1], scene.camera.target[2] - eye[2]];
  const fl = Math.hypot(fwd[0], fwd[1], fwd[2]) || 1;
  const inRange = (h: Scene3DHit) => {
    const z = ((h.worldPos[0] - eye[0]) * fwd[0] + (h.worldPos[1] - eye[1]) * fwd[1] + (h.worldPos[2] - eye[2]) * fwd[2]) / fl;
    return z >= scene.camera.near && z <= scene.camera.far;
  };
  let opaque: Scene3DHit | null = null;
  const fringe: Scene3DHit[] = [];
  const transparent: Scene3DHit[] = [];
  scene.items.forEach((item, index) => {
    const tex = item.material.texture;
    if (tex && item.mesh.uvs) {
      // Textured: every fragment, with its alpha.
      for (const h of rayHits(ray, item, index, eye, true)) {
        if (!inRange(h) || !h.uv) continue;
        const texel = sampleTexture ? sampleTexture(tex, h.uv[0], h.uv[1]) : null;
        if (!texel) return; // no picture: the GPU draws nothing for this item
        h.texel = texel;
        h.alpha = Math.min(1, Math.max(0, item.material.opacity * texel[3] * (h.vertexAlpha ?? 1)));
        if (isScene3DTransparent(item.material)) { if (h.alpha > 0) transparent.push(h); }
        else if (h.alpha >= SCENE3D_ALPHA_SOLID) { if (!opaque || h.t < opaque.t) opaque = h; }
        else if (h.alpha > 0 && scene3dNeedsFringe(item)) fringe.push(h);
      }
      return;
    }
    const h = hitItem(ray, item, index, eye);
    if (!h || !inRange(h)) return;
    if (isScene3DTransparent(item.material)) transparent.push(h);
    else if (!opaque || h.t < opaque.t) opaque = h;
  });
  const o = opaque as Scene3DHit | null;
  const front = (h: Scene3DHit) => !o || h.t < o.t;
  return { opaque: o, transparent: [...fringe.filter(front), ...transparent.filter(front)] };
}

/** The premultiplied rgba (0..1) the mesh pass writes at NDC (x, y) over a transparent clear. */
export function shadeScene3DPixel(scene: ResolvedScene3D, ndcX: number, ndcY: number, sampleTexture?: Scene3DTextureSampler): [number, number, number, number] {
  const { opaque, transparent } = raycastScene3D(scene, ndcX, ndcY, sampleTexture);
  let r = 0, g = 0, b = 0, a = 0;
  const over = (h: Scene3DHit) => {
    const s = h.texel
      ? shadeScene3DTexturedPoint(h.item.material, h.texel, h.vertexAlpha ?? 1, h.worldPos, h.normal, scene.camera.eye, scene.lights)
      : shadeScene3DPoint(h.item.material, h.objectPos, h.worldPos, h.normal, scene.camera.eye, scene.lights);
    const al = clamp01(s.alpha);
    r = clamp01(s.rgb[0]) * al + r * (1 - al);
    g = clamp01(s.rgb[1]) * al + g * (1 - al);
    b = clamp01(s.rgb[2]) * al + b * (1 - al);
    a = al + a * (1 - al);
  };
  if (opaque) over(opaque);
  for (const h of transparent) over(h);
  return [r, g, b, a];
}
