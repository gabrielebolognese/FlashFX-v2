import { useState } from 'react';
import { Diamond, Eye, EyeOff, Trash2, Lightbulb, LightbulbOff } from 'lucide-react';
import { useEditorStore } from '../../store/editor';
import { useTimelineStore } from '../../store/timeline';
import { evaluateNumber } from '../../core/interpolation';
import { DragInput } from '../components/DragInput';
import type { AnimatableProperty, Scene3DLayer } from '../../core/types';
import type { Scene3DDepthEdge, Scene3DNode, Scene3DPrimitiveKind } from '../../core/scene3d/types';
import { SCENE3D_DEPTH_EDGES } from '../../core/scene3d/types';
import { sceneSecondsAt } from '../../core/scene3d/evaluate';
import { speedSegmentsFromTime } from '../../core/scene3d/edit';
import { isCurvedPrimitive } from '../../core/scene3d/meshes';
import { Scene3DKitPanel } from './Scene3DKitPanel';

// B94 - Scene3D Inspector tab: the orbit camera, the scene clock (speed from the playhead), the node list with
// the selected node's transform + material, and the lights. Camera + scene-time keys are comp frames; node and
// light keys are SCENE frames (the playhead mapped through the scene clock).

const ADDABLE: { kind: Scene3DPrimitiveKind | 'group'; label: string }[] = [
  { kind: 'box', label: 'Box' }, { kind: 'sphere', label: 'Sphere' }, { kind: 'cylinder', label: 'Cylinder' },
  { kind: 'cone', label: 'Cone' }, { kind: 'capsule', label: 'Capsule' }, { kind: 'plane', label: 'Plane' }, { kind: 'rock', label: 'Rock' }, { kind: 'group', label: 'Group' },
];
const SPEEDS = [0, 0.25, 0.5, 1, 2];

function toHex(c: [number, number, number]): string {
  return `#${c.map((v) => Math.round(Math.min(1, Math.max(0, v)) * 255).toString(16).padStart(2, '0')).join('')}`;
}

function SectionTitle({ children }: { children: React.ReactNode }) {
  return <div className="pb-1.5 text-[10px] uppercase tracking-wider text-slate-500 font-semibold">{children}</div>;
}

/** One keyframable number: edits the static value, or keys at `keyFrame` once the channel has keys. */
function PropRow({ layerId, label, prop, path, evalFrame, keyFrame, min, max, step = 0.01, precision = 2, suffix }: {
  layerId: string; label: string; prop: AnimatableProperty; path: string; evalFrame: number; keyFrame: number;
  min?: number; max?: number; step?: number; precision?: number; suffix?: string;
}) {
  const updateLayerProperty = useEditorStore((s) => s.updateLayerProperty);
  const addKeyframe = useEditorStore((s) => s.addKeyframe);
  const value = evaluateNumber(prop, evalFrame);
  const keyed = prop.keyframes.length > 0;
  const onKey = prop.keyframes.some((k) => Math.abs(k.frame - keyFrame) < 1e-6);
  const change = (v: number) => {
    if (keyed) addKeyframe(layerId, path, keyFrame, v);
    else updateLayerProperty(layerId, `${path}.defaultValue`, v);
  };
  return (
    <div className="flex items-center gap-0.5" data-prop={path}>
      <DragInput label={label} value={value} onChange={change} min={min} max={max} step={step} precision={precision} suffix={suffix} className="flex-1" />
      <button
        onClick={() => addKeyframe(layerId, path, keyFrame, value)}
        className={`p-0.5 rounded transition-colors flex-shrink-0 ${onKey ? 'text-yellow-400' : keyed ? 'text-yellow-700' : 'text-slate-600 hover:text-slate-400'}`}
        title={`Add keyframe at frame ${Math.round(keyFrame * 100) / 100}`}
      >
        <Diamond size={10} fill={onKey ? 'currentColor' : 'none'} />
      </button>
    </div>
  );
}

function depthOf(node: Scene3DNode, byId: Map<string, Scene3DNode>): number {
  let d = 0;
  let p = node.parentId;
  while (p && d < 32) { d++; p = byId.get(p)?.parentId ?? null; }
  return d;
}

const DEPTH_EDGE_LABELS: Record<Scene3DDepthEdge, string> = { fill: 'Fill', cut: 'Cut', fade: 'Fade', keep: 'Stretch' };
const DEPTH_EDGE_HINTS: Record<Scene3DDepthEdge, string> = {
  fill: 'Tear at depth jumps and fill behind (no holes)',
  cut: 'Tear the surface open at depth jumps (what is behind shows)',
  fade: 'Tear open and fade the torn border',
  keep: 'Stretch across depth jumps (rubber sheet)',
};

/** B100: the selected depth plane's relief (depth scale, discontinuity handling) and its picture source. */
function DepthPlaneControls({ layerId, node, guard }: { layerId: string; node: Scene3DNode; guard: (fn: () => void) => void }) {
  const updateScene3DNode = useEditorStore((s) => s.updateScene3DNode);
  const layers = useEditorStore((s) => s.composition.layers);
  if (node.mesh?.kind !== 'depthPlane') return null;
  const m = node.mesh;
  const tex = node.material?.texture;
  const source = !tex ? 'none' : tex.kind === 'video' ? `video layer "${layers.find((l) => l.id === tex.layerId)?.name ?? 'missing'}"` : 'an image asset';
  const set = (patch: Record<string, unknown>) => guard(() => updateScene3DNode(layerId, node.id, { mesh: patch }));
  return (
    <div className="pt-2 space-y-1" data-depth-plane-controls>
      <div className="text-[9.5px] text-slate-500 leading-tight">
        Depth plane: {m.grid.cols} x {m.grid.rows} grid, picture from {source}. Move the camera for parallax.
      </div>
      <div>
        <div className="flex justify-between text-[9.5px] text-slate-500"><span>Depth scale</span><span>{Math.round(m.depthScale * 100)}%</span></div>
        <input type="range" min={0} max={95} value={Math.round(m.depthScale * 100)} onChange={(e) => set({ depthScale: +e.target.value / 100 })} className="w-full accent-[#f7b500]" data-depth-scale />
      </div>
      <div className="flex items-center gap-1">
        <span className="text-[10px] text-slate-500 w-[64px]">Edges</span>
        {SCENE3D_DEPTH_EDGES.map((e) => (
          <button
            key={e}
            onClick={() => set({ edge: e })}
            className={`flex-1 px-1 py-0.5 rounded border text-[10px] ${m.edge === e ? 'border-accent-dim bg-accent/[0.10] text-accent-hover' : 'bg-[#11151f] border-[#1c2230] text-slate-300 hover:border-accent-dim'}`}
            title={DEPTH_EDGE_HINTS[e]}
          >
            {DEPTH_EDGE_LABELS[e]}
          </button>
        ))}
      </div>
      <DragInput label="Edge threshold" value={m.edgeThreshold} onChange={(v) => set({ edgeThreshold: v })} min={0.001} max={2} step={0.005} precision={3} className="flex-1" />
    </div>
  );
}

export function Scene3DInspector({ layer }: { layer: Scene3DLayer }) {
  const currentFrame = useTimelineStore((s) => s.currentFrame);
  const fps = useEditorStore((s) => s.composition.settings.frameRate);
  const addScene3DNode = useEditorStore((s) => s.addScene3DNode);
  const updateScene3DNode = useEditorStore((s) => s.updateScene3DNode);
  const removeScene3DNode = useEditorStore((s) => s.removeScene3DNode);
  const updateScene3DLight = useEditorStore((s) => s.updateScene3DLight);
  const setScene3DSpeed = useEditorStore((s) => s.setScene3DSpeed);
  const scene = layer.scene3d;
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const sceneTime = sceneSecondsAt(scene, currentFrame, layer.inPoint, fps, evaluateNumber);
  const sceneFrame = Math.round(sceneTime * fps * 1000) / 1000;
  const byId = new Map(scene.nodes.map((n) => [n.id, n]));
  const selIndex = scene.nodes.findIndex((n) => n.id === (selectedId ?? scene.nodes[0]?.id));
  const sel = selIndex >= 0 ? scene.nodes[selIndex] : null;
  const segments = speedSegmentsFromTime(scene.time, fps);
  const currentSpeed = (() => {
    let sp = 1;
    for (const s of segments) if (s.frame <= currentFrame) sp = s.speed;
    return sp;
  })();

  const guard = (fn: () => void) => {
    try { fn(); setError(null); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  const cam = scene.camera;
  const camRow = (ch: keyof typeof cam, label: string, opts: { min?: number; max?: number; step?: number; precision?: number; suffix?: string } = {}) => (
    <PropRow key={ch} layerId={layer.id} label={label} prop={cam[ch]} path={`scene3d.camera.${ch}`} evalFrame={currentFrame} keyFrame={currentFrame} {...opts} />
  );

  return (
    <div className="text-slate-300">
      <div className="border-b border-[#13182370] px-3 py-3">
        <p className="text-[9.5px] text-slate-500 leading-tight">
          A real 3D scene (y-up, scene units), rendered with depth and anti-aliasing into a transparent frame. The layer's own Properties, Filters, Effects and Masks apply to that frame like footage.
        </p>
        {error && <p className="mt-1.5 text-[9.5px] text-rose-400 leading-tight">{error}</p>}
      </div>

      <div className="border-b border-[#13182370] px-3 py-3 space-y-1">
        <SectionTitle>Camera (orbit)</SectionTitle>
        {camRow('targetX', 'Target X', { step: 0.05 })}
        {camRow('targetY', 'Target Y', { step: 0.05 })}
        {camRow('targetZ', 'Target Z', { step: 0.05 })}
        {camRow('distance', 'Distance', { min: 0.01, step: 0.05 })}
        {camRow('azimuth', 'Azimuth', { step: 1, precision: 1, suffix: '°' })}
        {camRow('elevation', 'Elevation', { step: 1, precision: 1, suffix: '°' })}
        {camRow('roll', 'Roll', { step: 1, precision: 1, suffix: '°' })}
        {camRow('fov', 'Field of view', { min: 1, max: 170, step: 1, precision: 1, suffix: '°' })}
      </div>

      <div className="border-b border-[#13182370] px-3 py-3">
        <SectionTitle>Scene time</SectionTitle>
        <p className="text-[9.5px] text-slate-500 leading-tight mb-2">
          At the playhead: {sceneTime.toFixed(2)} s, {currentSpeed}x. Speed changes everything inside the scene (not the camera) from the playhead on.
        </p>
        <div className="grid grid-cols-5 gap-1 mb-1.5">
          {SPEEDS.map((sp) => (
            <button
              key={sp}
              onClick={() => guard(() => setScene3DSpeed(layer.id, [...segments.filter((s) => s.frame < currentFrame), { frame: currentFrame, speed: sp }]))}
              className={`px-1 py-1 rounded border text-[10.5px] transition-colors ${currentSpeed === sp ? 'border-accent-dim bg-accent/[0.10] text-accent-hover' : 'bg-[#11151f] border-[#1c2230] text-slate-300 hover:border-accent-dim'}`}
            >
              {sp === 0 ? 'Freeze' : `${sp}x`}
            </button>
          ))}
        </div>
        <button
          onClick={() => guard(() => setScene3DSpeed(layer.id, null))}
          disabled={!scene.time}
          className="w-full px-2 py-1 rounded border border-[#1c2230] bg-[#11151f] text-[10.5px] text-slate-300 hover:border-accent-dim disabled:opacity-40"
        >
          Reset to real time
        </button>
      </div>

      <Scene3DKitPanel layer={layer} sceneFrame={sceneFrame} selectedNode={sel} onSelectNode={setSelectedId} />

      <div className="border-b border-[#13182370] px-3 py-3">
        <SectionTitle>Nodes</SectionTitle>
        <div className="space-y-0.5 mb-2 max-h-[180px] overflow-y-auto">
          {scene.nodes.length === 0 && <p className="text-[10px] text-slate-500">No nodes yet.</p>}
          {scene.nodes.map((n) => (
            <div
              key={n.id}
              onClick={() => setSelectedId(n.id)}
              className={`flex items-center gap-1 px-1.5 py-1 rounded cursor-pointer text-[11px] ${sel?.id === n.id ? 'bg-accent/[0.10] text-accent-hover' : 'hover:bg-white/[0.03]'}`}
              style={{ paddingLeft: 6 + depthOf(n, byId) * 10 }}
            >
              <span className="truncate flex-1">{n.name}</span>
              <span className="text-[9.5px] text-slate-500">{n.mesh?.kind ?? 'group'}</span>
              <button onClick={(e) => { e.stopPropagation(); guard(() => updateScene3DNode(layer.id, n.id, { visible: !n.visible })); }} className="p-0.5 text-slate-500 hover:text-slate-300" title={n.visible ? 'Hide' : 'Show'}>
                {n.visible ? <Eye size={11} /> : <EyeOff size={11} />}
              </button>
              <button onClick={(e) => { e.stopPropagation(); guard(() => removeScene3DNode(layer.id, n.id)); }} className="p-0.5 text-slate-500 hover:text-rose-400" title="Remove (with its children)">
                <Trash2 size={11} />
              </button>
            </div>
          ))}
        </div>
        <div className="grid grid-cols-4 gap-1">
          {ADDABLE.map((a) => (
            <button
              key={a.kind}
              onClick={() => guard(() => {
                const id = addScene3DNode(layer.id, a.kind === 'group' ? { parentId: sel?.id ?? null } : { mesh: { kind: a.kind }, position: a.kind === 'plane' ? [0, 0, 0] : [0, 0.5, 0] });
                setSelectedId(id);
              })}
              className="px-1 py-1 rounded border border-[#1c2230] bg-[#11151f] text-[10px] text-slate-300 hover:border-accent-dim"
              title={a.kind === 'group' ? 'Empty group / joint (under the selected node)' : `Add a ${a.label.toLowerCase()}`}
            >
              + {a.label}
            </button>
          ))}
        </div>
      </div>

      {sel && (
        <div className="border-b border-[#13182370] px-3 py-3 space-y-1">
          <SectionTitle>{sel.name}</SectionTitle>
          {(['positionX', 'positionY', 'positionZ'] as const).map((ch, k) => (
            <PropRow key={ch} layerId={layer.id} label={`Position ${'XYZ'[k]}`} prop={sel.transform[ch]} path={`scene3d.nodes.${selIndex}.transform.${ch}`} evalFrame={sceneFrame} keyFrame={sceneFrame} step={0.05} />
          ))}
          {(['rotationX', 'rotationY', 'rotationZ'] as const).map((ch, k) => (
            <PropRow key={ch} layerId={layer.id} label={`Rotation ${'XYZ'[k]}`} prop={sel.transform[ch]} path={`scene3d.nodes.${selIndex}.transform.${ch}`} evalFrame={sceneFrame} keyFrame={sceneFrame} step={1} precision={1} suffix="°" />
          ))}
          <PropRow layerId={layer.id} label="Scale" prop={sel.transform.scale} path={`scene3d.nodes.${selIndex}.transform.scale`} evalFrame={sceneFrame} keyFrame={sceneFrame} step={0.01} />
          {sel.material && (
            <>
              <div className="flex items-center gap-2 pt-1">
                <span className="text-[10px] text-slate-500 w-[64px]">Colour</span>
                <input
                  type="color"
                  value={toHex(sel.material.baseColor)}
                  onChange={(e) => guard(() => updateScene3DNode(layer.id, sel.id, { material: { baseColor: e.target.value } }))}
                  className="w-8 h-5 bg-transparent border border-[#1c2230] rounded cursor-pointer"
                />
                {sel.mesh && isCurvedPrimitive(sel.mesh.kind) && (
                  <label className="ml-auto flex items-center gap-1 text-[10px] text-slate-400">
                    <input type="checkbox" checked={sel.smooth === true} onChange={(e) => guard(() => updateScene3DNode(layer.id, sel.id, { smooth: e.target.checked }))} />
                    Smooth
                  </label>
                )}
              </div>
              <div>
                <div className="flex justify-between text-[9.5px] text-slate-500"><span>Shading</span><span>{Math.round(sel.material.shading * 100)}%</span></div>
                <input type="range" min={0} max={100} value={Math.round(sel.material.shading * 100)} onChange={(e) => guard(() => updateScene3DNode(layer.id, sel.id, { material: { shading: +e.target.value / 100 } }))} className="w-full accent-[#f7b500]" />
              </div>
              <PropRow layerId={layer.id} label="Opacity" prop={sel.material.opacity} path={`scene3d.nodes.${selIndex}.material.opacity`} evalFrame={sceneFrame} keyFrame={sceneFrame} min={0} max={1} />
              <PropRow layerId={layer.id} label="Emissive" prop={sel.material.emissiveIntensity} path={`scene3d.nodes.${selIndex}.material.emissiveIntensity`} evalFrame={sceneFrame} keyFrame={sceneFrame} min={0} step={0.05} />
            </>
          )}
          {sel.mesh?.kind === 'depthPlane' && <DepthPlaneControls layerId={layer.id} node={sel} guard={guard} />}
        </div>
      )}

      <div className="px-3 py-3 space-y-1.5">
        <SectionTitle>Lights</SectionTitle>
        {scene.lights.map((l, i) => (
          <div key={l.id} className="space-y-0.5">
            <div className="flex items-center gap-1.5 text-[11px]">
              <button onClick={() => guard(() => updateScene3DLight(layer.id, l.id, { enabled: !l.enabled }))} className="p-0.5 text-slate-400 hover:text-slate-200" title={l.enabled ? 'Turn off' : 'Turn on'}>
                {l.enabled ? <Lightbulb size={11} /> : <LightbulbOff size={11} />}
              </button>
              <span className="flex-1 truncate">{l.name}</span>
              <span className="text-[9.5px] text-slate-500">{l.kind}</span>
              <input
                type="color"
                value={toHex(l.color)}
                onChange={(e) => guard(() => updateScene3DLight(layer.id, l.id, { color: e.target.value }))}
                className="w-6 h-4 bg-transparent border border-[#1c2230] rounded cursor-pointer"
              />
            </div>
            <PropRow layerId={layer.id} label="Intensity" prop={l.intensity} path={`scene3d.lights.${i}.intensity`} evalFrame={sceneFrame} keyFrame={sceneFrame} min={0} step={0.05} />
          </div>
        ))}
      </div>
    </div>
  );
}
