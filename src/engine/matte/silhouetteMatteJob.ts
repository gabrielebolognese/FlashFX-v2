// B97: "Create silhouette matte" for a video LAYER, shared by the Inspector / clip-menu modal and the agent
// action (agent.createSilhouetteMatte): which source frames the clip shows (its own timing through the real
// resolver helper), the bake (matteBake.ts), then the one-undo-step placement over the clip
// (editor.addSilhouetteMatteLayer).

import type { VideoLayer, Layer } from '../../core/types';
import { videoLayerSourceFrame } from '../../core/interpolation';
import { sourceFrameSpan, sanitizeMatteRefine, type MatteApplyMode, type MatteModelId, type MatteRefine } from '../../core/matte/silhouetteMatte';
import { bakeSilhouetteMatte, type MatteBakeProgress, type MatteBakeResult } from './matteBake';
import { useEditorStore } from '../../store/editor';
import { useMediaPoolStore } from '../../store/mediaPool';

/** The source frames [startFrame, endFrame] a clip shows over the comp frames [compStart, compEnd]
 *  (default: the whole clip), plus that comp range clamped into the clip. */
export function clipSourceRange(layer: VideoLayer, compFps: number, compStart?: number, compEnd?: number): { startFrame: number; endFrame: number; compStart: number; compEnd: number } {
  const lastFrame = Math.max(layer.inPoint, layer.outPoint - 1);
  let a = Math.round(typeof compStart === 'number' && Number.isFinite(compStart) ? compStart : layer.inPoint);
  let b = Math.round(typeof compEnd === 'number' && Number.isFinite(compEnd) ? compEnd : lastFrame);
  if (a > b) [a, b] = [b, a];
  a = Math.max(layer.inPoint, Math.min(lastFrame, a));
  b = Math.max(layer.inPoint, Math.min(lastFrame, b));
  const frames: number[] = [];
  for (let f = a; f <= b; f++) frames.push(videoLayerSourceFrame(layer, f, compFps));
  const span = sourceFrameSpan(frames) ?? { startFrame: 0, endFrame: 0 };
  return { ...span, compStart: a, compEnd: b };
}

export interface SilhouetteMatteJob {
  layerId: string;
  model: MatteModelId;
  refine?: Partial<MatteRefine>;
  /** Comp frames inside the clip (default: the whole clip). */
  compStart?: number;
  compEnd?: number;
  apply?: MatteApplyMode;
  invert?: boolean;
  maxSize?: number;
  name?: string;
  projectId: string;
  signal?: AbortSignal;
  onProgress?: (p: MatteBakeProgress) => void;
}

export interface SilhouetteMatteJobResult extends MatteBakeResult {
  refine: MatteRefine;
  layerId?: string;
  trackMatte?: 'luma' | 'lumaInv';
}

/** Bake the clip's silhouette matte and (apply 'trackMatte' / 'layer') place it over the clip. */
export async function runSilhouetteMatte(job: SilhouetteMatteJob): Promise<SilhouetteMatteJobResult> {
  const ed = useEditorStore.getState();
  const layer: Layer | undefined = ed.composition.layers.find((l) => l.id === job.layerId);
  if (!layer) throw new Error(`no layer "${job.layerId}"`);
  if (layer.type !== 'video') throw new Error(`"${layer.name}" is a ${layer.type} layer: a silhouette matte needs a video layer`);
  const range = clipSourceRange(layer, ed.composition.settings.frameRate, job.compStart, job.compEnd);
  const refine = sanitizeMatteRefine(job.refine);
  const name = (job.name && job.name.trim()) || `${layer.name} matte`;
  const made = await bakeSilhouetteMatte({
    assetId: layer.video.assetId, startFrame: range.startFrame, endFrame: range.endFrame, model: job.model, refine,
    projectId: job.projectId, name, maxSize: job.maxSize, signal: job.signal, onProgress: job.onProgress,
  });
  useMediaPoolStore.getState().onRefresh?.();
  const apply = job.apply ?? 'trackMatte';
  if (apply === 'none') return { ...made, refine };
  const layerId = useEditorStore.getState().addSilhouetteMatteLayer(layer.id, made.assetId, { mode: apply, invert: job.invert === true, name });
  if (!layerId) throw new Error('the matte asset was created (it is in the media pool) but could not be placed: the clip was removed while baking');
  return { ...made, refine, layerId, ...(apply === 'trackMatte' ? { trackMatte: job.invert ? 'lumaInv' as const : 'luma' as const } : {}) };
}
