// Scene3D authoring (B94): the default scene, agent / Inspector spec normalizers and the pure edit operations
// the store wraps in undoable commands. Every op returns a NEW scene (inputs are never mutated) and throws a
// readable Error (naming the valid ids / ranges) on a bad request, so the agent gets a useful message.

import type { AnimatableProperty, Keyframe } from '../types';
import type { Vec3 } from '../mat4';
import { normalizeMeshSource, SCENE3D_MESH_DEFAULTS } from './meshes';
import { SCENE3D_FOV_MAX, SCENE3D_FOV_MIN } from './camera';
import type {
  Scene3D, Scene3DCamera, Scene3DLight, Scene3DLightKind, Scene3DMaterial, Scene3DMeshSource, Scene3DNode, Scene3DNodeTransform, Scene3DPattern,
  Scene3DTexture,
} from './types';
import { SCENE3D_LIGHT_KINDS } from './types';

/** Node + light budget per scene (B95 draws one call per node). */
export const SCENE3D_MAX_NODES = 512;
/** Lights per scene (the B95 shader's light array). */
export const SCENE3D_MAX_LIGHTS = 8;

const ID_RE = /^[A-Za-z_][A-Za-z0-9_-]{0,63}$/;

// ---------------------------------------------------------------------------------------------
// Properties + defaults
// ---------------------------------------------------------------------------------------------

/** A static number AnimatableProperty with a deterministic id (`s3d.<owner>.<channel>`). */
export function sceneProp(owner: string, channel: string, name: string, value: number): AnimatableProperty {
  return { id: `s3d.${owner}.${channel}`, name, valueType: 'number', defaultValue: value, keyframes: [] };
}

const NODE_CHANNELS = {
  positionX: 'Position X', positionY: 'Position Y', positionZ: 'Position Z',
  rotationX: 'Rotation X', rotationY: 'Rotation Y', rotationZ: 'Rotation Z',
  scale: 'Scale', scaleX: 'Scale X', scaleY: 'Scale Y', scaleZ: 'Scale Z',
} as const;
type NodeChannel = keyof typeof NODE_CHANNELS;
const OPTIONAL_NODE_CHANNELS: readonly NodeChannel[] = ['scaleX', 'scaleY', 'scaleZ'];

const CAMERA_CHANNELS = {
  targetX: 'Target X', targetY: 'Target Y', targetZ: 'Target Z', distance: 'Distance',
  azimuth: 'Azimuth', elevation: 'Elevation', roll: 'Roll', fov: 'Field of View',
} as const;

export function makeNodeTransform(owner: string, position: Vec3 = [0, 0, 0], rotation: Vec3 = [0, 0, 0], scale: number | Vec3 = 1): Scene3DNodeTransform {
  const t: Scene3DNodeTransform = {
    positionX: sceneProp(owner, 'positionX', NODE_CHANNELS.positionX, position[0]),
    positionY: sceneProp(owner, 'positionY', NODE_CHANNELS.positionY, position[1]),
    positionZ: sceneProp(owner, 'positionZ', NODE_CHANNELS.positionZ, position[2]),
    rotationX: sceneProp(owner, 'rotationX', NODE_CHANNELS.rotationX, rotation[0]),
    rotationY: sceneProp(owner, 'rotationY', NODE_CHANNELS.rotationY, rotation[1]),
    rotationZ: sceneProp(owner, 'rotationZ', NODE_CHANNELS.rotationZ, rotation[2]),
    scale: sceneProp(owner, 'scale', NODE_CHANNELS.scale, typeof scale === 'number' ? scale : 1),
  };
  if (typeof scale !== 'number') {
    t.scaleX = sceneProp(owner, 'scaleX', NODE_CHANNELS.scaleX, scale[0]);
    t.scaleY = sceneProp(owner, 'scaleY', NODE_CHANNELS.scaleY, scale[1]);
    t.scaleZ = sceneProp(owner, 'scaleZ', NODE_CHANNELS.scaleZ, scale[2]);
  }
  return t;
}

export function makeMaterial(owner: string, baseColor: Vec3 = [0.8, 0.8, 0.8]): Scene3DMaterial {
  return {
    baseColor,
    shading: 1,
    emissiveColor: [1, 1, 1],
    emissiveIntensity: sceneProp(owner, 'emissiveIntensity', 'Emissive', 0),
    opacity: sceneProp(owner, 'opacity', 'Opacity', 1),
  };
}

export function makeCamera(p: { target?: Vec3; distance?: number; azimuth?: number; elevation?: number; roll?: number; fov?: number } = {}): Scene3DCamera {
  const t = p.target ?? [0, 0.6, 0];
  return {
    targetX: sceneProp('camera', 'targetX', CAMERA_CHANNELS.targetX, t[0]),
    targetY: sceneProp('camera', 'targetY', CAMERA_CHANNELS.targetY, t[1]),
    targetZ: sceneProp('camera', 'targetZ', CAMERA_CHANNELS.targetZ, t[2]),
    distance: sceneProp('camera', 'distance', CAMERA_CHANNELS.distance, p.distance ?? 6),
    azimuth: sceneProp('camera', 'azimuth', CAMERA_CHANNELS.azimuth, p.azimuth ?? 25),
    elevation: sceneProp('camera', 'elevation', CAMERA_CHANNELS.elevation, p.elevation ?? 15),
    roll: sceneProp('camera', 'roll', CAMERA_CHANNELS.roll, p.roll ?? 0),
    fov: sceneProp('camera', 'fov', CAMERA_CHANNELS.fov, p.fov ?? 35),
  };
}

const LIGHT_DEFAULTS: { [K in Scene3DLightKind]: Omit<Scene3DLight, 'id' | 'name' | 'intensity' | 'enabled'> & { intensity: number } } = {
  ambient: { kind: 'ambient', color: [0.62, 0.68, 0.8], intensity: 0.35 },
  directional: { kind: 'directional', color: [1, 0.96, 0.9], intensity: 1, azimuth: 40, elevation: 50 },
  rim: { kind: 'rim', color: [0.65, 0.8, 1], intensity: 0.8, azimuth: 200, elevation: 20, power: 2 },
  point: { kind: 'point', color: [1, 0.85, 0.6], intensity: 1, position: [0, 1, 0], range: 5 },
};

function makeLight(id: string, name: string, kind: Scene3DLightKind): Scene3DLight {
  const { intensity, ...rest } = LIGHT_DEFAULTS[kind];
  return { id, name, enabled: true, ...structuredCloneish(rest), intensity: sceneProp(id, 'intensity', 'Intensity', intensity) };
}

function structuredCloneish<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

/**
 * A new scene. 'default': a grey ground plane, a gold cube and the classic three lights (ambient, a warm key
 * from the upper right front, a cool rim from behind) under an orbit camera 6 units out. 'empty': lights +
 * camera, no meshes.
 */
export function createDefaultScene3D(preset: 'default' | 'empty' = 'default'): Scene3D {
  const lights = [makeLight('ambient', 'Ambient', 'ambient'), makeLight('key', 'Key', 'directional'), makeLight('rim', 'Rim', 'rim')];
  const nodes: Scene3DNode[] = preset === 'empty' ? [] : [
    { id: 'ground', name: 'Ground', parentId: null, visible: true, transform: makeNodeTransform('ground'), mesh: { ...SCENE3D_MESH_DEFAULTS.plane }, material: makeMaterial('ground', [0.16, 0.17, 0.2]) },
    { id: 'cube', name: 'Cube', parentId: null, visible: true, transform: makeNodeTransform('cube', [0, 0.6, 0], [0, 30, 0]), mesh: { kind: 'box', width: 1.2, height: 1.2, depth: 1.2 }, material: makeMaterial('cube', [0.85, 0.65, 0.13]) },
  ];
  return { version: 1, nodes, lights, camera: makeCamera() };
}

// ---------------------------------------------------------------------------------------------
// Spec parsing
// ---------------------------------------------------------------------------------------------

export type Scene3DColorInput = string | [number, number, number];

/** '#rgb' / '#rrggbb' or [r, g, b] in 0..1 -> rgb 0..1. */
export function parseSceneColor(v: unknown, label: string): Vec3 {
  if (typeof v === 'string') {
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v.trim());
    if (m) {
      const h = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
      return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
    }
  } else if (Array.isArray(v) && v.length >= 3 && v.slice(0, 3).every((x) => typeof x === 'number' && Number.isFinite(x))) {
    return [Math.min(1, Math.max(0, v[0])), Math.min(1, Math.max(0, v[1])), Math.min(1, Math.max(0, v[2]))];
  }
  throw new Error(`${label} must be a hex colour like "#d9a521" or [r, g, b] in 0..1`);
}

function finite(v: unknown, label: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${label} must be a finite number`);
  return v;
}

function vec3(v: unknown, label: string): Vec3 {
  if (!Array.isArray(v) || v.length !== 3) throw new Error(`${label} must be [x, y, z]`);
  return [finite(v[0], `${label}[0]`), finite(v[1], `${label}[1]`), finite(v[2], `${label}[2]`)];
}

export interface Scene3DPatternSpec { kind: 'check' | 'plaid' | 'stripe'; color: Scene3DColorInput; color2?: Scene3DColorInput; scale?: number; axis?: 'x' | 'y' | 'z'; width?: number }
export interface Scene3DMaterialSpec {
  baseColor?: Scene3DColorInput;
  pattern?: Scene3DPatternSpec | null;
  shading?: number;
  emissiveColor?: Scene3DColorInput;
  emissiveIntensity?: number;
  opacity?: number;
  /** B100: a picture on a mesh with UVs (depth plane, plane): { kind: "image", assetId } or { kind: "video", layerId }
   *  (a video layer of the same composition); null removes it. */
  texture?: Scene3DTexture | null;
}
export interface Scene3DNodeSpec {
  id?: string;
  name?: string;
  parentId?: string | null;
  /** { kind, ...params } (missing params from the kind's defaults); null on update = make it an empty group node. */
  mesh?: Record<string, unknown> | null;
  material?: Scene3DMaterialSpec;
  position?: [number, number, number];
  /** Degrees, applied X then Y then Z. */
  rotation?: [number, number, number];
  /** Uniform, or [x, y, z]. */
  scale?: number | [number, number, number];
  smooth?: boolean;
  visible?: boolean;
}
export interface Scene3DLightSpec {
  id?: string;
  name?: string;
  kind?: Scene3DLightKind;
  enabled?: boolean;
  color?: Scene3DColorInput;
  intensity?: number;
  azimuth?: number;
  elevation?: number;
  power?: number;
  position?: [number, number, number];
  /** Attach a point light to a node (null detaches). */
  nodeId?: string | null;
  range?: number;
}
export interface Scene3DCameraSpec {
  target?: [number, number, number];
  distance?: number;
  azimuth?: number;
  elevation?: number;
  roll?: number;
  fov?: number;
}
export interface Scene3DSpeedSegment { frame: number; speed: number }

export function parsePattern(raw: unknown): Scene3DPattern {
  if (typeof raw !== 'object' || raw === null) throw new Error('pattern must be { kind: "check" | "plaid" | "stripe", color, scale? }');
  const r = raw as Record<string, unknown>;
  if (r.kind !== 'check' && r.kind !== 'plaid' && r.kind !== 'stripe') throw new Error('pattern kind must be check, plaid or stripe');
  const scale = r.scale === undefined ? 0.25 : finite(r.scale, 'pattern scale');
  if (scale <= 0) throw new Error('pattern scale must be > 0');
  if (r.axis !== undefined && r.axis !== 'x' && r.axis !== 'y' && r.axis !== 'z') throw new Error('pattern axis must be x, y or z');
  const width = r.width === undefined ? undefined : Math.min(1, Math.max(0, finite(r.width, 'pattern width')));
  return {
    kind: r.kind,
    color: parseSceneColor(r.color, 'pattern color'),
    ...(r.color2 !== undefined ? { color2: parseSceneColor(r.color2, 'pattern color2') } : {}),
    scale,
    ...(r.axis !== undefined ? { axis: r.axis as 'x' | 'y' | 'z' } : {}),
    ...(width !== undefined ? { width } : {}),
  };
}

/** B100: a material texture reference from an agent spec or a saved value (throws a readable Error). */
export function parseTexture(raw: unknown): Scene3DTexture {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new Error('texture must be { kind: "image", assetId } or { kind: "video", layerId }');
  const r = raw as Record<string, unknown>;
  const str = (v: unknown, label: string): string => {
    if (typeof v !== 'string' || !v.trim()) throw new Error(`texture ${label} must be a non-empty string`);
    return v.trim().slice(0, 128);
  };
  if (r.kind === 'image') return { kind: 'image', assetId: str(r.assetId, 'assetId') };
  if (r.kind === 'video') return { kind: 'video', layerId: str(r.layerId, 'layerId') };
  throw new Error('texture kind must be image or video');
}

function setStatic(prop: AnimatableProperty, value: number, label: string, keyPath: string): AnimatableProperty {
  if (prop.keyframes.length > 0) throw new Error(`${label} is keyframed: change its keys with editor.setKeyframes (path "${keyPath}")`);
  return { ...prop, defaultValue: value };
}

function applyMaterialSpec(owner: string, base: Scene3DMaterial, spec: Scene3DMaterialSpec, keyPrefix: string): Scene3DMaterial {
  const m: Scene3DMaterial = { ...base };
  if (spec.baseColor !== undefined) m.baseColor = parseSceneColor(spec.baseColor, 'baseColor');
  if (spec.pattern === null) delete m.pattern;
  else if (spec.pattern !== undefined) m.pattern = parsePattern(spec.pattern);
  if (spec.shading !== undefined) m.shading = Math.min(1, Math.max(0, finite(spec.shading, 'shading')));
  if (spec.emissiveColor !== undefined) m.emissiveColor = parseSceneColor(spec.emissiveColor, 'emissiveColor');
  if (spec.emissiveIntensity !== undefined) m.emissiveIntensity = setStatic(m.emissiveIntensity, Math.max(0, finite(spec.emissiveIntensity, 'emissiveIntensity')), `emissiveIntensity of "${owner}"`, `${keyPrefix}.material.emissiveIntensity`);
  if (spec.opacity !== undefined) m.opacity = setStatic(m.opacity, Math.min(1, Math.max(0, finite(spec.opacity, 'opacity'))), `opacity of "${owner}"`, `${keyPrefix}.material.opacity`);
  if (spec.texture === null) delete m.texture;
  else if (spec.texture !== undefined) m.texture = parseTexture(spec.texture);
  return m;
}

function allIds(scene: Scene3D): Set<string> {
  return new Set([...scene.nodes.map((n) => n.id), ...scene.lights.map((l) => l.id), ...(scene.emitters ?? []).map((e) => e.id)]);
}

/** B96: every id used in the scene (nodes, lights and emitters share one namespace). */
export function scene3dIds(scene: Scene3D): Set<string> {
  return allIds(scene);
}

/** B96: the first `<stem>-<n>` id not used in the scene. */
export function freshScene3DId(scene: Scene3D, stem: string): string {
  return freshId(scene, stem);
}

/** B96: a new id (letters / digits / _ / -, a letter first) not used in the scene, or throws. */
export function checkNewScene3DId(scene: Scene3D, id: unknown): string {
  return checkNewId(scene, id);
}

function freshId(scene: Scene3D, stem: string): string {
  const used = allIds(scene);
  for (let i = 1; ; i++) {
    const id = `${stem}-${i}`;
    if (!used.has(id)) return id;
  }
}

function checkNewId(scene: Scene3D, id: unknown): string {
  if (typeof id !== 'string' || !ID_RE.test(id)) throw new Error(`id must start with a letter or _ and use letters, digits, _ or - (max 64), got ${JSON.stringify(id)}`);
  if (allIds(scene).has(id)) throw new Error(`id "${id}" is already used in this scene`);
  return id;
}

function titleFromId(id: string): string {
  const s = id.replace(/[-_]+/g, ' ').trim();
  return s.charAt(0).toUpperCase() + s.slice(1);
}

function nodeIndex(scene: Scene3D, nodeId: string): number {
  const i = scene.nodes.findIndex((n) => n.id === nodeId);
  if (i < 0) throw new Error(`no node "${nodeId}" in this scene (nodes: ${scene.nodes.map((n) => n.id).join(', ') || 'none'})`);
  return i;
}

function lightIndex(scene: Scene3D, lightId: string): number {
  const i = scene.lights.findIndex((l) => l.id === lightId);
  if (i < 0) throw new Error(`no light "${lightId}" in this scene (lights: ${scene.lights.map((l) => l.id).join(', ') || 'none'})`);
  return i;
}

/** Ids of a node and everything under it. */
export function subtreeIds(scene: Scene3D, nodeId: string): string[] {
  const out = [nodeId];
  for (let k = 0; k < out.length; k++) {
    for (const n of scene.nodes) if (n.parentId === out[k] && !out.includes(n.id)) out.push(n.id);
  }
  return out;
}

function checkParent(scene: Scene3D, nodeId: string | null, parentId: unknown): string | null {
  if (parentId === null || parentId === undefined) return null;
  if (typeof parentId !== 'string') throw new Error('parentId must be a node id or null');
  nodeIndex(scene, parentId);
  if (nodeId && subtreeIds(scene, nodeId).includes(parentId)) throw new Error(`node "${nodeId}" cannot be parented to "${parentId}": that is the node itself or one of its children`);
  return parentId;
}

function applyTransformSpec(node: Scene3DNode, spec: Scene3DNodeSpec, keyPrefix: string): Scene3DNodeTransform {
  const t = { ...node.transform };
  const label = (ch: string) => `${ch} of node "${node.id}"`;
  if (spec.position !== undefined) {
    const p = vec3(spec.position, 'position');
    t.positionX = setStatic(t.positionX, p[0], label('positionX'), `${keyPrefix}.transform.positionX`);
    t.positionY = setStatic(t.positionY, p[1], label('positionY'), `${keyPrefix}.transform.positionY`);
    t.positionZ = setStatic(t.positionZ, p[2], label('positionZ'), `${keyPrefix}.transform.positionZ`);
  }
  if (spec.rotation !== undefined) {
    const r = vec3(spec.rotation, 'rotation');
    t.rotationX = setStatic(t.rotationX, r[0], label('rotationX'), `${keyPrefix}.transform.rotationX`);
    t.rotationY = setStatic(t.rotationY, r[1], label('rotationY'), `${keyPrefix}.transform.rotationY`);
    t.rotationZ = setStatic(t.rotationZ, r[2], label('rotationZ'), `${keyPrefix}.transform.rotationZ`);
  }
  if (spec.scale !== undefined) {
    if (typeof spec.scale === 'number') {
      t.scale = setStatic(t.scale, finite(spec.scale, 'scale'), label('scale'), `${keyPrefix}.transform.scale`);
      for (const ch of OPTIONAL_NODE_CHANNELS) if (t[ch]) t[ch] = setStatic(t[ch]!, 1, label(ch), `${keyPrefix}.transform.${ch}`);
    } else {
      const s = vec3(spec.scale, 'scale');
      t.scale = setStatic(t.scale, 1, label('scale'), `${keyPrefix}.transform.scale`);
      OPTIONAL_NODE_CHANNELS.forEach((ch, k) => {
        t[ch] = t[ch] ? setStatic(t[ch]!, s[k], label(ch), `${keyPrefix}.transform.${ch}`) : sceneProp(node.id, ch, NODE_CHANNELS[ch], s[k]);
      });
    }
  }
  return t;
}

function meshFromSpec(raw: Record<string, unknown>, current?: Scene3DMeshSource): Scene3DMeshSource {
  const kind = raw.kind ?? current?.kind;
  const base = current && current.kind === kind ? current : undefined;
  return normalizeMeshSource({ ...(base ?? {}), ...raw, kind });
}

// ---------------------------------------------------------------------------------------------
// Edit operations
// ---------------------------------------------------------------------------------------------

/** Add a node (a mesh, or an empty group / joint without `mesh`). */
export function addScene3DNode(scene: Scene3D, spec: Scene3DNodeSpec): { scene: Scene3D; nodeId: string } {
  if (scene.nodes.length >= SCENE3D_MAX_NODES) throw new Error(`a scene holds at most ${SCENE3D_MAX_NODES} nodes`);
  const mesh = spec.mesh ? meshFromSpec(spec.mesh) : undefined;
  const id = spec.id !== undefined ? checkNewId(scene, spec.id) : freshId(scene, mesh?.kind ?? 'group');
  const parentId = checkParent(scene, null, spec.parentId);
  const blank: Scene3DNode = { id, name: typeof spec.name === 'string' && spec.name.trim() ? spec.name.trim() : titleFromId(id), parentId, visible: spec.visible !== false, transform: makeNodeTransform(id) };
  const keyPrefix = `scene3d.nodes.${id}`;
  const node: Scene3DNode = { ...blank, transform: applyTransformSpec(blank, spec, keyPrefix) };
  if (mesh) {
    node.mesh = mesh;
    node.material = applyMaterialSpec(id, makeMaterial(id), spec.material ?? {}, keyPrefix);
    if (spec.smooth === true) node.smooth = true;
  } else if (spec.material) {
    throw new Error('a node without a mesh (a group) has no material: give it a mesh, or put the material on its children');
  }
  return { scene: { ...scene, nodes: [...scene.nodes, node] }, nodeId: id };
}

/** Patch a node: name, parent, mesh (null = make it a group), material, static transform values, smooth, visible. */
export function updateScene3DNode(scene: Scene3D, nodeId: string, patch: Scene3DNodeSpec): Scene3D {
  const i = nodeIndex(scene, nodeId);
  const old = scene.nodes[i];
  if (patch.id !== undefined && patch.id !== nodeId) throw new Error('a node id cannot change (remove the node and add it again)');
  const keyPrefix = `scene3d.nodes.${nodeId}`;
  const node: Scene3DNode = { ...old, transform: applyTransformSpec(old, patch, keyPrefix) };
  if (patch.name !== undefined) {
    if (typeof patch.name !== 'string' || !patch.name.trim()) throw new Error('name must be a non-empty string');
    node.name = patch.name.trim();
  }
  if (patch.parentId !== undefined) node.parentId = checkParent(scene, nodeId, patch.parentId);
  if (patch.visible !== undefined) node.visible = patch.visible !== false;
  if (patch.mesh === null) {
    delete node.mesh;
    delete node.material;
    delete node.smooth;
  } else if (patch.mesh !== undefined) {
    node.mesh = meshFromSpec(patch.mesh, old.mesh);
    if (!node.material) node.material = makeMaterial(nodeId);
  }
  if (patch.material !== undefined) {
    if (!node.mesh) throw new Error(`node "${nodeId}" has no mesh (it is a group): give it a mesh first`);
    node.material = applyMaterialSpec(nodeId, node.material ?? makeMaterial(nodeId), patch.material, keyPrefix);
  }
  if (patch.smooth !== undefined) {
    if (patch.smooth === true && node.mesh) node.smooth = true;
    else delete node.smooth;
  }
  const nodes = scene.nodes.slice();
  nodes[i] = node;
  return { ...scene, nodes };
}

/** Remove a node and everything under it; point lights and emitters (B96) attached to a removed node are
 *  detached (they stay, in world space). */
export function removeScene3DNode(scene: Scene3D, nodeId: string): { scene: Scene3D; removed: string[] } {
  nodeIndex(scene, nodeId);
  const removed = subtreeIds(scene, nodeId);
  const gone = new Set(removed);
  const lights = scene.lights.map((l) => {
    if (!l.nodeId || !gone.has(l.nodeId)) return l;
    const detached = { ...l };
    delete detached.nodeId;
    return detached;
  });
  const next: Scene3D = { ...scene, nodes: scene.nodes.filter((n) => !gone.has(n.id)), lights };
  if (scene.emitters) {
    next.emitters = scene.emitters.map((e) => {
      if (!e.nodeId || !gone.has(e.nodeId)) return e;
      const detached = { ...e };
      delete detached.nodeId;
      return detached;
    });
  }
  return { scene: next, removed };
}

function applyLightSpec(light: Scene3DLight, scene: Scene3D, spec: Scene3DLightSpec): Scene3DLight {
  const l: Scene3DLight = { ...light };
  const keyPath = `scene3d.lights.${light.id}.intensity`;
  if (spec.name !== undefined) {
    if (typeof spec.name !== 'string' || !spec.name.trim()) throw new Error('name must be a non-empty string');
    l.name = spec.name.trim();
  }
  if (spec.enabled !== undefined) l.enabled = spec.enabled !== false;
  if (spec.color !== undefined) l.color = parseSceneColor(spec.color, 'color');
  if (spec.intensity !== undefined) l.intensity = setStatic(l.intensity, Math.max(0, finite(spec.intensity, 'intensity')), `intensity of light "${light.id}"`, keyPath);
  const directed = l.kind === 'directional' || l.kind === 'rim';
  if (spec.azimuth !== undefined || spec.elevation !== undefined) {
    if (!directed) throw new Error(`azimuth / elevation are for directional and rim lights (light "${light.id}" is ${l.kind})`);
    if (spec.azimuth !== undefined) l.azimuth = finite(spec.azimuth, 'azimuth');
    if (spec.elevation !== undefined) l.elevation = Math.min(90, Math.max(-90, finite(spec.elevation, 'elevation')));
  }
  if (spec.power !== undefined) {
    if (l.kind !== 'rim') throw new Error(`power is for rim lights (light "${light.id}" is ${l.kind})`);
    l.power = Math.min(16, Math.max(0.25, finite(spec.power, 'power')));
  }
  if (spec.position !== undefined || spec.range !== undefined || spec.nodeId !== undefined) {
    if (l.kind !== 'point') throw new Error(`position / range / nodeId are for point lights (light "${light.id}" is ${l.kind})`);
    if (spec.position !== undefined) l.position = vec3(spec.position, 'position');
    if (spec.range !== undefined) {
      const r = finite(spec.range, 'range');
      if (r <= 0) throw new Error('range must be > 0');
      l.range = r;
    }
    if (spec.nodeId === null) delete l.nodeId;
    else if (spec.nodeId !== undefined) {
      if (typeof spec.nodeId !== 'string') throw new Error('nodeId must be a node id or null');
      nodeIndex(scene, spec.nodeId);
      l.nodeId = spec.nodeId;
    }
  }
  return l;
}

export function addScene3DLight(scene: Scene3D, spec: Scene3DLightSpec): { scene: Scene3D; lightId: string } {
  if (scene.lights.length >= SCENE3D_MAX_LIGHTS) throw new Error(`a scene holds at most ${SCENE3D_MAX_LIGHTS} lights`);
  if (!spec.kind || !SCENE3D_LIGHT_KINDS.includes(spec.kind)) throw new Error(`light kind must be one of ${SCENE3D_LIGHT_KINDS.join(', ')}`);
  const id = spec.id !== undefined ? checkNewId(scene, spec.id) : freshId(scene, spec.kind);
  const light = applyLightSpec(makeLight(id, titleFromId(id), spec.kind), scene, spec);
  return { scene: { ...scene, lights: [...scene.lights, light] }, lightId: id };
}

export function updateScene3DLight(scene: Scene3D, lightId: string, patch: Scene3DLightSpec): Scene3D {
  const i = lightIndex(scene, lightId);
  const old = scene.lights[i];
  if (patch.id !== undefined && patch.id !== lightId) throw new Error('a light id cannot change (remove the light and add it again)');
  if (patch.kind !== undefined && patch.kind !== old.kind) throw new Error(`a light's kind cannot change (light "${lightId}" is ${old.kind}): remove it and add a new one`);
  const lights = scene.lights.slice();
  lights[i] = applyLightSpec(old, scene, patch);
  return { ...scene, lights };
}

export function removeScene3DLight(scene: Scene3D, lightId: string): Scene3D {
  lightIndex(scene, lightId);
  return { ...scene, lights: scene.lights.filter((l) => l.id !== lightId) };
}

/** Static camera values (keyed channels refuse: change their keys with setKeyframes). */
export function setScene3DCamera(scene: Scene3D, patch: Scene3DCameraSpec): Scene3D {
  const c = { ...scene.camera };
  const label = (ch: string) => `camera ${ch}`;
  const path = (ch: string) => `scene3d.camera.${ch}`;
  if (patch.target !== undefined) {
    const t = vec3(patch.target, 'target');
    c.targetX = setStatic(c.targetX, t[0], label('targetX'), path('targetX'));
    c.targetY = setStatic(c.targetY, t[1], label('targetY'), path('targetY'));
    c.targetZ = setStatic(c.targetZ, t[2], label('targetZ'), path('targetZ'));
  }
  if (patch.distance !== undefined) {
    const d = finite(patch.distance, 'distance');
    if (d <= 0) throw new Error('distance must be > 0');
    c.distance = setStatic(c.distance, d, label('distance'), path('distance'));
  }
  if (patch.azimuth !== undefined) c.azimuth = setStatic(c.azimuth, finite(patch.azimuth, 'azimuth'), label('azimuth'), path('azimuth'));
  if (patch.elevation !== undefined) c.elevation = setStatic(c.elevation, finite(patch.elevation, 'elevation'), label('elevation'), path('elevation'));
  if (patch.roll !== undefined) c.roll = setStatic(c.roll, finite(patch.roll, 'roll'), label('roll'), path('roll'));
  if (patch.fov !== undefined) {
    const f = finite(patch.fov, 'fov');
    if (f < SCENE3D_FOV_MIN || f > SCENE3D_FOV_MAX) throw new Error(`fov must be ${SCENE3D_FOV_MIN}..${SCENE3D_FOV_MAX} degrees`);
    c.fov = setStatic(c.fov, f, label('fov'), path('fov'));
  }
  return { ...scene, camera: c };
}

// ---------------------------------------------------------------------------------------------
// Scene time (speed ramps)
// ---------------------------------------------------------------------------------------------

function linearKey(frame: number, value: number): Keyframe {
  return { frame, value, interpolation: 'linear', handleIn: [0, 0], handleOut: [0, 0] };
}

/**
 * The scene-time curve for constant-speed segments: each segment's `speed` (1 = real time, 0.25 = quarter
 * speed, 0 = freeze, negative = backwards) holds from its comp `frame` until the next segment; before the
 * first one the scene runs at 1x from 0 s at the in-point. Linear keys at the in-point, every segment start
 * inside the clip and the out-point (exact: time is piecewise linear). Returns undefined when every speed is
 * 1 (the identity clock: the time curve is removed).
 */
export function sceneTimeFromSpeed(segments: Scene3DSpeedSegment[], inPoint: number, outPoint: number, fps: number): AnimatableProperty | undefined {
  if (!Array.isArray(segments)) throw new Error('segments must be an array of { frame, speed }');
  const segs = segments.map((s, i) => {
    if (typeof s !== 'object' || s === null) throw new Error(`segment ${i} must be { frame, speed }`);
    const speed = finite(s.speed, `segment ${i} speed`);
    if (Math.abs(speed) > 64) throw new Error(`segment ${i} speed must be within -64..64`);
    return { frame: finite(s.frame, `segment ${i} frame`), speed };
  }).sort((a, b) => a.frame - b.frame);
  // A later duplicate frame wins.
  const byFrame = new Map<number, number>();
  for (const s of segs) byFrame.set(s.frame, s.speed);
  const sorted = [...byFrame.entries()].map(([frame, speed]) => ({ frame, speed })).sort((a, b) => a.frame - b.frame);
  const speedAt = (f: number) => {
    let sp = 1;
    for (const s of sorted) if (s.frame <= f) sp = s.speed;
    return sp;
  };
  const end = Math.max(outPoint, inPoint + 1);
  if (sorted.every((s) => s.speed === 1)) return undefined;
  const points = [...new Set([inPoint, ...sorted.map((s) => s.frame).filter((f) => f > inPoint && f < end), end])].sort((a, b) => a - b);
  const keys: Keyframe[] = [linearKey(points[0], 0)];
  let t = 0;
  for (let k = 0; k + 1 < points.length; k++) {
    t += (speedAt(points[k]) * (points[k + 1] - points[k])) / Math.max(1e-6, fps);
    keys.push(linearKey(points[k + 1], t));
  }
  return { id: 's3d.scene.time', name: 'Scene Time', valueType: 'number', defaultValue: 0, keyframes: keys };
}

/** Constant-speed segments read back from a time curve (each key -> the slope to the next key). */
export function speedSegmentsFromTime(time: AnimatableProperty | undefined, fps: number): Scene3DSpeedSegment[] {
  if (!time || time.keyframes.length < 2) return [];
  const out: Scene3DSpeedSegment[] = [];
  const ks = time.keyframes;
  for (let k = 0; k + 1 < ks.length; k++) {
    const df = ks[k + 1].frame - ks[k].frame;
    if (df <= 0) continue;
    const v0 = ks[k].value, v1 = ks[k + 1].value;
    if (typeof v0 !== 'number' || typeof v1 !== 'number') continue;
    const speed = Math.round(((v1 - v0) * fps / df) * 1e6) / 1e6;
    if (out.length === 0 ? speed !== 1 : out[out.length - 1].speed !== speed) out.push({ frame: ks[k].frame, speed });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Keyframe paths
// ---------------------------------------------------------------------------------------------

const NODE_SHORT: Record<string, string> = {
  ...Object.fromEntries(Object.keys(NODE_CHANNELS).map((k) => [k, `transform.${k}`])),
  opacity: 'material.opacity',
  emissiveIntensity: 'material.emissiveIntensity',
};

/**
 * Canonical keyframe path for a scene3d layer: node / light ids become array indices
 * (`scene3d.nodes.cube.transform.rotationY` -> `scene3d.nodes.1.transform.rotationY`) and node shorthands
 * expand (`scene3d.nodes.cube.rotationY`, `.opacity`). Any other path is returned unchanged.
 */
export function canonicalScene3DPath(scene: Scene3D, path: string): string {
  const m = /^scene3d\.(nodes|lights)\.([^.]+)(?:\.(.+))?$/.exec(path);
  if (!m) return path;
  const list: { id: string }[] = m[1] === 'nodes' ? scene.nodes : scene.lights;
  const idx = /^\d+$/.test(m[2]) ? Number(m[2]) : list.findIndex((x) => x.id === m[2]);
  if (idx < 0 || idx >= list.length) return path;
  let rest = m[3] ?? '';
  if (m[1] === 'nodes' && NODE_SHORT[rest]) rest = NODE_SHORT[rest];
  return `scene3d.${m[1]}.${idx}${rest ? `.${rest}` : ''}`;
}

/**
 * Prepare a keyframe target: the canonical path, plus the scene with the property created when it is an
 * optional channel that does not exist yet (`scene3d.time`, a node's scaleX / scaleY / scaleZ). Returns null
 * for a path that is not a scene3d channel.
 */
export function prepareScene3DKeyPath(scene: Scene3D, path: string): { scene: Scene3D; path: string } | null {
  const canon = canonicalScene3DPath(scene, path);
  if (canon === 'scene3d.time') {
    return { scene: scene.time ? scene : { ...scene, time: { id: 's3d.scene.time', name: 'Scene Time', valueType: 'number', defaultValue: 0, keyframes: [] } }, path: canon };
  }
  const m = /^scene3d\.nodes\.(\d+)\.transform\.(scaleX|scaleY|scaleZ)$/.exec(canon);
  if (m) {
    const i = Number(m[1]);
    const ch = m[2] as 'scaleX' | 'scaleY' | 'scaleZ';
    const node = scene.nodes[i];
    if (!node) return null;
    if (node.transform[ch]) return { scene, path: canon };
    const nodes = scene.nodes.slice();
    nodes[i] = { ...node, transform: { ...node.transform, [ch]: sceneProp(node.id, ch, NODE_CHANNELS[ch], 1) } };
    return { scene: { ...scene, nodes }, path: canon };
  }
  return canon.startsWith('scene3d.') ? { scene, path: canon } : null;
}

/** Every keyframable path of a scene (id form), for docs, errors and the Inspector. */
export function scene3dKeyPaths(scene: Scene3D): string[] {
  const out: string[] = ['scene3d.time', ...Object.keys(CAMERA_CHANNELS).map((c) => `scene3d.camera.${c}`)];
  for (const n of scene.nodes) {
    for (const ch of Object.keys(NODE_CHANNELS)) out.push(`scene3d.nodes.${n.id}.transform.${ch}`);
    if (n.material) out.push(`scene3d.nodes.${n.id}.material.opacity`, `scene3d.nodes.${n.id}.material.emissiveIntensity`);
  }
  for (const l of scene.lights) out.push(`scene3d.lights.${l.id}.intensity`);
  return out;
}
