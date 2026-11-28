import {
  Box3, DirectionalLight, Mesh, MeshStandardNodeMaterial, Scene, SpotLight, Vector3,
  type BufferGeometry, type Texture, type WebGPURenderer,
} from 'three/webgpu';
import { LightMapper } from 'three/addons/lighting/LightMapper.js';
import { VXGIVolume } from 'three/addons/lighting/vxgi/VXGIVolume.js';
// Retiré de three r188 (PR #35302) : copie r187 conservée, voir vendor/r187/README.md.
import { vxgiIrradiance } from '../../vendor/r187/VXGIIrradiance.js';
import { unwrapUVs } from 'three/addons/utils/unwrapUVs.js';
import type { BottleScene } from './assemble.js';

export const LIGHTMAP_QUALITY = {
  quick: { label: 'Rapide', size: 256, voxels: 32, samples: 8 },
  balanced: { label: 'Équilibré', size: 512, voxels: 64, samples: 24 },
  fine: { label: 'Fin', size: 1024, voxels: 96, samples: 48 },
} as const;
export type LightmapQuality = keyof typeof LIGHTMAP_QUALITY;
type Receiver = Mesh<BufferGeometry, MeshStandardNodeMaterial>;
interface Original { mesh: Receiver; geometry: BufferGeometry; map: Texture | null; intensity: number }
interface Surface { original: Original; proxy: Receiver; mapper: LightMapper }
interface Bake { scene: Scene; volume: VXGIVolume; surfaces: Surface[] }

/** Rebonds du décor uniquement. Le verre, l'eau, les reflets et les caustiques restent vivants.
 * Le volume ne voit que des copies opaques du décor et les sources ponctuelles : aucune
 * caustique émissive ni IBL n'est enregistrée une deuxième fois. Les RectAreaLight et l'IBL
 * restent dans le rendu existant. L'albédo du volume utilise couleur/map, pas les graphes
 * procéduraux de matière. Les atlas sont séparés pour ne pas sacrifier le socle au fond de 60 m.
 */
export class StudioLightmap {
  active = false;
  busy = false;
  ready = false;
  error = '';
  quality: LightmapQuality = 'balanced';
  /** Rien à calculer : inactif, ou cuisson faite et à jour (la page peut se mettre en veille). */
  get settled(): boolean { return !this.active || (!this.dirty && !this.busy); }
  progress = 0;
  gain = 1;
  enabled = true;
  stats = { bakes: 0, cancelled: 0, samples: 0, milliseconds: 0, receivers: 0 };
  private originals: Original[] = [];
  private installed: Bake | null = null;
  private job: Promise<void> | null = null;
  private revision = 0;
  private dirty = false;
  private due = 0;
  private signature = '';
  private disposed = false;

  constructor(private renderer: WebGPURenderer, private bs: BottleScene, private changed: () => void) {}

  get label(): string {
    if (this.error) return `Erreur : ${this.error}`;
    if (!this.active) return 'Temps réel classique';
    if (this.busy) return `Calcul des rebonds · ${Math.round(this.progress * 100)} %`;
    if (this.dirty) return 'Décor modifié · recalcul en attente';
    return this.ready ? this.enabled ? `Prêt · ${(this.stats.milliseconds / 1000).toFixed(2)} s · ${this.stats.receivers} surfaces` : 'Comparaison · sans lightmaps' : 'Préparation…';
  }

  private receivers(): Receiver[] {
    const meshes: Receiver[] = [];
    this.bs.stage.group.traverseVisible(object => {
      if (!(object instanceof Mesh) || Array.isArray(object.material)) return;
      const material = object.material as MeshStandardNodeMaterial & { transmission?: number };
      if (!material.isMeshStandardNodeMaterial || material.transparent || (material.transmission ?? 0) > 0) return;
      if ('isInstancedMesh' in object || 'isSkinnedMesh' in object || 'isBatchedMesh' in object) return;
      if (object.userData.dynamicLightmap) return;
      meshes.push(object as Receiver);
    });
    return meshes;
  }

  private fingerprint(): string {
    const values: (string | number)[] = [this.quality];
    for (const mesh of this.receivers()) {
      mesh.updateWorldMatrix(true, false);
      const m = mesh.material;
      values.push(mesh.uuid, ...mesh.matrixWorld.elements, m.color.r, m.color.g, m.color.b, m.metalness,
        m.map?.uuid ?? '', m.map?.version ?? 0, m.side);
    }
    for (const light of [this.bs.key, this.bs.stage.backlight.light]) {
      light.updateWorldMatrix(true, false); light.target.updateWorldMatrix(true, false);
      values.push(...light.matrixWorld.elements, ...light.target.matrixWorld.elements,
        light.color.r, light.color.g, light.color.b, light.visible ? light.intensity : 0);
    }
    return JSON.stringify(values);
  }

  /** Appelé avant les captures du verre ; ne fait aucun travail GPU une fois convergé. */
  tick(): void {
    if (!this.active || this.disposed) return;
    const signature = this.fingerprint();
    if (signature !== this.signature) {
      this.signature = signature;
      this.invalidate();
    }
    if (this.dirty && !this.busy && performance.now() >= this.due) void this.rebake();
  }

  private invalidate(): void {
    this.revision++; this.dirty = true; this.ready = false; this.due = performance.now() + 250;
    // Ne pas afficher des rebonds anciens pendant une modification de la lumière.
    for (const o of this.originals) o.mesh.material.lightMapIntensity = o.intensity;
    this.restore();
    this.changed();
  }

  async setActive(active: boolean): Promise<void> {
    if (this.disposed) return;
    this.active = active; this.error = ''; this.revision++;
    if (!active) {
      this.dirty = false; this.ready = false; this.restore(); this.changed();
      await this.job;
      if (!this.active) { this.release(this.installed); this.installed = null; this.originals = []; }
      return;
    }
    this.signature = this.fingerprint(); this.dirty = true;
    await this.rebake();
  }

  async setQuality(quality: LightmapQuality): Promise<void> {
    this.quality = quality;
    if (this.active) { this.signature = this.fingerprint(); this.invalidate(); await this.rebake(); }
  }

  setGain(gain: number): void {
    this.gain = Math.max(0, Math.min(2, gain));
    this.setEnabled(this.enabled);
  }

  /** Comparaison immédiate : conserver les atlas et l'intensité choisie. */
  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (this.active && this.ready) for (const s of this.installed?.surfaces ?? []) s.original.mesh.material.lightMapIntensity = this.enabled ? this.gain : 0;
    this.changed();
  }

  async rebake(): Promise<void> {
    if (!this.active || this.disposed) return;
    if (this.job) { await this.job; if (this.active && this.dirty) return this.rebake(); return; }
    this.signature = this.fingerprint();
    this.dirty = false; this.busy = true; this.progress = 0; this.error = '';
    const revision = this.revision;
    const execute = async (): Promise<void> => {
      let bake: Bake | null = null;
      const start = performance.now();
      try {
        this.changed();
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        if (!this.active || revision !== this.revision) return;
        bake = this.snapshot();
        const settings = LIGHTMAP_QUALITY[this.quality];
        bake.volume.update(this.renderer, bake.scene);
        for (let i = 0; i < settings.samples; i++) {
          if (!this.active || revision !== this.revision) { this.stats.cancelled++; return; }
          for (const surface of bake.surfaces) surface.mapper.update();
          this.stats.samples++;
          await (this.renderer.backend as unknown as { device: { queue: { onSubmittedWorkDone(): Promise<void> } } }).device.queue.onSubmittedWorkDone();
          this.progress = (i + 1) / settings.samples; this.changed();
          if (i + 1 < settings.samples) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        }
        // Une interaction peut avoir changé la scène pendant l'attente GPU, même sans frame de tick.
        if (!this.active || revision !== this.revision || this.signature !== this.fingerprint()) {
          this.stats.cancelled++; this.dirty = this.active; return;
        }
        this.restore(); this.release(this.installed);
        this.installed = bake; bake = null;
        for (const s of this.installed.surfaces) {
          const mesh = s.original.mesh;
          mesh.geometry = s.proxy.geometry;
          mesh.material.lightMap = s.mapper.texture;
          mesh.material.lightMapIntensity = this.enabled ? this.gain : 0;
          mesh.material.needsUpdate = true;
        }
        this.ready = true; this.stats.bakes++; this.stats.receivers = this.installed.surfaces.length;
        this.stats.milliseconds = performance.now() - start;
      } catch (error) {
        this.error = error instanceof Error ? error.message : String(error);
        this.ready = false; this.restore();
      } finally {
        this.release(bake); this.busy = false; this.job = null; this.changed();
      }
    };
    this.job = execute(); await this.job;
  }

  private snapshot(): Bake {
    const scene = new Scene();
    const settings = LIGHTMAP_QUALITY[this.quality];
    const volume = new VXGIVolume(settings.voxels);
    volume.directionalRadiance = true; volume.bounces = 1;
    // Le cyclorama s'étend sur 60 m ; limiter le volume autour du produit conserve une grille utile.
    volume.bounds = new Box3(new Vector3(-4, -0.4, -4), new Vector3(4, 5, 4));
    const bake: Bake = { scene, volume, surfaces: [] };
    try {
      for (const mesh of this.receivers()) {
        let original = this.originals.find(o => o.mesh === mesh);
        if (!original) {
          original = { mesh, geometry: mesh.geometry, map: mesh.material.lightMap, intensity: mesh.material.lightMapIntensity };
          this.originals.push(original);
        }
        const material = new MeshStandardNodeMaterial({ color: mesh.material.color,
          map: mesh.material.map, side: mesh.material.side, roughness: 1 });
        // Un métal ne contribue pas comme une peinture diffuse dans le volume simplifié.
        material.color.multiplyScalar(1 - mesh.material.metalness);
        const proxy = new Mesh(original.geometry, material);
        proxy.matrixAutoUpdate = false; proxy.matrix.copy(mesh.matrixWorld); scene.add(proxy);
        if (original.geometry.userData.lightmapFromUV) {
          // Plis denses : le dépliage les découpe en cartes dont les marges ne tiennent plus dans l'atlas.
          proxy.geometry = original.geometry.clone();
          proxy.geometry.setAttribute('uv1', original.geometry.getAttribute('uv').clone());
        } else if (!unwrapUVs(proxy, { resolution: settings.size, padding: 4 })) {
          material.dispose(); throw new Error(`Atlas impossible : ${mesh.name}`);
        }
        const mapper = new LightMapper(this.renderer, settings.size, vxgiIrradiance(volume, { coneCount: 6 }));
        mapper.addObjects([proxy]); bake.surfaces.push({ original, proxy, mapper });
      }
      if (!bake.surfaces.length) throw new Error('Aucune surface opaque compatible dans ce décor.');
      const key = new DirectionalLight(this.bs.key.color, this.bs.key.visible ? this.bs.key.intensity : 0);
      key.position.copy(this.bs.key.getWorldPosition(new Vector3()));
      key.target.position.copy(this.bs.key.target.getWorldPosition(new Vector3()));
      scene.add(key, key.target);
      const back = this.bs.stage.backlight.light;
      const spot = new SpotLight(back.color, back.visible ? back.intensity : 0, back.distance, back.angle, back.penumbra, back.decay);
      spot.position.copy(back.getWorldPosition(new Vector3())); spot.target.position.copy(back.target.getWorldPosition(new Vector3()));
      scene.add(spot, spot.target);
      // Sans cartes d'ombre sur les copies : VXGI teste la visibilité dans le volume opaque.
      scene.updateMatrixWorld(true);
      return bake;
    } catch (error) { this.release(bake); throw error; }
  }

  private restore(): void {
    for (const o of this.originals) {
      if (o.mesh.geometry === o.geometry && o.mesh.material.lightMap === o.map) continue;
      o.mesh.geometry = o.geometry; o.mesh.material.lightMap = o.map;
      o.mesh.material.lightMapIntensity = o.intensity; o.mesh.material.needsUpdate = true;
    }
  }

  private release(bake: Bake | null): void {
    if (!bake) return;
    for (const s of bake.surfaces) { s.mapper.dispose(); s.proxy.geometry.dispose(); s.proxy.material.dispose(); }
    bake.volume.dispose(); bake.scene.clear();
  }

  async dispose(): Promise<void> { await this.setActive(false); this.disposed = true; }
}
