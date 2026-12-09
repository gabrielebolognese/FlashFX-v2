import { LIQUID_DRIP_WGSL } from '../core/effects/liquidDrip';
import { IMPACT_EFFECTS_WGSL, SPIN_BLUR_WGSL } from '../core/effects/impactEffects';
import type { RenderFrame, ResolvedLayer, ResolvedMask, ResolvedFill, ResolvedPattern, ResolvedEffect, ResolvedVideo, ResolvedBlur, Background } from '../core/types';
import { MAX_PRECOMP_DEPTH } from '../core/precomp';
// 2.5D (M2): per-3D-layer MVP + painter's depth sort. cardMVP/cameraSpaceDepth are pure and
// harness-verified (verify:camera3d); the renderer just packs the matrix + reorders draws.
import { cardMVP, cameraSpaceDepth, painterOrder, cocRadius, type ResolvedCamera } from '../core/camera3d';
import { cornerPinMatrix, cornerPinSourceQuad } from '../core/cornerPin';
import { multiply as multiplyMat4 } from '../core/mat4';

/** Options for a recursive precomp render into an offscreen target texture. */
interface PrecompRenderOpts {
  depth?: number;
  targetView?: GPUTextureView;
  targetW?: number;
  targetH?: number;
  clearAlpha?: number;
}
import { EFFECT_TYPE } from '../core/effects/effectRegistry';
import { matteFlags } from '../core/trackMatte';
import { packMaskSlots } from '../core/maskCoverage';
import { packRefineEdge } from '../core/refineEdge';
import { ADJUST_MODE, IDENTITY_FILTERS, isIdentityFilters, planAdjustmentPasses, type AdjustmentPassPlan } from '../core/effects/adjustmentComposite';
import { packBlurFx, planBlurFxSlots } from '../core/effects/blurFxPack';
import { GLASS_BACK_RIM, glassAdjustmentLayer } from '../core/effects/glass';
import { LAYER_BLEND_STEPS, layerBlendKey, type LayerBlendKey } from '../core/effects/blendModes';
import { blendStepState, premultipliedOutputVariant } from './layerBlend';
import { MASK_WGSL } from './maskWgsl';
import { REFINE_WGSL } from './refineWgsl';
import { renderTextToCanvas, textCacheKey } from './textAtlas';
import { mediaAssetManager } from './media/assetManager';
import { tessellatePathCached, PATH_FLOATS_PER_VERTEX, getPathTessellationStats } from './pathTessellation';
import { LruCache } from './cache/lruCache';
import { RenderTree, type RenderTreeStats } from './cache/renderTree';
import { particleRenderer } from './particleRenderer';
import { fieldSampledRenderer } from '../field-sampling/renderer';
import { patternRenderer } from '../patterns/renderer';
import { parsePatternConfig } from '../patterns/config';
import { resolveBlobParams } from '../patterns/blobField';
import { PATTERN_TYPE } from '../patterns/types';
import { lottieRendererEngine } from './lottieRenderer';
import { videoTextureCache, VideoTextureCache } from './video/videoTextureCache';
import { frameScheduler } from './video/frameScheduler';
import type { VideoFrameLookup } from './video/exportFrames';
import { videoDecoderPool } from './video/videoDecoderPool';
import { FLOW_WARP_SHADER, FLOW_UNIFORM_SIZE } from './video/opticalFlow';
import { Scene3DRenderer, type Scene3DTextureBinding } from './scene3dRenderer';
import type { ResolvedScene3DTexture } from '../core/scene3d/types';
import { shapeSdfParams, SDF_STAR } from '../core/shapeSdf';

const BG_MAX_LAYERS = 10;
const BG_MAX_STOPS = 4;
// Flat vec4 buffer: 1 header vec4 + 10 vec4 per layer (2 params + 4 stops * 2 vec4) = 101 vec4s
const BG_UNIFORM_SIZE = (1 + BG_MAX_LAYERS * 10) * 16; // 101 * 16 = 1616 bytes

const BG_SHADER = /* wgsl */ `
// Flat buffer: [numLayers, 0, 0, 0] then per layer:
// vec4[0]: type, enabled, opacity, blendMode
// vec4[1]: angle, centerX, centerY, radius
// vec4[2..9]: 4 stops x 2 vec4 each: (r, g, b, position), (opacity, 0, 0, 0)

const MAX_LAYERS: i32 = ${BG_MAX_LAYERS};
const MAX_STOPS: i32 = ${BG_MAX_STOPS};

@group(0) @binding(0) var<uniform> buf: array<vec4f, ${1 + BG_MAX_LAYERS * 10}>;

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
}

@vertex
fn vs(@builtin(vertex_index) vi: u32) -> VertexOutput {
  var pos = array<vec2f, 6>(
    vec2f(-1.0, -1.0),
    vec2f( 1.0, -1.0),
    vec2f(-1.0,  1.0),
    vec2f(-1.0,  1.0),
    vec2f( 1.0, -1.0),
    vec2f( 1.0,  1.0),
  );
  let p = pos[vi];
  var out: VertexOutput;
  out.position = vec4f(p, 0.0, 1.0);
  out.uv = p * 0.5 + 0.5;
  return out;
}

fn getLayerBase(layerIdx: i32) -> i32 {
  return 1 + layerIdx * 10;
}

fn evaluateGradient(layerIdx: i32, uv: vec2f) -> vec4f {
  let base = getLayerBase(layerIdx);
  let params0 = buf[base];     // type, enabled, opacity, blendMode
  let params1 = buf[base + 1]; // angle, centerX, centerY, radius

  let lt = i32(params0.x);
  let opacity = params0.z;

  if (lt == 0) {
    // Solid: use first stop color
    let stopData = buf[base + 2]; // r, g, b, position
    let stopMeta = buf[base + 3]; // opacity, 0, 0, 0
    return vec4f(stopData.rgb, stopMeta.x * opacity);
  }

  var t: f32 = 0.0;
  if (lt == 1) {
    // Linear gradient
    let rad = params1.x * 3.14159265 / 180.0;
    let dir = vec2f(cos(rad), sin(rad));
    let centered = uv - vec2f(0.5);
    t = dot(centered, dir) + 0.5;
    t = clamp(t, 0.0, 1.0);
  } else {
    // Radial gradient
    let center = vec2f(params1.y, params1.z);
    let radius = params1.w;
    let dist = length(uv - center);
    t = clamp(dist / max(radius, 0.001), 0.0, 1.0);
  }

  // Find surrounding stops
  var prevIdx = 0;
  var prevPos: f32 = 0.0;
  var nextIdx = 0;

  for (var i = 0; i < MAX_STOPS; i++) {
    let stopBase = base + 2 + i * 2;
    let pos = buf[stopBase].w;
    if (pos <= t) {
      prevIdx = i;
      prevPos = pos;
    }
  }
  nextIdx = min(prevIdx + 1, MAX_STOPS - 1);

  let prevBase = base + 2 + prevIdx * 2;
  let nextBase = base + 2 + nextIdx * 2;

  let prevColor = buf[prevBase].rgb;
  let prevPosition = buf[prevBase].w;
  let prevOpacity = buf[prevBase + 1].x;

  let nextColor = buf[nextBase].rgb;
  let nextPosition = buf[nextBase].w;
  let nextOpacity = buf[nextBase + 1].x;

  var color: vec3f;
  var alpha: f32;

  if (prevIdx == nextIdx) {
    color = prevColor;
    alpha = prevOpacity;
  } else {
    let range = nextPosition - prevPosition;
    let localT = select(0.0, (t - prevPosition) / range, range > 0.0001);
    let smoothT = localT * localT * (3.0 - 2.0 * localT);
    color = mix(prevColor, nextColor, smoothT);
    alpha = mix(prevOpacity, nextOpacity, smoothT);
  }

  return vec4f(color, alpha * opacity);
}

fn blendColors(base: vec4f, over: vec4f, mode: i32) -> vec4f {
  if (over.a <= 0.0) { return base; }

  let src = over.rgb;
  let dst = base.rgb;
  var result: vec3f;

  switch(mode) {
    case 0: { result = src; }
    case 1: { result = src * dst; }
    case 2: { result = 1.0 - (1.0 - src) * (1.0 - dst); }
    case 3: {
      let r = select(1.0 - 2.0 * (1.0 - src.r) * (1.0 - dst.r), 2.0 * src.r * dst.r, dst.r < 0.5);
      let g = select(1.0 - 2.0 * (1.0 - src.g) * (1.0 - dst.g), 2.0 * src.g * dst.g, dst.g < 0.5);
      let b = select(1.0 - 2.0 * (1.0 - src.b) * (1.0 - dst.b), 2.0 * src.b * dst.b, dst.b < 0.5);
      result = vec3f(r, g, b);
    }
    case 4: {
      let r = select((1.0 - 2.0 * (1.0 - src.r)) * dst.r + dst.r * dst.r * (2.0 * (1.0 - src.r)), 2.0 * src.r * dst.r + dst.r * dst.r * (1.0 - 2.0 * src.r), src.r < 0.5);
      let g = select((1.0 - 2.0 * (1.0 - src.g)) * dst.g + dst.g * dst.g * (2.0 * (1.0 - src.g)), 2.0 * src.g * dst.g + dst.g * dst.g * (1.0 - 2.0 * src.g), src.g < 0.5);
      let b = select((1.0 - 2.0 * (1.0 - src.b)) * dst.b + dst.b * dst.b * (2.0 * (1.0 - src.b)), 2.0 * src.b * dst.b + dst.b * dst.b * (1.0 - 2.0 * src.b), src.b < 0.5);
      result = vec3f(r, g, b);
    }
    case 5: { result = clamp(src + dst, vec3f(0.0), vec3f(1.0)); }
    case 6: { result = min(src, dst); }
    case 7: { result = max(src, dst); }
    default: { result = src; }
  }

  let outRgb = mix(dst, result, over.a);
  let outAlpha = over.a + base.a * (1.0 - over.a);
  return vec4f(outRgb, outAlpha);
}

@fragment
fn fs(in: VertexOutput) -> @location(0) vec4f {
  let uv = vec2f(in.uv.x, 1.0 - in.uv.y);
  var color = vec4f(0.0, 0.0, 0.0, 1.0);
  let count = i32(buf[0].x);

  for (var i = 0; i < MAX_LAYERS; i++) {
    if (i >= count) { break; }
    let base = getLayerBase(i);
    let enabled = buf[base].y;
    if (enabled < 0.5) { continue; }
    let layerColor = evaluateGradient(i, uv);
    let blendModeInt = i32(buf[base].w);
    color = blendColors(color, layerColor, blendModeInt);
  }

  return color;
}
`;

// Shared gradient / multi-layer fill evaluation (WGSL). Included by RECT_SHADER (index 0 = fill,
// 1 = stroke) and, since B63, PATH_SHADER (index 0 only: a pen path / morph / polygon fill with a
// gradient material). Both shaders name their uniform \`u\` and declare fHeader / fSolid / fMeta /
// fMeta2 / fColors / fPos with this layout (the path struct sizes the arrays for one fill).
// CPU twin: core/fillSampler.ts.
const FILL_WGSL = /* wgsl */ `
const FILL_MAX_LAYERS: i32 = 8;
const FILL_MAX_STOPS: i32 = 8;
const FILL_STRIDE: i32 = 64;   // FILL_MAX_LAYERS * FILL_MAX_STOPS (stops per fill)

// ── Gradient fill evaluation ──────────────────────────────────────────────
// Separable blend modes per the W3C Compositing spec, evaluated per channel.
// The mode index matches MaterialBlendMode order (see material.ts).
fn blendChannel(mode: i32, cb: f32, cs: f32) -> f32 {
  if (mode == 1) { return cb * cs; }                         // multiply
  if (mode == 2) { return cb + cs - cb * cs; }               // screen
  if (mode == 3) {                                           // overlay = hardLight(cs, cb)
    if (cb <= 0.5) { return 2.0 * cb * cs; }
    return 1.0 - 2.0 * (1.0 - cb) * (1.0 - cs);
  }
  if (mode == 4) { return min(cb, cs); }                     // darken
  if (mode == 5) { return max(cb, cs); }                     // lighten
  if (mode == 6) {                                           // color-dodge
    if (cs >= 1.0) { return 1.0; }
    return min(1.0, cb / (1.0 - cs));
  }
  if (mode == 7) {                                           // color-burn
    if (cs <= 0.0) { return 0.0; }
    return 1.0 - min(1.0, (1.0 - cb) / cs);
  }
  if (mode == 8) {                                           // hard-light
    if (cs <= 0.5) { return 2.0 * cs * cb; }
    return 1.0 - 2.0 * (1.0 - cs) * (1.0 - cb);
  }
  if (mode == 9) {                                           // soft-light
    if (cs <= 0.5) {
      return cb - (1.0 - 2.0 * cs) * cb * (1.0 - cb);
    }
    var d: f32;
    if (cb <= 0.25) { d = ((16.0 * cb - 12.0) * cb + 4.0) * cb; }
    else { d = sqrt(cb); }
    return cb + (2.0 * cs - 1.0) * (d - cb);
  }
  if (mode == 10) { return abs(cb - cs); }                   // difference
  if (mode == 11) { return cb + cs - 2.0 * cb * cs; }        // exclusion
  return cs;                                                 // normal
}

fn blendRGB(mode: i32, cb: vec3f, cs: vec3f) -> vec3f {
  if (mode == 0) { return cs; }
  return vec3f(
    blendChannel(mode, cb.r, cs.r),
    blendChannel(mode, cb.g, cs.g),
    blendChannel(mode, cb.b, cs.b),
  );
}

// Position along a gradient in 0..1. Linear uses the CSS gradient-line formula
// (0deg points toward the top); radial uses a circle with farthest-corner
// extent. boxSize is the shape's bounding box in pixels.
fn gradientT(gType: i32, angle: f32, center: vec2f, uv: vec2f, boxSize: vec2f) -> f32 {
  let localPos = (uv - vec2f(0.5)) * boxSize;
  if (gType == 2) {
    // B74 conic: angle from the centre, 0 at the start angle (0 = toward top), clockwise, wrapped (core/fillSampler.ts).
    let dc = localPos - (center - vec2f(0.5)) * boxSize;
    return fract((atan2(dc.x, -dc.y) - angle) / 6.283185307);
  }
  if (gType == 1) {
    let centerPix = (center - vec2f(0.5)) * boxSize;
    let dv = localPos - centerPix;
    let cxk = max(abs(boxSize.x * 0.5 - centerPix.x), abs(-boxSize.x * 0.5 - centerPix.x));
    let cyk = max(abs(boxSize.y * 0.5 - centerPix.y), abs(-boxSize.y * 0.5 - centerPix.y));
    let maxDist = max(length(vec2f(cxk, cyk)), 1e-4);
    return clamp(length(dv) / maxDist, 0.0, 1.0);
  }
  let d = vec2f(sin(angle), -cos(angle));
  let denom = max(abs(boxSize.x * d.x) + abs(boxSize.y * d.y), 1e-4);
  return clamp(0.5 + dot(localPos, d) / denom, 0.0, 1.0);
}

// Stop positions are packed 4 per vec4. localG is the stop index within the
// fill (layer * FILL_MAX_STOPS + stop), fi selects fill (0) vs stroke (1).
fn readFillPos(fi: i32, localG: i32) -> f32 {
  let g = fi * FILL_STRIDE + localG;
  let v = u.fPos[g >> 2];
  let c = g & 3;
  if (c == 0) { return v.x; }
  if (c == 1) { return v.y; }
  if (c == 2) { return v.z; }
  return v.w;
}

fn sampleGradientLayer(fi: i32, layer: i32, uv: vec2f, boxSize: vec2f) -> vec4f {
  let m = u.fMeta[fi * FILL_MAX_LAYERS + layer];
  let m2 = u.fMeta2[fi * FILL_MAX_LAYERS + layer];
  let stopCount = i32(m2.y);
  let cbase = fi * FILL_STRIDE + layer * FILL_MAX_STOPS;
  if (stopCount <= 1) { return u.fColors[cbase]; }

  let t = gradientT(i32(m.x), m.y, vec2f(m.z, m.w), uv, boxSize);
  let sbase = layer * FILL_MAX_STOPS;
  if (t <= readFillPos(fi, sbase)) { return u.fColors[cbase]; }
  for (var s: i32 = 0; s < stopCount - 1; s = s + 1) {
    let pa = readFillPos(fi, sbase + s);
    let pb = readFillPos(fi, sbase + s + 1);
    if (t <= pb) {
      let k = clamp((t - pa) / max(pb - pa, 1e-5), 0.0, 1.0);
      return mix(u.fColors[cbase + s], u.fColors[cbase + s + 1], k);
    }
  }
  return u.fColors[cbase + stopCount - 1];
}

// Composite a fill's gradient layers (straight-alpha, W3C blend + source-over),
// matching how the DOM preview stacks background layers: index 0 is topmost.
fn sampleFill(fi: i32, uv: vec2f, boxSize: vec2f) -> vec4f {
  if (i32(u.fHeader[fi].x) == 0) { return u.fSolid[fi]; }
  let layerCount = i32(u.fHeader[fi].y);

  var accRGB = vec3f(0.0);
  var accA = 0.0;
  for (var li: i32 = 0; li < FILL_MAX_LAYERS; li = li + 1) {
    if (li >= layerCount) { break; }
    let idx = layerCount - 1 - li;   // composite bottom-up
    let src = sampleGradientLayer(fi, idx, uv, boxSize);
    let mode = i32(u.fMeta2[fi * FILL_MAX_LAYERS + idx].x);
    let blended = mix(src.rgb, blendRGB(mode, accRGB, src.rgb), accA);
    let sa = src.a;
    let outA = sa + accA * (1.0 - sa);
    var outRGB = vec3f(0.0);
    if (outA > 0.0) {
      outRGB = (blended * sa + accRGB * accA * (1.0 - sa)) / outA;
    }
    accRGB = outRGB;
    accA = outA;
  }
  return vec4f(accRGB, accA);
}

`;

const RECT_SHADER = /* wgsl */ `
struct MaskSlot {
  params: vec4f,
  center: vec2f,
  size: vec2f,
  rot: f32,
  points: f32,
  inner: f32,
  _pad: f32,
}

struct Uniforms {
  resolution: vec2f,
  rectPos: vec2f,
  rectSize: vec2f,
  anchorPoint: vec2f,
  rotation: f32,
  opacity: f32,
  borderRadius: f32,
  shapeType: f32,
  shapeParams: vec4f,
  strokeWidth: f32,
  maskCount: f32,
  // B63: the quad is the shape box grown by quadPad px on every side (half the stroke + an AA
  // margin, core/shapeSdf.ts), so a centred stroke is never cut at the shape bounds.
  quadPad: f32,
  _pad2: f32,
  masks: array<MaskSlot, 8>,
  // Fill data. Index 0 = fill, 1 = stroke. Each supports up to 8 gradient
  // layers composited with blend modes (matching the DOM preview) and up to
  // 8 stops per layer. Solid fills set fHeader.x = 0 and use fSolid.
  fHeader: array<vec4f, 2>,    // per fill: (kind, layerCount, _, _)
  fSolid: array<vec4f, 2>,     // per fill: solid / fallback rgba
  fMeta: array<vec4f, 16>,     // per (fill,layer): (gradientType, angle, cx, cy)
  fMeta2: array<vec4f, 16>,    // per (fill,layer): (blendMode, stopCount, _, _)
  fColors: array<vec4f, 128>,  // per (fill,layer,stop): rgba
  fPos: array<vec4f, 32>,      // per (fill,layer,stop): position, packed 4/vec4
  // Pattern fill (built-in analytic patterns). patA.x = 0 disables it.
  patA: vec4f,                 // (enabled, patternType, tile, angle)
  patB: vec4f,                 // (markSize, opacity, hasBackground, _)
  patColor: vec4f,             // mark rgb
  patBg: vec4f,                // background rgb
  // 2.5D (M2): 0 for a 2D layer (untouched path); 1 → project the quad through mvp.
  is3D: f32,
  _mvpPad0: f32,
  _mvpPad1: f32,
  _mvpPad2: f32,
  mvp: mat4x4<f32>,
}

@group(0) @binding(0) var<uniform> u: Uniforms;

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
  @location(1) worldPos: vec2f,
}

@vertex
fn vs(@builtin(vertex_index) vi: u32) -> VertexOutput {
  var pos = array<vec2f, 6>(
    vec2f(0.0, 0.0),
    vec2f(1.0, 0.0),
    vec2f(0.0, 1.0),
    vec2f(0.0, 1.0),
    vec2f(1.0, 0.0),
    vec2f(1.0, 1.0),
  );

  let p = pos[vi];
  let local = (p - vec2f(0.5)) * quadSize();

  let pivot = u.anchorPoint;
  let rel = local - pivot;
  let cosR = cos(u.rotation);
  let sinR = sin(u.rotation);
  let rotated = vec2f(
    rel.x * cosR - rel.y * sinR,
    rel.x * sinR + rel.y * cosR,
  );
  let worldPos = rotated + pivot + u.rectPos;

  let ndc = vec2f(
    (worldPos.x / u.resolution.x) * 2.0 - 1.0,
    1.0 - (worldPos.y / u.resolution.y) * 2.0,
  );

  var out: VertexOutput;
  out.position = vec4f(ndc, 0.0, 1.0);
  // 2.5D (M2): project the local (already-scaled) quad corner through the camera MVP.
  if (u.is3D > 0.5) { out.position = u.mvp * vec4f(local, 0.0, 1.0); }
  out.uv = p;
  out.worldPos = worldPos;
  return out;
}

// The drawn quad: the signed shape box grown by quadPad on each side (a mirrored box stays mirrored).
fn quadSize() -> vec2f {
  let sgn = select(vec2f(-1.0), vec2f(1.0), u.rectSize >= vec2f(0.0));
  return u.rectSize + vec2f(2.0 * u.quadPad) * sgn;
}

fn roundedBoxSDF(p: vec2f, size: vec2f, radii: vec4f) -> f32 {
  // radii = (topLeft, topRight, bottomRight, bottomLeft). localUV is centred at 0
  // with uv.y=0 at the top, so p.y>0 is the bottom half and p.x>0 the right half.
  let right = p.x > 0.0;
  let radius = select(
    select(radii.x, radii.y, right),  // top:    tl | tr
    select(radii.w, radii.z, right),  // bottom: bl | br
    p.y > 0.0
  );
  let q = abs(p) - size + vec2f(radius);
  return length(max(q, vec2f(0.0))) + min(max(q.x, q.y), 0.0) - radius;
}

fn circleSDF(p: vec2f, r: f32) -> f32 {
  return length(p) - r;
}

// B63: signed distance to an ellipse with semi-axes ab (an exact circle when they match). Closest point by
// the trig-free fixed-point iteration (evolute / curvature-centre step, 4 rounds), which converges for
// every point inside and outside (a Newton solve on the angle jumped branches on interior lines and
// fwidth() drew those jumps as seams). Sign from the implicit equation. CPU twin: core/shapeSdf.ts.
fn ellipseSDF(p: vec2f, ab: vec2f) -> f32 {
  let a = max(ab, vec2f(1e-4));
  if (abs(a.x - a.y) <= 1e-4 * max(a.x, a.y)) { return circleSDF(p, a.x); }
  let q = abs(p);
  var t = vec2f(0.70710678);
  let k = a.x * a.x - a.y * a.y;
  for (var i = 0; i < 4; i = i + 1) {
    let xy = a * t;
    let e = vec2f(k * t.x * t.x * t.x / a.x, -k * t.y * t.y * t.y / a.y);
    let r = length(xy - e);
    let qe = q - e;
    let ql = max(length(qe), 1e-6);
    t = clamp((qe * (r / ql) + e) / a, vec2f(0.0), vec2f(1.0));
    t = t / max(length(t), 1e-6);
  }
  let d = length(q - a * t);
  let kk = dot(q / a, q / a);
  return select(d, -d, kk < 1.0);
}

// N-pointed star SDF. Reflect the point into one point-sector, then measure the signed distance to
// that point's edge - the segment from the outer tip to the adjacent inner vertex. Inside < 0.
fn starSDF(p: vec2f, points: f32, outerR: f32, innerR: f32) -> f32 {
  let pi = 3.14159265;
  let n = max(points, 2.0);
  let an = pi / n;                 // half of a point's angular span
  let R = max(outerR, 1e-4);
  let ri = clamp(innerR, 1e-4, R);

  // Tips sit at -pi/2 + k*(2*an) (top first, matching the vector geometry). Shift so tips are at
  // multiples of 2*an, fold to [-an, an], mirror to [0, an].
  var a = atan2(p.y, p.x) + pi * 0.5;
  a = a - 2.0 * an * floor(a / (2.0 * an) + 0.5);
  a = abs(a);
  let r = length(p);
  let q = vec2f(r * cos(a), r * sin(a));   // tip along +x, edge sweeps toward +y

  let vOut = vec2f(R, 0.0);                 // outer tip
  let vIn = vec2f(ri * cos(an), ri * sin(an)); // adjacent inner vertex (on the sector boundary)
  let e = vIn - vOut;
  let w = q - vOut;
  let t = clamp(dot(w, e) / dot(e, e), 0.0, 1.0);
  let d = length(w - e * t);
  // Interior lies to the left of the tip→inner edge; make it negative.
  let cr = e.x * w.y - e.y * w.x;
  return select(d, -d, cr > 0.0);
}

${MASK_WGSL}

${FILL_WGSL}

// ── Pattern fill evaluation ───────────────────────────────────────────────
fn segDist(p: vec2f, a: vec2f, b: vec2f) -> f32 {
  let pa = p - a;
  let ba = b - a;
  let h = clamp(dot(pa, ba) / max(dot(ba, ba), 1e-6), 0.0, 1.0);
  return length(pa - ba * h);
}

// Coverage (0..1) of a pattern mark at content-space point cr within one tile,
// mirroring the SVG geometry in material.ts (tile = size + spacing).
fn patternCoverage(ptype: i32, cr: vec2f, tile: f32, s: f32, aa: f32) -> f32 {
  let half = s * 0.5;
  let c = tile * 0.5;
  if (ptype == 0) {
    // dots: circle radius s/2 at tile center
    return 1.0 - smoothstep(half - aa, half + aa, length(cr - vec2f(c)));
  }
  if (ptype == 1) {
    // horizontal line, stroke width s at y = tile/2
    return 1.0 - smoothstep(half - aa, half + aa, abs(cr.y - c));
  }
  if (ptype == 2) {
    // grid: horizontal + vertical lines, stroke width max(1, s/2)
    let hw = max(1.0, s * 0.5) * 0.5;
    let h = 1.0 - smoothstep(hw - aa, hw + aa, abs(cr.y - c));
    let v = 1.0 - smoothstep(hw - aa, hw + aa, abs(cr.x - c));
    return max(h, v);
  }
  if (ptype == 3) {
    // diagonal segment (0,tile)-(tile,0), stroke width s
    return 1.0 - smoothstep(half - aa, half + aa, segDist(cr, vec2f(0.0, tile), vec2f(tile, 0.0)));
  }
  if (ptype == 4) {
    // chevron polyline (0,t/2)-(t/2,0)-(t,t/2), stroke width s
    let d = min(
      segDist(cr, vec2f(0.0, c), vec2f(c, 0.0)),
      segDist(cr, vec2f(c, 0.0), vec2f(tile, c)),
    );
    return 1.0 - smoothstep(half - aa, half + aa, d);
  }
  return 0.0;
}

// Straight-alpha pattern color at pixel p (shape-local px). Tiles by size+spacing
// and rotates the tile content around its center, matching the SVG.
fn samplePattern(p: vec2f, aa: f32) -> vec4f {
  if (u.patA.x < 0.5) { return vec4f(0.0); }
  let tile = max(u.patA.z, 1.0);
  let angle = u.patA.w;
  let opacity = u.patB.y;

  let cell = fract(p / tile) * tile;
  let cen = vec2f(tile * 0.5);
  let ca = cos(-angle);
  let sa = sin(-angle);
  let rel = cell - cen;
  let cr = vec2f(rel.x * ca - rel.y * sa, rel.x * sa + rel.y * ca) + cen;

  let cov = patternCoverage(i32(u.patA.y), cr, tile, u.patB.x, aa);
  if (u.patB.z > 0.5) {
    // Opaque tile background with marks composited on top.
    return vec4f(mix(u.patBg.rgb, u.patColor.rgb, cov), opacity);
  }
  return vec4f(u.patColor.rgb, cov * opacity);
}

@fragment
fn fs(in: VertexOutput) -> @location(0) vec4f {
  // Shape-local px and the 0..1 uv across the true shape box. B63: the quad is padded by quadPad
  // (so a centred stroke is never cut), so gradients / patterns map through shapeUV, not the quad uv.
  // localUV stays signed (true layer-space position, as before); shapeUV follows the quad's vertex order.
  let boxSize = max(abs(u.rectSize), vec2f(1e-4));
  let localUV = (in.uv - vec2f(0.5)) * quadSize();
  let shapeUV = (in.uv - vec2f(0.5)) * abs(quadSize()) / boxSize + vec2f(0.5);
  let halfSize = boxSize * 0.5;
  let st = i32(u.shapeType);
  var dist: f32;

  if (st == 1) {
    // Ellipse (an exact circle when both semi-axes match). B63: it used to take min(halfSize) of a
    // 1.1x margin quad, so every circle drew 10% too large and a non-uniform scale gave a circle.
    dist = ellipseSDF(localUV, halfSize);
  } else if (st == 2) {
    // Star
    dist = starSDF(localUV, u.shapeParams.x, u.shapeParams.y, u.shapeParams.z);
  } else {
    // Rectangle (default, also polygon fallback). shapeParams carries the 4
    // per-corner radii (all equal to borderRadius when corners aren't independent).
    dist = roundedBoxSDF(localUV, halfSize, u.shapeParams);
  }

  var aa = fwidth(dist);
  // B63: a true distance changes by at most ~1 px per screen px; bound the ellipse's AA width by that so a
  // kink in its distance (the medial ridge) can never widen the edge. Circles never reach the bound.
  if (st == 1) { aa = min(aa, fwidth(localUV.x) + fwidth(localUV.y)); }

  // Fill
  let fillC = sampleFill(0, shapeUV, boxSize);
  var baseRGB = fillC.rgb;
  var baseA = fillC.a;

  // Pattern overlay (composited over the fill, clipped to the shape below).
  let pPat = shapeUV * boxSize;
  let pAA = max(fwidth(pPat.x), fwidth(pPat.y));
  let pat = samplePattern(pPat, pAA);
  if (pat.a > 0.0) {
    let outA = pat.a + baseA * (1.0 - pat.a);
    if (outA > 0.0) {
      baseRGB = (pat.rgb * pat.a + baseRGB * baseA * (1.0 - pat.a)) / outA;
    }
    baseA = outA;
  }

  let fillAlpha = 1.0 - smoothstep(-aa, aa, dist);
  var color = vec4f(baseRGB, baseA * u.opacity * fillAlpha);

  // Stroke
  if (u.strokeWidth > 0.0) {
    let strokeC = sampleFill(1, shapeUV, boxSize);
    if (strokeC.a > 0.0) {
      let strokeOuter = 1.0 - smoothstep(-aa, aa, dist - u.strokeWidth * 0.5);
      let strokeInner = 1.0 - smoothstep(-aa, aa, -(dist + u.strokeWidth * 0.5));
      let strokeAlpha = strokeOuter * strokeInner;
      let sc = vec4f(strokeC.rgb, strokeC.a * u.opacity * strokeAlpha);
      color = vec4f(mix(color.rgb, sc.rgb, sc.a), max(color.a, sc.a));
    }
  }

  let mA = computeMaskStackAlpha(in.worldPos, i32(u.maskCount + 0.5), u.masks);
  return vec4f(color.rgb, color.a * mA);
}
`; const TEXT_SHADER = /* wgsl */ `
struct MaskSlot {
  params: vec4f,
  center: vec2f,
  size: vec2f,
  rot: f32,
  points: f32,
  inner: f32,
  _pad: f32,
}

struct TextUniforms {
  resolution: vec2f,
  quadPos: vec2f,
  quadSize: vec2f,
  anchorPoint: vec2f,
  rotation: f32,
  opacity: f32,
  maskCount: f32,
  _pad1: f32,
  masks: array<MaskSlot, 8>,
  // 2.5D (M2): 0 for a 2D layer; 1 → project the quad through mvp.
  is3D: f32,
  _mvpPad0: f32,
  _mvpPad1: f32,
  _mvpPad2: f32,
  mvp: mat4x4<f32>,
}

@group(0) @binding(0) var<uniform> u: TextUniforms;
@group(0) @binding(1) var texSampler: sampler;
@group(0) @binding(2) var texData: texture_2d<f32>;

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
  @location(1) worldPos: vec2f,
}

@vertex
fn vs(@builtin(vertex_index) vi: u32) -> VertexOutput {
  var pos = array<vec2f, 6>(
    vec2f(0.0, 0.0),
    vec2f(1.0, 0.0),
    vec2f(0.0, 1.0),
    vec2f(0.0, 1.0),
    vec2f(1.0, 0.0),
    vec2f(1.0, 1.0),
  );

  let p = pos[vi];
  let local = (p - vec2f(0.5)) * u.quadSize;

  let pivot = u.anchorPoint;
  let rel = local - pivot;
  let cosR = cos(u.rotation);
  let sinR = sin(u.rotation);
  let rotated = vec2f(
    rel.x * cosR - rel.y * sinR,
    rel.x * sinR + rel.y * cosR,
  );
  let worldPos = rotated + pivot + u.quadPos;

  let ndc = vec2f(
    (worldPos.x / u.resolution.x) * 2.0 - 1.0,
    1.0 - (worldPos.y / u.resolution.y) * 2.0,
  );

  var out: VertexOutput;
  out.position = vec4f(ndc, 0.0, 1.0);
  // 2.5D (M2): project the local (already-scaled) quad corner through the camera MVP.
  if (u.is3D > 0.5) { out.position = u.mvp * vec4f(local, 0.0, 1.0); }
  out.uv = p;
  out.worldPos = worldPos;
  return out;
}

${MASK_WGSL}

@fragment
fn fs(in: VertexOutput) -> @location(0) vec4f {
  let color = textureSample(texData, texSampler, in.uv);
  let mA = computeMaskStackAlpha(in.worldPos, i32(u.maskCount + 0.5), u.masks);
  return vec4f(color.rgb, color.a * u.opacity * mA);
}
`;

const UNIFORM_ALIGN = 512;
const MAX_LAYERS = 512;
// One-shot warn when procedural expansion is clamped to the uniform-buffer cap.
let proceduralClampWarned = false;
let adjustSlotsWarned = false; // B11b-gpu: warn once when adjustments exceed the image-uniform slots
// The shape (rect/circle/star) uniform carries per-shape gradient fill + stroke
// data plus a pattern block, so it has its own larger stride, independent of the
// other pipelines. Layout (bytes): base 80 + masks 384 + fill/stroke arrays 3136
// + pattern 64 = 3664 (916 f32). The fill/stroke arrays are flat with index
// 0 = fill, 1 = stroke. Aligned up to a 256-byte multiple for dynamic offsets.
// 2.5D (M2): +80 bytes appended for the is3D flag (f916) + mvp mat4 (f920). ALIGN already has
// the headroom (3840 ≥ 3744); SIZE/FLOATS grown to cover the appended fields.
const SHAPE_UNIFORM_SIZE = 3744;
const SHAPE_UNIFORM_ALIGN = 3840;
const SHAPE_UNIFORM_FLOATS = 936;
const SHAPE_MVP_FLAG = 916; // float index of is3D
/** Float offsets of the fill arrays in the shape uniform (packFill; B63 adds PATH_FILL_LAYOUT). */
const SHAPE_FILL_LAYOUT = { header: 116, solid: 124, meta: 132, meta2: 196, colors: 260, pos: 772 };
const SHAPE_MVP_BASE = 920; // float index of mvp[0]

// Procedural pattern layer (Phase 1.5): a buffer-only quad whose fragment GENERATES the pattern
// per-pixel at full res (waves/plasma/kaleidoscope/mosaic), no input texture. Float layout MUST match
// the fill in renderPatternLayers() and the WGSL struct below.
const PATTERN_UNIFORM_FLOATS = 76;              // 24 scalars + 8 palette vec4 (f0..55) + 2.5D mvp
const PATTERN_UNIFORM_SIZE = 304;               // 224 (base) + is3D(f56) + pad + mvp(f60..75)
const PATTERN_UNIFORM_ALIGN = 512;              // dynamic-offset alignment (256-multiple, ≥ SIZE)
const PATTERN_MVP_FLAG = 56; // float index of is3D
const PATTERN_MVP_BASE = 60; // float index of mvp[0]
const PATTERN_MAX_STOPS = 8;
// Blend-with-below: layer.blendMode → the pipeline variant + the fragment output form (frozen).
const PATTERN_BLEND_INDEX: Record<string, number> = { normal: 0, add: 1, multiply: 2, screen: 3, overlay: 0 };
type PatternBlendKey = 'normal' | 'add' | 'multiply' | 'screen';
const PATTERN_BLEND_KEY: Record<number, PatternBlendKey> = { 0: 'normal', 1: 'add', 2: 'multiply', 3: 'screen' };

const PATTERN_SHADER = /* wgsl */ `
struct PatternU {
  resolution: vec2f,      // 0,1
  quadPos: vec2f,         // 2,3
  quadSize: vec2f,        // 4,5
  anchorPoint: vec2f,     // 6,7
  rotation: f32,          // 8  (layer rotation, radians)
  opacity: f32,           // 9
  time: f32,              // 10 (seconds)
  patternType: f32,       // 11
  scale: f32,             // 12
  speed: f32,             // 13
  patRot: f32,            // 14 (pattern rotation, degrees)
  complexity: f32,        // 15
  warp: f32,              // 16
  contrast: f32,          // 17
  paletteMode: f32,       // 18 (0 linear, 1 smooth)
  paletteCount: f32,      // 19
  blendMode: f32,         // 20 (fragment output form, matched to the pipeline's blend state)
  // B58 blobField (pattern id 11) only; 0 for every other type. They also pad the palette to 16 bytes.
  blobSeed: f32,          // 21 (integer seed)
  blobFloor: f32,         // 22 (0 = mesh field, >0 = cloud-floor top edge from the bottom)
  blobLumps: f32,         // 23
  palette: array<vec4f, ${PATTERN_MAX_STOPS}>, // 24..55 (rgb, pos)
  // 2.5D (M2): 0 for a 2D layer; 1 → project the quad through mvp.
  is3D: f32,              // 56
  blobSoft: f32,          // 57 (B58 softness)
  blobBillow: f32,        // 58 (B58 billow)
  _mvpPad2: f32,          // 59
  mvp: mat4x4<f32>,       // 60..75
}
@group(0) @binding(0) var<uniform> u: PatternU;

struct VO { @builtin(position) position: vec4f, @location(0) uv: vec2f }

@vertex
fn vs(@builtin(vertex_index) vi: u32) -> VO {
  var pos = array<vec2f, 6>(vec2f(0,0), vec2f(1,0), vec2f(0,1), vec2f(0,1), vec2f(1,0), vec2f(1,1));
  let p = pos[vi];
  let local = (p - vec2f(0.5)) * u.quadSize;
  let rel = local - u.anchorPoint;
  let cr = cos(u.rotation); let sr = sin(u.rotation);
  let rotated = vec2f(rel.x * cr - rel.y * sr, rel.x * sr + rel.y * cr);
  let world = rotated + u.anchorPoint + u.quadPos;
  let ndc = vec2f((world.x / u.resolution.x) * 2.0 - 1.0, 1.0 - (world.y / u.resolution.y) * 2.0);
  var o: VO; o.position = vec4f(ndc, 0.0, 1.0);
  // 2.5D (M2): project the local (already-scaled) quad corner through the camera MVP.
  if (u.is3D > 0.5) { o.position = u.mvp * vec4f(local, 0.0, 1.0); }
  o.uv = p; return o;
}

fn rot2(p: vec2f, deg: f32) -> vec2f { let a = deg * 0.017453292; let c = cos(a); let s = sin(a); return vec2f(p.x*c - p.y*s, p.x*s + p.y*c); }
fn phash(p: vec2f) -> f32 { return fract(sin(p.x*127.1 + p.y*311.7) * 43758.5453); }
fn pvnoise(p: vec2f) -> f32 {
  let ip = floor(p); let fp = fract(p); let uu = fp*fp*(3.0 - 2.0*fp);
  let a = phash(ip); let b = phash(ip+vec2f(1,0)); let c = phash(ip+vec2f(0,1)); let d = phash(ip+vec2f(1,1));
  return mix(mix(a,b,uu.x), mix(c,d,uu.x), uu.y);
}
fn pfbm(p0: vec2f, oct: i32) -> f32 {
  var v = 0.0; var amp = 0.5; var f = 1.0;
  for (var i = 0; i < oct; i = i + 1) { v = v + amp * pvnoise(p0 * f); f = f * 2.0; amp = amp * 0.5; }
  return v;
}
fn pworley(g: vec2f, sp: f32) -> vec2f {
  let cell = floor(g); var best = 9.0; var bh = 0.0;
  for (var oy = -1; oy <= 1; oy = oy + 1) { for (var ox = -1; ox <= 1; ox = ox + 1) {
    let nb = cell + vec2f(f32(ox), f32(oy));
    let jx = nb.x + phash(nb) + 0.3*sin(sp + phash(nb)*6.2831);
    let jy = nb.y + phash(vec2f(nb.y, nb.x)) + 0.3*cos(sp + phash(vec2f(nb.y, nb.x))*6.2831);
    let d = length(g - vec2f(jx, jy));
    if (d < best) { best = d; bh = phash(nb * vec2f(1.7, 1.3) + vec2f(0.3, 0.7)); }
  } }
  return vec2f(best, bh);
}
fn patternValue(uv: vec2f) -> f32 {
  var p = (uv - vec2f(0.5)) * vec2f(u.quadSize.x / max(1.0, u.quadSize.y), 1.0);
  p = rot2(p, u.patRot);
  let s = max(0.05, u.scale) * 4.0; let sp = u.time * u.speed;
  if (u.warp > 0.0) { let wx = p.x; p.x = p.x + u.warp*0.3*sin(p.y*3.0 + sp); p.y = p.y + u.warp*0.3*cos(wx*3.0 + sp); }
  var val = 0.0;
  let pt = i32(u.patternType);
  if (pt == 0) {
    let n = max(1, i32(u.complexity)); var a = 0.0;
    for (var i = 0; i < n; i = i + 1) { let ang = f32(i) * 2.399963; a = a + sin((p.x*cos(ang) + p.y*sin(ang)) * s + sp * (1.0 + f32(i)*0.2)); }
    val = a / f32(n) * 0.5 + 0.5;
  } else if (pt == 1) {
    let x = p.x * s; let y = p.y * s;
    let a = sin(x+sp) + sin(y+sp*1.1) + sin((x+y)*0.7+sp*0.8) + sin(length(vec2f(x,y))+sp*1.3);
    val = a / 4.0 * 0.5 + 0.5;
  } else if (pt == 2) {
    let r = length(p); let n = max(2, i32(u.complexity));
    var ang = atan2(p.y, p.x) / 6.2831853;
    ang = abs(fract(ang * f32(n) + 1.0) * 2.0 - 1.0);
    val = pfbm(vec2f(ang*s + sp*0.1, r*s - sp*0.2), 3);
  } else if (pt == 3) {
    let w = pworley(p * s, sp); val = w.y;
  } else if (pt == 4) {
    let x = p.x * s; let y = p.y * s;
    let w1 = pfbm(vec2f(x + sp*0.1, y), 4);
    let w2 = pfbm(vec2f(x + w1*0.8 + 1.7, y + w1*0.8 + 9.2), 4);
    val = pfbm(vec2f(x + w2 + sp*0.05, y + w2), 5);
  } else if (pt == 5) {
    let w = pworley(p * s, sp); val = 1.0 - min(1.0, w.x);
  } else if (pt == 6) {
    let r = length(p); val = sin(r*s*2.0 - sp*2.0)*0.5 + 0.5;
  } else if (pt == 7) {
    let r = length(p) + 0.001; let ang = atan2(p.y, p.x); let n = max(1, i32(u.complexity));
    val = sin(ang*f32(n) + log(r)*s - sp)*0.5 + 0.5;
  } else if (pt == 8) {
    let g1 = sin((p.x*cos(0.2) + p.y*sin(0.2))*s + sp);
    let g2 = sin((p.x*cos(-0.5) + p.y*sin(-0.5))*s*1.1 - sp);
    val = g1*g2*0.5 + 0.5;
  } else if (pt == 9) {
    let ang = atan2(p.y, p.x)/6.2831853 + 0.5;
    val = fract(ang + sp*0.08);
  } else {
    let x = p.x * s; let y = p.y * s; let k = 2.0 + u.warp*4.0;
    let qx = pfbm(vec2f(x, y), 4); let qy = pfbm(vec2f(x + 5.2, y + 1.3), 4);
    val = pfbm(vec2f(x + qx*k + sp*0.1, y + qy*k), 4);
  }
  return clamp((val - 0.5) * (1.0 + u.contrast*2.0) + 0.5, 0.0, 1.0);
}
// ---- B58 blobField: WGSL twin of patterns/blobField.ts (integer hash, so CPU == GPU) ----
fn bHash(a: u32) -> u32 {
  var x = a;
  x = x ^ (x >> 16u); x = x * 0x7feb352du; x = x ^ (x >> 15u); x = x * 0x846ca68bu; x = x ^ (x >> 16u);
  return x;
}
fn bHash3(a: i32, b: i32, c: i32) -> u32 { return bHash(bitcast<u32>(a) ^ bHash(bitcast<u32>(b) ^ bHash(bitcast<u32>(c)))); }
fn bRand(a: i32, b: i32, c: i32) -> f32 { return f32(bHash3(a, b, c) >> 8u) / 16777216.0; }
fn bNoise(x: f32, y: f32, salt: i32) -> f32 {
  let fx0 = floor(x); let fy0 = floor(y);
  let ix = i32(fx0); let iy = i32(fy0);
  let fx = x - fx0; let fy = y - fy0;
  let ux = fx*fx*(3.0 - 2.0*fx); let uy = fy*fy*(3.0 - 2.0*fy);
  let a = bRand(ix, iy, salt); let b = bRand(ix + 1, iy, salt); let c = bRand(ix, iy + 1, salt); let d = bRand(ix + 1, iy + 1, salt);
  let ab = a + (b - a) * ux; let cd = c + (d - c) * ux;
  return ab + (cd - ab) * uy;
}
fn bFbm(x: f32, y: f32, salt: i32) -> f32 {
  var v = 0.0; var amp = 0.5; var f = 1.0;
  for (var o = 0; o < 4; o = o + 1) { v = v + amp * bNoise(x * f, y * f, salt + o * 1013); f = f * 2.0; amp = amp * 0.5; }
  return v / 0.9375;
}
fn bRamp(v: f32) -> vec3f {
  let n = i32(u.paletteCount);
  if (n <= 0) { return vec3f(v); }
  if (v <= u.palette[0].w) { return u.palette[0].xyz; }
  if (v >= u.palette[n-1].w) { return u.palette[n-1].xyz; }
  for (var i = 0; i < n-1; i = i + 1) {
    let a = u.palette[i]; let b = u.palette[i+1];
    if (v >= a.w && v <= b.w) {
      var t = (v - a.w) / max(0.0001, b.w - a.w);
      if (u.paletteMode > 0.5) { t = t*t*(3.0 - 2.0*t); }
      return mix(a.xyz, b.xyz, t);
    }
  }
  return u.palette[n-1].xyz;
}
fn blobField(uv: vec2f) -> vec4f {
  let aspect = u.quadSize.x / max(1.0, u.quadSize.y);
  let seed = i32(u.blobSeed + 0.5);
  let tt = u.time * u.speed;
  var p = rot2((uv - vec2f(0.5)) * vec2f(aspect, 1.0), u.patRot);
  let size = max(0.05, u.scale);
  if (u.warp > 0.0) {
    let wx = bFbm(p.x * 2.2 / size + tt * 0.11, p.y * 2.2 / size, seed + 101) - 0.5;
    let wy = bFbm(p.x * 2.2 / size + 5.2, p.y * 2.2 / size - tt * 0.13, seed + 202) - 0.5;
    p = p + u.warp * 0.5 * vec2f(wx, wy);
  }
  var col = vec3f(0.0);
  var alpha = 1.0;
  if (u.blobFloor > 0.0) {
    let edgeN = bFbm(p.x * 1.6 / size + tt * 0.25, tt * 0.12, seed + 303) - 0.5;
    let edgeY = 0.5 - u.blobFloor + u.blobLumps * 2.0 * edgeN;
    let depth = p.y - edgeY;
    let feather = 0.05 * u.blobSoft;
    let e = clamp((depth + feather) / (2.0 * feather), 0.0, 1.0);
    alpha = e * e * (3.0 - 2.0 * e);
    let bil = bFbm(p.x * 3.0 / size + tt * 0.1, p.y * 3.0 / size - tt * 0.05, seed + 404) - 0.5;
    let k = clamp(depth / max(0.05, u.blobFloor) + u.blobBillow * bil, 0.0, 1.0);
    col = bRamp(k);
  } else {
    let count = clamp(i32(u.complexity + 0.5), 1, 16);
    var es = array<f32, 16>();
    var m = -1e30;
    for (var i = 0; i < 16; i = i + 1) {
      if (i >= count) { break; }
      let hx = bRand(i, 0, seed); let hy = bRand(i, 1, seed);
      let p1 = bRand(i, 2, seed) * 6.2831853; let p2 = bRand(i, 3, seed) * 6.2831853;
      let f1 = 0.45 + 0.8 * bRand(i, 4, seed); let f2 = 0.45 + 0.8 * bRand(i, 5, seed);
      let rv = bRand(i, 6, seed);
      let c = vec2f((hx - 0.5) * 0.9 * aspect + 0.22 * sin(tt * f1 + p1), (hy - 0.5) * 0.9 + 0.22 * cos(tt * f2 + p2));
      let r = (0.62 / sqrt(max(1.0, f32(count)) / 4.0)) * size * (0.7 + 0.6 * rv);
      let d = p - c;
      let e = -dot(d, d) / (r * r * u.blobSoft);
      es[i] = e;
      m = max(m, e);
    }
    let n = max(1, i32(u.paletteCount));
    var sw = 0.0; var acc = vec3f(0.0);
    for (var i = 0; i < 16; i = i + 1) {
      if (i >= count) { break; }
      let w = exp(es[i] - m);
      sw = sw + w;
      acc = acc + w * u.palette[i % n].xyz;
    }
    col = acc / sw;
  }
  if (u.contrast != 0.0) { col = clamp((col - vec3f(0.5)) * (1.0 + u.contrast) + vec3f(0.5), vec3f(0.0), vec3f(1.0)); }
  return vec4f(col, alpha);
}
fn samplePalette(v: f32) -> vec3f {
  let n = i32(u.paletteCount);
  if (n <= 0) { return vec3f(v); }
  if (v <= u.palette[0].w) { return u.palette[0].xyz; }
  if (v >= u.palette[n-1].w) { return u.palette[n-1].xyz; }
  for (var i = 0; i < n-1; i = i + 1) {
    let a = u.palette[i]; let b = u.palette[i+1];
    if (v >= a.w && v <= b.w) {
      var t = (v - a.w) / max(0.0001, b.w - a.w);
      if (u.paletteMode > 0.5) { t = t*t*(3.0 - 2.0*t); }
      return mix(a.xyz, b.xyz, t);
    }
  }
  return u.palette[n-1].xyz;
}

@fragment
fn fs(in: VO) -> @location(0) vec4f {
  var col: vec3f;
  var a = u.opacity;
  if (i32(u.patternType) == 11) {
    // B58 blobField: colour + alpha straight from the field (cloud floor is transparent above its edge).
    let bf = blobField(in.uv);
    col = bf.rgb;
    a = a * bf.a;
  } else {
    col = samplePalette(patternValue(in.uv));
  }
  let m = i32(u.blendMode);
  // Output form must match the selected pipeline's blend state (opacity-correct):
  //  multiply: dst*mix(1,col,a)  [blend dst,zero]     screen: col*a*(1-dst)+dst  [blend one-minus-dst,one]
  if (m == 2) { return vec4f(mix(vec3f(1.0), col, a), 1.0); }
  if (m == 3) { return vec4f(col * a, a); }
  return vec4f(col, a); // normal (over) / add (src-alpha,one) - same output, different blend state
}
`;
// 2.5D (M2): +80 bytes (is3D f108, mvp f112..127) → struct 512, fits UNIFORM_ALIGN (512) exactly.
const TEXT_UNIFORM_SIZE = 512;
const TEXT_MVP_FLAG = 108; // float index of is3D
const TEXT_MVP_BASE = 112; // float index of mvp[0]
const TEXT_UNIFORM_FLOATS = 128; // packer view length (covers mvp)

// ---- Adjustment-variant insertions (B11b-gpu). Only imageShaderSource(true) contains these. ----
const ADJUST_BELOW_BINDING = `
// Adjustment variant only: the untouched composite below the adjustment (premultiplied).
@group(0) @binding(3) var belowTex: texture_2d<f32>;`;

// The quad covers the whole target, so the copied composite is sampled at this fragment's own texel
// (exact, no interpolation drift). Mix-only (the split plan's last pass): texData already holds the
// effected + blurred / glowed result; mix it with the below by k = opacity x mask alpha.
// B38 glass (adjustGlass = 1, mix-only): the mask stack's signed distance + outward normal (band =
// edgeWidth) bend the blurred backdrop outward near the outline and light the rim from lightAngle.
// CPU twin: core/effects/glass.ts glassMixPixel (verify:glass, gpu:glass).
const ADJUST_FS_PROLOGUE = `  let adjDims = vec2f(textureDimensions(texData));
  let adjUV = in.position.xy / adjDims;
  if (i32(u.adjustMode + 0.5) == ${ADJUST_MODE.mixOnly}) {
    if (u.adjustGlass > 0.5) {
      let gRefr = u.liftR;
      let gEdge = u.liftG;
      let gHigh = u.liftB;
      let gAng = u.liftIntensity * 0.017453292519943295;
      let gFld = computeMaskStack(in.worldPos, i32(u.maskCount + 0.5), u.masks, max(gEdge, 0.0));
      let gK = clamp(u.opacity * gFld.x, 0.0, 1.0);
      var gOff = vec2f(0.0);
      var gLight = 0.0;
      if (gEdge > 0.0) {
        let gRim = 1.0 - clamp(-gFld.y / gEdge, 0.0, 1.0);
        let gR2 = gRim * gRim;
        gOff = gFld.zw * (gRefr * gR2);
        let gD = gFld.z * cos(gAng) + gFld.w * sin(gAng);
        gLight = gHigh * gR2 * gR2 * (max(gD, 0.0) + ${GLASS_BACK_RIM} * max(-gD, 0.0));
      }
      let gFx = textureSampleLevel(texData, texSampler, (in.position.xy + gOff) / adjDims, 0.0);
      let gLit = vec4f(min(gFx.rgb + vec3f(gLight * gFx.a), vec3f(gFx.a)), gFx.a);
      return mix(textureSampleLevel(belowTex, texSampler, adjUV, 0.0), gLit, gK);
    }
    let adjFx = textureSampleLevel(texData, texSampler, adjUV, 0.0);
    let adjK = clamp(u.opacity * computeMaskStackAlpha(in.worldPos, i32(u.maskCount + 0.5), u.masks), 0.0, 1.0);
    return mix(textureSampleLevel(belowTex, texSampler, adjUV, 0.0), adjFx, adjK);
  }
`;

// Effects run in composition space on the copied composite.
const ADJUST_FS_UV = `
  uv = adjUV;`;

// Warps + spatial effects filtered the PREMULTIPLIED composite (correct: no dark fringes); the basic
// filters + colour effects that follow run on straight colour, like on an image layer.
const ADJUST_FS_UNPREMULTIPLY = `
  color = vec4f(select(vec3f(0.0), color.rgb / max(color.a, 1e-4), color.a > 1e-4), color.a);`;

// B57: a precomp texture is premultiplied (its layers blended into a transparent target), so un-premultiply
// it before the straight-colour stages; otherwise anti-aliased edges and semi-transparent content came out
// darkened (c * a * a). No-op for straight sources (srcPremultiplied = 0) and opaque pixels.
const SRC_FS_UNPREMULTIPLY = `
  if (u.srcPremultiplied > 0.5) {
    color = vec4f(select(vec3f(0.0), color.rgb / max(color.a, 1e-4), color.a > 1e-4), color.a);
  }`;

// Clamp + re-premultiply the effected colour; apply-only returns it (into the split plan's
// intermediate), apply-mix mixes it with the below by k = opacity x mask alpha.
const ADJUST_FS_EPILOGUE = `  if (u.adjustMode > 0.5) {
    let adjA = clamp(color.a, 0.0, 1.0);
    let adjEff = vec4f(clamp(color.rgb, vec3f(0.0), vec3f(1.0)) * adjA, adjA);
    if (i32(u.adjustMode + 0.5) == ${ADJUST_MODE.applyOnly}) { return adjEff; }
    return mix(textureSampleLevel(belowTex, texSampler, adjUV, 0.0), adjEff, clamp(u.opacity * mA, 0.0, 1.0));
  }
`;

// The image / video / precomp fragment shader, generated in two variants. `adjust` = false is the
// shader every image + video layer draws with; every `${adjust ? ... : ''}` below is empty for it, so
// its WGSL is unchanged. `adjust` = true is the adjustment-layer variant (B11b-gpu): it samples the
// copied composite below the adjustment, runs the same effect stack + basic filters over it, and
// mixes the result with the untouched below by opacity x masks (see core/effects/adjustmentComposite).
function imageShaderSource(adjust: boolean): string {
  return /* wgsl */ `
struct MaskSlot {
  params: vec4f,
  center: vec2f,
  size: vec2f,
  rot: f32,
  points: f32,
  inner: f32,
  _pad: f32,
}

// One entry in the image effect stack: type + up to 7 params.
struct EffectSlot {
  a: vec4f, // (type, p0, p1, p2)
  b: vec4f, // (p3, p4, p5, p6)
}

struct ImageUniforms {
  resolution: vec2f,
  quadPos: vec2f,
  quadSize: vec2f,
  anchorPoint: vec2f,
  rotation: f32,
  opacity: f32,
  brightness: f32,
  contrast: f32,
  saturation: f32,
  exposure: f32,
  gamma: f32,
  maskCount: f32,
  liftR: f32,
  liftG: f32,
  liftB: f32,
  liftIntensity: f32,
  gammaR: f32,
  gammaG: f32,
  gammaB: f32,
  gammaIntensity: f32,
  gainR: f32,
  gainG: f32,
  gainB: f32,
  gainIntensity: f32,
  masks: array<MaskSlot, 8>,
  // Effect stack appended after masks (mask base index unchanged).
  effectCount: f32,
  effectTime: f32,  // frame number, seeds procedural/noise effects
  // B11b-gpu: 0 on every image / video draw; ADJUST_MODE (1..3) on the adjustment-variant pipeline.
  adjustMode: f32,
  // B38: 1 on a glass shape's mix-only pass (its rim bend + highlight ride in lift R/G/B/I, which the
  // mix-only pass never reads as lift); 0 everywhere else.
  adjustGlass: f32,
  effects: array<EffectSlot, 16>,
  // 2.5D (M2): 0 for a 2D layer; 1 → project the quad through mvp (image/video/precomp cards).
  is3D: f32,
  _mvpPad0: f32,
  _mvpPad1: f32,
  _mvpPad2: f32,
  mvp: mat4x4<f32>,
  // Source container rotation in DEGREES (phone/portrait video: 90/180/270). 0 for images/text and for
  // landscape footage. Rotates ONLY the base-texture sampling UV (see rotateSrcUV / fs), so the decoded
  // CODED (un-rotated) frame displays upright on the rotation-corrected quad with no per-frame CPU work.
  srcRotation: f32,
  // Refine Edge (B10e): band radius in px (0 = off), contrast, decontaminate. See core/refineEdge.ts.
  refineRadius: f32,
  refineContrast: f32,
  refineDecontam: f32,
  // B57: 1 = the texture holds PREMULTIPLIED colour (a precomp rendered into a transparent target);
  // un-premultiplied after the warp + spatial stages. 0 (images, video, lottie) = straight colour.
  srcPremultiplied: f32,
}

@group(0) @binding(0) var<uniform> u: ImageUniforms;
@group(0) @binding(1) var texSampler: sampler;
@group(0) @binding(2) var texData: texture_2d<f32>;${adjust ? ADJUST_BELOW_BINDING : ''}

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
  @location(1) worldPos: vec2f,
}

@vertex
fn vs(@builtin(vertex_index) vi: u32) -> VertexOutput {
  var pos = array<vec2f, 6>(
    vec2f(0.0, 0.0),
    vec2f(1.0, 0.0),
    vec2f(0.0, 1.0),
    vec2f(0.0, 1.0),
    vec2f(1.0, 0.0),
    vec2f(1.0, 1.0),
  );

  let p = pos[vi];
  let local = (p - vec2f(0.5)) * u.quadSize;

  let pivot = u.anchorPoint;
  let rel = local - pivot;
  let cosR = cos(u.rotation);
  let sinR = sin(u.rotation);
  let rotated = vec2f(
    rel.x * cosR - rel.y * sinR,
    rel.x * sinR + rel.y * cosR,
  );
  let worldPos = rotated + pivot + u.quadPos;

  let ndc = vec2f(
    (worldPos.x / u.resolution.x) * 2.0 - 1.0,
    1.0 - (worldPos.y / u.resolution.y) * 2.0,
  );

  var out: VertexOutput;
  out.position = vec4f(ndc, 0.0, 1.0);
  // 2.5D (M2): project the local (already-scaled) quad corner through the camera MVP.
  if (u.is3D > 0.5) { out.position = u.mvp * vec4f(local, 0.0, 1.0); }
  out.uv = p;
  out.worldPos = worldPos;
  return out;
}

fn applyLiftGammaGain(color: vec3f) -> vec3f {
  // Lift (shadows)
  var c = color;
  let liftBias = vec3f(u.liftR, u.liftG, u.liftB) * u.liftIntensity;
  c = c + liftBias * (1.0 - c);

  // Gamma (midtones)
  let gammaBias = vec3f(u.gammaR, u.gammaG, u.gammaB) * u.gammaIntensity;
  let gammaAdj = 1.0 / max(vec3f(1.0) + gammaBias, vec3f(0.01));
  c = pow(max(c, vec3f(0.0)), gammaAdj);

  // Gain (highlights)
  let gainBias = vec3f(u.gainR, u.gainG, u.gainB) * u.gainIntensity;
  c = c * (vec3f(1.0) + gainBias);

  return clamp(c, vec3f(0.0), vec3f(1.0));
}

fn rgb2hsv(c: vec3f) -> vec3f {
  let K = vec4f(0.0, -1.0 / 3.0, 2.0 / 3.0, -1.0);
  let p = mix(vec4f(c.bg, K.wz), vec4f(c.gb, K.xy), step(c.b, c.g));
  let q = mix(vec4f(p.xyw, c.r), vec4f(c.r, p.yzx), step(p.x, c.r));
  let d = q.x - min(q.w, q.y);
  let e = 1.0e-10;
  return vec3f(abs(q.z + (q.w - q.y) / (6.0 * d + e)), d / (q.x + e), q.x);
}

fn hsv2rgb(c: vec3f) -> vec3f {
  let K = vec4f(1.0, 2.0 / 3.0, 1.0 / 3.0, 3.0);
  let p = abs(fract(c.xxx + K.xyz) * 6.0 - K.www);
  return c.z * mix(K.xxx, clamp(p - K.xxx, vec3f(0.0), vec3f(1.0)), c.y);
}

// RGB<->HSL (lightness), the twin of core/effects/hsl.ts (verify:hsl), used by the hslSecondary effect.
fn rgb2hsl(c: vec3f) -> vec3f {
  let mx = max(c.r, max(c.g, c.b));
  let mn = min(c.r, min(c.g, c.b));
  let l = (mx + mn) * 0.5;
  let d = mx - mn;
  var h = 0.0;
  var s = 0.0;
  if (d > 1.0e-6) {
    s = select(d / (2.0 - mx - mn), d / (mx + mn), l <= 0.5);
    if (mx == c.r) { h = (c.g - c.b) / d + select(0.0, 6.0, c.g < c.b); }
    else if (mx == c.g) { h = (c.b - c.r) / d + 2.0; }
    else { h = (c.r - c.g) / d + 4.0; }
    h = h / 6.0;
  }
  return vec3f(h, s, l);
}
fn hslHue2rgb(p: f32, q: f32, tin: f32) -> f32 {
  let t = fract(tin);
  if (t < 1.0 / 6.0) { return p + (q - p) * 6.0 * t; }
  if (t < 0.5) { return q; }
  if (t < 2.0 / 3.0) { return p + (q - p) * (2.0 / 3.0 - t) * 6.0; }
  return p;
}
fn hsl2rgb(c: vec3f) -> vec3f {
  let h = c.x; let s = c.y; let l = c.z;
  if (s <= 0.0) { return vec3f(l); }
  let q = select(l + s - l * s, l * (1.0 + s), l < 0.5);
  let p = 2.0 * l - q;
  return vec3f(hslHue2rgb(p, q, h + 1.0 / 3.0), hslHue2rgb(p, q, h), hslHue2rgb(p, q, h - 1.0 / 3.0));
}

fn hash21(p: vec2f) -> f32 {
  var p3 = fract(vec3f(p.xyx) * 0.1031);
  p3 = p3 + dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

fn valueNoise(p: vec2f) -> f32 {
  let i = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  let a = hash21(i);
  let b = hash21(i + vec2f(1.0, 0.0));
  let c = hash21(i + vec2f(0.0, 1.0));
  let d = hash21(i + vec2f(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

fn fbm(p: vec2f) -> f32 {
  var v = 0.0;
  var amp = 0.5;
  var freq = p;
  for (var i = 0; i < 5; i = i + 1) {
    v = v + amp * valueNoise(freq);
    freq = freq * 2.0;
    amp = amp * 0.5;
  }
  return v;
}

// Nearest Worley/Voronoi feature point to p (searches the 3x3 neighbourhood of
// jittered cell centres). Shared by the cellular warps (crystallize/voronoi/
// facet/pointillize snap the sample UV to it) and the cellular color patterns.
fn voronoiCenter(p: vec2f) -> vec2f {
  let ip = floor(p);
  var best = 1.0e9;
  var bestC = p;
  for (var j = -1; j <= 1; j = j + 1) {
    for (var i = -1; i <= 1; i = i + 1) {
      let cell = ip + vec2f(f32(i), f32(j));
      let o = vec2f(hash21(cell), hash21(cell + vec2f(37.2, 17.1)));
      let cp = cell + o;
      let d = distance(p, cp);
      if (d < best) {
        best = d;
        bestC = cp;
      }
    }
  }
  return bestC;
}

// Snap p to the centre of its pointy-top hexagonal cell via cube-coordinate
// rounding. Used by the hexPixelate warp.
fn hexCenter(p: vec2f) -> vec2f {
  let q = 0.5773502692 * p.x - 0.3333333333 * p.y;
  let rr = 0.6666666667 * p.y;
  let cx = q;
  let cz = rr;
  let cy = -cx - cz;
  var rx = round(cx);
  var ry = round(cy);
  var rz = round(cz);
  let dx = abs(rx - cx);
  let dy = abs(ry - cy);
  let dz = abs(rz - cz);
  if (dx > dy && dx > dz) {
    rx = -ry - rz;
  } else if (dy > dz) {
    ry = -rx - rz;
  } else {
    rz = -rx - ry;
  }
  return vec2f(1.7320508076 * (rx + rz * 0.5), 1.5 * rz);
}

// ── Texture-aware helpers (class C single-pass). Layer textures have no mipmaps,
// so textureSampleLevel at LOD 0 is exact and, unlike textureSample, is valid in
// the non-uniform control flow these run under. ──
fn sampleTex(uv: vec2f) -> vec3f {
  return textureSampleLevel(texData, texSampler, uv, 0.0).rgb;
}

fn lumaOf(rgb: vec3f) -> f32 {
  return dot(rgb, vec3f(0.299, 0.587, 0.114));
}

// 3x3 gaussian; pass a scaled texel to widen the blur radius.
fn blur3x3(uv: vec2f, texel: vec2f) -> vec3f {
  var s = sampleTex(uv) * 0.25;
  s = s + sampleTex(uv + vec2f(0.0, -texel.y)) * 0.125;
  s = s + sampleTex(uv + vec2f(0.0, texel.y)) * 0.125;
  s = s + sampleTex(uv + vec2f(-texel.x, 0.0)) * 0.125;
  s = s + sampleTex(uv + vec2f(texel.x, 0.0)) * 0.125;
  s = s + sampleTex(uv + vec2f(-texel.x, -texel.y)) * 0.0625;
  s = s + sampleTex(uv + vec2f(texel.x, -texel.y)) * 0.0625;
  s = s + sampleTex(uv + vec2f(-texel.x, texel.y)) * 0.0625;
  s = s + sampleTex(uv + vec2f(texel.x, texel.y)) * 0.0625;
  return s;
}

// Sobel gradient magnitude on luma over a 3x3 neighbourhood.
fn sobelLuma(uv: vec2f, texel: vec2f) -> f32 {
  let tl = lumaOf(sampleTex(uv + vec2f(-texel.x, -texel.y)));
  let tc = lumaOf(sampleTex(uv + vec2f(0.0, -texel.y)));
  let tr = lumaOf(sampleTex(uv + vec2f(texel.x, -texel.y)));
  let ml = lumaOf(sampleTex(uv + vec2f(-texel.x, 0.0)));
  let mr = lumaOf(sampleTex(uv + vec2f(texel.x, 0.0)));
  let bl = lumaOf(sampleTex(uv + vec2f(-texel.x, texel.y)));
  let bc = lumaOf(sampleTex(uv + vec2f(0.0, texel.y)));
  let br = lumaOf(sampleTex(uv + vec2f(texel.x, texel.y)));
  let gx = -tl - 2.0 * ml - bl + tr + 2.0 * mr + br;
  let gy = -tl - 2.0 * tc - tr + bl + 2.0 * bc + br;
  return sqrt(gx * gx + gy * gy);
}

// Constant-cost disc ops: sample two concentric rings (+center) scaled by a uv
// radius, so cost is independent of the radius in pixels. Used by the C2
// morphological / matte / blur filters.
fn discBlurRGBA(uv: vec2f, rad: vec2f) -> vec4f {
  var sum = textureSampleLevel(texData, texSampler, uv, 0.0);
  var cnt = 1.0;
  for (var i = 0; i < 12; i = i + 1) {
    let ang = f32(i) * 0.5235988;
    let d = vec2f(cos(ang), sin(ang));
    sum = sum + textureSampleLevel(texData, texSampler, uv + d * rad, 0.0);
    sum = sum + textureSampleLevel(texData, texSampler, uv + d * rad * 0.5, 0.0);
    cnt = cnt + 2.0;
  }
  return sum / cnt;
}

fn discDilate(uv: vec2f, rad: vec2f) -> vec4f {
  var mx = textureSampleLevel(texData, texSampler, uv, 0.0);
  for (var i = 0; i < 8; i = i + 1) {
    let ang = f32(i) * 0.7853982;
    let d = vec2f(cos(ang), sin(ang));
    mx = max(mx, textureSampleLevel(texData, texSampler, uv + d * rad, 0.0));
    mx = max(mx, textureSampleLevel(texData, texSampler, uv + d * rad * 0.5, 0.0));
  }
  return mx;
}

fn discErode(uv: vec2f, rad: vec2f) -> vec4f {
  var mn = textureSampleLevel(texData, texSampler, uv, 0.0);
  for (var i = 0; i < 8; i = i + 1) {
    let ang = f32(i) * 0.7853982;
    let d = vec2f(cos(ang), sin(ang));
    mn = min(mn, textureSampleLevel(texData, texSampler, uv + d * rad, 0.0));
    mn = min(mn, textureSampleLevel(texData, texSampler, uv + d * rad * 0.5, 0.0));
  }
  return mn;
}

// Single-pass approximations of morphological opening (erode then dilate) and
// closing (dilate then erode): per direction erode/dilate against the centre,
// then dilate/erode across directions. Identity at rad 0.
fn morphOpen(uv: vec2f, rad: vec2f) -> vec4f {
  let center = textureSampleLevel(texData, texSampler, uv, 0.0);
  var res = vec4f(0.0);
  for (var i = 0; i < 8; i = i + 1) {
    let ang = f32(i) * 0.7853982;
    let d = vec2f(cos(ang), sin(ang));
    res = max(res, min(center, textureSampleLevel(texData, texSampler, uv + d * rad, 0.0)));
  }
  return res;
}

fn morphClose(uv: vec2f, rad: vec2f) -> vec4f {
  let center = textureSampleLevel(texData, texSampler, uv, 0.0);
  var res = vec4f(1.0);
  for (var i = 0; i < 8; i = i + 1) {
    let ang = f32(i) * 0.7853982;
    let d = vec2f(cos(ang), sin(ang));
    res = min(res, max(center, textureSampleLevel(texData, texSampler, uv + d * rad, 0.0)));
  }
  return res;
}

// Kuwahara edge-preserving smoothing: the mean of whichever of the 4 corner 3x3
// quadrants has the least colour variance - the classic oil-painting operator.
fn kuwahara(uv: vec2f, rad: vec2f) -> vec3f {
  var bestMean = sampleTex(uv);
  var bestVar = 1.0e9;
  for (var q = 0; q < 4; q = q + 1) {
    let sx = select(-1.0, 1.0, q == 1 || q == 3);
    let sy = select(-1.0, 1.0, q == 2 || q == 3);
    var mean = vec3f(0.0);
    var m2 = vec3f(0.0);
    for (var j = 0; j < 3; j = j + 1) {
      for (var i = 0; i < 3; i = i + 1) {
        let s = sampleTex(uv + vec2f(f32(i) * sx, f32(j) * sy) * rad);
        mean = mean + s;
        m2 = m2 + s * s;
      }
    }
    mean = mean / 9.0;
    let varc = m2 / 9.0 - mean * mean;
    let vsum = varc.r + varc.g + varc.b;
    if (vsum < bestVar) {
      bestVar = vsum;
      bestMean = mean;
    }
  }
  return bestMean;
}

${IMPACT_EFFECTS_WGSL}

// Per-pixel color effect stack (class A). type ids match effectRegistry.EFFECT_TYPE,
// interpolated below so registry and shader can't drift. Unknown types are no-ops.
// uv (0..1 across the image) and time (frame number) drive procedural/noise
// effects; effects may modify alpha (keying/opacity).
fn applyColorEffect(color: vec4f, a: vec4f, b: vec4f, uv: vec2f, time: f32) -> vec4f {
  let t = i32(a.x);
  let p0 = a.y;
  var c = color.rgb;
  var alpha = color.a;
  let luma = dot(c, vec3f(0.2126, 0.7152, 0.0722));
  switch t {
    case ${EFFECT_TYPE.vibrance}: {
      let sat = max(c.r, max(c.g, c.b)) - min(c.r, min(c.g, c.b));
      c = mix(vec3f(luma), c, 1.0 + p0 * (1.0 - sat));
    }
    case ${EFFECT_TYPE.hueShift}: {
      var hsv = rgb2hsv(c);
      hsv.x = fract(hsv.x + p0 / 360.0);
      c = hsv2rgb(hsv);
    }
    case ${EFFECT_TYPE.temperature}: {
      c = c + vec3f(p0 * 0.2, 0.0, -p0 * 0.2);
    }
    case ${EFFECT_TYPE.tint}: {
      c = c + vec3f(-p0 * 0.1, p0 * 0.2, -p0 * 0.1);
    }
    case ${EFFECT_TYPE.whiteBalance}: {
      c = c + vec3f(p0 * 0.15, p0 * 0.05, -p0 * 0.15);
    }
    case ${EFFECT_TYPE.blacks}: {
      c = c + vec3f(p0 * 0.15 * (1.0 - smoothstep(0.0, 0.4, luma)));
    }
    case ${EFFECT_TYPE.whites}: {
      c = c + vec3f(p0 * 0.15 * smoothstep(0.6, 1.0, luma));
    }
    case ${EFFECT_TYPE.shadows}: {
      c = c + vec3f(p0 * 0.25 * (1.0 - smoothstep(0.0, 0.5, luma)));
    }
    case ${EFFECT_TYPE.highlights}: {
      c = c + vec3f(p0 * 0.25 * smoothstep(0.5, 1.0, luma));
    }
    case ${EFFECT_TYPE.midtones}: {
      c = pow(max(c, vec3f(0.0)), vec3f(1.0 / max(1.0 + p0 * 0.5, 0.01)));
    }
    case ${EFFECT_TYPE.lift}: {
      c = c + vec3f(p0 * 0.2) * (vec3f(1.0) - c);
    }
    case ${EFFECT_TYPE.gammaColor}: {
      c = pow(max(c, vec3f(0.0)), vec3f(1.0 / max(p0, 0.01)));
    }
    case ${EFFECT_TYPE.gain}: {
      c = c * p0;
    }
    case ${EFFECT_TYPE.levels}: {
      c = clamp((c - vec3f(p0)) / max(1.0 - p0, 0.001), vec3f(0.0), vec3f(1.0));
    }
    case ${EFFECT_TYPE.curvesRGB}: {
      c = mix(c, smoothstep(vec3f(0.0), vec3f(1.0), c), p0);
    }
    case ${EFFECT_TYPE.curvesR}: {
      c.r = mix(c.r, smoothstep(0.0, 1.0, c.r), p0);
    }
    case ${EFFECT_TYPE.curvesG}: {
      c.g = mix(c.g, smoothstep(0.0, 1.0, c.g), p0);
    }
    case ${EFFECT_TYPE.curvesB}: {
      c.b = mix(c.b, smoothstep(0.0, 1.0, c.b), p0);
    }
    case ${EFFECT_TYPE.posterize}: {
      let n = max(floor(p0), 2.0);
      c = round(c * (n - 1.0)) / (n - 1.0);
    }
    case ${EFFECT_TYPE.solarize}: {
      c = select(c, vec3f(1.0) - c, c > vec3f(p0));
    }

    // ── A2: stylization & palette mapping ──
    case ${EFFECT_TYPE.threshold}: {
      c = vec3f(select(0.0, 1.0, luma > p0));
    }
    case ${EFFECT_TYPE.invert}: {
      c = mix(c, vec3f(1.0) - c, p0);
    }
    case ${EFFECT_TYPE.colorize}: {
      c = mix(c, luma * vec3f(1.0, 0.75, 0.4), p0);
    }
    case ${EFFECT_TYPE.duotone}: {
      let dt = mix(vec3f(0.1, 0.1, 0.4), vec3f(1.0, 0.85, 0.3), luma);
      c = mix(c, dt, p0);
    }
    case ${EFFECT_TYPE.tritone}: {
      let sh = vec3f(0.05, 0.05, 0.2);
      let mid = vec3f(0.6, 0.3, 0.4);
      let hi = vec3f(1.0, 0.9, 0.7);
      var tt = mix(sh, mid, clamp(luma * 2.0, 0.0, 1.0));
      tt = mix(tt, hi, clamp((luma - 0.5) * 2.0, 0.0, 1.0));
      c = mix(c, tt, p0);
    }
    case ${EFFECT_TYPE.gradientMap}: {
      let g0 = vec3f(0.0, 0.1, 0.4);
      let g1 = vec3f(0.8, 0.1, 0.5);
      let g2 = vec3f(1.0, 0.9, 0.2);
      var gm = mix(g0, g1, clamp(luma * 2.0, 0.0, 1.0));
      gm = mix(gm, g2, clamp((luma - 0.5) * 2.0, 0.0, 1.0));
      c = mix(c, gm, p0);
    }
    case ${EFFECT_TYPE.sepia}: {
      let se = vec3f(
        dot(c, vec3f(0.393, 0.769, 0.189)),
        dot(c, vec3f(0.349, 0.686, 0.168)),
        dot(c, vec3f(0.272, 0.534, 0.131)),
      );
      c = mix(c, se, p0);
    }
    case ${EFFECT_TYPE.monochrome}: {
      c = mix(c, vec3f(luma), p0);
    }
    case ${EFFECT_TYPE.bwMixer}: {
      c = vec3f(mix(luma, dot(c, vec3f(0.5, 0.35, 0.15)), p0));
    }
    case ${EFFECT_TYPE.colorBalance}: {
      c = c + vec3f(p0 * 0.1, 0.0, -p0 * 0.1);
    }
    case ${EFFECT_TYPE.splitToning}: {
      let toned = c * mix(vec3f(0.4, 0.6, 1.0), vec3f(1.0, 0.8, 0.5), luma);
      c = mix(c, toned, p0);
    }
    case ${EFFECT_TYPE.falseColor}: {
      let fc = vec3f(smoothstep(0.0, 0.5, luma), smoothstep(0.25, 0.75, luma), smoothstep(0.5, 1.0, luma));
      c = mix(c, fc, p0);
    }
    case ${EFFECT_TYPE.thermalVision}: {
      let tc = vec3f(
        clamp(luma * 2.0, 0.0, 1.0),
        clamp(luma * 2.0 - 0.5, 0.0, 1.0),
        clamp(luma * 4.0 - 3.0, 0.0, 1.0) + clamp(1.0 - luma * 4.0, 0.0, 1.0),
      );
      c = mix(c, tc, p0);
    }
    case ${EFFECT_TYPE.infrared}: {
      c = mix(c, vec3f(c.g, c.b, c.r), p0);
    }
    case ${EFFECT_TYPE.selectiveColor}: {
      let w = clamp(c.r - max(c.g, c.b), 0.0, 1.0);
      c = mix(c, mix(vec3f(luma), c, 1.0 + p0), w);
    }
    case ${EFFECT_TYPE.replaceColor}: {
      let d = 1.0 - clamp(length(c - vec3f(0.8, 0.1, 0.1)) * 2.0, 0.0, 1.0);
      c = mix(c, vec3f(0.1, 0.3, 0.9), d * p0);
    }
    case ${EFFECT_TYPE.channelMixer}: {
      c = vec3f(
        c.r + p0 * (c.g - c.r),
        c.g + p0 * (c.b - c.g),
        c.b + p0 * (c.r - c.b),
      );
    }
    case ${EFFECT_TYPE.extractRed}: {
      c = mix(c, vec3f(c.r, 0.0, 0.0), p0);
    }
    case ${EFFECT_TYPE.extractGreen}: {
      c = mix(c, vec3f(0.0, c.g, 0.0), p0);
    }
    case ${EFFECT_TYPE.extractBlue}: {
      c = mix(c, vec3f(0.0, 0.0, c.b), p0);
    }

    // ── A3: channel/alpha math + procedural + grain ──
    case ${EFFECT_TYPE.alphaOnly}: {
      c = mix(c, vec3f(alpha), p0);
    }
    case ${EFFECT_TYPE.swapChannels}: {
      let mode = i32(p0 + 0.5);
      if (mode == 1) { c = vec3f(c.g, c.r, c.b); }
      else if (mode == 2) { c = vec3f(c.b, c.g, c.r); }
      else if (mode == 3) { c = vec3f(c.r, c.b, c.g); }
    }
    case ${EFFECT_TYPE.opacity}: {
      alpha = alpha * p0;
    }
    case ${EFFECT_TYPE.alphaThreshold}: {
      alpha = alpha * step(p0, alpha);
    }
    case ${EFFECT_TYPE.lumaKey}: {
      alpha = alpha * smoothstep(p0 - 0.05, p0 + 0.05, luma);
    }
    case ${EFFECT_TYPE.chromaKey}: {
      // params: [tolerance, keyR, keyG, keyB, softness]. Key out pixels within
      // the tolerance RGB distance of the key color (default green), soft-edged.
      let key = vec3f(a.z, a.w, b.x);
      let tol = a.y;
      let soft = max(b.y, 0.001);
      let d = distance(c, key);
      alpha = alpha * smoothstep(tol, tol + soft, d);
    }
    case ${EFFECT_TYPE.spillSuppression}: {
      let m = max(c.r, c.b);
      c.g = mix(c.g, min(c.g, m), p0 * step(m, c.g));
    }
    case ${EFFECT_TYPE.gradientFill}: {
      c = mix(c, mix(vec3f(0.1, 0.2, 0.6), vec3f(0.9, 0.5, 0.2), uv.y), p0);
    }
    case ${EFFECT_TYPE.noiseFill}: {
      c = mix(c, vec3f(hash21(uv * 500.0 + time)), p0);
    }
    case ${EFFECT_TYPE.patternFill}: {
      c = mix(c, vec3f(step(0.5, fract((uv.x + uv.y) * 20.0))), p0);
    }
    case ${EFFECT_TYPE.checkerboard}: {
      let ch = (floor(uv.x * 16.0) + floor(uv.y * 16.0)) % 2.0;
      c = mix(c, vec3f(ch), p0);
    }
    case ${EFFECT_TYPE.dots}: {
      let g = fract(uv * 20.0) - vec2f(0.5);
      c = mix(c, vec3f(step(length(g), 0.3)), p0);
    }
    case ${EFFECT_TYPE.stripes}: {
      c = mix(c, vec3f(step(0.5, fract(uv.y * 20.0))), p0);
    }
    case ${EFFECT_TYPE.plasma}: {
      let v = sin(uv.x * 10.0 + time * 0.1) + sin(uv.y * 10.0 + time * 0.1) + sin((uv.x + uv.y) * 10.0);
      let pc = 0.5 + 0.5 * vec3f(sin(v), sin(v + 2.0), sin(v + 4.0));
      c = mix(c, pc, p0);
    }
    case ${EFFECT_TYPE.clouds}: {
      c = mix(c, vec3f(fbm(uv * 4.0 + vec2f(time * 0.01))), p0);
    }
    case ${EFFECT_TYPE.addNoise}: {
      c = c + vec3f((hash21(uv * 800.0 + time) - 0.5) * p0);
    }
    case ${EFFECT_TYPE.filmGrain}: {
      // B91 grain v2: [amount, size, colour]; size 0 + colour 0 (every old 1-param grain) = the original line.
      if (a.z <= 0.0 && a.w <= 0.0) {
        c = c + vec3f((hash21(uv * 1000.0 + time * 1.7) - 0.5) * p0 * 0.6);
      } else {
        c = c + impactGrain(uv, time, a);
      }
    }
    case ${EFFECT_TYPE.gaussianNoise}: {
      let n = (hash21(uv * 700.0 + time) + hash21(uv * 700.0 + time + 13.0) + hash21(uv * 700.0 + time + 27.0)) / 3.0 - 0.5;
      c = c + vec3f(n * p0);
    }
    case ${EFFECT_TYPE.saltAndPepper}: {
      let r = hash21(uv * 900.0 + time);
      if (r < p0 * 0.5) { c = vec3f(0.0); }
      else if (r > 1.0 - p0 * 0.5) { c = vec3f(1.0); }
    }
    case ${EFFECT_TYPE.perlinNoise}: {
      c = mix(c, vec3f(valueNoise(uv * 20.0 + vec2f(time * 0.05))), p0);
    }
    case ${EFFECT_TYPE.fractalNoise}: {
      c = mix(c, vec3f(fbm(uv * 8.0 + vec2f(time * 0.03))), p0);
    }
    case ${EFFECT_TYPE.dust}: {
      c = c + vec3f(step(1.0 - p0 * 0.05, hash21(uv * 1500.0 + floor(time))));
    }
    case ${EFFECT_TYPE.voronoiPattern}: {
      let sp = uv * 12.0;
      let cell = floor(voronoiCenter(sp));
      let col = vec3f(hash21(cell + vec2f(1.3, 5.7)), hash21(cell + vec2f(13.1, 7.7)), hash21(cell + vec2f(41.2, 91.3)));
      c = mix(c, col, p0);
    }
    case ${EFFECT_TYPE.cellularPattern}: {
      let sp = uv * 12.0;
      let d = clamp(distance(sp, voronoiCenter(sp)), 0.0, 1.0);
      c = mix(c, vec3f(d), p0);
    }
    // Radial vignette: mirrors core/effects/vignette.ts (verify:vignette). params [amount, radius, softness].
    case ${EFFECT_TYPE.vignette}: {
      let vAmount = clamp(a.y, 0.0, 1.0);
      let vRadius = clamp(a.z, 0.0, 1.5);
      let vSoft = clamp(a.w, 0.0, 1.0);
      let vDist = length((uv - vec2f(0.5)) * 2.0); // 0 centre .. ~1.414 corner
      let vFactor = 1.0 - smoothstep(vRadius - vSoft, vRadius, vDist);
      c = c * mix(1.0, vFactor, vAmount);
    }
    // B91 custom-colour split tone (luminance-preserving gradient map through two colours).
    case ${EFFECT_TYPE.splitToneCustom}: {
      c = impactSplitTone(c, a, b);
    }
    // HSL secondary: hue/sat/lightness adjust, optionally gated to a hue range (rangeWidth<1). Mirrors
    // core/effects/hsl.ts (verify:hsl). params [hueShiftDeg, satScale, lightAdd, rangeCenter, rangeWidth].
    case ${EFFECT_TYPE.hslSecondary}: {
      let hueShift = a.y / 360.0;   // slider is degrees; the pure math is in turns
      let satScale = a.z;
      let lightAdd = a.w;
      let rangeCenter = b.x;        // hue 0..1
      let rangeWidth = b.y;         // >= 1 -> global
      let hsl = rgb2hsl(c);
      var mask = 1.0;
      if (rangeWidth < 1.0) {
        let dd = abs(fract(hsl.x) - fract(rangeCenter));
        let dh = min(dd, 1.0 - dd);
        mask = 1.0 - smoothstep(rangeWidth, rangeWidth + 0.1, dh);
      }
      let h2 = fract(hsl.x + hueShift);
      let s2 = clamp(hsl.y * satScale, 0.0, 1.0);
      let l2 = clamp(hsl.z + lightAdd, 0.0, 1.0);
      c = mix(c, hsl2rgb(vec3f(h2, s2, l2)), mask);
    }

    default: {}
  }
  return vec4f(c, alpha);
}

// Pre-sample UV warp stack (class B). Each case remaps the sampling coordinate;
// the caller composes them in effect order BEFORE the texture is sampled. type ids
// match effectRegistry.EFFECT_TYPE (interpolated below so registry and shader can't
// drift). Unknown types pass through. Contract: geometric warps let uv leave 0..1
// (revealed as a transparent border by the caller); tiling/fold warps keep uv in
// range themselves. aspect keeps radial distortions circular on screen; time
// animates the wave family. ctr is uv centred at 0; ca is aspect-corrected.
fn applyWarpEffect(uv: vec2f, a: vec4f, b: vec4f, aspect: f32, time: f32) -> vec2f {
  let t = i32(a.x);
  let p0 = a.y;
  var w = uv;
  let ctr = uv - vec2f(0.5);
  let ca = vec2f(ctr.x * aspect, ctr.y);
  let r = length(ca);
  switch t {
    // ── B1: geometry & radial distortion ──
    case ${EFFECT_TYPE.rotate}: {
      let ang = -p0 * 0.017453292;
      let cs = cos(ang);
      let sn = sin(ang);
      let d = vec2f(ca.x * cs - ca.y * sn, ca.x * sn + ca.y * cs);
      w = vec2f(d.x / aspect, d.y) + vec2f(0.5);
    }
    case ${EFFECT_TYPE.flipH}: {
      if (p0 > 0.5) { w = vec2f(1.0 - uv.x, uv.y); }
    }
    case ${EFFECT_TYPE.flipV}: {
      if (p0 > 0.5) { w = vec2f(uv.x, 1.0 - uv.y); }
    }
    case ${EFFECT_TYPE.scale}: {
      w = ctr / max(p0, 0.001) + vec2f(0.5);
    }
    case ${EFFECT_TYPE.crop}: {
      let m = p0 * 0.5;
      if (uv.x < m || uv.x > 1.0 - m || uv.y < m || uv.y > 1.0 - m) {
        w = vec2f(-1.0, -1.0);
      }
    }
    case ${EFFECT_TYPE.perspective}: {
      let sx = 1.0 + p0 * (uv.y - 0.5) * 2.0;
      w = vec2f(ctr.x / max(sx, 0.05) + 0.5, uv.y);
    }
    case ${EFFECT_TYPE.shear}: {
      w = vec2f(uv.x + (uv.y - 0.5) * p0, uv.y);
    }
    case ${EFFECT_TYPE.skew}: {
      let k = tan(clamp(p0, -80.0, 80.0) * 0.017453292);
      w = vec2f(uv.x + (uv.y - 0.5) * k, uv.y);
    }
    case ${EFFECT_TYPE.affineTransform}: {
      let ang = -p0 * 0.7853982;
      let cs = cos(ang);
      let sn = sin(ang);
      let d = vec2f(ca.x * cs - ca.y * sn, ca.x * sn + ca.y * cs) / max(1.0 + p0 * 0.3, 0.05);
      w = vec2f(d.x / aspect, d.y) + vec2f(0.5);
    }
    case ${EFFECT_TYPE.offset}: {
      w = vec2f(fract(uv.x - p0), uv.y);
    }
    case ${EFFECT_TYPE.lensDistortion}: {
      let f = 1.0 + p0 * (r * r) + p0 * 0.5 * (r * r * r * r);
      let d = ca * f;
      w = vec2f(d.x / aspect, d.y) + vec2f(0.5);
    }
    case ${EFFECT_TYPE.barrelDistortion}: {
      let d = ca * (1.0 + p0 * 0.8 * (r * r));
      w = vec2f(d.x / aspect, d.y) + vec2f(0.5);
    }
    case ${EFFECT_TYPE.pincushion}: {
      let d = ca * (1.0 - p0 * 0.8 * (r * r));
      w = vec2f(d.x / aspect, d.y) + vec2f(0.5);
    }
    case ${EFFECT_TYPE.fisheye}: {
      let maxr = 0.7071;
      let rn = clamp(r / maxr, 0.0, 1.0);
      let theta = atan2(ca.y, ca.x);
      let rr = mix(r, sin(rn * 1.5707963) * maxr, p0);
      let d = vec2f(cos(theta), sin(theta)) * rr;
      w = vec2f(d.x / aspect, d.y) + vec2f(0.5);
    }
    case ${EFFECT_TYPE.spherize}: {
      let maxr = 0.5;
      if (r < maxr && r > 1.0e-5) {
        let rn = r / maxr;
        let d = ca * mix(1.0, sin(rn * 1.5707963) / rn, p0);
        w = vec2f(d.x / aspect, d.y) + vec2f(0.5);
      }
    }
    case ${EFFECT_TYPE.bulge}: {
      // B57: params [amount, centreX, centreY, radius] (centre in UV, radius in texture heights).
      // radius <= 0 (an old 1-param bulge) keeps the centred bulge. CPU twin: core/effects/layerEffects.ts.
      var c0 = vec2f(0.5);
      var maxr = 0.5;
      if (b.x > 0.0) { c0 = vec2f(a.z, a.w); maxr = b.x; }
      let cb = vec2f((uv.x - c0.x) * aspect, uv.y - c0.y);
      let rb = length(cb);
      if (rb < maxr && rb > 1.0e-5) {
        let d = normalize(cb) * pow(rb / maxr, 1.0 - p0) * maxr;
        w = vec2f(d.x / aspect, d.y) + c0;
      }
    }
    case ${EFFECT_TYPE.pinch}: {
      let maxr = 0.5;
      if (r < maxr && r > 1.0e-5) {
        let d = normalize(ca) * pow(r / maxr, 1.0 + p0) * maxr;
        w = vec2f(d.x / aspect, d.y) + vec2f(0.5);
      }
    }
    case ${EFFECT_TYPE.twirl}: {
      let maxr = 0.7071;
      let frac = clamp(1.0 - r / maxr, 0.0, 1.0);
      let ang = p0 * 0.017453292 * frac;
      let cs = cos(ang);
      let sn = sin(ang);
      let d = vec2f(ca.x * cs - ca.y * sn, ca.x * sn + ca.y * cs);
      w = vec2f(d.x / aspect, d.y) + vec2f(0.5);
    }
    case ${EFFECT_TYPE.polarCoordinates}: {
      let theta = atan2(ctr.y, ctr.x);
      let rad = clamp(length(ctr) * 2.0, 0.0, 1.0);
      w = mix(uv, vec2f((theta + 3.14159265) / 6.2831853, rad), p0);
    }

    // ── B2: waves, tiling, pixelation, cellular ──
    case ${EFFECT_TYPE.wave}: {
      w = vec2f(uv.x + sin(uv.y * 12.0 + time * 0.05) * (p0 / 500.0), uv.y);
    }
    case ${EFFECT_TYPE.ripple}: {
      let off = sin(r * 40.0 - time * 0.08) * (p0 / 800.0);
      let d = ca + normalize(ca + vec2f(1.0e-5)) * off;
      w = vec2f(d.x / aspect, d.y) + vec2f(0.5);
    }
    case ${EFFECT_TYPE.zigzag}: {
      let tw = abs(fract(r * 20.0) - 0.5) * 4.0 - 1.0;
      let d = ca + normalize(ca + vec2f(1.0e-5)) * tw * (p0 / 800.0);
      w = vec2f(d.x / aspect, d.y) + vec2f(0.5);
    }
    case ${EFFECT_TYPE.turbulentDisplace}: {
      let amp = p0 / 400.0;
      let nx = fbm(uv * 6.0 + vec2f(time * 0.02, 0.0)) - 0.5;
      let ny = fbm(uv * 6.0 + vec2f(31.4, 17.7) + vec2f(0.0, time * 0.02)) - 0.5;
      w = uv + vec2f(nx, ny) * amp;
    }
    case ${EFFECT_TYPE.perspectiveWarp}: {
      let sy = 1.0 + p0 * (uv.x - 0.5) * 2.0;
      w = vec2f(uv.x, ctr.y / max(sy, 0.05) + 0.5);
    }
    case ${EFFECT_TYPE.mirror}: {
      w = vec2f(mix(uv.x, 0.5 - abs(uv.x - 0.5), p0), uv.y);
    }
    case ${EFFECT_TYPE.kaleidoscope}: {
      let wedge = 6.2831853 / max(p0, 2.0);
      var ang = atan2(ca.y, ca.x);
      ang = ang - floor(ang / wedge) * wedge;
      ang = abs(ang - wedge * 0.5);
      let d = vec2f(cos(ang), sin(ang)) * r;
      w = vec2f(d.x / aspect, d.y) + vec2f(0.5);
    }
    case ${EFFECT_TYPE.pixelate}: {
      let cells = max(u.quadSize / max(p0, 1.0), vec2f(1.0));
      w = (floor(uv * cells) + vec2f(0.5)) / cells;
    }
    case ${EFFECT_TYPE.mosaic}: {
      let n = max(max(u.quadSize.x, u.quadSize.y) / max(p0, 1.0), 1.0);
      w = (floor(uv * n) + vec2f(0.5)) / n;
    }
    case ${EFFECT_TYPE.blockPixelation}: {
      let cells = max(u.quadSize / max(p0 * 2.0, 1.0), vec2f(1.0));
      w = (floor(uv * cells) + vec2f(0.5)) / cells;
    }
    case ${EFFECT_TYPE.hexPixelate}: {
      let cells = max(u.quadSize.y / max(p0, 1.0), 1.0);
      let hc = hexCenter(vec2f(uv.x * aspect, uv.y) * cells);
      w = vec2f((hc.x / cells) / aspect, hc.y / cells);
    }
    case ${EFFECT_TYPE.crystallize}: {
      let cells = max(u.quadSize.y / max(p0, 1.0), 1.0);
      let cc = voronoiCenter(vec2f(uv.x * aspect, uv.y) * cells);
      w = vec2f((cc.x / cells) / aspect, cc.y / cells);
    }
    case ${EFFECT_TYPE.voronoi}: {
      let cells = max(u.quadSize.y / max(p0, 1.0), 1.0);
      let cc = voronoiCenter(vec2f(uv.x * aspect, uv.y) * cells);
      w = vec2f((cc.x / cells) / aspect, cc.y / cells);
    }
    case ${EFFECT_TYPE.facet}: {
      let cells = max(u.quadSize.y / max(p0 * 0.5, 1.0), 1.0);
      let cc = voronoiCenter(vec2f(uv.x * aspect, uv.y) * cells);
      w = vec2f((cc.x / cells) / aspect, cc.y / cells);
    }
    case ${EFFECT_TYPE.pointillize}: {
      let cells = max(u.quadSize.y / max(p0, 1.0), 1.0);
      let cc = voronoiCenter(vec2f(uv.x * aspect, uv.y) * cells);
      w = vec2f((cc.x / cells) / aspect, cc.y / cells);
    }
    // Motion tile (B17-gpu): repeat the layer tilesX x tilesY with optional mirror + a seamless scroll
    // phase. Mirrors core/effects/tileParams.ts tileUV (verify:pattern-tile); keeps uv in [0,1) via fract
    // so the caller's inBounds border test stays 1 (no transparent border for a tiling warp).
    // params: tilesX=a.y, tilesY=a.z, scrollX=a.w, scrollY=b.x (normalized 0..1 phase), mirror=b.y (0/1).
    case ${EFFECT_TYPE.motionTile}: {
      let tilesX = max(a.y, 1.0);
      let tilesY = max(a.z, 1.0);
      let su = uv.x * tilesX + a.w;
      let sv = uv.y * tilesY + b.x;
      var fu = fract(su);
      var fv = fract(sv);
      if (b.y > 0.5) {
        if ((i32(floor(su)) & 1) != 0) { fu = 1.0 - fu; }
        if ((i32(floor(sv)) & 1) != 0) { fv = 1.0 - fv; }
      }
      w = vec2f(fu, fv);
    }
    default: {}
  }
  return w;
}

// Texture-aware spatial stack (class C, single-pass). Runs right after the base
// sample so it can re-read the texture: B3 chromatic/retro re-sample at per-channel
// offset UVs; C1 convolution reads 3x3 neighbours; C2 morphological/matte scan a
// disc. Neighbour reads come from the raw texture (composing multiple spatial ops
// needs an RTT ping-pong, a later batch). type ids match effectRegistry.EFFECT_TYPE.
// texel = 1 uv per screen pixel; effects are identity at their default param (0).
${LIQUID_DRIP_WGSL}
fn applySpatialEffect(color: vec4f, a: vec4f, b: vec4f, uv: vec2f, texel: vec2f, time: f32) -> vec4f {
  let t = i32(a.x);
  let p0 = a.y;
  var c = color.rgb;
  var alpha = color.a;
  switch t {
    // ── B3: chromatic & retro ──
    case ${EFFECT_TYPE.rgbSplit}: {
      let off = p0 * texel.x;
      c = vec3f(sampleTex(uv + vec2f(off, 0.0)).r, c.g, sampleTex(uv - vec2f(off, 0.0)).b);
    }
    case ${EFFECT_TYPE.channelOffset}: {
      let off = p0 * texel.x;
      c = vec3f(sampleTex(uv + vec2f(off, 0.0)).r, c.g, sampleTex(uv - vec2f(off, 0.0)).b);
    }
    case ${EFFECT_TYPE.chromaticAberration}: {
      let dir = uv - vec2f(0.5);
      let amt = p0 * 0.002;
      c = vec3f(sampleTex(uv + dir * amt).r, c.g, sampleTex(uv - dir * amt).b);
    }
    case ${EFFECT_TYPE.refraction}: {
      let n = vec2f(fbm(uv * 8.0) - 0.5, fbm(uv * 8.0 + vec2f(21.7, 9.3)) - 0.5);
      c = sampleTex(uv + n * p0 * 0.05);
    }
    case ${EFFECT_TYPE.heatDistortion}: {
      let dx = sin(uv.y * 40.0 + time * 0.2) * p0 * 0.01;
      let dy = (fbm(uv * 10.0 + vec2f(0.0, time * 0.1)) - 0.5) * p0 * 0.01;
      c = sampleTex(uv + vec2f(dx, dy));
    }
    case ${EFFECT_TYPE.digitalGlitch}: {
      let row = floor(uv.y * 40.0);
      var du = 0.0;
      if (hash21(vec2f(row, floor(time * 0.5))) < p0 * 0.5) {
        du = (hash21(vec2f(row, 7.0)) - 0.5) * p0 * 0.2;
      }
      let off = p0 * texel.x * 6.0;
      c = vec3f(
        sampleTex(uv + vec2f(du + off, 0.0)).r,
        sampleTex(uv + vec2f(du, 0.0)).g,
        sampleTex(uv + vec2f(du - off, 0.0)).b,
      );
      // B57: on a premultiplied source with transparency (a text / shape precomp) the slice shifts the
      // coverage too, so a shifted row is not drawn as a black bar. Opaque / straight sources unchanged.
      if (u.srcPremultiplied > 0.5) {
        alpha = max(textureSampleLevel(texData, texSampler, uv + vec2f(du + off, 0.0), 0.0).a,
          max(textureSampleLevel(texData, texSampler, uv + vec2f(du, 0.0), 0.0).a,
              textureSampleLevel(texData, texSampler, uv + vec2f(du - off, 0.0), 0.0).a));
      }
    }
    case ${EFFECT_TYPE.vhs}: {
      let jitter = (hash21(vec2f(floor(uv.y * 220.0), floor(time))) - 0.5) * p0 * 0.02;
      let off = p0 * texel.x * 3.0;
      var vc = vec3f(
        sampleTex(uv + vec2f(jitter + off, 0.0)).r,
        sampleTex(uv + vec2f(jitter, 0.0)).g,
        sampleTex(uv + vec2f(jitter - off, 0.0)).b,
      );
      vc = vc * (1.0 - p0 * 0.2 * (0.5 + 0.5 * sin(uv.y * 400.0)));
      vc = vc + vec3f((hash21(uv * 500.0 + time) - 0.5) * p0 * 0.1);
      c = vc;
    }
    case ${EFFECT_TYPE.vhsNoise}: {
      let n = hash21(uv * vec2f(300.0, 800.0) + floor(time * 2.0));
      let band = step(0.985, fract(uv.y * 3.0 + time * 0.05));
      c = mix(c, vec3f(n), p0 * (0.3 + band * 0.7));
    }
    case ${EFFECT_TYPE.crtMonitor}: {
      let cc = uv - vec2f(0.5);
      let r2 = dot(cc, cc);
      let buv = uv + cc * r2 * p0 * 0.3;
      var col = sampleTex(buv);
      col = col * (1.0 - p0 * 0.3 * (0.5 - 0.5 * sin(buv.x * 500.0)));
      col = col * (1.0 - p0 * 0.3 * (0.5 - 0.5 * sin(buv.y * 350.0)));
      col = col * (1.0 - p0 * r2 * 1.2);
      c = col;
    }
    case ${EFFECT_TYPE.scanlines}: {
      c = c * (1.0 - p0 * 0.5 * (0.5 - 0.5 * sin(uv.y * 300.0)));
    }
    case ${EFFECT_TYPE.scanlineNoise}: {
      c = c * (1.0 - p0 * 0.5 * (0.5 - 0.5 * sin(uv.y * 300.0)));
      c = c + vec3f((hash21(uv * 400.0 + floor(time)) - 0.5) * p0 * 0.15);
    }

    // ── C1: convolution - sharpen & edge detect ──
    case ${EFFECT_TYPE.sharpen}: {
      let n = sampleTex(uv + vec2f(0.0, -texel.y)) + sampleTex(uv + vec2f(0.0, texel.y))
            + sampleTex(uv + vec2f(-texel.x, 0.0)) + sampleTex(uv + vec2f(texel.x, 0.0));
      c = c + (c * 4.0 - n) * p0;
    }
    case ${EFFECT_TYPE.unsharpMask}: {
      c = c + (c - blur3x3(uv, texel * 1.5)) * p0;
    }
    case ${EFFECT_TYPE.highPass}: {
      let hp = vec3f(0.5) + (c - blur3x3(uv, texel * (1.0 + p0)));
      c = mix(c, hp, min(p0 * 0.2, 1.0));
    }
    case ${EFFECT_TYPE.edgeEnhance}: {
      let n = sampleTex(uv + vec2f(0.0, -texel.y)) + sampleTex(uv + vec2f(0.0, texel.y))
            + sampleTex(uv + vec2f(-texel.x, 0.0)) + sampleTex(uv + vec2f(texel.x, 0.0));
      c = c + (c * 4.0 - n) * p0 * 0.6;
    }
    case ${EFFECT_TYPE.detailEnhance}: {
      c = c + (c - blur3x3(uv, texel * 2.5)) * p0;
    }
    case ${EFFECT_TYPE.clarity}: {
      c = clamp(c + (c - blur3x3(uv, texel * 3.0)) * p0 * 1.5, vec3f(0.0), vec3f(1.0));
    }
    case ${EFFECT_TYPE.localContrast}: {
      c = clamp(c + (c - blur3x3(uv, texel * 5.0)) * p0 * 2.0, vec3f(0.0), vec3f(1.0));
    }
    case ${EFFECT_TYPE.sobel}: {
      c = mix(c, vec3f(clamp(sobelLuma(uv, texel), 0.0, 1.0)), p0);
    }
    case ${EFFECT_TYPE.laplacian}: {
      let n = lumaOf(sampleTex(uv + vec2f(0.0, -texel.y))) + lumaOf(sampleTex(uv + vec2f(0.0, texel.y)))
            + lumaOf(sampleTex(uv + vec2f(-texel.x, 0.0))) + lumaOf(sampleTex(uv + vec2f(texel.x, 0.0)));
      let e = abs(lumaOf(c) * 4.0 - n);
      c = mix(c, vec3f(clamp(e, 0.0, 1.0)), p0);
    }
    case ${EFFECT_TYPE.outline}: {
      let mag = clamp(sobelLuma(uv, texel) * 1.5, 0.0, 1.0);
      c = mix(c, c * (1.0 - mag), p0);
    }
    case ${EFFECT_TYPE.findEdges}: {
      let mag = clamp(sobelLuma(uv, texel) * 2.0, 0.0, 1.0);
      c = mix(c, vec3f(1.0 - mag), p0);
    }
    case ${EFFECT_TYPE.glowEdges}: {
      let mag = clamp(sobelLuma(uv, texel) * 2.0, 0.0, 1.0);
      c = mix(c, c * mag * 3.0, p0);
    }
    case ${EFFECT_TYPE.emboss}: {
      let e = 0.5 + lumaOf(sampleTex(uv + vec2f(-texel.x, -texel.y)) - sampleTex(uv + vec2f(texel.x, texel.y))) * 2.0;
      c = mix(c, vec3f(clamp(e, 0.0, 1.0)), p0);
    }
    case ${EFFECT_TYPE.edgeDetectColor}: {
      let gx = sampleTex(uv + vec2f(texel.x, 0.0)) - sampleTex(uv + vec2f(-texel.x, 0.0));
      let gy = sampleTex(uv + vec2f(0.0, texel.y)) - sampleTex(uv + vec2f(0.0, -texel.y));
      c = mix(c, clamp(sqrt(gx * gx + gy * gy), vec3f(0.0), vec3f(1.0)), p0);
    }

    // ── C2: morphological & matte (disc-sampled; radius param in px) ──
    case ${EFFECT_TYPE.dilate}: {
      c = discDilate(uv, p0 * texel).rgb;
    }
    case ${EFFECT_TYPE.erode}: {
      c = discErode(uv, p0 * texel).rgb;
    }
    case ${EFFECT_TYPE.opening}: {
      c = morphOpen(uv, p0 * texel).rgb;
    }
    case ${EFFECT_TYPE.closing}: {
      c = morphClose(uv, p0 * texel).rgb;
    }
    case ${EFFECT_TYPE.distanceTransform}: {
      let field = discBlurRGBA(uv, vec2f(p0 * 0.15)).a;
      c = mix(c, vec3f(field), p0);
    }
    case ${EFFECT_TYPE.matteExpansion}: {
      if (p0 > 0.0) { alpha = discDilate(uv, p0 * texel).a; }
      else if (p0 < 0.0) { alpha = discErode(uv, -p0 * texel).a; }
    }
    case ${EFFECT_TYPE.matteShrink}: {
      alpha = discErode(uv, p0 * texel).a;
    }
    case ${EFFECT_TYPE.featherAlpha}: {
      alpha = discBlurRGBA(uv, p0 * texel).a;
    }
    case ${EFFECT_TYPE.alphaBlur}: {
      alpha = discBlurRGBA(uv, p0 * texel).a;
    }
    case ${EFFECT_TYPE.channelBlur}: {
      let bl = discBlurRGBA(uv, p0 * texel);
      c = bl.rgb;
      alpha = bl.a;
    }

    // ── W (lighting): single-pass radial light shafts / flare ──
    case ${EFFECT_TYPE.lightRays}: {
      let toCenter = vec2f(0.5) - uv;
      var acc = vec3f(0.0);
      var wsum = 0.0;
      var wgt = 1.0;
      for (var i = 0; i < 16; i = i + 1) {
        let s = sampleTex(uv + toCenter * (f32(i) / 16.0));
        acc = acc + max(s - vec3f(0.6), vec3f(0.0)) * wgt;
        wsum = wsum + wgt;
        wgt = wgt * 0.92;
      }
      c = c + (acc / max(wsum, 1.0)) * p0 * 2.5;
    }
    case ${EFFECT_TYPE.sunRays}: {
      let toSun = vec2f(0.5, 0.0) - uv;
      var acc = vec3f(0.0);
      var wsum = 0.0;
      var wgt = 1.0;
      for (var i = 0; i < 16; i = i + 1) {
        let s = sampleTex(uv + toSun * (f32(i) / 16.0));
        acc = acc + max(s - vec3f(0.55), vec3f(0.0)) * wgt;
        wsum = wsum + wgt;
        wgt = wgt * 0.9;
      }
      c = c + (acc / max(wsum, 1.0)) * p0 * 2.5;
    }
    case ${EFFECT_TYPE.lightWrap}: {
      let bright = max(blur3x3(uv, texel * 4.0) - vec3f(0.5), vec3f(0.0));
      c = c + bright * p0;
    }
    case ${EFFECT_TYPE.lensFlare}: {
      let axis = vec2f(0.5) - uv;
      var flare = vec3f(0.0);
      for (var i = 1; i <= 4; i = i + 1) {
        let s = sampleTex(uv + axis * (f32(i) * 0.35));
        flare = flare + max(s - vec3f(0.7), vec3f(0.0)) / f32(i);
      }
      let halo = smoothstep(0.32, 0.28, abs(length(uv - vec2f(0.5)) - 0.3));
      c = c + (flare + vec3f(halo) * 0.3) * p0;
    }
    case ${EFFECT_TYPE.specularHighlight}: {
      c = c + vec3f(smoothstep(0.7, 1.0, lumaOf(c))) * p0 * 0.8;
    }

    // ── C3: artistic / painterly ──
    case ${EFFECT_TYPE.oilPainting}: {
      c = mix(c, kuwahara(uv, texel * 2.0), p0);
    }
    case ${EFFECT_TYPE.watercolor}: {
      let b = discBlurRGBA(uv, texel * 4.0).rgb;
      let edge = clamp(sobelLuma(uv, texel) * 2.0, 0.0, 1.0);
      let wc = mix(round(b * 5.0) / 5.0, b, 0.5) * (1.0 - edge * 0.3);
      c = mix(c, wc, p0);
    }
    case ${EFFECT_TYPE.pencilSketch}: {
      let g = lumaOf(c);
      let bl = lumaOf(blur3x3(uv, texel * 3.0));
      c = mix(c, vec3f(clamp(g / max(bl, 0.001), 0.0, 1.0)), p0);
    }
    case ${EFFECT_TYPE.ink}: {
      let edge = clamp(sobelLuma(uv, texel) * 3.0, 0.0, 1.0);
      c = mix(c, vec3f(step(0.5, lumaOf(c)) * (1.0 - edge)), p0);
    }
    case ${EFFECT_TYPE.comic}: {
      let edge = step(0.3, clamp(sobelLuma(uv, texel) * 2.0, 0.0, 1.0));
      c = mix(c, (round(c * 4.0) / 4.0) * (1.0 - edge), p0);
    }
    case ${EFFECT_TYPE.cartoon}: {
      let toon = round(discBlurRGBA(uv, texel * 2.0).rgb * 4.0) / 4.0;
      let edge = step(0.25, clamp(sobelLuma(uv, texel) * 2.0, 0.0, 1.0));
      c = mix(c, toon * (1.0 - edge), p0);
    }
    case ${EFFECT_TYPE.posterPaint}: {
      let post = round(c * 3.0) / 3.0;
      let sat = mix(vec3f(lumaOf(post)), post, 1.4);
      c = mix(c, clamp(sat, vec3f(0.0), vec3f(1.0)), p0);
    }
    case ${EFFECT_TYPE.chalk}: {
      let edge = clamp(sobelLuma(uv, texel) * 3.0, 0.0, 1.0);
      c = mix(c, vec3f(clamp(edge + hash21(uv * 800.0) * 0.15 * edge, 0.0, 1.0)), p0);
    }
    case ${EFFECT_TYPE.halftone}: {
      let cell = fract(uv * 80.0) - vec2f(0.5);
      let dot = step(length(cell), (1.0 - lumaOf(c)) * 0.7);
      c = mix(c, vec3f(1.0 - dot), p0);
    }
    case ${EFFECT_TYPE.crossHatch}: {
      let g = lumaOf(c);
      var h = 1.0;
      if (g < 0.8) { h = min(h, step(0.5, fract((uv.x + uv.y) * 60.0))); }
      if (g < 0.6) { h = min(h, step(0.5, fract((uv.x - uv.y) * 60.0))); }
      if (g < 0.4) { h = min(h, step(0.5, fract(uv.x * 60.0))); }
      if (g < 0.2) { h = min(h, step(0.5, fract(uv.y * 60.0))); }
      c = mix(c, vec3f(h), p0);
    }
    case ${EFFECT_TYPE.woodcut}: {
      let wave = 0.5 + 0.4 * sin(uv.x * 12.0);
      c = mix(c, vec3f(step(fract(uv.y * 40.0 * wave), lumaOf(c))), p0);
    }
    case ${EFFECT_TYPE.stainedGlass}: {
      let sp = uv * 14.0;
      let center = voronoiCenter(sp);
      let glass = sampleTex(clamp(center / 14.0, vec2f(0.0), vec2f(1.0)));
      let lead = smoothstep(0.35, 0.5, distance(sp, center));
      c = mix(c, glass * (1.0 - lead * 0.7), p0);
    }
    case ${EFFECT_TYPE.paintDaubs}: {
      let ang = fbm(uv * 10.0) * 6.2831853;
      let daub = discBlurRGBA(uv + vec2f(cos(ang), sin(ang)) * texel * 4.0, texel * 2.0).rgb;
      c = mix(c, round(daub * 6.0) / 6.0, p0);
    }
    // Pixel sort (bounded approximation): carry the brightest above-gate pixel forward along the row,
    // making the characteristic bright horizontal streaks. Fixed 16-tap window (not a full row sort).
    // Mirrors core/effects/glitchGpu.ts pixelSortLuma. p0 = amount.
    case ${EFFECT_TYPE.pixelSorting}: {
      let amt = clamp(p0, 0.0, 1.0);
      let gate = 0.35;
      var best = c;
      var bestL = dot(c, vec3f(0.2126, 0.7152, 0.0722));
      for (var i = 1; i <= 16; i = i + 1) {
        let s = sampleTex(uv - vec2f(f32(i) * texel.x, 0.0));
        let sl = dot(s, vec3f(0.2126, 0.7152, 0.0722));
        if (sl > gate && sl > bestL) { best = s; bestL = sl; }
      }
      c = mix(c, best, amt);
    }
    // Datamosh: per-block pseudo-random displacement seeded by discrete time (frame-pure via floor(time)),
    // gated so only a fraction of blocks "corrupt" (block-drop look). Mirrors glitchGpu.ts moshOffset. p0 = amount.
    case ${EFFECT_TYPE.datamosh}: {
      let amt = clamp(p0, 0.0, 1.0);
      let cell = floor(uv * vec2f(24.0, 14.0));
      let seed = floor(time * 0.25);
      let h1 = hash21(cell + seed);
      let h2 = hash21(cell + seed + 19.0);
      let hg = hash21(cell + seed + 3.0);
      let ang = h1 * 6.28318;
      let mag = amt * 0.15 * h2;
      let off = vec2f(cos(ang), sin(ang)) * mag;
      let gate = step(1.0 - amt, hg);
      c = mix(c, sampleTex(uv + off), gate);
    }
    // B61 liquid drip / melt: upstream walk along the drip flow field (core/effects/liquidDrip.ts).
    case ${EFFECT_TYPE.liquidDrip}: {
      let dr = liquidDripFx(vec4f(c, alpha), uv, texel, a, b);
      c = dr.rgb;
      alpha = dr.a;
    }
    // B91 impact finishing (core/effects/impactEffects.ts holds the CPU twins + this WGSL).
    case ${EFFECT_TYPE.shockwave}: {
      let sw = impactShockwave(vec4f(c, alpha), uv, texel, a, b);
      c = sw.rgb;
      alpha = sw.a;
    }
    case ${EFFECT_TYPE.halation}: {
      let ha = impactHalation(vec4f(c, alpha), uv, texel, a, b);
      c = ha.rgb;
      alpha = ha.a;
    }
    case ${EFFECT_TYPE.upscale}: {
      let up = impactUpscale(uv, a);
      c = up.rgb;
      alpha = up.a;
    }

    default: {}
  }
  return vec4f(c, alpha);
}

${MASK_WGSL}

// Reorient the base-texture sampling UV for a rotated source (phone/portrait video). deg is the
// container rotation; for a 90-multiple this is an exact remap of the unit square, so the decoded CODED
// (landscape) frame maps onto the rotation-corrected (portrait) quad. Identity at 0, so images/text and
// landscape video are byte-identical. These are the exact inverse of the old CPU canvas rotation.
fn rotateSrcUV(uv: vec2f, deg: f32) -> vec2f {
  let r = ((i32(round(deg)) % 360) + 360) % 360;
  if (r == 90) { return vec2f(uv.y, 1.0 - uv.x); }
  else if (r == 180) { return vec2f(1.0 - uv.x, 1.0 - uv.y); }
  else if (r == 270) { return vec2f(1.0 - uv.y, uv.x); }
  return uv;
}

// Refine Edge (B10e): the layer's source colour at a COMPOSITION point - the exact inverse of the
// vertex shader's 2D placement (worldPos = R(rotation)(local - anchor) + anchor + quadPos, local =
// (uv - 0.5) * quadSize), then the same source-rotation remap as the base sample. Unwarped and
// uncorrected on purpose: the edge is classified on the footage itself.
fn refine_sample(p: vec2f) -> vec3f {
  let rel = p - u.anchorPoint - u.quadPos;
  let c = cos(-u.rotation);
  let s = sin(-u.rotation);
  let local = vec2f(rel.x * c - rel.y * s, rel.x * s + rel.y * c) + u.anchorPoint;
  let qs = select(u.quadSize, vec2f(1e-4), abs(u.quadSize) < vec2f(1e-4));
  let uv = rotateSrcUV(local / qs + vec2f(0.5), u.srcRotation);
  return textureSampleLevel(texData, texSampler, uv, 0.0).rgb;
}

${REFINE_WGSL}

@fragment
fn fs(in: VertexOutput) -> @location(0) vec4f {
${adjust ? ADJUST_FS_PROLOGUE : ''}  let aspect = max(u.quadSize.x, 1.0) / max(u.quadSize.y, 1.0);
  let ec = i32(u.effectCount + 0.5);

  // Pre-sample warp stack (class B): compose the sampling UV in effect order
  // before the texture read. Warp-type slots match here; color-type slots don't.
  // Start from the source-rotated UV so a rotated video samples upright (srcRotation=0 → in.uv).
  var uv = rotateSrcUV(in.uv, u.srcRotation);${adjust ? ADJUST_FS_UV : ''}
  for (var wi = 0; wi < ec; wi = wi + 1) {
    uv = applyWarpEffect(uv, u.effects[wi].a, u.effects[wi].b, aspect, u.effectTime);
  }

  // Layer textures have no mipmaps, so LOD 0 == textureSample, and an explicit
  // level keeps the read valid across the UV discontinuities that tiling/fold
  // warps introduce.
  var color = textureSampleLevel(texData, texSampler, uv, 0.0);

  // Spatial stage (class C, texture-aware): chromatic/retro (B3), convolution (C1),
  // morphological/matte (C2). Reads texels around the warped uv, so it runs before
  // the border test. Warp/color-type slots hit its default and pass through.
  let texel = 1.0 / max(u.quadSize, vec2f(1.0));
  for (var si = 0; si < ec; si = si + 1) {
    color = applySpatialEffect(color, u.effects[si].a, u.effects[si].b, uv, texel, u.effectTime);
  }

  // The clamp-to-edge sampler + this bounds test give geometric warps a transparent
  // border (tiling/fold warps keep uv in range, so inBounds stays 1).
  let inBounds = step(0.0, uv.x) * step(uv.x, 1.0) * step(0.0, uv.y) * step(uv.y, 1.0);
  color = color * inBounds;${adjust ? ADJUST_FS_UNPREMULTIPLY : SRC_FS_UNPREMULTIPLY}

  // Exposure
  let exposureMul = pow(2.0, u.exposure);
  color = vec4f(color.rgb * exposureMul, color.a);

  // Brightness
  color = vec4f(color.rgb + vec3f(u.brightness), color.a);

  // Contrast
  let contrastFactor = 1.0 + u.contrast;
  color = vec4f((color.rgb - vec3f(0.5)) * contrastFactor + vec3f(0.5), color.a);

  // Saturation
  let lum = dot(color.rgb, vec3f(0.2126, 0.7152, 0.0722));
  let satFactor = 1.0 + u.saturation;
  color = vec4f(mix(vec3f(lum), color.rgb, satFactor), color.a);

  // Gamma
  let invGamma = 1.0 / max(u.gamma, 0.01);
  color = vec4f(pow(max(color.rgb, vec3f(0.0)), vec3f(invGamma)), color.a);

  // Lift/Gamma/Gain color correction
  color = vec4f(applyLiftGammaGain(color.rgb), color.a);

  // Effect stack (class A per-pixel color). Bounded by effectCount (0 for a video without effects).
  // Uses in.uv (the true fragment UV) so procedural fills/patterns stay put while
  // the warp stack above only affected the sampling coordinate.
  for (var ei = 0; ei < ec; ei = ei + 1) {
    color = applyColorEffect(color, u.effects[ei].a, u.effects[ei].b, in.uv, u.effectTime);
  }

  // Masks. With Refine Edge on (B10e) the stack also yields the matte's signed distance + normal and
  // the edge band is re-classified from the footage (alpha) and decontaminated (colour delta); off, the
  // plain alpha path runs exactly as before.
  let mc = i32(u.maskCount + 0.5);
  var mA: f32;
  var refineDelta = vec3f(0.0);
  if (u.refineRadius > 0.0 && mc > 0) {
    let field = computeMaskStack(in.worldPos, mc, u.masks, u.refineRadius);
    let refined = refineEdgeAt(in.worldPos, field, u.refineRadius, u.refineContrast, u.refineDecontam);
    mA = refined.x;
    refineDelta = refined.yzw;
  } else {
    mA = computeMaskStackAlpha(in.worldPos, mc, u.masks);
  }
${adjust ? ADJUST_FS_EPILOGUE : ''}  color = vec4f(clamp(color.rgb + refineDelta, vec3f(0.0), vec3f(1.0)), color.a * u.opacity * mA);
  return color;
}
`;
}
const IMAGE_SHADER = imageShaderSource(false);
const ADJUST_SHADER = imageShaderSource(true);

// Image + video layers share this uniform buffer. Its stride is independent of
// the shared UNIFORM_ALIGN (512), enlarged to fit the effect-slot array appended
// AFTER the masks (so the mask base index at float 28 never moves). Layout (bytes):
// header 112 + masks 384 + effectCount(+pad) 16 + effects 512 = 1024 (256 f32).
// 2.5D (M2): +80 bytes (is3D f256, mvp f260..275). ALIGN/SIZE grown to 1280 (5×256).
// srcRotation f276, Refine Edge (B10e) f277..279 - the struct ends at 1120 bytes, inside the 1280.
const IMAGE_UNIFORM_SIZE = 1280;
const IMAGE_UNIFORM_ALIGN = 1280;
const IMAGE_UNIFORM_FLOATS = 320;
const IMAGE_MVP_FLAG = 256; // float index of is3D
const IMAGE_MVP_BASE = 260; // float index of mvp[0]
const IMAGE_SRCROT_FLOAT = 276; // float index of srcRotation (deg); 0 for images/text, 90/180/270 for rotated video
// Refine Edge (B10e): radius / contrast / decontaminate at 277..279 (radius 0 = off; buffers start zeroed).
const IMAGE_REFINE_FLOAT = 277;
// B57: srcPremultiplied at 280 (precomp textures hold premultiplied colour; the struct ends at 1136 bytes).
const IMAGE_SRCPREMUL_FLOAT = 280;

/** B95: every scene3d layer id drawn by a frame, nested precomp frames included (their scenes render into the
 *  same per-layer pool during this top-level frame). */
function collectScene3DIds(frame: RenderFrame, out: Set<string> = new Set(), depth = 0): Set<string> {
  for (const l of frame.layers) {
    if (l.layerType === 'scene3d') out.add(l.id);
    else if (l.layerType === 'precomp' && l.precomp?.renderFrame && depth < MAX_PRECOMP_DEPTH) collectScene3DIds(l.precomp.renderFrame, out, depth + 1);
  }
  return out;
}

function writeRefineEdge(data: Float32Array, layer: ResolvedLayer): void {
  if (!layer.refineEdge) return;
  const [radius, contrast, decontaminate] = packRefineEdge(layer.refineEdge);
  data[IMAGE_REFINE_FLOAT] = radius;
  data[IMAGE_REFINE_FLOAT + 1] = contrast;
  data[IMAGE_REFINE_FLOAT + 2] = decontaminate;
}

// 2.5D (M2): pack a 3D layer's MVP into its pipeline uniform view. NO-OP for 2D layers or when
// there is no active camera - the is3D flag stays 0 (buffers are zero-initialized) and the 2D
// vertex path runs unchanged, so 2D output is byte-identical regardless of the appended fields.
// pivot/position are the SAME anchor/position the packer already wrote to the quad uniform, so
// a flat card at z=0 under the default camera matches the 2D placement (parity, verify:camera3d).
function writeCard3D(data: Float32Array, flagIdx: number, mvpIdx: number, layer: ResolvedLayer, camera: ResolvedCamera | undefined): void {
  if (!layer.is3D || !camera) return;
  const t = layer.transform;
  // B81: under a true-3D (orbitChildren) parent the resolver hands the full card matrix (parent yaw / pitch
  // orbit the card); every other 3D layer keeps the cardMVP of its 2.5D transform (byte-identical).
  const m = layer.cardMatrix
    ? multiplyMat4(camera.viewProjection, layer.cardMatrix)
    : cardMVP(camera, [t.positionX, t.positionY, t.positionZ], [t.anchorX, t.anchorY], [t.rotationX, t.rotationY, t.rotation]);
  data[flagIdx] = 1;
  for (let k = 0; k < 16; k++) data[mvpIdx + k] = m[k];
}

// Corner pin (B53): warp the layer's quad onto its four resolved pins (comp px) through the SAME mvp
// vertex path as the 3D cards (flag = 1), so the GPU's perspective-correct interpolation does the
// projective texture warp. Called after writeCard3D: a pin overrides the 3D card MVP. No-op without a
// pin, and for an invalid (non-convex / degenerate) pin set, which leaves the layer drawn unpinned.
// The source box is in the vertex shader's `local` space (already scaled; quads are centred on 0).
function writeCornerPin(data: Float32Array, flagIdx: number, mvpIdx: number, layer: ResolvedLayer, src: { cx: number; cy: number; w: number; h: number }, compW: number, compH: number): void {
  if (!layer.cornerPin) return;
  const m = cornerPinMatrix(cornerPinSourceQuad(src.cx, src.cy, src.w, src.h), layer.cornerPin, compW, compH);
  if (!m) return;
  data[flagIdx] = 1;
  for (let k = 0; k < 16; k++) data[mvpIdx + k] = m[k];
}
// Effect slots: 16 × (2 vec4f = type + 7 params). effectCount at float 124,
// effects array base at float 128.
const IMAGE_MAX_EFFECTS = 16;
const IMAGE_EFFECTCOUNT_FLOAT = 124;
const IMAGE_EFFECTTIME_FLOAT = 125;
const IMAGE_ADJUSTMODE_FLOAT = 126; // B11b-gpu: ADJUST_MODE on the adjustment-variant pipeline (0 elsewhere)
const IMAGE_ADJUSTGLASS_FLOAT = 127; // B38: 1 on a glass shape's mix-only pass
const IMAGE_EFFECTS_BASE_FLOAT = 128;

const PATH_SHADER = /* wgsl */ `
struct MaskSlot {
  params: vec4f,
  center: vec2f,
  size: vec2f,
  rot: f32,
  points: f32,
  inner: f32,
  _pad: f32,
}

struct PathUniforms {
  resolution: vec2f,
  position: vec2f,
  anchor: vec2f,
  scale: vec2f,
  rotation: f32,
  opacity: f32,
  maskCount: f32,
  _pad1: f32,
  masks: array<MaskSlot, 8>,
  // 2.5D (B53): 0 for a 2D layer (untouched path); 1 -> project the scaled local vertex through mvp.
  is3D: f32,
  _mvpPad0: f32,
  _mvpPad1: f32,
  _mvpPad2: f32,
  mvp: mat4x4<f32>,
  // B63: gradient material fill on a path / morph / polygon shape. Fill vertices carry the marker colour
  // r = -1 (pathTessellation fillGradient) and are shaded here from the fill descriptor; everything else
  // keeps its per-vertex colour. pathBox = (minX, minY, w, h) of the fill in layer px; pathBoxPx = the
  // box in comp px (scaled), the size the SDF shapes give gradientT.
  pathBox: vec4f,
  pathBoxPx: vec4f,
  fHeader: array<vec4f, 1>,
  fSolid: array<vec4f, 1>,
  fMeta: array<vec4f, 8>,
  fMeta2: array<vec4f, 8>,
  fColors: array<vec4f, 64>,
  fPos: array<vec4f, 16>,
}

@group(0) @binding(0) var<uniform> u: PathUniforms;

${FILL_WGSL}

struct VertexInput {
  @location(0) pos: vec2f,
  @location(1) color: vec4f,
}

struct VertexOutput {
  @builtin(position) position: vec4f,
  @location(0) color: vec4f,
  @location(1) world: vec2f,
  @location(2) local: vec2f,
}

@vertex
fn vs(in: VertexInput) -> VertexOutput {
  let scaled = in.pos * u.scale;
  let rel = scaled - u.anchor;
  let cosR = cos(u.rotation);
  let sinR = sin(u.rotation);
  let rotated = vec2f(
    rel.x * cosR - rel.y * sinR,
    rel.x * sinR + rel.y * cosR,
  );
  let world = rotated + u.anchor + u.position;
  let ndc = vec2f(
    (world.x / u.resolution.x) * 2.0 - 1.0,
    1.0 - (world.y / u.resolution.y) * 2.0,
  );
  var out: VertexOutput;
  out.position = vec4f(ndc, 0.0, 1.0);
  // 2.5D (B53): polygon / pen-path / morphing shapes were the one card pipeline without the M2 MVP
  // path (a 3D path shape rendered flat). Same contract as the quad pipelines: mvp = cardMVP.
  if (u.is3D > 0.5) { out.position = u.mvp * vec4f(scaled, 0.0, 1.0); }
  out.color = in.color;
  out.world = world;
  out.local = in.pos;
  return out;
}

${MASK_WGSL}

@fragment
fn fs(in: VertexOutput) -> @location(0) vec4f {
  let mA = computeMaskStackAlpha(in.world, i32(u.maskCount + 0.5), u.masks);
  var c = in.color;
  if (c.r < -0.5) {
    // B63: gradient fill, evaluated per pixel across the fill's box (same mapping as the SDF shapes).
    let uv = (in.local - u.pathBox.xy) / max(u.pathBox.zw, vec2f(1e-4));
    c = sampleFill(0, uv, max(u.pathBoxPx.xy, vec2f(1e-4)));
  }
  return vec4f(c.rgb, c.a * u.opacity * mA);
}
`;

// 432 bytes (header 48 + masks 384) + 2.5D (B53) is3D f108 (+pad) and mvp f112..127 = 512, + B63 gradient
// fill: pathBox f128, pathBoxPx f132, fHeader f136, fSolid f140, fMeta f144, fMeta2 f176, fColors f208,
// fPos f464..527 = 2112 bytes, aligned up to a 256 multiple for the dynamic offset.
const PATH_UNIFORM_SIZE = 2112;
const PATH_UNIFORM_ALIGN = 2304;
const PATH_UNIFORM_FLOATS = 528;
const PATH_FILL_LAYOUT = { header: 136, solid: 140, meta: 144, meta2: 176, colors: 208, pos: 464 };
const PATH_MVP_FLAG = 108; // float index of is3D
const PATH_MVP_BASE = 112; // float index of mvp[0]
const PATH_VERTEX_STRIDE = 24; // 6 floats
const PATH_INITIAL_VERTS = 4096;
// Path vertex layout (pos vec2 + rgba vec4), shared by the normal path pipeline and its B90 blend variants.
const PATH_VERTEX_BUFFERS: GPUVertexBufferLayout[] = [{
  arrayStride: PATH_VERTEX_STRIDE,
  attributes: [
    { shaderLocation: 0, offset: 0, format: 'float32x2' },
    { shaderLocation: 1, offset: 8, format: 'float32x4' },
  ],
}];

// Analytic directional motion blur. Each blur-enabled layer is first rendered
// in isolation into a layer texture, then this pass reconstructs a per-pixel
// velocity vector (linear + rotational + scale) from the layer's frame-to-frame
// motion and averages samples taken ALONG that velocity. Sampling is purely
// directional - never radial or gaussian - so a streak forms in the direction
// of travel. Static pixels (zero velocity) return the source untouched.
const BLUR_UNIFORM_SIZE = 48;
const BLUR_SHADER = /* wgsl */ `
struct BlurU {
  resolution: vec2f,   // composition space (width, height)
  pivot: vec2f,        // rotation/scale centre in composition space
  velocity: vec2f,     // linear pivot velocity, composition px / frame
  scaleRate: vec2f,    // fractional scale change per frame, per axis
  omega: f32,          // angular velocity, radians / frame
  shutter: f32,        // shutter angle normalized to 0..1 (angle / 360)
  sampleCount: f32,
  phase: f32,          // shutter-phase offset as a fraction of the streak (0 = centred)
}

@group(0) @binding(0) var<uniform> u: BlurU;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var tex: texture_2d<f32>;

struct VO {
  @builtin(position) position: vec4f,
  @location(0) uv: vec2f,
}

@vertex
fn vs(@builtin(vertex_index) vi: u32) -> VO {
  var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  var out: VO;
  out.position = vec4f(p[vi], 0.0, 1.0);
  out.uv = p[vi] * 0.5 + 0.5;
  return out;
}

@fragment
fn fs(in: VO) -> @location(0) vec4f {
  let dims = vec2f(textureDimensions(tex));
  let texUV = in.position.xy / dims;
  let base = textureSampleLevel(tex, samp, texUV, 0.0);

  // Composition-space position of this pixel. The scene was rasterized with a
  // y-down mapping, so framebuffer uv maps directly to composition coordinates.
  let compPos = texUV * u.resolution;
  let r = compPos - u.pivot;
  let vel = u.velocity
    + vec2f(-u.omega * r.y, u.omega * r.x)
    + vec2f(u.scaleRate.x * r.x, u.scaleRate.y * r.y);
  let streak = vel * u.shutter; // composition px
  if (length(streak) < 0.5) {
    return base;
  }

  // Streak expressed in texture-uv space.
  let duv = streak / u.resolution;
  let n = max(i32(u.sampleCount), 2);
  var acc = vec4f(0.0);
  for (var k = 0; k < n; k = k + 1) {
    let t = (f32(k) / f32(n - 1)) - 0.5 + u.phase;
    acc = acc + textureSampleLevel(tex, samp, texUV + duv * t, 0.0);
  }
  return acc / f32(n);
}
`;

// A 2.5D projected shadow rendered as two separable Gaussian passes off the
// layer's isolated texture. The shadow samples only the layer's ALPHA: each
// output pixel is inverse-projected back to the object position whose alpha
// casts to it (offset by the light direction, sheared so the cast leans and
// stretches with vertical distance from the anchor, uniformly scaled). The H
// pass projects + blurs horizontally into an intermediate texture; the V pass
// blurs vertically and composites the tinted, premultiplied result under the
// object. blurRadius is a uniform so it animates without recompiling.
const SHADOW_UNIFORM_SIZE = 64;
// Three modes: image (bloom/threshold), outer (alpha-based glow around), inner
// (alpha-inverted glow inside). A single shader handles extract + H blur + V
// blur+composite via entry points. Uniform layout: resolution(2f) + pad(2f) +
// color(4f) + params(4f: intensity, radius, threshold, mode).
const GLOW_UNIFORM_SIZE = 48;
const GLOW_SHADER = /* wgsl */ `
struct GlowU {
  resolution: vec2f,
  _pad: vec2f,
  color: vec4f,
  params: vec4f, // x=intensity, y=radius, z=threshold, w=mode(0=image,1=outer,2=inner)
}

@group(0) @binding(0) var<uniform> u: GlowU;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var tex: texture_2d<f32>;

struct VO { @builtin(position) position: vec4f }

@vertex
fn vs(@builtin(vertex_index) vi: u32) -> VO {
  var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  var out: VO;
  out.position = vec4f(p[vi], 0.0, 1.0);
  return out;
}

const TAPS: i32 = 20;

fn gw(x: f32, sigma: f32) -> f32 {
  return exp(-0.5 * (x * x) / (sigma * sigma));
}

// Extract pass: extracts the glow source depending on mode.
// mode 0 (image/bloom): pixels above luminance threshold
// mode 1 (outer): alpha channel directly
// mode 2 (inner): inverted alpha (1-a)
@fragment
fn fs_extract(in: VO) -> @location(0) vec4f {
  let uv = in.position.xy / vec2f(textureDimensions(tex));
  let col = textureSampleLevel(tex, samp, uv, 0.0);
  let mode = i32(u.params.w + 0.5);
  let threshold = u.params.z;

  if (mode == 0) {
    let lum = dot(col.rgb, vec3f(0.2126, 0.7152, 0.0722));
    let factor = smoothstep(threshold, threshold + 0.1, lum);
    return vec4f(col.rgb * factor, col.a * factor);
  } else if (mode == 1) {
    return vec4f(u.color.rgb * col.a, col.a);
  } else {
    let inv = 1.0 - col.a;
    return vec4f(u.color.rgb * inv, inv);
  }
}

// Horizontal blur pass
@fragment
fn fs_h(in: VO) -> @location(0) vec4f {
  let dims = vec2f(textureDimensions(tex));
  let uv = in.position.xy / dims;
  let radius = u.params.y;
  if (radius < 0.5) {
    return textureSampleLevel(tex, samp, uv, 0.0);
  }
  let sigma = max(radius * 0.5, 0.5);
  let step = radius / f32(TAPS);
  let duvX = step / u.resolution.x;
  var acc = vec4f(0.0);
  var wsum = 0.0;
  for (var i = -TAPS; i <= TAPS; i = i + 1) {
    let off = f32(i);
    let w = gw(off * step, sigma);
    acc = acc + textureSampleLevel(tex, samp, uv + vec2f(off * duvX, 0.0), 0.0) * w;
    wsum = wsum + w;
  }
  return acc / wsum;
}

// Vertical blur pass
@fragment
fn fs_v(in: VO) -> @location(0) vec4f {
  let dims = vec2f(textureDimensions(tex));
  let uv = in.position.xy / dims;
  let radius = u.params.y;
  if (radius < 0.5) {
    return textureSampleLevel(tex, samp, uv, 0.0);
  }
  let sigma = max(radius * 0.5, 0.5);
  let step = radius / f32(TAPS);
  let duvY = step / u.resolution.y;
  var acc = vec4f(0.0);
  var wsum = 0.0;
  for (var i = -TAPS; i <= TAPS; i = i + 1) {
    let off = f32(i);
    let w = gw(off * step, sigma);
    acc = acc + textureSampleLevel(tex, samp, uv + vec2f(0.0, off * duvY), 0.0) * w;
    wsum = wsum + w;
  }
  let blurred = acc / wsum;
  let intensity = u.params.x;
  let mode = i32(u.params.w + 0.5);
  // For image glow (bloom): additive blend (alpha=0 signals additive via premultiplied-over)
  if (mode == 0) {
    let rgb = blurred.rgb * intensity * u.color.rgb;
    return vec4f(rgb, 0.0);
  }
  // Outer/inner glow: premultiplied normal composite
  let a = blurred.a * intensity * u.color.a;
  let rgb = u.color.rgb * a;
  return vec4f(rgb, a);
}

// Composite pass for inner glow: masks the glow by the original layer alpha.
// Reads the blurred glow texture at binding(2) and the layer texture at binding(3).
@fragment
fn fs_inner_composite(in: VO) -> @location(0) vec4f {
  let dims = vec2f(textureDimensions(tex));
  let uv = in.position.xy / dims;
  let glowSample = textureSampleLevel(tex, samp, uv, 0.0);
  // For inner glow we need the original layer alpha to mask.
  // This entry point is only used when mode==2 (inner). The glow was already
  // computed from inverted alpha, so we multiply by original alpha to confine
  // it inside the object silhouette.
  // NOTE: in the inner composite pipeline, binding(2) is the glow blur result.
  // The layer alpha is baked into the V pass output already for mode==2, so we
  // just pass through the premultiplied result.
  let intensity = u.params.x;
  let a = glowSample.a * intensity * u.color.a;
  let rgb = u.color.rgb * a;
  return vec4f(rgb, a);
}
`;

const SHADOW_SHADER = /* wgsl */ `
struct ShadowU {
  resolution: vec2f,   // composition space (width, height)
  anchor: vec2f,       // projection pivot in composition space
  offset: vec2f,       // light offset in composition px
  params: vec4f,       // x = scale, y = skew, z = blurRadius (comp px), w = unused
  color: vec4f,        // shadow tint, straight alpha 0..1
}

@group(0) @binding(0) var<uniform> u: ShadowU;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var tex: texture_2d<f32>;

struct VO { @builtin(position) position: vec4f }

@vertex
fn vs(@builtin(vertex_index) vi: u32) -> VO {
  var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  var out: VO;
  out.position = vec4f(p[vi], 0.0, 1.0);
  return out;
}

const TAPS: i32 = 16;

fn gw(x: f32, sigma: f32) -> f32 {
  return exp(-0.5 * (x * x) / (sigma * sigma));
}

// Inverse of the forward projection: given an output composition position,
// return the object composition position whose alpha is cast to it.
fn unproject(op: vec2f) -> vec2f {
  let scale = max(u.params.x, 0.0001);
  let skew = u.params.y;
  let relY = (op.y - u.anchor.y - u.offset.y) / scale;
  let sy = u.anchor.y + relY;
  let sx = u.anchor.x + (op.x - u.anchor.x - u.offset.x) / scale - skew * relY;
  return vec2f(sx, sy);
}

fn sampleAlpha(compPos: vec2f) -> f32 {
  let uv = compPos / u.resolution;
  if (uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0) { return 0.0; }
  return textureSampleLevel(tex, samp, uv, 0.0).a;
}

@fragment
fn fs_h(in: VO) -> @location(0) vec4f {
  let dims = vec2f(textureDimensions(tex));
  let op = (in.position.xy / dims) * u.resolution;
  let radius = u.params.z;
  if (radius < 0.5) {
    return vec4f(u.color.rgb, sampleAlpha(unproject(op)));
  }
  let sigma = max(radius * 0.5, 0.5);
  let step = radius / f32(TAPS);
  var acc = 0.0;
  var wsum = 0.0;
  for (var i = -TAPS; i <= TAPS; i = i + 1) {
    let dx = f32(i) * step;
    let w = gw(dx, sigma);
    acc = acc + sampleAlpha(unproject(op + vec2f(dx, 0.0))) * w;
    wsum = wsum + w;
  }
  return vec4f(u.color.rgb, acc / wsum);
}

@fragment
fn fs_v(in: VO) -> @location(0) vec4f {
  let dims = vec2f(textureDimensions(tex));
  let uv = in.position.xy / dims;
  let radius = u.params.z;
  var a = 0.0;
  if (radius < 0.5) {
    a = textureSampleLevel(tex, samp, uv, 0.0).a;
  } else {
    let sigma = max(radius * 0.5, 0.5);
    let step = radius / f32(TAPS);
    let duvY = step / u.resolution.y;
    var acc = 0.0;
    var wsum = 0.0;
    for (var i = -TAPS; i <= TAPS; i = i + 1) {
      let off = f32(i);
      let w = gw(off * step, sigma);
      acc = acc + textureSampleLevel(tex, samp, uv + vec2f(0.0, off * duvY), 0.0).a * w;
      wsum = wsum + w;
    }
    a = acc / wsum;
  }
  let alpha = a * u.color.a;
  return vec4f(u.color.rgb * alpha, alpha);
}
`;

// ─── LAYER BLUR EFFECT ─────────────────────────────────────────────────────
// Supports 4 modes: gaussian (separable), directional, radial, and kawase.
// All modes use the same uniform layout for simplicity; each mode interprets
// the parameters differently. Two full-screen passes (H+V for gaussian/kawase,
// or multi-tap for directional/radial) operate on the isolated layer texture.
const BLUR_EFFECT_SHADER = /* wgsl */ `
struct BlurFxU {
  resolution: vec2f,   // composition size
  params: vec4f,       // x = radius, y = angle (radians), z = strength, w = mode (0=gauss,1=dir,2=radial,3=kawase)
  center: vec2f,       // center for radial/zoom blur (UV 0..1)
  extra: vec2f,        // x = pass index (kawase), y = passes count
}

@group(0) @binding(0) var<uniform> u: BlurFxU;
@group(0) @binding(1) var samp: sampler;
@group(0) @binding(2) var tex: texture_2d<f32>;

struct VO { @builtin(position) position: vec4f }

@vertex
fn vs(@builtin(vertex_index) vi: u32) -> VO {
  var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  var out: VO;
  out.position = vec4f(p[vi], 0.0, 1.0);
  return out;
}

fn gw(x: f32, sigma: f32) -> f32 {
  return exp(-0.5 * (x * x) / (sigma * sigma));
}

const TAPS: i32 = 15;

// Gaussian horizontal pass
@fragment
fn fs_gauss_h(in: VO) -> @location(0) vec4f {
  let dims = vec2f(textureDimensions(tex));
  let uv = in.position.xy / dims;
  let radius = u.params.x;
  if (radius < 0.5) { return textureSampleLevel(tex, samp, uv, 0.0); }
  let sigma = max(radius * 0.5, 1.0);
  let step = radius / f32(TAPS);
  let duvX = step / dims.x;
  var acc = vec4f(0.0);
  var wsum = 0.0;
  for (var i = -TAPS; i <= TAPS; i = i + 1) {
    let off = f32(i);
    let w = gw(off * step, sigma);
    acc = acc + textureSampleLevel(tex, samp, uv + vec2f(off * duvX, 0.0), 0.0) * w;
    wsum = wsum + w;
  }
  return acc / wsum;
}

// Gaussian vertical pass
@fragment
fn fs_gauss_v(in: VO) -> @location(0) vec4f {
  let dims = vec2f(textureDimensions(tex));
  let uv = in.position.xy / dims;
  let radius = u.params.x;
  if (radius < 0.5) { return textureSampleLevel(tex, samp, uv, 0.0); }
  let sigma = max(radius * 0.5, 1.0);
  let step = radius / f32(TAPS);
  let duvY = step / dims.y;
  var acc = vec4f(0.0);
  var wsum = 0.0;
  for (var i = -TAPS; i <= TAPS; i = i + 1) {
    let off = f32(i);
    let w = gw(off * step, sigma);
    acc = acc + textureSampleLevel(tex, samp, uv + vec2f(0.0, off * duvY), 0.0) * w;
    wsum = wsum + w;
  }
  return acc / wsum;
}

// Directional blur: samples along a single direction vector
@fragment
fn fs_directional(in: VO) -> @location(0) vec4f {
  let dims = vec2f(textureDimensions(tex));
  let uv = in.position.xy / dims;
  let strength = u.params.z;
  if (strength < 0.5) { return textureSampleLevel(tex, samp, uv, 0.0); }
  let angle = u.params.y;
  let dir = vec2f(cos(angle), sin(angle)) / dims * strength;
  let samples = TAPS * 2 + 1;
  var acc = vec4f(0.0);
  for (var i = -TAPS; i <= TAPS; i = i + 1) {
    let off = f32(i) / f32(TAPS);
    acc = acc + textureSampleLevel(tex, samp, uv + dir * off, 0.0);
  }
  return acc / f32(samples);
}

// Radial blur: samples along direction from center to pixel
@fragment
fn fs_radial(in: VO) -> @location(0) vec4f {
  let dims = vec2f(textureDimensions(tex));
  let uv = in.position.xy / dims;
  let strength = u.params.z;
  if (strength < 0.001) { return textureSampleLevel(tex, samp, uv, 0.0); }
  let center = u.center;
  let dir = uv - center;
  let dist = length(dir);
  let step = dir * (strength * 0.01) / f32(TAPS);
  let samples = TAPS * 2 + 1;
  var acc = vec4f(0.0);
  for (var i = -TAPS; i <= TAPS; i = i + 1) {
    acc = acc + textureSampleLevel(tex, samp, uv + step * f32(i), 0.0);
  }
  return acc / f32(samples);
}

// Kawase blur: 4-corner sampling with progressive offset
@fragment
fn fs_kawase(in: VO) -> @location(0) vec4f {
  let dims = vec2f(textureDimensions(tex));
  let uv = in.position.xy / dims;
  let passIdx = u.extra.x;
  let offset = (passIdx + 0.5) / dims;
  let tl = textureSampleLevel(tex, samp, uv + vec2f(-offset.x, -offset.y), 0.0);
  let tr = textureSampleLevel(tex, samp, uv + vec2f( offset.x, -offset.y), 0.0);
  let bl = textureSampleLevel(tex, samp, uv + vec2f(-offset.x,  offset.y), 0.0);
  let br = textureSampleLevel(tex, samp, uv + vec2f( offset.x,  offset.y), 0.0);
  return (tl + tr + bl + br) * 0.25;
}
${SPIN_BLUR_WGSL}`;

// Final copy of the composited scene texture to the swapchain. Both store
// premultiplied alpha, so the sample is written through unchanged.
const BLIT_SHADER = /* wgsl */ `
@group(0) @binding(0) var samp: sampler;
@group(0) @binding(1) var tex: texture_2d<f32>;

struct VO {
  @builtin(position) position: vec4f,
}

@vertex
fn vs(@builtin(vertex_index) vi: u32) -> VO {
  var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  var out: VO;
  out.position = vec4f(p[vi], 0.0, 1.0);
  return out;
}

@fragment
fn fs(in: VO) -> @location(0) vec4f {
  let texUV = in.position.xy / vec2f(textureDimensions(tex));
  return textureSampleLevel(tex, samp, texUV, 0.0);
}
`;

// Track-matte composite (B10d): fullscreen pass that multiplies the matted layer's alpha by the matte
// source's coverage (alpha, or Rec.709 luma; optionally inverted). Both inputs are premultiplied (the
// isolated-layer textures), so the output `m * cov` scales rgb + alpha together and composites
// premultiplied-over the scene. Mirrors core/trackMatte.ts matteCoverage/matteLuma (verify:mattes).
const MATTE_UNIFORM_SIZE = 16;
const MATTE_SHADER = /* wgsl */ `
struct MatteU { luma: f32, invert: f32, pad0: f32, pad1: f32 }
@group(0) @binding(0) var samp: sampler;
@group(0) @binding(1) var mattedTex: texture_2d<f32>;
@group(0) @binding(2) var srcTex: texture_2d<f32>;
@group(0) @binding(3) var<uniform> mu: MatteU;

struct VO { @builtin(position) position: vec4f }

@vertex
fn vs(@builtin(vertex_index) vi: u32) -> VO {
  var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
  var out: VO;
  out.position = vec4f(p[vi], 0.0, 1.0);
  return out;
}

@fragment
fn fs(in: VO) -> @location(0) vec4f {
  let uv = in.position.xy / vec2f(textureDimensions(mattedTex));
  let m = textureSampleLevel(mattedTex, samp, uv, 0.0);  // matted layer, premultiplied
  let s = textureSampleLevel(srcTex, samp, uv, 0.0);      // matte source, premultiplied
  var base: f32;
  if (mu.luma > 0.5) {
    // un-premultiply to recover straight rgb before taking luma
    let straight = select(s.rgb, s.rgb / max(s.a, 0.001), s.a > 0.001);
    base = dot(straight, vec3f(0.2126, 0.7152, 0.0722));
  } else {
    base = s.a;
  }
  var cov = base;
  if (mu.invert > 0.5) { cov = 1.0 - cov; }
  cov = clamp(cov, 0.0, 1.0);
  return m * cov;
}
`;

interface GPUState {
  device: GPUDevice;
  context: GPUCanvasContext;
  pipeline: GPURenderPipeline;
  textPipeline: GPURenderPipeline;
  imagePipeline: GPURenderPipeline;
  bgPipeline: GPURenderPipeline;
  pathPipeline: GPURenderPipeline;
  uniformBuffer: GPUBuffer;
  textUniformBuffer: GPUBuffer;
  imageUniformBuffer: GPUBuffer;
  bgUniformBuffer: GPUBuffer;
  pathUniformBuffer: GPUBuffer;
  pathVertexBuffer: GPUBuffer;
  pathVertexCapacity: number;
  bgBindGroup: GPUBindGroup;
  bindGroupLayout: GPUBindGroupLayout;
  textBindGroupLayout: GPUBindGroupLayout;
  imageBindGroupLayout: GPUBindGroupLayout;
  pathBindGroupLayout: GPUBindGroupLayout;
  textSampler: GPUSampler;
  format: GPUTextureFormat;

  // Procedural pattern pipelines (Phase 1.5 + blend-with-below). One variant per blend mode (normal/
  // add/multiply/screen). Nullable: if the shader fails to build, generativePattern layers fall back
  // to the CPU renderer (image bucket) instead of breaking the renderer.
  patternPipelines: Record<PatternBlendKey, GPURenderPipeline> | null;
  patternUniformBuffer: GPUBuffer | null;
  patternBindGroupLayout: GPUBindGroupLayout | null;

  // Motion-blur multi-pass resources. Pipelines/buffers/layouts are created
  // once; the textures + bind groups are (re)allocated lazily by
  // ensureBlurTextures and reused across frames until dimensions change.
  blurPipeline: GPURenderPipeline;
  blitPipeline: GPURenderPipeline;
  // The blit shader with premultiplied-over blending + a bind group on layerTex: composites an isolated
  // (already blurred) layer over the scene. Bind group (re)built in ensureBlurTextures.
  layerOverPipeline: GPURenderPipeline;
  layerOverBindGroup: GPUBindGroup | null;
  blurUniformBuffer: GPUBuffer;
  blurBindGroupLayout: GPUBindGroupLayout;
  blitBindGroupLayout: GPUBindGroupLayout;
  sceneTex: GPUTexture | null;
  layerTex: GPUTexture | null;
  sceneTexView: GPUTextureView | null;
  layerTexView: GPUTextureView | null;
  blurBindGroup: GPUBindGroup | null;
  blitBindGroup: GPUBindGroup | null;
  // Track-matte composite (B10d): pipeline + a per-matte flags uniform (dynamic offset) + an isolated
  // texture for the matte source; the matted layer reuses layerTex. Bind group (re)built in ensureBlurTextures.
  // Nullable + guarded: if MATTE_SHADER fails to compile, these stay null and matted layers fall back to
  // normal drawing (no matte) - a shader error can NEVER break the rest of the renderer.
  matteCompositePipeline: GPURenderPipeline | null;
  matteBindGroupLayout: GPUBindGroupLayout | null;
  matteUniformBuffer: GPUBuffer | null;
  matteSrcTex: GPUTexture | null;
  matteSrcTexView: GPUTextureView | null;
  matteBindGroup: GPUBindGroup | null;
  // Adjustment layers (B11b-gpu): the adjustment variant of the image pipeline (imageShaderSource(true))
  // - no blending (it writes the already-mixed result) and a 4th binding for the below copy. Nullable +
  // guarded like the matte composite: if it fails to build, adjustment layers stay inert (as before).
  adjustPipeline: GPURenderPipeline | null;
  adjustBindGroupLayout: GPUBindGroupLayout | null;
  blurTexW: number;
  blurTexH: number;

  // 2.5D shadow multi-pass resources. The horizontal pass reads the isolated
  // layer texture (alpha only) and writes the projected, horizontally-blurred
  // shadow into shadowTex; the vertical pass blurs shadowTex and composites the
  // tinted result under the object. Created once; textures/bind groups reused.
  shadowHPipeline: GPURenderPipeline;
  shadowVPipeline: GPURenderPipeline;
  shadowUniformBuffer: GPUBuffer;
  shadowBindGroupLayout: GPUBindGroupLayout;
  shadowTex: GPUTexture | null;
  shadowTexView: GPUTextureView | null;
  shadowBindGroupH: GPUBindGroup | null;
  shadowBindGroupV: GPUBindGroup | null;

  // Glow effect multi-pass resources: extract (luminance/alpha threshold),
  // horizontal blur, vertical blur + composite. Two intermediate textures.
  glowExtractPipeline: GPURenderPipeline;
  glowHPipeline: GPURenderPipeline;
  glowVPipeline: GPURenderPipeline;
  glowUniformBuffer: GPUBuffer;
  glowBindGroupLayout: GPUBindGroupLayout;
  glowExtractTex: GPUTexture | null;
  glowExtractTexView: GPUTextureView | null;
  glowBlurTex: GPUTexture | null;
  glowBlurTexView: GPUTextureView | null;
  glowBindGroupLayer: GPUBindGroup | null;
  glowBindGroupExtract: GPUBindGroup | null;
  glowBindGroupBlur: GPUBindGroup | null;

  // Layer blur effect (gaussian/directional/radial/kawase). Uses the same
  // isolation workflow as shadow/glow: render layer → blurFxTex → composite.
  blurFxHPipeline: GPURenderPipeline;
  blurFxVPipeline: GPURenderPipeline;
  blurFxDirPipeline: GPURenderPipeline;
  blurFxRadialPipeline: GPURenderPipeline;
  blurFxKawasePipeline: GPURenderPipeline;
  blurFxSpinPipeline: GPURenderPipeline;
  blurFxUniformBuffer: GPUBuffer;
  blurFxBindGroupLayout: GPUBindGroupLayout;
  blurFxTex: GPUTexture | null;
  blurFxTexView: GPUTextureView | null;
  blurFxBindGroupLayer: GPUBindGroup | null;
  blurFxBindGroupTex: GPUBindGroup | null;

  // Content-layer blend modes (B90): Add / Screen / Multiply pipeline variants, built lazily the first
  // time a frame needs one (renderer.layerBlendPipelines), keyed "<class>:<mode>"; null = it failed to
  // build, so that layer keeps drawing as Normal. Specs hold the per-class module + pipeline layout.
  layerBlend?: Map<string, GPURenderPipeline[] | null>;
  layerBlendSpecs?: Map<LayerBlendClass, LayerBlendSpec | null>;
}

/** The pipeline classes a blended layer can be drawn / composited through (B90). */
type LayerBlendClass = 'shape' | 'text' | 'image' | 'path' | 'blur' | 'layerOver' | 'matte';
interface LayerBlendSpec { module: GPUShaderModule; layout: GPUPipelineLayout; buffers?: GPUVertexBufferLayout[] }

export interface RendererStats {
  textTextures: number;
  imageTextures: number;
  totalTextures: number;
  // Cached Render Tree debug counters.
  textCacheHits: number;
  textCacheMisses: number;
  textCacheEvictions: number;
  textCacheBytes: number;
  pathCacheHits: number;
  pathCacheMisses: number;
  pathCacheEvictions: number;
  pathCacheBytes: number;
  tree: RenderTreeStats;
}

export class WebGPURenderer {
  private gpu: GPUState | null = null;
  private offscreenCanvas: OffscreenCanvas | null = null;
  private offscreenGpu: GPUState | null = null;
  private ready = false;
  private offscreenReady = false;
  // Rasterized text textures, evicted LRU under a GPU byte budget. Keys in use
  // this frame are pinned so a draw is never starved of its texture.
  private activeTextKeys = new Set<string>();
  private textTextureCache = new LruCache<GPUTexture>({
    maxBytes: 128 * 1024 * 1024,
    maxEntries: 512,
    onEvict: (_key, tex) => {
      try { tex.destroy(); } catch { /* already gone */ }
    },
    isPinned: (key) => this.activeTextKeys.has(key),
  });
  // Cached Render Tree: tracks dirty/clean state and hierarchical invalidation.
  private renderTree = new RenderTree();
  private frameClock = 0;
  private imageTextures = new Map<string, { texture: GPUTexture; width: number; height: number }>();
  private deviceLost = false;
  private renderErrorCount = 0;
  private deviceLostCallbacks = new Set<(reason: string) => void>();
  /** Audio-master presentation mode for the current renderFrame() call (video
   *  layers show the newest decoded frame ≤ target instead of the exact frame). */
  private presentLatest = false;
  /** Layer currently being edited on-canvas (its text is drawn by the HTML textarea
   *  overlay instead, so the renderer skips it to avoid a doubled glyph render). */
  private editingTextLayerId: string | null = null;
  setEditingTextLayerId(id: string | null): void { this.editingTextLayerId = id; }
  /** Max source frames a displayed frame may lag its target before we'd rather
   *  hold/black than show a stale picture (≈ the per-asset open-frame window). */
  private static readonly PRESENT_MAX_DISTANCE = 12;
  // Directional samples taken along the velocity vector in the blur shader.
  // Driven by the quality/export settings (4 = draft, 8 = preview, 16 = high).
  private motionBlurSamples = 16;
  // Preview-only: when set, per-layer effects (shadow/glow/blur/motion-blur) are
  // skipped for speed. An INSTANCE flag (not global) so the export renderer - a
  // separate WebGPURenderer - always renders effects regardless of this preview toggle.
  private effectsPreviewDisabled = false;
  // "Disable camera" preview toggle: render the SCREEN as if no camera exists (flat 2D), so a
  // 3D/2.5D comp can be edited normally. Never affects the offscreen (export) render.
  private cameraDisabled = false;
  // The video-texture cache this renderer draws through. The SCREEN renderer uses the shared
  // module singleton (so asset/editor lifecycle events - destroyLayer/destroyAll - reach the live
  // preview cache). The OFFSCREEN (export) renderer gets its OWN instance bound to its OWN device in
  // initializeOffscreen: video textures MUST live on the device that builds the bind group, and a
  // separate instance also stops export teardown (destroy -> destroyAll) from wiping the preview
  // cache. Defaults to the singleton so any pre-init use is safe.
  private videoTex: VideoTextureCache = videoTextureCache;
  // Export renderer flag (a separate WebGPURenderer instance). Container rotation is now applied in the
  // IMAGE_SHADER at sample time (srcRotation uniform), reading the rotation of whichever asset actually
  // produced the frame. PREVIEW frames come from the upright __proxy when registered (rotation 0), so
  // the screen renderer reads the proxy-aware rotation; EXPORT decodes the ORIGINAL (coded) frame and
  // never routes through the proxy, so the export renderer must read the original rotation instead.
  private exportMode = false;
  // B68: an export / render_frame run's own video-frame source (exportFrameSource.ts). When set, video
  // layers read the exact decoded frame from it and the renderer never reports requirements to, reads
  // from, or prunes the shared preview frameScheduler (whose prefetch and open-frame cap used to race
  // the export). Null for the screen renderer.
  private frameSource: VideoFrameLookup | null = null;

  /** GPU adapter info captured at offscreen (export) init, for the export diagnostics block. Best-effort. */
  private offscreenAdapterInfo: GPUAdapterInfo | null = null;

  setMotionBlurSamples(n: number): void {
    this.motionBlurSamples = Math.max(2, Math.round(n));
  }

  /** B68: export / render_frame read video frames from their own source (null = the preview scheduler). */
  setVideoFrameSource(source: VideoFrameLookup | null): void {
    this.frameSource = source;
  }

  /** Mark this as the export renderer (reads original container rotation; see exportMode). */
  setExportMode(on: boolean): void {
    this.exportMode = on;
  }

  setEffectsPreviewDisabled(disabled: boolean): void {
    this.effectsPreviewDisabled = disabled;
  }

  setCameraDisabled(disabled: boolean): void {
    this.cameraDisabled = disabled;
  }

  async initialize(canvas: HTMLCanvasElement): Promise<boolean> {
    if (!navigator.gpu) return false;

    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return false;

    const device = await adapter.requestDevice();

    const context = canvas.getContext('webgpu');
    if (!context) return false;

    const format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device, format, alphaMode: 'premultiplied' });

    this.gpu = this.createPipeline(device, context, format);
    this.ready = true;
    this.deviceLost = false;
    videoTextureCache.init(device);
    this.watchDeviceLoss(device);
    return true;
  }

  private watchDeviceLoss(device: GPUDevice): void {
    device.lost.then((info) => {
      // 'destroyed' is an intentional teardown via destroy(); ignore it.
      if (info.reason === 'destroyed') return;
      this.deviceLost = true;
      this.ready = false;
      this.videoTex.destroyAll();
      const reason = info.message || info.reason || 'unknown';
      for (const cb of this.deviceLostCallbacks) {
        try { cb(reason); } catch { /* listener errors must not break recovery */ }
      }
    }).catch(() => { /* ignore */ });
  }

  onDeviceLost(cb: (reason: string) => void): () => void {
    this.deviceLostCallbacks.add(cb);
    return () => { this.deviceLostCallbacks.delete(cb); };
  }

  isDeviceLost(): boolean {
    return this.deviceLost;
  }

  getStats(): RendererStats {
    const textTextures = this.textTextureCache.size;
    const imageTextures = this.imageTextures.size;
    const textStats = this.textTextureCache.stats();
    const pathStats = getPathTessellationStats();
    return {
      textTextures,
      imageTextures,
      totalTextures: textTextures + imageTextures,
      textCacheHits: textStats.hits,
      textCacheMisses: textStats.misses,
      textCacheEvictions: textStats.evictions,
      textCacheBytes: textStats.bytes,
      pathCacheHits: pathStats.hits,
      pathCacheMisses: pathStats.misses,
      pathCacheEvictions: pathStats.evictions,
      pathCacheBytes: pathStats.bytes,
      tree: this.renderTree.stats(),
    };
  }

  // Release all cached GPU textures without tearing down the device. Used by the
  // memory monitor to relieve pressure, and by Reset Editor as a first pass.
  flushTextureCaches(): void {
    this.activeTextKeys.clear();
    this.textTextureCache.clear();
    for (const entry of this.imageTextures.values()) {
      try { entry.texture.destroy(); } catch { /* already gone */ }
    }
    this.imageTextures.clear();
    this.videoTex.flush();
  }

  async initializeOffscreen(width: number, height: number): Promise<boolean> {
    if (!navigator.gpu) return false;

    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) return false;
    // Capture adapter info for export diagnostics (property form; guarded - some types/builds lack it).
    try {
      this.offscreenAdapterInfo = (adapter as unknown as { info?: GPUAdapterInfo }).info ?? null;
    } catch {
      this.offscreenAdapterInfo = null;
    }

    const device = await adapter.requestDevice();

    this.offscreenCanvas = new OffscreenCanvas(width, height);
    const context = this.offscreenCanvas.getContext('webgpu');
    if (!context) return false;

    const format = navigator.gpu.getPreferredCanvasFormat();
    context.configure({ device, format, alphaMode: 'premultiplied' });

    this.offscreenGpu = this.createPipeline(device, context as GPUCanvasContext, format);
    this.offscreenReady = true;
    // Bind an OWN video-texture cache to THIS device. Without it the export renderer drew video
    // through the singleton (whose device is the screen's, or null) - textures on the wrong device
    // meant cross-device bind groups (throw) or no device at all (black video). Its own instance also
    // means destroy()->destroyAll() only tears down the export cache, never the live preview one.
    this.videoTex = new VideoTextureCache();
    this.videoTex.init(device);
    return true;
  }

  isReady(): boolean {
    return this.ready;
  }

  /** GPU adapter info captured at offscreen init (export path), or null. For export diagnostics. */
  getAdapterInfo(): GPUAdapterInfo | null {
    return this.offscreenAdapterInfo;
  }

  isOffscreenReady(): boolean {
    return this.offscreenReady;
  }

  private createPipeline(
    device: GPUDevice,
    context: GPUCanvasContext,
    format: GPUTextureFormat
  ): GPUState {
    const shaderModule = device.createShaderModule({ code: RECT_SHADER });

    const uniformBuffer = device.createBuffer({
      size: SHAPE_UNIFORM_ALIGN * MAX_LAYERS,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    const bindGroupLayout = device.createBindGroupLayout({
      entries: [{
        binding: 0,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: SHAPE_UNIFORM_SIZE },
      }],
    });

    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [bindGroupLayout] });

    const blendState: GPUBlendState = {
      color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    };

    const pipeline = device.createRenderPipeline({
      layout: pipelineLayout,
      vertex: { module: shaderModule, entryPoint: 'vs' },
      fragment: {
        module: shaderModule,
        entryPoint: 'fs',
        targets: [{ format, blend: blendState }],
      },
      primitive: { topology: 'triangle-list' },
    });

    const textShaderModule = device.createShaderModule({ code: TEXT_SHADER });

    const textUniformBuffer = device.createBuffer({
      size: UNIFORM_ALIGN * MAX_LAYERS,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    const textBindGroupLayout = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: TEXT_UNIFORM_SIZE },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.FRAGMENT,
          sampler: { type: 'filtering' },
        },
        {
          binding: 2,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'float' },
        },
      ],
    });

    const textPipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [textBindGroupLayout] });

    const textPipeline = device.createRenderPipeline({
      layout: textPipelineLayout,
      vertex: { module: textShaderModule, entryPoint: 'vs' },
      fragment: {
        module: textShaderModule,
        entryPoint: 'fs',
        targets: [{ format, blend: blendState }],
      },
      primitive: { topology: 'triangle-list' },
    });

    const textSampler = device.createSampler({
      magFilter: 'linear',
      minFilter: 'linear',
    });

    // Background pipeline
    const bgShaderModule = device.createShaderModule({ code: BG_SHADER });
    const bgUniformBuffer = device.createBuffer({
      size: BG_UNIFORM_SIZE,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    const bgBindGroupLayout = device.createBindGroupLayout({
      entries: [{
        binding: 0,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        buffer: { type: 'uniform', minBindingSize: BG_UNIFORM_SIZE },
      }],
    });

    const bgPipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [bgBindGroupLayout] });
    const bgPipeline = device.createRenderPipeline({
      layout: bgPipelineLayout,
      vertex: { module: bgShaderModule, entryPoint: 'vs' },
      fragment: {
        module: bgShaderModule,
        entryPoint: 'fs',
        targets: [{ format }],
      },
      primitive: { topology: 'triangle-list' },
    });

    const bgBindGroup = device.createBindGroup({
      layout: bgBindGroupLayout,
      entries: [{ binding: 0, resource: { buffer: bgUniformBuffer } }],
    });

    // Image pipeline (with filters + color correction)
    const imageShaderModule = device.createShaderModule({ code: IMAGE_SHADER });

    const imageUniformBuffer = device.createBuffer({
      size: IMAGE_UNIFORM_ALIGN * MAX_LAYERS,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    const imageBindGroupLayout = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: IMAGE_UNIFORM_SIZE },
        },
        {
          binding: 1,
          visibility: GPUShaderStage.FRAGMENT,
          sampler: { type: 'filtering' },
        },
        {
          binding: 2,
          visibility: GPUShaderStage.FRAGMENT,
          texture: { sampleType: 'float' },
        },
      ],
    });

    const imagePipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [imageBindGroupLayout] });

    const imagePipeline = device.createRenderPipeline({
      layout: imagePipelineLayout,
      vertex: { module: imageShaderModule, entryPoint: 'vs' },
      fragment: {
        module: imageShaderModule,
        entryPoint: 'fs',
        targets: [{ format, blend: blendState }],
      },
      primitive: { topology: 'triangle-list' },
    });

    // Path pipeline (tessellated vector geometry, per-vertex color)
    const pathShaderModule = device.createShaderModule({ code: PATH_SHADER });

    const pathUniformBuffer = device.createBuffer({
      size: PATH_UNIFORM_ALIGN * MAX_LAYERS,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });

    const pathVertexBuffer = device.createBuffer({
      size: PATH_VERTEX_STRIDE * PATH_INITIAL_VERTS,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });

    const pathBindGroupLayout = device.createBindGroupLayout({
      entries: [{
        binding: 0,
        visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
        buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: PATH_UNIFORM_SIZE },
      }],
    });

    const pathPipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [pathBindGroupLayout] });

    const pathPipeline = device.createRenderPipeline({
      layout: pathPipelineLayout,
      vertex: {
        module: pathShaderModule,
        entryPoint: 'vs',
        buffers: PATH_VERTEX_BUFFERS,
      },
      fragment: {
        module: pathShaderModule,
        entryPoint: 'fs',
        targets: [{ format, blend: blendState }],
      },
      primitive: { topology: 'triangle-list' },
    });

    // Motion-blur pass: directional sampling of an isolated layer texture,
    // composited over the scene with premultiplied-alpha "over" blending.
    const blurShaderModule = device.createShaderModule({ code: BLUR_SHADER });
    const blurUniformBuffer = device.createBuffer({
      size: UNIFORM_ALIGN * MAX_LAYERS,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const blurBindGroupLayout = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: BLUR_UNIFORM_SIZE },
        },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      ],
    });
    const premultipliedOver: GPUBlendState = {
      color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
    };
    const blurPipeline = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [blurBindGroupLayout] }),
      vertex: { module: blurShaderModule, entryPoint: 'vs' },
      fragment: {
        module: blurShaderModule,
        entryPoint: 'fs',
        targets: [{ format, blend: premultipliedOver }],
      },
      primitive: { topology: 'triangle-list' },
    });

    // 2.5D shadow passes: project + blur an isolated layer's alpha in two
    // separable Gaussian passes, then composite under the object.
    const shadowShaderModule = device.createShaderModule({ code: SHADOW_SHADER });
    const shadowUniformBuffer = device.createBuffer({
      size: UNIFORM_ALIGN * MAX_LAYERS,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const shadowBindGroupLayout = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: SHADOW_UNIFORM_SIZE },
        },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      ],
    });
    const shadowPipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [shadowBindGroupLayout] });
    const shadowHPipeline = device.createRenderPipeline({
      layout: shadowPipelineLayout,
      vertex: { module: shadowShaderModule, entryPoint: 'vs' },
      fragment: { module: shadowShaderModule, entryPoint: 'fs_h', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    });
    const shadowVPipeline = device.createRenderPipeline({
      layout: shadowPipelineLayout,
      vertex: { module: shadowShaderModule, entryPoint: 'vs' },
      fragment: {
        module: shadowShaderModule,
        entryPoint: 'fs_v',
        targets: [{ format, blend: premultipliedOver }],
      },
      primitive: { topology: 'triangle-list' },
    });

    // Glow effect passes: extract → H blur → V blur+composite.
    const glowShaderModule = device.createShaderModule({ code: GLOW_SHADER });
    const glowUniformBuffer = device.createBuffer({
      size: UNIFORM_ALIGN * MAX_LAYERS,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const glowBindGroupLayout = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: GLOW_UNIFORM_SIZE },
        },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      ],
    });
    const glowPipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [glowBindGroupLayout] });
    const glowExtractPipeline = device.createRenderPipeline({
      layout: glowPipelineLayout,
      vertex: { module: glowShaderModule, entryPoint: 'vs' },
      fragment: { module: glowShaderModule, entryPoint: 'fs_extract', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    });
    const glowHPipeline = device.createRenderPipeline({
      layout: glowPipelineLayout,
      vertex: { module: glowShaderModule, entryPoint: 'vs' },
      fragment: { module: glowShaderModule, entryPoint: 'fs_h', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    });
    const glowVPipeline = device.createRenderPipeline({
      layout: glowPipelineLayout,
      vertex: { module: glowShaderModule, entryPoint: 'vs' },
      fragment: {
        module: glowShaderModule,
        entryPoint: 'fs_v',
        targets: [{ format, blend: premultipliedOver }],
      },
      primitive: { topology: 'triangle-list' },
    });

    // Layer blur effect pipelines (gaussian H/V, directional, radial, kawase).
    const blurFxShaderModule = device.createShaderModule({ code: BLUR_EFFECT_SHADER });
    const blurFxUniformBuffer = device.createBuffer({
      size: UNIFORM_ALIGN * MAX_LAYERS,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
    });
    const blurFxBindGroupLayout = device.createBindGroupLayout({
      entries: [
        {
          binding: 0,
          visibility: GPUShaderStage.FRAGMENT,
          buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: 48 },
        },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      ],
    });
    const blurFxPipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [blurFxBindGroupLayout] });
    const blurFxHPipeline = device.createRenderPipeline({
      layout: blurFxPipelineLayout,
      vertex: { module: blurFxShaderModule, entryPoint: 'vs' },
      fragment: { module: blurFxShaderModule, entryPoint: 'fs_gauss_h', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    });
    const blurFxVPipeline = device.createRenderPipeline({
      layout: blurFxPipelineLayout,
      vertex: { module: blurFxShaderModule, entryPoint: 'vs' },
      fragment: { module: blurFxShaderModule, entryPoint: 'fs_gauss_v', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    });
    const blurFxDirPipeline = device.createRenderPipeline({
      layout: blurFxPipelineLayout,
      vertex: { module: blurFxShaderModule, entryPoint: 'vs' },
      fragment: { module: blurFxShaderModule, entryPoint: 'fs_directional', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    });
    const blurFxRadialPipeline = device.createRenderPipeline({
      layout: blurFxPipelineLayout,
      vertex: { module: blurFxShaderModule, entryPoint: 'vs' },
      fragment: { module: blurFxShaderModule, entryPoint: 'fs_radial', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    });
    const blurFxKawasePipeline = device.createRenderPipeline({
      layout: blurFxPipelineLayout,
      vertex: { module: blurFxShaderModule, entryPoint: 'vs' },
      fragment: { module: blurFxShaderModule, entryPoint: 'fs_kawase', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    });
    // B91 spin (rotational) blur around the blur centre.
    const blurFxSpinPipeline = device.createRenderPipeline({
      layout: blurFxPipelineLayout,
      vertex: { module: blurFxShaderModule, entryPoint: 'vs' },
      fragment: { module: blurFxShaderModule, entryPoint: 'fs_spin', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    });

    // Final blit of the composited scene texture to the swapchain.
    const blitShaderModule = device.createShaderModule({ code: BLIT_SHADER });
    const blitBindGroupLayout = device.createBindGroupLayout({
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
      ],
    });
    const blitPipeline = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [blitBindGroupLayout] }),
      vertex: { module: blitShaderModule, entryPoint: 'vs' },
      fragment: { module: blitShaderModule, entryPoint: 'fs', targets: [{ format }] },
      primitive: { topology: 'triangle-list' },
    });
    // Same blit, premultiplied-over: composites the isolated layer texture (layerTex) over the scene.
    const layerOverPipeline = device.createRenderPipeline({
      layout: device.createPipelineLayout({ bindGroupLayouts: [blitBindGroupLayout] }),
      vertex: { module: blitShaderModule, entryPoint: 'vs' },
      fragment: { module: blitShaderModule, entryPoint: 'fs', targets: [{ format, blend: premultipliedOver }] },
      primitive: { topology: 'triangle-list' },
    });

    // Track-matte composite (B10d): samples the matted layer + the matte source (both premultiplied),
    // multiplies alpha by matteCoverage, composites premultiplied-over the scene. Flags via a dynamic-offset
    // uniform (one slot per matted layer). Additive - only used when a frame has a track matte.
    let matteCompositePipeline: GPURenderPipeline | null = null;
    let matteBindGroupLayout: GPUBindGroupLayout | null = null;
    let matteUniformBuffer: GPUBuffer | null = null;
    try {
      const matteShaderModule = device.createShaderModule({ code: MATTE_SHADER });
      matteBindGroupLayout = device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
          { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
          { binding: 3, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: MATTE_UNIFORM_SIZE } },
        ],
      });
      matteUniformBuffer = device.createBuffer({ size: UNIFORM_ALIGN * MAX_LAYERS, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      matteCompositePipeline = device.createRenderPipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [matteBindGroupLayout] }),
        vertex: { module: matteShaderModule, entryPoint: 'vs' },
        fragment: { module: matteShaderModule, entryPoint: 'fs', targets: [{ format, blend: premultipliedOver }] },
        primitive: { topology: 'triangle-list' },
      });
    } catch (err) {
      console.warn('[renderer] track-matte composite pipeline unavailable - matted layers draw normally', err);
      matteCompositePipeline = null; matteBindGroupLayout = null; matteUniformBuffer = null;
    }

    // Adjustment apply-below pipeline (B11b-gpu): same vertex stage + uniform layout as the image
    // pipeline, plus binding 3 (the untouched composite below). No blend state - the fragment returns the
    // final mixed value for every pixel of the full-frame quad. Only used when a frame has an active
    // adjustment layer.
    let adjustPipeline: GPURenderPipeline | null = null;
    let adjustBindGroupLayout: GPUBindGroupLayout | null = null;
    try {
      const adjustModule = device.createShaderModule({ code: ADJUST_SHADER });
      adjustBindGroupLayout = device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: IMAGE_UNIFORM_SIZE } },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
          { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
          { binding: 3, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
        ],
      });
      adjustPipeline = device.createRenderPipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [adjustBindGroupLayout] }),
        vertex: { module: adjustModule, entryPoint: 'vs' },
        fragment: { module: adjustModule, entryPoint: 'fs', targets: [{ format }] },
        primitive: { topology: 'triangle-list' },
      });
    } catch (err) {
      console.warn('[renderer] adjustment-layer pipeline unavailable - adjustment layers stay inert', err);
      adjustPipeline = null; adjustBindGroupLayout = null;
    }

    // Procedural pattern pipelines - one per blend mode (blend-with-below). Guarded so a shader failure
    // only disables the GPU pattern path (falls back to the CPU renderer), never the whole renderer.
    let patternPipelines: Record<PatternBlendKey, GPURenderPipeline> | null = null;
    let patternUniformBuffer: GPUBuffer | null = null;
    let patternBindGroupLayout: GPUBindGroupLayout | null = null;
    try {
      const patternModule = device.createShaderModule({ code: PATTERN_SHADER });
      patternUniformBuffer = device.createBuffer({ size: PATTERN_UNIFORM_ALIGN * MAX_LAYERS, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      patternBindGroupLayout = device.createBindGroupLayout({ entries: [{ binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: PATTERN_UNIFORM_SIZE } }] });
      const patternLayout = device.createPipelineLayout({ bindGroupLayouts: [patternBindGroupLayout] });
      // Blend states matched to the fragment's per-mode output form (see PATTERN_SHADER::fs).
      const blends: Record<PatternBlendKey, GPUBlendState> = {
        normal:   { color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' } },
        add:      { color: { srcFactor: 'src-alpha', dstFactor: 'one', operation: 'add' },                 alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' } },
        multiply: { color: { srcFactor: 'dst', dstFactor: 'zero', operation: 'add' },                      alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' } },
        screen:   { color: { srcFactor: 'one-minus-dst', dstFactor: 'one', operation: 'add' },             alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' } },
      };
      const mk = (blend: GPUBlendState) => device.createRenderPipeline({ layout: patternLayout, vertex: { module: patternModule, entryPoint: 'vs' }, fragment: { module: patternModule, entryPoint: 'fs', targets: [{ format, blend }] }, primitive: { topology: 'triangle-list' } });
      patternPipelines = { normal: mk(blends.normal), add: mk(blends.add), multiply: mk(blends.multiply), screen: mk(blends.screen) };
    } catch (err) {
      console.warn('[renderer] pattern GPU pipelines unavailable - using CPU fallback', err);
      patternPipelines = null; patternUniformBuffer = null; patternBindGroupLayout = null;
    }

    return {
      device, context, pipeline, textPipeline, imagePipeline, bgPipeline, pathPipeline,
      uniformBuffer, textUniformBuffer, imageUniformBuffer, bgUniformBuffer, pathUniformBuffer,
      pathVertexBuffer, pathVertexCapacity: PATH_INITIAL_VERTS, bgBindGroup,
      bindGroupLayout, textBindGroupLayout, imageBindGroupLayout, pathBindGroupLayout,
      textSampler, format,
      patternPipelines, patternUniformBuffer, patternBindGroupLayout,
      blurPipeline, blitPipeline, blurUniformBuffer, blurBindGroupLayout, blitBindGroupLayout,
      layerOverPipeline, layerOverBindGroup: null,
      sceneTex: null, layerTex: null, sceneTexView: null, layerTexView: null,
      blurBindGroup: null, blitBindGroup: null, blurTexW: 0, blurTexH: 0,
      matteCompositePipeline, matteBindGroupLayout, matteUniformBuffer,
      matteSrcTex: null, matteSrcTexView: null, matteBindGroup: null,
      adjustPipeline, adjustBindGroupLayout,
      shadowHPipeline, shadowVPipeline, shadowUniformBuffer, shadowBindGroupLayout,
      shadowTex: null, shadowTexView: null, shadowBindGroupH: null, shadowBindGroupV: null,
      glowExtractPipeline, glowHPipeline, glowVPipeline, glowUniformBuffer, glowBindGroupLayout,
      glowExtractTex: null, glowExtractTexView: null, glowBlurTex: null, glowBlurTexView: null,
      glowBindGroupLayer: null, glowBindGroupExtract: null, glowBindGroupBlur: null,
      blurFxHPipeline, blurFxVPipeline, blurFxDirPipeline, blurFxRadialPipeline, blurFxKawasePipeline, blurFxSpinPipeline,
      blurFxUniformBuffer, blurFxBindGroupLayout,
      blurFxTex: null, blurFxTexView: null, blurFxBindGroupLayer: null, blurFxBindGroupTex: null,
    };
  }

  // Allocate (or reuse) the scene + isolated-layer textures used by the
  // motion-blur passes. Allocation only happens on first use and when the
  // target dimensions change - never per frame - so VRAM stays bounded.
  // Per-precomp offscreen render targets (nested composition → texture), pooled by
  // precomp layer id and reused across frames; reallocated on a size change.
  private precompTexPool = new Map<string, { tex: GPUTexture; view: GPUTextureView; w: number; h: number }>();
  // Scene3D (B95): the isolated depth-buffered mesh pass (engine/scene3dRenderer.ts). Each scene3d layer renders
  // into its own pooled premultiplied texture (own encoder + submit, own buffers, per-device pipelines), then
  // composites through the image bucket like a precomp.
  private scene3d = new Scene3DRenderer();

  // --- Optical-flow retiming (B6b) - OPT-IN (video.retimeInterp==='flow'), OFF by default. Every GPU
  // call is guarded; on ANY failure the pipeline is disabled and the layer falls back to the crisp
  // source frame, so a bad/invalid shader can never break the renderer or existing (mix/off) video. ---
  private flowWarp: { pipeline: GPURenderPipeline; layout: GPUBindGroupLayout; sampler: GPUSampler } | null | undefined = undefined;
  private flowUniformBuf: GPUBuffer | null = null;
  private flowTexPool = new Map<string, { tex: GPUTexture; view: GPUTextureView; w: number; h: number }>();

  private ensureFlowWarp(device: GPUDevice, format: GPUTextureFormat): { pipeline: GPURenderPipeline; layout: GPUBindGroupLayout; sampler: GPUSampler } | null {
    if (this.flowWarp !== undefined) return this.flowWarp; // already built (bundle) or already failed (null)
    try {
      device.pushErrorScope('validation');
      const module = device.createShaderModule({ code: FLOW_WARP_SHADER });
      const layout = device.createBindGroupLayout({
        entries: [
          { binding: 0, visibility: GPUShaderStage.FRAGMENT, sampler: { type: 'filtering' } },
          { binding: 1, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
          { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'float' } },
          { binding: 3, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform', minBindingSize: FLOW_UNIFORM_SIZE } },
        ],
      });
      const pipeline = device.createRenderPipeline({
        layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
        vertex: { module, entryPoint: 'vs' },
        fragment: { module, entryPoint: 'fs', targets: [{ format }] },
        primitive: { topology: 'triangle-list' },
      });
      const sampler = device.createSampler({ magFilter: 'linear', minFilter: 'linear', addressModeU: 'clamp-to-edge', addressModeV: 'clamp-to-edge' });
      this.flowUniformBuf = device.createBuffer({ size: FLOW_UNIFORM_SIZE, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      this.flowWarp = { pipeline, layout, sampler };
      // A WGSL compile/validation error surfaces asynchronously - disable flow on the next frame if so.
      device.popErrorScope().then((err) => { if (err) { console.warn('[flow] shader invalid - disabling optical-flow warp:', err.message); this.flowWarp = null; } }).catch(() => {});
    } catch (e) {
      console.warn('[flow] optical-flow warp unavailable - falling back to crisp frames:', e);
      this.flowWarp = null;
    }
    return this.flowWarp;
  }

  private ensureFlowTexture(gpu: GPUState, id: string, w: number, h: number): GPUTextureView {
    const width = Math.max(1, Math.round(w));
    const height = Math.max(1, Math.round(h));
    const existing = this.flowTexPool.get(id);
    if (existing && existing.w === width && existing.h === height) return existing.view;
    existing?.tex.destroy();
    const tex = gpu.device.createTexture({ size: { width, height }, format: gpu.format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
    const view = tex.createView();
    this.flowTexPool.set(id, { tex, view, w: width, h: height });
    return view;
  }

  // Produce a motion-warped texture for a frame-blended 'flow' video layer, or null to fall back to
  // the crisp frameA. Decodes/uploads frameB into its own cache slot, runs the warp pre-pass in an
  // OWN encoder+submit (so it can't alias the scene pass), and returns the warped view. Fully guarded.
  private tryFlowWarp(device: GPUDevice, gpu: GPUState, format: GPUTextureFormat, layerId: string, video: ResolvedVideo): GPUTextureView | null {
    if (video.sourceFrameB == null || !video.blendMix) return null;
    try {
      const bId = `${layerId}:fbw`;
      if (!this.frameSource) frameScheduler.reportVideoRequirement(bId, video.assetId, video.sourceFrameB, video.playbackRate);
      if (this.videoTex.getCurrentFrameIndex(bId, video.assetId) !== video.sourceFrameB) {
        const bFrame = (this.frameSource ?? frameScheduler).getFrame(video.assetId, video.sourceFrameB);
        if (bFrame) this.videoTex.uploadFrame(bId, video.sourceFrameB, bFrame, video.assetId);
      }
      const texA = this.videoTex.getTexture(layerId);
      const texB = this.videoTex.getTexture(bId);
      const fw = this.ensureFlowWarp(device, format);
      if (!texA || !texB || !fw || !this.flowUniformBuf) return null;
      // Size the warp target to texA's ACTUAL pixel dims - the shader maps uv = pos.xy / dims(texA),
      // so the render-target size must equal the sampled texture size for the identity mapping to hold.
      const warpView = this.ensureFlowTexture(gpu, `${layerId}:warp`, texA.width, texA.height);
      const uni = new Float32Array([video.blendMix, 16, 0, 0]); // t, strength (max flow in texels)
      device.queue.writeBuffer(this.flowUniformBuf, 0, uni);
      const bg = device.createBindGroup({
        layout: fw.layout,
        entries: [
          { binding: 0, resource: fw.sampler },
          { binding: 1, resource: texA.createView() },
          { binding: 2, resource: texB.createView() },
          { binding: 3, resource: { buffer: this.flowUniformBuf } },
        ],
      });
      const enc = device.createCommandEncoder();
      const pass = enc.beginRenderPass({ colorAttachments: [{ view: warpView, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }] });
      pass.setPipeline(fw.pipeline);
      pass.setBindGroup(0, bg);
      pass.draw(3);
      pass.end();
      device.queue.submit([enc.finish()]);
      return warpView;
    } catch {
      return null;
    }
  }

  // Content-layer blend modes (B90). A blended layer draws through a variant of its normal pipeline: same
  // bind group layout + vertex stage, the premultiplied-output twin of its shader (engine/layerBlend.ts),
  // and the blend states of core/effects/blendModes LAYER_BLEND_STEPS (one pipeline per step; multiply is
  // two steps over the same geometry). The multipass composites of an isolated layer (motion blur, layer
  // Blur, track matte) already output premultiplied colour, so their variants reuse the original shader.
  // Built lazily per (class, mode) on this GPUState's device the first time a frame needs it, so frames
  // without a blended layer never compile anything new; a build failure is cached as null and that layer
  // keeps drawing as Normal (a shader problem can never break the renderer).
  private layerBlendPipelines(gpu: GPUState, cls: LayerBlendClass, key: LayerBlendKey): GPURenderPipeline[] | null {
    const cache = gpu.layerBlend ?? (gpu.layerBlend = new Map());
    const id = `${cls}:${key}`;
    const hit = cache.get(id);
    if (hit !== undefined) return hit;
    let made: GPURenderPipeline[] | null = null;
    try {
      const spec = this.layerBlendSpec(gpu, cls);
      if (spec) {
        made = LAYER_BLEND_STEPS[key].map((step) => gpu.device.createRenderPipeline({
          layout: spec.layout,
          vertex: { module: spec.module, entryPoint: 'vs', buffers: spec.buffers },
          fragment: { module: spec.module, entryPoint: 'fs', targets: [{ format: gpu.format, blend: blendStepState(step) }] },
          primitive: { topology: 'triangle-list' },
        }));
      }
    } catch (err) {
      console.warn(`[renderer] ${key} blend variant of the ${cls} pipeline unavailable - the layer draws as Normal`, err);
      made = null;
    }
    cache.set(id, made);
    return made;
  }

  // B90: the offscreen target a blend group is flattened into (+ the layer-over bind group that samples it).
  // Allocated on the first frame with a blend group, reallocated on a size change, on the main device.
  // One per GPUState (screen / offscreen devices).
  private blendGroupTargets = new WeakMap<GPUState, { tex: GPUTexture; view: GPUTextureView; bindGroup: GPUBindGroup; w: number; h: number }>();
  private ensureBlendGroupTarget(gpu: GPUState, w: number, h: number): { tex: GPUTexture; view: GPUTextureView; bindGroup: GPUBindGroup; w: number; h: number } {
    let t = this.blendGroupTargets.get(gpu);
    if (!t || t.w !== w || t.h !== h) {
      t?.tex.destroy();
      const tex = gpu.device.createTexture({ size: { width: w, height: h }, format: gpu.format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING });
      const view = tex.createView();
      const bindGroup = gpu.device.createBindGroup({ layout: gpu.blitBindGroupLayout, entries: [{ binding: 0, resource: gpu.textSampler }, { binding: 1, resource: view }] });
      t = { tex, view, bindGroup, w, h };
      this.blendGroupTargets.set(gpu, t);
    }
    return t;
  }

  /** The pipelines that composite an isolated layer: its blend variant's steps, else the normal one. */
  private compositeSteps(gpu: GPUState, cls: LayerBlendClass, d: { blendKey?: LayerBlendKey }, normal: GPURenderPipeline): GPURenderPipeline[] {
    return (d.blendKey && this.layerBlendPipelines(gpu, cls, d.blendKey)) || [normal];
  }

  private layerBlendSpec(gpu: GPUState, cls: LayerBlendClass): LayerBlendSpec | null {
    const specs = gpu.layerBlendSpecs ?? (gpu.layerBlendSpecs = new Map());
    const known = specs.get(cls);
    if (known !== undefined) return known;
    const device = gpu.device;
    const layoutOf = (bgl: GPUBindGroupLayout): GPUPipelineLayout => device.createPipelineLayout({ bindGroupLayouts: [bgl] });
    const premul = (code: string): GPUShaderModule => device.createShaderModule({ code: premultipliedOutputVariant(code) });
    const plain = (code: string): GPUShaderModule => device.createShaderModule({ code });
    let spec: LayerBlendSpec | null;
    switch (cls) {
      case 'shape': spec = { module: premul(RECT_SHADER), layout: layoutOf(gpu.bindGroupLayout) }; break;
      case 'text': spec = { module: premul(TEXT_SHADER), layout: layoutOf(gpu.textBindGroupLayout) }; break;
      case 'image': spec = { module: premul(IMAGE_SHADER), layout: layoutOf(gpu.imageBindGroupLayout) }; break;
      case 'path': spec = { module: premul(PATH_SHADER), layout: layoutOf(gpu.pathBindGroupLayout), buffers: PATH_VERTEX_BUFFERS }; break;
      case 'blur': spec = { module: plain(BLUR_SHADER), layout: layoutOf(gpu.blurBindGroupLayout) }; break;
      case 'layerOver': spec = { module: plain(BLIT_SHADER), layout: layoutOf(gpu.blitBindGroupLayout) }; break;
      case 'matte': spec = gpu.matteBindGroupLayout ? { module: plain(MATTE_SHADER), layout: layoutOf(gpu.matteBindGroupLayout) } : null; break;
    }
    specs.set(cls, spec);
    return spec;
  }

  private ensurePrecompTexture(gpu: GPUState, id: string, w: number, h: number): GPUTextureView {
    const width = Math.max(1, Math.round(w));
    const height = Math.max(1, Math.round(h));
    const existing = this.precompTexPool.get(id);
    if (existing && existing.w === width && existing.h === height) return existing.view;
    existing?.tex.destroy();
    const tex = gpu.device.createTexture({
      size: { width, height },
      format: gpu.format,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING,
    });
    const view = tex.createView();
    this.precompTexPool.set(id, { tex, view, w: width, h: height });
    return view;
  }

  // Recursively pin text-texture cache keys for nested precomp frames so the LRU
  // cannot evict a texture a sub-composition still needs this frame.
  private pinNestedTextKeys(frame: RenderFrame): void {
    for (const layer of frame.layers) {
      if (layer.layerType === 'text' && layer.text) {
        const key = textCacheKey(layer.text);
        if (key) this.activeTextKeys.add(key);
      } else if (layer.layerType === 'precomp' && layer.precomp?.renderFrame) {
        this.pinNestedTextKeys(layer.precomp.renderFrame);
      }
    }
  }

  private ensureBlurTextures(gpu: GPUState, width: number, height: number): void {
    if (gpu.sceneTex && gpu.layerTex && gpu.blurTexW === width && gpu.blurTexH === height) return;

    gpu.sceneTex?.destroy();
    gpu.layerTex?.destroy();
    gpu.shadowTex?.destroy();
    gpu.glowExtractTex?.destroy();
    gpu.glowBlurTex?.destroy();
    gpu.matteSrcTex?.destroy();

    const usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
    gpu.sceneTex = gpu.device.createTexture({ size: { width, height }, format: gpu.format, usage });
    gpu.layerTex = gpu.device.createTexture({ size: { width, height }, format: gpu.format, usage });
    gpu.shadowTex = gpu.device.createTexture({ size: { width, height }, format: gpu.format, usage });
    gpu.glowExtractTex = gpu.device.createTexture({ size: { width, height }, format: gpu.format, usage });
    gpu.glowBlurTex = gpu.device.createTexture({ size: { width, height }, format: gpu.format, usage });
    gpu.matteSrcTex = gpu.device.createTexture({ size: { width, height }, format: gpu.format, usage });
    gpu.sceneTexView = gpu.sceneTex.createView();
    gpu.layerTexView = gpu.layerTex.createView();
    gpu.shadowTexView = gpu.shadowTex.createView();
    gpu.glowExtractTexView = gpu.glowExtractTex.createView();
    gpu.glowBlurTexView = gpu.glowBlurTex.createView();
    gpu.matteSrcTexView = gpu.matteSrcTex.createView();
    gpu.blurTexW = width;
    gpu.blurTexH = height;

    gpu.blurBindGroup = gpu.device.createBindGroup({
      layout: gpu.blurBindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: gpu.blurUniformBuffer, size: BLUR_UNIFORM_SIZE } },
        { binding: 1, resource: gpu.textSampler },
        { binding: 2, resource: gpu.layerTexView },
      ],
    });
    gpu.blitBindGroup = gpu.device.createBindGroup({
      layout: gpu.blitBindGroupLayout,
      entries: [
        { binding: 0, resource: gpu.textSampler },
        { binding: 1, resource: gpu.sceneTexView },
      ],
    });
    gpu.layerOverBindGroup = gpu.device.createBindGroup({
      layout: gpu.blitBindGroupLayout,
      entries: [
        { binding: 0, resource: gpu.textSampler },
        { binding: 1, resource: gpu.layerTexView },
      ],
    });
    // Track-matte composite (B10d): matted layer = layerTex, matte source = matteSrcTex, flags via the
    // dynamic-offset matte uniform. Rebuilt here so the views stay current on resize.
    gpu.matteBindGroup = (gpu.matteBindGroupLayout && gpu.matteUniformBuffer)
      ? gpu.device.createBindGroup({
        layout: gpu.matteBindGroupLayout,
        entries: [
          { binding: 0, resource: gpu.textSampler },
          { binding: 1, resource: gpu.layerTexView },
          { binding: 2, resource: gpu.matteSrcTexView },
          { binding: 3, resource: { buffer: gpu.matteUniformBuffer, size: MATTE_UNIFORM_SIZE } },
        ],
      })
      : null;

    // H pass reads the isolated layer texture; V pass reads the H result.
    gpu.shadowBindGroupH = gpu.device.createBindGroup({
      layout: gpu.shadowBindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: gpu.shadowUniformBuffer, size: SHADOW_UNIFORM_SIZE } },
        { binding: 1, resource: gpu.textSampler },
        { binding: 2, resource: gpu.layerTexView },
      ],
    });
    gpu.shadowBindGroupV = gpu.device.createBindGroup({
      layout: gpu.shadowBindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: gpu.shadowUniformBuffer, size: SHADOW_UNIFORM_SIZE } },
        { binding: 1, resource: gpu.textSampler },
        { binding: 2, resource: gpu.shadowTexView },
      ],
    });

    // Glow bind groups: extract reads layerTex, H reads extractTex, V reads blurTex.
    gpu.glowBindGroupLayer = gpu.device.createBindGroup({
      layout: gpu.glowBindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: gpu.glowUniformBuffer, size: GLOW_UNIFORM_SIZE } },
        { binding: 1, resource: gpu.textSampler },
        { binding: 2, resource: gpu.layerTexView },
      ],
    });
    gpu.glowBindGroupExtract = gpu.device.createBindGroup({
      layout: gpu.glowBindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: gpu.glowUniformBuffer, size: GLOW_UNIFORM_SIZE } },
        { binding: 1, resource: gpu.textSampler },
        { binding: 2, resource: gpu.glowExtractTexView },
      ],
    });
    gpu.glowBindGroupBlur = gpu.device.createBindGroup({
      layout: gpu.glowBindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: gpu.glowUniformBuffer, size: GLOW_UNIFORM_SIZE } },
        { binding: 1, resource: gpu.textSampler },
        { binding: 2, resource: gpu.glowBlurTexView },
      ],
    });

    // Layer blur effect bind groups: reads layerTex first, then ping-pongs via blurFxTex.
    gpu.blurFxTex?.destroy();
    gpu.blurFxTex = gpu.device.createTexture({ size: { width, height }, format: gpu.format, usage });
    gpu.blurFxTexView = gpu.blurFxTex.createView();
    gpu.blurFxBindGroupLayer = gpu.device.createBindGroup({
      layout: gpu.blurFxBindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: gpu.blurFxUniformBuffer, size: 48 } },
        { binding: 1, resource: gpu.textSampler },
        { binding: 2, resource: gpu.layerTexView },
      ],
    });
    gpu.blurFxBindGroupTex = gpu.device.createBindGroup({
      layout: gpu.blurFxBindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: gpu.blurFxUniformBuffer, size: 48 } },
        { binding: 1, resource: gpu.textSampler },
        { binding: 2, resource: gpu.blurFxTexView },
      ],
    });
  }

  private ensurePathVertexCapacity(gpu: GPUState, vertexCount: number): void {
    if (vertexCount <= gpu.pathVertexCapacity) return;
    let cap = gpu.pathVertexCapacity;
    while (cap < vertexCount) cap *= 2;
    gpu.pathVertexBuffer.destroy();
    gpu.pathVertexBuffer = gpu.device.createBuffer({
      size: PATH_VERTEX_STRIDE * cap,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST,
    });
    gpu.pathVertexCapacity = cap;
  }

  private gpuValidationLogged = 0;

  renderFrame(frame: RenderFrame, target: 'screen' | 'offscreen' = 'screen', presentLatest = false): void {
    if (target === 'screen' && this.deviceLost) return;
    // Scoped to this call: when set (audio-master playback), video layers display
    // the newest decoded frame ≤ their target and drop the rest, rather than
    // requesting the exact frame and holding on a decode miss (framePresentation).
    this.presentLatest = presentLatest;
    // "Disable camera" (screen only): drop the frame's active camera so every layer takes the
    // flat 2D vertex path - the whole M2 3D/MVP path is gated on frame.camera, so this renders
    // exactly as if no camera existed. Export (offscreen) always keeps the camera.
    const f = this.cameraDisabled && target === 'screen' ? { ...frame, camera: undefined } : frame;
    // Capture WebGPU validation errors for the screen render. Without a scope they are
    // "uncaptured" and some drivers escalate them to a lost device (the 2.5D crash). Capturing
    // keeps the device alive and logs the exact message (first few only).
    const dev = target === 'screen' ? this.gpu?.device : undefined;
    dev?.pushErrorScope('validation');
    try {
      this.renderFrameUnsafe(f, target);
    } catch (err) {
      if (target === 'screen') this.handleRenderError(err);
      else throw err;
    } finally {
      this.presentLatest = false;
      if (dev) {
        dev.popErrorScope().then((e) => {
          if (e && this.gpuValidationLogged < 5) {
            this.gpuValidationLogged++;
            console.error('[renderer] WebGPU validation error (captured - not fatal):', e.message);
          }
        }).catch(() => { /* scope stack imbalance under device loss - ignore */ });
      }
    }
  }

  private handleRenderError(err: unknown): void {
    this.renderErrorCount++;
    const reason = err instanceof Error ? err.message : String(err);
    // Repeated synchronous render failures indicate a dead/corrupt device that
    // the async device.lost promise may not have surfaced yet. Treat as loss.
    if (this.renderErrorCount >= 3 && !this.deviceLost) {
      this.deviceLost = true;
      this.ready = false;
      for (const cb of this.deviceLostCallbacks) {
        try { cb(reason); } catch { /* ignore */ }
      }
    }
  }

  private renderFrameUnsafe(frame: RenderFrame, target: 'screen' | 'offscreen' = 'screen', opts?: PrecompRenderOpts): void {
    const gpu = target === 'screen' ? this.gpu : this.offscreenGpu;
    if (!gpu) return;
    const depth = opts?.depth ?? 0;

    const { device, context, pipeline, textPipeline, imagePipeline, bgPipeline, pathPipeline, uniformBuffer, textUniformBuffer, imageUniformBuffer, pathUniformBuffer, bgBindGroup, bindGroupLayout, textBindGroupLayout, imageBindGroupLayout, pathBindGroupLayout, textSampler } = gpu;

    // Upload background uniforms (per-call - a nested precomp frame has its own bg).
    this.uploadBackgroundUniforms(gpu, frame.background);
    // B57: a nested precomp frame whose background has no enabled layer is transparent where nothing is
    // drawn (AE precomps; new precomposes get an empty background). The top level always draws its bg.
    const drawBackground = depth === 0 || frame.background.layers.some((l) => l.enabled);

    // Cached Render Tree bookkeeping runs ONLY at the top level; nested precomp
    // frames re-render fully into their own textures (no dirty-tracking). Text keys
    // are pinned recursively so a sub-composition's text texture can't be evicted.
    if (depth === 0) {
      this.frameClock++;
      this.renderTree.syncFromLayers(frame.layers);
      this.activeTextKeys.clear();
      this.pinNestedTextKeys(frame);
      this.renderTree.markAllClean(this.frameClock);
      // P2a: prune video requirements for layers not drawn last frame BEFORE this frame's video loops
      // (incl. the precomp pre-pass below) re-report them, so prefetch only decodes assets still in use.
      if (!this.frameSource) frameScheduler.frameBoundary();
    }

    // Precomp pre-pass: render each precomp layer's nested composition into its own
    // pooled texture, via a RECURSIVE renderFrameUnsafe with its own encoder+submit
    // (so passes never alias the parent's in-flight scene pass). The resolve step
    // already bounded nesting (renderFrame is null past the cap); a render-depth cap
    // is a second backstop.
    const precompViews = new Map<string, GPUTextureView>();
    if (depth < MAX_PRECOMP_DEPTH) {
      for (const layer of frame.layers) {
        if (layer.layerType === 'precomp' && layer.precomp?.renderFrame) {
          // B101: shatter pieces share their precomp's render (keyed by `pieceOf`): render it once.
          const key = layer.pieceOf ?? layer.id;
          if (precompViews.has(key)) continue;
          const pc = layer.precomp;
          const view = this.ensurePrecompTexture(gpu, key, pc.width, pc.height);
          this.renderFrameUnsafe(pc.renderFrame!, target, {
            depth: depth + 1, targetView: view, targetW: pc.width, targetH: pc.height, clearAlpha: 0,
          });
          precompViews.set(key, view);
        }
      }
      // B57: the nested renders above re-uploaded the SHARED background buffer with their own bg, and
      // this frame's pass is submitted after theirs: restore this frame's background.
      if (precompViews.size > 0) this.uploadBackgroundUniforms(gpu, frame.background);
    }

    // Scene3D pre-pass (B95): render each scene3d layer's resolved scene (camera, lights, draw list) into its
    // pooled texture with the isolated mesh pass (own encoder + submit + buffers, so nothing the main pass
    // uses is touched). The layer then composites through the image bucket like a precomp (premultiplied).
    // A scene with nothing visible (or scene3d unavailable on this device) yields no view: the layer draws
    // nothing. Frames without a scene3d layer never reach the mesh pass.
    const sceneViews = new Map<string, GPUTextureView>();
    // B100: textured surfaces (depth planes): an image asset through the image texture cache, a video layer's frame
    // through the video texture cache under its own key (kept alive by the retain below like a video layer's).
    const sceneVideoKeys = new Set<string>();
    const sceneTextures = (sceneLayerId: string) => (tex: ResolvedScene3DTexture): Scene3DTextureBinding | null => {
      if (tex.kind === 'image') {
        const bitmap = mediaAssetManager.getImageBitmap(tex.assetId);
        if (!bitmap) return null;
        const t = this.getOrCreateImageTexture(gpu, tex.assetId, bitmap, bitmap.width, bitmap.height);
        return t ? { view: t.createView(), rotation: 0 } : null;
      }
      const key = `${sceneLayerId}:s3dtex:${tex.layerId}`;
      sceneVideoKeys.add(key);
      this.syncVideoTexture(key, tex.assetId, tex.sourceFrame, tex.playbackRate);
      const t = this.videoTex.getTexture(key);
      if (!t) return null;
      // Container rotation as for a video layer: export decodes the original coded frame, preview may use the upright proxy.
      const rotation = this.exportMode ? (videoDecoderPool.getMetadata(tex.assetId)?.rotation ?? 0) : videoDecoderPool.getSourceRotation(tex.assetId);
      return { view: t.createView(), rotation };
    };
    for (const layer of frame.layers) {
      if (layer.layerType !== 'scene3d' || !layer.scene3d || sceneViews.has(layer.id)) continue;
      const view = this.scene3d.render(device, gpu.format, layer.id, layer.scene3d, sceneTextures(layer.id));
      if (view) sceneViews.set(layer.id, view);
    }
    // Once per top-level frame (every nested precomp rendered above): free scene textures no longer drawn.
    if (depth === 0) this.scene3d.retainOnly(device, collectScene3DIds(frame));

    const shapeLayers: { index: number; layer: ResolvedLayer }[] = [];
    const textLayers: { index: number; layer: ResolvedLayer }[] = [];
    const videoLayers: { index: number; layer: ResolvedLayer }[] = [];
    const imageLayers: { index: number; layer: ResolvedLayer }[] = [];
    const pathLayers: { index: number; layer: ResolvedLayer }[] = [];
    const patternLayers: { index: number; layer: ResolvedLayer }[] = [];
    const adjustLayers: { index: number; layer: ResolvedLayer }[] = [];

    // Expand procedural grid/tile layers into multiple instances. Each per-layer
    // uniform buffer holds MAX_LAYERS slots, and buckets partition expandedLayers,
    // so the total is HARD-CAPPED at MAX_LAYERS - without this a dense tile pattern
    // (a 10px tile on 1080p = >21,000 instances) overflows writeBuffer/setBindGroup
    // and drops the whole layer to black with a WebGPU validation-error flood.
    const expandedLayers: ResolvedLayer[] = [];
    let clamped = false;
    for (const layer of frame.layers) {
      if (expandedLayers.length >= MAX_LAYERS) { clamped = true; break; }
      if (layer.proceduralLoop?.kind === 'gridArray' && layer.proceduralLoop.grid) {
        const grid = layer.proceduralLoop.grid;
        const totalWidth = grid.gridCols * grid.cellWidth;
        const totalHeight = grid.gridRows * grid.cellHeight;
        const baseX = layer.transform.positionX - totalWidth / 2;
        const baseY = layer.transform.positionY - totalHeight / 2;
        for (const inst of grid.instances) {
          if (expandedLayers.length >= MAX_LAYERS) { clamped = true; break; }
          expandedLayers.push({
            ...layer,
            proceduralLoop: undefined,
            transform: {
              ...layer.transform,
              positionX: baseX + inst.x + grid.cellWidth / 2,
              positionY: baseY + inst.y + grid.cellHeight / 2,
              rotation: layer.transform.rotation + inst.rotation,
              scaleX: layer.transform.scaleX * inst.scaleX,
              scaleY: layer.transform.scaleY * inst.scaleY,
              opacity: layer.transform.opacity * inst.opacity,
            },
          });
        }
      } else if (layer.proceduralLoop?.kind === 'tileScroll' && layer.proceduralLoop.tile) {
        const tile = layer.proceduralLoop.tile;
        const tw = tile.tileWidth * layer.transform.scaleX;
        const th = tile.tileHeight * layer.transform.scaleY;
        const cols = Math.ceil(frame.width / tw) + 2;
        const rows = Math.ceil(frame.height / th) + 2;
        const offsetPx = tile.offsetU * tw;
        const offsetPy = tile.offsetV * th;
        tileLoop:
        for (let r = -1; r < rows; r++) {
          for (let c = -1; c < cols; c++) {
            if (expandedLayers.length >= MAX_LAYERS) { clamped = true; break tileLoop; }
            expandedLayers.push({
              ...layer,
              proceduralLoop: undefined,
              transform: {
                ...layer.transform,
                positionX: c * tw + tw / 2 - offsetPx,
                positionY: r * th + th / 2 - offsetPy,
              },
            });
          }
        }
      } else {
        expandedLayers.push(layer);
      }
    }
    if (clamped && !proceduralClampWarned) {
      proceduralClampWarned = true;
      console.warn(`[renderer] Layer/procedural-instance count exceeded ${MAX_LAYERS} and was clamped. Reduce tile/grid density or split across layers.`);
    }
    // B38 glass: a shape with a glass material gets a synthesized adjustment pass right BELOW it (blur +
    // filters over the composite so far, mixed back inside the shape's outline with the rim bend +
    // highlight; core/effects/glass.ts glassAdjustmentLayer). The shape then draws on top as usual.
    // Frames without glass keep expandedLayers untouched; without the adjustment pipeline glass is inert.
    if (gpu.adjustPipeline && expandedLayers.some((l) => l.glass)) {
      let budget = MAX_LAYERS - expandedLayers.length;
      const withGlass: ResolvedLayer[] = [];
      for (const l of expandedLayers) {
        if (l.glass && budget > 0) {
          const pass = glassAdjustmentLayer(l);
          if (pass) { withGlass.push(pass); budget--; }
        }
        withGlass.push(l);
      }
      expandedLayers.splice(0, expandedLayers.length, ...withGlass);
    }

    for (let i = 0; i < expandedLayers.length; i++) {
      const layer = expandedLayers[i];
      // Adjustment layers (B11b) draw nothing on their own: their effects apply to the accumulated
      // composite BELOW them, via the apply-below pass in the multipass loop (B11b-gpu). No-ops (nothing
      // below / nothing to apply - the pure coverage resolver) are dropped here, so a frame without an
      // active adjustment never leaves the fast path. Without the adjustment pipeline they stay inert.
      if (layer.layerType === 'adjustment') {
        if (layer.adjustment && !layer.adjustment.noOp && gpu.adjustPipeline && gpu.adjustBindGroupLayout) {
          adjustLayers.push({ index: i, layer });
        }
        continue;
      }
      // Beam / lightning (B16): drawn by the isolated fragment-SDF beam pipeline (B16-gpu-render,
      // browser-gated). Until it lands the layer resolves + persists but draws nothing here, keeping
      // frames with no beam byte-identical. `layer.beam` carries the resolved centreline + params.
      if (layer.layerType === 'beam') continue;
      // Scene3D (B95): its scene was rendered by the pre-pass above; the texture composites like an image
      // (transform, opacity, masks, matte, blur / glow / shadow, effect stack, filters, blend mode). No view
      // (nothing visible) = nothing to draw.
      if (layer.layerType === 'scene3d') {
        if (sceneViews.has(layer.id)) imageLayers.push({ index: i, layer });
        continue;
      }
      if (layer.layerType === 'text') {
        // Skip the layer being edited on-canvas - the textarea overlay renders its text.
        // Glyph stamps (animators / mixed styles) carry `<layerId>#g<i>` ids: hide those too.
        // B101: so are a shattered text's pieces (`<layerId>#s<i>`, `<layerId>#g<i>#s<j>`).
        if (this.editingTextLayerId && (layer.id === this.editingTextLayerId || layer.id.startsWith(`${this.editingTextLayerId}#g`) || layer.id.startsWith(`${this.editingTextLayerId}#s`))) continue;
        textLayers.push({ index: i, layer });
      } else if (layer.layerType === 'video') {
        videoLayers.push({ index: i, layer });
      } else if (layer.layerType === 'generativePattern' && gpu.patternPipelines && !(layer.masks && layer.masks.length > 0)) {
        // GPU pattern path (Phase 1.5), used for un-masked patterns. Masked patterns (and the
        // no-pipeline fallback) go through the image bucket, which applies masks + transform.
        patternLayers.push({ index: i, layer });
      } else if (layer.layerType === 'image' || layer.layerType === 'particle' || layer.layerType === 'fieldSampled' || layer.layerType === 'generativePattern' || layer.layerType === 'lottieIcon' || layer.layerType === 'precomp') {
        // A precomp composites like an image: its pre-rendered texture as a
        // transformed, opacity-scaled quad through the image pipeline.
        imageLayers.push({ index: i, layer });
      } else if (layer.shape && layer.shape.renderType === 'polygon') {
        pathLayers.push({ index: i, layer });
      } else if (layer.shape) {
        shapeLayers.push({ index: i, layer });
      }
      // else: an undrawable resolved layer (no recognized payload - e.g. a cloner meta that
      // slipped through, or a future layer type) is SKIPPED, not force-bucketed as a shape.
      // The shape packer dereferences layer.shape, so bucketing a shape-less layer crashed the
      // whole frame (this was the cloner editor-crash).
    }

    if (shapeLayers.length > 0) {
      const bufferData = new ArrayBuffer(SHAPE_UNIFORM_ALIGN * shapeLayers.length);
      for (let i = 0; i < shapeLayers.length; i++) {
        const data = new Float32Array(bufferData, SHAPE_UNIFORM_ALIGN * i, SHAPE_UNIFORM_FLOATS);
        this.fillLayerData(data, shapeLayers[i].layer, frame.width, frame.height);
        writeCard3D(data, SHAPE_MVP_FLAG, SHAPE_MVP_BASE, shapeLayers[i].layer, frame.camera);
        if (shapeLayers[i].layer.cornerPin) {
          // The shape's own box (no star/circle SDF margin): the margin vertices extrapolate through the warp.
          const sl = shapeLayers[i].layer, ss = sl.shape!;
          writeCornerPin(data, SHAPE_MVP_FLAG, SHAPE_MVP_BASE, sl, { cx: 0, cy: 0, w: ss.width * sl.transform.scaleX, h: ss.height * sl.transform.scaleY }, frame.width, frame.height);
        }
      }
      device.queue.writeBuffer(uniformBuffer, 0, bufferData, 0, SHAPE_UNIFORM_ALIGN * shapeLayers.length);
    }

    const textBindGroups: (GPUBindGroup | null)[] = [];
    if (textLayers.length > 0) {
      const textBufData = new ArrayBuffer(UNIFORM_ALIGN * textLayers.length);
      for (let i = 0; i < textLayers.length; i++) {
        const textLayer = textLayers[i].layer;
        const text = textLayer.text;
        if (!text) {
          textBindGroups.push(null);
          continue;
        }

        const rendered = renderTextToCanvas(text);
        if (!rendered) {
          textBindGroups.push(null);
          continue;
        }

        const t = textLayer.transform;
        const data = new Float32Array(textBufData, UNIFORM_ALIGN * i, TEXT_UNIFORM_FLOATS);
        data[0] = frame.width;
        data[1] = frame.height;
        data[2] = t.positionX;
        data[3] = t.positionY;
        data[4] = rendered.width * t.scaleX;
        data[5] = rendered.height * t.scaleY;
        data[6] = t.anchorX;
        data[7] = t.anchorY;
        data[8] = t.rotation * (Math.PI / 180);
        data[9] = t.opacity;
        this.writeMaskUniforms(data, 10, 12, textLayer.masks);
        writeCard3D(data, TEXT_MVP_FLAG, TEXT_MVP_BASE, textLayer, frame.camera);
        // B43: the raster may carry an overhang pad around the measured box; a corner pin maps the BOX
        // (the pad extrapolates through the same warp, like the shape SDF margin).
        writeCornerPin(data, TEXT_MVP_FLAG, TEXT_MVP_BASE, textLayer, { cx: 0, cy: 0, w: (rendered.width - 2 * rendered.padX) * t.scaleX, h: (rendered.height - 2 * rendered.padY) * t.scaleY }, frame.width, frame.height);

        const gpuTexture = this.getOrCreateTextTexture(gpu, rendered.key, rendered.bitmap, rendered.width, rendered.height);
        if (!gpuTexture) {
          textBindGroups.push(null);
          continue;
        }

        const tbg = device.createBindGroup({
          layout: textBindGroupLayout,
          entries: [
            { binding: 0, resource: { buffer: textUniformBuffer, size: TEXT_UNIFORM_SIZE } },
            { binding: 1, resource: textSampler },
            { binding: 2, resource: gpuTexture.createView() },
          ],
        });
        textBindGroups.push(tbg);
      }
      device.queue.writeBuffer(textUniformBuffer, 0, textBufData, 0, UNIFORM_ALIGN * textLayers.length);
    }

    // Free GPU textures for video layers no longer present this frame (the orphan-on-undo/load/
    // precompose/split leak - each orphan is a full-res ~8-33 MB texture). Keep both the layer's key
    // and its frame-blend ':fbw' companion (see tryFlowWarp) so an active blend layer isn't dropped.
    const liveVideoIds = new Set<string>();
    for (const v of videoLayers) { const k = v.layer.pieceOf ?? v.layer.id; liveVideoIds.add(k); liveVideoIds.add(`${k}:fbw`); }
    for (const k of sceneVideoKeys) liveVideoIds.add(k); // B100: video pictures on scene3d surfaces
    this.videoTex.retainOnly(liveVideoIds);

    const videoBindGroups: (GPUBindGroup | null)[] = [];
    const flowWarps = new Map<string, GPUTextureView | null>();
    if (videoLayers.length > 0) {
      const videoBufData = new ArrayBuffer(IMAGE_UNIFORM_ALIGN * videoLayers.length);
      for (let i = 0; i < videoLayers.length; i++) {
        const vidLayer = videoLayers[i].layer;
        const video = vidLayer.video;
        if (!video) {
          videoBindGroups.push(null);
          continue;
        }

        const sourceFrame = video.sourceFrame;
        // B101: shatter pieces share their source draw's decoded frame (one texture, one upload).
        const videoKey = vidLayer.pieceOf ?? vidLayer.id;
        this.syncVideoTexture(videoKey, video.assetId, sourceFrame, video.playbackRate);

        const gpuTexture = this.videoTex.getTexture(videoKey);
        if (!gpuTexture) {
          videoBindGroups.push(null);
          continue;
        }

        const t = vidLayer.transform;
        const data = new Float32Array(videoBufData, IMAGE_UNIFORM_ALIGN * i, IMAGE_UNIFORM_FLOATS);
        data[0] = frame.width;
        data[1] = frame.height;
        data[2] = t.positionX;
        data[3] = t.positionY;
        data[4] = video.sourceWidth * t.scaleX;
        data[5] = video.sourceHeight * t.scaleY;
        data[6] = t.anchorX;
        data[7] = t.anchorY;
        data[8] = t.rotation * (Math.PI / 180);
        data[9] = t.opacity;
        // Filters are identity for video unless the layer has some (B91), EXCEPT gamma: the shader computes
        // 1/max(gamma,0.01), so a zeroed gamma slot yields pow(color, 100) -> near-black. Write the
        // identity (1) to keep video color untouched.
        data[14] = 1;
        if (video.filters) {
          data[10] = video.filters.brightness;
          data[11] = video.filters.contrast;
          data[12] = video.filters.saturation;
          data[13] = video.filters.exposure;
          data[14] = video.filters.gamma;
        }
        // B91: the footage's own effect stack (warp / spatial / colour slots), absent = effectCount 0 as before.
        if (video.effects && video.effects.length > 0) {
          this.writeEffectSlots(data, video.effects);
          data[IMAGE_EFFECTTIME_FLOAT] = frame.frameNumber;
        }
        this.writeMaskUniforms(data, 15, 28, vidLayer.masks);
        writeRefineEdge(data, vidLayer);
        writeCard3D(data, IMAGE_MVP_FLAG, IMAGE_MVP_BASE, vidLayer, frame.camera);
        writeCornerPin(data, IMAGE_MVP_FLAG, IMAGE_MVP_BASE, vidLayer, { cx: 0, cy: 0, w: data[4], h: data[5] }, frame.width, frame.height);
        // Container rotation applied in-shader (replaces the per-frame CPU rotate). EXPORT decodes the
        // ORIGINAL coded frame (never the upright __proxy), so it reads the original rotation; PREVIEW
        // reads the proxy-aware rotation (0 when the upright __proxy is serving this asset).
        data[IMAGE_SRCROT_FLOAT] = this.exportMode
          ? (videoDecoderPool.getMetadata(video.assetId)?.rotation ?? 0)
          : videoDecoderPool.getSourceRotation(video.assetId);

        // Optical-flow retiming (B6b, opt-in): when this layer is frame-blending with interp:'flow',
        // try to build a motion-compensated warp texture for the frame pair. Any failure (or the shader
        // being invalid in this browser) returns null → we fall back to the crisp source frame.
        let vidTexView = gpuTexture.createView();
        if (video.interp === 'flow' && video.sourceFrameB != null && video.blendMix) {
          // B101: shatter pieces of one clip warp once per frame (same key, same frame pair).
          let warped = flowWarps.get(videoKey);
          if (warped === undefined) { warped = this.tryFlowWarp(device, gpu, gpu.format, videoKey, video); flowWarps.set(videoKey, warped); }
          if (warped) vidTexView = warped;
        }

        const vbg = device.createBindGroup({
          layout: imageBindGroupLayout,
          entries: [
            { binding: 0, resource: { buffer: imageUniformBuffer, size: IMAGE_UNIFORM_SIZE } },
            { binding: 1, resource: textSampler },
            { binding: 2, resource: vidTexView },
          ],
        });
        videoBindGroups.push(vbg);
      }
      device.queue.writeBuffer(imageUniformBuffer, 0, videoBufData, 0, IMAGE_UNIFORM_ALIGN * videoLayers.length);
    }

    // Image layers - use imagePipeline with filter uniforms
    const imageBindGroups: (GPUBindGroup | null)[] = [];
    if (imageLayers.length > 0) {
      const imageBufData = new ArrayBuffer(IMAGE_UNIFORM_ALIGN * imageLayers.length);
      for (let i = 0; i < imageLayers.length; i++) {
        const imgLayer = imageLayers[i].layer;

        let bitmap: ImageBitmap | OffscreenCanvas | null = null;
        let sourceWidth = 0;
        let sourceHeight = 0;
        let textureKey = '';
        let precompView: GPUTextureView | null = null; // set for precomp + scene3d layers (pre-rendered premultiplied texture)
        const imgFilters = { brightness: 0, contrast: 0, saturation: 0, exposure: 0, gamma: 1 };
        let imgEffects: ResolvedEffect[] = [];
        const imgCC = {
          lift: { r: 0, g: 0, b: 0, intensity: 0, luminance: 0 },
          gamma: { r: 0, g: 0, b: 0, intensity: 0, luminance: 0 },
          gain: { r: 0, g: 0, b: 0, intensity: 0, luminance: 0 },
        };

        if (imgLayer.layerType === 'particle' && imgLayer.particle) {
          const pCanvas = particleRenderer.renderParticleLayer(
            imgLayer.id,
            imgLayer.particle.emitterConfigJSON,
            imgLayer.particle.seed,
            imgLayer.particle.localFrame,
            frame.width,
            frame.height,
          );
          if (!pCanvas) {
            imageBindGroups.push(null);
            continue;
          }
          bitmap = pCanvas;
          sourceWidth = frame.width;
          sourceHeight = frame.height;
          textureKey = `__particle_${imgLayer.id}`;
        } else if (imgLayer.layerType === 'fieldSampled' && imgLayer.fieldSampled) {
          const fs = imgLayer.fieldSampled;
          // Render at the field's OWN sample size; the image quad then sizes to fw×fh × transform
          // scale (same as generativePattern), instead of always filling the whole composition.
          const fw = Math.max(2, Math.round(fs.canvasWidth || frame.width));
          const fh = Math.max(2, Math.round(fs.canvasHeight || frame.height));
          const fsCanvas = fieldSampledRenderer.renderFieldLayer(
            imgLayer.id,
            fs.configJSON,
            fs.localFrame,
            frame.frameRate ?? 30,
            fw,
            fh,
          );
          if (!fsCanvas) {
            imageBindGroups.push(null);
            continue;
          }
          bitmap = fsCanvas;
          sourceWidth = fw;
          sourceHeight = fh;
          textureKey = `__fieldSampled_${imgLayer.id}_${fw}x${fh}`;
        } else if (imgLayer.layerType === 'generativePattern' && imgLayer.generativePattern) {
          const gp = imgLayer.generativePattern;
          const pw = Math.max(2, Math.round(gp.width)), ph = Math.max(2, Math.round(gp.height));
          const patCanvas = patternRenderer.renderPatternLayer(imgLayer.id, gp.configJSON, gp.localFrame, frame.frameRate ?? 30, pw, ph, { scale: gp.scale, rotation: gp.rotation, warp: gp.warp, contrast: gp.contrast });
          if (!patCanvas) {
            imageBindGroups.push(null);
            continue;
          }
          bitmap = patCanvas;
          sourceWidth = pw;   // bounded texture → the image quad sizes to width×height × transform scale
          sourceHeight = ph;
          // STABLE per-layer key (re-uploaded in place each frame, like particles). Embedding localFrame
          // minted a brand-new GPUTexture every frame into the unbounded imageTextures map -> VRAM growth
          // -> device loss during pattern playback. A size change is handled by getOrCreateImageTexture.
          textureKey = `__pattern_${imgLayer.id}`;
        } else if (imgLayer.layerType === 'lottieIcon' && imgLayer.lottieIcon) {
          const lottieCanvas = lottieRendererEngine.renderLottieFrame(imgLayer.id, imgLayer.lottieIcon);
          if (!lottieCanvas) {
            imageBindGroups.push(null);
            continue;
          }
          bitmap = lottieCanvas;
          sourceWidth = imgLayer.lottieIcon.sourceWidth || lottieCanvas.width;
          sourceHeight = imgLayer.lottieIcon.sourceHeight || lottieCanvas.height;
          // STABLE per-layer key (re-uploaded in place each frame). localFrame+color in the key minted a
          // new GPUTexture every frame into the unbounded map -> VRAM growth -> device loss.
          textureKey = `__lottie_${imgLayer.id}`;
        } else if (imgLayer.layerType === 'precomp') {
          const view = precompViews.get(imgLayer.pieceOf ?? imgLayer.id);
          if (!view || !imgLayer.precomp) {
            imageBindGroups.push(null);
            continue;
          }
          precompView = view;
          sourceWidth = imgLayer.precomp.width;
          sourceHeight = imgLayer.precomp.height;
          // filters / CC stay identity; B57: the precomp's own effect stack (if any) runs on its texture
          // (warp / spatial / colour slots), so nothing behind the layer is touched.
          if (imgLayer.precomp.effects) imgEffects = imgLayer.precomp.effects;
        } else if (imgLayer.layerType === 'scene3d') {
          // B95: the mesh pass's premultiplied texture (comp-sized), plus the layer's own filters + effect stack.
          const view = sceneViews.get(imgLayer.id);
          if (!view || !imgLayer.scene3d) {
            imageBindGroups.push(null);
            continue;
          }
          precompView = view;
          sourceWidth = imgLayer.scene3d.width;
          sourceHeight = imgLayer.scene3d.height;
          if (imgLayer.scene3d.filters) Object.assign(imgFilters, imgLayer.scene3d.filters);
          if (imgLayer.scene3d.effects) imgEffects = imgLayer.scene3d.effects;
        } else {
          const img = imgLayer.image;
          if (!img) {
            imageBindGroups.push(null);
            continue;
          }
          bitmap = mediaAssetManager.getImageBitmap(img.assetId);
          if (!bitmap) {
            imageBindGroups.push(null);
            continue;
          }
          sourceWidth = img.sourceWidth;
          sourceHeight = img.sourceHeight;
          textureKey = img.assetId;
          Object.assign(imgFilters, img.filters);
          Object.assign(imgCC.lift, img.colorCorrection.lift);
          Object.assign(imgCC.gamma, img.colorCorrection.gamma);
          Object.assign(imgCC.gain, img.colorCorrection.gain);
          imgEffects = img.effects;
        }

        const t = imgLayer.transform;
        const data = new Float32Array(imageBufData, IMAGE_UNIFORM_ALIGN * i, IMAGE_UNIFORM_FLOATS);
        data[0] = frame.width;
        data[1] = frame.height;
        data[2] = t.positionX;
        data[3] = t.positionY;
        data[4] = sourceWidth * t.scaleX;
        data[5] = sourceHeight * t.scaleY;
        data[6] = t.anchorX;
        data[7] = t.anchorY;
        data[8] = t.rotation * (Math.PI / 180);
        data[9] = t.opacity;
        data[10] = imgFilters.brightness;
        data[11] = imgFilters.contrast;
        data[12] = imgFilters.saturation;
        data[13] = imgFilters.exposure;
        data[14] = imgFilters.gamma;
        // data[15] = maskCount (written by writeMaskUniforms)
        data[16] = imgCC.lift.r;
        data[17] = imgCC.lift.g;
        data[18] = imgCC.lift.b;
        data[19] = imgCC.lift.intensity;
        data[20] = imgCC.gamma.r;
        data[21] = imgCC.gamma.g;
        data[22] = imgCC.gamma.b;
        data[23] = imgCC.gamma.intensity;
        data[24] = imgCC.gain.r;
        data[25] = imgCC.gain.g;
        data[26] = imgCC.gain.b;
        data[27] = imgCC.gain.intensity;

        this.writeMaskUniforms(data, 15, 28, imgLayer.masks);
        writeRefineEdge(data, imgLayer);
        this.writeEffectSlots(data, imgEffects);
        data[IMAGE_EFFECTTIME_FLOAT] = frame.frameNumber; // seeds procedural/noise effects
        writeCard3D(data, IMAGE_MVP_FLAG, IMAGE_MVP_BASE, imgLayer, frame.camera);
        writeCornerPin(data, IMAGE_MVP_FLAG, IMAGE_MVP_BASE, imgLayer, { cx: 0, cy: 0, w: data[4], h: data[5] }, frame.width, frame.height);

        let textureView: GPUTextureView | null;
        if (precompView) {
          textureView = precompView;
          data[IMAGE_SRCPREMUL_FLOAT] = 1;
        } else {
          const gpuTexture = bitmap ? this.getOrCreateImageTexture(gpu, textureKey, bitmap, sourceWidth, sourceHeight) : null;
          textureView = gpuTexture?.createView() ?? null;
        }
        if (!textureView) {
          imageBindGroups.push(null);
          continue;
        }

        const ibg = device.createBindGroup({
          layout: imageBindGroupLayout,
          entries: [
            { binding: 0, resource: { buffer: imageUniformBuffer, size: IMAGE_UNIFORM_SIZE } },
            { binding: 1, resource: textSampler },
            { binding: 2, resource: textureView },
          ],
        });
        imageBindGroups.push(ibg);
      }
      device.queue.writeBuffer(imageUniformBuffer, IMAGE_UNIFORM_ALIGN * videoLayers.length, imageBufData, 0, IMAGE_UNIFORM_ALIGN * imageLayers.length);
    }

    // Adjustment layers (B11b-gpu): their image-uniform slots follow the video + image ones. The plan
    // (core/effects/adjustmentComposite) is one apply+mix slot, or - when the layer Blur / Glow run
    // (gated by the effects-preview switch like every layer's) - an apply-only slot (effects + filters)
    // plus a mix-only slot (masks + opacity). The draw itself happens in the multipass loop.
    type AdjustDraw = { plan: AdjustmentPassPlan; slotA: number; slotB: number };
    const adjustByIndex = new Map<number, AdjustDraw>();
    if (adjustLayers.length > 0) {
      const fxOn = !this.effectsPreviewDisabled;
      const firstSlot = videoLayers.length + imageLayers.length;
      const adjBufData = new ArrayBuffer(IMAGE_UNIFORM_ALIGN * adjustLayers.length * 2);
      let used = 0;
      for (const { index, layer } of adjustLayers) {
        const adj = layer.adjustment!;
        const plan = planAdjustmentPasses({ blur: fxOn && !!layer.blur, glow: fxOn && !!layer.glow });
        const hasStack = adj.effects.length > 0 || !isIdentityFilters(adj.filters);
        if (!hasStack && !plan.split) continue; // only a Blur / Glow, and effects preview is off
        if (firstSlot + used + plan.slots > MAX_LAYERS) {
          if (!adjustSlotsWarned) { adjustSlotsWarned = true; console.warn(`[renderer] Too many image + adjustment layers for ${MAX_LAYERS} uniform slots; extra adjustment layers are skipped.`); }
          continue;
        }
        const slotA = firstSlot + used;
        const modes = plan.split ? [ADJUST_MODE.applyOnly, ADJUST_MODE.mixOnly] : [ADJUST_MODE.applyMix];
        for (const mode of modes) {
          this.fillAdjustmentData(new Float32Array(adjBufData, IMAGE_UNIFORM_ALIGN * used, IMAGE_UNIFORM_FLOATS), layer, frame, mode);
          used++;
        }
        adjustByIndex.set(index, { plan, slotA, slotB: plan.split ? slotA + 1 : slotA });
      }
      if (used > 0) device.queue.writeBuffer(imageUniformBuffer, IMAGE_UNIFORM_ALIGN * firstSlot, adjBufData, 0, IMAGE_UNIFORM_ALIGN * used);
    }

    // Path layers - tessellate vector geometry into a shared vertex buffer
    const pathRanges: { first: number; count: number }[] = [];
    if (pathLayers.length > 0) {
      const merged: number[] = [];
      let vertexOffset = 0;
      const pathBufData = new ArrayBuffer(PATH_UNIFORM_ALIGN * pathLayers.length);
      for (let i = 0; i < pathLayers.length; i++) {
        const layer = pathLayers[i].layer;
        const s = layer.shape!;
        const gradFill = !!s.fill && s.fill.kind === 1 && s.fill.layers.length > 0;
        const tess = tessellatePathCached(layer.id, {
          vertices: s.vertices,
          closed: s.closed,
          fillColor: s.fillColor,
          strokeColor: s.strokeColor,
          strokeWidth: s.strokeWidth,
          lineCap: s.lineCap,
          lineJoin: s.lineJoin,
          holes: s.holes, // M17 glyph counters
          dashArray: s.dashArray, // B8c dashed stroke
          dashOffset: s.dashOffset,
          strokeFill: s.stroke, // B8e gradient stroke (baked per-vertex when it's a gradient)
          fillGradient: gradFill, // B63 gradient fill (shaded per pixel from the uniform below)
        });

        pathRanges.push({ first: vertexOffset, count: tess.vertexCount });
        for (let j = 0; j < tess.data.length; j++) merged.push(tess.data[j]);
        vertexOffset += tess.vertexCount;

        const t = layer.transform;
        const u = new Float32Array(pathBufData, PATH_UNIFORM_ALIGN * i, PATH_UNIFORM_FLOATS);
        u[0] = frame.width;
        u[1] = frame.height;
        u[2] = t.positionX;
        u[3] = t.positionY;
        u[4] = t.anchorX;
        u[5] = t.anchorY;
        u[6] = t.scaleX;
        u[7] = t.scaleY;
        u[8] = t.rotation * (Math.PI / 180);
        u[9] = t.opacity;
        this.writeMaskUniforms(u, 10, 12, layer.masks);
        writeCard3D(u, PATH_MVP_FLAG, PATH_MVP_BASE, layer, frame.camera);
        if (gradFill) {
          // B63: the fill's box (layer px) + its comp-px size, and the fill descriptor.
          let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
          for (let k = 0; k < tess.data.length; k += PATH_FLOATS_PER_VERTEX) {
            if (tess.data[k + 2] > -0.5) continue; // fill vertices only (the stroke may overhang)
            const x = tess.data[k], y = tess.data[k + 1];
            if (x < bx0) bx0 = x;
            if (x > bx1) bx1 = x;
            if (y < by0) by0 = y;
            if (y > by1) by1 = y;
          }
          if (bx0 <= bx1) {
            u[128] = bx0; u[129] = by0; u[130] = bx1 - bx0; u[131] = by1 - by0;
            u[132] = (bx1 - bx0) * Math.abs(t.scaleX); u[133] = (by1 - by0) * Math.abs(t.scaleY);
          }
          this.packFill(u, 0, s.fill!, PATH_FILL_LAYOUT);
        }
        if (layer.cornerPin && s.vertices.length > 0) {
          // Path shapes pin their (scaled) vertex bounds.
          let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
          for (const v of s.vertices) { x0 = Math.min(x0, v.position[0]); x1 = Math.max(x1, v.position[0]); y0 = Math.min(y0, v.position[1]); y1 = Math.max(y1, v.position[1]); }
          const sx = t.scaleX, sy = t.scaleY;
          writeCornerPin(u, PATH_MVP_FLAG, PATH_MVP_BASE, layer, { cx: ((x0 + x1) / 2) * sx, cy: ((y0 + y1) / 2) * sy, w: (x1 - x0) * Math.abs(sx), h: (y1 - y0) * Math.abs(sy) }, frame.width, frame.height);
        }
      }

      if (merged.length > 0) {
        const totalVerts = merged.length / PATH_FLOATS_PER_VERTEX;
        this.ensurePathVertexCapacity(gpu, totalVerts);
        device.queue.writeBuffer(gpu.pathVertexBuffer, 0, new Float32Array(merged));
      }
      device.queue.writeBuffer(pathUniformBuffer, 0, pathBufData, 0, PATH_UNIFORM_ALIGN * pathLayers.length);
    }

    const shapeBindGroup = device.createBindGroup({
      layout: bindGroupLayout,
      entries: [{
        binding: 0,
        resource: { buffer: uniformBuffer, size: SHAPE_UNIFORM_SIZE },
      }],
    });

    const pathBindGroup = pathLayers.length > 0
      ? device.createBindGroup({
          layout: pathBindGroupLayout,
          entries: [{
            binding: 0,
            resource: { buffer: pathUniformBuffer, size: PATH_UNIFORM_SIZE },
          }],
        })
      : null;

    // Procedural pattern layers (Phase 1.5, GPU). Fill one uniform slot each; the fragment generates
    // the pattern per-pixel at full res. Float layout MUST match PATTERN_SHADER's PatternU struct.
    let patternBindGroup: GPUBindGroup | null = null;
    if (patternLayers.length > 0 && gpu.patternUniformBuffer && gpu.patternBindGroupLayout) {
      const patBuf = new ArrayBuffer(PATTERN_UNIFORM_ALIGN * patternLayers.length);
      for (let pi = 0; pi < patternLayers.length; pi++) {
        const pl = patternLayers[pi].layer;
        const gp = pl.generativePattern;
        if (!gp) continue;
        const cfg = parsePatternConfig(gp.configJSON);
        const t = pl.transform;
        const d = new Float32Array(patBuf, PATTERN_UNIFORM_ALIGN * pi, PATTERN_UNIFORM_FLOATS);
        d[0] = frame.width; d[1] = frame.height;
        d[2] = t.positionX; d[3] = t.positionY;
        d[4] = gp.width * t.scaleX; d[5] = gp.height * t.scaleY; // bounded to the layer's width×height
        d[6] = t.anchorX; d[7] = t.anchorY;
        d[8] = t.rotation * (Math.PI / 180); d[9] = t.opacity;
        d[10] = gp.localFrame / (frame.frameRate ?? 30);
        d[11] = PATTERN_TYPE[cfg.type];
        d[12] = gp.scale; d[13] = cfg.speed; d[14] = gp.rotation; d[15] = cfg.complexity; // knobs are keyframed
        if (cfg.type === 'blobField') {
          // B58: blob count rides on complexity; seed / floor / lumps / softness / billow in the spare floats.
          const bp = resolveBlobParams(cfg);
          d[15] = bp.count; d[21] = bp.seed; d[22] = bp.floor; d[23] = bp.lumps; d[57] = bp.softness; d[58] = bp.billow;
        }
        d[16] = gp.warp; d[17] = gp.contrast; d[18] = cfg.paletteMode === 'smooth' ? 1 : 0;
        d[20] = PATTERN_BLEND_INDEX[pl.blendMode] ?? 0; // blend-with-below mode
        const stops = cfg.palette.slice(0, PATTERN_MAX_STOPS);
        d[19] = stops.length;
        for (let si = 0; si < stops.length; si++) {
          const o = 24 + si * 4;
          d[o] = stops[si].color[0]; d[o + 1] = stops[si].color[1]; d[o + 2] = stops[si].color[2]; d[o + 3] = stops[si].pos;
        }
        writeCard3D(d, PATTERN_MVP_FLAG, PATTERN_MVP_BASE, pl, frame.camera);
      }
      device.queue.writeBuffer(gpu.patternUniformBuffer, 0, patBuf);
      patternBindGroup = device.createBindGroup({
        layout: gpu.patternBindGroupLayout,
        entries: [{ binding: 0, resource: { buffer: gpu.patternUniformBuffer, size: PATTERN_UNIFORM_SIZE } }],
      });
    }

    // Build an ordered list of draw calls. Each entry carries its layer's
    // motion-blur descriptor (if any) so the render path below can decide
    // between the single-pass fast path and the per-layer blur path. Bind
    // groups and dynamic offsets are identical regardless of the target pass.
    // `adjust` (B11b-gpu) marks an adjustment layer's apply-below pass (its fn is unused; its blurFx /
    // glow are the adjustment's own Blur / Glow, run over the effected composite).
    // B90: a layer in a rendered blend mode (add / screen / multiply) also carries `blendKey` + `direct`:
    // `fn` always draws it NORMALLY (used to isolate the layer into a texture: effects, matte passes),
    // `direct` draws it blended straight onto the scene, and the multipass composites of an isolated
    // layer pick the matching blend variant from `blendKey`. Normal layers have neither (unchanged path).
    type Draw = { blur?: ResolvedLayer['motionBlur']; shadow?: ResolvedLayer['shadow']; glow?: ResolvedLayer['glow']; blurFx?: ResolvedLayer['blur']; is3D?: boolean; depth?: number; layerId?: string; matte?: ResolvedLayer['matte']; consumedAsMatte?: boolean; adjust?: AdjustDraw; blendKey?: LayerBlendKey; direct?: (p: GPURenderPassEncoder) => void; blendGroup?: string; fn: (p: GPURenderPassEncoder) => void };
    const draws: Draw[] = [];
    {
      let shapeIdx = 0, textIdx = 0, videoIdx = 0, imageIdx = 0, pathIdx = 0, patternIdx = 0;
      // Iterate expandedLayers (NOT frame.layers): bucket `index` values refer to
      // expandedLayers positions, and procedural loops make expandedLayers longer
      // than frame.layers. Bounding by frame.layers.length would silently drop
      // every expanded copy past the original layer count (incl. looped video).
      for (let i = 0; i < expandedLayers.length; i++) {
        const fx = !this.effectsPreviewDisabled;
        const blur = fx ? expandedLayers[i].motionBlur : undefined;
        const shadow = fx ? expandedLayers[i].shadow : undefined;
        const glow = fx ? expandedLayers[i].glow : undefined;
        const blurFx = fx ? expandedLayers[i].blur : undefined;
        // 2.5D (M2): tag this iteration's draw(s) with depth so the composite order can painter-sort.
        const drawStart = draws.length;
        const rl3d = expandedLayers[i];
        const is3DLayer = !!rl3d.is3D;
        // B81: a card decal (sortWithParent) sorts at its card's depth, so it stays glued on top of its card.
        const layerDepth = is3DLayer && frame.camera && rl3d.worldMatrix ? cameraSpaceDepth(frame.camera, rl3d.sortMatrix ?? rl3d.worldMatrix) : 0;
        // 2.5D DOF: a 3D layer off the camera's focus plane gets a camera depth-of-field blur,
        // synthesized as a per-layer gaussian from the circle-of-confusion radius and pushed
        // through the existing blur pipeline. Only when the layer has no blur of its own. The
        // blur is per-layer-uniform (one CoC from the card's depth) - the 2.5D painter model has
        // no intra-layer depth, so this is the correct approximation.
        let dofBlurFx: ResolvedLayer['blur'] | undefined;
        if (fx && is3DLayer && frame.camera?.dof && rl3d.worldMatrix) {
          const r = cocRadius(Math.abs(layerDepth), frame.camera.dof.focusDistance, frame.camera.dof.aperture, frame.camera.zoom, frame.camera.dof.blurLevel);
          if (r > 0.5) dofBlurFx = { type: 'gaussian', radius: r, angle: 0, centerX: 0.5, centerY: 0.5, strength: 1, passes: 1 };
        }
        // B90: push a content draw. `record` issues the draw with a given pipeline; the normal pipeline
        // goes in `fn` exactly as before, the mode's blend-variant steps (if the layer is blended and they
        // built) in `direct`.
        const blendKey = layerBlendKey(rl3d.blendMode);
        const pushDraw = (normal: GPURenderPipeline, cls: LayerBlendClass, record: (p: GPURenderPassEncoder, pl: GPURenderPipeline) => void): void => {
          const d: Draw = { blur, shadow, glow, blurFx, fn: (p) => record(p, normal) };
          if (blendKey) {
            // A pen path / glyph stamps are flattened first (a blend group, see the multipass loop); every
            // other class is one quad that cannot overlap itself, so it blends directly.
            // B101: a shattered layer's pieces can overlap once they fly: flattened as one group too.
            const glyph = cls === 'text' ? rl3d.id.indexOf('#g') : -1;
            const groupId = cls === 'path' ? rl3d.id : glyph > 0 ? rl3d.id.slice(0, glyph) : rl3d.pieceOf ?? null;
            if (groupId) {
              d.blendKey = blendKey;
              d.blendGroup = groupId;
            } else {
              const steps = this.layerBlendPipelines(gpu, cls, blendKey);
              if (steps) {
                d.blendKey = blendKey;
                d.direct = (p) => { for (const pl of steps) record(p, pl); };
              }
            }
          }
          draws.push(d);
        };
        const adjustDraw = adjustByIndex.get(i);
        if (adjustDraw) {
          // Full-frame 2D pass: pins the painter order, never matted, no motion blur / shadow / DOF.
          draws.push({ adjust: adjustDraw, blurFx: adjustDraw.plan.blur ? rl3d.blur : undefined, glow: adjustDraw.plan.glow ? rl3d.glow : undefined, layerId: rl3d.id, fn: () => {} });
          continue;
        }
        if (shapeIdx < shapeLayers.length && shapeLayers[shapeIdx].index === i) {
          const slot = shapeIdx;
          pushDraw(pipeline, 'shape', (p, pl) => {
            p.setPipeline(pl);
            p.setBindGroup(0, shapeBindGroup, [SHAPE_UNIFORM_ALIGN * slot]);
            p.draw(6);
          });
          shapeIdx++;
        } else if (pathIdx < pathLayers.length && pathLayers[pathIdx].index === i) {
          const range = pathRanges[pathIdx];
          const slot = pathIdx;
          if (pathBindGroup && range && range.count > 0) {
            const pbg = pathBindGroup;
            pushDraw(pathPipeline, 'path', (p, pl) => {
              p.setPipeline(pl);
              p.setVertexBuffer(0, gpu.pathVertexBuffer);
              p.setBindGroup(0, pbg, [PATH_UNIFORM_ALIGN * slot]);
              p.draw(range.count, 1, range.first);
            });
          }
          pathIdx++;
        } else if (patternIdx < patternLayers.length && patternLayers[patternIdx].index === i) {
          const slot = patternIdx;
          if (patternBindGroup && gpu.patternPipelines) {
            const blendKey = PATTERN_BLEND_KEY[PATTERN_BLEND_INDEX[patternLayers[patternIdx].layer.blendMode] ?? 0];
            const ppl = gpu.patternPipelines[blendKey], pbg = patternBindGroup;
            draws.push({ blur, shadow, glow, blurFx, fn: (p) => {
              p.setPipeline(ppl);
              p.setBindGroup(0, pbg, [PATTERN_UNIFORM_ALIGN * slot]);
              p.draw(6);
            } });
          }
          patternIdx++;
        } else if (textIdx < textLayers.length && textLayers[textIdx].index === i) {
          const bindGroup = textBindGroups[textIdx];
          const slot = textIdx;
          if (bindGroup) {
            pushDraw(textPipeline, 'text', (p, pl) => {
              p.setPipeline(pl);
              p.setBindGroup(0, bindGroup, [UNIFORM_ALIGN * slot]);
              p.draw(6);
            });
          }
          textIdx++;
        } else if (videoIdx < videoLayers.length && videoLayers[videoIdx].index === i) {
          const bindGroup = videoBindGroups[videoIdx];
          const slot = videoIdx;
          if (bindGroup) {
            pushDraw(imagePipeline, 'image', (p, pl) => {
              p.setPipeline(pl);
              p.setBindGroup(0, bindGroup, [IMAGE_UNIFORM_ALIGN * slot]);
              p.draw(6);
            });
          }
          videoIdx++;
        } else if (imageIdx < imageLayers.length && imageLayers[imageIdx].index === i) {
          // Image, particle, field-sampled, lottie, CPU / masked generative pattern and precomp layers.
          const bindGroup = imageBindGroups[imageIdx];
          const slot = videoLayers.length + imageIdx;
          if (bindGroup) {
            pushDraw(imagePipeline, 'image', (p, pl) => {
              p.setPipeline(pl);
              p.setBindGroup(0, bindGroup, [IMAGE_UNIFORM_ALIGN * slot]);
              p.draw(6);
            });
          }
          imageIdx++;
        }
        for (let k = drawStart; k < draws.length; k++) {
          draws[k].is3D = is3DLayer;
          draws[k].depth = layerDepth;
          // Track matte (B10d): carry the pairing metadata so the compositor can matte this draw (or skip
          // it when it is consumed AS a matte source).
          draws[k].layerId = expandedLayers[i].id;
          draws[k].matte = expandedLayers[i].matte;
          draws[k].consumedAsMatte = expandedLayers[i].consumedAsMatte;
          if (dofBlurFx && !draws[k].blurFx) draws[k].blurFx = dofBlurFx; // camera depth of field
        }
      }
    }

    // 2.5D (M2): painter's z-sort - runs of 3D layers composite far→near while 2D layers pin the
    // order (AE Classic-3D model). Gated on an actual 3D layer + active camera, so all-2D comps
    // keep the exact original draw order (byte-identical). Sort is stable for equal depths.
    if (frame.camera && draws.some((d) => d.is3D)) {
      const order = painterOrder(draws.map((d) => ({ is3D: !!d.is3D, depth: d.depth ?? 0 })));
      const sorted = order.map((k) => draws[k]);
      draws.length = 0;
      for (const d of sorted) draws.push(d);
    }

    // Track matte (B65): a layer used AS a matte never draws on its own (After Effects turns the matte layer's
    // video off), also on frames where the layer it mattes is not on screen. Before, a comp-long matte shape
    // showed up as a plain shape outside the matted clip's time range. Only when the composite pipeline built:
    // without it, matted / source layers still degrade to drawing normally.
    if (gpu.matteCompositePipeline && gpu.matteBindGroupLayout && gpu.matteUniformBuffer && draws.some((d) => d.consumedAsMatte)) {
      const liveSources = new Set<string>();
      for (const d of draws) if (d.matte && !d.consumedAsMatte) liveSources.add(d.matte.sourceId);
      for (let k = draws.length - 1; k >= 0; k--) {
        const d = draws[k];
        if (d.consumedAsMatte && !(d.layerId && liveSources.has(d.layerId))) draws.splice(k, 1);
      }
    }

    const blurDraws = draws.filter((d) => d.blur);
    const shadowDraws = draws.filter((d) => d.shadow);
    const glowDraws = draws.filter((d) => d.glow);
    const blurFxDraws = draws.filter((d) => d.blurFx);
    const hasBlur = this.motionBlurSamples > 1 && blurDraws.length > 0;
    const hasShadow = shadowDraws.length > 0;
    const hasGlow = glowDraws.length > 0;
    const hasBlurFx = blurFxDraws.length > 0;
    // Track matte (B10d): any matted layer forces the multipass path (a matte can't composite in the
    // single scene pass). `matteDraws` are the matted layers, in composite order, for the flags uniform.
    const matteDraws = draws.filter((d) => d.matte && !d.consumedAsMatte);
    // Requires the (guarded) composite pipeline; if it failed to build, matted layers just draw normally.
    // B65: gate on the bind-group LAYOUT, not the bind group: the bind group is built by ensureBlurTextures,
    // which only runs on the multipass path, so requiring it here meant a frame whose only effect is a track
    // matte never went multipass and the matte silently drew as two plain layers (mattes only worked next to
    // a blur / glow / shadow that had already allocated the textures).
    const hasMatte = matteDraws.length > 0 && !!gpu.matteCompositePipeline && !!gpu.matteBindGroupLayout && !!gpu.matteUniformBuffer;
    // Adjustment layers (B11b-gpu): an active adjustment replaces the composite below it, which only the
    // multipass path (an offscreen scene texture) can do.
    const hasAdjust = draws.some((d) => d.adjust);
    // B90: a blend group (blended pen path / glyph stamps) is flattened in an offscreen texture first.
    const hasBlendGroup = draws.some((d) => d.blendGroup);
    const hasMultipass = hasBlur || hasShadow || hasGlow || hasBlurFx || hasMatte || hasAdjust || hasBlendGroup;

    // Render target: the swapchain at the top level, or a precomp's offscreen
    // texture when rendering a nested composition (clearAlpha 0 → transparent).
    const swapTexture = opts?.targetView ? null : context.getCurrentTexture();
    const targetView = opts?.targetView ?? swapTexture!.createView();
    const targetW = opts?.targetW ?? swapTexture!.width;
    const targetH = opts?.targetH ?? swapTexture!.height;
    const clearAlpha = opts?.clearAlpha ?? 1;
    const encoder = device.createCommandEncoder();

    if (!hasMultipass) {
      // Fast path: composite the whole scene directly to the target in a single
      // pass. No extra textures, no extra GPU work when no effects are in use.
      const pass = encoder.beginRenderPass({
        colorAttachments: [{
          view: targetView,
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: { r: 0, g: 0, b: 0, a: clearAlpha },
        }],
      });
      if (drawBackground) {
        pass.setPipeline(bgPipeline);
        pass.setBindGroup(0, bgBindGroup);
        pass.draw(6);
      }
      for (const d of draws) (d.direct ?? d.fn)(pass); // B90: a blended layer draws through its blend variant
      pass.end();
    } else {
      this.ensureBlurTextures(gpu, targetW, targetH);

      // Upload one blur uniform slot per blur-enabled layer.
      if (hasBlur) {
        const blurBufData = new ArrayBuffer(UNIFORM_ALIGN * blurDraws.length);
        for (let k = 0; k < blurDraws.length; k++) {
          const mb = blurDraws[k].blur!;
          const f = new Float32Array(blurBufData, UNIFORM_ALIGN * k, 12);
          f[0] = frame.width;
          f[1] = frame.height;
          f[2] = mb.pivotX;
          f[3] = mb.pivotY;
          f[4] = mb.vx;
          f[5] = mb.vy;
          f[6] = mb.scaleRateX;
          f[7] = mb.scaleRateY;
          f[8] = mb.omega;
          f[9] = mb.shutter / 360;
          f[10] = this.motionBlurSamples;
          f[11] = mb.phase;
        }
        device.queue.writeBuffer(gpu.blurUniformBuffer, 0, blurBufData, 0, UNIFORM_ALIGN * blurDraws.length);
      }

      // Upload one shadow uniform slot per shadow-enabled layer.
      if (hasShadow) {
        const shadowBufData = new ArrayBuffer(UNIFORM_ALIGN * shadowDraws.length);
        for (let k = 0; k < shadowDraws.length; k++) {
          const sh = shadowDraws[k].shadow!;
          const rad = sh.lightAngle * Math.PI / 180;
          const dirX = Math.cos(rad);
          const dirY = Math.sin(rad);
          const f = new Float32Array(shadowBufData, UNIFORM_ALIGN * k, 16);
          f[0] = frame.width;
          f[1] = frame.height;
          f[2] = sh.pivotX;
          f[3] = sh.pivotY;
          f[4] = dirX * sh.lightDistance;       // offset.x
          f[5] = dirY * sh.lightDistance;       // offset.y
          // f[6], f[7] padding
          f[8] = Math.max(sh.shadowScale, 0.0001); // params.x scale
          f[9] = dirX * sh.lightDistance;        // params.y skew (horizontal lean)
          f[10] = Math.max(sh.blurRadius, 0);    // params.z blurRadius
          f[11] = 0;
          f[12] = sh.color[0];
          f[13] = sh.color[1];
          f[14] = sh.color[2];
          f[15] = sh.color[3];
        }
        device.queue.writeBuffer(gpu.shadowUniformBuffer, 0, shadowBufData, 0, UNIFORM_ALIGN * shadowDraws.length);
      }

      // Upload one glow uniform slot per glow-enabled layer.
      if (hasGlow) {
        const glowBufData = new ArrayBuffer(UNIFORM_ALIGN * glowDraws.length);
        for (let k = 0; k < glowDraws.length; k++) {
          const gl = glowDraws[k].glow!;
          const f = new Float32Array(glowBufData, UNIFORM_ALIGN * k, 12);
          f[0] = frame.width;                      // resolution.x
          f[1] = frame.height;                     // resolution.y
          f[2] = 0; f[3] = 0;                     // _pad
          f[4] = gl.color[0];                      // color.r
          f[5] = gl.color[1];                      // color.g
          f[6] = gl.color[2];                      // color.b
          f[7] = gl.color[3];                      // color.a
          f[8] = gl.intensity;                     // params.x
          f[9] = gl.radius;                        // params.y
          f[10] = gl.threshold;                    // params.z
          // B12: 'bloom' renders as a broad image glow today (true pyramid is browser-gated B12-gpu).
          // B11b-gpu: an adjustment's glow is always the image (luminance) glow - outer / inner glows
          // trace a layer's alpha edge, which a full-frame composite does not have.
          const modeFloat = glowDraws[k].adjust || gl.mode === 'image' || gl.mode === 'bloom' ? 0 : gl.mode === 'outer' ? 1 : 2;
          f[11] = modeFloat;                       // params.w
        }
        device.queue.writeBuffer(gpu.glowUniformBuffer, 0, glowBufData, 0, UNIFORM_ALIGN * glowDraws.length);
      }

      // Upload the layer-blur uniforms: every distinct uniform (each blur's main slot, the shared
      // passthrough copy, each kawase pass) gets its OWN slot, written once (core/effects/blurFxPack -
      // a rewrite between passes would only ever be seen with its last value, see there).
      const blurFxPlan = hasBlurFx ? planBlurFxSlots(blurFxDraws.map((d) => d.blurFx!), MAX_LAYERS) : null;
      if (blurFxPlan && blurFxPlan.total > 0) {
        const stride = UNIFORM_ALIGN / 4;
        const f = new Float32Array(stride * blurFxPlan.total);
        for (let k = 0; k < blurFxDraws.length; k++) {
          const bfx = blurFxDraws[k].blurFx!;
          if (blurFxPlan.main[k] >= 0) packBlurFx(f, stride * blurFxPlan.main[k], bfx, frame.width, frame.height);
          blurFxPlan.kawase[k].forEach((slot, kp) => packBlurFx(f, stride * slot, bfx, frame.width, frame.height, kp + 1));
        }
        if (blurFxPlan.passthrough >= 0) packBlurFx(f, stride * blurFxPlan.passthrough, null, frame.width, frame.height);
        device.queue.writeBuffer(gpu.blurFxUniformBuffer, 0, f.buffer, 0, UNIFORM_ALIGN * blurFxPlan.total);
      }

      // Track matte (B10d): write one flags slot (luma, invert) per matted layer + a layerId->draw map so
      // the composite can fetch the matte SOURCE's draw. No-op when no frame has a matte.
      const drawByLayerId = new Map<string, Draw>();
      if (hasMatte && gpu.matteUniformBuffer) {
        for (const d of draws) if (d.layerId) drawByLayerId.set(d.layerId, d);
        const matteBuf = new ArrayBuffer(UNIFORM_ALIGN * matteDraws.length);
        for (let k = 0; k < matteDraws.length; k++) {
          const fl = matteFlags(matteDraws[k].matte!.mode);
          const f = new Float32Array(matteBuf, UNIFORM_ALIGN * k, 4);
          f[0] = fl.luma ? 1 : 0;
          f[1] = fl.invert ? 1 : 0;
        }
        device.queue.writeBuffer(gpu.matteUniformBuffer, 0, matteBuf, 0, UNIFORM_ALIGN * matteDraws.length);
      }
      let matteSlot = 0;

      const sceneView = gpu.sceneTexView!;
      const layerView = gpu.layerTexView!;
      const shadowView = gpu.shadowTexView!;
      const glowExtractView = gpu.glowExtractTexView!;
      const glowBlurView = gpu.glowBlurTexView!;
      const matteSrcView = gpu.matteSrcTexView!;

      let scenePass = encoder.beginRenderPass({
        colorAttachments: [{ view: sceneView, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }],
      });
      if (drawBackground) {
        scenePass.setPipeline(bgPipeline);
        scenePass.setBindGroup(0, bgBindGroup);
        scenePass.draw(6);
      }

      let blurSlot = 0;
      let shadowSlot = 0;
      let glowSlot = 0;
      let blurFxSlot = 0;
      // A draw that takes a branch which does not run its own effects (matte source / matted layer) must
      // still consume the slots its effects were uploaded into, or every later layer reads the wrong one.
      const skipEffectSlots = (d: Draw): void => {
        if (hasBlur && d.blur) blurSlot++;
        if (d.shadow) shadowSlot++;
        if (d.glow) glowSlot++;
        if (d.blurFx) blurFxSlot++;
      };

      // Layer blur (Gaussian / Directional / Radial / Kawase) of layerTex IN PLACE, ping-ponging through
      // blurFxTex. `k` indexes blurFxDraws (draw order); every pass reads its own uniform slot from the plan.
      const runBlurFx = (k: number, bfx: ResolvedBlur): void => {
        const plan = blurFxPlan;
        if (!plan || plan.main[k] < 0) return; // out of uniform slots: left unblurred
        const main = plan.main[k];
        const blurFxView = gpu.blurFxTexView!;
        const fromLayer = gpu.blurFxBindGroupLayer!;
        const fromBlur = gpu.blurFxBindGroupTex!;
        const pass = (pipe: GPURenderPipeline, bg: GPUBindGroup, slot: number, dst: GPUTextureView): void => {
          const p = encoder.beginRenderPass({ colorAttachments: [{ view: dst, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }] });
          p.setPipeline(pipe);
          p.setBindGroup(0, bg, [UNIFORM_ALIGN * slot]);
          p.draw(3);
          p.end();
        };
        // The passthrough slot has radius 0, so the gaussian V entry just copies blurFxTex back.
        const copyBack = (): void => pass(gpu.blurFxVPipeline, fromBlur, plan.passthrough, layerView);
        if (bfx.type === 'gaussian') {
          pass(gpu.blurFxHPipeline, fromLayer, main, blurFxView);
          pass(gpu.blurFxVPipeline, fromBlur, main, layerView);
        } else if (bfx.type === 'directional' || bfx.type === 'radial' || bfx.type === 'spin') {
          pass(bfx.type === 'directional' ? gpu.blurFxDirPipeline : bfx.type === 'spin' ? gpu.blurFxSpinPipeline : gpu.blurFxRadialPipeline, fromLayer, main, blurFxView);
          copyBack();
        } else if (bfx.type === 'kawase') {
          const slots = plan.kawase[k];
          slots.forEach((slot, kp) => {
            const even = kp % 2 === 0;
            pass(gpu.blurFxKawasePipeline, even ? fromLayer : fromBlur, slot, even ? blurFxView : layerView);
          });
          if (slots.length % 2 !== 0) copyBack();
        }
      };

      // Glow: extract layerTex -> glowExtractTex, H blur -> glowBlurTex, V blur + composite onto `target`
      // (premultiplied-over; the image glow outputs alpha 0, i.e. additive).
      const runGlow = (slot: number, target: GPUTextureView): void => {
        const extractPass = encoder.beginRenderPass({
          colorAttachments: [{ view: glowExtractView, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }],
        });
        extractPass.setPipeline(gpu.glowExtractPipeline);
        extractPass.setBindGroup(0, gpu.glowBindGroupLayer!, [UNIFORM_ALIGN * slot]);
        extractPass.draw(3);
        extractPass.end();
        const hBlur = encoder.beginRenderPass({
          colorAttachments: [{ view: glowBlurView, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }],
        });
        hBlur.setPipeline(gpu.glowHPipeline);
        hBlur.setBindGroup(0, gpu.glowBindGroupExtract!, [UNIFORM_ALIGN * slot]);
        hBlur.draw(3);
        hBlur.end();
        const vBlur = encoder.beginRenderPass({
          colorAttachments: [{ view: target, loadOp: 'load', storeOp: 'store' }],
        });
        vBlur.setPipeline(gpu.glowVPipeline);
        vBlur.setBindGroup(0, gpu.glowBindGroupBlur!, [UNIFORM_ALIGN * slot]);
        vBlur.draw(3);
        vBlur.end();
      };

      // Adjustment-layer bind groups (B11b-gpu), built at most once per frame. The untouched composite
      // below an adjustment is copied into matteSrcTex (free here: an adjustment is never matted); the
      // split plan's effected intermediate is layerTex.
      const adjustBindGroups = new Map<GPUTextureView, GPUBindGroup>();
      const adjustBindGroup = (fxView: GPUTextureView): GPUBindGroup => {
        let bg = adjustBindGroups.get(fxView);
        if (!bg) {
          bg = device.createBindGroup({
            layout: gpu.adjustBindGroupLayout!,
            entries: [
              { binding: 0, resource: { buffer: imageUniformBuffer, size: IMAGE_UNIFORM_SIZE } },
              { binding: 1, resource: textSampler },
              { binding: 2, resource: fxView },
              { binding: 3, resource: matteSrcView },
            ],
          });
          adjustBindGroups.set(fxView, bg);
        }
        return bg;
      };
      const adjustPass = (target: GPUTextureView, loadOp: GPULoadOp, fxView: GPUTextureView, slot: number): void => {
        const p = encoder.beginRenderPass({ colorAttachments: [{ view: target, loadOp, storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }] });
        p.setPipeline(gpu.adjustPipeline!);
        p.setBindGroup(0, adjustBindGroup(fxView), [IMAGE_UNIFORM_ALIGN * slot]);
        p.draw(6);
        p.end();
      };

      // B90 blend groups: a blended pen path (its stroke overlaps its fill inside one draw) and a blended
      // text layer's glyph stamps (they can overlap each other) are flattened before blending: the run of
      // draws sharing a blendGroup renders NORMALLY (incl. its own effects / matte) into blendGroupTex,
      // then that composites onto the scene once, through the mode's layer-over blend steps. `curScene` is
      // where the loop body draws: the scene, or the open group's texture.
      let curScene = sceneView;
      let group: { id: string; key: LayerBlendKey; bindGroup: GPUBindGroup } | null = null;
      const NO_BLEND: { blendKey?: LayerBlendKey } = {};
      const blendOf = (d: Draw): { blendKey?: LayerBlendKey } => (group ? NO_BLEND : d);
      const closeGroup = (): void => {
        if (!group) return;
        scenePass.end();
        const groupPass = encoder.beginRenderPass({ colorAttachments: [{ view: sceneView, loadOp: 'load', storeOp: 'store' }] });
        for (const pl of this.compositeSteps(gpu, 'layerOver', { blendKey: group.key }, gpu.layerOverPipeline)) {
          groupPass.setPipeline(pl);
          groupPass.setBindGroup(0, group.bindGroup);
          groupPass.draw(3);
        }
        groupPass.end();
        group = null;
        curScene = sceneView;
        scenePass = encoder.beginRenderPass({ colorAttachments: [{ view: sceneView, loadOp: 'load', storeOp: 'store' }] });
      };

      for (const d of draws) {
        const groupId = d.blendGroup && d.blendKey ? d.blendGroup : null;
        if (group && (groupId !== group.id || d.blendKey !== group.key)) closeGroup();
        if (groupId && !group) {
          const g = this.ensureBlendGroupTarget(gpu, targetW, targetH);
          scenePass.end();
          group = { id: groupId, key: d.blendKey!, bindGroup: g.bindGroup };
          curScene = g.view;
          scenePass = encoder.beginRenderPass({ colorAttachments: [{ view: curScene, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }] });
        }
        // Adjustment layer (B11b-gpu): replace the composite so far with its adjusted version. Copy the
        // scene (the untouched "below") into matteSrcTex, then either ONE pass runs the effect stack +
        // basic filters over it and mixes the result back into the scene by opacity x masks, or - with the
        // layer's Blur / Glow - the effected result goes to layerTex, is blurred / glowed there, and a
        // mix-only pass writes it back. Per pixel: core/effects/adjustmentComposite (gpu:adjustment).
        if (d.adjust) {
          const a = d.adjust;
          const myBlurFxSlot = d.blurFx ? blurFxSlot++ : -1;
          const myGlowSlot = d.glow ? glowSlot++ : -1;
          scenePass.end();
          const copyPass = encoder.beginRenderPass({ colorAttachments: [{ view: matteSrcView, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }] });
          copyPass.setPipeline(gpu.blitPipeline);
          copyPass.setBindGroup(0, gpu.blitBindGroup!);
          copyPass.draw(3);
          copyPass.end();
          if (!a.plan.split) {
            adjustPass(sceneView, 'load', matteSrcView, a.slotA);
          } else {
            adjustPass(layerView, 'clear', matteSrcView, a.slotA);
            if (myBlurFxSlot >= 0) runBlurFx(myBlurFxSlot, d.blurFx!);
            if (myGlowSlot >= 0) runGlow(myGlowSlot, layerView);
            adjustPass(sceneView, 'load', layerView, a.slotB);
          }
          scenePass = encoder.beginRenderPass({ colorAttachments: [{ view: sceneView, loadOp: 'load', storeOp: 'store' }] });
          continue;
        }
        // Track matte (B10d): a layer consumed AS a matte source draws only INTO the matte, never on its
        // own; skip its standalone composite here.
        // Only active when the composite pipeline built (hasMatte); otherwise matted/source layers draw
        // normally below - a shader-compile failure degrades to "no matte", never a broken renderer.
        if (d.consumedAsMatte && hasMatte) { skipEffectSlots(d); continue; }
        // A matted layer: render the matte source + the matted layer into isolated textures, then a small
        // composite pass multiplies the matted alpha by the source's coverage (matteCoverage) and draws it
        // premultiplied-over the scene at this layer's slot. (v1: applies to the matted layer's base -
        // its own blur/glow are not combined with the matte yet.)
        if (d.matte && hasMatte) {
          const src = drawByLayerId.get(d.matte.sourceId);
          const mySlot = matteSlot++;
          skipEffectSlots(d);
          scenePass.end();
          const srcPass = encoder.beginRenderPass({ colorAttachments: [{ view: matteSrcView, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }] });
          if (src) src.fn(srcPass);
          srcPass.end();
          const mattedPass = encoder.beginRenderPass({ colorAttachments: [{ view: layerView, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }] });
          d.fn(mattedPass);
          mattedPass.end();
          const compPass = encoder.beginRenderPass({ colorAttachments: [{ view: curScene, loadOp: 'load', storeOp: 'store' }] });
          // B90: a blended matted layer composites its matted (premultiplied) result in its blend mode.
          for (const pl of this.compositeSteps(gpu, 'matte', blendOf(d), gpu.matteCompositePipeline!)) {
            compPass.setPipeline(pl);
            compPass.setBindGroup(0, gpu.matteBindGroup!, [UNIFORM_ALIGN * mySlot]);
            compPass.draw(3);
          }
          compPass.end();
          scenePass = encoder.beginRenderPass({ colorAttachments: [{ view: curScene, loadOp: 'load', storeOp: 'store' }] });
          continue;
        }
        const needsBlur = hasBlur && !!d.blur;
        const needsShadow = !!d.shadow;
        const needsGlow = !!d.glow;
        const needsBlurFx = !!d.blurFx;
        if (!needsBlur && !needsShadow && !needsGlow && !needsBlurFx) {
          (d.direct ?? d.fn)(scenePass);
          continue;
        }

        const myShadowSlot = needsShadow ? shadowSlot++ : -1;
        const myBlurSlot = needsBlur ? blurSlot++ : -1;
        const myGlowSlot = needsGlow ? glowSlot++ : -1;
        const myBlurFxSlot = needsBlurFx ? blurFxSlot++ : -1;

        // Render the isolated layer into the layer texture.
        scenePass.end();
        const layerPass = encoder.beginRenderPass({
          colorAttachments: [{ view: layerView, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }],
        });
        d.fn(layerPass);
        layerPass.end();

        // Layer blur effect: applies Gaussian/Directional/Radial/Kawase blur
        // to the isolated layer texture before shadow/glow/composite. The blurred
        // result ends up in layerTex (via ping-pong with blurFxTex).
        if (needsBlurFx) runBlurFx(myBlurFxSlot, d.blurFx!);

        // Shadow: horizontal project+blur into shadowTex, then vertical blur
        // composited under the scene.
        if (needsShadow) {
          const hPass = encoder.beginRenderPass({
            colorAttachments: [{ view: shadowView, loadOp: 'clear', storeOp: 'store', clearValue: { r: 0, g: 0, b: 0, a: 0 } }],
          });
          hPass.setPipeline(gpu.shadowHPipeline);
          hPass.setBindGroup(0, gpu.shadowBindGroupH!, [UNIFORM_ALIGN * myShadowSlot]);
          hPass.draw(3);
          hPass.end();

          const vPass = encoder.beginRenderPass({
            colorAttachments: [{ view: curScene, loadOp: 'load', storeOp: 'store' }],
          });
          vPass.setPipeline(gpu.shadowVPipeline);
          vPass.setBindGroup(0, gpu.shadowBindGroupV!, [UNIFORM_ALIGN * myShadowSlot]);
          vPass.draw(3);
          vPass.end();
        }

        // Outer glow composites BEFORE the object (behind it).
        if (needsGlow && d.glow!.mode === 'outer') runGlow(myGlowSlot, curScene);

        // Object over the shadow/outer-glow, unless shadow-only or glow-only.
        const skipObject = (d.shadow?.onlyShadow) || (d.glow?.onlyGlow && !d.shadow);
        if (!skipObject) {
          if (needsBlur) {
            const composite = encoder.beginRenderPass({
              colorAttachments: [{ view: curScene, loadOp: 'load', storeOp: 'store' }],
            });
            for (const pl of this.compositeSteps(gpu, 'blur', blendOf(d), gpu.blurPipeline)) {
              composite.setPipeline(pl);
              composite.setBindGroup(0, gpu.blurBindGroup!, [UNIFORM_ALIGN * myBlurSlot]);
              composite.draw(3);
            }
            composite.end();
          } else if (needsBlurFx && blurFxPlan && blurFxPlan.main[myBlurFxSlot] >= 0) {
            // The layer Blur ran: composite the BLURRED isolated layer (premultiplied-over). Redrawing
            // d.fn here (as before B11b-gpu) put the sharp layer back, so the blur never showed.
            const objPass = encoder.beginRenderPass({
              colorAttachments: [{ view: curScene, loadOp: 'load', storeOp: 'store' }],
            });
            for (const pl of this.compositeSteps(gpu, 'layerOver', blendOf(d), gpu.layerOverPipeline)) {
              objPass.setPipeline(pl);
              objPass.setBindGroup(0, gpu.layerOverBindGroup!);
              objPass.draw(3);
            }
            objPass.end();
          } else {
            const objPass = encoder.beginRenderPass({
              colorAttachments: [{ view: curScene, loadOp: 'load', storeOp: 'store' }],
            });
            (d.direct ?? d.fn)(objPass);
            objPass.end();
          }
        }

        // Image glow (bloom) and inner glow composite AFTER the object (on top).
        if (needsGlow && d.glow!.mode !== 'outer') runGlow(myGlowSlot, curScene);

        scenePass = encoder.beginRenderPass({
          colorAttachments: [{ view: curScene, loadOp: 'load', storeOp: 'store' }],
        });
      }
      closeGroup();
      scenePass.end();

      // Blit the composited scene to the target (swapchain or precomp texture).
      const blitPass = encoder.beginRenderPass({
        colorAttachments: [{
          view: targetView,
          loadOp: 'clear',
          storeOp: 'store',
          clearValue: { r: 0, g: 0, b: 0, a: clearAlpha },
        }],
      });
      blitPass.setPipeline(gpu.blitPipeline);
      blitPass.setBindGroup(0, gpu.blitBindGroup!);
      blitPass.draw(3);
      blitPass.end();
    }

    device.queue.submit([encoder.finish()]);
    if (target === 'screen') this.renderErrorCount = 0;
  }

  private static readonly BLEND_MODE_MAP: Record<string, number> = {
    normal: 0, multiply: 1, screen: 2, overlay: 3,
    softLight: 4, add: 5, darken: 6, lighten: 7,
  };

  private uploadBackgroundUniforms(gpu: GPUState, background: Background): void {
    const { device, bgUniformBuffer } = gpu;
    const layers = background.layers;
    const numLayers = Math.min(layers.length, BG_MAX_LAYERS);

    // Layout: 1 vec4 header + 10 vec4 per layer (2 params + 4 stops * 2 vec4)
    const totalVec4s = 1 + BG_MAX_LAYERS * 10;
    const data = new Float32Array(totalVec4s * 4);

    // Header vec4
    data[0] = numLayers;

    for (let i = 0; i < numLayers; i++) {
      const layer = layers[i];
      const base = (1 + i * 10) * 4; // offset in floats

      const typeMap: Record<string, number> = { solid: 0, linear: 1, radial: 2 };
      // vec4[0]: type, enabled, opacity, blendMode
      data[base + 0] = typeMap[layer.type] ?? 0;
      data[base + 1] = layer.enabled ? 1 : 0;
      data[base + 2] = layer.opacity;
      data[base + 3] = WebGPURenderer.BLEND_MODE_MAP[layer.blendMode] ?? 0;
      // vec4[1]: angle, centerX, centerY, radius
      data[base + 4] = layer.angle;
      data[base + 5] = layer.centerX;
      data[base + 6] = layer.centerY;
      data[base + 7] = layer.radius;

      // 4 stops, each 2 vec4: (r, g, b, position), (opacity, 0, 0, 0)
      for (let s = 0; s < BG_MAX_STOPS; s++) {
        const stop = layer.stops[s] || layer.stops[layer.stops.length - 1];
        const sBase = base + 8 + s * 8;
        data[sBase + 0] = stop.color[0];
        data[sBase + 1] = stop.color[1];
        data[sBase + 2] = stop.color[2];
        data[sBase + 3] = stop.position;
        data[sBase + 4] = stop.opacity;
        data[sBase + 5] = 0;
        data[sBase + 6] = 0;
        data[sBase + 7] = 0;
      }
    }

    device.queue.writeBuffer(bgUniformBuffer, 0, data.buffer, 0, totalVec4s * 16);
  }

  private getOrCreateTextTexture(
    gpu: GPUState,
    cacheKey: string,
    bitmap: ImageBitmap,
    width: number,
    height: number
  ): GPUTexture | null {
    const { device } = gpu;

    let gpuTexture = this.textTextureCache.get(cacheKey);
    if (gpuTexture) return gpuTexture;

    gpuTexture = device.createTexture({
      size: { width, height },
      format: 'rgba8unorm',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
    });

    device.queue.copyExternalImageToTexture(
      { source: bitmap },
      { texture: gpuTexture },
      { width, height }
    );

    this.textTextureCache.set(cacheKey, gpuTexture, width * height * 4);
    return gpuTexture;
  }

  /**
   * Bring the video texture cache entry `key` to the source frame `sourceFrame` of `assetId` (the video bucket's
   * per-layer upload; B100 scene3d video textures use it too). Export / render_frame read the exact frame from
   * their own source; the preview reports the requirement to the scheduler (prefetch) and shows the exact frame,
   * else the freshest decoded one within the presentation window.
   */
  private syncVideoTexture(key: string, assetId: string, sourceFrame: number, playbackRate: number): void {
    // B98: asset-aware, so a layer moving between its source and its flow-bake asset re-uploads.
    const currentIdx = this.videoTex.getCurrentFrameIndex(key, assetId);
    if (this.frameSource) {
      // B68: export / render_frame. The exact frame comes from the run's own source (decoded
      // before this render); the preview scheduler is neither read nor told about it.
      if (currentIdx !== sourceFrame) {
        const exact = this.frameSource.getFrame(assetId, sourceFrame);
        if (exact) this.videoTex.uploadFrame(key, sourceFrame, exact, assetId);
      }
      return;
    }
    // Report the exact resolved source frame so the scheduler prefetches from
    // the same trim/offset/rate the renderer draws (single mapping source).
    frameScheduler.reportVideoRequirement(key, assetId, sourceFrame, playbackRate);

    if (this.presentLatest) {
      // Audio-master: display the newest decoded frame ≤ target and drop the
      // rest; hold the current texture on a miss - never block. Selection is
      // PER LAYER (two layers on one asset can need different source frames).
      const pick = frameScheduler.getPresentableFrame(
        assetId,
        sourceFrame,
        currentIdx < 0 ? null : currentIdx,
        WebGPURenderer.PRESENT_MAX_DISTANCE
      );
      if (pick && pick.index !== currentIdx) {
        this.videoTex.uploadFrame(key, pick.index, pick.frame, assetId);
      }
    } else if (currentIdx !== sourceFrame) {
      // Classic path: request the EXACT source frame; only upload when the texture doesn't already
      // hold it (avoids a redundant GPU copy every render while paused).
      const videoFrame = frameScheduler.getFrame(assetId, sourceFrame);
      if (videoFrame) {
        this.videoTex.uploadFrame(key, sourceFrame, videoFrame, assetId);
      } else {
        // Exact frame not decoded yet: show the freshest decoded frame <= target (drop-to-newest)
        // instead of FREEZING, then upgrade to exact on a later tick. During a SCRUB allow ANY
        // distance so a far seek snaps to the nearest decoded keyframe (frameScheduler prefetches it)
        // rather than holding the pre-jump frame; during playback keep the tight window so a miss
        // never shows a stale frame.
        const maxDist = frameScheduler.isScrubbingNow()
          ? Number.MAX_SAFE_INTEGER
          : WebGPURenderer.PRESENT_MAX_DISTANCE;
        const pick = frameScheduler.getPresentableFrame(
          assetId,
          sourceFrame,
          currentIdx < 0 ? null : currentIdx,
          maxDist
        );
        if (pick && pick.index !== currentIdx) {
          this.videoTex.uploadFrame(key, pick.index, pick.frame, assetId);
        }
      }
    }
  }

  private getOrCreateImageTexture(
    gpu: GPUState,
    assetId: string,
    bitmap: ImageBitmap | OffscreenCanvas | HTMLCanvasElement,
    width: number,
    height: number
  ): GPUTexture | null {
    const { device } = gpu;

    // Safety net: a texture larger than the device limit makes createTexture THROW, which aborts the
    // render and (after a few throws) loses the GPU device → the whole canvas goes black. User images
    // are already capped at import (assetManager.decodeImageCapped); this guards any other path
    // (precomp/pattern) so an oversized source is skipped, never a device-lost crash.
    const maxDim = device.limits.maxTextureDimension2D;
    if (width > maxDim || height > maxDim) return null;

    let entry = this.imageTextures.get(assetId);

    // Animated generative layers (particle/pattern/lottie) use a STABLE per-layer key and must
    // RE-UPLOAD their fresh canvas into the same texture every frame; a static image asset uploads once.
    const reuploadEachFrame =
      assetId.startsWith('__particle_') || assetId.startsWith('__pattern_') || assetId.startsWith('__lottie_');

    if (entry && (entry.width !== width || entry.height !== height)) {
      entry.texture.destroy();
      this.imageTextures.delete(assetId);
      entry = undefined;
    }

    if (!entry || reuploadEachFrame) {
      if (!entry) {
        const texture = device.createTexture({
          size: { width, height },
          format: 'rgba8unorm',
          usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST | GPUTextureUsage.RENDER_ATTACHMENT,
        });
        entry = { texture, width, height };
        this.imageTextures.set(assetId, entry);
      }

      device.queue.copyExternalImageToTexture(
        { source: bitmap as ImageBitmap },
        { texture: entry.texture },
        { width, height }
      );
    }

    return entry.texture;
  }

  async renderFrameAsync(frame: RenderFrame, target: 'screen' | 'offscreen' = 'screen'): Promise<void> {
    const gpu = target === 'screen' ? this.gpu : this.offscreenGpu;
    if (!gpu) return;

    this.renderFrame(frame, target);
    await gpu.device.queue.onSubmittedWorkDone();
  }

  /**
   * Render a one-off resolved frame off-screen (on the LIVE device, reusing this renderer's
   * warmed-up texture/text/video caches) and return it as a small WebP blob - used for
   * project-card thumbnails. Never touches the visible canvas, so there's no flash. Renders
   * at full comp resolution for correctness, then downscales to `maxDim` for storage.
   * Returns null if capture isn't possible. The camera is always kept (unlike the "disable
   * camera" screen toggle) so the thumbnail reflects the real scene.
   */
  async captureThumbnail(
    frame: RenderFrame,
    width: number,
    height: number,
    maxDim = 480
  ): Promise<Blob | null> {
    const device = this.gpu?.device;
    if (!device || this.deviceLost || width <= 0 || height <= 0) return null;
    try {
      // (Re)build the offscreen capture target when missing, resized, or bound to a stale
      // device (device-loss recovery swaps this.gpu.device out from under us).
      const stale =
        !this.offscreenGpu ||
        !this.offscreenCanvas ||
        this.offscreenCanvas.width !== width ||
        this.offscreenCanvas.height !== height ||
        this.offscreenGpu.device !== device;
      if (stale) {
        const canvas = new OffscreenCanvas(width, height);
        const ctx = canvas.getContext('webgpu');
        if (!ctx) return null;
        const format = navigator.gpu.getPreferredCanvasFormat();
        ctx.configure({ device, format, alphaMode: 'premultiplied' });
        this.offscreenCanvas = canvas;
        this.offscreenGpu = this.createPipeline(device, ctx as GPUCanvasContext, format);
        this.offscreenReady = true;
      }

      await this.renderFrameAsync(frame, 'offscreen');
      const src = this.offscreenCanvas;
      if (!src) return null;

      // Downscale to a card-sized thumbnail (preserve aspect) via a 2D canvas.
      const scale = Math.min(1, maxDim / Math.max(width, height));
      const tw = Math.max(1, Math.round(width * scale));
      const th = Math.max(1, Math.round(height * scale));
      const small = new OffscreenCanvas(tw, th);
      const c2 = small.getContext('2d');
      if (!c2) return null;
      c2.drawImage(src, 0, 0, tw, th);
      return await small.convertToBlob({ type: 'image/webp', quality: 0.72 });
    } catch (e) {
      console.warn('[renderer] thumbnail capture failed:', e);
      return null;
    }
  }

  private fillLayerData(
    data: Float32Array,
    layer: ResolvedLayer,
    canvasW: number,
    canvasH: number
  ): void {
    const t = layer.transform;
    const s = layer.shape!;

    // B63: box, corner radii, stroke and quad padding from the pure core/shapeSdf.ts (verify:shape-render).
    const g = shapeSdfParams(s, t.scaleX, t.scaleY);

    // Base block (floats 0..19). See SHAPE_UNIFORM layout notes.
    data[0] = canvasW;
    data[1] = canvasH;
    data[2] = t.positionX;
    data[3] = t.positionY;
    data[4] = g.boxW;
    data[5] = g.boxH;
    data[6] = t.anchorX;
    data[7] = t.anchorY;
    // rotation, opacity, borderRadius, shapeType
    data[8] = t.rotation * (Math.PI / 180);
    data[9] = t.opacity;
    data[10] = g.radii[0];
    data[11] = g.shapeType;

    // shapeParams: vec4 at floats 12..15. Star uses (points, outerR, innerR); the rounded rect uses it
    // for the four corner radii [tl, tr, br, bl] (scaled with the layer, clamped to half the short side).
    if (g.shapeType === SDF_STAR) {
      data[12] = g.star[0];
      data[13] = g.star[1];
      data[14] = g.star[2];
      data[15] = 0;
    } else {
      data[12] = g.radii[0];
      data[13] = g.radii[1];
      data[14] = g.radii[2];
      data[15] = g.radii[3];
    }

    // strokeWidth (16); maskCount (17) written by writeMaskUniforms; quadPad (18); pad 19
    data[16] = g.strokeWidth;
    data[18] = g.pad;
    data[19] = 0;

    // masks: floats 20..115 (8 slots * 12)
    this.writeMaskUniforms(data, 17, 20, layer.masks);

    // Fill (index 0) and stroke (index 1) descriptors.
    this.packFill(data, 0, s.fill ?? { kind: 0, color: s.fillColor, layers: [] });
    this.packFill(data, 1, s.stroke ?? { kind: 0, color: s.strokeColor, layers: [] });

    // Pattern overlay (floats 900..915).
    this.packPattern(data, s.pattern);
  }

  // Writes a ResolvedPattern into the pattern block of the shape uniform.
  //   patA @900 (enabled, type, tile, angle), patB @904 (markSize, opacity,
  //   hasBg, _), patColor @908 (rgb), patBg @912 (rgb).
  private packPattern(data: Float32Array, pat: ResolvedPattern | undefined): void {
    if (!pat || !pat.enabled) {
      data[900] = 0; // disabled (buffer is zero-initialized, but be explicit)
      return;
    }
    data[900] = 1;
    data[901] = pat.patternType;
    data[902] = pat.size + pat.spacing; // tile
    data[903] = pat.angle;
    data[904] = pat.size;
    data[905] = pat.opacity;
    data[906] = pat.hasBackground ? 1 : 0;
    data[908] = pat.color[0];
    data[909] = pat.color[1];
    data[910] = pat.color[2];
    data[912] = pat.backgroundColor[0];
    data[913] = pat.backgroundColor[1];
    data[914] = pat.backgroundColor[2];
  }

  // Writes a ResolvedFill into the flat fill arrays of the shape uniform.
  // `fi` selects fill (0) or stroke (1). Float offsets index the shared arrays:
  //   fHeader @116, fSolid @124, fMeta @132, fMeta2 @196, fColors @260, fPos @772
  private packFill(data: Float32Array, fi: number, fill: ResolvedFill, at = SHAPE_FILL_LAYOUT): void {
    const layerCount = Math.min(fill.layers.length, 8);
    // fHeader[fi] = (kind, layerCount, _, _)
    const hBase = at.header + fi * 4;
    data[hBase] = fill.kind;
    data[hBase + 1] = layerCount;
    // fSolid[fi] = rgba
    const sBase = at.solid + fi * 4;
    data[sBase] = fill.color[0];
    data[sBase + 1] = fill.color[1];
    data[sBase + 2] = fill.color[2];
    data[sBase + 3] = fill.color[3];

    for (let L = 0; L < layerCount; L++) {
      const ly = fill.layers[L];
      const gi = fi * 8 + L;                 // global (fill,layer) index
      // fMeta = (gradientType, angle, cx, cy)
      const mBase = at.meta + gi * 4;
      data[mBase] = ly.gradientType;
      data[mBase + 1] = ly.angle;
      data[mBase + 2] = ly.centerX;
      data[mBase + 3] = ly.centerY;
      // fMeta2 = (blendMode, stopCount, _, _)
      const m2Base = at.meta2 + gi * 4;
      const stopCount = Math.min(ly.stops.length, 8);
      data[m2Base] = ly.blendMode;
      data[m2Base + 1] = stopCount;

      for (let sIdx = 0; sIdx < stopCount; sIdx++) {
        const stop = ly.stops[sIdx];
        const g = fi * 64 + L * 8 + sIdx;    // global stop index
        const cBase = at.colors + g * 4;     // fColors
        data[cBase] = stop.color[0];
        data[cBase + 1] = stop.color[1];
        data[cBase + 2] = stop.color[2];
        data[cBase + 3] = stop.color[3];
        // fPos packs 4 positions per vec4 contiguously, so linear indexing works.
        data[at.pos + g] = stop.position;
      }
    }
  }

  // The 8-slot mask block (B10d-mask): core/maskCoverage.ts packMaskSlots is the single source of
  // truth for the layout MASK_WGSL reads (parametric masks keep their legacy one-slot encoding; a
  // freeform path mask packs into a header + data-slot run). maskCount = slots used.
  private writeMaskUniforms(
    data: Float32Array,
    maskCountOffset: number,
    masksOffset: number,
    masks: ResolvedMask[] | undefined
  ): void {
    data[maskCountOffset] = packMaskSlots(masks, data, masksOffset);
  }

  // Packs the image effect stack into the uniform (effectCount at float 124,
  // then IMAGE_MAX_EFFECTS slots of 8 floats each: type + 7 params). The buffer
  // is freshly zero-initialized each frame, so unused slots stay 0 (harmless).
  private writeEffectSlots(data: Float32Array, effects: ResolvedEffect[]): void {
    const count = Math.min(effects.length, IMAGE_MAX_EFFECTS);
    data[IMAGE_EFFECTCOUNT_FLOAT] = count;
    for (let i = 0; i < count; i++) {
      const e = effects[i];
      const base = IMAGE_EFFECTS_BASE_FLOAT + i * 8;
      data[base] = e.type;
      for (let p = 0; p < 7; p++) {
        data[base + 1 + p] = e.params[p] ?? 0;
      }
    }
  }

  // B11b-gpu: one adjustment-variant image uniform. The quad is the whole composition (an adjustment is
  // a full-frame layer with no spatial transform of its own); `mode` (ADJUST_MODE) picks the pass. The
  // apply passes carry the effect stack + basic filters, the mixing passes the masks + opacity.
  private fillAdjustmentData(data: Float32Array, layer: ResolvedLayer, frame: RenderFrame, mode: number): void {
    const adj = layer.adjustment!;
    const apply = mode !== ADJUST_MODE.mixOnly;
    const mixes = mode !== ADJUST_MODE.applyOnly;
    data[0] = frame.width;
    data[1] = frame.height;
    data[2] = frame.width / 2;   // quad centre
    data[3] = frame.height / 2;
    data[4] = frame.width;       // quad size = the composition
    data[5] = frame.height;
    // anchor (6, 7) and rotation (8) stay 0
    data[9] = layer.transform.opacity;
    const f = apply ? adj.filters : IDENTITY_FILTERS;
    data[10] = f.brightness;
    data[11] = f.contrast;
    data[12] = f.saturation;
    data[13] = f.exposure;
    data[14] = f.gamma;
    // lift / gamma / gain (16..27) stay 0 = identity
    if (mixes) this.writeMaskUniforms(data, 15, 28, layer.masks);
    // B38: a glass pass's rim terms (only the mix-only pass reads them; lift stays identity on every
    // apply pass).
    if (mode === ADJUST_MODE.mixOnly && adj.glass) {
      data[16] = adj.glass.refraction;
      data[17] = adj.glass.edgeWidth;
      data[18] = adj.glass.highlight;
      data[19] = adj.glass.lightAngle;
      data[IMAGE_ADJUSTGLASS_FLOAT] = 1;
    }
    if (apply) this.writeEffectSlots(data, adj.effects);
    data[IMAGE_EFFECTTIME_FLOAT] = frame.frameNumber;
    data[IMAGE_ADJUSTMODE_FLOAT] = mode;
  }

  getOffscreenCanvas(): OffscreenCanvas | null {
    return this.offscreenCanvas;
  }

  destroy(): void {
    this.scene3d.destroy();
    this.activeTextKeys.clear();
    this.textTextureCache.clear();
    this.renderTree.clear();
    for (const entry of this.imageTextures.values()) {
      entry.texture.destroy();
    }
    this.imageTextures.clear();
    this.videoTex.destroyAll();
    this.gpu?.device.destroy();
    this.offscreenGpu?.device.destroy();
    this.gpu = null;
    this.offscreenGpu = null;
    this.ready = false;
    this.offscreenReady = false;
  }
}
