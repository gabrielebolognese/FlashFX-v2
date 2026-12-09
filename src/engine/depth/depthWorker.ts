/// <reference lib="webworker" />
// B100 depth from a single frame: monocular depth estimation in a worker (transformers.js, WebGPU with a WASM
// fallback), the same runtime setup as the B97 matte worker. The worker only turns a picture into the model's raw
// prediction (relative inverse depth at the model's resolution); normalization, resampling and the grid live in
// the pure core (core/scene3d/depthPlane.ts) so they are harnessed and identical in every bake.
import {
  AutoModelForDepthEstimation,
  AutoProcessor,
  RawImage,
  Tensor,
  env,
  type PreTrainedModel,
  type Processor,
  type ProgressInfo,
} from '@huggingface/transformers';
import { DEPTH_MODELS, type DepthModelId } from '../../core/depth/depthModels';

env.allowLocalModels = false;
const MODELS_BASE = (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_MODELS_BASE_URL;
if (MODELS_BASE) {
  env.allowRemoteModels = true;
  env.remoteHost = MODELS_BASE;
}
if (env.backends?.onnx?.wasm) env.backends.onnx.wasm.proxy = false;

export type DepthBackend = 'webgpu' | 'wasm';

export type DepthWorkerInbound =
  | { type: 'load'; model: DepthModelId; backend?: DepthBackend }
  | { type: 'estimate'; id: number; rgba: ArrayBuffer; width: number; height: number };

export type DepthWorkerOutbound =
  | { type: 'download'; file: string; progress: number }
  | { type: 'ready'; model: DepthModelId; backend: DepthBackend; dtype: string }
  | { type: 'depth'; id: number; depth: ArrayBuffer; width: number; height: number }
  | { type: 'error'; stage: 'load' | 'estimate'; id?: number; message: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const post = (msg: DepthWorkerOutbound, transfer: Transferable[] = []): void => ctx.postMessage(msg, transfer);

interface Loaded {
  model: DepthModelId;
  backend: DepthBackend;
  dtype: string;
  net: PreTrainedModel;
  processor: Processor;
}

let loaded: Loaded | null = null;
let loading: Promise<Loaded> | null = null;

async function webgpuInfo(): Promise<{ ok: boolean; f16: boolean }> {
  const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<{ features: Set<string> } | null> } }).gpu;
  if (!gpu) return { ok: false, f16: false };
  try {
    const adapter = await gpu.requestAdapter();
    return adapter ? { ok: true, f16: adapter.features.has('shader-f16') } : { ok: false, f16: false };
  } catch {
    return { ok: false, f16: false };
  }
}

async function loadOn(model: DepthModelId, backend: DepthBackend, dtype: 'fp16' | 'fp32'): Promise<Loaded> {
  const repo = DEPTH_MODELS[model].repo;
  const progress_callback = (info: ProgressInfo): void => {
    if (info.status === 'progress') post({ type: 'download', file: info.file ?? 'model', progress: typeof info.progress === 'number' ? info.progress : 0 });
  };
  const processor = await AutoProcessor.from_pretrained(repo, { progress_callback });
  const net = await AutoModelForDepthEstimation.from_pretrained(repo, { device: backend, dtype, progress_callback });
  return { model, backend, dtype, net, processor };
}

async function load(model: DepthModelId, force?: DepthBackend): Promise<Loaded> {
  if (loaded && loaded.model === model && (!force || loaded.backend === force)) return loaded;
  if (loading) {
    const l = await loading.catch(() => null);
    if (l && l.model === model && (!force || l.backend === force)) return l;
  }
  if (loaded) {
    await loaded.net.dispose().catch(() => {});
    loaded = null;
  }
  loading = (async () => {
    const gpu = await webgpuInfo();
    if (gpu.ok && force !== 'wasm') {
      try {
        return await loadOn(model, 'webgpu', gpu.f16 ? 'fp16' : 'fp32');
      } catch {
        // An op missing on the WebGPU execution provider: the whole model goes to WASM.
      }
    }
    return loadOn(model, 'wasm', 'fp32');
  })();
  try {
    loaded = await loading;
    return loaded;
  } finally {
    loading = null;
  }
}

async function estimate(l: Loaded, rgba: ArrayBuffer, width: number, height: number): Promise<{ depth: Float32Array; width: number; height: number }> {
  const image = new RawImage(new Uint8ClampedArray(rgba), width, height, 4).rgb();
  const inputs = (await l.processor(image)) as Record<string, Tensor>;
  const output = (await l.net(inputs)) as Record<string, Tensor>;
  const t = output.predicted_depth ?? output[Object.keys(output)[0]];
  if (!t) throw new Error('the depth model returned no prediction');
  const f = t.type === 'float32' ? t : t.to('float32');
  const dims = f.dims;
  const h = dims[dims.length - 2];
  const w = dims[dims.length - 1];
  const depth = Float32Array.from((f.data as Float32Array).subarray(0, w * h));
  for (const k of Object.keys(output)) output[k].dispose?.();
  for (const k of Object.keys(inputs)) inputs[k].dispose?.();
  return { depth, width: w, height: h };
}

ctx.addEventListener('message', async (event: MessageEvent<DepthWorkerInbound>) => {
  const msg = event.data;
  if (msg.type === 'load') {
    try {
      const l = await load(msg.model, msg.backend);
      post({ type: 'ready', model: l.model, backend: l.backend, dtype: l.dtype });
    } catch (err) {
      post({ type: 'error', stage: 'load', message: err instanceof Error ? err.message : String(err) });
    }
    return;
  }
  if (msg.type === 'estimate') {
    try {
      if (!loaded) throw new Error('no depth model is loaded');
      const r = await estimate(loaded, msg.rgba, msg.width, msg.height);
      post({ type: 'depth', id: msg.id, depth: r.depth.buffer as ArrayBuffer, width: r.width, height: r.height }, [r.depth.buffer as ArrayBuffer]);
    } catch (err) {
      post({ type: 'error', stage: 'estimate', id: msg.id, message: err instanceof Error ? err.message : String(err) });
    }
  }
});
