import { useState } from 'react';
import { Crosshair, Loader2, X, ChevronsRight, ChevronsLeft } from 'lucide-react';
import { useEditorStore } from '../../../store/editor';
import { useTrackerStore } from '../../../store/tracker';
import type { Layer, VideoLayer } from '../../../core/types';
import { applyTrackResult, mergeTrackResults, runTrackPoint, type TrackPointResult } from '../../../engine/tracking/trackPointJob';
import { openTracker } from './openTracker';

// B99: Inspector > Video > Track point. Opens a tracker session: the point(s) appear on the canvas (TrackerOverlay)
// to drag onto a detail, Track forward / backward follows them through the clip's source frames, and Apply bakes
// the track onto a new controller (an invisible group layer to parent things to) or onto an existing layer
// (position, plus rotation / scale with two points), one undo step.

const btn = 'flex-1 flex items-center justify-center gap-1 py-1.5 rounded bg-surface-3 hover:bg-surface-4 text-caption text-slate-300 hover:text-accent-hover transition-colors disabled:opacity-40 disabled:pointer-events-none';

function canFollow(l: Layer, clipId: string, layers: readonly Layer[]): boolean {
  if (l.id === clipId || l.type === 'audio' || l.type === 'camera' || l.type === 'adjustment') return false;
  let pid = l.parentId;
  const seen = new Set<string>();
  while (pid && !seen.has(pid)) { if (pid === clipId) return false; seen.add(pid); pid = layers.find((q) => q.id === pid)?.parentId ?? null; }
  return true;
}

export function TrackerPanel({ layer }: { layer: VideoLayer }) {
  const session = useTrackerStore();
  const layers = useEditorStore((s) => s.composition.layers);
  const [target, setTarget] = useState<string>('null');
  const [rotation, setRotation] = useState(false);
  const [scale, setScale] = useState(false);
  const [keepOffset, setKeepOffset] = useState(true);
  const [applied, setApplied] = useState<string | null>(null);
  const active = session.layerId === layer.id;

  if (!active) {
    return (
      <button onClick={() => openTracker(layer)} className={`w-full mt-1 ${btn}`} title="Follow a detail of the footage and bake it to keyframes (match-move)">
        <Crosshair size={11} className="text-accent-hover" />
        Track point
      </button>
    );
  }

  const two = session.points.length === 2;
  const result = session.result;
  const run = async (forward: boolean): Promise<void> => {
    const st = useTrackerStore.getState();
    if (st.running || !st.points.length) return;
    const prev = st.result;
    const ac = new AbortController();
    st.begin(ac);
    setApplied(null);
    try {
      const r = await runTrackPoint({
        layerId: layer.id, points: st.points, startFrame: st.refFrame,
        endFrame: forward ? layer.outPoint - 1 : layer.inPoint,
        featureSize: st.featureSize, searchSize: st.searchSize, target: 'none', signal: ac.signal,
        onProgress: (p) => useTrackerStore.getState().setProgress(p.percent, p.message),
      });
      const merged = prev && prev.direction !== r.direction ? mergeTrackResults(r, prev) : null;
      useTrackerStore.getState().finish(merged ?? r);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      useTrackerStore.getState().finish(prev, msg === 'Tracking cancelled' ? null : msg);
    }
  };
  const apply = (res: TrackPointResult): void => {
    try {
      const out = applyTrackResult(res, target === 'null'
        ? { target: 'null', rotation: two && rotation, scale: two && scale }
        : { target: 'layer', targetLayerId: target, rotation: two && rotation, scale: two && scale, offset: keepOffset ? 'keep' : 'none' });
      const name = layers.find((l) => l.id === out.layerId)?.name ?? 'the layer';
      setApplied(`Keyed ${out.keys} frames (${out.channels.join(', ')}) on ${out.target === 'null' ? 'new controller ' : ''}"${name}"`);
      useTrackerStore.setState({ error: null });
    } catch (e) {
      useTrackerStore.setState({ error: e instanceof Error ? e.message : String(e) });
    }
  };
  const lostText = result && result.lostRanges.length
    ? result.lostRanges.slice(0, 4).map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`)).join(', ') + (result.lostRanges.length > 4 ? ', ...' : '')
    : '';

  return (
    <div className="mt-1 rounded border border-[#23293a] p-1.5 space-y-1.5" data-ffx-tracker-panel>
      <div className="flex items-center gap-1">
        <Crosshair size={11} className="text-accent-hover" />
        <span className="flex-1 text-caption text-slate-300">Point tracker</span>
        <button onClick={() => session.close()} title="Close the tracker" className="p-0.5 rounded text-slate-500 hover:text-slate-200"><X size={11} /></button>
      </div>
      <p className="text-caption text-slate-500 leading-snug">Drag the point{two ? 's' : ''} on the canvas onto a corner or a contrasty detail (reference: frame {session.refFrame}).</p>
      <div className="flex items-center gap-1">
        <label className="text-caption text-slate-500 w-14 flex-shrink-0">Points</label>
        <div className="flex flex-1 rounded overflow-hidden border border-[#23293a]">
          {[[false, '1 (position)'], [true, '2 (+ rotation / scale)']].map(([v, name]) => (
            <button key={String(v)} disabled={session.running} onClick={() => session.setTwoPoints(v as boolean)}
              className={`flex-1 text-caption py-1 transition-colors ${two === v ? 'bg-accent-wash text-accent-hover' : 'bg-surface-2 text-slate-400 hover:text-slate-200 hover:bg-surface-3'}`}>
              {name as string}
            </button>
          ))}
        </div>
      </div>
      {([['Feature', 'featureSize', 'Width of the patch the tracker follows (source px)'], ['Search', 'searchSize', 'Largest motion of the point between two frames (source px)']] as const).map(([label, key, title]) => (
        <div key={key} className="flex items-center gap-1" title={title}>
          <label className="text-caption text-slate-500 w-14 flex-shrink-0">{label}</label>
          <input type="range" min={key === 'featureSize' ? 7 : 4} max={key === 'featureSize' ? 97 : 200} step={1} value={session[key]} disabled={session.running}
            onChange={(e) => (key === 'featureSize' ? session.setSizes(Number(e.target.value)) : session.setSizes(undefined, Number(e.target.value)))}
            className="flex-1 accent-[#d9a521]" />
          <span className="text-caption text-slate-400 w-10 text-right">{session[key]} px</span>
        </div>
      ))}
      {session.running ? (
        <div className="flex items-center gap-1.5">
          <Loader2 size={11} className="animate-spin text-accent-hover" />
          <div className="flex-1 h-1 rounded bg-surface-3 overflow-hidden"><div className="h-full bg-accent-hover" style={{ width: `${session.progress}%` }} /></div>
          <button onClick={() => session.abort?.abort()} className="text-caption text-slate-400 hover:text-red-300">Cancel</button>
        </div>
      ) : (
        <div className="flex gap-1">
          <button className={btn} onClick={() => void run(false)} disabled={session.refFrame <= layer.inPoint} title="Track from the reference frame back to the clip's first frame">
            <ChevronsLeft size={11} /> Track backward
          </button>
          <button className={btn} onClick={() => void run(true)} disabled={session.refFrame >= layer.outPoint - 1} title="Track from the reference frame to the clip's last frame">
            Track forward <ChevronsRight size={11} />
          </button>
        </div>
      )}
      {session.running && <p className="text-caption text-slate-500">{session.message}</p>}
      {session.error && <p className="text-caption text-red-300 leading-snug">{session.error}</p>}
      {result && !session.running && (
        <>
          <p className="text-caption text-slate-400 leading-snug">
            Tracked {result.tracked} / {result.frames} frames ({result.firstFrame}-{result.lastFrame}), confidence {result.minConfidence.toFixed(2)}-1.
            {lostText && <span className="text-red-300"> Lost: {lostText} (not keyed).</span>}
          </p>
          {result.warnings.map((w) => <p key={w} className="text-caption text-amber-300/90 leading-snug">{w}</p>)}
          <div className="flex items-center gap-1">
            <label className="text-caption text-slate-500 w-14 flex-shrink-0">Apply to</label>
            <select value={target} onChange={(e) => setTarget(e.target.value)} className="flex-1 min-w-0 bg-surface-2 border border-[#23293a] rounded text-caption text-slate-300 py-0.5 px-1">
              <option value="null">New controller (null)</option>
              {layers.filter((l) => canFollow(l, layer.id, layers)).map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          </div>
          {target !== 'null' && (
            <label className="flex items-center gap-1.5 text-caption text-slate-400">
              <input type="checkbox" checked={keepOffset} onChange={(e) => setKeepOffset(e.target.checked)} />
              Keep the layer where it is (else its anchor snaps onto the point)
            </label>
          )}
          {two && (
            <div className="flex gap-3">
              <label className="flex items-center gap-1.5 text-caption text-slate-400"><input type="checkbox" checked={rotation} onChange={(e) => setRotation(e.target.checked)} />Rotation</label>
              <label className="flex items-center gap-1.5 text-caption text-slate-400"><input type="checkbox" checked={scale} onChange={(e) => setScale(e.target.checked)} />Scale</label>
            </div>
          )}
          <button className={`w-full ${btn}`} onClick={() => apply(result)} disabled={result.tracked === 0}>Apply track</button>
          {applied && <p className="text-caption text-emerald-300/90 leading-snug">{applied}</p>}
        </>
      )}
    </div>
  );
}
