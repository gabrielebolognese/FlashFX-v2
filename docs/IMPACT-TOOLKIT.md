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
