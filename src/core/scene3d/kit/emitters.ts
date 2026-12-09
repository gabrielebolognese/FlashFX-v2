// Scene3D emitters (B96, Impact track): brass casings, ground debris (rocks + soft dust puffs) and muzzle flashes,
// fired at trigger times and evaluated ANALYTICALLY at the scene clock: a piece's state is a closed-form function
// of the time since its trigger (ballistic arcs between ground bounces, exponential drag for dust, an envelope for
// the flash), so scrubbing in any order, slow motion and reverse scene time all give the same frame. Randomness is
// the house mulberry32 seeded by a hash of (emitter seed, trigger frame, piece index): adding a trigger never
// changes the pieces of another one. No Rapier, no Date / Math.random, no state carried between frames.
//
// The pieces are ordinary draw items (shared, cached unit meshes scaled per piece: one cylinder for every casing,
// three rock variants, one plane for every dust puff, one cone for every flash part), so the B95 mesh pass draws
// them with no emitter-specific GPU code; only the dust's soft edge is new (ResolvedScene3DMaterial.soft).

import type { Mat4, Vec3 } from '../../mat4';
import { mulberry32 } from '../../shapeModifiers';
import type {
  ResolvedScene3DLight, ResolvedScene3DMaterial, Scene3DCasingParams, Scene3DDebrisParams, Scene3DEmitter, Scene3DEmitterKind,
  Scene3DFlashParams, Scene3DMeshSource,
} from '../types';
import { SCENE3D_EMITTER_KINDS } from '../types';

/** Emitters per scene. */
export const SCENE3D_MAX_EMITTERS = 16;
/** Triggers per emitter. */
export const SCENE3D_MAX_TRIGGERS = 64;
/** Emitted pieces drawn per scene per frame (the mesh pass draws at most 1024 items; nodes cap at 512). */
export const SCENE3D_MAX_EMITTED = 512;
/** Ground bounces planned per piece before it is laid to rest. */
export const SCENE3D_MAX_BOUNCES = 12;

const DEG = Math.PI / 180;

// ---------------------------------------------------------------------------------------------
// Parameters: defaults + ranges per kind (normalization of agent specs and loaded projects)
// ---------------------------------------------------------------------------------------------

type NumDef = { def: number; min: number; max: number; int?: boolean };
type ColDef = { color: Vec3 };
type Defs<T> = { [K in keyof T]: T[K] extends Vec3 ? ColDef : NumDef };

const CASING_DEFS: Defs<Scene3DCasingParams> = {
  count: { def: 1, min: 1, max: 16, int: true },
  speed: { def: 2.2, min: 0, max: 50 },
  speedJitter: { def: 0.15, min: 0, max: 1 },
  spread: { def: 12, min: 0, max: 90 },
  spin: { def: 900, min: -7200, max: 7200 },
  gravity: { def: 9.81, min: 0.1, max: 100 },
  groundY: { def: 0, min: -1e4, max: 1e4 },
  restitution: { def: 0.35, min: 0, max: 0.95 },
  friction: { def: 0.4, min: 0, max: 1 },
  size: { def: 0.06, min: 0.001, max: 10 },
  color: { color: [0.8, 0.6, 0.25] },
  lifetime: { def: 0, min: 0, max: 1e4 },
};

const DEBRIS_DEFS: Defs<Scene3DDebrisParams> = {
  count: { def: 18, min: 0, max: 64, int: true },
  speed: { def: 3.2, min: 0, max: 50 },
  speedJitter: { def: 0.4, min: 0, max: 1 },
  spread: { def: 50, min: 0, max: 90 },
  spin: { def: 540, min: -7200, max: 7200 },
  gravity: { def: 9.81, min: 0.1, max: 100 },
  groundY: { def: 0, min: -1e4, max: 1e4 },
  restitution: { def: 0.3, min: 0, max: 0.95 },
  friction: { def: 0.5, min: 0, max: 1 },
  size: { def: 0.05, min: 0.001, max: 10 },
  color: { color: [0.42, 0.37, 0.31] },
  lifetime: { def: 0, min: 0, max: 1e4 },
  dustCount: { def: 10, min: 0, max: 32, int: true },
  dustSize: { def: 0.35, min: 0.001, max: 100 },
  dustGrowth: { def: 3, min: 1, max: 20 },
  dustLifetime: { def: 1.6, min: 0.05, max: 60 },
  dustColor: { color: [0.62, 0.56, 0.47] },
  dustOpacity: { def: 0.55, min: 0, max: 1 },
};

const FLASH_DEFS: Defs<Scene3DFlashParams> = {
  size: { def: 0.32, min: 0.001, max: 100 },
  duration: { def: 3, min: 0.25, max: 120 },
  spikes: { def: 4, min: 0, max: 8, int: true },
  color: { color: [1, 0.93, 0.75] },
  color2: { color: [1, 0.62, 0.2] },
  intensity: { def: 2, min: 0, max: 20 },
  lightIntensity: { def: 2.5, min: 0, max: 50 },
  lightRange: { def: 3, min: 0.01, max: 1e4 },
  lightColor: { color: [1, 0.78, 0.45] },
};

export const SCENE3D_EMITTER_DEFS: { casings: Defs<Scene3DCasingParams>; debris: Defs<Scene3DDebrisParams>; flash: Defs<Scene3DFlashParams> } = {
  casings: CASING_DEFS, debris: DEBRIS_DEFS, flash: FLASH_DEFS,
};

/** Default direction per kind: casings up and to the right of a rifle socket, debris straight up, flash along +X. */
export const SCENE3D_EMITTER_DIRECTION: Record<Scene3DEmitterKind, Vec3> = { casings: [-0.25, 0.75, 1], debris: [0, 1, 0], flash: [1, 0, 0] };

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** '#rgb' / '#rrggbb' or [r, g, b] 0..1, or null. */
function readColor(v: unknown): Vec3 | null {
  if (typeof v === 'string') {
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v.trim());
    if (!m) return null;
    const h = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
    return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
  }
  if (Array.isArray(v) && v.length >= 3 && v.slice(0, 3).every((x) => typeof x === 'number' && Number.isFinite(x))) {
    return [Math.min(1, Math.max(0, v[0])), Math.min(1, Math.max(0, v[1])), Math.min(1, Math.max(0, v[2]))];
  }
  return null;
}

/**
 * Complete parameters for a kind: `base` (the current params, or the defaults) overlaid by `patch`. `strict`
 * (agent / Inspector input) throws a readable Error on an unknown key or a wrong type; otherwise (loaded data)
 * bad values fall back to the base. Numbers are clamped to their range, counts rounded.
 */
export interface Scene3DEmitterParamsByKind { casings: Scene3DCasingParams; debris: Scene3DDebrisParams; flash: Scene3DFlashParams }

export function normalizeEmitterParams<K extends Scene3DEmitterKind>(kind: K, patch: unknown, base?: Record<string, unknown>, strict = true): Scene3DEmitterParamsByKind[K] {
  const defs = SCENE3D_EMITTER_DEFS[kind] as Record<string, NumDef | ColDef>;
  const out: Record<string, unknown> = {};
  const p = isObj(patch) ? patch : {};
  if (strict && patch !== undefined && patch !== null && !isObj(patch)) throw new Error(`${kind} params must be an object`);
  if (strict) {
    for (const k of Object.keys(p)) {
      if (!(k in defs)) throw new Error(`unknown ${kind} param "${k}" (params: ${Object.keys(defs).join(', ')})`);
    }
  }
  for (const [k, d] of Object.entries(defs)) {
    const prev = base?.[k];
    if ('color' in d) {
      const fallback = readColor(prev) ?? d.color;
      if (p[k] === undefined) { out[k] = [...fallback]; continue; }
      const c = readColor(p[k]);
      if (!c) {
        if (strict) throw new Error(`${kind} ${k} must be a hex colour like "#d9a521" or [r, g, b] in 0..1`);
        out[k] = [...fallback];
      } else out[k] = c;
      continue;
    }
    const prevNum = typeof prev === 'number' && Number.isFinite(prev) ? prev : d.def;
    let v = p[k] === undefined ? prevNum : p[k];
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      if (strict) throw new Error(`${kind} ${k} must be a finite number`);
      v = prevNum;
    }
    let n = Math.min(d.max, Math.max(d.min, v as number));
    if (d.int) n = Math.round(n);
    out[k] = n;
  }
  return out as unknown as Scene3DEmitterParamsByKind[K];
}

/** Trigger list: finite scene frames, ascending, duplicates removed, at most SCENE3D_MAX_TRIGGERS. */
export function normalizeTriggers(raw: unknown, strict = true): number[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    if (strict) throw new Error('triggers must be an array of scene frames');
    return [];
  }
  const out: number[] = [];
  for (const v of raw) {
    if (typeof v !== 'number' || !Number.isFinite(v)) {
      if (strict) throw new Error('every trigger must be a finite scene frame');
      continue;
    }
    out.push(Math.round(v * 1000) / 1000);
  }
  const uniq = [...new Set(out)].sort((a, b) => a - b);
  if (uniq.length > SCENE3D_MAX_TRIGGERS) {
    if (strict) throw new Error(`an emitter takes at most ${SCENE3D_MAX_TRIGGERS} triggers`);
    uniq.length = SCENE3D_MAX_TRIGGERS;
  }
  return uniq;
}

export function isEmitterKind(v: unknown): v is Scene3DEmitterKind {
  return typeof v === 'string' && (SCENE3D_EMITTER_KINDS as readonly string[]).includes(v);
}

// ---------------------------------------------------------------------------------------------
// Small vector / rotation helpers (column-major 4x4, like core/mat4)
// ---------------------------------------------------------------------------------------------

const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const mul = (a: Vec3, s: number): Vec3 => [a[0] * s, a[1] * s, a[2] * s];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
function norm(v: Vec3, fallback: Vec3 = [0, 1, 0]): Vec3 {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-12 ? [v[0] / l, v[1] / l, v[2] / l] : fallback;
}

/** Two unit vectors perpendicular to unit `d` (and to each other). */
function perpBasis(d: Vec3): [Vec3, Vec3] {
  const helper: Vec3 = Math.abs(d[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const u = norm(cross(helper, d));
  return [u, cross(d, u)];
}

/** Rodrigues: rotate `v` about unit axis `a` by `th` radians. */
function rotateAbout(v: Vec3, a: Vec3, th: number): Vec3 {
  const c = Math.cos(th), s = Math.sin(th);
  const k = dot(a, v) * (1 - c);
  const x = cross(a, v);
  return [v[0] * c + x[0] * s + a[0] * k, v[1] * c + x[1] * s + a[1] * k, v[2] * c + x[2] * s + a[2] * k];
}

/** T(p) . [X Y Z] . S(sx, sy, sz) with the basis columns X, Y, Z. */
function placeMatrix(p: Vec3, X: Vec3, Y: Vec3, Z: Vec3, sx: number, sy: number, sz: number): Mat4 {
  return [X[0] * sx, X[1] * sx, X[2] * sx, 0, Y[0] * sy, Y[1] * sy, Y[2] * sy, 0, Z[0] * sz, Z[1] * sz, Z[2] * sz, 0, p[0], p[1], p[2], 1];
}

function applyPoint(m: Mat4, p: Vec3): Vec3 {
  return [m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12], m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13], m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14]];
}

function applyDir(m: Mat4, d: Vec3): Vec3 {
  return [m[0] * d[0] + m[4] * d[1] + m[8] * d[2], m[1] * d[0] + m[5] * d[1] + m[9] * d[2], m[2] * d[0] + m[6] * d[1] + m[10] * d[2]];
}

/** A direction inside the cone of half-angle `spreadDeg` around unit `d` (uniform over the cap). */
function coneDir(d: Vec3, spreadDeg: number, r1: number, r2: number): Vec3 {
  const ca = Math.cos(Math.min(90, Math.max(0, spreadDeg)) * DEG);
  const cosT = 1 - r1 * (1 - ca);
  const sinT = Math.sqrt(Math.max(0, 1 - cosT * cosT));
  const phi = 2 * Math.PI * r2;
  const [u, v] = perpBasis(d);
  return norm([
    d[0] * cosT + (u[0] * Math.cos(phi) + v[0] * Math.sin(phi)) * sinT,
    d[1] * cosT + (u[1] * Math.cos(phi) + v[1] * Math.sin(phi)) * sinT,
    d[2] * cosT + (u[2] * Math.cos(phi) + v[2] * Math.sin(phi)) * sinT,
  ], d);
}

const smooth01 = (x: number) => { const t = x < 0 ? 0 : x > 1 ? 1 : x; return t * t * (3 - 2 * t); };

/** Integer hash of (seed, trigger frame, piece) for the per-piece mulberry32 stream. */
export function emitterPieceSeed(seed: number, triggerFrame: number, piece: number): number {
  let h = (seed ^ 0x9e3779b9) >>> 0;
  h = Math.imul(h ^ (Math.round(triggerFrame * 1000) | 0), 0x85ebca6b);
  h ^= h >>> 13;
  h = Math.imul(h ^ (piece + 1), 0xc2b2ae35);
  h ^= h >>> 16;
  return h >>> 0;
}

// ---------------------------------------------------------------------------------------------
// Ballistics with ground bounces (casings, rocks): closed form per segment
// ---------------------------------------------------------------------------------------------

export interface BallisticInput {
  p0: Vec3;
  v0: Vec3;
  /** units / s^2 toward -Y (> 0). */
  gravity: number;
  /** Height of the piece's centre when it touches the ground (ground + its resting half-height). */
  restY: number;
  restitution: number;
  friction: number;
  /** Tumble rate, radians / second. */
  omega: number;
  /** Lay the piece flat at rest: the final tumble angle snaps (eased over the last hop) to a multiple of pi. */
  flatRest: boolean;
}

interface BallisticSegment { t0: number; t1: number; p: Vec3; v: Vec3; th: number; w: number }

export interface BallisticPlan {
  segments: BallisticSegment[];
  gravity: number;
  /** Time the piece comes to rest, its resting centre and tumble angle. */
  restT: number;
  rest: Vec3;
  restTheta: number;
  /** Ground contacts before rest (the first landing included). */
  bounces: number;
  flatRest: boolean;
}

/**
 * Plan a piece's flight: a parabola to the ground, then hops of decaying height (vertical speed x restitution,
 * sliding speed x (1 - friction), tumble x (1 - friction) x (0.5 + 0.5 restitution)) until a hop would rise less
 * than ~2 mm at 9.81 (vertical speed under max(0.05, 0.02 g)) or after SCENE3D_MAX_BOUNCES contacts. The centre
 * never goes below restY (a start below it is lifted onto it).
 */
export function planBallistic(inp: BallisticInput): BallisticPlan {
  const G = Math.max(1e-3, inp.gravity);
  const vStop = Math.max(0.05, 0.02 * G);
  const keep = 1 - Math.min(1, Math.max(0, inp.friction));
  const e = Math.min(0.95, Math.max(0, inp.restitution));
  let p: Vec3 = [inp.p0[0], Math.max(inp.p0[1], inp.restY), inp.p0[2]];
  let v: Vec3 = [inp.v0[0], inp.v0[1], inp.v0[2]];
  let t = 0, th = 0, w = inp.omega;
  const segments: BallisticSegment[] = [];
  let bounces = 0;
  for (let k = 0; k < SCENE3D_MAX_BOUNCES; k++) {
    const h = p[1] - inp.restY;
    const tau = (v[1] + Math.sqrt(Math.max(0, v[1] * v[1] + 2 * G * h))) / G;
    segments.push({ t0: t, t1: t + tau, p, v, th, w });
    const vyImpact = v[1] - G * tau;
    p = [p[0] + v[0] * tau, inp.restY, p[2] + v[2] * tau];
    th += w * tau;
    t += tau;
    bounces++;
    const vyOut = -vyImpact * e;
    v = [v[0] * keep, vyOut, v[2] * keep];
    w *= keep * (0.5 + 0.5 * e);
    if (vyOut < vStop) break;
  }
  return { segments, gravity: G, restT: t, rest: p, restTheta: inp.flatRest ? Math.round(th / Math.PI) * Math.PI : th, bounces, flatRest: inp.flatRest };
}

/** The piece at `tau` seconds after launch (tau >= 0). */
export function sampleBallistic(plan: BallisticPlan, tau: number): { position: Vec3; theta: number; settled: boolean } {
  if (!(tau < plan.restT)) return { position: [plan.rest[0], plan.rest[1], plan.rest[2]], theta: plan.restTheta, settled: true };
  const segs = plan.segments;
  let i = 0;
  while (i < segs.length - 1 && tau >= segs[i].t1) i++;
  const s = segs[i];
  const dt = Math.max(0, tau - s.t0);
  const position: Vec3 = [s.p[0] + s.v[0] * dt, s.p[1] + s.v[1] * dt - 0.5 * plan.gravity * dt * dt, s.p[2] + s.v[2] * dt];
  let theta = s.th + s.w * dt;
  if (plan.flatRest && i === segs.length - 1) {
    const span = s.t1 - s.t0;
    const thEnd = s.th + s.w * span;
    theta += (plan.restTheta - thEnd) * smooth01(span > 0 ? dt / span : 1);
  }
  return { position, theta, settled: false };
}

// ---------------------------------------------------------------------------------------------
// Expansion: emitters -> draw pieces + lights at one scene time
// ---------------------------------------------------------------------------------------------

/** Unit meshes shared by every piece (constant objects: their cache key is computed once). */
export const EMITTER_MESHES: { casing: Scene3DMeshSource; rocks: Scene3DMeshSource[]; puff: Scene3DMeshSource; flash: Scene3DMeshSource } = {
  casing: { kind: 'cylinder', radiusTop: 0.5, radiusBottom: 0.5, height: 1, segments: 8 },
  rocks: [1, 2, 3].map((seed) => ({ kind: 'rock' as const, radius: 1, detail: 0, seed, roughness: 0.32 })),
  puff: { kind: 'plane', width: 1, depth: 1 },
  flash: { kind: 'cone', radius: 0.5, height: 1, segments: 6 },
};

export interface EmittedPiece {
  /** `<emitterId>#<trigger>.<piece>`. */
  id: string;
  mesh: Scene3DMeshSource;
  world: Mat4;
  material: ResolvedScene3DMaterial;
}

export interface EmitterContext {
  /** Scene clock, seconds. */
  sceneTime: number;
  fps: number;
  /** A node's world matrix at a SCENE frame (null when the node does not exist). */
  nodeWorldAt: (nodeId: string, sceneFrame: number) => Mat4 | null;
  /** The camera basis (dust puffs face the camera). */
  camera: { right: Vec3; up: Vec3; back: Vec3 };
  /** Cap on pieces (default SCENE3D_MAX_EMITTED). */
  maxPieces?: number;
}

const IDENTITY: Mat4 = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];

function solid(color: Vec3, shading = 1): ResolvedScene3DMaterial {
  return { baseColor: [color[0], color[1], color[2]], pattern: null, shading, emissive: [0, 0, 0], opacity: 1 };
}

/** Where a trigger fires from: the emission point + unit direction in world space, and the socket's world
 *  +X axis (a casing starts lying along it: the barrel). */
export function emitterFrame(em: Scene3DEmitter, triggerFrame: number, nodeWorldAt: EmitterContext['nodeWorldAt']): { origin: Vec3; dir: Vec3; axisX: Vec3 } {
  const m = (em.nodeId ? nodeWorldAt(em.nodeId, triggerFrame) : null) ?? IDENTITY;
  return {
    origin: applyPoint(m, em.position),
    dir: norm(applyDir(m, em.direction), [0, 1, 0]),
    axisX: norm(applyDir(m, [1, 0, 0]), [1, 0, 0]),
  };
}

function casingPieces(em: Extract<Scene3DEmitter, { kind: 'casings' }>, trig: number, tau: number, ctx: EmitterContext, out: EmittedPiece[], cap: number): void {
  const P = em.params;
  if (P.lifetime > 0 && tau > P.lifetime) return;
  const f = emitterFrame(em, trig, ctx.nodeWorldAt);
  // The casing leaves lying along the barrel (horizontal); it tumbles end over end about an axis perpendicular
  // to it (tilted up to 35 degrees toward the vertical), so a multiple of pi lays it flat again.
  let u0: Vec3 = [f.axisX[0], 0, f.axisX[2]];
  u0 = norm(u0, norm([f.dir[2], 0, -f.dir[0]], [1, 0, 0]));
  const side = norm(cross([0, 1, 0], u0), [0, 0, 1]);
  const radius = 0.11 * P.size;
  for (let i = 0; i < P.count && out.length < cap; i++) {
    const rnd = mulberry32(emitterPieceSeed(em.seed, trig, i));
    const speed = P.speed * (1 + P.speedJitter * (2 * rnd() - 1));
    const dir = coneDir(f.dir, P.spread, rnd(), rnd());
    const beta = (2 * rnd() - 1) * 35 * DEG;
    const axis = norm(add(mul(side, Math.cos(beta)), mul([0, 1, 0], Math.sin(beta))), side);
    const omega = P.spin * DEG * (0.7 + 0.6 * rnd());
    const plan = planBallistic({ p0: f.origin, v0: mul(dir, speed), gravity: P.gravity, restY: P.groundY + radius, restitution: P.restitution, friction: P.friction, omega, flatRest: true });
    const st = sampleBallistic(plan, tau);
    // Initial frame: local Y (the cylinder axis) along u0, X = up x u0 ... rotated about `axis` by theta.
    const Y = rotateAbout(u0, axis, st.theta);
    const X0 = norm(cross(u0, [0, 1, 0]), [0, 0, 1]);
    const X = rotateAbout(X0, axis, st.theta);
    const Z = cross(X, Y);
    out.push({
      id: `${em.id}#${trig}.${i}`,
      mesh: EMITTER_MESHES.casing,
      world: placeMatrix(st.position, X, Y, Z, 2 * radius, P.size, 2 * radius),
      material: solid(P.color),
    });
  }
}

function debrisPieces(em: Extract<Scene3DEmitter, { kind: 'debris' }>, trig: number, tau: number, ctx: EmitterContext, out: EmittedPiece[], cap: number): void {
  const P = em.params;
  const f = emitterFrame(em, trig, ctx.nodeWorldAt);
  if (!(P.lifetime > 0 && tau > P.lifetime)) {
    for (let i = 0; i < P.count && out.length < cap; i++) {
      const rnd = mulberry32(emitterPieceSeed(em.seed, trig, i));
      const s = P.size * (0.5 + 0.75 * rnd());
      const sy = 0.55 + 0.45 * rnd(), sz = 0.8 + 0.3 * rnd();
      const speed = P.speed * (1 + P.speedJitter * (2 * rnd() - 1));
      const dir = coneDir(f.dir, P.spread, rnd(), rnd());
      const axis = norm([2 * rnd() - 1, 2 * rnd() - 1, 2 * rnd() - 1], [0, 0, 1]);
      const omega = P.spin * DEG * (0.5 + rnd());
      const start = add(f.origin, mul(coneDir(f.dir, 90, rnd(), rnd()), s * 0.6));
      const variant = Math.floor(rnd() * EMITTER_MESHES.rocks.length) % EMITTER_MESHES.rocks.length;
      const restH = s * Math.min(1, sy, sz) * 0.8;
      const plan = planBallistic({ p0: start, v0: mul(dir, speed), gravity: P.gravity, restY: P.groundY + restH, restitution: P.restitution, friction: P.friction, omega, flatRest: false });
      const st = sampleBallistic(plan, tau);
      const X = rotateAbout([1, 0, 0], axis, st.theta), Y = rotateAbout([0, 1, 0], axis, st.theta), Z = rotateAbout([0, 0, 1], axis, st.theta);
      out.push({ id: `${em.id}#${trig}.${i}`, mesh: EMITTER_MESHES.rocks[variant], world: placeMatrix(st.position, X, Y, Z, s, s * sy, s * sz), material: solid(P.color) });
    }
  }
  // Dust: puffs drift out (exponential drag), rise a little, grow and fade; they face the camera.
  const { right, up, back } = ctx.camera;
  const negUp: Vec3 = [-up[0], -up[1], -up[2]];
  for (let k = 0; k < P.dustCount && out.length < cap; k++) {
    const rnd = mulberry32(emitterPieceSeed(em.seed ^ 0x5bd1e995, trig, k));
    const life = P.dustLifetime * (0.7 + 0.6 * rnd());
    if (tau >= life) { continue; }
    const d0 = coneDir(f.dir, Math.max(P.spread, 60), rnd(), rnd());
    const dirH = norm([d0[0], d0[1] * 0.35, d0[2]], d0);
    const speed = P.speed * 0.35 * (0.5 + rnd());
    const drag = 3 / life;
    const travel = (1 - Math.exp(-drag * tau)) / drag;
    const size0 = P.dustSize * (0.6 + 0.4 * rnd());
    const sz = size0 * (1 + (P.dustGrowth - 1) * (1 - Math.exp((-3 * tau) / life)));
    const p = add(add(f.origin, mul(dirH, speed * travel)), [0, P.dustSize * 0.6 * (tau / life), 0]);
    p[1] = Math.max(p[1], P.groundY + 0.25 * sz);
    const opacity = P.dustOpacity * smooth01(tau / (0.08 * life)) * (1 - smooth01((tau / life - 0.3) / 0.7));
    if (!(opacity > 0)) continue;
    out.push({
      id: `${em.id}#${trig}.d${k}`,
      mesh: EMITTER_MESHES.puff,
      // Plane X -> camera right, its normal (+Y) -> toward the camera, Z -> camera down: a camera-facing quad.
      world: placeMatrix(p, right, back, negUp, sz, 1, sz),
      material: { baseColor: [P.dustColor[0], P.dustColor[1], P.dustColor[2]], pattern: null, shading: 0.55, emissive: [0, 0, 0], opacity: Math.min(1, opacity), soft: { radius: 0.5, softness: 0.85 } },
    });
  }
}

function flashPieces(em: Extract<Scene3DEmitter, { kind: 'flash' }>, trig: number, tau: number, ctx: EmitterContext, out: EmittedPiece[], lights: ResolvedScene3DLight[], cap: number): void {
  const P = em.params;
  const dur = P.duration / Math.max(1e-6, ctx.fps);
  if (tau >= dur) return;
  const env = Math.pow(1 - tau / dur, 1.5);
  const f = emitterFrame(em, trig, ctx.nodeWorldAt);
  const rnd = mulberry32(emitterPieceSeed(em.seed, trig, 0));
  const L = P.size * (0.75 + 0.5 * rnd()) * (0.55 + 0.45 * env);
  const phi0 = rnd() * 2 * Math.PI;
  const [u, v] = perpBasis(f.dir);
  const cone = (dir: Vec3, len: number, rad: number, color: Vec3, opacity: number, idx: number) => {
    if (out.length >= cap) return;
    const X = rotateAbout(perpBasis(dir)[0], dir, phi0), Z = cross(X, dir);
    out.push({
      id: `${em.id}#${trig}.${idx}`,
      mesh: EMITTER_MESHES.flash,
      world: placeMatrix(add(f.origin, mul(dir, len / 2)), X, dir, Z, 2 * rad, len, 2 * rad),
      material: { baseColor: [color[0], color[1], color[2]], pattern: null, shading: 0, emissive: mul(color, P.intensity * env), opacity: Math.min(1, opacity) },
    });
  };
  cone(f.dir, L, L * 0.2, P.color, 0.95 * Math.sqrt(env), 0);
  const tilt = 55 * DEG;
  for (let k = 0; k < P.spikes; k++) {
    const phi = phi0 + (2 * Math.PI * k) / P.spikes;
    const sd = norm(add(mul(f.dir, Math.cos(tilt)), mul(add(mul(u, Math.cos(phi)), mul(v, Math.sin(phi))), Math.sin(tilt))), f.dir);
    const ls = L * 0.5 * (0.7 + 0.3 * rnd());
    cone(sd, ls, ls * 0.12, P.color2, 0.9 * Math.pow(env, 0.7), k + 1);
  }
  if (P.lightIntensity > 0 && env > 0) {
    lights.push({ id: `${em.id}#${trig}`, kind: 'point', color: mul(P.lightColor, P.lightIntensity * env), position: add(f.origin, mul(f.dir, L * 0.25)), range: Math.max(1e-3, P.lightRange) });
  }
}

/**
 * Every emitted piece and flash light at the scene clock. Emitters in order, triggers ascending, pieces in
 * index order; the expansion stops at the piece cap (deterministic). A trigger in the future emits nothing.
 */
export function expandScene3DEmitters(emitters: readonly Scene3DEmitter[] | undefined, ctx: EmitterContext): { pieces: EmittedPiece[]; lights: ResolvedScene3DLight[] } {
  const pieces: EmittedPiece[] = [];
  const lights: ResolvedScene3DLight[] = [];
  if (!emitters || emitters.length === 0) return { pieces, lights };
  const cap = Math.max(0, Math.min(SCENE3D_MAX_EMITTED, ctx.maxPieces ?? SCENE3D_MAX_EMITTED));
  for (const em of emitters) {
    if (!em.enabled) continue;
    for (const trig of em.triggers) {
      const tau = ctx.sceneTime - trig / Math.max(1e-6, ctx.fps);
      if (!(tau >= 0)) continue;
      if (em.kind === 'casings') casingPieces(em, trig, tau, ctx, pieces, cap);
      else if (em.kind === 'debris') debrisPieces(em, trig, tau, ctx, pieces, cap);
      else flashPieces(em, trig, tau, ctx, pieces, lights, cap);
      if (pieces.length >= cap) return { pieces, lights };
    }
  }
  return { pieces, lights };
}
