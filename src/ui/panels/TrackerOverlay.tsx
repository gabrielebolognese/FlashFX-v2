import { useEffect, useRef, useState } from 'react';
import { useEditorStore } from '../../store/editor';
import { useTimelineStore } from '../../store/timeline';
import { useTrackerStore } from '../../store/tracker';
import { evaluateVec2 } from '../../core/interpolation';
import type { Vec2 } from '../../core/types';

// B99: the on-canvas track point(s) of the point tracker session (Inspector > Video > Track point). Each point is a
// crosshair inside its feature box (the patch the tracker follows) and search box (the largest motion per frame);
// drag it onto a detail. After tracking, the path shows every tracked frame (green) and lost frame (red), and the
// points follow the track while scrubbing. Dragging a point on any frame makes that frame the reference. Visible
// while the tracked clip is the selected layer.

const COLORS = ['#facc15', '#38bdf8'];
const OK = 'rgba(74, 222, 128, 0.9)';
const LOST = 'rgba(248, 113, 113, 0.9)';

function useElementSize(ref: React.RefObject<HTMLDivElement | null>): { width: number; height: number } {
  const [size, setSize] = useState({ width: 0, height: 0 });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const update = (): void => { const r = el.getBoundingClientRect(); setSize({ width: r.width, height: r.height }); };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return size;
}

export function TrackerOverlay({ style }: { style?: React.CSSProperties }) {
  const ref = useRef<HTMLDivElement>(null);
  const size = useElementSize(ref);
  const layerId = useTrackerStore((s) => s.layerId);
  const points = useTrackerStore((s) => s.points);
  const refFrame = useTrackerStore((s) => s.refFrame);
  const featureSize = useTrackerStore((s) => s.featureSize);
  const searchSize = useTrackerStore((s) => s.searchSize);
  const result = useTrackerStore((s) => s.result);
  const running = useTrackerStore((s) => s.running);
  const setPoint = useTrackerStore((s) => s.setPoint);
  const composition = useEditorStore((s) => s.composition);
  const activeId = useEditorStore((s) => s.selection.activeId);
  const currentFrame = useTimelineStore((s) => s.currentFrame);
  const [drag, setDrag] = useState<number | null>(null);

  const layer = layerId ? composition.layers.find((l) => l.id === layerId) : undefined;
  // Shown while the tracked clip is selected (or a track runs): selecting another layer (Apply selects the new
  // controller) hides the points without ending the session.
  if (!layerId || !layer || layer.type !== 'video' || (!running && activeId !== layerId)) return <div ref={ref} style={style} className="pointer-events-none" />;
  const sX = size.width > 0 ? size.width / composition.settings.width : 0;
  const sY = size.height > 0 ? size.height / composition.settings.height : 0;
  const scale = evaluateVec2(layer.transform.scale, currentFrame);
  const boxW = (n: number): number => Math.abs(n * scale[0]) * sX;
  const boxH = (n: number): number => Math.abs(n * scale[1]) * sY;
  const tracks = result ? [result.track, ...(result.trackB ? [result.trackB] : [])] : [];
  const at = (i: number): { p: Vec2; ok: boolean } | null => {
    const t = tracks[i];
    const s = t?.find((q) => q.frame === currentFrame);
    return s ? { p: [s.x, s.y], ok: s.ok } : null;
  };
  const toComp = (e: React.PointerEvent): Vec2 => {
    const r = ref.current?.getBoundingClientRect();
    if (!r || !sX || !sY) return [0, 0];
    return [(e.clientX - r.left) / sX, (e.clientY - r.top) / sY];
  };
  const shown = points.map((p, i) => at(i) ?? { p, ok: true });
  const onRef = currentFrame === refFrame;

  return (
    <div ref={ref} style={style} className="pointer-events-none" data-ffx-tracker-overlay>
      <svg className="absolute inset-0 overflow-visible" width={size.width} height={size.height}>
        {tracks.map((t, i) => (
          <g key={i}>
            <polyline
              points={t.filter((s) => s.ok).sort((p, q) => p.frame - q.frame).map((s) => `${s.x * sX},${s.y * sY}`).join(' ')}
              fill="none" stroke={COLORS[i]} strokeOpacity={0.5} strokeWidth={1}
            />
            {t.map((s) => (
              <circle key={s.frame} cx={s.x * sX} cy={s.y * sY} r={s.frame === currentFrame ? 2.5 : 1.5} fill={s.ok ? OK : LOST} />
            ))}
          </g>
        ))}
        {shown.length === 2 && (
          <line x1={shown[0].p[0] * sX} y1={shown[0].p[1] * sY} x2={shown[1].p[0] * sX} y2={shown[1].p[1] * sY} stroke="#e2e8f0" strokeOpacity={0.6} strokeDasharray="4 3" />
        )}
      </svg>
      {shown.map(({ p, ok }, i) => {
        const cx = p[0] * sX, cy = p[1] * sY;
        const fw = Math.max(8, boxW(featureSize)), fh = Math.max(8, boxH(featureSize));
        const sw = boxW(featureSize + 2 * searchSize), sh = boxH(featureSize + 2 * searchSize);
        const color = ok ? COLORS[i] : LOST;
        return (
          <div key={i} className="absolute" style={{ left: cx, top: cy, width: 0, height: 0 }}>
            <div className="absolute pointer-events-none" style={{ left: -sw / 2, top: -sh / 2, width: sw, height: sh, border: `1px dashed ${color}`, opacity: 0.45 }} />
            <div
              className="absolute pointer-events-auto"
              title={`Track point ${i + 1}: drag onto a corner or a contrasty detail${onRef ? '' : ` (placed on frame ${refFrame}; dragging here makes frame ${currentFrame} the reference)`}`}
              style={{ left: -fw / 2, top: -fh / 2, width: fw, height: fh, border: `1.5px solid ${color}`, cursor: running ? 'default' : drag === i ? 'grabbing' : 'move', boxShadow: '0 0 0 1px rgba(0,0,0,0.6)' }}
              onPointerDown={(e) => {
                if (running) return;
                e.stopPropagation();
                e.preventDefault();
                (e.target as HTMLElement).setPointerCapture(e.pointerId);
                setDrag(i);
                setPoint(i, toComp(e), currentFrame);
              }}
              onPointerMove={(e) => { if (drag === i) setPoint(i, toComp(e), currentFrame); }}
              onPointerUp={(e) => { if (drag === i) { (e.target as HTMLElement).releasePointerCapture(e.pointerId); setDrag(null); } }}
            />
            <div className="absolute pointer-events-none" style={{ left: -6, top: -0.5, width: 12, height: 1, background: color }} />
            <div className="absolute pointer-events-none" style={{ left: -0.5, top: -6, width: 1, height: 12, background: color }} />
            <div className="absolute pointer-events-none text-[10px] font-medium" style={{ left: fw / 2 + 3, top: -fh / 2 - 2, color, textShadow: '0 0 2px #000' }}>{i + 1}</div>
          </div>
        );
      })}
    </div>
  );
}
