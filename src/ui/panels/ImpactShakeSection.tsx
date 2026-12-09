import { useState } from 'react';
import { ArrowRight, Dices } from 'lucide-react';
import { useEditorStore, type ImpactShakeResult } from '../../store/editor';
import { useTimelineStore } from '../../store/timeline';
import { IMPACT_SHAKE_PRESETS, IMPACT_SHAKE_PRESET_IDS, IMPACT_SHAKE_DEFAULT_DIRECTION, type ImpactShakePresetId } from '../../core/impactShake';

// B92 - Impact Shake keyframe assistant: a decaying recoil shake baked into keyframes from the playhead
// (the hit frame), on top of the layer's own animation. Lives in the Animate tab and in the camera panel.

const CHANNEL_LABEL: Record<string, string> = {
  'transform.position': 'position',
  'transform.rotation': 'rotation',
  'transform.scale': 'scale',
  'camera.pointOfInterest': 'point of interest',
  'camera.zoom': 'zoom',
};

function summarize(res: ImpactShakeResult | null): string {
  if (!res) return 'Nothing to shake.';
  if (res.layers.length === 0) return res.skipped[0]?.reason ? `Skipped: ${res.skipped[0].reason}.` : 'Nothing to shake.';
  const channels = Array.from(new Set(res.layers.flatMap((l) => l.channels))).map((c) => CHANNEL_LABEL[c] ?? c);
  const who = res.layers.length > 1 ? `${res.layers.length} layers` : '1 layer';
  return `Keyed ${channels.join(', ')} on ${who}, frames ${res.restFrame}-${res.endFrame}.${res.notes.map((n) => ` ${n}.`).join('')}`;
}

export function ImpactShakeSection({ layerIds }: { layerIds: string[] }) {
  const applyImpactShake = useEditorStore((s) => s.applyImpactShake);
  const frameRate = useEditorStore((s) => s.composition.settings.frameRate);
  const currentFrame = useTimelineStore((s) => s.currentFrame);

  const [preset, setPreset] = useState<ImpactShakePresetId>('medium');
  const [strength, setStrength] = useState(1);
  const [direction, setDirection] = useState(IMPACT_SHAKE_DEFAULT_DIRECTION);
  const [duration, setDuration] = useState<number | null>(null);
  const [seed, setSeed] = useState(1);
  const [status, setStatus] = useState<string | null>(null);

  const presetFrames = Math.max(2, Math.round(IMPACT_SHAKE_PRESETS[preset].durationSec * frameRate));
  const frames = duration ?? presetFrames;

  const apply = () => {
    const res = applyImpactShake(layerIds, { startFrame: currentFrame, preset, strength, direction, durationFrames: frames, seed });
    setStatus(summarize(res));
  };

  return (
    <div className="border-b border-[#13182370] px-3 py-3">
      <div className="pb-1.5 text-[10px] uppercase tracking-wider text-slate-500 font-semibold">Impact Shake</div>
      <p className="text-[9.5px] text-slate-500 leading-tight mb-2">
        A recoil kick and a decaying rattle, baked into keyframes on top of the existing animation (motion blur sees it). The playhead is the hit frame.
      </p>
      <div className="grid grid-cols-3 gap-1.5 mb-2">
        {IMPACT_SHAKE_PRESET_IDS.map((id) => (
          <button
            key={id}
            onClick={() => { setPreset(id); setDuration(null); }}
            title={IMPACT_SHAKE_PRESETS[id].description}
            className={`px-2 py-1.5 rounded-lg border text-[11px] font-medium transition-colors ${
              preset === id
                ? 'border-accent-dim bg-accent/[0.10] text-accent-hover'
                : 'bg-[#11151f] border-[#1c2230] text-slate-300 hover:border-accent-dim'
            }`}
          >
            {IMPACT_SHAKE_PRESETS[id].label}
          </button>
        ))}
      </div>
      <div className="mb-1.5">
        <div className="flex justify-between text-[9.5px] text-slate-500"><span>Strength</span><span>{Math.round(strength * 100)}%</span></div>
        <input type="range" min={0} max={200} value={Math.round(strength * 100)} onChange={(e) => setStrength(+e.target.value / 100)} className="w-full accent-[#f7b500]" />
      </div>
      <div className="mb-1.5">
        <div className="flex items-center justify-between text-[9.5px] text-slate-500">
          <span>Kick direction</span>
          <span className="flex items-center gap-1">
            <ArrowRight size={11} className="text-slate-300" style={{ transform: `rotate(${direction}deg)` }} />
            {direction}°
          </span>
        </div>
        <input type="range" min={0} max={355} step={5} value={direction} onChange={(e) => setDirection(+e.target.value)} className="w-full accent-[#f7b500]" />
      </div>
      <div className="flex items-center gap-2 mb-2">
        <span className="text-[10px] text-slate-500">Length</span>
        <input
          type="number"
          min={2}
          max={600}
          value={frames}
          onChange={(e) => { const n = Math.round(+e.target.value); if (Number.isFinite(n)) setDuration(Math.min(600, Math.max(2, n))); }}
          className="w-[52px] px-1.5 py-0.5 text-[11px] text-slate-200 bg-[#11151f] border border-[#1c2230] rounded text-center focus:outline-none focus:border-accent-dim"
        />
        <span className="text-[10px] text-slate-500">frames</span>
        <button
          onClick={() => setSeed((s) => s + 1)}
          title={`Another random shake (seed ${seed})`}
          className="ml-auto flex items-center gap-1 px-1.5 py-0.5 rounded border border-[#1c2230] bg-[#11151f] text-[10px] text-slate-300 hover:border-accent-dim"
        >
          <Dices size={11} /> {seed}
        </button>
      </div>
      <button
        onClick={apply}
        disabled={layerIds.length === 0}
        className="w-full px-2.5 py-1.5 rounded-lg bg-[#11151f] border border-[#1c2230] hover:border-accent-dim hover:bg-accent/[0.06] text-[11px] font-medium text-slate-200 disabled:opacity-40 transition-colors"
      >
        Apply Impact Shake at frame {currentFrame}
      </button>
      {status && <p className="mt-1.5 text-[9.5px] text-slate-500 leading-tight">{status}</p>}
    </div>
  );
}
