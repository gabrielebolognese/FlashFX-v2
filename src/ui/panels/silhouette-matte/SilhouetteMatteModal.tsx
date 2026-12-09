import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X, PersonStanding, Loader2, Check, Square } from 'lucide-react';
import { useSilhouetteMatteStore } from '../../../store/silhouetteMatte';
import { useEditorStore } from '../../../store/editor';
import { useProjectStore } from '../../../project-system/hooks/useProjectStore';
import {
  MATTE_MODELS, MATTE_MODEL_IDS, DEFAULT_MATTE_MODEL, DEFAULT_MATTE_REFINE, MATTE_MAX_BAKE_FRAMES,
  type MatteApplyMode, type MatteModelId, type MatteRefine,
} from '../../../core/matte/silhouetteMatte';
import { clipSourceRange, runSilhouetteMatte, type SilhouetteMatteJobResult } from '../../../engine/matte/silhouetteMatteJob';
import type { MatteBakeProgress } from '../../../engine/matte/matteBake';

// B97 Create Silhouette Matte: an ML model finds the person in every source frame the clip shows;
// the masks are smoothed in time, edge-refined against the footage and baked into a luma matte video asset,
// placed over the clip as its track matte (or as a plain matte layer). The agent does the same with
// agent.createSilhouetteMatte.

interface Knob { key: keyof MatteRefine; label: string; min: number; max: number; step: number; unit?: string; hint: string }
const KNOBS: Knob[] = [
  { key: 'smoothing', label: 'Temporal smoothing', min: 0, max: 4, step: 1, unit: 'fr', hint: 'Averages the matte over neighbouring frames to stop edge flicker.' },
  { key: 'motionGuard', label: 'Motion guard', min: 0, max: 1, step: 0.05, hint: 'Skips the smoothing where the footage moves, so moving edges do not ghost.' },
  { key: 'edgeRefine', label: 'Edge refine', min: 0, max: 1, step: 0.05, hint: 'Snaps the matte edge onto the real edges of the footage.' },
  { key: 'choke', label: 'Choke', min: -20, max: 20, step: 1, unit: 'px', hint: 'Positive shrinks the silhouette, negative grows it.' },
  { key: 'feather', label: 'Feather', min: 0, max: 20, step: 1, unit: 'px', hint: 'Softens the edge.' },
  { key: 'black', label: 'Black level', min: 0, max: 0.95, step: 0.01, hint: 'Matte values below this become fully transparent.' },
  { key: 'white', label: 'White level', min: 0.05, max: 1, step: 0.01, hint: 'Matte values above this become fully solid.' },
];

const APPLY: { value: MatteApplyMode; label: string; hint: string }[] = [
  { value: 'trackMatte', label: 'Track matte', hint: 'The matte goes above the clip as its luma track matte.' },
  { value: 'layer', label: 'Matte layer', hint: 'Only the aligned matte layer (white silhouette on black): glows, echoes, portals.' },
  { value: 'none', label: 'Asset only', hint: 'Only the matte video in the media pool.' },
];

export function SilhouetteMatteModal() {
  const open = useSilhouetteMatteStore((s) => s.open);
  const layerId = useSilhouetteMatteStore((s) => s.layerId);
  const close = useSilhouetteMatteStore((s) => s.close);
  const layer = useEditorStore((s) => (layerId ? s.composition.layers.find((l) => l.id === layerId) : undefined));
  const fps = useEditorStore((s) => s.composition.settings.frameRate);

  const [model, setModel] = useState<MatteModelId>(DEFAULT_MATTE_MODEL);
  const [refine, setRefine] = useState<MatteRefine>(DEFAULT_MATTE_REFINE);
  const [apply, setApply] = useState<MatteApplyMode>('trackMatte');
  const [invert, setInvert] = useState(false);
  const [range, setRange] = useState<{ start: number; end: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<MatteBakeProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<SilhouetteMatteJobResult | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setDone(null);
    setProgress(null);
    if (layer && layer.type === 'video') setRange({ start: layer.inPoint, end: Math.max(layer.inPoint, layer.outPoint - 1) });
    // Reset the range only when the modal opens for a clip, not on every clip edit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, layerId]);

  const span = useMemo(() => {
    if (!layer || layer.type !== 'video' || !range) return null;
    return clipSourceRange(layer, fps, range.start, range.end);
  }, [layer, fps, range]);
  const frames = span ? span.endFrame - span.startFrame + 1 : 0;

  const handleCreate = useCallback(async () => {
    const projectId = useProjectStore.getState().activeProjectId;
    if (!projectId) { setError('Open a project first.'); return; }
    if (!layerId || !range) return;
    const ac = new AbortController();
    abortRef.current = ac;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const result = await runSilhouetteMatte({
        layerId, projectId, model, refine, compStart: range.start, compEnd: range.end, apply, invert,
        signal: ac.signal, onProgress: setProgress,
      });
      setDone(result);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
  }, [layerId, range, model, refine, apply, invert]);

  if (!open) return null;
  const info = MATTE_MODELS[model];
  const notVideo = !layer || layer.type !== 'video';

  return (
    <div className="fixed inset-0 z-[110] flex items-center justify-center bg-black/80 backdrop-blur-sm" onClick={() => !busy && close()}>
      <div className="w-[min(94vw,500px)] max-h-[90vh] overflow-auto bg-[#0d1526] border border-hairline rounded-xl shadow-overlay p-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2 text-accent-hover"><PersonStanding size={16} /><span className="text-sm font-semibold">Create Silhouette Matte</span></div>
          <button className="p-1 rounded hover:bg-white/10 text-slate-400 disabled:opacity-40" onClick={() => close()} disabled={busy} aria-label="Close"><X size={16} /></button>
        </div>

        {notVideo ? (
          <div className="text-[12px] text-slate-400">Select a video layer to matte.</div>
        ) : (
          <div className="flex flex-col gap-3 text-slate-200">
            <div className="text-[11px] text-slate-400">
              <span className="text-slate-200">{layer.name}</span>: {frames} source frame{frames === 1 ? '' : 's'} to segment
              {frames > MATTE_MAX_BAKE_FRAMES && <span className="text-red-400"> (at most {MATTE_MAX_BAKE_FRAMES}: shorten the range)</span>}
            </div>

            <Group label="Model">
              <div className="grid grid-cols-2 gap-1">
                {MATTE_MODEL_IDS.map((id) => <Chip key={id} active={id === model} disabled={busy} onClick={() => setModel(id)}>{MATTE_MODELS[id].label}</Chip>)}
              </div>
              <div className="text-[10px] text-slate-500 mt-1.5">{info.description} {info.license}. First use downloads about {info.approxMB.fp16} to {info.approxMB.fp32} MB (cached afterwards).</div>
            </Group>

            {range && (
              <Group label="Comp frames">
                <div className="flex items-center gap-2 text-[11px] text-slate-400">
                  <NumberBox value={range.start} disabled={busy} onChange={(v) => setRange((r) => (r ? { ...r, start: v } : r))} />
                  to
                  <NumberBox value={range.end} disabled={busy} onChange={(v) => setRange((r) => (r ? { ...r, end: v } : r))} />
                  <button className="ml-auto text-[10px] text-slate-400 hover:text-slate-200 disabled:opacity-40" disabled={busy}
                    onClick={() => setRange({ start: layer.inPoint, end: Math.max(layer.inPoint, layer.outPoint - 1) })}>Whole clip</button>
                </div>
              </Group>
            )}

            <div className="grid grid-cols-2 gap-x-3 gap-y-2">
              {KNOBS.map((k) => (
                <Group key={k.key} label={`${k.label}  ${fmt(refine[k.key], k.step)}${k.unit ? ` ${k.unit}` : ''}`}>
                  <input type="range" min={k.min} max={k.max} step={k.step} value={refine[k.key]} disabled={busy} title={k.hint}
                    onChange={(e) => setRefine((r) => ({ ...r, [k.key]: +e.target.value }))} className="w-full accent-[#f7b500]" />
                </Group>
              ))}
            </div>

            <Group label="Result">
              <div className="grid grid-cols-3 gap-1">
                {APPLY.map((a) => <Chip key={a.value} active={a.value === apply} disabled={busy} onClick={() => setApply(a.value)}>{a.label}</Chip>)}
              </div>
              <div className="text-[10px] text-slate-500 mt-1.5">{APPLY.find((a) => a.value === apply)?.hint}</div>
              {apply === 'trackMatte' && (
                <label className="flex items-center gap-1.5 text-[11px] text-slate-300 mt-1.5 cursor-pointer">
                  <input type="checkbox" checked={invert} disabled={busy} onChange={(e) => setInvert(e.target.checked)} className="accent-[#f7b500]" />
                  Invert (show everything but the subject)
                </label>
              )}
            </Group>

            {busy && progress && (
              <div>
                <div className="h-1.5 rounded bg-surface-3 overflow-hidden"><div className="h-full bg-accent transition-[width]" style={{ width: `${progress.percent}%` }} /></div>
                <div className="text-[10px] text-slate-400 mt-1">{progress.message}</div>
              </div>
            )}
            {error && <div className="text-[11px] text-red-400">{error}</div>}
            {done && (
              <div className="text-[11px] text-emerald-300">
                Matte baked: {done.bakedFrames} frames at {done.width}x{done.height} on {done.backend === 'webgpu' ? 'the GPU' : 'the CPU'}.
                {done.emptyFrameCount > 0 && <span className="text-amber-300"> No subject found in {done.emptyFrameCount} frame{done.emptyFrameCount === 1 ? '' : 's'} (from source frame {done.emptyFrames[0]}).</span>}
              </div>
            )}

            <div className="mt-1 flex items-center justify-end gap-2">
              {busy ? (
                <button className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-[11px] bg-surface-3 hover:bg-surface-4 text-slate-200" onClick={() => abortRef.current?.abort()}>
                  <Square size={12} /> Cancel
                </button>
              ) : done ? (
                <button className="flex items-center gap-1.5 px-4 py-1.5 rounded-md text-[11px] bg-surface-3 hover:bg-surface-4 text-slate-200" onClick={() => close()}>Close</button>
              ) : null}
              <button className="flex items-center gap-1.5 px-4 py-1.5 rounded-md text-[11px] bg-accent-wash hover:bg-accent-wash border border-accent-dim text-accent-hover disabled:opacity-40"
                onClick={handleCreate} disabled={busy || frames < 1 || frames > MATTE_MAX_BAKE_FRAMES}>
                {busy ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} {done ? 'Bake again' : 'Create'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function fmt(v: number, step: number): string {
  return step >= 1 ? String(Math.round(v)) : v.toFixed(2);
}
function Group({ label, children }: { label: string; children: React.ReactNode }) {
  return <div><div className="text-[10px] uppercase tracking-wider text-slate-500 font-medium mb-1">{label}</div>{children}</div>;
}
function Chip({ active, disabled, onClick, children }: { active: boolean; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return <button onClick={onClick} disabled={disabled} className={`px-1.5 py-1 rounded text-[10px] font-medium text-center transition-colors disabled:opacity-50 ${active ? 'bg-accent text-on-accent' : 'bg-surface-3 text-slate-300 hover:bg-surface-4'}`}>{children}</button>;
}
function NumberBox({ value, disabled, onChange }: { value: number; disabled?: boolean; onChange: (v: number) => void }) {
  return (
    <input type="number" value={value} disabled={disabled}
      onChange={(e) => { const v = parseInt(e.target.value, 10); if (Number.isFinite(v)) onChange(v); }}
      className="w-20 h-7 px-1.5 rounded bg-surface-sunken border border-hairline text-[12px] text-slate-200 focus:outline-none" />
  );
}
