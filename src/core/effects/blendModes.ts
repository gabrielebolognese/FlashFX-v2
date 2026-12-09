import type { BlendMode } from '../types';

// Blend modes (B11c) - the authoritative reference implementation of every separable W3C blend mode
// (Compositing and Blending Level 1) plus linear-dodge "add". This pure module is BOTH the spec the
// renderer's WGSL mirrors AND the routing table it consults (which modes are hardware-blendable via a
// GPU blend-state pipeline variant vs. which need to read the destination in-shader). Pure leaf, no
// runtime imports; fully unit-tested (verify:blend-modes). Content layers composite Add / Screen /
// Multiply on the GPU since B90 (the blend steps + their CPU twin at the end of this file); the
// destination-dependent modes are B11c-gpu.

const clamp01 = (v: number) => (v < 0 ? 0 : v > 1 ? 1 : v);

/**
 * Blend one channel: `cb` = backdrop (below), `cs` = source (this layer), both non-premultiplied in
 * [0,1]. Returns the blended channel value (the "B(cb,cs)" of the W3C spec), clamped to [0,1].
 */
export function blendChannel(cb: number, cs: number, mode: BlendMode): number {
  const b = clamp01(cb); const s = clamp01(cs);
  switch (mode) {
    case 'normal': return s;
    case 'darken': return Math.min(b, s);
    case 'multiply': return b * s;
    case 'colorBurn': return s <= 0 ? 0 : 1 - Math.min(1, (1 - b) / s);
    case 'lighten': return Math.max(b, s);
    case 'screen': return b + s - b * s;
    case 'colorDodge': return s >= 1 ? 1 : Math.min(1, b / (1 - s));
    case 'add': return clamp01(b + s);
    case 'overlay': return hardLight(s, b); // overlay(cb,cs) = hardLight(cs,cb)
    case 'hardLight': return hardLight(b, s);
    case 'softLight': return softLight(b, s);
    case 'difference': return Math.abs(b - s);
    case 'exclusion': return b + s - 2 * b * s;
    default: return s;
  }
}

function hardLight(cb: number, cs: number): number {
  return cs <= 0.5 ? 2 * cb * cs : 1 - 2 * (1 - cb) * (1 - cs);
}

function softLight(cb: number, cs: number): number {
  if (cs <= 0.5) return cb - (1 - 2 * cs) * cb * (1 - cb);
  const d = cb <= 0.25 ? ((16 * cb - 12) * cb + 4) * cb : Math.sqrt(cb);
  return cb + (2 * cs - 1) * (d - cb);
}

/** Blend an RGB triple (arrays of 3 channels in [0,1]). */
export function blendRGB(backdrop: readonly [number, number, number], source: readonly [number, number, number], mode: BlendMode): [number, number, number] {
  return [
    blendChannel(backdrop[0], source[0], mode),
    blendChannel(backdrop[1], source[1], mode),
    blendChannel(backdrop[2], source[2], mode),
  ];
}

export interface BlendModeMeta {
  label: string;
  /**
   * True when the mode maps to a fixed GPU blend-state pipeline variant (no destination read needed):
   * the renderer can draw it directly like the generative-pattern blend path. False modes are
   * destination-dependent and need an in-shader scene composite (the heavier B11c-gpu path).
   */
  hardware: boolean;
}

// Ordered for the UI dropdown, grouped W3C-style (normal / darken / lighten / contrast / inversion).
export const BLEND_MODES: BlendMode[] = [
  'normal',
  'darken', 'multiply', 'colorBurn',
  'lighten', 'screen', 'colorDodge', 'add',
  'overlay', 'softLight', 'hardLight',
  'difference', 'exclusion',
];

export const BLEND_MODE_META: Record<BlendMode, BlendModeMeta> = {
  normal: { label: 'Normal', hardware: true },
  darken: { label: 'Darken', hardware: true },
  multiply: { label: 'Multiply', hardware: true },
  colorBurn: { label: 'Color Burn', hardware: false },
  lighten: { label: 'Lighten', hardware: true },
  screen: { label: 'Screen', hardware: true },
  colorDodge: { label: 'Color Dodge', hardware: false },
  add: { label: 'Add', hardware: true },
  overlay: { label: 'Overlay', hardware: false },
  softLight: { label: 'Soft Light', hardware: false },
  hardLight: { label: 'Hard Light', hardware: false },
  difference: { label: 'Difference', hardware: false },
  exclusion: { label: 'Exclusion', hardware: false },
};

/** Whether a mode can be rendered by a fixed GPU blend-state variant (no destination read). */
export function isHardwareBlend(mode: BlendMode): boolean {
  return BLEND_MODE_META[mode]?.hardware ?? false;
}

// ---------------------------------------------------------------------------------------------------
// Content-layer blend rendering (B90): Add / Screen / Multiply as GPU blend-state steps.
//
// The renderer draws a blended layer with a PREMULTIPLIED source colour (cs = alpha x colour, alpha as)
// onto the premultiplied scene (cb, ab) through one or two fixed blend-state steps; no destination read.
// The steps below are plain data: the renderer turns each into a GPUBlendState and `compositeLayerBlend`
// is the CPU twin that runs the very same factors (with the unorm clamp after every step), so the GPU
// harness (gpu:blend) compares pixels against exactly what the hardware is asked to do, and
// verify:blend-modes proves that maths equals the W3C compositing formula (`compositeW3C`):
//   screen:   exact for every source / backdrop alpha (cs + cb - cs * cb).
//   multiply: exact for every alpha. Two steps: cb' = cb * (1 - as) + cs * cb (backdrop alpha kept),
//             then + cs * (1 - ab) (the source over transparent backdrop), alpha as + ab * (1 - as).
//   add:      linear dodge min(1, cs + cb): equals W3C whenever the sum does not clip and at full
//             opacity on an opaque backdrop; where a partially transparent pixel clips it is brighter
//             than W3C (the usual real-time "Add"; the generative-pattern layers already worked so).
// Every other mode (darken / lighten / overlay / ...) still draws as Normal: lighten / darken have no
// exact partial-alpha blend-state form and the rest need the backdrop in the shader (B11c-gpu).
// ---------------------------------------------------------------------------------------------------

/** The content-layer blend modes the renderer composites (B90). Normal is the existing path. */
export type LayerBlendKey = 'add' | 'screen' | 'multiply';
export const LAYER_BLEND_KEYS: readonly LayerBlendKey[] = ['add', 'screen', 'multiply'];

/** The blend-state route for a layer's mode, or null when it draws as Normal (incl. unsupported modes). */
export function layerBlendKey(mode: BlendMode | undefined | null): LayerBlendKey | null {
  return mode === 'add' || mode === 'screen' || mode === 'multiply' ? mode : null;
}

/**
 * The layer types whose pixels a blend mode composites (they draw through the shape / path / text / image
 * pipelines; particle, field-sampled, lottie, generative pattern and precomp layers composite as images).
 * Audio / camera / group / cloner (copies use the SOURCE layer's mode) / adjustment layers have none.
 */
export const BLENDABLE_LAYER_TYPES: readonly string[] = ['shape', 'text', 'video', 'image', 'particle', 'precomp', 'generativePattern', 'lottieIcon', 'fieldSampled', 'scene3d'];

/** Whether a content layer in this mode actually composites differently from Normal today. */
export function isLayerBlendRendered(mode: BlendMode): boolean {
  return mode === 'normal' || layerBlendKey(mode) !== null;
}

/** The subset of GPUBlendFactor names the steps use (string-compatible with WebGPU's enum). */
export type BlendFactorName = 'zero' | 'one' | 'dst' | 'one-minus-dst' | 'one-minus-dst-alpha' | 'one-minus-src-alpha';
export interface BlendComponentSpec { srcFactor: BlendFactorName; dstFactor: BlendFactorName }
/** One fixed-function blend step: result = src * srcFactor + dst * dstFactor (operation add). */
export interface BlendStepSpec { color: BlendComponentSpec; alpha: BlendComponentSpec }

const OVER_ALPHA: BlendComponentSpec = { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' };
const KEEP_ALPHA: BlendComponentSpec = { srcFactor: 'zero', dstFactor: 'one' };

/** Ordered blend steps per mode, for a premultiplied source. Each step redraws the same geometry. */
export const LAYER_BLEND_STEPS: Record<LayerBlendKey, readonly BlendStepSpec[]> = {
  add: [{ color: { srcFactor: 'one', dstFactor: 'one' }, alpha: OVER_ALPHA }],
  screen: [{ color: { srcFactor: 'one-minus-dst', dstFactor: 'one' }, alpha: OVER_ALPHA }],
  multiply: [
    { color: { srcFactor: 'dst', dstFactor: 'one-minus-src-alpha' }, alpha: KEEP_ALPHA },
    { color: { srcFactor: 'one-minus-dst-alpha', dstFactor: 'one' }, alpha: OVER_ALPHA },
  ],
};

/** Premultiplied RGBA, each channel 0..1. */
export type PremulRGBA = readonly [number, number, number, number];

function factorValue(f: BlendFactorName, src: PremulRGBA, dst: PremulRGBA, c: number): number {
  switch (f) {
    case 'zero': return 0;
    case 'one': return 1;
    case 'dst': return dst[c];
    case 'one-minus-dst': return 1 - dst[c];
    case 'one-minus-dst-alpha': return 1 - dst[3];
    case 'one-minus-src-alpha': return 1 - src[3];
  }
}

/** One blend step on premultiplied values, clamped like a unorm render target. */
export function applyBlendStep(step: BlendStepSpec, src: PremulRGBA, dst: PremulRGBA): [number, number, number, number] {
  const out: [number, number, number, number] = [0, 0, 0, 0];
  for (let c = 0; c < 4; c++) {
    const comp = c < 3 ? step.color : step.alpha;
    // A color factor of 'dst' / 'one-minus-dst' is per channel; for the alpha component it reads dst alpha.
    out[c] = clamp01(src[c] * factorValue(comp.srcFactor, src, dst, c) + dst[c] * factorValue(comp.dstFactor, src, dst, c));
  }
  return out;
}

/**
 * CPU twin of the GPU composite: a premultiplied source pixel blended onto a premultiplied backdrop
 * through the mode's blend steps (gpu:blend compares the real renderer with this, pixel for pixel).
 */
export function compositeLayerBlend(dst: PremulRGBA, src: PremulRGBA, key: LayerBlendKey): [number, number, number, number] {
  let cur: [number, number, number, number] = [dst[0], dst[1], dst[2], dst[3]];
  for (const step of LAYER_BLEND_STEPS[key]) cur = applyBlendStep(step, src, cur);
  return cur;
}

/** Normal (source-over) on premultiplied values: the existing layer composite. */
export function compositeOver(dst: PremulRGBA, src: PremulRGBA): [number, number, number, number] {
  return [0, 1, 2, 3].map((c) => clamp01(src[c] + dst[c] * (1 - src[3]))) as [number, number, number, number];
}

/**
 * The W3C Compositing L1 result of a source blended onto a backdrop (separable modes, source-over):
 * co = cs * (1 - ab) + cb * (1 - as) + as * ab * B(Cb, Cs), ao = as + ab * (1 - as). Premultiplied in
 * and out; B is `blendChannel` on the un-premultiplied colours.
 */
export function compositeW3C(dst: PremulRGBA, src: PremulRGBA, mode: BlendMode): [number, number, number, number] {
  const as = clamp01(src[3]), ab = clamp01(dst[3]);
  const out: [number, number, number, number] = [0, 0, 0, as + ab * (1 - as)];
  for (let c = 0; c < 3; c++) {
    const Cs = as > 0 ? src[c] / as : 0;
    const Cb = ab > 0 ? dst[c] / ab : 0;
    out[c] = clamp01(src[c] * (1 - ab) + dst[c] * (1 - as) + as * ab * blendChannel(Cb, Cs, mode));
  }
  return out;
}
