// Scene3D load sanitizer (B94): rebuilds a scene from untrusted JSON (a saved project, an imported .ffx, an
// agent's import_project) so a corrupt or hand-edited payload can never crash resolve or the renderer. Every
// field is type-checked and range-clamped; unknown fields are dropped; bad meshes / patterns are removed
// (the node survives as a group); duplicate or invalid ids are renamed; dangling parents and parent cycles
// become roots; keyframes keep only finite frames and values. A valid scene round-trips unchanged. Pure.

import type { AnimatableProperty, InterpolationType, Keyframe } from '../types';
import type { Vec3 } from '../mat4';
import { normalizeMeshSource } from './meshes';
import { SCENE3D_FOV_MAX, SCENE3D_FOV_MIN } from './camera';
import { createDefaultScene3D, makeCamera, parsePattern, parseTexture, SCENE3D_MAX_LIGHTS, SCENE3D_MAX_NODES } from './edit';
import type { Scene3D, Scene3DCamera, Scene3DEmitter, Scene3DLight, Scene3DMaterial, Scene3DNode, Scene3DNodeTransform } from './types';
import { SCENE3D_LIGHT_KINDS } from './types';
import { isEmitterKind, normalizeEmitterParams, normalizeTriggers, SCENE3D_EMITTER_DIRECTION, SCENE3D_MAX_EMITTERS } from './kit/emitters';
import { makeEmitter } from './kit/ops';

const ID_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;
const INTERPOLATIONS: readonly InterpolationType[] = ['linear', 'bezier', 'hold', 'spring'];

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function fin(v: unknown, def: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : def;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function vec2(v: unknown, def: [number, number]): [number, number] {
  return Array.isArray(v) && v.length >= 2 && typeof v[0] === 'number' && typeof v[1] === 'number' && Number.isFinite(v[0]) && Number.isFinite(v[1]) ? [v[0], v[1]] : def;
}

function color(v: unknown, def: Vec3): Vec3 {
  if (Array.isArray(v) && v.length >= 3 && v.slice(0, 3).every((x) => typeof x === 'number' && Number.isFinite(x))) {
    return [clamp(v[0], 0, 1), clamp(v[1], 0, 1), clamp(v[2], 0, 1)];
  }
  return def;
}

function keyframe(raw: unknown): Keyframe | null {
  if (!isObj(raw) || typeof raw.frame !== 'number' || !Number.isFinite(raw.frame) || typeof raw.value !== 'number' || !Number.isFinite(raw.value)) return null;
  const k: Keyframe = {
    frame: raw.frame,
    value: raw.value,
    interpolation: INTERPOLATIONS.includes(raw.interpolation as InterpolationType) ? (raw.interpolation as InterpolationType) : 'linear',
    handleIn: vec2(raw.handleIn, [0, 0]),
    handleOut: vec2(raw.handleOut, [0, 0]),
  };
  if (raw.tangentMode === 'continuous' || raw.tangentMode === 'broken') k.tangentMode = raw.tangentMode;
  if (typeof raw.easing === 'string') k.easing = raw.easing as Keyframe['easing'];
  return k;
}

/** A number AnimatableProperty from a saved value (or a bare number), clamping static and keyed values. */
export function sanitizeSceneProp(raw: unknown, id: string, name: string, def: number, lo = -Infinity, hi = Infinity): AnimatableProperty {
  if (typeof raw === 'number' && Number.isFinite(raw)) return { id, name, valueType: 'number', defaultValue: clamp(raw, lo, hi), keyframes: [] };
  if (!isObj(raw)) return { id, name, valueType: 'number', defaultValue: def, keyframes: [] };
  const keyframes = (Array.isArray(raw.keyframes) ? raw.keyframes : [])
    .map(keyframe)
    .filter((k): k is Keyframe => k !== null)
    .map((k) => ({ ...k, value: clamp(k.value as number, lo, hi) }))
    .sort((a, b) => a.frame - b.frame);
  return {
    id: typeof raw.id === 'string' && raw.id ? raw.id : id,
    name: typeof raw.name === 'string' && raw.name ? raw.name : name,
    valueType: 'number',
    defaultValue: clamp(fin(raw.defaultValue, def), lo, hi),
    keyframes,
  };
}

function transform(raw: unknown, owner: string): Scene3DNodeTransform {
  const r = isObj(raw) ? raw : {};
  const p = (ch: string, name: string, def: number) => sanitizeSceneProp(r[ch], `s3d.${owner}.${ch}`, name, def);
  const t: Scene3DNodeTransform = {
    positionX: p('positionX', 'Position X', 0), positionY: p('positionY', 'Position Y', 0), positionZ: p('positionZ', 'Position Z', 0),
    rotationX: p('rotationX', 'Rotation X', 0), rotationY: p('rotationY', 'Rotation Y', 0), rotationZ: p('rotationZ', 'Rotation Z', 0),
    scale: p('scale', 'Scale', 1),
  };
  for (const [ch, name] of [['scaleX', 'Scale X'], ['scaleY', 'Scale Y'], ['scaleZ', 'Scale Z']] as const) {
    if (r[ch] !== undefined) t[ch] = p(ch, name, 1);
  }
  return t;
}

function material(raw: unknown, owner: string): Scene3DMaterial {
  const r = isObj(raw) ? raw : {};
  const m: Scene3DMaterial = {
    baseColor: color(r.baseColor, [0.8, 0.8, 0.8]),
    shading: clamp(fin(r.shading, 1), 0, 1),
    emissiveColor: color(r.emissiveColor, [1, 1, 1]),
    emissiveIntensity: sanitizeSceneProp(r.emissiveIntensity, `s3d.${owner}.emissiveIntensity`, 'Emissive', 0, 0),
    opacity: sanitizeSceneProp(r.opacity, `s3d.${owner}.opacity`, 'Opacity', 1, 0, 1),
  };
  if (r.pattern !== undefined) {
    try { m.pattern = parsePattern(r.pattern); } catch { /* drop a bad pattern */ }
  }
  if (r.texture !== undefined) {
    try { m.texture = parseTexture(r.texture); } catch { /* drop a bad texture reference */ }
  }
  return m;
}

function camera(raw: unknown): Scene3DCamera {
  const r = isObj(raw) ? raw : {};
  const d = makeCamera();
  const p = (ch: keyof Scene3DCamera, lo?: number, hi?: number) => sanitizeSceneProp(r[ch], d[ch].id, d[ch].name, d[ch].defaultValue as number, lo, hi);
  return {
    targetX: p('targetX'), targetY: p('targetY'), targetZ: p('targetZ'),
    distance: p('distance', 1e-3),
    azimuth: p('azimuth'), elevation: p('elevation'), roll: p('roll'),
    fov: p('fov', SCENE3D_FOV_MIN, SCENE3D_FOV_MAX),
  };
}

/** Rebuild a Scene3D from untrusted JSON. A non-object becomes the empty preset (lights + camera). */
export function sanitizeScene3D(raw: unknown): Scene3D {
  if (!isObj(raw)) return createDefaultScene3D('empty');
  const used = new Set<string>();
  const claim = (id: unknown, stem: string): string => {
    let out = typeof id === 'string' && ID_RE.test(id) && !used.has(id) ? id : '';
    for (let i = 1; !out; i++) if (!used.has(`${stem}-${i}`)) out = `${stem}-${i}`;
    used.add(out);
    return out;
  };

  const rawNodes = (Array.isArray(raw.nodes) ? raw.nodes : []).filter(isObj).slice(0, SCENE3D_MAX_NODES);
  const idMap = new Map<string, string>();
  const nodes: Scene3DNode[] = rawNodes.map((rn) => {
    const id = claim(rn.id, 'node');
    if (typeof rn.id === 'string' && !idMap.has(rn.id)) idMap.set(rn.id, id);
    const node: Scene3DNode = {
      id,
      name: typeof rn.name === 'string' && rn.name.trim() ? rn.name : id,
      parentId: typeof rn.parentId === 'string' ? rn.parentId : null,
      visible: rn.visible !== false,
      transform: transform(rn.transform, id),
    };
    if (rn.mesh !== undefined && rn.mesh !== null) {
      try {
        node.mesh = normalizeMeshSource(rn.mesh);
        node.material = material(rn.material, id);
        if (rn.smooth === true) node.smooth = true;
      } catch { /* an invalid mesh: keep the node as a group */ }
    }
    return node;
  });
  // Parents: remap renamed ids, drop dangling ones, break cycles (walk up; a revisit closes a loop).
  const ids = new Set(nodes.map((n) => n.id));
  for (const n of nodes) {
    const mapped = n.parentId !== null ? idMap.get(n.parentId) ?? n.parentId : null;
    n.parentId = mapped && ids.has(mapped) && mapped !== n.id ? mapped : null;
  }
  const byId = new Map(nodes.map((n) => [n.id, n]));
  for (const n of nodes) {
    const seen = new Set<string>([n.id]);
    let p = n.parentId;
    while (p) {
      if (seen.has(p)) { n.parentId = null; break; }
      seen.add(p);
      p = byId.get(p)?.parentId ?? null;
    }
  }

  const lights: Scene3DLight[] = [];
  for (const rl of (Array.isArray(raw.lights) ? raw.lights : []).filter(isObj)) {
    if (lights.length >= SCENE3D_MAX_LIGHTS) break;
    if (!SCENE3D_LIGHT_KINDS.includes(rl.kind as Scene3DLight['kind'])) continue;
    const kind = rl.kind as Scene3DLight['kind'];
    const id = claim(rl.id, kind);
    const l: Scene3DLight = {
      id,
      name: typeof rl.name === 'string' && rl.name.trim() ? rl.name : id,
      kind,
      enabled: rl.enabled !== false,
      color: color(rl.color, [1, 1, 1]),
      intensity: sanitizeSceneProp(rl.intensity, `s3d.${id}.intensity`, 'Intensity', 1, 0),
    };
    if (kind === 'directional' || kind === 'rim') {
      l.azimuth = fin(rl.azimuth, kind === 'rim' ? 200 : 40);
      l.elevation = clamp(fin(rl.elevation, kind === 'rim' ? 20 : 50), -90, 90);
      if (kind === 'rim') l.power = clamp(fin(rl.power, 2), 0.25, 16);
    } else if (kind === 'point') {
      const pos = Array.isArray(rl.position) && rl.position.length >= 3 ? rl.position : [];
      l.position = [fin(pos[0], 0), fin(pos[1], 1), fin(pos[2], 0)];
      l.range = Math.max(1e-3, fin(rl.range, 5));
      const attach = typeof rl.nodeId === 'string' ? idMap.get(rl.nodeId) ?? rl.nodeId : undefined;
      if (attach && ids.has(attach)) l.nodeId = attach;
    }
    lights.push(l);
  }

  // B96 emitters: kind-checked, params clamped (bad values -> defaults), triggers cleaned, attachment remapped.
  const emitters: Scene3DEmitter[] = [];
  for (const re of (Array.isArray(raw.emitters) ? raw.emitters : []).filter(isObj)) {
    if (emitters.length >= SCENE3D_MAX_EMITTERS) break;
    if (!isEmitterKind(re.kind)) continue;
    const kind = re.kind;
    const id = claim(re.id, kind);
    const pos = Array.isArray(re.position) && re.position.length >= 3 ? re.position : [];
    const dirRaw = Array.isArray(re.direction) && re.direction.length >= 3 ? re.direction : [];
    let dir: Vec3 = [fin(dirRaw[0], NaN), fin(dirRaw[1], NaN), fin(dirRaw[2], NaN)];
    if (!dir.every(Number.isFinite) || Math.hypot(dir[0], dir[1], dir[2]) < 1e-9) dir = [...SCENE3D_EMITTER_DIRECTION[kind]] as Vec3;
    const attach = typeof re.nodeId === 'string' ? idMap.get(re.nodeId) ?? re.nodeId : undefined;
    emitters.push(makeEmitter({
      id,
      name: typeof re.name === 'string' && re.name.trim() ? re.name : id,
      kind,
      enabled: re.enabled !== false,
      nodeId: attach && ids.has(attach) ? attach : undefined,
      position: [fin(pos[0], 0), fin(pos[1], 0), fin(pos[2], 0)],
      direction: dir,
      triggers: normalizeTriggers(re.triggers, false),
      seed: typeof re.seed === 'number' && Number.isFinite(re.seed) ? Math.round(re.seed) >>> 0 : 1,
      params: normalizeEmitterParams(kind, re.params, undefined, false) as unknown as Record<string, unknown>,
    }));
  }

  const scene: Scene3D = { version: 1, nodes, lights, camera: camera(raw.camera) };
  if (raw.time !== undefined && raw.time !== null) scene.time = sanitizeSceneProp(raw.time, 's3d.scene.time', 'Scene Time', 0);
  if (emitters.length) scene.emitters = emitters;
  return scene;
}
