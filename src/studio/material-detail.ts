// Détails à échelle physique : les hautes fréquences disparaissent avant de devenir subpixel.
// Les normales sont perturbées dans le repère de la surface, sans aplatir le maillage.
import { type Node, type MeshPhysicalNodeMaterial } from 'three/webgpu';
import { abs, dot, float, fwidth, length, min, materialClearcoatRoughness, materialColor, materialRoughness,
  max, mx_noise_float, normalView, positionView, positionWorld, sign, smoothstep, vec3 } from 'three/tsl';

/**
 * Anticrénelage spéculaire (Kaplanyan et Hoffman 2016, forme de Tokuyoshi) : la variance de la normale sur le pixel
 * élargit le lobe. Un relief plus fin qu'un pixel (vésicules, duvet, gravure) donne alors un reflet satiné stable au lieu
 * de points qui scintillent. `normal` : la normale finale (relief compris), en repère de vue.
 */
export function specularAA(roughness: Node<'float'>, normal: Node<'vec3'> = normalView): Node<'float'> {
  const dx = normal.dFdx(), dy = normal.dFdy();
  const variance = dot(dx, dx).add(dot(dy, dy)).mul(0.25);
  const kernel = min(variance.mul(2), float(0.18));
  const alpha = roughness.mul(roughness);
  return alpha.mul(alpha).add(kernel).sqrt().sqrt() as Node<'float'>;
}

export function filteredNoise(q: Node<'vec3'>): Node<'float'> {
  return mx_noise_float(q).mul(smoothstep(1.5, 0.3, length(fwidth(q))));
}

/** Hauteur en unités du monde ; applicable aux objets courbes et aux plans. */
export function reliefNormal(height: Node<'float'>, base: Node<'vec3'> = normalView): Node<'vec3'> {
  const dx = positionView.dFdx(), dy = positionView.dFdy();
  const rx = dy.cross(base), ry = base.cross(dx);
  const det = dx.dot(rx);
  const gradient = rx.mul(height.dFdx()).add(ry.mul(height.dFdy())).mul(sign(det));
  return base.mul(max(abs(det), 1e-12)).sub(gradient).normalize();
}

export function lacquerFinish(m: MeshPhysicalNodeMaterial): MeshPhysicalNodeMaterial {
  const orangePeel = filteredNoise(positionWorld.mul(95));
  const polish = filteredNoise(positionWorld.mul(vec3(7, 120, 75)).add(8.7));
  m.roughnessNode = materialRoughness.add(polish.mul(0.022)).clamp(0.08, 0.7);
  m.clearcoatRoughnessNode = materialClearcoatRoughness.add(polish.mul(0.009)).max(0.025);
  m.normalNode = reliefNormal(orangePeel.mul(0.000045));
  m.clearcoatNormalNode = reliefNormal(orangePeel.mul(0.000018));
  return m;
}

export function metalFinish(m: MeshPhysicalNodeMaterial, brushed = true): MeshPhysicalNodeMaterial {
  const q = positionWorld;
  const grain = filteredNoise(q.mul(vec3(3, brushed ? 650 : 310, 3)).add(1.8));
  const polish = filteredNoise(q.mul(vec3(0.8, 35, 0.8)).add(5.7));
  m.colorNode = materialColor.mul(polish.mul(0.035).add(0.98));
  m.roughnessNode = materialRoughness.add(grain.mul(brushed ? 0.055 : 0.018)).add(polish.mul(0.025)).clamp(0.1, 0.6);
  m.normalNode = reliefNormal(grain.mul(brushed ? 0.00006 : 0.000015));
  m.metalness = 1;
  m.clearcoat = 0;
  m.anisotropy = brushed ? 0.55 : 0.18;
  return m;
}

