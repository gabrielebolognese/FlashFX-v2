import type { Composition, AudioLayer, VideoLayer } from '../../core/types';
import { evaluateNumber } from '../../core/interpolation';
import { mediaAssetManager } from './assetManager';
import { videoAudioPlayer } from '../video/videoAudioPlayer';
import { audioTransport } from '../audio/audioTransport';
import { computeSourceSchedule } from '../audio/audioScheduleMath';
import { videoAudioPlan, videoLayerAudioTiming, renderPlanAudio, videoAudioPlanKey, type VideoAudioPlan } from '../../core/audio/videoAudio';
import { DEFAULT_LIMITER } from '../../core/audio/limiter';

/** How many rendered (reversed / remapped) clip buffers stay cached. */
const MAX_RENDERED_CLIPS = 8;

export interface AudioDiagnostics {
  contextState: AudioContextState | 'uninitialized';
  activeSources: number;
  pendingBuffers: string[];
  failedAssets: string[];
}

/**
 * Derives a unique scheduling key for each audible layer. Audio layers use
 * their layer id directly; video layers are prefixed to avoid collisions.
 */
function layerKey(layer: { id: string; type: string }): string {
  return layer.type === 'video' ? `video_${layer.id}` : layer.id;
}

class AudioPlaybackEngine {
  private context: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private gainNodes = new Map<string, GainNode>();
  private sourceNodes = new Map<string, AudioBufferSourceNode>();
  private activeKeys = new Set<string>();
  /** Asset ids whose video audio is currently synced (played through videoAudioPlayer). */
  private activeVideoAssets = new Set<string>();
  private isPlaying = false;
  private lastComposition: Composition | null = null;
  private lastFrame = 0;
  private lastFrameRate = 30;
  private failedAssets = new Set<string>();
  private pendingAssets = new Set<string>();
  private bufferReadyUnsub: (() => void) | null = null;
  /** B93: each video layer's audio plan, cached per layer object (immutable updates = a new object). */
  private planCache = new WeakMap<VideoLayer, { fps: number; plan: VideoAudioPlan }>();
  /** B93: rendered (reversed / remapped) clip buffers by plan key, LRU-bounded. */
  private renderedClips = new Map<string, AudioBuffer>();
  private renderingClips = new Set<string>();
  /** The plan key each playing rendered video source was built from (a changed plan restarts it). */
  private activeRenderedKeys = new Map<string, string>();

  private ensureContext(): AudioContext {
    // One shared context + master graph for audio layers AND video-clip audio.
    this.context = audioTransport.getContext();
    this.masterGain = audioTransport.getMasterGain();
    return this.context;
  }

  getAnalyserLeft(): AnalyserNode | null { return audioTransport.getAnalyserLeft(); }
  getAnalyserRight(): AnalyserNode | null { return audioTransport.getAnalyserRight(); }
  getMasterAnalyser(): AnalyserNode | null { return audioTransport.getMasterAnalyser(); }

  private async resumeContext(): Promise<void> {
    await audioTransport.resume();
  }

  startPlayback(composition: Composition, currentFrame: number, frameRate: number): void {
    this.stopAllSources();
    this.isPlaying = true;
    this.lastComposition = composition;
    this.lastFrame = currentFrame;
    this.lastFrameRate = frameRate;

    this.resumeContext();
    this.evaluateAndSchedule(composition, currentFrame, frameRate);
    this.listenForBufferReady();
  }

  private listenForBufferReady(): void {
    if (this.bufferReadyUnsub) return;
    this.bufferReadyUnsub = mediaAssetManager.subscribe(() => {
      if (!this.isPlaying || !this.lastComposition) return;
      if (this.pendingAssets.size === 0) return;

      let anyResolved = false;
      for (const assetId of this.pendingAssets) {
        if (mediaAssetManager.getAudioBuffer(assetId)) {
          this.pendingAssets.delete(assetId);
          anyResolved = true;
        }
      }

      if (anyResolved) {
        this.evaluateAndSchedule(this.lastComposition!, this.lastFrame, this.lastFrameRate);
      }
    });
  }

  /**
   * Core scheduling method: determines which layers should be audible at the
   * given frame, starts sources for newly-active layers, and stops sources for
   * layers that are no longer active. This is called on every frame advance
   * so that clip transitions are handled seamlessly.
   */
  private evaluateAndSchedule(composition: Composition, currentFrame: number, frameRate: number): void {
    const ctx = this.ensureContext();
    const currentTime = currentFrame / frameRate;

    // B93: the master limiter follows the composition (the export runs the same limiter).
    const lim = composition.settings.masterLimiter;
    audioTransport.setLimiter(lim?.enabled !== false, typeof lim?.ceilingDb === 'number' ? lim.ceilingDb : DEFAULT_LIMITER.ceilingDb);

    // Build track mute/hidden lookup
    const tracks = composition.tracks || [];
    const mutedTrackIds = new Set(tracks.filter((t) => t.muted || !t.visible).map((t) => t.id));

    // Determine which buffer sources should be audible right now: AUDIO layers, and VIDEO layers whose
    // audio is pre-rendered (reversed / Time Remap / extreme speed - core/audio/videoAudio.ts). Other
    // video audio plays through <video> elements re-synced every frame (reconcileVideoAudio).
    const shouldBeActive = new Set<string>();
    const renderedVideo: { layer: VideoLayer; plan: VideoAudioPlan; key: string }[] = [];

    for (const layer of composition.layers) {
      if (!layer.visible) continue;
      if (layer.trackId && mutedTrackIds.has(layer.trackId)) continue;
      if (currentFrame < layer.inPoint || currentFrame >= layer.outPoint) continue;

      if (layer.type === 'audio' && !layer.audio.muted) {
        shouldBeActive.add(layerKey(layer));
      } else if (layer.type === 'video' && !layer.video.muted) {
        const plan = this.planFor(layer, frameRate);
        if (plan.mode !== 'rendered') continue;
        const key = layerKey(layer);
        shouldBeActive.add(key);
        renderedVideo.push({ layer, plan, key });
      }
    }

    // Stop sources that are no longer active, or whose rendered plan changed (e.g. the remap was edited).
    for (const key of this.activeKeys) {
      if (!shouldBeActive.has(key)) { this.stopSource(key); continue; }
      const rv = renderedVideo.find((r) => r.key === key);
      if (rv && this.activeRenderedKeys.get(key) !== videoAudioPlanKey(rv.layer.video.assetId, rv.plan, ctx.sampleRate)) this.stopSource(key);
    }

    // Start sources for newly-active audio layers (one-shot AudioBufferSourceNodes)
    for (const layer of composition.layers) {
      if (layer.type !== 'audio') continue;
      if (!layer.visible) continue;
      if (layer.trackId && mutedTrackIds.has(layer.trackId)) continue;
      if (currentFrame < layer.inPoint || currentFrame >= layer.outPoint) continue;

      const key = layerKey(layer);
      if (!shouldBeActive.has(key)) continue;
      if (this.activeKeys.has(key)) continue; // Already playing

      this.scheduleAudioLayer(layer, currentTime, currentFrame, frameRate, ctx);
    }

    // Start rendered video audio (built on first use from the decoded source, then cached).
    for (const rv of renderedVideo) {
      if (this.activeKeys.has(rv.key)) continue;
      this.scheduleRenderedVideo(rv.layer, rv.plan, rv.key, currentTime, currentFrame, ctx);
    }

    // Reconcile video audio every frame (drift correction + live mute + pause
    // clips that left range).
    this.reconcileVideoAudio(composition, currentFrame, frameRate, mutedTrackIds);
  }

  /** B93: a video layer's audio plan (cached per layer object + fps). */
  private planFor(layer: VideoLayer, frameRate: number): VideoAudioPlan {
    const hit = this.planCache.get(layer);
    if (hit && hit.fps === frameRate) return hit.plan;
    const remap = layer.video.timeRemap;
    const plan = videoAudioPlan(videoLayerAudioTiming(layer, frameRate, remap ? (f) => evaluateNumber(remap, f) : undefined));
    this.planCache.set(layer, { fps: frameRate, plan });
    return plan;
  }

  /**
   * B93: play a reversed / remapped clip's audio: render it along the picture's source time from the
   * decoded source (once per plan, cached), then schedule it like an audio layer at 1x from the clip
   * start. While the source decodes the clip is silent; it starts as soon as the buffer is ready.
   */
  private scheduleRenderedVideo(layer: VideoLayer, plan: VideoAudioPlan, key: string, currentTime: number, currentFrame: number, ctx: AudioContext): void {
    const planKey = videoAudioPlanKey(layer.video.assetId, plan, ctx.sampleRate);
    const buffer = this.renderedClips.get(planKey);
    if (!buffer) {
      if (this.renderingClips.has(planKey)) return;
      this.renderingClips.add(planKey);
      void mediaAssetManager.ensureAudioBuffer(layer.video.assetId).then((source) => {
        if (!source) { this.failedAssets.add(layer.video.assetId); return; }
        const chs: Float32Array[] = [];
        for (let c = 0; c < source.numberOfChannels; c++) chs.push(source.getChannelData(c));
        const [L, R] = renderPlanAudio({ channels: chs, sampleRate: source.sampleRate }, plan, ctx.sampleRate);
        if (L.length === 0) return;
        const out = ctx.createBuffer(2, L.length, ctx.sampleRate);
        out.copyToChannel(L, 0);
        out.copyToChannel(R, 1);
        this.renderedClips.set(planKey, out);
        while (this.renderedClips.size > MAX_RENDERED_CLIPS) {
          const oldest = this.renderedClips.keys().next().value;
          if (oldest === undefined) break;
          this.renderedClips.delete(oldest);
        }
        if (this.isPlaying && this.lastComposition) this.evaluateAndSchedule(this.lastComposition, this.lastFrame, this.lastFrameRate);
      }).finally(() => { this.renderingClips.delete(planKey); });
      return;
    }
    // LRU touch.
    this.renderedClips.delete(planKey);
    this.renderedClips.set(planKey, buffer);

    const schedule = computeSourceSchedule(
      {
        clipStartCompSec: plan.clipStart,
        clipDurationCompSec: plan.clipEnd - plan.clipStart,
        startOffsetSec: 0,
        playbackRate: 1,
        bufferDurationSec: buffer.duration,
      },
      { anchorCompSec: currentTime, anchorClockTime: ctx.currentTime, masterRate: 1 }
    );
    if (!schedule) return;
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    const gain = ctx.createGain();
    gain.gain.value = layer.video.volume ? Math.max(0, Math.min(2, evaluateNumber(layer.video.volume, currentFrame))) : 1;
    source.connect(gain);
    gain.connect(this.masterGain!);
    try {
      source.start(schedule.when, schedule.offset, schedule.duration);
    } catch (err) {
      console.warn(`[AudioEngine] Failed to start rendered video audio for layer "${layer.name}":`, err);
      return;
    }
    this.sourceNodes.set(key, source);
    this.gainNodes.set(key, gain);
    this.activeKeys.add(key);
    this.activeRenderedKeys.set(key, planKey);
    source.onended = () => {
      try { source.disconnect(); } catch { /* already gone */ }
      try { gain.disconnect(); } catch { /* already gone */ }
      if (this.sourceNodes.get(key) === source) this.sourceNodes.delete(key);
      if (this.gainNodes.get(key) === gain) this.gainNodes.delete(key);
    };
  }

  /**
   * Reconcile video-layer audio every frame. Unlike `audio` layers (one-shot
   * AudioBufferSourceNodes started once), video audio plays through <video>
   * elements managed by videoAudioPlayer and must be re-synced to the playhead
   * each frame (drift correction), re-muted when the mute flag toggles mid-play,
   * and paused when a clip scrolls out of range. The old code only touched video
   * at clip activation, so video audio drifted, ignored live mute toggles, and
   * kept playing after a trimmed clip ended. B93: the target is the PICTURE's
   * source time (the plan), and only forward constant-speed ('native') clips use
   * the element; frozen clips are silent and reversed / remapped clips play a
   * rendered buffer (scheduleRenderedVideo).
   */
  private reconcileVideoAudio(
    composition: Composition,
    currentFrame: number,
    frameRate: number,
    mutedTrackIds: Set<string>
  ): void {
    const currentTime = currentFrame / frameRate;
    const stillActive = new Set<string>();

    for (const layer of composition.layers) {
      if (layer.type !== 'video') continue;
      if (!layer.visible) continue;
      if (layer.trackId && mutedTrackIds.has(layer.trackId)) continue;
      if (currentFrame < layer.inPoint || currentFrame >= layer.outPoint) continue;

      const plan = this.planFor(layer, frameRate);
      if (plan.mode !== 'native' || plan.segments.length === 0) continue;
      const seg = plan.segments[0];
      const assetId = layer.video.assetId;
      videoAudioPlayer.syncToPlayhead(assetId, seg.srcStart + (currentTime - seg.compStart) * seg.rate, this.isPlaying, seg.rate);
      const volume = layer.video.volume ? evaluateNumber(layer.video.volume, currentFrame) : 1;
      videoAudioPlayer.setGain(assetId, layer.video.muted ? 0 : volume);
      stillActive.add(assetId);
    }

    // Pause assets whose clips left range (or whose track was muted/hidden, or that are now silent /
    // rendered instead).
    for (const assetId of this.activeVideoAssets) {
      if (!stillActive.has(assetId)) {
        videoAudioPlayer.pause(assetId);
      }
    }
    this.activeVideoAssets = stillActive;
  }

  private scheduleAudioLayer(
    layer: AudioLayer,
    currentTime: number,
    currentFrame: number,
    frameRate: number,
    ctx: AudioContext
  ): void {
    const buffer = mediaAssetManager.getAudioBuffer(layer.audio.assetId);
    if (!buffer) {
      this.pendingAssets.add(layer.audio.assetId);
      return;
    }

    const volume = evaluateNumber(layer.audio.volume, currentFrame);
    const pitch = evaluateNumber(layer.audio.pitch, currentFrame);
    // Pitch shift is a resample (Web Audio has no pitch-preserving rate) - so it
    // also sets how fast the source buffer is consumed per composition-second.
    const rate = Math.max(0.25, Math.min(4, Math.pow(2, pitch / 12)));

    // Shared clip→source scheduling (the SAME math the export mixer's anchor
    // reproduces - see engine/audio/audioScheduleMath + verify:audioschedule).
    // The preview anchors at (current playhead, ctx.currentTime, rate 1): a clip
    // already playing at the anchor starts now, advanced into its buffer by how
    // far past the clip start we are - scaled by the clip's own rate. The old
    // inline math advanced the offset UNSCALED, so pressing play with the
    // playhead parked mid-clip started a pitched clip at the wrong sample.
    const schedule = computeSourceSchedule(
      {
        clipStartCompSec: layer.inPoint / frameRate,
        clipDurationCompSec: (layer.outPoint - layer.inPoint) / frameRate,
        startOffsetSec: (layer.audio.startOffset ?? 0) / frameRate,
        playbackRate: rate,
        bufferDurationSec: buffer.duration,
      },
      { anchorCompSec: currentTime, anchorClockTime: ctx.currentTime, masterRate: 1 }
    );
    if (!schedule) return;

    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.playbackRate.value = rate;

    const gain = ctx.createGain();
    gain.gain.value = Math.max(0, Math.min(2, volume));
    source.connect(gain);
    gain.connect(this.masterGain!);

    try {
      source.start(schedule.when, schedule.offset, schedule.duration);
    } catch (err) {
      console.warn(`[AudioEngine] Failed to start audio source for layer "${layer.name}":`, err);
      return;
    }

    const key = layerKey(layer);
    this.sourceNodes.set(key, source);
    this.gainNodes.set(key, gain);
    this.activeKeys.add(key);

    // A source with a finite duration ends on its OWN when its buffer/clip runs out
    // (e.g. a 3s SFX on a 10s layer, or the sample-accurate end just before the
    // rAF-jittered outPoint crossing). Disconnect it from the master graph then -
    // otherwise the node leaks: fadeAndStop's teardown only runs when we explicitly
    // stop a STILL-PLAYING source, never for one that already ended. Keep the key in
    // activeKeys so the one-shot isn't re-scheduled while the clip is still in range;
    // drop only the node maps. If we later stopSource() a still-playing instance,
    // fadeAndStop reassigns onended to its own fade-teardown, superseding this.
    source.onended = () => {
      try { source.disconnect(); } catch { /* already gone */ }
      try { gain.disconnect(); } catch { /* already gone */ }
      if (this.sourceNodes.get(key) === source) this.sourceNodes.delete(key);
      if (this.gainNodes.get(key) === gain) this.gainNodes.delete(key);
    };
  }

  /**
   * Stop and tear down one scheduled source with a short gain ramp to zero so it
   * never cuts on a non-zero sample (an audible click on every clip boundary,
   * pause, and seek). The map entries are removed synchronously (so activeKeys
   * bookkeeping is unaffected); the nodes disconnect after the fade via `onended`.
   */
  private stopSource(key: string): void {
    const source = this.sourceNodes.get(key);
    const gain = this.gainNodes.get(key);
    this.sourceNodes.delete(key);
    this.gainNodes.delete(key);
    this.activeKeys.delete(key);
    this.activeRenderedKeys.delete(key);
    this.fadeAndStop(source, gain);
  }

  /** ~8ms declick fade, then stop; disconnect the nodes once the fade finishes. */
  private static readonly DECLICK_SEC = 0.008;
  private fadeAndStop(
    source: AudioBufferSourceNode | undefined,
    gain: GainNode | undefined
  ): void {
    if (!source) {
      if (gain) { try { gain.disconnect(); } catch { /* already gone */ } }
      return;
    }
    const ctx = this.context;
    const disconnect = () => {
      try { source.disconnect(); } catch { /* already gone */ }
      if (gain) { try { gain.disconnect(); } catch { /* already gone */ } }
    };
    if (gain && ctx) {
      const now = ctx.currentTime;
      const end = now + AudioPlaybackEngine.DECLICK_SEC;
      try {
        gain.gain.cancelScheduledValues(now);
        gain.gain.setValueAtTime(gain.gain.value, now);
        gain.gain.linearRampToValueAtTime(0, end);
      } catch { /* automation rejected - stop still runs below */ }
      try {
        source.stop(end);
        source.onended = disconnect; // disconnect only after the fade is heard
        return;
      } catch { /* already stopped - fall through to immediate teardown */ }
    } else {
      try { source.stop(); } catch { /* already stopped */ }
    }
    disconnect();
  }

  /**
   * Called on every frame advance during playback. Detects clip transitions
   * (new clips entering range, old clips leaving range) and updates the
   * active source set accordingly. Also updates volume/gain for ongoing clips.
   */
  updatePlayback(composition: Composition, currentFrame: number, frameRate: number): void {
    if (!this.isPlaying) return;
    this.lastComposition = composition;
    this.lastFrame = currentFrame;
    this.lastFrameRate = frameRate;

    this.evaluateAndSchedule(composition, currentFrame, frameRate);
    this.updateVolumes(composition, currentFrame);
  }

  private updateVolumes(composition: Composition, currentFrame: number): void {
    if (!this.context) return;
    const now = this.context.currentTime;

    for (const layer of composition.layers) {
      // Native video volume/mute is applied in reconcileVideoAudio via videoAudioPlayer (its gain lives
      // on the <video> element's node); rendered video audio has a gain node here like audio layers.
      if (layer.type !== 'audio' && layer.type !== 'video') continue;
      const key = layerKey(layer);
      const gain = this.gainNodes.get(key);
      if (!gain) continue;
      const muted = layer.type === 'audio' ? layer.audio.muted : layer.video.muted;
      if (muted) {
        gain.gain.setTargetAtTime(0, now, 0.02);
        continue;
      }
      const prop = layer.type === 'audio' ? layer.audio.volume : layer.video.volume;
      const volume = prop ? evaluateNumber(prop, currentFrame) : 1;
      gain.gain.setTargetAtTime(Math.max(0, Math.min(2, volume)), now, 0.02);
    }
  }

  stopPlayback(): void {
    this.isPlaying = false;
    this.lastComposition = null;
    this.pendingAssets.clear();
    this.stopAllSources();

    if (this.bufferReadyUnsub) {
      this.bufferReadyUnsub();
      this.bufferReadyUnsub = null;
    }
  }

  private stopAllSources(): void {
    // Snapshot then clear the maps up front so bookkeeping is consistent even
    // though each source keeps playing for the ~8ms declick fade before it stops.
    const pairs: Array<[AudioBufferSourceNode, GainNode | undefined]> = [];
    for (const [key, source] of this.sourceNodes) {
      pairs.push([source, this.gainNodes.get(key)]);
    }
    this.sourceNodes.clear();
    this.gainNodes.clear();
    this.activeKeys.clear();
    this.activeRenderedKeys.clear();
    for (const [source, gain] of pairs) {
      this.fadeAndStop(source, gain);
    }
    // Pause video audio too: it plays through <video> elements that stopping the
    // buffer sources doesn't touch, so without this it kept playing after pause.
    for (const assetId of this.activeVideoAssets) {
      videoAudioPlayer.pause(assetId);
    }
    this.activeVideoAssets.clear();
  }

  getDiagnostics(): AudioDiagnostics {
    return {
      contextState: this.context?.state ?? 'uninitialized',
      activeSources: this.sourceNodes.size,
      pendingBuffers: [...this.pendingAssets],
      failedAssets: [...this.failedAssets],
    };
  }

  destroy(): void {
    this.stopPlayback();
    // The AudioContext + master graph are owned by audioTransport (shared with
    // video-clip audio), so don't close them here - just drop local references.
    this.context = null;
    this.masterGain = null;
    this.failedAssets.clear();
  }
}

export const audioPlaybackEngine = new AudioPlaybackEngine();
