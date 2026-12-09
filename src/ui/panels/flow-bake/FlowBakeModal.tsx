import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { X, Waves, Loader2, Check, Square, Trash2 } from 'lucide-react';
import { useFlowBakeStore } from '../../../store/flowBake';
import { useEditorStore } from '../../../store/editor';
import { useProjectStore } from '../../../project-system/hooks/useProjectStore';
import { FLOW_MAX_BAKE_ASSET_FRAMES, FLOW_MAX_BAKE_SOURCE_FRAMES, FLOW_QUALITY_SIZE, type FlowQuality } from '../../../core/flow/flowBake';
import { clipFlowRange, runFlowBake, type FlowBakeJobResult } from '../../../engine/flow/flowBakeJob';
import type { FlowBakeProgress } from '../../../engine/flow/bakeFlowFrames';

// B98 Bake Flow Slow Motion: optical flow between every pair of source frames the clip shows, real in-between
// frames synthesized from both neighbours (occlusion-aware), baked into a slow-motion video asset the clip uses
// inside that range. The agent does the same with agent.bakeFlowFrames.

const FACTORS = [2, 3, 4, 5, 6, 8, 12, 16];
const QUALITIES: { value: FlowQuality; label: string; hint: string }[] = [
  { value: 'draft', label: 'Draft', hint: `Flow on a ${FLOW_QUALITY_SIZE.draft} px grid: fastest, softer motion edges.` },
  { value: 'standard', label: 'Standard', hint: `Flow on a ${FLOW_QUALITY_SIZE.standard} px grid: the balanced default.` },
  { value: 'high', label: 'High', hint: `Flow on a ${FLOW_QUALITY_SIZE.high} px grid: finest detail, about 3x slower.` },
];

export function FlowBakeModal() {
  const open = useFlowBakeStore((s) => s.open);
  const layerId = useFlowBakeStore((s) => s.layerId);
  const close = useFlowBakeStore((s) => s.close);
  const layer = useEditorStore((s) => (layerId ? s.composition.layers.find((l) => l.id === layerId) : undefined));
  const fps = useEditorStore((s) => s.composition.settings.frameRate);
  const setVideoFlowBake = useEditorStore((s) => s.setVideoFlowBake);

  const [range, setRange] = useState<{ start: number; end: number } | null>(null);
  const [factor, setFactor] = useState<number | 'auto'>('auto');
  const [quality, setQuality] = useState<FlowQuality>('standard');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<FlowBakeProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<FlowBakeJobResult | null>(null);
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
    return clipFlowRange(layer, fps, range.start, range.end);
  }, [layer, fps, range]);
  const sourceFrames = span ? span.endFrame - span.startFrame + 1 : 0;
  const effFactor = factor === 'auto' ? span?.autoFactor ?? 4 : factor;
  const total = span ? (span.endFrame - span.startFrame) * effFactor + 1 : 0;
  const tooLong = sourceFrames > FLOW_MAX_BAKE_SOURCE_FRAMES || total > FLOW_MAX_BAKE_ASSET_FRAMES;

  const handleBake = useCallback(async () => {
    const projectId = useProjectStore.getState().activeProjectId;
    if (!projectId) { setError('Open a project first.'); return; }
    if (!layerId || !range) return;
    const ac = new AbortController();
    abortRef.current = ac;
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const result = await runFlowBake({
        layerId, projectId, compStart: range.start, compEnd: range.end, factor, quality,
        signal: ac.signal, onProgress: setProgress,
      });
      setDone(result);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      abortRef.current = null;
    }
  }, [layerId, range, factor, quality]);

  if (!open) return null;
  const notVideo = !layer || layer.type !== 'video';
  const current = !notVideo ? layer.video.flowBake : undefined;
  const slowX = span && span.slowestStep > 0 && span.slowestStep < 1 ? 1 / span.slowestStep : 1;

  return (
    <div className="fixed inset-0 z-[110] flex items-center justify-center bg-black/80 backdrop-blur-sm" onClick={() => !busy && close()}>
      <div className="w-[min(94vw,480px)] max-h-[90vh] overflow-auto bg-[#0d1526] border border-hairline rounded-xl shadow-overlay p-4" onClick={(e) => e.stopPropagation()}>
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2 text-accent-hover"><Waves size={16} /><span className="text-sm font-semibold">Bake Flow Slow Motion</span></div>
          <button className="p-1 rounded hover:bg-white/10 text-slate-400 disabled:opacity-40" onClick={() => close()} disabled={busy} aria-label="Close"><X size={16} /></button>
        </div>

        {notVideo ? (
          <div className="text-[12px] text-slate-400">Select a video layer to slow down.</div>
        ) : (
          <div className="flex flex-col gap-3 text-slate-200">
            <div className="text-[11px] text-slate-400 leading-relaxed">
              Optical flow between every pair of source frames the clip shows; the in-between frames are built from both
              neighbours and baked into a slow-motion clip that <span className="text-slate-200">{layer.name}</span> uses inside that range.
              Slow the clip with Speed or Time Remap; with Frame Mix on any slow-down stays smooth.
            </div>

            {current && (
              <div className="flex items-center gap-2 rounded bg-surface-2 px-2 py-1.5 text-[11px] text-slate-300">
                <span className="flex-1">In use: source frames {current.startFrame} to {current.endFrame}, x{current.factor}</span>
                <button className="flex items-center gap-1 text-slate-400 hover:text-red-300 disabled:opacity-40" disabled={busy}
                  onClick={() => setVideoFlowBake(layer.id, null)} title="Show the source frames again (the asset stays in the media pool)">
                  <Trash2 size={11} /> Remove
                </button>
              </div>
            )}

            {range && (
              <Group label="Comp frames">
                <div className="flex items-center gap-2 text-[11px] text-slate-400">
                  <NumberBox value={range.start} disabled={busy} onChange={(v) => setRange((r) => (r ? { ...r, start: v } : r))} />
                  to
                  <NumberBox value={range.end} disabled={busy} onChange={(v) => setRange((r) => (r ? { ...r, end: v } : r))} />
                  <button className="ml-auto text-[10px] text-slate-400 hover:text-slate-200 disabled:opacity-40" disabled={busy}
                    onClick={() => setRange({ start: layer.inPoint, end: Math.max(layer.inPoint, layer.outPoint - 1) })}>Whole clip</button>
                </div>
                {span && (
                  <div className="text-[10px] text-slate-500 mt-1">
                    Source frames {span.startFrame} to {span.endFrame} ({sourceFrames}); slowest stretch {slowX > 1.01 ? `${slowX.toFixed(1)}x slower than real time` : 'real time or faster'}.
                  </div>
                )}
              </Group>
            )}

            <Group label={`Frames per source frame${factor === 'auto' ? `  (auto: ${effFactor})` : ''}`}>
              <div className="grid grid-cols-9 gap-1">
                <Chip active={factor === 'auto'} disabled={busy} onClick={() => setFactor('auto')}>Auto</Chip>
                {FACTORS.map((f) => <Chip key={f} active={factor === f} disabled={busy} onClick={() => setFactor(f)}>{f}</Chip>)}
              </div>
              <div className="text-[10px] text-slate-500 mt-1.5">Auto gives the slowest stretch a new frame on every comp frame.</div>
            </Group>

            <Group label="Flow quality">
              <div className="grid grid-cols-3 gap-1">
                {QUALITIES.map((q) => <Chip key={q.value} active={q.value === quality} disabled={busy} onClick={() => setQuality(q.value)}>{q.label}</Chip>)}
              </div>
              <div className="text-[10px] text-slate-500 mt-1.5">{QUALITIES.find((q) => q.value === quality)?.hint}</div>
            </Group>

            <div className="text-[11px] text-slate-400">
              {total} frames to bake
              {tooLong && <span className="text-red-400"> (at most {FLOW_MAX_BAKE_SOURCE_FRAMES} source frames and {FLOW_MAX_BAKE_ASSET_FRAMES} frames: shorten the range or lower the factor)</span>}
            </div>

            {busy && progress && (
              <div>
                <div className="h-1.5 rounded bg-surface-3 overflow-hidden"><div className="h-full bg-accent transition-[width]" style={{ width: `${progress.percent}%` }} /></div>
                <div className="text-[10px] text-slate-400 mt-1">{progress.message}</div>
              </div>
            )}
            {error && <div className="text-[11px] text-red-400">{error}</div>}
            {done && (
              <div className="text-[11px] text-emerald-300">
                Baked {done.totalFrames} frames (x{done.factor}) at {done.width}x{done.height} in {Math.round(done.seconds)} s. Motion up to {Math.round(done.maxMotionPx)} px between source frames
                {done.occluded > 0.01 ? `, ${(done.occluded * 100).toFixed(1)}% of the picture uncovered or covered per pair` : ''}.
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
                onClick={handleBake} disabled={busy || sourceFrames < 2 || tooLong}>
                {busy ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />} {done ? 'Bake again' : 'Bake'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function Group({ label, children }: { label: string; children: React.ReactNode }) {
  return <div><div className="text-[10px] uppercase tracking-wider text-slate-500 font-medium mb-1">{label}</div>{children}</div>;
}
function Chip({ active, disabled, onClick, children }: { active: boolean; disabled?: boolean; onClick: () => void; children: React.ReactNode }) {
  return <button onClick={onClick} disabled={disabled} className={`px-1 py-1 rounded text-[10px] font-medium text-center transition-colors disabled:opacity-50 ${active ? 'bg-accent text-on-accent' : 'bg-surface-3 text-slate-300 hover:bg-surface-4'}`}>{children}</button>;
}
function NumberBox({ value, disabled, onChange }: { value: number; disabled?: boolean; onChange: (v: number) => void }) {
  return (
    <input type="number" value={value} disabled={disabled}
      onChange={(e) => { const v = parseInt(e.target.value, 10); if (Number.isFinite(v)) onChange(v); }}
      className="w-20 h-7 px-1.5 rounded bg-surface-sunken border border-hairline text-[12px] text-slate-200 focus:outline-none" />
  );
}
