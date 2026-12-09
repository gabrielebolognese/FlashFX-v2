// B93: the preview master limiter. An AudioWorklet that runs the SAME createLookaheadLimiter the export
// master runs offline (core/audio/limiter.ts): its source text is shipped to the worklet as a Blob module
// (Function.prototype.toString), so there is one implementation and no bundler-specific worklet import
// (the gpu:* harnesses bundle this file with plain esbuild). verify:limiter proves the function survives
// toString() + rebuild (also from a minified bundle) sample for sample.
//
// When AudioWorklet is unavailable or the module fails to load, the preview plays unlimited (a warning
// is logged once); export still limits.

import { createLookaheadLimiter, ceilingLinear, lookaheadSamples, DEFAULT_LIMITER } from '../../core/audio/limiter';

export const LIMITER_PROCESSOR = 'ffx-lookahead-limiter';

/** The worklet module source: the shared limiter + a processor wrapping it (stereo, 128-sample blocks). */
export function limiterWorkletSource(): string {
  return [
    `const createLookaheadLimiter = (${createLookaheadLimiter.toString()});`,
    `class FfxLookaheadLimiter extends AudioWorkletProcessor {`,
    `  constructor(options) {`,
    `    super();`,
    `    const o = (options && options.processorOptions) || {};`,
    `    this.enabled = o.enabled !== false;`,
    `    this.lim = createLookaheadLimiter(sampleRate, o.ceiling, o.lookahead, o.release);`,
    `    this.silence = new Float32Array(128);`,
    `    this.port.onmessage = (e) => {`,
    `      const d = e.data || {};`,
    `      if (typeof d.ceiling === 'number') this.lim.setCeiling(d.ceiling);`,
    `      if (typeof d.enabled === 'boolean') this.enabled = d.enabled;`,
    `    };`,
    `  }`,
    `  process(inputs, outputs) {`,
    `    const out = outputs[0];`,
    `    if (!out || out.length === 0) return true;`,
    `    const n = out[0].length;`,
    `    if (this.silence.length < n) this.silence = new Float32Array(n);`,
    `    const input = inputs[0] || [];`,
    `    const inL = input[0] || this.silence;`,
    `    const inR = input[1] || inL;`,
    `    const outL = out[0];`,
    `    const outR = out[1] || out[0];`,
    `    if (this.enabled) {`,
    `      this.lim.process(inL, inR, outL, outR, n);`,
    `    } else {`,
    `      outL.set(inL.subarray(0, n));`,
    `      if (outR !== outL) outR.set(inR.subarray(0, n));`,
    `    }`,
    `    return true;`,
    `  }`,
    `}`,
    `registerProcessor('${LIMITER_PROCESSOR}', FfxLookaheadLimiter);`,
  ].join('\n');
}

const loadedContexts = new WeakMap<BaseAudioContext, Promise<boolean>>();
let warned = false;

/** Register the processor on `ctx` once (resolves false when AudioWorklet is unavailable). */
function ensureModule(ctx: BaseAudioContext): Promise<boolean> {
  const existing = loadedContexts.get(ctx);
  if (existing) return existing;
  const p = (async () => {
    if (!ctx.audioWorklet || typeof AudioWorkletNode === 'undefined') return false;
    const url = URL.createObjectURL(new Blob([limiterWorkletSource()], { type: 'text/javascript' }));
    try {
      await ctx.audioWorklet.addModule(url);
      return true;
    } finally {
      URL.revokeObjectURL(url);
    }
  })().catch((e) => {
    if (!warned) { warned = true; console.warn('[audio] preview master limiter unavailable; the preview plays unlimited (export still limits):', e); }
    return false;
  });
  loadedContexts.set(ctx, p);
  return p;
}

/** Create the limiter node on `ctx` (null when AudioWorklet is unavailable). */
export async function createLimiterNode(ctx: BaseAudioContext, enabled: boolean, ceilingDb: number): Promise<AudioWorkletNode | null> {
  if (!(await ensureModule(ctx))) return null;
  try {
    return new AudioWorkletNode(ctx, LIMITER_PROCESSOR, {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      channelCount: 2,
      channelCountMode: 'explicit',
      channelInterpretation: 'speakers',
      processorOptions: {
        enabled,
        ceiling: ceilingLinear(ceilingDb),
        lookahead: lookaheadSamples(DEFAULT_LIMITER.lookaheadMs, ctx.sampleRate),
        release: DEFAULT_LIMITER.releaseMs / 1000,
      },
    });
  } catch (e) {
    if (!warned) { warned = true; console.warn('[audio] could not create the preview master limiter:', e); }
    return null;
  }
}

/** Push new settings to a live limiter node. */
export function updateLimiterNode(node: AudioWorkletNode, enabled: boolean, ceilingDb: number): void {
  node.port.postMessage({ enabled, ceiling: ceilingLinear(ceilingDb) });
}
