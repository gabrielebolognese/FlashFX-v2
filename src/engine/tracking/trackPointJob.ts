// B99: "Track point" on a video LAYER, shared by the Inspector tracker and the agent action (agent.trackPoint).
// The tracker works on SOURCE frames (decoded with the export reader: exact frames, upright, no proxy), so the
// clip's own timing (speed, reverse, Time Remap, freeze) decides which source frames a comp range needs and what
// each comp frame shows; the clip's resolved placement on every comp frame (the real resolveFrame) maps the source
// point to comp px. Then the keys go onto a target layer or a new controller (editor.applyPointTrack, one undo
// step). The maths is pure and node-proven (core/tracking/pointTracker.ts + trackBake.ts, verify:tracker).

import type { Layer, VideoLayer } from '../../core/types';
import { evaluateNumber, evaluateVec2, resolveFrame, videoLayerSourceFrame, videoLayerSourcePosition } from '../../core/interpolation';
import { buildPyramid, PointTracker, WEAK_FEATURE, type LumaImage, type TrackerOptions, type TrackSample } from '../../core/tracking/pointTracker';
import {
  buildTrackKeys, chainToComp, compToChain, compToSource, composeChain, IDENTITY_CHAIN, lostRanges, sourcePointAt, sourceToComp,
  trackSourceSpan, type ChainTransform, type ClipFrameView, type CompTrackSample, type QuadPlacement, type SourcePoint, type TrackOffset,
} from '../../core/tracking/trackBake';
import type { Pt } from '../../core/tracking/matchMove';
import { videoDecoderPool } from '../video/videoDecoderPool';
import { canvas2d, drawUpright } from '../video/uprightFrame';
import { useEditorStore } from '../../store/editor';

export type TrackTargetKind = 'null' | 'layer' | 'none';

export interface TrackPointProgress {
  /** 0..100. */
  percent: number;
  message: string;
}

export interface TrackPointJob {
  /** The video layer to track. */
  layerId: string;
  /** One point, or two for rotation / scale: comp px on `startFrame` (or source px with space 'source'). */
  points: Pt[];
  space?: 'comp' | 'source';
  /** Comp frame the points are placed on (the reference). */
  startFrame: number;
  /** Comp frame to track to: later = forward, earlier = backward. */
  endFrame: number;
  /** Tracker settings (feature size = patch width in source px, search = largest motion per frame). */
  featureSize?: number;
  searchSize?: number;
  minConfidence?: number;
  /** Where the keys go: a new controller layer (default), an existing layer, or nowhere (data only). */
  target?: TrackTargetKind;
  targetLayerId?: string;
  /** Two points: also key rotation / scale. */
  rotation?: boolean;
  scale?: boolean;
  /** Position offset (see trackBake TrackOffset). Default 'keep' on a layer, 'none' on a new controller. */
  offset?: TrackOffset;
  /** Name of a new controller. */
  name?: string;
  signal?: AbortSignal;
  onProgress?: (p: TrackPointProgress) => void;
}

export interface TrackPointSample {
  frame: number;
  x: number;
  y: number;
  ok: boolean;
  confidence: number;
  sourceFrame: number;
  sourceX: number;
  sourceY: number;
}

export interface TrackPointResult {
  layerId: string;
  startFrame: number;
  endFrame: number;
  direction: 'forward' | 'backward' | 'both' | 'none';
  /** First / last comp frame covered (frame order). */
  firstFrame: number;
  lastFrame: number;
  /** Source frames decoded and tracked. */
  sourceStart: number;
  sourceEnd: number;
  frames: number;
  tracked: number;
  lost: number;
  lostRanges: Array<[number, number]>;
  meanConfidence: number;
  minConfidence: number;
  /** Per comp frame (in tracking order: start first). The second point's track in trackB. */
  track: TrackPointSample[];
  trackB?: TrackPointSample[];
  /** Tracking resolution (source px are scaled to the clip's source size). */
  trackWidth: number;
  trackHeight: number;
  applied: { target: 'null' | 'layer'; layerId: string; channels: string[]; keys: number } | null;
  warnings: string[];
  seconds: number;
}

const CANCELLED = 'Tracking cancelled';
const DECODE_TIMEOUT_MS = 60_000;
const MAX_TRACK_SIZE = 2048;
const BACKWARD_CHUNK = 24;
export const TRACK_MAX_FRAMES = 20_000;

function check(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error(CANCELLED);
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} timed out after ${Math.round(ms / 1000)} s`)), ms);
    p.then((v) => { clearTimeout(timer); resolve(v); }, (e) => { clearTimeout(timer); reject(e); });
  });
}

const placementOf = (t: QuadPlacement): QuadPlacement => ({
  positionX: t.positionX, positionY: t.positionY, rotation: t.rotation, scaleX: t.scaleX, scaleY: t.scaleY, anchorX: t.anchorX, anchorY: t.anchorY,
});

/** A layer's parent chain at a frame (raw keyframed transforms composed root first, as the resolver composes
 *  them for a child: expressions and motion paths on the parents are not followed). */
function parentChainAt(layer: Layer, layers: readonly Layer[], frame: number): ChainTransform {
  const chain: Layer[] = [];
  const seen = new Set<string>([layer.id]);
  let pid = layer.parentId;
  while (pid && !seen.has(pid)) {
    const p = layers.find((l) => l.id === pid);
    if (!p) break;
    chain.unshift(p);
    seen.add(p.id);
    pid = p.parentId;
  }
  let acc: ChainTransform = { ...IDENTITY_CHAIN };
  for (const p of chain) {
    const pos = evaluateVec2(p.transform.position, frame);
    const sc = evaluateVec2(p.transform.scale, frame);
    acc = composeChain(acc, { x: pos[0], y: pos[1], rotation: evaluateNumber(p.transform.rotation, frame), scaleX: sc[0], scaleY: sc[1] });
  }
  return acc;
}

/** Track one or two points through a video layer and (by default) bake them onto a new controller or a layer. */
export async function runTrackPoint(job: TrackPointJob): Promise<TrackPointResult> {
  const t0 = performance.now();
  const { signal } = job;
  const report = (percent: number, message: string): void => {
    job.onProgress?.({ percent: Math.max(0, Math.min(100, Math.round(percent * 10) / 10)), message });
  };
  const ed = useEditorStore.getState();
  const comp = ed.composition;
  const layer = comp.layers.find((l) => l.id === job.layerId);
  if (!layer) throw new Error(`no layer "${job.layerId}"`);
  if (layer.type !== 'video') throw new Error(`"${layer.name}" is a ${layer.type} layer: the point tracker needs a video layer`);
  const clip = layer as VideoLayer;
  if (!Array.isArray(job.points) || job.points.length < 1 || job.points.length > 2) throw new Error('give one point (position) or two points (position + rotation / scale)');
  for (const p of job.points) if (!Array.isArray(p) || p.length !== 2 || !p.every((v) => typeof v === 'number' && Number.isFinite(v))) throw new Error('each point must be [x, y] numbers');
  const meta = videoDecoderPool.getMetadata(clip.video.assetId);
  if (!meta) throw new Error('the video is not loaded yet (open the project and let the clip finish loading)');
  const fps = comp.settings.frameRate;
  const firstFrame = clip.inPoint;
  const lastFrame = Math.max(clip.inPoint, clip.outPoint - 1);
  const start = Math.round(job.startFrame);
  if (!Number.isFinite(start) || start < firstFrame || start > lastFrame) throw new Error(`frame ${job.startFrame} is outside the clip (comp frames ${firstFrame}-${lastFrame})`);
  const end = Math.max(firstFrame, Math.min(lastFrame, Math.round(Number.isFinite(job.endFrame) ? job.endFrame : lastFrame)));
  const dir = end > start ? 1 : end < start ? -1 : 0;
  const compFrames: number[] = [];
  for (let f = start; ; f += dir || 1) { compFrames.push(f); if (f === end || dir === 0) break; }
  if (compFrames.length > TRACK_MAX_FRAMES) throw new Error(`track at most ${TRACK_MAX_FRAMES} frames at a time`);
  const warnings: string[] = [];
  if (layer.is3D) {
    warnings.push('the clip is a 3D layer: the track maps through its flat 2D placement (the camera projection is not applied)');
  }
  if (layer.cornerPin) warnings.push('the clip has a corner pin: the track maps through its un-pinned placement');

  // What the clip shows, and where it is, on every comp frame.
  const lastSource = Math.max(0, Math.round(clip.video.sourceDuration * clip.video.sourceFrameRate) - 1, meta.frameCount - 1);
  const fb = clip.video.flowBake;
  const views: ClipFrameView[] = compFrames.map((f) => {
    const position = videoLayerSourcePosition(clip, f, fps);
    const blended = clip.video.frameBlend === true || (!!fb && position >= fb.startFrame && position <= fb.endFrame);
    return { frame: f, position, shown: videoLayerSourceFrame(clip, f, fps), blended };
  });
  const ctx = { getComposition: (id: string) => ed.getComposition(id) };
  let hiddenWarned = false;
  const placements = compFrames.map((f) => {
    const frame = resolveFrame(comp, f, ctx);
    const r = frame.layers.find((l) => l.id === clip.id);
    if (r) return placementOf(r.transform);
    if (!hiddenWarned) { warnings.push('the clip is hidden on some frames: its own keyframed transform was used there (no parent)'); hiddenWarned = true; }
    const pos = evaluateVec2(clip.transform.position, f), sc = evaluateVec2(clip.transform.scale, f), an = evaluateVec2(clip.transform.anchorPoint, f);
    return { positionX: pos[0] - sc[0] * an[0], positionY: pos[1] - sc[1] * an[1], rotation: evaluateNumber(clip.transform.rotation, f), scaleX: sc[0], scaleY: sc[1], anchorX: sc[0] * an[0], anchorY: sc[1] * an[1] };
  });
  const srcW = clip.video.sourceWidth || meta.width;
  const srcH = clip.video.sourceHeight || meta.height;
  const k = Math.min(1, MAX_TRACK_SIZE / Math.max(meta.width, meta.height));
  const tw = Math.max(16, Math.round(meta.width * k));
  const th = Math.max(16, Math.round(meta.height * k));
  const toTrack = (sx: number, sy: number): Pt => [sx * (tw / srcW), sy * (th / srcH)];
  const toSource = (x: number, y: number): Pt => [x * (srcW / tw), y * (srcH / th)];

  // The reference points in tracking px.
  const refPts: Pt[] = job.points.map((p, i) => {
    let s: Pt | null;
    if (job.space === 'source') s = [p[0], p[1]];
    else s = compToSource(placements[0], srcW, srcH, p[0], p[1]);
    if (!s) throw new Error('the clip is scaled to zero on the start frame');
    if (s[0] < 0 || s[1] < 0 || s[0] > srcW || s[1] > srcH) throw new Error(`point ${i + 1} is outside the video picture on frame ${start} (source px ${s[0].toFixed(1)}, ${s[1].toFixed(1)} of ${srcW}x${srcH})`);
    return toTrack(s[0], s[1]);
  });

  // Tracker settings in tracking px (the UI / agent give them in source px).
  const pxScale = tw / srcW;
  const opts: Partial<TrackerOptions> = {
    ...(typeof job.featureSize === 'number' && Number.isFinite(job.featureSize) ? { featureRadius: Math.round((job.featureSize * pxScale - 1) / 2) } : {}),
    ...(typeof job.searchSize === 'number' && Number.isFinite(job.searchSize) ? { searchRadius: job.searchSize * pxScale } : {}),
    ...(typeof job.minConfidence === 'number' && Number.isFinite(job.minConfidence) ? { minConfidence: job.minConfidence } : {}),
  };
  const span = trackSourceSpan(views, 0, lastSource);
  const total = (span.hi - span.ref) + (span.ref - span.lo);

  // Decode -> luma at the tracking size.
  const { ctx: c2d } = canvas2d(tw, th);
  const reader = videoDecoderPool.openExportReader();
  const display = { w: meta.width, h: meta.height };
  const decodeLuma8 = async (i: number): Promise<Uint8Array> => {
    check(signal);
    const frame = await withTimeout(reader.decode(clip.video.assetId, i), DECODE_TIMEOUT_MS, `decoding source frame ${i}`);
    try { drawUpright(c2d, frame, meta.rotation, display, tw, th); } finally { frame.close(); }
    const px = c2d.getImageData(0, 0, tw, th).data;
    const out = new Uint8Array(tw * th);
    for (let q = 0, j = 0; q < out.length; q++, j += 4) out[q] = Math.round(0.2126 * px[j] + 0.7152 * px[j + 1] + 0.0722 * px[j + 2]);
    return out;
  };
  const toLuma = (l8: Uint8Array): LumaImage => ({ w: tw, h: th, data: Float32Array.from(l8) });

  const perPoint: Array<Map<number, TrackSample>> = refPts.map(() => new Map());
  let done = 0;
  const tick = (): void => {
    done++;
    if (total > 0) report((95 * done) / total, `Tracking: frame ${done} / ${total}`);
  };
  try {
    report(0, 'Reading the reference frame');
    const refLuma = toLuma(await decodeLuma8(span.ref));
    const fwd = refPts.map(() => new PointTracker(opts));
    const levels = fwd[0].levels;
    const refPyr = buildPyramid(refLuma, levels);
    fwd.forEach((t, i) => {
      const s = t.start(refPyr, refPts[i][0], refPts[i][1]);
      perPoint[i].set(span.ref, s);
      const q = t.featureQuality;
      if (s.status === 'ended') throw new Error(`point ${i + 1} sits on a flat area (no texture to follow): place it on a corner, a mark or a contrasty detail`);
      if (q.texture < WEAK_FEATURE.texture || q.cornerness < WEAK_FEATURE.cornerness) warnings.push(`point ${i + 1} is a weak feature (${q.texture < WEAK_FEATURE.texture ? 'little texture' : 'an edge: it can slide along it'}); a corner or a small contrasty mark tracks better`);
    });
    const bwd = refPts.map((p) => { const t = new PointTracker(opts); t.start(refPyr, p[0], p[1]); return t; });
    const stepAll = (trackers: PointTracker[], i: number, luma: LumaImage): boolean => {
      const pyr = buildPyramid(luma, levels);
      let alive = false;
      trackers.forEach((t, n) => { const s = t.step(pyr); perPoint[n].set(i, s); if (s.status !== 'ended') alive = true; });
      return alive;
    };
    // Forward from the reference.
    for (let i = span.ref + 1; i <= span.hi; i++) {
      const alive = stepAll(fwd, i, toLuma(await decodeLuma8(i)));
      tick();
      if (!alive) break;
    }
    // Backward from the reference, decoded in forward chunks (a backward seek per frame would re-decode a GOP).
    let cur = span.ref - 1;
    let alive = true;
    while (cur >= span.lo && alive) {
      const from = Math.max(span.lo, cur - BACKWARD_CHUNK + 1);
      const chunk: Uint8Array[] = [];
      for (let i = from; i <= cur; i++) chunk.push(await decodeLuma8(i));
      for (let i = cur; i >= from; i--) {
        alive = stepAll(bwd, i, toLuma(chunk[i - from]));
        tick();
        if (!alive) break;
      }
      cur = from - 1;
    }
    // Frames after a track ended (every tracker gave up) hold the last sample as 'ended'.
    perPoint.forEach((m) => {
      for (let i = span.ref + 1; i <= span.hi; i++) { const prev = m.get(i - 1); if (!m.has(i) && prev) m.set(i, { ...prev, status: 'ended', confidence: 0 }); }
      for (let i = span.ref - 1; i >= span.lo; i--) { const next = m.get(i + 1); if (!m.has(i) && next) m.set(i, { ...next, status: 'ended', confidence: 0 }); }
    });
  } finally {
    await reader.close().catch(() => {});
  }
  check(signal);
  report(96, 'Mapping the track to the comp');

  // Comp-space tracks.
  const compTracks: CompTrackSample[][] = [];
  const outTracks: TrackPointSample[][] = [];
  perPoint.forEach((m) => {
    const at = (s: number): SourcePoint | null => {
      const v = m.get(s);
      return v && (v.status === 'tracked' || v.status === 'reference') ? { x: v.x, y: v.y, confidence: v.confidence } : null;
    };
    const anyAt = (s: number): SourcePoint | null => { const v = m.get(s); return v ? { x: v.x, y: v.y, confidence: v.confidence } : null; };
    const ct: CompTrackSample[] = [];
    const ot: TrackPointSample[] = [];
    views.forEach((v, i) => {
      const good = sourcePointAt(v, at);
      const p = good ?? sourcePointAt(v, anyAt) ?? { x: refPts[0][0], y: refPts[0][1], confidence: 0 };
      const [sx, sy] = toSource(p.x, p.y);
      const [cx, cy] = sourceToComp(placements[i], srcW, srcH, sx, sy);
      ct.push({ frame: v.frame, x: cx, y: cy, ok: !!good, confidence: good ? good.confidence : 0 });
      ot.push({ frame: v.frame, x: round3(cx), y: round3(cy), ok: !!good, confidence: round3(good ? good.confidence : p.confidence), sourceFrame: Math.round(v.position * 1000) / 1000, sourceX: round3(sx), sourceY: round3(sy) });
    });
    compTracks.push(ct);
    outTracks.push(ot);
  });

  const a = compTracks[0];
  const both = (i: number): boolean => a[i].ok && (compTracks.length < 2 || compTracks[1][i].ok);
  const confs = a.filter((_, i) => both(i)).map((s) => s.confidence);
  const result: TrackPointResult = {
    layerId: clip.id,
    startFrame: start,
    endFrame: end,
    direction: dir > 0 ? 'forward' : dir < 0 ? 'backward' : 'none',
    firstFrame: Math.min(start, end),
    lastFrame: Math.max(start, end),
    sourceStart: span.lo,
    sourceEnd: span.hi,
    frames: a.length,
    tracked: confs.length,
    lost: a.length - confs.length,
    lostRanges: lostRanges(a.map((s, i) => ({ frame: s.frame, ok: both(i) }))),
    meanConfidence: confs.length ? round3(confs.reduce((x, y) => x + y, 0) / confs.length) : 0,
    minConfidence: confs.length ? round3(Math.min(...confs)) : 0,
    track: outTracks[0],
    ...(outTracks[1] ? { trackB: outTracks[1] } : {}),
    trackWidth: tw,
    trackHeight: th,
    applied: null,
    warnings,
    seconds: 0,
  };
  const kind: TrackTargetKind = job.target ?? (job.targetLayerId ? 'layer' : 'null');
  if (kind !== 'none') {
    if ((job.rotation || job.scale) && compTracks.length < 2) warnings.push('rotation / scale need two points: only position was keyed');
    result.applied = applyTrackResult(result, { target: kind, targetLayerId: job.targetLayerId, rotation: job.rotation, scale: job.scale, offset: job.offset, name: job.name });
  }
  report(100, 'Done');
  result.seconds = Math.round((performance.now() - t0) / 100) / 10;
  return result;
}

/** Join a forward and a backward run placed on the same reference frame (same points) into one result: the
 *  reference sample stays first, then this run's frames, then the other run's. Null when they do not share the
 *  reference (different clip, frame or point count). */
export function mergeTrackResults(a: TrackPointResult, b: TrackPointResult): TrackPointResult | null {
  if (a.layerId !== b.layerId || a.startFrame !== b.startFrame || !!a.trackB !== !!b.trackB) return null;
  // Both tracks of a run cover the same frames in the same order, so one frame filter serves A and B.
  const seen = new Set(a.track.map((s) => s.frame));
  const keep = b.track.map((s) => !seen.has(s.frame));
  const track = [...a.track, ...b.track.filter((_, i) => keep[i])];
  const trackB = a.trackB && b.trackB ? [...a.trackB, ...b.trackB.filter((_, i) => keep[i])] : undefined;
  const both = (i: number): boolean => track[i].ok && (!trackB || trackB[i].ok);
  const confs = track.filter((_, i) => both(i)).map((s) => s.confidence);
  const frames = track.map((s) => s.frame);
  return {
    ...a,
    direction: a.direction === b.direction ? a.direction : 'both',
    sourceStart: Math.min(a.sourceStart, b.sourceStart),
    sourceEnd: Math.max(a.sourceEnd, b.sourceEnd),
    frames: track.length,
    tracked: confs.length,
    lost: track.length - confs.length,
    lostRanges: lostRanges(track.map((s, i) => ({ frame: s.frame, ok: both(i) }))),
    meanConfidence: confs.length ? round3(confs.reduce((x, y) => x + y, 0) / confs.length) : 0,
    minConfidence: confs.length ? round3(Math.min(...confs)) : 0,
    track,
    ...(trackB ? { trackB } : {}),
    firstFrame: Math.min(...frames),
    lastFrame: Math.max(...frames),
    applied: null,
    warnings: [...new Set([...a.warnings, ...b.warnings])],
    seconds: round3(a.seconds + b.seconds),
  };
}

export interface TrackApplyOptions {
  target: 'null' | 'layer';
  targetLayerId?: string;
  rotation?: boolean;
  scale?: boolean;
  offset?: TrackOffset;
  name?: string;
}

/** Bake a finished track (runTrackPoint with target 'none', or a previous result) onto a new controller or a layer,
 *  one undo step (editor.applyPointTrack). The reference frame is the first sample (where the points were placed). */
export function applyTrackResult(result: TrackPointResult, o: TrackApplyOptions): NonNullable<TrackPointResult['applied']> {
  const ed = useEditorStore.getState();
  const layers = ed.composition.layers;
  const clip = layers.find((l) => l.id === result.layerId);
  if (!clip) throw new Error('the tracked clip is gone');
  const a: CompTrackSample[] = result.track;
  const two: CompTrackSample[] | null = result.trackB ?? null;
  const start = result.startFrame;
  const channels = (k: { rotation?: unknown; scale?: unknown }): string[] => ['position', ...(k.rotation ? ['rotation'] : []), ...(k.scale ? ['scale'] : [])];
  if (o.target === 'layer') {
    const tid = o.targetLayerId;
    const target = tid ? layers.find((l) => l.id === tid) : undefined;
    if (!target) throw new Error(`no target layer "${tid ?? ''}"`);
    if (target.id === clip.id) throw new Error('the tracked clip cannot follow its own track (use a new controller, or another layer)');
    let pid = target.parentId;
    const seen = new Set<string>();
    while (pid && !seen.has(pid)) {
      if (pid === clip.id) throw new Error(`"${target.name}" is parented to the tracked clip: it would move twice`);
      seen.add(pid);
      pid = layers.find((l) => l.id === pid)?.parentId ?? null;
    }
    const p0 = evaluateVec2(target.transform.position, start);
    const keys = buildTrackKeys(a, two, 0, {
      position: target.parentId ? chainToComp(parentChainAt(target, layers, start), p0) : p0,
      rotation: evaluateNumber(target.transform.rotation, start),
      scale: evaluateVec2(target.transform.scale, start),
    }, {
      offset: o.offset ?? 'keep', rotation: o.rotation === true, scale: o.scale === true,
      ...(target.parentId ? { toLocal: (f: number, p: Pt) => compToChain(parentChainAt(target, layers, f), p) } : {}),
    });
    if (!keys.keyed) throw new Error('the point was not tracked on any frame: nothing to key');
    ed.applyPointTrack(target.id, keys);
    return { target: 'layer', layerId: target.id, channels: channels(keys), keys: keys.keyed };
  }
  const keys = buildTrackKeys(a, two, 0, { position: [a[0].x, a[0].y], rotation: 0, scale: [1, 1] }, {
    offset: o.offset ?? 'none', rotation: o.rotation === true, scale: o.scale === true,
  });
  if (!keys.keyed) throw new Error('the point was not tracked on any frame: nothing to key');
  const id = ed.applyPointTrack(null, keys, { name: (o.name && o.name.trim()) || `${clip.name} track`, inPoint: clip.inPoint, outPoint: clip.outPoint });
  return { target: 'null', layerId: id, channels: channels(keys), keys: keys.keyed };
}

const round3 = (v: number): number => Math.round(v * 1000) / 1000;
