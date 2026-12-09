// B97: main-thread client of the silhouette segmentation worker (matteWorker.ts). One worker, one loaded
// model at a time; requests are matched by id. A model that cannot load rejects with a readable error
// (never a silent empty matte).
import type { MatteWorkerInbound, MatteWorkerOutbound, MatteBackend } from './matteWorker';
import { MATTE_MODELS, type MatteModelId } from '../../core/matte/silhouetteMatte';

export type { MatteBackend };

export interface SegmenterInfo { model: MatteModelId; backend: MatteBackend; dtype: string }

let worker: Worker | null = null;
let ready: SegmenterInfo | null = null;
let loadWaiters: { resolve: (i: SegmenterInfo) => void; reject: (e: Error) => void; onDownload?: (p: number) => void } | null = null;
const pending = new Map<number, { resolve: (mask: Uint8Array) => void; reject: (e: Error) => void }>();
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
    worker = new Worker(new URL('./matteWorker.ts', import.meta.url), { type: 'module' });
  } catch (err) {
    throw new Error(`the segmentation worker failed to start: ${err instanceof Error ? err.message : String(err)}`);
  }
  worker.addEventListener('message', (event: MessageEvent<MatteWorkerOutbound>) => {
    const msg = event.data;
    if (msg.type === 'download') loadWaiters?.onDownload?.(msg.progress);
    else if (msg.type === 'ready') {
      ready = { model: msg.model, backend: msg.backend, dtype: msg.dtype };
      loadWaiters?.resolve(ready);
      loadWaiters = null;
    } else if (msg.type === 'mask') {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      p?.resolve(new Uint8Array(msg.mask));
    } else if (msg.type === 'error') {
      if (msg.stage === 'load') {
        ready = null;
        loadWaiters?.reject(new Error(`the segmentation model could not be loaded (${msg.message}). Check the connection (the model downloads on first use) and try again.`));
        loadWaiters = null;
      } else if (msg.id !== undefined) {
        const p = pending.get(msg.id);
        pending.delete(msg.id);
        p?.reject(new Error(`segmentation failed: ${msg.message}`));
      }
    }
  });
  worker.addEventListener('error', (e) => {
    const err = new Error(`the segmentation worker crashed${e.message ? `: ${e.message}` : ''}`);
    disposeSegmenter();
    fail(err);
  });
  return worker;
}

/** Load (or reuse) `model` in the worker. `onDownload` gets 0..100 while weights download; `backend`
 *  'wasm' skips WebGPU. */
export function loadSegmenter(model: MatteModelId, onDownload?: (percent: number) => void, backend?: MatteBackend): Promise<SegmenterInfo> {
  if (!MATTE_MODELS[model]) return Promise.reject(new Error(`unknown matte model "${model}"`));
  if (ready && ready.model === model && (!backend || ready.backend === backend)) return Promise.resolve(ready);
  if (loadWaiters) return Promise.reject(new Error('another segmentation model is still loading'));
  const w = getWorker();
  return new Promise<SegmenterInfo>((resolve, reject) => {
    loadWaiters = { resolve, reject, onDownload };
    w.postMessage({ type: 'load', model, backend } satisfies MatteWorkerInbound);
  });
}

/** The loaded model + backend (it can move from WebGPU to WASM during a bake). */
export function currentSegmenter(): SegmenterInfo | null {
  return ready;
}

function postSegment(rgba: Uint8ClampedArray, width: number, height: number, outW: number, outH: number): Promise<Uint8Array> {
  if (!worker || !ready) return Promise.reject(new Error('no segmentation model is loaded'));
  const id = nextId++;
  const buf = rgba.buffer as ArrayBuffer;
  return new Promise<Uint8Array>((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker!.postMessage({ type: 'segment', id, rgba: buf, width, height, outW, outH } satisfies MatteWorkerInbound, [buf]);
  });
}

/** Segment one RGBA frame; resolves with a soft mask (0..255) at outW x outH. A model that fails to RUN on
 *  WebGPU is reloaded on WASM in a fresh worker (onnxruntime keeps reporting the stale WebGPU error in the
 *  old one) and the frame is retried once. */
export async function segmentFrame(rgba: Uint8ClampedArray, width: number, height: number, outW: number, outH: number): Promise<Uint8Array> {
  const keep = ready?.backend === 'webgpu' ? rgba.slice() : null;
  try {
    return await postSegment(rgba, width, height, outW, outH);
  } catch (err) {
    if (!keep || !ready || ready.backend !== 'webgpu') throw err;
    const model = ready.model;
    disposeSegmenter();
    await loadSegmenter(model, undefined, 'wasm');
    return postSegment(keep, width, height, outW, outH);
  }
}

/** Terminate the worker (frees the model). The next load starts a fresh one. */
export function disposeSegmenter(): void {
  if (worker) worker.terminate();
  worker = null;
  ready = null;
}
