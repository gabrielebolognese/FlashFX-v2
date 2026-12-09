import { useState } from 'react';
import { Crosshair, Eye, EyeOff, Flame, Trash2, X } from 'lucide-react';
import { useEditorStore } from '../../store/editor';
import { DragInput } from '../components/DragInput';
import { FONT_FAMILIES } from '../../engine/fonts';
import type { Scene3DLayer } from '../../core/types';
import type { Scene3DEmitter, Scene3DEmitterKind, Scene3DNode } from '../../core/scene3d/types';
import { HUMANOID_POSE_PRESETS, humanoidRigIds, type HumanoidPosePreset } from '../../core/scene3d/kit/humanoid';
import { rifleIds } from '../../core/scene3d/kit/rifle';

// B96 - Scene3D content kit controls (Inspector > 3D Scene > Kit): add a humanoid / rifle / 3D text / emitter,
// pose a humanoid with the presets (static, or keyed at the playhead's scene frame), fire emitters at the
// playhead and edit their triggers + main parameters, and change a selected 3D text node.

const POSE_LABEL: Record<HumanoidPosePreset, string> = { rest: 'Rest', stand: 'Stand', aim: 'Aim', recoil: 'Recoil' };
const EMITTER_LABEL: Record<Scene3DEmitterKind, string> = { casings: 'Casings', debris: 'Debris', flash: 'Flash' };
/** The main parameters shown per emitter kind (the agent / MCP reaches every parameter). */
const EMITTER_FIELDS: Record<Scene3DEmitterKind, { key: string; label: string; min: number; max: number; step: number; precision: number }[]> = {
  casings: [
    { key: 'count', label: 'Count', min: 1, max: 16, step: 1, precision: 0 },
    { key: 'speed', label: 'Speed', min: 0, max: 50, step: 0.05, precision: 2 },
    { key: 'restitution', label: 'Bounce', min: 0, max: 0.95, step: 0.01, precision: 2 },
  ],
  debris: [
    { key: 'count', label: 'Rocks', min: 0, max: 64, step: 1, precision: 0 },
    { key: 'dustCount', label: 'Dust', min: 0, max: 32, step: 1, precision: 0 },
    { key: 'speed', label: 'Speed', min: 0, max: 50, step: 0.05, precision: 2 },
  ],
  flash: [
    { key: 'size', label: 'Size', min: 0.001, max: 100, step: 0.01, precision: 2 },
    { key: 'duration', label: 'Frames', min: 0.25, max: 120, step: 0.25, precision: 2 },
    { key: 'lightIntensity', label: 'Light', min: 0, max: 50, step: 0.05, precision: 2 },
  ],
};

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <div className="pb-1.5 text-[10px] uppercase tracking-wider text-slate-500 font-semibold">{children}</div>;
}

const BTN = 'px-1.5 py-1 rounded border border-[#1c2230] bg-[#11151f] text-[10px] text-slate-300 hover:border-accent-dim disabled:opacity-40';

export function Scene3DKitPanel({ layer, sceneFrame, selectedNode, onSelectNode }: {
  layer: Scene3DLayer;
  /** The playhead mapped through the scene clock (where Fire / Key land). */
  sceneFrame: number;
  selectedNode: Scene3DNode | null;
  onSelectNode: (id: string) => void;
}) {
  const addScene3DHumanoid = useEditorStore((s) => s.addScene3DHumanoid);
  const addScene3DRifle = useEditorStore((s) => s.addScene3DRifle);
  const setScene3DPose = useEditorStore((s) => s.setScene3DPose);
  const addScene3DEmitter = useEditorStore((s) => s.addScene3DEmitter);
  const updateScene3DEmitter = useEditorStore((s) => s.updateScene3DEmitter);
  const removeScene3DEmitter = useEditorStore((s) => s.removeScene3DEmitter);
  const addScene3DTriggers = useEditorStore((s) => s.addScene3DTriggers);
  const addScene3DText = useEditorStore((s) => s.addScene3DText);
  const updateScene3DText = useEditorStore((s) => s.updateScene3DText);
  const scene = layer.scene3d;
  const [error, setError] = useState<string | null>(null);
  const [keyPose, setKeyPose] = useState(false);
  const [newText, setNewText] = useState('IMPACT');
  const [font, setFont] = useState('Bebas Neue');
  const [busy, setBusy] = useState(false);
  const [editText, setEditText] = useState<string | null>(null);

  const rigs = humanoidRigIds(scene);
  const rifles = rifleIds(scene);
  const emitters: Scene3DEmitter[] = scene.emitters ?? [];
  const at = Math.round(sceneFrame * 1000) / 1000;

  const guard = (fn: () => void) => {
    try { fn(); setError(null); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  const guardAsync = async (fn: () => Promise<void>) => {
    setBusy(true);
    try { await fn(); setError(null); } catch (e) { setError(e instanceof Error ? e.message : String(e)); } finally { setBusy(false); }
  };
  const textNode = selectedNode?.mesh?.kind === 'text3d' ? selectedNode : null;
  const textMesh = textNode?.mesh?.kind === 'text3d' ? textNode.mesh : null;

  return (
    <div className="border-b border-[#13182370] px-3 py-3 space-y-2" data-kit-panel>
      <SectionTitle>Kit</SectionTitle>
      {error && <p className="text-[9.5px] text-rose-400 leading-tight">{error}</p>}
      <div className="grid grid-cols-3 gap-1">
        <button className={BTN} onClick={() => guard(() => onSelectNode(addScene3DHumanoid(layer.id, { rotationY: 90 })))} title="A low-poly range shooter with a pose rig">+ Humanoid</button>
        <button className={BTN} onClick={() => guard(() => onSelectNode(addScene3DRifle(layer.id, rigs.length ? { attachTo: rigs[rigs.length - 1] } : {})))} title={rigs.length ? 'In the last humanoid\'s right hand (+ flash and casing emitters)' : 'A free rifle (+ flash and casing emitters)'}>+ Rifle</button>
        <select
          className="px-1 py-1 rounded border border-[#1c2230] bg-[#11151f] text-[10px] text-slate-300"
          value=""
          onChange={(e) => { const k = e.target.value as Scene3DEmitterKind; if (k) guard(() => { addScene3DEmitter(layer.id, { kind: k, ...(k === 'debris' ? { direction: [0, 1, 0] } : {}) }); }); }}
          title="Add an emitter"
        >
          <option value="">+ Emitter</option>
          <option value="casings">Casings</option>
          <option value="debris">Debris</option>
          <option value="flash">Flash</option>
        </select>
      </div>

      <div className="flex gap-1 items-center">
        <input value={newText} onChange={(e) => setNewText(e.target.value)} className="flex-1 min-w-0 px-1.5 py-1 rounded border border-[#1c2230] bg-[#0d1119] text-[10.5px] text-slate-200" placeholder="3D text" />
        <select value={font} onChange={(e) => setFont(e.target.value)} className="w-[88px] px-1 py-1 rounded border border-[#1c2230] bg-[#11151f] text-[10px] text-slate-300">
          {FONT_FAMILIES.map((f) => <option key={f} value={f}>{f}</option>)}
        </select>
        <button className={BTN} disabled={busy} onClick={() => guardAsync(async () => { onSelectNode(await addScene3DText(layer.id, { text: newText, font, position: [0, 1, 0] })); })}>+ Text</button>
      </div>

      {textNode && textMesh && (
        <div className="space-y-1 rounded border border-[#1c2230] p-1.5">
          <div className="text-[9.5px] text-slate-500">3D text "{textNode.name}" ({textMesh.font})</div>
          <div className="flex gap-1">
            <input value={editText ?? textMesh.text} onChange={(e) => setEditText(e.target.value)} className="flex-1 min-w-0 px-1.5 py-1 rounded border border-[#1c2230] bg-[#0d1119] text-[10.5px] text-slate-200" />
            <button className={BTN} disabled={busy || editText === null || editText === textMesh.text} onClick={() => guardAsync(async () => { await updateScene3DText(layer.id, textNode.id, { text: editText ?? textMesh.text }); setEditText(null); })}>Apply</button>
          </div>
          <DragInput label="Depth" value={textMesh.depth} min={0.001} step={0.01} precision={3} onChange={(v) => guardAsync(() => updateScene3DText(layer.id, textNode.id, { depth: v }))} />
          <DragInput label="Chamfer" value={textMesh.chamfer} min={0} step={0.002} precision={3} onChange={(v) => guardAsync(() => updateScene3DText(layer.id, textNode.id, { chamfer: v }))} />
        </div>
      )}

      {rigs.map((rig) => (
        <div key={rig} className="space-y-1" data-rig={rig}>
          <div className="flex items-center justify-between text-[10.5px]">
            <span className="text-slate-300 truncate">{scene.nodes.find((n) => n.id === rig)?.name ?? rig}</span>
            <label className="flex items-center gap-1 text-[9.5px] text-slate-500" title={`Key the pose at scene frame ${at}`}>
              <input type="checkbox" checked={keyPose} onChange={(e) => setKeyPose(e.target.checked)} /> Key at playhead
            </label>
          </div>
          <div className="grid grid-cols-4 gap-1">
            {HUMANOID_POSE_PRESETS.map((p) => (
              <button key={p} className={BTN} onClick={() => guard(() => { setScene3DPose(layer.id, rig, p, keyPose ? { frame: at } : undefined); })}>{POSE_LABEL[p]}</button>
            ))}
          </div>
        </div>
      ))}

      {rifles.map((rifle) => {
        const shot = [`${rifle}-flash`, `${rifle}-casings`].filter((id) => emitters.some((e) => e.id === id));
        return shot.length > 0 ? (
          <button key={rifle} className={`${BTN} w-full flex items-center justify-center gap-1`} onClick={() => guard(() => addScene3DTriggers(layer.id, [at], shot))} title={`Flash + casings of ${rifle} at scene frame ${at}`}>
            <Crosshair size={11} /> Shot at playhead ({rifle})
          </button>
        ) : null;
      })}

      {emitters.length > 0 && (
        <div className="space-y-1.5">
          {emitters.map((em) => (
            <div key={em.id} className="rounded border border-[#1c2230] p-1.5 space-y-1" data-emitter={em.id}>
              <div className="flex items-center gap-1 text-[10.5px]">
                <Flame size={11} className="text-amber-500" />
                <span className="flex-1 truncate">{em.name}</span>
                <span className="text-[9.5px] text-slate-500">{EMITTER_LABEL[em.kind]}</span>
                <button onClick={() => guard(() => updateScene3DEmitter(layer.id, em.id, { enabled: !em.enabled }))} className="p-0.5 text-slate-500 hover:text-slate-300" title={em.enabled ? 'Disable' : 'Enable'}>
                  {em.enabled ? <Eye size={11} /> : <EyeOff size={11} />}
                </button>
                <button onClick={() => guard(() => removeScene3DEmitter(layer.id, em.id))} className="p-0.5 text-slate-500 hover:text-rose-400" title="Remove emitter"><Trash2 size={11} /></button>
              </div>
              {EMITTER_FIELDS[em.kind].map((f) => (
                <DragInput
                  key={f.key}
                  label={f.label}
                  value={(em.params as unknown as Record<string, number>)[f.key]}
                  min={f.min} max={f.max} step={f.step} precision={f.precision}
                  onChange={(v) => guard(() => updateScene3DEmitter(layer.id, em.id, { params: { [f.key]: v } }))}
                />
              ))}
              <div className="flex flex-wrap gap-1 items-center">
                <button className={BTN} onClick={() => guard(() => addScene3DTriggers(layer.id, [at], [em.id]))}>Fire at playhead</button>
                {em.triggers.map((t) => (
                  <button
                    key={t}
                    className="flex items-center gap-0.5 px-1 py-0.5 rounded bg-amber-500/10 text-amber-300 text-[9.5px] hover:bg-rose-500/20"
                    title="Remove this trigger"
                    onClick={() => guard(() => updateScene3DEmitter(layer.id, em.id, { triggers: em.triggers.filter((x) => x !== t) }))}
                  >
                    {t}<X size={9} />
                  </button>
                ))}
              </div>
            </div>
          ))}
          <p className="text-[9.5px] text-slate-500 leading-tight">Triggers are scene frames (frames since the clip start at 1x); pieces follow the scene clock, so slow motion slows them too.</p>
        </div>
      )}
    </div>
  );
}
