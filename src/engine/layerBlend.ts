// Content-layer blend modes (B90): the shader / blend-state helpers the renderer uses to build its
// Add / Screen / Multiply pipeline variants. The blend maths itself (which factors, in which order, and
// the CPU twin) lives in core/effects/blendModes.ts; this file only turns it into WebGPU objects.
//
// Why a premultiplied-output twin of each content shader: every content fragment shader returns STRAIGHT
// colour (rgb, a) for the normal source-over blend (src-alpha, one-minus-src-alpha). Screen and multiply
// have no exact single-factor form on a straight source, but they do on a premultiplied one (rgb * a, a).
// The twin is the SAME WGSL with its `fs` entry point renamed to a helper and a new `fs` that premultiplies
// the helper's result, so the colour maths cannot drift from the normal shader. The normal pipelines keep
// the original, untouched module, so Normal layers render byte-identically.

import type { BlendStepSpec } from '../core/effects/blendModes';

const FS_ENTRY = /@fragment\s+fn fs\((\w+): (\w+)\) -> @location\(0\) vec4f \{/g;

/**
 * The same WGSL, but its `fs` entry point returns PREMULTIPLIED colour (rgb * a, a). Throws when the
 * source does not have exactly one `fs(<arg>: <Struct>) -> @location(0) vec4f` entry point (the caller
 * then leaves the layer on the normal path).
 */
export function premultipliedOutputVariant(code: string): string {
  const matches = [...code.matchAll(FS_ENTRY)];
  if (matches.length !== 1) throw new Error(`premultipliedOutputVariant: expected one fs entry point, found ${matches.length}`);
  const [, arg, type] = matches[0];
  const body = code.replace(FS_ENTRY, () => `fn fsStraight(${arg}: ${type}) -> vec4f {`);
  return `${body}
// B90: premultiplied output for the Add / Screen / Multiply blend-state variants (see engine/layerBlend.ts).
@fragment
fn fs(${arg}: ${type}) -> @location(0) vec4f {
  let c = fsStraight(${arg});
  return vec4f(c.rgb * c.a, c.a);
}
`;
}

/** A blend step (core/effects/blendModes) as a WebGPU blend state. */
export function blendStepState(step: BlendStepSpec): GPUBlendState {
  return {
    color: { srcFactor: step.color.srcFactor, dstFactor: step.color.dstFactor, operation: 'add' },
    alpha: { srcFactor: step.alpha.srcFactor, dstFactor: step.alpha.dstFactor, operation: 'add' },
  };
}

