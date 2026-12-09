// B99: the point tracker (pure, no DOM / WebGPU / store imports). Follows one feature through a sequence of luma
// frames:
//   - pyramidal KLT: inverse-compositional Lucas-Kanade (translation) on Gaussian-weighted, gain / bias-normalized
//     patches, coarse to fine, seeded by a constant-velocity prediction;
//   - an exhaustive NCC search on a coarse level when KLT fails or matches poorly (large or erratic motion), then
//     refined down the pyramid;
//   - drift correction: the result is re-aligned against the REFERENCE patch (the frame the point was placed on)
//     when that still matches well, so a rigid feature does not random-walk away over hundreds of frames;
//   - verification: NCC against the last confidently tracked patch (the confidence) and a forward-backward check
//     (track the new patch back into the key frame: a real match comes back to where it started);
//   - lost-track handling: a failed step marks the frame lost (position = prediction, never keyed), keeps the last
//     good patch, widens the search and re-acquires only on a strict, unique match; after maxLostFrames the track
//     ends.
// Deterministic (plain float maths, no randomness): the same frames give the same track on every machine.
// Coordinates are continuous pixels: pixel X covers [X, X + 1) and its centre is X + 0.5; pyramid level L uses
// level-0 coordinates / 2^L. Proven by scripts/verify-tracker.mjs.

export interface LumaImage {
  w: number;
  h: number;
  /** Row-major luma, 0..255. */
  data: Float32Array;
}

/** BT.709 luma of an RGBA buffer (0..255). */
export function lumaFromRgba(rgba: ArrayLike<number>, w: number, h: number): LumaImage {
  const data = new Float32Array(w * h);
  for (let i = 0, j = 0; i < data.length; i++, j += 4) data[i] = 0.2126 * rgba[j] + 0.7152 * rgba[j + 1] + 0.0722 * rgba[j + 2];
  return { w, h, data };
}

/** Halve an image with a [1 3 3 1] / 8 kernel per axis (centred between the two source pixels, so continuous
 *  coordinates scale by exactly 1/2). Edges clamp. */
export function downsample2(img: LumaImage): LumaImage {
  const { w, h, data } = img;
  const w2 = Math.max(1, Math.ceil(w / 2));
  const h2 = Math.max(1, Math.ceil(h / 2));
  const tmp = new Float32Array(w2 * h);
  const cx = (x: number): number => (x < 0 ? 0 : x >= w ? w - 1 : x);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let j = 0; j < w2; j++) {
      const x = 2 * j;
      tmp[y * w2 + j] = (data[row + cx(x - 1)] + 3 * data[row + cx(x)] + 3 * data[row + cx(x + 1)] + data[row + cx(x + 2)]) / 8;
    }
  }
  const out = new Float32Array(w2 * h2);
  const cy = (y: number): number => (y < 0 ? 0 : y >= h ? h - 1 : y);
  for (let i = 0; i < h2; i++) {
    const y = 2 * i;
    const r0 = cy(y - 1) * w2, r1 = cy(y) * w2, r2 = cy(y + 1) * w2, r3 = cy(y + 2) * w2;
    for (let j = 0; j < w2; j++) out[i * w2 + j] = (tmp[r0 + j] + 3 * tmp[r1 + j] + 3 * tmp[r2 + j] + tmp[r3 + j]) / 8;
  }
  return { w: w2, h: h2, data: out };
}

/** Level 0 = the image itself, each further level half the size. */
export function buildPyramid(img: LumaImage, levels: number): LumaImage[] {
  const out = [img];
  for (let l = 1; l < levels; l++) out.push(downsample2(out[l - 1]));
  return out;
}

/** Bilinear sample at continuous coordinates (edges clamp). */
export function sampleBilinear(img: LumaImage, x: number, y: number): number {
  const { w, h, data } = img;
  let px = x - 0.5;
  let py = y - 0.5;
  if (px < 0) px = 0; else if (px > w - 1) px = w - 1;
  if (py < 0) py = 0; else if (py > h - 1) py = h - 1;
  const x0 = Math.floor(px), y0 = Math.floor(py);
  const x1 = x0 + 1 < w ? x0 + 1 : x0, y1 = y0 + 1 < h ? y0 + 1 : y0;
  const fx = px - x0, fy = py - y0;
  const a = data[y0 * w + x0], b = data[y0 * w + x1], c = data[y1 * w + x0], d = data[y1 * w + x1];
  return (a + (b - a) * fx) + ((c + (d - c) * fx) - (a + (b - a) * fx)) * fy;
}

export interface TrackerOptions {
  /** Feature patch half-size in pixels (the patch is 2r + 1 square), on every pyramid level. */
  featureRadius: number;
  /** Largest expected motion of the feature per frame, level-0 pixels (sets the pyramid depth + the search). */
  searchRadius: number;
  /** NCC (0..1) a step needs to count as tracked. */
  minConfidence: number;
  /** Stricter NCC a lost point needs to be re-acquired. */
  reacquireConfidence: number;
  /** Forward-backward error (level-0 px) above which a step is rejected. */
  maxFbError: number;
  /** The track ends after this many consecutive lost frames. */
  maxLostFrames: number;
}

export const DEFAULT_TRACKER_OPTIONS: Readonly<TrackerOptions> = {
  featureRadius: 12,
  searchRadius: 40,
  minConfidence: 0.75,
  reacquireConfidence: 0.85,
  maxFbError: 1,
  maxLostFrames: 90,
};

export const TRACKER_LIMITS = {
  featureRadius: [3, 48] as const,
  searchRadius: [4, 400] as const,
  minConfidence: [0.3, 0.99] as const,
  reacquireConfidence: [0.3, 0.995] as const,
  maxFbError: [0.1, 8] as const,
  maxLostFrames: [0, 100000] as const,
};

const clampTo = (v: unknown, [lo, hi]: readonly [number, number], d: number): number =>
  typeof v === 'number' && Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : d;

/** Options with every field defaulted and clamped into its legal range. */
export function sanitizeTrackerOptions(raw?: Partial<TrackerOptions> | null): TrackerOptions {
  const r = raw ?? {};
  const d = DEFAULT_TRACKER_OPTIONS;
  const minConfidence = clampTo(r.minConfidence, TRACKER_LIMITS.minConfidence, d.minConfidence);
  return {
    featureRadius: Math.round(clampTo(r.featureRadius, TRACKER_LIMITS.featureRadius, d.featureRadius)),
    searchRadius: clampTo(r.searchRadius, TRACKER_LIMITS.searchRadius, d.searchRadius),
    minConfidence,
    reacquireConfidence: Math.max(minConfidence, clampTo(r.reacquireConfidence, TRACKER_LIMITS.reacquireConfidence, d.reacquireConfidence)),
    maxFbError: clampTo(r.maxFbError, TRACKER_LIMITS.maxFbError, d.maxFbError),
    maxLostFrames: Math.round(clampTo(r.maxLostFrames, TRACKER_LIMITS.maxLostFrames, d.maxLostFrames)),
  };
}

/** Pyramid depth for the options: enough levels that the coarsest one sees the largest motion as about half a
 *  patch (KLT's capture range), 1..5. */
export function pyramidLevelsFor(opts: Pick<TrackerOptions, 'featureRadius' | 'searchRadius'>): number {
  const ratio = opts.searchRadius / Math.max(1, opts.featureRadius * 0.5);
  return Math.max(1, Math.min(5, Math.ceil(Math.log2(Math.max(1, ratio))) + 1));
}

// ---------------------------------------------------------------------------------------------------------------
// Patches

interface Patch {
  r: number;
  /** Gaussian window weights, (2r + 1)^2. */
  wt: Float32Array;
  wsum: number;
  /** Template, gain / bias-normalized (weighted mean 0, weighted std 1). */
  tn: Float32Array;
  /** Template gradients of tn. */
  gx: Float32Array;
  gy: Float32Array;
  /** Inverse of the weighted Hessian [[a, b], [b, c]]. */
  ia: number;
  ib: number;
  ic: number;
  /** Smallest / largest Hessian eigenvalue per unit weight (normalized texture strength). */
  lmin: number;
  lmax: number;
  ok: boolean;
  /** Inverse of the 4x4 similarity Hessian (translation x / y, scale, rotation), built on first use; null when the
   *  patch cannot pin rotation / scale (an edge or a blob). */
  h4?: Float64Array | null;
}

const windowCache = new Map<number, { wt: Float32Array; wsum: number }>();
function gaussWindow(r: number): { wt: Float32Array; wsum: number } {
  const hit = windowCache.get(r);
  if (hit) return hit;
  const n = 2 * r + 1;
  const wt = new Float32Array(n * n);
  const s = Math.max(1, r * 0.65);
  let wsum = 0;
  for (let j = -r, k = 0; j <= r; j++) for (let i = -r; i <= r; i++, k++) { const v = Math.exp(-(i * i + j * j) / (2 * s * s)); wt[k] = v; wsum += v; }
  const out = { wt, wsum };
  windowCache.set(r, out);
  return out;
}

const MIN_STD = 0.35;

/** The patch of `img` centred at (cx, cy), normalized, with gradients and the inverse Hessian. */
function makePatch(img: LumaImage, cx: number, cy: number, r: number): Patch {
  const n = 2 * r + 1;
  const g = n + 2;
  const grid = new Float32Array(g * g);
  for (let j = 0; j < g; j++) for (let i = 0; i < g; i++) grid[j * g + i] = sampleBilinear(img, cx + i - r - 1, cy + j - r - 1);
  const { wt, wsum } = gaussWindow(r);
  let mean = 0;
  for (let j = 0, k = 0; j < n; j++) for (let i = 0; i < n; i++, k++) mean += wt[k] * grid[(j + 1) * g + i + 1];
  mean /= wsum;
  let vr = 0;
  for (let j = 0, k = 0; j < n; j++) for (let i = 0; i < n; i++, k++) { const d = grid[(j + 1) * g + i + 1] - mean; vr += wt[k] * d * d; }
  const std = Math.sqrt(vr / wsum);
  const tn = new Float32Array(n * n), gx = new Float32Array(n * n), gy = new Float32Array(n * n);
  const empty: Patch = { r, wt, wsum, tn, gx, gy, ia: 0, ib: 0, ic: 0, lmin: 0, lmax: 0, ok: false };
  if (!(std > MIN_STD)) return empty;
  let a = 0, b = 0, c = 0;
  for (let j = 0, k = 0; j < n; j++) {
    for (let i = 0; i < n; i++, k++) {
      const q = (j + 1) * g + i + 1;
      tn[k] = (grid[q] - mean) / std;
      const dx = (grid[q + 1] - grid[q - 1]) / (2 * std);
      const dy = (grid[q + g] - grid[q - g]) / (2 * std);
      gx[k] = dx; gy[k] = dy;
      a += wt[k] * dx * dx; b += wt[k] * dx * dy; c += wt[k] * dy * dy;
    }
  }
  const det = a * c - b * b;
  const tr = a + c;
  const disc = Math.sqrt(Math.max(0, tr * tr / 4 - det));
  const lmin = (tr / 2 - disc) / wsum;
  const lmax = (tr / 2 + disc) / wsum;
  if (!(det > 1e-9 * tr * tr) || !(lmin > 1e-5)) return { ...empty, lmin: Math.max(0, lmin), lmax };
  return { r, wt, wsum, tn, gx, gy, ia: c / det, ib: -b / det, ic: a / det, lmin, lmax, ok: true };
}

/** Normalized window of `img` at (x, y) into `out`, the template offsets mapped through the similarity
 *  [[c, -d], [d, c]] (identity by default); returns false on a flat window. */
function sampleNormalized(img: LumaImage, x: number, y: number, p: Patch, out: Float32Array, c = 1, d = 0): boolean {
  const r = p.r;
  let k = 0;
  let mean = 0;
  if (c === 1 && d === 0) {
    for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++, k++) { const v = sampleBilinear(img, x + i, y + j); out[k] = v; mean += p.wt[k] * v; }
  } else {
    for (let j = -r; j <= r; j++) for (let i = -r; i <= r; i++, k++) { const v = sampleBilinear(img, x + c * i - d * j, y + d * i + c * j); out[k] = v; mean += p.wt[k] * v; }
  }
  mean /= p.wsum;
  const n = p.tn.length;
  let vr = 0;
  for (k = 0; k < n; k++) { const q = out[k] - mean; vr += p.wt[k] * q * q; }
  const std = Math.sqrt(vr / p.wsum);
  if (!(std > MIN_STD)) return false;
  for (k = 0; k < n; k++) out[k] = (out[k] - mean) / std;
  return true;
}

/** Weighted normalized cross-correlation of the patch with `img` at (x, y) (through the similarity c, d),
 *  -1..1 (-1 on a flat window). */
function nccAt(p: Patch, img: LumaImage, x: number, y: number, scratch: Float32Array, c = 1, d = 0): number {
  if (!p.ok || !sampleNormalized(img, x, y, p, scratch, c, d)) return -1;
  let s = 0;
  for (let k = 0; k < p.tn.length; k++) s += p.wt[k] * p.tn[k] * scratch[k];
  return s / p.wsum;
}

/** Invert a 4x4 symmetric matrix (Gauss-Jordan, partial pivoting); null when it is (near) singular. */
function invert4(m: Float64Array): Float64Array | null {
  const a = Float64Array.from(m);
  const inv = new Float64Array(16);
  for (let i = 0; i < 4; i++) inv[i * 5] = 1;
  let scale = 0;
  for (let i = 0; i < 16; i++) scale = Math.max(scale, Math.abs(m[i]));
  for (let col = 0; col < 4; col++) {
    let piv = col;
    for (let r = col + 1; r < 4; r++) if (Math.abs(a[r * 4 + col]) > Math.abs(a[piv * 4 + col])) piv = r;
    if (!(Math.abs(a[piv * 4 + col]) > 1e-10 * scale)) return null;
    if (piv !== col) for (let k = 0; k < 4; k++) { let t = a[col * 4 + k]; a[col * 4 + k] = a[piv * 4 + k]; a[piv * 4 + k] = t; t = inv[col * 4 + k]; inv[col * 4 + k] = inv[piv * 4 + k]; inv[piv * 4 + k] = t; }
    const dv = a[col * 4 + col];
    for (let k = 0; k < 4; k++) { a[col * 4 + k] /= dv; inv[col * 4 + k] /= dv; }
    for (let r = 0; r < 4; r++) {
      if (r === col) continue;
      const f = a[r * 4 + col];
      if (f === 0) continue;
      for (let k = 0; k < 4; k++) { a[r * 4 + k] -= f * a[col * 4 + k]; inv[r * 4 + k] -= f * inv[col * 4 + k]; }
    }
  }
  return inv;
}

/** The similarity steepest-descent rows of template pixel k at offset (i, j): [gx, gy, gx i + gy j, -gx j + gy i]. */
function similarityHessianInv(p: Patch): Float64Array | null {
  if (p.h4 !== undefined) return p.h4;
  const H = new Float64Array(16);
  const r = p.r;
  for (let j = -r, k = 0; j <= r; j++) {
    for (let i = -r; i <= r; i++, k++) {
      const gx = p.gx[k], gy = p.gy[k], w = p.wt[k];
      const sd0 = gx, sd1 = gy, sd2 = gx * i + gy * j, sd3 = -gx * j + gy * i;
      const v = [sd0, sd1, sd2, sd3];
      for (let a = 0; a < 4; a++) for (let b = a; b < 4; b++) H[a * 4 + b] += w * v[a] * v[b];
    }
  }
  for (let a = 0; a < 4; a++) for (let b = 0; b < a; b++) H[a * 4 + b] = H[b * 4 + a];
  // A singular fit (no structure to pin rotation / scale) falls back to the translation-only path.
  const inv = p.ok ? invert4(H) : null;
  p.h4 = inv && inv[10] > 0 && inv[15] > 0 ? inv : null;
  return p.h4;
}

/** A similarity placement of a patch: centre (x, y), offsets mapped by [[c, -d], [d, c]]. */
export interface Warp { x: number; y: number; c: number; d: number }

/** Inverse-compositional LK with a similarity warp (translation + rotation + uniform scale), from `w0`. Fails when
 *  the patch cannot pin rotation / scale, the fit leaves `maxShift` of the start, or the scale leaves 0.5..2x. */
function lkSimilarity(p: Patch, img: LumaImage, w0: Warp, maxShift: number, scratch: Float32Array): { w: Warp; ok: boolean } {
  const Hi = similarityHessianInv(p);
  if (!Hi) return { w: w0, ok: false };
  let { x, y, c, d } = w0;
  const r = p.r;
  const s0 = Math.hypot(c, d);
  for (let it = 0; it < 40; it++) {
    if (!sampleNormalized(img, x, y, p, scratch, c, d)) return { w: w0, ok: false };
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0;
    for (let j = -r, k = 0; j <= r; j++) {
      for (let i = -r; i <= r; i++, k++) {
        const e = p.wt[k] * (scratch[k] - p.tn[k]);
        const gx = p.gx[k], gy = p.gy[k];
        b0 += gx * e; b1 += gy * e; b2 += (gx * i + gy * j) * e; b3 += (-gx * j + gy * i) * e;
      }
    }
    const dx = Hi[0] * b0 + Hi[1] * b1 + Hi[2] * b2 + Hi[3] * b3;
    const dy = Hi[4] * b0 + Hi[5] * b1 + Hi[6] * b2 + Hi[7] * b3;
    const da = Hi[8] * b0 + Hi[9] * b1 + Hi[10] * b2 + Hi[11] * b3;
    const db = Hi[12] * b0 + Hi[13] * b1 + Hi[14] * b2 + Hi[15] * b3;
    // W <- W o W(delta)^-1 (similarities compose to a similarity).
    const n = (1 + da) * (1 + da) + db * db;
    if (!(n > 1e-6)) return { w: w0, ok: false };
    const ip = (1 + da) / n, iq = db / n;
    const c2 = c * ip + d * iq, d2 = d * ip - c * iq;
    const tx = c2 * dx - d2 * dy, ty = d2 * dx + c2 * dy;
    c = c2; d = d2; x -= tx; y -= ty;
    const sc = Math.hypot(c, d) / s0;
    if (!Number.isFinite(x) || !Number.isFinite(y) || Math.hypot(x - w0.x, y - w0.y) > maxShift || sc < 0.5 || sc > 2) return { w: w0, ok: false };
    if (Math.hypot(dx, dy) < 0.003 && Math.abs(da) < 2e-4 && Math.abs(db) < 2e-4) return { w: { x, y, c, d }, ok: true };
  }
  return { w: { x, y, c, d }, ok: true };
}

interface Align { x: number; y: number; ok: boolean }

/** Inverse-compositional LK: where the patch sits in `img`, starting at (x0, y0). Fails when it does not converge
 *  inside `maxShift` of the start or the window goes flat. */
function lkAlign(p: Patch, img: LumaImage, x0: number, y0: number, maxShift: number, scratch: Float32Array, c = 1, d = 0): Align {
  if (!p.ok) return { x: x0, y: y0, ok: false };
  let x = x0, y = y0;
  for (let it = 0; it < 40; it++) {
    if (!sampleNormalized(img, x, y, p, scratch, c, d)) return { x, y, ok: false };
    let bx = 0, by = 0;
    for (let k = 0; k < p.tn.length; k++) { const e = p.wt[k] * (scratch[k] - p.tn[k]); bx += p.gx[k] * e; by += p.gy[k] * e; }
    let dx = p.ia * bx + p.ib * by;
    let dy = p.ib * bx + p.ic * by;
    // Damp a wild Newton step (far from the basin) to a patch radius.
    const m = Math.hypot(dx, dy);
    if (m > p.r) { dx *= p.r / m; dy *= p.r / m; }
    // The step is in template coordinates: through the fixed warp into the image.
    x -= c * dx - d * dy; y -= d * dx + c * dy;
    if (!Number.isFinite(x) || !Number.isFinite(y) || Math.hypot(x - x0, y - y0) > maxShift) return { x: x0, y: y0, ok: false };
    if (m < 0.005) return { x, y, ok: true };
  }
  return { x, y, ok: true };
}

/** Exhaustive NCC over integer offsets within `radius` of (cx, cy) on one level, with a parabolic sub-pixel peak
 *  and the best score outside the peak's lobe (for uniqueness; -1 when the search area has nothing outside it). */
function searchNcc(p: Patch, img: LumaImage, cx: number, cy: number, radius: number, scratch: Float32Array, c = 1, d = 0): { x: number; y: number; ncc: number; second: number } | null {
  if (!p.ok) return null;
  const R = Math.max(1, Math.ceil(radius));
  const n = 2 * R + 1;
  const scores = new Float32Array(n * n).fill(-2);
  let best = -2, bi = R, bj = R;
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const s = nccAt(p, img, cx + i - R, cy + j - R, scratch, c, d);
      scores[j * n + i] = s;
      if (s > best) { best = s; bi = i; bj = j; }
    }
  }
  if (best <= -1) return null;
  // The runner-up outside the peak's own lobe (a patch radius around it): a close second there means the match
  // is ambiguous (a repeating texture), not a broad peak.
  const lobe = Math.max(2, p.r);
  let second = -1;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) if (Math.max(Math.abs(i - bi), Math.abs(j - bj)) > lobe && scores[j * n + i] > second) second = scores[j * n + i];
  const sub = (l: number, c: number, r: number): number => { const den = l - 2 * c + r; return den < -1e-9 ? Math.max(-0.5, Math.min(0.5, 0.5 * (l - r) / den)) : 0; };
  const ox = bi > 0 && bi < n - 1 ? sub(scores[bj * n + bi - 1], best, scores[bj * n + bi + 1]) : 0;
  const oy = bj > 0 && bj < n - 1 ? sub(scores[(bj - 1) * n + bi], best, scores[(bj + 1) * n + bi]) : 0;
  return { x: cx + bi - R + ox, y: cy + bj - R + oy, ncc: best, second };
}

// ---------------------------------------------------------------------------------------------------------------
// The tracker

export type TrackStatus = 'reference' | 'tracked' | 'lost' | 'ended';

export interface TrackSample {
  /** Level-0 continuous pixels. For a lost / ended frame: the predicted position (never keyed). */
  x: number;
  y: number;
  /** NCC against the last confidently tracked patch, 0..1 (1 on the reference frame, 0 once ended). */
  confidence: number;
  status: TrackStatus;
  /** Forward-backward error in px (0 on the reference frame, NaN when not measured). */
  fbError: number;
}

export interface FeatureQuality {
  /** Smallest normalized Hessian eigenvalue of the reference patch (0 = flat; larger = more corner-like). */
  texture: number;
  /** Smallest / largest eigenvalue (near 0 = an edge: the point can slide along it). */
  cornerness: number;
}

const MIN_LEVEL_RADIUS = 5;
const SEARCH_MAX = 32;

/** Below this texture / cornerness the reference patch is a poor feature (flat area or a straight edge). */
export const WEAK_FEATURE = { texture: 0.004, cornerness: 0.08 } as const;

type Cand = { x: number; y: number; ncc: number; unique: number };

/** A similarity [[c, -d], [d, c]] raised to a (fractional) power: the turn times k, the zoom to the k (zoom clamped to
 *  0.5..2, the turn to +-90 degrees, so a wild estimate cannot run away over a long gap). */
function simPow(c: number, d: number, k: number): [number, number] {
  const s = Math.max(0.5, Math.min(2, Math.hypot(c, d) ** k));
  const a = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, Math.atan2(d, c) * k));
  return [s * Math.cos(a), s * Math.sin(a)];
}

export class PointTracker {
  readonly opts: TrackerOptions;
  readonly levels: number;
  private ref: Patch[] = [];
  private key: Patch[] = [];
  private keyPyr: LumaImage[] = [];
  private keyX = 0;
  private keyY = 0;
  /** Accumulated similarity from the reference patch to the key frame ([[refC, -refD], [refD, refC]]). */
  private refC = 1;
  private refD = 0;
  /** The last frame-to-frame similarity (per frame): predicts the turn / zoom across a gap of lost frames. */
  private stepC = 1;
  private stepD = 0;
  private x = 0;
  private y = 0;
  private vx = 0;
  private vy = 0;
  private lost = 0;
  private ended = false;
  private scratch: Float32Array;
  private quality: FeatureQuality = { texture: 0, cornerness: 0 };

  constructor(options?: Partial<TrackerOptions> | null) {
    this.opts = sanitizeTrackerOptions(options);
    this.levels = pyramidLevelsFor(this.opts);
    const n = 2 * this.opts.featureRadius + 1;
    this.scratch = new Float32Array(n * n);
  }

  /** The reference patch's texture (call after start). */
  get featureQuality(): FeatureQuality {
    return this.quality;
  }

  /** Patch radius on level l: about the same AREA of the picture as the level-0 patch (so a small feature over a
   *  differently moving background stays the feature on coarse levels), at least MIN_LEVEL_RADIUS. */
  private radiusAt(l: number): number {
    return Math.max(Math.min(this.opts.featureRadius, MIN_LEVEL_RADIUS), Math.ceil(this.opts.featureRadius / 2 ** l));
  }

  private patches(pyr: LumaImage[], x: number, y: number): Patch[] {
    const out: Patch[] = [];
    for (let l = 0; l < this.levels; l++) { const s = 2 ** l; out.push(makePatch(pyr[Math.min(l, pyr.length - 1)], x / s, y / s, this.radiusAt(l))); }
    return out;
  }

  /** Place the point on the reference frame (a pyramid of `levels` levels). */
  start(pyr: LumaImage[], x: number, y: number): TrackSample {
    if (pyr.length < this.levels) throw new Error(`the pyramid has ${pyr.length} levels, the tracker needs ${this.levels}`);
    this.key = this.patches(pyr, x, y);
    this.ref = this.key;
    this.keyPyr = pyr;
    this.keyX = x; this.keyY = y;
    this.x = x; this.y = y;
    this.vx = 0; this.vy = 0;
    this.refC = 1; this.refD = 0;
    this.stepC = 1; this.stepD = 0;
    this.lost = 0;
    this.ended = !this.key[0].ok;
    const p0 = this.key[0];
    this.quality = { texture: p0.lmin, cornerness: p0.lmax > 0 ? p0.lmin / p0.lmax : 0 };
    return { x, y, confidence: this.ended ? 0 : 1, status: this.ended ? 'ended' : 'reference', fbError: 0 };
  }

  /** Pyramidal KLT of `patches` into `pyr`, from a level-0 guess, using levels [top .. 0]. */
  private klt(patches: Patch[], pyr: LumaImage[], gx: number, gy: number, top: number, c = 1, d = 0): Align {
    let x = gx / 2 ** top, y = gy / 2 ** top;
    let ok = false;
    for (let l = top; l >= 0; l--) {
      const a = lkAlign(patches[l], pyr[l], x, y, patches[l].r * 1.5 + 2, this.scratch, c, d);
      if (a.ok) { x = a.x; y = a.y; }
      ok = a.ok;
      if (l > 0) { x *= 2; y *= 2; }
    }
    return { x, y, ok };
  }

  /** Refine a level-`from` position down to level 0. */
  private refineDown(patches: Patch[], pyr: LumaImage[], x: number, y: number, from: number, c = 1, d = 0): Align {
    let ok = true;
    for (let l = from; l >= 0; l--) {
      if (l < from) { x *= 2; y *= 2; }
      const a = lkAlign(patches[l], pyr[l], x, y, patches[l].r * 0.75 + 1.5, this.scratch, c, d);
      if (a.ok) { x = a.x; y = a.y; } else if (l === 0) ok = false;
    }
    return { x, y, ok };
  }

  /** The finest level whose exhaustive search stays affordable (at most SEARCH_MAX level px each way). */
  private searchLevel(radius: number): number {
    let l = 0;
    while (l < this.levels - 1 && radius / 2 ** l > SEARCH_MAX) l++;
    return l;
  }

  /** Where `patches` sit in `pyr` near a level-0 guess, seen through the similarity (c, d): pyramidal KLT plus an
   *  exhaustive NCC search (always with `search`, else only when KLT fails / matches below `need`), the best by NCC
   *  on level 0. `unique` = the search peak's margin over its runner-up (1 when no search ran). */
  private locate(patches: Patch[], pyr: LumaImage[], gx: number, gy: number, radius: number, search: boolean, need: number, c = 1, d = 0): Cand | null {
    const L0 = pyr[0];
    const cands: Cand[] = [];
    const a = this.klt(patches, pyr, gx, gy, this.levels - 1, c, d);
    if (a.ok) cands.push({ x: a.x, y: a.y, ncc: nccAt(patches[0], L0, a.x, a.y, this.scratch, c, d), unique: 1 });
    if (search || !cands.length || cands[0].ncc < need) {
      const ls = this.searchLevel(radius);
      const s = 2 ** ls;
      const hit = searchNcc(patches[ls], pyr[ls], gx / s, gy / s, radius / s + 1, this.scratch, c, d);
      if (hit) {
        const unique = hit.ncc - hit.second;
        const b = this.refineDown(patches, pyr, hit.x, hit.y, ls, c, d);
        if (b.ok) cands.push({ x: b.x, y: b.y, ncc: nccAt(patches[0], L0, b.x, b.y, this.scratch, c, d), unique });
        for (const q of cands) q.unique = unique;
      }
    }
    let best: Cand | null = null;
    for (const q of cands) if (!best || q.ncc > best.ncc) best = q;
    return best;
  }

  /** Track the point into the next frame (a pyramid of `levels` levels). */
  step(pyr: LumaImage[]): TrackSample {
    if (this.ended) return { x: this.x, y: this.y, confidence: 0, status: 'ended', fbError: NaN };
    if (pyr.length < this.levels) throw new Error(`the pyramid has ${pyr.length} levels, the tracker needs ${this.levels}`);
    const o = this.opts;
    const L0 = pyr[0];
    const gap = this.lost + 1;
    const px = this.keyX + this.vx * gap;
    const py = this.keyY + this.vy * gap;
    const wasLost = this.lost > 0;
    const nccKey = (x: number, y: number): number => nccAt(this.key[0], L0, x, y, this.scratch);
    const radius = o.searchRadius * (wasLost ? Math.min(3, 1 + 0.25 * this.lost) : 1);
    // The key patch's predicted similarity on this frame: the per-frame step raised to the gap (turn x gap, zoom^gap).
    const [pc, pd] = simPow(this.stepC, this.stepD, gap);
    let best = this.locate(this.key, pyr, px, py, radius, wasLost, o.minConfidence, pc, pd);

    let fb = NaN;
    let newKey: Patch[] | null = null;
    let refC = this.refC, refD = this.refD;
    let measuredC = 1, measuredD = 0;
    if (best) {
      const r0 = this.key[0].r;
      // Similarity refinement against the key patch on level 0: no translation bias when the feature turns or
      // scales between the two frames.
      let stepC = pc, stepD = pd;
      const sim = lkSimilarity(this.key[0], L0, { x: best.x, y: best.y, c: pc, d: pd }, Math.max(1.5, 0.25 * r0), this.scratch);
      if (sim.ok) {
        const ns = nccAt(this.key[0], L0, sim.w.x, sim.w.y, this.scratch, sim.w.c, sim.w.d);
        if (ns >= best.ncc - 0.02) { best = { ...best, x: sim.w.x, y: sim.w.y, ncc: Math.max(best.ncc, ns) }; stepC = sim.w.c; stepD = sim.w.d; }
      }
      // The reference patch's similarity carried to this frame (step o reference -> key).
      refC = stepC * this.refC - stepD * this.refD;
      refD = stepD * this.refC + stepC * this.refD;
      // Drift correction against the reference patch (only when it still matches well through that similarity, and
      // agrees within a fraction of the patch).
      if (this.ref !== this.key) {
        const limit = Math.max(1, 0.15 * o.featureRadius);
        if (similarityHessianInv(this.ref[0])) {
          const rr = lkSimilarity(this.ref[0], L0, { x: best.x, y: best.y, c: refC, d: refD }, limit, this.scratch);
          if (rr.ok) {
            const nr = nccAt(this.ref[0], L0, rr.w.x, rr.w.y, this.scratch, rr.w.c, rr.w.d);
            if (nr >= 0.85) { best = { ...best, x: rr.w.x, y: rr.w.y, ncc: Math.max(best.ncc, nr) }; refC = rr.w.c; refD = rr.w.d; }
          }
        } else {
          const top = Math.min(1, this.levels - 1);
          const rr = this.klt(this.ref, pyr, best.x, best.y, top);
          if (rr.ok && Math.hypot(rr.x - best.x, rr.y - best.y) <= limit) {
            const nr = nccAt(this.ref[0], L0, rr.x, rr.y, this.scratch);
            if (nr >= 0.85) best = { ...best, x: rr.x, y: rr.y, ncc: Math.max(nr, nccKey(rr.x, rr.y)) };
          }
        }
      }
      // Forward-backward: the new patch, located in the key frame the same way (mirrored prediction, same search),
      // must land back on the key point.
      newKey = this.patches(pyr, best.x, best.y);
      const n2 = stepC * stepC + stepD * stepD;
      const back = this.locate(newKey, this.keyPyr, best.x - this.vx * gap, best.y - this.vy * gap, radius, wasLost, o.minConfidence, stepC / n2, -stepD / n2);
      fb = back ? Math.hypot(back.x - this.keyX, back.y - this.keyY) : Infinity;
      measuredC = stepC; measuredD = stepD;
    }
    const margin = 1;
    const inside = !!best && best.x >= margin && best.y >= margin && best.x <= L0.w - margin && best.y <= L0.h - margin;
    const need = wasLost ? o.reacquireConfidence : o.minConfidence;
    // A re-acquired match must also be unambiguous: a clear peak, or (a look-alike texture nearby) close to where the
    // motion predicts the point.
    const nearPrediction = !!best && Math.hypot(best.x - px, best.y - py) <= Math.max(o.featureRadius, 0.25 * radius);
    const accept = !!best && !!newKey && newKey[0].ok && inside && best.ncc >= need && fb <= o.maxFbError && (!wasLost || best.unique >= 0.05 || nearPrediction);
    if (accept && best && newKey) {
      this.vx = (best.x - this.keyX) / gap;
      this.vy = (best.y - this.keyY) / gap;
      this.key = newKey;
      this.keyPyr = pyr;
      this.keyX = best.x; this.keyY = best.y;
      this.refC = refC; this.refD = refD;
      [this.stepC, this.stepD] = simPow(measuredC, measuredD, 1 / gap);
      this.x = best.x; this.y = best.y;
      this.lost = 0;
      return { x: best.x, y: best.y, confidence: Math.max(0, Math.min(1, best.ncc)), status: 'tracked', fbError: fb };
    }
    this.lost++;
    this.x = Math.max(0, Math.min(L0.w, px));
    this.y = Math.max(0, Math.min(L0.h, py));
    if (this.lost > o.maxLostFrames) this.ended = true;
    const conf = best ? Math.max(0, Math.min(1, best.ncc)) : 0;
    return { x: this.x, y: this.y, confidence: conf, status: this.ended ? 'ended' : 'lost', fbError: Number.isFinite(fb) ? fb : NaN };
  }
}

/** Convenience for tests and offline use: track one point through `frames[0..]` (frame 0 = the reference). */
export function trackSequence(frames: LumaImage[], x: number, y: number, options?: Partial<TrackerOptions> | null): { samples: TrackSample[]; quality: FeatureQuality } {
  const t = new PointTracker(options);
  const samples: TrackSample[] = [];
  if (!frames.length) return { samples, quality: t.featureQuality };
  samples.push(t.start(buildPyramid(frames[0], t.levels), x, y));
  for (let i = 1; i < frames.length; i++) samples.push(t.step(buildPyramid(frames[i], t.levels)));
  return { samples, quality: t.featureQuality };
}
