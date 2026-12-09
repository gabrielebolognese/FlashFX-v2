// B100: "Estimate depth" and "Create depth plane" for an image or video LAYER, shared by the Inspector Depth section
// and the agent actions (agent.estimateDepth / agent.addDepthPlane). Browser-only: decodes the picture (an image
// asset, or the clip's source frame at a comp frame through the export reader, drawn upright), runs the depth
// model in the worker (depthClient.ts), normalizes the prediction and resamples it in the pure core
// (core/scene3d/depthPlane.ts), and imports the depth map as a grey PNG image asset (white = near) so it lives in
// the media pool, saves with the project and rides in the .ffx. The plane bakes its vertex grid from the float
// prediction (or from an existing depth-map asset) and is placed by editor.addScene3DDepthPlane in one undo step.

import type { Layer } from '../../core/types';
import { videoLayerSourceFrame } from '../../core/interpolation';
import { DEFAULT_DEPTH_MODEL, DEPTH_MODELS, depthAssetSize, depthInputSize, type DepthModelId } from '../../core/depth/depthModels';
import {
  depthGridFromMap, depthGridSize, depthMapToRgba, encodeDepthGrid, normalizeDepthMap, resampleMapBilinear, rgbaToDepthMap,
  DEPTH_GRID_DEFAULT,
} from '../../core/scene3d/depthPlane';
import type { Scene3DDepthEdge } from '../../core/scene3d/types';
import { mediaAssetManager } from '../media/assetManager';
import { videoDecoderPool } from '../video/videoDecoderPool';
import { canvas2d, drawUpright } from '../video/uprightFrame';
import { currentDepthEstimator, estimateDepth, loadDepthEstimator, type DepthBackend } from './depthClient';
import { useEditorStore } from '../../store/editor';
import { useMediaPoolStore } from '../../store/mediaPool';

export interface DepthJobProgress {
  phase: 'model' | 'read' | 'estimate' | 'save' | 'place';
  /** 0..100 */
  percent: number;
  message: string;
}

const CANCELLED = 'Depth estimate cancelled';
/** The first estimate includes the model's WebGPU pipeline compiles. */
const ESTIMATE_TIMEOUT_MS = 300_000;

function check(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error(CANCELLED);
}

function withTimeout<T>(p: Promise<T>, ms: number, what: string, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} timed out after ${Math.round(ms / 1000)} s`)), ms);
    const onAbort = (): void => { clearTimeout(timer); reject(new Error(CANCELLED)); };
    signal?.addEventListener('abort', onAbort, { once: true });
    p.then(
      (v) => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); resolve(v); },
      (e) => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); reject(e); },
    );
  });
}

/** The picture a layer shows: an image layer's asset, or the source frame a video layer shows at `compFrame`
 *  (clamped into the clip). Display (upright) size. */
export interface DepthPicture {
  kind: 'image' | 'video';
  layerId: string;
  assetId: string;
  sourceFrame?: number;
  compFrame?: number;
  width: number;
  height: number;
}

export function depthPictureForLayer(layer: Layer, compFrame: number | undefined, fps: number): DepthPicture {
  if (layer.type === 'image') {
    return { kind: 'image', layerId: layer.id, assetId: layer.image.assetId, width: layer.image.sourceWidth, height: layer.image.sourceHeight };
  }
  if (layer.type === 'video') {
    const last = Math.max(layer.inPoint, layer.outPoint - 1);
    const f = Math.max(layer.inPoint, Math.min(last, Math.round(typeof compFrame === 'number' && Number.isFinite(compFrame) ? compFrame : layer.inPoint)));
    return { kind: 'video', layerId: layer.id, assetId: layer.video.assetId, sourceFrame: videoLayerSourceFrame(layer, f, fps), compFrame: f, width: layer.video.sourceWidth, height: layer.video.sourceHeight };
  }
  throw new Error(`"${layer.name}" is a ${layer.type} layer: depth comes from an image or video layer`);
}

/** Decode the picture upright into RGBA at w x h. */
async function readPicture(pic: DepthPicture, w: number, h: number): Promise<Uint8ClampedArray> {
  const { ctx } = canvas2d(w, h);
  if (pic.kind === 'image') {
    const bitmap = await mediaAssetManager.ensureImageBitmap(pic.assetId);
    if (!bitmap) throw new Error('the image could not be decoded');
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(bitmap, 0, 0, w, h);
  } else {
    const meta = videoDecoderPool.getMetadata(pic.assetId);
    if (!meta) throw new Error('the video is not loaded yet (open the project and try again)');
    const reader = videoDecoderPool.openExportReader();
    try {
      const frame = await reader.decode(pic.assetId, pic.sourceFrame ?? 0);
      try { drawUpright(ctx, frame, meta.rotation, { w: pic.width, h: pic.height }, w, h); } finally { frame.close(); }
    } finally {
      await reader.close();
    }
  }
  return ctx.getImageData(0, 0, w, h).data;
}

async function encodePng(rgba: Uint8ClampedArray, w: number, h: number): Promise<Blob> {
  const { canvas, ctx } = canvas2d(w, h);
  ctx.putImageData(new ImageData(new Uint8ClampedArray(rgba), w, h), 0, 0);
  return canvas.convertToBlob({ type: 'image/png' });
}

export interface DepthEstimateJob {
  layerId: string;
  /** Comp frame of a video layer (default its in-point). */
  frame?: number;
  model?: DepthModelId;
  projectId: string;
  name?: string;
  signal?: AbortSignal;
  onProgress?: (p: DepthJobProgress) => void;
}

export interface DepthEstimateResult {
  /** The depth-map image asset (grey PNG, white = near). */
  assetId: string;
  name: string;
  width: number;
  height: number;
  layerId: string;
  source: 'image' | 'video';
  sourceFrame?: number;
  compFrame?: number;
  model: DepthModelId;
  backend: DepthBackend;
  dtype: string;
  /** The model's output size. */
  modelWidth: number;
  modelHeight: number;
  /** Mean normalized depth (0 far .. 1 near) of the map. */
  meanDepth: number;
  seconds: number;
}

/** Estimate + bake; also returns the normalized float map (at the asset size) for a plane's grid. */
async function estimateInternal(job: DepthEstimateJob): Promise<{ result: DepthEstimateResult; depth: Float32Array; picture: DepthPicture }> {
  const t0 = performance.now();
  const report = (phase: DepthJobProgress['phase'], percent: number, message: string) => job.onProgress?.({ phase, percent, message });
  const ed = useEditorStore.getState();
  const layer = ed.composition.layers.find((l) => l.id === job.layerId);
  if (!layer) throw new Error(`no layer "${job.layerId}"`);
  const picture = depthPictureForLayer(layer, job.frame, ed.composition.settings.frameRate);
  if (!(picture.width > 0 && picture.height > 0)) throw new Error('the picture has no size (is the media loaded?)');
  const model = job.model ?? DEFAULT_DEPTH_MODEL;
  const info = DEPTH_MODELS[model];
  if (!info) throw new Error(`unknown depth model "${model}"`);

  report('model', 0, `Loading the ${info.label} model`);
  await withTimeout(loadDepthEstimator(model, (p) => report('model', Math.min(40, p * 0.4), `Downloading the ${info.label} model (${Math.round(p)}%)`)), 600_000, 'loading the depth model', job.signal);
  check(job.signal);

  report('read', 42, picture.kind === 'video' ? `Reading source frame ${picture.sourceFrame}` : 'Reading the image');
  const input = depthInputSize(picture.width, picture.height);
  const rgba = await readPicture(picture, input.width, input.height);
  check(job.signal);

  report('estimate', 50, 'Estimating depth');
  const pred = await withTimeout(estimateDepth(rgba, input.width, input.height), ESTIMATE_TIMEOUT_MS, 'estimating depth', job.signal);
  check(job.signal);
  const backendInfo = currentDepthEstimator();

  report('save', 85, 'Saving the depth map');
  const out = depthAssetSize(picture.width, picture.height);
  // Normalize at the model's resolution (the quantiles see the prediction itself), then resample to the picture.
  const depth = resampleMapBilinear(normalizeDepthMap(pred.depth), pred.width, pred.height, out.width, out.height);
  let mean = 0;
  for (let i = 0; i < depth.length; i++) mean += depth[i];
  mean /= Math.max(1, depth.length);
  const name = (job.name && job.name.trim()) || `${layer.name} depth${picture.kind === 'video' ? ` f${picture.compFrame}` : ''}`;
  const blob = await encodePng(depthMapToRgba(depth), out.width, out.height);
  check(job.signal);
  const { assetId } = await mediaAssetManager.importImage(new File([blob], `${name}.png`, { type: 'image/png' }), job.projectId);
  useMediaPoolStore.getState().onRefresh?.();
  report('save', 95, 'Depth map saved');
  return {
    depth,
    picture,
    result: {
      assetId, name, width: out.width, height: out.height, layerId: layer.id, source: picture.kind,
      ...(picture.kind === 'video' ? { sourceFrame: picture.sourceFrame, compFrame: picture.compFrame } : {}),
      model, backend: backendInfo?.backend ?? 'wasm', dtype: backendInfo?.dtype ?? '', modelWidth: pred.width, modelHeight: pred.height,
      meanDepth: Math.round(mean * 1e4) / 1e4, seconds: Math.round((performance.now() - t0) / 100) / 10,
    },
  };
}

/** Estimate the depth of a layer's picture and bake it into a depth-map image asset. */
export async function runDepthEstimate(job: DepthEstimateJob): Promise<DepthEstimateResult> {
  return (await estimateInternal(job)).result;
}

export interface DepthPlaneJob extends DepthEstimateJob {
  /** Use this depth-map image asset instead of estimating (white = near). */
  depthAssetId?: string;
  /** Add the plane to this scene3d layer (default: a new scene layer). */
  sceneLayerId?: string | null;
  /** Vertices along the picture's long side (default 160, 2..256). */
  resolution?: number;
  depthScale?: number;
  edge?: Scene3DDepthEdge;
  edgeThreshold?: number;
  fit?: 'source' | 'frame';
  hideSource?: boolean;
}

export interface DepthPlaneResult {
  sceneLayerId: string;
  nodeId: string;
  depthAssetId: string;
  /** True when this call ran the model (false = an existing depth map was used). */
  estimated: boolean;
  estimate?: DepthEstimateResult;
  cols: number;
  rows: number;
  texture: 'image' | 'video';
  seconds: number;
}

/** Estimate (or read) the depth of a layer's picture and add a depth plane textured by it. */
export async function runDepthPlane(job: DepthPlaneJob): Promise<DepthPlaneResult> {
  const t0 = performance.now();
  const ed = useEditorStore.getState();
  const layer = ed.composition.layers.find((l) => l.id === job.layerId);
  if (!layer) throw new Error(`no layer "${job.layerId}"`);
  const picture = depthPictureForLayer(layer, job.frame, ed.composition.settings.frameRate);
  if (job.sceneLayerId) {
    const sl = ed.composition.layers.find((l) => l.id === job.sceneLayerId);
    if (!sl || sl.type !== 'scene3d') throw new Error(`"${job.sceneLayerId}" is not a 3D scene layer`);
  }
  let depth: Float32Array, dw: number, dh: number, depthAssetId: string;
  let estimate: DepthEstimateResult | undefined;
  if (job.depthAssetId) {
    const bitmap = await mediaAssetManager.ensureImageBitmap(job.depthAssetId);
    if (!bitmap) throw new Error(`no image asset "${job.depthAssetId}" (agent.estimateDepth returns one)`);
    dw = bitmap.width; dh = bitmap.height;
    const { ctx } = canvas2d(dw, dh);
    ctx.drawImage(bitmap, 0, 0);
    depth = rgbaToDepthMap(ctx.getImageData(0, 0, dw, dh).data, dw, dh);
    depthAssetId = job.depthAssetId;
  } else {
    const made = await estimateInternal(job);
    estimate = made.result;
    depth = made.depth;
    dw = made.result.width; dh = made.result.height;
    depthAssetId = made.result.assetId;
  }
  check(job.signal);
  job.onProgress?.({ phase: 'place', percent: 97, message: 'Building the depth plane' });
  const aspect = picture.width / picture.height;
  const { cols, rows } = depthGridSize(aspect, job.resolution ?? DEPTH_GRID_DEFAULT);
  const grid = encodeDepthGrid(depthGridFromMap(depth, dw, dh, cols, rows), cols, rows);
  const placed = useEditorStore.getState().addScene3DDepthPlane(job.sceneLayerId ?? null, {
    grid, aspect, sourceLayerId: layer.id, depthAssetId,
    ...(job.depthScale !== undefined ? { depthScale: job.depthScale } : {}),
    ...(job.edge !== undefined ? { edge: job.edge } : {}),
    ...(job.edgeThreshold !== undefined ? { edgeThreshold: job.edgeThreshold } : {}),
    ...(job.fit !== undefined ? { fit: job.fit } : {}),
    ...(picture.compFrame !== undefined ? { frame: picture.compFrame } : {}),
    ...(job.hideSource ? { hideSource: true } : {}),
    ...(job.name ? { name: job.name } : {}),
  });
  return {
    sceneLayerId: placed.layerId, nodeId: placed.nodeId, depthAssetId, estimated: !!estimate, ...(estimate ? { estimate } : {}),
    cols, rows, texture: picture.kind, seconds: Math.round((performance.now() - t0) / 100) / 10,
  };
}
