// Acceptance harness for the B91 impact finishing effects (pure): the CPU twins in
// core/effects/impactEffects.ts (shockwave, halation, upscale resample + CAS, custom split tone, spin-blur
// taps), the registry entries (frozen ids, param counts, the bulge / grain fixes), the keyframable basic
// filters + blur centre (core/animProps.ts), the video effect stack through resolveFrame + persistence, and
// the store defaults fix's data. Bundles the real TS with esbuild and asserts with node:assert. The WGSL is
// pixel-checked against these twins on a real GPU by `npm run gpu:impact-effects` (not part of npm test).
//   node scripts/verify-impact-effects.mjs   (or: npm run verify:impact-effects)

import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'impact-verify-'));
let passed = 0;
function check(name, fn) { fn(); passed++; console.log(`  ✓ ${name}`); }
const near = (a, b, eps, msg) => assert.ok(Math.abs(a - b) <= eps, `${msg ?? ''} ${a} vs ${b} (eps ${eps})`);
const nearV = (a, b, eps, msg) => a.forEach((v, i) => near(v, b[i], eps, `${msg ?? ''} [${i}]`));
const luma = (c) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

try {
  const outfile = join(tmp, 'bundle.mjs');
  await build({
    stdin: {
      contents: `
        export * from './src/core/effects/impactEffects';
        export { EFFECT_TYPE, EFFECT_DEFS, getEffectDef, getEffectDefByType } from './src/core/effects/effectRegistry';
        export { canonicalKeyframePath, animPropTarget, resolveAnimFilters, sanitizeAnimProps } from './src/core/animProps';
        export { BLURFX_MODE, packBlurFx, BLURFX_UNIFORM_FLOATS } from './src/core/effects/blurFxPack';
        export { layerEffectsRoute, parseAgentEffects } from './src/core/effects/layerEffects';
        export { buildWire } from './src/core/effects/wireEffects';
        export { resolveFrame } from './src/core/interpolation';
        export { createComposition, createVideoLayer, createImageLayer, createAdjustmentLayer, createKeyframe } from './src/core/factory';
        export { DEFAULT_BLUR } from './src/core/effectDefaults';
        export { validateComposition } from './src/project-system/services/validation';
        export { STYLIZE_PRESETS } from './src/core/effects/stylizePresets';
        export { DEFORM_PRESETS } from './src/core/effects/deformPresets';
      `,
      resolveDir: process.cwd(),
      sourcefile: 'entry.ts',
      loader: 'ts',
    },
    bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent',
  });
  if (typeof globalThis.Worker === 'undefined') {
    globalThis.Worker = class { postMessage() {} terminate() {} addEventListener() {} removeEventListener() {} set onmessage(_v) {} set onerror(_v) {} };
  }
  const R = await import(pathToFileURL(outfile).href);
  const T = R.EFFECT_TYPE;

  // ── registry ──
  check('registry: the new frozen ids (splitToneCustom 166, shockwave 316, halation 317, upscale 318) are unique and spatial / colour as designed', () => {
    assert.equal(T.splitToneCustom, 166);
    assert.equal(T.shockwave, 316);
    assert.equal(T.halation, 317);
    assert.equal(T.upscale, 318);
    const ids = Object.values(T);
    assert.equal(new Set(ids).size, ids.length, 'no frozen id reused');
    assert.equal(R.getEffectDefByType(166).klass, 'color');
    for (const t of [316, 317, 318]) assert.equal(R.getEffectDefByType(t).klass, 'spatial');
  });
  check('registry: every def with param metadata has paramCount == defaults == metadata length (<= 7); bulge is 4, film grain 3', () => {
    for (const d of R.EFFECT_DEFS) {
      assert.ok(d.paramCount <= 7, d.id);
      if (d.params) {
        assert.equal(d.params.length, d.paramCount, `${d.id} metadata`);
        assert.equal(d.defaults.length, d.paramCount, `${d.id} defaults`);
        d.params.forEach((m, i) => { if (m.color) assert.ok(i + 2 < d.paramCount, `${d.id}: colour triple fits`); });
      }
    }
    assert.equal(R.getEffectDef('bulge').paramCount, 4);
    assert.deepEqual(R.getEffectDef('bulge').defaults, [0, 0.5, 0.5, 0]);
    assert.equal(R.getEffectDef('filmGrain').paramCount, 3);
    assert.deepEqual(R.getEffectDef('filmGrain').defaults, [0, 0, 0]);
  });
  check('presets: stylize film grain and deform bulge entries were padded to the new param counts with the identity values (render unchanged)', () => {
    for (const p of R.STYLIZE_PRESETS) for (const e of p.effects) if (e.type === T.filmGrain) { assert.equal(e.params.length, 3); assert.equal(e.params[1], 0); assert.equal(e.params[2], 0); }
    const b = R.DEFORM_PRESETS.find((p) => p.name === 'bulge').effects[0];
    assert.deepEqual(b.params, [0.5, 0.5, 0.5, 0]);
  });
  check('agent effects: parseAgentEffects fills a shockwave / halation / split tone from the registry defaults', () => {
    const [sw, ha, st] = R.parseAgentEffects([{ effect: 'shockwave', params: [0.05] }, { effect: 'halation', params: [1] }, { effect: 'splitToneCustom', params: [0.5] }]);
    assert.deepEqual(sw.params, [0.05, ...R.SHOCKWAVE_DEFAULTS.slice(1)]);
    assert.deepEqual(ha.params, [1, ...R.HALATION_DEFAULTS.slice(1)]);
    assert.deepEqual(st.params, [0.5, ...R.SPLIT_TONE_DEFAULTS.slice(1)]);
    assert.equal(R.layerEffectsRoute('video'), 'direct');
    assert.equal(R.layerEffectsRoute('text'), 'wrap');
  });

  // ── shockwave ──
  check('shockwave profile: 1 at the ring centre, 0 at and beyond the edges, symmetric, zero slope at both edges (no hard cut)', () => {
    near(R.shockwaveProfile(0), 1, 1e-12);
    near(R.shockwaveProfile(1), 0, 1e-12);
    near(R.shockwaveProfile(-1.2), 0, 1e-12);
    near(R.shockwaveProfile(0.37), R.shockwaveProfile(-0.37), 1e-12);
    const slope = (x) => (R.shockwaveProfile(x + 1e-6) - R.shockwaveProfile(x - 1e-6)) / 2e-6;
    near(slope(0.999999), 0, 1e-4);
    near(slope(-0.999999), 0, 1e-4);
  });
  check('shockwave offset: inside the ring the sample is pulled toward the centre (content pushed outward), amplitude 0 + lift 0 = untouched, outside = untouched', () => {
    const p = [0.05, 0.5, 0.5, 0.25, 0.1, 0, 0];
    const o = R.shockwaveOffset([0.75, 0.5], 1, p); // r = 0.25 = the ring centre, to the right of the centre
    assert.ok(o && o.offset[0] > 0 && Math.abs(o.offset[1]) < 1e-12, 'offset points outward (+x), the sample is taken at uv - offset (toward the centre)');
    near(o.offset[0], 0.05, 1e-12, 'full amplitude at the ring centre');
    assert.equal(R.shockwaveOffset([0.75, 0.5], 1, [0, 0.5, 0.5, 0.25, 0.1, 0.3, 0]), null);
    assert.equal(R.shockwaveOffset([0.5, 0.5], 1, p), null, 'inside the hole');
    assert.equal(R.shockwaveOffset([0.95, 0.5], 1, p), null, 'beyond the ring');
  });
  check('shockwave on a non-square layer stays a circle on screen (aspect): equal display distances get equal profiles', () => {
    const aspect = 16 / 9;
    const p = [0.04, 0.5, 0.5, 0.3, 0.1, 0, 0];
    const right = R.shockwaveOffset([0.5 + 0.28 / aspect, 0.5], aspect, p);
    const down = R.shockwaveOffset([0.5, 0.5 + 0.28], aspect, p);
    near(right.profile, down.profile, 1e-12);
    near(right.offset[0] * aspect, down.offset[1], 1e-12, 'same display push');
  });
  check('shockwave pixel: chroma splits R outward-sampled more than B, lift is strongest at the leading edge and scales by alpha when premultiplied', () => {
    const sample = (u, v) => [u, v, u * 0.5, 1]; // r = u, so a pull toward the centre (smaller u) lowers r
    const p = [0.05, 0.5, 0.5, 0.25, 0.1, 0.5, 0];
    const c = R.shockwavePixel(sample, [0, 0, 0, 1], [0.75, 0.5], 1, p, false);
    const base = sample(0.75 - 0.05, 0.5);
    near(c[0], 0.75 - 0.05 * 1.5, 1e-12, 'R sampled at (1 + chroma) x offset');
    near(c[1], base[1], 1e-12);
    near(c[2], (0.75 - 0.05 * 0.5) * 0.5, 1e-12, 'B sampled at (1 - chroma) x offset');
    const lift = [0.0, 0.5, 0.5, 0.25, 0.1, 0, 0.6];
    const front = R.shockwavePixel(sample, [0, 0, 0, 1], [0.8, 0.5], 1, lift, false);
    const back = R.shockwavePixel(sample, [0, 0, 0, 1], [0.7, 0.5], 1, lift, false);
    assert.ok(front[1] - sample(0.8, 0.5)[1] > back[1] - sample(0.7, 0.5)[1] + 0.05, 'the front (outer edge) lifts more than the back');
    const half = (u, v) => [0.2 * 0.5, 0.2 * 0.5, 0.2 * 0.5, 0.5];
    const pm = R.shockwavePixel(half, [0, 0, 0, 0], [0.75, 0.5], 1, lift, true);
    near(pm[0] - 0.1, 0.6 * 1 * 0.5 * 0.5, 1e-9, 'premultiplied lift x alpha (prof 1, smoothstep(0) = 0.5)');
  });
  check('shockwaveParamsPx: px -> UV / layer heights (centre, radius, width, amplitude)', () => {
    const p = R.shockwaveParamsPx({ amplitudePx: 54, centrePx: [540, 960], radiusPx: 480, widthPx: 96, chroma: 0.4, lift: 0.2 }, 1080, 1920);
    nearV(p, [54 / 1920, 0.5, 0.5, 0.25, 0.05, 0.4, 0.2], 1e-12);
  });

  // ── halation ──
  const W = 64, H = 64;
  const img = (fn) => { const d = new Uint8ClampedArray(W * H * 4); for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) { const c = fn(x, y); d.set(c.map((v) => Math.round(v * 255)), (y * W + x) * 4); } return d; };
  const dot = img((x, y) => (Math.hypot(x + 0.5 - 32, y + 0.5 - 32) < 3 ? [1, 1, 1, 1] : [0, 0, 0, 1]));
  const dotS = R.bilinearSampler(R.rgba8Loader(dot, W, H), W, H);
  const texel = [1 / W, 1 / H];
  const uvAt = (x, y) => [(x + 0.5) / W, (y + 0.5) / H];
  const HP = [1, 0.5, 12, 1, 0.29, 0.1];
  check('halation: a white dot on black bleeds a tinted halo within the radius, nothing beyond it; dark frames get nothing', () => {
    const near1 = R.halationPixel(dotS, [0, 0, 0, 1], uvAt(38, 32), texel, HP, false);
    const far = R.halationPixel(dotS, [0, 0, 0, 1], uvAt(52, 32), texel, HP, false);
    assert.ok(near1[0] > 0.02, `halo next to the dot (${near1[0]})`);
    near(near1[1] / near1[0], 0.29, 1e-9, 'added colour follows the tint');
    near(far[0], 0, 1e-12, 'beyond radius + dot size: no halo');
    const dark = R.bilinearSampler(R.rgba8Loader(img(() => [0.4, 0.4, 0.4, 1]), W, H), W, H);
    near(R.halationStrength(dark, uvAt(10, 10), texel, HP, false), 0, 1e-12, 'below the threshold: no halo');
  });
  check('halation: amount 0 is identity; a straight half-transparent texture and its premultiplied twin give the same halo (within the bilinear-edge difference)', () => {
    assert.deepEqual(R.halationPixel(dotS, [0.3, 0.2, 0.1, 1], uvAt(38, 32), texel, [0, 0.5, 12, 1, 0.3, 0.1], false), [0.3, 0.2, 0.1, 1]);
    const straight = img((x, y) => (Math.hypot(x + 0.5 - 32, y + 0.5 - 32) < 4 ? [1, 1, 1, 0.5] : [0, 0, 0, 0]));
    const premul = img((x, y) => (Math.hypot(x + 0.5 - 32, y + 0.5 - 32) < 4 ? [0.5, 0.5, 0.5, 0.5] : [0, 0, 0, 0]));
    const hs = R.halationStrength(R.bilinearSampler(R.rgba8Loader(straight, W, H), W, H), uvAt(37, 32), texel, [1, 0.2, 10, 1, 1, 1], false);
    const hp = R.halationStrength(R.bilinearSampler(R.rgba8Loader(premul, W, H), W, H), uvAt(37, 32), texel, [1, 0.2, 10, 1, 1, 1], true);
    assert.ok(hs > 0.01);
    // Equal at texel centres; at the disc edge bilinear(straight) x alpha is quadratic vs linear premultiplied.
    near(hs, hp, 0.08 * hp, 'straight luma x alpha ~ premultiplied luma');
  });

  // ── upscale ──
  check('upscale kernels: Catmull-Rom and Lanczos-2 are interpolating (1 at 0, 0 at +-1, +-2) and Catmull-Rom is a partition of unity', () => {
    for (const lz of [false, true]) {
      near(R.upscaleKernel(0, lz), 1, 1e-12);
      near(R.upscaleKernel(1, lz), 0, 1e-12);
      near(R.upscaleKernel(-2, lz), 0, 1e-12);
    }
    for (const f of [0, 0.13, 0.5, 0.77]) near([0, 1, 2, 3].reduce((s, i) => s + R.upscaleKernel(f - (i - 1), false), 0), 1, 1e-12, `f ${f}`);
  });
  const N = 8;
  const small = new Uint8ClampedArray(N * N * 4);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) { const i = (y * N + x) * 4; small[i] = (x * 37 + y * 11) % 256; small[i + 1] = (x * 13 + y * 53) % 256; small[i + 2] = x < 4 ? 30 : 220; small[i + 3] = 255; }
  const load = R.rgba8Loader(small, N, N);
  check('upscale (sharpen 0): sampled exactly at a texel centre it returns that texel (both kernels)', () => {
    for (const lz of [0, 1]) {
      const got = R.upscalePixel(load, N, N, [(3 + 0.5) / N, (5 + 0.5) / N], [0, lz], false);
      nearV(got, load(3, 5), 1e-9, `kernel ${lz}`);
    }
  });
  check('upscale: a flat image stays flat at any sharpen (CAS is identity on flat areas, weights normalise)', () => {
    const flat = R.rgba8Loader(new Uint8ClampedArray(N * N * 4).fill(0).map((_, i) => (i % 4 === 3 ? 255 : 120)), N, N);
    for (const sh of [0, 0.5, 1]) nearV(R.upscalePixel(flat, N, N, [0.43, 0.61], [sh, 0], false), [120 / 255, 120 / 255, 120 / 255, 1], 1e-9, `sharpen ${sh}`);
  });
  check('upscale: sharpen steepens an edge (bigger contrast across it than plain bicubic), stays in 0..1', () => {
    const edge = R.rgba8Loader(new Uint8ClampedArray(N * N * 4).map((_, i) => (i % 4 === 3 ? 255 : ((i / 4) % N) < 4 ? 60 : 190)), N, N);
    const at = (u, sh) => R.upscalePixel(edge, N, N, [u, 0.5], [sh, 0], false)[0];
    const plain = at(4.5 / N, 0) - at(3.5 / N, 0);
    const sharp = at(4.5 / N, 1) - at(3.5 / N, 1);
    assert.ok(sharp > plain + 0.01, `sharpened step ${sharp} vs ${plain}`);
    for (let u = 0.05; u < 1; u += 0.05) { const v = at(u, 1); assert.ok(v >= 0 && v <= 1, `in range at ${u}`); }
  });
  check('upscale: filters premultiplied, so an opaque red texel next to transparent green does not fringe (colour stays red, alpha ramps)', () => {
    const d = new Uint8ClampedArray(N * N * 4);
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) d.set(x < 4 ? [255, 0, 0, 255] : [0, 255, 0, 0], (y * N + x) * 4);
    const got = R.upscalePixel(R.rgba8Loader(d, N, N), N, N, [4.0 / N, 0.5], [0, 0], false);
    assert.ok(got[3] > 0.2 && got[3] < 0.8, `alpha ramps (${got[3]})`);
    near(got[1], 0, 1e-9, 'no green leak');
    near(got[0], 1, 1e-6, 'straight red');
  });

  // ── split tone ──
  const ST = [1, 0x14 / 255, 0x17 / 255, 0x1f / 255, 1, 0xb8 / 255, 0];
  check('split tone: a pixel at the shadow / highlight colour luma becomes exactly that colour (navy #14171F, amber #FFB800)', () => {
    const sh = [ST[1], ST[2], ST[3]], hi = [ST[4], ST[5], ST[6]];
    const ls = luma(sh), lh = luma(hi);
    nearV(R.splitToneCustom([ls, ls, ls], ST), sh, 1e-9);
    nearV(R.splitToneCustom([lh, lh, lh], ST), hi, 1e-9);
  });
  check('split tone: every pixel keeps its luma (where nothing clips), amount mixes linearly, amount 0 = identity', () => {
    for (const c of [[0.2, 0.3, 0.25], [0.5, 0.45, 0.4], [0.35, 0.36, 0.3], [0.6, 0.55, 0.7]]) {
      const out = R.splitToneCustom(c, ST);
      if (out.every((v) => v > 1e-6 && v < 1 - 1e-6)) near(luma(out), luma(c), 1e-9, `luma of ${c}`);
      const halfAmt = R.splitToneCustom(c, [0.5, ...ST.slice(1)]);
      nearV(halfAmt, c.map((v, i) => v + (out[i] - v) * 0.5), 1e-9);
    }
    assert.deepEqual(R.splitToneCustom([0.3, 0.4, 0.5], [0, ...ST.slice(1)]), [0.3, 0.4, 0.5]);
  });
  check('split tone: a black shadow colour leaves shadows neutral; two colours of equal luma still blend smoothly (0.2 minimum spread, no NaN)', () => {
    // Deep shadows sit at the dark end of the crossover (t ~ 0), so they take the neutral ratio of a black colour.
    const out = R.splitToneCustom([0.02, 0.02, 0.02], [1, 0, 0, 0, 1, 0.72, 0]);
    nearV(out, [0.02, 0.02, 0.02], 1e-3);
    const same = [1, 0.5, 0.5, 0.5, 0.5, 0.5, 0.5];
    const v = R.splitToneCustom([0.45, 0.5, 0.55], same);
    assert.ok(v.every(Number.isFinite));
  });
  check('hexToRgb01: #RRGGBB, RRGGBB and #RGB; garbage -> null', () => {
    nearV(R.hexToRgb01('#14171F'), [20 / 255, 23 / 255, 31 / 255], 1e-12);
    nearV(R.hexToRgb01('ffb800'), [1, 184 / 255, 0], 1e-12);
    nearV(R.hexToRgb01('#fa0'), [1, 170 / 255, 0], 1e-12);
    assert.equal(R.hexToRgb01('navy'), null);
  });

  // ── spin blur ──
  check('spin blur taps: 65 points on the circle through the pixel around the centre, spanning the arc symmetrically; arc 0 = the pixel', () => {
    const pts = R.spinBlurPoints([300, 100], [200, 100], 40);
    assert.equal(pts.length, 2 * R.SPIN_BLUR_TAPS + 1);
    for (const q of pts) near(Math.hypot(q[0] - 200, q[1] - 100), 100, 1e-9);
    const ang = (q) => Math.atan2(q[1] - 100, q[0] - 200) * 180 / Math.PI;
    near(ang(pts[0]), -20, 1e-9);
    near(ang(pts[pts.length - 1]), 20, 1e-9);
    assert.deepEqual(R.spinBlurPoints([5, 6], [0, 0], 0), [[5, 6]]);
    assert.equal(R.BLURFX_MODE.spin, 4);
    const out = new Float32Array(R.BLURFX_UNIFORM_FLOATS);
    R.packBlurFx(out, 0, { type: 'spin', radius: 0, angle: 0, centerX: 0.3, centerY: 0.7, strength: 25, passes: 1 }, 100, 50);
    assert.equal(out[7], 4); near(out[6], 25, 1e-6); near(out[8], 0.3, 1e-6); near(out[9], 0.7, 1e-6);
    const w = R.buildWire('spinBlur', 30);
    assert.equal(w.value.type, 'spin'); assert.equal(w.value.strength, 30);
  });

  // ── animProps: keyframable filters + blur centre ──
  check('keyframable filters + blur centre: friendly paths canonicalize, unkeyed filters return the same object, keyed ones evaluate, save / load keeps them', () => {
    assert.equal(R.canonicalKeyframePath('filters.exposure'), 'animProps.filterExposure');
    assert.equal(R.canonicalKeyframePath('filters.gamma'), 'animProps.filterGamma');
    assert.equal(R.canonicalKeyframePath('blur.centerX'), 'animProps.blurCenterX');
    assert.equal(R.animPropTarget('animProps.filterSaturation').kind, 'number');
    const base = { brightness: 0, contrast: 0, saturation: 0, exposure: 0, gamma: 1 };
    assert.equal(R.resolveAnimFilters(base, undefined, 5), base);
    assert.equal(R.resolveAnimFilters(base, { filterExposure: { id: 'x', name: 'e', valueType: 'number', defaultValue: 0, keyframes: [] } }, 5), base);
    const kf = (frame, value) => ({ frame, value, interpolation: 'linear', handleIn: [0, 0], handleOut: [0, 0] });
    const anim = { filterExposure: { id: 'e', name: 'Exposure', valueType: 'number', defaultValue: 0, keyframes: [kf(0, 0), kf(10, 2)] } };
    const f5 = R.resolveAnimFilters(base, anim, 5);
    near(f5.exposure, 1, 1e-12);
    assert.equal(f5.gamma, 1);
    const back = R.sanitizeAnimProps(JSON.parse(JSON.stringify({ ...anim, blurCenterX: { id: 'b', name: 'c', valueType: 'number', defaultValue: 0.5, keyframes: [kf(0, 0.2)] } })));
    assert.equal(back.filterExposure.keyframes.length, 2);
    assert.equal(back.blurCenterX.keyframes[0].value, 0.2);
  });

  // ── resolve + persistence ──
  const comp = (layers) => { const c = R.createComposition('t', { width: 320, height: 180, frameRate: 30, durationFrames: 60, backgroundColor: [0, 0, 0, 1] }); c.layers = layers; return c; };
  const kf = (frame, value) => ({ frame, value, interpolation: 'linear', handleIn: [0, 0], handleOut: [0, 0] });
  check('video: without effects / filters it resolves exactly as before (no fields); with them, video.effects (keyed params at the frame) + video.filters; the frame-mix overlay carries them too', () => {
    const plain = R.createVideoLayer('v', 160, 90, 'vid', 160, 90, 2, 30, 60);
    const r0 = R.resolveFrame(comp([plain]), 3).layers.find((l) => l.id === plain.id);
    assert.equal('effects' in r0.video, false);
    assert.equal('filters' in r0.video, false);
    const v = R.createVideoLayer('v', 160, 90, 'vid', 160, 90, 2, 30, 60);
    v.effects = [{ type: T.shockwave, enabled: true, params: [0.05, 0.5, 0.5, 0.2, 0.1, 0.3, 0] }];
    v.filters = { exposure: 0.5 };
    v.animProps = { effectParams: { [`${T.shockwave}_3`]: { id: 'r', name: 'r', valueType: 'number', defaultValue: 0, keyframes: [kf(0, 0), kf(10, 1)] } }, filterContrast: { id: 'c', name: 'c', valueType: 'number', defaultValue: 0, keyframes: [kf(0, 0), kf(10, 0.4)] } };
    v.video.playbackRate = 0.5; v.video.frameBlend = true;
    const res = R.resolveFrame(comp([v]), 3).layers.filter((l) => l.layerType === 'video');
    assert.equal(res.length, 2, 'frame-mix overlay present at a half-rate frame');
    for (const r of res) {
      near(r.video.effects[0].params[3], 0.3, 1e-9, 'keyed radius at frame 3');
      near(r.video.filters.exposure, 0.5, 1e-12);
      near(r.video.filters.contrast, 0.12, 1e-9, 'keyed contrast');
      assert.equal(r.video.filters.gamma, 1);
    }
    v.effectsEnabled = false;
    const off = R.resolveFrame(comp([v]), 3).layers.find((l) => l.id === v.id);
    assert.equal('effects' in off.video, false, 'the master switch drops the stack');
  });
  check('image + adjustment: keyed filters reach the resolved filters; a keyed blur centre moves between frames', () => {
    const im = R.createImageLayer('i', 160, 90, 'img', 100, 100, 'png', 0, 60);
    im.animProps = { filterExposure: { id: 'e', name: 'e', valueType: 'number', defaultValue: 0, keyframes: [kf(0, 0), kf(10, 1)] }, blurCenterX: { id: 'b', name: 'b', valueType: 'number', defaultValue: 0.5, keyframes: [kf(0, 0.2), kf(10, 0.8)] } };
    im.blur = { ...R.DEFAULT_BLUR, enabled: true, type: 'spin', strength: 20 };
    const a = R.createAdjustmentLayer('adj', 60);
    a.effects = [{ type: T.halation, enabled: true, params: [1, 0.6, 10, 1, 0.3, 0.1] }];
    a.animProps = { filterSaturation: { id: 's', name: 's', valueType: 'number', defaultValue: 0, keyframes: [kf(0, 0), kf(10, -1)] } };
    const r = R.resolveFrame(comp([im, a]), 5).layers;
    const ri = r.find((l) => l.id === im.id), ra = r.find((l) => l.id === a.id);
    near(ri.image.filters.exposure, 0.5, 1e-12);
    near(ri.blur.centerX, 0.5, 1e-12);
    assert.equal(ri.blur.type, 'spin');
    near(ra.adjustment.filters.saturation, -0.5, 1e-12);
    assert.equal(ra.adjustment.noOp, false, 'the image below is covered, the halation does work');
  });
  check('persistence: a video layer keeps its effects + filters + keyed filter overrides through validateComposition', () => {
    const v = R.createVideoLayer('v', 160, 90, 'vid', 160, 90, 2, 30, 60);
    v.effects = [{ type: T.upscale, enabled: true, params: [0.6, 1] }];
    v.filters = { gamma: 1.2, saturation: 0.1 };
    v.animProps = { filterExposure: { id: 'e', name: 'e', valueType: 'number', defaultValue: 0, keyframes: [kf(0, 0), kf(4, 1)] } };
    const back = R.validateComposition(JSON.parse(JSON.stringify(comp([v])))).layers.find((l) => l.id === v.id);
    assert.deepEqual(back.effects, v.effects);
    assert.deepEqual(back.filters, { brightness: 0, contrast: 0, saturation: 0.1, exposure: 0, gamma: 1.2 });
    assert.equal(back.animProps.filterExposure.keyframes.length, 2);
  });

  console.log(`\n✓ all ${passed} impact-effects checks passed`);
} catch (err) {
  console.error('\n✖ verify:impact-effects failed:', err && err.stack ? err.stack : err);
  process.exitCode = 1;
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
