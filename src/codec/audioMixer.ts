import type { Composition, AnimatableProperty } from '../core/types';
import { evaluateNumber } from '../core/interpolation';
import { mediaAssetManager } from '../engine/media/assetManager';
import { computeSourceSchedule } from '../engine/audio/audioScheduleMath';
import { videoAudioPlan, videoLayerAudioTiming, renderPlanAudio } from '../core/audio/videoAudio';
import { limitChannels, DEFAULT_LIMITER } from '../core/audio/limiter';

// Export audio target. mp4 needs AAC; 48 kHz stereo is the standard. Source
// AudioBuffers at other rates/channel counts are resampled/up-mixed by the
// OfflineAudioContext automatically.
const EXPORT_SAMPLE_RATE = 48000;
const EXPORT_CHANNELS = 2;
const AUDIO_BITRATE = 192_000;
const AAC_CODEC = 'mp4a.40.2'; // AAC-LC

export interface EncodedAudio {
  chunks: { chunk: EncodedAudioChunk; meta?: EncodedAudioChunkMetadata }[];
  sampleRate: number;
  numberOfChannels: number;
}

export interface AudioMixResult {
  /** The encoded AAC track, or null when there was nothing to encode OR encoding was unavailable. */
  audio: EncodedAudio | null;
  /** True ONLY when audible sources existed but no AAC could be produced (encoder missing/unsupported/
   *  empty) - i.e. the export is silent DESPITE having audio, so the caller should warn the user.
   *  Stays false when the composition simply had no audio (nothing was dropped). */
  droppedForEncoding: boolean;
}

/**
 * A single audible clip resolved to Web Audio scheduling parameters (export anchor: comp time 0 = context
 * time 0). Audio layers and constant-speed video use the shared computeSourceSchedule (the same math the
 * preview uses); reversed / remapped video is pre-rendered along the picture's source time
 * (core/audio/videoAudio.ts) into a buffer that plays at 1x from the clip start.
 */
interface AudibleSource {
  buffer: AudioBuffer;
  when: number;         // context start time (s)
  bufferOffset: number; // offset into the source buffer (s)
  stopAt: number;       // context time the clip ends (s) - independent of playbackRate
  playbackRate: number; // pitch (audio) or speed (video)
  // Gain is either a constant or sampled from a keyframable volume.
  constantGain?: number;
  volumeProp?: AnimatableProperty;
  inPoint: number;      // frames - for keyframe sampling
  outPoint: number;     // frames
}

function clampVolume(v: number): number {
  return Math.max(0, Math.min(2, v));
}

function clampRate(r: number): number {
  return Math.max(0.25, Math.min(4, r));
}

function mutedTrackSet(composition: Composition): Set<string> {
  const tracks = composition.tracks || [];
  const muted = new Set(tracks.filter((t) => t.muted || !t.visible).map((t) => t.id));
  // Solo parity with the visual resolver: if any track is soloed, treat every
  // non-soloed track as muted so preview/export audio matches what renders.
  const soloIds = tracks.filter((t) => t.solo).map((t) => t.id);
  if (soloIds.length > 0) {
    const soloed = new Set(soloIds);
    for (const t of tracks) if (!soloed.has(t.id)) muted.add(t.id);
  }
  return muted;
}

/**
 * Cheap predicate for the export UI: does the composition contain anything
 * audible? (A non-muted audio layer, or a non-muted video layer whose asset has
 * a decoded audio track.) The mixer itself makes the final decision.
 */
export function compositionHasAudio(composition: Composition): boolean {
  const muted = mutedTrackSet(composition);
  return composition.layers.some((layer) => {
    if (!layer.visible) return false;
    if (layer.trackId && muted.has(layer.trackId)) return false;
    if (layer.type === 'audio') return !layer.audio.muted;
    if (layer.type === 'video') {
      // Optimistic: a non-muted video MIGHT carry an audio track. We deliberately do NOT gate on the
      // metadata `hasAudio` flag - it is set lazily (only once extractVideoAudio has run), so right after
      // a project RELOAD it is still false, which would hide the "Include audio" toggle and make the
      // exporter skip mixing, silently dropping the soundtrack. The mixer decodes each video's audio on
      // demand (ensureAudioBuffer) and contributes nothing when a clip is truly silent, so being
      // optimistic never adds phantom audio - it only stops the race from dropping real audio.
      return !layer.video.muted;
    }
    return false;
  });
}

/** The decoded channels of an AudioBuffer (views, not copies). */
function channelsOf(buffer: AudioBuffer): Float32Array[] {
  const out: Float32Array[] = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) out.push(buffer.getChannelData(c));
  return out;
}

/** Wrap rendered stereo channels in an AudioBuffer at the export rate. */
function toAudioBuffer(chs: [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>]): AudioBuffer | null {
  if (chs[0].length === 0) return null;
  const buf = new AudioBuffer({ length: chs[0].length, numberOfChannels: 2, sampleRate: EXPORT_SAMPLE_RATE });
  buf.copyToChannel(chs[0], 0);
  buf.copyToChannel(chs[1], 1);
  return buf;
}

/**
 * Schedule one clip against the export anchor (comp 0 = context 0). A clip that starts before 0 starts at
 * 0, advanced into its buffer (the old start(when < 0, offset) silently played from the clip's own start).
 */
function scheduleAt(clipStartSec: number, clipEndSec: number, startOffsetSec: number, rate: number, buffer: AudioBuffer):
  { when: number; bufferOffset: number; stopAt: number } | null {
  const sched = computeSourceSchedule(
    { clipStartCompSec: clipStartSec, clipDurationCompSec: clipEndSec - clipStartSec, startOffsetSec, playbackRate: rate, bufferDurationSec: buffer.duration },
    { anchorCompSec: 0, anchorClockTime: 0, masterRate: 1 },
  );
  if (!sched) return null;
  return { when: sched.when, bufferOffset: sched.offset, stopAt: clipEndSec };
}

/**
 * Resolve every audible clip in the composition to scheduling parameters. Skips
 * layers with no decoded buffer, no audible range, or an offset past the buffer.
 * Mirrors the filters in audioPlayback.evaluateAndSchedule.
 */
async function collectSources(composition: Composition, frameRate: number): Promise<AudibleSource[]> {
  const muted = mutedTrackSet(composition);
  const sources: AudibleSource[] = [];

  for (const layer of composition.layers) {
    if (!layer.visible) continue;
    if (layer.trackId && muted.has(layer.trackId)) continue;

    const clipStart = layer.inPoint / frameRate;
    const clipEnd = layer.outPoint / frameRate;
    if (clipEnd <= clipStart) continue;

    if (layer.type === 'audio' && !layer.audio.muted) {
      const buffer = await mediaAssetManager.ensureAudioBuffer(layer.audio.assetId);
      if (!buffer) continue;
      // Pitch is evaluated once at clip start, matching the preview (which sets a
      // constant playbackRate per clip rather than automating it).
      const pitch = evaluateNumber(layer.audio.pitch, layer.inPoint);
      const rate = clampRate(Math.pow(2, pitch / 12));
      const at = scheduleAt(clipStart, clipEnd, Math.max(0, (layer.audio.startOffset ?? 0) / frameRate), rate, buffer);
      if (!at) continue;
      sources.push({ buffer, ...at, playbackRate: rate, volumeProp: layer.audio.volume, inPoint: layer.inPoint, outPoint: layer.outPoint });
    } else if (layer.type === 'video' && !layer.video.muted) {
      // B93: the audio follows the PICTURE's source time (startOffset in comp frames x speed, reverse,
      // freeze, Time Remap), via the same plan the preview uses.
      const remap = layer.video.timeRemap;
      const plan = videoAudioPlan(videoLayerAudioTiming(layer, frameRate, remap ? (f) => evaluateNumber(remap, f) : undefined));
      if (plan.mode === 'silent' || plan.segments.length === 0) continue;
      const source = await mediaAssetManager.ensureAudioBuffer(layer.video.assetId);
      if (!source) continue;
      const gain = layer.video.volume ? { volumeProp: layer.video.volume } : { constantGain: 1.0 };
      if (plan.mode === 'native') {
        const seg = plan.segments[0];
        const rate = clampRate(seg.rate);
        const at = scheduleAt(clipStart, clipEnd, seg.srcStart, rate, source);
        if (!at) continue;
        sources.push({ buffer: source, ...at, playbackRate: rate, ...gain, inPoint: layer.inPoint, outPoint: layer.outPoint });
      } else {
        const rendered = toAudioBuffer(renderPlanAudio({ channels: channelsOf(source), sampleRate: source.sampleRate }, plan, EXPORT_SAMPLE_RATE));
        if (!rendered) continue;
        const at = scheduleAt(plan.clipStart, plan.clipEnd, 0, 1, rendered);
        if (!at) continue;
        sources.push({ buffer: rendered, ...at, playbackRate: 1, ...gain, inPoint: layer.inPoint, outPoint: layer.outPoint });
      }
    }
  }

  return sources;
}

/**
 * Program a gain node for one source. Constant gain, or a keyframed volume
 * sampled per frame across the clip with ramps between values.
 */
function applyGain(gainParam: AudioParam, src: AudibleSource, frameRate: number): void {
  if (src.constantGain !== undefined) {
    gainParam.setValueAtTime(src.constantGain, src.when);
    return;
  }
  const prop = src.volumeProp!;
  const startFrame = Math.max(src.inPoint, Math.round(src.when * frameRate));
  const startValue = clampVolume(evaluateNumber(prop, startFrame));
  gainParam.setValueAtTime(startValue, src.when);

  // Static volume (0/1 keyframes) needs no automation curve.
  if (!prop.keyframes || prop.keyframes.length <= 1) return;

  for (let f = startFrame + 1; f < src.outPoint; f++) {
    gainParam.linearRampToValueAtTime(clampVolume(evaluateNumber(prop, f)), f / frameRate);
  }
}

/**
 * Render all audible clips to a single stereo mix via OfflineAudioContext, run the
 * master limiter over it (core/audio/limiter.ts, the same one the preview runs),
 * then encode to AAC. Returns null audio when there's nothing to mix or AAC encoding
 * isn't available (caller falls back to a video-only export).
 */
export async function exportCompositionAudio(
  composition: Composition,
  opts: { frameRate: number; durationFrames: number },
  signal?: AbortSignal
): Promise<AudioMixResult> {
  const { frameRate, durationFrames } = opts;
  const durationSec = durationFrames / frameRate;
  // Nothing to mix (degenerate duration or no audible clips) - not a "drop", there was never any audio.
  if (durationSec <= 0) return { audio: null, droppedForEncoding: false };

  const sources = await collectSources(composition, frameRate);
  if (sources.length === 0) return { audio: null, droppedForEncoding: false };

  if (signal?.aborted) throw new Error('Export cancelled');

  const length = Math.ceil(durationSec * EXPORT_SAMPLE_RATE);
  const ctx = new OfflineAudioContext(EXPORT_CHANNELS, length, EXPORT_SAMPLE_RATE);

  // Master bus. B93: no DynamicsCompressor any more (it added auto make-up gain and could still let a
  // transient through during its attack); the true lookahead limiter runs over the rendered mix below.
  const master = ctx.createGain();
  master.gain.value = 1.0;
  master.connect(ctx.destination);

  for (const src of sources) {
    const node = ctx.createBufferSource();
    node.buffer = src.buffer;
    node.playbackRate.value = src.playbackRate;

    const gain = ctx.createGain();
    applyGain(gain.gain, src, frameRate);

    node.connect(gain);
    gain.connect(master);

    // start()/stop() in context time bound the clip exactly, independent of
    // playbackRate - no reliance on the ambiguous start() duration argument.
    node.start(src.when, src.bufferOffset);
    node.stop(src.stopAt);
  }

  const mix = await ctx.startRendering();

  if (signal?.aborted) throw new Error('Export cancelled');

  const lim = masterLimiterOf(composition);
  if (lim.enabled) applyMasterLimiter(mix, lim.ceilingDb);

  // Sources existed, so a null here means AAC encoding was unavailable/unsupported/empty - a genuine
  // drop the caller must surface (the export will be silent despite the comp having audio).
  const audio = await encodeToAac(mix, signal);
  return { audio, droppedForEncoding: audio === null };
}

/** The composition's master limiter (absent = on at -1 dBFS). */
export function masterLimiterOf(composition: Composition): { enabled: boolean; ceilingDb: number } {
  const m = composition.settings.masterLimiter;
  return {
    enabled: m?.enabled !== false,
    ceilingDb: typeof m?.ceilingDb === 'number' && Number.isFinite(m.ceilingDb) ? Math.max(-24, Math.min(0, m.ceilingDb)) : DEFAULT_LIMITER.ceilingDb,
  };
}

/** Limit a rendered mix in place (time-aligned, stereo-linked). */
function applyMasterLimiter(mix: AudioBuffer, ceilingDb: number): void {
  const chs = channelsOf(mix).slice(0, 2);
  if (chs.length === 0) return;
  const out = limitChannels(chs, mix.sampleRate, { ceilingDb });
  for (let c = 0; c < out.length; c++) mix.copyToChannel(out[c], c);
}

/** Encode a rendered stereo mix to AAC via WebCodecs. Null if AAC is unavailable. */
async function encodeToAac(mix: AudioBuffer, signal?: AbortSignal): Promise<EncodedAudio | null> {
  if (typeof AudioEncoder === 'undefined' || typeof AudioData === 'undefined') return null;

  const sampleRate = mix.sampleRate;
  const numberOfChannels = Math.min(mix.numberOfChannels, EXPORT_CHANNELS);
  const config: AudioEncoderConfig = {
    codec: AAC_CODEC,
    sampleRate,
    numberOfChannels,
    bitrate: AUDIO_BITRATE,
  };

  try {
    const support = await AudioEncoder.isConfigSupported(config);
    if (!support.supported) return null;
  } catch {
    return null;
  }

  const chunks: EncodedAudio['chunks'] = [];
  let encodeError: Error | null = null;
  const encoder = new AudioEncoder({
    output: (chunk, meta) => chunks.push({ chunk, meta: meta ?? undefined }),
    error: (e) => {
      encodeError = e instanceof Error ? e : new Error(String(e));
    },
  });
  encoder.configure(config);

  const total = mix.length;
  const ch0 = mix.getChannelData(0);
  const ch1 = numberOfChannels > 1 ? mix.getChannelData(1) : ch0;
  const FRAMES_PER_CHUNK = 1024;

  for (let i = 0; i < total; i += FRAMES_PER_CHUNK) {
    if (signal?.aborted) {
      encoder.close();
      throw new Error('Export cancelled');
    }
    if (encodeError) {
      encoder.close();
      throw encodeError;
    }

    const n = Math.min(FRAMES_PER_CHUNK, total - i);
    // f32-planar layout: [ch0 frames..., ch1 frames...].
    const data = new Float32Array(n * numberOfChannels);
    data.set(ch0.subarray(i, i + n), 0);
    if (numberOfChannels > 1) data.set(ch1.subarray(i, i + n), n);

    const audioData = new AudioData({
      format: 'f32-planar',
      sampleRate,
      numberOfFrames: n,
      numberOfChannels,
      timestamp: Math.round((i / sampleRate) * 1_000_000),
      data,
    });
    encoder.encode(audioData);
    audioData.close();
  }

  await encoder.flush();
  encoder.close();
  if (encodeError) throw encodeError;
  if (chunks.length === 0) return null;

  return { chunks, sampleRate, numberOfChannels };
}
