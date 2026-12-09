import type {
  AnimatableProperty,
  Keyframe,
  Vec2,
  Vec4,
  Transform,
  ShapeLayer,
  TextLayer,
  GroupLayer,
  VideoLayer,
  ImageLayer,
  AudioLayer,
  ParticleLayer,
  AnimationItemLayer,
  FieldSampledLayer,
  GenerativePatternLayer,
  LottieIconLayer,
  LayoutObjectLayer,
  LayoutContainerLayer,
  PrecompLayer,
  BeamLayer,
  AdjustmentLayer,
  CameraLayer,
  Scene3DLayer,
  LayoutParams,
  VideoPlaybackMode,
  ImageFilters,
  ImageColorCorrection,
  Composition,
  CompositionSettings,
  TextContent,
  TextLayoutConfig,
  TextAnimatableOverrides,
  Background,
  BackgroundLayer,
  RectangleShape,
  CircleShape,
  StarShape,
  PolygonShape,
  PathVertex,
  Mask,
  MaskType,
  ContainerShapeType,
  ShapeModifier,
  ShapeModifierType,
  ShapeRepeater,
} from './types';
import { createScene3DPreset, type Scene3DPreset } from './scene3d/kit/templates';

let idCounter = 0;
export function uid(): string {
  return `${Date.now().toString(36)}_${(idCounter++).toString(36)}`;
}

export function createProperty(
  name: string,
  valueType: 'number' | 'vec2',
  defaultValue: number | Vec2
): AnimatableProperty {
  return {
    id: uid(),
    name,
    valueType,
    defaultValue,
    keyframes: [],
  };
}

/** Build a default path modifier (B8a). Trim reveals the full path (0→1); offset/roughen start at 0. */
export function createShapeModifier(type: ShapeModifierType): ShapeModifier {
  switch (type) {
    case 'trim':
      return {
        type: 'trim',
        enabled: true,
        start: createProperty('Trim Start', 'number', 0),
        end: createProperty('Trim End', 'number', 1),
        offset: createProperty('Trim Offset', 'number', 0),
      };
    case 'offset':
      return { type: 'offset', enabled: true, amount: createProperty('Offset', 'number', 0) };
    case 'roughen':
      return { type: 'roughen', enabled: true, amount: createProperty('Roughen', 'number', 0), seed: (idCounter * 2654435761) >>> 0 };
    case 'puckerBloat':
      return { type: 'puckerBloat', enabled: true, amount: createProperty('Pucker/Bloat', 'number', 0) };
  }
}

/** Default in-shape Repeater (B8d): 3 copies marching 40px right, full opacity. */
export function createShapeRepeater(): ShapeRepeater {
  return {
    enabled: true,
    copies: createProperty('Copies', 'number', 3),
    offsetX: createProperty('Offset X', 'number', 40),
    offsetY: createProperty('Offset Y', 'number', 0),
    rotation: createProperty('Rotation', 'number', 0),
    scale: createProperty('Scale', 'number', 1),
    startOpacity: createProperty('Start Opacity', 'number', 1),
    endOpacity: createProperty('End Opacity', 'number', 1),
  };
}

export function createKeyframe(
  frame: number,
  value: number | Vec2 | Vec4,
  interpolation: Keyframe['interpolation'] = 'linear'
): Keyframe {
  return {
    frame,
    value,
    interpolation,
    handleIn: [0, 0],
    handleOut: [0, 0],
  };
}

export function createTransform(
  x = 0,
  y = 0,
  scaleX = 1,
  scaleY = 1
): Transform {
  return {
    position: createProperty('Position', 'vec2', [x, y]),
    rotation: createProperty('Rotation', 'number', 0),
    scale: createProperty('Scale', 'vec2', [scaleX, scaleY]),
    anchorPoint: createProperty('Anchor Point', 'vec2', [0, 0]),
    opacity: createProperty('Opacity', 'number', 1),
  };
}

/** A precomposition layer referencing an existing sub-composition by id. Identity
 *  transform by default so precomposed children keep their world positions. */
export function createPrecompLayer(
  name: string,
  compositionId: string,
  durationFrames: number,
): PrecompLayer {
  return {
    id: uid(),
    type: 'precomp',
    name,
    parentId: null,
    trackId: null,
    visible: true,
    locked: false,
    blendMode: 'normal',
    transform: createTransform(0, 0),
    inPoint: 0,
    outPoint: durationFrames,
    compositionId,
  };
}

/** An adjustment layer (B11b): a content-less, full-frame layer whose effect stack applies to
 *  everything below it. Starts with an empty stack (a no-op until the user adds effects). */
export function createAdjustmentLayer(name: string, durationFrames: number): AdjustmentLayer {
  return {
    id: uid(),
    type: 'adjustment',
    name,
    parentId: null,
    trackId: null,
    visible: true,
    locked: false,
    blendMode: 'normal',
    transform: createTransform(0, 0),
    inPoint: 0,
    outPoint: durationFrames,
    effects: [],
    effectsEnabled: true,
  };
}

/** A Scene3D layer (B94): a real 3D scene rendered into a comp-sized frame, centred on the comp. 'default'
 *  holds a ground plane + a cube under three lights; 'empty' only the lights and the orbit camera; B96 templates
 *  'shooter' (a range shooter aiming a rifle) and 'impact' (a ground impact with debris). */
export function createScene3DLayer(
  name: string,
  compW: number,
  compH: number,
  durationFrames: number,
  preset: Scene3DPreset = 'default',
): Scene3DLayer {
  return {
    id: uid(),
    type: 'scene3d',
    name,
    parentId: null,
    trackId: null,
    visible: true,
    locked: false,
    blendMode: 'normal',
    transform: createTransform(compW / 2, compH / 2),
    inPoint: 0,
    outPoint: durationFrames,
    scene3d: createScene3DPreset(preset),
  };
}

/** A glowing beam / lightning layer (B16) between two endpoints, spanning ~30%..70% of the canvas
 *  width at mid-height. Straight cyan beam by default; switch `style` to 'lightning' for a bolt. */
export function createBeamLayer(
  name: string,
  compW: number,
  compH: number,
  durationFrames: number,
): BeamLayer {
  const cy = compH / 2;
  return {
    id: uid(),
    type: 'beam',
    name,
    parentId: null,
    trackId: null,
    visible: true,
    locked: false,
    blendMode: 'normal',
    transform: createTransform(0, 0),
    inPoint: 0,
    outPoint: durationFrames,
    p1: createProperty('Start', 'vec2', [compW * 0.3, cy]),
    p2: createProperty('End', 'vec2', [compW * 0.7, cy]),
    style: 'beam',
    width: createProperty('Width', 'number', 8),
    intensity: createProperty('Intensity', 'number', 1),
    iterations: 5,
    amplitude: 24,
    seed: 1,
    taper: 0.3,
    coreColor: [1, 1, 1, 1],
    glowColor: [0.3, 0.6, 1, 1],
    glowFalloff: 4,
  };
}

/** A 2.5D camera layer. Defaults to a two-node camera centered on the comp, `zoom` in front
 *  of the z=0 plane, aimed at the comp center - i.e. it frames the comp 1:1 exactly like the
 *  default camera, so adding one changes nothing until it (or a 3D layer) moves (AE places a new
 *  camera at z = -zoom too). B53 fix: the eye used to sit at -compH while zoom is 50mm
 *  (50·compW/36), which zoomed the shot ~2.5x the moment a camera was added (gpu:camera-cards). */
export function createCameraLayer(
  name: string,
  compW: number,
  compH: number,
  durationFrames: number,
): CameraLayer {
  const cx = compW / 2;
  const cy = compH / 2;
  // AE 50mm default: Zoom = 50·compW/36 (film size 36mm, measured horizontally).
  const zoom = (50 * compW) / 36;
  const transform: Transform = {
    position: createProperty('Position', 'vec2', [cx, cy]),
    rotation: createProperty('Z Rotation', 'number', 0),
    scale: createProperty('Scale', 'vec2', [1, 1]),
    anchorPoint: createProperty('Anchor Point', 'vec2', [0, 0]),
    opacity: createProperty('Opacity', 'number', 1),
    positionZ: createProperty('Z Position', 'number', -zoom),
    rotationX: createProperty('X Rotation', 'number', 0),
    rotationY: createProperty('Y Rotation', 'number', 0),
  };
  return {
    id: uid(),
    type: 'camera',
    name,
    parentId: null,
    trackId: null,
    visible: true,
    locked: false,
    is3D: true,
    blendMode: 'normal',
    transform,
    inPoint: 0,
    outPoint: durationFrames,
    camera: {
      mode: 'two-node',
      pointOfInterest: createProperty('Point of Interest', 'vec2', [cx, cy]),
      pointOfInterestZ: createProperty('POI Z', 'number', 0),
      zoom: createProperty('Zoom', 'number', zoom),
      filmSize: 36,
      measureFilmSize: 'horizontal',
      units: 'pixels',
      dofEnabled: false,
      // Focus tracks Zoom by default (Lock to Zoom); seed the stored value to match.
      focusDistance: createProperty('Focus Distance', 'number', zoom),
      lockToZoom: true,
      // Aperture from a default f/5.6 at the default zoom (F-Stop = zoom/aperture).
      aperture: createProperty('Aperture', 'number', zoom / 5.6),
      blurLevel: createProperty('Blur Level', 'number', 1), // fraction, 1 = 100%
    },
  };
}

export function createRectangleLayer(
  name: string,
  x: number,
  y: number,
  width: number,
  height: number,
  color: Vec4,
  durationFrames: number
): ShapeLayer {
  const shape: RectangleShape = {
    type: 'rectangle',
    width: createProperty('Width', 'number', width),
    height: createProperty('Height', 'number', height),
    fillColor: color,
    strokeColor: [0, 0, 0, 0],
    strokeWidth: createProperty('Stroke Width', 'number', 0),
    borderRadius: createProperty('Border Radius', 'number', 0),
  };
  return {
    id: uid(),
    type: 'shape',
    name,
    parentId: null,
    trackId: null,
    visible: true,
    locked: false,
    blendMode: 'normal',
    transform: createTransform(x, y),
    shape,
    inPoint: 0,
    outPoint: durationFrames,
  };
}

export function createCircleLayer(
  name: string,
  x: number,
  y: number,
  radius: number,
  color: Vec4,
  durationFrames: number
): ShapeLayer {
  const shape: CircleShape = {
    type: 'circle',
    radius: createProperty('Radius', 'number', radius),
    fillColor: color,
    strokeColor: [0, 0, 0, 0],
    strokeWidth: createProperty('Stroke Width', 'number', 0),
  };
  return {
    id: uid(),
    type: 'shape',
    name,
    parentId: null,
    trackId: null,
    visible: true,
    locked: false,
    blendMode: 'normal',
    transform: createTransform(x, y),
    shape,
    inPoint: 0,
    outPoint: durationFrames,
  };
}

export function createStarLayer(
  name: string,
  x: number,
  y: number,
  points: number,
  outerRadius: number,
  innerRadius: number,
  color: Vec4,
  durationFrames: number
): ShapeLayer {
  const shape: StarShape = {
    type: 'star',
    points: createProperty('Points', 'number', points),
    outerRadius: createProperty('Outer Radius', 'number', outerRadius),
    innerRadius: createProperty('Inner Radius', 'number', innerRadius),
    fillColor: color,
    strokeColor: [0, 0, 0, 0],
    strokeWidth: createProperty('Stroke Width', 'number', 0),
  };
  return {
    id: uid(),
    type: 'shape',
    name,
    parentId: null,
    trackId: null,
    visible: true,
    locked: false,
    blendMode: 'normal',
    transform: createTransform(x, y),
    shape,
    inPoint: 0,
    outPoint: durationFrames,
  };
}

export function createPolygonLayer(
  name: string,
  x: number,
  y: number,
  vertices: PathVertex[],
  closed: boolean,
  color: Vec4,
  durationFrames: number
): ShapeLayer {
  const shape: PolygonShape = {
    type: 'polygon',
    vertices,
    closed,
    fillColor: color,
    strokeColor: [1, 1, 1, 1],
    strokeWidth: createProperty('Stroke Width', 'number', 2),
  };
  return {
    id: uid(),
    type: 'shape',
    name,
    parentId: null,
    trackId: null,
    visible: true,
    locked: false,
    blendMode: 'normal',
    transform: createTransform(x, y),
    shape,
    inPoint: 0,
    outPoint: durationFrames,
  };
}

export function createDefaultPolygonVertices(): PathVertex[] {
  return [
    { position: [-60, -60], handleIn: [0, 0], handleOut: [0, 0], vertexType: 'corner' },
    { position: [60, -60], handleIn: [0, 0], handleOut: [0, 0], vertexType: 'corner' },
    { position: [60, 60], handleIn: [0, 0], handleOut: [0, 0], vertexType: 'corner' },
    { position: [-60, 60], handleIn: [0, 0], handleOut: [0, 0], vertexType: 'corner' },
  ];
}

export function createVideoLayer(
  name: string,
  x: number,
  y: number,
  assetId: string,
  sourceWidth: number,
  sourceHeight: number,
  sourceDuration: number,
  sourceFrameRate: number,
  durationFrames: number,
  playbackMode: VideoPlaybackMode = 'wait',
  proxyScale: number = 0.25
): VideoLayer {
  return {
    id: uid(),
    type: 'video',
    name,
    parentId: null,
    trackId: null,
    visible: true,
    locked: false,
    blendMode: 'normal',
    transform: createTransform(x, y),
    video: {
      assetId,
      sourceWidth,
      sourceHeight,
      sourceDuration,
      sourceFrameRate,
      startOffset: 0,
      playbackRate: 1,
      muted: false,
      playbackMode,
      proxyScale,
    },
    inPoint: 0,
    outPoint: durationFrames,
  };
}

export function createDefaultImageFilters(): ImageFilters {
  return {
    brightness: 0,
    contrast: 0,
    saturation: 0,
    exposure: 0,
    gamma: 1,
  };
}

export function createDefaultColorCorrection(): ImageColorCorrection {
  return {
    lift: { r: 0, g: 0, b: 0, intensity: 0, luminance: 0 },
    gamma: { r: 0, g: 0, b: 0, intensity: 0, luminance: 0 },
    gain: { r: 0, g: 0, b: 0, intensity: 0, luminance: 0 },
    offset: { r: 0, g: 0, b: 0, intensity: 0, luminance: 0 },
    temperature: 0,
    tint: 0,
    vibrance: 0,
    saturation: 0,
    contrast: 0,
    pivot: 0.5,
  };
}

export function createImageLayer(
  name: string,
  x: number,
  y: number,
  assetId: string,
  sourceWidth: number,
  sourceHeight: number,
  format: string,
  fileSize: number,
  durationFrames: number
): ImageLayer {
  return {
    id: uid(),
    type: 'image',
    name,
    parentId: null,
    trackId: null,
    visible: true,
    locked: false,
    blendMode: 'normal',
    transform: createTransform(x, y),
    image: {
      assetId,
      sourceWidth,
      sourceHeight,
      format,
      fileSize,
    },
    filters: createDefaultImageFilters(),
    colorCorrection: createDefaultColorCorrection(),
    inPoint: 0,
    outPoint: durationFrames,
  };
}

export function createAudioLayer(
  name: string,
  assetId: string,
  sourceDuration: number,
  sampleRate: number,
  channels: number,
  durationFrames: number
): AudioLayer {
  return {
    id: uid(),
    type: 'audio',
    name,
    parentId: null,
    trackId: null,
    visible: true,
    locked: false,
    blendMode: 'normal',
    transform: createTransform(0, 0),
    audio: {
      assetId,
      sourceDuration,
      sampleRate,
      channels,
      startOffset: 0,
      muted: false,
      volume: createProperty('Volume', 'number', 1),
      pitch: createProperty('Pitch', 'number', 0),
    },
    inPoint: 0,
    outPoint: durationFrames,
  };
}

export function createGroupLayer(
  name: string,
  x: number,
  y: number,
  durationFrames: number
): GroupLayer {
  return {
    id: uid(),
    type: 'group',
    name,
    parentId: null,
    trackId: null,
    visible: true,
    locked: false,
    blendMode: 'normal',
    transform: createTransform(x, y),
    collapsed: false,
    inPoint: 0,
    outPoint: durationFrames,
  };
}

export function createDefaultTextContent(text = 'Text'): TextContent {
  return {
    spans: [{
      text,
      style: {
        fontFamily: 'Inter',
        fontWeight: 400,
        fontStyle: 'normal',
        fontSize: 48,
        color: [1, 1, 1, 1],
        letterSpacing: 0,
        lineHeight: 1.2,
        strokeColor: [0, 0, 0, 0],
        strokeWidth: 0,
        underline: false,
        strikethrough: false,
        textTransform: 'none',
      },
    }],
  };
}

export function createDefaultTextLayoutConfig(): TextLayoutConfig {
  return {
    boundingBox: { type: 'auto' },
    horizontalAlign: 'center',
    verticalAlign: 'top',
    overflow: 'visible',
    baselineShift: 0,
    perGlyphAnimation: false,
  };
}

export function createTextAnimOverrides(): TextAnimatableOverrides {
  return {
    fontSize: createProperty('Font Size', 'number', 48),
    letterSpacing: createProperty('Letter Spacing', 'number', 0),
    lineHeight: createProperty('Line Height', 'number', 1.2),
    strokeWidth: createProperty('Stroke Width', 'number', 0),
  };
}

export function createTextLayer(
  name: string,
  x: number,
  y: number,
  content: string,
  durationFrames: number,
  color: Vec4 = [1, 1, 1, 1]
): TextLayer {
  const textContent = createDefaultTextContent(content);
  textContent.spans[0].style.color = color;
  return {
    id: uid(),
    type: 'text',
    name,
    parentId: null,
    trackId: null,
    visible: true,
    locked: false,
    blendMode: 'normal',
    transform: createTransform(x, y),
    content: textContent,
    layoutConfig: createDefaultTextLayoutConfig(),
    animOverrides: createTextAnimOverrides(),
    inPoint: 0,
    outPoint: durationFrames,
  };
}

export function createBackgroundLayer(): BackgroundLayer {
  let bgColor: [number, number, number] = [0.08, 0.09, 0.12];
  try {
    const stored = localStorage.getItem('ffx-default-bg-color');
    if (stored) bgColor = JSON.parse(stored);
  } catch { /* use default */ }
  return {
    id: uid(),
    enabled: true,
    opacity: 1,
    blendMode: 'normal',
    type: 'solid',
    stops: [
      { color: bgColor, position: 0, opacity: 1 },
      { color: bgColor, position: 1, opacity: 1 },
    ],
    angle: 0,
    centerX: 0.5,
    centerY: 0.5,
    radius: 0.5,
  };
}

export function createDefaultBackground(): Background {
  return {
    layers: [createBackgroundLayer()],
  };
}

export function createMask(
  type: MaskType,
  centerX: number,
  centerY: number,
  width: number,
  height: number
): Mask {
  return {
    id: uid(),
    name: 'Mask',
    type,
    enabled: true,
    inverted: false,
    position: createProperty('Mask Position', 'vec2', [centerX, centerY]),
    size: createProperty('Mask Size', 'vec2', [Math.max(1, width), Math.max(1, height)]),
    rotation: createProperty('Mask Rotation', 'number', 0),
    feather: createProperty('Mask Feather', 'number', 0),
    opacity: createProperty('Mask Opacity', 'number', 1),
    points: type === 'star' ? 5 : 6,
    innerRadius: createProperty('Inner Radius', 'number', Math.max(1, Math.min(width, height) * 0.2)),
    // B10e: new masks combine like After Effects' default (Add = union); older masks without a mode
    // keep the legacy multiply ('intersect').
    mode: 'add',
    expansion: createProperty('Mask Expansion', 'number', 0),
  };
}

export function createComposition(
  name: string,
  settings: CompositionSettings
): Composition {
  return {
    id: uid(),
    name,
    settings,
    layers: [],
    tracks: [],
    background: createDefaultBackground(),
    motionPaths: [],
    anchorEdges: [],
    physicsBindings: [],
  };
}

export function createParticleLayer(
  name: string,
  x: number,
  y: number,
  preset: string,
  emitterConfigJSON: string,
  durationFrames: number
): ParticleLayer {
  return {
    id: uid(),
    type: 'particle',
    name,
    parentId: null,
    trackId: null,
    visible: true,
    locked: false,
    blendMode: 'normal',
    transform: createTransform(x, y),
    particle: {
      preset,
      seed: Math.floor(Math.random() * 100000),
      emitterConfig: emitterConfigJSON,
    },
    inPoint: 0,
    outPoint: durationFrames,
  };
}

export function createAnimationItemLayer(
  name: string,
  x: number,
  y: number,
  itemType: string,
  configJSON: string,
  dataSourceJSON: string,
  durationFrames: number,
): AnimationItemLayer {
  return {
    id: uid(),
    type: 'animationItem',
    name,
    parentId: null,
    trackId: null,
    visible: true,
    locked: false,
    blendMode: 'normal',
    transform: createTransform(x, y),
    animationItem: {
      itemType,
      configJSON,
      dataSourceJSON,
    },
    inPoint: 0,
    outPoint: durationFrames,
  };
}

export function createFieldSampledLayer(
  name: string,
  x: number,
  y: number,
  configJSON: string,
  durationFrames: number,
): FieldSampledLayer {
  return {
    id: uid(),
    type: 'fieldSampled',
    name,
    parentId: null,
    trackId: null,
    visible: true,
    locked: false,
    blendMode: 'normal',
    transform: createTransform(x, y),
    fieldSampled: {
      configJSON,
    },
    inPoint: 0,
    outPoint: durationFrames,
  };
}

export function createGenerativePatternLayer(
  name: string,
  x: number,
  y: number,
  width: number,
  height: number,
  configJSON: string,
  knobs: { scale: number; rotation: number; warp: number; contrast: number },
  durationFrames: number,
): GenerativePatternLayer {
  return {
    id: uid(),
    type: 'generativePattern',
    name,
    parentId: null,
    trackId: null,
    visible: true,
    locked: false,
    blendMode: 'normal',
    transform: createTransform(x, y),
    width: createProperty('Width', 'number', width),
    height: createProperty('Height', 'number', height),
    patternAnim: {
      scale: createProperty('Pattern Scale', 'number', knobs.scale),
      rotation: createProperty('Pattern Rotation', 'number', knobs.rotation),
      warp: createProperty('Pattern Warp', 'number', knobs.warp),
      contrast: createProperty('Pattern Contrast', 'number', knobs.contrast),
    },
    generativePattern: {
      configJSON,
    },
    inPoint: 0,
    outPoint: durationFrames,
  };
}

export function createLottieIconLayer(
  name: string,
  x: number,
  y: number,
  jsonPath: string,
  jsonData: string,
  totalFrames: number,
  frameRate: number,
  sourceWidth: number,
  sourceHeight: number,
  durationFrames: number,
): LottieIconLayer {
  return {
    id: uid(),
    type: 'lottieIcon',
    name,
    parentId: null,
    trackId: null,
    visible: true,
    locked: false,
    blendMode: 'normal',
    transform: createTransform(x, y),
    lottieIcon: {
      jsonPath,
      jsonData,
      totalFrames,
      frameRate,
      sourceWidth,
      sourceHeight,
      startFrame: 0,
      color: '#ffffff',
    },
    inPoint: 0,
    outPoint: durationFrames,
  };
}

export function createDefaultLayoutParams(): LayoutParams {
  return {
    width: { type: 'wrapContent' },
    height: { type: 'wrapContent' },
    spacing: 8,
    padding: { top: 0, right: 0, bottom: 0, left: 0 },
    mainAxisAlignment: 'start',
    crossAxisAlignment: 'start',
    overflowBehavior: 'visible',
    background: null,
    borderRadius: 0,
    borderColor: null,
    borderWidth: 0,
    opacity: 1,
  };
}

export function createLayoutObjectLayer(
  name: string,
  layoutType: 'hbox' | 'vbox' | 'grid',
  x: number,
  y: number,
  durationFrames: number,
): LayoutObjectLayer {
  const params = createDefaultLayoutParams();
  if (layoutType === 'grid') {
    params.gridColumns = 3;
    params.gridHGap = 20;
    params.gridVGap = 20;
    params.gridHAlign = 'start';
    params.gridVAlign = 'start';
  }
  return {
    id: uid(),
    type: layoutType,
    name,
    parentId: null,
    trackId: null,
    visible: true,
    locked: false,
    blendMode: 'normal',
    transform: createTransform(x, y),
    children: [],
    layoutParams: params,
    childOverrides: {},
    computedLayout: null,
    inPoint: 0,
    outPoint: durationFrames,
  };
}

export function createDefaultChildOverride() {
  return {
    grow: 0,
    shrink: 1,
    margin: { top: 0, right: 0, bottom: 0, left: 0 },
    layoutVisibility: 'visible' as const,
  };
}

export function createLayoutContainerLayer(
  name: string,
  shapeType: ContainerShapeType,
  x: number,
  y: number,
  durationFrames: number,
): LayoutContainerLayer {
  return {
    id: uid(),
    type: 'layoutContainer',
    name,
    parentId: null,
    trackId: null,
    visible: true,
    locked: false,
    blendMode: 'normal',
    transform: createTransform(x, y),
    containerShape: {
      type: shapeType,
      width: 300,
      height: 300,
      radius: 150,
      vertices: [],
      closed: true,
    },
    distributionMode: 'evenDistribution',
    spacing: 0,
    padding: 0,
    rotationOffset: 0,
    children: [],
    computedData: null,
    inPoint: 0,
    outPoint: durationFrames,
  };
}
