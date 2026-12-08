// B91 impact finishing effects: the CPU twins + the WGSL of the new effect-stack cases, side by side so
// they cannot drift (the renderer inlines IMPACT_EFFECTS_WGSL into the image / video / adjustment shader;
// `verify:impact-effects` proves the twins' maths, `gpu:impact-effects` proves the WGSL == the twins on a
// real WebGPU render).
//
//  - shockwave (spatial, id 316) params [amplitude, centreX, centreY, radius, width, chroma, lift]:
//    a ring at `radius` (layer heights) around the centre (texture UV), `width` = the ring's half
//    thickness. Inside the ring the image is pushed outward by amplitude x profile (layer heights; < 0
//    pulls inward), the profile (1 - x^2)^2 with x = (r - radius) / width is smooth with zero slope at
//    both edges, so the ring never hard-cuts (the softness is built into the profile: there is no 8th
//    slot float for a separate softness knob). chroma splits R / B along the push (R moves by
//    (1 + chroma), B by (1 - chroma)), lift brightens the ring, strongest at its leading (outer) edge.
//  - halation (spatial, id 317) params [amount, threshold, radius px, tintR, tintG, tintB]: highlights
//    above `threshold` (Rec.709 luma) bleed a tinted glow over a disc of `radius` display px (a
//    32-tap golden-angle spiral with gaussian falloff), added on top: the film halo around highlights.
//  - upscale (spatial, id 318) params [sharpen 0..1, kernel 0 = Catmull-Rom / 1 = Lanczos-2]: replaces
//    the bilinear sample with a 4x4 reconstruction filter read with exact texel loads, after a
//    contrast-adaptive sharpen (AMD CAS-style, per channel, cross neighbourhood) of each source texel;
//    filtered premultiplied so transparent edges do not fringe. For low-res footage scaled up.
//  - splitToneCustom (colour, id 166) params [amount, shadowR, shadowG, shadowB, highlightR, highlightG,
//    highlightB]: a luminance-preserving gradient map through the two colours. A pixel at the shadow
//    colour's luma becomes exactly the shadow colour, at the highlight colour's luma exactly the
//    highlight colour, smooth between (the crossover is set by the two colours' own lumas, at least
//    0.2 wide: pick a lighter / darker colour to move it); every pixel keeps its luma. Mixed with the
//    original by amount.
//  - film grain v2 (colour, id 155) params [amount, size px, colour]: size 0 + colour 0 is the original
//    fine grain line, unchanged. size > 0 = value-noise grain on a lattice of `size` display px,
//    re-seeded every frame; colour mixes mono grain toward independent R / B grain.
//
// Pure leaf module (types only), frame-pure (no Math.random / Date): node-harnessable.

/** RGBA in 0..1 (straight or premultiplied, as the caller states). */
export type RGBA = [number, number, number, number];
/** Bilinear texture read at texture UV (clamp-to-edge), like the renderer's sampler. */
export type UVSampler = (u: number, v: number) => RGBA;
/** Exact texel read (integer coords, already clamped by the caller), like WGSL textureLoad. */
export type TexelLoader = (x: number, y: number) => RGBA;

const LUMA709: [number, number, number] = [0.2126, 0.7152, 0.0722];
const luma = (r: number, g: number, b: number) => r * LUMA709[0] + g * LUMA709[1] + b * LUMA709[2];
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const smoothstep = (e0: number, e1: number, x: number) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

// ---------------------------------------------------------------------------------------------
// Shockwave
// ---------------------------------------------------------------------------------------------

export const SHOCKWAVE_DEFAULTS: readonly number[] = [0, 0.5, 0.5, 0.25, 0.08, 0.3, 0];

/** The ring profile at x = (r - radius) / width: (1 - x^2)^2 inside |x| < 1, else 0. */
export function shockwaveProfile(x: number): number {
  if (!(Math.abs(x) < 1)) return 0;
  const q = 1 - x * x;
  return q * q;
}

/**
 * Where the shockwave samples for output UV `uv` on a layer of display aspect `aspect` (width / height):
 * `uv - offset` (offset in texture UV, pointing outward) and the profile there. null outside the ring
 * (the pixel is untouched).
 */
export function shockwaveOffset(uv: [number, number], aspect: number, params: readonly number[]): { offset: [number, number]; profile: number; x: number } | null {
  const amp = params[0] ?? 0;
  const lift = params[6] ?? 0;
  if (amp === 0 && lift === 0) return null;
  const width = Math.max(params[4] ?? 0, 1e-4);
  const dx = (uv[0] - (params[1] ?? 0.5)) * aspect;
  const dy = uv[1] - (params[2] ?? 0.5);
  const r = Math.hypot(dx, dy);
  const x = (r - (params[3] ?? 0)) / width;
  if (!(Math.abs(x) < 1) || r < 1e-6) return null;
  const profile = shockwaveProfile(x);
  const k = (amp * profile) / r;
  return { offset: [(dx * k) / aspect, dy * k], profile, x };
}

/** CPU twin of the WGSL impactShockwave. `color` is the incoming pixel (returned unchanged outside the ring). */
export function shockwavePixel(sample: UVSampler, color: RGBA, uv: [number, number], aspect: number, params: readonly number[], premultiplied: boolean): RGBA {
  const o = shockwaveOffset(uv, aspect, params);
  if (!o) return color;
  const [ox, oy] = o.offset;
  const base = sample(uv[0] - ox, uv[1] - oy);
  const chroma = params[5] ?? 0;
  let r = base[0], g = base[1], b = base[2];
  if (chroma !== 0) {
    r = sample(uv[0] - ox * (1 + chroma), uv[1] - oy * (1 + chroma))[0];
    b = sample(uv[0] - ox * (1 - chroma), uv[1] - oy * (1 - chroma))[2];
    g = base[1];
  }
  const lf = (params[6] ?? 0) * o.profile * smoothstep(-1, 1, o.x);
  const lw = premultiplied ? base[3] : 1;
  return [r + lf * lw, g + lf * lw, b + lf * lw, base[3]];
}

/**
 * Shockwave params from comp / layer pixels: a ring centred at `centrePx` (layer-local px, top-left
 * origin) on a layer drawn `layerW` x `layerH` px. Lengths become fractions of the layer height, the
 * centre texture UV.
 */
export function shockwaveParamsPx(o: { amplitudePx: number; centrePx: [number, number]; radiusPx: number; widthPx: number; chroma?: number; lift?: number }, layerW: number, layerH: number): number[] {
  const h = Math.max(1, layerH);
  return [o.amplitudePx / h, o.centrePx[0] / Math.max(1, layerW), o.centrePx[1] / h, Math.max(0, o.radiusPx) / h, Math.max(1e-4, o.widthPx / h), o.chroma ?? SHOCKWAVE_DEFAULTS[5], o.lift ?? 0];
}

// ---------------------------------------------------------------------------------------------
// Halation
// ---------------------------------------------------------------------------------------------

export const HALATION_TAPS = 32;
export const HALATION_DEFAULTS: readonly number[] = [0, 0.7, 18, 1, 0.29, 0.1];
const GOLDEN_ANGLE = 2.399963229728653;

/** The k-th tap of the halation disc: unit-disc radius in 0..1 (sqrt spacing), angle, gaussian weight. */
export function halationTap(k: number): { rr: number; angle: number; weight: number } {
  const rr = Math.sqrt((k + 0.5) / HALATION_TAPS);
  return { rr, angle: k * GOLDEN_ANGLE, weight: Math.exp(-2 * rr * rr) };
}

/** The halo strength (0..1, before tint x amount) at `uv`: weighted mean highlight excess over the disc. */
export function halationStrength(sample: UVSampler, uv: [number, number], texel: [number, number], params: readonly number[], premultiplied: boolean): number {
  const thr = clamp(params[1] ?? 0.7, 0, 0.99);
  const radPx = Math.max(params[2] ?? 18, 0.5);
  let acc = 0, wsum = 0;
  for (let k = 0; k < HALATION_TAPS; k++) {
    const t = halationTap(k);
    const s = sample(uv[0] + Math.cos(t.angle) * t.rr * radPx * texel[0], uv[1] + Math.sin(t.angle) * t.rr * radPx * texel[1]);
    const l = luma(s[0], s[1], s[2]) * (premultiplied ? 1 : s[3]);
    acc += t.weight * Math.max(l - thr, 0);
    wsum += t.weight;
  }
  return acc / (wsum * (1 - thr));
}

/** CPU twin of the WGSL impactHalation. */
export function halationPixel(sample: UVSampler, color: RGBA, uv: [number, number], texel: [number, number], params: readonly number[], premultiplied: boolean): RGBA {
  const amount = params[0] ?? 0;
  if (!(amount > 0)) return color;
  const h = halationStrength(sample, uv, texel, params, premultiplied);
  const k = h * amount * (premultiplied ? color[3] : 1);
  return [color[0] + (params[3] ?? 1) * k, color[1] + (params[4] ?? 0.29) * k, color[2] + (params[5] ?? 0.1) * k, color[3]];
}

// ---------------------------------------------------------------------------------------------
// Upscale (reconstruction resample + contrast-adaptive sharpen)
// ---------------------------------------------------------------------------------------------

/** Catmull-Rom (Keys, a = -0.5) or Lanczos-2 weight at distance x (texels). */
export function upscaleKernel(x: number, lanczos: boolean): number {
  const ax = Math.abs(x);
  if (lanczos) {
    if (ax < 1e-5) return 1;
    if (ax >= 2) return 0;
    const px = Math.PI * x;
    return (2 * Math.sin(px) * Math.sin(px * 0.5)) / (px * px);
  }
  if (ax < 1) return (1.5 * ax - 2.5) * ax * ax + 1;
  if (ax < 2) return ((-0.5 * ax + 2.5) * ax - 4) * ax + 2;
  return 0;
}

/** CAS-style sharpen of one premultiplied texel from its cross neighbours (n, s, w, e); alpha kept. */
export function casTexel(c: RGBA, n: RGBA, s: RGBA, w: RGBA, e: RGBA, sharpen: number): RGBA {
  if (!(sharpen > 0)) return c;
  const sh = clamp(sharpen, 0, 1);
  const peak = sh / (8 + (5 - 8) * sh);
  const out: RGBA = [0, 0, 0, c[3]];
  for (let ch = 0; ch < 3; ch++) {
    const mn = Math.min(c[ch], n[ch], s[ch], w[ch], e[ch]);
    const mx = Math.max(c[ch], n[ch], s[ch], w[ch], e[ch]);
    const amp = Math.sqrt(clamp(Math.min(mn, 1 - mx) / Math.max(mx, 1e-5), 0, 1));
    const wgt = -amp * peak;
    out[ch] = (c[ch] + wgt * (n[ch] + s[ch] + w[ch] + e[ch])) / (1 + 4 * wgt);
  }
  return out;
}

/**
 * CPU twin of the WGSL impactUpscale: the pixel at texture UV `uv` of a `w` x `h` texture. `load` reads
 * the texture as stored (straight unless `premultiplied`); the result is in the same form.
 */
export function upscalePixel(load: TexelLoader, w: number, h: number, uv: [number, number], params: readonly number[], premultiplied: boolean): RGBA {
  const sharpen = clamp(params[0] ?? 0, 0, 1);
  const lanczos = (params[1] ?? 0) > 0.5;
  const px = uv[0] * w - 0.5, py = uv[1] * h - 0.5;
  const ix = Math.floor(px), iy = Math.floor(py);
  const fx = px - ix, fy = py - iy;
  const t = (i: number, j: number): RGBA => {
    const s = load(clamp(ix - 2 + i, 0, w - 1), clamp(iy - 2 + j, 0, h - 1));
    return premultiplied ? s : [s[0] * s[3], s[1] * s[3], s[2] * s[3], s[3]];
  };
  const win: RGBA[] = [];
  for (let j = 0; j < 6; j++) for (let i = 0; i < 6; i++) win.push(t(i, j));
  const wx = [0, 1, 2, 3].map((i) => upscaleKernel(fx - (i - 1), lanczos));
  const wy = [0, 1, 2, 3].map((i) => upscaleKernel(fy - (i - 1), lanczos));
  const sx = wx[0] + wx[1] + wx[2] + wx[3], sy = wy[0] + wy[1] + wy[2] + wy[3];
  const acc: RGBA = [0, 0, 0, 0];
  for (let j = 0; j < 4; j++) {
    for (let i = 0; i < 4; i++) {
      const k = (j + 1) * 6 + (i + 1);
      const c = casTexel(win[k], win[k - 6], win[k + 6], win[k - 1], win[k + 1], sharpen);
      const wgt = wx[i] * wy[j];
      for (let ch = 0; ch < 4; ch++) acc[ch] += c[ch] * wgt;
    }
  }
  const a = clamp(acc[3] / (sx * sy), 0, 1);
  const rgb = [0, 1, 2].map((ch) => clamp(acc[ch] / (sx * sy), 0, a));
  if (premultiplied) return [rgb[0], rgb[1], rgb[2], a];
  return a > 1e-4 ? [rgb[0] / a, rgb[1] / a, rgb[2] / a, a] : [0, 0, 0, a];
}

// ---------------------------------------------------------------------------------------------
// Custom-colour split tone
// ---------------------------------------------------------------------------------------------

export const SPLIT_TONE_DEFAULTS: readonly number[] = [0, 0.078, 0.09, 0.122, 1, 0.722, 0];

/** CPU twin of the WGSL impactSplitTone (straight RGB in, straight RGB out). */
export function splitToneCustom(rgb: [number, number, number], params: readonly number[]): [number, number, number] {
  const amount = clamp(params[0] ?? 0, 0, 1);
  if (!(amount > 0)) return rgb;
  const sh: [number, number, number] = [params[1] ?? 0, params[2] ?? 0, params[3] ?? 0];
  const hi: [number, number, number] = [params[4] ?? 1, params[5] ?? 1, params[6] ?? 1];
  const ls = luma(sh[0], sh[1], sh[2]);
  const lh = luma(hi[0], hi[1], hi[2]);
  const lo = Math.min(ls, lh), up = Math.max(ls, lh);
  const mid = (lo + up) * 0.5;
  const half = Math.max((up - lo) * 0.5, 0.1);
  const L = luma(rgb[0], rgb[1], rgb[2]);
  const t = smoothstep(mid - half, mid + half, L);
  const out: [number, number, number] = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const rs = ls > 1e-3 ? sh[c] / ls : 1;
    const rh = lh > 1e-3 ? hi[c] / lh : 1;
    const toned = clamp(L * (rs + (rh - rs) * t), 0, 1);
    out[c] = rgb[c] + (toned - rgb[c]) * amount;
  }
  return out;
}

/** "#RRGGBB" (or "RRGGBB" / "#RGB") -> [r, g, b] in 0..1, or null when it is not a hex colour. */
export function hexToRgb01(hex: string): [number, number, number] | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const h = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
  return [parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255];
}

// ---------------------------------------------------------------------------------------------
// Spin blur
// ---------------------------------------------------------------------------------------------

/** Taps per side of the spin blur arc (the WGSL fs_spin samples 2 x SPIN_BLUR_TAPS + 1 points). */
export const SPIN_BLUR_TAPS = 32;

/** The comp-px points fs_spin averages for pixel centre `p` (comp px) around `centre` (comp px), arc in degrees. */
export function spinBlurPoints(p: [number, number], centre: [number, number], arcDeg: number): [number, number][] {
  if (!(arcDeg >= 0.01)) return [p];
  const half = arcDeg * 0.5 * (Math.PI / 180);
  const dx = p[0] - centre[0], dy = p[1] - centre[1];
  const out: [number, number][] = [];
  for (let i = -SPIN_BLUR_TAPS; i <= SPIN_BLUR_TAPS; i++) {
    const a = (half * i) / SPIN_BLUR_TAPS;
    const cs = Math.cos(a), sn = Math.sin(a);
    out.push([centre[0] + dx * cs - dy * sn, centre[1] + dx * sn + dy * cs]);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// Twin plumbing: a bilinear clamp-to-edge sampler over an RGBA8 buffer (what the GPU sampler does).
// ---------------------------------------------------------------------------------------------

export function rgba8Loader(data: ArrayLike<number>, w: number, h: number): TexelLoader {
  return (x, y) => {
    const xi = clamp(Math.floor(x), 0, w - 1), yi = clamp(Math.floor(y), 0, h - 1);
    const i = (yi * w + xi) * 4;
    return [data[i] / 255, data[i + 1] / 255, data[i + 2] / 255, data[i + 3] / 255];
  };
}

export function bilinearSampler(load: TexelLoader, w: number, h: number): UVSampler {
  return (u, v) => {
    const x = u * w - 0.5, y = v * h - 0.5;
    const x0 = Math.floor(x), y0 = Math.floor(y);
    const fx = x - x0, fy = y - y0;
    const a = load(x0, y0), b = load(x0 + 1, y0), c = load(x0, y0 + 1), d = load(x0 + 1, y0 + 1);
    const out: RGBA = [0, 0, 0, 0];
    for (let k = 0; k < 4; k++) out[k] = (a[k] * (1 - fx) + b[k] * fx) * (1 - fy) + (c[k] * (1 - fx) + d[k] * fx) * fy;
    return out;
  };
}

// ---------------------------------------------------------------------------------------------
// WGSL (inlined into the image / video / adjustment shader before the effect stages; it reads that
// shader's `u`, `texData`, `texSampler`, `hash21` and `valueNoise`).
// ---------------------------------------------------------------------------------------------

export const IMPACT_EFFECTS_WGSL = /* wgsl */ `
// ── B91 impact finishing (CPU twins: core/effects/impactEffects.ts) ──
// The texture holds premultiplied colour on precomp layers and on the adjustment variant (the copied
// composite); straight colour on images / video.
fn impactPremul() -> bool {
  return u.srcPremultiplied > 0.5 || u.adjustMode > 0.5;
}

fn impactShockwave(color: vec4f, uv: vec2f, texel: vec2f, a: vec4f, b: vec4f) -> vec4f {
  let amp = a.y;
  if (amp == 0.0 && b.w == 0.0) { return color; }
  let wid = max(b.y, 1.0e-4);
  let aspect = texel.y / texel.x;
  let d = vec2f((uv.x - a.z) * aspect, uv.y - a.w);
  let r = length(d);
  let x = (r - b.x) / wid;
  if (abs(x) >= 1.0 || r < 1.0e-6) { return color; }
  let q = 1.0 - x * x;
  let prof = q * q;
  let k = amp * prof / r;
  let off = vec2f(d.x * k / aspect, d.y * k);
  let base = textureSampleLevel(texData, texSampler, uv - off, 0.0);
  var c = base.rgb;
  if (b.z != 0.0) {
    c = vec3f(textureSampleLevel(texData, texSampler, uv - off * (1.0 + b.z), 0.0).r, base.g,
              textureSampleLevel(texData, texSampler, uv - off * (1.0 - b.z), 0.0).b);
  }
  let lf = b.w * prof * smoothstep(-1.0, 1.0, x);
  let lw = select(1.0, base.a, impactPremul());
  return vec4f(c + vec3f(lf * lw), base.a);
}

const IMPACT_HALATION_TAPS: i32 = ${HALATION_TAPS};
fn impactHalation(color: vec4f, uv: vec2f, texel: vec2f, a: vec4f, b: vec4f) -> vec4f {
  let amount = a.y;
  if (amount <= 0.0) { return color; }
  let thr = clamp(a.z, 0.0, 0.99);
  let radPx = max(a.w, 0.5);
  let premul = impactPremul();
  var acc = 0.0;
  var wsum = 0.0;
  for (var k = 0; k < IMPACT_HALATION_TAPS; k = k + 1) {
    let fk = f32(k);
    let rr = sqrt((fk + 0.5) / f32(IMPACT_HALATION_TAPS));
    let ang = fk * ${GOLDEN_ANGLE};
    let o = vec2f(cos(ang), sin(ang)) * (rr * radPx) * texel;
    let s = textureSampleLevel(texData, texSampler, uv + o, 0.0);
    let l = dot(s.rgb, vec3f(0.2126, 0.7152, 0.0722)) * select(s.a, 1.0, premul);
    let w = exp(-2.0 * rr * rr);
    acc = acc + w * max(l - thr, 0.0);
    wsum = wsum + w;
  }
  let h = acc / (wsum * (1.0 - thr));
  let kk = h * amount * select(1.0, color.a, premul);
  return vec4f(color.rgb + vec3f(b.x, b.y, b.z) * kk, color.a);
}

fn impactKernel(x: f32, lanczos: bool) -> f32 {
  let ax = abs(x);
  if (lanczos) {
    if (ax < 1.0e-5) { return 1.0; }
    if (ax >= 2.0) { return 0.0; }
    let px = 3.141592653589793 * x;
    return 2.0 * sin(px) * sin(px * 0.5) / (px * px);
  }
  if (ax < 1.0) { return (1.5 * ax - 2.5) * ax * ax + 1.0; }
  if (ax < 2.0) { return ((-0.5 * ax + 2.5) * ax - 4.0) * ax + 2.0; }
  return 0.0;
}

fn impactUpscale(uv: vec2f, a: vec4f) -> vec4f {
  let premul = impactPremul();
  let sharp = clamp(a.y, 0.0, 1.0);
  let lanczos = a.z > 0.5;
  let dimsI = vec2i(textureDimensions(texData));
  let p = uv * vec2f(dimsI) - vec2f(0.5);
  let ip = floor(p);
  let f = p - ip;
  let org = vec2i(ip) - vec2i(2, 2);
  var t: array<vec4f, 36>;
  for (var j = 0; j < 6; j = j + 1) {
    for (var i = 0; i < 6; i = i + 1) {
      let q = clamp(org + vec2i(i, j), vec2i(0, 0), dimsI - vec2i(1, 1));
      var s = textureLoad(texData, q, 0);
      if (!premul) { s = vec4f(s.rgb * s.a, s.a); }
      t[j * 6 + i] = s;
    }
  }
  var wx: array<f32, 4>;
  var wy: array<f32, 4>;
  var sx = 0.0;
  var sy = 0.0;
  for (var i = 0; i < 4; i = i + 1) {
    wx[i] = impactKernel(f.x - f32(i - 1), lanczos);
    wy[i] = impactKernel(f.y - f32(i - 1), lanczos);
    sx = sx + wx[i];
    sy = sy + wy[i];
  }
  let peak = sharp / mix(8.0, 5.0, sharp);
  var acc = vec4f(0.0);
  for (var j = 0; j < 4; j = j + 1) {
    for (var i = 0; i < 4; i = i + 1) {
      let k = (j + 1) * 6 + (i + 1);
      var c = t[k];
      if (sharp > 0.0) {
        let n = t[k - 6].rgb;
        let s = t[k + 6].rgb;
        let w = t[k - 1].rgb;
        let e = t[k + 1].rgb;
        let mn = min(c.rgb, min(min(n, s), min(w, e)));
        let mx = max(c.rgb, max(max(n, s), max(w, e)));
        let amp = sqrt(clamp(min(mn, vec3f(1.0) - mx) / max(mx, vec3f(1.0e-5)), vec3f(0.0), vec3f(1.0)));
        let wgt = -amp * peak;
        c = vec4f((c.rgb + wgt * (n + s + w + e)) / (vec3f(1.0) + 4.0 * wgt), c.a);
      }
      acc = acc + c * (wx[i] * wy[j]);
    }
  }
  acc = acc / (sx * sy);
  let al = clamp(acc.a, 0.0, 1.0);
  let rgb = clamp(acc.rgb, vec3f(0.0), vec3f(al));
  if (premul) { return vec4f(rgb, al); }
  return vec4f(select(vec3f(0.0), rgb / al, al > 1.0e-4), al);
}

fn impactSplitTone(c: vec3f, a: vec4f, b: vec4f) -> vec3f {
  let amount = clamp(a.y, 0.0, 1.0);
  if (amount <= 0.0) { return c; }
  let lw = vec3f(0.2126, 0.7152, 0.0722);
  let sh = vec3f(a.z, a.w, b.x);
  let hi = vec3f(b.y, b.z, b.w);
  let ls = dot(sh, lw);
  let lh = dot(hi, lw);
  let lo = min(ls, lh);
  let up = max(ls, lh);
  let mid = (lo + up) * 0.5;
  let hw = max((up - lo) * 0.5, 0.1);
  let L = dot(c, lw);
  let t = smoothstep(mid - hw, mid + hw, L);
  let rs = select(vec3f(1.0), sh / max(ls, 1.0e-3), ls > 1.0e-3);
  let rh = select(vec3f(1.0), hi / max(lh, 1.0e-3), lh > 1.0e-3);
  let toned = clamp(L * mix(rs, rh, t), vec3f(0.0), vec3f(1.0));
  return mix(c, toned, amount);
}

// Film grain v2 (size > 0 or colour > 0; the original 1-param grain keeps its own line in the switch).
fn impactGrain(uv: vec2f, time: f32, a: vec4f) -> vec3f {
  let amt = a.y * 0.6;
  let col = clamp(a.w, 0.0, 1.0);
  var g: vec3f;
  if (a.z > 0.0) {
    let q = uv * max(u.quadSize, vec2f(1.0)) / max(a.z, 0.25);
    let o = vec2f(hash21(vec2f(time, 1.7)), hash21(vec2f(time, 9.2))) * 512.0;
    let m = valueNoise(q + o);
    let cr = valueNoise(q + o + vec2f(37.0, 11.0));
    let cb = valueNoise(q + o + vec2f(-23.0, 61.0));
    // Value noise spreads less than white noise: x2 keeps the strength comparable at the same amount.
    g = (mix(vec3f(m), vec3f(cr, m, cb), col) - vec3f(0.5)) * 2.0;
  } else {
    let m = hash21(uv * 1000.0 + time * 1.7);
    let cr = hash21(uv * 1000.0 + time * 1.7 + 13.0);
    let cb = hash21(uv * 1000.0 + time * 1.7 + 27.0);
    g = mix(vec3f(m), vec3f(cr, m, cb), col) - vec3f(0.5);
  }
  return g * amt;
}
`;

/** WGSL fragment entry for the layer-Blur shader's spin mode (inlined into BLUR_EFFECT_SHADER). */
export const SPIN_BLUR_WGSL = /* wgsl */ `
// Spin blur (B91): average along an arc around the centre (comp UV); params.z = the total arc in degrees.
// CPU twin of the tap positions: core/effects/impactEffects.ts spinBlurPoints.
const SPIN_TAPS: i32 = ${SPIN_BLUR_TAPS};
@fragment
fn fs_spin(in: VO) -> @location(0) vec4f {
  let dims = vec2f(textureDimensions(tex));
  let uv = in.position.xy / dims;
  let arc = u.params.z;
  if (arc < 0.01) { return textureSampleLevel(tex, samp, uv, 0.0); }
  let c = u.center * dims;
  let p = in.position.xy - c;
  let ha = arc * 0.5 * 0.017453292519943295;
  var acc = vec4f(0.0);
  for (var i = -SPIN_TAPS; i <= SPIN_TAPS; i = i + 1) {
    let ang = ha * f32(i) / f32(SPIN_TAPS);
    let cs = cos(ang);
    let sn = sin(ang);
    let q = c + vec2f(p.x * cs - p.y * sn, p.x * sn + p.y * cs);
    acc = acc + textureSampleLevel(tex, samp, q / dims, 0.0);
  }
  return acc / f32(2 * SPIN_TAPS + 1);
}
`;
