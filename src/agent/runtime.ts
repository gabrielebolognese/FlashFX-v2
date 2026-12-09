// Agent-mode runtime: installs `window.__ffxAgent` so an automated agent driving this tab (over CDP,
// an MCP bridge, or the devtools console) can discover what FlashFX does and do it through the SAME
// store actions the UI uses.
//
//   __ffxAgent.listFeatures()        -> manifest (features + action specs + live catalogs)
//   __ffxAgent.getState()            -> compact summary of the active composition
//   __ffxAgent.run(actionId, args)   -> dispatch ONE whitelisted action
//
// Safety: run() only accepts action ids declared in src/agent/featureManifest.ts (AGENT_ACTIONS);
// there is no eval and no arbitrary method lookup. Editor actions already push their own history
// commands; the composite helpers below either delegate to an undoable editor action or wrap their
// change in a history Command, so every undoable action is one Ctrl+Z.

import { renderOrder, type ClipTimingSpec } from '../core/trackPlacement';
import { isTrackCompressed } from '../core/trackCompression';
import { useEditorStore } from '../store/editor';
import { useHistoryStore } from '../store/history';
import { useExpressionStore } from '../expressions/store';
import { expressionManager } from '../expressions/manager';
import { TEXT_ANIMATOR_PRESETS, createTextDecode, buildTextAnimatorPreset } from '../core/textAnimatorPresets';
import { useProjectStore } from '../project-system/hooks/useProjectStore';
import { getProjectMetadata, loadProjectScene } from '../project-system/services/projects';
import { buildProjectBundle } from '../project-system/services/ffx';
import { mediaAssetManager } from '../engine/media/assetManager';
import { useOnboardingStore } from '../onboarding/store';
import { usePanelStore, type UiMode } from '../store/panels';
import { playbackController, useTimelineStore } from '../store/timeline';
import { exportToMp4, type ExportSettings } from '../codec/exporter';
import { collectExportImageAssets, collectExportVideoDecodes, resolveRequestedExportSize } from '../codec/exportMath';
import { WebGPURenderer } from '../engine/renderer';
import { EXPORT_MOTION_BLUR_SAMPLES } from '../store/preview';
import { ExportFrameSource } from '../engine/video/exportFrameSource';
import { PARTICLE_PRESETS } from '../particles/presets';
import { evaluateNumber, evaluateVec2, resolveFrame } from '../core/interpolation';
import { getTextInkMetrics, getTextLayout, measureStringWidth } from '../engine/textAtlas';
import { evalPathAnchors, pathFractionAtAngle } from '../core/shapeModifiers';
import { planAgentMotionPath } from '../core/agentMotionPath';
import { uid } from '../core/factory';
import { ensureCompositionFonts, ensureFontFace } from '../engine/fonts';
import { MAX_FONT_BYTES, hydrateCustomFonts, useCustomFontStore } from '../engine/customFonts';
import type { FontWeight, Layer, LayerAnimProps, LayerShatter, ParticleLayer, ResolvedText, TextLayer, Vec2, Vec4 } from '../core/types';
import {
  AGENT_ACTIONS,
  AGENT_MANIFEST_SCHEMA_VERSION,
  buildAgentManifest,
  type AgentActionSpec,
  type AgentHelperMethod,
  type AgentManifest,
} from './featureManifest';
import { buildAgentCatalogs, type AgentCatalogs } from './catalogs';
import { didYouMean, missingLayerMessage } from './suggest';
import {
  buildAgentCursor, findCursorRig, planCursorMove, planCursorClick, buildClickRipple, planCursorIcon, cursorIconAt,
  ALL_AGENT_CURSOR_ICONS, buildMissingCursorIcon, type AgentCursorIcon,
} from '../animation-templates/cursorRig';
import {
  planSelectionBox, planAnchorSquares, planReadout, planGuideLabel, planGuideLine, sampleFromResolved, readoutValue, readoutCounter,
  READOUT_PRESETS, READOUT_QUANTITIES, type ReadoutLine, type ReadoutQuantity, type TargetSample,
} from '../animation-templates/designKit';
import { buildPixelBlockMask } from '../animation-templates/pixelBlockReveal';
import { buildPixelSparkle } from '../animation-templates/pixelSparkle';
import { isPixelBlockOrder } from '../core/pixelBlocks';
import { SHATTER_DEFAULTS, SHATTER_MODES, SHATTER_CARD_ORDERS, sanitizeShatter, shatterPieces, compToLayer, layerToComp } from '../core/destruction/shatter';
import { layerEffectsRoute, parseAgentEffects } from '../core/effects/layerEffects';
import { LIQUID_DRIP_DEFAULTS } from '../core/effects/liquidDrip';
import { SHOCKWAVE_DEFAULTS, shockwaveParamsPx } from '../core/effects/impactEffects';
import { normalizeTextCounter, counterTextAt } from '../core/textCounter';
import { normalizeTextStyleKeys } from '../core/textStyleKeys';
import { EASINGS } from '../core/easings';
import { EFFECT_TYPE, getEffectDefByType } from '../core/effects/effectRegistry';
import { buildKeyframesFromSpecs, easeSpecError } from '../core/keyframeSpecs';
import type { KeyframeEaseSpec, KeyframeSpec } from '../core/keyframeSpecs';
import { layoutCardSwarm, swarmWorldPoint, type SwarmVec3, type SwarmVolume } from '../core/cardSwarm';
import { planCardSwarm, SWARM_PILL_LABELS, type SwarmSource } from '../animation-templates/cardSwarm';
import { normalizeTextCaret } from '../core/textCaret';
import { normalizeTextTyping, typingFrames, type TypingEase } from '../core/textTyping';
import { planPromptBox, type PromptBoxSpec } from '../animation-templates/promptBox';
import { pickSourceSlot } from '../cloner/sources';
import { generateSfxAsset, extractAudioSegmentAsset, renderClipAudioAsset, type GenerateSfxRequest } from '../engine/audio/audioAssets';
import { runSilhouetteMatte } from '../engine/matte/silhouetteMatteJob';
import { runFlowBake } from '../engine/flow/flowBakeJob';
import { runTrackPoint } from '../engine/tracking/trackPointJob';
import { runDepthEstimate, runDepthPlane } from '../engine/depth/depthJob';
import { DEPTH_MODEL_IDS, isDepthModelId } from '../core/depth/depthModels';
import { SCENE3D_DEPTH_EDGES, type Scene3DDepthEdge } from '../core/scene3d/types';
import { isFlowQuality, FLOW_QUALITIES } from '../core/flow/flowBake';
import { DEFAULT_MATTE_MODEL, MATTE_MODEL_IDS, isMatteApplyMode, isMatteModelId, type MatteApplyMode, type MatteModelId } from '../core/matte/silhouetteMatte';
import { placementForHit, isSfxKind, SFX_KINDS } from '../core/audio/sfxSynth';
import { videoAudioPlan, videoLayerAudioTiming, planSourceSecondsAt } from '../core/audio/videoAudio';

export interface AgentLayerSummary {
  id: string;
  name: string;
  type: Layer['type'];
  parentId: string | null;
  visible: boolean;
  inPoint?: number;
  outPoint?: number;
  text?: string;
  maskIds?: string[];
  /** Timeline track the layer's clip sits on (null = none). */
  trackId?: string | null;
  /** Properties with animated overrides (B33/B47/B50), e.g. ["fillColor", "glowIntensity", "effect 170_0"]. */
  animProps?: string[];
  /** B53: true on 3D cards (toggleLayer3D) and cameras. */
  is3D?: boolean;
  /** B53: true when the layer is corner-pinned (setCornerPin). */
  cornerPin?: boolean;
}

export interface AgentBackgroundSummary {
  id: string;
  type: string;
  enabled: boolean;
  opacity: number;
}

export interface AgentTrackSummary {
  id: string;
  name: string;
  type: string;
  order: number;
  visible: boolean;
  locked: boolean;
  /** Magnetic (compressed) track: clips are packed gaplessly from frame 0 (video tracks default to it). */
  magnetic: boolean;
}

export interface AgentStateSummary {
  compositionId: string;
  compositionName: string;
  width: number;
  height: number;
  fps: number;
  durationFrames: number;
  currentFrame: number;
  isPlaying: boolean;
  selectedIds: string[];
  activeLayerId: string | null;
  layers: AgentLayerSummary[];
  /** The composition background stack, bottom first (edit with editor.updateBackgroundLayer). */
  background: AgentBackgroundSummary[];
  /** Timeline tracks (order 0 = top of the timeline). */
  tracks: AgentTrackSummary[];
  canUndo: boolean;
  canRedo: boolean;
}

export type AgentRunResult =
  | { ok: true; actionId: string; result: unknown; activeLayerId: string | null; undoDepth: number }
  | { ok: false; actionId: string; error: string };

export interface AgentExportChunk {
  /** Base64 of bytes [offset, offset + length) of the exported file. */
  base64: string;
  offset: number;
  length: number;
  total: number;
}

export interface FfxAgentApi {
  version: string;
  listFeatures: () => AgentManifest & { catalogs: AgentCatalogs };
  getState: () => AgentStateSummary;
  run: (actionId: string, args?: unknown) => Promise<AgentRunResult>;
  /** Read a slice of a finished `agent.exportMp4` / `agent.exportProject` file (so a CDP / MCP bridge can stream it out). */
  readExport: (exportId: string, offset: number, length: number) => Promise<AgentExportChunk>;
  /** Free a finished export's bytes. Returns false when the id is unknown. */
  releaseExport: (exportId: string) => boolean;
  /** Stage a chunk of a media file for agent.importMedia (chunks in order, offset = bytes so far). */
  writeUpload: (uploadId: string, offset: number, base64: string) => { uploadId: string; bytes: number };
  /** Drop a staged upload that will not be imported. Returns false when the id is unknown. */
  discardUpload: (uploadId: string) => boolean;
}

declare global {
  interface Window {
    __ffxAgent?: FfxAgentApi;
  }
}

const ACTIONS_BY_ID: ReadonlyMap<string, AgentActionSpec> = new Map(AGENT_ACTIONS.map((a) => [a.id, a]));

function summarizeLayer(layer: Layer): AgentLayerSummary {
  const out: AgentLayerSummary = {
    id: layer.id,
    name: layer.name,
    type: layer.type,
    parentId: layer.parentId,
    visible: layer.visible,
  };
  if ('inPoint' in layer && typeof layer.inPoint === 'number') out.inPoint = layer.inPoint;
  if ('outPoint' in layer && typeof layer.outPoint === 'number') out.outPoint = layer.outPoint;
  if (layer.type === 'text') out.text = layer.content.spans.map((s) => s.text).join('');
  if ('masks' in layer && Array.isArray(layer.masks) && layer.masks.length) out.maskIds = layer.masks.map((m) => m.id);
  if ('trackId' in layer) out.trackId = (layer as { trackId?: string | null }).trackId ?? null;
  if (layer.is3D) out.is3D = true;
  if (layer.cornerPin) out.cornerPin = true;
  const anim = (layer as { animProps?: Record<string, unknown> }).animProps;
  if (anim) {
    const keys: string[] = [];
    for (const [k, v] of Object.entries(anim)) {
      if (k === 'effectParams' && v && typeof v === 'object') keys.push(...Object.keys(v).map((e) => `effect ${e}`));
      else if (v) keys.push(k);
    }
    if (keys.length) out.animProps = keys;
  }
  return out;
}

export function getAgentState(): AgentStateSummary {
  const ed = useEditorStore.getState();
  const hist = useHistoryStore.getState();
  const comp = ed.composition;
  return {
    compositionId: comp.id,
    compositionName: comp.name,
    width: comp.settings.width,
    height: comp.settings.height,
    fps: comp.settings.frameRate,
    durationFrames: comp.settings.durationFrames,
    // The real playhead lives in the timeline store / playbackController (the editor store's
    // currentFrame / isPlaying fields are not what the preview follows).
    currentFrame: useTimelineStore.getState().currentFrame,
    isPlaying: useTimelineStore.getState().isPlaying,
    selectedIds: [...ed.selection.selectedIds],
    activeLayerId: ed.selection.activeId,
    layers: comp.layers.map(summarizeLayer),
    background: (comp.background?.layers ?? []).map((b) => ({ id: b.id, type: b.type, enabled: b.enabled, opacity: b.opacity })),
    tracks: comp.tracks.map((t) => ({ id: t.id, name: t.name, type: t.type, order: t.order, visible: t.visible, locked: t.locked, magnetic: isTrackCompressed(t) })),
    canUndo: hist.undoStack.length > 0,
    canRedo: hist.redoStack.length > 0,
  };
}

/** Map `args` (object keyed by param name, positional array, or nothing) onto the spec's params. */
export function normalizeArgs(spec: AgentActionSpec, args: unknown): unknown[] {
  let positional: unknown[];
  if (args === undefined || args === null) positional = [];
  else if (Array.isArray(args)) positional = args;
  else if (typeof args === 'object') {
    const obj = args as Record<string, unknown>;
    const known = new Set(spec.params.map((p) => p.name));
    const unknownKeys = Object.keys(obj).filter((k) => !known.has(k));
    if (unknownKeys.length) {
      // B67: name the likely intended argument ("layerID" -> "layerId", "ease" on a layer action...).
      const names = spec.params.map((p) => p.name);
      const hints = unknownKeys.map((k) => didYouMean(k, names, 1)).filter(Boolean);
      throw new Error(`unknown argument(s) ${unknownKeys.join(', ')}${hints.length === 1 && unknownKeys.length === 1 ? hints[0] : ''}; ${spec.id} expects ${names.join(', ') || 'no arguments'}`);
    }
    positional = spec.params.map((p) => obj[p.name]);
  } else throw new Error('args must be an object keyed by param name or a positional array');

  if (positional.length > spec.params.length) {
    throw new Error(`too many arguments: ${spec.id} takes ${spec.params.length} (${spec.params.map((p) => p.name).join(', ') || 'none'})`);
  }
  spec.params.forEach((p, i) => {
    const v = positional[i];
    if (v === undefined) {
      if (!p.optional && !p.type.includes('undefined')) throw new Error(`missing required argument "${p.name}" (${p.type}) for ${spec.id}`);
      return;
    }
    if (v === null && p.type.includes('null')) return;
    if (p.values && !p.values.includes(v as string)) {
      throw new Error(`"${p.name}" must be one of ${p.values.join(', ')}${typeof v === 'string' ? didYouMean(v, p.values, 1) : ''}`);
    }
  });
  // Trim trailing undefineds so optional params keep their defaults.
  let end = positional.length;
  while (end > 0 && positional[end - 1] === undefined) end--;
  return positional.slice(0, end);
}

// B54 option readers (agent args arrive as JSON).
function pbObject(v: unknown, label: string): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error(`"${label}" must be an object`);
  return v as Record<string, unknown>;
}
function pbNum(v: unknown, label: string): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`"${label}" must be a number`);
  return v;
}
function pbOptNum(v: unknown, label: string): number | undefined {
  return v === undefined || v === null ? undefined : pbNum(v, label);
}
function pbRect(v: unknown, label: string): { x: number; y: number; width: number; height: number } {
  const r = pbObject(v, label);
  const out = { x: pbNum(r.x, `${label}.x`), y: pbNum(r.y, `${label}.y`), width: pbNum(r.width, `${label}.width`), height: pbNum(r.height, `${label}.height`) };
  if (out.width <= 0 || out.height <= 0) throw new Error(`"${label}" needs a positive width and height`);
  return out;
}

function requireLayer(layerId: unknown): Layer {
  const layers = useEditorStore.getState().composition.layers;
  const layer = layers.find((l) => l.id === layerId);
  if (!layer) throw new Error(missingLayerMessage(layerId, layers));
  return layer;
}

/**
 * B67: editor.* store actions return silently when their target layer does not exist (the UI never passes a
 * stale id), so an agent saw ok: true and nothing changed. Check the `layerId` first param up front.
 * agent.* helpers already throw through requireLayer.
 */
function assertTargetLayerExists(spec: AgentActionSpec, positional: readonly unknown[]): void {
  if (spec.store !== 'editor' || spec.params[0]?.name !== 'layerId') return;
  const id = positional[0];
  if (id === undefined || id === null) return; // missing-arg errors are normalizeArgs' job
  const layers = useEditorStore.getState().composition.layers;
  if (!layers.some((l) => l.id === id)) throw new Error(missingLayerMessage(id, layers));
}

function requireTextLayer(layerId: unknown): TextLayer {
  const layer = requireLayer(layerId);
  if (layer.type !== 'text') throw new Error(`layer "${String(layerId)}" is a ${layer.type}, not a text layer`);
  return layer;
}

const PROJECT_FORMATS = {
  long: { width: 1920, height: 1080 },
  short: { width: 1080, height: 1920 },
} as const;

// rAF is paused in hidden / occluded tabs (a headed automation window behind others), so never wait on
// it alone: whichever comes first, the next frame or a short timeout.
const nextFrame = () => new Promise<void>((r) => { requestAnimationFrame(() => r()); setTimeout(r, 100); });
const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Finished exports (MP4 renders and .ffx project bundles) held for readExport (keyed by a counter id, never by time). */
const finishedExports = new Map<string, Blob>();
let exportSeq = 0;

/** Decode base64 (optionally a data: URL) into bytes. */
function base64ToBytes(data: unknown): Uint8Array<ArrayBuffer> {
  if (typeof data !== 'string' || !data) throw new Error('"data" must be a non-empty base64 string');
  const comma = data.startsWith('data:') ? data.indexOf(',') : -1;
  const binary = atob(comma >= 0 ? data.slice(comma + 1) : data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', svg: 'image/svg+xml', avif: 'image/avif',
};

// B49: headless video / audio import. Files can be large, so the bridge stages them in chunks with
// __ffxAgent.writeUpload(uploadId, offset, base64) (no single huge CDP message), then calls
// agent.importMedia with the uploadId. Small files can still pass `data` inline.
const VIDEO_MIME_BY_EXT: Record<string, string> = {
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska', avi: 'video/x-msvideo',
};
const AUDIO_MIME_BY_EXT: Record<string, string> = {
  mp3: 'audio/mpeg', wav: 'audio/wav', m4a: 'audio/mp4', aac: 'audio/aac', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', flac: 'audio/flac',
};

/** Staged chunked uploads, keyed by a bridge-chosen id. Bytes must arrive in order. */
const stagedUploads = new Map<string, { parts: Uint8Array<ArrayBuffer>[]; bytes: number }>();
/** Cap on everything staged at once (a runaway bridge must not exhaust the tab's memory). */
const MAX_STAGED_BYTES = 2 * 1024 * 1024 * 1024;

function writeUpload(uploadId: string, offset: number, base64: string): { uploadId: string; bytes: number } {
  if (typeof uploadId !== 'string' || !uploadId) throw new Error('uploadId must be a non-empty string');
  let entry = stagedUploads.get(uploadId);
  if (!entry) {
    if (offset !== 0) throw new Error(`upload "${uploadId}" must start at offset 0`);
    entry = { parts: [], bytes: 0 };
    stagedUploads.set(uploadId, entry);
  }
  if (offset !== entry.bytes) throw new Error(`upload "${uploadId}": expected offset ${entry.bytes}, got ${offset}`);
  const chunk = base64ToBytes(base64);
  let total = chunk.length;
  for (const e of stagedUploads.values()) total += e.bytes;
  if (total > MAX_STAGED_BYTES) throw new Error('staged uploads exceed 2 GB; import or discard some first');
  entry.parts.push(chunk);
  entry.bytes += chunk.length;
  return { uploadId, bytes: entry.bytes };
}

/** The bytes of a staged upload (consumed) or of inline base64 `data`. */
function takeMediaBytes(data: unknown, uploadId: unknown): BlobPart[] {
  if (typeof uploadId === 'string' && uploadId) {
    const entry = stagedUploads.get(uploadId);
    if (!entry) throw new Error(`no staged upload "${uploadId}" (send it with __ffxAgent.writeUpload first)`);
    stagedUploads.delete(uploadId);
    return entry.parts;
  }
  return [base64ToBytes(data)];
}

function mediaKindOf(fileName: string, mimeType: unknown): { kind: 'video' | 'audio' | 'image'; type: string } {
  const ext = fileName.split('.').pop()?.toLowerCase() ?? '';
  const type = typeof mimeType === 'string' && mimeType ? mimeType : (VIDEO_MIME_BY_EXT[ext] ?? AUDIO_MIME_BY_EXT[ext] ?? IMAGE_MIME_BY_EXT[ext]);
  if (!type) throw new Error(`cannot tell the media type of "${fileName}"; pass mimeType (video/mp4, audio/mpeg, image/png, ...)`);
  if (type.startsWith('video/')) return { kind: 'video', type };
  if (type.startsWith('audio/')) return { kind: 'audio', type };
  if (type.startsWith('image/')) return { kind: 'image', type };
  throw new Error(`"${type}" is not a video, audio or image type`);
}

/** Import an image blob (SVG rasterized first) into the open project's media pool. */
async function importImageBlob(projectId: string, blob: Blob, name: string, type: string, rasterSize: unknown) {
  let finalBlob = blob;
  let finalName = name;
  if (type === 'image/svg+xml') {
    const size = typeof rasterSize === 'number' && rasterSize > 0 ? Math.min(8192, Math.round(rasterSize)) : 1024;
    finalBlob = await rasterizeSvg(blob, size);
    finalName = `${name.replace(/\.svg$/i, '')}.png`;
  }
  const file = new File([finalBlob], finalName, { type: finalBlob.type || type });
  const { assetId, metadata } = await mediaAssetManager.importImage(file, projectId);
  return { assetId, width: metadata.width, height: metadata.height, name: finalName };
}

/** SVG cannot go through createImageBitmap(blob): rasterize it to a PNG whose longest side is `size` px. */
async function rasterizeSvg(svg: Blob, size: number): Promise<Blob> {
  const url = URL.createObjectURL(svg);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    const nw = img.naturalWidth || size;
    const nh = img.naturalHeight || size;
    const k = size / Math.max(nw, nh);
    const w = Math.max(1, Math.round(nw * k));
    const h = Math.max(1, Math.round(nh * k));
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no 2D canvas to rasterize the SVG');
    ctx.drawImage(img, 0, 0, w, h);
    return await canvas.convertToBlob({ type: 'image/png' });
  } finally {
    URL.revokeObjectURL(url);
  }
}

function requireActiveProjectId(): string {
  const { activeProjectId, view } = useProjectStore.getState();
  if (!activeProjectId || view !== 'editor') throw new Error('no project is open (call agent.createProject first)');
  return activeProjectId;
}

/** The Viewport attaches its WebGPU renderer asynchronously (after the project opens and the device
 *  initializes). Until then a seek renders nothing and a screenshot is black, so wait for it. */
async function waitForRenderer(timeoutMs = 30000): Promise<boolean> {
  for (let waited = 0; waited < timeoutMs && !playbackController.getRenderer(); waited += 50) await delay(50);
  return playbackController.getRenderer() !== null;
}

/** Wait until the editor holds the document of `projectId` (ProjectApp installs it asynchronously). */
async function waitForOpenedProject(projectId: string): Promise<void> {
  const doc = await loadProjectScene(projectId);
  if (!doc) throw new Error('the project scene could not be read back');
  for (let i = 0; i < 200 && useEditorStore.getState().rootCompositionId !== doc.rootCompositionId; i++) await delay(50);
  if (useEditorStore.getState().rootCompositionId !== doc.rootCompositionId) throw new Error('timed out waiting for the editor to open the project');
  await waitForRenderer();
  await nextFrame();
  await nextFrame();
  playbackController.renderCurrentFrame();
}

// ---------------------------------------------------------------------------------------------
// B48: full-resolution frame renders (pixel-true checks and side-by-sides with reference videos)
// ---------------------------------------------------------------------------------------------

/** One offscreen renderer reused across renderFrame calls (re-created when the size changes). */
let frameRenderer: { renderer: WebGPURenderer; width: number; height: number } | null = null;
/** B68: render_frame's own video frames + decode session (like the exporter's), kept across calls so a
 *  run of consecutive frames decodes forward; released after a few idle seconds (frees the decoders). */
let frameSource: ExportFrameSource | null = null;
let frameSourceIdle: ReturnType<typeof setTimeout> | null = null;
const FRAME_SOURCE_IDLE_MS = 4000;
function releaseFrameSource(): void {
  if (frameSourceIdle) { clearTimeout(frameSourceIdle); frameSourceIdle = null; }
  frameRenderer?.renderer.setVideoFrameSource(null);
  const src = frameSource;
  frameSource = null;
  void src?.dispose();
}
/** Serialize frame renders: they share the renderer and its canvas. */
let frameRenderChain: Promise<unknown> = Promise.resolve();

const MAX_RENDER_SIDE = 4096;

function renderSize(width: unknown, height: unknown): { w: number; h: number } {
  const comp = useEditorStore.getState().composition;
  const cw = comp.settings.width, ch = comp.settings.height;
  let w = typeof width === 'number' && width > 0 ? Math.round(width) : 0;
  let h = typeof height === 'number' && height > 0 ? Math.round(height) : 0;
  if (!w && !h) { w = cw; h = ch; } else if (!h) h = Math.round((w * ch) / cw); else if (!w) w = Math.round((h * cw) / ch);
  if (w > MAX_RENDER_SIDE || h > MAX_RENDER_SIDE) throw new Error(`render size ${w}x${h} exceeds ${MAX_RENDER_SIDE} px`);
  return { w: Math.max(2, w), h: Math.max(2, h) };
}

/**
 * Render one composition frame through an offscreen WebGPURenderer exactly like the MP4 exporter does
 * (same resolve context, export-quality motion blur, full-resolution video decode, images resident),
 * then copy it to a fresh canvas. Never touches the DOM or the preview.
 */
async function renderCompFrame(frame: number, w: number, h: number): Promise<OffscreenCanvas> {
  const job = frameRenderChain.then(async () => {
    if (frameSourceIdle) { clearTimeout(frameSourceIdle); frameSourceIdle = null; }
    if (!frameRenderer || frameRenderer.width !== w || frameRenderer.height !== h) {
      releaseFrameSource();
      frameRenderer?.renderer.destroy();
      frameRenderer = null;
      const r = new WebGPURenderer();
      if (!(await r.initializeOffscreen(w, h))) throw new Error('WebGPU is not available for an offscreen render');
      r.setMotionBlurSamples(EXPORT_MOTION_BLUR_SAMPLES);
      r.setExportMode(true);
      frameRenderer = { renderer: r, width: w, height: h };
    }
    const r = frameRenderer.renderer;
    const ed = useEditorStore.getState();
    const comp = ed.composition;
    const f = Math.max(0, Math.min(comp.settings.durationFrames - 1, Math.round(frame)));
    // B52: lazy font faces load before the frame is resolved (measured) and rasterized.
    await ensureCompositionFonts(comp, ed.getComposition);
    const data = resolveFrame(comp, f, { getComposition: ed.getComposition, depth: 0, visited: new Set() });
    // Full-resolution source frames through the exporter's own frame source (B68): never a buffered
    // half-res preview proxy, and the preview scheduler is left alone.
    const decodes = collectExportVideoDecodes(data.layers);
    if (decodes.length && !frameSource) frameSource = new ExportFrameSource();
    if (frameSource) {
      r.setVideoFrameSource(frameSource);
      await frameSource.prepare(decodes);
    }
    // (B100: plus pictures on textured scene3d surfaces, and images inside precomps.)
    await Promise.all(collectExportImageAssets(data.layers).map((id) => mediaAssetManager.ensureImageBitmap(id)));
    try {
      await r.renderFrameAsync(data, 'offscreen');
    } finally {
      if (frameSource) {
        if (frameSourceIdle) clearTimeout(frameSourceIdle);
        frameSourceIdle = setTimeout(releaseFrameSource, FRAME_SOURCE_IDLE_MS);
      }
    }
    const src = r.getOffscreenCanvas();
    if (!src) throw new Error('the offscreen renderer has no canvas');
    const copy = new OffscreenCanvas(w, h);
    const g = copy.getContext('2d');
    if (!g) throw new Error('no 2D canvas to read the frame back');
    g.drawImage(src, 0, 0);
    return copy;
  });
  frameRenderChain = job.catch(() => undefined);
  return job;
}

async function keepPng(canvas: OffscreenCanvas): Promise<{ exportId: string; bytes: number }> {
  const blob = await canvas.convertToBlob({ type: 'image/png' });
  const exportId = `export-${++exportSeq}`;
  finishedExports.set(exportId, blob);
  return { exportId, bytes: blob.size };
}

/** Composite helpers: each is one undoable step built on real store actions / history commands.
 *  (createProject / exportMp4 are session-level and not undoable, like their UI counterparts.) */
// ----- B76 design-tool UI kit: argument checks + target sampling shared by the four actions -----
function dkOptions(v: unknown): Record<string, unknown> {
  if (v === undefined || v === null) return {};
  if (typeof v !== 'object' || Array.isArray(v)) throw new Error('"options" must be an object');
  return v as Record<string, unknown>;
}
function dkNum(v: unknown, label: string): number | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`"${label}" must be a number`);
  return v;
}
function dkColor(v: unknown, label: string): [number, number, number, number] | undefined {
  if (v === undefined || v === null) return undefined;
  if (!(Array.isArray(v) && v.length === 4 && v.every((c) => typeof c === 'number' && Number.isFinite(c)))) throw new Error(`"${label}" must be an RGBA colour [r, g, b, a] (0..1)`);
  return [v[0], v[1], v[2], v[3]];
}
function dkVec2(v: unknown, label: string): Vec2 | undefined {
  if (v === undefined || v === null) return undefined;
  if (!(Array.isArray(v) && v.length === 2 && v.every((c) => typeof c === 'number' && Number.isFinite(c)))) throw new Error(`"${label}" must be [x, y]`);
  return [v[0], v[1]];
}
function dkName(v: unknown): string | undefined {
  return typeof v === 'string' && v.trim() ? v.trim() : undefined;
}
function dkIndexList(v: unknown, label: string): number[] | undefined {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || !v.every((i) => typeof i === 'number' && Number.isInteger(i))) throw new Error(`"${label}" must be an array of vertex indices`);
  return v as number[];
}
function dkBox(s: TargetSample): { frame: number; center: Vec2; width: number; height: number; rotation: number; corners: Vec2[] } {
  const r = (n: number): number => Math.round(n * 100) / 100;
  return { frame: s.frame, center: [r(s.center[0]), r(s.center[1])], width: r(s.width), height: r(s.height), rotation: r(s.rotation), corners: s.corners.map((c): Vec2 => [r(c[0]), r(c[1])]) };
}
/** [start, end) of the kit clip: default the target's own clip; at most 3600 sampled frames. */
function dkRange(startFrame: unknown, endFrame: unknown, target: Layer): { start: number; end: number } {
  const start = Math.round(dkNum(startFrame, 'startFrame') ?? target.inPoint);
  const end = Math.round(dkNum(endFrame, 'endFrame') ?? target.outPoint);
  if (!(end > start)) throw new Error('"endFrame" must be after "startFrame"');
  if (end - start > 3600) throw new Error('the range is longer than 3600 frames: split it into shorter kit clips (one per shot)');
  return { start, end };
}
/**
 * The target's rendered geometry on every frame of [start, end), resolved exactly like the renderer (parents,
 * motion paths, point-pose morphs). The target is probed visible and on screen for the whole range, so the
 * kit may run a little before / after the target's own clip.
 */
function sampleTarget(target: Layer, start: number, end: number): TargetSample[] {
  if (target.type === 'text') throw new Error('text layers have no fixed outline here: outline the word first (editor.outlineTextLayer) and target the glyph shape, or put a rectangle on agent.measureText glyphInk');
  if (target.type === 'group' || target.type === 'audio' || target.type === 'camera') throw new Error(`a ${target.type} layer draws nothing to select: target one of its shape / image / video layers`);
  const ed = useEditorStore.getState();
  const probe = { ...target, visible: true, inPoint: Math.min(target.inPoint, start), outPoint: Math.max(target.outPoint, end) } as Layer;
  const comp = { ...ed.composition, layers: ed.composition.layers.map((l) => (l.id === target.id ? probe : l)) };
  const out: TargetSample[] = [];
  for (let f = start; f < end; f++) {
    const r = resolveFrame(comp, f, { getComposition: ed.getComposition }).layers.find((l) => l.id === target.id);
    const anchors = target.type === 'shape' && target.shape.type === 'polygon' && target.shape.pathKeyframes && target.shape.pathKeyframes.length > 0
      ? evalPathAnchors(target.shape.pathKeyframes, f) : null;
    const s = r ? sampleFromResolved(r, f, anchors) : null;
    if (!s) throw new Error(`layer "${target.name}" (${target.type}) has no measurable outline at frame ${f} (supported: rectangle, ellipse, star, path / outlined glyph, image, video)`);
    out.push(s);
  }
  return out;
}
function dkReadoutLines(preset: unknown, lines: unknown, pointCount: number): ReadoutLine[] {
  if (lines !== undefined && lines !== null) {
    if (!Array.isArray(lines) || lines.length === 0) throw new Error('"lines" must be a non-empty array of { label, quantity, unit?, point? }');
    return lines.map((raw, i) => {
      if (!raw || typeof raw !== 'object') throw new Error(`lines[${i}] must be an object`);
      const r = raw as Record<string, unknown>;
      if (!(READOUT_QUANTITIES as readonly string[]).includes(r.quantity as string)) throw new Error(`lines[${i}].quantity must be one of ${READOUT_QUANTITIES.join(', ')}`);
      if (r.point !== undefined && (typeof r.point !== 'number' || !Number.isInteger(r.point) || r.point < 0 || r.point >= pointCount)) throw new Error(`lines[${i}].point must be a vertex index 0..${Math.max(0, pointCount - 1)}`);
      return { label: typeof r.label === 'string' ? r.label.slice(0, 40) : '', quantity: r.quantity as ReadoutQuantity, ...(typeof r.unit === 'string' ? { unit: r.unit.slice(0, 12) } : {}), ...(typeof r.point === 'number' ? { point: r.point } : {}) };
    });
  }
  const key = preset === undefined || preset === null ? 'move' : preset;
  if (typeof key !== 'string' || !(key in READOUT_PRESETS)) throw new Error(`"preset" must be one of ${Object.keys(READOUT_PRESETS).join(', ')} (or pass "lines")`);
  return READOUT_PRESETS[key as keyof typeof READOUT_PRESETS].map((l) => ({ ...l }));
}
/** The tooltip's top-left per sampled frame: offset from the target's bottom-right (or the dragged vertex), a layer, or a fixed point. */
function readoutAnchors(follow: unknown, samples: TargetSample[], lines: ReadoutLine[], offset: Vec2): Vec2[] {
  if (Array.isArray(follow)) {
    const p = dkVec2(follow, 'follow');
    if (!p) throw new Error('"follow" must be "target", a layer id or [x, y]');
    return samples.map((): Vec2 => [p[0], p[1]]);
  }
  if (follow === undefined || follow === null || follow === 'target') {
    const pt = lines.find((l) => l.point !== undefined)?.point;
    return samples.map((s): Vec2 => {
      if (pt !== undefined) return [s.points[pt][0] + offset[0], s.points[pt][1] + offset[1]];
      const xs = s.corners.map((c) => c[0]), ys = s.corners.map((c) => c[1]);
      return [Math.max(...xs) + offset[0], Math.max(...ys) + offset[1]];
    });
  }
  if (typeof follow !== 'string') throw new Error('"follow" must be "target", a layer id (e.g. the cursorId) or [x, y]');
  const layer = requireLayer(follow);
  const ed = useEditorStore.getState();
  return samples.map((s): Vec2 => {
    let p: Vec2;
    if (layer.type === 'group') p = evaluateVec2(layer.transform.position, s.frame);
    else {
      const r = resolveFrame(ed.composition, s.frame, { getComposition: ed.getComposition }).layers.find((l) => l.id === layer.id);
      p = r ? [r.transform.positionX, r.transform.positionY] : evaluateVec2(layer.transform.position, s.frame);
    }
    return [p[0] + offset[0], p[1] + offset[1]];
  });
}
/** Widest of some strings in a face, with the renderer's own layout code. */
async function measureWidest(strings: string[], fontFamily: string, fontSize: number): Promise<number> {
  const probe: ResolvedText = {
    content: '', mode: 'point', boxWidth: 300, boxHeight: 200, fontFamily, fontWeight: 400, fontStyle: 'normal', fontSize, lineHeight: 1.2,
    letterSpacing: 0, fillColor: [1, 1, 1, 1], strokeColor: [0, 0, 0, 0], strokeWidth: 0, textAlign: 'left', underline: false, strikethrough: false,
    measuredWidth: 0, measuredHeight: 0,
  };
  await ensureFontFace(fontFamily, 400, 'normal');
  let w = 0;
  for (const s of strings) w = Math.max(w, measureStringWidth({ ...probe, content: s }, s));
  return w;
}
/** A guide-line end per frame of [start, end): [x, y], or { layerId, point? } (a shape's centre / top / vertex; a
 *  group, e.g. a cursor, by its position: the hotspot). */
function guideEndpoint(spec: unknown, label: string, start: number, end: number): Vec2[] {
  const n = end - start;
  if (Array.isArray(spec)) {
    const p = dkVec2(spec, label);
    if (!p) throw new Error(`"${label}" must be [x, y] or { layerId, point? }`);
    return Array.from({ length: n }, (): Vec2 => [p[0], p[1]]);
  }
  if (!spec || typeof spec !== 'object') throw new Error(`"${label}" must be [x, y] or { layerId, point? }`);
  const r = spec as Record<string, unknown>;
  const layer = requireLayer(r.layerId);
  if (layer.type === 'group') return Array.from({ length: n }, (_, i) => evaluateVec2(layer.transform.position, start + i));
  const samples = sampleTarget(layer, start, end);
  const pi = r.point;
  if (pi !== undefined && pi !== null && pi !== 'center' && pi !== 'top' && pi !== 'bottom' && (typeof pi !== 'number' || !Number.isInteger(pi) || pi < 0 || pi >= samples[0].points.length)) {
    throw new Error(`"${label}.point" must be "center", "top", "bottom" or a vertex index 0..${Math.max(0, samples[0].points.length - 1)}`);
  }
  return samples.map((s): Vec2 => {
    if (typeof pi === 'number') return [s.points[pi][0], s.points[pi][1]];
    if (pi === 'top') return [(s.corners[0][0] + s.corners[1][0]) / 2, (s.corners[0][1] + s.corners[1][1]) / 2];
    if (pi === 'bottom') return [(s.corners[2][0] + s.corners[3][0]) / 2, (s.corners[2][1] + s.corners[3][1]) / 2];
    return [s.center[0], s.center[1]];
  });
}

/** Add kit layers as one undo step: under any cursor rig (the pointer stays on top), else above every layer. */
function commitDesignKit(label: string, layers: Layer[]): void {
  const ed = useEditorStore.getState();
  const cursorIds: string[] = [];
  for (const l of ed.composition.layers) {
    if (l.type !== 'group') continue;
    try {
      const rig = findCursorRig(ed.composition.layers, l.id);
      cursorIds.push(rig.group.id, ...Object.values(rig.icons).flatMap((i) => (i ? [i.id] : [])));
    } catch { /* not a cursor rig */ }
  }
  const ids = layers.map((l) => l.id);
  ed.applyLayerEdits(label, { add: layers, stack: cursorIds.length ? { ids, belowLayerIds: cursorIds } : { ids, top: true as const } });
}

// ----- B81 3D card swarm: argument checks + source resolution for agent.addCardSwarm -----
function swRange(v: unknown, label: string, fallback: [number, number]): [number, number] {
  if (v === undefined || v === null) return fallback;
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return [v, v];
  if (!(Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === 'number' && Number.isFinite(n)) && v[0] > 0 && v[1] >= v[0])) throw new Error(`"${label}" must be [min, max] with 0 < min <= max (or one positive number)`);
  return [v[0], v[1]];
}
function swUnitRange(v: unknown, label: string): [number, number] {
  if (!(Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === 'number' && Number.isFinite(n)) && v[0] >= 0 && v[1] <= 1 && v[1] >= v[0])) throw new Error(`"${label}" must be [a, b] with 0 <= a <= b <= 1 (0 = the near face of the volume, 1 = the far face)`);
  return [v[0], v[1]];
}
function swVec3(v: unknown, label: string): SwarmVec3 | undefined {
  if (v === undefined || v === null) return undefined;
  if (!(Array.isArray(v) && (v.length === 3 || v.length === 2) && v.every((n) => typeof n === 'number' && Number.isFinite(n)))) throw new Error(`"${label}" must be [x, y, z] (comp px)`);
  return [v[0], v[1], v.length === 3 ? v[2] : 0];
}
function swKeys(v: unknown, label: string): KeyframeSpec[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length === 0) throw new Error(`"${label}" must be a non-empty array of { frame, value (degrees), ease? }`);
  return v.map((k, i) => {
    if (!k || typeof k !== 'object') throw new Error(`${label}[${i}] must be { frame, value, ease? }`);
    const r = k as Record<string, unknown>;
    if (typeof r.frame !== 'number' || !Number.isFinite(r.frame)) throw new Error(`${label}[${i}].frame must be a number`);
    if (typeof r.value !== 'number' || !Number.isFinite(r.value)) throw new Error(`${label}[${i}].value must be a number (degrees)`);
    return { frame: r.frame, value: r.value, ...(r.ease !== undefined ? { ease: r.ease as KeyframeEaseSpec } : {}) };
  });
}
/** Natural (unscaled) size of a layer used as a card source. */
function swNaturalSize(l: Layer): { w: number; h: number } {
  const ed = useEditorStore.getState();
  if (l.type === 'image') return { w: l.image.sourceWidth, h: l.image.sourceHeight };
  if (l.type === 'video') return { w: l.video.sourceWidth, h: l.video.sourceHeight };
  if (l.type === 'precomp') { const c = ed.getComposition(l.compositionId); return { w: c?.settings.width ?? 1920, h: c?.settings.height ?? 1080 }; }
  if (l.type === 'shape') {
    const g = l.shape;
    if (g.type === 'rectangle') return { w: evaluateNumber(g.width, 0), h: evaluateNumber(g.height, 0) };
    if (g.type === 'star') { const d = evaluateNumber(g.outerRadius, 0) * 2; return { w: d, h: d }; }
    if (g.type === 'circle') { const rx = evaluateNumber(g.radius, 0); return { w: rx * 2, h: (g.radiusY ? evaluateNumber(g.radiusY, 0) : rx) * 2 }; }
    const xs = g.vertices.map((p) => p.position[0]), ys = g.vertices.map((p) => p.position[1]);
    return { w: Math.max(1, Math.max(...xs) - Math.min(...xs)), h: Math.max(1, Math.max(...ys) - Math.min(...ys)) };
  }
  if (l.type === 'text') {
    const r = resolveFrame(ed.composition, l.inPoint, { getComposition: ed.getComposition }).layers.find((x) => x.id === l.id);
    return { w: r?.text?.measuredWidth || 400, h: r?.text?.measuredHeight || 100 };
  }
  return { w: 400, h: 300 };
}
async function swResolveSources(v: unknown): Promise<SwarmSource[]> {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || !v.every((s) => typeof s === 'string' && s)) throw new Error('"sources" must be an array of layer ids or image asset ids');
  const layers = useEditorStore.getState().composition.layers;
  const out: SwarmSource[] = [];
  for (const id of v as string[]) {
    const layer = layers.find((l) => l.id === id);
    if (layer) {
      if (layer.type === 'group' || layer.type === 'camera' || layer.type === 'audio' || layer.type === 'adjustment') throw new Error(`source "${id}" is a ${layer.type} layer: a card must draw (image, shape, text, video or precomp)`);
      const { w, h } = swNaturalSize(layer);
      out.push({ kind: 'layer', layer, naturalWidth: w, naturalHeight: h });
      continue;
    }
    const meta = mediaAssetManager.getImageMetadata(id) ?? (await mediaAssetManager.ensureImageMetadata(id));
    if (!meta) throw new Error(`source "${id}" is neither a layer of this composition nor an imported image asset (agent.importImage returns an assetId)`);
    const name = mediaAssetManager.getAsset(id)?.name?.replace(/\.[^.]+$/, '') || 'Image';
    out.push({ kind: 'image', assetId: id, name, width: meta.width, height: meta.height, format: meta.format, fileSize: meta.fileSize });
  }
  return out;
}
/** Every layer of every cursor rig in the comp (new swarm layers stack UNDER the pointer). */
function cursorRigLayerIds(): string[] {
  const ed = useEditorStore.getState();
  const ids: string[] = [];
  for (const l of ed.composition.layers) {
    if (l.type !== 'group') continue;
    try {
      const rig = findCursorRig(ed.composition.layers, l.id);
      ids.push(rig.group.id, ...Object.values(rig.icons).flatMap((i) => (i ? [i.id] : [])));
    } catch { /* not a cursor rig */ }
  }
  return ids;
}

// ----- B82 typing prompt box: argument readers -----
/** RGBA 0..1 or a hex string (#rgb, #rrggbb, #rrggbbaa). */
function pbColor(v: unknown, label: string): Vec4 | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v === 'string') {
    const m = /^#?([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(v.trim());
    if (!m) throw new Error(`"${label}" must be a hex colour ("#e780f6") or [r, g, b, a] (0..1)`);
    const h = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
    const c = (i: number): number => parseInt(h.slice(i, i + 2), 16) / 255;
    return [c(0), c(2), c(4), h.length === 8 ? c(6) : 1];
  }
  return dkColor(v, label);
}
function pbEase(v: unknown, label: string): TypingEase | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v === 'string') {
    if (!(v in EASINGS)) throw new Error(`"${label}": unknown easing "${v}" (one of ${Object.keys(EASINGS).join(', ')}, or a cubic-bezier [x1, y1, x2, y2])`);
    return v;
  }
  if (Array.isArray(v) && v.length === 4 && v.every((n) => typeof n === 'number' && Number.isFinite(n))) return [v[0], v[1], v[2], v[3]];
  throw new Error(`"${label}" must be an easing name or a cubic-bezier [x1, y1, x2, y2]`);
}
function pbFrames(v: unknown, label: string): number[] | undefined {
  if (v === undefined || v === null) return undefined;
  if (!Array.isArray(v) || v.length === 0 || !v.every((n) => typeof n === 'number' && Number.isFinite(n))) throw new Error(`"${label}" must be a non-empty array of frame numbers (one per character)`);
  return v as number[];
}
/** The typing timing object shared by agent.addPromptBox and agent.setTextTyping. */
function pbTyping(v: unknown, extra: readonly string[] = []): { startFrame?: number; cps?: number; durationFrames?: number; frames?: number[]; ease?: TypingEase } {
  if (v === undefined || v === null) return {};
  const o = pbObject(v, 'typing');
  const known = new Set(['startFrame', 'cps', 'durationFrames', 'frames', 'ease', ...extra]);
  const unknown = Object.keys(o).filter((k) => !known.has(k));
  if (unknown.length) throw new Error(`unknown typing field(s): ${unknown.join(', ')} (accepted: ${[...known].join(', ')})`);
  const cps = pbOptNum(o.cps, 'typing.cps');
  if (cps !== undefined && !(cps > 0)) throw new Error('"typing.cps" must be positive');
  const dur = pbOptNum(o.durationFrames, 'typing.durationFrames');
  if (dur !== undefined && !(dur >= 1)) throw new Error('"typing.durationFrames" must be at least 1');
  return { startFrame: pbOptNum(o.startFrame, 'typing.startFrame'), cps, durationFrames: dur, frames: pbFrames(o.frames, 'typing.frames'), ease: pbEase(o.ease, 'typing.ease') };
}

const HELPERS: Record<AgentHelperMethod, (...args: unknown[]) => unknown> = {
  setTextContent: (layerId, text) => {
    const layer = requireTextLayer(layerId);
    if (typeof text !== 'string') throw new Error('"text" must be a string');
    const first = layer.content.spans[0];
    if (!first) throw new Error('text layer has no span to take the style from');
    useEditorStore.getState().updateLayerProperty(layer.id, 'content.spans', [{ ...first, text }]);
    return layer.id;
  },

  applyTextAnimatorPreset: (layerId, presetId, startFrame, durationFrames, replace) => {
    const layer = requireTextLayer(layerId);
    const preset = TEXT_ANIMATOR_PRESETS.find((p) => p.id === presetId);
    if (!preset) throw new Error(`unknown text animator preset "${String(presetId)}"; try ${TEXT_ANIMATOR_PRESETS.map((p) => p.id).join(', ')}`);
    const start = typeof startFrame === 'number' ? startFrame : 0;
    const dur = typeof durationFrames === 'number' ? durationFrames : 30;
    const existing = replace === true ? [] : (layer.animators ?? []);
    const added = buildTextAnimatorPreset(preset.build, start, dur);
    const next = [...existing, ...added];
    useEditorStore.getState().updateLayerProperty(layer.id, 'animators', next);
    return { animatorIndex: next.length - 1, added: added.length };
  },

  applyTextDecode: (layerId, startFrame, durationFrames) => {
    const layer = requireTextLayer(layerId);
    const start = typeof startFrame === 'number' ? startFrame : 0;
    const dur = typeof durationFrames === 'number' ? durationFrames : 30;
    useEditorStore.getState().updateLayerProperty(layer.id, 'decode', createTextDecode(start, dur));
    return layer.id;
  },

  setExpression: async (layerId, propertyName, code) => {
    const layer = requireLayer(layerId);
    if (typeof propertyName !== 'string' || !propertyName) throw new Error('"propertyName" must be a non-empty string');
    if (typeof code !== 'string' || !code.trim()) throw new Error('"code" must be a non-empty string');
    const trimmed = code.trim();
    const exprStore = useExpressionStore.getState();
    const prev = exprStore.getExpression(layer.id, propertyName);
    useHistoryStore.getState().execute({
      label: `Set expression on ${propertyName}`,
      execute: () => {
        useExpressionStore.getState().setExpression(layer.id, propertyName, trimmed);
        expressionManager.clearCache(layer.id);
      },
      undo: () => {
        const s = useExpressionStore.getState();
        if (prev) {
          s.setExpression(layer.id, propertyName, prev.code);
          s.setEnabled(layer.id, propertyName, prev.enabled);
        } else {
          s.removeExpression(layer.id, propertyName);
        }
        expressionManager.clearCache(layer.id);
      },
    });
    const validationError = await expressionManager.validate(trimmed);
    return { validationError };
  },

  seek: async (frame) => {
    if (typeof frame !== 'number' || !Number.isFinite(frame)) throw new Error('"frame" must be a number');
    if (!playbackController.getRenderer() && !(await waitForRenderer())) throw new Error('the preview renderer is not ready (WebGPU did not initialize)');
    const seekEd = useEditorStore.getState();
    await ensureCompositionFonts(seekEd.composition, seekEd.getComposition); // B52: no fallback-face screenshots
    useTimelineStore.getState().seekTo(Math.round(frame)); // clamps + renders, like dragging the playhead
    await nextFrame();
    return useTimelineStore.getState().currentFrame;
  },

  play: () => {
    useTimelineStore.getState().play();
    return useTimelineStore.getState().isPlaying;
  },

  pause: () => {
    useTimelineStore.getState().pause();
    return useTimelineStore.getState().currentFrame;
  },

  createProject: async (name, format, frameRate, durationFrames, uiMode, clipLength) => {
    const fmt = format === undefined ? 'long' : format;
    if (fmt !== 'long' && fmt !== 'short') throw new Error('"format" must be long or short');
    // B45: new layers span the whole comp ('comp') or are the UI's 4 s clips ('default'); session-wide.
    if (clipLength !== undefined && clipLength !== 'comp' && clipLength !== 'default') throw new Error('"clipLength" must be comp or default');
    const size = PROJECT_FORMATS[fmt];
    const fps = typeof frameRate === 'number' && frameRate > 0 ? frameRate : 30;
    const frames = typeof durationFrames === 'number' && durationFrames > 0 ? Math.round(durationFrames) : 150;
    const projectName = typeof name === 'string' && name.trim() ? name.trim() : 'Agent project';
    // A first-run onboarding wizard replaces the whole app; an agent creating a project skips it.
    if (useOnboardingStore.getState().active) useOnboardingStore.getState().complete();
    const projects = useProjectStore.getState();
    if (projects.view === 'editor') await projects.closeProject(); // saves the open project first
    await useProjectStore.getState().createAndOpenProject({
      name: projectName, width: size.width, height: size.height, frameRate: fps, durationFrames: frames, videoFormat: fmt,
    });
    const projectId = useProjectStore.getState().activeProjectId;
    if (!projectId || useProjectStore.getState().view !== 'editor') throw new Error('the project was created but could not be opened');
    if (uiMode === 'starter' || uiMode === 'pro') usePanelStore.getState().setUiMode(uiMode as UiMode);
    if (clipLength === 'comp' || clipLength === 'default') useEditorStore.getState().setDefaultClipLength(clipLength);
    // ProjectApp installs the saved document asynchronously: wait until the editor holds it.
    await waitForOpenedProject(projectId);
    const comp = useEditorStore.getState().composition;
    return { projectId, compositionId: comp.id, width: comp.settings.width, height: comp.settings.height, fps: comp.settings.frameRate, durationFrames: comp.settings.durationFrames };
  },

  listProjects: async (limit) => {
    const store = useProjectStore.getState();
    await store.loadProjects();
    const max = typeof limit === 'number' && limit > 0 ? Math.min(200, Math.floor(limit)) : 20;
    const cards = useProjectStore.getState().projects
      .filter((c) => !c.metadata.trashedAt)
      .sort((a, b) => b.metadata.modifiedAt - a.metadata.modifiedAt)
      .slice(0, max);
    return {
      activeProjectId: useProjectStore.getState().view === 'editor' ? useProjectStore.getState().activeProjectId : null,
      projects: cards.map(({ metadata: m }) => ({
        id: m.id, name: m.name, width: m.width, height: m.height, fps: m.frameRate, durationFrames: m.durationFrames,
        modifiedAt: new Date(m.modifiedAt).toISOString(), starred: !!m.starred,
      })),
    };
  },

  openProject: async (projectId) => {
    if (typeof projectId !== 'string' || !projectId) throw new Error('"projectId" is required (see agent.listProjects)');
    if (useOnboardingStore.getState().active) useOnboardingStore.getState().complete();
    const metadata = await getProjectMetadata(projectId);
    if (!metadata || metadata.trashedAt) throw new Error(`no local project "${projectId}" (see agent.listProjects)`);
    const projects = useProjectStore.getState();
    if (projects.view === 'editor' && projects.activeProjectId === projectId) {
      const comp = useEditorStore.getState().composition;
      return { projectId, name: metadata.name, compositionId: comp.id, width: comp.settings.width, height: comp.settings.height, fps: comp.settings.frameRate, durationFrames: comp.settings.durationFrames };
    }
    if (projects.view === 'editor') await projects.closeProject(); // saves the open project first
    await useProjectStore.getState().openProject(projectId);
    if (useProjectStore.getState().activeProjectId !== projectId || useProjectStore.getState().view !== 'editor') throw new Error('the project could not be opened');
    await waitForOpenedProject(projectId);
    const comp = useEditorStore.getState().composition;
    return { projectId, name: metadata.name, compositionId: comp.id, width: comp.settings.width, height: comp.settings.height, fps: comp.settings.frameRate, durationFrames: comp.settings.durationFrames };
  },

  exportMp4: async (width, height, frameRate, bitrate, includeAudio) => {
    const ed = useEditorStore.getState();
    const settings: Partial<ExportSettings> = {};
    if (typeof width === 'number' || typeof height === 'number') {
      // One side only: the other follows the comp aspect (no distorted 540x1920 from { width: 540 }).
      const size = resolveRequestedExportSize(ed.composition.settings.width, ed.composition.settings.height,
        typeof width === 'number' ? width : undefined, typeof height === 'number' ? height : undefined);
      settings.width = size.width;
      settings.height = size.height;
    }
    if (typeof frameRate === 'number') settings.frameRate = frameRate;
    if (typeof bitrate === 'number') settings.bitrate = bitrate;
    settings.includeAudio = includeAudio !== false;
    // The same exporter + registry lookup the Export modal uses (precomps resolve, audio is mixed).
    const { blob, audioDropped } = await exportToMp4(ed.composition, settings, undefined, undefined, ed.getComposition);
    const exportId = `export-${++exportSeq}`;
    finishedExports.set(exportId, blob);
    return { exportId, bytes: blob.size, mimeType: blob.type || 'video/mp4', audioDropped };
  },

  configureParticles: (layerId, presetId, overrides, seed) => {
    const layer = requireLayer(layerId);
    if (layer.type !== 'particle') throw new Error(`layer "${String(layerId)}" is a ${layer.type}, not a particle layer`);
    const particle = (layer as ParticleLayer).particle;
    let base: Record<string, unknown>;
    let preset = particle.preset;
    if (presetId !== undefined && presetId !== null) {
      const make = typeof presetId === 'string' ? PARTICLE_PRESETS[presetId] : undefined;
      if (!make) throw new Error(`unknown particle preset "${String(presetId)}"; try ${Object.keys(PARTICLE_PRESETS).join(', ')}`);
      base = make() as unknown as Record<string, unknown>;
      preset = presetId as string;
    } else {
      try { base = JSON.parse(particle.emitterConfig) as Record<string, unknown>; } catch { base = {}; }
    }
    if (overrides !== undefined && (typeof overrides !== 'object' || overrides === null || Array.isArray(overrides))) {
      throw new Error('"overrides" must be an object of EmitterConfig fields (src/particles/types.ts)');
    }
    const next = { ...base, ...(overrides as Record<string, unknown> | undefined) };
    const nextSeed = typeof seed === 'number' && Number.isFinite(seed) ? Math.round(seed) : particle.seed;
    // One field write = one undo step (preset name, seed and the emitter JSON change together).
    useEditorStore.getState().updateLayerProperty(layer.id, 'particle', { preset, seed: nextSeed, emitterConfig: JSON.stringify(next) });
    return { preset, seed: nextSeed, config: next };
  },

  measureText: async (layerId, frame) => {
    const layer = requireTextLayer(layerId);
    await ensureCompositionFonts(layer); // B52: measure in the real (lazy-loaded) face, not the fallback
    const ed = useEditorStore.getState();
    const f = typeof frame === 'number' && Number.isFinite(frame) ? Math.round(frame) : useTimelineStore.getState().currentFrame;
    // Resolve exactly like the renderer, with animators / decode stripped and the spans collapsed to the
    // base style so the layer resolves to ONE text quad (animated or mixed-style text otherwise expands
    // into per-glyph stamps). An accent word in another face can shift the real width slightly.
    const fullText = layer.content.spans.map((sp) => sp.text).join('');
    const first = layer.content.spans[0];
    const content = first ? { ...layer.content, spans: [{ ...first, text: fullText }] } : layer.content;
    const probe = { ...layer, content, animators: [], decode: undefined, typing: undefined, masks: [], textPath: undefined, inPoint: Math.min(layer.inPoint, f), outPoint: Math.max(layer.outPoint, f + 1) };
    const comp = { ...ed.composition, layers: ed.composition.layers.map((l) => (l.id === layer.id ? probe : l)) };
    const resolved = resolveFrame(comp, f, { getComposition: ed.getComposition }).layers.find((l) => l.id === layer.id);
    if (!resolved?.text) throw new Error('the text did not resolve at this frame');
    const layout = getTextLayout(resolved.text);
    const lineWidths = layout.lines.map((line) => measureStringWidth(resolved.text!, line));
    const t = resolved.transform;
    const inkWidth = Math.max(0, ...lineWidths);
    const inkHeight = layout.lines.length * layout.lineHeightPx;
    // The renderer centres the text quad on the layer position (scale 1, no rotation assumed here).
    const cx = t.positionX;
    const cy = t.positionY;
    // B72: the TIGHT box of the drawn glyphs (canvas ink metrics, same layout as the rasterizer). `ink` above is
    // the line box (advance widths x line height), kept for old builds: for a pixel face like VT323 or caps it
    // is much taller than the visible letters.
    const g = getTextInkMetrics(resolved.text);
    const sx = t.scaleX;
    const sy = t.scaleY;
    const glyphInk = {
      left: cx + g.inkLeft * sx, right: cx + g.inkRight * sx, top: cy + g.inkTop * sy, bottom: cy + g.inkBottom * sy,
      width: (g.inkRight - g.inkLeft) * Math.abs(sx), height: (g.inkBottom - g.inkTop) * Math.abs(sy),
      centerX: cx + ((g.inkLeft + g.inkRight) / 2) * sx, centerY: cy + g.inkCenterY * sy,
    };
    return {
      frame: f,
      center: [cx, cy],
      box: { width: layout.canvasWidth, height: layout.canvasHeight, left: cx - layout.canvasWidth / 2, top: cy - layout.canvasHeight / 2 },
      ink: { width: inkWidth, height: inkHeight, left: cx - inkWidth / 2, right: cx + inkWidth / 2, top: cy - inkHeight / 2, bottom: cy + inkHeight / 2 },
      glyphInk,
      baselines: g.baselines.map((b) => cy + b * sy),
      lines: layout.lines,
      lineWidths,
      lineHeightPx: layout.lineHeightPx,
      fontSize: resolved.text.fontSize,
      scale: [t.scaleX, t.scaleY],
      rotation: t.rotation,
    };
  },

  measureString: async (text, fontFamily, fontSize, fontWeight, fontStyle, letterSpacing, lineHeight) => {
    // Measure without a layer: a throwaway ResolvedText laid out by the SAME code the renderer uses.
    if (typeof text !== 'string') throw new Error('"text" must be a string');
    const size = typeof fontSize === 'number' && fontSize > 0 ? fontSize : 48;
    const probe: ResolvedText = {
      content: text,
      mode: 'point',
      boxWidth: 300,
      boxHeight: 200,
      fontFamily: typeof fontFamily === 'string' && fontFamily ? fontFamily : 'Inter',
      fontWeight: typeof fontWeight === 'number' ? fontWeight : 400,
      fontStyle: fontStyle === 'italic' ? 'italic' : 'normal',
      fontSize: size,
      lineHeight: typeof lineHeight === 'number' && lineHeight > 0 ? lineHeight : 1.2,
      letterSpacing: typeof letterSpacing === 'number' ? letterSpacing : 0,
      fillColor: [1, 1, 1, 1],
      strokeColor: [0, 0, 0, 0],
      strokeWidth: 0,
      textAlign: 'center',
      underline: false,
      strikethrough: false,
      measuredWidth: 0,
      measuredHeight: 0,
    };
    await ensureFontFace(probe.fontFamily, probe.fontWeight, probe.fontStyle); // B52: lazy faces load first
    const layout = getTextLayout(probe);
    const lineWidths = layout.lines.map((line) => measureStringWidth(probe, line));
    return {
      width: Math.max(0, ...lineWidths),
      height: layout.lines.length * layout.lineHeightPx,
      lines: layout.lines,
      lineWidths,
      lineHeightPx: layout.lineHeightPx,
      box: { width: layout.canvasWidth, height: layout.canvasHeight },
      fontFamily: probe.fontFamily,
      fontSize: size,
    };
  },

  renderFrame: async (frame, width, height) => {
    const f = typeof frame === 'number' && Number.isFinite(frame) ? frame : useTimelineStore.getState().currentFrame;
    const { w, h } = renderSize(width, height);
    const canvas = await renderCompFrame(f, w, h);
    const kept = await keepPng(canvas);
    return { ...kept, frame: Math.round(f), width: w, height: h, mimeType: 'image/png' };
  },

  renderStrip: async (frames, columns, tileWidth, labels) => {
    if (!Array.isArray(frames) || frames.length === 0 || !frames.every((x) => typeof x === 'number' && Number.isFinite(x))) throw new Error('"frames" must be a non-empty array of frame numbers');
    if (frames.length > 64) throw new Error('at most 64 frames per strip');
    const comp = useEditorStore.getState().composition;
    const tw = typeof tileWidth === 'number' && tileWidth > 0 ? Math.round(tileWidth) : Math.min(480, comp.settings.width);
    const { w, h } = renderSize(tw, undefined);
    const cols = typeof columns === 'number' && columns > 0 ? Math.min(Math.round(columns), frames.length) : Math.min(frames.length, 4);
    const rows = Math.ceil(frames.length / cols);
    const gap = 4;
    const sheet = new OffscreenCanvas(cols * w + (cols + 1) * gap, rows * h + (rows + 1) * gap);
    const g = sheet.getContext('2d');
    if (!g) throw new Error('no 2D canvas for the strip');
    g.fillStyle = '#202020';
    g.fillRect(0, 0, sheet.width, sheet.height);
    for (let i = 0; i < frames.length; i++) {
      const tile = await renderCompFrame(frames[i] as number, w, h);
      const x = gap + (i % cols) * (w + gap), y = gap + Math.floor(i / cols) * (h + gap);
      g.drawImage(tile, x, y);
      if (labels !== false) {
        const label = `f${Math.round(frames[i] as number)}`;
        g.font = `${Math.max(11, Math.round(h / 14))}px monospace`;
        const m = g.measureText(label);
        g.fillStyle = 'rgba(0,0,0,0.65)';
        g.fillRect(x, y, m.width + 10, Math.max(11, Math.round(h / 14)) + 8);
        g.fillStyle = '#ffffff';
        g.fillText(label, x + 5, y + Math.max(11, Math.round(h / 14)) + 2);
      }
    }
    const kept = await keepPng(sheet);
    return { ...kept, frames: frames.map((x) => Math.round(x as number)), columns: cols, tileWidth: w, tileHeight: h, width: sheet.width, height: sheet.height, mimeType: 'image/png' };
  },

  getLayer: (layerId) => {
    // Read-only: the full layer JSON (every property path an agent can set or keyframe), deep-copied
    // so the caller can never mutate store state through it.
    return structuredClone(requireLayer(layerId));
  },

  saveProject: async () => {
    const projectId = requireActiveProjectId();
    await useProjectStore.getState().saveCurrentProject();
    return { projectId, compositions: Object.keys(useEditorStore.getState().getDocument().compositions).length };
  },

  exportProject: async () => {
    const projectId = requireActiveProjectId();
    // Persist first (so IndexedDB matches), then bundle the LIVE document: every composition, the
    // project's media binaries and the preview, exactly what File > Download Project (.ffx) writes.
    await useProjectStore.getState().saveCurrentProject();
    const { blob, fileName } = await buildProjectBundle(projectId, useEditorStore.getState().getDocument());
    const exportId = `export-${++exportSeq}`;
    finishedExports.set(exportId, blob);
    return { exportId, bytes: blob.size, fileName, projectId, mimeType: 'application/json' };
  },

  importProject: async (data, fileName) => {
    const name = typeof fileName === 'string' && fileName.trim() ? fileName.trim() : 'project.ffx';
    const file = new File([base64ToBytes(data)], name, { type: 'application/json' });
    if (useOnboardingStore.getState().active) useOnboardingStore.getState().complete();
    const projects = useProjectStore.getState();
    if (projects.view === 'editor') await projects.closeProject(); // saves the open project first
    const metadata = await useProjectStore.getState().importProject(file);
    await useProjectStore.getState().openProject(metadata.id);
    if (useProjectStore.getState().activeProjectId !== metadata.id) throw new Error('the project was imported but could not be opened');
    await waitForOpenedProject(metadata.id);
    const comp = useEditorStore.getState().composition;
    return { projectId: metadata.id, name: metadata.name, compositionId: comp.id, layers: comp.layers.length, width: comp.settings.width, height: comp.settings.height };
  },

  importImage: async (data, fileName, mimeType, rasterSize) => {
    const projectId = requireActiveProjectId();
    const name = typeof fileName === 'string' && fileName.trim() ? fileName.trim() : 'image.png';
    const ext = name.split('.').pop()?.toLowerCase() ?? '';
    const type = typeof mimeType === 'string' && mimeType ? mimeType : IMAGE_MIME_BY_EXT[ext];
    if (!type || !type.startsWith('image/')) throw new Error(`cannot tell the image type of "${name}"; pass mimeType (png, jpeg, webp, gif, svg)`);
    return importImageBlob(projectId, new Blob([base64ToBytes(data)], { type }), name, type, rasterSize);
  },

  importMedia: async (data, fileName, mimeType, uploadId, rasterSize) => {
    const projectId = requireActiveProjectId();
    if (typeof fileName !== 'string' || !fileName.trim()) throw new Error('"fileName" is required (its extension tells the media type)');
    const name = fileName.trim();
    if ((typeof uploadId !== 'string' || !uploadId) && (typeof data !== 'string' || !data)) throw new Error('pass either "data" (base64) or "uploadId" (staged with __ffxAgent.writeUpload)');
    const { kind, type } = mediaKindOf(name, mimeType);
    const blob = new Blob(takeMediaBytes(data, uploadId), { type });
    if (blob.size === 0) throw new Error('the media file is empty');
    const fps = useEditorStore.getState().composition.settings.frameRate;
    if (kind === 'image') return { kind, ...(await importImageBlob(projectId, blob, name, type, rasterSize)) };
    const file = new File([blob], name, { type });
    if (kind === 'video') {
      const { assetId, metadata } = await mediaAssetManager.importVideo(file, projectId);
      return {
        kind, assetId, name, width: metadata.width, height: metadata.height, duration: metadata.duration,
        frameRate: metadata.frameRate, hasAudio: metadata.hasAudio, codec: metadata.codec, bytes: metadata.fileSize,
        compFrames: Math.ceil(metadata.duration * fps),
      };
    }
    const { assetId, metadata } = await mediaAssetManager.importAudio(file, projectId);
    return {
      kind, assetId, name, duration: metadata.duration, sampleRate: metadata.sampleRate, channels: metadata.channels,
      bytes: metadata.fileSize, compFrames: Math.ceil(metadata.duration * fps),
    };
  },

  // ----- B93 audio toolkit (core/audio/*, engine/audio/audioAssets.ts) -----
  generateSound: async (options) => {
    const projectId = requireActiveProjectId();
    if (!options || typeof options !== 'object' || Array.isArray(options)) throw new Error('"options" must be an object with at least { kind }');
    const o = options as Record<string, unknown>;
    if (!isSfxKind(o.kind)) throw new Error(`"kind" must be one of ${SFX_KINDS.join(', ')}`);
    const ed = useEditorStore.getState();
    const fps = ed.composition.settings.frameRate;
    const num = (v: unknown, label: string): number | undefined => {
      if (v === undefined || v === null) return undefined;
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`"${label}" must be a number`);
      return v;
    };
    const req: GenerateSfxRequest = { ...(o as unknown as GenerateSfxRequest) };
    delete (req as unknown as Record<string, unknown>).hitFrame;
    delete (req as unknown as Record<string, unknown>).volume;
    delete (req as unknown as Record<string, unknown>).sourceLayerId;
    delete (req as unknown as Record<string, unknown>).sourceFrame;
    // A reverse tail from a clip on the timeline: the source time that clip plays at sourceFrame.
    if (o.sourceLayerId !== undefined && o.sourceLayerId !== null) {
      const src = requireLayer(o.sourceLayerId);
      const at = num(o.sourceFrame, 'sourceFrame') ?? src.inPoint;
      if (src.type === 'video') {
        const remap = src.video.timeRemap;
        const plan = videoAudioPlan(videoLayerAudioTiming(src, fps, remap ? (f) => evaluateNumber(remap, f) : undefined));
        const t = planSourceSecondsAt(plan, at / fps);
        if (t === null || plan.mode === 'silent') throw new Error(`"${src.name}" plays no sound at frame ${at} (outside the clip or frozen)`);
        req.sourceAssetId = src.video.assetId;
        req.sourceStartSec = Math.max(0, t);
      } else if (src.type === 'audio') {
        req.sourceAssetId = src.audio.assetId;
        req.sourceStartSec = Math.max(0, (src.audio.startOffset + (at - src.inPoint)) / fps);
      } else {
        throw new Error(`"sourceLayerId" must be a video or audio layer (got a ${src.type} layer)`);
      }
    }
    const made = await generateSfxAsset(req, fps, projectId);
    const hitFrame = num(o.hitFrame, 'hitFrame');
    if (hitFrame === undefined) return made;
    const place = placementForHit(hitFrame, made.hitFrames);
    const layerId = useEditorStore.getState().placeAudioClip(made.assetId, {
      inPoint: place.inPoint, startOffset: place.startOffset, name: made.name.replace(/\.wav$/, ''), volume: num(o.volume, 'volume'),
    });
    if (!layerId) throw new Error('the generated sound could not be placed (no audio metadata)');
    return { ...made, layerId, inPoint: place.inPoint, startOffset: place.startOffset, hitFrame: Math.round(hitFrame) };
  },

  extractAudio: async (target, options) => {
    const projectId = requireActiveProjectId();
    if (typeof target !== 'string' || !target) throw new Error('"target" must be a video layer id or a video / audio asset id');
    if (options !== undefined && options !== null && (typeof options !== 'object' || Array.isArray(options))) throw new Error('"options" must be an object');
    const o = (options ?? {}) as Record<string, unknown>;
    for (const k of ['startSec', 'endSec', 'frame']) if (o[k] !== undefined && o[k] !== null && (typeof o[k] !== 'number' || !Number.isFinite(o[k] as number))) throw new Error(`"${k}" must be a number`);
    if (o.muteVideo !== undefined && typeof o.muteVideo !== 'boolean') throw new Error('"muteVideo" must be a boolean');
    const ed = useEditorStore.getState();
    const layer = ed.composition.layers.find((l) => l.id === target);
    if (layer) {
      if (layer.type !== 'video') throw new Error(`"${layer.name}" is a ${layer.type} layer: extract audio from a video layer, or pass a video / audio asset id`);
      const made = await renderClipAudioAsset(layer, ed.composition.settings.frameRate, projectId);
      if (o.muteVideo === false) return made;
      const layerId = useEditorStore.getState().placeAudioClip(made.assetId, {
        inPoint: layer.inPoint, durationFrames: layer.outPoint - layer.inPoint, name: `${layer.name} audio`, fromVideoLayerId: layer.id,
      });
      return { ...made, layerId, mutedVideo: true };
    }
    if (!mediaAssetManager.getAsset(target)) throw new Error(`no layer or asset "${target}" (agent.getState lists layers; import_media returns asset ids)`);
    const made = await extractAudioSegmentAsset(target, projectId, o.startSec as number | undefined, o.endSec as number | undefined);
    if (typeof o.frame !== 'number') return made;
    const layerId = useEditorStore.getState().placeAudioClip(made.assetId, { inPoint: Math.round(o.frame) });
    return { ...made, layerId };
  },

  createSilhouetteMatte: async (layerId, options) => {
    // B97: the same job as Inspector > Video > Create silhouette matte (engine/matte/silhouetteMatteJob.ts).
    const projectId = requireActiveProjectId();
    if (typeof layerId !== 'string' || !layerId) throw new Error('"layerId" must be a video layer id');
    if (options !== undefined && options !== null && (typeof options !== 'object' || Array.isArray(options))) throw new Error('"options" must be an object');
    const o = (options ?? {}) as Record<string, unknown>;
    const known = ['model', 'startFrame', 'endFrame', 'apply', 'invert', 'smoothing', 'motionGuard', 'edgeRefine', 'choke', 'feather', 'black', 'white', 'maxSize', 'name'];
    for (const k of Object.keys(o)) if (!known.includes(k)) throw new Error(`unknown option "${k}" (options: ${known.join(', ')})`);
    for (const k of ['startFrame', 'endFrame', 'smoothing', 'motionGuard', 'edgeRefine', 'choke', 'feather', 'black', 'white', 'maxSize']) {
      if (o[k] !== undefined && o[k] !== null && (typeof o[k] !== 'number' || !Number.isFinite(o[k] as number))) throw new Error(`"${k}" must be a number`);
    }
    if (o.model !== undefined && o.model !== null && !isMatteModelId(o.model)) throw new Error(`"model" must be one of ${MATTE_MODEL_IDS.join(', ')}`);
    if (o.apply !== undefined && o.apply !== null && !isMatteApplyMode(o.apply)) throw new Error('"apply" must be trackMatte, layer or none');
    if (o.invert !== undefined && typeof o.invert !== 'boolean') throw new Error('"invert" must be a boolean');
    if (o.name !== undefined && o.name !== null && typeof o.name !== 'string') throw new Error('"name" must be a string');
    const layer = useEditorStore.getState().composition.layers.find((l) => l.id === layerId);
    if (!layer) throw new Error(`no layer "${layerId}" (agent.getState lists layers)`);
    if (layer.type !== 'video') throw new Error(`"${layer.name}" is a ${layer.type} layer: a silhouette matte needs a video layer`);
    const num = (k: string): number | undefined => (typeof o[k] === 'number' ? (o[k] as number) : undefined);
    return runSilhouetteMatte({
      layerId, projectId,
      model: (o.model as MatteModelId | undefined) ?? DEFAULT_MATTE_MODEL,
      refine: { smoothing: num('smoothing'), motionGuard: num('motionGuard'), edgeRefine: num('edgeRefine'), choke: num('choke'), feather: num('feather'), black: num('black'), white: num('white') },
      compStart: num('startFrame'), compEnd: num('endFrame'),
      apply: (o.apply as MatteApplyMode | undefined) ?? 'trackMatte',
      invert: o.invert === true,
      maxSize: num('maxSize'),
      name: typeof o.name === 'string' ? o.name : undefined,
    });
  },

  setTimeRemap: (layerId, keys) => {
    // B98: the whole Time Remap curve in one undo step (editor.setTimeRemapKeys), keys in comp frames with the
    // source time as seconds or a source frame index.
    if (typeof layerId !== 'string' || !layerId) throw new Error('"layerId" must be a video layer id');
    const layer = useEditorStore.getState().composition.layers.find((l) => l.id === layerId);
    if (!layer) throw new Error(`no layer "${layerId}" (agent.getState lists layers)`);
    if (layer.type !== 'video') throw new Error(`"${layer.name}" is a ${layer.type} layer: Time Remap needs a video layer`);
    const fps = layer.video.sourceFrameRate || 30;
    if (keys === null) {
      useEditorStore.getState().setTimeRemapKeys(layerId, null);
      return { layerId, keys: 0, sourceFrames: null, fps };
    }
    if (!Array.isArray(keys) || keys.length === 0) throw new Error('"keys" must be a non-empty array of { frame, seconds | sourceFrame, ease? } (or null to remove the remap)');
    const specs: KeyframeSpec[] = keys.map((raw, i) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`keys[${i}] must be an object { frame, seconds | sourceFrame, ease? }`);
      const k = raw as Record<string, unknown>;
      for (const name of Object.keys(k)) if (!['frame', 'seconds', 'sourceFrame', 'ease'].includes(name)) throw new Error(`keys[${i}]: unknown field "${name}" (fields: frame, seconds, sourceFrame, ease)`);
      if (typeof k.frame !== 'number' || !Number.isFinite(k.frame)) throw new Error(`keys[${i}].frame must be a comp frame number`);
      const hasS = k.seconds !== undefined && k.seconds !== null;
      const hasF = k.sourceFrame !== undefined && k.sourceFrame !== null;
      if (hasS === hasF) throw new Error(`keys[${i}] needs exactly one of seconds / sourceFrame`);
      const v = hasS ? k.seconds : k.sourceFrame;
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) throw new Error(`keys[${i}].${hasS ? 'seconds' : 'sourceFrame'} must be a number >= 0`);
      return { frame: k.frame, value: hasS ? v : v / fps, ...(k.ease !== undefined ? { ease: k.ease as KeyframeSpec['ease'] } : {}) };
    });
    useEditorStore.getState().setTimeRemapKeys(layerId, specs);
    const secs = specs.map((s) => s.value as number);
    return { layerId, keys: specs.length, sourceFrames: [Math.floor(Math.min(...secs) * fps + 1e-6), Math.floor(Math.max(...secs) * fps + 1e-6)], fps };
  },

  bakeFlowFrames: async (layerId, options) => {
    // B98: the same job as Inspector > Video > Bake flow frames (engine/flow/flowBakeJob.ts).
    const projectId = requireActiveProjectId();
    if (typeof layerId !== 'string' || !layerId) throw new Error('"layerId" must be a video layer id');
    if (options !== undefined && options !== null && (typeof options !== 'object' || Array.isArray(options))) throw new Error('"options" must be an object');
    const o = (options ?? {}) as Record<string, unknown>;
    const known = ['startFrame', 'endFrame', 'sourceStart', 'sourceEnd', 'factor', 'quality', 'name', 'apply'];
    for (const k of Object.keys(o)) if (!known.includes(k)) throw new Error(`unknown option "${k}" (options: ${known.join(', ')})`);
    for (const k of ['startFrame', 'endFrame', 'sourceStart', 'sourceEnd']) {
      if (o[k] !== undefined && o[k] !== null && (typeof o[k] !== 'number' || !Number.isFinite(o[k] as number))) throw new Error(`"${k}" must be a number`);
    }
    if (o.factor !== undefined && o.factor !== null && o.factor !== 'auto' && (typeof o.factor !== 'number' || !Number.isInteger(o.factor) || o.factor < 2 || o.factor > 16)) throw new Error('"factor" must be an integer from 2 to 16, or "auto"');
    if (o.quality !== undefined && o.quality !== null && !isFlowQuality(o.quality)) throw new Error(`"quality" must be one of ${FLOW_QUALITIES.join(', ')}`);
    if (o.name !== undefined && o.name !== null && typeof o.name !== 'string') throw new Error('"name" must be a string');
    if (o.apply !== undefined && typeof o.apply !== 'boolean') throw new Error('"apply" must be a boolean');
    const layer = useEditorStore.getState().composition.layers.find((l) => l.id === layerId);
    if (!layer) throw new Error(`no layer "${layerId}" (agent.getState lists layers)`);
    if (layer.type !== 'video') throw new Error(`"${layer.name}" is a ${layer.type} layer: flow frames need a video layer`);
    const num = (k: string): number | undefined => (typeof o[k] === 'number' ? (o[k] as number) : undefined);
    const result = await runFlowBake({
      layerId, projectId,
      compStart: num('startFrame'), compEnd: num('endFrame'),
      sourceStart: num('sourceStart'), sourceEnd: num('sourceEnd'),
      factor: typeof o.factor === 'number' ? o.factor : 'auto',
      quality: isFlowQuality(o.quality) ? o.quality : undefined,
      name: typeof o.name === 'string' ? o.name : undefined,
      apply: o.apply !== false,
    });
    if (playbackController.getRenderer()) playbackController.renderCurrentFrame();
    return result;
  },

  trackPoint: async (layerId, x, y, startFrame, endFrame, targetLayerId, options) => {
    // B99: the same job as Inspector > Video > Track point (engine/tracking/trackPointJob.ts).
    if (typeof layerId !== 'string' || !layerId) throw new Error('"layerId" must be a video layer id');
    const num = (v: unknown, name: string): number => {
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`"${name}" must be a number`);
      return v;
    };
    const px = num(x, 'x'), py = num(y, 'y'), sf = num(startFrame, 'startFrame'), ef = num(endFrame, 'endFrame');
    if (targetLayerId !== undefined && targetLayerId !== null && (typeof targetLayerId !== 'string' || !targetLayerId)) throw new Error('"targetLayerId" must be a layer id or null (null = a new controller layer)');
    if (options !== undefined && options !== null && (typeof options !== 'object' || Array.isArray(options))) throw new Error('"options" must be an object');
    const o = (options ?? {}) as Record<string, unknown>;
    const known = ['point2', 'space', 'featureSize', 'searchSize', 'minConfidence', 'rotation', 'scale', 'offset', 'target', 'name'];
    for (const k of Object.keys(o)) if (!known.includes(k)) throw new Error(`unknown option "${k}" (options: ${known.join(', ')})`);
    const pair = (v: unknown): v is [number, number] => Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === 'number' && Number.isFinite(n));
    if (o.point2 !== undefined && o.point2 !== null && !pair(o.point2)) throw new Error('"point2" must be [x, y] numbers');
    if (o.space !== undefined && o.space !== null && o.space !== 'comp' && o.space !== 'source') throw new Error('"space" must be comp or source');
    for (const k of ['featureSize', 'searchSize', 'minConfidence']) {
      if (o[k] !== undefined && o[k] !== null && (typeof o[k] !== 'number' || !Number.isFinite(o[k] as number))) throw new Error(`"${k}" must be a number`);
    }
    if (typeof o.featureSize === 'number' && (o.featureSize < 7 || o.featureSize > 97)) throw new Error('"featureSize" must be 7..97 source px');
    if (typeof o.searchSize === 'number' && (o.searchSize < 4 || o.searchSize > 400)) throw new Error('"searchSize" must be 4..400 source px');
    if (typeof o.minConfidence === 'number' && (o.minConfidence < 0.3 || o.minConfidence > 0.99)) throw new Error('"minConfidence" must be 0.3..0.99');
    for (const k of ['rotation', 'scale']) if (o[k] !== undefined && typeof o[k] !== 'boolean') throw new Error(`"${k}" must be a boolean`);
    if (o.offset !== undefined && o.offset !== null && o.offset !== 'keep' && o.offset !== 'none' && !pair(o.offset)) throw new Error('"offset" must be "keep", "none" or [dx, dy]');
    if (o.target !== undefined && o.target !== null && o.target !== 'null' && o.target !== 'layer' && o.target !== 'none') throw new Error('"target" must be null, layer or none');
    if (o.target === 'layer' && !targetLayerId) throw new Error('target "layer" needs targetLayerId');
    if (o.name !== undefined && o.name !== null && typeof o.name !== 'string') throw new Error('"name" must be a string');
    if ((o.rotation === true || o.scale === true) && !pair(o.point2)) throw new Error('rotation / scale need a second point (options.point2)');
    const layer = useEditorStore.getState().composition.layers.find((l) => l.id === layerId);
    if (!layer) throw new Error(`no layer "${layerId}" (agent.getState lists layers)`);
    if (layer.type !== 'video') throw new Error(`"${layer.name}" is a ${layer.type} layer: the point tracker needs a video layer`);
    const result = await runTrackPoint({
      layerId,
      points: pair(o.point2) ? [[px, py], o.point2] : [[px, py]],
      space: o.space === 'source' ? 'source' : 'comp',
      startFrame: sf, endFrame: ef,
      featureSize: typeof o.featureSize === 'number' ? o.featureSize : undefined,
      searchSize: typeof o.searchSize === 'number' ? o.searchSize : undefined,
      minConfidence: typeof o.minConfidence === 'number' ? o.minConfidence : undefined,
      target: o.target === 'none' ? 'none' : targetLayerId ? 'layer' : 'null',
      targetLayerId: typeof targetLayerId === 'string' ? targetLayerId : undefined,
      rotation: o.rotation === true, scale: o.scale === true,
      offset: o.offset === 'keep' || o.offset === 'none' || pair(o.offset) ? o.offset : undefined,
      name: typeof o.name === 'string' ? o.name : undefined,
    });
    if (playbackController.getRenderer()) playbackController.renderCurrentFrame();
    return result;
  },

  estimateDepth: async (layerId, options) => {
    // B100: the same job as Inspector > Image / Video > Depth > Estimate depth map (engine/depth/depthJob.ts).
    const projectId = requireActiveProjectId();
    if (typeof layerId !== 'string' || !layerId) throw new Error('"layerId" must be an image or video layer id');
    if (options !== undefined && options !== null && (typeof options !== 'object' || Array.isArray(options))) throw new Error('"options" must be an object');
    const o = (options ?? {}) as Record<string, unknown>;
    const known = ['frame', 'model', 'name'];
    for (const k of Object.keys(o)) if (!known.includes(k)) throw new Error(`unknown option "${k}" (options: ${known.join(', ')})`);
    if (o.frame !== undefined && o.frame !== null && (typeof o.frame !== 'number' || !Number.isFinite(o.frame))) throw new Error('"frame" must be a comp frame number');
    if (o.model !== undefined && o.model !== null && !isDepthModelId(o.model)) throw new Error(`"model" must be one of ${DEPTH_MODEL_IDS.join(', ')}`);
    if (o.name !== undefined && o.name !== null && typeof o.name !== 'string') throw new Error('"name" must be a string');
    const layer = useEditorStore.getState().composition.layers.find((l) => l.id === layerId);
    if (!layer) throw new Error(`no layer "${layerId}" (agent.getState lists layers)`);
    if (layer.type !== 'image' && layer.type !== 'video') throw new Error(`"${layer.name}" is a ${layer.type} layer: depth comes from an image or video layer`);
    return runDepthEstimate({
      layerId, projectId,
      frame: typeof o.frame === 'number' ? o.frame : undefined,
      model: isDepthModelId(o.model) ? o.model : undefined,
      name: typeof o.name === 'string' ? o.name : undefined,
    });
  },

  addDepthPlane: async (layerId, options) => {
    // B100: Inspector > Image / Video > Depth > Create 3D depth plane (engine/depth/depthJob.ts runDepthPlane).
    const projectId = requireActiveProjectId();
    if (typeof layerId !== 'string' || !layerId) throw new Error('"layerId" must be an image or video layer id');
    if (options !== undefined && options !== null && (typeof options !== 'object' || Array.isArray(options))) throw new Error('"options" must be an object');
    const o = (options ?? {}) as Record<string, unknown>;
    const known = ['frame', 'depthAssetId', 'sceneLayerId', 'resolution', 'depthScale', 'edge', 'edgeThreshold', 'fit', 'hideSource', 'model', 'name'];
    for (const k of Object.keys(o)) if (!known.includes(k)) throw new Error(`unknown option "${k}" (options: ${known.join(', ')})`);
    for (const k of ['frame', 'resolution', 'depthScale', 'edgeThreshold']) {
      if (o[k] !== undefined && o[k] !== null && (typeof o[k] !== 'number' || !Number.isFinite(o[k] as number))) throw new Error(`"${k}" must be a number`);
    }
    if (typeof o.resolution === 'number' && (o.resolution < 2 || o.resolution > 256)) throw new Error('"resolution" must be 2..256 vertices along the long side');
    if (typeof o.depthScale === 'number' && (o.depthScale < 0 || o.depthScale > 0.95)) throw new Error('"depthScale" must be 0..0.95');
    if (typeof o.edgeThreshold === 'number' && !(o.edgeThreshold > 0)) throw new Error('"edgeThreshold" must be > 0');
    if (o.edge !== undefined && o.edge !== null && !(SCENE3D_DEPTH_EDGES as readonly unknown[]).includes(o.edge)) throw new Error(`"edge" must be one of ${SCENE3D_DEPTH_EDGES.join(', ')}`);
    if (o.fit !== undefined && o.fit !== null && o.fit !== 'source' && o.fit !== 'frame') throw new Error('"fit" must be source or frame');
    if (o.hideSource !== undefined && typeof o.hideSource !== 'boolean') throw new Error('"hideSource" must be a boolean');
    for (const k of ['depthAssetId', 'sceneLayerId', 'name']) if (o[k] !== undefined && o[k] !== null && (typeof o[k] !== 'string' || !(o[k] as string))) throw new Error(`"${k}" must be a non-empty string`);
    if (o.model !== undefined && o.model !== null && !isDepthModelId(o.model)) throw new Error(`"model" must be one of ${DEPTH_MODEL_IDS.join(', ')}`);
    const comp = useEditorStore.getState().composition;
    const layer = comp.layers.find((l) => l.id === layerId);
    if (!layer) throw new Error(`no layer "${layerId}" (agent.getState lists layers)`);
    if (layer.type !== 'image' && layer.type !== 'video') throw new Error(`"${layer.name}" is a ${layer.type} layer: a depth plane's picture comes from an image or video layer`);
    if (typeof o.sceneLayerId === 'string') {
      const sl = comp.layers.find((l) => l.id === o.sceneLayerId);
      if (!sl || sl.type !== 'scene3d') throw new Error(`"sceneLayerId" ${o.sceneLayerId} is not a 3D scene layer (omit it for a new one)`);
    }
    if (typeof o.depthAssetId === 'string' && !mediaAssetManager.getAsset(o.depthAssetId)) throw new Error(`no asset "${o.depthAssetId}" (agent.estimateDepth returns a depth-map asset id)`);
    const result = await runDepthPlane({
      layerId, projectId,
      frame: typeof o.frame === 'number' ? o.frame : undefined,
      depthAssetId: typeof o.depthAssetId === 'string' ? o.depthAssetId : undefined,
      sceneLayerId: typeof o.sceneLayerId === 'string' ? o.sceneLayerId : null,
      resolution: typeof o.resolution === 'number' ? o.resolution : undefined,
      depthScale: typeof o.depthScale === 'number' ? o.depthScale : undefined,
      edge: o.edge as Scene3DDepthEdge | undefined ?? undefined,
      edgeThreshold: typeof o.edgeThreshold === 'number' ? o.edgeThreshold : undefined,
      fit: o.fit === 'frame' || o.fit === 'source' ? o.fit : undefined,
      hideSource: o.hideSource === true,
      model: isDepthModelId(o.model) ? o.model : undefined,
      name: typeof o.name === 'string' ? o.name : undefined,
    });
    if (playbackController.getRenderer()) playbackController.renderCurrentFrame();
    return result;
  },

  importFont: async (data, fileName, family, weight, style) => {
    // B52: the same import as Inspector > Font > Import (engine/customFonts.ts): stored in the
    // browser's font library (IndexedDB, shared by every project, survives reloads) and registered
    // with the browser, so the family renders through the normal text path once a span uses it.
    const name = typeof fileName === 'string' && fileName.trim() ? fileName.trim() : 'font.woff2';
    if (family !== undefined && family !== null && (typeof family !== 'string' || !family.trim())) throw new Error('"family" must be a non-empty string');
    if (weight !== undefined && weight !== null && (typeof weight !== 'number' || !(weight >= 1 && weight <= 1000))) throw new Error('"weight" must be a number from 1 to 1000');
    if (style !== undefined && style !== null && style !== 'normal' && style !== 'italic') throw new Error('"style" must be normal or italic');
    const bytes = base64ToBytes(data);
    if (bytes.byteLength > MAX_FONT_BYTES) throw new Error(`the font is larger than ${MAX_FONT_BYTES / 1024 / 1024} MB`);
    await hydrateCustomFonts(); // the stored library first, so this import is not overwritten by a late hydrate
    const face = await useCustomFontStore.getState().importFontFace(new File([bytes], name), {
      family: typeof family === 'string' ? family : undefined,
      weight: typeof weight === 'number' ? weight : undefined,
      style: style === 'normal' || style === 'italic' ? style : undefined,
    });
    // Re-render the preview so text already set in this family switches to it now.
    if (playbackController.getRenderer()) playbackController.renderCurrentFrame();
    return { ...face, use: `set "content.spans.0.style.fontFamily" to "${face.family}" (or pass it to editor.styleTextWord / agent.measureString)` };
  },

  removeExpression: (layerId, propertyName) => {
    const layer = requireLayer(layerId);
    if (typeof propertyName !== 'string') throw new Error('"propertyName" must be a string');
    const prev = useExpressionStore.getState().getExpression(layer.id, propertyName);
    if (!prev) return false;
    useHistoryStore.getState().execute({
      label: `Remove expression on ${propertyName}`,
      execute: () => {
        useExpressionStore.getState().removeExpression(layer.id, propertyName);
        expressionManager.clearCache(layer.id);
      },
      undo: () => {
        const s = useExpressionStore.getState();
        s.setExpression(layer.id, propertyName, prev.code);
        s.setEnabled(layer.id, propertyName, prev.enabled);
        expressionManager.clearCache(layer.id);
      },
    });
    return true;
  },

  // ----- B51 cursor rig (animation-templates/cursorRig.ts): each call is ONE undo step -----
  addCursor: (icon, x, y, frame, color, size, name, placement, rimColor) => {
    const comp = useEditorStore.getState().composition;
    const num = (v: unknown, fallback: number, label: string): number => {
      if (v === undefined || v === null) return fallback;
      if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`"${label}" must be a number`);
      return v;
    };
    if (color !== undefined && !(Array.isArray(color) && color.length === 4 && color.every((c) => typeof c === 'number' && Number.isFinite(c)))) throw new Error('"color" must be an RGBA colour [r, g, b, a] (0..1)');
    const start = Math.round(num(frame, 0, 'frame'));
    const layers = buildAgentCursor({
      icon: (icon ?? 'arrow') as AgentCursorIcon,
      x: num(x, comp.settings.width / 2, 'x'),
      y: num(y, comp.settings.height / 2, 'y'),
      frame: start,
      endFrame: Math.max(start + 1, comp.settings.durationFrames),
      color: color as [number, number, number, number] | undefined,
      size: num(size, 36, 'size'),
      name: typeof name === 'string' && name.trim() ? name.trim() : undefined,
      rim: dkColor(rimColor, 'rimColor'),
    });
    if (placement !== undefined && placement !== null && placement !== 'top' && placement !== 'fit') throw new Error('"placement" must be "top" (default: above every layer) or "fit" (a free track above the layers visible at that time, like a timeline drop)');
    // B70: a pointer belongs above the shot it clicks in ('top': above every layer). 'fit' drops it like any new
    // layer: since B84 onto a free track above everything visible at that time (before, it could land under a
    // later shot's ground).
    const onTop = placement !== 'fit';
    useEditorStore.getState().applyLayerEdits('Add cursor', { add: layers, ...(onTop ? { stack: { ids: layers.map((l) => l.id), top: true as const } } : {}) });
    const icons: Record<string, string> = {};
    for (const l of layers.slice(1)) icons[l.name] = l.id;
    return { cursorId: layers[0].id, icons, frame: start, placement: onTop ? 'top' : 'fit' };
  },

  cursorMoveTo: (cursorId, frame, x, y, durationFrames, ease, arc) => {
    const ed = useEditorStore.getState();
    const rig = findCursorRig(ed.composition.layers, String(cursorId));
    for (const [v, label] of [[frame, 'frame'], [x, 'x'], [y, 'y']] as const) if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`"${label}" must be a number`);
    if (durationFrames !== undefined && (typeof durationFrames !== 'number' || !(durationFrames > 0))) throw new Error('"durationFrames" must be a positive number');
    if (arc !== undefined && (typeof arc !== 'number' || !Number.isFinite(arc))) throw new Error('"arc" must be a number');
    const plan = planCursorMove(rig.group, {
      frame: frame as number, to: [x as number, y as number], fps: ed.composition.settings.frameRate,
      durationFrames: durationFrames as number | undefined, ease: ease as KeyframeEaseSpec | undefined, arc: arc as number | undefined,
    });
    ed.applyLayerEdits('Move cursor', { update: [plan.group] });
    return { cursorId: rig.group.id, from: plan.from, to: plan.to, startFrame: plan.startFrame, endFrame: plan.endFrame };
  },

  cursorClick: (cursorId, frame, ripple, squash, rippleColor) => {
    const ed = useEditorStore.getState();
    const rig = findCursorRig(ed.composition.layers, String(cursorId));
    if (typeof frame !== 'number' || !Number.isFinite(frame)) throw new Error('"frame" must be a number');
    if (squash !== undefined && (typeof squash !== 'number' || !(squash > 0))) throw new Error('"squash" must be a positive scale factor');
    if (rippleColor !== undefined && !(Array.isArray(rippleColor) && rippleColor.length === 4 && rippleColor.every((c) => typeof c === 'number' && Number.isFinite(c)))) throw new Error('"rippleColor" must be an RGBA colour [r, g, b, a] (0..1)');
    const f = Math.round(frame);
    const group = planCursorClick(rig.group, { frame: f, squash: squash as number | undefined });
    const ring = ripple === false ? null : buildClickRipple(rig.group, f, { color: rippleColor as [number, number, number, number] | undefined });
    // B70: the ripple goes on a new track directly under the cursor (above the content it clicks).
    const rigIds = [rig.group.id, ...Object.values(rig.icons).map((l) => l!.id)];
    ed.applyLayerEdits('Cursor click', { update: [group], add: ring ? [ring] : [], ...(ring ? { stack: { ids: [ring.id], belowLayerIds: rigIds } } : {}) });
    if (!ring) useEditorStore.getState().selectLayer(rig.group.id);
    return { cursorId: rig.group.id, frame: f, rippleId: ring ? ring.id : null, responseFrame: f + 2 };
  },

  cursorIcon: (cursorId, frame, icon) => {
    const ed = useEditorStore.getState();
    const rig = findCursorRig(ed.composition.layers, String(cursorId));
    if (typeof frame !== 'number' || !Number.isFinite(frame)) throw new Error('"frame" must be a number');
    if (!(ALL_AGENT_CURSOR_ICONS as readonly string[]).includes(icon as string)) throw new Error(`"icon" must be one of ${ALL_AGENT_CURSOR_ICONS.join(', ')}`);
    const before = cursorIconAt(rig, Math.round(frame));
    // B76: a design-tool icon (pen, crosshair, rotate, directSelect) the rig lacks joins it in the same undo step.
    const added = buildMissingCursorIcon(rig, icon as AgentCursorIcon);
    const withIcon = added ? { ...rig, icons: { ...rig.icons, [icon as AgentCursorIcon]: added } } : rig;
    const updates = planCursorIcon(withIcon, frame, icon as AgentCursorIcon);
    const addedLayer = added ? updates.find((l) => l.id === added.id) ?? added : null;
    ed.applyLayerEdits('Cursor icon', {
      update: updates.filter((l) => !added || l.id !== added.id),
      // The new icon goes on its own track above every layer (a pointer belongs on top; one icon shows at a time).
      ...(addedLayer ? { add: [addedLayer], stack: { ids: [addedLayer.id], top: true as const } } : {}),
    });
    return { cursorId: rig.group.id, frame: Math.round(frame), from: before, icon, ...(addedLayer ? { addedIconId: addedLayer.id } : {}) };
  },

  // ----- B76 design-tool UI kit (animation-templates/designKit.ts): each call is ONE undo step -----
  addSelectionBox: (targetId, startFrame, endFrame, options) => {
    const o = dkOptions(options);
    const target = requireLayer(targetId);
    const { start, end } = dkRange(startFrame, endFrame, target);
    const samples = sampleTarget(target, start, end);
    const handles = o.handles === undefined ? 'all' : o.handles;
    if (handles !== 'all' && handles !== 'corners' && handles !== 'none') throw new Error('"handles" must be "all", "corners" or "none"');
    const plan = planSelectionBox(samples, {
      handles, color: dkColor(o.color, 'color'), handleSize: dkNum(o.handleSize, 'handleSize'), strokeWidth: dkNum(o.strokeWidth, 'strokeWidth'),
      padding: dkNum(o.padding, 'padding'), name: dkName(o.name), endFrame: end,
    });
    commitDesignKit('Add selection box', plan.layers);
    return { groupId: plan.groupId, outlineId: plan.outlineId, handleIds: plan.handleIds, startFrame: start, endFrame: end, first: dkBox(samples[0]), last: dkBox(samples[samples.length - 1]) };
  },

  addAnchorSquares: (targetId, startFrame, endFrame, options) => {
    const o = dkOptions(options);
    const target = requireLayer(targetId);
    const { start, end } = dkRange(startFrame, endFrame, target);
    const samples = sampleTarget(target, start, end);
    const plan = planAnchorSquares(samples, {
      points: dkIndexList(o.points, 'points'), highlight: dkIndexList(o.highlight, 'highlight'), color: dkColor(o.color, 'color'),
      size: dkNum(o.size, 'size'), strokeWidth: dkNum(o.strokeWidth, 'strokeWidth'), name: dkName(o.name), endFrame: end,
    });
    commitDesignKit('Add anchor squares', plan.layers);
    return { groupId: plan.groupId, squareIds: plan.squareIds, points: plan.points, pointCount: samples[0].points.length, startFrame: start, endFrame: end,
      firstPositions: plan.points.map((i) => samples[0].points[i]) };
  },

  addReadout: async (targetId, startFrame, endFrame, options) => {
    const o = dkOptions(options);
    const target = requireLayer(targetId);
    const { start, end } = dkRange(startFrame, endFrame, target);
    const samples = sampleTarget(target, start, end);
    const lines = dkReadoutLines(o.preset, o.lines, samples[0].points.length);
    const decimals = Math.round(dkNum(o.decimals, 'decimals') ?? 2);
    const decimalMark = o.decimalMark === undefined ? ',' : o.decimalMark;
    if (decimalMark !== '.' && decimalMark !== ',') throw new Error('"decimalMark" must be "." or ","');
    const fontSize = dkNum(o.fontSize, 'fontSize') ?? 15;
    const fontFamily = typeof o.fontFamily === 'string' && o.fontFamily ? o.fontFamily : 'Inter';
    const offset = dkVec2(o.offset, 'offset') ?? [14, 14];
    const anchors = readoutAnchors(o.follow, samples, lines, offset);
    // Measure the widest string each line ever shows (the real face), so the tooltip fits every frame.
    const lineWidths: number[] = [];
    for (const line of lines) {
      const c = readoutCounter(samples.map((s) => readoutValue(line, s, samples[0])), start, decimals, decimalMark, 1);
      const strings = new Set<string>();
      for (const s of samples) strings.add(`${line.label}${counterTextAt(c, s.frame)}${line.unit ?? ''}`);
      lineWidths.push(await measureWidest([...strings], fontFamily, fontSize));
    }
    const plan = planReadout(samples, {
      lines, decimals, decimalMark, fontSize, fontFamily, textColor: dkColor(o.textColor, 'textColor'), background: dkColor(o.background, 'background'),
      padding: dkNum(o.padding, 'padding'), anchors, lineWidths, name: dkName(o.name), endFrame: end,
    });
    commitDesignKit('Add readout', plan.layers);
    const mid = Math.floor(samples.length / 2);
    return {
      groupId: plan.groupId, backgroundId: plan.backgroundId, textIds: plan.textIds, size: plan.size, startFrame: start, endFrame: end,
      sampleText: lines.map((line, li) => {
        const c = readoutCounter(plan.values[li], start, decimals, decimalMark, 1);
        const txt = (f: number): string => `${line.label}${counterTextAt(c, f)}${line.unit ?? ''}`;
        return { start: txt(samples[0].frame), middle: txt(samples[mid].frame), end: txt(samples[samples.length - 1].frame) };
      }),
    };
  },

  addGuideLine: (startFrame, endFrame, options) => {
    const o = dkOptions(options);
    const comp = useEditorStore.getState().composition;
    const start = Math.round(dkNum(startFrame, 'startFrame') ?? 0);
    const end = Math.round(dkNum(endFrame, 'endFrame') ?? comp.settings.durationFrames);
    if (!(end > start)) throw new Error('"endFrame" must be after "startFrame"');
    if (end - start > 3600) throw new Error('the range is longer than 3600 frames: split it');
    const from = guideEndpoint(o.from, 'from', start, end);
    const to = guideEndpoint(o.to, 'to', start, end);
    const extend = dkNum(o.extend, 'extend') ?? 0;
    const ext = (a: Vec2, b: Vec2): [Vec2, Vec2] => {
      if (extend === 0) return [a, b];
      const dx = b[0] - a[0], dy = b[1] - a[1], d = Math.hypot(dx, dy) || 1;
      return [[a[0] - (dx / d) * extend, a[1] - (dy / d) * extend], [b[0] + (dx / d) * extend, b[1] + (dy / d) * extend]];
    };
    const frames: number[] = [], a: Vec2[] = [], b: Vec2[] = [];
    for (let f = start; f < end; f++) { const [p, q] = ext(from[f - start], to[f - start]); frames.push(f); a.push(p); b.push(q); }
    const plan = planGuideLine({ from: a, to: b, frames, color: dkColor(o.color, 'color'), width: dkNum(o.width, 'width'), name: dkName(o.name), endFrame: end });
    commitDesignKit('Add guide line', plan.layers);
    return { lineId: plan.lineId, startFrame: start, endFrame: end, from: a[0], to: b[0] };
  },

  addGuideLabel: (text, startFrame, endFrame, options) => {
    if (typeof text !== 'string' || !text.trim()) throw new Error('"text" must be a non-empty string');
    const o = dkOptions(options);
    const offset = dkVec2(o.offset, 'offset') ?? [0, -16];
    let frames: number[];
    let points: Vec2[];
    let start: number;
    let end: number;
    if (o.targetId !== undefined && o.targetId !== null) {
      const target = requireLayer(o.targetId);
      ({ start, end } = dkRange(startFrame, endFrame, target));
      const samples = sampleTarget(target, start, end);
      frames = samples.map((s) => s.frame);
      const pi = o.point;
      if (pi !== undefined && pi !== null && pi !== 'center' && pi !== 'top' && (typeof pi !== 'number' || !Number.isInteger(pi) || pi < 0 || pi >= samples[0].points.length)) {
        throw new Error(`"point" must be "center", "top" or a vertex index 0..${Math.max(0, samples[0].points.length - 1)}`);
      }
      points = samples.map((s): Vec2 => {
        if (typeof pi === 'number') return [s.points[pi][0], s.points[pi][1]];
        if (pi === 'top') return [(s.corners[0][0] + s.corners[1][0]) / 2, (s.corners[0][1] + s.corners[1][1]) / 2];
        return [s.center[0], s.center[1]];
      });
    } else {
      const comp = useEditorStore.getState().composition;
      start = Math.round(dkNum(startFrame, 'startFrame') ?? 0);
      end = Math.round(dkNum(endFrame, 'endFrame') ?? start + 30);
      if (!(end > start)) throw new Error('"endFrame" must be after "startFrame"');
      frames = [start];
      points = [[dkNum(o.x, 'x') ?? comp.settings.width / 2, dkNum(o.y, 'y') ?? comp.settings.height / 2]];
    }
    const fontSize = dkNum(o.fontSize, 'fontSize') ?? 13;
    const positions = points.map((p): Vec2 => [p[0] + offset[0], p[1] + offset[1]]);
    const gap = fontSize * 0.7;
    const line = o.line === true
      ? {
        from: positions.map((p, i): Vec2 => {
          const vx = points[i][0] - p[0], vy = points[i][1] - p[1];
          const d = Math.hypot(vx, vy) || 1;
          return [p[0] + (vx / d) * gap, p[1] + (vy / d) * gap];
        }),
        to: points,
      }
      : undefined;
    const plan = planGuideLabel({
      text: text.trim(), positions, frames, color: dkColor(o.color, 'color'), fontSize,
      fontFamily: typeof o.fontFamily === 'string' && o.fontFamily ? o.fontFamily : undefined, line, name: dkName(o.name), endFrame: end,
    });
    commitDesignKit('Add guide label', plan.layers);
    return { labelId: plan.labelId, lineId: plan.lineId, startFrame: start, endFrame: end, position: positions[0] };
  },

  // ----- B81 3D card swarm (core/cardSwarm.ts layout + animation-templates/cardSwarm.ts): ONE undo step -----
  addCardSwarm: async (count, seed, sources, volume, cluster, options, name) => {
    const o = dkOptions(options);
    const c = dkOptions(cluster);
    const v = dkOptions(volume);
    const comp = useEditorStore.getState().composition;
    const W = comp.settings.width, H = comp.settings.height;
    const k = Math.min(W, H) / 1080;
    const srcs = await swResolveSources(sources);
    const nCards = Math.round(dkNum(count, 'count') ?? 16);
    const nPills = Math.round(dkNum(o.pills, 'pills') ?? (srcs.length === 0 ? Math.round(nCards * 0.75) : 0));
    if (nCards < 0 || nPills < 0 || nCards + nPills === 0) throw new Error('"count" (cards) and options.pills must be >= 0 and not both 0');
    const shape = v.shape === undefined ? 'box' : v.shape;
    if (shape !== 'box' && shape !== 'ellipsoid') throw new Error('volume.shape must be "box" or "ellipsoid"');
    const vol: SwarmVolume = {
      center: swVec3(v.center, 'volume.center') ?? [W / 2, H / 2, 540 * k],
      size: swVec3(v.size, 'volume.size') ?? [W * 1.1, H * 1.05, 1080 * k],
      shape,
    };
    const start = Math.round(dkNum(o.startFrame, 'startFrame') ?? 0);
    const end = Math.round(dkNum(o.endFrame, 'endFrame') ?? comp.settings.durationFrames);
    if (!(end > start)) throw new Error('"endFrame" must be after "startFrame"');
    const detail = o.detail === undefined ? 'full' : o.detail;
    if (detail !== 'full' && detail !== 'plain') throw new Error('"detail" must be "full" or "plain"');
    const pillH = dkNum(o.pillHeight, 'pillHeight') ?? 58 * k;
    const layout = layoutCardSwarm({
      seed: dkNum(seed, 'seed') ?? 1,
      volume: vol,
      kinds: [
        { kind: 'card', count: nCards, width: swRange(o.cardWidth, 'cardWidth', [300 * k, 440 * k]), aspect: swRange(o.cardAspect, 'cardAspect', [0.6, 0.78]),
          depthRange: o.cardDepth === undefined ? [0, 1] : swUnitRange(o.cardDepth, 'cardDepth'), lightShare: dkNum(o.lightShare, 'lightShare') ?? 0.5 },
        { kind: 'pill', count: nPills, width: swRange(o.pillWidth, 'pillWidth', [300 * k, 420 * k]), height: pillH,
          depthRange: o.pillDepth === undefined ? [0, 0.55] : swUnitRange(o.pillDepth, 'pillDepth') },
      ],
      minSpacing: dkNum(o.minSpacing, 'minSpacing'),
      tilt: dkNum(o.tilt, 'tilt'),
      maxAttempts: dkNum(o.maxAttempts, 'maxAttempts'),
    });
    // Cluster animation: explicit yaw keys, or yawFrom -> yawTo (r10: -20 -> 15 deg, easeInOut), or a static yaw.
    let yawKeys = swKeys(c.yawKeys, 'cluster.yawKeys');
    const yawFrom = dkNum(c.yawFrom, 'cluster.yawFrom'), yawTo = dkNum(c.yawTo, 'cluster.yawTo');
    if (yawKeys.length === 0 && (yawFrom !== undefined || yawTo !== undefined)) {
      const a = Math.round(dkNum(c.startFrame, 'cluster.startFrame') ?? start);
      const b = Math.round(dkNum(c.endFrame, 'cluster.endFrame') ?? end - 1);
      if (!(b > a)) throw new Error('cluster.endFrame must be after cluster.startFrame');
      yawKeys = [{ frame: a, value: yawFrom ?? 0, ease: (c.ease ?? [0.42, 0, 0.58, 1]) as KeyframeEaseSpec }, { frame: b, value: yawTo ?? 0 }];
    }
    const pitchKeys = swKeys(c.pitchKeys, 'cluster.pitchKeys');
    // Pill labels: r10 prompts by default, false = none; measured in the real face so each pill hugs its text.
    let labels: string[] | null = SWARM_PILL_LABELS.slice();
    if (o.labels === false || o.labels === null) labels = null;
    else if (o.labels !== undefined) {
      if (!Array.isArray(o.labels) || o.labels.length === 0 || !o.labels.every((s) => typeof s === 'string')) throw new Error('"labels" must be a non-empty array of strings, or false');
      labels = (o.labels as string[]).map((s) => s.slice(0, 80));
    }
    const fontFamily = typeof o.labelFontFamily === 'string' && o.labelFontFamily ? o.labelFontFamily : 'Inter';
    const labelSize = Math.round(pillH * 0.34 * 100) / 100;
    const pillWidths: number[] = [];
    if (labels && detail === 'full') {
      for (let i = 0; i < nPills; i++) pillWidths.push(Math.ceil((await measureWidest([labels[i % labels.length]], fontFamily, labelSize)) + pillH * 1.1));
    }
    const pitch = dkNum(c.pitch, 'cluster.pitch') ?? 0;
    const plan = planCardSwarm({
      layout, center: vol.center, startFrame: start, endFrame: end,
      cluster: { yawKeys, yaw: dkNum(c.yaw, 'cluster.yaw') ?? 0, pitchKeys, pitch },
      sources: srcs, labels, pillWidths, labelFontSize: labelSize, labelFontFamily: fontFamily, detail,
      name: dkName(name) ?? dkName(o.name),
    });
    const hide = o.hideSources !== false
      ? srcs.flatMap((s) => (s.kind === 'layer' && s.layer.visible ? [{ ...s.layer, visible: false } as Layer] : []))
      : [];
    const ids = plan.layers.map((l) => l.id);
    const below = cursorRigLayerIds();
    useEditorStore.getState().applyLayerEdits('Add card swarm', {
      add: plan.layers, update: hide,
      stack: below.length ? { ids, belowLayerIds: below } : { ids, top: true as const },
    });
    const group = useEditorStore.getState().composition.layers.find((l) => l.id === plan.clusterId);
    const yawAt = (f: number): number => (group?.transform.rotationY ? evaluateNumber(group.transform.rotationY, f) : 0);
    const pitchAt = (f: number): number => (group?.transform.rotationX ? evaluateNumber(group.transform.rotationX, f) : 0);
    const r1 = (n: number): number => Math.round(n * 10) / 10;
    return {
      clusterId: plan.clusterId,
      cardIds: plan.items.map((i) => i.id),
      items: plan.items.map((i) => ({ ...i, world: swarmWorldPoint(vol.center, i.position, yawAt(start), pitchAt(start)).map(r1) })),
      layerCount: plan.layers.length,
      hiddenSourceIds: hide.map((l) => l.id),
      layout: { minSpacing: r1(layout.minSpacing), minDistance: r1(layout.minDistance), relaxed: layout.relaxed },
      volume: vol, startFrame: start, endFrame: end,
      cluster: { yawKeys: yawKeys.map((y) => ({ frame: y.frame, value: y.value })), yawAtStart: r1(yawAt(start)), yawAtEnd: r1(yawAt(end - 1)) },
    };
  },

  // ----- B67 follow-up (B70): raise layers to the top of the RENDER stack (tracks), in one undo step -----
  bringToFront: (layerIds) => {
    if (!Array.isArray(layerIds) || layerIds.length === 0 || !layerIds.every((id) => typeof id === 'string')) throw new Error('"layerIds" must be a non-empty array of layer ids');
    const ed = useEditorStore.getState();
    const comp = ed.composition;
    for (const id of layerIds) if (!comp.layers.some((l) => l.id === id)) throw new Error(missingLayerMessage(id, comp.layers));
    // Keep their current relative order (bottom to top), and take each group's children along (a rig moves whole).
    const want = new Set<string>(layerIds as string[]);
    for (let grew = true; grew;) {
      grew = false;
      for (const l of comp.layers) if (l.parentId && want.has(l.parentId) && !want.has(l.id) && comp.layers.find((p) => p.id === l.parentId)?.type === 'group') { want.add(l.id); grew = true; }
    }
    const ordered = renderOrder(comp.layers, comp.tracks).filter((l) => want.has(l.id) && l.type !== 'audio').map((l) => l.id);
    ed.raiseLayersToTop(ordered, 'Bring to front');
    const after = useEditorStore.getState().composition;
    return { moved: ordered, topToBottom: renderOrder(after.layers, after.tracks).map((l) => l.id).reverse().slice(0, ordered.length) };
  },

  // ----- B67 follow-up: give a layer's motion path real nodes (editor.addMotionPath only made an empty one) -----
  setMotionPath: (layerId, nodes, options) => {
    const layer = requireLayer(layerId);
    if (layer.type === 'audio') throw new Error('audio layers have no position to move along a path');
    const ed = useEditorStore.getState();
    const oldComp = ed.composition;
    const all = oldComp.motionPaths ?? [];
    const own = all.filter((p) => p.layerId === layer.id);
    if (Array.isArray(nodes) && nodes.length === 0) {
      if (own.length === 0) return { pathId: null, removed: 0 };
      const next = { ...oldComp, motionPaths: all.filter((p) => p.layerId !== layer.id) };
      useHistoryStore.getState().execute({
        label: 'Remove motion path',
        execute: () => { useEditorStore.setState({ composition: { ...useEditorStore.getState().composition, motionPaths: next.motionPaths } }); },
        undo: () => { useEditorStore.setState({ composition: { ...useEditorStore.getState().composition, motionPaths: all } }); },
      });
      return { pathId: null, removed: own.length };
    }
    const plan = planAgentMotionPath(layer, nodes, options, uid, own[0]);
    // One path per layer drives it (the resolver takes the first with >= 2 nodes): replace them all.
    const nextPaths = [...all.filter((p) => p.layerId !== layer.id), plan.path];
    useHistoryStore.getState().execute({
      label: own.length ? 'Edit motion path' : 'Add motion path',
      execute: () => { useEditorStore.setState({ composition: { ...useEditorStore.getState().composition, motionPaths: nextPaths } }); },
      undo: () => { useEditorStore.setState({ composition: { ...useEditorStore.getState().composition, motionPaths: all } }); },
    });
    return {
      pathId: plan.path.id, nodes: plan.path.nodes.length, closed: plan.path.closed, smooth: plan.path.nodes.some((n) => n.vertexType !== 'corner'),
      lengthPx: Math.round(plan.length * 10) / 10, startFrame: plan.startFrame, endFrame: plan.endFrame, replaced: own.length > 0,
      note: 'While the path exists its position replaces the layer position (orientToPath also sets the rotation). Re-time or reshape it by calling agent.setMotionPath again; [] removes it.',
    };
  },

  // ----- B67 place text by what the eye sees: ink centre / baseline instead of the line-box centre -----
  placeText: async (layerId, x, y, anchor, frame) => {
    const layer = requireTextLayer(layerId);
    const mode = anchor === undefined || anchor === null ? 'inkCenter' : anchor;
    if (mode !== 'inkCenter' && mode !== 'baseline' && mode !== 'box') throw new Error('anchor must be "inkCenter", "baseline" (first line) or "box" (line-box centre)');
    if (typeof y !== 'number' || !Number.isFinite(y)) throw new Error('"y" must be a number (comp px)');
    if (x !== undefined && x !== null && (typeof x !== 'number' || !Number.isFinite(x))) throw new Error('"x" must be a number (comp px) or null to keep it');
    await ensureCompositionFonts(layer);
    const ed = useEditorStore.getState();
    const f = typeof frame === 'number' && Number.isFinite(frame) ? Math.round(frame) : useTimelineStore.getState().currentFrame;
    const probe = { ...layer, animators: [], decode: undefined, typing: undefined, masks: [], textPath: undefined, inPoint: Math.min(layer.inPoint, f), outPoint: Math.max(layer.outPoint, f + 1) };
    const fullText = layer.content.spans.map((sp) => sp.text).join('');
    const first = layer.content.spans[0];
    if (first) probe.content = { ...layer.content, spans: [{ ...first, text: fullText }] };
    const comp = { ...ed.composition, layers: ed.composition.layers.map((l) => (l.id === layer.id ? probe : l)) };
    const resolved = resolveFrame(comp, f, { getComposition: ed.getComposition }).layers.find((l) => l.id === layer.id);
    if (!resolved?.text) throw new Error('the text did not resolve at this frame');
    const m = getTextInkMetrics(resolved.text);
    const t = resolved.transform;
    const local = mode === 'inkCenter' ? m.inkCenterY : mode === 'baseline' ? m.baselines[0] ?? 0 : 0;
    // The raster is centred on the position; the local offset scales and rotates with the layer.
    const rad = (t.rotation * Math.PI) / 180;
    const offX = -Math.sin(rad) * local * t.scaleY;
    const offY = Math.cos(rad) * local * t.scaleY;
    const dx = x === undefined || x === null ? 0 : x - (t.positionX + offX);
    const dy = y - (t.positionY + offY);
    const pos = layer.transform.position;
    const shift = (v: unknown): [number, number] => { const p = v as [number, number]; return [p[0] + dx, p[1] + dy]; };
    const nextPos = { ...pos, defaultValue: shift(pos.defaultValue), keyframes: pos.keyframes.map((k) => ({ ...k, value: shift(k.value) })) };
    if (dx !== 0 || dy !== 0) ed.applyLayerEdits('Place text', { update: [{ ...layer, transform: { ...layer.transform, position: nextPos } }] });
    return {
      anchor: mode,
      moved: [dx, dy],
      position: shift(pos.defaultValue),
      keyframesShifted: pos.keyframes.length,
      inkTop: y - offY + m.inkTop * t.scaleY,
      inkBottom: y - offY + m.inkBottom * t.scaleY,
      baselineY: y - offY + (m.baselines[0] ?? 0) * t.scaleY,
      note: layer.parentId ? 'parented layer: the shift is applied in parent space (exact when the parent chain is unscaled and unrotated)' : undefined,
    };
  },

  // ----- B67 trim start angle: rings and arcs draw on from a clock angle (0 = 12 o’clock, clockwise) -----
  setTrimStartAngle: (layerId, angle, modifierIndex) => {
    const layer = requireLayer(layerId);
    if (layer.type !== 'shape') throw new Error(`layer "${String(layerId)}" is a ${layer.type}, not a shape layer`);
    if (layer.shape.type !== 'polygon') throw new Error('trim works on path shapes: run editor.convertShapeToPath first (rings: a stroked circle converted to a path)');
    if (typeof angle !== 'number' || !Number.isFinite(angle)) throw new Error('"angle" must be a number in degrees (0 = 12 o’clock, clockwise)');
    const mods = layer.modifiers ?? [];
    const idx = modifierIndex === undefined || modifierIndex === null ? mods.findIndex((m) => m.type === 'trim') : modifierIndex;
    const trim = typeof idx === 'number' ? mods[idx] : undefined;
    if (!trim || trim.type !== 'trim') throw new Error('no trim modifier on this layer (add one with editor.addShapeModifier { type: "trim" })');
    const f = pathFractionAtAngle(layer.shape.vertices, layer.shape.closed !== false, angle);
    // The visible span starts at start + offset; shift the offset (and its keys) so it starts at f.
    const startNow = trim.start.keyframes.length ? trim.start.keyframes[0].value as number : trim.start.defaultValue as number;
    const offNow = trim.offset.defaultValue as number;
    const delta = f - startNow - offNow;
    const offset = { ...trim.offset, defaultValue: offNow + delta, keyframes: trim.offset.keyframes.map((k) => ({ ...k, value: (k.value as number) + delta })) };
    const nextMods = mods.map((m, i) => (i === idx ? { ...trim, offset } : m));
    useEditorStore.getState().applyLayerEdits('Trim start angle', { update: [{ ...layer, modifiers: nextMods }] });
    return { modifierIndex: idx, angle, pathFraction: f, offset: offNow + delta };
  },

  // ----- B77 hold-keyed typeface switch (core/textStyleKeys.ts) -----
  setClipTiming: (layerId, timing) => {
    // B65: exact clip timing for agents (core/trackPlacement.ts). A magnetic video track turns absolute, so the
    // clip stays where it is put through later imports, edits and a reload; one undo step.
    const layer = requireLayer(layerId);
    if (!timing || typeof timing !== 'object' || Array.isArray(timing)) throw new Error('"timing" must be an object { startFrame?, endFrame? | durationFrames? | sourceEnd?, sourceStart?, speed?, reversed?, moveKeyframes? }');
    const known = new Set(['startFrame', 'endFrame', 'durationFrames', 'sourceStart', 'sourceEnd', 'speed', 'reversed', 'moveKeyframes']);
    const unknown = Object.keys(timing).filter((k) => !known.has(k));
    if (unknown.length) throw new Error(`unknown timing field(s): ${unknown.join(', ')} (accepted: ${[...known].join(', ')})`);
    const res = useEditorStore.getState().applyClipTiming(layer.id, timing as ClipTimingSpec);
    if (!res) throw new Error(`layer ${layer.id} not found`);
    const out: Record<string, unknown> = { layerId: layer.id, inPoint: res.inPoint, outPoint: res.outPoint, durationFrames: res.outPoint - res.inPoint, trackId: res.trackId };
    if (res.startOffset !== undefined) Object.assign(out, { sourceStart: res.sourceStart, sourceEnd: res.sourceEnd, sourceDuration: res.sourceDuration, startOffset: res.startOffset });
    if (res.playbackRate !== undefined) Object.assign(out, { speed: res.playbackRate, reversed: !!res.reversed });
    if (res.keyframeShift) out.keyframesShiftedBy = res.keyframeShift;
    if (res.unpinnedTrack) out.trackNowAbsolute = true;
    if (res.movedToNewTrack) out.movedToNewTrack = true;
    if (res.restacked) out.restacked = true;
    if (res.warnings.length) out.warnings = res.warnings;
    return out;
  },

  setTextStyleKeys: (layerId, keys, spanIndex) => {
    const layer = requireTextLayer(layerId);
    if (keys === null) {
      if (!layer.styleKeys) return { styleKeys: null };
      useEditorStore.getState().applyLayerEdits('Remove style keys', { update: [{ ...layer, styleKeys: undefined }] });
      return { styleKeys: null };
    }
    if (!Array.isArray(keys) || keys.length === 0) throw new Error('"keys" must be a non-empty array of { frame, fontFamily?, fontWeight?, fontStyle? } or null');
    if (spanIndex !== undefined && spanIndex !== null && (typeof spanIndex !== 'number' || !Number.isInteger(spanIndex) || spanIndex < 0 || spanIndex >= layer.content.spans.length)) {
      throw new Error(`"spanIndex" must be a span index 0..${layer.content.spans.length - 1}`);
    }
    const idx = typeof spanIndex === 'number' ? spanIndex : 0;
    const base = layer.content.spans[idx]?.style ?? layer.content.spans[0]?.style;
    if (!base) throw new Error('the text layer has no spans');
    const sk = normalizeTextStyleKeys(typeof spanIndex === 'number' ? { keys, spanIndex } : { keys }, base);
    if (!sk) throw new Error('no valid key (each needs a numeric "frame")');
    useEditorStore.getState().applyLayerEdits('Text style keys', { update: [{ ...layer, styleKeys: sk }] });
    return { styleKeys: sk };
  },

  // ----- B75 number counter on a styled text layer (core/textCounter.ts) -----
  setTextCounter: (layerId, counter) => {
    const layer = requireTextLayer(layerId);
    if (counter === null) {
      if (!layer.counter) return { counter: null };
      useEditorStore.getState().applyLayerEdits('Remove counter', { update: [{ ...layer, counter: undefined }] });
      return { counter: null };
    }
    const c = normalizeTextCounter(counter);
    if (!c) throw new Error('"counter" must be an object { from, to, startFrame, endFrame, ... } or null');
    if (typeof c.ease === 'string' && !(c.ease in EASINGS)) throw new Error(`"counter.ease": unknown easing "${c.ease}" (one of ${Object.keys(EASINGS).join(', ')}, or a cubic-bezier [x1, y1, x2, y2])`);
    useEditorStore.getState().applyLayerEdits('Text counter', { update: [{ ...layer, counter: c }] });
    return {
      counter: c,
      sampleText: { start: counterTextAt(c, c.startFrame), middle: counterTextAt(c, Math.round((c.startFrame + c.endFrame) / 2)), end: counterTextAt(c, c.endFrame) },
    };
  },

  // ----- B60 cloner per-instance sources -----
  setClonerSources: (layerId, sources, order, seed) => {
    const layer = requireLayer(layerId);
    if (layer.type !== 'cloner') throw new Error(`layer "${String(layerId)}" is a ${layer.type}, not a cloner`);
    if (!Array.isArray(sources) || sources.some((s) => typeof s !== 'string')) throw new Error('"sources" must be an array of layer ids');
    const ids = sources as string[];
    for (const id of ids) {
      const l = requireLayer(id);
      if (l.id === layer.id || l.type === 'cloner' || l.type === 'audio' || l.type === 'camera' || l.type === 'group') {
        throw new Error(`"${id}" (${l.type}) cannot be a cloner source`);
      }
    }
    if (order !== undefined && order !== 'cycle' && order !== 'random') throw new Error('"order" must be "cycle" or "random"');
    if (seed !== undefined && (typeof seed !== 'number' || !Number.isFinite(seed))) throw new Error('"seed" must be a number');
    const random = ids.length > 0 && order === 'random';
    const seedNum = random && typeof seed === 'number' ? Math.trunc(seed) : undefined;
    const next = ids.length
      ? { ...layer, sources: ids, sourceOrder: random ? 'random' as const : undefined, sourceSeed: seedNum }
      : { ...layer, sources: undefined, sourceOrder: undefined, sourceSeed: undefined };
    useEditorStore.getState().applyLayerEdits(ids.length ? 'Cloner sources' : 'Cloner single source', { update: [next] });
    const picks = ids.length
      ? Array.from({ length: Math.min(24, layer.renderCount) }, (_, i) => ids[pickSourceSlot(i, ids.length, random ? 'random' : 'cycle', seedNum)])
      : [];
    return { clonerId: layer.id, sources: ids, order: random ? 'random' : 'cycle', seed: seedNum ?? 0, instances: layer.renderCount, picks };
  },

  setClonerData: (layerId, data, bindings) => {
    const layer = requireLayer(layerId);
    if (layer.type !== 'cloner') throw new Error(`layer "${String(layerId)}" is a ${layer.type}, not a cloner`);
    if (!Array.isArray(data)) throw new Error('"data" must be an array of rows');
    const rows: Record<string, string | number>[] = [];
    for (const [i, row] of data.entries()) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error(`data[${i}] must be an object`);
      const clean: Record<string, string | number> = {};
      for (const [k, v] of Object.entries(row as Record<string, unknown>)) {
        if (typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v))) clean[k] = v;
        else throw new Error(`data[${i}].${k} must be a string or a number`);
      }
      rows.push(clean);
    }
    if (rows.length === 0) {
      useEditorStore.getState().applyLayerEdits('Cloner data unbound', { update: [{ ...layer, dataBinding: undefined }] });
      return { clonerId: layer.id, rows: 0, bindings: [], instances: layer.renderCount };
    }
    if (!Array.isArray(bindings) || bindings.length === 0) throw new Error('"bindings" must be a non-empty array of { propertyPath, dataKey }');
    const binds = bindings.map((b, i) => {
      const o = b as { propertyPath?: unknown; dataKey?: unknown } | null;
      if (!o || typeof o.propertyPath !== 'string' || !o.propertyPath || typeof o.dataKey !== 'string' || !o.dataKey) {
        throw new Error(`bindings[${i}] must be { propertyPath: string, dataKey: string }`);
      }
      return { propertyPath: o.propertyPath, dataKey: o.dataKey };
    });
    const ref = layer.sourceRef;
    const source = ref.type === 'layer' ? useEditorStore.getState().composition.layers.find((l) => l.id === ref.layerId) : undefined;
    if (source) {
      // Fail loudly on a path that does not exist on the source (the override step would silently skip it).
      for (const b of binds) {
        let cur: unknown = source;
        for (const key of b.propertyPath.split('.')) cur = cur !== null && typeof cur === 'object' ? (cur as Record<string, unknown>)[key] : undefined;
        if (cur === undefined) throw new Error(`"${b.propertyPath}" does not exist on the source layer "${source.name}" (${source.type}); read the paths with get_layer`);
      }
    }
    useEditorStore.getState().applyLayerEdits('Cloner data binding', { update: [{ ...layer, dataBinding: { data: rows, bindings: binds } }] });
    return { clonerId: layer.id, rows: rows.length, bindings: binds, instances: layer.renderCount };
  },

  // ----- B57 effects on text / shape layers (nested in a precomp) -----
  applyLayerEffects: (layerId, effects, mode) => {
    const layer = requireLayer(layerId);
    const route = layerEffectsRoute(layer.type);
    if (!route) throw new Error(`layer "${String(layerId)}" is a ${layer.type}: effects go on image, adjustment, precomp, text, shape, video or lottieIcon layers`);
    if (mode !== undefined && mode !== null && mode !== 'replace' && mode !== 'append') throw new Error('"mode" must be "replace" or "append"');
    const stack = parseAgentEffects(effects);
    const ed = useEditorStore.getState();
    let targetId = layer.id;
    if (route === 'wrap') {
      ed._setSelection({ selectedIds: [layer.id], activeId: layer.id, selectedKeyframes: [], selectedCurvePoints: [] });
      ed.precomposeSelection();
      const after = useEditorStore.getState();
      const pre = after.composition.layers.find((l) => l.id === after.selection.activeId);
      if (!pre || pre.type !== 'precomp') throw new Error('precompose failed: no precomp layer was created');
      targetId = pre.id;
    }
    const target = requireLayer(targetId);
    const existing = 'effects' in target && Array.isArray(target.effects) ? target.effects : [];
    const next = mode === 'append' ? [...existing, ...stack] : stack;
    useEditorStore.getState().setLayerEffects(targetId, next);
    return {
      layerId: targetId,
      wrapped: route === 'wrap',
      compositionId: target.type === 'precomp' ? target.compositionId : undefined,
      effects: next.map((e) => ({ effect: getEffectDefByType(e.type)?.id, type: e.type, params: e.params })),
    };
  },

  // ----- B101 shatter / card dance (core/destruction/shatter.ts): one modifier on the layer -----
  shatterLayer: (layerId, options) => {
    const layer = requireLayer(layerId);
    if (layer.type !== 'image' && layer.type !== 'video' && layer.type !== 'precomp' && layer.type !== 'text') {
      throw new Error(`layer "${String(layerId)}" is a ${layer.type}: shatter works on image, video, precomp and text layers (nest anything else in a precomp first: editor.precomposeSelection)`);
    }
    const ed = useEditorStore.getState();
    const current = (layer as { shatter?: LayerShatter }).shatter;
    if (options === null) {
      if (!current) return null;
      ed.setLayerShatter(layer.id, null);
      return null;
    }
    if (layer.is3D) throw new Error(`layer "${layer.name}" is a 3D layer: shatter breaks a flat (2D) layer; turn its 3D switch off or nest it in a precomp`);
    if ((layer as { cornerPin?: unknown }).cornerPin) throw new Error(`layer "${layer.name}" has a corner pin: shatter breaks the flat layer; nest it in a precomp and shatter the precomp`);
    const o = pbObject(options, 'options');
    const known = new Set(['startFrame', 'mode', 'pieces', 'seed', 'impact', 'impactComp', 'force', 'spin', 'gravity', 'radius', 'fadeFrames', 'cols', 'rows', 'order', 'direction', 'distance', 'tileFrames', 'stagger', 'enabled']);
    const unknown = Object.keys(o).filter((k) => !known.has(k));
    if (unknown.length) throw new Error(`unknown option(s) ${unknown.join(', ')}; options are ${[...known].join(', ')}`);
    if (o.startFrame === undefined && !current) throw new Error('"options.startFrame" is required (the comp frame of the impact, or of the first tile for mode "cards")');
    const startFrame = o.startFrame === undefined ? (current as LayerShatter).startFrame : pbNum(o.startFrame, 'options.startFrame');
    if (o.mode !== undefined && !SHATTER_MODES.includes(o.mode as LayerShatter['mode'])) throw new Error('"options.mode" must be "shatter" (Voronoi shards) or "cards" (a grid of tiles)');
    if (o.order !== undefined && !SHATTER_CARD_ORDERS.includes(o.order as LayerShatter['order'])) throw new Error(`"options.order" must be one of ${SHATTER_CARD_ORDERS.join(', ')}`);
    if (o.direction !== undefined && o.direction !== 'in' && o.direction !== 'out') throw new Error('"options.direction" must be "out" (fly apart) or "in" (fly in and assemble)');
    if (o.enabled !== undefined && typeof o.enabled !== 'boolean') throw new Error('"options.enabled" must be a boolean');
    const pair = (v: unknown, label: string): [number, number] => {
      if (!Array.isArray(v) || v.length !== 2 || v.some((n) => typeof n !== 'number' || !Number.isFinite(n))) throw new Error(`"${label}" must be [x, y] numbers`);
      return [v[0] as number, v[1] as number];
    };
    if (o.impact !== undefined && o.impactComp !== undefined) throw new Error('pass "options.impact" (layer box 0..1) OR "options.impactComp" (comp px), not both');
    const numKeys = ['pieces', 'seed', 'force', 'spin', 'gravity', 'radius', 'fadeFrames', 'cols', 'rows', 'distance', 'tileFrames', 'stagger'] as const;
    const patch: Partial<LayerShatter> = {};
    for (const k of numKeys) { const v = pbOptNum(o[k], `options.${k}`); if (v !== undefined) patch[k] = v; }
    // The layer's placement + box at the impact frame (resolved with the modifier off: the plain layer).
    const probe = { ...layer, visible: true, inPoint: Math.min(layer.inPoint, startFrame), outPoint: Math.max(layer.outPoint, startFrame + 1), shatter: undefined } as Layer;
    const comp = { ...ed.composition, layers: ed.composition.layers.map((l) => (l.id === layer.id ? probe : l)) };
    const rf = resolveFrame(comp, startFrame, { getComposition: ed.getComposition });
    const r = rf.layers.find((l) => l.id === layer.id);
    const glyph = r ? undefined : rf.layers.find((l) => l.id.startsWith(`${layer.id}#g`));
    const box = r?.image ? [r.image.sourceWidth, r.image.sourceHeight] : r?.video ? [r.video.sourceWidth, r.video.sourceHeight] : r?.precomp ? [r.precomp.width, r.precomp.height] : r?.text ? [r.text.measuredWidth, r.text.measuredHeight] : null;
    let world = r?.transform;
    let boxWH = box;
    if (!boxWH && glyph && layer.type === 'text') {
      // Per-glyph text (animators): the layer box from the plain text, placed by the layer's own transform.
      const plain = resolveFrame({ ...comp, layers: comp.layers.map((l) => (l.id === layer.id ? { ...probe, animators: [], typing: undefined, caret: undefined } as Layer : l)) }, startFrame, { getComposition: ed.getComposition }).layers.find((l) => l.id === layer.id);
      if (plain?.text) { boxWH = [plain.text.measuredWidth, plain.text.measuredHeight]; world = plain.transform; }
    }
    if (!boxWH || !world || !(boxWH[0] > 0 && boxWH[1] > 0)) throw new Error(`layer "${layer.name}" draws nothing at frame ${startFrame}`);
    if (o.impact !== undefined) { const [u, v] = pair(o.impact, 'options.impact'); patch.impactX = u; patch.impactY = v; }
    if (o.impactComp !== undefined) {
      const P = compToLayer(world, pair(o.impactComp, 'options.impactComp'));
      patch.impactX = P[0] / boxWH[0] + 0.5;
      patch.impactY = P[1] / boxWH[1] + 0.5;
    }
    const next = sanitizeShatter({
      ...(current ?? SHATTER_DEFAULTS),
      ...patch,
      ...(o.mode !== undefined ? { mode: o.mode } : {}),
      ...(o.order !== undefined ? { order: o.order } : {}),
      ...(o.direction !== undefined ? { direction: o.direction } : {}),
      enabled: o.enabled === undefined ? true : o.enabled,
      startFrame,
    });
    if (!next) throw new Error('invalid shatter options');
    const warnings: string[] = [];
    if (patch.pieces !== undefined && next.pieces !== patch.pieces) warnings.push(`pieces clamped to ${next.pieces} (2 .. 64)`);
    if ((patch.cols !== undefined || patch.rows !== undefined) && next.cols * next.rows < (patch.cols ?? next.cols) * (patch.rows ?? next.rows)) warnings.push(`grid clamped to ${next.cols} x ${next.rows} (at most 64 tiles)`);
    if (next.impactX < 0 || next.impactX > 1 || next.impactY < 0 || next.impactY > 1) warnings.push('the impact point lies outside the layer box (shards still fly away from it)');
    ed.setLayerShatter(layer.id, next);
    const stored = (useEditorStore.getState().composition.layers.find((l) => l.id === layer.id) as { shatter?: LayerShatter } | undefined)?.shatter ?? next;
    const impactComp = layerToComp(world, [(stored.impactX - 0.5) * boxWH[0], (stored.impactY - 0.5) * boxWH[1]]);
    return {
      shatter: stored,
      pieces: stored.mode === 'cards' ? stored.cols * stored.rows : shatterPieces(stored, boxWH[0], boxWH[1]).length,
      box: { width: boxWH[0], height: boxWH[1] },
      impact: { u: stored.impactX, v: stored.impactY, comp: [impactComp[0], impactComp[1]] },
      restFrame: stored.startFrame,
      ...(warnings.length ? { warnings } : {}),
    };
  },

  // ----- B91 shockwave ring (core/effects/impactEffects.ts): one effect + keyed radius / amplitude / lift -----
  shockwave: (layerId, options) => {
    const layer = requireLayer(layerId);
    if (layer.type !== 'adjustment' && layer.type !== 'image' && layer.type !== 'video' && layer.type !== 'precomp') {
      throw new Error(`layer "${String(layerId)}" is a ${layer.type}: a shockwave runs on an adjustment layer (the whole frame below it, recommended: editor.addAdjustmentLayer), or directly on an image, video or precomp layer`);
    }
    const o = options === undefined || options === null ? {} : pbObject(options, 'options');
    const known = new Set(['startFrame', 'durationFrames', 'centre', 'center', 'radius', 'width', 'amplitude', 'chroma', 'lift', 'ease', 'fade']);
    const unknown = Object.keys(o).filter((k) => !known.has(k));
    if (unknown.length) throw new Error(`unknown option(s) ${unknown.join(', ')}; options are ${[...known].join(', ')}`);
    const startFrame = pbNum(o.startFrame, 'options.startFrame');
    const durationFrames = pbNum(o.durationFrames, 'options.durationFrames');
    if (durationFrames <= 0) throw new Error('"options.durationFrames" must be > 0 (frames the ring takes to reach its radius)');
    const ed = useEditorStore.getState();
    const W = ed.composition.settings.width, H = ed.composition.settings.height;
    const centreRaw = o.centre ?? o.center;
    const centre = centreRaw === undefined || centreRaw === null ? [W / 2, H / 2] : centreRaw;
    if (!Array.isArray(centre) || centre.length !== 2 || centre.some((v) => typeof v !== 'number' || !Number.isFinite(v))) throw new Error('"options.centre" must be [x, y] in comp px');
    const radius = pbOptNum(o.radius, 'options.radius') ?? 0.75 * Math.max(W, H);
    const width = pbOptNum(o.width, 'options.width') ?? 0.06 * H;
    const amplitude = pbOptNum(o.amplitude, 'options.amplitude') ?? 0.03 * H;
    const chroma = pbOptNum(o.chroma, 'options.chroma') ?? SHOCKWAVE_DEFAULTS[5];
    const lift = pbOptNum(o.lift, 'options.lift') ?? 0;
    if (radius <= 0 || width <= 0) throw new Error('"options.radius" and "options.width" must be > 0 (comp px)');
    const ease = o.ease === undefined ? 'cubicOut' : o.ease;
    const easeErr = easeSpecError(ease);
    if (easeErr) throw new Error(`options.ease: ${easeErr}`);
    const fade = o.fade !== false;
    // The layer's drawn box at startFrame: the shockwave works in its texture UV (lengths in box heights).
    let boxW = W, boxH = H, centrePx: [number, number] = [centre[0] as number, centre[1] as number];
    if (layer.type !== 'adjustment') {
      const probe = { ...layer, visible: true, inPoint: Math.min(layer.inPoint, startFrame), outPoint: Math.max(layer.outPoint, startFrame + 1) } as Layer;
      const comp = { ...ed.composition, layers: ed.composition.layers.map((l) => (l.id === layer.id ? probe : l)) };
      const r = resolveFrame(comp, startFrame, { getComposition: ed.getComposition }).layers.find((l) => l.id === layer.id);
      const src = r?.image ? [r.image.sourceWidth, r.image.sourceHeight] : r?.video ? [r.video.sourceWidth, r.video.sourceHeight] : r?.precomp ? [r.precomp.width, r.precomp.height] : null;
      if (!r || !src) throw new Error(`layer "${layer.name}" draws nothing at frame ${startFrame}`);
      const t = r.transform;
      boxW = Math.abs(src[0] * t.scaleX); boxH = Math.abs(src[1] * t.scaleY);
      if (boxW < 1 || boxH < 1) throw new Error(`layer "${layer.name}" is scaled to nothing at frame ${startFrame}`);
      // Inverse of the image shader's placement (worldPos = R(rotation)(local - anchor) + anchor + position).
      const rot = -t.rotation * (Math.PI / 180);
      const rx = centrePx[0] - t.anchorX - t.positionX, ry = centrePx[1] - t.anchorY - t.positionY;
      const lx = rx * Math.cos(rot) - ry * Math.sin(rot) + t.anchorX, ly = rx * Math.sin(rot) + ry * Math.cos(rot) + t.anchorY;
      centrePx = [lx + boxW / 2, ly + boxH / 2];
    }
    const params = shockwaveParamsPx({ amplitudePx: amplitude, centrePx, radiusPx: 0, widthPx: width, chroma, lift }, boxW, boxH);
    const type = EFFECT_TYPE.shockwave;
    const endFrame = startFrame + durationFrames;
    // The ring starts at radius -width (entirely inside the centre: invisible, no pop) and grows to `radius`.
    const radiusKeys = buildKeyframesFromSpecs([{ frame: startFrame, value: -width / boxH, ease: ease as KeyframeEaseSpec }, { frame: endFrame, value: radius / boxH }], { expected: 'number' });
    const target = requireLayer(layer.id);
    const existing = 'effects' in target && Array.isArray(target.effects) ? target.effects.filter((e) => e.type !== type) : [];
    const anim = (target as { animProps?: LayerAnimProps }).animProps ?? {};
    const effectParams = { ...(anim.effectParams ?? {}) };
    for (let i = 0; i < 7; i++) delete effectParams[`${type}_${i}`];
    const track = (i: number, kfs: ReturnType<typeof buildKeyframesFromSpecs>) => { effectParams[`${type}_${i}`] = { id: uid(), name: `Effect ${type} param ${i}`, valueType: 'number', defaultValue: params[i], keyframes: kfs }; };
    track(3, radiusKeys);
    const keyPaths: Record<string, string> = { radius: `effect.${type}.3` };
    if (fade) {
      track(0, buildKeyframesFromSpecs([{ frame: startFrame, value: params[0], ease: 'quadIn' }, { frame: endFrame, value: 0 }], { expected: 'number' }));
      keyPaths.amplitude = `effect.${type}.0`;
      if (lift > 0) {
        track(6, buildKeyframesFromSpecs([{ frame: startFrame, value: lift, ease: 'quadIn' }, { frame: endFrame, value: 0 }], { expected: 'number' }));
        keyPaths.lift = `effect.${type}.6`;
      }
    }
    const next = { ...target, effects: [...existing, { type, enabled: true, params }], animProps: { ...anim, effectParams } } as Layer;
    useEditorStore.getState().applyLayerEdits('Shockwave', { update: [next] });
    return { layerId: layer.id, effectType: type, params, keyPaths, box: { width: boxW, height: boxH }, endFrame };
  },

  // ----- B61 liquid drip / melt (core/effects/liquidDrip.ts), through the B57 precomp wrap -----
  liquidDrip: (layerId, options) => {
    const layer = requireLayer(layerId);
    const route = layerEffectsRoute(layer.type);
    if (!route) throw new Error(`layer "${String(layerId)}" is a ${layer.type}: liquid drip goes on text, shape, image, video, lottieIcon or precomp layers`);
    const o = options === undefined || options === null ? {} : pbObject(options, 'options');
    const known = new Set(['length', 'startFrame', 'endFrame', 'ease', 'floorY', 'floor', 'spacing', 'sway', 'seed', 'flow', 'variance']);
    const unknown = Object.keys(o).filter((k) => !known.has(k));
    if (unknown.length) throw new Error(`unknown option(s) ${unknown.join(', ')}; options are ${[...known].join(', ')}`);
    const length = pbNum(o.length, 'options.length');
    if (length <= 0) throw new Error('"options.length" must be > 0 (drip length in comp px)');
    const startFrame = pbOptNum(o.startFrame, 'options.startFrame');
    const endFrame = pbOptNum(o.endFrame, 'options.endFrame');
    if ((startFrame === undefined) !== (endFrame === undefined)) throw new Error('give both "options.startFrame" and "options.endFrame" (the melt), or neither (a static drip)');
    if (startFrame !== undefined && endFrame !== undefined && endFrame <= startFrame) throw new Error('"options.endFrame" must be after "options.startFrame"');
    const ease = o.ease === undefined ? [0.376, 0.12, 0.234, 0.97] : o.ease;
    const easeErr = easeSpecError(ease);
    if (easeErr) throw new Error(`options.ease: ${easeErr}`);
    // Wrap first (text / shape / video / lottie go into a comp-sized precomp, B57) so the drip can run anywhere in the
    // frame (a video takes effects directly since B91, but its drips must still be able to leave the clip's box).
    const ed = useEditorStore.getState();
    let targetId = layer.id;
    if (route === 'wrap' || layer.type === 'video') {
      ed._setSelection({ selectedIds: [layer.id], activeId: layer.id, selectedKeyframes: [], selectedCurvePoints: [] });
      ed.precomposeSelection();
      const after = useEditorStore.getState();
      const pre = after.composition.layers.find((l) => l.id === after.selection.activeId);
      if (!pre || pre.type !== 'precomp') throw new Error('precompose failed: no precomp layer was created');
      targetId = pre.id;
    }
    const target = requireLayer(targetId);
    const st = useEditorStore.getState();
    const texH = target.type === 'precomp'
      ? (st.compositions[target.compositionId]?.settings.height ?? st.composition.settings.height)
      : st.composition.settings.height;
    const floorV = o.floor !== undefined && o.floor !== null ? pbNum(o.floor, 'options.floor')
      : o.floorY !== undefined && o.floorY !== null ? pbNum(o.floorY, 'options.floorY') / texH : 0;
    const params = [
      startFrame !== undefined ? 0 : length,
      floorV,
      pbOptNum(o.spacing, 'options.spacing') ?? LIQUID_DRIP_DEFAULTS[2],
      pbOptNum(o.sway, 'options.sway') ?? LIQUID_DRIP_DEFAULTS[3],
      pbOptNum(o.seed, 'options.seed') ?? LIQUID_DRIP_DEFAULTS[4],
      pbOptNum(o.flow, 'options.flow') ?? LIQUID_DRIP_DEFAULTS[5],
      pbOptNum(o.variance, 'options.variance') ?? LIQUID_DRIP_DEFAULTS[6],
    ];
    const type = EFFECT_TYPE.liquidDrip;
    const existing = 'effects' in target && Array.isArray(target.effects) ? target.effects.filter((e) => e.type !== type) : [];
    const effects = [...existing, { type, enabled: true, params }];
    let next = { ...target, effects } as Layer;
    let keys: { frame: number; value: number }[] = [];
    const anim = (target as { animProps?: LayerAnimProps }).animProps ?? {};
    const effectParams = { ...(anim.effectParams ?? {}) };
    delete effectParams[`${type}_0`];
    if (startFrame !== undefined && endFrame !== undefined) {
      const kfs = buildKeyframesFromSpecs([{ frame: startFrame, value: 0, ease: ease as KeyframeEaseSpec }, { frame: endFrame, value: length }], { expected: 'number' });
      effectParams[`${type}_0`] = { id: uid(), name: `Effect ${type} param 0`, valueType: 'number', defaultValue: 0, keyframes: kfs };
      keys = kfs.map((k) => ({ frame: k.frame, value: k.value as number }));
    }
    next = { ...next, animProps: { ...anim, effectParams } } as Layer;
    useEditorStore.getState().applyLayerEdits('Liquid drip', { update: [next] });
    return {
      layerId: targetId,
      wrapped: targetId !== layer.id,
      effectType: type,
      params,
      keyPath: `effect.${type}.0`,
      keys,
    };
  },

  // ----- B54 pixel-block dissolve / build-on (core/pixelBlocks.ts) + 8-bit sparkle -----
  pixelBlockReveal: (layerId, options) => {
    const layer = requireLayer(layerId);
    if (!(layer.type === 'shape' || layer.type === 'text' || layer.type === 'video' || layer.type === 'image' || layer.type === 'lottieIcon')) {
      throw new Error(`layer "${String(layerId)}" is a ${layer.type}: pixel blocks need a masked layer (shape, text, image, video, lottieIcon); nest it in a precomp first`);
    }
    const o = pbObject(options, 'options');
    const direction = o.direction;
    if (direction !== 'in' && direction !== 'out') throw new Error('"options.direction" must be "in" (build-on) or "out" (dissolve)');
    const comp = useEditorStore.getState().composition;
    const region = o.region === undefined || o.region === null
      ? { x: 0, y: 0, width: comp.settings.width, height: comp.settings.height }
      : pbRect(o.region, 'options.region');
    const order = o.order;
    if (order !== undefined && order !== null && !isPixelBlockOrder(order)) throw new Error('"options.order" must be "random", "directional" or "center"');
    const existing = layer.masks ?? [];
    if (existing.length > 6) throw new Error(`the layer already has ${existing.length} masks; a blocks mask needs 2 of the 8 mask slots`);
    const mask = buildPixelBlockMask({
      region, direction,
      startFrame: pbNum(o.startFrame, 'options.startFrame'),
      durationFrames: Math.max(1, pbNum(o.durationFrames, 'options.durationFrames')),
      blockSize: pbOptNum(o.blockSize, 'options.blockSize'),
      order: isPixelBlockOrder(order) ? order : undefined,
      angle: pbOptNum(o.angle, 'options.angle'),
      jitter: pbOptNum(o.jitter, 'options.jitter'),
      seed: pbOptNum(o.seed, 'options.seed'),
      stepFrames: pbOptNum(o.stepFrames, 'options.stepFrames'),
      name: typeof o.name === 'string' ? o.name : undefined,
    });
    const next = { ...layer, masks: [...existing, mask] } as Layer;
    useEditorStore.getState().applyLayerEdits(direction === 'in' ? 'Pixel-block build-on' : 'Pixel-block dissolve', { update: [next] });
    const b = mask.blocks;
    return {
      maskId: mask.id,
      maskIndex: existing.length,
      region: { x: mask.position.defaultValue, size: mask.size.defaultValue },
      blockSize: b?.size, order: b?.order, direction: b?.direction,
      keys: b?.progress.keyframes.map((k) => ({ frame: k.frame, value: k.value, interpolation: k.interpolation })),
    };
  },
  pixelSparkle: (options) => {
    const o = pbObject(options, 'options');
    const color = o.color;
    if (!(Array.isArray(color) && color.length === 4 && color.every((c) => typeof c === 'number' && Number.isFinite(c)))) throw new Error('"options.color" must be an RGBA colour [r, g, b, a] (0..1)');
    const built = buildPixelSparkle({
      box: pbRect(o.box, 'options.box'),
      color: [color[0], color[1], color[2], color[3]],
      startFrame: pbNum(o.startFrame, 'options.startFrame'),
      durationFrames: Math.max(1, pbNum(o.durationFrames, 'options.durationFrames')),
      count: pbOptNum(o.count, 'options.count'),
      blockSize: pbOptNum(o.blockSize, 'options.blockSize'),
      margin: pbOptNum(o.margin, 'options.margin'),
      stepFrames: pbOptNum(o.stepFrames, 'options.stepFrames'),
      density: pbOptNum(o.density, 'options.density'),
      wander: pbOptNum(o.wander, 'options.wander'),
      seed: pbOptNum(o.seed, 'options.seed'),
      name: typeof o.name === 'string' ? o.name : undefined,
    });
    if (built.plan.cells.length === 0) throw new Error('the sparkle ring has no cells: increase margin or blockSize');
    useEditorStore.getState().applyLayerEdits('8-bit sparkle', { add: [built.group, ...built.squares] });
    return { groupId: built.group.id, squareIds: built.squares.map((q) => q.id), cells: built.plan.cells.length, steps: built.plan.squares[0]?.length ?? 0 };
  },

  // ----- B35 typing caret on a text layer (core/textCaret.ts) -----
  setTextCaret: (layerId, caret) => {
    const layer = requireTextLayer(layerId);
    if (caret === null) {
      if (!layer.caret) return null;
      useEditorStore.getState().updateLayerProperty(layer.id, 'caret', { ...layer.caret, enabled: false });
      return { ...layer.caret, enabled: false };
    }
    if (caret !== undefined && (typeof caret !== 'object' || Array.isArray(caret))) throw new Error('"caret" must be an object (TextCaret fields) or null');
    const next = normalizeTextCaret({ ...(layer.caret ?? {}), enabled: true, ...(caret as Record<string, unknown> | undefined) });
    if (!next) throw new Error('invalid caret');
    useEditorStore.getState().updateLayerProperty(layer.id, 'caret', next);
    return next;
  },

  // ----- B82 per-character typing schedule + arrival colour (core/textTyping.ts) -----
  setTextTyping: (layerId, typing) => {
    const layer = requireTextLayer(layerId);
    if (typing === null) {
      if (!layer.typing) return { typing: null };
      useEditorStore.getState().applyLayerEdits('Remove typing', { update: [{ ...layer, typing: undefined }] });
      return { typing: null };
    }
    const o = pbObject(typing, 'typing');
    const t = pbTyping(o, ['arrivalColor', 'arrivalFrames', 'enabled']);
    const content = layer.content.spans.map((sp) => sp.text).join('');
    if (content.length === 0) throw new Error('the text layer is empty: set its text first (agent.setTextContent)');
    if (!t.frames && t.startFrame === undefined) throw new Error('"typing" needs "frames" (one absolute frame per character) or "startFrame" with "cps" / "durationFrames"');
    const ed = useEditorStore.getState();
    const frames = typingFrames({ count: content.length, startFrame: t.startFrame ?? 0, fps: ed.composition.settings.frameRate, cps: t.cps, durationFrames: t.durationFrames, frames: t.frames, ease: t.ease });
    const arrivalColor = pbColor(o.arrivalColor, 'typing.arrivalColor');
    const arrivalFrames = pbOptNum(o.arrivalFrames, 'typing.arrivalFrames');
    if (arrivalFrames !== undefined && !(arrivalFrames >= 0)) throw new Error('"typing.arrivalFrames" must be >= 0');
    const next = normalizeTextTyping({ enabled: o.enabled !== false, frames, ...(arrivalColor ? { arrivalColor, arrivalFrames: arrivalFrames ?? 4 } : {}) });
    if (!next) throw new Error('no usable typing frames');
    ed.applyLayerEdits('Text typing', { update: [{ ...layer, typing: next }] });
    return { typing: next, count: content.length, startFrame: frames[0], endFrame: frames[frames.length - 1] };
  },

  // ----- B82 typing prompt box (animation-templates/promptBox.ts): ONE undo step -----
  addPromptBox: async (x, y, width, height, radius, theme, fill, textColor, placeholderColor, placeholder, text, startFrame, endFrame, typing, caret, arrivalColor, arrivalFrames,
    autoGrow, buttons, sendFrame, flash, entrance, entranceFrames, mask, align, fontSize, fontFamily, fontWeight, name) => {
    const ed = useEditorStore.getState();
    const cs = ed.composition.settings;
    if (typeof text !== 'string') throw new Error('"text" must be a string (what gets typed)');
    if (text.length > 2000) throw new Error('"text" is longer than 2000 characters');
    if (theme !== undefined && theme !== null && theme !== 'light' && theme !== 'dark') throw new Error('"theme" must be "light" or "dark"');
    if (align !== undefined && align !== null && align !== 'left' && align !== 'center') throw new Error('"align" must be "left" or "center"');
    if (entrance !== undefined && entrance !== null && entrance !== 'none' && entrance !== 'pop' && entrance !== 'slideFromRight') throw new Error('"entrance" must be "none", "pop" or "slideFromRight"');
    const W = dkNum(width, 'width') ?? Math.round(cs.width * 0.5);
    if (!(W > 0)) throw new Error('"width" must be positive');
    const start = Math.round(dkNum(startFrame, 'startFrame') ?? 0);
    const end = Math.round(dkNum(endFrame, 'endFrame') ?? cs.durationFrames);
    if (!(end > start)) throw new Error('"endFrame" must be after "startFrame"');
    let caretSpec: PromptBoxSpec['caret'];
    if (caret === false) caretSpec = false;
    else if (caret !== undefined && caret !== null) {
      const c = pbObject(caret, 'caret');
      const known = new Set(['color', 'gradient', 'blink', 'shape', 'width', 'height', 'gap']);
      const unknown = Object.keys(c).filter((k) => !known.has(k));
      if (unknown.length) throw new Error(`unknown caret field(s): ${unknown.join(', ')} (accepted: ${[...known].join(', ')})`);
      if (c.shape !== undefined && c.shape !== 'bar' && c.shape !== 'block' && c.shape !== 'underline') throw new Error('"caret.shape" must be "bar", "block" or "underline"');
      if (c.blink !== undefined && typeof c.blink !== 'boolean' && (typeof c.blink !== 'number' || !(c.blink >= 0))) throw new Error('"caret.blink" must be a boolean or blink cycles per second (0 = solid)');
      let gradient: [Vec4, Vec4] | undefined;
      if (c.gradient !== undefined && c.gradient !== null) {
        if (!Array.isArray(c.gradient) || c.gradient.length !== 2) throw new Error('"caret.gradient" must be [topColour, bottomColour]');
        const top = pbColor(c.gradient[0], 'caret.gradient[0]'), bottom = pbColor(c.gradient[1], 'caret.gradient[1]');
        if (!top || !bottom) throw new Error('"caret.gradient" must be [topColour, bottomColour]');
        gradient = [top, bottom];
      }
      caretSpec = {
        color: pbColor(c.color, 'caret.color'), gradient, blink: c.blink as number | boolean | undefined, shape: c.shape as 'bar' | 'block' | 'underline' | undefined,
        width: dkNum(c.width, 'caret.width'), height: dkNum(c.height, 'caret.height'), gap: dkNum(c.gap, 'caret.gap'),
      };
    }
    let btns: PromptBoxSpec['buttons'];
    if (buttons !== undefined && buttons !== null) {
      const b = pbObject(buttons, 'buttons');
      if (b.row !== undefined && (!Array.isArray(b.row) || !b.row.every((s) => typeof s === 'string'))) throw new Error('"buttons.row" must be an array of chip labels, e.g. ["+", "Attach", "Themes"]');
      if (b.send !== undefined && typeof b.send !== 'boolean') throw new Error('"buttons.send" must be a boolean');
      btns = { send: b.send as boolean | undefined, row: b.row as string[] | undefined };
    }
    let flashSpec: PromptBoxSpec['flash'];
    if (flash === true) flashSpec = true;
    else if (flash !== undefined && flash !== null && flash !== false) {
      const fo = pbObject(flash, 'flash');
      if (fo.colors !== undefined && (!Array.isArray(fo.colors) || fo.colors.length < 2)) throw new Error('"flash.colors" must hold at least 2 colours');
      flashSpec = { colors: Array.isArray(fo.colors) ? fo.colors.map((c, i) => pbColor(c, `flash.colors[${i}]`) ?? [1, 1, 1, 1]) : undefined };
    }
    let grow: PromptBoxSpec['autoGrow'];
    if (autoGrow === true) grow = true;
    else if (autoGrow !== undefined && autoGrow !== null && autoGrow !== false) {
      const g = pbObject(autoGrow, 'autoGrow');
      grow = { maxWidth: dkNum(g.maxWidth, 'autoGrow.maxWidth') };
    }
    if (mask !== undefined && mask !== null && typeof mask !== 'boolean' && typeof mask !== 'string') throw new Error('"mask" must be true (asterisks) or the mask character');
    const fw = dkNum(fontWeight, 'fontWeight');
    const family = typeof fontFamily === 'string' && fontFamily.trim() ? fontFamily.trim() : 'Inter';
    const weight = (fw === undefined ? 400 : Math.min(900, Math.max(100, Math.round(fw / 100) * 100))) as FontWeight;
    // B52: measure in the real (lazy-loaded) faces.
    const loads = [ensureFontFace(family, weight, 'normal'), ensureFontFace(family, 500, 'normal')].filter((p): p is Promise<void> => !!p);
    await Promise.allSettled(loads);
    const arrivalFramesN = dkNum(arrivalFrames, 'arrivalFrames');
    if (arrivalFramesN !== undefined && !(arrivalFramesN >= 0)) throw new Error('"arrivalFrames" must be >= 0');
    const spec: PromptBoxSpec = {
      x: dkNum(x, 'x') ?? cs.width / 2, y: dkNum(y, 'y') ?? cs.height / 2, width: W,
      height: dkNum(height, 'height'), radius: dkNum(radius, 'radius'), theme: (theme ?? undefined) as PromptBoxSpec['theme'],
      fill: pbColor(fill, 'fill'), textColor: pbColor(textColor, 'textColor'), placeholderColor: pbColor(placeholderColor, 'placeholderColor'),
      placeholder: typeof placeholder === 'string' ? placeholder.slice(0, 200) : undefined, text,
      fontSize: dkNum(fontSize, 'fontSize'), fontFamily: family, fontWeight: weight,
      startFrame: start, endFrame: end, fps: cs.frameRate, typing: pbTyping(typing), caret: caretSpec,
      arrivalColor: pbColor(arrivalColor, 'arrivalColor'), arrivalFrames: arrivalFramesN, autoGrow: grow, buttons: btns,
      sendFrame: dkNum(sendFrame, 'sendFrame'), flash: flashSpec, entrance: (entrance ?? undefined) as PromptBoxSpec['entrance'],
      entranceFrames: dkNum(entranceFrames, 'entranceFrames'), mask: (mask ?? undefined) as boolean | string | undefined,
      align: (align ?? undefined) as PromptBoxSpec['align'], name: dkName(name),
    };
    const plan = planPromptBox(spec);
    const warnings = [...plan.warnings];
    if (plan.typing.frames.length && plan.typing.endFrame >= end) warnings.push(`typing ends at f${plan.typing.endFrame}, after the clip end f${end}: raise endFrame`);
    if (plan.sendFrame !== null && plan.sendFrame >= end) warnings.push(`sendFrame ${plan.sendFrame} is past the clip end f${end}`);
    commitDesignKit('Add prompt box', plan.layers);
    // Caret path: where the caret is (comp px) on each keystroke frame, resolved like the renderer.
    const after = useEditorStore.getState();
    const caretFrames = [...new Set([start, ...plan.typing.frames, plan.typing.endFrame + 1])].filter((f) => f >= start && f < end).slice(0, 240);
    const caretPath: { frame: number; x: number; y: number; left: number }[] = [];
    if (spec.caret !== false) {
      const r2 = (n: number): number => Math.round(n * 100) / 100;
      for (const f of caretFrames) {
        const st = resolveFrame(after.composition, f, { getComposition: after.getComposition }).layers.find((l) => l.id === `${plan.textId}#caret`);
        if (!st || !st.shape) continue;
        caretPath.push({ frame: f, x: r2(st.transform.positionX), y: r2(st.transform.positionY), left: r2(st.transform.positionX - (st.shape.width * st.transform.scaleX) / 2) });
      }
    }
    return {
      groupId: plan.groupId, boxId: plan.boxId, textId: plan.textId, placeholderId: plan.placeholderId, sendId: plan.sendId, sendArrowId: plan.sendArrowId,
      rowIds: plan.rowIds, flashId: plan.flashId, refillId: plan.refillId, content: plan.content, typing: plan.typing, box: plan.box,
      sendCenter: plan.sendCenter, sendFrame: plan.sendFrame, fontSize: plan.fontSize, caretPath,
      ...(warnings.length ? { warnings } : {}),
    };
  },
};

function resolveCallable(spec: AgentActionSpec): (...args: unknown[]) => unknown {
  switch (spec.store) {
    case 'editor': {
      const state = useEditorStore.getState();
      return (state[spec.method] as unknown as (...a: unknown[]) => unknown).bind(state);
    }
    case 'history': {
      const state = useHistoryStore.getState();
      return (state[spec.method] as unknown as (...a: unknown[]) => unknown).bind(state);
    }
    case 'agent':
      return HELPERS[spec.method];
  }
}

export async function runAgentAction(actionId: string, args?: unknown): Promise<AgentRunResult> {
  const spec = ACTIONS_BY_ID.get(actionId);
  if (!spec) return { ok: false, actionId, error: `"${actionId}" is not an allowed agent action${didYouMean(String(actionId), [...ACTIONS_BY_ID.keys()])} (see listFeatures().actions)` };
  try {
    const positional = normalizeArgs(spec, args);
    assertTargetLayerExists(spec, positional);
    const fn = resolveCallable(spec);
    const result = await fn(...positional);
    const ed = useEditorStore.getState();
    return {
      ok: true,
      actionId,
      result: result === undefined ? null : result,
      activeLayerId: ed.selection.activeId,
      undoDepth: useHistoryStore.getState().undoStack.length,
    };
  } catch (err) {
    return { ok: false, actionId, error: err instanceof Error ? err.message : String(err) };
  }
}

export function listAgentFeatures(): AgentManifest & { catalogs: AgentCatalogs } {
  const catalogs = buildAgentCatalogs();
  // B52: fonts imported into this browser (agent.importFont / Inspector) join the bundled families.
  const known = new Set(catalogs.fontFamilies.map((e) => e.id));
  const custom = [...new Set(useCustomFontStore.getState().fonts.map((f) => f.family))]
    .filter((f) => !known.has(f))
    .map((f) => ({ id: f, label: f, category: 'Custom', description: 'Imported font (agent.importFont / Inspector), stored in this browser.' }));
  return { ...buildAgentManifest(), catalogs: { ...catalogs, fontFamilies: [...catalogs.fontFamilies, ...custom] } };
}

async function readAgentExport(exportId: string, offset: number, length: number): Promise<AgentExportChunk> {
  const blob = finishedExports.get(exportId);
  if (!blob) throw new Error(`no finished export with id "${exportId}"`);
  const start = Math.max(0, Math.floor(offset));
  const end = Math.min(blob.size, start + Math.max(0, Math.floor(length)));
  const bytes = new Uint8Array(await blob.slice(start, end).arrayBuffer());
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { base64: btoa(binary), offset: start, length: bytes.length, total: blob.size };
}

/** Install `window.__ffxAgent` (idempotent). Called once from src/main.tsx. */
export function installAgentRuntime(): void {
  if (typeof window === 'undefined' || window.__ffxAgent) return;
  window.__ffxAgent = {
    version: `ffx-agent/${AGENT_MANIFEST_SCHEMA_VERSION}`,
    listFeatures: listAgentFeatures,
    getState: getAgentState,
    run: runAgentAction,
    readExport: readAgentExport,
    releaseExport: (exportId: string) => finishedExports.delete(exportId),
    writeUpload,
    discardUpload: (uploadId: string) => stagedUploads.delete(uploadId),
  };
}
