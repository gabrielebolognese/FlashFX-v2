// Scene3D templates (B96): ready-made scenes for `editor.addScene3DLayer({ preset })`. 'default' / 'empty' are the
// B94 scenes; 'shooter' = a range shooter (kit humanoid, side-on aiming pose, rifle in the right hand with its
// muzzle-flash + casing emitters, no triggers yet: add shots with editor.addScene3DTriggers) on a dusty ground under
// a warm key + cool rim, the camera on the shooter's right side; 'impact' = a ground impact (a debris emitter fired
// at scene frame 0 + a few resting rocks) seen low and close. Pure.

import { addScene3DLight, addScene3DNode, createDefaultScene3D, setScene3DCamera, updateScene3DLight } from '../edit';
import type { Scene3D } from '../types';
import { addScene3DEmitter, addScene3DHumanoid, addScene3DRifle, setScene3DPose } from './ops';

export const SCENE3D_PRESETS = ['default', 'empty', 'shooter', 'impact'] as const;
export type Scene3DPreset = typeof SCENE3D_PRESETS[number];

export function isScene3DPreset(v: unknown): v is Scene3DPreset {
  return typeof v === 'string' && (SCENE3D_PRESETS as readonly string[]).includes(v);
}

function rangeLights(scene: Scene3D): Scene3D {
  let s = updateScene3DLight(scene, 'ambient', { color: '#9fb0cc', intensity: 0.32 });
  s = updateScene3DLight(s, 'key', { color: '#ffe6c7', intensity: 1.05, azimuth: 35, elevation: 42 });
  s = updateScene3DLight(s, 'rim', { color: '#a8c8ff', intensity: 0.95, azimuth: 205, elevation: 22 });
  return s;
}

export function createScene3DPreset(preset: Scene3DPreset = 'default'): Scene3D {
  if (preset === 'default' || preset === 'empty') return createDefaultScene3D(preset);
  let s = rangeLights(createDefaultScene3D('empty'));
  s = addScene3DNode(s, { id: 'ground', name: 'Ground', mesh: { kind: 'plane', width: 40, depth: 40 }, material: { baseColor: '#544c41' } }).scene;
  if (preset === 'shooter') {
    s = addScene3DHumanoid(s, { id: 'shooter', name: 'Shooter', rotationY: 90 }).scene;
    s = addScene3DRifle(s, { id: 'rifle', attachTo: 'shooter' }).scene;
    s = setScene3DPose(s, 'shooter', 'aim').scene;
    return setScene3DCamera(s, { target: [0.25, 1.05, 0], distance: 4.6, azimuth: 0, elevation: 4, fov: 32 });
  }
  // impact
  s = addScene3DEmitter(s, { id: 'impact', name: 'Impact debris', kind: 'debris', position: [0, 0, 0], direction: [0, 1, 0], triggers: [0] }).scene;
  for (const [i, p] of ([[0.55, 0.035, 0.2], [-0.4, 0.03, -0.35], [0.15, 0.04, -0.6]] as [number, number, number][]).entries()) {
    s = addScene3DNode(s, { id: `rock-${i + 1}`, name: `Rock ${i + 1}`, mesh: { kind: 'rock', radius: 0.05 + 0.01 * i, seed: 11 + i }, material: { baseColor: '#6b6157' }, position: p, rotation: [10 * i, 40 * i, 0], scale: [1, 0.7, 1] }).scene;
  }
  s = addScene3DLight(s, { id: 'bounce', kind: 'directional', color: '#c9b49a', intensity: 0.25, azimuth: 160, elevation: -20 }).scene;
  return setScene3DCamera(s, { target: [0, 0.3, 0], distance: 3.4, azimuth: 20, elevation: 12, fov: 35 });
}
