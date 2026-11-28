// Matières physiques des GLB importés, d'après les corrections de glTF Research Scenes v1.3.0
// (https://github.com/ErfanMo77/gltf-research-scenes) : volumes pleins et parois minces, absorption à l'échelle, teinte de
// la transmission, diffusion sous la surface, instances GPU.
import {
  BufferGeometry, Color, Float32BufferAttribute, Matrix4, Mesh, MeshPhysicalMaterial, SRGBColorSpace, Uint32BufferAttribute, Vector3,
  type InstancedMesh, type Material, type Object3D, type Texture,
} from 'three/webgpu';
import type { GLTFParser } from 'three/addons/loaders/GLTFLoader.js';

/** Triangles au plus après dépliage des instances d'un GLB (une scène de recherche complète en compte 4 à 6 millions). */
const MAX_TRIANGLES = 2e6;
const SCATTER = 'KHR_materials_scatter';

type RGB = [number, number, number];
/** Diffusion lue dans le fichier. Données simples : Material.clone() passe userData par JSON. */
export interface ScatterSource { color: RGB; anisotropy: number }
/** Milieu diffusant posé dans la scène : libre parcours moyen par canal (unités de la scène), albédo multiple. */
export interface GltfScatter extends ScatterSource {
  mfp: RGB;
  /** Part du milieu ; le reste est la couche diffuse qui porte la texture (1 sans texture). */
  weight: number;
}
/** Part du milieu sous une peau texturée : Mutracer ne module pas un milieu par une texture. */
const TEXTURED_WEIGHT = 0.6;

interface ScatterExtension {
  scatterStrengthFactor?: number; scatterAnisotropy?: number; multiscatterColorFactor?: RGB;
  multiscatterColorTexture?: { index: number; texCoord?: number };
}

/** Lecture de KHR_materials_scatter (proposition Khronos 2579, à l'état de brouillon), que GLTFLoader ignore. */
export function scatterPlugin(parser: GLTFParser) {
  const extension = (index: number): ScatterExtension | undefined => {
    const e = parser.json.materials?.[index]?.extensions?.[SCATTER] as ScatterExtension | undefined;
    return e && (e.scatterStrengthFactor ?? 0) > 0 ? e : undefined;
  };
  return {
    name: SCATTER,
    getMaterialType: (index: number) => (extension(index) ? MeshPhysicalMaterial : null),
    async extendMaterialParams(index: number, params: Record<string, unknown>): Promise<void> {
      const e = extension(index);
      if (!e) return;
      const k = e.scatterStrengthFactor!;
      const color = (e.multiscatterColorFactor ?? [1, 1, 1]).map(c => c * k) as RGB;
      params.userData = { ...(params.userData as object | undefined),
        gltfScatterSource: { color, anisotropy: e.scatterAnisotropy ?? 0 } satisfies ScatterSource };
      // La couleur de base garde sa texture : celle du milieu n'est prise que si l'emplacement est libre.
      const base = parser.json.materials[index].pbrMetallicRoughness?.baseColorTexture;
      if (e.multiscatterColorTexture && !base) await parser.assignTexture(params as never, 'map', e.multiscatterColorTexture as never, 'srgb');
    },
  };
}

/** Couleur linéaire moyenne d'une texture sRGB (null : image illisible). */
function meanColor(map: Texture): RGB | null {
  const n = 32, canvas = new OffscreenCanvas(n, n), ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  try {
    ctx.drawImage(map.image as CanvasImageSource, 0, 0, n, n);
    const d = ctx.getImageData(0, 0, n, n).data, sum: RGB = [0, 0, 0], c = new Color();
    let weight = 0;
    for (let i = 0; i < d.length; i += 4) {
      const a = d[i + 3]! / 255;
      c.setRGB(d[i]! / 255, d[i + 1]! / 255, d[i + 2]! / 255, SRGBColorSpace);
      sum[0] += c.r * a; sum[1] += c.g * a; sum[2] += c.b * a; weight += a;
    }
    return weight ? sum.map(v => v / weight) as RGB : null;
  } catch { return null; }
}

/** Variantes de matières d'un GLB (KHR_materials_variants) : pour chaque maillage, la matière de chaque variante. */
export interface GltfVariants { names: string[]; meshes: Map<Mesh, (Material | null)[]> }
const variants = new WeakMap<Object3D, GltfVariants>();
export const variantsOf = (root: Object3D): GltfVariants | null => variants.get(root) ?? null;
/** Charge toutes les matières des variantes, que GLTFLoader laisse de côté. */
export async function loadVariants(scene: Object3D, parser: GLTFParser): Promise<void> {
  const names = ((parser.json.extensions?.KHR_materials_variants?.variants ?? []) as { name?: string }[])
    .map((v, i) => v.name || `Variante ${i + 1}`);
  if (!names.length) return;
  const meshes: GltfVariants['meshes'] = new Map(), list: Mesh[] = [];
  scene.traverse(o => { if ((o as Mesh).isMesh) list.push(o as Mesh); });
  type Mapping = { material: number; variants: number[] };
  type Primitive = { material?: number; extensions?: { KHR_materials_variants?: { mappings?: Mapping[] } } };
  const primitives = (parser.json.meshes as { primitives: Primitive[] }[]).flatMap(m => m.primitives);
  for (const mesh of list) {
    const at = parser.associations.get(mesh) as { meshes?: number; primitives?: number } | undefined;
    // Un maillage instancié perd son association : retrouvé par sa matière quand une seule primitive la porte.
    const index = (parser.associations.get(mesh.material as Material) as { materials?: number } | undefined)?.materials;
    const same = index === undefined ? [] : primitives.filter(p => p.material === index);
    const primitive = at?.meshes !== undefined ? (parser.json.meshes[at.meshes].primitives as Primitive[])[at.primitives ?? 0]
      : same.length === 1 ? same[0] : undefined;
    const mappings = primitive?.extensions?.KHR_materials_variants?.mappings;
    if (!mappings) continue;
    const original = mesh.material, table: (Material | null)[] = names.map(() => null);
    for (const mapping of mappings) {
      mesh.material = await parser.getDependency('material', mapping.material) as Material;
      parser.assignFinalMaterial(mesh);
      for (const v of mapping.variants) table[v] = mesh.material as Material;
    }
    mesh.material = original;
    meshes.set(mesh, table);
  }
  if (meshes.size) variants.set(scene, { names, meshes });
}

/**
 * Prépare les matériaux physiques d'un modèle posé à l'échelle `scale` :
 * - la distance d'absorption est en unités du monde (KHR_materials_volume) : elle suit la mise à l'échelle ;
 * - sans volume, une matière transmissive est une paroi mince : dite telle à Mutracer, qui la prenait pour un solide, et
 *   teintée par la couleur de base, qu'OpenPBR ne porte pas sur la transmission ;
 * - un milieu diffusant (peau, cire) devient une diffusion sous la surface dans les lanceurs de rayons, et une surface
 *   diffuse de la couleur du milieu en temps réel, comme les variantes « core » des scènes.
 */
export function preparePhysicalMaterials(root: Object3D, scale: number, others: Iterable<Material> = []): void {
  const materials = new Set<Material>(others);
  root.traverse(o => {
    const m = (o as Mesh).material;
    if (m) for (const x of Array.isArray(m) ? m : [m]) materials.add(x);
  });
  for (const material of materials) {
    const m = material as MeshPhysicalMaterial;
    if (m.type !== 'MeshPhysicalMaterial') continue;
    // Épaisseur nulle : paroi mince, que le volume n'atteint pas (KHR_materials_volume), quelle que soit l'absorption déclarée.
    const thin = m.thickness === 0;
    if (thin) m.attenuationDistance = Infinity;
    if (Number.isFinite(m.attenuationDistance)) m.attenuationDistance *= scale;
    const source = m.userData.gltfScatterSource as ScatterSource | undefined;
    if (source && Number.isFinite(m.attenuationDistance)) {
      const mfp = m.attenuationColor.toArray().map(c =>
        m.attenuationDistance / -Math.log(Math.min(0.9999, Math.max(1e-6, c)))) as RGB;
      const mean = m.map ? meanColor(m.map) : null;
      const color = source.color.map((c, i) => c * (mean?.[i] ?? 1)) as RGB;
      m.userData.gltfScatter = { ...source, color, mfp, weight: mean ? TEXTURED_WEIGHT : 1 } satisfies GltfScatter;
      m.transmission = 0; m.thickness = 0; m.attenuationDistance = Infinity; m.attenuationColor.setRGB(1, 1, 1);
      m.color.setRGB(...source.color);
      continue;
    }
    if (!(m.transmission > 0) || m.metalness >= 1 || Number.isFinite(m.attenuationDistance)) continue;
    if (thin) m.userData.mutracerOpenPBR = { ...(m.userData.mutracerOpenPBR as object | undefined), thinWalled: true };
    // Distance infinie : le temps réel et Three GPU ignorent cette couleur, Mutracer en teinte la surface.
    m.attenuationColor.copy(m.color);
  }
}

/** Paramètres OpenPBR de la diffusion (Mutracer ; Three GPU les reçoit par la même conversion). */
export function scatterLook(s: GltfScatter) {
  const radius = Math.max(...s.mfp);
  return {
    transmissionWeight: 0, subsurfaceWeight: s.weight, subsurfaceColor: s.color, subsurfaceRadius: radius,
    subsurfaceRadiusScale: s.mfp.map(v => v / radius) as RGB, subsurfaceScatterAnisotropy: s.anisotropy,
  };
}

/** Déplie un maillage instancié (EXT_mesh_gpu_instancing) en une seule géométrie ; sens des faces gardé sous symétrie. */
function expand(src: InstancedMesh): BufferGeometry {
  const geo = src.geometry, count = geo.getAttribute('position').count, n = src.count;
  const out = new BufferGeometry();
  const matrices = Array.from({ length: n }, (_, i) => { const m = new Matrix4(); src.getMatrixAt(i, m); return m; });
  const v = new Vector3(), tint = new Color();
  const instanceColor = src.instanceColor;
  const source: Record<string, { itemSize: number; getComponent(i: number, c: number): number } | undefined> = { ...geo.attributes };
  // Couleur d'instance sans couleur de sommet : blanc à teinter.
  if (instanceColor && !source.color) source.color = { itemSize: 3, getComponent: () => 1 };
  for (const [name, a] of Object.entries(source)) {
    if (!a) continue;
    const size = a.itemSize, data = new Float32Array(count * n * size);
    matrices.forEach((m, i) => {
      const normal = m.clone().invert().transpose(), mirrored = m.determinant() < 0;
      if (instanceColor) tint.fromBufferAttribute(instanceColor, i);
      for (let k = 0; k < count; k++) {
        const at = (i * count + k) * size;
        for (let c = 0; c < size; c++) data[at + c] = a.getComponent(k, c);
        if (name === 'position' || name === 'normal' || name === 'tangent') {
          v.fromArray(data, at);
          if (name === 'position') v.applyMatrix4(m); else v.transformDirection(name === 'normal' ? normal : m);
          v.toArray(data, at);
          if (name === 'tangent' && size === 4 && mirrored) data[at + 3]! *= -1;
        } else if (name === 'color' && instanceColor) {
          data[at]! *= tint.r; data[at + 1]! *= tint.g; data[at + 2]! *= tint.b;
        }
      }
    });
    out.setAttribute(name, new Float32BufferAttribute(data, size));
  }
  const len = geo.index?.count ?? count;
  const index = new Uint32Array(len * n);
  matrices.forEach((m, i) => {
    const flip = m.determinant() < 0;
    for (let k = 0; k < len; k++) {
      const corner = k % 3, source = flip && corner ? k - corner + 3 - corner : k;
      index[i * len + k] = (geo.index ? geo.index.getX(source) : source) + i * count;
    }
  });
  out.setIndex(new Uint32BufferAttribute(index, 1));
  return out;
}

/** Remplace chaque maillage instancié par un maillage simple (une seule pièce du modèle). */
export function expandInstances(root: Object3D): void {
  const instanced: InstancedMesh[] = [];
  root.traverse(o => { if ((o as InstancedMesh).isInstancedMesh) instanced.push(o as InstancedMesh); });
  const triangles = instanced.reduce((sum, m) =>
    sum + (m.geometry.index?.count ?? m.geometry.getAttribute('position').count) / 3 * m.count, 0);
  if (triangles > MAX_TRIANGLES) {
    const millions = (triangles / 1e6).toFixed(1).replace('.', ',');
    throw new Error(`Ce GLB déplie ${millions} millions de triangles d’instances (${MAX_TRIANGLES / 1e6} millions au plus).`);
  }
  for (const src of instanced) {
    let material = src.material as Material;
    if (src.instanceColor && 'vertexColors' in material && !material.vertexColors) { material = material.clone(); material.vertexColors = true; }
    const mesh = new Mesh(expand(src), material);
    mesh.name = src.name;
    mesh.position.copy(src.position); mesh.quaternion.copy(src.quaternion); mesh.scale.copy(src.scale);
    const table = variants.get(root)?.meshes;
    if (table?.has(src)) { table.set(mesh, table.get(src)!); table.delete(src); }
    for (const child of [...src.children]) mesh.add(child);
    src.parent!.add(mesh);
    src.removeFromParent();
    src.dispose();
  }
}

/** Environnement propre à un modèle (null : celui de la scène), posé sur toutes ses matières éclairées. */
export function applyEnvironment(root: Object3D, map: Texture | null): void {
  root.traverse(o => {
    const m = (o as Mesh).material;
    if (!m) return;
    for (const x of (Array.isArray(m) ? m : [m]) as MeshPhysicalMaterial[]) {
      if (!('envMap' in x) || x.envMap === map) continue;
      x.envMap = map;
      x.needsUpdate = true;
    }
  });
}
