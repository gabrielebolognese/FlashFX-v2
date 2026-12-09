// B98: a small pool of optical-flow workers (flowWorker.ts). Jobs are independent frame pairs, so a bake keeps a
// few in flight and consumes the results in order. A pool lives for one bake and is terminated after it.

import type { FlowJob, FlowWorkerOutbound } from './flowWorker';
import type { PairStats } from '../../core/flow/frameInterp';

export interface FlowPairResult { frames: Uint8Array[]; stats: PairStats; ms: number }

interface Slot { worker: Worker; busy: boolean }

export class FlowWorkerPool {
  private slots: Slot[] = [];
  private queue: { job: Omit<FlowJob, 'id'>; resolve: (r: FlowPairResult) => void; reject: (e: Error) => void }[] = [];
  private pending = new Map<number, { slot: Slot; resolve: (r: FlowPairResult) => void; reject: (e: Error) => void }>();
  private nextId = 1;
  private dead: Error | null = null;

  constructor(size: number) {
    const n = Math.max(1, Math.min(4, Math.floor(size)));
    for (let i = 0; i < n; i++) {
      let worker: Worker;
      try {
        worker = new Worker(new URL('./flowWorker.ts', import.meta.url), { type: 'module' });
      } catch (err) {
        this.terminate();
        throw new Error(`the optical-flow worker failed to start: ${err instanceof Error ? err.message : String(err)}`);
      }
      const slot: Slot = { worker, busy: false };
      worker.addEventListener('message', (event: MessageEvent<FlowWorkerOutbound>) => this.onMessage(slot, event.data));
      worker.addEventListener('error', (e) => this.fail(new Error(`the optical-flow worker crashed${e.message ? `: ${e.message}` : ''}`)));
      this.slots.push(slot);
    }
  }

  /** Pool size that leaves a core for the UI and the encoder. */
  static defaultSize(): number {
    const cores = typeof navigator !== 'undefined' && navigator.hardwareConcurrency ? navigator.hardwareConcurrency : 2;
    return Math.max(1, Math.min(3, cores - 1));
  }

  get size(): number {
    return this.slots.length;
  }

  run(job: Omit<FlowJob, 'id'>): Promise<FlowPairResult> {
    if (this.dead) return Promise.reject(this.dead);
    return new Promise((resolve, reject) => {
      this.queue.push({ job, resolve, reject });
      this.pump();
    });
  }

  terminate(): void {
    for (const s of this.slots) s.worker.terminate();
    this.slots = [];
    this.fail(new Error('the optical-flow workers were stopped'));
  }

  private pump(): void {
    for (const slot of this.slots) {
      if (slot.busy || !this.queue.length) continue;
      const next = this.queue.shift();
      if (!next) break;
      const id = this.nextId++;
      slot.busy = true;
      this.pending.set(id, { slot, resolve: next.resolve, reject: next.reject });
      slot.worker.postMessage({ ...next.job, id } satisfies FlowJob);
    }
  }

  private onMessage(slot: Slot, msg: FlowWorkerOutbound): void {
    const p = this.pending.get(msg.id);
    this.pending.delete(msg.id);
    slot.busy = false;
    if (p) {
      if (msg.type === 'pair') p.resolve({ frames: msg.frames, stats: msg.stats, ms: msg.ms });
      else p.reject(new Error(`optical flow failed: ${msg.message}`));
    }
    this.pump();
  }

  private fail(err: Error): void {
    if (!this.dead) this.dead = err;
    for (const p of this.pending.values()) p.reject(err);
    this.pending.clear();
    for (const q of this.queue) q.reject(err);
    this.queue = [];
  }
}
