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
default two-node camera, a dollying two-node camera and a one-node camera land at exactly
`centre + (point - centre) x punch + offset` on every frame, and unchanged outside the window; on an angled
two-node camera the eye and aim move together and the aimed point kicks the right way, approximately). No renderer change: the keys render through
the existing transform and motion-blur pipeline.

## Audio toolkit: SFX synth, extract audio, video audio sync, clip gain, master limiter (B93)

**What.** The sound side of an impact edit, made inside FlashFX:
- **Generate Sound** (the SFX synth): six sounds synthesized by pure DSP (seeded house `mulberry32` noise, no
  WebAudio needed to generate, so the same options always give the same samples):
  | sound | what it is | hit point | presets |
  |---|---|---|---|
  | boom | sub boom: a pitch-swept sine (startHz -> endHz) with an exponential decay, a click and soft drive | its start | sub, cinematic, punch |
  | riser | a rising tone (startHz -> endHz) + rising high-passed noise that swells into its end | its end | tension, short, long |
  | whoosh | band-passed noise whose band sweeps up to its peak and back, travelling across the stereo field (centred at the peak) | its peak | medium, fast, slow |
  | reverseTail | a Freeverb tail of an impact, or of a clip's own sound, played backwards so it swells INTO the hit | its end | medium, short, long |
  | impact | a noise-burst transient with a low thump | its start | tight, heavy, bright |
  | roomTone | steady pink / brown noise, low-passed, with a slow drift, at an RMS level | its start | room, air, rumble |

  Each sound is written as a 48 kHz stereo 16-bit WAV and imported as an ordinary audio asset (media pool,
  IndexedDB, `export_project`), so it plays, mixes, exports and reloads like an imported file. The start is padded
  so the hit sits exactly on a frame boundary: a clip placed on a frame puts the hit on that frame within one
  sample (the export proof measured 0.04 ms).
- **Extract Audio**: what a video CLIP plays (its speed, reverse and Time Remap applied, the same render the
  export uses) becomes its own audio asset, placed over the clip (same in / out, the clip's volume) while the clip
  is muted, in one undo step. On a video ASSET, the whole sound (or a source-seconds range) becomes an asset.
  Before B93, Extract Audio made an audio layer that pointed at the video asset and played nothing until the
  video's lazy audio metadata existed.
- **Video audio follows the picture.** The picture maps comp time to source time with `startOffset` in comp
  frames scaled by speed, reverse, freeze and Time Remap (`core/timeRemap.ts`); preview and export used to play a
  video's sound from `startOffset / sourceFrameRate` at the clip speed and ignored reverse / freeze / remap, so any
  trimmed + sped-up, reversed or remapped clip drifted off its picture (the preview also re-seeked a sped-up clip
  every 80 ms). Now one plan (`core/audio/videoAudio.ts`) built from the picture's own mapping drives both:
  forward constant speed in 0.25..4 plays natively at that rate (a resample: pitch follows speed, in the preview
  too, `preservesPitch = false`); reverse, Time Remap and extreme speeds render the clip's sound along the
  picture's source time (cubic resampling, 3 ms fades around cuts); a frozen clip is silent (a still picture has
  no sound, as in After Effects).
- **Clip gain**: video clips get a keyframable volume (`video.volume`, linear 0..2 like an audio layer's; absent
  = 1, so older projects sound the same).
- **Master limiter**: a true lookahead brickwall limiter on the master mix (5 ms lookahead, stereo-linked, 80 ms
  release, ceiling default -1 dBFS) in the export (over the rendered mix, replacing the DynamicsCompressor, which
  added automatic make-up gain and could let a transient through during its attack) AND the preview (an
  AudioWorklet running the same function, spliced between the master gain and the meters / speakers). Below the
  ceiling it is bit-transparent.

**Where.**
- Media Pool > **Audio** tab > **Generate Sound** (also right-click the pool > Generate Sound): pick a sound and a
  preset, tune the knobs (length, pitch, decay, pan travel, room size, level ...), a seed (dice = another
  variation), **Preview**, then **Generate**; "Place with its hit on frame N" (default on) drops it so its hit lands
  on the playhead. A reverse tail can be built from a clip on the timeline (its sound at the playhead).
- Right-click a video clip > Video > **Extract Audio**; right-click a video asset in the pool > **Extract Audio**
  (placed at the playhead).
- Video layer > Inspector > **Volume** (the stopwatch keys it; the timeline shows an Audio > Volume lane once it
  exists).
- Toolbar > composition settings > **Limiter** On / Off + **Ceiling** (dBFS).

**Agent.**
- `agent.generateSound { options: { kind, preset?, seed?, lengthSec?, peakDb?, ...knobs, hitFrame?, volume?, name?,
  sourceLayerId?, sourceFrame?, sourceAssetId?, sourceStartSec?, sourceEndSec? } }` -> `{ assetId, name,
  durationSec, hitSec, hitFrames, params, layerId?, inPoint?, startOffset?, hitFrame? }`. Knobs: boom `startHz`
  `endHz` `sweepSec` `decaySec` `click` `drive`; riser `startHz` `endHz` `noise` `curve`; whoosh `lowHz` `highHz`
  `pan` (-1..1, 1 = left to right) `peakAt` (0.1..0.9); reverseTail `decaySec` `roomSize` `damping`; impact
  `decaySec` `brightness` `thump`; roomTone `levelDb` (RMS) `lowpassHz` `movement` `color` (0 pink .. 1 brown).
  `peakDb` sets the output peak (all but roomTone). With `hitFrame` an audio layer is placed so the hit lands on
  it (near frame 0 the lead-in is skipped with the layer's startOffset); without it only the asset is made.
  Reverse tail from a clip: `sourceLayerId` (video / audio layer) + `sourceFrame` (the comp frame of the sound to
  reverse; default the clip start), or `sourceAssetId` + `sourceStartSec` / `sourceEndSec` (at most 1.5 s used).
- `agent.extractAudio { target, options?: { startSec?, endSec?, frame?, muteVideo? } }`: target a video layer id
  (render what it plays, place it over the clip, mute the clip; `muteVideo: false` = asset only) or a video / audio
  asset id (`startSec` / `endSec` source seconds, `frame` places it).
- `editor.placeAudioClip { assetId, opts?: { inPoint?, durationFrames?, startOffset?, name?, volume?,
  fromVideoLayerId? } }` -> the new layer id (exact placement, one undo step).
- `editor.setClipVolume { layerId, volume }` (audio or video; linear 0..2); key it with `editor.setKeyframes` path
  `"video.volume"` / `"audio.volume"` (ducking, fades).
- `editor.setMasterLimiter { patch: { enabled?, ceilingDb? } }` (composition `settings.masterLimiter`).
- Feature id `audio.toolkit`. Recipe `impact-sound` (`mcp/recipes/impact-sound.json`): a reverse tail swelling
  into the hit (synthetic, or from `tailFrom` = the shot's own sound), a sub boom and a crack on it, a whoosh
  peaking `whooshLead` frames before it panned with the move. Pair with `impact-shake`, `shockwave-hit` and
  `light-flash` on the same frame.

**Limits.**
- Speed changes pitch (a resample), as the export always did; there is no pitch-preserving time stretch.
- A Time Remap piece faster than 8x is treated as a cut (silent, e.g. a hold jump) and one slower than 1/64x as a
  freeze (silent); remapped audio is linear per comp frame (a bezier ease is followed frame by frame).
- Two clips of the SAME video asset playing at once in the preview share one hidden `<video>` element (the
  rendered path for reversed / remapped clips does not); the export mixes every clip independently.
- Rendered clips (reverse / remap) decode the whole source's audio once (cached, bounded) before they sound in the
  preview: the first play of such a clip can start silent for a moment while it decodes.
- The limiter's ceiling is a sample peak, not a true (inter-sample) peak; AAC encoding can overshoot by a fraction
  of a dB (the export proof measured -1.02 dBFS after AAC for a +6 dB stack).
- When the browser has no AudioWorklet the preview plays unlimited (a console warning); the export still limits.
- Precomp audio is still not mixed (EX3b, unchanged).

**Proof.** Pure engines in `src/core/audio/`: `npm run verify:sfx-synth` (13 checks: presets / clamps / errors,
determinism and seed sensitivity, exact lengths, peak and RMS normalisation, envelope shapes per kind, whoosh pan
direction, the reverse tail ramps up into its end (synthetic and from a source at another sample rate), hit
alignment to frame boundaries at 24 / 29.97 / 30 / 60 fps, purity); `npm run verify:limiter` (8: never exceeds the
ceiling, the lookahead catches a single-sample transient by the gain not the clamp, bit-transparent below the
ceiling, release, stereo link, latency, 128-sample streaming == offline, and the function rebuilt from its own
source text (also from a minified bundle) gives identical samples); `npm run verify:video-audio` (10: the audio's
source time lands in the source frame the real `resolveFrame` draws on every frame at 0.5x / 1x / 2x / 6x with a
trimmed start and different source / comp fps, reversed, frozen, Time Remap with ease / freeze / backwards spans;
rendered clicks land within one sample at 2x / 0.5x / reversed / 6x and through a remap; save / load). Browser:
`npm run gpu:audio` (local, Chrome + ffmpeg; 11 checks through the real app and exporter: the preview AudioWorklet
== the export limiter sample for sample and spliced into the live graph; a generated impact placed on frame 45
lands there in the exported MP4 within 1 ms (0.04 ms), a reverse tail ends on frame 90, two stacked 0 dBFS impacts
export at -1.02 dBFS; a synthetic clip with bursts at whole source seconds, trimmed to 0.5 s at 2x on frame 15,
exports every burst on the picture's time within 1 ms, and reversed plays them backwards on time; Extract Audio
of the reversed clip keeps them on time with the clip muted; the `impact-sound` recipe places its four sounds
around the hit).

## Scene3D layer: a real 3D scene (B94 foundation)

**What.** A layer that holds a real 3D scene: meshes in a parent hierarchy, materials, lights, an orbit camera and
its own scene clock. The scene renders into a comp-sized frame that the layer places like an image (its ordinary
transform, opacity, blend mode). B94 is the foundation (the scene resolves every frame, saves, loads,
round-trips through `.ffx`, animates and is fully agent-drivable); **B95 draws it** (see "Scene3D GPU render"
below).
- **Coordinates.** Y-UP, right-handed, free scene units (think metres: the default cube is 1.2): +X right, +Y up,
  +Z toward the default camera. This is the opposite of the comp's 2D space (y-down pixels); the two never mix:
  the scene projects through its own camera (WebGPU NDC is y-up too, so world up lands at the top of the frame).
- **Meshes** (every primitive centred on its node origin, the plane lying in y = 0 facing up):
  | kind | params (defaults) |
  |---|---|
  | box | width 1, height 1, depth 1 |
  | sphere | radius 0.5, segments 16, rings 10 (latitude bands) |
  | cylinder | radiusTop 0.5, radiusBottom 0.5, height 1, segments 16 (a radius of 0 makes a cone) |
  | cone | radius 0.5, height 1, segments 16 (apex up) |
  | capsule | radius 0.3, length 0.8 (straight part; total = length + 2 r), segments 16, rings 4 per cap |
  | plane | width 10, depth 10 (single-sided ground; the only open mesh) |
  | extrude | points [[x, y], ...] (+ holes), depth 0.3: a polygon in XY extruded along Z, caps facing the camera |

  Curved primitives are flat-shaded low-poly facets by default (`smooth: true` for smooth normals). Meshes are
  built once per source and cached (byte-identical on rebuild). Every closed mesh is watertight with outward
  counter-clockwise faces; polygons are validated (no self-crossing, holes inside, collinear points dropped).
- **Materials**: base colour, an optional procedural pattern in the mesh's own (object) space so it sticks to the
  mesh: `check` (3D checker), `stripe` (bands along an axis), `plaid` (two band sets crossing; `color2` where they
  cross); `shading` 0..1 (0 = flat unlit colour); emissive colour + intensity (keyframable: a muzzle-flash
  pulse); opacity (keyframable; transparent meshes sort back to front).
- **Lights** (at most 8): `ambient`; `directional` (key / fill, from azimuth / elevation); `rim` (only the grazing
  edges seen from the camera light up: the silhouette outline; `power` = tightness); `point` (a bulb at `position`,
  optionally attached to a node such as a muzzle, fading to 0 at `range`). Intensities keyframable. Default scene:
  ambient 0.35 cool, a warm key from the upper right front (azimuth 40, elevation 50), a cool rim from behind
  (azimuth 200, elevation 20). The shading model is defined in `src/core/scene3d/shading.ts` (the CPU reference the
  B95 shader matches): `albedo x mix(1, ambient + key max(0, n.l) + rim (1 - n.v)^power + point falloff, shading) + emissive`.
- **Orbit camera** (keys at COMP frames): target x / y / z, distance, azimuth (0 = camera on +Z looking toward
  -Z, 90 = on +X), elevation (up, looking down), roll (positive turns the picture clockwise), fov (vertical,
  1..170 degrees). Default: target (0, 0.6, 0), distance 6, azimuth 25, elevation 15, fov 35. The near / far
  planes are fitted tightly around the visible meshes every frame (depth precision for the depth buffer).
- **Scene time.** Everything inside the scene (nodes, lights, materials) runs on the scene clock: by default the
  seconds since the layer's in-point (the animation moves with the clip, like a precomp), so node / light keys
  are SCENE frames (frames since the clip start at 1x). A speed ramp or freeze remaps that clock for the whole
  scene at once. The camera is the viewer, not part of the scene: it stays on comp time, so it keeps orbiting
  through a freeze (bullet time).

**Where.** Canvas toolbar > 3D Scene, or right-click the canvas / timeline > New 3D Scene. Inspector > 3D Scene
tab: the orbit camera (stopwatch keys at the playhead), scene time (current time + speed buttons Freeze / 0.25x /
0.5x / 1x / 2x from the playhead, Reset to real time), the node list (add box / sphere / cylinder / cone / capsule
/ plane / group, hide, remove with children) and the selected node's transform + colour / shading / opacity /
emissive (keys at the playhead's SCENE frame), the lights (on / off, colour, intensity). The layer's own
Properties tab places the frame in the comp. A teal clip on its own track type.

**Agent.** (`run_action`; every call one undo step, a bad request throws a readable error and changes nothing)
- `editor.addScene3DLayer { options?: { preset?: "default" | "empty", name? } }` -> layer id. Default: node ids
  `ground`, `cube`; light ids `ambient`, `key`, `rim`.
- `editor.addScene3DNode { layerId, spec: { id?, name?, parentId?, mesh?: { kind, ...params }, material?: {
  baseColor, pattern?, shading?, emissiveColor?, emissiveIntensity?, opacity? }, position?, rotation? (degrees, X
  then Y then Z), scale? (number or [x, y, z]), smooth?, visible? } }` -> node id (default `<kind>-<n>`, a group
  without a mesh: `group-<n>`). Colours: `"#rrggbb"` or `[r, g, b]` 0..1.
- `editor.updateScene3DNode { layerId, nodeId, patch }` (mesh: same kind merges, another kind = its defaults +
  the patch, null = make it a group; static transform values refuse on a keyed channel),
  `editor.removeScene3DNode { layerId, nodeId }` (with its children; returns the removed ids).
- `editor.addScene3DLight { layerId, spec: { kind, id?, color?, intensity?, azimuth?, elevation?, power?,
  position?, nodeId?, range? } }`, `editor.updateScene3DLight { layerId, lightId, patch }`,
  `editor.removeScene3DLight { layerId, lightId }`.
- `editor.setScene3DCamera { layerId, patch: { target?, distance?, azimuth?, elevation?, roll?, fov? } }`.
- `editor.setScene3DSpeed { layerId, segments: [{ frame, speed }] | null }`: each speed (1 real time, 0.25
  quarter, 0 freeze, negative backwards) holds from its comp frame until the next; before the first the scene runs
  at 1x. Builds the scene-time curve with exact linear keys; null / [] = real time.
- Keys: `editor.setKeyframes { layerId, propertyPath, keyframes }` with
  - `scene3d.nodes.<nodeId>.transform.<positionX|positionY|positionZ|rotationX|rotationY|rotationZ|scale|scaleX|scaleY|scaleZ>`
    (shorthand `scene3d.nodes.<nodeId>.rotationY`), `scene3d.nodes.<nodeId>.material.<opacity|emissiveIntensity>`
    (shorthand `.opacity`), `scene3d.lights.<lightId>.intensity`: SCENE frames;
  - `scene3d.camera.<targetX|targetY|targetZ|distance|azimuth|elevation|roll|fov>`: COMP frames;
  - `scene3d.time`: COMP frames -> scene seconds (an eased ramp of your own; at least two keys).
  `agent.getLayer` returns the whole scene JSON.

**Limits.**
- One orbit camera per scene; no free-fly camera, no camera parenting to a node yet.
- Lights are evaluated in world space; no shadows (lambert key + fill + rim + ambient + point, see B95 below).
- Planes are single-sided; extrude walls are flat-shaded (no bevel / chamfer: B96's 3D text adds that).
- Kit generators (humanoid + pose rig, rifle, casings, extruded text, debris, muzzle flash) are B96.
- At most 512 nodes and 8 lights per scene.

**Proof.** Pure engine in `src/core/scene3d/` (types, meshes, camera, evaluate, shading, edit, sanitize):
`npm run verify:scene3d-core` (26 checks: mat4 inverse / transpose / normal matrix; every primitive flat and
smooth is watertight (each welded edge used once in each direction), wound counter-clockwise in agreement with
its outward unit normals, free of degenerate triangles, with the analytic polyhedron volume (box, prism
cylinders at 3 / 6 / 16 segments, cones, frustums, extrusions with holes = area x depth) and exact bounds;
polygon validation; the mesh cache; hierarchy; orbit eye / basis / y-up projection / roll direction / fov scale;
the tight near / far keeps every visible vertex in clip depth 0..1 and hugs the closest / farthest vertex within
0.2 %; scene time (identity from the in-point, quarter speed, freeze, reverse; nodes + lights follow it, the
camera does not); the real `resolveFrame`; scrambled-scrub frame purity; draw-list order / mvp / normal matrix /
mirroring; lights; the reference shading; edit ops and key paths; save / load + the `.ffx` round trip (payload
unchanged, idempotent, identical resolved frames); the sanitizer on corrupt input; moving the clip shifts only
the comp-frame keys). In the real app over the MCP (local): every action through the agent whitelist, id-form
keyframe paths, a frame with the scene layer byte-identical to the frame without it, and `export_project` ->
`import_project` returning the identical scene.

## Scene3D GPU render (B95)

**What.** The 3D scene layer now DRAWS: every frame its resolved scene (camera, lights, the draw list over cached
meshes) is rendered into its own transparent, comp-sized frame by a real depth-buffered mesh pass, and that frame
composites like footage. Nothing scene-specific happens after that, so everything a video or image layer gets
works on a 3D scene too: the layer transform / opacity / 2.5D switch / corner pin, masks, track mattes (as the
matted layer or as the matte), blend modes (Add / Screen / Multiply render, B90), Glow / Blur / drop shadow, layer
motion blur, the effect stack (shockwave, halation, grade...) and the basic filters (exposure, contrast...,
keyframable like on footage). `render_frame`, the preview and `export_mp4` draw it identically (one renderer).
- **Look.** Depth-tested (no sorting artefacts between meshes), 4x anti-aliased edges, back faces culled (planes are
  single-sided, a mirrored node still shows its outside), flat low-poly facets or smooth normals, the procedural
  patterns, emissive materials, transparent meshes blended back to front over the opaque ones. Lighting is the
  model in `src/core/scene3d/shading.ts`: ambient + directional key / fill `max(0, n.l)` + rim + point lights with a
  smooth falloff, `albedo x mix(1, light, shading) + emissive`, clamped. The frame is premultiplied, so edges
  composite cleanly over any background (no dark fringe).
- **Grading CG to match footage.** Put the same grade / grain / halation on an adjustment layer above both, or on
  the scene layer itself: Inspector > Filters (or `agent.applyLayerEffects`, which goes direct on a scene).

**Where.** Nothing new to switch on: add a 3D scene (Canvas toolbar > 3D Scene) and it draws. Its Inspector now
also shows the Filters, Effects and Masks tabs (Add mask and the mask pen work on a scene) and the Blend dropdown
(Properties).

**Agent.** No new action: the B94 scene actions build it, `render_frame` shows it. On a scene layer
`editor.setBlendMode`, `agent.applyLayerEffects` (direct, no precomp wrap), `editor.setLayerEffectParam`,
`editor.updateLayerProperty { path: "filters.exposure" }`, `editor.setKeyframes { propertyPath: "filters.exposure" }`,
`editor.addMask` (and the pen's `editor.addPathMask`), `editor.setCornerPin` (pins the full rendered frame) and
`editor.setTrackMatte` all work (each pixel-checked through the real store action by `gpu:scene3d`). Recipe **`scene3d-turntable`**: one hero object (box / sphere / cylinder
/ capsule / cone, optional check / stripe / plaid pattern) on a dark ground, footage-style warm key + cool rim,
the orbit camera travelling `orbit` degrees on an eased move; returns `layerId` (keep editing the scene with the
B94 actions).

**Limits.**
- No shadows (lights do not occlude each other), no reflections, no textures (procedural patterns only).
- Motion blur follows the LAYER's transform; motion inside the scene (a spinning node, the orbiting camera) is not
  motion-blurred yet.
- At most 1024 draw items per scene (the editor caps nodes at 512) and 8 lights.
- The frame renders at the comp size: scaling the layer up past 1 magnifies it like footage (re-render bigger by
  moving the camera closer instead).
- One mesh pass per scene layer per frame (about 11 ms for 400 items at 320 x 180 on the dev machine, readback
  included); a scene inside a precomp renders inside that precomp.

**Proof.** `src/engine/scene3dRenderer.ts` (the pass), `src/core/scene3d/gpuPack.ts` (uniform layout),
`src/core/scene3d/raycast.ts` (a CPU raster twin: pixel rays through the camera, culling, depth, transparency order,
shading.ts). `npm run verify:scene3d-render` (17 checks: the WGSL structs lay out exactly where the packer writes,
light / item packing and pattern defaults, the twin's culling / depth / transparency / clipping rules). `npm run
gpu:scene3d` (39 checks, local headless WebGPU): the mesh pass == the twin on every interior pixel of a default
scene, a pattern / smooth / mirrored / emissive / point + rim light scene and a transparent scene (worst 2.25/255,
99th percentile at most 0.65/255), depth order, the key-lit side brighter, premultiplied edges (an unlit white box
over white stays 255), a keyed camera orbit lands a marker within 0.1 px of the matrix projection, a second
renderer on its own device (the exporter's setup) and scrambled re-renders byte-identical, frames WITHOUT a scene
byte-identical to the pinned pre-batch renderer (fast path, precomp + Add blend, glow + track matte + motion blur,
comp background), and through the image bucket: transform, opacity, a mask and a pen path mask added by the real
`editor.addMask` / `editor.addPathMask`, track matte, a keystone `editor.setCornerPin` == the inverse homography's
bilinear sample of the unpinned frame, Add blend == the B90 twin,
exposure filter, split tone == its twin, glow, layer motion blur, a scene inside a precomp, an empty scene drawing
nothing; the real Inspector tabs on a scene layer and its Masks tab's Add mask button.

## Scene3D content kit: humanoid + pose rig, rifle, casings, debris, muzzle flash, 3D text (B96)

**What.** Ready-made content for the 3D scene layer, all built from the same nodes / materials / lights as the rest
of the scene (so everything stays editable and keyframable) plus three procedural emitters:
- **Low-poly humanoid** (`editor.addScene3DHumanoid`): a jointed range shooter: plaid shirt (the procedural plaid
  pattern, so it sticks to the cloth as it moves), dark vest over a plaid front strip, jeans with lighter rip
  patches on a thigh and a knee, two-tone boots (dark upper, tan sole + toe cap), ear-protection cups + band, low
  hair and a nose so the facing reads. Parametric `height`, `build` (girth), `headScale`, every colour; vest / rips
  / ear protection optional. 17 empty joint nodes carry the meshes: `<rigId>-pelvis`, `-spine`, `-chest`, `-neck`,
  `-head`, `-shoulderL/R`, `-elbowL/R`, `-wristL/R`, `-hipL/R`, `-kneeL/R`, `-ankleL/R` (L = the character's left).
  The character faces +Z in its own frame (`rotationY: 90` faces +X = screen right with the default camera).
- **Pose rig** (`editor.setScene3DPose`): presets solved for THIS character and its rifle: `rest`, `stand`, `aim`
  (the side-on bladed stance: hips 45 and chest 55 degrees toward the character's right, the head turned back onto
  the line of the bore and tilted onto the stock, feet grounded on y = 0 (the solver bends a knee until both soles
  are flat), the rifle butt in the right shoulder pocket aimed along the character's front, both arms by 3D
  two-bone IK onto the pistol grip and the handguard) and `recoil` (aim with the muzzle risen 7 degrees, the butt
  pushed back, a 3-degree lean). Or joint angles `{ joints: { elbowR: [x, y, z] }, pelvisY }`. Static, or keyed at a
  SCENE frame (`options.frame`; every posed channel gets a key, angles unwrapped to turn the short way, any
  setKeyframes ease). Joint keys are ordinary node keys (`scene3d.nodes.<rigId>-elbowR.transform.rotationX`).
- **Stylized rifle** (`editor.addScene3DRifle`): deliberately low detail (extruded stock / pistol grip / magazine
  side profiles, receiver + handguard boxes, barrel, muzzle brake, scope on two mounts or iron sights). `attachTo` a
  humanoid puts it in the right hand with a natural pistol-grip hold, so every pose carries it. Socket nodes
  `<rifleId>-grip`, `-support`, `-butt`, `-muzzle`, `-port`. By default it also gets two emitters (no triggers yet):
  `<rifleId>-flash` on the muzzle and `<rifleId>-casings` on the ejection port.
- **Emitters** (`editor.addScene3DEmitter`, fired with `editor.addScene3DTriggers`): pieces are computed in closed
  form from each trigger at the SCENE clock (no simulation state, no Rapier), so scrubbing in any order, speed ramps,
  freezes and reverse scene time all give the same frame, and render_frame == export. Seeded per (seed, trigger
  frame, piece) with the house mulberry32, so adding a shot never changes another shot's pieces.
  - `casings`: brass ejected along the direction inside a cone, tumbling end over end, ballistic arcs bouncing on
    the ground plane (vertical speed x restitution, sliding x (1 - friction), tumble decaying) until a hop would rise
    under ~2 mm, then lying FLAT on the ground (the tumble angle eases onto a multiple of 180 degrees over the last
    hop). The socket's pose AT THE TRIGGER places each shot, so a moving rifle ejects from where it was.
  - `debris`: low-poly rocks (three seeded rock meshes, sized and squashed per piece) thrown out of an impact point
    and bouncing / settling the same way, plus soft camera-facing dust puffs that drift out with drag, rise a
    little, grow and fade (the soft edge is a radial alpha fade: the only shader addition).
  - `flash`: an emissive cone along the direction + `spikes` radiating cones (a star) at a seeded spin and length
    per shot, shrinking and fading over `duration` scene frames, plus a point-light pulse that lights the shooter.
- **Extruded 3D text** (`editor.addScene3DText`, async): the bundled font's glyph outlines (Bebas Neue by default;
  Oswald 400 / 700 and the other bundled families) grouped into islands with their counters (O, A, R stay open, an
  i keeps its dot) and BAKED into the node, so it resolves, saves and exports without the font. `size` = em size,
  `depth`, optional 45-degree `chamfer` on both cap edges (validated per glyph: thin parts get a smaller one).
- **Templates**: `editor.addScene3DLayer { options: { preset: "shooter" } }` (humanoid `shooter` aiming, rifle
  `rifle` in hand with `rifle-flash` + `rifle-casings`, dusty ground, warm key + cool rim, the camera on the
  shooter's right side) and `"impact"` (a `debris` emitter `impact` fired at scene frame 0 + three resting rocks,
  seen low and close). New mesh kinds for your own nodes: `rock { radius, detail 0..2, seed, roughness }`.

**Where.** Inspector > 3D Scene tab > **Kit**: + Humanoid, + Rifle (into the last humanoid's hand), + Emitter
(casings / debris / flash), a text field + font + "+ Text"; per humanoid the Rest / Stand / Aim / Recoil buttons
(tick "Key at playhead" to key them at the playhead's scene frame); per rifle "Shot at playhead" (its flash +
casings); per emitter its main parameters, enable / remove, "Fire at playhead" and its trigger chips (click one to
remove it). Selecting a 3D text node shows its text (Apply re-bakes), depth and chamfer. The node list's "+ Rock"
adds a single rock.

**Agent.** `editor.addScene3DHumanoid { layerId, spec?: { id, name, position, rotationY, height, build, headScale,
colors, earProtection, vest, rips, pose } }` -> rig id; `editor.addScene3DRifle { layerId, spec?: { id, length,
sight: "scope" | "iron", colors: { body, stock, metal }, attachTo, position, rotation, effects } }` -> rifle id;
`editor.setScene3DPose { layerId, rigId, pose, options?: { frame, ease } }` -> `{ right, left }` (hands reached);
`editor.addScene3DEmitter { layerId, spec: { kind, id, nodeId, position, direction, triggers, seed, params } }`,
`editor.updateScene3DEmitter { layerId, emitterId, patch }` (params merged, unknown keys refused),
`editor.removeScene3DEmitter`, `editor.addScene3DTriggers { layerId, frames, emitterIds? }`;
`editor.addScene3DText { layerId, spec: { text, font, weight, size, depth, chamfer, ...node fields } }` -> node id,
`editor.updateScene3DText { layerId, nodeId, patch }`. Feature `scene3d.kit`. Typical shot: key `aim` on the shot
frame, `recoil` 2 frames later, `aim` again ~8 frames after; triggers on the flash + casings at the shot frame and on
a debris emitter downrange a frame or two later. Recipe **`scene3d-shooter`** does exactly that for `shots` shots
(optional impact, optional bullet-time `slowmo` from the first shot); returns `layerId`, `rigId`, `rifleId`.
Emitter params (defaults): casings `count 1, speed 2.2, speedJitter 0.15, spread 12, spin 900, gravity 9.81,
groundY 0, restitution 0.35, friction 0.4, size 0.06, color brass, lifetime 0` (0 = stay); debris adds `count 18,
speed 3.2, spread 50, size 0.05` (rock radius), `dustCount 10, dustSize 0.35, dustGrowth 3, dustLifetime 1.6,
dustColor, dustOpacity 0.55`; flash `size 0.32, duration 3, spikes 4, color, color2, intensity 2, lightIntensity
2.5, lightRange 3, lightColor`.

**Limits.**
- A casing or rock touches the ground at its CENTRE (its ends can dip into the ground mid-bounce; at rest a casing
  lies flat on it exactly). One flat ground plane per emitter (`groundY`); pieces do not collide with meshes or each
  other.
- No shadows (B95). The flash light is dropped when the scene already has 8 lights.
- At most 16 emitters, 64 triggers each and 512 emitted pieces per frame (cut deterministically).
- 3D text needs a bundled font with outlines (imported fonts are not outlined); at most 200 characters.
- The pose solver reads the rig's joint offsets and the attached rifle's sockets; a hand that cannot reach (an odd
  rifle length) straightens toward its target and `setScene3DPose` reports it (`{ right, left }`).
- No motion blur from motion inside the scene (B95 limit): flashes and casings are sharp.

**Proof.** Pure engine `src/core/scene3d/kit/` (humanoid.ts, rig3d.ts, rifle.ts, emitters.ts, text3d.ts, ops.ts,
templates.ts), the rock / text3d builders in `meshes.ts`, the soft fade in `shading.ts` + the WGSL. `npm run
verify:scene3d-kit` (25 checks): rig FK (grounded rest / stand, the aim pose with both hands on the rifle within
1e-6, the bore along the character's front, the butt in the shoulder pocket, soles flat; recoil rise; other
proportions; keyed poses short way; refusals), ballistics (hop heights x restitution^2, never below the ground,
continuous at every contact, flat at rest), frame purity and trigger independence, scene-time scaling (0.5x at comp
frame 2n == 1x at n; reverse), debris / dust / flash behaviour and the 8-light cap, caps, Bebas Neue "OAR" and Oswald
"iB" text watertight with their counters (chamfered too), the rock mesh, soft-fade maths + packing, draw-list order,
templates, edit rules, save / load + `.ffx` round trip and the sanitizer on corrupt emitters.
`npm run gpu:scene3d-kit` (23 checks, local headless WebGPU): the mesh pass == the CPU twin on every interior pixel
of the shooter template, a shot frame (flash + casings), casings in flight, an impact (rocks + dust), extruded "BOOM"
baked in the page by the real `outlineText` from Bebas Neue, and soft dust alone (worst 1.79/255, 99th percentile at
most 1.43/255; 897 partial-alpha dust pixels matched the soft fade); the flash is bright at the muzzle on its trigger
frame and the frame is byte-identical to no flash after its duration; a casing close-up shows brass at its projected
centre in flight and at rest; the O's counter is see-through, its ring solid; a 0.5x scene at comp frame 2n is
byte-identical to the 1x scene at n; a second renderer and an out-of-order scrub are byte-identical; frames without
a scene AND B95 scenes without kit pieces (default, transparent pane, the humanoid + rifle) are byte-identical to the
pinned pre-batch renderer + mesh pass (`d32e4b0`); the Inspector Kit panel (+ Humanoid, Aim, + Rifle into the hand,
Shot at playhead, + Text) and the new agent actions through the whitelist (bad kind / font refused). A 484-item impact
(4 bursts of 64 rocks + 32 puffs) renders in about 25 ms per frame at 320 x 240, readback included.

## Silhouette matte: AI person matte from a video clip (B97)

**What.** Create Silhouette Matte bakes a person matte for a video layer. An ML model finds the person in every
source frame the clip shows. The raw masks are then cleaned up in four steps:
- **Temporal smoothing.** A Gaussian average over neighbouring source frames, motion-guarded: where the footage
  itself changes at a pixel, its neighbours in time get no weight, so moving edges do not ghost.
- **Edge refine.** A colour guided filter against the footage snaps the soft model edge onto the real edges.
- **Levels.** Black / white points harden the edge.
- **Choke / spread and feather.**

The result is encoded as a **luma matte video asset** (white subject on black, H.264, in the media pool, saved with
the project and carried by the `.ffx`). The asset is **frame-aligned with the source**: matte frame i = source frame
i. Frames before the baked range are black, and one closing black frame follows when the range ends early. Because
of this, the matte layer copies the clip's timing verbatim (in / out, trim, speed, reverse, freeze, Time Remap, the
source fps), and every comp frame shows the matte of exactly the frame the clip shows.

One click puts the matte layer directly above the clip (same transform, parent, 3D switch, corner pin, motion blur)
and sets the clip's track matte to luma, as one undo step. The asset also works as a plain layer: white silhouette
on black for glows, ghost echoes, or a portal shape (blend Screen / Add, or use it as the track matte of another
layer).

**Models.** Run with transformers.js in a worker: WebGPU, fp16 when the adapter has shader-f16, else WASM. The
weights download on first use from the Hugging Face hub (or `VITE_MODELS_BASE_URL`) and the browser caches them.
- `person` (default): `onnx-community/ormbg-ONNX`, Apache-2.0, about 88 MB fp16. An IS-Net model trained on people:
  full figures, often including what they hold.
  - FlashFX builds its 1024 x 1024 input itself, with a nearest-neighbour upscale. The repo's processor config does
    a bilinear upscale, and on low-res footage that turns the mask into a grey ghost of the whole photo; this was
    checked on the founder clip and the synthetic harness clip.
- `portrait`: `Xenova/modnet`, Apache-2.0, about 13 MB fp16. Smaller and faster, best on head-and-shoulders framing.
  On full figures it tends to drop outstretched arms.

A model that cannot load fails with "the segmentation model could not be loaded (...)". FlashFX never makes a
matte without one. BiRefNet lite (MIT) was evaluated and dropped: on WebGPU its first run needs 17 storage buffers
in one shader (16 is the common device limit), and on WASM the 1024 px fp32 graph runs out of memory.

**Where.**
- Select a video layer > Inspector > Video > **Create silhouette matte**.
- Or right-click the clip > Video > **Create Silhouette Matte**.

The modal offers:
- The model.
- The comp frames to cover (default: the whole clip).
- The refine sliders: smoothing, motion guard, edge refine, choke, feather, black / white levels.
- The result: Track matte (Invert = everything but the person), Matte layer, or Asset only.
- Progress, Cancel, and a summary that flags frames where no subject was found.

**Agent.**
- `agent.createSilhouetteMatte { layerId, options?: { ... } }` takes these options:
  - `model`: `"person"` | `"portrait"`.
  - `startFrame` / `endFrame`: comp frames.
  - `apply`: `"trackMatte"` | `"layer"` | `"none"`.
  - `invert`.
  - `smoothing` 0..4 (2), `motionGuard` 0..1 (0.7), `edgeRefine` 0..1 (0.8), `choke` -20..20 px (0), `feather`
    0..20 px (1), `black` / `white` (0.15 / 0.85).
  - `maxSize` (1920), `name`.
- It returns `{ assetId, model, backend, dtype, startFrame, endFrame` (source frames)`, bakedFrames, totalFrames,
  width, height, meanCoverage, emptyFrames, emptyFrameCount, refine, layerId?, trackMatte? }`.
- `editor.addSilhouetteMatteLayer { sourceLayerId, matteAssetId, opts?: { mode: "trackMatte" | "layer", invert,
  name } }` places an existing matte asset again.
- The MCP gives this action a 60-minute timeout, so it runs as one `run_action`.
- Recipe `silhouette-cutout`: cut the person out of the clip, or with `reveal` show another layer (a 3D scene, a
  texture, a shot) only inside the person's silhouette.

**Speed.** On this dev machine's integrated AMD GPU (RDNA 2, WebGPU), `person` segments about 1.7 s per source frame
and `portrait` about 0.8 s. Refine + encode adds about 0.1 to 0.5 s, and loading the model takes 20 to 40 s per
session. The founder clip's 181 frames took 8 minutes. It is a bake: render_frame and the export read the finished
asset, so playback is not slowed down.

**Limits.**
- At most 1800 source frames per bake. The matte video is at most 1920 px on its long side.
- Thin parts (a rifle barrel, fingers, loose hair) come out soft or partly missing: that is what the model sees, and
  edge refine cannot recover what the mask never had. Grow it with a negative choke if needed.
- The matte layer copies the clip's timing and transform AT BAKE TIME. Moving or re-timing the clip afterwards does
  not move the matte, so re-time the matte layer the same way or bake again.
- Frame blending is off on the matte: on a frame-blended clip it shows the frame the clip blends FROM.
- A clip that already has a track matte gets the new matte directly above it (the old matte layer no longer pairs
  with it).
- The model input is the footage as decoded. Effects on the clip are not seen by the model, and the matte does not
  follow masks or warps on the clip.

**Proof.**
- Pure core: `src/core/matte/silhouetteMatte.ts`. `npm run verify:matte-bake` (15 checks) covers:
  - the bake plan (sizes, the frame-aligned asset length, the range, the caps and errors);
  - the model input builder (nearest on upscale, box on downscale, CHW, mean / std) and the output readings;
  - boxMean == the brute-force box blur;
  - temporal smoothing: flicker drops, a moving square does not ghost with the guard and does without it;
  - the colour guided filter: the jump lands ON a luma edge and on an isoluminant red / green edge; no sharpening
    without an edge;
  - levels / choke / spread / feather and the I420 packing;
  - `toMatteLayer` through the real `resolveFrame`: the matte shows the clip's source frame at every comp frame for
    1x, 2x trimmed, 0.5x reversed, a 29.97 fps source, a 25 fps source, an eased Time Remap with a freeze and a
    backwards span, a freeze frame and a frame-blended clip; no frame-mix ghost on the matte.
- `npm run gpu:matte` (12 checks, local: Chrome + GPU + ffmpeg, network on first run) runs the real ormbg model on
  a synthetic clip played at 0.5x:
  - IoU 0.99 with the analytic figure at the source frame the clip shows (about 0.90 at the neighbouring frames);
  - centroid within 0.5 source px;
  - the luma composite is 100% footage inside and 100% background outside;
  - mode `layer` and `invert` work, and undo / redo is one step;
  - the `.ffx` round trip renders byte-identical;
  - export_mp4 == render_frame (mean abs diff 0.51 / 255);
  - a dead model host gives the clear error.
- Local founder-clip run (outputs never committed), source frames 90-270, `person`, defaults:
  - no empty frames, mean coverage 9%;
  - the man is cut out cleanly with the rifle, with a soft barrel tip and a faint ghost of a strap behind his hip;
  - temporal smoothing 2 vs 0 over frames 150-200: frame-to-frame change in the edge band 12.1 vs 23.9 grey
    levels, consecutive-frame IoU 0.984 vs 0.968.

## Optical-flow slow motion: baked in-between frames + Time Remap for agents (B98)

**What.** Bake Flow Frames turns the source frames a video clip shows into real slow motion. For every pair of
adjacent source frames:
- **Dense optical flow**, forward (A to B) and backward (B to A): pyramidal Lucas-Kanade with iterative warping
  (Gaussian 9x9 window, Catmull-Rom warp, 5 Gauss-Newton steps per level, a per-pixel residual check that keeps a
  level's update only where it helped, a 3x3 median), then two motion-boundary passes (where neighbouring vectors
  disagree, a pixel takes the neighbouring vector that best matches the other frame over a 3x3 patch, which undoes
  the window's smearing across object edges).
- **Occlusion.** The forward-backward consistency flags content that is hidden in the other frame. Occluded pixels
  take the vector of the most similar visible neighbour when the look is decisive.
- **Synthesis** of factor - 1 in-betweens at full size: the flow at time t is soft-splatted from BOTH frames (the
  visible surface wins a collision), holes are filled outside-in, and each pixel samples A at x - t u and B at
  x + (1 - t) u, blended by time, dropping the frame its content is hidden in.

The frames are encoded as one H.264 **video asset** (media pool, saved with the project, carried by the `.ffx`):
asset frame k = source position startFrame + k / factor, so frames k = j x factor are the source frames themselves.
It is encoded at the SOURCE frame rate, so the asset played on its own is the factor x slow motion of the range.
The clip keeps a reference (`video.flowBake = { assetId, startFrame, endFrame, factor, quality }`); wherever its
source position (constant speed or Time Remap) falls inside the baked range the resolver draws the bake frame
instead of the source frame. Preview, render_frame and export all go through the same `resolveFrame`. With Frame Mix
on the clip cross-dissolves between baked frames, so an eased ramp (uneven slow-down) stays smooth.

No model and no download: the flow is plain, deterministic maths in Web Workers (up to 3), so the same footage
always bakes the same frames.

**Time Remap for agents.** `agent.setTimeRemap` writes a clip's whole remap curve in one undo step: keys in comp
frames, each with the source time as `seconds` or `sourceFrame`, and its own ease (the `editor.setKeyframes` eases).
`editor.setVideoTimeRemap` (on = identity curve, off) is whitelisted too.

**Where.**
- Select a video layer > Inspector > Video > **Bake flow frames** (the row above shows the bake in use, with a
  remove button). Time Remap and Frame Mix live in the same section.
- Or right-click the clip > Video > **Bake Flow Slow Motion**.

The modal offers the comp frames to cover (default: the whole clip; it shows the source span and the slowest
stretch), frames per source frame (Auto, or 2 to 16), the flow quality (Draft 360 px / Standard 640 px / High
1280 px flow grid), progress, Cancel, Remove, and a summary (frames, motion, occluded share).

The Interp switch under Frame Mix keeps the live per-pixel warp (Optical Flow) as the quick unbaked preview; its
tooltip no longer claims it "previews as Mix".

**Agent.**
- `agent.setTimeRemap { layerId, keys: [{ frame, seconds | sourceFrame, ease? }] | null }` returns
  `{ layerId, keys, sourceFrames: [first, last], fps }`.
- `agent.bakeFlowFrames { layerId, options?: { startFrame, endFrame` (comp frames)`, sourceStart, sourceEnd`
  (source frames instead)`, factor: 2..16 | "auto", quality: "draft" | "standard" | "high", name, apply } }`
  returns `{ assetId, layerId, applied, startFrame, endFrame, factor, quality, totalFrames, width, height,
  flowWidth, flowHeight, meanMotionPx, maxMotionPx, occluded, seconds, secondsPerPair, workers, encoder,
  slowestStep }`. factor "auto" = enough frames for the clip's slowest stretch (5x slower -> 5). The MCP gives it a
  60-minute timeout.
- `editor.setVideoFlowBake { layerId, bake: { assetId, startFrame, endFrame, factor } | null }` attaches an
  existing bake (`apply: false`) or removes it.
- Feature `media.flow-slowmo` (browser-gated). Recipe `flow-slowmo`: remap a source span into the comp range
  (`slowdown`, optional `ease` for a ramp), Frame Mix on, bake.

**Speed.** On this dev machine (integrated RDNA 2 laptop, 3 workers) a pair takes 2.7 s at 360 x 640 and 3 to 4.6 s
at 478 x 850 (standard grid) in a worker; with 3 workers the founder test range (15 pairs, x5) bakes in 16 to 26 s.
It is a bake: playback and export read the finished asset.

**Limits.**
- At most 600 source frames and 6000 bake frames per bake; the asset is at most 2048 px on its long side (an odd
  source size is rounded down to even, a sub-pixel stretch).
- Thin strips where a fast object uncovers or covers the background can smear: content seen in one frame only has
  no motion evidence, and there is no layer separation (the classic flow artefact). Motion blur already in the
  footage stays.
- The bake covers a SOURCE range: re-timing the clip inside that range keeps working (that is the point), a range
  outside it shows the source frames again (bake again to extend it).
- Inside the range the bake replaces the picture only; audio follows the source time as before. A silhouette matte
  (B97) of the clip is aligned with the source, so it steps while the clip shows in-betweens.
- Found while auditing, not changed here: the B6b live warp (`engine/video/opticalFlow.ts`) samples frame A at
  `uv + t * flow` although its flow is the A to B displacement (a CPU twin of the shader scores 3 to 5 dB below the
  corrected direction on a 0.6 to 3 px translation). Even corrected, its single-pixel estimate loses to Frame Mix on
  smooth footage. A WGSL fix needs its own pixel harness: left for a follow-up; the bake is the supported path.

**Proof.**
- Pure core: `src/core/flow/denseFlow.ts`, `frameInterp.ts`, `flowBake.ts`. `npm run verify:optical-flow`
  (21 checks) covers:
  - primitives (median, Catmull-Rom, area resize);
  - translations from 0.4 to 9 px: mean end-point error under 0.1 px (spec 0.5) forward and backward; a 3-degree
    rotation (~0.03 px); a noisy translation;
  - mid-frame PSNR vs the analytic truth: translation 51.6 dB (Frame Mix 17.5), rotation 49.8 dB (28.2), t = 0.25
    53.2 dB (20.4); exact at t = 0 / 1; deterministic; a half-size flow grid still >= 36 dB;
  - occlusion: the covered strip (A) and the uncovered strip (B) flagged, nothing far away; true flows
    occlusion-aware 37.7 dB vs plain 27.6 dB; estimated 28.6 dB vs Frame Mix 22.9 dB in the occlusion band;
  - the plan, bake-frame mapping, auto factor, sanitizer and the BT.709 I420 packing;
  - through the real `resolveFrame`: a 0.2x clip and an eased Time Remap draw the right bake frame inside the range
    (Frame Mix between bake frames incl. its overlay), the source path outside it is identical to a clip without a
    bake, a freeze / a matte copy keep their paths, validation keeps a valid bake and drops a malformed one.
- `npm run gpu:flow-bake` (11 checks, local: Chrome + GPU + ffmpeg) on a synthetic clip (a textured disc moving
  12 px per source frame over a textured background), slowed 5x with `agent.setTimeRemap`:
  - auto factor 5, source 4..14 -> 51 frames, attached;
  - in-betweens: the disc centroid within 0.2 px of its analytic fractional position at 6 comp frames, a whole disc
    (97.5% solid area); without the bake the clip lags 4.9 px, Frame Mix shows 89% (two half-strength crescents);
  - on an exact source frame the bake frame equals the source frame (0.92 / 255);
  - undo / redo; the `.ffx` round trip renders byte-identical; export_mp4 == render_frame (1.33 / 255).
- Local founder-clip run (outputs never committed): source frames 165-180 slowed 5x (Time Remap comp 0 -> 75):
  76 frames 478 x 850 in 16 to 26 s; mean motion 0.93 px (static camera), about 2% occluded per pair. Frame-to-frame
  change over comp frames 10-20: stepped 0 to 15 grey levels (a hold, then a jump every fifth frame) vs baked
  0.7 to 3.8 (an even change every frame). Around the shot (source 173.8-174.4) the in-betweens show no tearing or
  doubled rifle at 540 px.

## Point tracker: track a point, bake to keyframes / match-move (B99)

**What.** Follows one point (position) or two points (position + rotation + uniform scale) through a video clip
and bakes the track onto a layer, so graphics, lights, 3D scenes or effect centres ride a detail of the footage.
The tracker (pure, deterministic, no model and no download):
- **Pyramidal KLT**: inverse-compositional Lucas-Kanade on Gaussian-weighted, gain / bias-normalized patches
  (lighting changes do not move the point), coarse to fine (pyramid depth from the search size), seeded by a
  constant-velocity prediction. Coarse levels keep the same AREA of the picture as the full-size patch, so a small
  detail over a differently moving background stays the detail.
- **NCC search fallback**: an exhaustive normalized cross-correlation search on the finest affordable level when
  KLT fails or matches poorly (big jumps, recoil), refined down to sub-pixel.
- **Similarity refinement**: on the full-size level the fit also solves rotation and scale (translation + turn +
  zoom), so a feature that turns or scales between frames does not bias the position.
- **Drift correction**: each frame is re-aligned against the REFERENCE patch (the frame the point was placed on),
  carried through the accumulated turn / zoom, whenever it still matches (NCC 0.85+). A rigid detail does not
  random-walk away over hundreds of frames.
- **Verification**: confidence = NCC against the last good patch; a forward-backward check (the new patch must
  track back onto the previous point, within 1 px).
- **Lost-track handling**: a failed step marks the frame lost (never keyed: the keys interpolate across the gap),
  keeps the last good patch, widens the search and predicts the turn / zoom across the gap; the point is
  re-acquired only on a strict, unique match (NCC 0.85+). After 90 lost frames the track ends.
- **Clip timing**: the tracker runs on the SOURCE frames the clip shows (speed, reverse, Time Remap, freeze; a
  Frame Mix / flow-baked frame uses the in-between position of its two source frames), decoded once each with the
  export reader (exact, upright, no proxy; backward runs decode in forward chunks). The clip's resolved placement on
  every comp frame (the real `resolveFrame`, the renderer's quad formula) maps the point to comp px, so a moving,
  rotated or scaled clip is handled.

**Bake.** One undo step (`editor.applyPointTrack`):
- **New controller** (default): an invisible group layer named "<clip> track", spanning the clip, sitting on the
  point (position keys; rotation / scale keys with two points). Parent anything to it (`editor.setLayerParent`).
- **An existing layer**: keys on its `transform.position` (keys of that property inside the tracked range are
  replaced, outside kept; a separated position is re-coupled first). Offset "keep" (default): the layer stays where
  it is on the reference frame and moves with the point; "none": its anchor snaps onto the point; or [dx, dy]. With
  two points, rotation (unwrapped, no 360 jumps) and uniform scale relative to the reference frame, through
  `core/tracking/matchMove.ts` (the target is carried rigidly around the point). A parented target gets keys in its
  parent's space.

**Where.**
- Select a video layer > Inspector > Video > **Track point**. The point appears on the canvas (crosshair, feature
  box = the followed patch, dashed search box = the largest motion per frame): drag it onto a corner or a small
  contrasty mark. Points: 1 (position) or 2 (+ rotation / scale). Feature / Search sizes (source px). **Track
  backward** / **Track forward** run from the reference frame to the clip's first / last frame (progress, Cancel);
  both directions merge into one track. The path shows tracked frames green, lost frames red; the points follow the
  track while scrubbing; dragging a point on any frame makes that frame the reference (re-track). **Apply to**: New
  controller (null) or any visual layer, Keep the layer where it is, Rotation / Scale (two points), **Apply track**.
- Right-click the clip > Video > **Track Point** (opens the same session).
- Media Pool > a video > AI > **Motion Tracking** (the menu item that used to be disabled): adds the clip to the
  timeline and opens the tracker on it.

**Agent.**
- `agent.trackPoint { layerId, x, y, startFrame, endFrame, targetLayerId?, options? }`: (x, y) comp px on
  startFrame; endFrame later = forward, earlier = backward (clamped into the clip); targetLayerId = the layer to
  key, omitted / null = a new controller. options: `point2` [x, y] (second point), `space: "source"` (points in the
  clip's source px), `featureSize` 7..97 (25), `searchSize` 4..400 (40), `minConfidence` 0.3..0.99 (0.75),
  `rotation` / `scale` (two points), `offset` "keep" | "none" | [dx, dy], `target: "none"` (only the track), `name`.
  Returns `{ layerId, startFrame, endFrame, direction, firstFrame, lastFrame, sourceStart, sourceEnd, frames,
  tracked, lost, lostRanges, meanConfidence, minConfidence, track: [{ frame, x, y, ok, confidence, sourceFrame,
  sourceX, sourceY }], trackB?, trackWidth, trackHeight, applied: { target, layerId, channels, keys } | null,
  warnings, seconds }`. The MCP gives it a 60-minute timeout.
- Feature `media.point-tracker` (browser-gated). Recipe `track-attach`: pin a layer to a tracked detail.

**Tips.** Pick a corner or a small contrasty mark a little INSIDE the object: a patch that straddles an outline
half-follows the background behind it. Use "keep" offset to attach something to a spot that does not track well
itself (track a mark on the barrel, keep the flash at the muzzle). Raise Search for recoil and whip pans.

**Limits.**
- Translation + similarity patches: perspective changes, strong motion blur, a detail that changes shape, or a
  partial cover can bias the point by up to about a pixel (it snaps back when the patch clears); a full cover is
  flagged lost and re-acquired.
- Tracking runs at the source size up to 2048 px on its long side; on the main thread (the decode is the slow part).
- A 3D or corner-pinned clip maps through its flat 2D placement (warned). A parented target uses the keyframed
  transforms of its parents (not their expressions or motion paths). The clip should not move after the bake
  (re-track if it does: the keys are in comp space).
- The session (points, the track) is not saved with the project; the baked keys are.
- Planar (four-corner) tracking and stabilization are not part of this batch (`core/tracking/homography.ts` /
  `matchMove.ts` `stabilizeCorrections` are ready for them).

**Proof.**
- Pure core: `src/core/tracking/pointTracker.ts` (tracker), `trackBake.ts` (placement, source span, keys).
  `npm run verify:tracker` (19 checks) on analytically rendered footage (band-limited textures, exact sub-pixel
  motion):
  - a curved sub-pixel path: max error 0.011 px; with sensor noise (sigma 8 levels) 0.11 px; 22 px / frame jumps
    0.004 px; backward 0.018 px; a feature turning 82 degrees and scaling 0.75..1.25x over 120 frames 0.008 px
    (translation-only KLT drifted to 1.35 px there: the similarity fit + reference correction fixed it); 300 noisy
    frames 0.08 px with no drift;
  - a full cover: exactly the covered frames lost, re-acquired within 0.012 px (also on a feature that turned 9
    degrees while covered: 0.003 px); a 40% partial cover: never dragged off (worst 0.56 px), back within 0.011 px
    the frame it clears; a feature leaving the picture is never tracked outside, the track ends; a flat patch and a
    straight edge are reported as weak features; bit-identical repeat runs; option sanitizing;
  - the bake maths: source <-> comp placement == the renderer's quad formula (rotation, flipped non-uniform scale,
    anchor) to 1e-13 px; source span and blended sampling; offset modes, lost frames skipped, frame order; two-point
    rotation unwrapped through +-180, uniform scale, the target carried rigidly; parent space; merging into existing
    keys; lost ranges.
- `npm run gpu:tracker` (11 checks, local: Chrome + GPU + ffmpeg) through the MCP on a synthetic clip (a textured
  disc on a curved path, turning 1.5 degrees a frame, an occluder on source frames 34-39):
  - clear errors (a shape layer, a point off the picture, an unknown option, rotation without point2, a start outside
    the clip);
  - forward, 60 frames in about 17 s (incl. the decode): every tracked frame within 0.091 source px (mean 0.027),
    exactly frames 34-39 lost, re-acquired on the first clear frame; the new controller's 54 keys == the track; one
    undo step;
  - render_frame on a rotated (12 degrees), non-uniformly scaled (2.85 x 3.15) and moved clip: a red marker keyed by
    the track (offset none) is drawn within 0.13 to 0.40 comp px of the analytic feature (0.5 source px = 1.42 comp
    px);
  - two points: rotation keys within 0.085 degrees and scale within 0.0023 of the comp-space line between the
    analytic points (47.5 degrees over 30 frames);
  - backward 59 -> 0: within 0.120 source px, the occluder flagged, first sample = frame 59;
  - a speed 0.5 clip: comp 0-40 tracks source 0-20, frames repeat in pairs, within 0.091 source px;
  - export_project -> import_project keeps the keys and the frame renders byte-identical.
- Local founder-clip run (nothing committed; derivatives only in the OS temp dir): a point on the muzzle tip
  (source 368, 314 of 478 x 850, feature 21 px) over comp frames 90-270: 180 / 181 frames tracked in 5.8 s; lost
  only on frame 258 (the third shot's flash), re-acquired the next frame; confidence 0.79..1 (mean 0.985), dipping
  at each shot (0.79 on 109, 0.87 on 175). Crops at frames 90 / 108 / 174 / 257 show the point on the barrel tip.
  Found: the camera is NOT static over this range: four background points (vegetation, ground, a post) drift
  about 15 px left and 7 px down from frame 90 to 270, within 0.5 px of each other and of the tip; the tip adds 1 to
  2 px of recoil jitter at the shots. Attach effects to the muzzle with a track (or stabilize first), not a fixed
  position.

## Depth from a single frame + depth plane: 2.5D parallax (B100)

**What.** Turns a picture (an image layer, or one frame of a video layer) into real 2.5D relief inside a 3D scene:
- **Estimate depth**: a monocular depth model in the browser (Depth Anything V2 Small,
  `onnx-community/depth-anything-v2-small`, **Apache-2.0**, transformers.js in a worker: WebGPU fp16 when the GPU
  has shader-f16, else fp32, WASM as the fallback; about 50 MB, downloaded once and cached). The prediction (relative
  inverse depth, larger = nearer) is normalized robustly (the 0.5% / 99.5% quantiles map to 0 / 1, so a few outlier
  pixels never flatten it) and baked into a grey **depth-map image asset** (white = near, black = far, the picture's
  size up to 2048 px) in the media pool, saved with the project and the `.ffx`. Usable as a plain image layer too
  (a luma matte for fog, a depth-graded look). A model that cannot load fails with a clear message (no fake depth).
- **Depth plane**: a `depthPlane` node of a Scene3D layer: a grid of vertices (160 along the picture's long side by
  default, up to 256) built along the pixel rays of a virtual camera, so from that camera's eye the picture is exactly
  flat and undistorted, and pushed toward the eye by the depth (`depthScale` 0..0.95, default 0.5: the nearest point
  sits at (1 - depthScale) of the far distance). The depth grid is BAKED into the node (16-bit), so rendering and
  export never wait for a model or a decode. The picture is **projected** from that eye (every surface point shows the
  picture point it covers from there), so the start view is pixel-exact at any relief, and any other viewpoint gives
  camera-mapping parallax: near things slide more than far ones.
- **Picture source**: an image asset, or a **video layer's current frame** every frame, through that layer's own
  timing (trim, speed, reverse, freeze, Time Remap, flow bake), held at its first / last frame outside the clip, so
  the source layer can be hidden. Container rotation is honoured.
- **Depth discontinuities** (a person in front of a wall): a triangle whose relative disparity (far distance /
  distance) varies by more than `edgeThreshold` (0.05) spans a jump. `edge`:
  - `fill` (default): the triangle is replaced by a copy whose near corners are pushed back along their eye rays to
    the far side (shared back copies, far corners reused: no cracks). The start view stays the whole picture; a move
    slides the foreground over a background that carries the edge pixels (a faint edge ghost instead of a rubber
    band).
  - `cut`: the triangle is dropped: the tear shows whatever is behind in the scene (other nodes, or transparency).
  - `fade`: dropped, and the vertices around the tear fade to transparent (soft holes).
  - `keep`: the rubber sheet (stretched texture across the jump).
- **Placement**: fitted to the scene camera at the chosen frame: the plane faces the camera, its virtual eye IS the
  camera's eye, and the picture lands where the source layer sits in the frame (fit "source", from its resolved
  position and width; "frame" fits it inside the view). A new scene layer gets a front camera (distance 6) and the
  source layer's in / out, so the 3D version replaces the clip seamlessly: key the camera for the move.

**Where.**
- Select an image or video layer > Inspector > Image (Tools) / Video > **Depth**: **Estimate depth map** (the asset
  only) or **Create 3D depth plane** (estimate + a new scene layer with the plane; a video uses the frame at the
  playhead), "Hide this layer after creating the plane", progress, Cancel, errors.
- Inspector > 3D Scene > select the depth plane node: **Depth scale**, **Edges** (Fill / Cut / Fade / Stretch),
  **Edge threshold**, and which picture it shows. Camera keys in the same tab (Target, Distance, Azimuth ...).

**Agent.**
- `agent.estimateDepth { layerId, options?: { frame?, model?, name? } }` -> `{ assetId, name, width, height,
  layerId, source, sourceFrame?, compFrame?, model, backend, dtype, modelWidth, modelHeight, meanDepth, seconds }`
  (not undoable: an asset import).
- `agent.addDepthPlane { layerId, options? }` -> `{ sceneLayerId, nodeId, depthAssetId, estimated, estimate?, cols,
  rows, texture, seconds }`, one undo step (the scene layer, the node, hideSource). options: `frame` (video: the comp
  frame whose depth is used; default the clip's in-point), `depthAssetId` (reuse a map instead of estimating),
  `sceneLayerId` (add to an existing scene, fitted to its camera), `resolution` 2..256 (160), `depthScale` 0..0.95
  (0.5), `edge` fill | cut | fade | keep, `edgeThreshold` (0.05), `fit` source | frame, `hideSource` (opacity 0, so a
  clip keeps its sound; a keyed opacity uses the eye switch, and a hidden layer is silent), `model`, `name`.
- `editor.addScene3DDepthPlane { layerId | null, spec: { grid, aspect?, sourceLayerId?, texture?, ... } }`: the
  low-level, synchronous form from an already-baked grid (`core/scene3d/depthPlane.ts encodeDepthGrid`).
- Later edits: `editor.updateScene3DNode { mesh: { depthScale, edge, edgeThreshold } }` (the grid is kept);
  `material: { texture: { kind: "image", assetId } | { kind: "video", layerId } | null }` on a depth plane or a plain
  `plane` node (a textured ground / billboard).
- Feature `scene3d.depth-plane` (browser-gated); the MCP gives both agent actions a 30-minute timeout. Recipe
  `depth-parallax`: plane + an eased truck + dolly.

**Tips.** Relief reads best with a clear foreground / background split and a moderate move (a truck of 0.3 to 0.8
units at distance 6, or a dolly of 1 to 1.5). Raise `edgeThreshold` if a smooth slope (a floor) tears, lower it if a
person stays glued to the wall. For a clip, pick the frame with the most typical pose; keep the camera move short.

**Limits.**
- One depth map per plane: a video plays its frames on the relief of ONE frame, so moving subjects drift off their
  relief (static camera + static background is ideal; re-estimate per shot).
- Relative depth only (`depthScale` sets the overall relief); no metric scale, no inpainting behind the foreground
  (the backfill repeats the edge pixels).
- The plane is placed upright facing its camera (camera roll is ignored at placement); the source placement reads the
  clip's position and width at that frame, not its rotation. A deleted source layer / asset draws nothing.
- No 2D "Depth Parallax" warp effect yet (it needs a second texture binding in the image shader; deferred).

**Proof.**
- Pure core: `src/core/scene3d/depthPlane.ts` (geometry, grid codec, depth-map maths, placement), the `depthPlane`
  mesh kind in `meshes.ts`, textures through `evaluate.ts` / `interpolation.resolveScene3DTexture`, the twin in
  `raycast.ts` + `shading.ts shadeScene3DTexturedPoint`. `npm run verify:depth-plane` (20 checks): the 16-bit grid
  codec + validation; every vertex on the virtual eye's ray through its picture point (worst 2e-5 with offsets and
  random relief), depthScale 0 = flat, the depth-1 point at (1 - depthScale) x D; front faces toward the eye, unit
  normals, UVs; a step torn exactly along its column (fill / cut / fade) while a smooth ramp of the same range is
  kept; fill: one back copy per near vertex on its eye ray at the far depth, no hole from the eye (cut leaves them);
  area resampling (a linear ramp exact at the vertices), robust normalization (a 1e6 hot pixel does not flatten the
  map: this caught a histogram bug), the grey round trip, the twin's bilinear sample and the rotation remap; the
  fitted plane faces the orbit camera, its virtual eye IS the camera eye, the picture corners land on the footprint
  (6 random cameras); through evaluateScene3D + the twin the camera sees exactly the picture (uv error under 1e-4
  over 300 rays at strong relief: this caught the perspective-UV swim that led to projected texturing); a camera
  truck moves a near point exactly 1 / (1 - depthScale) times a far one; the real resolveFrame maps a hidden 0.5x
  video layer's frames (held outside the clip) onto the plane, a deleted source draws nothing; gpuPack, the twin's
  solid / fringe / blend passes, the sanitizer round trip, the export collectors, the WGSL layering, purity.
- `npm run gpu:depth-plane` (25 checks, local: Chrome + GPU; part B also ffmpeg + network on first run):
  - part A, the real offscreen renderer: every module compiles; the textured pass == the CPU twin on interior pixels
    (start view at relief 0.8: 0/255; an orbited camera over fill / cut / fade edges with a backdrop: max 0.62 /
    0.62 / 0.92; a picture with alpha (solid + fringe): 0.83; a transparent plane: 0.82; a textured, lit ground
    plane: 0.62); the start view == the picture's bilinear sample (0/255 over 41536 px) and == the plain image layer
    (identical); a camera truck moves the near marker 33 px and the far one 17 px (ratio 1.94 vs 2 for depthScale
    0.5, every marker within 0.35 px of its analytic projection); a video picture follows its hidden layer at 0.5x
    (source frames 0, 0, 0, 3, 7, 14, 14 at comp 0, 6, 7, 12, 21, 35, 60) rotated 90 degrees upright, == twin; a second
    device + out-of-order scrubs byte-identical; frames WITHOUT a textured surface (untextured scenes, shapes / text /
    image, a video layer through the refactored upload path, a scene in a precomp) byte-identical to the pinned
    pre-batch renderer (`84ee273`, renderer.ts + scene3dRenderer.ts bundled side by side); the Inspector controls edit
    the node; a 160 x 120 plane renders in about 12 ms at 320 x 180;
  - part B, the real app through the MCP with the real model: a photo FlashFX renders itself (near red sphere, gold
    cube, far check wall); `agent.estimateDepth` on WebGPU fp16 in 8 to 11 s (the first estimate of a session, model output
    518 x 294): sphere 1.00 > cube 0.70 > wall 0.04, near floor 0.69; clear argument errors; `agent.addDepthPlane`
    (160 x 90 grid, 0.6 s after the estimate): the start view == the photo (mean abs diff 0.00, worst 0), the source
    hidden by opacity 0, one undo step (redo restores); a camera truck moves the near sphere 366 px and the farther
    cube 280 px; `.ffx` round trip byte-identical (the picture + depth asset ids are remapped on import: this caught a
    real bug, fixed in `project-system/services/ffx.ts`); export_mp4 == render_frame (2.03 / 255); a VIDEO plane shows
    the clip's own frame at every comp frame (0 levels vs the clip's render) and exports it (0.87 / 255); a dead model
    host fails with "the depth model could not be loaded" and adds nothing.
- Local founder-frame run (nothing committed; derivatives only in the OS temp dir): comp frame 100 of the founder
  clip (source frame 100), 4.1 s on WebGPU fp16 with the model cached, a 478 x 850 map (mean depth 0.39). The man and
  the rifle (barrel included) read clearly nearer than the range behind them, the shelter roof and its post on the
  left sit at about his depth, the gravel is a smooth near (bottom) to far gradient, the sky and the far tree line are
  0. A 90 x 160 plane was built from it. Expect the edge ghost of `fill` around him under a big move, and remember
  the camera drifts slightly over the clip (B99 notes), so one depth frame fits the shots near it best.

## Shatter / card dance: break a layer into flying pieces (B101)

**What.** A modifier on an image, video, precomp or text layer (`layer.shatter`, `LayerShatter` in
`src/core/types.ts`) that breaks it on a frame:
- **Shatter**: the layer box is cut into exact Voronoi cells of seeded sites (`pieces` 2..64, default 24; `seed`).
  From `startFrame` the shards fly away from the **impact point** (`impactX` / `impactY` in the layer box, 0..1)
  with a per-shard speed of 0.6..1.4 x `force` (comp px per second), a spin of up to `spin` degrees per second either
  way, `gravity` pulling them down the comp (px per second squared), and fade out by `fadeFrames` after the impact
  (full opacity for the first half; 0 = never fade). An optional **blast radius** (`radius`, layer px) leaves the
  shards farther from the impact in the pane, and shards near the edge of the blast fly slower (a bullet hole in a
  window instead of an explosion).
- **Cards**: a `cols` x `rows` grid (at most 64 tiles) whose tiles fly apart (`direction: "out"`) or fly in and
  assemble the layer (`"in"`: the layer is hidden until its tiles arrive), each over `tileFrames`, their start times
  spread over `stagger` frames by an `order` map (left to right, top to bottom, diagonal, from the centre, random),
  travelling `distance` comp px with a quarter turn and a scale-down.

Every piece is a stamp of the layer clipped to its outline, so it shows exactly the pixels it covered: the impact
frame and earlier draw the untouched layer, at rest the pieces sit edge to edge as the layer (hard edges, an exact
pixel partition), a moving piece gets a 1 px anti-aliased edge. A clip keeps playing inside its shards (all pieces
share ONE decoded frame), a precomp renders once for all its pieces, and the layer's effects, filters, blur, glow,
shadow, blend mode (the pieces flatten as one group), motion blur (each shard streaks along its own flight) and
track matte apply per piece; its own masks ride along with each piece. Frame-pure: the layout and every flight are
seeded functions of (params, piece, frame), so scrubbing is byte-identical. What the break reveals is whatever is
BELOW the layer (the next shot, a background, a 3D scene).

**Where.** Select an image / video / precomp / text layer > Inspector > **Animate** tab > **Shatter**: "Shatter at
the playhead", Shatter / Cards, On, Impact (or Start) frame with a set-to-playhead button, Pieces, Seed (dice for a
new layout), Impact X / Y, Force, Spin, Gravity, Radius, Fade; Cards: Columns, Rows, Distance, Tile time, Stagger,
order and Fly apart / Fly in; the trash removes it. Every field is a drag input (one undo step per drag).

**Agent.**
- `agent.shatterLayer { layerId, options }` -> `{ shatter, pieces, box: { width, height }, impact: { u, v, comp:
  [x, y] }, restFrame, warnings? }`, one undo step. options: `startFrame` (required the first time), `mode`
  shatter | cards, `impact: [u, v]` (layer box) OR `impactComp: [x, y]` (comp px on startFrame, converted through
  the layer's placement: aim it at a tracked muzzle or a bullet hit from `agent.trackPoint`), `pieces`, `seed`,
  `force`, `spin`, `gravity`, `radius`, `fadeFrames`, `cols`, `rows`, `order`, `direction`, `distance`,
  `tileFrames`, `stagger`, `enabled`. Calling it again merges into the current shatter; `options: null` removes it.
  Unknown options, other layer types, 3D-switched and corner-pinned layers are rejected with a hint.
- `editor.setLayerShatter { layerId, shatter | null }`: the raw store action (sanitized: defaults fill missing
  fields, numbers clamped).
- Feature `effects.shatter` (browser-gated). Recipe `shatter-impact` (shards or cards on the hit frame).
- `startFrame` is a comp frame that moves with the clip like a keyframe (`shiftLayerKeyframes`).

**Tips.** For a glass break keep `force` 600 to 1200 and `gravity` 1500 to 2500 with a short fade (15 to 30
frames); a small `radius` with a strong `force` reads as a projectile hit. Turn on the layer's motion blur. Shards
at rest are exactly the layer, so a cut to the shattered layer is invisible until the impact frame. Pair with
`impact-shake` on the camera / a parent and `shockwave-hit` or a light flash on the same frame.

**Limits.**
- At most 64 pieces per layer: every piece draws the whole layer quad (its mask clips it), so the fill cost grows
  with pieces x layer area; at most 256 stamps per layer (per-glyph text: each glyph stamp is cut by every piece it
  touches).
- 2D only: a 3D-switched or corner-pinned layer draws unshattered (nest it in a precomp and shatter the precomp);
  shards are flat (no thickness, no 3D tumble). A layer used AS a track matte is not shattered. Refine Edge is not
  applied to the pieces. Per-glyph text animators keep animating inside fixed pieces. Cloner copies of a shattered
  source layer are not shattered.
- Cards' random order is a fixed hash of the grid cell (the seed does not change it).

**Proof.**
- Pure core: `src/core/destruction/shatter.ts` (pieces, the comp-space rigid motion, piece masks, the expansion)
  over `fracture.ts` (now with a margin for outer cells, a seed and a blast falloff for `shardExplode`) and
  `cardDance.ts`; the resolve post-pass in `src/core/interpolation.ts`; polygon packing in `maskCoverage.ts`.
  `npm run verify:destruction` (19 checks, 13 new): sanitize; `layerToComp` == the vertex shader placement (and its
  inverse); the piece masks at rest tile the layer EXACTLY on the CPU twin of the mask shader (every pixel centre of
  a rotated, scaled, anchored layer covered by exactly one piece, the stamps bit-identical to the layer's
  transform); a flown, spun (and, for cards, scaled) piece's mask outline == the stamp's own placement of the piece
  outline (worst 1e-6 px); rest before / at the impact + frame purity; outward flight, quadratic gravity, the fade
  hold; the blast radius; cards order / in / out; the layer's own masks ride along, the piece mask last + intersect
  + whole polyline inside the 8-slot budget; per-draw culling, the stamp cap, entry-major ids; resolveFrame in
  place (stack order kept), video / text pieces; persistence (validateComposition) and clip moves.
- `npm run gpu:shatter` (local: Chrome + GPU; part B also ffmpeg): 30 checks.
  - part A, the real offscreen renderer (frames from the real resolveFrame, read back exactly): every module
    compiles; the impact frame is byte-identical to the layer without the modifier; ASSEMBLED pieces (past the
    impact, zero force) == the layer: an opaque rotated / scaled / anchored image (32 pieces over 39167 px: 3 seam-tie
    pixels, i.e. pixel centres exactly on a shared edge), a half-transparent image with a hole (3; no double
    compositing at the seams), an Add-blended image over a backdrop (3 over 2/255; the flattened group rounds 176 px
    by 1-2 levels), a video (3, ONE texture for all 32 pieces), a precomp (1, rendered ONCE), an italic text with a
    per-glyph animator (0, 137 stamps: the overhang is covered); EXPLODED frames == the CPU prediction (inverse
    stamp placement -> bilinear source sample x the mask twin, composited in order): flown / spun / faded shards max
    1.05/255 (99.9th pct 0.63), a blast radius 0.65 (one hard resting edge pixel at 27.7), the layer's own ellipse
    mask riding along 1.07, card tiles scaled + spun 1.02; gaps (12k to 30k px) are exactly the background; 24 video
    pieces -> one texture, 30 precomp pieces -> one nested render; an exploded frame is byte-identical after
    scrubbing elsewhere; motion blur streaks all 30 flying shards and leaves the resting layer sharp; frames WITHOUT a
    shattered layer (image + parametric and path masks, alpha + Add, video, precomp, glyph text + Screen) are
    byte-identical to the pinned pre-batch renderer + mask packer (`1f21da3`); the Shatter section (add at the
    playhead in one undo step, Cards, remove, undo) and agent.shatterLayer (errors, impactComp == the analytic box
    point, clamping warning, null removes).
  - part B, the real app through the MCP: shatterLayer on an imported picture (impactComp in the box), render_frame
    at the impact frame byte-identical to before, frame 32 broken; one undo step restores it; export_project ->
    import_project renders byte-identical; export_mp4 == render_frame (1.23/255); a shattered video clip: pieces at
    rest == the clip (0.000/255), flying pieces in the export == render_frame (0.97/255).
- No founder-clip run: shatter has no footage-dependent step (the pieces are pure geometry over whatever the layer
  draws); the synthetic clip covers the video path.

## Impact edit recipes (from the first Impact video, Dec 2026)

The toolkit's first real use was a 10 s vertical edit of range footage (three shots, one impact each, continuous
transitions, a 3D twin). The pieces of that edit that are worth repeating are packaged as recipes (`apply_recipe`,
`mcp/recipes/*.json`), proven live in the app on that footage. Nothing footage-specific is in them.

| recipe | what it builds | key params |
|---|---|---|
| `film-finish` | a GRADE adjustment (custom split tone, S-curve, vignette) and above it a FILM adjustment (halation, chromatic aberration, grain v2); put type between them | `shadow`, `highlight`, `tone`, `contrast`, `vignette`, `halation`, `aberration`, `grain` |
| `muzzle-flash` | a 2D flash at a muzzle: hot core, plume along the bore (pivots at the muzzle), two brake jets, a big soft light; all Add with an orange glow | `x`, `y`, `angle`, `size`, `slow` (timing stretch for slow-mo), `light` |
| `line-reveal` | an amber line draws left to right at a height, then an existing layer opens vertically out of it (feathered mask) while its exposure comes up | `layerId`, `y`, `color`, `color2`, `draw`, `openDelay`, `open` |
| `whip-pan` | a glued whip between two existing layers (same distance, same curve, keys merged), motion blur + a directional blur adjustment | `outLayer`, `inLayer`, `distance`, `direction`, `length`, `blur` |
| `impact-word` | one heavy condensed uppercase word: back-out slam on the hit, then a left-to-right shatter | `text`, `y`, `size`, `font`, `hold`, `shatter` |
| `silhouette-portal` | the clip's person matte (baked if needed) as a hard-edged window onto `reveal`, an amber rim, a fade-in, then the window opens about the chest with a radial push blur | `layerId`, `reveal`, `matteAssetId`, `cx`, `cy`, `hold`, `open`, `scale` |
| `scene3d-range-world` | a Scene3D layer: navy-grey ground, gravel, a coloured twin with an iron-sight rifle in the aim pose, amber key + rim, an amber flash and a gravel-dust `blast` emitter | `shirt`, `jeans`, `boots`, `earPro`, `build`, `rifleLength` |

**Recipe for an impact** (what the video does on each hit frame): `muzzle-flash` at the tracked muzzle, `shockwave-hit`
centred on it, `impact-shake` with `direction: 180` on the footage and the flash layers, one impact frame (an exposure
punch, an inverted frame or a white Add plate), `impact-sound` (with the shot's own sound placed by `agent.extractAudio`
`startSec` so its onset lands on the frame), then `impact-word` one frame later.

**Lessons that are now in the recipes' descriptions:**
- A 3D scene's sky is transparent: a portal into it needs a backdrop (an unlit navy plane facing the camera).
- Match a 3D twin to footage by overlaying the scene layer at 50% on the clip and stepping the orbit camera; then push
  through the portal with the 3D camera's fov keyed per frame (a pure zoom equals the 2D scale of the footage).
- Find a 3D muzzle on screen by rendering the shot frame with the kit flash on and off (`editor.updateScene3DEmitter`
  `enabled`) and taking the start of the difference.
- The comp duration grows with content: clamp layers (a half-speed sound) to the intended end before exporting.
- `editor.placeAudioClip` places in whole frames; for a sample-exact onset use `agent.extractAudio` with `startSec`.
- `import_project` re-ids every asset and no call lists assets: hang baked assets on named layers to find them again.
