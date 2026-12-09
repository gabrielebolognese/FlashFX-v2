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
