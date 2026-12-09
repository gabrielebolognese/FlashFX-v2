import { useTimelineStore } from '../../../store/timeline';
import { useTrackerStore } from '../../../store/tracker';
import { evaluateVec2 } from '../../../core/interpolation';
import type { VideoLayer } from '../../../core/types';

/** B99: open the point tracker on a video layer with the point at the clip's position on the current frame
 *  (moved into the clip when the playhead is outside it). */
export function openTracker(layer: VideoLayer): void {
  const frame = useTimelineStore.getState().currentFrame;
  const f = Math.max(layer.inPoint, Math.min(layer.outPoint - 1, frame));
  const p = evaluateVec2(layer.transform.position, f);
  useTrackerStore.getState().open(layer.id, f, [p[0], p[1]]);
  if (f !== frame) useTimelineStore.getState().seekTo(f);
}
