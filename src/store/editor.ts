import { create } from 'zustand';
import type { Composition, SceneDocument, Layer, AnimatableProperty, Keyframe, Vec2, Vec4, InterpolationType, BackgroundLayer, Track, TrackType, VideoPlaybackMode, PathVertex, VertexType, Mask, MaskType, AnchorEdge, PhysicsBindingDef, PhysicsWorldDef, StaggerBindingDef, LayoutObjectLayer, LayoutContainerLayer, ContainerShapeType, Marker, ShapeLayer, PolygonShape, PathKeyframe, TextLayer, ShapeModifierType, MasterLimiterSettings } from '../core/types';
import type { EasingName } from '../core/easings';
import { buildMaskReveal, type MaskRevealKind } from '../core/maskReveal';
import { insertPointOnSegment, applyVertexType } from '../core/pathVertexOps';
import { pathMaskFromComp } from '../core/maskPath';
import type { TrackMatteMode } from '../core/trackMatte';
import type { LayerEffect, RefineEdge, ImageLayer, AdjustmentLayer, PrecompLayer, VideoLayer, TextSpanStyle, BlendMode, Scene3DLayer, VideoFlowBake, LayerShatter } from '../core/types';
import { toMatteLayer } from '../core/matte/silhouetteMatte';
import { getEffectDefByType } from '../core/effects/effectRegistry';
import { BLEND_MODES, BLENDABLE_LAYER_TYPES } from '../core/effects/blendModes';
import { setBaseSpanStyle, styleTextRange as styleSpansRange, clearTextStyles as clearSpanStyles, wordRanges, type RunStylePatch } from '../core/textRuns';
import { clampRefineEdge } from '../core/refineEdge';
import { sanitizeShatter } from '../core/destruction/shatter';
import { cloneEffectStack } from '../core/effects/effectStack';
import { autoSpatialTangents, segmentArcLength, framesFromCumLengths } from '../core/positionPath';
import { splitDimensions, mergeDimensions } from '../core/separateDimensions';
import { createComposition, createRectangleLayer, createCircleLayer, createStarLayer, createPolygonLayer, createDefaultPolygonVertices, createTextLayer, createDefaultTextContent, createVideoLayer, createImageLayer, createAudioLayer, createGroupLayer, createKeyframe, createBackgroundLayer, createMask, createParticleLayer, createAnimationItemLayer, createFieldSampledLayer, createGenerativePatternLayer, createCameraLayer, createAdjustmentLayer, createBeamLayer, createScene3DLayer, createLottieIconLayer, createLayoutObjectLayer, createLayoutContainerLayer, createDefaultChildOverride, createProperty, createShapeModifier, createShapeRepeater, uid } from '../core/factory';
import { outlineText, canOutlineFont } from '../text/outlineText';
import { computeBatchNames, type RenamePattern } from '../core/batchRename';
import { detachStyleValue, type SharedStyle } from '../core/styles';
import { DEFAULT_SHADOW, DEFAULT_BLUR, defaultGlowFor } from '../core/effectDefaults';
import type { AlignResult, LayerBounds } from '../core/align';
import { getLayerBounds, computeTidyUp } from '../core/align';
import { shapeToPathVertices, reversePathVertices, simplifyPathVertices, booleanLayers, booleanLayersWithHoles, type BooleanOp } from '../core/pathOps';
import { outlineStroke as computeStrokeOutline } from '../core/strokeOutline';
import { healDeleteVertex, concatPaths } from '../core/pathCleanup';
import { extractLayerProperties, applyLayerProperties, type LayerPropertyBundle } from '../core/layerProperties';
import { selectSameLayers, type SameAttr } from '../core/selection';
import { applyReplaceSource, sourceFromLayer, sourceKindForLayer, type ReplaceSource } from '../core/replaceSource';
import { computeReframe, applyAxisPosition, applyAxisScale, DEFAULT_CONSTRAINTS, type LayerConstraints, type ReframeInput } from '../core/reframe';
import { serializePatternConfig, parsePatternConfig } from '../patterns/config';
import { applyBlobFieldOptions, resolveBlobParams, type BlobFieldOptions } from '../patterns/blobField';
import { DEFAULT_PATTERN } from '../patterns/presets';
import { getVfxElement, buildVfxSweep } from '../core/vfx/vfxElements';
import type { GenerativePatternLayer } from '../core/types';
import { addAnticipation, addFollowThrough, buildSquashStretch, shiftKeyframes, buildSecondaryTracks, springParamsFromControls, type OvershootEase } from '../core/motionRigs/motionRigs';
import { computeStaggerOffsets } from '../stagger/timing';
import { DEFAULT_STAGGER_CONFIG } from '../stagger/types';
import { getTemplate as getAnimationTemplate, ANIMATION_TEMPLATES } from '../animation-templates/catalog';
import { instantiateTemplate as instantiateAnimationTemplate } from '../animation-templates/instantiate';
import { getLayerRect } from '../core/snap/bbox';
import { createDefaultCloner, createEffector } from '../cloner/factory';
import {
  addScene3DNode as addSceneNodeOp, updateScene3DNode as updateSceneNodeOp, removeScene3DNode as removeSceneNodeOp,
  addScene3DLight as addSceneLightOp, updateScene3DLight as updateSceneLightOp, removeScene3DLight as removeSceneLightOp,
  setScene3DCamera as setSceneCameraOp, sceneTimeFromSpeed, canonicalScene3DPath, prepareScene3DKeyPath,
  type Scene3DNodeSpec, type Scene3DLightSpec, type Scene3DCameraSpec, type Scene3DSpeedSegment,
} from '../core/scene3d/edit';
import type { Scene3D, Scene3DDepthEdge, Scene3DDepthGrid, Scene3DTexture } from '../core/scene3d/types';
import { SCENE3D_DEPTH_EDGES } from '../core/scene3d/types';
import { cameraParamsAt } from '../core/scene3d/evaluate';
import { fitDepthPlaneToCamera } from '../core/scene3d/depthPlane';
import {
  addScene3DHumanoid as addSceneHumanoidOp, addScene3DRifle as addSceneRifleOp, setScene3DPose as setScenePoseOp,
  addScene3DEmitter as addSceneEmitterOp, updateScene3DEmitter as updateSceneEmitterOp, removeScene3DEmitter as removeSceneEmitterOp,
  addScene3DTriggers as addSceneTriggersOp,
  type Scene3DHumanoidSpec, type Scene3DRifleSpec, type Scene3DPoseInput, type Scene3DPoseOptions, type Scene3DEmitterSpec,
} from '../core/scene3d/kit/ops';
import { isScene3DPreset, type Scene3DPreset } from '../core/scene3d/kit/templates';
import { text3dShapesFromGlyphs, TEXT3D_FONT_PX } from '../core/scene3d/kit/text3d';
import { SCENE3D_TEXT_MAX_CHARS } from '../core/scene3d/meshes';
import { selectorKeyPath, withSelectorProperty } from '../core/textAnimatorPresets';
import type { ClonerEffector } from '../cloner/types';
import { evaluateVec2, evaluateNumber, buildPhysicsEvaluator, resolveFrame } from '../core/interpolation';
import { compensatePosition } from '../core/anchor';
import {
  remapSelectedFrames, reverseSelectedValues, distributeSelectedEven, alignSelected,
  bakeSelected, setSelectedTangentMode, duplicateSelected, extractForClipboard, insertClipboard,
  type TangentMode,
} from '../core/keyframeOps';
import { smoothSelected, wiggleSelected, exponentialScaleSelected } from '../core/keyframeAssistants';
import { resolveImpactShake, applyImpactShakeToLayer, type ImpactShakeOptions, type ResolvedImpactShake } from '../core/impactShake';
import { cloneValue } from '../core/keyframeValue';
import { buildKeyframesFromSpecs, canonicalEase, easeSpecError, CSS_EASES, type KeyframeSpec, type KeyframeEaseSpec, type ValueShape } from '../core/keyframeSpecs';
import { mergeKeysInRange } from '../core/tracking/trackBake';
import { planCameraMove, type CameraMoveTarget } from '../core/cameraMove';
import { CORNER_PIN_KEYS, isConvexQuad } from '../core/cornerPin';
import { applyShapeGlassInput, type ShapeGlassInput } from '../core/effects/glass';
import type { CornerPin } from '../core/types';
import { outlineFromSpec, polygonOutline, type OutlineResult, type OutlineSpec } from '../core/shapeOutline';
import { evalPathKeyframes } from '../core/shapeModifiers';
import { animPropTarget, canonicalKeyframePath, createAnimProp, staticValueFor } from '../core/animProps';
import { identityRemapSeconds } from '../core/timeRemap';
import { sanitizeFlowBake } from '../core/flow/flowBake';
import { generatePresetKeyframes, getPresetById, type PresetContext } from '../core/animationPresets';
import { getDescendants, getWorldPosition } from '../core/sceneGraph';
import { buildPrecompose } from '../core/precompose';
import { createMotionPath } from './motionPath';
import { useHistoryStore, type Command } from './history';
import { mediaAssetManager, type ImageAssetMetadata } from '../engine/media/assetManager';
import { isAnimatedImage, isAnimatableImage } from '../engine/video/imageDecoderController';
import { isProPlan } from '../billing/plans';

// After adding an image, prompt (non-modally) if it doesn't fit the canvas - offering fit-vs-keep.
function maybePromptImageSize(layerId: string, meta: ImageAssetMetadata, canvasW: number, canvasH: number): void {
  if (meta.width > canvasW || meta.height > canvasH) {
    useImageSizePromptStore.getState().show({
      layerId,
      imageWidth: meta.originalWidth ?? meta.width,   // report the TRUE file size, not the GPU-capped one
      imageHeight: meta.originalHeight ?? meta.height,
      canvasWidth: canvasW,
      canvasHeight: canvasH,
    });
  }
}
import { frameScheduler } from '../engine/video/frameScheduler';
import { videoTextureCache } from '../engine/video/videoTextureCache';
import { videoAudioPlayer } from '../engine/video/videoAudioPlayer';
import { PARTICLE_PRESETS } from '../particles/presets';
import { PROCEDURAL_PRESETS } from '../procedural/presets';
import { ANIMATION_ITEM_PRESETS } from '../animation-items/presets';
import { AnchorGraph } from '../anchoring/graph';
import { bakePhysicsWorld, invalidatePhysicsCache } from '../physics/bake';
import { playbackController, useTimelineStore } from './timeline';
import { useAgentBuildStore, type AgentCursorTarget } from '../ui/agent-build/agentBuildStore';
import { useImageSizePromptStore } from './imageSizePrompt';
import { canParentTo } from '../core/layerSwitches';
import { recomputeCompositionDuration, withMinimumDuration, getMinimumDuration } from '../core/compositionDuration';
import { reflowCompressedTracks, isTrackCompressed } from '../core/trackCompression';
import { mirrorSpanLineHeight } from '../core/textLineHeight';
import { findStackFit, pinClipToTime, placeMatteAbove, placeOnNewTracks, planClipTiming, shiftLayerKeyframes, withTrackCompression, type ClipTimingSpec, type ClipTimingPlan, type NewTrackSpot } from '../core/trackPlacement';
import { clampGroupResizeDelta, applyResizeDelta, type ResizeEdge } from '../core/clipResize';
import { buildCaptionLayers, deoverlapCaptionLayers, type CaptionSegment, type CaptionOptions } from '../core/captions';
import { computeExplodeElements, type SplitMode } from '../core/textExplode';
import type { SpeechSegment } from '../core/silenceCutPlan';
import { persistExplodeGroup } from '../engine/textExplodePersistence';
import { useProjectStore } from '../project-system/hooks/useProjectStore';
import { useShapeDefaultsStore } from './shapeDefaults';

/** A selected keyframe resolved to its owning property path + frame (see KeyframeTimeline). */
export interface KeyframeTarget {
  propertyPath: string;
  frame: number;
}

/** Group keyframe targets by property path → set of frames, for batched keyframe edits. */
function groupTargetFrames(targets: KeyframeTarget[]): Map<string, Set<number>> {
  const byPath = new Map<string, Set<number>>();
  for (const t of targets) {
    // Friendly paths of animated overrides ("shape.fillColor", "glow.intensity") address animProps.*.
    const path = canonicalKeyframePath(t.propertyPath);
    let set = byPath.get(path);
    if (!set) { set = new Set(); byPath.set(path, set); }
    set.add(t.frame);
  }
  return byPath;
}

/** Session keyframe clipboard: per-property lists with frames rebased so the earliest is 0. */
let keyframeClipboard: { propertyPath: string; keyframes: Keyframe[] }[] = [];

/**
 * On-canvas text edit snapshot: the composition/selection captured the moment editing
 * began, so the whole create-and-type (or edit-existing) sequence commits as ONE undo
 * step and abandoning an empty new text reverts cleanly. Live keystrokes update state
 * directly (non-undoable) between begin and commit.
 */
let textEditPreComp: Composition | null = null;
let textEditPreSel: SelectionState | null = null;

/** One pose of `setShapeMorph`. */
export interface MorphPoseSpec {
  frame: number;
  /** An outline spec, or (B83) { type: 'layer', layerId, frame? }: another shape layer's outline with its
   *  holes / islands, in that layer's own local space (its transform is not applied). */
  shape: OutlineSpec | { type: 'layer'; layerId: string; frame?: number };
  /** Ease of the morph from this pose to the next (default linear). "spring" is not supported here. */
  ease?: KeyframeEaseSpec;
}

/** B83: resolve a morph pose spec (an outline spec or another shape layer's outline) to vertices + contours. */
function poseOutline(composition: Composition, spec: MorphPoseSpec['shape'], i: number): OutlineResult {
  if (spec && typeof spec === 'object' && (spec as { type?: unknown }).type === 'layer') {
    const ref = spec as { type: 'layer'; layerId: string; frame?: number };
    const src = composition.layers.find((l) => l.id === ref.layerId);
    if (!src) throw new Error(`poses[${i}].shape.layerId: no layer with id "${ref.layerId}"`);
    if (src.type !== 'shape') throw new Error(`poses[${i}].shape.layerId: layer "${ref.layerId}" is a ${src.type}, not a shape layer (outline text first with editor.outlineTextLayer)`);
    const f = typeof ref.frame === 'number' && Number.isFinite(ref.frame) ? ref.frame : 0;
    const sh = src.shape;
    const clone = (vs: PathVertex[]): PathVertex[] => vs.map((v) => ({ position: [v.position[0], v.position[1]], handleIn: [v.handleIn[0], v.handleIn[1]], handleOut: [v.handleOut[0], v.handleOut[1]], vertexType: v.vertexType }));
    if (sh.type === 'polygon') {
      if (sh.pathKeyframes && sh.pathKeyframes.length > 0) {
        const e = evalPathKeyframes(sh.pathKeyframes, f);
        const hs = e.holes ?? sh.holes;
        return { vertices: clone(e.vertices), closed: e.closed, ...(hs && hs.length ? { holes: hs.map(clone) } : {}) };
      }
      return { vertices: clone(sh.vertices), closed: sh.closed, ...(sh.holes && sh.holes.length ? { holes: sh.holes.map(clone) } : {}) };
    }
    return { vertices: clone(shapeToPathVertices(sh, f)), closed: true };
  }
  return outlineFromSpec(spec as OutlineSpec);
}

/** B53 corner pin corners for `setCornerPin` (comp px). */
export interface CornerPinCorners { topLeft: Vec2; topRight: Vec2; bottomRight: Vec2; bottomLeft: Vec2 }

/** Options for `addShapeLayer` (comp px; colours RGBA 0..1). */
export interface AddShapeOptions {
  type: 'rectangle' | 'circle' | 'star' | 'polygon';
  x: number;
  y: number;
  width: number;
  height: number;
  fill?: [number, number, number, number];
  /** Stroke colour; with strokeWidth > 0 draws a stroke (default: no stroke). */
  stroke?: [number, number, number, number];
  strokeWidth?: number;
  /** Rectangle corner radius (px). */
  radius?: number;
  name?: string;
  /** Star points (default 5) and inner radius ratio (default 0.4). */
  points?: number;
  innerRatio?: number;
  /** B63: polygon side count (default 6; `points` is accepted as an alias). */
  sides?: number;
}

/**
 * Locate (creating it when it is an animated override that does not exist yet) the keyframed property
 * at `propertyPath` on `layer`. Returns the canonical path + the possibly-updated layer, or null when
 * the path names no animatable property.
 */
function ensureKeyframeProperty(layer: Layer, propertyPath: string): { layer: Layer; path: string; prop: AnimatableProperty } | null {
  // B94: scene3d node / light ids resolve to array indices, and the optional channels (scene time, per-axis
  // scale) are created on first key.
  if (layer.type === 'scene3d') {
    const prep = prepareScene3DKeyPath(layer.scene3d, propertyPath);
    if (prep) {
      const updated = prep.scene === layer.scene3d ? layer : ({ ...layer, scene3d: prep.scene } as Layer);
      const found = deepGet(updated, prep.path) as AnimatableProperty | undefined;
      return found && Array.isArray(found.keyframes) ? { layer: updated, path: prep.path, prop: found } : null;
    }
  }
  const path = canonicalKeyframePath(propertyPath);
  const found = deepGet(layer, path) as AnimatableProperty | undefined;
  if (found && Array.isArray(found.keyframes)) return { layer, path, prop: found };
  // B36: a text animator's selector start / end / offset become keyframable on first use.
  const selKey = layer.type === 'text' ? selectorKeyPath(path) : null;
  if (selKey && layer.type === 'text' && layer.animators?.[selKey.index]) {
    const animators = layer.animators.map((a, i) => (i === selKey.index ? withSelectorProperty(a, selKey.channel) : a));
    const updated = { ...layer, animators } as Layer;
    return { layer: updated, path, prop: deepGet(updated, path) as AnimatableProperty };
  }
  // B93: a video clip's audio gain becomes keyframable on first use (absent = unity).
  if (path === 'video.volume' && layer.type === 'video') {
    const updated = { ...layer, video: { ...layer.video, volume: layer.video.volume ?? createProperty('Volume', 'number', 1) } } as Layer;
    return { layer: updated, path, prop: deepGet(updated, path) as AnimatableProperty };
  }
  const target = animPropTarget(path);
  if (!target) return null;
  const created = createAnimProp(target, staticValueFor(layer, target));
  const updated = deepSet(layer, path, created) as Layer;
  return { layer: updated, path, prop: deepGet(updated, path) as AnimatableProperty };
}

function valueShapeOf(prop: { valueType: string }): ValueShape {
  return prop.valueType === 'color' ? 'color' : prop.valueType === 'vec2' ? 'vec2' : 'number';
}

/**
 * Apply a per-property transform to the selected keyframes of one layer, returning
 * a new Composition. `fn` receives the full AnimatableProperty (so it can evaluate,
 * e.g. for baking) plus the set of selected frames, and returns the new keyframes.
 */
function mapKeyframesByPath(
  composition: Composition,
  layerId: string,
  targets: KeyframeTarget[],
  fn: (prop: AnimatableProperty, selected: Set<number>) => Keyframe[],
): Composition {
  const byPath = groupTargetFrames(targets);
  const layers = composition.layers.map((layer) => {
    if (layer.id !== layerId) return layer;
    let updated = layer;
    for (const [rawPath, frames] of byPath) {
      // B94: scene3d node / light ids address array entries.
      const path = updated.type === 'scene3d' ? canonicalScene3DPath(updated.scene3d, rawPath) : rawPath;
      const prop = deepGet(updated, path) as AnimatableProperty | undefined;
      if (!prop || !Array.isArray(prop.keyframes)) continue;
      updated = deepSet(updated, `${path}.keyframes`, fn(prop, frames)) as Layer;
    }
    return updated;
  });
  return { ...composition, layers };
}

// B32 motion-design principle rigs applied to whole layers. The per-property keyframe math is pure
// (core/motionRigs); this picks the target property + applies to the selection in one undoable command.
export type MotionPrinciple = 'anticipation' | 'follow-through' | 'squash-stretch' | 'stagger';
export interface MotionPrincipleOptions { amount?: number; ease?: OvershootEase; gapFrames?: number }
/** Secondary-motion (follow-lag) controls, both 0..1: `lag` = how far the child trails, `bounce` = how
 *  much it overshoots before settling (0 = critically damped). */
export interface SecondaryMotionParams { lag?: number; bounce?: number }
/** B92 - what editor.applyImpactShake keyed. */
export interface ImpactShakeResult {
  startFrame: number;
  restFrame: number;
  endFrame: number;
  durationFrames: number;
  params: Omit<ResolvedImpactShake, 'startFrame' | 'restFrame' | 'endFrame' | 'durationFrames'>;
  layers: { layerId: string; channels: string[] }[];
  skipped: { layerId: string; reason: string }[];
  notes: string[];
}

const TRANSFORM_PROP_PATHS = ['transform.position', 'transform.scale', 'transform.rotation', 'transform.opacity'];

/** The transform property carrying the most keyframes (>= 2), or null - the "main" animated channel a
 *  rig should act on. Skips a separated position (empty `keyframes`). */
function primaryAnimatedPath(layer: Layer): string | null {
  let best: string | null = null, bestN = 1;
  for (const path of TRANSFORM_PROP_PATHS) {
    const prop = deepGet(layer, path) as AnimatableProperty | undefined;
    const n = prop && Array.isArray(prop.keyframes) ? prop.keyframes.length : 0;
    if (n >= 2 && n > bestN) { best = path; bestN = n; }
  }
  return best;
}

function applyPrincipleToLayer(layer: Layer, principle: MotionPrinciple, opts: MotionPrincipleOptions, delay: number): Layer {
  if (!('transform' in layer)) return layer;
  if (principle === 'stagger') {
    let updated: Layer = layer;
    for (const path of TRANSFORM_PROP_PATHS) {
      const prop = deepGet(updated, path) as AnimatableProperty | undefined;
      if (prop && Array.isArray(prop.keyframes) && prop.keyframes.length > 0) {
        updated = deepSet(updated, `${path}.keyframes`, shiftKeyframes(prop.keyframes, delay)) as Layer;
      }
    }
    return updated;
  }
  if (principle === 'squash-stretch') {
    const pos = deepGet(layer, 'transform.position') as AnimatableProperty | undefined;
    if (!pos || !Array.isArray(pos.keyframes) || pos.keyframes.length < 2) return layer;
    const kfs = pos.keyframes;
    const scaleProp = deepGet(layer, 'transform.scale') as AnimatableProperty | undefined;
    const base = (scaleProp && Array.isArray(scaleProp.defaultValue) ? scaleProp.defaultValue : [1, 1]) as [number, number];
    const scaleKfs = buildSquashStretch(kfs, kfs[0].frame, kfs[kfs.length - 1].frame, { baseline: base, amount: opts.amount ?? 0.3 });
    return deepSet(layer, 'transform.scale.keyframes', scaleKfs) as Layer;
  }
  const path = primaryAnimatedPath(layer);
  if (!path) return layer;
  const prop = deepGet(layer, path) as AnimatableProperty;
  const next = principle === 'anticipation'
    ? addAnticipation(prop.keyframes, { amount: opts.amount ?? 0.25 })
    : addFollowThrough(prop.keyframes, opts.ease ?? 'backOut');
  return deepSet(layer, `${path}.keyframes`, next) as Layer;
}

interface SelectionState {
  selectedIds: string[];
  activeId: string | null;
  selectedKeyframes: string[];
  selectedCurvePoints: string[];
}

/** B93: where editor.placeAudioClip puts an audio asset (comp frames). */
export interface PlaceAudioClipOptions {
  inPoint?: number;
  durationFrames?: number;
  /** Frames of the sound to skip at its start (an audio layer's startOffset). */
  startOffset?: number;
  name?: string;
  /** Linear 0..2 (default 1). */
  volume?: number;
  /** Extract Audio: take this video clip's volume and mute the clip in the same undo step. */
  fromVideoLayerId?: string;
}

/** B99: the keys editor.applyPointTrack writes (comp frames; position in the target's parent space). */
export interface PointTrackKeys {
  position: KeyframeSpec[];
  rotation?: KeyframeSpec[];
  scale?: KeyframeSpec[];
}

/** B97: how editor.addSilhouetteMatteLayer puts a baked matte over its source clip. */
export interface SilhouetteMatteLayerOptions {
  /** 'trackMatte' (default): the matte layer goes directly above the clip and becomes its luma track
   *  matte. 'layer': only the aligned matte layer (white silhouette on black), no track matte. */
  mode?: 'trackMatte' | 'layer';
  /** Track matte 'lumaInv' instead of 'luma' (everything BUT the subject shows). */
  invert?: boolean;
  name?: string;
}

export type SelectionSource = 'canvas' | 'timeline';

interface ClipboardState {
  layers: Layer[];
  withKeyframes: boolean;
  physicsBindings?: PhysicsBindingDef[];
}

// Discriminated intent for committing a clip drag/move. The UI predicts one
// of these during the drag; on pointerup, exactly one is applied as a single
// undoable mutation.
export type CommitClipMoveIntent =
  | { kind: 'sameTrack'; inPoint: number }
  | { kind: 'existingTrack'; trackId: string; inPoint: number }
  | { kind: 'newTrack'; insertOrder: number; inPoint: number }
  | { kind: 'compressedInsert'; trackId: string; insertIndex: number };

function sel(ids: string[], activeId?: string | null): SelectionState {
  return { selectedIds: ids, activeId: activeId ?? (ids.length > 0 ? ids[ids.length - 1] : null), selectedKeyframes: [], selectedCurvePoints: [] };
}

// B69: adjustment layers are maskable too (the apply-below pass mixes by opacity x masks, so a mask
// limits the adjustment to a region); their masks live in composition space like every other layer's.
// A 3D scene (B95) composites through the image bucket like footage, so its masks apply there too.
function layerSupportsMasks(layer: Layer): boolean {
  return layer.type === 'shape' || layer.type === 'text' || layer.type === 'video' || layer.type === 'image' || layer.type === 'lottieIcon' || layer.type === 'adjustment' || layer.type === 'scene3d';
}

/** Layer kinds a Cloner can repeat as its source (M16). Excludes self/audio/group/precomp/layout. */
const CLONER_SOURCE_TYPES = new Set<Layer['type']>(['shape', 'text', 'image', 'video', 'lottieIcon']);

// M21 - read/write a layer's raw fill/stroke color (shape geometry, or the first text span).
function layerRawColor(layer: Layer, slot: 'fill' | 'stroke'): Vec4 | null {
  if (layer.type === 'shape') return slot === 'fill' ? layer.shape.fillColor : layer.shape.strokeColor;
  if (layer.type === 'text') { const s = layer.content.spans[0]?.style; return s ? (slot === 'fill' ? s.color : s.strokeColor) : null; }
  return null;
}
function bakeColor(layer: Layer, slot: 'fill' | 'stroke', color: Vec4): Layer {
  const c = [...color] as Vec4;
  if (layer.type === 'shape') {
    return { ...layer, shape: { ...layer.shape, [slot === 'fill' ? 'fillColor' : 'strokeColor']: c } } as Layer;
  }
  if (layer.type === 'text') {
    const spans = layer.content.spans.map((sp, i) => (i === 0 ? { ...sp, style: { ...sp.style, [slot === 'fill' ? 'color' : 'strokeColor']: c } } : sp));
    return { ...layer, content: { ...layer.content, spans } } as Layer;
  }
  return layer;
}

const DEFAULT_CLIP_SECONDS = 4;
/** B45: how long new layers are. 'default' = the UI's 4-second clip (capped to the comp); 'comp' = the
 *  whole composition (an agent building a 10 s piece no longer has to stretch every layer). Session
 *  state, not saved with the project; set by setDefaultClipLength / agent.createProject's clipLength. */
export type DefaultClipLength = 'default' | 'comp';
const CLIP_LENGTH_KEY = 'ffx-default-clip-length';
// Kept in sessionStorage so a dev-server reload of the tab does not silently drop an agent's setting.
let defaultClipLength: DefaultClipLength = (() => {
  try { return typeof sessionStorage !== 'undefined' && sessionStorage.getItem(CLIP_LENGTH_KEY) === 'comp' ? 'comp' : 'default'; } catch { return 'default'; }
})();
function defaultClipFrames(comp: Composition): number {
  if (defaultClipLength === 'comp') return Math.max(1, comp.settings.durationFrames);
  // Cap to user's minimum duration so newly inserted clips don't auto-extend
  // the timeline just by being added; expansion is reserved for explicit
  // user actions like dragging beyond the current end.
  const cap = getMinimumDuration(comp.settings);
  return Math.min(cap, Math.round(DEFAULT_CLIP_SECONDS * comp.settings.frameRate));
}

export const DEFAULT_PROXY_SCALE = 0.25;

interface EditorState {
  /** The live, actively-edited composition (the mirror of the active registry entry). */
  composition: Composition;
  /** Multi-composition document: resting state of all compositions (precomps + root).
   *  The active entry may be stale - `composition` is authoritative for it; use
   *  `getComposition()` which merges the two. */
  compositions: Record<string, Composition>;
  /** M21 - document-level shared/linked style registry. */
  styles: Record<string, SharedStyle>;
  /** The top-level composition id (what a project opens to). */
  rootCompositionId: string;
  /** Which composition `composition` currently mirrors (root, or a precomp entered). */
  activeCompositionId: string;
  /** Breadcrumb of composition ids from root to the active one (precomp navigation). */
  navStack: string[];
  /** Ordered ids of the top-level SCENES the user can switch between (distinct from
   *  precomps, which live in `compositions` but aren't listed here). The current
   *  scene is always `navStack[0]`. */
  scenes: string[];
  /** AI-generation regeneration inputs (brief/styleContract/panelPlan/seed/digest/tier). Opaque to
   *  the core/renderer; carried through save/load so the edit path can regenerate. See @/schema AiMeta. */
  aiMeta?: Record<string, unknown>;
  currentFrame: number;
  isPlaying: boolean;
  selection: SelectionState;
  hoveredLayerId: string | null;
  renamingLayerId: string | null;
  selectionSource: SelectionSource;
  clipboard: ClipboardState | null;
  /** Separate 'paste attributes' clipboard (M11) - holds an appearance bundle, not layers. */
  propertiesClipboard: LayerPropertyBundle | null;
  /** M12 - the group currently isolated for editing (Figma double-click-to-enter); null = none. */
  activeGroupId: string | null;
  randomizeColors: boolean;

  // Internal raw setters (used by commands, no history)
  _setComposition: (comp: Composition) => void;
  _setSelection: (sel: SelectionState) => void;
  /** The last applied transform delta, for Ctrl+D power-duplicate (repeat). Translation
   *  + per-object rotation; reset when the user changes selection (Figma model). */
  lastTransform: { dx: number; dy: number; dRot: number } | null;
  setLastTransform: (d: { dx: number; dy: number; dRot: number } | null) => void;
  /** Alt-drag duplicate: after a move-drag, leave a copy of the selection back at the
   *  origin (offset by −dx,−dy from the dropped position). Batched into the drag's undo. */
  leaveDuplicateAtOrigin: (dx: number, dy: number) => void;

  // Non-undoable actions
  setCurrentFrame: (frame: number) => void;
  setPlaying: (playing: boolean) => void;
  selectLayer: (id: string | null, additive?: boolean, source?: SelectionSource) => void;
  selectKeyframes: (ids: string[], additive?: boolean) => void;
  selectCurvePoints: (ids: string[], additive?: boolean) => void;
  setHoveredLayer: (id: string | null) => void;
  startRenameLayer: (id: string) => void;
  finishRenameLayer: () => void;
  renameLayer: (id: string, name: string) => void;
  /** M19 - batch-rename layers from a token/number/regex pattern, one undo. */
  renameLayers: (ids: string[], pattern: RenamePattern) => void;
  resetTransformPosition: (id: string) => void;
  resetTransformScale: (id: string) => void;
  resetTransformRotation: (id: string) => void;
  resetTransformAll: (id: string) => void;
  /** Move the pivot to `anchor` (unscaled, centre-relative px) without moving the content (position
   *  is compensated); rotation + scale then pivot about it. `[0,0]` re-centres the anchor. */
  setLayerAnchor: (id: string, anchor: Vec2, frame: number) => void;
  deselectAll: () => void;
  /** Select every layer in the active composition (Ctrl/Cmd+A). */
  selectAllLayers: () => void;
  /** M12 - replace the selection with every layer sharing the active layer's fill/stroke/font/effect/type. */
  selectAllWithSame: (attr: SameAttr) => void;
  /** M12 - group isolation: set/enter/exit the active editing group. Non-undoable (navigation-style). */
  _setActiveGroup: (id: string | null) => void;
  enterGroupIsolation: (groupId: string) => void;
  exitGroupIsolation: () => void;
  /** Copy the selection, then delete it - one undo (Ctrl/Cmd+X). */
  cutSelection: () => void;
  /** Move the selection by (dx, dy) composition px, as one undo (arrow-key nudge). */
  nudgeSelection: (dx: number, dy: number) => void;
  toggleGroupCollapsed: (groupId: string) => void;
  loadComposition: (comp: Composition) => void;

  // M21 - shared/linked color styles (document-level)
  createColorStyle: (color: Vec4, name?: string) => string;
  updateStyleColor: (id: string, color: Vec4) => void;
  renameStyle: (id: string, name: string) => void;
  linkLayerColorStyle: (layerId: string, slot: 'fill' | 'stroke', styleId: string) => void;
  detachLayerColorStyle: (layerId: string, slot: 'fill' | 'stroke') => void;
  deleteStyle: (id: string) => void;

  // Precomposition (multi-composition document)
  /** Merge lookup: the live active comp for its id, else the registry entry. */
  getComposition: (id: string) => Composition | undefined;
  /** Enter a sub-composition (precomp) for editing; pushes the breadcrumb. */
  enterPrecomp: (compositionId: string) => void;
  /** Go up one level in the breadcrumb. */
  exitPrecomp: () => void;
  /** Jump to a composition by breadcrumb index (0 = root). */
  navigateToComposition: (index: number) => void;
  /** Wrap the current selection into a new sub-composition (undoable). */
  precomposeSelection: () => void;
  /** Rename a composition in the registry (undoable). */
  renameComposition: (id: string, name: string) => void;
  /** The full multi-composition document (folds the live active comp into the registry). */
  getDocument: () => SceneDocument;
  /** Replace the whole document (multi-composition load); resets navigation to root. */
  loadDocument: (doc: SceneDocument) => void;
  // Scenes (top-level compositions). Switching/creating/deleting are navigation-like
  // (not undoable); they clear the undo history to avoid cross-scene command bleed.
  createScene: (name?: string) => void;
  duplicateScene: (id: string) => void;
  deleteScene: (id: string) => void;
  switchScene: (id: string) => void;

  /**
   * B45: length of NEW layers for the rest of the session: 'default' (the UI's 4 s clip) or 'comp'
   * (span the whole composition). Not undoable, not saved with the project. Returns the mode now set.
   */
  setDefaultClipLength: (mode: DefaultClipLength) => DefaultClipLength;
  // Undoable actions
  addRectangle: () => void;
  addCircle: () => void;
  addStar: () => void;
  addPolygon: () => void;
  addShapeWithDimensions: (
    shapeType: 'rectangle' | 'circle' | 'star' | 'polygon',
    x: number,
    y: number,
    width: number,
    height: number
  ) => void;
  addText: (content?: string) => void;
  /**
   * Text tool: create an empty text layer to be typed directly on the canvas.
   * `box` (comp units) makes a fixed-size paragraph box; `null` makes an auto (point) text.
   * Returns the new layer id. Not committed to history until `commitTextEdit` (so an
   * abandoned empty text leaves no undo entry). Selects the new layer.
   */
  createTextAt: (x: number, y: number, box: { width: number; height: number } | null) => string;
  /** Fast text: create a committed point-text with the given content at (x,y), select it, return its id. */
  createQuickText: (x: number, y: number, text: string) => string;
  /**
   * Fast text: apply a quick entrance to a freshly-placed text. `whole` animates the layer;
   * `word`/`character` explode it into staggered pieces (reusing the Text Motion Control split)
   * then apply the preset per piece. `presetId` null = leave it static.
   */
  placeQuickText: (layerId: string, opts: { presetId: string | null; granularity: 'whole' | 'word' | 'character'; staggerFrames?: number; durationSeconds?: number }) => void;
  /** Snapshot pre-edit state so double-click editing an existing text is one undo step. Selects it. */
  beginTextEditExisting: (layerId: string) => void;
  /** Live (non-undoable) update of a text layer's content while typing on canvas. */
  updateTextLive: (layerId: string, text: string) => void;
  /**
   * Finish on-canvas editing. If `wasJustCreated` and the text is still empty, the layer is
   * discarded with no history entry; otherwise the whole create/edit is pushed as one undo step.
   */
  commitTextEdit: (layerId: string, wasJustCreated: boolean) => void;
  addParticleLayer: () => void;
  addFieldSampledLayer: (configJSON?: string) => void;
  addGenerativePatternLayer: (configJSON?: string) => void;
  /**
   * B58: add a gradient-blob field (a generativePattern layer of type 'blobField') in one undo step:
   * mode 'field' = full-frame mesh gradient of drifting soft colour blobs, 'floor' = billowing cloud
   * floor with a lumpy top edge (transparent above it). Defaults: the whole composition, centred.
   * Returns the new layer id and selects it.
   */
  addBlobField: (opts?: BlobFieldOptions & { x?: number; y?: number; width?: number; height?: number; name?: string }) => string;
  /** B58: patch a blob field's options (any pattern layer becomes a blob field), one undo step. */
  setBlobField: (layerId: string, patch: BlobFieldOptions) => void;
  /** B30 - add a practical-VFX element (light leak / film burn / atmosphere) as a full-frame screen/add
   *  generativePattern with its sweep keyframes, in one undoable command. */
  addVfxElement: (elementId: string) => void;
  addCameraLayer: () => void;
  addAdjustmentLayer: () => void;
  addBeamLayer: () => void;
  /** B94 - add a Scene3D layer (a real 3D scene: 'default' = ground + cube + three lights, 'empty' = lights +
   *  camera), centred on the comp for the default clip length. Returns the new layer id and selects it. */
  addScene3DLayer: (options?: { preset?: Scene3DPreset; name?: string }) => string;
  /** B94 - add a node (mesh or empty group / joint) to a Scene3D layer; returns the node id. One undo step. */
  addScene3DNode: (layerId: string, spec: Scene3DNodeSpec) => string;
  /** B94 - patch a Scene3D node (name, parent, mesh, material, static transform, smooth, visible). */
  updateScene3DNode: (layerId: string, nodeId: string, patch: Scene3DNodeSpec) => void;
  /** B94 - remove a Scene3D node and its children; returns the removed ids. */
  removeScene3DNode: (layerId: string, nodeId: string) => string[];
  /** B94 - add a light (ambient / directional / rim / point) to a Scene3D layer; returns the light id. */
  addScene3DLight: (layerId: string, spec: Scene3DLightSpec) => string;
  /** B94 - patch a Scene3D light (colour, static intensity, direction, position, attachment, enabled). */
  updateScene3DLight: (layerId: string, lightId: string, patch: Scene3DLightSpec) => void;
  /** B94 - remove a Scene3D light. */
  removeScene3DLight: (layerId: string, lightId: string) => void;
  /** B94 - static orbit-camera values of a Scene3D layer (keyed channels: editor.setKeyframes). */
  setScene3DCamera: (layerId: string, patch: Scene3DCameraSpec) => void;
  /** B94 - scene speed from constant-speed segments ({ frame, speed } from that comp frame on; [] or null =
   *  real time). Rebuilds the scene-time curve; everything inside the scene follows, the camera does not. */
  setScene3DSpeed: (layerId: string, segments: Scene3DSpeedSegment[] | null) => void;
  /** B96 - add a low-poly humanoid (jointed range shooter: plaid shirt, vest, ripped jeans, two-tone boots, ear
   *  protection) to a Scene3D layer; returns its rig id (the root node id). One undo step. */
  addScene3DHumanoid: (layerId: string, spec?: Scene3DHumanoidSpec) => string;
  /** B96 - add a stylized rifle (optionally in a humanoid's right hand, with muzzle-flash + casing emitters);
   *  returns its root node id. One undo step. */
  addScene3DRifle: (layerId: string, spec?: Scene3DRifleSpec) => string;
  /** B96 - pose a humanoid: a preset (rest / stand / aim / recoil, solved for the character + its rifle) or joint
   *  angles; static, or keyed at options.frame (a SCENE frame). Returns whether the hands reached the rifle. */
  setScene3DPose: (layerId: string, rigId: string, pose: Scene3DPoseInput, options?: Scene3DPoseOptions) => { right: boolean; left: boolean } | null;
  /** B96 - add a casings / debris / flash emitter; returns its id. One undo step. */
  addScene3DEmitter: (layerId: string, spec: Scene3DEmitterSpec) => string;
  /** B96 - patch an emitter (name, enabled, attachment, position, direction, triggers, seed, params). */
  updateScene3DEmitter: (layerId: string, emitterId: string, patch: Scene3DEmitterSpec) => void;
  /** B96 - remove an emitter. */
  removeScene3DEmitter: (layerId: string, emitterId: string) => void;
  /** B96 - fire emitters at scene frames (default: every emitter). One undo step. */
  addScene3DTriggers: (layerId: string, frames: number[], emitterIds?: string[]) => void;
  /** B100 - add a depth plane (a picture + its baked depth grid as 2.5D relief, textured by an image asset or a video
   *  layer's frame) to a Scene3D layer, or (layerId null) to a NEW scene layer facing it (front camera, the source
   *  layer's timing). Fitted to the scene camera so it looks exactly like the picture from there (placed where the
   *  source layer sits in the frame), optionally hiding the source layer. One undo step; returns both ids. */
  addScene3DDepthPlane: (layerId: string | null, spec: Scene3DDepthPlaneSpec) => { layerId: string; nodeId: string };
  /** B96 - add extruded 3D text (outlines baked from a bundled font, async); returns the node id. */
  addScene3DText: (layerId: string, spec: Scene3DTextSpec) => Promise<string>;
  /** B96 - change a 3D text node: re-bakes the outlines when text / font / weight / size change. */
  updateScene3DText: (layerId: string, nodeId: string, patch: Scene3DTextSpec) => Promise<void>;
  /** M16 - add a Cloner. Clones the single selected eligible layer, or a placeholder circle. */
  addCloner: () => void;
  /** M16 - wrap the active selected layer as a Cloner's source. */
  createClonerFromSelection: () => void;
  /** M16 - append a default effector of the given type to a cloner's stack. */
  addClonerEffector: (layerId: string, type: ClonerEffector['type']) => void;
  /** M16 - remove the effector at `index` from a cloner's stack. */
  removeClonerEffector: (layerId: string, index: number) => void;
  /** M16 - move the effector at `index` up/down in the ordered stack. */
  reorderClonerEffector: (layerId: string, index: number, dir: 'up' | 'down') => void;
  addAnimationItem: (presetName: string) => void;
  /** Insert a pre-built animation template (group + keyframed children) at the playhead. */
  insertAnimationTemplate: (id: string, center?: Vec2) => void;
  /** Replace existing layers (by id) and append new ones (each on a track) as ONE undo step; the
   *  added layers become the selection (the first is active). Used by composite agent helpers (B51
   *  cursor rig). Throws (nothing applied) when an updated id does not exist. */
  /** `stack` (B70): put the listed ADDED layers on their own new tracks above everything ({ top: true }) or
   *  directly under the lowest track of `belowLayerIds`, instead of the first free same-type track. */
  applyLayerEdits: (label: string, edits: { add?: Layer[]; update?: Layer[]; stack?: { ids: string[] } & NewTrackSpot }) => void;
  /** B70: move existing layers onto their own new tracks above every track (list order = bottom to top), one
   *  undo step. Unlike reorderLayers (array order only) this changes what draws on top. */
  raiseLayersToTop: (layerIds: string[], label?: string) => void;
  /** Insert a template with an ANIMATED build: layers appear one at a time (static), then the
   *  keyframes are applied - used by the AI-panel demo. Committed as one undo step. Returns cancel. */
  insertAnimationTemplateAnimated: (id: string, opts?: { perLayerMs?: number; onLayer?: (shown: number, total: number) => void; onKeyframes?: () => void; onDone?: () => void }) => { cancel: () => void };
  /** Insert every animation template back-to-back in sequence, starting at the playhead. */
  insertAllAnimationTemplates: () => void;
  addLottieIcon: (jsonPath: string, jsonData: string, totalFrames: number, frameRate: number, sourceWidth: number, sourceHeight: number, name: string) => void;
  addLayoutObject: (layoutType: 'hbox' | 'vbox' | 'grid') => void;
  addLayoutContainer: (shapeType?: ContainerShapeType) => void;
  addChildToLayoutContainer: (containerId: string, childId: string) => void;
  removeChildFromLayoutContainer: (containerId: string, childId: string) => void;
  updateLayoutContainer: (containerId: string, updates: Partial<Pick<LayoutContainerLayer, 'distributionMode' | 'spacing' | 'padding' | 'rotationOffset' | 'containerShape' | 'followPathRotation'>>) => void;
  addChildToLayout: (layoutId: string, childId: string) => void;
  removeChildFromLayout: (layoutId: string, childId: string) => void;
  reorderLayoutChild: (layoutId: string, childId: string, newIndex: number) => void;
  updateLayoutParams: (layoutId: string, updates: Partial<import('../core/types').LayoutParams>) => void;
  updateChildOverride: (layoutId: string, childId: string, updates: Partial<import('../core/types').ChildLayoutOverride>) => void;
  wrapInLayout: (layerIds: string[], layoutType: 'hbox' | 'vbox' | 'grid') => void;
  unwrapLayout: (layoutId: string) => void;
  addVideo: (file: File, projectId: string, playbackMode?: VideoPlaybackMode) => Promise<void>;
  addImage: (file: File, projectId: string) => Promise<void>;
  addAudio: (file: File, projectId: string) => Promise<void>;
  addAudioFromAsset: (assetId: string) => void;
  /**
   * B93: place an imported audio asset as an audio layer at an exact time, in one undo step. `inPoint` /
   * `durationFrames` / `startOffset` in comp frames (defaults: 0 / the asset length / 0). With
   * `fromVideoLayerId` (Extract Audio) the new layer takes that clip's volume and the clip is muted in the
   * same step. Returns the new layer id, or null when the asset has no audio metadata yet.
   */
  placeAudioClip: (assetId: string, opts?: PlaceAudioClipOptions) => string | null;
  /**
   * B97: put a baked silhouette matte asset over its source video layer in one undo step: a video layer
   * with the clip's timing, source fps / duration / size and transform (core/matte/silhouetteMatte.ts
   * toMatteLayer; the matte asset is frame-aligned with the source asset, so every comp frame shows the
   * matte of the frame the clip shows) placed directly above the clip, and (mode 'trackMatte', default)
   * the clip's track matte set to luma (lumaInv with invert). Returns the matte layer id, or null for a
   * missing / non-video clip or an unknown asset.
   */
  addSilhouetteMatteLayer: (sourceLayerId: string, matteAssetId: string, opts?: SilhouetteMatteLayerOptions) => string | null;
  /** B93: a clip's audio gain, linear 0..2 (audio layer: audio.volume; video layer: video.volume, created on first use). Undoable. */
  setClipVolume: (layerId: string, volume: number) => void;
  /** B93: the master limiter on the mix (preview + export). enabled default true, ceilingDb -24..0 (default -1). Undoable. */
  setMasterLimiter: (patch: MasterLimiterSettings) => void;
  addImageFromAsset: (assetId: string, x: number, y: number) => void;
  /** Scale an image/video layer so its source fits within the canvas (undoable). */
  fitLayerToCanvas: (layerId: string) => void;
  addVideoFromAsset: (assetId: string, x: number, y: number, playbackMode?: VideoPlaybackMode) => void;
  // Add an image as a full-canvas, locked background layer (cover-scaled, sent to back).
  addImageAsBackground: (assetId: string) => void;
  // Add an image scaled to fit the canvas (contain), centered.
  addImageFitCanvas: (assetId: string) => void;
  // Add an image (contain-scaled) with a full-extent rectangle crop mask ready to
  // drag inward - "Crop" for a media-pool image asset, reusing the mask system.
  cropImageAsset: (assetId: string) => void;
  // Enable a layer effect (shadow/glow/blur) with default params if not already on.
  enableLayerEffect: (layerId: string, kind: 'shadow' | 'glow' | 'blur') => void;
  // Add a trimmed video clip covering source seconds [startSec, endSec] as a new layer.
  addVideoSubclip: (assetId: string, startSec: number, endSec: number) => void;
  // Apply computed align/distribute results (from core/align) to layer positions. Undoable.
  applyAlignResults: (results: AlignResult[], label: string) => void;
  /** M15 - Tidy Up: infer a row/column/grid from the selection and equalize spacing (one undo). */
  tidyUpSelection: () => void;
  // Path ops (Object menu → Path). All undoable.
  convertShapeToPath: (layerId: string) => void;
  reverseShapePath: (layerId: string) => void;
  simplifyShapePath: (layerId: string, tolerance: number) => void;
  booleanSelectedShapes: (op: BooleanOp) => void;
  /** M22 - non-destructive boolean that PRESERVES holes (renders via the polygon+holes path);
   *  the sources are hidden, not deleted. */
  compoundBooleanSelectedShapes: (op: BooleanOp) => void;
  /** M22 - convert a shape's center-line stroke into a filled, editable outline PolygonShape. */
  outlineStroke: (layerId: string) => void;
  /** Bake the selected shapes to a single vector path (Figma-style Flatten): union
   *  of 2+ shapes, or convert one shape to a path. Destructive; one undo. */
  flattenSelectedShapes: () => void;
  /** M17 - Convert a text layer to editable vector glyph paths (grouped, with counters as
   *  holes), preserving transform + fill/stroke. Async (loads the bundled font). */
  outlineTextLayer: (layerId: string) => void;
  addCaptionClips: (segments: CaptionSegment[], options: CaptionOptions, clipStartFrame: number) => void;
  /** Batch auto-caption: commit pre-built caption text layers (already timed at their global
   *  positions by the caller) onto one shared "Subtitles" track, de-overlapped, as one undo step. */
  addSubtitleClips: (layers: TextLayer[]) => void;
  stripSilence: (layerId: string, segments: SpeechSegment[]) => string[];
  explodeTextLayer: (layerId: string, splitMode: SplitMode, staggerFrames: number) => void;
  /** Mixed styles: restyle characters [start, end) of a text layer (face / weight / italic / colour). Undoable. */
  styleTextRange: (layerId: string, start: number, end: number, style: RunStylePatch) => void;
  /** Mixed styles: restyle the Nth whitespace-delimited word (0-based), e.g. an italic-serif accent word.
   *  `exclusive` = reset every other word to the base style first (one accent word). One undo step. */
  styleTextWord: (layerId: string, wordIndex: number, style: RunStylePatch, exclusive?: boolean) => void;
  /** Mixed styles: reset the whole text to its first span's style. Undoable. */
  clearTextStyles: (layerId: string) => void;
  removeLayer: (id: string) => void;
  removeLayers: (ids: string[]) => void;
  updateLayerProperty: (layerId: string, path: string, value: unknown) => void;
  /** Track matte (B10b): set/clear how this layer is matted by the layer directly above it. */
  /** `matteLayerId` (B65): re-stack first so that layer is the one directly above (one undo step). */
  setTrackMatte: (layerId: string, mode: TrackMatteMode | undefined, matteLayerId?: string) => void;
  /**
   * B90: how a content layer composites with what is below it (one undo step). Add / Screen / Multiply
   * (and Normal) render; the other modes are stored and draw as Normal until B11c-gpu. Ignores unknown
   * modes and layers without pixels (audio, camera, group, cloner, adjustment).
   */
  setBlendMode: (layerId: string, mode: BlendMode) => void;
  /** Refine Edge (B10e): set / clear the colour-aware matte-edge refinement of an image / video layer.
   *  Batch-aware (a slider drag is one undo step). */
  setRefineEdge: (layerId: string, refine: RefineEdge | undefined) => void;
  /** B101: set (sanitized: defaults fill missing fields, numbers clamped) or clear (null) the shatter /
   *  card-dance modifier of an image / video / precomp / text layer. Batch-aware (a slider drag is one undo
   *  step). Ignores other layer types. */
  setLayerShatter: (layerId: string, shatter: Partial<LayerShatter> | null) => void;
  /** Path modifier stack (B8a) - trim/offset/roughen on a shape layer's outline. Params are edited
   *  through the generic updateLayerProperty/addKeyframe on `modifiers.<i>.<param>` dot-paths. */
  addShapeModifier: (layerId: string, type: ShapeModifierType) => void;
  removeShapeModifier: (layerId: string, index: number) => void;
  toggleShapeModifier: (layerId: string, index: number) => void;
  /** Shape morph (B8b): snapshot the polygon's current vertices as a path pose at the playhead
   *  (replacing any pose already at that frame). ≥2 poses animate the outline via arc-length morph. */
  addPathPose: (layerId: string) => void;
  removePathPose: (layerId: string, index: number) => void;
  /** Dashed stroke (B8c): set the polygon's dash pattern ([] = solid). Ensures an animatable
   *  dashOffset exists when enabling; the offset itself keyframes via updateLayerProperty/addKeyframe
   *  on `shape.dashOffset`. */
  setShapeDash: (layerId: string, dashArray: number[]) => void;
  /** In-shape Repeater (B8d): create+enable one if absent, else flip its enabled flag. Params keyframe
   *  via updateLayerProperty/addKeyframe on `repeater.<param>` dot-paths. */
  toggleShapeRepeater: (layerId: string) => void;
  toggleLayer3D: (layerId: string) => void;
  /** Enable 3D on every selected layer that supports it (skips camera/group/audio and already-3D
   *  layers), as ONE undo step - so a whole scene can be prepped for a camera in a single click. */
  convertSelectionTo3D: () => void;
  // Effect-stack actions for image, video (B91), adjustment and precomp layers (see core/effects/effectRegistry).
  // `type` is the frozen numeric effect id; upsert sets one param (creating the effect if absent, its other
  // params from `defaults` or else the registry defaults), remove deletes the whole effect.
  setLayerEffectParam: (layerId: string, type: number, paramIndex: number, value: number, defaults?: number[]) => void;
  removeLayerEffect: (layerId: string, type: number) => void;
  // Manage Effects: reorder (stack render order) and enable/disable one effect.
  reorderLayerEffect: (layerId: string, type: number, direction: 'up' | 'down') => void;
  toggleLayerEffect: (layerId: string, type: number) => void;
  /** Replace a layer's whole effect stack (B11a - used to apply a saved effect preset). Undoable. */
  setLayerEffects: (layerId: string, effects: LayerEffect[]) => void;
  setLayerParent: (childId: string, parentId: string | null) => void;
  addKeyframe: (layerId: string, propertyPath: string, frame: number, value: number | [number, number] | [number, number, number, number]) => void;
  /**
   * B46: write a property's keyframes in ONE undo step, each with its own outgoing ease (linear / hold /
   * spring / named / CSS keyword / cubic-bezier quad) - see core/keyframeSpecs.ts. `merge` keeps the
   * property's other keyframes; otherwise the given keys replace them. Also creates the animated
   * override for colour / effect paths ("shape.fillColor", "glow.intensity", "effect.<type>.<i>").
   * Throws on an unknown property or invalid keys (nothing is applied).
   */
  setKeyframes: (layerId: string, propertyPath: string, keyframes: KeyframeSpec[], merge?: boolean) => void;
  /**
   * B53: one camera beat in ONE undo step - at `frame`, move the camera over `durationFrames` (0 = a
   * single key at `frame`) to the target eye `position` [x, y, z?], two-node `pointOfInterest` [x, y, z?],
   * `zoom` (px) and / or one-node `orientation` [rx, ry, rz], with `ease` on the move (core/cameraMove.ts).
   * Returns the keyed property paths. Throws on invalid input (nothing is applied).
   */
  cameraMove: (cameraLayerId: string, frame: number, to: CameraMoveTarget, durationFrames?: number, ease?: KeyframeEaseSpec) => string[];
  /**
   * B53: corner pin - warp the layer onto four comp-px points { topLeft, topRight, bottomRight, bottomLeft }
   * (a convex quad), or null to remove it. Creates static keyframable pins (replacing any pin keys); key
   * them with setKeyframes "cornerPin.topLeft" etc. Shape / text / image / video / precomp layers.
   */
  setCornerPin: (layerId: string, corners: CornerPinCorners | null) => void;
  /**
   * B38: frosted / liquid glass on a shape layer - blur (+ brighten, saturate, rim bend, rim highlight)
   * the composite below inside the shape outline. A partial patch over the current glass (or the
   * defaults); numbers for blur / refraction / highlight / lightAngle set their base value and keep
   * their keyframes (key them with setKeyframes "glass.blur" etc.). null removes the glass.
   */
  setShapeGlass: (layerId: string, glass: ShapeGlassInput | null) => void;
  /**
   * B46: add a shape with explicit geometry and clean defaults (no stroke unless asked), in one undo
   * step. Returns the new layer id and selects it.
   */
  addShapeLayer: (opts: AddShapeOptions) => string;
  /**
   * B62: shape morph in ONE undo step - the layer becomes a path whose outline morphs through the given
   * poses (rounded rect / ellipse / star / polygon / free points, layer-local px), each pose with the
   * ease of its morph to the next (named / CSS keyword / cubic-bezier quad / "hold"). `align` (default
   * true) matches start point + winding between poses so the morph does not twist. Fill, stroke,
   * materials and transform are kept. Throws on bad input (nothing applied).
   */
  setShapeMorph: (layerId: string, poses: MorphPoseSpec[], align?: boolean | 'vertices') => void;
  /** Delete the keyframes at the given (propertyPath, frame) targets (undoable, batched). */
  deleteKeyframes: (layerId: string, targets: KeyframeTarget[]) => void;
  /** Set interpolation (and optional bezier handles) on the given keyframe targets (undoable, batched). */
  setKeyframeInterpolation: (layerId: string, targets: KeyframeTarget[], interpolation: InterpolationType, handleIn?: Vec2, handleOut?: Vec2) => void;
  /** Apply a named ease (overshoot/bounce/elastic/Penner) to the outgoing segment of each target keyframe; `null` clears it. */
  setKeyframeEasing: (layerId: string, targets: KeyframeTarget[], easing: EasingName | null) => void;
  /** Set the SPATIAL interpolation of position keyframes: 'linear' (straight path) or 'auto' (auto-smoothed bezier arc). No-op on non-vec2 properties. */
  setKeyframeSpatialMode: (layerId: string, targets: KeyframeTarget[], mode: 'linear' | 'auto') => void;
  /** Rove the middle keyframes of a vec2 (position) property in time so speed is constant along the whole path. */
  roveKeyframesAcrossTime: (layerId: string, propertyPath: string) => void;
  /** Split a layer's position into independent X/Y curves ('separate dimensions'), or re-couple them; motion-preserving. */
  toggleSeparateDimensions: (layerId: string) => void;
  /** Add or update a keyframe on one axis of a separated position property (axis 0 = X, 1 = Y). */
  addSeparatedKeyframe: (layerId: string, axis: 0 | 1, frame: number, value: number) => void;
  // ── Keyframe transforms (Batch 3) - all undoable, batched, operate on the targets ──
  copyKeyframes: (layerId: string, targets: KeyframeTarget[]) => void;
  pasteKeyframes: (layerId: string, atFrame: number) => void;
  duplicateKeyframes: (layerId: string, targets: KeyframeTarget[]) => void;
  offsetKeyframeTime: (layerId: string, targets: KeyframeTarget[], deltaFrames: number) => void;
  scaleKeyframeTime: (layerId: string, targets: KeyframeTarget[], factor: number) => void;
  moveKeyframesToFrame: (layerId: string, targets: KeyframeTarget[], frame: number) => void;
  alignKeyframes: (layerId: string, targets: KeyframeTarget[], dir: 'prev' | 'next') => void;
  reverseKeyframeValues: (layerId: string, targets: KeyframeTarget[]) => void;
  mirrorKeyframeTime: (layerId: string, targets: KeyframeTarget[], pivotFrame?: number) => void;
  /** The Smoother - round jittery selected keyframe values into a gentle curve (endpoints pinned). */
  smoothKeyframes: (layerId: string, targets: KeyframeTarget[]) => void;
  /** The Wiggler - add seeded organic tremble (±amplitude) to interior selected keyframe values. */
  wiggleKeyframes: (layerId: string, targets: KeyframeTarget[], amplitude: number, seed: number) => void;
  /** Exponential Scale assistant - turn a linear ramp between the selected keyframes into a geometric (perceptually-even) one. */
  exponentialScaleKeyframes: (layerId: string, targets: KeyframeTarget[]) => void;
  /** Enable/disable animated Time Remap on a video layer (seeds an identity source-time curve; motion-preserving). */
  setVideoTimeRemap: (layerId: string, enabled: boolean) => void;
  /**
   * B98: write a video layer's whole Time Remap curve in ONE undo step: `keys` = [{ frame (comp), value (source
   * SECONDS), ease? }] (KeyframeSpec eases), creating the remap property when the clip has none; null removes the
   * remap (the clip goes back to its constant speed). Throws on a non-video layer, an empty list or a bad value.
   */
  setTimeRemapKeys: (layerId: string, keys: KeyframeSpec[] | null) => void;
  /**
   * B98: attach a baked optical-flow slow-motion asset to a video layer (core/flow/flowBake.ts; the resolver then
   * draws it wherever the clip's source position falls inside startFrame..endFrame), or null to remove it. One
   * undo step. Returns false for a missing / non-video layer or an invalid bake.
   */
  setVideoFlowBake: (layerId: string, bake: VideoFlowBake | null) => boolean;
  /**
   * B99: apply a point track in ONE undo step (keys from core/tracking/trackBake.ts buildTrackKeys). With a target
   * layer id the keys go onto its transform.position (and rotation / scale when given); keys of that property
   * inside the tracked range are replaced, keys outside it kept. With null, a new controller is created: an
   * invisible group layer (the "null" to parent other layers to) named `opts.name`, spanning opts.inPoint ..
   * opts.outPoint (default the comp), selected. Returns the id of the layer that received the keys. Throws on a
   * missing target, a target without that transform channel, or an empty track.
   */
  applyPointTrack: (targetLayerId: string | null, keys: PointTrackKeys, opts?: { name?: string; inPoint?: number; outPoint?: number }) => string;
  bakeKeyframes: (layerId: string, targets: KeyframeTarget[]) => void;
  distributeKeyframes: (layerId: string, targets: KeyframeTarget[]) => void;
  setKeyframeTangentMode: (layerId: string, targets: KeyframeTarget[], mode: TangentMode) => void;
  // ── Fades & audio (Batch 5) ──
  /** Add a fade in/out on a property (opacity, volume) via two keyframes (0 ↔ current value). */
  addFade: (layerId: string, propertyPath: string, kind: 'in' | 'out', durationFrames?: number) => void;
  /** Equal-gain crossfade between a clip and an overlapping audio clip (auto-found). Returns false if none overlaps. */
  crossfadeAudioClip: (layerId: string) => boolean;
  /** Multiply an audio layer's volume by a dB amount (clamped 0–2). */
  adjustAudioVolumeDb: (layerId: string, dB: number) => void;
  /** Set an audio layer's volume so its peak hits 0 dBFS (from the cached waveform). */
  normalizeAudioVolume: (layerId: string) => void;
  // Timeline markers (editing aids on the ruler).
  addMarker: (frame: number, opts?: { name?: string; color?: string; endFrame?: number }) => void;
  /** Insert many markers in ONE undoable command (e.g. detected beats). */
  addMarkersAtFrames: (frames: number[], opts?: { namePrefix?: string; color?: string }) => void;
  updateMarker: (id: string, patch: Partial<Omit<Marker, 'id'>>) => void;
  removeMarker: (id: string) => void;
  clearMarkers: () => void;
  // Per-layer timeline label tint. `color === null` clears it.
  setLayerLabelColor: (layerIds: string[], color: string | null) => void;
  // Add an empty, user-created track (persists even while empty).
  addTrack: (type: TrackType, name?: string) => void;
  // Freeze a video clip on the frame under the playhead (toggles off if frozen).
  freezeVideoOnPlayhead: (layerId: string) => void;
  // Reverse a video clip's playback over its comp range (toggle).
  reverseVideoClip: (layerId: string) => void;
  // Time-scale a non-video clip's animation by `factor` (>1 faster), adjusting its outPoint.
  setNonVideoClipSpeed: (layerId: string, factor: number) => void;
  // Bake a layer's transform animation to one linear keyframe per frame.
  bakeLayerAnimation: (layerId: string) => void;
  applyAnimationPreset: (layerId: string, presetId: string) => void;
  applyAnimationPresetBatch: (layerIds: string[], presetId: string, durationSeconds: number, atStart: boolean) => void;
  /** B32 - apply a motion-design principle rig (anticipation / follow-through / squash & stretch /
   *  stagger) to the given layers (or the selection), rewriting keyframes in one undoable command. */
  applyMotionPrinciple: (layerIds: string[], principle: MotionPrinciple, opts?: MotionPrincipleOptions) => void;
  /** Secondary motion: bake `childId`'s position (+ rotation, if the followed layer rotates) so it trails
   *  `parentId`'s animated motion with a spring-damped lag. One undoable command. */
  applySecondaryMotion: (childId: string, parentId: string, opts?: SecondaryMotionParams) => void;
  /** B92 - Impact Shake: bake a decaying, directional recoil shake (position noise + kick, rotation,
   *  optional scale / camera-zoom punch) into ordinary keyframes on top of each layer's existing animation,
   *  from the hit frame `options.startFrame` back to rest. Empty `layerIds` = the selection. One undo step.
   *  Returns what was keyed (null when nothing could be applied). */
  applyImpactShake: (layerIds: string[], options: ImpactShakeOptions) => ImpactShakeResult | null;
  setCompositionSetting: (key: string, value: number) => void;
  /** M14 - resize the composition frame and reflow every top-level layer per its constraints (one undo). */
  setCompositionSize: (width: number, height: number) => void;
  /** M14 - set a layer's reframe pin/scale constraints. */
  setLayerConstraints: (layerId: string, patch: Partial<LayerConstraints>) => void;
  createGroup: () => void;
  ungroupSelection: () => void;

  // Clipboard (copy / paste / duplicate)
  copySelection: () => void;
  pasteClipboard: (inPlace?: boolean) => void;
  duplicateSelection: () => void;
  toggleRandomizeColors: () => void;
  /** M11 - copy the active (or given) layer's appearance bundle into propertiesClipboard. */
  copyLayerProperties: (id?: string) => void;
  /** M11 - apply the copied appearance bundle to the selection (or given ids), one undoable command. */
  pasteLayerProperties: (ids?: string[]) => void;
  /** M13 - swap a layer's media source (image/video/precomp), preserving everything else. */
  replaceLayerSource: (layerId: string, source: ReplaceSource) => void;
  /** M13 - replace a layer's source from the first same-kind layer on the clipboard. */
  replaceSourceFromClipboard: (layerId: string) => void;
  /** M13 - replace a layer's source with an existing imported asset (metadata read from the pool). */
  replaceSourceWithAsset: (layerId: string, assetId: string) => void;

  // Motion path actions
  addMotionPath: (layerId: string) => void;
  removeMotionPath: (pathId: string) => void;
  updateMotionPath: (pathId: string, updates: Partial<import('../core/types').MotionPath>) => void;

  // Procedural loop actions
  addProceduralBinding: (layerId: string, presetName: string) => void;
  removeProceduralBinding: (bindingId: string) => void;
  updateProceduralBinding: (bindingId: string, updates: Partial<import('../core/types').ProceduralBinding>) => void;

  // Anchor edge actions
  addAnchorEdge: (sourceLayerId: string, targetLayerId: string) => void;
  removeAnchorEdge: (edgeId: string) => void;
  updateAnchorEdge: (edgeId: string, updates: Partial<import('../core/types').AnchorEdge>) => void;

  // Physics actions
  addPhysicsBinding: (layerId: string, role: import('../core/types').PhysicsRoleDef) => void;
  removePhysicsBinding: (bindingId: string) => void;
  updatePhysicsBinding: (bindingId: string, updates: Partial<PhysicsBindingDef>) => void;
  updatePhysicsWorld: (updates: Partial<PhysicsWorldDef>) => void;
  bakePhysics: () => Promise<void>;
  physicsBakeStatus: 'idle' | 'baking' | 'done' | 'stale';
  physicsBakeProgress: number;

  // Stagger actions
  addStaggerBinding: (targetLayerIds: string[], config: StaggerBindingDef) => void;
  removeStaggerBinding: (bindingId: string) => void;
  updateStaggerBinding: (bindingId: string, updates: Partial<StaggerBindingDef>) => void;
  applyStaggerOffsets: (bindingId: string, offsets: Map<string, number>) => void;

  // Mask actions
  addMask: (layerId: string, type: MaskType) => void;
  removeMask: (layerId: string, maskId: string) => void;
  updateMaskProperty: (layerId: string, maskId: string, path: string, value: unknown) => void;
  addMaskKeyframe: (layerId: string, maskId: string, propertyPath: string, frame: number, value: number | [number, number]) => void;
  duplicateMask: (layerId: string, maskId: string) => void;
  reorderMask: (layerId: string, maskId: string, direction: 'up' | 'down') => void;
  /** Mask reveal wipe (B10a): keyframe the mask's position+size to iris/wipe the content on over
   *  [startFrame, startFrame+durationFrames], using its current center/size as the revealed state. */
  applyMaskReveal: (layerId: string, maskId: string, kind: MaskRevealKind, startFrame: number, durationFrames: number) => void;
  /** Freeform path mask (B10d-mask) from a pen-drawn composition-space outline (≥3 vertices). The
   *  mask's frame is the outline's bounds; vertices are stored mask-local (core/maskPath.ts). Undoable;
   *  returns the new mask id (null when the layer can't take masks or the outline is too short). */
  addPathMask: (layerId: string, compVertices: PathVertex[]) => string | null;
  /** Apply a partial mask update in one undo step (history-batching aware, like updateMaskProperty, so
   *  live drags coalesce). Keys whose value is `undefined` are removed from the mask. */
  patchMask: (layerId: string, maskId: string, patch: Partial<Mask>, label?: string) => void;

  // Background actions (undoable)
  /** Returns the new layer's id (null when the stack is full), so agents can address it. */
  addBackgroundLayer: () => string | null;
  removeBackgroundLayer: (id: string) => void;
  updateBackgroundLayer: (id: string, updates: Partial<BackgroundLayer>) => void;
  reorderBackgroundLayer: (id: string, direction: 'up' | 'down') => void;

  // Layer reordering (undoable)
  reorderLayers: (sourceIds: string[], targetIndex: number) => void;

  // Track operations
  /**
   * Slide a clip so it starts at `newInPoint`. 'exact' (default, B65): the clip lands on that frame even on a
   * magnetic track (the track turns absolute; on an overlap the clip moves to a new track directly above).
   * 'timeline': the timeline-drag rules (a magnetic track re-packs by order, an overlap refuses the move).
   */
  moveClipInTime: (layerId: string, newInPoint: number, placement?: 'exact' | 'timeline') => void;
  /** B65: set a clip's in / out, source range, speed and direction in one undo step (exact placement). */
  applyClipTiming: (layerId: string, spec: ClipTimingSpec) => (ClipTimingPlan & { trackId: string | null; movedToNewTrack: boolean; unpinnedTrack: boolean; restacked?: boolean }) | null;
  moveClipToTrack: (layerId: string, targetTrackId: string, newInPoint?: number) => void;
  reorderClipToTrackPosition: (layerId: string, targetOrder: number, newInPoint?: number) => void;
  resizeClips: (layerIds: string[], edge: ResizeEdge, delta: number) => void;
  canPlaceOnTrack: (layerId: string, trackId: string, inPoint: number, outPoint: number) => boolean;

  // Premiere-style canonical clip-move action. Single history entry, prunes
  // empty tracks, recomputes timeline duration. The timeline UI uses this
  // for every drag commit; older move-* helpers remain for trim & legacy use.
  commitClipMove: (layerId: string, intent: CommitClipMoveIntent) => void;

  toggleTrackVisibility: (trackId: string) => void;
  toggleTrackMute: (trackId: string) => void;
  toggleTrackSolo: (trackId: string) => void;
  clearTrackSolo: () => void;

  // Toggle CapCut-style gapless compression on a track. Recalculates the
  // gapless layout immediately when enabled; leaves clips in place (now freely
  // positionable) when disabled.
  toggleTrackCompression: (trackId: string) => void;
  /** B65: set a track's magnetism explicitly (true = clips packed gaplessly from frame 0). */
  setTrackCompressed: (trackId: string, compressed: boolean) => void;

  // Trim operations
  trimSplit: (layerId?: string) => void;
  trimLeft: (layerId?: string) => void;
  trimRight: (layerId?: string) => void;
  trimCutUp: (layerId?: string) => void;
  trimCutDown: (layerId?: string) => void;

  // Batch extend operations
  extendToMaxLeft: () => void;
  extendToMaxRight: () => void;

  // Reorder clips in time - ascending = earliest inPoint first (matching layer stack top-to-bottom)
  orderClipsAscending: () => void;
  orderClipsDescending: () => void;

  // Commit a drag as a single undo step (called on drag end)
  commitDrag: (label: string, oldComp: Composition, oldSel: SelectionState) => void;

  // Vector path actions
  createPenPath: (vertices: PathVertex[], closed: boolean) => string;
  setPathVerticesLive: (layerId: string, vertices: PathVertex[], closed?: boolean) => void;
  addPathPoint: (layerId: string, segmentIndex: number, t: number) => void;
  deletePathPoint: (layerId: string, vertexIndex: number) => void;
  setPathVertexType: (layerId: string, vertexIndex: number, type: VertexType) => void;
  /** Set the tangent handle mode (mirrored / angle / independent) on the given vertices. */
  setPathVertexHandleMode: (layerId: string, indices: number[], mode: 'mirrored' | 'angle' | 'independent') => void;
  /** Delete-and-heal an anchor (Shift+Delete): remove it, refitting the neighbours' curve. */
  healDeletePoint: (layerId: string, vertexIndex: number) => void;
  /** Close an open path (Ctrl+J), merging its two endpoints if they coincide. */
  closePath: (layerId: string) => void;
  /** Concatenate two open polygon layers into one (Ctrl+J with two paths selected). */
  concatPathLayers: (layerIdA: string, layerIdB: string) => void;
}

function getDefaultComposition(): Composition {
  return createComposition('Untitled', {
    width: 1920,
    height: 1080,
    frameRate: 30,
    durationFrames: 150,
    backgroundColor: [0.08, 0.09, 0.12, 1],
  });
}

function layerTypeToTrackType(type: Layer['type']): TrackType {
  switch (type) {
    case 'video': return 'video';
    case 'image': return 'image';
    case 'text': return 'text';
    case 'shape': return 'shape';
    case 'group': return 'group';
    case 'audio': return 'audio';
    case 'particle': return 'particle';
    case 'animationItem': return 'animationItem';
    case 'fieldSampled': return 'fieldSampled';
    case 'generativePattern': return 'generativePattern';
    case 'lottieIcon': return 'lottieIcon';
    case 'cloner': return 'cloner';
    case 'precomp': return 'precomp';
    case 'camera': return 'camera';
    case 'adjustment': return 'adjustment';
    case 'scene3d': return 'scene3d';
    default: return 'mixed';
  }
}

function createTrack(name: string, type: TrackType, order: number): Track {
  return { id: uid(), name, type, order, locked: false, visible: true, compressed: type === 'video' };
}

// Deep-clone an AnimatableProperty for an exploded clip. Keyframe frames are
// rigidly shifted by `frameShift` (the stagger cascade); a vec2 `delta` is
// added to both the default value and every keyframe value (the position
// offset that re-seats the clip at its original on-screen spot).
function cloneAnimProperty(
  prop: AnimatableProperty,
  frameShift: number,
  delta?: Vec2,
): AnimatableProperty {
  const offsetVec = (v: number | Vec2): number | Vec2 => {
    if (!Array.isArray(v)) return v;
    return delta ? [v[0] + delta[0], v[1] + delta[1]] : [v[0], v[1]];
  };
  return {
    id: uid(),
    name: prop.name,
    valueType: prop.valueType,
    defaultValue: offsetVec(prop.defaultValue),
    keyframes: prop.keyframes.map((kf) => ({
      frame: kf.frame + frameShift,
      // A colour (vec4) keyframe is copied as-is: only a vec2 takes the position delta.
      value: typeof kf.value === 'number' || kf.value.length === 2 ? offsetVec(kf.value) : cloneValue(kf.value),
      interpolation: kf.interpolation,
      handleIn: [kf.handleIn[0], kf.handleIn[1]] as Vec2,
      handleOut: [kf.handleOut[0], kf.handleOut[1]] as Vec2,
    })),
  };
}

// Build one exploded text clip from the source layer: identical transform and
// style (animation copied verbatim, only time-shifted) with the position
// nudged by (deltaX, deltaY) so glyphs stay exactly where they were.
function cloneTextLayerForExplode(
  source: import('../core/types').TextLayer,
  deltaX: number,
  deltaY: number,
  frameShift: number,
): import('../core/types').TextLayer {
  const t = source.transform;
  const delta: Vec2 = [deltaX, deltaY];
  return {
    id: uid(),
    type: 'text',
    name: source.name,
    parentId: source.parentId,
    trackId: null,
    visible: source.visible,
    locked: false,
    effectsEnabled: source.effectsEnabled,
    motionBlur: source.motionBlur,
    is3D: source.is3D,
    blendMode: source.blendMode,
    transform: {
      position: cloneAnimProperty(t.position, frameShift, delta),
      rotation: cloneAnimProperty(t.rotation, frameShift),
      scale: cloneAnimProperty(t.scale, frameShift),
      anchorPoint: cloneAnimProperty(t.anchorPoint, frameShift),
      opacity: cloneAnimProperty(t.opacity, frameShift),
    },
    content: { spans: source.content.spans.map((s) => ({ text: s.text, style: { ...s.style, color: [...s.style.color] as import('../core/types').Vec4, strokeColor: [...s.style.strokeColor] as import('../core/types').Vec4 } })) },
    layoutConfig: { ...source.layoutConfig, boundingBox: { ...source.layoutConfig.boundingBox } },
    animOverrides: {
      fontSize: cloneAnimProperty(source.animOverrides.fontSize, frameShift),
      letterSpacing: cloneAnimProperty(source.animOverrides.letterSpacing, frameShift),
      lineHeight: cloneAnimProperty(source.animOverrides.lineHeight, frameShift),
      strokeWidth: cloneAnimProperty(source.animOverrides.strokeWidth, frameShift),
    },
    inPoint: source.inPoint + frameShift,
    outPoint: source.outPoint + frameShift,
  };
}

/** Deep-clone a layer with every AnimatableProperty's keyframes removed, so it renders at its
 *  resting/default pose. Used by the animated template build to show a layer BEFORE its keyframes. */
function stripLayerKeyframes(layer: Layer): Layer {
  const clone = JSON.parse(JSON.stringify(layer)) as Layer;
  const walk = (node: unknown) => {
    if (Array.isArray(node)) { for (const v of node) walk(v); return; }
    if (node && typeof node === 'object') {
      const o = node as Record<string, unknown>;
      if (Array.isArray(o.keyframes) && typeof o.valueType === 'string') o.keyframes = [];
      for (const k of Object.keys(o)) walk(o[k]);
    }
  };
  walk(clone);
  return clone;
}

// ── Cinematic-build helpers (used by insertAnimationTemplateAnimated) ────────────────────────────

/** Every keyframe frame across all of a layer's animatable properties (for playhead scrubbing). */
function layerKeyframeFrames(layer: Layer): number[] {
  const frames: number[] = [];
  const walk = (node: unknown) => {
    if (Array.isArray(node)) { for (const v of node) walk(v); return; }
    if (node && typeof node === 'object') {
      const o = node as Record<string, unknown>;
      if (Array.isArray(o.keyframes) && typeof o.valueType === 'string') {
        for (const kf of o.keyframes as { frame?: number }[]) if (typeof kf.frame === 'number') frames.push(kf.frame);
      }
      for (const k of Object.keys(o)) walk(o[k]);
    }
  };
  walk(layer);
  return frames;
}

/** The first transform property (in a sensible priority) that actually carries keyframes - its
 *  dotted path drives which inspector row the agent flies to and rings. Null if none animate. */
function heroPropPath(layer: Layer): string | null {
  const t = layer.transform;
  if (!t) return null;
  const candidates: [string, AnimatableProperty | undefined][] = [
    ['transform.position', t.position],
    ['transform.scale', t.scale],
    ['transform.rotation', t.rotation],
    ['transform.opacity', t.opacity],
  ];
  for (const [path, prop] of candidates) {
    if (prop && prop.keyframes && prop.keyframes.length > 0) return path;
  }
  return null;
}

/** Pick up to `count` "hero" layers (ones whose keyframes we'll place slowly & legibly), spread
 *  evenly across the animated set so the show samples the whole scene rather than the first few. */
function pickHeroLayers(animated: Layer[], count: number): Layer[] {
  const eligible = animated.filter((l) => heroPropPath(l) !== null && layerKeyframeFrames(l).length > 0);
  if (eligible.length <= count) return eligible;
  const out: Layer[] = [];
  for (let i = 0; i < count; i++) out.push(eligible[Math.round((i * (eligible.length - 1)) / (count - 1))]);
  return out;
}

function ensureLayerHasTrack(composition: Composition, layer: Layer): Composition {
  if (layer.trackId) return composition;
  const trackType = layerTypeToTrackType(layer.type);

  // Reuse an existing same-type track when one has open space at this time range AND sits above every
  // clip already visible then (B84: a new layer draws on top, as in After Effects; the old first fit took the
  // top-most free track, which could be under a shot's ground, so late layers rendered behind it). Only
  // when no such track exists is a new top track created.
  const fitId = findStackFit(
    composition.layers,
    composition.tracks,
    { inPoint: layer.inPoint, outPoint: layer.outPoint, excludeLayerId: layer.id, audio: trackType === 'audio' },
    (t) => trackAcceptsLayerType(t.type, layer.type),
  );
  if (fitId) {
    return {
      ...composition,
      layers: composition.layers.map((l) => l.id === layer.id ? { ...l, trackId: fitId } : l),
    };
  }

  // Audio tracks must always be placed below visual tracks
  let order: number;
  if (trackType === 'audio') {
    const maxOrder = composition.tracks.reduce((m, t) => Math.max(m, t.order), -1);
    order = maxOrder + 1;
  } else {
    // New visual clips always go to the TOP - shift all existing tracks down
    const minVisualOrder = composition.tracks
      .filter((t) => t.type !== 'audio')
      .reduce((m, t) => Math.min(m, t.order), 0);
    order = minVisualOrder - 1;
  }

  const track = createTrack(`${layer.type} track`, trackType, order);
  const updatedLayer = { ...layer, trackId: track.id };
  return {
    ...composition,
    tracks: [...composition.tracks, track],
    layers: composition.layers.map((l) => l.id === layer.id ? updatedLayer : l),
  };
}

function clipsOverlap(a: { inPoint: number; outPoint: number }, b: { inPoint: number; outPoint: number }): boolean {
  return a.inPoint < b.outPoint && a.outPoint > b.inPoint;
}

function canPlaceClipOnTrack(
  layers: Layer[],
  trackId: string,
  clipId: string,
  inPoint: number,
  outPoint: number
): boolean {
  const trackClips = layers.filter((l) => l.trackId === trackId && l.id !== clipId);
  for (const clip of trackClips) {
    if (clipsOverlap({ inPoint, outPoint }, { inPoint: clip.inPoint, outPoint: clip.outPoint })) {
      return false;
    }
  }
  return true;
}

// Tracks of these types can host the layer type without coercion.
function trackAcceptsLayerType(trackType: TrackType, layerType: Layer['type']): boolean {
  if (trackType === 'mixed') return true;
  return trackType === layerTypeToTrackType(layerType);
}

// Find the first track of a compatible type with no overlap at the requested
// time range. Visual layers never collapse onto audio tracks (and vice versa)
// because trackAcceptsLayerType keeps audio segregated.
function findFirstFit(
  layers: Layer[],
  tracks: Track[],
  layerType: Layer['type'],
  inPoint: number,
  outPoint: number,
  excludeLayerId: string = ''
): string | null {
  const candidates = [...tracks]
    .filter((t) => trackAcceptsLayerType(t.type, layerType))
    .sort((a, b) => a.order - b.order);
  for (const track of candidates) {
    if (canPlaceClipOnTrack(layers, track.id, excludeLayerId, inPoint, outPoint)) {
      return track.id;
    }
  }
  return null;
}

// Drop tracks that no longer reference any layer and renormalize order indices
// to consecutive integers. Visual tracks keep their relative order before
// audio tracks (audio is always rendered last / lowest, i.e. highest order).
function pruneEmptyTracks(composition: Composition): Composition {
  const usedIds = new Set(composition.layers.map((l) => l.trackId).filter(Boolean) as string[]);
  // Keep tracks that host a clip OR were explicitly created by the user
  // (keepIfEmpty) - an empty manually-added track must not be auto-removed.
  const survivors = composition.tracks.filter((t) => usedIds.has(t.id) || t.keepIfEmpty);

  const visual = survivors
    .filter((t) => t.type !== 'audio')
    .sort((a, b) => a.order - b.order);
  const audio = survivors
    .filter((t) => t.type === 'audio')
    .sort((a, b) => a.order - b.order);

  const ordered = [...visual, ...audio];
  const renumbered = ordered.map((t, i) => (t.order === i ? t : { ...t, order: i }));

  // Bail out without an allocation when nothing changed.
  if (renumbered.length === composition.tracks.length) {
    let identical = true;
    for (let i = 0; i < renumbered.length; i++) {
      if (renumbered[i] !== composition.tracks[i]) { identical = false; break; }
    }
    if (identical) return composition;
  }
  return { ...composition, tracks: renumbered };
}

// Apply both timeline duration recompute and empty-track pruning. Used by
// every layer-mutating action so that downstream state never sees stale
// tracks or stale duration.
function settleComposition(composition: Composition): Composition {
  let settled = recomputeCompositionDuration(reflowCompressedTracks(pruneEmptyTracks(composition)));
  if (settled.proceduralBindings?.length) {
    const layerIds = new Set(settled.layers.map((l) => l.id));
    const cleaned = settled.proceduralBindings.filter((b) => layerIds.has(b.layerId));
    if (cleaned.length !== settled.proceduralBindings.length) {
      settled = { ...settled, proceduralBindings: cleaned };
    }
  }
  if (settled.anchorEdges?.length) {
    const layerIds = new Set(settled.layers.map((l) => l.id));
    const cleaned = settled.anchorEdges.filter(
      (e) => layerIds.has(e.sourceLayerId) && layerIds.has(e.targetLayerId)
    );
    if (cleaned.length !== settled.anchorEdges.length) {
      settled = { ...settled, anchorEdges: cleaned };
    }
  }
  if (settled.physicsBindings?.length) {
    const layerIds = new Set(settled.layers.map((l) => l.id));
    const cleaned = settled.physicsBindings.filter((b) => layerIds.has(b.layerId));
    if (cleaned.length !== settled.physicsBindings.length) {
      settled = { ...settled, physicsBindings: cleaned };
    }
  }
  return settled;
}

type TrimMode = 'split' | 'left' | 'right' | 'cutUp' | 'cutDown';

interface TrimResult {
  newComp: Composition;
  selectId: string;
}

function executeTrim(
  composition: Composition,
  layerId: string,
  playheadFrame: number,
  mode: TrimMode
): TrimResult | null {
  const layer = composition.layers.find((l) => l.id === layerId);
  if (!layer) return null;
  if (playheadFrame <= layer.inPoint || playheadFrame >= layer.outPoint) return null;

  const originalIn = layer.inPoint;
  const originalOut = layer.outPoint;

  if (mode === 'left') {
    // Trimming the HEAD must advance the media start by the same delta, or the clip just slides
    // earlier and keeps replaying source-0 (the "left trim loses the tail / doesn't cut the head" bug).
    // Mirrors the split compensation below and resolveVideoLayer's (inPoint - startOffset) mapping.
    const trimDelta = playheadFrame - originalIn;
    const newLayers = composition.layers.map((l) => {
      if (l.id !== layerId) return l;
      const updated = { ...l, inPoint: playheadFrame } as Layer;
      if (updated.type === 'video') updated.video = { ...updated.video, startOffset: Math.max(0, updated.video.startOffset + trimDelta) };
      else if (updated.type === 'audio') updated.audio = { ...updated.audio, startOffset: Math.max(0, updated.audio.startOffset + trimDelta) };
      return updated;
    });
    return { newComp: { ...composition, layers: newLayers }, selectId: layerId };
  }

  if (mode === 'right') {
    const newLayers = composition.layers.map((l) =>
      l.id === layerId ? { ...l, outPoint: playheadFrame } : l
    );
    return { newComp: { ...composition, layers: newLayers }, selectId: layerId };
  }

  // split, cutUp, cutDown all create two clips
  const clipA = { ...layer, outPoint: playheadFrame };
  const clipB: Layer = { ...JSON.parse(JSON.stringify(layer)), id: uid(), inPoint: playheadFrame, outPoint: originalOut };

  // The two halves together must render exactly what the original did. For
  // media clips, source time 0 aligns with (inPoint - startOffset), so pushing
  // clipB's inPoint forward to the playhead requires the same push on its
  // startOffset - otherwise the right-hand half replays the source from the
  // original clip's start. Comp frames, matching resolveVideoLayer/stripSilence.
  const splitDelta = playheadFrame - originalIn;
  if (clipB.type === 'video') {
    clipB.video.startOffset += splitDelta;
  } else if (clipB.type === 'audio') {
    clipB.audio.startOffset += splitDelta;
  }

  let newTracks = composition.tracks;

  if (mode === 'cutUp') {
    const sortedTracks = [...composition.tracks].sort((a, b) => a.order - b.order);
    const currentTrackIdx = sortedTracks.findIndex((t) => t.id === layer.trackId);
    let targetTrack: Track | null = null;
    for (let i = currentTrackIdx - 1; i >= 0; i--) {
      if (canPlaceClipOnTrack(composition.layers, sortedTracks[i].id, '', playheadFrame, originalOut)) {
        targetTrack = sortedTracks[i];
        break;
      }
    }
    if (!targetTrack) {
      const minOrder = sortedTracks.length > 0 ? sortedTracks[0].order : 0;
      targetTrack = createTrack(`${layer.type} track`, layerTypeToTrackType(layer.type), minOrder - 1);
      newTracks = [...composition.tracks, targetTrack];
    }
    clipB.trackId = targetTrack.id;
  } else if (mode === 'cutDown') {
    const sortedTracks = [...composition.tracks].sort((a, b) => a.order - b.order);
    const currentTrackIdx = sortedTracks.findIndex((t) => t.id === layer.trackId);
    let targetTrack: Track | null = null;
    for (let i = currentTrackIdx + 1; i < sortedTracks.length; i++) {
      if (canPlaceClipOnTrack(composition.layers, sortedTracks[i].id, '', playheadFrame, originalOut)) {
        targetTrack = sortedTracks[i];
        break;
      }
    }
    if (!targetTrack) {
      const maxOrder = sortedTracks.length > 0 ? sortedTracks[sortedTracks.length - 1].order : 0;
      targetTrack = createTrack(`${layer.type} track`, layerTypeToTrackType(layer.type), maxOrder + 1);
      newTracks = [...composition.tracks, targetTrack];
    }
    clipB.trackId = targetTrack.id;
  }

  const newLayers = composition.layers.map((l) => l.id === layerId ? clipA : l);
  newLayers.push(clipB);
  return { newComp: { ...composition, tracks: newTracks, layers: newLayers }, selectId: clipA.id };
}

function exec(cmd: Command) {
  useHistoryStore.getState().execute(cmd);
}

/** B100: what editor.addScene3DDepthPlane accepts. */
export interface Scene3DDepthPlaneSpec {
  /** The baked depth grid (core/scene3d/depthPlane.ts encodeDepthGrid; agent.addDepthPlane bakes it from a model). */
  grid: Scene3DDepthGrid;
  /** Picture aspect (width / height); default the source layer's. */
  aspect?: number;
  /** The image / video layer the picture comes from: default texture, timing of a new scene layer, placement. */
  sourceLayerId?: string;
  /** The picture (default from sourceLayerId: a video layer's frames, an image layer's asset); null = untextured. */
  texture?: Scene3DTexture | null;
  depthAssetId?: string;
  depthScale?: number;
  edge?: Scene3DDepthEdge;
  edgeThreshold?: number;
  /** 'source' (default with a sourceLayerId): where the source layer sits in the frame; 'frame': fit inside the view. */
  fit?: 'source' | 'frame';
  /** Comp frame the camera + source placement are read at (default the source layer's / scene layer's in-point). */
  frame?: number;
  /** Hide the source layer (opacity 0, so a clip keeps its sound; the eye switch when its opacity is keyed). Its
   *  frames still feed a video picture. */
  hideSource?: boolean;
  id?: string;
  /** Node name (and the new scene layer's name). */
  name?: string;
}

/** B96: what editor.addScene3DText / updateScene3DText accept. */
export interface Scene3DTextSpec extends Omit<Scene3DNodeSpec, 'mesh'> {
  text?: string;
  /** A bundled font family (default Bebas Neue). */
  font?: string;
  weight?: number;
  /** Em size, scene units (default 1). */
  size?: number;
  depth?: number;
  chamfer?: number;
}

/** B96: the plain node fields of a 3D text spec (everything but the text / font / mesh params). */
function scene3dTextNodeFields(s: Scene3DTextSpec): Scene3DNodeSpec {
  const out: Scene3DNodeSpec = {};
  if (s.id !== undefined) out.id = s.id;
  if (s.name !== undefined) out.name = s.name;
  if (s.parentId !== undefined) out.parentId = s.parentId;
  if (s.material !== undefined) out.material = s.material;
  if (s.position !== undefined) out.position = s.position;
  if (s.rotation !== undefined) out.rotation = s.rotation;
  if (s.scale !== undefined) out.scale = s.scale;
  if (s.visible !== undefined) out.visible = s.visible;
  return out;
}

/** B96: bake text outlines from a bundled font into a text3d mesh source (async: the font loads). */
async function bakeScene3DText(text: string, font: string, weight: number, size: number, depth: number, chamfer: number): Promise<Record<string, unknown>> {
  if (typeof text !== 'string' || !text.trim()) throw new Error('text must be a non-empty string');
  if (text.length > SCENE3D_TEXT_MAX_CHARS) throw new Error(`text takes at most ${SCENE3D_TEXT_MAX_CHARS} characters`);
  if (!canOutlineFont(font)) throw new Error(`3D text needs a bundled font with outlines: "${font}" is not one (try "Bebas Neue", "Oswald", "Inter", "Montserrat")`);
  const glyphs = await outlineText({ text, fontFamily: font, fontWeight: weight, fontSize: TEXT3D_FONT_PX, lineHeight: 1.1, letterSpacing: 0, textAlign: 'center' });
  if (!glyphs) throw new Error(`the font "${font}" could not be loaded for 3D text`);
  const { shapes } = text3dShapesFromGlyphs(glyphs, size);
  if (shapes.length === 0) throw new Error('the text has no visible glyphs to extrude');
  return { kind: 'text3d', text, font, weight, size, depth, chamfer, shapes };
}

/** B100: a material texture naming a video layer must name a video layer of the active composition. */
function checkScene3DTextureLayer(tex: unknown): void {
  if (!tex || typeof tex !== 'object' || (tex as { kind?: unknown }).kind !== 'video') return;
  const id = (tex as { layerId?: unknown }).layerId;
  const l = useEditorStore.getState().composition.layers.find((x) => x.id === id);
  if (!l || l.type !== 'video') throw new Error(`texture layer "${String(id)}" is not a video layer of this composition`);
}

/** B94: run a pure Scene3D edit on one scene3d layer as a single undoable command. `fn` throws on a bad request
 *  (nothing is committed then). */
function commitScene3D(layerId: string, label: string, fn: (scene: Scene3D, layer: Scene3DLayer) => Scene3D): void {
  const { composition } = useEditorStore.getState();
  const layer = composition.layers.find((l) => l.id === layerId);
  if (!layer) throw new Error(`no layer with id "${layerId}"`);
  if (layer.type !== 'scene3d') throw new Error(`layer "${layerId}" is a ${layer.type} layer, not a 3D scene (editor.addScene3DLayer returns one)`);
  const scene = fn(layer.scene3d, layer);
  const oldComp = composition;
  const newComp = { ...composition, layers: composition.layers.map((l) => (l.id === layerId ? ({ ...layer, scene3d: scene } as Layer) : l)) };
  exec({
    label,
    execute: () => { useEditorStore.setState({ composition: newComp }); },
    undo: () => { useEditorStore.setState({ composition: oldComp }); },
  });
}

// ─── Clipboard / duplication helpers ───

function isAnimatableProperty(o: Record<string, unknown>): boolean {
  return typeof o.id === 'string' && Array.isArray(o.keyframes) && typeof o.valueType === 'string';
}

// Walk a cloned layer and, for every AnimatableProperty, assign a fresh id so a
// pasted copy never shares property/keyframe identity with its source. When
// `bakeFrame` is provided, keyframes are collapsed to their evaluated value at
// that frame (used for canvas copies: "current settings, without keyframes").
function processAnimatables(node: unknown, bakeFrame: number | null): void {
  if (Array.isArray(node)) {
    for (const item of node) processAnimatables(item, bakeFrame);
    return;
  }
  if (!node || typeof node !== 'object') return;
  const o = node as Record<string, unknown>;
  if (isAnimatableProperty(o)) {
    const prop = o as unknown as AnimatableProperty;
    prop.id = uid();
    if (bakeFrame !== null && prop.keyframes.length > 0) {
      prop.defaultValue =
        prop.valueType === 'vec2' ? evaluateVec2(prop, bakeFrame) : evaluateNumber(prop, bakeFrame);
      prop.keyframes = [];
    }
  }
  for (const key of Object.keys(o)) processAnimatables(o[key], bakeFrame);
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const k = (n: number) => (n + h * 12) % 12;
  const a = s * Math.min(l, 1 - l);
  const f = (n: number) => l - a * Math.max(-1, Math.min(k(n) - 3, Math.min(9 - k(n), 1)));
  return [f(0), f(8), f(4)];
}

function randomFillColor(): [number, number, number, number] {
  const [r, g, b] = hslToRgb(Math.random(), 0.65, 0.55);
  return [r, g, b, 1];
}

function applyRandomFill(layer: Layer): void {
  if (layer.type === 'shape') {
    layer.shape.fillColor = randomFillColor();
  } else if (layer.type === 'text') {
    if (layer.content.spans.length > 0) {
      layer.content.spans[0].style.color = randomFillColor();
    }
  }
}

function offsetLayerPosition(layer: Layer, dx: number, dy: number): void {
  const pos = layer.transform.position;
  const dv = pos.defaultValue as Vec2;
  pos.defaultValue = [dv[0] + dx, dv[1] + dy];
  if (pos.keyframes.length > 0) {
    pos.keyframes = pos.keyframes.map((k) => {
      const v = k.value as Vec2;
      return { ...k, value: [v[0] + dx, v[1] + dy] as Vec2 };
    });
  }
}

/** Add `dRot` degrees to a layer's rotation (base + keyframes) - for the rotation
 *  component of a power-duplicate (spin-stepping about each object's own centre). */
function offsetLayerRotation(layer: Layer, dRot: number): void {
  if (dRot === 0) return;
  const rot = layer.transform.rotation;
  rot.defaultValue = (rot.defaultValue as number) + dRot;
  if (rot.keyframes.length > 0) {
    rot.keyframes = rot.keyframes.map((k) => ({ ...k, value: (k.value as number) + dRot }));
  }
}

// Turn a copied source layer into a ready-to-insert clone: deep copy, fresh
// ids, optional keyframe baking, a visible offset, a "copy" suffix, and an
// optional randomized fill.
function instantiatePastedLayer(
  source: Layer,
  opts: { bakeFrame: number | null; randomize: boolean; offset?: number },
): Layer {
  const clone = JSON.parse(JSON.stringify(source)) as Layer;
  clone.id = uid();
  clone.parentId = null;
  clone.trackId = null;
  clone.name = `${clone.name} copy`;
  processAnimatables(clone, opts.bakeFrame);
  const off = opts.offset ?? 20;
  if (off !== 0) offsetLayerPosition(clone, off, off);
  if (opts.randomize) applyRandomFill(clone);
  return clone;
}

let autoBakeTimer: ReturnType<typeof setTimeout> | null = null;
function scheduleAutoBake() {
  if (autoBakeTimer) clearTimeout(autoBakeTimer);
  autoBakeTimer = setTimeout(() => {
    autoBakeTimer = null;
    const store = useEditorStore.getState();
    if (store.physicsBakeStatus !== 'baking') {
      store.bakePhysics().catch(() => {});
    }
  }, 300);
}

const _initialRoot = getDefaultComposition();

export const useEditorStore = create<EditorState>((set, get) => ({
  composition: _initialRoot,
  compositions: { [_initialRoot.id]: _initialRoot },
  styles: {},
  rootCompositionId: _initialRoot.id,
  activeCompositionId: _initialRoot.id,
  navStack: [_initialRoot.id],
  scenes: [_initialRoot.id],
  currentFrame: 0,
  isPlaying: false,
  selection: { selectedIds: [], activeId: null, selectedKeyframes: [], selectedCurvePoints: [] },
  hoveredLayerId: null,
  renamingLayerId: null,
  selectionSource: 'canvas',
  clipboard: null,
  propertiesClipboard: null,
  activeGroupId: null,
  randomizeColors: false,
  lastTransform: null,
  physicsBakeStatus: 'idle',
  physicsBakeProgress: 0,

  _setComposition: (comp) => set({ composition: settleComposition(comp) }),
  _setSelection: (sel) => set({ selection: sel, lastTransform: null }),
  setLastTransform: (d) => set({ lastTransform: d }),

  setCurrentFrame: (frame) => set({ currentFrame: frame }),
  setPlaying: (playing) => set({ isPlaying: playing }),

  selectLayer: (id, additive = false, source) => {
    if (source) set({ selectionSource: source });
    if (id === null) {
      set({ selection: { selectedIds: [], activeId: null, selectedKeyframes: [], selectedCurvePoints: [] } });
      return;
    }
    const { selection } = get();
    if (additive) {
      const alreadySelected = selection.selectedIds.includes(id);
      if (alreadySelected) {
        const newIds = selection.selectedIds.filter((sid) => sid !== id);
        set({ selection: { ...selection, selectedIds: newIds, activeId: newIds.length > 0 ? newIds[newIds.length - 1] : null } });
      } else {
        set({ selection: { ...selection, selectedIds: [...selection.selectedIds, id], activeId: id } });
      }
    } else {
      set({ selection: { selectedIds: [id], activeId: id, selectedKeyframes: [], selectedCurvePoints: [] } });
    }
  },

  selectKeyframes: (ids, additive = false) => {
    const { selection } = get();
    if (additive) {
      const combined = new Set([...selection.selectedKeyframes, ...ids]);
      set({ selection: { ...selection, selectedKeyframes: [...combined] } });
    } else {
      set({ selection: { ...selection, selectedKeyframes: ids } });
    }
  },

  selectCurvePoints: (ids, additive = false) => {
    const { selection } = get();
    if (additive) {
      const combined = new Set([...selection.selectedCurvePoints, ...ids]);
      set({ selection: { ...selection, selectedCurvePoints: [...combined] } });
    } else {
      set({ selection: { ...selection, selectedCurvePoints: ids } });
    }
  },

  deselectAll: () => set({ selection: { selectedIds: [], activeId: null, selectedKeyframes: [], selectedCurvePoints: [] }, activeGroupId: null }),

  selectAllLayers: () => {
    const { composition } = get();
    const ids = composition.layers.filter((l) => !l.locked).map((l) => l.id);
    set({ selection: { selectedIds: ids, activeId: ids.length ? ids[ids.length - 1] : null, selectedKeyframes: [], selectedCurvePoints: [] } });
  },

  selectAllWithSame: (attr) => {
    const { composition, selection } = get();
    const refId = selection.activeId ?? selection.selectedIds[0];
    if (!refId) return;
    const ids = selectSameLayers(composition.layers, refId, attr);
    if (ids.length === 0) return;
    // Non-undoable selection change; reset the power-duplicate step (Figma resets on select).
    set({ selection: { selectedIds: ids, activeId: refId, selectedKeyframes: [], selectedCurvePoints: [] }, lastTransform: null });
  },

  _setActiveGroup: (id) => set({ activeGroupId: id }),

  enterGroupIsolation: (groupId) => {
    const { composition } = get();
    const grp = composition.layers.find((l) => l.id === groupId);
    if (!grp || grp.type !== 'group') return;
    const firstChild = composition.layers.find((l) => l.parentId === groupId);
    set({
      activeGroupId: groupId,
      selection: { selectedIds: firstChild ? [firstChild.id] : [], activeId: firstChild?.id ?? null, selectedKeyframes: [], selectedCurvePoints: [] },
      lastTransform: null,
    });
  },

  exitGroupIsolation: () => {
    const { activeGroupId } = get();
    if (!activeGroupId) return;
    // Pop back to selecting the group we were editing.
    set({ activeGroupId: null, selection: { selectedIds: [activeGroupId], activeId: activeGroupId, selectedKeyframes: [], selectedCurvePoints: [] } });
  },

  cutSelection: () => {
    const { selection } = get();
    const ids = selection.selectedIds.length > 0 ? selection.selectedIds : (selection.activeId ? [selection.activeId] : []);
    if (ids.length === 0) return;
    get().copySelection();     // fills the clipboard (non-undoable)
    get().removeLayers(ids);   // the delete provides the single undo step
  },

  nudgeSelection: (dx, dy) => {
    if (dx === 0 && dy === 0) return;
    const { composition, selection } = get();
    const ids = selection.selectedIds.length > 0 ? selection.selectedIds : (selection.activeId ? [selection.activeId] : []);
    if (ids.length === 0) return;
    const oldComp = composition;
    const frame = useTimelineStore.getState().currentFrame;
    const idSet = new Set(ids);
    let changed = false;
    // Add the delta to the base position and to any keyframe at the current frame,
    // mirroring applyAlignResults (so a nudge works on static and animated layers).
    const newLayers = composition.layers.map((l) => {
      if (!idSet.has(l.id) || !('transform' in l) || !l.transform) return l;
      changed = true;
      const pos = l.transform.position;
      const base = pos.defaultValue as [number, number];
      return {
        ...l,
        transform: {
          ...l.transform,
          position: {
            ...pos,
            defaultValue: [base[0] + dx, base[1] + dy] as [number, number],
            keyframes: pos.keyframes.length > 0
              ? pos.keyframes.map((kf) => (kf.frame === frame
                  ? { ...kf, value: [(kf.value as [number, number])[0] + dx, (kf.value as [number, number])[1] + dy] as [number, number] }
                  : kf))
              : [],
          },
        },
      } as Layer;
    });
    if (!changed) return;
    // Remember the nudge so Ctrl+D repeats it into an evenly-stepped array.
    const oldLast = get().lastTransform;
    const step = { dx, dy, dRot: 0 };
    exec({
      label: 'Nudge',
      execute: () => set({ composition: { ...composition, layers: newLayers }, lastTransform: step }),
      undo: () => set({ composition: oldComp, lastTransform: oldLast }),
    });
  },

  setHoveredLayer: (id) => set({ hoveredLayerId: id }),
  startRenameLayer: (id) => set({ renamingLayerId: id }),
  finishRenameLayer: () => set({ renamingLayerId: null }),

  renameLayer: (id, name) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === id);
    if (!layer || layer.name === name) { set({ renamingLayerId: null }); return; }
    const oldComp = composition;
    const newLayers = composition.layers.map((l) => l.id === id ? { ...l, name } as Layer : l);
    const newComp = { ...composition, layers: newLayers };
    exec({
      label: 'Rename Layer',
      execute: () => { set({ composition: newComp, renamingLayerId: null }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  renameLayers: (ids, pattern) => {
    const { composition } = get();
    // Number by document (z-order) order - Figma-style - not click order.
    const ordered = composition.layers.filter((l) => ids.includes(l.id));
    if (ordered.length === 0) return;
    const { results } = computeBatchNames(ordered.map((l) => ({ id: l.id, name: l.name, type: l.type })), pattern);
    const nameById = new Map(results.map((r) => [r.id, r.name]));
    const oldComp = composition;
    const newLayers = composition.layers.map((l) => (nameById.has(l.id) ? ({ ...l, name: nameById.get(l.id)! } as Layer) : l));
    const newComp = { ...composition, layers: newLayers };
    exec({
      label: 'Rename Layers',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  // ─── M21 shared/linked color styles ───
  createColorStyle: (color, name) => {
    const id = uid();
    const style: SharedStyle = { id, name: name || `Color ${Object.keys(get().styles).length + 1}`, type: 'color', value: { kind: 'color', color: [...color] as Vec4 } };
    const oldStyles = get().styles;
    exec({
      label: 'Create Style',
      execute: () => { set({ styles: { ...get().styles, [id]: style } }); },
      undo: () => { set({ styles: oldStyles }); },
    });
    return id;
  },

  // Edit the definition - every linked referent updates for free (resolve reads through it).
  updateStyleColor: (id, color) => {
    const cur = get().styles[id];
    if (!cur || cur.value.kind !== 'color') return;
    const oldStyles = get().styles;
    const next: SharedStyle = { ...cur, value: { kind: 'color', color: [...color] as Vec4 } };
    exec({
      label: 'Edit Style',
      execute: () => { set({ styles: { ...get().styles, [id]: next } }); },
      undo: () => { set({ styles: oldStyles }); },
    });
  },

  renameStyle: (id, name) => {
    const cur = get().styles[id];
    if (!cur || cur.name === name) return;
    const oldStyles = get().styles;
    exec({
      label: 'Rename Style',
      execute: () => { set({ styles: { ...get().styles, [id]: { ...get().styles[id], name } } }); },
      undo: () => { set({ styles: oldStyles }); },
    });
  },

  linkLayerColorStyle: (layerId, slot, styleId) => {
    const { composition } = get();
    const field = slot === 'fill' ? 'fillStyleId' : 'strokeStyleId';
    const oldComp = composition;
    const layers = composition.layers.map((l) => (l.id === layerId && (l.type === 'shape' || l.type === 'text') ? ({ ...l, [field]: styleId } as Layer) : l));
    const newComp = { ...composition, layers };
    exec({
      label: 'Link Style',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  detachLayerColorStyle: (layerId, slot) => {
    const { composition, styles } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer || (layer.type !== 'shape' && layer.type !== 'text')) return;
    const field = slot === 'fill' ? 'fillStyleId' : 'strokeStyleId';
    const styleId = (layer as { fillStyleId?: string; strokeStyleId?: string })[field];
    const raw = layerRawColor(layer, slot);
    if (!raw) return;
    const baked = detachStyleValue(styleId, raw, (id) => styles[id]);
    const oldComp = composition;
    const layers = composition.layers.map((l) => (l.id === layerId ? bakeColor({ ...l, [field]: undefined } as Layer, slot, baked) : l));
    const newComp = { ...composition, layers };
    exec({
      label: 'Detach Style',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  deleteStyle: (id) => {
    const { styles } = get();
    const style = styles[id];
    if (!style) return;
    const oldStyles = styles;
    const { [id]: _removed, ...rest } = styles;
    void _removed;
    // Bake the style's value into every referent across the live comp + registry, clearing the ref.
    const bakeInComp = (comp: Composition): Composition => {
      let touched = false;
      const layers = comp.layers.map((l) => {
        const rec = l as { fillStyleId?: string; strokeStyleId?: string };
        let nl = l;
        for (const slot of ['fill', 'stroke'] as const) {
          const field = slot === 'fill' ? 'fillStyleId' : 'strokeStyleId';
          if (rec[field] === id) {
            const raw = layerRawColor(nl, slot);
            if (raw) { nl = bakeColor({ ...nl, [field]: undefined } as Layer, slot, style.value.kind === 'color' ? style.value.color : raw); touched = true; }
          }
        }
        return nl;
      });
      return touched ? { ...comp, layers } : comp;
    };
    const oldComp = get().composition;
    const oldCompositions = get().compositions;
    const newComp = bakeInComp(oldComp);
    const newCompositions: Record<string, Composition> = {};
    for (const [cid, c] of Object.entries(oldCompositions)) newCompositions[cid] = bakeInComp(c);
    exec({
      label: 'Delete Style',
      execute: () => { set({ styles: rest, composition: newComp, compositions: newCompositions }); },
      undo: () => { set({ styles: oldStyles, composition: oldComp, compositions: oldCompositions }); },
    });
  },

  resetTransformPosition: (id) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === id);
    if (!layer) return;
    const oldComp = composition;
    const newLayers = composition.layers.map((l) => {
      if (l.id !== id) return l;
      const pos = { ...l.transform.position, defaultValue: [0, 0] as Vec2 };
      return { ...l, transform: { ...l.transform, position: pos } } as Layer;
    });
    const newComp = { ...composition, layers: newLayers };
    exec({
      label: 'Reset Position',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  resetTransformScale: (id) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === id);
    if (!layer) return;
    const oldComp = composition;
    const newLayers = composition.layers.map((l) => {
      if (l.id !== id) return l;
      const scale = { ...l.transform.scale, defaultValue: [1, 1] as Vec2 };
      return { ...l, transform: { ...l.transform, scale } } as Layer;
    });
    const newComp = { ...composition, layers: newLayers };
    exec({
      label: 'Reset Scale',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  resetTransformRotation: (id) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === id);
    if (!layer) return;
    const oldComp = composition;
    const newLayers = composition.layers.map((l) => {
      if (l.id !== id) return l;
      const rotation = { ...l.transform.rotation, defaultValue: 0 };
      return { ...l, transform: { ...l.transform, rotation } } as Layer;
    });
    const newComp = { ...composition, layers: newLayers };
    exec({
      label: 'Reset Rotation',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  resetTransformAll: (id) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === id);
    if (!layer) return;
    const oldComp = composition;
    const newLayers = composition.layers.map((l) => {
      if (l.id !== id) return l;
      const position = { ...l.transform.position, defaultValue: [0, 0] as Vec2 };
      const scale = { ...l.transform.scale, defaultValue: [1, 1] as Vec2 };
      const rotation = { ...l.transform.rotation, defaultValue: 0 };
      return { ...l, transform: { ...l.transform, position, scale, rotation } } as Layer;
    });
    const newComp = { ...composition, layers: newLayers };
    exec({
      label: 'Reset All Transforms',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  // Move a layer's anchor point (pivot) to `anchor` (unscaled, centre-relative layer px) WITHOUT
  // moving the rendered content: `position` is compensated so the same pixels stay put (the AE
  // "pan behind" / centre-anchor behaviour). Afterwards rotation and scale pivot about the new
  // point. One undoable command; keyframe-aware on both properties (upserts at `frame` when keyed).
  setLayerAnchor: (id, anchor, frame) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === id);
    if (!layer) return;
    const scale = evaluateVec2(layer.transform.scale, frame);
    const rot = evaluateNumber(layer.transform.rotation, frame);
    const pos = evaluateVec2(layer.transform.position, frame);
    const oldAnchor = evaluateVec2(layer.transform.anchorPoint, frame);
    const newPos = compensatePosition([pos[0], pos[1]], oldAnchor, anchor, scale[0], scale[1], rot);
    const setAt = (prop: AnimatableProperty, value: number | Vec2): AnimatableProperty => {
      if (prop.keyframes.length > 0 && !prop.separated) {
        const has = prop.keyframes.some((k) => k.frame === frame);
        const keyframes = has
          ? prop.keyframes.map((k) => (k.frame === frame ? { ...k, value } : k))
          : [...prop.keyframes, createKeyframe(frame, value)].sort((a, b) => a.frame - b.frame);
        return { ...prop, keyframes };
      }
      return { ...prop, defaultValue: value };
    };
    const oldComp = composition;
    const newLayers = composition.layers.map((l) => {
      if (l.id !== id) return l;
      return {
        ...l,
        transform: {
          ...l.transform,
          anchorPoint: setAt(l.transform.anchorPoint, [anchor[0], anchor[1]] as Vec2),
          position: setAt(l.transform.position, newPos),
        },
      } as Layer;
    });
    const newComp = { ...composition, layers: newLayers };
    exec({
      label: 'Set Anchor Point',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  loadComposition: (comp) => {
    useHistoryStore.getState().clear();
    let migrated = { ...comp, tracks: comp.tracks ?? [] };
    // Migrate legacy compositions: assign tracks to trackless layers
    for (const layer of migrated.layers) {
      if (!layer.trackId) {
        migrated = ensureLayerHasTrack(migrated, layer);
      }
    }
    migrated = settleComposition(migrated);
    set({
      composition: migrated,
      compositions: { [migrated.id]: migrated },
      rootCompositionId: migrated.id,
      activeCompositionId: migrated.id,
      navStack: [migrated.id],
      scenes: [migrated.id],
      currentFrame: 0,
      isPlaying: false,
      selection: { selectedIds: [], activeId: null, selectedKeyframes: [], selectedCurvePoints: [] },
      hoveredLayerId: null,
      renamingLayerId: null,
    });
  },

  getComposition: (id) => {
    const { activeCompositionId, composition, compositions } = get();
    return id === activeCompositionId ? composition : compositions[id];
  },

  enterPrecomp: (compositionId) => {
    const { composition, compositions, activeCompositionId, navStack } = get();
    if (compositionId === activeCompositionId) return;
    const target = compositions[compositionId];
    if (!target) return;
    set({
      // Fold the live active comp back into the registry, then swap.
      compositions: { ...compositions, [activeCompositionId]: composition },
      composition: target,
      activeCompositionId: compositionId,
      navStack: [...navStack, compositionId],
      currentFrame: 0,
      selection: { selectedIds: [], activeId: null, selectedKeyframes: [], selectedCurvePoints: [] },
      activeGroupId: null,
    });
  },

  exitPrecomp: () => {
    const { navStack } = get();
    if (navStack.length <= 1) return;
    get().navigateToComposition(navStack.length - 2);
  },

  navigateToComposition: (index) => {
    const { composition, compositions, activeCompositionId, navStack } = get();
    if (index < 0 || index >= navStack.length) return;
    const targetId = navStack[index];
    if (targetId === activeCompositionId) return;
    const folded = { ...compositions, [activeCompositionId]: composition };
    const target = folded[targetId];
    if (!target) return;
    set({
      compositions: folded,
      composition: target,
      activeCompositionId: targetId,
      navStack: navStack.slice(0, index + 1),
      currentFrame: 0,
      selection: { selectedIds: [], activeId: null, selectedKeyframes: [], selectedCurvePoints: [] },
      activeGroupId: null,
    });
  },

  precomposeSelection: () => {
    const { composition, compositions, selection } = get();
    const built = buildPrecompose(composition, selection.selectedIds, `Precomp ${Object.keys(compositions).length}`);
    if (!built) return;
    const oldComp = composition;
    const oldSel = selection;
    const oldRegistry = compositions;
    // Give the sub-comp's layers tracks + settle both comps (reuse store helpers).
    let sub = built.subComposition;
    for (const l of built.subComposition.layers) sub = ensureLayerHasTrack(sub, l);
    sub = settleComposition(sub);
    const newComp = settleComposition(ensureLayerHasTrack({ ...composition, layers: built.parentLayers }, built.precompLayer));
    const newRegistry = { ...compositions, [sub.id]: sub };
    const newSel: SelectionState = sel([built.precompLayer.id], built.precompLayer.id);
    exec({
      label: 'Precompose',
      execute: () => { set({ composition: newComp, compositions: newRegistry, selection: newSel }); },
      undo: () => { set({ composition: oldComp, compositions: oldRegistry, selection: oldSel }); },
    });
  },

  renameComposition: (id, name) => {
    const { composition, compositions, activeCompositionId } = get();
    const isActive = id === activeCompositionId;
    const current = isActive ? composition : compositions[id];
    if (!current) return;
    const oldComp = composition;
    const oldRegistry = compositions;
    const renamed = { ...current, name };
    const newComp = isActive ? renamed : composition;
    const newRegistry = { ...compositions, [id]: renamed };
    exec({
      label: 'Rename Composition',
      execute: () => { set({ composition: newComp, compositions: newRegistry }); },
      undo: () => { set({ composition: oldComp, compositions: oldRegistry }); },
    });
  },

  createScene: (name) => {
    const { composition, compositions, activeCompositionId, scenes } = get();
    const newComp = createComposition(name || `Scene ${scenes.length + 1}`, { ...composition.settings });
    useHistoryStore.getState().clear();
    set({
      compositions: { ...compositions, [activeCompositionId]: composition, [newComp.id]: newComp },
      scenes: [...scenes, newComp.id],
      composition: newComp,
      activeCompositionId: newComp.id,
      navStack: [newComp.id],
      currentFrame: 0,
      isPlaying: false,
      selection: { selectedIds: [], activeId: null, selectedKeyframes: [], selectedCurvePoints: [] },
    });
  },

  duplicateScene: (id) => {
    const { composition, compositions, activeCompositionId, scenes } = get();
    if (!scenes.includes(id)) return;
    const source = id === activeCompositionId ? composition : compositions[id];
    if (!source) return;
    // Deep clone with a fresh composition id. Layer ids are kept - they're scoped
    // per composition, so duplicates across scenes never collide. Referenced
    // precomps are intentionally SHARED (not cloned).
    const clone: Composition = { ...(JSON.parse(JSON.stringify(source)) as Composition), id: uid(), name: `${source.name} copy` };
    const insertAt = scenes.indexOf(id) + 1;
    useHistoryStore.getState().clear();
    set({
      compositions: { ...compositions, [activeCompositionId]: composition, [clone.id]: clone },
      scenes: [...scenes.slice(0, insertAt), clone.id, ...scenes.slice(insertAt)],
      composition: clone,
      activeCompositionId: clone.id,
      navStack: [clone.id],
      currentFrame: 0,
      isPlaying: false,
      selection: { selectedIds: [], activeId: null, selectedKeyframes: [], selectedCurvePoints: [] },
    });
  },

  switchScene: (id) => {
    const { composition, compositions, activeCompositionId, scenes, navStack } = get();
    if (!scenes.includes(id)) return;
    if (id === navStack[0] && navStack.length === 1) return; // already viewing this scene
    const folded = { ...compositions, [activeCompositionId]: composition };
    const target = folded[id];
    if (!target) return;
    useHistoryStore.getState().clear();
    set({
      compositions: folded,
      composition: target,
      activeCompositionId: id,
      navStack: [id],
      currentFrame: 0,
      isPlaying: false,
      selection: { selectedIds: [], activeId: null, selectedKeyframes: [], selectedCurvePoints: [] },
    });
  },

  deleteScene: (id) => {
    const { composition, compositions, activeCompositionId, scenes, navStack, rootCompositionId } = get();
    if (!scenes.includes(id) || scenes.length <= 1) return; // always keep at least one scene
    const idx = scenes.indexOf(id);
    const remainingScenes = scenes.filter((s) => s !== id);
    // Fold the live comp in, then drop the deleted scene's entry. Precomps stay
    // (they may be shared by other scenes).
    const folded = { ...compositions, [activeCompositionId]: composition };
    delete folded[id];
    const newRoot = rootCompositionId === id ? remainingScenes[0] : rootCompositionId;
    useHistoryStore.getState().clear();
    if (navStack[0] === id) {
      // Deleting the scene currently being viewed - switch to a neighbor.
      const nextId = remainingScenes[Math.min(idx, remainingScenes.length - 1)];
      set({
        compositions: folded,
        scenes: remainingScenes,
        rootCompositionId: newRoot,
        composition: folded[nextId],
        activeCompositionId: nextId,
        navStack: [nextId],
        currentFrame: 0,
        isPlaying: false,
        selection: { selectedIds: [], activeId: null, selectedKeyframes: [], selectedCurvePoints: [] },
      });
    } else {
      set({ compositions: folded, scenes: remainingScenes, rootCompositionId: newRoot });
    }
  },

  getDocument: () => {
    const { compositions, activeCompositionId, composition, rootCompositionId, scenes, aiMeta } = get();
    // Fold the live active comp into the registry so the document is complete.
    return { version: 2, rootCompositionId, scenes, compositions: { ...compositions, [activeCompositionId]: composition }, styles: get().styles, ...(aiMeta ? { aiMeta } : {}) };
  },

  loadDocument: (doc) => {
    useHistoryStore.getState().clear();
    const compositions: Record<string, Composition> = {};
    for (const id of Object.keys(doc.compositions)) {
      let c: Composition = { ...doc.compositions[id], tracks: doc.compositions[id].tracks ?? [] };
      for (const layer of c.layers) if (!layer.trackId) c = ensureLayerHasTrack(c, layer);
      compositions[id] = settleComposition(c);
    }
    const ids = Object.keys(compositions);
    if (ids.length === 0) return;
    const rootId = doc.rootCompositionId && compositions[doc.rootCompositionId] ? doc.rootCompositionId : ids[0];
    // Scenes: keep valid ids from the document; migrate legacy docs (no scenes) to
    // a single scene (the root). The root is always guaranteed to be a scene.
    const rawScenes = Array.isArray(doc.scenes) ? doc.scenes.filter((id) => compositions[id]) : [];
    const scenes = rawScenes.length > 0
      ? (rawScenes.includes(rootId) ? rawScenes : [rootId, ...rawScenes])
      : [rootId];
    set({
      compositions,
      styles: doc.styles ?? {},
      aiMeta: doc.aiMeta, // regeneration inputs travel with the document (undefined clears prior meta)
      composition: compositions[rootId],
      rootCompositionId: rootId,
      activeCompositionId: rootId,
      navStack: [rootId],
      scenes,
      currentFrame: 0,
      isPlaying: false,
      selection: { selectedIds: [], activeId: null, selectedKeyframes: [], selectedCurvePoints: [] },
      hoveredLayerId: null,
      renamingLayerId: null,
    });
    // The visible playhead is owned by the timeline store + playbackController, which the editor-store
    // currentFrame above does not drive - so without this a new/opened project inherited the previous
    // project's playback position (e.g. it opened already parked at second 11). Reset the transport.
    const tl = useTimelineStore.getState();
    tl.stop();
    tl.seekTo(0);
  },

  toggleGroupCollapsed: (groupId) => {
    const { composition } = get();
    const layers = composition.layers.map((layer) => {
      if (layer.id !== groupId || layer.type !== 'group') return layer;
      return { ...layer, collapsed: !layer.collapsed };
    });
    set({ composition: { ...composition, layers } });
  },

  addRectangle: () => {
    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;

    const color = useShapeDefaultsStore.getState().fillColor;
    const x = 200 + (composition.layers.length * 80) % 600;
    const y = 150 + (composition.layers.length * 60) % 400;

    const layer = createRectangleLayer(
      `Rectangle ${composition.layers.length + 1}`,
      x, y, 200, 150, color,
      defaultClipFrames(composition)
    );

    const newComp = settleComposition(ensureLayerHasTrack(
      { ...composition, layers: [...composition.layers, layer] },
      layer
    ));
    const newSel: SelectionState = sel([layer.id], layer.id);

    exec({
      label: 'Add Rectangle',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  addCircle: () => {
    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;

    const color = useShapeDefaultsStore.getState().fillColor;
    const x = 300 + (composition.layers.length * 90) % 500;
    const y = 200 + (composition.layers.length * 70) % 350;
    const circleCount = composition.layers.filter((l) => l.type === 'shape' && l.shape.type === 'circle').length;

    const layer = createCircleLayer(
      `Circle ${circleCount + 1}`,
      x, y, 80, color,
      defaultClipFrames(composition)
    );

    const newComp = settleComposition(ensureLayerHasTrack(
      { ...composition, layers: [...composition.layers, layer] },
      layer
    ));
    const newSel: SelectionState = sel([layer.id], layer.id);

    exec({
      label: 'Add Circle',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  addStar: () => {
    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;

    const color = useShapeDefaultsStore.getState().fillColor;
    const x = 400 + (composition.layers.length * 70) % 500;
    const y = 250 + (composition.layers.length * 60) % 300;
    const starCount = composition.layers.filter((l) => l.type === 'shape' && l.shape.type === 'star').length;

    const layer = createStarLayer(
      `Star ${starCount + 1}`,
      x, y, 5, 80, 35, color,
      defaultClipFrames(composition)
    );

    const newComp = settleComposition(ensureLayerHasTrack(
      { ...composition, layers: [...composition.layers, layer] },
      layer
    ));
    const newSel: SelectionState = sel([layer.id], layer.id);

    exec({
      label: 'Add Star',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  addPolygon: () => {
    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;

    const color = useShapeDefaultsStore.getState().fillColor;
    const x = 350 + (composition.layers.length * 80) % 500;
    const y = 300 + (composition.layers.length * 50) % 300;
    const polyCount = composition.layers.filter((l) => l.type === 'shape' && l.shape.type === 'polygon').length;

    const layer = createPolygonLayer(
      `Polygon ${polyCount + 1}`,
      x, y, createDefaultPolygonVertices(), true, color,
      defaultClipFrames(composition)
    );

    const newComp = settleComposition(ensureLayerHasTrack({ ...composition, layers: [...composition.layers, layer] }, layer));
    const newSel: SelectionState = sel([layer.id], layer.id);

    exec({
      label: 'Add Polygon',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  addShapeWithDimensions: (shapeType, x, y, width, height) => {
    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;

    const { fillColor, strokeColor } = useShapeDefaultsStore.getState();

    let layer: Layer;
    if (shapeType === 'rectangle') {
      const count = composition.layers.filter((l) => l.type === 'shape' && l.shape.type === 'rectangle').length;
      layer = createRectangleLayer(
        `Rectangle ${count + 1}`,
        x, y, width, height, fillColor,
        defaultClipFrames(composition)
      );
      // Override neutral stroke
      if (layer.type === 'shape' && layer.shape.type === 'rectangle') {
        layer.shape.strokeColor = strokeColor;
        layer.shape.strokeWidth.defaultValue = 1;
      }
    } else if (shapeType === 'circle') {
      const count = composition.layers.filter((l) => l.type === 'shape' && l.shape.type === 'circle').length;
      const radius = Math.max(1, Math.min(width, height) / 2);
      layer = createCircleLayer(
        `Ellipse ${count + 1}`,
        x, y, radius, fillColor,
        defaultClipFrames(composition)
      );
      if (layer.type === 'shape' && layer.shape.type === 'circle') {
        layer.shape.strokeColor = strokeColor;
        layer.shape.strokeWidth.defaultValue = 1;
      }
    } else if (shapeType === 'star') {
      const count = composition.layers.filter((l) => l.type === 'shape' && l.shape.type === 'star').length;
      const outer = Math.max(2, Math.min(width, height) / 2);
      const inner = outer * 0.4;
      layer = createStarLayer(
        `Star ${count + 1}`,
        x, y, 5, outer, inner, fillColor,
        defaultClipFrames(composition)
      );
      if (layer.type === 'shape' && layer.shape.type === 'star') {
        layer.shape.strokeColor = strokeColor;
        layer.shape.strokeWidth.defaultValue = 1;
      }
    } else {
      const count = composition.layers.filter((l) => l.type === 'shape' && l.shape.type === 'polygon').length;
      const hw = width / 2;
      const hh = height / 2;
      const vertices = [
        { position: [-hw, -hh] as [number, number], handleIn: [0, 0] as [number, number], handleOut: [0, 0] as [number, number], vertexType: 'corner' as const },
        { position: [hw, -hh] as [number, number], handleIn: [0, 0] as [number, number], handleOut: [0, 0] as [number, number], vertexType: 'corner' as const },
        { position: [hw, hh] as [number, number], handleIn: [0, 0] as [number, number], handleOut: [0, 0] as [number, number], vertexType: 'corner' as const },
        { position: [-hw, hh] as [number, number], handleIn: [0, 0] as [number, number], handleOut: [0, 0] as [number, number], vertexType: 'corner' as const },
      ];
      layer = createPolygonLayer(
        `Polygon ${count + 1}`,
        x, y, vertices, true, fillColor,
        defaultClipFrames(composition)
      );
      if (layer.type === 'shape' && layer.shape.type === 'polygon') {
        layer.shape.strokeColor = strokeColor;
        layer.shape.strokeWidth.defaultValue = 1;
      }
    }

    const newComp = settleComposition(ensureLayerHasTrack(
      { ...composition, layers: [...composition.layers, layer] },
      layer
    ));
    const newSel: SelectionState = sel([layer.id], layer.id);

    exec({
      label: `Create ${shapeType}`,
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  setDefaultClipLength: (mode) => {
    if (mode !== 'default' && mode !== 'comp') throw new Error('clip length must be "default" (4 s clips) or "comp" (whole composition)');
    defaultClipLength = mode;
    try { if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(CLIP_LENGTH_KEY, mode); } catch { /* storage unavailable: session-only */ }
    return defaultClipLength;
  },

  addText: (content = 'Text') => {
    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;

    const x = composition.settings.width / 2;
    const y = composition.settings.height / 2;
    const textCount = composition.layers.filter((l) => l.type === 'text').length;

    const layer = createTextLayer(
      `Text ${textCount + 1}`, x, y, content,
      defaultClipFrames(composition)
    );

    const newComp = settleComposition(ensureLayerHasTrack({ ...composition, layers: [...composition.layers, layer] }, layer));
    const newSel: SelectionState = sel([layer.id], layer.id);

    exec({
      label: 'Add Text',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  createTextAt: (x, y, box) => {
    const { composition, selection } = get();
    // Snapshot pre-state so commit can push a single undo step (or revert cleanly if abandoned).
    textEditPreComp = composition;
    textEditPreSel = selection;

    const textCount = composition.layers.filter((l) => l.type === 'text').length;
    const layer = createTextLayer(
      `Text ${textCount + 1}`, x, y, '',
      defaultClipFrames(composition)
    );
    if (box) {
      // Dragged paragraph box: fixed size, left/top anchored like a text frame.
      layer.layoutConfig = {
        ...layer.layoutConfig,
        boundingBox: { type: 'fixed', width: Math.max(1, box.width), height: Math.max(1, box.height) },
        horizontalAlign: 'left',
        verticalAlign: 'top',
      };
    }

    const newComp = settleComposition(ensureLayerHasTrack({ ...composition, layers: [...composition.layers, layer] }, layer));
    // Non-undoable set - history is written once, at commitTextEdit.
    set({ composition: newComp, selection: sel([layer.id], layer.id) });
    return layer.id;
  },

  createQuickText: (x, y, text) => {
    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;
    const textCount = composition.layers.filter((l) => l.type === 'text').length;
    const layer = createTextLayer(`Text ${textCount + 1}`, x, y, text, defaultClipFrames(composition));
    const newComp = settleComposition(ensureLayerHasTrack({ ...composition, layers: [...composition.layers, layer] }, layer));
    const newSel: SelectionState = sel([layer.id], layer.id);
    exec({
      label: 'Add Text',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
    return layer.id;
  },

  placeQuickText: (layerId, opts) => {
    const presetId = opts.presetId;
    if (!presetId) return; // static text - nothing to animate
    const fps = get().composition.settings.frameRate;
    const duration = opts.durationSeconds ?? 0.6;
    if (opts.granularity === 'whole') {
      get().applyAnimationPreset(layerId, presetId);
      return;
    }
    // Per word / per character: split into staggered pieces (reuses Text Motion Control), then
    // apply the preset to each - pieces have staggered inPoints so `atStart` fans the entrance out.
    const defaultStagger = opts.granularity === 'character' ? Math.max(1, Math.round(fps * 0.05)) : Math.max(1, Math.round(fps * 0.08));
    const stagger = opts.staggerFrames ?? defaultStagger;
    get().explodeTextLayer(layerId, opts.granularity, stagger);
    const ids = get().selection.selectedIds;
    if (ids.length > 0) get().applyAnimationPresetBatch(ids, presetId, duration, true);
  },

  beginTextEditExisting: (layerId) => {
    const { composition, selection } = get();
    textEditPreComp = composition;
    textEditPreSel = selection;
    if (selection.activeId !== layerId || selection.selectedIds.length !== 1) {
      set({ selection: sel([layerId], layerId) });
    }
  },

  updateTextLive: (layerId, text) => {
    const { composition } = get();
    const layers = composition.layers.map((l) => {
      if (l.id !== layerId || l.type !== 'text') return l;
      const spans = l.content.spans.length > 0 ? l.content.spans : createDefaultTextContent('').spans;
      // Retype only the first span's text; preserve its style. Extra spans are dropped
      // (on-canvas editing is single-style - mixed-run editing stays in the Inspector).
      const first = { ...spans[0], text };
      return { ...l, content: { ...l.content, spans: [first] } };
    });
    set({ composition: { ...composition, layers } });
  },

  commitTextEdit: (layerId, wasJustCreated) => {
    const pre = textEditPreComp;
    const preSel = textEditPreSel;
    textEditPreComp = null;
    textEditPreSel = null;

    const { composition, selection } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    const text = layer && layer.type === 'text' ? (layer.content.spans[0]?.text ?? '') : '';

    if (wasJustCreated && text.trim() === '') {
      // Abandoned empty text - discard with no undo entry (revert to pre-edit state).
      if (pre) set({ composition: pre, selection: preSel ?? selection });
      else set({ composition: { ...composition, layers: composition.layers.filter((l) => l.id !== layerId) } });
      return;
    }

    // Nothing meaningful changed (edited existing text but left it identical) - no history noise.
    const preText = pre?.layers.find((l) => l.id === layerId && l.type === 'text');
    const preTextValue = preText && preText.type === 'text' ? (preText.content.spans[0]?.text ?? '') : undefined;
    if (!wasJustCreated && preTextValue === text) {
      return;
    }

    const afterComp = composition;
    const afterSel = selection;
    const beforeComp = pre ?? composition;
    const beforeSel = preSel ?? selection;
    exec({
      label: wasJustCreated ? 'Add Text' : 'Edit Text',
      execute: () => { set({ composition: afterComp, selection: afterSel }); },
      undo: () => { set({ composition: beforeComp, selection: beforeSel }); },
    });
  },

  addParticleLayer: () => {
    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;

    const x = composition.settings.width / 2;
    const y = composition.settings.height / 2;
    const count = composition.layers.filter((l) => l.type === 'particle').length;
    const preset = 'fire';
    const presetConfig = PARTICLE_PRESETS[preset]();

    const layer = createParticleLayer(
      `Particles ${count + 1}`, x, y, preset,
      JSON.stringify(presetConfig),
      defaultClipFrames(composition)
    );

    const newComp = settleComposition(ensureLayerHasTrack({ ...composition, layers: [...composition.layers, layer] }, layer));
    const newSel: SelectionState = sel([layer.id], layer.id);

    exec({
      label: 'Add Particle Layer',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  addFieldSampledLayer: (configJSON) => {
    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;

    const x = composition.settings.width / 2;
    const y = composition.settings.height / 2;
    const count = composition.layers.filter((l) => l.type === 'fieldSampled').length;
    const config = configJSON || JSON.stringify({
      field: { type: 'glyph', text: '?', fontFamily: 'Inter', fontSize: 400, fontWeight: 700, resolution: 1 },
      sampler: { type: 'grid', cellSize: 8, jitter: 0, dotSizeMin: 1, dotSizeMax: 6, threshold: 0.1 },
      mark: { color: [1, 1, 1, 1], shape: 'dot', sizeMin: 1, sizeMax: 8, strokeWidth: 1.5, roundCaps: true },
      animation: { rotationSpeed: 0, morphSpeed: 0, noiseEvolution: 0.5, breatheAmplitude: 0, breatheSpeed: 1 },
      canvasWidth: composition.settings.width,
      canvasHeight: composition.settings.height,
    });

    const layer = createFieldSampledLayer(
      `Field Sampled ${count + 1}`, x, y, config,
      defaultClipFrames(composition)
    );

    const newComp = settleComposition(ensureLayerHasTrack({ ...composition, layers: [...composition.layers, layer] }, layer));
    const newSel: SelectionState = sel([layer.id], layer.id);

    exec({
      label: 'Add Field Sampled Layer',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  addGenerativePatternLayer: (configJSON) => {
    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;
    const x = composition.settings.width / 2;
    const y = composition.settings.height / 2;
    const count = composition.layers.filter((l) => l.type === 'generativePattern').length;
    const config = configJSON || serializePatternConfig(DEFAULT_PATTERN);
    const parsed = parsePatternConfig(config);
    const knobs = { scale: parsed.scale, rotation: parsed.rotationDeg, warp: parsed.warp, contrast: parsed.contrast };
    const w = Math.round(composition.settings.width * 0.6);
    const h = Math.round(composition.settings.height * 0.6);
    const layer = createGenerativePatternLayer(
      `Pattern ${count + 1}`, x, y, w, h, config, knobs,
      defaultClipFrames(composition)
    );
    const newComp = settleComposition(ensureLayerHasTrack({ ...composition, layers: [...composition.layers, layer] }, layer));
    const newSel: SelectionState = sel([layer.id], layer.id);
    exec({
      label: 'Add Pattern Layer',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  addBlobField: (opts) => {
    const o = opts ?? {};
    if (typeof o !== 'object' || Array.isArray(o)) throw new Error('addBlobField options must be an object');
    const cfg = applyBlobFieldOptions(null, o);
    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;
    const cw = composition.settings.width, ch = composition.settings.height;
    const num = (v: unknown, d: number, name: string): number => {
      if (v === undefined) return d;
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${name} must be a finite number`);
      return v;
    };
    const w = Math.max(2, num(o.width, cw, 'width'));
    const h = Math.max(2, num(o.height, ch, 'height'));
    const x = num(o.x, cw / 2, 'x');
    const y = num(o.y, ch / 2, 'y');
    const count = composition.layers.filter((l) => l.type === 'generativePattern').length;
    const floorMode = resolveBlobParams(cfg).floor > 0;
    const name = typeof o.name === 'string' && o.name.trim() ? o.name : `${floorMode ? 'Cloud Floor' : 'Blob Field'} ${count + 1}`;
    const knobs = { scale: cfg.scale, rotation: cfg.rotationDeg, warp: cfg.warp, contrast: cfg.contrast };
    const layer = createGenerativePatternLayer(name, x, y, w, h, serializePatternConfig(cfg), knobs, defaultClipFrames(composition));
    const newComp = settleComposition(ensureLayerHasTrack({ ...composition, layers: [...composition.layers, layer] }, layer));
    const newSel: SelectionState = sel([layer.id], layer.id);
    exec({
      label: floorMode ? 'Add Cloud Floor' : 'Add Blob Field',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
    return layer.id;
  },

  setBlobField: (layerId, patch) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer) throw new Error(`no layer with id "${layerId}"`);
    if (layer.type !== 'generativePattern') throw new Error(`setBlobField works on pattern layers made by addBlobField (not ${layer.type})`);
    const prev = parsePatternConfig(layer.generativePattern.configJSON);
    const next = applyBlobFieldOptions(prev, patch);
    // The knobs the renderer reads live on patternAnim: a new number sets the base value, keys stay.
    // Converting another pattern type seeds all three from the blob config.
    const converting = prev.type !== 'blobField';
    const knob = (p: AnimatableProperty, v: number | undefined, cfgV: number): AnimatableProperty => (v === undefined && !converting ? p : { ...p, defaultValue: cfgV });
    const oldComp = composition;
    const newComp = {
      ...composition,
      layers: composition.layers.map((l) => {
        if (l.id !== layerId || l.type !== 'generativePattern') return l;
        return {
          ...l,
          generativePattern: { ...l.generativePattern, configJSON: serializePatternConfig(next) },
          patternAnim: {
            ...l.patternAnim,
            scale: knob(l.patternAnim.scale, patch.size, next.scale),
            warp: knob(l.patternAnim.warp, patch.warp, next.warp),
            contrast: knob(l.patternAnim.contrast, patch.contrast, next.contrast),
          },
        } as Layer;
      }),
    };
    exec({
      label: 'Set Blob Field',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  addVfxElement: (elementId) => {
    const el = getVfxElement(elementId);
    if (!el) return;
    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;
    const cw = composition.settings.width, ch = composition.settings.height;
    const w = el.fullFrame ? cw : Math.round(cw * 0.6);
    const h = el.fullFrame ? ch : Math.round(ch * 0.6);
    const config = serializePatternConfig(el.pattern);
    const knobs = { scale: el.pattern.scale, rotation: el.pattern.rotationDeg, warp: el.pattern.warp, contrast: el.pattern.contrast };
    const dur = defaultClipFrames(composition);
    const base = createGenerativePatternLayer(el.label, cw / 2, ch / 2, w, h, config, knobs, dur);
    let layer: GenerativePatternLayer = { ...base, blendMode: el.blend };
    if (el.sweep) {
      const { opacity, position } = buildVfxSweep(el.sweep, { compWidth: cw, compHeight: ch }, 0, dur);
      const transform = { ...layer.transform };
      transform.opacity = { ...transform.opacity, defaultValue: el.sweep.peakOpacity, keyframes: opacity.map((k) => createKeyframe(k.frame, k.value as number, 'linear')) };
      if (position) transform.position = { ...transform.position, keyframes: position.map((k) => createKeyframe(k.frame, k.value as [number, number], 'linear')) };
      layer = { ...layer, transform };
    }
    const newComp = settleComposition(ensureLayerHasTrack({ ...composition, layers: [...composition.layers, layer] }, layer));
    const newSel: SelectionState = sel([layer.id], layer.id);
    exec({
      label: 'Add VFX Element',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  addCameraLayer: () => {
    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;
    const count = composition.layers.filter((l) => l.type === 'camera').length;
    const layer = createCameraLayer(
      count === 0 ? 'Camera 1' : `Camera ${count + 1}`,
      composition.settings.width,
      composition.settings.height,
      defaultClipFrames(composition),
    );
    const newComp = settleComposition(ensureLayerHasTrack({ ...composition, layers: [...composition.layers, layer] }, layer));
    const newSel: SelectionState = sel([layer.id], layer.id);
    exec({
      label: 'Add Camera',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  addAdjustmentLayer: () => {
    // B11b: a content-less, full-frame layer whose effect stack applies to everything below it.
    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;
    const count = composition.layers.filter((l) => l.type === 'adjustment').length;
    const layer = createAdjustmentLayer(
      count === 0 ? 'Adjustment Layer' : `Adjustment Layer ${count + 1}`,
      defaultClipFrames(composition),
    );
    const newComp = settleComposition(ensureLayerHasTrack({ ...composition, layers: [...composition.layers, layer] }, layer));
    const newSel: SelectionState = sel([layer.id], layer.id);
    exec({
      label: 'Add Adjustment Layer',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  addBeamLayer: () => {
    // B16: a glowing beam / lightning layer between two endpoints. Renderer draws it via the isolated
    // beam SDF pipeline (B16-gpu-render, browser-gated); until then it resolves + persists but draws nothing.
    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;
    const count = composition.layers.filter((l) => l.type === 'beam').length;
    const layer = createBeamLayer(
      count === 0 ? 'Beam' : `Beam ${count + 1}`,
      composition.settings.width,
      composition.settings.height,
      defaultClipFrames(composition),
    );
    const newComp = settleComposition(ensureLayerHasTrack({ ...composition, layers: [...composition.layers, layer] }, layer));
    const newSel: SelectionState = sel([layer.id], layer.id);
    exec({
      label: 'Add Beam',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  addScene3DLayer: (options) => {
    // B94: a real 3D scene layer (B95's mesh pass draws it).
    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;
    if (options?.preset !== undefined && !isScene3DPreset(options.preset)) throw new Error('preset must be one of default, empty, shooter, impact');
    const preset: Scene3DPreset = options?.preset ?? 'default';
    const count = composition.layers.filter((l) => l.type === 'scene3d').length;
    const name = typeof options?.name === 'string' && options.name.trim() ? options.name.trim() : count === 0 ? '3D Scene' : `3D Scene ${count + 1}`;
    const layer = createScene3DLayer(name, composition.settings.width, composition.settings.height, defaultClipFrames(composition), preset);
    const newComp = settleComposition(ensureLayerHasTrack({ ...composition, layers: [...composition.layers, layer] }, layer));
    const newSel: SelectionState = sel([layer.id], layer.id);
    exec({
      label: 'Add 3D Scene',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
    return layer.id;
  },

  addScene3DNode: (layerId, spec) => {
    let nodeId = '';
    checkScene3DTextureLayer(spec?.material?.texture);
    commitScene3D(layerId, 'Add 3D Node', (scene) => {
      const res = addSceneNodeOp(scene, spec ?? {});
      nodeId = res.nodeId;
      return res.scene;
    });
    return nodeId;
  },

  updateScene3DNode: (layerId, nodeId, patch) => {
    checkScene3DTextureLayer(patch?.material?.texture);
    commitScene3D(layerId, 'Edit 3D Node', (scene) => updateSceneNodeOp(scene, nodeId, patch ?? {}));
  },

  removeScene3DNode: (layerId, nodeId) => {
    let removed: string[] = [];
    commitScene3D(layerId, 'Remove 3D Node', (scene) => {
      const res = removeSceneNodeOp(scene, nodeId);
      removed = res.removed;
      return res.scene;
    });
    return removed;
  },

  addScene3DLight: (layerId, spec) => {
    let lightId = '';
    commitScene3D(layerId, 'Add 3D Light', (scene) => {
      const res = addSceneLightOp(scene, spec ?? {});
      lightId = res.lightId;
      return res.scene;
    });
    return lightId;
  },

  updateScene3DLight: (layerId, lightId, patch) => {
    commitScene3D(layerId, 'Edit 3D Light', (scene) => updateSceneLightOp(scene, lightId, patch ?? {}));
  },

  removeScene3DLight: (layerId, lightId) => {
    commitScene3D(layerId, 'Remove 3D Light', (scene) => removeSceneLightOp(scene, lightId));
  },

  setScene3DCamera: (layerId, patch) => {
    commitScene3D(layerId, 'Edit 3D Camera', (scene) => setSceneCameraOp(scene, patch ?? {}));
  },

  setScene3DSpeed: (layerId, segments) => {
    const fps = get().composition.settings.frameRate;
    commitScene3D(layerId, 'Scene Speed', (scene, layer) => {
      const time = sceneTimeFromSpeed(segments ?? [], layer.inPoint, layer.outPoint, fps);
      const next: Scene3D = { ...scene };
      if (time) next.time = time;
      else delete next.time;
      return next;
    });
  },

  addScene3DHumanoid: (layerId, spec) => {
    let rigId = '';
    commitScene3D(layerId, 'Add 3D Humanoid', (scene) => {
      const res = addSceneHumanoidOp(scene, spec ?? {});
      rigId = res.rigId;
      return res.scene;
    });
    return rigId;
  },

  addScene3DRifle: (layerId, spec) => {
    let rifleId = '';
    commitScene3D(layerId, 'Add 3D Rifle', (scene) => {
      const res = addSceneRifleOp(scene, spec ?? {});
      rifleId = res.rifleId;
      return res.scene;
    });
    return rifleId;
  },

  setScene3DPose: (layerId, rigId, pose, options) => {
    let reached: { right: boolean; left: boolean } | null = null;
    commitScene3D(layerId, 'Pose 3D Humanoid', (scene) => {
      const res = setScenePoseOp(scene, rigId, pose, options ?? {});
      reached = res.report ? { ...res.report.reached } : null;
      return res.scene;
    });
    return reached;
  },

  addScene3DEmitter: (layerId, spec) => {
    let emitterId = '';
    commitScene3D(layerId, 'Add 3D Emitter', (scene) => {
      const res = addSceneEmitterOp(scene, spec);
      emitterId = res.emitterId;
      return res.scene;
    });
    return emitterId;
  },

  updateScene3DEmitter: (layerId, emitterId, patch) => {
    commitScene3D(layerId, 'Edit 3D Emitter', (scene) => updateSceneEmitterOp(scene, emitterId, patch ?? {}));
  },

  removeScene3DEmitter: (layerId, emitterId) => {
    commitScene3D(layerId, 'Remove 3D Emitter', (scene) => removeSceneEmitterOp(scene, emitterId));
  },

  addScene3DTriggers: (layerId, frames, emitterIds) => {
    commitScene3D(layerId, 'Fire 3D Emitters', (scene) => addSceneTriggersOp(scene, frames, emitterIds));
  },

  addScene3DDepthPlane: (layerId, spec) => {
    const s = (spec ?? {}) as Scene3DDepthPlaneSpec;
    const { composition, selection } = get();
    const { width: compW, height: compH } = composition.settings;
    const finite = (v: unknown, label: string): number => {
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${label} must be a finite number`);
      return v;
    };
    const src = s.sourceLayerId !== undefined ? composition.layers.find((l) => l.id === s.sourceLayerId) : undefined;
    if (s.sourceLayerId !== undefined && !src) throw new Error(`no layer "${s.sourceLayerId}" (agent.getState lists layers)`);
    if (src && src.type !== 'video' && src.type !== 'image') throw new Error(`"${src.name}" is a ${src.type} layer: a depth plane's picture comes from an image or video layer`);
    const srcSize = src?.type === 'video' ? [src.video.sourceWidth, src.video.sourceHeight] : src?.type === 'image' ? [src.image.sourceWidth, src.image.sourceHeight] : null;
    const aspect = s.aspect !== undefined ? finite(s.aspect, 'aspect') : srcSize && srcSize[1] > 0 ? srcSize[0] / srcSize[1] : NaN;
    if (!(aspect > 0)) throw new Error('aspect (picture width / height) is required without a sourceLayerId');
    let texture: Scene3DTexture | undefined;
    if (s.texture === undefined) texture = src ? (src.type === 'video' ? { kind: 'video', layerId: src.id } : src.type === 'image' ? { kind: 'image', assetId: src.image.assetId } : undefined) : undefined;
    else if (s.texture !== null) texture = s.texture;
    if (texture?.kind === 'video') {
      const vl = composition.layers.find((l) => l.id === texture!.layerId);
      if (!vl || vl.type !== 'video') throw new Error(`texture layer "${texture.layerId}" is not a video layer of this composition`);
    }
    if (s.edge !== undefined && !(SCENE3D_DEPTH_EDGES as readonly string[]).includes(s.edge)) throw new Error(`edge must be one of ${SCENE3D_DEPTH_EDGES.join(', ')}`);
    if (s.fit !== undefined && s.fit !== 'source' && s.fit !== 'frame') throw new Error('fit must be source or frame');

    // The scene layer: an existing one, or a new one facing the plane with the source's timing.
    let working = composition;
    let scene: Scene3D;
    let sceneLayer: Scene3DLayer;
    if (layerId) {
      const l = composition.layers.find((x) => x.id === layerId);
      if (!l) throw new Error(`no layer with id "${layerId}"`);
      if (l.type !== 'scene3d') throw new Error(`layer "${layerId}" is a ${l.type} layer, not a 3D scene (pass null for a new one)`);
      sceneLayer = l;
      scene = l.scene3d;
    } else {
      const count = composition.layers.filter((l) => l.type === 'scene3d').length;
      const name = typeof s.name === 'string' && s.name.trim() ? s.name.trim() : src ? `${src.name} depth` : count === 0 ? '3D Scene' : `3D Scene ${count + 1}`;
      sceneLayer = createScene3DLayer(name, compW, compH, defaultClipFrames(composition), 'empty');
      if (src) { sceneLayer.inPoint = src.inPoint; sceneLayer.outPoint = src.outPoint; }
      scene = setSceneCameraOp(sceneLayer.scene3d, { target: [0, 0, 0], distance: 6, azimuth: 0, elevation: 0, roll: 0 });
      sceneLayer = { ...sceneLayer, scene3d: scene };
    }
    const frame = s.frame !== undefined ? finite(s.frame, 'frame') : src ? src.inPoint : sceneLayer.inPoint;
    const cam = cameraParamsAt(scene.camera, frame, (p, f) => evaluateNumber(p, f));
    // Where the source sits in the frame (its resolved world transform at `frame`, rotation ignored).
    let footprint: { cx: number; cy: number; w: number } | undefined;
    if (src && (s.fit ?? 'source') === 'source') {
      const rf = resolveFrame(composition, Math.round(frame), { getComposition: get().getComposition, depth: 0, visited: new Set() });
      const rl = rf.layers.find((l) => l.id === src.id);
      const pw = rl?.video?.sourceWidth ?? rl?.image?.sourceWidth;
      if (rl && pw) {
        const t = rl.transform;
        const r = (t.rotation * Math.PI) / 180, c = Math.cos(r), sn = Math.sin(r);
        const ax = t.anchorX ?? 0, ay = t.anchorY ?? 0;
        const cx = t.positionX + ax - (c * ax - sn * ay), cy = t.positionY + ay - (sn * ax + c * ay);
        footprint = { cx: cx / compW, cy: cy / compH, w: (pw * Math.abs(t.scaleX)) / compW };
      }
    }
    const fitted = fitDepthPlaneToCamera(cam, compW / compH, aspect, footprint);
    const mesh: Record<string, unknown> = {
      kind: 'depthPlane', width: fitted.width, aspect, fov: fitted.fov, offsetX: fitted.offsetX, offsetY: fitted.offsetY,
      grid: s.grid,
      ...(s.depthScale !== undefined ? { depthScale: finite(s.depthScale, 'depthScale') } : {}),
      ...(s.edge !== undefined ? { edge: s.edge } : {}),
      ...(s.edgeThreshold !== undefined ? { edgeThreshold: finite(s.edgeThreshold, 'edgeThreshold') } : {}),
      ...(typeof s.depthAssetId === 'string' && s.depthAssetId ? { depthAssetId: s.depthAssetId } : {}),
    };
    const added = addSceneNodeOp(scene, {
      ...(s.id !== undefined ? { id: s.id } : {}),
      name: typeof s.name === 'string' && s.name.trim() ? s.name.trim() : src ? `${src.name} depth plane` : 'Depth plane',
      mesh, position: fitted.position, rotation: fitted.rotation,
      material: { baseColor: [1, 1, 1], shading: 0, ...(texture ? { texture } : {}) },
    });
    const nextLayer = { ...sceneLayer, scene3d: added.scene } as Scene3DLayer;
    if (layerId) working = { ...working, layers: working.layers.map((l) => (l.id === layerId ? nextLayer : l)) };
    else working = settleComposition(ensureLayerHasTrack({ ...working, layers: [...working.layers, nextLayer] }, nextLayer));
    // Hide the source by opacity 0, so a clip keeps its SOUND (a hidden layer is silent in playback / export); a keyed
    // opacity falls back to the eye switch.
    if (src && s.hideSource === true) {
      working = {
        ...working,
        layers: working.layers.map((l) => {
          if (l.id !== src.id) return l;
          const op = l.transform.opacity;
          return (op.keyframes.length === 0 ? { ...l, transform: { ...l.transform, opacity: { ...op, defaultValue: 0 } } } : { ...l, visible: false }) as Layer;
        }),
      };
    }
    const oldComp = composition;
    const oldSel = selection;
    const newSel: SelectionState = sel([nextLayer.id], nextLayer.id);
    const newComp = working;
    exec({
      label: 'Add Depth Plane',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
    return { layerId: nextLayer.id, nodeId: added.nodeId };
  },

  addScene3DText: async (layerId, spec) => {
    const s = spec ?? {};
    const layer = get().composition.layers.find((l) => l.id === layerId);
    if (!layer || layer.type !== 'scene3d') throw new Error(`layer "${layerId}" is not a 3D scene layer`);
    const num = (v: unknown, label: string, def: number, lo: number, hi: number) => {
      if (v === undefined) return def;
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${label} must be a finite number`);
      return Math.min(hi, Math.max(lo, v));
    };
    const size = num(s.size, 'size', 1, 1e-3, 1e4);
    const mesh = await bakeScene3DText(s.text ?? '', typeof s.font === 'string' && s.font.trim() ? s.font.trim() : 'Bebas Neue', Math.round(num(s.weight, 'weight', 400, 100, 900)), size, num(s.depth, 'depth', 0.25 * size, 1e-4, 1e4), num(s.chamfer, 'chamfer', 0, 0, 1e4));
    let nodeId = '';
    const nodeSpec = scene3dTextNodeFields(s);
    commitScene3D(layerId, 'Add 3D Text', (scene) => {
      const res = addSceneNodeOp(scene, { ...nodeSpec, name: nodeSpec.name ?? (s.text ?? '').trim().slice(0, 40), mesh, material: nodeSpec.material ?? { baseColor: '#d9a521' } });
      nodeId = res.nodeId;
      return res.scene;
    });
    return nodeId;
  },

  updateScene3DText: async (layerId, nodeId, patch) => {
    const p = patch ?? {};
    const layer = get().composition.layers.find((l) => l.id === layerId);
    if (!layer || layer.type !== 'scene3d') throw new Error(`layer "${layerId}" is not a 3D scene layer`);
    const node = layer.scene3d.nodes.find((n) => n.id === nodeId);
    if (!node || node.mesh?.kind !== 'text3d') throw new Error(`node "${nodeId}" is not a 3D text node (editor.addScene3DText adds one)`);
    const cur = node.mesh;
    const num = (v: unknown, label: string, def: number, lo: number, hi: number) => {
      if (v === undefined) return def;
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${label} must be a finite number`);
      return Math.min(hi, Math.max(lo, v));
    };
    const text = p.text ?? cur.text;
    const font = typeof p.font === 'string' && p.font.trim() ? p.font.trim() : cur.font;
    const weight = Math.round(num(p.weight, 'weight', cur.weight, 100, 900));
    const size = num(p.size, 'size', cur.size, 1e-3, 1e4);
    const depth = num(p.depth, 'depth', cur.depth, 1e-4, 1e4);
    const chamfer = num(p.chamfer, 'chamfer', cur.chamfer, 0, 1e4);
    const rebake = text !== cur.text || font !== cur.font || weight !== cur.weight || size !== cur.size;
    const mesh = rebake ? await bakeScene3DText(text, font, weight, size, depth, chamfer) : { depth, chamfer };
    commitScene3D(layerId, 'Edit 3D Text', (scene) => updateSceneNodeOp(scene, nodeId, { ...scene3dTextNodeFields(p), mesh }));
  },

  addCloner: () => {
    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;
    const selected = selection.activeId ? composition.layers.find((l) => l.id === selection.activeId) : null;
    let working = composition;
    let sourceId: string;
    if (selected && CLONER_SOURCE_TYPES.has(selected.type)) {
      sourceId = selected.id; // clone the selected layer
    } else {
      // No eligible selection → clone a placeholder circle so the tool always yields a result.
      const src = createCircleLayer('Cloner Source', composition.settings.width / 2, composition.settings.height / 2, 60, [0.55, 0.7, 1, 1], defaultClipFrames(composition));
      working = ensureLayerHasTrack({ ...working, layers: [...working.layers, src] }, src);
      sourceId = src.id;
    }
    const cloner = createDefaultCloner(uid(), sourceId);
    working = ensureLayerHasTrack({ ...working, layers: [...working.layers, cloner] }, cloner);
    const newComp = settleComposition(working);
    const newSel: SelectionState = sel([cloner.id], cloner.id);
    exec({
      label: 'Add Cloner',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  createClonerFromSelection: () => {
    const { composition, selection } = get();
    const src = composition.layers.find((l) => l.id === (selection.activeId ?? selection.selectedIds[0]));
    if (!src || !CLONER_SOURCE_TYPES.has(src.type)) return;
    const oldComp = composition;
    const oldSel = selection;
    const cloner = createDefaultCloner(uid(), src.id);
    const newComp = settleComposition(ensureLayerHasTrack({ ...composition, layers: [...composition.layers, cloner] }, cloner));
    const newSel: SelectionState = sel([cloner.id], cloner.id);
    exec({
      label: 'Create Cloner',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  addClonerEffector: (layerId, type) => {
    const { composition } = get();
    const oldComp = composition;
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer || layer.type !== 'cloner') return;
    const eff = createEffector(type, layer.effectors.length * 7919 + 1); // varied, deterministic seed
    const newLayers = composition.layers.map((l) =>
      l.id === layerId && l.type === 'cloner' ? ({ ...l, effectors: [...l.effectors, eff] } as Layer) : l
    );
    exec({
      label: 'Add Effector',
      execute: () => { set({ composition: { ...get().composition, layers: newLayers } }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  removeClonerEffector: (layerId, index) => {
    const { composition } = get();
    const oldComp = composition;
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer || layer.type !== 'cloner' || index < 0 || index >= layer.effectors.length) return;
    const newLayers = composition.layers.map((l) =>
      l.id === layerId && l.type === 'cloner' ? ({ ...l, effectors: l.effectors.filter((_, i) => i !== index) } as Layer) : l
    );
    exec({
      label: 'Remove Effector',
      execute: () => { set({ composition: { ...get().composition, layers: newLayers } }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  reorderClonerEffector: (layerId, index, dir) => {
    const { composition } = get();
    const oldComp = composition;
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer || layer.type !== 'cloner') return;
    const j = dir === 'up' ? index - 1 : index + 1;
    if (index < 0 || index >= layer.effectors.length || j < 0 || j >= layer.effectors.length) return;
    const eff = [...layer.effectors];
    [eff[index], eff[j]] = [eff[j], eff[index]];
    const newLayers = composition.layers.map((l) =>
      l.id === layerId && l.type === 'cloner' ? ({ ...l, effectors: eff } as Layer) : l
    );
    exec({
      label: 'Reorder Effector',
      execute: () => { set({ composition: { ...get().composition, layers: newLayers } }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  addAnimationItem: (presetName) => {
    const { composition, selection } = get();
    const preset = ANIMATION_ITEM_PRESETS.find((p) => p.name === presetName);
    if (!preset) return;
    const oldComp = composition;
    const oldSel = selection;

    const x = composition.settings.width / 2;
    const y = composition.settings.height / 2;

    const layer = createAnimationItemLayer(
      presetName,
      x, y,
      preset.itemConfig.type,
      JSON.stringify(preset.itemConfig),
      JSON.stringify(preset.dataSource),
      defaultClipFrames(composition),
    );

    const newComp = settleComposition(ensureLayerHasTrack({ ...composition, layers: [...composition.layers, layer] }, layer));
    const newSel: SelectionState = sel([layer.id], layer.id);

    exec({
      label: 'Add Animation Item',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  addLottieIcon: (jsonPath, jsonData, totalFrames, frameRate, sourceWidth, sourceHeight, name) => {
    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;

    const x = composition.settings.width / 2;
    const y = composition.settings.height / 2;

    const layer = createLottieIconLayer(
      name,
      x, y,
      jsonPath,
      jsonData,
      totalFrames,
      frameRate,
      sourceWidth,
      sourceHeight,
      defaultClipFrames(composition),
    );

    const newComp = settleComposition(ensureLayerHasTrack({ ...composition, layers: [...composition.layers, layer] }, layer));
    const newSel: SelectionState = sel([layer.id], layer.id);

    exec({
      label: 'Add Lottie Icon',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  addLayoutObject: (layoutType) => {
    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;
    const x = composition.settings.width / 2;
    const y = composition.settings.height / 2;
    const name = layoutType === 'hbox' ? 'HBox' : layoutType === 'vbox' ? 'VBox' : 'Grid';
    const count = composition.layers.filter((l) => l.type === layoutType).length;
    const layer = createLayoutObjectLayer(`${name} ${count + 1}`, layoutType, x, y, defaultClipFrames(composition));
    const newComp = settleComposition(ensureLayerHasTrack({ ...composition, layers: [...composition.layers, layer] }, layer));
    const newSel: SelectionState = sel([layer.id], layer.id);
    exec({
      label: `Add ${name}`,
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  addLayoutContainer: (shapeType = 'circle') => {
    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;
    const x = composition.settings.width / 2;
    const y = composition.settings.height / 2;
    const count = composition.layers.filter((l) => l.type === 'layoutContainer').length;
    const layer = createLayoutContainerLayer(`Container ${count + 1}`, shapeType, x, y, defaultClipFrames(composition));
    const newComp = settleComposition(ensureLayerHasTrack({ ...composition, layers: [...composition.layers, layer] }, layer));
    const newSel: SelectionState = sel([layer.id], layer.id);
    exec({
      label: 'Add Layout Container',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  addChildToLayoutContainer: (containerId, childId) => {
    const { composition } = get();
    const oldComp = composition;
    const container = composition.layers.find((l) => l.id === containerId) as LayoutContainerLayer | undefined;
    if (!container || container.type !== 'layoutContainer') return;
    if (container.children.some((c) => c.id === childId)) return;
    const newEntry = { id: childId, normalizedPosition: -1 };
    const updatedContainer: LayoutContainerLayer = {
      ...container,
      children: [...container.children, newEntry],
      computedData: null,
    };
    const updatedLayers = composition.layers.map((l) =>
      l.id === containerId ? updatedContainer : l.id === childId ? { ...l, parentId: containerId } : l
    );
    const newComp = settleComposition({ ...composition, layers: updatedLayers });
    exec({
      label: 'Add to Container',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  removeChildFromLayoutContainer: (containerId, childId) => {
    const { composition } = get();
    const oldComp = composition;
    const container = composition.layers.find((l) => l.id === containerId) as LayoutContainerLayer | undefined;
    if (!container || container.type !== 'layoutContainer') return;
    const updatedContainer: LayoutContainerLayer = {
      ...container,
      children: container.children.filter((c) => c.id !== childId),
      computedData: null,
    };
    const updatedLayers = composition.layers.map((l) =>
      l.id === containerId ? updatedContainer : l.id === childId ? { ...l, parentId: null } : l
    );
    const newComp = settleComposition({ ...composition, layers: updatedLayers });
    exec({
      label: 'Remove from Container',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  updateLayoutContainer: (containerId, updates) => {
    const { composition } = get();
    const oldComp = composition;
    const container = composition.layers.find((l) => l.id === containerId) as LayoutContainerLayer | undefined;
    if (!container || container.type !== 'layoutContainer') return;
    const updatedContainer: LayoutContainerLayer = {
      ...container,
      ...updates,
      containerShape: updates.containerShape ? { ...container.containerShape, ...updates.containerShape } : container.containerShape,
      computedData: null,
    };
    const updatedLayers = composition.layers.map((l) => l.id === containerId ? updatedContainer : l);
    const newComp = settleComposition({ ...composition, layers: updatedLayers });
    exec({
      label: 'Update Container',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  addChildToLayout: (layoutId, childId) => {
    const { composition } = get();
    const oldComp = composition;
    const layout = composition.layers.find((l) => l.id === layoutId) as LayoutObjectLayer | undefined;
    if (!layout || (layout.type !== 'hbox' && layout.type !== 'vbox' && layout.type !== 'grid')) return;
    if (layout.children.includes(childId)) return;
    const updatedLayout: LayoutObjectLayer = {
      ...layout,
      children: [...layout.children, childId],
      childOverrides: { ...layout.childOverrides, [childId]: createDefaultChildOverride() },
    };
    const updatedLayers = composition.layers.map((l) =>
      l.id === layoutId ? updatedLayout : l.id === childId ? { ...l, parentId: layoutId } : l
    );
    const newComp = settleComposition({ ...composition, layers: updatedLayers });
    exec({
      label: 'Add to Layout',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  removeChildFromLayout: (layoutId, childId) => {
    const { composition } = get();
    const oldComp = composition;
    const layout = composition.layers.find((l) => l.id === layoutId) as LayoutObjectLayer | undefined;
    if (!layout || (layout.type !== 'hbox' && layout.type !== 'vbox')) return;
    const rest = { ...layout.childOverrides };
    delete rest[childId];
    const updatedLayout: LayoutObjectLayer = {
      ...layout,
      children: layout.children.filter((id) => id !== childId),
      childOverrides: rest,
    };
    const updatedLayers = composition.layers.map((l) =>
      l.id === layoutId ? updatedLayout : l.id === childId ? { ...l, parentId: null } : l
    );
    const newComp = settleComposition({ ...composition, layers: updatedLayers });
    exec({
      label: 'Remove from Layout',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  reorderLayoutChild: (layoutId, childId, newIndex) => {
    const { composition } = get();
    const oldComp = composition;
    const layout = composition.layers.find((l) => l.id === layoutId) as LayoutObjectLayer | undefined;
    if (!layout || (layout.type !== 'hbox' && layout.type !== 'vbox')) return;
    const filtered = layout.children.filter((id) => id !== childId);
    filtered.splice(newIndex, 0, childId);
    const updatedLayout: LayoutObjectLayer = { ...layout, children: filtered };
    const updatedLayers = composition.layers.map((l) => l.id === layoutId ? updatedLayout : l);
    const newComp = settleComposition({ ...composition, layers: updatedLayers });
    exec({
      label: 'Reorder Layout Child',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  updateLayoutParams: (layoutId, updates) => {
    const { composition } = get();
    const oldComp = composition;
    const layout = composition.layers.find((l) => l.id === layoutId) as LayoutObjectLayer | undefined;
    if (!layout || (layout.type !== 'hbox' && layout.type !== 'vbox')) return;
    const updatedLayout: LayoutObjectLayer = {
      ...layout,
      layoutParams: { ...layout.layoutParams, ...updates },
    };
    const updatedLayers = composition.layers.map((l) => l.id === layoutId ? updatedLayout : l);
    const newComp = settleComposition({ ...composition, layers: updatedLayers });
    exec({
      label: 'Update Layout',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  updateChildOverride: (layoutId, childId, updates) => {
    const { composition } = get();
    const oldComp = composition;
    const layout = composition.layers.find((l) => l.id === layoutId) as LayoutObjectLayer | undefined;
    if (!layout || (layout.type !== 'hbox' && layout.type !== 'vbox')) return;
    const existing = layout.childOverrides[childId] || createDefaultChildOverride();
    const updatedLayout: LayoutObjectLayer = {
      ...layout,
      childOverrides: { ...layout.childOverrides, [childId]: { ...existing, ...updates } },
    };
    const updatedLayers = composition.layers.map((l) => l.id === layoutId ? updatedLayout : l);
    const newComp = settleComposition({ ...composition, layers: updatedLayers });
    exec({
      label: 'Update Child Layout',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  wrapInLayout: (layerIds, layoutType) => {
    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;
    if (layerIds.length === 0) return;
    const layers = layerIds.map((id) => composition.layers.find((l) => l.id === id)).filter(Boolean) as Layer[];
    if (layers.length === 0) return;
    const name = layoutType === 'hbox' ? 'HBox' : layoutType === 'vbox' ? 'VBox' : 'Grid';
    const count = composition.layers.filter((l) => l.type === layoutType).length;
    const centerX = layers.reduce((s, l) => s + evaluateVec2(l.transform.position, 0)[0], 0) / layers.length;
    const centerY = layers.reduce((s, l) => s + evaluateVec2(l.transform.position, 0)[1], 0) / layers.length;
    const layout = createLayoutObjectLayer(`${name} ${count + 1}`, layoutType, centerX, centerY, defaultClipFrames(composition));
    layout.children = layerIds;
    const overrides: Record<string, ReturnType<typeof createDefaultChildOverride>> = {};
    for (const id of layerIds) overrides[id] = createDefaultChildOverride();
    layout.childOverrides = overrides;
    const updatedLayers = [
      ...composition.layers.map((l) => layerIds.includes(l.id) ? { ...l, parentId: layout.id } : l),
      layout,
    ];
    const newComp = settleComposition(ensureLayerHasTrack({ ...composition, layers: updatedLayers }, layout));
    const newSel: SelectionState = sel([layout.id], layout.id);
    exec({
      label: `Wrap in ${name}`,
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  unwrapLayout: (layoutId) => {
    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;
    const layout = composition.layers.find((l) => l.id === layoutId) as LayoutObjectLayer | undefined;
    if (!layout || (layout.type !== 'hbox' && layout.type !== 'vbox' && layout.type !== 'grid')) return;
    const updatedLayers = composition.layers
      .filter((l) => l.id !== layoutId)
      .map((l) => layout.children.includes(l.id) ? { ...l, parentId: layout.parentId } : l);
    const newComp = settleComposition({ ...composition, layers: updatedLayers });
    const newSel: SelectionState = sel([], null);
    exec({
      label: 'Unwrap Layout',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  addCaptionClips: (segments, options, clipStartFrame) => {
    const { composition, selection } = get();
    if (segments.length === 0) return;
    const oldComp = composition;
    const oldSel = selection;

    const CAPTION_TRACK_NAME = 'Captions';
    // Reuse an existing caption track; otherwise create one above all visual
    // tracks so captions render on top. settleComposition renumbers tracks
    // visual-first, so the lowest order resolves to the top slot.
    const existing = composition.tracks.find((t) => t.type === 'text' && t.name === CAPTION_TRACK_NAME);
    let tracks = composition.tracks;
    let trackId: string;
    if (existing) {
      trackId = existing.id;
    } else {
      const minVisualOrder = composition.tracks
        .filter((t) => t.type !== 'audio')
        .reduce((m, t) => Math.min(m, t.order), 0);
      const track = createTrack(CAPTION_TRACK_NAME, 'text', minVisualOrder - 1);
      trackId = track.id;
      tracks = [...composition.tracks, track];
    }

    const captionLayers = buildCaptionLayers({
      segments,
      compWidth: composition.settings.width,
      compHeight: composition.settings.height,
      frameRate: composition.settings.frameRate,
      position: options.position,
      style: options.style,
      clipStartOffsetFrames: clipStartFrame,
    }).map((l) => ({ ...l, trackId }));

    // Guarantee no two caption clips overlap on the shared track after frame
    // rounding; clamp each clip's end to the next clip's start.
    for (let i = 0; i < captionLayers.length - 1; i++) {
      const next = captionLayers[i + 1];
      if (captionLayers[i].outPoint > next.inPoint) {
        captionLayers[i].outPoint = Math.max(captionLayers[i].inPoint + 1, next.inPoint);
      }
    }

    const newComp = settleComposition({
      ...composition,
      tracks,
      layers: [...composition.layers, ...captionLayers],
    });
    const newSel: SelectionState = sel(captionLayers.map((l) => l.id), captionLayers[0].id);

    exec({
      label: 'Generate Captions',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  addSubtitleClips: (layers) => {
    const { composition, selection } = get();
    if (layers.length === 0) return;
    const oldComp = composition;
    const oldSel = selection;

    const SUBTITLE_TRACK_NAME = 'Subtitles';
    // Reuse an existing Subtitles track, else create one above the visual tracks (settleComposition
    // renumbers visual-first, so a low order resolves to the top slot and always sits above audio).
    const existing = composition.tracks.find((t) => t.type === 'text' && t.name === SUBTITLE_TRACK_NAME);
    let tracks = composition.tracks;
    let trackId: string;
    if (existing) {
      trackId = existing.id;
    } else {
      const minVisualOrder = composition.tracks
        .filter((t) => t.type !== 'audio')
        .reduce((m, t) => Math.min(m, t.order), 0);
      const track = createTrack(SUBTITLE_TRACK_NAME, 'text', minVisualOrder - 1);
      trackId = track.id;
      tracks = [...composition.tracks, track];
    }

    // Layers arrive pre-timed at global positions (one clip's phrases after another). Put them on
    // the shared track and de-overlap by time - including across the batch's source clips.
    const subtitleLayers = deoverlapCaptionLayers(layers.map((l) => ({ ...l, trackId })));

    const newComp = settleComposition({
      ...composition,
      tracks,
      layers: [...composition.layers, ...subtitleLayers],
    });
    const newSel: SelectionState = sel(subtitleLayers.map((l) => l.id), subtitleLayers[0].id);

    exec({
      label: 'Auto-Caption',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  stripSilence: (layerId, segments) => {
    const { composition, selection } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer || (layer.type !== 'video' && layer.type !== 'audio')) return [];
    if (segments.length === 0) return [];

    const oldComp = composition;
    const oldSel = selection;

    const originalIn = layer.inPoint;
    const originalOut = layer.outPoint;
    const keptFrames = segments.reduce((sum, s) => sum + s.lengthFrames, 0);
    const removedFrames = originalOut - originalIn - keptFrames;

    // Lay retained speech segments back-to-back starting where the clip began,
    // each pointing at its own slice of the source via startOffset. Cloned
    // animatable ids are regenerated so the segments never share keyframe
    // identity with the original (or each other).
    const sourceStartOffset =
      layer.type === 'video' ? layer.video.startOffset : layer.audio.startOffset;

    let place = originalIn;
    const newSegmentLayers: Layer[] = [];
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      if (seg.lengthFrames <= 0) continue;
      const clone = JSON.parse(JSON.stringify(layer)) as Layer;
      processAnimatables(clone, null);
      clone.id = uid();
      clone.inPoint = place;
      clone.outPoint = place + seg.lengthFrames;
      clone.name = segments.length > 1 ? `${layer.name} ${i + 1}` : layer.name;
      if (clone.type === 'video') {
        clone.video.startOffset = sourceStartOffset + seg.sourceLocalStart;
      } else if (clone.type === 'audio') {
        clone.audio.startOffset = sourceStartOffset + seg.sourceLocalStart;
      }
      place += seg.lengthFrames;
      newSegmentLayers.push(clone);
    }

    if (newSegmentLayers.length === 0) return [];

    const track = composition.tracks.find((t) => t.id === layer.trackId);
    const compressed = track ? isTrackCompressed(track) : false;

    // On absolute (non-compressed) tracks, pull every downstream clip on the
    // same track left by the removed span so no gap is left where silence was.
    // Compressed tracks reflow by order in settleComposition, so leave them be.
    const rest = composition.layers
      .filter((l) => l.id !== layerId)
      .map((l) => {
        if (!compressed && l.trackId === layer.trackId && l.inPoint >= originalOut) {
          return { ...l, inPoint: l.inPoint - removedFrames, outPoint: l.outPoint - removedFrames };
        }
        return l;
      });

    const newComp = settleComposition({
      ...composition,
      layers: [...rest, ...newSegmentLayers],
    });
    const newSel: SelectionState = sel(newSegmentLayers.map((l) => l.id), newSegmentLayers[0].id);

    exec({
      label: 'Strip Silence',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });

    return newSegmentLayers.map((l) => l.id);
  },

  styleTextRange: (layerId, start, end, style) => {
    const layer = get().composition.layers.find((l) => l.id === layerId);
    if (!layer || layer.type !== 'text') return;
    get().updateLayerProperty(layerId, 'content.spans', styleSpansRange(layer.content.spans, start, end, style));
  },

  styleTextWord: (layerId, wordIndex, style, exclusive) => {
    const layer = get().composition.layers.find((l) => l.id === layerId);
    if (!layer || layer.type !== 'text') return;
    const raw = layer.content.spans.map((sp) => sp.text).join('');
    const w = wordRanges(raw)[Math.floor(wordIndex)];
    if (!w) return;
    const from = exclusive ? clearSpanStyles(layer.content.spans) : layer.content.spans;
    get().updateLayerProperty(layerId, 'content.spans', styleSpansRange(from, w.start, w.end, style));
  },

  clearTextStyles: (layerId) => {
    const layer = get().composition.layers.find((l) => l.id === layerId);
    if (!layer || layer.type !== 'text' || layer.content.spans.length < 2) return;
    get().updateLayerProperty(layerId, 'content.spans', clearSpanStyles(layer.content.spans));
  },

  explodeTextLayer: (layerId, splitMode, staggerFrames) => {
    const { composition, selection } = get();
    const source = composition.layers.find((l) => l.id === layerId);
    if (!source || source.type !== 'text') return;

    // All layout/measurement runs locally up front; we only commit once.
    const elements = computeExplodeElements(source, splitMode, source.inPoint);
    if (!elements || elements.length === 0) return;

    const oldComp = composition;
    const oldSel = selection;

    // Each clip gets its own track in a pyramid/staircase arrangement so they
    // don't overlap. Tracks stack starting at the source's order.
    const sourceTrack = composition.tracks.find((t) => t.id === source.trackId);
    const baseOrder = sourceTrack
      ? sourceTrack.order
      : composition.tracks.filter((t) => t.type !== 'audio').reduce((m, t) => Math.max(m, t.order), -1) + 1;

    const baseName = source.name;
    const newTracks: Track[] = [];
    const generated: Layer[] = elements.map((el, i) => {
      const shift = Math.round(el.index * staggerFrames);
      const clone = cloneTextLayerForExplode(source, el.deltaX, el.deltaY, shift);
      clone.name = `${baseName} ${el.index + 1}`;
      clone.content = { spans: [{ text: el.content, style: clone.content.spans[0].style }] };
      const track = createTrack(`${baseName} ${el.index + 1}`, 'text', baseOrder + i);
      newTracks.push(track);
      clone.trackId = track.id;
      return clone;
    });

    const newComp = settleComposition({
      ...composition,
      tracks: [...composition.tracks, ...newTracks],
      layers: [...composition.layers.filter((l) => l.id !== layerId), ...generated],
    });
    const newSel: SelectionState = sel(generated.map((l) => l.id), generated[0].id);

    exec({
      label: 'Text Motion Control',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });

    persistExplodeGroup({
      projectId: useProjectStore.getState().activeProjectId,
      groupId: newTracks[0]?.id ?? '',
      originalClipId: layerId,
      splitMode,
      staggerFrames,
      clipCount: generated.length,
    });
  },

  addVideo: async (file: File, projectId: string, playbackMode: VideoPlaybackMode = 'wait') => {
    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;

    const { assetId, metadata } = await mediaAssetManager.importVideo(file, projectId);

    const x = composition.settings.width / 2;
    const y = composition.settings.height / 2;
    const videoCount = composition.layers.filter((l) => l.type === 'video').length;
    const name = file.name.replace(/\.[^.]+$/, '') || `Video ${videoCount + 1}`;

    const videoDurationFrames = Math.ceil(metadata.duration * composition.settings.frameRate);

    const layer = createVideoLayer(
      name,
      x, y,
      assetId,
      metadata.width,
      metadata.height,
      metadata.duration,
      metadata.frameRate,
      videoDurationFrames,
      playbackMode,
      DEFAULT_PROXY_SCALE
    );

    const newComp = settleComposition(ensureLayerHasTrack({ ...composition, layers: [...composition.layers, layer] }, layer));
    const newSel: SelectionState = sel([layer.id], layer.id);

    exec({
      label: 'Add Video',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });

  },

  addImage: async (file: File, projectId: string) => {
    // An animated GIF/WebP/APNG/AVIF becomes a VIDEO layer so it plays; a still image stays an image.
    // Cheap mime/ext gate first, so a plain PNG/JPEG doesn't pay a full-file ImageDecoder probe.
    // (addVideoFromAsset is its own undoable command, so we return before the image command below.)
    if (isAnimatableImage(file) && await isAnimatedImage(file)) {
      const { assetId } = await mediaAssetManager.importAnimatedImage(file, projectId);
      const { composition } = get();
      get().addVideoFromAsset(assetId, composition.settings.width / 2, composition.settings.height / 2);
      return;
    }

    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;

    const { assetId, metadata } = await mediaAssetManager.importImage(file, projectId);

    const x = composition.settings.width / 2;
    const y = composition.settings.height / 2;

    const layer = createImageLayer(
      file.name.replace(/\.[^.]+$/, '') || `Image ${composition.layers.filter((l) => l.type === 'image').length + 1}`,
      x, y,
      assetId,
      metadata.width,
      metadata.height,
      metadata.format,
      metadata.fileSize,
      defaultClipFrames(composition)
    );

    const newComp = settleComposition(ensureLayerHasTrack({ ...composition, layers: [...composition.layers, layer] }, layer));
    const newSel: SelectionState = sel([layer.id], layer.id);

    exec({
      label: 'Add Image',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
    maybePromptImageSize(layer.id, metadata, composition.settings.width, composition.settings.height);
  },

  addImageFromAsset: (assetId, x, y) => {
    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;

    const meta = mediaAssetManager.getImageMetadata(assetId);
    if (!meta) {
      // Image decodes lazily now - if its metadata isn't ready, decode then retry this insert once.
      void mediaAssetManager.ensureImageMetadata(assetId).then((m) => { if (m) get().addImageFromAsset(assetId, x, y); });
      return;
    }
    const asset = mediaAssetManager.getAsset(assetId);
    const name = asset?.name?.replace(/\.[^.]+$/, '') || 'Image';

    const layer = createImageLayer(
      name,
      x, y,
      assetId,
      meta.width,
      meta.height,
      meta.format,
      meta.fileSize,
      defaultClipFrames(composition)
    );

    const newComp = settleComposition(ensureLayerHasTrack({ ...composition, layers: [...composition.layers, layer] }, layer));
    const newSel: SelectionState = sel([layer.id], layer.id);

    exec({
      label: 'Add Image',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
    maybePromptImageSize(layer.id, meta, composition.settings.width, composition.settings.height);
  },

  fitLayerToCanvas: (layerId) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer) return;
    const cw = composition.settings.width, ch = composition.settings.height;
    const sw = layer.type === 'image' ? layer.image.sourceWidth : layer.type === 'video' ? layer.video.sourceWidth : 0;
    const sh = layer.type === 'image' ? layer.image.sourceHeight : layer.type === 'video' ? layer.video.sourceHeight : 0;
    if (sw <= 0 || sh <= 0) return;
    const fit = Math.min(cw / sw, ch / sh);
    const oldComp = composition;
    const newLayers = composition.layers.map((l) =>
      l.id === layerId
        ? { ...l, transform: { ...l.transform, scale: { ...l.transform.scale, defaultValue: [fit, fit] as Vec2, keyframes: [] } } } as Layer
        : l,
    );
    const newComp = settleComposition({ ...composition, layers: newLayers });
    exec({
      label: 'Fit Image to Canvas',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  addImageAsBackground: (assetId) => {
    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;
    const meta = mediaAssetManager.getImageMetadata(assetId);
    if (!meta) {
      void mediaAssetManager.ensureImageMetadata(assetId).then((m) => { if (m) get().addImageAsBackground(assetId); });
      return;
    }
    const asset = mediaAssetManager.getAsset(assetId);
    const name = asset?.name?.replace(/\.[^.]+$/, '') || 'Background';
    const { width: cw, height: ch } = composition.settings;
    const layer = createImageLayer(name, cw / 2, ch / 2, assetId, meta.width, meta.height, meta.format, meta.fileSize, defaultClipFrames(composition));
    const cover = Math.max(cw / meta.width, ch / meta.height);
    layer.transform.scale.defaultValue = [cover, cover];
    layer.locked = true;
    // Index order = paint order with 0 on top, so appending puts it at the back.
    const newComp = settleComposition(ensureLayerHasTrack({ ...composition, layers: [...composition.layers, layer] }, layer));
    const newSel: SelectionState = sel([layer.id], layer.id);
    exec({
      label: 'Set as Background',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  addImageFitCanvas: (assetId) => {
    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;
    const meta = mediaAssetManager.getImageMetadata(assetId);
    if (!meta) {
      void mediaAssetManager.ensureImageMetadata(assetId).then((m) => { if (m) get().addImageFitCanvas(assetId); });
      return;
    }
    const asset = mediaAssetManager.getAsset(assetId);
    const name = asset?.name?.replace(/\.[^.]+$/, '') || 'Image';
    const { width: cw, height: ch } = composition.settings;
    const layer = createImageLayer(name, cw / 2, ch / 2, assetId, meta.width, meta.height, meta.format, meta.fileSize, defaultClipFrames(composition));
    const contain = Math.min(cw / meta.width, ch / meta.height);
    layer.transform.scale.defaultValue = [contain, contain];
    const newComp = settleComposition(ensureLayerHasTrack({ ...composition, layers: [...composition.layers, layer] }, layer));
    const newSel: SelectionState = sel([layer.id], layer.id);
    exec({
      label: 'Fit to Canvas',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  cropImageAsset: (assetId) => {
    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;
    const meta = mediaAssetManager.getImageMetadata(assetId);
    if (!meta) {
      void mediaAssetManager.ensureImageMetadata(assetId).then((m) => { if (m) get().cropImageAsset(assetId); });
      return;
    }
    const asset = mediaAssetManager.getAsset(assetId);
    const name = asset?.name?.replace(/\.[^.]+$/, '') || 'Image';
    const { width: cw, height: ch } = composition.settings;
    const layer = createImageLayer(name, cw / 2, ch / 2, assetId, meta.width, meta.height, meta.format, meta.fileSize, defaultClipFrames(composition));
    const contain = Math.min(cw / meta.width, ch / meta.height);
    layer.transform.scale.defaultValue = [contain, contain];
    // Full-extent rectangle mask centered on the image - a no-op crop the user
    // drags inward. Sized to the displayed (scaled) image.
    const mask = createMask('rectangle', cw / 2, ch / 2, meta.width * contain, meta.height * contain);
    layer.masks = [mask];
    const newComp = settleComposition(ensureLayerHasTrack({ ...composition, layers: [...composition.layers, layer] }, layer));
    const newSel: SelectionState = sel([layer.id], layer.id);
    exec({
      label: 'Crop Image',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  enableLayerEffect: (layerId, kind) => {
    const layer = get().composition.layers.find((l) => l.id === layerId);
    if (!layer) return;
    const current = (layer as unknown as Record<'shadow' | 'glow' | 'blur', { enabled?: boolean } | undefined>)[kind];
    if (current?.enabled) return; // already on - keep the user's existing params
    const def = kind === 'shadow' ? DEFAULT_SHADOW : kind === 'glow' ? defaultGlowFor(layer) : DEFAULT_BLUR;
    // updateLayerProperty is itself undoable.
    get().updateLayerProperty(layerId, kind, current ? { ...current, enabled: true } : def);
  },

  applyAlignResults: (results, label) => {
    if (results.length === 0) return;
    const { composition } = get();
    const oldComp = composition;
    const frame = useTimelineStore.getState().currentFrame;
    const byId = new Map(results.map((r) => [r.layerId, r.newPosition]));
    // Matches MultiSelectInspector's apply: set the base position, and if the
    // layer is animated, retarget the keyframe at the current frame too.
    const newLayers = composition.layers.map((l) => {
      const np = byId.get(l.id);
      if (!np || !('transform' in l) || !l.transform) return l;
      const pos = l.transform.position;
      return {
        ...l,
        transform: {
          ...l.transform,
          position: {
            ...pos,
            defaultValue: np,
            keyframes: pos.keyframes.length > 0
              ? pos.keyframes.map((kf) => (kf.frame === frame ? { ...kf, value: np } : kf))
              : [],
          },
        },
      } as Layer;
    });
    const newComp = { ...composition, layers: newLayers };
    exec({ label, execute: () => set({ composition: newComp }), undo: () => set({ composition: oldComp }) });
  },

  tidyUpSelection: () => {
    const { composition, selection } = get();
    const layers = composition.layers.filter((l) => selection.selectedIds.includes(l.id));
    if (layers.length < 2) return;
    const frame = useTimelineStore.getState().currentFrame;
    const boxes = layers.map((l) => getLayerBounds(l, frame)).filter((x): x is LayerBounds => x !== null);
    // Reuses the undoable align pipeline (keyframe retarget + one 'Tidy Up' undo entry).
    get().applyAlignResults(computeTidyUp(boxes), 'Tidy Up');
  },

  convertShapeToPath: (layerId) => {
    const { composition } = get();
    const oldComp = composition;
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer || layer.type !== 'shape' || layer.shape.type === 'polygon') return;
    const shape = layer.shape;
    const frame = useTimelineStore.getState().currentFrame;
    const vertices = shapeToPathVertices(shape, frame);
    if (vertices.length < 3) return;
    const poly: PolygonShape = {
      type: 'polygon',
      vertices,
      closed: true,
      fillColor: shape.fillColor,
      strokeColor: shape.strokeColor,
      strokeWidth: shape.strokeWidth,
    };
    const newLayers = composition.layers.map((l) => (l.id === layerId ? { ...l, shape: poly } : l));
    const newComp = { ...composition, layers: newLayers };
    exec({ label: 'Object to Path', execute: () => set({ composition: newComp }), undo: () => set({ composition: oldComp }) });
  },

  reverseShapePath: (layerId) => {
    const { composition } = get();
    const oldComp = composition;
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer || layer.type !== 'shape' || layer.shape.type !== 'polygon') return;
    const newShape = { ...layer.shape, vertices: reversePathVertices(layer.shape.vertices) };
    const newLayers = composition.layers.map((l) => (l.id === layerId ? { ...l, shape: newShape } : l));
    exec({ label: 'Reverse Path', execute: () => set({ composition: { ...composition, layers: newLayers } }), undo: () => set({ composition: oldComp }) });
  },

  simplifyShapePath: (layerId, tolerance) => {
    const { composition } = get();
    const oldComp = composition;
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer || layer.type !== 'shape' || layer.shape.type !== 'polygon') return;
    const simplified = simplifyPathVertices(layer.shape.vertices, tolerance);
    if (simplified.length === layer.shape.vertices.length) return;
    const newShape = { ...layer.shape, vertices: simplified };
    const newLayers = composition.layers.map((l) => (l.id === layerId ? { ...l, shape: newShape } : l));
    exec({ label: 'Simplify Path', execute: () => set({ composition: { ...composition, layers: newLayers } }), undo: () => set({ composition: oldComp }) });
  },

  booleanSelectedShapes: (op) => {
    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;
    const ids = selection.selectedIds.filter((id) => composition.layers.find((l) => l.id === id)?.type === 'shape');
    if (ids.length < 2) return;
    const frame = useTimelineStore.getState().currentFrame;
    // Order operands bottom-of-stack first (by track z-order). Subtract/difference
    // then cuts the upper shapes out of the bottom survivor, and the result inherits
    // a predictable fill - matching Figma/Illustrator/Affinity, which all subtract
    // top-from-bottom by STACKING order (not selection order).
    const trackOrder = new Map(composition.tracks.map((t) => [t.id, t.order]));
    const zOf = (id: string) => { const l = composition.layers.find((x) => x.id === id); return l?.trackId ? (trackOrder.get(l.trackId) ?? 0) : 0; };
    const orderedIds = [...ids].sort((a, b) => zOf(a) - zOf(b)); // ascending order = bottom → top
    const results = booleanLayers(op, composition.layers, orderedIds, frame);
    if (results.length === 0) return;
    // Fill/stroke inheritance: the bottom survivor for Subtract, else the top shape
    // (Figma's rule for Union / Intersect / Exclude).
    const appearanceId = op === 'difference' ? orderedIds[0] : orderedIds[orderedIds.length - 1];
    const appShape = (composition.layers.find((l) => l.id === appearanceId) as ShapeLayer).shape;
    const labels: Record<BooleanOp, string> = { union: 'Union', intersection: 'Intersection', difference: 'Difference', xor: 'Exclusion' };
    const newLayers = results.map((res, i) => {
      const nl = createPolygonLayer(`${labels[op]} ${i + 1}`, res.position[0], res.position[1], res.vertices, true, appShape.fillColor, defaultClipFrames(composition));
      if (nl.type === 'shape' && nl.shape.type === 'polygon') nl.shape.strokeColor = appShape.strokeColor;
      return nl;
    });
    // Boolean ops REPLACE their inputs (Pathfinder-style). A live, non-destructive
    // boolean group (Figma/Sketch/Illustrator/Affinity) is deferred to M22.
    const remaining = composition.layers.filter((l) => !ids.includes(l.id));
    let comp: Composition = { ...composition, layers: [...remaining, ...newLayers] };
    for (const nl of newLayers) comp = ensureLayerHasTrack(comp, nl);
    comp = settleComposition(comp);
    const newSel: SelectionState = sel(newLayers.map((l) => l.id), newLayers[0].id);
    exec({ label: labels[op], execute: () => set({ composition: comp, selection: newSel }), undo: () => set({ composition: oldComp, selection: oldSel }) });
  },

  addShapeModifier: (layerId, type) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer || layer.type !== 'shape') return;
    const oldComp = composition;
    const mod = createShapeModifier(type);
    const newLayers = composition.layers.map((l) =>
      l.id === layerId && l.type === 'shape' ? { ...l, modifiers: [...(l.modifiers ?? []), mod] } : l,
    );
    const comp: Composition = { ...composition, layers: newLayers };
    exec({ label: 'Add Path Modifier', execute: () => set({ composition: comp }), undo: () => set({ composition: oldComp }) });
  },

  removeShapeModifier: (layerId, index) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer || layer.type !== 'shape' || !layer.modifiers || index < 0 || index >= layer.modifiers.length) return;
    const oldComp = composition;
    const newLayers = composition.layers.map((l) => {
      if (l.id !== layerId || l.type !== 'shape' || !l.modifiers) return l;
      const modifiers = l.modifiers.filter((_, i) => i !== index);
      return { ...l, modifiers: modifiers.length > 0 ? modifiers : undefined };
    });
    const comp: Composition = { ...composition, layers: newLayers };
    exec({ label: 'Remove Path Modifier', execute: () => set({ composition: comp }), undo: () => set({ composition: oldComp }) });
  },

  toggleShapeModifier: (layerId, index) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer || layer.type !== 'shape' || !layer.modifiers || index < 0 || index >= layer.modifiers.length) return;
    const oldComp = composition;
    const newLayers = composition.layers.map((l) => {
      if (l.id !== layerId || l.type !== 'shape' || !l.modifiers) return l;
      const modifiers = l.modifiers.map((m, i) => (i === index ? { ...m, enabled: !m.enabled } : m));
      return { ...l, modifiers };
    });
    const comp: Composition = { ...composition, layers: newLayers };
    exec({ label: 'Toggle Path Modifier', execute: () => set({ composition: comp }), undo: () => set({ composition: oldComp }) });
  },

  addPathPose: (layerId) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer || layer.type !== 'shape' || layer.shape.type !== 'polygon') return;
    const oldComp = composition;
    const frame = useTimelineStore.getState().currentFrame;
    const shape = layer.shape;
    const pose = {
      frame,
      vertices: shape.vertices.map((v) => ({
        position: [v.position[0], v.position[1]] as Vec2,
        handleIn: [v.handleIn[0], v.handleIn[1]] as Vec2,
        handleOut: [v.handleOut[0], v.handleOut[1]] as Vec2,
        vertexType: v.vertexType,
        ...(v.handleMode ? { handleMode: v.handleMode } : {}),
      })),
      closed: shape.closed,
    };
    const existing = shape.pathKeyframes ?? [];
    const kept = existing.filter((k) => k.frame !== frame);
    const pathKeyframes = [...kept, pose].sort((a, b) => a.frame - b.frame);
    const newLayers = composition.layers.map((l) =>
      l.id === layerId && l.type === 'shape' && l.shape.type === 'polygon'
        ? { ...l, shape: { ...l.shape, pathKeyframes } }
        : l,
    );
    const comp: Composition = { ...composition, layers: newLayers };
    exec({ label: 'Add Path Pose', execute: () => set({ composition: comp }), undo: () => set({ composition: oldComp }) });
  },

  removePathPose: (layerId, index) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer || layer.type !== 'shape' || layer.shape.type !== 'polygon' || !layer.shape.pathKeyframes) return;
    const kfs = layer.shape.pathKeyframes;
    if (index < 0 || index >= kfs.length) return;
    const oldComp = composition;
    const pathKeyframes = kfs.filter((_, i) => i !== index);
    const newLayers = composition.layers.map((l) =>
      l.id === layerId && l.type === 'shape' && l.shape.type === 'polygon'
        ? { ...l, shape: { ...l.shape, pathKeyframes: pathKeyframes.length > 0 ? pathKeyframes : undefined } }
        : l,
    );
    const comp: Composition = { ...composition, layers: newLayers };
    exec({ label: 'Remove Path Pose', execute: () => set({ composition: comp }), undo: () => set({ composition: oldComp }) });
  },

  setShapeDash: (layerId, dashArray) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer || layer.type !== 'shape' || layer.shape.type !== 'polygon') return;
    const oldComp = composition;
    const clean = dashArray.filter((d) => Number.isFinite(d) && d > 0);
    const newLayers = composition.layers.map((l) => {
      if (l.id !== layerId || l.type !== 'shape' || l.shape.type !== 'polygon') return l;
      if (clean.length === 0) {
        return { ...l, shape: { ...l.shape, strokeDash: undefined } };
      }
      // Keep the existing (possibly keyframed) offset; create one only when first enabling.
      const dashOffset = l.shape.dashOffset ?? createProperty('Dash Offset', 'number', 0);
      return { ...l, shape: { ...l.shape, strokeDash: clean, dashOffset } };
    });
    const comp: Composition = { ...composition, layers: newLayers };
    exec({ label: 'Set Dash Pattern', execute: () => set({ composition: comp }), undo: () => set({ composition: oldComp }) });
  },

  toggleShapeRepeater: (layerId) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer || layer.type !== 'shape') return;
    const oldComp = composition;
    const newLayers = composition.layers.map((l) => {
      if (l.id !== layerId || l.type !== 'shape') return l;
      const repeater = l.repeater ? { ...l.repeater, enabled: !l.repeater.enabled } : createShapeRepeater();
      return { ...l, repeater };
    });
    const comp: Composition = { ...composition, layers: newLayers };
    exec({ label: 'Toggle Repeater', execute: () => set({ composition: comp }), undo: () => set({ composition: oldComp }) });
  },

  flattenSelectedShapes: () => {
    const { composition, selection } = get();
    const ids = selection.selectedIds.filter((id) => composition.layers.find((l) => l.id === id)?.type === 'shape');
    if (ids.length === 0) return;
    // Single shape → bake it to an editable path (Figma's Flatten on one layer =
    // convert to vector). Already a polygon path → nothing to do.
    if (ids.length === 1) {
      const only = composition.layers.find((l) => l.id === ids[0]) as ShapeLayer;
      if (only.shape.type !== 'polygon') get().convertShapeToPath(ids[0]);
      return;
    }
    // 2+ → union into a single flattened path (destructive), one undo 'Flatten'.
    const oldComp = composition;
    const oldSel = selection;
    const frame = useTimelineStore.getState().currentFrame;
    const trackOrder = new Map(composition.tracks.map((t) => [t.id, t.order]));
    const zOf = (id: string) => { const l = composition.layers.find((x) => x.id === id); return l?.trackId ? (trackOrder.get(l.trackId) ?? 0) : 0; };
    const orderedIds = [...ids].sort((a, b) => zOf(a) - zOf(b));
    const results = booleanLayers('union', composition.layers, orderedIds, frame);
    if (results.length === 0) return;
    const appShape = (composition.layers.find((l) => l.id === orderedIds[orderedIds.length - 1]) as ShapeLayer).shape;
    const newLayers = results.map((res, i) => {
      const nl = createPolygonLayer(results.length > 1 ? `Flatten ${i + 1}` : 'Flatten', res.position[0], res.position[1], res.vertices, true, appShape.fillColor, defaultClipFrames(composition));
      if (nl.type === 'shape' && nl.shape.type === 'polygon') nl.shape.strokeColor = appShape.strokeColor;
      return nl;
    });
    const remaining = composition.layers.filter((l) => !ids.includes(l.id));
    let comp: Composition = { ...composition, layers: [...remaining, ...newLayers] };
    for (const nl of newLayers) comp = ensureLayerHasTrack(comp, nl);
    comp = settleComposition(comp);
    const newSel: SelectionState = sel(newLayers.map((l) => l.id), newLayers[0].id);
    exec({ label: 'Flatten', execute: () => set({ composition: comp, selection: newSel }), undo: () => set({ composition: oldComp, selection: oldSel }) });
  },

  compoundBooleanSelectedShapes: (op) => {
    const { composition, selection } = get();
    const ids = selection.selectedIds.filter((id) => composition.layers.find((l) => l.id === id)?.type === 'shape');
    if (ids.length < 2) return;
    const oldComp = composition;
    const oldSel = selection;
    const frame = useTimelineStore.getState().currentFrame;
    const trackOrder = new Map(composition.tracks.map((t) => [t.id, t.order]));
    const zOf = (id: string) => { const l = composition.layers.find((x) => x.id === id); return l?.trackId ? (trackOrder.get(l.trackId) ?? 0) : 0; };
    const orderedIds = [...ids].sort((a, b) => zOf(a) - zOf(b));
    const results = booleanLayersWithHoles(op, composition.layers, orderedIds, frame);
    if (results.length === 0) return;
    const appShape = (composition.layers.find((l) => l.id === orderedIds[orderedIds.length - 1]) as ShapeLayer).shape;
    const newLayers = results.map((res, i) => {
      const nl = createPolygonLayer(results.length > 1 ? `Compound ${i + 1}` : 'Compound', res.position[0], res.position[1], res.vertices, true, appShape.fillColor, defaultClipFrames(composition));
      if (nl.type === 'shape' && nl.shape.type === 'polygon') {
        nl.shape.strokeColor = appShape.strokeColor;
        if (res.holes.length > 0) { nl.shape.holes = res.holes; nl.shape.fillRule = 'evenodd'; }
      }
      return nl;
    });
    // Non-destructive: hide the sources (kept for re-edit), draw the compound result.
    const hidden = composition.layers.map((l) => (ids.includes(l.id) ? ({ ...l, visible: false } as Layer) : l));
    let comp: Composition = { ...composition, layers: [...hidden, ...newLayers] };
    for (const nl of newLayers) comp = ensureLayerHasTrack(comp, nl);
    comp = settleComposition(comp);
    const newSel: SelectionState = sel(newLayers.map((l) => l.id), newLayers[0].id);
    exec({ label: 'Compound Boolean', execute: () => set({ composition: comp, selection: newSel }), undo: () => set({ composition: oldComp, selection: oldSel }) });
  },

  outlineStroke: (layerId) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer || layer.type !== 'shape') return;
    const frame = useTimelineStore.getState().currentFrame;
    const shape = layer.shape;
    const width = evaluateNumber(shape.strokeWidth, frame);
    if (width <= 0) return;
    const centerline = shape.type === 'polygon' ? shape.vertices : shapeToPathVertices(shape, frame);
    const closed = shape.type === 'polygon' ? shape.closed : true;
    const cap = shape.type === 'polygon' ? (shape.lineCap ?? 'butt') : 'butt';
    const join = shape.type === 'polygon' ? (shape.lineJoin ?? 'miter') : 'miter';
    const result = computeStrokeOutline(centerline, closed, width, cap, join);
    if (!result) return;
    const oldComp = composition;
    const oldSel = get().selection;
    const pos = evaluateVec2(layer.transform.position, frame);
    const nl = createPolygonLayer(`${layer.name} Outline`, pos[0], pos[1], result.vertices, true, shape.strokeColor, defaultClipFrames(composition));
    if (nl.type === 'shape' && nl.shape.type === 'polygon') {
      nl.shape.strokeColor = [0, 0, 0, 0]; // the stroke became a fill
      nl.shape.strokeWidth = createProperty('Stroke Width', 'number', 0);
      if (result.holes.length > 0) { nl.shape.holes = result.holes; nl.shape.fillRule = 'evenodd'; }
    }
    const newComp = settleComposition(ensureLayerHasTrack({ ...composition, layers: [...composition.layers, nl] }, nl));
    const newSel: SelectionState = sel([nl.id], nl.id);
    exec({ label: 'Outline Stroke', execute: () => set({ composition: newComp, selection: newSel }), undo: () => set({ composition: oldComp, selection: oldSel }) });
  },

  outlineTextLayer: async (layerId) => {
    const layer = get().composition.layers.find((l) => l.id === layerId);
    if (!layer || layer.type !== 'text') return;
    const style = layer.content.spans[0]?.style;
    if (!style) return;
    if (!canOutlineFont(style.fontFamily)) {
      console.warn(`[outline] no bundled font for "${style.fontFamily}" - cannot create outlines`);
      return;
    }
    const frame = get().currentFrame;
    const transform = (t: string, s: string): string =>
      s === 'uppercase' ? t.toUpperCase() : s === 'lowercase' ? t.toLowerCase()
        : s === 'capitalize' ? t.replace(/\b\w/g, (c) => c.toUpperCase()) : t;
    const text = transform(layer.content.spans.map((sp) => sp.text).join(''), style.textTransform);
    if (!text.trim()) return;

    const align = layer.layoutConfig.horizontalAlign;
    const glyphs = await outlineText({
      text,
      fontFamily: style.fontFamily,
      fontWeight: style.fontWeight,
      fontSize: evaluateNumber(layer.animOverrides.fontSize, frame),
      lineHeight: evaluateNumber(layer.animOverrides.lineHeight, frame),
      letterSpacing: evaluateNumber(layer.animOverrides.letterSpacing, frame),
      textAlign: align === 'center' ? 'center' : align === 'right' ? 'right' : 'left',
    });
    if (!glyphs || glyphs.length === 0) return;

    // Re-read state - the font fetch was async and the doc may have changed.
    const oldComp = get().composition;
    const oldSel = get().selection;
    const src = oldComp.layers.find((l) => l.id === layerId);
    if (!src || src.type !== 'text') return;

    const pos = evaluateVec2(src.transform.position, frame);
    const strokeW = evaluateNumber(src.animOverrides.strokeWidth, frame);
    const dur = defaultClipFrames(oldComp);
    const group = createGroupLayer(`${src.name} Outlines`, pos[0], pos[1], dur);
    group.transform = JSON.parse(JSON.stringify(src.transform)); // preserve rotation/scale/anchor/opacity
    const children: Layer[] = glyphs.map((g, i) => {
      const poly = createPolygonLayer(`Glyph ${i + 1}`, g.center[0], g.center[1], g.contours[0], true, style.color, dur);
      if (poly.type === 'shape' && poly.shape.type === 'polygon') {
        poly.shape.strokeColor = style.strokeColor;
        poly.shape.strokeWidth = createProperty('Stroke Width', 'number', strokeW);
        if (g.contours.length > 1) { poly.shape.holes = g.contours.slice(1); poly.shape.fillRule = 'evenodd'; }
      }
      poly.parentId = group.id;
      return poly;
    });

    const remaining = oldComp.layers.filter((l) => l.id !== layerId);
    let comp: Composition = { ...oldComp, layers: [...remaining, group, ...children] };
    for (const nl of [group, ...children]) comp = ensureLayerHasTrack(comp, nl);
    comp = settleComposition(comp);
    const newSel: SelectionState = sel([group.id], group.id);
    exec({
      label: 'Outline Text',
      execute: () => set({ composition: comp, selection: newSel }),
      undo: () => set({ composition: oldComp, selection: oldSel }),
    });
  },

  addVideoFromAsset: (assetId, x, y, playbackMode: VideoPlaybackMode = 'wait') => {
    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;

    const meta = mediaAssetManager.getMetadata(assetId);
    if (!meta) return;
    const asset = mediaAssetManager.getAsset(assetId);
    const name = asset?.name?.replace(/\.[^.]+$/, '') || 'Video';

    const videoDurationFrames = Math.ceil(meta.duration * composition.settings.frameRate);

    const layer = createVideoLayer(
      name,
      x, y,
      assetId,
      meta.width,
      meta.height,
      meta.duration,
      meta.frameRate,
      videoDurationFrames,
      playbackMode,
      DEFAULT_PROXY_SCALE
    );

    const newComp = settleComposition(ensureLayerHasTrack({ ...composition, layers: [...composition.layers, layer] }, layer));
    const newSel: SelectionState = sel([layer.id], layer.id);

    exec({
      label: 'Add Video',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });

  },

  addVideoSubclip: (assetId, startSec, endSec) => {
    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;
    const meta = mediaAssetManager.getMetadata(assetId);
    if (!meta) return;
    const fps = composition.settings.frameRate;
    const s = Math.max(0, Math.min(startSec, meta.duration));
    const e = Math.max(s, Math.min(endSec, meta.duration));
    const subFrames = Math.max(1, Math.round((e - s) * fps));
    const asset = mediaAssetManager.getAsset(assetId);
    const name = `${asset?.name?.replace(/\.[^.]+$/, '') || 'Video'} (subclip)`;
    const cx = Math.round(composition.settings.width / 2);
    const cy = Math.round(composition.settings.height / 2);
    const layer = createVideoLayer(name, cx, cy, assetId, meta.width, meta.height, meta.duration, meta.frameRate, subFrames, 'wait', DEFAULT_PROXY_SCALE);
    // startOffset is in COMP frames (resolver: localFrame = frame - inPoint + startOffset,
    // then sourceFrame = localFrame/compFps * sourceFps), so start = startSec * compFps.
    layer.inPoint = 0;
    layer.outPoint = subFrames;
    layer.video.startOffset = Math.round(s * fps);
    const newComp = settleComposition(ensureLayerHasTrack({ ...composition, layers: [...composition.layers, layer] }, layer));
    const newSel: SelectionState = sel([layer.id], layer.id);
    exec({
      label: 'Create Subclip',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  addAudio: async (file: File, projectId: string) => {
    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;

    const { assetId, metadata } = await mediaAssetManager.importAudio(file, projectId);
    const audioDurationFrames = Math.ceil(metadata.duration * composition.settings.frameRate);

    const layer = createAudioLayer(
      file.name.replace(/\.[^.]+$/, '') || 'Audio',
      assetId,
      metadata.duration,
      metadata.sampleRate,
      metadata.channels,
      audioDurationFrames
    );

    const newComp = settleComposition(ensureLayerHasTrack({ ...composition, layers: [...composition.layers, layer] }, layer));
    const newSel: SelectionState = sel([layer.id], layer.id);

    exec({
      label: 'Add Audio',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  addAudioFromAsset: (assetId) => {
    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;

    const meta = mediaAssetManager.getAudioMetadata(assetId);
    if (!meta) return;
    const asset = mediaAssetManager.getAsset(assetId);
    const name = asset?.name?.replace(/\.[^.]+$/, '') || 'Audio';

    const audioDurationFrames = Math.ceil(meta.duration * composition.settings.frameRate);

    const layer = createAudioLayer(
      name,
      assetId,
      meta.duration,
      meta.sampleRate,
      meta.channels,
      audioDurationFrames
    );

    const newComp = settleComposition(ensureLayerHasTrack({ ...composition, layers: [...composition.layers, layer] }, layer));
    const newSel: SelectionState = sel([layer.id], layer.id);

    exec({
      label: 'Add Audio',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  placeAudioClip: (assetId, opts = {}) => {
    const { composition, selection } = get();
    const meta = mediaAssetManager.getAudioMetadata(assetId);
    if (!meta) return null;
    const fps = composition.settings.frameRate;
    const startOffset = Math.max(0, Math.round(opts.startOffset ?? 0));
    const available = Math.max(1, Math.ceil(meta.duration * fps) - startOffset);
    const durationFrames = Math.max(1, Math.round(opts.durationFrames ?? available));
    const inPoint = Math.round(opts.inPoint ?? 0);
    const asset = mediaAssetManager.getAsset(assetId);
    const name = (opts.name && opts.name.trim()) || asset?.name?.replace(/\.[^.]+$/, '') || 'Audio';
    const layer = createAudioLayer(name, assetId, meta.duration, meta.sampleRate, meta.channels, durationFrames);
    layer.inPoint = inPoint;
    layer.outPoint = inPoint + durationFrames;
    layer.audio.startOffset = startOffset;
    if (typeof opts.volume === 'number' && Number.isFinite(opts.volume)) layer.audio.volume = { ...layer.audio.volume, defaultValue: Math.max(0, Math.min(2, opts.volume)) };
    let layers = composition.layers;
    if (opts.fromVideoLayerId) {
      const src = layers.find((l) => l.id === opts.fromVideoLayerId);
      if (src && src.type === 'video') {
        if (src.video.volume) layer.audio.volume = { ...structuredClone(src.video.volume), name: 'Volume' };
        layers = layers.map((l) => (l.id === src.id && l.type === 'video' ? { ...l, video: { ...l.video, muted: true } } : l));
      }
    }
    const newComp = settleComposition(ensureLayerHasTrack({ ...composition, layers: [...layers, layer] }, layer));
    const newSel: SelectionState = sel([layer.id], layer.id);
    const oldComp = composition;
    const oldSel = selection;
    exec({
      label: opts.fromVideoLayerId ? 'Extract Audio' : 'Place Audio',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
    return layer.id;
  },

  addSilhouetteMatteLayer: (sourceLayerId, matteAssetId, opts = {}) => {
    const { composition, selection } = get();
    const src = composition.layers.find((l) => l.id === sourceLayerId);
    if (!src || src.type !== 'video') return null;
    if (!mediaAssetManager.getAsset(matteAssetId)) return null;
    const clone = JSON.parse(JSON.stringify(src)) as VideoLayer;
    processAnimatables(clone, null);
    const matte = toMatteLayer(clone, matteAssetId, uid(), (opts.name && opts.name.trim()) || `${src.name} matte`);
    // Its own absolute top track first: a layer without a track sorts at order 0 and could already count
    // as "directly above" the clip, which would leave it trackless. placeMatteAbove then moves it onto a
    // new track directly above the clip; the emptied top track is pruned by the settle pass.
    const topOrder = composition.tracks.reduce((m, t) => Math.min(m, t.order), 0) - 1;
    const temp: Track = { ...createTrack('video track', 'video', topOrder), compressed: false };
    matte.trackId = temp.id;
    const staged: Composition = { ...composition, tracks: [...composition.tracks, temp], layers: [...composition.layers, matte] };
    const placed = placeMatteAbove(staged, src.id, matte.id, createTrack, (l) => layerTypeToTrackType(l.type));
    if (!placed) return null;
    const mode: TrackMatteMode = opts.invert ? 'lumaInv' : 'luma';
    const layers = opts.mode === 'layer' ? placed.layers : placed.layers.map((l) => (l.id === src.id ? ({ ...l, trackMatte: mode } as Layer) : l));
    const newComp = settleComposition({ ...placed, layers });
    const newSel: SelectionState = sel([matte.id], matte.id);
    const oldComp = composition;
    const oldSel = selection;
    exec({
      label: opts.mode === 'layer' ? 'Add Silhouette Matte Layer' : 'Add Silhouette Matte',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
    return matte.id;
  },

  setClipVolume: (layerId, volume) => {
    const { composition } = get();
    const v = Math.max(0, Math.min(2, Number.isFinite(volume) ? volume : 1));
    const target = composition.layers.find((l) => l.id === layerId);
    if (!target || (target.type !== 'audio' && target.type !== 'video')) return;
    const layers = composition.layers.map((l) => {
      if (l.id !== layerId) return l;
      if (l.type === 'audio') return { ...l, audio: { ...l.audio, volume: { ...l.audio.volume, defaultValue: v } } };
      if (l.type === 'video') return { ...l, video: { ...l.video, volume: { ...(l.video.volume ?? createProperty('Volume', 'number', 1)), defaultValue: v } } };
      return l;
    });
    const oldComp = composition;
    const newComp = { ...composition, layers };
    exec({
      label: 'Set Volume',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  setMasterLimiter: (patch) => {
    const { composition } = get();
    const cur = composition.settings.masterLimiter ?? {};
    const next: MasterLimiterSettings = { ...cur };
    if (typeof patch.enabled === 'boolean') next.enabled = patch.enabled;
    if (typeof patch.ceilingDb === 'number' && Number.isFinite(patch.ceilingDb)) next.ceilingDb = Math.max(-24, Math.min(0, patch.ceilingDb));
    const oldComp = composition;
    const newComp = { ...composition, settings: { ...composition.settings, masterLimiter: next } };
    exec({
      label: 'Master Limiter',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  removeLayer: (id) => {
    get().removeLayers([id]);
  },

  // Batch delete: removes the entire selection (plus any group descendants) in a
  // single undoable operation. One settle pass handles track pruning, compressed
  // reflow, and duration recalculation; selection is cleared of dangling refs.
  removeLayers: (ids) => {
    const { composition, selection } = get();
    if (ids.length === 0) return;

    const oldComp = composition;
    const oldSel = selection;

    const idsToRemove = new Set<string>();
    for (const id of ids) {
      const layer = composition.layers.find((l) => l.id === id);
      if (!layer) continue;
      idsToRemove.add(id);
      if (layer.type === 'group') {
        for (const d of getDescendants(id, composition.layers)) idsToRemove.add(d.id);
      }
    }
    if (idsToRemove.size === 0) return;

    // Asset-level teardown (scheduler registration + audio element) must only run
    // when NO SURVIVING layer still references that asset - deleting one of two
    // clips that share a source (e.g. the two halves of a Split) would otherwise
    // freeze the survivor's video and kill its audio. The texture is layer-level,
    // so it's always safe to destroy. Dedupe per asset so deleting BOTH twins at
    // once doesn't over-release the audio refcount.
    const survivingVideoAssetIds = new Set<string>();
    for (const l of composition.layers) {
      if (l.type === 'video' && !idsToRemove.has(l.id)) {
        survivingVideoAssetIds.add(l.video.assetId);
        // B98: a surviving clip's flow bake asset is still drawn inside its range.
        if (l.video.flowBake) survivingVideoAssetIds.add(l.video.flowBake.assetId);
      }
    }
    const tornDownAssetIds = new Set<string>();
    for (const id of idsToRemove) {
      const layer = composition.layers.find((l) => l.id === id);
      if (layer?.type === 'video') {
        videoTextureCache.destroyLayer(layer.id);
        const assetId = layer.video.assetId;
        if (!survivingVideoAssetIds.has(assetId) && !tornDownAssetIds.has(assetId)) {
          tornDownAssetIds.add(assetId);
          frameScheduler.unregisterAsset(assetId);
          videoAudioPlayer.releaseRef(assetId);
        }
      }
    }

    const newLayers = composition.layers.filter((l) => !idsToRemove.has(l.id));
    const newComp = settleComposition({ ...composition, layers: newLayers });
    const newSel: SelectionState = sel([]);

    exec({
      label: idsToRemove.size > 1 ? 'Delete Layers' : 'Delete Layer',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  updateLayerProperty: (layerId, rawPath, rawValue) => {
    // Mixed-style text (accent word): an edit of the base span's style restyles every base span, not
    // just the first piece (core/textRuns.ts setBaseSpanStyle). Single-span text: unchanged.
    let path = rawPath;
    let value = rawValue;
    const baseStyle = /^content\.spans\[0\]\.style\.(\w+)$/.exec(rawPath);
    if (baseStyle) {
      const target = get().composition.layers.find((l) => l.id === layerId);
      if (target && target.type === 'text' && target.content.spans.length > 1) {
        path = 'content.spans';
        value = setBaseSpanStyle(target.content.spans, baseStyle[1] as keyof TextSpanStyle, rawValue);
      }
    }
    // B72: every text consumer (resolver, scene graph, overlays, snapping) reads animOverrides.lineHeight, so a
    // write to the base span's lineHeight (what agents, kits and the style JSON use) also lands there while that
    // override is unkeyed. Before this the span value was silently ignored.
    const applyEdit = (l: Layer): Layer => mirrorSpanLineHeight(deepSet(l, path, value) as Layer, rawPath, rawValue);
    const history = useHistoryStore.getState();
    if (history.isUndoing || history.isBatching) {
      const { composition } = get();
      const layers = composition.layers.map((layer) => {
        if (layer.id !== layerId) return layer;
        return applyEdit(layer);
      });
      set({ composition: { ...composition, layers } });
      return;
    }

    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer) return;

    const oldComp = composition;

    const newLayers = composition.layers.map((l) => {
      if (l.id !== layerId) return l;
      return applyEdit(l);
    });
    let newComp = { ...composition, layers: newLayers };
    // B65: an in-point typed on a clip of a magnetic track would be packed back by the next settle pass (and
    // by a reload), so the track turns absolute first; no other clip changes time.
    if (path === 'inPoint' && layer.trackId && value !== layer.inPoint) {
      const track = composition.tracks.find((t) => t.id === layer.trackId);
      if (track && isTrackCompressed(track)) newComp = withTrackCompression(newComp, track.id, false);
    }

    exec({
      label: 'Update Property',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  // 2.5D (M3) - flip a layer's 3D switch. Enabling ensures the depth transform props
  // (positionZ / rotationX / rotationY) exist so the inspector can show + keyframe them; the
  // props are left in place when disabling (all 0 → the 2D affine path is byte-identical).
  toggleLayer3D: (layerId) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer || layer.type === 'camera' || layer.type === 'group' || layer.type === 'audio') return;
    const oldComp = composition;
    const next = !layer.is3D;
    const newLayers = composition.layers.map((l) => {
      if (l.id !== layerId) return l;
      const t = l.transform;
      const transform = next
        ? {
            ...t,
            positionZ: t.positionZ ?? createProperty('Z Position', 'number', 0),
            rotationX: t.rotationX ?? createProperty('X Rotation', 'number', 0),
            rotationY: t.rotationY ?? createProperty('Y Rotation', 'number', 0),
          }
        : t;
      return { ...l, is3D: next, transform } as Layer;
    });
    const newComp = { ...composition, layers: newLayers };
    exec({
      label: next ? 'Enable 3D Layer' : 'Disable 3D Layer',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  convertSelectionTo3D: () => {
    const { composition, selection } = get();
    const ids = selection.selectedIds.length > 0 ? selection.selectedIds : (selection.activeId ? [selection.activeId] : []);
    const canBe3D = (l: Layer) => l.type !== 'camera' && l.type !== 'group' && l.type !== 'audio';
    const targetIds = new Set(composition.layers.filter((l) => ids.includes(l.id) && canBe3D(l) && !l.is3D).map((l) => l.id));
    if (targetIds.size === 0) return;
    const oldComp = composition;
    const newLayers = composition.layers.map((l) => {
      if (!targetIds.has(l.id)) return l;
      const t = l.transform;
      return {
        ...l,
        is3D: true,
        transform: {
          ...t,
          positionZ: t.positionZ ?? createProperty('Z Position', 'number', 0),
          rotationX: t.rotationX ?? createProperty('X Rotation', 'number', 0),
          rotationY: t.rotationY ?? createProperty('Y Rotation', 'number', 0),
        },
      } as Layer;
    });
    const newComp = { ...composition, layers: newLayers };
    exec({
      label: `Convert ${targetIds.size} Layer${targetIds.size === 1 ? '' : 's'} to 3D`,
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  setLayerEffectParam: (layerId, type, paramIndex, value, defaults = []) => {
    const applyToLayer = (layer: Layer): Layer => {
      if (!hasEffectStack(layer)) return layer;
      const effects = layer.effects ? layer.effects.slice() : [];
      const idx = effects.findIndex((e) => e.type === type);
      // B91: a new effect without `defaults` (and any missing param) takes the registry defaults, not 0
      // (a 0 gamma / radius / scale made several effects collapse when an agent set only one param).
      const reg = getEffectDefByType(type)?.defaults ?? [];
      const params = idx >= 0 ? effects[idx].params.slice() : (defaults.length ? defaults.slice() : reg.slice());
      while (params.length <= paramIndex) params.push(reg[params.length] ?? 0);
      params[paramIndex] = value;
      if (idx >= 0) {
        effects[idx] = { ...effects[idx], params };
      } else {
        effects.push({ type, enabled: true, params });
      }
      return { ...layer, effects };
    };

    const { composition } = get();
    const history = useHistoryStore.getState();
    if (history.isUndoing || history.isBatching) {
      set({ composition: { ...composition, layers: composition.layers.map((l) => (l.id === layerId ? applyToLayer(l) : l)) } });
      return;
    }
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer || !hasEffectStack(layer)) return;
    const oldComp = composition;
    const newComp = { ...composition, layers: composition.layers.map((l) => (l.id === layerId ? applyToLayer(l) : l)) };
    exec({
      label: 'Adjust Filter',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  removeLayerEffect: (layerId, type) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer || !hasEffectStack(layer) || !layer.effects?.some((e) => e.type === type)) return;
    const oldComp = composition;
    const newComp = {
      ...composition,
      layers: composition.layers.map((l) => {
        if (l.id !== layerId || !hasEffectStack(l)) return l;
        return { ...l, effects: (l.effects ?? []).filter((e) => e.type !== type) };
      }),
    };
    exec({
      label: 'Remove Filter',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  reorderLayerEffect: (layerId, type, direction) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer || !hasEffectStack(layer) || !layer.effects) return;
    const idx = layer.effects.findIndex((e) => e.type === type);
    if (idx < 0) return;
    const target = direction === 'up' ? idx - 1 : idx + 1;
    if (target < 0 || target >= layer.effects.length) return;
    const oldComp = composition;
    const newComp = {
      ...composition,
      layers: composition.layers.map((l) => {
        if (l.id !== layerId || !hasEffectStack(l)) return l;
        const effects = (l.effects ?? []).slice();
        [effects[idx], effects[target]] = [effects[target], effects[idx]];
        return { ...l, effects };
      }),
    };
    exec({
      label: 'Reorder Effect',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  toggleLayerEffect: (layerId, type) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer || !hasEffectStack(layer) || !layer.effects?.some((e) => e.type === type)) return;
    const oldComp = composition;
    const newComp = {
      ...composition,
      layers: composition.layers.map((l) => {
        if (l.id !== layerId || !hasEffectStack(l)) return l;
        return { ...l, effects: (l.effects ?? []).map((e) => (e.type === type ? { ...e, enabled: !e.enabled } : e)) };
      }),
    };
    exec({
      label: 'Toggle Effect',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  setLayerEffects: (layerId, effects) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer || !hasEffectStack(layer)) return;
    const oldComp = composition;
    const cloned = cloneEffectStack(effects);
    const newComp = {
      ...composition,
      layers: composition.layers.map((l) => (l.id === layerId && hasEffectStack(l) ? { ...l, effects: cloned } : l)),
    };
    exec({
      label: 'Apply Effect Preset',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  setLayerParent: (childId, parentId) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === childId);
    if (!layer) return;
    if (layer.parentId === parentId) return;
    if (!canParentTo(childId, parentId, composition.layers)) return;

    const oldComp = composition;
    const newLayers = composition.layers.map((l) =>
      l.id === childId ? ({ ...l, parentId } as Layer) : l
    );
    const newComp = { ...composition, layers: newLayers };

    exec({
      label: 'Set Parent',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  addKeyframe: (layerId, propertyPath, frame, value) => {
    const history = useHistoryStore.getState();
    if (history.isUndoing || history.isBatching) {
      const { composition } = get();
      const layers = composition.layers.map((layer) => {
        if (layer.id !== layerId) return layer;
        const at = ensureKeyframeProperty(layer, propertyPath);
        if (!at) return layer;
        const prop = at.prop;
        const existing = prop.keyframes.findIndex((k: Keyframe) => k.frame === frame);
        let newKeyframes: Keyframe[];
        if (existing >= 0) {
          newKeyframes = prop.keyframes.map((k: Keyframe, i: number) => i === existing ? { ...k, value } : k);
        } else {
          newKeyframes = [...prop.keyframes, createKeyframe(frame, value)].sort((a, b) => a.frame - b.frame);
        }
        return deepSet(at.layer, `${at.path}.keyframes`, newKeyframes) as Layer;
      });
      set({ composition: { ...composition, layers } });
      return;
    }

    const { composition } = get();
    const oldComp = composition;

    const newLayers = composition.layers.map((layer) => {
      if (layer.id !== layerId) return layer;
      // B33/B47/B50: a colour / effect path creates its animated override track on first key.
      const at = ensureKeyframeProperty(layer, propertyPath);
      if (!at) return layer;
      const prop = at.prop;

      const existing = prop.keyframes.findIndex((k: Keyframe) => k.frame === frame);
      let newKeyframes: Keyframe[];
      if (existing >= 0) {
        newKeyframes = prop.keyframes.map((k: Keyframe, i: number) =>
          i === existing ? { ...k, value } : k
        );
      } else {
        newKeyframes = [...prop.keyframes, createKeyframe(frame, value)].sort(
          (a, b) => a.frame - b.frame
        );
      }

      return deepSet(at.layer, `${at.path}.keyframes`, newKeyframes) as Layer;
    });
    const newComp = { ...composition, layers: newLayers };

    exec({
      label: 'Add Keyframe',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  setKeyframes: (layerId, propertyPath, keyframes, merge) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer) throw new Error(`no layer with id "${layerId}"`);
    const at = ensureKeyframeProperty(layer, propertyPath);
    if (!at && /^transform\.(positionZ|rotationX|rotationY)$/.test(propertyPath)) throw new Error(`"${propertyPath}" exists on 3D layers only: make it a 3D card first (editor.toggleLayer3D); a camera layer is optional (without one the default camera frames the comp 1:1)`);
    if (!at && propertyPath.startsWith('cornerPin.')) throw new Error(`"${propertyPath}" needs a corner pin: call editor.setCornerPin(layerId, { topLeft, topRight, bottomRight, bottomLeft }) first`);
    if (!at && propertyPath.startsWith('glass.')) throw new Error(`"${propertyPath}" needs a glass material: call editor.setShapeGlass(layerId, { blur }) on a shape layer first`);
    if (!at && layer.type === 'scene3d') throw new Error(`"${propertyPath}" is not a keyframable channel of this 3D scene. Paths: scene3d.time (comp frames -> scene seconds), scene3d.camera.<targetX|targetY|targetZ|distance|azimuth|elevation|roll|fov> (comp frames), scene3d.nodes.<nodeId>.transform.<positionX..Z|rotationX..Z|scale|scaleX..Z> and .material.<opacity|emissiveIntensity>, scene3d.lights.<lightId>.intensity (scene frames)`);
    if (!at) throw new Error(`"${propertyPath}" is not an animatable property of this ${layer.type} layer (see agent.getLayer for its paths)`);
    const kfs = buildKeyframesFromSpecs(keyframes, { expected: valueShapeOf(at.prop), existing: at.prop.keyframes, merge: merge === true });
    const updated = deepSet(at.layer, `${at.path}.keyframes`, kfs) as Layer;
    const oldComp = composition;
    const newComp = { ...composition, layers: composition.layers.map((l) => (l.id === layerId ? updated : l)) };
    exec({
      label: 'Set Keyframes',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  cameraMove: (cameraLayerId, frame, to, durationFrames, ease) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === cameraLayerId);
    if (!layer) throw new Error(`no layer with id "${cameraLayerId}"`);
    if (layer.type !== 'camera') throw new Error(`layer "${cameraLayerId}" is a ${layer.type} layer, not a camera (editor.addCameraLayer returns a camera id)`);
    const evalProp = (p: AnimatableProperty, f: number): number | Vec2 => (p.valueType === 'vec2' ? evaluateVec2(p, f) : evaluateNumber(p, f));
    const { layer: updated, paths } = planCameraMove(layer, frame, to, durationFrames, ease, evalProp);
    const oldComp = composition;
    const newComp = { ...composition, layers: composition.layers.map((l) => (l.id === cameraLayerId ? updated : l)) };
    exec({
      label: 'Camera Move',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
    return paths;
  },

  setCornerPin: (layerId, corners) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer) throw new Error(`no layer with id "${layerId}"`);
    // A 3D scene (B95) draws through the image bucket like a precomp, so the pin warps its full rendered frame.
    if (!['shape', 'text', 'image', 'video', 'precomp', 'scene3d'].includes(layer.type)) throw new Error(`corner pin works on shape, text, image, video, precomp and 3D scene layers (not ${layer.type})`);
    let pin: CornerPin | undefined;
    if (corners !== null) {
      if (!corners || typeof corners !== 'object') throw new Error('corners must be { topLeft, topRight, bottomRight, bottomLeft } ([x, y] comp px each) or null');
      const pts = CORNER_PIN_KEYS.map((k) => {
        const v: unknown = corners[k];
        if (!Array.isArray(v) || v.length !== 2 || !v.every((n) => typeof n === 'number' && Number.isFinite(n))) throw new Error(`corners.${k} must be [x, y] (comp px)`);
        return [v[0], v[1]] as Vec2;
      });
      if (!isConvexQuad([pts[0], pts[1], pts[2], pts[3]])) throw new Error('the four pins must form a convex quad in the order topLeft, topRight, bottomRight, bottomLeft');
      pin = {
        topLeft: createProperty('Top Left', 'vec2', pts[0]),
        topRight: createProperty('Top Right', 'vec2', pts[1]),
        bottomRight: createProperty('Bottom Right', 'vec2', pts[2]),
        bottomLeft: createProperty('Bottom Left', 'vec2', pts[3]),
      };
    }
    const oldComp = composition;
    const newComp = {
      ...composition,
      layers: composition.layers.map((l) => {
        if (l.id !== layerId) return l;
        if (pin) return { ...l, cornerPin: pin } as Layer;
        const { cornerPin: _drop, ...rest } = l;
        void _drop;
        return rest as Layer;
      }),
    };
    exec({
      label: corners === null ? 'Remove Corner Pin' : 'Set Corner Pin',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  setShapeGlass: (layerId, glass) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer) throw new Error(`no layer with id "${layerId}"`);
    if (layer.type !== 'shape') throw new Error(`glass works on shape layers (not ${layer.type})`);
    if (glass !== null && (!glass || typeof glass !== 'object' || Array.isArray(glass))) throw new Error('glass must be an object { blur?, refraction?, highlight?, lightAngle?, edgeWidth?, brightness?, saturation?, enabled? } or null');
    const next = glass === null ? undefined : applyShapeGlassInput(layer.glass, glass);
    const oldComp = composition;
    const newComp = {
      ...composition,
      layers: composition.layers.map((l) => {
        if (l.id !== layerId || l.type !== 'shape') return l;
        if (next) return { ...l, glass: next } as Layer;
        const { glass: _drop, ...rest } = l;
        void _drop;
        return rest as Layer;
      }),
    };
    exec({
      label: glass === null ? 'Remove Glass' : 'Set Glass',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  addShapeLayer: (opts) => {
    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;
    const num = (v: unknown, name: string): number => {
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`"${name}" must be a number`);
      return v;
    };
    const color = (v: unknown, name: string): Vec4 | undefined => {
      if (v === undefined) return undefined;
      if (!Array.isArray(v) || v.length !== 4 || !v.every((c) => typeof c === 'number' && Number.isFinite(c))) throw new Error(`"${name}" must be an RGBA colour [r, g, b, a] (0..1)`);
      return [v[0], v[1], v[2], v[3]];
    };
    if (!opts || typeof opts !== 'object') throw new Error('addShapeLayer needs an options object { type, x, y, width, height, ... }');
    const x = num(opts.x, 'x'), y = num(opts.y, 'y');
    const w = Math.max(1, num(opts.width, 'width')), h = Math.max(1, num(opts.height, 'height'));
    const fill = color(opts.fill, 'fill') ?? [1, 1, 1, 1];
    const stroke = color(opts.stroke, 'stroke');
    const strokeWidth = opts.strokeWidth === undefined ? (stroke ? 2 : 0) : Math.max(0, num(opts.strokeWidth, 'strokeWidth'));
    const frames = defaultClipFrames(composition);
    const count = composition.layers.filter((l) => l.type === 'shape').length;
    let layer: Layer;
    switch (opts.type) {
      case 'rectangle':
        layer = createRectangleLayer(opts.name ?? `Rectangle ${count + 1}`, x, y, w, h, fill, frames);
        if (layer.type === 'shape' && layer.shape.type === 'rectangle' && opts.radius !== undefined) layer.shape.borderRadius.defaultValue = Math.max(0, num(opts.radius, 'radius'));
        break;
      case 'circle': {
        // B63: a true ellipse - radius = w / 2, radiusY = h / 2 at scale 1 (it used to be a circle stretched by the
        // layer scale, so a later setShapeMorph / scale key inherited the stretch and the stroke thinned on one axis).
        layer = createCircleLayer(opts.name ?? `Ellipse ${count + 1}`, x, y, w / 2, fill, frames);
        if (w !== h && layer.type === 'shape' && layer.shape.type === 'circle') layer.shape.radiusY = createProperty('Radius Y', 'number', h / 2);
        break;
      }
      case 'star': {
        const outer = Math.min(w, h) / 2;
        const ratio = opts.innerRatio === undefined ? 0.4 : Math.min(1, Math.max(0.01, num(opts.innerRatio, 'innerRatio')));
        layer = createStarLayer(opts.name ?? `Star ${count + 1}`, x, y, Math.max(3, Math.round(opts.points ?? 5)), outer, outer * ratio, fill, frames);
        break;
      }
      case 'polygon': {
        // B63: a regular polygon with `sides` (alias `points`, default 6) inscribed in the w x h ellipse, top vertex
        // first (it used to ignore both and make a 4-corner rectangle path).
        const sidesRaw = opts.sides ?? opts.points ?? 6;
        const sides = Math.round(num(sidesRaw, opts.sides !== undefined ? 'sides' : 'points'));
        if (sides < 3 || sides > 256) throw new Error('"sides" must be 3..256');
        layer = createPolygonLayer(opts.name ?? `Polygon ${count + 1}`, x, y, polygonOutline(w, h, sides), true, fill, frames);
        break;
      }
      default:
        throw new Error('"type" must be rectangle, circle, star or polygon');
    }
    if (layer.type === 'shape') {
      layer.shape.strokeColor = stroke ?? [0, 0, 0, 0];
      layer.shape.strokeWidth.defaultValue = strokeWidth;
    }
    const newComp = settleComposition(ensureLayerHasTrack({ ...composition, layers: [...composition.layers, layer] }, layer));
    const newSel: SelectionState = sel([layer.id], layer.id);
    exec({
      label: `Create ${opts.type}`,
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
    return layer.id;
  },

  setShapeMorph: (layerId, poses, align) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer) throw new Error(`no layer with id "${layerId}"`);
    if (layer.type !== 'shape') throw new Error(`layer "${layerId}" is a ${layer.type}, not a shape layer`);
    if (!Array.isArray(poses) || poses.length === 0) throw new Error('poses must be a non-empty array of { frame, shape, ease? }');
    const byFrame = new Map<number, PathKeyframe>();
    poses.forEach((p, i) => {
      if (!p || typeof p !== 'object' || typeof p.frame !== 'number' || !Number.isFinite(p.frame)) throw new Error(`poses[${i}].frame must be a number`);
      const err = easeSpecError(p.ease);
      if (err) throw new Error(`poses[${i}].ease: ${err}`);
      const e = canonicalEase(p.ease);
      if (e === 'spring') throw new Error(`poses[${i}].ease: "spring" is not supported for morphs; use backOut / elasticOut`);
      const { vertices, closed, holes } = poseOutline(composition, p.shape, i);
      const kf: PathKeyframe = { frame: Math.round(p.frame), vertices, closed };
      if (holes && holes.length > 0) kf.holes = holes;
      if (e === 'hold') kf.interpolation = 'hold';
      else if (Array.isArray(e)) kf.ease = [e[0], e[1], e[2], e[3]];
      else if (typeof e === 'string' && e in CSS_EASES) { const q = CSS_EASES[e as keyof typeof CSS_EASES]; kf.ease = [q[0], q[1], q[2], q[3]]; }
      else if (typeof e === 'string' && e !== 'linear') kf.ease = e as EasingName;
      if (align === 'vertices') kf.align = 'vertices';
      else if (align !== false) kf.align = 'auto';
      byFrame.set(kf.frame, kf);
    });
    const pathKeyframes = [...byFrame.values()].sort((a, b) => a.frame - b.frame);
    // B83: when any pose has extra contours, the poses own the contours (a pose without them has none)
    // and the static holes follow the first pose; otherwise the layer's static holes are kept (old rule).
    const contoured = pathKeyframes.some((k) => k.holes && k.holes.length > 0);
    if (contoured) for (const k of pathKeyframes) if (!k.holes) k.holes = [];
    const prev = layer.shape;
    const poly: PolygonShape = {
      ...(prev.type === 'polygon' ? prev : {}),
      type: 'polygon',
      vertices: pathKeyframes[0].vertices,
      closed: pathKeyframes[0].closed,
      fillColor: prev.fillColor,
      strokeColor: prev.strokeColor,
      strokeWidth: prev.strokeWidth,
      ...(pathKeyframes.length > 1 ? { pathKeyframes } : { pathKeyframes: undefined }),
      ...(contoured
        ? (pathKeyframes[0].holes && pathKeyframes[0].holes.length > 0
          ? { holes: pathKeyframes[0].holes, fillRule: 'evenodd' as const }
          : { holes: undefined })
        : {}),
    };
    const oldComp = composition;
    const newComp = { ...composition, layers: composition.layers.map((l) => (l.id === layerId ? { ...l, shape: poly } as Layer : l)) };
    exec({
      label: 'Shape Morph',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  deleteKeyframes: (layerId, targets) => {
    if (targets.length === 0) return;
    const framesByPath = groupTargetFrames(targets);
    const { composition } = get();
    const oldComp = composition;
    const newLayers = composition.layers.map((layer) => {
      if (layer.id !== layerId) return layer;
      let updated = layer;
      for (const [path, frames] of framesByPath) {
        const prop = deepGet(updated, path) as AnimatableProperty | undefined;
        if (!prop || !prop.keyframes) continue;
        const kept = prop.keyframes.filter((k: Keyframe) => !frames.has(k.frame));
        updated = deepSet(updated, `${path}.keyframes`, kept) as Layer;
      }
      return updated;
    });
    const newComp = { ...composition, layers: newLayers };
    exec({
      label: 'Delete Keyframes',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  setKeyframeInterpolation: (layerId, targets, interpolation, handleIn, handleOut) => {
    if (targets.length === 0) return;
    const framesByPath = groupTargetFrames(targets);
    const { composition } = get();
    const oldComp = composition;
    const newLayers = composition.layers.map((layer) => {
      if (layer.id !== layerId) return layer;
      let updated = layer;
      for (const [path, frames] of framesByPath) {
        const prop = deepGet(updated, path) as AnimatableProperty | undefined;
        if (!prop || !prop.keyframes) continue;
        const newKfs = prop.keyframes.map((k: Keyframe) => frames.has(k.frame)
          // Clear any named ease - an explicit interpolation/handle choice (menu or F9) must override it.
          ? { ...k, interpolation, easing: undefined, handleIn: handleIn ?? k.handleIn, handleOut: handleOut ?? k.handleOut }
          : k);
        updated = deepSet(updated, `${path}.keyframes`, newKfs) as Layer;
      }
      return updated;
    });
    const newComp = { ...composition, layers: newLayers };
    exec({
      label: 'Set Keyframe Interpolation',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  setKeyframeEasing: (layerId, targets, easing) => {
    if (targets.length === 0) return;
    const framesByPath = groupTargetFrames(targets);
    const { composition } = get();
    const oldComp = composition;
    const newLayers = composition.layers.map((layer) => {
      if (layer.id !== layerId) return layer;
      let updated = layer;
      for (const [path, frames] of framesByPath) {
        const prop = deepGet(updated, path) as AnimatableProperty | undefined;
        if (!prop || !prop.keyframes) continue;
        const newKfs = prop.keyframes.map((k: Keyframe) => frames.has(k.frame)
          // Named ease overrides handles; force 'bezier' so downstream "is-eased" checks hold. null clears.
          ? { ...k, easing: easing ?? undefined, interpolation: easing ? ('bezier' as InterpolationType) : k.interpolation }
          : k);
        updated = deepSet(updated, `${path}.keyframes`, newKfs) as Layer;
      }
      return updated;
    });
    const newComp = { ...composition, layers: newLayers };
    exec({
      label: easing ? 'Set Keyframe Easing' : 'Clear Keyframe Easing',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  setKeyframeSpatialMode: (layerId, targets, mode) => {
    if (targets.length === 0) return;
    const framesByPath = groupTargetFrames(targets);
    const { composition } = get();
    const oldComp = composition;
    const newLayers = composition.layers.map((layer) => {
      if (layer.id !== layerId) return layer;
      let updated = layer;
      for (const [path, frames] of framesByPath) {
        const prop = deepGet(updated, path) as AnimatableProperty | undefined;
        if (!prop || !prop.keyframes || prop.valueType !== 'vec2') continue; // spatial paths are vec2 (position) only
        const kfs = prop.keyframes;
        const newKfs = kfs.map((k: Keyframe, i: number) => {
          if (!frames.has(k.frame)) return k;
          if (mode === 'linear') {
            return { ...k, spatialIn: undefined, spatialOut: undefined, spatialMode: 'linear' as const };
          }
          const prev = i > 0 ? (kfs[i - 1].value as Vec2) : null;
          const next = i < kfs.length - 1 ? (kfs[i + 1].value as Vec2) : null;
          const tan = autoSpatialTangents(prev, k.value as Vec2, next);
          return { ...k, spatialIn: tan.in, spatialOut: tan.out, spatialMode: 'auto' as const };
        });
        updated = deepSet(updated, `${path}.keyframes`, newKfs) as Layer;
      }
      return updated;
    });
    const newComp = { ...composition, layers: newLayers };
    exec({
      label: mode === 'auto' ? 'Smooth Motion Path' : 'Linear Motion Path',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  roveKeyframesAcrossTime: (layerId, propertyPath) => {
    const { composition } = get();
    const oldComp = composition;
    let changed = false;
    const newLayers = composition.layers.map((layer) => {
      if (layer.id !== layerId) return layer;
      const prop = deepGet(layer, propertyPath) as AnimatableProperty | undefined;
      if (!prop || prop.valueType !== 'vec2' || prop.keyframes.length < 3) return layer;
      const kfs = [...prop.keyframes].sort((a, b) => a.frame - b.frame);
      // Cumulative arc length at each keyframe (0 at the first, total at the last).
      const cum: number[] = [0];
      let total = 0;
      for (let i = 1; i < kfs.length; i++) {
        total += segmentArcLength(kfs[i - 1].value as Vec2, kfs[i].value as Vec2, kfs[i - 1].spatialOut, kfs[i].spatialIn);
        cum.push(total);
      }
      const t0 = kfs[0].frame;
      const t1 = kfs[kfs.length - 1].frame;
      if (t1 - t0 < kfs.length - 1) return layer; // not enough integer frames to rove into
      const floats = framesFromCumLengths(cum, t0, t1);
      const newKfs = kfs.map((k, i) => {
        if (i === 0 || i === kfs.length - 1) return k;
        // Round, then clamp so there's room for the keyframes on either side (order preserved below).
        const f = Math.max(t0 + i, Math.min(t1 - (kfs.length - 1 - i), Math.round(floats[i])));
        return { ...k, frame: f };
      });
      for (let i = 1; i < newKfs.length; i++) {
        if (newKfs[i].frame <= newKfs[i - 1].frame) newKfs[i] = { ...newKfs[i], frame: newKfs[i - 1].frame + 1 };
      }
      changed = true;
      return deepSet(layer, `${propertyPath}.keyframes`, newKfs) as Layer;
    });
    if (!changed) return;
    const newComp = { ...composition, layers: newLayers };
    exec({
      label: 'Rove Across Time',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  toggleSeparateDimensions: (layerId) => {
    const { composition } = get();
    const oldComp = composition;
    let did = false;
    const newLayers = composition.layers.map((layer) => {
      if (layer.id !== layerId || !('transform' in layer) || !layer.transform) return layer;
      const pos = layer.transform.position;
      if (!pos || pos.valueType !== 'vec2') return layer;
      let newPos: AnimatableProperty;
      if (!pos.separated) {
        // Separate: bake each axis from the combined vec2 (same frames + easing) → byte-identical
        // motion the instant it separates. The combined list is cleared (unused while separated).
        const { x, y } = splitDimensions(pos.keyframes);
        newPos = { ...pos, separated: true, keyframesX: x, keyframesY: y, keyframes: [] };
      } else {
        // Re-couple: merge the union of X/Y frames into vec2 keyframes (exact at those frames).
        const dv = pos.defaultValue as Vec2;
        newPos = { ...pos, separated: false, keyframes: mergeDimensions(pos.keyframesX, pos.keyframesY, dv[0], dv[1]), keyframesX: undefined, keyframesY: undefined };
      }
      did = true;
      return { ...layer, transform: { ...layer.transform, position: newPos } } as Layer;
    });
    if (!did) return;
    const newComp = { ...composition, layers: newLayers };
    exec({
      label: 'Separate Dimensions',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  addSeparatedKeyframe: (layerId, axis, frame, value) => {
    const { composition } = get();
    const oldComp = composition;
    let did = false;
    const newLayers = composition.layers.map((layer) => {
      if (layer.id !== layerId || !('transform' in layer) || !layer.transform) return layer;
      const pos = layer.transform.position;
      if (!pos || !pos.separated) return layer;
      const key = axis === 0 ? 'keyframesX' : 'keyframesY';
      const list = [...((pos[key] as Keyframe[] | undefined) ?? [])];
      const idx = list.findIndex((k) => k.frame === frame);
      if (idx >= 0) list[idx] = { ...list[idx], value };
      else { list.push(createKeyframe(frame, value)); list.sort((a, b) => a.frame - b.frame); }
      did = true;
      return { ...layer, transform: { ...layer.transform, position: { ...pos, [key]: list } } } as Layer;
    });
    if (!did) return;
    const newComp = { ...composition, layers: newLayers };
    exec({
      label: 'Set Position Keyframe',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  copyKeyframes: (layerId, targets) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer) return;
    const clip: { propertyPath: string; keyframes: Keyframe[] }[] = [];
    for (const [path, frames] of groupTargetFrames(targets)) {
      const prop = deepGet(layer, path) as AnimatableProperty | undefined;
      if (!prop) continue;
      const kfs = extractForClipboard(prop, frames);
      if (kfs.length) clip.push({ propertyPath: path, keyframes: kfs });
    }
    keyframeClipboard = clip;
  },

  pasteKeyframes: (layerId, atFrame) => {
    if (keyframeClipboard.length === 0) return;
    const { composition } = get();
    const oldComp = composition;
    const layers = composition.layers.map((layer) => {
      if (layer.id !== layerId) return layer;
      let updated = layer;
      for (const g of keyframeClipboard) {
        const prop = deepGet(updated, g.propertyPath) as AnimatableProperty | undefined;
        if (!prop || !Array.isArray(prop.keyframes)) continue;
        updated = deepSet(updated, `${g.propertyPath}.keyframes`, insertClipboard(prop.keyframes as Keyframe[], g.keyframes, Math.round(atFrame))) as Layer;
      }
      return updated;
    });
    const newComp = { ...composition, layers };
    exec({ label: 'Paste Keyframes', execute: () => set({ composition: newComp }), undo: () => set({ composition: oldComp }) });
  },

  duplicateKeyframes: (layerId, targets) => {
    if (targets.length === 0) return;
    const { composition } = get();
    const oldComp = composition;
    const newComp = mapKeyframesByPath(composition, layerId, targets, (prop, sel) => duplicateSelected(prop.keyframes, sel));
    exec({ label: 'Duplicate Keyframes', execute: () => set({ composition: newComp }), undo: () => set({ composition: oldComp }) });
  },

  offsetKeyframeTime: (layerId, targets, deltaFrames) => {
    if (targets.length === 0 || deltaFrames === 0) return;
    const { composition } = get();
    const oldComp = composition;
    const newComp = mapKeyframesByPath(composition, layerId, targets, (prop, sel) => remapSelectedFrames(prop.keyframes, sel, (f) => f + deltaFrames));
    exec({ label: 'Offset Keyframe Timing', execute: () => set({ composition: newComp }), undo: () => set({ composition: oldComp }) });
  },

  scaleKeyframeTime: (layerId, targets, factor) => {
    if (targets.length === 0 || factor <= 0) return;
    const frames = targets.map((t) => t.frame);
    const center = (Math.min(...frames) + Math.max(...frames)) / 2;
    const { composition } = get();
    const oldComp = composition;
    const newComp = mapKeyframesByPath(composition, layerId, targets, (prop, sel) => remapSelectedFrames(prop.keyframes, sel, (f) => center + (f - center) * factor));
    exec({ label: 'Scale Keyframe Timing', execute: () => set({ composition: newComp }), undo: () => set({ composition: oldComp }) });
  },

  moveKeyframesToFrame: (layerId, targets, frame) => {
    if (targets.length === 0) return;
    const delta = Math.round(frame) - Math.min(...targets.map((t) => t.frame));
    if (delta === 0) return;
    const { composition } = get();
    const oldComp = composition;
    const newComp = mapKeyframesByPath(composition, layerId, targets, (prop, sel) => remapSelectedFrames(prop.keyframes, sel, (f) => f + delta));
    exec({ label: 'Move Keyframes to Playhead', execute: () => set({ composition: newComp }), undo: () => set({ composition: oldComp }) });
  },

  alignKeyframes: (layerId, targets, dir) => {
    if (targets.length === 0) return;
    const { composition } = get();
    const oldComp = composition;
    const newComp = mapKeyframesByPath(composition, layerId, targets, (prop, sel) => alignSelected(prop.keyframes, sel, dir));
    exec({ label: 'Align Keyframes', execute: () => set({ composition: newComp }), undo: () => set({ composition: oldComp }) });
  },

  smoothKeyframes: (layerId, targets) => {
    if (targets.length === 0) return;
    const { composition } = get();
    const oldComp = composition;
    const newComp = mapKeyframesByPath(composition, layerId, targets, (prop, sel) => smoothSelected(prop.keyframes, sel));
    exec({ label: 'Smooth Keyframes', execute: () => set({ composition: newComp }), undo: () => set({ composition: oldComp }) });
  },

  wiggleKeyframes: (layerId, targets, amplitude, seed) => {
    if (targets.length === 0 || amplitude === 0) return;
    const { composition } = get();
    const oldComp = composition;
    const newComp = mapKeyframesByPath(composition, layerId, targets, (prop, sel) => wiggleSelected(prop.keyframes, sel, amplitude, seed));
    exec({ label: 'Wiggle Keyframes', execute: () => set({ composition: newComp }), undo: () => set({ composition: oldComp }) });
  },

  exponentialScaleKeyframes: (layerId, targets) => {
    if (targets.length === 0) return;
    const { composition } = get();
    const oldComp = composition;
    const newComp = mapKeyframesByPath(composition, layerId, targets, (prop, sel) => exponentialScaleSelected(prop.keyframes, sel));
    exec({ label: 'Exponential Scale', execute: () => set({ composition: newComp }), undo: () => set({ composition: oldComp }) });
  },

  setVideoTimeRemap: (layerId, enabled) => {
    const { composition } = get();
    const oldComp = composition;
    const compFps = composition.settings.frameRate || 30;
    let did = false;
    const newLayers = composition.layers.map((layer) => {
      if (layer.id !== layerId || layer.type !== 'video') return layer;
      const v = layer.video;
      if (enabled) {
        if (v.timeRemap) return layer; // already on
        const { atIn, atOut } = identityRemapSeconds(layer.inPoint, layer.outPoint, v.startOffset, compFps, v.playbackRate);
        const prop = createProperty('Time Remap', 'number', atIn);
        prop.keyframes = [createKeyframe(layer.inPoint, atIn), createKeyframe(layer.outPoint, atOut)];
        did = true;
        return { ...layer, video: { ...v, timeRemap: prop } };
      }
      if (!v.timeRemap) return layer;
      const nv = { ...v };
      delete nv.timeRemap;
      did = true;
      return { ...layer, video: nv };
    });
    if (!did) return;
    const newComp = { ...composition, layers: newLayers };
    exec({ label: enabled ? 'Enable Time Remap' : 'Disable Time Remap', execute: () => set({ composition: newComp }), undo: () => set({ composition: oldComp }) });
  },

  setTimeRemapKeys: (layerId, keys) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer) throw new Error(`no layer with id "${layerId}"`);
    if (layer.type !== 'video') throw new Error(`"${layer.name}" is a ${layer.type} layer: Time Remap needs a video layer`);
    let video: VideoLayer['video'];
    if (keys === null) {
      if (!layer.video.timeRemap) return;
      video = { ...layer.video };
      delete video.timeRemap;
    } else {
      if (!Array.isArray(keys) || keys.length === 0) throw new Error('keys must be a non-empty array of { frame, value (source seconds), ease? }, or null to remove the remap');
      for (const k of keys) {
        if (!k || typeof k !== 'object' || typeof k.value !== 'number' || !Number.isFinite(k.value) || k.value < 0) throw new Error('every key needs a value: the source time in seconds (>= 0)');
      }
      const kfs = buildKeyframesFromSpecs(keys, { expected: 'number', existing: [], merge: false });
      const base = layer.video.timeRemap ?? createProperty('Time Remap', 'number', kfs[0].value as number);
      video = { ...layer.video, timeRemap: { ...base, defaultValue: kfs[0].value as number, keyframes: kfs } };
    }
    const oldComp = composition;
    const newComp = { ...composition, layers: composition.layers.map((l) => (l.id === layerId ? ({ ...layer, video } as Layer) : l)) };
    exec({ label: keys === null ? 'Disable Time Remap' : 'Set Time Remap', execute: () => set({ composition: newComp }), undo: () => set({ composition: oldComp }) });
  },

  setVideoFlowBake: (layerId, bake) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer || layer.type !== 'video') return false;
    let video: VideoLayer['video'];
    if (bake === null) {
      if (!layer.video.flowBake) return true;
      video = { ...layer.video };
      delete video.flowBake;
    } else {
      const clean = sanitizeFlowBake(bake);
      if (!clean) return false;
      video = { ...layer.video, flowBake: clean };
    }
    const oldComp = composition;
    const newComp = { ...composition, layers: composition.layers.map((l) => (l.id === layerId ? ({ ...layer, video } as Layer) : l)) };
    exec({ label: bake === null ? 'Remove Flow Frames' : 'Use Flow Frames', execute: () => set({ composition: newComp }), undo: () => set({ composition: oldComp }) });
    return true;
  },

  applyPointTrack: (targetLayerId, keys, opts = {}) => {
    const { composition, selection } = get();
    if (!keys || !Array.isArray(keys.position) || keys.position.length === 0) throw new Error('the track has no tracked frames to key');
    const channels: Array<[string, KeyframeSpec[]]> = [['transform.position', keys.position]];
    if (Array.isArray(keys.rotation) && keys.rotation.length) channels.push(['transform.rotation', keys.rotation]);
    if (Array.isArray(keys.scale) && keys.scale.length) channels.push(['transform.scale', keys.scale]);
    const keyLayer = (layer: Layer): Layer => {
      let out = layer;
      // A separated position is re-coupled first (exact at its X / Y key frames), so the combined track keys drive it.
      const pos = out.transform?.position;
      if (pos && pos.separated) {
        const dv = pos.defaultValue as Vec2;
        out = { ...out, transform: { ...out.transform, position: { ...pos, separated: false, keyframes: mergeDimensions(pos.keyframesX, pos.keyframesY, dv[0], dv[1]), keyframesX: undefined, keyframesY: undefined } } } as Layer;
      }
      for (const [path, specs] of channels) {
        const at = ensureKeyframeProperty(out, path);
        if (!at) throw new Error(`"${path}" is not animatable on this ${layer.type} layer`);
        const fresh = buildKeyframesFromSpecs(specs, { expected: valueShapeOf(at.prop), existing: [], merge: false });
        out = deepSet(at.layer, `${at.path}.keyframes`, mergeKeysInRange(at.prop.keyframes, fresh)) as Layer;
      }
      return out;
    };
    const oldComp = composition;
    const oldSel = selection;
    if (targetLayerId) {
      const layer = composition.layers.find((l) => l.id === targetLayerId);
      if (!layer) throw new Error(`no layer with id "${targetLayerId}"`);
      if (layer.type === 'audio' || layer.type === 'camera' || layer.type === 'adjustment') throw new Error(`a ${layer.type} layer cannot follow a track (pick a visual layer, or none for a new controller)`);
      const updated = keyLayer(layer);
      const newComp = { ...composition, layers: composition.layers.map((l) => (l.id === layer.id ? updated : l)) };
      exec({ label: 'Apply Track', execute: () => { set({ composition: newComp }); }, undo: () => { set({ composition: oldComp }); } });
      return layer.id;
    }
    const first = keys.position[0].value;
    const fx = Array.isArray(first) ? Number(first[0]) : 0;
    const fy = Array.isArray(first) ? Number(first[1]) : 0;
    const dur = composition.settings.durationFrames;
    const inPoint = typeof opts.inPoint === 'number' && Number.isFinite(opts.inPoint) ? Math.max(0, Math.round(opts.inPoint)) : 0;
    const outPoint = typeof opts.outPoint === 'number' && Number.isFinite(opts.outPoint) ? Math.max(inPoint + 1, Math.round(opts.outPoint)) : Math.max(inPoint + 1, dur);
    const group = createGroupLayer((opts.name && opts.name.trim()) || 'Track Point', Number.isFinite(fx) ? fx : 0, Number.isFinite(fy) ? fy : 0, outPoint);
    group.inPoint = inPoint;
    group.outPoint = outPoint;
    const keyed = keyLayer(group);
    const newComp = settleComposition(ensureLayerHasTrack({ ...composition, layers: [...composition.layers, keyed] }, keyed));
    const newSel: SelectionState = sel([keyed.id], keyed.id);
    exec({
      label: 'Track Point',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
    return keyed.id;
  },

  reverseKeyframeValues: (layerId, targets) => {
    if (targets.length === 0) return;
    const { composition } = get();
    const oldComp = composition;
    const newComp = mapKeyframesByPath(composition, layerId, targets, (prop, sel) => reverseSelectedValues(prop.keyframes, sel));
    exec({ label: 'Reverse Keyframes', execute: () => set({ composition: newComp }), undo: () => set({ composition: oldComp }) });
  },

  mirrorKeyframeTime: (layerId, targets, pivotFrame) => {
    if (targets.length === 0) return;
    const frames = targets.map((t) => t.frame);
    const pivot = pivotFrame ?? (Math.min(...frames) + Math.max(...frames)) / 2;
    const { composition } = get();
    const oldComp = composition;
    const newComp = mapKeyframesByPath(composition, layerId, targets, (prop, sel) => remapSelectedFrames(prop.keyframes, sel, (f) => 2 * pivot - f));
    exec({ label: 'Mirror Keyframe Timing', execute: () => set({ composition: newComp }), undo: () => set({ composition: oldComp }) });
  },

  bakeKeyframes: (layerId, targets) => {
    if (targets.length === 0) return;
    const { composition } = get();
    const oldComp = composition;
    const newComp = mapKeyframesByPath(composition, layerId, targets, (prop, sel) => bakeSelected(prop, sel));
    exec({ label: 'Bake Keyframes', execute: () => set({ composition: newComp }), undo: () => set({ composition: oldComp }) });
  },

  distributeKeyframes: (layerId, targets) => {
    if (targets.length === 0) return;
    const { composition } = get();
    const oldComp = composition;
    const newComp = mapKeyframesByPath(composition, layerId, targets, (prop, sel) => distributeSelectedEven(prop.keyframes, sel));
    exec({ label: 'Distribute Keyframes', execute: () => set({ composition: newComp }), undo: () => set({ composition: oldComp }) });
  },

  setKeyframeTangentMode: (layerId, targets, mode) => {
    if (targets.length === 0) return;
    const { composition } = get();
    const oldComp = composition;
    const newComp = mapKeyframesByPath(composition, layerId, targets, (prop, sel) => setSelectedTangentMode(prop.keyframes, sel, mode));
    exec({ label: 'Set Tangent Mode', execute: () => set({ composition: newComp }), undo: () => set({ composition: oldComp }) });
  },

  addFade: (layerId, propertyPath, kind, durationFrames = 15) => {
    const { composition } = get();
    const oldComp = composition;
    let changed = false;
    const newLayers = composition.layers.map((layer) => {
      if (layer.id !== layerId) return layer;
      const prop = deepGet(layer, propertyPath) as AnimatableProperty | undefined;
      if (!prop || !Array.isArray(prop.keyframes)) return layer;
      const full = typeof prop.defaultValue === 'number' ? prop.defaultValue : 1;
      const dur = Math.max(1, Math.min(durationFrames, Math.floor((layer.outPoint - layer.inPoint) / 2)));
      let kfs = [...(prop.keyframes as Keyframe[])];
      const put = (frame: number, value: number) => {
        kfs = kfs.filter((k) => k.frame !== frame);
        kfs.push(createKeyframe(frame, value));
      };
      if (kind === 'in') { put(layer.inPoint, 0); put(layer.inPoint + dur, full); }
      else { put(layer.outPoint - dur, full); put(layer.outPoint, 0); }
      kfs.sort((a, b) => a.frame - b.frame);
      changed = true;
      return deepSet(layer, `${propertyPath}.keyframes`, kfs) as Layer;
    });
    if (!changed) return;
    const newComp = { ...composition, layers: newLayers };
    exec({ label: kind === 'in' ? 'Add Fade In' : 'Add Fade Out', execute: () => set({ composition: newComp }), undo: () => set({ composition: oldComp }) });
  },

  crossfadeAudioClip: (layerId) => {
    const { composition } = get();
    const a = composition.layers.find((l) => l.id === layerId);
    if (!a || a.type !== 'audio') return false;
    // Overlapping audio clips (prefer the same track), pick the largest overlap.
    const overlap = (l: Layer) => Math.min(a.outPoint, l.outPoint) - Math.max(a.inPoint, l.inPoint);
    const candidates = composition.layers.filter((l) => l.id !== a.id && l.type === 'audio' && overlap(l) > 0);
    if (candidates.length === 0) return false;
    const sameTrack = candidates.filter((l) => l.trackId === a.trackId);
    const pool = sameTrack.length > 0 ? sameTrack : candidates;
    const b = pool.reduce((best, l) => (overlap(l) > overlap(best) ? l : best));
    const oStart = Math.max(a.inPoint, b.inPoint);
    const oEnd = Math.min(a.outPoint, b.outPoint);
    if (oEnd <= oStart) return false;
    const earlier = a.inPoint <= b.inPoint ? a : b;
    const later = earlier === a ? b : a;

    const oldComp = composition;
    const fadeClip = (layer: Layer, mode: 'in' | 'out'): Layer => {
      const prop = deepGet(layer, 'audio.volume') as AnimatableProperty | undefined;
      const full = prop && typeof prop.defaultValue === 'number' ? prop.defaultValue : 1;
      let kfs = prop && Array.isArray(prop.keyframes) ? [...(prop.keyframes as Keyframe[])] : [];
      const put = (frame: number, value: number) => {
        kfs = kfs.filter((k) => k.frame !== frame);
        kfs.push(createKeyframe(frame, value));
      };
      if (mode === 'out') { put(oStart, full); put(oEnd, 0); }
      else { put(oStart, 0); put(oEnd, full); }
      kfs.sort((x, y) => x.frame - y.frame);
      return deepSet(layer, 'audio.volume.keyframes', kfs) as Layer;
    };
    const newLayers = composition.layers.map((l) =>
      l.id === earlier.id ? fadeClip(l, 'out') : l.id === later.id ? fadeClip(l, 'in') : l
    );
    const newComp = { ...composition, layers: newLayers };
    exec({ label: 'Crossfade Audio', execute: () => set({ composition: newComp }), undo: () => set({ composition: oldComp }) });
    return true;
  },

  adjustAudioVolumeDb: (layerId, dB) => {
    const layer = get().composition.layers.find((l) => l.id === layerId);
    if (!layer || layer.type !== 'audio') return;
    const cur = typeof layer.audio.volume.defaultValue === 'number' ? layer.audio.volume.defaultValue : 1;
    const next = Math.max(0, Math.min(2, cur * Math.pow(10, dB / 20)));
    get().updateLayerProperty(layerId, 'audio.volume.defaultValue', next);
  },

  normalizeAudioVolume: (layerId) => {
    const layer = get().composition.layers.find((l) => l.id === layerId);
    if (!layer || layer.type !== 'audio') return;
    const wf = mediaAssetManager.getWaveform(layer.audio.assetId);
    if (!wf || !wf.peaks || wf.peaks.length === 0) return;
    let peak = 0;
    for (let i = 0; i < wf.peaks.length; i++) {
      const a = Math.abs(wf.peaks[i]);
      if (a > peak) peak = a;
    }
    if (peak <= 0) return;
    get().updateLayerProperty(layerId, 'audio.volume.defaultValue', Math.max(0, Math.min(2, 1 / peak)));
  },

  addMarker: (frame, opts) => {
    const { composition } = get();
    const oldComp = composition;
    const f = Math.max(0, Math.round(frame));
    const marker: Marker = {
      id: uid(),
      frame: f,
      ...(opts?.endFrame != null ? { endFrame: Math.max(f, Math.round(opts.endFrame)) } : {}),
      ...(opts?.name ? { name: opts.name } : {}),
      ...(opts?.color ? { color: opts.color } : {}),
    };
    const markers = [...(composition.markers ?? []), marker].sort((a, b) => a.frame - b.frame);
    const newComp = { ...composition, markers };
    exec({
      label: opts?.endFrame != null ? 'Add Section Marker' : 'Add Marker',
      execute: () => set({ composition: newComp }),
      undo: () => set({ composition: oldComp }),
    });
  },

  addMarkersAtFrames: (frames, opts) => {
    if (frames.length === 0) return;
    const { composition } = get();
    const oldComp = composition;
    const existing = composition.markers ?? [];
    const added: Marker[] = frames.map((fr, i) => ({
      id: uid(),
      frame: Math.max(0, Math.round(fr)),
      ...(opts?.namePrefix ? { name: `${opts.namePrefix} ${i + 1}` } : {}),
      ...(opts?.color ? { color: opts.color } : {}),
    }));
    const markers = [...existing, ...added].sort((a, b) => a.frame - b.frame);
    const newComp = { ...composition, markers };
    exec({
      label: `Add ${added.length} Markers`,
      execute: () => set({ composition: newComp }),
      undo: () => set({ composition: oldComp }),
    });
  },

  updateMarker: (id, patch) => {
    const { composition } = get();
    const oldComp = composition;
    const list = composition.markers ?? [];
    if (!list.some((m) => m.id === id)) return;
    const markers = list.map((m) => (m.id === id ? { ...m, ...patch } : m)).sort((a, b) => a.frame - b.frame);
    const newComp = { ...composition, markers };
    exec({ label: 'Update Marker', execute: () => set({ composition: newComp }), undo: () => set({ composition: oldComp }) });
  },

  removeMarker: (id) => {
    const { composition } = get();
    const oldComp = composition;
    const list = composition.markers ?? [];
    if (!list.some((m) => m.id === id)) return;
    const newComp = { ...composition, markers: list.filter((m) => m.id !== id) };
    exec({ label: 'Remove Marker', execute: () => set({ composition: newComp }), undo: () => set({ composition: oldComp }) });
  },

  clearMarkers: () => {
    const { composition } = get();
    const oldComp = composition;
    if (!composition.markers || composition.markers.length === 0) return;
    const newComp = { ...composition, markers: [] };
    exec({ label: 'Clear Markers', execute: () => set({ composition: newComp }), undo: () => set({ composition: oldComp }) });
  },

  setLayerLabelColor: (layerIds, color) => {
    const { composition } = get();
    const oldComp = composition;
    const idSet = new Set(layerIds);
    let changed = false;
    const newLayers = composition.layers.map((l) => {
      if (!idSet.has(l.id)) return l;
      if (color === null) {
        if (l.labelColor === undefined) return l;
        const copy = { ...l };
        delete copy.labelColor;
        changed = true;
        return copy;
      }
      if (l.labelColor === color) return l;
      changed = true;
      return { ...l, labelColor: color };
    });
    if (!changed) return;
    const newComp = { ...composition, layers: newLayers };
    exec({
      label: color === null ? 'Clear Label Color' : 'Set Label Color',
      execute: () => set({ composition: newComp }),
      undo: () => set({ composition: oldComp }),
    });
  },

  addTrack: (type, name) => {
    const { composition } = get();
    const oldComp = composition;
    // Audio tracks sit below all visual tracks; a new visual track goes on top.
    let order: number;
    if (type === 'audio') {
      order = composition.tracks.reduce((m, t) => Math.max(m, t.order), -1) + 1;
    } else {
      order = composition.tracks.filter((t) => t.type !== 'audio').reduce((m, t) => Math.min(m, t.order), 0) - 1;
    }
    const track: Track = { ...createTrack(name ?? `${type} track`, type, order), keepIfEmpty: true };
    const newComp = { ...composition, tracks: [...composition.tracks, track] };
    exec({ label: 'Add Track', execute: () => set({ composition: newComp }), undo: () => set({ composition: oldComp }) });
  },

  freezeVideoOnPlayhead: (layerId) => {
    const { composition } = get();
    const oldComp = composition;
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer || layer.type !== 'video') return;
    const v = layer.video;
    let newVideo: typeof v;
    let label: string;
    if (v.freezeSourceFrame != null) {
      const copy = { ...v };
      delete copy.freezeSourceFrame;
      newVideo = copy;
      label = 'Unfreeze Frame';
    } else {
      const playhead = useTimelineStore.getState().currentFrame;
      const localFrame = playhead - layer.inPoint + v.startOffset;
      const src = Math.floor((localFrame / composition.settings.frameRate) * v.sourceFrameRate * v.playbackRate);
      const total = Math.round(v.sourceDuration * v.sourceFrameRate);
      newVideo = { ...v, freezeSourceFrame: Math.max(0, Math.min(src, total - 1)) };
      label = 'Freeze Frame';
    }
    const newLayers = composition.layers.map((l) => (l.id === layerId ? { ...l, video: newVideo } : l));
    const newComp = { ...composition, layers: newLayers };
    exec({ label, execute: () => set({ composition: newComp }), undo: () => set({ composition: oldComp }) });
  },

  reverseVideoClip: (layerId) => {
    const { composition } = get();
    const oldComp = composition;
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer || layer.type !== 'video') return;
    const v = layer.video;
    let newVideo: typeof v;
    if (v.reversed) {
      const copy = { ...v };
      delete copy.reversed;
      newVideo = copy;
    } else {
      newVideo = { ...v, reversed: true };
    }
    const newLayers = composition.layers.map((l) => (l.id === layerId ? { ...l, video: newVideo } : l));
    const newComp = { ...composition, layers: newLayers };
    exec({ label: 'Reverse Clip', execute: () => set({ composition: newComp }), undo: () => set({ composition: oldComp }) });
  },

  setNonVideoClipSpeed: (layerId, factor) => {
    if (!(factor > 0) || factor === 1) return;
    const { composition } = get();
    const oldComp = composition;
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer) return;
    const inP = layer.inPoint;
    const paths = ['transform.position', 'transform.rotation', 'transform.scale', 'transform.anchorPoint', 'transform.opacity'];
    let updated: Layer = layer;
    for (const p of paths) {
      const prop = deepGet(updated, p) as AnimatableProperty | undefined;
      if (!prop || !Array.isArray(prop.keyframes) || prop.keyframes.length === 0) continue;
      const remapped = (prop.keyframes as Keyframe[]).map((k) => ({ ...k, frame: Math.round(inP + (k.frame - inP) / factor) }));
      updated = deepSet(updated, `${p}.keyframes`, remapped) as Layer;
    }
    const newOut = Math.max(inP + 1, Math.round(inP + (layer.outPoint - inP) / factor));
    updated = { ...updated, outPoint: newOut };
    if (updated === layer) return;
    const newComp = settleComposition({ ...composition, layers: composition.layers.map((l) => (l.id === layerId ? updated : l)) });
    exec({ label: 'Set Clip Speed', execute: () => set({ composition: newComp }), undo: () => set({ composition: oldComp }) });
  },

  bakeLayerAnimation: (layerId) => {
    const layer = get().composition.layers.find((l) => l.id === layerId);
    if (!layer || !('transform' in layer) || !layer.transform) return;
    const paths = ['transform.position', 'transform.rotation', 'transform.scale', 'transform.anchorPoint', 'transform.opacity'];
    const targets: KeyframeTarget[] = [];
    for (const p of paths) {
      const prop = deepGet(layer, p) as AnimatableProperty | undefined;
      if (prop && Array.isArray(prop.keyframes) && prop.keyframes.length >= 2) {
        for (const kf of prop.keyframes as Keyframe[]) targets.push({ propertyPath: p, frame: kf.frame });
      }
    }
    if (targets.length === 0) return;
    get().bakeKeyframes(layerId, targets);
  },

  applyAnimationPreset: (layerId, presetId) => {
    const preset = getPresetById(presetId);
    if (!preset) return;

    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer || !('transform' in layer) || !layer.transform) return;

    const startFrame = useTimelineStore.getState().currentFrame;
    const durationFrames = Math.max(1, Math.round(composition.settings.frameRate));

    const ctx: PresetContext = {
      position: evaluateVec2(layer.transform.position, startFrame),
      scale: evaluateVec2(layer.transform.scale, startFrame),
      rotation: evaluateNumber(layer.transform.rotation, startFrame),
      opacity: evaluateNumber(layer.transform.opacity, startFrame),
      compWidth: composition.settings.width,
      compHeight: composition.settings.height,
    };

    const tracks = generatePresetKeyframes(preset, ctx, startFrame, durationFrames);

    const oldComp = composition;
    let updatedLayer: Layer = layer;
    for (const track of tracks) {
      const prop = deepGet(updatedLayer, track.propertyPath) as AnimatableProperty | undefined;
      if (!prop || !prop.keyframes) continue;
      const byFrame = new Map<number, Keyframe>();
      for (const kf of prop.keyframes) byFrame.set(kf.frame, kf);
      for (const kf of track.keyframes) byFrame.set(kf.frame, kf);
      const merged = Array.from(byFrame.values()).sort((a, b) => a.frame - b.frame);
      updatedLayer = deepSet(updatedLayer, `${track.propertyPath}.keyframes`, merged) as Layer;
    }

    const newLayers = composition.layers.map((l) => (l.id === layerId ? updatedLayer : l));
    const newComp = { ...composition, layers: newLayers };

    exec({
      label: `Apply ${preset.name}`,
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  applyAnimationPresetBatch: (layerIds, presetId, durationSeconds, atStart) => {
    const preset = getPresetById(presetId);
    if (!preset) return;

    const { composition } = get();
    const frameRate = composition.settings.frameRate;
    const durationFrames = Math.max(1, Math.round(durationSeconds * frameRate));
    const playhead = useTimelineStore.getState().currentFrame;

    const oldComp = composition;
    const updatedLayers = [...composition.layers];

    for (const layerId of layerIds) {
      const layerIdx = updatedLayers.findIndex((l) => l.id === layerId);
      if (layerIdx === -1) continue;
      const layer = updatedLayers[layerIdx];
      if (!('transform' in layer) || !layer.transform) continue;

      const startFrame = atStart ? layer.inPoint : playhead;

      const ctx: PresetContext = {
        position: evaluateVec2(layer.transform.position, startFrame),
        scale: evaluateVec2(layer.transform.scale, startFrame),
        rotation: evaluateNumber(layer.transform.rotation, startFrame),
        opacity: evaluateNumber(layer.transform.opacity, startFrame),
        compWidth: composition.settings.width,
        compHeight: composition.settings.height,
      };

      const tracks = generatePresetKeyframes(preset, ctx, startFrame, durationFrames);

      let updatedLayer: Layer = layer;
      for (const track of tracks) {
        const prop = deepGet(updatedLayer, track.propertyPath) as AnimatableProperty | undefined;
        if (!prop || !prop.keyframes) continue;
        const byFrame = new Map<number, Keyframe>();
        for (const kf of prop.keyframes) byFrame.set(kf.frame, kf);
        for (const kf of track.keyframes) byFrame.set(kf.frame, kf);
        const merged = Array.from(byFrame.values()).sort((a, b) => a.frame - b.frame);
        updatedLayer = deepSet(updatedLayer, `${track.propertyPath}.keyframes`, merged) as Layer;
      }

      updatedLayers[layerIdx] = updatedLayer;
    }

    const newComp = { ...composition, layers: updatedLayers };

    exec({
      label: `Apply ${preset.name} to ${layerIds.length} clip${layerIds.length > 1 ? 's' : ''}`,
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  applyMotionPrinciple: (layerIds, principle, opts = {}) => {
    const state = get();
    const ids = layerIds && layerIds.length ? layerIds
      : state.selection.selectedIds.length ? state.selection.selectedIds
      : state.selection.activeId ? [state.selection.activeId] : [];
    if (ids.length === 0) return;
    const oldComp = state.composition;
    // Stagger: per-layer eased frame delay in selection order (reuses the stagger engine).
    const delays = principle === 'stagger'
      ? computeStaggerOffsets(ids, { ...DEFAULT_STAGGER_CONFIG, gapFrames: opts.gapFrames ?? 4 })
      : null;
    const idSet = new Set(ids);
    const newLayers = oldComp.layers.map((l) => (idSet.has(l.id) ? applyPrincipleToLayer(l, principle, opts, delays?.get(l.id) ?? 0) : l));
    const newComp = settleComposition({ ...oldComp, layers: newLayers });
    const label = principle === 'squash-stretch' ? 'Squash & Stretch' : principle === 'follow-through' ? 'Follow-Through' : principle === 'anticipation' ? 'Anticipation' : 'Stagger';
    exec({
      label: `Apply ${label}`,
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  applySecondaryMotion: (childId, parentId, opts = {}) => {
    const state = get();
    if (!childId || !parentId || childId === parentId) return;
    const oldComp = state.composition;
    const child = oldComp.layers.find((l) => l.id === childId);
    const followed = oldComp.layers.find((l) => l.id === parentId);
    if (!child || !followed || !('transform' in child) || !('transform' in followed)) return;

    // Bake across the child's active span (half-open [inPoint, outPoint), matching the render rule),
    // clamped to the composition. Need >= 2 frames to make a track.
    const lo = Math.max(0, Math.round(child.inPoint));
    const hi = Math.min(oldComp.settings.durationFrames, Math.round(child.outPoint));
    if (hi - lo < 2) return;

    // Sample the followed layer's OWN LOCAL animated transform per frame (evaluate* ignore the scene
    // graph, so this is its own motion, not a parent-composed world value).
    const parentPos: [number, number][] = [];
    const parentRot: number[] = [];
    for (let f = lo; f < hi; f++) {
      parentPos.push(evaluateVec2(followed.transform.position, f));
      parentRot.push(evaluateNumber(followed.transform.rotation, f));
    }
    // Preserve the child's current offset from the followed layer so it trails in place (doesn't snap on).
    const childStart = evaluateVec2(child.transform.position, lo);
    const rotStart = evaluateNumber(child.transform.rotation, lo);
    const offset: [number, number] = [childStart[0] - parentPos[0][0], childStart[1] - parentPos[0][1]];
    const rotOffset = rotStart - parentRot[0];

    const params = springParamsFromControls(opts.lag ?? 0.5, opts.bounce ?? 0.2);
    const tracks = buildSecondaryTracks(parentPos, parentRot, lo, { ...params, offset, rotOffset });

    // Bake position; drop any separated-dims split so the combined keyframes drive the curve.
    let newChild = deepSet(child, 'transform.position.keyframes', tracks.position) as Layer;
    newChild = deepSet(newChild, 'transform.position.separated', false) as Layer;
    // Only drive rotation when the followed layer actually rotates; otherwise leave the child's rotation.
    const rotKfs = (followed.transform.rotation.keyframes ?? []).length;
    if (rotKfs >= 2) newChild = deepSet(newChild, 'transform.rotation.keyframes', tracks.rotation) as Layer;

    const newLayers = oldComp.layers.map((l) => (l.id === childId ? newChild : l));
    const newComp = settleComposition({ ...oldComp, layers: newLayers });
    exec({
      label: 'Secondary Motion',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  applyImpactShake: (layerIds, options) => {
    const state = get();
    const ids = layerIds && layerIds.length ? layerIds
      : state.selection.selectedIds.length ? state.selection.selectedIds
      : state.selection.activeId ? [state.selection.activeId] : [];
    if (ids.length === 0) return null;
    const oldComp = state.composition;
    const { frameRate, width, height } = oldComp.settings;
    const r = resolveImpactShake(options, { fps: frameRate, compWidth: width, compHeight: height });
    if (!r) return null;
    const idSet = new Set(ids);
    const done: { layerId: string; channels: string[] }[] = [];
    const skipped: { layerId: string; reason: string }[] = [];
    const notes: string[] = [];
    for (const id of ids) if (!oldComp.layers.some((l) => l.id === id)) skipped.push({ layerId: id, reason: 'no such layer' });
    const newLayers = oldComp.layers.map((l) => {
      if (!idSet.has(l.id)) return l;
      if (l.locked) { skipped.push({ layerId: l.id, reason: 'layer is locked' }); return l; }
      const res = applyImpactShakeToLayer(l, r);
      if (res.skipped) { skipped.push({ layerId: l.id, reason: res.skipped }); return l; }
      done.push({ layerId: l.id, channels: res.channels });
      for (const note of res.notes ?? []) notes.push(`${l.name}: ${note}`);
      if (res.channels.includes('transform.position') && (oldComp.motionPaths ?? []).some((p) => p.layerId === l.id && p.nodes.length >= 2)) {
        notes.push(`${l.name}: its position follows a motion path, which overrides position keys; shake a parent null or the camera instead (rotation / scale keys still apply)`);
      }
      return res.layer;
    });
    const { startFrame, restFrame, endFrame, durationFrames, ...params } = r;
    const result: ImpactShakeResult = { startFrame, restFrame, endFrame, durationFrames, params, layers: done, skipped, notes };
    if (done.length === 0) return result;
    const newComp = { ...oldComp, layers: newLayers };
    exec({
      label: done.length > 1 ? `Impact Shake (${done.length} layers)` : 'Impact Shake',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
    return result;
  },

  setCompositionSetting: (key, value) => {
    const { composition } = get();
    // Width/height changes reflow layers per their constraints - delegate so it's one command.
    if (key === 'width') { get().setCompositionSize(value, composition.settings.height); return; }
    if (key === 'height') { get().setCompositionSize(composition.settings.width, value); return; }
    const oldComp = composition;
    // The user-facing "duration" field is the minimum floor; the live actual
    // duration grows automatically from clip content.
    const newComp =
      key === 'durationFrames' || key === 'minimumDurationFrames'
        ? withMinimumDuration(composition, value)
        : recomputeCompositionDuration({ ...composition, settings: { ...composition.settings, [key]: value } });

    exec({
      label: `Change ${key}`,
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  setCompositionSize: (width, height) => {
    const { composition, currentFrame } = get();
    const oldComp = composition;
    const oldW = composition.settings.width;
    const oldH = composition.settings.height;
    if ((width === oldW && height === oldH) || width <= 0 || height <= 0) return;

    // Measure each top-level layer's on-screen box at the current frame (WYSIWYG). Children
    // ride their parent; boxless layers (audio/empty) are left untouched.
    const inputs: ReframeInput[] = [];
    for (const l of composition.layers) {
      if (l.parentId !== null) continue;
      const rect = getLayerRect(l, composition.layers, currentFrame);
      if (!rect) continue;
      const pos = evaluateVec2(l.transform.position, currentFrame);
      const scale = evaluateVec2(l.transform.scale, currentFrame);
      inputs.push({ id: l.id, constraints: l.constraints ?? DEFAULT_CONSTRAINTS, box: rect, position: pos, scale });
    }
    const results = new Map(computeReframe(inputs, oldW, oldH, width, height).map((r) => [r.id, r]));

    const newLayers = composition.layers.map((l) => {
      const r = results.get(l.id);
      if (!r) return l;
      const pos = l.transform.position;
      const scl = l.transform.scale;
      const newPosition = {
        ...pos,
        defaultValue: [applyAxisPosition((pos.defaultValue as Vec2)[0], r.h), applyAxisPosition((pos.defaultValue as Vec2)[1], r.v)] as Vec2,
        keyframes: pos.keyframes.map((k) => ({ ...k, value: [applyAxisPosition((k.value as Vec2)[0], r.h), applyAxisPosition((k.value as Vec2)[1], r.v)] as Vec2 })),
      };
      const newScale = {
        ...scl,
        defaultValue: [applyAxisScale((scl.defaultValue as Vec2)[0], r.h), applyAxisScale((scl.defaultValue as Vec2)[1], r.v)] as Vec2,
        keyframes: scl.keyframes.map((k) => ({ ...k, value: [applyAxisScale((k.value as Vec2)[0], r.h), applyAxisScale((k.value as Vec2)[1], r.v)] as Vec2 })),
      };
      return { ...l, transform: { ...l.transform, position: newPosition, scale: newScale } } as Layer;
    });

    const newComp = recomputeCompositionDuration({ ...composition, settings: { ...composition.settings, width, height }, layers: newLayers });
    exec({
      label: 'Reframe composition',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  setLayerConstraints: (layerId, patch) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer) return;
    const merged: LayerConstraints = { ...(layer.constraints ?? DEFAULT_CONSTRAINTS), ...patch };
    get().updateLayerProperty(layerId, 'constraints', merged);
  },

  createGroup: () => {
    const { composition, selection, currentFrame } = get();
    const { selectedIds } = selection;
    if (selectedIds.length === 0) return;

    const selectedLayers = composition.layers.filter((l) => selectedIds.includes(l.id));
    if (selectedLayers.length === 0) return;

    const oldComp = composition;
    const oldSel = selection;

    let centerX = 0, centerY = 0, count = 0;
    for (const layer of selectedLayers) {
      const pos = evaluateVec2(layer.transform.position, currentFrame);
      centerX += pos[0];
      centerY += pos[1];
      count++;
    }
    if (count > 0) { centerX /= count; centerY /= count; }

    const group = createGroupLayer(
      `Group ${composition.layers.filter((l) => l.type === 'group').length + 1}`,
      centerX, centerY,
      composition.settings.durationFrames
    );

    const updatedLayers = composition.layers.map((layer) => {
      if (!selectedIds.includes(layer.id)) return layer;
      const pos = evaluateVec2(layer.transform.position, currentFrame);
      const localX = pos[0] - centerX;
      const localY = pos[1] - centerY;
      return deepSet(
        deepSet(
          deepSet(layer, 'parentId', group.id) as Layer,
          'transform.position.defaultValue', [localX, localY] as Vec2
        ) as Layer,
        'transform.position.keyframes', []
      ) as Layer;
    });

    const firstSelectedIdx = updatedLayers.findIndex((l) => selectedIds.includes(l.id));
    const newLayers = [
      ...updatedLayers.slice(0, firstSelectedIdx),
      group,
      ...updatedLayers.slice(firstSelectedIdx),
    ];

    const newComp = settleComposition({ ...composition, layers: newLayers });
    const newSel: SelectionState = sel([group.id], group.id);

    exec({
      label: 'Create Group',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  insertAnimationTemplate: (id, center) => {
    const tpl = getAnimationTemplate(id);
    if (!tpl) return;
    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;
    const playhead = useTimelineStore.getState().currentFrame;
    const c: Vec2 = center ?? [composition.settings.width / 2, composition.settings.height / 2];

    // Pure build → keyframes rebased to the playhead → ready-to-insert layers (group first).
    const layers = instantiateAnimationTemplate(tpl, { playhead, frameRate: composition.settings.frameRate, center: c });
    if (layers.length === 0) return;

    let working = composition;
    for (const l of layers) {
      working = ensureLayerHasTrack({ ...working, layers: [...working.layers, l] }, l);
    }
    const newComp = settleComposition(working);
    const groupId = layers[0].id;
    const newSel: SelectionState = sel(layers.map((l) => l.id), groupId);

    exec({
      label: `Insert “${tpl.name}”`,
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  applyLayerEdits: (label, edits) => {
    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;
    const updates = new Map((edits.update ?? []).map((l) => [l.id, l]));
    for (const id of updates.keys()) {
      if (!composition.layers.some((l) => l.id === id)) throw new Error(`no layer with id "${id}"`);
    }
    const added = edits.add ?? [];
    let working: Composition = { ...composition, layers: composition.layers.map((l) => updates.get(l.id) ?? l) };
    const stacked = new Set(edits.stack?.ids ?? []);
    for (const l of added) {
      working = { ...working, layers: [...working.layers, l] };
      if (!stacked.has(l.id)) working = ensureLayerHasTrack(working, l);
    }
    if (edits.stack && stacked.size) {
      const spot: NewTrackSpot = 'top' in edits.stack ? { top: true } : { belowLayerIds: edits.stack.belowLayerIds };
      const ids = added.filter((l) => stacked.has(l.id)).map((l) => l.id);
      working = placeOnNewTracks(working, ids, spot, createTrack, (l) => layerTypeToTrackType(l.type));
    }
    const newComp = settleComposition(working);
    const newSel: SelectionState = added.length ? sel(added.map((l) => l.id), added[0].id) : oldSel;
    exec({
      label,
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  raiseLayersToTop: (layerIds, label = 'Bring to Front') => {
    const { composition } = get();
    const ids = layerIds.filter((id) => composition.layers.some((l) => l.id === id));
    if (ids.length === 0) return;
    const oldComp = composition;
    const newComp = settleComposition(placeOnNewTracks(composition, ids, { top: true }, createTrack, (l) => layerTypeToTrackType(l.type)));
    exec({
      label,
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  insertAnimationTemplateAnimated: (id, opts = {}) => {
    // The cinematic "agent build": the editor animates itself assembling the template. Three acts,
    // all on a rising-speed clock (a few slow, legible moves up front so the user registers "the
    // agent is working", then it rushes) - while the whole editor border pulses amber and a fake
    // agent cursor flies around (see ui/agent-build). Nothing is undoable until the very end: the
    // reveal/keyframe steps are transient direct sets; only the final committed scene is one undo
    // step (so Ctrl+Z removes the whole insert, exactly like the instant path).
    const tpl = getAnimationTemplate(id);
    const st = get();
    const agent = useAgentBuildStore.getState();
    const noop = { cancel: () => {} };
    if (!tpl) { opts.onDone?.(); return noop; }
    const oldComp = st.composition, oldSel = st.selection;
    const startPlayhead = useTimelineStore.getState().currentFrame;
    const lastFrame = Math.max(0, oldComp.settings.durationFrames - 1);
    const clampFrame = (f: number) => Math.max(0, Math.min(lastFrame, Math.round(f)));
    const c: Vec2 = [oldComp.settings.width / 2, oldComp.settings.height / 2];
    const built = instantiateAnimationTemplate(tpl, { playhead: startPlayhead, frameRate: oldComp.settings.frameRate, center: c });
    if (built.length === 0) { opts.onDone?.(); return noop; }

    // Full (keyframed) set with tracks - the final committed state. `working` is SETTLED, so every
    // transient frame of the show can reuse its tracks/settings and just swap the `layers` array
    // WITHOUT re-running settleComposition (that O(N) reflow per frame was the source of the lag).
    let working = oldComp;
    for (const l of built) working = ensureLayerHasTrack({ ...working, layers: [...working.layers, l] }, l);
    working = settleComposition(working);
    const inserted = working.layers.slice(oldComp.layers.length);   // animated (final)
    const staticLayers = inserted.map(stripLayerKeyframes);          // resting-pose clones (same ids/order)

    // Which VERSION of each inserted layer is on the canvas right now (static → animated once its
    // keyframes are "placed"), and which ids are visible yet.
    const version = new Map<string, Layer>(inserted.map((l, i) => [l.id, staticLayers[i]]));
    const shownIds = new Set<string>();

    // Track heights / absolute offsets (mirror TrackArea.getTrackHeight) for the auto-scroll.
    const rowHt = (type: Track['type']) => (type === 'video' ? 45 : 22);
    const trackTop = new Map<string, number>();
    const trackHt = new Map<string, number>();
    let accH = 0;
    for (const tr of [...working.tracks].sort((a, b) => a.order - b.order)) {
      trackTop.set(tr.id, accH); trackHt.set(tr.id, rowHt(tr.type)); accH += rowHt(tr.type);
    }
    const fullHeight = accH;
    const oldTrackIds = new Set(oldComp.layers.map((l) => l.trackId).filter(Boolean) as string[]);

    // paint(): show ONLY the revealed layers and the tracks they use, so the timeline GROWS as the
    // build proceeds - early frames are cheap and the user watches rows appear, instead of all ~170
    // empty tracks showing up front (which made every frame re-render the whole timeline, so the rAF
    // steps batched together and the reveal + scroll collapsed into one jump). Existing pre-insert
    // tracks are always kept. Returns the shown tracks so the caller can pin the scroll to the bottom.
    const paint = (): Track[] => {
      const layers = [...oldComp.layers, ...inserted.filter((l) => shownIds.has(l.id)).map((l) => version.get(l.id)!)];
      const used = new Set<string>([...oldTrackIds, ...layers.map((l) => l.trackId).filter(Boolean) as string[]]);
      const tracks = working.tracks.filter((t) => used.has(t.id) || t.keepIfEmpty);
      set({ composition: { ...working, layers, tracks } });
      return tracks;
    };
    // Reveal: keep the newest row pinned to the bottom of the (growing) timeline.
    const scrollToBottom = (shownTracks: Track[]) => {
      const tl = useTimelineStore.getState();
      const vh = tl.containerHeight || 300;
      const h = shownTracks.reduce((s, tr) => s + (trackHt.get(tr.id) ?? 22), 0);
      tl.setScrollY(Math.max(0, h - vh));
    };
    // Keyframes: page the row being edited into view (whole timeline exists by then).
    const scrollRowIntoView = (trackId?: string | null) => {
      if (!trackId) return;
      const top = trackTop.get(trackId);
      if (top == null) return;
      const tl = useTimelineStore.getState();
      const vh = tl.containerHeight || 300;
      const maxScroll = Math.max(0, fullHeight - vh);
      tl.setScrollY(Math.max(0, Math.min(maxScroll, top - vh * 0.6)));
    };

    // The mathematical centre of each layer, in composition space, as a fraction of the comp - so the
    // agent cursor can fly to the exact spot a shape/box/dot lands and "click" it into place (rather
    // than clicking at random). Uses the RESTING (static) pose + the parent chain (group offset), so
    // it targets where the layer actually appears on the reveal. Clamped to stay on the canvas.
    const compW = oldComp.settings.width, compH = oldComp.settings.height;
    const staticById = new Map(staticLayers.map((s) => [s.id, s]));
    const parentLookup = [...oldComp.layers, ...staticLayers];
    const centerTarget = (layerId: string): AgentCursorTarget => {
      const s = staticById.get(layerId);
      if (!s) return { kind: 'canvasRel', fx: 0.5, fy: 0.5 };
      const [wx, wy] = getWorldPosition(s, parentLookup, startPlayhead);
      return { kind: 'canvasRel', fx: Math.max(0, Math.min(1, wx / compW)), fy: Math.max(0, Math.min(1, wy / compH)) };
    };

    const steps: { at: number; run: () => void }[] = [];
    const S = (at: number, run: () => void) => steps.push({ at, run });

    // Act 1 - reveal layers in track order (group first → parents exist), the timeline growing and
    // auto-scrolling to keep the newest row visible, on a rising-speed (Rush-E) cadence. The cursor
    // flies to each shape's centre and clicks it into place as it appears.
    const LEADIN = 620;                 // beat so the user reads "the agent is working"
    S(LEADIN - 120, () => { agent.setLabel('Placing layers…'); useTimelineStore.getState().setScrollY(0); });
    let t = LEADIN;
    let gap = 460;                      // first gaps are long/legible…
    inserted.forEach((l, k) => {
      S(t, () => {
        agent.moveCursor(centerTarget(l.id), 'arrow');
        shownIds.add(l.id);
        scrollToBottom(paint());
        agent.clickCursor();
        opts.onLayer?.(k + 1, inserted.length);
      });
      gap = Math.max(26, gap * 0.8);   // …then decay geometrically to a rush
      t += gap;
    });
    const revealEnd = t + 300;

    // Act 2 - keyframes. Sweep EVERY layer top→bottom by track position (not just the animated ones -
    // otherwise, if a template's keyframed layers cluster near the top, the view barely scrolls), so
    // the timeline travels its full height. As the sweep passes each row it pages it into view and,
    // if that layer animates, places its keyframes - a spread of "hero" layers get the slow, legible
    // treatment (select → ring the property → jog the playhead), the rest snap fast; static rows are
    // just scrolled past a little quicker.
    const heroIds = new Set(pickHeroLayers(inserted, 6).map((h) => h.id));
    const sweep = inserted
      .filter((l) => l.trackId && trackTop.has(l.trackId))
      .sort((a, b) => trackTop.get(a.trackId!)! - trackTop.get(b.trackId!)!);
    S(revealEnd, () => { opts.onKeyframes?.(); agent.setLabel('Placing keyframes…'); useTimelineStore.getState().setScrollY(0); });
    let tk = revealEnd + 160;
    let heroPace = 560;
    let heroTurn = 0;
    sweep.forEach((l) => {
      const hasKf = layerKeyframeFrames(l).length > 0;
      const isHero = hasKf && heroIds.has(l.id) && heroPropPath(l) !== null;
      if (isHero) {
        const path = heroPropPath(l)!;
        const frames = layerKeyframeFrames(l);
        const scrubFrame = (heroTurn++ % 2 === 0) ? Math.max(...frames) : Math.min(...frames);
        S(tk, () => {
          set({ selection: sel([l.id], l.id) });          // transient - restored at commit / undo
          agent.highlightProp(path);
          agent.moveCursor({ kind: 'dom', selector: `[data-prop="${path}"]` }, 'hand');
          scrollRowIntoView(l.trackId);
          useTimelineStore.getState().scrubTo(clampFrame(scrubFrame));
          version.set(l.id, l); paint();
        });
        S(tk + 130, () => agent.clickCursor());
        tk += heroPace;
        heroPace = Math.max(280, heroPace * 0.9);
      } else {
        S(tk, () => {
          if (hasKf) { version.set(l.id, l); paint(); agent.moveCursor(centerTarget(l.id), 'arrow'); agent.clickCursor(); }
          scrollRowIntoView(l.trackId);
          agent.highlightProp(null);
        });
        tk += hasKf ? 24 : 12;   // glide past static rows a bit faster
      }
    });
    const t3 = tk;
    S(Math.max(revealEnd, t3 - 40), () => agent.highlightProp(null));

    // Commit - the whole animated scene as ONE undo step; restore playhead; end the show.
    let committed = false;
    S(t3 + 320, () => {
      const newSel = sel(inserted.map((l) => l.id), inserted[0].id);
      exec({
        label: `Insert “${tpl.name}”`,
        execute: () => { set({ composition: working, selection: newSel }); },
        undo: () => { set({ composition: oldComp, selection: oldSel }); },
      });
      committed = true;
      useTimelineStore.getState().scrubTo(startPlayhead);
      agent.end();
      opts.onDone?.();
    });

    steps.sort((a, b) => a.at - b.at);
    agent.begin('Planning the scene…');

    let cancelled = false;
    let idx = 0;
    let startT = 0;
    let raf = 0;
    const loop = (now: number) => {
      if (cancelled) return;
      if (startT === 0) startT = now;
      const elapsed = now - startT;
      // Cap steps per frame: on a big template each paint re-renders a growing timeline, so a slow
      // frame could otherwise make dozens of steps come due at once and dump them together (the reveal
      // and its auto-scroll would collapse into a single jump). A small cap keeps it visibly staged -
      // the build just takes a touch longer under load instead of skipping.
      let budget = 4;
      while (idx < steps.length && steps[idx].at <= elapsed && budget-- > 0) { steps[idx].run(); idx++; }
      if (idx < steps.length) raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);

    return {
      cancel: () => {
        cancelled = true;
        cancelAnimationFrame(raf);
        agent.end();
        // If we were interrupted mid-show nothing was committed yet - revert the transient scene.
        if (!committed) {
          set({ composition: oldComp, selection: oldSel });
          useTimelineStore.getState().scrubTo(startPlayhead);
        }
      },
    };
  },

  insertAllAnimationTemplates: () => {
    const { composition, selection } = get();
    // Free users get the free templates only; premium packs are skipped (never handed out in bulk).
    const templates = isProPlan() ? ANIMATION_TEMPLATES : ANIMATION_TEMPLATES.filter((t) => !t.premium);
    if (templates.length === 0) return;
    const oldComp = composition;
    const oldSel = selection;
    const fps = composition.settings.frameRate;
    const center: Vec2 = [composition.settings.width / 2, composition.settings.height / 2];

    // Place each template right after the previous one ends (in comp frames).
    let start = useTimelineStore.getState().currentFrame;
    let working = composition;
    const allIds: string[] = [];
    let firstGroupId: string | null = null;
    for (const tpl of templates) {
      const layers = instantiateAnimationTemplate(tpl, { playhead: start, frameRate: fps, center });
      for (const l of layers) {
        working = ensureLayerHasTrack({ ...working, layers: [...working.layers, l] }, l);
        allIds.push(l.id);
      }
      if (!firstGroupId && layers.length > 0) firstGroupId = layers[0].id;
      start += Math.round(tpl.durationFrames * (fps / tpl.authorFps));
    }
    const newComp = settleComposition(working);
    const newSel: SelectionState = sel(allIds, firstGroupId);

    exec({
      label: 'Insert All Animations',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  ungroupSelection: () => {
    const { composition, selection, currentFrame } = get();
    const { selectedIds } = selection;
    const groupsToUngroup = composition.layers.filter(
      (l) => selectedIds.includes(l.id) && l.type === 'group'
    );
    if (groupsToUngroup.length === 0) return;

    const oldComp = composition;
    const oldSel = selection;

    let layers = [...composition.layers];
    const ungroupedChildIds: string[] = [];

    for (const group of groupsToUngroup) {
      const groupPos = evaluateVec2(group.transform.position, currentFrame);
      const parentId = group.parentId;

      layers = layers.map((layer) => {
        if (layer.parentId !== group.id) return layer;
        const childPos = evaluateVec2(layer.transform.position, currentFrame);
        const worldX = groupPos[0] + childPos[0];
        const worldY = groupPos[1] + childPos[1];
        ungroupedChildIds.push(layer.id);
        return deepSet(
          deepSet(
            deepSet(layer, 'parentId', parentId) as Layer,
            'transform.position.defaultValue', [worldX, worldY] as Vec2
          ) as Layer,
          'transform.position.keyframes', []
        ) as Layer;
      });

      layers = layers.filter((l) => l.id !== group.id);
    }

    const newComp = settleComposition({ ...composition, layers });
    const newSel: SelectionState = sel(ungroupedChildIds, ungroupedChildIds[0] || null);

    exec({
      label: 'Ungroup',
      // Dissolving a group can't leave it as the isolation scope - exit isolation.
      execute: () => { set({ composition: newComp, selection: newSel, activeGroupId: null }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  copySelection: () => {
    const { composition, selection, selectionSource, currentFrame } = get();
    const ids = selection.selectedIds.length > 0 ? selection.selectedIds : (selection.activeId ? [selection.activeId] : []);
    if (ids.length === 0) return;
    const withKeyframes = selectionSource === 'timeline';
    const bakeFrame = withKeyframes ? null : currentFrame;
    const layers = ids
      .map((id) => composition.layers.find((l) => l.id === id))
      .filter((l): l is Layer => !!l)
      .map((l) => {
        const snapshot = JSON.parse(JSON.stringify(l)) as Layer;
        if (!withKeyframes) processAnimatables(snapshot, bakeFrame);
        return snapshot;
      });
    if (layers.length === 0) return;
    const bindings = (composition.physicsBindings || []).filter((b) => ids.includes(b.layerId));
    set({ clipboard: { layers, withKeyframes, physicsBindings: bindings.length > 0 ? JSON.parse(JSON.stringify(bindings)) : undefined } });
  },

  pasteClipboard: (inPlace = false) => {
    const { clipboard, composition, selection, randomizeColors } = get();
    if (!clipboard || clipboard.layers.length === 0) return;
    const oldComp = composition;
    const oldSel = selection;
    let working = composition;
    const newIds: string[] = [];
    const idMap = new Map<string, string>();
    for (const source of clipboard.layers) {
      const clone = instantiatePastedLayer(source, { bakeFrame: null, randomize: randomizeColors, offset: inPlace ? 0 : 20 });
      idMap.set(source.id, clone.id);
      working = ensureLayerHasTrack({ ...working, layers: [...working.layers, clone] }, clone);
      newIds.push(clone.id);
    }
    if (clipboard.physicsBindings && clipboard.physicsBindings.length > 0) {
      const newBindings = clipboard.physicsBindings
        .filter((b) => idMap.has(b.layerId))
        .map((b) => ({ ...b, id: uid(), layerId: idMap.get(b.layerId)! }));
      working = { ...working, physicsBindings: [...(working.physicsBindings || []), ...newBindings] };
    }
    const newComp = settleComposition(working);
    const newSel: SelectionState = sel(newIds, newIds[newIds.length - 1]);
    exec({
      label: 'Paste',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  copyLayerProperties: (id) => {
    const { composition, selection, currentFrame } = get();
    const targetId = id ?? selection.activeId ?? selection.selectedIds[0];
    const layer = composition.layers.find((l) => l.id === targetId);
    if (!layer) return;
    // Snapshot the appearance resolved at the current frame (matches copySelection's bake).
    const bundle = extractLayerProperties(layer, (p) => evaluateNumber(p, currentFrame));
    set({ propertiesClipboard: bundle }); // non-undoable, mirrors copySelection
  },

  pasteLayerProperties: (ids) => {
    const { composition, selection, propertiesClipboard } = get();
    if (!propertiesClipboard) return;
    const targetIds = ids ?? (selection.selectedIds.length > 0 ? selection.selectedIds : (selection.activeId ? [selection.activeId] : []));
    if (targetIds.length === 0) return;
    const oldComp = composition;
    const idSet = new Set(targetIds);
    // applyLayerProperties deep-clones the bundle's values per call, so N targets never
    // alias the same fill array / effect object.
    const layers = composition.layers.map((l) => (idSet.has(l.id) ? applyLayerProperties(l, propertiesClipboard) : l));
    const newComp = { ...composition, layers };
    exec({
      label: 'Paste Properties',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  replaceLayerSource: (layerId, source) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer) return;
    const newLayer = applyReplaceSource(layer, source);
    if (newLayer === layer) return; // kind mismatch / no-op
    const oldComp = composition;
    const newComp = { ...composition, layers: composition.layers.map((l) => (l.id === layerId ? newLayer : l)) };
    exec({
      label: 'Replace Source',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  replaceSourceFromClipboard: (layerId) => {
    const { composition, clipboard } = get();
    const target = composition.layers.find((l) => l.id === layerId);
    if (!target || !clipboard) return;
    const kind = sourceKindForLayer(target);
    if (!kind) return;
    const match = clipboard.layers.find((l) => sourceKindForLayer(l) === kind);
    if (!match) return;
    const src = sourceFromLayer(match);
    if (src) get().replaceLayerSource(layerId, src);
  },

  replaceSourceWithAsset: (layerId, assetId) => {
    const { composition } = get();
    const target = composition.layers.find((l) => l.id === layerId);
    if (!target) return;
    const kind = sourceKindForLayer(target);
    let src: ReplaceSource | null = null;
    if (kind === 'image') {
      const m = mediaAssetManager.getImageMetadata(assetId);
      if (m) src = { kind: 'image', assetId, sourceWidth: m.width, sourceHeight: m.height, format: m.format, fileSize: m.fileSize };
      else {
        // Lazy image: decode for its dimensions, then retry the replace once.
        void mediaAssetManager.ensureImageMetadata(assetId).then((mm) => { if (mm) get().replaceSourceWithAsset(layerId, assetId); });
        return;
      }
    } else if (kind === 'video') {
      const m = mediaAssetManager.getMetadata(assetId);
      if (m) src = { kind: 'video', assetId, sourceWidth: m.width, sourceHeight: m.height, sourceDuration: m.duration, sourceFrameRate: m.frameRate };
    }
    if (src) get().replaceLayerSource(layerId, src);
  },

  duplicateSelection: () => {
    const { composition, selection, selectionSource, currentFrame, randomizeColors, lastTransform } = get();
    const ids = selection.selectedIds.length > 0 ? selection.selectedIds : (selection.activeId ? [selection.activeId] : []);
    if (ids.length === 0) return;
    const oldComp = composition;
    const oldSel = selection;
    const oldLast = lastTransform;
    // Power-duplicate: repeat the last transform (Ctrl+D builds an evenly-stepped
    // array), or the +20 default when no transform is remembered. The applied step
    // is remembered so the NEXT Ctrl+D repeats it.
    const off = lastTransform ?? { dx: 20, dy: 20, dRot: 0 };
    const bakeFrame = selectionSource === 'timeline' ? null : currentFrame;
    let working = composition;
    const newIds: string[] = [];
    const idMap = new Map<string, string>();
    for (const id of ids) {
      const source = composition.layers.find((l) => l.id === id);
      if (!source) continue;
      const clone = instantiatePastedLayer(source, { bakeFrame, randomize: randomizeColors, offset: 0 });
      offsetLayerPosition(clone, off.dx, off.dy);
      offsetLayerRotation(clone, off.dRot);
      idMap.set(source.id, clone.id);
      working = ensureLayerHasTrack({ ...working, layers: [...working.layers, clone] }, clone);
      newIds.push(clone.id);
    }
    if (newIds.length === 0) return;
    const existingBindings = (composition.physicsBindings || []).filter((b) => ids.includes(b.layerId));
    if (existingBindings.length > 0) {
      const newBindings = existingBindings
        .filter((b) => idMap.has(b.layerId))
        .map((b) => ({ ...b, id: uid(), layerId: idMap.get(b.layerId)! }));
      working = { ...working, physicsBindings: [...(working.physicsBindings || []), ...newBindings] };
    }
    const newComp = settleComposition(working);
    const newSel: SelectionState = sel(newIds, newIds[newIds.length - 1]);
    exec({
      label: 'Duplicate',
      execute: () => { set({ composition: newComp, selection: newSel, lastTransform: off }); },
      undo: () => { set({ composition: oldComp, selection: oldSel, lastTransform: oldLast }); },
    });
  },

  leaveDuplicateAtOrigin: (dx, dy) => {
    // Called mid-drag-batch (before commitDrag): clone the just-moved selection and
    // shift each clone back by (−dx,−dy) to the drag-start position. Net vs the
    // pre-drag composition = "a copy added at the origin", folded into the drag's
    // single undo. The moved originals stay selected (Ctrl+D then extends the array).
    const { composition, selection, randomizeColors } = get();
    const ids = selection.selectedIds.length > 0 ? selection.selectedIds : (selection.activeId ? [selection.activeId] : []);
    if (ids.length === 0) return;
    let working = composition;
    for (const id of ids) {
      const source = working.layers.find((l) => l.id === id);
      if (!source) continue;
      const clone = instantiatePastedLayer(source, { bakeFrame: null, randomize: randomizeColors, offset: 0 });
      offsetLayerPosition(clone, -dx, -dy);
      working = ensureLayerHasTrack({ ...working, layers: [...working.layers, clone] }, clone);
    }
    set({ composition: settleComposition(working) });
  },

  toggleRandomizeColors: () => set({ randomizeColors: !get().randomizeColors }),

  commitDrag: (label, oldComp, oldSel) => {
    const { composition, selection } = get();
    const newComp = composition;
    const newSel = selection;

    if (oldComp === newComp) return;

    const { undoStack, maxHistory } = useHistoryStore.getState();
    const cmd: Command = {
      label,
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    };
    const newStack = [...undoStack, cmd];
    if (newStack.length > maxHistory) newStack.shift();
    useHistoryStore.setState({ undoStack: newStack, redoStack: [] });
  },

  createPenPath: (vertices, closed) => {
    const { composition, selection } = get();
    const oldComp = composition;
    const oldSel = selection;

    // The pen overlay produces vertices in composition space. Re-center them
    // around their centroid so the layer transform anchors sensibly.
    let cx = 0;
    let cy = 0;
    for (const v of vertices) { cx += v.position[0]; cy += v.position[1]; }
    cx /= Math.max(1, vertices.length);
    cy /= Math.max(1, vertices.length);

    const localVertices = vertices.map((v) => ({
      position: [v.position[0] - cx, v.position[1] - cy] as Vec2,
      handleIn: [v.handleIn[0], v.handleIn[1]] as Vec2,
      handleOut: [v.handleOut[0], v.handleOut[1]] as Vec2,
      vertexType: v.vertexType,
      ...(v.handleMode ? { handleMode: v.handleMode } : {}), // M18 - keep fitted smooth-joint angle-lock
    }));

    const fillColor: [number, number, number, number] = closed ? [0.7, 0.7, 0.7, 1] : [0, 0, 0, 0];
    const count = composition.layers.filter((l) => l.type === 'shape' && l.shape.type === 'polygon').length;
    const layer = createPolygonLayer(
      `Path ${count + 1}`,
      cx, cy, localVertices, closed, fillColor,
      defaultClipFrames(composition)
    );
    if (layer.type === 'shape' && layer.shape.type === 'polygon') {
      layer.shape.strokeColor = [0.9, 0.9, 0.95, 1];
      layer.shape.strokeWidth.defaultValue = 2;
    }

    const newComp = settleComposition(ensureLayerHasTrack(
      { ...composition, layers: [...composition.layers, layer] }, layer
    ));
    const newSel: SelectionState = sel([layer.id], layer.id);

    exec({
      label: 'Create Path',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });

    return layer.id;
  },

  setPathVerticesLive: (layerId, vertices, closed) => {
    const { composition } = get();
    const layers = composition.layers.map((l) => {
      if (l.id !== layerId || l.type !== 'shape' || l.shape.type !== 'polygon') return l;
      const shape = { ...l.shape, vertices, ...(closed !== undefined ? { closed } : {}) };
      return { ...l, shape } as Layer;
    });
    set({ composition: { ...composition, layers } });
  },

  addPathPoint: (layerId, segmentIndex, t) => {
    const { composition } = get();
    const oldComp = composition;
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer || layer.type !== 'shape' || layer.shape.type !== 'polygon') return;

    const verts = layer.shape.vertices;
    const n = verts.length;
    const closed = layer.shape.closed;
    if (segmentIndex < 0 || segmentIndex >= (closed ? n : n - 1)) return;

    const a = verts[segmentIndex];
    const b = verts[(segmentIndex + 1) % n];
    const newVerts = insertPointOnSegment(verts, segmentIndex, a, b, t, closed);
    if (!newVerts) return;

    const newLayers = composition.layers.map((l) =>
      l.id === layerId && l.type === 'shape' && l.shape.type === 'polygon'
        ? ({ ...l, shape: { ...l.shape, vertices: newVerts } } as Layer)
        : l
    );

    exec({
      label: 'Add Point',
      execute: () => { set({ composition: { ...get().composition, layers: newLayers } }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  deletePathPoint: (layerId, vertexIndex) => {
    const { composition } = get();
    const oldComp = composition;
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer || layer.type !== 'shape' || layer.shape.type !== 'polygon') return;

    const verts = layer.shape.vertices;
    if (verts.length <= 2) return; // keep at least a segment
    if (vertexIndex < 0 || vertexIndex >= verts.length) return;

    const newVerts = verts.filter((_, i) => i !== vertexIndex);

    const newLayers = composition.layers.map((l) =>
      l.id === layerId && l.type === 'shape' && l.shape.type === 'polygon'
        ? ({ ...l, shape: { ...l.shape, vertices: newVerts } } as Layer)
        : l
    );

    exec({
      label: 'Delete Point',
      execute: () => { set({ composition: { ...get().composition, layers: newLayers } }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  setPathVertexType: (layerId, vertexIndex, type) => {
    const { composition } = get();
    const oldComp = composition;
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer || layer.type !== 'shape' || layer.shape.type !== 'polygon') return;

    const verts = layer.shape.vertices;
    if (vertexIndex < 0 || vertexIndex >= verts.length) return;

    const newVerts = applyVertexType(verts, vertexIndex, type, layer.shape.closed);

    const newLayers = composition.layers.map((l) =>
      l.id === layerId && l.type === 'shape' && l.shape.type === 'polygon'
        ? ({ ...l, shape: { ...l.shape, vertices: newVerts } } as Layer)
        : l
    );

    exec({
      label: 'Convert Point',
      execute: () => { set({ composition: { ...get().composition, layers: newLayers } }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  setPathVertexHandleMode: (layerId, indices, mode) => {
    const { composition } = get();
    const oldComp = composition;
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer || layer.type !== 'shape' || layer.shape.type !== 'polygon') return;
    const idxSet = new Set(indices);
    const newVerts = layer.shape.vertices.map((v, i) => (idxSet.has(i) ? { ...v, handleMode: mode } : v));
    const newLayers = composition.layers.map((l) =>
      l.id === layerId && l.type === 'shape' && l.shape.type === 'polygon'
        ? ({ ...l, shape: { ...l.shape, vertices: newVerts } } as Layer)
        : l
    );
    exec({
      label: 'Handle Mode',
      execute: () => { set({ composition: { ...get().composition, layers: newLayers } }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  healDeletePoint: (layerId, vertexIndex) => {
    const { composition } = get();
    const oldComp = composition;
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer || layer.type !== 'shape' || layer.shape.type !== 'polygon') return;

    const newVerts = healDeleteVertex(layer.shape.vertices, vertexIndex, layer.shape.closed);
    if (!newVerts) return;

    const newLayers = composition.layers.map((l) =>
      l.id === layerId && l.type === 'shape' && l.shape.type === 'polygon'
        ? ({ ...l, shape: { ...l.shape, vertices: newVerts } } as Layer)
        : l
    );

    exec({
      label: 'Delete & Heal',
      execute: () => { set({ composition: { ...get().composition, layers: newLayers } }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  closePath: (layerId) => {
    const { composition } = get();
    const oldComp = composition;
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer || layer.type !== 'shape' || layer.shape.type !== 'polygon' || layer.shape.closed) return;

    const verts = layer.shape.vertices;
    if (verts.length < 2) return;
    const first = verts[0], last = verts[verts.length - 1];
    const coincident =
      Math.hypot(first.position[0] - last.position[0], first.position[1] - last.position[1]) <= 1.5; // px, in local space
    let newVerts = verts;
    if (coincident && verts.length > 2) {
      // Merge the duplicated endpoints into one corner anchor: the survivor keeps the
      // first's outgoing handle and adopts the last's incoming handle (Figma rule).
      const merged: PathVertex = {
        position: [first.position[0], first.position[1]],
        handleIn: [last.handleIn[0], last.handleIn[1]],
        handleOut: [first.handleOut[0], first.handleOut[1]],
        vertexType: 'corner',
      };
      newVerts = [merged, ...verts.slice(1, -1)];
    }

    const newLayers = composition.layers.map((l) =>
      l.id === layerId && l.type === 'shape' && l.shape.type === 'polygon'
        ? ({ ...l, shape: { ...l.shape, vertices: newVerts, closed: true } } as Layer)
        : l
    );

    exec({
      label: 'Close Path',
      execute: () => { set({ composition: { ...get().composition, layers: newLayers } }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  concatPathLayers: (layerIdA, layerIdB) => {
    const { composition } = get();
    const oldComp = composition;
    const oldSel = get().selection;
    const a = composition.layers.find((l) => l.id === layerIdA);
    const b = composition.layers.find((l) => l.id === layerIdB);
    if (!a || a.type !== 'shape' || a.shape.type !== 'polygon' || a.shape.closed) return;
    if (!b || b.type !== 'shape' || b.shape.type !== 'polygon' || b.shape.closed) return;

    // Bring B's local vertices into A's local frame via the position delta (exact for
    // identity rotation/scale - the common freshly-drawn case).
    const posA = evaluateVec2(a.transform.position, 0);
    const posB = evaluateVec2(b.transform.position, 0);
    const dx = posB[0] - posA[0], dy = posB[1] - posA[1];
    const bLocal = b.shape.vertices.map((v): PathVertex => ({
      position: [v.position[0] + dx, v.position[1] + dy],
      handleIn: [v.handleIn[0], v.handleIn[1]],
      handleOut: [v.handleOut[0], v.handleOut[1]],
      vertexType: v.vertexType,
      ...(v.handleMode ? { handleMode: v.handleMode } : {}),
    }));
    const merged = concatPaths(a.shape.vertices, bLocal);

    const newLayers = composition.layers
      .filter((l) => l.id !== layerIdB)
      .map((l) =>
        l.id === layerIdA && l.type === 'shape' && l.shape.type === 'polygon'
          ? ({ ...l, shape: { ...l.shape, vertices: merged } } as Layer)
          : l
      );
    const newSel: SelectionState = sel([layerIdA], layerIdA);

    exec({
      label: 'Join Paths',
      execute: () => { set({ composition: { ...get().composition, layers: newLayers }, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  addMotionPath: (layerId) => {
    const { composition } = get();
    const oldComp = composition;
    const path = createMotionPath(layerId, composition.settings.durationFrames);
    const newComp = { ...composition, motionPaths: [...(composition.motionPaths || []), path] };
    exec({
      label: 'Add Motion Path',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  removeMotionPath: (pathId) => {
    const { composition } = get();
    const oldComp = composition;
    const newComp = { ...composition, motionPaths: (composition.motionPaths || []).filter((p) => p.id !== pathId) };
    exec({
      label: 'Remove Motion Path',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  updateMotionPath: (pathId, updates) => {
    const { composition } = get();
    const history = useHistoryStore.getState();
    if (history.isUndoing || history.isBatching) {
      const newPaths = (composition.motionPaths || []).map((p) =>
        p.id === pathId ? { ...p, ...updates } : p
      );
      set({ composition: { ...composition, motionPaths: newPaths } });
      return;
    }
    const oldComp = composition;
    const newPaths = (composition.motionPaths || []).map((p) =>
      p.id === pathId ? { ...p, ...updates } : p
    );
    const newComp = { ...composition, motionPaths: newPaths };
    exec({
      label: 'Update Motion Path',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  addProceduralBinding: (layerId, presetName) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer) return;
    const preset = PROCEDURAL_PRESETS.find((p) => p.name === presetName);
    if (!preset) return;
    const durationFrames = layer.outPoint - layer.inPoint;
    const binding = preset.create(layerId, durationFrames);
    const oldComp = composition;
    const existing = (composition.proceduralBindings || []).filter((b) => b.layerId !== layerId);
    const newComp = { ...composition, proceduralBindings: [...existing, binding] };
    exec({
      label: 'Add Procedural Loop',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  removeProceduralBinding: (bindingId) => {
    const { composition } = get();
    const oldComp = composition;
    const newComp = { ...composition, proceduralBindings: (composition.proceduralBindings || []).filter((b) => b.id !== bindingId) };
    exec({
      label: 'Remove Procedural Loop',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  updateProceduralBinding: (bindingId, updates) => {
    const { composition } = get();
    const history = useHistoryStore.getState();
    if (history.isUndoing || history.isBatching) {
      const newBindings = (composition.proceduralBindings || []).map((b) =>
        b.id === bindingId ? { ...b, ...updates } : b
      );
      set({ composition: { ...composition, proceduralBindings: newBindings } });
      return;
    }
    const oldComp = composition;
    const newBindings = (composition.proceduralBindings || []).map((b) =>
      b.id === bindingId ? { ...b, ...updates } : b
    );
    const newComp = { ...composition, proceduralBindings: newBindings };
    exec({
      label: 'Update Procedural Loop',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  addAnchorEdge: (sourceLayerId, targetLayerId) => {
    const { composition } = get();
    const sourceLayer = composition.layers.find((l) => l.id === sourceLayerId);
    const targetLayer = composition.layers.find((l) => l.id === targetLayerId);
    if (!sourceLayer || !targetLayer) return;
    const graph = new AnchorGraph();
    graph.rebuild(composition.anchorEdges || []);
    if (graph.wouldCycle(sourceLayerId, targetLayerId)) return;
    const edge: AnchorEdge = {
      id: uid(),
      sourceLayerId,
      targetLayerId,
      enabled: true,
      mappings: [{
        sourceProperty: 'positionX',
        targetProperty: 'positionX',
        transfer: { type: 'direct', scale: 1, offset: 0, clampMin: -Infinity, clampMax: Infinity },
      }, {
        sourceProperty: 'positionY',
        targetProperty: 'positionY',
        transfer: { type: 'direct', scale: 1, offset: 0, clampMin: -Infinity, clampMax: Infinity },
      }],
    };
    const oldComp = composition;
    const newComp = { ...composition, anchorEdges: [...(composition.anchorEdges || []), edge] };
    exec({
      label: 'Add Anchor Edge',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  removeAnchorEdge: (edgeId) => {
    const { composition } = get();
    const oldComp = composition;
    const newComp = { ...composition, anchorEdges: (composition.anchorEdges || []).filter((e) => e.id !== edgeId) };
    exec({
      label: 'Remove Anchor Edge',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  updateAnchorEdge: (edgeId, updates) => {
    const { composition } = get();
    const oldComp = composition;
    const newEdges = (composition.anchorEdges || []).map((e) =>
      e.id === edgeId ? { ...e, ...updates } : e
    );
    const newComp = { ...composition, anchorEdges: newEdges };
    exec({
      label: 'Update Anchor Edge',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  addPhysicsBinding: (layerId, role) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer) return;
    const existing = (composition.physicsBindings || []).find((b) => b.layerId === layerId);
    if (existing) return;
    const binding: PhysicsBindingDef = {
      id: uid(),
      layerId,
      enabled: true,
      role,
      material: { mass: 1, restitution: 0.3, friction: 0.5, lockAxisX: false, lockAxisY: false, lockRotation: false, linearDamping: 0.1, angularDamping: 0.05 },
      collider: { mode: 'boundingBox' },
      birthFrame: layer.inPoint,
      handoff: { velocitySource: 'auto-derive', manualMagnitude: 0, manualAngleDeg: 0, deriveSampleWindow: 3 },
      solidBeforeActivation: false,
    };
    const oldComp = composition;
    const newComp = {
      ...composition,
      physicsBindings: [...(composition.physicsBindings || []), binding],
      physicsWorld: composition.physicsWorld ?? { enabled: true, gravityX: 0, gravityY: 980, timeScale: 1, substeps: 1 },
    };
    invalidatePhysicsCache();
    set({ physicsBakeStatus: 'stale' });
    scheduleAutoBake();
    exec({
      label: 'Add Physics Binding',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  removePhysicsBinding: (bindingId) => {
    const { composition } = get();
    const oldComp = composition;
    const newComp = { ...composition, physicsBindings: (composition.physicsBindings || []).filter((b) => b.id !== bindingId) };
    invalidatePhysicsCache();
    set({ physicsBakeStatus: 'stale' });
    scheduleAutoBake();
    exec({
      label: 'Remove Physics Binding',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  updatePhysicsBinding: (bindingId, updates) => {
    const { composition } = get();
    const oldComp = composition;
    const newBindings = (composition.physicsBindings || []).map((b) =>
      b.id === bindingId ? { ...b, ...updates } : b
    );
    const newComp = { ...composition, physicsBindings: newBindings };
    invalidatePhysicsCache();
    set({ physicsBakeStatus: 'stale' });
    scheduleAutoBake();
    exec({
      label: 'Update Physics Binding',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  updatePhysicsWorld: (updates) => {
    const { composition } = get();
    const oldComp = composition;
    const currentWorld = composition.physicsWorld ?? { enabled: false, gravityX: 0, gravityY: 980, timeScale: 1, substeps: 1 };
    const newComp = { ...composition, physicsWorld: { ...currentWorld, ...updates } };
    invalidatePhysicsCache();
    set({ physicsBakeStatus: 'stale' });
    scheduleAutoBake();
    exec({
      label: 'Update Physics World',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  bakePhysics: async () => {
    const { composition } = get();
    const bindings = composition.physicsBindings || [];
    const world = composition.physicsWorld;
    if (!world?.enabled || bindings.length === 0) return;

    set({ physicsBakeStatus: 'baking', physicsBakeProgress: 0 });

    const evaluator = buildPhysicsEvaluator(composition);
    const totalFrames = composition.settings.durationFrames;
    const frameRate = composition.settings.frameRate;

    const physicsConfig = {
      enabled: world.enabled,
      gravityX: world.gravityX,
      gravityY: world.gravityY,
      timeScale: world.timeScale,
      substeps: world.substeps,
      magnets: world.magnets, // B21: magnet/attractor force fields (undefined = none)
    };

    const physicsBindings = bindings.map((b) => ({
      id: b.id,
      layerId: b.layerId,
      enabled: b.enabled,
      role: b.role as 'dynamic' | 'kinematic' | 'static' | 'ghost',
      material: b.material,
      collider: b.collider,
      birthFrame: b.birthFrame,
      endFrame: b.endFrame,
      handoff: b.handoff,
      solidBeforeActivation: b.solidBeforeActivation,
    }));

    try {
      await bakePhysicsWorld(
        physicsConfig,
        physicsBindings,
        totalFrames,
        frameRate,
        evaluator,
        composition.settings.width,
        composition.settings.height,
        (frame, total) => {
          set({ physicsBakeProgress: Math.round((frame / total) * 100) });
        },
      );
      set({ physicsBakeStatus: 'done', physicsBakeProgress: 100 });
    } catch (err) {
      console.error('Physics bake failed:', err);
      set({ physicsBakeStatus: 'idle', physicsBakeProgress: 0 });
    }
  },

  addStaggerBinding: (_targetLayerIds, config) => {
    const { composition } = get();
    const oldComp = composition;
    const newComp = { ...composition, staggerBindings: [...(composition.staggerBindings || []), config] };
    exec({
      label: 'Add Stagger Binding',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  removeStaggerBinding: (bindingId) => {
    const { composition } = get();
    const oldComp = composition;
    const newComp = { ...composition, staggerBindings: (composition.staggerBindings || []).filter((b) => b.id !== bindingId) };
    exec({
      label: 'Remove Stagger Binding',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  updateStaggerBinding: (bindingId, updates) => {
    const { composition } = get();
    const oldComp = composition;
    const newBindings = (composition.staggerBindings || []).map((b) =>
      b.id === bindingId ? { ...b, ...updates } : b
    );
    const newComp = { ...composition, staggerBindings: newBindings };
    exec({
      label: 'Update Stagger Binding',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  applyStaggerOffsets: (_bindingId, offsets) => {
    const { composition } = get();
    const oldComp = composition;

    // First pass: apply timing offsets to all affected layers.
    let newLayers = composition.layers.map((layer) => {
      const offset = offsets.get(layer.id);
      if (offset === undefined || offset === 0) return layer;
      const duration = layer.outPoint - layer.inPoint;
      return { ...layer, inPoint: layer.inPoint + offset, outPoint: layer.inPoint + offset + duration };
    });

    // Second pass: resolve overlaps. For each staggered layer, if it now
    // overlaps another clip on its track, find a compatible track that has
    // space - or create a new one.
    let newTracks = [...composition.tracks];
    const staggeredIds = new Set(
      [...offsets.entries()].filter(([, v]) => v !== 0).map(([id]) => id)
    );

    for (let i = 0; i < newLayers.length; i++) {
      const layer = newLayers[i];
      if (!staggeredIds.has(layer.id)) continue;
      if (!layer.trackId) continue;

      const overlaps = !canPlaceClipOnTrack(newLayers, layer.trackId, layer.id, layer.inPoint, layer.outPoint);
      if (!overlaps) continue;

      // Try to find an existing compatible track with space.
      const fitTrackId = findFirstFit(newLayers, newTracks, layer.type, layer.inPoint, layer.outPoint, layer.id);
      if (fitTrackId) {
        newLayers = newLayers.map((l) => l.id === layer.id ? { ...l, trackId: fitTrackId } : l);
      } else {
        // Create a new track for this layer type.
        const trackType = layerTypeToTrackType(layer.type);
        const maxOrder = newTracks.length > 0 ? Math.max(...newTracks.map((t) => t.order)) : -1;
        const newTrack = createTrack(`${layer.type} track`, trackType, maxOrder + 1);
        newTracks = [...newTracks, newTrack];
        newLayers = newLayers.map((l) => l.id === layer.id ? { ...l, trackId: newTrack.id } : l);
      }
    }

    const newComp = settleComposition({ ...composition, layers: newLayers, tracks: newTracks });
    exec({
      label: 'Apply Stagger Offsets',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  addMask: (layerId, type) => {
    const { composition, selection } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer || !layerSupportsMasks(layer)) return;
    const oldComp = composition;
    const oldSel = selection;

    const cw = composition.settings.width;
    const ch = composition.settings.height;
    const pos = layer.transform.position.defaultValue;
    // An adjustment layer has no placement of its own (it covers the frame; position stays 0, 0): its
    // first mask starts centred on the composition.
    const placed = layer.type !== 'adjustment' && Array.isArray(pos);
    const cx = placed && Array.isArray(pos) ? pos[0] : cw / 2;
    const cy = placed && Array.isArray(pos) ? pos[1] : ch / 2;
    const mask = createMask(type, cx, cy, cw * 0.4, ch * 0.4);

    const newLayers = composition.layers.map((l) => {
      if (l.id !== layerId) return l;
      const existing = 'masks' in l && Array.isArray(l.masks) ? l.masks : [];
      return { ...l, masks: [...existing, mask] } as Layer;
    });
    const newComp = { ...composition, layers: newLayers };
    const newSel = sel([layerId], layerId);

    exec({
      label: 'Add Mask',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  removeMask: (layerId, maskId) => {
    const { composition } = get();
    const oldComp = composition;
    const newLayers = composition.layers.map((l) => {
      if (l.id !== layerId || !('masks' in l) || !Array.isArray(l.masks)) return l;
      return { ...l, masks: l.masks.filter((m) => m.id !== maskId) } as Layer;
    });
    const newComp = { ...composition, layers: newLayers };
    exec({
      label: 'Remove Mask',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  updateMaskProperty: (layerId, maskId, path, value) => {
    const apply = (comp: Composition): Composition => {
      const layers = comp.layers.map((l) => {
        if (l.id !== layerId || !('masks' in l) || !Array.isArray(l.masks)) return l;
        const masks = l.masks.map((m) => (m.id === maskId ? (deepSet(m, path, value) as Mask) : m));
        return { ...l, masks } as Layer;
      });
      return { ...comp, layers };
    };

    const history = useHistoryStore.getState();
    if (history.isUndoing || history.isBatching) {
      set({ composition: apply(get().composition) });
      return;
    }
    const oldComp = get().composition;
    const newComp = apply(oldComp);
    exec({
      label: 'Update Mask',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  addMaskKeyframe: (layerId, maskId, propertyPath, frame, value) => {
    const apply = (comp: Composition): Composition => {
      const layers = comp.layers.map((l) => {
        if (l.id !== layerId || !('masks' in l) || !Array.isArray(l.masks)) return l;
        const masks = l.masks.map((m) => {
          if (m.id !== maskId) return m;
          const prop = deepGet(m, propertyPath) as AnimatableProperty;
          if (!prop || !prop.keyframes) return m;
          const existing = prop.keyframes.findIndex((k: Keyframe) => k.frame === frame);
          let newKeyframes: Keyframe[];
          if (existing >= 0) {
            newKeyframes = prop.keyframes.map((k: Keyframe, i: number) => (i === existing ? { ...k, value } : k));
          } else {
            newKeyframes = [...prop.keyframes, createKeyframe(frame, value)].sort((a, b) => a.frame - b.frame);
          }
          return deepSet(m, `${propertyPath}.keyframes`, newKeyframes) as Mask;
        });
        return { ...l, masks } as Layer;
      });
      return { ...comp, layers };
    };

    const history = useHistoryStore.getState();
    if (history.isUndoing || history.isBatching) {
      set({ composition: apply(get().composition) });
      return;
    }
    const oldComp = get().composition;
    const newComp = apply(oldComp);
    exec({
      label: 'Add Mask Keyframe',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  setRefineEdge: (layerId, refine) => {
    const apply = (comp: Composition): Composition => ({
      ...comp,
      layers: comp.layers.map((l) => {
        if (l.id !== layerId || (l.type !== 'image' && l.type !== 'video')) return l;
        const next = { ...l } as Layer & { refineEdge?: RefineEdge };
        if (refine) next.refineEdge = clampRefineEdge(refine);
        else delete next.refineEdge;
        return next as Layer;
      }),
    });
    const history = useHistoryStore.getState();
    if (history.isUndoing || history.isBatching) {
      set({ composition: apply(get().composition) });
      return;
    }
    const oldComp = get().composition;
    const newComp = apply(oldComp);
    exec({
      label: refine ? 'Refine Edge' : 'Remove Refine Edge',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  setLayerShatter: (layerId, shatter) => {
    const SHATTERABLE = ['image', 'video', 'precomp', 'text'];
    const target = get().composition.layers.find((l) => l.id === layerId);
    if (!target || !SHATTERABLE.includes(target.type)) return;
    const next = shatter === null ? undefined : sanitizeShatter(shatter);
    if (shatter !== null && !next) return;
    const apply = (comp: Composition): Composition => ({
      ...comp,
      layers: comp.layers.map((l) => {
        if (l.id !== layerId || !SHATTERABLE.includes(l.type)) return l;
        const copy = { ...l } as Layer & { shatter?: LayerShatter };
        if (next) copy.shatter = next;
        else delete copy.shatter;
        return copy as Layer;
      }),
    });
    const history = useHistoryStore.getState();
    if (history.isUndoing || history.isBatching) {
      set({ composition: apply(get().composition) });
      return;
    }
    const oldComp = get().composition;
    const newComp = apply(oldComp);
    exec({
      label: next ? (next.mode === 'cards' ? 'Card Dance' : 'Shatter') : 'Remove Shatter',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  setBlendMode: (layerId, mode) => {
    if (!BLEND_MODES.includes(mode)) return;
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer || !BLENDABLE_LAYER_TYPES.includes(layer.type) || (layer.blendMode ?? 'normal') === mode) return;
    const oldComp = composition;
    const comp: Composition = { ...composition, layers: composition.layers.map((l) => (l.id === layerId ? ({ ...l, blendMode: mode } as Layer) : l)) };
    exec({ label: 'Set Blend Mode', execute: () => set({ composition: comp }), undo: () => set({ composition: oldComp }) });
  },

  setTrackMatte: (layerId, mode, matteLayerId) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer) return;
    const oldComp = composition;
    let base = composition;
    if (mode && matteLayerId) {
      const placed = placeMatteAbove(composition, layerId, matteLayerId, createTrack, (l) => layerTypeToTrackType(l.type));
      if (!placed) return;
      if (placed !== composition) base = settleComposition(placed);
    }
    const newLayers = base.layers.map((l) => (l.id === layerId ? ({ ...l, trackMatte: mode } as Layer) : l));
    const comp: Composition = { ...base, layers: newLayers };
    exec({ label: mode ? 'Set Track Matte' : 'Clear Track Matte', execute: () => set({ composition: comp }), undo: () => set({ composition: oldComp }) });
  },

  applyMaskReveal: (layerId, maskId, kind, startFrame, durationFrames) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer || !('masks' in layer) || !Array.isArray(layer.masks)) return;
    const mask = layer.masks.find((m) => m.id === maskId);
    if (!mask) return;
    const center = mask.position.defaultValue as Vec2;
    const size = mask.size.defaultValue as Vec2;
    const keys = buildMaskReveal(kind, center, size, startFrame, durationFrames);
    const posKf = keys.position.map((k) => createKeyframe(k.frame, k.value, 'linear'));
    const sizeKf = keys.size.map((k) => createKeyframe(k.frame, k.value, 'linear'));
    const oldComp = composition;
    const newLayers = composition.layers.map((l) => {
      if (l.id !== layerId || !('masks' in l) || !Array.isArray(l.masks)) return l;
      const masks = l.masks.map((m) => (m.id === maskId
        ? { ...m, position: { ...m.position, keyframes: posKf }, size: { ...m.size, keyframes: sizeKf }, inverted: false }
        : m));
      return { ...l, masks } as Layer;
    });
    const comp: Composition = { ...composition, layers: newLayers };
    exec({ label: 'Mask Reveal', execute: () => set({ composition: comp }), undo: () => set({ composition: oldComp }) });
  },

  addPathMask: (layerId, compVertices) => {
    const { composition, selection } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer || !layerSupportsMasks(layer) || compVertices.length < 3) return null;
    const oldComp = composition;
    const oldSel = selection;
    const { center, size, vertices } = pathMaskFromComp(compVertices);
    const existing = 'masks' in layer && Array.isArray(layer.masks) ? layer.masks : [];
    const mask: Mask = { ...createMask('rectangle', center[0], center[1], size[0], size[1]), name: `Path ${existing.length + 1}`, vertices };
    const newLayers = composition.layers.map((l) => (l.id === layerId ? ({ ...l, masks: [...existing, mask] } as Layer) : l));
    const newComp = { ...composition, layers: newLayers };
    const newSel = sel([layerId], layerId);
    exec({
      label: 'Add Path Mask',
      execute: () => { set({ composition: newComp, selection: newSel }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
    return mask.id;
  },

  patchMask: (layerId, maskId, patch, label = 'Edit Mask Path') => {
    const apply = (comp: Composition): Composition => {
      const layers = comp.layers.map((l) => {
        if (l.id !== layerId || !('masks' in l) || !Array.isArray(l.masks)) return l;
        const masks = l.masks.map((m) => {
          if (m.id !== maskId) return m;
          const next = { ...m, ...patch } as Mask & Record<string, unknown>;
          for (const k of Object.keys(patch)) if ((patch as Record<string, unknown>)[k] === undefined) delete next[k];
          return next as Mask;
        });
        return { ...l, masks } as Layer;
      });
      return { ...comp, layers };
    };
    const history = useHistoryStore.getState();
    if (history.isUndoing || history.isBatching) {
      set({ composition: apply(get().composition) });
      return;
    }
    const oldComp = get().composition;
    const newComp = apply(oldComp);
    exec({
      label,
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  duplicateMask: (layerId, maskId) => {
    const oldComp = get().composition;
    const layers = oldComp.layers.map((l) => {
      if (l.id !== layerId || !('masks' in l) || !Array.isArray(l.masks)) return l;
      const idx = l.masks.findIndex((m) => m.id === maskId);
      if (idx < 0) return l;
      const clone = JSON.parse(JSON.stringify(l.masks[idx])) as Mask;
      clone.id = uid();
      clone.name = clone.name + ' Copy';
      const masks = [...l.masks];
      masks.splice(idx + 1, 0, clone);
      return { ...l, masks } as Layer;
    });
    const newComp = { ...oldComp, layers };
    exec({
      label: 'Duplicate Mask',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  reorderMask: (layerId, maskId, direction) => {
    const oldComp = get().composition;
    const layers = oldComp.layers.map((l) => {
      if (l.id !== layerId || !('masks' in l) || !Array.isArray(l.masks)) return l;
      const idx = l.masks.findIndex((m) => m.id === maskId);
      if (idx < 0) return l;
      const newIdx = direction === 'up' ? idx - 1 : idx + 1;
      if (newIdx < 0 || newIdx >= l.masks.length) return l;
      const masks = [...l.masks];
      [masks[idx], masks[newIdx]] = [masks[newIdx], masks[idx]];
      return { ...l, masks } as Layer;
    });
    const newComp = { ...oldComp, layers };
    exec({
      label: 'Reorder Mask',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  addBackgroundLayer: () => {
    const { composition } = get();
    if (composition.background.layers.length >= 10) return null;
    const oldComp = composition;
    const newLayer = createBackgroundLayer();
    const newComp = {
      ...composition,
      background: { layers: [...composition.background.layers, newLayer] },
    };
    exec({
      label: 'Add Background Layer',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
    return newLayer.id;
  },

  removeBackgroundLayer: (id) => {
    const { composition } = get();
    if (composition.background.layers.length <= 1) return;
    const oldComp = composition;
    const newComp = {
      ...composition,
      background: { layers: composition.background.layers.filter((l) => l.id !== id) },
    };
    exec({
      label: 'Remove Background Layer',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  updateBackgroundLayer: (id, updates) => {
    const { composition } = get();
    const oldComp = composition;
    const newLayers = composition.background.layers.map((l) =>
      l.id === id ? { ...l, ...updates } : l
    );
    const newComp = { ...composition, background: { layers: newLayers } };
    exec({
      label: 'Update Background',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  reorderBackgroundLayer: (id, direction) => {
    const { composition } = get();
    const oldComp = composition;
    const layers = [...composition.background.layers];
    const idx = layers.findIndex((l) => l.id === id);
    if (idx < 0) return;
    const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (targetIdx < 0 || targetIdx >= layers.length) return;
    [layers[idx], layers[targetIdx]] = [layers[targetIdx], layers[idx]];
    const newComp = { ...composition, background: { layers } };
    exec({
      label: 'Reorder Background',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  reorderLayers: (sourceIds, targetIndex) => {
    const { composition } = get();
    const oldComp = composition;

    const layers = [...composition.layers];
    const sourceSet = new Set(sourceIds);
    const movedLayers = layers.filter((l) => sourceSet.has(l.id));
    if (movedLayers.length === 0) return;

    const remaining = layers.filter((l) => !sourceSet.has(l.id));
    const clampedIndex = Math.max(0, Math.min(targetIndex, remaining.length));
    const newLayers = [
      ...remaining.slice(0, clampedIndex),
      ...movedLayers,
      ...remaining.slice(clampedIndex),
    ];

    const newComp = { ...composition, layers: newLayers };

    exec({
      label: 'Reorder Layers',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  moveClipInTime: (layerId, newInPoint, placement = 'exact') => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer) return;

    const duration = layer.outPoint - layer.inPoint;
    // No upper wall - the timeline expands to fit. Only floor at 0.
    const clamped = Math.max(0, newInPoint);
    const newOutPoint = clamped + duration;

    if (placement === 'exact') {
      const pinned = pinClipToTime(composition, layerId, clamped, newOutPoint, createTrack, (l) => layerTypeToTrackType(l.type));
      if (!pinned) return;
      const oldExact = composition;
      const exactComp = settleComposition(pinned.comp);
      exec({
        label: 'Move Clip',
        execute: () => { set({ composition: exactComp }); },
        undo: () => { set({ composition: oldExact }); },
      });
      return;
    }

    if (layer.trackId) {
      if (!canPlaceClipOnTrack(composition.layers, layer.trackId, layerId, clamped, newOutPoint)) return;
    }

    const oldComp = composition;
    const newLayers = composition.layers.map((l) =>
      l.id === layerId ? { ...l, inPoint: clamped, outPoint: newOutPoint } : l
    );
    const newComp2 = settleComposition({ ...composition, layers: newLayers });

    exec({
      label: 'Move Clip',
      execute: () => { set({ composition: newComp2 }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  applyClipTiming: (layerId, spec) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer) return null;
    const plan = planClipTiming(layer, composition.settings.frameRate, spec); // throws on a bad spec
    let next = shiftLayerKeyframes(layer, plan.keyframeShift);
    if (next.type === 'video' && plan.startOffset !== undefined) {
      next = { ...next, video: { ...next.video, startOffset: plan.startOffset, playbackRate: plan.playbackRate ?? next.video.playbackRate, reversed: plan.reversed ? true : undefined } };
    } else if (next.type === 'audio' && plan.startOffset !== undefined) {
      next = { ...next, audio: { ...next.audio, startOffset: plan.startOffset } };
    }
    const withLayer = { ...composition, layers: composition.layers.map((l) => (l.id === layerId ? next : l)) };
    const pinned = pinClipToTime(withLayer, layerId, plan.inPoint, plan.outPoint, createTrack, (l) => layerTypeToTrackType(l.type), { restackOnJump: true });
    if (!pinned) return null;
    const oldComp = composition;
    const newComp = settleComposition(pinned.comp);
    exec({
      label: 'Clip Timing',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
    const placed = newComp.layers.find((l) => l.id === layerId);
    return { ...plan, inPoint: placed?.inPoint ?? plan.inPoint, outPoint: placed?.outPoint ?? plan.outPoint, trackId: placed?.trackId ?? pinned.trackId, movedToNewTrack: pinned.movedToNewTrack, unpinnedTrack: pinned.unpinnedTrack, ...(pinned.restacked ? { restacked: true } : {}) };
  },

  moveClipToTrack: (layerId, targetTrackId, newInPoint) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer) return;

    const inPt = newInPoint ?? layer.inPoint;
    const duration = layer.outPoint - layer.inPoint;
    const outPt = inPt + duration;

    if (!canPlaceClipOnTrack(composition.layers, targetTrackId, layerId, inPt, outPt)) return;

    const oldComp = composition;
    const newLayers = composition.layers.map((l) =>
      l.id === layerId ? { ...l, trackId: targetTrackId, inPoint: inPt, outPoint: outPt } : l
    );
    const newComp2 = settleComposition({ ...composition, layers: newLayers });

    exec({
      label: 'Move to Track',
      execute: () => { set({ composition: newComp2 }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  reorderClipToTrackPosition: (layerId, targetOrder, newInPoint) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer) return;

    const inPt = newInPoint ?? layer.inPoint;
    const duration = layer.outPoint - layer.inPoint;
    const outPt = inPt + duration;

    const oldComp = composition;
    const sourceTrackId = layer.trackId;

    // Create a new track at the desired order position
    const newTrack = createTrack(`${layer.type} track`, layerTypeToTrackType(layer.type), targetOrder);

    // Reassign orders: shift existing tracks to make space
    const reorderedTracks = composition.tracks.map((t) => {
      if (t.id === sourceTrackId) return t;
      if (t.order >= targetOrder) return { ...t, order: t.order + 1 };
      return t;
    });
    reorderedTracks.push(newTrack);

    // Move the layer to the new track
    const newLayers = composition.layers.map((l) =>
      l.id === layerId ? { ...l, trackId: newTrack.id, inPoint: inPt, outPoint: outPt } : l
    );

    // Remove old track if it's now empty
    const sourceStillUsed = newLayers.some((l) => l.trackId === sourceTrackId && l.id !== layerId);
    const finalTracks = sourceStillUsed
      ? reorderedTracks
      : reorderedTracks.filter((t) => t.id !== sourceTrackId);

    const newComp = settleComposition({ ...composition, tracks: finalTracks, layers: newLayers });

    exec({
      label: 'Reorder Clip',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  canPlaceOnTrack: (layerId, trackId, inPoint, outPoint) => {
    const { composition } = get();
    return canPlaceClipOnTrack(composition.layers, trackId, layerId, inPoint, outPoint);
  },

  // Group resize: every selected clip moves the dragged edge by ONE shared
  // delta. The delta is re-clamped here against the live composition (the most
  // restrictive clip wins) so the commit can never produce an overlap, then the
  // whole change lands as a single undoable, single-settle operation.
  resizeClips: (layerIds, edge, requestedDelta) => {
    const { composition } = get();
    const ids = layerIds.filter((id) => composition.layers.some((l) => l.id === id));
    if (ids.length === 0) return;

    const delta = clampGroupResizeDelta(composition.layers, ids, edge, requestedDelta);
    if (delta === 0) return;

    const idSet = new Set(ids);
    const oldComp = composition;
    const newLayers = composition.layers.map((l) => {
      if (!idSet.has(l.id)) return l;
      const t = applyResizeDelta({ inPoint: l.inPoint, outPoint: l.outPoint }, edge, delta);
      const inPt = Math.max(0, Math.round(t.inPoint));
      const outPt = Math.max(inPt + 1, Math.round(t.outPoint));
      const updated = { ...l, inPoint: inPt, outPoint: outPt } as Layer;
      // Dragging the LEFT (head) edge must advance the media start by the same delta, else the footage
      // slides instead of the head being cut. Mirrors executeTrim 'left' and the split compensation.
      if (edge === 'left') {
        const headDelta = inPt - l.inPoint;
        if (updated.type === 'video') updated.video = { ...updated.video, startOffset: Math.max(0, updated.video.startOffset + headDelta) };
        else if (updated.type === 'audio') updated.audio = { ...updated.audio, startOffset: Math.max(0, updated.audio.startOffset + headDelta) };
      }
      return updated;
    });
    const newComp = settleComposition({ ...composition, layers: newLayers });

    exec({
      label: ids.length > 1 ? 'Resize Clips' : 'Resize Clip',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  commitClipMove: (layerId, intent) => {
    const { composition } = get();
    const layer = composition.layers.find((l) => l.id === layerId);
    if (!layer) return;

    const oldComp = composition;
    const duration = layer.outPoint - layer.inPoint;
    const inPt = Math.max(0, Math.round('inPoint' in intent ? intent.inPoint : 0));
    const outPt = inPt + duration;

    let newLayers = composition.layers;
    let newTracks = composition.tracks;

    if (intent.kind === 'sameTrack') {
      // No-op when nothing moved; reject if the slot is taken.
      if (inPt === layer.inPoint) return;
      if (layer.trackId && !canPlaceClipOnTrack(composition.layers, layer.trackId, layerId, inPt, outPt)) return;
      newLayers = composition.layers.map((l) =>
        l.id === layerId ? { ...l, inPoint: inPt, outPoint: outPt } : l
      );
    } else if (intent.kind === 'existingTrack') {
      // Reject when destination track conflicts; allow same-track drops to
      // collapse into a sameTrack-style move.
      if (intent.trackId === layer.trackId && inPt === layer.inPoint) return;
      if (!canPlaceClipOnTrack(composition.layers, intent.trackId, layerId, inPt, outPt)) return;
      newLayers = composition.layers.map((l) =>
        l.id === layerId ? { ...l, trackId: intent.trackId, inPoint: inPt, outPoint: outPt } : l
      );
    } else if (intent.kind === 'compressedInsert') {
      // Drop onto a compressed track: order is what matters, not the timestamp.
      // We assign a fractional sort key so the clip lands at insertIndex, then
      // settleComposition's reflow snaps every clip to gapless integer
      // positions. No overlap check - reflow resolves collisions by design.
      const trackClips = composition.layers
        .filter((l) => l.trackId === intent.trackId && l.id !== layerId)
        .sort((a, b) => a.inPoint - b.inPoint);
      const i = Math.max(0, Math.min(intent.insertIndex, trackClips.length));
      let sortKey: number;
      if (trackClips.length === 0) sortKey = 0;
      else if (i >= trackClips.length) sortKey = trackClips[trackClips.length - 1].outPoint + 1;
      else sortKey = trackClips[i].inPoint - 0.5;
      newLayers = composition.layers.map((l) =>
        l.id === layerId ? { ...l, trackId: intent.trackId, inPoint: sortKey, outPoint: sortKey + duration } : l
      );
    } else {
      // newTrack: insert a fresh track at the given order, shifting siblings down.
      const newTrack = createTrack(`${layer.type} track`, layerTypeToTrackType(layer.type), intent.insertOrder);
      newTracks = [
        ...composition.tracks.map((t) =>
          t.order >= intent.insertOrder ? { ...t, order: t.order + 1 } : t
        ),
        newTrack,
      ];
      newLayers = composition.layers.map((l) =>
        l.id === layerId ? { ...l, trackId: newTrack.id, inPoint: inPt, outPoint: outPt } : l
      );
    }

    const newComp = settleComposition({ ...composition, layers: newLayers, tracks: newTracks });
    if (newComp === composition) return;

    // Compressed inserts always allocate fresh layer objects (fractional sort
    // key), so reference equality can't detect a no-op reorder. Compare the
    // resulting layout instead and skip the history entry when unchanged.
    if (intent.kind === 'compressedInsert') {
      const unchanged = newComp.layers.every((nl) => {
        const ol = composition.layers.find((o) => o.id === nl.id);
        return ol && ol.trackId === nl.trackId && ol.inPoint === nl.inPoint && ol.outPoint === nl.outPoint;
      });
      if (unchanged) return;
    }

    exec({
      label: 'Move Clip',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  toggleTrackVisibility: (trackId) => {
    const { composition } = get();
    const track = composition.tracks.find((t) => t.id === trackId);
    if (!track) return;

    const oldComp = composition;
    const next = !track.visible;
    const tracks = composition.tracks.map((t) =>
      t.id === trackId ? { ...t, visible: next } : t
    );
    const newComp = { ...composition, tracks };

    exec({
      label: next ? 'Show Track' : 'Hide Track',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  toggleTrackMute: (trackId) => {
    const { composition } = get();
    const track = composition.tracks.find((t) => t.id === trackId);
    if (!track) return;

    const oldComp = composition;
    const next = !track.muted;
    const tracks = composition.tracks.map((t) =>
      t.id === trackId ? { ...t, muted: next } : t
    );
    const newComp = { ...composition, tracks };

    exec({
      label: next ? 'Mute Track' : 'Unmute Track',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  toggleTrackSolo: (trackId) => {
    const { composition } = get();
    const track = composition.tracks.find((t) => t.id === trackId);
    if (!track) return;

    const oldComp = composition;
    const next = !track.solo;
    const tracks = composition.tracks.map((t) =>
      t.id === trackId ? { ...t, solo: next } : t
    );
    const newComp = { ...composition, tracks };

    exec({
      label: next ? 'Solo Track' : 'Unsolo Track',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  clearTrackSolo: () => {
    const { composition } = get();
    if (!composition.tracks.some((t) => t.solo)) return;
    const oldComp = composition;
    const tracks = composition.tracks.map((t) => (t.solo ? { ...t, solo: false } : t));
    const newComp = { ...composition, tracks };
    exec({
      label: 'Clear Solo',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  setTrackCompressed: (trackId, compressed) => {
    const { composition } = get();
    const next = withTrackCompression(composition, trackId, !!compressed);
    if (next === composition) return;
    const oldComp = composition;
    const newComp = settleComposition(next);
    exec({
      label: compressed ? 'Compress Track' : 'Uncompress Track',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  toggleTrackCompression: (trackId) => {
    const { composition } = get();
    const track = composition.tracks.find((t) => t.id === trackId);
    if (!track) return;

    const oldComp = composition;
    const next = !isTrackCompressed(track);
    const tracks = composition.tracks.map((t) =>
      t.id === trackId ? { ...t, compressed: next } : t
    );
    const newComp = settleComposition({ ...composition, tracks });

    exec({
      label: next ? 'Compress Track' : 'Uncompress Track',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  trimSplit: (layerId) => {
    const { composition, selection } = get();
    const currentFrame = playbackController.currentFrame;
    const targetIds = layerId ? [layerId] : selection.selectedIds.length > 0 ? [...selection.selectedIds] : [];
    if (targetIds.length === 0) return;

    const oldComp = composition;
    const oldSel = selection;
    let comp = composition;
    const newSelectIds: string[] = [];
    for (const id of targetIds) {
      const result = executeTrim(comp, id, currentFrame, 'split');
      if (result) {
        comp = result.newComp;
        newSelectIds.push(result.selectId);
      } else {
        newSelectIds.push(id);
      }
    }
    if (comp === composition) return;
    const newComp = settleComposition(comp);

    exec({
      label: targetIds.length > 1 ? 'Split Clips' : 'Split Clip',
      execute: () => { set({ composition: newComp, selection: sel(newSelectIds) }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  trimLeft: (layerId) => {
    const { composition, selection } = get();
    const currentFrame = playbackController.currentFrame;
    const targetIds = layerId ? [layerId] : selection.selectedIds.length > 0 ? [...selection.selectedIds] : [];
    if (targetIds.length === 0) return;

    const oldComp = composition;
    const oldSel = selection;
    let comp = composition;
    for (const id of targetIds) {
      const result = executeTrim(comp, id, currentFrame, 'left');
      if (result) comp = result.newComp;
    }
    if (comp === composition) return;
    const newComp = settleComposition(comp);

    exec({
      label: targetIds.length > 1 ? 'Trim Left (Batch)' : 'Trim Left',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  trimRight: (layerId) => {
    const { composition, selection } = get();
    const currentFrame = playbackController.currentFrame;
    const targetIds = layerId ? [layerId] : selection.selectedIds.length > 0 ? [...selection.selectedIds] : [];
    if (targetIds.length === 0) return;

    const oldComp = composition;
    const oldSel = selection;
    let comp = composition;
    for (const id of targetIds) {
      const result = executeTrim(comp, id, currentFrame, 'right');
      if (result) comp = result.newComp;
    }
    if (comp === composition) return;
    const newComp = settleComposition(comp);

    exec({
      label: targetIds.length > 1 ? 'Trim Right (Batch)' : 'Trim Right',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  trimCutUp: (layerId) => {
    const { composition, selection } = get();
    const currentFrame = playbackController.currentFrame;
    const targetIds = layerId ? [layerId] : selection.selectedIds.length > 0 ? [...selection.selectedIds] : [];
    if (targetIds.length === 0) return;

    const oldComp = composition;
    const oldSel = selection;
    let comp = composition;
    const newSelectIds: string[] = [];
    for (const id of targetIds) {
      const result = executeTrim(comp, id, currentFrame, 'cutUp');
      if (result) {
        comp = result.newComp;
        newSelectIds.push(result.selectId);
      } else {
        newSelectIds.push(id);
      }
    }
    if (comp === composition) return;
    const newComp = settleComposition(comp);

    exec({
      label: targetIds.length > 1 ? 'Cut Up (Batch)' : 'Cut Up',
      execute: () => { set({ composition: newComp, selection: sel(newSelectIds) }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  trimCutDown: (layerId) => {
    const { composition, selection } = get();
    const currentFrame = playbackController.currentFrame;
    const targetIds = layerId ? [layerId] : selection.selectedIds.length > 0 ? [...selection.selectedIds] : [];
    if (targetIds.length === 0) return;

    const oldComp = composition;
    const oldSel = selection;
    let comp = composition;
    const newSelectIds: string[] = [];
    for (const id of targetIds) {
      const result = executeTrim(comp, id, currentFrame, 'cutDown');
      if (result) {
        comp = result.newComp;
        newSelectIds.push(result.selectId);
      } else {
        newSelectIds.push(id);
      }
    }
    if (comp === composition) return;
    const newComp = settleComposition(comp);

    exec({
      label: targetIds.length > 1 ? 'Cut Down (Batch)' : 'Cut Down',
      execute: () => { set({ composition: newComp, selection: sel(newSelectIds) }); },
      undo: () => { set({ composition: oldComp, selection: oldSel }); },
    });
  },

  extendToMaxLeft: () => {
    const { composition, selection } = get();
    const ids = selection.selectedIds;
    if (ids.length < 2) return;

    const selectedLayers = composition.layers.filter((l) => ids.includes(l.id));
    if (selectedLayers.length < 2) return;

    const earliestStart = Math.min(...selectedLayers.map((l) => l.inPoint));
    const idSet = new Set(ids);
    const oldComp = composition;
    const newLayers = composition.layers.map((l) => {
      if (!idSet.has(l.id) || l.inPoint === earliestStart) return l;
      return { ...l, inPoint: earliestStart };
    });
    const newComp = settleComposition({ ...composition, layers: newLayers });

    exec({
      label: 'Extend To Max Left',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  extendToMaxRight: () => {
    const { composition, selection } = get();
    const ids = selection.selectedIds;
    if (ids.length < 2) return;

    const selectedLayers = composition.layers.filter((l) => ids.includes(l.id));
    if (selectedLayers.length < 2) return;

    const latestEnd = Math.max(...selectedLayers.map((l) => l.outPoint));
    const idSet = new Set(ids);
    const oldComp = composition;
    const newLayers = composition.layers.map((l) => {
      if (!idSet.has(l.id) || l.outPoint === latestEnd) return l;
      return { ...l, outPoint: latestEnd };
    });
    const newComp = settleComposition({ ...composition, layers: newLayers });

    exec({
      label: 'Extend To Max Right',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  orderClipsAscending: () => {
    const { composition, selection } = get();
    const ids = selection.selectedIds;
    if (ids.length < 2) return;

    const selectedLayers = composition.layers.filter((l) => ids.includes(l.id));
    if (selectedLayers.length < 2) return;

    const oldComp = composition;
    // Sort by layer stack order (array index in layers = stack position)
    const layerIndices = new Map(composition.layers.map((l, i) => [l.id, i]));
    const byStack = [...selectedLayers].sort((a, b) => layerIndices.get(a.id)! - layerIndices.get(b.id)!);
    // Collect sorted inPoints ascending
    const inPoints = [...selectedLayers].map((l) => l.inPoint).sort((a, b) => a - b);
    // Assign inPoints in ascending order to the stack-ordered clips
    const reassignment = new Map<string, number>();
    byStack.forEach((layer, i) => {
      reassignment.set(layer.id, inPoints[i]);
    });

    const newLayers = composition.layers.map((l) => {
      const newIn = reassignment.get(l.id);
      if (newIn === undefined || newIn === l.inPoint) return l;
      const duration = l.outPoint - l.inPoint;
      return { ...l, inPoint: newIn, outPoint: newIn + duration };
    });
    const newComp = settleComposition({ ...composition, layers: newLayers });

    exec({
      label: 'Order Clips Ascending',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },

  orderClipsDescending: () => {
    const { composition, selection } = get();
    const ids = selection.selectedIds;
    if (ids.length < 2) return;

    const selectedLayers = composition.layers.filter((l) => ids.includes(l.id));
    if (selectedLayers.length < 2) return;

    const oldComp = composition;
    const layerIndices = new Map(composition.layers.map((l, i) => [l.id, i]));
    const byStack = [...selectedLayers].sort((a, b) => layerIndices.get(a.id)! - layerIndices.get(b.id)!);
    // Collect sorted inPoints descending
    const inPoints = [...selectedLayers].map((l) => l.inPoint).sort((a, b) => b - a);
    const reassignment = new Map<string, number>();
    byStack.forEach((layer, i) => {
      reassignment.set(layer.id, inPoints[i]);
    });

    const newLayers = composition.layers.map((l) => {
      const newIn = reassignment.get(l.id);
      if (newIn === undefined || newIn === l.inPoint) return l;
      const duration = l.outPoint - l.inPoint;
      return { ...l, inPoint: newIn, outPoint: newIn + duration };
    });
    const newComp = settleComposition({ ...composition, layers: newLayers });

    exec({
      label: 'Order Clips Descending',
      execute: () => { set({ composition: newComp }); },
      undo: () => { set({ composition: oldComp }); },
    });
  },
}));

function deepGet(obj: unknown, path: string): unknown {
  const keys = path.split('.');
  let current: unknown = obj;
  for (const key of keys) {
    if (current == null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

// Immutable set at `key` on either an object or an array. Arrays MUST be cloned
// via slice() with a numeric index - spreading an array into `{...arr}` would
// corrupt it into an index-keyed object (breaks `effects.0.params.1` paths).
// Layers with an editable effect stack: image layers, adjustment layers (whose stack applies to
// everything below them - B11b-gpu) and precomp layers (B57: the stack runs on the precomp texture,
// which is how text / shape layers get effects), video (B91) and 3D scenes (B95: on the rendered frame).
function hasEffectStack(l: Layer): l is ImageLayer | AdjustmentLayer | PrecompLayer | VideoLayer | Scene3DLayer {
  return l.type === 'image' || l.type === 'adjustment' || l.type === 'precomp' || l.type === 'video' || l.type === 'scene3d';
}

function cloneWith(container: unknown, key: string, value: unknown): unknown {
  if (Array.isArray(container)) {
    const arr = container.slice();
    arr[Number(key)] = value;
    return arr;
  }
  return { ...(container as Record<string, unknown>), [key]: value };
}

function deepSet(obj: unknown, path: string, value: unknown): unknown {
  // The Inspector writes array steps in bracket form (`content.spans[0].style.color`); without this
  // normalisation that set a bogus "spans[0]" key and every Font / Color control on a single-span text
  // layer silently did nothing. `a[0].b` and `a.0.b` are the same path.
  const keys = path.replace(/\[(\d+)\]/g, '.$1').split('.');
  if (keys.length === 0) return value;
  const [head, ...rest] = keys;
  if (rest.length === 0) {
    return cloneWith(obj, head, value);
  }
  // A missing intermediate object (e.g. a layer's first animProps.effectParams track) is created.
  const child = obj == null
    ? undefined
    : Array.isArray(obj)
      ? (obj as unknown[])[Number(head)]
      : (obj as Record<string, unknown>)[head];
  return cloneWith(obj, head, deepSet(child, rest.join('.'), value));
}
