import type { AnimatableProperty, Vec2 } from './types';
import type { KeyframeValue } from './keyframeValue';
import { easeSegment, segmentProgress } from './keyframeEase';
import { positionOnSegment } from './positionPath';
import { evalScalarKeyframes, findSegmentIndex } from './separateDimensions';

// The KEYFRAMED value of a number / vec2 AnimatableProperty at a frame: keyframes + per-segment easing
// + spatial position tangents + separate dimensions, WITHOUT the expression layer. Pure leaf module
// (keyframeEase / positionPath / separateDimensions only: no worker, no DOM), so the store, the
// keyframe assistants (B92 Impact Shake bakes additively on top of this curve) and node harnesses
// all read the exact curve the renderer draws. `interpolation.ts:evaluateProperty` is this plus the
// expression on top.

// A number / vec2 AnimatableProperty only ever holds number / vec2 keyframes; colour (vec4) keyframes
// live on AnimatableColor tracks (core/animProps.ts). This narrows the widened Keyframe value type
// without a cast (a stray vec4 would read as its first two components).
export function asPropValue(v: KeyframeValue): number | Vec2 {
  if (typeof v === 'number' || v.length === 2) return v;
  return [v[0], v[1]];
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

/** The property's keyframed value at `frame` (no expression). */
export function evaluateKeyframed(prop: AnimatableProperty, frame: number): number | Vec2 {
  // Separate Dimensions: X and Y each evaluate from their own scalar keyframe list. Centralised here
  // so every caller (inspector, overlays, snapping, renderer) gets the separated position for free.
  if (prop.valueType === 'vec2' && prop.separated) {
    const def = prop.defaultValue as Vec2;
    return [evalScalarKeyframes(prop.keyframesX, def[0], frame), evalScalarKeyframes(prop.keyframesY, def[1], frame)];
  }
  const { keyframes, defaultValue } = prop;

  if (keyframes.length === 0) return defaultValue;
  if (keyframes.length === 1) return frame < keyframes[0].frame ? defaultValue : asPropValue(keyframes[0].value);
  if (frame <= keyframes[0].frame) return asPropValue(keyframes[0].value);
  if (frame >= keyframes[keyframes.length - 1].frame) return asPropValue(keyframes[keyframes.length - 1].value);

  // Binary search for the containing segment (byte-identical to the old linear first-match scan);
  // O(log n) matters on densely-keyed properties on long timelines.
  const segIdx = findSegmentIndex(keyframes, frame);
  const prevKf = keyframes[segIdx];
  const nextKf = keyframes[segIdx + 1];

  const duration = nextKf.frame - prevKf.frame;
  const t = duration === 0 ? 0 : clamp((frame - prevKf.frame) / duration, 0, 1);

  // Per-segment temporal easing lives in ONE place (core/keyframeEase) so the renderer and the graph
  // editor can never disagree on a curve. A bezier segment reads prev.handleOut + next.handleIn (AE
  // convention); a named `easing` (elastic/bounce/back/...) overrides the handles.
  if (prop.valueType === 'vec2') {
    const fromVec = prevKf.value as Vec2;
    const toVec = nextKf.value as Vec2;
    if (prevKf.spatialOut || nextKf.spatialIn) {
      // Spatial motion path: the two components share one arc-length-parameterized bezier through
      // space, driven by the segment's temporal progress. Only position keyframes carry spatial
      // tangents, so every other vec2 property still takes the straight-line branch below.
      return positionOnSegment(fromVec, toVec, prevKf.spatialOut, nextKf.spatialIn, segmentProgress(t, prevKf, nextKf));
    }
    return [
      easeSegment(fromVec[0], toVec[0], t, prevKf, nextKf),
      easeSegment(fromVec[1], toVec[1], t, prevKf, nextKf),
    ];
  }
  return easeSegment(prevKf.value as number, nextKf.value as number, t, prevKf, nextKf);
}
