# FlashFX Feature Build Plan - Batches

The implementation plan for [`AFTER-EFFECTS-PREMIUM-FEATURES.md`](./AFTER-EFFECTS-PREMIUM-FEATURES.md). Its 28 research categories are re-cut here into **batches**: each batch is a coherent, dependency-ordered chunk sized to what can realistically be built **deeply and bulletproof in a single prompt**, then verified and shipped.

## How this works

- **One batch per prompt.** You run `/next-batch` to see the current batch, then reply **go** to build it. Nothing is implemented until you say go.
- **Audit before building.** Every batch starts by verifying what already exists in the editor (this codebase already has a lot - shape layers, masks, expressions, 2.5D camera, particles, cloner, precomp, text animators, per-layer motion blur, color-correction, physics bake, field sampling). We build only the genuine gaps and fix what's broken - never duplicate.
- **Verified, not vibes.** Each batch ends green on the standing gates - `tsc` (0 errors) · `lint` (125-problem baseline) · `build` · `npm test` - and adds a `scripts/verify-*.mjs` harness for any pure logic it introduces. Then commit + push.
- **Batches can split.** If a batch proves bigger than one prompt once we're in it, we split it (e.g. "B19a / B19b") rather than cram - bulletproof beats broad. This document is the source of truth; completing a batch flips its status here.

## Performance principles (why the ordering is what it is)

1. **Foundations before dependents.** Shared infrastructure is built once and reused. The big one is **B11 (effect-stack framework + adjustment layers)** - most finishing/stylise/glow/glitch/color batches depend on it, so they compose through one ordered GPU post-pipeline with a shared render-to-texture / ping-pong pool instead of each effect inventing its own passes.
2. **Perf-heavy features get their own batch.** Anything GPU-compute-bound or motion-estimation-bound (particles, optical-flow retiming, tracking, denoise, true 3D objects) is isolated so it gets full attention and its own profiling, never lumped with light work.
3. **Frame-purity is non-negotiable.** The timeline scrubs non-sequentially; every new evaluator must be a pure function of `(state, frame)` (house `mulberry32` for any randomness - no `Date`/`Math.random`). This keeps caching (`renderTree`, LRU) valid.
4. **LOD + caching where it counts.** Instanced/particle/geometry work reuses the cloner's LOD-threshold approach; expensive resolves cache by config hash (as field-sampling and precomp already do).

## Status legend
✅ done · ▶ **next** · ⬜ pending

| Batch | Title | Status | Perf weight |
|------|-------|--------|-------------|
| B1 | Easing engine core (Penner/elastic/bounce + render↔graph fix) | ✅ | light |
| B2 | Graph Editor Pro (speed graph, influence, hotkeys) | ✅ | light |
| B3a | Spatial motion path (curved position keyframes + per-frame spacing dots + auto-bezier) | ✅ | light |
| B3b | Motion-path tangent handles (drag) + roving | ✅ | light |
| B3c | Separate dimensions (independent X/Y position curves) | ✅ | medium |
| B4a | Composition motion-blur finishing (shutter angle / phase / samples) | ✅ | medium |
| B4b | Keyframe assistants - The Smoother + The Wiggler | ✅ | light |
| B5a | Time-remap model + speed ramps + Exponential Scale (pure + UI) | ✅ | medium |
| B5b | Frame-mix frame blending (two-frame cross-dissolve via resolve-time expansion) | ✅ | medium |
| B6a | Optical-flow retiming foundation (pure + mode + UI; GPU pass deferred) | ✅ | medium |
| B6b | Optical-flow GPU estimator + warp pre-pass (WebGPU, browser-gated) | ✅ | **heavy** |
| B7 | Procedural motion expressions (offset loop, inertial bounce, lag) | ✅ | light |
| B8a | Path modifier operators - trim / offset / roughen (pure, resolve-time) | ✅ | light |
| B8b | Shape morph + pucker/bloat + keyframable path (resample/correspondence/interp) | ✅ | medium |
| B8c | Dashed strokes (+ animated dash offset) on pen paths - pure geometry via existing pipeline | ✅ | medium |
| B8d | In-shape Repeater operator (per-copy transform accumulation) | ✅ | medium |
| B8e | Gradient strokes on pen paths (CPU-bake per-vertex, no shader) | ✅ | medium |
| B9a | Kinetic typography - motion presets (type-on, cascades) + Decode/scramble (pure) | ✅ | light |
| B9b | Text on a path (glyph placement + tangent orient; browser-eyeball placement) | ✅ | medium |
| B9c | Per-character 3D rotation (delta + stamp 3D wiring; camera-gated) | ✅ | medium |
| B9d | Per-glyph blur-in (per-stamp blur via existing pipeline) | ✅ | medium |
| B10a | Mask reveal wipes (iris + directional, pure - existing mask render) | ✅ | light |
| B10b | Track mattes - model + pure resolver pairing + UI + persist (composite pass browser-gated) | ✅ | medium |
| B10c | Freeform mask paths + per-vertex feather - model + pure resolver (coverage shader browser-gated) | ✅ | medium |
| B10d | Track-matte RTT composite (coverage math + guarded multipass composite pass) | ✅ (browser-verify-pending) | **heavy** |
| B10d-mask | Freeform-polygon mask coverage shader + path-mask authoring UI | ✅ (headless-GPU verified; in-app eyeball owed) | **heavy** |
| B10e | Basic roto / refine-edge (mask modes + expansion + colour-aware Refine Edge pass) | ✅ (headless-GPU verified; in-app eyeball owed) | **heavy** |
| B11a | Effect presets (save/apply stack) + effectsEnabled master-switch fix (pure) | ✅ | light |
| B11b | Adjustment layers - type + pure coverage resolver + resolve wiring + create UX + persist (harnessed) | ✅ | medium |
| B11b-gpu | Adjustment apply-below composite (RTT below-layers → effect stack → blit back; multipass surgery) | ✅ (headless-GPU verified; in-app eyeball owed) | **heavy** |
| B11c | Blend modes - W3C enum + pure reference math + routing table + Inspector dropdown (harnessed) | ✅ | medium |
| B11c-gpu | Content-layer blend rendering (hardware pipeline variants + dst-dependent scene composite) + cross-class effect reorder (multipass) (the add / screen / multiply slice is B90) | ⬜ (browser) | **heavy** |
| B12 | Glow & light finishing - bloom mode + light-finish presets + param model + type scaffold (harnessed) | ✅ | medium |
| B12-gpu | Bloom downsample pyramid + light-wrap pass + star glints/streaks (WGSL) | ⬜ (browser) | **heavy** |
| B13 | Stylise & cinematic finish - curated stylise presets over existing effects (harnessed) | ✅ | medium |
| B13-gpu | Vignette WGSL case (the one missing stylise effect) | ✅ (browser-verify-pending) | light |
| B14 | Glitch & datamosh - curated glitch presets over existing frame-pure effects (harnessed) | ✅ | medium |
| B14-gpu | Pixel-sort + datamosh block-displacement WGSL cases | ✅ (browser-verify-pending) | medium |
| B15 | Color grading - LUT/.cube engine + curves + film-look grade tool (harnessed, renders now) | ✅ | medium |
| B15-gpu | HSL secondary color effect (hue/sat/lightness + hue-range gate) - additive WGSL case | ✅ (browser-verify-pending) | medium |
| B15-gpu-lut | Live per-layer 3D-LUT + curves in IMAGE_SHADER (3D-texture BIND surgery) + HSL-range modal UI | ⬜ (browser) | **heavy** |
| B16 | Light rays, flares & beams - light presets over existing effects + pure beam/lightning geometry (harnessed) | ✅ | **heavy** |
| B16-gpu | Beam/lightning FOUNDATION - new `beam` layer type + pure SDF shading (harnessed); renderer skips it | ✅ | **heavy** |
| B16-gpu-render | Isolated WGSL fragment-SDF beam pipeline that DRAWS the resolved beam (bind group + additive blend) | ⬜ (browser) | **heavy** |
| B17 | Tiling & generative simulations - sim presets over existing pattern engine + motion-tile param model (harnessed) | ✅ | medium |
| B17-gpu | Motion-tile warp effect (repeat + mirror + seamless scroll) - additive WGSL, mirrors tileUV | ✅ (browser-verify-pending) | medium |
| B18 | 3D scene completion (DOF/bokeh, lights & shadows, parallax, focus pull) | ⏭️ skip (3D) | **heavy** |
| B19 | Particle system polish - wind/attractor forces + dissolve emitter + 5 presets + frame-purity FIX (harnessed) | ✅ | **heavy** |
| B20 | Plexus - 2D connected-dots network (pure edge graph + particle line render + 2 presets, harnessed) | ✅ | medium |
| B21 | Physics dynamics - reviewed + hardened (velocity fix) + magnets/attraction + spring/jiggle force models (harnessed) | ✅ | **heavy** |
| B21-sim | Spring/rope/chain joints + soft-body via Rapier joints (browser/WASM) | ⬜ (browser) | **heavy** |
| B22 | 3D objects & extrusion (extruded text/logos, materials) | ⏭️ skip (3D) | **heavy** |
| B23 | Destruction generators - Voronoi fracture + explosion trajectory + card-dance grid/stagger engines (harnessed) | ✅ | medium |
| B23-render | Resolve/store expansion of shatter + card-dance into rendered clipped pieces | ⏭️ skip (superseded by B101) | medium |
| B24 | Deformation & warp - puppet pin-mesh engine + deform presets over existing warps (harnessed) | ✅ | medium |
| B24-render | Puppet mesh-warp render (warp the layer texture through the deformed triangle mesh) | ⬜ (browser) | medium |
| B25 | Character rigging - 2-bone IK + FABRIK + rubber-hose + joystick blend solvers (harnessed) | ✅ | **heavy** |
| B25-rig | Rig binding (attach layers to a chain, pin/target handles) + limb render + rig UI | ⬜ (browser) | **heavy** |
| B26 | Transitions & preset system - harden the preset engine + whip/spin transitions (harnessed) | ✅ | light |
| B27 | Tracking & match-move - corner-pin homography + match-move/stabilize transform math (harnessed) | ✅ | **heavy** |
| B27-track | The tracker: follow point/planar features across video frames (NCC/optical-flow, browser) + UI | ⏭️ skip (superseded by B99) | **heavy** |
| B28 | Keying - YCbCr chroma key + luma key + despill + choke/feather matte math (harnessed) + CPU-bake Chroma Key image tool (renders now) | ✅ | medium |
| B28-gpu | Live per-layer WGSL keyer: upgrade the frozen chromaKey effect (id 163) to YCbCr Cb/Cr distance + key-channel despill + multi-param/color-picker UI | ⬜ (browser) | medium |
| B29 | Footage cleanup & beauty - denoise + edge-preserving skin retouch (frequency separation, face-limited) + deflicker gain math (harnessed) + CPU-bake Retouch image tool (renders now) | ✅ | **heavy** |
| B29-video | Temporal deflicker apply: per-frame luma via video decode (sceneDetect-style) -> deflickerGains -> re-expose frames; + live per-layer WGSL denoise/retouch | ⬜ (browser) | **heavy** |
| B30 | Practical VFX compositing - curated light-leak/film-burn/atmosphere element catalog + sweep-keyframe generator (harnessed) + one-click add as a screen/add generativePattern (renders now) | ✅ | light |
| B31 | Audio-reactive - audio->keyframes (RMS envelope + beat pulses) driving a layer property, harnessed + renders now; animated counter already ships (animation-item) | ✅ | medium |
| B31-viz | Bar/circle spectrum visualiser - needs an offline FFT (nonexistent) + a bar/arc render (new animation-item type or a data-fed cloner) | ⬜ (browser) | medium |
| B31-data | Data binding (spreadsheet/JSON -> property) - CSV/JSON parser + authoring UI + bake-to-keyframes | ✅ | medium |
| B32 | Motion-design principle rigs - anticipation + follow-through/overshoot + squash & stretch + staggered offset as one-click keyframe rigs (harnessed, renders now) | ✅ | light |
| B32-render | Echo / motion trails / smears - temporal ghosting (transform echo feasible at resolve-time via the cloner staggered-time path; pixel-accurate echo needs a GPU accumulation pass) | ⬜ (browser) | medium |
| B32-secondary | Secondary motion (lag a child behind a parent) - spring-damped follow, baked to child keyframes | ✅ | medium |
| B33 | Colour keyframes - animatable shape fill / stroke and text colour (Vec4 AnimatableProperty + interpolation + hold swaps + Inspector stopwatch) for UI state changes (Bricks gap #1) | ✅ (agent + timeline; Inspector colour stopwatch owed) | medium |
| B34 | Null layer type ("New Null": invisible controller) + parenting UI (timeline parent picker / pick-whip) - nested controller rigs (Bricks gap #2) | ⬜ | light |
| B35 | Typing caret for type-on + UI-mock template kit (chat bubble with tail, search bar, notification, toggle pill, YouTube player, Discord card, fast-forward badge, "Scene N" card, section card) (Bricks gap #3) | 🟡 partial (caret + search bar / toggle / chat bubbles / notification shipped; YouTube, Discord, fast-forward, Scene N, section cards owed) | medium |
| B36 | Text animator completion - keyframable selector Start/End, skew + fill-colour deltas, multi-line glyph stamps, save-your-own animator preset (Bricks gap #4) | ⬜ partial (Nov 2026 wave 1B: Start/End keys, skew, fill colour, seeded order + scatter, multi-line stamps done; save-your-own preset left) | medium |
| B37 | SVG import as editable shape layers (path / rect / circle / ellipse / polygon / groups -> layers) instead of a flat raster (Bricks gap #5) | ⬜ | medium |
| B38 | Liquid-glass material - backdrop blur + refraction inside a shape outline, edge light sweep; track-matted adjustment layers (Bricks gap #6) | ✅ (headless-GPU verified) | **heavy** |
| B39 | Editor ergonomics - in-app eyedropper (EyeDropper API), relative numeric entry (+400 / *2), copy / paste easing between properties (Bricks gap #8) | ⬜ | light |
| B40 | Property links - pick-whip UI + expressions that read another layer's property (Bricks gap #9) | ⬜ | medium |
| B41 | Background gradients - renderer drops stops 5-6 (bug) + 4-corner (mesh-like) gradient (Bricks gap #10) | ⬜ (browser) | light |
| B42 | Orbit / custom 2.5D debug view + bundle true italic serif faces for accent words (Bricks gap #11) | ⬜ | light |
| B43 | Text raster bounds: synthesized-italic (oblique) glyphs are clipped at the left/right of the text box, e.g. a word-initial italic "f" loses its hook (found in tutorial sample-01) | ✅ (headless-GPU verified) | light |
| B44 | Agent/MCP: one stacking model - render order follows track order, so `reorderLayers` (agent AND the UI's Bring to Front / Send to Back) has no visible effect; make it move the clip's track, add agent stack actions (MCP audit F10) | ⬜ | light |
| B45 | Agent/MCP: text layout correctness for agents - fixed / fixedWidth text boxes misplace per-glyph (animated, accent) stamps; range reveal presets (type-on, blur-in) show the first glyph before startFrame; optional agent clip length = comp length (MCP audit F9, F12, F13) | ✅ (Nov 2026, wave 1B, headless-GPU verified) | medium |
| B46 | Agent/MCP: authoring ergonomics - `agent.setKeyframes` with per-keyframe ease (bezier / named / hold) in one call, `agent.addShape` with clean defaults (no stroke, name, fill, radius), `agent.measureString` (no layer), background stack ids + tracks in get_state (MCP audit F14, F16, F21, F22) | ✅ | light |
| B47 | Agent/MCP: animatable effect parameters - glow intensity / radius / colour, shadow offset / blur / opacity as AnimatableProperty (pulses, logo stings), reachable via addKeyframe (MCP audit F15; colour part shares B33) | ✅ | medium |
| B48 | Agent/MCP: full-resolution frame render tool - `agent.renderFrame(frame, w?, h?)` / MCP `render_frame` + `render_strip` (offscreen renderer at comp size, export-quality motion blur, no DOM), for pixel-true taste checks and side-by-sides with reference videos (MCP audit F17) | ✅ (headless-GPU verified) | medium |
| B49 | Agent/MCP: session speed and robustness - warm boot (dist by default for production, reuse the tab across create_project), no 10 s first seek / first text batch, video + audio file import headless (`import_media {path}`) (MCP audit F3 remainder, F19) | ✅ import (wave 1B) / ⬜ speed | medium |
| B50 | Refs: keyframable layer Blur radius + effect-stack parameters (radial blur, pixelate, RGB split, glitch strength, saturation) as AnimatableProperty - extends B47 beyond glow / shadow (ref gap #2: r01 r02 r03 r05 r06) | ✅ | medium |
| B51 | Refs: agent-reachable cursor + click rig (expose `animation-templates/cursor.ts`: move-to-target, dwell, click squash, icon swap) - completes the B35 UI-mock kit (ref gap #5: r03 r06) | ✅ (headless-GPU verified) | light |
| B52 | Refs: font library - more bundled families (wide grotesque, rounded display, pixel, monoline script, geometric with alternates), 500 / 600 weights, true italic serif, `agent.importFont {path}` over `engine/customFonts.ts` (ref gap #6: r01 r02 r03; absorbs the italic part of B42) | ✅ (headless-GPU verified; Damion replaces Apache-licensed Yellowtail, files are WOFF) | medium |
| B53 | Refs: perspective cards - prove the 2.5D card render headless (`gpu:camera-cards`), corner pin for text / shape / precomp layers, agent camera move helpers (ref gap #4: r01 r03 r05 r07) | ✅ (headless-GPU verified) | medium |
| B54 | Refs: seeded pixel-block dissolve / build-on for any layer + 8-bit sparkle generator (ref gap #10: r01 r07) | ✅ | medium |
| B55 | Refs: word roll / slot swap text primitive (stepped or rolled vertical word list, in-place swap, per-row colour) (ref gap #11: r03 r04) | ⬜ | light |
| B56 | Refs: animatable text on path - keyframable `textPath.margin` + path-shape keyframes bound to the text (unfurl along a curl, text riding an opening mask edge) (ref gap #18: r05) | ⬜ | medium |
| B57 | Refs: effect stack on text / shape / precomp layers (today image + adjustment only) + layer-local bulge / mesh warp with animatable centre and radius (ref gap #12: r01 r05) | ✅ (headless-GPU verified; mesh warp not built) | **heavy** |
| B58 | Refs: gradient-blob field generator (soft animated blurred colour blobs, lumpy cloud floor; seeded, frame-pure) (ref gap #13: r06) | ✅ (headless-GPU verified) | medium |
| B59 | Refs: script / logo write-on - stroke-order centreline trim reveal for filled glyphs and logos (ref gap #14: r03) | ⬜ | medium |
| B60 | Refs: cloner per-instance sources - render `ResolvedCloner.instanceSources` so each copy can be a different image (photo rings / grids) (ref gap #15: r04) | ✅ (headless-GPU verified) | medium |
| B61 | Refs: liquid drip / melt text (letters melt into glowing drips that run down and pool; seeded, frame-pure) (ref gap #21: r05, low priority) | ✅ (headless-GPU verified) | **heavy** |
| B62 | Refs / F2: agent shape morph - `editor.setShapeMorph` (parametric poses: rounded rect / ellipse / star / polygon / points, per-pose ease incl. overshoot, auto start-point + winding alignment) + fix: path fill dropped half the polygon when the ring had a collinear point | ✅ | medium |
| B63 | Replicas: shape render correctness - SDF stroke clipped at the shape bounds (rings get flat sides), rounded rect wider than ~2048 px draws lens ends, circle ignores non-uniform scale (no ellipse), setShapeMorph ellipse pose with w != h has wrong geometry, borderRadius not clamped to min(w,h)/2, shape materialConfig radial gradient renders nothing, setShapeMorph with one pose (or a hold first pose) renders nothing, addShapeLayer polygon has no sides (found replicating r02 r04 r06 r07) | ✅ (Nov 2026, headless-GPU verified, `gpu:shape-render` 18/18) | medium |
| B64 | Replicas: text paint - stroke-only text (transparent fill + stroke) renders nothing; vertical linear gradient fill (angle 180) drops horizontal strokes (T / f crossbars), angle 90 shows no top-to-bottom ramp (found replicating r02 r04) | ✅ (Nov 2026, engine session 26 Nov, headless-GPU verified) | light |
| B65 | Replicas: agent video clip timing - video tracks are magnetic with no agent toggle: `editor.moveClipInTime` returns ok but does not move a video layer, every `import_media` of a video re-packs the earlier video clips back to back, `import_project` snaps inPoint-timed clips back to frame 0, a shape track matte over a video does not matte it (found replicating r07) | ✅ (Nov 2026, `f134b80`, headless-GPU verified, `gpu:clip-timing` 11/11: exact placements make the clip's track absolute, `agent.setClipTiming`, `editor.moveClipInTime` exact by default, named `editor.setTrackMatte`, two matte renderer fixes; projects built this way reload byte-identically, older magnetic projects still re-pack on load) | light |
| B66 | Replicas: motion blur from parent transforms - a layer moved / zoomed by a parent (or grand-parent) null gets much weaker blur than the same motion on the layer itself (r02 f6-16 zoom smear) | ✅ (Nov 2026, headless-GPU verified, `gpu:parent-blur` 8/8; keyframed parent chains already matched, the fix closes the first frame, parent motion paths and parent expressions) | medium |
| B67 | Replicas: agent authoring ergonomics - setKeyframes accepts the breakdown ease names (easeOut, easeInOut, easeOutCubic ...; the replica kit aliases them today), createQuickText option to place by ink centre / baseline, glow defaults that show on coloured text, trim start angle option (12 o'clock), document that text layout trims leading / trailing spaces | ✅ (Nov 2026, engine session 26 Nov, headless-GPU verified) | light |
| B68 | Replicas: export fails on video - `export_mp4` (the real exporter) aborts with "A valid external Instance reference no longer exists" when a scaled, position-keyed H.264 clip is in the comp, while render_frame of the same frames works (suspect a VideoFrame closed while still bound via importExternalTexture in the export path; found replicating r07, ties into the EX plan) | ✅ (browser) | medium |
| B69 | Replicas: adjustment-layer masks - `editor.addMask` on an adjustment layer leaves the layer with no `masks` array (get_layer shows none), so an adjustment effect (glitch, RGB split) cannot be limited to a region; r01 f168-176 title glitch hits the whole frame (found replicating r01) | ✅ (headless-GPU verified, with B38) | light |
| B70 | Replicas: cursor rig robustness - `findCursorRig` (cursorRig.ts) finds the icon children only by the names arrow / hand / ibeam, so renaming them breaks cursorMoveTo / cursorClick / cursorIcon; a layer added at a later frame goes onto the first same-type track with free space (`ensureLayerHasTrack` findFirstFit) and renders under later shots' grounds (ties to B44). Both confirmed in source, not render-tested (found replicating r03 f1838-2589) | ✅ (Nov 2026, B67 follow-up: icons found by outline, agent.addCursor on top, agent.bringToFront) | light |
| B71 | Replicas: path stroke width profile - a path stroke has one width per layer: add taper / per-vertex width along the path (r03 S34 line fans merge into a tapering bundle, f3436-3525) (found replicating r03) | ⬜ (browser) | medium |
| B72 | Replicas: kit / measurement ergonomics - replica-kit `text({lineHeight})` writes `content.spans.0.style.lineHeight` but the renderer reads `animOverrides.lineHeight` (option silently ignored; write both); `measure_text` returns an ink box equal to the line box for VT323 (not tight to the glyph ink) (found replicating r01) | ✅ (Nov 2026, B67 follow-up: span lineHeight mirrored to the override, measure_text glyphInk) | light |
| B73 | Replicas: render defects to reproduce (low confidence) - `editor.setShapeDash` on a 1 px tall stroked rect or a 2-point open path renders nothing (r01 f206-300); a text selector with shape 'square', start 0 and keyed `end` hides almost every glyph (r01 probe3); transform.rotation keys on some 3D-toggled text layers do not render (r05 f21-32, probe6). Repro each in a headless gpu check before fixing (found replicating r01 r05) | ⬜ (browser) | light |
| B74 | Refs: conic (angular) gradient fill on shapes with a keyframable start angle - the spinning hue colour-wheel ring (conic exists only on text fills today) (r08) | ✅ (headless-GPU verified) | light |
| B75 | Refs: styled number counter on a text layer - count between values with decimals, thousands separators / K-M suffix, prefix / suffix, any font and style (italic), eased (r08 view multipliers, follower count) | ✅ (headless-GPU verified) | light |
| B76 | Refs: design-tool UI kit - pen / crosshair / rotate / direct-select cursor icons, a selection box with handles that follows a layer's bounds, anchor squares, live dX / dY / W / H / angle tooltip readouts, smart-guide labels (extends the B51 cursor rig) (r11) | ✅ (headless-GPU verified) | medium |
| B77 | Refs: text style keyframes - hold-keyed font family / weight / style switches on one text layer (type-style switcher) (r10) | ✅ (headless-GPU verified) | light |
| B78 | Refs: soft freeform matte - a blurred / feathered shape used as a track matte keeps its blur (flower-shaped soft reveal) (r10) | ⬜ (browser) | medium |
| B79 | Refs: person matte on footage (AI roto) - creator pops out over a divider (r09); fallback a pre-keyed stand-in clip | ⏭️ skip (superseded by B97) | **heavy** |
| B80 | Refs: outline text robustness - `editor.outlineTextLayer` on imported fonts, and glyphs with separate parts (i, j, !, :) keep the dot / second contour (r11, read in the code) | 🟡 multi-part glyphs fixed by B83 (even-odd contour fill); imported fonts still refused | light |
| B81 | Refs: 3D card swarm - one call builds ~16 flat UI cards + ~12 prompt pills as 3D layers at different depths under one cluster whose yaw orbits them (true 3D parenting), seeded no-overlap layout, placeholder UI cards or image / layer sources; pairs with a camera dolly / tilt (r10 S10, S9.E2) | ✅ (headless-GPU verified) | medium |
| B82 | Refs: typing prompt box - one-call editable prompt / search box (`agent.addPromptBox`): per-character typing schedule (cps / duration / explicit frames, eased rate), arrival colour (new glyphs pink -> white), gradient caret, send press + flash, chip row, slide-in / pop, centred typing, autoGrow, password mask (r10 S3 / S4 / S7 / S11 / S12, r06, r04) | ✅ (headless-GPU verified) | medium |
| B83 | Refs: arbitrary shape morph - SVG path poses, bezier point poses, layer-outline poses, morphs between outlines with different numbers of contours (holes / islands pair up or shrink / grow), even-odd contour fill (r10 blob -> logo morphs, r11 letter edits, F2 heavy morphs) | ✅ (headless-GPU verified) | medium |
| B84 | Replicas wave 3: track placement - a new layer (agent.addCardSwarm, agent.addPromptBox, a late import, a 1-frame layer) takes the top-most EXISTING track with room at its time range, so it can draw under layers created after it or under a shot's full-frame ground (r06 cursor, r07 clips, r09 alpha clip, r10 swarm + prompt box); workaround `agent.bringToFront` right after creating it | ✅ (Nov 2026, engine session 27 Nov, headless-GPU verified: new layers land above every clip visible in their range, agent.setClipTiming re-drops a clip that jumps; the kits already stacked on top) | medium |
| B85 | Replicas wave 3: precomp-wrap robustness - `agent.applyLayerEffects` on a layer whose in / out are already set or that starts after frame 0 hides it or plays its contents late by that start and drops its parent; bulge sign flips on a wrapped layer; faint comb pattern on liquid-drip stream edges (r01, r05, r09); workaround: wrap while the layer starts at 0, then re-time the precomp | ⬜ | medium |
| B86 | Replicas wave 3: cloner on a tilted orbit - the cloner applies scale before rotation (a squashed rotating cloner spins a rigid ellipse), the radial start angle is not keyframable, and addMask / setTrackMatte on a cloner do nothing (r08 24 chips on a tilted ring, back half behind the statue); fallback hand-keyed 3D chip cards | ⬜ | medium |
| B87 | Replicas wave 3: design-kit units and targets - agent.addReadout shows comp px (the reference shows artboard units on a zoomed canvas) and clips longer values; addSelectionBox / addReadout reject text layers; a selection box is 10 layers and anchor squares one layer per vertex (r11); see B80 for outlineTextLayer on imported fonts | ⬜ | light |
| B88 | Replicas wave 3: small API / render defects - setTextCounter drops a label's prefix / suffix when the number span merges back (r08); trim paths no-op on circle layers (r01); setShapeDash no-op on rectangles (r09); a named track matte breaks after a later import lands on the matted clip's track (r07); radial gradient position 100 = bbox corner, so a circle shows a disc edge (r08); MCP responses garble non-ASCII text (U+00B7 read back as U+00C2 U+00B7) (r08); thermalVision / gradientMap / duotone palettes not parameterised (r09); agent.addPromptBox is single-line (r10); agent.addCursor pre-scales its group by size / 20 (r10) | ⬜ | light |
| B89 | Replicas wave 3: exporter colour on gradient grounds - export_mp4 renders blue radial / linear gradient background layers with a visibly violet, banded centre that render_frame did not show (r03 S1 / S7 / S10 / S11 / S21, fg 0.81 -> 0.73 on S7 with no build change; evidence artifacts/replicas/r03/w3diag/s7.png); also cloner copies ignore motionBlur (r04 photo ring) | ✅ (Nov 2026, engine session 27 Nov: the tint was a BT.601 decode of BT.709 video in the compare tooling, not the exporter (fixed in compare_replica.py stills + the reference extractor); cloner copies now streak along their own paths, headless-GPU verified) | medium |
| B90 | Impact track: content-layer blend modes Add / Screen / Multiply on image, video, precomp, particle, shape, text (scoped slice of B11c-gpu) | ✅ (browser; headless-GPU verified, `gpu:blend` 62/62; in-app eyeball owed) | **heavy** |
| B91 | Impact track: finishing effects - effect stack on video, shockwave ring, halation, low-res upscale + sharpen, spin blur, grain v2, keyframeable filters / blur centre | ✅ (browser; headless-GPU verified, `gpu:impact-effects` 34/34; in-app eyeball owed) | medium |
| B92 | Impact track: Impact Shake keyframe assistant (decaying, directional recoil) + recipe | ✅ (`verify:impact-shake` 31/31, review fixes applied) | light |
| B93 | Impact track: audio toolkit - SFX synth, extracted audio assets, video-audio sync fixes, per-layer gain, lookahead limiter | ✅ (`verify:sfx-synth` 13 + `verify:limiter` 8 + `verify:video-audio` 10; `gpu:audio` 11/11 through the real exporter; in-app listen owed) | medium |
| B94 | Impact track: Scene3D layer foundation (real 3D: meshes, lights, orbit camera, scene time) | ✅ (`verify:scene3d-core` 26/26; resolves + persists + agent-drivable, drawn by B95) | **heavy** |
| B95 | Impact track: Scene3D GPU render (depth + MSAA mesh pass, lighting, premultiplied composite) | ✅ (browser; headless-GPU verified, `gpu:scene3d` 39/39 + `verify:scene3d-render` 17; review fixes: masks + corner pin on a scene; in-app eyeball owed) | **heavy** |
| B96 | Impact track: Scene3D content kit - low-poly humanoid + pose rig, rifle, casing physics, extruded 3D text, debris, muzzle flash | ✅ (headless-GPU verified, `gpu:scene3d-kit` 23/23 + `verify:scene3d-kit` 25; in-app eyeball owed) | **heavy** |
| B97 | Impact track: video matting - person silhouette matte bake + one-click track matte (supersedes B79) | ✅ (browser; headless-GPU verified, `gpu:matte` 12/12 + `verify:matte-bake` 15; founder clip run local; in-app eyeball owed) | **heavy** |
| B98 | Impact track: optical-flow slow motion - dense flow + interpolated-frame bake used by time remap | ✅ (browser; headless-GPU verified, `gpu:flow-bake` 11/11 + `verify:optical-flow` 21; founder clip run local; in-app eyeball owed) | **heavy** |
| B99 | Impact track: point tracker - track a point, bake to keyframes / match-move (supersedes B27-track) | ✅ (browser; headless-GPU verified, `gpu:tracker` 11/11 + `verify:tracker` 19; founder clip run local; in-app eyeball owed) | **heavy** |
| B100 | Impact track: depth from a single frame + Scene3D depth plane (2.5D parallax) | ✅ (browser; headless-GPU verified, `gpu:depth-plane` 25/25 + `verify:depth-plane` 20; founder frame run local; in-app eyeball owed) | **heavy** |
| B101 | Impact track: fracture / shatter render (supersedes B23-render) | ✅ (browser; headless-GPU verified, `gpu:shatter` 30/30 + `verify:destruction` 20; in-app eyeball owed) | medium |
| PB1 | Playback: decoded-frame LRU on the mediabunny path (backward/oscillating scrubs hit the cache instead of re-walking the GOP) | ✅ | medium |
| PB2a | Playback: keyframe-snap-then-refine on far seeks (kills the scrub freeze) | ✅ | medium |
| PB2b | Playback: real half-res proxy decode (cuts 4K upload/convert cost during scrub) | ✅ | heavy |
| PB3 | Playback: frame-keyed resolve memoization (coarse whole-frame memo shipped; per-layer dirty-skip deferred) | ✅ | heavy |
| PB4a | Playback: proxy-planning policy (which footage gets a proxy; target dims + GOP) | ✅ | light |
| PB4b | Playback: background low-res proxy transcode + fail-open preview routing (fresh-import, in-session) | ✅ | heavy |
| PB4c | Playback: persist the proxy to OPFS (survive reload; apply to reloaded projects instead of re-transcoding) | ✅ | medium |
| PB5a | Playback: global decode-cursor budget (fail-open; prevents black frames with many clips) | ✅ | medium |
| PB5b | Playback: adaptive prefetch lookahead + cursor-pool-sizing (NOT fail-open; invariant-constrained) | ⬜ (browser) | medium |
| PB6 | Playback: filmstrip/thumbnail decode lane separation + OPFS sprite-sheet cache | ✅ (browser scrub-test owed) | medium |
| PB7 | Playback: range-stream URL assets (UrlSource) + pure chunk-range planner | ✅ | medium |
| PB7-gpu | Playback: zero-copy importExternalTexture upload for playing frames (texture_external pipeline fork) | ⬜ (browser) | **heavy** |
| PB7-lazy | Playback: lazy CustomSource chunked-local read (wire the chunk-range planner into decode) | ⬜ (browser) | medium |

---

## B1 - Easing engine core ✅ DONE
**Delivers:** true Penner family + Back/Elastic/Bounce eases; `Keyframe.easing`; one canonical `segmentProgress` shared by renderer + graph editor; fixed the render-read-both-handles-off-start bug and the `handle||default` zero-clobber. **Categories:** 1. **Files:** `core/easings.ts`, `core/keyframeEase.ts`, `core/interpolation.ts`, `core/types.ts`, `InterpolationGraph.tsx`, `store/editor.ts` (`setKeyframeEasing`), `menuDefinitions.ts`. **Verify:** `verify:easing` (19 checks).

## B2 - Graph Editor Pro ✅ DONE
**Delivered:** **Speed Graph** toggle (read-only velocity-over-time curve - the derivative of the value curve, with its own value/s scale, a zero line, and keyframe ticks) beside the Value Graph; the numeric handle strip now shows the **AE Keyframe-Velocity model** - **Influence %** and **Speed (value/s)** for the In and Out sides (round-trip-safe converters in `core/keyframeEase.ts`); **F9 / Shift+F9 / Ctrl+Shift+F9** easy-ease hotkeys on the current keyframe selection; `setKeyframeInterpolation` now clears any named ease so Linear/Ease/F9 correctly override an elastic/bounce. **Files:** `core/keyframeEase.ts` (influence↔handle helpers), `InterpolationGraph.tsx`, `App.tsx` (F9), `store/editor.ts`, `menuDefinitions.ts` (exported ease constants), new `ui/panels/keyframeSelection.ts` (shared selection resolver). **Verify:** `verify:easing` (now 22 checks - incl. influence↔handle round-trip). **Deferred:** dragging on the Speed Graph itself (read-only for now).

## B3a - Spatial motion path ✅ DONE
**Delivered:** ordinary position keyframes now travel a **curved path through space** (arc-length-parameterized cubic bezier, so eased time = constant speed along the arc), separate from temporal easing. `Keyframe.spatialIn/spatialOut/spatialMode`; a pure `core/positionPath.ts` (bezier + arc-length reparam + auto-tangents); `interpolation.ts` uses it for any position segment carrying tangents (every other vec2 property is untouched). Keyframe context menu → **Motion Path: Smooth (Auto Bezier)** / **Linear** (`setKeyframeSpatialMode`, auto-computes smooth tangents from neighbours). The "Show Motion Paths" overlay draws the curved path for all layers and **per-frame spacing dots** for the selected layer (capped at 240) - the velocity/weight X-ray. **Verify:** `verify:spatial-path` (7 checks - endpoints, constant-speed arc-length, straight-vs-curved, auto-tangent smoothness). **Categories:** 1.

## B3b - Motion-path tangent handles + roving ✅ DONE
**Delivered:** **draggable spatial tangent handles** on the selected layer's position path (`PositionPathOverlay.tsx`) - plain drag keeps the handle mirrored (smooth), Alt-drag breaks it (independent); Auto→Bezier on first drag; one undo entry per drag (batched `updateLayerProperty` + `commitDrag`). **Roving** via `roveKeyframesAcrossTime` (redistributes the middle position keyframes' frames by arc length so speed is constant along the whole path - a keyframe-assistant retiming, no eval change), on the "Motion Path (Spatial)" context group alongside Smooth/Linear. Engine helpers `segmentArcLength` + `framesFromCumLengths` in `core/positionPath.ts`. **Verify:** `verify:spatial-path` (now 11 checks - adds arc-length + roving distribution). **Categories:** 1. **Deferred:** Separate Dimensions → B3c (a data-model change, kept separate to stay bulletproof).

## B3c - Separate dimensions ✅ DONE
**Delivered:** **Separate Dimensions** - position can split into independent X / Y scalar curves (`AnimatableProperty.separated` + `keyframesX`/`keyframesY`), each with its own keyframes/timing/easing. `evaluateProperty` branches on `separated` so ALL read-sites (inspector, overlays, snapping, renderer) get the separated position for free - no call-site refactor. `toggleSeparateDimensions` (motion-preserving: split bakes byte-identical per-axis curves, re-couple merges the union of frames) + `addSeparatedKeyframe`; pure split/merge/eval in `core/separateDimensions.ts`; round-trips through `validation.ts`. Inspector shows a Separate/Combine toggle + independent X/Y rows when separated; the combined Position track is hidden from timeline/graph while separated (per-axis timeline/graph editing = a later follow-up - edit X/Y in the Inspector), and spatial motion-path handles are combined-mode only (mutually exclusive). **Verify:** `verify:separate-dims` (7 checks - split preserves motion byte-stable, independence, merge/round-trip). **Categories:** 1. **(B3 fully complete.)** **Categories:** 1 (*Separate Dimensions*). **Depends on:** B1/B3a (✅). **Perf:** light - pure eval; a data-model change touching the Transform model, the position evaluator, the inspector position row, the keyframe timeline/graph property extraction, and serialization/validation (so it round-trips). **Likely files:** `core/types.ts` (separated position representation / `dimensionsSeparated` flag + `positionX`/`positionY` props or equivalent), `core/interpolation.ts`, `store/editor.ts` (separate/re-couple action that bakes the current path into per-axis keyframes), `Inspector.tsx` + `keyframeSelection.ts`/`InterpolationGraph.tsx`, `project-system/services/validation.ts`. **Verify:** `verify:separate-dims` (X and Y evaluate on independent curves/timings; separate→re-couple round-trips the sampled motion).

## B4a - Composition motion-blur finishing ✅ DONE
**Delivered:** composition-level **Shutter Angle** (global streak master; per-layer shutter is now a relative factor, so existing projects render identically - verified), **Shutter Phase** (0 centres / − trails / + leads, via a new `u.phase` sample offset in the blur shader), and **Samples** (full-quality target, still scaled down by preview quality) - all in Composition Settings. Pure maths in `core/shutter.ts`; `ResolvedMotionBlur.phase`; `computeMotionBlur` takes the comp shutter; renderer BlurU `_pad`→`phase`; `getMotionBlurSamples(quality, base)` threads comp samples in `Viewport` + `ReviewViewport`. **Verify:** `verify:shutter` (5 checks - non-breaking default, global scaling, clamp, phase sign; the WGSL blur is browser-verified). **Categories:** 1.

## B4b - Keyframe assistants (Smoother + Wiggler) ✅ DONE
**Delivered:** **The Smoother** (`smoothKeyframes`) rounds jittery selected keyframe VALUES with a weighted moving average, pinning the endpoints; **The Wiggler** (`wiggleKeyframes`) adds seeded organic tremble (±amplitude) to the interior selected values - deterministic given (selection, amplitude, seed), the menu rolls a fresh seed each apply. Both handle number + vec2 (per component; X/Y wiggle independently). Pure ops in a new leaf module `core/keyframeAssistants.ts` (no `interpolation` import, so it's harnessable - house `mulberry32`); two undoable store actions via `mapKeyframesByPath`; exposed in the keyframe context menu's Multi-Keyframe group ("Smoother (round values)" / "Wiggler…"). Both need ≥3 selected keyframes (bake a held range first for a dense wiggle). **Verify:** `verify:keyframe-assistants` (9 checks - roughness reduction + endpoint pinning; seed-determinism, amplitude bound, per-component vec2). **Categories:** 1. **(B4 fully complete.)** Motion Sketch (live gesture capture) intentionally deferred - a distinct interaction feature, not a keyframe-array op.

## B5a - Time-remap model + speed ramps + Exponential Scale ✅ DONE
**Delivered:** animated **Time Remap** on video layers - `VideoLayer.video.timeRemap` (an `AnimatableProperty` whose value is SOURCE seconds). `resolveVideoLayer` now routes through a pure `core/timeRemap.ts` (`linearSourceSeconds` / `sourceFrameFromSeconds`, byte-identical to the old constant-rate path) and, when a remap curve is present, evaluates it - superseding playbackRate/reverse/freeze. **Speed ramps** come for free by easing the remap curve (B1 easing + graph editor); freeze = flatten, reverse = descend. Enabling seeds an identity curve (2 keyframes) so nothing changes until shaped (`setVideoTimeRemap`, motion-preserving). **Exponential Scale** added to the pure `core/keyframeAssistants.ts` (`exponentialScaleSelected` - geometric ramp, constant ratio/frame, per-component vec2, linear fallback for non-positive) + `exponentialScaleKeyframes` store action + context-menu item. Inspector video section gets a Remap On/Off toggle + a keyframable "Src s" control; round-trips through `validation.ts`. **Verify:** `verify:time-remap` (7 checks - byte-identical linear mapping, reverse descends, identity seed, exponential constant-ratio/monotonic). **Categories:** 2 (+ Cat-1 tail: Exponential Scale). **Deferred:** frame-mix blending → B5b.

## B5b - Frame-mix frame blending ✅ DONE
**Delivered:** **Frame Mix** for retimed/slowed video - a `video.frameBlend` toggle. `resolveVideoLayer` computes the fractional source position (`frameBlendSplit` in `core/timeRemap.ts` → frameA/frameB/mix), and `resolveFrame` **expands** a frame-blended clip into a second resolved video layer at frameB drawn on top at opacity = mix - a cross-dissolve through the EXISTING image pipeline (the cloner-stamp pattern; a synthetic `id:fb` keys its own decoded texture). **No shader / bind-layout change**, so no risk to the shared render path; when off (default) resolve is byte-identical. `mix` is 0 on an exact frame or at the last frame, so a blend never invents content past the source. Round-trips via `validation.ts`; Inspector video section gets a Frame Mix On/Off toggle. **Verify:** `verify:time-remap` extended (4 frameBlendSplit checks - straddling frames + mix, exact→0, last-frame clamp, before-start/NaN). **Perf:** decodes one extra source frame per blended layer (opt-in). **Categories:** 2, 1. **Browser-gated:** the actual two-frame decode + composite is WebCodecs/WebGPU - the split math is harnessed; the visible blend needs a browser eyeball.

## B6a - Optical-flow retiming foundation ✅ DONE
**Delivered:** the node-verifiable foundation for optical-flow retiming. `video.retimeInterp: 'mix' | 'flow'` (default mix) - a per-clip Interpolation selector (Mix / Optical Flow) in the Inspector, shown when Frame Mix is on and **honestly labelled** that Optical Flow currently previews as Mix until the GPU pass (B6b) is wired. Pure `core/opticalFlow.ts` (`warpT`, `flowFieldKey` - a per-frame-pair/resolution/quality cache key so flow isn't recomputed on scrub, `shouldWarp`); `ResolvedVideo.interp` carries the mode; round-trips via `validation.ts`. **Audit finding:** the engine has NO compute infrastructure, so B6b will do flow as iterative ping-pong FRAGMENT passes + a precomp-style warp pre-pass (reusing the Kawase N-pass + `ensurePrecompTexture` patterns, no shared-render-path change). **Verify:** `verify:optical-flow` (warpT clamp, cache-key distinctness, shouldWarp truth table). **Categories:** 2, 1.

## B6b - Optical-flow GPU estimator + warp pre-pass ✅ DONE (shader browser-verify-pending)
**Delivered:** the **motion-compensated warp** for `interp:'flow'` slow-mo. `engine/video/opticalFlow.ts` holds a single-pass gradient (Lucas-Kanade-style) WGSL shader (`FLOW_WARP_SHADER` + `FLOW_UNIFORM_SIZE`, plain string, no GPU calls → type-checks in CI): per pixel it estimates a small local flow from spatial+temporal luma gradients, samples frameA forward along `t`·flow and frameB backward along `(1−t)`·flow, cross-fades by `t` (identity at t=0/1). `renderer.ts` builds the pipeline **lazily and guarded** (`ensureFlowWarp` - `pushErrorScope('validation')` + async `popErrorScope` disables on a bad shader; try/catch on build) and runs `tryFlowWarp` in its **own encoder+submit** into a pooled per-layer texture (`ensureFlowTexture`, sized to texA's actual pixel dims so the `uv=pos.xy/dims` identity mapping holds); frameB is decoded into a synthetic `${id}:fbw` cache slot. In the video loop the warped view **replaces** the crisp texture at bind slot 2 only when `interp==='flow' && sourceFrameB!=null && blendMix`; **any** failure (texB not decoded yet, pipeline null, exception) returns null → falls back to the crisp frameA. `interpolation.ts` skips the B5b `:fb` cross-dissolve overlay when `interp==='flow'` (the warp already blends both frames in one texture - no double-composite). **Opt-in, off by default** - non-flow video is byte-identical. **Perf:** one extra fullscreen-triangle pass + one decoded-frame texture per active flow layer. **⚠ The WGSL is browser-verify-pending** - WGSL neither compiles nor runs here (tsc/build/harness don't check shader bodies); the flow *look* and shader validity must be confirmed in a WebGPU browser. Safe by construction: guarded init + frame-A fallback means a broken/invalid shader can never break the renderer or existing (mix/off) video. **Files:** `engine/video/opticalFlow.ts` (NEW), `engine/renderer.ts` (`flowWarp`/`flowUniformBuf`/`flowTexPool` fields + `ensureFlowWarp`/`ensureFlowTexture`/`tryFlowWarp` + video-loop swap), `core/interpolation.ts` (`:fb` gated on `interp!=='flow'`). **Verify:** `verify:optical-flow` (pure helpers, unchanged, 3 checks) + all 62 harnesses green; shader is browser-verified. **Deferred to a later batch:** pyramidal/iterative flow (this is single-level → degrades to cross-dissolve for large motion), a flow-field `LruCache`, and **pixel/rendered motion blur on footage** (flow-driven blur pass) - none blocking; can fold into a B6c or the motion-blur batch.

## B6 - Optical-flow retiming & pixel motion blur
**Delivers:** motion-estimated in-between frames for **buttery slow-motion** (Twixtor/Kronos look) and **pixel/rendered motion blur** added to sharp footage. **Categories:** 2, 1. **Perf:** **HEAVY** - GPU optical-flow; needs its own profiling + LOD/preview-quality gating. **Likely files:** new `engine/video/opticalFlow.*` (WGSL), renderer hooks. **Verify:** `verify:*` for the flow-vector math where pure; browser-gated for the GPU pass.

## B7 - Procedural motion expressions
**Delivers:** complete the expression motion vocabulary - `loopOut/loopIn('offset')`, an **inertial bounce / spring** expression (auto overshoot-and-settle on any keyframes), `posterizeTime`, `valueAtTime`-based **lag/delay/follow** (secondary motion). **Categories:** 6, 1. **Depends on:** B1. **Perf:** worker-evaluated already; pure. **Likely files:** `expressions/worker.ts`, `expressions/types.ts`. **Verify:** `verify:expressions-motion` (offset loop continuity, bounce decay, lag offset).

## B8 - Shape motion completion ✅ COMPLETE (a–e) (SPLIT - audit found a foundational gap)
Audit (subagent) verdict: shape **paths are not keyframable** and there is **no per-frame path modifier stack**, so the whole set can't land in one prompt. Also already-built (don't rebuild): **merge/boolean** (`core/pathOps.ts`, destructive + compound, wired), **repeater** (the `src/cloner/` system already does layer-level radial/grid arrays of a shape - an *in-shape* Repeater operator is the only gap), and **gradient stroke** on SDF shapes (only the pen-path tessellation path lacks it). Split:

### B8a - Path modifier operators ✅ DONE
**Delivered:** a non-destructive **path modifier stack** on shape layers, applied at RESOLVE time so the existing polygon tessellator draws the result with **zero renderer change**. Pure ops in `core/shapeModifiers.ts` (leaf; imports only `core/bend`'s `evalCubic`): **Trim Paths** (draw-on - arc-length window with start/end/offset, wraps across the seam on closed paths, full window returns the original vertices byte-identical), **Offset Paths** (parallel inset/outset via outward miter bisector, miter-limit capped, winding-agnostic via centroid orientation), **Roughen** (subdivide + seeded per-normal displacement, frame-pure via house mulberry32). `ShapeModifier` union + `ShapeLayer.modifiers?` in types; `createShapeModifier` factory; `resolveShapeLayer` evaluates the stack (`resolveShapeModifiers` → `applyResolvedModifiers`) - **absent modifiers = byte-identical** (opt-in). Store: `addShapeModifier`/`removeShapeModifier`/`toggleShapeModifier` (undoable); params are AnimatableProperty edited through the generic `updateLayerProperty`/`addKeyframe` on `modifiers.<i>.<param>` dot-paths (so they **keyframe like any property** - animated draw-on/offset/roughen for free). Inspector "Path Modifiers" section (add Trim/Offset/Roughen, per-modifier eye-toggle + delete + param drags + Roughen reseed), shown on polygon shapes. Persistence via `ensureShapeModifiers` in validation.ts (structurally sanitized). **Scope:** polygon (pen-path) shapes only - SDF rect/circle/star modifier support needs a shapeToPathVertices conversion + render-path switch (a browser-verifiable follow-up). **Verify:** `verify:shape-motion` (17 checks: trim boundary/seam-wrap/empty/full, offset exact ±per-side + miter cap + identity, roughen determinism/bound/closed, stack compose + short-circuit). 64 harnesses total. tsc 0, lint 125, build ok.

### B8b - Shape morph + pucker/bloat + keyframable path ✅ DONE
**Delivered:** **animatable pen-path outline (shape morph)** + **Pucker & Bloat**, both pure and resolve-time (no renderer change - the tessellator draws the emitted `PathVertex[]`). In `core/shapeModifiers.ts`: `evalPathKeyframes` (at/beyond a pose → the pose's ORIGINAL bezier vertices byte-identical; strictly between poses → a morph), `morphPaths` (arc-length **resample both poses to a common point count** → index correspondence → lerp, so **different vertex counts morph** - square→triangle works), `resampleToN`, and `puckerBloat` (bows each edge out/in via `amount·sin(π·tLocal)` while anchors stay put - the flower/spike look, not a scale). Model: `PathKeyframe` + `PolygonShape.pathKeyframes?` (optional → static `vertices` unchanged when absent); `PuckerBloatModifier` added to the `ShapeModifier` union + `createShapeModifier`. Resolve: `resolveShapeLayer` evaluates the outline pose FIRST, then the modifier stack. Store: `addPathPose` (snapshot current vertices@playhead, replace any at that frame, sorted) / `removePathPose` (undoable); pucker keyframes via the generic dot-path actions. Inspector: "Path Animation" (Add Pose + pose list) and the Pucker row, on polygon shapes. Persistence: `pathKeyframes` in `ensureShapeGeometry`, pucker in `ensureShapeModifiers`. **Scope/limits:** morph correspondence is index-0 arc-length (a correspondence-offset control is a refinement); poses are snapshots of the editable base `vertices` (re-Add at a frame to update a pose); path-edit tools still edit the base, not per-pose (AE-style per-keyframe path editing is a later refinement). **Verify:** `verify:shape-motion` extended to **29 checks** (pucker sign/anchors, morph endpoints/midpoint/identity, evalPathKeyframes at-pose/between/clamp/hold/different-counts). tsc 0, lint 125, build ok, 64 harnesses.

### B8c - Dashed strokes ✅ DONE (gradient-stroke split to B8e)
**Delivered:** **dashed & dotted strokes** on pen-path (polygon) shapes, with an **animatable dash offset** (marching ants). A stroke-rendering audit found the pen-path stroke is CPU-tessellated `[x,y,r,g,b,a]` quads in one draw (`engine/pathTessellation.ts`), so dashing is **pure geometry, no shader**: the pure `dashPath` (in `core/shapeModifiers.ts`) splits the outline into the pattern's "on" runs by arc length (SVG semantics - odd arrays doubled, `dashOffset` shifts the pattern; the FILL is untouched), and `tessellatePath` strokes each dash run as an open sub-path (caps apply) through the **existing** pipeline. Model: `PolygonShape.strokeDash?: number[]` + animatable `dashOffset?`; `ResolvedShape.dashArray`/`dashOffset`; threaded via `TessellateOptions` + folded into the tessellation cache signature so dashed geometry re-tessellates on change. Store `setShapeDash` (undoable, auto-creates the animatable offset on enable); offset keyframes via the generic `shape.dashOffset` dot-path. Inspector "Dashes" presets (Solid/Dashed/Dotted/Dash-dot) + Dash Off drag. Persistence in `ensureShapeGeometry`. **Verify:** `verify:shape-motion` extended with 6 dash checks (counts/positions, offset shift, empty passthrough, odd-array doubling, dash lengths, closed perimeter) → **35 checks total**; the render is the existing proven pipeline (no new GPU). tsc 0, lint 125, build ok, 64 harnesses. **Fully bulletproof / node-verifiable** - nothing browser-gated here.

### B8d - In-shape Repeater operator ✅ DONE
**Delivered:** AE's per-shape **Repeater** - N accumulated copies of a shape (radial arrays, spirals, ladders) with an opacity ramp. Pure `repeaterTransforms` (in `core/shapeModifiers.ts`) computes each copy's offset/rotation/scale/opacity, accumulating the per-copy delta UNDER the growing rotation+scale (copy i offset = Σ_{k<i} scale^k·R(k·rot)·offset) - so rotation fans a radial array and scale makes a spiral, exactly like AE. Expanded at **resolve time** into N resolved shape layers reusing the SAME resolved geometry at accumulated transforms (the cloner-stamp / frame-mix pattern) - **no renderer change**; absent/disabled → a single byte-identical shape. Works for **every** shape type (rect/circle/star/polygon). Model: `ShapeRepeater` + `ShapeLayer.repeater?`; `createShapeRepeater` factory; `MAX_REPEATER_COPIES=300` cap. Store `toggleShapeRepeater` (undoable); params keyframe via the generic `repeater.<param>` dot-paths. Inspector "Repeater" toggle + Copies/Offset X·Y/Rotation/Scale/Start·End Opacity drags. Persistence via `ensureShapeRepeater`. **Perf note:** each copy tessellates independently (distinct layer id) - identical geometry, so N copies = N tessellations; fine for typical counts, a shared-buffer instanced draw is a future optimization. **Verify:** `verify:shape-motion` +5 repeater checks (count 0/1, linear march, radial 90°, spiral scale, opacity ramp) → **40 checks total**. tsc 0, lint 125, build ok, 64 harnesses.

### B8e - Gradient strokes on pen paths ✅ DONE
**Delivered:** the multi-layer gradient **stroke** on pen-path (polygon) shapes (`strokeMaterialConfig` → `ResolvedShape.stroke` was already resolved for polygons but ignored by the path pipeline; SDF shapes already rendered it). Took the audit's **CPU-bake (Option A)** - no shader change: pure `core/fillSampler.ts` (`sampleResolvedFill`) is a faithful port of the shape gradient shader (`gradientT`/`sampleGradientLayer`/`sampleFill`/`blendChannel`/`blendRGB`, all 12 W3C blend modes), and `pathTessellation.ts`'s `buildStroke`/`addJoin`/`addCap` now take a per-vertex `colorAt` - for a gradient stroke it samples the resolved fill at each stroke-vertex's **box-uv** (same bounding-box mapping SDF shapes use), so the baked stroke matches an SDF shape's gradient (Gouraud-interpolated across the dense per-segment quads). Flat strokes pass `() => strokeColor` → **byte-identical**. Threaded via `TessellateOptions.strokeFill` + folded into the tessellation cache signature; renderer passes `s.stroke`. **No new UI** - the existing Material panel already sets a stroke gradient on any shape. Composes with dashes (each dash run is gradient-stroked). **Quality note:** per-vertex Gouraud (not per-pixel); a WGSL `sampleFill` port into `PATH_SHADER` + uv attribute would make it per-pixel exact (browser-gated) - a future upgrade, not needed for correctness. **Verify:** new `verify:fill-sampler` (8 checks: solid, linear/radial stops, clamp, single-stop, multiply blend, transparent). tsc 0, lint 125, build ok, **65 harnesses**. **Fully node-verifiable** - the sampler math is proven; only the on-GPU Gouraud *look* is browser-verified.

**B8 is now COMPLETE (a–e): trim/offset/roughen modifiers, shape morph + keyframable path + pucker/bloat, dashed strokes, in-shape Repeater, gradient strokes.**

## B9 - Kinetic typography completion ✅ COMPLETE (a–d) (SPLIT)
Audit: a strong range-selector + text-animator core already exists, with per-glyph animation done via **stamp expansion** (`expandTextGlyphs` splits a text layer into one 1-char `ResolvedLayer` per glyph - like the cloner, ZERO renderer changes; single visual line only, glyph x/y from canvas measurement = browser-gated placement). So type-on/cascades are new PRESETS, decode is a pure content-swap through the existing stamps, and the remaining pieces (path/3D/blur) are render-gated. Split accordingly.

### B9a - Motion presets + Decode/scramble ✅ DONE
**Delivered:** (1) **Preset library** on the existing animator engine - `type-on` (typewriter, `square` selector + opacity), `cascade up by word`, `slide in`, `rise by line`, `tumble in` (+ the shipped fade-in/pop-in) in `core/textAnimatorPresets.ts`, surfaced as one-click "+" buttons in the animator editor. Pure/config-only, proven by the existing preset path. (2) **Text Decode / scramble** - new pure `core/textDecode.ts` (`decodeContent`/`decodeCharAt`/`scrambleCharAt`/`isGlyphRevealed`): unrevealed glyphs flicker through a seeded charset and lock left→right as `progress` (0..1, keyframed) sweeps; **frame-deterministic** (hash of index+time-bucket, no Math.random/Date). `TextDecode` type + `TextLayer.decode?`; `createTextDecode` factory; wired into `expandTextGlyphs` (swaps the SHOWN char per stamp - advances/positions still use the real char so glyphs flicker in place; **no renderer change**). Decode section in `TextAnimatorEditor` (enable, reveal start/duration, flicker frames, seed+reseed, charset), persisted via `ensureTextDecode`. **Verify:** new `verify:text-kinetic` (9 checks: full-reveal passthrough, all-scrambled charset membership + spaces preserved, left→right prefix lock, reveal monotonicity, determinism, time-bucket flicker/hold, seed variation, empty-charset guard). tsc 0, lint 125, build ok, **66 harnesses**. Fully node-verifiable (glyph placement browser-gated as before).

### B9b - Text on a path ✅ DONE
**Delivered:** glyphs flow along a referenced MotionPath with optional tangent orientation. New pure `core/textPath.ts` (`totalPathLength`, `pointAndAngleAt`, `glyphPathFraction`) - a self-contained cubic sampler with **TRUE arc-length reparameterization** (a dense LUT), so glyphs are **evenly spaced** (a straight 2-node path doesn't bunch them, unlike motionPath.ts's parameter-space walk). It imports no interpolation engine → node-harnessable. `TextPathBinding` + `TextLayer.textPath?` (pathId → a `composition.motionPaths` entry, interpreted in the layer's LOCAL space; align + margin). Wired into `expandTextGlyphs`: each glyph's along-text center distance → arc fraction → path point + tangent, replacing the linear x/y; the pivot offset + `composeTransforms(world, …)` apply the layer transform identically (no renderer change). Picker UI in `TextAnimatorEditor` (path dropdown labeled by owning layer, margin, align toggle); persisted via `ensureTextPath`. **Perf:** medium; the placement maths is unit-tested, exact on-canvas placement is browser-eyeballed (glyph advances come from canvas measurement - same class as the existing cascades). **Verify:** `verify:text-kinetic` +5 path checks (arc length, horizontal/vertical position+tangent, fraction mapping+clamp, glyph-maps-onto-path) → **14 checks**. tsc 0, lint 125, build ok, 66 harnesses.

### B9c - Per-character 3D rotation ✅ DONE
**Delivered:** per-glyph out-of-plane spin (X/Y) on a 3D text layer. **No new shader, and - it turned out - no `worldMatrix` needed**: `writeCard3D` builds the card MVP directly from `layer.transform` (rotationX/Y/positionZ) + `layer.is3D`. Extended `TextAnimatorDelta` (`rotationX?`/`rotationY?`) + `GlyphDelta` (`rx`/`ry`, accumulated) - pure; the stamp now sets `rotationX = rx`, `rotationY = ry` (was hardcoded 0), `composeTransforms` adds the layer's own 3D rotation, and stamps get `is3D` from the text layer so `writeCard3D` fires under the active camera. Editor gains 3D Rot X/Y fields; delta persists via the existing wholesale cast. **Perf:** medium; delta math node-verified (`verify:textanimator` +1 → 12), the 3D visual browser-eyeballed (reuses the proven 3D card path).

### B9d - Per-glyph blur-in ✅ DONE
**Delivered:** blur-in cascade (glyphs resolve from blurry). Turned out to need **no new render**: every expanded layer already carries its `blur` into the draw (`blurFx = expandedLayers[i].blur`) and the existing per-layer blur pipeline renders each text stamp. Added `TextAnimatorDelta.blur?` + `GlyphDelta.blur` (accumulated, clamped ≥0); `expandTextGlyphs` builds a per-stamp gaussian `ResolvedBlur` = base blur + the glyph's accumulated blur (absent → the shared base is untouched). New `blur-in` preset + a Blur field in the editor. **Perf:** medium (one blur pass per blurry glyph via the existing pipeline). **Verify:** `verify:textanimator` +1 (13 checks). tsc 0, lint 125, build ok, 66 harnesses.

**B9 COMPLETE (a–d): type-on + cascade presets, Decode/scramble, text-on-path, per-char 3D rotation, per-glyph blur-in.**

## B10 - Masks / track mattes / roto completion (SPLIT)
Audit: FlashFX masks are **analytic/parametric SDF primitives** (rectangle/ellipse/star/polygon with animatable position/size/rotation + a **single** feather scalar) - NOT freeform `PathVertex[]` outlines, no per-vertex feather, no mask blend mode, no track mattes, no roto. So several asks are blocked at the DATA MODEL + need new shaders (browser-gated). Only mask-reveal wipes are pure/complete on the existing render. Split:

### B10a - Mask reveal wipes ✅ DONE
**Delivered:** one-click **iris + directional wipe** reveals that keyframe an EXISTING mask's position+size so the masked content wipes on over ~1s from the playhead (the mask's current size is the fully-revealed end state). Pure `core/maskReveal.ts` (`buildMaskReveal`, `MASK_REVEAL_KINDS`: iris-in, wipe →/←/↓/↑) - each collapses the mask to a sliver/point anchored to the right edge and grows it back, so the reveal uses the **shipping SDF+feather mask shader with no engine change**. Store `applyMaskReveal` (undoable; sets position/size keyframes + clears invert); a "Reveal" dropdown in the Inspector Masks section. **Verify:** new `verify:mask-reveal` (8 checks: end==current, per-kind edge anchoring, growth/monotonicity, 1-frame guard). tsc 0, lint 125, build ok, **67 harnesses**. Fully node-verifiable (drives the proven mask render).

### B10b - Track mattes ✅ DONE (foundation; composite pass browser-gated)
**Delivered:** the track-matte **data model + pure resolver + authoring UI + persistence** - a layer is matted by the layer directly above it, modes **alpha / alpha-inverted / luma / luma-inverted**. Pure `core/trackMatte.ts` (`pairTrackMattes` - pairs each matted layer with the layer above, marks the source consumed, deterministic; `matteFlags` → luma/invert for the shader). `Layer.trackMatte?: TrackMatteMode` on the masked layer types; resolveFrame records `matte`/`consumedAsMatte` on the paired `ResolvedLayer`s (**metadata only - rendering byte-identical**, a no-op when no layer uses a matte). Store `setTrackMatte` (undoable); a Track-Matte dropdown in the Inspector Layer section; persisted in `baseFields`. **Verify:** `verify:mattes` (7 checks: pairing = layer above, consumed source, topmost-ignored, per-mode, dedupe guard, matteFlags). **Browser-gated remainder (B10d):** the composite pass - render the matte source to an isolated texture (renderer.ts ~4224/4500 `layerTex` plumbing) and multiply the matted layer's alpha by the matte's alpha/luma; skip `consumedAsMatte` draws. tsc 0, lint 125, build ok, 68 harnesses.

### B10c - Freeform mask paths + per-vertex feather ✅ DONE (foundation; coverage shader browser-gated)
**Delivered:** the **data model + pure resolver** for freeform (bezier-outline) masks with animated shapes and per-vertex feather. `Mask` gains optional `vertices?: PathVertex[]` / `pathKeyframes?: PathKeyframe[]` / `feathers?: number[]` (additive - **no `MaskType` change, so no cascade**; existing parametric masks untouched). Pure `core/maskPath.ts` (`resolveMaskVertices` - animated outline via **B8b `evalPathKeyframes`** reuse, static fallback; `resolveMaskFeathers` - per-vertex feather padded/clamped to the fallback). `resolveMask`/`resolveMasks` attach the evaluated `vertices`/`feathers` to `ResolvedMask` when present; persisted in `ensureMasks`. **Verify:** `verify:mask-path` (7 checks: static/empty, at-pose/between morph, feather fallback/per-vertex/clamp). **Browser-gated remainder (B10d):** a freeform-polygon **coverage shader** (the shipping mask primitives are analytic SDFs and can't draw an arbitrary outline) + the authoring UI to draw path masks. tsc 0, lint 125, build ok, 69 harnesses.

### B10d - Track-matte RTT composite (pure math ✅; multipass render browser-gated) (SPLIT - freeform coverage -> B10d-mask)
**Coverage math shipped (harnessed):** `core/trackMatte.ts` gained `matteLuma` (Rec.709) + `matteCoverage(srcAlpha, srcLuma, {luma,invert})` (alpha/luma pick + invert + clamp) - the exact expression the WGSL composite must implement (single source of truth). `verify:mattes` extended to 10 checks. B10b's pairing + `matteFlags` + the ResolvedLayer `matte`/`consumedAsMatte` metadata already shipped.

**Render deferred to a BROWSER SESSION (not blind):** unlike the additive/isolated GPU batches (vignette/glitch/hsl/motionTile/beam), the track-matte composite RESTRUCTURES the shared multipass compositor - it can't be safely built blind. Audit-confirmed plan (renderer.ts): gate on `hasMatte = frame.layers.some(l => l.matte)` (byte-identical without mattes); add `if (layer.consumedAsMatte) continue;` in the bucketing loop (~3881, next to the adjustment/beam skips) so the source doesn't double-draw; force the multipass encoder path; per matted pair, render the matte SOURCE and the MATTED layer into isolated textures (reuse `ensureBlurTextures`' `layerTex` + one added pooled texture, or `ensurePrecompTexture`), then a NEW small fullscreen composite pipeline (modeled on `blitPipeline`: 2 texture bindings + a flags uniform) multiplies the matted alpha by `matteCoverage` and draws 'over' into `sceneView` AT THE MATTED LAYER'S SLOT. Watch-items the audit flagged (why it needs live verification): painter-order insertion + premultiplied-alpha parity with the existing `layerTex`->`sceneTex` path. No primary pipeline/shader edits - contained to matted frames.

### B10d-mask - Freeform-polygon mask coverage shader + path-mask UI ✅ DONE (headless-GPU verified; in-app eyeball owed)
**Delivers:** the render for B10c's freeform masks. The shipping mask path is analytic SDF only (`MASK_WGSL`: rect/ellipse/star/regular-ngon in a fixed 12-float/mask uniform); an arbitrary `ResolvedMask.vertices`/`feathers` outline needs either a WGSL winding/point-in-polygon loop over a NEW per-mask vertex storage buffer (variable length -> new bind-group entry + count/offset table + per-vertex feather) OR a CPU coverage bake into an alpha texture sampled in-shader. Plus the path-mask drawing UI. Separate mechanism from the track-matte composite; its own row. **Perf:** heavy; browser.

**Delivered (Oct 2026):**
- **Render, with NO bind/pipeline/buffer change** (deviation from both options above): a freeform mask packs into a RUN of the existing 8 `MaskSlot`s - a header slot (type 5, invert, opacity, max feather, count, mode, bbox, span) + data slots holding a flat comp-space stream (bezier: 7 floats/vertex `x,y,inX,inY,outX,outY,feather`; polyline: 3). `MASK_WGSL` moved to `engine/maskWgsl.ts` (constants interpolated from the packer) and gained `computeFreeformMaskAlpha`: adaptive cubic flattening (Wang's bound, 0.25px, <=32 pieces), nearest-edge signed distance with a **nonzero** winding sign, per-vertex feather interpolated along that edge, bbox early-out; `computeMaskStackAlpha` walks slots and skips runs. All 4 mask-bearing shaders (rect/text/image+video/pattern) get it for free.
- **`core/maskCoverage.ts`** = single source of truth: `packMaskSlots` (renderer's `writeMaskUniforms` now just calls it; parametric stacks are **byte-identical** to the old writer) + `maskStackCoverage`, a line-for-line CPU twin of the WGSL. Budget: one mask alone gets <=12 exact bezier vertices; several freeform masks are water-filled by need (`allocateFreeformSlots`); an over-budget outline is reduced by whichever of {Schneider refit (M18 `fitStroke`), arc-length anchor fit with least-squares handles (new `fitCubicSegment`), RDP polyline, arc-length polyline} strays least from the path. Memoized per ResolvedMask (frames are memoized, so loops/paused repaints don't refit).
- **Mask frame convention:** path vertices live in the mask's NORMALIZED local frame (`comp = position + R(rotation)(local * size)`), so the existing position/size/rotation fields, keyframes, overlay box handles and the B10a reveal wipes all drive path masks unchanged.
- **Path animation:** equal-count poses now interpolate **vertex-for-vertex** (AE mask-path behaviour; beziers stay intact) - `evalMaskPathKeyframes`; different counts / holds still use B8b's resample morph. (Changed one B10c harness expectation on purpose.)
- **Authoring UI:** Inspector Masks "Path (draw)" starts the **mask pen** (click = corner, drag = smooth handles, click first point / Enter closes, Backspace drops the last point, Esc cancels); `MaskOverlay` draws path outlines, anchors and tangent handles - drag anchors/handles (mirrored/angle modes, Alt = independent, Shift = 45 deg), double-click outline = insert vertex (all poses, shape preserved), double-click anchor = corner/smooth, Delete = remove vertex (never the layer; keeps >=3). Inspector: Path row (vertex/key count + path keyframe diamond: static -> animated, add/remove pose, last removal -> static), per-vertex feather for the selected vertex + reset. Store: `addPathMask` (undoable), `patchMask` (batch-aware, one undo step per drag). Path-edit helpers `insertPointOnSegment`/`applyVertexType` moved out of editor.ts into `core/pathVertexOps.ts` (shared, no duplicate). Persistence sanitizes path vertices/poses (a malformed vertex would otherwise throw in the packer) and no longer index-shifts per-vertex feathers.
- **Verification:** `verify:mask-coverage` (16: legacy byte parity over 60 random stacks x 3 offsets, layout, edge/feather/invert/opacity/per-vertex/concave/nonzero/circle-area semantics, refit fidelity, allocation, purity, WGSL constants) + `verify:mask-path` (23). **NEW: `npm run gpu:masks`** (27, headless Chrome + WebGPU on a machine with a GPU, NOT in `npm test`): the shipping WGSL compiled + run as compute == CPU twin over 9 scenes (max err <0.003); the REAL `WebGPURenderer` - all 12 shader modules compile, and shape / image / text layers + an animated path resolved mid-morph render the CPU-predicted coverage (<=4/255); and the REAL `MaskOverlay` + editor store driven by genuine Chrome mouse events (draw, close, drag, insert, delete, convert, undo, Esc). **Still owed:** an in-app look (Tailwind styling, overlay stacking against the other viewport overlays, App.tsx key routing) - the harness mounts the overlay standalone.
- **Limits (v1):** max 12 bezier vertices per mask before reduction (8-slot uniform budget); masks beyond the slot budget drop as the 9th+ mask always did; a path mask with <3 vertices is skipped (no area); anchors are read-only strictly between path keys with different vertex counts (the resampled morph).

### B10e - Basic roto / refine-edge ✅ DONE (headless-GPU verified; in-app eyeball owed)
**Delivers:** a simple rotoscope / edge-refine cut-out on top of B10c/B10d-mask's animated freeform masks: the mask-combination and edge controls a roto needs (mask modes, mask expansion / choke) plus a colour-aware Refine Edge pass that snaps a rough roto onto the footage's real edge.

**Delivered (Oct 2026):**
- **Mask modes (After Effects semantics):** `Mask.mode` = add / subtract / intersect / lighten / darken / difference, combined top to bottom; a stack whose first mask is subtract / intersect / darken starts from the full layer, otherwise from nothing. Absent = `intersect` = the legacy multiply, so every existing project renders exactly as before (proven bit-exact against a frozen copy of the pre-B10e CPU twin, `scripts/lib/legacy-mask-twin.mjs`). New masks default to Add (the AE default). Opacity: add / subtract / lighten / difference scale the mask's contribution; intersect / darken keep the legacy "opacity 0 = no effect" rule.
- **Mask Expansion:** `Mask.expansion` (animatable px; + grows, - chokes) offsets the mask's signed distance, so it works on every parametric shape and freeform path with the feather centred on the moved edge (the freeform bbox early-out widens with it).
- **No bind / buffer / pipeline change:** the mode rides in the invert float (`params.y = invert + 2 * modeId`, intersect = 0) and the expansion in each mask slot's previously-unused last float, so legacy stacks still pack byte-identically and every masked pipeline (shape / text / image+video / pattern) gets both for free.
- **Combined matte field:** `computeMaskStack(world, count, masks, band)` (WGSL) / `maskStackField` (CPU twin, `core/maskCoverage.ts`) also return the CSG signed distance + unit outward normal of the combined matte (min / max per mode; freeform normal from the nearest outline point, parametric by central differences), computed only within `band` px of an edge (the freeform early-out widens by the band; proven exact wherever |sd| < band). `computeMaskStackAlpha` (every other caller) asks for no normal.
- **Refine Edge (image + video layers):** `Layer.refineEdge {enabled, radius, contrast, decontaminate}`. In a band of `radius` px around the combined mask edge the image shader re-estimates each pixel's alpha from the footage itself: foreground colour F sampled just inside along the normal, background B just outside (3 taps along the edge each), alpha = the projection of the pixel colour onto B -> F (closed-form two-colour matting), contrast-hardened, weighted by a band fade (no seam) and an F/B-contrast confidence (falls back to the mask alpha where subject and background look alike). Decontaminate solves C = aF + (1 - a)B for F and moves the fringe toward it. CPU twin `core/refineEdge.ts` = WGSL `engine/refineWgsl.ts` (shared constants). Image/video uniform floats 277..279 (radius 0 = off: the plain alpha path, byte-identical).
- **UI:** Inspector Masks tab - a Mode select per mask (+ a mode tag in the mask list), an Expand row (keyframeable; the first edit creates the property on pre-B10e masks), and a Refine Edge block (On/Off, Radius, Contrast, Decontam) on image / video layers only. Store `setRefineEdge` (undoable, batch-aware so a drag is one step). Mode / expansion / refineEdge persist and are sanitized in `validation.ts`.
- **Verification:** `verify:mask-coverage` 26 (+ legacy bit-exactness vs the frozen twin, packing, all six modes, first-mask start, opacity, expansion, field distance / normals, band exactness); new `verify:refine-edge` 19 (matting math, too-big / too-small roto snaps to the edge, soft-edge partial alpha kept, contrast, decontamination, no-contrast fallback, subtract-hole + inverted stacks, band continuity, banded == full field, params, resolveFrame + validateComposition round-trip). `npm run gpu:masks` now **50**: GPU == CPU for the modes / expansion scenes, the field (sd err 0, 0 normals off) and the refine WGSL (err 0); the REAL `WebGPURenderer` refines a 6 px-too-big roto on an image layer onto the footage edge (alpha within 0.004 of the twin) and strips the blue fringe; the REAL Inspector Masks tab driven by genuine mouse + keyboard (Mode select, typed Expand on a pre-B10e mask, Refine toggle, a Radius drag = one undo entry, Refine hidden on shape layers). tsc 0, lint 125, build ok, 111 harnesses.
- **Perf:** refine costs 7 texture taps + the banded field per pixel, only on refine-enabled layers; everything else runs the unchanged alpha-only path.
- **Deferred:** Roto Brush (paint-to-cutout with ML segmentation + propagation), temporal "reduce chatter" and motion-blurred roto edges, refine-brush strokes (the band is the whole edge) and per-mask refine. Video refine shares the image-shader path (same uniform writer) but was not pixel-tested on real decoded footage (headless has no video). **Owed:** an in-app eyeball (Tailwind layout of the new rows; refine on real footage).

## B11 - ★ Effect-stack framework + adjustment layers + blend-mode audit (SPLIT)
Audit: the per-layer effect stack **already exists** (ordered `LayerEffect[]` on IMAGE layers, per-effect enable + params + reorder, ~150-effect registry, add/remove/toggle/reorder store actions + a "Manage Effects" UI). Real gaps: no effect-PRESET system; the per-layer `effectsEnabled` master switch was a **no-op** (never consumed in resolve); **adjustment layers** are entirely missing; and content-layer **BlendMode is unwired** (only `normal` renders; multiply/screen/overlay/add are stored + shown but no-op). Split by pure vs GPU.

### B11a - Effect presets + effectsEnabled fix ✅ DONE
**Delivered:** (1) an **effect-preset system** - save the current effect stack as a named, app-global preset (localStorage, reusable across projects) and apply/delete it. Pure `core/effects/effectStack.ts` (`resolveEffectStack` = ordered, master-switch + per-effect-enable aware; `cloneEffectStack`; `sanitizeEffectStack` for untrusted presets), `store/effectPresets.ts` (persisted), editor `setLayerEffects` (undoable), and an "Effect Presets" bar in the Effects panel. (2) **Bug fix:** `resolveImageLayer` now honors the layer `effectsEnabled` master switch via `resolveEffectStack` (previously ignored - the switch did nothing). Renders through the existing effect pipeline (no GPU change). **Verify:** new `verify:effects` (8 checks: order, per-effect + master-switch disable, param copy-independence, deep clone, sanitize/clamp). tsc 0, lint 125, build ok, **70 harnesses**. Fully node-verifiable.

### B11b - Adjustment layers ✅ (pure foundation; GPU composite split to B11b-gpu - rendered since B11b-gpu, below)
**Delivers:** a layer whose effect stack applies to everything beneath it. **Shipped (pure, harnessed):** the `adjustment` layer type end-to-end (core `Layer` union + `TrackType` + `ResolvedLayer` + `ResolvedAdjustment` payload; `createAdjustmentLayer`; `addAdjustmentLayer` store action; create UX in the canvas toolbar + both context menus; a dedicated Inspector panel + Effects tab; timeline clip colour/icon; validation + schema round-trip so it persists), plus the **pure coverage resolver** `core/effects/adjustmentCoverage.ts` (`resolveAdjustmentCoverage`/`activeAdjustments`/`hasActiveAdjustments`) wired LIVE into `resolveFrame` (a post-pass computes, per frame, which content layers each adjustment covers + whether it is a no-op). Verified by `npm run verify:adjustment-coverage` (9 checks). The renderer explicitly SKIPS adjustment layers for now (byte-identical when none present) - `layer.adjustment` carries the resolved stack + coverage for the pass. **Split out - B11b-gpu (browser-gated):** the apply-below composite is structural multipass surgery (an adjustment REPLACES the below-composite, so the additive precomp-texture pattern does not apply - it must render the covered layers into an offscreen target, run the effect stack via the IMAGE_SHADER/`writeEffectSlots` path, then blit the result back before drawing the layers above). Unverifiable WGSL here, so gated per the B10b/c/d discipline. **Perf:** medium (one RTT pass per active adjustment; skipped for no-ops).

### B11b-gpu - Adjustment apply-below composite ✅ DONE (headless-GPU verified; in-app eyeball owed)
**Delivers:** the actual GPU pass that makes an adjustment layer's effects visible. Force the multipass branch when any resolved adjustment is non-`noOp`; at each adjustment's draw position, run its `adjustment.effects` over the accumulated `sceneView` (sample → `writeEffectSlots` through the image/effect shader → write to a temp → blit back to `sceneView`), then continue with the layers above. Reuse `ensurePrecompTexture`/the blur-texture set for the intermediate and the existing blit-back primitive (renderer.ts multipass RTT + blit, ~L4372-4733). **Perf:** heavy (structural). Anchors captured in the B11b audit.

**Delivered (Oct 2026):**
- **The apply-below pass.** An active adjustment forces the multipass path. At its draw position the scene is copied (blit) into `matteSrcTex` (free there: adjustments are never matted), then an **adjustment variant of the image shader** (`imageShaderSource(true)`: the same WGSL plus a `belowTex` binding and four insertions; the normal variant's WGSL is textually unchanged, the only edit being the unused pad float renamed `adjustMode`) runs the effect stack + basic filters over the copy and writes the result back, mixed with the untouched below by **k = opacity x mask alpha** (no blend state; full-frame quad). Warps / spatial effects sample the premultiplied copy; the filters + colour effects run on straight colour and are re-premultiplied, so alpha is preserved. Layers above the adjustment draw normally afterwards; stacked adjustments chain. No new textures (reuses `matteSrcTex` + `layerTex`), one guarded pipeline (if it fails to build, adjustments stay inert as before).
- **Split plan (layer Blur / Glow on the adjustment):** apply-only into `layerTex`, the existing layer Blur and Glow passes over it, then a mix-only pass back into the scene (2 uniform slots). An adjustment's Glow is always the luminance (image) glow (outer / inner trace a layer alpha edge a full-frame composite does not have); Glow Only, Motion Blur and Shadow do not apply. Blur / Glow follow the effects-preview switch like every layer's; the stack + filters do not (like an image layer's stack).
- **Model:** `AdjustmentLayer.filters` (partial basic filters, identity defaults) + `ResolvedAdjustment.filters`; the coverage `noOp` now counts stack effects, non-identity filters, Blur and Glow (`adjustmentHasWork`). Filters persist, sanitized to five finite numbers. Pure CPU twin + pass plan: `core/effects/adjustmentComposite.ts`.
- **UI:** adjustment layers get the **Filters** tab (the image Filters panel: basic filters, the whole effect catalog, look presets, saved effect presets, blur / glow wire filters); the effect-stack store actions (`setLayerEffectParam` / remove / reorder / toggle / `setLayerEffects`) now accept adjustment layers (they were image-only, so an adjustment could not get a single stack effect). The Properties panel gains a keyframeable **Opacity** (effect strength; masks limit where) and the Effects tab hides Motion Blur / Shadow / glow Mode / Glow Only for adjustments.
- **Layer Blur fixed (found + proven while building this; affected every layer):** (1) the CPU packed `BlurFxU` with `params` at float 2, but WGSL aligns that `vec4f` to byte 16, so gaussian read `strength` as its radius (the per-glyph blur-in and camera DOF blurs, strength 0 / 1, did nothing) and directional / radial / kawase read garbage; (2) the per-pass `queue.writeBuffer` rewrites land before any command of the frame's single submit runs, so the zeroed copy-back slot also zeroed the directional / radial pass and every kawase pass saw the same index; (3) the object step redrew the sharp layer (`d.fn`) instead of compositing the blurred `layerTex`, so a layer Blur never showed on the object itself. Fixed with `core/effects/blurFxPack.ts` (correct packer + one slot per distinct uniform: main, shared passthrough, each kawase pass) and a premultiplied-over `layerTex` composite. Also: a matted layer / matte source with effects now still consumes its effect uniform slots (later layers read the wrong slot before), and the Filters-panel directional / radial blur sliders now drive `strength` (they only set the unused `radius`).
- **Verification:** new `verify:adjustment-composite` (16 checks: filters defaults / sanitize, has-work truth table, strength, premultiply round-trip, the per-pixel twin incl. partial alpha, the basic-filter twin, pass plan, BlurFxU layout, slot plan incl. capacity overflow, resolveFrame noOp wiring, persistence). New `npm run gpu:adjustment` (35 checks, local headless WebGPU): every module compiles; the real `WebGPURenderer` matches the CPU twin over a rendered composite (filters, partial opacity, feathered mask, pixelate warp, layer above untouched, stacked, no-op / bottom / switched-off byte-identical, split Blur / Glow / Blur + mask, inside a precomp) within 1.6/255; the shipping pipeline on a premultiplied alpha 0..1 strip == the twin with alpha unchanged; each blur type == a CPU twin of its shader (and the pre-batch renderer is shown leaving the object sharp); six frames without an active adjustment / layer Blur are byte-identical to the pre-batch renderer (commit b6d82b9 bundled side by side); the real Inspector on the real stores driven by genuine clicks (Saturation slider, searched Invert, Gaussian Blur wire filter) renders the expected pixels from the store. `gpu:masks` still 50/50.
- **Perf:** one copy pass + one full-frame effect pass per active adjustment (+ the Blur / Glow passes and one mix pass when used); frames with no active adjustment stay on the fast path.
- **Deferred / limits:** effects run in composition space (an adjustment has no spatial transform of its own, matching its Inspector); blend modes and track mattes on an adjustment layer are not applied (it draws normal + unmatted); the Color (lift / gamma / gain) tab is still image-only; every composite is opaque here (the background shader starts from opaque black), so the straight-colour path is proven on a direct strip, not a real scene. **Found, not fixed (separate issue):** a precomp layer at its DEFAULT transform (`createPrecompLayer` / Precompose: position 0, 0) is drawn centred on the comp's top-left corner (the image quad is centred on its position), so a fresh precompose renders shifted up-left by half the frame (`gpu:adjustment` logs it as info). **Owed:** an in-app eyeball (Tailwind layout of the Filters tab on an adjustment, real footage below).

### B11c - Blend modes ✅ (pure foundation; GPU rendering split to B11c-gpu)
**Shipped (pure, harnessed):** completed the `BlendMode` union toward the W3C separable set (normal, darken, multiply, colorBurn, lighten, screen, colorDodge, add, overlay, softLight, hardLight, difference, exclusion - 13). New pure leaf `core/effects/blendModes.ts` = the authoritative reference math (`blendChannel`/`blendRGB` matching the W3C Compositing L1 formulas) AND the renderer's routing table (`BLEND_MODE_META`/`isHardwareBlend` - which modes map to a fixed GPU blend-state variant vs. need a destination read), plus the ordered `BLEND_MODES` for UI. Verified by `npm run verify:blend-modes` (11 checks: known values, overlay=hardLight-swapped, dodge/burn edge clamps, softLight continuity, [0,1] over a grid, hardware set). Added a **blend-mode dropdown** to the Inspector Layer section (content layers) - authored + persisted + resolved now (blendMode already threads to `ResolvedLayer`), like the B10b track-matte control. Expanding the enum is byte-identical at render (the pattern renderer's `PATTERN_BLEND_INDEX[...] ?? 0` falls new modes back to normal; content layers already ignore blendMode). **Split out - B11c-gpu (browser-gated):** the actual content-layer rendering + effect reorder - all WGSL, unverifiable here.

### B11c-gpu - Content-layer blend rendering + effect reorder (browser-gated)
**Delivers:** make a content layer's `blendMode` visible. **Hardware modes** (normal/darken/multiply/lighten/screen/add) via per-blend GPU blend-state pipeline variants + a matched fragment output form - the exact pattern proven for generative-pattern layers (`PATTERN_BLEND_INDEX` + the `m==2/3` output forms at renderer.ts ~790-940); additive, `normal` stays the existing path (byte-identical). **Destination-dependent modes** (overlay/softLight/hardLight/colorDodge/colorBurn/difference/exclusion) need the backdrop, so an in-shader scene composite (sample the accumulated scene texture, run `blendChannel` per the reference, write back) - route by `isHardwareBlend`. **Cross-class effect reorder:** rework IMAGE_SHADER from fixed warp→spatial→color into an ordered multi-pass over the resolved `ResolvedEffect[]`. **Perf:** medium (shared scene RTT). Blend math is fixed by `core/effects/blendModes.ts`.

## B12 - Glow & light finishing ✅ (pure foundation; pyramid/light-wrap/glints split to B12-gpu)
**Shipped (renders now + harnessed):** extended `GlowMode` with `bloom` (routes to a broad image glow today via the existing `glowExtract`/`glowH`/`glowV` RTT; the true pyramid is B12-gpu) and added light-finish params to `LayerGlow`/`ResolvedGlow` (`lightWrap`, `glints`, `glintLength`, `glintAngle` - persisted + resolved now, consumed by the gated passes). New pure leaf `core/effects/glowParams.ts`: `GLOW_MODE_META` (which modes need the pyramid), **light-finish presets** (Soft Glow / Bloom / Deep Glow / Neon - tuned on params the existing glow already renders, so applying one is immediately visible), `clampGlow`, `applyGlowPreset`, resolution-relative `glowRadiusPx`. Inspector `EffectsSection` gained a **preset row** + the `bloom` mode button. Verified by `npm run verify:glow-params` (5 checks: mode metadata, clamping, preset validity/override, resolution-relative radius). Byte-identical when glow is off. **Split out - B12-gpu (browser-gated):** the actual light-finish PASSES - all WGSL.

## B12-gpu - Bloom pyramid + light wrap + glints (browser-gated)
**Delivers:** the real bloom **downsample pyramid** (threshold-extract → progressive downsample/blur → additive upsample, one pyramid shared with blur), a **light-wrap** pass (blur the backdrop, mask to the subject's outer edge, add - drives `lightWrap`), and **star glints / light streaks** (radial kernel from bright points - drives `glints`/`glintLength`/`glintAngle`). All hang off the already-resolved `ResolvedGlow`. **Perf:** medium (shared pyramid). WGSL - unverifiable here.

## B13 - Stylise & cinematic finish ✅ (presets over existing effects; vignette split to B13-gpu)
**Audit finding:** every headline stylise effect ALREADY exists in the effect registry with a working `IMAGE_SHADER` case - chromatic aberration (242), lens/barrel/pincushion/fisheye distortion (210-215), film grain (155) + add/gaussian noise, halftone (308) + dots (150), scanlines (249) + VHS (246) + CRT (248), posterize (118), cartoon (305) + posterPaint/cel + crossHatch. So the batch is **curation + exposure, not new effects.** **Shipped (renders now + harnessed):** new pure leaf `core/effects/stylizePresets.ts` = 8 built-in looks (Cinematic, Film, VHS, CRT, Comic, Retro, Dream, Lens) as effect-stack presets composed from those existing ids, + `applyStylizePreset` (deep clone). Verified by `npm run verify:stylize-presets` (4 checks: every preset effect is a REAL registry effect, params match the registry `paramCount`, clone is mutation-safe). Inspector filters panel gained a **"Stylise Looks" bar** that applies a look via the existing `setLayerEffects` (one click, immediately visible). No shader work - the effects were already wired. **Split out - B13-gpu:** only `vignette` is missing from the registry - one small radial-darken WGSL color case (browser-gated).

## B13-gpu - Vignette ✅ DONE (browser-verify-pending)
**Shipped:** a radial vignette as a new `color`-class effect (the first browser-gated `-gpu` row taken). Three surgical, additive edits mirroring the existing color-effect idioms exactly:
- `core/effects/effectRegistry.ts` - `EFFECT_TYPE.vignette = 164` (next free class-A color id) + an `EFFECT_DEFS` row `{ klass:'color', paramCount:3, defaults:[amount 0.6, radius 1.1, softness 0.6] }`.
- `engine/renderer.ts` - a `case ${EFFECT_TYPE.vignette}` in `applyColorEffect` (before `default:{}`), reading `a.y/a.z/a.w` = amount/radius/softness, computing `1 - smoothstep(radius-softness, radius, length((uv-0.5)*2))` and `c *= mix(1, factor, amount)` - the exact WGSL twin of the pure module, with matching clamps.
- `ui/panels/filters/filterDefinitions.ts` - a `vignette` FilterDef in Color Stylization (the generic panel auto-wires the single slider to param0 = amount + the applied-effects label; radius/softness use the registry defaults, tunable later via a dedicated control like ChromaKey's modal).
- Pure math already lived in `core/effects/vignette.ts` (`vignetteFactor`/`applyVignetteChannel`), harnessed by `verify:vignette` (6 checks); the shader mirrors it so the falloff is pinned.

Gates: tsc 0, lint 125 baseline, build ok, **105 harnesses**, em-dash clean. **⚠ WGSL is browser-verify-pending** - tsc/build/harness do NOT compile shader source, so the vignette look + that the shared IMAGE_SHADER still compiles must be confirmed in a WebGPU browser (add Vignette to a layer; edges darken; nothing else regresses). Safe by construction: a new switch case, off unless added, mirroring proven idioms. **Follow-up:** expose radius/softness in the UI (only amount is on the generic slider today).

## B14 - Glitch & datamosh ✅ (presets over existing effects; pixel-sort/datamosh split to B14-gpu)
**Audit finding:** the glitch family already exists in the registry with frame-pure `IMAGE_SHADER` cases (seeded by `effectTime`, so scrubbing is byte-identical): rgbSplit (240), channelOffset (241), digitalGlitch (245), vhs (246) + vhsNoise (247), scanlines (249) + scanlineNoise (250), blockPixelation, wave, add/gaussian noise. So the batch is curation. **Shipped (renders now + harnessed):** new pure leaf `core/effects/glitchPresets.ts` = 7 built-in looks (RGB Split, Datamosh, Signal Loss, Digital Decay, Broken Signal, Corrupt, Wave Glitch) as effect-stack presets over those ids (reusing B13's preset type + `applyStylizePreset`). Verified by `npm run verify:glitch-presets` (3 checks: every effect is REAL with matching `paramCount`, mutation-safe clone). The filters panel's preset bar was generalized (`LookPresetBar`) and now shows **Stylise Looks + Glitch** rows. **Split out - B14-gpu:** the two genuinely-missing effects - **pixel-sort** and **true datamosh** (block motion-vector displacement) - as new WGSL cases (browser-gated).

## B14-gpu - Pixel-sort + datamosh ✅ DONE (browser-verify-pending)
**Shipped:** two spatial-class glitch effects, wiring up the two previously-INERT filter sliders (`pixelSorting`/`datamosh` in filterDefinitions.ts) - so no new UI, they just light up.
- `core/effects/effectRegistry.ts` - `pixelSorting: 313`, `datamosh: 314` (ids match the filter sliders) + two `klass:'spatial'` EFFECT_DEFS (paramCount 1, p0 = amount).
- `engine/renderer.ts` `applySpatialEffect` - two new cases (after `paintDaubs`, before `default:{}`), reusing the shader's `sampleTex` (LOD-0), `texel` (=1/quadSize), `hash21`, and `time` (=effectTime):
  - **pixelSort** = a bounded 16-tap leftward row scan carrying the brightest above-gate pixel forward (the bright-streak look). Honest approximation of a true full-row sort (a real sort is multi-pass/compute); documented as such.
  - **datamosh** = per-block (24x14 grid) pseudo-random displacement seeded by `floor(time*0.25)` (discrete, frame-pure corruption steps), gated so only a fraction of blocks displace (block-drop look), more as amount rises.
- Pure twin `core/effects/glitchGpu.ts` (`luma709`/`hash21`/`moshOffset`/`pixelSortLuma`) harnessed by `verify:glitch-gpu` (7 checks: hash determinism+range, bounded offset, gate-vs-amount, frame-to-frame change, sort selection). The WGSL mirrors it.

Gates: tsc 0, lint 125 baseline, build ok, **106 harnesses**, em-dash clean. **⚠ WGSL browser-verify-pending** (shader source isn't compiled by tsc/build/harness): confirm both effects render + that the shared IMAGE_SHADER still compiles (add Pixel Sorting / Datamosh Simulation to a layer; nothing else regresses). Safe by construction: two new switch cases, off at amount 0, fixed-bound loop, reusing proven idioms. **Follow-up:** true multi-pass full-row pixel sort; per-effect threshold/block-size params (only amount is on the generic slider).

## B15 - Color grading ✅ (LUT/curve engine + grade tool; live per-layer LUT split to B15-gpu)
**Audit finding:** color **wheels** (lift/gamma/gain/offset) already exist in `ImageColorCorrection`; curves, LUT and HSL did not. **Shipped (renders now + harnessed):** a real pure engine - `core/effects/lut.ts` (`.cube` parser + `identityLUT` + trilinear `sampleLUT` of an N³ 3D LUT), `core/effects/curves.ts` (`evalCurve`/`bakeCurve1D`/`sampleCurve1D` tone curves), `core/effects/gradePresets.ts` (8 film looks: Teal & Orange, Warm, Cool, Bleach Bypass, Noir, Vintage, Vibrant + None, as master/per-channel curves + saturation). Verified by `npm run verify:color-grade` (7 checks: cube parse + reject malformed/1D, identity round-trip, invert-LUT + trilinear midpoint, clamp, curve endpoints/interp/clamp, bake round-trip, preset validity). A **Color Grade image tool** (media-pool right-click + Inspector button) applies a film-look preset and/or a loaded `.cube` LUT per pixel on a 2D canvas, intensity-blended, live preview + bake to a new PNG asset (the image-tools pattern - real, no GPU). **Split out - B15-gpu:** the live per-layer path. **Perf:** medium (a per-pixel 3D-LUT trilinear + 1D-LUT curve lookups on the bake; the GPU does it as a 3D-texture sample).

## B15-gpu - HSL secondary ✅ DONE (browser-verify-pending) (SPLIT - LUT/curves -> B15-gpu-lut)
**Split rationale:** audit found the three parts are NOT one batch. HSL is an additive color switch case (safe, like vignette). The **3D-LUT** needs bind-group-LAYOUT surgery: a new `texture_3d<f32>` binding added to the image bind group layout + a matching entry in EVERY image `createBindGroup` (WebGPU rejects an incomplete bind group, so non-LUT layers need a 1x1x1 identity dummy 3D texture) + the upload path - it affects all image draws and can't be off-by-default. That + curves-as-texture + the multi-param range modal are split to **B15-gpu-lut** (browser session). Global hue/sat already exist (vibrance 100 / hueShift 101 / colorize 122); the genuinely-new piece is the hue-RANGE-gated secondary.

**Shipped (HSL secondary, additive):**
- `core/effects/hsl.ts` - pure `rgbToHsl`/`hslToRgb`/`hueDistance`/`hslRangeMask`/`applyHslAdjust` (hue/sat/lightness + a soft hue-range gate for secondary correction). Harnessed by `verify:hsl` (8 checks incl. RGB<->HSL round-trip over a grid + the range gate touching only in-band pixels).
- `engine/renderer.ts` - added `rgb2hsl`/`hslHue2rgb`/`hsl2rgb` WGSL helpers (beside the existing rgb2hsv/hsv2rgb; safe helper fns, no bind change) + an `hslSecondary` case in `applyColorEffect` mirroring the pure module. params `[hueShiftDeg, satScale, lightAdd, rangeCenter, rangeWidth]`; rangeWidth>=1 = global.
- `core/effects/effectRegistry.ts` - `EFFECT_TYPE.hslSecondary = 165` + a color EFFECT_DEF (paramCount 5, defaults `[0,1,0,0,1]` = identity).
- `filterDefinitions.ts` - an "HSL Secondary (Hue)" slider (generic panel drives param0 = hue shift in degrees). **UI limit:** only hue is on the generic slider; sat/lightness/rangeCenter/rangeWidth need a dedicated modal -> that modal is part of **B15-gpu-lut** (the engine + params already support them).

Gates: tsc 0, lint 125 baseline, build ok, **107 harnesses**, em-dash clean. **⚠ WGSL browser-verify-pending** (shader not compiled in CI): confirm hue shift works + the shared IMAGE_SHADER still compiles. Safe by construction (additive case + additive helper fns).

## B15-gpu-lut - Live 3D-LUT + curves + HSL range modal (browser-gated, bind surgery)
**Delivers:** the invasive remainder of B15-gpu. (1) Bind the parsed `.cube` 3D LUT as a GPU `texture_3d<f32>` in the image pipeline (new bind-group-layout entry + identity dummy for non-LUT layers + upload path) and sample it in IMAGE_SHADER; (2) per-channel 1D-LUT curves (a 1D LUT texture or packed uniform); (3) a dedicated HSL-secondary modal exposing sat/lightness/hue-range (the engine + `hslSecondary` params already exist). Reuses `core/effects/lut.ts` (`parseCube`/`sampleLUT`/`identityLUT`) + `core/effects/curves.ts` (`bakeCurve1D`/`sampleCurve1D`) as the exact CPU spec (already used by `engine/color-grade/colorGrade.ts`). **Heavy: bind-layout surgery touching every image draw; build with a WebGPU browser open.**

## B16 - Light rays, flares & beams ✅ (presets + beam geometry; beam-layer render split to B16-gpu)
**Audit finding:** all five light effects already render (lightRays 290, sunRays 291, lightWrap 292, lensFlare 293, specularHighlight 294 - each has an `applySpatialEffect` WGSL case). So flares/god-rays are curation. **Shipped (renders now + harnessed):** `core/effects/lightPresets.ts` = 6 light looks (Sun Flare, God Rays, Lens Flare, Dreamy Light, Hero Glint, Volumetric) over those ids, exposed as a "Light" row in the filters preset bar. Plus the genuinely-new **beam/lightning geometry** `core/beam/beamGeometry.ts`: `lightningPath` (seeded midpoint-displacement bolt - **frame-pure** via house `mulberry32`, so mixing the frame number into the seed animates it while scrubbing stays byte-identical), `straightBeam`, and `ribbon` (offset a polyline into a tapered quad strip). Verified by `npm run verify:light` (6 checks: endpoints exact, count = 2^iterations+1, amp/iter 0 = straight, frame-pure determinism + off-axis zig-zag, ribbon +/- half-width + taper, preset validity). **Split out - B16-gpu:** drawing the beam as a glowing ribbon layer. **Perf:** heavy (the effects are per-pixel; the beam ribbon is cheap geometry).

## B16-gpu - Beam/lightning FOUNDATION ✅ DONE (SPLIT - render -> B16-gpu-render); built ULTRACODE
**Researched first (ultracode):** a 10-agent research+audit workflow studied how pro tools render beams/lightning/god-rays/flares (AE Saber/Trapcode, ShaderToy SDF bolts, GPU-Gems god-rays, mu6k flares) and audited FlashFX. Verdict: render the beam as a fragment **SDF (distance-to-polyline capsule chain + inline hot core + inverse-square colored glow + in-shader tonemap)** on a bounded quad, in a NEW ISOLATED pipeline - fastest (single additive pass, zero taps, AABB-bounded, <0.1ms typical), sidesteps the missing HDR framebuffer, and a shader-compile error is contained to beam layers (can't regress existing rendering). Lightning = the same pass fed `beamGeometry.lightningPath(seed = beam.seed ^ frameNumber)` (frame-pure). Light rays already ship (lightRays/sunRays 290/291); lens flare deferred.

This is two batches of work (a new layer TYPE + a whole new GPU pipeline), so it's split. **Shipped now (foundation, fully node-verified):**
- `core/beam/beamShading.ts` - pure SDF shading math (`sdSegment`, `capsuleChainDistance`, `coreCoverage`, `glowFalloff`, `tonemap`), the exact twin the WGSL will mirror. Harnessed by `verify:beam` (6 checks). (`beamGeometry.ts` pure geometry already shipped + harnessed by `verify:light`; fixed its stale `verify:beam-geometry` comment.)
- A new first-class **`beam` layer type** wired exactly like Cloner/Precomp: `BeamLayer` + `ResolvedBeam` in core/types (Layer union, TrackType, ResolvedLayer.layerType/.beam), `createBeamLayer` factory (straight cyan beam 30%..70% of canvas; `style:'beam'|'lightning'`, keyframable p1/p2/width/intensity, iterations/amplitude/seed/taper/coreColor/glowColor/glowFalloff), a `resolveFrame` branch that regenerates the centreline polyline each frame via the pure geometry (frame-pure), a `validation.ts` `case 'beam'` (persistence - survives save/load), `addBeamLayer` store action, and "New Beam / Lightning" context-menu items.
- The renderer SAFELY SKIPS beam layers (`layerType === 'beam' -> continue`), so frames with no beam are byte-identical (the Cloner/Precomp incremental-GPU precedent).

Verified: tsc 0, lint 125 baseline, build ok, **108 harnesses**, em-dash clean. An adversarial-review workflow (4 dimensions x per-finding skeptic verify) found only one low issue (a `taper` fallback default mismatch), now fixed; the missing-handling sweep, frame-purity, and renderer no-regression came back clean.

## B16-gpu-render - Isolated WGSL SDF beam pipeline (browser-gated, bind surgery)
**Delivers:** the actual draw of `ResolvedBeam`. A dedicated WGSL pipeline (mirror the pattern-layer pipeline setup + bucketing): a bounded quad (beam AABB + glow margin) vertex stage; a fragment shader that minimises `capsuleChainDistance` over the resolved polyline (uploaded as a fixed-size segment uniform, hard cap ~64-128 like the cloner renderCount), computes hot core + inverse-square colored glow, accumulates in local f32 and tonemaps (`1-exp`) before the LDR write, with free `fwidth` AA; its OWN additive blend variant (`src-alpha`/`one`) so no shared blendState changes; LOD mirroring CLONER_LOD_THRESHOLDS. Mirrors the pure `beamShading.ts` exactly (that math is already proven by `verify:beam`). Isolated so a compile error can only affect beam layers. Browser-only to verify (WebGPU).

## B17 - Tiling & generative simulations ✅ (sim presets + tile param model; tile render split to B17-gpu)
**Audit finding:** the generative-pattern engine (`src/patterns/`) already renders 11 pattern types (waves, plasma, kaleidoscope, mosaic, clouds, voronoi, rings, spiral, interference, gradient, warp) with 12 presets, and `offset` (209) already offsets UVs. **Shipped (renders now + harnessed):** 6 new generative-simulation presets in `PATTERN_PRESETS` mapped onto existing types - **Caustics** (interference), **Wave World** (waves), **Radio Waves** (rings), **Fractal Noise** (clouds), **Energy Field** (warp), **Deep Cells** (voronoi) - auto-exposed in `GenerativePatternPanel`. Plus the genuinely-new **motion-tile param engine** `core/effects/tileParams.ts`: `wrapOffset` (seamless - equal at 0 and size), `resolveScroll` (per-frame offset, resolution-relative + frame-pure), `clampMotionTile`, and `tileUV` (screen UV -> source tile UV with grid + scroll + ping-pong mirror; the reference for the GPU shader). Verified by `npm run verify:pattern-tile` (5 checks: every preset uses a real `PATTERN_TYPE` with in-range params, seamless wrap, scroll sign/monotonic/resolution-relative/frame-pure, clamp, tile mirror). **Split out - B17-gpu:** the actual motion-tile effect (repeat + mirror + edge blend) and any missing pattern type (radio-waves refinement / vegas stroke). **Perf:** medium.

## B17-gpu - Motion-tile warp effect ✅ DONE (browser-verify-pending)
**Shipped:** a `motionTile` WARP-class effect that repeats the layer `tilesX x tilesY` with optional mirror + a seamless scroll phase, as an additive case in `applyWarpEffect` (renderer.ts, after `pointillize`, before `default`) that remaps the sampling UV BEFORE the texture read - a verbatim WGSL mirror of the already-harnessed pure `core/effects/tileParams.ts:tileUV` (fract wrap + mirror parity), so it keeps uv in [0,1) and the caller's inBounds border test stays 1 (no transparent border). `EFFECT_TYPE.motionTile = 235` (B2 warp band) + a `klass:'warp'` EFFECT_DEF (paramCount 5, defaults `[3,3,0,0,0]` = 3x3, no scroll, no mirror) + a "Motion Tile" FilterDef (generic panel drives param0 = tilesX; scrollX/scrollY/mirror ride params 3/4/5 at defaults). Params: `[tilesX, tilesY, scrollX, scrollY, mirror]`; scrollX/Y are a normalized 0..1 phase (the resolve/animation layer drives them to match `resolveScroll`'s fps math - the shader doesn't have fps).

No new harness needed - the pure spec `tileUV` already ships harnessed by `verify:pattern-tile` (from B17), and the WGSL mirrors it. Gates: tsc 0, lint 125 baseline, build ok, **108 harnesses**, em-dash clean. **⚠ WGSL browser-verify-pending** (shader not compiled in CI): confirm tiling/mirror/scroll render + the shared IMAGE_SHADER still compiles. Safe by construction (additive warp case, off-by-default at tilesX resolving to a pass-through when 1x1).

**Deferred (were bundled in the original B17-gpu, not shipped):** `radioWaves` - the existing **rings** pattern already covers it (the shipped "Radio Waves" preset maps to rings), so a separate type would be redundant; `vegasStroke` (a path-following animated outline stroke) is a distinct feature needing its own geometry, out of scope for the motion-tile goal.

## B18 - 3D scene completion ⏭️ SKIPPED (3D - out of scope)
**Decision (2026-09):** the app is intentionally **2.5D-only** (cards-in-space + camera, already built); full 3D is out of scope. Skipped: 3D lights & shadows, environment/reflection, full DOF/focus-pull. If ever wanted, only the 2.5D-compatible slivers (a 2D **bokeh blur** effect and camera **parallax** on the existing multiplane) would be revisited as a light batch - not the 3D scene.
~~**Delivers:** depth of field / bokeh, lights & shadows, parallax multiplane, focus pulls, environment/reflection. Categories: 7. Depends on the 2.5D camera system. Perf: HEAVY.~~

## B19 - Particle system polish ✅ (full - no split)
**Audit finding:** a mature particle system already existed (`src/particles/`: seeded `ParticleEngine`, gravity/drag/**turbulence**, trails, size/opacity/colour-over-life, 5 sprite shapes, and 8 presets incl. fire/smoke/sparks/confetti/snow/magic/rain/bubbles - rendered on a 2D canvas), but with **no harness**. **Shipped:** (1) **Bug fix - frame-purity**: the engine reseeded its RNG per-frame only on keyframe restore, so **scrubbing backward produced different particles than playing forward** (the sim was NOT frame-pure despite the doc's claim). Now `stepFrame` reseeds `mulberry32(baseSeed + frame*7919)` every frame, so play and scrub are byte-identical (proven by the harness). (2) New forces: **wind** (constant directional) + **attractor** (radial pull/push with radius falloff), applied in the sim, exposed as Wind X/Y in `ParticlePanel`. (3) **Dissolve emitter**: a `'points'` emitter shape spawning from `sourcePoints`, plus pure `sampleRegionPoints` / `sampleMaskPoints` (deterministic - the logo/text dissolve foundation). (4) 5 new presets: **dust, embers, steam, fireworks, dissolve**. All optional new config fields, so old projects load unchanged. Verified by `npm run verify:particles` (9 checks: frame-purity + scrub-determinism, gravity/drag/wind/attractor/lifetime, points emitter, dissolve samplers, all 13 presets simulate). **Categories:** 8. **Perf:** the sim is CPU (bounded by maxParticles) + keyframe-snapshot scrubbing; frame-pure. **Follow-up (optional):** live source-layer alpha -> `sourcePoints` + source fade-out (couples the dissolve to a real layer) is a browser-render integration, not built here.

## B20 - Plexus (2D connected-dots) ✅ (built on the frame-pure particle system)
**Delivers (2D only):** **plexus** - a connected-dot network (points + proximity lines, animated). **Approach:** reuse the B19 frame-pure particle sim as the moving-point source, and connect nearby particles - so plexus is frame-pure for free and needs no new layer type. **Shipped:** new pure leaf `core/plexus/plexusGraph.ts` (`computeEdges` - all point pairs within `connectDistance`, per-edge alpha fading 1->0 with distance, no self/dup edges, `maxEdges` cap; `edgeDegrees`), harnessed by `npm run verify:plexus` (6 checks). The particle renderer draws the edges as fading lines behind the dots when `connectDistance > 0` (new optional `connectDistance`/`connectColor`/`connectWidth` on `EmitterConfig`, a `Connect` control in `ParticlePanel`), plus **Plexus** + **Constellation** presets. **Dropped as 3D (out of scope):** 3D stroke "draws in space" + Mir/Tao flowing surfaces. **Categories:** 9. **Perf:** medium - O(n^2) edges capped at 6000, over the bounded particle count. The line-drawing is 2D canvas (browser-eyeball for looks); the edge math is fully harnessed.

## B21 - Physics dynamics ✅ (review + harden + magnets; spring/rope joints split to B21-sim)
**Audit finding:** a real Rapier 2D system already existed (roles kinematic/dynamic/static/ghost, colliders box/circle/hull/polyline, materials restitution/friction/damping/axis-locks, boundary walls, velocity handoff, a deterministic bake cache) - so **collisions + stacking already work** - but it had **no harness** and a bug. **Review + harden:** fixed `deriveVelocityFromEvaluator` - it divided the handoff velocity by the full sample `window` even when the loop broke early near frame 0, under-estimating the velocity; now it divides by the samples actually taken (proven by the harness). **Expand:** new pure leaf `physics/forces.ts` - `magnetForce` (radial attract/repel with radius falloff), `springForce` (Hooke + axis damping, a rope/chain segment), `dampedSpringStep` (soft-body jiggle / spring-to-rest integrator). **Magnets are wired end-to-end** (`magnets` on `PhysicsWorldConfig`/`PhysicsWorldDef`, applied as an impulse to active dynamic bodies in the bake, a Magnet control in the physics panel) - additive + byte-identical when none set. Verified by `npm run verify:physics` (7 checks: magnet attract/repel/falloff, spring rest/stretch/compress/damping, jiggle convergence, velocity round-trip + the sample-count fix). **Split out - B21-sim:** springs/ropes/chains + soft-body as real Rapier JOINTS (the `springForce`/`dampedSpringStep` models are the spec) - browser/WASM, unverifiable here. **Categories:** 13. **Perf:** bake step (playback stays cheap).

## B21-sim - Spring/rope/chain joints + soft-body (browser-gated)
**Delivers:** multi-body **spring joints**, **ropes/chains** (a chain of distance/spring joints between segment bodies), and **soft-body jiggle** (a body spring-pulled toward its keyframed rest pose), wired via the Rapier joint API in `world.ts`/`bake.ts` using the pure `springForce`/`dampedSpringStep` as the reference. Runs in the browser (Rapier WASM) - not runnable here.

## B22 - 3D objects & extrusion ⏭️ SKIPPED (3D - out of scope)
**Decision (2026-09):** full 3D extrusion / imported models / materials are out of scope (the app is 2.5D-only). Skipped entirely. A **faux-bevel** on 2D text (inner shadow + highlight, no real geometry) could be a light stylise item later, but is not this batch.
~~**Delivers:** extruded 3D text/logos with bevels, imported models, materials/reflections. Categories: 17.~~

## B23 - Destruction generators ✅ (pure engines; the piece render split to B23-render)
**Shipped (pure + harnessed):** the destruction ENGINES. `core/destruction/fracture.ts` - `fractureVoronoi` decomposes a rect into exact Voronoi shard polygons by clipping the rect with each pair's perpendicular-bisector half-plane (Sutherland-Hodgman), + `polygonArea`/`polygonCentroid`, + `shardExplode` (a shard's frame-pure trajectory: fly outward from the blast centre with seeded speed/spin jitter, gravity fall, fade). `core/destruction/cardDance.ts` - `tileGrid` (cols x rows tiles with UV sub-regions), `tileMapValue` (leftToRight/topToBottom/diagonal/radial/random ordering maps), `cardDanceTransform` (per-tile fly-in/out staggered by the map, easing to identity so the layer reassembles exactly). Frame-pure throughout. Verified by `npm run verify:destruction` (6 checks: shards partition the rect + sites in their cells, fracture determinism, explosion outward + frame-pure + fade, tile-grid coverage, map ordering, settled 'in' = identity). **Split out - B23-render:** turning the shards/tiles into rendered pieces. **Categories:** 25. **Perf:** medium; frame-pure.

## B23-render - Destruction piece render (browser-gated)
**Delivers:** expand a shatter/card-dance modifier into rendered pieces - the resolve-time way (per-piece stamps of the source, each clipped to its shard polygon / tile rect via a mask, transformed by `shardExplode`/`cardDanceTransform`) or a store-bake (create real shard/tile layers with the animation keyframed). Needs per-piece source clipping (polygon/rect mask on a stamp or baked layer), which is an unverifiable renderer/store integration here. The `fracture`/`cardDance` engines are the exact spec.
- **Reference replication (Nov 2026):** needed by r05 f31-98 (words shatter into shards around the brain; ref gap #19). See `refs/GAP-MATRIX.md` in the task artifacts.

## B24 - Deformation & warp ✅ (puppet engine + deform presets; mesh render split to B24-render)
**Audit finding:** the warp effects already render (bulge, pinch, twirl, wave, **ripple**, **turbulentDisplace** - all `warp`-class `applyWarpEffect` cases). **Shipped (harnessed):** (1) 8 **deform presets** over those effects (Jelly, Flag Wave, Ripple, Wobble, Melt, Bulge, Pinch, Vortex) - render now, exposed as a "Deform" row in the filters preset bar; (2) the genuinely-new **puppet mesh-warp engine** `core/warp/puppet.ts`: `warpPoint` (a point displaced by an inverse-distance-weighted blend of pin offsets - no pins = identity, one pin = uniform translate, a point on a pin's rest lands on its pos), `buildWarpMesh` (rest grid), `warpMesh` (deform every vertex). Pure + deterministic. Verified by `npm run verify:warp` (6 checks: identity, single-pin translate, pin-rest exactness, two-pin inverse-distance blend, mesh build/apply/immutability, preset validity). **Split out - B24-render:** warp the layer texture through the deformed triangle mesh (GPU). **Categories:** 12. **Perf:** medium. **Not built (out of scope / gated):** liquify brush (interactive stroke field) and displacement-map (needs a map texture) - the puppet mesh covers bezier/mesh warp.

## B24-render - Puppet mesh-warp render (browser-gated)
**Delivers:** render a layer through the `warpMesh` deformed grid - triangulate the mesh, map the source as a texture across the deformed triangles (a per-triangle textured draw, or a vertex-displaced quad grid) in the renderer. `core/warp/puppet.ts` is the exact spec; the GPU mesh draw is unverifiable here.

## B25 - Character rigging ✅ (pure solvers; rig binding/render split to B25-rig)
**Greenfield** (no prior rig code). **Shipped (pure + harnessed):** `core/rig/rigging.ts` - the solver math for posing a 2D character: `solveTwoBone` (analytic law-of-cosines IK for an arm/leg - reachable targets hit exactly with correct bone lengths, `bendSign` flips the elbow, unreachable straightens), `solveFabrik` (N-bone Forward-And-Backward-Reaching IK for tails/spines - reaches the target, preserves every segment length, root fixed), `rubberHosePath` (bendy-limb quadratic bezier), `blendJoystick` (bilinear pose blend over 4 corner poses, Character-Animator style). Verified by `npm run verify:rig` (7 checks). **Split out - B25-rig:** binding real layers to a chain + drawing the limbs + the rig UI. **Categories:** 11. **Perf:** solver eval is cheap; the rig binding/render is the heavy part. **Not built:** auto-squash (a follow-on that would drive scale from limb velocity, tying into B32 squash & stretch).

## B25-rig - Rig binding + render (browser-gated)
**Delivers:** attach layers as bones to an IK/FABRIK chain, expose draggable target/pole/pin handles on the canvas, drive the bound layers' transforms from the solved joint positions each frame, draw rubber-hose limbs, and a joystick control widget. `core/rig/rigging.ts` is the solver; this is the layer-binding + on-canvas + render integration, unverifiable here.

## B26 - Transitions & preset system ✅ (full, no split)
**Audit finding:** a rich animation-preset engine already exists (`core/animationPresets.ts` - 24 presets across Position/Fade/Scale/Rotation/Combination, `generatePresetKeyframes` resolving each preset's tracks to real keyframes at the layer's in/out, consumed by `AnimatePanel`), and effect presets (`useEffectPresetStore`) + the B13-17 look-preset bars cover the "save/browse" side. **Shipped:** (1) **Review + harden** - the preset engine shipped untested; added `npm run verify:anim-presets` (5 checks: every preset generates non-empty tracks in [start, start+dur] with ordered frames + valid property paths, fade-in ramps 0->ctx opacity, slide-left off-screen->rest, category bucketing). (2) **New drag-in transitions** (the missing ones from this batch, all driving existing properties so they render now): **Whip Left/Right/Up/Down** (position spring overshoot + a brief directional scale stretch that reads as motion blur) and **Spin In/Out** (rotation + scale + opacity), auto-exposed in `AnimatePanel`. **Categories:** 15. **Depends on:** B1 (easing) + B7 ✅. **Perf:** light. **Not built (need a blur track):** true blur/liquid dissolve transitions - the preset engine drives position/scale/rotation/opacity only; a blur-track transition would follow B12-gpu / B11c-gpu.

## B27 - Tracking & match-move ✅ (pure math; the tracker split to B27-track)
**Greenfield.** **Shipped (pure + harnessed):** the match-move MATH that consumes tracked feature positions. `core/tracking/homography.ts` - `computeHomography` (solve the 3x3 projective transform mapping a source quad to a destination quad via an 8x8 Gaussian solve - the corner-pin / planar warp), `applyHomography`, `invertHomography`. `core/tracking/matchMove.ts` - `onePointOffset` (1-point match-move), `twoPointTransform`+`applyRigid` (2-point position+rotation+uniform-scale), `smoothTrack` + `stabilizeCorrections` (warp-stabilize: correction = smoothed - raw cancels high-frequency shake). Verified by `npm run verify:tracking` (7 checks: homography identity / exact corner mapping / invert round-trip, 1- and 2-point match-move exactness, smoothing, stabilise reduces jitter >40%). **Split out - B27-track:** the actual tracker (find + follow features across frames). **Categories:** 16. **Perf:** the math is trivial; the tracker is the heavy part.

## B27-track - The tracker (browser-gated)
**Delivers:** follow point/planar features across video frames (normalized cross-correlation of a search patch, or reuse the B6 optical-flow field) to produce the per-frame positions/quad that `homography.ts`/`matchMove.ts` consume, plus the on-canvas track-point UI and apply (corner-pin a layer / match-move / stabilize). Needs decoded video frames + per-frame image correlation - browser, unverifiable here.

## B28 - Keying ✅
**Delivers:** chroma/luma key, spill suppression, edge refine, screen replacement. **Categories:** 22. **Perf:** medium.

**Shipped (harnessed + rendering now):**
- Pure keying core `src/core/keying/keying.ts` (leaf module, no imports): `rgbToYCbCr` (BT.601), `luma709` (BT.709), `chromaKeyAlpha` (Cb/Cr chroma-plane distance, so it keys evenly across a lit vs shadowed backing - the property naive RGB-Euclidean fails), `lumaKeyAlpha` (soft threshold + invert), `suppressSpill` (green/blue despill by key channel), `chokeMatte` (separable erode/dilate) and `featherMatte` (separable box blur), plus `dominantChannel`. Deterministic; proved by `scripts/verify-keying.mjs` (`npm run verify:keying`, 9 checks incl. the luminance-independence property).
- CPU-bake **Chroma Key** image tool that renders today (mirrors Color Match / Grade / Cutout): `src/engine/chroma-key/chromaKey.ts` (`renderChromaKey` builds the matte, chokes then feathers it, despills RGB, bakes a straight-alpha transparent PNG; `sampleBitmapColor` eyedropper), `src/store/chromaKey.ts`, `src/ui/panels/chroma-key/ChromaKeyModal.tsx` (key-colour swatch + eyedropper, tolerance/softness/despill/choke/feather, checker preview). Wired into the image-asset "AI" menu (`menuDefinitions.ts`), mounted in `MediaPool.tsx`, and surfaced as an Inspector Tools button (`Inspector.tsx`). Apply imports the keyed PNG via `mediaAssetManager.importImage` -> `addImageFromAsset`; the straight-alpha pipeline composites it natively (no renderer change).

**Deferred to B28-gpu (browser-gated, unverifiable here):** the live per-layer WGSL keyer. A crude green-only chromaKey effect already exists (`EFFECT_TYPE.chromaKey=163`, RGB-Euclidean, single frozen slider) - id 163 is serialized/frozen, so upgrading its WGSL math to YCbCr Cb/Cr distance + key-channel despill would change the look of saved projects; that upgrade plus a real color-picker/multi-param filter UI (`filterDefinitions.ts`) is B28-gpu. Edge refine already has a live GPU path (matteExpansion/featherAlpha). Screen replacement / difference key needs a second texture binding (renderer bind-group change) and is out of scope here.

## B29 - Footage cleanup & beauty ✅
**Delivers:** denoise, deflicker, skin/beauty retouch. **Categories:** 23. **Perf:** **HEAVY** - dedicated.

**Shipped (harnessed + rendering now):**
- Pure cleanup core `src/core/cleanup/cleanup.ts` (leaf, no imports): `boxBlur1` (separable), `surfaceBlur1` (edge-preserving range-limited blur = the denoise / skin-smooth primitive; keeps real edges), `frequencySeparate`/`recombine` (split tone from texture so retouch smooths tone while keeping pores; lossless at detail 1), `movingAverage` + `deflickerGains` (temporal per-frame luma -> correcting gain), and `ellipseMaskField` (soft face mask). Deterministic; proved by `scripts/verify-cleanup.mjs` (`npm run verify:cleanup`, 6 checks incl. edge-preservation and flicker-smoothing).
- CPU-bake **Retouch** image tool that renders today (mirrors the Chroma Key / Color tools): `src/engine/retouch/retouch.ts` (`renderRetouch` = global denoise + edge-preserving skin smooth with frequency-separation detail keep, optionally limited to detected faces), `src/store/retouch.ts`, `src/ui/panels/retouch/RetouchModal.tsx` (Denoise / Skin smooth / Detail keep / Radius sliders + a "Faces only" toggle that runs the browser FaceDetector and reuses `face-blur` `ellipseMask` geometry). Wired into the image "AI" menu, mounted in `MediaPool.tsx`, and an Inspector Tools button. Apply imports the baked PNG via `mediaAssetManager.importImage` -> `addImageFromAsset`; original untouched.

**Deferred to B29-video (browser/video-gated, unverifiable here):** temporal **deflicker apply** - the gain math is pure + harnessed (`deflickerGains`), but extracting per-frame luma needs the browser video decoder (a `sceneDetect`-style `videoDecoderPool.decodeFrame` loop) and re-exposing frames across time cannot run/verify in node. Also a live per-layer WGSL denoise/retouch effect. Both ship there. Non-destructive still-image retouch is the rendering-now surface; deflicker is inherently multi-frame.

## B30 - Practical VFX compositing ✅
**Delivers:** an add/screen composite workflow for stock elements (fire/smoke/sparks/blood), light leaks. **Categories:** 24. **Perf:** light - mostly blend modes + asset workflow (leans on B11).

**Key audit finding:** layer-level Screen/Add blend renders on canvas TODAY only for `generativePattern` layers (dedicated GPU pipeline variants: normal/add/multiply/screen). Image/shape/text/video content-layer blend is still the `B11c-gpu` gap. So the rendering-now VFX element is a full-frame **generativePattern** set to screen/add - which composites additively today. (We do NOT bundle copyrighted stock fire/smoke video; the shipping elements are procedural.)

**Shipped (harnessed + rendering now):**
- Pure VFX core `src/core/vfx/vfxElements.ts` (leaf, imports only the pattern-config types): a curated `VFX_ELEMENTS` catalog (light leaks / film burns / atmosphere - warm black-anchored palettes so screen/add only adds highlights) + `buildVfxSweep` (opacity envelope fade-in/hold/fade-out + film-burn flash + optional position drift, emitted as keyframes; frame-pure). Proved by `scripts/verify-vfx.mjs` (`npm run verify:vfx`, 6 checks).
- One-command editor action `addVfxElement(id)` (editor.ts): drops a full-frame generativePattern with the element's warm pattern config, sets `blendMode` to screen/add, and bakes the sweep keyframes - undoable, one command.
- UI: a **Light Leak** button in the CanvasToolbar (one-click adds the default warm leak, renders now) and a **VFX Looks** picker in `GenerativePatternPanel` that applies any curated leak/burn/atmosphere look + its screen/add blend to a selected pattern layer. The pattern's own `speed`/time evolution animates the overlay frame-purely; `buildVfxSweep` adds the fade/drift.

**Leans on (already ✅):** blend-mode model (B11c), the generative-pattern engine (B17) + warm palettes, `animationPresets` keyframe pattern. **Gated:** true Screen/Add compositing for image/shape/text element layers remains `B11c-gpu` (browser). Light leaks sidestep it by being generativePattern layers, which already blend.

## B31 - Audio-reactive & data-driven ✅ (audio->keyframes shipped; visualiser/data-binding split out)
**Delivers:** audio→keyframes, waveform/bar/circle **visualisers**, beat/transient sync, data/spreadsheet/JSON binding, animated counters. **Categories:** 18. **Depends on:** existing audio pipeline. **Perf:** medium.

This is a five-feature batch; per the split rule the strong rendering-now core shipped and the FFT visualiser + data-binding split into gated rows. **Animated counters already ship** (the `counter` animation-item, `animation-items/engine.ts` evaluateCounter) - nothing to build.

**Shipped (harnessed + rendering now) - audio->keyframes + beat sync:**
- Pure core `src/core/audioReactive/audioReactive.ts` (leaf, no imports): `frameAmplitude` (per-frame RMS envelope), `smoothEnvelope` (attack/release), `mapAmplitude` (gain/threshold/exponent curve), `buildAmplitudeTrack` + `buildBeatTrack` (+ `secondsToFrames`) emitting plain keyframes for scale/opacity/rotation/position. Deterministic; proved by `scripts/verify-audio-reactive.mjs` (`npm run verify:audio-reactive`, 6 checks).
- Browser glue `src/engine/audio/audioReactive.ts`: `generateAudioReactiveTrack` decodes via `extractMonoAudio` (the same decode beat detection uses), runs the pure math (amplitude) or the pure `detectBeats` (beat), returns a keyframe track. Reuses B-era `detectBeats`/`computeRms` infrastructure; only the decode is browser-only.
- UI: `src/store/audioReact.ts` + `src/ui/panels/audio-react/AudioReactModal.tsx` (pick an audio/video source, driven property, Amplitude vs Beat, min/max + sensitivity/smoothness/threshold or decay), launched from the clip context menu ("Audio React..."), mounted in `MediaPool.tsx`. Apply writes the keyframes via `updateLayerProperty(layerId,'<path>.keyframes', kf[])` (one undoable command); they then play + export frame-purely.

**B31-data SHIPPED (2026-09-25, bake-to-keyframes):** bind a CSV column or a JSON-array field to a layer property. Pure `src/core/dataBinding/dataBinding.ts` (leaf; reuses the audio core's `ReactTarget`/`Track`/`toValue` - no duplication): `parseCSV` (quoting / `""` escapes / CRLF / ragged rows), `columnValues` (by header, case-insensitive, or index), `parseJSONSeries` (array of numbers, or a dot-path field of an array of objects), `toNumbers`, `mapSeries` (auto-normalise or explicit domain -> [min,max] + invert), `buildDataTrack` (N values -> keyframes spread across a frame span, dedup/last-wins). Verified by `verify:data-binding` (13 checks). It's the **audio-react pattern**: `store/dataBind.ts` + `ui/panels/data-bind/DataBindModal.tsx` (file/paste CSV or JSON, pick column/field + driven property + min/max/frame-span/invert), launched from the clip context-menu "Data Bind..." (Animate group) and mounted in `MediaPool`. Apply bakes ordinary keyframes via `updateLayerProperty(layerId, '<path>.keyframes', kf)` (one undoable command) - fully synchronous, no decode, plays + exports frame-purely, persists as ordinary keyframes (no new persisted type). `applyOverrides`/cloner data-binding were NOT needed (those set a single static value; an animating value is a keyframe track).

**Deferred:** `B31-viz` (bar/circle **spectrum** visualiser) needs an offline FFT that does not exist anywhere (beat detection is energy-flux, no FFT) plus a bar/arc render surface - browser/new. **Follow-up for B31-data:** a *live* binding (re-evaluated, persisted) and a *content-override* case (data field -> text/color, which is where `core/overrides.ts` applyOverrides + the cloner `dataBinding` path would be reused) - the bake model above covers the numeric time-series case.

## B32 - Motion-design principle rigs ✅ (4 keyframe rigs shipped; echo/secondary split out)
**Delivers:** anticipation, follow-through/overlapping action, secondary motion, squash & stretch, staggered offset, motion trails/smears/echo - as one-click **applyable behaviours/rigs**. **Categories:** 19. **Depends on:** B1, B7 (both ✅). **Perf:** light.

Six deliverables; the four that are pure keyframe transforms shipped now (harnessed, rendering), and the two that need a render pass / cross-layer plumbing split into gated rows.

**Shipped (harnessed + rendering now):**
- Pure core `src/core/motionRigs/motionRigs.ts` (leaf, imports only types; mirrors `keyframeAssistants.ts`): `addAnticipation` (insert a windup keyframe opposite the first move), `addFollowThrough` (set an overshoot/settle ease - backOut/elasticOut/bounceOut - on the segment into the rest pose, rendered live by `keyframeEase.segmentProgress`, no bake), `buildSquashStretch` (per-frame volume-preserving scale keyframes driven by position speed - stretch along the motion axis, squash the other, scaleX*scaleY = baseline area), and `shiftKeyframes` (frame shift for stagger). Deterministic; proved by `scripts/verify-motion-rigs.mjs` (`npm run verify:motion-rigs`, 7 checks).
- Store action `applyMotionPrinciple(layerIds, principle, opts)` (editor.ts): picks the primary animated transform property (or drives scale from position for squash & stretch; shifts all keyframed transform props by a per-layer `computeStaggerOffsets` delay for stagger), applies to the selection in one undoable command. Reuses the existing `stagger` engine for the eased per-layer delays.
- UI: a **Principles** section in `AnimatePanel.tsx` (Anticipation / Follow-Through / Squash & Stretch / Stagger buttons) targeting the selected layer(s). The rigs rewrite ordinary keyframes, so they play + export frame-purely.

**B32-secondary SHIPPED (2026-09-25, spring-damped follow, baked):** a child trails a picked layer's motion with a lag (overlapping action). Pure additions to `core/motionRigs/motionRigs.ts`: `springFollow` (semi-implicit-Euler spring integrator that follows a per-frame series - lag + optional overshoot, deterministic), `springParamsFromControls(lag, bounce)` (0..1 UI controls -> stiffness/damping; bounce=0 is critically damped), `buildSecondaryTracks` (parent per-frame samples -> child position+rotation keyframes with the child's constant offset preserved). Verified by `verify:motion-rigs` (now 13 checks: step lags+converges, critically-damped-no-overshoot vs bouncy-overshoots, stability, offset). Store `applySecondaryMotion(childId, parentId, opts)` (editor.ts) samples the FOLLOWED layer's own LOCAL transform per frame via `evaluateVec2`/`evaluateNumber` (they ignore the scene graph - exactly its own motion; this is why the "cross-layer read absent from ExpressionContext" wasn't a blocker: a BAKE reads the evaluator directly), springs each channel, bakes over the child's `[inPoint,outPoint)` span, `deepSet`s position (+ rotation only if the followed layer rotates) and drops separated-dims, one `settleComposition` + `exec`. UI: a "Secondary Motion" section in `AnimatePanel.tsx` (follow-target dropdown from `composition.layers` + Lag/Bounce sliders + Apply). **Caveat:** samples + writes LOCAL transforms, so it's exact when the child and the followed layer share a scene-graph parent (both top-level = the common case); a differently-parented child follows in its own local space. **Deferred:** `B32-render` (echo / motion trails / smears) - a transform echo is feasible at resolve-time (the cloner staggered-local-time path already stamps delayed copies), but a dedicated echo post-pass and a pixel-accurate afterimage (video / animated text / particles) need a GPU render-target accumulation; the `filterDefinitions` echo/smear/trails/ghosting sliders are currently locked as unimplemented.

---

**All B-batches (the After-Effects feature plan) are ✅ or a documented gated/skip row.** AE browser-gated backlog (GPU/WGSL, Rapier-WASM sims, ML/FFT, video-decode, render-target passes): B10d, B10e + B11b-gpu (✅ 2026-10-14, headless-GPU verified), B11c-gpu, B12-gpu, B13-gpu, B14-gpu, B15-gpu, B16-gpu, B17-gpu, B21-sim, B23-render, B24-render, B25-rig, B27-track, B28-gpu, B29-video, B31-viz, B32-render. 3D batches (B18, B22, and B20's full-3D scope) are intentionally skipped (2.5D-only). (B31-data + B32-secondary ✅ shipped 2026-09-25.)

**The NODE-BUILDABLE backlog is now exhausted** - every remaining `⬜` is browser-gated (WGSL/GPU, Rapier-WASM, ML/FFT, video-decode, or render-target passes) and needs a WebGPU/WASM browser session to build + verify. B13-gpu (vignette) + B14-gpu (pixel-sort/datamosh) + B15-gpu (HSL secondary) ✅ shipped 2026-09-25 (browser-verify-pending; B15-gpu SPLIT - its 3D-LUT bind surgery is now **B15-gpu-lut**). The `▶ next` marker is now on **B16-gpu**, but the founder can pick any gated row to tackle with a browser open. Highest-leverage gated rows: **B10d** (track-matte composite - unblocks the shipped matte model), **B11b-gpu**/**B11c-gpu** (adjustment-below + content blend modes - foundational render work), **B12-gpu** (bloom pyramid). NOTE: from here every batch writes real WGSL/GPU/WASM that only a WebGPU browser can verify - the founder must eyeball each.

**The active queue is now the PB (playback performance) batches below** - `/next-batch` points at **PB1**.

---

## Playback performance batches (PB1-PB7)

Source: the video/image playback perf audit ([`PLAYBACK-PERF-AUDIT.md`](./PLAYBACK-PERF-AUDIT.md), a 6-agent code+research audit). Batch 1 (the 6 quick wins - scrub coalescing, `retainOnly`, pattern/lottie stable textures, binary keyframe search, classic drop-to-newest) already SHIPPED (commit 404fb33); the deferred quick win + the structural/heavy fixes are queued here. These are the video **hot path** (browser-only WebGPU/WebCodecs), so most need a runtime eyeball the founder runs after each batch; verification is gates + any harnessable pure logic, then a manual browser scenario list. Frame-purity + the scheduler's open-frame cap (`MAX_OPEN_FRAMES_PER_ASSET`) are non-negotiable invariants for every one.

### PB1 - Decoded-frame LRU on the mediabunny path ✅ (shipped da346d9; browser scrub-test owed)
- **Delivers:** a small (3-4 entry) LRU of recently-decoded frames on the live mediabunny backend so backward / oscillating scrubs BEYOND the scheduler's 8-frame buffer hit the cache instead of tearing down the cursor and re-walking the whole GOP. Ports the legacy worker's 4-frame decoded cache (`videoWorker.ts:472-478`).
- **Source:** PLAYBACK-PERF-AUDIT recommendation #2 (the deferred quick win).
- **Depends on:** nothing (additive to `mediabunnyController`).
- **Perf weight:** medium. **The real risk is VideoSample/VideoFrame lifecycle** (a close-while-in-use bug crashes playback) - build it with the browser open.
- **Likely files:** `src/engine/video/mediabunnyController.ts` (cache keyed by exact source index, checked in `decodeFrame` routing before the jump decision; close on evict); reuse `src/engine/cache/lruCache.ts`.
- **Verification:** gates green; manual browser: scrub backward + oscillate around a point on a long clip and confirm it's instant, no leaked/detached-frame errors in the console, memory stays flat.

### PB2a - Keyframe-snap-then-refine on far seeks ✅ (shipped c24b482; browser scrub-test owed)
**Shipped:** on a far seek/scrub the nearest key frame is shown immediately (~1 decode) instead of
freezing while the exact frame walks the GOP, then refined to exact. `mediabunnyController`
`getNearestKeyframeIndex` (read-only `EncodedPacketSink.getKeyPacket`) -> `videoDecoderPool`
`getNearestKeyframe` -> `frameScheduler` prefetches the key frame while scrubbing (shared `requestDecode`
helper + `isScrubbingNow()`) -> the renderer's classic drop-to-newest miss branch (PB batch 1) uses an
unbounded present distance WHILE SCRUBBING so the snapped keyframe shows (playback keeps the tight
window). Fail-safe: falls back to holding the last frame if nothing suitable is buffered, playback
untouched. Gates green; runtime verification is a founder scrub-test.

### PB2b - Real half-res proxy decode ✅ (shipped dc27ca8; browser scrub-test owed)
**Shipped:** `mediabunnyController.applyProxy` downscales the decoded frame via
`createImageBitmap({resizeWidth,resizeHeight})` when `proxyScale < 1` (the scheduler sets 0.5 for >1080p
assets while scrubbing), cutting the ~33MB/frame 4K upload/convert/texture cost to ~scale^2. **Scope
refinement:** used the legacy createImageBitmap-resize approach rather than a parallel CanvasSink decode
cursor - far less surface, same win, and decodeFrame keeps returning a `VideoFrame` (built from the
resized bitmap, no decoder slot) so no return-type ripple. Fail-safe: no-op during normal playback
(proxyScale === 1), any error returns full-res; export uses a separate full-res path. Gates green;
runtime verification is a founder scrub-test. (Proxy cuts pixel cost, not the GOP walk - PB2a already
covers the freeze.)
- **Delivers:** (a) on a far seek/scrub present the nearest already-decodable keyframe INSTANTLY (one decode) while the exact frame decodes forward, refine on settle - kills the "freeze then snap"; expose keyframe positions (mediabunny `getKeyPacket`; today `getKeyframes` is stubbed to `[]`). (b) implement the real 0.5x downscale decode behind the already-wired `setProxyMode` (currently a no-op stub) via a mediabunny CanvasSink, full-res on settle.
- **Source:** PLAYBACK-PERF-AUDIT #7 + #8 - together the 4K scrub-freeze fix.
- **Depends on:** PB1 helps but not required.
- **Perf weight:** heavy (browser). Note: a 0.5 decode-scale still walks the GOP, so #8 needs #7 to remove the freeze.
- **Likely files:** `src/engine/video/mediabunnyController.ts` (CanvasSink proxy + `getKeyPacket`), `src/engine/video/videoDecoderPool.ts` (`getKeyframes`), `src/engine/video/frameScheduler.ts` (snap request on jump). The proxy activation plumbing (`activateProxyForLargeAssets`) is already wired.
- **Verification:** gates; manual browser: far-seek a 4K long-GOP clip shows a frame within ~1 decode (no ~1s freeze); scrubbing 4K is smooth at reduced quality then sharpens on pause.

### PB3 - Frame-keyed resolve memoization ✅ (coarse whole-frame memo shipped 9601525; built ahead of PB2 as the safe-to-verify-blind batch)
**Shipped:** `TimelineEngine` now memoizes resolved frames by frame number (`engine/timeline.ts`), cleared
whenever `composition` or the resolve context changes (both replaced on every edit via the immutable
store + the Viewport effect, which now also depends on `styles` - the one resolve input outside
`composition`). Paused repaints, scrub revisits and loop playback become a map lookup instead of a full
whole-composition re-resolve. Proven byte-identical + correctly-invalidated by `verify:resolve-cache`.
**Deferred (finer):** the per-layer dirty-skip repurposing the renderTree dirty-set (a bigger change) -
revisit only if profiling shows FIRST-pass resolve is still hot.
- **Delivers:** memoize a layer's `ResolvedLayer` by `(layerId, frame)`, invalidated on edit, and skip re-resolving layers / static sub-comps unchanged since the last frame - so `resolveFrame` stops re-resolving the ENTIRE composition every played frame + every scrub sample. Precomps whose sub-comp is static across many parent frames benefit most.
- **Source:** PLAYBACK-PERF-AUDIT #6/#13 - the long-TIMELINE CPU floor (many clips, dense keyframes, nested precomps).
- **Depends on:** nothing; repurposes the existing RenderTree dirty-tracking (`renderTree.ts` `syncFromLayers` builds content signatures, currently discarded via `markAllClean`).
- **Perf weight:** heavy, but mostly PURE CPU logic -> harnessable. Frame-purity is critical: the memo MUST be byte-identical to a fresh resolve (prove with a fuzz harness, like `verify:keyframe-search`).
- **Likely files:** `src/core/interpolation.ts` (`resolveFrame`), `src/engine/cache/renderTree.ts`; new `scripts/verify-resolve-memo.mjs`.
- **Verification:** new harness proving memoized == fresh resolve over random edits/frames; gates; manual browser: a long, keyframe-dense / precomp-heavy timeline scrubs without the per-frame CPU stall.

### PB4a - Proxy-planning policy ✅ (shipped 2540bf6)
**Shipped:** `src/engine/video/proxyPlan.ts` `planProxy(sourceMeta)` - pure policy deciding whether a
source gets a low-res short-GOP proxy and its target dims/GOP: proxy for >1080p OR >60s footage,
downscaled to <=1280 long edge (aspect-preserved, even), all-intra (keyframeInterval 1) for ~1-decode
seeks; frame rate + count preserved (1:1 index mapping). Proven by `verify:proxy-plan` (5 checks).
Unwired until PB4b imports it (the harness is the proof it's intentional).

### PB4b - Background transcode worker + fail-open preview routing ✅ (shipped 6b085f8; browser scrub-test owed)
**Shipped, FAIL-OPEN (built despite no-browser because it can't regress existing playback/export):**
`proxyTranscodeWorker.ts` (off-thread mediabunny `Conversion` -> downscaled proxy MP4), `proxyTranscoder.ts`
(lazy worker, serialized, timeout, returns null on any failure), `videoDecoderPool` proxy registry +
`registerProxy`/`unregisterProxy` + `decodeFrame` routes to the proxy for PREVIEW and self-heals to the
original on any proxy decode error (export + metadata always original), and `assetManager.maybeBuildProxy`
(fire-and-forget on import). Verified: tsc/lint/build (worker chunk emitted)/99 harnesses. The
transcode + scrub BENEFIT is browser-only (scrub-test a freshly-imported 4K clip). **Limitation:**
fresh-import + in-session only - the proxy isn't persisted, so a reload re-uses the original (or would
re-transcode). That's PB4c.

### PB4c - Persist the proxy to OPFS ✅ (shipped 959ae41; browser reload-test owed)
**Shipped:** `proxyStore.ts` (guarded OPFS load/save/delete keyed by a reload-stable asset id);
`assetManager.maybeBuildProxy` persists the proxy after registering it, and `restoreOrBuildProxy` (wired
into the reload path) loads the persisted proxy if present else rebuilds it. Removes per-session
re-transcoding and makes the proxy apply to reloaded projects. Fail-open (OPFS miss/error -> rebuild or
original). Gates green; runtime substance (OPFS I/O across reload) needs a browser test. **PB4 (a+b+c)
is now complete.**

### PB4 - Background all-intra / short-GOP proxy to OPFS (original combined spec, now PB4a+PB4b)
- **Delivers:** on import, transcode originals in a background worker to a low-res, short-keyframe-interval (ideally all-intra) proxy so every seek is ~1 decode; edit against the proxy, relink to full-res only for export. Persist the proxy (+ filmstrip/waveform) to OPFS/IndexedDB so it survives reload.
- **Source:** PLAYBACK-PERF-AUDIT #14 - the definitive long-video seek fix every desktop NLE ships.
- **Depends on:** PB2 (proxy routing) conceptually; the `videoDecoderPool` facade already routes per-asset so a proxy source swaps behind it. mediabunny has the WebCodecs encoder/muxer; project-system already persists media to IndexedDB.
- **Perf weight:** heavy (browser + worker). Mirror the existing per-import audio/thumbnail worker pattern.
- **Likely files:** new proxy-transcode worker, `src/engine/media/assetManager.ts` (import hook + relink-for-export), `src/engine/video/videoDecoderPool.ts` (proxy vs original source), OPFS persistence in `project-system`.
- **Verification:** gates; manual browser: import a long 4K clip, confirm background proxy generation + instant scrubbing once ready, correct full-res export, proxy survives reload.

### PB5a - Global decode-cursor budget ✅ (shipped be61cd0; browser test owed)
**Shipped, FAIL-OPEN:** `cursorBudget.ts` pure `cursorsToEvict` (harnessed, `verify:cursor-budget`) +
`mediabunnyController.enforceCursorBudget` cap total open cursors at 12 (under the ~16-decoder ceiling),
tearing down the LRU cursors when many clips would otherwise black-frame. An evicted cursor just reseeks
on next use; a `busy` flag + the existing gen-supersede machinery mean a wrong eviction can't break
playback. Drop-to-newest was already shipped (PB batch 1 + PB2a).

### PB5b - Adaptive prefetch lookahead + cursor-pool-sizing ⬜ (browser-gated, NOT fail-open)
**Deferred (not safe blind):** adaptive lookahead is constrained by the `LOOKAHEAD < MAX_OPEN_FRAMES_PER_ASSET`
invariant that prevents the decoder-stall "unplayable" freeze - widening it REGRESSES playback if wrong
(not fail-open), so it needs browser profiling. Cursor-pool-sizing (fixed 2 -> active layers per asset)
needs the scheduler's per-asset layer counts threaded in. Build with the browser open.

### PB5 (combined spec, now PB5a + PB5b) - Adaptive prefetch + drop-to-newest + global decoder/cursor budget
- **Delivers:** widen the prefetch lookahead when decodes are cheap (proxy/all-intra) and keep it narrow for 4K long-GOP, staying under `MAX_OPEN_FRAMES_PER_ASSET`; extend drop-to-newest presentation fully (batch-1 added the classic-path miss fallback); add a global decoder/cursor budget that tears down idle cursors (LRU) near the ~12-14 mark and sizes the per-asset cursor pool to layers-per-asset instead of a fixed 2.
- **Source:** PLAYBACK-PERF-AUDIT #7(present)/#9/#10.
- **Depends on:** PB2/PB4 (adaptive window benefits most once proxy exists).
- **Perf weight:** medium (browser). Respect the open-frame-cap invariant in `frameScheduler.ts`.
- **Likely files:** `src/engine/video/frameScheduler.ts`, `src/engine/video/mediabunnyController.ts` (cursor budget/sizing), `src/engine/video/videoDecoderPool.ts` (adapt the existing `MAX_ACTIVE_WORKERS` LRU as the global budget).
- **Verification:** gates; manual browser: many-clip timeline doesn't hit black frames (decoder ceiling); 4K playback doesn't underrun.

### PB6 - Filmstrip/thumbnail decode lane + OPFS sprite cache ✅ DONE (browser scrub-test owed)
**Shipped (harnessed pure core + fail-open browser lane):** the timeline filmstrip no longer decodes a frame per cell through the shared playback cursor (the audit found BOTH thumbnail features - the live strip and the contact-sheet/scene-detect - rode `videoDecoderPool.decodeFrame`). New pieces, all additive:
- `engine/video/thumbnailSprite.ts` - PURE planning/layout/lookup geometry for a packed atlas (density = 1 thumb/sec capped at MAX_THUMBS=200 with the interval widening to span longer clips; grid bounded to MAX_ATLAS_DIM=4096; `cellRect`/`cellIndexForTime`). Harnessed by `verify:thumbnail-sprite` (9 checks).
- `engine/video/thumbnailLane.ts` - the DEDICATED lane: its own mediabunny `Input`+`VideoSampleSink` walked forward ONCE, packing frames into an `OffscreenCanvas` atlas. Never touches `AssetCtl.cursors`/`frameCache`/the cursor budget; returns the iterator in `finally` so its one decoder closes promptly. Browser-gated + fail-open (returns null on any failure).
- `engine/video/thumbnailSpriteStore.ts` - OPFS persistence mirroring `proxyStore` (atlas PNG + JSON meta sidecar, keyed by the reload-stable asset id, fully fail-open).
- `engine/video/thumbnailSpriteManager.ts` - serializes builds (a tail promise → at most ONE thumbnail decoder open, clear of the ~16 ceiling), LRU-bounds the in-memory atlas cache (24), and exposes a zustand `ready` signal so the strip repaints when a sprite lands.
- Wired into `assetManager` import + reload (mirrors `maybeBuildProxy`/`restoreOrBuildProxy`). `TrackArea`'s `VideoThumb` draws the right atlas cell (ZERO decode) when a sprite is ready and repaints reactively; **falls back to the existing `decodeFrame` path when it isn't**, so the filmstrip never regresses.

Gates: tsc 0, lint 125 baseline, build ok, **102 harnesses** (`npm test`). **Browser scrub-test owed (founder):** confirm a fresh 4K import builds its filmstrip without stealing the playback cursor (scrub stays smooth during the build), and thumbnails persist across reload (no re-decode storm). **Deferred (non-blocking):** build the sprite from the low-res proxy blob for speed (currently the original), move the pack to a worker, and repoint the contact-sheet/scene-detect one-offs (menu tools) onto the lane too.

- **Delivers:** generate timeline thumbnails/filmstrips on a DEDICATED decode lane (not the playback cursor) via mediabunny `samplesAtTimestamps` / a CanvasSink at target size, snapped to keyframes, and persist packed sprite sheets to OPFS so they aren't re-decoded on reload - prevents the "thumbnail decode storm" starving playback on a long timeline.
- **Source:** PLAYBACK-PERF-AUDIT #11.
- **Depends on:** nothing; `thumbnailSheet.ts` (sprite packing) + `sceneDetect.ts` exist - confirm they use a dedicated decoder, not the playback cursor.
- **Perf weight:** medium.
- **Likely files:** thumbnail/filmstrip generation modules, `project-system` OPFS persistence.
- **Verification:** gates; manual browser: scrubbing while a long timeline builds thumbnails stays smooth; thumbnails persist across reload.

### PB7 - Range-stream URL assets + chunk-range planner ✅ DONE (SPLIT - browser/invasive halves gated)
**Audit finding (why this split):** the app is local-first and mediabunny's `BlobSource` **already reads a local File lazily by byte range** (only the moov/cues + requested samples, bounded 8MiB cache) - so a local import was never fully buffered, and even `readChunked`'s reassembled `new Blob(parts)` is read lazily (disk-backed join, not a RAM spike). The two genuinely-wrong things were: (1) a URL source was fully downloaded via `fetch().blob()` before frame 1 - but that branch is **dead** today (every caller passes a File; the Drive/Library path is `LIBRARY_ENABLED=false`); (2) `readChunked` pulls **all** >512MB chunk records from IDB up front. The high-value work (remote streaming, zero-copy upload) is thus either dormant or a heavy unverifiable WGSL fork, so per the batch discipline the verifiable core ships and the rest is gated.

**Shipped (harnessed core + low-risk wiring):**
- `engine/video/videoChunkPlan.ts` - PURE chunk-range planner (`planChunkRange(fileSize, chunkSize, start, end)` → the ordered `{chunkIndex, startInChunk, endInChunk}` slices covering a byte range; `chunkCount`). The missing primitive a lazy `CustomSource.read(start,end)` needs to replace `readChunked`'s eager join. Mirrors `saveChunked`'s slice arithmetic so a planned read maps onto exactly the stored bytes. Harnessed by `verify:chunk-plan` (8 checks incl. a reassembly round-trip). Unwired-but-intentional (PB4a precedent) - consumed by PB7-lazy.
- `mediabunnyController._init` now builds the source via **`UrlSource`** for a string/URL (HTTP range streaming, no full download) instead of `fetch().blob()`; a local Blob still uses `BlobSource` (byte-identical). Fail-open: a UrlSource construction failure falls back to the old full-download path. Removes the "buffer the whole remote file before frame 1" anti-pattern so the URL branch is correct if/when a remote asset source is re-enabled.

Gates: tsc 0, lint 125 baseline, build ok, **103 harnesses** (`npm test`), em-dash clean.

**Split out (gated):**
- **PB7-gpu** - zero-copy `device.importExternalTexture` for PLAYING frames. Heavy: a `texture_external` bind-group-layout + WGSL (`textureSampleBaseClampToEdge`) **pipeline fork** of the shared IMAGE_SHADER (external textures expire per-submit, can't be a render attachment or feed the effects/RTT passes), reserving the pooled owned `copyExternalImageToTexture` texture (videoTextureCache) for the paused/effects/last-frame-hold case. Unverifiable WGSL + risk to the hot render path → browser-gated.
- **PB7-lazy** - the lazy chunked-local read: a mediabunny `CustomSource` whose `read(start,end)` uses `videoChunkPlan` to pull only the overlapping IDB chunk record(s), replacing `readChunked`'s `new Blob(parts)`. Needs an `initAsset`→Source plumbing change + a real decode to verify; modest win (BlobSource already lazy) so lower priority → browser-gated.

- **Delivers:** (a) feed mediabunny a range-based streaming source for URL/Supabase/Drive assets instead of `fetch().blob()` (which buffers the whole file before frame 1), and lazy range-read >512MB chunked local assets instead of concatenating every chunk up front; (b) optional: draw PLAYING frames via `device.importExternalTexture` (zero-copy `texture_external`), reserving the pooled owned texture for the paused/effects/last-frame-hold case.
- **Source:** PLAYBACK-PERF-AUDIT #12 + #15.
- **Depends on:** nothing (local File imports already stream lazily via mediabunny `BlobSource` - extend that to URL/chunked).
- **Perf weight:** medium (browser).
- **Likely files:** `src/engine/video/mediabunnyController.ts` (source construction), `src/engine/media/assetManager.ts` (chunked reassembly), `src/engine/renderer.ts` + `src/engine/video/videoTextureCache.ts` (importExternalTexture hybrid path).
- **Verification:** gates; manual browser: a long URL-hosted clip shows its first frame without a full-file download stall; playback uploads stay cheap at 4K.

---

## Bricks-tutorial gaps (B33-B42, from the Nov 2026 gap analysis)

Source: the YouTube tutorial-channel project compared every technique in the 4 Bricks (@bricksdept) TARGET videos (liquid glass n0g4HXxx03s, UI designs x3SZvxoOmi0, shape morph XJIr419bY9E, smooth camera PdHYC0gqIPA) and the text-animation video MpaGgpw9Qys against the code. The full table is in the task artifact `flashfx/gap-analysis.md`. Already shipped in that step (not batches): animator "Characters Excluding Spaces" + Tracking (em), per-glyph text motion blur, mixed styles / accent word, 4 kinetic title presets (incl. a 2-animator stack), and a fix for per-glyph stamps drawn offset (`verify:textanimator`, `verify:text-glyph-motion`, `verify:text-runs`, `gpu:text-kinetic`). Blend-mode rendering for GLASS is the existing **B11c-gpu**; the voice-note waveform is the existing **B31-viz**. Timestamps below are Bricks beats (video id, m:ss).

## B33 - Colour keyframes ✅ (Nov 2026, wave 1A)
**Delivered:** `AnimatableColor` (RGBA keyframes, same Keyframe shape so every generic op works) stored as animated overrides under `layer.animProps` (`core/animProps.ts`): `fillColor` / `strokeColor` on shapes, `textColor` / `textStrokeColor` on text, `glowColor` / `shadowColor` on any layer with those effects. Evaluated per frame in LINEAR light (sRGB decode, ease, encode; alpha linear; overshoot clamped), hold keys give exact swaps; absent / unkeyed = the static colour object itself (byte-identical). Friendly paths (`shape.fillColor`, `text.color`, `glow.color` ...) map onto the tracks via `canonicalKeyframePath`, which the store applies in `addKeyframe` (creates the track on first key), `setKeyframes` and `groupTargetFrames` (so easing / interpolation / delete / move all work). `Keyframe.value` widened to `number | Vec2 | Vec4`; the keyframe assistants and motion rigs are now component-wise (`core/keyframeValue.ts`) so they never truncate a colour. Timeline lists keyed overrides in an "Animated" group. Persistence: `sanitizeAnimProps` in `validation.ts`. **Verify:** `verify:anim-props` (16 checks: linear-light mix, holds, legacy byte-identity, frame purity, persistence, manifest paths) + `gpu:anim-props` (keyed fill / text colour render byte-identically to static twins on the real WebGPU renderer, red -> eased -> blue hold -> green on screen; text texture re-rasterizes per frame). **Not done:** the Inspector colour-row stopwatch (UI); text gradient stops.

- **Delivers:** keyframable colour: shape fill + stroke colour and text colour (and the text gradient stops if cheap) as an `AnimatableProperty` whose value is a Vec4 (or a parallel `fillColorProp`, whichever keeps old projects byte-identical), interpolated in linear RGB with the existing eases + hold keyframes; Inspector stopwatch on the colour rows; validation/persistence; agent action or `updateLayerProperty` path documented in `featureManifest.ts`.
- **Source beats:** XJIr 1:15-2:05 + 31:51-33:08 (fill-colour morph), XJIr 0:03-0:07 (Follow -> Following state), n0g4 0:16 + 29:52-30:50 (label colour swap), MpaGgpw9Qys 0:26 ("Fill" property word).
- **Reference replication (Nov 2026):** needed by r01 f191-300 (hue cycle), r02 f1404-1470 (black to grey), r03 f2006-2027 / f2554-2570 / f2747-2753 (toggle, button, text to white), r04 f270-350 (colour words darken), r06 f27-49 (mark tint); ref gap #3, 5 of 7 refs. See `refs/GAP-MATRIX.md` in the task artifacts.
- **Depends on:** nothing. Today `AnimatableProperty` values are number | Vec2 only (`core/types.ts:62`); shape `fillColor` is a fixed Vec4; text colour is `spans[0].style.color`.
- **Perf weight:** medium (resolve path touches every shape/text layer: keep the static fast path).
- **Likely files:** `src/core/types.ts`, `src/core/interpolation.ts` (resolveShapeLayer / resolveTextLayer), `src/core/keyframeEase.ts`, `src/ui/panels/Inspector.tsx`, `src/project-system/services/validation.ts`, `src/agent/featureManifest.ts`.
- **Verification:** gates + `scripts/verify-color-keyframes.mjs` (interpolation, hold, frame purity, legacy projects unchanged).

## B34 - Null layer + parenting UI ⬜
- **Delivers:** a "New Null" layer type (invisible controller with a transform and an on-canvas crosshair, never rendered/exported), Object menu + agent action; a parent picker in the timeline row (dropdown and/or pick-whip drag) that calls the existing undoable `setLayerParent` keeping world transforms; nested nulls.
- **Source beats:** PdHYC 2:05-2:46 + 5:35-6:57 (parent everything to chained nulls), XJIr 6:22-7:39 + 14:03-15:18 (null pivots, carousel), n0g4 45:21-46:52.
- **Depends on:** nothing. `layers.groups-parenting` notes "Parenting has no UI control yet: agent-only via setLayerParent"; groups need a selection.
- **Perf weight:** light.
- **Likely files:** `src/core/types.ts` + `factory.ts` (null layer), `src/core/interpolation.ts` (resolve as transform-only), `src/engine/renderer.ts` (skip), `src/ui/panels/timeline/TrackRow.tsx`, `src/store/editor.ts`, `src/agent/featureManifest.ts`.
- **Verification:** gates + `scripts/verify-null-layer.mjs` (null never draws, children follow, world transform preserved on parent/unparent).

## B35 - Typing caret + UI-mock template kit 🟡 partial (Nov 2026, wave 1B)
**Delivered:** (a) the typing caret: `TextLayer.caret` (`TextCaret`: style bar / block / underline, colour, width, height, gap, offsetY, radius, blinkRate, solidWhileTyping, startFrame / endFrame window) resolved in `core/textCaret.ts` as ONE rectangle stamp right after the last revealed glyph (head = past the last glyph with opacity >= 0.5 under the frame-resolved animators), placed with the same layout / advances / line start as the glyph stamps, composed under the layer world transform, drawn by the existing shape pipeline (no renderer change). Frame-pure blink (a function of the frame only), solid while typing. Persisted (`normalizeTextCaret` in `validation.ts`); instantiate rebases the caret window. Agent: `agent.setTextCaret` (one undo step). (b) four UI-mock templates in `animation-templates/categories/uiKit.ts` (plain layers + real keys, `editor.insertAnimationTemplate`): `search-bar-typing` (pill opens, placeholder, query types on behind a blue caret), `toggle-switch` (a B51 cursor clicks a settings toggle: knob slides with backOut, track colour-keys grey to green), `chat-bubbles` (sent / received bubbles with tails popping from the tail tip, typing dots), `notification-banner`. Engine fix on the way: a `hold` key in the middle of a list showed its old value one frame late (on the next key's own frame); `segmentProgress` now returns the next value at t = 1 (After Effects semantics). **Verify:** `verify:ui-kit` (22 checks: caret x = the type-on head advance on every frame and hugs the last glyph stamp, blink purity under shuffled scrubbing, solid while typing, styles / window / colour, persistence, templates instantiate with unique ids and resolve on every frame) + `gpu:ui-kit` (real WebGPU: the lime block caret is drawn within 1.5 px of the resolver on every typing frame, right of the typed text). **Not done:** templates YouTube-player card, Discord card, fast-forward badge, "Scene N" card, section card with cycling caption; an Inspector control for the caret; caret on multi-line / text-on-path text; the stock `type-on` still shows the first glyph before its start (B45: the template keys the offset from `-1 / length`).

- **Delivers:** (a) an optional caret on type-on text (thin bar after the last revealed glyph, blink rate, colour; resolve-time stamp on the existing glyph path, frame-pure); (b) animation templates: chat bubble with tail (sent / received), search bar with typing + caret, notification banner drop-in, toggle / pill state switch, YouTube-player card with Subscribe button, Discord-style community card with Join, fast-forward badge, "Scene N" reference card, section title card with cycling caption. All built from existing layers (shapes, text, animators, presets) so they stay editable.
- **Source beats:** every TARGET cold open (narration-as-UI): PdHYC 0:00-0:24, XJIr 0:00-0:28, x3SZ 0:00-0:36, n0g4 0:00-0:27; presentation overlays (style bible §5: fast-forward badge, Scene N card, section card).
- **Reference replication (Nov 2026):** needed by r03 f2590-2979 (toggle pills), r04 f116-200 / f263-288 / f351-380 (block caret, search bar), r07 f148-172 (lime block caret); the cursor half is B51; ref gap #5, 4 of 7 refs with B51. See `refs/GAP-MATRIX.md` in the task artifacts.
- **Depends on:** B33 helps the toggle state swap (not required: hold-swap two layers).
- **Perf weight:** medium (templates only; caret is one extra stamp).
- **Likely files:** `src/core/textAnimatorPresets.ts` / `src/core/interpolation.ts` (caret), `src/animation-templates/categories/ui.ts` + `catalog.ts`, `src/agent/catalogs.ts`.
- **Verification:** gates + harness for the caret position/blink purity + template instantiation (every template resolves without throwing, layer counts, ids unique).

## B36 - Text animator completion ⬜ partial (Nov 2026, wave 1B: all but save-your-own preset)
**Delivered:** keyframable selector Start / End (`TextAnimator.start` / `.end`, like `offset`; `editor.setKeyframes` / `addKeyframe` on `animators.<i>.start|end|offset` creates the property on first use); animator deltas `skew` (deg, a sheared glyph raster in `textAtlas`), `fillColor` (each glyph mixes from its own colour in linear light, stacked animators in order) and `scatter` (seeded per-unit offset, house mulberry32 hash, frame-pure); seeded randomize order (already in the selector) now harnessed under a reveal sweep; per-glyph stamps for hard multi-line and wrapped text (each laid-out line maps back onto content indices, `core/textGlyphLayout.ts`; runs / accent words and decode work per line too); presets `scatter-in`, `color-wave`, `delete-char`; Animators panel rows for skew, scatter, fill colour and a keyed Start / End indicator. **Verify:** `verify:textanimator` (skew, fill, scatter, unitRandom), `verify:rangeselector` (seeded order under a type-on sweep is a permutation, frame-pure), `verify:text-glyph-motion` (multi-line placement = the static layout, per-word across lines, keyed start / end = the static twin, skew, scatter purity), `verify:text-runs` (accent on two lines), `gpu:text-kinetic` (two-line caption stamps on the plain text, per-word reveal across both lines on the real renderer). **Not done:** save-your-own animator preset (IndexedDB user presets); keyframing Start / End from the Animators panel UI (agents and the timeline can).

- **Delivers:** keyframable selector Start and End (like Offset today), skew and fill-colour animator deltas (fill needs B33's colour interpolation or a per-stamp tint), per-glyph stamps for multi-line / wrapped text (per-line layout from `getTextLayout`, runs per line), and save-your-own animator preset (user presets in IndexedDB like effect presets, listed beside the built-ins, applied by the Animators panel and the agent).
- **Source beats:** MpaGgpw9Qys 1:52-3:04 (style 2 keys range Start), 0:26 (skew / fill property words), 6:08-6:31 (save + apply your own presets); long titles in all hooks.
- **Reference replication (Nov 2026):** needed by r03 f27-92, f546-575, f757-828, f2089-2238, f2444-2526, f2530-2589, f3092-3125, f3433-3525 (multi-line per-word animators) + f1430-1448 (seeded randomize order: add it to this batch), r07 f27-41 (fill-colour wave); ref gap #7. See `refs/GAP-MATRIX.md` in the task artifacts.
- **Depends on:** B33 for the fill-colour delta (ship the rest without it if B33 is not done).
- **Perf weight:** medium.
- **Likely files:** `src/core/types.ts`, `src/core/textAnimator.ts`, `src/core/interpolation.ts` (expandTextGlyphs), `src/ui/panels/TextAnimatorEditor.tsx`, a small preset store (mirror `store/effectPresets.ts`), `src/agent/*`.
- **Verification:** gates + extend `verify:textanimator` / `verify:text-glyph-motion` (multi-line placement, start/end keys, skew) + `gpu:text-kinetic`.

## B37 - SVG import as editable shapes ⬜
- **Delivers:** importing an `.svg` (file or paste) creates editable shape layers: `<path>` (incl. arcs -> beziers), rect (rx), circle, ellipse, line, polyline/polygon, fill/stroke/opacity, transforms flattened, `<g>` -> a group, viewBox fitted to the comp. Raster fallback stays for unsupported features (filters, masks, text).
- **Source beats:** x3SZ 13:31-21:30 (vectors stay sharp, convert to native paths, icon assets, ungroup), XJIr 2:15-5:06, n0g4 9:50-12:41.
- **Depends on:** nothing (pen paths / `PathVertex` exist; `importToPool.ts:13` lists svg as a raster image today).
- **Perf weight:** medium (parse once at import).
- **Likely files:** new pure `src/core/svgImport.ts`, `src/engine/media/importToPool.ts`, `src/store/editor.ts`.
- **Verification:** gates + `scripts/verify-svg-import.mjs` (path commands incl. relative + arcs, transforms, groups, colours, malformed input fails soft).

## B38 - Liquid-glass material ✅ (headless-GPU verified)
- **Delivers:** a glass material on any shape: backdrop blur of the composite BELOW the shape inside its outline (rounded corners follow the shape), refraction / bump of that backdrop, brightness, an inner highlight, an edge light sweep (rotating conic highlight on the stroke), outside-only shadow; plus track-matted adjustment layers (an adjustment clipped to a shape). Reuse the adjustment-layer multipass (`matteSrcTex` + `ADJUST_SHADER`) rather than a new pipeline where possible.
- **Source beats:** n0g4 0:00-0:20 (glass hook), 1:34-9:23 (refraction, frosted blur, light sweep), 14:15-17:26; x3SZ 0:22 (frosted card).
- **Reference replication (Nov 2026):** needed by r06 f366-472 (frosted pill over a photo); ref gap #17. See `refs/GAP-MATRIX.md` in the task artifacts.
- **Depends on:** B11c-gpu (overlay blend for the hairline stroke) helps but is not required.
- **Perf weight:** **heavy** (an extra scene copy + blur per glass layer; cap the count, reuse the blur pyramid).
- **Likely files:** `src/engine/renderer.ts`, `src/core/effects/adjustmentComposite.ts` (CPU twin), shape material types/UI.
- **Verification:** gates + CPU twin harness + a `gpu:glass` headless-Chrome pixel test (backdrop blurred only inside the outline, untouched frames byte-identical).
- **Built (wave 2, Nov 2026):** `ShapeLayer.glass?: ShapeGlass` (blur / refraction / highlight / lightAngle keyframable, edgeWidth,
  brightness, saturation; persisted, absent = an ordinary shape) -> `ResolvedLayer.glass`. The renderer reuses the adjustment
  multipass: for each glass shape it inserts a synthesized adjustment pass right below it (`core/effects/glass.ts
  glassAdjustmentLayer`: backdrop filters, the split-plan gaussian blur, then the mix-only pass mixes the blurred backdrop
  back by an outline mask that traces the shape exactly as the B63 SDFs draw it: rounded rect, circle / ellipse, star,
  path). The mix-only WGSL gained a glass branch (`adjustGlass` uniform): the outline field's signed distance + normal
  bend the backdrop outward across the rim (`refraction` px over `edgeWidth`) and light the rim from `lightAngle`
  (a keyed angle = the edge light sweep). The shape draws on top unchanged (low-alpha fill = tint, stroke = hairline
  edge). Agent: `editor.setShapeGlass(layerId, patch | null)` (one undo step), keyframe paths `glass.*`, feature
  `effects.glass`, AUTHORING section 14, recipe `glass-pill` (the r06 caption pill). Track-matted adjustments: B69
  (adjustment layers take masks) shipped with it. Not built: the outside-only shadow (a layer drop shadow on a
  low-alpha glass shape is faint), per-corner radii in the outline (the largest corner is used), glass on text,
  3D / corner-pinned glass (skipped).
- **Verified:** `verify:glass` 16/16 (input clamps, keys kept, save / load, resolve, outline == the drawn shape for
  pill / rotated + scaled rect / ellipse / star / path, the synthesized pass, the mix twin: outside exact, rim bend,
  light direction, opacity). `gpu:glass` 12/12 through the MCP: outside the outline byte-identical to the frame without
  glass, frosted blur == twin (max 2 / 255), liquid glass with bend + highlight + filters == twin (max 2 / 255), keyed
  lightAngle moves the lit rim, keyed blur 0 stays sharp, export / import round trip byte-identical, setShapeGlass(null)
  byte-identical to before, undo restores, apply_recipe glass-pill. `gpu:adjustment` 37/37 (incl. the two B69 checks).
  Evidence: task artifacts `engine/wave2/glass/`.

## B39 - Editor ergonomics ⬜
- **Delivers:** an in-app eyedropper on colour rows (the browser EyeDropper API where available, fall back to sampling the preview canvas); relative / arithmetic numeric entry in `DragInput` (`+400`, `-20`, `*2`, `/2` relative to the current value; plain numbers stay absolute); copy easing only (paste the in/out ease of one keyframe onto selected keyframes of any property).
- **Source beats:** x3SZ 1:06-2:06 + 11:29-12:30 and XJIr 31:51 (eyedropper), n0g4 19:55-22:30 + XJIr (relative entry "+400"), PdHYC 15:14-15:57 (copy curve between layers).
- **Depends on:** nothing.
- **Perf weight:** light.
- **Likely files:** `src/ui/components/DragInput.tsx` (+ a pure `parseNumericEntry`), `src/ui/panels/Inspector.tsx` colour rows, `src/store/editor.ts` keyframe clipboard, `src/ui/context-menu/menuDefinitions.ts`.
- **Verification:** gates + `scripts/verify-numeric-entry.mjs` and an ease-paste harness.

## B40 - Property links (pick-whip) ⬜
- **Delivers:** link any animatable property to another layer's property (pick-whip drag or a picker), stored as an expression; the expression scope gains read access to other layers' resolved properties (by layer id / name), evaluated deterministically and cycle-checked.
- **Source beats:** n0g4 5:15-7:46 + 17:26-19:55 (master shape drives its stroke / shadow copies).
- **Depends on:** nothing (the Anchoring panel already maps a few transform channels; expressions see only their own value, `expressions/worker.ts:284-322`).
- **Perf weight:** medium (dependency order between layers).
- **Likely files:** `src/expressions/*`, `src/core/interpolation.ts`, `src/ui/panels/Inspector.tsx`.
- **Verification:** gates + `verify:expressions*` extension (link reads, cycles rejected, frame purity).

## B41 - Background gradient fixes ⬜ (browser)
- **Delivers:** fix the background renderer packing only 4 colour stops while the panel allows 6 (stops 5-6 silently dropped, `renderer.ts:40,5236` vs `BackgroundPanel.tsx:798`) - raise the packed count or cap the UI; add a 4-corner (bilinear, mesh-like) gradient type for Apple-style soft backgrounds.
- **Source beats:** n0g4 40:42-42:13 (4-colour gradient background), every kinetic-type card (style bible §7).
- **Depends on:** nothing.
- **Perf weight:** light (background shader uniforms).
- **Likely files:** `src/engine/renderer.ts` (BG shader + packer), `src/ui/panels/BackgroundPanel.tsx`, `src/core/types.ts`.
- **Verification:** gates + a CPU twin of the background gradient + `gpu:*` pixel check of a 6-stop and a 4-corner gradient.

## B42 - 2.5D debug view + italic serif faces ⬜
- **Delivers:** an orbit / custom view of the 2.5D scene for checking layer depth (camera-independent, viewport-only, not rendered); bundle true italic faces for the accent-word look (e.g. Playfair Display Italic 400/700 and one display italic serif, OFL woff in `public/fonts` + `engine/fonts.ts` manifest with style 'italic').
- **Source beats:** PdHYC 8:21-9:02 (custom 3D view to debug depth); MpaGgpw9Qys 0:00-0:36 + style bible §7 (italic high-contrast serif accent words; today the canvas synthesises an oblique Playfair).
- **Reference replication (Nov 2026):** needed by r02 f102-181, f196-252, f779-832 need the true italic serif; that part moves to B52 (font library); the debug view is not needed by the refs. See `refs/GAP-MATRIX.md` in the task artifacts.
- **Depends on:** nothing (2.5D scope only, per the no-full-3D rule).
- **Perf weight:** light.
- **Likely files:** `src/ui/panels/Camera3DView.tsx`, `src/engine/fonts.ts`, `public/fonts/`.
- **Verification:** gates; fonts: `verify:*` for the manifest entry + headless screenshot of an italic accent.

## B43 - text raster bounds for oblique / overhanging glyphs ✅ (headless-GPU verified)
- **Delivers:** the text rasterizer pads its measured box by the glyph overhang (actualBoundingBoxLeft/Right) plus the synthetic oblique shear (about 0.2 x line height), so no glyph is clipped; applies to the whole-layer path and the per-glyph stamp path (animators, accent words).
- **Source beats:** videos/sample-01 cold open (S05): the accent word "free" in Playfair Display, fontStyle italic, renders its "f" with the left hook cut off (shows as "1ree"). Worked around in the sample by keeping that word upright.
- **Reference replication (Nov 2026):** needed by r02 f102-181, f196-252, f779-832 (italic overhangs on 'second', 'spends', 'Aren't louder.'); ref gap #16. See `refs/GAP-MATRIX.md` in the task artifacts.
- **Depends on:** nothing; B42 (true italic faces) reduces but does not remove it (real italics overhang too).
- **Perf weight:** light.
- **Likely files:** `src/text/` raster/measure code, the per-glyph stamp path.
- **Verification:** gates + headless screenshot of "free project file" with an italic accent on "free" (no clipped pixels at the box edge).
- **Built (wave 2, Nov 2026):** `textAtlas.renderTextToCanvas` pads the raster symmetrically by the measured ink overhang
  (Canvas `actualBoundingBox*` per line or per glyph with tracking, half the stroke, the B36 stamp shear, 1 px slack on both
  axes once padded), then scans the padded raster's border and redraws with a larger pad if a face's metrics under-reported
  its ink (Instrument Serif italic). The raster stays centred on the measured box, so the layout, `measure_text`, glyph slots
  and the layer position do not move; corner pins still map the box. Upright text with no overhang keeps pad 0 / 0 and its
  old raster. Applies to the whole-layer path and the per-glyph stamp path (animators, accent words).
- **Verified:** `gpu:text-bounds` 20/20 against the pinned pre-B43 renderer (b7e9ba3): layout identical; every italic case
  keeps more ink than before and stays within 2% of an unclipped Canvas-2D reference; the pinned ink stops short (defect
  reproduced: stamps "jiffy" +21%, accent word "free" +1.3%, Playfair "f" hook); no ink on any padded raster's border; 7
  upright cases byte-identical. Regression: `gpu:text-paint`, `gpu:text-kinetic`, `gpu:fonts`.

---

## Agent / MCP gaps (B44-B49, from the Nov 2026 MCP audit)

Source: [`docs/MCP-AUDIT.md`](./MCP-AUDIT.md) - three pieces (kinetic title, lower third, logo reveal) built end to end through the FlashFX MCP server (`mcp/examples/build-*.mjs`). Small blockers were fixed in the audit itself (project save / import, image import, get_layer, measure_text, configureParticles, masks on animated text, black first frame, clean screenshots). These are the bigger ones. Every batch keeps the agent manifest in sync (`AGENT_ACTIONS` + a feature, `verify:agent-manifest`) and extends `gpu:mcp` when it adds an MCP tool.

## B44 - One stacking model (track order vs layer array) ⬜
- **Delivers:** `editor.reorderLayers` (used by the agent AND by the UI's Bring to Front / Send to Back, `menuDefinitions.ts:400`) only reorders `composition.layers`, but `resolveFrame` stacks by track order (`interpolation.ts` getStructuralCache: highest track order on top, ties by in-point), so the call has no visible effect when layers sit on separate tracks (every newly created layer does). Make reorder move the layers' tracks (reuse `reorderClipToTrackPosition` semantics in one history command), keep array order and track order consistent, and expose `agent.bringToFront` / `sendToBack` / `setStackIndex`.
- **Source beats:** MCP audit F10 (lower third: shapes created after the texts could not be sent behind them; worked around by creating back to front).
- **Reference replication (Nov 2026):** needed by all 7 refs (pipeline): every collage / card stack is built back to front until this lands. See `refs/GAP-MATRIX.md` in the task artifacts.
- **Depends on:** nothing.
- **Perf weight:** light.
- **Likely files:** `src/store/editor.ts` (reorderLayers, reorderClipToTrackPosition), `src/core/interpolation.ts` (only to confirm the sort), `src/ui/context-menu/menuDefinitions.ts`, `src/agent/*`.
- **Verification:** gates + `scripts/verify-stack-order.mjs` (bring-to-front / send-to-back change the resolved draw order; undo restores; timeline tracks stay valid) + `gpu:mcp` check.

## B45 - Text layout correctness for agents ✅ (Nov 2026, wave 1B, headless-GPU verified)
**Delivered:** (a) glyph stamps are point-mode 1-glyph rasters placed per laid-out line inside the layer canvas, so fixed / fixedWidth boxes and left / centre / right alignment land exactly where the static text draws (lines that start below a fixed box are clipped like the raster); the line width now drops the trailing letter spacing like the raster. Centred type-on / delete re-layout is an option, `TextLayer.reflowHidden` (hidden glyphs take no space, each line re-aligns to its visible glyphs; off by default, as in After Effects), plus a `delete-char` preset. (b) every reveal preset starts its offset at minus its window, so every unit (the first included) is hidden up to the start frame (type-on, pop-in, cascade, slide, rise-line, blur-in, tumble fixed). (c) `agent.createProject { clipLength: "comp" }` / `editor.setDefaultClipLength("comp" | "default")`: new layers span the composition for the session (sessionStorage survives a dev reload). Legacy single-line projects resolve byte-identically (checked against the pre-batch resolver over 909 frames); the only intended change there is centred / right text with letter spacing, whose stamps sat half a spacing off the raster. **Verify:** `verify:text-glyph-motion` (every reveal preset hides everything at and before its start frame and is settled at its end, incl. one-glyph and multi-line text; fixed / fixedWidth left / centre / right placement = the static layout; reflow keeps a centred type-on centred), `verify:agent-manifest`, `gpu:text-kinetic` (clipLength, fixedWidth left box stamps on the plain text, type-on / blur-in draw nothing at f19 / f20). **Limit:** a line that starts inside a fixed / fixedWidth box (fixedWidth boxes are 200 px tall) but overflows its bottom is clipped by the static raster and drawn whole when animated.

- **Delivers:** (a) per-glyph stamps honour `layoutConfig.boundingBox` fixed / fixedWidth and horizontalAlign (today an animated or accent-styled text in a fixed-width box lands at the box top, partly outside its mask); (b) range-selector reveal presets (type-on, blur-in, likely others built on `revealOffset`) hide the first unit before startFrame (today it shows); (c) an agent option on `agent.createProject` (or per call) so new layers span the comp instead of the UI's 4-second clip (today the agent must stretch every layer's outPoint or it vanishes at 4 s).
- **Source beats:** MCP audit F9, F12, F13 (lower third texts misplaced in a fixed-width box; caption and tagline first glyph visible before their reveal; lower third vanished at frame 120 of 150).
- **Reference replication (Nov 2026):** needed by r01 f403-487 (centred type-and-delete re-layout), r02 f35-57, f88-94, f174-186, f249-285, f367-393, f779-798, f1280-1388 (reveals show their first glyph early); ref gap #9. See `refs/GAP-MATRIX.md` in the task artifacts.
- **Depends on:** nothing (B36 multi-line stamps can reuse the box placement).
- **Perf weight:** medium (stamp placement path).
- **Likely files:** `src/core/interpolation.ts` (expandTextGlyphs), `src/core/textAnimatorPresets.ts`, `src/agent/runtime.ts`, `src/store/editor.ts` (defaultClipFrames caller option).
- **Verification:** gates + extend `verify:text-glyph-motion` (fixedWidth left / right placement, first glyph hidden before start for every reveal preset) + `gpu:text-kinetic` screenshot.

## B46 - Agent authoring ergonomics ✅ (Nov 2026, wave 1A)
**Delivered:** `editor.setKeyframes(layerId, path, [{ frame, value, ease }], merge?)` - one undo step, per-segment ease = linear / hold / spring / any named ease / CSS keyword / cubic-bezier quad (pure builder `core/keyframeSpecs.ts`; a `[0, 0]` handle is stored as `[1e-6, 0]` so CSS ease-out is not read as "unset"); errors leave nothing applied. `editor.addShapeLayer({ type, x, y, width, height, fill, stroke?, strokeWidth?, radius, name, points?, innerRatio? })` - one undo step, no stroke by default, returns the id. `agent.measureString` (no layer). `getState()` adds `background`, `tracks` and per-layer `trackId` / `animProps`. **Verify:** `verify:anim-props` (eases evaluate to the exact named / bezier curves incl. overshoot, merge / replace, validation), `gpu:anim-props` (one undo step each, rejects), `gpu:mcp` (setKeyframes over real MCP stdio), `verify:agent-manifest`.

- **Delivers:** `agent.setKeyframes(layerId, path, [{ frame, value, ease }])` where ease is a cubic-bezier quad, a named ease or "hold", applied per segment in ONE undo step (today `setKeyframeInterpolation` writes one handle pair to every target, so per-segment eases need one call per segment); `agent.addShape({ type, x, y, w, h, fill, stroke?, radius, name })` with clean defaults (no 1 px grey stroke); `agent.measureString({ text, fontFamily, fontSize, fontWeight, letterSpacing })` without a layer (today: create probe layers, measure, delete); `getState()` adds the background stack (ids, types) and tracks.
- **Source beats:** MCP audit F14, F16, F21, F22.
- **Reference replication (Nov 2026):** needed by all 7 refs: 261 tracked moves fitted to per-segment cubic-beziers (r01 63, r02 36, r03 71, r04 24, r05 31, r06 18, r07 18); ref gap #1, the top-ranked gap. See `refs/GAP-MATRIX.md` in the task artifacts.
- **Depends on:** nothing.
- **Perf weight:** light.
- **Likely files:** `src/agent/runtime.ts`, `src/agent/featureManifest.ts`, `mcp/flashfx-mcp.mjs`, `mcp/AUTHORING.md`.
- **Verification:** gates + `verify:agent-manifest` + `gpu:agent-runtime` / `gpu:mcp` checks for each new action.

## B47 - Animatable effect parameters ✅ (Nov 2026, wave 1A)
**Delivered:** glow intensity / radius / threshold / colour and shadow distance / angle / blur / scale / colour keyframable through `layer.animProps` (paths `glow.intensity`, `shadow.lightDistance`, ...), resolved in `computeGlow` / `computeShadow` (static fast path unchanged; the legacy numbers stay the base, no migration needed). **Verify:** `verify:anim-props` + `gpu:anim-props` (glow halo brightens and turns blue on screen; keyed == static twin byte-identical at 6 frames).

- **Delivers:** glow (intensity, radius, colour, threshold) and drop shadow (offset, blur, opacity, colour) as `AnimatableProperty` with a legacy-number migration, resolved per frame, keyframable via `editor.addKeyframe` ("glow.intensity"), Inspector stopwatches.
- **Source beats:** MCP audit F15 (logo reveal: a glow pulse on the landing is not possible; glow is a static number).
- **Reference replication (Nov 2026):** needed by r02 f1410-1450 (glow grows); the blur / effect-stack half of ref gap #2 (r01 r03 r05 r06) is B50. See `refs/GAP-MATRIX.md` in the task artifacts.
- **Depends on:** B33 for the colour interpolation (ship the scalar params without it).
- **Perf weight:** medium (resolve path; keep the static fast path).
- **Likely files:** `src/core/types.ts`, `src/core/interpolation.ts` (computeGlow / computeShadow), `src/project-system/services/validation.ts`, the Inspector effects panel, `src/agent/featureManifest.ts`.
- **Verification:** gates + `scripts/verify-effect-keyframes.mjs` (interpolation, legacy projects byte-identical, frame purity).

## B48 - Full-resolution frame render tool ✅ (Nov 2026, wave 1A, headless-GPU verified)
**Delivered:** `agent.renderFrame(frame?, width?, height?)` and `agent.renderStrip(frames, columns?, tileWidth?, labels?)` render through a reused offscreen `WebGPURenderer` exactly like the exporter (same resolve context, `EXPORT_MOTION_BLUR_SAMPLES`, export mode, full-resolution video decode with scheduler cleanup, images resident), as PNG bytes streamed via `readExport`; MCP tools `render_frame` / `render_strip` write the PNG and return it inline. **Verify:** `gpu:anim-props` (renderFrame PNG == a direct offscreen render, byte-identical; aspect; strip geometry) and `gpu:mcp` (over real MCP stdio: the frame-20 render shows the keyed text colour). **Not done:** a frame-N vs exported-MP4-frame-N comparison (codec tolerance check).

- **Delivers:** `agent.renderFrame(frame, width?, height?)` rendering one frame through an offscreen `WebGPURenderer` at comp size with export-quality motion blur and no DOM, returned as PNG bytes (streamed like exports); MCP `render_frame { frame, path }` and `render_strip { frames, path }` (a contact sheet). Today `screenshot` captures the scaled preview canvas (about 1392 px wide in a 1920 window) with preview motion blur (a few stepped copies).
- **Source beats:** MCP audit F17; needed for frame-by-frame replication of the owner's reference videos (side-by-side diffs).
- **Reference replication (Nov 2026):** needed by all 7 refs (pipeline): pixel-true side-by-sides against the reference frames. See `refs/GAP-MATRIX.md` in the task artifacts.
- **Depends on:** nothing (reuse `initializeOffscreen` + `renderFrameAsync` + readback from the `gpu:*` harnesses).
- **Perf weight:** medium.
- **Likely files:** `src/agent/runtime.ts`, `src/engine/renderer.ts` (offscreen path), `src/codec/exporter.ts` (motion-blur sampling), `mcp/flashfx-mcp.mjs`, `mcp/lib/session.mjs`.
- **Verification:** gates + `gpu:mcp` check: render_frame at frame N equals the exported MP4 frame N within codec tolerance.

## B49 - MCP session speed and robustness (import half ✅ Nov 2026, wave 1B; speed half ⬜)
**Delivered (import half):** `agent.importMedia` (video MP4 / MOV / WebM / MKV, audio MP3 / WAV / M4A / AAC / OGG / FLAC, images) through the same `mediaAssetManager` import the Media Pool uses (persisted, bundled by `export_project`); bytes inline or staged in order with `__ffxAgent.writeUpload(uploadId, offset, base64)` (2 GB cap, `discardUpload`); MCP `import_media {path, place, fit, x, y}` streams the file in 4 MB chunks and places it (`editor.addVideoFromAsset` + `fitLayerToCanvas`, new whitelisted `editor.addAudioFromAsset`). **Verify:** `gpu:mcp` (17 checks) exports an MP4, re-imports it in 32 KB chunks into a new project with a generated WAV, proves `render_frame` decodes the time-correct source frame (f5 grey fade-in text, 0 red px; f25 red text) and that the project re-exports with an AAC track. Speed, partly: MCP `--server auto` (the new default) serves dist/ when it is newer than the sources (the 17-check `gpu:mcp` run: 21 s on dist vs 44 s on dev). **Still open:** first seek / first text batch prewarm on the dev server.

- **Delivers:** warm boot (serve `dist` by default when it is fresher than the sources, reuse the tab across `create_project`); remove the 10 s first `seek` and the 8-10 s first text batch on the dev server (prewarm fonts and the text path during boot); headless video / audio import (`import_media { path }` streaming the file into the asset manager in chunks), so footage-based pieces are agent-buildable.
- **Source beats:** MCP audit F3 (video / audio still UI-only), F19 (timings: create_project 29-34 s, first text batch 8-9 s, first seek about 10 s on dev; steady actions 25-50 ms; 4 s 1080p export 5-12 s).
- **Reference replication (Nov 2026):** needed by r05 f306-346, f585-698 and r07 f191-368, f479-667, f763-817, f824-921, f1053-1200 need video import (hard blocker for an agent-only build); speed matters for all 7 (r03 alone is 106 elements); ref gap #8. See `refs/GAP-MATRIX.md` in the task artifacts.
- **Depends on:** nothing.
- **Perf weight:** medium.
- **Likely files:** `mcp/lib/session.mjs`, `src/agent/runtime.ts`, `src/engine/media/assetManager.ts`, `src/engine/fonts.ts`.
- **Verification:** `gpu:mcp` timing assertions (cold create_project under a budget on dist) + an import_media check (a short MP4 imports, places and exports).

---

## Reference-replication gaps (B50-B61, from the owner's 7 reference videos, Nov 2026)

Source: the frame-by-frame breakdowns of the 7 motion references the owner sent (r01 @yunaviaa.1, r02 @divyansh.fx_, r03 @addxstudio, r04-r07 @dija_motion): 87 shots, 357 elements, 261 tracked moves fitted to cubic-beziers. Timing sheets (`rNN/timeline.json`), breakdowns and the ranked `GAP-MATRIX.md` live in the Foreman task artifacts (`tasks/t_124df7beea/artifacts/refs/`). 238 of 357 elements (67%) are buildable through the agent today. Ranking = refs needing it x how common the technique is (1-5). Top of the list are already-queued rows: B46 (7/7 refs), B33 (5/7), B47 + B50 (5/7), B35 + B51 (4/7). Frame ranges below are 1-based at each reference's native fps. Extruded / inflated 3D letters (r01 f76-300) are NOT queued: 2.5D-only scope, replicate with pre-rendered assets.

## B50 - Keyframable blur + effect-stack parameters ✅ (Nov 2026, wave 1A)
**Delivered:** layer blur `blur.radius` / `blur.strength` / `blur.angle` keyframable (a keyed gaussian at radius 0 drops its two passes; a static blur keeps its legacy behaviour), and any effect-stack param via `effect.<type>.<paramIndex>` (`animProps.effectParams`, evaluated by an optional `paramAt` in `resolveEffectStack` for image and adjustment layers). No blur-pool reallocation per frame (the pool is sized by the canvas, not the radius). **Verify:** `verify:anim-props` + `gpu:anim-props` (soft edge narrows from 24 px to sharp; adjustment invert amount ramps; keyed == static twin byte-identical).

- **Delivers:** `LayerBlur.radius` (and strength / angle) plus the effect-stack params that the refs ramp (radial blur, pixelate block size, RGB split amount, digital glitch strength, saturation / tint) as `AnimatableProperty` with a legacy-number migration, resolved per frame, keyframable through `editor.addKeyframe("blur.radius")` / `("effects.N.params.amount")`, Inspector stopwatches. Same pattern as B47 (do B47 first or together).
- **Source beats:** r01 f168-176 (glitch ramp on the title); r03 f128-164, f1014-1024, f1088-1122, f2804-2979 (cards / logo / pills blur in and out, blur dissolves); r05 f211-217, f579-582, f725-790 (radial blur decay, pixelate, RGB split on the logo); r06 f310-362 (photo saturation ramp).
- **Depends on:** B47 (shared migration + resolve pattern).
- **Perf weight:** medium (keep the static fast path; blur radius changes per frame must not re-allocate the blur texture pool).
- **Likely files:** `src/core/types.ts` (LayerBlur, LayerEffect params), `src/core/interpolation.ts`, `src/core/effects/effectStack.ts`, `src/core/effects/blurFxPack.ts`, `src/project-system/services/validation.ts`, `src/agent/featureManifest.ts`, the Inspector effects panel.
- **Verification:** gates + `scripts/verify-effect-keyframes.mjs` (shared with B47: interpolation, legacy projects byte-identical, frame purity) + a headless pixel check of a blur ramp (gpu:adjustment pattern).

## B51 - Agent cursor + click rig ✅ (Nov 2026, wave 1B)
**Delivered:** `animation-templates/cursorRig.ts` over the template rig (`cursor.ts`, which gained an I-beam icon and an optional icon list; the existing templates are unchanged): `agent.addCursor { icon, x, y, frame, color, size, name }` (a group = the hotspot + arrow / hand / ibeam polygon children), `agent.cursorMoveTo { cursorId, frame, x, y, durationFrames?, ease?, arc? }` (two editable position keys from wherever the cursor is at `frame`, ballistic ease-out = the rig's 1 - (1 - t)^2.6 fitted as cubic-bezier [0.38, 1, 0.76, 1], gentle arc as spatial tangents, default duration from the distance; neighbouring moves keep their curves), `agent.cursorClick { cursorId, frame, ripple?, squash?, rippleColor? }` (scale squash exactly ON the click frame + an expanding "Click ripple" ring layer; returns `responseFrame` = click + 2), `agent.cursorIcon { cursorId, frame, icon }` (hold swap on the frame). Each is ONE undo step through the new generic `editor.applyLayerEdits` store action. Registered in `AGENT_ACTIONS` under feature `templates.cursor`; documented in `mcp/AUTHORING.md` section 8a. **Verify:** `verify:ui-kit` (cursor reaches the target exactly at frame + duration, ballistic + arced path, second move keeps the first frame for frame, squash on the click frame, ripple timing, icon swap on the frame, frame purity) + `gpu:ui-kit` (real runtime + WebGPU renderer: the drawn arrow moves by exactly the target delta and stays, is 0.81 of its height on the click frame, the ring is drawn around the hotspot, the hand shows from the swap frame; every action one undo step, undo removes the ring). **Not done:** overshoot-and-correct moves (pass a `backOut`-style cubic-bezier as `ease` instead), sub-pixel idle noise, a nicer hand / I-beam outline (the icons are the template rig's simple polygons).

- **Delivers:** agent actions over the existing `src/animation-templates/cursor.ts` rig: `agent.addCursor({icon, start})`, `agent.cursorMoveTo(cursorId, frame, x, y, ease?)` (ballistic ease-out by default), `agent.cursorClick(cursorId, frame)` (press squash + optional ripple), `agent.cursorIcon(cursorId, frame, icon)`; all undoable, keyframes editable afterwards. Registered in `AGENT_ACTIONS` + a feature.
- **Source beats:** r03 f1838-1998, f2060-2238, f2340-2526, f2527-2589 (cursor clicks on phone / dashboard UI); r06 f252-314 (hand cursor ballistic move, dwell, click on send).
- **Depends on:** nothing (B46 makes the eases nicer).
- **Perf weight:** light.
- **Likely files:** `src/animation-templates/cursor.ts`, `src/animation-templates/instantiate.ts`, `src/agent/runtime.ts`, `src/agent/featureManifest.ts`, `mcp/flashfx-mcp.mjs`, `mcp/AUTHORING.md`.
- **Verification:** gates + `verify:agent-manifest` + `verify:anim-templates` extension + `gpu:agent-runtime` check (cursor reaches the target at the given frame, click squash on the click frame).

## B52 - Font library + agent font import ✅ (Nov 2026, wave 1B, headless-GPU verified)
**Delivered:** (a) 10 lazy-loaded OFL families: Archivo Expanded 400-800 (Archivo variable instanced at wdth 125 with fontTools), Unbounded 400/700/900 + Nunito 400/700/900 (rounded display), VT323 + Silkscreen 400/700 (pixel), Damion (monoline script: Yellowtail is Apache 2.0, not OFL), Montserrat Alternates 400-800, Inter Tight 400-700, Instrument Serif 400 + true italic, Space Mono 400/700; (b) Inter 500 / 600 (same Inter 3.019 build as 400 / 700) and CSS Fonts 4 nearest-weight matching (`fonts.ts:nearestWeight` / `matchBundledFace`); (c) true italic faces (Playfair Display italic 400 / 700, Instrument Serif italic) picked over the synthesized oblique; (d) `agent.importFont(data, fileName, family?, weight?, style?)` + MCP `import_font {path, family?, weight?, style?}` over `customFonts.ts` (now with weight / style descriptors, format sniffing, bad files rejected), the `fontFamilies` agent catalog, AUTHORING.md section 5 Fonts. Boot still loads exactly the 27 pre-B52 faces; the rest load on first use (the text rasterizer requests them), and export / renderFrame / seek / measureString wait for them. Licences: `public/fonts/LICENSES.md`. **Verify:** `verify:fonts` (13 checks: weight fallback, italic selection, every file's OS/2 weight + italic bit, boot set unchanged, lazy load + cache bust, precomp font preload, format sniff), `verify:text-runs` (+1: an italic Playfair accent run draws the true italic file, a 600 run the 600 file), `gpu:fonts` (9 checks over real MCP stdio: an imported WOFF2 measures like its source face, lazy families / Inter 600 / true italics change advances, render_frame ink widths differ from the fallback). **Not done:** files ship as WOFF, not WOFF2 (text-to-outline parses them with opentype.js, which cannot read WOFF2); imported fonts live in the browser font library (IndexedDB), not inside the `.ffx`; italic overhang clipping stays B43.
- **Delivers:** (a) more bundled families chosen from the refs: a wide grotesque (Archivo Expanded class), a rounded display face, a pixel face (VT323 / Silkscreen class), a monoline script (Yellowtail class), a geometric with alternates (Montserrat Alternates class), Inter Tight; (b) 500 / 600 weights for Inter / Inter Tight with correct weight fallback; (c) true italic serif faces (Instrument Serif Italic / Playfair Display Italic) instead of synthesized oblique (moves the italic part of B42 here); (d) `agent.importFont {path}` + MCP `import_font` over the existing `src/engine/customFonts.ts` so an agent can match a reference face. All fonts OFL, woff2, lazy-loaded.
- **Source beats:** r01 f114-176, f180-302, f340-568, f726-898 (11 text elements: wide titles, rounded "make", pixel "404"); r02 f102-181, f196-252, f779-832 (italic serif accents), f1408-1470 (Inter 500 / 600); r03 f1-3691 (38 text elements in a geometric with curly y / t), f838-987, f3320-3429 (script accents).
- **Depends on:** nothing.
- **Perf weight:** light (lazy loading; keep first paint unchanged).
- **Likely files:** `src/engine/fonts.ts`, `src/engine/customFonts.ts`, `public/fonts/`, `src/agent/runtime.ts`, `src/agent/featureManifest.ts`, `mcp/flashfx-mcp.mjs`, the font picker UI.
- **Verification:** gates + `verify:text-runs` extension (weight fallback, italic face picked over synthesis) + `gpu:text-kinetic` screenshot of an MCP-imported woff2 + `verify:agent-manifest`.

## B53 - Perspective cards (2.5D card render proven + corner pin) ✅ (Nov 2026, wave 1B, headless-GPU verified)
**Delivered:** `npm run gpu:camera-cards` (22 checks, local GPU): rotated / pushed / scaled / anchored cards on the shape, path-shape and precomp (image) pipelines, under the default camera, a moved two-node and an aimed one-node camera, land within 1 px of the `core/camera3d.ts` projection (sub-pixel edge fits, measured worst 0.5 px; the projection itself is cross-checked against a hand-written pinhole); painter's depth order; flat-card parity. **It found and fixed two bugs:** (1) the path pipeline (polygon / pen path / shape morph) had no 2.5D MVP path, so a 3D path shape rendered flat (now `PathUniforms` carries is3D + mvp, 512 bytes); (2) `createCameraLayer` put the eye at -compH with a 50 mm zoom, a ~2.5x punch-in the moment a camera was added (eye now at -zoom, AE default; `verify:scene3d` updated). **Corner pin:** `Layer.cornerPin` (four keyframable vec2 pins, comp px) resolved per frame and drawn through the same mvp vertex path with the B27 homography (`core/cornerPin.ts`, no second solver) on shape, path, text, image, video and precomp layers; persisted; `verify:corner-pin` (11) + GPU checks (pins within 1 px; pinned text == the flat text warped on the CPU). **Agent:** `editor.cameraMove(cameraLayerId, frame, to {position, pointOfInterest, zoom, orientation}, durationFrames?, ease?)` (one undo step, `core/cameraMove.ts`, `verify:camera-move` 6) and `editor.setCornerPin(layerId, corners | null)`; card paths `transform.rotationX/rotationY/positionZ` keyed with `setKeyframes` (clear error on a 2D layer); getState flags `is3D` / `cornerPin`; documented in `mcp/AUTHORING.md` section 8b. **Not done:** camera depth-of-field blur and per-glyph 3D text animators are not pixel-proven; corner pin has no Inspector UI (agent only), masks on a pinned layer stay in its unpinned space, glyph stamps are not pinned; no in-app eyeball of the camera UI.

- **Delivers:** (a) a headless WebGPU harness `gpu:camera-cards` that renders rotated 3D cards (rotationX / Y, depth) through the real renderer and checks their corners against `core/camera3d.ts` projection (closes the "M2 GPU wired, never checked" hole); (b) corner pin (4-point homography, the B27 maths) for text / shape / precomp layers; (c) `editor.toggleLayer3D` + `editor.addCameraLayer` already exist - add `agent.cameraMove(frame, {position, pointOfInterest, zoom}, ease)` so a perspective scene is one call per beat.
- **Source beats:** r01 f205-290 (card orbit), f599-616 + f697-717 (note card Y flip + keystone), f725-898 (404 trapezoid stack); r03 f1782-2000, f2056-2238, f2281-2526, f2980-3125 (phones / dashboards in perspective, screen scrolling in a tilted phone); r05 f21-32, f370-399, f432-462 (text cards lean back / yaw); r07 f676-817, f824-921 (cards swing in rotationY).
- **Depends on:** nothing (precomp textures exist for "screen inside a phone").
- **Perf weight:** medium.
- **Likely files:** `src/core/camera3d.ts`, `src/core/mat4.ts`, `src/engine/renderer.ts` (card path), `src/core/tracking/` (homography), `src/agent/runtime.ts`, `scripts/gpu-camera-cards.mjs`.
- **Verification:** gates + `verify:camera3d` + new `gpu:camera-cards` (pixel corners within 1 px of the projection) + `verify:corner-pin`.

## B54 - Pixel-block dissolve / build-on ✅
- **Delivers:** a seeded pixel-block transition for any layer (block size px, order random / directional / from-centre, in or out, duration) as a reveal mask resolved per frame, plus an "8-bit sparkle" generator (stepped random squares around a target box, accent colour). Frame-pure (mulberry32), agent-reachable as presets.
- **Source beats:** r01 f300-316 (card dissolves out in ~16 px blocks), f326-358 (builds on); r07 f5-55 (lime squares flicker around "Video editors!"), f926-975 (blocks around "Use my code").
- **Depends on:** nothing (masks / matte coverage exist).
- **Perf weight:** medium.
- **Likely files:** `src/core/maskReveal.ts`, `src/core/maskCoverage.ts`, `src/animation-templates/`, `src/agent/featureManifest.ts`.
- **Verification:** gates + `scripts/verify-pixel-blocks.mjs` (coverage per frame follows the seeded schedule, scrubbing is byte-identical) + headless render check.
- **Built (wave 2, Nov 2026):** `Mask.blocks` (seeded block pattern on a rectangle region: size, seed, order random /
  directional / center, angle, jitter, in / out, keyed progress), evaluated per pixel in the mask WGSL (`mask_blocksEval`,
  a 2-slot run) with the CPU twin in `core/pixelBlocks.ts` + `core/maskCoverage.ts`; persisted through validation.
  `agent.pixelBlockReveal` (one undo step) and `agent.pixelSparkle` (`animation-templates/pixelSparkle.ts`: a group of
  hold-keyed squares crawling in a ring around a box); feature `masks.pixel-blocks`; recipes `pixel-dissolve`,
  `pixel-sparkle`; `mcp/AUTHORING.md` section 7.
- **Verified:** `verify:pixel-blocks` 20/20; `gpu:pixel-blocks` 6/6 through the MCP: the GPU mask equals the CPU twin
  block by block (400 / 400 blocks at f5, f20, f26, f35), dissolve 400 -> 177 -> 85 -> 0 blocks, every block uniform
  inside, scrubbing back renders the identical set, the sparkle puts 2661 lime px in the ring and 0 on the box.
- **Re-verified + extended (2026-11-26, on `17531c2`):** `gpu:pixel-blocks` 11/11: build-on (`direction: "in"`) now proven
  too, GPU == CPU twin square for square for a 30 deg directional sweep stepped on twos (f17 holds f16) and a centre-out
  sweep at 7 frames each; blocks are only ever added; the `pixel-dissolve` and `pixel-sparkle` recipes run end to end
  through `apply_recipe` (card 55696 -> 26028 -> 0 white px; 2783 lime px around the box, 0 on it).

## B55 - Word roll / slot swap ⬜
- **Delivers:** a text primitive for a vertical word list that steps or rolls (one row per step, hold or eased), with a mask window, per-row colour / opacity (centre bright, neighbours dim) and in-place word swap inside a sentence (the line re-flows around the new word). Agent action `agent.addWordRoll({words, steps:[{frame}], ease})`.
- **Source beats:** r03 f1205-1260 (students to staff to faculty in place); r04 f290-350 (colour-name list steps one 157 px row at f298, 311, 321, 331).
- **Depends on:** B33 for per-row colour animation (ship the roll without it).
- **Perf weight:** light.
- **Likely files:** `src/core/textAnimator.ts`, `src/core/textRuns.ts`, `src/animation-templates/`, `src/agent/runtime.ts`.
- **Verification:** gates + `scripts/verify-word-roll.mjs` (row offset per frame, hold steps exact, re-flow width).

## B56 - Animatable text on path ⬜
- **Delivers:** `TextPathBinding.margin` (today a plain number) as an `AnimatableProperty` plus path-shape keyframes on the bound MotionPath honoured by the glyph placement, so a word unfurls along a curl, rolls back up, or rides the edge of an opening mask.
- **Source beats:** r05 f300-348 (text on arcs above / below the eye-shaped portal bends as the mask opens), f702-724 + f823-855 ("MADE BY" / "DIJA_MOTION" unfurl from a dot and roll back).
- **Depends on:** nothing.
- **Perf weight:** light.
- **Likely files:** `src/core/textPath.ts`, `src/core/types.ts`, `src/core/interpolation.ts`, `src/core/motionPath.ts`, `src/agent/featureManifest.ts`.
- **Verification:** gates + `verify:text-kinetic` extension (glyph positions along an animated margin and a morphing path, frame-pure).

## B57 - Effects on text / shape / precomp layers + layer-local warp ✅ (headless-GPU verified; mesh warp not built)
- **Delivers:** the `effects?: LayerEffect[]` stack on text, shape and precomp layers (today only `ImageLayer` / `AdjustmentLayer` carry it), rendered by sampling the layer's own texture, plus a layer-local bulge / mesh warp effect with an animatable centre and radius that does not touch what is behind.
- **Source beats:** r01 f168-176 (glitch on the title text); r05 f466-578 ("hope i make it out of here" bulges and warps over footage).
- **Depends on:** B50 for animated params; reuses the precomp RTT path for text / shapes.
- **Perf weight:** **heavy** (per-layer RTT for non-image layers).
- **Likely files:** `src/core/types.ts`, `src/engine/renderer.ts`, `src/core/effects/effectStack.ts`, `src/core/warp/`, the Inspector effects panel.
- **Verification:** gates + `verify:effects` + `verify:warp` + a headless pixel check on a text layer (gpu:adjustment pattern; layers below stay byte-identical).
- **Built (wave 2, Nov 2026):** precomp layers carry `effects?: LayerEffect[]` (resolved per frame with B50 keyed params into
  `ResolvedPrecomp.effects`, run by the image pipeline's warp / spatial / colour slots on the precomp texture); text / shape /
  video / lottie layers get a stack through `agent.applyLayerEffects` (precompose + stack; `editor.setLayerEffects` is now an
  agent action too; the editor's effect-stack actions accept precomps). `bulge` takes `[amount, centreX, centreY, radius]`
  (radius 0 = the old centred bulge; CPU twin `core/effects/layerEffects.ts`). `digitalGlitch` on a premultiplied source shifts
  coverage with the slices. Precompose fixes found on the way (pre-existing): the precomp layer was placed at (0, 0) (its
  centre on the top-left corner, so everything precomposed moved), the new sub-comp drew the default opaque background,
  precomp textures (premultiplied) were composited as straight alpha (darkened edges), and a nested render overwrote the
  parent's shared background uniforms. Not built: a free-form mesh warp (bulge / twirl / wave / ripple cover r05's beat).
- **Verified:** `verify:layer-effects` 9/9 (parser, bulge twin == the original centred bulge to 1e-12 for 1-param stacks,
  positioned bulge only inside its radius, precomp stack resolution + keyed params, persistence), `verify:precomp` 16/16,
  `gpu:layer-effects` 6/6 through the MCP: precompose + identity stack == the plain frame (max delta 1), the glitch changes
  the title and no row above / below it, the text stays editable inside the precomp, keyed amount 0 at f0 == plain, the
  positioned bulge changes pixels only inside its circle; `gpu:camera-cards` 22/22 (precomp card + corner pin).
- **Re-verified + extended (2026-11-26, on `17531c2`):** CPU twin of the slice glitch (`digitalGlitchSlices` / `hash21f32`
  in `core/effects/layerEffects.ts`: 40 bands, re-roll every 2 frames, ~amount/2 bands slide, each by its own fixed shift
  <= amount x 0.1 UV). `verify:layer-effects` 12/12 (3 new twin checks). `gpu:layer-effects` 8/8: on black, each glitched
  27 px band equals the plain title shifted by the twin's shift (22 inked bands at f4 / f6, 7 slid, 15 still, worst mean
  |dG| 0.01/255), and the `glitch-burst` recipe runs end to end through `apply_recipe` (clean at f30 / f38, glitched at
  f33, 0 px changed above the word).

## B58 - Gradient-blob field generator ✅ (headless-GPU verified)
- **Delivers:** a seeded generator layer of soft animated colour blobs (count, palette, blur, drift speed, lumpy top-edge "cloud floor" mode) so blurred-glow backgrounds are one layer instead of hand-placed blurred ellipses.
- **Source beats:** r06 f97-372 (blue to white billowing cloud floor under the prompt bar). r03 and r07 hand-build similar glows today.
- **Depends on:** nothing (generativePattern / procedural modules can host it).
- **Perf weight:** medium.
- **Likely files:** `src/procedural/`, `src/core/types.ts`, `src/agent/featureManifest.ts`.
- **Verification:** gates + `scripts/verify-blob-field.mjs` (seeded, frame-pure) + headless render.
- **Built (wave 2, Nov 2026):** new generative pattern type `blobField` (pattern id 11, appended; older ids unchanged) in
  `src/patterns/blobField.ts`. Field mode (floor 0): a full-frame mesh gradient, N (1..16) seeded blobs on slow Lissajous
  drifts, softmax-weighted blend of the blob colours (blob i = palette[i mod n]), fbm domain warp. Floor mode (floor > 0):
  a billowing cloud floor, lumpy fbm top edge drifting with time, smooth alpha edge (transparent above), palette ramp by
  depth below the edge plus billow noise. All randomness from an integer hash (lowbias32: Math.imul in TS, u32 in WGSL),
  so the WGSL branch in `PATTERN_SHADER` matches the CPU twin within 1 level; optional config fields `blobCount`, `seed`,
  `floor`, `lumps`, `softness`, `billow` ride in the pattern uniform's spare floats (21-23, 57-58) and persist inside
  `configJSON` (kept by `parsePatternConfig` only when present, so older configs serialize unchanged). The CPU path
  (`patterns/renderer.ts`, used for masked patterns) now writes alpha via `patternSample`. Agent: `editor.addBlobField
  { opts }` (returns the id) and `editor.setBlobField { layerId, patch }`, one undo step each, feature
  `particles.blob-field`; recipe `mcp/recipes/blob-field.json` (r06 rising floor, r10 fields); UI: Pattern panel type
  "Blob Field" with Blobs / Seed / Floor / Lumps / Softness / Billow sliders and presets "Mesh Gradient" / "Cloud Floor".
  Not done: `editor.addMask` still refuses pattern layers (`layerSupportsMasks`); clip a field with a track matte.
- **Verified:** `verify:blob-field` 18/18 (ids, older types byte-identical on the CPU path, hash, bounds, determinism, frame
  purity, seeds, drift, opaque field, floor transparency / edge position / lumpiness / billowing / ramp, palette reach,
  param clamps, config round trip, agent options, persistence). `gpu:blob-field` 10/10 through the MCP: plasma
  byte-identical to a pre-B58 baseline frame; mesh field GPU == twin (max 0.6 / 255 over 5184 px), drifts, setBlobField +
  undo byte-exact, undo removes the layer; masked (CPU path) and track-matted fields == twin inside, ground outside;
  cloud floor == twin over black (max 0.7 / 255), top quarter byte-identical to the ground. Evidence:
  `artifacts/engine/wave2/blob-field/` (+ `evidence/` r06-style rising floor MP4 / strip, r10-style mesh seeds).

## B59 - Script / logo write-on ⬜
- **Delivers:** stroke-order write-on for filled script glyphs and logos: derive a centreline (skeleton) from the outline, trim it over time and use the stroked centreline as the reveal matte of the filled shape.
- **Source beats:** r03 f1022-1034, f3431-3442, f3581-3595 (the "ly" monogram and script accent words write on).
- **Depends on:** nothing (Trim Paths + track mattes exist).
- **Perf weight:** medium.
- **Likely files:** `src/core/pathOps.ts`, `src/core/strokeOutline.ts`, `src/core/shapeModifiers.ts`, `src/core/trackMatte.ts`.
- **Verification:** gates + `verify:pathops` extension (centreline coverage at t = 0, 0.5, 1).

## B60 - Cloner per-instance sources ✅ (headless-GPU verified)
- **Delivers:** the renderer draws `ResolvedCloner.instanceSources` (already resolved for data binding) so each copy can be a different image, plus an agent option `sources: [layerId...]` on the cloner (instance i uses source i mod n).
- **Source beats:** r04 f432-529 (ring of different photo tiles spawning along the arc, one full 357 deg turn f448-518).
- **Depends on:** nothing.
- **Perf weight:** medium.
- **Likely files:** `src/cloner/`, `src/core/interpolation.ts` (stamp expansion), `src/agent/featureManifest.ts`.
- **Verification:** gates + `verify:cloner-render` extension (instance i draws source i mod n).
- **Built (wave 2, Nov 2026):** `ClonerLayer.sources?: string[]` (persisted, strings only) -> `ResolvedCloner.sourceLayerIds`;
  the cloner expansion in `resolveFrame` stamps `sources[i mod n]` for instance i (instance transforms unchanged: the main
  `sourceRef` layer still drives distribution + stagger), and hides every listed layer. The renderer needed no change
  (cloners render as stamps of resolved layers, so any layer type works: shapes, images, text, video). Agent:
  `agent.setClonerSources` (one undo step; `[]` = one source), listed under feature `cloner.mograph`; AUTHORING section 8.
- **Verified:** `verify:cloner-sources` 6/6 (cycling, identical instance transforms, hidden sources, unknown ids skipped,
  empty list = old behaviour, persistence), `gpu:cloner-sources` 4/4 through the MCP (8 copies render red / green / blue /
  logo image in order, the sources' own spot is empty, one undo returns to one source).
- **Built (follow-up audit, Nov 26 2026):** the audit against `gpu:cloner-sources` found three real gaps and closed them.
  (1) An extra source's own scale / rotation / opacity were dropped (every copy drew at the main source's transform,
  so photos of different resolutions scaled to one tile size came out at different sizes): pure `src/cloner/sources.ts`
  (`relativeSourceTransform` against the main source's settled transform, `settledFrame`), applied per stamp via
  `ResolvedCloner.sourceRelative`; identity for the main source and for same-transform sources, so B60 output is
  unchanged. (2) Data-bound cloners computed `instanceSources` but every copy drew the unmodified source: each one is now
  resolved at the frame (`resolveDataBoundContent`, one-layer nested resolve with the module maps saved / restored) into
  `ResolvedCloner.instanceContent`; explicit `sources` win. New `agent.setClonerData { layerId, data, bindings }` (paths
  checked against the source, one undo step). (3) Only `i mod n`: `ClonerLayer.sourceOrder: 'random'` + `sourceSeed`
  (seeded, scrub-stable pick, `pickSourceSlot`), persisted; `agent.setClonerSources` gains `order` / `seed` and returns
  `picks`. Inspector > Cloner > "Sources per copy" (list, reorder, add, Cycle / Random, seed). AUTHORING section 8.
- **Verified (follow-up):** `verify:cloner-sources` 11/11 (the 6 above unchanged + relative scale / rotation / opacity,
  intro pop not divided out, random order, data-bound text rows + sources-win, order / seed persistence);
  `gpu:cloner-sources` 8/8 (the 4 above + random order renders the returned picks, a 240 px photo scaled 0.5 draws at the
  120 px photo's size (110 / 110 / 110 / 110 px), data rows [I, WWWW] render per copy, one undo removes the binding).

## B61 - Liquid drip / melt text ✅ (headless-GPU verified, Nov 2026, step "r08-r11 heavy gaps")
- **Delivered (different from the plan above, which proposed stroked pen paths):** a texture-aware effect `liquidDrip`
  (type 315, spatial stage of the image shader) plus `agent.liquidDrip`. Every output pixel walks UPSTREAM along a
  drip flow field (down with a smooth sideways wobble, bending sideways near an optional floor) in fixed steps; the
  first opaque source pixel is the stream origin, taken at full opacity in its straight colour if the walked distance
  is within that column's seeded drip length (head fades over the last 20 %). Drips only fall from the lowest ink of a
  column, so counters stay open and the word stays readable. Frame-pure (the animation is the keyed length).
  Params `[length px, floor V, spacing, sway, seed, flow, variance]`; CPU twin + WGSL generated from one module
  (`src/core/effects/liquidDrip.ts`). Text / shape layers go through the B57 comp-sized precomp wrap.
- **Fix found on the way (pre-existing, B57):** `validation.ensureBackground` turned a precompose's explicitly empty
  background into an opaque default solid on load, so after reopening a project every wrapped effect (glitch, bulge,
  drip) drew an opaque navy box over everything below. An empty `layers: []` now stays empty.
- **Evidence:** `verify:liquid-drip` 13/13 (identity at length 0, drips only downward and only from the lowest ink,
  head fade, per-column variance with gaps, floor flow outward / one-sided, opaque streams from hairlines, compositing,
  exact u32 PCG vs BigInt, purity, registry / WGSL / parser agree, empty background survives save / load);
  `gpu:liquid-text` 10/10 through the MCP (WebGPU == CPU twin on 277,200 px, mean |diff| 0.002 / 255; the bar
  itself byte-identical; coverage grows every step; f30 twice byte-identical; floor flow both sides; length 0
  byte-identical to no effect; undo / redo; export + import byte-identical) + the r05-style "ideas" melt
  (`engine/wave2/liquid-text/ld-ideas-contact-sheet.png`). Recipe `liquid-melt`, AUTHORING section 18.
- **Limits:** reads the layer's own pixels only; flat-coloured streams (no liquid shading); up to 2 x 192 taps per pixel.

## B62 - Agent shape morph ✅ (Nov 2026, wave 1A; owner's F2 format: heavy morphs)
**Delivered:** `PathKeyframe.ease` (named ease or cubic-bezier quad, overshoot allowed) and `PathKeyframe.align: 'auto'` (re-index the next pose to the start point + winding with the least squared travel, so rect -> circle does not twist); absent = the B8b linear index-0 morph, byte-identical. `core/shapeOutline.ts` builds bezier outlines (rounded rect, ellipse in 4 kappa arcs, star, regular polygon, free points), all starting at the top and running clockwise. Store action `setShapeMorph(layerId, poses, align?)` converts any shape layer to a path with the morph in one undo step (fill, stroke, materials, transform kept); agent action + `shapes.morph` feature; persistence of ease / align in `validation.ts`. **Bug fixed on the way:** `pathTessellation.earClip` stalled on rings with a collinear vertex (its inclusive point-in-triangle test blocks every ear) and filled only one triangle - a square starting at its top-middle filled half; resampled morph rings carry many collinear points. `cleanFillRing` drops the duplicated closing point, duplicates and collinear points before ear clipping (same filled region). **Verify:** `verify:shape-morph` (13 checks: outline geometry, legacy byte-identity, eases incl. overshoot, hold, alignment recovers shifted / reversed rings, frame purity, full fill area of every morph frame) + `gpu:anim-props` (morph renders byte-identically to static-path twins; square corner -> star tip -> circle on screen; one undo step).

## Replica findings (B63-B67, from rebuilding r02 r04 r06 r07 through the MCP, Nov 2026)

Found while rebuilding four of the owner's references frame by frame (artifacts `replicas/rNN/notes.md`, `gaps.json`). Each was
worked around through agent actions in the replica builds; the workaround is listed so the fix can be checked against it.

## B63 - Shape render correctness ✅ (Nov 2026, headless-GPU verified)
- **Delivers:** fixes for seven shape defects: (1) the SDF circle / rounded-rect stroke is centred on the edge but clipped at the
  shape bounds, so the outer half is cut (rings get flat sides, pill outlines lose their ends); (2) a rectangle whose width with
  borderRadius exceeds ~2048 layer px draws pointed lens-shaped ends; (3) a circle with non-uniform `transform.scale` renders as a
  uniform circle at the smaller scale (AUTHORING says this is the ellipse path), static or keyed; (4) a `setShapeMorph` ellipse pose
  with width != height renders with wrong, larger geometry and drops a radial gradient to flat colour; (5) borderRadius is not
  clamped to min(w, h) / 2; (6) a shape `materialConfig` with a radial colour-to-transparent layer renders nothing; (6b) `setShapeMorph` with a single pose, or
  with ease `hold` on the first pose, renders nothing (two plain poses work); (7)
  `addShapeLayer { type: 'polygon' }` has no sides option and makes a rectangle.
- **Source beats:** r02 f26-66, f305-416, f833-1278 (rings, pill outlines), f422-674 (hexagons); r06 f96-334, f462-500 (prompt bar,
  wipe bands, dome); r07 f1-190, f668-1200 (radial glow blobs).
- **Workarounds in the replicas:** `editor.convertShapeToPath` for rings; black pill under a white pill for outlines; big rounded rects
  built at half size with scale 2; stadium rects instead of ellipses; solid circles + gaussian blur instead of radial materials; a
  6-point star with innerRatio 0.866 for a hexagon.
- **Verification:** gates + `verify:shape-*` extension (stroke coverage outside the fill, ellipse from scale, radius clamp) + a
  `gpu:anim-props`-style headless pixel check of each case against its path-shape twin.

- **Built (Nov 2026):** (1) the SDF quad is padded by half the stroke + a 2 px AA margin (`core/shapeSdf.ts`
  `shapeSdfParams`, the renderer's `quadPad`), so strokes are never cut; an unstroked rectangle keeps its exact quad
  (byte-identical). Circles draw at their true radius (the old 1.1x margin was read as the radius: every circle was 10 %
  too large). (2) Corner radii scale with the layer's world scale and (5) clamp to half the short side: the "> 2048 px lens
  ends" were an unscaled radius on a pill under a 0.5 null. (3) `CircleShape.radiusY` (keyframable `shape.radiusY`): an
  ellipse, drawn by a robust closest-point ellipse SDF (CPU twin `ellipseDistance`); a non-uniform layer scale also gives
  an ellipse; `addShapeLayer` circle w != h makes a true ellipse at scale 1. (4) The morph ellipse "wrong, larger geometry"
  was the old stretch scale inherited by the morph (fixed by 3), and path / morph / polygon fills now take gradient
  materials per pixel in the path shader (shared `FILL_WGSL`). (6) The "radial material renders nothing" config was
  written in 0..1 units (layer opacity 1 %, stops at 0..1 %): materials are now read tolerantly (0..1 fractions,
  missing ids / opacities / positions, RGBA array colours). (6b) A single-pose / hold sunburst (16 wedges through one
  centre) made the ear clipper stall with 0 triangles: an unfinished ear clip now falls back to earcut. (7)
  `addShapeLayer polygon` takes `sides` (alias `points`).
- **Verified:** `npm run verify:shape-render` 10/10 (in `npm test`); `npm run gpu:shape-render` 18/18 on the fixed tree,
  1/18 on the pre-B63 tree (every defect reproduced; the one pass compares two empty frames); plain rects, rounded rects
  and path fills byte-identical before / after (a star differs by 1 level on 7 px).

## B64 - Text paint ✅ (Nov 2026, engine session 26 Nov, headless-GPU verified)
- **Built:** (1) the text resolver ignored `content.spans.N.style.strokeWidth` (it read only `animOverrides.strokeWidth`, default 0),
  so outline-only text drew nothing and a stroke on filled text never showed: `core/interpolation.ts:textStrokeWidth` now takes a keyed
  or non-zero override, else the span style (old projects: style width 0, byte-identical). (2) On the glyph-stamp path (animators,
  accent words, text on a path) every 1-glyph raster built the gradient over its own box, so the ramp restarted in each letter (the
  "missing crossbars" / "no top-to-bottom ramp" reads): `ResolvedText.fillFrame` gives each stamp the whole text box at the glyph's
  home slot (`engine/textAtlas.ts:buildTextGradient` offset, folded into the raster cache key). The whole-layer raster was already right
  at 90 / 180 / 270; the crossbar drop itself did not reproduce on the current branch (coverage within 1% of the solid twin).
- **Verified:** `npm run gpu:text-paint` (render_frame pixels: coverage at 180 deg = solid twin on both paths, 90 / 270 ramps, stroke-only
  outline drawn and thinner than the fill); `gpu:text-kinetic` 11/11 unchanged.
- **Delivers:** outline-only text (transparent fill + `strokeColor` / `strokeWidth`) renders its stroke; a linear gradient fill at any
  angle keeps every glyph stroke (angle 180 drops the horizontal crossbars of T and f today) and angle 90 / 270 ramps top to bottom.
- **Source beats:** r02 f264-366 (outlined question marks); r04 f355-431 (statement text gradient #151d24 to #306181).
- **Workarounds in the replicas:** light solid fill instead of an outline; flat colour instead of the gradient.
- **Verification:** gates + `verify:text-runs` extension + `gpu:text-kinetic` screenshot (crossbar pixels present, stroke-only glyph
  coverage > 0).

## B65 - Agent video clip timing ✅ (headless-GPU verified)
- **Delivers:** exact clip timing for agents. Video tracks stay magnetic by default for the UI (CapCut-style), but every agent
  placement turns the clip's track absolute first (no clip changes time), so a clip stays where it is put through later imports,
  edits and a reload (`core/trackPlacement.ts` `pinClipToTime`).
  - `agent.setClipTiming { layerId, timing }`: start / end / duration in comp frames, `sourceStart` / `sourceEnd` (source seconds),
    `speed`, `reversed`, `moveKeyframes` (keyframes follow the clip, default on) in one undo step; pure planner
    `planClipTiming` (source mapping of `core/timeRemap.ts`), readable errors, warnings (past the source end, Time Remap).
  - `editor.moveClipInTime` is exact by default (`placement: 'timeline'` keeps the timeline-drag rules; the MiniTimeline uses it).
  - `editor.setTrackCompressed { trackId, compressed }`; `get_state().tracks[].magnetic`.
  - `editor.updateLayerProperty(layerId, "inPoint", v)` on a magnetic track pins the track (else the settle pass undid it).
  - `editor.setTrackMatte(layerId, mode, matteLayerId?)`: re-stacks so the named layer is directly above (`placeMatteAbove`), so a
    shape created after a video mattes it. resolveFrame and the placement helpers share one render-order comparator.
  - Renderer (two track-matte bugs found by the proof, both pre-existing): (1) a frame whose only effect was a track matte never
    mattered: `hasMatte` required the composite bind group, which is only built on the multipass path the matte alone never
    entered, so every matte silently drew as two plain layers unless a blur / glow / shadow was also on screen (why r05's matte
    worked and r07's did not). It now gates on the bind-group layout. (2) A layer used as a matte no longer draws on its own on
    frames where the layer it mattes is off screen (After Effects hides the matte layer); only when the matte pipeline built.
- **Source beats:** r07 f191-368, f479-667, f763-823, f1053-1200 (webcam card, screen recording, demo previews, selfie card);
  r09 10 footage placements (f114-207, f256-296, f382-697).
- **Verification:** `verify:clip-timing` (12 checks, in `npm test`: the old settle-pass repro, exact placement, planner maths
  against resolveFrame's source frame, keyframe shift, matte re-stack paired by resolveFrame) and `gpu:clip-timing` (local: four
  test clips with the source frame number burned in as binary blocks; moveClipInTime, setClipTiming, undo / redo, a later import
  re-packs nothing, decoded source frames in render_frame, reload byte-identical, named track matte, real `export_mp4`, a matte that
  is the frame's only effect; 11 checks).
- **Not changed:** loading a project still re-packs magnetic tracks (old saves keep their behaviour); builds made with the new
  actions save absolute tracks, so they reload as built. Re-rendering r05 now hides its two eye-matte shapes on the ~13 frames
  where they outlive the clip / text they matte (f299-304, f340-347); no other replica uses a track matte.

## B66 - Motion blur from parent transforms ✅ (Nov 2026, headless-GPU verified)
- **Built:** `core/interpolation.ts`: `getParentTransform` evaluates every ancestor as itself - its own expression
  context (`withAncestorExpressionContext`; the chain used to read the CHILD's context, so a parent's expression was
  ignored and a child's same-named expression replaced the parent's value) and its own motion path (was ignored);
  the motion-blur previous sample (`computeMotionBlur`, `glyphMotionBlurContext`) is no longer clamped to the clip's
  in-point, so a layer entering while its rig moves smears on its first frame (After Effects behaviour).
- **Finding:** keyframed parent / grand-parent chains already produced the same descriptor as an unparented twin
  (render_frame byte-identical, before and after); r02's weaker smear vs the reference is the blur length (raise the
  comp shutter angle), not the parenting.
- **Verified:** `verify:parent-blur` 8/8 (in `npm test`; 3 of them red on the old engine), `gpu:parent-blur` 8/8
  (r02 rig vs twin byte-identical, first-frame streak 180 px vs 160 sharp, parent expression followed, blur-off frames
  byte-identical to the pre-B66 engine, export_mp4 carries the smear). Replica impact: 60 first frames gain blur
  (r02 23, r03 27, r04 10), nothing else changes in 9,762 resolved frames.
- **Delivers:** export / render_frame motion blur samples the full world transform (parent chain included), so a layer moved or zoomed
  by a null gets the same smear as when the motion is keyed on the layer itself.
- **Source beats:** r02 f6-16 ("Attention" zooming in from ~5x), f150-154, f232 (whips).
- **Verification:** gates + headless pixel check: a parented layer and its unparented twin with identical world motion render the
  same blurred frame.

## B67 - Agent authoring ergonomics (replica friction) ✅ (Nov 2026, engine session 26 Nov, headless-GPU verified)
- **Built:** `core/keyframeSpecs.ts:canonicalEase` (easings.net / AE names -> canonical, also in setShapeMorph, cursor and camera moves);
  `agent.placeText` (ink centre / baseline / box, measured with `engine/textAtlas.ts:getTextInkMetrics`; chosen over a createQuickText
  flag because placement must happen after styling and font loading); `core/effectDefaults.ts:defaultGlowFor` (text / shape first
  glow = own colour, threshold 0; Inspector toggle and `enableLayerEffect` share it); `agent.setTrimStartAngle` +
  `core/shapeModifiers.ts:pathFractionAtAngle`; AUTHORING notes (spaces, placement, outline text, rings).
- **Verified:** `verify:anim-props` 19/19 (aliases = canonical curves, glow default, clock-angle fractions), `verify:agent-manifest`
  11/11 (125 actions), `gpu:text-paint` (rendered ink centre within 1 px of y, baseline row, green glow halo, 12 o'clock arc).
- **Delivers:** `setKeyframes` accepts the breakdown names (`easeIn`, `easeOut`, `easeInOut`, `easeOutCubic` ...); a `createQuickText`
  option to place text by ink centre or baseline (today y = the line-box centre, so mixed-case words sit ~0.15 x size high); glow
  defaults visible on coloured text (white glow at threshold 0.6 vanishes on green); a trim start-angle option; AUTHORING note that
  text layout ignores leading / trailing spaces (padding does not move text).
- **Verification:** gates + `verify:agent-manifest` + `verify:anim-props` extension (alias names resolve to the same curves).

## B67 follow-up - authoring ergonomics, second pass (B70, B72, motion paths, errors) ✅ (Nov 2026, headless-GPU verified)
- **Built:** clearer agent errors (`agent/suggest.ts`: "did you mean" on unknown action ids, argument names and enum
  values; an `editor.*` action whose first param is `layerId` now fails on a missing layer instead of returning ok and
  changing nothing; a layer NAME passed as an id names the id). B72: `editor.updateLayerProperty` on
  `content.spans[0].style.lineHeight` also sets the unkeyed `animOverrides.lineHeight` (`core/textLineHeight.ts`, every text
  consumer reads the override; the replica kit writes both); `agent.measureText` returns `glyphInk` (tight glyph box from
  `getTextInkMetrics`, now with `inkLeft / inkRight`) and `baselines`, `ink` keeps its line-box meaning. B70:
  `findCursorRig` recognises renamed icons by their outline; `agent.addCursor` stacks the rig on new tracks above every
  layer (`placement: "fit"` = the old drop) and click ripples go directly under the cursor (`core/trackPlacement.ts:
  placeOnNewTracks`, `applyLayerEdits({ stack })`); the agent rig's hand puts its fingertip on the hotspot (r06).
  `agent.bringToFront { layerIds }` (store `raiseLayersToTop`): the render stack follows tracks, so `editor.reorderLayers`
  (list order) never changed what draws on top. `agent.setMotionPath { layerId, nodes, options }` (`core/agentMotionPath.ts`):
  nodes, auto-smooth or explicit handles, timing, ease, orient, loop in one call (B66 found `editor.addMotionPath` only made
  an empty path).
- **Verified:** `verify:authoring-ergonomics` 10/10 (in `npm test`), `gpu:authoring-ergonomics` 9/9 through the MCP
  (render_frame pixels: line spacing -80 px at 0.8, VT323 `glyphInk` within 1 px of the rendered letters, cursor visible over
  the later shot's ground while `placement: "fit"` is hidden under it, fingertip on the hotspot, ripple under the cursor,
  `bringToFront` 40000 / 40000 px vs `reorderLayers` 0, motion path start / middle / end on the nodes), `verify:agent-manifest`
  11/11 (137 actions).

## B68 - Export fails on a video clip ✅ (browser, launch-relevant)
- **Delivers:** the real exporter (`agent.exportMp4` / File > Export Video) completes on comps with video layers. Today it aborts with
  `A valid external Instance reference no longer exists.` whenever r07's stand-in flower clip (538x958 H.264, scale 2.0-2.5, keyed
  position) is in the comp, about 80 s in. Bisected on the saved project: all 5 clips fail (also at 540 px wide, also with the clips
  hidden by opacity, with a negative `video.startOffset`, with head-padded clips); no clips ok; webcam only ok; poster only ok;
  flowers only fails, and replacing the flower clip with a still still fails, so another clip (screen recording or selfie) also
  triggers it. `render_frame` of the same frames works. Suspect: the export path closes a `VideoFrame` that is still bound
  (`frameScheduler.evictOldestForExport` / `importExternalTexture`); cause not confirmed.
- **Repro:** `artifacts/replicas/r07/project.ffx` (import_project, then export_mp4); r07 shipped its replica.mp4 by rendering every
  frame with render_frame (`replicas/r07/render_mp4.mjs`) because of this.
- **Verification:** gates + `gpu:mcp` extension: export a comp with a scaled, keyed 540x960 H.264 clip end to end; decoded frame at
  t matches render_frame(t).
- **Built (wave 2, Nov 2026):** the exporter and `render_frame` own their video frames (`src/engine/video/exportFrameSource.ts`
  + pure planner `exportFrames.ts`): exactly the frames the current comp frame needs are held, each clip decodes through one
  forward mediabunny cursor (`videoDecoderPool.openExportReader`, at most 3 per asset), and the shared preview `frameScheduler`
  is never read, filled or pruned by an export (its playback prefetch and open-frame cap used to close / race export frames and
  multiply live decoders). Video inside precomps is decoded too (`collectExportVideoDecodes` walks nested frames). A software
  retry keeps the first failure in its message.
- **Verified:** `verify:export-frames` 6/6 (planner + simulated linear export: each clip frame decoded once, held = need),
  `verify:export-math` 14/14, `gpu:export-video` 5/5: five 540x960 H.264 clips scaled 2.0 -> 2.5 and position-keyed export
  through `export_mp4` (150 frames, 19 s) with exported frames == `render_frame(t)` (mean abs diff 1.8-2.0 / 255, exact frame
  alignment), and the real repro `replicas/r07/project.ffx` exports end to end (1200 frames, 111 s; f600 diff 1.22 / 255).

## Second-batch gaps (B74-B80, from the r08-r11 breakdowns, Nov 2026)

Mapped against the branch after waves 1A + 1B (`refs/GAP-MATRIX.md` in the task artifacts, "Ranked open gaps across all 11
references"). The ids proposed there as "B69-B74" collided with the replica rows B69-B73 above and were renumbered here:
conic-gradient-fill = B74, text-counter = B75, design-tool-ui-kit = B76, text-style-keyframes = B77, freeform-mask-feather = B78,
footage-person-matte = B79, outline-imported-fonts = B80.

## B74 - Conic gradient fill on shapes ✅ (headless-GPU verified)
- **Delivers:** a conic (angular) gradient fill type on shape layers (rect / circle / path) with keyframable start angle and centre, so a hue-wheel ring spins by keying one number; agent-reachable.
- **Source beats:** r08 f145-1057, f1082-1477 (spinning hue colour-wheel ring in every section).
- **Verification:** gates + CPU twin of the conic colour at a pixel + headless pixel check (hue at 12 / 3 / 6 / 9 o'clock).
- **Built (wave 2, Nov 2026):** material layer type `conic` (start `angle` in degrees, optional `centerX` / `centerY`) ->
  `gradientType 2` in `resolveShapeFill`; the shape gradient shader's `gradientT` and its CPU twin `core/fillSampler.ts` sweep
  clockwise from the start angle (0 = 12 o'clock) around the centre; works for fills and strokes (`strokeMaterialConfig`);
  the Material panel offers Conic. The start angle is static: spin the wheel by keying the layer rotation (same result for a
  wheel / ring around its centre). Feature `shapes.conic-gradient`; AUTHORING section 6.
- **Verified:** `verify:conic-gradient` 5/5 (resolver mapping, hue at 12 / 3 / 6 / 9, radius-independent + seamless, start
  angle + centre, linear / radial unchanged); `gpu:conic-gradient` 3/3 through the MCP (GPU wheel colours at the four clock
  points, GPU == CPU twin at 16 angles within 0.9 / 255, keyed rotation spins it 90 deg).

## B75 - Styled number counter ✅ (headless-GPU verified)
- **Delivers:** a counter binding on a text layer: from / to, decimals, separators, compact suffix (10K, 1.2M), prefix / suffix text, ease, start / end frame; the text keeps its own font, style and colour; frame-pure.
- **Source beats:** r08 f330-440, f653-684, f893-924, f1196-1335, f1480-1492.
- **Verification:** gates + `verify:*` harness (formatted string per frame, scrubbing byte-identical).
- **Built (wave 2, Nov 2026):** `TextLayer.counter` (`core/textCounter.ts`: from / to, frame range, ease name or cubic-bezier,
  stepFrames, decimals, separator, decimal mark, compact K / M / B with rounding that never shows "1000K", prefix / suffix,
  spanIndex), applied in `resolveFrame` by rewriting the counter span per frame (`withTextCounter`, same object when absent);
  persisted through validation. `agent.setTextCounter` (one undo step, returns sample strings), feature `text.counter`,
  recipe `count-up`, AUTHORING section 5.
- **Verified:** `verify:text-counter` 8/8 (formatting, compact, easing / stepping / clamping, prefix / suffix, only the counter
  span rewritten, per-frame resolve + identical scrub, persistence); `gpu:text-counter` 3/3 through the MCP (an italic
  Instrument Serif counter at f0 / f15 / f30 is pixel-identical to the same layer typed by hand: 0 px differ).

## B76 - Design-tool UI kit ✅ (headless-GPU verified)
- **Delivers:** cursor icons for a design app (pen, crosshair, rotate, direct-select) on the B51 rig, a selection box with corner handles that tracks a target layer's bounds over time, anchor squares on path points, and a number tooltip (dX / dY / W / H / angle) whose value follows the target; agent actions; one undo step each.
- **Source beats:** r11 every shot (f7-1067).
- **Verification:** gates + `verify:*` harness (box tracks the target bounds per frame, tooltip text = measured delta).
- **Built (wave 2, Nov 2026):** `animation-templates/designKit.ts` samples the target from `resolveFrame` on every frame
  (oriented box, path points; logical anchors via `shapeModifiers.evalPathAnchors` over a morph) and bakes editable layers
  with sparse linear keys: `agent.addSelectionBox`, `agent.addAnchorSquares`, `agent.addReadout` (counter span with a new
  per-frame `TextCounter.samples` table, measured line widths), `agent.addGuideLabel`, `agent.addGuideLine` (pen rubber band, Line Extension, centre guide); design icons pen /
  crosshair / rotate / directSelect / resize join the agent cursor rig on demand (`agent.addCursor` / `agent.cursorIcon`,
  base rig unchanged) and `agent.addCursor` takes `rimColor` (r11's black arrow with a white rim).
  `LayerDecorations.rigRole` tags the parts (persisted). Also `editor.setShapeMorph` `align: "vertices"` (`PathKeyframe.align
  'vertices'`): same-count poses morph vertex for vertex (AE path keyframes), so an r11 anchor drag keeps its sharp corners
  mid-move; existing morphs unchanged. Feature `templates.design-kit`, recipe `design-chrome`, AUTHORING 15. Started from
  attempt 1's WIP `dbfee18` (cursor icon outlines kept; its `stackOrder.ts` not taken: B70's agent.bringToFront covers it).
- **Verified:** `verify:design-kit` 17/17 (box centre / size / rotation and all handles == the target on every frame within
  0.02 px; squares == vertices; readout text == measured delta; vertex-for-vertex morph; old morphs byte-identical;
  guide-line ends, resize centring, rim colour, persistence); `gpu:design-kit` 23/23 through the MCP (handles on the 4 corners at rot 0 / 45 / 90, every added pixel within
  7 px of the outline, one undo byte-identical, squares + guide on a mid-drag morph, glyph edge through the dragged anchor,
  readout pixel-identical to the hand-typed string, pen / rotate icons, rubber band anchor -> pen, white-rim arrow,
  export + import byte-identical).

## B77 - Text style keyframes ✅ (headless-GPU verified)
- **Delivers:** hold keyframes on a text layer's font family / weight / style (the face switches on the key frame, layout re-flows); agent-reachable.
- **Source beats:** r10 f674-735.
- **Verification:** gates + `verify:*` harness (resolved face per frame).
- **Built (wave 2, Nov 2026):** `TextLayer.styleKeys` (`core/textStyleKeys.ts`: hold keys of full faces, missing fields
  inherited from the previous key, optional spanIndex) applied in `resolveFrame` before layout (same hook as B75); persisted;
  each key carries a full face so the font walk loads it. `agent.setTextStyleKeys`, feature `text.style-keys`, AUTHORING 5.
- **Verified:** `verify:text-style-keys` 5/5; `gpu:text-style-keys` 3/3 through the MCP (keyed faces at f5 / f15 / f25 are
  pixel-identical to the same faces set by hand; the frames differ from each other).

## B78 - Soft freeform matte ⬜ (browser)
- **Delivers:** a blurred (or feathered) shape used as an alpha track matte keeps its blur in the matte, so a soft-edged shape reveals the layer below.
- **Source beats:** r10 f604-611.
- **Verification:** gates + headless pixel check of the soft matte edge ramp.

## B79 - Person matte on footage ⬜ (browser, heavy)
- **Delivers:** an AI person segmentation matte on a video layer. Out of wave 2 scope; fallback a pre-keyed stand-in clip.
- **Source beats:** r09 f256-296.

## B80 - Outline text robustness 🟡 (multi-part glyphs fixed by B83)
- **Delivers:** `editor.outlineTextLayer` works on imported fonts and keeps every contour of multi-part glyphs (i, j, !, :).
- **Source beats:** r11 (all letter edits).
- **Verification:** gates + `verify:*` harness on the outline contours.
- **Status:** the second part of a glyph (the dot of an "i") was stored in `holes` and passed to ONE earcut call as a
  hole lying outside the outer contour, so it was dropped (repro in `verify:shape-contours`: area 1600 of 2000). B83's
  even-odd contour fill fixes it (`gpu:shape-contours`: the outlined "i" shows stem + dot, ink within 2.3 % of the
  live text). Imported fonts are still refused by `canOutlineFont` (open).

## B83 - Arbitrary shape morph ✅ (headless-GPU verified, Nov 2026, step "r08-r11 heavy gaps")
- **Delivers:** `editor.setShapeMorph` poses of any outline: `{ type: "svg", d, width?, height?, fit? }` (SVG path data,
  pure parser `src/core/svgPath.ts`: M L H V C S Q T A Z, relative, packed arc flags, Q raised exactly, arcs as <= 90
  degree cubics), `{ type: "path", points: [[x, y] | { x, y, in?, out? }], holes? }` and `{ type: "layer", layerId,
  frame? }` (another shape layer's outline with its contours). `PathKeyframe.holes` (per-pose extra contours,
  persisted); `evalPathHoles` pairs contours between poses (same kind only: hole with hole, island with island; cost =
  centre distance + area ratio) and shrinks / grows unpaired ones about their centre; the tessellator fills contours
  even-odd by nesting depth (`contourFill`; the common counters-inside case is the old single earcut call,
  byte-identical). Morphs without contoured poses keep the static holes (old projects unchanged).
- **Evidence:** `verify:shape-contours` 18/18; `gpu:shape-contours` 10/10 (SVG ring hole within 0.1 % of its area;
  unpaired hole at exactly 25.0 % area mid-morph; heart notch / tip; three islands; outlined "i" keeps its dot; layer
  pose lands on the glyph pixel-exact (9891 vs 9891 px); undo / redo / export + import byte-identical). Contact sheet
  `engine/wave2/shape-contours/sc-contact-sheet.png`. AUTHORING section 6.

## B81 - 3D card swarm ✅ (headless-GPU verified)
- **Delivers:** `agent.addCardSwarm`: the r10 S10 "wall of UI in space" in one call and one undo step - about 16 flat UI
  cards and 12 prompt pills as ordinary editable 3D layers at different depths, parented to one 3D cluster group whose
  yaw keys orbit them; a seeded, frame-independent layout (no Math.random) inside a box / ellipsoid volume with a min
  spacing; placeholder UI cards (light / dark, printed accent chip, title bar, content block; violet labelled pills) or
  image asset / layer sources cycled as cards. Pairs with `editor.addCameraLayer` + `editor.cameraMove` for the dolly /
  tilt.
- **Source beats:** r10 S10 f339-425 (S10.E2 cards, S10.E3 pills, S10.E4 camera), S9.E2 (the card shrinking into the swarm).
- **Verification:** gates + `verify:*` harness (determinism, count, volume, spacing, undo, 3D + parenting, yaw keys) +
  headless pixel check through the MCP (depth sizes, near-over-far occlusion, parallax consistent with a rotation,
  export / import byte-identical).
- **Built (wave 2, Nov 2026):** pure layout `core/cardSwarm.ts` (`layoutCardSwarm`: mulberry32 streams for placement and
  style, rejection sampling with a bounded attempt count and a best-candidate fallback counted in `relaxed`, per-kind
  size / aspect / depth band / light share, camera-facing tilt); pure builder `animation-templates/cardSwarm.ts`
  (`planCardSwarm`); `agent.addCardSwarm` in `agent/runtime.ts` (argument checks, pill labels measured in the real face,
  sources resolved, one `applyLayerEdits`, stacked under cursor rigs). Engine (opt-in, absent = unchanged): this
  engine's parenting composed 3D additively (a parent's rotationY only turned each child in place, while the painter
  depth already used the true world matrix), so yawing a group could not orbit cards. New `LayerDecorations.orbitChildren`
  on a 3D layer makes `resolveFrame` hand its 3D descendants a `cardMatrix` (the RAW world chain divided by the resolved
  scale, which the quad pipelines already bake into `local`) that `writeCard3D` uses instead of `cardMVP`; new
  `sortWithParent` gives a decal its parent's world matrix (`sortMatrix`) for the painter depth, so printed bars and
  labels stay on their card. Both persisted by validation. Feature `camera.card-swarm`, recipe `card-swarm` (swarm + camera
  beats), AUTHORING 16.
- **Verified:** `verify:card-swarm` 20/20 (layout byte-identical per seed and different across seeds with Math.random
  trapped, 16 + 12 count, box and ellipsoid containment, pairwise spacing, bounded attempts, the action on the real
  editor + history stores through `window.__ffxAgent`: 89 layers, 3D cards parented to the orbitChildren cluster, decals
  above their card with sortWithParent, yaw keys -20 -> 15 at f0 / f31 with the easeInOut, one undo step byte-identical,
  redo, layer sources cycled / scaled / hidden and restored by undo, bad arguments change nothing, persistence, resolver:
  card world centre = the yaw orbit of its layout point and cardMatrix corners = world corners at f0 / f15 / f31, no
  matrices without the flags); `gpu:card-swarm` 14/14 through the MCP (r10 swarm 1920 x 1080 with camera dolly + tilt on
  screen in 6 frames, yaw / dolly / tilt all move it, export + import byte-identical; controlled swarm with two shape
  sources + an imported image: card boxes within 0.8 px of the true 3D projection at yaw -20 and 15, near card -150 px /
  far card +171.5 px (opposite, within 0.4 px of expected), near / far width ratio 1.836 vs 1.843, the near card covers
  the far one over 20005 / 11984 overlap px although the far one is higher in the stack and the overlap flips to the far
  card when the orbit swings it to the front (15421 px); decals stay printed under a 35 deg yaw (501 / 501 chip px, 0 / 501
  in the control without sortWithParent); pill label ink within 1.8 px of its projected glyph box). Regressions: gpu:mcp,
  gpu:camera-cards green.
- **Limits:** layer motion blur reads the 2D transform, so it does not see the orbit (leave it off on swarm cards);
  per-glyph animated 3D text under an orbit cluster is not orbit-composed (plain labels are); a parent's layout offset /
  motion path is not part of the true-3D chain; the canvas selection outline of an orbiting card shows its un-orbited
  2D box; the arrow cursors (S10.E5) and the gradient bleed (S10.E6) are separate layers.
## B82 - Typing prompt box ✅ (headless-GPU verified)
- **Delivers:** a one-call, editable, undoable prompt / search box kit (`agent.addPromptBox`) plus the three engine pieces it
  needed: a per-character typing schedule with an eased rate or explicit frames, a per-character arrival colour, and a
  gradient caret; the caret keeps riding the type-on head.
- **Source beats:** r10 S3.E3 (gradient caret), S4.E1 (centred typing, eased rate), S7.E3 (light card, 31 chars f227-245, chip
  row), S11 (dark #241e21 r36 box slides in and widens, 45 chars in 25 f, pink -> white arrival, send f462, flash + wipe),
  S12.E5 (password asterisks); r06 S2 (human keystroke rhythm), r04 S1 (search pill).
- **Built (wave 2, Nov 2026):** `TextLayer.typing` (`core/textTyping.ts`: `frames` = absolute arrival frame per character,
  non-decreasing; `arrivalColor` + `arrivalFrames`); `typingFrames` builds a schedule from cps / durationFrames / explicit
  frames with an ease on the typing RATE. At resolve time the schedule becomes frame-resolved animators with explicit
  per-character weights (`ResolvedTextAnimator.weights`, never persisted: an opacity hide + a linear-light fill mix), so it
  rides the existing per-glyph stamp path and the B35 caret head with zero renderer changes. `TextCaret.gradient` [top, bottom]
  draws the caret stamp with a linear top -> bottom fill (`caretGradientFill`). With a typing schedule the caret blink restarts
  ON at the last keystroke, and on a `reflowHidden` layer the caret is measured on the visible glyphs (a centred line grows
  both ways); both are gated on `typing`, so old projects (incl. reflow + caret) resolve byte-identically. Persisted through
  validation; templates rebase the frames. Kit `animation-templates/promptBox.ts` (`planPromptBox`): group + box + flash
  overlay + refill wipe + placeholder + typed text + chip row + send button / arrow, themes dark / light, entrances pop /
  slideFromRight (widens 62 -> 100 % as it lands), align left / center, autoGrow (baked width keys), mask, sendFrame squash
  100 -> 85 -> 100 %. Actions `agent.addPromptBox` (returns ids, final box rect, sendCenter, typing frames, caretPath) and
  `agent.setTextTyping` (any text layer); `agent.setTextCaret` takes `gradient`. Feature `templates.prompt-box`, recipe
  `prompt-box`, AUTHORING 17.
- **Verified:** `verify:prompt-box` 24/24 (schedule math for explicit / cps / eased; visible glyphs per frame == schedule;
  newest glyph == arrivalColor on its arrival frame and == the text colour 4 frames later; caret left == head within 1e-6 px,
  also on a centred growing line; gradient stamp; caretPath / sendCenter == resolved; slide-in widening keeps the text padding;
  send squash / flash / wipe; ONE undo byte-identical + redo; save / load; old projects resolve byte-identically to the base
  commit 2c1e99f's resolver over 50 frames); `gpu:prompt-box` 15/15 through the MCP (S11 + S7 builds: box rect and rounded
  corners, widening entrance, ink width per frame == measured prefix within 2.6 px, newest glyphs pink / 4-frame-old glyphs
  white, caret top blue / bottom pink, caret 1-2 px right of the ink edge and within 0.4 px of the resolver, send squash
  ratio 0.73, flash + wipe, undo / redo byte-identical, export + import byte-identical, recipe live).
- **Limits:** the typed text is single-line (the B35 caret and the reveal work on one line; a 2-line wrap like the r10 S11
  reference needs a wider box or a smaller font). Typing frames are absolute (re-run `agent.setTextTyping` after moving the
  clip). The kit is baked: retime the keys or re-run it.


## B84 - Track placement: new and re-timed layers land on top ✅ (Nov 2026, engine session 27 Nov, headless-GPU verified)
- **Bug:** a new layer took the top-most free track of its type at its time range (`ensureLayerHasTrack` first fit), which
  can sit under a newer track holding that shot's ground. A clip timed with `agent.setClipTiming` kept its track, so an
  import at f0 timed to f478 joined an old track under everything built since (r07 recording / poster / selfie, r09 alpha
  clip, r06 / r10 cursor). Replicas worked around it with `agent.bringToFront` after every such call.
- **Fix:** `core/trackPlacement.ts:findStackFit`: a new visual layer reuses a free accepted track only ABOVE every track
  holding a clip that overlaps its range (the lowest such track, so sequential shots still pack into the same tracks),
  else the store creates a new top track. Audio keeps the old first fit. `pinClipToTime(..., { restackOnJump })`, used by
  `agent.setClipTiming` only: a clip moved to a range disjoint from its old one is re-dropped the same way (returns
  `restacked: true`); a trim / nudge keeps the track, and the UI timeline drag is unchanged. The design kits (prompt box,
  card swarm, readouts) already stacked on top through `applyLayerEdits({ stack: top })`.
- **Verified:** `verify:track-stack` 11/11 (old first-fit repro, ceiling rule, sequential packing, type segregation, audio,
  restack on jump / nudge byte-identical / magnetic track left absolute); `gpu:track-stack` 4/4 through the MCP (shot-2
  text over the shot-2 ground at f175: 20 989 ink px, the unchanged engine renders 0; restacked flag; one undo; export +
  import pixel-identical). Evidence: `artifacts/engine/session-2026-11-27/track-stack/{before,after}`.
- **Not covered:** the named-matte half of B88 (a later import landing on the matted clip's track) is a separate pairing
  issue; it is less likely now (imports avoid low tracks) but not fixed.

## B89 - Exporter colour on gradient grounds + cloner motion blur ✅ (Nov 2026, engine session 27 Nov)
- **Colour:** not an exporter bug. Every FlashFX export is H.264 tagged BT.709 and decodes within ~2 / 255 of render_frame
  as BT.709 (r03 f560: mean |d| 1.4-1.6). ffmpeg's default YUV -> RGB conversion uses BT.601 even on bt709-tagged
  streams, so the compare stills showed blues violet ([37, 45, 191] instead of [34, 53, 197]). The same decode made the
  JPEG reference frames (`refs/*/frames`, the colour source for every replica) BT.601: true [32, 59, 206] read as
  [36, 54, 199]. Fixed: `mcp/lib/compare_replica.py` stills decode with the stream's matrix (`yuv_matrix`), the artifact
  reference extractor writes BT.709-correct JPEGs (`refs/_tools/extract.py`, for new references; old frames keep the
  cast), AUTHORING / TASTE document it. Luma SSIM is unaffected (it reads the Y plane).
- **Cloner motion blur:** a copy carried its SOURCE's resolved blur, measured at the source's own (usually static) spot,
  so a spinning ring or a moving cloner rendered sharp copies. `ResolvedCloner.instanceBlur` (cloner world transform +
  instance transforms one frame earlier, only when the cloner's or the source's switch is on and the shutter is open)
  gives each stamp its own `motionBlurBetween`. Blur-off projects resolve byte-identically to the base resolver.
- **Verified:** `verify:cloner-blur` 9/9 (tangential speed 2 pi R / period within 2 %, omega, moving cloner, source switch,
  static / frame 0 / closed shutter sharp, comp shutter, base byte-identity); `gpu:cloner-blur` 5/5 (tangential sigma
  20.07 -> 20.63 vs 20.58 predicted, radial unchanged, light conserved, source switch identical, rest frame identical,
  export_mp4 smears too). Evidence: `artifacts/engine/session-2026-11-27/{cloner-blur,colour}`.

## Impact track (B90-B101, Dec 2026)

Source: the founder's brief (2026-12-08) for a 10 s vertical "impact" video (1080x1920, 30 fps, 300 frames, with audio) built entirely inside FlashFX from low-res phone footage of a rifle at a shooting range (sport / range framing only). Three shots, one impact each, continuous transitions (a shockwave ring that drags the image into a whip, a silhouette matte that opens like a portal into a 3D world with a low-poly twin of the shooter), a finished sound design, one consistent film finish (grain, halation, slight chromatic aberration) over footage and CG. The brief's rule: anything the video needs that FlashFX lacks is built as a proper reusable feature (UI where it makes sense, exposed to the agent / MCP, a docs entry) and then used; nothing is faked with assets made outside FlashFX. A ~40 s trailer will be built on the same tools later, so they must be general, not one-offs. The video itself is assembled after this track by a founder session through the MCP (it is not a batch). An audit at HEAD 8c95f46 found the agent authoring surface (import_media, setClipTiming, render_frame / render_strip, export / import project), effect-param keyframes (B47 / B50), precomp transparency and precompose centring already shipped; these rows build only what is still missing.

**Track rules (every B90-B101 session, on top of the standing rules):**
- **Scope override (founder, 2026-12-08):** this track includes a REAL 3D scene layer (meshes, depth buffer, its own camera): B94, B95, B96, B100. The "2.5D only, never build 3D" rule still applies to the B18 / B22 rows, but it does NOT block these rows.
- **Agent + docs:** every user-facing capability gets `AGENT_ACTIONS` entries + a feature (run `npm run agent:manifest`, pass `verify:agent-manifest`), a short section in `docs/IMPACT-TOOLKIT.md` (what it is, UI path, agent action ids + params, limits; the first batch creates the file), a pointer in `mcp/AUTHORING.md`, and a recipe in `mcp/recipes/` where a reusable move falls out naturally.
- **GPU work is pixel-proven, not just compiled:** any WGSL / renderer change ships with a `gpu:*` harness (the `scripts/lib/headless-gpu.mjs` style, or `render_frame` pixels through the MCP like `gpu:anim-props`; headless Chrome runs WebGPU on this machine) that asserts real pixels, and the no-feature path stays byte-identical (when touching the shared compositor, pin the pre-batch renderer from git the way `gpu:adjustment` does). Run it and record the pass count in the batch log. Still list `(browser)` rows in `browser_pending` for the founder's in-app eyeball.
- **Test footage:** the founder's clip is one level above the repo: `../WhatsApp Video 2026-12-05 at 21.02.23.mp4` (478x850 H.264, 30 fps, 15.6 s, AAC stereo 48 kHz; a man stands side-on aiming a rifle screen-right, muzzle tip near (0.77, 0.37) of the frame; visual shot frames ~108 / 174 / 258; static camera until ~frame 390). Use it for LOCAL verification of video features (matting, flow, tracking, depth, export). NEVER copy it into the repo, commit it, or commit frames / mattes / derivatives of it (family footage, and `main` deploys). Commit only synthetic fixtures generated by the harness.
- **ML:** use the runtimes already in `package.json` (`@huggingface/transformers`, `@imgly/background-removal`); add no ML dependency. Prefer permissively licensed models and record model id + license in the docs entry. Models download at runtime; a feature must fail with a clear message, never silently fake a result, when a model cannot load.
- **Frame purity + export parity:** everything renders identically in `render_frame` and `export_mp4` (same `resolveFrame` + renderer); bakes produce assets or keyframes that persist through save / load and the `.ffx` round-trip.
- **Track end:** when the last Impact row (B101) is ✅, do NOT move `▶ **next**` to a non-Impact row. Set `needs_human: impact track complete - founder session assembles the video` in `docs/auto-batch-state.md` so the runner stops.

## B90 - Content-layer blend modes: Add / Screen / Multiply ✅ (browser; headless-GPU verified, in-app eyeball owed)
- **Delivers:** a scoped slice of B11c-gpu: `blendMode` add, screen and multiply (lighten too if it comes free) actually composite for image, video, precomp, particle, shape, path and text layers, in the fast path AND the multipass isolate-and-composite path (layers with glow / blur / shadow / track matte), in `render_frame` and export. Hardware blend-state pipeline variants (the generative-pattern layers already do this: reuse that), no destination read. Normal stays byte-identical. Particle layers: the layer blend applies to the particle canvas as a whole. Dst-dependent modes (overlay, soft light, ...) stay on B11c-gpu. Fix the misleading `blendMode -> screen` hint in `featureManifest.ts`; document in `mcp/AUTHORING.md`.
- **Depends on:** nothing.
- **Perf weight:** heavy (shared-compositor surgery: iterate live with the headless harness).
- **Likely files:** `src/engine/renderer.ts`, `src/core/effects/blendModes.ts`, the Inspector blend dropdown, `src/agent/featureManifest.ts`.
- **Verification:** gates + `gpu:blend` (each mode x layer class against the CPU maths in `blendModes.ts`, premultiplied edges, the multipass path, normal byte-identical vs a pinned pre-batch renderer).

**Delivered (Dec 2026):**
- **Rendering.** `add`, `screen` and `multiply` now composite for shape, pen path, text, image, video, particle, precomp (and generative pattern / lottie / field-sampled, which draw as images) in the fast path and the multipass path, in preview, `render_frame` and export (one renderer). Mechanism: lazily built pipeline variants per (class, mode) with fixed GPU blend states, no destination read. The blend maths is data in `core/effects/blendModes.ts` (`LAYER_BLEND_STEPS`) with a CPU twin (`compositeLayerBlend`) the harness compares against. Screen and multiply need a premultiplied source, so the variants use a premultiplied-output twin of the same WGSL (`engine/layerBlend.ts` renames the `fs` entry and wraps it); the Normal pipelines keep the original modules, so Normal is byte-identical and frames without a blended layer compile nothing new. Multiply is two blend steps (`dst x src + dst x (1 - as)`, then `+ src x (1 - ab)`), so it is exact W3C also over a transparent backdrop (inside a precomp a blended layer over nothing looks Normal). Screen is exact W3C. Add is linear dodge `min(1, below + layer x alpha)` (equal to W3C at full opacity and wherever the sum does not clip).
- **Multipass.** The motion-blur, layer-Blur (layer-over) and track-matte composites of an isolated layer use blend variants of their own (premultiplied) shaders; shadow and glow composite as before (the object blends). A blended pen path (its stroke overlaps its fill inside one draw) and a blended text layer's glyph stamps (they can overlap each other) are flattened first: the run renders Normal into a new lazily allocated `blendGroupTex`, then composites once in the mode (a "blend group"); without that, Add double-counted the stroke-over-fill band.
- **Frame-mix video** in a blend mode splits the crossfade opacity (1 - mix, mix) at resolve: exact for Add (before, the second frame was added on top of a full-opacity first frame).
- **UI / agent.** New undoable `editor.setBlendMode(layerId, mode)` (unknown modes and audio / camera / group / cloner / adjustment layers ignored); the Inspector Blend dropdown uses it, now also on precomp / particle / field-sampled layers, with a "Draws as Normal for now" hint for the modes that do not render. Agent action `editor.setBlendMode` (enum-checked) + feature `effects.blend-modes` (status partial: 4 of 13 modes render); the `updateLayerProperty` hint that suggested `"blendMode" -> "screen"` now points at the new action. Docs: new `docs/IMPACT-TOOLKIT.md` (B90 section), `mcp/AUTHORING.md` section 8, recipe `mcp/recipes/light-flash.json` (a warm Add / Screen plate that hits and decays, r05 flash timing).
- **Verification.** `verify:blend-modes` +8 checks (19): routing, valid factors, twin == W3C for screen / multiply at every alpha, add == W3C where it does not clip, transparent source / backdrop identities. New `npm run gpu:blend` (62 checks, local headless WebGPU): every module compiles; each mode x 7 layer classes == the twin within 1.12/255 (exact premultiplied readback); a half-transparent backdrop; multiply inside a precomp; glyph stamps with overlapping blur flattened once; glow / shadow / motion blur / layer Blur / track matte in all 3 modes; Normal (fast + multipass), unsupported modes and the GPU pattern path byte-identical to the pre-batch renderer (`281e8b3` bundled side by side), also through the top-level `renderFrame`; lazy build; frame-mix split; the real Inspector dropdown, undo, hint, and the agent action incl. enum rejection.
- **Deferred.** Darken / lighten (no exact blend-state form at partial alpha) and the destination-dependent modes stay on B11c-gpu. The GPU generative-pattern path keeps its own (older) blend variants: a pattern with a blend mode AND an effect / matte still isolates through that path as before. Blend mode on adjustment layers stays ignored. A layer's glow / drop shadow are not blended with the layer (they composite Normal / additive as before).


## B91 - Impact finishing effects ✅ (browser; headless-GPU verified, in-app eyeball owed)
- **Delivers:**
  - **Effect stack directly on VIDEO layers** (`effects` + basic `filters` on `VideoLayer`; stop zeroing them in the renderer's video path; the effect-stack store actions and the Filters panel accept video) so footage takes grade / sharpen / key / warp without a precomp wrap. `agent.applyLayerEffects` then applies to video directly.
  - **Shockwave** warp effect (new frozen id): centre X / Y, radius, ring width, amplitude (push outward), chromatic split inside the ring, edge softness, optional brightness lift on the ring front. Works on any effect-stack layer including adjustment layers (comp-space centre there); every param keyframeable via the existing `effect.<type>.<i>` paths.
  - **Halation** spatial effect: highlight threshold, radius, red-orange tint (default near #FF4A1A), amount: the film bleed around highlights.
  - **Upscale / sharpen for low-res footage:** a reconstruction resample (Catmull-Rom bicubic or Lanczos-2 instead of bilinear when the layer is magnified) plus contrast-adaptive sharpening (CAS-style), so 480p footage scaled ~2.3x reads clean. A per-layer `sampling` setting is fine if cleaner than an effect.
  - **Spin (rotational) blur** variant of `layer.blur` (today radial and zoom are the same look), and keyframeable `blur.centerX` / `blur.centerY`.
  - **Keyframeable basic filters** (`filters.exposure` / `brightness` / `contrast` / `saturation` / `gamma`) on image / video / adjustment layers (flash frames, exposure punches).
  - **Grain v2:** grain size + colour amount on the existing film grain (id and defaults stay backward compatible).
  - **Custom-colour split-tone grade** (new frozen id; the existing `splitToning` / `duotone` / `gradientMap` have hard-wired colours): shadow RGB, highlight RGB, balance (pivot), amount (7 params), luminance-preserving, so a palette grade (e.g. navy #14171F shadows, amber #FFB800 highlights) works on footage and adjustment layers; keyframeable like every effect param.
  - Fix: `setLayerEffectParam` without `defaults` fills missing params with registry defaults instead of 0; bulge registry `paramCount` matches its 4 params.
  - Filters panel entries, agent entries, docs.
- **Depends on:** nothing (B47 / B50 keyframe paths exist).
- **Perf weight:** medium (additive switch cases; prove video WITHOUT effects is byte-identical).
- **Verification:** gates + pure CPU twins for shockwave displacement / halation / resample kernels (`verify:impact-effects`) + `gpu:impact-effects` (each effect changes pixels the way its twin predicts; a keyed shockwave radius moves the ring between two frames; video without effects byte-identical).

**Delivered (Dec 2026):**
- **Video effect stack.** `VideoLayer.effects` + `filters` (partial, like an adjustment's); resolved into `ResolvedVideo.effects` / `filters` only when present (B50 keyed params, the master switch honoured; the frame-mix overlay carries them), so footage without effects resolves and draws exactly as before. The renderer's video packer writes the filters + effect slots + effect time when present. The effect-stack store actions (`hasEffectStack`), the Filters tab (Inspector) and `agent.applyLayerEffects` (`layerEffectsRoute('video')` = direct) accept video; `agent.liquidDrip` still wraps a video in a comp-sized precomp so drips can leave the clip's box. Video filters persist (validation).
- **New effects** (CPU twins + WGSL side by side in `core/effects/impactEffects.ts`, inlined into the image / video / adjustment shader): shockwave 316 (spatial; [amplitude, centreX, centreY, radius, width, chroma, lift], smooth `(1 - x^2)^2` ring profile, aspect-correct circle, premultiplied-aware lift), halation 317 (spatial; 32-tap golden-angle disc with gaussian falloff over highlights above a threshold, tinted, added), upscale 318 (spatial; exact `textureLoad` 6x6 window, CAS-style per-channel sharpen of each source texel, then 4x4 Catmull-Rom or Lanczos-2, filtered premultiplied), splitToneCustom 166 (colour; luminance-preserving gradient map through the two colours). Film grain v2: [amount, size, colour]; size 0 + colour 0 runs the original WGSL line (every old 1-param grain unchanged). New agent helper `agent.shockwave` (one undo step: the effect + keyed radius from -width to radius, amplitude / lift fading; comp-px centre converted to the layer's texture UV at startFrame for non-adjustment layers).
- **Spin blur.** `BlurType` `'spin'` (blur shader entry `fs_spin`, 65 taps along the arc around the centre, strength = arc degrees; mode 4 in `blurFxPack`), Inspector Blur > Spin (Arc + centre sliders), catalog wire filter `spinBlur`. `blur.centerX` / `blur.centerY` keyframable (`animProps.blurCenterX` / `Y`).
- **Keyframable basic filters.** `animProps.filterBrightness / Contrast / Saturation / Exposure / Gamma` (friendly paths `filters.*`) on image, video and adjustment layers via `resolveAnimFilters` (returns the static filters object itself when unkeyed); listed in the agent manifest's animatable paths.
- **Fixes.** `setLayerEffectParam` fills a new effect (and any missing param) from the registry defaults instead of 0; bulge `paramCount` 4 (+ metadata), film grain `paramCount` 3; the stylize / deform presets padded to the new counts with the identity values (render unchanged). The B90 review's note (b): the blend-modes feature note now says glyph stamps are flattened and blend once.
- **UI.** Catalog entries Shockwave (Distortion), Halation (Glow & Lighting), Upscale (Sharpen), Split Tone (custom colours) (Color Stylization), Spin Blur (Blur); the Filters tab on video layers; Applied Effects gets a per-effect parameter editor (sliders, colour pickers for RGB triples) driven by new optional `EffectDef.params` metadata.
- **Agent / docs.** Feature `effects.impact-finishing`, action `agent.shockwave`, updated effect-action descriptions, `docs/IMPACT-TOOLKIT.md` B91 section, `mcp/AUTHORING.md` section 8 pointer, recipe `mcp/recipes/shockwave-hit.json` (adjustment layer: shockwave from the hit point + keyed exposure punch).
- **Verification.** `verify:impact-effects` (25 checks) + `gpu:impact-effects` (34 checks, local headless WebGPU: every new effect == its twin within 1/255 on images, video and adjustment layers; keyed shockwave radius moves the ring; grain v2 statistics + frame purity; spin vs radial behaviour + keyed centre; keyed exposure; footage without effects, existing effects incl. 1-param grain / bulge, gaussian / radial blur and an adjustment layer byte-identical to the pinned pre-batch renderer `36da129`; the real Filters tab on a video, the param editor, `agent.shockwave`, the defaults fix).
- **Deviations / limits.** A slot holds 7 floats: the shockwave's edge softness is built into the profile (no separate knob) and the split tone has no separate balance (the crossover sits between the two colours' lumas, at least 0.2 wide). Upscale is an effect (not a per-layer `sampling` setting): it persists, keyframes and goes through the agent like every effect. Shockwave / halation / upscale re-read the texture, so they replace an earlier spatial effect's result in the same stack (like RGB split). Centre / radius live in texture space (a container-rotated video follows the coded frame's axes).

## B92 - Impact Shake ✅
- **Delivers:** an **Impact Shake** keyframe assistant: a decaying shake baked to ordinary keyframes (so it gets motion blur, unlike an expression) on position (independent X / Y seeded noise, frame-pure), rotation and an optional scale punch, with a directional recoil bias (e.g. a kick right-to-left on the first frames), amplitude, frequency, decay half-life, duration and start frame; additive on top of existing keys; works on any layer including precomp, camera null and camera; light / medium / heavy presets. UI in AnimatePanel, an agent action, an `impact-shake` recipe, docs.
- **Depends on:** nothing.
- **Perf weight:** light.
- **Verification:** gates + `verify:impact-shake` (decay envelope, determinism, bias direction, additive over existing keys, settles exactly to rest).

**Delivered (Dec 2026):**
- **Engine.** `src/core/impactShake.ts` (pure, seeded `mulberry32`, frame-pure): `resolveImpactShake` (presets light / medium / heavy in seconds and fractions of the comp's shorter side, explicit options override, `strength` multiplies the amounts, clamps: frequency <= fps / 2, length >= 2, half-life >= 0.5), `impactShakeAt` (recoil kick `recoil x 2^(-t / 0.75 hl)` in `direction` + alternating-peak X / Y / rotation noise (each lattice point a peak of alternating sign and seeded size 0.45..1, eased between, own phase per axis) `x 2^(-t / hl)` + scale punch `2^(-t / 0.6 hl)`, all times a taper that is 1 until 55% and smoothsteps to exactly 0 at the end), `bakeAdditive` (one linear key per frame across [hit - 1, hit + length], base curve + offset; widened to the enclosing keys where the window cuts a segment that cannot be split exactly (bezier, named ease, spring, spatial tangents), linear / hold segments split exactly; boundary keys keep their outer sides; a first / last key's unused outward tangent is dropped and a lone key's "default before it" is kept with a hold key), `applyImpactShakeToLayer` (position / rotation / scale; a camera pans the other way so the picture kicks in `direction`: the eye and, on a two-node camera, the point of interest move by `-offset x |eye z| / zoom` (`cameraShakeGain`, so a comp-plane card moves by exactly the offset), the scale punch drives `camera.zoom`, and no rotation rattle is keyed on a camera (it has no roll; reported in `notes`); audio / adjustment skipped).
- **Shared evaluator.** The keyframed part of `interpolation.ts:evaluateProperty` moved verbatim into the pure leaf `src/core/keyframeEval.ts:evaluateKeyframed` (the expression still applies on top in `interpolation.ts`), so the bake adds onto the exact curve the renderer draws and the harness bundles it.
- **Store / UI / agent.** Undoable `editor.applyImpactShake(layerIds, options)` (empty = selection; locked layers skipped; one undo step; returns what it keyed, what it skipped and a note when a motion path overrides position). Inspector > Animate > **Impact Shake** section (preset, strength, kick direction with an arrow, length, seed dice, "Apply at frame N" = playhead), also in the camera panel (cameras have no Animate tab). Agent action `editor.applyImpactShake` + feature `keyframes.impact-shake`, recipe `mcp/recipes/impact-shake.json` (motion blur on + shake), `docs/IMPACT-TOOLKIT.md` B92 section, `mcp/AUTHORING.md` section 8 pointer.
- **Verification.** `verify:impact-shake` 31 checks (incl. comp-plane points projected through `core/camera3d.ts` for two-node / dollying / one-node / angled cameras). No renderer change (keys render through the existing transform / motion-blur path); `gpu:parent-blur` 8/8 re-run as a regression for the evaluator move.
- **Review fixes (2026-12-09).** The first review found the camera case broken and untested: (1) on a two-node camera (the app's default) only the eye moved, so it orbited the fixed point of interest and the picture did not kick: the point of interest now pans with the eye, scaled by `|eye z| / zoom` so a comp-plane card moves by exactly the offset at any dolly distance; (2) the camera rotation channel was a no-op (the camera has no roll): it is no longer keyed and `notes` says so; (3) the harness now projects comp-plane points through the real camera math for two-node / one-node / dollying / angled cameras, and the docs say what really happens (only 3D layers see the camera); (4) a lone key exactly on the rest frame changed the curve before the window (`<` -> `<=` in the lone-key guard), now covered. A camera with a smooth spatial path gets a note (the shake rides its straight keyframe curve).
- **Decisions.** `startFrame` = the hit frame (displaced on it, rest key the frame before); default kick direction 180 (right to left, the brief's example); several layers in one call share the seed (one rigid hit); re-applying adds on top of the previous shake (undo to re-roll).

## B93 - Audio toolkit ✅
- **Delivers:**
  - **SFX synth** (pure DSP, seeded `mulberry32`, no WebAudio needed to generate): sub boom (pitch-swept sine + click, exponential decay), riser (noise + rising tone, length param), whoosh (band-passed noise sweep with a stereo pan direction param), reverse tail (a reverb-like tail reversed so it swells INTO a hit, optionally derived from a source clip's audio), impact transient (noise burst), room tone (shaped noise). Output -> WAV -> an audio asset in the project, persisted like imported audio. UI: "Generate Sound" in the media pool / audio menu with presets, params and preview; agent action returning the assetId (+ MCP passthrough).
  - **Extract an audio segment from a video asset as its own audio asset** (today "Extract Audio" makes an audio layer pointing at the video asset and silently no-ops until lazy metadata exists).
  - **Video-audio sync fixes:** preview + export read `startOffset` in different units from the picture and ignore `timeRemap` / `reversed` / `freezeSourceFrame` / speed; make video audio follow the picture's source time (at least speed, reverse and freeze; remap as piecewise-rate or muted with a clear warning if not feasible).
  - **Per-layer gain** for video-embedded audio (today fixed 1.0) and a **true lookahead brickwall limiter** on the export master (ceiling param, default -1 dBFS, ~5 ms lookahead) applied to the rendered mix (replacing or after the DynamicsCompressor), the same limiter in preview for parity.
  - Docs + agent entries; an `impact-sound` recipe (boom + reverse tail + whoosh placed around a hit frame) if natural.
- **Depends on:** nothing.
- **Perf weight:** medium.
- **Verification:** gates + `verify:sfx-synth` (determinism, lengths, envelope shapes, pan direction, reverse tail ramps up) + `verify:limiter` (never exceeds the ceiling, lookahead catches a single-sample transient, transparent below threshold) + a browser export check that a placed transient lands on the requested frame (within 1 ms) and a sped-up video's audio stays in sync.

**Delivered (Dec 2026):**
- **SFX synth.** `src/core/audio/sfxSynth.ts` (pure, seeded `mulberry32`, no WebAudio): boom (pitch-swept sine + click + drive, exponential decay), riser (rising tone + rising high-passed noise, swells into its end), whoosh (band-passed noise sweep, stereo travel centred on its peak, `pan` -1..1), reverseTail (a Freeverb tail of a synthetic hit or of a clip's own sound, trimmed of pre-delay and reversed so it swells INTO the hit), impact (noise burst + thump), roomTone (pink / brown noise at an RMS level with a slow drift); 3 presets each, every knob overridable and clamped. Each sound has a hit point (start / end / peak); `alignHitToFrame` pads the start so the hit sits on a frame boundary, `placementForHit` gives the clip's inPoint (or a startOffset near frame 0). `engine/audio/audioAssets.ts` writes a 48 kHz stereo 16-bit WAV and imports it as an ordinary audio asset (persisted like an imported file).
- **Extract audio as an asset.** `renderClipAudioAsset` (what a video clip plays: speed / reverse / remap applied, the export's own render) and `extractAudioSegmentAsset` (a source-seconds range of any asset). The clip menu's Extract Audio now renders + places the audio over the clip + mutes the clip (one undo step via `editor.placeAudioClip { fromVideoLayerId }`); the asset menu's Extract Audio makes the asset and places it at the playhead (before: `addAudioFromAsset(videoAssetId)`, a layer pointing at the video asset that no-oped until lazy metadata existed).
- **Video audio follows the picture.** `src/core/audio/videoAudio.ts`: `videoAudioPlan` builds piecewise-linear comp -> source segments from the picture's own `linearSourceSeconds` (startOffset in comp frames x speed) / reverse / freeze / Time Remap (sampled per comp frame with the real evaluator, collinear frames merged). Modes: native (forward constant speed 0.25..4: the export's AudioBufferSourceNode / the preview's hidden `<video>` at that rate from the picture's source time, `preservesPitch = false` so preview pitch = export pitch), rendered (reverse / remap / extreme speed: `renderPlanAudio` resamples the source along the segments, Catmull-Rom, 3 ms fades around cuts and freezes, a piece over 8x = cut, under 1/64x = freeze), silent (frozen clip). Export mixer and preview engine both use it; the export now schedules every clip with the shared `computeSourceSchedule` (a clip starting before frame 0 starts at 0 advanced into its buffer instead of from its own start). Preview: rendered clips are built once per plan from the decoded source (LRU 8) and scheduled like audio layers; a changed plan restarts the source.
- **Per-clip gain.** `VideoLayer.video.volume?: AnimatableProperty` (linear 0..2, absent = unity, validated on load); export applies it (per-frame ramps like audio layers), preview applies it to the `<video>` gain (`videoAudioPlayer.setGain`, smoothed) or the rendered source's gain node. New undoable `editor.setClipVolume` (audio + video); `"video.volume"` becomes keyframable on first key (`ensureKeyframeProperty`); Inspector video > Volume with stopwatch; a timeline Audio > Volume lane once it exists.
- **Master limiter.** `src/core/audio/limiter.ts`: stereo-linked lookahead brickwall (sliding-window minimum over 5 ms, release 80 ms, then a box filter of the lookahead length so the gain is already down when the peak arrives; output delayed by D - 1 samples; float32-safe clamp), `limitChannels` offline (time-aligned). Export: replaces the DynamicsCompressor (which applied automatic make-up gain) and runs over the rendered mix. Preview: `engine/audio/limiterNode.ts` ships the SAME function to an AudioWorklet as a Blob module (`Function.prototype.toString`, no bundler-specific worklet import), spliced between the master gain and the analyser / output once it loads (unlimited with a warning if AudioWorklet is missing). Composition `settings.masterLimiter { enabled?, ceilingDb? }` (absent = on at -1 dBFS), undoable `editor.setMasterLimiter`, Toolbar composition settings > Limiter + Ceiling.
- **UI / agent / docs.** Media Pool > Audio > **Generate Sound** modal (sound, preset, per-kind knobs, seed dice, Preview, Generate, "Place with its hit on frame N"; also in the pool's context menu). Agent: `agent.generateSound` (optional `hitFrame` placement, reverse tail from `sourceLayerId` + `sourceFrame` or an asset range), `agent.extractAudio`, `editor.placeAudioClip`, `editor.setClipVolume`, `editor.setMasterLimiter`; feature `audio.toolkit` (new area `audio`); recipe `mcp/recipes/impact-sound.json` (reverse swell into the hit + boom + crack + whoosh before it); `docs/IMPACT-TOOLKIT.md` B93 section, `mcp/AUTHORING.md` section 8 pointer.
- **Found + fixed.** `validation.ts:ensureSettings` dropped `minimumDurationFrames`, `shutterAngle`, `shutterPhase` and `motionBlurSamples` on every load (now preserved, with the new `masterLimiter`).
- **Verification.** `verify:sfx-synth` 13, `verify:limiter` 8 (incl. the function rebuilt from its own source text, also minified), `verify:video-audio` 10 (audio source time inside the source frame the real `resolveFrame` draws, every frame, for constant speeds / trims / fps mismatch / reverse / freeze / remap; rendered clicks within one sample; save / load). `gpu:audio` 11 (local, Chrome + ffmpeg, real app + exporter): preview AudioWorklet == export limiter sample for sample and spliced into the live graph; a generated impact placed on frame 45 lands at 1500.04 ms in the exported MP4; a reverse tail ends on frame 90; two stacked 0 dBFS impacts export at -1.02 dBFS; a clip trimmed to 0.5 s at 2x on frame 15 exports every burst on the picture's time within 1 ms, reversed too; Extract Audio keeps them on time with the clip muted; the recipe places its four sounds. Regression `gpu:mcp` 17/17. The production bundle's shipped limiter source was rebuilt standalone and checked.
- **Limits / deferred.** Speed resamples (pitch follows speed); no pitch-preserving stretch. Two simultaneous clips of the same video asset share one `<video>` in the preview (rendered clips do not). A rendered clip's first preview play waits for the source decode. The ceiling is a sample peak (AAC adds a fraction of a dB). Precomp audio still not mixed (EX3b). Not machine-verified: the Generate Sound modal's Tailwind layout and LISTENING to the live preview (the `<video>` sync at speed, rendered clips, the worklet in a running AudioContext): an in-app listen is owed.

## B94 - Scene3D layer foundation ✅
- **Delivers:** a first-class `scene3d` layer type wired through EVERY touch-point (`Layer` / `ResolvedLayer` / `TrackType`, factory, `resolveFrame`, the `validateLayer` case (unknown types are silently stripped on load), `schema/enums.ts`, store `addScene3DLayer`, menus, toolbar, track / clip colours, selection bounds, agent). Scene schema (plain strict TS): nodes with a parent hierarchy; transform channels as `AnimatableProperty` numbers (position xyz, rotation xyz, scale); a mesh source (primitive box / cylinder / capsule / sphere / cone / plane / extruded polygon; kit generators come in B96); a material (base colour, optional procedural pattern check / plaid / stripe, shading amount, emissive colour + intensity, opacity); lights (ambient, key directional, rim, point; intensities keyframeable); a camera (orbit target xyz, distance, azimuth, elevation, roll, fov; all keyframeable) and a **scene time** curve (seconds, default identity) so slow motion and speed ramps apply to everything time-driven inside the scene. Pure + harnessed: mesh builders (normals, flat-shading vertex split), scene evaluation -> world matrices + draw list, camera matrices with a tight near / far (reuse `core/mat4.ts`, add inverse / transpose); document y-up authoring vs comp y-down. The renderer SKIPS the type in this batch (no regression); B95 draws it. Minimal Inspector (camera, scene time, node list) and docs.
- **Depends on:** nothing.
- **Perf weight:** heavy (cache mesh builds by config hash).
- **Verification:** gates + `verify:scene3d-core` (mesh validity: closed meshes, consistent winding, normals; hierarchy; camera matrices; scene time; frame purity; save / load + `.ffx` round-trip).
- **Built (2026-12-09):** `src/core/scene3d/` (types, meshes, camera, evaluate, shading, edit, sanitize) + `mat4` invert / transpose / normalMatrix / det3; `Scene3DLayer` in `Layer` / `TrackType` / `ResolvedLayer.layerType` (+ `scene3d` payload), `createScene3DLayer`, the `resolveFrame` branch, the `validateLayer` case, `schema/enums.ts` (also adds the missing `beam`), store `addScene3DLayer` / `addScene3DNode` / `updateScene3DNode` / `removeScene3DNode` / `addScene3DLight` / `updateScene3DLight` / `removeScene3DLight` / `setScene3DCamera` / `setScene3DSpeed` (one undo step each), id-form keyframe paths, New 3D Scene in both context menus + the canvas toolbar (Pro 3D gate like the camera), teal clip + track icon, selection bounds, Inspector > 3D Scene tab, agent actions + feature `scene3d.layer` (status partial until B95), `docs/IMPACT-TOOLKIT.md` + `mcp/AUTHORING.md`. Renderer: one explicit `continue` (the type already fell through the draw-less skip); checked in the real app over the MCP that a frame with a scene layer is byte-identical to one without, and that `export_project` -> `import_project` returns the identical scene. Decisions: camera + time-curve keys are COMP frames, node / light / material keys SCENE frames (identity = seconds since the in-point, like a precomp; `shiftLayerKeyframes` leaves them alone); a rim light is a view-grazing term weighted by its direction; patterns live in object space with a 0.25-cell phase; planes single-sided; no recipe yet (nothing renders until B95: the first `scene3d-*` recipe lands with B95 / B96). For B95: `shading.ts` is the CPU twin to match; draw items carry `mvp`, `normalMatrix`, `mirrored` (flip the front face) and transparent items already sorted back to front; meshes are cached objects (key = `mesh.key`) to upload once per device.

## B95 - Scene3D GPU render ✅ (browser; headless-GPU verified, in-app eyeball owed)
- **Delivers:** draw `scene3d` for real: its own render pass per layer (own encoder + submit like `tryFlowWarp`; not through `renderFrameUnsafe` recursion), pooled colour + `depth24plus` (+ 4x MSAA) textures pruned with a `retainOnly`, cleared transparent, its OWN uniform / vertex / index buffers (shared buffers written before a nested submit get clobbered), lambert key + fill + rim + ambient, flat shading for low-poly, emissive, procedural patterns, premultiplied output composited correctly (no dark fringes) through the image bucket so masks, track mattes, layer motion blur, blur / glow, the effect stack and B90 blend modes apply. Pipelines built per device (the export renderer has its own device); compile guarded with `pushErrorScope` so a WGSL error disables only scene3d. Export parity.
- **Depends on:** B94, B90.
- **Perf weight:** heavy.
- **Verification:** gates + `gpu:scene3d` (depth occlusion order, faces toward the key light brighter, transparent background alpha 0 around the mesh, no dark fringe at premultiplied edges, a camera orbit moves pixels as the matrices predict, export renderer gives identical pixels, frames without scene3d byte-identical).

**Delivered (Dec 2026):**
- **Mesh pass.** `src/engine/scene3dRenderer.ts` (`Scene3DRenderer`, one per `WebGPURenderer`, state per device): `renderFrameUnsafe` gained a scene pre-pass after the precomp pre-pass (at every depth, so scenes inside precomps draw) that renders each resolved scene into a pooled per-layer texture with its OWN encoder + submit and its own scene / item uniform buffers (256-byte dynamic-offset slots), per-mesh vertex / index buffers (uploaded once per device, LRU 256) and a shared depth24plus + 4x MSAA scratch per size (resolved into the layer texture, freed when a frame no longer uses that size; layer textures freed by `retainOnly` once per top-level frame over every scene id in the frame tree). Four pipelines per device (opaque / transparent x ccw / cw front face for mirrored items), back faces culled, opaque with depth write then transparent (already sorted back to front) without, premultiplied "over" blend; built once in a validation error scope, so a WGSL / pipeline failure only disables scene3d on that device. WGSL = `shading.ts` (patterns in object space with the 0.25 phase, lights branch-free over 8 fixed slots), output premultiplied and clamped.
- **Composite.** The layer goes into the IMAGE bucket like a precomp (`srcPremultiplied`): transform / opacity / masks / track matte (either side) / B90 blend modes / Glow / Blur / shadow / layer motion blur / the effect stack apply with no scene-specific compositor code. New `Scene3DLayer.filters` (partial, like a video's) + the effect stack resolved into `ResolvedScene3D.effects` / `filters` (the video resolver reused); `filters.*` keyframable (animProps FILTER / FX layer lists), persisted (validation). Scene layers join `hasEffectStack`, `layerEffectsRoute` (direct), `BLENDABLE_LAYER_TYPES`; Inspector shows Filters / Effects / Masks + the Blend dropdown on them.
- **Pure + twins.** `src/core/scene3d/gpuPack.ts` (the uniform layout) and `src/core/scene3d/raycast.ts` (CPU raster twin: pixel rays, back-face culling incl. mirrored items, depth, transparency only in front of the opaque hit in draw order, near / far clip, premultiplied shading.ts output). `verify:scene3d-render` 17 checks (incl. parsing the real WGSL structs against the packer offsets). `verify:scene3d-core` now asserts the renderer DRAWS the type (was: skips).
- **Agent / docs.** Feature `scene3d.layer` status browser-gated (was partial: not drawn), notes + `editor.setBlendMode` / `agent.applyLayerEffects` descriptions list scene layers; recipe `mcp/recipes/scene3d-turntable.json`; `docs/IMPACT-TOOLKIT.md` B95 section; `mcp/AUTHORING.md` pointer.
- **Verification.** `gpu:scene3d` 39/39 after the review fixes (36 at build; +3: masks through `editor.addMask` / `addPathMask`, corner pin through `editor.setCornerPin` == the inverse homography, the Inspector's Add mask button) (local headless WebGPU; see IMPACT-TOOLKIT "Proof": twin max 2.25/255, p99 at most 0.65/255; byte-identical vs pinned `ce50b56` without scenes; second-device + scrub byte-identical; bucket features). Regression `gpu:blend` 62/62.
- **Deviations / limits.** No motion blur from motion INSIDE the scene (layer motion blur only: sub-frame scene renders would multiply the pass cost; candidate for B96 / a follow-up). No shadows / textures. Render size = comp size. The harness found a headless Chrome quirk (a second `getCompilationInfo` on one module never resolves) and that a fresh device's first frame waits ~16 s for the MAIN renderer's pipeline compiles on this machine (scene3d's own 4 pipelines ~0.1 s); both noted in CLAUDE.md.

## B96 - Scene3D content kit ✅ (headless-GPU verified, in-app eyeball owed)
- **Delivers (pure generators + presets, drawn by B95):**
  - **Low-poly humanoid** generator: parametric proportions, a joint rig (pelvis / spine / neck / head, shoulders / elbows / wrists, hips / knees / ankles) posed by keyframeable joint angles; clothing materials (plaid shirt via a procedural check pattern, dark vest, jeans with lighter rip patches, two-tone boots, ear-protection cups + band); a "Shooter, side-on, aiming" pose preset.
  - **Stylized rifle** silhouette mesh (low detail on purpose: stock, receiver, magazine, barrel, sight) attachable to the hands.
  - **Brass casings:** deterministic analytic physics (no Rapier): ejection velocity cone + spin, gravity, ground-plane bounces with restitution + friction, settle; driven by scene time so slow motion works; emitted at keyframed trigger times.
  - **Extruded 3D text:** `text/outlineText.ts` contours -> earcut caps + side walls (+ optional chamfer), cached outside resolve (font loading is async) keyed by text + font + depth; works with the bundled condensed faces (Bebas Neue, Oswald).
  - **Debris / dust:** instanced small rocks + soft dust billboards bursting from a point on the ground plane (seeded, scene-time driven); **muzzle flash:** emissive star / cone mesh + a point-light pulse.
  - Scene templates (presets), Inspector controls for pose and emitters, agent actions, a `scene3d-*` recipe, docs.
- **Depends on:** B94, B95.
- **Perf weight:** heavy (cap instance counts; cache meshes).
- **Verification:** gates + `verify:scene3d-kit` (rig forward-kinematics, casing bounces decay and never go below ground, determinism, scene-time scaling, text mesh watertight with holes in O / A / R, instance caps) + `gpu:scene3d-kit` (character + rifle + casings + text render with pixel sanity checks).

**Delivered (Dec 2026):**
- **Humanoid + pose rig** (`src/core/scene3d/kit/humanoid.ts`): one call builds a jointed low-poly range shooter as ordinary nodes (17 empty joint nodes `<rigId>-<joint>` carrying flat-shaded capsules / boxes / spheres): plaid shirt (procedural plaid), dark vest over a plaid front strip, jeans with lighter rip patches, two-tone boots, ear-protection cups + band, parametric height / build / head size / colours. Pose presets solved per character: rest, stand, `aim` (bladed side-on stance, feet grounded by a knee bisection, rifle butt in the right shoulder pocket aimed along the character's front, both arms by 3D two-bone IK (`rig3d.ts`, the B25 analytic solver in the plane of the chain + pole) onto the grip and the handguard, head on the stock) and `recoil` (muzzle +7 degrees, butt back, lean). Joint maps for custom angles; static or keyed at a scene frame (short-way unwrap, any setKeyframes ease).
- **Rifle** (`rifle.ts`): extruded stock / grip / magazine profiles, receiver, handguard, barrel, brake, scope or iron sights; socket nodes grip / support / butt / muzzle / port; `attachTo` = a natural pistol-grip hold in the right wrist (the same transform the pose solver uses, so the IK always lands on it); adds its flash + casings emitters.
- **Emitters** (`emitters.ts`, `Scene3D.emitters`): casings (ballistic hops with restitution + friction in closed form, tumble eased flat at rest), debris (three seeded rock meshes + camera-facing soft dust with drag / growth / fade), flash (emissive cone + radiating spike cones + point-light pulse); triggers in SCENE frames, evaluated from each trigger at the scene clock (slow motion, freezes, reverse and any scrub order give the same frame), seeded by mulberry32 of (seed, trigger frame, piece); the socket's world transform AT the trigger places each shot. Caps: 16 emitters, 64 triggers, 512 pieces per frame.
- **Extruded 3D text** (`text3d.ts` + `text3d` mesh kind): `src/text/outlineText.ts` glyph contours flattened and grouped into islands + counters (even-odd nesting), BAKED into the mesh source (resolve / export never wait for a font); per-glyph validated 45-degree chamfer on both caps (halved until the inset is a clean polygon). Also a `rock` mesh kind (seeded jittered icosphere).
- **Render.** Emitted pieces are plain draw items over shared cached unit meshes (one draw each through the B95 pass). The one WGSL change: a soft radial alpha fade (`ResolvedScene3DMaterial.soft`, item floats 62 / 63, CPU twin `shading.ts softFade`) that multiplies by exactly 1 for every other item; transparency is `isScene3DTransparent` (opacity < 1 or soft) in evaluate, renderer and twin. B95 scenes are byte-identical to the pinned pre-batch renderer + mesh pass.
- **Templates / UI / agent / docs.** `editor.addScene3DLayer { preset: "shooter" | "impact" }`; Inspector > 3D Scene > Kit (+ Humanoid / + Rifle / + Emitter / + Text with font, pose buttons with "Key at playhead", "Shot at playhead", per-emitter params + Fire at playhead + trigger chips, 3D text edit; "+ Rock" in the node list); agent actions `editor.addScene3DHumanoid`, `addScene3DRifle`, `setScene3DPose`, `addScene3DEmitter`, `updateScene3DEmitter`, `removeScene3DEmitter`, `addScene3DTriggers`, `addScene3DText`, `updateScene3DText` + feature `scene3d.kit`; recipe `mcp/recipes/scene3d-shooter.json`; `docs/IMPACT-TOOLKIT.md` B96 section; `mcp/AUTHORING.md` pointer; sanitizer + `.ffx` round trip for emitters and baked text.
- **Verification.** `verify:scene3d-kit` 25 checks; `gpu:scene3d-kit` 23 checks (local headless WebGPU: twins worst 1.79/255, p99 at most 1.43/255 over the shooter, a shot, casings in flight, an impact, baked 3D text and soft dust; flash / casing / text-hole / slow-motion pixel semantics; second-device + scrub byte-identical; byte-identical vs `d32e4b0` without kit pieces; Inspector Kit panel + agent actions). Regression `gpu:scene3d`, `verify:scene3d-core` 26, `verify:scene3d-render` 17.
- **Limits / deferred.** Pieces touch the ground at their centre (settled casings lie exactly flat), no piece-to-mesh collision, no shadows, no motion blur from motion inside the scene (B95), flash light dropped at 8 lights, text needs a bundled font, "instanced" = shared meshes + one draw per piece (no GPU instancing pipeline; 484 pieces ~25 ms per frame at 320 x 240 headless).

## B97 - Video matting (person silhouette) ✅ (browser; headless-GPU verified, in-app eyeball owed)
- **Delivers:** "Create silhouette matte" for a video layer (supersedes B79): per-frame foreground (person) segmentation over a frame range with the existing ML runtimes (judge quality on the founder clip locally), temporal smoothing against flicker, edge refine / feather / choke, baked into a **luma matte video asset** (encoded with the existing WebCodecs path) that persists in the project and the `.ffx`. One click adds it as a matte layer with matching timing (including the source layer's time remap / clip timing) and sets the track matte; the matte asset is also usable as a plain layer (glow outlines, ghost echoes, a portal shape). Progress + cancel UI, a clear error when the model cannot load, agent action, docs (model id + license).
- **Depends on:** nothing.
- **Perf weight:** heavy (inference in a worker / on the GPU; a bake, not live).
- **Verification:** gates + `verify:matte-bake` (smoothing / refine / encode plan) + a browser harness on a SYNTHETIC clip (moving shape over a busy background, IoU threshold) + a local-only run on the founder clip with IoU / visual notes in the log (commit no outputs).

**Delivered (Dec 2026):**
- **Pure core** (`src/core/matte/silhouetteMatte.ts`):
  - the bake plan (sizes, encode settings, the 1800-frame cap);
  - the model input builder (nearest neighbour on upscale, box on downscale) and the output readings;
  - motion-guarded temporal smoothing;
  - a fast colour guided filter (solved on the mask grid, applied with the full-size footage);
  - levels, choke / spread (core/keying chokeMatte) and feather;
  - limited-range I420 packing (Y = 16 + 219 x matte, so the matte decodes to exact 0 / 255 grey);
  - `toMatteLayer`.
- **Frame alignment.** The matte asset is FRAME-ALIGNED with the source asset: matte frame i = source frame i, black
  before the range, one closing black frame after it. So the matte layer copies the clip's timing verbatim (in /
  out, trim, speed, reverse, freeze, Time Remap, source fps / duration / size) and resolves to the same frame index
  at every comp frame. A shifted copy could land one frame off through float rounding.
- **Browser** (`src/engine/matte/`):
  - `matteWorker.ts`: transformers.js, WebGPU fp16 when shader-f16 is available, else WASM.
  - `segmenterClient.ts`: a model that fails to RUN on WebGPU is retried on WASM in a fresh worker.
  - `matteBake.ts`, two passes:
    - Segment: the export reader decodes each frame and draws it upright (container rotation applied) before the
      worker segments it.
    - Refine + encode: VideoEncoder + mp4-muxer, then `importVideo`. A failed hardware encode retries in software
      without segmenting again.
  - `silhouetteMatteJob.ts`: the clip's source range comes from the real resolver (new
    `interpolation.videoLayerSourceFrame`).
- **Store.** `editor.addSilhouetteMatteLayer`: the matte layer goes onto an absolute track directly above the clip
  (placeMatteAbove) and the clip gets a luma / lumaInv track matte, in one undo step.
- **UI.** The modal (`ui/panels/silhouette-matte/`) has model, range, refine sliders, result mode, progress, Cancel,
  errors, and an empty-frame report. It opens from Inspector > Video > Create silhouette matte and from the clip
  menu > Video > Create Silhouette Matte.
- **Agent.** `agent.createSilhouetteMatte`, `editor.addSilhouetteMatteLayer`, feature `masks.silhouette-matte`
  (browser-gated). The MCP gives long actions a 60-minute timeout (run_action, run_actions, recipe steps).
- **Docs.** Recipe `silhouette-cutout` (cutout or portal), a `docs/IMPACT-TOOLKIT.md` B97 section, a
  `mcp/AUTHORING.md` pointer.
- **Models.**
  - `person` = onnx-community/ormbg-ONNX (Apache-2.0, default). Its input is built by FlashFX: the shipped
    processor's bilinear upscale ghosts low-res footage, while a nearest upscale is clean.
  - `portrait` = Xenova/modnet (Apache-2.0).
  - BiRefNet lite (MIT) was evaluated and dropped: it needs more WebGPU storage buffers than a common device has,
    and on WASM it runs out of memory.
- **Verification.**
  - `verify:matte-bake` 15 checks: the plan, model input, boxMean, smoothing (flicker down, no ghost with the guard),
    the guided filter on a luma edge and an isoluminant colour edge, refine, I420, and the matte layer through the
    real `resolveFrame` at every comp frame of 8 timings.
  - `gpu:matte` 12 checks on a synthetic clip at 0.5x with the real model: IoU 0.99 at the right source frame vs 0.9
    at its neighbours, centroid within 0.55 px, composite 100% / 100%, layer + invert modes, one-step undo, `.ffx`
    byte-identical, export == render_frame 0.51 / 255, and the clear error on a dead model host.
  - Local founder run (nothing committed): frames 90-270 had no empty frames and a clean cutout with the rifle (soft
    barrel tip, a faint strap ghost); smoothing halves the edge flicker (12.1 vs 23.9 grey levels frame to frame,
    consecutive IoU 0.984 vs 0.968).
  - Speed on this machine's integrated RDNA 2 GPU: about 1.7 s per source frame (person), 0.8 s (portrait).
- **Limits / deferred.** The matte does not follow later edits of the clip (bake again). Thin parts are soft. 1800
  frames per bake. No GPU (WGSL) work: the matte composites through the existing track-matte path, so no pinned
  renderer comparison was needed.

## B98 - Optical-flow slow motion ✅ (browser; headless-GPU verified, in-app eyeball owed)
- **Delivers:** real frame interpolation: dense optical flow (pyramidal Lucas-Kanade or equivalent, forward + backward, occlusion-aware blend) over decoded frames (GPU compute or a worker), producing an **interpolated high-frame-rate asset for a source range** (e.g. 4x / 8x between source frames N..M), baked once and persisted. A video layer's time remap then samples real in-between frames (a `retimeInterp: 'flowBake'` mode, or automatic when a bake covers the range). `render_frame` and export identical. Whitelist time remap for agents (`agent.setTimeRemap(layerId, keys)` over `setVideoTimeRemap` + `setKeyframes`). Fix the stale "previews as Mix" tooltip; keep the live per-pixel warp as the fallback. Inspector video-section UI, agent action, docs.
- **Depends on:** nothing.
- **Perf weight:** heavy.
- **Verification:** gates + `verify:optical-flow` extended (synthetic translation / rotation: flow error < 0.5 px, interpolated mid-frame PSNR vs ground truth, occlusion handling) + a browser bake on a synthetic clip + a local founder-clip run (source frames ~165-180 slowed 5x) with notes.

**Delivered (Dec 2026):**
- **Pure flow core** (`src/core/flow/`, no model, deterministic, runs in workers and in node):
  - `denseFlow.ts`: pyramidal Lucas-Kanade with iterative warping (Gaussian window, Catmull-Rom warp, per-pixel
    residual check that reverts a level's update where it made things worse, off-image samples do not vote, 3x3
    median), forward + backward fields sharing the pyramids, two motion-boundary passes (PatchMatch-style
    neighbour-vector selection where vectors disagree), forward-backward consistency.
  - `frameInterp.ts`: occlusion masks from the consistency error, occluded pixels take the most similar visible
    neighbour's vector when decisive, soft splatting of the intermediate flow from both frames (trust only
    arbitrates collisions, so one-frame content is never a hole), outside-in hole fill, per-pixel blend that drops
    the frame the content is hidden in.
  - `flowBake.ts`: the bake plan (even size capped at 2048, flow grid per quality, frames = pairs x factor + 1,
    600 source / 6000 asset frame caps), bake-frame mapping, `flowBakeFrames` (source position -> bake frame with
    float slack; Frame Mix between bake frames), auto factor, sanitizer, BT.709 limited-range I420 packing.
- **Bake** (`src/engine/flow/`): a pool of up to 3 workers (`flowWorker.ts` returns frame A + the in-betweens as
  I420), `bakeFlowFrames.ts` decodes each source frame once with the export reader (upright, the shared
  `engine/video/uprightFrame.ts` now also used by the B97 bake), encodes H.264 at the source rate (software retry on
  an encoder failure), `importVideo`; `flowBakeJob.ts` derives the source span + auto factor from the clip's real
  timing (new `interpolation.videoLayerSourcePosition`).
- **Resolve.** `video.flowBake { assetId, startFrame, endFrame, factor, quality? }`: inside the range
  `resolveVideoLayer` returns the bake asset at the mapped frame (Frame Mix blends bake frames, its `:fb` overlay too);
  outside it the source path is unchanged. `videoLayerSourceFrame` (B97) ignores the bake; a matte copy drops it.
- **Fixes the bake needed.** The renderer's video texture cache compared frame indices only, so a layer moving
  between its source and its bake would keep a same-index frame of the other asset: records now carry the asset and
  every renderer upload / lookup passes it. The `.ffx` import remaps `flowBake.assetId`; deleting another clip no
  longer tears down a bake asset a surviving clip uses; Replace Source drops a bake of the old footage; validation
  persists the bake (sanitized).
- **Store / UI / agent.** `editor.setVideoFlowBake` (undoable attach / remove), `editor.setTimeRemapKeys` (whole
  curve, one undo step). Inspector > Video: the bake in use + Bake flow frames; clip menu > Video > Bake Flow Slow
  Motion; the modal (range, Auto / 2-16, Draft / Standard / High, progress, Cancel, Remove). The stale "currently
  previews as Mix" tooltip is fixed. Agent: `agent.setTimeRemap`, `agent.bakeFlowFrames` (60-minute MCP timeout),
  `editor.setVideoTimeRemap`, `editor.setVideoFlowBake`, feature `media.flow-slowmo`; recipe `flow-slowmo`; docs
  `docs/IMPACT-TOOLKIT.md` B98 section + `mcp/AUTHORING.md` pointer.
- **Verification.** `verify:optical-flow` 21 checks (EPE < 0.1 px on translations up to 9 px, ~0.03 px on a
  3-degree rotation; mid-frame 50-53 dB vs Frame Mix 17-28 dB; occlusion strips flagged, occlusion-aware blend
  +10 dB with true flows, +5.7 dB over Frame Mix with estimated flows in the occlusion band; plan / mapping / I420;
  the real `resolveFrame` + validation). `gpu:flow-bake` 11 checks (local headless WebGPU through the MCP: in-betweens
  within 0.2 px of the analytic position with a whole disc, exact source frames match 0.92 / 255, undo, `.ffx`
  byte-identical, export == render_frame 1.33 / 255). Local founder run: source 165-180 x5, 76 frames in 16-26 s,
  stepped vs baked frame-to-frame change 0-15 vs 0.7-3.8 grey levels, clean around the shot. No WGSL change (the
  texture-cache fix is bookkeeping; `gpu:clip-timing` re-run as a regression check).
- **Deferred / found.** The B6b live warp's WGSL samples along the wrong direction (CPU twin: 3-5 dB below the
  corrected sign; even corrected it loses to Frame Mix on smooth footage): kept as the quick unbaked preview,
  untouched here (a shader fix needs its own pixel harness). No layer separation, so thin occlusion strips at fast
  edges can smear. A bake does not extend itself when the clip is re-timed outside its source range.

## B99 - Point tracker ✅ (browser; headless-GPU verified, in-app eyeball owed)
- **Delivers:** the tracker (supersedes B27-track): track a point (optionally two, for scale / rotation) through a video layer's frames: pyramidal NCC / KLT with subpixel refinement, confidence and lost-track handling, forward / backward; bake to keyframes on a target layer (position with an offset; rotation / scale through `core/tracking/matchMove.ts`) or onto a new controller layer; an Inspector "Track point" UI with an on-canvas track point; replace the disabled "Motion Tracking" menu item; agent action (`agent.trackPoint(layerId, x, y, startFrame, endFrame, targetLayerId?)`); docs.
- **Depends on:** nothing.
- **Perf weight:** heavy.
- **Verification:** gates + `verify:tracker` (synthetic moving textured patch: error < 0.5 px, robust to noise, flags occlusion) + a browser run on a synthetic clip + a local founder-clip run (the muzzle tip over frames 90-270) with notes.

**Delivered (Dec 2026):**
- **Tracker** (`src/core/tracking/pointTracker.ts`, pure, deterministic, no model): pyramidal KLT (inverse-compositional
  Lucas-Kanade on Gaussian-weighted, gain / bias-normalized patches; coarse levels keep the same picture AREA as the
  full patch, min radius 5), an exhaustive NCC search on the finest affordable level when KLT fails or matches poorly,
  a full-size SIMILARITY refinement (translation + turn + zoom: translation-only KLT drifted 1.35 px on a feature
  turning 82 degrees, now 0.008 px), drift correction against the reference patch carried through the accumulated
  turn / zoom (NCC 0.85+), confidence = NCC vs the last good patch, a symmetric forward-backward check (1 px), lost
  frames (never keyed) with the last good patch kept, a widening search and the turn / zoom predicted across the gap,
  strict re-acquisition (NCC 0.85+, unique peak or near the prediction), the track ends after 90 lost frames.
- **Bake maths** (`src/core/tracking/trackBake.ts`): source <-> comp through the clip's resolved placement (the
  renderer's quad formula), the source span + blended sampling for a clip's timing (speed / reverse / Time Remap /
  freeze; Frame Mix or a flow bake = the in-between position), keys with offset keep / none / [dx, dy], two-point
  rotation (unwrapped in frame order) + uniform scale through `matchMove.ts`, parent space, merge into existing keys.
- **Job** (`src/engine/tracking/trackPointJob.ts`): decodes each source frame once with the export reader (upright,
  up to 2048 px), forward from the reference and backward in forward-decoded chunks, maps every comp frame through
  the real `resolveFrame`, `applyTrackResult` bakes a finished track, `mergeTrackResults` joins a forward and a
  backward run.
- **Store**: `editor.applyPointTrack(targetLayerId | null, keys, opts)` (one undo step: keys on a layer's position /
  rotation / scale replacing that range, a separated position re-coupled first; or a new controller group layer
  spanning the clip, selected).
- **UI**: Inspector > Video > Track point (`ui/panels/tracker/TrackerPanel.tsx`: 1 / 2 points, feature / search
  sizes, Track backward / forward with progress + Cancel, merged result summary with lost ranges + warnings, Apply to
  New controller or a layer, keep offset, rotation / scale); the on-canvas `TrackerOverlay.tsx` (draggable crosshair
  + feature / search boxes, the path green / red, points follow the track while scrubbing); clip menu > Video > Track
  Point; the disabled Media Pool "Motion Tracking" item now adds the clip and opens the tracker. Session store
  `store/tracker.ts` (not saved; the keys are).
- **Agent / docs**: `agent.trackPoint(layerId, x, y, startFrame, endFrame, targetLayerId?, options?)` (60-minute MCP
  timeout), feature `media.point-tracker` (browser-gated), `docs/IMPACT-TOOLKIT.md` B99 section, `mcp/AUTHORING.md`
  pointer, recipe `track-attach`.
- **Verification**: `verify:tracker` 19 checks; `gpu:tracker` 11 checks (synthetic clip through the MCP: 0.091 source
  px forward / 0.120 backward, occluder frames exactly lost + re-acquired, a rendered marker within 0.4 comp px on a
  rotated / scaled clip, two-point rotation within 0.085 degrees, speed 0.5, undo, `.ffx` byte-identical) + the
  local founder run (muzzle tip comp 90-270: 180 / 181 tracked, lost only on the third shot's flash frame 258; found
  that the camera drifts ~15 px left / 7 px down over that range, so the muzzle needs a track, not a fixed point).
- **Deferred**: planar (4-corner) tracking + stabilize UI (the B27 maths is ready), a robust (IRLS) fit for partial
  covers (a 40% cover biases up to ~0.6 px, recovers on clearing), 3D / corner-pinned clips map through their flat
  placement (warned), the tracker session is not persisted.

## B100 - Depth from a single frame + depth plane ✅ (browser; headless-GPU verified, in-app eyeball owed)
- **Delivers:** "Estimate depth" on an image or a video frame with a monocular depth model through transformers.js (e.g. Depth Anything V2 Small, Apache-2.0), baked to a depth-map image asset; a `scene3d` **depth plane** node: a subdivided grid displaced by the depth map and textured by an image asset OR a video layer's current frame (time-synced, honouring its clip timing / time remap), with discontinuity handling (cut or fade stretched triangles) so camera moves give real 2.5D parallax; a 2D "Depth Parallax" warp effect if cheap. UI + agent + docs.
- **Depends on:** B94, B95.
- **Perf weight:** heavy.
- **Verification:** gates + `verify:depth-plane` (grid displacement, discontinuity cut, UV mapping) + `gpu:depth-plane` (under a camera dolly, near pixels move more than far ones) + a local founder-frame depth run with notes.

**Delivered (Dec 2026):**
- **Depth from a single frame.** `engine/depth/depthWorker.ts` + `depthClient.ts` (the B97 runtime pattern): Depth Anything V2 Small (`onnx-community/depth-anything-v2-small`, Apache-2.0) through transformers.js, WebGPU fp16 / fp32 with a WASM fallback (a model that fails to run on WebGPU is retried on WASM in a fresh worker), a clear error when the model cannot load. `engine/depth/depthJob.ts`: the picture is an image layer's asset or the source frame a video layer shows at a comp frame (its own timing, decoded upright with the export reader); the prediction is normalized at the model's resolution (exact 0.5% / 99.5% quantiles over a strided sample), resampled to the picture size and imported as a grey depth-map IMAGE asset (white = near), saved with the project / `.ffx`.
- **Depth plane** (`core/scene3d/depthPlane.ts`, mesh kind `depthPlane`): a vertex grid (160 on the long side by default, 2..256) built along a virtual camera's pixel rays and pushed toward its eye by the depth (`depthScale`), the 16-bit grid BAKED into the node (base64) so resolve / export never wait. The picture is PROJECTED from the eye (`mesh.projection`, per-fragment UV), so the start view is pixel-exact at any relief (perspective-correct mesh UVs swam up to 1.4e-3 uv, about a pixel, caught by the twin check). Discontinuities: `fill` (default, added beyond the spec: tear + a back copy of the torn cell at the far depth on the same eye rays, so the start view keeps no holes), `cut`, `fade`, `keep`. Placement fitted to the scene camera: faces it, virtual eye = the camera eye, the picture lands where the source layer sits in the frame (picture offsets on the far plane).
- **Textured scene3d surfaces.** `Scene3DMaterial.texture` = an image asset or a VIDEO LAYER (resolved per comp frame by `interpolation.resolveScene3DTexture` through that layer's trim / speed / reverse / freeze / Time Remap / flow bake, held at its first / last frame outside the clip, so the source may be hidden); depth planes and plain planes take it (planes got UVs). Rendering: `SCENE3D_TEX_WGSL` = the B95 module + textured entry points (its own module, pipelines built lazily per device in their own error scope), solid (alpha >= 0.999, depth write) / fringe / blend passes with container rotation; untextured scenes run the exact B95 draw sequence. The renderer binds pictures through the image texture cache and the video texture cache (the video bucket's upload logic extracted into `syncVideoTexture`, shared; scene keys retained like video layers); export / render_frame decode scene video pictures (`collectExportVideoDecodes`) and load image pictures (new `collectExportImageAssets`, which also covers images inside precomps).
- **UI / agent / docs.** Inspector > Image (Tools) / Video > **Depth**: Estimate depth map, Create 3D depth plane, hide the source; Inspector > 3D Scene > a selected depth plane: Depth scale, Edges (Fill / Cut / Fade / Stretch), Edge threshold. Store `editor.addScene3DDepthPlane` (one undo step: optional new scene layer with a front camera and the source's timing + the node + hide source by opacity 0, so a clip keeps its sound: a hidden layer is silent in export). Agent `agent.estimateDepth`, `agent.addDepthPlane`, `editor.addScene3DDepthPlane` + feature `scene3d.depth-plane` (browser-gated), MCP 30-minute timeouts, recipe `depth-parallax`, `docs/IMPACT-TOOLKIT.md` B100 section, `mcp/AUTHORING.md` pointer. Fixed on the way: `.ffx` import now remaps the image asset ids a scene3d surface names (and the depth asset), which it did not know about.
- **Verification.** `verify:depth-plane` 20 checks. `gpu:depth-plane` 25 checks (part A 14 on the real offscreen renderer: twin max 0 to 0.92/255 across start view / orbit + fill / cut / fade / alpha picture / transparent / textured ground, start view == the picture and == the image layer exactly, parallax ratio 1.94 vs 2 within 0.35 px of the projection, video sync + rotation, export-device + scrub byte-identical, byte-identical vs pinned `84ee273` without textures, Inspector; part B 11 through the MCP with the real model: depth order on a FlashFX-rendered photo, plane start view exact, undo, parallax, `.ffx` byte-identical, export 2.03/255, video plane 0 levels + exported 0.87/255, dead model host). Founder frame (local, nothing committed): 4.1 s on WebGPU fp16, the man and rifle clearly nearer than the range, ground a smooth gradient. Regressions: `verify:scene3d-core` 26 (its renderer source pattern accepts the new texture argument), `verify:scene3d-render` 17, `verify:scene3d-kit` 25, `verify:export-math` 15, `npm test` all green.
- **Deferred / limits.** The 2D "Depth Parallax" warp effect (needs a second texture binding in the image shader: not cheap). One depth map per plane (a video's moving subject drifts off its relief); relative depth only; no inpainting behind the foreground (fill repeats edge pixels); placement ignores the source's rotation and camera roll.

## B101 - Fracture / shatter render ✅ (browser; headless-GPU verified, in-app eyeball owed)
- **Delivers:** a shatter modifier (supersedes B23-render) on image / video / precomp / text layers that expands at resolve time into shard stamps of the source, each clipped to its Voronoi polygon (`core/destruction/fracture.ts`, unused today) and moved by `shardExplode` (impact point, force, spin, gravity, start frame), frame-pure; optional card-dance; UI + agent + docs. Then apply the track-end rule above.
- **Depends on:** B90 (optional).
- **Perf weight:** medium (cap the shard count).
- **Verification:** gates + extend `verify:destruction` (shards tile the layer exactly at t=0) + `gpu:shatter` (the assembled frame equals the source pixels; an exploded frame shows gaps).

**Delivered (Dec 2026):**
- **Model.** `LayerShatter` (`layer.shatter`) on image / video / precomp / text layers: mode `shatter` (Voronoi shards: pieces 2..64, seed, impact point in the layer box, force, spin, gravity, blast radius, fade) or `cards` (cols x rows <= 64 tiles, order map, out / in, distance, tile time, stagger). `startFrame` is a comp frame that moves with the clip (`shiftLayerKeyframes`); sanitized on load (`validation.ts`), so save / load and the `.ffx` round trip keep it.
- **Pure engine** `core/destruction/shatter.ts` over `fracture.ts` (exact Voronoi cells; new: a clip margin for outer cells so overhanging text ink is covered, a seed + blast falloff + fade hold for `shardExplode`) and `cardDance.ts`. A piece moves rigidly in COMP space about its pivot (the Voronoi site / tile centre; gravity points down the comp, the flight direction is impact -> pivot in comp px), which is again a layer transform (`applyRigid`, exact for a pure translation); its clip is a straight-edged path mask (`ResolvedMask.polygon`, packed as an exact polyline: 3 floats per vertex) placed so the outline lands exactly over the piece's content; the layer's own masks ride along; hard edge at rest (an exact pixel partition), a 1 px anti-aliased edge once moving.
- **Render without new shader code.** `resolveFrame` records a shattered layer's draws (the layer, its glyph stamps, a frame-mix overlay) and, after the cloner pass, swaps them in place for one stamp per piece (entry-major, culled per draw, 256 stamps max). `ResolvedLayer.pieceOf` lets the renderer share the source draw's decoded video frame / flow warp / precomp render (one decode, one nested render per frame) and flatten a blended layer's pieces as one group; a matted layer's pieces keep its matte; per-shard motion blur follows each flight. At or before the impact frame (or with every tile at rest) the layer draws untouched.
- **UI / agent / docs.** Inspector > Animate tab > **Shatter** (`ShatterSection.tsx`, drag inputs = one undo step per drag). `editor.setLayerShatter` (batch-aware) + `agent.shatterLayer` (comp-px `impactComp` converted through the layer's placement, strict options, merges, null removes) + feature `effects.shatter`; recipe `shatter-impact`; `docs/IMPACT-TOOLKIT.md` B101 section; `mcp/AUTHORING.md` pointer.
- **Verification.** `verify:destruction` 20 checks (14 new: exact CPU-twin tiling at rest, mask outline == stamp placement while flying, radius / gravity / fade / cards, own masks + slot budget (the piece outline is never reduced), shard motion blur, culling + cap, resolveFrame in place, persistence). `gpu:shatter` 30 checks: part A on the real offscreen renderer (assembled pieces == the layer for opaque / alpha / video / precomp / italic glyph text / add-blended layers, at most 3 seam-tie pixels; exploded frames == the CPU prediction, 99.9th pct <= 0.65/255, gaps exactly background; one video texture, one precomp render; frame purity; shard motion blur; byte-identical vs the pinned pre-batch renderer + mask packer `1f21da3` without shatter; the Shatter section + agent), part B through the MCP (render_frame at the impact frame byte-identical to before, one undo step, `.ffx` round trip byte-identical, export_mp4 == render_frame 1.23/255, a shattered video clip: pieces at rest == the clip 0.000/255, export 0.97/255).
- **Deferred / limits.** No GPU sub-rect per piece (every piece draws the full layer quad: fill cost = pieces x area, hence the 64-piece cap); flat shards (no thickness / 3D tumble); 3D-switched / corner-pinned layers and track-matte sources draw unshattered; Refine Edge is dropped on pieces; cloner copies of a shattered source are not shattered; the card order "random" ignores the seed.
- **Track end.** B101 was the last Impact row: per the track rules the `▶ **next**` marker is not moved to a non-Impact row and the runner stops (`needs_human: impact track complete - founder session assembles the video`).
