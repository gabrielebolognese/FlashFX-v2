import type { AnimatableProperty, Keyframe, Layer, Vec2 } from './types';
import { evaluateKeyframed } from './keyframeEval';
import { evalScalarKeyframes } from './separateDimensions';

// B92 - Impact Shake keyframe assistant. A decaying, directional shake BAKED into ordinary keyframes
// (so the layer's motion blur sees it, unlike an expression wiggle): position gets independent X / Y
// seeded noise plus a recoil kick in a chosen direction, rotation gets its own noise, scale an optional
// punch. Everything is ADDITIVE on top of the layer's existing animation: the existing curve is
// evaluated per frame (core/keyframeEval, the exact curve the renderer draws) and the shake offset is
// added; outside the shake window the curve is untouched. On a camera the eye (and a two-node camera's
// point of interest) pans the other way so the picture kicks in `direction`; a camera has no roll, so
// it gets no rotation rattle.
//
// Timing: `startFrame` is the HIT frame. The layer is at rest on the frame before it (a rest key), fully
// kicked on startFrame, and back exactly on its own curve at startFrame + durationFrames (the envelope
// is forced to 0 there, so it settles to rest, no residual offset).
//
// Pure leaf module: house mulberry32 seeded per (seed, axis, lattice index), so the same options give
// byte-identical keys; no Math.random / Date. Bundles in a node harness (scripts/verify-impact-shake.mjs).

// ---------------------------------------------------------------------------------------------
// Presets and options
// ---------------------------------------------------------------------------------------------

export type ImpactShakePresetId = 'light' | 'medium' | 'heavy';
export const IMPACT_SHAKE_PRESET_IDS: readonly ImpactShakePresetId[] = ['light', 'medium', 'heavy'];

export interface ImpactShakePreset {
  label: string;
  description: string;
  /** Seconds from the hit back to rest. */
  durationSec: number;
  /** Position shake peak as a fraction of the comp's shorter side. */
  amplitude: number;
  /** Shake frequency in Hz (full back-and-forth cycles per second). */
  frequency: number;
  /** Seconds for the shake to halve. */
  halfLifeSec: number;
  /** Rotation shake peak in degrees. */
  rotation: number;
  /** Scale punch at the hit as a fraction (0.03 = +3%). */
  scalePunch: number;
  /** Directional kick as a fraction of the comp's shorter side. */
  recoil: number;
}

export const IMPACT_SHAKE_PRESETS: Record<ImpactShakePresetId, ImpactShakePreset> = {
  light: { label: 'Light', description: 'A tap: small, fast, gone in under half a second', durationSec: 0.4, amplitude: 0.006, frequency: 16, halfLifeSec: 0.08, rotation: 0.25, scalePunch: 0, recoil: 0.008 },
  medium: { label: 'Medium', description: 'A shot or a hit: a clear kick and a short rattle', durationSec: 0.6, amplitude: 0.012, frequency: 14, halfLifeSec: 0.12, rotation: 0.6, scalePunch: 0.02, recoil: 0.02 },
  heavy: { label: 'Heavy', description: 'A blast: big kick, punch-in and a long rattle', durationSec: 0.9, amplitude: 0.022, frequency: 12, halfLifeSec: 0.18, rotation: 1.4, scalePunch: 0.05, recoil: 0.04 },
};

/** Default kick direction: right to left (a weapon aimed screen-right recoils left). */
export const IMPACT_SHAKE_DEFAULT_DIRECTION = 180;

export interface ImpactShakeOptions {
  /** The hit frame (first displaced frame). Required. */
  startFrame: number;
  /** Base values (default 'medium'); every explicit option below overrides its preset value. */
  preset?: ImpactShakePresetId;
  /** Frames from the hit back to rest (default the preset's seconds x fps). */
  durationFrames?: number;
  /** Position shake peak in comp px. */
  amplitude?: number;
  /** Shake frequency in Hz. */
  frequency?: number;
  /** Decay half-life in frames. */
  halfLife?: number;
  /** Rotation shake peak in degrees. */
  rotation?: number;
  /** Scale punch at the hit as a fraction (0.04 = +4%); on a camera it punches the zoom. */
  scalePunch?: number;
  /** Directional kick in comp px. */
  recoil?: number;
  /** Kick direction in degrees, the way the PICTURE moves: 0 = right, 90 = down, 180 = left, 270 = up. */
  direction?: number;
  /** Multiplier on amplitude, rotation, scale punch and recoil (default 1). */
  strength?: number;
  /** Noise seed (default 1). */
  seed?: number;
}

export interface ResolvedImpactShake {
  preset: ImpactShakePresetId;
  startFrame: number;
  durationFrames: number;
  /** startFrame - 1: the rest key before the hit. */
  restFrame: number;
  /** startFrame + durationFrames: back exactly on the layer's own curve. */
  endFrame: number;
  amplitude: number;
  frequency: number;
  halfLife: number;
  rotation: number;
  scalePunch: number;
  recoil: number;
  direction: number;
  seed: number;
  fps: number;
}

export interface ImpactShakeContext { fps: number; compWidth: number; compHeight: number }

const finite = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Fill presets, clamp to sane ranges. Null when startFrame / fps is unusable. */
export function resolveImpactShake(opts: ImpactShakeOptions, ctx: ImpactShakeContext): ResolvedImpactShake | null {
  if (!opts || !finite(opts.startFrame) || !finite(ctx.fps) || ctx.fps <= 0) return null;
  const presetId: ImpactShakePresetId = opts.preset && IMPACT_SHAKE_PRESETS[opts.preset] ? opts.preset : 'medium';
  const p = IMPACT_SHAKE_PRESETS[presetId];
  const fps = ctx.fps;
  const short = Math.max(1, Math.min(finite(ctx.compWidth) ? ctx.compWidth : 1080, finite(ctx.compHeight) ? ctx.compHeight : 1080));
  const strength = finite(opts.strength) ? Math.max(0, opts.strength) : 1;
  const pick = (v: number | undefined, fallback: number) => (finite(v) ? v : fallback);
  const startFrame = Math.round(opts.startFrame);
  const durationFrames = Math.max(2, Math.round(pick(opts.durationFrames, p.durationSec * fps)));
  const dir = pick(opts.direction, IMPACT_SHAKE_DEFAULT_DIRECTION);
  return {
    preset: presetId,
    startFrame,
    durationFrames,
    restFrame: startFrame - 1,
    endFrame: startFrame + durationFrames,
    amplitude: Math.abs(pick(opts.amplitude, p.amplitude * short)) * strength,
    // Above fps / 2 the per-frame keys cannot carry it (it would alias): clamp to the alternate-every-frame rate.
    frequency: Math.min(fps / 2, Math.max(0.1, pick(opts.frequency, p.frequency))),
    halfLife: Math.max(0.5, pick(opts.halfLife, p.halfLifeSec * fps)),
    rotation: Math.abs(pick(opts.rotation, p.rotation)) * strength,
    scalePunch: pick(opts.scalePunch, p.scalePunch) * strength,
    recoil: Math.abs(pick(opts.recoil, p.recoil * short)) * strength,
    direction: ((dir % 360) + 360) % 360,
    seed: (finite(opts.seed) ? Math.round(opts.seed) : 1) >>> 0,
    fps,
  };
}

// ---------------------------------------------------------------------------------------------
// The shake signal
// ---------------------------------------------------------------------------------------------

// House PRNG (matches src/cloner/effectors.ts, core/keyframeAssistants.ts).
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash3(a: number, b: number, c: number): number {
  let h = (Math.imul(a, 374761393) + Math.imul(b + 1, 668265263) + Math.imul(c, 1274126177)) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 2246822519) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 3266489917) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

const rand = (seed: number, axis: number, i: number) => mulberry32(hash3(seed, axis, i))();

// Shake axes: each its own independent stream.
const AXIS_X = 0, AXIS_Y = 1, AXIS_ROT = 2;

/** Alternating-peak noise: lattice point i is a peak of sign (-1)^i and seeded magnitude 0.45..1, eased
 *  between neighbours (zero velocity at the peaks, like a sine), so it always swings back and forth
 *  (smooth value noise can drift to one side) with an irregular size. |value| <= 1. */
function shakeNoise(seed: number, axis: number, p: number): number {
  const i = Math.floor(p);
  const f = p - i;
  const peak = (k: number) => ((k & 1) === 0 ? 1 : -1) * (0.45 + 0.55 * rand(seed, axis, k));
  const a = peak(i), b = peak(i + 1);
  return a + (b - a) * (f * f * (3 - 2 * f));
}

/** 1 until 55% of the duration, then a smoothstep fall to exactly 0 at the end. */
function taper(u: number): number {
  if (u <= 0.55) return 1;
  if (u >= 1) return 0;
  const x = (u - 0.55) / 0.45;
  return 1 - x * x * (3 - 2 * x);
}

export interface ShakeSample {
  /** Position offset in comp px (the way the picture moves). */
  dx: number;
  dy: number;
  /** Rotation offset in degrees. */
  rotation: number;
  /** Scale multiplier (1 = none). */
  scale: number;
}

const REST: ShakeSample = { dx: 0, dy: 0, rotation: 0, scale: 1 };

/** The shake at a frame: exactly REST before startFrame and from endFrame on. */
export function impactShakeAt(r: ResolvedImpactShake, frame: number): ShakeSample {
  const t = frame - r.startFrame;
  if (!(t >= 0) || t >= r.durationFrames) return REST;
  const tp = taper(t / r.durationFrames);
  const shakeEnv = Math.pow(2, -t / r.halfLife) * tp;
  const recoilEnv = Math.pow(2, -t / (r.halfLife * 0.75)) * tp;
  const punchEnv = Math.pow(2, -t / (r.halfLife * 0.6)) * tp;
  // Two lattice peaks per cycle; each axis starts at its own seeded phase so X and Y never move in lockstep.
  const rate = (2 * r.frequency) / r.fps;
  const lat = (axis: number) => t * rate + rand(r.seed, axis, -7);
  const rad = (r.direction * Math.PI) / 180;
  return {
    dx: r.recoil * Math.cos(rad) * recoilEnv + r.amplitude * shakeEnv * shakeNoise(r.seed, AXIS_X, lat(AXIS_X)),
    dy: r.recoil * Math.sin(rad) * recoilEnv + r.amplitude * shakeEnv * shakeNoise(r.seed, AXIS_Y, lat(AXIS_Y)),
    rotation: r.rotation * shakeEnv * shakeNoise(r.seed, AXIS_ROT, lat(AXIS_ROT)),
    scale: 1 + r.scalePunch * punchEnv,
  };
}

// ---------------------------------------------------------------------------------------------
// Additive bake
// ---------------------------------------------------------------------------------------------

/** A segment split at an interior frame by a key with the same interpolation keeps its exact shape:
 *  hold, or linear with no named ease and no spatial tangents. Anything else (bezier, ease, spring,
 *  a curved motion path) is resampled whole. */
function splittable(prev: Keyframe, next: Keyframe): boolean {
  if (prev.interpolation === 'hold') return true;
  return prev.interpolation === 'linear' && !prev.easing && !prev.spatialOut && !next.spatialIn;
}

/** Index i with kfs[i].frame < frame < kfs[i + 1].frame, or -1. */
function segmentStrictlyContaining(kfs: Keyframe[], frame: number): number {
  for (let i = 0; i + 1 < kfs.length; i++) if (kfs[i].frame < frame && frame < kfs[i + 1].frame) return i;
  return -1;
}

/**
 * Bake `sample` (base curve + offset) into a keyframe list, one linear key per frame across the window
 * [restFrame, endFrame], widened to the enclosing keys wherever the window boundary falls inside a
 * segment that cannot be split exactly. Keys outside are kept; boundary keys keep the side that faces
 * away from the bake, so the curve before and after the window is unchanged (exact, also between
 * frames). Inside the window the curve is exact on every frame (linear between frames).
 * `sample(f)` MUST equal the base curve at f <= restFrame and f >= endFrame.
 */
export function bakeAdditive(
  kfs: Keyframe[] | undefined,
  restFrame: number,
  endFrame: number,
  sample: (frame: number) => number | Vec2,
): Keyframe[] {
  const sorted = [...(kfs ?? [])].sort((a, b) => a.frame - b.frame);
  const n = sorted.length;
  let lo = restFrame, hi = endFrame;
  if (n >= 2) {
    const sLo = segmentStrictlyContaining(sorted, lo);
    if (sLo >= 0 && !splittable(sorted[sLo], sorted[sLo + 1])) lo = sorted[sLo].frame;
    const sHi = segmentStrictlyContaining(sorted, hi);
    if (sHi >= 0 && !splittable(sorted[sHi], sorted[sHi + 1])) hi = sorted[sHi + 1].frame;
  }
  const frames: number[] = [lo];
  for (let f = Math.floor(lo) + 1; f < hi; f++) frames.push(f);
  if (hi > lo) frames.push(hi);

  const byFrame = new Map(sorted.map((k) => [k.frame, k] as const));
  const baked: Keyframe[] = frames.map((f, idx) => {
    const key: Keyframe = { frame: f, value: sample(f), interpolation: 'linear', handleIn: [0, 0], handleOut: [0, 0] };
    const orig = byFrame.get(f);
    if (idx === 0 && orig) {
      // The segment INTO an original key at the window start is unchanged: keep its incoming side.
      key.handleIn = orig.handleIn;
      if (orig.spatialIn) key.spatialIn = orig.spatialIn;
    }
    if (idx === frames.length - 1) {
      if (orig) {
        // The segment OUT of an original key at the window end is unchanged: keep its outgoing side.
        key.interpolation = orig.interpolation;
        key.handleOut = orig.handleOut;
        if (orig.easing) key.easing = orig.easing;
        if (orig.spatialOut) key.spatialOut = orig.spatialOut;
        if (orig.tangentMode) key.tangentMode = orig.tangentMode;
      } else {
        const seg = segmentStrictlyContaining(sorted, f);
        // Inside a splittable segment: continue it with the same interpolation (linear or hold).
        if (seg >= 0) key.interpolation = sorted[seg].interpolation === 'hold' ? 'hold' : 'linear';
        // A lone key holds the default value until its frame: so does the bake.
        else if (n === 1 && f < sorted[0].frame) key.interpolation = 'hold';
      }
    }
    return key;
  });

  const outside = sorted
    .filter((k) => k.frame < lo || k.frame > hi)
    .map((k) => {
      // The curve's first / last key's outward spatial tangent was unused; with baked keys now beyond
      // it, it would bend the new (constant) segment into a loop.
      const isFirst = k === sorted[0] && k.frame > hi;
      const isLast = k === sorted[n - 1] && k.frame < lo;
      if ((isFirst && k.spatialIn) || (isLast && k.spatialOut)) {
        const c: Keyframe = { ...k };
        if (isFirst) delete c.spatialIn;
        if (isLast) delete c.spatialOut;
        return c;
      }
      return k;
    });
  // A lone key shows the property's default BEFORE its frame; once the bake adds keys after it, the
  // list would hold the key's value there instead. A hold key one frame earlier keeps the default.
  // `<=`: a lone key exactly on the window start (the rest frame) becomes the first baked key, so the
  // frames before it need the same guard.
  if (n === 1 && sorted[0].frame <= lo) {
    const before = sample(sorted[0].frame - 1);
    const v = sorted[0].value;
    const same = typeof before === 'number' ? before === v : typeof v !== 'number' && before[0] === v[0] && before[1] === v[1];
    if (!same) outside.push({ frame: sorted[0].frame - 1, value: before, interpolation: 'hold', handleIn: [0, 0], handleOut: [0, 0] });
  }
  return [...outside, ...baked].sort((a, b) => a.frame - b.frame);
}

// ---------------------------------------------------------------------------------------------
// Per-property and per-layer application
// ---------------------------------------------------------------------------------------------

function asVec2(v: number | Vec2): Vec2 {
  return typeof v === 'number' ? [v, v] : v;
}

/** Position: add the (dx, dy) offset times `sign x gain(frame)`, on the combined curve or on each
 *  separated axis. `gain` (default 1) converts picture px to the property's units (a camera's world px). */
export function shakePosition(prop: AnimatableProperty, r: ResolvedImpactShake, sign = 1, gain?: (frame: number) => number): AnimatableProperty {
  const k = (f: number) => sign * (gain ? gain(f) : 1);
  if (prop.separated) {
    const def = asVec2(prop.defaultValue);
    return {
      ...prop,
      keyframesX: bakeAdditive(prop.keyframesX, r.restFrame, r.endFrame, (f) => evalScalarKeyframes(prop.keyframesX, def[0], f) + k(f) * impactShakeAt(r, f).dx),
      keyframesY: bakeAdditive(prop.keyframesY, r.restFrame, r.endFrame, (f) => evalScalarKeyframes(prop.keyframesY, def[1], f) + k(f) * impactShakeAt(r, f).dy),
    };
  }
  return {
    ...prop,
    keyframes: bakeAdditive(prop.keyframes, r.restFrame, r.endFrame, (f) => {
      const b = asVec2(evaluateKeyframed(prop, f));
      const s = impactShakeAt(r, f);
      const g = k(f);
      return [b[0] + g * s.dx, b[1] + g * s.dy];
    }),
  };
}

/**
 * World px a camera must move per picture px for a card on the comp plane (z = 0): a card at depth D
 * in front of a camera of zoom Z moves Z / D screen px per world px, so the camera moves D / Z.
 * D = |eye z| (the eye's distance to the comp plane), Z = the zoom as rendered (the punch included when
 * the shake keys it). The default camera (eye at -zoom) gives 1, unpunched. A degenerate camera
 * (eye on the plane, no zoom) falls back to 1.
 */
export function cameraShakeGain(layer: Layer, r: ResolvedImpactShake, punchesZoom: boolean): (frame: number) => number {
  if (layer.type !== 'camera') return () => 1;
  const posZ = layer.transform.positionZ;
  const zoom = layer.camera.zoom;
  return (f) => {
    const zv = posZ ? evaluateKeyframed(posZ, f) : 0;
    const d = Math.abs(typeof zv === 'number' ? zv : zv[0]);
    const zb = evaluateKeyframed(zoom, f);
    const z = (typeof zb === 'number' ? zb : zb[0]) * (punchesZoom ? impactShakeAt(r, f).scale : 1);
    return d >= 1 && z > 1e-6 && Number.isFinite(d / z) ? d / z : 1;
  };
}

/** A number property plus `offset(f)` (rotation). */
export function shakeNumberAdd(prop: AnimatableProperty, r: ResolvedImpactShake, offset: (s: ShakeSample) => number): AnimatableProperty {
  return {
    ...prop,
    keyframes: bakeAdditive(prop.keyframes, r.restFrame, r.endFrame, (f) => {
      const b = evaluateKeyframed(prop, f);
      return (typeof b === 'number' ? b : b[0]) + offset(impactShakeAt(r, f));
    }),
  };
}

/** Number or vec2 property times the punch multiplier (scale, camera zoom). Keeps the sign (a flip). */
export function shakeMultiply(prop: AnimatableProperty, r: ResolvedImpactShake): AnimatableProperty {
  return {
    ...prop,
    keyframes: bakeAdditive(prop.keyframes, r.restFrame, r.endFrame, (f) => {
      const b = evaluateKeyframed(prop, f);
      const m = impactShakeAt(r, f).scale;
      return typeof b === 'number' ? b * m : [b[0] * m, b[1] * m];
    }),
  };
}

export interface ImpactShakeLayerResult {
  layer: Layer;
  /** Property paths that received keys (empty when nothing applied). */
  channels: string[];
  /** Why the layer was left alone, if it was. */
  skipped?: string;
  /** Things the caller should tell the user (a channel that could not apply, a caveat). */
  notes?: string[];
}

const CAMERA_NO_ROLL = 'a camera has no roll (its Z rotation does not turn the picture), so the rotation rattle was not keyed: shake the 3D layers or their parent null for a roll';

/**
 * Apply the shake to one layer (pure; returns a new layer). Position (when amplitude or recoil),
 * rotation (when rotation), scale (when scalePunch). Audio and adjustment layers (no spatial
 * transform) are skipped.
 *
 * A camera pans the other way so the PICTURE kicks in `direction`: the eye moves by -offset x
 * {@link cameraShakeGain} (so a card on the comp plane moves by exactly the offset on screen), and on a
 * two-node camera the point of interest moves with it (otherwise the eye would orbit a fixed aim
 * point and the picture would only skew). The scale punch drives the zoom. The rotation rattle is
 * NOT keyed on a camera: the camera has no roll (see CAMERA_NO_ROLL), and the result's `notes` says so.
 */
export function applyImpactShakeToLayer(layer: Layer, r: ResolvedImpactShake): ImpactShakeLayerResult {
  if (layer.type === 'audio') return { layer, channels: [], skipped: 'audio layers have no picture to shake' };
  if (layer.type === 'adjustment') return { layer, channels: [], skipped: 'adjustment layers have no spatial transform: shake the layers below, a parent null or the camera' };
  if (!('transform' in layer) || !layer.transform) return { layer, channels: [], skipped: 'no transform' };
  const channels: string[] = [];
  const notes: string[] = [];
  const moves = r.amplitude !== 0 || r.recoil !== 0;

  if (layer.type === 'camera') {
    const gain = cameraShakeGain(layer, r, r.scalePunch !== 0);
    let transform = layer.transform;
    let camera = layer.camera;
    if (moves) {
      transform = { ...transform, position: shakePosition(transform.position, r, -1, gain) };
      channels.push('transform.position');
      if (camera.mode === 'two-node') {
        camera = { ...camera, pointOfInterest: shakePosition(camera.pointOfInterest, r, -1, gain) };
        channels.push('camera.pointOfInterest');
      }
      if (camera.spatialTangents && camera.spatialTangents.length > 0) {
        notes.push('the camera eye follows a smooth spatial path; the shake was added to its straight keyframe curve, so inside the shake window the eye leaves that path (the path tangents no longer line up there)');
      }
    }
    if (r.scalePunch !== 0) {
      camera = { ...camera, zoom: shakeMultiply(camera.zoom, r) };
      channels.push('camera.zoom');
    }
    if (r.rotation !== 0) notes.push(CAMERA_NO_ROLL);
    if (channels.length === 0) {
      return { layer, channels, skipped: r.rotation !== 0 ? 'a camera has no roll and the position / zoom amounts are 0' : 'every amount is 0' };
    }
    return { layer: { ...layer, transform, camera }, channels, ...(notes.length ? { notes } : {}) };
  }

  let transform = layer.transform;
  if (moves) {
    transform = { ...transform, position: shakePosition(transform.position, r) };
    channels.push('transform.position');
  }
  if (r.rotation !== 0) {
    transform = { ...transform, rotation: shakeNumberAdd(transform.rotation, r, (s) => s.rotation) };
    channels.push('transform.rotation');
  }
  if (r.scalePunch !== 0) {
    transform = { ...transform, scale: shakeMultiply(transform.scale, r) };
    channels.push('transform.scale');
  }
  if (channels.length === 0) return { layer, channels, skipped: 'every amount is 0' };
  return { layer: { ...layer, transform }, channels };
}
