// B100 depth from a single frame: the model registry and the size plan of a depth bake. Pure (shared by the worker,
// the job, the agent action and the harnesses).

export type DepthModelId = 'depth-anything-v2-small';

export interface DepthModelInfo {
  /** Hugging Face repo (ONNX weights for transformers.js). */
  repo: string;
  label: string;
  license: string;
}

/** Depth Anything V2 Small: monocular relative depth (affine-invariant inverse depth, larger = nearer). */
export const DEPTH_MODELS: Record<DepthModelId, DepthModelInfo> = {
  'depth-anything-v2-small': { repo: 'onnx-community/depth-anything-v2-small', label: 'Depth Anything V2 Small', license: 'Apache-2.0' },
};

export const DEPTH_MODEL_IDS = Object.keys(DEPTH_MODELS) as DepthModelId[];
export const DEFAULT_DEPTH_MODEL: DepthModelId = 'depth-anything-v2-small';

export function isDepthModelId(v: unknown): v is DepthModelId {
  return typeof v === 'string' && (DEPTH_MODEL_IDS as string[]).includes(v);
}

/** The picture handed to the model: scaled down so its long side is at most `maxLong` (the processor resizes to
 *  about 518 px on the short side anyway; a bigger input only costs the transfer). */
export function depthInputSize(w: number, h: number, maxLong = 1036): { width: number; height: number } {
  const s = Math.min(1, maxLong / Math.max(1, w, h));
  return { width: Math.max(1, Math.round(w * s)), height: Math.max(1, Math.round(h * s)) };
}

/** The baked depth-map image: the picture's size, capped at `maxLong` on the long side. */
export function depthAssetSize(w: number, h: number, maxLong = 2048): { width: number; height: number } {
  const s = Math.min(1, maxLong / Math.max(1, w, h));
  return { width: Math.max(1, Math.round(w * s)), height: Math.max(1, Math.round(h * s)) };
}
