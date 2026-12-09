import type {
  AnimatableProperty,
  Vec2,
  Vec4,
  ResolvedTransform,
  ResolvedShape,
  ResolvedText,
  ResolvedVideo,
  ResolvedImage,
  ResolvedLayer,
  ResolvedCloner,
  ResolvedMask,
  ResolvedMaskBlocks,
  RenderFrame,
  Layer,
  Composition,
  Transform,
  ShapeLayer,
  TextLayer,
  TextAnimator,
  VideoLayer,
  ImageLayer,
  LottieIconLayer,
  Mask,
  PathVertex,
  MotionPath,
  LayoutObjectLayer,
  LayoutContainerLayer,
  Track,
} from './types';
import type { ResolvedMotionBlur, ResolvedShadow, ResolvedBlur, LayerShadow, LayerGlow, LayerBlur, ResolvedGlow, LayerAnimProps, ImageFilters } from './types';
import { measureText, getTextLayout, measureAdvance, TEXT_POINT_PADDING } from '../engine/textAtlas';
import { mapLinesToContent, lineStartX } from './textGlyphLayout';
import { accumulateGlyphDeltas, trackingShifts, type GlyphDelta, type ResolvedTextAnimator } from './textAnimator';
import { decodeCharAt } from './textDecode';
import { withTextCounter } from './textCounter';
import { withTextStyleKeys } from './textStyleKeys';
import { typingAnimatorsAt } from './textTyping';
import { resolveTextCaretStamp } from './textCaret';
import { textRunsFromSpans, runAt } from './textRuns';
import { totalPathLength, pointAndAngleAt, glyphPathFraction, type TextPathNode } from './textPath';
import { pairTrackMattes, type TrackMatteMode } from './trackMatte';
import { expandShatter } from './destruction/shatter';
import type { LayerShatter } from './types';
import { compareRenderOrder } from './trackPlacement';
import { resolveMaskVertices, resolveMaskFeathers } from './maskPath';
import { resolveRefineEdge } from './refineEdge';
import { resolveEffectStack } from './effects/effectStack';
import { evalAnimColor, evalAnimNumber, evalEffectParam, mixColorLinear, resolveAnimFilters } from './animProps';
import { resolveAdjustmentCoverage } from './effects/adjustmentCoverage';
import { adjustmentHasWork, isIdentityFilters, resolveAdjustmentFilters } from './effects/adjustmentComposite';
import { resolveShapeGlass } from './effects/glass';
import { evaluateMotionPathAtFrame } from './motionPath';
import { computeInstanceTransforms, selectClonerRenderPath, buildDataBoundSources, pickSourceSlot, settledFrame, relativeSourceTransform, isIdentityRelative } from '../cloner';
import type { ClonerLayer, InstanceTransform } from '../cloner/types';
import { rasterizeField, type FieldGrid } from '../field-sampling/fields';
import { precompLocalFrame, MAX_PRECOMP_DEPTH } from './precomp';
import type { ResolveContext } from './precomp';
import { applyPivotCompensation } from './anchor';
import type { Mat4, Vec3 } from './mat4';
import { multiply as multiplyMat4, scale as scaleMat4 } from './mat4';
import type { CameraLayer } from './types';
import { defaultCamera, cameraFromParams, localModelMatrix, composeWorldMatrix, forwardVector, cubicBezierVec3, type ResolvedCamera } from './camera3d';
import { resolveStyleColor, type StyleLookup } from './styles';
import type { PrecompLayer, BeamLayer, ResolvedEffect } from './types';
import { straightBeam, lightningPath } from './beam/beamGeometry';
import { evaluateScene3D } from './scene3d/evaluate';
import type { ResolvedScene3DTexture, Scene3DTexture } from './scene3d/types';
import { resolveDominantColor, resolveShapeFill, resolveShapePattern, hexToVec4 } from './material';
import { getMotionBlur } from './layerSwitches';
import { evaluateBinding as evaluateProceduralBinding } from '../procedural/engine';
import { evaluateAnimationItem } from '../animation-items/engine';
import { evaluateAnchoring } from '../anchoring/engine';
import { sampleBakedFrame } from '../physics/bake';
import { computeLayout, computeGridLayout } from '../layout/engine';
import type { ChildMeasurement } from '../layout/engine';
import { computeContainerLayout } from '../layout/containerEngine';
import { asPropValue, evaluateKeyframed } from './keyframeEval';
import { effectiveShutterAngle, shutterPhaseFraction, motionBlurBetween } from './shutter';
import { linearSourceSeconds, sourceFrameFromSeconds, frameBlendSplit } from './timeRemap';
import { flowBakeFrames } from './flow/flowBake';
import { applyResolvedModifiers, evalPathKeyframes, repeaterTransforms, type ResolvedShapeModifier, type RepeaterCopy } from './shapeModifiers';
import { expressionManager } from '../expressions/manager';
import type { ExpressionContext, KeyframeData } from '../expressions/types';
import { layerBlendKey } from './effects/blendModes';

// ---------------------------------------------------------------------------
// Expression resolution context. Set before resolving each layer so that
// evaluateProperty can check for active expressions without signature changes.
// ---------------------------------------------------------------------------
let _exprLayerId: string | null = null;

// ---------------------------------------------------------------------------
// Layout offset map. Computed at the start of resolveFrame for any active
// layout containers. Maps childId -> {x, y} offset within the layout.
// ---------------------------------------------------------------------------
let _layoutOffsets: Map<string, { x: number; y: number; rotation?: number }> = new Map();
let _layoutContainerSizes: Map<string, { width: number; height: number }> = new Map();
// Layer-by-id lookup used by the per-layer helpers (parenting/group-visibility) for
// O(1) map hits instead of O(N) linear scans. Populated from the structural cache at
// the top of resolveFrame (and by buildPhysicsEvaluator for its out-of-resolveFrame
// use). Saved/restored around the precomp recursion like the layout maps.
let _layerById: Map<string, Layer> = new Map();
// B66: render-order index per layer id (see StructuralCache.indexById); saved / restored with _layerById.
let _sortedIndexById: Map<string, number> = new Map();

// ---------------------------------------------------------------------------
// Structural cache: the frame-INDEPENDENT data resolveFrame would otherwise rebuild
// every frame - the id map, the render-order sort, and the track lookup sets. Keyed
// on the `layers` array reference (WeakMap → auto-evicts when the composition is
// edited) and validated against the `tracks` reference, since a track-only edit
// (e.g. toggling solo) keeps the same layers array but must still invalidate. During
// playback the composition ref is stable between edits, so this collapses a per-frame
// O(N log N)+O(N) rebuild to a single map hit.
// ---------------------------------------------------------------------------
interface StructuralCache {
  tracksRef: Track[];
  layerById: Map<string, Layer>;
  sortedLayers: Layer[];
  /** B66: render-order index per layer id (the expression `index`), so an ancestor in a parent chain
   *  evaluates its expressions with its own context instead of the child's. */
  indexById: Map<string, number>;
  hiddenTrackIds: Set<string>;
  soloTrackIds: Set<string>;
  soloing: boolean;
  hasLayoutLayers: boolean;
  hasThreeDLayers: boolean;
  hasCornerPins: boolean;
}
const _structCacheByLayers = new WeakMap<Layer[], StructuralCache>();

function getStructuralCache(layers: Layer[], tracks: Track[]): StructuralCache {
  const hit = _structCacheByLayers.get(layers);
  if (hit && hit.tracksRef === tracks) return hit;
  const trackOrderMap = new Map(tracks.map((t) => [t.id, t.order]));
  const soloTrackIds = new Set(tracks.filter((t) => t.solo).map((t) => t.id));
  const cache: StructuralCache = {
    tracksRef: tracks,
    layerById: new Map(layers.map((l) => [l.id, l])),
    // Highest track order first (top tracks render last / on top); ties break by
    // clip in-point so abutting multi-clip lanes stack deterministically.
    sortedLayers: [...layers].sort(compareRenderOrder(trackOrderMap)),
    indexById: new Map(),
    hiddenTrackIds: new Set(tracks.filter((t) => !t.visible).map((t) => t.id)),
    soloTrackIds,
    soloing: soloTrackIds.size > 0,
    hasLayoutLayers: layers.some(
      (l) => l.type === 'hbox' || l.type === 'vbox' || l.type === 'grid' || l.type === 'layoutContainer',
    ),
    // 2.5D - skip the per-frame world-matrix pass entirely for all-2D comps (the common case).
    hasThreeDLayers: layers.some((l) => l.is3D === true),
    hasCornerPins: layers.some((l) => l.cornerPin !== undefined),
  };
  cache.sortedLayers.forEach((l, i) => cache.indexById.set(l.id, i));
  _structCacheByLayers.set(layers, cache);
  return cache;
}
let _exprFrame = 0;
let _exprFps = 30;
let _exprLayerIndex = 0;
let _exprLayerInPoint = 0;
let _exprLayerOutPoint = 0;
let _exprDuration = 0;
let _exprWidth = 0;
let _exprHeight = 0;

function setExpressionContext(
  layerId: string,
  frame: number,
  fps: number,
  index: number,
  inPoint: number,
  outPoint: number,
  duration: number,
  width: number,
  height: number,
): void {
  _exprLayerId = layerId;
  _exprFrame = frame;
  _exprFps = fps;
  _exprLayerIndex = index;
  _exprLayerInPoint = inPoint;
  _exprLayerOutPoint = outPoint;
  _exprDuration = duration;
  _exprWidth = width;
  _exprHeight = height;
}

function clearExpressionContext(): void {
  _exprLayerId = null;
}

function tryExpression(prop: AnimatableProperty, keyframedValue: number | Vec2): number | Vec2 {
  if (!_exprLayerId) return keyframedValue;
  if (!expressionManager.hasActiveExpression(_exprLayerId, prop.name)) return keyframedValue;

  const keyframes: KeyframeData[] = prop.keyframes.map((kf) => ({
    frame: kf.frame,
    value: asPropValue(kf.value),
  }));

  const context: ExpressionContext = {
    frame: _exprFrame,
    fps: _exprFps,
    time: _exprFrame / _exprFps,
    value: keyframedValue,
    index: _exprLayerIndex,
    duration: _exprDuration / _exprFps,
    width: _exprWidth,
    height: _exprHeight,
    layerInPoint: _exprLayerInPoint,
    layerOutPoint: _exprLayerOutPoint,
    keyframes,
    propertyPath: prop.name,
  };

  const result = expressionManager.evaluate(_exprLayerId, prop.name, context);
  if (result === null) return keyframedValue;
  return result as number | Vec2;
}


function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

// The keyframed curve (easing, spatial tangents, separate dimensions) is core/keyframeEval.ts, a pure
// leaf shared with the keyframe assistants; the expression applies on top of it here.
export function evaluateProperty(prop: AnimatableProperty, frame: number): number | Vec2 {
  if (!prop) return 0;
  return tryExpression(prop, evaluateKeyframed(prop, frame));
}

export function evaluateNumber(prop: AnimatableProperty, frame: number): number {
  const val = evaluateProperty(prop, frame);
  return typeof val === 'number' ? val : val[0];
}

export function evaluateVec2(prop: AnimatableProperty, frame: number): Vec2 {
  const val = evaluateProperty(prop, frame);
  return Array.isArray(val) ? val : [val, val];
}

// RAW transform evaluation: `anchorPoint` is the unscaled centre-relative pivot, `position` the
// anchor's world location (as authored). The 3D `mat4.composeModel`/camera chain and the parent
// chain consume this form directly (composeModel already pivots correctly from the raw anchor).
function resolveTransformRaw(transform: Transform, frame: number): ResolvedTransform {
  const pos = evaluateVec2(transform.position, frame);
  const scale = evaluateVec2(transform.scale, frame);
  const anchor = evaluateVec2(transform.anchorPoint, frame);
  return {
    positionX: pos[0],
    positionY: pos[1],
    rotation: evaluateNumber(transform.rotation, frame),
    scaleX: scale[0],
    scaleY: scale[1],
    anchorX: anchor[0],
    anchorY: anchor[1],
    opacity: clamp(evaluateNumber(transform.opacity, frame), 0, 1),
    // 2.5D: absent props resolve to 0, so a pure-2D layer is byte-identical to before.
    positionZ: transform.positionZ ? evaluateNumber(transform.positionZ, frame) : 0,
    rotationX: transform.rotationX ? evaluateNumber(transform.rotationX, frame) : 0,
    rotationY: transform.rotationY ? evaluateNumber(transform.rotationY, frame) : 0,
  };
}

// The resolved transform the 2D render pipeline (quad shaders / cardMVP / overlay pathTransform) and
// the shadow/motion-blur pivots consume: the anchor point becomes the pivot of BOTH rotation and
// scale (see core/anchor.ts). Anchor [0,0] is a no-op, so pre-anchor scenes stay byte-identical.
function resolveTransform(transform: Transform, frame: number): ResolvedTransform {
  return applyPivotCompensation(resolveTransformRaw(transform, frame));
}

// Evaluate a shape layer's path-modifier stack (B8a) to plain numbers for the current frame,
// dropping disabled modifiers. The pure geometry then runs in core/shapeModifiers.ts.
/** B64 - text stroke width: a keyed or non-zero animOverrides.strokeWidth wins, else the span style's. */
function textStrokeWidth(override: AnimatableProperty | undefined, styleWidth: number | undefined, frame: number): number {
  if (override && (override.keyframes.length > 0 || (override.defaultValue as number) !== 0)) return evaluateNumber(override, frame);
  return typeof styleWidth === 'number' && Number.isFinite(styleWidth) && styleWidth > 0 ? styleWidth : 0;
}

function resolveShapeModifiers(modifiers: ShapeLayer['modifiers'], frame: number): ResolvedShapeModifier[] {
  if (!modifiers || modifiers.length === 0) return [];
  const out: ResolvedShapeModifier[] = [];
  for (const m of modifiers) {
    if (!m.enabled) continue;
    if (m.type === 'trim') {
      out.push({ type: 'trim', start: evaluateNumber(m.start, frame), end: evaluateNumber(m.end, frame), offset: evaluateNumber(m.offset, frame) });
    } else if (m.type === 'offset') {
      out.push({ type: 'offset', amount: evaluateNumber(m.amount, frame) });
    } else if (m.type === 'roughen') {
      out.push({ type: 'roughen', amount: evaluateNumber(m.amount, frame), seed: m.seed });
    } else if (m.type === 'puckerBloat') {
      out.push({ type: 'puckerBloat', amount: evaluateNumber(m.amount, frame) });
    }
  }
  return out;
}

function resolveShapeLayer(layer: ShapeLayer, frame: number, getStyle?: StyleLookup): ResolvedShape {
  const shape = layer.shape;
  const defaultColor: Vec4 = [0.5, 0.5, 0.5, 1];
  // M21 - read fill/stroke THROUGH any linked color style before the material overlay.
  // B33 colour keyframes: a keyed animProps track replaces the (style-linked) static colour; absent =
  // the static colour object itself (byte-identical).
  const anim = layer.animProps;
  const fillColor = resolveDominantColor(layer.materialConfig, evalAnimColor(anim?.fillColor, resolveStyleColor(layer.fillStyleId, shape.fillColor ?? defaultColor, getStyle), frame));
  const strokeColor = resolveDominantColor(layer.strokeMaterialConfig, evalAnimColor(anim?.strokeColor, resolveStyleColor(layer.strokeStyleId, shape.strokeColor ?? [0, 0, 0, 1], getStyle), frame));
  const base: ResolvedShape = {
    renderType: shape.type,
    width: 0,
    height: 0,
    fillColor,
    strokeColor,
    fill: resolveShapeFill(layer.materialConfig, fillColor),
    stroke: resolveShapeFill(layer.strokeMaterialConfig, strokeColor),
    pattern: resolveShapePattern(layer.patternFill),
    strokeWidth: evaluateNumber(shape.strokeWidth ?? { defaultValue: 0, keyframes: [] }, frame),
    borderRadius: 0,
    radius: 0,
    points: 0,
    outerRadius: 0,
    innerRadius: 0,
    vertices: [],
    closed: false,
    lineCap: 'butt',
    lineJoin: 'miter',
  };

  switch (shape.type) {
    case 'rectangle': {
      base.width = evaluateNumber(shape.width, frame);
      base.height = evaluateNumber(shape.height, frame);
      base.borderRadius = evaluateNumber(shape.borderRadius, frame);
      if (shape.cornerRadii) {
        base.cornerRadii = [
          evaluateNumber(shape.cornerRadii[0], frame),
          evaluateNumber(shape.cornerRadii[1], frame),
          evaluateNumber(shape.cornerRadii[2], frame),
          evaluateNumber(shape.cornerRadii[3], frame),
        ];
      }
      break;
    }
    case 'circle': {
      const r = evaluateNumber(shape.radius, frame);
      base.radius = r;
      base.width = r * 2;
      // B63: an ellipse carries its vertical radius (absent = circle); the SDF draws the w x h ellipse.
      base.height = (shape.radiusY ? evaluateNumber(shape.radiusY, frame) : r) * 2;
      break;
    }
    case 'star': {
      const pts = Math.round(evaluateNumber(shape.points, frame));
      const outer = evaluateNumber(shape.outerRadius, frame);
      const inner = evaluateNumber(shape.innerRadius, frame);
      base.points = pts;
      base.outerRadius = outer;
      base.innerRadius = inner;
      base.width = outer * 2;
      base.height = outer * 2;
      break;
    }
    case 'polygon': {
      let verts = shape.vertices;
      let closedFlag = shape.closed;
      let holes = shape.holes;
      // Shape morph (B8b): if the outline is animated, evaluate the pose at this frame FIRST - at/beyond
      // a pose this returns the original bezier vertices (byte-identical); between poses, a morph.
      if (shape.pathKeyframes && shape.pathKeyframes.length > 0) {
        const p = evalPathKeyframes(shape.pathKeyframes, frame);
        verts = p.vertices;
        closedFlag = p.closed;
        if (p.holes) holes = p.holes; // B83: poses with contours drive the holes / islands
      }
      // Path modifier stack (B8a/B8b): trim / offset / roughen / puckerBloat, in order, at resolve
      // time. Absent → vertices untouched (byte-identical). Holes pass through unmodified in v1.
      const mods = resolveShapeModifiers(layer.modifiers, frame);
      if (mods.length > 0 && verts.length >= 2) {
        const r = applyResolvedModifiers(verts, closedFlag, mods);
        verts = r.vertices;
        closedFlag = r.closed;
      }
      base.vertices = verts;
      base.closed = closedFlag;
      base.lineCap = shape.lineCap ?? 'butt';
      base.lineJoin = shape.lineJoin ?? 'miter';
      if (holes && holes.length > 0) base.holes = holes; // M17 glyph counters (B83: or the morphing pose contours)
      // Dashed stroke (B8c): carry the pattern + the (animatable) offset for this frame.
      if (shape.strokeDash && shape.strokeDash.length > 0) {
        base.dashArray = shape.strokeDash;
        base.dashOffset = shape.dashOffset ? evaluateNumber(shape.dashOffset, frame) : 0;
      }
      // Compute bounding box for width/height
      if (verts.length > 0) {
        let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
        for (const v of verts) {
          if (v.position[0] < minX) minX = v.position[0];
          if (v.position[0] > maxX) maxX = v.position[0];
          if (v.position[1] < minY) minY = v.position[1];
          if (v.position[1] > maxY) maxY = v.position[1];
        }
        base.width = maxX - minX;
        base.height = maxY - minY;
      }
      break;
    }
  }

  return base;
}

export function resolveLayer(layer: Layer, frame: number): ResolvedLayer | null {
  if (layer.type === 'group') return null;
  if (layer.type === 'text') return null;
  if (layer.type === 'video') return null;
  if (layer.type === 'image') return null;
  if (layer.type === 'audio') return null;
  if (!layer.visible) return null;
  if (frame < layer.inPoint || frame >= layer.outPoint) return null;
  const shapeLayer = layer as ShapeLayer;
  if (!shapeLayer.shape) return null;

  return {
    id: layer.id,
    visible: true,
    blendMode: layer.blendMode,
    transform: resolveTransform(layer.transform, frame),
    shape: resolveShapeLayer(shapeLayer, frame),
    layerType: 'shape',
  };
}

function isGroupVisible(groupId: string, layers: Layer[], frame: number): boolean {
  const group = _layerById.get(groupId);
  if (!group) return true;
  if (!group.visible) return false;
  if (frame < group.inPoint || frame >= group.outPoint) return false;
  if (group.parentId) return isGroupVisible(group.parentId, layers, frame);
  return true;
}

/**
 * The parent chain's world transform for `layerId` (identity, or its layout offset, when it has no parent).
 * B66: every ancestor is evaluated as ITSELF - with its own expression context (it used to read the
 * child's: a parent's own expression was ignored and a child's same-named expression was applied to the
 * parent) and with its own motion path (it used to be ignored, so children of a path-animated null stayed
 * put). Both only change chains that use them; plain keyframed chains resolve exactly as before. Because
 * the motion-blur sampler re-resolves this chain one frame earlier, children inherit the parent's motion
 * for their blur through the same function.
 */
function getParentTransform(layerId: string, layers: Layer[], frame: number, motionPaths: MotionPath[] = []): ResolvedTransform {
  const layer = _layerById.get(layerId);
  if (!layer || !layer.parentId) {
    const layoutOffset = _layoutOffsets.get(layerId);
    if (layoutOffset) {
      return { positionX: layoutOffset.x, positionY: layoutOffset.y, rotation: layoutOffset.rotation ?? 0, scaleX: 1, scaleY: 1, anchorX: 0, anchorY: 0, opacity: 1, positionZ: 0, rotationX: 0, rotationY: 0 };
    }
    return { positionX: 0, positionY: 0, rotation: 0, scaleX: 1, scaleY: 1, anchorX: 0, anchorY: 0, opacity: 1, positionZ: 0, rotationX: 0, rotationY: 0 };
  }
  const parent = _layerById.get(layer.parentId);
  if (!parent) {
    return { positionX: 0, positionY: 0, rotation: 0, scaleX: 1, scaleY: 1, anchorX: 0, anchorY: 0, opacity: 1, positionZ: 0, rotationX: 0, rotationY: 0 };
  }

  const parentLocal = withAncestorExpressionContext(parent, () => resolveTransformRaw(parent.transform, frame));
  const grandparent = getParentTransform(parent.id, layers, frame, motionPaths);
  let composed = composeTransforms(grandparent, parentLocal);

  // The parent's own motion path places it in world space exactly like worldTransformAt does for the
  // layer itself (path position wins; orient-to-path sets the rotation).
  const parentPath = motionPaths.length > 0 ? motionPaths.find((p) => p.layerId === parent.id && p.nodes.length >= 2) : undefined;
  if (parentPath) {
    const { position, angle } = evaluateMotionPathAtFrame(parentPath, frame);
    composed = { ...composed, positionX: position[0], positionY: position[1] };
    if (parentPath.orientToPath) composed = { ...composed, rotation: angle };
  }

  const layoutOffset = _layoutOffsets.get(layerId);
  if (layoutOffset) {
    composed = {
      ...composed,
      positionX: composed.positionX + layoutOffset.x,
      positionY: composed.positionY + layoutOffset.y,
      rotation: composed.rotation + (layoutOffset.rotation ?? 0),
    };
  }

  return composed;
}

/**
 * Run `fn` with the expression context switched to `ancestor` (same frame / comp, its own id, render
 * index and in / out), then restore the caller's context. No-op when no expression context is active
 * (bakes outside resolveFrame), so those keep evaluating keyframes only, as before.
 */
function withAncestorExpressionContext<T>(ancestor: Layer, fn: () => T): T {
  if (!_exprLayerId || _exprLayerId === ancestor.id) return fn();
  const saved = { id: _exprLayerId, index: _exprLayerIndex, inPoint: _exprLayerInPoint, outPoint: _exprLayerOutPoint };
  _exprLayerId = ancestor.id;
  _exprLayerIndex = _sortedIndexById.get(ancestor.id) ?? saved.index;
  _exprLayerInPoint = ancestor.inPoint;
  _exprLayerOutPoint = ancestor.outPoint;
  try {
    return fn();
  } finally {
    _exprLayerId = saved.id;
    _exprLayerIndex = saved.index;
    _exprLayerInPoint = saved.inPoint;
    _exprLayerOutPoint = saved.outPoint;
  }
}

function composeTransforms(parent: ResolvedTransform, child: ResolvedTransform): ResolvedTransform {
  const cosR = Math.cos(parent.rotation * Math.PI / 180);
  const sinR = Math.sin(parent.rotation * Math.PI / 180);

  const scaledX = child.positionX * parent.scaleX;
  const scaledY = child.positionY * parent.scaleY;
  const rotatedX = scaledX * cosR - scaledY * sinR;
  const rotatedY = scaledX * sinR + scaledY * cosR;

  return {
    positionX: parent.positionX + rotatedX,
    positionY: parent.positionY + rotatedY,
    rotation: parent.rotation + child.rotation,
    scaleX: parent.scaleX * child.scaleX,
    scaleY: parent.scaleY * child.scaleY,
    anchorX: child.anchorX,
    anchorY: child.anchorY,
    opacity: parent.opacity * child.opacity,
    // 2.5D depth propagates additively like rotation. 0 for all pure-2D content, so this
    // 2D affine path stays byte-identical; the true 3D compose lives in the M2 render path.
    positionZ: parent.positionZ + child.positionZ,
    rotationX: parent.rotationX + child.rotationX,
    rotationY: parent.rotationY + child.rotationY,
  };
}

/** Per-glyph motion blur inputs (see glyphMotionBlurContext). */
interface GlyphBlurContext {
  shutter: number;
  phase: number;
  prevFrame: number;
  prevWorld: ResolvedTransform;
}

/** Resolve a text layer's active animators at one frame (the keyframed offset, and B36 start / end,
 *  baked into the selector). */
function resolveTextAnimatorsAt(active: TextAnimator[], frame: number): ResolvedTextAnimator[] {
  return active.map((a) => ({
    splitMode: a.splitMode,
    selector: a.offset || a.start || a.end
      ? {
          ...a.selector,
          ...(a.offset ? { offset: evaluateNumber(a.offset, frame) } : {}),
          ...(a.start ? { start: evaluateNumber(a.start, frame) } : {}),
          ...(a.end ? { end: evaluateNumber(a.end, frame) } : {}),
        }
      : a.selector,
    delta: a.delta,
  }));
}

/** The layer's animators at one frame plus its B82 typing schedule (explicit-weight animators over `content`). */
function textAnimatorsWithTypingAt(layer: TextLayer, active: TextAnimator[], content: string, frame: number): ResolvedTextAnimator[] {
  const base = resolveTextAnimatorsAt(active, frame);
  if (!layer.typing?.enabled) return base;
  return [...base, ...typingAnimatorsAt(layer.typing, content, frame)];
}

/** Where one glyph sits in the layer raster (see expandTextGlyphs): its line's left edge, its centre's
 *  distance along that line, the line's top and its tracking shifts (this frame / the previous one). */
interface GlyphSlot {
  startX: number;
  centerDist: number;
  lineTop: number;
  shift: number;
  prevShift: number;
}

// Per-character text animation: expand a text layer with active animators into per-glyph stamps -
// mirrors the cloner, so the renderer draws each glyph as a normal 1-char text quad (ZERO renderer
// changes). Every laid-out LINE is placed like the whole-layer raster draws it (B36 multi-line + wrapped
// text, B45 fixed / fixedWidth boxes and their horizontal alignment): `mapLinesToContent` maps the
// canvas word-wrap's lines back onto content indices, each line is aligned inside the layer canvas and
// each stamp is a POINT-mode 1-glyph text whose own canvas is offset to the line's top. Text on a path
// stays single-line (multi-line on a path keeps the whole-layer render). BROWSER-GATED measurement:
// glyph x/y come from canvas measurement (OffscreenCanvas); the per-glyph delta math is unit-tested
// (scripts/verify-textanimator.mjs); placement, tracking, multi-line / box layout and per-glyph motion
// blur through resolveFrame by scripts/verify-text-glyph-motion.mjs (with a measurement stub).
function expandTextGlyphs(
  layer: TextLayer,
  baseText: ResolvedText,
  world: ResolvedTransform,
  frame: number,
  common: Pick<ResolvedLayer, 'visible' | 'blendMode' | 'motionBlur' | 'shadow' | 'glow' | 'blur' | 'layerType'>,
  textPathData: { nodes: TextPathNode[]; closed: boolean; align: boolean; margin: number } | null,
  glyphBlur: GlyphBlurContext | null = null,
): ResolvedLayer[] | null {
  const active = (layer.animators ?? []).filter((a) => a.enabled);
  const content = baseText.content;
  const decode = layer.decode?.enabled ? layer.decode : null;
  const onPath = textPathData && textPathData.nodes.length >= 2 ? textPathData : null;
  // Mixed styles (accent word): per-character face + fill runs. Drawn as glyph stamps even with no
  // animator, since the whole-layer raster draws one style.
  const runs = baseText.runs && baseText.runs.length > 1 ? baseText.runs : null;
  // B82: a typing schedule reveals (and tints) glyphs like an animator.
  const typing = layer.typing?.enabled ? layer.typing : null;
  if ((active.length === 0 && !decode && !onPath && !runs && !typing) || !content) return null;

  const layout = getTextLayout(baseText);
  const singleLine = layout.lines.length === 1 && !content.includes('\n') && layout.lines[0] === content;
  // Text on a path flows ONE line along the path: multi-line on a path keeps the whole-layer render.
  if (onPath && !singleLine) return null;
  const lineRanges = singleLine ? [{ start: 0, end: content.length }] : mapLinesToContent(content, layout.lines);
  if (!lineRanges) return null;
  // Box / multi-line stamps draw their glyph centred in the stamp raster, so the glyph centre IS the
  // quad centre (left / right drawing sits up to half a pixel off: the raster width is ceil'd). The
  // legacy single-line point path keeps the layer's alignment (byte-identical resolve).
  const stampAlign = singleLine && baseText.mode === 'point' ? baseText.textAlign : 'center';

  // Decode (B9): the reveal fraction for this frame; each unrevealed glyph shows a seeded scramble char.
  const decProgress = decode ? evaluateNumber(decode.progress, frame) : 1;
  // Text-on-path (B9b): total arc length, computed once (glyph fractions map into it below).
  const pathLen = onPath ? totalPathLength(onPath.nodes, onPath.closed) : 0;

  const deltas = accumulateGlyphDeltas(content, textAnimatorsWithTypingAt(layer, active, content, frame));
  // Per-glyph motion blur: the same glyph one frame earlier (animator deltas + tracking at prevFrame,
  // under the layer's previous world transform). Only when the layer has motion blur on.
  const prevDeltas = glyphBlur && (active.length > 0 || typing) ? accumulateGlyphDeltas(content, textAnimatorsWithTypingAt(layer, active, content, glyphBlur.prevFrame)) : null;

  // Stamps draw plain run-less text; a run's stamps take that run's face + fill.
  const plainText: ResolvedText = { ...baseText };
  delete plainText.runs;
  const runTexts = runs
    ? runs.map((r): ResolvedText => ({ ...plainText, fontFamily: r.fontFamily, fontWeight: r.fontWeight, fontStyle: r.fontStyle, fillColor: r.fillColor, fill: r.fill }))
    : null;
  // adv[k] = x advance to reach the k-th of the glyphs `idx` laid end to end on one line. One style:
  // measured on the joined string (kerned). Runs: each run's stretch measured in its own face (kerned
  // inside the run), the stretches laid end to end.
  const advancesOf = (idx: readonly number[]): number[] => {
    const adv = new Array<number>(idx.length + 1);
    adv[0] = 0;
    if (!runs || !runTexts) {
      const str = idx.length === content.length ? content : idx.map((j) => content[j]).join('');
      for (let k = 1; k <= idx.length; k++) adv[k] = measureAdvance(baseText, str, k);
      return adv;
    }
    for (let k = 0; k < idx.length;) {
      const ri = runs.indexOf(runAt(runs, idx[k]));
      let e = k + 1;
      while (e < idx.length && runs.indexOf(runAt(runs, idx[e])) === ri) e++;
      const str = idx.slice(k, e).map((j) => content[j]).join('');
      for (let q = k + 1; q <= e; q++) adv[q] = adv[k] + measureAdvance(runTexts[ri], str, q - k);
      k = e;
    }
    return adv;
  };

  const { canvasWidth, canvasHeight, padding, lineHeightPx } = layout;
  const spacing = baseText.letterSpacing;
  // B45 reflow: hidden glyphs take no space, so each line re-aligns to what is visible this frame.
  const reflow = layer.reflowHidden === true;
  const slots = new Array<GlyphSlot | undefined>(content.length);
  lineRanges.forEach((range, li) => {
    const lineTop = padding + li * lineHeightPx;
    // A fixed box clips its raster at the box bottom: lines starting below it draw nothing.
    if (baseText.mode === 'box' && lineTop >= canvasHeight) return;
    const idx: number[] = [];
    for (let j = range.start; j < range.end; j++) if (!reflow || deltas[j].opacity > 0.001) idx.push(j);
    if (idx.length === 0) return;
    const adv = advancesOf(idx);
    // The raster's line width has no letter spacing after the last glyph.
    const lineW = spacing !== 0 ? adv[idx.length] - spacing : adv[idx.length];
    const startX = lineStartX(baseText.textAlign, canvasWidth, padding, lineW);
    // Animator tracking: per-glyph X shift, re-aligned per line like the layout (zeros without tracking).
    const shifts = trackingShifts(idx.map((j) => deltas[j]), baseText.textAlign, baseText.fontSize);
    const prevShifts = prevDeltas ? trackingShifts(idx.map((j) => prevDeltas[j]), baseText.textAlign, baseText.fontSize) : null;
    idx.forEach((j, k) => {
      slots[j] = { startX, centerDist: adv[k] + (adv[k + 1] - adv[k]) / 2, lineTop, shift: shifts[k], prevShift: prevShifts ? prevShifts[k] : 0 };
    });
  });

  // The glyph's transform relative to the layer (before composing with the world transform).
  // `centerDist` = the glyph centre's distance along its line. The renderer centres every text quad on
  // its position (the anchor is an offset FROM the centre - see the text vertex shader), and a 1-glyph
  // point stamp's canvas is that glyph plus the point padding and ONE line box, so a stamp lands on its
  // glyph by placing its centre at the glyph centre relative to the layer canvas centre: x along the
  // aligned line, y = the line's top (minus the stamp's own top padding) + half the stamp height. For a
  // single-line point text the stamp and layer canvases have the same height, so y is exactly 0. At
  // rotation 0 the layer quad's placement does not depend on its anchor, so neither does the stamp's.
  const childTransform = (d: GlyphDelta, shiftX: number, slot: GlyphSlot, lineY: number): ResolvedTransform => {
    const along = slot.centerDist + shiftX;
    let posX = slot.startX + along - canvasWidth / 2 + d.tx;
    let posY = lineY === 0 ? d.ty : lineY + d.ty;
    let rot = d.rotation;
    if (onPath) {
      // Text-on-path (B9b): the glyph's along-text distance maps to an arc-length point + tangent on
      // the path (layer-local space, as before).
      const { position, angle } = pointAndAngleAt(onPath.nodes, onPath.closed, glyphPathFraction(along, pathLen, onPath.margin));
      posX = position[0] - world.anchorX + d.tx;
      posY = position[1] - world.anchorY + d.ty;
      rot = (onPath.align ? angle : 0) + d.rotation;
    }
    // Scale / rotate about the glyph centre (anchor 0 = the stamp quad's centre).
    return {
      positionX: posX,
      positionY: posY,
      rotation: rot,
      scaleX: d.sx,
      scaleY: d.sy,
      anchorX: 0,
      anchorY: 0,
      opacity: d.opacity,
      positionZ: 0,
      // Per-character 3D (B9c): out-of-plane spin per glyph. composeTransforms adds the layer's own
      // 3D rotation; writeCard3D renders the card MVP when the stamp is3D + a camera is active.
      rotationX: d.rx,
      rotationY: d.ry,
    };
  };

  const stamps: ResolvedLayer[] = [];
  for (let j = 0; j < content.length; j++) {
    const slot = slots[j];
    const ch = content[j];
    const d = deltas[j];
    // Skip whitespace (no glyph), glyphs on no drawn line and fully-transparent glyphs (cheap - a
    // reveal hides many).
    if (slot && ch.trim() !== '' && d.opacity > 0.001) {
      // Decode swaps the SHOWN character (position/advance still use the real char, so glyphs flicker
      // in place). Absent: the real char.
      const showCh = decode ? decodeCharAt(ch, j, content.length, decProgress, frame, decode.seed, decode.charset, decode.scrambleHold) : ch;
      const styled = runs && runTexts ? runTexts[runs.indexOf(runAt(runs, j))] : plainText;
      // A stamp is always a POINT text (a box-mode stamp would rasterize the whole box).
      const stampText: ResolvedText = { ...styled, content: showCh, mode: 'point', textAlign: stampAlign, measuredWidth: 0, measuredHeight: 0 };
      // B36 animator skew + fill colour (mixed from the glyph's own colour in linear light).
      if (d.skew !== 0) stampText.skewX = d.skew;
      if (d.fills) stampText.fillColor = d.fills.reduce((c, f) => mixColorLinear(c, f.color, f.w), styled.fillColor);
      const m = measureText(stampText);
      stampText.measuredWidth = m.width;
      stampText.measuredHeight = m.height;
      const lineY = slot.lineTop - TEXT_POINT_PADDING + m.height / 2 - canvasHeight / 2;
      // B64: a gradient fill spans the whole text box (as on the whole-layer raster), placed at this
      // glyph's home slot so the colour sticks to the glyph while it animates.
      if (stampText.fill) {
        const homeX = slot.startX + slot.centerDist;
        const homeY = slot.lineTop - TEXT_POINT_PADDING + m.height / 2;
        stampText.fillFrame = { x: m.width / 2 - homeX, y: m.height / 2 - homeY, width: canvasWidth, height: canvasHeight };
      }
      const transform = composeTransforms(world, childTransform(d, slot.shift, slot, lineY));
      // Per-glyph motion blur: velocity of THIS glyph (animator slide/scale/spin + tracking + the layer's
      // own motion), so a static layer whose letters fly in still streaks. Replaces the layer-level
      // descriptor on the stamp; the renderer's existing per-layer blur pass draws it unchanged.
      const stampMotionBlur = glyphBlur && prevDeltas
        ? motionBlurBetween(
            transform,
            composeTransforms(glyphBlur.prevWorld, childTransform(prevDeltas[j], slot.prevShift, slot, lineY)),
            glyphBlur.shutter,
            glyphBlur.phase,
          )
        : common.motionBlur;
      // Per-character blur (B9d): a gaussian blur per stamp = the layer's base blur + the glyph's
      // accumulated blur delta. Each stamp is a text draw that carries `blur` through the existing
      // per-layer blur pipeline (no new render). Absent (blur 0): the shared base blur is untouched.
      const glyphGauss: ResolvedBlur | undefined = d.blur > 0
        ? { type: 'gaussian', radius: d.blur + (common.blur?.radius ?? 0), angle: 0, centerX: 0.5, centerY: 0.5, strength: 0, passes: common.blur?.passes ?? 2 }
        : common.blur;
      stamps.push({ ...common, motionBlur: stampMotionBlur, id: `${layer.id}#g${j}`, transform, text: stampText, blur: glyphGauss, ...(layer.is3D ? { is3D: true } : {}) });
    }
  }
  // Return the stamp list even when empty (every glyph currently hidden) - an empty result must draw
  // nothing, NOT fall back to rendering the whole string. null is reserved for "can't expand" above.
  return stamps;
}

function resolveTextLayer(layer: TextLayer, frame: number, getStyle?: StyleLookup): ResolvedText {
  const span = layer.content.spans[0];
  if (!span) {
    return {
      content: '',
      mode: 'point',
      boxWidth: 300,
      boxHeight: 200,
      fontFamily: 'Inter',
      fontWeight: 400,
      fontStyle: 'normal',
      fontSize: 48,
      lineHeight: 1.2,
      letterSpacing: 0,
      fillColor: [1, 1, 1, 1],
      strokeColor: [0, 0, 0, 0],
      strokeWidth: 0,
      textAlign: 'center',
      underline: false,
      strikethrough: false,
      measuredWidth: 0,
      measuredHeight: 0,
    };
  }

  const style = span.style;
  const fullText = layer.content.spans.map((s) => {
    const t = s.style.textTransform;
    if (t === 'uppercase') return s.text.toUpperCase();
    if (t === 'lowercase') return s.text.toLowerCase();
    if (t === 'capitalize') return s.text.replace(/\b\w/g, (c) => c.toUpperCase());
    return s.text;
  }).join('');

  const bb = layer.layoutConfig.boundingBox;
  const mode: 'point' | 'box' = bb.type === 'auto' ? 'point' : 'box';
  const boxWidth = bb.type === 'fixed' ? bb.width : bb.type === 'fixedWidth' ? bb.width : 300;
  const boxHeight = bb.type === 'fixed' ? bb.height : 200;

  const resolved: ResolvedText = {
    content: fullText,
    mode,
    boxWidth,
    boxHeight,
    fontFamily: style.fontFamily,
    fontWeight: style.fontWeight,
    fontStyle: style.fontStyle,
    fontSize: evaluateNumber(layer.animOverrides.fontSize, frame),
    lineHeight: evaluateNumber(layer.animOverrides.lineHeight, frame),
    letterSpacing: evaluateNumber(layer.animOverrides.letterSpacing, frame),
    // B33: keyed text colour tracks replace the static (style-linked) colours.
    fillColor: evalAnimColor(layer.animProps?.textColor, resolveStyleColor(layer.fillStyleId, style.color, getStyle), frame),
    strokeColor: evalAnimColor(layer.animProps?.textStrokeColor, resolveStyleColor(layer.strokeStyleId, style.strokeColor, getStyle), frame),
    // B64: the span style's strokeWidth (what agents and the style panel write) applies unless the
    // animated override is keyed or non-zero; before this it was ignored and outline text drew nothing.
    strokeWidth: textStrokeWidth(layer.animOverrides.strokeWidth, style.strokeWidth, frame),
    textAlign: layer.layoutConfig.horizontalAlign,
    underline: style.underline,
    strikethrough: style.strikethrough,
    fill: style.fill,
    measuredWidth: 0,
    measuredHeight: 0,
  };
  // Mixed styles (accent word): per-character runs when spans differ. A run that keeps the base colour
  // follows the layer's linked fill style like the rest of the text.
  const runs = textRunsFromSpans(layer.content.spans);
  if (runs) {
    const base = style.color;
    resolved.runs = runs.map((r) => (r.fillColor.every((v, i) => v === base[i]) ? { ...r, fillColor: resolved.fillColor } : r));
  }
  const measured = measureText(resolved);
  resolved.measuredWidth = measured.width;
  resolved.measuredHeight = measured.height;
  return resolved;
}

/** The source time in SECONDS a video layer shows at a comp frame (Time Remap or the constant-rate mapping), or
 *  null when the clip is frozen on a source frame. */
function videoSourceSeconds(layer: VideoLayer, frame: number, compositionFrameRate: number): number | null {
  const v = layer.video;
  if (v.freezeSourceFrame != null && !v.timeRemap) return null;
  // Animated Time Remap (curve value = source seconds) supersedes playbackRate/reversed/freeze;
  // otherwise the classic constant-rate mapping.
  return v.timeRemap
    ? evaluateNumber(v.timeRemap, frame)
    : linearSourceSeconds(frame, layer.inPoint, layer.outPoint, v.startOffset, compositionFrameRate, v.playbackRate, !!v.reversed);
}

function resolveVideoLayer(layer: VideoLayer, frame: number, compositionFrameRate: number, useFlowBake = true): ResolvedVideo | null {
  const v = layer.video;
  const totalSourceFrames = Math.round(v.sourceDuration * v.sourceFrameRate);
  let clampedFrame: number;
  let sourceFrameB: number | undefined;
  let blendMix: number | undefined;
  const seconds = videoSourceSeconds(layer, frame, compositionFrameRate);
  if (seconds == null) {
    // Freeze pins the whole clip to one source frame (captured at the playhead). No blend.
    clampedFrame = Math.max(0, Math.min(Math.floor(v.freezeSourceFrame ?? 0), Math.max(0, totalSourceFrames - 1)));
  } else {
    // B98: inside a baked flow range the clip draws the bake asset's in-between frame (frame-mixed between bake
    // frames when Frame Mix is on); everywhere else the source path below, unchanged.
    const baked = useFlowBake && v.flowBake ? flowBakeFrames(v.flowBake, seconds * v.sourceFrameRate, !!v.frameBlend) : null;
    if (baked && v.flowBake) {
      return {
        assetId: v.flowBake.assetId,
        sourceFrame: baked.frameA,
        sourceWidth: v.sourceWidth,
        sourceHeight: v.sourceHeight,
        playbackRate: v.playbackRate,
        playbackMode: v.playbackMode,
        proxyScale: v.proxyScale,
        ...(baked.frameB != null ? { sourceFrameB: baked.frameB, blendMix: baked.mix, interp: 'mix' as const } : {}),
      };
    }
    if (v.frameBlend) {
      const split = frameBlendSplit(seconds, v.sourceFrameRate, totalSourceFrames);
      clampedFrame = split.frameA;
      if (split.mix > 1e-4 && split.frameB !== split.frameA) { sourceFrameB = split.frameB; blendMix = split.mix; }
    } else {
      clampedFrame = sourceFrameFromSeconds(seconds, v.sourceFrameRate, totalSourceFrames);
    }
  }

  return {
    assetId: v.assetId,
    sourceFrame: clampedFrame,
    sourceWidth: v.sourceWidth,
    sourceHeight: v.sourceHeight,
    playbackRate: v.playbackRate,
    playbackMode: v.playbackMode,
    proxyScale: v.proxyScale,
    ...(sourceFrameB != null ? { sourceFrameB, blendMix, interp: v.retimeInterp ?? 'mix' } : {}),
  };
}

/** B97: the SOURCE frame index a video layer shows at a comp frame (what the resolver draws from the source; a
 *  frame-blended clip's frame A; a flow bake is ignored). Used to find the source range a matte bake needs. */
export function videoLayerSourceFrame(layer: VideoLayer, frame: number, compositionFrameRate: number): number {
  return resolveVideoLayer(layer, frame, compositionFrameRate, false)?.sourceFrame ?? 0;
}

/**
 * B100: a Scene3D material texture at a comp frame. An image asset passes through; a video LAYER of this
 * composition resolves to the frame it shows there through its own timing (trim, speed, reverse, freeze, Time
 * Remap, flow bake; frame A of a blend), held at its first / last frame outside the clip so the picture never
 * vanishes and the source layer may be hidden. Null when the layer is gone or is not a video layer.
 */
export function resolveScene3DTexture(tex: Scene3DTexture, frame: number, compositionFrameRate: number): ResolvedScene3DTexture | null {
  if (tex.kind === 'image') return { kind: 'image', assetId: tex.assetId };
  const l = _layerById.get(tex.layerId);
  if (!l || l.type !== 'video') return null;
  const f = Math.max(l.inPoint, Math.min(Math.max(l.inPoint, l.outPoint - 1), frame));
  const v = resolveVideoLayer(l, f, compositionFrameRate, true);
  if (!v) return null;
  return { kind: 'video', layerId: l.id, assetId: v.assetId, sourceFrame: v.sourceFrame, playbackRate: v.playbackRate, width: v.sourceWidth, height: v.sourceHeight };
}

/** B98: the fractional source position (source frames, clamped into the source) a video layer shows at a comp
 *  frame: the range and speed a flow bake needs. A frozen clip returns its frozen frame. */
export function videoLayerSourcePosition(layer: VideoLayer, frame: number, compositionFrameRate: number): number {
  const v = layer.video;
  const last = Math.max(0, Math.round(v.sourceDuration * v.sourceFrameRate) - 1);
  const seconds = videoSourceSeconds(layer, frame, compositionFrameRate);
  const pos = seconds == null ? Math.floor(v.freezeSourceFrame ?? 0) : seconds * v.sourceFrameRate;
  return Number.isFinite(pos) ? Math.max(0, Math.min(last, pos)) : 0;
}

// B60: the cloner's per-instance source ids (absent / empty = the single sourceRef layer, as before), the
// source order ('random' + seed; absent = cycle) and each extra source's scale / rotation / opacity relative
// to the main source's settled transform (an extra source scaled to 0.5 draws its copies at half the main
// source's size). Position is not carried over: the main source's position still offsets every copy.
function clonerSourcesField(
  cloner: ClonerLayer, frame: number, source: Layer | undefined,
): Pick<ResolvedCloner, 'sourceLayerIds' | 'sourceOrder' | 'sourceSeed' | 'sourceRelative'> {
  const ids = Array.isArray(cloner.sources) ? cloner.sources.filter((s): s is string => typeof s === 'string' && s.length > 0) : [];
  if (!ids.length) return {};
  const out: Pick<ResolvedCloner, 'sourceLayerIds' | 'sourceOrder' | 'sourceSeed' | 'sourceRelative'> = { sourceLayerIds: ids };
  if (cloner.sourceOrder === 'random') {
    out.sourceOrder = 'random';
    out.sourceSeed = typeof cloner.sourceSeed === 'number' && Number.isFinite(cloner.sourceSeed) ? Math.trunc(cloner.sourceSeed) : 0;
  }
  if (source) {
    const main = resolveTransformRaw(source.transform, settledFrame(source.transform));
    let rel: ResolvedCloner['sourceRelative'];
    for (const id of ids) {
      if (id === source.id) continue;
      const l = _layerById.get(id);
      if (!l || !('transform' in l) || !l.transform) continue;
      const own = resolveTransformRaw(l.transform, frame);
      const r = relativeSourceTransform(own, main);
      if (isIdentityRelative(r)) continue;
      (rel ??= {})[id] = r;
    }
    if (rel) out.sourceRelative = rel;
  }
  return out;
}

// B60 follow-up: a data-bound cloner's per-instance content. Each instanceSources[j] (the source with the
// bound values written in, core/overrides) is resolved at this frame through a one-layer composition, so
// copy j draws its own text / size / colour. Same frame, same in / out as the source; parent and track are
// dropped (the stamp gets the instance transform anyway). Module-level maps are saved and restored like the
// precomp recursion does.
function resolveDataBoundContent(
  composition: Composition, frame: number, instanceSources: Layer[], ctx: ResolveContext | undefined,
): ResolvedLayer[] | undefined {
  const savedOffsets = _layoutOffsets;
  const savedSizes = _layoutContainerSizes;
  const savedById = _layerById;
  const savedIndexById = _sortedIndexById;
  try {
    const out: ResolvedLayer[] = [];
    for (const src of instanceSources) {
      const solo = { ...src, parentId: null, trackId: null, visible: true } as Layer;
      const rf = resolveFrame({ ...composition, layers: [solo], tracks: [], physicsBindings: [] }, frame, ctx);
      const hit = rf.layers.find((l) => l.id === src.id);
      if (!hit) return undefined;
      out.push(hit);
    }
    return out;
  } finally {
    _layoutOffsets = savedOffsets;
    _layoutContainerSizes = savedSizes;
    _layerById = savedById;
    _sortedIndexById = savedIndexById;
  }
}

// B57: a precomp's effect stack (B50 keyed params evaluated at this frame). Empty ({}) without effects,
// so precomps without a stack resolve exactly as before.
function precompEffectsField(layer: PrecompLayer, frame: number): { effects?: ResolvedEffect[] } {
  const effects = resolveEffectStack(layer.effects, layer.effectsEnabled !== false, effectParamEvaluator(layer.animProps, frame));
  return effects.length ? { effects } : {};
}

// B91: a video layer's effect stack (B50 keyed params) + basic filters (B91 keyed overrides) at this frame.
// Empty ({}) when it has neither, so footage without effects resolves exactly as before. B95: a scene3d layer's
// rendered frame takes the same stack + filters.
function videoEffectsField(layer: Pick<VideoLayer, 'effects' | 'effectsEnabled' | 'animProps' | 'filters'>, frame: number): { effects?: ResolvedEffect[]; filters?: ImageFilters } {
  const effects = resolveEffectStack(layer.effects, layer.effectsEnabled !== false, effectParamEvaluator(layer.animProps, frame));
  const filters = resolveAnimFilters(resolveAdjustmentFilters(layer.filters), layer.animProps, frame);
  return { ...(effects.length ? { effects } : {}), ...(isIdentityFilters(filters) ? {} : { filters }) };
}

function resolveImageLayer(layer: ImageLayer, frame: number): ResolvedImage {
  // Ordered stack, honoring the per-effect enable AND the layer master switch (B11a). B50: a param
  // with a keyed animProps.effectParams track is evaluated at this frame; the rest are copied through.
  const effects = resolveEffectStack(layer.effects, layer.effectsEnabled !== false, effectParamEvaluator(layer.animProps, frame));
  return {
    assetId: layer.image.assetId,
    sourceWidth: layer.image.sourceWidth,
    sourceHeight: layer.image.sourceHeight,
    // B91: keyed filter overrides (animProps.filter*) evaluated at this frame; unkeyed = layer.filters itself.
    filters: resolveAnimFilters(layer.filters, layer.animProps, frame),
    colorCorrection: layer.colorCorrection,
    effects,
  };
}

function resolveMask(masks: Mask[] | undefined, frame: number): ResolvedMask | undefined {
  if (!masks || masks.length === 0) return undefined;
  const mask = masks.find((m) => m.enabled);
  if (!mask) return undefined;
  const pos = evaluateVec2(mask.position, frame);
  const size = evaluateVec2(mask.size, frame);
  return {
    type: mask.type,
    centerX: pos[0],
    centerY: pos[1],
    sizeX: size[0],
    sizeY: size[1],
    rotation: evaluateNumber(mask.rotation, frame),
    feather: Math.max(0, evaluateNumber(mask.feather, frame)),
    invert: mask.inverted,
    opacity: clamp(evaluateNumber(mask.opacity, frame), 0, 1),
    points: Math.max(3, Math.round(mask.points)),
    innerRadius: Math.max(0, evaluateNumber(mask.innerRadius, frame)),
    ...maskPathFields(mask, frame),
    ...maskModeFields(mask, frame),
    ...maskBlocksFields(mask, frame),
  };
}

// B54 pixel-block mask: evaluate the keyed progress. Empty ({}) for every other mask (unchanged).
function maskBlocksFields(mask: Mask, frame: number): { blocks?: ResolvedMaskBlocks } {
  const b = mask.blocks;
  if (!b) return {};
  const p = evaluateNumber(b.progress, frame);
  return {
    blocks: {
      size: b.size, seed: b.seed, order: b.order, angle: b.angle, jitter: b.jitter, direction: b.direction,
      progress: Number.isFinite(p) ? clamp(p, 0, 1) : 0,
    },
  };
}

// Freeform path mask (B10c foundation): evaluate the optional outline + per-vertex feather for the
// frame. Empty ({}) for ordinary parametric masks, so ResolvedMask is unchanged for them.
function maskPathFields(mask: Mask, frame: number): { vertices?: PathVertex[]; feathers?: number[] } {
  if (!mask.vertices && !(mask.pathKeyframes && mask.pathKeyframes.length > 0)) return {};
  const vertices = resolveMaskVertices(mask.vertices, mask.pathKeyframes, frame);
  const feathers = resolveMaskFeathers(mask.feathers, vertices.length, Math.max(0, evaluateNumber(mask.feather, frame)));
  return { vertices, feathers };
}

// Mask mode + expansion (B10e). Empty ({}) for a mask with neither, so legacy masks resolve unchanged.
function maskModeFields(mask: Mask, frame: number): { mode?: Mask['mode']; expansion?: number } {
  const out: { mode?: Mask['mode']; expansion?: number } = {};
  if (mask.mode) out.mode = mask.mode;
  if (mask.expansion) {
    const e = evaluateNumber(mask.expansion, frame);
    if (Number.isFinite(e) && e !== 0) out.expansion = e;
  }
  return out;
}

function resolveMasks(masks: Mask[] | undefined, frame: number): ResolvedMask[] {
  if (!masks || masks.length === 0) return [];
  const result: ResolvedMask[] = [];
  for (const mask of masks) {
    if (!mask.enabled) continue;
    const pos = evaluateVec2(mask.position, frame);
    const size = evaluateVec2(mask.size, frame);
    result.push({
      type: mask.type,
      centerX: pos[0],
      centerY: pos[1],
      sizeX: size[0],
      sizeY: size[1],
      rotation: evaluateNumber(mask.rotation, frame),
      feather: Math.max(0, evaluateNumber(mask.feather, frame)),
      invert: mask.inverted,
      opacity: clamp(evaluateNumber(mask.opacity, frame), 0, 1),
      points: Math.max(3, Math.round(mask.points)),
      innerRadius: Math.max(0, evaluateNumber(mask.innerRadius, frame)),
      ...maskPathFields(mask, frame),
      ...maskModeFields(mask, frame),
      ...maskBlocksFields(mask, frame),
    });
  }
  return result;
}

// Resolve a layer's world-space transform at a given frame, including parent
// composition and any motion-path override. Shared by the main resolve pass and
// the motion-blur velocity sampling (which re-resolves at frame - 1).
function worldTransformAt(
  layer: Layer,
  layers: Layer[],
  motionPaths: MotionPath[],
  frame: number,
): ResolvedTransform {
  const localTransform = resolveTransform(layer.transform, frame);
  const parentTransform = getParentTransform(layer.id, layers, frame, motionPaths);
  let worldTransform = composeTransforms(parentTransform, localTransform);

  const layerPath = motionPaths.find((p) => p.layerId === layer.id && p.nodes.length >= 2);
  if (layerPath) {
    const { position, angle } = evaluateMotionPathAtFrame(layerPath, frame);
    worldTransform = { ...worldTransform, positionX: position[0], positionY: position[1] };
    if (layerPath.orientToPath) {
      worldTransform = { ...worldTransform, rotation: angle };
    }
  }
  return worldTransform;
}

// Derive the analytic motion-blur descriptor from frame-to-frame motion. We
// re-resolve the world transform one frame earlier and diff the pivot position,
// rotation and scale. This captures keyframed animation, motion paths, manual
// moves and anything else that changes the transform - without inspecting
// keyframes directly. Returns undefined when blur is disabled or the layer is
// effectively static, so the renderer keeps its zero-overhead fast path.
function computeMotionBlur(
  layer: Layer,
  current: ResolvedTransform,
  layers: Layer[],
  motionPaths: MotionPath[],
  frame: number,
  compShutterAngle?: number,
  compShutterPhase?: number,
): ResolvedMotionBlur | undefined {
  if (!getMotionBlur(layer)) return undefined;

  // Composition shutter angle is the global streak length; the per-layer shutter is a relative factor.
  const shutter = effectiveShutterAngle(compShutterAngle, layer.motionBlurShutter);
  if (shutter <= 0) return undefined;
  const phase = shutterPhaseFraction(compShutterPhase, shutter);

  // B66: the previous sample may sit before the clip's in-point. Transforms (own keys and the parent
  // chain) are defined there, so a layer that enters while it - or its parent / camera null - is already
  // moving smears on its first frame, as in After Effects. It used to clamp to the in-point and render
  // the first frame sharp. Only comp frame 0 has no earlier sample.
  const prevFrame = Math.max(frame - 1, 0);
  const prev = prevFrame === frame
    ? current
    : worldTransformAt(layer, layers, motionPaths, prevFrame);

  return motionBlurBetween(current, prev, shutter, phase);
}

/**
 * What per-glyph text motion blur needs from the layer: the effective shutter + phase and the layer's
 * world transform one frame earlier. Null when the layer's motion blur is off, the shutter is closed,
 * or there is no earlier frame (first frame of the clip).
 */
function glyphMotionBlurContext(
  layer: Layer,
  layers: Layer[],
  motionPaths: MotionPath[],
  frame: number,
  compShutterAngle?: number,
  compShutterPhase?: number,
): GlyphBlurContext | null {
  if (!getMotionBlur(layer)) return null;
  const shutter = effectiveShutterAngle(compShutterAngle, layer.motionBlurShutter);
  if (shutter <= 0) return null;
  const prevFrame = Math.max(frame - 1, 0); // B66: see computeMotionBlur (no in-point clamp)
  if (prevFrame === frame) return null;
  return {
    shutter,
    phase: shutterPhaseFraction(compShutterPhase, shutter),
    prevFrame,
    prevWorld: worldTransformAt(layer, layers, motionPaths, prevFrame),
  };
}

// Derive the resolved shadow descriptor for a layer at the current frame. The
// shadow is anchored at the layer's pivot (so the cast appears to grow from the
// object's base) and projected by the renderer. Returns undefined when the
// shadow is disabled, keeping the zero-overhead fast path for layers without it.
function computeShadow(
  shadow: LayerShadow | undefined,
  current: ResolvedTransform,
  anim: LayerAnimProps | undefined,
  frame: number,
): ResolvedShadow | undefined {
  if (!shadow || !shadow.enabled) return undefined;
  // B47: keyed animProps tracks override the static numbers (absent = the static values).
  return {
    color: evalAnimColor(anim?.shadowColor, shadow.color, frame),
    lightAngle: evalAnimNumber(anim?.shadowAngle, shadow.lightAngle, frame),
    lightDistance: evalAnimNumber(anim?.shadowDistance, shadow.lightDistance, frame),
    shadowScale: evalAnimNumber(anim?.shadowScale, shadow.shadowScale, frame),
    blurRadius: Math.max(0, evalAnimNumber(anim?.shadowBlur, shadow.blurRadius, frame)),
    onlyShadow: shadow.onlyShadow,
    pivotX: current.positionX + current.anchorX,
    pivotY: current.positionY + current.anchorY,
  };
}

function computeGlow(
  glow: LayerGlow | undefined,
  anim: LayerAnimProps | undefined,
  frame: number,
): ResolvedGlow | undefined {
  if (!glow || !glow.enabled) return undefined;
  // B47: keyed animProps tracks override the static numbers / colour (absent = the static values).
  return {
    mode: glow.mode,
    onlyGlow: glow.onlyGlow,
    color: evalAnimColor(anim?.glowColor, glow.color, frame),
    intensity: Math.max(0, evalAnimNumber(anim?.glowIntensity, glow.intensity, frame)),
    radius: Math.max(0, evalAnimNumber(anim?.glowRadius, glow.radius, frame)),
    threshold: evalAnimNumber(anim?.glowThreshold, glow.threshold, frame),
    // B12: carried for the browser-gated light-wrap / glint passes (absent = off).
    lightWrap: glow.lightWrap,
    glints: glow.glints,
    glintLength: glow.glintLength,
    glintAngle: glow.glintAngle,
  };
}

function computeBlur(
  blur: LayerBlur | undefined,
  anim: LayerAnimProps | undefined,
  frame: number,
): ResolvedBlur | undefined {
  if (!blur || !blur.enabled) return undefined;
  // B50: keyframable radius / strength / angle (a ramp to 0 drops the pass, like a static 0 radius).
  const radius = Math.max(0, evalAnimNumber(anim?.blurRadius, blur.radius, frame));
  const strength = Math.max(0, evalAnimNumber(anim?.blurStrength, blur.strength, frame));
  if (radius <= 0 && strength <= 0) return undefined;
  // A keyed gaussian ramped to radius 0 is a passthrough in the shader (radius < 0.5): drop the two
  // passes on those frames. (A static blur keeps its legacy behaviour exactly.)
  if (blur.type === 'gaussian' && radius <= 0 && (anim?.blurRadius?.keyframes.length ?? 0) > 0) return undefined;
  return {
    type: blur.type,
    radius,
    angle: evalAnimNumber(anim?.blurAngle, blur.angle, frame),
    // B91: keyframable radial / spin centre.
    centerX: evalAnimNumber(anim?.blurCenterX, blur.centerX, frame),
    centerY: evalAnimNumber(anim?.blurCenterY, blur.centerY, frame),
    strength,
    passes: blur.passes,
  };
}

// B50: per-frame evaluator for keyed effect-stack params (undefined = no overrides, the fast path).
function effectParamEvaluator(anim: LayerAnimProps | undefined, frame: number): ((type: number, paramIndex: number, value: number) => number) | undefined {
  if (!anim?.effectParams) return undefined;
  return (type, paramIndex, value) => evalEffectParam(anim, type, paramIndex, value, frame);
}

export function measureLayerPreferredSize(layer: Layer, frame: number): { width: number; height: number } {
  if (layer.type === 'shape') {
    const shape = (layer as ShapeLayer).shape;
    if (!shape) return { width: 100, height: 100 };
    switch (shape.type) {
      case 'rectangle':
        return { width: evaluateNumber(shape.width, frame), height: evaluateNumber(shape.height, frame) };
      case 'circle': {
        const r = evaluateNumber(shape.radius, frame);
        return { width: r * 2, height: (shape.radiusY ? evaluateNumber(shape.radiusY, frame) : r) * 2 };
      }
      case 'star':
      case 'polygon': {
        const outer = evaluateNumber((shape as { outerRadius: AnimatableProperty }).outerRadius, frame);
        return { width: outer * 2, height: outer * 2 };
      }
    }
  }
  if (layer.type === 'text') {
    const textLayer = layer as TextLayer;
    const bb = textLayer.layoutConfig.boundingBox;
    if (bb.type === 'fixed') return { width: bb.width, height: bb.height };
    if (bb.type === 'fixedWidth') return { width: bb.width, height: 40 };
    return { width: 200, height: 40 };
  }
  if (layer.type === 'image') {
    const img = layer as ImageLayer;
    return { width: img.image.sourceWidth || 200, height: img.image.sourceHeight || 200 };
  }
  if (layer.type === 'video') {
    const vid = layer as VideoLayer;
    return { width: vid.video.sourceWidth || 320, height: vid.video.sourceHeight || 240 };
  }
  return { width: 100, height: 100 };
}

// B89: what per-copy cloner motion blur needs - the cloner's world transform and its instance transforms one
// frame earlier. Null when neither the cloner's nor its source's motion-blur switch is on, the shutter is
// closed or there is no earlier frame (comp frame 0), so projects without blur resolve exactly as before.
function clonerInstanceBlur(
  cloner: ClonerLayer,
  source: Layer | undefined,
  opts: Parameters<typeof computeInstanceTransforms>[2],
  layers: Layer[],
  motionPaths: MotionPath[],
  frame: number,
  compShutterAngle?: number,
  compShutterPhase?: number,
): ResolvedCloner['instanceBlur'] | null {
  const own = getMotionBlur(cloner as unknown as Layer);
  const viaSource = !own && !!source && getMotionBlur(source);
  if (!own && !viaSource) return null;
  const shutter = effectiveShutterAngle(compShutterAngle, own ? cloner.motionBlurShutter : source!.motionBlurShutter);
  if (shutter <= 0) return null;
  const prevFrame = Math.max(frame - 1, 0);
  if (prevFrame === frame) return null;
  const prevInstances: Record<number, InstanceTransform> = {};
  for (const pi of computeInstanceTransforms(cloner, prevFrame, opts)) prevInstances[pi.index] = pi;
  return {
    shutter,
    phase: shutterPhaseFraction(compShutterPhase, shutter),
    prevTransform: worldTransformAt(cloner as unknown as Layer, layers, motionPaths, prevFrame),
    prevInstances,
  };
}

// Resolve a cloner field ref → an already-sampled FieldGrid, reusing the procedural
// field engine's rasterizer. Cached by the field's configJSON so it is NOT re-
// rasterized every frame (field data is treated as static; keeps instance placement
// stable/deterministic). The async worker path isn't needed here - CPU rasterization
// is synchronous, matching the pure engine's synchronous contract.
const CLONER_FIELD_RES = 128;
const _clonerFieldCache = new Map<string, { hash: string; grid: FieldGrid }>();
function resolveClonerField(fieldRef: string, layers: Layer[]): FieldGrid | undefined {
  const layer = layers.find((l) => l.id === fieldRef);
  if (!layer || layer.type !== 'fieldSampled') return undefined;
  const configJSON = layer.fieldSampled.configJSON;
  const cached = _clonerFieldCache.get(fieldRef);
  if (cached && cached.hash === configJSON) return cached.grid;
  try {
    const config = JSON.parse(configJSON);
    if (!config?.field) return undefined;
    const grid = rasterizeField(config.field, CLONER_FIELD_RES, CLONER_FIELD_RES, 0);
    _clonerFieldCache.set(fieldRef, { hash: configJSON, grid });
    return grid;
  } catch {
    return undefined;
  }
}

const EMPTY_VISITED: ReadonlySet<string> = new Set();

// In-shape Repeater (B8d): hard cap on expanded copies (perf/runaway guard) + the reused
// single-copy sentinel for shapes without a repeater (identity - keeps them byte-identical).
const MAX_REPEATER_COPIES = 300;
const SINGLE_COPY: readonly RepeaterCopy[] = [{ dx: 0, dy: 0, rotation: 0, scale: 1, opacity: 1 }];

// 2.5D (M1) - resolve the frame's active camera. AE model: the active camera is the topmost
// enabled camera layer active at this frame; with none, a default camera frames the comp 1:1.
// `sortedLayers` is in render order (topmost drawn last), so the last matching camera wins.
/**
 * The camera eye position at `frame`, honouring the optional smooth spatial-bezier path
 * (`camera.spatialTangents`). When a segment's endpoints carry no tangent the control points fall
 * on the 1/3–2/3 line, so the result is byte-identical to the plain evaluated position - this is a
 * strict, opt-in generalisation. Timing (the along-path parameter `u`) is extracted from the REAL
 * keyframe interpolation of the dominant axis, so easing/hold on the position keys still applies.
 * Exported so the 3D-view schematic can draw exactly what the renderer will show.
 */
export function resolveCameraEye(cam: CameraLayer, frame: number): Vec3 {
  const posP = cam.transform.position;
  const zP = cam.transform.positionZ;
  const point = (f: number): Vec3 => {
    const xy = evaluateVec2(posP, f);
    return [xy[0], xy[1], zP ? evaluateNumber(zP, f) : 0];
  };
  const tans = cam.camera.spatialTangents;
  if (!tans || tans.length === 0) return point(frame);

  const frames = Array.from(new Set([
    ...posP.keyframes.map((k) => k.frame),
    ...(zP ? zP.keyframes.map((k) => k.frame) : []),
  ])).sort((a, b) => a - b);
  if (frames.length < 2) return point(frame);
  if (frame <= frames[0]) return point(frames[0]);
  if (frame >= frames[frames.length - 1]) return point(frames[frames.length - 1]);

  let i = 0;
  while (i < frames.length - 1 && frame >= frames[i + 1]) i++;
  const fa = frames[i], fb = frames[i + 1];
  const A = point(fa), B = point(fb);
  const dx = B[0] - A[0], dy = B[1] - A[1], dz = B[2] - A[2];

  // Along-path parameter from the true interpolation of whichever axis moves most.
  const adx = Math.abs(dx), ady = Math.abs(dy), adz = Math.abs(dz);
  let u: number;
  if (Math.max(adx, ady, adz) < 1e-6) u = (frame - fa) / (fb - fa);
  else if (adx >= ady && adx >= adz) u = (evaluateVec2(posP, frame)[0] - A[0]) / dx;
  else if (ady >= adz) u = (evaluateVec2(posP, frame)[1] - A[1]) / dy;
  else u = ((zP ? evaluateNumber(zP, frame) : 0) - A[2]) / dz;

  const tanOut = tans.find((t) => t.frame === fa)?.tangent ?? null;
  const tanIn = tans.find((t) => t.frame === fb)?.tangent ?? null; // node's OUT dir; incoming is −it
  const c1: Vec3 = tanOut ? [A[0] + tanOut[0], A[1] + tanOut[1], A[2] + tanOut[2]] : [A[0] + dx / 3, A[1] + dy / 3, A[2] + dz / 3];
  const c2: Vec3 = tanIn ? [B[0] - tanIn[0], B[1] - tanIn[1], B[2] - tanIn[2]] : [B[0] - dx / 3, B[1] - dy / 3, B[2] - dz / 3];
  return cubicBezierVec3(A, c1, c2, B, u);
}

function resolveActiveCamera(composition: Composition, sortedLayers: Layer[], frame: number): ResolvedCamera {
  const { width, height } = composition.settings;
  let chosen: CameraLayer | null = null;
  for (const l of sortedLayers) {
    if (l.type !== 'camera') continue;
    if (!l.visible) continue;
    if (frame < l.inPoint || frame >= l.outPoint) continue;
    chosen = l;
  }
  if (!chosen) return defaultCamera(width, height);
  const t = resolveTransformRaw(chosen.transform, frame);
  // Eye honours the optional smooth spatial-bezier path; falls back to the plain transform when
  // there are no tangents (byte-identical). rotationX/Y/rotation still come from `t` (one-node aim).
  const eye: Vec3 = resolveCameraEye(chosen, frame);
  const zoom = evaluateNumber(chosen.camera.zoom, frame);
  let target: Vec3;
  if (chosen.camera.mode === 'two-node') {
    const poi = evaluateVec2(chosen.camera.pointOfInterest, frame);
    target = [poi[0], poi[1], evaluateNumber(chosen.camera.pointOfInterestZ, frame)];
  } else {
    const fwd = forwardVector(t.rotationX, t.rotationY, t.rotation);
    target = [eye[0] + fwd[0], eye[1] + fwd[1], eye[2] + fwd[2]];
  }
  const dof = chosen.camera.dofEnabled
    ? {
        // Lock to Zoom (AE): focus distance tracks Zoom live, ignoring the stored property.
        // Undefined lockToZoom ⇒ off (legacy cameras read their stored focusDistance).
        focusDistance: chosen.camera.lockToZoom ? zoom : evaluateNumber(chosen.camera.focusDistance, frame),
        aperture: evaluateNumber(chosen.camera.aperture, frame),
        blurLevel: evaluateNumber(chosen.camera.blurLevel, frame),
      }
    : null;
  // Note: filmSize/measureFilmSize/units are deliberately NOT read here - they affect only the
  // dialog's derived-field display, never the render (zoom is the sole render-affecting field).
  return cameraFromParams({ eye, target, zoom, compW: width, compH: height, dof });
}

// 2.5D (M1) - a 3D layer's world model matrix: compose local model matrices down the parent
// chain (root→leaf). Uses the module-level `_layerById` populated by resolveFrame. Dormant
// until the M3 `is3D` UI + M2 renderer consume it; harness-tested via camera3d directly.
/** B81: true when some ancestor of `layer` is a 3D layer flagged `orbitChildren` (true 3D parenting). */
function hasOrbitAncestor(layer: Layer): boolean {
  const guard = new Set<string>([layer.id]);
  let cur: Layer | undefined = layer.parentId ? _layerById.get(layer.parentId) : undefined;
  while (cur && !guard.has(cur.id)) {
    if (cur.orbitChildren && cur.is3D) return true;
    guard.add(cur.id);
    cur = cur.parentId ? _layerById.get(cur.parentId) : undefined;
  }
  return false;
}

function worldMatrixFor(layerId: string, frame: number): Mat4 {
  const chain: Layer[] = [];
  const guard = new Set<string>();
  let cur: Layer | undefined = _layerById.get(layerId);
  while (cur && !guard.has(cur.id)) {
    guard.add(cur.id);
    chain.push(cur);
    cur = cur.parentId ? _layerById.get(cur.parentId) : undefined;
  }
  chain.reverse();
  // RAW: mat4.composeModel pivots about the unscaled anchor BEFORE scale, so it must not receive the
  // scale-folded compensated pair the 2D pipeline uses (that would double-scale the pivot).
  return composeWorldMatrix(chain.map((l) => localModelMatrix(resolveTransformRaw(l.transform, frame))));
}

/** B101: the layer types a shatter modifier applies to (their draws are masked quads). */
const SHATTER_TYPES: ReadonlySet<string> = new Set(['image', 'video', 'precomp', 'text']);

/** B101: one shattered layer's draws at this frame (see the shatter post-pass in resolveFrame). */
interface ShatterRecord {
  layerId: string;
  shatter: LayerShatter;
  world: ResolvedTransform;
  entries: ResolvedLayer[];
  box: { w: number; h: number; margin: number };
  blur: GlyphBlurContext | null;
}

/** B101: the box a shattered layer breaks up (layer px) + how far its outer pieces reach past it. */
function shatterBox(main: ResolvedLayer | undefined, text: ResolvedText | undefined): { w: number; h: number; margin: number } | null {
  const t = main?.text ?? text;
  if (t) return { w: t.measuredWidth, h: t.measuredHeight, margin: t.fontSize * 0.75 + t.strokeWidth + 8 };
  if (main?.image) return { w: main.image.sourceWidth, h: main.image.sourceHeight, margin: 0 };
  if (main?.video) return { w: main.video.sourceWidth, h: main.video.sourceHeight, margin: 0 };
  if (main?.precomp) return { w: main.precomp.width, h: main.precomp.height, margin: 0 };
  return null;
}

export function resolveFrame(composition: Composition, frame: number, ctx?: ResolveContext): RenderFrame {
  const { settings, layers } = composition;
  const getStyle = ctx?.getStyle; // M21 - linked-style lookup, read through by shape/text fill+stroke
  const motionPaths = composition.motionPaths || [];
  const resolvedLayers: ResolvedLayer[] = [];
  const tracks = composition.tracks || [];
  // Frame-independent structural data (id map, render-order sort, track sets),
  // cached across frames - see getStructuralCache. Solo: when any track is soloed,
  // only soloed tracks render (AE/Premiere semantics); empty set → no-op.
  const struct = getStructuralCache(layers, tracks);
  _layerById = struct.layerById;
  _sortedIndexById = struct.indexById;
  const hiddenTrackIds = struct.hiddenTrackIds;
  const soloTrackIds = struct.soloTrackIds;
  const soloing = struct.soloing;
  const sortedLayers = struct.sortedLayers;

  // Pre-compute layout offsets for children of active layout containers
  _layoutOffsets = new Map();
  _layoutContainerSizes = new Map();
  for (const layer of layers) {
    if (!struct.hasLayoutLayers) break; // no layout/container layers → skip the O(N) pass
    if (layer.type !== 'hbox' && layer.type !== 'vbox' && layer.type !== 'grid') continue;
    if (!layer.visible) continue;
    if (frame < layer.inPoint || frame >= layer.outPoint) continue;
    const layoutLayer = layer as LayoutObjectLayer;
    const children: ChildMeasurement[] = layoutLayer.children
      .map((childId) => {
        const child = _layerById.get(childId);
        if (!child) return null;
        const override = layoutLayer.childOverrides[childId] || {
          grow: 0, shrink: 0, margin: { top: 0, right: 0, bottom: 0, left: 0 }, layoutVisibility: 'visible' as const,
        };
        const size = measureLayerPreferredSize(child, frame);
        return { id: childId, override, preferredWidth: size.width, preferredHeight: size.height };
      })
      .filter((c): c is ChildMeasurement => c !== null);

    let computed;
    if (layoutLayer.type === 'grid') {
      computed = computeGridLayout(layoutLayer.layoutParams, children);
    } else {
      const direction = layoutLayer.type === 'hbox' ? 'horizontal' : 'vertical';
      computed = computeLayout(layoutLayer.layoutParams, children, direction);
    }

    _layoutContainerSizes.set(layoutLayer.id, computed.containerSize);
    for (const [childId, rect] of Object.entries(computed.childRects)) {
      _layoutOffsets.set(childId, { x: rect.x, y: rect.y });
    }
  }

  // Pre-compute layout container (spatial/path-based) offsets
  for (const layer of layers) {
    if (!struct.hasLayoutLayers) break; // no layout/container layers → skip the O(N) pass
    if (layer.type !== 'layoutContainer') continue;
    if (!layer.visible) continue;
    if (frame < layer.inPoint || frame >= layer.outPoint) continue;
    const container = layer as LayoutContainerLayer;
    const computedData = computeContainerLayout(
      container.containerShape,
      container.distributionMode,
      container.children,
      container.spacing,
      container.padding,
      container.rotationOffset,
    );
    _layoutContainerSizes.set(container.id, {
      width: computedData.bounds.width,
      height: computedData.bounds.height,
    });
    const followRotation = container.followPathRotation === true;
    for (const [childId, pos] of Object.entries(computedData.childPositions)) {
      // pos.angle is the path tangent in degrees (0 for non-path distributions);
      // only apply it when the container opts into orienting children to the path.
      _layoutOffsets.set(childId, { x: pos.x, y: pos.y, ...(followRotation ? { rotation: pos.angle } : {}) });
    }
  }

  // B101: shattered layers' draws, recorded in the loop and swapped for piece stamps after the cloner pass.
  const shatterJobs: ShatterRecord[] = [];

  for (let i = 0; i < sortedLayers.length; i++) {
    // B75: a text counter rewrites its span at this frame (same object when there is no counter).
    // B77: hold-keyed faces switch here too (same object when there are no keys).
    const layer = withTextStyleKeys(withTextCounter(sortedLayers[i], frame), frame);
    if (layer.type === 'group') continue;
    if (layer.type === 'audio') continue;
    if (layer.type === 'camera') continue; // 2.5D: cameras resolve to matrices, not a drawn quad
    if (!layer.visible) continue;
    if (layer.trackId && hiddenTrackIds.has(layer.trackId)) continue;
    if (soloing && (!layer.trackId || !soloTrackIds.has(layer.trackId))) continue;
    if (frame < layer.inPoint || frame >= layer.outPoint) continue;
    if (layer.parentId && !isGroupVisible(layer.parentId, layers, frame)) continue;

    // Layout containers: render as outlined rectangles
    if (layer.type === 'hbox' || layer.type === 'vbox' || layer.type === 'grid' || layer.type === 'layoutContainer') {
      const worldTransform = worldTransformAt(layer, layers, motionPaths, frame);
      const rawSize = _layoutContainerSizes.get(layer.id) || { width: 200, height: 200 };
      const containerSize = { width: Math.max(rawSize.width, 60), height: Math.max(rawSize.height, 60) };
      const layoutLayer = layer.type === 'layoutContainer'
        ? null
        : layer as LayoutObjectLayer;
      const borderColor = layoutLayer?.layoutParams.borderColor;
      const borderWidth = layoutLayer?.layoutParams.borderWidth ?? 1;
      const borderRadius = layoutLayer?.layoutParams.borderRadius ?? 0;
      const bgColor = layoutLayer?.layoutParams.background;
      const parsedBg = bgColor ? hexToVec4(bgColor, 0.05) : [0, 0, 0, 0] as Vec4;
      const parsedBorder = borderColor ? hexToVec4(borderColor) : [0.35, 0.55, 0.85, 0.7] as Vec4;

      resolvedLayers.push({
        id: layer.id,
        visible: true,
        blendMode: layer.blendMode,
        transform: worldTransform,
        shape: {
          renderType: 'rectangle',
          width: containerSize.width,
          height: containerSize.height,
          fillColor: parsedBg as Vec4,
          strokeColor: parsedBorder as Vec4,
          strokeWidth: borderWidth || 1.5,
          borderRadius,
          radius: 0,
          points: 0,
          outerRadius: 0,
          innerRadius: 0,
          vertices: [],
          closed: true,
          lineCap: 'butt',
          lineJoin: 'miter',
        },
        layerType: 'shape',
      });
      continue;
    }

    setExpressionContext(
      layer.id,
      frame,
      settings.frameRate,
      i,
      layer.inPoint,
      layer.outPoint,
      settings.durationFrames,
      settings.width,
      settings.height,
    );

    try {
      const worldTransform = worldTransformAt(layer, layers, motionPaths, frame);
      const shatterAt = resolvedLayers.length; // B101: this layer's draws start here
      let shatterText: ResolvedText | undefined; // B101: a text layer's box (glyph stamps carry no layer draw)
      const motionBlur = computeMotionBlur(layer, worldTransform, layers, motionPaths, frame, settings.shutterAngle, settings.shutterPhase);
      const fxAnim = (layer as { animProps?: LayerAnimProps }).animProps;
      const shadow = computeShadow((layer as { shadow?: LayerShadow }).shadow, worldTransform, fxAnim, frame);
      const glow = computeGlow((layer as { glow?: LayerGlow }).glow, fxAnim, frame);
      const blur = computeBlur((layer as { blur?: LayerBlur }).blur, fxAnim, frame);

      if (layer.type === 'text') {
        const resolvedText = resolveTextLayer(layer, frame, getStyle);
        shatterText = resolvedText;
        const common = { visible: true as const, blendMode: layer.blendMode, motionBlur, shadow, glow, blur, layerType: 'text' as const };
        // Text-on-path (B9b): resolve the referenced MotionPath's nodes (layer-local) for placement.
        const tpBind = layer.textPath?.enabled ? layer.textPath : null;
        const tpPath = tpBind ? motionPaths.find((p) => p.id === tpBind.pathId) : undefined;
        const textPathData = tpBind && tpPath && tpPath.nodes.length >= 2
          ? { nodes: tpPath.nodes as TextPathNode[], closed: tpPath.closed, align: tpBind.align, margin: tpBind.margin }
          : null;
        // Per-character animators expand into per-glyph stamps (single-line); plain text is untouched.
        const glyphBlurCtx = glyphMotionBlurContext(layer, layers, motionPaths, frame, settings.shutterAngle, settings.shutterPhase);
        const glyphStamps = expandTextGlyphs(layer, resolvedText, worldTransform, frame, common, textPathData, glyphBlurCtx);
        if (glyphStamps) {
          // Layer masks are composition-space, so every glyph stamp carries the layer's resolved masks
          // unchanged (words rising out of a mask). Without this, adding an animator dropped the masks.
          const stampMasks = resolveMasks(layer.masks, frame);
          if (stampMasks.length > 0) {
            const stampMask = resolveMask(layer.masks, frame);
            resolvedLayers.push(...glyphStamps.map((s) => ({ ...s, mask: stampMask, masks: stampMasks })));
          } else {
            resolvedLayers.push(...glyphStamps);
          }
        } else {
          resolvedLayers.push({
            id: layer.id,
            transform: worldTransform,
            text: resolvedText,
            mask: resolveMask(layer.masks, frame),
            masks: resolveMasks(layer.masks, frame),
            ...common,
          });
        }
        // B35 typing caret: one rectangle stamp after the type-on head (core/textCaret.ts).
        if (layer.caret?.enabled) {
          const caretStamp = resolveTextCaretStamp(layer, resolvedText, worldTransform, textAnimatorsWithTypingAt(layer, (layer.animators ?? []).filter((a) => a.enabled), resolvedText.content, frame), frame, settings.frameRate, common, composeTransforms);
          if (caretStamp) resolvedLayers.push({ ...caretStamp, mask: resolveMask(layer.masks, frame), masks: resolveMasks(layer.masks, frame) });
        }
      } else if (layer.type === 'video') {
        const resolvedVideo = resolveVideoLayer(layer, frame, settings.frameRate);
        if (resolvedVideo) {
          // B91: the footage's own effect stack + basic filters (absent fields = the untouched video path).
          Object.assign(resolvedVideo, videoEffectsField(layer, frame));
          const vMasks = resolveMasks(layer.masks, frame);
          const vRefine = resolveRefineEdge(layer.refineEdge, vMasks.length);
          // B90: under add / screen / multiply both frame-mix frames are blended onto the scene, so the
          // crossfade splits the opacity (1 - mix for frame A, mix for frame B): exact for add (linear),
          // close for screen / multiply. Normal keeps the over-crossfade (frame B over frame A at mix).
          const fbMix = resolvedVideo.sourceFrameB != null && resolvedVideo.blendMix && resolvedVideo.interp !== 'flow' ? resolvedVideo.blendMix : 0;
          const splitMix = fbMix > 0 && layerBlendKey(layer.blendMode) !== null;
          resolvedLayers.push({
            id: layer.id,
            visible: true,
            blendMode: layer.blendMode,
            transform: splitMix ? { ...worldTransform, opacity: worldTransform.opacity * (1 - fbMix) } : worldTransform,
            video: resolvedVideo,
            mask: resolveMask(layer.masks, frame),
            masks: vMasks,
            ...(vRefine ? { refineEdge: vRefine } : {}),
            motionBlur,
            shadow,
            glow,
            blur,
            layerType: 'video',
          });
          // Frame-mix: expand into a second video layer at frameB, drawn on top at opacity = mix, so
          // the two adjacent source frames cross-dissolve through the normal image pipeline (no shader
          // change). Reuses the cloner-stamp pattern; a synthetic id keys its own decoded texture.
          // Skipped for interp:'flow' - there the renderer's optical-flow warp pre-pass already blends
          // both source frames into the single base texture, so a second overlay would double-composite.
          if (resolvedVideo.sourceFrameB != null && resolvedVideo.blendMix && resolvedVideo.interp !== 'flow') {
            resolvedLayers.push({
              id: `${layer.id}:fb`,
              visible: true,
              blendMode: layer.blendMode,
              transform: { ...worldTransform, opacity: worldTransform.opacity * resolvedVideo.blendMix },
              video: { ...resolvedVideo, sourceFrame: resolvedVideo.sourceFrameB, sourceFrameB: undefined, blendMix: undefined },
              mask: resolveMask(layer.masks, frame),
              masks: vMasks,
              ...(vRefine ? { refineEdge: vRefine } : {}),
              layerType: 'video',
            });
          }
        }
      } else if (layer.type === 'image') {
        const resolvedImage = resolveImageLayer(layer, frame);
        const iMasks = resolveMasks(layer.masks, frame);
        const iRefine = resolveRefineEdge(layer.refineEdge, iMasks.length);
        resolvedLayers.push({
          id: layer.id,
          visible: true,
          blendMode: layer.blendMode,
          transform: worldTransform,
          image: resolvedImage,
          mask: resolveMask(layer.masks, frame),
          masks: iMasks,
          ...(iRefine ? { refineEdge: iRefine } : {}),
          motionBlur,
          shadow,
          glow,
          blur,
          layerType: 'image',
        });
      } else if (layer.type === 'shape') {
        const shapeLayer = layer as ShapeLayer;
        if (!shapeLayer.shape) continue;
        const resolvedShape = resolveShapeLayer(shapeLayer, frame, getStyle);
        const rMask = resolveMask(layer.masks, frame);
        const rMasks = resolveMasks(layer.masks, frame);
        // B38: the glass material (absent / disabled = no field, the shape resolves exactly as before).
        const rGlass = resolveShapeGlass(shapeLayer.glass, (p) => evaluateNumber(p, frame));
        // In-shape Repeater (B8d): expand into N copies at accumulated transforms (cloner-stamp
        // pattern - each copy is a resolved shape layer reusing the SAME geometry). Absent/disabled →
        // a single copy with the world transform untouched (byte-identical).
        const rep = shapeLayer.repeater;
        const copies = rep && rep.enabled
          ? repeaterTransforms(
              Math.min(MAX_REPEATER_COPIES, evaluateNumber(rep.copies, frame)),
              evaluateNumber(rep.offsetX, frame),
              evaluateNumber(rep.offsetY, frame),
              evaluateNumber(rep.rotation, frame),
              evaluateNumber(rep.scale, frame),
              evaluateNumber(rep.startOpacity, frame),
              evaluateNumber(rep.endOpacity, frame),
            )
          : SINGLE_COPY;
        for (let ci = 0; ci < copies.length; ci++) {
          const c = copies[ci];
          const t = ci === 0 && copies === SINGLE_COPY
            ? worldTransform
            : {
                ...worldTransform,
                positionX: worldTransform.positionX + c.dx,
                positionY: worldTransform.positionY + c.dy,
                rotation: worldTransform.rotation + c.rotation,
                scaleX: worldTransform.scaleX * c.scale,
                scaleY: worldTransform.scaleY * c.scale,
                opacity: worldTransform.opacity * c.opacity,
              };
          resolvedLayers.push({
            id: ci === 0 ? layer.id : `${layer.id}:rep${ci}`,
            visible: true,
            blendMode: layer.blendMode,
            transform: t,
            shape: resolvedShape,
            mask: rMask,
            masks: rMasks,
            motionBlur,
            shadow,
            glow,
            blur,
            ...(rGlass ? { glass: rGlass } : {}),
            layerType: 'shape',
          });
        }
      } else if (layer.type === 'particle') {
        const localFrame = frame - layer.inPoint;
        resolvedLayers.push({
          id: layer.id,
          visible: true,
          blendMode: layer.blendMode,
          transform: worldTransform,
          particle: {
            emitterConfigJSON: layer.particle.emitterConfig,
            seed: layer.particle.seed,
            localFrame,
          },
          layerType: 'particle',
        });
      } else if (layer.type === 'animationItem') {
        try {
          const itemConfig = JSON.parse(layer.animationItem.configJSON);
          const dataSource = JSON.parse(layer.animationItem.dataSourceJSON);
          const elements = evaluateAnimationItem(itemConfig, dataSource, frame, layer.inPoint, layer.outPoint);
          for (let ei = 0; ei < elements.length; ei++) {
            const el = elements[ei];
            const elTransform: ResolvedTransform = {
              positionX: worldTransform.positionX + el.transform.x,
              positionY: worldTransform.positionY + el.transform.y,
              rotation: worldTransform.rotation + el.transform.rotation,
              scaleX: worldTransform.scaleX * el.transform.scaleX,
              scaleY: worldTransform.scaleY * el.transform.scaleY,
              anchorX: el.transform.anchorX * (el.shape?.width ?? 0),
              anchorY: el.transform.anchorY * (el.shape?.height ?? 0),
              opacity: worldTransform.opacity * el.transform.opacity,
              positionZ: worldTransform.positionZ,
              rotationX: worldTransform.rotationX,
              rotationY: worldTransform.rotationY,
            };
            if (el.kind === 'shape' && el.shape) {
              resolvedLayers.push({
                id: `${layer.id}_el${ei}`,
                visible: true,
                blendMode: layer.blendMode,
                transform: elTransform,
                shape: {
                  renderType: el.shape.type === 'arc' ? 'circle' : el.shape.type === 'circle' ? 'circle' : 'rectangle',
                  width: el.shape.width,
                  height: el.shape.height,
                  fillColor: el.shape.fillColor,
                  strokeColor: el.shape.strokeColor,
                  strokeWidth: el.shape.strokeWidth,
                  borderRadius: el.shape.cornerRadius,
                  radius: el.shape.type === 'circle' || el.shape.type === 'arc' ? el.shape.width / 2 : 0,
                  points: 0, outerRadius: 0, innerRadius: 0,
                  vertices: [], closed: true, lineCap: 'round', lineJoin: 'round',
                },
                layerType: 'shape',
              });
            } else if (el.kind === 'text' && el.text) {
              // Animation-item labels are plain single-run strings (no rich-text
              // spans / bounding box), so they resolve as auto-sized point text.
              const textObj: ResolvedText = {
                content: el.text.content,
                mode: 'point',
                boxWidth: 300,
                boxHeight: 200,
                fontFamily: el.text.fontFamily,
                fontWeight: el.text.fontWeight,
                fontStyle: 'normal',
                fontSize: el.text.fontSize,
                lineHeight: 1.2,
                letterSpacing: 0,
                fillColor: el.text.fillColor,
                strokeColor: [0, 0, 0, 0],
                strokeWidth: 0,
                textAlign: el.text.align,
                underline: false,
                strikethrough: false,
                measuredWidth: 0,
                measuredHeight: 0,
              };
              const measured = measureText(textObj);
              textObj.measuredWidth = measured.width;
              textObj.measuredHeight = measured.height;
              resolvedLayers.push({
                id: `${layer.id}_el${ei}`,
                visible: true,
                blendMode: layer.blendMode,
                // elTransform anchors off el.shape, which text elements lack;
                // scale the element's anchor fraction by the measured text box
                // so a 0.5/0.5 label centres on its transform.
                transform: {
                  ...elTransform,
                  anchorX: el.transform.anchorX * measured.width,
                  anchorY: el.transform.anchorY * measured.height,
                },
                text: textObj,
                layerType: 'text',
              });
            }
          }
        } catch { /* skip on parse error */ }
      } else if (layer.type === 'fieldSampled') {
        const localFrame = frame - layer.inPoint;
        // The field's on-canvas size lives in the serialized config - parse it (with the factory
        // default as fallback) so the renderer sizes the quad to the sample, not the whole comp.
        let canvasWidth = 600, canvasHeight = 800;
        try {
          const cfg = JSON.parse(layer.fieldSampled.configJSON) as { canvasWidth?: number; canvasHeight?: number };
          if (Number.isFinite(cfg?.canvasWidth) && (cfg.canvasWidth as number) > 0) canvasWidth = cfg.canvasWidth as number;
          if (Number.isFinite(cfg?.canvasHeight) && (cfg.canvasHeight as number) > 0) canvasHeight = cfg.canvasHeight as number;
        } catch { /* keep defaults */ }
        resolvedLayers.push({
          id: layer.id,
          visible: true,
          blendMode: layer.blendMode,
          transform: worldTransform,
          fieldSampled: {
            configJSON: layer.fieldSampled.configJSON,
            localFrame,
            canvasWidth,
            canvasHeight,
          },
          layerType: 'fieldSampled',
        });
      } else if (layer.type === 'generativePattern') {
        const localFrame = frame - layer.inPoint;
        resolvedLayers.push({
          id: layer.id,
          visible: true,
          blendMode: layer.blendMode,
          transform: worldTransform,
          generativePattern: {
            configJSON: layer.generativePattern.configJSON,
            localFrame,
            width: evaluateNumber(layer.width, frame),
            height: evaluateNumber(layer.height, frame),
            scale: evaluateNumber(layer.patternAnim.scale, frame),
            rotation: evaluateNumber(layer.patternAnim.rotation, frame),
            warp: evaluateNumber(layer.patternAnim.warp, frame),
            contrast: evaluateNumber(layer.patternAnim.contrast, frame),
          },
          masks: resolveMasks(layer.masks, frame),
          layerType: 'generativePattern',
        });
      } else if (layer.type === 'lottieIcon') {
        const lottieLayer = layer as LottieIconLayer;
        const localFrame = frame - layer.inPoint + lottieLayer.lottieIcon.startFrame;
        const lottieFrameRate = lottieLayer.lottieIcon.frameRate || 30;
        const compositionFps = settings.frameRate || 30;
        const scaledFrame = Math.floor(localFrame * (lottieFrameRate / compositionFps));
        resolvedLayers.push({
          id: layer.id,
          visible: true,
          blendMode: layer.blendMode,
          transform: worldTransform,
          lottieIcon: {
            jsonPath: lottieLayer.lottieIcon.jsonPath,
            jsonData: lottieLayer.lottieIcon.jsonData,
            totalFrames: lottieLayer.lottieIcon.totalFrames,
            frameRate: lottieFrameRate,
            sourceWidth: lottieLayer.lottieIcon.sourceWidth,
            sourceHeight: lottieLayer.lottieIcon.sourceHeight,
            localFrame: scaledFrame,
            color: lottieLayer.lottieIcon.color,
          },
          mask: resolveMask(layer.masks, frame),
          masks: resolveMasks(layer.masks, frame),
          motionBlur,
          shadow,
          glow,
          blur,
          layerType: 'lottieIcon',
        });
      } else if (layer.type === 'cloner') {
        // Resolve the cloner to per-instance transforms. The renderer (later)
        // consumes `cloner.instances` via the instanced-shape or texture-stamp path.
        const cloner = layer as ClonerLayer;
        const sourceLayerId = cloner.sourceRef.type === 'layer' ? cloner.sourceRef.layerId : null;
        const source = sourceLayerId ? _layerById.get(sourceLayerId) : undefined;
        const sdfTypes = ['rectangle', 'circle', 'star'];
        const isSdf = source?.type === 'shape' && sdfTypes.includes((source as ShapeLayer).shape?.type ?? '');
        // Data-bound sources force the full per-instance render path regardless of type.
        const isDataBound = !!(cloner.dataBinding && cloner.dataBinding.data.length > 0);
        const renderPath = selectClonerRenderPath({ layerType: source?.type ?? 'image', isSdfShape: isSdf, isDataBound });
        // Per-instance source animation reuses the EXISTING transform evaluator at
        // each instance's staggered local frame - no keyframe re-implementation.
        const instanceOpts: Parameters<typeof computeInstanceTransforms>[2] = {
          fps: settings.frameRate,
          getMotionPath: (id) => motionPaths.find((p) => p.id === id),
          getField: (ref) => resolveClonerField(ref, layers),
          evaluateSourceTransform: source
            ? (localFrame) => {
                const st = resolveTransform(source.transform, localFrame);
                return {
                  position: { x: st.positionX, y: st.positionY, z: 0 },
                  rotationDegrees: { x: 0, y: 0, z: st.rotation },
                  scale: { x: st.scaleX, y: st.scaleY, z: 1 },
                  opacity: st.opacity,
                };
              }
            : undefined,
        };
        const instances = computeInstanceTransforms(cloner, frame, instanceOpts);
        const instanceBlur = clonerInstanceBlur(cloner, source, instanceOpts, layers, motionPaths, frame, settings.shutterAngle, settings.shutterPhase);
        // Data-bound source: apply the instance-override mechanism (core/overrides,
        // via buildDataBoundSources) to produce one content-overridden source per
        // instance - the inputs the full per-instance render path renders.
        const instanceSources = isDataBound && source
          ? buildDataBoundSources(source, cloner.dataBinding!, instances.length)
          : undefined;
        const sourcesField = clonerSourcesField(cloner, frame, source);
        // B60 follow-up: data-bound copies draw their own content (explicit `sources` win when both are set).
        const instanceContent = instanceSources && !sourcesField.sourceLayerIds && frame >= (source?.inPoint ?? 0) && frame < (source?.outPoint ?? Infinity)
          ? resolveDataBoundContent(composition, frame, instanceSources, ctx)
          : undefined;
        resolvedLayers.push({
          id: layer.id,
          visible: true,
          blendMode: layer.blendMode,
          transform: worldTransform,
          cloner: { renderPath, sourceLayerId, instances, instanceSources, ...sourcesField, ...(instanceContent ? { instanceContent } : {}), ...(instanceBlur ? { instanceBlur } : {}) },
          layerType: 'cloner',
        });
      } else if (layer.type === 'precomp') {
        // Precomp: recursively resolve the referenced sub-composition at a time-
        // remapped local frame into its own nested RenderFrame, for the renderer to
        // render offscreen and composite. Guards: registry present, no reference
        // cycle (visited set), and a hard depth cap.
        const precomp = layer as PrecompLayer;
        const getComposition = ctx?.getComposition;
        const depth = ctx?.depth ?? 0;
        const visited = ctx?.visited ?? EMPTY_VISITED;
        const sub = getComposition?.(precomp.compositionId);
        let nested: RenderFrame | null = null;
        // This composition + its ancestors are "in progress"; if the referenced
        // sub-composition is among them, it's a cycle (incl. self-reference) → stop.
        const inProgress = visited.has(composition.id) ? visited : new Set(visited).add(composition.id);
        if (sub && depth < MAX_PRECOMP_DEPTH && !inProgress.has(precomp.compositionId)) {
          const subLocalFrame = precompLocalFrame(precomp, frame, settings.frameRate, sub);
          // RE-ENTRANCY FIX: the recursive resolveFrame reassigns the module-level
          // layout maps + the layer-by-id map; save and restore them so the outer
          // comp's still-running loop keeps reading its own offsets/sizes/layers.
          const savedOffsets = _layoutOffsets;
          const savedSizes = _layoutContainerSizes;
          const savedById = _layerById;
          const savedIndexById = _sortedIndexById;
          nested = resolveFrame(sub, subLocalFrame, { getComposition, depth: depth + 1, visited: inProgress });
          _layoutOffsets = savedOffsets;
          _layoutContainerSizes = savedSizes;
          _layerById = savedById;
          _sortedIndexById = savedIndexById;
        }
        resolvedLayers.push({
          id: layer.id,
          visible: true,
          blendMode: layer.blendMode,
          transform: worldTransform,
          mask: resolveMask(precomp.masks, frame),
          masks: resolveMasks(precomp.masks, frame),
          motionBlur,
          shadow,
          glow,
          blur,
          precomp: {
            compositionId: precomp.compositionId,
            renderFrame: nested,
            width: sub?.settings.width ?? settings.width,
            height: sub?.settings.height ?? settings.height,
            ...precompEffectsField(precomp, frame),
          },
          layerType: 'precomp',
        });
      } else if (layer.type === 'beam') {
        // Beam / lightning (B16): resolve the endpoints + params and regenerate the centreline polyline
        // this frame via the pure beamGeometry. FRAME-PURE: the lightning seed mixes in the frame number,
        // so a scrub is byte-identical. The renderer draws it through the isolated beam SDF pipeline
        // (B16-gpu-render, browser-gated); until that lands the renderer skips beam layers (byte-identical).
        const beam = layer as BeamLayer;
        const p1 = evaluateVec2(beam.p1, frame);
        const p2 = evaluateVec2(beam.p2, frame);
        const points = beam.style === 'lightning'
          ? lightningPath(p1, p2, { iterations: beam.iterations, amplitude: beam.amplitude, seed: (beam.seed ^ frame) >>> 0 })
          : straightBeam(p1, p2);
        resolvedLayers.push({
          id: layer.id,
          visible: true,
          blendMode: layer.blendMode,
          transform: worldTransform,
          motionBlur,
          shadow,
          glow,
          blur,
          beam: {
            points,
            style: beam.style,
            width: evaluateNumber(beam.width, frame),
            intensity: evaluateNumber(beam.intensity, frame),
            taper: beam.taper,
            coreColor: beam.coreColor,
            glowColor: beam.glowColor,
            glowFalloff: beam.glowFalloff,
          },
          layerType: 'beam',
        });
      } else if (layer.type === 'scene3d') {
        // Scene3D (B94): evaluate the scene for this frame (scene clock from the layer's in-point or its time
        // curve, node world matrices, lights, the orbit camera with a tight near / far, the draw list over
        // cached meshes). Node / light keys read through evaluateNumber at the SCENE frame, the camera at the
        // comp frame. B95's mesh pass renders it into a comp-sized texture composited like an image, with the
        // layer's own effect stack + basic filters (resolved here like a video's).
        const scene3dEval = evaluateScene3D({
          scene: layer.scene3d,
          frame,
          inPoint: layer.inPoint,
          fps: settings.frameRate,
          width: settings.width,
          height: settings.height,
          evalNumber: (p, f) => evaluateNumber(p, f),
          resolveTexture: (tex, f) => resolveScene3DTexture(tex, f, settings.frameRate),
        });
        const scene3d = { ...scene3dEval, ...videoEffectsField(layer, frame) };
        resolvedLayers.push({
          id: layer.id,
          visible: true,
          blendMode: layer.blendMode,
          transform: worldTransform,
          mask: resolveMask(layer.masks, frame),
          masks: resolveMasks(layer.masks, frame),
          motionBlur,
          shadow,
          glow,
          blur,
          scene3d,
          layerType: 'scene3d',
        });
      } else if (layer.type === 'adjustment') {
        // Adjustment layer (B11b): draws nothing itself - it carries its resolved effect stack + basic
        // filters so the renderer's apply-below composite (B11b-gpu) can run them over the layers
        // beneath. The coverage (which content layers below it affects, and whether it's a no-op) is
        // filled in by the post-pass below, once the final render order (incl. cloner expansion) is known.
        const adjEffects = resolveEffectStack(layer.effects, layer.effectsEnabled !== false, effectParamEvaluator(layer.animProps, frame));
        const adjFilters = resolveAnimFilters(resolveAdjustmentFilters(layer.filters), layer.animProps, frame);
        resolvedLayers.push({
          id: layer.id,
          visible: true,
          blendMode: layer.blendMode,
          transform: worldTransform,
          masks: resolveMasks(layer.masks, frame),
          motionBlur,
          shadow,
          glow,
          blur,
          adjustment: { effects: adjEffects, filters: adjFilters, coveredLayerIds: [], noOp: true },
          layerType: 'adjustment',
        });
      }
      // B101: a shattered image / video / precomp / text layer (2D, not corner-pinned): remember its draws.
      const shatter = (layer as { shatter?: LayerShatter }).shatter;
      if (shatter?.enabled && resolvedLayers.length > shatterAt && SHATTER_TYPES.has(layer.type) && !layer.is3D && !(layer as { cornerPin?: unknown }).cornerPin) {
        const entries = resolvedLayers.slice(shatterAt);
        const box = shatterBox(entries.find((e) => e.id === layer.id), shatterText);
        if (box) {
          shatterJobs.push({
            layerId: layer.id,
            shatter,
            world: worldTransform,
            entries,
            box,
            blur: glyphMotionBlurContext(layer, layers, motionPaths, frame, settings.shutterAngle, settings.shutterPhase),
          });
        }
      }
    } catch (e) {
      console.warn(`[FlashFX] Layer evaluation failed for "${layer.id}" (${layer.type}):`, e);
    }

    clearExpressionContext();
  }

  const bindings = composition.proceduralBindings || [];
  if (bindings.length > 0) {
    const bindingsByLayer = new Map<string, typeof bindings[0]>();
    for (const b of bindings) {
      if (b.enabled) bindingsByLayer.set(b.layerId, b);
    }
    for (const resolved of resolvedLayers) {
      const binding = bindingsByLayer.get(resolved.id);
      if (!binding) continue;
      const output = evaluateProceduralBinding(binding, frame);
      if (!output) continue;
      if (output.kind === 'transform') {
        const r = output.result;
        resolved.proceduralLoop = { kind: 'transform', transform: r };
        resolved.transform = {
          ...resolved.transform,
          positionX: resolved.transform.positionX + r.x,
          positionY: resolved.transform.positionY + r.y,
          rotation: resolved.transform.rotation + r.rotation,
          scaleX: resolved.transform.scaleX * r.scaleX,
          scaleY: resolved.transform.scaleY * r.scaleY,
          opacity: resolved.transform.opacity * r.opacity,
        };
      } else if (output.kind === 'gridArray') {
        resolved.proceduralLoop = { kind: 'gridArray', grid: output.result };
      } else if (output.kind === 'tileScroll') {
        resolved.proceduralLoop = { kind: 'tileScroll', tile: output.result };
      }
    }
  }

  const anchorEdges = composition.anchorEdges || [];
  if (anchorEdges.length > 0) {
    const transformMap = new Map<string, ResolvedTransform>();
    for (const resolved of resolvedLayers) {
      transformMap.set(resolved.id, resolved.transform);
    }
    const updatedTransforms = evaluateAnchoring(
      anchorEdges,
      transformMap,
      frame,
      settings.frameRate,
      settings.durationFrames,
    );
    for (const resolved of resolvedLayers) {
      const updated = updatedTransforms.get(resolved.id);
      if (updated) resolved.transform = updated;
    }
  }

  const physicsBindings = composition.physicsBindings || [];
  if (physicsBindings.length > 0) {
    for (const binding of physicsBindings) {
      if (!binding.enabled || binding.role !== 'dynamic') continue;
      if (frame < binding.birthFrame) continue;
      const baked = sampleBakedFrame(binding.layerId, frame);
      if (!baked) continue;
      const resolved = resolvedLayers.find((l) => l.id === binding.layerId);
      if (resolved) {
        resolved.transform = {
          ...resolved.transform,
          positionX: baked.x,
          positionY: baked.y,
          rotation: baked.rotation * (180 / Math.PI),
        };
      }
    }
  }

  // ── Cloner expansion ──────────────────────────────────────────────────────────────────────
  // Turn each resolved cloner into per-instance STAMPS of its (already-resolved) source layer,
  // in the cloner's z-position, and hide the source (it lives inside the cloner, C4D-style). The
  // pure engine already produced `cloner.instances` (final per-instance position/rotation/scale/
  // opacity/tint, incl. the source's own animation + effectors); here we just clone the source's
  // resolved content payload at each instance transform. Reusing the resolved source means no
  // re-resolution and no cloner-specific code in the renderer (which previously mis-bucketed the
  // undrawable cloner layer as a shape and crashed).
  if (resolvedLayers.some((l) => l.layerType === 'cloner')) {
    const stampsByCloner = new Map<string, ResolvedLayer[]>();
    const hiddenSourceIds = new Set<string>();
    for (const cl of resolvedLayers) {
      if (cl.layerType !== 'cloner' || !cl.cloner) continue;
      const srcId = cl.cloner.sourceLayerId;
      const src = srcId ? resolvedLayers.find((l) => l.id === srcId && l.layerType !== 'cloner') : undefined;
      // B60: per-instance sources (stamp i draws pick[i mod n]); each listed layer is hidden like the source.
      const pick = (cl.cloner.sourceLayerIds ?? [])
        .map((id) => resolvedLayers.find((l) => l.id === id && l.layerType !== 'cloner'))
        .filter((l): l is ResolvedLayer => !!l);
      for (const p of pick) hiddenSourceIds.add(p.id);
      const stamps: ResolvedLayer[] = [];
      const { sourceOrder, sourceSeed, sourceRelative, instanceContent } = cl.cloner;
      if (src && srcId) {
        hiddenSourceIds.add(srcId);
        for (let j = 0; j < cl.cloner.instances.length; j++) {
          const inst = cl.cloner.instances[j];
          const instSrc = pick.length
            ? pick[pickSourceSlot(inst.index, pick.length, sourceOrder, sourceSeed)]
            : (instanceContent?.[j] ?? src);
          // An extra source's own scale / rotation / opacity, relative to the main source (identity when absent).
          const rel = pick.length && instSrc.id !== srcId ? sourceRelative?.[instSrc.id] : undefined;
          // Instance transform (relative to the cloner), composed under the cloner's world
          // transform. anchor 0 → the instance position IS the stamp centre.
          const child: ResolvedTransform = {
            positionX: inst.position.x, positionY: inst.position.y,
            rotation: inst.rotationDegrees.z + (rel ? rel.rotation : 0),
            scaleX: inst.scale.x * (rel ? rel.scaleX : 1), scaleY: inst.scale.y * (rel ? rel.scaleY : 1),
            anchorX: 0, anchorY: 0,
            opacity: inst.opacity * (rel ? rel.opacity : 1),
            positionZ: 0, rotationX: 0, rotationY: 0,
          };
          const stampTransform = composeTransforms(cl.transform, child);
          const stamp: ResolvedLayer = {
            ...instSrc,
            id: `${cl.id}#${inst.index}`,
            transform: stampTransform,
            // instances don't inherit the source's masks (mask coords are absolute - they'd
            // pin every clone to the source's spot). Default sources have none anyway.
            mask: undefined,
            masks: undefined,
          };
          // B89: each copy streaks along its own path (the cloner's motion + its instance motion). Without
          // this a copy carried the SOURCE's blur, measured at the source's own (usually static) spot.
          const ib = cl.cloner.instanceBlur;
          if (ib) {
            const pi = ib.prevInstances[inst.index];
            const prevChild: ResolvedTransform | undefined = pi && {
              positionX: pi.position.x, positionY: pi.position.y,
              rotation: pi.rotationDegrees.z + (rel ? rel.rotation : 0),
              scaleX: pi.scale.x * (rel ? rel.scaleX : 1), scaleY: pi.scale.y * (rel ? rel.scaleY : 1),
              anchorX: 0, anchorY: 0, opacity: pi.opacity, positionZ: 0, rotationX: 0, rotationY: 0,
            };
            stamp.motionBlur = prevChild
              ? motionBlurBetween(stampTransform, composeTransforms(ib.prevTransform, prevChild), ib.shutter, ib.phase)
              : undefined;
          }
          // Multiplicative colour tint on shape fills (effectors can drive it; identity = no-op).
          const t = inst.colorTint;
          if (instSrc.shape && (t.r !== 1 || t.g !== 1 || t.b !== 1)) {
            const f = instSrc.shape.fillColor;
            stamp.shape = { ...instSrc.shape, fillColor: [f[0] * t.r, f[1] * t.g, f[2] * t.b, f[3]] as Vec4 };
          }
          stamps.push(stamp);
        }
      }
      stampsByCloner.set(cl.id, stamps);
    }
    // Rebuild in place, preserving z-order: each cloner → its stamps; sources removed.
    const rebuilt: ResolvedLayer[] = [];
    for (const rl of resolvedLayers) {
      if (hiddenSourceIds.has(rl.id) && rl.layerType !== 'cloner') continue;
      if (rl.layerType === 'cloner') { rebuilt.push(...(stampsByCloner.get(rl.id) ?? [])); continue; }
      rebuilt.push(rl);
    }
    resolvedLayers.length = 0;
    resolvedLayers.push(...rebuilt);
  }

  // Track mattes (B10b): pair each matted source layer with the layer directly above (pure, from the layer
  // list only). Applied to the resolved draws at the end; a layer consumed as a matte is never shattered.
  const mattePairing = pairTrackMattes(sortedLayers.map((l) => ({ id: l.id, trackMatte: (l as { trackMatte?: TrackMatteMode }).trackMatte })));

  // ── Shatter (B101) ──────────────────────────────────────────────────────────────────────────────────
  // Replace each shattered layer's draws (the layer, its glyph stamps, a frame-mix overlay) with one stamp per
  // piece, in place (core/destruction/shatter.ts): a copy of the draw moved rigidly and clipped by the piece's
  // outline moved the same way. At rest (before the impact, tiles settled) the draws stay untouched. Runs
  // after the cloner pass, so a layer a cloner hid stays hidden, and before adjustment coverage / mattes.
  if (shatterJobs.length > 0) {
    const owner = new Map<ResolvedLayer, ShatterRecord>();
    for (const job of shatterJobs) for (const e of job.entries) owner.set(e, job);
    const present = new Set(resolvedLayers);
    const done = new Set<ShatterRecord>();
    const rebuilt: ResolvedLayer[] = [];
    for (const rl of resolvedLayers) {
      const job = owner.get(rl);
      if (!job) { rebuilt.push(rl); continue; }
      if (done.has(job)) continue;
      done.add(job);
      const entries = job.entries.filter((e) => present.has(e));
      // Physics / procedural bindings / anchoring update the layer's own draw: place the pieces by it.
      const main = entries.find((e) => e.id === job.layerId);
      const pieces = mattePairing.consumed.has(job.layerId) ? null : expandShatter({
        shatter: job.shatter,
        frame,
        fps: settings.frameRate,
        world: main ? main.transform : job.world,
        boxW: job.box.w,
        boxH: job.box.h,
        margin: job.box.margin,
        entries,
        mainIds: new Set([job.layerId, `${job.layerId}:fb`]),
        blur: job.blur,
      });
      rebuilt.push(...(pieces ?? entries));
    }
    resolvedLayers.length = 0;
    resolvedLayers.push(...rebuilt);
  }

  // Adjustment layers (B11b): compute per-adjustment coverage from the final render order (pure
  // resolver) so the renderer's apply-below composite can skip no-ops and the UI can show coverage.
  // resolvedLayers are already visible + in-range, so every entry is `active`.
  if (resolvedLayers.some((l) => l.layerType === 'adjustment')) {
    const coverage = resolveAdjustmentCoverage(
      resolvedLayers.map((l) => ({
        id: l.id,
        isAdjustment: l.layerType === 'adjustment',
        active: true,
        // Any stack effect, a non-identity basic filter, or the layer's own Blur / Glow (B11b-gpu).
        hasEffects: !!l.adjustment && adjustmentHasWork({
          effectCount: l.adjustment.effects.length, filters: l.adjustment.filters, blur: !!l.blur, glow: !!l.glow,
        }),
      })),
    );
    for (const c of coverage) {
      const rl = resolvedLayers.find((l) => l.id === c.adjustmentId);
      if (rl?.adjustment) { rl.adjustment.coveredLayerIds = c.coveredLayerIds; rl.adjustment.noOp = c.noOp; }
    }
  }

  // 2.5D (M1): attach world matrices to any 3D layers (renderer consumes them in M2). Dormant
  // until the M3 is3D toggle exists; safe no-op for all-2D comps (the common case).
  if (struct.hasThreeDLayers) {
    for (const rl of resolvedLayers) {
      const src = _layerById.get(rl.id);
      if (src?.is3D) { rl.worldMatrix = worldMatrixFor(rl.id, frame); rl.is3D = true; }
    }
    // B81 true 3D parenting + card decals. Only layers under an `orbitChildren` ancestor / flagged
    // `sortWithParent` get the extra matrices, so every other 3D layer resolves exactly as before.
    for (const rl of resolvedLayers) {
      const src = _layerById.get(rl.id);
      if (!src?.is3D || !rl.worldMatrix) continue;
      if (hasOrbitAncestor(src)) {
        const sx = rl.transform.scaleX, sy = rl.transform.scaleY;
        // The pipelines feed `local` = the quad corner already scaled by the resolved scale, so undo it here
        // and let the RAW world chain (composeModel: anchor pivot, then scale) place the corner. A zero scale
        // draws nothing either way: leave the cardMVP path in charge.
        if (sx !== 0 && sy !== 0) rl.cardMatrix = multiplyMat4(rl.worldMatrix, scaleMat4(1 / sx, 1 / sy, 1));
      }
      if (src.sortWithParent && src.parentId) {
        const parent = _layerById.get(src.parentId);
        if (parent?.is3D) rl.sortMatrix = worldMatrixFor(parent.id, frame);
      }
    }
  }

  // Corner pin (B53): resolve the four pins (comp px) on layers that carry one. Keyed by source id, so
  // per-glyph text stamps (`<id>#g<i>`) are not pinned (a pin warps the layer's single quad). No-op
  // when no layer has a pin.
  if (struct.hasCornerPins) {
    for (const rl of resolvedLayers) {
      const pin = _layerById.get(rl.id)?.cornerPin;
      if (pin) rl.cornerPin = [evaluateVec2(pin.topLeft, frame), evaluateVec2(pin.topRight, frame), evaluateVec2(pin.bottomRight, frame), evaluateVec2(pin.bottomLeft, frame)];
    }
  }

  // Track mattes (B10b): pair each matted source layer with the layer directly above (pure), then
  // record `matte` / `consumedAsMatte` on the resolved layers by source id. This is metadata ONLY -
  // rendering stays byte-identical until the renderer's matte composite pass (browser-gated) consumes
  // it; a no-op when no layer has a trackMatte, so all existing comps are unaffected.
  if (Object.keys(mattePairing.matted).length > 0) {
    for (const rl of resolvedLayers) {
      // B101: a shatter piece of a matted layer keeps its layer's matte.
      const ref = mattePairing.matted[rl.id] ?? (rl.pieceOf ? mattePairing.matted[rl.pieceOf] : undefined);
      if (ref) rl.matte = ref;
      if (mattePairing.consumed.has(rl.id)) rl.consumedAsMatte = true;
    }
  }

  return {
    frameNumber: frame,
    totalFrames: settings.durationFrames,
    frameRate: settings.frameRate,
    width: settings.width,
    height: settings.height,
    backgroundColor: settings.backgroundColor,
    background: composition.background,
    layers: resolvedLayers,
    // The active camera (topmost enabled camera layer, else a comp-framing default).
    camera: resolveActiveCamera(composition, sortedLayers, frame),
  };
}

export function buildPhysicsEvaluator(composition: Composition): (layerId: string, frame: number) => { x: number; y: number; rotation: number; width: number; height: number } {
  const { layers } = composition;
  const motionPaths = composition.motionPaths || [];
  const layerMap = new Map(layers.map((l) => [l.id, l]));

  return (layerId: string, frame: number) => {
    const layer = layerMap.get(layerId);
    if (!layer) return { x: 0, y: 0, rotation: 0, width: 100, height: 100 };

    // worldTransformAt → getParentTransform reads the module-level _layerById; set
    // it to THIS composition's map so parenting resolves correctly when the physics
    // bake runs outside a resolveFrame call (worldTransformAt is synchronous, so this
    // set-then-use is atomic and can't be clobbered by an interleaving resolve).
    _layerById = layerMap;
    const transform = worldTransformAt(layer, layers, motionPaths, frame);
    let width = 100;
    let height = 100;

    if (layer.type === 'shape') {
      const shape = (layer as ShapeLayer).shape;
      switch (shape.type) {
        case 'rectangle':
          width = evaluateNumber(shape.width, frame);
          height = evaluateNumber(shape.height, frame);
          break;
        case 'circle': {
          const r = evaluateNumber(shape.radius, frame);
          width = r * 2;
          height = (shape.radiusY ? evaluateNumber(shape.radiusY, frame) : r) * 2;
          break;
        }
        case 'star': {
          const outer = evaluateNumber(shape.outerRadius, frame);
          width = outer * 2;
          height = outer * 2;
          break;
        }
        case 'polygon': {
          const verts = shape.vertices;
          if (verts.length > 0) {
            let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
            for (const v of verts) {
              const [x, y] = v.position;
              if (x < minX) minX = x;
              if (x > maxX) maxX = x;
              if (y < minY) minY = y;
              if (y > maxY) maxY = y;
            }
            width = maxX - minX;
            height = maxY - minY;
          }
          break;
        }
      }
    } else if (layer.type === 'text') {
      width = 200;
      height = 40;
    } else if (layer.type === 'image') {
      const img = (layer as ImageLayer).image;
      width = img.sourceWidth ?? 200;
      height = img.sourceHeight ?? 200;
    } else if (layer.type === 'video') {
      width = 200;
      height = 200;
    }

    return {
      x: transform.positionX,
      y: transform.positionY,
      rotation: transform.rotation * (Math.PI / 180),
      width,
      height,
    };
  };
}
