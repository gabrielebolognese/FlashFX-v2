import { create } from 'zustand';
import type { Vec2 } from '../core/types';
import type { TrackPointResult } from '../engine/tracking/trackPointJob';

// B99 point tracker session (Inspector > Video > Track point + the on-canvas TrackerOverlay). Not saved with the
// project: the baked keys (on a controller or a layer) are the persistent result.

export const TRACKER_DEFAULT_FEATURE = 25;
export const TRACKER_DEFAULT_SEARCH = 40;

interface TrackerState {
  /** The video layer being tracked (null = no session). */
  layerId: string | null;
  /** The points in comp px on `refFrame` (one, or two for rotation / scale). */
  points: Vec2[];
  refFrame: number;
  /** Feature patch width and largest motion per frame, in source px. */
  featureSize: number;
  searchSize: number;
  running: boolean;
  progress: number;
  message: string;
  error: string | null;
  result: TrackPointResult | null;
  abort: AbortController | null;
  open: (layerId: string, refFrame: number, point: Vec2) => void;
  close: () => void;
  /** Move a point (on the frame shown): it becomes the reference frame and any result is cleared. */
  setPoint: (index: number, point: Vec2, refFrame: number) => void;
  setTwoPoints: (on: boolean) => void;
  setSizes: (featureSize?: number, searchSize?: number) => void;
  begin: (abort: AbortController) => void;
  setProgress: (progress: number, message: string) => void;
  finish: (result: TrackPointResult | null, error?: string | null) => void;
}

export const useTrackerStore = create<TrackerState>((set, get) => ({
  layerId: null,
  points: [],
  refFrame: 0,
  featureSize: TRACKER_DEFAULT_FEATURE,
  searchSize: TRACKER_DEFAULT_SEARCH,
  running: false,
  progress: 0,
  message: '',
  error: null,
  result: null,
  abort: null,
  open: (layerId, refFrame, point) => {
    get().abort?.abort();
    set({ layerId, points: [point], refFrame, running: false, progress: 0, message: '', error: null, result: null, abort: null });
  },
  close: () => {
    get().abort?.abort();
    set({ layerId: null, points: [], running: false, progress: 0, message: '', error: null, result: null, abort: null });
  },
  setPoint: (index, point, refFrame) => {
    const points = get().points.slice();
    if (index < 0 || index > 1 || index > points.length) return;
    points[index] = point;
    set({ points, refFrame, result: null, error: null });
  },
  setTwoPoints: (on) => {
    const { points } = get();
    if (on && points.length === 1) set({ points: [points[0], [points[0][0] + 120, points[0][1]]], result: null });
    else if (!on && points.length === 2) set({ points: [points[0]], result: null });
  },
  setSizes: (featureSize, searchSize) => set((s) => ({
    featureSize: typeof featureSize === 'number' && Number.isFinite(featureSize) ? Math.max(7, Math.min(97, Math.round(featureSize))) : s.featureSize,
    searchSize: typeof searchSize === 'number' && Number.isFinite(searchSize) ? Math.max(4, Math.min(400, Math.round(searchSize))) : s.searchSize,
    result: null,
  })),
  begin: (abort) => set({ running: true, progress: 0, message: 'Starting', error: null, result: null, abort }),
  setProgress: (progress, message) => set({ progress, message }),
  finish: (result, error = null) => set({ running: false, abort: null, result, error, progress: result ? 100 : 0, message: '' }),
}));
