// Peau, cire et autres milieux diffusants des GLB (KHR_materials_scatter) en temps réel : la diffusion de Burley des fruits
// (subsurface.ts), avec le libre parcours et l'albédo par canal que lisent aussi les lanceurs de rayons. L'étage n'entre dans
// le pipeline qu'au premier objet qui en a besoin (une compilation), puis y reste.
import { Box3, type BufferGeometry, Material, Mesh, Vector3, type DirectionalLight, type MeshPhysicalMaterial, type WebGPURenderer } from 'three/webgpu';
import { float, vec3 } from 'three/tsl';
import type { ImagePipeline } from '../render/pipeline.js';
import { MAX_SUBSURFACE_PROFILES, SubsurfaceMaterial, SubsurfaceStage, ThicknessField, subsurfaceOutput, transmittedLight } from '../render/subsurface.js';
import type { GltfScatter } from './gltfPhysical.js';
import type { ImportedObject } from './importedObjects.js';

/** Décalage du point d'entrée sous la surface (unités de scène : 0,5 mm), contre l'auto-ombrage de l'épaisseur. */
const BIAS = 0.002;
/** Propriétés que le jumeau ne reprend pas. */
const OWN = new Set(['uuid', 'id', 'type', 'version', 'userData', 'defines', 'name']);

export class ImportedSkin {
  private readonly stage = new SubsurfaceStage([], 1);
  private readonly profiles: string[] = [];
  private readonly twins = new WeakMap<Material, SubsurfaceMaterial>();
  private field: ThicknessField | null = null;
  private baked: BufferGeometry[] = [];
  /** La passe de scène accepte la cible de diffusion (40 octets par échantillon). */
  readonly available: boolean;

  constructor(private readonly renderer: WebGPURenderer, private readonly image: ImagePipeline, private readonly key: DirectionalLight) {
    const limits = (renderer.backend as unknown as { device?: { limits?: { maxColorAttachmentBytesPerSample?: number } } }).device?.limits;
    this.available = !image.subsurface && (limits?.maxColorAttachmentBytesPerSample ?? 32) >= 40;
  }

  /** Branche les matières diffusantes de l'objet, déjà posé dans la scène ; vrai si le pipeline doit être préparé. */
  mount(asset: ImportedObject): boolean {
    this.unmount();
    if (!this.available || !asset.hasScatter) return false;
    asset.group.updateMatrixWorld(true);
    const box = new Box3(), meshes: Mesh[] = [];
    asset.group.traverse(o => { if ((o as Mesh).isMesh) { meshes.push(o as Mesh); box.expandByObject(o); } });
    const radius = box.getSize(new Vector3()).length() / 2;
    this.field = new ThicknessField(box.getCenter(new Vector3()), radius, 1, 1024);
    this.field.lights[0]!.light = this.key;
    for (const m of meshes) {
      const list = Array.isArray(m.material) ? m.material : [m.material];
      if (list.some(x => x.userData.gltfScatter)) {
        const g = m.geometry.clone().applyMatrix4(m.matrixWorld);
        this.baked.push(g);
        this.field.add(g);
      }
    }
    this.field.update(this.renderer);
    const field = this.field;
    asset.present(material => this.twin(material, field, radius));
    const first = this.image.subsurface !== this.stage;
    this.image.setSubsurface(this.stage);
    return first;
  }

  unmount(): void {
    this.field?.dispose(); this.field = null;
    for (const g of this.baked) g.dispose();
    this.baked = [];
  }

  /** À chaque image : la carte d'épaisseur n'est refaite que si la lumière a tourné. */
  update(): void { this.field?.update(this.renderer); }

  /** Profil de la matière (créé une fois par jeu de valeurs). */
  private profile(s: GltfScatter): number {
    const key = JSON.stringify([s.color, s.mfp]);
    let id = this.profiles.indexOf(key);
    if (id < 0) {
      // Au-delà de la table, le plus ancien profil est remplacé : un seul objet est affiché à la fois.
      id = this.profiles.length < MAX_SUBSURFACE_PROFILES ? this.profiles.length : 0;
      this.profiles[id] = key;
      this.stage.setProfile(id, { name: key, albedo: s.color, mfp: s.mfp });
    }
    return id;
  }

  private twin(material: Material, field: ThicknessField, radius: number): Material {
    const scatter = material.userData.gltfScatter as GltfScatter | undefined;
    if (!scatter || material instanceof SubsurfaceMaterial) return material;
    const known = this.twins.get(material);
    if (known && known.userData.skinField === field) return known;
    const m = new SubsurfaceMaterial(), source = material as MeshPhysicalMaterial;
    for (const [k, value] of Object.entries(source)) {
      if (!OWN.has(k) && k in m) (m as unknown as Record<string, unknown>)[k] = value;
    }
    const id = this.profile(scatter), d = this.stage.scale(id);
    m.name = material.name;
    m.extraDiffuseNode = transmittedLight(field.lights, vec3(d.x, d.y, d.z), vec3(...scatter.color), float(1), float(0.3), float(BIAS), float(radius));
    // Les lanceurs de rayons lisent `gltfScatter` sur la matière affichée.
    m.userData = { ...material.userData, sssOutput: subsurfaceOutput(id, float(0.5)), skinTwin: true, skinField: field };
    this.twins.set(material, m);
    return m;
  }
}
