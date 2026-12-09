// B93 SFX synth: pure DSP sound design for impact edits. Every generator is a pure function of its
// options (house mulberry32 seeded noise, no Math.random / Date, no WebAudio), so the same options always
// give the same samples (an export, a reload and an agent re-run produce identical sounds). The engine
// encodes the result as a WAV and imports it as an ordinary audio asset (engine/audio/audioAssets.ts).
//
// Sounds (all stereo, 48 kHz):
//  - boom:        sub boom - a pitch-swept sine (startHz -> endHz) with an exponential decay + a click.
//  - riser:       a rising tone (startHz -> endHz) + rising high-passed noise that swells INTO its end.
//  - whoosh:      band-passed noise whose band sweeps up to its peak and back, panned across the stereo
//                 field, centred at the peak (pan > 0 moves left -> right, pan < 0 right -> left).
//  - reverseTail: a reverb tail (Freeverb) of an impact, or of a source clip's audio, played backwards,
//                 so it swells INTO the hit at its end.
//  - impact:      a noise-burst transient with a low thump.
//  - roomTone:    shaped pink / brown noise at a steady RMS level with a slow drift.
//
// `hitSec` is where the sound "lands" (boom / impact / room tone: 0; riser / reverse tail: the end;
// whoosh: its peak). alignHitToFrame pads the start so the hit sits exactly on a frame boundary, which
// lets a clip placed on a frame put the hit on that frame within one sample.

import { mulberry32 } from '../shapeModifiers';

export const SFX_SAMPLE_RATE = 48000;

export type SfxKind = 'boom' | 'riser' | 'whoosh' | 'reverseTail' | 'impact' | 'roomTone';
export const SFX_KINDS: readonly SfxKind[] = ['boom', 'riser', 'whoosh', 'reverseTail', 'impact', 'roomTone'];

/** Every knob, all optional (a preset or the kind's defaults fill the rest). Unknown knobs for a kind are ignored. */
export interface SfxOptions {
  kind: SfxKind;
  /** A preset of the kind (SFX_PRESETS[kind]); explicit knobs override it. */
  preset?: string;
  seed?: number;
  /** Length of the sound in seconds (before any hit alignment padding). */
  lengthSec?: number;
  /** Output peak in dBFS (every kind but roomTone). */
  peakDb?: number;
  /** boom / riser: sweep start / end frequency (Hz). */
  startHz?: number;
  endHz?: number;
  /** boom: how long the pitch sweep takes (s). */
  sweepSec?: number;
  /** boom / impact / reverseTail: decay time constant (s). */
  decaySec?: number;
  /** boom: click transient amount 0..1. */
  click?: number;
  /** boom: soft saturation 0..1. */
  drive?: number;
  /** riser: noise share 0..1 (0 = pure tone). */
  noise?: number;
  /** riser: swell curve exponent (1 = linear, higher = later swell). */
  curve?: number;
  /** whoosh: band sweep low / high (Hz). */
  lowHz?: number;
  highHz?: number;
  /** whoosh: stereo travel -1..1 (1 = left to right, -1 = right to left, 0 = centred). */
  pan?: number;
  /** whoosh: where the peak sits, as a fraction of the length (0.1..0.9). */
  peakAt?: number;
  /** reverseTail: room size 0..1 and damping 0..1. */
  roomSize?: number;
  damping?: number;
  /** impact: brightness 0..1 (the burst's low-pass), thump 0..1 (low body). */
  brightness?: number;
  thump?: number;
  /** roomTone: RMS level in dBFS, low-pass (Hz), slow drift 0..1, colour 0 (pink) .. 1 (brown). */
  levelDb?: number;
  lowpassHz?: number;
  movement?: number;
  color?: number;
}

/** Every knob of a kind, resolved (defaults + preset + overrides, clamped). */
export interface ResolvedSfx {
  kind: SfxKind;
  preset: string;
  seed: number;
  lengthSec: number;
  peakDb: number;
  startHz: number;
  endHz: number;
  sweepSec: number;
  decaySec: number;
  click: number;
  drive: number;
  noise: number;
  curve: number;
  lowHz: number;
  highHz: number;
  pan: number;
  peakAt: number;
  roomSize: number;
  damping: number;
  brightness: number;
  thump: number;
  levelDb: number;
  lowpassHz: number;
  movement: number;
  color: number;
}

/** Optional source audio for the reverse tail (a clip's sound, any sample rate, any channel count). */
export interface SfxSource {
  channels: Float32Array[];
  sampleRate: number;
}

/** [left, right], ArrayBuffer-backed (so they copy straight into an AudioBuffer). */
export type Stereo = [Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>];

export interface SfxSound {
  kind: SfxKind;
  sampleRate: number;
  /** [left, right]. */
  channels: Stereo;
  /** Where the sound lands, in seconds from its start. */
  hitSec: number;
  durationSec: number;
  params: ResolvedSfx;
}

type Knobs = Omit<ResolvedSfx, 'kind' | 'preset' | 'seed'>;

const BASE: Knobs = {
  lengthSec: 1, peakDb: -1, startHz: 140, endHz: 38, sweepSec: 0.18, decaySec: 0.45, click: 0.5, drive: 0.3,
  noise: 0.5, curve: 2.2, lowHz: 300, highHz: 4000, pan: 1, peakAt: 0.55, roomSize: 0.85, damping: 0.4,
  brightness: 0.6, thump: 0.5, levelDb: -38, lowpassHz: 1500, movement: 0.15, color: 0,
};

const KIND_DEFAULTS: Record<SfxKind, Partial<Knobs>> = {
  boom: { lengthSec: 1.6, peakDb: -1, startHz: 140, endHz: 38, sweepSec: 0.18, decaySec: 0.45, click: 0.5, drive: 0.3 },
  riser: { lengthSec: 2.5, peakDb: -2, startHz: 220, endHz: 1760, noise: 0.5, curve: 2.2 },
  whoosh: { lengthSec: 0.9, peakDb: -3, lowHz: 300, highHz: 4000, pan: 1, peakAt: 0.55 },
  reverseTail: { lengthSec: 1.8, peakDb: -3, decaySec: 0.6, roomSize: 0.85, damping: 0.4 },
  impact: { lengthSec: 0.5, peakDb: -1, decaySec: 0.05, brightness: 0.6, thump: 0.5 },
  roomTone: { lengthSec: 5, levelDb: -38, lowpassHz: 1500, movement: 0.15, color: 0 },
};

/** Named starting points per kind (the first is the default). */
export const SFX_PRESETS: Record<SfxKind, Record<string, Partial<Knobs>>> = {
  boom: {
    sub: {},
    cinematic: { lengthSec: 2.6, startHz: 110, endHz: 30, sweepSec: 0.3, decaySec: 0.9, click: 0.35, drive: 0.2 },
    punch: { lengthSec: 0.8, startHz: 190, endHz: 52, sweepSec: 0.09, decaySec: 0.2, click: 0.8, drive: 0.5 },
  },
  riser: {
    tension: {},
    short: { lengthSec: 1, startHz: 330, endHz: 1980, curve: 1.8 },
    long: { lengthSec: 5, startHz: 150, endHz: 1500, curve: 2.6, noise: 0.6 },
  },
  whoosh: {
    medium: {},
    fast: { lengthSec: 0.5, lowHz: 400, highHz: 5000, peakAt: 0.6 },
    slow: { lengthSec: 1.6, lowHz: 220, highHz: 3000, peakAt: 0.5 },
  },
  reverseTail: {
    medium: {},
    short: { lengthSec: 1, decaySec: 0.35, roomSize: 0.7 },
    long: { lengthSec: 3, decaySec: 1.1, roomSize: 0.95, damping: 0.3 },
  },
  impact: {
    tight: {},
    heavy: { lengthSec: 0.8, decaySec: 0.09, brightness: 0.4, thump: 0.9 },
    bright: { lengthSec: 0.4, decaySec: 0.035, brightness: 0.95, thump: 0.25 },
  },
  roomTone: {
    room: {},
    air: { lowpassHz: 6000, levelDb: -42, movement: 0.1 },
    rumble: { lowpassHz: 300, color: 1, levelDb: -36, movement: 0.2 },
  },
};

const LIMITS: Record<keyof Knobs, [number, number]> = {
  lengthSec: [0.05, 30], peakDb: [-40, 0], startHz: [20, 8000], endHz: [20, 8000], sweepSec: [0.005, 5],
  decaySec: [0.005, 10], click: [0, 1], drive: [0, 1], noise: [0, 1], curve: [0.3, 8], lowHz: [40, 12000],
  highHz: [60, 18000], pan: [-1, 1], peakAt: [0.1, 0.9], roomSize: [0, 1], damping: [0, 1], brightness: [0, 1],
  thump: [0, 1], levelDb: [-80, -6], lowpassHz: [60, 18000], movement: [0, 1], color: [0, 1],
};

const KNOB_KEYS = Object.keys(BASE) as (keyof Knobs)[];

const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

export function isSfxKind(v: unknown): v is SfxKind {
  return typeof v === 'string' && (SFX_KINDS as readonly string[]).includes(v);
}

/** Defaults + preset + explicit knobs, clamped. Throws on an unknown kind or preset. */
export function resolveSfx(opts: SfxOptions): ResolvedSfx {
  if (!isSfxKind(opts?.kind)) throw new Error(`unknown sound kind "${String(opts?.kind)}" (use ${SFX_KINDS.join(', ')})`);
  const kind = opts.kind;
  const presets = SFX_PRESETS[kind];
  const presetId = opts.preset ?? Object.keys(presets)[0];
  const preset = presets[presetId];
  if (!preset) throw new Error(`unknown ${kind} preset "${presetId}" (use ${Object.keys(presets).join(', ')})`);
  const merged: Knobs = { ...BASE, ...KIND_DEFAULTS[kind], ...preset };
  for (const k of KNOB_KEYS) {
    const v = (opts as unknown as Record<string, unknown>)[k];
    if (v === undefined || v === null) continue;
    if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`"${k}" must be a number`);
    merged[k] = v;
  }
  for (const k of KNOB_KEYS) merged[k] = clamp(merged[k], LIMITS[k][0], LIMITS[k][1]);
  if (merged.highHz <= merged.lowHz) merged.highHz = Math.min(18000, merged.lowHz * 2);
  const seed = typeof opts.seed === 'number' && Number.isFinite(opts.seed) ? Math.trunc(opts.seed) : 1;
  return { kind, preset: presetId, seed, ...merged };
}

// ---------------------------------------------------------------------------------------------
// DSP primitives (pure)
// ---------------------------------------------------------------------------------------------

/** A seeded white-noise source in [-1, 1). Each stream id gets its own sequence. */
function noiseSource(seed: number, stream: number): () => number {
  const rng = mulberry32((Math.imul(seed | 0, 0x9e3779b1) ^ Math.imul(stream + 1, 0x85ebca6b)) >>> 0);
  return () => rng() * 2 - 1;
}

type BiquadType = 'lowpass' | 'highpass' | 'bandpass';

/** RBJ-cookbook biquad (transposed direct form II) with settable frequency. */
class Biquad {
  private b0 = 1; private b1 = 0; private b2 = 0; private a1 = 0; private a2 = 0;
  private z1 = 0; private z2 = 0;
  constructor(private readonly type: BiquadType, private readonly sr: number, f0: number, private q: number) { this.set(f0, q); }
  set(f0: number, q = this.q): void {
    this.q = q;
    const f = clamp(f0, 10, this.sr * 0.45);
    const w0 = (2 * Math.PI * f) / this.sr;
    const cs = Math.cos(w0);
    const alpha = Math.sin(w0) / (2 * Math.max(0.05, q));
    const a0 = 1 + alpha;
    let b0: number; let b1: number; let b2: number;
    if (this.type === 'lowpass') { b0 = (1 - cs) / 2; b1 = 1 - cs; b2 = (1 - cs) / 2; }
    else if (this.type === 'highpass') { b0 = (1 + cs) / 2; b1 = -(1 + cs); b2 = (1 + cs) / 2; }
    else { b0 = alpha; b1 = 0; b2 = -alpha; }
    this.b0 = b0 / a0; this.b1 = b1 / a0; this.b2 = b2 / a0; this.a1 = (-2 * cs) / a0; this.a2 = (1 - alpha) / a0;
  }
  tick(x: number): number {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }
}

/** Paul Kellet's pink-noise filter over a white source. */
function pinkSource(white: () => number): () => number {
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  return () => {
    const w = white();
    b0 = 0.99886 * b0 + w * 0.0555179; b1 = 0.99332 * b1 + w * 0.0750759; b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856; b4 = 0.55 * b4 + w * 0.5329522; b5 = -0.7616 * b5 - w * 0.016898;
    const out = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
    b6 = w * 0.115926;
    return out * 0.11;
  };
}

/** Leaky-integrated (brown) noise over a white source. */
function brownSource(white: () => number): () => number {
  let y = 0;
  return () => { y = (y + 0.02 * white()) * 0.998; return y * 3.5; };
}

/**
 * Freeverb (Jezar's public-domain design): 8 parallel damped combs + 4 series allpasses per channel, the
 * right channel's delays spread by 23 samples. Mono in, stereo wet out, `outLength` samples long.
 */
export function freeverb(input: Float32Array, sr: number, roomSize: number, damping: number, outLength: number): Stereo {
  const scale = sr / 44100;
  const COMBS = [1116, 1188, 1277, 1356, 1422, 1491, 1557, 1617];
  const ALLPASSES = [556, 441, 341, 225];
  const feedback = 0.7 + 0.28 * clamp(roomSize, 0, 1);
  const damp = 0.4 * clamp(damping, 0, 1);
  const out: Stereo = [new Float32Array(outLength), new Float32Array(outLength)];
  for (let ch = 0; ch < 2; ch++) {
    const spread = ch === 0 ? 0 : 23;
    const combs = COMBS.map((d) => ({ buf: new Float32Array(Math.max(1, Math.round((d + spread) * scale))), idx: 0, store: 0 }));
    const aps = ALLPASSES.map((d) => ({ buf: new Float32Array(Math.max(1, Math.round((d + spread) * scale))), idx: 0 }));
    const o = out[ch];
    for (let i = 0; i < outLength; i++) {
      const x = (i < input.length ? input[i] : 0) * 0.015;
      let acc = 0;
      for (const c of combs) {
        const y = c.buf[c.idx];
        c.store = y * (1 - damp) + c.store * damp;
        c.buf[c.idx] = x + c.store * feedback;
        if (++c.idx >= c.buf.length) c.idx = 0;
        acc += y;
      }
      for (const a of aps) {
        const b = a.buf[a.idx];
        a.buf[a.idx] = acc + b * 0.5;
        if (++a.idx >= a.buf.length) a.idx = 0;
        acc = b - acc;
      }
      o[i] = acc;
    }
  }
  return out;
}

/** Linear-interpolation resample of one channel to `toRate`. */
export function resampleLinear(src: Float32Array, fromRate: number, toRate: number): Float32Array {
  if (fromRate === toRate) return Float32Array.from(src);
  const n = Math.max(0, Math.floor((src.length * toRate) / fromRate));
  const out = new Float32Array(n);
  const step = fromRate / toRate;
  for (let i = 0; i < n; i++) {
    const p = i * step;
    const i0 = Math.floor(p);
    const f = p - i0;
    const a = src[i0] ?? 0;
    const b = src[i0 + 1] ?? a;
    out[i] = a + (b - a) * f;
  }
  return out;
}

function peakOf(chs: Float32Array[]): number {
  let p = 0;
  for (const c of chs) for (let i = 0; i < c.length; i++) { const a = Math.abs(c[i]); if (a > p) p = a; }
  return p;
}

function rmsOf(chs: Float32Array[]): number {
  let s = 0; let n = 0;
  for (const c of chs) { for (let i = 0; i < c.length; i++) s += c[i] * c[i]; n += c.length; }
  return n ? Math.sqrt(s / n) : 0;
}

function scaleInPlace(chs: Float32Array[], g: number): void {
  for (const c of chs) for (let i = 0; i < c.length; i++) c[i] *= g;
}

const dbToLin = (db: number) => Math.pow(10, db / 20);

/** Linear fade-in over the first `n` samples and fade-out over the last `m`. */
function edgeFades(chs: Float32Array[], n: number, m: number): void {
  for (const c of chs) {
    const len = c.length;
    const a = Math.min(n, len);
    for (let i = 0; i < a; i++) c[i] *= i / a;
    const b = Math.min(m, len);
    for (let i = 0; i < b; i++) c[len - 1 - i] *= i / b;
  }
}

// ---------------------------------------------------------------------------------------------
// Generators
// ---------------------------------------------------------------------------------------------

function genBoom(p: ResolvedSfx, sr: number): Stereo {
  const n = Math.round(p.lengthSec * sr);
  const out = new Float32Array(n);
  const white = noiseSource(p.seed, 1);
  const sweepTau = p.sweepSec / 3;
  const drive = 1 + p.drive * 4;
  const norm = Math.tanh(drive);
  const taperStart = Math.floor(n * 0.85);
  let phase = 0;
  let prevNoise = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const f = p.endHz + (p.startHz - p.endHz) * Math.exp(-t / sweepTau);
    phase += (2 * Math.PI * f) / sr;
    const env = (1 - Math.exp(-t / 0.002)) * Math.exp(-t / p.decaySec);
    const w = white();
    const click = (w - prevNoise) * 0.5 * Math.exp(-t / 0.004) * p.click; // first-difference = high-passed burst
    prevNoise = w;
    let x = Math.sin(phase) * env + click;
    x = Math.tanh(x * drive) / norm;
    if (i >= taperStart) x *= 0.5 + 0.5 * Math.cos((Math.PI * (i - taperStart)) / Math.max(1, n - taperStart));
    out[i] = x;
  }
  return [out, Float32Array.from(out)];
}

function genRiser(p: ResolvedSfx, sr: number): Stereo {
  const n = Math.round(p.lengthSec * sr);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const wl = noiseSource(p.seed, 1);
  const wr = noiseSource(p.seed, 2);
  const hpL = new Biquad('highpass', sr, 200, 0.7);
  const hpR = new Biquad('highpass', sr, 200, 0.7);
  const ratio = p.endHz / p.startHz;
  const nRatio = 8000 / 200;
  let phL = 0, phR = 0;
  for (let i = 0; i < n; i++) {
    const u = i / Math.max(1, n - 1);
    const f = p.startHz * Math.pow(ratio, u);
    phL += (2 * Math.PI * f * 0.994) / sr;
    phR += (2 * Math.PI * f * 1.006) / sr;
    const toneL = Math.sin(phL) + 0.3 * Math.sin(2 * phL) + 0.15 * Math.sin(3 * phL);
    const toneR = Math.sin(phR) + 0.3 * Math.sin(2 * phR) + 0.15 * Math.sin(3 * phR);
    if ((i & 15) === 0) { const fc = 200 * Math.pow(nRatio, u); hpL.set(fc); hpR.set(fc); }
    const nl = hpL.tick(wl()) * 1.4;
    const nr = hpR.tick(wr()) * 1.4;
    const env = Math.pow(u, p.curve);
    L[i] = env * (toneL * (1 - p.noise) * 0.7 + nl * p.noise);
    R[i] = env * (toneR * (1 - p.noise) * 0.7 + nr * p.noise);
  }
  edgeFades([L, R], 0, Math.round(0.005 * sr));
  return [L, R];
}

function genWhoosh(p: ResolvedSfx, sr: number): Stereo {
  const n = Math.round(p.lengthSec * sr);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const white = noiseSource(p.seed, 1);
  const air = noiseSource(p.seed, 2);
  const bp = new Biquad('bandpass', sr, p.lowHz, 1.1);
  const bp2 = new Biquad('bandpass', sr, p.lowHz * 2, 1.6);
  const ratio = p.highHz / p.lowHz;
  const pk = p.peakAt;
  for (let i = 0; i < n; i++) {
    const u = i / Math.max(1, n - 1);
    const e = u < pk ? Math.sin((Math.PI / 2) * (u / pk)) : Math.cos((Math.PI / 2) * ((u - pk) / (1 - pk)));
    const env = e * e;
    if ((i & 15) === 0) { const fc = p.lowHz * Math.pow(ratio, env); bp.set(fc); bp2.set(Math.min(sr * 0.45, fc * 2)); }
    const x = (bp.tick(white()) * 2.2 + bp2.tick(air()) * 0.9) * Math.pow(env, 1.3);
    // Travels from one side to the other, centred on the peak (it passes the listener there).
    const side = u < pk ? -(1 - u / pk) : (u - pk) / (1 - pk);
    const pos = clamp(p.pan * Math.sign(side) * Math.pow(Math.abs(side), 0.6), -1, 1);
    const ang = ((pos + 1) * Math.PI) / 4;
    L[i] = x * Math.cos(ang);
    R[i] = x * Math.sin(ang);
  }
  return [L, R];
}

/** The impact burst (also the reverse tail's default excitation). */
function genImpact(p: ResolvedSfx, sr: number): Stereo {
  const n = Math.round(p.lengthSec * sr);
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const wa = noiseSource(p.seed, 1);
  const wb = noiseSource(p.seed, 2);
  const cutoff = 800 + p.brightness * 9000;
  const lpL = new Biquad('lowpass', sr, cutoff, 0.7);
  const lpR = new Biquad('lowpass', sr, cutoff, 0.7);
  let phase = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const attack = Math.min(1, t / 0.0005);
    const burstEnv = attack * Math.exp(-t / p.decaySec);
    const a = wa(); const b = wb();
    const nl = lpL.tick(a * 0.85 + b * 0.15) * burstEnv;
    const nr = lpR.tick(b * 0.85 + a * 0.15) * burstEnv;
    const f = 50 + 70 * Math.exp(-t / 0.02);
    phase += (2 * Math.PI * f) / sr;
    const body = Math.sin(phase) * attack * Math.exp(-t / 0.12) * p.thump;
    L[i] = nl + body;
    R[i] = nr + body;
  }
  edgeFades([L, R], 0, Math.round(0.01 * sr));
  return [L, R];
}

function genReverseTail(p: ResolvedSfx, sr: number, source?: SfxSource): Stereo {
  // Excitation: the source clip's audio (mono mix, resampled, at most 1.5 s) or a synthetic impact.
  let excitation: Float32Array;
  if (source && source.channels.length > 0 && source.channels[0].length > 0 && source.sampleRate > 0) {
    const len = source.channels[0].length;
    const mono = new Float32Array(len);
    for (const c of source.channels) for (let i = 0; i < len; i++) mono[i] += (c[i] ?? 0) / source.channels.length;
    const res = resampleLinear(mono, source.sampleRate, sr);
    excitation = res.length > Math.round(1.5 * sr) ? res.subarray(0, Math.round(1.5 * sr)) : res;
  } else {
    const hit = genImpact({ ...p, lengthSec: 0.3, decaySec: 0.04, brightness: 0.7, thump: 0.6 }, sr);
    excitation = hit[0];
  }
  const n = Math.round(p.lengthSec * sr);
  const wet = freeverb(excitation, sr, p.roomSize, p.damping, n + Math.round(0.2 * sr));
  // Trim the reverb's pre-delay (leading near-silence) so the swell ends right on the hit.
  const peak = peakOf(wet);
  const thr = peak * 1e-3;
  let start = 0;
  while (start < wet[0].length && Math.abs(wet[0][start]) <= thr && Math.abs(wet[1][start]) <= thr) start++;
  const L = new Float32Array(n);
  const R = new Float32Array(n);
  const taperStart = Math.floor(n * 0.8);
  for (let i = 0; i < n; i++) {
    // Reverse: output sample i is the (enveloped) forward tail at j = n - 1 - i.
    const j = n - 1 - i;
    let env = Math.exp(-j / sr / p.decaySec);
    if (j >= taperStart) env *= 0.5 + 0.5 * Math.cos((Math.PI * (j - taperStart)) / Math.max(1, n - taperStart));
    L[i] = (wet[0][start + j] ?? 0) * env;
    R[i] = (wet[1][start + j] ?? 0) * env;
  }
  edgeFades([L, R], Math.round(0.005 * sr), Math.round(0.002 * sr));
  return [L, R];
}

function genRoomTone(p: ResolvedSfx, sr: number): Stereo {
  const n = Math.round(p.lengthSec * sr);
  const out: Stereo = [new Float32Array(n), new Float32Array(n)];
  const rng = mulberry32((Math.imul(p.seed | 0, 0x2545f491) ^ 0x51ed27) >>> 0);
  const ph1 = rng() * Math.PI * 2;
  const ph2 = rng() * Math.PI * 2;
  for (let ch = 0; ch < 2; ch++) {
    const white = noiseSource(p.seed, 10 + ch);
    const pink = pinkSource(white);
    const brownWhite = noiseSource(p.seed, 20 + ch);
    const brown = brownSource(brownWhite);
    const lp = new Biquad('lowpass', sr, p.lowpassHz, 0.707);
    const o = out[ch];
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      const x = pink() * (1 - p.color) + brown() * p.color;
      const drift = 1 + p.movement * (0.5 * Math.sin(2 * Math.PI * 0.13 * t + ph1) + 0.5 * Math.sin(2 * Math.PI * 0.07 * t + ph2 + ch * 0.6));
      o[i] = lp.tick(x) * drift;
    }
  }
  edgeFades(out, Math.round(0.06 * sr), Math.round(0.06 * sr));
  return out;
}

/**
 * Generate a sound. Pure: the same options (and source) give the same samples. `source` is only used by
 * the reverse tail (its excitation); every other kind ignores it.
 */
export function synthesizeSfx(opts: SfxOptions, source?: SfxSource, sampleRate = SFX_SAMPLE_RATE): SfxSound {
  const p = resolveSfx(opts);
  const sr = sampleRate;
  let chs: Stereo;
  let hitSec = 0;
  switch (p.kind) {
    case 'boom': chs = genBoom(p, sr); break;
    case 'riser': chs = genRiser(p, sr); hitSec = chs[0].length / sr; break;
    case 'whoosh': chs = genWhoosh(p, sr); hitSec = (p.peakAt * (chs[0].length - 1)) / sr; break;
    case 'reverseTail': chs = genReverseTail(p, sr, source); hitSec = chs[0].length / sr; break;
    case 'impact': chs = genImpact(p, sr); break;
    case 'roomTone': chs = genRoomTone(p, sr); break;
  }
  if (p.kind === 'roomTone') {
    const rms = rmsOf(chs);
    if (rms > 0) scaleInPlace(chs, dbToLin(p.levelDb) / rms);
  } else {
    const peak = peakOf(chs);
    if (peak > 0) scaleInPlace(chs, dbToLin(p.peakDb) / peak);
  }
  return { kind: p.kind, sampleRate: sr, channels: chs, hitSec, durationSec: chs[0].length / sr, params: p };
}

/**
 * Pad the start of a sound with silence so its hit lands exactly on a frame boundary. Placing the clip at
 * `hitFrame - hitFrames` (comp frames) then puts the hit at hitFrame / fps (within half a sample).
 * Returns the padded channels, the pad in samples and the hit's frame offset from the clip start.
 */
export function alignHitToFrame(sound: SfxSound, fps: number): { channels: Stereo; padSamples: number; hitFrames: number; hitSec: number } {
  const f = fps > 0 ? fps : 30;
  const hitFrames = Math.max(0, Math.ceil(sound.hitSec * f - 1e-6));
  const padSamples = Math.max(0, Math.round((hitFrames / f - sound.hitSec) * sound.sampleRate));
  if (padSamples === 0) return { channels: sound.channels, padSamples, hitFrames, hitSec: sound.hitSec };
  const pad = (c: Float32Array) => { const o = new Float32Array(c.length + padSamples); o.set(c, padSamples); return o; };
  return { channels: [pad(sound.channels[0]), pad(sound.channels[1])], padSamples, hitFrames, hitSec: sound.hitSec + padSamples / sound.sampleRate };
}

/**
 * Where to put a clip so its hit lands on `hitFrame`: the clip's inPoint and, when the hit is closer to
 * frame 0 than the sound's lead-in, how many comp frames of the sound to skip (an audio layer's
 * startOffset, comp frames).
 */
export function placementForHit(hitFrame: number, hitFrames: number): { inPoint: number; startOffset: number } {
  const want = Math.round(hitFrame) - hitFrames;
  return want >= 0 ? { inPoint: want, startOffset: 0 } : { inPoint: 0, startOffset: -want };
}

/** A short human label, e.g. "Boom (sub)". */
export function sfxLabel(p: Pick<ResolvedSfx, 'kind' | 'preset'>): string {
  const names: Record<SfxKind, string> = { boom: 'Boom', riser: 'Riser', whoosh: 'Whoosh', reverseTail: 'Reverse Tail', impact: 'Impact', roomTone: 'Room Tone' };
  return `${names[p.kind]} (${p.preset})`;
}
