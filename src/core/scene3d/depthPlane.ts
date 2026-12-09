// B100 depth plane (Impact track): a picture + its depth map -> a 2.5D relief mesh for the Scene3D mesh pass, plus
// the depth-map maths the bake uses (robust normalization, area resampling onto the vertex grid, the 16-bit grid
// codec) and the texture sampling the CPU raster twin uses. Pure (no DOM / WebGPU), deterministic, frame-free.
//
// Geometry (see the depthPlane mesh source in types.ts): a virtual camera with its eye at local (0, 0, D) looks
// down -Z at the far plane z = 0, which holds the picture (width W, height H = W / aspect, centred on (ox, oy) =
// the optional offsets, u right, v down). Vertex (i, j) of the cols x rows grid has the picture position
// p = (ox + (u - 0.5) W, oy + (0.5 - v) H, 0) and depth d (0 far .. 1 near). Its relative disparity is q = 1 + d k with k = depthScale / (1 - depthScale), and
// it sits on the ray from the eye through p at distance D / q:   P = eye + (p - eye) / q.
// So every vertex projects through the eye onto its own picture position (the picture looks flat and undistorted
// from there) and the nearest point (d = 1) is (1 - depthScale) x D from the eye. Monocular depth models predict
// affine-invariant inverse depth (disparity), which is linear in q, so the normalized prediction maps straight on.
//
// A triangle spans a depth discontinuity when q varies by more than `edgeThreshold` across it: under a sideways
// camera move b the screen-space stretch of a triangle is proportional to b x (max q - min q) / D, so the threshold
// reads directly as "how much a triangle may tear open". 'fill' (default) replaces such a triangle by a copy whose
// NEAR vertices (q - min q > half its jump) are pushed back along their eye rays to the triangle's far depth (one
// shared back copy per vertex, at the farthest depth any of its torn triangles asks for; far vertices are reused,
// so the fill joins the background without cracks): from the eye the picture stays whole (the projected texture
// does not change along a ray), and a camera move slides the foreground over a background that carries the edge
// pixels instead of a stretched rubber band. 'cut' drops those triangles, 'fade' drops them and fades the vertices
// near them (alpha = 1 - smoothstep(0.5, 1, jump / threshold), max over the incident triangles), 'keep' leaves the
// rubber sheet.

import type { Vec3 } from '../mat4';
import type { Scene3DDepthEdge, Scene3DDepthGrid, Scene3DMeshSource } from './types';

export type DepthPlaneSource = Extract<Scene3DMeshSource, { kind: 'depthPlane' }>;

/** Vertex grid limits (per side). 256 x 256 = 65536 vertices, ~130k triangles. */
export const DEPTH_GRID_MIN = 2;
export const DEPTH_GRID_MAX = 256;
/** Default vertex count along the picture's long side. */
export const DEPTH_GRID_DEFAULT = 160;
export const DEPTH_SCALE_MAX = 0.95;
export const DEPTH_FOV_MIN = 1;
export const DEPTH_FOV_MAX = 150;
export const DEPTH_EDGE_THRESHOLD_DEFAULT = 0.05;

export const DEPTH_PLANE_DEFAULTS: Omit<DepthPlaneSource, 'kind' | 'grid'> = {
  width: 4,
  aspect: 16 / 9,
  fov: 35,
  depthScale: 0.5,
  edge: 'fill',
  edgeThreshold: DEPTH_EDGE_THRESHOLD_DEFAULT,
};

// ---------------------------------------------------------------------------------------------
// Grid codec: base64 of little-endian uint16 (0 far .. 65535 near), row-major from the top row.
// ---------------------------------------------------------------------------------------------

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_INDEX = (() => {
  const t = new Int16Array(128).fill(-1);
  for (let i = 0; i < B64.length; i++) t[B64.charCodeAt(i)] = i;
  return t;
})();

export function bytesToBase64(bytes: Uint8Array): string {
  const parts: string[] = [];
  let line = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i], b = i + 1 < bytes.length ? bytes[i + 1] : 0, c = i + 2 < bytes.length ? bytes[i + 2] : 0;
    const n = (a << 16) | (b << 8) | c;
    line += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (i + 1 < bytes.length ? B64[(n >> 6) & 63] : '=') + (i + 2 < bytes.length ? B64[n & 63] : '=');
    if (line.length >= 8192) { parts.push(line); line = ''; }
  }
  parts.push(line);
  return parts.join('');
}

/** Decode base64 (no whitespace); null on a malformed string. */
export function base64ToBytes(s: string): Uint8Array | null {
  if (typeof s !== 'string' || s.length % 4 !== 0) return null;
  const pad = s.endsWith('==') ? 2 : s.endsWith('=') ? 1 : 0;
  const out = new Uint8Array((s.length / 4) * 3 - pad);
  let o = 0;
  for (let i = 0; i < s.length; i += 4) {
    const v: number[] = [];
    for (let k = 0; k < 4; k++) {
      const ch = s.charCodeAt(i + k);
      if (ch === 61 /* = */ && i + k >= s.length - pad) { v.push(0); continue; }
      const x = ch < 128 ? B64_INDEX[ch] : -1;
      if (x < 0) return null;
      v.push(x);
    }
    const n = (v[0] << 18) | (v[1] << 12) | (v[2] << 6) | v[3];
    if (o < out.length) out[o++] = (n >> 16) & 255;
    if (o < out.length) out[o++] = (n >> 8) & 255;
    if (o < out.length) out[o++] = n & 255;
  }
  return out;
}

/** Bake depth values (0 far .. 1 near, clamped; NaN = 0) into a grid. */
export function encodeDepthGrid(values: ArrayLike<number>, cols: number, rows: number): Scene3DDepthGrid {
  if (!Number.isInteger(cols) || !Number.isInteger(rows) || cols < DEPTH_GRID_MIN || rows < DEPTH_GRID_MIN || cols > DEPTH_GRID_MAX || rows > DEPTH_GRID_MAX) {
    throw new Error(`a depth grid is ${DEPTH_GRID_MIN}..${DEPTH_GRID_MAX} vertices per side (got ${cols} x ${rows})`);
  }
  if (values.length !== cols * rows) throw new Error(`a ${cols} x ${rows} depth grid needs ${cols * rows} values (got ${values.length})`);
  const bytes = new Uint8Array(cols * rows * 2);
  for (let i = 0; i < cols * rows; i++) {
    const v = values[i];
    const q = Number.isFinite(v) ? Math.round(Math.min(1, Math.max(0, v)) * 65535) : 0;
    bytes[i * 2] = q & 255;
    bytes[i * 2 + 1] = q >> 8;
  }
  return { cols, rows, data: bytesToBase64(bytes) };
}

const DECODED = new Map<string, Float32Array>();
const DECODED_MAX = 16;

/** The grid's values (0..1, row-major from the top), or null when it is malformed. Cached by content. */
export function decodeDepthGrid(grid: Scene3DDepthGrid): Float32Array | null {
  if (!grid || !Number.isInteger(grid.cols) || !Number.isInteger(grid.rows)) return null;
  const { cols, rows } = grid;
  if (cols < DEPTH_GRID_MIN || rows < DEPTH_GRID_MIN || cols > DEPTH_GRID_MAX || rows > DEPTH_GRID_MAX) return null;
  const key = `${cols}x${rows}:${grid.data}`;
  const hit = DECODED.get(key);
  if (hit) return hit;
  const bytes = base64ToBytes(grid.data);
  if (!bytes || bytes.length !== cols * rows * 2) return null;
  const out = new Float32Array(cols * rows);
  for (let i = 0; i < out.length; i++) out[i] = (bytes[i * 2] | (bytes[i * 2 + 1] << 8)) / 65535;
  DECODED.set(key, out);
  if (DECODED.size > DECODED_MAX) {
    const oldest = DECODED.keys().next().value;
    if (oldest !== undefined) DECODED.delete(oldest);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Geometry
// ---------------------------------------------------------------------------------------------

/** Picture height (scene units). */
export function depthPlaneHeight(src: Pick<DepthPlaneSource, 'width' | 'aspect'>): number {
  return src.width / Math.max(1e-6, src.aspect);
}

/** Distance D from the virtual eye to the far plane. */
export function depthPlaneEyeDistance(src: Pick<DepthPlaneSource, 'width' | 'aspect' | 'fov'>): number {
  return depthPlaneHeight(src) / (2 * Math.tan((Math.min(DEPTH_FOV_MAX, Math.max(DEPTH_FOV_MIN, src.fov)) * Math.PI) / 360));
}

/** k of q = 1 + d k. */
export function depthPlaneK(depthScale: number): number {
  const s = Math.min(DEPTH_SCALE_MAX, Math.max(0, Number.isFinite(depthScale) ? depthScale : 0));
  return s / (1 - s);
}

/** Relative disparity (D / distance) of depth d. */
export function depthPlaneDisparity(depthScale: number, d: number): number {
  return 1 + Math.min(1, Math.max(0, d)) * depthPlaneK(depthScale);
}

/** The local position of picture point (u, v) (0..1, v down) at depth d. */
export function depthPlanePoint(src: Pick<DepthPlaneSource, 'width' | 'aspect' | 'fov' | 'depthScale' | 'offsetX' | 'offsetY'>, u: number, v: number, d: number): Vec3 {
  const H = depthPlaneHeight(src);
  const D = depthPlaneEyeDistance(src);
  const s = 1 / depthPlaneDisparity(src.depthScale, d);
  return [((src.offsetX ?? 0) + (u - 0.5) * src.width) * s, ((src.offsetY ?? 0) + (0.5 - v) * H) * s, D * (1 - s)];
}

/** B100: the picture UV (u right, v down) a local surface point projects onto from the virtual eye: the texture
 *  lookup of a depth plane (core twin of the textured WGSL's surfaceUV). */
export function depthPlaneProjectUV(proj: { eye: number; offsetX: number; offsetY: number; width: number; height: number }, x: number, y: number, z: number): [number, number] {
  const s = proj.eye / Math.max(1e-6, proj.eye - z);
  return [(x * s - proj.offsetX) / proj.width + 0.5, 0.5 - (y * s - proj.offsetY) / proj.height];
}

export interface DepthPlaneGeometry {
  positions: Float32Array;
  normals: Float32Array;
  uvs: Float32Array;
  alphas: Float32Array;
  indices: Uint32Array;
  /** Triangles torn at depth discontinuities (dropped, or replaced by their back fill). */
  cut: number;
  /** 'fill': back-fill triangles added (= cut) and the back copies of near vertices appended after the grid. */
  filled: number;
  backVertices: number;
  minAlpha: number;
}

/** A unit-length cross product (or +Z for a degenerate one). */
function unitCross(ax: number, ay: number, az: number, bx: number, by: number, bz: number): Vec3 {
  const x = ay * bz - az * by, y = az * bx - ax * bz, z = ax * by - ay * bx;
  const l = Math.hypot(x, y, z);
  return l > 1e-20 ? [x / l, y / l, z / l] : [0, 0, 1];
}

/** Build the relief. Returns null when the grid is malformed. */
export function buildDepthPlaneGeometry(src: DepthPlaneSource): DepthPlaneGeometry | null {
  const depth = decodeDepthGrid(src.grid);
  if (!depth) return null;
  const { cols, rows } = src.grid;
  const n = cols * rows;
  const H = depthPlaneHeight(src);
  const D = depthPlaneEyeDistance(src);
  const k = depthPlaneK(src.depthScale);
  const ox = src.offsetX ?? 0, oy = src.offsetY ?? 0;
  const positions = new Float32Array(n * 3);
  const uvs = new Float32Array(n * 2);
  const q = new Float64Array(n);
  for (let j = 0; j < rows; j++) {
    const v = j / (rows - 1);
    for (let i = 0; i < cols; i++) {
      const u = i / (cols - 1);
      const id = j * cols + i;
      const qi = 1 + depth[id] * k;
      const s = 1 / qi;
      q[id] = qi;
      positions[id * 3] = (ox + (u - 0.5) * src.width) * s;
      positions[id * 3 + 1] = (oy + (0.5 - v) * H) * s;
      positions[id * 3 + 2] = D * (1 - s);
      uvs[id * 2] = u;
      uvs[id * 2 + 1] = v;
    }
  }
  // Smooth normals from the grid neighbours (one-sided at the border): d/du x d/dv(up).
  const normals = new Float32Array(n * 3);
  for (let j = 0; j < rows; j++) {
    for (let i = 0; i < cols; i++) {
      const l = j * cols + Math.max(0, i - 1), r = j * cols + Math.min(cols - 1, i + 1);
      const up = Math.max(0, j - 1) * cols + i, dn = Math.min(rows - 1, j + 1) * cols + i;
      const nn = unitCross(
        positions[r * 3] - positions[l * 3], positions[r * 3 + 1] - positions[l * 3 + 1], positions[r * 3 + 2] - positions[l * 3 + 2],
        positions[up * 3] - positions[dn * 3], positions[up * 3 + 1] - positions[dn * 3 + 1], positions[up * 3 + 2] - positions[dn * 3 + 2],
      );
      const id = j * cols + i;
      normals[id * 3] = nn[0]; normals[id * 3 + 1] = nn[1]; normals[id * 3 + 2] = nn[2];
    }
  }
  // Triangles: per cell (a top-left, b bottom-left, c bottom-right, d top-right): (a, b, c) and (a, c, d), both
  // counter-clockwise seen from the eye (+Z).
  const edge: Scene3DDepthEdge = src.edge;
  const thr = Math.max(1e-6, src.edgeThreshold);
  const idx: number[] = [];
  const worst = edge === 'fade' ? new Float64Array(n) : null;
  const torn: number[] = [];
  let cut = 0;
  const tri = (a: number, b: number, c: number) => {
    const jump = Math.max(q[a], q[b], q[c]) - Math.min(q[a], q[b], q[c]);
    const rel = jump / thr;
    if (worst) {
      if (rel > worst[a]) worst[a] = rel;
      if (rel > worst[b]) worst[b] = rel;
      if (rel > worst[c]) worst[c] = rel;
    }
    if (edge !== 'keep' && jump > thr) { cut++; if (edge === 'fill') torn.push(a, b, c); return; }
    idx.push(a, b, c);
  };
  for (let j = 0; j < rows - 1; j++) {
    for (let i = 0; i < cols - 1; i++) {
      const a = j * cols + i, b = (j + 1) * cols + i, c = (j + 1) * cols + i + 1, d = j * cols + i + 1;
      tri(a, b, c);
      tri(a, c, d);
    }
  }
  // 'fill': back copies of the near vertices of torn triangles (at the farthest depth asked for), then the fill
  // triangles (far vertices shared with the grid, near ones replaced by their back copy).
  const backQ = new Map<number, number>();
  const isNear = (v: number, t: number) => q[v] - Math.min(q[torn[t]], q[torn[t + 1]], q[torn[t + 2]]) > 0.5 * (Math.max(q[torn[t]], q[torn[t + 1]], q[torn[t + 2]]) - Math.min(q[torn[t]], q[torn[t + 1]], q[torn[t + 2]]));
  for (let t = 0; t < torn.length; t += 3) {
    const qmin = Math.min(q[torn[t]], q[torn[t + 1]], q[torn[t + 2]]);
    for (let k = 0; k < 3; k++) {
      const v = torn[t + k];
      if (isNear(v, t)) backQ.set(v, Math.min(backQ.get(v) ?? Infinity, qmin));
    }
  }
  const backIndex = new Map<number, number>();
  const extraPos: number[] = [], extraNrm: number[] = [], extraUv: number[] = [];
  for (const [v, qb] of backQ) {
    const i = v % cols, j = (v - i) / cols;
    const s = 1 / qb;
    backIndex.set(v, n + extraPos.length / 3);
    extraPos.push((ox + (i / (cols - 1) - 0.5) * src.width) * s, (oy + (0.5 - j / (rows - 1)) * H) * s, D * (1 - s));
    extraNrm.push(normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2]);
    extraUv.push(uvs[v * 2], uvs[v * 2 + 1]);
  }
  for (let t = 0; t < torn.length; t += 3) {
    for (let k = 0; k < 3; k++) {
      const v = torn[t + k];
      idx.push(isNear(v, t) ? backIndex.get(v)! : v);
    }
  }
  const total = n + extraPos.length / 3;
  const allPos = extraPos.length ? new Float32Array(total * 3) : positions;
  const allNrm = extraPos.length ? new Float32Array(total * 3) : normals;
  const allUv = extraPos.length ? new Float32Array(total * 2) : uvs;
  if (extraPos.length) {
    allPos.set(positions); allPos.set(extraPos, n * 3);
    allNrm.set(normals); allNrm.set(extraNrm, n * 3);
    allUv.set(uvs); allUv.set(extraUv, n * 2);
  }
  const alphas = new Float32Array(total).fill(1);
  let minAlpha = 1;
  if (worst) {
    for (let i = 0; i < n; i++) {
      const t = Math.min(1, Math.max(0, (worst[i] - 0.5) / 0.5));
      const a = 1 - t * t * (3 - 2 * t);
      alphas[i] = a;
      if (a < minAlpha) minAlpha = a;
    }
  }
  return { positions: allPos, normals: allNrm, uvs: allUv, alphas, indices: Uint32Array.from(idx), cut, filled: edge === 'fill' ? torn.length / 3 : 0, backVertices: backQ.size, minAlpha };
}

// ---------------------------------------------------------------------------------------------
// Depth maps (the bake)
// ---------------------------------------------------------------------------------------------

/** Vertex grid size for a picture aspect: `resolution` vertices along the long side. */
export function depthGridSize(aspect: number, resolution = DEPTH_GRID_DEFAULT): { cols: number; rows: number } {
  const res = Math.min(DEPTH_GRID_MAX, Math.max(DEPTH_GRID_MIN, Math.round(Number.isFinite(resolution) ? resolution : DEPTH_GRID_DEFAULT)));
  const a = Number.isFinite(aspect) && aspect > 0 ? aspect : 1;
  const short = (long: number, ratio: number) => Math.min(DEPTH_GRID_MAX, Math.max(DEPTH_GRID_MIN, Math.round((long - 1) * ratio) + 1));
  return a >= 1 ? { cols: res, rows: short(res, 1 / a) } : { cols: short(res, a), rows: res };
}

/**
 * Robust 0..1 normalization of a raw prediction (larger = nearer): the `low` / `high` quantiles map to 0 / 1 (a
 * few outlier pixels never squash the range), values clamped; non-finite values count as the far end. A flat
 * map gives zeros. The quantiles are exact over a deterministic strided sample (at most 2^18 values), so even a
 * single extreme value cannot move them.
 */
export function normalizeDepthMap(raw: ArrayLike<number>, opts: { low?: number; high?: number } = {}): Float32Array {
  const low = Math.min(0.49, Math.max(0, opts.low ?? 0.005));
  const high = Math.max(0.51, Math.min(1, opts.high ?? 0.995));
  const n = raw.length;
  const out = new Float32Array(n);
  let finite = 0;
  for (let i = 0; i < n; i++) if (Number.isFinite(raw[i])) finite++;
  if (finite === 0) return out;
  const stride = Math.max(1, Math.ceil(finite / 262144));
  const sample: number[] = [];
  let seen = 0;
  for (let i = 0; i < n; i++) {
    const v = raw[i];
    if (!Number.isFinite(v)) continue;
    if (seen++ % stride === 0) sample.push(v);
  }
  const sorted = Float64Array.from(sample).sort();
  const q = (p: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))))];
  let lo = q(low), hi = q(high);
  if (!(hi - lo > 1e-12)) { lo = sorted[0]; hi = sorted[sorted.length - 1]; }
  if (!(hi - lo > 1e-12)) return out;
  const inv = 1 / (hi - lo);
  for (let i = 0; i < n; i++) {
    const v = raw[i];
    out[i] = Number.isFinite(v) ? Math.min(1, Math.max(0, (v - lo) * inv)) : 0;
  }
  return out;
}

/** Bilinear resample (pixel centres) of a single-channel map; used to bring a model output to the picture size. */
export function resampleMapBilinear(src: ArrayLike<number>, sw: number, sh: number, dw: number, dh: number): Float32Array {
  const out = new Float32Array(dw * dh);
  for (let y = 0; y < dh; y++) {
    const fy = Math.min(sh - 1, Math.max(0, ((y + 0.5) * sh) / dh - 0.5));
    const y0 = Math.floor(fy), y1 = Math.min(sh - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < dw; x++) {
      const fx = Math.min(sw - 1, Math.max(0, ((x + 0.5) * sw) / dw - 0.5));
      const x0 = Math.floor(fx), x1 = Math.min(sw - 1, x0 + 1), tx = fx - x0;
      const a = src[y0 * sw + x0] * (1 - tx) + src[y0 * sw + x1] * tx;
      const b = src[y1 * sw + x0] * (1 - tx) + src[y1 * sw + x1] * tx;
      out[y * dw + x] = a * (1 - ty) + b * ty;
    }
  }
  return out;
}

/** Per grid line: the map pixels (with area weights) a vertex at `t` (0..1, edge to edge) averages over. */
function vertexWeights(size: number, count: number): { start: number; w: number[] }[] {
  const half = size / (count - 1) / 2;
  const out: { start: number; w: number[] }[] = [];
  for (let i = 0; i < count; i++) {
    const c = (i / (count - 1)) * size;
    if (half < 0.5) {
      // Finer grid than the map: bilinear at the vertex (pixel-centre coordinates).
      const f = Math.min(size - 1, Math.max(0, c - 0.5));
      const p0 = Math.floor(f), t = f - p0;
      out.push(p0 + 1 < size ? { start: p0, w: [1 - t, t] } : { start: p0, w: [1] });
      continue;
    }
    const lo = Math.max(0, c - half), hi = Math.min(size, c + half);
    const start = Math.floor(lo), end = Math.min(size - 1, Math.ceil(hi) - 1);
    const w: number[] = [];
    let sum = 0;
    for (let p = start; p <= end; p++) {
      const a = Math.max(0, Math.min(hi, p + 1) - Math.max(lo, p));
      w.push(a);
      sum += a;
    }
    out.push({ start, w: sum > 0 ? w.map((x) => x / sum) : [1] });
  }
  return out;
}

/**
 * The depth of each grid vertex from a full map (w x h, row-major from the top): the area average of the map over
 * the vertex's cell (a box one cell wide centred on it, clipped at the picture border), or a bilinear sample
 * when the grid is finer than the map. Vertex (0, 0) = the picture's top-left corner, (cols - 1, rows - 1) = its
 * bottom-right corner.
 */
export function depthGridFromMap(map: ArrayLike<number>, w: number, h: number, cols: number, rows: number): Float32Array {
  const wx = vertexWeights(w, cols);
  const wy = vertexWeights(h, rows);
  const out = new Float32Array(cols * rows);
  for (let j = 0; j < rows; j++) {
    const ry = wy[j];
    for (let i = 0; i < cols; i++) {
      const rx = wx[i];
      let acc = 0;
      for (let b = 0; b < ry.w.length; b++) {
        const row = (ry.start + b) * w;
        let line = 0;
        for (let a = 0; a < rx.w.length; a++) line += map[row + rx.start + a] * rx.w[a];
        acc += line * ry.w[b];
      }
      out[j * cols + i] = acc;
    }
  }
  return out;
}

/** A depth map as an opaque grey RGBA image (white = near): the baked depth-map asset. */
export function depthMapToRgba(depth: ArrayLike<number>): Uint8ClampedArray {
  const out = new Uint8ClampedArray(depth.length * 4);
  for (let i = 0; i < depth.length; i++) {
    const g = Math.round(Math.min(1, Math.max(0, Number.isFinite(depth[i]) ? depth[i] : 0)) * 255);
    out[i * 4] = g; out[i * 4 + 1] = g; out[i * 4 + 2] = g; out[i * 4 + 3] = 255;
  }
  return out;
}

/** Depth (0..1) back from a grey (or any) RGBA depth-map image: the Rec. 709 luma. */
export function rgbaToDepthMap(rgba: ArrayLike<number>, w: number, h: number): Float32Array {
  const out = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = (0.2126 * rgba[i * 4] + 0.7152 * rgba[i * 4 + 1] + 0.0722 * rgba[i * 4 + 2]) / 255;
  return out;
}

/**
 * WebGPU-style bilinear texture sample (linear filter, clamp-to-edge, texel centres at (i + 0.5) / w) of straight
 * RGBA8 data at (u, v) (v down). Returns 0..1 rgba. The CPU raster twin's texture lookup.
 */
export function sampleRgbaBilinear(rgba: ArrayLike<number>, w: number, h: number, u: number, v: number): [number, number, number, number] {
  const x = u * w - 0.5, y = v * h - 0.5;
  const x0 = Math.floor(x), y0 = Math.floor(y);
  const tx = x - x0, ty = y - y0;
  const cx = (p: number) => Math.min(w - 1, Math.max(0, p));
  const cy = (p: number) => Math.min(h - 1, Math.max(0, p));
  const i00 = (cy(y0) * w + cx(x0)) * 4, i10 = (cy(y0) * w + cx(x0 + 1)) * 4;
  const i01 = (cy(y0 + 1) * w + cx(x0)) * 4, i11 = (cy(y0 + 1) * w + cx(x0 + 1)) * 4;
  const out: [number, number, number, number] = [0, 0, 0, 0];
  for (let c = 0; c < 4; c++) {
    const top = rgba[i00 + c] * (1 - tx) + rgba[i10 + c] * tx;
    const bot = rgba[i01 + c] * (1 - tx) + rgba[i11 + c] * tx;
    out[c] = (top * (1 - ty) + bot * ty) / 255;
  }
  return out;
}

/** The decoder's display-to-texture UV remap for a container rotation (degrees clockwise), = the renderer's
 *  rotateSrcUV: the depth plane's UVs are upright, a rotated video's texture is stored coded. */
export function rotateTextureUV(u: number, v: number, deg: number): [number, number] {
  const r = (((Math.round(deg / 90) * 90) % 360) + 360) % 360;
  if (r === 90) return [v, 1 - u];
  if (r === 180) return [1 - u, 1 - v];
  if (r === 270) return [1 - v, u];
  return [u, v];
}

/**
 * Place a depth plane so a scene's orbit camera sees the picture exactly as it is: the plane faces the eye
 * (rotation [-elevation, azimuth, 0] turns local +Z onto the target -> eye direction, local +Y onto the camera's
 * up at roll 0), sits on the target, and its virtual eye is the camera's eye (D = camera distance). The picture
 * fills `footprint` (centre + size as fractions of the frame, e.g. where its clip sat in the comp; the picture's
 * own aspect is kept, sized by the footprint width), or without one fits inside the view ("contain": full height
 * when the picture is narrower than the frame, else full width).
 */
export function fitDepthPlaneToCamera(
  cam: { target: Vec3; distance: number; azimuth: number; elevation: number; fov: number },
  frameAspect: number,
  pictureAspect: number,
  footprint?: { cx: number; cy: number; w: number },
): { width: number; fov: number; offsetX: number; offsetY: number; position: Vec3; rotation: Vec3 } {
  const D = Math.max(1e-3, cam.distance);
  const fov = Math.min(DEPTH_FOV_MAX, Math.max(DEPTH_FOV_MIN, cam.fov));
  const viewH = 2 * D * Math.tan((fov * Math.PI) / 360);
  const fa = frameAspect > 0 ? frameAspect : 1;
  const pa = pictureAspect > 0 ? pictureAspect : 1;
  const viewW = viewH * fa;
  let width: number, offsetX = 0, offsetY = 0;
  if (footprint && footprint.w > 0 && Number.isFinite(footprint.cx) && Number.isFinite(footprint.cy)) {
    width = footprint.w * viewW;
    offsetX = (footprint.cx - 0.5) * viewW;
    offsetY = (0.5 - footprint.cy) * viewH;
  } else {
    width = pa <= fa ? viewH * pa : viewW;
  }
  const H = width / pa;
  const meshFov = Math.min(DEPTH_FOV_MAX, Math.max(DEPTH_FOV_MIN, (2 * Math.atan(H / (2 * D)) * 180) / Math.PI));
  return { width, fov: meshFov, offsetX, offsetY, position: [cam.target[0], cam.target[1], cam.target[2]], rotation: [-cam.elevation, cam.azimuth, 0] };
}
