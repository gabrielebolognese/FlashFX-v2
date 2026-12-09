// B93: video audio that follows the PICTURE's source time. The picture maps a comp frame to a source time
// with core/timeRemap.ts (constant speed + startOffset in comp frames, reverse, freeze, animated Time
// Remap); preview and export used to play a video's audio from `startOffset / sourceFrameRate` at the
// clip's speed and ignored reverse / freeze / remap, so a retimed clip's sound drifted off its picture.
//
// videoAudioPlan turns a clip's timing into piecewise-linear segments (comp seconds -> source seconds,
// with a rate that may be negative = backwards, 0 = frozen, or change every frame = a remap curve), built
// from the SAME linearSourceSeconds the picture uses. Three modes:
//  - 'silent':   a frozen clip (a still picture plays no sound, as in After Effects) or a non-positive speed.
//  - 'native':   one forward segment at a constant rate in [0.25, 4]: played by an AudioBufferSourceNode /
//                the hidden <video> at that playbackRate from srcStart (a resample: pitch follows speed).
//  - 'rendered': reverse or Time Remap (or a constant speed outside [0.25, 4]): renderPlanAudio resamples
//                the source along the segments into a buffer that starts at the clip start and plays at 1x.
// Pure, plain numbers only (the caller samples any remap curve with the real evaluator), node-harnessable.

import { linearSourceSeconds } from '../timeRemap';

/** One piecewise-linear piece: comp time [compStart, compEnd) plays source time srcStart + (t - compStart) * rate. Seconds. */
export interface AudioSegment {
  compStart: number;
  compEnd: number;
  srcStart: number;
  rate: number;
}

export type VideoAudioMode = 'silent' | 'native' | 'rendered';

export interface VideoAudioPlan {
  mode: VideoAudioMode;
  segments: AudioSegment[];
  /** Clip span in comp seconds. */
  clipStart: number;
  clipEnd: number;
}

export interface VideoAudioTiming {
  /** Comp frames. */
  inPoint: number;
  outPoint: number;
  compFps: number;
  /** video.startOffset (comp frames, scaled by playbackRate like the picture). */
  startOffset: number;
  playbackRate: number;
  reversed?: boolean;
  /** freezeSourceFrame is set (and there is no remap). */
  frozen?: boolean;
  /** Time Remap: the curve's source seconds at every comp frame inPoint..outPoint inclusive. */
  remapSamples?: number[];
}

/** The native (AudioBufferSourceNode / <video>) rate range; outside it a clip is rendered. */
export const NATIVE_RATE_MIN = 0.25;
export const NATIVE_RATE_MAX = 4;
/** Below this |rate| a piece is treated as a freeze (silent); above MAX it is a cut (a hold jump in a remap). */
export const MIN_AUDIBLE_RATE = 1 / 64;
export const MAX_AUDIBLE_RATE = 8;
/** Fade length around a cut / freeze inside a rendered clip. */
export const DECLICK_SEC = 0.003;

/** Build the plan. Mirrors resolveVideoLayer's branches (freeze without remap, remap, linear). */
export function videoAudioPlan(t: VideoAudioTiming): VideoAudioPlan {
  const fps = t.compFps > 0 ? t.compFps : 30;
  const clipStart = t.inPoint / fps;
  const clipEnd = t.outPoint / fps;
  const empty = (mode: VideoAudioMode): VideoAudioPlan => ({ mode, segments: [], clipStart, clipEnd });
  if (!(t.outPoint > t.inPoint)) return empty('silent');
  if (t.remapSamples && t.remapSamples.length >= 2) {
    const segs: AudioSegment[] = [];
    const n = Math.min(t.outPoint - t.inPoint, t.remapSamples.length - 1);
    for (let i = 0; i < n; i++) {
      const s0 = t.remapSamples[i];
      const s1 = t.remapSamples[i + 1];
      if (!Number.isFinite(s0) || !Number.isFinite(s1)) continue;
      const seg: AudioSegment = { compStart: (t.inPoint + i) / fps, compEnd: (t.inPoint + i + 1) / fps, srcStart: s0, rate: (s1 - s0) * fps };
      const prev = segs[segs.length - 1];
      if (prev && Math.abs(prev.compEnd - seg.compStart) < 1e-9 && Math.abs(prev.rate - seg.rate) <= 1e-9 * Math.max(1, Math.abs(seg.rate))
        && Math.abs(prev.srcStart + (prev.compEnd - prev.compStart) * prev.rate - seg.srcStart) < 1e-9) {
        prev.compEnd = seg.compEnd;
      } else {
        segs.push(seg);
      }
    }
    return { mode: 'rendered', segments: segs, clipStart, clipEnd };
  }
  if (t.frozen) return empty('silent');
  const rate = t.playbackRate;
  if (!(rate > 0) || !Number.isFinite(rate)) return empty('silent');
  if (t.reversed) {
    const srcStart = linearSourceSeconds(t.inPoint, t.inPoint, t.outPoint, t.startOffset, fps, rate, true);
    return { mode: 'rendered', segments: [{ compStart: clipStart, compEnd: clipEnd, srcStart, rate: -rate }], clipStart, clipEnd };
  }
  const srcStart = linearSourceSeconds(t.inPoint, t.inPoint, t.outPoint, t.startOffset, fps, rate, false);
  const mode: VideoAudioMode = rate >= NATIVE_RATE_MIN && rate <= NATIVE_RATE_MAX ? 'native' : 'rendered';
  return { mode, segments: [{ compStart: clipStart, compEnd: clipEnd, srcStart, rate }], clipStart, clipEnd };
}

/** Source seconds playing at comp time `t` (null outside the clip / in a gap). */
export function planSourceSecondsAt(plan: VideoAudioPlan, t: number): number | null {
  for (const s of plan.segments) {
    if (t >= s.compStart && t < s.compEnd) return s.srcStart + (t - s.compStart) * s.rate;
  }
  return null;
}

function audible(s: AudioSegment): boolean {
  const a = Math.abs(s.rate);
  return a >= MIN_AUDIBLE_RATE && a <= MAX_AUDIBLE_RATE;
}

/** 4-point Catmull-Rom read of `ch` at fractional index `p` (0 outside the data). */
function readCubic(ch: Float32Array, p: number): number {
  const i = Math.floor(p);
  const f = p - i;
  const n = ch.length;
  const x0 = i - 1 >= 0 && i - 1 < n ? ch[i - 1] : 0;
  const x1 = i >= 0 && i < n ? ch[i] : 0;
  const x2 = i + 1 >= 0 && i + 1 < n ? ch[i + 1] : 0;
  const x3 = i + 2 >= 0 && i + 2 < n ? ch[i + 2] : 0;
  return x1 + 0.5 * f * (x2 - x0 + f * (2 * x0 - 5 * x1 + 4 * x2 - x3 + f * (3 * (x1 - x2) + x3 - x0)));
}

/**
 * Render a plan's audio from the decoded source into a stereo buffer at `outRate` covering
 * [plan.clipStart, plan.clipEnd) (sample 0 = the clip start). Source time outside [0, duration) is
 * silent (the picture holds its first / last frame there), frozen / cut pieces are silent, and a
 * 3 ms fade sits on each side of a cut or freeze so the edges do not click. Mono sources play on both
 * channels; only the first two channels are used.
 */
export function renderPlanAudio(source: { channels: Float32Array[]; sampleRate: number }, plan: VideoAudioPlan, outRate: number): [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>] {
  const n = Math.max(0, Math.round((plan.clipEnd - plan.clipStart) * outRate));
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  if (n === 0 || source.channels.length === 0 || plan.mode === 'silent') return [L, R];
  const sL = source.channels[0];
  const sR = source.channels.length > 1 ? source.channels[1] : source.channels[0];
  const srcRate = source.sampleRate;
  const srcLen = sL.length;
  const fade = Math.max(1, Math.round(DECLICK_SEC * outRate));
  const segs = plan.segments;
  for (let si = 0; si < segs.length; si++) {
    const s = segs[si];
    if (!audible(s)) continue;
    const i0 = Math.max(0, Math.ceil((s.compStart - plan.clipStart) * outRate - 1e-9));
    const i1 = Math.min(n, Math.ceil((s.compEnd - plan.clipStart) * outRate - 1e-9));
    if (i1 <= i0) continue;
    // A neighbour that does not continue this piece's source time (a cut, a freeze, a gap) gets a fade.
    const prev = segs[si - 1];
    const next = segs[si + 1];
    const contiguous = (a: AudioSegment | undefined, b: AudioSegment | undefined) =>
      !!a && !!b && audible(a) && audible(b) && Math.abs(a.compEnd - b.compStart) < 1e-9
      && Math.abs(a.srcStart + (a.compEnd - a.compStart) * a.rate - b.srcStart) * srcRate < 1.5;
    const fadeIn = si > 0 && !contiguous(prev, s);
    const fadeOut = si < segs.length - 1 && !contiguous(s, next);
    for (let i = i0; i < i1; i++) {
      const t = plan.clipStart + i / outRate;
      const srcSec = s.srcStart + (t - s.compStart) * s.rate;
      const p = srcSec * srcRate;
      if (p < 0 || p > srcLen - 1) continue;
      let g = 1;
      if (fadeIn && i - i0 < fade) g = Math.min(g, (i - i0) / fade);
      if (fadeOut && i1 - 1 - i < fade) g = Math.min(g, (i1 - 1 - i) / fade);
      L[i] = readCubic(sL, p) * g;
      R[i] = readCubic(sR, p) * g;
    }
  }
  return [L, R];
}

/** The minimal VideoLayer shape the plan needs (so this stays a leaf module). */
export interface VideoAudioLayerLike {
  inPoint: number;
  outPoint: number;
  video: {
    startOffset: number;
    playbackRate: number;
    reversed?: boolean;
    freezeSourceFrame?: number;
    timeRemap?: unknown;
  };
}

/**
 * A video layer's audio timing. `evalRemap(frame)` must be the renderer's own evaluator for
 * video.timeRemap (interpolation.evaluateNumber), so the audio reads the exact curve the picture does.
 */
export function videoLayerAudioTiming(layer: VideoAudioLayerLike, compFps: number, evalRemap?: (frame: number) => number): VideoAudioTiming {
  const v = layer.video;
  const timing: VideoAudioTiming = {
    inPoint: layer.inPoint,
    outPoint: layer.outPoint,
    compFps,
    startOffset: v.startOffset ?? 0,
    playbackRate: v.playbackRate || 1,
    reversed: !!v.reversed,
    frozen: v.freezeSourceFrame != null && !v.timeRemap,
  };
  if (v.timeRemap && evalRemap) {
    const count = Math.max(0, Math.round(layer.outPoint - layer.inPoint)) + 1;
    const samples = new Array<number>(count);
    for (let i = 0; i < count; i++) samples[i] = evalRemap(layer.inPoint + i);
    timing.remapSamples = samples;
  }
  return timing;
}

/** A stable key for caching a rendered clip (timing + asset + output rate). */
export function videoAudioPlanKey(assetId: string, plan: VideoAudioPlan, outRate: number): string {
  const segs = plan.segments.map((s) => `${s.compStart.toFixed(6)},${s.compEnd.toFixed(6)},${s.srcStart.toFixed(6)},${s.rate.toFixed(6)}`).join(';');
  return `${assetId}|${plan.mode}|${plan.clipStart.toFixed(6)}|${plan.clipEnd.toFixed(6)}|${outRate}|${segs}`;
}
