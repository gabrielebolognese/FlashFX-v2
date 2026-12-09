# Impact toolkit

The reusable features built for the Impact track (B90-B101 in [`AE-FEATURE-BATCHES.md`](./AE-FEATURE-BATCHES.md)):
what each one is, where it lives in the app, how an agent drives it (`window.__ffxAgent.run` / the MCP
`run_action` tool) and its limits. Each batch adds its section here. Everything is general purpose (the
same tools serve the 10 s impact video and the later trailer), renders identically in preview,
`render_frame` and `export_mp4`, and persists through save / load and the `.ffx` round trip.

## Blend modes: Add / Screen / Multiply (B90)

**What.** A layer composites onto what is below it in **Add** (linear dodge: fire, sparks, muzzle flashes,
flares and light leaks shot on black), **Screen** (a softer lighten that never clips: haze, glow plates,
smoke) or **Multiply** (darken: shadows, grime, paper, vignettes; white disappears) instead of Normal.
The blend applies to the whole layer: a particle layer blends as one canvas (its particles first mix among
themselves with the emitter's own blend), a precomp blends as one image, a pen path's stroke and fill and a
text layer's per-glyph stamps are flattened first and blended once (an overlap is never counted twice).

**Where.** Inspector > Layer section > **Blend** dropdown, on shape, pen path, text, image, video, particle,
precomp, generative pattern, lottie and field-sampled layers. The modes that do not render yet show a
"Draws as Normal for now" hint under the dropdown.

**Agent.** `editor.setBlendMode { layerId, mode }`, one undo step. `mode` is one of `normal`, `add`,
`screen`, `multiply` (rendered) or `darken`, `lighten`, `colorBurn`, `colorDodge`, `overlay`, `softLight`,
`hardLight`, `difference`, `exclusion` (stored, drawn as Normal). Unknown modes are rejected by the runtime
with a hint; audio / camera / group / cloner / adjustment layers are ignored (no pixels of their own; a
cloner's copies use the SOURCE layer's mode). Feature id `effects.blend-modes`. Recipe `light-flash`
(`mcp/recipes/light-flash.json`): a full-frame warm plate in Add or Screen that hits and decays.

**Exact maths** (`src/core/effects/blendModes.ts`, CPU twin `compositeLayerBlend`):
- Screen = `below + layer - below x layer` and Multiply = `below x layer` follow the W3C compositing
  formula exactly, at any opacity / anti-aliased edge, also over a transparent backdrop (inside a precomp a
  blended layer over nothing looks Normal, as in After Effects).
- Add = `min(1, below + layer x alpha)`: equal to W3C at full opacity and wherever the sum does not clip;
  where a semi-transparent pixel clips it is slightly brighter than W3C (the usual real-time Add; the
  generative-pattern layers always worked this way).

**With effects.** Motion blur, layer Blur and track mattes blend the finished (blurred / matted) layer. A
drop shadow composites Normal under the blended object; the layer Glow composites as before on top (the
image glow is additive anyway).

**Limits.**
- Darken, Lighten, Color Burn / Dodge, Overlay, Soft / Hard Light, Difference, Exclusion still draw as
  Normal (B11c-gpu: they need the backdrop in the shader; Lighten / Darken have no exact blend-state form
  at partial opacity).
- Blend mode on an adjustment layer is ignored (it applies its effects to everything below).
- Frame-blended (frame-mix) video in a blend mode splits the crossfade opacity between the two frames:
  exact for Add, close for Screen / Multiply.
- A blended pen path or a text layer with per-glyph stamps (animators, mixed styles) costs one extra
  offscreen pass; every other blended layer draws directly (no extra pass) unless it has effects.

**How it renders.** Each content pipeline gets lazily built variants with the mode's GPU blend state(s)
(multiply is two blend steps over the same geometry), using a premultiplied-output twin of the same
shader (`src/engine/layerBlend.ts`); the motion-blur / layer-over / track-matte composites get the same
variants. Normal layers keep the original pipelines: frames without a blended layer are byte-identical to
before and compile nothing new. Proven by `npm run verify:blend-modes` (twin == W3C) and
`npm run gpu:blend` (62 headless WebGPU checks: every mode x layer class == the twin, the multipass path,
Normal byte-identical to the pre-batch renderer, the Inspector + agent action).

## Finishing effects: video effect stack, shockwave, halation, upscale, spin blur, grain v2, split tone (B91)

**What.** The finishing tools for footage and CG:
- **Effects on video.** A video layer takes the effect stack and the basic filters directly (grade, sharpen,
  key, warp the footage), no precomp wrap. Footage without effects draws exactly as before.
- **Shockwave** (effect 316): an expanding ring that pushes the image outward (negative amplitude pulls it in),
  splits R / B along the push and can brighten its leading edge. Smooth by construction: the ring profile
  `(1 - x^2)^2` has zero slope at both edges, so it never hard-cuts.
- **Halation** (317): highlights above a threshold bleed a tinted glow (default red-orange #FF4A1A) over a
  radius, added on top: the film halo around bright edges.
- **Upscale** (318): for low-res footage scaled up (480p shown at 1080p): the bilinear sample is replaced by a
  4x4 Catmull-Rom (or Lanczos-2) reconstruction of contrast-adaptive-sharpened texels, filtered premultiplied
  (no fringes at transparent edges).
- **Custom split tone** (166): a luminance-preserving gradient map through any shadow and highlight colour
  (e.g. navy #14171F shadows, amber #FFB800 highlights), mixed with the original by amount.
- **Film grain v2** (155): + grain size (px; 0 = the original fine grain) and colour (0 = mono). Old
  one-param grain renders unchanged.
- **Spin blur**: a layer Blur type that averages along an arc around the blur centre (rotational), next to
  Radial (the zoom blur). The blur centre (radial and spin) is keyframable.
- **Keyframable basic filters**: brightness / contrast / saturation / exposure / gamma on image, video and
  adjustment layers (flash frames, exposure punches).

**Where.** Select a video / image / adjustment layer > Inspector > **Filters**: Distortion > Shockwave,
Glow & Lighting > Halation, Sharpen > Upscale (Bicubic + Sharpen), Color Stylization > Split Tone (custom
colours), Noise > Film Grain, Blur > Spin Blur. The slider sets the first param; **Applied Effects > sliders
icon** edits every param (colour pickers for the split-tone colours and the halation tint). Effects tab >
Blur > **Spin** (Arc, Center X / Y). Keyframes: the timeline / `editor.setKeyframes`.

**Agent.**
- `agent.shockwave { layerId, options: { startFrame, durationFrames, centre?, radius?, width?, amplitude?,
  chroma?, lift?, ease?, fade? } }`, one undo step. Lengths and the centre in comp px (on an image / video /
  precomp layer the centre is converted to the layer at startFrame). The radius is keyed from `-width` (the
  ring hidden inside the centre: no pop) to `radius` on `ease` (default `cubicOut`); amplitude and lift fade to
  0 by the end unless `fade: false`. Returns `{ layerId, effectType: 316, params, keyPaths, box, endFrame }`.
  Best on an adjustment layer above the shot (`editor.addAdjustmentLayer`): it warps everything below.
- Any effect: `editor.setLayerEffectParam { layerId, type, paramIndex, value }` (a new effect's other params
  now come from the registry defaults, not 0), `editor.setLayerEffects`, `agent.applyLayerEffects` (video goes
  direct, `wrapped: false`). Keyframe a param: `editor.setKeyframes` path `effect.<type>.<paramIndex>`.
- Filters: `editor.updateLayerProperty` `filters.exposure` etc. (static), `editor.setKeyframes` path
  `filters.exposure` / `filters.brightness` / `filters.contrast` / `filters.saturation` / `filters.gamma`.
- Spin blur: `editor.updateLayerProperty` `blur` with `type: "spin"`, `strength` = arc degrees, `centerX` /
  `centerY` in comp UV; key the centre with `blur.centerX` / `blur.centerY`.
- Feature id `effects.impact-finishing`. Recipe `shockwave-hit` (`mcp/recipes/shockwave-hit.json`): an
  adjustment layer with a shockwave from the hit point + an exposure punch.

**Params** (registry `src/core/effects/effectRegistry.ts`; CPU twins `src/core/effects/impactEffects.ts`):

| effect | id | params |
|---|---|---|
| shockwave | 316 | amplitude (layer heights, e.g. 0.03), centreX, centreY (layer texture UV 0..1), radius, width (ring half-thickness; layer heights), chroma (0 none), lift (0..1) |
| halation | 317 | amount (0..3), threshold (luma 0..0.99), radius (display px), tint R, G, B (0..1) |
| upscale | 318 | sharpen (0..1), kernel (0 Catmull-Rom, 1 Lanczos-2) |
| splitToneCustom | 166 | amount (0..1), shadow R, G, B, highlight R, G, B (0..1) |
| filmGrain | 155 | amount, size (px, 0 = original fine grain), colour (0..1) |

On an adjustment layer the "layer" is the comp: centre in comp UV, lengths in comp heights.

**Limits.**
- An effect slot holds 7 floats, so two knobs from the brief are not separate params: the shockwave's edge
  softness is built into its profile (the ring width sets how soft), and the split tone has no separate
  balance: the crossover sits between the two colours' own lumas (at least 0.2 wide), so pick a darker /
  lighter colour to move it. A pixel at the shadow colour's luma becomes exactly that colour.
- Shockwave, halation and upscale re-read the layer texture, so they replace the result of a spatial effect
  earlier in the same stack (as RGB split / glitch already do); warps always run first, colour effects last.
  Halation and lift only light pixels the layer covers (an image's transparent area stays transparent).
- The centre / radius are in the layer's texture space: on a video with a container rotation (some phone
  files) the axes follow the coded frame. Upright footage (and the preview proxy) is unaffected.
- Spin blur samples 65 points along the arc: very wide arcs far from the centre can show steps.

**How it renders.** New `case`s in the image / video / adjustment shader's spatial and colour stages (WGSL
next to the CPU twins in `impactEffects.ts`) and an `fs_spin` entry in the layer Blur shader; the video
uniform packer now writes the clip's filters + effect slots when it has them. Proven by
`npm run verify:impact-effects` (25 checks: the twins' maths, registry, keyed filters, resolve + persistence)
and `npm run gpu:impact-effects` (34 headless WebGPU checks: every effect == its twin within 1/255, on images,
video and adjustment layers; video without effects, existing effects, gaussian / radial blur and adjustment
layers byte-identical to the pre-batch renderer; spin vs radial blur behaviour; the Filters tab on a video and
`agent.shockwave`).

## Impact Shake: recoil kick + decaying rattle (B92)

**What.** A keyframe assistant for hits, shots and landings. On the hit frame the picture kicks in one direction
(the recoil), then rattles on X and Y (independent seeded streams that always swing back and forth) with a
little rotation, halving every half-life, and settles exactly back onto the layer's own animation. An optional
scale punch rides the kick (on a camera: a zoom punch). The shake is BAKED into ordinary keyframes, additively on
top of the keys the layer already has, so the layer's motion blur smears it (an expression `wiggle` is not seen
by motion blur). Seeded (house `mulberry32`) and frame-pure: the same options give the same keys.

**Timing.** `startFrame` is the hit frame. The layer is at rest on the frame before (a rest key), fully kicked on
`startFrame`, and back on its own curve at `startFrame + durationFrames` (the envelope is forced to exactly 0
there, so nothing is left over).

**Presets** (amplitude and recoil scale with the comp's shorter side; values at 1080):

| preset | length | rattle | kick | rotation | scale punch | frequency | half-life |
|---|---|---|---|---|---|---|---|
| light | 0.4 s | 6.5 px | 8.6 px | 0.25 deg | none | 16 Hz | 0.08 s |
| medium | 0.6 s | 13 px | 22 px | 0.6 deg | +2% | 14 Hz | 0.12 s |
| heavy | 0.9 s | 24 px | 43 px | 1.4 deg | +5% | 12 Hz | 0.18 s |

**Where.** Select a layer > Inspector > **Animate** tab > **Impact Shake**: put the playhead on the hit frame,
pick Light / Medium / Heavy, set Strength, Kick direction (the arrow shows where the picture goes), Length in
frames and a seed (the dice button gives another rattle of the same size), then **Apply Impact Shake at frame N**.
With several layers selected they all shake identically (one rigid hit). A camera has no Animate tab: the section
sits in its Inspector panel under the 3D view. One undo step.

**Agent.**
- `editor.applyImpactShake { layerIds, options: { startFrame, preset?, durationFrames?, amplitude?, frequency?,
  halfLife?, rotation?, scalePunch?, recoil?, direction?, strength?, seed? } }`. `layerIds: []` = the selection.
  Units: amplitude / recoil comp px, frequency Hz (max fps / 2), halfLife and durationFrames frames, rotation
  degrees, scalePunch a fraction (0.04 = +4%), direction degrees the picture moves (0 right, 90 down, 180 left =
  default, 270 up), strength multiplies amplitude / recoil / rotation / scalePunch. Every option not given comes
  from the preset (default medium). Returns `{ startFrame, restFrame, endFrame, durationFrames, params, layers:
  [{ layerId, channels }], skipped: [{ layerId, reason }], notes }`.
- Turn on the layer's motion blur for the smear: `editor.updateLayerProperty { layerId, path: "motionBlur",
  value: true }` (the recipe does it).
- Feature id `keyframes.impact-shake`. Recipe `impact-shake` (`mcp/recipes/impact-shake.json`): motion blur on +
  the shake on any layer from the recipe's start frame. Pair with `shockwave-hit` and `light-flash` on the same
  frame for a full impact.

**Targets.** Any visual layer: video, image, text, shape, precomp, a group / null that parents the shot (a
"camera null": everything hanging on it shakes), and a camera layer. Audio, adjustment (no spatial transform) and
locked layers are skipped and listed in `skipped`.

**On a camera.** The camera PANS the other way so the picture kicks in `direction`: its eye moves, and on a
two-node camera (every camera the app creates) its point of interest moves with it by the same amount, so the aim
does not swing (moving only the eye would orbit a fixed aim point and the picture would just skew). The move is
scaled by the eye's distance to the comp plane over the zoom (`|eye z| / zoom`, the zoom as punched), so a card on
the comp plane (z = 0) moves by exactly the offset on screen at any dolly distance; nearer cards move more,
farther ones less (parallax). The scale punch drives the zoom (it scales the picture about the frame centre).
Keyed channels: `transform.position`, `camera.pointOfInterest` (two-node only), `camera.zoom`. A camera has no
roll, so the rotation rattle is NOT keyed on a camera and `notes` says so (shake the 3D layers or their parent
null for a roll). Only 3D layers are seen through the camera; 2D layers ignore it, as in After Effects.

**How it keys.** One linear key per frame from `startFrame - 1` to `startFrame + durationFrames` holding the
layer's own curve (`core/keyframeEval.ts`, the exact curve the renderer draws) plus the shake. Keys outside are
untouched and the boundary keys keep their outer sides, so the animation before and after the window is unchanged.
Where the window cuts an eased / bezier / spring / curved-path segment, that whole segment is resampled per frame
(exact on every frame, linear between frames); a linear or hold segment is split exactly. Separate-dimension
positions get keys on each axis.

**Limits.**
- A layer whose position follows a motion path ignores its position keys: the shake's position part does nothing
  there (rotation / scale still apply). Shake a parent null or the camera instead; the result's `notes` says so.
- Inside the window the curve is resampled per frame, so a hold that jumps inside the window becomes a 1-frame
  ramp, and the old keys inside it are replaced by the baked ones (undo restores them).
- Re-applying on the same frames shakes the already-shaken curve (it adds up); undo first to re-roll a shake.
- Expressions on the shaken property still apply on top of the keys.
- Camera: exact for a camera facing the comp plane; on a tilted camera the pan follows the world X / Y axes, so
  the kick direction on screen is only approximate. A camera whose eye follows a smooth spatial path
  (`spatialTangents`) gets the shake on its straight keyframe curve: inside the window the eye leaves the smooth
  path (the result's `notes` says so).

**Proof.** Pure engine `src/core/impactShake.ts`; `npm run verify:impact-shake` (31 checks: presets and clamps,
the decay envelope bound, determinism and frame purity, independent X / Y / rotation streams, one zero crossing
per half cycle, the kick direction for 200 seeds, additive exactness outside the window on linear / hold / bezier
/ named-ease / curved-path / separated / 0- and 1-key curves incl. a lone key on the rest frame or the end frame
(also between frames), bit-identical rest from the end frame on, skipped layer types, and cameras: comp-plane
points projected through `core/camera3d.ts` (`cameraFromParams`, built as `resolveActiveCamera` builds it) for the
default two-node camera, a dollying two-node camera, a one-node camera and an angled two-node camera land at
exactly `centre + (point - centre) x punch + offset` on every frame, and unchanged outside the window). No renderer change: the keys render through
the existing transform and motion-blur pipeline.
