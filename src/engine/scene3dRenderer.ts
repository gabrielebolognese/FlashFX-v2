// Scene3D GPU mesh pass (B95, Impact track): draws a resolved `scene3d` layer (core/scene3d/evaluate.ts) into
// its own comp-sized texture, which the main renderer then composites through the image bucket like a precomp
// (so masks, track mattes, layer motion blur, Blur / Glow / shadow, the effect stack, filters and the B90
// blend modes all apply to it with no scene-specific compositor code).
//
// Isolation rules (the renderer's shared state must never be touched):
//  - one render = its OWN command encoder + submit, issued before the parent frame's pass (like tryFlowWarp
//    and the precomp pre-pass), so nothing aliases the parent's in-flight scene pass;
//  - its OWN uniform / vertex / index buffers, per device (the screen and export renderers each have one);
//    every render writes its uniforms and submits before the next render writes them again, so the queue
//    order keeps each submit's data intact;
//  - pipelines built per device on first use inside a validation error scope: a WGSL / pipeline error only
//    disables scene3d on that device (the layer then draws nothing), never the renderer.
//
// Pass: 4x MSAA colour (the target's format) + depth24plus, cleared transparent / 1, back faces culled (a
// mirrored item uses the clockwise-front pipeline), opaque items with depth write, then transparent items
// (already sorted back to front) depth-tested without depth write, premultiplied "over" blending, resolved
// into the per-layer texture. The fragment output is PREMULTIPLIED (rgb x alpha): averaging premultiplied
// samples at the MSAA resolve gives clean edges, and the image shader un-premultiplies it (srcPremultiplied),
// so composited edges carry no dark fringe. The shading is the CPU model in core/scene3d/shading.ts.

import type { ResolvedScene3D, Scene3DMeshData } from '../core/scene3d/types';
import { SCENE3D_ITEM_BYTES, SCENE3D_SCENE_FLOATS, packScene3DItems, packScene3DScene } from '../core/scene3d/gpuPack';
import { isScene3DTransparent } from '../core/scene3d/shading';

/** MSAA sample count of the mesh pass. */
export const SCENE3D_MSAA = 4;
/** Hard cap on items drawn per scene (the editor caps nodes at 512). */
const MAX_ITEMS = 1024;
/** Meshes kept uploaded per device (LRU by last use). */
const MESH_CACHE_MAX = 256;

export const SCENE3D_WGSL = /* wgsl */ `
struct Light { color: vec4f, vec: vec4f, params: vec4f };
struct SceneU { eye: vec4f, info: vec4f, lights: array<Light, 8> };
struct ItemU {
  mvp: mat4x4f,
  world: mat4x4f,
  n0: vec4f, n1: vec4f, n2: vec4f,
  base: vec4f,
  emissive: vec4f,
  pat: vec4f,
  pat2: vec4f,
  patParams: vec4f,
};
@group(0) @binding(0) var<uniform> scene: SceneU;
@group(0) @binding(1) var<uniform> item: ItemU;

struct VOut {
  @builtin(position) clip: vec4f,
  @location(0) obj: vec3f,
  @location(1) wpos: vec3f,
  @location(2) wn: vec3f,
};

@vertex fn vs(@location(0) pos: vec3f, @location(1) nrm: vec3f) -> VOut {
  var o: VOut;
  o.clip = item.mvp * vec4f(pos, 1.0);
  o.obj = pos;
  o.wpos = (item.world * vec4f(pos, 1.0)).xyz;
  o.wn = mat3x3f(item.n0.xyz, item.n1.xyz, item.n2.xyz) * nrm;
  return o;
}

fn fractf(v: f32) -> f32 { return v - floor(v); }
fn axisOf(p: vec3f, a: i32) -> f32 { return select(select(p.z, p.y, a == 1), p.x, a == 0); }

// core/scene3d/shading.ts patternAlbedo (phase 0.25 of a cell).
fn albedo(p: vec3f) -> vec3f {
  let kind = i32(item.pat.w + 0.5);
  if (kind == 0) { return item.base.rgb; }
  let s = max(1e-6, item.pat2.w);
  if (kind == 1) {
    let c = floor(p / s + vec3f(0.25));
    let parity = (i32(c.x) + i32(c.y) + i32(c.z)) & 1;
    return select(item.base.rgb, item.pat.rgb, parity != 0);
  }
  let a = i32(item.patParams.x + 0.5);
  let w = item.patParams.y;
  let inA = fractf(axisOf(p, a) / s + 0.25) < w;
  if (kind == 2) { return select(item.base.rgb, item.pat.rgb, inA); }
  let inB = fractf(axisOf(p, (a + 1) % 3) / s + 0.25) < w;
  if (inA && inB) { return item.pat2.rgb; }
  return select(item.base.rgb, item.pat.rgb, inA || inB);
}

// core/scene3d/shading.ts lightAt. Branch-free over a fixed 8 slots (unused slots have colour 0): every slot is a
// straight select between the four light terms. (Same maths as a loop with per-kind branches; the ~16 s first-frame
// stall once blamed on that loop is the main renderer's own pipeline compiles on a fresh device, not this module:
// these 4 pipelines compile in ~0.1 s.)
fn lightAt(n: vec3f, p: vec3f) -> vec3f {
  var lit = vec3f(0.0);
  let vd = scene.eye.xyz - p;
  let vl = length(vd);
  let v = select(vec3f(0.0, 0.0, 1.0), vd / max(vl, 1e-30), vl > 0.0);
  let nv = max(0.0, dot(n, v));
  let g = 1.0 - nv;
  for (var i = 0; i < 8; i++) {
    let L = scene.lights[i];
    let kind = L.color.w;
    let ndl = dot(n, L.vec.xyz);
    let dirK = max(0.0, ndl);
    let rimK = select(0.0, pow(max(g, 1e-30), L.params.x), g > 0.0) * clamp(ndl + 0.5, 0.0, 1.0);
    let d3 = L.vec.xyz - p;
    let d = length(d3);
    let ld = select(n, d3 / max(d, 1e-30), d > 0.0);
    let q = d / max(1e-6, L.vec.w);
    let f = clamp(1.0 - q * q, 0.0, 1.0);
    let ptK = max(0.0, dot(n, ld)) * f * f;
    let k = select(select(select(ptK, rimK, kind < 2.5), dirK, kind < 1.5), 1.0, kind < 0.5);
    lit += L.color.rgb * k;
  }
  return lit;
}

@fragment fn fs(f: VOut) -> @location(0) vec4f {
  let n = normalize(f.wn);
  let s = item.base.w;
  let lit = lightAt(n, f.wpos);
  let rgb = clamp(albedo(f.obj) * (vec3f(1.0 - s) + s * lit) + item.emissive.rgb, vec3f(0.0), vec3f(1.0));
  // B96 soft fade (shading.ts softFade): 1 for a hard surface (radius 0), so other items are unchanged.
  let sr = item.patParams.z;
  let sf = select(1.0, clamp((sr - length(f.obj)) / max(1e-6, sr * item.patParams.w), 0.0, 1.0), sr > 0.0);
  let a = clamp(item.emissive.w, 0.0, 1.0) * (sf * sf * (3.0 - 2.0 * sf));
  return vec4f(rgb * a, a);
}
`;

type PipelineKey = 'opaque-ccw' | 'opaque-cw' | 'blend-ccw' | 'blend-cw';

interface MeshEntry { pos: GPUBuffer; nrm: GPUBuffer; idx: GPUBuffer; indexCount: number; lastUse: number }
interface Target { tex: GPUTexture; view: GPUTextureView; w: number; h: number }
interface Scratch { msaa: GPUTexture; msaaView: GPUTextureView; depth: GPUTexture; depthView: GPUTextureView; epoch: number }

interface DeviceState {
  device: GPUDevice;
  format: GPUTextureFormat;
  failed: boolean;
  pipelines: Record<PipelineKey, GPURenderPipeline> | null;
  bgl: GPUBindGroupLayout | null;
  sceneBuf: GPUBuffer | null;
  itemBuf: GPUBuffer | null;
  itemCap: number;
  stride: number;
  bindGroup: GPUBindGroup | null;
  meshes: Map<string, MeshEntry>;
  targets: Map<string, Target>;
  scratch: Map<string, Scratch>;
  clock: number;
  /** Advanced by retainOnly (once per top-level frame); scratch unused for a whole frame is freed. */
  epoch: number;
  warned: boolean;
}

/** Per-device Scene3D mesh renderer. One instance per WebGPURenderer (screen and export have their own). */
export class Scene3DRenderer {
  private states = new Map<GPUDevice, DeviceState>();

  private state(device: GPUDevice, format: GPUTextureFormat): DeviceState {
    let s = this.states.get(device);
    if (!s || s.format !== format) {
      if (s) this.releaseState(s);
      const align = Math.max(SCENE3D_ITEM_BYTES, device.limits.minUniformBufferOffsetAlignment || 256);
      s = {
        device, format, failed: false, pipelines: null, bgl: null, sceneBuf: null, itemBuf: null, itemCap: 0,
        stride: Math.ceil(align / SCENE3D_ITEM_BYTES) * SCENE3D_ITEM_BYTES, bindGroup: null,
        meshes: new Map(), targets: new Map(), scratch: new Map(), clock: 0, epoch: 0, warned: false,
      };
      this.states.set(device, s);
    }
    return s;
  }

  /** Build the pipelines once per device (guarded). False = scene3d is unavailable on this device. */
  private ensurePipelines(s: DeviceState): boolean {
    if (s.failed) return false;
    if (s.pipelines) return true;
    const { device, format } = s;
    device.pushErrorScope('validation');
    // The scope is popped exactly once on every path (success and a synchronous throw alike): a scope left
    // pushed would swallow the main renderer's later validation errors on this device.
    let scopeOpen = true;
    try {
      const module = device.createShaderModule({ code: SCENE3D_WGSL, label: 'scene3d' });
      const bgl = device.createBindGroupLayout({
        label: 'scene3d',
        entries: [
          { binding: 0, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform', minBindingSize: SCENE3D_SCENE_FLOATS * 4 } },
          { binding: 1, visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT, buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: SCENE3D_ITEM_BYTES } },
        ],
      });
      const layout = device.createPipelineLayout({ bindGroupLayouts: [bgl] });
      const over: GPUBlendState = {
        color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
        alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
      };
      const make = (blend: boolean, frontFace: GPUFrontFace): GPURenderPipeline => device.createRenderPipeline({
        label: `scene3d-${blend ? 'blend' : 'opaque'}-${frontFace}`,
        layout,
        vertex: {
          module, entryPoint: 'vs',
          buffers: [
            { arrayStride: 12, attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x3' }] },
            { arrayStride: 12, attributes: [{ shaderLocation: 1, offset: 0, format: 'float32x3' }] },
          ],
        },
        fragment: { module, entryPoint: 'fs', targets: [{ format, blend: over }] },
        primitive: { topology: 'triangle-list', cullMode: 'back', frontFace },
        depthStencil: { format: 'depth24plus', depthWriteEnabled: !blend, depthCompare: 'less' },
        multisample: { count: SCENE3D_MSAA },
      });
      s.pipelines = { 'opaque-ccw': make(false, 'ccw'), 'opaque-cw': make(false, 'cw'), 'blend-ccw': make(true, 'ccw'), 'blend-cw': make(true, 'cw') };
      s.bgl = bgl;
      s.sceneBuf = device.createBuffer({ label: 'scene3d-scene', size: SCENE3D_SCENE_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      // A WGSL / pipeline validation error surfaces asynchronously: disable scene3d on this device then.
      scopeOpen = false;
      device.popErrorScope().then((err) => {
        if (err) {
          console.warn('[scene3d] mesh pipeline invalid - 3D scene layers will not draw:', err.message);
          s.failed = true;
          s.pipelines = null;
        }
      }).catch(() => { /* device lost */ });
      return true;
    } catch (err) {
      console.warn('[scene3d] mesh pipeline unavailable - 3D scene layers will not draw:', err);
      s.failed = true;
      s.pipelines = null;
      if (scopeOpen) device.popErrorScope().catch(() => { /* device lost */ });
      return false;
    }
  }

  private ensureItemBuffer(s: DeviceState, count: number): void {
    if (s.itemBuf && s.itemCap >= count && s.bindGroup) return;
    const cap = Math.max(16, 1 << Math.ceil(Math.log2(Math.max(1, count))));
    s.itemBuf?.destroy();
    s.itemBuf = s.device.createBuffer({ label: 'scene3d-items', size: cap * s.stride, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    s.itemCap = cap;
    s.bindGroup = s.device.createBindGroup({
      layout: s.bgl!,
      entries: [
        { binding: 0, resource: { buffer: s.sceneBuf!, size: SCENE3D_SCENE_FLOATS * 4 } },
        { binding: 1, resource: { buffer: s.itemBuf, size: SCENE3D_ITEM_BYTES } },
      ],
    });
  }

  private mesh(s: DeviceState, m: Scene3DMeshData): MeshEntry | null {
    if (m.triangleCount <= 0 || m.vertexCount <= 0) return null;
    const hit = s.meshes.get(m.key);
    if (hit) { hit.lastUse = s.clock; return hit; }
    const upload = (data: Float32Array | Uint32Array, usage: number, label: string): GPUBuffer => {
      const buf = s.device.createBuffer({ label, size: Math.max(4, data.byteLength), usage: usage | GPUBufferUsage.COPY_DST });
      s.device.queue.writeBuffer(buf, 0, data.buffer, data.byteOffset, data.byteLength);
      return buf;
    };
    const e: MeshEntry = {
      pos: upload(m.positions, GPUBufferUsage.VERTEX, 'scene3d-pos'),
      nrm: upload(m.normals, GPUBufferUsage.VERTEX, 'scene3d-nrm'),
      idx: upload(m.indices, GPUBufferUsage.INDEX, 'scene3d-idx'),
      indexCount: m.indices.length,
      lastUse: s.clock,
    };
    s.meshes.set(m.key, e);
    if (s.meshes.size > MESH_CACHE_MAX) {
      // Evict the least recently used meshes that this render does not need.
      const old = [...s.meshes.entries()].filter(([, v]) => v.lastUse < s.clock).sort((a, b) => a[1].lastUse - b[1].lastUse);
      for (const [k, v] of old.slice(0, s.meshes.size - MESH_CACHE_MAX)) {
        v.pos.destroy(); v.nrm.destroy(); v.idx.destroy();
        s.meshes.delete(k);
      }
    }
    return e;
  }

  private target(s: DeviceState, id: string, w: number, h: number): Target {
    const t = s.targets.get(id);
    if (t && t.w === w && t.h === h) return t;
    t?.tex.destroy();
    const tex = s.device.createTexture({ label: `scene3d-${id}`, size: { width: w, height: h }, format: s.format, usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_SRC });
    const nt = { tex, view: tex.createView(), w, h };
    s.targets.set(id, nt);
    return nt;
  }

  /** MSAA colour + depth scratch, shared by every scene of one size (renders are submitted one by one, and
   *  each resolves into its own per-layer target, so reuse is safe in queue order). */
  private scratch(s: DeviceState, w: number, h: number): Scratch {
    const key = `${w}x${h}`;
    let sc = s.scratch.get(key);
    if (!sc) {
      const msaa = s.device.createTexture({ label: 'scene3d-msaa', size: { width: w, height: h }, format: s.format, sampleCount: SCENE3D_MSAA, usage: GPUTextureUsage.RENDER_ATTACHMENT });
      const depth = s.device.createTexture({ label: 'scene3d-depth', size: { width: w, height: h }, format: 'depth24plus', sampleCount: SCENE3D_MSAA, usage: GPUTextureUsage.RENDER_ATTACHMENT });
      sc = { msaa, msaaView: msaa.createView(), depth, depthView: depth.createView(), epoch: s.epoch };
      s.scratch.set(key, sc);
    }
    sc.epoch = s.epoch;
    return sc;
  }

  /**
   * Render one resolved scene into the layer's pooled texture (own encoder + submit) and return its view,
   * or null when nothing can be drawn (no visible items, scene3d unavailable on this device, a GPU error).
   * The texture holds PREMULTIPLIED colour over transparent black, `scene.width x scene.height`.
   */
  render(device: GPUDevice, format: GPUTextureFormat, layerId: string, scene: ResolvedScene3D): GPUTextureView | null {
    if (!scene || scene.items.length === 0) return null;
    const w = Math.max(1, Math.round(scene.width));
    const h = Math.max(1, Math.round(scene.height));
    const maxDim = device.limits.maxTextureDimension2D || 8192;
    if (w > maxDim || h > maxDim) return null;
    const s = this.state(device, format);
    if (!this.ensurePipelines(s) || !s.pipelines) return null;
    try {
      s.clock++;
      const items = scene.items.length > MAX_ITEMS ? scene.items.slice(0, MAX_ITEMS) : scene.items;
      if (items !== scene.items && !s.warned) { s.warned = true; console.warn(`[scene3d] a scene has ${scene.items.length} draw items; only the first ${MAX_ITEMS} are drawn.`); }
      this.ensureItemBuffer(s, items.length);
      const strideFloats = s.stride / 4;
      device.queue.writeBuffer(s.sceneBuf!, 0, packScene3DScene(scene));
      const itemData = packScene3DItems(items, strideFloats);
      device.queue.writeBuffer(s.itemBuf!, 0, itemData.buffer, 0, items.length * s.stride);
      const meshes = items.map((it) => this.mesh(s, it.mesh));

      const tgt = this.target(s, layerId, w, h);
      const sc = this.scratch(s, w, h);
      const enc = device.createCommandEncoder({ label: 'scene3d' });
      const pass = enc.beginRenderPass({
        label: 'scene3d',
        colorAttachments: [{ view: sc.msaaView, resolveTarget: tgt.view, loadOp: 'clear', storeOp: 'discard', clearValue: { r: 0, g: 0, b: 0, a: 0 } }],
        depthStencilAttachment: { view: sc.depthView, depthLoadOp: 'clear', depthClearValue: 1, depthStoreOp: 'discard' },
      });
      let current: GPURenderPipeline | null = null;
      for (let i = 0; i < items.length; i++) {
        const m = meshes[i];
        if (!m) continue;
        const it = items[i];
        const key: PipelineKey = `${isScene3DTransparent(it.material) ? 'blend' : 'opaque'}-${it.mirrored ? 'cw' : 'ccw'}`;
        const pl = s.pipelines[key];
        if (pl !== current) { pass.setPipeline(pl); current = pl; }
        pass.setBindGroup(0, s.bindGroup!, [i * s.stride]);
        pass.setVertexBuffer(0, m.pos);
        pass.setVertexBuffer(1, m.nrm);
        pass.setIndexBuffer(m.idx, 'uint32');
        pass.drawIndexed(m.indexCount);
      }
      pass.end();
      device.queue.submit([enc.finish()]);
      return tgt.view;
    } catch (err) {
      if (!s.warned) { s.warned = true; console.warn('[scene3d] render failed - the 3D scene layer draws nothing this frame:', err); }
      return null;
    }
  }

  /** Once per top-level frame, after every scene of the frame rendered: free the per-layer targets of
   *  layers no longer drawn and the MSAA / depth scratch of sizes this frame did not use. */
  retainOnly(device: GPUDevice, liveLayerIds: ReadonlySet<string>): void {
    const s = this.states.get(device);
    if (!s) return;
    for (const [id, t] of s.targets) if (!liveLayerIds.has(id)) { t.tex.destroy(); s.targets.delete(id); }
    for (const [k, sc] of s.scratch) if (sc.epoch !== s.epoch) { sc.msaa.destroy(); sc.depth.destroy(); s.scratch.delete(k); }
    s.epoch++;
  }

  private releaseState(s: DeviceState): void {
    for (const t of s.targets.values()) t.tex.destroy();
    for (const sc of s.scratch.values()) { sc.msaa.destroy(); sc.depth.destroy(); }
    for (const m of s.meshes.values()) { m.pos.destroy(); m.nrm.destroy(); m.idx.destroy(); }
    s.itemBuf?.destroy();
    s.sceneBuf?.destroy();
    s.targets.clear(); s.scratch.clear(); s.meshes.clear();
  }

  /** Release everything (renderer teardown / device loss). */
  destroy(): void {
    for (const s of this.states.values()) {
      try { this.releaseState(s); } catch { /* device already gone */ }
    }
    this.states.clear();
  }

  /** Harness / diagnostics: whether the pipelines built and are valid on this device. */
  isAvailable(device: GPUDevice): boolean {
    const s = this.states.get(device);
    return !!s && !s.failed && !!s.pipelines;
  }
}
