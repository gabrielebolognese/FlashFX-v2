// B93: a true lookahead brickwall limiter, shared by the export master (applied to the rendered mix,
// limitChannels) and the preview master (an AudioWorklet that runs the SAME createLookaheadLimiter: its
// source text is shipped to the worklet with Function.prototype.toString, see engine/audio/limiterNode.ts).
// So createLookaheadLimiter must stay SELF-CONTAINED: it may only reference its parameters, its own locals
// and globals (Math, Float32Array, Float64Array); no imports, no module-level helpers or constants, no
// classes (a lowered class field would pull in a bundler helper).
//
// Algorithm (stereo-linked, per sample k, lookahead window D samples):
//   need[k]  = min(1, ceiling / max(|L[k]|, |R[k]|))           the gain sample k needs
//   hold[k]  = min(need[k - D + 1 .. k])                         sliding-window minimum (monotonic deque)
//   rel[k]   = hold[k] if it is lower, else rises toward it with the release time (rel <= hold always)
//   gain[k]  = mean(rel[k - D + 1 .. k])                          a box filter: a smooth D-sample attack
//   out[k]   = in[k - D + 1] * gain[k]                            the signal delayed by D - 1 samples
// Every rel[j] in the box window covers need[k - D + 1], so gain[k] <= need[k - D + 1] and the delayed
// sample never exceeds the ceiling (a final clamp makes it strict against float rounding). Below the
// ceiling need = hold = rel = 1 and the box sum is exactly D, so the output is the input, delayed,
// bit-exact. Latency = D - 1 samples.

export interface LookaheadLimiter {
  /** Process `n` samples (inL / inR may be the same array for mono). Output is delayed by `latency`. */
  process(inL: Float32Array, inR: Float32Array, outL: Float32Array, outR: Float32Array, n: number): void;
  /** Change the ceiling (linear peak, 0..1) on the fly. */
  setCeiling(linear: number): void;
  /** Gain applied to the last output sample (1 = no reduction). */
  lastGain(): number;
  /** Output delay in samples (D - 1). */
  readonly latency: number;
}

/**
 * @param sampleRate Hz
 * @param ceiling    linear peak ceiling (e.g. 10^(-1/20) for -1 dBFS)
 * @param lookahead  window length D in samples (>= 1)
 * @param releaseSec release time constant in seconds
 */
export function createLookaheadLimiter(sampleRate: number, ceiling: number, lookahead: number, releaseSec: number): LookaheadLimiter {
  const D = Math.max(1, Math.floor(lookahead));
  let ceil = ceiling > 0 && ceiling <= 1 ? ceiling : 1;
  // The clamp value as a float32 that is <= ceil (outputs are stored in Float32Arrays, and a float64
  // value <= a representable float32 never rounds above it).
  let ceil32 = Math.fround(ceil);
  if (ceil32 > ceil) ceil32 = Math.fround(ceil - ceil * 1.2e-7);
  const relCoef = releaseSec > 0 ? 1 - Math.exp(-1 / (releaseSec * sampleRate)) : 1;
  // Sliding-window minimum: a circular deque of (index, value), capacity D + 1.
  const cap = D + 1;
  const dqIdx = new Float64Array(cap);
  const dqVal = new Float64Array(cap);
  let head = 0;
  let size = 0;
  // Box filter over rel, and the input delay line.
  const box = new Float64Array(D);
  const delayL = new Float32Array(D);
  const delayR = new Float32Array(D);
  let boxSum = D;
  let rel = 1;
  let gainOut = 1;
  let k = 0;
  for (let i = 0; i < D; i++) box[i] = 1;

  function process(inL: Float32Array, inR: Float32Array, outL: Float32Array, outR: Float32Array, n: number): void {
    for (let s = 0; s < n; s++) {
      const l = inL[s];
      const r = inR[s];
      const al = l < 0 ? -l : l;
      const ar = r < 0 ? -r : r;
      const pk = al > ar ? al : ar;
      const need = pk > ceil ? ceil / pk : 1;
      // Push need[k]: drop larger-or-equal values from the back, then expire the front.
      while (size > 0) {
        const back = (head + size - 1) % cap;
        if (dqVal[back] >= need) size--; else break;
      }
      const tail = (head + size) % cap;
      dqIdx[tail] = k;
      dqVal[tail] = need;
      size++;
      while (dqIdx[head] <= k - D) { head = (head + 1) % cap; size--; }
      const hold = dqVal[head];
      // Release: instant down, smooth up (rel never exceeds hold).
      rel = hold < rel ? hold : rel + (hold - rel) * relCoef;
      // Box filter (running sum, recomputed exactly once per wrap so rounding cannot drift).
      const slot = k % D;
      boxSum += rel - box[slot];
      box[slot] = rel;
      if (slot === D - 1) {
        let exact = 0;
        for (let b = 0; b < D; b++) exact += box[b];
        boxSum = exact;
      }
      let g = boxSum / D;
      if (g > 1) g = 1;
      // Delay line: write x[k], read x[k - D + 1].
      delayL[slot] = l;
      delayR[slot] = r;
      const rd = (k + 1) % D;
      const yl = delayL[rd] * g;
      const yr = delayR[rd] * g;
      outL[s] = yl > ceil32 ? ceil32 : yl < -ceil32 ? -ceil32 : yl;
      outR[s] = yr > ceil32 ? ceil32 : yr < -ceil32 ? -ceil32 : yr;
      gainOut = g;
      k++;
    }
  }

  function setCeiling(linear: number): void {
    if (!(linear > 0 && linear <= 1)) return;
    ceil = linear;
    ceil32 = Math.fround(ceil);
    if (ceil32 > ceil) ceil32 = Math.fround(ceil - ceil * 1.2e-7);
  }

  function lastGain(): number {
    return gainOut;
  }

  return { process: process, setCeiling: setCeiling, lastGain: lastGain, latency: D - 1 };
}

export interface LimiterSettings {
  /** Peak ceiling in dBFS (default -1). */
  ceilingDb: number;
  /** Lookahead in milliseconds (default 5). */
  lookaheadMs: number;
  /** Release time constant in milliseconds (default 80). */
  releaseMs: number;
}

export const DEFAULT_LIMITER: LimiterSettings = { ceilingDb: -1, lookaheadMs: 5, releaseMs: 80 };

/** dBFS -> linear, clamped to a sane ceiling range (-24..0 dBFS). */
export function ceilingLinear(ceilingDb: number): number {
  const db = Number.isFinite(ceilingDb) ? Math.max(-24, Math.min(0, ceilingDb)) : DEFAULT_LIMITER.ceilingDb;
  return Math.pow(10, db / 20);
}

export function lookaheadSamples(lookaheadMs: number, sampleRate: number): number {
  const ms = Number.isFinite(lookaheadMs) ? Math.max(0.1, Math.min(50, lookaheadMs)) : DEFAULT_LIMITER.lookaheadMs;
  return Math.max(1, Math.round((ms / 1000) * sampleRate));
}

/**
 * Limit whole channels offline (the export master). Time-aligned: the limiter's delay is flushed with
 * zeros and dropped, so out[i] corresponds to in[i]. Mono input is processed as dual-mono; only the first
 * two channels are limited (the export mix is stereo). Returns new arrays.
 */
export function limitChannels(channels: Float32Array[], sampleRate: number, settings: Partial<LimiterSettings> = {}): Float32Array<ArrayBuffer>[] {
  const s = { ...DEFAULT_LIMITER, ...settings };
  if (channels.length === 0) return [];
  const L = channels[0];
  const R = channels.length > 1 ? channels[1] : channels[0];
  const len = L.length;
  const lim = createLookaheadLimiter(sampleRate, ceilingLinear(s.ceilingDb), lookaheadSamples(s.lookaheadMs, sampleRate), Math.max(1, s.releaseMs) / 1000);
  const lat = lim.latency;
  const inL = new Float32Array(len + lat);
  const inR = new Float32Array(len + lat);
  inL.set(L);
  inR.set(R);
  const outL = new Float32Array(len + lat);
  const outR = new Float32Array(len + lat);
  lim.process(inL, inR, outL, outR, len + lat);
  const resL = outL.slice(lat, lat + len);
  if (channels.length === 1) return [resL];
  return [resL, outR.slice(lat, lat + len)];
}
