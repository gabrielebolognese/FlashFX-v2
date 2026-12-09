import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X, AudioWaveform, Loader2, Check, Play, Square, Dices } from 'lucide-react';
import { useGenerateSoundStore } from '../../../store/generateSound';
import { useEditorStore } from '../../../store/editor';
import { useTimelineStore } from '../../../store/timeline';
import { useProjectStore } from '../../../project-system/hooks/useProjectStore';
import { audioTransport } from '../../../engine/audio/audioTransport';
import { renderSfx, generateSfxAsset, type GenerateSfxRequest } from '../../../engine/audio/audioAssets';
import { resolveSfx, placementForHit, SFX_KINDS, SFX_PRESETS, type SfxKind, type ResolvedSfx } from '../../../core/audio/sfxSynth';
import { videoAudioPlan, videoLayerAudioTiming, planSourceSecondsAt } from '../../../core/audio/videoAudio';
import { evaluateNumber } from '../../../core/interpolation';

// B93 Generate Sound: the SFX synth (core/audio/sfxSynth.ts) with presets, the key knobs per sound and a
// preview; Generate imports the sound as an audio asset (WAV, saved with the project) and, by default,
// places it so its hit lands on the playhead. The agent does the same with agent.generateSound.

const KIND_LABEL: Record<SfxKind, string> = { boom: 'Boom', riser: 'Riser', whoosh: 'Whoosh', reverseTail: 'Reverse Tail', impact: 'Impact', roomTone: 'Room Tone' };
const KIND_HINT: Record<SfxKind, string> = {
  boom: 'Sub boom: a pitch-swept sine with a click. The hit is its start.',
  riser: 'A rising tone + noise that swells into its end. The hit is its end.',
  whoosh: 'A band-passed noise sweep that crosses the stereo field. The hit is its peak.',
  reverseTail: 'A reverb tail played backwards, swelling INTO the hit at its end. From a synthetic hit or a clip\'s own sound.',
  impact: 'A noise-burst transient with a low thump. The hit is its start.',
  roomTone: 'Steady shaped noise to glue cuts together. Starts at the playhead.',
};

type KnobKey = keyof Omit<ResolvedSfx, 'kind' | 'preset' | 'seed'>;
interface Knob { key: KnobKey; label: string; min: number; max: number; step: number; unit?: string }

const LEN: Knob = { key: 'lengthSec', label: 'Length', min: 0.1, max: 8, step: 0.05, unit: 's' };
const PEAK: Knob = { key: 'peakDb', label: 'Peak', min: -24, max: 0, step: 0.5, unit: 'dB' };
const KNOBS: Record<SfxKind, Knob[]> = {
  boom: [LEN, { key: 'startHz', label: 'Start pitch', min: 40, max: 400, step: 1, unit: 'Hz' }, { key: 'endHz', label: 'End pitch', min: 20, max: 120, step: 1, unit: 'Hz' },
    { key: 'decaySec', label: 'Decay', min: 0.05, max: 2, step: 0.01, unit: 's' }, { key: 'click', label: 'Click', min: 0, max: 1, step: 0.01 }, { key: 'drive', label: 'Drive', min: 0, max: 1, step: 0.01 }, PEAK],
  riser: [LEN, { key: 'startHz', label: 'Start pitch', min: 60, max: 1000, step: 1, unit: 'Hz' }, { key: 'endHz', label: 'End pitch', min: 200, max: 4000, step: 1, unit: 'Hz' },
    { key: 'noise', label: 'Noise', min: 0, max: 1, step: 0.01 }, { key: 'curve', label: 'Swell curve', min: 0.5, max: 6, step: 0.1 }, PEAK],
  whoosh: [LEN, { key: 'lowHz', label: 'Low', min: 80, max: 2000, step: 10, unit: 'Hz' }, { key: 'highHz', label: 'High', min: 500, max: 12000, step: 50, unit: 'Hz' },
    { key: 'pan', label: 'Pan travel', min: -1, max: 1, step: 0.05 }, { key: 'peakAt', label: 'Peak at', min: 0.1, max: 0.9, step: 0.01 }, PEAK],
  reverseTail: [LEN, { key: 'decaySec', label: 'Decay', min: 0.1, max: 3, step: 0.01, unit: 's' }, { key: 'roomSize', label: 'Room size', min: 0, max: 1, step: 0.01 },
    { key: 'damping', label: 'Damping', min: 0, max: 1, step: 0.01 }, PEAK],
  impact: [LEN, { key: 'decaySec', label: 'Decay', min: 0.01, max: 0.3, step: 0.005, unit: 's' }, { key: 'brightness', label: 'Brightness', min: 0, max: 1, step: 0.01 },
    { key: 'thump', label: 'Thump', min: 0, max: 1, step: 0.01 }, PEAK],
  roomTone: [{ ...LEN, max: 30 }, { key: 'levelDb', label: 'Level', min: -70, max: -12, step: 0.5, unit: 'dB' }, { key: 'lowpassHz', label: 'Low-pass', min: 100, max: 12000, step: 50, unit: 'Hz' },
    { key: 'movement', label: 'Drift', min: 0, max: 1, step: 0.01 }, { key: 'color', label: 'Pink / brown', min: 0, max: 1, step: 0.01 }],
};

export function GenerateSoundModal() {
  const open = useGenerateSoundStore((s) => s.open);
  const close = useGenerateSoundStore((s) => s.close);
  const playhead = useTimelineStore((s) => s.currentFrame);

  const [kind, setKind] = useState<SfxKind>('boom');
  const [preset, setPreset] = useState<string>('sub');
  const [seed, setSeed] = useState(1);
  const [overrides, setOverrides] = useState<Partial<Record<KnobKey, number>>>({});
  const [place, setPlace] = useState(true);
  const [sourceLayerId, setSourceLayerId] = useState('');
  const [busy, setBusy] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const previewRef = useRef<AudioBufferSourceNode | null>(null);

  const resolved = useMemo(() => resolveSfx({ kind, preset, seed, ...overrides }), [kind, preset, seed, overrides]);

  // Clips on the timeline that carry sound (the reverse tail can be built from one).
  const [sources, setSources] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    if (!open) return;
    const comp = useEditorStore.getState().composition;
    setSources(comp.layers.filter((l) => l.type === 'video' || l.type === 'audio').map((l) => ({ id: l.id, name: l.name })));
    setError(null);
  }, [open]);

  const stopPreview = useCallback(() => {
    try { previewRef.current?.stop(); } catch { /* already stopped */ }
    previewRef.current = null;
    setPlaying(false);
  }, []);
  useEffect(() => () => stopPreview(), [stopPreview]);
  useEffect(() => { if (!open) stopPreview(); }, [open, stopPreview]);

  const pickKind = (k: SfxKind) => { setKind(k); setPreset(Object.keys(SFX_PRESETS[k])[0]); setOverrides({}); };
  const pickPreset = (p: string) => { setPreset(p); setOverrides({}); };

  /** The request: preset + knobs, and for the reverse tail the source clip's sound at the playhead. */
  const buildRequest = useCallback((): GenerateSfxRequest => {
    const req: GenerateSfxRequest = { kind, preset, seed, ...overrides };
    if (kind === 'reverseTail' && sourceLayerId) {
      const comp = useEditorStore.getState().composition;
      const fps = comp.settings.frameRate;
      const src = comp.layers.find((l) => l.id === sourceLayerId);
      if (src?.type === 'video') {
        const remap = src.video.timeRemap;
        const plan = videoAudioPlan(videoLayerAudioTiming(src, fps, remap ? (f) => evaluateNumber(remap, f) : undefined));
        const t = planSourceSecondsAt(plan, Math.max(src.inPoint, Math.min(src.outPoint - 1, playhead)) / fps);
        if (t === null || plan.mode === 'silent') throw new Error(`"${src.name}" plays no sound at the playhead`);
        req.sourceAssetId = src.video.assetId;
        req.sourceStartSec = Math.max(0, t);
      } else if (src?.type === 'audio') {
        req.sourceAssetId = src.audio.assetId;
        req.sourceStartSec = Math.max(0, (src.audio.startOffset + (Math.max(src.inPoint, playhead) - src.inPoint)) / fps);
      }
    }
    return req;
  }, [kind, preset, seed, overrides, sourceLayerId, playhead]);

  const handlePreview = useCallback(async () => {
    if (playing) { stopPreview(); return; }
    setError(null);
    try {
      const sound = await renderSfx(buildRequest());
      await audioTransport.resume();
      const ctx = audioTransport.getContext();
      const buf = ctx.createBuffer(2, sound.channels[0].length, sound.sampleRate);
      buf.copyToChannel(sound.channels[0], 0);
      buf.copyToChannel(sound.channels[1], 1);
      const node = ctx.createBufferSource();
      node.buffer = buf;
      node.connect(audioTransport.getMasterGain());
      node.onended = () => { if (previewRef.current === node) { previewRef.current = null; setPlaying(false); } };
      node.start();
      previewRef.current = node;
      setPlaying(true);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [playing, stopPreview, buildRequest]);

  const handleGenerate = useCallback(async () => {
    const projectId = useProjectStore.getState().activeProjectId;
    if (!projectId) { setError('Open a project first.'); return; }
    setBusy(true);
    setError(null);
    stopPreview();
    try {
      const fps = useEditorStore.getState().composition.settings.frameRate;
      const made = await generateSfxAsset(buildRequest(), fps, projectId);
      if (place) {
        const at = placementForHit(playhead, made.hitFrames);
        useEditorStore.getState().placeAudioClip(made.assetId, { inPoint: at.inPoint, startOffset: at.startOffset, name: made.name.replace(/\.wav$/, '') });
      }
      close();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }, [buildRequest, place, playhead, close, stopPreview]);

  if (!open) return null;

  return (
    <div className="fixed inset-0 z-[110] flex items-center justify-center bg-black/80 backdrop-blur-sm" onClick={() => !busy && close()}>
      <div className="w-[min(94vw,480px)] max-h-[90vh] overflow-auto bg-[#0d1526] border border-hairline rounded-xl shadow-overlay p-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2 text-accent-hover"><AudioWaveform size={16} /><span className="text-sm font-semibold">Generate Sound</span></div>
          <button className="p-1 rounded hover:bg-white/10 text-slate-400 disabled:opacity-40" onClick={() => close()} disabled={busy} aria-label="Close"><X size={16} /></button>
        </div>

        <div className="flex flex-col gap-3 text-slate-200">
          <Group label="Sound">
            <div className="grid grid-cols-3 gap-1">
              {SFX_KINDS.map((k) => <Chip key={k} active={k === kind} onClick={() => pickKind(k)}>{KIND_LABEL[k]}</Chip>)}
            </div>
            <div className="text-[10px] text-slate-500 mt-1.5">{KIND_HINT[kind]}</div>
          </Group>

          <Group label="Preset">
            <div className="grid grid-cols-3 gap-1">
              {Object.keys(SFX_PRESETS[kind]).map((p) => <Chip key={p} active={p === preset} onClick={() => pickPreset(p)}>{p}</Chip>)}
            </div>
          </Group>

          <div className="grid grid-cols-2 gap-x-3 gap-y-2">
            {KNOBS[kind].map((k) => (
              <Group key={k.key} label={`${k.label}  ${fmt(resolved[k.key], k.step)}${k.unit ? ` ${k.unit}` : ''}`}>
                <input type="range" min={k.min} max={k.max} step={k.step} value={resolved[k.key]}
                  onChange={(e) => setOverrides((o) => ({ ...o, [k.key]: +e.target.value }))} className="w-full accent-[#f7b500]" />
              </Group>
            ))}
          </div>

          {kind === 'reverseTail' && (
            <Group label="Build from">
              <select value={sourceLayerId} onChange={(e) => setSourceLayerId(e.target.value)} className="w-full h-7 px-1.5 rounded bg-surface-sunken border border-hairline text-[12px] text-slate-200 focus:outline-none">
                <option value="">A synthetic hit</option>
                {sources.map((s) => <option key={s.id} value={s.id}>{s.name} (its sound at the playhead)</option>)}
              </select>
            </Group>
          )}

          <div className="flex items-center gap-2">
            <Group label="Seed">
              <div className="flex items-center gap-1">
                <input type="number" value={seed} onChange={(e) => { const v = parseInt(e.target.value, 10); if (Number.isFinite(v)) setSeed(v); }}
                  className="w-20 h-7 px-1.5 rounded bg-surface-sunken border border-hairline text-[12px] text-slate-200 focus:outline-none" />
                <button onClick={() => setSeed((s) => (Math.imul(s + 1, 2654435761) >>> 0) % 10000)} title="Another variation" className="h-7 w-7 flex items-center justify-center rounded bg-surface-3 hover:bg-surface-4 text-slate-300"><Dices size={13} /></button>
              </div>
            </Group>
            <label className="flex items-center gap-1.5 text-[11px] text-slate-300 mt-4 ml-auto cursor-pointer">
              <input type="checkbox" checked={place} onChange={(e) => setPlace(e.target.checked)} className="accent-[#f7b500]" />
              Place with its hit on frame {playhead}
            </label>
          </div>

          {error && <div className="text-[11px] text-red-400">{error}</div>}

          <div className="mt-1 flex items-center justify-end gap-2">
            <button className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[11px] bg-surface-3 hover:bg-surface-4 text-slate-200 disabled:opacity-40" onClick={handlePreview} disabled={busy}>
              {playing ? <Square size={12} /> : <Play size={12} />} {playing ? 'Stop' : 'Preview'}
            </button>
            <button className="flex items-center gap-1.5 px-4 py-1.5 rounded-md text-[11px] bg-accent-wash hover:bg-accent-wash border border-accent-dim text-accent-hover disabled:opacity-40" onClick={handleGenerate} disabled={busy}>
              {busy ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} Generate
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

function fmt(v: number, step: number): string {
  return step >= 1 ? String(Math.round(v)) : v.toFixed(step >= 0.1 ? 1 : 2);
}
function Group({ label, children }: { label: string; children: React.ReactNode }) {
  return <div><div className="text-[10px] uppercase tracking-wider text-slate-500 font-medium mb-1">{label}</div>{children}</div>;
}
function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return <button onClick={onClick} className={`px-1.5 py-1 rounded text-[10px] font-medium text-center capitalize transition-colors ${active ? 'bg-accent text-on-accent' : 'bg-surface-3 text-slate-300 hover:bg-surface-4'}`}>{children}</button>;
}
