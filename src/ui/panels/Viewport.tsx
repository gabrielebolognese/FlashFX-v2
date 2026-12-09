import { useRef, useEffect, useState, useCallback } from 'react';
import { WebGPURenderer } from '../../engine/renderer';
import { onFontsChanged } from '../../engine/fonts';
import { generateRulerTicks } from '../../core/rulers';
import { timelineEngine } from '../../engine/timeline';
import { playbackController } from '../../store/timeline';
import { useTimelineStore } from '../../store/timeline';
import { useEditorStore } from '../../store/editor';
import { importFilesToPool } from '../../engine/media/importToPool';
import { mediaAssetManager } from '../../engine/media/assetManager';
import { useGridStore } from '../../store/grid';
import { usePreviewStore, getQualityScale, getMotionBlurSamples } from '../../store/preview';
import { useViewportNavStore } from '../../store/viewportNav';
import { useProjectStore } from '../../project-system/hooks/useProjectStore';
import { TransformOverlay } from './TransformOverlay';
import { MotionPathOverlay } from './MotionPathOverlay';
import { MaskOverlay } from './MaskOverlay';
import { TrackerOverlay } from './TrackerOverlay';
import { GridOverlay } from './GridOverlay';
import { ShapeCreationOverlay } from './ShapeCreationOverlay';
import { TextCreationOverlay } from './TextCreationOverlay';
import { TextEditOverlay } from './TextEditOverlay';
import { QuickTextPanel } from './QuickTextPanel';
import { PenToolOverlay } from './PenToolOverlay';
import { BoundingBoxesOverlay } from './BoundingBoxesOverlay';
import { SafeAreasOverlay } from './SafeAreasOverlay';
import { AnimatedPathsOverlay } from './AnimatedPathsOverlay';
import { PositionPathOverlay } from './PositionPathOverlay';
import { MultiFieldWarning } from './MultiFieldWarning';
import { ImageSizePrompt } from './ImageSizePrompt';
import { useShapeToolStore, isShapeTool, isTextTool } from '../../store/shapeTool';
import { useTextEditStore } from '../../store/textEdit';
import { useRecoveryStore } from '../../store/recovery';
import { editorRecovery } from '../../engine/recovery';
import { ZoomIn, ZoomOut, Maximize2, Video, VideoOff, Camera } from 'lucide-react';
import { useContextMenu } from '../context-menu';
import { buildCanvasMenu } from '../context-menu/menuDefinitions';

export function Viewport() {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const { show: showContextMenu } = useContextMenu();
  const rendererRef = useRef<WebGPURenderer | null>(null);

  const composition = useEditorStore((s) => s.composition);
  // Linked styles are a resolve input (getStyle read-through) that lives OUTSIDE `composition`, so the
  // resolve-context effect below depends on it too - otherwise a style edit wouldn't refresh the
  // TimelineEngine (and its per-frame resolve cache would go stale until the next composition change).
  const styles = useEditorStore((s) => s.styles);
  const activeGroupId = useEditorStore((s) => s.activeGroupId);
  const selectLayer = useEditorStore((s) => s.selectLayer);
  const activeLayerId = useEditorStore((s) => s.selection.activeId);
  const addImageFromAsset = useEditorStore((s) => s.addImageFromAsset);
  const addVideoFromAsset = useEditorStore((s) => s.addVideoFromAsset);
  const addAudioFromAsset = useEditorStore((s) => s.addAudioFromAsset);
  // NB: currentFrame is intentionally NOT subscribed here - it changes every played
  // frame and would re-render the whole viewport + all overlays. The <FrameCounter>
  // leaf below owns that subscription so only it updates per frame.
  const addGuideline = useGridStore((s) => s.addGuideline);
  const activeProjectId = useProjectStore((s) => s.activeProjectId);

  const zoom = useViewportNavStore((s) => s.zoom);
  const panX = useViewportNavStore((s) => s.panX);
  const panY = useViewportNavStore((s) => s.panY);
  const isPanning = useViewportNavStore((s) => s.isPanning);
  const zoomAtPoint = useViewportNavStore((s) => s.zoomAtPoint);
  const pan = useViewportNavStore((s) => s.pan);
  const setIsPanning = useViewportNavStore((s) => s.setIsPanning);
  const resetView = useViewportNavStore((s) => s.resetView);

  const [containerSize, setContainerSize] = useState<{ width: number; height: number }>({ width: 0, height: 0 });
  const [dragOver, setDragOver] = useState(false);

  const panStartRef = useRef<{ x: number; y: number } | null>(null);

  const compW = composition.settings.width;
  const compH = composition.settings.height;

  const previewQuality = usePreviewStore((s) => s.quality);
  const transparencyGrid = usePreviewStore((s) => s.transparencyGrid);
  const pixelPreview = usePreviewStore((s) => s.pixelPreview);
  const globalMotionBlur = usePreviewStore((s) => s.globalMotionBlur);
  const disableEffects = usePreviewStore((s) => s.disableEffects);
  const cameraDisabled = usePreviewStore((s) => s.cameraDisabled);
  const toggleCameraDisabled = usePreviewStore((s) => s.toggleCameraDisabled);
  const qualityScale = getQualityScale(previewQuality);

  const rendererEpoch = useRecoveryStore((s) => s.rendererEpoch);

  useEffect(() => {
    editorRecovery.startMonitor();
    return () => editorRecovery.stopMonitor();
  }, []);

  // Track container size
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const update = () => {
      const { width, height } = container.getBoundingClientRect();
      setContainerSize({ width, height });
      // Publish to the store so menu-driven Fill/Frame actions know the viewport size.
      useViewportNavStore.getState().setContainerSize(width, height);
    };
    update();
    const observer = new ResizeObserver(update);
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  // Compute canvas display geometry with viewport nav applied
  const getCanvasGeometry = useCallback(() => {
    const { width: cw, height: ch } = containerSize;
    if (cw <= 0 || ch <= 0) return { width: 0, height: 0, left: 0, top: 0 };

    const padding = 24;
    const availW = cw - padding * 2;
    const availH = ch - padding * 2;
    if (availW <= 0 || availH <= 0) return { width: 0, height: 0, left: 0, top: 0 };

    const baseScale = Math.min(availW / compW, availH / compH);
    const effectiveScale = baseScale * zoom;

    const w = compW * effectiveScale;
    const h = compH * effectiveScale;

    const left = (cw - w) / 2 + panX;
    const top = (ch - h) / 2 + panY;

    return { width: w, height: h, left, top };
  }, [containerSize, compW, compH, zoom, panX, panY]);

  const canvasStyle = getCanvasGeometry();

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    canvas.width = Math.max(1, Math.round(compW * qualityScale));
    canvas.height = Math.max(1, Math.round(compH * qualityScale));

    const renderer = new WebGPURenderer();
    rendererRef.current = renderer;

    let disposed = false;
    const unsubscribeDeviceLost = renderer.onDeviceLost((reason) => {
      editorRecovery.handleDeviceLost(reason);
    });

    renderer.initialize(canvas).then((ok) => {
      if (disposed) return;
      if (!ok) {
        console.error('WebGPU init failed');
        editorRecovery.reportInitFailure('WebGPU failed to initialize (no adapter/device or unsupported browser)');
        return;
      }
      editorRecovery.reportInitSuccess();
      playbackController.attachRenderer(renderer);
      playbackController.renderCurrentFrame();
    }).catch((err) => {
      if (disposed) return;
      editorRecovery.reportInitFailure(
        err instanceof Error ? err.message : 'WebGPU initialization threw an error',
      );
    });

    return () => {
      disposed = true;
      unsubscribeDeviceLost();
      playbackController.detachRenderer();
      renderer.destroy();
      rendererRef.current = null;
    };
  }, [compW, compH, qualityScale, rendererEpoch]);

  useEffect(() => {
    timelineEngine.setComposition(composition);
    // Precomp layers resolve their referenced sub-compositions from the registry.
    timelineEngine.setResolveContext({
      getComposition: (id) => useEditorStore.getState().getComposition(id),
      getStyle: (id) => useEditorStore.getState().styles[id], // M21 - linked styles read-through
    });
    playbackController.setFrameRate(composition.settings.frameRate);
    playbackController.setDuration(composition.settings.durationFrames);
    playbackController.renderCurrentFrame();
  }, [composition, styles]);

  // Repaint whenever the font set changes (bundled faces finish loading, or a custom font is
  // imported/removed) so a static frame re-rasterizes with the real face.
  useEffect(() => onFontsChanged(() => playbackController.renderCurrentFrame()), []);

  // Repaint when media assets become ready (lazy image decode lands, video restore finishes) so
  // streamed-in content appears on a static frame without the user having to interact. rAF-coalesced
  // so a burst of asset-ready notifications (e.g. a project full of images) costs at most one render
  // per frame instead of one per asset.
  useEffect(() => {
    let scheduled = false;
    return mediaAssetManager.subscribe(() => {
      if (scheduled) return;
      scheduled = true;
      requestAnimationFrame(() => { scheduled = false; playbackController.renderCurrentFrame(); });
    });
  }, []);

  // On-canvas text editing: hide the edited layer's rendered text (the textarea shows it),
  // then repaint so the change is reflected whether or not playback is running.
  const editingTextLayerId = useTextEditStore((s) => s.editingLayerId);
  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer) return;
    renderer.setEditingTextLayerId(editingTextLayerId);
    playbackController.renderCurrentFrame();
  }, [editingTextLayerId]);

  useEffect(() => {
    const renderer = rendererRef.current;
    if (!renderer) return;
    renderer.setMotionBlurSamples(globalMotionBlur ? getMotionBlurSamples(previewQuality, composition.settings.motionBlurSamples ?? 16) : 1);
    renderer.setEffectsPreviewDisabled(disableEffects);
    renderer.setCameraDisabled(cameraDisabled);
    playbackController.renderCurrentFrame();
  }, [globalMotionBlur, previewQuality, disableEffects, cameraDisabled, rendererEpoch, composition.settings.motionBlurSamples]);

  // Wheel zoom - cursor-centered (native listener for passive:false)
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const handleWheel = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const rect = el.getBoundingClientRect();
      const cursorX = e.clientX - rect.left;
      const cursorY = e.clientY - rect.top;
      useViewportNavStore.getState().zoomAtPoint(e.deltaY, cursorX, cursorY, rect.width, rect.height);
    };
    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => el.removeEventListener('wheel', handleWheel);
  }, []);

  // Middle mouse pan
  const handlePointerDown = useCallback((e: React.PointerEvent) => {
    if (e.button === 1) {
      e.preventDefault();
      e.stopPropagation();
      panStartRef.current = { x: e.clientX, y: e.clientY };
      setIsPanning(true);
      (e.target as HTMLElement).setPointerCapture(e.pointerId);
      return;
    }
    // Left-click on the empty viewport area OUTSIDE the canvas (the letterbox) deselects
    // everything - canvas + timeline - matching clicking empty canvas and pressing Esc. The
    // target is the container itself only when no layer/overlay/control was hit.
    if (e.button === 0 && e.target === containerRef.current) {
      useEditorStore.getState().deselectAll();
    }
  }, [setIsPanning]);

  const handlePointerMove = useCallback((e: React.PointerEvent) => {
    if (!panStartRef.current) return;
    const dx = e.clientX - panStartRef.current.x;
    const dy = e.clientY - panStartRef.current.y;
    panStartRef.current = { x: e.clientX, y: e.clientY };
    pan(dx, dy);
  }, [pan]);

  const handlePointerUp = useCallback((e: React.PointerEvent) => {
    if (e.button === 1 && panStartRef.current) {
      panStartRef.current = null;
      setIsPanning(false);
      (e.target as HTMLElement).releasePointerCapture(e.pointerId);
    }
  }, [setIsPanning]);

  // Drag & drop
  const handleDragOver = useCallback((e: React.DragEvent) => {
    if (e.dataTransfer.types.includes('application/x-mediapool-asset') || e.dataTransfer.types.includes('Files')) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'copy';
      setDragOver(true);
    }
  }, []);

  const handleDragLeave = useCallback((e: React.DragEvent) => {
    if (e.currentTarget.contains(e.relatedTarget as Node)) return;
    setDragOver(false);
  }, []);

  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);

    // Handle media pool asset drag
    const raw = e.dataTransfer.getData('application/x-mediapool-asset');
    if (raw) {
      try {
        const data = JSON.parse(raw) as { id: string; type: string; name: string; width: number; height: number };

        const rect = containerRef.current?.getBoundingClientRect();
        if (!rect) return;
        const dropScreenX = e.clientX - rect.left;
        const dropScreenY = e.clientY - rect.top;

        const { width: cw, height: ch, left, top } = canvasStyle;
        const relX = dropScreenX - left;
        const relY = dropScreenY - top;

        let compX: number;
        let compY: number;

        if (relX >= 0 && relX <= cw && relY >= 0 && relY <= ch) {
          compX = (relX / cw) * compW;
          compY = (relY / ch) * compH;
        } else {
          compX = compW / 2;
          compY = compH / 2;
        }

        if (data.type === 'image') {
          addImageFromAsset(data.id, compX, compY);
        } else if (data.type === 'video') {
          addVideoFromAsset(data.id, compX, compY);
        } else if (data.type === 'audio') {
          // Audio has no canvas placement - drop anywhere adds it to the timeline.
          addAudioFromAsset(data.id);
        }
      } catch { /* not a media-pool drag payload: ignore */ }
      return;
    }

    // Native OS file drop → import into the media pool only (bounded concurrency, no auto-place, so a
    // big batch can't crash the app). The user drags pool assets onto the canvas/timeline to use them.
    const files = e.dataTransfer.files;
    if (files.length && activeProjectId) void importFilesToPool(files, activeProjectId);
  }, [canvasStyle, compW, compH, addImageFromAsset, addVideoFromAsset, addAudioFromAsset, activeProjectId]);

  const activeTool = useShapeToolStore((s) => s.activeTool);
  const shapeToolActive = isShapeTool(activeTool);
  const textToolActive = isTextTool(activeTool);

  const overlayStyle: React.CSSProperties = {
    position: 'absolute',
    width: canvasStyle.width,
    height: canvasStyle.height,
    left: canvasStyle.left,
    top: canvasStyle.top,
  };

  const zoomPercent = Math.round(zoom * 100);

  // Only surface the "disable camera" toggle when the comp actually has a camera - otherwise
  // the screen is already flat 2D and the control would be meaningless.
  const hasCamera = composition.layers.some((l) => l.type === 'camera');
  // Cameras are point objects with no on-canvas box; give each a selection icon on the right border
  // (outside the canvas), capped at 10 so a camera-heavy comp can't flood the strip.
  const cameras = composition.layers.filter((l) => l.type === 'camera').slice(0, 10);

  return (
    <div
      ref={containerRef}
      className={`flex-1 bg-[#1a1a1a] overflow-hidden relative`}
      style={{ cursor: isPanning ? 'grabbing' : shapeToolActive ? 'crosshair' : textToolActive ? 'text' : undefined }}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onAuxClick={(e) => e.preventDefault()}
      onContextMenu={(e) => { e.preventDefault(); showContextMenu(e.clientX, e.clientY, buildCanvasMenu()); }}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <canvas
        ref={canvasRef}
        data-ffx-canvas
        className="absolute"
        style={{
          width: canvasStyle.width,
          height: canvasStyle.height,
          left: canvasStyle.left,
          top: canvasStyle.top,
          imageRendering: pixelPreview || previewQuality !== 'full' ? 'pixelated' : 'auto',
          backgroundImage: transparencyGrid
            ? 'conic-gradient(#222 0% 25%, #1a1a1a 0% 50%, #222 0% 75%, #1a1a1a 0% 100%)'
            : undefined,
          backgroundColor: transparencyGrid ? undefined : '#000000',
          backgroundSize: transparencyGrid ? '16px 16px' : undefined,
        }}
      />
      <TransformOverlay style={overlayStyle} />
      <MotionPathOverlay style={overlayStyle} />
      <MaskOverlay style={overlayStyle} />
      <TrackerOverlay style={overlayStyle} />
      <GridOverlay
        canvasWidth={compW}
        canvasHeight={compH}
        scaleX={canvasStyle.width / compW}
        scaleY={canvasStyle.height / compH}
        style={overlayStyle}
      />
      <ShapeCreationOverlay compW={compW} compH={compH} style={overlayStyle} />
      <TextCreationOverlay compW={compW} compH={compH} style={overlayStyle} />
      <TextEditOverlay compW={compW} compH={compH} style={overlayStyle} />
      <QuickTextPanel />
      <PenToolOverlay compW={compW} compH={compH} style={overlayStyle} />
      <BoundingBoxesOverlay compW={compW} compH={compH} style={overlayStyle} />
      <AnimatedPathsOverlay compW={compW} compH={compH} style={overlayStyle} />
      <PositionPathOverlay compW={compW} compH={compH} style={overlayStyle} />
      <SafeAreasOverlay style={overlayStyle} />

      {/* Field overlap warning */}
      <div className="absolute top-2 left-2 right-2 z-10 pointer-events-auto">
        <MultiFieldWarning />
      </div>

      <ImageSizePrompt />

      {/* Disable-camera toggle (top-right) - flattens the 3D/2.5D camera view to 2D so a
          camera-driven comp can be edited "as if the camera isn't there". Preview-only. */}
      {hasCamera && (
        <button
          onClick={toggleCameraDisabled}
          title={cameraDisabled
            ? 'Camera view is off - editing flat 2D. Click to re-enable the camera.'
            : 'Disable the camera view and edit in flat 2D (does not affect export).'}
          className={`absolute top-2 right-2 z-20 flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-[11px] font-medium border shadow-sm transition-colors pointer-events-auto ${
            cameraDisabled
              ? 'bg-accent hover:bg-[#ffc21f] border-accent text-[#1a1200]'
              : 'bg-[#0a1628]/85 hover:bg-surface-3 border-hairline text-slate-200'
          }`}
        >
          {cameraDisabled ? <VideoOff size={13} /> : <Video size={13} />}
          {cameraDisabled ? 'Camera Off' : 'Disable Camera'}
        </button>
      )}
      {/* Camera selection strip - right border, outside the canvas. One icon per camera (≤10). */}
      {cameras.length > 0 && (
        <div className="absolute top-1/2 right-1 -translate-y-1/2 z-20 flex flex-col gap-1 pointer-events-auto">
          {cameras.map((cam, i) => {
            const active = activeLayerId === cam.id;
            return (
              <button
                key={cam.id}
                onClick={() => selectLayer(cam.id, false, 'canvas')}
                title={`Select ${cam.name || `Camera ${i + 1}`}`}
                className={`w-6 h-6 flex items-center justify-center rounded-md border shadow-sm transition-colors ${
                  active
                    ? 'bg-accent border-accent text-[#1a1200]'
                    : 'bg-[#0a1628]/85 hover:bg-surface-3 border-hairline text-slate-300 hover:text-slate-100'
                }`}
              >
                <Camera size={13} />
              </button>
            );
          })}
        </div>
      )}
      {dragOver && (
        <div className="absolute inset-0 z-50 flex items-center justify-center pointer-events-none bg-[#0a1628]/80 border-2 border-dashed border-accent rounded-lg m-2">
          <div className="flex flex-col items-center gap-3">
            <div className="w-16 h-16 rounded-full bg-accent-wash border border-accent-dim flex items-center justify-center">
              <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" className="text-accent">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="7 10 12 15 17 10" />
                <line x1="12" y1="15" x2="12" y2="3" />
              </svg>
            </div>
            <span className="text-lg font-semibold text-accent">Drop to Canvas</span>
            <span className="text-xs text-slate-400">Release to add media to the scene</span>
          </div>
        </div>
      )}

      {/* Top ruler - ticks + labels; double-click still adds a vertical guide (M20). */}
      <div
        className="absolute cursor-crosshair bg-[#0a1628]/85 overflow-hidden"
        style={{ left: canvasStyle.left, top: canvasStyle.top - 17, width: canvasStyle.width, height: 15 }}
        onDoubleClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          addGuideline('vertical', Math.round((e.clientX - rect.left) / (canvasStyle.width / compW)));
        }}
        title="Double-click to add vertical guide"
      >
        {compW > 0 && generateRulerTicks(0, compW, canvasStyle.width / compW).ticks.map((t, i) => (
          <div key={i}>
            <div className="absolute bottom-0 bg-slate-600" style={{ left: Math.round(t.screenPos), width: 1, height: t.major ? 7 : 3 }} />
            {t.label !== undefined && <span className="absolute top-0 text-[8px] font-mono text-slate-500 leading-none" style={{ left: Math.round(t.screenPos) + 2 }}>{t.label}</span>}
          </div>
        ))}
      </div>

      {/* Left ruler */}
      <div
        className="absolute cursor-crosshair bg-[#0a1628]/85 overflow-hidden"
        style={{ left: canvasStyle.left - 27, top: canvasStyle.top, width: 25, height: canvasStyle.height }}
        onDoubleClick={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          addGuideline('horizontal', Math.round((e.clientY - rect.top) / (canvasStyle.height / compH)));
        }}
        title="Double-click to add horizontal guide"
      >
        {compH > 0 && generateRulerTicks(0, compH, canvasStyle.height / compH).ticks.map((t, i) => (
          <div key={i}>
            <div className="absolute right-0 bg-slate-600" style={{ top: Math.round(t.screenPos), height: 1, width: t.major ? 7 : 3 }} />
            {t.label !== undefined && <span className="absolute right-2.5 text-[8px] font-mono text-slate-500 leading-none" style={{ top: Math.round(t.screenPos) + 1 }}>{t.label}</span>}
          </div>
        ))}
      </div>

      {/* Zoom controls */}
      <div className="absolute bottom-2 left-2 flex items-center gap-1 pointer-events-auto">
        <button
          onClick={() => {
            const rect = containerRef.current?.getBoundingClientRect();
            if (rect) zoomAtPoint(100, rect.width / 2, rect.height / 2, rect.width, rect.height);
          }}
          className="p-1 rounded bg-[#0e1c32]/80 border border-hairline text-slate-400 hover:text-slate-200 hover:bg-surface-4 transition-colors"
          title="Zoom out"
        >
          <ZoomOut size={12} />
        </button>
        <button
          onClick={resetView}
          className="px-1.5 py-0.5 rounded bg-[#0e1c32]/80 border border-hairline text-[10px] font-mono text-slate-400 hover:text-slate-200 hover:bg-surface-4 transition-colors min-w-[40px] text-center"
          title="Reset view (fit to screen)"
        >
          {zoomPercent}%
        </button>
        <button
          onClick={() => {
            const rect = containerRef.current?.getBoundingClientRect();
            if (rect) zoomAtPoint(-100, rect.width / 2, rect.height / 2, rect.width, rect.height);
          }}
          className="p-1 rounded bg-[#0e1c32]/80 border border-hairline text-slate-400 hover:text-slate-200 hover:bg-surface-4 transition-colors"
          title="Zoom in"
        >
          <ZoomIn size={12} />
        </button>
        <button
          onClick={resetView}
          className="p-1 rounded bg-[#0e1c32]/80 border border-hairline text-slate-400 hover:text-slate-200 hover:bg-surface-4 transition-colors"
          title="Fit to screen"
        >
          <Maximize2 size={12} />
        </button>
      </div>

      {/* Status bar */}
      <div className="absolute bottom-2 right-2 text-[10px] text-slate-500 font-mono pointer-events-none">
        {compW}x{compH} | {composition.settings.frameRate}fps | <FrameCounter durationFrames={composition.settings.durationFrames} />
        {previewQuality !== 'full' && (
          <span className="ml-2 text-amber-400">Preview: {Math.round(qualityScale * 100)}%</span>
        )}
      </div>

      {shapeToolActive && (
        <div className="absolute top-2 left-1/2 -translate-x-1/2 px-2.5 py-1 rounded-full bg-yellow-400/10 border border-yellow-400/30 text-[10px] font-medium text-yellow-400 pointer-events-none flex items-center gap-1.5">
          <span className="w-1.5 h-1.5 rounded-full bg-yellow-400 animate-pulse" />
          {activeTool === 'rectangle' && 'Rectangle Tool'}
          {activeTool === 'circle' && 'Ellipse Tool'}
          {activeTool === 'star' && 'Star Tool'}
          {activeTool === 'polygon' && 'Polygon Tool'}
          <span className="text-slate-500 ml-1">-- click & drag to create, Esc to cancel</span>
        </div>
      )}

      {activeGroupId && !shapeToolActive && (
        <div className="absolute top-2 left-1/2 -translate-x-1/2 px-2.5 py-1 rounded-full bg-cyan-400/10 border border-cyan-400/30 text-[10px] font-medium text-cyan-300 pointer-events-none flex items-center gap-1.5">
          <span className="w-1.5 h-1.5 rounded-full bg-cyan-400 animate-pulse" />
          Isolating: {composition.layers.find((l) => l.id === activeGroupId)?.name ?? 'Group'}
          <span className="text-slate-500 ml-1">-- click outside or Esc to exit</span>
        </div>
      )}
    </div>
  );
}

// Owns the per-frame `currentFrame` subscription so the status-bar counter updates
// without re-rendering the whole Viewport and its overlays every played frame.
function FrameCounter({ durationFrames }: { durationFrames: number }) {
  const currentFrame = useTimelineStore((s) => s.currentFrame);
  return <>Frame {currentFrame}/{durationFrames}</>;
}
