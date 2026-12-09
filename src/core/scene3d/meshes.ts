// Scene3D mesh builders (B94): parametric primitives -> indexed triangle meshes with outward unit normals,
// counter-clockwise front faces and (except the plane) watertight topology. Pure (earcut is the only import,
// the same triangulator the pen-path fill uses), deterministic, cached by source + shading so a frame never
// rebuilds a mesh it already has. Curved primitives are built with smooth normals and split into flat facets
// unless the node asks for smooth shading (`flattenMesh`: one vertex per triangle corner, face normals).

import earcut from 'earcut';
import type { Vec2, Vec3 } from '../mat4';
import { mulberry32 } from '../shapeModifiers';
import type { Scene3DMeshData, Scene3DMeshSource, Scene3DPrimitiveKind, Scene3DTextShape } from './types';
import { SCENE3D_DEPTH_EDGES, SCENE3D_PRIMITIVES } from './types';
import {
  buildDepthPlaneGeometry, decodeDepthGrid, depthPlaneEyeDistance, depthPlaneHeight, encodeDepthGrid, DEPTH_FOV_MAX, DEPTH_FOV_MIN, DEPTH_GRID_MAX, DEPTH_GRID_MIN,
  DEPTH_PLANE_DEFAULTS, DEPTH_SCALE_MAX,
} from './depthPlane';

const MIN_SIZE = 1e-4;
const MAX_SIZE = 1e5;
const MAX_POLYGON_POINTS = 2048;
const MAX_HOLES = 64;
/** B96 text3d budgets (a long title in a curvy face stays well inside them). */
export const SCENE3D_TEXT_MAX_SHAPES = 256;
export const SCENE3D_TEXT_MAX_POINTS = 16384;
export const SCENE3D_TEXT_MAX_CHARS = 200;

/** Default parameters per primitive (a new node of that kind before any patch). */
export const SCENE3D_MESH_DEFAULTS: { [K in Scene3DPrimitiveKind]: Extract<Scene3DMeshSource, { kind: K }> } = {
  box: { kind: 'box', width: 1, height: 1, depth: 1 },
  sphere: { kind: 'sphere', radius: 0.5, segments: 16, rings: 10 },
  cylinder: { kind: 'cylinder', radiusTop: 0.5, radiusBottom: 0.5, height: 1, segments: 16 },
  cone: { kind: 'cone', radius: 0.5, height: 1, segments: 16 },
  capsule: { kind: 'capsule', radius: 0.3, length: 0.8, segments: 16, rings: 4 },
  plane: { kind: 'plane', width: 10, depth: 10 },
  extrude: { kind: 'extrude', points: [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]], depth: 0.3 },
  rock: { kind: 'rock', radius: 0.15, detail: 0, seed: 1, roughness: 0.3 },
  text3d: { kind: 'text3d', text: '', font: 'Bebas Neue', weight: 400, size: 1, depth: 0.25, chamfer: 0, shapes: [] },
  depthPlane: { kind: 'depthPlane', ...DEPTH_PLANE_DEFAULTS, grid: encodeDepthGrid([0, 0, 0, 0], 2, 2) },
};

/** Primitives whose surface is curved (built smooth, flat-faceted unless `smooth`). */
export function isCurvedPrimitive(kind: Scene3DPrimitiveKind): boolean {
  return kind === 'sphere' || kind === 'cylinder' || kind === 'cone' || kind === 'capsule';
}

// ---------------------------------------------------------------------------------------------
// Normalization (agent specs + loaded projects): defaults, type checks, ranges, polygon validity.
// ---------------------------------------------------------------------------------------------

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function size(raw: Record<string, unknown>, key: string, def: number, allowZero = false): number {
  const v = raw[key];
  if (v === undefined) return def;
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`mesh ${key} must be a finite number`);
  if (allowZero ? v < 0 : v <= 0) throw new Error(`mesh ${key} must be ${allowZero ? '>= 0' : '> 0'} (got ${v})`);
  return v === 0 ? 0 : Math.min(MAX_SIZE, Math.max(MIN_SIZE, v));
}

function count(raw: Record<string, unknown>, key: string, def: number, min: number, max: number): number {
  const v = raw[key];
  if (v === undefined) return def;
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`mesh ${key} must be a number`);
  return Math.min(max, Math.max(min, Math.round(v)));
}

/** B96: a cleaned ring (duplicates, the closing point and collinear points removed), or null when fewer than
 *  3 turning points remain. */
export function cleanScene3DRing(raw: Vec2[]): Vec2[] | null {
  try { return readRing(raw, 'ring'); } catch { return null; }
}

/** B96: whether rings (outline first, then holes) form one simple polygon with holes (the extrude rule). */
export function isSimplePolygonWithHoles(rings: Vec2[][]): boolean {
  try { assertSimplePolygon(rings); return true; } catch { return false; }
}

/** B96: even-odd point-in-polygon. */
export function pointInScene3DRing(p: Vec2, ring: Vec2[]): boolean {
  return pointInRing(p, ring);
}

function readRing(raw: unknown, label: string): Vec2[] {
  if (!Array.isArray(raw)) throw new Error(`${label} must be an array of [x, y] points`);
  const pts: Vec2[] = [];
  for (const p of raw) {
    if (!Array.isArray(p) || p.length < 2 || typeof p[0] !== 'number' || typeof p[1] !== 'number' || !Number.isFinite(p[0]) || !Number.isFinite(p[1])) {
      throw new Error(`${label} must be an array of [x, y] number pairs`);
    }
    const q: Vec2 = [p[0], p[1]];
    const last = pts[pts.length - 1];
    if (last && Math.abs(last[0] - q[0]) < 1e-9 && Math.abs(last[1] - q[1]) < 1e-9) continue;
    pts.push(q);
  }
  // A closing point equal to the first is implied.
  while (pts.length > 1 && Math.abs(pts[0][0] - pts[pts.length - 1][0]) < 1e-9 && Math.abs(pts[0][1] - pts[pts.length - 1][1]) < 1e-9) pts.pop();
  // Drop collinear points (straight-through or zero-width spikes): earcut skips them in the caps, which would
  // leave T-junctions against the side walls (a cap edge spanning two wall edges = a crack).
  for (let changed = true; changed && pts.length >= 3;) {
    changed = false;
    for (let i = 0; i < pts.length && pts.length >= 3; i++) {
      const a = pts[(i + pts.length - 1) % pts.length], p = pts[i], b = pts[(i + 1) % pts.length];
      const ux = p[0] - a[0], uy = p[1] - a[1], vx = b[0] - p[0], vy = b[1] - p[1];
      const cross = ux * vy - uy * vx;
      if (Math.abs(cross) <= 1e-9 * Math.hypot(ux, uy) * Math.hypot(vx, vy)) {
        pts.splice(i, 1);
        changed = true;
        i--;
      }
    }
  }
  if (pts.length < 3) throw new Error(`${label} needs at least 3 points that are not on one line`);
  return pts;
}

/** Signed area (shoelace); > 0 = counter-clockwise in a y-up plane. */
export function ringArea(ring: Vec2[]): number {
  let a = 0;
  for (let i = 0; i < ring.length; i++) {
    const p = ring[i], q = ring[(i + 1) % ring.length];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

function orient(a: Vec2, b: Vec2, c: Vec2): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

/** Proper or touching intersection of segments ab and cd (shared endpoints excluded by the caller). */
function segmentsCross(a: Vec2, b: Vec2, c: Vec2, d: Vec2): boolean {
  const d1 = orient(c, d, a), d2 = orient(c, d, b), d3 = orient(a, b, c), d4 = orient(a, b, d);
  if (((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))) return true;
  const on = (p: Vec2, q: Vec2, r: Vec2) => Math.min(p[0], q[0]) <= r[0] && r[0] <= Math.max(p[0], q[0]) && Math.min(p[1], q[1]) <= r[1] && r[1] <= Math.max(p[1], q[1]);
  if (d1 === 0 && on(c, d, a)) return true;
  if (d2 === 0 && on(c, d, b)) return true;
  if (d3 === 0 && on(a, b, c)) return true;
  if (d4 === 0 && on(a, b, d)) return true;
  return false;
}

function pointInRing(p: Vec2, ring: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i], b = ring[j];
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < ((b[0] - a[0]) * (p[1] - a[1])) / (b[1] - a[1]) + a[0]) inside = !inside;
  }
  return inside;
}

/** Throws unless the rings form one simple polygon with holes: no ring crosses itself or another ring and
 *  every hole lies inside the outer ring. */
function assertSimplePolygon(rings: Vec2[][]): void {
  const edges: { a: Vec2; b: Vec2; ring: number; i: number; n: number }[] = [];
  rings.forEach((ring, r) => ring.forEach((p, i) => edges.push({ a: p, b: ring[(i + 1) % ring.length], ring: r, i, n: ring.length })));
  for (let x = 0; x < edges.length; x++) {
    for (let y = x + 1; y < edges.length; y++) {
      const e = edges[x], f = edges[y];
      if (e.ring === f.ring && (f.i === (e.i + 1) % e.n || e.i === (f.i + 1) % f.n)) continue; // neighbours share a point
      if (segmentsCross(e.a, e.b, f.a, f.b)) {
        throw new Error(e.ring === f.ring ? `extrude ${e.ring === 0 ? 'outline' : `hole ${e.ring - 1}`} crosses itself` : 'an extrude hole touches or crosses another ring');
      }
    }
  }
  rings.forEach((ring, r) => {
    if (Math.abs(ringArea(ring)) < 1e-12) throw new Error(r === 0 ? 'extrude points enclose no area' : `extrude hole ${r - 1} encloses no area`);
  });
  for (let r = 1; r < rings.length; r++) {
    if (!pointInRing(rings[r][0], rings[0])) throw new Error(`extrude hole ${r - 1} is not inside the outline`);
  }
}

/**
 * A complete, valid mesh source from an agent spec or a loaded value: `{ kind, ...overrides }`, missing
 * fields from SCENE3D_MESH_DEFAULTS. Throws a readable Error on a wrong type, a size <= 0 or an invalid
 * polygon; segment / ring counts are rounded and clamped.
 */
export function normalizeMeshSource(raw: unknown): Scene3DMeshSource {
  if (!isObj(raw)) throw new Error('mesh must be an object like { kind: "box", width: 1, height: 1, depth: 1 }');
  const kind = raw.kind;
  if (typeof kind !== 'string' || !(SCENE3D_PRIMITIVES as readonly string[]).includes(kind)) {
    throw new Error(`mesh kind must be one of ${SCENE3D_PRIMITIVES.join(', ')} (got ${JSON.stringify(kind)})`);
  }
  switch (kind as Scene3DPrimitiveKind) {
    case 'box': {
      const d = SCENE3D_MESH_DEFAULTS.box;
      return { kind: 'box', width: size(raw, 'width', d.width), height: size(raw, 'height', d.height), depth: size(raw, 'depth', d.depth) };
    }
    case 'sphere': {
      const d = SCENE3D_MESH_DEFAULTS.sphere;
      return { kind: 'sphere', radius: size(raw, 'radius', d.radius), segments: count(raw, 'segments', d.segments, 3, 128), rings: count(raw, 'rings', d.rings, 2, 64) };
    }
    case 'cylinder': {
      const d = SCENE3D_MESH_DEFAULTS.cylinder;
      const radiusTop = size(raw, 'radiusTop', d.radiusTop, true);
      const radiusBottom = size(raw, 'radiusBottom', d.radiusBottom, true);
      if (radiusTop === 0 && radiusBottom === 0) throw new Error('cylinder needs radiusTop or radiusBottom > 0');
      return { kind: 'cylinder', radiusTop, radiusBottom, height: size(raw, 'height', d.height), segments: count(raw, 'segments', d.segments, 3, 128) };
    }
    case 'cone': {
      const d = SCENE3D_MESH_DEFAULTS.cone;
      return { kind: 'cone', radius: size(raw, 'radius', d.radius), height: size(raw, 'height', d.height), segments: count(raw, 'segments', d.segments, 3, 128) };
    }
    case 'capsule': {
      const d = SCENE3D_MESH_DEFAULTS.capsule;
      return { kind: 'capsule', radius: size(raw, 'radius', d.radius), length: size(raw, 'length', d.length, true), segments: count(raw, 'segments', d.segments, 3, 128), rings: count(raw, 'rings', d.rings, 1, 32) };
    }
    case 'plane': {
      const d = SCENE3D_MESH_DEFAULTS.plane;
      return { kind: 'plane', width: size(raw, 'width', d.width), depth: size(raw, 'depth', d.depth) };
    }
    case 'extrude': {
      const d = SCENE3D_MESH_DEFAULTS.extrude;
      const points = raw.points === undefined ? d.points.map((p) => [p[0], p[1]] as Vec2) : readRing(raw.points, 'extrude points');
      if (raw.holes !== undefined && raw.holes !== null && !Array.isArray(raw.holes)) throw new Error('extrude holes must be an array of rings');
      const holes: Vec2[][] = Array.isArray(raw.holes) ? raw.holes.map((h, i) => readRing(h, `extrude hole ${i}`)) : [];
      if (holes.length > MAX_HOLES) throw new Error(`extrude takes at most ${MAX_HOLES} holes`);
      const total = points.length + holes.reduce((n, h) => n + h.length, 0);
      if (total > MAX_POLYGON_POINTS) throw new Error(`extrude takes at most ${MAX_POLYGON_POINTS} points in all`);
      assertSimplePolygon([points, ...holes]);
      return { kind: 'extrude', points, ...(holes.length ? { holes } : {}), depth: size(raw, 'depth', d.depth) };
    }
    case 'rock': {
      const d = SCENE3D_MESH_DEFAULTS.rock;
      const seed = raw.seed === undefined ? d.seed : raw.seed;
      if (typeof seed !== 'number' || !Number.isFinite(seed)) throw new Error('rock seed must be a number');
      const rough = raw.roughness === undefined ? d.roughness : raw.roughness;
      if (typeof rough !== 'number' || !Number.isFinite(rough)) throw new Error('rock roughness must be a number');
      return { kind: 'rock', radius: size(raw, 'radius', d.radius), detail: count(raw, 'detail', d.detail, 0, 2), seed: Math.round(seed) >>> 0, roughness: Math.min(0.6, Math.max(0, rough)) };
    }
    case 'text3d': {
      const d = SCENE3D_MESH_DEFAULTS.text3d;
      if (!Array.isArray(raw.shapes) || raw.shapes.length === 0) {
        throw new Error('a text3d mesh needs its glyph outlines baked from a font: add 3D text with editor.addScene3DText (and change it with editor.updateScene3DText)');
      }
      if (raw.shapes.length > SCENE3D_TEXT_MAX_SHAPES) throw new Error(`text3d takes at most ${SCENE3D_TEXT_MAX_SHAPES} glyph shapes`);
      const shapes: Scene3DTextShape[] = raw.shapes.map((sh, i) => {
        if (!isObj(sh)) throw new Error(`text3d shapes[${i}] must be { outer: [[x, y], ...], holes?: [...] }`);
        const outer = readRing(sh.outer, `text3d shapes[${i}].outer`);
        if (sh.holes !== undefined && sh.holes !== null && !Array.isArray(sh.holes)) throw new Error(`text3d shapes[${i}].holes must be an array of rings`);
        const holes = Array.isArray(sh.holes) ? sh.holes.map((h, k) => readRing(h, `text3d shapes[${i}].holes[${k}]`)) : [];
        if (holes.length > MAX_HOLES) throw new Error(`text3d shapes[${i}] has more than ${MAX_HOLES} holes`);
        assertSimplePolygon([outer, ...holes]);
        return holes.length ? { outer, holes } : { outer };
      });
      const total = shapes.reduce((n, sh) => n + sh.outer.length + (sh.holes ?? []).reduce((m, h) => m + h.length, 0), 0);
      if (total > SCENE3D_TEXT_MAX_POINTS) throw new Error(`text3d takes at most ${SCENE3D_TEXT_MAX_POINTS} outline points in all (got ${total})`);
      const text = typeof raw.text === 'string' ? raw.text.slice(0, SCENE3D_TEXT_MAX_CHARS) : d.text;
      const font = typeof raw.font === 'string' && raw.font.trim() ? raw.font.trim().slice(0, 64) : d.font;
      const weight = raw.weight === undefined ? d.weight : raw.weight;
      if (typeof weight !== 'number' || !Number.isFinite(weight)) throw new Error('text3d weight must be a number');
      const depth = size(raw, 'depth', d.depth);
      const chamfer = size(raw, 'chamfer', d.chamfer, true);
      return { kind: 'text3d', text, font, weight: Math.min(900, Math.max(100, Math.round(weight))), size: size(raw, 'size', d.size), depth, chamfer: Math.min(chamfer, depth * 0.45), shapes };
    }
    case 'depthPlane': {
      const d = SCENE3D_MESH_DEFAULTS.depthPlane;
      const g = raw.grid;
      if (!isObj(g)) throw new Error('a depthPlane mesh needs its depth grid baked from a depth map: create it with agent.addDepthPlane (or editor.addScene3DDepthPlane with a grid)');
      if (typeof g.cols !== 'number' || typeof g.rows !== 'number' || !Number.isInteger(g.cols) || !Number.isInteger(g.rows)
        || g.cols < DEPTH_GRID_MIN || g.rows < DEPTH_GRID_MIN || g.cols > DEPTH_GRID_MAX || g.rows > DEPTH_GRID_MAX) {
        throw new Error(`depthPlane grid cols / rows must be whole numbers ${DEPTH_GRID_MIN}..${DEPTH_GRID_MAX}`);
      }
      const grid = { cols: g.cols, rows: g.rows, data: typeof g.data === 'string' ? g.data : '' };
      if (!decodeDepthGrid(grid)) throw new Error(`depthPlane grid data must be base64 of ${g.cols} x ${g.rows} little-endian uint16 values`);
      const num = (key: string, def: number, lo: number, hi: number) => {
        const v = raw[key];
        if (v === undefined) return def;
        if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`mesh ${key} must be a finite number`);
        return Math.min(hi, Math.max(lo, v));
      };
      const edge = raw.edge === undefined ? d.edge : raw.edge;
      if (typeof edge !== 'string' || !(SCENE3D_DEPTH_EDGES as readonly string[]).includes(edge)) throw new Error(`depthPlane edge must be one of ${SCENE3D_DEPTH_EDGES.join(', ')}`);
      const depthAssetId = typeof raw.depthAssetId === 'string' && raw.depthAssetId ? raw.depthAssetId.slice(0, 128) : undefined;
      return {
        kind: 'depthPlane',
        width: size(raw, 'width', d.width),
        aspect: num('aspect', d.aspect, 0.01, 100),
        fov: num('fov', d.fov, DEPTH_FOV_MIN, DEPTH_FOV_MAX),
        ...(raw.offsetX !== undefined && raw.offsetX !== 0 ? { offsetX: num('offsetX', 0, -MAX_SIZE, MAX_SIZE) } : {}),
        ...(raw.offsetY !== undefined && raw.offsetY !== 0 ? { offsetY: num('offsetY', 0, -MAX_SIZE, MAX_SIZE) } : {}),
        depthScale: num('depthScale', d.depthScale, 0, DEPTH_SCALE_MAX),
        edge: edge as typeof d.edge,
        edgeThreshold: num('edgeThreshold', d.edgeThreshold, 1e-4, 10),
        grid,
        ...(depthAssetId ? { depthAssetId } : {}),
      };
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Builders
// ---------------------------------------------------------------------------------------------

class MeshBuilder {
  pos: number[] = [];
  nrm: number[] = [];
  idx: number[] = [];

  vertex(p: Vec3, n: Vec3): number {
    const l = Math.hypot(n[0], n[1], n[2]) || 1;
    this.pos.push(p[0], p[1], p[2]);
    this.nrm.push(n[0] / l, n[1] / l, n[2] / l);
    return this.pos.length / 3 - 1;
  }

  /** A triangle wound so its geometric normal agrees with the (outward) vertex normals. */
  tri(a: number, b: number, c: number): void {
    const P = this.pos, N = this.nrm;
    const e1x = P[b * 3] - P[a * 3], e1y = P[b * 3 + 1] - P[a * 3 + 1], e1z = P[b * 3 + 2] - P[a * 3 + 2];
    const e2x = P[c * 3] - P[a * 3], e2y = P[c * 3 + 1] - P[a * 3 + 1], e2z = P[c * 3 + 2] - P[a * 3 + 2];
    const cx = e1y * e2z - e1z * e2y, cy = e1z * e2x - e1x * e2z, cz = e1x * e2y - e1y * e2x;
    const nx = N[a * 3] + N[b * 3] + N[c * 3], ny = N[a * 3 + 1] + N[b * 3 + 1] + N[c * 3 + 1], nz = N[a * 3 + 2] + N[b * 3 + 2] + N[c * 3 + 2];
    if (cx * nx + cy * ny + cz * nz < 0) this.idx.push(a, c, b);
    else this.idx.push(a, b, c);
  }
}

// Box face frames: normal n and in-plane axes u, v with u x v = n.
const BOX_FACES: [Vec3, Vec3, Vec3][] = [
  [[1, 0, 0], [0, 0, -1], [0, 1, 0]],
  [[-1, 0, 0], [0, 0, 1], [0, 1, 0]],
  [[0, 1, 0], [1, 0, 0], [0, 0, -1]],
  [[0, -1, 0], [1, 0, 0], [0, 0, 1]],
  [[0, 0, 1], [1, 0, 0], [0, 1, 0]],
  [[0, 0, -1], [-1, 0, 0], [0, 1, 0]],
];

function buildBox(b: MeshBuilder, w: number, h: number, d: number): void {
  const half: Vec3 = [w / 2, h / 2, d / 2];
  const mul = (v: Vec3): Vec3 => [v[0] * half[0], v[1] * half[1], v[2] * half[2]];
  for (const [n, u, v] of BOX_FACES) {
    const c = mul(n), du = mul(u), dv = mul(v);
    const ids = ([[-1, -1], [1, -1], [1, 1], [-1, 1]] as const).map(([su, sv]) =>
      b.vertex([c[0] + su * du[0] + sv * dv[0], c[1] + su * du[1] + sv * dv[1], c[2] + su * du[2] + sv * dv[2]], n));
    b.tri(ids[0], ids[1], ids[2]);
    b.tri(ids[0], ids[2], ids[3]);
  }
}

function buildPlane(b: MeshBuilder, w: number, d: number): void {
  const n: Vec3 = [0, 1, 0];
  const ids = ([[-1, 1], [1, 1], [1, -1], [-1, -1]] as const).map(([sx, sz]) => b.vertex([sx * w / 2, 0, sz * d / 2], n));
  b.tri(ids[0], ids[1], ids[2]);
  b.tri(ids[0], ids[2], ids[3]);
}

/** One ring of a surface of revolution about Y: height y, radius r, and the outward normal's radial (nr)
 *  and vertical (ny) parts. r = 0 is a pole: one shared vertex when the normal is vertical, else one apex
 *  vertex per segment (normals at the segment's mid angle) so a cone tip shades without a pinch. */
interface LatheRing { y: number; r: number; nr: number; ny: number }

function ringVertices(b: MeshBuilder, ring: LatheRing, segments: number): number[] {
  if (ring.r < 1e-12) {
    if (Math.abs(ring.nr) < 1e-9) return [b.vertex([0, ring.y, 0], [0, Math.sign(ring.ny) || 1, 0])];
    const out: number[] = [];
    for (let j = 0; j < segments; j++) {
      const a = (2 * Math.PI * (j + 0.5)) / segments;
      out.push(b.vertex([0, ring.y, 0], [ring.nr * Math.cos(a), ring.ny, ring.nr * Math.sin(a)]));
    }
    return out;
  }
  const out: number[] = [];
  for (let j = 0; j < segments; j++) {
    const a = (2 * Math.PI * j) / segments;
    const c = Math.cos(a), s = Math.sin(a);
    out.push(b.vertex([ring.r * c, ring.y, ring.r * s], [ring.nr * c, ring.ny, ring.nr * s]));
  }
  return out;
}

/** Surface of revolution: each strip is a list of rings joined in order; separate strips share positions but
 *  not vertices (a hard edge, e.g. a cylinder's side meeting its cap). */
function buildLathe(b: MeshBuilder, strips: LatheRing[][], segments: number): void {
  for (const strip of strips) {
    const rings = strip.filter((r, i) => i === 0 || Math.abs(r.y - strip[i - 1].y) > 1e-12 || Math.abs(r.r - strip[i - 1].r) > 1e-12);
    let prevIds: number[] | null = null;
    let prev: LatheRing | null = null;
    for (const ring of rings) {
      const ids = ringVertices(b, ring, segments);
      if (prevIds && prev) {
        const aPole = prev.r < 1e-12, bPole = ring.r < 1e-12;
        for (let j = 0; j < segments; j++) {
          const k = (j + 1) % segments;
          if (aPole && !bPole) b.tri(prevIds.length === 1 ? prevIds[0] : prevIds[j], ids[j], ids[k]);
          else if (bPole && !aPole) b.tri(prevIds[j], prevIds[k], ids.length === 1 ? ids[0] : ids[j]);
          else if (!aPole && !bPole) {
            b.tri(prevIds[j], prevIds[k], ids[k]);
            b.tri(prevIds[j], ids[k], ids[j]);
          }
        }
      }
      prevIds = ids;
      prev = ring;
    }
  }
}

function sphereStrips(r: number, rings: number): LatheRing[][] {
  const strip: LatheRing[] = [{ y: r, r: 0, nr: 0, ny: 1 }];
  for (let i = 1; i < rings; i++) {
    const t = (Math.PI * i) / rings;
    strip.push({ y: r * Math.cos(t), r: r * Math.sin(t), nr: Math.sin(t), ny: Math.cos(t) });
  }
  strip.push({ y: -r, r: 0, nr: 0, ny: -1 });
  return [strip];
}

function capsuleStrips(r: number, length: number, rings: number): LatheRing[][] {
  const h = length / 2;
  const strip: LatheRing[] = [{ y: h + r, r: 0, nr: 0, ny: 1 }];
  for (let i = 1; i <= rings; i++) {
    const t = (Math.PI / 2) * (i / rings);
    strip.push({ y: h + r * Math.cos(t), r: r * Math.sin(t), nr: Math.sin(t), ny: Math.cos(t) });
  }
  for (let i = 0; i < rings; i++) {
    const t = (Math.PI / 2) * (i / rings);
    strip.push({ y: -h - r * Math.sin(t), r: r * Math.cos(t), nr: Math.cos(t), ny: -Math.sin(t) });
  }
  strip.push({ y: -h - r, r: 0, nr: 0, ny: -1 });
  return [strip];
}

function cylinderStrips(rt: number, rb: number, height: number): LatheRing[][] {
  const h = height / 2;
  // Side normal of a frustum: (h cos, rb - rt, h sin), normalized in the (radial, vertical) plane.
  const sl = Math.hypot(height, rb - rt) || 1;
  const nr = height / sl, ny = (rb - rt) / sl;
  const strips: LatheRing[][] = [];
  if (rt > 0) strips.push([{ y: h, r: 0, nr: 0, ny: 1 }, { y: h, r: rt, nr: 0, ny: 1 }]);
  strips.push([{ y: h, r: rt, nr, ny }, { y: -h, r: rb, nr, ny }]);
  if (rb > 0) strips.push([{ y: -h, r: rb, nr: 0, ny: -1 }, { y: -h, r: 0, nr: 0, ny: -1 }]);
  return strips;
}

/** Rings with the solid on their LEFT: the outline counter-clockwise, holes clockwise (y-up). */
function orientRings(points: Vec2[], holes: Vec2[][]): Vec2[][] {
  const outer = ringArea(points) > 0 ? points : [...points].reverse();
  return [outer, ...holes.map((h) => (ringArea(h) < 0 ? h : [...h].reverse()))];
}

/** Every consecutive triple turns (not even nearly collinear: earcut would drop the middle point of an exactly
 *  straight run and leave a T-junction against the walls). */
function ringTurns(ring: Vec2[]): boolean {
  for (let i = 0; i < ring.length; i++) {
    const a = ring[(i + ring.length - 1) % ring.length], p = ring[i], b = ring[(i + 1) % ring.length];
    const ux = p[0] - a[0], uy = p[1] - a[1], vx = b[0] - p[0], vy = b[1] - p[1];
    const lu = Math.hypot(ux, uy), lv = Math.hypot(vx, vy);
    if (lu < 1e-9 || lv < 1e-9) return false;
    if (Math.abs(ux * vy - uy * vx) <= 1e-7 * lu * lv) return false;
  }
  return true;
}

/** Rings offset by `c` toward the solid (left side, mitred; a spike's mitre capped at 4c), or null when the
 *  result is not a clean polygon with holes (an edge flipped, rings touch or cross, a hole left the outline,
 *  a run went straight). */
function insetRings(rings: Vec2[][], c: number): Vec2[][] | null {
  const out: Vec2[][] = [];
  for (const ring of rings) {
    const n = ring.length;
    const r: Vec2[] = [];
    for (let i = 0; i < n; i++) {
      const a = ring[(i + n - 1) % n], p = ring[i], b = ring[(i + 1) % n];
      let e1x = p[0] - a[0], e1y = p[1] - a[1], e2x = b[0] - p[0], e2y = b[1] - p[1];
      const l1 = Math.hypot(e1x, e1y) || 1, l2 = Math.hypot(e2x, e2y) || 1;
      e1x /= l1; e1y /= l1; e2x /= l2; e2y /= l2;
      const n1x = -e1y, n1y = e1x, n2x = -e2y, n2y = e2x;
      let mx = n1x + n2x, my = n1y + n2y;
      const ml = Math.hypot(mx, my);
      if (ml < 1e-9) return null; // a hairpin: no inset direction
      mx /= ml; my /= ml;
      const cosHalf = mx * n1x + my * n1y;
      const len = Math.min(4 * c, c / Math.max(1e-6, cosHalf));
      r.push([p[0] + mx * len, p[1] + my * len]);
    }
    // Every inset edge keeps the direction of its source edge (no flipped / collapsed edge).
    for (let i = 0; i < n; i++) {
      const p = ring[i], q = ring[(i + 1) % n], pi = r[i], qi = r[(i + 1) % n];
      const dot = (q[0] - p[0]) * (qi[0] - pi[0]) + (q[1] - p[1]) * (qi[1] - pi[1]);
      if (!(dot > 0)) return null;
    }
    if (!ringTurns(r)) return null;
    out.push(r);
  }
  if (!(ringArea(out[0]) > 0)) return null;
  for (let k = 1; k < out.length; k++) if (!(ringArea(out[k]) < 0)) return null;
  try { assertSimplePolygon(out); } catch { return null; }
  return out;
}

/**
 * One extruded solid: `rings` (solid on the left) from z = -depth/2 to +depth/2, caps facing +Z / -Z. With a
 * chamfer c > 0 each cap is the ring set inset by c, joined to the full outline (at z = +-(depth/2 - c)) by a
 * 45-degree band; the chamfer halves (4 tries) until the inset is a clean polygon, else none. Returns the
 * chamfer used.
 */
function buildExtrudeSolid(b: MeshBuilder, rings: Vec2[][], depth: number, chamfer: number): number {
  let c = Math.min(Math.max(0, chamfer), depth * 0.45);
  let caps: Vec2[][] = rings;
  if (c > 0) {
    let inset: Vec2[][] | null = null;
    for (let k = 0; k < 5 && !inset; k++, c /= 2) inset = insetRings(rings, c);
    if (inset) { c *= 2; caps = inset; } else c = 0;
  }
  const zf = depth / 2, zb = -depth / 2;
  const zs = zf - c;
  const flat: number[] = [];
  const holeIdx: number[] = [];
  for (let r = 0; r < caps.length; r++) {
    if (r > 0) holeIdx.push(flat.length / 2);
    for (const p of caps[r]) flat.push(p[0], p[1]);
  }
  const tris = earcut(flat, holeIdx, 2);
  const n = flat.length / 2;
  const front: number[] = [], back: number[] = [];
  for (let i = 0; i < n; i++) front.push(b.vertex([flat[i * 2], flat[i * 2 + 1], zf], [0, 0, 1]));
  for (let i = 0; i < n; i++) back.push(b.vertex([flat[i * 2], flat[i * 2 + 1], zb], [0, 0, -1]));
  for (let t = 0; t < tris.length; t += 3) {
    b.tri(front[tris[t]], front[tris[t + 1]], front[tris[t + 2]]);
    b.tri(back[tris[t]], back[tris[t + 1]], back[tris[t + 2]]);
  }
  // Side walls: a ring with the solid on its left has (dy, -dx) pointing out of the solid.
  for (let r = 0; r < rings.length; r++) {
    const ring = rings[r];
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i], q = ring[(i + 1) % ring.length];
      const ex = q[0] - p[0], ey = q[1] - p[1];
      const el = Math.hypot(ex, ey) || 1;
      const ox = ey / el, oy = -ex / el;
      const nrm: Vec3 = [ey, -ex, 0]; // normalized by vertex() (the B94 extrude's exact arithmetic)
      const fp = b.vertex([p[0], p[1], zs], nrm), fq = b.vertex([q[0], q[1], zs], nrm);
      const bq = b.vertex([q[0], q[1], -zs], nrm), bp = b.vertex([p[0], p[1], -zs], nrm);
      b.tri(fp, fq, bq);
      b.tri(fp, bq, bp);
      if (c > 0) {
        // 45-degree bands: the outline edge at +-zs to the inset edge at +-depth/2.
        const pi = caps[r][i], qi = caps[r][(i + 1) % ring.length];
        for (const s of [1, -1]) {
          const nb: Vec3 = [ox, oy, s];
          const a0 = b.vertex([p[0], p[1], s * zs], nb), a1 = b.vertex([q[0], q[1], s * zs], nb);
          const c1 = b.vertex([qi[0], qi[1], s * zf], nb), c0 = b.vertex([pi[0], pi[1], s * zf], nb);
          b.tri(a0, a1, c1);
          b.tri(a0, c1, c0);
        }
      }
    }
  }
  return c;
}

function buildExtrude(b: MeshBuilder, points: Vec2[], holes: Vec2[][], depth: number): void {
  buildExtrudeSolid(b, orientRings(points, holes), depth, 0);
}

/** B96: every glyph island of a text3d source, extruded (one closed solid per island). */
function buildText3D(b: MeshBuilder, shapes: Scene3DTextShape[], depth: number, chamfer: number): void {
  for (const sh of shapes) buildExtrudeSolid(b, orientRings(sh.outer, sh.holes ?? []), depth, chamfer);
}

/** The chamfer each glyph island of a text3d source really gets (the requested one, or less on thin parts). */
export function text3dChamfers(src: Extract<Scene3DMeshSource, { kind: 'text3d' }>): number[] {
  return src.shapes.map((sh) => buildExtrudeSolid(new MeshBuilder(), orientRings(sh.outer, sh.holes ?? []), src.depth, src.chamfer));
}

// Icosahedron (12 vertices, 20 faces) for the B96 rock.
const ICO_T = (1 + Math.sqrt(5)) / 2;
const ICO_V: Vec3[] = [
  [-1, ICO_T, 0], [1, ICO_T, 0], [-1, -ICO_T, 0], [1, -ICO_T, 0],
  [0, -1, ICO_T], [0, 1, ICO_T], [0, -1, -ICO_T], [0, 1, -ICO_T],
  [ICO_T, 0, -1], [ICO_T, 0, 1], [-ICO_T, 0, -1], [-ICO_T, 0, 1],
];
const ICO_F: [number, number, number][] = [
  [0, 11, 5], [0, 5, 1], [0, 1, 7], [0, 7, 10], [0, 10, 11], [1, 5, 9], [5, 11, 4], [11, 10, 2], [10, 7, 6], [7, 1, 8],
  [3, 9, 4], [3, 4, 2], [3, 2, 6], [3, 6, 8], [3, 8, 9], [4, 9, 5], [2, 4, 11], [6, 2, 10], [8, 6, 7], [9, 8, 1],
];

/** B96 rock: a subdivided icosahedron, each vertex pushed along its ray by a seeded factor. Scaling along rays
 *  keeps every face's orientation as seen from the centre, so the jittered solid stays a valid closed mesh. */
function buildRock(b: MeshBuilder, radius: number, detail: number, seed: number, roughness: number): void {
  const verts: Vec3[] = ICO_V.map((v) => { const l = Math.hypot(v[0], v[1], v[2]); return [v[0] / l, v[1] / l, v[2] / l]; });
  let faces = ICO_F.map((f) => [...f] as [number, number, number]);
  for (let d = 0; d < detail; d++) {
    const mid = new Map<string, number>();
    const m = (a: number, c: number): number => {
      const key = a < c ? `${a}_${c}` : `${c}_${a}`;
      const hit = mid.get(key);
      if (hit !== undefined) return hit;
      const p = verts[a], q = verts[c];
      const x = p[0] + q[0], y = p[1] + q[1], z = p[2] + q[2];
      const l = Math.hypot(x, y, z) || 1;
      verts.push([x / l, y / l, z / l]);
      mid.set(key, verts.length - 1);
      return verts.length - 1;
    };
    const next: [number, number, number][] = [];
    for (const [a, c, e] of faces) {
      const ab = m(a, c), bc = m(c, e), ca = m(e, a);
      next.push([a, ab, ca], [c, bc, ab], [e, ca, bc], [ab, bc, ca]);
    }
    faces = next;
  }
  const rnd = mulberry32((seed * 2654435761) >>> 0);
  const ids = verts.map((v) => {
    const k = radius * (1 + roughness * (2 * rnd() - 1));
    return b.vertex([v[0] * k, v[1] * k, v[2] * k], v);
  });
  for (const [a, c, e] of faces) b.tri(ids[a], ids[c], ids[e]);
}

/** Split every triangle into its own three vertices carrying the face normal (flat / low-poly shading). */
export function flattenMesh(positions: ArrayLike<number>, indices: ArrayLike<number>): { positions: number[]; normals: number[]; indices: number[] } {
  const pos: number[] = [], nrm: number[] = [], idx: number[] = [];
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t] * 3, b = indices[t + 1] * 3, c = indices[t + 2] * 3;
    const e1x = positions[b] - positions[a], e1y = positions[b + 1] - positions[a + 1], e1z = positions[b + 2] - positions[a + 2];
    const e2x = positions[c] - positions[a], e2y = positions[c + 1] - positions[a + 1], e2z = positions[c + 2] - positions[a + 2];
    let nx = e1y * e2z - e1z * e2y, ny = e1z * e2x - e1x * e2z, nz = e1x * e2y - e1y * e2x;
    const l = Math.hypot(nx, ny, nz) || 1;
    nx /= l; ny /= l; nz /= l;
    for (const v of [a, b, c]) {
      pos.push(positions[v], positions[v + 1], positions[v + 2]);
      nrm.push(nx, ny, nz);
      idx.push(idx.length);
    }
  }
  return { positions: pos, normals: nrm, indices: idx };
}

function meshBounds(pos: ArrayLike<number>): { min: Vec3; max: Vec3 } {
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      if (pos[i + k] < min[k]) min[k] = pos[i + k];
      if (pos[i + k] > max[k]) max[k] = pos[i + k];
    }
  }
  return { min, max };
}

/** B100: the depth plane's relief (depthPlane.ts), with UVs + per-vertex alpha. A malformed grid (never produced
 *  by normalizeMeshSource) gives an empty mesh. */
function buildDepthPlaneMesh(src: Extract<Scene3DMeshSource, { kind: 'depthPlane' }>, key: string): Scene3DMeshData {
  const g = buildDepthPlaneGeometry(src);
  const positions = g?.positions ?? new Float32Array(0);
  return {
    key,
    positions,
    normals: g?.normals ?? new Float32Array(0),
    indices: g?.indices ?? new Uint32Array(0),
    vertexCount: positions.length / 3,
    triangleCount: (g?.indices.length ?? 0) / 3,
    bounds: positions.length ? meshBounds(positions) : { min: [0, 0, 0], max: [0, 0, 0] },
    closed: false,
    uvs: g?.uvs ?? new Float32Array(0),
    alphas: g?.alphas ?? new Float32Array(0),
    minAlpha: g?.minAlpha ?? 1,
    projection: { eye: depthPlaneEyeDistance(src), offsetX: src.offsetX ?? 0, offsetY: src.offsetY ?? 0, width: src.width, height: depthPlaneHeight(src) },
  };
}

/** Build a mesh (uncached). `smooth` only matters for curved primitives. */
export function buildScene3DMesh(src: Scene3DMeshSource, smooth = false): Scene3DMeshData {
  if (src.kind === 'depthPlane') return buildDepthPlaneMesh(src, scene3dMeshKey(src, smooth));
  const b = new MeshBuilder();
  switch (src.kind) {
    case 'box': buildBox(b, src.width, src.height, src.depth); break;
    case 'plane': buildPlane(b, src.width, src.depth); break;
    case 'sphere': buildLathe(b, sphereStrips(src.radius, src.rings), src.segments); break;
    case 'capsule': buildLathe(b, capsuleStrips(src.radius, src.length, src.rings), src.segments); break;
    case 'cylinder': buildLathe(b, cylinderStrips(src.radiusTop, src.radiusBottom, src.height), src.segments); break;
    case 'cone': buildLathe(b, cylinderStrips(0, src.radius, src.height), src.segments); break;
    case 'extrude': buildExtrude(b, src.points, src.holes ?? [], src.depth); break;
    case 'rock': buildRock(b, src.radius, src.detail, src.seed, src.roughness); break;
    case 'text3d': buildText3D(b, src.shapes, src.depth, src.chamfer); break;
  }
  let pos: number[] = b.pos, nrm: number[] = b.nrm, idx: number[] = b.idx;
  // Curved primitives are flat-faceted unless smooth; a rock is always faceted (its vertex normals are radial).
  if ((isCurvedPrimitive(src.kind) && !smooth) || src.kind === 'rock') ({ positions: pos, normals: nrm, indices: idx } = flattenMesh(b.pos, b.idx));
  const mesh: Scene3DMeshData = {
    key: scene3dMeshKey(src, smooth),
    positions: Float32Array.from(pos),
    normals: Float32Array.from(nrm),
    indices: Uint32Array.from(idx),
    vertexCount: pos.length / 3,
    triangleCount: idx.length / 3,
    bounds: meshBounds(pos),
    closed: src.kind !== 'plane',
  };
  if (src.kind === 'plane') {
    // B100: a plane takes a texture too (seen from above with the default camera: u along +X, v along +Z, so the
    // picture's top edge is the far edge).
    const n = mesh.vertexCount;
    const uvs = new Float32Array(n * 2);
    for (let i = 0; i < n; i++) {
      uvs[i * 2] = pos[i * 3] / src.width + 0.5;
      uvs[i * 2 + 1] = pos[i * 3 + 2] / src.depth + 0.5;
    }
    mesh.uvs = uvs;
    mesh.alphas = new Float32Array(n).fill(1);
    mesh.minAlpha = 1;
  }
  return mesh;
}

// Sources are immutable document values (an edit makes a new object), so the JSON of one object never changes:
// memoizing it by identity keeps a big text3d source from being re-stringified every frame. The key is the
// same string as JSON.stringify([src, tag]).
const SOURCE_JSON = new WeakMap<object, string>();

/** The cache key of a mesh: its full source + the shading that changes the vertex data. */
export function scene3dMeshKey(src: Scene3DMeshSource, smooth = false): string {
  let json = SOURCE_JSON.get(src);
  if (json === undefined) { json = JSON.stringify(src); SOURCE_JSON.set(src, json); }
  return `[${json},"${isCurvedPrimitive(src.kind) && smooth ? 'smooth' : 'flat'}"]`;
}

const MESH_CACHE = new Map<string, Scene3DMeshData>();
const MESH_CACHE_MAX = 256;

/** The mesh for a source, built once and reused (LRU, 256 entries). Deterministic: a rebuild after an
 *  eviction is byte-identical, so cache state never changes a frame. */
export function getScene3DMesh(src: Scene3DMeshSource, smooth = false): Scene3DMeshData {
  const key = scene3dMeshKey(src, smooth);
  const hit = MESH_CACHE.get(key);
  if (hit) {
    MESH_CACHE.delete(key);
    MESH_CACHE.set(key, hit);
    return hit;
  }
  const mesh = buildScene3DMesh(src, smooth);
  MESH_CACHE.set(key, mesh);
  if (MESH_CACHE.size > MESH_CACHE_MAX) {
    const oldest = MESH_CACHE.keys().next().value;
    if (oldest !== undefined) MESH_CACHE.delete(oldest);
  }
  return mesh;
}
