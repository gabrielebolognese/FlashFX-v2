import { audioTransport } from '../audio/audioTransport';

const DRIFT_THRESHOLD_SEC = 0.08;

interface AudioPlayerRecord {
  element: HTMLVideoElement;
  sourceNode: MediaElementAudioSourceNode;
  gainNode: GainNode;
  objectUrl: string;
  muted: boolean;
  refCount: number;
}

class VideoAudioPlayer {
  private players = new Map<string, AudioPlayerRecord>();

  initAudio(assetId: string, file: File): void {
    const existing = this.players.get(assetId);
    if (existing) {
      existing.refCount++;
      return;
    }

    const element = document.createElement('video');
    const objectUrl = URL.createObjectURL(file);
    element.src = objectUrl;
    // 'metadata', NOT 'auto': 'auto' makes every hidden <video> buffer its ENTIRE file into memory the
    // moment it's created, so opening a project with N videos loaded N full files at once → OOM. With
    // 'metadata' the browser fetches only headers and buffers media on demand once the clip actually
    // plays (still smooth; buffering catches up during playback).
    element.preload = 'metadata';
    element.muted = false;
    element.volume = 1;
    // B93: speed changes pitch (a resample), exactly like the export mixer's AudioBufferSourceNode
    // playbackRate, so a 2x clip sounds the same in preview and in the exported file.
    element.preservesPitch = false;
    (element as HTMLVideoElement & { webkitPreservesPitch?: boolean }).webkitPreservesPitch = false;
    element.style.display = 'none';
    document.body.appendChild(element);

    // Shared context + master graph → video audio reaches the master gain + VU
    // meters and is resumed with the rest of playback (was a private, never-resumed
    // context → silent on load + dead meters).
    const ctx = audioTransport.getContext();
    const sourceNode = ctx.createMediaElementSource(element);
    const gainNode = ctx.createGain();
    gainNode.gain.value = 1;
    sourceNode.connect(gainNode);
    gainNode.connect(audioTransport.getMasterGain());

    this.players.set(assetId, {
      element,
      sourceNode,
      gainNode,
      objectUrl,
      muted: false,
      refCount: 1,
    });
  }

  hasAudioTrack(assetId: string): boolean {
    const record = this.players.get(assetId);
    if (!record) return false;
    const el = record.element;
    // audioTracks is non-standard (not in the DOM lib types); only some browsers expose it.
    const tracks = (el as HTMLMediaElement & { audioTracks?: { length: number } }).audioTracks;
    if ('audioTracks' in el && tracks) {
      return tracks.length > 0;
    }
    return true;
  }

  /**
   * Keep the hidden element on the picture's source time. `targetTime` is the SOURCE second the picture
   * shows now (core/audio/videoAudio.ts plan: startOffset in comp frames x speed); `playbackRate` is the
   * clip speed. B93: the old target (comp time - layer start + startOffset / sourceFps) ignored speed, so
   * a 2x clip was re-seeked every 80 ms and a trimmed clip started at the wrong source time.
   */
  syncToPlayhead(
    assetId: string,
    targetTime: number,
    isPlaying: boolean,
    playbackRate: number,
  ): void {
    const record = this.players.get(assetId);
    if (!record) return;

    const el = record.element;

    if (targetTime < 0 || targetTime > el.duration) {
      if (!el.paused) el.pause();
      return;
    }

    if (isPlaying) {
      if (Math.abs(el.playbackRate - playbackRate) > 0.01) {
        el.playbackRate = playbackRate;
      }
      if (el.paused) {
        el.currentTime = targetTime;
        el.play().catch(() => {});
      } else {
        const drift = Math.abs(el.currentTime - targetTime);
        if (drift > DRIFT_THRESHOLD_SEC) {
          el.currentTime = targetTime;
        }
      }
    } else {
      if (!el.paused) {
        el.pause();
      }
      el.currentTime = targetTime;
    }
  }

  /**
   * Pause a single asset's audio element. Used when a clip scrolls out of range:
   * syncToPlayhead only self-pauses when targetTime leaves [0, duration], which a
   * *trimmed* clip (outPoint before the source end) never does, so the caller
   * must pause it explicitly.
   */
  pause(assetId: string): void {
    const record = this.players.get(assetId);
    if (record && !record.element.paused) {
      record.element.pause();
    }
  }

  setMuted(assetId: string, muted: boolean): void {
    const record = this.players.get(assetId);
    if (!record) return;
    record.muted = muted;
    record.gainNode.gain.value = muted ? 0 : 1;
  }

  setVolume(assetId: string, volume: number): void {
    const record = this.players.get(assetId);
    if (!record) return;
    if (record.muted) return;
    record.gainNode.gain.value = Math.max(0, Math.min(2, volume));
  }

  /** B93: the clip's gain (0 when muted, else its volume 0..2), smoothed to avoid zipper noise. */
  setGain(assetId: string, gain: number): void {
    const record = this.players.get(assetId);
    if (!record) return;
    const g = Math.max(0, Math.min(2, gain));
    record.muted = g === 0;
    const param = record.gainNode.gain;
    if (Math.abs(param.value - g) < 1e-4) return;
    const ctx = record.gainNode.context;
    try { param.setTargetAtTime(g, ctx.currentTime, 0.015); } catch { param.value = g; }
  }

  addRef(assetId: string): void {
    const record = this.players.get(assetId);
    if (record) record.refCount++;
  }

  releaseRef(assetId: string): void {
    const record = this.players.get(assetId);
    if (!record) return;
    record.refCount--;
    if (record.refCount <= 0) {
      this.destroyAudio(assetId);
    }
  }

  destroyAudio(assetId: string): void {
    const record = this.players.get(assetId);
    if (!record) return;

    record.element.pause();
    URL.revokeObjectURL(record.objectUrl);
    record.sourceNode.disconnect();
    record.gainNode.disconnect();
    if (record.element.parentNode) {
      record.element.parentNode.removeChild(record.element);
    }
    this.players.delete(assetId);
  }

  pauseAll(): void {
    for (const record of this.players.values()) {
      if (!record.element.paused) {
        record.element.pause();
      }
    }
  }

  destroyAll(): void {
    for (const assetId of [...this.players.keys()]) {
      this.destroyAudio(assetId);
    }
  }
}

export const videoAudioPlayer = new VideoAudioPlayer();

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      videoAudioPlayer.pauseAll();
    }
  });

  window.addEventListener('unload', () => {
    videoAudioPlayer.destroyAll();
  });
}
