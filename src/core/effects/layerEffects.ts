// B57: effects on text / shape layers through a precomp, plus a positionable bulge warp. The pure half:
//  - parseAgentEffects: the agent's effect list ({ effect: "digitalGlitch", params } or { type, params })
//    -> a LayerEffect stack (registry defaults filled, at most 7 params per slot like the shader);
//  - layerEffectsRoute: whether a layer takes the stack directly (image / video / adjustment / precomp) or
//    is nested in a precomp first (text, shape, lottie: the precomp texture is what the effect reads);
//  - bulgeWarpUV: CPU twin of the WGSL bulge case in engine/renderer.ts applyWarpEffect. Params
//    [amount, centreX, centreY, radius]: centre in texture UV (0..1), radius as a fraction of the texture
//    height. radius <= 0 (an old 1-param bulge) = the original centred bulge (centre 0.5, radius 0.5).
// Imports the registry only (no store / DOM) -> node-harnessable (`verify:layer-effects`).

import type { LayerEffect, Layer } from '../types';
import { getEffectDef, getEffectDefByType } from './effectRegistry';

/** Shader capacity: params per effect slot (renderer writeEffectSlots). */
export const EFFECT_SLOT_PARAMS = 7;

export interface AgentEffectSpec {
  /** Registry id, e.g. "digitalGlitch", "bulge", "rgbSplit". */
  effect?: string;
  /** Or the numeric effect type id. */
  type?: number;
  params?: number[];
  enabled?: boolean;
}

/** Turn the agent's effect list into a LayerEffect stack. Throws on an unknown effect or bad params. */
export function parseAgentEffects(raw: unknown): LayerEffect[] {
  if (!Array.isArray(raw) || raw.length === 0) throw new Error('"effects" must be a non-empty array of { effect: "<id>", params?: number[] }');
  return raw.map((item, i) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`effects[${i}] must be an object`);
    const spec = item as AgentEffectSpec;
    const def = typeof spec.effect === 'string' ? getEffectDef(spec.effect) : typeof spec.type === 'number' ? getEffectDefByType(spec.type) : undefined;
    if (!def) throw new Error(`effects[${i}]: unknown effect ${JSON.stringify(spec.effect ?? spec.type)} (ids: src/core/effects/effectRegistry.ts EFFECT_DEFS, e.g. digitalGlitch, rgbSplit, bulge, twirl, wave)`);
    if (def.klass === 'legacy' || def.klass === 'wire') throw new Error(`effects[${i}]: "${def.id}" is not a per-layer stack effect`);
    const given = spec.params ?? [];
    if (!Array.isArray(given) || given.some((v) => typeof v !== 'number' || !Number.isFinite(v))) throw new Error(`effects[${i}].params must be numbers`);
    const params = def.defaults.slice(0, EFFECT_SLOT_PARAMS);
    for (let p = 0; p < Math.min(given.length, EFFECT_SLOT_PARAMS); p++) params[p] = given[p];
    return { type: def.type, enabled: spec.enabled !== false, params };
  });
}

export type LayerEffectsRoute = 'direct' | 'wrap';

/** Image / video (B91) / adjustment / precomp / scene3d (B95) layers carry the stack; text, shape and lottie
 *  are nested first. */
export function layerEffectsRoute(type: Layer['type']): LayerEffectsRoute | null {
  if (type === 'image' || type === 'video' || type === 'adjustment' || type === 'precomp' || type === 'scene3d') return 'direct';
  if (type === 'text' || type === 'shape' || type === 'lottieIcon') return 'wrap';
  return null;
}

/** Bulge params in texture space for a comp-px centre / radius on a precomp the size of the comp. */
export function bulgeParamsForComp(amount: number, centre: [number, number], radiusPx: number, compW: number, compH: number): number[] {
  return [amount, centre[0] / compW, centre[1] / compH, Math.max(1e-4, radiusPx / compH)];
}

/** CPU twin of the WGSL bulge warp: the texture UV sampled for output UV `uv`. */
export function bulgeWarpUV(uv: [number, number], aspect: number, params: readonly number[]): [number, number] {
  const p0 = params[0] ?? 0;
  const r0 = params[3] ?? 0;
  const cx = r0 > 0 ? (params[1] ?? 0.5) : 0.5;
  const cy = r0 > 0 ? (params[2] ?? 0.5) : 0.5;
  const maxr = r0 > 0 ? r0 : 0.5;
  const dx = (uv[0] - cx) * aspect;
  const dy = uv[1] - cy;
  const r = Math.hypot(dx, dy);
  if (!(r < maxr && r > 1e-5)) return [uv[0], uv[1]];
  const k = (Math.pow(r / maxr, 1 - p0) * maxr) / r;
  return [(dx * k) / aspect + cx, dy * k + cy];
}

// ---- digitalGlitch slice twin (B57 "slice glitch") ----
// CPU twin of the WGSL digitalGlitch case in engine/renderer.ts applySpatialEffect: the texture is cut into
// GLITCH_ROWS horizontal bands (row = floor(uv.y * 40)); a band slides sideways by `du` (texture UV) when
// hash21f32(row, floor(frame * 0.5)) < amount * 0.5, with du = (hash21f32(row, 7) - 0.5) * amount * 0.2. So the
// glitch re-rolls every 2 frames, each band always slides by its own fixed amount, and the R / B channels
// are additionally split by amount * 6 px. Arithmetic is done in f32 (Math.fround) like the GPU.

/** Horizontal bands the glitch cuts the texture into (WGSL: floor(uv.y * 40.0)). */
export const GLITCH_ROWS = 40;

const f32 = Math.fround;
const fract32 = (x: number): number => f32(x - Math.floor(x));

/** CPU twin of the WGSL hash21 evaluated in f32 (glitchGpu.ts hash21 is the f64 version, whose values can differ near a threshold). */
export function hash21f32(px: number, py: number): number {
  const k = f32(0.1031);
  let x = fract32(f32(f32(px) * k));
  let y = fract32(f32(f32(py) * k));
  let z = fract32(f32(f32(px) * k));
  // p3 += dot(p3, p3.yzx + 33.33)
  const c = f32(33.33);
  const d = f32(f32(f32(x * f32(y + c)) + f32(y * f32(z + c))) + f32(z * f32(x + c)));
  x = f32(x + d); y = f32(y + d); z = f32(z + d);
  return fract32(f32(f32(x + y) * z));
}

/** The UV shift of glitch band `row` at `frame` for amount `p0` (0 = the band stays put). */
export function digitalGlitchRowShift(row: number, frame: number, p0: number): number {
  if (!(p0 > 0)) return 0;
  if (hash21f32(row, Math.floor(f32(frame * 0.5))) < f32(p0 * 0.5)) return f32(f32(hash21f32(row, 7) - 0.5) * f32(p0 * 0.2));
  return 0;
}

/** Every band's UV shift (index = row, top to bottom) at `frame`. */
export function digitalGlitchSlices(p0: number, frame: number, rows = GLITCH_ROWS): number[] {
  return Array.from({ length: rows }, (_, r) => digitalGlitchRowShift(r, frame, p0));
}
