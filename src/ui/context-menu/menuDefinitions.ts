import {
  ZoomIn, ZoomOut, Maximize, Grid3x3, Magnet, Plus, Square, Circle, Type, Folder,
  Clipboard, Copy, Scissors, Crop, ShieldAlert, Trash2, Pencil, MoveVertical, ArrowUp, ArrowDown,
  ChevronsUp, ChevronsDown, RotateCcw, Sparkles, Layers, Film, Image, Music, PersonStanding,
  Volume2, VolumeX, Upload, FolderPlus, LayoutGrid, List, Clock, SortAsc,
  RefreshCcw, Play, Pause, SkipForward, SkipBack, Star, Hexagon,
  Eye, EyeOff, Move, Maximize2, Minimize2, Crosshair, Ruler, AlignCenter,
  FastForward, Rewind, Tag, Palette, Settings, Wand2, ScanLine, Feather, AudioLines, Database,
  Waves, Activity, Gauge, Ungroup, Group, MousePointer, Columns3, Rows3,
  Zap, ArrowLeftToLine, ArrowRightToLine, Container, Download,
  Combine, Diff, SquareStack, Blend, Captions, Spline, Box,
} from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import type { MenuEntry } from './types';
import type { Vec2, InterpolationType } from '../../core/types';
import { useEditorStore, DEFAULT_PROXY_SCALE, type KeyframeTarget } from '../../store/editor';
import { requirePro } from '../../billing/upgradePrompt';
import { useTimelineStore } from '../../store/timeline';
import { useGridStore } from '../../store/grid';
import { useViewportNavStore } from '../../store/viewportNav';
import { usePreviewStore } from '../../store/preview';
import { useMediaPoolStore } from '../../store/mediaPool';
import { useSettingsStore, getSettingValue } from '../../settings/store';
import { useCaptionStore } from '../../store/captions';
import { autoCaptionAudioLayers } from '../../store/autoCaption';
import { useSilenceStore } from '../../store/silenceStripper';
import { useSilhouetteMatteStore } from '../../store/silhouetteMatte';
import { useFlowBakeStore } from '../../store/flowBake';
import { openTracker } from '../panels/tracker/openTracker';
import { videoDecoderPool } from '../../engine/video/videoDecoderPool';
import { generateThumbnailSheet } from '../../engine/video/thumbnailSheet';
import { detectSceneCuts } from '../../engine/video/sceneDetect';
import { useAiImageStore } from '../../store/aiImage';
import { useSmartCropStore } from '../../store/smartCrop';
import { useFaceBlurStore } from '../../store/faceBlur';
import { useColorMatchStore } from '../../store/colorMatch';
import { useCutoutShadowStore } from '../../store/cutoutShadow';
import { useColorGradeStore } from '../../store/colorGrade';
import { useChromaKeyStore } from '../../store/chromaKey';
import { useRetouchStore } from '../../store/retouch';
import { useAudioReactStore } from '../../store/audioReact';
import { useDataBindStore } from '../../store/dataBind';
import { useInspectorStore } from '../../store/inspector';
import { addAssetToFavorites, addAssetToFolder } from '../../library/folderService';
import { processAudioAsset, toMono, toStereo, normalize, amplifyBy } from '../../engine/audio/audioProcessing';
import { renderClipAudioAsset, extractAudioSegmentAsset } from '../../engine/audio/audioAssets';
import { useGenerateSoundStore } from '../../store/generateSound';
import { extractMonoAudio } from '../../engine/silence/audioForSilence';
import { detectBeats } from '../../core/beatDetection';
import { getSelectionRect } from '../../core/snap/bbox';
import { availableSameAttrs, type SameAttr } from '../../core/selection';
import { useRenameModalStore } from '../../store/renameModal';
import { mediaAssetManager } from '../../engine/media/assetManager';
import { useProjectStore } from '../../project-system/hooks/useProjectStore';

// Helper: creates a disabled placeholder item
function disabled(id: string, label: string, icon?: LucideIcon, shortcut?: string): MenuEntry {
  return { type: 'item', id, label, icon, shortcut, enabled: false };
}

function item(id: string, label: string, action: () => void, icon?: LucideIcon, shortcut?: string): MenuEntry {
  return { type: 'item', id, label, icon, shortcut, enabled: true, action };
}

// Checkable (radio/toggle) item - shows a ✓ when `checked`.
function check(id: string, label: string, checked: boolean, action: () => void, icon?: LucideIcon, shortcut?: string): MenuEntry {
  return { type: 'item', id, label, icon, shortcut, enabled: true, checked, action };
}

// Selected keyframes resolved to (layer, property path, frame) - supplied by
// KeyframeTimeline so the keyframe menu can act on the real selection.
export interface KeyframeMenuContext {
  layerId: string;
  targets: KeyframeTarget[];
}

// Bezier handles for the easing presets ([handleIn, handleOut]); mirrors
// core/animationPresets.EASING so the menu produces the same curves as the graph.
export const EASE_IN: [Vec2, Vec2] = [[1, 1], [0.42, 0.001]];
export const EASE_OUT: [Vec2, Vec2] = [[0.58, 1], [0.001, 0.001]];
export const EASE_IO: [Vec2, Vec2] = [[0.58, 1], [0.42, 0.001]];

// Relink/replace: pick a file and re-import it under the same asset id (layers that
// reference the asset auto-repair, since they key off assetId).
function pickReplacement(assetId: string): void {
  const pid = useProjectStore.getState().activeProjectId;
  if (!pid) return;
  const input = document.createElement('input');
  input.type = 'file';
  input.onchange = () => {
    const f = input.files?.[0];
    if (f) void mediaAssetManager.reimportMissingAsset(assetId, f, pid);
  };
  input.click();
}

// M13 - pick a NEW file, import it under a fresh asset id, and point one layer at it
// (distinct from pickReplacement, which globally rebinds an existing asset id).
function pickNewSource(layerId: string, kind: 'image' | 'video'): void {
  const pid = useProjectStore.getState().activeProjectId;
  if (!pid) return;
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = kind === 'image' ? 'image/*' : 'video/*';
  input.onchange = async () => {
    const f = input.files?.[0];
    if (!f) return;
    const { assetId } = kind === 'image'
      ? await mediaAssetManager.importImage(f, pid)
      : await mediaAssetManager.importVideo(f, pid);
    useEditorStore.getState().replaceSourceWithAsset(layerId, assetId);
  };
  input.click();
}

// M12 - 'Select all with same…' submenu, offering only the attributes the layer actually
// has (Fill/Stroke/Font/Effect/Type). Returns null when the layer can't be resolved.
const SAME_ATTR_LABELS: Record<SameAttr, string> = {
  type: 'Same Type', fill: 'Same Fill', stroke: 'Same Stroke', font: 'Same Font', effect: 'Same Effect',
};
function buildSelectSameSubmenu(layerId: string): MenuEntry | null {
  const editor = useEditorStore.getState();
  const layer = editor.composition.layers.find((l) => l.id === layerId);
  if (!layer) return null;
  return {
    type: 'submenu', id: 'select-same', label: 'Select all with same…', icon: MousePointer,
    items: availableSameAttrs(layer).map((a) =>
      item(`sel-same-${a}`, SAME_ATTR_LABELS[a], () => editor.selectAllWithSame(a), MousePointer)),
  };
}

// ─── CANVAS CONTEXT MENU ────────────────────────────────────────────────────

export function buildCanvasMenu(): MenuEntry[] {
  const nav = useViewportNavStore.getState();
  const grid = useGridStore.getState();
  const editor = useEditorStore.getState();
  const preview = usePreviewStore.getState();
  const { width: compW, height: compH } = editor.composition.settings;

  const activeId = editor.selection.activeId;
  const sameSub = activeId ? buildSelectSameSubmenu(activeId) : null;

  return [
    ...(sameSub ? [sameSub] : []),
    {
      type: 'group',
      label: 'Navigation',
      items: [
        item('zoom-in', 'Zoom In', () => nav.setZoom(nav.zoom * 1.25), ZoomIn, '+'),
        item('zoom-out', 'Zoom Out', () => nav.setZoom(nav.zoom * 0.8), ZoomOut, '-'),
        item('zoom-100', 'Zoom to 100%', () => nav.setZoom(1), Maximize2, 'Ctrl+0'),
        item('fit-canvas', 'Fit Canvas', () => nav.fitToCanvas(), Maximize, 'Ctrl+1'),
        item('fill-viewport', 'Fill Viewport', () => nav.fillViewport(compW, compH), Maximize2),
        item('reset-view', 'Reset View', () => nav.resetView(), Crosshair),
        item('frame-selected', 'Frame Selected Layer', () => {
          const frame = useTimelineStore.getState().currentFrame;
          const rect = getSelectionRect(editor.selection.selectedIds, editor.composition.layers, frame);
          if (rect) nav.frameRect(rect.x, rect.y, rect.w, rect.h, compW, compH);
        }, MousePointer),
      ],
    },
    {
      type: 'group',
      label: 'Grid & Guides',
      items: [
        {
          type: 'item', id: 'toggle-grid', label: 'Show Grid',
          icon: Grid3x3,
          checked: grid.grid.visible,
          action: () => grid.setGridVisible(!grid.grid.visible),
          enabled: true,
        },
        check('snap-grid', 'Snap to Grid', getSettingValue<boolean>('editor.snapToGrid') ?? true,
          () => useSettingsStore.getState().setValue('editor.snapToGrid', !(getSettingValue<boolean>('editor.snapToGrid') ?? true)), Magnet),
        {
          type: 'item', id: 'toggle-guides', label: 'Show Guides',
          icon: Ruler,
          checked: grid.guides.visible,
          action: () => grid.setGuidesVisible(!grid.guides.visible),
          enabled: true,
        },
        check('snap-guides', 'Snap to Guides', getSettingValue<boolean>('editor.snapToGuides') ?? true,
          () => useSettingsStore.getState().setValue('editor.snapToGuides', !(getSettingValue<boolean>('editor.snapToGuides') ?? true)), Magnet),
        check('snap-pixel', 'Snap to Pixel', getSettingValue<boolean>('editor.snapToPixel') ?? false,
          () => useSettingsStore.getState().setValue('editor.snapToPixel', !(getSettingValue<boolean>('editor.snapToPixel') ?? false)), Magnet),
        item('add-h-guide', 'Add Horizontal Guide', () => grid.addGuideline('horizontal', Math.round(compH / 2)), Ruler),
        item('add-v-guide', 'Add Vertical Guide', () => grid.addGuideline('vertical', Math.round(compW / 2)), Ruler),
        item('clear-guides', 'Clear Guides', () => grid.clearGuidelines(), Trash2),
      ],
    },
    {
      type: 'group',
      label: 'Create',
      items: [
        item('new-rect', 'New Rectangle', () => editor.addRectangle(), Square),
        item('new-circle', 'New Circle', () => editor.addCircle(), Circle),
        item('new-star', 'New Star', () => editor.addStar(), Star),
        item('new-polygon', 'New Polygon', () => editor.addPolygon(), Hexagon),
        item('new-text', 'New Text', () => editor.addText(), Type),
        item('new-hbox', 'New HBox Layout', () => editor.addLayoutObject('hbox'), Columns3),
        item('new-vbox', 'New VBox Layout', () => editor.addLayoutObject('vbox'), Rows3),
        item('new-grid', 'New Grid Layout', () => editor.addLayoutObject('grid'), LayoutGrid),
        item('new-container', 'New Layout Container', () => editor.addLayoutContainer(), Container),
        item('new-adjustment', 'New Adjustment Layer', () => editor.addAdjustmentLayer(), Wand2),
        item('new-beam', 'New Beam / Lightning', () => editor.addBeamLayer(), Zap),
        item('new-scene3d', 'New 3D Scene', () => { if (requirePro('3d')) editor.addScene3DLayer(); }, Box),
        item('new-group', 'New Group', () => editor.createGroup(), Folder),
      ],
    },
    {
      type: 'group',
      label: 'Clipboard',
      items: [
        item('paste', 'Paste', () => editor.pasteClipboard(), Clipboard, 'Ctrl+V'),
        item('paste-place', 'Paste in Place', () => editor.pasteClipboard(true), Clipboard, 'Ctrl+Shift+V'),
        item('duplicate', 'Duplicate Selection', () => editor.duplicateSelection(), Copy, 'Ctrl+D'),
      ],
    },
    {
      type: 'submenu',
      id: 'view-sub',
      label: 'View',
      icon: Eye,
      items: [
        check('safe-areas', 'Show Safe Areas', nav.showSafeAreas, () => nav.toggleSafeAreas(), Eye),
        check('bounding-boxes', 'Show Bounding Boxes', nav.showBoundingBoxes, () => nav.toggleBoundingBoxes(), Square),
        check('layer-controls', 'Show Layer Controls', nav.showLayerControls, () => nav.toggleLayerControls(), Layers),
        check('motion-paths', 'Show Motion Paths', nav.showMotionPaths, () => nav.toggleMotionPaths(), Move),
      ],
    },
    {
      type: 'submenu',
      id: 'performance-sub',
      label: 'Performance',
      icon: Gauge,
      items: [
        {
          type: 'submenu', id: 'preview-quality', label: 'Preview Quality', icon: ScanLine,
          items: [
            check('quality-full', 'Full', preview.quality === 'full', () => preview.setQuality('full')),
            check('quality-half', 'Half', preview.quality === 'half', () => preview.setQuality('half')),
            check('quality-quarter', 'Quarter', preview.quality === 'quarter', () => preview.setQuality('quarter')),
          ],
        },
        item('gpu-rendering', 'GPU Rendering: On', () => window.alert('Rendering runs entirely on the GPU (WebGPU). There is no CPU fallback to toggle.'), Activity),
        check('disable-effects', 'Disable Effects Preview', preview.disableEffects, () => preview.toggleDisableEffects(), EyeOff),
      ],
    },
  ];
}

// ─── TIMELINE EMPTY SPACE CONTEXT MENU ──────────────────────────────────────

export function buildTimelineEmptyMenu(): MenuEntry[] {
  const editor = useEditorStore.getState();
  const timeline = useTimelineStore.getState();

  return [
    {
      type: 'group',
      label: 'Add',
      items: [
        item('new-shape-layer', 'New Shape Layer', () => editor.addRectangle(), Square),
        item('new-text-layer', 'New Text Layer', () => editor.addText(), Type),
        item('new-adjustment-layer', 'New Adjustment Layer', () => editor.addAdjustmentLayer(), Wand2),
        item('new-beam-layer', 'New Beam / Lightning', () => editor.addBeamLayer(), Zap),
        item('new-scene3d-layer', 'New 3D Scene', () => { if (requirePro('3d')) editor.addScene3DLayer(); }, Box),
        item('new-audio-track', 'New Audio Track', () => editor.addTrack('audio'), Music),
        item('new-group-track', 'New Group Track', () => editor.addTrack('group'), Folder),
      ],
    },
    {
      type: 'group',
      label: 'Navigation',
      items: [
        item('tl-zoom-in', 'Zoom In', () => timeline.zoomAtCursor(300, 1.3), ZoomIn),
        item('tl-zoom-out', 'Zoom Out', () => timeline.zoomAtCursor(300, 0.7), ZoomOut),
        item('tl-zoom-fit', 'Zoom to Fit', () => timeline.fitTimeline(editor.composition.settings.durationFrames), Maximize),
        item('tl-show-all', 'Show Entire Timeline', () => timeline.fitTimeline(editor.composition.settings.durationFrames), Maximize2),
        item('tl-jump-playhead', 'Jump to Playhead', () => timeline.jumpToPlayhead(), Crosshair),
      ],
    },
    {
      type: 'group',
      label: 'Markers',
      items: [
        item('add-marker', 'Add Marker', () => editor.addMarker(timeline.currentFrame), Tag),
        item('add-section', 'Add Section Marker', () => editor.addMarker(timeline.currentFrame, {
          endFrame: timeline.currentFrame + Math.round(editor.composition.settings.frameRate),
          name: 'Section',
        }), Tag),
        item('clear-markers', 'Clear Markers', () => editor.clearMarkers(), Trash2),
      ],
    },
    {
      type: 'group',
      label: 'View',
      items: [
        item('compact-tracks', 'Compact Tracks', () => {
          const s = useSettingsStore.getState();
          s.setValue('timeline.trackHeight', 16);
          s.setValue('timeline.videoTrackHeight', 28);
        }, Minimize2),
        item('expanded-tracks', 'Expanded Tracks', () => {
          const s = useSettingsStore.getState();
          s.setValue('timeline.trackHeight', 40);
          s.setValue('timeline.videoTrackHeight', 64);
        }, Maximize2),
        check('show-waveforms', 'Show Waveforms', timeline.showWaveforms, () => timeline.toggleWaveforms(), Waves),
        check('show-thumbnails', 'Show Thumbnails', timeline.showThumbnails, () => timeline.toggleThumbnails(), Image),
      ],
    },
  ];
}

// ─── TIMELINE CLIP CONTEXT MENU ─────────────────────────────────────────────

export function buildClipMenu(layerId: string): MenuEntry[] {
  const editor = useEditorStore.getState();
  const layer = editor.composition.layers.find((l) => l.id === layerId);
  const isAudio = layer?.type === 'audio';
  const isVideo = layer?.type === 'video';
  const isImage = layer?.type === 'image';
  const isText = layer?.type === 'text';
  const isPrecomp = layer?.type === 'precomp';
  const precompId = isPrecomp ? (layer as { compositionId?: string }).compositionId : undefined;
  // M13 - a same-kind layer on the clipboard can replace this one's source.
  const replaceKind = isImage ? 'image' : isVideo ? 'video' : isPrecomp ? 'precomp' : null;
  const clipboardHasSameKind = !!replaceKind && !!editor.clipboard?.layers.some((l) => l.type === replaceKind);

  // Label color applies to the whole selection when the clicked clip is part
  // of it, otherwise just to this clip.
  const applyLabel = (color: string | null) => {
    const ed = useEditorStore.getState();
    const sel = ed.selection.selectedIds;
    ed.setLayerLabelColor(sel.includes(layerId) ? sel : [layerId], color);
  };

  return [
    {
      type: 'group',
      label: 'Edit',
      items: [
        item('clip-copy', 'Copy', () => editor.copySelection(), Copy, 'Ctrl+C'),
        item('clip-duplicate', 'Duplicate', () => editor.duplicateSelection(), Copy, 'Ctrl+D'),
        item('clip-delete', 'Delete', () => editor.removeLayer(layerId), Trash2, 'Del'),
        item('clip-rename', 'Rename', () => editor.startRenameLayer(layerId), Pencil, 'F2'),
        // M11 - copy/paste appearance. Paste targets the whole selection when this clip is
        // part of it, else just this clip; disabled until something is copied.
        item('clip-copy-props', 'Copy Properties', () => editor.copyLayerProperties(layerId), Clipboard, 'Ctrl+Alt+C'),
        editor.propertiesClipboard
          ? item('clip-paste-props', 'Paste Properties', () => editor.pasteLayerProperties(editor.selection.selectedIds.includes(layerId) ? undefined : [layerId]), Clipboard, 'Ctrl+Alt+V')
          : disabled('clip-paste-props', 'Paste Properties', Clipboard, 'Ctrl+Alt+V'),
      ],
    },
    {
      type: 'group',
      label: 'Clip Operations',
      items: [
        item('clip-split', 'Split at Playhead', () => editor.trimSplit(layerId), Scissors, 'Ctrl+Shift+S'),
        item('clip-trim-left', 'Trim Start to Playhead', () => editor.trimLeft(layerId), SkipForward),
        item('clip-trim-right', 'Trim End to Playhead', () => editor.trimRight(layerId), SkipBack),
        ...(isVideo
          ? [
              item('clip-freeze', 'Freeze Frame', () => editor.freezeVideoOnPlayhead(layerId), Film),
              item('clip-reverse', 'Reverse', () => editor.reverseVideoClip(layerId), Rewind),
            ]
          : []),
        isVideo
          ? item('clip-speed', 'Speed / Duration…', () => {
              const s = window.prompt('Playback speed (1 = normal, 2 = faster, 0.5 = slower):', '1');
              const f = s ? parseFloat(s) : NaN;
              if (Number.isFinite(f) && f > 0) editor.updateLayerProperty(layerId, 'video.playbackRate', f);
            }, FastForward)
          : item('clip-speed', 'Speed / Duration…', () => {
              const s = window.prompt('Animation speed (1 = normal, 2 = faster, 0.5 = slower):', '1');
              const f = s ? parseFloat(s) : NaN;
              if (Number.isFinite(f) && f > 0) editor.setNonVideoClipSpeed(layerId, f);
            }, FastForward),
      ],
    },
    {
      type: 'group',
      label: 'Animate',
      items: [
        item('clip-audio-react', 'Audio React…', () => useAudioReactStore.getState().show(layerId), AudioLines),
        item('clip-data-bind', 'Data Bind…', () => useDataBindStore.getState().show(layerId), Database),
      ],
    },
    {
      type: 'group',
      label: 'Layering',
      items: [
        // Layer array index 0 = front (matches Toolbar arrange handlers). The +2
        // on send-backward accounts for reorderLayers removing the source first.
        item('bring-forward', 'Bring Forward', () => {
          const ed = useEditorStore.getState();
          const idx = ed.composition.layers.findIndex((l) => l.id === layerId);
          if (idx > 0) ed.reorderLayers([layerId], idx - 1);
        }, ArrowUp, 'Ctrl+]'),
        item('send-backward', 'Send Backward', () => {
          const ed = useEditorStore.getState();
          const idx = ed.composition.layers.findIndex((l) => l.id === layerId);
          if (idx < ed.composition.layers.length - 1) ed.reorderLayers([layerId], idx + 2);
        }, ArrowDown, 'Ctrl+['),
        item('bring-front', 'Bring to Front', () => editor.reorderLayers([layerId], 0), ChevronsUp, 'Ctrl+Shift+]'),
        item('send-back', 'Send to Back', () => editor.reorderLayers([layerId], useEditorStore.getState().composition.layers.length), ChevronsDown, 'Ctrl+Shift+['),
      ],
    },
    {
      type: 'group',
      label: 'Transform',
      items: [
        item('reset-pos', 'Reset Position', () => editor.resetTransformPosition(layerId), Move),
        item('reset-scale', 'Reset Scale', () => editor.resetTransformScale(layerId), Maximize2),
        item('reset-rotation', 'Reset Rotation', () => editor.resetTransformRotation(layerId), RotateCcw),
        item('center-anchor', 'Center Anchor Point', () => editor.setLayerAnchor(layerId, [0, 0], useTimelineStore.getState().currentFrame), Crosshair),
        item('reset-all', 'Reset All Transforms', () => editor.resetTransformAll(layerId), RefreshCcw),
      ],
    },
    {
      type: 'submenu',
      id: 'animation-sub',
      label: 'Animation',
      icon: Sparkles,
      items: [
        item('add-fade-in', 'Add Fade In', () => editor.addFade(layerId, 'transform.opacity', 'in'), Sparkles),
        item('add-fade-out', 'Add Fade Out', () => editor.addFade(layerId, 'transform.opacity', 'out'), Sparkles),
        item('bake-anim', 'Bake Animation', () => editor.bakeLayerAnimation(layerId), Activity),
      ],
    },
    ...((): MenuEntry[] => { const sub = buildSelectSameSubmenu(layerId); return sub ? [sub] : []; })(),
    {
      type: 'group',
      label: 'Grouping',
      items: [
        item('group-sel', 'Group', () => editor.createGroup(), Group, 'Ctrl+G'),
        item('ungroup-sel', 'Ungroup', () => editor.ungroupSelection(), Ungroup, 'Ctrl+Shift+G'),
        item('create-cloner', 'Create Cloner from Selection', () => editor.createClonerFromSelection(), Grid3x3),
        ...(isText ? [item('outline-text', 'Outline Text', () => editor.outlineTextLayer(layerId), Type, 'Ctrl+Shift+O')] : []),
        item('precompose-sel', 'Precompose', () => editor.precomposeSelection(), Layers, 'Ctrl+Shift+C'),
        ...(isPrecomp && precompId
          ? [item('open-precomp', 'Open Precomposition', () => editor.enterPrecomp(precompId), Folder)]
          : []),
      ],
    },
    // M13 - Replace Source: swap this layer's media, keeping transform/keyframes/effects.
    ...(replaceKind ? [{
      type: 'submenu' as const,
      id: 'replace-source',
      label: 'Replace Source',
      icon: RefreshCcw,
      items: [
        clipboardHasSameKind
          ? item('replace-clip', 'Replace from Clipboard', () => editor.replaceSourceFromClipboard(layerId), Clipboard)
          : disabled('replace-clip', 'Replace from Clipboard (copy a layer first)', Clipboard),
        ...(replaceKind !== 'precomp'
          ? [item('replace-file', 'Replace from File…', () => pickNewSource(layerId, replaceKind), Upload)]
          : []),
      ],
    }] : []),
    ...(isAudio ? buildAudioClipSection(layerId) : []),
    ...(isVideo ? buildVideoClipSection(layerId, (layer as { video: { assetId: string } }).video.assetId) : []),
    {
      type: 'submenu',
      id: 'label-colors',
      label: 'Label Color',
      icon: Palette,
      items: [
        item('label-red', 'Red', () => applyLabel('#ef4444'), Palette),
        item('label-blue', 'Blue', () => applyLabel('#3b82f6'), Palette),
        item('label-green', 'Green', () => applyLabel('#22c55e'), Palette),
        item('label-yellow', 'Yellow', () => applyLabel('#eab308'), Palette),
        item('label-none', 'None', () => applyLabel(null), Palette),
      ],
    },
    {
      type: 'group',
      items: [
        item('open-props', 'Properties', () => editor.selectLayer(layerId), Settings),
      ],
    },
  ];
}

// ─── MULTI-SELECTION TIMELINE CONTEXT MENU ─────────────────────────────────

export function buildMultiClipMenu(): MenuEntry[] {
  const editor = useEditorStore.getState();
  const shapeCount = editor.selection.selectedIds.filter(
    (id) => editor.composition.layers.find((l) => l.id === id)?.type === 'shape'
  ).length;
  const audioCount = editor.selection.selectedIds.filter(
    (id) => editor.composition.layers.find((l) => l.id === id)?.type === 'audio'
  ).length;

  return [
    // Offline auto-captions - shown when the selection includes any audio clips. Transcribes each
    // selected audio clip (Whisper Small, on-device) and drops phrase subtitles on a Subtitles track.
    ...(audioCount >= 1 ? [{
      type: 'group' as const,
      label: 'Captions',
      items: [
        item('auto-caption-selected', `Auto-Caption Selected Clip${audioCount > 1 ? 's' : ''}`,
          () => autoCaptionAudioLayers(useEditorStore.getState().selection.selectedIds), Captions),
      ],
    }] : []),
    // Boolean path ops - shown only for 2+ selected shapes (Figma/Illustrator gate
    // combining behind a multi-shape selection). Subtract cuts upper shapes from the
    // bottom one; all are destructive (a live boolean group is milestone M22).
    ...(shapeCount >= 2 ? [{
      type: 'group' as const,
      label: 'Path',
      items: [
        item('bool-union', 'Union', () => editor.booleanSelectedShapes('union'), Combine, 'Alt+Shift+U'),
        item('bool-subtract', 'Subtract', () => editor.booleanSelectedShapes('difference'), Diff, 'Alt+Shift+S'),
        item('bool-intersect', 'Intersect', () => editor.booleanSelectedShapes('intersection'), SquareStack, 'Alt+Shift+I'),
        item('bool-exclude', 'Exclude', () => editor.booleanSelectedShapes('xor'), Blend, 'Alt+Shift+E'),
        item('bool-flatten', 'Flatten', () => editor.flattenSelectedShapes(), Layers, 'Ctrl+E'),
        {
          // M22 - non-destructive booleans that KEEP holes (o/8-style cutouts); sources hidden.
          type: 'submenu' as const, id: 'compound-bool', label: 'Compound (keep holes)', icon: Diff,
          items: [
            item('compound-union', 'Union', () => editor.compoundBooleanSelectedShapes('union'), Combine),
            item('compound-subtract', 'Subtract', () => editor.compoundBooleanSelectedShapes('difference'), Diff),
            item('compound-intersect', 'Intersect', () => editor.compoundBooleanSelectedShapes('intersection'), SquareStack),
            item('compound-exclude', 'Exclude', () => editor.compoundBooleanSelectedShapes('xor'), Blend),
          ],
        },
      ],
    }] : []),
    {
      type: 'group',
      label: 'Edit',
      items: [
        item('multi-rename', 'Rename Layers…', () => useRenameModalStore.getState().open(), Pencil, 'Ctrl+R'),
      ],
    },
    {
      // M11 - copy the active layer's appearance, paste onto the whole selection.
      type: 'group',
      label: 'Properties',
      items: [
        item('multi-copy-props', 'Copy Properties', () => editor.copyLayerProperties(), Clipboard, 'Ctrl+Alt+C'),
        editor.propertiesClipboard
          ? item('multi-paste-props', 'Paste Properties', () => editor.pasteLayerProperties(), Clipboard, 'Ctrl+Alt+V')
          : disabled('multi-paste-props', 'Paste Properties', Clipboard, 'Ctrl+Alt+V'),
      ],
    },
    {
      type: 'group',
      label: 'Stagger',
      items: [
        item('fast-stagger', 'Fast Stagger', () => {
          const { composition, selection } = useEditorStore.getState();
          const ids = selection.selectedIds;
          if (ids.length < 2) return;
          const offsets = new Map<string, number>();
          const layers = composition.layers.filter((l) => ids.includes(l.id));
          const sorted = [...layers].sort((a, b) => a.inPoint - b.inPoint);
          const gap = 5;
          sorted.forEach((layer, i) => {
            offsets.set(layer.id, i * gap);
          });
          editor.applyStaggerOffsets(`fast_stagger_${Date.now()}`, offsets);
        }, Zap),
      ],
    },
    {
      type: 'group',
      label: 'Extend',
      items: [
        item('extend-left', 'Extend to Max Left', () => editor.extendToMaxLeft(), ArrowLeftToLine),
        item('extend-right', 'Extend to Max Right', () => editor.extendToMaxRight(), ArrowRightToLine),
      ],
    },
    {
      type: 'group',
      label: 'Order',
      items: [
        item('order-ascending', 'Order Ascending', () => editor.orderClipsAscending(), ArrowUp),
        item('order-descending', 'Order Descending', () => editor.orderClipsDescending(), ArrowDown),
      ],
    },
    {
      type: 'group',
      label: 'Edit',
      items: [
        item('multi-copy', 'Copy', () => editor.copySelection(), Copy, 'Ctrl+C'),
        item('multi-duplicate', 'Duplicate', () => editor.duplicateSelection(), Copy, 'Ctrl+D'),
        item('multi-delete', 'Delete', () => editor.removeLayers(useEditorStore.getState().selection.selectedIds), Trash2, 'Del'),
      ],
    },
    {
      type: 'group',
      label: 'Grouping',
      items: [
        item('multi-group', 'Group', () => editor.createGroup(), Group, 'Ctrl+G'),
        item('multi-precompose', 'Precompose', () => editor.precomposeSelection(), Layers, 'Ctrl+Shift+C'),
        item('multi-create-cloner', 'Create Cloner from Selection', () => editor.createClonerFromSelection(), Grid3x3),
      ],
    },
  ];
}

function buildAudioClipSection(layerId: string): MenuEntry[] {
  const ed = useEditorStore.getState();
  return [
    {
      type: 'group',
      label: 'Audio',
      items: [
        item('vol-up-1', 'Volume +1 dB', () => ed.adjustAudioVolumeDb(layerId, 1), Volume2),
        item('vol-up-3', 'Volume +3 dB', () => ed.adjustAudioVolumeDb(layerId, 3), Volume2),
        item('vol-down-1', 'Volume -1 dB', () => ed.adjustAudioVolumeDb(layerId, -1), VolumeX),
        item('vol-down-3', 'Volume -3 dB', () => ed.adjustAudioVolumeDb(layerId, -3), VolumeX),
        item('normalize', 'Normalize', () => ed.normalizeAudioVolume(layerId), AudioLines),
      ],
    },
    {
      type: 'group',
      label: 'Fades',
      items: [
        item('audio-fade-in', 'Add Fade In', () => ed.addFade(layerId, 'audio.volume', 'in'), Sparkles),
        item('audio-fade-out', 'Add Fade Out', () => ed.addFade(layerId, 'audio.volume', 'out'), Sparkles),
        item('audio-crossfade', 'Crossfade', () => {
          if (!useEditorStore.getState().crossfadeAudioClip(layerId)) {
            window.alert('Crossfade needs a second audio clip overlapping this one. Drag two audio clips so they overlap, then try again.');
          }
        }, Waves),
      ],
    },
    {
      type: 'group',
      label: 'Captions',
      items: [
        // Offline auto-caption of just this clip's played region (Whisper Small, on-device).
        item('auto-caption-clip', 'Auto-Caption Clip', () => autoCaptionAudioLayers([layerId]), Captions),
      ],
    },
  ];
}

/** B93 Extract Audio on a video clip: render what it plays to a new audio asset, place it over the clip, mute the clip. */
function extractClipAudio(layerId: string): void {
  const pid = useProjectStore.getState().activeProjectId;
  const ed = useEditorStore.getState();
  const layer = ed.composition.layers.find((l) => l.id === layerId);
  if (!pid || !layer || layer.type !== 'video') return;
  renderClipAudioAsset(layer, ed.composition.settings.frameRate, pid)
    .then(({ assetId: newId }) => {
      useEditorStore.getState().placeAudioClip(newId, { inPoint: layer.inPoint, durationFrames: layer.outPoint - layer.inPoint, name: `${layer.name} audio`, fromVideoLayerId: layer.id });
      useMediaPoolStore.getState().onRefresh?.();
    })
    .catch((e: Error) => window.alert(`Could not extract the audio: ${e.message}`));
}

function buildVideoClipSection(layerId: string, assetId: string): MenuEntry[] {
  const ed = useEditorStore.getState();
  return [
    {
      type: 'submenu',
      id: 'video-ops',
      label: 'Video',
      icon: Film,
      items: [
        item('create-proxy', 'Create Proxy', () => {
          ed.updateLayerProperty(layerId, 'video.playbackMode', 'proxy');
          videoDecoderPool.setProxyMode(assetId, DEFAULT_PROXY_SCALE);
        }, Film),
        // B93: what the clip plays (speed / reverse / remap applied) becomes its own audio asset, placed
        // over the clip; the clip is muted in the same undo step.
        item('extract-audio', 'Extract Audio', () => extractClipAudio(layerId), Music),
        // B97: an ML person / subject matte baked from the clip, set as its luma track matte (modal: model, range, refine).
        item('silhouette-matte', 'Create Silhouette Matte', () => useSilhouetteMatteStore.getState().show(layerId), PersonStanding),
        // B98: optical-flow in-between frames baked for the source range the clip shows (modal: range, factor, quality).
        item('flow-slowmo', 'Bake Flow Slow Motion', () => useFlowBakeStore.getState().show(layerId), Waves),
        // B99: the point tracker session (on-canvas point + Inspector > Video > Point tracker).
        item('track-point', 'Track Point', () => {
          const l = useEditorStore.getState().composition.layers.find((q) => q.id === layerId);
          if (l && l.type === 'video') { ed.selectLayer(layerId); openTracker(l); }
        }, Crosshair),
        item('freeze-frame-vid', 'Freeze on Playhead', () => ed.freezeVideoOnPlayhead(layerId), Image),
      ],
    },
  ];
}

// ─── MEDIA POOL EMPTY SPACE CONTEXT MENU ────────────────────────────────────

export function buildMediaPoolEmptyMenu(): MenuEntry[] {
  const pool = useMediaPoolStore.getState();
  return [
    {
      type: 'group',
      label: 'Import',
      items: [
        item('import-media', 'Import Media', () => pool.onImport?.(), Upload, 'Ctrl+I'),
        item('import-folder', 'Import Folder', () => pool.onImport?.({ directory: true }), FolderPlus),
        item('import-audio', 'Import Audio', () => pool.onImport?.({ accept: 'audio/*' }), Music),
        item('generate-sound', 'Generate Sound', () => useGenerateSoundStore.getState().show(), AudioLines),
        disabled('import-sequence', 'Import Image Sequence', Image),
      ],
    },
    {
      type: 'group',
      label: 'Organization',
      items: [
        disabled('new-folder', 'New Folder', FolderPlus),
        disabled('new-smart-folder', 'New Smart Folder', Folder),
      ],
    },
    {
      type: 'group',
      label: 'View',
      items: [
        check('view-grid', 'Grid View', pool.viewMode === 'grid', () => pool.setViewMode('grid'), LayoutGrid),
        check('view-list', 'List View', pool.viewMode === 'list', () => pool.setViewMode('list'), List),
        check('large-thumbs', 'Large Thumbnails', pool.thumbSize === 'large', () => pool.setThumbSize('large'), Maximize2),
        check('small-thumbs', 'Small Thumbnails', pool.thumbSize === 'small', () => pool.setThumbSize('small'), Minimize2),
      ],
    },
    {
      type: 'submenu',
      id: 'sort-sub',
      label: 'Sort By',
      icon: SortAsc,
      items: [
        check('sort-name', 'Name', pool.sortMode === 'name', () => pool.setSortMode('name'), SortAsc),
        check('sort-date', 'Date', pool.sortMode === 'date', () => pool.setSortMode('date'), Clock),
        check('sort-duration', 'Duration', pool.sortMode === 'duration', () => pool.setSortMode('duration'), Clock),
        check('sort-type', 'Type', pool.sortMode === 'type', () => pool.setSortMode('type'), Layers),
      ],
    },
    {
      type: 'group',
      label: 'Maintenance',
      items: [
        item('remove-unused', 'Remove Unused Media', () => {
          const ed = useEditorStore.getState();
          const used = new Set<string>();
          for (const l of ed.composition.layers) {
            const a = l as { video?: { assetId?: string }; image?: { assetId?: string }; audio?: { assetId?: string } };
            const id = a.video?.assetId ?? a.image?.assetId ?? a.audio?.assetId;
            if (id) used.add(id);
          }
          const unused = mediaAssetManager.getAllAssets().filter((asset) => !used.has(asset.id));
          if (unused.length === 0) { window.alert('No unused media to remove.'); return; }
          if (!window.confirm(`Remove ${unused.length} unused asset(s) from this project?`)) return;
          for (const asset of unused) void mediaAssetManager.removeAsset(asset.id);
        }, Trash2),
        item('refresh-media', 'Refresh Media', () => pool.onRefresh?.(), RefreshCcw),
      ],
    },
  ];
}

// ─── MEDIA ASSET CONTEXT MENUS ──────────────────────────────────────────────

export function buildMediaAssetMenu(assetType: 'image' | 'video' | 'audio', assetId: string): MenuEntry[] {
  const ed = useEditorStore.getState();
  const pool = useMediaPoolStore.getState();
  const cx = Math.round(ed.composition.settings.width / 2);
  const cy = Math.round(ed.composition.settings.height / 2);
  const addToTimeline = () => {
    if (assetType === 'image') ed.addImageFromAsset(assetId, cx, cy);
    else if (assetType === 'video') ed.addVideoFromAsset(assetId, cx, cy);
    else ed.addAudioFromAsset(assetId);
  };

  // Run an in-browser audio transform → new WAV asset in the pool.
  const runAudioOp = (transform: Parameters<typeof processAudioAsset>[2], suffix: string) => {
    const pid = useProjectStore.getState().activeProjectId;
    if (!pid) return;
    processAudioAsset(assetId, pid, transform, suffix)
      .then((id) => { if (id) pool.onRefresh?.(); else window.alert('No decoded audio available for this asset.'); })
      .catch(() => window.alert('Audio processing failed.'));
  };

  // Client-side onset/tempo analysis → BPM readout or beat markers on the ruler.
  const runBeatDetect = (mode: 'beats' | 'bpm') => {
    extractMonoAudio(assetId)
      .then(({ samples, sampleRate }) => {
        const { beats, bpm } = detectBeats(samples, sampleRate);
        if (mode === 'bpm') {
          window.alert(bpm > 0
            ? `Estimated tempo: ~${bpm} BPM (${beats.length} onsets detected).`
            : 'Could not determine a tempo for this clip.');
        } else if (beats.length === 0) {
          window.alert('No beats detected in this clip.');
        } else {
          const st = useEditorStore.getState();
          const fps = st.composition.settings.frameRate;
          st.addMarkersAtFrames(beats.map((t) => t * fps), { namePrefix: 'Beat', color: '#f59e0b' });
        }
      })
      .catch(() => window.alert('Beat analysis failed. The clip may have no audio.'));
  };

  // Re-register this asset's underlying blob as a brand-new pool asset.
  const duplicateAsset = () => {
    const pid = useProjectStore.getState().activeProjectId;
    const url = mediaAssetManager.getObjectUrl(assetId);
    const asset = mediaAssetManager.getAsset(assetId);
    if (!pid || !url || !asset) return;
    fetch(url)
      .then((r) => r.blob())
      .then(async (blob) => {
        const copyName = asset.name.replace(/(\.[^.]+)?$/, ' copy$1');
        const file = new File([blob], copyName, { type: blob.type || asset.mimeType });
        if (assetType === 'image') await mediaAssetManager.importImage(file, pid);
        else if (assetType === 'video') await mediaAssetManager.importVideo(file, pid);
        else await mediaAssetManager.importAudio(file, pid);
        pool.onRefresh?.();
      })
      .catch(() => window.alert('Could not duplicate this asset.'));
  };

  const base: MenuEntry[] = [
    {
      type: 'group',
      label: 'Basic',
      items: [
        item('add-timeline', 'Add to Timeline', addToTimeline, Plus),
        item('add-new-layer', 'Add to New Layer', addToTimeline, Layers),
        item('preview-asset', 'Preview', () => pool.setPreviewAsset(assetId), Play),
        item('rename-asset', 'Rename', () => {
          const cur = mediaAssetManager.getAsset(assetId)?.name ?? '';
          const n = window.prompt('Rename asset:', cur);
          if (n && n.trim()) { mediaAssetManager.renameAsset(assetId, n.trim()); pool.onRefresh?.(); }
        }, Pencil),
        item('duplicate-asset', 'Duplicate', duplicateAsset, Copy),
      ],
    },
    {
      type: 'group',
      label: 'Organization',
      items: [
        pool.folders.length > 0
          ? {
              type: 'submenu' as const,
              id: 'move-folder',
              label: 'Move to Folder',
              icon: FolderPlus,
              items: pool.folders.map((f) =>
                item(`mv-${f.id}`, f.name, () => {
                  void addAssetToFolder(f.id, assetId).then((ok) => {
                    if (ok) pool.onFolderRefresh?.();
                    else window.alert('Could not move to folder. Folders require a cloud connection.');
                  });
                }, FolderPlus)
              ),
            }
          : disabled('move-folder', 'Move to Folder (no folders)', FolderPlus),
        ...(assetType === 'video'
          ? [item('create-subclip', 'Create Subclip…', () => {
              const meta = mediaAssetManager.getMetadata(assetId);
              const dur = meta ? meta.duration.toFixed(2) : '?';
              const startStr = window.prompt(`Subclip start (seconds, 0–${dur}):`, '0');
              if (startStr === null) return;
              const endStr = window.prompt(`Subclip end (seconds, 0–${dur}):`, dur);
              if (endStr === null) return;
              const start = parseFloat(startStr);
              const end = parseFloat(endStr);
              if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
                ed.addVideoSubclip(assetId, start, end);
              }
            }, Scissors)]
          : []),
        disabled('add-tag', 'Add Tag', Tag),
        item('add-fav', 'Add Favorite', () => {
          void addAssetToFavorites(assetId).then((ok) => {
            if (ok) pool.onFolderRefresh?.();
            else window.alert('Favorites require a cloud connection.');
          });
        }, Star),
      ],
    },
    {
      type: 'group',
      label: 'Technical',
      items: [
        item('show-metadata', 'Show Metadata', () => {
          const lines: string[] = [`Type: ${assetType}`];
          if (assetType === 'video') {
            const m = mediaAssetManager.getMetadata(assetId);
            if (m) lines.push(`Resolution: ${m.width}×${m.height}`, `Duration: ${m.duration.toFixed(2)}s`, `Frame rate: ${m.frameRate.toFixed(2)} fps`, `Codec: ${m.codec}`, `Audio: ${m.hasAudio ? 'yes' : 'no'}`);
          } else if (assetType === 'image') {
            const m = mediaAssetManager.getImageMetadata(assetId);
            if (m) lines.push(`Resolution: ${m.width}×${m.height}`, `Format: ${m.format}`);
          } else {
            const m = mediaAssetManager.getAudioMetadata(assetId);
            if (m) lines.push(`Duration: ${m.duration.toFixed(2)}s`, `Sample rate: ${m.sampleRate} Hz`, `Channels: ${m.channels}`);
          }
          window.alert(lines.join('\n'));
        }, Settings),
        item('reveal-file', 'Download Original', () => {
          const url = mediaAssetManager.getObjectUrl(assetId);
          if (!url) return;
          const a = document.createElement('a');
          a.href = url;
          a.download = mediaAssetManager.getAsset(assetId)?.name ?? 'asset';
          document.body.appendChild(a);
          a.click();
          a.remove();
        }, Download),
        item('relink-file', 'Relink File', () => pickReplacement(assetId), RefreshCcw),
        item('replace-media', 'Replace Media', () => pickReplacement(assetId), Upload),
      ],
    },
  ];

  if (assetType === 'image') {
    base.push({
      type: 'group',
      label: 'Image',
      items: [
        item('set-bg', 'Set as Background', () => ed.addImageAsBackground(assetId), Image),
        disabled('convert-shape', 'Convert to Shape', Square),
        item('crop-img', 'Crop', () => { ed.cropImageAsset(assetId); useInspectorStore.getState().requestTab('masks'); }, Scissors),
        item('smart-crop', 'Smart Crop', () => useSmartCropStore.getState().show(assetId), Crop),
        item('auto-fit', 'Auto Fit Canvas', () => ed.addImageFitCanvas(assetId), Maximize),
      ],
    });
    base.push({
      type: 'submenu',
      id: 'ai-image',
      label: 'AI',
      icon: Wand2,
      items: [
        item('remove-bg', 'Remove Background', () => { if (requirePro('ai')) useAiImageStore.getState().open(assetId, 'remove-bg'); }, Wand2),
        item('upscale', 'Upscale (2×)', () => { if (requirePro('ai')) useAiImageStore.getState().open(assetId, 'upscale'); }, ZoomIn),
        item('face-blur', 'Face Blur', () => useFaceBlurStore.getState().show(assetId), ShieldAlert),
        item('color-match', 'Color Match', () => useColorMatchStore.getState().show(assetId), Palette),
        item('cutout-shadow', 'Cutout + Shadow', () => useCutoutShadowStore.getState().show(assetId), Layers),
        item('color-grade', 'Color Grade', () => useColorGradeStore.getState().show(assetId), Palette),
        item('chroma-key', 'Chroma Key', () => useChromaKeyStore.getState().show(assetId), ScanLine),
        item('retouch', 'Retouch', () => useRetouchStore.getState().show(assetId), Feather),
        disabled('gen-variations', 'Generate Variations', Sparkles),
      ],
    });
  }

  if (assetType === 'video') {
    base.push({
      type: 'group',
      label: 'Video',
      items: [
        item('vid-proxy', 'Create Proxy', () => videoDecoderPool.setProxyMode(assetId, DEFAULT_PROXY_SCALE), Film),
        item('vid-thumb-sheet', 'Generate Thumbnail Sheet', () => {
          generateThumbnailSheet(assetId).catch(() => window.alert('Could not generate a thumbnail sheet. Add the clip to the timeline first so its decoder is active.'));
        }, LayoutGrid),
        // B93: the asset's whole sound as its own audio asset, placed at the playhead.
        item('vid-extract-audio', 'Extract Audio', () => {
          const pid = useProjectStore.getState().activeProjectId;
          if (!pid) return;
          extractAudioSegmentAsset(assetId, pid)
            .then(({ assetId: newId }) => {
              useEditorStore.getState().placeAudioClip(newId, { inPoint: useTimelineStore.getState().currentFrame });
              pool.onRefresh?.();
            })
            .catch((e: Error) => window.alert(`Could not extract the audio: ${e.message}`));
        }, Music),
      ],
    });
    base.push({
      type: 'submenu',
      id: 'ai-video',
      label: 'AI',
      icon: Wand2,
      items: [
        item('scene-detect', 'Scene Detection', () => {
          detectSceneCuts(assetId)
            .then((cutSecs) => {
              if (cutSecs.length === 0) { window.alert('No scene cuts detected.'); return; }
              const st = useEditorStore.getState();
              const fps = st.composition.settings.frameRate;
              st.addMarkersAtFrames(cutSecs.map((s) => s * fps), { namePrefix: 'Cut', color: '#38bdf8' });
            })
            .catch(() => window.alert('Scene detection failed. Add the clip to the timeline first so its decoder is active.'));
        }, ScanLine),
        // Add the video to the timeline, then open the (fully-built) caption engine on it.
        item('auto-captions', 'Auto Captions', () => {
          ed.addVideoFromAsset(assetId, cx, cy);
          const st = useEditorStore.getState();
          const lid = st.selection.activeId;
          const layer = lid ? st.composition.layers.find((l) => l.id === lid) : null;
          if (lid && layer) {
            useCaptionStore.getState().open({ layerId: lid, assetId, clipStartFrame: layer.inPoint, name: layer.name });
          }
        }, Type),
        // B99: add the video to the timeline, then open the point tracker on it.
        item('motion-track', 'Motion Tracking', () => {
          ed.addVideoFromAsset(assetId, cx, cy);
          const st = useEditorStore.getState();
          const lid = st.selection.activeId;
          const layer = lid ? st.composition.layers.find((l) => l.id === lid) : null;
          if (layer && layer.type === 'video') openTracker(layer);
        }, Crosshair),
      ],
    });
  }

  if (assetType === 'audio') {
    base.push({
      type: 'group',
      label: 'Processing',
      items: [
        item('audio-normalize', 'Normalize', () => runAudioOp(normalize, 'normalized'), AudioLines),
        item('audio-amplify', 'Amplify…', () => {
          const s = window.prompt('Amplify by (dB - positive louder, negative quieter):', '6');
          const db = s ? parseFloat(s) : NaN;
          if (!Number.isFinite(db)) return;
          runAudioOp(amplifyBy(Math.pow(10, db / 20)), 'amplified');
        }, Volume2),
        disabled('audio-noise', 'Reduce Noise', Waves),
        // Add the audio to the timeline, then open the (fully-built) silence stripper on it.
        item('audio-silence', 'Remove Silence', () => {
          ed.addAudioFromAsset(assetId);
          const lid = useEditorStore.getState().selection.activeId;
          if (lid) useSilenceStore.getState().open(lid);
        }, VolumeX),
      ],
    });
    base.push({
      type: 'group',
      label: 'Analysis',
      items: [
        item('detect-bpm', 'Detect BPM', () => runBeatDetect('bpm'), Activity),
        item('detect-beats', 'Detect Beats', () => runBeatDetect('beats'), AudioLines),
        disabled('detect-key', 'Detect Key', Music),
        item('detect-loudness', 'Detect Loudness', () => {
          const wf = mediaAssetManager.getWaveform(assetId);
          if (!wf || !wf.peaks || wf.peaks.length === 0) { window.alert('No waveform available for this asset.'); return; }
          let sumSq = 0;
          for (let i = 0; i < wf.peaks.length; i++) sumSq += wf.peaks[i] * wf.peaks[i];
          const rms = Math.sqrt(sumSq / wf.peaks.length);
          const dbfs = rms > 0 ? 20 * Math.log10(rms) : -Infinity;
          window.alert(`Approx. loudness: ${dbfs.toFixed(1)} dBFS (RMS)`);
        }, Gauge),
      ],
    });
    base.push({
      type: 'group',
      label: 'Conversion',
      items: [
        item('to-mono', 'Convert to Mono', () => runAudioOp(toMono, 'mono'), AudioLines),
        item('to-stereo', 'Convert to Stereo', () => runAudioOp(toStereo, 'stereo'), Waves),
      ],
    });
  }

  return base;
}

// ─── KEYFRAME CONTEXT MENU ──────────────────────────────────────────────────

export function buildKeyframeMenu(isSingle: boolean, ctx?: KeyframeMenuContext): MenuEntry[] {
  const ed = useEditorStore.getState();
  const currentFrame = useTimelineStore.getState().currentFrame;
  const layerId = ctx?.layerId ?? null;
  const targets = ctx?.targets ?? [];
  const active = layerId !== null && targets.length > 0;

  // Enabled item only when there's a resolved keyframe selection; otherwise grey.
  const kf = (id: string, label: string, action: () => void, icon?: LucideIcon, shortcut?: string): MenuEntry =>
    active ? item(id, label, action, icon, shortcut) : disabled(id, label, icon, shortcut);
  const setInterp = (interpolation: InterpolationType, handleIn?: Vec2, handleOut?: Vec2) => () => {
    if (layerId) ed.setKeyframeInterpolation(layerId, targets, interpolation, handleIn, handleOut);
  };
  const L = layerId ?? ''; // safe to capture; kf() gates every action on `active`

  const base: MenuEntry[] = [
    {
      type: 'group',
      label: 'Edit',
      items: [
        kf('kf-copy', 'Copy', () => ed.copyKeyframes(L, targets), Copy, 'Ctrl+C'),
        kf('kf-paste', 'Paste', () => ed.pasteKeyframes(L, currentFrame), Clipboard, 'Ctrl+V'),
        kf('kf-duplicate', 'Duplicate', () => ed.duplicateKeyframes(L, targets), Copy, 'Ctrl+D'),
        kf('kf-delete', 'Delete', () => ed.deleteKeyframes(L, targets), Trash2, 'Del'),
      ],
    },
    {
      type: 'group',
      label: 'Timing',
      items: [
        kf('kf-move-playhead', 'Move to Playhead', () => ed.moveKeyframesToFrame(L, targets, currentFrame), Crosshair),
        kf('kf-align-prev', 'Align to Previous', () => ed.alignKeyframes(L, targets, 'prev'), AlignCenter),
        kf('kf-align-next', 'Align to Next', () => ed.alignKeyframes(L, targets, 'next'), AlignCenter),
      ],
    },
    {
      type: 'group',
      label: 'Interpolation',
      items: [
        kf('interp-linear', 'Linear', setInterp('linear'), MoveVertical),
        kf('interp-ease-in', 'Ease In', setInterp('bezier', EASE_IN[0], EASE_IN[1]), Sparkles),
        kf('interp-ease-out', 'Ease Out', setInterp('bezier', EASE_OUT[0], EASE_OUT[1]), Sparkles),
        kf('interp-ease-io', 'Ease In Out', setInterp('bezier', EASE_IO[0], EASE_IO[1]), Sparkles),
        kf('interp-hold', 'Hold', setInterp('hold'), Pause),
      ],
    },
    {
      type: 'group',
      label: 'Bezier',
      items: [
        kf('bez-bezier', 'Bezier', setInterp('bezier'), Activity),
        kf('bez-auto', 'Auto Bezier', setInterp('bezier', EASE_IO[0], EASE_IO[1]), Activity),
        kf('bez-continuous', 'Continuous', () => ed.setKeyframeTangentMode(L, targets, 'continuous'), Activity),
        kf('bez-broken', 'Broken Tangents', () => ed.setKeyframeTangentMode(L, targets, 'broken'), Activity),
      ],
    },
    {
      type: 'group',
      label: 'Motion Path (Spatial)',
      items: [
        kf('sp-smooth', 'Smooth Path (Auto Bezier)', () => ed.setKeyframeSpatialMode(L, targets, 'auto'), Spline),
        kf('sp-linear', 'Linear Path', () => ed.setKeyframeSpatialMode(L, targets, 'linear'), MoveVertical),
        kf('sp-rove', 'Rove Across Time', () => ed.roveKeyframesAcrossTime(L, targets[0]?.propertyPath ?? 'transform.position'), Waves),
      ],
    },
    {
      type: 'group',
      label: 'Overshoot & Bounce',
      items: [
        kf('ease-back-out', 'Back (overshoot)', () => ed.setKeyframeEasing(L, targets, 'backOut'), Sparkles),
        kf('ease-back-io', 'Back In-Out', () => ed.setKeyframeEasing(L, targets, 'backInOut'), Sparkles),
        kf('ease-elastic-out', 'Elastic', () => ed.setKeyframeEasing(L, targets, 'elasticOut'), Sparkles),
        kf('ease-bounce-out', 'Bounce', () => ed.setKeyframeEasing(L, targets, 'bounceOut'), Sparkles),
        kf('ease-clear', 'Remove Ease', () => ed.setKeyframeEasing(L, targets, null), MoveVertical),
      ],
    },
    {
      type: 'group',
      label: 'Utilities',
      items: [
        kf('kf-reverse', 'Reverse Keyframes', () => ed.reverseKeyframeValues(L, targets), Rewind),
        kf('kf-mirror', 'Mirror Keyframes', () => ed.mirrorKeyframeTime(L, targets), Copy),
        kf('kf-bake', 'Bake Keyframes', () => ed.bakeKeyframes(L, targets), Activity),
      ],
    },
  ];

  if (!isSingle) {
    base.push({
      type: 'group',
      label: 'Distribution',
      items: [
        kf('kf-even-space', 'Evenly Space', () => ed.distributeKeyframes(L, targets), AlignCenter),
        kf('kf-compress', 'Compress', () => ed.scaleKeyframeTime(L, targets, 0.5), Minimize2),
        kf('kf-expand', 'Expand', () => ed.scaleKeyframeTime(L, targets, 2), Maximize2),
      ],
    });
    base.push({
      type: 'group',
      label: 'Multi-Keyframe',
      items: [
        kf('kf-ease-all', 'Ease All', setInterp('bezier', EASE_IO[0], EASE_IO[1]), Sparkles),
        kf('kf-linearize', 'Linearize All', setInterp('linear'), MoveVertical),
        kf('kf-smooth', 'Smooth All', setInterp('bezier', EASE_IO[0], EASE_IO[1]), Waves),
        // Organic assistants (Category 1 - B4b): The Smoother rounds values; The Wiggler adds tremble.
        kf('kf-smoother', 'Smoother (round values)', () => ed.smoothKeyframes(L, targets), Waves),
        kf('kf-expo-scale', 'Exponential Scale', () => ed.exponentialScaleKeyframes(L, targets), Maximize2),
        kf('kf-wiggler', 'Wiggler…', () => {
          const s = window.prompt('Wiggle amount (value units):', '20');
          const amp = s ? parseFloat(s) : NaN;
          if (Number.isFinite(amp) && amp > 0) ed.wiggleKeyframes(L, targets, amp, Math.floor(Math.random() * 1e9));
        }, Zap),
        // Reverse-time mirrors about the PLAYHEAD (distinct from Mirror, which uses the span center).
        kf('kf-reverse-time', 'Reverse Timing', () => ed.mirrorKeyframeTime(L, targets, currentFrame), Rewind),
        kf('kf-scale-time', 'Scale Timing…', () => {
          const s = window.prompt('Scale factor (2 = slower, 0.5 = faster):', '2');
          const f = s ? parseFloat(s) : NaN;
          if (Number.isFinite(f) && f > 0) ed.scaleKeyframeTime(L, targets, f);
        }, FastForward),
        kf('kf-offset-time', 'Offset Timing…', () => {
          const s = window.prompt('Offset in frames (+ later, − earlier):', '10');
          const d = s ? parseInt(s, 10) : NaN;
          if (Number.isFinite(d)) ed.offsetKeyframeTime(L, targets, d);
        }, Clock),
      ],
    });
  }

  return base;
}
