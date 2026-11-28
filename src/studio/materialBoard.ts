// Planche de matières : valeurs publiées par glTF Research Scenes v1.3.0 (couronne, Transparent Machines, dragon diffusant,
// tête), géométries d'ici. Sert d'exemple et de mire pour comparer le temps réel et les deux lanceurs de rayons.
import {
  BufferGeometry, Group, LatheGeometry, Mesh, MeshPhysicalMaterial, SphereGeometry, Vector2, type MeshPhysicalMaterialParameters,
} from 'three/webgpu';
import type { ScatterSource } from './gltfPhysical.js';

/** Taille brillant simplifiée : culasse, couronne et table à facettes planes, volume fermé. */
function gem(r: number): BufferGeometry {
  const lathe = new LatheGeometry([new Vector2(0, 0), new Vector2(r, r * 0.9), new Vector2(r, r * 0.96),
    new Vector2(r * 0.58, r * 1.3), new Vector2(0, r * 1.3)], 12);
  const g = lathe.toNonIndexed();
  lathe.dispose();
  g.computeVertexNormals();
  return g;
}

export function materialBoard(): Group {
  const group = new Group(), r = 0.0125, low = 0.0125, high = 0.044;
  const add = (name: string, geometry: BufferGeometry, column: number, y: number, look: MeshPhysicalMaterialParameters): MeshPhysicalMaterial => {
    const material = new MeshPhysicalMaterial(look);
    const mesh = new Mesh(geometry, material);
    mesh.name = name;
    mesh.position.set((column - 1.5) * 0.031, y, 0);
    group.add(mesh);
    return material;
  };
  const ball = () => new SphereGeometry(r, 96, 64);
  const solid = { transmission: 1, thickness: 2 * r, roughness: 0 };
  add('Verre BK7', ball(), 0, low, { ...solid, ior: 1.5168, dispersion: 0.3126 });
  add('Bulle mince', ball(), 0, high, { transmission: 1, ior: 1.5, roughness: 0, color: '#bfe0ff' });
  add('Diamant', gem(r), 1, 0, { ...solid, ior: 2.417, dispersion: 0.362 });
  add('Rubis', gem(r), 1, 0.0315, { ...solid, ior: 1.768, dispersion: 0.277, attenuationColor: '#e0122f', attenuationDistance: 0.008 });
  add('Or', ball(), 2, low, { metalness: 1, roughness: 0.18 }).color.setRGB(1, 0.773, 0.307);
  const pearl = add('Perle', ball(), 2, high, { roughness: 0.15, clearcoat: 1, clearcoatRoughness: 0.15, ior: 1.68,
    iridescence: 1, iridescenceIOR: 2 });
  pearl.color.setRGB(0.57, 0.499, 0.436);
  // Nom r188 ; r187 garde son épaisseur par défaut (400 nm).
  Object.assign(pearl, { iridescenceThicknessMinimum: 420, iridescenceThicknessMaximum: 420 });
  // Peau : libre parcours moyen de la scène « Head » (mètres), couleur de diffusion d'une peau claire.
  const skin = add('Peau', ball(), 3, low, { ...solid, ior: 1.33, roughness: 0.22, attenuationDistance: 0.00067114 });
  skin.attenuationColor.setRGB(0.5956, 0.4943, 0.3679);
  skin.userData.gltfScatterSource = { color: [0.825, 0.584, 0.439], anisotropy: 0 } satisfies ScatterSource;
  const velvet = add('Velours', ball(), 3, high, { roughness: 1, sheen: 1, sheenRoughness: 0.35 });
  velvet.color.setRGB(0.06, 0.004, 0.012); velvet.sheenColor.setRGB(0.5, 0.06, 0.11);
  return group;
}
