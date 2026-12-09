// B99: the point tracker's bake maths (pure, no DOM / store imports). The tracker (pointTracker.ts) follows a
// point through SOURCE frames of a video; this module turns that into comp space and keyframes:
//   - source px <-> comp px through the clip's resolved 2D placement (the renderer's quad formula);
//   - which source frames a comp range needs (the clip's own timing: speed, Time Remap, freeze) and the source
//     position each comp frame shows (a discrete frame, or between two frames when it blends / uses a flow bake);
//   - keyframes for a target: position with an offset (keep where the target is / snap to the feature / explicit),
//     two-point rotation + uniform scale through matchMove.ts, lost frames never keyed (the curve interpolates
//     across the gap), parent space for a parented target;
//   - merging into a property's existing keyframes (keys inside the tracked range are replaced, outside kept).
// Proven by scripts/verify-tracker.mjs.

import type { KeyframeSpec } from '../keyframeSpecs';
import { applyRigid, twoPointTransform, type Pt } from './matchMove';

/** The placement fields of a resolved 2D transform as the renderer draws a layer's quad (compensated position /
 *  anchor, see core/anchor.ts). */
export interface QuadPlacement {
  positionX: number;
  positionY: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  anchorX: number;
  anchorY: number;
}

const RAD = Math.PI / 180;

/** A continuous source pixel (upright, srcW x srcH) of a video / image layer -> comp px: the renderer's quad
 *  formula world = R(rotation) (S u - anchor) + anchor + position, u = source - size / 2. */
export function sourceToComp(t: QuadPlacement, srcW: number, srcH: number, sx: number, sy: number): Pt {
  const lx = (sx - srcW / 2) * t.scaleX - t.anchorX;
  const ly = (sy - srcH / 2) * t.scaleY - t.anchorY;
  const c = Math.cos(t.rotation * RAD), s = Math.sin(t.rotation * RAD);
  return [lx * c - ly * s + t.anchorX + t.positionX, lx * s + ly * c + t.anchorY + t.positionY];
}

/** The inverse of sourceToComp; null when the layer is scaled to zero on an axis. */
export function compToSource(t: QuadPlacement, srcW: number, srcH: number, cx: number, cy: number): Pt | null {
  if (Math.abs(t.scaleX) < 1e-9 || Math.abs(t.scaleY) < 1e-9) return null;
  const rx = cx - t.positionX - t.anchorX, ry = cy - t.positionY - t.anchorY;
  const c = Math.cos(t.rotation * RAD), s = Math.sin(t.rotation * RAD);
  const lx = rx * c + ry * s, ly = -rx * s + ry * c;
  return [(lx + t.anchorX) / t.scaleX + srcW / 2, (ly + t.anchorY) / t.scaleY + srcH / 2];
}

/** What a clip shows at one comp frame. */
export interface ClipFrameView {
  frame: number;
  /** Fractional source position (source frames). */
  position: number;
  /** The source frame index drawn (frame A of a blend). */
  shown: number;
  /** The picture sits between two source frames (Frame Mix blend or an optical-flow bake). */
  blended: boolean;
}

/** The contiguous source frames a set of comp views needs, and the reference source frame (what the clip shows
 *  on the reference comp frame). */
export function trackSourceSpan(views: readonly ClipFrameView[], refIndex: number, lastSourceFrame: number): { ref: number; lo: number; hi: number } {
  if (!views.length) throw new Error('no comp frames to track');
  const clampF = (f: number): number => Math.max(0, Math.min(lastSourceFrame, f));
  const ref = clampF(views[Math.max(0, Math.min(views.length - 1, refIndex))].shown);
  let lo = ref, hi = ref;
  for (const v of views) {
    const a = clampF(v.blended ? Math.floor(v.position + 1e-6) : v.shown);
    const b = clampF(v.blended ? Math.ceil(v.position - 1e-6) : v.shown);
    if (a < lo) lo = a;
    if (b > hi) hi = b;
  }
  return { ref, lo, hi };
}

/** A tracked point in source px (null = not tracked on that source frame). */
export interface SourcePoint {
  x: number;
  y: number;
  confidence: number;
}

/** The source-space point a comp view shows: the shown frame's point, or (blended) the two neighbours'
 *  points interpolated at the fractional position. Null when a needed frame is not tracked. */
export function sourcePointAt(view: ClipFrameView, at: (sourceFrame: number) => SourcePoint | null): SourcePoint | null {
  if (!view.blended) return at(view.shown);
  const a = Math.floor(view.position + 1e-6);
  const b = Math.ceil(view.position - 1e-6);
  const pa = at(a);
  if (b <= a) return pa;
  const pb = at(b);
  if (!pa || !pb) return null;
  const f = view.position - a;
  return { x: pa.x + (pb.x - pa.x) * f, y: pa.y + (pb.y - pa.y) * f, confidence: Math.min(pa.confidence, pb.confidence) };
}

/** One comp frame of a tracked point. */
export interface CompTrackSample {
  frame: number;
  /** Comp px (the prediction on a lost frame). */
  x: number;
  y: number;
  ok: boolean;
  confidence: number;
}

/** Where the target is at the reference frame, in COMP space for the position (its anchor point) and in its own
 *  (local) values for rotation / scale. */
export interface TargetPose {
  position: Pt;
  rotation: number;
  scale: Pt;
}

export type TrackOffset = 'keep' | 'none' | Pt;

export interface TrackKeyOptions {
  /** 'keep' (default): the target stays where it is at the reference frame and moves with the feature; 'none': its
   *  anchor sits on the feature; [dx, dy]: on the feature plus this comp-px offset. */
  offset?: TrackOffset;
  /** Two-point only: key rotation / uniform scale from the line between the points. */
  rotation?: boolean;
  scale?: boolean;
  /** Comp -> the target's parent space at a frame (identity when it has no parent). */
  toLocal?: (frame: number, p: Pt) => Pt;
}

export interface TrackKeys {
  position: KeyframeSpec[];
  rotation?: KeyframeSpec[];
  scale?: KeyframeSpec[];
  /** Frames keyed / skipped (lost on either point). */
  keyed: number;
  skipped: number;
}

/** Unwrap an angle (degrees) to within 180 of the previous one. */
export function unwrapDegrees(prev: number, next: number): number {
  let d = next - prev;
  d -= 360 * Math.round(d / 360);
  return prev + d;
}

/** Keyframes that make a target follow track `a` (and with `b`, rotate / scale with the a-b line). `refIndex` is
 *  the reference sample (the frame the points were placed on); both tracks hold the same frames in the same order. */
export function buildTrackKeys(
  a: readonly CompTrackSample[],
  b: readonly CompTrackSample[] | null,
  refIndex: number,
  target: TargetPose,
  options: TrackKeyOptions = {},
): TrackKeys {
  if (!a.length) throw new Error('the track is empty');
  if (b && b.length !== a.length) throw new Error('the two tracks cover different frames');
  const ref = a[refIndex];
  const refB = b ? b[refIndex] : null;
  if (!ref || !ref.ok || (b && (!refB || !refB.ok))) throw new Error('the reference frame is not tracked');
  const rotate = !!b && options.rotation === true;
  const scale = !!b && options.scale === true;
  const off = options.offset ?? 'keep';
  const anchor: Pt = off === 'keep' ? [target.position[0], target.position[1]]
    : off === 'none' ? [ref.x, ref.y]
      : [ref.x + off[0], ref.y + off[1]];
  const toLocal = options.toLocal ?? ((_f: number, p: Pt) => p);
  const position: KeyframeSpec[] = [];
  const rotation: KeyframeSpec[] = [];
  const scaleKeys: KeyframeSpec[] = [];
  let keyed = 0, skipped = 0;
  // Unwrap rotation outward from the reference frame in both directions (in FRAME order, whatever order the
  // samples come in), so the curve never jumps by 360.
  const rot = new Array<number>(a.length).fill(NaN);
  const rigid = (i: number) => (b ? twoPointTransform([ref.x, ref.y], [refB!.x, refB!.y], [a[i].x, a[i].y], [b[i].x, b[i].y]) : null);
  const order = a.map((_, i) => i).sort((i, j) => a[i].frame - a[j].frame);
  if (b) {
    const at = order.indexOf(refIndex);
    rot[refIndex] = 0;
    for (const dir of [1, -1]) {
      let prev = 0;
      for (let q = at + dir; q >= 0 && q < order.length; q += dir) {
        const i = order[q];
        if (!a[i].ok || !b[i].ok) continue;
        const r = unwrapDegrees(prev, rigid(i)!.rotation);
        rot[i] = r;
        prev = r;
      }
    }
  }
  for (const i of order) {
    const s = a[i];
    if (!s.ok || (b && !b[i].ok)) { skipped++; continue; }
    let p: Pt;
    if (b && (rotate || scale)) {
      const t = rigid(i)!;
      const tt = { ...t, rotation: rotate ? rot[i] : 0, scale: scale ? t.scale : 1 };
      p = applyRigid(tt, anchor);
    } else {
      p = [s.x + anchor[0] - ref.x, s.y + anchor[1] - ref.y];
    }
    position.push({ frame: s.frame, value: toLocal(s.frame, p), ease: 'linear' });
    if (rotate) rotation.push({ frame: s.frame, value: target.rotation + rot[i], ease: 'linear' });
    if (scale) {
      const k = rigid(i)!.scale;
      scaleKeys.push({ frame: s.frame, value: [target.scale[0] * k, target.scale[1] * k], ease: 'linear' });
    }
    keyed++;
  }
  return { position, ...(rotate ? { rotation } : {}), ...(scale ? { scale: scaleKeys } : {}), keyed, skipped };
}

/** A parent's raw transform in comp space (position = its anchor point's location), as children compose with it. */
export interface ChainTransform {
  x: number;
  y: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
}

export const IDENTITY_CHAIN: Readonly<ChainTransform> = { x: 0, y: 0, rotation: 0, scaleX: 1, scaleY: 1 };

/** parent o child, exactly as the resolver composes a child's local transform with its parent's. */
export function composeChain(parent: ChainTransform, child: ChainTransform): ChainTransform {
  const c = Math.cos(parent.rotation * RAD), s = Math.sin(parent.rotation * RAD);
  const sx = child.x * parent.scaleX, sy = child.y * parent.scaleY;
  return {
    x: parent.x + sx * c - sy * s,
    y: parent.y + sx * s + sy * c,
    rotation: parent.rotation + child.rotation,
    scaleX: parent.scaleX * child.scaleX,
    scaleY: parent.scaleY * child.scaleY,
  };
}

/** A child-local position -> comp. */
export function chainToComp(parent: ChainTransform, p: Pt): Pt {
  const q = composeChain(parent, { x: p[0], y: p[1], rotation: 0, scaleX: 1, scaleY: 1 });
  return [q.x, q.y];
}

/** Comp -> child-local position (the inverse of chainToComp); the point itself when the parent is degenerate. */
export function compToChain(parent: ChainTransform, p: Pt): Pt {
  if (Math.abs(parent.scaleX) < 1e-9 || Math.abs(parent.scaleY) < 1e-9) return p;
  const dx = p[0] - parent.x, dy = p[1] - parent.y;
  const c = Math.cos(parent.rotation * RAD), s = Math.sin(parent.rotation * RAD);
  return [(dx * c + dy * s) / parent.scaleX, (-dx * s + dy * c) / parent.scaleY];
}

/** Existing keys with the new ones laid over them: existing keys inside [first, last] of the new keys are
 *  dropped, the rest kept, everything in frame order. */
export function mergeKeysInRange<K extends { frame: number }>(existing: readonly K[], added: readonly K[]): K[] {
  if (!added.length) return existing.slice();
  let lo = Infinity, hi = -Infinity;
  for (const k of added) { if (k.frame < lo) lo = k.frame; if (k.frame > hi) hi = k.frame; }
  const kept = existing.filter((k) => k.frame < lo - 1e-6 || k.frame > hi + 1e-6);
  return [...kept, ...added].sort((p, q) => p.frame - q.frame);
}

/** Runs of consecutive not-ok frames as inclusive [first, last] comp-frame pairs (in frame order). */
export function lostRanges(samples: readonly { frame: number; ok: boolean }[]): Array<[number, number]> {
  const sorted = samples.slice().sort((p, q) => p.frame - q.frame);
  const out: Array<[number, number]> = [];
  for (const s of sorted) {
    if (s.ok) continue;
    const last = out[out.length - 1];
    if (last && s.frame - last[1] <= 1 + 1e-6) last[1] = s.frame;
    else out.push([s.frame, s.frame]);
  }
  return out;
}
