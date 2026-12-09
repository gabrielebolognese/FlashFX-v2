// B97: bake a silhouette matte for a video asset into a new video asset (browser-only: WebCodecs decode +
// encode, the segmentation worker, OffscreenCanvas). Two passes:
//  1. segment: every source frame of the range is decoded (the export reader: exact frames, no proxy, no
//     preview cursors), drawn upright at the model size and segmented in the worker; the raw soft mask
//     (work size, 8-bit) and a tiny blurred luma (the motion guard) are kept in memory.
//  2. encode: asset frame k = the refined matte of source frame k (temporal smoothing + guided-filter
//     edge refine against the frame decoded again at the output size + levels / choke / feather, all in
//     core/matte/silhouetteMatte.ts) or black outside the range, packed as limited-range I420 and encoded
//     to H.264 / MP4 (mp4-muxer, like the exporter). A failed hardware encode retries pass 2 in software
//     without segmenting again.
// The MP4 is imported with mediaAssetManager.importVideo, so it lives in the project's media pool, saves
// with the project and rides in the .ffx like any imported clip.

import { videoDecoderPool } from '../video/videoDecoderPool';
import { mediaAssetManager } from '../media/assetManager';
import { pickSupportedCodec } from '../../codec/exporter';
import { frameTimestampUs, frameDurationUs } from '../../codec/exportMath';
import { EXPORT_ACCEL_LADDER, EXPORT_QUEUE_HIGH, EXPORT_QUEUE_LOW, type ExportAccel } from '../../codec/exportRuntime';
import {
  MATTE_MODELS, planMatteBake, matteFrameKind, temporalSmoothAt, refineMatteFrame, grayToI420, motionLuma,
  matteFrameStats, type MatteBakePlan, type MatteModelId, type MatteRefine,
} from '../../core/matte/silhouetteMatte';
import { currentSegmenter, loadSegmenter, segmentFrame, type MatteBackend } from './segmenterClient';

export interface MatteBakeProgress {
  phase: 'model' | 'segment' | 'encode' | 'import';
  /** 0..100 over the whole bake. */
  percent: number;
  message: string;
}

export interface MatteBakeRequest {
  /** Source video asset. */
  assetId: string;
  /** Source frames [startFrame, endFrame] (decoder indices, inclusive). */
  startFrame: number;
  endFrame: number;
  model: MatteModelId;
  refine: MatteRefine;
  projectId: string;
  /** Asset name without extension. */
  name: string;
  /** Longest side of the encoded matte (default 1920). */
  maxSize?: number;
  signal?: AbortSignal;
  onProgress?: (p: MatteBakeProgress) => void;
}

export interface MatteBakeResult {
  assetId: string;
  name: string;
  model: MatteModelId;
  backend: MatteBackend;
  dtype: string;
  startFrame: number;
  endFrame: number;
  bakedFrames: number;
  totalFrames: number;
  width: number;
  height: number;
  /** Mean matte coverage over the baked frames (0..1). */
  meanCoverage: number;
  /** Source frames where no subject was found (matte peak under 50%), at most 60 listed. */
  emptyFrames: number[];
  emptyFrameCount: number;
}

const CANCELLED = 'Matte bake cancelled';
/** The first frame includes the model's WebGPU pipeline compiles. */
const FIRST_SEGMENT_TIMEOUT_MS = 240_000;
const SEGMENT_TIMEOUT_MS = 60_000;
const ENCODE_WAIT_TIMEOUT_MS = 30_000;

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

function check(signal?: AbortSignal): void {
  if (signal?.aborted) throw new Error(CANCELLED);
}

type Ctx2D = OffscreenCanvasRenderingContext2D;

function canvas2d(w: number, h: number): { canvas: OffscreenCanvas; ctx: Ctx2D } {
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) throw new Error('a 2D canvas is not available in this browser');
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  return { canvas, ctx };
}

/** Draw a decoded frame UPRIGHT (container rotation applied, clockwise degrees) into w x h. Frames that
 *  already come upright (their size is the display size) are drawn as they are. */
function drawUpright(ctx: Ctx2D, frame: VideoFrame, rotation: number, display: { w: number; h: number }, w: number, h: number): void {
  let r = ((Math.round(rotation / 90) * 90) % 360 + 360) % 360;
  const fw = frame.displayWidth;
  const fh = frame.displayHeight;
  if ((r === 90 || r === 270) && fw === display.w && fh === display.h && fw !== fh) r = 0;
  ctx.save();
  ctx.clearRect(0, 0, w, h);
  if (r === 90) { ctx.translate(w, 0); ctx.rotate(Math.PI / 2); ctx.drawImage(frame, 0, 0, h, w); }
  else if (r === 180) { ctx.translate(w, h); ctx.rotate(Math.PI); ctx.drawImage(frame, 0, 0, w, h); }
  else if (r === 270) { ctx.translate(0, h); ctx.rotate(-Math.PI / 2); ctx.drawImage(frame, 0, 0, h, w); }
  else ctx.drawImage(frame, 0, 0, w, h);
  ctx.restore();
}

/** Bake a silhouette matte asset for source frames [startFrame, endFrame] of a video asset. */
export async function bakeSilhouetteMatte(req: MatteBakeRequest): Promise<MatteBakeResult> {
  const { signal, onProgress } = req;
  const report = (phase: MatteBakeProgress['phase'], percent: number, message: string): void => {
    onProgress?.({ phase, percent: Math.max(0, Math.min(100, Math.round(percent * 10) / 10)), message });
  };
  const meta = videoDecoderPool.getMetadata(req.assetId);
  if (!meta) throw new Error('the source video is not loaded yet (open the project and let the clip finish loading)');
  const plan = planMatteBake(
    { frameCount: meta.frameCount, fps: meta.frameRate, width: meta.width, height: meta.height },
    { startFrame: req.startFrame, endFrame: req.endFrame },
    { maxSize: req.maxSize },
  );
  const display = { w: meta.width, h: meta.height };

  // ---- the model
  const info = MATTE_MODELS[req.model];
  if (!info) throw new Error(`unknown matte model "${req.model}"`);
  report('model', 0, `Loading the ${info.label} model`);
  const seg = await withTimeout(
    loadSegmenter(req.model, (p) => report('model', Math.min(5, p * 0.05), `Downloading the ${info.label} model (${Math.round(p)}%)`)),
    600_000, 'loading the segmentation model', signal,
  );
  check(signal);

  // ---- pass 1: segment
  const masks: Uint8Array[] = [];
  const motion: Uint8Array[] = [];
  const infer = canvas2d(plan.inferWidth, plan.inferHeight);
  const small = canvas2d(plan.motionWidth, plan.motionHeight);
  const reader = videoDecoderPool.openExportReader();
  try {
    for (let i = plan.startFrame; i <= plan.endFrame; i++) {
      check(signal);
      const n = i - plan.startFrame;
      const frame = await reader.decode(req.assetId, i);
      try {
        drawUpright(infer.ctx, frame, meta.rotation, display, plan.inferWidth, plan.inferHeight);
        drawUpright(small.ctx, frame, meta.rotation, display, plan.motionWidth, plan.motionHeight);
      } finally {
        frame.close();
      }
      const rgba = infer.ctx.getImageData(0, 0, plan.inferWidth, plan.inferHeight).data;
      motion.push(motionLuma(small.ctx.getImageData(0, 0, plan.motionWidth, plan.motionHeight).data, plan.motionWidth, plan.motionHeight));
      const mask = await withTimeout(
        segmentFrame(rgba, plan.inferWidth, plan.inferHeight, plan.workWidth, plan.workHeight),
        n === 0 ? FIRST_SEGMENT_TIMEOUT_MS : SEGMENT_TIMEOUT_MS, `segmenting source frame ${i}`, signal,
      );
      masks.push(mask);
      report('segment', 5 + (80 * (n + 1)) / plan.bakedFrames, `Finding the subject: frame ${n + 1} / ${plan.bakedFrames}`);
    }
  } finally {
    await reader.close();
  }

  // ---- pass 2: refine + encode (software retry on a failed hardware encode)
  let blob: Blob | null = null;
  let stats: { coverage: number; empty: number[] } = { coverage: 0, empty: [] };
  let lastErr: unknown = null;
  for (const accel of EXPORT_ACCEL_LADDER) {
    check(signal);
    try {
      const r = await encodeMatte(req, plan, masks, motion, meta.rotation, display, accel, report);
      blob = r.blob;
      stats = { coverage: r.coverage, empty: r.empty };
      break;
    } catch (err) {
      lastErr = err;
      if (signal?.aborted || (err instanceof Error && err.message === CANCELLED)) throw new Error(CANCELLED);
    }
  }
  if (!blob) throw new Error(`encoding the matte failed: ${lastErr instanceof Error ? lastErr.message : String(lastErr)}`);

  // ---- import
  report('import', 98, 'Adding the matte to the media pool');
  const fileName = `${req.name}.mp4`;
  const imported = await mediaAssetManager.importVideo(new File([blob], fileName, { type: 'video/mp4' }), req.projectId);
  report('import', 100, 'Done');
  const used = currentSegmenter() ?? seg;
  return {
    assetId: imported.assetId,
    name: fileName,
    model: req.model,
    backend: used.backend,
    dtype: used.dtype,
    startFrame: plan.startFrame,
    endFrame: plan.endFrame,
    bakedFrames: plan.bakedFrames,
    totalFrames: plan.totalFrames,
    width: plan.outWidth,
    height: plan.outHeight,
    meanCoverage: Math.round(stats.coverage * 10000) / 10000,
    emptyFrames: stats.empty.slice(0, 60),
    emptyFrameCount: stats.empty.length,
  };
}

async function encodeMatte(
  req: MatteBakeRequest,
  plan: MatteBakePlan,
  masks: Uint8Array[],
  motion: Uint8Array[],
  rotation: number,
  display: { w: number; h: number },
  accel: ExportAccel,
  report: (phase: MatteBakeProgress['phase'], percent: number, message: string) => void,
): Promise<{ blob: Blob; coverage: number; empty: number[] }> {
  const { signal } = req;
  const W = plan.outWidth;
  const H = plan.outHeight;
  const codec = await pickSupportedCodec('avc1.42001f', W, H, plan.bitrate, plan.fps);
  if (!codec) throw new Error(`this browser has no H.264 encoder for ${W}x${H}`);
  const probe = await VideoEncoder.isConfigSupported({ codec, width: W, height: H, bitrate: plan.bitrate, framerate: plan.fps, hardwareAcceleration: accel }).catch(() => null);
  if (probe && probe.supported === false) throw new Error(`the ${accel === 'prefer-software' ? 'software' : 'default'} H.264 encoder rejects ${W}x${H}`);

  const { Muxer, ArrayBufferTarget } = await import('mp4-muxer');
  const target = new ArrayBufferTarget();
  const muxer = new Muxer({ target, video: { codec: 'avc', width: W, height: H }, fastStart: 'in-memory' });
  const chunks: { chunk: EncodedVideoChunk; meta?: EncodedVideoChunkMetadata }[] = [];
  let encodeError: Error | null = null;
  const encoder = new VideoEncoder({
    output: (chunk, meta) => { chunks.push({ chunk, meta: meta ?? undefined }); },
    error: (e) => { encodeError = e instanceof Error ? e : new Error(String(e)); },
  });
  const waitDrain = async (): Promise<void> => {
    let waited = 0;
    while (encoder.encodeQueueSize > EXPORT_QUEUE_LOW) {
      if (encodeError) throw encodeError;
      check(signal);
      if (waited >= ENCODE_WAIT_TIMEOUT_MS) throw new Error('the H.264 encoder stopped responding');
      await new Promise((r) => setTimeout(r, 20));
      waited += 20;
    }
  };

  const guide = canvas2d(W, H);
  const reader = videoDecoderPool.openExportReader();
  const black = grayToI420(new Uint8Array(W * H), W, H);
  const colorSpace: VideoColorSpaceInit = { primaries: 'bt709', transfer: 'bt709', matrix: 'bt709', fullRange: false };
  let coverage = 0;
  const empty: number[] = [];
  try {
    encoder.configure({ codec, width: W, height: H, bitrate: plan.bitrate, framerate: plan.fps, hardwareAcceleration: accel });
    for (let k = 0; k < plan.totalFrames; k++) {
      check(signal);
      if (encodeError) throw encodeError;
      let data = black;
      if (matteFrameKind(plan, k) === 'matte') {
        const n = k - plan.startFrame;
        const smoothed = temporalSmoothAt(masks, motion, n, plan.workWidth, plan.workHeight, plan.motionWidth, plan.motionHeight, req.refine.smoothing, req.refine.motionGuard);
        let guideRgba: Uint8ClampedArray | null = null;
        if (req.refine.edgeRefine > 0) {
          const frame = await reader.decode(req.assetId, k);
          try { drawUpright(guide.ctx, frame, rotation, display, W, H); } finally { frame.close(); }
          guideRgba = guide.ctx.getImageData(0, 0, W, H).data;
        }
        const gray = refineMatteFrame({
          mask: smoothed, workW: plan.workWidth, workH: plan.workHeight, guide: guideRgba, outW: W, outH: H,
          refine: req.refine, gfRadius: plan.gfRadius, gfSubsample: plan.gfSubsample,
        });
        const s = matteFrameStats(gray);
        coverage += s.coverage;
        if (s.peak < 0.5) empty.push(k);
        data = grayToI420(gray, W, H);
        report('encode', 85 + (13 * (n + 1)) / plan.bakedFrames, `Refining + encoding: frame ${n + 1} / ${plan.bakedFrames}`);
      }
      const vf = new VideoFrame(data, {
        format: 'I420', codedWidth: W, codedHeight: H,
        timestamp: frameTimestampUs(k, plan.fps), duration: frameDurationUs(plan.fps), colorSpace,
      });
      try { encoder.encode(vf, { keyFrame: k % plan.keyInterval === 0 }); } finally { vf.close(); }
      if (encoder.encodeQueueSize > EXPORT_QUEUE_HIGH) await waitDrain();
    }
    await withTimeout(encoder.flush(), ENCODE_WAIT_TIMEOUT_MS * 4, 'finishing the H.264 encode', signal);
    if (encodeError) throw encodeError;
    if (chunks.length !== plan.totalFrames) throw new Error(`the encoder produced ${chunks.length} of ${plan.totalFrames} frames`);
    for (const { chunk, meta } of chunks) muxer.addVideoChunk(chunk, meta);
    muxer.finalize();
    return { blob: new Blob([target.buffer], { type: 'video/mp4' }), coverage: coverage / plan.bakedFrames, empty };
  } finally {
    try { if (encoder.state !== 'closed') encoder.close(); } catch { /* already closed */ }
    await reader.close();
  }
}
