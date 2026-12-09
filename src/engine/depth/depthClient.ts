// B100: main-thread client of the depth worker (depthWorker.ts). One worker, one loaded model; requests matched by
// id. A model that cannot load rejects with a readable error (never a silent flat depth map). A model that fails to
// RUN on WebGPU is reloaded on WASM in a fresh worker and the picture retried once (like the B97 segmenter).
import type { DepthBackend, DepthWorkerInbound, DepthWorkerOutbound } from './depthWorker';
import { DEPTH_MODELS, type DepthModelId } from '../../core/depth/depthModels';

export type { DepthBackend };

export interface DepthEstimatorInfo { model: DepthModelId; backend: DepthBackend; dtype: string }
export interface DepthPrediction { depth: Float32Array; width: number; height: number }

let worker: Worker | null = null;
let ready: DepthEstimatorInfo | null = null;
let loadWaiters: { resolve: (i: DepthEstimatorInfo) => void; reject: (e: Error) => void; onDownload?: (p: number) => void } | null = null;
const pending = new Map<number, { resolve: (r: DepthPrediction) => void; reject: (e: Error) => void }>();
let nextId = 1;

function fail(err: Error): void {
  loadWaiters?.reject(err);
  loadWaiters = null;
  for (const p of pending.values()) p.reject(err);
  pending.clear();
}

function getWorker(): Worker {
  if (worker) return worker;
  try {
    worker = new Worker(new URL('./depthWorker.ts', import.meta.url), { type: 'module' });
  } catch (err) {
    throw new Error(`the depth worker failed to start: ${err instanceof Error ? err.message : String(err)}`);
  }
  worker.addEventListener('message', (event: MessageEvent<DepthWorkerOutbound>) => {
    const msg = event.data;
    if (msg.type === 'download') loadWaiters?.onDownload?.(msg.progress);
    else if (msg.type === 'ready') {
      ready = { model: msg.model, backend: msg.backend, dtype: msg.dtype };
      loadWaiters?.resolve(ready);
      loadWaiters = null;
    } else if (msg.type === 'depth') {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      p?.resolve({ depth: new Float32Array(msg.depth), width: msg.width, height: msg.height });
    } else if (msg.type === 'error') {
      if (msg.stage === 'load') {
        ready = null;
        loadWaiters?.reject(new Error(`the depth model could not be loaded (${msg.message}). Check the connection (the model downloads on first use) and try again.`));
        loadWaiters = null;
      } else if (msg.id !== undefined) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        p?.reject(new Error(`depth estimation failed: ${msg.message}`));
      }
    }
  });
  worker.addEventListener('error', (e) => {
    const err = new Error(`the depth worker crashed${e.message ? `: ${e.message}` : ''}`);
    disposeDepthEstimator();
    fail(err);
  });
  return worker;
}

/** Load (or reuse) `model`. `onDownload` gets 0..100 while weights download; `backend` 'wasm' skips WebGPU. */
export function loadDepthEstimator(model: DepthModelId, onDownload?: (percent: number) => void, backend?: DepthBackend): Promise<DepthEstimatorInfo> {
  if (!DEPTH_MODELS[model]) return Promise.reject(new Error(`unknown depth model "${model}"`));
  if (ready && ready.model === model && (!backend || ready.backend === backend)) return Promise.resolve(ready);
  if (loadWaiters) return Promise.reject(new Error('the depth model is still loading'));
  const w = getWorker();
  return new Promise<DepthEstimatorInfo>((resolve, reject) => {
    loadWaiters = { resolve, reject, onDownload };
    w.postMessage({ type: 'load', model, backend } satisfies DepthWorkerInbound);
  });
}

export function currentDepthEstimator(): DepthEstimatorInfo | null {
  return ready;
}

function postEstimate(rgba: Uint8ClampedArray, width: number, height: number): Promise<DepthPrediction> {
  if (!worker || !ready) return Promise.reject(new Error('no depth model is loaded'));
  const id = nextId++;
  const buf = rgba.buffer as ArrayBuffer;
  return new Promise<DepthPrediction>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker!.postMessage({ type: 'estimate', id, rgba: buf, width, height } satisfies DepthWorkerInbound, [buf]);
  });
}

/** The model's raw prediction for one RGBA picture (relative inverse depth, larger = nearer, model resolution). */
export async function estimateDepth(rgba: Uint8ClampedArray, width: number, height: number): Promise<DepthPrediction> {
  const keep = ready?.backend === 'webgpu' ? rgba.slice() : null;
  try {
    return await postEstimate(rgba, width, height);
  } catch (err) {
    if (!keep || !ready || ready.backend !== 'webgpu') throw err;
    const model = ready.model;
    disposeDepthEstimator();
    await loadDepthEstimator(model, undefined, 'wasm');
    return postEstimate(keep, width, height);
  }
}

/** Terminate the worker (frees the model). The next load starts a fresh one. */
export function disposeDepthEstimator(): void {
  if (worker) worker.terminate();
  worker = null;
  ready = null;
}
