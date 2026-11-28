import { MeshPhysicalNodeMaterial } from 'three/webgpu';
import { cos, floor, fract, fwidth, length, materialColor, mix, mod, mx_noise_float, normalMap,
  sin, smoothstep, uv, vec2, vec3 } from 'three/tsl';
import { filteredNoise } from './material-detail.js';
import { applyStagerTextile } from './stager-textiles.js';
import { textileUniforms, textileBrilliance } from './textile-controls.js';

/** Les fibres sont fixées aux UV : leur direction suit le drapé et ses normales. */
export function textileMaterial(kind: 'silk' | 'velvet', span: [number, number], hex: string): MeshPhysicalNodeMaterial {
  const velvet = kind === 'velvet';
  const m = new MeshPhysicalNodeMaterial({ color: hex, metalness: 0, clearcoat: 0, ior: 1.46,
    roughness: velvet ? 0.88 : 0.32, sheen: 1, sheenRoughness: velvet ? 0.7 : 0.48,
    anisotropy: velvet ? 0.12 : 0.48, envMapIntensity: velvet ? 0.75 : 0.7 });
  m.name = velvet ? 'Velours • poil orienté' : 'Soie • chaîne et trame';
  const controls = velvet ? null : textileUniforms(m);
  const st = uv().mul(vec2(...span));
  const q = st.mul(velvet ? 950 : 1050).mul(controls?.fineness ?? 1).toVar();
  const resolved = smoothstep(1.4, 0.3, length(fwidth(q))).toVar();
  const phase = fract(q).mul(Math.PI * 2);
  const nap = mx_noise_float(vec3(st.mul(vec2(2, 5)), 6.2));
  if (velvet) {
    const fibre = filteredNoise(vec3(q, 0.7));
    m.normalNode = normalMap(vec3(fibre.mul(0.07), fibre.mul(0.04).add(nap.mul(0.012)), 1).normalize().mul(0.5).add(0.5));
    m.colorNode = materialColor.mul(nap.mul(0.11).add(0.9));
    m.roughnessNode = nap.mul(0.04).add(0.88);
    // Le lustre du poil reste teinté, sans blanchir les creux du velours.
    m.sheenNode = materialColor.sqrt().mul(nap.mul(0.18).add(0.65));
    m.sheenRoughnessNode = nap.mul(0.08).add(0.66);
    m.anisotropyNode = vec2(sin(nap.mul(0.35)), cos(nap.mul(0.35))).mul(0.12);
  } else {
    const crossing = mod(floor(q.x).add(floor(q.y)), 2);
    const dx = sin(phase.x).mul(mix(0.035, 0.105, crossing)).mul(resolved);
    const dy = sin(phase.y).mul(mix(0.105, 0.035, crossing)).mul(resolved);
    m.normalNode = normalMap(vec3(dx, dy, 1).normalize().mul(0.5).add(0.5), vec2(controls!.relief));
    m.colorNode = materialColor.mul(nap.mul(0.025).add(0.99));
    m.roughnessNode = nap.mul(0.025).add(0.32).add(resolved.oneMinus().mul(0.025));
    m.sheenNode = materialColor.mul(0.24).add(vec3(0.018));
    const direction = nap.mul(0.07).add(Math.PI / 2);
    m.anisotropyNode = vec2(cos(direction), sin(direction)).mul(0.48);
    applyStagerTextile(m, 'silk', span);
    textileBrilliance(m);
  }
  return m;
}
