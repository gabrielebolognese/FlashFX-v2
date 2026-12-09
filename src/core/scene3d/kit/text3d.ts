// Extruded 3D text (B96): font glyph outlines -> text3d glyph shapes. The font loading is async and lives in
// src/text/outlineText.ts (opentype.js, bundled faces); this pure half takes its per-glyph cubic contours, flattens
// them, groups each glyph's contours into islands with their counters (even-odd nesting: the O and the A keep their
// holes, an i keeps its dot as its own island) and converts them to scene units (y up, centred). The shapes are
// baked into the mesh source, so resolve and export never wait for a font. Pure.

import type { Vec2 } from '../../mat4';
import { cleanScene3DRing, isSimplePolygonWithHoles, pointInScene3DRing, ringArea } from '../meshes';
import type { Scene3DTextShape } from '../types';

/** One glyph as src/text/outlineText.ts returns it: closed cubic contours around a centre (px, y down). */
export interface GlyphOutline {
  center: Vec2;
  contours: { position: Vec2; handleIn: Vec2; handleOut: Vec2 }[][];
}

/** The px size the outlines are requested at (outlineText fontSize): `size` scene units = 1 em. */
export const TEXT3D_FONT_PX = 100;
/** Line segments per curved outline segment. */
const CURVE_STEPS = 6;

function bez(p0: Vec2, c1: Vec2, c2: Vec2, p1: Vec2, t: number): Vec2 {
  const u = 1 - t;
  const a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
  return [a * p0[0] + b * c1[0] + c * c2[0] + d * p1[0], a * p0[1] + b * c1[1] + c * c2[1] + d * p1[1]];
}

/** A closed cubic contour as a polyline (straight segments add no points, curves CURVE_STEPS). */
export function flattenContour(c: GlyphOutline['contours'][number]): Vec2[] {
  const out: Vec2[] = [];
  const n = c.length;
  for (let i = 0; i < n; i++) {
    const a = c[i], b = c[(i + 1) % n];
    const p0 = a.position, p1 = b.position;
    out.push([p0[0], p0[1]]);
    const straight = Math.abs(a.handleOut[0]) + Math.abs(a.handleOut[1]) + Math.abs(b.handleIn[0]) + Math.abs(b.handleIn[1]) < 1e-9;
    if (straight) continue;
    const c1: Vec2 = [p0[0] + a.handleOut[0], p0[1] + a.handleOut[1]];
    const c2: Vec2 = [p1[0] + b.handleIn[0], p1[1] + b.handleIn[1]];
    for (let k = 1; k < CURVE_STEPS; k++) out.push(bez(p0, c1, c2, p1, k / CURVE_STEPS));
  }
  return out;
}

/**
 * Glyph outlines -> islands with holes, scene units (`size` per em, y up). A contour nested an even number of
 * times inside the glyph's other contours is an island; an odd one is a hole of the smallest island around it.
 * A shape that is not a clean polygon (a self-touching outline) loses its offending holes, or is dropped
 * (`dropped` counts them, so the caller can say so).
 */
export function text3dShapesFromGlyphs(glyphs: readonly GlyphOutline[], size: number, fontPx = TEXT3D_FONT_PX): { shapes: Scene3DTextShape[]; dropped: number } {
  const k = size / fontPx;
  const shapes: Scene3DTextShape[] = [];
  let dropped = 0;
  for (const g of glyphs) {
    const rings: Vec2[][] = [];
    for (const c of g.contours) {
      if (c.length < 2) continue;
      const pts = flattenContour(c).map((p) => [(g.center[0] + p[0]) * k, -(g.center[1] + p[1]) * k] as Vec2);
      const ring = cleanScene3DRing(pts);
      if (ring && Math.abs(ringArea(ring)) > 1e-12) rings.push(ring);
    }
    const depth = rings.map((r, i) => rings.reduce((n, o, j) => (j !== i && pointInScene3DRing(r[0], o) ? n + 1 : n), 0));
    const islands = rings.map((r, i) => ({ r, i })).filter((x) => depth[x.i] % 2 === 0);
    const holesOf = new Map<number, Vec2[][]>(islands.map((x) => [x.i, []]));
    rings.forEach((r, i) => {
      if (depth[i] % 2 === 0) return;
      let best = -1, bestArea = Infinity;
      for (const isl of islands) {
        if (depth[isl.i] !== depth[i] - 1 || !pointInScene3DRing(r[0], isl.r)) continue;
        const a = Math.abs(ringArea(isl.r));
        if (a < bestArea) { bestArea = a; best = isl.i; }
      }
      if (best >= 0) holesOf.get(best)!.push(r);
      else dropped++;
    });
    for (const isl of islands) {
      let holes = holesOf.get(isl.i) ?? [];
      if (!isSimplePolygonWithHoles([isl.r, ...holes])) {
        const kept = holes.filter((h) => isSimplePolygonWithHoles([isl.r, h]));
        dropped += holes.length - kept.length;
        holes = kept;
        if (!isSimplePolygonWithHoles([isl.r, ...holes])) { dropped += 1 + holes.length; continue; }
      }
      shapes.push(holes.length ? { outer: isl.r, holes } : { outer: isl.r });
    }
  }
  return { shapes, dropped };
}
