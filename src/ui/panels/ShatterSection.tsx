import { Dices, Crosshair, Trash2, Zap } from 'lucide-react';
import { useEditorStore } from '../../store/editor';
import { useTimelineStore } from '../../store/timeline';
import { DragInput } from '../components/DragInput';
import { SHATTER_DEFAULTS, SHATTER_CARD_ORDERS } from '../../core/destruction/shatter';
import type { LayerShatter, ShatterCardOrder } from '../../core/types';

// B101 - Shatter / card dance: the layer breaks into Voronoi shards blown out from an impact point, or into a
// grid of tiles that fly apart / fly in (core/destruction/shatter.ts). Lives in the Animate tab of image,
// video, precomp and text layers. Every numeric field is a DragInput (one undo step per drag).

const ORDER_LABEL: Record<ShatterCardOrder, string> = {
  leftToRight: 'Left to right',
  topToBottom: 'Top to bottom',
  diagonal: 'Diagonal',
  radial: 'From the centre',
  random: 'Random',
};

const SHATTERABLE = new Set(['image', 'video', 'precomp', 'text']);

export function ShatterSection({ layerId }: { layerId: string }) {
  const layer = useEditorStore((s) => s.composition.layers.find((l) => l.id === layerId));
  const setLayerShatter = useEditorStore((s) => s.setLayerShatter);
  const currentFrame = useTimelineStore((s) => s.currentFrame);
  if (!layer || !SHATTERABLE.has(layer.type)) return null;
  const sh = (layer as { shatter?: LayerShatter }).shatter;
  const blocked = layer.is3D ? '3D layers draw unshattered: turn the 3D switch off or nest the layer in a precomp.'
    : (layer as { cornerPin?: unknown }).cornerPin ? 'A corner-pinned layer draws unshattered: nest it in a precomp.' : null;

  const patch = (p: Partial<LayerShatter>) => setLayerShatter(layerId, { ...(sh ?? SHATTER_DEFAULTS), ...p });
  const field = (label: string, key: keyof LayerShatter, min: number, max: number, step: number, precision = 0, suffix?: string) => (
    <DragInput
      label={label}
      value={(sh?.[key] as number) ?? 0}
      onChange={(v) => patch({ [key]: v } as Partial<LayerShatter>)}
      min={min}
      max={max}
      step={step}
      precision={precision}
      suffix={suffix}
      commitLabel="Shatter"
    />
  );

  return (
    <div className="border-b border-[#13182370] px-3 py-3">
      <div className="flex items-center justify-between pb-1.5">
        <span className="text-[10px] uppercase tracking-wider text-slate-500 font-semibold">Shatter</span>
        {sh && (
          <button onClick={() => setLayerShatter(layerId, null)} title="Remove shatter" className="text-slate-500 hover:text-red-400 transition-colors">
            <Trash2 size={11} />
          </button>
        )}
      </div>
      <p className="text-[9.5px] text-slate-500 leading-tight mb-2">
        Break the layer into shards that fly away from an impact point, or into tiles that fly apart or in. Each piece keeps the pixels it covered (video keeps playing inside them).
      </p>
      {!sh ? (
        <button
          onClick={() => setLayerShatter(layerId, { ...SHATTER_DEFAULTS, startFrame: currentFrame })}
          className="w-full flex items-center justify-center gap-1.5 px-2 py-1.5 rounded-lg border bg-[#11151f] border-[#1c2230] text-[11px] font-medium text-slate-300 hover:border-accent-dim hover:text-accent-hover transition-colors"
        >
          <Zap size={12} /> Shatter at the playhead (frame {currentFrame})
        </button>
      ) : (
        <div className="space-y-1.5">
          {blocked && <p className="text-[9.5px] text-amber-400/90 leading-tight">{blocked}</p>}
          <div className="grid grid-cols-3 gap-1.5">
            {(['shatter', 'cards'] as const).map((m) => (
              <button
                key={m}
                onClick={() => patch({ mode: m })}
                className={`px-2 py-1 rounded-lg border text-[11px] font-medium transition-colors ${
                  sh.mode === m ? 'border-accent-dim bg-accent/[0.10] text-accent-hover' : 'bg-[#11151f] border-[#1c2230] text-slate-300 hover:border-accent-dim'
                }`}
              >
                {m === 'shatter' ? 'Shatter' : 'Cards'}
              </button>
            ))}
            <label className="flex items-center justify-center gap-1 text-[10.5px] text-slate-400">
              <input type="checkbox" checked={sh.enabled} onChange={(e) => patch({ enabled: e.target.checked })} className="accent-[#f7b500]" />
              On
            </label>
          </div>
          <div className="flex items-center gap-1.5">
            <div className="flex-1">{field(sh.mode === 'cards' ? 'Start' : 'Impact', 'startFrame', -100000, 1000000, 1, 0, 'f')}</div>
            <button
              onClick={() => patch({ startFrame: currentFrame })}
              title="Start at the playhead"
              className="h-6 px-1.5 rounded border border-[#1c2230] bg-[#11151f] text-slate-400 hover:text-accent-hover hover:border-accent-dim"
            >
              <Crosshair size={11} />
            </button>
          </div>
          {sh.mode === 'shatter' ? (
            <>
              <div className="grid grid-cols-2 gap-1.5">
                {field('Pieces', 'pieces', 2, 64, 1)}
                <div className="flex items-center gap-1">
                  <div className="flex-1">{field('Seed', 'seed', 0, 999999, 1)}</div>
                  <button onClick={() => patch({ seed: (sh.seed * 7919 + 13) % 1000003 })} title="New layout" className="text-slate-400 hover:text-accent-hover">
                    <Dices size={12} />
                  </button>
                </div>
                {field('Impact X', 'impactX', -1, 2, 0.01, 2)}
                {field('Impact Y', 'impactY', -1, 2, 0.01, 2)}
                {field('Force', 'force', 0, 20000, 10, 0, 'px/s')}
                {field('Spin', 'spin', 0, 7200, 5, 0, '°/s')}
                {field('Gravity', 'gravity', -20000, 20000, 10, 0, 'px/s²')}
                {field('Radius', 'radius', 0, 100000, 1, 0, 'px')}
                {field('Fade', 'fadeFrames', 0, 100000, 1, 0, 'f')}
              </div>
              <p className="text-[9px] text-slate-600 leading-tight">Impact X / Y: 0..1 across the layer. Radius 0 = everything breaks; otherwise shards farther than the radius stay in place. Fade 0 = shards never fade.</p>
            </>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-1.5">
                {field('Columns', 'cols', 1, 16, 1)}
                {field('Rows', 'rows', 1, 16, 1)}
                {field('Distance', 'distance', 0, 100000, 5, 0, 'px')}
                {field('Tile time', 'tileFrames', 1, 100000, 1, 0, 'f')}
                {field('Stagger', 'stagger', 0, 100000, 1, 0, 'f')}
              </div>
              <div className="grid grid-cols-2 gap-1.5">
                <select
                  value={sh.order}
                  onChange={(e) => patch({ order: e.target.value as ShatterCardOrder })}
                  className="h-7 px-1.5 rounded bg-[#11151f] border border-[#1c2230] text-[11px] text-slate-200 focus:outline-none focus:border-accent-dim"
                >
                  {SHATTER_CARD_ORDERS.map((o) => <option key={o} value={o}>{ORDER_LABEL[o]}</option>)}
                </select>
                <select
                  value={sh.direction}
                  onChange={(e) => patch({ direction: e.target.value === 'in' ? 'in' : 'out' })}
                  className="h-7 px-1.5 rounded bg-[#11151f] border border-[#1c2230] text-[11px] text-slate-200 focus:outline-none focus:border-accent-dim"
                >
                  <option value="out">Fly apart</option>
                  <option value="in">Fly in</option>
                </select>
              </div>
              <p className="text-[9px] text-slate-600 leading-tight">At most 64 tiles. Fly in: the layer is hidden until its tiles arrive.</p>
            </>
          )}
        </div>
      )}
    </div>
  );
}
