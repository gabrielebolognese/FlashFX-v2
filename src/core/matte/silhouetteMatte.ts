// Silhouette matte bake (B97): the pure, harnessed half of "Create silhouette matte".
//
// A video layer's person is segmented per SOURCE frame by an ML model in a worker
// (engine/matte/matteWorker.ts, browser-only). Everything that turns those raw per-frame masks into a
// clean matte video lives here, as deterministic pure functions (no Math.random / Date, no DOM):
//
//  1. planMatteBake: which source frames to segment, at which sizes, and the encode settings. The matte
//     asset is FRAME-ALIGNED with the source asset: matte frame i = source frame i, frames before the
//     baked range are black and one black frame closes it when the range ends early (the decoder clamps
//     later indices onto that frame). So a matte layer that copies the source layer's timing fields
//     VERBATIM (startOffset, speed, reverse, freeze, Time Remap, its source fps + duration) resolves to
//     the same frame index as the source at every comp frame - no shifted float arithmetic that could
//     land one frame off.
//  2. temporalSmoothAt: a motion-guarded temporal average of the raw masks (kills the frame-to-frame
//     flicker of per-frame segmentation; where the footage itself changes at a pixel, that pixel's
//     neighbours in time get no weight, so a moving edge does not ghost).
//  3. refineMatteFrame: bilinear upsample to the output size, a colour guided filter against the
//     footage (He et al.; snaps the soft low-res mask onto the real edges), levels, choke / spread
//     (core/keying chokeMatte) and feather.
//  4. grayToI420: the encoder input. Y = 16 + 219 x matte (limited range, neutral chroma), so the matte
//     decodes to exactly 0 / 255 grey whatever colour matrix the decoder assumes.
//  5. toMatteLayer: the matte video layer built from the source layer (timing + transform kept, looks
//     stripped). The store places it directly above the source and sets a luma track matte.
//
// Proven by scripts/verify-matte-bake.mjs (npm run verify:matte-bake).

import type { VideoLayer } from '../types';
import { chokeMatte } from '../keying/keying';

// ---------------------------------------------------------------- models

export type MatteModelId = 'person' | 'portrait';

export interface MatteModelInfo {
  id: MatteModelId;
  /** Hugging Face repo loaded by transformers.js at runtime (never bundled). */
  repo: string;
  label: string;
  description: string;
  license: string;
  /** Approximate download per weight precision (the worker picks fp16 on WebGPU with shader-f16). */
  approxMB: { fp16: number; fp32: number };
}

export const MATTE_MODELS: Record<MatteModelId, MatteModelInfo> = {
  person: {
    id: 'person', repo: 'onnx-community/ormbg-ONNX', label: 'Person (full body)',
    description: 'ormbg: an IS-Net segmentation model trained on people. Full figures, held objects included.',
    license: 'Apache-2.0', approxMB: { fp16: 88, fp32: 176 },
  },
  portrait: {
    id: 'portrait', repo: 'Xenova/modnet', label: 'Portrait (fast)',
    description: 'MODNet portrait matting: small and quick, best on head-and-shoulders framing.',
    license: 'Apache-2.0', approxMB: { fp16: 13, fp32: 26 },
  },
};

export const MATTE_MODEL_IDS = Object.keys(MATTE_MODELS) as MatteModelId[];

export interface MatteModelInputSpec {
  width: number;
  height: number;
  mean: [number, number, number];
  std: [number, number, number];
}

/**
 * Models whose input tensor is built here (prepareModelInput) instead of by the transformers.js
 * processor their repo ships. ormbg (person) is extremely sensitive to the upscale filter: the
 * processor's bilinear upscale of low-res footage (a 478 px wide phone clip squashed to 1024) turns its
 * mask into a grey ghost of the whole photo, while a nearest-neighbour upscale gives a clean silhouette
 * (same weights, same onnxruntime; checked on 5 frames of the founder clip and the synthetic harness
 * clip, Dec 2026). Its input is plain RGB / 255 at 1024 x 1024 (the reference inference code).
 */
export const MATTE_MODEL_INPUT: Partial<Record<MatteModelId, MatteModelInputSpec>> = {
  person: { width: 1024, height: 1024, mean: [0, 0, 0], std: [1, 1, 1] },
};

/** Per-axis resampling taps: nearest neighbour when upscaling, a box average when downscaling. */
function axisTaps(src: number, dst: number): { idx: Int32Array; wgt: Float32Array; start: Int32Array } {
  const idx: number[] = [];
  const wgt: number[] = [];
  const start = new Int32Array(dst + 1);
  const step = src / dst;
  for (let t = 0; t < dst; t++) {
    start[t] = idx.length;
    if (dst >= src) {
      idx.push(Math.min(src - 1, Math.floor((t + 0.5) * step)));
      wgt.push(1);
      continue;
    }
    const a = t * step;
    const b = (t + 1) * step;
    for (let s = Math.floor(a); s < Math.ceil(b) && s < src; s++) {
      const overlap = Math.min(b, s + 1) - Math.max(a, s);
      if (overlap > 1e-9) { idx.push(s); wgt.push(overlap / step); }
    }
  }
  start[dst] = idx.length;
  return { idx: Int32Array.from(idx), wgt: Float32Array.from(wgt), start };
}

/** RGBA bytes (w x h) -> a planar CHW float32 model input at spec size: nearest neighbour on an
 *  upscaled axis, box average on a downscaled one, then (v / 255 - mean) / std per channel. */
export function prepareModelInput(rgba: ArrayLike<number>, w: number, h: number, spec: MatteModelInputSpec): Float32Array {
  const W = spec.width;
  const H = spec.height;
  const tx = axisTaps(w, W);
  const ty = axisTaps(h, H);
  const tmp = new Float32Array(h * W * 3);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < W; x++) {
      let r = 0, g = 0, b = 0;
      for (let k = tx.start[x]; k < tx.start[x + 1]; k++) {
        const o = (y * w + tx.idx[k]) * 4;
        const c = tx.wgt[k];
        r += rgba[o] * c; g += rgba[o + 1] * c; b += rgba[o + 2] * c;
      }
      const t = (y * W + x) * 3;
      tmp[t] = r; tmp[t + 1] = g; tmp[t + 2] = b;
    }
  }
  const plane = W * H;
  const out = new Float32Array(3 * plane);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      let r = 0, g = 0, b = 0;
      for (let k = ty.start[y]; k < ty.start[y + 1]; k++) {
        const t = (ty.idx[k] * W + x) * 3;
        const c = ty.wgt[k];
        r += tmp[t] * c; g += tmp[t + 1] * c; b += tmp[t + 2] * c;
      }
      const p = y * W + x;
      out[p] = (r / 255 - spec.mean[0]) / spec.std[0];
      out[plane + p] = (g / 255 - spec.mean[1]) / spec.std[1];
      out[2 * plane + p] = (b / 255 - spec.mean[2]) / spec.std[2];
    }
  }
  return out;
}

/** A model's raw output -> 0..1 foreground probability ('logits' through a sigmoid, else clamped). */
export function modelOutputToProbability(data: ArrayLike<number>, n: number, kind: 'probability' | 'logits'): Float32Array {
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const v = data[i];
    out[i] = kind === 'logits' ? 1 / (1 + Math.exp(-v)) : v < 0 ? 0 : v > 1 ? 1 : v;
  }
  return out;
}
export const DEFAULT_MATTE_MODEL: MatteModelId = 'person';

export function isMatteModelId(v: unknown): v is MatteModelId {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(MATTE_MODELS, v);
}

// ---------------------------------------------------------------- refine parameters

export interface MatteRefine {
  /** Temporal smoothing radius in source frames (0 = off, at most 4). */
  smoothing: number;
  /** 0..1: how strongly a pixel's own change between frames blocks temporal smoothing there
   *  (0 = a plain temporal average that ghosts moving edges, 1 = smooth only where the footage is still). */
  motionGuard: number;
  /** 0..1: guided-filter edge refine against the footage (0 = the upsampled model mask as is). */
  edgeRefine: number;
  /** Output pixels: positive chokes (shrinks the silhouette), negative spreads (grows it). -20..20. */
  choke: number;
  /** Output pixels of edge softening (box blur radius), 0..20. */
  feather: number;
  /** Matte levels: values at or below `black` -> 0, at or above `white` -> 1 (hardens a soft model edge). */
  black: number;
  white: number;
}

export const DEFAULT_MATTE_REFINE: MatteRefine = {
  smoothing: 2, motionGuard: 0.7, edgeRefine: 0.8, choke: 0, feather: 1, black: 0.15, white: 0.85,
};

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const finiteOr = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);

/** Clamp every field into range (unknown / non-finite -> the default). `white` is kept above `black`. */
export function sanitizeMatteRefine(p: Partial<MatteRefine> | null | undefined): MatteRefine {
  const d = DEFAULT_MATTE_REFINE;
  const o = p ?? {};
  const black = clamp(finiteOr(o.black, d.black), 0, 0.98);
  const white = clamp(finiteOr(o.white, d.white), black + 0.02, 1);
  return {
    smoothing: Math.round(clamp(finiteOr(o.smoothing, d.smoothing), 0, 4)),
    motionGuard: clamp(finiteOr(o.motionGuard, d.motionGuard), 0, 1),
    edgeRefine: clamp(finiteOr(o.edgeRefine, d.edgeRefine), 0, 1),
    choke: Math.round(clamp(finiteOr(o.choke, d.choke), -20, 20)),
    feather: Math.round(clamp(finiteOr(o.feather, d.feather), 0, 20)),
    black,
    white,
  };
}

// ---------------------------------------------------------------- bake plan

/** One bake segments at most this many source frames (the raw masks are held in memory for the
 *  temporal pass: ~150 KB a frame at the 512 px work size). */
export const MATTE_MAX_BAKE_FRAMES = 1800;
/** The matte asset spans the source from its first frame; this caps the black lead-in. */
export const MATTE_MAX_ASSET_FRAMES = 54000;

export interface MatteSourceInfo {
  /** Decoder frame count + rate of the source asset (videoDecoderPool.getMetadata). */
  frameCount: number;
  fps: number;
  /** DISPLAY size (container rotation applied). */
  width: number;
  height: number;
}

export interface MatteBakeOptions {
  /** Longest side of the encoded matte (default 1920; the source size when smaller). */
  maxSize?: number;
  /** Longest side of the stored raw masks + temporal pass (default 512). */
  workSize?: number;
  /** Longest side of the frame handed to the model (default 1024; the model resizes it again). */
  inferSize?: number;
}

export interface MatteBakePlan {
  fps: number;
  /** Source frames [startFrame, endFrame] are segmented (inclusive). */
  startFrame: number;
  endFrame: number;
  bakedFrames: number;
  /** Frames in the matte asset: endFrame + 1, plus one closing black frame when the source goes on. */
  totalFrames: number;
  outWidth: number;
  outHeight: number;
  workWidth: number;
  workHeight: number;
  inferWidth: number;
  inferHeight: number;
  motionWidth: number;
  motionHeight: number;
  /** Guided filter radius (output px) and the subsampling of its fast variant. */
  gfRadius: number;
  gfSubsample: number;
  bitrate: number;
  /** Every Nth matte frame is a key frame (2 s). */
  keyInterval: number;
}

const evenFloor = (v: number): number => Math.max(2, Math.floor(v / 2) * 2);

function fitLong(w: number, h: number, long: number): { w: number; h: number } {
  const s = Math.min(1, long / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)) };
}

/**
 * Plan a bake of source frames [startFrame, endFrame] (clamped into the source, swapped when reversed).
 * Throws a readable Error for an unusable source or a range over MATTE_MAX_BAKE_FRAMES.
 */
export function planMatteBake(src: MatteSourceInfo, range: { startFrame: number; endFrame: number }, opts: MatteBakeOptions = {}): MatteBakePlan {
  const frameCount = Math.floor(finiteOr(src.frameCount, 0));
  const fps = finiteOr(src.fps, 0);
  if (frameCount < 1 || !(fps > 0)) throw new Error('the source video has no decodable frames (frame count or rate unknown)');
  if (!(src.width >= 16 && src.height >= 16)) throw new Error(`the source video is too small to matte (${src.width}x${src.height}; at least 16x16)`);
  let a = Math.round(finiteOr(range.startFrame, 0));
  let b = Math.round(finiteOr(range.endFrame, frameCount - 1));
  if (a > b) [a, b] = [b, a];
  const startFrame = clamp(a, 0, frameCount - 1);
  const endFrame = clamp(b, 0, frameCount - 1);
  const bakedFrames = endFrame - startFrame + 1;
  if (bakedFrames > MATTE_MAX_BAKE_FRAMES) {
    throw new Error(`a silhouette matte bakes at most ${MATTE_MAX_BAKE_FRAMES} source frames at once (${bakedFrames} asked): bake a shorter range`);
  }
  const totalFrames = endFrame + 1 + (endFrame < frameCount - 1 ? 1 : 0);
  if (totalFrames > MATTE_MAX_ASSET_FRAMES) {
    throw new Error(`the matte starts ${startFrame} frames into the source; at most ${MATTE_MAX_ASSET_FRAMES} frames are supported (trim the source first)`);
  }

  const maxSize = clamp(Math.round(finiteOr(opts.maxSize, 1920)), 16, 4096);
  const out = fitLong(src.width, src.height, maxSize);
  const outWidth = Math.max(16, evenFloor(out.w));
  const outHeight = Math.max(16, evenFloor(out.h));
  const outLong = Math.max(outWidth, outHeight);
  const workLong = Math.min(clamp(Math.round(finiteOr(opts.workSize, 512)), 64, 2048), outLong);
  const work = fitLong(outWidth, outHeight, workLong);
  const infer = fitLong(src.width, src.height, clamp(Math.round(finiteOr(opts.inferSize, 1024)), 64, 2048));
  const motion = fitLong(outWidth, outHeight, Math.min(128, outLong));
  const ratio = outLong / Math.max(work.w, work.h);
  // The fast guided filter solves its coefficients on the mask's own grid (output / work), which is where the
  // matte's information lives; the edge detail comes back from the full-size guide in q = a . I + b.
  const gfSubsample = Math.max(1, Math.round(ratio));
  const gfRadius = Math.max(2, Math.round(2 * ratio + 1));
  const bitrate = clamp(Math.round(outWidth * outHeight * fps * 0.1), 500_000, 12_000_000);
  const keyInterval = Math.max(1, Math.round(fps * 2));
  return {
    fps, startFrame, endFrame, bakedFrames, totalFrames,
    outWidth, outHeight, workWidth: work.w, workHeight: work.h,
    inferWidth: infer.w, inferHeight: infer.h, motionWidth: motion.w, motionHeight: motion.h,
    gfRadius, gfSubsample, bitrate, keyInterval,
  };
}

/** What asset frame k holds: a refined matte of source frame k, or black (outside the baked range). */
export function matteFrameKind(plan: Pick<MatteBakePlan, 'startFrame' | 'endFrame'>, k: number): 'matte' | 'black' {
  return k >= plan.startFrame && k <= plan.endFrame ? 'matte' : 'black';
}

/** The [first, last] source frame a set of resolved source-frame indices covers (the bake range a clip
 *  needs), or null for an empty list. */
export function sourceFrameSpan(frames: Iterable<number>): { startFrame: number; endFrame: number } | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const f of frames) {
    if (!Number.isFinite(f)) continue;
    if (f < lo) lo = f;
    if (f > hi) hi = f;
  }
  return lo <= hi ? { startFrame: Math.floor(lo), endFrame: Math.floor(hi) } : null;
}

// ---------------------------------------------------------------- image primitives

/** Box mean of one channel with replicated edges, O(1) per pixel (separable prefix sums). Radius 0 =
 *  a copy. Returns a NEW array. */
export function boxMean(src: ArrayLike<number>, w: number, h: number, radius: number): Float32Array {
  const r = Math.max(0, Math.round(radius));
  const out = new Float32Array(w * h);
  if (r === 0) { for (let i = 0; i < w * h; i++) out[i] = src[i]; return out; }
  const win = 2 * r + 1;
  const tmp = new Float32Array(w * h);
  const pre = new Float64Array(Math.max(w, h) + 1);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    pre[0] = 0;
    for (let x = 0; x < w; x++) pre[x + 1] = pre[x] + src[row + x];
    const first = src[row];
    const last = src[row + w - 1];
    for (let x = 0; x < w; x++) {
      const lo = x - r;
      const hi = x + r;
      let s = pre[Math.min(hi, w - 1) + 1] - pre[Math.max(lo, 0)];
      if (lo < 0) s += -lo * first;
      if (hi > w - 1) s += (hi - (w - 1)) * last;
      tmp[row + x] = s / win;
    }
  }
  for (let x = 0; x < w; x++) {
    pre[0] = 0;
    for (let y = 0; y < h; y++) pre[y + 1] = pre[y] + tmp[y * w + x];
    const first = tmp[x];
    const last = tmp[(h - 1) * w + x];
    for (let y = 0; y < h; y++) {
      const lo = y - r;
      const hi = y + r;
      let s = pre[Math.min(hi, h - 1) + 1] - pre[Math.max(lo, 0)];
      if (lo < 0) s += -lo * first;
      if (hi > h - 1) s += (hi - (h - 1)) * last;
      out[y * w + x] = s / win;
    }
  }
  return out;
}

/** Bilinear resample of one channel (pixel centres aligned, edges clamped). */
export function resampleBilinear(src: ArrayLike<number>, sw: number, sh: number, dw: number, dh: number): Float32Array {
  const out = new Float32Array(dw * dh);
  if (sw === dw && sh === dh) { for (let i = 0; i < dw * dh; i++) out[i] = src[i]; return out; }
  const x0s = new Int32Array(dw);
  const x1s = new Int32Array(dw);
  const fxs = new Float32Array(dw);
  for (let x = 0; x < dw; x++) {
    const u = clamp(((x + 0.5) * sw) / dw - 0.5, 0, sw - 1);
    const x0 = Math.floor(u);
    x0s[x] = x0; x1s[x] = Math.min(sw - 1, x0 + 1); fxs[x] = u - x0;
  }
  for (let y = 0; y < dh; y++) {
    const v = clamp(((y + 0.5) * sh) / dh - 0.5, 0, sh - 1);
    const y0 = Math.floor(v);
    const y1 = Math.min(sh - 1, y0 + 1);
    const fy = v - y0;
    const r0 = y0 * sw;
    const r1 = y1 * sw;
    for (let x = 0; x < dw; x++) {
      const fx = fxs[x];
      const a = src[r0 + x0s[x]] + (src[r0 + x1s[x]] - src[r0 + x0s[x]]) * fx;
      const b = src[r1 + x0s[x]] + (src[r1 + x1s[x]] - src[r1 + x0s[x]]) * fx;
      out[y * dw + x] = a + (b - a) * fy;
    }
  }
  return out;
}

/** Rec.709 luma (0..255) of an RGBA buffer, then a radius-1 box mean (the noise floor of the motion guard). */
export function motionLuma(rgba: ArrayLike<number>, w: number, h: number): Uint8Array {
  const l = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) l[i] = 0.2126 * rgba[i * 4] + 0.7152 * rgba[i * 4 + 1] + 0.0722 * rgba[i * 4 + 2];
  const b = boxMean(l, w, h, 1);
  const out = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = Math.round(clamp(b[i], 0, 255));
  return out;
}

// ---------------------------------------------------------------- temporal smoothing

/** The motion-guard tolerance (luma 0..1) for a guard strength: 0.5 (almost no guard) .. 0.04. */
export function motionTolerance(motionGuard: number): number {
  const g = clamp(motionGuard, 0, 1);
  return 0.04 + 0.46 * (1 - g) * (1 - g);
}

/**
 * The temporally smoothed mask of bake frame i (0..1, work size): a Gaussian-in-time weighted average of
 * masks[i - r .. i + r] (clipped to the baked range), each neighbour's weight at a pixel scaled by
 * exp(-(dL / tol)^2) where dL is the change of the footage's (blurred) luma at that pixel between the
 * neighbour and frame i. Frame i itself always has weight 1, so a lone frame is returned unchanged.
 */
export function temporalSmoothAt(
  masks: readonly ArrayLike<number>[],
  motion: readonly ArrayLike<number>[] | null,
  i: number,
  workW: number,
  workH: number,
  motionW: number,
  motionH: number,
  radius: number,
  motionGuard: number,
): Float32Array {
  const n = masks.length;
  const N = workW * workH;
  const out = new Float32Array(N);
  const r = Math.max(0, Math.min(4, Math.round(radius)));
  const lo = Math.max(0, i - r);
  const hi = Math.min(n - 1, i + r);
  const centre = masks[i];
  if (r === 0 || lo === hi) {
    for (let p = 0; p < N; p++) out[p] = centre[p] / 255;
    return out;
  }
  const sigma = (r + 1) / 2;
  const tol = motionTolerance(motionGuard);
  const useMotion = !!motion && motionGuard > 0 && motionW > 0 && motionH > 0;
  const mx = new Int32Array(workW);
  const my = new Int32Array(workH);
  if (useMotion) {
    for (let x = 0; x < workW; x++) mx[x] = Math.min(motionW - 1, Math.floor((x * motionW) / workW));
    for (let y = 0; y < workH; y++) my[y] = Math.min(motionH - 1, Math.floor((y * motionH) / workH));
  }
  const wsum = new Float32Array(N);
  const mw = new Float32Array(useMotion ? motionW * motionH : 0);
  for (let k = lo; k <= hi; k++) {
    const g = Math.exp(-((k - i) * (k - i)) / (2 * sigma * sigma));
    const m = masks[k];
    if (k === i || !useMotion) {
      // One weight for the whole frame (the centre frame, or no motion guard).
      const wgt = k === i ? 1 : g;
      for (let p = 0; p < N; p++) { out[p] += wgt * m[p]; wsum[p] += wgt; }
      continue;
    }
    const a = motion![k];
    const c = motion![i];
    for (let q = 0; q < mw.length; q++) {
      const d = (a[q] - c[q]) / 255 / tol;
      mw[q] = g * Math.exp(-d * d);
    }
    for (let y = 0; y < workH; y++) {
      const row = y * workW;
      const mrow = my[y] * motionW;
      for (let x = 0; x < workW; x++) {
        const wgt = mw[mrow + mx[x]];
        out[row + x] += wgt * m[row + x];
        wsum[row + x] += wgt;
      }
    }
  }
  for (let p = 0; p < N; p++) out[p] = out[p] / (255 * wsum[p]);
  return out;
}

// ---------------------------------------------------------------- guided filter

/**
 * Colour guided filter (He, Sun, Tang 2010), fast variant: the linear coefficients are solved on an
 * s x s box-downsampled grid (radius / s) and bilinearly upsampled, then q = a . I + b at full size.
 * guide = RGBA bytes (w x h), p = the input matte (w x h, 0..1). Not clamped.
 */
export function guidedFilterRGB(
  guide: ArrayLike<number>, p: ArrayLike<number>, w: number, h: number, radius: number, eps: number, subsample = 1,
): Float32Array {
  const s = Math.max(1, Math.floor(subsample));
  const wl = Math.ceil(w / s);
  const hl = Math.ceil(h / s);
  const L = wl * hl;
  const R = new Float32Array(L), G = new Float32Array(L), B = new Float32Array(L), P = new Float32Array(L);
  const cnt = new Float32Array(L);
  for (let y = 0; y < h; y++) {
    const ly = Math.floor(y / s) * wl;
    for (let x = 0; x < w; x++) {
      const j = ly + Math.floor(x / s);
      const o = (y * w + x) * 4;
      R[j] += guide[o] / 255; G[j] += guide[o + 1] / 255; B[j] += guide[o + 2] / 255; P[j] += p[y * w + x];
      cnt[j] += 1;
    }
  }
  for (let j = 0; j < L; j++) { const c = cnt[j]; R[j] /= c; G[j] /= c; B[j] /= c; P[j] /= c; }
  const r = Math.max(1, Math.round(radius / s));
  const prod = (a: Float32Array, b: Float32Array): Float32Array => { const o = new Float32Array(L); for (let j = 0; j < L; j++) o[j] = a[j] * b[j]; return o; };
  const mR = boxMean(R, wl, hl, r), mG = boxMean(G, wl, hl, r), mB = boxMean(B, wl, hl, r), mP = boxMean(P, wl, hl, r);
  const mRR = boxMean(prod(R, R), wl, hl, r), mRG = boxMean(prod(R, G), wl, hl, r), mRB = boxMean(prod(R, B), wl, hl, r);
  const mGG = boxMean(prod(G, G), wl, hl, r), mGB = boxMean(prod(G, B), wl, hl, r), mBB = boxMean(prod(B, B), wl, hl, r);
  const mRP = boxMean(prod(R, P), wl, hl, r), mGP = boxMean(prod(G, P), wl, hl, r), mBP = boxMean(prod(B, P), wl, hl, r);
  const aR = new Float32Array(L), aG = new Float32Array(L), aB = new Float32Array(L), bb = new Float32Array(L);
  for (let j = 0; j < L; j++) {
    const a11 = mRR[j] - mR[j] * mR[j] + eps;
    const a12 = mRG[j] - mR[j] * mG[j];
    const a13 = mRB[j] - mR[j] * mB[j];
    const a22 = mGG[j] - mG[j] * mG[j] + eps;
    const a23 = mGB[j] - mG[j] * mB[j];
    const a33 = mBB[j] - mB[j] * mB[j] + eps;
    const cR = mRP[j] - mR[j] * mP[j];
    const cG = mGP[j] - mG[j] * mP[j];
    const cB = mBP[j] - mB[j] * mP[j];
    const c11 = a22 * a33 - a23 * a23;
    const c12 = a13 * a23 - a12 * a33;
    const c13 = a12 * a23 - a13 * a22;
    const c22 = a11 * a33 - a13 * a13;
    const c23 = a12 * a13 - a11 * a23;
    const c33 = a11 * a22 - a12 * a12;
    const det = a11 * c11 + a12 * c12 + a13 * c13;
    const inv = det !== 0 && Number.isFinite(det) ? 1 / det : 0;
    const xR = (c11 * cR + c12 * cG + c13 * cB) * inv;
    const xG = (c12 * cR + c22 * cG + c23 * cB) * inv;
    const xB = (c13 * cR + c23 * cG + c33 * cB) * inv;
    aR[j] = xR; aG[j] = xG; aB[j] = xB;
    bb[j] = mP[j] - xR * mR[j] - xG * mG[j] - xB * mB[j];
  }
  let AR = boxMean(aR, wl, hl, r), AG = boxMean(aG, wl, hl, r), AB = boxMean(aB, wl, hl, r), BB = boxMean(bb, wl, hl, r);
  if (s > 1) {
    // The low-res cell j covers full-res pixels [j*s, (j+1)*s): resample on that grid (the last cell may be partial).
    AR = resampleBilinear(AR, wl, hl, wl * s, hl * s); AG = resampleBilinear(AG, wl, hl, wl * s, hl * s);
    AB = resampleBilinear(AB, wl, hl, wl * s, hl * s); BB = resampleBilinear(BB, wl, hl, wl * s, hl * s);
  }
  const stride = s > 1 ? wl * s : w;
  const q = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const o = (y * w + x) * 4;
      const c = y * stride + x;
      q[y * w + x] = (AR[c] * guide[o] + AG[c] * guide[o + 1] + AB[c] * guide[o + 2]) / 255 + BB[c];
    }
  }
  return q;
}

// ---------------------------------------------------------------- per-frame refine

/** Guided-filter regulariser (the guide is 0..1 RGB): small = follow the footage edges closely. */
export const MATTE_GF_EPS = 4e-4;

export interface RefineFrameInput {
  /** Smoothed mask, 0..1, work size. */
  mask: ArrayLike<number>;
  workW: number;
  workH: number;
  /** The source frame at the output size (RGBA bytes), or null to skip the edge refine. */
  guide: ArrayLike<number> | null;
  outW: number;
  outH: number;
  refine: MatteRefine;
  gfRadius: number;
  gfSubsample: number;
}

/** One output matte frame (0..255 grey, out size): upsample, edge refine, levels, choke, feather. */
export function refineMatteFrame(f: RefineFrameInput): Uint8Array {
  const { outW, outH, refine } = f;
  let m = resampleBilinear(f.mask, f.workW, f.workH, outW, outH);
  if (f.guide && refine.edgeRefine > 0) {
    const q = guidedFilterRGB(f.guide, m, outW, outH, f.gfRadius, MATTE_GF_EPS, f.gfSubsample);
    const t = refine.edgeRefine;
    for (let i = 0; i < m.length; i++) m[i] += (q[i] - m[i]) * t;
  }
  const span = refine.white - refine.black;
  for (let i = 0; i < m.length; i++) m[i] = clamp((m[i] - refine.black) / span, 0, 1);
  if (refine.choke !== 0) m = chokeMatte(m, outW, outH, refine.choke);
  if (refine.feather > 0) m = boxMean(m, outW, outH, refine.feather);
  const out = new Uint8Array(outW * outH);
  for (let i = 0; i < out.length; i++) out[i] = Math.round(clamp(m[i], 0, 1) * 255);
  return out;
}

/** Limited-range I420 of a grey matte: Y = 16 + 219 x g / 255, U = V = 128. w and h must be even. */
export function grayToI420(gray: ArrayLike<number>, w: number, h: number): Uint8Array {
  const ySize = w * h;
  const cSize = (w / 2) * (h / 2);
  const out = new Uint8Array(ySize + 2 * cSize);
  for (let i = 0; i < ySize; i++) out[i] = 16 + Math.round((219 * gray[i]) / 255);
  out.fill(128, ySize);
  return out;
}

/** Decoded limited-range luma byte -> matte 0..1 (the inverse of grayToI420's Y). */
export function i420LumaToMatte(y: number): number {
  return clamp((y - 16) / 219, 0, 1);
}

// ---------------------------------------------------------------- stats

export interface MatteFrameStats { coverage: number; peak: number }

/** Mean coverage (0..1) and peak of a grey matte frame; a frame with peak < 0.5 found no subject. */
export function matteFrameStats(gray: ArrayLike<number>): MatteFrameStats {
  let s = 0;
  let peak = 0;
  for (let i = 0; i < gray.length; i++) { s += gray[i]; if (gray[i] > peak) peak = gray[i]; }
  return { coverage: gray.length ? s / gray.length / 255 : 0, peak: peak / 255 };
}

/** Intersection over union of two mattes thresholded at thrA / thrB (1 when both are empty). */
export function matteIoU(a: ArrayLike<number>, b: ArrayLike<number>, thrA = 128, thrB = 128): number {
  let inter = 0;
  let uni = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a[i] >= thrA;
    const y = b[i] >= thrB;
    if (x && y) inter++;
    if (x || y) uni++;
  }
  return uni === 0 ? 1 : inter / uni;
}

// ---------------------------------------------------------------- the matte layer

export type MatteApplyMode = 'trackMatte' | 'layer' | 'none';

export function isMatteApplyMode(v: unknown): v is MatteApplyMode {
  return v === 'trackMatte' || v === 'layer' || v === 'none';
}

/**
 * The matte video layer for `source` (already deep-cloned by the caller with fresh property ids): the
 * same timing (in / out, startOffset, speed, reverse, freeze, Time Remap) and the same source fps /
 * duration / size, so it shows the matte of the frame the source shows at every comp frame, and the
 * same transform, parent, 3D switch, corner pin and motion blur, so it lies exactly on the footage.
 * The looks (masks, effects, filters, glow / shadow / blur, animated overrides, blend, its own track
 * matte, opacity) are dropped, frame blending is off (the matte shows the frame the source blends FROM),
 * and it is muted. trackId is cleared for the store to place it.
 */
const MATTE_DROPPED_FIELDS = ['trackMatte', 'effects', 'filters', 'masks', 'refineEdge', 'shadow', 'glow', 'blur', 'animProps', 'effectsEnabled'] as const;
// The matte is frame-aligned with the SOURCE asset, so a flow bake (B98) of the clip does not apply to it.
const MATTE_DROPPED_VIDEO_FIELDS = ['frameBlend', 'retimeInterp', 'volume', 'flowBake'] as const;

export function toMatteLayer(clone: VideoLayer, matteAssetId: string, id: string, name: string): VideoLayer {
  const out: VideoLayer = {
    ...clone,
    id,
    name,
    trackId: null,
    visible: true,
    locked: false,
    blendMode: 'normal',
    transform: { ...clone.transform, opacity: { ...clone.transform.opacity, defaultValue: 1, keyframes: [] } },
    video: { ...clone.video, assetId: matteAssetId, muted: true },
  };
  for (const k of MATTE_DROPPED_FIELDS) delete out[k];
  for (const k of MATTE_DROPPED_VIDEO_FIELDS) delete out.video[k];
  return out;
}
