// The cloner is a first-class layer; its data-model types live in the feature
// module (src/cloner) and are imported type-only here (erased at runtime - no
// runtime dependency of core on the feature module).
import type { TextCounter } from './textCounter';
import type { TextStyleKeys } from './textStyleKeys';
import type { ClonerLayer, InstanceTransform } from '../cloner/types';
import type { SharedStyle } from './styles'; // M21 - type-only (erased; no runtime cycle)
import type { ClonerRenderPath } from '../cloner/renderPath';
// M14 reframe constraints - type-only (erased at runtime; reframe.ts imports only `type Vec2`
// back from here, so this cross-reference has no runtime cycle).
import type { LayerConstraints } from './reframe';
// 2.5D - type-only (erased at runtime). camera3d imports ResolvedTransform back from here; a
// type-only cycle has no runtime dependency.
import type { Mat4 } from './mat4';
import type { ResolvedCamera } from './camera3d';
// Per-character text animation reuses the pure range-selector primitive (type-only import; the
// primitive imports nothing back, so there is no runtime cycle).
import type { RangeSelectorConfig } from '../text/rangeSelector';
// Named temporal eases (Penner / elastic / bounce / back) - type-only import; easings.ts imports
// nothing back, so no runtime cycle.
import type { EasingName } from './easings';
// Retime interpolation mode ('mix' | 'flow') - type-only; opticalFlow.ts imports nothing back.
import type { RetimeInterp } from './opticalFlow';
// Track-matte mode (B10b) - type-only; trackMatte.ts imports nothing back.
import type { TrackMatteMode } from './trackMatte';

export type Vec2 = [number, number];
export type Vec4 = [number, number, number, number];

export type InterpolationType = 'linear' | 'bezier' | 'hold' | 'spring';

export interface Keyframe {
  frame: number;
  value: number | Vec2 | Vec4;
  interpolation: InterpolationType;
  handleIn: Vec2;
  handleOut: Vec2;
  /** Bezier tangent mode for the graph editor: 'continuous' keeps handles collinear, 'broken' independent. */
  tangentMode?: 'continuous' | 'broken';
  /**
   * Named ease governing this keyframe's OUTGOING segment (to the next keyframe). When set it wins
   * over `handleIn/handleOut` - this is how the true overshoot/bounce/elastic curves that a single
   * cubic-bezier can't express are applied. Absent = use `interpolation` + bezier handles. Optional
   * so existing scenes and the default keyframe are unaffected.
   */
  easing?: EasingName;
  /**
   * SPATIAL tangents for a position keyframe - offsets (in the property's own units) from this
   * keyframe's position value, defining the curve of the path THROUGH SPACE (separate from temporal
   * easing). `spatialOut` shapes the outgoing segment, `spatialIn` the incoming one. Absent on both
   * sides = a straight line between keyframes (the classic behaviour). Only position keyframes carry
   * these; scalar/other vec2 properties never set them, so evaluation stays unchanged for them.
   * `spatialMode` records intent for the editor ('linear' = no tangents, 'auto' = auto-smoothed,
   * 'bezier' = manually shaped).
   */
  spatialIn?: Vec2;
  spatialOut?: Vec2;
  spatialMode?: 'linear' | 'auto' | 'bezier';
}

export interface AnimatableProperty {
  id: string;
  name: string;
  valueType: 'number' | 'vec2';
  defaultValue: number | Vec2;
  keyframes: Keyframe[];
  /**
   * SEPARATE DIMENSIONS (position only). When true, the X and Y components animate on INDEPENDENT
   * scalar keyframe lists (`keyframesX` / `keyframesY`) with their own timing and easing, instead of
   * the shared vec2 `keyframes` - e.g. steady X + accelerating Y for a physical bounce. The combined
   * `keyframes` list is unused while separated (re-coupling rebuilds it). `defaultValue` (a Vec2)
   * still supplies each axis's base when its sub-curve is empty. Absent/false = classic combined
   * behaviour, so every other property is unaffected. Mutually exclusive with spatial tangents.
   */
  separated?: boolean;
  keyframesX?: Keyframe[];
  keyframesY?: Keyframe[];
}

/**
 * B33 - an animatable RGBA colour (0..1, straight alpha). Same keyframe shape as AnimatableProperty
 * (so every generic keyframe op - easing, hold, delete, move - works on it), but each keyframe value is
 * a Vec4 and evaluation mixes in LINEAR light (core/animProps.ts). The colour's un-keyframed base is the
 * layer's existing static field (e.g. `shape.fillColor`); `defaultValue` only records it at creation.
 */
export interface AnimatableColor {
  id: string;
  name: string;
  valueType: 'color';
  defaultValue: Vec4;
  keyframes: Keyframe[];
}

/**
 * B33 / B47 / B50 - per-layer ANIMATED OVERRIDES of fields that are plain values in the layer model
 * (shape / text colours, glow / shadow / layer-blur numbers, effect-stack params). Each entry, once it
 * has keyframes, replaces its static field at resolve time; absent (every legacy project) = the static
 * field, byte-identical. Created on demand by `editor.addKeyframe` / `editor.setKeyframes` on the
 * friendly paths ("shape.fillColor", "glow.intensity", "effect.<type>.<param>"...): see
 * core/animProps.ts for the path table.
 */
export interface LayerAnimProps {
  fillColor?: AnimatableColor;
  strokeColor?: AnimatableColor;
  textColor?: AnimatableColor;
  textStrokeColor?: AnimatableColor;
  glowColor?: AnimatableColor;
  shadowColor?: AnimatableColor;
  glowIntensity?: AnimatableProperty;
  glowRadius?: AnimatableProperty;
  glowThreshold?: AnimatableProperty;
  shadowBlur?: AnimatableProperty;
  shadowDistance?: AnimatableProperty;
  shadowAngle?: AnimatableProperty;
  shadowScale?: AnimatableProperty;
  blurRadius?: AnimatableProperty;
  blurStrength?: AnimatableProperty;
  blurAngle?: AnimatableProperty;
  /** B91: keyframable radial / spin blur centre (comp UV 0..1). */
  blurCenterX?: AnimatableProperty;
  blurCenterY?: AnimatableProperty;
  /** B91: keyframable basic filters (image / video / adjustment layers): flash frames, exposure punches. */
  filterBrightness?: AnimatableProperty;
  filterContrast?: AnimatableProperty;
  filterSaturation?: AnimatableProperty;
  filterExposure?: AnimatableProperty;
  filterGamma?: AnimatableProperty;
  /** Effect-stack params keyed `${effectType}_${paramIndex}` (the same type id / index setLayerEffectParam takes). */
  effectParams?: Record<string, AnimatableProperty>;
}

// Separable W3C blend modes (Compositing and Blending Level 1) + linear-dodge "add". Content-layer
// rendering of these is browser-gated (B11c-gpu); the mode is authored + persisted + resolved now.
export type BlendMode =
  | 'normal'
  | 'darken'
  | 'multiply'
  | 'colorBurn'
  | 'lighten'
  | 'screen'
  | 'colorDodge'
  | 'add'
  | 'overlay'
  | 'softLight'
  | 'hardLight'
  | 'difference'
  | 'exclusion';

export type BackgroundBlendMode =
  | 'normal'
  | 'multiply'
  | 'screen'
  | 'overlay'
  | 'softLight'
  | 'add'
  | 'darken'
  | 'lighten';

export type BackgroundLayerType = 'solid' | 'linear' | 'radial';

export interface GradientStop {
  color: [number, number, number];
  position: number;
  opacity: number;
}

export interface BackgroundLayer {
  id: string;
  enabled: boolean;
  opacity: number;
  blendMode: BackgroundBlendMode;
  type: BackgroundLayerType;
  stops: GradientStop[];
  angle: number;
  centerX: number;
  centerY: number;
  radius: number;
}

export interface Background {
  layers: BackgroundLayer[];
}

export interface Transform {
  position: AnimatableProperty;
  rotation: AnimatableProperty;
  scale: AnimatableProperty;
  anchorPoint: AnimatableProperty;
  opacity: AnimatableProperty;
  // --- 2.5D (optional, default 0; present only on 3D-enabled layers). `rotation` above stays
  // the Z rotation (screen-plane spin) for full backward compatibility; these add depth. ---
  positionZ?: AnimatableProperty; // depth offset along the camera's -Z (into the screen)
  rotationX?: AnimatableProperty; // pitch (degrees)
  rotationY?: AnimatableProperty; // yaw (degrees)
}

export type TextAlign = 'left' | 'center' | 'right';
export type TextMode = 'point' | 'box';

export type TextBoundingBox =
  | { type: 'auto' }
  | { type: 'fixed'; width: number; height: number }
  | { type: 'fixedWidth'; width: number };

export type FontWeight = 100 | 200 | 300 | 400 | 500 | 600 | 700 | 800 | 900;

/**
 * Optional gradient fill for text. When present it overrides the solid `color` in the Canvas-2D
 * rasterizer, painted across the whole text box (layer space) so the gradient doesn't swim per
 * glyph. Conic + a rotating angle gives the chrome/foil sweep near-free.
 */
export interface TextGradientFill {
  kind: 'linear' | 'radial' | 'conic';
  stops: GradientStop[];
  /** Degrees. Direction for linear, start angle for conic; ignored for radial. */
  angle: number;
}

export interface TextSpanStyle {
  fontFamily: string;
  fontWeight: FontWeight;
  fontStyle: 'normal' | 'italic';
  fontSize: number;
  color: Vec4;
  letterSpacing: number;
  lineHeight: number;
  strokeColor: Vec4;
  strokeWidth: number;
  underline: boolean;
  strikethrough: boolean;
  textTransform: 'none' | 'uppercase' | 'lowercase' | 'capitalize';
  /** Optional gradient fill; overrides `color` when set. */
  fill?: TextGradientFill;
}

export interface TextSpan {
  text: string;
  style: TextSpanStyle;
}

export interface TextContent {
  spans: TextSpan[];
}

export interface TextLayoutConfig {
  boundingBox: TextBoundingBox;
  horizontalAlign: TextAlign;
  verticalAlign: 'top' | 'middle' | 'bottom';
  overflow: 'visible' | 'clip' | 'truncate';
  baselineShift: number;
  perGlyphAnimation: boolean;
}

export interface TextAnimatableOverrides {
  fontSize: AnimatableProperty;
  letterSpacing: AnimatableProperty;
  lineHeight: AnimatableProperty;
  strokeWidth: AnimatableProperty;
}

// Shape geometry types
export interface RectangleShape {
  type: 'rectangle';
  width: AnimatableProperty;
  height: AnimatableProperty;
  fillColor: Vec4;
  strokeColor: Vec4;
  strokeWidth: AnimatableProperty;
  borderRadius: AnimatableProperty;
  /**
   * Optional independent per-corner radii, ordered [topLeft, topRight,
   * bottomRight, bottomLeft]. When present it overrides `borderRadius` (which
   * stays as the uniform fallback for legacy scenes and the single-value UI).
   */
  cornerRadii?: [AnimatableProperty, AnimatableProperty, AnimatableProperty, AnimatableProperty];
}

export interface CircleShape {
  type: 'circle';
  radius: AnimatableProperty;
  /**
   * B63: vertical radius of an ellipse (keyframable as "shape.radiusY"); `radius` is then the horizontal
   * one. Absent = a circle (radiusY = radius), so every older project is unchanged.
   */
  radiusY?: AnimatableProperty;
  fillColor: Vec4;
  strokeColor: Vec4;
  strokeWidth: AnimatableProperty;
}

export interface StarShape {
  type: 'star';
  points: AnimatableProperty;
  outerRadius: AnimatableProperty;
  innerRadius: AnimatableProperty;
  fillColor: Vec4;
  strokeColor: Vec4;
  strokeWidth: AnimatableProperty;
}

export type VertexType = 'corner' | 'smooth' | 'bezier';

export type LineCap = 'butt' | 'round' | 'square';
export type LineJoin = 'miter' | 'round' | 'bevel';

export interface PathVertex {
  position: Vec2;
  handleIn: Vec2;
  handleOut: Vec2;
  vertexType: VertexType;
  /** How the two tangent handles relate when one is dragged (vector edit mode).
   *  Absent → derived from vertexType (corner=independent, else mirrored). */
  handleMode?: 'mirrored' | 'angle' | 'independent';
}

/**
 * A path pose at a frame (B8b) - shape morph / keyframable outline. When a polygon carries ≥2 of
 * these, the resolver animates the outline between poses (arc-length resample + index correspondence,
 * so poses with DIFFERENT vertex counts morph). At/beyond a pose the resolver returns that pose's
 * ORIGINAL vertices (beziers intact); only between poses is a flattened morph emitted.
 */
export interface PathKeyframe {
  frame: number;
  vertices: PathVertex[];
  closed: boolean;
  interpolation?: 'linear' | 'hold';
  /** B62: temporal ease of the morph from this pose to the NEXT one - a named ease or a CSS-style
   *  cubic-bezier quad [x1, y1, x2, y2]. Absent = linear (the B8b behaviour). */
  ease?: EasingName | [number, number, number, number];
  /** B62: 'auto' = match the next pose's start point and winding to this one before morphing (no
   *  twisting rect -> circle). Absent = index-0 correspondence (B8b, unchanged).
   *  B76: 'vertices' = when the next pose has the same vertex count, move each vertex (and its bezier
   *  handles) straight to the same-index vertex of the next pose, like an After Effects path keyframe: an
   *  anchor drag stays a drag (no arc-length resampling, corners stay sharp, the vertex count is kept). */
  align?: 'auto' | 'vertices';
  /** B83: extra closed contours of this pose (holes and islands, filled even-odd with `vertices`).
   *  When ANY pose of a layer carries them, the poses drive the layer's contours and the static
   *  `PolygonShape.holes` is ignored; contours are paired between poses, an unpaired one shrinks to /
   *  grows from its own centre. Absent on every pose = the static holes (old projects, unchanged). */
  holes?: PathVertex[][];
}

export interface PolygonShape {
  type: 'polygon';
  vertices: PathVertex[];
  /** Optional animated outline (shape morph). Absent → the static `vertices` are used (unchanged). */
  pathKeyframes?: PathKeyframe[];
  closed: boolean;
  fillColor: Vec4;
  strokeColor: Vec4;
  strokeWidth: AnimatableProperty;
  /** Dash pattern [on, off, …] in px (B8c). Empty/absent → solid stroke. */
  strokeDash?: number[];
  /** Animatable shift of the dash pattern along the path (marching ants). Only used with strokeDash. */
  dashOffset?: AnimatableProperty;
  lineCap?: LineCap;
  lineJoin?: LineJoin;
  /**
   * Optional inner sub-contours (M17 outlined text): the counters of glyphs like o/a/e/B.
   * Each is a closed `PathVertex[]` in the same local space as `vertices`; the tessellator
   * fills `vertices` minus `holes` (even-odd). Absent for ordinary single-contour shapes.
   */
  holes?: PathVertex[][];
  /** Fill rule when `holes` are present. Defaults to 'evenodd'. */
  fillRule?: 'evenodd' | 'nonzero';
}

export type ShapeGeometry = RectangleShape | CircleShape | StarShape | PolygonShape;

// ─── Material Fill System (multi-layer gradient) ───

/** B74: 'conic' = an angular sweep around a centre (hue wheels, progress rings). */
export type MaterialGradientType = 'linear' | 'radial' | 'conic';

export type MaterialLinearDirection =
  | 'top-to-bottom' | 'bottom-to-top'
  | 'left-to-right' | 'right-to-left'
  | 'diagonal-tl-br' | 'diagonal-tr-bl';

export type MaterialRadialType =
  | 'center' | 'top-left' | 'top-right'
  | 'bottom-left' | 'bottom-right';

export type MaterialBlendMode =
  | 'normal' | 'multiply' | 'screen' | 'overlay'
  | 'darken' | 'lighten' | 'color-dodge' | 'color-burn'
  | 'hard-light' | 'soft-light' | 'difference' | 'exclusion';

export interface MaterialColorStop {
  id: string;
  color: string;
  opacity: number;
  position: number;
}

export interface MaterialFillLayer {
  id: string;
  type: MaterialGradientType;
  colorStops: MaterialColorStop[];
  direction?: MaterialLinearDirection;
  radialType?: MaterialRadialType;
  /** Linear: direction in degrees. Conic (B74): start angle in degrees (0 = 12 o'clock, clockwise). */
  angle?: number;
  /** B74: conic / radial centre in the shape box (0..1); overrides radialType when both are set. */
  centerX?: number;
  centerY?: number;
  blendMode: MaterialBlendMode;
  opacity: number;
}

export interface ShapeMaterialConfig {
  enabled: boolean;
  layers: MaterialFillLayer[];
}

// ─── Pattern Fill System ───

export type ShapePatternType = 'dots' | 'lines' | 'grid' | 'diagonal' | 'chevron' | 'custom';

export interface ShapePatternConfig {
  enabled: boolean;
  patternType: ShapePatternType;
  color: string;
  backgroundColor: string;
  size: number;
  spacing: number;
  angle: number;
  opacity: number;
  customSvg?: string;
}

// ─── Masking System ───
// A mask clips its owning layer's output via an analytic shape evaluated in the
// fragment shader (composition space). Multiple masks per layer are supported by
// the data model; v1 edits the first enabled mask.

export type MaskType = 'rectangle' | 'ellipse' | 'star' | 'polygon';

/**
 * How a mask combines with the masks above it (B10e, After Effects mask modes). Masks are applied top
 * to bottom; a stack whose first mask is subtract / intersect / darken starts from the full layer,
 * otherwise from nothing. Absent = 'intersect' (the legacy multiply), so older projects are unchanged.
 */
export type MaskMode = 'add' | 'subtract' | 'intersect' | 'lighten' | 'darken' | 'difference';

/**
 * Refine Edge (B10e): a colour-aware pass over the matte edge of an image / video layer's masks. In a
 * band of `radius` px around the combined mask outline, each pixel's alpha is re-estimated from the
 * footage itself (foreground colour sampled just inside the edge, background just outside), so a rough
 * roto snaps to the real subject edge and keeps soft detail. `contrast` hardens the classified edge and
 * `decontaminate` strips the old background's colour from edge pixels.
 */
export interface RefineEdge {
  enabled: boolean;
  radius: number;
  contrast: number;
  decontaminate: number;
}

/**
 * Pixel-block dissolve / build-on (B54). A mask carrying `blocks` is a seeded block pattern instead of
 * an analytic shape: its rectangle (position / size / rotation) is the block grid's region (the grid
 * starts at the region's top-left corner, blocks are `size` px squares in comp space and the grid
 * continues past the region, so nothing outside it is clipped). Each block gets a threshold in [0, 1)
 * from its order (seeded random, directional sweep or centre-out, `jitter` mixes randomness into the
 * last two); at `progress` p a block is shown when threshold < p ('in' = build-on) or hidden ('out' =
 * dissolve). Evaluated per pixel in the mask WGSL (core/maskCoverage.ts is the CPU twin), so it works
 * on every masked pipeline. Frame-pure: an integer hash of (seed, block index), no Math.random.
 */
export type PixelBlockOrder = 'random' | 'directional' | 'center';

export interface MaskBlocks {
  /** Block edge in comp px (>= 1). */
  size: number;
  /** Integer seed (0 .. 2^24 - 1) of the block thresholds. */
  seed: number;
  order: PixelBlockOrder;
  /** Directional order: sweep direction in degrees (0 = left to right, 90 = top to bottom). */
  angle: number;
  /** 0..1 randomness mixed into the directional / centre order (ignored by random). */
  jitter: number;
  /** 'in' = blocks appear as progress goes 0 -> 1 (build-on); 'out' = they disappear (dissolve). */
  direction: 'in' | 'out';
  /** 0..1, keyframable (agent.pixelBlockReveal keys it). */
  progress: AnimatableProperty;
}

export interface ResolvedMaskBlocks {
  size: number;
  seed: number;
  order: PixelBlockOrder;
  angle: number;
  jitter: number;
  direction: 'in' | 'out';
  progress: number;
}

export interface Mask {
  id: string;
  name: string;
  type: MaskType;
  enabled: boolean;
  inverted: boolean;
  // Composition-space center.
  position: AnimatableProperty;
  // Full width/height (for star/polygon the .x component is the outer diameter).
  size: AnimatableProperty;
  rotation: AnimatableProperty;
  feather: AnimatableProperty;
  opacity: AnimatableProperty;
  points: number;
  innerRadius: AnimatableProperty;
  // ── Freeform path mask (B10c, foundation) ── Optional bezier outline + optional per-vertex feather.
  // When present the mask is a freeform path (animated via `pathKeyframes`, reusing B8b's morph). The
  // resolver evaluates these into ResolvedMask; the freeform coverage SHADER is the remaining browser
  // step, so nothing authors these yet - existing parametric masks are unaffected.
  vertices?: PathVertex[];
  pathKeyframes?: PathKeyframe[];
  feathers?: number[]; // per-vertex feather in px; absent → the single `feather` applies uniformly
  // B10e: how this mask combines with the masks above it. Absent = 'intersect' (legacy multiply).
  mode?: MaskMode;
  // B10e: grow (+) or choke (-) the edge in px without redrawing the outline (AE Mask Expansion).
  expansion?: AnimatableProperty;
  // B54: pixel-block dissolve / build-on. When present the mask is the seeded block pattern (the
  // rectangle is its region; feather / expansion / vertices are ignored). Absent = an ordinary mask.
  blocks?: MaskBlocks;
}

export interface ResolvedMask {
  type: MaskType;
  centerX: number;
  centerY: number;
  sizeX: number;
  sizeY: number;
  rotation: number;
  feather: number;
  invert: boolean;
  opacity: number;
  points: number;
  innerRadius: number;
  // Freeform path mask (B10c): the evaluated bezier outline + per-vertex feather for this frame.
  // Present only for path masks; the coverage shader that consumes them is browser-gated.
  vertices?: PathVertex[];
  feathers?: number[];
  // B10e: combine mode (absent = 'intersect') and the evaluated edge expansion in px (absent = 0).
  mode?: MaskMode;
  expansion?: number;
  // B54: the evaluated pixel-block pattern (present only on a blocks mask).
  blocks?: ResolvedMaskBlocks;
  // B101: a straight-edged outline (every handle zero, e.g. a shatter piece): packed as a polyline (3 floats
  // per vertex, exact for straight edges) instead of beziers. Absent = the usual freeform packing.
  polygon?: boolean;
}

// A keyframeable 2.5D projected shadow. The shadow is rendered as a separate
// pass off the layer's isolated texture: its alpha is skewed/projected away
// from an anchor based on a virtual light, tinted, then blurred.
export interface LayerShadow {
  enabled: boolean;
  onlyShadow: boolean;
  color: Vec4;
  lightAngle: number;
  lightDistance: number;
  shadowScale: number;
  blurRadius: number;
}

// 'bloom' is a multi-scale glow; it renders as a broad image glow today and upgrades to a true
// downsample pyramid in B12-gpu (browser-gated).
export type GlowMode = 'image' | 'outer' | 'inner' | 'bloom';

export interface LayerGlow {
  enabled: boolean;
  mode: GlowMode;
  onlyGlow: boolean;
  color: Vec4;
  intensity: number;
  radius: number;
  threshold: number;
  /** Which filter-panel "wire" filter (glow/bloom/softGlow/…) authored this, so
   * the panel can read its slider back unambiguously. Ignored by the renderer. */
  variant?: string;
  // B12 light-finishing params. Persist + resolve now; the passes that consume them (light wrap,
  // star glints) are browser-gated (B12-gpu). Absent/0 = off, so existing glow is unaffected.
  /** Background light bleeding onto the subject's edges (0..1). */
  lightWrap?: number;
  /** Number of star-glint spokes (0 = no glints). */
  glints?: number;
  /** Glint spoke length (resolution-relative, 0..100). */
  glintLength?: number;
  /** Glint rotation in degrees. */
  glintAngle?: number;
}

// 'spin' (B91): a rotational blur around centerX / centerY (strength = the total arc in degrees);
// 'radial' is the zoom blur (samples along the line to the centre).
export type BlurType = 'gaussian' | 'directional' | 'radial' | 'kawase' | 'spin';

export interface LayerBlur {
  enabled: boolean;
  type: BlurType;
  radius: number;
  angle: number;
  centerX: number;
  centerY: number;
  strength: number;
  passes: number;
  /** Which filter-panel "wire" filter (gaussianBlur/boxBlur/…) authored this, so
   * the panel can read its slider back unambiguously. Ignored by the renderer. */
  variant?: string;
}

// ─── Path modifier stack (B8a) ───
// Non-destructive operators applied to a shape's path at RESOLVE time, in order. Only meaningful on
// `polygon` (pen-path) shapes for now; the pure maths lives in `core/shapeModifiers.ts`. With no
// modifiers present the resolver returns the original vertices untouched (byte-identical).

/** Trim Paths - reveal only a sub-length of the outline (draw-on). All fractions 0..1. */
export interface TrimPathsModifier {
  type: 'trim';
  enabled: boolean;
  start: AnimatableProperty;  // fraction of total length where the visible span begins
  end: AnimatableProperty;    // fraction where it ends
  offset: AnimatableProperty; // shifts the span along the path (wraps on closed paths)
}

/** Offset Paths - parallel inset/outset of the outline. `amount` in px (+ outset / − inset). */
export interface OffsetPathsModifier {
  type: 'offset';
  enabled: boolean;
  amount: AnimatableProperty;
}

/** Roughen - seeded per-point displacement along the normal for a jagged edge. `amount` in px. */
export interface RoughenModifier {
  type: 'roughen';
  enabled: boolean;
  amount: AnimatableProperty;
  seed: number;
}

/** Pucker & Bloat - bow each edge outward (bloat, +) or inward (pucker, −) while anchors stay put.
 *  `amount` is the peak edge displacement in px. */
export interface PuckerBloatModifier {
  type: 'puckerBloat';
  enabled: boolean;
  amount: AnimatableProperty;
}

export type ShapeModifier = TrimPathsModifier | OffsetPathsModifier | RoughenModifier | PuckerBloatModifier;
export type ShapeModifierType = ShapeModifier['type'];

/**
 * In-shape Repeater (B8d) - AE Repeater / clone-in-place. Draws `copies` transformed copies of the
 * shape, each accumulating the per-copy offset/rotation/scale (radial arrays, spirals) with an opacity
 * ramp. Expanded at resolve time into N copies (the cloner-stamp pattern); absent → a single shape.
 */
export interface ShapeRepeater {
  enabled: boolean;
  copies: AnimatableProperty;       // number of copies (rounded, capped)
  offsetX: AnimatableProperty;      // per-copy position delta X (px)
  offsetY: AnimatableProperty;      // per-copy position delta Y (px)
  rotation: AnimatableProperty;     // per-copy rotation delta (deg)
  scale: AnimatableProperty;        // per-copy scale multiplier (1 = none)
  startOpacity: AnimatableProperty; // opacity of the first copy (0..1)
  endOpacity: AnimatableProperty;   // opacity of the last copy (0..1)
}

export interface ShapeLayer {
  id: string;
  type: 'shape';
  name: string;
  parentId: string | null;
  trackId: string | null;
  visible: boolean;
  locked: boolean;
  effectsEnabled?: boolean;
  motionBlur?: boolean;
  motionBlurShutter?: number;
  shadow?: LayerShadow;
  glow?: LayerGlow;
  blur?: LayerBlur;
  /** B33/B47/B50 animated overrides of static colour / effect fields (core/animProps.ts). */
  animProps?: LayerAnimProps;
  is3D?: boolean;
  blendMode: BlendMode;
  transform: Transform;
  masks?: Mask[];
  /** Track matte (B10b): this layer is matted by the layer directly above (its alpha/luma). */
  trackMatte?: TrackMatteMode;
  shape: ShapeGeometry;
  /** Ordered non-destructive path operators (trim / offset / roughen). See ShapeModifier. */
  modifiers?: ShapeModifier[];
  /** In-shape Repeater - draws N accumulated copies of the shape (B8d). Absent → one shape. */
  repeater?: ShapeRepeater;
  materialConfig?: ShapeMaterialConfig;
  strokeMaterialConfig?: ShapeMaterialConfig;
  patternFill?: ShapePatternConfig;
  /** M21 - linked color styles for fill/stroke (resolve reads through the style). */
  fillStyleId?: string;
  strokeStyleId?: string;
  /** B38 frosted / liquid glass: blur (+ bend, brighten, highlight) the composite below, clipped to
   *  the shape's outline (core/effects/glass.ts). Absent = an ordinary shape. */
  glass?: ShapeGlass;
  inPoint: number;
  outPoint: number;
}

/**
 * B38 glass material on a shape layer. The renderer runs it as an adjustment pass just below the shape:
 * the composite under the shape is brightened / saturated, blurred, bent near the edge and given a
 * rim highlight, then mixed back inside the shape outline (core/effects/glass.ts builds the pass from
 * the resolved shape). The shape itself draws on top as usual, so its fill is the glass tint and its
 * stroke the light edge.
 */
export interface ShapeGlass {
  enabled: boolean;
  /** Backdrop blur radius, px (keyframable). */
  blur: AnimatableProperty;
  /** Edge bend of the backdrop, px (0 = none; keyframable). Positive pulls the scene from just outside
   *  the edge inward, like the rim of a lens. */
  refraction: AnimatableProperty;
  /** Rim highlight strength 0..1 (keyframable). */
  highlight: AnimatableProperty;
  /** Direction the light comes from, degrees (screen, Y down: -90 = from the top; keyframable: a
   *  rotating angle sweeps the highlight around the rim). */
  lightAngle: AnimatableProperty;
  /** Width of the bent / highlighted rim band inside the edge, px. */
  edgeWidth: number;
  /** Basic filters on the backdrop before the blur (-1..1, 0 = unchanged). */
  brightness: number;
  saturation: number;
}

/** B38: a shape's glass resolved for one frame (numbers only). */
export interface ResolvedGlass {
  blur: number;
  refraction: number;
  highlight: number;
  lightAngle: number;
  edgeWidth: number;
  brightness: number;
  saturation: number;
}

export type TextSplitMode = 'character' | 'word' | 'line';

/**
 * What a text ANIMATOR's range selector counts as one unit. The explode split modes, plus After
 * Effects' "Characters Excluding Spaces": every non-whitespace character is a unit and whitespace
 * rides with the character before it, so a reveal never stalls on a space.
 */
export type TextAnimatorSplitMode = TextSplitMode | 'characterNoSpaces';

/** Per-unit property deltas an animator applies, scaled by the selector weight (value = base + delta·weight). */
export interface TextAnimatorDelta {
  /** Opacity multiplier delta: opacity *= (1 + this·weight). -1 → fully transparent at full weight. */
  opacity?: number;
  /** Position offset in px at full weight. */
  position?: Vec2;
  /** Fractional scale delta per axis: scale *= (1 + this·weight). */
  scale?: Vec2;
  /** Rotation in degrees at full weight (Z / in-plane). */
  rotation?: number;
  /** Per-character 3D out-of-plane rotation in degrees at full weight (B9c). Needs a 3D text layer. */
  rotationX?: number;
  rotationY?: number;
  /** Per-character gaussian blur radius in px at full weight (B9d) - e.g. blur-in reveals. */
  blur?: number;
  /**
   * Tracking in em (a fraction of the font size) at full weight, like AE's animator "Tracking Amount"
   * (which is in 1/1000 em): extra space after each selected unit, so later glyphs shift and the line
   * re-aligns (centre text stays centred). About -0.55 (minus one average advance) collapses the
   * letters onto one point - the "tracking burst" reveal - at any font size.
   */
  tracking?: number;
  /**
   * Fill colour (straight RGBA 0..1) at full weight (B36): each glyph's fill mixes from its own colour
   * towards this one by the selector weight, in linear light (stacked animators mix in order). A
   * gradient text fill is drawn as-is (the colour applies to solid fills).
   */
  fillColor?: Vec4;
  /** Horizontal skew in degrees at full weight (B36); positive leans the glyph top to the right. */
  skew?: number;
  /**
   * Seeded scatter in px at full weight (B36): each unit moves by its own random offset in
   * [-scatter, +scatter] per axis (seeded by selector.seed and the unit index, frame-pure), so a
   * reveal can fly letters in from scattered positions.
   */
  scatter?: Vec2;
}

/**
 * A text animator: a range selector (reused from src/text/rangeSelector) over a split unit
 * (character/word/line) plus the property deltas it drives. Keyframe `offset` for a time-based
 * reveal - when present it overrides selector.offset per frame. Multiple animators stack
 * (positions/rotations add; scale/opacity multiply).
 */
export interface TextAnimator {
  enabled: boolean;
  splitMode: TextAnimatorSplitMode;
  selector: RangeSelectorConfig;
  /** Optional keyframed override of selector.offset (the reveal driver). */
  offset?: AnimatableProperty;
  /** Optional keyframed overrides of selector.start / selector.end (B36), like `offset`. */
  start?: AnimatableProperty;
  end?: AnimatableProperty;
  delta: TextAnimatorDelta;
}

/**
 * Text Decode / scramble (B9) - unrevealed glyphs flicker through random characters and lock to the
 * real letter as `progress` (0..1, keyframe it) sweeps left→right. Frame-deterministic (seeded). See
 * core/textDecode.ts. Applied at resolve time via the existing per-glyph stamp path (no render change).
 */
export interface TextDecode {
  enabled: boolean;
  progress: AnimatableProperty; // 0 = all scrambled, 1 = fully revealed
  charset: string;              // scramble alphabet
  seed: number;
  scrambleHold: number;         // frames each random char holds (flicker speed), >= 1
}

/**
 * B35 - a typing caret on a text layer: one rectangle stamp after the last revealed glyph (the type-on
 * head), resolved per frame in core/textCaret.ts (frame-pure: blink is a function of the frame only).
 * Single-line text (the same limit as the per-glyph stamps). Sizes are comp px at scale 1.
 */
/**
 * Shatter (B101): the layer breaks into pieces that fly apart (or tiles that fly in / out). Resolve expands
 * the layer into one stamp of its own content per piece, each clipped to the piece's polygon by an extra
 * mask that moves with it (core/destruction/shatter.ts), so a piece shows exactly the pixels it covered in
 * the layer, at any frame, through the normal per-layer pipelines. Frame-pure: every piece is a pure
 * function of (params, piece index, frame), seeded with mulberry32. Absent / disabled = the plain layer.
 */
export type ShatterMode = 'shatter' | 'cards';
export type ShatterCardOrder = 'leftToRight' | 'topToBottom' | 'diagonal' | 'radial' | 'random';

export interface LayerShatter {
  enabled: boolean;
  /** 'shatter' = Voronoi shards blown out from an impact point; 'cards' = a grid of tiles flying in / out. */
  mode: ShatterMode;
  /** Comp frame of the impact (shatter) or of the first tile (cards). Moves with the clip like a keyframe. */
  startFrame: number;
  /** Shatter: Voronoi shard count (2 .. 64). */
  pieces: number;
  /** Integer seed of the shard layout + per-shard speed / spin. */
  seed: number;
  /** Impact point in the layer box, 0..1 (0.5, 0.5 = the centre). Shards fly away from it. */
  impactX: number;
  impactY: number;
  /** Shatter: outward launch speed in comp px per second (each shard 0.6 .. 1.4 x). */
  force: number;
  /** Shatter: maximum spin in degrees per second (each shard -1 .. 1 x). */
  spin: number;
  /** Shatter: downward acceleration in comp px per second squared. */
  gravity: number;
  /** Shatter: blast radius in layer px; shards whose centre lies farther stay in place (0 = all break). */
  radius: number;
  /** Shatter: frames after the impact by which the flying shards have faded out (full opacity for the first
   *  half); 0 = no fade. */
  fadeFrames: number;
  /** Cards: grid columns / rows (cols x rows <= 64). */
  cols: number;
  rows: number;
  /** Cards: which tiles move first. */
  order: ShatterCardOrder;
  /** Cards: 'out' = the layer flies apart into tiles; 'in' = the tiles fly in and assemble it. */
  direction: 'in' | 'out';
  /** Cards: how far a tile travels, comp px. */
  distance: number;
  /** Cards: frames one tile takes. */
  tileFrames: number;
  /** Cards: frames the tile start times spread across (first tile to last). */
  stagger: number;
}

export interface TextCaret {
  enabled: boolean;
  /** 'bar' = thin I-beam line, 'block' = a filled character cell, 'underline' = a low bar under the next cell. */
  style: 'bar' | 'block' | 'underline';
  /** RGBA 0..1; absent = the text fill colour. */
  color?: Vec4;
  /** px; absent = by style (bar 6% of the font size, block / underline 55%). */
  width?: number;
  /** px; absent = by style (bar / block 100% of the font size, underline 8%). */
  height?: number;
  /** px between the last revealed glyph and the caret; absent = 5% (bar) / 4% of the font size. */
  gap?: number;
  /** px vertical nudge (positive = down). */
  offsetY?: number;
  /** Corner radius in px. */
  radius?: number;
  /** Full on/off blink cycles per second (default 1; 0 = always on). */
  blinkRate?: number;
  /** Stay solid while the head is moving through the text (default true), blink before and after. */
  solidWhileTyping?: boolean;
  /** Absolute frame the caret appears from (default: the clip start); the blink cycle starts ON there. */
  startFrame?: number;
  /** Absolute frame the caret is gone from (default: the clip end). */
  endFrame?: number;
  /** B82: a vertical two-colour gradient [top, bottom] (RGBA 0..1) instead of the solid colour (r10's blue -> pink caret). */
  gradient?: [Vec4, Vec4];
}

/**
 * B82 - a per-character typing schedule on a text layer (core/textTyping.ts): character i (an index into
 * the full content, spaces included) is hidden before `frames[i]` and shown from it on, so the reveal can
 * follow any timing (an even rate, an eased rate, a human rhythm). With `arrivalColor` each new character
 * is drawn in that colour on its arrival frame and mixes to its own fill over `arrivalFrames` (r10's
 * "each new character arrives pink and turns white"). Frame-pure; resolved through the per-glyph stamp
 * path like an animator, so the B35 caret rides the head. Absent / disabled = unchanged path.
 */
export interface TextTyping {
  enabled: boolean;
  /** Absolute frame each character appears on (non-decreasing integers). Characters past the end show from the last frame. */
  frames: number[];
  /** RGBA 0..1 a character has on its arrival frame. */
  arrivalColor?: Vec4;
  /** Frames from arrivalColor to the text colour (linear-light mix; 0 / absent = no arrival colour). */
  arrivalFrames?: number;
}

/** Text-on-a-path binding (B9b): which MotionPath to flow glyphs along + orientation/margin. */
export interface TextPathBinding {
  enabled: boolean;
  pathId: string;   // references a MotionPath in composition.motionPaths
  align: boolean;   // rotate each glyph to the path tangent
  margin: number;   // px offset along the path where the text starts
}

export interface TextLayer {
  id: string;
  type: 'text';
  name: string;
  parentId: string | null;
  trackId: string | null;
  visible: boolean;
  locked: boolean;
  effectsEnabled?: boolean;
  motionBlur?: boolean;
  motionBlurShutter?: number;
  shadow?: LayerShadow;
  glow?: LayerGlow;
  blur?: LayerBlur;
  /** B33/B47/B50 animated overrides of static colour / effect fields (core/animProps.ts). */
  animProps?: LayerAnimProps;
  is3D?: boolean;
  blendMode: BlendMode;
  transform: Transform;
  masks?: Mask[];
  /** Track matte (B10b): this layer is matted by the layer directly above (its alpha/luma). */
  trackMatte?: TrackMatteMode;
  content: TextContent;
  layoutConfig: TextLayoutConfig;
  animOverrides: TextAnimatableOverrides;
  /** Per-character animators (range-selector driven). Empty/absent → plain text (unchanged path). */
  animators?: TextAnimator[];
  /** Text Decode / scramble reveal (B9). Absent/disabled → unchanged path. */
  decode?: TextDecode;
  /** B75: styled number counter - rewrites one span's text per frame (core/textCounter.ts). Absent = plain text. */
  counter?: TextCounter;
  /** B77: hold keyframes on the face (family / weight / style) - core/textStyleKeys.ts. Absent = stored style. */
  styleKeys?: TextStyleKeys;
  /** Text on a path (B9b): flow glyphs along a referenced MotionPath (interpreted in layer space).
   *  Absent/disabled → normal linear layout. */
  textPath?: TextPathBinding;
  /**
   * Re-layout hidden glyphs (B45): when on, glyphs an animator hides (opacity 0) take no space and each
   * line re-aligns to its visible glyphs every frame, so a centred type-on / delete stays centred (After
   * Effects keeps the full-line layout, which is the default here too). Absent/false: unchanged path.
   */
  reflowHidden?: boolean;
  /** B35 typing caret after the last revealed glyph (core/textCaret.ts). Absent/disabled → unchanged path. */
  caret?: TextCaret;
  /** B82 per-character typing schedule + arrival colour (core/textTyping.ts). Absent/disabled → unchanged path. */
  typing?: TextTyping;
  /** B101: shatter / card-dance modifier (core/destruction/shatter.ts). Absent / disabled = the plain layer. */
  shatter?: LayerShatter;
  /** M21 - linked color styles for text fill/stroke. */
  fillStyleId?: string;
  strokeStyleId?: string;
  inPoint: number;
  outPoint: number;
}

export interface GroupLayer {
  id: string;
  type: 'group';
  name: string;
  parentId: string | null;
  trackId: string | null;
  visible: boolean;
  locked: boolean;
  effectsEnabled?: boolean;
  motionBlur?: boolean;
  motionBlurShutter?: number;
  is3D?: boolean;
  blendMode: BlendMode;
  transform: Transform;
  collapsed: boolean;
  inPoint: number;
  outPoint: number;
}

export interface VideoLayer {
  id: string;
  type: 'video';
  name: string;
  parentId: string | null;
  trackId: string | null;
  visible: boolean;
  locked: boolean;
  /** Corner-resize keeps the source aspect ratio unless this is explicitly false (default: locked). */
  lockAspect?: boolean;
  effectsEnabled?: boolean;
  motionBlur?: boolean;
  motionBlurShutter?: number;
  shadow?: LayerShadow;
  glow?: LayerGlow;
  blur?: LayerBlur;
  /** B33/B47/B50 animated overrides of static colour / effect fields (core/animProps.ts). */
  animProps?: LayerAnimProps;
  is3D?: boolean;
  blendMode: BlendMode;
  transform: Transform;
  masks?: Mask[];
  /** Track matte (B10b): this layer is matted by the layer directly above (its alpha/luma). */
  trackMatte?: TrackMatteMode;
  /** Refine Edge (B10e): colour-aware refinement of the masks' matte edge. */
  refineEdge?: RefineEdge;
  /** B101: shatter / card-dance modifier (core/destruction/shatter.ts). Absent / disabled = the plain layer. */
  shatter?: LayerShatter;
  /** B91: the effect stack directly on the footage (grade, sharpen, key, warp; core/effects/effectRegistry).
   *  Absent / empty = the untouched video path. */
  effects?: LayerEffect[];
  /** B91: basic filters (brightness / contrast / saturation / exposure / gamma). Partial: the Filters panel
   *  sets one key at a time; absent keys are identity. */
  filters?: Partial<ImageFilters>;
  video: {
    assetId: string;
    sourceWidth: number;
    sourceHeight: number;
    sourceDuration: number;
    sourceFrameRate: number;
    startOffset: number;
    playbackRate: number;
    muted: boolean;
    playbackMode: VideoPlaybackMode;
    proxyScale: number;
    /** When set, the clip is frozen on this source frame for its whole duration. */
    freezeSourceFrame?: number;
    /** When true, the clip plays its frames in reverse over its comp range. */
    reversed?: boolean;
    /**
     * Animated Time Remap: a keyframable curve mapping composition time → SOURCE time (in seconds).
     * When present it supersedes `playbackRate` / `reversed` / `freezeSourceFrame` - ease its keyframes
     * for speed ramps (fast↔slow↔fast), flatten a span to freeze, or descend to play backwards.
     * Absent = the classic constant-rate path.
     */
    timeRemap?: AnimatableProperty;
    /**
     * B93: gain of the clip's embedded audio (linear 0..2 like an audio layer's volume, keyframable).
     * Absent = 1 (unity), so older projects sound the same.
     */
    volume?: AnimatableProperty;
    /**
     * Frame Mix (frame blending): when true, a retimed/slowed clip cross-dissolves the two adjacent
     * source frames instead of hard-cutting to one, so slow motion doesn't stutter. Off = crisp
     * single-frame (the classic behaviour). Optical-flow interpolation is a separate feature.
     */
    frameBlend?: boolean;
    /**
     * How a frame-blended clip fills between source frames: 'mix' = linear cross-dissolve (B5b,
     * default); 'flow' = the LIVE per-pixel optical-flow warp (B6b, a single-level estimate: fine for
     * small motion, falls back to the crisp frame when the GPU pass is unavailable). For clean slow
     * motion bake flow frames (`flowBake`), which take precedence inside their range. Only meaningful
     * when frameBlend.
     */
    retimeInterp?: RetimeInterp;
    /**
     * B98: baked optical-flow in-betweens for source frames startFrame..endFrame (a separate video
     * asset, `factor` frames per source frame; core/flow/flowBake.ts). Wherever the clip's source
     * position falls inside that range the resolver draws the bake instead of the source, so slow
     * motion / Time Remap shows real interpolated frames. Absent = the source path, unchanged.
     */
    flowBake?: VideoFlowBake;
  };
  inPoint: number;
  outPoint: number;
}

/** B98: a baked optical-flow slow-motion asset for a source range of a video layer (see VideoLayer.video.flowBake). */
export interface VideoFlowBake {
  /** The bake video asset: frame k shows source position startFrame + k / factor. */
  assetId: string;
  /** Source frames (decoder indices) the bake covers, inclusive; endFrame > startFrame. */
  startFrame: number;
  endFrame: number;
  /** Bake frames per source frame (2..16). */
  factor: number;
  /** Flow quality the bake was made with (informational). */
  quality?: 'draft' | 'standard' | 'high';
}

// How a video clip's source frames are made available for playback:
//  - 'proxy'   : decode at a reduced resolution for smooth editing (export
//                still uses full resolution).
//  - 'upfront' : pre-decode the entire clip into a frame cache before editing.
//  - 'wait'    : decode on demand; playback holds rather than skipping frames.
export type VideoPlaybackMode = 'wait' | 'upfront' | 'proxy';

export interface ImageFilters {
  brightness: number;
  contrast: number;
  saturation: number;
  exposure: number;
  gamma: number;
}

// One entry in an image layer's ordered effect stack. `type` is a frozen numeric
// id from the effect registry (core/effects/effectRegistry) that maps to a WGSL
// shader case; `params` are static scalars (up to 7) whose meaning the registry
// defines. This generic stack is how the catalog of image filters is rendered
// without a uniform field per filter.
export interface LayerEffect {
  type: number;
  enabled: boolean;
  params: number[];
}

export interface ColorWheelValues {
  r: number;
  g: number;
  b: number;
  intensity: number;
  luminance: number;
}

export interface ImageColorCorrection {
  lift: ColorWheelValues;
  gamma: ColorWheelValues;
  gain: ColorWheelValues;
  offset: ColorWheelValues;
  temperature: number;
  tint: number;
  vibrance: number;
  saturation: number;
  contrast: number;
  pivot: number;
}

export interface ImageLayer {
  id: string;
  type: 'image';
  name: string;
  parentId: string | null;
  trackId: string | null;
  visible: boolean;
  locked: boolean;
  /** Corner-resize keeps the source aspect ratio unless this is explicitly false (default: locked). */
  lockAspect?: boolean;
  effectsEnabled?: boolean;
  motionBlur?: boolean;
  motionBlurShutter?: number;
  shadow?: LayerShadow;
  glow?: LayerGlow;
  blur?: LayerBlur;
  /** B33/B47/B50 animated overrides of static colour / effect fields (core/animProps.ts). */
  animProps?: LayerAnimProps;
  is3D?: boolean;
  blendMode: BlendMode;
  transform: Transform;
  masks?: Mask[];
  /** Track matte (B10b): this layer is matted by the layer directly above (its alpha/luma). */
  trackMatte?: TrackMatteMode;
  /** Refine Edge (B10e): colour-aware refinement of the masks' matte edge. */
  refineEdge?: RefineEdge;
  /** B101: shatter / card-dance modifier (core/destruction/shatter.ts). Absent / disabled = the plain layer. */
  shatter?: LayerShatter;
  image: {
    assetId: string;
    sourceWidth: number;
    sourceHeight: number;
    format: string;
    fileSize: number;
  };
  filters: ImageFilters;
  colorCorrection: ImageColorCorrection;
  effects?: LayerEffect[];
  inPoint: number;
  outPoint: number;
}

export interface AudioLayer {
  id: string;
  type: 'audio';
  name: string;
  parentId: string | null;
  trackId: string | null;
  visible: boolean;
  locked: boolean;
  effectsEnabled?: boolean;
  motionBlur?: boolean;
  motionBlurShutter?: number;
  is3D?: boolean;
  blendMode: BlendMode;
  transform: Transform;
  audio: {
    assetId: string;
    sourceDuration: number;
    sampleRate: number;
    channels: number;
    // Offset into the source, in composition frames. Source time 0 aligns with
    // (inPoint - startOffset). Mirrors VideoLayer.video.startOffset so audio
    // clips can be trimmed/split to play an arbitrary sub-region of their source.
    startOffset: number;
    muted: boolean;
    volume: AnimatableProperty;
    pitch: AnimatableProperty;
  };
  inPoint: number;
  outPoint: number;
}

export interface ParticleLayer {
  id: string;
  type: 'particle';
  name: string;
  parentId: string | null;
  trackId: string | null;
  visible: boolean;
  locked: boolean;
  effectsEnabled?: boolean;
  motionBlur?: boolean;
  motionBlurShutter?: number;
  is3D?: boolean;
  blendMode: BlendMode;
  transform: Transform;
  particle: {
    preset: string;
    seed: number;
    emitterConfig: string;
  };
  inPoint: number;
  outPoint: number;
}

export interface AnimationItemLayer {
  id: string;
  type: 'animationItem';
  name: string;
  parentId: string | null;
  trackId: string | null;
  visible: boolean;
  locked: boolean;
  effectsEnabled?: boolean;
  motionBlur?: boolean;
  motionBlurShutter?: number;
  is3D?: boolean;
  blendMode: BlendMode;
  transform: Transform;
  animationItem: {
    itemType: string;
    configJSON: string;
    dataSourceJSON: string;
  };
  inPoint: number;
  outPoint: number;
}

export interface FieldSampledLayer {
  id: string;
  type: 'fieldSampled';
  name: string;
  parentId: string | null;
  trackId: string | null;
  visible: boolean;
  locked: boolean;
  effectsEnabled?: boolean;
  motionBlur?: boolean;
  motionBlurShutter?: number;
  is3D?: boolean;
  blendMode: BlendMode;
  transform: Transform;
  fieldSampled: {
    configJSON: string;
  };
  inPoint: number;
  outPoint: number;
}

// GPU-style procedural pattern generator (waves / plasma / kaleidoscope / mosaic). Config is an
// opaque JSON blob (src/patterns/); the layer rasterizes to a full-frame texture composited through
// the image pipeline (like fieldSampled). Frame-pure: the pattern is a function of localFrame only.
export interface GenerativePatternLayer {
  id: string;
  type: 'generativePattern';
  name: string;
  parentId: string | null;
  trackId: string | null;
  visible: boolean;
  locked: boolean;
  effectsEnabled?: boolean;
  motionBlur?: boolean;
  motionBlurShutter?: number;
  is3D?: boolean;
  shadow?: LayerShadow;
  glow?: LayerGlow;
  blur?: LayerBlur;
  /** B33/B47/B50 animated overrides of static colour / effect fields (core/animProps.ts). */
  animProps?: LayerAnimProps;
  blendMode: BlendMode;
  transform: Transform;
  // Bounded like a rectangle: the pattern is generated only inside width×height (movable via the
  // transform, resizable via the bounding box, maskable via `masks`).
  width: AnimatableProperty;
  height: AnimatableProperty;
  masks?: Mask[];
  /** Track matte (B10b): this layer is matted by the layer directly above (its alpha/luma). */
  trackMatte?: TrackMatteMode;
  // Keyframeable pattern knobs - override the static config values when animated (frequency, rotation,
  // domain-warp, contrast). Seeded from the config; the render reads these, not the config copies.
  patternAnim: {
    scale: AnimatableProperty;
    rotation: AnimatableProperty;
    warp: AnimatableProperty;
    contrast: AnimatableProperty;
  };
  generativePattern: {
    configJSON: string;
  };
  inPoint: number;
  outPoint: number;
}

export interface LottieIconLayer {
  id: string;
  type: 'lottieIcon';
  name: string;
  parentId: string | null;
  trackId: string | null;
  visible: boolean;
  locked: boolean;
  effectsEnabled?: boolean;
  motionBlur?: boolean;
  motionBlurShutter?: number;
  shadow?: LayerShadow;
  glow?: LayerGlow;
  blur?: LayerBlur;
  /** B33/B47/B50 animated overrides of static colour / effect fields (core/animProps.ts). */
  animProps?: LayerAnimProps;
  is3D?: boolean;
  blendMode: BlendMode;
  transform: Transform;
  masks?: Mask[];
  /** Track matte (B10b): this layer is matted by the layer directly above (its alpha/luma). */
  trackMatte?: TrackMatteMode;
  lottieIcon: {
    jsonPath: string;
    jsonData: string;
    totalFrames: number;
    frameRate: number;
    sourceWidth: number;
    sourceHeight: number;
    startFrame: number;
    color: string;
  };
  inPoint: number;
  outPoint: number;
}

// ─── Layout Object Types ───

export type SizeValue =
  | { type: 'fixed'; value: number }
  | { type: 'wrapContent' }
  | { type: 'fillParent'; fraction?: number };

export type EdgeInsets = { top: number; right: number; bottom: number; left: number };

export type MainAxisAlignment = 'start' | 'end' | 'center' | 'spaceBetween' | 'spaceAround' | 'spaceEvenly';
export type CrossAxisAlignment = 'start' | 'end' | 'center' | 'stretch' | 'baseline';

export interface LayoutParams {
  width: SizeValue;
  height: SizeValue;
  minWidth?: number;
  maxWidth?: number;
  minHeight?: number;
  maxHeight?: number;
  spacing: number;
  padding: EdgeInsets;
  mainAxisAlignment: MainAxisAlignment;
  crossAxisAlignment: CrossAxisAlignment;
  overflowBehavior: 'clip' | 'visible' | 'scroll';
  background: string | null;
  borderRadius: number;
  borderColor: string | null;
  borderWidth: number;
  opacity: number;
  gridColumns?: number;
  gridHGap?: number;
  gridVGap?: number;
  gridHAlign?: 'start' | 'center' | 'end';
  gridVAlign?: 'start' | 'center' | 'end';
}

export interface ChildLayoutOverride {
  grow: number;
  shrink: number;
  minWidth?: number;
  maxWidth?: number;
  minHeight?: number;
  maxHeight?: number;
  alignSelf?: CrossAxisAlignment;
  margin: EdgeInsets;
  layoutVisibility: 'visible' | 'invisible' | 'gone';
}

export interface ComputedChildRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ComputedLayout {
  containerSize: { width: number; height: number };
  childRects: Record<string, ComputedChildRect>;
}

export interface LayoutObjectLayer {
  id: string;
  type: 'hbox' | 'vbox' | 'grid';
  name: string;
  parentId: string | null;
  trackId: string | null;
  visible: boolean;
  locked: boolean;
  effectsEnabled?: boolean;
  motionBlur?: boolean;
  motionBlurShutter?: number;
  is3D?: boolean;
  blendMode: BlendMode;
  transform: Transform;
  children: string[];
  layoutParams: LayoutParams;
  childOverrides: Record<string, ChildLayoutOverride>;
  computedLayout: ComputedLayout | null;
  inPoint: number;
  outPoint: number;
}

// ─── Layout Container (spatial/path-based layout) ───

export type ContainerShapeType = 'rectangle' | 'circle' | 'customVector';
export type ContainerDistributionMode = 'border' | 'interior' | 'center' | 'vertices' | 'evenDistribution';

export interface ContainerShapeConfig {
  type: ContainerShapeType;
  width: number;
  height: number;
  radius: number;
  vertices: PathVertex[];
  closed: boolean;
}

export interface ContainerChildEntry {
  id: string;
  normalizedPosition: number;
}

export interface ContainerComputedData {
  pathLength: number;
  center: Vec2;
  bounds: { x: number; y: number; width: number; height: number };
  childPositions: Record<string, { x: number; y: number; angle: number }>;
}

export interface LayoutContainerLayer {
  id: string;
  type: 'layoutContainer';
  name: string;
  parentId: string | null;
  trackId: string | null;
  visible: boolean;
  locked: boolean;
  effectsEnabled?: boolean;
  motionBlur?: boolean;
  motionBlurShutter?: number;
  is3D?: boolean;
  blendMode: BlendMode;
  transform: Transform;
  containerShape: ContainerShapeConfig;
  distributionMode: ContainerDistributionMode;
  spacing: number;
  padding: number;
  rotationOffset: number;
  // When true, children distributed along the container's path/edge are
  // rotated to follow the local tangent (path-tangent orientation).
  followPathRotation?: boolean;
  children: ContainerChildEntry[];
  computedData: ContainerComputedData | null;
  inPoint: number;
  outPoint: number;
}

/** Optional time-remap of a precomp layer into its referenced sub-composition. */
export interface PrecompTimeRemap {
  /** Frame offset into the sub-composition at the precomp layer's inPoint. */
  startFrame: number;
  /** Playback speed multiplier (1 = realtime, 0 = frozen, negative = reverse). */
  timeStretch: number;
}

/**
 * A precomposition layer: references another Composition by id and renders it (a
 * nested RenderFrame, resolved recursively at a time-remapped local frame) as a
 * single layer in this composition. Mirrors the common Layer fields (there is no
 * shared BaseLayer interface in this codebase - each variant spells them out).
 */
// --- 2.5D Camera (M1) ---
// One-node = free camera aimed by its own orientation (transform rotationX/Y/Z); two-node =
// aims at a Point of Interest. `zoom` (px) drives the FOV. DOF params are carried + persisted
// now and consumed by the renderer in M5.
export type CameraMode = 'one-node' | 'two-node';

export type FilmSizeAxis = 'horizontal' | 'vertical' | 'diagonal';
export type CameraUnits = 'pixels' | 'inches' | 'millimeters';

export interface CameraSettings {
  mode: CameraMode;
  // Two-node aim target in composition space (x,y from `pointOfInterest`, z from `…Z`).
  pointOfInterest: AnimatableProperty; // vec2
  pointOfInterestZ: AnimatableProperty; // number
  // Lens: AE-style zoom in pixels - the SOLE render-affecting lens field (frame-pure).
  // Focal Length / Angle of View / F-Stop are DERIVED from (zoom, filmSize, comp size) in the
  // dialog + camera3d converters; storing them too would desync under keyframing. See camera3d.ts.
  zoom: AnimatableProperty; // number
  // Static lens paperwork (AE "Camera Settings"): affect only the derived-field DISPLAY, never
  // the render. Optional for back-compat - resolve/validation default them (36 / horizontal / …).
  filmSize?: number; // mm, default 36
  measureFilmSize?: FilmSizeAxis; // which comp dimension the film size maps to; default horizontal
  units?: CameraUnits; // display-only re-expression; default pixels
  // Depth of field.
  dofEnabled: boolean;
  focusDistance: AnimatableProperty; // number, px
  // When true, Focus Distance tracks Zoom (AE "Lock to Zoom") - resolved live, ignoring the
  // stored focusDistance. Default true. Undefined ⇒ off (safe for legacy cameras).
  lockToZoom?: boolean;
  aperture: AnimatableProperty; // number, px (F-Stop = zoom / aperture)
  blurLevel: AnimatableProperty; // number, fraction (1 = 100%)
  // Optional smooth spatial-bezier path: one OUT tangent (world x/y/z, relative to the node) per
  // camera position keyframe frame. The incoming side mirrors it (−tangent) for C1 continuity.
  // Absent / no entry for a frame ⇒ that segment is a straight line (byte-identical to before).
  spatialTangents?: CameraSpatialTangent[];
}

export interface CameraSpatialTangent {
  frame: number;
  tangent: [number, number, number]; // world-space out direction, relative to the keyframe point
}

// A camera is a first-class layer but resolves to View/Projection matrices, not a drawn quad.
// It carries a full Transform (position x/y + positionZ = eye; rotationX/Y/Z = one-node aim).
export interface CameraLayer {
  id: string;
  type: 'camera';
  name: string;
  parentId: string | null;
  trackId: string | null;
  visible: boolean;
  locked: boolean;
  blendMode: BlendMode;
  transform: Transform;
  inPoint: number;
  outPoint: number;
  is3D?: boolean; // always true for a camera; kept for union-access parity
  effectsEnabled?: boolean;
  // Common effect fields so Layer-union member accesses type-check (a camera never draws, so
  // these are inert - it's skipped before the draw/effect path in resolveFrame).
  motionBlur?: boolean;
  motionBlurShutter?: number;
  shadow?: LayerShadow;
  glow?: LayerGlow;
  blur?: LayerBlur;
  /** B33/B47/B50 animated overrides of static colour / effect fields (core/animProps.ts). */
  animProps?: LayerAnimProps;
  masks?: Mask[];
  /** Track matte (B10b): this layer is matted by the layer directly above (its alpha/luma). */
  trackMatte?: TrackMatteMode;
  camera: CameraSettings;
}

export interface PrecompLayer {
  id: string;
  type: 'precomp';
  name: string;
  parentId: string | null;
  trackId: string | null;
  visible: boolean;
  locked: boolean;
  blendMode: BlendMode;
  transform: Transform;
  inPoint: number;
  outPoint: number;
  // Optional common-layer effect fields (so Layer-union accesses type-check).
  effectsEnabled?: boolean;
  motionBlur?: boolean;
  motionBlurShutter?: number;
  shadow?: LayerShadow;
  glow?: LayerGlow;
  blur?: LayerBlur;
  /** B33/B47/B50 animated overrides of static colour / effect fields (core/animProps.ts). */
  animProps?: LayerAnimProps;
  is3D?: boolean;
  masks?: Mask[];
  /** Track matte (B10b): this layer is matted by the layer directly above (its alpha/luma). */
  trackMatte?: TrackMatteMode;
  /** B101: shatter / card-dance modifier (core/destruction/shatter.ts). Absent / disabled = the plain layer. */
  shatter?: LayerShatter;
  /** Registry key of the referenced sub-composition. */
  compositionId: string;
  timeRemap?: PrecompTimeRemap;
  /** B57: effect stack applied to the precomp's rendered texture (warp / spatial / colour slots, like an
   *  image layer). Text / shape layers get effects by being nested in a precomp (agent.applyLayerEffects).
   *  Absent = the texture composites as-is (old projects unchanged). */
  effects?: LayerEffect[];
}

/**
 * Beam / lightning layer (B16): a glowing energy beam or electric bolt between two keyframable
 * endpoints, rendered by the isolated fragment-SDF beam pipeline (B16-gpu-render). Lightning is the
 * same layer fed a seeded midpoint-displacement polyline (frame-pure - the seed mixes in the frame).
 */
export interface BeamLayer {
  id: string;
  type: 'beam';
  name: string;
  parentId: string | null;
  trackId: string | null;
  visible: boolean;
  locked: boolean;
  blendMode: BlendMode;
  transform: Transform;
  inPoint: number;
  outPoint: number;
  // Optional common-layer effect fields (so Layer-union accesses type-check).
  effectsEnabled?: boolean;
  motionBlur?: boolean;
  motionBlurShutter?: number;
  shadow?: LayerShadow;
  glow?: LayerGlow;
  blur?: LayerBlur;
  /** B33/B47/B50 animated overrides of static colour / effect fields (core/animProps.ts). */
  animProps?: LayerAnimProps;
  is3D?: boolean;
  masks?: Mask[];
  trackMatte?: TrackMatteMode;
  // Beam-specific:
  /** Endpoints in composition space (animatable vec2). */
  p1: AnimatableProperty;
  p2: AnimatableProperty;
  /** 'beam' = straight; 'lightning' = jagged seeded bolt. */
  style: 'beam' | 'lightning';
  /** Full beam width, px (animatable). */
  width: AnimatableProperty;
  /** Brightness multiplier feeding the HDR tonemap (animatable). */
  intensity: AnimatableProperty;
  /** Lightning generation (ignored for 'beam'). */
  iterations: number;
  amplitude: number;
  seed: number;
  /** End taper 0..1 (narrow toward the endpoints). */
  taper: number;
  /** Hot core + colored spread, rgba 0..1. */
  coreColor: Vec4;
  glowColor: Vec4;
  /** Glow tightness (higher = tighter halo). */
  glowFalloff: number;
}

/**
 * Adjustment layer (B11b): a content-less, full-frame layer whose effect stack applies to everything
 * rendered BELOW it. It draws nothing itself - its `effects` are composited over the accumulated
 * result of the layers beneath it (see core/effects/adjustmentCoverage for which layers each one
 * covers). Mirrors the common-layer field set; `effects`/`effectsEnabled` are its whole purpose.
 */
export interface AdjustmentLayer {
  id: string;
  type: 'adjustment';
  name: string;
  parentId: string | null;
  trackId: string | null;
  visible: boolean;
  locked: boolean;
  blendMode: BlendMode;
  transform: Transform;
  inPoint: number;
  outPoint: number;
  /** The effect stack applied to the layers below this adjustment. */
  effects?: LayerEffect[];
  /** Basic filters (brightness / contrast / saturation / exposure / gamma) applied to the layers below
   *  (B11b-gpu). Partial: the Filters panel sets one key at a time; absent keys are identity. */
  filters?: Partial<ImageFilters>;
  /** Master switch for the effect stack (default on). */
  effectsEnabled?: boolean;
  motionBlur?: boolean;
  motionBlurShutter?: number;
  shadow?: LayerShadow;
  glow?: LayerGlow;
  blur?: LayerBlur;
  /** B33/B47/B50 animated overrides of static colour / effect fields (core/animProps.ts). */
  animProps?: LayerAnimProps;
  is3D?: boolean;
  masks?: Mask[];
}

/**
 * Scene3D layer (B94, Impact track): a REAL 3D scene (meshes in a parent hierarchy, lights, an orbit camera,
 * its own scene clock) rendered into a comp-sized frame that the layer places like an image (its ordinary
 * transform, opacity, masks, blend mode). The scene is authored y-up in scene units; see core/scene3d/types.ts
 * for the coordinate + time conventions. B95 draws it (engine/scene3dRenderer.ts: a depth-buffered 4x MSAA mesh
 * pass into a comp-sized premultiplied texture, composited through the image bucket like a precomp).
 */
export interface Scene3DLayer {
  id: string;
  type: 'scene3d';
  name: string;
  parentId: string | null;
  trackId: string | null;
  visible: boolean;
  locked: boolean;
  blendMode: BlendMode;
  transform: Transform;
  inPoint: number;
  outPoint: number;
  /** Effect stack on the rendered frame (B95 composites through the image bucket). */
  effects?: LayerEffect[];
  /** B95: basic filters (brightness / contrast / saturation / exposure / gamma) on the rendered frame, partial
   *  like a video's (absent = identity); keyframable via `filters.*` (animProps). */
  filters?: Partial<ImageFilters>;
  effectsEnabled?: boolean;
  motionBlur?: boolean;
  motionBlurShutter?: number;
  shadow?: LayerShadow;
  glow?: LayerGlow;
  blur?: LayerBlur;
  /** B33/B47/B50 animated overrides of static colour / effect fields (core/animProps.ts). */
  animProps?: LayerAnimProps;
  is3D?: boolean;
  masks?: Mask[];
  trackMatte?: TrackMatteMode;
  scene3d: import('./scene3d/types').Scene3D;
}

// Editor-only decorations common to every layer type. Kept as a shared
// intersection (rather than copied into all 14 interfaces) so a new field lands
// once; the distribution `X & (A | B)` = `(X & A) | (X & B)` preserves the
// discriminated-union narrowing on `type`.
export interface LayerDecorations {
  /** Optional timeline label tint (hex). Overrides the type color on clips. */
  labelColor?: string;
  /** M14 - per-layer reframe pin/scale constraints (top-level layers only). */
  constraints?: LayerConstraints;
  /** B53 corner pin: warp the layer onto four comp-space points (keyframable vec2s). */
  cornerPin?: CornerPin;
  /** B76: stable role of a layer inside an agent-built rig ("design.selection.handle.TL", "design.readout"...).
   *  Marks the part for helpers and the reader; absent on ordinary layers. */
  rigRole?: string;
  /** B81 true 3D parenting: when set on a 3D layer (typically a 3D group / null, the card-swarm cluster), its 3D
   *  descendants compose through its FULL 3D transform like After Effects parenting: rotating it in X / Y orbits
   *  the children about its anchor and its depth moves them (the renderer draws them with the resolved
   *  `cardMatrix`). Absent = the legacy additive 2.5D compose (a parent's X / Y rotation only turns each child in
   *  place), so existing projects render unchanged. */
  orbitChildren?: boolean;
  /** B81 decal: a flagged 3D layer depth-sorts at its PARENT's camera depth (drawn right after it, in stack
   *  order) instead of its own: the bars / labels printed on a 3D card never slip behind or in front of other
   *  cards. Absent = sorted by its own depth (unchanged). */
  sortWithParent?: boolean;
}

/** B53 - AE-style Corner Pin. Each corner is a keyframable vec2 in COMP px; while set, the four pins ARE
 *  the layer's placement (its position / rotation / scale / anchor and 3D switch are not applied). The
 *  pinned source box: the shape's own width x height (path shapes: the vertex bounds), the text layer's
 *  drawn box (agent.measureText `box`), the full image / video / precomp frame. */
export interface CornerPin {
  topLeft: AnimatableProperty;
  topRight: AnimatableProperty;
  bottomRight: AnimatableProperty;
  bottomLeft: AnimatableProperty;
}

export type Layer = (ShapeLayer | TextLayer | GroupLayer | VideoLayer | ImageLayer | AudioLayer | ParticleLayer | AnimationItemLayer | FieldSampledLayer | GenerativePatternLayer | LottieIconLayer | LayoutObjectLayer | LayoutContainerLayer | ClonerLayer | PrecompLayer | BeamLayer | CameraLayer | AdjustmentLayer | Scene3DLayer) & LayerDecorations;

// Track system
export type TrackType = 'video' | 'image' | 'text' | 'shape' | 'group' | 'audio' | 'particle' | 'animationItem' | 'fieldSampled' | 'generativePattern' | 'lottieIcon' | 'hbox' | 'vbox' | 'grid' | 'layoutContainer' | 'cloner' | 'precomp' | 'beam' | 'camera' | 'adjustment' | 'scene3d' | 'mixed';

export interface Track {
  id: string;
  name: string;
  type: TrackType;
  order: number;
  locked: boolean;
  visible: boolean;
  muted?: boolean;
  // Solo: when ANY track in the composition is soloed, only soloed tracks
  // render (and are audible). Mirrors AE/Premiere solo. Transient-ish view
  // state, but persisted alongside visible/muted for consistency.
  solo?: boolean;
  // When enabled, clips on this track are laid out gaplessly in timeline
  // order (CapCut-style). Absolute positions become derived from clip order
  // and duration. Undefined falls back to the type default (video → on).
  compressed?: boolean;
  // User-created tracks set this so the empty-track pruner keeps them even
  // with no clips (a manually-added track shouldn't vanish on the next edit).
  keepIfEmpty?: boolean;
}

// Motion Path types
export type MotionPathAnchor = 'center' | 'topLeft' | 'topRight' | 'bottomLeft' | 'bottomRight' | 'custom';
export type MotionPathLoop = 'none' | 'loop' | 'pingPong';

export interface MotionPathNode {
  id: string;
  position: Vec2;
  handleIn: Vec2;
  handleOut: Vec2;
  vertexType: VertexType;
}

export interface MotionPath {
  id: string;
  layerId: string;
  nodes: MotionPathNode[];
  closed: boolean;
  anchor: MotionPathAnchor;
  customAnchor: Vec2;
  orientToPath: boolean;
  loop: MotionPathLoop;
  progress: AnimatableProperty;
}

export interface CompositionSettings {
  width: number;
  height: number;
  frameRate: number;
  /**
   * Live, content-driven duration. Always equals
   * `max(minimumDurationFrames, furthestClipEnd)`. Recomputed by the editor
   * store after any layer mutation; consumers (timeline, playback, export)
   * read this value and stay in sync automatically.
   */
  durationFrames: number;
  /**
   * User-configured minimum duration. The timeline can never become shorter
   * than this. Optional for legacy persisted compositions; absent values are
   * treated as `durationFrames` at load time.
   */
  minimumDurationFrames?: number;
  backgroundColor: Vec4;
  /**
   * Composition motion-blur "shutter". `shutterAngle` (deg, default 180) is the global streak length
   * - the master smoothness knob scaling every motion-blurred layer; `shutterPhase` (deg, default 0)
   * shifts the blur window (0 = centred on the frame, negative = trails, positive = leads);
   * `motionBlurSamples` (default 16) is the full-quality sample target (still reduced by the preview
   * quality tier). All optional so legacy compositions default to the classic centred 180° blur.
   */
  shutterAngle?: number;
  shutterPhase?: number;
  motionBlurSamples?: number;
  /** B93: the lookahead brickwall limiter on the master mix (preview AND export). Absent = on at -1 dBFS. */
  masterLimiter?: MasterLimiterSettings;
}

/** B93: master-bus limiter settings (core/audio/limiter.ts). */
export interface MasterLimiterSettings {
  /** false = no limiter (the summed mix can clip). Default true. */
  enabled?: boolean;
  /** Peak ceiling in dBFS (-24..0, default -1). */
  ceilingDb?: number;
}

export interface AnchorEdge {
  id: string;
  sourceLayerId: string;
  targetLayerId: string;
  enabled: boolean;
  mappings: AnchorPropertyMapping[];
  physics?: AnchorPhysicsConfig;
  temporal?: AnchorTemporalGate;
}

export type AnchorPropertyType =
  | 'positionX' | 'positionY'
  | 'rotation'
  | 'scaleX' | 'scaleY'
  | 'opacity';

export type AnchorTransferType = 'direct' | 'mirror' | 'scale' | 'remap' | 'expression';

export interface AnchorTransferFunction {
  type: AnchorTransferType;
  scale: number;
  offset: number;
  clampMin: number;
  clampMax: number;
}

export interface AnchorPropertyMapping {
  sourceProperty: AnchorPropertyType;
  targetProperty: AnchorPropertyType;
  transfer: AnchorTransferFunction;
}

export type AnchorPhysicsType = 'spring' | 'rope' | 'magnetic';

export interface AnchorPhysicsConfig {
  type: AnchorPhysicsType;
  spring?: { stiffness: number; damping: number; mass: number };
  rope?: { length: number; stiffness: number; gravity: number };
  magnetic?: { strength: number; falloff: number; maxDistance: number };
}

export type AnchorTemporalGateType = 'doWhile' | 'doAfter' | 'doFasterSlower' | 'doUntil';

export interface AnchorTemporalGate {
  type: AnchorTemporalGateType;
  triggerProperty?: AnchorPropertyType;
  threshold?: number;
  speedFactor?: number;
  delayFrames?: number;
}

/**
 * A timeline marker. A point marker (no `endFrame`) flags a single frame;
 * a section marker (`endFrame` set) spans a range. Rendered on the timeline
 * ruler; purely an editing aid (never affects render output).
 */
export interface Marker {
  id: string;
  frame: number;
  endFrame?: number;
  name?: string;
  /** Hex tint (e.g. '#f7b500'); falls back to a default when absent. */
  color?: string;
}

export interface Composition {
  id: string;
  name: string;
  settings: CompositionSettings;
  layers: Layer[];
  tracks: Track[];
  background: Background;
  motionPaths: MotionPath[];
  markers?: Marker[];
  proceduralBindings?: ProceduralBinding[];
  anchorEdges?: AnchorEdge[];
  physicsBindings?: PhysicsBindingDef[];
  physicsWorld?: PhysicsWorldDef;
  staggerBindings?: StaggerBindingDef[];
}

/**
 * The persisted multi-composition document: a registry of compositions (root +
 * precomps referenced by precomp/cloner layers) and which one is the root the
 * editor opens to. Legacy scenes serialized a bare `Composition`; those migrate to
 * a single-entry document (see serializeDocument/deserializeDocument).
 */
export interface SceneDocument {
  version: number;
  rootCompositionId: string;
  /** Ordered ids of the top-level scenes the user switches between. Optional for
   *  legacy documents (migrated to `[rootCompositionId]` on load). */
  scenes?: string[];
  compositions: Record<string, Composition>;
  /** M21 - document-level shared/linked style definitions (id → style), shared across comps. */
  styles?: Record<string, SharedStyle>;
  /** AI-generation metadata (style contract, panel plan, seed, digest) persisted so the edit path's
   *  required inputs travel with the file. Opaque to the core/renderer; typed by @/schema (AiMeta).
   *  Not needed for rendering - preserved through save/load only. */
  aiMeta?: Record<string, unknown>;
}

export type StaggerDirectionMode =
  | 'layerStackOrder' | 'selectionClickOrder'
  | 'spatialLeftToRight' | 'spatialRightToLeft'
  | 'spatialTopToBottom' | 'spatialBottomToTop'
  | 'radialOutward' | 'radialInward'
  | 'gridSnake' | 'randomChaos';

export type StaggerCurveProfile = 'linear' | 'easeIn' | 'easeOut' | 'easeInOut' | 'elasticSpring';
export type StaggerGroupExpansion = 'treatGroupsAsAtomicUnits' | 'expandIntoChildren' | 'expandRecursively';

export interface StaggerBindingDef {
  id: string;
  targetLayerIds: string[];
  directionMode: StaggerDirectionMode;
  invertOrder: boolean;
  gapFrames: number;
  totalDurationLock: { enabled: boolean; totalFrames: number };
  curveProfile: StaggerCurveProfile;
  curveIntensity: number;
  randomSeed: number;
  groupExpansion: StaggerGroupExpansion;
  liveReindexing: boolean;
  rowToleranceFraction: number;
  radialCenterMode: 'boundingBoxCenter' | 'masterLayer';
  radialMasterLayerId?: string;
}

export type PhysicsRoleDef = 'kinematic' | 'dynamic' | 'static' | 'ghost';
export type PhysicsColliderModeDef = 'boundingBox' | 'boundingCircle' | 'convexHull' | 'polyline';
export type PhysicsVelocitySourceDef = 'auto-derive' | 'manual';

export interface PhysicsMaterialDef {
  mass: number;
  restitution: number;
  friction: number;
  lockAxisX: boolean;
  lockAxisY: boolean;
  lockRotation: boolean;
  linearDamping: number;
  angularDamping: number;
}

export interface PhysicsColliderDef {
  mode: PhysicsColliderModeDef;
  manualPoints?: [number, number][];
  radiusOverride?: number;
  widthOverride?: number;
  heightOverride?: number;
}

export interface PhysicsHandoffDef {
  velocitySource: PhysicsVelocitySourceDef;
  manualMagnitude: number;
  manualAngleDeg: number;
  deriveSampleWindow: number;
}

export interface PhysicsBindingDef {
  id: string;
  layerId: string;
  enabled: boolean;
  role: PhysicsRoleDef;
  material: PhysicsMaterialDef;
  collider: PhysicsColliderDef;
  birthFrame: number;
  endFrame?: number;
  handoff: PhysicsHandoffDef;
  solidBeforeActivation: boolean;
}

export interface PhysicsWorldDef {
  enabled: boolean;
  gravityX: number;
  gravityY: number;
  timeScale: number;
  substeps: number;
  /** Magnet/attractor force fields (B21): { x, y, strength, radius }. strength>0 attracts, <0 repels. */
  magnets?: { x: number; y: number; strength: number; radius: number }[];
}

export interface ProceduralBinding {
  id: string;
  layerId: string;
  enabled: boolean;
  loopType: 'transform' | 'gridArray' | 'tileScroll';
  loopDurationFrames: number;
  speedMultiplier: number;
  pingPong: boolean;
  transformParams?: ProceduralTransformParam[];
  gridParams?: ProceduralGridParams;
  tileParams?: ProceduralTileParams;
}

export interface ProceduralTransformParam {
  property: 'rotation' | 'scaleX' | 'scaleY' | 'scale' | 'positionX' | 'positionY' | 'opacity';
  cycles: number;
  amplitude: number;
  offset: number;
  easing: 'linear' | 'sine' | 'cosine';
  direction: 1 | -1;
}

export interface ProceduralGridParams {
  rows: number;
  cols: number;
  cellWidth: number;
  cellHeight: number;
  spacingX: number;
  spacingY: number;
  phaseOffsetMode: 'diagonal' | 'radial' | 'horizontal' | 'vertical' | 'random';
  phaseSpread: number;
  baseTransforms: ProceduralTransformParam[];
}

export interface ProceduralTileParams {
  scrollX: number;
  scrollY: number;
  tileWidth: number;
  tileHeight: number;
}

export interface ResolvedTransform {
  positionX: number;
  positionY: number;
  rotation: number;
  scaleX: number;
  scaleY: number;
  anchorX: number;
  anchorY: number;
  opacity: number;
  // --- 2.5D: resolved depth + out-of-plane rotations (degrees). Default 0, so a 2D layer's
  // resolved transform is numerically identical to before. is3D gates whether these are used. ---
  positionZ: number;
  rotationX: number;
  rotationY: number;
}

export type ShapeRenderType = 'rectangle' | 'circle' | 'star' | 'polygon';

// A gradient/solid fill resolved to plain numbers ready for GPU packing.
// One `ResolvedFill` describes either a solid color (kind = 0) or a stack of
// gradient layers (kind = 1) composited with blend modes, mirroring the
// multi-layer ShapeMaterialConfig / the DOM preview.
export interface ResolvedFillStop {
  // rgb + alpha, alpha already folded with the layer's opacity, all in 0..1.
  color: Vec4;
  // 0..1 along the gradient.
  position: number;
}

export interface ResolvedFillLayer {
  gradientType: number; // 0 linear, 1 radial, 2 conic (B74)
  angle: number;        // radians, CSS convention (0 = toward top)
  centerX: number;      // 0..1 in the shape box (radial)
  centerY: number;      // 0..1 in the shape box (radial)
  blendMode: number;    // MaterialBlendMode index, 0..11
  stops: ResolvedFillStop[];
}

export interface ResolvedFill {
  kind: number;  // 0 solid, 1 gradient
  color: Vec4;   // solid color / fallback when kind = 0
  layers: ResolvedFillLayer[];
}

// A pattern fill resolved for the GPU. Built-in patterns are drawn analytically
// in the shader; custom-SVG patterns can't be shaderized and resolve to
// `enabled: false`.
export interface ResolvedPattern {
  enabled: boolean;
  patternType: number;   // 0 dots, 1 lines, 2 grid, 3 diagonal, 4 chevron
  color: Vec4;           // mark color (rgb; alpha unused, coverage-driven)
  hasBackground: boolean;
  backgroundColor: Vec4; // tile background (rgb) when hasBackground
  size: number;          // mark size in px (dot diameter / stroke width)
  spacing: number;       // gap between tiles in px
  angle: number;         // radians
  opacity: number;       // 0..1
}

export interface ResolvedShape {
  renderType: ShapeRenderType;
  width: number;
  height: number;
  fillColor: Vec4;
  strokeColor: Vec4;
  // Full gradient/solid descriptors for GPU rendering. `fillColor`/`strokeColor`
  // remain as flat fallbacks (dominant color) for consumers that don't render
  // gradients (polygon path pipeline, thumbnails).
  fill?: ResolvedFill;
  stroke?: ResolvedFill;
  pattern?: ResolvedPattern;
  strokeWidth: number;
  borderRadius: number;
  /** Resolved per-corner radii [tl, tr, br, bl] when the rectangle uses
   *  independent corners; absent means the uniform `borderRadius` applies. */
  cornerRadii?: [number, number, number, number];
  // Circle
  radius: number;
  // Star
  points: number;
  outerRadius: number;
  innerRadius: number;
  // Polygon
  vertices: PathVertex[];
  closed: boolean;
  lineCap: LineCap;
  lineJoin: LineJoin;
  /** Glyph counters / inner contours (M17 outlined text) - filled as holes. */
  holes?: PathVertex[][];
  /** Dash pattern [on, off, …] in px + resolved offset (B8c). Absent → solid stroke. */
  dashArray?: number[];
  dashOffset?: number;
}

export interface ResolvedText {
  content: string;
  mode: TextMode;
  boxWidth: number;
  boxHeight: number;
  fontFamily: string;
  fontWeight: number;
  fontStyle: 'normal' | 'italic';
  fontSize: number;
  lineHeight: number;
  letterSpacing: number;
  fillColor: Vec4;
  strokeColor: Vec4;
  strokeWidth: number;
  textAlign: TextAlign;
  underline: boolean;
  strikethrough: boolean;
  /** Optional gradient fill; overrides `fillColor` in the rasterizer when set. */
  fill?: TextGradientFill;
  /**
   * Mixed styles in one text (core/textRuns.ts): per-character face + fill runs over `content`,
   * present only when the spans differ (the top-level fields above are the first span's style).
   * The text draws them through the per-glyph stamp path (any line count); each stamp is a plain run-less text.
   */
  runs?: TextStyleRun[];
  /** Horizontal skew in degrees (B36 animator skew on a glyph stamp). Absent/0: unskewed raster. */
  skewX?: number;
  /**
   * B64: the box a gradient `fill` spans, in this raster's px (x / y = its top-left, may be negative).
   * Set on glyph stamps to the whole text's box at the glyph's home slot, so a gradient runs across the
   * line (and travels with its glyph) instead of restarting in every glyph. Absent: this raster's box.
   */
  fillFrame?: { x: number; y: number; width: number; height: number };
  measuredWidth: number;
  measuredHeight: number;
}

/** One run of characters [start, end) of a resolved text that shares a face and a fill. */
export interface TextStyleRun {
  start: number;
  end: number;
  fontFamily: string;
  fontWeight: number;
  fontStyle: 'normal' | 'italic';
  fillColor: Vec4;
  fill?: TextGradientFill;
}

export interface ResolvedVideo {
  assetId: string;
  sourceFrame: number;
  sourceWidth: number;
  sourceHeight: number;
  playbackRate: number;
  playbackMode: VideoPlaybackMode;
  proxyScale: number;
  /** Frame-mix: the second source frame to cross-dissolve toward and the mix (0..1). Present only
   *  when frame blending is on and the frame is between two source frames - the resolver then emits a
   *  second overlay video layer at `sourceFrameB` with opacity = `blendMix`. */
  sourceFrameB?: number;
  blendMix?: number;
  /** Retime interpolation for the frame pair: 'mix' (cross-dissolve) or 'flow' (optical-flow warp,
   *  B6b). Present only when frame-blending between two frames. */
  interp?: RetimeInterp;
  /** B91: the footage's effect stack + basic filters for this frame. Absent when the layer has none (the
   *  renderer then draws the frame untouched, exactly as before). */
  effects?: ResolvedEffect[];
  filters?: ImageFilters;
}

// A resolved image effect: the frozen numeric type + its static params, ready
// to pack into the shader's effect-slot array.
export interface ResolvedEffect {
  type: number;
  params: number[];
}

export interface ResolvedImage {
  assetId: string;
  sourceWidth: number;
  sourceHeight: number;
  filters: ImageFilters;
  colorCorrection: ImageColorCorrection;
  effects: ResolvedEffect[];
}

// Per-pixel velocity field for analytic motion blur, derived from the layer's
// frame-to-frame motion (linear + rotational + scale). The renderer turns this
// into directional samples in a GPU shader. All values are in composition space;
// vx/vy/omega are per-frame deltas, scaleRate is fractional per-frame.
export interface ResolvedMotionBlur {
  shutter: number;
  /** Shutter-phase as a fraction of the streak window (0 = centred, − trails, + leads). */
  phase: number;
  pivotX: number;
  pivotY: number;
  vx: number;
  vy: number;
  omega: number;
  scaleRateX: number;
  scaleRateY: number;
}

// A resolved 2.5D shadow for one layer at one frame. The shadow is projected
// away from (pivotX, pivotY) in composition space: each pixel is offset by the
// light direction scaled by lightDistance, sheared so the cast stretches with
// distance from the anchor, uniformly scaled by shadowScale, then Gaussian
// blurred by blurRadius (composition px) and tinted by color.
export interface ResolvedShadow {
  color: Vec4;
  lightAngle: number;
  lightDistance: number;
  shadowScale: number;
  blurRadius: number;
  onlyShadow: boolean;
  pivotX: number;
  pivotY: number;
}

export interface ResolvedGlow {
  mode: GlowMode;
  onlyGlow: boolean;
  color: Vec4;
  intensity: number;
  radius: number;
  threshold: number;
  // B12 (light wrap / glints consumed by the browser-gated passes; absent = off).
  lightWrap?: number;
  glints?: number;
  glintLength?: number;
  glintAngle?: number;
}

export interface ResolvedBlur {
  type: BlurType;
  radius: number;
  angle: number;
  centerX: number;
  centerY: number;
  strength: number;
  passes: number;
}

export interface ResolvedParticle {
  emitterConfigJSON: string;
  seed: number;
  localFrame: number;
}

export interface ResolvedProceduralLoop {
  kind: 'transform' | 'gridArray' | 'tileScroll';
  transform?: { x: number; y: number; rotation: number; scaleX: number; scaleY: number; opacity: number };
  grid?: {
    instances: { x: number; y: number; rotation: number; scaleX: number; scaleY: number; opacity: number }[];
    gridCols: number; gridRows: number; cellWidth: number; cellHeight: number;
  };
  tile?: { offsetU: number; offsetV: number; tileWidth: number; tileHeight: number };
}

export interface ResolvedFieldSampled {
  configJSON: string;
  localFrame: number;
  /** The field's own sample size (from its config) - the renderer sizes the quad to this ×
   *  transform.scale, instead of always filling the whole composition. */
  canvasWidth: number;
  canvasHeight: number;
}

export interface ResolvedGenerativePattern {
  configJSON: string;
  localFrame: number;
  width: number;
  height: number;
  scale: number;
  rotation: number;
  warp: number;
  contrast: number;
}

export interface ResolvedLottieIcon {
  jsonPath: string;
  jsonData: string;
  totalFrames: number;
  frameRate: number;
  sourceWidth: number;
  sourceHeight: number;
  localFrame: number;
  color: string;
}

/**
 * A resolved cloner: the render path (chosen from the source's type) plus the
 * per-instance transforms already computed, capped, and composed (distribution +
 * effectors + staggered source animation). `sourceLayerId` lets the renderer fetch
 * the source's geometry (instanced-shape) or render it once to a texture (stamp).
 */
export interface ResolvedCloner {
  renderPath: ClonerRenderPath;
  sourceLayerId: string | null;
  instances: InstanceTransform[];
  /** Content-overridden source layers, one per instance (data-bound source): the
   *  instance-override mechanism (core/overrides) applied to the source. Present
   *  only on the `per-instance` render path; instanceSources[i] ↔ instances[i]. */
  instanceSources?: Layer[];
  /** B60: per-instance source layer ids (cloner.sources); stamp i uses sourceLayerIds[i mod n]. */
  sourceLayerIds?: string[];
  /** B60 follow-up: 'random' = seeded pick per instance (sourceSeed); absent = cycle (i mod n). */
  sourceOrder?: 'cycle' | 'random';
  sourceSeed?: number;
  /** B60 follow-up: extra sources' scale / rotation / opacity relative to the main source's settled
   *  transform, keyed by source layer id (absent id = identity). */
  sourceRelative?: Record<string, { scaleX: number; scaleY: number; rotation: number; opacity: number }>;
  /** B60 follow-up: the data-bound per-instance content (instanceSources resolved at this frame);
   *  instanceContent[j] <-> instances[j]. Used for stamps when no `sourceLayerIds` are set. */
  instanceContent?: ResolvedLayer[];
  /** B89: per-copy motion blur. Present only when the cloner's (or its source's) motion-blur switch is on
   *  and the shutter is open: the cloner's world transform and every instance transform one frame earlier
   *  (keyed by instance index), so each stamp streaks along its OWN path (ring spin, effector push). */
  instanceBlur?: { shutter: number; phase: number; prevTransform: ResolvedTransform; prevInstances: Record<number, InstanceTransform> };
}

export interface ResolvedLayer {
  id: string;
  visible: boolean;
  blendMode: BlendMode;
  transform: ResolvedTransform;
  shape?: ResolvedShape;
  text?: ResolvedText;
  video?: ResolvedVideo;
  image?: ResolvedImage;
  particle?: ResolvedParticle;
  fieldSampled?: ResolvedFieldSampled;
  generativePattern?: ResolvedGenerativePattern;
  lottieIcon?: ResolvedLottieIcon;
  proceduralLoop?: ResolvedProceduralLoop;
  mask?: ResolvedMask;
  masks?: ResolvedMask[];
  // Refine Edge (B10e): present only on an image / video layer with refine on AND masks to refine.
  refineEdge?: RefineEdge;
  motionBlur?: ResolvedMotionBlur;
  shadow?: ResolvedShadow;
  glow?: ResolvedGlow;
  blur?: ResolvedBlur;
  cloner?: ResolvedCloner;
  precomp?: ResolvedPrecomp;
  // Beam / lightning (B16): the resolved centreline + shading params. The isolated beam SDF pipeline
  // (B16-gpu-render, browser-gated) consumes this; until it lands the renderer skips beam layers.
  beam?: ResolvedBeam;
  // Adjustment layer (B11b): its resolved effect stack + which layers below it covers. The renderer's
  // apply-below composite (B11b-gpu) consumes this; the layer itself draws nothing.
  adjustment?: ResolvedAdjustment;
  // Scene3D (B94): the scene evaluated for this frame (scene clock, camera, lights, world matrices, draw
  // list, the layer's effect stack + filters). B95's mesh pass renders it into a comp-sized texture.
  scene3d?: import('./scene3d/types').ResolvedScene3D;
  // B38: a shape layer's glass material for this frame (the renderer turns it into an adjustment pass
  // clipped to the outline, core/effects/glass.ts). Absent = no glass.
  glass?: ResolvedGlass;
  // 2.5D (M1): world model matrix for 3D layers (`is3D`), for the M2 MVP path. Absent on 2D
  // layers, which keep the cheap affine transform above.
  worldMatrix?: Mat4;
  // B81: present only under an `orbitChildren` ancestor - the card matrix the renderer multiplies the local
  // (already-scaled) quad corner by instead of cardMVP: worldMatrix . diag(1 / scaleX, 1 / scaleY, 1, 1).
  cardMatrix?: Mat4;
  // B81: present only on a `sortWithParent` decal - the parent's world matrix, used for the painter depth.
  sortMatrix?: Mat4;
  // 2.5D (M2): true when the source layer's 3D switch is on - the renderer projects it through
  // the frame camera (MVP) and depth-sorts it. Absent/false → the untouched 2D path.
  is3D?: boolean;
  // Corner pin (B53): the layer's four corners resolved to comp px [TL, TR, BR, BL]. The renderer
  // warps the layer's quad onto them through the 2.5D mvp vertex path (core/cornerPin.ts).
  cornerPin?: [Vec2, Vec2, Vec2, Vec2];
  // Track matte (B10b): this layer is matted by `matte.sourceId` (its alpha/luma). Set at resolve
  // time from the pairing; the renderer's matte composite pass (browser-gated) consumes it.
  matte?: import('./trackMatte').MatteRef;
  // True when this layer is consumed AS a matte source (drawn into the matte, not composited on its
  // own). Resolve marks it not visible so the standalone draw is skipped until the composite lands.
  consumedAsMatte?: boolean;
  // B101: present on a shatter piece - the id of the resolved draw it is a piece of. The renderer shares that
  // draw's decoded video frame / precomp render (keyed by this id) and flattens a blended layer's pieces as one
  // group. Absent on every other layer.
  pieceOf?: string;
  layerType: 'shape' | 'text' | 'video' | 'image' | 'audio' | 'particle' | 'fieldSampled' | 'generativePattern' | 'lottieIcon' | 'cloner' | 'precomp' | 'beam' | 'adjustment' | 'scene3d';
}

/**
 * A resolved adjustment layer (B11b): its effect stack + basic filters resolved for the frame plus the
 * coverage the pure resolver computed (which content layers below it it affects, and whether it is a
 * no-op this frame). The renderer's apply-below composite (B11b-gpu) runs them (and the layer's Blur /
 * Glow) over the accumulated render below it, scaled by opacity x masks; `noOp` skips the pass.
 */
export interface ResolvedAdjustment {
  effects: ResolvedEffect[];
  /** Basic filters with identity defaults filled in (core/effects/adjustmentComposite). */
  filters: ImageFilters;
  coveredLayerIds: string[];
  noOp: boolean;
  /** B38: present only on the pass a glass shape synthesizes - the rim bend + highlight its mix step
   *  adds inside the outline mask (core/effects/glass.ts glassMixPixel). */
  glass?: GlassMixParams;
}

/** B38: what the glass pass's mix step needs beyond an adjustment's opacity x masks. */
export interface GlassMixParams {
  refraction: number;
  edgeWidth: number;
  highlight: number;
  /** Degrees (screen, Y down). */
  lightAngle: number;
}

export interface RenderFrame {
  frameNumber: number;
  totalFrames: number;
  /** Composition frame rate - used by time-based CPU renderers (e.g. field sampling). */
  frameRate?: number;
  width: number;
  height: number;
  backgroundColor: Vec4;
  background: Background;
  layers: ResolvedLayer[];
  // 2.5D (M1): the active camera resolved to View/Projection for this frame (the topmost
  // enabled camera layer, else a default camera framing the comp 1:1). The renderer consumes
  // it in M2; present on every frame so 3D layers always have a camera.
  camera?: ResolvedCamera;
}

/**
 * A resolved precomp: the referenced sub-composition already recursively resolved
 * into its own RenderFrame (at the time-remapped local frame), for the renderer to
 * render offscreen and composite under the precomp layer's transform/opacity/blend.
 * `renderFrame` is null when the reference is missing or a cycle/depth-cap was hit
 * (renders nothing - safe). width/height are the sub-composition's resolution.
 */
export interface ResolvedPrecomp {
  compositionId: string;
  renderFrame: RenderFrame | null;
  width: number;
  height: number;
  /** B57: the evaluated effect stack (keyed params at this frame); absent when the layer has none. */
  effects?: ResolvedEffect[];
}

/**
 * A resolved beam (B16): the centreline polyline in composition space (2 points for a straight beam;
 * a jagged chain for lightning) plus the shading params the fragment-SDF pipeline needs. Regenerated
 * each frame in resolveFrame (frame-pure: the lightning seed mixes in the frame number).
 */
export interface ResolvedBeam {
  points: Vec2[];
  style: 'beam' | 'lightning';
  width: number;
  intensity: number;
  taper: number;
  coreColor: Vec4;
  glowColor: Vec4;
  glowFalloff: number;
}
