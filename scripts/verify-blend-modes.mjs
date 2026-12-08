// Acceptance harness for the blend-mode reference math (B11c, pure). Bundles core/effects/blendModes.ts
// and asserts with node:assert against known W3C values. This is the spec the renderer's WGSL mirrors;
// the content-layer GPU wiring (pipeline variants / scene composite) is browser-gated (B11c-gpu).
//   node scripts/verify-blend-modes.mjs   (or: npm run verify:blend-modes)

import { build } from 'esbuild';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const tmp = mkdtempSync(join(tmpdir(), 'blend-verify-'));
let passed = 0;
function check(name, fn) { fn(); passed++; console.log(`  ✓ ${name}`); }
const near = (a, b, tol = 1e-6) => Math.abs(a - b) <= tol;

try {
  const outfile = join(tmp, 'blendModes.mjs');
  await build({ entryPoints: ['src/core/effects/blendModes.ts'], bundle: true, format: 'esm', platform: 'node', outfile, logLevel: 'silent' });
  const M = await import(pathToFileURL(outfile).href);
  const { blendChannel, blendRGB, BLEND_MODES, BLEND_MODE_META, isHardwareBlend } = M;
  const bc = blendChannel;

  check('normal = source (identity over backdrop)', () => {
    assert.ok(near(bc(0.3, 0.7, 'normal'), 0.7));
    assert.ok(near(bc(0.0, 1.0, 'normal'), 1.0));
  });

  check('multiply / screen are complementary and match known values', () => {
    assert.ok(near(bc(0.5, 0.5, 'multiply'), 0.25));
    assert.ok(near(bc(0.5, 0.5, 'screen'), 0.75));
    // screen(a,b) = 1 - (1-a)(1-b); multiply(a,b)=a*b
    assert.ok(near(bc(0.2, 0.8, 'screen'), 1 - 0.8 * 0.2));
    assert.ok(near(bc(1, 0.4, 'multiply'), 0.4));
    assert.ok(near(bc(0, 0.4, 'screen'), 0.4));
  });

  check('darken / lighten pick min / max', () => {
    assert.ok(near(bc(0.3, 0.7, 'darken'), 0.3));
    assert.ok(near(bc(0.3, 0.7, 'lighten'), 0.7));
  });

  check('overlay = hardLight with args swapped; both match the piecewise form', () => {
    // backdrop 0.25, source 0.6 -> overlay uses hardLight(0.6, 0.25): 0.25<=0.5 -> 2*0.6*0.25 = 0.3
    assert.ok(near(bc(0.25, 0.6, 'overlay'), 0.3));
    // hardLight(0.25, 0.6): 0.6>0.5 -> 1 - 2*(1-0.25)*(1-0.6) = 1 - 2*0.75*0.4 = 0.4
    assert.ok(near(bc(0.25, 0.6, 'hardLight'), 0.4));
    // overlay(cb,cs) == hardLight(cs,cb)
    assert.ok(near(bc(0.7, 0.2, 'overlay'), bc(0.2, 0.7, 'hardLight')));
  });

  check('difference / exclusion', () => {
    assert.ok(near(bc(0.8, 0.3, 'difference'), 0.5));
    assert.ok(near(bc(0.5, 0.5, 'exclusion'), 0.5)); // 0.5+0.5-2*0.25 = 0.5
    assert.ok(near(bc(1, 1, 'difference'), 0));
  });

  check('colorDodge / colorBurn edge cases clamp correctly', () => {
    assert.ok(near(bc(0.5, 1, 'colorDodge'), 1));   // source 1 -> full dodge
    assert.ok(near(bc(0, 0.9, 'colorDodge'), 0));    // backdrop 0 -> 0
    assert.ok(near(bc(0.5, 0, 'colorBurn'), 0));      // source 0 -> 0
    assert.ok(near(bc(1, 0.5, 'colorBurn'), 1));      // backdrop 1 -> 1
    assert.ok(near(bc(0.5, 0.5, 'colorDodge'), 1));   // 0.5/(1-0.5)=1
  });

  check('add is linear dodge, clamped to 1', () => {
    assert.ok(near(bc(0.6, 0.6, 'add'), 1));
    assert.ok(near(bc(0.3, 0.4, 'add'), 0.7));
  });

  check('softLight is continuous at cs=0.5 (equals backdrop)', () => {
    assert.ok(near(bc(0.4, 0.5, 'softLight'), 0.4, 1e-9));
    assert.ok(near(bc(0.9, 0.5, 'softLight'), 0.9, 1e-9));
  });

  check('every channel result stays within [0,1] over a grid', () => {
    for (const mode of BLEND_MODES) {
      for (let cb = 0; cb <= 1.0001; cb += 0.1) {
        for (let cs = 0; cs <= 1.0001; cs += 0.1) {
          const v = bc(cb, cs, mode);
          assert.ok(v >= -1e-9 && v <= 1 + 1e-9, `${mode}(${cb.toFixed(1)},${cs.toFixed(1)})=${v}`);
        }
      }
    }
  });

  check('blendRGB applies per channel', () => {
    const out = blendRGB([0.2, 0.5, 0.8], [0.5, 0.5, 0.5], 'multiply');
    assert.ok(near(out[0], 0.1) && near(out[1], 0.25) && near(out[2], 0.4));
  });

  check('metadata: hardware set is exactly normal/darken/multiply/lighten/screen/add', () => {
    const hw = BLEND_MODES.filter((m) => isHardwareBlend(m)).sort();
    assert.deepEqual(hw, ['add', 'darken', 'lighten', 'multiply', 'normal', 'screen'].sort());
    assert.equal(isHardwareBlend('overlay'), false);
    assert.equal(isHardwareBlend('softLight'), false);
    // every mode in the union has a label + meta
    for (const m of BLEND_MODES) assert.ok(BLEND_MODE_META[m] && BLEND_MODE_META[m].label.length > 0, `meta for ${m}`);
    assert.equal(BLEND_MODES.length, 13);
  });

  // ── B90: content-layer blend steps (the GPU blend states) + their CPU twin vs the W3C formula ──
  const { layerBlendKey, isLayerBlendRendered, LAYER_BLEND_KEYS, LAYER_BLEND_STEPS, compositeLayerBlend, compositeW3C, compositeOver, applyBlendStep } = M;
  // A grid of premultiplied pixels: straight colour x alpha (premultiplied stays <= alpha).
  const grid = [];
  for (const a of [0, 0.2, 0.5, 0.8, 1]) for (const r of [0, 0.3, 0.7, 1]) for (const g of [0.1, 0.6]) grid.push([r * a, g * a, (1 - r) * a, a]);
  const maxDiff = (p, q) => Math.max(...p.map((v, i) => Math.abs(v - q[i])));

  check('B90 routing: add / screen / multiply render; normal is the existing path; the rest draw as Normal', () => {
    assert.deepEqual([...LAYER_BLEND_KEYS], ['add', 'screen', 'multiply']);
    for (const m of BLEND_MODES) {
      const k = layerBlendKey(m);
      assert.equal(k, ['add', 'screen', 'multiply'].includes(m) ? m : null, m);
      assert.equal(isLayerBlendRendered(m), m === 'normal' || k !== null, m);
    }
    assert.equal(layerBlendKey(undefined), null);
    assert.equal(layerBlendKey('bogus'), null);
    // Every routed mode is one the B11c table calls hardware-blendable.
    for (const k of LAYER_BLEND_KEYS) assert.equal(isHardwareBlend(k), true, k);
  });

  check('B90 steps: factors are valid WebGPU blend factors; the last step writes source-over alpha', () => {
    const valid = new Set(['zero', 'one', 'dst', 'one-minus-dst', 'one-minus-dst-alpha', 'one-minus-src-alpha']);
    for (const k of LAYER_BLEND_KEYS) {
      const steps = LAYER_BLEND_STEPS[k];
      assert.ok(steps.length >= 1 && steps.length <= 2, k);
      for (const s of steps) for (const comp of [s.color, s.alpha]) { assert.ok(valid.has(comp.srcFactor), comp.srcFactor); assert.ok(valid.has(comp.dstFactor), comp.dstFactor); }
      assert.deepEqual(steps.at(-1).alpha, { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }, k);
    }
  });

  check('B90 twin: screen and multiply equal the W3C composite for EVERY source / backdrop alpha', () => {
    for (const k of ['screen', 'multiply']) {
      let worst = 0;
      for (const dst of grid) for (const src of grid) worst = Math.max(worst, maxDiff(compositeLayerBlend(dst, src, k), compositeW3C(dst, src, k)));
      assert.ok(worst < 1e-9, `${k}: max diff ${worst}`);
    }
  });

  check('B90 twin: add = linear dodge min(1, cs + cb); equals W3C when the sum does not clip and at full opacity', () => {
    let checked = 0;
    for (const dst of grid) for (const src of grid) {
      const got = compositeLayerBlend(dst, src, 'add');
      for (let c = 0; c < 3; c++) assert.ok(near(got[c], Math.min(1, src[c] + dst[c])), `add channel ${c}`);
      assert.ok(near(got[3], src[3] + dst[3] * (1 - src[3])), 'add alpha = source-over alpha');
      const unclipped = [0, 1, 2].every((c) => src[c] + dst[c] <= 1 && (src[3] === 0 || dst[3] === 0 || src[c] / src[3] + dst[c] / dst[3] <= 1));
      const opaque = src[3] === 1 && dst[3] === 1;
      if (unclipped || opaque) { assert.ok(maxDiff(got, compositeW3C(dst, src, 'add')) < 1e-9, `add vs W3C at ${src} over ${dst}`); checked++; }
    }
    assert.ok(checked > 200, `covered ${checked} cases`);
    // The documented difference: a half-transparent pixel that clips is brighter than W3C.
    const dst = [0.9, 0.9, 0.9, 1], src = [0.4, 0.4, 0.4, 0.5];
    assert.ok(compositeLayerBlend(dst, src, 'add')[0] > compositeW3C(dst, src, 'add')[0]);
  });

  check('B90 twin: a transparent source pixel leaves the backdrop untouched in every mode', () => {
    for (const k of LAYER_BLEND_KEYS) for (const dst of grid) assert.ok(maxDiff(compositeLayerBlend(dst, [0, 0, 0, 0], k), dst) < 1e-12, k);
  });

  check('B90 twin: over a fully transparent backdrop every mode shows the source as Normal would (W3C)', () => {
    for (const k of LAYER_BLEND_KEYS) for (const src of grid) assert.ok(maxDiff(compositeLayerBlend([0, 0, 0, 0], src, k), src) < 1e-12, k);
  });

  check('B90 twin: known values on an opaque grey backdrop (multiply darkens, screen / add lighten)', () => {
    const dst = [0.5, 0.5, 0.5, 1], src = [0.5, 0.5, 0.5, 1];
    assert.ok(near(compositeLayerBlend(dst, src, 'multiply')[0], 0.25));
    assert.ok(near(compositeLayerBlend(dst, src, 'screen')[0], 0.75));
    assert.ok(near(compositeLayerBlend(dst, src, 'add')[0], 1));
    // 50% opacity white source (premultiplied 0.5): screen 0.5 + 0.5 - 0.25 = 0.75; multiply = 0.5 * (1 - 0.5 + 0.5) = 0.5
    const half = [0.5, 0.5, 0.5, 0.5];
    assert.ok(near(compositeLayerBlend(dst, half, 'screen')[0], 0.75));
    assert.ok(near(compositeLayerBlend(dst, half, 'multiply')[0], 0.5));
    assert.ok(near(compositeOver(dst, half)[0], 0.75));
  });

  check('B90 twin: each step clamps like a unorm target', () => {
    const s = applyBlendStep(LAYER_BLEND_STEPS.add[0], [0.9, 0.9, 0.9, 1], [0.8, 0.8, 0.8, 1]);
    assert.deepEqual(s, [1, 1, 1, 1]);
  });

  console.log(`\n✓ all ${passed} checks passed`);
} catch (err) {
  console.error('\n✖ blend-modes harness failed:', err && err.stack ? err.stack : err);
  process.exitCode = 1;
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
