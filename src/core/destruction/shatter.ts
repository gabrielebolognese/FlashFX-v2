// Shatter / card-dance render (B101) - pure, no React / DOM / WebGPU. Turns a layer's resolved draws into
// one STAMP per piece: a copy of the draw moved by the piece's rigid motion and clipped by an extra mask that
// is the piece's outline moved the same way, so every piece shows exactly the pixels it covered in the layer.
// Nothing renderer-specific: the stamps go through the normal per-layer pipelines (masks are evaluated per
// pixel in composition space, core/maskCoverage.ts + engine/maskWgsl.ts), sharing the source draw's decoded
// video frame / precomp render through `pieceOf`.
//
// Geometry. The layer box is W x H layer px centred at 0 (the renderer's quad: local = (uv - 0.5) * size).
// A layer point P maps to comp px exactly like the image / text vertex shaders:
//   comp(P) = pos + anchor + R(rotation) (P * scale - anchor)
// A piece moves rigidly in COMP space about its pivot C = comp(pivot): comp'(X) = C + d + k R(phi) (X - C),
// which is again a layer transform (applyRigid), and the same map applied to the layer's own masks keeps them
// on the content. Shards come from core/destruction/fracture.ts (exact Voronoi cells of seeded sites, the
// outer cells reaching `margin` past the box so overhanging text ink is covered) and fly by `shardExplode`
// (impact point, force, spin, gravity, start frame, blast radius); tiles come from core/destruction/
// cardDance.ts. Pieces at rest have a hard (binary) mask edge, so they partition the layer's pixels exactly;
// a moving piece's edge softens to a 1 px anti-aliased band. Frame-pure: (params, piece index, frame) only.

import type { LayerShatter, ResolvedLayer, ResolvedMask, ResolvedMotionBlur, ResolvedTransform, ShatterCardOrder, ShatterMode, PathVertex } from '../types';
import { fractureVoronoi, shardExplode, type Pt } from './fracture';
import { cardDanceTransform, type Tile } from './cardDance';
import { motionBlurBetween } from '../shutter';
import { MASK_SLOTS, MASK_SLOT_FLOATS, FREEFORM_POLY_STRIDE, isFreeformResolved, isBlocksResolved, allocateFreeformSlots } from '../maskCoverage';

/** Hard cap on pieces per layer (shards, or cols x rows tiles): every piece is a full-quad draw. */
export const MAX_SHATTER_PIECES = 64;
/** Hard cap on stamps per layer (pieces x the layer's draws, e.g. per-glyph text stamps). */
export const MAX_SHATTER_STAMPS = 256;

export const SHATTER_MODES: readonly ShatterMode[] = ['shatter', 'cards'];
export const SHATTER_CARD_ORDERS: readonly ShatterCardOrder[] = ['leftToRight', 'topToBottom', 'diagonal', 'radial', 'random'];

export const SHATTER_DEFAULTS: Readonly<LayerShatter> = {
  enabled: true,
  mode: 'shatter',
  startFrame: 0,
  pieces: 24,
  seed: 1,
  impactX: 0.5,
  impactY: 0.5,
  force: 900,
  spin: 360,
  gravity: 1800,
  radius: 0,
  fadeFrames: 45,
  cols: 8,
  rows: 8,
  order: 'leftToRight',
  direction: 'out',
  distance: 600,
  tileFrames: 20,
  stagger: 20,
};

const num = (v: unknown, d: number, lo: number, hi: number): number => {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : d;
  return n < lo ? lo : n > hi ? hi : n;
};
const int = (v: unknown, d: number, lo: number, hi: number): number => Math.round(num(v, d, lo, hi));

/** A valid LayerShatter from anything (persisted JSON, an agent patch): missing / bad fields take the defaults,
 *  numbers are clamped, cols x rows is kept within MAX_SHATTER_PIECES. Undefined for a non-object. */
export function sanitizeShatter(raw: unknown): LayerShatter | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const r = raw as Record<string, unknown>;
  const d = SHATTER_DEFAULTS;
  const cols = int(r.cols, d.cols, 1, 16);
  const rows = Math.min(int(r.rows, d.rows, 1, 16), Math.max(1, Math.floor(MAX_SHATTER_PIECES / cols)));
  return {
    enabled: typeof r.enabled === 'boolean' ? r.enabled : d.enabled,
    mode: SHATTER_MODES.includes(r.mode as ShatterMode) ? r.mode as ShatterMode : d.mode,
    startFrame: num(r.startFrame, d.startFrame, -1e6, 1e7),
    pieces: int(r.pieces, d.pieces, 2, MAX_SHATTER_PIECES),
    seed: int(r.seed, d.seed, 0, 2147483647),
    impactX: num(r.impactX, d.impactX, -1, 2),
    impactY: num(r.impactY, d.impactY, -1, 2),
    force: num(r.force, d.force, 0, 20000),
    spin: num(r.spin, d.spin, 0, 7200),
    gravity: num(r.gravity, d.gravity, -20000, 20000),
    radius: num(r.radius, d.radius, 0, 1e6),
    fadeFrames: num(r.fadeFrames, d.fadeFrames, 0, 1e5),
    cols,
    rows,
    order: SHATTER_CARD_ORDERS.includes(r.order as ShatterCardOrder) ? r.order as ShatterCardOrder : d.order,
    direction: r.direction === 'in' || r.direction === 'out' ? r.direction : d.direction,
    distance: num(r.distance, d.distance, 0, 1e5),
    tileFrames: num(r.tileFrames, d.tileFrames, 1, 1e5),
    stagger: num(r.stagger, d.stagger, 0, 1e5),
  };
}

// ── Pieces ──────────────────────────────────────────────────────────────────────────────────────────

/** One piece of the layer box (layer px, centred at the box centre). */
export interface ShatterPiece {
  index: number;
  /** Outline (straight edges). Outer pieces reach `margin` past the box. */
  polygon: Pt[];
  /** What it spins / scales about and flies from: a shard's centroid, a tile's centre. */
  pivot: Pt;
  /** Cards: the grid cell (drives the order map). */
  col?: number;
  row?: number;
}

const pieceCache = new Map<string, ShatterPiece[]>();
const PIECE_CACHE_MAX = 64;

/** The layer box cut into pieces (deterministic, cached by the layout inputs). */
export function shatterPieces(s: LayerShatter, boxW: number, boxH: number, margin = 0): ShatterPiece[] {
  const m = Math.max(0, margin);
  const key = s.mode === 'cards'
    ? `c|${s.cols}|${s.rows}|${boxW}|${boxH}|${m}`
    : `s|${s.pieces}|${s.seed}|${boxW}|${boxH}|${m}`;
  const hit = pieceCache.get(key);
  if (hit) return hit;
  let pieces: ShatterPiece[];
  if (s.mode === 'cards') {
    const cols = Math.max(1, Math.floor(s.cols)), rows = Math.max(1, Math.floor(s.rows));
    const tw = boxW / cols, th = boxH / rows;
    pieces = [];
    for (let row = 0; row < rows; row++) {
      for (let col = 0; col < cols; col++) {
        const x0 = col === 0 ? -boxW / 2 - m : -boxW / 2 + tw * col;
        const x1 = col === cols - 1 ? boxW / 2 + m : -boxW / 2 + tw * (col + 1);
        const y0 = row === 0 ? -boxH / 2 - m : -boxH / 2 + th * row;
        const y1 = row === rows - 1 ? boxH / 2 + m : -boxH / 2 + th * (row + 1);
        pieces.push({
          index: pieces.length,
          polygon: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]],
          pivot: [-boxW / 2 + tw * (col + 0.5), -boxH / 2 + th * (row + 0.5)],
          col, row,
        });
      }
    }
  } else {
    pieces = fractureVoronoi(boxW, boxH, Math.min(MAX_SHATTER_PIECES, Math.max(2, Math.floor(s.pieces))), s.seed, { margin: m })
      .map((sh, i) => ({ index: i, polygon: sh.polygon, pivot: sh.site }));
    // The pivot is the Voronoi SITE (always inside the box, unlike the centroid of an outer cell that reaches
    // into the margin), so the flight direction and the blast radius depend on the visible part of the shard.
  }
  if (pieceCache.size >= PIECE_CACHE_MAX) pieceCache.delete(pieceCache.keys().next().value as string);
  pieceCache.set(key, pieces);
  return pieces;
}

// ── Transforms ──────────────────────────────────────────────────────────────────────────────────────

/** A layer point (layer px, box-centred) in comp px, exactly as the renderer's vertex shaders place it. */
export function layerToComp(t: ResolvedTransform, p: Pt): Pt {
  const lx = p[0] * t.scaleX - t.anchorX;
  const ly = p[1] * t.scaleY - t.anchorY;
  const r = (t.rotation * Math.PI) / 180;
  const c = Math.cos(r), s = Math.sin(r);
  return [t.positionX + t.anchorX + lx * c - ly * s, t.positionY + t.anchorY + lx * s + ly * c];
}

/** The inverse of layerToComp (a comp point in layer px, box-centred). Degenerate scales map to 0. */
export function compToLayer(t: ResolvedTransform, p: Pt): Pt {
  const r = (t.rotation * Math.PI) / 180;
  const c = Math.cos(r), s = Math.sin(r);
  const qx = p[0] - t.positionX - t.anchorX, qy = p[1] - t.positionY - t.anchorY;
  const lx = qx * c + qy * s + t.anchorX, ly = -qx * s + qy * c + t.anchorY;
  return [Math.abs(t.scaleX) > 1e-12 ? lx / t.scaleX : 0, Math.abs(t.scaleY) > 1e-12 ? ly / t.scaleY : 0];
}

/** A piece's rigid motion in comp space: X -> (cx, cy) + (dx, dy) + scale R(rotation) (X - (cx, cy)). */
export interface RigidMotion {
  cx: number;
  cy: number;
  dx: number;
  dy: number;
  /** Degrees. */
  rotation: number;
  scale: number;
}

/** `t` followed by the rigid motion, as a layer transform the renderer draws unchanged. Exact (no rounding
 *  drift) for a pure translation, so a piece at rest has the source's transform bit for bit. */
export function applyRigid(t: ResolvedTransform, m: RigidMotion): ResolvedTransform {
  if (m.rotation === 0 && m.scale === 1) return { ...t, positionX: t.positionX + m.dx, positionY: t.positionY + m.dy };
  const r = (m.rotation * Math.PI) / 180;
  const c = Math.cos(r), s = Math.sin(r), k = m.scale;
  const qx = t.positionX + t.anchorX - m.cx, qy = t.positionY + t.anchorY - m.cy;
  return {
    ...t,
    positionX: m.cx + m.dx + k * (qx * c - qy * s) - k * t.anchorX,
    positionY: m.cy + m.dy + k * (qx * s + qy * c) - k * t.anchorY,
    rotation: t.rotation + m.rotation,
    scaleX: t.scaleX * k,
    scaleY: t.scaleY * k,
    anchorX: t.anchorX * k,
    anchorY: t.anchorY * k,
  };
}

/** A comp point moved by the rigid motion. */
export function rigidPoint(m: RigidMotion, p: Pt): Pt {
  const r = (m.rotation * Math.PI) / 180;
  const c = Math.cos(r), s = Math.sin(r);
  const qx = p[0] - m.cx, qy = p[1] - m.cy;
  return [m.cx + m.dx + m.scale * (qx * c - qy * s), m.cy + m.dy + m.scale * (qx * s + qy * c)];
}

/** A comp-space mask carried along by the rigid motion (centre, rotation, size, feather / expansion, blocks). */
export function moveMaskRigid(mask: ResolvedMask, m: RigidMotion): ResolvedMask {
  if (m.rotation === 0 && m.scale === 1) return { ...mask, centerX: mask.centerX + m.dx, centerY: mask.centerY + m.dy };
  const [cx, cy] = rigidPoint(m, [mask.centerX, mask.centerY]);
  const k = m.scale;
  return {
    ...mask,
    centerX: cx,
    centerY: cy,
    rotation: mask.rotation + m.rotation,
    sizeX: mask.sizeX * k,
    sizeY: mask.sizeY * k,
    feather: mask.feather * k,
    ...(mask.expansion !== undefined ? { expansion: mask.expansion * k } : {}),
    ...(mask.blocks ? { blocks: { ...mask.blocks, size: Math.max(1, mask.blocks.size * k) } } : {}),
  };
}

// ── Motion ──────────────────────────────────────────────────────────────────────────────────────────

/** A piece's motion at one frame: comp-space translation, spin (deg), scale about its pivot, opacity. */
export interface PieceMotion {
  dx: number;
  dy: number;
  rotation: number;
  scale: number;
  opacity: number;
}

const REST: PieceMotion = { dx: 0, dy: 0, rotation: 0, scale: 1, opacity: 1 };

export function isRestMotion(m: PieceMotion): boolean {
  return m.dx === 0 && m.dy === 0 && m.rotation === 0 && m.scale === 1 && m.opacity === 1;
}

/** The impact point in layer px (box-centred). */
export function shatterImpactLocal(s: LayerShatter, boxW: number, boxH: number): Pt {
  return [(s.impactX - 0.5) * boxW, (s.impactY - 0.5) * boxH];
}

/** How strongly the blast moves a piece (1 = full force, 0 = it stays in the pane): the blast radius falloff. */
export function shatterStrength(s: LayerShatter, piece: ShatterPiece, boxW: number, boxH: number): number {
  if (!(s.radius > 0)) return 1;
  const ip = shatterImpactLocal(s, boxW, boxH);
  const dist = Math.hypot(piece.pivot[0] - ip[0], piece.pivot[1] - ip[1]);
  const f = 1 - dist / s.radius;
  return f > 0 ? 0.35 + 0.65 * f : 0;
}

/** A piece's motion at `frame` for a layer placed by `world` (comp space: gravity points down the comp). */
export function pieceMotion(s: LayerShatter, piece: ShatterPiece, world: ResolvedTransform, boxW: number, boxH: number, frame: number, fps: number): PieceMotion {
  if (s.mode === 'cards') {
    const cols = Math.max(1, Math.floor(s.cols)), rows = Math.max(1, Math.floor(s.rows));
    const tile = { col: piece.col ?? 0, row: piece.row ?? 0 } as Tile;
    const t = cardDanceTransform(tile, frame, {
      cols, rows, map: s.order, startFrame: s.startFrame, tileDuration: s.tileFrames, stagger: s.stagger,
      direction: s.direction, distance: s.distance, fps,
    });
    // Snap the settled state to exact identity (the smoothstep reaches it exactly, the products may not).
    const away = Math.abs(t.dx) + Math.abs(t.dy) + Math.abs(t.rotation) + Math.abs(1 - t.scale) + Math.abs(1 - t.opacity);
    if (away < 1e-9) return REST;
    return { dx: t.dx, dy: t.dy, rotation: t.rotation, scale: t.scale, opacity: t.opacity };
  }
  if (frame <= s.startFrame) return REST;
  const strength = shatterStrength(s, piece, boxW, boxH);
  if (strength <= 0) return REST;
  const pivotComp = layerToComp(world, piece.pivot);
  const impactComp = layerToComp(world, shatterImpactLocal(s, boxW, boxH));
  const e = shardExplode({ site: pivotComp, polygon: [], centroid: pivotComp }, piece.index, impactComp, frame, {
    startFrame: s.startFrame,
    duration: s.fadeFrames > 0 ? s.fadeFrames : Infinity,
    strength: s.force,
    gravity: s.gravity,
    spin: s.spin,
    fps: fps > 0 ? fps : 30,
    seed: s.seed,
    strengthScale: strength,
    fadeHold: 0.5,
  });
  return { dx: e.dx, dy: e.dy, rotation: e.rotation, scale: 1, opacity: e.opacity };
}

/** The rigid motion of a piece (its pivot in comp px + its PieceMotion). */
export function pieceRigid(piece: ShatterPiece, world: ResolvedTransform, m: PieceMotion): RigidMotion {
  const [cx, cy] = layerToComp(world, piece.pivot);
  return { cx, cy, dx: m.dx, dy: m.dy, rotation: m.rotation, scale: m.scale };
}

/** Comp px from the pivot to the farthest outline vertex (before the piece's own scale). */
function pieceReach(piece: ShatterPiece, world: ResolvedTransform): number {
  let r = 0;
  for (const p of piece.polygon) {
    const d = Math.hypot((p[0] - piece.pivot[0]) * world.scaleX, (p[1] - piece.pivot[1]) * world.scaleY);
    if (d > r) r = d;
  }
  return r;
}

/**
 * The piece's clip mask (comp space, intersect): its outline as a straight-edged path mask placed so that
 * outline point P lands on rigid(comp(P)), i.e. exactly over the piece's content. `softness` is the edge
 * feather (0 = the shader's hard floor).
 */
export function pieceMask(piece: ShatterPiece, world: ResolvedTransform, boxW: number, boxH: number, m: PieceMotion, softness: number): ResolvedMask {
  const [cx, cy] = layerToComp(world, piece.pivot);
  const vertices: PathVertex[] = piece.polygon.map((p) => ({
    position: [(p[0] - piece.pivot[0]) / boxW, (p[1] - piece.pivot[1]) / boxH],
    handleIn: [0, 0],
    handleOut: [0, 0],
    vertexType: 'corner',
  }));
  return {
    type: 'polygon',
    centerX: cx + m.dx,
    centerY: cy + m.dy,
    sizeX: boxW * world.scaleX * m.scale,
    sizeY: boxH * world.scaleY * m.scale,
    rotation: world.rotation + m.rotation,
    feather: Math.max(0, softness),
    invert: false,
    opacity: 1,
    points: 0,
    innerRadius: 0,
    vertices,
    mode: 'intersect',
    polygon: true,
  };
}

/** Edge softness of a moving piece: hard at rest (exact partition), a 1 px anti-aliased band once it has
 *  moved a pixel. */
export function pieceSoftness(m: PieceMotion, reach: number): number {
  const mag = Math.hypot(m.dx, m.dy) + Math.abs((m.rotation * Math.PI) / 180) * reach + Math.abs(m.scale - 1) * reach;
  return Math.min(0.5, mag * 0.5);
}

/** Mask slots a piece outline takes (header + polyline data). */
export function pieceMaskSlots(vertexCount: number): number {
  return 1 + Math.ceil((vertexCount * FREEFORM_POLY_STRIDE) / MASK_SLOT_FLOATS);
}

/**
 * The layer's own masks that still fit next to the piece mask (the last mask, needing `need` slots to encode its
 * outline exactly), trailing ones dropped: checked against the packer's own slot allocation, so the piece outline
 * is never reduced (a reduced outline would no longer partition the layer).
 */
function fitMasks(own: ResolvedMask[], clip: ResolvedMask, need: number): ResolvedMask[] {
  let kept = own;
  while (kept.length > 0) {
    const all = [...kept, clip];
    const fixed = kept.reduce((n, mk) => n + (isFreeformResolved(mk) ? 0 : isBlocksResolved(mk) ? 2 : 1), 0);
    if (fixed + need <= MASK_SLOTS && allocateFreeformSlots(all)[kept.length] >= need) break;
    kept = kept.slice(0, -1);
  }
  return kept;
}

/** Bounding circle of a resolved draw (comp px), for culling pieces against multi-draw layers. */
function drawCircle(e: ResolvedLayer): { x: number; y: number; r: number } | null {
  let w = 0, h = 0, pad = 0;
  if (e.text) { w = e.text.measuredWidth; h = e.text.measuredHeight; pad = e.text.fontSize * 0.75 + e.text.strokeWidth + 8; }
  else if (e.image) { w = e.image.sourceWidth; h = e.image.sourceHeight; }
  else if (e.video) { w = e.video.sourceWidth; h = e.video.sourceHeight; }
  else if (e.precomp) { w = e.precomp.width; h = e.precomp.height; }
  else if (e.shape) { w = e.shape.width; h = e.shape.height; pad = e.shape.strokeWidth + 2; }
  else return null;
  const t = e.transform;
  const sc = Math.max(Math.abs(t.scaleX), Math.abs(t.scaleY));
  const [x, y] = layerToComp(t, [0, 0]);
  return { x, y, r: (0.5 * Math.hypot(w, h) + pad) * sc + 2 };
}

/** What expandShatter needs about one shattered layer at one frame. */
export interface ShatterJob {
  shatter: LayerShatter;
  frame: number;
  fps: number;
  /** The layer's world transform: places the box (the pieces). */
  world: ResolvedTransform;
  /** The layer box in layer px (image / video source size, precomp size, the text box). */
  boxW: number;
  boxH: number;
  /** How far the outer pieces reach past the box (text ink can overhang it). */
  margin: number;
  /** The layer's resolved draws at this frame, in order (the layer itself, glyph stamps, a frame-mix overlay). */
  entries: ResolvedLayer[];
  /** Ids of the draws placed by the layer's own world transform (the layer, a frame-mix overlay). */
  mainIds?: ReadonlySet<string>;
  /** Motion blur inputs (null / absent = no per-piece blur). */
  blur?: { shutter: number; phase: number; prevFrame: number; prevWorld: ResolvedTransform } | null;
}

/**
 * The piece stamps replacing the layer's draws at this frame, or null when the layer draws as itself (shatter:
 * at or before the impact frame; cards: every tile at rest). Entry-major order (all pieces of a draw, then the
 * next draw), so a blended layer's pieces stay one contiguous group. Pieces with zero opacity are dropped.
 */
export function expandShatter(job: ShatterJob): ResolvedLayer[] | null {
  const s = job.shatter;
  const { boxW, boxH, world, frame, fps } = job;
  if (!(boxW > 0 && boxH > 0) || job.entries.length === 0) return null;
  if (s.mode === 'shatter' && frame <= s.startFrame) return null;
  const pieces = shatterPieces(s, boxW, boxH, job.margin);
  const motions = pieces.map((p) => pieceMotion(s, p, world, boxW, boxH, frame, fps));
  if (s.mode === 'cards' && motions.every(isRestMotion)) return null;

  const blur = job.blur ?? null;
  const prevMotions = blur ? pieces.map((p) => pieceMotion(s, p, blur.prevWorld, boxW, boxH, blur.prevFrame, fps)) : null;
  const reach = pieces.map((p) => pieceReach(p, world));
  const multi = job.entries.length > 1;
  const out: ResolvedLayer[] = [];
  outer:
  for (const e of job.entries) {
    const circle = multi ? drawCircle(e) : null;
    for (let i = 0; i < pieces.length; i++) {
      const piece = pieces[i];
      const m = motions[i];
      if (!(m.opacity > 0)) continue;
      if (out.length >= MAX_SHATTER_STAMPS) break outer;
      const rigid = pieceRigid(piece, world, m);
      if (circle) {
        const r = reach[i] * Math.abs(m.scale) + 2;
        if (Math.hypot(circle.x - (rigid.cx + rigid.dx), circle.y - (rigid.cy + rigid.dy)) > circle.r + r) continue;
      }
      const transform = applyRigid(e.transform, rigid);
      if (m.opacity !== 1) transform.opacity = e.transform.opacity * m.opacity;
      const clip = pieceMask(piece, world, boxW, boxH, m, pieceSoftness(m, reach[i]));
      const own = (e.masks ?? []).map((mk) => moveMaskRigid(mk, rigid));
      const masks = [...fitMasks(own, clip, pieceMaskSlots(piece.polygon.length)), clip];
      // Each piece streaks along its own flight (the layer itself is usually static: its draw carries no blur).
      let motionBlur: ResolvedMotionBlur | undefined;
      if (blur && prevMotions) {
        const prevRigid = pieceRigid(piece, blur.prevWorld, prevMotions[i]);
        const prevBase = job.mainIds?.has(e.id) ? { ...blur.prevWorld, opacity: e.transform.opacity } : e.transform;
        motionBlur = motionBlurBetween(transform, applyRigid(prevBase, prevRigid), blur.shutter, blur.phase);
      }
      out.push({
        ...e,
        id: `${e.id}#s${piece.index}`,
        pieceOf: e.pieceOf ?? e.id,
        transform,
        mask: undefined,
        masks,
        refineEdge: undefined,
        motionBlur: blur ? motionBlur : e.motionBlur,
      });
    }
  }
  return out;
}
