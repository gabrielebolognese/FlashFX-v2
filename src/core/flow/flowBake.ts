// B98: optical-flow slow motion as a BAKE. Source frames N..M of a video asset are interpolated factor x (dense
// flow + occlusion-aware synthesis, denseFlow.ts / frameInterp.ts, in a worker) into a new video asset: asset
// frame k shows source position N + k / factor, so asset frames k = j * factor are the source frames themselves
// and the frames between are real in-betweens. The video layer keeps a reference (`video.flowBake`); wherever the
// clip's source position (constant speed or Time Remap) falls inside N..M the resolver draws the bake asset at
// the matching frame instead of the source, in preview, render_frame and export alike (one resolveFrame).
//
// Pure leaf module (no interpolation / engine imports): the resolver and the harness both import it.

import type { VideoFlowBake } from '../types';

export type FlowQuality = 'draft' | 'standard' | 'high';

export const FLOW_QUALITIES: FlowQuality[] = ['draft', 'standard', 'high'];
/** Longest side of the grid the flow is estimated on (the frames themselves are interpolated at full size). */
export const FLOW_QUALITY_SIZE: Record<FlowQuality, number> = { draft: 360, standard: 640, high: 1280 };
export const DEFAULT_FLOW_QUALITY: FlowQuality = 'standard';

export const FLOW_MIN_FACTOR = 2;
export const FLOW_MAX_FACTOR = 16;
export const DEFAULT_FLOW_FACTOR = 4;
/** Source frames one bake may span, and frames one bake asset may hold. */
export const FLOW_MAX_BAKE_SOURCE_FRAMES = 600;
export const FLOW_MAX_BAKE_ASSET_FRAMES = 6000;
/** Longest side of the encoded bake (frames above this are scaled down; the layer draws it at its own size). */
export const FLOW_MAX_OUTPUT_SIZE = 2048;

export function isFlowQuality(v: unknown): v is FlowQuality {
  return typeof v === 'string' && (FLOW_QUALITIES as string[]).includes(v);
}

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const finiteOr = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const evenFloor = (v: number): number => Math.max(2, Math.floor(v / 2) * 2);

function fitLong(w: number, h: number, long: number): { w: number; h: number } {
  const s = Math.min(1, long / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * s)), h: Math.max(1, Math.round(h * s)) };
}

export interface FlowSourceInfo {
  frameCount: number;
  fps: number;
  /** Display (upright) size. */
  width: number;
  height: number;
}

export interface FlowBakeOptions {
  factor?: number;
  quality?: FlowQuality;
  /** Longest side of the encoded bake (default FLOW_MAX_OUTPUT_SIZE). */
  maxSize?: number;
}

export interface FlowBakePlan {
  /** Encode rate of the asset = the source rate, so the asset played on its own IS the factor x slow motion. */
  fps: number;
  startFrame: number;
  endFrame: number;
  pairs: number;
  factor: number;
  quality: FlowQuality;
  /** pairs * factor + 1 (the last source frame closes the range). */
  totalFrames: number;
  outWidth: number;
  outHeight: number;
  flowWidth: number;
  flowHeight: number;
  bitrate: number;
  keyInterval: number;
}

/**
 * Plan a bake of source frames [startFrame, endFrame] (clamped into the source, swapped when reversed). Throws a
 * readable Error for an unusable source, a single-frame range or a range over the caps.
 */
export function planFlowBake(src: FlowSourceInfo, range: { startFrame: number; endFrame: number }, opts: FlowBakeOptions = {}): FlowBakePlan {
  const frameCount = Math.floor(finiteOr(src.frameCount, 0));
  const fps = finiteOr(src.fps, 0);
  if (frameCount < 2 || !(fps > 0)) throw new Error('the source video has fewer than 2 decodable frames (frame count or rate unknown)');
  if (!(src.width >= 16 && src.height >= 16)) throw new Error(`the source video is too small (${src.width}x${src.height}; at least 16x16)`);
  let a = Math.round(finiteOr(range.startFrame, 0));
  let b = Math.round(finiteOr(range.endFrame, frameCount - 1));
  if (a > b) [a, b] = [b, a];
  const startFrame = clamp(a, 0, frameCount - 1);
  const endFrame = clamp(b, 0, frameCount - 1);
  if (endFrame <= startFrame) throw new Error(`the range needs at least 2 source frames (got ${startFrame}..${endFrame})`);
  const span = endFrame - startFrame + 1;
  if (span > FLOW_MAX_BAKE_SOURCE_FRAMES) throw new Error(`a flow bake spans at most ${FLOW_MAX_BAKE_SOURCE_FRAMES} source frames (${span} asked): bake a shorter range`);
  const factor = clamp(Math.round(finiteOr(opts.factor, DEFAULT_FLOW_FACTOR)), FLOW_MIN_FACTOR, FLOW_MAX_FACTOR);
  const pairs = endFrame - startFrame;
  const totalFrames = pairs * factor + 1;
  if (totalFrames > FLOW_MAX_BAKE_ASSET_FRAMES) throw new Error(`${pairs} frame pairs x ${factor} = ${totalFrames} frames is over the ${FLOW_MAX_BAKE_ASSET_FRAMES}-frame limit: lower the factor or shorten the range`);
  const quality = isFlowQuality(opts.quality) ? opts.quality : DEFAULT_FLOW_QUALITY;
  const maxSize = clamp(Math.round(finiteOr(opts.maxSize, FLOW_MAX_OUTPUT_SIZE)), 16, 4096);
  const out = fitLong(src.width, src.height, maxSize);
  const outWidth = Math.max(16, evenFloor(out.w));
  const outHeight = Math.max(16, evenFloor(out.h));
  const flow = fitLong(outWidth, outHeight, FLOW_QUALITY_SIZE[quality]);
  // Visually lossless for re-encoded footage: about 0.3 bits per pixel, kept within what every encoder accepts.
  const bitrate = clamp(Math.round(outWidth * outHeight * fps * 0.3), 1_000_000, 40_000_000);
  const keyInterval = Math.max(1, Math.round(fps));
  return {
    fps, startFrame, endFrame, pairs, factor, quality, totalFrames,
    outWidth, outHeight, flowWidth: flow.w, flowHeight: flow.h, bitrate, keyInterval,
  };
}

/** What bake frame k shows: source frame `a` (k on a source frame: t = 0) or the in-between at t of the pair a..a+1. */
export function bakeFrameSource(plan: Pick<FlowBakePlan, 'startFrame' | 'factor' | 'pairs'>, k: number): { a: number; t: number } {
  const kk = clamp(Math.round(k), 0, plan.pairs * plan.factor);
  const j = Math.floor(kk / plan.factor);
  const i = kk - j * plan.factor;
  if (j >= plan.pairs) return { a: plan.startFrame + plan.pairs, t: 0 };
  return { a: plan.startFrame + j, t: i / plan.factor };
}

/** Float slack on bake positions (source positions come from seconds x fps, e.g. 0.2 x 5 = 0.9999999). */
const POS_EPS = 1e-6;

/** The bake timeline position (fractional bake frame) of a fractional source position, or null outside the bake. */
export function flowBakePosition(bake: Pick<VideoFlowBake, 'startFrame' | 'endFrame' | 'factor'>, sourcePos: number): number | null {
  if (!Number.isFinite(sourcePos) || !(bake.factor >= 1) || !(bake.endFrame > bake.startFrame)) return null;
  const last = (bake.endFrame - bake.startFrame) * bake.factor;
  const pos = (sourcePos - bake.startFrame) * bake.factor;
  if (pos < -POS_EPS || pos > last + POS_EPS) return null;
  return clamp(pos, 0, last);
}

/**
 * The bake frame(s) a clip shows at a fractional source position: frame A (the latest bake frame at or before
 * the position, like the source path's floor), and with frame blending the next bake frame + the mix toward it.
 * Null = outside the bake (the source path draws as before).
 */
export function flowBakeFrames(bake: Pick<VideoFlowBake, 'startFrame' | 'endFrame' | 'factor'>, sourcePos: number, frameBlend: boolean): { frameA: number; frameB?: number; mix?: number } | null {
  const pos = flowBakePosition(bake, sourcePos);
  if (pos == null) return null;
  const last = (bake.endFrame - bake.startFrame) * bake.factor;
  const frameA = Math.min(last, Math.floor(pos + POS_EPS));
  if (!frameBlend || frameA >= last) return { frameA };
  const mix = pos - frameA;
  return mix > 1e-4 ? { frameA, frameB: frameA + 1, mix } : { frameA };
}

/**
 * Auto factor: enough in-betweens that the slowest stretch of the clip gets a new frame on every comp frame.
 * `steps` = the source-frame advance per comp frame over the range (|position(f + 1) - position(f)|).
 */
export function autoFlowFactor(steps: readonly number[]): number {
  let slow = Infinity;
  for (const s of steps) if (Number.isFinite(s) && s > 1e-6 && s < slow) slow = s;
  if (!Number.isFinite(slow) || slow >= 1) return DEFAULT_FLOW_FACTOR;
  return clamp(Math.ceil(1 / slow - 1e-6), FLOW_MIN_FACTOR, FLOW_MAX_FACTOR);
}

/** Validate a persisted / agent-supplied bake reference; undefined for anything unusable. */
export function sanitizeFlowBake(v: unknown): VideoFlowBake | undefined {
  if (!v || typeof v !== 'object') return undefined;
  const o = v as Record<string, unknown>;
  if (typeof o.assetId !== 'string' || !o.assetId) return undefined;
  const start = finiteOr(o.startFrame, NaN);
  const end = finiteOr(o.endFrame, NaN);
  const factor = finiteOr(o.factor, NaN);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start) return undefined;
  if (!Number.isInteger(factor) || factor < FLOW_MIN_FACTOR || factor > FLOW_MAX_FACTOR) return undefined;
  const out: VideoFlowBake = { assetId: o.assetId, startFrame: start, endFrame: end, factor };
  if (isFlowQuality(o.quality)) out.quality = o.quality;
  return out;
}

/** RGBA (straight, 8-bit) to limited-range BT.709 I420 (what the bake encodes and tags), chroma averaged 2x2. */
export function rgbaToI420(rgba: ArrayLike<number>, w: number, h: number): Uint8Array {
  const cw = w >> 1;
  const ch = h >> 1;
  const out = new Uint8Array(w * h + 2 * cw * ch);
  const U = w * h;
  const V = U + cw * ch;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 4;
      const yl = 0.2126 * rgba[p] + 0.7152 * rgba[p + 1] + 0.0722 * rgba[p + 2];
      out[y * w + x] = Math.round(16 + (219 * yl) / 255);
    }
  }
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      for (let dy = 0; dy < 2; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          const p = ((2 * y + dy) * w + 2 * x + dx) * 4;
          r += rgba[p];
          g += rgba[p + 1];
          b += rgba[p + 2];
        }
      }
      r /= 4; g /= 4; b /= 4;
      const yl = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      // Cb = (B - Y) / 1.8556, Cr = (R - Y) / 1.5748 (BT.709), scaled to 224 levels around 128.
      out[U + y * cw + x] = Math.round(clamp(128 + (224 * (b - yl)) / (1.8556 * 255), 16, 240));
      out[V + y * cw + x] = Math.round(clamp(128 + (224 * (r - yl)) / (1.5748 * 255), 16, 240));
    }
  }
  return out;
}

/** The inverse (for the harness): limited-range BT.709 Y / Cb / Cr to RGB 0..255. */
export function bt709ToRgb(y: number, cb: number, cr: number): [number, number, number] {
  const yl = ((y - 16) * 255) / 219;
  const pb = ((cb - 128) * 255) / 224;
  const pr = ((cr - 128) * 255) / 224;
  const r = yl + 1.5748 * pr;
  const b = yl + 1.8556 * pb;
  const g = (yl - 0.2126 * r - 0.0722 * b) / 0.7152;
  return [clamp(r, 0, 255), clamp(g, 0, 255), clamp(b, 0, 255)];
}
