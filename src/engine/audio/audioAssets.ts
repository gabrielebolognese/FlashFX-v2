// B93: audio made inside FlashFX becomes an ordinary audio asset (a 16-bit WAV in the project's media
// pool, persisted in IndexedDB with the project and carried by export_project), so it plays, mixes,
// exports and reloads exactly like an imported file:
//  - generateSfxAsset:          the pure SFX synth (core/audio/sfxSynth.ts), hit aligned to a frame.
//  - extractAudioSegmentAsset:  a time range of any video / audio asset's sound as its own asset.
//  - renderClipAudioAsset:      what a video CLIP plays (its speed / reverse / Time Remap applied, the
//                               same render the export uses) as its own asset.
// Browser-side (decodeAudioData via the asset manager); the DSP itself is pure and harnessed.

import { mediaAssetManager } from '../media/assetManager';
import { encodeWav } from './wavEncoder';
import { synthesizeSfx, alignHitToFrame, sfxLabel, type SfxOptions, type SfxSource, type SfxSound, type ResolvedSfx } from '../../core/audio/sfxSynth';
import { videoAudioPlan, videoLayerAudioTiming, renderPlanAudio } from '../../core/audio/videoAudio';
import { evaluateNumber } from '../../core/interpolation';
import type { VideoLayer } from '../../core/types';

/** The rate generated / rendered audio is written at. */
export const ASSET_SAMPLE_RATE = 48000;

/** Longest source excerpt fed to the reverse tail (seconds). */
const MAX_TAIL_SOURCE_SEC = 1.5;

function channelsOf(buffer: AudioBuffer): Float32Array[] {
  const out: Float32Array[] = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) out.push(buffer.getChannelData(c));
  return out;
}

/** Copy [startSec, endSec) of a decoded buffer's channels. */
function sliceChannels(buffer: AudioBuffer, startSec: number, endSec: number): Float32Array[] {
  const sr = buffer.sampleRate;
  const a = Math.max(0, Math.min(buffer.length, Math.round(startSec * sr)));
  const b = Math.max(a, Math.min(buffer.length, Math.round(endSec * sr)));
  return channelsOf(buffer).map((c) => c.slice(a, b));
}

/** Encode channels as WAV and import it as an audio asset. */
async function importChannels(channels: Float32Array[], sampleRate: number, fileName: string, projectId: string): Promise<{ assetId: string; durationSec: number; name: string }> {
  const blob = encodeWav(channels, sampleRate);
  const file = new File([blob], fileName, { type: 'audio/wav' });
  const { assetId, metadata } = await mediaAssetManager.importAudio(file, projectId);
  return { assetId, durationSec: metadata.duration, name: fileName };
}

/** A file-safe base name from an asset's name. */
function baseName(assetId: string, fallback: string): string {
  const n = mediaAssetManager.getAsset(assetId)?.name?.replace(/\.[^.]+$/, '');
  return (n && n.trim()) || fallback;
}

export interface GenerateSfxRequest extends SfxOptions {
  /** reverseTail: build the tail from this asset's sound (video or audio) instead of a synthetic hit. */
  sourceAssetId?: string;
  /** Source excerpt start / end in SOURCE seconds (default the first 1.5 s). */
  sourceStartSec?: number;
  sourceEndSec?: number;
  /** File name without extension (default "<Kind> (<preset>) s<seed>"). */
  name?: string;
}

export interface GeneratedSfx {
  assetId: string;
  name: string;
  durationSec: number;
  /** Where the sound lands, seconds from the asset start (after alignment). */
  hitSec: number;
  /** The hit's offset from the asset start in comp frames (exact). */
  hitFrames: number;
  params: ResolvedSfx;
}

/** Synthesize a request (resolving a reverse tail's source excerpt): what Generate imports and Preview plays. */
export async function renderSfx(req: GenerateSfxRequest): Promise<SfxSound> {
  let source: SfxSource | undefined;
  if (req.sourceAssetId) {
    if (req.kind !== 'reverseTail') throw new Error('"sourceAssetId" only applies to the reverseTail sound');
    const buffer = await mediaAssetManager.ensureAudioBuffer(req.sourceAssetId);
    if (!buffer) throw new Error(`asset "${req.sourceAssetId}" has no decodable audio`);
    const start = Math.max(0, req.sourceStartSec ?? 0);
    const end = Math.min(buffer.duration, req.sourceEndSec ?? start + MAX_TAIL_SOURCE_SEC);
    if (!(end > start)) throw new Error('the source excerpt is empty (check sourceStartSec / sourceEndSec)');
    source = { channels: sliceChannels(buffer, start, Math.min(end, start + MAX_TAIL_SOURCE_SEC)), sampleRate: buffer.sampleRate };
  }
  return synthesizeSfx(req, source, ASSET_SAMPLE_RATE);
}

/** Generate a sound and import it as an audio asset whose hit sits exactly on a frame boundary at `fps`. */
export async function generateSfxAsset(req: GenerateSfxRequest, fps: number, projectId: string): Promise<GeneratedSfx> {
  const sound = await renderSfx(req);
  const aligned = alignHitToFrame(sound, fps);
  const label = (req.name && req.name.trim()) || `${sfxLabel(sound.params)} s${sound.params.seed}`;
  const imported = await importChannels(aligned.channels, sound.sampleRate, `${label}.wav`, projectId);
  return { assetId: imported.assetId, name: imported.name, durationSec: imported.durationSec, hitSec: aligned.hitSec, hitFrames: aligned.hitFrames, params: sound.params };
}

/** A time range (source seconds) of a video / audio asset's sound as its own audio asset. */
export async function extractAudioSegmentAsset(assetId: string, projectId: string, startSec?: number, endSec?: number): Promise<{ assetId: string; name: string; durationSec: number; startSec: number; endSec: number }> {
  const buffer = await mediaAssetManager.ensureAudioBuffer(assetId);
  if (!buffer) throw new Error(`asset "${assetId}" has no decodable audio track`);
  const start = Math.max(0, startSec ?? 0);
  const end = Math.min(buffer.duration, endSec ?? buffer.duration);
  if (!(end > start)) throw new Error(`the range ${start.toFixed(3)}..${end.toFixed(3)} s is empty (the source has ${buffer.duration.toFixed(3)} s of audio)`);
  const chs = sliceChannels(buffer, start, end);
  const whole = start === 0 && end >= buffer.duration;
  const name = `${baseName(assetId, 'Audio')} audio${whole ? '' : ` ${start.toFixed(2)}-${end.toFixed(2)}s`}.wav`;
  const imported = await importChannels(chs, buffer.sampleRate, name, projectId);
  return { ...imported, startSec: start, endSec: end };
}

/**
 * What a video clip plays (speed, reverse, Time Remap applied via the same plan + render the export
 * uses; the clip's volume is NOT baked in) as its own audio asset spanning the clip.
 */
export async function renderClipAudioAsset(layer: VideoLayer, fps: number, projectId: string): Promise<{ assetId: string; name: string; durationSec: number }> {
  const remap = layer.video.timeRemap;
  const plan = videoAudioPlan(videoLayerAudioTiming(layer, fps, remap ? (f) => evaluateNumber(remap, f) : undefined));
  if (plan.mode === 'silent') throw new Error(`"${layer.name}" is frozen on one frame, so it plays no sound (clear video.freezeSourceFrame first)`);
  const source = await mediaAssetManager.ensureAudioBuffer(layer.video.assetId);
  if (!source) throw new Error(`"${layer.name}" has no decodable audio track`);
  const [L, R] = renderPlanAudio({ channels: channelsOf(source), sampleRate: source.sampleRate }, plan, ASSET_SAMPLE_RATE);
  if (L.length === 0) throw new Error(`"${layer.name}" has no audible range`);
  return importChannels([L, R], ASSET_SAMPLE_RATE, `${layer.name || baseName(layer.video.assetId, 'Clip')} audio.wav`, projectId);
}
