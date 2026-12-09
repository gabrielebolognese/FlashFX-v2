/// <reference lib="webworker" />
// B98: the optical-flow bake worker. One job = one source frame pair: luma on the flow grid, forward + backward
// dense flow, occlusion-aware synthesis of the factor - 1 in-betweens at full size, everything returned as
// limited-range BT.709 I420 ready for the encoder (frame A first, then the in-betweens). All maths is the pure
// core (core/flow/*), so the bake is deterministic and the node harness proves the same code.

import { rgbaToLumaResized } from '../../core/flow/denseFlow';
import { flowPairStats, intermediateField, prepareFlowPair, synthesizeFrame, type PairStats } from '../../core/flow/frameInterp';
import { rgbaToI420 } from '../../core/flow/flowBake';

export interface FlowJob {
  id: number;
  /** Source frames a (t = 0) and b (t = 1), RGBA w x h. */
  a: Uint8ClampedArray;
  b: Uint8ClampedArray;
  w: number;
  h: number;
  /** Flow grid. */
  fw: number;
  fh: number;
  factor: number;
}

export type FlowWorkerOutbound =
  | { type: 'pair'; id: number; frames: Uint8Array[]; stats: PairStats; ms: number }
  | { type: 'error'; id: number; message: string };

self.onmessage = (event: MessageEvent<FlowJob>) => {
  const job = event.data;
  try {
    const t0 = performance.now();
    const la = rgbaToLumaResized(job.a, job.w, job.h, job.fw, job.fh);
    const lb = rgbaToLumaResized(job.b, job.w, job.h, job.fw, job.fh);
    const pair = prepareFlowPair(la, lb, job.fw, job.fh);
    const frames: Uint8Array[] = [rgbaToI420(job.a, job.w, job.h)];
    for (let i = 1; i < job.factor; i++) {
      const t = i / job.factor;
      frames.push(rgbaToI420(synthesizeFrame(job.a, job.b, job.w, job.h, intermediateField(pair, t), t), job.w, job.h));
    }
    const msg: FlowWorkerOutbound = { type: 'pair', id: job.id, frames, stats: flowPairStats(pair), ms: performance.now() - t0 };
    (self as unknown as Worker).postMessage(msg, frames.map((f) => f.buffer));
  } catch (err) {
    const msg: FlowWorkerOutbound = { type: 'error', id: job.id, message: err instanceof Error ? err.message : String(err) };
    (self as unknown as Worker).postMessage(msg);
  }
};
