/// <reference lib="webworker" />
// B97 silhouette matte: person segmentation in a worker (transformers.js, WebGPU with a WASM
// fallback). One model is held at a time. The worker only turns a frame into a raw soft mask at the
// requested size; every refinement (temporal smoothing, edge refine, levels, choke, feather) happens in
// the pure core (core/matte/silhouetteMatte.ts) so it is harnessed and identical in every bake.
import {
  AutoModel,
  AutoProcessor,
  RawImage,
  Tensor,
  env,
  type PreTrainedModel,
  type Processor,
  type ProgressInfo,
} from '@huggingface/transformers';
import { MATTE_MODELS, MATTE_MODEL_INPUT, modelOutputToProbability, prepareModelInput, resampleBilinear, type MatteModelId } from '../../core/matte/silhouetteMatte';

// No local model files are bundled. VITE_MODELS_BASE_URL self-hosts the weights on our own origin / CDN
// (like the caption worker); otherwise the Hugging Face hub. transformers.js caches what it fetched.
env.allowLocalModels = false;
const MODELS_BASE = (import.meta as unknown as { env?: Record<string, string | undefined> }).env?.VITE_MODELS_BASE_URL;
if (MODELS_BASE) {
  env.allowRemoteModels = true;
  env.remoteHost = MODELS_BASE;
}
if (env.backends?.onnx?.wasm) env.backends.onnx.wasm.proxy = false;

export type MatteBackend = 'webgpu' | 'wasm';

export type MatteWorkerInbound =
  | { type: 'load'; model: MatteModelId; backend?: MatteBackend }
  | { type: 'segment'; id: number; rgba: ArrayBuffer; width: number; height: number; outW: number; outH: number };

export type MatteWorkerOutbound =
  | { type: 'download'; file: string; progress: number }
  | { type: 'ready'; model: MatteModelId; backend: MatteBackend; dtype: string }
  | { type: 'mask'; id: number; mask: ArrayBuffer }
  | { type: 'error'; stage: 'load' | 'segment'; id?: number; message: string };

const ctx = self as unknown as DedicatedWorkerGlobalScope;
const post = (msg: MatteWorkerOutbound, transfer: Transferable[] = []): void => ctx.postMessage(msg, transfer);

interface Loaded {
  model: MatteModelId;
  backend: MatteBackend;
  dtype: string;
  net: PreTrainedModel;
  processor: Processor;
}

/** How each model's raw output reads (fixed per model, never guessed per frame: a guess could flip one
 *  frame between readings and flicker). */
const OUTPUT_KIND: Record<MatteModelId, 'probability' | 'logits'> = { person: 'probability', portrait: 'probability' };

/** Whether a model may try onnxruntime's WebGPU provider first. A model that fails at run time anyway is
 *  moved to WASM by the client in a fresh worker (segmenterClient.ts: after a WebGPU failure this worker's
 *  runtime keeps reporting the stale error). (BiRefNet lite was evaluated and dropped: on WebGPU its
 *  first run needs 17 storage buffers in one shader, over the common limit of 16, and on WASM the
 *  1024 px fp32 graph runs out of memory.) */
const WEBGPU_RUNS: Record<MatteModelId, boolean> = { person: true, portrait: true };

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

async function loadOn(model: MatteModelId, backend: MatteBackend, dtype: 'fp16' | 'fp32'): Promise<Loaded> {
  const repo = MATTE_MODELS[model].repo;
  const progress_callback = (info: ProgressInfo): void => {
    if (info.status === 'progress') post({ type: 'download', file: info.file ?? 'model', progress: typeof info.progress === 'number' ? info.progress : 0 });
  };
  const processor = await AutoProcessor.from_pretrained(repo, { progress_callback });
  const net = await AutoModel.from_pretrained(repo, { device: backend, dtype, progress_callback });
  return { model, backend, dtype, net, processor };
}

async function load(model: MatteModelId, force?: MatteBackend): Promise<Loaded> {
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
    if (gpu.ok && force !== 'wasm' && WEBGPU_RUNS[model]) {
      try {
        return await loadOn(model, 'webgpu', gpu.f16 ? 'fp16' : 'fp32');
      } catch {
        // Some ONNX ops are missing on the WebGPU execution provider: the whole model goes to WASM
        // (the downloaded files are cached, only the fp32 weights may be fetched once more).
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

/** The model input: its own preprocessing where the shipped processor config misbehaves (see
 *  MATTE_MODEL_INPUT in the core), else the processor. */
async function modelInput(l: Loaded, rgba: ArrayBuffer, width: number, height: number): Promise<Tensor> {
  const spec = MATTE_MODEL_INPUT[l.model];
  if (spec) {
    const data = prepareModelInput(new Uint8ClampedArray(rgba), width, height, spec);
    return new Tensor('float32', data, [1, 3, spec.height, spec.width]);
  }
  const image = new RawImage(new Uint8ClampedArray(rgba), width, height, 4).rgb();
  const inputs = (await l.processor(image)) as Record<string, Tensor>;
  return inputs.pixel_values;
}

async function segment(l: Loaded, rgba: ArrayBuffer, width: number, height: number, outW: number, outH: number): Promise<ArrayBuffer> {
  const pixels = await modelInput(l, rgba, width, height);
  const session = (l.net.sessions as Record<string, { inputNames: string[]; outputNames: string[] }>).model;
  const feed: Record<string, Tensor> = {};
  feed[session && session.inputNames.length === 1 ? session.inputNames[0] : 'pixel_values'] = pixels;
  const output = (await l.net(feed)) as Record<string, Tensor>;
  const name = session?.outputNames?.[0] ?? Object.keys(output)[0];
  const t = output[name];
  if (!t) throw new Error(`the model returned no "${name}" output`);
  const f = t.type === 'float32' ? t : t.to('float32');
  const dims = f.dims;
  const h = dims[dims.length - 2];
  const w = dims[dims.length - 1];
  const prob = modelOutputToProbability(f.data as Float32Array, w * h, OUTPUT_KIND[l.model]);
  for (const k of Object.keys(output)) output[k].dispose?.();
  pixels.dispose?.();
  const resized = resampleBilinear(prob, w, h, outW, outH);
  const bytes = new Uint8Array(outW * outH);
  for (let i = 0; i < bytes.length; i++) bytes[i] = Math.round(Math.min(1, Math.max(0, resized[i])) * 255);
  return bytes.buffer;
}

ctx.addEventListener('message', async (event: MessageEvent<MatteWorkerInbound>) => {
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
  if (msg.type === 'segment') {
    try {
      if (!loaded) throw new Error('no segmentation model is loaded');
      const mask = await segment(loaded, msg.rgba, msg.width, msg.height, msg.outW, msg.outH);
      post({ type: 'mask', id: msg.id, mask }, [mask]);
    } catch (err) {
      post({ type: 'error', stage: 'segment', id: msg.id, message: err instanceof Error ? err.message : String(err) });
    }
  }
});
