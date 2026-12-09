// Agent-mode feature manifest: a curated, machine-readable list of what FlashFX can do and HOW an
// automated agent (or a human following a script) does it. It is the single source of truth for
// both the static endpoint `public/agent/features.json` (written at build time by
// scripts/gen-agent-manifest.mjs) and the in-app `window.__ffxAgent` runtime (src/agent/runtime.ts),
// whose `run()` dispatches ONLY to the actions declared here.
//
// Pure data: no React / DOM / store VALUE imports (so the generator can bundle it in Node). The
// store imports below are `import type` only - erased at build time - and exist so `tsc` PROVES
// every `editor` / `history` method named here is a real function member of the live store. The
// verify:agent-manifest harness additionally checks parameter names/order against the store's
// declared signatures and that each method is implemented in the store body.
//
// Rules for editing: only list features that ship (reachable from src/main.tsx). Mark anything that
// needs WebGPU / a real browser to prove as 'browser-gated', anything incomplete as 'partial'.

import type { useEditorStore } from '../store/editor';
import type { useHistoryStore } from '../store/history';

/** Bumped when the manifest SHAPE changes (not when features are added). */
export const AGENT_MANIFEST_SCHEMA_VERSION = 1;

type FnKeys<S> = { [K in keyof S]-?: S[K] extends (...args: never[]) => unknown ? K : never }[keyof S] & string;

/** Every function member of the editor store (compile-time checked). */
export type EditorMethod = FnKeys<ReturnType<typeof useEditorStore.getState>>;
/** Every function member of the history store (compile-time checked). */
export type HistoryMethod = FnKeys<ReturnType<typeof useHistoryStore.getState>>;
/** Composite helpers implemented in src/agent/runtime.ts on top of real store actions. */
export type AgentHelperMethod =
  | 'applyTextAnimatorPreset'
  | 'applyTextDecode'
  | 'setTextContent'
  | 'setExpression'
  | 'removeExpression'
  | 'createProject'
  | 'listProjects'
  | 'openProject'
  | 'exportMp4'
  | 'getLayer'
  | 'measureText'
  | 'measureString'
  | 'placeText'
  | 'setTrimStartAngle'
  | 'renderFrame'
  | 'renderStrip'
  | 'configureParticles'
  | 'saveProject'
  | 'exportProject'
  | 'importProject'
  | 'importImage'
  | 'importMedia'
  | 'generateSound'
  | 'extractAudio'
  | 'createSilhouetteMatte'
  | 'setTimeRemap'
  | 'bakeFlowFrames'
  | 'trackPoint'
  | 'estimateDepth'
  | 'addDepthPlane'
  | 'importFont'
  | 'seek'
  | 'play'
  | 'pause'
  | 'addCursor'
  | 'setMotionPath'
  | 'bringToFront'
  | 'cursorMoveTo'
  | 'cursorClick'
  | 'cursorIcon'
  | 'setTextCaret'
  | 'pixelBlockReveal'
  | 'pixelSparkle'
  | 'applyLayerEffects'
  | 'liquidDrip'
  | 'shockwave'
  | 'shatterLayer'
  | 'setClonerSources'
  | 'setClonerData'
  | 'setTextCounter'
  | 'setTextStyleKeys'
  | 'setClipTiming'
  | 'addSelectionBox'
  | 'addAnchorSquares'
  | 'addReadout'
  | 'addGuideLabel'
  | 'addGuideLine'
  | 'addCardSwarm'
  | 'setTextTyping'
  | 'addPromptBox';

export type FeatureStatus = 'shipped' | 'browser-gated' | 'partial';

export type FeatureArea =
  | 'composition'
  | 'layers'
  | 'text'
  | 'shapes'
  | 'keyframes'
  | 'expressions'
  | 'cloner'
  | 'particles'
  | 'physics'
  | 'masks'
  | 'effects'
  | 'adjustment'
  | 'precomp'
  | 'camera-2.5d'
  | 'scene3d'
  | 'captions'
  | 'media'
  | 'audio'
  | 'export'
  | 'templates';

/** Live value lists the agent can enumerate (see src/agent/catalogs.ts). */
export type CatalogId =
  | 'animationPresets'
  | 'textAnimatorPresets'
  | 'particlePresets'
  | 'animationTemplates'
  | 'animationItems'
  | 'proceduralPresets'
  | 'vfxElements'
  | 'easings'
  | 'fontFamilies';

export interface AgentParam {
  name: string;
  /** TypeScript-ish type of the argument as the action receives it. */
  type: string;
  optional?: boolean;
  /** Closed set of allowed string values. */
  values?: readonly string[];
  /** Allowed values come from a live catalog. */
  catalog?: CatalogId;
  description?: string;
}

interface ActionBase {
  /** Stable id used by `window.__ffxAgent.run(id, args)`, e.g. "editor.addText". */
  id: string;
  description: string;
  params: readonly AgentParam[];
  /** True when the action pushes a normal history command (Ctrl+Z reverts it). */
  undoable: boolean;
  /** What run() returns in `result` (besides the generic activeLayerId). */
  returns?: string;
}

export type AgentActionSpec =
  | (ActionBase & { store: 'editor'; method: EditorMethod })
  | (ActionBase & { store: 'history'; method: HistoryMethod })
  | (ActionBase & { store: 'agent'; method: AgentHelperMethod });

export interface AgentFeature {
  id: string;
  area: FeatureArea;
  name: string;
  description: string;
  /** How a human does it in the UI (menu / panel path). */
  ui: string;
  /** Action ids (from AGENT_ACTIONS) that implement it. Empty = UI-only. */
  actions: readonly string[];
  status: FeatureStatus;
  notes?: string;
}

// ---------------------------------------------------------------------------------------------
// Shared value lists (mirrors of the core string unions; the harness re-checks the important ones)
// ---------------------------------------------------------------------------------------------

const SHAPE_TYPES = ['rectangle', 'circle', 'star', 'polygon'] as const;
const INTERPOLATION_TYPES = ['linear', 'bezier', 'hold', 'spring'] as const;
const SPLIT_MODES = ['character', 'word', 'line', 'paragraph'] as const;
const MODIFIER_TYPES = ['trim', 'offset', 'roughen', 'puckerBloat'] as const;
const BOOLEAN_OPS = ['union', 'intersection', 'difference', 'xor'] as const;
const MASK_TYPES = ['rectangle', 'ellipse', 'star', 'polygon'] as const;
const MASK_REVEALS = ['irisIn', 'wipeRight', 'wipeLeft', 'wipeDown', 'wipeUp'] as const;
const TRACK_MATTES = ['alpha', 'alphaInv', 'luma', 'lumaInv'] as const;
const BLEND_MODE_VALUES = ['normal', 'darken', 'multiply', 'colorBurn', 'lighten', 'screen', 'colorDodge', 'add', 'overlay', 'softLight', 'hardLight', 'difference', 'exclusion'] as const;
const EFFECTOR_TYPES = ['random', 'falloff', 'step', 'time', 'target'] as const;
const PHYSICS_ROLES = ['kinematic', 'dynamic', 'static', 'ghost'] as const;
const MOTION_PRINCIPLES = ['anticipation', 'follow-through', 'squash-stretch', 'stagger'] as const;
const LAYER_FX = ['shadow', 'glow', 'blur'] as const;
const CURSOR_ICONS = ['arrow', 'hand', 'ibeam', 'pen', 'crosshair', 'rotate', 'directSelect', 'resize'] as const;
/** Friendly paths of the animated overrides (core/animProps.ts ANIM_PROP_DEFS: kept in sync by verify:anim-props). */
export const ANIM_COLOR_PATHS = ['shape.fillColor', 'shape.strokeColor', 'text.color', 'text.strokeColor', 'glow.color', 'shadow.color'] as const;
// B91: + the radial / spin blur centre (comp UV) and the basic filters of image / video / adjustment layers.
export const ANIM_FX_PATHS = ['glow.intensity', 'glow.radius', 'glow.threshold', 'shadow.blurRadius', 'shadow.lightDistance', 'shadow.lightAngle', 'shadow.shadowScale', 'blur.radius', 'blur.strength', 'blur.angle', 'blur.centerX', 'blur.centerY', 'filters.brightness', 'filters.contrast', 'filters.saturation', 'filters.exposure', 'filters.gamma'] as const;

const KF_TARGETS: AgentParam = {
  name: 'targets',
  type: 'Array<{ propertyPath: string; frame: number }>',
  description: 'Keyframes to act on, addressed by property path + frame.',
};
const LAYER_ID: AgentParam = { name: 'layerId', type: 'string', description: 'Target layer id (see getState().layers).' };

// ---------------------------------------------------------------------------------------------
// Actions (the run() whitelist)
// ---------------------------------------------------------------------------------------------

export const AGENT_ACTIONS: readonly AgentActionSpec[] = [
  // ----- history -----
  { id: 'history.undo', store: 'history', method: 'undo', params: [], undoable: false, description: 'Undo the last undoable command.' },
  { id: 'history.redo', store: 'history', method: 'redo', params: [], undoable: false, description: 'Redo the last undone command.' },

  // ----- project / session -----
  { id: 'agent.createProject', store: 'agent', method: 'createProject', undoable: false,
    returns: '{ projectId, compositionId, width, height, fps, durationFrames }',
    description: 'Create a new local project and open it in the editor (like Dashboard > New Project). Saves and closes any open project first; skips the first-run onboarding.',
    params: [
      { name: 'name', type: 'string', optional: true },
      { name: 'format', type: 'string', optional: true, values: ['long', 'short'], description: 'long = 1920x1080 (default), short = 1080x1920.' },
      { name: 'frameRate', type: 'number', optional: true, description: 'Default 30.' },
      { name: 'durationFrames', type: 'number', optional: true, description: 'Default 150.' },
      { name: 'uiMode', type: 'string', optional: true, values: ['starter', 'pro'], description: 'Editor layout: Starter or Full (pro). Omit to keep the current one.' },
      { name: 'clipLength', type: 'string', optional: true, values: ['comp', 'default'], description: 'Length of every NEW layer for the rest of the session: comp = the whole composition, default = the UI 4 s clip. Omit to keep the current setting (starts as default).' },
    ] },
  { id: 'agent.listProjects', store: 'agent', method: 'listProjects', undoable: false,
    returns: '{ activeProjectId, projects: [{ id, name, width, height, fps, durationFrames, modifiedAt (ISO), starred }] } newest first',
    description: 'The local projects in this browser (the Dashboard list, Trash excluded), newest first, and which one is open. Use it to continue an earlier project with agent.openProject, e.g. after the tab was reloaded.',
    params: [{ name: 'limit', type: 'number', optional: true, description: 'Default 20, max 200.' }] },
  { id: 'agent.openProject', store: 'agent', method: 'openProject', undoable: false,
    returns: '{ projectId, name, compositionId, width, height, fps, durationFrames }',
    description: 'Open an existing local project by id (like clicking its card on the Dashboard). Saves and closes the open project first.',
    params: [{ name: 'projectId', type: 'string', description: 'An id from agent.listProjects.' }] },
  { id: 'editor.setDefaultClipLength', store: 'editor', method: 'setDefaultClipLength', undoable: false,
    returns: 'the mode now set',
    description: 'Length of NEW layers for the rest of the session: "comp" makes every new layer span the whole composition (no 4 s cut-off), "default" restores the UI 4-second clip. Existing layers are not changed. Not saved with the project.',
    params: [{ name: 'mode', type: 'string', values: ['comp', 'default'] }] },
  { id: 'agent.exportMp4', store: 'agent', method: 'exportMp4', undoable: false,
    returns: '{ exportId, bytes, mimeType, audioDropped }; read the file with __ffxAgent.readExport(exportId, offset, length)',
    description: 'Render the active composition to MP4 through the real exporter (WebGPU + WebCodecs, same path as File > Export Video). Defaults to the composition size and fps.',
    params: [
      { name: 'width', type: 'number', optional: true },
      { name: 'height', type: 'number', optional: true },
      { name: 'frameRate', type: 'number', optional: true },
      { name: 'bitrate', type: 'number', optional: true, description: 'Bits per second, default 8000000.' },
      { name: 'includeAudio', type: 'boolean', optional: true, description: 'Default true (only matters when the comp has audio).' },
    ] },

  { id: 'agent.getLayer', store: 'agent', method: 'getLayer', undoable: false,
    returns: 'the full layer object (deep copy): transform, content / shape, animators, masks, effects, keyframes',
    description: 'Read every field of one layer, so you can see the exact dot-paths updateLayerProperty / addKeyframe accept and verify what an action produced. Read-only.',
    params: [LAYER_ID] },
  { id: 'agent.measureText', store: 'agent', method: 'measureText', undoable: false,
    returns: '{ frame, center, box {width,height,left,top}, ink {width,height,left,right,top,bottom}, glyphInk {left,right,top,bottom,width,height,centerX,centerY}, baselines, lines, lineWidths, lineHeightPx, fontSize, scale, rotation }',
    description: 'Measure a text layer exactly as the renderer lays it out (comp px), so you can align other layers, size masks and cards, or left-align by centre. glyphInk = the TIGHT box of the drawn letters (cap / x-height, descenders, side bearings; includes the layer scale): use it to hug text with a pill, underline, highlight or mask. ink = the line box (widest line advance x line count; taller than the letters, unscaled). baselines = comp y of each line baseline. box = the drawn quad incl. padding. Rotation is not applied to the edges. Read-only.',
    params: [LAYER_ID, { name: 'frame', type: 'number', optional: true, description: 'Default: the playhead.' }] },
  { id: 'agent.placeText', store: 'agent', method: 'placeText', undoable: true,
    returns: '{ anchor, moved [dx,dy], position, keyframesShifted, inkTop, inkBottom, baselineY }',
    description: 'Move a text layer so its visible ink centre (default), its first-line baseline, or its line-box centre lands on (x, y) in comp px, measured in the real face after styling. createQuickText / addText put y on the line-box centre, so mixed-case words sit ~0.15 x size high: style the text first (font, size, weight), then call this. Keyframed position keeps its motion (every key shifts by the same delta). One undo step.',
    params: [LAYER_ID, { name: 'x', type: 'number', optional: true, description: 'Comp px; null / omitted keeps the current x.' },
      { name: 'y', type: 'number' },
      { name: 'anchor', type: 'string', values: ['inkCenter', 'baseline', 'box'], optional: true, description: 'Default inkCenter.' },
      { name: 'frame', type: 'number', optional: true, description: 'Frame to measure at (default: the playhead).' }] },
  { id: 'agent.setTrimStartAngle', store: 'agent', method: 'setTrimStartAngle', undoable: true,
    returns: '{ modifierIndex, angle, pathFraction, offset }',
    description: 'Make a trim-path draw-on start at a clock angle around the shape (0 = 12 o’clock, 90 = 3 o’clock, clockwise): sets the trim offset (shifting its keys) so start + offset lands where a ray from the shape centre at that angle meets the path. For progress rings: stroked circle > editor.convertShapeToPath > addShapeModifier trim > this > keyframe modifiers.N.end 0 -> 1. One undo step.',
    params: [LAYER_ID, { name: 'angle', type: 'number', description: 'Degrees, 0 = 12 o’clock, clockwise.' },
      { name: 'modifierIndex', type: 'number', optional: true, description: 'Default: the first trim modifier.' }] },
  { id: 'agent.renderFrame', store: 'agent', method: 'renderFrame', undoable: false,
    returns: '{ exportId, bytes, frame, width, height, mimeType: "image/png" }; read the PNG with __ffxAgent.readExport(exportId, offset, length)',
    description: 'Render ONE frame of the active composition at full resolution through an offscreen WebGPU renderer, exactly like the MP4 exporter (export-quality motion blur, full-resolution video, no UI overlays, not the scaled preview), as a PNG. For pixel-true checks and side-by-sides with reference frames. Default size = the composition; pass width or height alone to keep the aspect.',
    params: [{ name: 'frame', type: 'number', optional: true, description: 'Default: the playhead.' }, { name: 'width', type: 'number', optional: true }, { name: 'height', type: 'number', optional: true }] },
  { id: 'agent.renderStrip', store: 'agent', method: 'renderStrip', undoable: false,
    returns: '{ exportId, bytes, frames, columns, tileWidth, tileHeight, width, height, mimeType: "image/png" }',
    description: 'Render several frames (the exporter path, like renderFrame) into one labelled contact sheet PNG: a quick way to check a whole move (entrance, rest, exit) in one image.',
    params: [{ name: 'frames', type: 'number[]', description: 'Up to 64 frame numbers.' }, { name: 'columns', type: 'number', optional: true, description: 'Default min(4, frames).' },
      { name: 'tileWidth', type: 'number', optional: true, description: 'Width of each tile in px (default min(480, comp width)).' },
      { name: 'labels', type: 'boolean', optional: true, description: 'Draw the frame number on each tile (default true).' }] },
  { id: 'agent.measureString', store: 'agent', method: 'measureString', undoable: false,
    returns: '{ width, height, lines, lineWidths, lineHeightPx, box {width, height}, fontFamily, fontSize }',
    description: 'Measure a string in a font WITHOUT creating a layer (same layout code as the renderer, comp px), e.g. to size a pill or a caret before building it. letterSpacing / lineHeight use the same units as the text layer animOverrides. Read-only.',
    params: [{ name: 'text', type: 'string' }, { name: 'fontFamily', type: 'string', optional: true, description: 'Default Inter.' },
      { name: 'fontSize', type: 'number', optional: true, description: 'px, default 48.' }, { name: 'fontWeight', type: 'number', optional: true },
      { name: 'fontStyle', type: 'string', optional: true, values: ['normal', 'italic'] }, { name: 'letterSpacing', type: 'number', optional: true },
      { name: 'lineHeight', type: 'number', optional: true, description: 'Multiplier, default 1.2.' }] },
  { id: 'agent.saveProject', store: 'agent', method: 'saveProject', undoable: false,
    returns: '{ projectId, compositions }',
    description: 'Save the open project (every composition) to local storage now (like File > Save, Ctrl+S). The app also autosaves.',
    params: [] },
  { id: 'agent.exportProject', store: 'agent', method: 'exportProject', undoable: false,
    returns: '{ exportId, bytes, fileName, projectId, mimeType }; read the file with __ffxAgent.readExport(exportId, offset, length)',
    description: 'Save, then bundle the open project as an editable .ffx file (every composition + imported media + preview), the same bundle as File > Download Project (.ffx). Re-open it with agent.importProject or File > Import Project.',
    params: [] },
  { id: 'agent.importProject', store: 'agent', method: 'importProject', undoable: false,
    returns: '{ projectId, name, compositionId, layers, width, height }',
    description: 'Import a .ffx project (base64 of the file bytes) as a new local project and open it in the editor (like File > Import Project). Saves and closes any open project first.',
    params: [
      { name: 'data', type: 'string', description: 'Base64 of the .ffx file (a data: URL is accepted too).' },
      { name: 'fileName', type: 'string', optional: true },
    ] },
  { id: 'agent.importImage', store: 'agent', method: 'importImage', undoable: false,
    returns: '{ assetId, width, height, name }; place it with editor.addImageFromAsset(assetId, x, y)',
    description: 'Import an image (base64 bytes: PNG, JPEG, WebP, GIF or SVG) into the open project media pool. SVG is rasterized to a PNG whose longest side is rasterSize px (default 1024).',
    params: [
      { name: 'data', type: 'string', description: 'Base64 of the image file (a data: URL is accepted too).' },
      { name: 'fileName', type: 'string', description: 'Used for the asset name and, without mimeType, to infer the type from the extension.' },
      { name: 'mimeType', type: 'string', optional: true },
      { name: 'rasterSize', type: 'number', optional: true, description: 'SVG only: longest side of the rasterized PNG in px (default 1024, max 8192).' },
    ] },
  { id: 'agent.importMedia', store: 'agent', method: 'importMedia', undoable: false,
    returns: '{ kind: "video" | "audio" | "image", assetId, name, ... } (video: width, height, duration s, frameRate, hasAudio, codec, compFrames; audio: duration, sampleRate, channels, compFrames; image: width, height). Place it with editor.addVideoFromAsset / editor.addAudioFromAsset / editor.addImageFromAsset',
    description: 'Import a video (MP4, MOV, WebM, MKV), audio (MP3, WAV, M4A, AAC, OGG, FLAC) or image file into the open project media pool, headless (the same import the Media Pool uses; persisted with the project and carried by export_project). The type comes from mimeType or the file extension. Large files: stage the bytes in order with __ffxAgent.writeUpload(uploadId, offset, base64) and pass uploadId (the MCP import_media tool does this for you); small files can pass data inline.',
    params: [
      { name: 'data', type: 'string', optional: true, description: 'Base64 of the whole file (omit when passing uploadId).' },
      { name: 'fileName', type: 'string', description: 'Asset name; its extension tells the media type when mimeType is omitted.' },
      { name: 'mimeType', type: 'string', optional: true },
      { name: 'uploadId', type: 'string', optional: true, description: 'Id of an upload staged with __ffxAgent.writeUpload (consumed by the import).' },
      { name: 'rasterSize', type: 'number', optional: true, description: 'SVG only: longest side of the rasterized PNG in px (default 1024).' },
    ] },
  { id: 'agent.importFont', store: 'agent', method: 'importFont', undoable: false,
    returns: '{ id, family, fileName, weight, style, format, persisted, use }; put `family` in "content.spans.0.style.fontFamily" (or editor.styleTextWord / agent.measureString)',
    description: 'Import a font file (base64 bytes: WOFF2, WOFF, TTF or OTF) into the browser font library, like Inspector > Font > Import: stored in IndexedDB (every project in this browser, survives reloads) and registered with the browser, so text set in the returned family renders in it (preview, renderFrame, MP4). Import several files under one family with their weight / style to get a real Bold / Italic. Bundled families are listed in listFeatures().catalogs.fontFamilies.',
    params: [
      { name: 'data', type: 'string', description: 'Base64 of the font file (a data: URL is accepted too). Max 20 MB.' },
      { name: 'fileName', type: 'string', description: 'Used for the family name when the font has no readable name table (always the case for WOFF2) and no family is given.' },
      { name: 'family', type: 'string', optional: true, description: 'Family name to register it under (recommended for WOFF2).' },
      { name: 'weight', type: 'number', optional: true, description: 'Weight descriptor 1..1000 (default: read from the font when it is TTF / OTF / WOFF, else any weight resolves to it).' },
      { name: 'style', type: 'string', optional: true, values: ['normal', 'italic'], description: 'Default: read from the font when possible.' },
    ] },

  // ----- composition / playback -----
  { id: 'editor.setCompositionSetting', store: 'editor', method: 'setCompositionSetting', undoable: true,
    description: 'Change a numeric composition setting.',
    params: [{ name: 'key', type: 'string', values: ['width', 'height', 'frameRate', 'durationFrames', 'minimumDurationFrames', 'shutterAngle', 'shutterPhase', 'motionBlurSamples'] }, { name: 'value', type: 'number' }] },
  { id: 'editor.setCompositionSize', store: 'editor', method: 'setCompositionSize', undoable: true,
    description: 'Resize the frame (e.g. 1920x1080) and reflow top-level layers by their constraints.',
    params: [{ name: 'width', type: 'number' }, { name: 'height', type: 'number' }] },
  // The playhead is owned by the timeline store's playbackController (the editor store's
  // setCurrentFrame / setPlaying only set fields the preview does not follow, so they are not listed).
  { id: 'agent.seek', store: 'agent', method: 'seek', undoable: false, returns: 'the clamped current frame',
    description: 'Move the playhead and render that frame (same as dragging the timeline playhead).', params: [{ name: 'frame', type: 'number' }] },
  { id: 'agent.play', store: 'agent', method: 'play', undoable: false, returns: 'isPlaying',
    description: 'Start preview playback (Space).', params: [] },
  { id: 'agent.pause', store: 'agent', method: 'pause', undoable: false, returns: 'the current frame',
    description: 'Pause preview playback.', params: [] },
  { id: 'editor.addBackgroundLayer', store: 'editor', method: 'addBackgroundLayer', undoable: true, params: [], returns: 'the new background layer id (null when the stack already has 10)',
    description: 'Add a solid/gradient background layer to the composition background stack.' },
  { id: 'editor.updateBackgroundLayer', store: 'editor', method: 'updateBackgroundLayer', undoable: true,
    description: 'Patch a background layer (see BackgroundLayer in src/core/types.ts).',
    params: [{ name: 'id', type: 'string' }, { name: 'updates', type: 'Partial<BackgroundLayer>' }] },
  { id: 'editor.addMarker', store: 'editor', method: 'addMarker', undoable: true,
    description: 'Add a timeline marker.',
    params: [{ name: 'frame', type: 'number' }, { name: 'opts', type: '{ name?: string; color?: string; endFrame?: number }', optional: true }] },
  { id: 'editor.createScene', store: 'editor', method: 'createScene', undoable: true,
    description: 'Create a new scene (top-level composition).', params: [{ name: 'name', type: 'string', optional: true }] },
  { id: 'editor.switchScene', store: 'editor', method: 'switchScene', undoable: false,
    description: 'Switch the active scene.', params: [{ name: 'id', type: 'string' }] },

  // ----- generic layer ops -----
  { id: 'editor.selectLayer', store: 'editor', method: 'selectLayer', undoable: false,
    description: 'Select a layer (null clears).',
    params: [{ name: 'id', type: 'string | null' }, { name: 'additive', type: 'boolean', optional: true }, { name: 'source', type: 'string', optional: true, values: ['canvas', 'timeline'] }] },
  { id: 'editor.selectAllLayers', store: 'editor', method: 'selectAllLayers', undoable: false, params: [], description: 'Select every layer.' },
  { id: 'editor.deselectAll', store: 'editor', method: 'deselectAll', undoable: false, params: [], description: 'Clear the selection.' },
  { id: 'editor.updateLayerProperty', store: 'editor', method: 'updateLayerProperty', undoable: true,
    description: 'Set any layer field by dot-path (arrays by index). For an animatable property set "<path>.defaultValue" (its un-keyframed value). Colours are RGBA 0..1. Examples: "transform.position.defaultValue" -> [960,540]; "transform.opacity.defaultValue" -> 0.5; "content.spans.0.style.fontSize" -> 120; "content.spans.0.style.color" -> [1,0.8,0.2,1]; "shape.fillColor" -> [1,0,0,1]. For the blend mode use editor.setBlendMode (only normal / add / screen / multiply render).',
    params: [LAYER_ID, { name: 'path', type: 'string' }, { name: 'value', type: 'unknown' }] },
  { id: 'editor.renameLayer', store: 'editor', method: 'renameLayer', undoable: true,
    description: 'Rename a layer.', params: [{ name: 'id', type: 'string' }, { name: 'name', type: 'string' }] },
  { id: 'editor.removeLayer', store: 'editor', method: 'removeLayer', undoable: true,
    description: 'Delete one layer.', params: [{ name: 'id', type: 'string' }] },
  { id: 'editor.removeLayers', store: 'editor', method: 'removeLayers', undoable: true,
    description: 'Delete several layers in one undo step.', params: [{ name: 'ids', type: 'string[]' }] },
  { id: 'editor.duplicateSelection', store: 'editor', method: 'duplicateSelection', undoable: true, params: [],
    description: 'Duplicate the selected layers.' },
  { id: 'editor.createGroup', store: 'editor', method: 'createGroup', undoable: true, params: [],
    description: 'Group the selected layers (needs 2+ selected).' },
  { id: 'editor.ungroupSelection', store: 'editor', method: 'ungroupSelection', undoable: true, params: [],
    description: 'Ungroup the selected group.' },
  { id: 'editor.setLayerParent', store: 'editor', method: 'setLayerParent', undoable: true,
    description: 'Parent a layer to another (null unparents); the child inherits the parent transform.',
    params: [{ name: 'childId', type: 'string' }, { name: 'parentId', type: 'string | null' }] },
  { id: 'editor.setLayerAnchor', store: 'editor', method: 'setLayerAnchor', undoable: true,
    description: 'Move the pivot (anchor point) without moving the layer on screen.',
    params: [{ name: 'id', type: 'string' }, { name: 'anchor', type: '[number, number]' }, { name: 'frame', type: 'number' }] },
  { id: 'editor.reorderLayers', store: 'editor', method: 'reorderLayers', undoable: true,
    description: 'Move layers to an index of the layer LIST (getState().layers order). This does not change what draws on top: the render stack follows the timeline tracks. To put layers on top of everything use agent.bringToFront.',
    params: [{ name: 'sourceIds', type: 'string[]' }, { name: 'targetIndex', type: 'number' }] },
  { id: 'editor.moveClipInTime', store: 'editor', method: 'moveClipInTime', undoable: true,
    description: 'Slide a clip so it starts at a new frame (its length is kept; keyframes stay where they are: use agent.setClipTiming to move them with the clip). Exact by default, also for video on a magnetic track: the track turns absolute, and if the new range overlaps another clip on that track the clip moves to a new track directly above.',
    params: [LAYER_ID, { name: 'newInPoint', type: 'number' },
      { name: 'placement', type: 'string', values: ['exact', 'timeline'], optional: true, description: '"timeline" = the timeline drag rules instead: a magnetic track re-packs by order, an overlap refuses the move.' }] },
  { id: 'agent.setClipTiming', store: 'agent', method: 'setClipTiming', undoable: true,
    returns: '{ layerId, inPoint, outPoint, durationFrames, trackId, sourceStart?, sourceEnd?, sourceDuration?, startOffset?, speed?, reversed?, keyframesShiftedBy?, trackNowAbsolute?, movedToNewTrack?, restacked?, warnings? }',
    description: 'Clip timing in one undo step (B65): where a clip starts and ends on the timeline, which part of its source it plays, its speed and direction. Works on any layer (in / out); sourceStart / sourceEnd on video and audio; speed / reversed on video. Unset fields keep their value; a speed change alone keeps the source range (the clip gets shorter or longer). Placement is exact: a magnetic video track turns absolute (nothing else moves), so the clip stays put through later imports, edits and a reload; an overlap on the same track moves the clip to a new track directly above. A JUMP (the new range does not overlap the old one, e.g. a clip imported at frame 0 and timed to frame 478) re-drops the clip on top of every layer visible in its new range (restacked: true), so it never hides under a ground built later (B84); a trim or nudge keeps the track. When the start moves, the layer\'s keyframes move with it (moveKeyframes: false keeps them).',
    params: [LAYER_ID, { name: 'timing', type: '{ startFrame?: number; endFrame?: number; durationFrames?: number; sourceStart?: number; sourceEnd?: number; speed?: number; reversed?: boolean; moveKeyframes?: boolean }',
      description: 'Frames are comp frames (endFrame exclusive); sourceStart / sourceEnd are seconds of the source file. Pass at most one of endFrame / durationFrames / sourceEnd. speed 0.01-100 (2 = twice as fast).' }] },
  { id: 'editor.setTrackCompressed', store: 'editor', method: 'setTrackCompressed', undoable: true,
    description: 'Turn a track\'s magnetism on or off. Magnetic (compressed) tracks pack their clips gaplessly from frame 0 in clip order; video tracks are magnetic by default. Off = every clip keeps its own frames (nothing moves when you turn it off). getState().tracks[].magnetic shows it.',
    params: [{ name: 'trackId', type: 'string', description: 'Track id (getState().tracks or a layer\'s trackId).' }, { name: 'compressed', type: 'boolean' }] },
  { id: 'editor.trimSplit', store: 'editor', method: 'trimSplit', undoable: true,
    description: 'Split a clip at the playhead.', params: [{ name: 'layerId', type: 'string', optional: true }] },

  // ----- text -----
  { id: 'editor.addText', store: 'editor', method: 'addText', undoable: true, returns: 'new layer id (activeLayerId)',
    description: 'Add a centred text layer.', params: [{ name: 'content', type: 'string', optional: true }] },
  { id: 'editor.createQuickText', store: 'editor', method: 'createQuickText', undoable: true, returns: 'new layer id',
    description: 'Add committed point text at a position (comp px).',
    params: [{ name: 'x', type: 'number' }, { name: 'y', type: 'number' }, { name: 'text', type: 'string' }] },
  { id: 'agent.setTextContent', store: 'agent', method: 'setTextContent', undoable: true,
    description: 'Replace the text of a text layer (keeps the first span style). Undoable via updateLayerProperty.',
    params: [LAYER_ID, { name: 'text', type: 'string' }] },
  { id: 'agent.applyTextAnimatorPreset', store: 'agent', method: 'applyTextAnimatorPreset', undoable: true,
    description: 'Add a per-character/word/line text animator (range selector) preset, keyframed over [startFrame, startFrame+durationFrames]. Undoable via updateLayerProperty("animators").',
    params: [LAYER_ID, { name: 'presetId', type: 'string', catalog: 'textAnimatorPresets' }, { name: 'startFrame', type: 'number', optional: true }, { name: 'durationFrames', type: 'number', optional: true }, { name: 'replace', type: 'boolean', optional: true, description: 'true = replace existing animators instead of appending.' }] },
  { id: 'agent.applyTextDecode', store: 'agent', method: 'applyTextDecode', undoable: true,
    description: 'Scramble/decode reveal (hacker text) over [startFrame, startFrame+durationFrames].',
    params: [LAYER_ID, { name: 'startFrame', type: 'number', optional: true }, { name: 'durationFrames', type: 'number', optional: true }] },
  { id: 'agent.setTextCounter', store: 'agent', method: 'setTextCounter', undoable: true,
    returns: '{ counter, sampleText: { start, middle, end } }',
    description: 'Styled number counter (B75): one span of a text layer counts from `from` to `to` over [startFrame, endFrame] on an ease, formatted with separators / decimals / compact units (10K, 1.2M) and a prefix / suffix. The span keeps its own font, weight, italic and colour; put a differently styled prefix or suffix in the neighbouring spans (editor.styleTextRange). Frame-pure. null removes it. One undo step.',
    params: [LAYER_ID, { name: 'counter', type: '{ from: number; to: number; startFrame: number; endFrame: number; decimals?: number; separator?: string; decimalMark?: "." | ","; compact?: boolean; compactDecimals?: number; compactUpper?: boolean; prefix?: string; suffix?: string; ease?: string | [x1, y1, x2, y2]; stepFrames?: number; spanIndex?: number } | null',
      description: 'Defaults: separator ",", decimals 0, ease "cubicOut" (names from core/easings.ts: expoOut, quartOut, backOut...), compactDecimals 1, spanIndex 0.' }] },
  { id: 'agent.setTextStyleKeys', store: 'agent', method: 'setTextStyleKeys', undoable: true,
    returns: '{ styleKeys: { keys: [{ frame, fontFamily, fontWeight, fontStyle }], spanIndex? } | null }',
    description: 'Hold keyframes on a text layer\'s face (B77): at each key frame the font family / weight / italic switches (no in-between) and the layout re-flows (a word cycling through typefaces). Each key may set any of the three; missing ones carry over from the previous face. Before the first key the stored style shows. Faces load like any other (bundled or import_font). null removes them. One undo step.',
    params: [LAYER_ID, { name: 'keys', type: '{ frame: number; fontFamily?: string; fontWeight?: number; fontStyle?: "normal" | "italic" }[] | null' },
      { name: 'spanIndex', type: 'number', optional: true, description: 'Only this span switches (default: every span).' }] },
  { id: 'agent.setTextCaret', store: 'agent', method: 'setTextCaret', undoable: true,
    returns: 'the caret now on the layer (TextCaret), or null',
    description: 'Typing caret (B35): a bar, block or underline drawn right after the last revealed glyph, so it rides a type-on (agent.applyTextAnimatorPreset "type-on") frame by frame. Fields merge into the current caret; null turns it off. Solid while typing, blinking before / after (blinkRate cycles per second, 0 = solid). Single-line text. One undo step (updateLayerProperty "caret"; tweak one field later with "caret.<field>").',
    params: [LAYER_ID, { name: 'caret', type: '{ style?: "bar" | "block" | "underline"; color?: [r, g, b, a]; gradient?: [[r, g, b, a], [r, g, b, a]]; width?: number; height?: number; gap?: number; offsetY?: number; radius?: number; blinkRate?: number; solidWhileTyping?: boolean; startFrame?: number; endFrame?: number } | null', optional: true,
      description: 'Defaults: style bar, colour = text colour, bar 6% / block 55% of the font size wide, height = font size, blinkRate 1. B82 gradient: [top, bottom] colours of a vertical gradient caret (r10 blue -> pink: [[0.38, 0.46, 0.81, 1], [0.91, 0.35, 0.63, 1]]).' }] },
  { id: 'agent.setTextTyping', store: 'agent', method: 'setTextTyping', undoable: true,
    returns: '{ typing: { enabled, frames, arrivalColor?, arrivalFrames? }, count, startFrame, endFrame } or { typing: null }',
    description: 'Per-character typing schedule on a text layer (B82): character i (spaces included) appears on frames[i], so a type-on can follow ANY timing: an even rate (startFrame + cps or durationFrames), an EASED typing rate (ease: slow start, fast middle, like r10 S4 easeInOutCubic) or explicit measured keystrokes (frames: one absolute frame per character, r06 human rhythm). Optional arrivalColor: each new character is drawn in that colour on its arrival frame and mixes to the text colour over arrivalFrames (default 4; r10 S11 pink -> white). The B35 caret (agent.setTextCaret) rides the head exactly; on a reflowHidden centred layer the line grows both ways and the caret follows. Frame-pure, persisted, editable later with updateLayerProperty "typing.frames" / "typing.arrivalColor". Use it INSTEAD of a type-on animator (they stack: an animator still hides glyphs). null removes it. One undo step.',
    params: [LAYER_ID, { name: 'typing', type: '{ startFrame?: number; cps?: number; durationFrames?: number; frames?: number[]; ease?: string | [x1, y1, x2, y2]; arrivalColor?: [r, g, b, a] | "#rrggbb"; arrivalFrames?: number; enabled?: boolean } | null',
      description: 'frames wins over startFrame + durationFrames (first char on startFrame, last on startFrame + durationFrames - 1), which wins over cps (default 24 chars / s). ease = any easing name or cubic-bezier quad, applied to the typing rate.' }] },
  { id: 'editor.styleTextRange', store: 'editor', method: 'styleTextRange', undoable: true,
    description: 'Mixed styles: give characters [start, end) of a text layer their own face / weight / italic / colour (raw-text indices).',
    params: [LAYER_ID, { name: 'start', type: 'number' }, { name: 'end', type: 'number' },
      { name: 'style', type: '{ fontFamily?: string; fontWeight?: number; fontStyle?: "normal" | "italic"; color?: [r, g, b, a] (0..1); fill?: TextGradientFill }' }] },
  { id: 'editor.styleTextWord', store: 'editor', method: 'styleTextWord', undoable: true,
    description: 'Mixed styles: restyle the Nth whitespace-delimited word (0-based), e.g. an italic-serif accent word. exclusive=true resets every other word first.',
    params: [LAYER_ID, { name: 'wordIndex', type: 'number' },
      { name: 'style', type: '{ fontFamily?: string; fontWeight?: number; fontStyle?: "normal" | "italic"; color?: [r, g, b, a] (0..1); fill?: TextGradientFill }' },
      { name: 'exclusive', type: 'boolean', optional: true }] },
  { id: 'editor.clearTextStyles', store: 'editor', method: 'clearTextStyles', undoable: true,
    description: 'Mixed styles: reset the whole text to its first span style.', params: [LAYER_ID] },
  { id: 'editor.explodeTextLayer', store: 'editor', method: 'explodeTextLayer', undoable: true,
    description: 'Split a text layer into separate layers per character/word/line with a time stagger.',
    params: [LAYER_ID, { name: 'splitMode', type: 'string', values: SPLIT_MODES }, { name: 'staggerFrames', type: 'number' }] },
  { id: 'editor.outlineTextLayer', store: 'editor', method: 'outlineTextLayer', undoable: true,
    description: 'Convert text to editable vector paths.', params: [LAYER_ID] },

  // ----- shapes -----
  { id: 'editor.addRectangle', store: 'editor', method: 'addRectangle', undoable: true, params: [], returns: 'new layer id (activeLayerId)', description: 'Add a rectangle.' },
  { id: 'editor.addCircle', store: 'editor', method: 'addCircle', undoable: true, params: [], returns: 'new layer id (activeLayerId)', description: 'Add an ellipse.' },
  { id: 'editor.addStar', store: 'editor', method: 'addStar', undoable: true, params: [], returns: 'new layer id (activeLayerId)', description: 'Add a star.' },
  { id: 'editor.addPolygon', store: 'editor', method: 'addPolygon', undoable: true, params: [], returns: 'new layer id (activeLayerId)', description: 'Add a polygon.' },
  { id: 'editor.addShapeLayer', store: 'editor', method: 'addShapeLayer', undoable: true, returns: 'the new layer id',
    description: 'Add a shape with explicit geometry and CLEAN defaults in one undo step: no stroke unless you pass stroke / strokeWidth, your fill, corner radius and name. Prefer this over addShapeWithDimensions (which adds the UI default 1 px grey stroke). type "circle" with width != height is a true ellipse (shape.radius = width / 2, shape.radiusY = height / 2, scale 1; both keyframable); a circle layer with a non-uniform scale also draws as an ellipse. type "polygon" is a regular polygon with `sides` (default 6) inscribed in width x height. Strokes are centred on the edge and never clipped; corner radius scales with the layer and is clamped to half the short side.',
    params: [{ name: 'opts', type: '{ type: "rectangle" | "circle" | "star" | "polygon"; x: number; y: number; width: number; height: number; fill?: [r, g, b, a]; stroke?: [r, g, b, a]; strokeWidth?: number; radius?: number; name?: string; points?: number; innerRatio?: number; sides?: number }', description: 'x, y = centre (comp px); colours RGBA 0..1; fill defaults to white; strokeWidth defaults to 2 when stroke is given, else 0.' }] },
  { id: 'editor.addShapeWithDimensions', store: 'editor', method: 'addShapeWithDimensions', undoable: true, returns: 'new layer id (activeLayerId)',
    description: 'Add a shape with an explicit position and size (comp px).',
    params: [{ name: 'shapeType', type: 'string', values: SHAPE_TYPES }, { name: 'x', type: 'number' }, { name: 'y', type: 'number' }, { name: 'width', type: 'number' }, { name: 'height', type: 'number' }] },
  { id: 'editor.setShapeMorph', store: 'editor', method: 'setShapeMorph', undoable: true,
    description: 'Shape morph in one undo step: the shape layer becomes a path whose outline morphs through the poses (square -> circle -> star -> pill ...). Each pose: { frame, shape, ease } where shape is { type: "rectangle", width, height, radius? } | { type: "ellipse", width, height } | { type: "star", width, height, points?, innerRatio? } | { type: "polygon", width, height, sides? } | { type: "path", points: [[x, y] | { x, y, in?: [dx, dy], out?: [dx, dy] }, ...], closed?, holes?: [[points], ...] } | { type: "svg", d: "<SVG path data>", width?, height?, fit?: "contain" | "stretch" | "none" } (any logo / icon / glyph: subpaths become holes or islands, the drawing is centred and fitted) | { type: "layer", layerId, frame? } (the outline of another shape layer with its holes, e.g. an outlined letter) (layer-local px, centred on the layer position). Poses may have different contour counts (B83): contours pair up by position and size (holes with holes, islands with islands), an unpaired one shrinks into / grows out of its centre, all filled even-odd and ease shapes the morph to the NEXT pose (named ease / CSS keyword / cubic-bezier quad / "hold"; backOut overshoots the shape). align (default true) matches start point and winding so nothing twists. Fill, stroke, gradients and transform are kept.',
    params: [LAYER_ID,
      { name: 'poses', type: 'Array<{ frame: number; shape: OutlineSpec; ease?: string | [number, number, number, number] }>' },
      { name: 'align', type: 'boolean | "vertices"', optional: true, description: 'Default true (best start point + winding per pose pair). "vertices" (B76): poses with the same vertex count morph vertex for vertex (each anchor and its handles move straight to the same-index anchor, like an After Effects path keyframe): use it for anchor drags and letter edits; different counts fall back to the matched morph.' }] },
  { id: 'editor.addShapeModifier', store: 'editor', method: 'addShapeModifier', undoable: true,
    description: 'Add a path modifier (Trim Paths for line draw-on, Offset, Roughen, Pucker & Bloat). Edit params with updateLayerProperty/addKeyframe on "modifiers.<i>.<param>".',
    params: [LAYER_ID, { name: 'type', type: 'string', values: MODIFIER_TYPES }] },
  { id: 'editor.toggleShapeRepeater', store: 'editor', method: 'toggleShapeRepeater', undoable: true,
    description: 'Turn the in-shape Repeater (radial arrays / spirals) on or off.', params: [LAYER_ID] },
  { id: 'editor.setShapeDash', store: 'editor', method: 'setShapeDash', undoable: true,
    description: 'Set a dashed stroke pattern (empty array = solid).', params: [LAYER_ID, { name: 'dashArray', type: 'number[]' }] },
  { id: 'editor.convertShapeToPath', store: 'editor', method: 'convertShapeToPath', undoable: true,
    description: 'Convert a parametric shape to an editable path.', params: [LAYER_ID] },
  { id: 'editor.booleanSelectedShapes', store: 'editor', method: 'booleanSelectedShapes', undoable: true,
    description: 'Boolean the selected shapes into one path.', params: [{ name: 'op', type: 'string', values: BOOLEAN_OPS }] },

  // ----- keyframes / easing / motion -----
  { id: 'editor.addKeyframe', store: 'editor', method: 'addKeyframe', undoable: true,
    description: 'Set a keyframe. Paths: "transform.position" [x,y], "transform.scale" [sx,sy] (1 = 100%), "transform.rotation" deg, "transform.opacity" 0..1, "animOverrides.fontSize", "animOverrides.letterSpacing", "shape.width", "modifiers.0.end", etc. Colour keyframes (RGBA 0..1, mixed in linear light): "shape.fillColor", "shape.strokeColor", "text.color", "text.strokeColor", "glow.color", "shadow.color". Effect params: "glow.intensity" / "glow.radius" / "glow.threshold", "shadow.blurRadius" / "shadow.lightDistance" / "shadow.lightAngle" / "shadow.shadowScale", "blur.radius" / "blur.strength" / "blur.angle", and effect-stack params as "effect.<type>.<paramIndex>" (same ids as setLayerEffectParam). These create an animated override on the first key (it lives under layer.animProps); the effect must be enabled for its keys to show.',
    params: [LAYER_ID, { name: 'propertyPath', type: 'string' }, { name: 'frame', type: 'number' }, { name: 'value', type: 'number | [number, number] | [r, g, b, a]' }] },
  { id: 'editor.setKeyframes', store: 'editor', method: 'setKeyframes', undoable: true,
    description: 'Write a whole animation curve on one property in ONE undo step, each keyframe with its own outgoing ease: [{ frame, value, ease }]. ease (shapes the segment to the NEXT key): "linear" (default) | "hold" | "spring" | a named ease (cubicOut, expoOut, circOut, backOut, elasticOut, ... see the easings catalog) | "ease" | "ease-in" | "ease-out" | "ease-in-out" | a cubic-bezier [x1, y1, x2, y2] (CSS semantics, y may overshoot for pops). Same paths as addKeyframe (incl. colour and effect paths). Without merge the keys REPLACE the property\'s keyframes; merge=true keeps the others. Errors (nothing applied) on an unknown path or a value of the wrong shape.',
    params: [LAYER_ID, { name: 'propertyPath', type: 'string' },
      { name: 'keyframes', type: 'Array<{ frame: number; value: number | [number, number] | [r, g, b, a]; ease?: string | [number, number, number, number] }>' },
      { name: 'merge', type: 'boolean', optional: true, description: 'true = keep keyframes at other frames (default false = replace).' }] },
  { id: 'editor.deleteKeyframes', store: 'editor', method: 'deleteKeyframes', undoable: true,
    description: 'Delete keyframes.', params: [LAYER_ID, KF_TARGETS] },
  { id: 'editor.setKeyframeInterpolation', store: 'editor', method: 'setKeyframeInterpolation', undoable: true,
    description: 'Set interpolation (and optional bezier handles) on keyframes.',
    params: [LAYER_ID, KF_TARGETS, { name: 'interpolation', type: 'string', values: INTERPOLATION_TYPES }, { name: 'handleIn', type: '[number, number]', optional: true }, { name: 'handleOut', type: '[number, number]', optional: true }] },
  { id: 'editor.setKeyframeEasing', store: 'editor', method: 'setKeyframeEasing', undoable: true,
    description: 'Apply a named ease (Penner / back / elastic / bounce) to the outgoing segment of each keyframe; null clears.',
    params: [LAYER_ID, KF_TARGETS, { name: 'easing', type: 'string | null', catalog: 'easings' }] },
  { id: 'editor.addFade', store: 'editor', method: 'addFade', undoable: true,
    description: 'Add a fade in/out on a property (usually "transform.opacity").',
    params: [LAYER_ID, { name: 'propertyPath', type: 'string' }, { name: 'kind', type: 'string', values: ['in', 'out'] }, { name: 'durationFrames', type: 'number', optional: true }] },
  { id: 'editor.smoothKeyframes', store: 'editor', method: 'smoothKeyframes', undoable: true,
    description: 'Smoother assistant over the selected keyframes.', params: [LAYER_ID, KF_TARGETS] },
  { id: 'editor.wiggleKeyframes', store: 'editor', method: 'wiggleKeyframes', undoable: true,
    description: 'Wiggler: seeded organic tremble on interior keyframes.',
    params: [LAYER_ID, KF_TARGETS, { name: 'amplitude', type: 'number' }, { name: 'seed', type: 'number' }] },
  { id: 'editor.applyAnimationPreset', store: 'editor', method: 'applyAnimationPreset', undoable: true,
    description: 'Apply a one-click animation preset (slide/fade/scale/rotate/combos) at the playhead.',
    params: [LAYER_ID, { name: 'presetId', type: 'string', catalog: 'animationPresets' }] },
  { id: 'editor.applyAnimationPresetBatch', store: 'editor', method: 'applyAnimationPresetBatch', undoable: true,
    description: 'Apply a preset to many layers with a duration, at the clip start or the playhead.',
    params: [{ name: 'layerIds', type: 'string[]' }, { name: 'presetId', type: 'string', catalog: 'animationPresets' }, { name: 'durationSeconds', type: 'number' }, { name: 'atStart', type: 'boolean' }] },
  { id: 'editor.applyMotionPrinciple', store: 'editor', method: 'applyMotionPrinciple', undoable: true,
    description: 'Rewrite keyframes with a motion-design principle rig.',
    params: [{ name: 'layerIds', type: 'string[]' }, { name: 'principle', type: 'string', values: MOTION_PRINCIPLES }, { name: 'opts', type: '{ amount?: number; ease?: string; gapFrames?: number }', optional: true }] },
  { id: 'editor.applySecondaryMotion', store: 'editor', method: 'applySecondaryMotion', undoable: true,
    description: 'Make a layer trail another with spring-damped lag (follow-through).',
    params: [{ name: 'childId', type: 'string' }, { name: 'parentId', type: 'string' }, { name: 'opts', type: '{ lag?: number; bounce?: number }', optional: true }] },
  { id: 'editor.applyImpactShake', store: 'editor', method: 'applyImpactShake', undoable: true,
    returns: '{ startFrame, restFrame, endFrame, durationFrames, params, layers: [{ layerId, channels }], skipped: [{ layerId, reason }], notes } (null when no layer / bad startFrame)',
    description: 'Impact Shake (B92): bake a decaying, directional recoil shake into ordinary keyframes on top of the existing animation of each layer, so motion blur sees it (an expression wiggle does not). Position gets a kick in `direction` plus independent seeded X / Y rattle, rotation its own rattle, scale an optional punch (on a camera: the zoom). startFrame is the HIT frame: the layer is at rest on the frame before (a rest key), fully kicked on startFrame, and back exactly on its own curve at startFrame + durationFrames. Works on any visual layer: video, image, text, shape, precomp, a group / null that parents the shot, a camera (it pans the other way so the PICTURE kicks in `direction`: the eye and, on a two-node camera, the point of interest move together, scaled so a card on the comp plane moves by exactly the offset; the punch drives the zoom; no rotation rattle on a camera, it has no roll (reported in notes); only 3D layers see the camera). Several layers in one call shake identically (same seed). Skips audio / adjustment / locked layers (listed in `skipped`). Re-run with another seed for a different rattle. One undo step.',
    params: [{ name: 'layerIds', type: 'string[]', description: 'Layers to shake ([] = the selection).' },
      { name: 'options', type: '{ startFrame: number; preset?: "light" | "medium" | "heavy"; durationFrames?: number; amplitude?: number; frequency?: number; halfLife?: number; rotation?: number; scalePunch?: number; recoil?: number; direction?: number; strength?: number; seed?: number }',
        description: 'startFrame: the hit frame (required). preset (default medium) supplies every value not given: light 0.4 s / medium 0.6 s / heavy 0.9 s, amplitude and recoil scaled to the shorter comp side (medium at 1080: rattle 13 px, kick 22 px, 0.6 deg, +2% scale, 14 Hz). amplitude: rattle peak px. recoil: kick px. direction: degrees the picture kicks (0 right, 90 down, 180 left = default, 270 up). frequency: Hz (max fps / 2). halfLife: frames for the rattle to halve. rotation: degrees. scalePunch: 0.04 = +4% at the hit (0 = none). strength: multiplier on amplitude / recoil / rotation / scalePunch (default 1). seed (default 1).' }] },
  { id: 'editor.addMotionPath', store: 'editor', method: 'addMotionPath', undoable: true,
    description: 'Attach an EMPTY editable motion path to a layer (the user then draws its nodes in the Motion Path tab). Agents: use agent.setMotionPath, which sets the nodes and the timing in one call.', params: [LAYER_ID] },
  { id: 'agent.bringToFront', store: 'agent', method: 'bringToFront', undoable: true,
    returns: '{ moved: ids bottom to top, topToBottom: the new top of the stack }',
    description: 'Draw layers above everything else: each goes onto its own new timeline track at the top of the render stack, keeping their current order among themselves (a group takes its children along, so a cursor rig moves whole). Clip timing is unchanged. Use it when a layer added early must sit above shots built later (a cursor, a title, a flash). One undo step.',
    params: [{ name: 'layerIds', type: 'string[]', description: 'Layer ids to raise.' }] },
  { id: 'agent.setMotionPath', store: 'agent', method: 'setMotionPath', undoable: true,
    returns: '{ pathId, nodes, closed, smooth, lengthPx, startFrame, endFrame, replaced } (or { pathId: null, removed } for [])',
    description: 'Move a layer along a curve: set its motion path nodes (comp px) and the travel timing in one call. Nodes without handles are auto-smoothed into a flowing curve (smooth: false = straight segments); give { x, y, in, out } for exact bezier handles (relative to the node). The layer travels from the first node at startFrame to the last at endFrame (constant speed by default, any setKeyframes ease). orientToPath turns it along the tangent (planes, arrows, comets); loop / pingPong keep it going. Calling it again replaces the path; nodes [] removes it. Motion blur follows the path. The path stays editable in the Motion Path tab. One undo step.',
    params: [LAYER_ID,
      { name: 'nodes', type: '([x, y] | { x: number; y: number; in?: [dx, dy]; out?: [dx, dy] })[]', description: 'At least 2 nodes, in travel order; [] removes the path.' },
      { name: 'options', type: '{ closed?: boolean; smooth?: boolean; orientToPath?: boolean; loop?: "none" | "loop" | "pingPong"; startFrame?: number; endFrame?: number; ease?: string | [x1, y1, x2, y2] }', optional: true,
        description: 'Defaults: open, smooth (when no node has handles), no orient, loop none, startFrame = the layer in-point, endFrame = its last frame, ease linear.' }] },

  // ----- expressions -----
  { id: 'agent.setExpression', store: 'agent', method: 'setExpression', undoable: true,
    description: 'Attach a JavaScript expression to a property, keyed by its display name ("Position", "Rotation", "Scale", "Opacity", "Anchor Point", "Width", ...). Wrapped in a history command.',
    params: [LAYER_ID, { name: 'propertyName', type: 'string' }, { name: 'code', type: 'string', description: 'e.g. "wiggle(2, 30)" or "time * 90".' }] },
  { id: 'agent.removeExpression', store: 'agent', method: 'removeExpression', undoable: true,
    description: 'Remove an expression from a property.', params: [LAYER_ID, { name: 'propertyName', type: 'string' }] },

  // ----- cloner -----
  { id: 'editor.addCloner', store: 'editor', method: 'addCloner', undoable: true, params: [], returns: 'new layer id (activeLayerId)',
    description: 'Add a Cloner (clones the selected eligible layer, or a placeholder circle).' },
  { id: 'editor.createClonerFromSelection', store: 'editor', method: 'createClonerFromSelection', undoable: true, params: [], returns: 'new layer id (activeLayerId)',
    description: 'Wrap the selected layer as a Cloner source.' },
  { id: 'editor.addClonerEffector', store: 'editor', method: 'addClonerEffector', undoable: true,
    description: 'Append an effector to a cloner stack.', params: [LAYER_ID, { name: 'type', type: 'string', values: EFFECTOR_TYPES }] },
  { id: 'editor.removeClonerEffector', store: 'editor', method: 'removeClonerEffector', undoable: true,
    description: 'Remove the effector at an index.', params: [LAYER_ID, { name: 'index', type: 'number' }] },
  // B60 per-instance sources
  { id: 'agent.setClonerSources', store: 'agent', method: 'setClonerSources', undoable: true,
    returns: '{ clonerId, sources, order, seed, instances, picks }',
    description: 'Give a cloner several sources: instance i draws sources[i mod n] (a ring of different photos, an orbit of different chips), or a seeded random pick per instance with order "random" (a swarm of mixed cards). The listed layers (image, shape, text, video...) are hidden like the main source and stay editable; the main source still drives the instance animation (stagger) and its position offsets every copy. Each other source keeps its own scale, rotation and opacity relative to the main source (scale each photo to the tile size and its copies keep that size). Pass [] to go back to one source. One undo step. Returns picks = the source id of the first 24 instances.',
    params: [LAYER_ID, { name: 'sources', type: 'string[]', description: 'Layer ids, in instance order (cycled).' },
      { name: 'order', type: 'string', optional: true, values: ['cycle', 'random'], description: 'cycle (default) = i mod n; random = seeded pick per instance, stable while scrubbing.' },
      { name: 'seed', type: 'number', optional: true, description: 'Seed of the random order (integer, default 0). Change it to reshuffle.' }] },
  { id: 'agent.setClonerData', store: 'agent', method: 'setClonerData', undoable: true,
    returns: '{ clonerId, rows, bindings, instances }',
    description: 'Data-bind a cloner: copy i is the source with row data[i mod rows] written into the bound properties (a ring of different words, a grid of labels, bars of different sizes). bindings map a dot-path on the source layer (content.spans.0.text for the text, shape.width, shape.height...) to a key of each row; read the paths with get_layer. Explicit agent.setClonerSources wins when both are set. Pass data [] to remove the binding. One undo step.',
    params: [LAYER_ID,
      { name: 'data', type: '{ [key: string]: string | number }[]', description: 'Rows, in instance order (cycled).' },
      { name: 'bindings', type: '{ propertyPath: string; dataKey: string }[]', optional: true, description: 'Which source property each row key writes. Required unless data is [].' }] },

  // ----- particles / procedural / patterns -----
  { id: 'editor.addParticleLayer', store: 'editor', method: 'addParticleLayer', undoable: true, params: [], returns: 'new layer id (activeLayerId)',
    description: 'Add a particle emitter layer.' },
  { id: 'agent.configureParticles', store: 'agent', method: 'configureParticles', undoable: true,
    returns: '{ preset, seed, config } (the full emitter config now on the layer)',
    description: 'Set a particle layer emitter in one undo step: start from a preset (or the current config when presetId is null) and merge EmitterConfig overrides, e.g. { spawnRate: 0, burstCount: 120, emitterShape: "circle", emitterRadius: 40, colorOverLife: [...] }. Fields: src/particles/types.ts.',
    params: [LAYER_ID, { name: 'presetId', type: 'string | null', optional: true, catalog: 'particlePresets' },
      { name: 'overrides', type: 'Partial<EmitterConfig>', optional: true }, { name: 'seed', type: 'number', optional: true }] },
  { id: 'editor.addProceduralBinding', store: 'editor', method: 'addProceduralBinding', undoable: true,
    description: 'Attach a procedural motion preset (oscillate, orbit, noise drift...) to a layer.',
    params: [LAYER_ID, { name: 'presetName', type: 'string', catalog: 'proceduralPresets' }] },
  { id: 'editor.addGenerativePatternLayer', store: 'editor', method: 'addGenerativePatternLayer', undoable: true, returns: 'new layer id (activeLayerId)',
    description: 'Add an animated generative pattern layer.', params: [{ name: 'configJSON', type: 'string', optional: true }] },
  { id: 'editor.addVfxElement', store: 'editor', method: 'addVfxElement', undoable: true, returns: 'new layer id (activeLayerId)',
    description: 'Add a practical VFX element (light leak / film burn / atmosphere) with its sweep.',
    params: [{ name: 'elementId', type: 'string', catalog: 'vfxElements' }] },

  // ----- physics -----
  { id: 'editor.addPhysicsBinding', store: 'editor', method: 'addPhysicsBinding', undoable: true,
    description: 'Give a layer a 2D rigid-body role.', params: [LAYER_ID, { name: 'role', type: 'string', values: PHYSICS_ROLES }] },
  { id: 'editor.updatePhysicsWorld', store: 'editor', method: 'updatePhysicsWorld', undoable: true,
    description: 'Patch world settings (gravity, etc.).', params: [{ name: 'updates', type: 'Partial<PhysicsWorldDef>' }] },
  { id: 'editor.bakePhysics', store: 'editor', method: 'bakePhysics', undoable: false, returns: 'Promise<void>',
    description: 'Simulate and bake physics to the timeline.', params: [] },

  // ----- masks / mattes -----
  { id: 'editor.addMask', store: 'editor', method: 'addMask', undoable: true,
    description: 'Add a parametric mask to a layer (new mask is last in layer.masks).',
    params: [LAYER_ID, { name: 'type', type: 'string', values: MASK_TYPES }] },
  { id: 'editor.removeMask', store: 'editor', method: 'removeMask', undoable: true,
    description: 'Remove a mask.', params: [LAYER_ID, { name: 'maskId', type: 'string' }] },
  { id: 'editor.updateMaskProperty', store: 'editor', method: 'updateMaskProperty', undoable: true,
    description: 'Set a mask field by dot-path (e.g. "feather.defaultValue", "mode", "inverted").',
    params: [LAYER_ID, { name: 'maskId', type: 'string' }, { name: 'path', type: 'string' }, { name: 'value', type: 'unknown' }] },
  { id: 'editor.addMaskKeyframe', store: 'editor', method: 'addMaskKeyframe', undoable: true,
    description: 'Keyframe a mask property.',
    params: [LAYER_ID, { name: 'maskId', type: 'string' }, { name: 'propertyPath', type: 'string' }, { name: 'frame', type: 'number' }, { name: 'value', type: 'number | [number, number]' }] },
  { id: 'editor.applyMaskReveal', store: 'editor', method: 'applyMaskReveal', undoable: true,
    description: 'Keyframe an iris / wipe reveal of the layer through a mask.',
    params: [LAYER_ID, { name: 'maskId', type: 'string' }, { name: 'kind', type: 'string', values: MASK_REVEALS }, { name: 'startFrame', type: 'number' }, { name: 'durationFrames', type: 'number' }] },
  { id: 'editor.setTrackMatte', store: 'editor', method: 'setTrackMatte', undoable: true,
    description: 'Matte a layer by the layer directly above it (undefined clears). Pass matteLayerId to name the matte: the stack is re-ordered first so that layer sits directly above (each on its own track, no clip changes time), in the same undo step.',
    params: [LAYER_ID, { name: 'mode', type: 'string | undefined', values: TRACK_MATTES },
      { name: 'matteLayerId', type: 'string', optional: true, description: 'The layer to use as the matte (e.g. a shape created after a video).' }] },

  { id: 'editor.setBlendMode', store: 'editor', method: 'setBlendMode', undoable: true,
    description: "How a layer composites with what is below it (B90). add = linear dodge (light: fire, flares, sparks, light leaks on black), screen = soft lighten (glows, haze; black disappears), multiply = darken (shadows, grime, paper; white disappears), normal = over. Works on shape / pen path / text / image / video / particle / precomp / pattern / lottie / 3D scene layers, in render_frame and export, with the layer's blur / glow / shadow / motion blur / track matte. The other modes are stored but draw as Normal for now. Unknown modes and audio / camera / adjustment layers are ignored.",
    params: [LAYER_ID, { name: 'mode', type: 'string', values: BLEND_MODE_VALUES }] },

  // ----- effects / adjustment -----
  { id: 'editor.enableLayerEffect', store: 'editor', method: 'enableLayerEffect', undoable: true,
    description: 'Turn on the layer drop shadow, glow or blur (tune via updateLayerProperty on "shadow" / "glow" / "blur").',
    params: [LAYER_ID, { name: 'kind', type: 'string', values: LAYER_FX }] },
  { id: 'editor.setLayerEffectParam', store: 'editor', method: 'setLayerEffectParam', undoable: true,
    description: 'Set one parameter of an effect-stack effect on an image / video / adjustment / precomp layer (adds the effect if missing; its other params come from `defaults` or else the registry defaults). Effect type ids / param indices: src/core/effects/effectRegistry.ts (B91: splitToneCustom 166, shockwave 316, halation 317, upscale 318, filmGrain 155 [amount, size, colour]).',
    params: [LAYER_ID, { name: 'type', type: 'number' }, { name: 'paramIndex', type: 'number' }, { name: 'value', type: 'number' }, { name: 'defaults', type: 'number[]', optional: true }] },
  { id: 'editor.toggleLayerEffect', store: 'editor', method: 'toggleLayerEffect', undoable: true,
    description: 'Enable/disable an effect-stack effect.', params: [LAYER_ID, { name: 'type', type: 'number' }] },
  { id: 'editor.removeLayerEffect', store: 'editor', method: 'removeLayerEffect', undoable: true,
    description: 'Remove an effect-stack effect.', params: [LAYER_ID, { name: 'type', type: 'number' }] },
  { id: 'editor.setLayerEffects', store: 'editor', method: 'setLayerEffects', undoable: true,
    description: 'Replace the whole effect stack of an image / video / adjustment / precomp layer (one undo step). Order = render order. For text / shape layers use agent.applyLayerEffects.',
    params: [LAYER_ID, { name: 'effects', type: '{ type: number; enabled: boolean; params: number[] }[]' }] },
  { id: 'editor.addAdjustmentLayer', store: 'editor', method: 'addAdjustmentLayer', undoable: true, params: [], returns: 'new layer id (activeLayerId)',
    description: 'Add an adjustment layer (its effects apply to everything below it).' },
  { id: 'editor.addBeamLayer', store: 'editor', method: 'addBeamLayer', undoable: true, params: [], returns: 'new layer id (activeLayerId)',
    description: 'Add a light beam / laser layer.' },

  // ----- Scene3D (B94: real 3D scene layer; B95: drawn by the depth-buffered GPU mesh pass) -----
  { id: 'editor.addScene3DLayer', store: 'editor', method: 'addScene3DLayer', undoable: true, returns: 'the new layer id',
    description: 'Add a 3D scene layer (B94): a REAL 3D scene (meshes in a parent hierarchy, lights, an orbit camera, its own scene clock) rendered into a comp-sized frame placed like an image (its ordinary transform / opacity / blend). preset "default" = a grey 10 x 10 ground plane (id ground) + a 1.2 gold cube (id cube) lit by ambient / key / rim lights (ids ambient, key, rim); "empty" = the three lights + the camera only. The scene is y-UP in scene units (think metres), right-handed, +Z toward the default camera. Drawn (B95) by a depth-buffered, 4x anti-aliased mesh pass into a comp-sized transparent frame that composites like an image: masks, track mattes, blend modes, Glow / Blur / shadow, layer motion blur, the effect stack and basic filters apply to it (render_frame and export_mp4 show it). B96 templates: "shooter" = a range shooter (humanoid id shooter, side-on aiming pose, facing +X) holding a scoped rifle (id rifle, its emitters rifle-flash + rifle-casings, no triggers yet: editor.addScene3DTriggers) on a dusty ground, warm key + cool rim, the camera on the shooter\'s right side; "impact" = a ground impact (debris emitter id impact fired at scene frame 0 + three resting rocks) seen low and close.',
    params: [{ name: 'options', type: '{ preset?: "default" | "empty" | "shooter" | "impact"; name?: string }', optional: true }] },
  { id: 'editor.addScene3DNode', store: 'editor', method: 'addScene3DNode', undoable: true, returns: 'the node id',
    description: 'Add a node to a 3D scene (B94). mesh = { kind, ...params } with kinds box { width, height, depth } / sphere { radius, segments, rings } / cylinder { radiusTop, radiusBottom, height, segments } / cone { radius, height, segments } / capsule { radius, length, segments, rings per cap } / plane { width, depth } (flat ground in y = 0 facing up) / extrude { points: [[x, y], ...], holes?, depth } (a polygon in XY extruded along Z, caps facing the camera); missing params use defaults (box 1 x 1 x 1, sphere r 0.5 16 x 10, ...). No mesh = an empty group / joint that only transforms its children. Every primitive is centred on its node origin (plane: in y = 0). position [x, y, z], rotation [x, y, z] degrees (applied X then Y then Z; Y = turn about the vertical), scale number or [x, y, z]. material { baseColor "#hex" | [r, g, b] 0..1, pattern { kind check | plaid | stripe, color, color2?, scale (period, units), axis?, width? } (object space: it sticks to the mesh), shading 0..1 (0 = flat unlit colour), emissiveColor, emissiveIntensity, opacity }. smooth true = smooth normals on curved primitives (default flat low-poly facets). parentId nests it (world = parent x local). id: optional, a letter first then letters / digits / _ / - (default "<kind>-<n>"). Keyframe channels with editor.setKeyframes path "scene3d.nodes.<nodeId>.transform.<positionX|positionY|positionZ|rotationX|rotationY|rotationZ|scale|scaleX|scaleY|scaleZ>" or ".material.<opacity|emissiveIntensity>" (SCENE frames: frames since the clip start at 1x, through the scene clock).',
    params: [LAYER_ID, { name: 'spec', type: '{ id?: string; name?: string; parentId?: string | null; mesh?: { kind: "box" | "sphere" | "cylinder" | "cone" | "capsule" | "plane" | "extrude"; [param: string]: unknown }; material?: { baseColor?: string | number[]; pattern?: object | null; shading?: number; emissiveColor?: string | number[]; emissiveIntensity?: number; opacity?: number }; position?: [number, number, number]; rotation?: [number, number, number]; scale?: number | [number, number, number]; smooth?: boolean; visible?: boolean }' }] },
  { id: 'editor.updateScene3DNode', store: 'editor', method: 'updateScene3DNode', undoable: true,
    description: 'Patch a 3D scene node (B94): name, parentId (null = root; never one of its own children), mesh (same kind = merge params, another kind = that kind\'s defaults + the patch, null = make it an empty group), material (merged), position / rotation / scale (static values; a keyed channel refuses: edit its keys with editor.setKeyframes), smooth, visible (false hides it and its children). One undo step; an invalid patch changes nothing and throws.',
    params: [LAYER_ID, { name: 'nodeId', type: 'string' }, { name: 'patch', type: 'same shape as addScene3DNode spec (without id)' }] },
  { id: 'editor.removeScene3DNode', store: 'editor', method: 'removeScene3DNode', undoable: true, returns: 'the removed node ids (the node and everything under it)',
    description: 'Remove a 3D scene node and its children (B94). Point lights attached to a removed node are detached.',
    params: [LAYER_ID, { name: 'nodeId', type: 'string' }] },
  { id: 'editor.addScene3DLight', store: 'editor', method: 'addScene3DLight', undoable: true, returns: 'the light id',
    description: 'Add a light to a 3D scene (B94, at most 8). kind ambient (uniform), directional (key / fill from azimuth / elevation degrees: the direction the light comes FROM, camera orbit convention: azimuth 0 = from +Z, 90 = from +X, elevation 90 = from above), rim (only the grazing edges seen from the camera light up, from azimuth / elevation; power = tightness, default 2), point (a bulb at position, optionally attached to nodeId (e.g. a muzzle), fading to 0 at range). color "#hex" | [r, g, b]; intensity (keyframe "scene3d.lights.<lightId>.intensity", SCENE frames).',
    params: [LAYER_ID, { name: 'spec', type: '{ kind: "ambient" | "directional" | "rim" | "point"; id?: string; name?: string; enabled?: boolean; color?: string | number[]; intensity?: number; azimuth?: number; elevation?: number; power?: number; position?: [number, number, number]; nodeId?: string; range?: number }' }] },
  { id: 'editor.updateScene3DLight', store: 'editor', method: 'updateScene3DLight', undoable: true,
    description: 'Patch a 3D scene light (B94): name, enabled, color, static intensity (keyed: setKeyframes), azimuth / elevation (directional, rim), power (rim), position / range / nodeId (point; nodeId null detaches). The kind cannot change.',
    params: [LAYER_ID, { name: 'lightId', type: 'string' }, { name: 'patch', type: 'same shape as addScene3DLight spec (without kind / id)' }] },
  { id: 'editor.removeScene3DLight', store: 'editor', method: 'removeScene3DLight', undoable: true,
    description: 'Remove a 3D scene light (B94).', params: [LAYER_ID, { name: 'lightId', type: 'string' }] },
  { id: 'editor.setScene3DCamera', store: 'editor', method: 'setScene3DCamera', undoable: true,
    description: 'Static values of a 3D scene\'s orbit camera (B94): target [x, y, z] (what it looks at), distance (> 0), azimuth (degrees around the vertical: 0 = camera on +Z looking toward -Z, 90 = on +X), elevation (degrees up, looking down), roll (degrees, positive turns the picture clockwise), fov (vertical, 1..170 degrees). Defaults: target [0, 0.6, 0], distance 6, azimuth 25, elevation 15, fov 35. Animate with editor.setKeyframes path "scene3d.camera.<targetX|targetY|targetZ|distance|azimuth|elevation|roll|fov>" at COMP frames (the camera ignores the scene clock, so it keeps moving through a slow-motion or freeze). A keyed channel refuses a static value.',
    params: [LAYER_ID, { name: 'patch', type: '{ target?: [number, number, number]; distance?: number; azimuth?: number; elevation?: number; roll?: number; fov?: number }' }] },
  { id: 'editor.setScene3DSpeed', store: 'editor', method: 'setScene3DSpeed', undoable: true,
    description: 'Slow motion / speed ramps for a whole 3D scene (B94): constant-speed segments, each { frame (comp frame), speed (1 = real time, 0.25 = quarter speed, 0 = freeze, negative = backwards) } holding until the next; before the first the scene runs at 1x from 0 s at the clip start. Rebuilds the scene-time curve (linear keys, exact); every node / light / material animation inside the scene follows it, the camera does not. [] or null = real time. For an eased ramp key "scene3d.time" yourself with editor.setKeyframes (comp frames -> scene seconds).',
    params: [LAYER_ID, { name: 'segments', type: '{ frame: number; speed: number }[] | null' }] },

  // ----- Scene3D content kit (B96: humanoid + pose rig, rifle, emitters, extruded text) -----
  { id: 'editor.addScene3DHumanoid', store: 'editor', method: 'addScene3DHumanoid', undoable: true, returns: 'the rig id (its root node id)',
    description: 'Add a low-poly humanoid to a 3D scene (B96): a jointed range shooter (plaid shirt via a procedural plaid, dark vest, jeans with lighter rip patches, two-tone boots, ear-protection cups + band) built from flat-shaded capsules / boxes / spheres as ordinary nodes. Root id = the rig id (default person-<n>); joints are empty nodes "<rigId>-<joint>" with joints pelvis, spine, chest, neck, head, shoulderL, elbowL, wristL, shoulderR, elbowR, wristR, hipL, kneeL, ankleL, hipR, kneeR, ankleR (L = the character\'s left), parts "<rigId>-<part>". The character faces +Z in its own frame (rotationY 90 faces +X = screen right with the default camera), feet on y = position[1]. height (default 1.75 units), build (girth 0.7..1.4), headScale (0.8..1.3), colors { skin, hair, shirt, shirtLines, shirtCross, vest, jeans, rips, boots, soles, earPro, band } ("#hex" | [r, g, b]), earProtection / vest / rips (default true), pose preset applied after building (default stand). ~55 nodes (a scene holds 512).',
    params: [LAYER_ID, { name: 'spec', type: '{ id?: string; name?: string; position?: [number, number, number]; rotationY?: number; height?: number; build?: number; headScale?: number; colors?: object; earProtection?: boolean; vest?: boolean; rips?: boolean; pose?: "rest" | "stand" | "aim" | "recoil" }', optional: true }] },
  { id: 'editor.addScene3DRifle', store: 'editor', method: 'addScene3DRifle', undoable: true, returns: 'the rifle root node id',
    description: 'Add a stylized, deliberately low-detail sport / range rifle to a 3D scene (B96): extruded stock / pistol grip / magazine profiles, receiver + handguard boxes, barrel, muzzle brake, scope on mounts (sight "scope") or iron sights ("iron"). Rifle frame: +X toward the muzzle, +Y up, +Z its right (ejection) side. attachTo = a humanoid id puts it in that character\'s right hand with a natural pistol-grip hold (length defaults to 0.55 x the character height) so poses carry it; else position / rotation place it freely (length default 0.96). Socket nodes "<rifleId>-grip", "-support", "-butt", "-muzzle", "-port" mark the hands, shoulder, muzzle and ejection port. effects (default true) also adds two emitters with no triggers: "<rifleId>-flash" (muzzle flash on the muzzle socket) and "<rifleId>-casings" (brass casings from the port). colors { body, stock, metal }.',
    params: [LAYER_ID, { name: 'spec', type: '{ id?: string; name?: string; length?: number; sight?: "scope" | "iron"; colors?: object; attachTo?: string; position?: [number, number, number]; rotation?: [number, number, number]; effects?: boolean }', optional: true }] },
  { id: 'editor.setScene3DPose', store: 'editor', method: 'setScene3DPose', undoable: true, returns: '{ right, left }: whether each hand reached its rifle target (aim / recoil), else null',
    description: 'Pose a 3D humanoid (B96). pose = a preset solved for THIS character and its attached rifle: "rest" (straight, arms hanging), "stand" (relaxed), "aim" (side-on bladed stance, feet grounded, rifle butt in the right shoulder pocket aimed along the character\'s +Z, both arms by two-bone IK onto the grip and the handguard, head on the stock), "recoil" (aim with the muzzle risen 7 degrees, the butt pushed back, a slight lean: key it 1-2 frames after a shot, then key aim again); or { joints: { <joint>: [x, y, z] degrees }, pelvisY? } for custom angles (joint rotations: X tips a joint\'s +Y end forward, so the spine / head bend forward, a hanging limb swings BACK and negative X raises it forward, knees bend with +X, elbows with -X; Y twists (the torso turns toward the character\'s left with +Y); Z tips toward the character\'s right). options.frame = a SCENE frame: key the pose there (every posed channel gets a key, other keys kept, angles unwrapped to turn the short way; ease default "ease-in-out", or any setKeyframes ease); without a frame the static values change (a keyed joint refuses: pass a frame). Presets set all 17 joints + the pelvis height.',
    params: [LAYER_ID, { name: 'rigId', type: 'string' }, { name: 'pose', type: '"rest" | "stand" | "aim" | "recoil" | { joints?: Record<string, [number, number, number]>; pelvisY?: number }' }, { name: 'options', type: '{ frame?: number; ease?: string | [number, number, number, number] }', optional: true }] },
  { id: 'editor.addScene3DEmitter', store: 'editor', method: 'addScene3DEmitter', undoable: true, returns: 'the emitter id',
    description: 'Add an emitter to a 3D scene (B96, at most 16): pieces evaluated analytically at the scene clock from each trigger (so slow motion, freezes, reverse and any scrub order give the same frame; seeded, the house mulberry32 per trigger + piece). kind "casings" = brass casings ejected along direction inside a cone, tumbling end over end, bouncing on the ground plane (groundY) with restitution + friction and settling flat (params count 1, speed 2.2, speedJitter 0.15, spread 12 deg, spin 900 deg/s, gravity 9.81, groundY 0, restitution 0.35, friction 0.4, size 0.06 (length), color, lifetime 0 = stay); "debris" = low-poly rocks thrown out of an impact point (same bounce params; count 18, speed 3.2, spread 50, size 0.05 rock radius) + soft camera-facing dust puffs that drift out, grow and fade (dustCount 10, dustSize 0.35, dustGrowth 3, dustLifetime 1.6 s, dustColor, dustOpacity 0.55); "flash" = muzzle flash: an emissive cone along direction + spikes radiating cones, shrinking + fading over duration scene frames, with a point-light pulse (size 0.32, duration 3, spikes 4, color, color2, intensity 2, lightIntensity 2.5, lightRange 3, lightColor). nodeId attaches it (its world transform AT EACH TRIGGER places the shot: a rifle socket); position / direction in that node\'s space (world without nodeId). triggers = SCENE frames (frames since the clip start at 1x). Pieces cap at 512 per frame.',
    params: [LAYER_ID, { name: 'spec', type: '{ kind: "casings" | "debris" | "flash"; id?: string; name?: string; enabled?: boolean; nodeId?: string; position?: [number, number, number]; direction?: [number, number, number]; triggers?: number[]; seed?: number; params?: object }' }] },
  { id: 'editor.updateScene3DEmitter', store: 'editor', method: 'updateScene3DEmitter', undoable: true,
    description: 'Patch a 3D scene emitter (B96): name, enabled, nodeId (null = world space), position, direction, triggers (replaces the list), seed, params (merged; unknown keys refused). The kind cannot change.',
    params: [LAYER_ID, { name: 'emitterId', type: 'string' }, { name: 'patch', type: 'same shape as addScene3DEmitter spec (without kind / id)' }] },
  { id: 'editor.removeScene3DEmitter', store: 'editor', method: 'removeScene3DEmitter', undoable: true,
    description: 'Remove a 3D scene emitter (B96).', params: [LAYER_ID, { name: 'emitterId', type: 'string' }] },
  { id: 'editor.addScene3DTriggers', store: 'editor', method: 'addScene3DTriggers', undoable: true,
    description: 'Fire 3D scene emitters (B96): add trigger frames (SCENE frames) to the listed emitters (default every emitter), keeping their existing triggers. A shot = the rifle\'s flash + casings at the shot frame (e.g. emitterIds ["rifle-flash", "rifle-casings"]); its impact debris a few frames later.',
    params: [LAYER_ID, { name: 'frames', type: 'number[]' }, { name: 'emitterIds', type: 'string[]', optional: true }] },
  { id: 'editor.addScene3DText', store: 'editor', method: 'addScene3DText', undoable: true, returns: 'the node id',
    description: 'Add extruded 3D text to a 3D scene (B96, async: the font loads): the glyph outlines of a bundled font (default "Bebas Neue"; "Oswald" 400 / 700 and the other bundled families work) are baked into the node (a text3d mesh), so it renders and exports without waiting for a font. size = em size in scene units (default 1), depth (default 0.25 x size), chamfer = a 45-degree bevel on both cap edges (scene units, default 0; shrinks on glyph parts too thin for it). Counters stay open (O, A, R), an i keeps its dot. Centred on the node origin, facing +Z (the default camera); multi-line text with "\\n". Plus the usual node fields (id, name, parentId, position, rotation, scale, visible, material: default gold #d9a521).',
    params: [LAYER_ID, { name: 'spec', type: '{ text: string; font?: string; weight?: number; size?: number; depth?: number; chamfer?: number; id?: string; name?: string; parentId?: string | null; position?: [number, number, number]; rotation?: [number, number, number]; scale?: number | [number, number, number]; visible?: boolean; material?: object }' }] },
  { id: 'editor.addScene3DDepthPlane', store: 'editor', method: 'addScene3DDepthPlane', undoable: true, returns: '{ layerId, nodeId }',
    description: 'Low-level depth plane (B100; agent.addDepthPlane bakes the grid for you): add a depthPlane node from an already-baked grid { cols, rows, data } (base64 of cols x rows little-endian uint16, 0 far .. 65535 near, row-major from the top row) to the 3D scene layerId, or to a NEW scene layer when layerId is null (front camera, the source layer\'s timing). texture defaults to the sourceLayerId picture (a video layer\'s frames, an image layer\'s asset); fit "source" places it where the source sits in the frame, "frame" fits it inside the view; the plane is built along the scene camera\'s rays at `frame`. hideSource hides the source layer (opacity 0, so a clip keeps its sound). One undo step.',
    params: [{ name: 'layerId', type: 'string | null' }, { name: 'spec', type: '{ grid: { cols: number; rows: number; data: string }; aspect?: number; sourceLayerId?: string; texture?: { kind: "image"; assetId: string } | { kind: "video"; layerId: string } | null; depthAssetId?: string; depthScale?: number; edge?: "fill" | "cut" | "fade" | "keep"; edgeThreshold?: number; fit?: "source" | "frame"; frame?: number; hideSource?: boolean; id?: string; name?: string }' }] },
  { id: 'editor.updateScene3DText', store: 'editor', method: 'updateScene3DText', undoable: true,
    description: 'Change a 3D text node (B96, async): text / font / weight / size re-bake the outlines; depth / chamfer and the node fields (name, parentId, position, rotation, scale, visible, material) change in place. One undo step.',
    params: [LAYER_ID, { name: 'nodeId', type: 'string' }, { name: 'patch', type: 'same shape as addScene3DText spec' }] },

  // ----- precomp -----
  { id: 'editor.precomposeSelection', store: 'editor', method: 'precomposeSelection', undoable: true, params: [],
    description: 'Wrap the selected layers into a new sub-composition (keeps world transforms).' },
  { id: 'editor.enterPrecomp', store: 'editor', method: 'enterPrecomp', undoable: false,
    description: 'Open a precomposition for editing.', params: [{ name: 'compositionId', type: 'string' }] },
  { id: 'editor.exitPrecomp', store: 'editor', method: 'exitPrecomp', undoable: false, params: [],
    description: 'Go up one level in the composition breadcrumb.' },

  // ----- 2.5D camera -----
  { id: 'editor.addCameraLayer', store: 'editor', method: 'addCameraLayer', undoable: true, params: [], returns: 'new layer id (activeLayerId)',
    description: 'Add a 2.5D camera.' },
  { id: 'editor.toggleLayer3D', store: 'editor', method: 'toggleLayer3D', undoable: true,
    description: 'Make a layer a 3D card (seen by the camera) or flat again.', params: [LAYER_ID] },
  // B53 - camera beats + corner pin (render proven by gpu:camera-cards).
  { id: 'editor.cameraMove', store: 'editor', method: 'cameraMove', undoable: true,
    returns: 'the keyed property paths, e.g. ["transform.position", "transform.positionZ", "camera.zoom"]',
    description: 'One camera beat in ONE undo step: at `frame`, move the camera over `durationFrames` to the target, with `ease` on the move (same ease specs as setKeyframes). The start key holds the current camera value at `frame`; keys inside the move are dropped, others kept. durationFrames 0 / omitted = a single key at `frame` (arrive there from the previous key). Default camera: eye (W/2, H/2, -zoom) aimed at (W/2, H/2, 0), zoom = 50mm (50*W/36 px), which frames z = 0 at 1:1. Moving the eye closer (z toward 0) pushes in; a larger zoom narrows the lens.',
    params: [{ name: 'cameraLayerId', type: 'string', description: 'A camera layer id (editor.addCameraLayer returns one).' }, { name: 'frame', type: 'number' },
      { name: 'to', type: '{ position?: [x, y] | [x, y, z]; pointOfInterest?: [x, y] | [x, y, z]; zoom?: number; orientation?: [rx, ry, rz] }', description: 'position = the eye (comp px, z < 0 in front of the comp plane); pointOfInterest = two-node aim point; zoom px; orientation = one-node aim (degrees).' },
      { name: 'durationFrames', type: 'number', optional: true, description: 'Default 0 (one key at frame).' },
      { name: 'ease', type: 'string | [number, number, number, number]', optional: true, catalog: 'easings', description: 'Ease of the move (default linear).' }] },
  { id: 'editor.setCornerPin', store: 'editor', method: 'setCornerPin', undoable: true,
    description: 'Corner pin (AE Corner Pin / keystone): warp a shape, text, image, video, precomp or 3D scene layer onto four comp-px points that form a convex quad. While pinned the four pins ARE the placement (position / rotation / scale / anchor / 3D are not applied). Pinned box: the shape width x height (path shapes: vertex bounds), the text drawn box (agent.measureText box), the full image / video / precomp / 3D scene frame. Creates static pins (replacing pin keys); animate them with setKeyframes on cornerPin.topLeft / topRight / bottomRight / bottomLeft. null removes the pin.',
    params: [LAYER_ID, { name: 'corners', type: '{ topLeft: [x, y]; topRight: [x, y]; bottomRight: [x, y]; bottomLeft: [x, y] } | null' }] },

  // ----- captions -----
  { id: 'editor.addCaptionClips', store: 'editor', method: 'addCaptionClips', undoable: true,
    description: 'Commit caption text layers from a transcript you already have (seconds).',
    params: [{ name: 'segments', type: 'Array<{ text: string; start: number; end: number }>' }, { name: 'options', type: 'CaptionOptions (src/core/captions.ts)' }, { name: 'clipStartFrame', type: 'number' }] },

  // ----- media -----
  { id: 'editor.addImageFromAsset', store: 'editor', method: 'addImageFromAsset', undoable: true,
    description: 'Place an already-imported image asset.', params: [{ name: 'assetId', type: 'string' }, { name: 'x', type: 'number' }, { name: 'y', type: 'number' }] },
  { id: 'editor.addVideoFromAsset', store: 'editor', method: 'addVideoFromAsset', undoable: true,
    description: 'Place an already-imported video asset.',
    params: [{ name: 'assetId', type: 'string' }, { name: 'x', type: 'number' }, { name: 'y', type: 'number' }, { name: 'playbackMode', type: 'string', optional: true }] },
  { id: 'editor.addAudioFromAsset', store: 'editor', method: 'addAudioFromAsset', undoable: true,
    description: 'Place an already-imported audio asset as an audio layer from frame 0 (its clip spans the audio duration).', params: [{ name: 'assetId', type: 'string' }] },
  { id: 'editor.placeAudioClip', store: 'editor', method: 'placeAudioClip', undoable: true,
    returns: 'the new layer id, or null when the asset has no audio metadata',
    description: 'Place an imported audio asset as an audio layer at an exact time in one undo step (B93): inPoint (comp frame the clip starts), durationFrames (default: the rest of the asset), startOffset (frames of the sound to skip), name, volume (linear 0..2). With fromVideoLayerId the new layer takes that video clip\'s volume and the clip is muted in the same step (what agent.extractAudio does).',
    params: [{ name: 'assetId', type: 'string' }, { name: 'opts', type: '{ inPoint?: number; durationFrames?: number; startOffset?: number; name?: string; volume?: number; fromVideoLayerId?: string }', optional: true }] },
  { id: 'editor.setClipVolume', store: 'editor', method: 'setClipVolume', undoable: true,
    description: 'Audio gain of a clip (B93), linear 0..2 (1 = unity, 0.5 = -6 dB, 2 = +6 dB): an audio layer\'s volume, or a VIDEO layer\'s embedded audio (video.volume, created on first use; before B93 it was fixed at 1). Keyframe it with editor.setKeyframes path "audio.volume" / "video.volume" (ducking, fades). Preview and export both apply it.',
    params: [LAYER_ID, { name: 'volume', type: 'number', description: 'linear 0..2' }] },
  { id: 'editor.setMasterLimiter', store: 'editor', method: 'setMasterLimiter', undoable: true,
    description: 'The master limiter on the mix (B93): a true lookahead brickwall limiter (5 ms lookahead, stereo-linked, 80 ms release) that keeps the summed mix under the ceiling in the preview AND the exported file (the same code runs in both). On by default at -1 dBFS; enabled false lets the mix clip.',
    params: [{ name: 'patch', type: '{ enabled?: boolean; ceilingDb?: number }', description: 'ceilingDb -24..0 dBFS (default -1)' }] },
  { id: 'agent.generateSound', store: 'agent', method: 'generateSound', undoable: true,
    returns: '{ assetId, name, durationSec, hitSec, hitFrames, params, layerId?, inPoint?, startOffset?, hitFrame? }',
    description: 'Generate a sound effect inside FlashFX (B93 SFX synth: pure seeded DSP, the same options always give the same sound) and import it as an audio asset (a WAV in the media pool, saved with the project). Kinds: boom (sub boom: pitch-swept sine + click, exponential decay), riser (rising tone + noise that swells into its end), whoosh (band-passed noise sweep panned across the stereo field), reverseTail (a reverb tail played backwards so it swells INTO the hit; from a synthetic hit or from a clip\'s own sound), impact (noise-burst transient + thump), roomTone (steady shaped noise). Each sound has a hit point (boom / impact / room tone: its start; riser / reverse tail: its end; whoosh: its peak), aligned to a frame boundary; pass hitFrame to also place an audio layer so the hit lands exactly on that frame (one undo step). Without hitFrame only the asset is created (place it with editor.placeAudioClip).',
    params: [{ name: 'options', type: '{ kind: "boom" | "riser" | "whoosh" | "reverseTail" | "impact" | "roomTone"; preset?: string; seed?: number; lengthSec?: number; peakDb?: number; startHz?: number; endHz?: number; sweepSec?: number; decaySec?: number; click?: number; drive?: number; noise?: number; curve?: number; lowHz?: number; highHz?: number; pan?: number; peakAt?: number; roomSize?: number; damping?: number; brightness?: number; thump?: number; levelDb?: number; lowpassHz?: number; movement?: number; color?: number; hitFrame?: number; volume?: number; name?: string; sourceLayerId?: string; sourceFrame?: number; sourceAssetId?: string; sourceStartSec?: number; sourceEndSec?: number }',
      description: 'Presets: boom sub / cinematic / punch; riser tension / short / long; whoosh medium / fast / slow; reverseTail medium / short / long; impact tight / heavy / bright; roomTone room / air / rumble (the first is the default). Knobs override the preset: lengthSec, peakDb (output peak dBFS; roomTone uses levelDb RMS), boom startHz / endHz / sweepSec / decaySec / click / drive, riser startHz / endHz / noise 0..1 / curve, whoosh lowHz / highHz / pan -1..1 (1 = left to right, -1 = right to left) / peakAt 0.1..0.9, reverseTail decaySec / roomSize / damping, impact decaySec / brightness / thump, roomTone levelDb / lowpassHz / movement / color (0 pink .. 1 brown). reverseTail from a clip: sourceLayerId (video / audio layer) + sourceFrame (the comp frame of the sound to reverse, e.g. the gunshot; default the clip start) or sourceAssetId + sourceStartSec / sourceEndSec (at most 1.5 s is used). hitFrame: place the sound so its hit lands on this comp frame; volume 0..2 for that layer.' }] },
  { id: 'agent.extractAudio', store: 'agent', method: 'extractAudio', undoable: true,
    returns: '{ assetId, name, durationSec, layerId?, mutedVideo? }',
    description: 'Extract audio as its own audio asset (B93; before, Extract Audio made a layer pointing at the video and played nothing until its metadata loaded). Target a VIDEO LAYER: the asset is exactly what the clip plays (its speed, reverse and Time Remap applied, like the export), an audio layer is placed over the clip (same in / out, the clip\'s volume) and the clip is muted, in one undo step (muteVideo: false keeps it audible and skips the layer). Target a video / audio ASSET id: the asset\'s sound from startSec to endSec (source seconds, default all of it) becomes a new asset; frame places it as an audio layer starting at that comp frame.',
    params: [{ name: 'target', type: 'string', description: 'a video layer id, or a video / audio asset id' }, { name: 'options', type: '{ startSec?: number; endSec?: number; frame?: number; muteVideo?: boolean }', optional: true }] },
  { id: 'agent.createSilhouetteMatte', store: 'agent', method: 'createSilhouetteMatte', undoable: true,
    returns: '{ assetId, name, model, backend, dtype, startFrame, endFrame, bakedFrames, totalFrames, width, height, meanCoverage, emptyFrames, emptyFrameCount, refine, layerId?, trackMatte? }',
    description: 'Bake a person silhouette matte for a VIDEO LAYER (B97): every source frame the clip shows (or the comp range startFrame..endFrame) is segmented by an ML model in the browser (transformers.js, WebGPU or WASM; the model downloads on first use), smoothed in time against flicker, edge-refined against the footage (guided filter), levelled / choked / feathered, and encoded as a luma matte VIDEO ASSET (white subject on black) that is frame-aligned with the source clip and saved with the project / .ffx. apply "trackMatte" (default): a matte layer with the exact timing of the clip (speed, reverse, Time Remap) and transform goes directly above the clip and becomes its luma track matte (invert: true = lumaInv, everything but the subject), one undo step; "layer": only the aligned matte layer (use it for glows, ghost echoes, a portal shape: blend Screen / Add, or as a track matte of another layer); "none": only the asset. Fails with a clear error when the model cannot load; never fakes a matte. Long: about 1 to 3 s per source frame on an integrated GPU (the person model; portrait about half), plus the model load on first use.',
    params: [LAYER_ID, { name: 'options', type: '{ model?: "person" | "portrait"; startFrame?: number; endFrame?: number; apply?: "trackMatte" | "layer" | "none"; invert?: boolean; smoothing?: number; motionGuard?: number; edgeRefine?: number; choke?: number; feather?: number; black?: number; white?: number; maxSize?: number; name?: string }', optional: true,
      description: 'model: person (ormbg, Apache-2.0, full figures; default), portrait (MODNet, Apache-2.0, small and fast, best on head-and-shoulders framing). startFrame / endFrame: COMP frames inside the clip (default the whole clip); the bake covers the source frames shown there (at most 1800). smoothing 0..4 frames (2), motionGuard 0..1 (0.7: no smoothing where the footage moves), edgeRefine 0..1 (0.8), choke -20..20 px (+ shrinks, - grows; 0), feather 0..20 px (1), black / white levels 0..1 (0.15 / 0.85), maxSize = longest side of the matte video (1920).' }] },
  { id: 'editor.addSilhouetteMatteLayer', store: 'editor', method: 'addSilhouetteMatteLayer', undoable: true,
    returns: 'the matte layer id, or null for a missing / non-video clip or an unknown asset',
    description: 'Put an already-baked silhouette matte asset (agent.createSilhouetteMatte with apply "none", or the media pool) back over its source video layer in one undo step: a layer with the timing + transform of the clip directly above it; mode "trackMatte" (default) sets the luma track matte of the clip (invert = lumaInv), "layer" only places the aligned matte layer.',
    params: [{ name: 'sourceLayerId', type: 'string' }, { name: 'matteAssetId', type: 'string' }, { name: 'opts', type: '{ mode?: "trackMatte" | "layer"; invert?: boolean; name?: string }', optional: true }] },
  { id: 'agent.setTimeRemap', store: 'agent', method: 'setTimeRemap', undoable: true,
    returns: '{ layerId, keys, sourceFrames: [first, last], fps }',
    description: 'Time Remap of a VIDEO LAYER in one undo step (B98): the whole curve that maps comp frames to source time, each key with its own outgoing ease (same eases as editor.setKeyframes: "linear" default, "hold", named eases, "ease-in-out", a cubic-bezier [x1, y1, x2, y2]). A key gives its source time as seconds OR sourceFrame (decoder frame index, converted with the clip\'s source fps). Speed ramps: two keys close in source time far apart in comp time = slow motion; flat = freeze; descending = reverse. Creates the remap when the clip has none (it supersedes speed / reverse / freeze); keys: null removes it. Pair with agent.bakeFlowFrames for real in-between frames (without a bake slow motion repeats source frames, or cross-dissolves them with Frame Mix).',
    params: [LAYER_ID, { name: 'keys', type: 'Array<{ frame: number; seconds?: number; sourceFrame?: number; ease?: string | [number, number, number, number] }> | null',
      description: 'frame = comp frame; exactly one of seconds / sourceFrame per key (>= 0). null = remove the remap.' }] },
  { id: 'editor.setVideoTimeRemap', store: 'editor', method: 'setVideoTimeRemap', undoable: true,
    description: 'Turn a video layer\'s Time Remap on (seeded with an identity curve that keeps the current speed, so nothing changes until it is shaped) or off. Shape it with agent.setTimeRemap or editor.setKeyframes path "video.timeRemap" (values = source seconds).',
    params: [LAYER_ID, { name: 'enabled', type: 'boolean' }] },
  { id: 'agent.bakeFlowFrames', store: 'agent', method: 'bakeFlowFrames', undoable: true,
    returns: '{ assetId, name, layerId, applied, startFrame, endFrame, factor, quality, totalFrames, width, height, flowWidth, flowHeight, meanMotionPx, maxMotionPx, occluded, seconds, secondsPerPair, workers, encoder, slowestStep }',
    description: 'Optical-flow slow motion for a VIDEO LAYER (B98): every adjacent pair of the source frames the clip shows gets factor - 1 real in-between frames (dense pyramidal Lucas-Kanade flow forward + backward, occlusion-aware synthesis, in browser workers), baked into a new video ASSET (H.264, saved with the project and the .ffx) and attached to the clip: wherever the clip\'s source position (speed or Time Remap) falls inside the baked range, preview, render_frame and export draw the in-betweens instead of repeating source frames (Frame Mix on = a cross-dissolve between bake frames, so any slow-down is smooth). factor "auto" (default) = enough frames for the slowest stretch of the clip (5x slow motion -> 5). Long: about 1 to 2 s per source frame pair at the standard quality on a laptop. Errors clearly (no video layer, range over 600 source frames, no encoder); never fakes frames.',
    params: [LAYER_ID, { name: 'options', type: '{ startFrame?: number; endFrame?: number; sourceStart?: number; sourceEnd?: number; factor?: number | "auto"; quality?: "draft" | "standard" | "high"; name?: string; apply?: boolean }', optional: true,
      description: 'startFrame / endFrame: COMP frames inside the clip (default the whole clip); the bake covers the source frames shown there. sourceStart / sourceEnd: explicit source frames instead. factor 2..16 or "auto". quality = the flow grid: draft 360 px, standard 640 px (default), high 1280 px on the long side (frames are always interpolated at full size, up to 2048 px). apply: false = only the asset (attach later with editor.setVideoFlowBake).' }] },
  { id: 'editor.setVideoFlowBake', store: 'editor', method: 'setVideoFlowBake', undoable: true,
    returns: 'true when applied, false for a missing / non-video layer or an invalid bake',
    description: 'Attach an already baked flow slow-motion asset to a video layer ({ assetId, startFrame, endFrame, factor } from agent.bakeFlowFrames with apply false), or null to remove the bake (the clip shows its source frames again). One undo step.',
    params: [LAYER_ID, { name: 'bake', type: '{ assetId: string; startFrame: number; endFrame: number; factor: number; quality?: "draft" | "standard" | "high" } | null' }] },
  { id: 'agent.estimateDepth', store: 'agent', method: 'estimateDepth', undoable: false,
    returns: '{ assetId, name, width, height, layerId, source: "image" | "video", sourceFrame?, compFrame?, model, backend, dtype, modelWidth, modelHeight, meanDepth, seconds }',
    description: 'Depth from a single frame (B100): runs a monocular depth model in the browser (Depth Anything V2 Small, Apache-2.0, through transformers.js on WebGPU or WASM; it downloads on first use, about 50 MB) on an IMAGE layer\'s picture or the source frame a VIDEO layer shows at comp frame `frame` (its own timing; default its in-point), and saves the result as a grey depth-map IMAGE ASSET (white = near, black = far; relative depth normalized to 0..1, the picture\'s size up to 2048 px) in the media pool / project / .ffx. Use it as a plain image layer (a luma matte for fog or a depth-graded look) or feed it to agent.addDepthPlane { depthAssetId }. A model that cannot load fails with a clear error (no fake depth). Not undoable (an asset import, no layer change).',
    params: [LAYER_ID, { name: 'options', type: '{ frame?: number; model?: "depth-anything-v2-small"; name?: string }', optional: true }] },
  { id: 'agent.addDepthPlane', store: 'agent', method: 'addDepthPlane', undoable: true,
    returns: '{ sceneLayerId, nodeId, depthAssetId, estimated, estimate?, cols, rows, texture: "image" | "video", seconds }',
    description: 'Turn an IMAGE or VIDEO layer into a 2.5D depth plane inside a 3D scene (B100): estimates the depth of its picture (as agent.estimateDepth; or reads depthAssetId) and adds a depthPlane node: a grid of vertices (resolution along the long side, default 160) pushed toward the camera by the depth, textured by the picture (a video layer\'s CURRENT frame every frame, through its own trim / speed / reverse / Time Remap, held at its first / last frame outside the clip; the source layer may be hidden), built along the scene camera\'s pixel rays so the camera sees exactly the picture, sitting where the source layer sits in the frame (fit "source", default; "frame" = fit inside the view). Any camera move then gives real parallax: near things slide more than far ones. Without sceneLayerId a NEW scene layer is made (front camera at distance 6, the source layer\'s in / out); key its camera (editor.setKeyframes on scene3d.camera.azimuth / distance / targetX ...) for a dolly / orbit. Depth discontinuities (a person in front of a wall) tear the sheet where a triangle\'s relative disparity jumps by more than edgeThreshold (0.05): edge "fill" (default) backfills the torn cell at the far depth (the start view stays exactly the picture, a move slides the foreground over the background), "cut" leaves the tear open (what is behind shows through), "fade" also fades the tear\'s border, "keep" stretches the rubber sheet. depthScale 0..0.95 (0.5) = how much nearer the nearest point is (1 - depthScale of the far distance). hideSource sets the opacity of the source layer to 0 (a clip keeps its sound; a keyed opacity uses the eye switch, and a hidden layer is silent). One undo step (scene layer + node + hideSource). Change it later with editor.updateScene3DNode { mesh: { depthScale, edge, edgeThreshold } }.',
    params: [LAYER_ID, { name: 'options', type: '{ frame?: number; depthAssetId?: string; sceneLayerId?: string; resolution?: number; depthScale?: number; edge?: "fill" | "cut" | "fade" | "keep"; edgeThreshold?: number; fit?: "source" | "frame"; hideSource?: boolean; model?: "depth-anything-v2-small"; name?: string }', optional: true }] },
  { id: 'agent.trackPoint', store: 'agent', method: 'trackPoint', undoable: true,
    returns: '{ layerId, startFrame, endFrame, direction, firstFrame, lastFrame, sourceStart, sourceEnd, frames, tracked, lost, lostRanges, meanConfidence, minConfidence, track: [{ frame, x, y, ok, confidence, sourceFrame, sourceX, sourceY }], trackB?, trackWidth, trackHeight, applied: { target: "null" | "layer", layerId, channels, keys } | null, warnings, seconds }',
    description: 'Point tracker on a VIDEO LAYER (B99): follows the detail at (x, y) (comp px on startFrame; a corner, a mark, a contrasty spot) through the clip from startFrame to endFrame (later = forward, earlier = backward), on the clip\'s exact source frames (speed, reverse, Time Remap and freeze honoured; a blended / flow-baked frame uses the in-between position) with pyramidal KLT + NCC search, sub-pixel, drift-corrected, forward-backward verified. Frames where the point is covered or lost are flagged (ok false, never keyed: the keys interpolate across the gap) and the point is re-acquired when it comes back. Then the track is baked, one undo step: targetLayerId = keys on that layer\'s transform.position (offset "keep" by default: the layer stays where it is on startFrame and moves with the point; a parented layer gets parent-space keys), omitted / null = a NEW CONTROLLER (an invisible group layer sitting on the point, spanning the clip: parent anything to it with editor.setLayerParent). options.point2 tracks a second point; rotation / scale true then also key rotation / uniform scale from the line between them. track[] lists every comp frame (tracking order, startFrame first) in comp px + source px. Fails clearly (not a video layer, a point off the picture or on a flat area, the clip not loaded); never invents a track.',
    params: [LAYER_ID, { name: 'x', type: 'number' }, { name: 'y', type: 'number' },
      { name: 'startFrame', type: 'number', description: 'comp frame the point is placed on (inside the clip)' },
      { name: 'endFrame', type: 'number', description: 'comp frame to track to (clamped into the clip)' },
      { name: 'targetLayerId', type: 'string | null', optional: true, description: 'layer that follows the track; omitted / null = a new controller layer' },
      { name: 'options', type: '{ point2?: [number, number]; space?: "comp" | "source"; featureSize?: number; searchSize?: number; minConfidence?: number; rotation?: boolean; scale?: boolean; offset?: "keep" | "none" | [number, number]; target?: "null" | "layer" | "none"; name?: string }', optional: true,
        description: 'point2 = a second point (same space) for rotation / scale. space "source" = x / y / point2 in the clip\'s source pixels instead of comp px. featureSize = width of the followed patch in source px (default 25: about the detail plus some surroundings), searchSize = largest motion per frame in source px (default 40; raise it for whip pans), minConfidence 0.3..0.99 (default 0.75). offset (layer target): "keep" (default), "none" (its anchor snaps onto the point) or [dx, dy] comp px from the point. target "none" = only return the track (no keys). name = the new controller\'s name.' }] },
  { id: 'editor.fitLayerToCanvas', store: 'editor', method: 'fitLayerToCanvas', undoable: true,
    description: 'Scale an image/video layer to fit the canvas.', params: [LAYER_ID] },

  // ----- templates -----
  { id: 'editor.insertAnimationTemplate', store: 'editor', method: 'insertAnimationTemplate', undoable: true,
    description: 'Insert a pre-built animated template (title, lower third, chart, scene...) at the playhead.',
    params: [{ name: 'id', type: 'string', catalog: 'animationTemplates' }, { name: 'center', type: '[number, number]', optional: true }] },
  { id: 'editor.addAnimationItem', store: 'editor', method: 'addAnimationItem', undoable: true, returns: 'new layer id (activeLayerId)',
    description: 'Add an animation item (ready-made animated element).', params: [{ name: 'presetName', type: 'string', catalog: 'animationItems' }] },

  // ----- B57 effects on text / shape layers (via a precomp) + positionable bulge (core/effects/layerEffects.ts) -----
  { id: 'agent.applyLayerEffects', store: 'agent', method: 'applyLayerEffects', undoable: true,
    returns: '{ layerId, wrapped, compositionId, effects: [{ effect, type, params }] }',
    description: 'Put an effect stack (glitch, RGB split, bulge, twirl, wave, blur-free colour looks...) on ANY visual layer. Image / video / adjustment / precomp / 3D scene layers take it directly; a text, shape or lottie layer is first nested in a precomp (Precompose, the layer stays fully editable inside it) and the stack runs on that precomp, so nothing behind the layer is touched. Key a param afterwards with editor.setKeyframes on the returned layerId, path "effect.<type>.<paramIndex>" (e.g. "effect.245.0" = digitalGlitch amount). Undo: 1 step (2 when it wraps: precompose + effects).',
    params: [LAYER_ID, { name: 'effects', type: '{ effect: string; params?: number[]; enabled?: boolean }[]',
      description: 'Registry ids (src/core/effects/effectRegistry.ts). Useful: digitalGlitch [amount 0..1] (row-slice glitch + RGB offset), rgbSplit [px], chromaticAberration, bulge [amount -1..1, centreX, centreY, radius] (centre in UV 0..1 of the precomp = the comp, radius as a fraction of the comp height; radius 0 = centred), twirl, wave, ripple, pixelate.' },
      { name: 'mode', type: 'string', optional: true, values: ['replace', 'append'], description: 'replace (default) or append to the existing stack.' }] },

  // ----- B91 shockwave ring (core/effects/impactEffects.ts) -----
  { id: 'agent.shockwave', store: 'agent', method: 'shockwave', undoable: true,
    returns: '{ layerId, effectType: 316, params, keyPaths: { radius, amplitude?, lift? }, box: { width, height }, endFrame }',
    description: 'Shockwave ring (B91, the impact transition): one shockwave effect whose radius is keyed from nothing at startFrame to `radius` at startFrame + durationFrames (default ease cubicOut), with its push (amplitude) and lift fading to 0 by the end (fade: false keeps them). Inside the ring the image is pushed outward and split R / B (chroma), optionally brightened at the front (lift). Best on an adjustment layer above the shot (editor.addAdjustmentLayer: it warps everything below, centre in comp px); also directly on an image / video / precomp layer (centre in comp px, converted to the layer at startFrame). Re-running replaces the layer\'s shockwave. Tune afterwards with editor.setKeyframes on keyPaths or editor.setLayerEffectParam (type 316). One undo step.',
    params: [LAYER_ID, { name: 'options', type: '{ startFrame: number; durationFrames: number; centre?: [x, y]; radius?: number; width?: number; amplitude?: number; chroma?: number; lift?: number; ease?: string | [number, number, number, number]; fade?: boolean }',
      description: 'centre: comp px (default the comp centre). radius: final ring radius px (default 0.75 x the longer comp side). width: ring half-thickness px (default 6% of the comp height). amplitude: outward push px (default 3% of the height; negative pulls in). chroma: R / B split along the push (default 0.3, 0 = none). lift: ring brightening 0..1 (default 0).' }] },

  // ----- B101 shatter / card dance (core/destruction/shatter.ts) -----
  { id: 'agent.shatterLayer', store: 'agent', method: 'shatterLayer', undoable: true,
    returns: '{ shatter, pieces, box: { width, height }, impact: { u, v, comp: [x, y] }, restFrame, warnings? } | null',
    description: 'Shatter (B101): the layer (image, video, precomp, text; flat, not corner-pinned) breaks into Voronoi shards at startFrame that fly away from an impact point (force, spin, gravity, optional blast radius beyond which shards stay in the pane, fade out), or (mode "cards") into a grid of tiles that fly apart / fly in, staggered by an order map. Each piece is a stamp of the layer clipped to its outline, so it carries exactly the pixels it covered (video keeps playing inside the shards, effects / blur / glow / blend mode / motion blur / track matte apply per piece). Up to and including startFrame the layer draws untouched. Frame-pure (seeded). Calling it again merges the options into the layer\'s current shatter; null removes it. One undo step.',
    params: [LAYER_ID, { name: 'options', type: '{ startFrame: number; mode?: "shatter" | "cards"; pieces?: number; seed?: number; impact?: [u, v]; impactComp?: [x, y]; force?: number; spin?: number; gravity?: number; radius?: number; fadeFrames?: number; cols?: number; rows?: number; order?: "leftToRight" | "topToBottom" | "diagonal" | "radial" | "random"; direction?: "out" | "in"; distance?: number; tileFrames?: number; stagger?: number; enabled?: boolean } | null',
      description: 'startFrame: comp frame of the impact (required the first time; moves with the clip). impact: layer box 0..1 (default [0.5, 0.5]) OR impactComp: comp px at startFrame (e.g. a tracked muzzle / bullet hit). Shatter: pieces 2..64 (default 24), force px/s (900), spin max deg/s (360), gravity px/s^2 (1800, comp down), radius layer px (0 = everything breaks), fadeFrames (45; shards hold full opacity for the first half; 0 = never fade). Cards: cols x rows <= 64 (8 x 8), order (leftToRight), direction out = fly apart / in = assemble (out), distance px (600), tileFrames (20), stagger frames across the grid (20).' }] },
  { id: 'editor.setLayerShatter', store: 'editor', method: 'setLayerShatter', undoable: true,
    description: 'Set (missing fields take the defaults, numbers are clamped) or remove (null) the shatter / card-dance modifier of an image / video / precomp / text layer (B101), raw: impactX / impactY in the layer box 0..1, startFrame a comp frame. agent.shatterLayer is the friendlier front (comp-px impact, validation, returns the piece count). One undo step.',
    params: [LAYER_ID, { name: 'shatter', type: '{ enabled?: boolean; mode?: "shatter" | "cards"; startFrame?: number; pieces?: number; seed?: number; impactX?: number; impactY?: number; force?: number; spin?: number; gravity?: number; radius?: number; fadeFrames?: number; cols?: number; rows?: number; order?: string; direction?: "in" | "out"; distance?: number; tileFrames?: number; stagger?: number } | null' }] },

  // ----- B54 pixel-block dissolve / build-on + 8-bit sparkle (core/pixelBlocks.ts, animation-templates/pixelSparkle.ts) -----
  { id: 'agent.liquidDrip', store: 'agent', method: 'liquidDrip', undoable: true,
    returns: '{ layerId, wrapped, effectType, params, keyPath, keys }',
    description: 'Liquid drip / melt (B61, r05 "ideas" melting into neon drips): the layer melts into liquid streams that run down from every bottom edge with a sideways wobble and, given a floor, bend and flow along it. Drip lengths differ per column (seeded), each drip head fades out; the streams take the colour of the letter above them and draw UNDER the original. A text / shape / video / lottie layer is first nested in a comp-sized precomp (B57, stays editable inside); image and precomp layers take it directly. With startFrame / endFrame the drip length is keyed 0 -> length on the ease (default the r05 measured melt [0.376, 0.12, 0.234, 0.97]); re-key it with editor.setKeyframes on the returned layerId, path keyPath ("effect.315.0"). Glow on the returned precomp layer gives the neon look. Undo: 1 step (2 when it wraps). Re-running replaces the drip.',
    params: [LAYER_ID, { name: 'options', type: '{ length: number; startFrame?: number; endFrame?: number; ease?: string | [number, number, number, number]; floorY?: number; floor?: number; spacing?: number; sway?: number; seed?: number; flow?: number; variance?: number }',
      description: 'length: drip length in comp px (required). floorY: floor line in comp px (or floor: 0..1 of the height; none = drips just fall). spacing: px between independent drips, about a stroke width (default 14). sway: sideways wobble px (default 6). seed (default 1). flow: along the floor, > 0 right, < 0 left (0..1 how hard it turns), 0 = outward from the frame centre (default). variance: 0..1 how much drip lengths differ; near 1 a wide bottom edge splits into separate drips with gaps (default 0.9).' }] },
  { id: 'agent.pixelBlockReveal', store: 'agent', method: 'pixelBlockReveal', undoable: true,
    returns: '{ maskId, maskIndex, region, blockSize, order, direction, keys }',
    description: 'Pixel-block dissolve ("out") or build-on ("in") on a masked layer (shape, text, image, video, lottieIcon): appends ONE intersect mask whose rectangle is the block grid region and whose keyed "blocks.progress" (0 -> 1) shows or hides whole seeded squares, rendered per pixel on the GPU. Frame-pure (seeded hash, scrubbing is identical). Edit later with editor.updateMaskProperty (path "blocks.size", "blocks.seed", "blocks.order", "blocks.angle", "blocks.jitter", "blocks.direction"; re-time by setting "blocks.progress" or calling this again on a fresh layer). One undo step.',
    params: [LAYER_ID, { name: 'options', type: '{ direction: "in" | "out"; startFrame: number; durationFrames: number; region?: { x: number; y: number; width: number; height: number }; blockSize?: number; order?: "random" | "directional" | "center"; angle?: number; jitter?: number; seed?: number; stepFrames?: number; name?: string }',
      description: 'region: comp px, top-left origin, default the whole comp (pass the layer box for directional / centre orders so the sweep spans the layer). blockSize px (default 16). angle: directional sweep in degrees (0 = left to right, 90 = top to bottom). jitter 0..1 (default 0.35). stepFrames 1 = new blocks every frame, 2 = on twos.' }] },
  { id: 'agent.pixelSparkle', store: 'agent', method: 'pixelSparkle', undoable: true,
    returns: '{ groupId, squareIds, cells, steps }',
    description: '8-bit sparkle: stepped, seeded squares that flicker and crawl in a ring around a target box (a word, a button) without covering it. Lands as editable layers: a group at the box centre holding `count` square shape layers with hold keys on position and opacity. Frame-pure. One undo step.',
    params: [{ name: 'options', type: '{ box: { x: number; y: number; width: number; height: number }; color: [r, g, b, a]; startFrame: number; durationFrames: number; count?: number; blockSize?: number; margin?: number; stepFrames?: number; density?: number; wander?: number; seed?: number; name?: string }',
      description: 'box: comp px, top-left origin. count default 12, blockSize 16, margin 3 blocks, stepFrames 2, density 0.6 (share of squares on per step), wander 0.65 (chance to crawl to a neighbouring cell instead of jumping).' }] },

  // ----- B51 cursor rig (animation-templates/cursorRig.ts) -----
  { id: 'agent.addCursor', store: 'agent', method: 'addCursor', undoable: true,
    returns: '{ cursorId, icons: { arrow, hand, ibeam, (+ the design icon if asked) }, frame, placement }',
    description: 'Add a pointer cursor: a group (its position = the hotspot: the arrow tip, the hand fingertip, the I-beam centre, the pen nib, the crosshair / rotate centre, the direct-select tip) holding an arrow, a hand and an I-beam icon (plus the B76 design-app icon pen / crosshair / rotate / directSelect / resize when that is the starting icon), one visible. On screen from `frame` to the comp end, stacked ABOVE every existing layer (placement "top"), so it can be added at any point of the build. Then script it with agent.cursorMoveTo / cursorClick / cursorIcon (author in time order; click ripples stack directly under the cursor). The icons may be renamed: the rig still finds them. One undo step.',
    params: [{ name: 'icon', type: 'string', optional: true, values: CURSOR_ICONS, description: 'Default arrow.' },
      { name: 'x', type: 'number', optional: true, description: 'Hotspot x (comp px), default the comp centre.' }, { name: 'y', type: 'number', optional: true },
      { name: 'frame', type: 'number', optional: true, description: 'First frame on screen (default 0).' },
      { name: 'color', type: '[r, g, b, a]', optional: true, description: 'Icon fill (default white, dark outline).' },
      { name: 'size', type: 'number', optional: true, description: 'Icon height in px (default 36).' },
      { name: 'name', type: 'string', optional: true },
      { name: 'placement', type: 'string', optional: true, values: ['top', 'fit'], description: '"top" (default) = own tracks above every layer; "fit" = timeline-drop rules: a free track above every layer visible at that time (B84), else a new top track.' },
      { name: 'rimColor', type: '[r, g, b, a]', optional: true, description: 'B76: icon outline colour (default near-black). color [0, 0, 0, 1] + rimColor [1, 1, 1, 1] = the macOS black arrow with a white rim (r11).' }] },
  { id: 'agent.cursorMoveTo', store: 'agent', method: 'cursorMoveTo', undoable: true,
    returns: '{ cursorId, from, to, startFrame, endFrame }',
    description: 'Move the cursor from wherever it is at `frame` to (x, y): two position keys with a ballistic ease-out (fast start, long settle; the template rig fitted as cubic-bezier [0.38, 1, 0.76, 1]) along a gentle arc (spatial tangents). It ARRIVES exactly at frame + durationFrames. Keys stay editable (timeline / graph editor / editor.setKeyframes on the group "transform.position"). One undo step.',
    params: [{ name: 'cursorId', type: 'string', description: 'The id agent.addCursor returned.' }, { name: 'frame', type: 'number', description: 'Frame the move starts.' },
      { name: 'x', type: 'number' }, { name: 'y', type: 'number' },
      { name: 'durationFrames', type: 'number', optional: true, description: 'Default from the distance like a real hand: 190 ms + 0.32 ms/px, clamped 220..450 ms.' },
      { name: 'ease', type: 'string | [number, number, number, number]', optional: true, catalog: 'easings', description: 'Any setKeyframes ease (named, CSS keyword, cubic-bezier quad, e.g. a measured one). Default ballistic.' },
      { name: 'arc', type: 'number', optional: true, description: 'Path bow as a fraction of the distance (default 0.08; negative bows the other way; 0 = straight).' }] },
  { id: 'agent.cursorClick', store: 'agent', method: 'cursorClick', undoable: true,
    returns: '{ cursorId, frame, rippleId, responseFrame }: make the clicked UI react at responseFrame (2 frames later reads as software)',
    description: 'Click: the cursor squashes (scale x squash exactly ON `frame`, pressed over 2 frames, released over 4) and, by default, an expanding ring ("Click ripple" layer) fades out at the hotspot. One undo step.',
    params: [{ name: 'cursorId', type: 'string' }, { name: 'frame', type: 'number' },
      { name: 'ripple', type: 'boolean', optional: true, description: 'Default true.' },
      { name: 'squash', type: 'number', optional: true, description: 'Scale factor at the click frame (default 0.82).' },
      { name: 'rippleColor', type: '[r, g, b, a]', optional: true, description: 'Ring colour (default white 90%).' }] },
  { id: 'agent.cursorIcon', store: 'agent', method: 'cursorIcon', undoable: true,
    returns: '{ cursorId, frame, from, icon }',
    description: 'Swap the cursor icon on `frame` (hold step on the icon opacities): e.g. hand over a button, I-beam over a text field; B76 design-app tools: pen (path drawing), crosshair (precision), rotate (rotation handle), directSelect (anchor / direct selection), resize (double arrow, centred). A design icon the rig lacks is added to it (returns addedIconId). One undo step.',
    params: [{ name: 'cursorId', type: 'string' }, { name: 'frame', type: 'number' }, { name: 'icon', type: 'string', values: CURSOR_ICONS }] },
  // ----- B76 design-tool UI kit (animation-templates/designKit.ts) -----
  { id: 'agent.addSelectionBox', store: 'agent', method: 'addSelectionBox', undoable: true,
    returns: '{ groupId, outlineId, handleIds, startFrame, endFrame, first: { center, width, height, rotation, corners }, last }',
    description: 'Design-app selection box (B76, r11): a 1 px blue outline on the target layer\'s oriented bounds plus white square handles on the corners (and edge midpoints), FOLLOWING the target on every frame of [startFrame, endFrame): it moves, rotates and resizes with it (parents, motion paths and point-pose morphs included, sampled from the real resolved frame). Lands as editable layers: a group (position = box centre, rotation = target rotation) holding the outline rectangle and the handles, with linear keys only where the target moves. Baked: re-run after re-timing the target. Targets: shapes (rectangle, ellipse, star, path / outlined glyph), images, videos; outline text first (editor.outlineTextLayer). Stacked under any cursor rig. One undo step.',
    params: [{ name: 'targetId', type: 'string' }, { name: 'startFrame', type: 'number', optional: true, description: 'Default the target in-point.' },
      { name: 'endFrame', type: 'number', optional: true, description: 'Exclusive; default the target out-point (at most 3600 frames).' },
      { name: 'options', type: '{ handles?: "all" | "corners" | "none"; color?: [r, g, b, a]; handleSize?: number; strokeWidth?: number; padding?: number; name?: string }', optional: true,
        description: 'Defaults: handles "all" (8), color blue [0.2, 0.52, 1, 1], handleSize 7 px, strokeWidth 1 px, padding 0.' }] },
  { id: 'agent.addAnchorSquares', store: 'agent', method: 'addAnchorSquares', undoable: true,
    returns: '{ groupId, squareIds, points, pointCount, startFrame, endFrame, firstPositions }',
    description: 'Anchor-point squares (B76, r11): a small white square with a blue rim on each chosen path vertex of a path / polygon / outlined-glyph layer, riding the vertex on every frame (point-pose morphs, rotation, parents). `highlight` vertices are filled blue (the selected / dragged anchor). Editable layers in a group, linear keys only where a vertex moves. One undo step.',
    params: [{ name: 'targetId', type: 'string' }, { name: 'startFrame', type: 'number', optional: true }, { name: 'endFrame', type: 'number', optional: true },
      { name: 'options', type: '{ points?: number[]; highlight?: number[]; color?: [r, g, b, a]; size?: number; strokeWidth?: number; name?: string }', optional: true,
        description: 'points: vertex indices (default all; read them with agent.getLayer shape.vertices). size 7 px.' }] },
  { id: 'agent.addReadout', store: 'agent', method: 'addReadout', undoable: true,
    returns: '{ groupId, backgroundId, textIds, size, startFrame, endFrame, sampleText: [{ start, middle, end }] }',
    description: 'Live number tooltip (B76, r11): a translucent rounded box whose lines count with the target ("dX: -157,70 px / dY: -2,00 px", "W: 18,95 px / H: 42,88 px", "Angle: 87,12 deg"). Every value is the MEASURED quantity of that frame (deltas against startFrame), stored as a B75 counter span with a per-frame samples table, so it is exact, keeps its font and stays editable. The box follows the target (top-left offset from its bottom-right, or from the dragged vertex), a cursor / any layer, or sits at a fixed point. One undo step.',
    params: [{ name: 'targetId', type: 'string' }, { name: 'startFrame', type: 'number', optional: true }, { name: 'endFrame', type: 'number', optional: true },
      { name: 'options', type: '{ preset?: "move" | "size" | "angle" | "position"; lines?: { label: string; quantity: "dx" | "dy" | "x" | "y" | "w" | "h" | "angle" | "dangle" | "scale"; unit?: string; point?: number }[]; follow?: "target" | string | [x, y]; offset?: [dx, dy]; decimals?: number; decimalMark?: "." | ","; fontSize?: number; fontFamily?: string; textColor?: [r, g, b, a]; background?: [r, g, b, a]; padding?: number; name?: string }', optional: true,
        description: 'preset move = dX / dY, size = W / H, angle = Angle (rotation delta with a degree sign), position = X / Y (default move); lines overrides it (point = measure that vertex, not the box centre). follow default "target"; a cursorId keeps it beside the pointer. offset [14, 14] px. decimals 2, decimalMark "," (European, as in r11), fontSize 15, Inter, text dark grey, background light grey 85%.' }] },
  { id: 'agent.addGuideLine', store: 'agent', method: 'addGuideLine', undoable: true,
    returns: '{ lineId, startFrame, endFrame, from, to }',
    description: 'Thin guide line whose two ends follow points on every frame (B76, r11): the pen rubber band from the last anchor to the cursor, a magenta "Line Extension" guide along a path segment (extend), the vertical smart guide through a centre. An end is a fixed [x, y] or { layerId, point? }: a shape\'s centre / top / bottom edge midpoint or a path vertex, sampled from the resolved frame; a group (a cursor) by its position = the hotspot. One rectangle layer with sparse linear keys. Stacked under any cursor rig. One undo step.',
    params: [{ name: 'startFrame', type: 'number', optional: true }, { name: 'endFrame', type: 'number', optional: true, description: 'Exclusive; default the comp end.' },
      { name: 'options', type: '{ from: [x, y] | { layerId: string; point?: "center" | "top" | "bottom" | number }; to: [x, y] | { layerId: string; point?: "center" | "top" | "bottom" | number }; extend?: number; color?: [r, g, b, a]; width?: number; name?: string }',
        description: 'extend: px past both ends (0). color default design blue [0.2, 0.52, 1, 1] (smart guides: magenta [0.86, 0.16, 0.82, 1]); width 1 px.' }] },
  // ----- B81 3D card swarm (core/cardSwarm.ts + animation-templates/cardSwarm.ts) -----
  { id: 'agent.addCardSwarm', store: 'agent', method: 'addCardSwarm', undoable: true,
    returns: '{ clusterId, cardIds, items: [{ id, kind: "card" | "pill", index, partIds, source?, position (local [x, y, z]), world, rotation [rx, ry, rz], width, height, variant }], layerCount, hiddenSourceIds, layout: { minSpacing, minDistance, relaxed }, volume, startFrame, endFrame, cluster: { yawKeys, yawAtStart, yawAtEnd } }',
    description: '2.5D card swarm in ONE call and ONE undo step (B81, r10 S10): about 16 flat UI cards + 12 prompt pills scattered at different depths inside a volume, all 3D layers parented to one 3D cluster group whose yaw ORBITS them about the volume centre (true 3D parenting: near and far cards slide in opposite directions, the painter depth order follows the turn). The layout is seeded and pure (same seed = identical swarm, no overlaps closer than minSpacing, every centre inside the volume, camera-facing planes with a small random tilt). Cards cycle through `sources` (image / shape / precomp / text layer ids are duplicated, image asset ids become image layers; source layers are hidden), or with no sources become placeholder UI cards (light #f7f5f5 / dark #1c1c1e rounded rects with an accent chip, a title bar and a content block printed on them). Pills are violet rounded pills with the r10 prompt labels. Everything stays ordinary editable layers: retime the cluster with setKeyframes "transform.rotationY" on clusterId, move a card with updateLayerProperty "transform.position" / "transform.positionZ" on its id. Add a camera (editor.addCameraLayer + editor.cameraMove) for the dolly / tilt. Stacked under any cursor rig.',
    params: [
      { name: 'count', type: 'number', optional: true, description: 'UI cards (default 16; pills come on top of this, options.pills).' },
      { name: 'seed', type: 'number', optional: true, description: 'Layout seed (default 1). Same seed + same params = byte-identical swarm.' },
      { name: 'sources', type: 'string[]', optional: true, description: 'Layer ids and / or image asset ids (agent.importImage) the cards cycle through, sized to the card width keeping their aspect. Omit for placeholder UI cards.' },
      { name: 'volume', type: '{ center?: [x, y, z]; size?: [width, height, depth]; shape?: "box" | "ellipsoid" }', optional: true,
        description: 'Comp px; z + = away from the camera. Default: centre (W/2, H/2, 540), size (1.1 W, 1.05 H, 1080), box: every card at or behind the z = 0 plane (1:1 under the default camera).' },
      { name: 'cluster', type: '{ yawFrom?: number; yawTo?: number; startFrame?: number; endFrame?: number; ease?: string | [number, number, number, number]; yawKeys?: { frame: number; value: number; ease?: string | [number, number, number, number] }[]; yaw?: number; pitch?: number; pitchKeys?: { frame: number; value: number; ease?: string | [number, number, number, number] }[] }', optional: true,
        description: 'Cluster orbit (degrees). yawFrom -> yawTo between startFrame and endFrame (default the swarm clip) with ease (default easeInOut [0.42, 0, 0.58, 1]); r10 S10: { yawFrom: -20, yawTo: 15, startFrame: 0, endFrame: 31 }. yawKeys = full control (setKeyframes specs). yaw = static yaw, pitch = static tilt about X (pitchKeys to animate it). Omitted = static, facing the camera.' },
      { name: 'options', type: '{ pills?: number; labels?: string[] | false; minSpacing?: number; tilt?: number; cardWidth?: [min, max]; cardAspect?: [min, max]; pillWidth?: [min, max]; pillHeight?: number; cardDepth?: [a, b]; pillDepth?: [a, b]; lightShare?: number; detail?: "full" | "plain"; startFrame?: number; endFrame?: number; hideSources?: boolean; labelFontFamily?: string; maxAttempts?: number; name?: string }', optional: true,
        description: 'pills: default 0.75 x count without sources (12 for 16 cards), 0 with sources. labels: pill texts, cycled (default the r10 prompts; false = bare pills). minSpacing: min centre distance px (default 0.55 x the cube root of volume / items). tilt: max random out-of-plane tilt deg (default 8). cardWidth [300, 440] px, cardAspect (height / width) [0.6, 0.78], pillWidth [300, 420] (grown to fit the label), pillHeight 58 (sizes scale with the comp). cardDepth / pillDepth: depth band as fractions of the volume depth, 0 = near face (pills default [0, 0.55]: in front, as in r10). lightShare: share of light cards (0.5). detail "plain" = one layer per card (no printed bars / labels). startFrame / endFrame: the clip (default the whole comp). hideSources (default true) hides the source layers. maxAttempts: placement candidates per card (80).' },
      { name: 'name', type: 'string', optional: true, description: 'Cluster name (default "Card swarm"); cards are "<name> card N" / "<name> pill N".' },
    ] },
  { id: 'agent.addGuideLabel', store: 'agent', method: 'addGuideLabel', undoable: true,
    returns: '{ labelId, lineId, startFrame, endFrame, position }',
    description: 'Smart-guide label (B76, r11): a small magenta word ("anchor", "center", "Line Extension", "Shift+X") above a point, optionally with a 1 px pin line to it. Static at (x, y), or following a target\'s centre / top edge / one vertex on every frame. Editable text (+ line) layers. One undo step.',
    params: [{ name: 'text', type: 'string' }, { name: 'startFrame', type: 'number', optional: true }, { name: 'endFrame', type: 'number', optional: true },
      { name: 'options', type: '{ targetId?: string; point?: "center" | "top" | number; x?: number; y?: number; offset?: [dx, dy]; line?: boolean; color?: [r, g, b, a]; fontSize?: number; fontFamily?: string; name?: string }', optional: true,
        description: 'Without targetId the label sits at (x, y) + offset (default the comp centre). offset default [0, -16] (above). color magenta [0.86, 0.16, 0.82, 1], fontSize 13, Inter medium.' }] },
  // ----- B82 typing prompt box (animation-templates/promptBox.ts) -----
  { id: 'agent.addPromptBox', store: 'agent', method: 'addPromptBox', undoable: true,
    returns: '{ groupId, boxId, textId, placeholderId, sendId, sendArrowId, rowIds, flashId, refillId, content, typing: { startFrame, endFrame, frames }, box: { x, y, width, height, left, top, right, bottom, radius }, sendCenter: [x, y], sendFrame, fontSize, caretPath: [{ frame, x, y, left }], warnings? }: aim agent.cursorMoveTo / cursorClick at sendCenter on sendFrame',
    description: 'Typing prompt / search box in ONE call (B82; r10 S7 / S11 / S12, r06 S2, r04 S1): a rounded box (theme dark #241e21 / light white, or explicit colours), a placeholder that shows until the first keystroke, the typed text with a per-character typing schedule (cps, durationFrames or explicit frames, with an eased typing RATE), an optional arrival colour (each new character arrives pink and turns white over arrivalFrames), a caret riding the type-on head (solid or a vertical gradient, blinking before / after), a round send button with an up arrow (press squash 100 -> 85 -> 100 % on sendFrame), an optional chip row ("+", "Attach", "Themes"), an optional send flash (gradient overlay, then the fill wipes back from the left) and an entrance (pop, or slideFromRight: slides in from the right and widens as it lands, r10 S11). align "center" types centred so the line grows both ways; autoGrow makes the box width follow the typed line; mask makes a password field (asterisks). Lands as ordinary editable layers in a group (retime keys in the timeline, recolour with updateLayerProperty, retype with agent.setTextContent + agent.setTextTyping). Stacked under any cursor rig. One undo step.',
    params: [
      { name: 'x', type: 'number', optional: true, description: 'Box centre x (default comp centre; with autoGrow + left align the left edge stays put).' },
      { name: 'y', type: 'number', optional: true, description: 'Box centre y (default comp centre).' },
      { name: 'width', type: 'number', optional: true, description: 'Box width px (default half the comp width; with autoGrow the minimum).' },
      { name: 'height', type: 'number', optional: true, description: 'Default 2.6 x fontSize (4.8 x with a chip row).' },
      { name: 'radius', type: 'number', optional: true, description: 'Corner radius px (default a pill: height / 2; r10 S11 uses 36).' },
      { name: 'theme', type: 'string', optional: true, values: ['light', 'dark'], description: 'light (default) = white box, hairline border, #111 text; dark = #241e21 box, #f3eeed text.' },
      { name: 'fill', type: '[r, g, b, a] | "#rrggbb"', optional: true, description: 'Box colour (overrides the theme).' },
      { name: 'textColor', type: '[r, g, b, a] | "#rrggbb"', optional: true },
      { name: 'placeholderColor', type: '[r, g, b, a] | "#rrggbb"', optional: true },
      { name: 'placeholder', type: 'string', optional: true, description: 'Grey hint shown until the first keystroke.' },
      { name: 'text', type: 'string', description: 'What gets typed.' },
      { name: 'startFrame', type: 'number', optional: true, description: 'Frame the box appears / its entrance starts (default 0).' },
      { name: 'endFrame', type: 'number', optional: true, description: 'Clip end, exclusive (default the comp end).' },
      { name: 'typing', type: '{ startFrame?: number; cps?: number; durationFrames?: number; frames?: number[]; ease?: string | [x1, y1, x2, y2] }', optional: true,
        description: 'Default: starts after the entrance (startFrame + entranceFrames, or + 6 without one) at 24 chars / s. durationFrames: first char on startFrame, last on startFrame + durationFrames - 1. frames: one absolute frame per character. ease shapes the typing RATE.' },
      { name: 'caret', type: '{ color?: [r, g, b, a] | "#hex"; gradient?: [top, bottom]; blink?: number | boolean; shape?: "bar" | "block" | "underline"; width?: number; height?: number; gap?: number } | false', optional: true,
        description: 'Default a bar in the text colour, 8% of the font size wide, 1.12 x tall, right on the head (gap 0 px), 1 blink / s before and after typing (solid while typing; the blink restarts ON at the last keystroke). gradient [top, bottom] = r10 blue -> pink ["#6175ce", "#e85aa0"]. false = no caret.' },
      { name: 'arrivalColor', type: '[r, g, b, a] | "#rrggbb"', optional: true, description: 'Each new character arrives in this colour and fades to textColor (r10 S11: "#e780f6").' },
      { name: 'arrivalFrames', type: 'number', optional: true, description: 'Frames of that fade (default 4).' },
      { name: 'autoGrow', type: 'boolean | { maxWidth?: number }', optional: true, description: 'The box width follows the typed line (baked keys), never below width.' },
      { name: 'buttons', type: '{ send?: boolean; row?: string[] }', optional: true, description: 'send (default true): round button with an up arrow at the right; row: chip labels under the text, e.g. ["+", "Attach", "Themes"] (r10 S7).' },
      { name: 'sendFrame', type: 'number', optional: true, description: 'Send press: the button squashes to 85 % on sendFrame + 1, back by + 4 (r10 S11 f462). Click the cursor on this frame.' },
      { name: 'flash', type: 'boolean | { colors?: ([r, g, b, a] | "#hex")[] }', optional: true, description: 'With sendFrame: a gradient overlay (default blue / violet / orange) fades in over 2 frames, then the box fill wipes back from the left (sendFrame + 9 .. + 21).' },
      { name: 'entrance', type: 'string', optional: true, values: ['none', 'pop', 'slideFromRight'], description: 'pop = scale 0.82 -> 1 backOut + fade; slideFromRight = slides in from the right (0.55 x width) and widens 62 -> 100 % as it lands, easeOutCubic, fading in over 6 frames (r10 S11).' },
      { name: 'entranceFrames', type: 'number', optional: true, description: 'Default 18 (slideFromRight) / 10 (pop).' },
      { name: 'mask', type: 'boolean | string', optional: true, description: 'Password field: true = one "*" per character, or the mask character.' },
      { name: 'align', type: 'string', optional: true, values: ['left', 'center'], description: 'left (default) or center: centred typing grows both ways (r10 S4).' },
      { name: 'fontSize', type: 'number', optional: true, description: 'Default 30 px.' },
      { name: 'fontFamily', type: 'string', optional: true, catalog: 'fontFamilies', description: 'Default Inter.' },
      { name: 'fontWeight', type: 'number', optional: true, description: 'Default 400.' },
      { name: 'name', type: 'string', optional: true, description: 'Group name (default "Prompt box"); parts are named after it.' },
    ] },
  // ----- B38 glass material -----
  { id: 'editor.setShapeGlass', store: 'editor', method: 'setShapeGlass', undoable: true,
    description: 'Frosted / liquid glass on a shape layer (rectangle, rounded rect, circle, star or path): the composite BELOW the shape is brightened / saturated, blurred and mixed back inside the shape outline (corners follow the radius), the rim bends the backdrop outward like a lens edge and catches a highlight from lightAngle. The shape still draws on top: give it a low-alpha fill as the tint (e.g. [1, 1, 1, 0.08] or [0, 0, 0, 0.1]) and a 1 px light stroke as the hairline edge, or fill alpha 0 for pure glass. A partial patch over the current glass (or the defaults); numbers for blur / refraction / highlight / lightAngle set their base value and keep their keys: animate them with setKeyframes "glass.blur" / "glass.refraction" / "glass.highlight" / "glass.lightAngle" (a rotating lightAngle sweeps the edge light). null removes the glass. One undo step. Not on 3D, corner-pinned or matte layers.',
    params: [LAYER_ID, { name: 'glass', type: '{ blur?: number; refraction?: number; highlight?: number; lightAngle?: number; edgeWidth?: number; brightness?: number; saturation?: number; enabled?: boolean } | null',
      description: 'blur px 0..200 (default 18); refraction px -200..200 (default 8, rim bend, positive pulls the scene from just outside the edge inward); highlight 0..1 (default 0.35); lightAngle degrees, screen Y down (default -120 = from the upper left); edgeWidth px of the bent / lit rim band (default 16); brightness / saturation -1..1 on the backdrop (defaults 0.06 / 0.15).' }] },

  // ----- B58 gradient-blob field (patterns/blobField.ts) -----
  { id: 'editor.addBlobField', store: 'editor', method: 'addBlobField', undoable: true, returns: 'the new layer id (also selected)',
    description: 'Add a gradient-blob field as ONE editable layer (a generative pattern of type blobField), instead of hand-placing blurred ellipses. mode "field" = a full-frame mesh gradient: seeded soft colour blobs drift on slow loops and blend into each other (Lovable / Stripe style backgrounds, the field inside a button or a cursor). mode "floor" = a billowing cloud floor: a lumpy soft top edge rising from the bottom, the colour running from the first colour at the edge to the last at the bottom, transparent above the edge (the blue-to-white glow under a dark UI). Frame-pure and seeded: scrubbing and export match. Defaults: covers the whole composition. Key the rise / fade with setKeyframes on transform.position / transform.opacity; size, warp and contrast are also keyable as patternAnim.scale / patternAnim.warp / patternAnim.contrast. One undo step.',
    params: [{ name: 'opts', type: '{ mode?: "field" | "floor"; colors?: (string | [r, g, b, a])[]; count?: number; seed?: number; size?: number; speed?: number; warp?: number; contrast?: number; floor?: number; lumps?: number; softness?: number; billow?: number; x?: number; y?: number; width?: number; height?: number; name?: string }', optional: true,
      description: 'colors: up to 8, hex strings or [r, g, b, a] 0..1 (field: blob i = colors[i mod n]; floor: ramp from the edge to the bottom). count 1..16 blobs (default 7). seed: integer layout seed. size: blob size multiplier (default 1). speed: drift speed (default 1; 0 = still). warp: flowing deformation 0..4 (field default 0.35, floor 0.2). contrast: colour contrast (default 0). floor: top edge height as a fraction of the layer height from the bottom (floor mode default 0.4). lumps: edge lumpiness (default 0.12). softness: blob blend / edge feather 0.05..4 (default 1). billow: puff noise inside the floor (default 0.35). x / y: centre, width / height: size in comp px (default the composition).' }] },
  { id: 'editor.setBlobField', store: 'editor', method: 'setBlobField', undoable: true,
    description: 'Change a blob field made by editor.addBlobField (any pattern layer becomes a blob field): same options as addBlobField minus placement. Unlisted options keep their value; mode "field" sets floor 0, mode "floor" restores a floor. size / warp / contrast set the base of the keyable knobs (their keyframes stay). One undo step.',
    params: [{ name: 'layerId', type: 'string' },
      { name: 'patch', type: '{ mode?: "field" | "floor"; colors?: (string | [r, g, b, a])[]; count?: number; seed?: number; size?: number; speed?: number; warp?: number; contrast?: number; floor?: number; lumps?: number; softness?: number; billow?: number }' }] },
];

// ---------------------------------------------------------------------------------------------
// Features
// ---------------------------------------------------------------------------------------------

export const AGENT_FEATURES: readonly AgentFeature[] = [
  // composition
  { id: 'composition.project', area: 'composition', name: 'Create a project',
    description: 'Start a new local project (16:9 long form or 9:16 short form) and open it in the editor.',
    ui: 'Dashboard > New Project (pick Long form / Short form)', actions: ['agent.createProject'], status: 'shipped' },
  { id: 'composition.open-project', area: 'composition', name: 'Continue an earlier project',
    description: 'List the local projects in this browser and re-open one, so an agent can pick up where it left off (after a reload, or the next day).',
    ui: 'Dashboard > click a project card', actions: ['agent.listProjects', 'agent.openProject'], status: 'shipped' },
  { id: 'composition.clip-length', area: 'composition', name: 'New layers span the composition',
    description: 'Make every new layer as long as the composition instead of a 4-second clip (agent sessions: create_project clipLength "comp").',
    ui: 'Agent / MCP only (the UI adds 4 s clips; drag a clip end to stretch it)', actions: ['agent.createProject', 'editor.setDefaultClipLength'], status: 'shipped' },
  { id: 'composition.settings', area: 'composition', name: 'Composition size, fps and duration',
    description: 'Set the frame size (e.g. 1920x1080 or 1080x1920), frame rate and minimum duration.',
    ui: 'File > Project Settings... (or the composition settings in the Inspector with nothing selected)',
    actions: ['editor.setCompositionSize', 'editor.setCompositionSetting'], status: 'shipped' },
  { id: 'composition.background', area: 'composition', name: 'Background layers',
    description: 'Solid / gradient background stack behind every layer.', ui: 'Inspector with nothing selected > Background',
    actions: ['editor.addBackgroundLayer', 'editor.updateBackgroundLayer'], status: 'shipped' },
  { id: 'composition.playback', area: 'composition', name: 'Playhead and preview',
    description: 'Scrub, play and pause the WebGPU preview.', ui: 'Timeline playhead; Space to play/pause',
    actions: ['agent.seek', 'agent.play', 'agent.pause'], status: 'browser-gated', notes: 'Preview renders through WebGPU.' },
  { id: 'composition.markers', area: 'composition', name: 'Timeline markers',
    description: 'Named markers / ranges on the timeline.', ui: 'Right-click the timeline ruler > Add Marker',
    actions: ['editor.addMarker'], status: 'shipped' },
  { id: 'composition.scenes', area: 'composition', name: 'Scenes',
    description: 'Multiple top-level scenes in one project.', ui: 'Toolbar > Scene > New Scene / scene switcher',
    actions: ['editor.createScene', 'editor.switchScene'], status: 'shipped' },
  { id: 'composition.undo', area: 'composition', name: 'Undo / redo',
    description: 'Every editing action is one history command.', ui: 'Edit > Undo (Ctrl+Z) / Redo (Ctrl+Shift+Z)',
    actions: ['history.undo', 'history.redo'], status: 'shipped' },

  // layers
  { id: 'layers.edit', area: 'layers', name: 'Select, rename, delete, duplicate, reorder',
    description: 'Core layer management and any property edit by dot-path.',
    ui: 'Canvas / timeline selection; Edit menu; Object > Bring to Front / Send to Back; Inspector fields',
    actions: ['agent.getLayer', 'editor.selectLayer', 'editor.selectAllLayers', 'editor.deselectAll', 'editor.updateLayerProperty', 'editor.renameLayer', 'editor.removeLayer', 'editor.removeLayers', 'editor.duplicateSelection', 'editor.reorderLayers', 'agent.bringToFront'],
    status: 'shipped' },
  { id: 'layers.groups-parenting', area: 'layers', name: 'Groups, parenting and anchor point',
    description: 'Group layers, parent one layer to another, move the pivot.',
    ui: 'Object > Group (Ctrl+G) / Ungroup; Inspector > Anchor tab (pivot). Parenting has no UI control yet: agent-only via setLayerParent',
    actions: ['editor.createGroup', 'editor.ungroupSelection', 'editor.setLayerParent', 'editor.setLayerAnchor'], status: 'shipped' },
  { id: 'layers.timing', area: 'layers', name: 'Clip timing',
    description: 'Slide, trim and split clips; set a video clip\'s source range, speed and direction; magnetic or free tracks.',
    ui: 'Drag clips in the timeline; drag clip edges to trim; right-click a clip > Split at Playhead (Ctrl+Shift+S); the Compression button on a track header (packed or free positioning); Inspector > Speed; right-click a clip > Speed / Duration',
    actions: ['agent.setClipTiming', 'editor.moveClipInTime', 'editor.setTrackCompressed', 'editor.trimSplit'], status: 'shipped',
    notes: 'B65: agent placement is exact. Video tracks are magnetic by default (clips packed from frame 0); agent.setClipTiming and editor.moveClipInTime turn the clip\'s track absolute first, so a clip put at frame 114 stays there through later imports, edits and a reload. Typing a layer\'s "inPoint" with editor.updateLayerProperty does the same. Keyframes are comp frames: setClipTiming moves them with the clip (moveKeyframes: false keeps them), moveClipInTime does not.' },

  // text
  { id: 'text.add', area: 'text', name: 'Text layers',
    description: 'Point or paragraph text with per-span font, weight, size, colour, stroke, letter spacing, line height.',
    ui: 'Canvas toolbar > Text (T), click the canvas and type; style in Inspector > Text',
    actions: ['editor.addText', 'editor.createQuickText', 'agent.setTextContent', 'agent.measureText', 'agent.measureString', 'agent.placeText', 'editor.updateLayerProperty'], status: 'shipped' },
  { id: 'text.animators', area: 'text', name: 'Text animators (range selectors)',
    description: 'After-Effects-style per-character / word / line animators driven by a range selector: type-on, fade, pop, cascade, slide, rise, blur, tumble, scatter, colour wave, delete. Split by character, character excluding spaces, word or line; deltas for position, scale, rotation, 3D rotation, blur, opacity, tracking in em (tracking burst), fill colour, skew and seeded scatter; selector shapes (ramp up/down, triangle, round, smooth, square) with ease high/low, seeded randomize order and keyframable start / end / offset; animators stack. Works on multi-line, wrapped and fixed-box text.',
    ui: 'Select a text layer > Inspector (properties) > Animators section > pick a preset (edit split, deltas incl. Tracking em, selector shape / ease / reveal timing there)',
    actions: ['agent.applyTextAnimatorPreset', 'editor.updateLayerProperty', 'editor.setKeyframes'], status: 'shipped',
    notes: 'Glyphs land exactly where the static text draws (multi-line, wrapped, fixed / fixedWidth boxes, left / centre / right). Reveal presets hide every unit (the first included) until their start frame. Defaults match the UI: start frame 0, 30 frames. Full control: editor.updateLayerProperty(layerId, "animators", TextAnimator[]) with splitMode character|characterNoSpaces|word|line and delta {position, scale, rotation, rotationX, rotationY, blur, opacity, tracking, fillColor [r,g,b,a], skew (deg), scatter [x,y] px}; selector {randomizeOrder, seed} for a seeded order. Keyframe the selector with editor.setKeyframes(layerId, "animators.<i>.start" | ".end" | ".offset", keys). Layer path reflowHidden: true re-centres a line on its visible glyphs (centred type-on / delete). With the layer motion blur switch on, each glyph streaks with its own animator motion.' },
  { id: 'text.mixed-styles', area: 'text', name: 'Mixed styles / accent word',
    description: 'One word (or any character range) of a text in its own font, weight, italic and colour, e.g. an italic-serif accent word in a kinetic title. Works with text animators.',
    ui: 'Select a text layer > Inspector > Font > Accent (pick the word, then its font / italic / colour)',
    actions: ['editor.styleTextWord', 'editor.styleTextRange', 'editor.clearTextStyles'], status: 'shipped',
    notes: 'Drawn per glyph (single-line, multi-line and wrapped text). Editing the base font / colour in the Inspector restyles every base span and keeps the accent. agent.setTextContent resets to one style.' },
  { id: 'text.fonts', area: 'text', name: 'Font library + font import',
    description: 'Bundled OFL families (incl. Inter 400-700, Inter Tight, Archivo Expanded wide grotesque, Montserrat Alternates, Unbounded, Nunito, Instrument Serif + true italic, Playfair Display + true italic, Damion script, VT323 / Silkscreen pixel, Space Mono) and importing any WOFF2 / WOFF / TTF / OTF. A weight between bundled ones resolves to the nearest face like CSS (500 -> 500 or 400, 600 -> 600 or 700); italic uses a true italic face when bundled, else a synthesized oblique.',
    ui: 'Select a text layer > Inspector > Font > Family (grouped list; the upload button imports a font file)',
    actions: ['agent.importFont', 'agent.measureString', 'editor.updateLayerProperty', 'editor.styleTextWord'], status: 'shipped',
    notes: 'Family names: listFeatures().catalogs.fontFamilies (bundled weights / italics per family in each description; the in-page window.__ffxAgent.listFeatures() also lists fonts imported in this browser). Set the face with editor.updateLayerProperty(layerId, "content.spans.0.style.fontFamily" | "content.spans.0.style.fontWeight" | "content.spans.0.style.fontStyle", value). New families load on first use; renderFrame / exportMp4 / seek / measureString wait for them. MCP: import_font {path, family?}. Imported fonts live in the browser font library, not inside the .ffx project file.' },
  { id: 'text.caret', area: 'text', name: 'Typing caret',
    description: 'A bar (I-beam), block or underline caret that sits right after the last revealed glyph and rides a type-on frame by frame; solid while typing, blinking before and after; colour, size, gap, rounded corners, visible window.',
    ui: 'Agent / MCP: agent.setTextCaret (Inspector control: not yet)',
    actions: ['agent.setTextCaret', 'editor.updateLayerProperty'], status: 'shipped',
    notes: 'Lives in layer.caret (TextCaret in src/core/types.ts), resolved as one rectangle stamp (core/textCaret.ts), frame-pure. Single-line text only (like per-glyph animators); not on text-on-path. Pair with agent.applyTextAnimatorPreset(layerId, "type-on", start, duration). Block caret = style "block" (e.g. lime [0.6, 0.85, 0.16, 1]).' },
  { id: 'shapes.conic-gradient', area: 'shapes', name: 'Conic (angular) gradient fill / stroke',
    description: 'A colour sweep around a centre on any shape fill or stroke: hue wheels, progress rings, radar sweeps, metallic cones. Spin it by keying the layer rotation.',
    ui: 'Select a shape > Inspector > Material > Conic', actions: ['editor.addShapeLayer', 'editor.updateLayerProperty', 'editor.setKeyframes'], status: 'shipped',
    notes: 'materialConfig (fill) / strokeMaterialConfig (stroke) = { enabled: true, layers: [{ id, type: "conic", angle?: deg (0 = 12 o\'clock, clockwise), centerX?: 0..1, centerY?: 0..1, blendMode: "normal", opacity: 100, colorStops: [{ id, color: "#rrggbb", opacity: 100, position: 0..100 }] }] }. Repeat the first stop at 100 for a seamless wheel.' },
  { id: 'text.style-keys', area: 'text', name: 'Hold-keyed typeface switch',
    description: 'A word that snaps through typefaces, weights or italic on chosen frames (type-specimen cuts, "which font?" beats), the layout re-flowing at each switch.',
    ui: 'Agent / MCP only (lives in layer.styleKeys)', actions: ['agent.setTextStyleKeys'], status: 'shipped' },
  { id: 'text.counter', area: 'text', name: 'Number counter on a styled text layer',
    description: 'Counts views, followers, prices or percentages up (or down) inside a styled text layer: separators, decimals, compact 10K / 1.2M, prefix / suffix, any ease, stepped or smooth.',
    ui: 'Agent / MCP only (lives in layer.counter)', actions: ['agent.setTextCounter'], status: 'shipped',
    notes: 'The counter rewrites one span per frame before layout, so measure_text / placeText measure the stored text: set the counter after placing, or place with the widest value as content.' },
  { id: 'text.decode', area: 'text', name: 'Text decode / scramble reveal',
    description: 'Characters flicker through random glyphs before resolving (hacker text).',
    ui: 'Select a text layer > Inspector > Animators section > Decode', actions: ['agent.applyTextDecode'], status: 'shipped' },
  { id: 'text.explode', area: 'text', name: 'Explode text into layers',
    description: 'Split text into separate per-character / word / line layers with a stagger, for hand animation.',
    ui: 'Select a text layer > Inspector > Motion Control tab > Split Mode + Stagger Delay > Explode', actions: ['editor.explodeTextLayer'], status: 'shipped' },
  { id: 'text.outline', area: 'text', name: 'Outline text to paths',
    description: 'Convert text into editable vector shapes.', ui: 'Path > Outline Text (Ctrl+Shift+O)',
    actions: ['editor.outlineTextLayer'], status: 'shipped' },
  { id: 'text.animated-properties', area: 'text', name: 'Animated font size / tracking / line height',
    description: 'Keyframe text size, letter spacing, line height and stroke width.',
    ui: 'Inspector > Text > stopwatch next to the field',
    actions: ['editor.addKeyframe'], status: 'shipped', notes: 'Paths: animOverrides.fontSize, animOverrides.letterSpacing, animOverrides.lineHeight, animOverrides.strokeWidth.' },
  { id: 'text.path', area: 'text', name: 'Text on a path',
    description: 'Flow text along a path layer.', ui: 'Select a text layer > Inspector > Animators section > Text Path',
    actions: ['editor.updateLayerProperty'], status: 'shipped', notes: 'Field "textPath" (TextPathBinding in src/core/types.ts).' },

  // shapes
  { id: 'shapes.add', area: 'shapes', name: 'Shapes',
    description: 'Rectangles (rounded), ellipses, stars, polygons with fill, stroke, gradients and materials.',
    ui: 'Canvas toolbar > Rectangle (R) / Ellipse (E) / Star / Polygon, drag on canvas',
    actions: ['editor.addShapeLayer', 'editor.addRectangle', 'editor.addCircle', 'editor.addStar', 'editor.addPolygon', 'editor.addShapeWithDimensions'], status: 'shipped',
    notes: 'Agents: use editor.addShapeLayer (explicit size, fill, radius, name, no default stroke).' },
  { id: 'shapes.modifiers', area: 'shapes', name: 'Path modifiers (Trim Paths, Offset, Roughen, Pucker & Bloat)',
    description: 'Non-destructive outline modifiers; Trim Paths gives line draw-on animation.',
    ui: 'Select a shape > Inspector > Path Modifiers > add', actions: ['editor.addShapeModifier', 'editor.addKeyframe', 'agent.setTrimStartAngle'], status: 'shipped' },
  { id: 'shapes.morph', area: 'shapes', name: 'Shape morph',
    description: 'Morph a shape through outlines (rect, rounded rect, ellipse, star, polygon, free points with bezier handles, SVG path data, another shape layer such as an outlined letter) with an ease per morph and automatic correspondence so outlines do not twist; different vertex counts AND different contour counts (holes, islands: logo to letter to heart) morph.',
    ui: 'Select a pen path > Inspector > Path Animation > Add Pose at the playhead (poses morph linearly in the UI; eases and parametric poses are agent / MCP: editor.setShapeMorph)',
    actions: ['editor.setShapeMorph'], status: 'shipped',
    notes: 'Pixel-proven headless by npm run gpu:anim-props and (B83 contours, SVG poses, layer poses) npm run gpu:shape-contours. Combine with transform keys (scale / rotation) and colour keys (shape.fillColor) for the heavy-morph look.' },
  { id: 'shapes.repeater', area: 'shapes', name: 'Shape repeater',
    description: 'Copies of a shape with accumulating offset / rotation / scale (radial arrays, spirals).',
    ui: 'Inspector (shape) > Repeater toggle', actions: ['editor.toggleShapeRepeater'], status: 'shipped' },
  { id: 'shapes.dash', area: 'shapes', name: 'Dashed strokes', description: 'Dash pattern on shape strokes.',
    ui: 'Inspector (shape) > Stroke > Dash', actions: ['editor.setShapeDash'], status: 'shipped' },
  { id: 'shapes.paths', area: 'shapes', name: 'Pen paths, convert to path, booleans',
    description: 'Pen / pencil drawing, object to path, union / difference / intersection / exclusion.',
    ui: 'Canvas toolbar > Pen (P) / Pencil; Path menu > Object to Path, Union, Difference, Intersection, Exclusion',
    actions: ['editor.convertShapeToPath', 'editor.booleanSelectedShapes'], status: 'shipped', notes: 'Pen drawing itself is pointer-driven (UI only).' },

  // keyframes
  { id: 'keyframes.basic', area: 'keyframes', name: 'Keyframes',
    description: 'Keyframe any animatable property (position, scale, rotation, opacity, sizes, modifier params).',
    ui: 'Inspector > stopwatch icon next to a property; keyframes appear in the timeline',
    actions: ['editor.addKeyframe', 'editor.deleteKeyframes'], status: 'shipped' },
  { id: 'keyframes.easing', area: 'keyframes', name: 'Easing and the graph editor',
    description: 'Linear / bezier / hold / spring interpolation plus 31 named eases (back, elastic, bounce, expo...).',
    ui: 'Select keyframes > right-click > Easing; graph editor in the timeline',
    actions: ['editor.setKeyframes', 'editor.setKeyframeInterpolation', 'editor.setKeyframeEasing'], status: 'shipped',
    notes: 'Agents: editor.setKeyframes writes every key + its own ease (named, CSS keyword or a fitted cubic-bezier quad) in one call and one undo step.' },
  { id: 'keyframes.color', area: 'keyframes', name: 'Colour keyframes',
    description: 'Animate shape fill / stroke colour, text colour / stroke colour and glow / shadow colour: eased or hold (step) swaps, mixed in linear light so midpoints do not go muddy.',
    ui: 'Agent / MCP: editor.addKeyframe or editor.setKeyframes on a colour path; the keys show in the timeline under "Animated" (Inspector colour stopwatch: not yet)',
    actions: ['editor.setKeyframes', 'editor.addKeyframe', 'editor.deleteKeyframes', 'editor.setKeyframeEasing'], status: 'shipped',
    notes: `Paths: ${ANIM_COLOR_PATHS.join(', ')}. Values RGBA 0..1. The static colour stays the value before the first key. Stored under layer.animProps (absent in old projects: unchanged). A material / gradient fill on a shape overrides the flat fill colour.` },
  { id: 'keyframes.assistants', area: 'keyframes', name: 'Keyframe assistants',
    description: 'Smoother and Wiggler over selected keyframes; quick fades.',
    ui: 'Select keyframes > right-click > Keyframe Assistant; clip right-click > Fades > Add Fade In / Add Fade Out',
    actions: ['editor.smoothKeyframes', 'editor.wiggleKeyframes', 'editor.addFade'], status: 'shipped' },
  { id: 'keyframes.presets', area: 'keyframes', name: 'Animation presets',
    description: 'One-click entrance / exit / emphasis animations.', ui: 'Inspector > Animate tab > presets',
    actions: ['editor.applyAnimationPreset', 'editor.applyAnimationPresetBatch'], status: 'shipped' },
  { id: 'keyframes.motion-principles', area: 'keyframes', name: 'Motion principles',
    description: 'Anticipation, follow-through, squash & stretch, stagger, and secondary (lagging) motion.',
    ui: 'Inspector > Animate tab > principles', actions: ['editor.applyMotionPrinciple', 'editor.applySecondaryMotion'], status: 'shipped' },
  { id: 'keyframes.impact-shake', area: 'keyframes', name: 'Impact Shake (recoil / hit shake)',
    description: 'B92. A decaying, directional shake for hits, shots and landings, baked into ordinary keyframes on top of the existing animation (motion blur sees it): a recoil kick in a chosen direction, independent X / Y rattle that halves every half-life, rotation rattle and an optional scale (camera: zoom) punch, settling exactly back onto the original curve. Light / medium / heavy presets; seeded and frame-pure.',
    ui: 'Inspector > Animate tab > Impact Shake (playhead = hit frame; preset, strength, kick direction, length, seed); a camera: its Inspector panel > Impact Shake',
    actions: ['editor.applyImpactShake'], status: 'shipped',
    notes: 'Keys: one per frame from startFrame - 1 to startFrame + durationFrames (widened to the enclosing keys when the window cuts an eased / curved segment, which is resampled per frame); keys outside are untouched and the curve before and after is unchanged. A layer whose position follows a motion path ignores position keys: shake a parent null or the camera (returned in notes). A camera pans (eye + two-node point of interest, keys transform.position / camera.pointOfInterest / camera.zoom) and gets no rotation keys (no camera roll); only 3D layers see it. Turn on motion blur on the layer (editor.updateLayerProperty motionBlur true) for the smear. Recipe impact-shake. Pure engine: src/core/impactShake.ts (npm run verify:impact-shake).' },
  { id: 'keyframes.motion-path', area: 'keyframes', name: 'Motion paths',
    description: 'Animate a layer along an editable bezier path.', ui: 'Inspector > Motion Path tab',
    actions: ['agent.setMotionPath', 'editor.addMotionPath'], status: 'shipped' },

  // expressions
  { id: 'expressions.code', area: 'expressions', name: 'Expressions',
    description: 'JavaScript expressions on properties (wiggle, time, loops, links), evaluated in a worker.',
    ui: 'Inspector > Code tab > pick a property > type the expression',
    actions: ['agent.setExpression', 'agent.removeExpression'], status: 'shipped',
    notes: 'The Code tab editor is a Pro feature in the UI; expressions applied programmatically still evaluate.' },

  // cloner
  { id: 'cloner.mograph', area: 'cloner', name: 'Cloner + effectors (MoGraph)',
    description: 'One layer that repeats a source in grid / radial / path / field distributions, shaped by random, falloff, step, time and target effectors with per-instance stagger.',
    ui: 'Canvas toolbar > Cloner, or Object > Create Cloner from Selection; Inspector > Cloner tab',
    actions: ['editor.addCloner', 'editor.createClonerFromSelection', 'editor.addClonerEffector', 'editor.removeClonerEffector', 'editor.updateLayerProperty', 'agent.setClonerSources', 'agent.setClonerData'],
    status: 'shipped', notes: 'Renders as per-instance stamps of the source (v1). Distribution params are edited with updateLayerProperty on the cloner layer.' },

  // particles / procedural
  { id: 'particles.emitter', area: 'particles', name: 'Particles',
    description: 'GPU particle emitter with presets (confetti, sparks, snow, smoke...).',
    ui: 'Canvas toolbar > Particle; Inspector > Particles', actions: ['editor.addParticleLayer', 'agent.configureParticles', 'editor.updateLayerProperty'], status: 'browser-gated',
    notes: 'A new particle layer starts as the "fire" preset. Use agent.configureParticles(layerId, presetId, overrides) instead of hand-writing particle.emitterConfig (a JSON string).' },
  { id: 'particles.procedural', area: 'particles', name: 'Procedural motion',
    description: 'Attach procedural motion (oscillation, orbit, noise drift) without keyframes.',
    ui: 'Inspector > Loop tab', actions: ['editor.addProceduralBinding'], status: 'shipped' },
  { id: 'particles.patterns-vfx', area: 'particles', name: 'Generative patterns and VFX elements',
    description: 'Animated generative patterns, light leaks, film burns, atmosphere.',
    ui: 'Canvas toolbar > Pattern / Light Leak', actions: ['editor.addGenerativePatternLayer', 'editor.addVfxElement'], status: 'shipped' },

  // physics
  { id: 'physics.rigid-2d', area: 'physics', name: '2D physics',
    description: 'Rapier 2D rigid bodies (dynamic / static / kinematic / ghost), baked to keyframes.',
    ui: 'Inspector > Physics tab', actions: ['editor.addPhysicsBinding', 'editor.updatePhysicsWorld', 'editor.bakePhysics'], status: 'shipped' },

  // masks
  { id: 'masks.parametric', area: 'masks', name: 'Masks and mask reveals',
    description: 'Rectangle / ellipse / star / polygon masks with AE modes, feather, expansion, plus one-click iris / wipe reveals.',
    ui: 'Inspector > Masks tab > add a mask; reveal buttons in the same tab',
    actions: ['editor.addMask', 'editor.removeMask', 'editor.updateMaskProperty', 'editor.addMaskKeyframe', 'editor.applyMaskReveal'], status: 'shipped' },
  { id: 'effects.layer-stack', area: 'effects', name: 'Effect stack on text / shape layers (via precomp) + positionable bulge',
    description: 'Glitch, RGB split, bulge, twirl, wave and the rest of the effect stack on any visual layer: precomp layers carry a stack (keyable params), video layers too (B91), and text / shape layers get one by being nested in a precomp. The bulge warp takes a centre and radius, so a word can bulge in place.',
    ui: 'Agent / MCP (agent.applyLayerEffects); in the app: Precompose, then the effect stack on the precomp',
    actions: ['agent.applyLayerEffects', 'editor.setLayerEffectParam', 'editor.setLayerEffects', 'editor.toggleLayerEffect', 'editor.removeLayerEffect', 'editor.setKeyframes'], status: 'shipped',
    notes: 'Effects sample the layer\'s own texture: the precomp is the comp size, so warps read UV of the comp (bulge centre = layer centre / comp size). Layers below stay untouched.' },
  { id: 'masks.pixel-blocks', area: 'masks', name: 'Pixel-block dissolve / build-on + 8-bit sparkle',
    description: 'Seeded pixel-block transitions on any masked layer (random, directional sweep or centre-out; build-on or dissolve; stepped on ones or twos) and an 8-bit sparkle of flickering squares around a target box.',
    ui: 'Agent / MCP only (the mask lands in the layer Masks list; its progress keys are ordinary keys)',
    actions: ['agent.pixelBlockReveal', 'agent.pixelSparkle', 'editor.updateMaskProperty'], status: 'shipped',
    notes: 'A blocks mask takes 2 of the 8 mask slots and combines by intersect with the other masks. Blocks are squares in comp px; region corners round to whole pixels so block edges stay crisp.' },
  { id: 'masks.track-matte', area: 'masks', name: 'Track mattes',
    description: 'Alpha / luma (inverted) matte from the layer above, on any layer including video.', ui: 'Inspector (properties) > Matte dropdown',
    actions: ['editor.setTrackMatte'], status: 'shipped',
    notes: 'The matte is the layer directly above in the render stack. editor.setTrackMatte(layerId, mode, matteLayerId) re-stacks first so the named layer is the matte (B65: a shape created after a video can land on a track below it).' },

  { id: 'masks.silhouette-matte', area: 'masks', name: 'Silhouette matte (AI person matte from video)',
    description: 'B97. Create Silhouette Matte on a video layer: an ML model finds the person in every source frame the clip shows; the raw masks are smoothed in time (motion-guarded, so moving edges do not ghost), snapped to the footage edges with a colour guided filter, levelled, choked and feathered, then encoded as a luma matte video asset frame-aligned with the source. One click puts it above the clip as its luma track matte with matching timing (speed, reverse, Time Remap, trims) and transform; the matte asset is also a plain layer for glows, ghost echoes or a portal shape.',
    ui: 'Select a video layer > Inspector > Video > Create silhouette matte; or right-click the clip > Video > Create Silhouette Matte',
    actions: ['agent.createSilhouetteMatte', 'editor.addSilhouetteMatteLayer', 'editor.setTrackMatte'], status: 'browser-gated',
    notes: 'Models (transformers.js, downloaded from the Hugging Face hub on first use or VITE_MODELS_BASE_URL, cached by the browser): person = onnx-community/ormbg-ONNX (Apache-2.0, default; its input is built with a nearest-neighbour upscale, the shipped processor config ghosts low-res footage), portrait = Xenova/modnet (Apache-2.0). WebGPU (fp16 when the adapter has shader-f16) with a WASM fallback; a model that cannot load fails with a clear error. The matte asset spans the source from its first frame (black before the baked range, one closing black frame after), so the matte layer copies the timing of the clip verbatim; frame blending is off on the matte (it shows the frame the clip blends from). It does not follow later edits of the clip: re-time / move the matte layer with it, or bake again. Up to 1800 source frames per bake, matte video at most 1920 px on its long side, H.264. Pure core: src/core/matte/silhouetteMatte.ts (npm run verify:matte-bake); browser proof npm run gpu:matte (synthetic clip, IoU).' },

  // effects / adjustment
  { id: 'effects.blend-modes', area: 'effects', name: 'Layer blend modes: Add / Screen / Multiply',
    description: 'A layer composites onto what is below it in Add (linear dodge), Screen or Multiply instead of Normal: fire / spark / flare / light-leak elements on black, haze and glow plates, grime and shadow overlays. Applies to the whole layer (a particle layer blends as one canvas, a precomp as one image), with its blur / glow / shadow / motion blur / track matte, in preview, render_frame and export.',
    ui: 'Inspector > Layer > Blend dropdown',
    actions: ['editor.setBlendMode'], status: 'partial',
    notes: "Rendered: normal, add, screen, multiply. Stored but drawn as Normal (B11c-gpu): darken, lighten, color burn / dodge, overlay, soft / hard light, difference, exclusion. add = min(1, below + layer x alpha) (brighter than the W3C formula only where a semi-transparent pixel clips); screen and multiply follow the W3C formula exactly. Inside a precomp a blended layer blends with the precomp's own contents (over transparent areas it looks Normal), then the precomp composites with its own mode. Glow / shadow of a blended layer composite as usual (the glow is additive anyway); the object itself blends. Cloner copies use the source layer's mode; a text layer's glyph stamps (and a pen path's stroke over its fill) are flattened first and blend once." },
  { id: 'effects.impact-finishing', area: 'effects', name: 'Impact finishing: effects on video, shockwave, halation, upscale, spin blur, grain v2, custom split tone',
    description: 'B91. Video layers take the effect stack + basic filters directly (grade, sharpen, key, warp the footage without a precomp). New effects: shockwave (316, an expanding ring that pushes the image outward with an R / B split and optional lift; agent.shockwave keys it in one call), halation (317, red-orange film bleed around highlights), upscale (318, bicubic / Lanczos-2 reconstruction + contrast-adaptive sharpen for low-res footage scaled up), splitToneCustom (166, luminance-preserving gradient map through any shadow / highlight colours), film grain v2 (155: + size, colour). Layer Blur gains a Spin type (rotational, strength = arc degrees) and a keyframable centre (blur.centerX / blur.centerY); the basic filters keyframe (filters.exposure / brightness / contrast / saturation / gamma on image, video and adjustment layers: flash frames, exposure punches).',
    ui: 'Video / image / adjustment layer > Inspector > Filters (Distortion > Shockwave, Glow & Lighting > Halation, Sharpen > Upscale, Color Stylization > Split Tone (custom colours), Noise > Film Grain, Blur > Spin Blur); every param in Applied Effects > sliders icon. Effects tab > Blur > Spin.',
    actions: ['agent.shockwave', 'editor.setLayerEffectParam', 'editor.setLayerEffects', 'agent.applyLayerEffects', 'editor.setKeyframes', 'editor.updateLayerProperty'], status: 'browser-gated',
    notes: 'Params: shockwave [amplitude, centreX, centreY, radius, width, chroma, lift] (centre in the layer texture UV, lengths in layer heights; on an adjustment layer the layer is the comp). halation [amount, threshold, radius px, tintR, tintG, tintB] (default tint #FF4A1A). upscale [sharpen 0..1, kernel 0 Catmull-Rom / 1 Lanczos-2]. splitToneCustom [amount, shadowR, G, B, highlightR, G, B] (0..1; the crossover sits between the lumas of the two colours, so a darker / lighter colour moves the balance). filmGrain [amount, size px (0 = the original fine grain), colour 0..1]. Keyframe any param with editor.setKeyframes path "effect.<type>.<paramIndex>"; filters with "filters.exposure" etc.; the blur centre with "blur.centerX" / "blur.centerY" (comp UV). CPU twins: src/core/effects/impactEffects.ts (npm run verify:impact-effects); pixels: npm run gpu:impact-effects.' },
  { id: 'effects.shatter', area: 'effects', name: 'Shatter / card dance (B101)',
    description: 'Break an image, video, precomp or text layer into Voronoi shards that fly away from an impact point (force, spin, gravity, blast radius, fade), or into a grid of tiles that fly apart / fly in on a stagger (card dance). Every piece shows exactly the pixels it covered: at the impact frame the pieces sit edge to edge as the untouched layer, video keeps playing inside the shards, and the layer\'s effects, filters, blur, glow, shadow, blend mode, motion blur (per shard) and track matte apply to each piece. Supersedes the B23-render row.',
    ui: 'Select an image / video / precomp / text layer > Inspector > Animate tab > Shatter (Shatter / Cards, impact at the playhead, pieces, force, spin, gravity, radius, fade, seed; cards: grid, order, direction, distance, timing)',
    actions: ['agent.shatterLayer', 'editor.setLayerShatter'], status: 'browser-gated',
    notes: 'Pure engine src/core/destruction/shatter.ts over fracture.ts (exact Voronoi cells) + cardDance.ts (npm run verify:destruction: the piece masks tile the layer\'s pixels exactly at rest on the CPU twin of the mask shader, a moving piece\'s mask stays on its content). Rendering: resolveFrame swaps the layer\'s draws for one stamp per piece (a straight-edged path mask, hard at rest, a 1 px anti-aliased edge once moving); pieces share the layer\'s decoded video frame / precomp render (one decode, one nested render) and flatten as one blend group. Pixel-proven on real WebGPU by npm run gpu:shatter (assembled pieces == the layer, an exploded frame == the CPU prediction, gaps, export == render_frame). Limits: at most 64 pieces (each is a full-quad draw: fill cost grows with pieces x layer area), 256 stamps per layer; 2D only (a 3D-switched or corner-pinned layer draws unshattered: nest it in a precomp); a layer used AS a track matte is not shattered; Refine Edge is dropped on the pieces; shards are flat (no thickness / 3D tumble); per-glyph text animators keep animating inside fixed pieces; cloner copies of a shattered source are not shattered.' },
  { id: 'effects.motion-blur', area: 'effects', name: 'Motion blur',
    description: 'Per-layer motion blur from the layer movement (position, rotation, scale), with a composition shutter angle / phase and sample count. Text animators blur per glyph.',
    ui: 'Select a layer > Inspector > Effects > Motion Blur (per-layer shutter); Toolbar > composition settings > Shutter / MB Samples',
    actions: ['editor.updateLayerProperty', 'editor.setCompositionSetting'], status: 'browser-gated',
    notes: 'Turn on with editor.updateLayerProperty(layerId, "motionBlur", true); optional "motionBlurShutter" (deg, 180 = neutral). Composition: setCompositionSetting("shutterAngle" | "shutterPhase" | "motionBlurSamples", n). The streak itself is drawn by the WebGPU renderer (export uses 16+ samples).' },
  { id: 'effects.layer', area: 'effects', name: 'Shadow, glow, blur and the effect stack',
    description: 'Per-layer drop shadow, glow, blur and a stack of stylize / colour / glitch effects.',
    ui: 'Inspector > Effects tab', actions: ['editor.enableLayerEffect', 'editor.setLayerEffectParam', 'editor.toggleLayerEffect', 'editor.removeLayerEffect'], status: 'browser-gated' },
  { id: 'effects.animated-params', area: 'effects', name: 'Animated glow, shadow, blur and effect params',
    description: 'Keyframe glow intensity / radius / threshold / colour, shadow distance / angle / blur / scale / colour, the layer blur radius / strength / angle / centre (blur-in and blur-out reveals), the basic filters of image / video / adjustment layers (B91: exposure punches, flash frames) and any effect-stack param (pixelate size, RGB split, glitch amount, saturation...).',
    ui: 'Agent / MCP: enable the effect (editor.enableLayerEffect / editor.setLayerEffectParam), then editor.addKeyframe or editor.setKeyframes on its path; the keys show in the timeline under "Animated"',
    actions: ['editor.enableLayerEffect', 'editor.setLayerEffectParam', 'editor.setKeyframes', 'editor.addKeyframe'], status: 'shipped',
    notes: `Paths: ${ANIM_FX_PATHS.join(', ')}, effect.<type>.<paramIndex>. A blur radius keyed to 0 drops the blur pass on those frames. Pixel-proven headless by npm run gpu:anim-props.` },
  { id: 'effects.glass', area: 'effects', name: 'Frosted / liquid glass material (B38)',
    description: 'Glass on any shape: backdrop blur of everything below inside the outline, brighten / saturate, a refracting rim and an edge highlight with a keyframable light angle. For frosted pills, glass cards and Apple-style liquid glass over photos or video.',
    ui: 'Agent / MCP only (editor.setShapeGlass)', actions: ['editor.setShapeGlass', 'editor.setKeyframes'], status: 'browser-gated',
    notes: 'The renderer runs the glass as an adjustment pass right below the shape (scene copy + gaussian blur per glass layer: keep it to a few glass layers per frame). Keyframe paths: glass.blur, glass.refraction, glass.highlight, glass.lightAngle. Pixel-proven headless by npm run gpu:glass.' },
  { id: 'effects.liquid-drip', area: 'effects', name: 'Liquid drip / melt (B61)',
    description: 'Text or any layer melts into liquid streams: drips of different lengths run down from every bottom edge with a wobble, take the colour of the letter above, fade at the head and, with a floor, turn and flow along it. Keyframe the length to melt over time; add a glow for neon drips.',
    ui: 'Effects > Stylized Motion Graphics > Liquid Drip (melt) slider (length); every param via agent.liquidDrip',
    actions: ['agent.liquidDrip', 'editor.setKeyframes', 'editor.setLayerEffectParam'], status: 'browser-gated',
    notes: 'A texture-aware effect in the image shader (upstream walk along the drip flow field, at most 192 taps per pixel). CPU twin and WGSL live in src/core/effects/liquidDrip.ts. Pixel-proven headless by npm run gpu:liquid-text; maths by npm run verify:liquid-drip.' },
  { id: 'effects.beam', area: 'effects', name: 'Light beams', description: 'Laser / light beam layer.',
    ui: 'Right-click the canvas > New Beam / Lightning', actions: ['editor.addBeamLayer'], status: 'browser-gated' },
  { id: 'adjustment.layer', area: 'adjustment', name: 'Adjustment layers',
    description: 'Effects that apply to everything below, with opacity and masks.',
    ui: 'Canvas toolbar > Adjustment Layer', actions: ['editor.addAdjustmentLayer', 'editor.setLayerEffectParam', 'editor.addMask'], status: 'browser-gated',
    notes: 'B69: an adjustment layer takes masks (editor.addMask, Inspector > Masks): the adjustment then applies only inside them (pixel-proven by npm run gpu:adjustment).' },

  // precomp
  { id: 'precomp.nesting', area: 'precomp', name: 'Precompositions',
    description: 'Nest layers into a sub-composition and edit it via the breadcrumb.',
    ui: 'Object > Precompose (or clip right-click > Precompose); right-click > Open Precomposition',
    actions: ['editor.precomposeSelection', 'editor.enterPrecomp', 'editor.exitPrecomp'], status: 'shipped' },

  // camera
  { id: 'camera.2-5d', area: 'camera-2.5d', name: '2.5D camera',
    description: 'Flat layers as cards in 3D space viewed by an animated camera (After Effects Classic 3D style).',
    ui: 'Canvas toolbar > Camera (3D); Inspector > 3D Layer switch',
    actions: ['editor.addCameraLayer', 'editor.toggleLayer3D', 'editor.cameraMove', 'editor.setKeyframes'], status: 'shipped',
    notes: '2.5D only (no full 3D). Card render proven on the real WebGPU renderer (gpu:camera-cards, B53): rotated / pushed / scaled cards (shape, path shape, precomp), moved two-node and one-node cameras and the painter depth order land within 1 px of the camera3d projection. Card paths (after toggleLayer3D): transform.rotationX, transform.rotationY, transform.rotation (Z), transform.positionZ (+ = away from the camera), keyed with setKeyframes. Camera paths: transform.position (eye x, y), transform.positionZ (eye z), camera.pointOfInterest, camera.pointOfInterestZ, camera.zoom; editor.cameraMove keys a whole beat in one call. Not pixel-proven: camera depth-of-field blur, per-glyph 3D text animators, the in-app camera UI (gizmo, 3D view).' },
  { id: 'effects.corner-pin', area: 'effects', name: 'Corner pin',
    description: 'Pin the four corners of a layer to any four points (keystone, a screen inside a tilted phone, a card leaning in perspective without a camera); each pin keyframable.',
    ui: 'Agent / MCP only for now (no Inspector panel yet)',
    actions: ['editor.setCornerPin', 'editor.setKeyframes'], status: 'shipped',
    notes: 'Reuses the B27 homography (core/tracking/homography.ts) folded into the 2.5D mvp vertex path: exact projective warp, proven within 1 px on shape, text and precomp layers (gpu:camera-cards) and on a 3D scene layer (gpu:scene3d) + verify:corner-pin. Masks on a pinned layer stay in the unpinned layer space; per-glyph text stamps (text animators) are not pinned.' },

  // scene3d
  { id: 'scene3d.layer', area: 'scene3d', name: 'Scene3D layer (real 3D scene)',
    description: 'The real 3D track (B94 foundation + B95 GPU render): a layer holding a 3D scene - box / sphere / cylinder / cone / capsule / plane / extruded-polygon meshes in a parent hierarchy, materials (base colour, check / plaid / stripe pattern, shading amount, emissive, opacity), ambient / directional / rim / point lights, an orbit camera (target, distance, azimuth, elevation, roll, fov) and a scene clock (speed ramps and freezes apply to everything inside the scene, not the camera). Every channel is keyframable; the layer saves, loads and round-trips through .ffx. Rendered with depth occlusion, flat low-poly or smooth shading, procedural patterns, emissive materials and transparency (back-to-front), premultiplied so its edges composite without a dark fringe.',
    ui: 'Canvas toolbar > 3D Scene, or right-click the canvas / timeline > New 3D Scene; Inspector > 3D Scene tab (camera, scene time, nodes, lights); its Filters / Effects / Masks tabs and the Blend dropdown work like on footage',
    actions: ['editor.addScene3DLayer', 'editor.addScene3DNode', 'editor.updateScene3DNode', 'editor.removeScene3DNode', 'editor.addScene3DLight', 'editor.updateScene3DLight', 'editor.removeScene3DLight', 'editor.setScene3DCamera', 'editor.setScene3DSpeed', 'editor.setKeyframes', 'editor.setBlendMode', 'agent.applyLayerEffects', 'editor.addMask', 'editor.setTrackMatte', 'editor.setCornerPin'], status: 'browser-gated',
    notes: 'Rendered by the B95 mesh pass (engine/scene3dRenderer.ts: own encoder + submit, per-device pipelines, depth24plus + 4x MSAA, back faces culled, lambert ambient / key / rim / point = src/core/scene3d/shading.ts), proven headless on real WebGPU (npm run gpu:scene3d: == the CPU raster twin src/core/scene3d/raycast.ts). Composites through the image bucket like footage: editor.addMask (and the Inspector Masks tab / mask pen), editor.setTrackMatte (either side), editor.setCornerPin (pins the full rendered frame), the blend modes, filters and the effect stack apply to it (pixel-proven by gpu:scene3d). No shadows, no motion blur from motion INSIDE the scene (layer motion blur follows the layer transform only). Keyframe paths: scene3d.time (comp frames -> scene seconds); scene3d.camera.<channel> (comp frames); scene3d.nodes.<nodeId>.transform.<channel>, scene3d.nodes.<nodeId>.material.<opacity|emissiveIntensity>, scene3d.lights.<lightId>.intensity (SCENE frames = frames since the clip start at 1x). y-up scene units, right-handed; the projection maps up to the top of the frame. Pure engine: src/core/scene3d/ (meshes, orbit camera with a tight near / far, evaluation, reference shading, sanitizer, edit ops, GPU packing, raycast twin), npm run verify:scene3d-core + verify:scene3d-render. Recipe: scene3d-turntable.' },

  { id: 'scene3d.kit', area: 'scene3d', name: 'Scene3D content kit (humanoid, rifle, casings, debris, flash, 3D text)',
    description: 'Ready-made 3D content for a Scene3D layer (B96): a low-poly jointed humanoid dressed as a range shooter with pose presets solved per character (rest, stand, the side-on "aim" stance with two-bone IK onto the rifle, "recoil") and keyframable joint angles; a stylized rifle that sits in the right hand; brass casings that eject, tumble, bounce and settle (analytic, scene-time driven: slow motion works); ground debris (rocks + soft dust puffs) and a muzzle flash (emissive star of cones + a point-light pulse) fired at trigger frames; extruded 3D text from the bundled fonts (Bebas Neue, Oswald, ...) with an optional chamfer; scene templates "shooter" and "impact".',
    ui: 'Canvas toolbar > 3D Scene (or right-click > New 3D Scene), then Inspector > 3D Scene tab > Kit: Add humanoid / Add rifle / Add 3D text / Add emitter, Pose presets, and per emitter "Fire at playhead" + its trigger list',
    actions: ['editor.addScene3DLayer', 'editor.addScene3DHumanoid', 'editor.addScene3DRifle', 'editor.setScene3DPose', 'editor.addScene3DEmitter', 'editor.updateScene3DEmitter', 'editor.removeScene3DEmitter', 'editor.addScene3DTriggers', 'editor.addScene3DText', 'editor.updateScene3DText', 'editor.setKeyframes'], status: 'browser-gated',
    notes: 'Pure engine in src/core/scene3d/kit/ (humanoid.ts rig + pose solver, rig3d.ts rotations + 3D two-bone IK over the B25 solver, rifle.ts, emitters.ts analytic ballistics with ground bounces, text3d.ts outline grouping, ops.ts edit ops, templates.ts); new mesh kinds rock and text3d (meshes.ts: watertight, chamfer validated per glyph); emitted pieces are ordinary draw items over shared cached unit meshes (the B95 pass draws them; dust adds a soft radial alpha fade = shading.ts softFade, the only WGSL change). Proven by npm run verify:scene3d-kit (rig FK, hands on the rifle, grounded feet, casing bounces decay and never go below ground, determinism, scene-time scaling, text watertight with holes in O / A / R, caps) and gpu:scene3d-kit (local, real WebGPU vs the CPU twin). Joint keys are SCENE frames like every node key; emitter triggers too. Limits: a casing touches the ground at its centre (settled casings lie flat on it); no shadows; flash light dropped when the scene already has 8 lights; text needs a bundled font (imported fonts are not outlined).' },

  // captions
  { id: 'captions.auto', area: 'captions', name: 'Auto captions',
    description: 'In-browser Whisper transcription of a video/audio clip into styled caption layers.',
    ui: 'Right-click a video/audio clip > Captions > Auto-Caption Clip', actions: [], status: 'browser-gated',
    notes: 'Runs a Whisper model in the browser; not callable headless.' },
  { id: 'captions.from-transcript', area: 'captions', name: 'Captions from a transcript',
    description: 'Commit timed caption layers from segments you already have.', ui: 'n/a (agent / programmatic)',
    actions: ['editor.addCaptionClips'], status: 'shipped' },

  // media
  { id: 'media.import', area: 'media', name: 'Import images, video, audio',
    description: 'Import files (drag & drop or toolbar) into the media pool; WebCodecs decode.',
    ui: 'Canvas toolbar > Image / Video; drag files onto the canvas; Media Pool', actions: ['agent.importImage', 'agent.importMedia'], status: 'shipped',
    notes: 'Headless: agent.importMedia imports video (MP4, MOV, WebM, MKV), audio (MP3, WAV, M4A, AAC, OGG, FLAC) and images (MCP: import_media {path}, which streams big files in chunks); agent.importImage is the image-only shortcut (MCP: import_image). Place with editor.addVideoFromAsset / editor.addAudioFromAsset / editor.addImageFromAsset.' },
  { id: 'audio.toolkit', area: 'audio', name: 'Audio toolkit: SFX synth, extract audio, video audio sync, clip gain, master limiter',
    description: 'B93. Generate Sound: boom, riser, whoosh, reverse tail, impact and room tone synthesized inside FlashFX (seeded, deterministic) as audio assets whose hit point sits on a frame. Extract Audio: a clip\'s sound (speed / reverse / remap applied) or a range of any asset as its own audio asset. Video audio now follows the picture: trimmed / sped-up clips play the source time their picture shows, reversed and Time Remapped clips play their audio backwards / along the curve, frozen clips are silent. Video clips get a keyframable volume. The master mix runs through a true lookahead brickwall limiter (default -1 dBFS) in the preview and the exported file alike.',
    ui: 'Media Pool > Audio tab > Generate Sound (or right-click the pool > Generate Sound); right-click a video clip > Video > Extract Audio, or a video asset > Extract Audio; video layer > Inspector > Volume (stopwatch keys it); Toolbar > composition settings > Limiter',
    actions: ['agent.generateSound', 'agent.extractAudio', 'editor.placeAudioClip', 'editor.setClipVolume', 'editor.setMasterLimiter', 'editor.setKeyframes'], status: 'shipped',
    notes: 'Sounds are 48 kHz stereo 16-bit WAVs (importAudio), saved with the project. Speed resamples (pitch follows speed, preview and export alike); reverse / Time Remap / a speed outside 0.25..4 render the clip\'s audio along the picture\'s source time (3 ms fades around cuts; a remap piece faster than 8x is a cut, slower than 1/64x a freeze, both silent). Freeze frame = silence (as in After Effects). Video volume path "video.volume" (linear 0..2). Limiter: 5 ms lookahead, stereo-linked, 80 ms release, sample-peak (not true-peak) ceiling; settings.masterLimiter { enabled, ceilingDb }. Pure engines: src/core/audio/sfxSynth.ts (npm run verify:sfx-synth), limiter.ts (verify:limiter), videoAudio.ts (verify:video-audio); browser export check npm run gpu:audio. Recipe impact-sound.' },
  { id: 'media.flow-slowmo', area: 'media', name: 'Optical-flow slow motion (baked in-between frames) + Time Remap',
    description: 'B98. Bake Flow Frames on a video layer: dense optical flow (pyramidal Lucas-Kanade with iterative warping, forward + backward, motion-boundary refinement) between every pair of source frames the clip shows, then occlusion-aware synthesis of real in-between frames (soft forward splatting from both frames, each output pixel drops the frame its content is hidden in), baked into a slow-motion video asset that the clip uses wherever its source position falls in the baked range. Speed ramps come from Time Remap (agent.setTimeRemap writes the whole curve in one step). The live per-pixel warp (Frame Mix > Optical Flow) stays as the quick unbaked preview.',
    ui: 'Select a video layer > Inspector > Video > Bake flow frames (Time Remap and Frame Mix are in the same section); or right-click the clip > Video > Bake Flow Slow Motion',
    actions: ['agent.bakeFlowFrames', 'editor.setVideoFlowBake', 'agent.setTimeRemap', 'editor.setVideoTimeRemap', 'editor.setKeyframes'], status: 'browser-gated',
    notes: 'No model and no download: the flow is plain deterministic maths (src/core/flow/denseFlow.ts + frameInterp.ts, npm run verify:optical-flow) in Web Workers. Bake asset frame k = source position startFrame + k / factor (k = j x factor are the source frames), encoded at the source frame rate, so the asset played alone is the factor x slow motion. Inside the range the bake replaces the source picture only (audio follows the source time as before); Frame Mix on = cross-dissolve between bake frames. Up to 600 source frames and 6000 bake frames per bake, output up to 2048 px on its long side. Limits: thin strips where a fast object uncovers / covers the background can smear (the classic flow artefact: no layer separation); motion blur baked into the footage stays; a bake does not follow later re-trims of the source range (bake again). Browser proof: npm run gpu:flow-bake (synthetic clip, in-between position + no ghosting, export == render_frame, .ffx round trip).' },
  { id: 'scene3d.depth-plane', area: 'scene3d', name: 'Depth from a single frame + depth plane (2.5D parallax)',
    description: 'B100. Estimate the depth of an image or one video frame with a monocular depth model (Depth Anything V2 Small, Apache-2.0, transformers.js in a worker, WebGPU or WASM) and bake it as a grey depth-map image asset; turn the picture into a depthPlane node of a 3D scene: a vertex grid built along the camera\'s pixel rays and pushed toward it by the depth, textured by the image or by a video layer\'s current frame (its own clip timing, Time Remap included), with depth discontinuities torn and backfilled (default), cut open, faded or stretched, so any camera move (dolly, orbit, truck) gives real 2.5D parallax while the start view is exactly the picture.',
    ui: 'Select an image or video layer > Inspector > Image / Video > Depth: Estimate depth map / Create 3D depth plane (video: at the playhead); the plane\'s depth scale, edge mode and threshold under Inspector > 3D Scene > the selected depth plane',
    actions: ['agent.estimateDepth', 'agent.addDepthPlane', 'editor.addScene3DDepthPlane', 'editor.updateScene3DNode', 'editor.setKeyframes'], status: 'browser-gated',
    notes: 'Pure geometry + depth maths in src/core/scene3d/depthPlane.ts (npm run verify:depth-plane): the grid is baked into the node (16-bit, base64), so resolve / export never wait for a model or a decode; the material texture (core/scene3d/types.ts Scene3DTexture, image asset or video layer) draws with the B95 mesh pass\'s textured pipelines (solid + fringe + blend passes, engine/scene3dRenderer.ts), proven on real WebGPU by npm run gpu:depth-plane (== the CPU raster twin, near pixels move more than far ones under a dolly, the video picture follows the clip, export == render_frame). Limits: one depth map per plane (a video plays its frames on the depth of ONE frame: moving subjects drift off their relief); relative depth only (depthScale sets the overall relief); the plane faces its camera and is upright (camera roll ignored at placement); the source placement reads the clip\'s position and width at the estimate frame (not its rotation); a deleted source layer / asset draws nothing; no 2D Depth Parallax warp effect yet.' },
  { id: 'media.point-tracker', area: 'media', name: 'Point tracker (track a point, bake to keyframes / match-move)',
    description: 'B99. Track one point (position) or two points (position + rotation + uniform scale) through a video layer: pyramidal KLT (inverse-compositional Lucas-Kanade on gain / bias-normalized patches) with an NCC search fallback, drift correction against the reference patch, forward-backward verification, lost-track detection with re-acquisition, forward or backward from the frame the point is placed on. The clip\'s own timing decides which source frames are tracked; its placement on every frame maps the point to comp px. Bake onto a new controller (an invisible group layer to parent things to) or onto an existing layer\'s position (keep its offset or snap onto the point; rotation / scale from two points), one undo step. Supersedes the B27-track row.',
    ui: 'Select a video layer > Inspector > Video > Track point (drag the point on the canvas, Track forward / backward, Apply track); or right-click the clip > Video > Track Point; or a video in the Media Pool > AI > Motion Tracking',
    actions: ['agent.trackPoint', 'editor.setLayerParent', 'editor.setKeyframes'], status: 'browser-gated',
    notes: 'No model and no download: plain deterministic maths (src/core/tracking/pointTracker.ts + trackBake.ts, npm run verify:tracker) on the main thread, decoding each source frame once with the export reader (backward runs decode in forward chunks). Accuracy on synthetic footage: under 0.12 px with sensor noise, re-acquired within 0.02 px after an occlusion. Tracking runs at the source size up to 2048 px on the long side. Limits: translation-only patches (a feature that turns or scales a lot between two frames, or is motion-blurred, can be lost); a 3D or corner-pinned clip maps through its flat placement (warned); a parented target uses the keyframed transforms of its parents (not their expressions / motion paths); the session (points, track) is not saved with the project, the baked keys are. Browser proof: npm run gpu:tracker (synthetic clip through the MCP).' },
  { id: 'media.place', area: 'media', name: 'Place imported media',
    description: 'Put an imported asset on the canvas and fit it.', ui: 'Drag from the Media Pool',
    actions: ['editor.addImageFromAsset', 'editor.addVideoFromAsset', 'editor.addAudioFromAsset', 'editor.fitLayerToCanvas'], status: 'shipped' },

  // export
  { id: 'export.frame', area: 'export', name: 'Render a frame / contact sheet (PNG)',
    description: 'Full-resolution PNG of one frame, or a labelled contact sheet of several, rendered offscreen through the exporter path (export motion blur, no UI, not the scaled preview).',
    ui: 'Agent / MCP only (render_frame, render_strip). In the app: File > Export Video and step through it.',
    actions: ['agent.renderFrame', 'agent.renderStrip'], status: 'browser-gated',
    notes: 'Needs WebGPU. Proven against the real renderer headless by npm run gpu:anim-props (renderFrame of a frame equals a direct offscreen render).' },
  { id: 'export.video', area: 'export', name: 'Export MP4',
    description: 'Render the composition to MP4 (H.264 + AAC) through WebGPU + WebCodecs.',
    ui: 'File > Export Video... (Ctrl+E)', actions: ['agent.exportMp4'], status: 'browser-gated',
    notes: 'Needs WebGPU + WebCodecs in the tab. agent.exportMp4 runs the same exporter; stream the bytes out with __ffxAgent.readExport.' },
  { id: 'export.project', area: 'export', name: 'Save / download project',
    description: 'Projects autosave to IndexedDB; download as an editable .ffx file and import it back.', ui: 'File > Save (Ctrl+S) / Download Project (.ffx) / Import Project (.ffx)',
    actions: ['agent.saveProject', 'agent.exportProject', 'agent.importProject'], status: 'shipped',
    notes: 'MCP: save_project, export_project {path} writes the .ffx to disk, import_project {path} opens one. The .ffx holds every composition plus imported media, so the agent-built piece stays fully editable in the app.' },

  // templates
  { id: 'templates.animation', area: 'templates', name: 'Animation templates',
    description: 'Pre-built animated scenes: titles, lower thirds, charts, lists, logo pops, UI mockups.',
    ui: 'Media Pool > Templates tab > click a template', actions: ['editor.insertAnimationTemplate'], status: 'shipped' },
  { id: 'templates.cursor', area: 'templates', name: 'Cursor + click rig',
    description: 'A pointer cursor (arrow / hand / I-beam) that moves like a hand (ballistic ease-out along an arc), squashes on clicks with a ripple ring, and swaps icons: for UI demos and product walkthroughs.',
    ui: 'Agent / MCP only (the recursive-editor template uses the same rig)',
    actions: ['agent.addCursor', 'agent.cursorMoveTo', 'agent.cursorClick', 'agent.cursorIcon'], status: 'shipped',
    notes: 'Everything lands as ordinary editable layers and keys: the cursor is a group ("transform.position" = hotspot, "transform.scale" = click squash), the icons are polygon children, each ripple is its own circle layer. Author moves / clicks in time order: a move starts from where the cursor is at its start frame.' },
  { id: 'camera.card-swarm', area: 'camera-2.5d', name: '3D card swarm',
    description: 'A 2.5D swarm of flat UI cards and prompt pills at different depths that orbit as one cluster (B81, r10 S10): one call builds about 28 3D layers parented to a 3D cluster group, a seeded no-overlap layout inside a box or ellipsoid volume, and the cluster yaw keys. Pair it with a camera dolly / tilt (editor.cameraMove).',
    ui: 'Agent / MCP only (lands as ordinary editable 3D layers under one cluster group)',
    actions: ['agent.addCardSwarm', 'editor.addCameraLayer', 'editor.cameraMove', 'editor.setKeyframes'], status: 'shipped',
    notes: 'Render proven on the real WebGPU renderer (gpu:card-swarm): cards land on their true 3D projection while the cluster yaws (near and far cards move in opposite directions), near cards occlude far ones, depth shows as size, export / import renders byte-identically. The cluster group carries orbitChildren (true 3D parenting: its X / Y rotation and depth orbit the 3D children) and card decals carry sortWithParent (they depth-sort with their card); both are opt-in layer flags, so other projects resolve as before. Layer motion blur does not see the orbit (it reads the 2D transform): keep it off on swarm cards. Per-glyph animated 3D text under the cluster is not orbit-composed (plain labels are).' },
  { id: 'templates.design-kit', area: 'templates', name: 'Design-tool UI kit',
    description: 'The chrome of a vector design app around an edit (B76): pen / crosshair / rotate / direct-select cursors on the cursor rig, a selection box with handles that follows a layer, anchor squares on path points, live dX / dY / W / H / Angle readout tooltips that count with the move, and magenta smart-guide labels. For "animation dressed as a screen capture" edits (letter puns, logo builds, UI walkthroughs).',
    ui: 'Agent / MCP only (lands as ordinary editable layers)',
    actions: ['agent.addSelectionBox', 'agent.addAnchorSquares', 'agent.addReadout', 'agent.addGuideLabel', 'agent.addGuideLine', 'agent.cursorIcon'], status: 'shipped',
    notes: 'Author the edit first (the glyph rotation, the anchor drag), then add the kit over the same frames: the box / squares / tooltip are SAMPLED from the resolved target, so they are exact but baked (re-run after re-timing). Readout values are counter samples: edit them with agent.setTextCounter. Kit layers stack under any cursor rig.' },
  { id: 'templates.prompt-box', area: 'templates', name: 'Typing prompt box',
    description: 'A prompt / search box that types in one call (B82): dark or light rounded box, placeholder, per-character typing (even, eased or measured rhythm), new characters arriving in an accent colour, a solid or gradient caret riding the head, send button press, "+ / Attach / Themes" chips, a send flash with a wipe back, pop / slide-in entrances, centred typing that grows both ways, auto-growing width and password masking.',
    ui: 'Agent / MCP only (lands as ordinary editable layers)',
    actions: ['agent.addPromptBox', 'agent.setTextTyping', 'agent.setTextCaret'], status: 'shipped',
    notes: 'The typed text carries layer.typing (TextTyping in src/core/types.ts: frames per character + arrivalColor / arrivalFrames, core/textTyping.ts), resolved through the per-glyph stamp path like an animator; the caret gradient is TextCaret.gradient. Single-line typed text (the caret limit). Absolute frames: re-run setTextTyping after moving the clip. Aim the cursor with the returned sendCenter / caretPath.' },
  { id: 'templates.items', area: 'templates', name: 'Animation items',
    description: 'Ready-made animated elements.', ui: 'Canvas toolbar > Animation Item', actions: ['editor.addAnimationItem'], status: 'shipped' },

  // B58 gradient-blob field
  { id: 'particles.blob-field', area: 'particles', name: 'Gradient-blob field and cloud floor',
    description: 'One seeded, frame-pure layer of soft drifting colour blobs: a full-frame mesh gradient, or a billowing cloud floor with a lumpy soft top edge that is transparent above it.',
    ui: 'Canvas toolbar > Pattern, then Type: Blob Field (presets Mesh Gradient / Cloud Floor)', actions: ['editor.addBlobField', 'editor.setBlobField'], status: 'shipped',
    notes: 'WebGPU pattern shader (pattern id 11) with a bit-matched CPU twin (patterns/blobField.ts, used for masked patterns): gpu:blob-field proves GPU == CPU. It is a generativePattern layer, so masks, track mattes, blend modes, opacity and transforms work as on any pattern layer.' },
];

export interface AgentManifest {
  schemaVersion: number;
  app: { name: string; url: string };
  conventions: Record<string, string>;
  features: readonly AgentFeature[];
  actions: readonly AgentActionSpec[];
}

/** The static part of the manifest (catalogs + version are added by the generator / runtime). */
export function buildAgentManifest(): AgentManifest {
  return {
    schemaVersion: AGENT_MANIFEST_SCHEMA_VERSION,
    app: { name: 'FlashFX Studio', url: 'https://editor.flashfx.app' },
    conventions: {
      units: 'Positions and sizes are composition pixels, origin top-left, Y down. Time is in frames (see getState().fps).',
      timing: 'New layers are 4-second clips (outPoint = inPoint + 4 s, capped at the comp length), like the UI. In a longer comp set editor.updateLayerProperty(layerId, "outPoint", durationFrames) or the layer disappears after 4 s.',
      textBox: 'createQuickText / addText make an auto-size text box centred on x (y = the line box centre; to put the visible ink centre or the baseline on y, style the text then call agent.placeText). Layout ignores leading / trailing spaces, so padding a string with spaces does not move it: use x or a fixed box. An auto box is exactly as wide as the text, so horizontalAlign "left" only takes effect with a fixed box: layoutConfig.boundingBox = { type: "fixedWidth", width } and x = left edge + width / 2.',
      shapes: 'addShapeWithDimensions takes the shape CENTRE. New shapes carry a 1 px grey stroke: set "shape.strokeWidth.defaultValue" to 0 for clean fills.',
      colors: 'RGBA arrays with components 0..1, e.g. [1, 0.8, 0.2, 1].',
      scale: 'Scale is a [sx, sy] multiplier: 1 = 100%.',
      runtime: 'In the editor tab: window.__ffxAgent.listFeatures(), .getState(), .run(actionId, args). args is an object keyed by param name or a positional array.',
      undo: 'Actions marked undoable push one normal history command; history.undo reverts it.',
      textStyle: 'Text: font size / line height / letter spacing / stroke width are animatable and live in animOverrides (set path "animOverrides.fontSize.defaultValue", keyframe path "animOverrides.fontSize"). Colour, font family, weight and gradient fill live in "content.spans.0.style.*" (e.g. "content.spans.0.style.color").',
      mcp: 'A local MCP server (mcp/flashfx-mcp.mjs in the repo, npm run mcp:flashfx) drives this runtime over the Chrome DevTools Protocol: list_features, get_state, create_project, run_action(s), seek, play, pause, screenshot, export_mp4, export_project, import_project, import_image, save_project, undo.',
    },
    features: AGENT_FEATURES,
    actions: AGENT_ACTIONS,
  };
}
