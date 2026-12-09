// Scene3D GPU packing (B95): the resolved scene (core/scene3d/evaluate.ts) -> the uniform blocks the WGSL mesh
// pass reads (engine/scene3dRenderer.ts). Pure (no WebGPU types), so the layout is harness-checked in Node and
// stays in one place: change a field here and in SCENE3D_WGSL together.
//
// Scene block (std140-like, 16-byte vectors):
//   [0..3]   eye.xyz, 0
//   [4..7]   lightCount, 0, 0, 0
//   [8 + 12 i ..]  light i: color.rgb (colour x intensity), kind | vec.xyz (direction toward the light, or the
//                  point position), range | power, 0, 0, 0
// Item block (one per draw item, at a 256-byte dynamic offset):
//   [0..15]  mvp (column-major)      [16..31] world (column-major)
//   [32..43] normal matrix columns 0..2 (upper 3x3 of transpose(inverse(world)), xyz + 0)
//   [44..47] baseColor.rgb, shading  [48..51] emissive.rgb, opacity
//   [52..55] pattern colour.rgb, kind (0 none, 1 check, 2 stripe, 3 plaid)
//   [56..59] pattern colour2.rgb (plaid crossings; = colour when absent), scale
//   [60..63] axis index (x 0, y 1, z 2), band width, soft radius (0 = hard), softness   (B96: the soft fade)
// B100 textured items (material.texture): the picture replaces the pattern, so [52..61] carry no pattern and read:
//   [52] the texture's container rotation in quarter turns (written by the renderer, which knows the decoder's
//        rotation), [53] 1 = projected picture (a depth plane's mesh.projection), [54] eye distance, [55] offsetX,
//   [56] offsetY, [57] 1 / width, [58] 1 / height; the textured WGSL entry points read them (the untextured ones
//   never run for these items).

import type { ResolvedScene3D, ResolvedScene3DLight, Scene3DDrawItem, Scene3DPattern } from './types';

/** Lights the shader's array holds (= SCENE3D_MAX_LIGHTS in edit.ts; extra lights are ignored). */
export const SCENE3D_GPU_LIGHTS = 8;
export const SCENE3D_SCENE_FLOATS = 8 + 12 * SCENE3D_GPU_LIGHTS;
export const SCENE3D_ITEM_FLOATS = 64;
/** Bytes per item block (one dynamic-offset slot; also WebGPU's default minUniformBufferOffsetAlignment). */
export const SCENE3D_ITEM_BYTES = SCENE3D_ITEM_FLOATS * 4;

export const SCENE3D_LIGHT_KIND_CODE: Record<ResolvedScene3DLight['kind'], number> = { ambient: 0, directional: 1, rim: 2, point: 3 };
export const SCENE3D_PATTERN_KIND_CODE: Record<Scene3DPattern['kind'], number> = { check: 1, stripe: 2, plaid: 3 };
const AXIS_CODE = { x: 0, y: 1, z: 2 } as const;
/** B100: float index (inside an item block) of a textured item's rotation in quarter turns. */
export const SCENE3D_ITEM_TEX_ROTATION = 52;

/** The pattern fields exactly as core/scene3d/shading.ts reads them (axis / width defaults per kind). */
export function patternGpuParams(p: Scene3DPattern | null): { kind: number; axis: number; width: number; scale: number } {
  if (!p) return { kind: 0, axis: 0, width: 0, scale: 1 };
  return {
    kind: SCENE3D_PATTERN_KIND_CODE[p.kind] ?? 0,
    axis: AXIS_CODE[p.axis ?? (p.kind === 'stripe' ? 'y' : 'x')],
    width: p.width ?? (p.kind === 'stripe' ? 0.5 : 0.3),
    scale: Math.max(1e-6, p.scale),
  };
}

/** Fill the scene block. */
export function packScene3DScene(scene: ResolvedScene3D, out: Float32Array<ArrayBuffer> = new Float32Array(SCENE3D_SCENE_FLOATS)): Float32Array<ArrayBuffer> {
  out.fill(0);
  out[0] = scene.camera.eye[0];
  out[1] = scene.camera.eye[1];
  out[2] = scene.camera.eye[2];
  const lights = scene.lights.slice(0, SCENE3D_GPU_LIGHTS);
  out[4] = lights.length;
  lights.forEach((l, i) => {
    const o = 8 + 12 * i;
    out[o] = l.color[0];
    out[o + 1] = l.color[1];
    out[o + 2] = l.color[2];
    out[o + 3] = SCENE3D_LIGHT_KIND_CODE[l.kind];
    const v = l.kind === 'point' ? l.position : l.direction;
    if (v) {
      out[o + 4] = v[0];
      out[o + 5] = v[1];
      out[o + 6] = v[2];
    }
    out[o + 7] = l.kind === 'point' ? Math.max(1e-6, l.range ?? 5) : 0;
    out[o + 8] = l.kind === 'rim' ? (l.power ?? 2) : 0;
  });
  return out;
}

/** Fill one item block at `offset` floats into `out`. */
export function packScene3DItem(item: Scene3DDrawItem, out: Float32Array, offset = 0): void {
  for (let k = 0; k < 16; k++) {
    out[offset + k] = item.mvp[k];
    out[offset + 16 + k] = item.world[k];
  }
  const n = item.normalMatrix;
  for (let c = 0; c < 3; c++) {
    out[offset + 32 + c * 4] = n[c * 4];
    out[offset + 33 + c * 4] = n[c * 4 + 1];
    out[offset + 34 + c * 4] = n[c * 4 + 2];
    out[offset + 35 + c * 4] = 0;
  }
  const m = item.material;
  out[offset + 44] = m.baseColor[0];
  out[offset + 45] = m.baseColor[1];
  out[offset + 46] = m.baseColor[2];
  out[offset + 47] = m.shading;
  out[offset + 48] = m.emissive[0];
  out[offset + 49] = m.emissive[1];
  out[offset + 50] = m.emissive[2];
  out[offset + 51] = m.opacity;
  const pattern = m.texture ? null : m.pattern;
  const pp = patternGpuParams(pattern);
  const c1 = pattern?.color ?? [0, 0, 0];
  const c2 = pattern ? (pattern.color2 ?? pattern.color) : [0, 0, 0];
  out[offset + 52] = c1[0];
  out[offset + 53] = c1[1];
  out[offset + 54] = c1[2];
  out[offset + 55] = pp.kind;
  out[offset + 56] = c2[0];
  out[offset + 57] = c2[1];
  out[offset + 58] = c2[2];
  out[offset + 59] = pp.scale;
  out[offset + 60] = pp.axis;
  out[offset + 61] = pp.width;
  const proj = m.texture ? item.mesh.projection : undefined;
  if (proj) {
    out[offset + 53] = 1;
    out[offset + 54] = proj.eye;
    out[offset + 55] = proj.offsetX;
    out[offset + 56] = proj.offsetY;
    out[offset + 57] = 1 / Math.max(1e-9, proj.width);
    out[offset + 58] = 1 / Math.max(1e-9, proj.height);
  }
  out[offset + 62] = m.soft && m.soft.radius > 0 ? m.soft.radius : 0;
  out[offset + 63] = m.soft && m.soft.radius > 0 ? m.soft.softness : 0;
}

/** Every item block, `strideFloats` apart (>= SCENE3D_ITEM_FLOATS; the device's dynamic-offset alignment). */
export function packScene3DItems(items: readonly Scene3DDrawItem[], strideFloats = SCENE3D_ITEM_FLOATS): Float32Array<ArrayBuffer> {
  const stride = Math.max(SCENE3D_ITEM_FLOATS, strideFloats);
  const out = new Float32Array(Math.max(1, items.length) * stride);
  items.forEach((it, i) => packScene3DItem(it, out, i * stride));
  return out;
}
