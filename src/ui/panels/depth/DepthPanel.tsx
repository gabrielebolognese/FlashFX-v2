import { useRef, useState } from 'react';
import { Mountain, Box, Loader2, X } from 'lucide-react';
import type { ImageLayer, VideoLayer } from '../../../core/types';
import { playbackController, useTimelineStore } from '../../../store/timeline';
import { useProjectStore } from '../../../project-system/hooks/useProjectStore';
import { runDepthEstimate, runDepthPlane, type DepthJobProgress } from '../../../engine/depth/depthJob';
import { DEPTH_MODELS, DEFAULT_DEPTH_MODEL } from '../../../core/depth/depthModels';

// B100: Inspector > Image / Video > Depth. "Estimate depth map" bakes a grey depth-map image asset (white = near)
// from the picture (a video: the source frame at the playhead); "Create 3D depth plane" also turns the picture
// into a depth plane in a new 3D scene layer, textured by the image or by the clip's frames, placed where the
// clip sits so the start view is unchanged: key the scene camera for parallax. Progress, Cancel, clear errors.

const btn = 'flex-1 flex items-center justify-center gap-1 py-1.5 rounded bg-surface-3 hover:bg-surface-4 text-caption text-slate-300 hover:text-accent-hover transition-colors disabled:opacity-40 disabled:pointer-events-none';

export function DepthPanel({ layer }: { layer: ImageLayer | VideoLayer }) {
  const activeProjectId = useProjectStore((s) => s.activeProjectId);
  const currentFrame = useTimelineStore((s) => s.currentFrame);
  const [busy, setBusy] = useState<null | 'map' | 'plane'>(null);
  const [progress, setProgress] = useState<DepthJobProgress | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [hideSource, setHideSource] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const isVideo = layer.type === 'video';
  const frame = isVideo ? Math.max(layer.inPoint, Math.min(layer.outPoint - 1, Math.round(currentFrame))) : undefined;

  const run = async (what: 'map' | 'plane'): Promise<void> => {
    if (busy || !activeProjectId) return;
    const ac = new AbortController();
    abort.current = ac;
    setBusy(what); setError(null); setDone(null); setProgress(null);
    try {
      const common = { layerId: layer.id, frame, projectId: activeProjectId, signal: ac.signal, onProgress: setProgress };
      if (what === 'map') {
        const r = await runDepthEstimate(common);
        setDone(`Depth map "${r.name}" (${r.width} x ${r.height}) is in the media pool (${r.seconds} s, ${r.backend}).`);
      } else {
        const r = await runDepthPlane({ ...common, hideSource });
        setDone(`Depth plane added to a new 3D scene layer (${r.cols} x ${r.rows} grid, ${r.seconds} s). Key its camera (Inspector > 3D Scene) for parallax.`);
        if (playbackController.getRenderer()) playbackController.renderCurrentFrame();
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
      abort.current = null;
    }
  };

  return (
    <div className="mt-2 pt-2 border-t border-[#13182370]" data-depth-panel>
      <div className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold mb-1">Depth</div>
      <div className="flex gap-1">
        <button className={btn} disabled={!!busy || !activeProjectId} onClick={() => void run('map')} title={`Estimate a depth map of ${isVideo ? 'the frame at the playhead' : 'the image'} (${DEPTH_MODELS[DEFAULT_DEPTH_MODEL].label}, downloads on first use)`}>
          {busy === 'map' ? <Loader2 size={11} className="animate-spin" /> : <Mountain size={11} className="text-accent-hover" />}
          Estimate depth map
        </button>
        <button className={btn} disabled={!!busy || !activeProjectId} onClick={() => void run('plane')} title="Turn the picture into a 3D depth plane in a new scene layer (camera moves give parallax)">
          {busy === 'plane' ? <Loader2 size={11} className="animate-spin" /> : <Box size={11} className="text-accent-hover" />}
          Create 3D depth plane
        </button>
      </div>
      <label className="mt-1 flex items-center gap-1.5 text-[10px] text-slate-400">
        <input type="checkbox" checked={hideSource} onChange={(e) => setHideSource(e.target.checked)} disabled={!!busy} />
        Hide this layer after creating the plane (opacity 0, its sound keeps playing)
      </label>
      {isVideo && <p className="mt-1 text-[9.5px] text-slate-500 leading-tight">Uses the frame at the playhead (comp frame {frame}); the plane then plays the clip on that frame's depth.</p>}
      {busy && (
        <div className="mt-1 flex items-center gap-1.5 text-[10px] text-slate-400">
          <span className="flex-1 truncate">{progress?.message ?? 'Starting'}{progress ? ` (${Math.round(progress.percent)}%)` : ''}</span>
          <button onClick={() => abort.current?.abort()} className="p-0.5 text-slate-500 hover:text-rose-400" title="Cancel"><X size={11} /></button>
        </div>
      )}
      {error && <p className="mt-1 text-[9.5px] text-rose-400 leading-tight">{error}</p>}
      {done && <p className="mt-1 text-[9.5px] text-emerald-400/80 leading-tight">{done}</p>}
    </div>
  );
}
