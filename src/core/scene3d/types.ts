// Scene3D (B94, Impact track): a REAL 3D scene inside one layer - meshes with a parent hierarchy, lights, an
// orbit camera and its own scene clock. Plain strict-TS schema (this codebase has no Zod on the document path).
//
// Coordinates: the scene is authored Y-UP and right-handed (+X right, +Y up, +Z toward the default camera),
// in free "scene units" (think metres: the default cube is 1.2 units). That is the opposite of the comp's 2D
// space, which is Y-DOWN in pixels. The two never mix: the scene projects through its own camera into a
// comp-sized frame, and only that frame is placed in the comp (the layer's ordinary transform positions it
// like an image; B95's mesh pass draws it, engine/scene3dRenderer.ts). WebGPU's NDC is y-up too, so the
// projection needs no flip.
//
// Time: node, light and material channels animate on SCENE time, the layer's own clock: by default the
// seconds since the layer's in-point (so the animation moves with the clip, like a precomp). The optional
// `time` curve (keys at COMP frames, values in scene seconds) remaps it, so a speed ramp or a freeze slows
// everything inside the scene at once. Node / light keyframe frames are therefore SCENE frames (scene seconds
// x comp fps; equal to frames since the in-point at 1x). The camera is the viewer, not part of the scene: its
// keys are COMP frames and ignore the time curve (a camera can keep orbiting through a freeze, bullet-time).

import type { AnimatableProperty, ImageFilters, ResolvedEffect } from '../types';
import type { Mat4, Vec2, Vec3 } from '../mat4';

export type Scene3DPrimitiveKind = 'box' | 'sphere' | 'cylinder' | 'cone' | 'capsule' | 'plane' | 'extrude' | 'rock' | 'text3d';
export const SCENE3D_PRIMITIVES: readonly Scene3DPrimitiveKind[] = ['box', 'sphere', 'cylinder', 'cone', 'capsule', 'plane', 'extrude', 'rock', 'text3d'];

/** B96: one glyph island of a 3D text mesh: its outline + the counters inside it (O, A, R), scene units, y-up. */
export interface Scene3DTextShape {
  outer: Vec2[];
  holes?: Vec2[][];
}

/**
 * A mesh source: a parametric primitive (B96 adds kit generators). Every primitive is centred on its node's
 * origin except the plane, which lies flat in y = 0 facing +Y. Sizes are scene units.
 */
export type Scene3DMeshSource =
  | { kind: 'box'; width: number; height: number; depth: number }
  /** UV sphere: `segments` around, `rings` latitude bands (>= 2). */
  | { kind: 'sphere'; radius: number; segments: number; rings: number }
  /** Along Y; radiusTop 0 (or radiusBottom 0) makes a cone pointing that way. */
  | { kind: 'cylinder'; radiusTop: number; radiusBottom: number; height: number; segments: number }
  /** Along Y, apex up. */
  | { kind: 'cone'; radius: number; height: number; segments: number }
  /** Along Y: a cylinder of `length` capped by two hemispheres (total height length + 2 x radius); `rings` per cap. */
  | { kind: 'capsule'; radius: number; length: number; segments: number; rings: number }
  /** Single-sided quad in y = 0 facing +Y (a ground). The only open mesh. */
  | { kind: 'plane'; width: number; depth: number }
  /** A polygon in the XY plane (outer ring + optional holes, either winding) extruded along Z by `depth`,
   *  centred on z = 0: caps face +Z / -Z, flat side walls. A logo / letter silhouette facing the camera. */
  | { kind: 'extrude'; points: Vec2[]; holes?: Vec2[][]; depth: number }
  /** B96: a seeded low-poly rock: an icosphere (detail 0 = 20 faces, 1 = 80, 2 = 320) of `radius` whose
   *  vertices are pushed in / out by up to `roughness` x radius (hash of `seed`), always flat-faceted. */
  | { kind: 'rock'; radius: number; detail: number; seed: number; roughness: number }
  /** B96: extruded 3D text. `shapes` are the glyph outlines baked from the font when the text was set
   *  (editor.addScene3DText / updateScene3DText), so resolve and export never wait for a font; `text`,
   *  `font`, `weight` and `size` (the em size, scene units) record what they were baked from. Centred on the
   *  node origin in XY, extruded along Z by `depth` (caps face +Z / -Z), with an optional 45-degree `chamfer`
   *  (scene units, shrunk where a glyph is too thin for it) on both cap edges. */
  | { kind: 'text3d'; text: string; font: string; weight: number; size: number; depth: number; chamfer: number; shapes: Scene3DTextShape[] };

/** Procedural surface pattern, evaluated in the mesh's OBJECT space (it sticks to the mesh as it moves). */
export interface Scene3DPattern {
  kind: 'check' | 'plaid' | 'stripe';
  /** The pattern's colour (rgb 0..1) over the base colour. */
  color: Vec3;
  /** Plaid only: the colour where the two band sets cross (absent = `color`). */
  color2?: Vec3;
  /** Cell / band period, scene units. */
  scale: number;
  /** Stripe: bands repeat along this axis. Plaid: the first band set; the second runs along the next axis (x -> y -> z -> x). */
  axis?: 'x' | 'y' | 'z';
  /** Stripe / plaid band width as a fraction of the period (0..1). Default 0.5 (stripe) / 0.3 (plaid). */
  width?: number;
}

export interface Scene3DMaterial {
  /** Straight rgb 0..1. */
  baseColor: Vec3;
  pattern?: Scene3DPattern;
  /** How much the lights shade the surface: 0 = flat unlit base colour, 1 = fully lit. */
  shading: number;
  emissiveColor: Vec3;
  /** Emissive strength (added on top of the shaded colour): 0 = none. Keyframable (a muzzle-flash pulse). */
  emissiveIntensity: AnimatableProperty;
  /** 0..1. Keyframable. */
  opacity: AnimatableProperty;
}

/** Node transform channels (all keyframable numbers, keys in SCENE frames). Rotations in degrees, applied
 *  X then Y then Z (rotationY = yaw about the vertical). Scale = uniform x the optional per-axis factors. */
export interface Scene3DNodeTransform {
  positionX: AnimatableProperty;
  positionY: AnimatableProperty;
  positionZ: AnimatableProperty;
  rotationX: AnimatableProperty;
  rotationY: AnimatableProperty;
  rotationZ: AnimatableProperty;
  scale: AnimatableProperty;
  scaleX?: AnimatableProperty;
  scaleY?: AnimatableProperty;
  scaleZ?: AnimatableProperty;
}

export interface Scene3DNode {
  /** Unique inside the scene (nodes and lights share one namespace); a letter first, then letters / digits / _ / -. */
  id: string;
  name: string;
  /** Parent node id (its world transform composes onto this node's), or null for a root. */
  parentId: string | null;
  /** false hides the node and everything under it. */
  visible: boolean;
  transform: Scene3DNodeTransform;
  /** Absent = an empty group / joint node (transforms its children, draws nothing). */
  mesh?: Scene3DMeshSource;
  material?: Scene3DMaterial;
  /** Smooth (averaged) normals on curved primitives. Default false = flat-shaded low-poly facets. */
  smooth?: boolean;
}

export type Scene3DLightKind = 'ambient' | 'directional' | 'rim' | 'point';
export const SCENE3D_LIGHT_KINDS: readonly Scene3DLightKind[] = ['ambient', 'directional', 'rim', 'point'];

/**
 * A light. ambient = uniform; directional = sun-like key / fill from (azimuth, elevation); rim = a light from
 * (azimuth, elevation) that only catches the grazing edges seen from the camera (the silhouette outline);
 * point = a bulb at `position` (in `nodeId`'s space when set, e.g. a muzzle) fading to 0 at `range`.
 * Intensity keys are SCENE frames.
 */
export interface Scene3DLight {
  id: string;
  name: string;
  kind: Scene3DLightKind;
  enabled: boolean;
  /** Straight rgb 0..1. */
  color: Vec3;
  intensity: AnimatableProperty;
  /** directional / rim: the direction the light comes FROM, degrees, the camera's orbit convention
   *  (azimuth 0 = from +Z, 90 = from +X; elevation 90 = from straight above). */
  azimuth?: number;
  elevation?: number;
  /** rim: edge tightness (higher = thinner rim). Default 2. */
  power?: number;
  /** point: position in scene units (in the space of `nodeId` when set, else world). */
  position?: Vec3;
  nodeId?: string;
  /** point: distance at which it fades to nothing. */
  range?: number;
}

/**
 * Orbit camera (keys at COMP frames). The eye sits `distance` from the target, at `azimuth` degrees around
 * the vertical (0 = on +Z looking toward -Z, 90 = on +X) and `elevation` degrees up (positive = above,
 * looking down); positive `roll` turns the camera counter-clockwise about its view axis (the picture turns
 * clockwise). `fov` = vertical field of view, degrees.
 */
export interface Scene3DCamera {
  targetX: AnimatableProperty;
  targetY: AnimatableProperty;
  targetZ: AnimatableProperty;
  distance: AnimatableProperty;
  azimuth: AnimatableProperty;
  elevation: AnimatableProperty;
  roll: AnimatableProperty;
  fov: AnimatableProperty;
}

// ---------------------------------------------------------------------------------------------
// B96 emitters: procedural, analytic, scene-time-driven pieces fired at trigger times.
// ---------------------------------------------------------------------------------------------

export type Scene3DEmitterKind = 'casings' | 'debris' | 'flash';
export const SCENE3D_EMITTER_KINDS: readonly Scene3DEmitterKind[] = ['casings', 'debris', 'flash'];

/** Brass casings: ejected along `direction` (inside a cone), tumbling end over end, bouncing on the ground
 *  plane with restitution + friction and settling flat. */
export interface Scene3DCasingParams {
  /** Casings per trigger. */
  count: number;
  /** Launch speed, units / second, and its +- random fraction. */
  speed: number;
  speedJitter: number;
  /** Half-angle of the launch cone around `direction`, degrees. */
  spread: number;
  /** Tumble rate, degrees / second (decays at each bounce). */
  spin: number;
  /** Gravity, units / second^2, pulling toward -Y. */
  gravity: number;
  /** World height of the ground plane the pieces land on. */
  groundY: number;
  /** Fraction of the vertical speed kept at a bounce (0 = dead stop). */
  restitution: number;
  /** Fraction of the sliding speed lost at a bounce. */
  friction: number;
  /** Casing length, scene units (radius = 0.2 x length). */
  size: number;
  color: Vec3;
  /** Seconds a casing stays after its trigger (0 = for good). */
  lifetime: number;
}

/** A ground impact: low-poly rocks thrown out (bouncing + settling like casings) + soft dust puffs that
 *  drift out, grow and fade. Emitted at `position` (usually on the ground), around `direction`. */
export interface Scene3DDebrisParams {
  count: number;
  speed: number;
  speedJitter: number;
  spread: number;
  spin: number;
  gravity: number;
  groundY: number;
  restitution: number;
  friction: number;
  /** Rock radius, scene units (each rock varies 0.5x..1.25x). */
  size: number;
  color: Vec3;
  lifetime: number;
  /** Dust puffs per trigger (0 = none). */
  dustCount: number;
  /** Puff diameter at birth, scene units, and how many times larger it grows. */
  dustSize: number;
  dustGrowth: number;
  /** Seconds a puff lives (fades in fast, out slowly). */
  dustLifetime: number;
  dustColor: Vec3;
  /** Peak puff opacity. */
  dustOpacity: number;
}

/** Muzzle flash: an emissive cone along `direction` + `spikes` radiating cones (a star), opacity and size
 *  falling over `duration`, plus a point-light pulse. Each trigger gets its own seeded length / spin. */
export interface Scene3DFlashParams {
  /** Flash length, scene units. */
  size: number;
  /** Scene frames the flash lasts (fractional allowed). */
  duration: number;
  /** Radiating side spikes (0..8). */
  spikes: number;
  /** Core colour and spike colour. */
  color: Vec3;
  color2: Vec3;
  /** Emissive strength at the peak. */
  intensity: number;
  /** Point-light pulse at the peak (0 = no light) and its reach, scene units. */
  lightIntensity: number;
  lightRange: number;
  lightColor: Vec3;
}

interface Scene3DEmitterBase {
  /** Shares the node / light id namespace. */
  id: string;
  name: string;
  enabled: boolean;
  /** Emit from this node: its world transform AT EACH TRIGGER places the emission (a rifle's ejection port
   *  socket, a muzzle socket). Absent = world space. */
  nodeId?: string;
  /** Emission point, scene units, in `nodeId`'s space when set. */
  position: Vec3;
  /** Emission direction in the same space (normalized at use). */
  direction: Vec3;
  /** Trigger times, SCENE frames (frames since the clip start at 1x, through the scene clock), ascending. */
  triggers: number[];
  /** Seed of every random choice (house mulberry32 hash of seed, trigger and piece). */
  seed: number;
}

export type Scene3DEmitter =
  | (Scene3DEmitterBase & { kind: 'casings'; params: Scene3DCasingParams })
  | (Scene3DEmitterBase & { kind: 'debris'; params: Scene3DDebrisParams })
  | (Scene3DEmitterBase & { kind: 'flash'; params: Scene3DFlashParams });

export interface Scene3D {
  version: 1;
  nodes: Scene3DNode[];
  lights: Scene3DLight[];
  camera: Scene3DCamera;
  /** Scene time in seconds at a COMP frame. Absent or unkeyed = identity (seconds since the in-point). */
  time?: AnimatableProperty;
  /** B96: casings / debris / muzzle-flash emitters (absent = none). */
  emitters?: Scene3DEmitter[];
}

// ---------------------------------------------------------------------------------------------
// Resolved (per frame): the payload `resolveFrame` hands the renderer (B95's mesh pass draws it).
// ---------------------------------------------------------------------------------------------

/** A built mesh (cached by its source + shading; the same object every frame). Triangles are wound
 *  counter-clockwise seen from outside (front faces); normals are unit length and point outward. */
export interface Scene3DMeshData {
  key: string;
  /** Object-space xyz per vertex. */
  positions: Float32Array;
  /** Unit xyz per vertex. */
  normals: Float32Array;
  /** 3 per triangle. */
  indices: Uint32Array;
  vertexCount: number;
  triangleCount: number;
  bounds: { min: Vec3; max: Vec3 };
  /** A watertight solid (every edge shared by exactly two triangles); false only for the plane. */
  closed: boolean;
}

export interface ResolvedScene3DMaterial {
  baseColor: Vec3;
  pattern: Scene3DPattern | null;
  shading: number;
  /** emissiveColor x emissiveIntensity (rgb, may exceed 1). */
  emissive: Vec3;
  opacity: number;
  /** B96 (emitted dust puffs): alpha fades to 0 at `radius` from the object origin (object space), starting at
   *  radius x (1 - softness). Absent = hard surface. Makes the item transparent. */
  soft?: { radius: number; softness: number };
}

export interface ResolvedScene3DLight {
  id: string;
  kind: Scene3DLightKind;
  /** color x intensity. */
  color: Vec3;
  /** directional / rim: unit vector from the surface TOWARD the light (world). */
  direction?: Vec3;
  /** point: world position. */
  position?: Vec3;
  range?: number;
  power?: number;
}

export interface ResolvedScene3DCamera {
  /** world -> camera space (the camera looks down its -Z). */
  view: Mat4;
  /** camera -> clip, WebGPU depth 0..1, a tight near / far around the visible meshes. */
  projection: Mat4;
  viewProjection: Mat4;
  eye: Vec3;
  target: Vec3;
  /** Camera basis in world space. */
  right: Vec3;
  up: Vec3;
  /** vertical field of view, radians. */
  fovY: number;
  near: number;
  far: number;
  aspect: number;
}

export interface Scene3DDrawItem {
  /** The node id, or `<emitterId>#<trigger>.<piece>` for a B96 emitted piece. */
  nodeId: string;
  mesh: Scene3DMeshData;
  /** object -> world. */
  world: Mat4;
  /** transpose(inverse(world)); its upper 3x3 maps normals to world space. */
  normalMatrix: Mat4;
  /** viewProjection x world. */
  mvp: Mat4;
  /** The world matrix mirrors (negative scale): front faces are clockwise on screen. */
  mirrored: boolean;
  material: ResolvedScene3DMaterial;
  /** View-space depth of the mesh bounds' centre (back-to-front sort key for transparent items). */
  depth: number;
}

export interface ResolvedScene3D {
  /** Raster size the scene renders at (the comp size). */
  width: number;
  height: number;
  /** Scene clock at this frame. */
  sceneTime: number;
  sceneFrame: number;
  camera: ResolvedScene3DCamera;
  lights: ResolvedScene3DLight[];
  /** Opaque items in node order (then emitted pieces), then transparent ones (opacity < 1 or soft) back to front. */
  items: Scene3DDrawItem[];
  /** Every node's world matrix (hidden and group nodes included), for attachments. */
  worlds: Record<string, Mat4>;
  /** B95: the layer's effect stack on the rendered frame (B50 keyed params at this frame); absent when none. */
  effects?: ResolvedEffect[];
  /** B95: the layer's basic filters (keyed overrides applied); absent when identity. */
  filters?: ImageFilters;
}
