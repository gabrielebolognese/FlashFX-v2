// B98: dense optical flow for frame interpolation. Pyramidal Lucas-Kanade with iterative warping (a coarse-to-
// fine Gauss-Newton solve of brightness constancy over a Gaussian window at every pixel), a 3x3 median after each
// level against outliers, forward + backward fields and their consistency (the occlusion signal).
//
// Pure, synchronous and deterministic: plain Float32Array maths, no Math.random / Date, no DOM / WebGPU, so the
// same frames give the same field bit for bit in the bake worker (engine/flow/flowWorker.ts) and in the node
// harness (npm run verify:optical-flow). Luma is 0..1. A flow field holds, per pixel of the FROM image, the
// displacement in pixels to where that content sits in the TO image: from(x) ~ to(x + flow(x)).

export interface FlowField {
  w: number;
  h: number;
  /** Horizontal displacement in pixels of this field's grid. */
  u: Float32Array;
  /** Vertical displacement in pixels of this field's grid. */
  v: Float32Array;
}

export interface DenseFlowOptions {
  /** Most pyramid levels (default 8). */
  maxLevels?: number;
  /** The coarsest level keeps at least this many pixels on its short side (default 24: smaller levels are mostly
   *  border, and their estimates are unreliable). */
  minSize?: number;
  /** Gauss-Newton iterations per level (default 5). */
  iterations?: number;
  /** Window radius in pixels (Gaussian, sigma = radius / 2; default 4 = a 9x9 window). */
  radius?: number;
  /** Tikhonov term on the structure tensor (luma 0..1 units; default 2e-5). Flat areas keep the coarser flow. */
  regularization?: number;
  /** 3x3 median of the field after each level (default true). */
  median?: boolean;
  /** Motion-boundary passes at the finest level (default 2, 0 = off): where neighbouring vectors disagree, each
   *  pixel takes the neighbouring vector that best matches the other frame over a 3x3 patch, which undoes the
   *  window's smearing of the field across object edges. */
  boundaryPasses?: number;
}

const DEFAULTS: Required<DenseFlowOptions> = { maxLevels: 8, minSize: 24, iterations: 5, radius: 4, regularization: 2e-5, median: true, boundaryPasses: 2 };
/** Largest update of one Gauss-Newton step (px of the level): keeps a bad solve from throwing the field away. */
const MAX_STEP = 2;

// ---------------------------------------------------------------- image helpers

/** BT.709 luma (0..1) of an RGBA buffer. */
export function rgbaToLuma(rgba: ArrayLike<number>, w: number, h: number): Float32Array {
  const n = w * h;
  const out = new Float32Array(n);
  for (let i = 0, p = 0; i < n; i++, p += 4) out[i] = (0.2126 * rgba[p] + 0.7152 * rgba[p + 1] + 0.0722 * rgba[p + 2]) / 255;
  return out;
}

/** Luma (0..1) of an RGBA buffer resized to dw x dh: area average on a downscale, bilinear on an upscale. */
export function rgbaToLumaResized(rgba: ArrayLike<number>, w: number, h: number, dw: number, dh: number): Float32Array {
  const full = rgbaToLuma(rgba, w, h);
  return dw === w && dh === h ? full : resizePlane(full, w, h, dw, dh);
}

/** Resize one float plane: area average when shrinking an axis, bilinear (pixel centres) when growing it. */
export function resizePlane(src: Float32Array, sw: number, sh: number, dw: number, dh: number): Float32Array {
  if (sw === dw && sh === dh) return Float32Array.from(src);
  const out = new Float32Array(dw * dh);
  if (dw <= sw && dh <= sh) {
    const sx = sw / dw;
    const sy = sh / dh;
    for (let y = 0; y < dh; y++) {
      const y0 = Math.floor(y * sy);
      const y1 = Math.max(y0 + 1, Math.min(sh, Math.floor((y + 1) * sy)));
      for (let x = 0; x < dw; x++) {
        const x0 = Math.floor(x * sx);
        const x1 = Math.max(x0 + 1, Math.min(sw, Math.floor((x + 1) * sx)));
        let s = 0;
        for (let yy = y0; yy < y1; yy++) {
          const row = yy * sw;
          for (let xx = x0; xx < x1; xx++) s += src[row + xx];
        }
        out[y * dw + x] = s / ((y1 - y0) * (x1 - x0));
      }
    }
    return out;
  }
  for (let y = 0; y < dh; y++) {
    const fy = ((y + 0.5) * sh) / dh - 0.5;
    for (let x = 0; x < dw; x++) out[y * dw + x] = sampleClamp(src, sw, sh, ((x + 0.5) * sw) / dw - 0.5, fy);
  }
  return out;
}

/** Bilinear sample of a plane at (x, y) (pixel centres at integers), coordinates clamped to the edge. */
export function sampleClamp(img: Float32Array, w: number, h: number, x: number, y: number): number {
  if (!(x > 0)) x = 0; else if (x > w - 1) x = w - 1;
  if (!(y > 0)) y = 0; else if (y > h - 1) y = h - 1;
  const x0 = x | 0;
  const y0 = y | 0;
  const x1 = x0 + 1 < w ? x0 + 1 : x0;
  const y1 = y0 + 1 < h ? y0 + 1 : y0;
  const fx = x - x0;
  const fy = y - y0;
  const r0 = y0 * w;
  const r1 = y1 * w;
  const a = img[r0 + x0] + (img[r0 + x1] - img[r0 + x0]) * fx;
  const b = img[r1 + x0] + (img[r1 + x1] - img[r1 + x0]) * fx;
  return a + (b - a) * fy;
}

/** Catmull-Rom bicubic sample of a plane (coordinates and taps clamped to the edge). The flow warp uses it: a
 *  bilinear warp of fine texture biases the solve by a tenth of a pixel or more. */
export function sampleCubic(img: Float32Array, w: number, h: number, x: number, y: number): number {
  if (!(x > 0)) x = 0; else if (x > w - 1) x = w - 1;
  if (!(y > 0)) y = 0; else if (y > h - 1) y = h - 1;
  const xi = x | 0;
  const yi = y | 0;
  const tx = x - xi;
  const ty = y - yi;
  const wx0 = ((-0.5 * tx + 1) * tx - 0.5) * tx;
  const wx1 = (1.5 * tx - 2.5) * tx * tx + 1;
  const wx2 = ((-1.5 * tx + 2) * tx + 0.5) * tx;
  const wx3 = (0.5 * tx - 0.5) * tx * tx;
  const wy0 = ((-0.5 * ty + 1) * ty - 0.5) * ty;
  const wy1 = (1.5 * ty - 2.5) * ty * ty + 1;
  const wy2 = ((-1.5 * ty + 2) * ty + 0.5) * ty;
  const wy3 = (0.5 * ty - 0.5) * ty * ty;
  const cx0 = xi > 0 ? xi - 1 : 0;
  const cx2 = xi + 1 < w ? xi + 1 : w - 1;
  const cx3 = xi + 2 < w ? xi + 2 : w - 1;
  let s = 0;
  for (let j = 0; j < 4; j++) {
    let yy = yi + j - 1;
    if (yy < 0) yy = 0; else if (yy >= h) yy = h - 1;
    const r = yy * w;
    const row = img[r + cx0] * wx0 + img[r + xi] * wx1 + img[r + cx2] * wx2 + img[r + cx3] * wx3;
    s += row * (j === 0 ? wy0 : j === 1 ? wy1 : j === 2 ? wy2 : wy3);
  }
  return s;
}

function gaussKernel(radius: number): Float32Array {
  const r = Math.max(1, Math.round(radius));
  const sigma = Math.max(0.5, radius / 2);
  const k = new Float32Array(2 * r + 1);
  let s = 0;
  for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-(i * i) / (2 * sigma * sigma)); s += k[i + r]; }
  for (let i = 0; i < k.length; i++) k[i] /= s;
  return k;
}

/** Separable convolution with a symmetric kernel, edges replicated. `tmp` is scratch of the same size. */
function blurInto(src: Float32Array, dst: Float32Array, tmp: Float32Array, w: number, h: number, k: Float32Array): void {
  const r = (k.length - 1) >> 1;
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let j = -r; j <= r; j++) {
        let xx = x + j;
        if (xx < 0) xx = 0; else if (xx >= w) xx = w - 1;
        s += k[j + r] * src[row + xx];
      }
      tmp[row + x] = s;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let j = -r; j <= r; j++) {
        let yy = y + j;
        if (yy < 0) yy = 0; else if (yy >= h) yy = h - 1;
        s += k[j + r] * tmp[yy * w + x];
      }
      dst[y * w + x] = s;
    }
  }
}

const BINOMIAL5 = new Float32Array([1 / 16, 4 / 16, 6 / 16, 4 / 16, 1 / 16]);

/** One pyramid step: binomial blur then keep every second pixel (level pixel i sits on parent pixel 2i). */
function downsample2(src: Float32Array, w: number, h: number): { img: Float32Array; w: number; h: number } {
  const blurred = new Float32Array(w * h);
  blurInto(src, blurred, new Float32Array(w * h), w, h, BINOMIAL5);
  const nw = Math.ceil(w / 2);
  const nh = Math.ceil(h / 2);
  const out = new Float32Array(nw * nh);
  for (let y = 0; y < nh; y++) for (let x = 0; x < nw; x++) out[y * nw + x] = blurred[2 * y * w + 2 * x];
  return { img: out, w: nw, h: nh };
}

interface Level { img: Float32Array; w: number; h: number }

function buildPyramid(img: Float32Array, w: number, h: number, maxLevels: number, minSize: number): Level[] {
  const levels: Level[] = [{ img, w, h }];
  while (levels.length < maxLevels) {
    const top = levels[levels.length - 1];
    if (Math.min(Math.ceil(top.w / 2), Math.ceil(top.h / 2)) < minSize) break;
    levels.push(downsample2(top.img, top.w, top.h));
  }
  return levels;
}

// 3x3 median per component (a fixed sorting network over 9 values).
function median9(a: number[]): number {
  const s = (i: number, j: number): void => { if (a[i] > a[j]) { const t = a[i]; a[i] = a[j]; a[j] = t; } };
  s(1, 2); s(4, 5); s(7, 8); s(0, 1); s(3, 4); s(6, 7); s(1, 2); s(4, 5); s(7, 8);
  s(0, 3); s(5, 8); s(4, 7); s(3, 6); s(1, 4); s(2, 5); s(4, 7); s(4, 2); s(6, 4); s(4, 2);
  return a[4];
}

export function medianFilter3(src: Float32Array, w: number, h: number): Float32Array {
  const out = new Float32Array(w * h);
  const win = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let n = 0;
      for (let dy = -1; dy <= 1; dy++) {
        let yy = y + dy;
        if (yy < 0) yy = 0; else if (yy >= h) yy = h - 1;
        for (let dx = -1; dx <= 1; dx++) {
          let xx = x + dx;
          if (xx < 0) xx = 0; else if (xx >= w) xx = w - 1;
          win[n++] = src[yy * w + xx];
        }
      }
      out[y * w + x] = median9(win);
    }
  }
  return out;
}

/** Resample a flow field onto another grid (bilinear, pixel centres), scaling the vectors with the grid. */
export function resizeFlow(f: FlowField, dw: number, dh: number): FlowField {
  if (f.w === dw && f.h === dh) return { w: dw, h: dh, u: Float32Array.from(f.u), v: Float32Array.from(f.v) };
  const sx = dw / f.w;
  const sy = dh / f.h;
  const u = resizePlane(f.u, f.w, f.h, dw, dh);
  const v = resizePlane(f.v, f.w, f.h, dw, dh);
  for (let i = 0; i < u.length; i++) { u[i] *= sx; v[i] *= sy; }
  return { w: dw, h: dh, u, v };
}

/** Coarse level -> next finer level (level pixel i sits on finer pixel 2i): flow(x) = 2 * coarse(x / 2). */
function upsampleLevel(u: Float32Array, v: Float32Array, cw: number, ch: number, w: number, h: number): { u: Float32Array; v: Float32Array } {
  const nu = new Float32Array(w * h);
  const nv = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      nu[y * w + x] = 2 * sampleClamp(u, cw, ch, x / 2, y / 2);
      nv[y * w + x] = 2 * sampleClamp(v, cw, ch, x / 2, y / 2);
    }
  }
  return { u: nu, v: nv };
}

/** Refine (u, v) in place at one level: iterative Lucas-Kanade against the warped TO image. */
function refineLevel(A: Float32Array, B: Float32Array, w: number, h: number, u: Float32Array, v: Float32Array, o: Required<DenseFlowOptions>, k: Float32Array): void {
  const n = w * h;
  const ix = new Float32Array(n);
  const iy = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    const ym = y > 0 ? y - 1 : 0;
    const yp = y < h - 1 ? y + 1 : h - 1;
    for (let x = 0; x < w; x++) {
      const xm = x > 0 ? x - 1 : 0;
      const xp = x < w - 1 ? x + 1 : w - 1;
      ix[y * w + x] = (A[y * w + xp] - A[y * w + xm]) * 0.5;
      iy[y * w + x] = (A[yp * w + x] - A[ym * w + x]) * 0.5;
    }
  }
  const tmp = new Float32Array(n);
  const prod = new Float32Array(n);
  const sxx = new Float32Array(n);
  const sxy = new Float32Array(n);
  const syy = new Float32Array(n);
  for (let i = 0; i < n; i++) prod[i] = ix[i] * ix[i];
  blurInto(prod, sxx, tmp, w, h, k);
  for (let i = 0; i < n; i++) prod[i] = ix[i] * iy[i];
  blurInto(prod, sxy, tmp, w, h, k);
  for (let i = 0; i < n; i++) prod[i] = iy[i] * iy[i];
  blurInto(prod, syy, tmp, w, h, k);
  const pxt = new Float32Array(n);
  const pyt = new Float32Array(n);
  const sxt = new Float32Array(n);
  const syt = new Float32Array(n);
  const lambda = o.regularization;
  const u0 = Float32Array.from(u);
  const v0 = Float32Array.from(v);
  for (let it = 0; it < o.iterations; it++) {
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const bx = x + u[i];
        const by = y + v[i];
        // A sample warped off the image only sees replicated edge pixels: it carries no evidence, so it does not
        // vote (left unmasked it drags coarse levels outwards and the field runs away).
        if (bx < -0.5 || by < -0.5 || bx > w - 0.5 || by > h - 0.5) { pxt[i] = 0; pyt[i] = 0; continue; }
        const e = sampleCubic(B, w, h, bx, by) - A[i];
        pxt[i] = ix[i] * e;
        pyt[i] = iy[i] * e;
      }
    }
    blurInto(pxt, sxt, tmp, w, h, k);
    blurInto(pyt, syt, tmp, w, h, k);
    for (let i = 0; i < n; i++) {
      const a = sxx[i] + lambda;
      const c = syy[i] + lambda;
      const b = sxy[i];
      const det = a * c - b * b;
      if (!(det > 1e-20)) continue;
      let du = -(c * sxt[i] - b * syt[i]) / det;
      let dv = -(a * syt[i] - b * sxt[i]) / det;
      if (du > MAX_STEP) du = MAX_STEP; else if (du < -MAX_STEP) du = -MAX_STEP;
      if (dv > MAX_STEP) dv = MAX_STEP; else if (dv < -MAX_STEP) dv = -MAX_STEP;
      u[i] += du;
      v[i] += dv;
    }
  }
  // Keep the level's update only where it lowered the windowed residual: a solve that went the wrong way (weak
  // texture, aperture, aliasing at coarse levels) falls back to what the coarser level said.
  const before = residualEnergy(A, B, w, h, u0, v0, k, tmp);
  const after = residualEnergy(A, B, w, h, u, v, k, tmp);
  for (let i = 0; i < n; i++) {
    if (after[i] > before[i]) { u[i] = u0[i]; v[i] = v0[i]; }
  }
}

/** Off-image warps count as a fixed mismatch, so a field pointing out of the frame never looks good. */
const OFF_IMAGE_E2 = 0.04 * 0.04;

/** Gaussian-windowed squared brightness residual of a field at every pixel. */
function residualEnergy(A: Float32Array, B: Float32Array, w: number, h: number, u: Float32Array, v: Float32Array, k: Float32Array, tmp: Float32Array): Float32Array {
  const n = w * h;
  const e2 = new Float32Array(n);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const bx = x + u[i];
      const by = y + v[i];
      if (bx < -0.5 || by < -0.5 || bx > w - 0.5 || by > h - 0.5) { e2[i] = OFF_IMAGE_E2; continue; }
      const e = sampleCubic(B, w, h, bx, by) - A[i];
      e2[i] = e * e;
    }
  }
  const out = new Float32Array(n);
  blurInto(e2, out, tmp, w, h, k);
  return out;
}

function solvePyramid(pa: Level[], pb: Level[], o: Required<DenseFlowOptions>, k: Float32Array): FlowField {
  const top = pa.length - 1;
  let u: Float32Array = new Float32Array(pa[top].w * pa[top].h);
  let v: Float32Array = new Float32Array(pa[top].w * pa[top].h);
  for (let l = top; l >= 0; l--) {
    const { w, h } = pa[l];
    if (l !== top) {
      const up = upsampleLevel(u, v, pa[l + 1].w, pa[l + 1].h, w, h);
      u = up.u;
      v = up.v;
    }
    refineLevel(pa[l].img, pb[l].img, w, h, u, v, o, k);
    if (o.median) {
      u = medianFilter3(u, w, h);
      v = medianFilter3(v, w, h);
    }
  }
  for (let pass = 0; pass < o.boundaryPasses; pass++) {
    const r = refineBoundaries(pa[0].img, pb[0].img, pa[0].w, pa[0].h, u, v);
    u = r.u;
    v = r.v;
    if (!r.changed) break;
  }
  return { w: pa[0].w, h: pa[0].h, u, v };
}

/** Neighbour offsets a boundary pixel may borrow its vector from (the pixel itself first). */
const BOUNDARY_OFFSETS: [number, number][] = [[0, 0]];
for (const d of [2, 4, 7]) BOUNDARY_OFFSETS.push([d, 0], [-d, 0], [0, d], [0, -d]);
/** Vectors closer than this (px) to the pixel's own count as the same: such a pixel is not on a boundary. */
const BOUNDARY_SPREAD = 0.35;
/** A borrowed vector must cut the patch cost by this factor (and a noise floor) to replace the pixel's own. */
const BOUNDARY_GAIN = 0.8;
const BOUNDARY_FLOOR = 0.004;

function patchCost(A: Float32Array, B: Float32Array, w: number, h: number, x: number, y: number, fu: number, fv: number): number {
  let s = 0;
  for (let dy = -1; dy <= 1; dy++) {
    let yy = y + dy;
    if (yy < 0) yy = 0; else if (yy >= h) yy = h - 1;
    for (let dx = -1; dx <= 1; dx++) {
      let xx = x + dx;
      if (xx < 0) xx = 0; else if (xx >= w) xx = w - 1;
      const bx = xx + fu;
      const by = yy + fv;
      if (bx < -0.5 || by < -0.5 || bx > w - 0.5 || by > h - 0.5) { s += 0.25; continue; }
      s += Math.abs(A[yy * w + xx] - sampleClamp(B, w, h, bx, by));
    }
  }
  return s;
}

/** One motion-boundary pass (see DenseFlowOptions.boundaryPasses). Reads the input field, writes a new one. */
function refineBoundaries(A: Float32Array, B: Float32Array, w: number, h: number, u: Float32Array, v: Float32Array): { u: Float32Array; v: Float32Array; changed: boolean } {
  const nu = Float32Array.from(u);
  const nv = Float32Array.from(v);
  let changed = false;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const ou = u[i];
      const ov = v[i];
      let spread = 0;
      for (let c = 1; c < BOUNDARY_OFFSETS.length; c++) {
        const xx = x + BOUNDARY_OFFSETS[c][0];
        const yy = y + BOUNDARY_OFFSETS[c][1];
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const j = yy * w + xx;
        const d = Math.abs(u[j] - ou) + Math.abs(v[j] - ov);
        if (d > spread) spread = d;
      }
      if (spread < BOUNDARY_SPREAD) continue;
      const own = patchCost(A, B, w, h, x, y, ou, ov);
      let best = own * BOUNDARY_GAIN - BOUNDARY_FLOOR;
      let bu = ou;
      let bv = ov;
      for (let c = 1; c < BOUNDARY_OFFSETS.length; c++) {
        const xx = x + BOUNDARY_OFFSETS[c][0];
        const yy = y + BOUNDARY_OFFSETS[c][1];
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const j = yy * w + xx;
        if (Math.abs(u[j] - ou) + Math.abs(v[j] - ov) < BOUNDARY_SPREAD) continue;
        const cst = patchCost(A, B, w, h, x, y, u[j], v[j]);
        if (cst < best) { best = cst; bu = u[j]; bv = v[j]; }
      }
      if (bu !== ou || bv !== ov) { nu[i] = bu; nv[i] = bv; changed = true; }
    }
  }
  return { u: nu, v: nv, changed };
}

function withDefaults(opts?: DenseFlowOptions): Required<DenseFlowOptions> {
  const o = { ...DEFAULTS, ...(opts ?? {}) };
  return {
    maxLevels: Math.max(1, Math.min(12, Math.round(o.maxLevels))),
    minSize: Math.max(4, Math.round(o.minSize)),
    iterations: Math.max(1, Math.min(20, Math.round(o.iterations))),
    radius: Math.max(1, Math.min(12, o.radius)),
    regularization: Math.max(0, o.regularization),
    median: o.median !== false,
    boundaryPasses: Math.max(0, Math.min(6, Math.round(o.boundaryPasses))),
  };
}

/** Dense flow from luma A to luma B (both w x h, 0..1): A(x) ~ B(x + flow(x)). */
export function estimateFlow(A: Float32Array, B: Float32Array, w: number, h: number, opts?: DenseFlowOptions): FlowField {
  const o = withDefaults(opts);
  return solvePyramid(buildPyramid(A, w, h, o.maxLevels, o.minSize), buildPyramid(B, w, h, o.maxLevels, o.minSize), o, gaussKernel(o.radius));
}

/** Forward (A -> B) and backward (B -> A) flow, sharing the two pyramids. */
export function estimateFlowPair(A: Float32Array, B: Float32Array, w: number, h: number, opts?: DenseFlowOptions): { fwd: FlowField; bwd: FlowField } {
  const o = withDefaults(opts);
  const pa = buildPyramid(A, w, h, o.maxLevels, o.minSize);
  const pb = buildPyramid(B, w, h, o.maxLevels, o.minSize);
  const k = gaussKernel(o.radius);
  return { fwd: solvePyramid(pa, pb, o, k), bwd: solvePyramid(pb, pa, o, k) };
}

/** Forward-backward consistency error per pixel of `fwd`'s grid: |fwd(x) + bwd(x + fwd(x))| in pixels. Large where
 *  the content at x is not visible in the other frame (occluded) or the flow is wrong. */
export function consistencyError(fwd: FlowField, bwd: FlowField): Float32Array {
  const { w, h } = fwd;
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const px = x + fwd.u[i];
      const py = y + fwd.v[i];
      const du = fwd.u[i] + sampleClamp(bwd.u, w, h, px, py);
      const dv = fwd.v[i] + sampleClamp(bwd.v, w, h, px, py);
      out[i] = Math.sqrt(du * du + dv * dv);
    }
  }
  return out;
}

/** Mean end-point error between a field and a reference displacement function, over the pixels `inside` accepts. */
export function endPointError(f: FlowField, truth: (x: number, y: number) => [number, number], inside: (x: number, y: number) => boolean = () => true): { mean: number; max: number; count: number } {
  let s = 0;
  let mx = 0;
  let n = 0;
  for (let y = 0; y < f.h; y++) {
    for (let x = 0; x < f.w; x++) {
      if (!inside(x, y)) continue;
      const [tu, tv] = truth(x, y);
      const e = Math.hypot(f.u[y * f.w + x] - tu, f.v[y * f.w + x] - tv);
      s += e;
      if (e > mx) mx = e;
      n++;
    }
  }
  return { mean: n ? s / n : 0, max: mx, count: n };
}
