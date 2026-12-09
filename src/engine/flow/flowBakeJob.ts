// B98: "Bake flow frames" for a video LAYER, shared by the Inspector / clip-menu modal and the agent action
// (agent.bakeFlowFrames): which source frames the clip shows and how slowly (its own timing through the real
// resolver helper), the bake (bakeFlowFrames.ts), then the one-undo-step attach (editor.setVideoFlowBake).

import type { Layer, VideoLayer } from '../../core/types';
import { videoLayerSourcePosition } from '../../core/interpolation';
import { autoFlowFactor, FLOW_MAX_FACTOR, FLOW_MIN_FACTOR, type FlowQuality } from '../../core/flow/flowBake';
import { bakeFlowFrames, type FlowBakeProgress, type FlowBakeResult } from './bakeFlowFrames';
import { useEditorStore } from '../../store/editor';
import { useMediaPoolStore } from '../../store/mediaPool';

export interface ClipFlowRange {
  /** Source frames the bake must cover (decoder indices, inclusive). */
  startFrame: number;
  endFrame: number;
  /** The comp range, clamped into the clip. */
  compStart: number;
  compEnd: number;
  /** In-betweens per source frame so the slowest stretch gets a new frame every comp frame. */
  autoFactor: number;
  /** Slowest source advance per comp frame over the range (1 = real time, 0.2 = 5x slow motion). */
  slowestStep: number;
}

/** The source span (fractional positions floored / ceiled) a clip shows over comp frames [compStart, compEnd]
 *  (default: the whole clip) and the factor its slowest stretch needs. */
export function clipFlowRange(layer: VideoLayer, compFps: number, compStart?: number, compEnd?: number): ClipFlowRange {
  const lastFrame = Math.max(layer.inPoint, layer.outPoint - 1);
  let a = Math.round(typeof compStart === 'number' && Number.isFinite(compStart) ? compStart : layer.inPoint);
  let b = Math.round(typeof compEnd === 'number' && Number.isFinite(compEnd) ? compEnd : lastFrame);
  if (a > b) [a, b] = [b, a];
  a = Math.max(layer.inPoint, Math.min(lastFrame, a));
  b = Math.max(layer.inPoint, Math.min(lastFrame, b));
  const last = Math.max(0, Math.round(layer.video.sourceDuration * layer.video.sourceFrameRate) - 1);
  let lo = Infinity;
  let hi = -Infinity;
  const steps: number[] = [];
  let prev: number | null = null;
  for (let f = a; f <= b; f++) {
    const p = videoLayerSourcePosition(layer, f, compFps);
    if (p < lo) lo = p;
    if (p > hi) hi = p;
    if (prev != null) steps.push(Math.abs(p - prev));
    prev = p;
  }
  let startFrame = Math.max(0, Math.floor(lo + 1e-6));
  let endFrame = Math.min(last, Math.ceil(hi - 1e-6));
  // A bake needs a pair: a frozen / one-frame range gets the next frame (or the previous one at the source end).
  if (endFrame <= startFrame) {
    if (startFrame < last) endFrame = startFrame + 1;
    else startFrame = Math.max(0, endFrame - 1);
  }
  const slow = steps.filter((s) => s > 1e-6);
  return {
    startFrame, endFrame, compStart: a, compEnd: b,
    autoFactor: autoFlowFactor(steps),
    slowestStep: slow.length ? Math.min(...slow) : 1,
  };
}

export interface FlowBakeJob {
  layerId: string;
  projectId: string;
  /** Comp frames inside the clip (default: the whole clip). Ignored when sourceStart / sourceEnd are given. */
  compStart?: number;
  compEnd?: number;
  /** Explicit source frames (decoder indices). */
  sourceStart?: number;
  sourceEnd?: number;
  /** In-betweens per source frame (2..16) or 'auto' (default: from the clip's slowest stretch). */
  factor?: number | 'auto';
  quality?: FlowQuality;
  name?: string;
  /** Attach the bake to the layer (default true). */
  apply?: boolean;
  signal?: AbortSignal;
  onProgress?: (p: FlowBakeProgress) => void;
}

export interface FlowBakeJobResult extends FlowBakeResult {
  layerId: string;
  applied: boolean;
  /** The clip's slowest source advance per comp frame over the baked comp range. */
  slowestStep: number;
}

/** Bake the clip's flow frames and (apply, default) attach them to the clip in one undo step. */
export async function runFlowBake(job: FlowBakeJob): Promise<FlowBakeJobResult> {
  const ed = useEditorStore.getState();
  const layer: Layer | undefined = ed.composition.layers.find((l) => l.id === job.layerId);
  if (!layer) throw new Error(`no layer "${job.layerId}"`);
  if (layer.type !== 'video') throw new Error(`"${layer.name}" is a ${layer.type} layer: flow frames need a video layer`);
  const range = clipFlowRange(layer, ed.composition.settings.frameRate, job.compStart, job.compEnd);
  const explicit = typeof job.sourceStart === 'number' || typeof job.sourceEnd === 'number';
  const startFrame = explicit ? Math.round(job.sourceStart ?? range.startFrame) : range.startFrame;
  const endFrame = explicit ? Math.round(job.sourceEnd ?? range.endFrame) : range.endFrame;
  const factor = typeof job.factor === 'number' ? Math.max(FLOW_MIN_FACTOR, Math.min(FLOW_MAX_FACTOR, Math.round(job.factor))) : range.autoFactor;
  const name = (job.name && job.name.trim()) || `${layer.name} flow x${factor}`;
  const made = await bakeFlowFrames({
    assetId: layer.video.assetId, startFrame, endFrame, factor, quality: job.quality ?? 'standard',
    projectId: job.projectId, name, signal: job.signal, onProgress: job.onProgress,
  });
  useMediaPoolStore.getState().onRefresh?.();
  if (job.apply === false) return { ...made, layerId: layer.id, applied: false, slowestStep: range.slowestStep };
  const ok = useEditorStore.getState().setVideoFlowBake(layer.id, {
    assetId: made.assetId, startFrame: made.startFrame, endFrame: made.endFrame, factor: made.factor, quality: made.quality,
  });
  if (!ok) throw new Error('the slow-motion asset was created (it is in the media pool) but could not be attached: the clip was removed while baking');
  return { ...made, layerId: layer.id, applied: true, slowestStep: range.slowestStep };
}
