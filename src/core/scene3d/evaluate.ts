// Scene3D evaluation (B94): (scene, comp frame) -> scene clock, world matrices, lights, camera and the draw
// list the renderer consumes (B95). A pure function of its inputs: keyframes are read through the injected
// evaluator (resolveFrame passes its expression-aware evaluateNumber; harnesses pass the pure keyframe
// curve), meshes come from the deterministic cache, nothing reads a clock or a random source. Frame-pure.

import type { AnimatableProperty } from '../types';
import type { Mat4, Vec3 } from '../mat4';
import { composeModel, det3, multiply, normalMatrix, transformPoint } from '../mat4';
import { getScene3DMesh } from './meshes';
import { clampOrbit, orbitBack, orbitBasis, resolveOrbitCamera } from './camera';
import { isScene3DTransparent } from './shading';
import { SCENE3D_GPU_LIGHTS } from './gpuPack';
import { expandScene3DEmitters } from './kit/emitters';
import type {
  ResolvedScene3D, ResolvedScene3DLight, ResolvedScene3DMaterial, ResolvedScene3DTexture, Scene3D, Scene3DCamera, Scene3DDrawItem, Scene3DMaterial,
  Scene3DMeshSource, Scene3DNode, Scene3DTexture,
} from './types';

export type Scene3DNumberEvaluator = (prop: AnimatableProperty, frame: number) => number;
/** B100: resolves a material texture at a COMP frame (null = the source is missing: the item is not drawn). */
export type Scene3DTextureResolver = (tex: Scene3DTexture, frame: number) => ResolvedScene3DTexture | null;

/** B100: the resolver without a composition (harnesses): image assets pass through, video layers cannot resolve. */
export const imageOnlyTextureResolver: Scene3DTextureResolver = (tex) => (tex.kind === 'image' ? { kind: 'image', assetId: tex.assetId } : null);

/** B100: whether a mesh kind carries UVs (a material texture maps onto it). */
export function meshTakesTexture(src: Scene3DMeshSource): boolean {
  return src.kind === 'depthPlane' || src.kind === 'plane';
}

const DEG = Math.PI / 180;

/** Scene seconds at a comp frame: the time curve when it has keys, else seconds since the in-point. */
export function sceneSecondsAt(scene: Scene3D, frame: number, inPoint: number, fps: number, evalNumber: Scene3DNumberEvaluator): number {
  if (scene.time && scene.time.keyframes.length > 0) {
    const t = evalNumber(scene.time, frame);
    return Number.isFinite(t) ? t : 0;
  }
  return (frame - inPoint) / Math.max(1e-6, fps);
}

function num(evalNumber: Scene3DNumberEvaluator, prop: AnimatableProperty | undefined, frame: number, fallback: number): number {
  if (!prop) return fallback;
  const v = evalNumber(prop, frame);
  return Number.isFinite(v) ? v : fallback;
}

/** The node's local matrix at a scene frame: T(position) . Rz . Ry . Rx . S. */
export function nodeLocalMatrix(node: Scene3DNode, sceneFrame: number, evalNumber: Scene3DNumberEvaluator): Mat4 {
  const t = node.transform;
  const s = num(evalNumber, t.scale, sceneFrame, 1);
  return composeModel(
    [num(evalNumber, t.positionX, sceneFrame, 0), num(evalNumber, t.positionY, sceneFrame, 0), num(evalNumber, t.positionZ, sceneFrame, 0)],
    [num(evalNumber, t.rotationX, sceneFrame, 0) * DEG, num(evalNumber, t.rotationY, sceneFrame, 0) * DEG, num(evalNumber, t.rotationZ, sceneFrame, 0) * DEG],
    [s * num(evalNumber, t.scaleX, sceneFrame, 1), s * num(evalNumber, t.scaleY, sceneFrame, 1), s * num(evalNumber, t.scaleZ, sceneFrame, 1)],
    [0, 0, 0],
  );
}

/** World matrix + effective visibility of every node. A missing parent or a parent cycle (never produced by
 *  the editor; the load sanitizer breaks them too) makes the node a root. */
export function evaluateNodeWorlds(scene: Scene3D, sceneFrame: number, evalNumber: Scene3DNumberEvaluator): Map<string, { world: Mat4; visible: boolean }> {
  const byId = new Map(scene.nodes.map((n) => [n.id, n]));
  const out = new Map<string, { world: Mat4; visible: boolean }>();
  const inProgress = new Set<string>();
  const visit = (node: Scene3DNode): { world: Mat4; visible: boolean } => {
    const done = out.get(node.id);
    if (done) return done;
    inProgress.add(node.id);
    const local = nodeLocalMatrix(node, sceneFrame, evalNumber);
    const parent = node.parentId && !inProgress.has(node.parentId) ? byId.get(node.parentId) : undefined;
    const p = parent ? visit(parent) : null;
    const res = { world: p ? multiply(p.world, local) : local, visible: node.visible && (p ? p.visible : true) };
    inProgress.delete(node.id);
    out.set(node.id, res);
    return res;
  };
  for (const n of scene.nodes) visit(n);
  return out;
}

/**
 * B96: one node's world matrix at a SCENE frame (its parent chain only; a missing node = null, a parent cycle
 * stops at the repeat). Emitters use it to read where a socket was at each trigger.
 */
export function nodeWorldAt(scene: Scene3D, nodeId: string, sceneFrame: number, evalNumber: Scene3DNumberEvaluator, byId?: Map<string, Scene3DNode>): Mat4 | null {
  const map = byId ?? new Map(scene.nodes.map((n) => [n.id, n]));
  let node = map.get(nodeId);
  if (!node) return null;
  const chain: Scene3DNode[] = [];
  const seen = new Set<string>();
  while (node && !seen.has(node.id)) {
    seen.add(node.id);
    chain.push(node);
    node = node.parentId ? map.get(node.parentId) : undefined;
  }
  let m = nodeLocalMatrix(chain[chain.length - 1], sceneFrame, evalNumber);
  for (let i = chain.length - 2; i >= 0; i--) m = multiply(m, nodeLocalMatrix(chain[i], sceneFrame, evalNumber));
  return m;
}

export function resolveScene3DMaterial(m: Scene3DMaterial | undefined, sceneFrame: number, evalNumber: Scene3DNumberEvaluator): ResolvedScene3DMaterial {
  if (!m) return { baseColor: [0.8, 0.8, 0.8], pattern: null, shading: 1, emissive: [0, 0, 0], opacity: 1 };
  const ei = Math.max(0, num(evalNumber, m.emissiveIntensity, sceneFrame, 0));
  return {
    baseColor: [m.baseColor[0], m.baseColor[1], m.baseColor[2]],
    pattern: m.pattern ?? null,
    shading: Math.min(1, Math.max(0, m.shading)),
    emissive: [m.emissiveColor[0] * ei, m.emissiveColor[1] * ei, m.emissiveColor[2] * ei],
    opacity: Math.min(1, Math.max(0, num(evalNumber, m.opacity, sceneFrame, 1))),
  };
}

/** The camera's orbit params at a COMP frame. */
export function cameraParamsAt(cam: Scene3DCamera, frame: number, evalNumber: Scene3DNumberEvaluator) {
  return {
    target: [num(evalNumber, cam.targetX, frame, 0), num(evalNumber, cam.targetY, frame, 0), num(evalNumber, cam.targetZ, frame, 0)] as Vec3,
    distance: num(evalNumber, cam.distance, frame, 6),
    azimuth: num(evalNumber, cam.azimuth, frame, 0),
    elevation: num(evalNumber, cam.elevation, frame, 0),
    roll: num(evalNumber, cam.roll, frame, 0),
    fov: num(evalNumber, cam.fov, frame, 35),
  };
}

export interface Scene3DEvalInput {
  scene: Scene3D;
  /** Comp frame. */
  frame: number;
  /** The layer's in-point (scene time 0 without a time curve). */
  inPoint: number;
  fps: number;
  /** Raster size (the comp size). */
  width: number;
  height: number;
  evalNumber: Scene3DNumberEvaluator;
  /** B100: material textures (default: image assets only). */
  resolveTexture?: Scene3DTextureResolver;
}

export function evaluateScene3D(input: Scene3DEvalInput): ResolvedScene3D {
  const { scene, frame, fps, evalNumber } = input;
  const sceneTime = sceneSecondsAt(scene, frame, input.inPoint, fps, evalNumber);
  const sceneFrame = sceneTime * fps;
  const worldsById = evaluateNodeWorlds(scene, sceneFrame, evalNumber);

  const worlds: Record<string, Mat4> = {};
  for (const [id, w] of worldsById) worlds[id] = w.world;

  // Candidate items (node order, then B96 emitted pieces); the camera needs their boxes for its near / far.
  const pending: { id: string; source: Scene3DMeshSource; smooth: boolean; world: Mat4; nm: Mat4; material: ResolvedScene3DMaterial }[] = [];
  const resolveTexture = input.resolveTexture ?? imageOnlyTextureResolver;
  for (const node of scene.nodes) {
    if (!node.mesh) continue;
    const w = worldsById.get(node.id);
    if (!w || !w.visible) continue;
    const material = resolveScene3DMaterial(node.material, sceneFrame, evalNumber);
    if (material.opacity <= 0) continue;
    // B100: a textured surface needs its picture; a missing source (deleted layer / asset) draws nothing.
    if (node.material?.texture && meshTakesTexture(node.mesh)) {
      const tex = resolveTexture(node.material.texture, frame);
      if (!tex) continue;
      material.texture = tex;
    }
    const nm = normalMatrix(w.world);
    if (!nm) continue; // zero scale: nothing to draw
    pending.push({ id: node.id, source: node.mesh, smooth: node.smooth === true, world: w.world, nm, material });
  }
  const camParams = cameraParamsAt(scene.camera, frame, evalNumber);
  let emittedLights: ResolvedScene3DLight[] = [];
  if (scene.emitters && scene.emitters.length > 0) {
    const byId = new Map(scene.nodes.map((n) => [n.id, n]));
    const memo = new Map<string, Mat4 | null>();
    const basis = orbitBasis(clampOrbit(camParams));
    const em = expandScene3DEmitters(scene.emitters, {
      sceneTime,
      fps,
      camera: basis,
      nodeWorldAt: (id, f) => {
        const key = `${id}@${f}`;
        if (!memo.has(key)) memo.set(key, nodeWorldAt(scene, id, f, evalNumber, byId));
        return memo.get(key) ?? null;
      },
    });
    for (const p of em.pieces) {
      const nm = normalMatrix(p.world);
      if (!nm || p.material.opacity <= 0) continue;
      pending.push({ id: p.id, source: p.mesh, smooth: false, world: p.world, nm, material: p.material });
    }
    emittedLights = em.lights;
  }
  const meshes = pending.map((p) => getScene3DMesh(p.source, p.smooth));

  const aspect = input.width / Math.max(1, input.height);
  const camera = resolveOrbitCamera(camParams, aspect, pending.map((p, i) => ({ ...meshes[i].bounds, world: p.world })));

  const opaque: Scene3DDrawItem[] = [];
  const transparent: Scene3DDrawItem[] = [];
  pending.forEach((p, i) => {
    const mesh = meshes[i];
    const c: Vec3 = [(mesh.bounds.min[0] + mesh.bounds.max[0]) / 2, (mesh.bounds.min[1] + mesh.bounds.max[1]) / 2, (mesh.bounds.min[2] + mesh.bounds.max[2]) / 2];
    const depth = -transformPoint(multiply(camera.view, p.world), c[0], c[1], c[2])[2];
    const item: Scene3DDrawItem = {
      nodeId: p.id,
      mesh,
      world: p.world,
      normalMatrix: p.nm,
      mvp: multiply(camera.viewProjection, p.world),
      mirrored: det3(p.world) < 0,
      material: p.material,
      depth,
    };
    (isScene3DTransparent(p.material) ? transparent : opaque).push(item);
  });
  // Back to front; equal depths keep node order (Array.prototype.sort is stable).
  transparent.sort((a, b) => b.depth - a.depth);

  const lights: ResolvedScene3DLight[] = [];
  for (const l of scene.lights) {
    if (!l.enabled) continue;
    const intensity = num(evalNumber, l.intensity, sceneFrame, 0);
    if (!(intensity > 0)) continue;
    const color: Vec3 = [l.color[0] * intensity, l.color[1] * intensity, l.color[2] * intensity];
    if (l.kind === 'ambient') {
      lights.push({ id: l.id, kind: 'ambient', color });
    } else if (l.kind === 'directional' || l.kind === 'rim') {
      lights.push({ id: l.id, kind: l.kind, color, direction: orbitBack(l.azimuth ?? 0, l.elevation ?? 45), ...(l.kind === 'rim' ? { power: l.power ?? 2 } : {}) });
    } else {
      const local = l.position ?? [0, 0, 0];
      const attach = l.nodeId ? worlds[l.nodeId] : undefined;
      const p = attach ? transformPoint(attach, local[0], local[1], local[2]) : [local[0], local[1], local[2], 1];
      lights.push({ id: l.id, kind: 'point', color, position: [p[0], p[1], p[2]], range: Math.max(1e-3, l.range ?? 5) });
    }
  }

  // B96: flash lights join after the scene's own; the shader holds 8, so the twin sees the same 8.
  for (const l of emittedLights) if (lights.length < SCENE3D_GPU_LIGHTS) lights.push(l);
  return { width: input.width, height: input.height, sceneTime, sceneFrame, camera, lights: lights.slice(0, SCENE3D_GPU_LIGHTS), items: [...opaque, ...transparent], worlds };
}
