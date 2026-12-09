// B98: bake optical-flow slow motion for source frames N..M of a video asset into a new video asset (browser-only:
// WebCodecs decode + encode, OffscreenCanvas, the flow workers). Each source frame is decoded once with the export
// reader (exact frames, no proxy), drawn upright at the output size, and every adjacent pair goes to a flow worker
// (dense forward + backward flow, occlusion-aware synthesis, core/flow/*) that returns frame A and the factor - 1
// in-betweens as I420. They are encoded in order as H.264 at the SOURCE frame rate (so the asset played on its own
// is the factor x slow motion of the range), muxed to MP4 and imported with mediaAssetManager.importVideo: the
// asset saves with the project and rides in the .ffx like any clip. A failed hardware encode retries the bake with
// the software encoder.

import { videoDecoderPool } from '../video/videoDecoderPool';
import { mediaAssetManager } from '../media/assetManager';
import { pickSupportedCodec } from '../../codec/exporter';
import { frameTimestampUs, frameDurationUs } from '../../codec/exportMath';
import { EXPORT_ACCEL_LADDER, EXPORT_QUEUE_HIGH, EXPORT_QUEUE_LOW, type ExportAccel } from '../../codec/exportRuntime';
import { planFlowBake, rgbaToI420, type FlowBakePlan, type FlowQuality } from '../../core/flow/flowBake';
import { canvas2d, drawUpright } from '../video/uprightFrame';
import { FlowWorkerPool, type FlowPairResult } from './flowClient';

export interface FlowBakeProgress {
  phase: 'flow' | 'import';
  /** 0..100 over the whole bake. */
  percent: number;
  message: string;
}

export interface FlowBakeRequest {
  /** Source video asset. */
  assetId: string;
  /** Source frames [startFrame, endFrame] (decoder indices, inclusive, at least 2). */
  startFrame: number;
  endFrame: number;
  factor: number;
  quality: FlowQuality;
  projectId: string;
  /** Asset name without extension. */
  name: string;
  maxSize?: number;
  signal?: AbortSignal;
  onProgress?: (p: FlowBakeProgress) => void;
}

export interface FlowBakeResult {
  assetId: string;
  name: string;
  startFrame: number;
  endFrame: number;
  factor: number;
  quality: FlowQuality;
  /** Frames in the bake asset (pairs x factor + 1). */
  totalFrames: number;
  width: number;
  height: number;
  flowWidth: number;
  flowHeight: number;
  /** Mean / largest flow over the pairs, in source pixels (the flow grid scaled to the output). */
  meanMotionPx: number;
  maxMotionPx: number;
  /** Mean share of each pair's pixels flagged occluded (0..1). */
  occluded: number;
  /** Wall-clock seconds of the bake, and of the flow + synthesis per pair (mean, in a worker). */
  seconds: number;
  secondsPerPair: number;
  workers: number;
  encoder: ExportAccel;
}

const CANCELLED = 'Flow bake cancelled';
const PAIR_TIMEOUT_MS = 300_000;
const ENCODE_WAIT_TIMEOUT_MS = 30_000;

function withTimeout<T>(p: Promise<T>, ms: number, what: string, signal?: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${what} timed out after ${Math.round(ms / 1000)} s`)), ms);
    const onAbort = (): void => { clearTimeout(timer); reject(new Error(CANCELLED)); };
    if (signal?.aborted) { onAbort(); return; }
    signal?.addEventListener('abort', onAbort, { once: true });
    p.then(
      (v) => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); resolve(v); },
      (e) => { clearTimeout(timer); signal?.removeEventListener('abort', onAbort); reject(e); },
    );
  });
}

function check(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error(CANCELLED);
}

/** Bake factor x optical-flow slow motion for source frames [startFrame, endFrame] of a video asset. */
export async function bakeFlowFrames(req: FlowBakeRequest): Promise<FlowBakeResult> {
  const { signal, onProgress } = req;
  const report = (phase: FlowBakeProgress['phase'], percent: number, message: string): void => {
    onProgress?.({ phase, percent: Math.max(0, Math.min(100, Math.round(percent * 10) / 10)), message });
  };
  const meta = videoDecoderPool.getMetadata(req.assetId);
  if (!meta) throw new Error('the source video is not loaded yet (open the project and let the clip finish loading)');
  const plan = planFlowBake(
    { frameCount: meta.frameCount, fps: meta.frameRate, width: meta.width, height: meta.height },
    { startFrame: req.startFrame, endFrame: req.endFrame },
    { factor: req.factor, quality: req.quality, maxSize: req.maxSize },
  );
  const display = { w: meta.width, h: meta.height };
  const t0 = performance.now();

  let lastErr: unknown = null;
  for (const accel of EXPORT_ACCEL_LADDER) {
    check(signal);
    try {
      const run = await runBake(req, plan, meta.rotation, display, accel, report);
      report('import', 97, 'Adding the slow motion to the media pool');
      const fileName = `${req.name}.mp4`;
      const imported = await mediaAssetManager.importVideo(new File([run.blob], fileName, { type: 'video/mp4' }), req.projectId);
      report('import', 100, 'Done');
      const scale = plan.outWidth / plan.flowWidth;
      return {
        assetId: imported.assetId,
        name: fileName,
        startFrame: plan.startFrame,
        endFrame: plan.endFrame,
        factor: plan.factor,
        quality: plan.quality,
        totalFrames: plan.totalFrames,
        width: plan.outWidth,
        height: plan.outHeight,
        flowWidth: plan.flowWidth,
        flowHeight: plan.flowHeight,
        meanMotionPx: Math.round(run.meanMotion * scale * 100) / 100,
        maxMotionPx: Math.round(run.maxMotion * scale * 100) / 100,
        occluded: Math.round(run.occluded * 10000) / 10000,
        seconds: Math.round((performance.now() - t0) / 100) / 10,
        secondsPerPair: Math.round(run.msPerPair / 100) / 10,
        workers: run.workers,
        encoder: accel,
      };
    } catch (err) {
      lastErr = err;
      if (signal?.aborted || (err instanceof Error && err.message === CANCELLED)) throw new Error(CANCELLED);
      // Only an encoder failure is worth a software retry; a decode / flow failure would fail the same way again.
      if (!(err instanceof EncodeError)) throw err;
    }
  }
  throw new Error(`encoding the slow motion failed: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`);
}

class EncodeError extends Error {}

interface BakeRun { blob: Blob; meanMotion: number; maxMotion: number; occluded: number; msPerPair: number; workers: number }

async function runBake(
  req: FlowBakeRequest,
  plan: FlowBakePlan,
  rotation: number,
  display: { w: number; h: number },
  accel: ExportAccel,
  report: (phase: FlowBakeProgress['phase'], percent: number, message: string) => void,
): Promise<BakeRun> {
  const { signal } = req;
  const W = plan.outWidth;
  const H = plan.outHeight;
  const codec = await pickSupportedCodec('avc1.42001f', W, H, plan.bitrate, plan.fps);
  if (!codec) throw new Error(`this browser has no H.264 encoder for ${W}x${H}`);
  const probe = await VideoEncoder.isConfigSupported({ codec, width: W, height: H, bitrate: plan.bitrate, framerate: plan.fps, hardwareAcceleration: accel }).catch(() => null);
  if (probe && probe.supported === false) throw new EncodeError(`the ${accel === 'prefer-software' ? 'software' : 'default'} H.264 encoder rejects ${W}x${H}`);

  const { Muxer, ArrayBufferTarget } = await import('mp4-muxer');
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({ target, video: { codec: 'avc', width: W, height: H }, fastStart: 'in-memory' });
  const chunks: { chunk: EncodedVideoChunk; meta?: EncodedVideoChunkMetadata }[] = [];
  let encodeError: Error | null = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => { chunks.push({ chunk, meta: meta ?? undefined }); },
    error: (e) => { encodeError = e instanceof Error ? e : new Error(String(e)); },
  });
  const colorSpace: VideoColorSpaceInit = { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false };
  let k = 0;
  const encodeI420 = async (data: Uint8Array): Promise<void> => {
    if (encodeError) throw new EncodeError(encodeError.message);
    const vf = new VideoFrame(data, {
      format: 'I420', codedWidth: W, codedHeight: H,
      timestamp: frameTimestampUs(k, plan.fps), duration: frameDurationUs(plan.fps), colorSpace,
    });
    try { encoder.encode(vf, { keyFrame: k % plan.keyInterval === 0 }); } finally { vf.close(); }
    k++;
    if (encoder.encodeQueueSize > EXPORT_QUEUE_HIGH) {
      let waited = 0;
      while (encoder.encodeQueueSize > EXPORT_QUEUE_LOW) {
        if (encodeError) throw new EncodeError((encodeError as Error).message);
        check(signal);
        if (waited >= ENCODE_WAIT_TIMEOUT_MS) throw new EncodeError('the H.264 encoder stopped responding');
        await new Promise((r) => setTimeout(r, 20));
        waited += 20;
      }
    }
  };

  const frameCanvas = canvas2d(W, H);
  const reader = videoDecoderPool.openExportReader();
  const decodeRgba = async (i: number): Promise<Uint8ClampedArray> => {
    check(signal);
    const frame = await reader.decode(req.assetId, i);
    try { drawUpright(frameCanvas.ctx, frame, rotation, display, W, H); } finally { frame.close(); }
    return frameCanvas.ctx.getImageData(0, 0, W, H).data;
  };

  const pool = new FlowWorkerPool(FlowWorkerPool.defaultSize());
  const results = new Map<number, Promise<FlowPairResult>>();
  let motionSum = 0;
  let motionMax = 0;
  let occludedSum = 0;
  let msSum = 0;
  try {
    encoder.configure({ codec, width: W, height: H, bitrate: plan.bitrate, framerate: plan.fps, hardwareAcceleration: accel });
    let prev = await decodeRgba(plan.startFrame);
    let dispatched = 0;
    const ahead = pool.size + 1;
    for (let j = 0; j < plan.pairs; j++) {
      while (dispatched < plan.pairs && dispatched < j + ahead) {
        const b = await decodeRgba(plan.startFrame + dispatched + 1);
        const p = pool.run({ a: prev, b, w: W, h: H, fw: plan.flowWidth, fh: plan.flowHeight, factor: plan.factor });
        p.catch(() => { /* awaited in order below; avoid an unhandled rejection meanwhile */ });
        results.set(dispatched, p);
        prev = b;
        dispatched++;
      }
      const pending = results.get(j);
      if (!pending) throw new Error(`internal: pair ${j} was not dispatched`);
      const r = await withTimeout(pending, PAIR_TIMEOUT_MS, `optical flow of source frames ${plan.startFrame + j}-${plan.startFrame + j + 1}`, signal);
      results.delete(j);
      if (r.frames.length !== plan.factor) throw new Error(`internal: pair ${j} returned ${r.frames.length} of ${plan.factor} frames`);
      for (const f of r.frames) await encodeI420(f);
      motionSum += r.stats.meanMotion;
      motionMax = Math.max(motionMax, r.stats.maxMotion);
      occludedSum += r.stats.occluded;
      msSum += r.ms;
      report('flow', (95 * (j + 1)) / plan.pairs, `Interpolating: frame pair ${j + 1} / ${plan.pairs}`);
    }
    // The last source frame closes the range (bake frame pairs x factor).
    await encodeI420(rgbaToI420(prev, W, H));
    await withTimeout(encoder.flush(), ENCODE_WAIT_TIMEOUT_MS * 4, 'finishing the H.264 encode', signal).catch((e) => {
      throw e instanceof Error && e.message === CANCELLED ? e : new EncodeError(e instanceof Error ? e.message : String(e));
    });
    if (encodeError) throw new EncodeError((encodeError as Error).message);
    if (chunks.length !== plan.totalFrames) throw new EncodeError(`the encoder produced ${chunks.length} of ${plan.totalFrames} frames`);
    for (const { chunk, meta } of chunks) muxer.addVideoChunk(chunk, meta);
    muxer.finalize();
    return {
      blob: new Blob([target.buffer], { type: 'video/mp4' }),
      meanMotion: motionSum / plan.pairs,
      maxMotion: motionMax,
      occluded: occludedSum / plan.pairs,
      msPerPair: msSum / plan.pairs,
      workers: pool.size,
    };
  } finally {
    pool.terminate();
    try { if (encoder.state !== 'closed') encoder.close(); } catch { /* already closed */ }
    await reader.close();
  }
}
