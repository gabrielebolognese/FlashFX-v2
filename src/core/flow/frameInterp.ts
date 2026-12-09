// B98: occlusion-aware frame interpolation from a forward + backward flow pair (the classic flow-based method of
// Baker et al., "A Database and Evaluation Methodology for Optical Flow", with soft splatting):
//  1. the intermediate flow at time t is splatted forward from BOTH frames (A's pixels land at x + t * fwd, B's
//     at x + (1 - t) * bwd), each candidate weighted by how much it can be trusted (photometric match in the other
//     frame + forward-backward consistency), so where two surfaces land on one pixel the visible one wins;
//  2. pixels nothing trustworthy lands on (disocclusions, flow failures) are filled outside-in from neighbours;
//  3. each output pixel samples A at x - t * u and B at x + (1 - t) * u and blends them by time, dropping the
//     frame in which that content is occluded (from the consistency of the OTHER frame's field).
// All flow-domain work runs on the flow grid (often smaller than the frame); the final sampling is per pixel of
// the full frame. Pure and deterministic (see denseFlow.ts).

import { consistencyError, estimateFlowPair, sampleClamp, type DenseFlowOptions, type FlowField } from './denseFlow';

/** Everything the synthesis needs about one source pair, on the flow grid. */
export interface FlowPair {
  w: number;
  h: number;
  fwd: FlowField;
  bwd: FlowField;
  /** Forward-backward consistency error (flow px) per pixel of A / of B. */
  fbA: Float32Array;
  fbB: Float32Array;
  /** Soft occlusion 0..1: A's content at x is not visible in B (occA) / B's content not visible in A (occB). */
  occA: Float32Array;
  occB: Float32Array;
  /** Splat trust weight 0..1 of each A / B pixel's flow vector. */
  trustA: Float32Array;
  trustB: Float32Array;
}

export interface PairStats {
  /** Mean flow magnitude (flow grid px). */
  meanMotion: number;
  maxMotion: number;
  /** Fraction of A pixels flagged occluded (occA > 0.5). */
  occluded: number;
  /** Median forward-backward error (flow grid px). */
  medianFb: number;
}

/** Photometric tolerance (luma 0..1) and consistency tolerance (px) of the splat trust. */
const TRUST_PHOTO = 0.05;
const TRUST_FB = 0.75;

function occlusionFromFb(fb: Float32Array, f: FlowField, g: FlowField): Float32Array {
  const { w, h } = f;
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const m = Math.hypot(f.u[i], f.v[i]) + Math.hypot(sampleClamp(g.u, w, h, x + f.u[i], y + f.v[i]), sampleClamp(g.v, w, h, x + f.u[i], y + f.v[i]));
      const th = 0.75 + 0.05 * m;
      const o = (fb[i] - th) / th;
      out[i] = o <= 0 ? 0 : o >= 1 ? 1 : o;
    }
  }
  return out;
}

function trustOf(from: Float32Array, to: Float32Array, f: FlowField, fb: Float32Array): Float32Array {
  const { w, h } = f;
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const photo = Math.abs(from[i] - sampleClamp(to, w, h, x + f.u[i], y + f.v[i]));
      const z = photo / TRUST_PHOTO + fb[i] / TRUST_FB;
      out[i] = Math.exp(-(z > 30 ? 30 : z));
    }
  }
  return out;
}

/** Build the flow pair of two luma frames (flow grid w x h, 0..1). */
export function prepareFlowPair(lumaA: Float32Array, lumaB: Float32Array, w: number, h: number, opts?: DenseFlowOptions): FlowPair {
  const { fwd, bwd } = estimateFlowPair(lumaA, lumaB, w, h, opts);
  return flowPairFromFields(lumaA, lumaB, fwd, bwd);
}

/** The pair data from already estimated fields (exposed for the harness). */
export function flowPairFromFields(lumaA: Float32Array, lumaB: Float32Array, fwd: FlowField, bwd: FlowField): FlowPair {
  const fbA = consistencyError(fwd, bwd);
  const fbB = consistencyError(bwd, fwd);
  const occA = occlusionFromFb(fbA, fwd, bwd);
  const occB = occlusionFromFb(fbB, bwd, fwd);
  // Occluded pixels have no evidence for their own motion (their content is gone in the other frame), and the
  // estimator's window gives them a blend of the surfaces around them. They take the vector of the visible
  // neighbour that looks most like them (the same surface, continued).
  const f = fillOccludedFlow(fwd, occA, lumaA);
  const g = fillOccludedFlow(bwd, occB, lumaB);
  return {
    w: fwd.w, h: fwd.h, fwd: f, bwd: g, fbA, fbB, occA, occB,
    trustA: trustOf(lumaA, lumaB, f, fbA),
    trustB: trustOf(lumaB, lumaA, g, fbB),
  };
}

const FILL_DIRS: [number, number][] = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [1, -1], [-1, 1]];
/** How far (px) an occluded pixel looks for a visible neighbour, and the weights of its choice. */
const FILL_REACH = 32;
const FILL_LUMA = 0.04;
const FILL_DIST = 24;
/** Vectors closer than this (px) are the same surface; a choice must win by this score margin (0.04 luma). */
const FILL_SAME = 0.75;
const FILL_MARGIN = 1;

function patchMean(l: Float32Array, w: number, h: number, x: number, y: number): number {
  let s = 0;
  for (let dy = -1; dy <= 1; dy++) {
    const yy = y + dy < 0 ? 0 : y + dy >= h ? h - 1 : y + dy;
    for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx < 0 ? 0 : x + dx >= w ? w - 1 : x + dx;
      s += l[yy * w + xx];
    }
  }
  return s / 9;
}

/** Replace the vector of every occluded pixel (occ > 0.5) by that of the most similar visible neighbour along 8
 *  directions (patch luma difference + distance). Returns a new field. */
export function fillOccludedFlow(f: FlowField, occ: Float32Array, luma: Float32Array): FlowField {
  const { w, h } = f;
  const u = Float32Array.from(f.u);
  const v = Float32Array.from(f.v);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (occ[i] <= 0.5) continue;
      const me = patchMean(luma, w, h, x, y);
      const cands: { score: number; u: number; v: number }[] = [];
      for (const [dx, dy] of FILL_DIRS) {
        for (let s = 1; s <= FILL_REACH; s++) {
          const xx = x + dx * s;
          const yy = y + dy * s;
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) break;
          const j = yy * w + xx;
          if (occ[j] > 0.5) continue;
          cands.push({ score: Math.abs(patchMean(luma, w, h, xx, yy) - me) / FILL_LUMA + (s * (dx && dy ? Math.SQRT2 : 1)) / FILL_DIST, u: f.u[j], v: f.v[j] });
          break;
        }
      }
      if (!cands.length) continue;
      cands.sort((a, b) => a.score - b.score);
      const best = cands[0];
      // Only a decisive choice replaces the estimate: the best match must beat every visible neighbour with a
      // different vector by a clear margin (an ambiguous look keeps the estimator's own vector).
      const rival = cands.find((c) => Math.abs(c.u - best.u) + Math.abs(c.v - best.v) > FILL_SAME);
      if (rival && rival.score - best.score < FILL_MARGIN) continue;
      u[i] = best.u;
      v[i] = best.v;
    }
  }
  return { w, h, u, v };
}

export function flowPairStats(p: FlowPair): PairStats {
  const n = p.w * p.h;
  let sum = 0;
  let mx = 0;
  let occ = 0;
  for (let i = 0; i < n; i++) {
    const m = Math.hypot(p.fwd.u[i], p.fwd.v[i]);
    sum += m;
    if (m > mx) mx = m;
    if (p.occA[i] > 0.5) occ++;
  }
  const fb = Float32Array.from(p.fbA).sort();
  return { meanMotion: n ? sum / n : 0, maxMotion: mx, occluded: n ? occ / n : 0, medianFb: n ? fb[n >> 1] : 0 };
}

/** The intermediate field at time t on the flow grid: u / v = the A -> B motion of the content at x, w1 = the
 *  weight of frame B (0..1) for that content. */
export interface IntermediateField { w: number; h: number; u: Float32Array; v: Float32Array; w1: Float32Array; filled: number }

/** Bilinear coverage under which a pixel counts as a hole (no candidate landed on it). */
const HOLE_COVER = 0.05;
/** Weight of a fully untrusted candidate relative to a trusted one (1). */
const TRUST_FLOOR = 1e-4;

export function intermediateField(p: FlowPair, t: number, opts: { occlusion?: boolean } = {}): IntermediateField {
  const { w, h } = p;
  const n = w * h;
  const su = new Float64Array(n);
  const sv = new Float64Array(n);
  const sw = new Float64Array(n);
  const cover = new Float64Array(n);
  // Trust only arbitrates where several candidates land on one pixel (the visible surface wins). A pixel that
  // only untrusted candidates reach still takes them: content visible in one frame alone (the background a
  // moving object uncovers or is about to cover) always fails the consistency check, yet its flow is the one
  // that pixel needs.
  const splat = (px: number, py: number, fu: number, fv: number, trust: number): void => {
    const wt = trust + TRUST_FLOOR;
    const x0 = Math.floor(px);
    const y0 = Math.floor(py);
    const fx = px - x0;
    const fy = py - y0;
    for (let dy = 0; dy <= 1; dy++) {
      const yy = y0 + dy;
      if (yy < 0 || yy >= h) continue;
      const wy = dy ? fy : 1 - fy;
      for (let dx = 0; dx <= 1; dx++) {
        const xx = x0 + dx;
        if (xx < 0 || xx >= w) continue;
        const bl = (dx ? fx : 1 - fx) * wy;
        if (bl <= 0) continue;
        const bw = bl * wt;
        const j = yy * w + xx;
        su[j] += bw * fu;
        sv[j] += bw * fv;
        sw[j] += bw;
        cover[j] += bl;
      }
    }
  };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const fu = p.fwd.u[i];
      const fv = p.fwd.v[i];
      splat(x + t * fu, y + t * fv, fu, fv, p.trustA[i]);
      const gu = p.bwd.u[i];
      const gv = p.bwd.v[i];
      splat(x + (1 - t) * gu, y + (1 - t) * gv, -gu, -gv, p.trustB[i]);
    }
  }
  const u = new Float32Array(n);
  const v = new Float32Array(n);
  const known = new Uint8Array(n);
  let holes = 0;
  for (let i = 0; i < n; i++) {
    if (cover[i] >= HOLE_COVER) { u[i] = su[i] / sw[i]; v[i] = sv[i] / sw[i]; known[i] = 1; } else holes++;
  }
  const filled = holes;
  if (holes > 0) fillHoles(u, v, known, w, h);

  const w1 = new Float32Array(n);
  const useOcc = opts.occlusion !== false;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      let a = 1 - t;
      let b = t;
      if (useOcc) {
        // Content occluded in B (A's consistency at its A position) -> drop B; occluded in A -> drop A.
        const oA = sampleClamp(p.occA, w, h, x - t * u[i], y - t * v[i]);
        const oB = sampleClamp(p.occB, w, h, x + (1 - t) * u[i], y + (1 - t) * v[i]);
        a *= 1 - oB;
        b *= 1 - oA;
        if (a + b < 1e-4) { a = 1 - t; b = t; }
      }
      w1[i] = b / (a + b);
    }
  }
  return { w, h, u, v, w1, filled: n ? filled / n : 0 };
}

/** Outside-in hole fill: every unknown pixel next to known ones takes their mean, ring by ring. */
function fillHoles(u: Float32Array, v: Float32Array, known: Uint8Array, w: number, h: number): void {
  let frontier: number[] = [];
  for (let i = 0; i < w * h; i++) if (!known[i]) frontier.push(i);
  for (let pass = 0; pass < 4096 && frontier.length; pass++) {
    const done: { i: number; u: number; v: number }[] = [];
    const rest: number[] = [];
    for (const i of frontier) {
      const x = i % w;
      const y = (i - x) / w;
      let su = 0;
      let sv = 0;
      let c = 0;
      for (let dy = -1; dy <= 1; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w || (dx === 0 && dy === 0)) continue;
          const j = yy * w + xx;
          if (known[j]) { su += u[j]; sv += v[j]; c++; }
        }
      }
      if (c) done.push({ i, u: su / c, v: sv / c }); else rest.push(i);
    }
    if (!done.length) break;
    for (const d of done) { u[d.i] = d.u; v[d.i] = d.v; known[d.i] = 1; }
    frontier = rest;
  }
  for (const i of frontier) { u[i] = 0; v[i] = 0; }
}

function sampleRGBA(img: ArrayLike<number>, w: number, h: number, x: number, y: number, out: Float32Array, o: number, wt: number): void {
  if (!(x > 0)) x = 0; else if (x > w - 1) x = w - 1;
  if (!(y > 0)) y = 0; else if (y > h - 1) y = h - 1;
  const x0 = x | 0;
  const y0 = y | 0;
  const x1 = x0 + 1 < w ? x0 + 1 : x0;
  const y1 = y0 + 1 < h ? y0 + 1 : y0;
  const fx = x - x0;
  const fy = y - y0;
  const w00 = (1 - fx) * (1 - fy) * wt;
  const w10 = fx * (1 - fy) * wt;
  const w01 = (1 - fx) * fy * wt;
  const w11 = fx * fy * wt;
  const p00 = (y0 * w + x0) * 4;
  const p10 = (y0 * w + x1) * 4;
  const p01 = (y1 * w + x0) * 4;
  const p11 = (y1 * w + x1) * 4;
  for (let c = 0; c < 4; c++) out[o + c] += img[p00 + c] * w00 + img[p10 + c] * w10 + img[p01 + c] * w01 + img[p11 + c] * w11;
}

/**
 * The frame at time t (0 = A, 1 = B) between two RGBA frames (W x H), from the pair's intermediate field (on the
 * flow grid; vectors are scaled onto the frame). Returns a new RGBA buffer.
 */
export function synthesizeFrame(rgbaA: ArrayLike<number>, rgbaB: ArrayLike<number>, W: number, H: number, field: IntermediateField, t: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(W * H * 4);
  const sx = W / field.w;
  const sy = H / field.h;
  const acc = new Float32Array(4);
  for (let Y = 0; Y < H; Y++) {
    const fy = (Y + 0.5) / sy - 0.5;
    for (let X = 0; X < W; X++) {
      const fx = (X + 0.5) / sx - 0.5;
      const U = sampleClamp(field.u, field.w, field.h, fx, fy) * sx;
      const V = sampleClamp(field.v, field.w, field.h, fx, fy) * sy;
      const b = sampleClamp(field.w1, field.w, field.h, fx, fy);
      acc[0] = 0; acc[1] = 0; acc[2] = 0; acc[3] = 0;
      if (b < 1) sampleRGBA(rgbaA, W, H, X - t * U, Y - t * V, acc, 0, 1 - b);
      if (b > 0) sampleRGBA(rgbaB, W, H, X + (1 - t) * U, Y + (1 - t) * V, acc, 0, b);
      // Uint8ClampedArray rounds to nearest on assignment.
      const o = (Y * W + X) * 4;
      out[o] = acc[0];
      out[o + 1] = acc[1];
      out[o + 2] = acc[2];
      out[o + 3] = acc[3];
    }
  }
  return out;
}

/** The plain cross-dissolve at time t (what Frame Mix shows), for comparisons. */
export function mixFrame(rgbaA: ArrayLike<number>, rgbaB: ArrayLike<number>, t: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(rgbaA.length);
  for (let i = 0; i < rgbaA.length; i++) out[i] = rgbaA[i] * (1 - t) + rgbaB[i] * t;
  return out;
}

/** PSNR (dB) of two RGBA buffers over RGB, optionally only over the pixels `inside` accepts. */
export function psnrRGB(a: ArrayLike<number>, b: ArrayLike<number>, W: number, H: number, inside: (x: number, y: number) => boolean = () => true): number {
  let se = 0;
  let n = 0;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (!inside(x, y)) continue;
      const o = (y * W + x) * 4;
      for (let c = 0; c < 3; c++) { const d = a[o + c] - b[o + c]; se += d * d; }
      n += 3;
    }
  }
  if (!n) return Infinity;
  const mse = se / n;
  return mse <= 1e-12 ? 99 : 10 * Math.log10((255 * 255) / mse);
}
