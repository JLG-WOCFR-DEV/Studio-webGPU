import type { Node } from 'three/webgpu';
import { sin, cos } from 'three/tsl';
import type { GlassUniforms } from './uniforms.js';

/** Surface coordinate shared by ray integration and condensation tint.
 * CPU counterpart: LiquidDynamics.surfaceCoordinate / waveAt. */
export function liquidCoordinate(md: GlassUniforms['medium'], p: Node<'vec3'>): Node<'float'> {
  const relative = p.sub(md.waveOrigin);
  const x = relative.dot(md.waveBasisX), z = relative.dot(md.waveBasisZ);
  const mode = (a: Node<'float'>, k: Node<'float'>, d: Node<'float'>) =>
    sin(k.mul(d)).mul(a).sub(cos(k.mul(d).mul(2)).mul(a.mul(a).mul(k).mul(0.5)));
  const waves = mode(md.waveAmplitudes.x, md.waveNumbers.x, x)
    .add(mode(md.waveAmplitudes.y, md.waveNumbers.y, z))
    .add(mode(md.waveAmplitudes.z, md.waveNumbers.z, x.add(z).mul(Math.SQRT1_2)));
  return p.dot(md.surfaceNormal).sub(waves);
}
