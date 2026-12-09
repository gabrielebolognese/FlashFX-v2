// Scene3D mesh builders (B94): parametric primitives -> indexed triangle meshes with outward unit normals,
// counter-clockwise front faces and (except the plane) watertight topology. Pure (earcut is the only import,
// the same triangulator the pen-path fill uses), deterministic, cached by source + shading so a frame never
// rebuilds a mesh it already has. Curved primitives are built with smooth normals and split into flat facets
// unless the node asks for smooth shading (`flattenMesh`: one vertex per triangle corner, face normals).

import earcut from 'earcut';
import type { Vec2, Vec3 } from '../mat4';
import type { Scene3DMeshData, Scene3DMeshSource, Scene3DPrimitiveKind } from './types';
import { SCENE3D_PRIMITIVES } from './types';

const MIN_SIZE = 1e-4;
const MAX_SIZE = 1e5;
const MAX_POLYGON_POINTS = 2048;
const MAX_HOLES = 64;

/** Default parameters per primitive (a new node of that kind before any patch). */
export const SCENE3D_MESH_DEFAULTS: { [K in Scene3DPrimitiveKind]: Extract<Scene3DMeshSource, { kind: K }> } = {
  box: { kind: 'box', width: 1, height: 1, depth: 1 },
  sphere: { kind: 'sphere', radius: 0.5, segments: 16, rings: 10 },
  cylinder: { kind: 'cylinder', radiusTop: 0.5, radiusBottom: 0.5, height: 1, segments: 16 },
  cone: { kind: 'cone', radius: 0.5, height: 1, segments: 16 },
  capsule: { kind: 'capsule', radius: 0.3, length: 0.8, segments: 16, rings: 4 },
  plane: { kind: 'plane', width: 10, depth: 10 },
  extrude: { kind: 'extrude', points: [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]], depth: 0.3 },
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

function buildExtrude(b: MeshBuilder, points: Vec2[], holes: Vec2[][], depth: number): void {
  const outer = ringArea(points) > 0 ? points : [...points].reverse();
  const inner = holes.map((h) => (ringArea(h) < 0 ? h : [...h].reverse()));
  const rings = [outer, ...inner];
  const flat: number[] = [];
  const holeIdx: number[] = [];
  for (let r = 0; r < rings.length; r++) {
    if (r > 0) holeIdx.push(flat.length / 2);
    for (const p of rings[r]) flat.push(p[0], p[1]);
  }
  const tris = earcut(flat, holeIdx, 2);
  const zf = depth / 2, zb = -depth / 2;
  const n = flat.length / 2;
  const front: number[] = [], back: number[] = [];
  for (let i = 0; i < n; i++) front.push(b.vertex([flat[i * 2], flat[i * 2 + 1], zf], [0, 0, 1]));
  for (let i = 0; i < n; i++) back.push(b.vertex([flat[i * 2], flat[i * 2 + 1], zb], [0, 0, -1]));
  for (let t = 0; t < tris.length; t += 3) {
    b.tri(front[tris[t]], front[tris[t + 1]], front[tris[t + 2]]);
    b.tri(back[tris[t]], back[tris[t + 1]], back[tris[t + 2]]);
  }
  // Side walls: a CCW outline / CW hole has the solid on its left, so (dy, -dx) points out of the solid.
  for (const ring of rings) {
    for (let i = 0; i < ring.length; i++) {
      const p = ring[i], q = ring[(i + 1) % ring.length];
      const nrm: Vec3 = [q[1] - p[1], -(q[0] - p[0]), 0];
      const fp = b.vertex([p[0], p[1], zf], nrm), fq = b.vertex([q[0], q[1], zf], nrm);
      const bq = b.vertex([q[0], q[1], zb], nrm), bp = b.vertex([p[0], p[1], zb], nrm);
      b.tri(fp, fq, bq);
      b.tri(fp, bq, bp);
    }
  }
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

/** Build a mesh (uncached). `smooth` only matters for curved primitives. */
export function buildScene3DMesh(src: Scene3DMeshSource, smooth = false): Scene3DMeshData {
  const b = new MeshBuilder();
  switch (src.kind) {
    case 'box': buildBox(b, src.width, src.height, src.depth); break;
    case 'plane': buildPlane(b, src.width, src.depth); break;
    case 'sphere': buildLathe(b, sphereStrips(src.radius, src.rings), src.segments); break;
    case 'capsule': buildLathe(b, capsuleStrips(src.radius, src.length, src.rings), src.segments); break;
    case 'cylinder': buildLathe(b, cylinderStrips(src.radiusTop, src.radiusBottom, src.height), src.segments); break;
    case 'cone': buildLathe(b, cylinderStrips(0, src.radius, src.height), src.segments); break;
    case 'extrude': buildExtrude(b, src.points, src.holes ?? [], src.depth); break;
  }
  let pos: number[] = b.pos, nrm: number[] = b.nrm, idx: number[] = b.idx;
  if (isCurvedPrimitive(src.kind) && !smooth) ({ positions: pos, normals: nrm, indices: idx } = flattenMesh(b.pos, b.idx));
  const min: Vec3 = [Infinity, Infinity, Infinity], max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      if (pos[i + k] < min[k]) min[k] = pos[i + k];
      if (pos[i + k] > max[k]) max[k] = pos[i + k];
    }
  }
  return {
    key: scene3dMeshKey(src, smooth),
    positions: Float32Array.from(pos),
    normals: Float32Array.from(nrm),
    indices: Uint32Array.from(idx),
    vertexCount: pos.length / 3,
    triangleCount: idx.length / 3,
    bounds: { min, max },
    closed: src.kind !== 'plane',
  };
}

/** The cache key of a mesh: its full source + the shading that changes the vertex data. */
export function scene3dMeshKey(src: Scene3DMeshSource, smooth = false): string {
  return JSON.stringify([src, isCurvedPrimitive(src.kind) && smooth ? 'smooth' : 'flat']);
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
