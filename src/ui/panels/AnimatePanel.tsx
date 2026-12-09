import { useState } from 'react';
import { Clock, PlayCircle } from 'lucide-react';
import { useEditorStore } from '../../store/editor';
import { useTimelineStore } from '../../store/timeline';
import { getPresetsByCategory, PRESET_CATEGORIES } from '../../core/animationPresets';
import type { MotionPrinciple } from '../../store/editor';
import { ImpactShakeSection } from './ImpactShakeSection';
import { ShatterSection } from './ShatterSection';

const PRINCIPLES: { id: MotionPrinciple; label: string; desc: string }[] = [
  { id: 'anticipation', label: 'Anticipation', desc: 'A windup opposite the first move' },
  { id: 'follow-through', label: 'Follow-Through', desc: 'Overshoot + settle into the pose' },
  { id: 'squash-stretch', label: 'Squash & Stretch', desc: 'Volume-preserving scale from speed' },
  { id: 'stagger', label: 'Stagger', desc: 'Offset keyframes across selected layers' },
];

export function AnimatePanel({ layerId }: { layerId: string }) {
  const applyAnimationPresetBatch = useEditorStore((s) => s.applyAnimationPresetBatch);
  const applyMotionPrinciple = useEditorStore((s) => s.applyMotionPrinciple);
  const applySecondaryMotion = useEditorStore((s) => s.applySecondaryMotion);
  const layers = useEditorStore((s) => s.composition.layers);
  const frameRate = useEditorStore((s) => s.composition.settings.frameRate);
  const selectedIds = useEditorStore((s) => s.selection.selectedIds);
  const currentFrame = useTimelineStore((s) => s.currentFrame);

  const [durationSeconds, setDurationSeconds] = useState(1);
  const [atStart, setAtStart] = useState(true);
  const [followId, setFollowId] = useState('');
  const [lag, setLag] = useState(0.5);
  const [bounce, setBounce] = useState(0.2);

  // Any other layer with a transform can be the follow target (it's a bake, not a scene-graph link).
  const followCandidates = layers.filter((l) => l.id !== layerId && 'transform' in l);

  const targetIds = selectedIds.length > 0 ? selectedIds : [layerId];
  const grouped = getPresetsByCategory();

  const handleApply = (presetId: string) => {
    applyAnimationPresetBatch(targetIds, presetId, durationSeconds, atStart);
  };

  const handleDurationInput = (val: string) => {
    const n = parseFloat(val);
    if (!Number.isNaN(n)) {
      setDurationSeconds(Math.min(10, Math.max(0.1, n)));
    }
  };

  return (
    <div tabIndex={0} className="flex-1 overflow-y-auto min-h-0 outline-none focus:outline-none">
      {/* Duration control */}
      <div className="px-3 py-2.5 border-b border-hairline bg-surface-1">
        <div className="flex items-center gap-2 mb-2">
          <Clock size={12} className="text-slate-400 flex-shrink-0" />
          <span className="text-[11px] text-slate-300 font-medium">Duration</span>
          <input
            type="number"
            min={0.1}
            max={10}
            step={0.1}
            value={durationSeconds}
            onChange={(e) => handleDurationInput(e.target.value)}
            className="ml-auto w-[52px] px-1.5 py-0.5 text-[11px] text-slate-200 bg-[#11151f] border border-[#1c2230] rounded text-center focus:outline-none focus:border-accent-dim"
          />
          <span className="text-[10px] text-slate-500">sec</span>
        </div>
        <input
          type="range"
          min={0.1}
          max={10}
          step={0.1}
          value={durationSeconds}
          onChange={(e) => setDurationSeconds(parseFloat(e.target.value))}
          className="w-full h-1 bg-[#1c2230] rounded appearance-none cursor-pointer [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:w-3 [&::-webkit-slider-thumb]:h-3 [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:bg-accent [&::-webkit-slider-thumb]:cursor-pointer"
        />
        <div className="flex justify-between mt-1 text-[9px] text-slate-600">
          <span>0.1s</span>
          <span>{Math.round(durationSeconds * frameRate)} frames</span>
          <span>10s</span>
        </div>
      </div>

      {/* At The Start toggle */}
      <div className="px-3 py-2 border-b border-hairline bg-surface-1">
        <label className="flex items-center gap-2 cursor-pointer select-none">
          <button
            onClick={() => setAtStart(!atStart)}
            className={`w-4 h-4 rounded border flex items-center justify-center transition-colors ${
              atStart
                ? 'bg-accent border-accent'
                : 'bg-[#11151f] border-[#1c2230] hover:border-slate-500'
            }`}
          >
            {atStart && (
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                <path d="M2 5L4 7L8 3" stroke="#0a1628" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            )}
          </button>
          <PlayCircle size={12} className="text-slate-400" />
          <span className="text-[11px] text-slate-300">At The Start</span>
        </label>
        <p className="mt-1 ml-6 text-[9.5px] text-slate-500 leading-tight">
          {atStart
            ? 'Animation begins at each clip\u2019s start time'
            : `Animation begins at playhead (frame ${currentFrame})`}
        </p>
      </div>

      {/* Selection info */}
      {targetIds.length > 1 && (
        <div className="px-3 py-1.5 border-b border-hairline bg-[#0d1a2e]">
          <p className="text-[10px] text-accent">
            Applying to {targetIds.length} selected clips
          </p>
        </div>
      )}

      {/* Motion-design principles (rigs over the layer's existing keyframes) */}
      <div className="border-b border-[#13182370]">
        <div className="px-3 pt-3 pb-1.5 text-[10px] uppercase tracking-wider text-slate-500 font-semibold">
          Principles
        </div>
        <div className="grid grid-cols-2 gap-1.5 px-3 pb-3">
          {PRINCIPLES.map((p) => (
            <button
              key={p.id}
              onClick={() => applyMotionPrinciple(targetIds, p.id)}
              title={p.desc}
              className="group flex flex-col items-start text-left px-2.5 py-2 rounded-lg bg-[#11151f] border border-[#1c2230] hover:border-accent-dim hover:bg-accent/[0.06] transition-colors"
            >
              <span className="text-[11.5px] font-medium text-slate-200 group-hover:text-accent-hover leading-tight">{p.label}</span>
              <span className="text-[9.5px] text-slate-500 leading-tight mt-0.5 line-clamp-2">{p.desc}</span>
            </button>
          ))}
        </div>
      </div>

      {/* Impact Shake (B92): decaying recoil shake baked to keys from the playhead */}
      <ImpactShakeSection layerIds={targetIds} />

      {/* Shatter / card dance (B101): image, video, precomp and text layers (renders nothing for others) */}
      <ShatterSection layerId={layerId} />

      {/* Secondary motion: bake this layer to trail another layer's motion with a spring lag */}
      <div className="border-b border-[#13182370] px-3 py-3">
        <div className="pb-1.5 text-[10px] uppercase tracking-wider text-slate-500 font-semibold">Secondary Motion</div>
        <p className="text-[9.5px] text-slate-500 leading-tight mb-2">Make this layer trail another layer with a spring lag (overlapping action).</p>
        <label className="block mb-2">
          <span className="text-[10px] text-slate-500">Follow</span>
          <select
            value={followId}
            onChange={(e) => setFollowId(e.target.value)}
            className="mt-0.5 w-full h-7 px-1.5 rounded bg-[#11151f] border border-[#1c2230] text-[11px] text-slate-200 focus:outline-none focus:border-accent-dim"
          >
            <option value="">Pick a layer…</option>
            {followCandidates.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
          </select>
        </label>
        <div className="mb-1.5">
          <div className="flex justify-between text-[9.5px] text-slate-500"><span>Lag</span><span>{Math.round(lag * 100)}</span></div>
          <input type="range" min={0} max={100} value={Math.round(lag * 100)} onChange={(e) => setLag(+e.target.value / 100)} className="w-full accent-[#f7b500]" />
        </div>
        <div className="mb-2">
          <div className="flex justify-between text-[9.5px] text-slate-500"><span>Bounce</span><span>{Math.round(bounce * 100)}</span></div>
          <input type="range" min={0} max={100} value={Math.round(bounce * 100)} onChange={(e) => setBounce(+e.target.value / 100)} className="w-full accent-[#f7b500]" />
        </div>
        <button
          onClick={() => { if (followId) applySecondaryMotion(layerId, followId, { lag, bounce }); }}
          disabled={!followId}
          className="w-full px-2.5 py-1.5 rounded-lg bg-[#11151f] border border-[#1c2230] hover:border-accent-dim hover:bg-accent/[0.06] text-[11px] font-medium text-slate-200 disabled:opacity-40 transition-colors"
        >
          Apply Secondary Motion
        </button>
      </div>

      {/* Preset grid */}
      {PRESET_CATEGORIES.map((category) => (
        <div key={category} className="border-b border-[#13182370]">
          <div className="px-3 pt-3 pb-1.5 text-[10px] uppercase tracking-wider text-slate-500 font-semibold">
            {category}
          </div>
          <div className="grid grid-cols-2 gap-1.5 px-3 pb-3">
            {grouped[category].map((preset) => (
              <button
                key={preset.id}
                onClick={() => handleApply(preset.id)}
                title={preset.description}
                className="group flex flex-col items-start text-left px-2.5 py-2 rounded-lg bg-[#11151f] border border-[#1c2230] hover:border-accent-dim hover:bg-accent/[0.06] transition-colors"
              >
                <span className="text-[11.5px] font-medium text-slate-200 group-hover:text-accent-hover leading-tight">
                  {preset.name}
                </span>
                <span className="text-[9.5px] text-slate-500 leading-tight mt-0.5 line-clamp-2">
                  {preset.description}
                </span>
              </button>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
