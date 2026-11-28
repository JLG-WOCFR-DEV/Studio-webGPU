import { LightMapper } from 'three/addons/lighting/LightMapper.js';
import { VXGIVolume } from 'three/addons/lighting/vxgi/VXGIVolume.js';
// Retiré de three r188 (PR #35302) : copie r187 conservée, voir vendor/r187/README.md.
import { vxgiIrradiance } from '../../vendor/r187/VXGIIrradiance.js';
import { unwrapUVs } from 'three/addons/utils/unwrapUVs.js';

export const QUALITY = {
  quick: { label: 'Rapide', resolution: 256, voxels: 32, samples: 8 },
  balanced: { label: 'Équilibré', resolution: 512, voxels: 64, samples: 24 },
  fine: { label: 'Fin', resolution: 1024, voxels: 96, samples: 48 },
};

// Banc réservé aux maillages opaques statiques. Aucune lumière ambiante/environnement
// diffus : le direct reste dynamique, la lightmap contient uniquement l'indirect.
// Les transformations et lumières restent figées jusqu'à la fin de bake().
export class BakedGI {
  constructor(renderer, scene, root, camera, quality = 'balanced') {
    this.renderer = renderer; this.scene = scene; this.root = root; this.camera = camera;
    this.meshes = [];
    root.traverse(object => { if (object.isMesh) this.meshes.push(object); });
    this.originals = this.meshes.map(mesh => ({ mesh, geometry: mesh.geometry,
      lightMap: mesh.material.lightMap, intensity: mesh.material.lightMapIntensity }));
    this.enabled = true; this.busy = false; this.disposed = false; this.valid = false;
    this.stats = { bakes: 0, volumeUpdates: 0, sampleUpdates: 0, totalMs: 0, unwrapMs: 0 };
    this.configure(quality);
  }

  configure(quality) {
    if (this.busy || this.disposed) throw new Error('Le calcul doit être terminé avant de changer la qualité.');
    if (!QUALITY[quality]) throw new Error('Qualité inconnue.');
    this.release();
    this.quality = quality; this.settings = QUALITY[quality];
    // Repartir des géométries originales évite une succession de dépliages/copies.
    const start = performance.now();
    this.atlas = unwrapUVs(this.root, { resolution: this.settings.resolution, padding: 4 });
    if (!this.atlas) throw new Error('Impossible de préparer les UV de la scène.');
    this.stats.unwrapMs = performance.now() - start;
    this.volume = new VXGIVolume(this.settings.voxels);
    this.volume.bounces = 1;
    this.volume.directionalRadiance = true;
    this.mapper = new LightMapper(this.renderer, this.settings.resolution, vxgiIrradiance(this.volume, { coneCount: 6 }));
    this.mapper.addObjects(this.meshes);
    for (const mesh of this.meshes) {
      mesh.material.lightMap = this.mapper.texture;
      mesh.material.lightMapIntensity = 0;
      mesh.material.needsUpdate = true;
    }
    this.valid = false;
  }

  setEnabled(enabled) {
    this.enabled = enabled;
    for (const mesh of this.meshes) mesh.material.lightMapIntensity = enabled && this.valid ? 1 : 0;
  }

  invalidate(geometry = false) {
    if (this.busy) throw new Error('La scène est figée pendant le calcul.');
    this.valid = false;
    this.setEnabled(this.enabled);
    this.volume.needsUpdate ||= geometry;
    this.volume.lightingNeedsUpdate = true;
  }

  async bake(onProgress = () => {}) {
    if (this.busy || this.disposed) throw new Error('Calcul indisponible.');
    this.busy = true; this.valid = false; this.setEnabled(this.enabled);
    const start = performance.now();
    const device = this.renderer.backend.device;
    try {
      onProgress(0, this.settings.samples);
      // Laisser le navigateur afficher le statut avant la préparation GPU.
      await new Promise(resolve => requestAnimationFrame(resolve));
      this.scene.updateMatrixWorld(true);
      this.renderer.render(this.scene, this.camera); // prépare notamment les shadow maps
      this.volume.update(this.renderer, this.scene);
      this.stats.volumeUpdates++;
      this.mapper.reset();
      for (let i = 0; i < this.settings.samples; i++) {
        this.mapper.update(1);
        this.stats.sampleUpdates++;
        // Attend le travail réellement exécuté : pas seulement le temps de soumission JS.
        await device.queue.onSubmittedWorkDone();
        onProgress(i + 1, this.settings.samples);
        if (i + 1 < this.settings.samples) await new Promise(resolve => requestAnimationFrame(resolve));
      }
      this.stats.totalMs = performance.now() - start;
      this.stats.bakes++;
      this.valid = true;
      this.setEnabled(this.enabled);
      return { ...this.stats, quality: this.quality, ...this.settings };
    } finally { this.busy = false; }
  }

  release() {
    this.mapper?.dispose(); this.volume?.dispose();
    for (const original of this.originals) {
      if (original.mesh.geometry !== original.geometry) original.mesh.geometry.dispose();
      original.mesh.geometry = original.geometry;
      original.mesh.material.lightMap = original.lightMap;
      original.mesh.material.lightMapIntensity = original.intensity;
      original.mesh.material.needsUpdate = true;
    }
    this.mapper = null; this.volume = null;
  }

  dispose() {
    if (this.busy) throw new Error('Attendre la fin du calcul avant de libérer le moteur.');
    if (this.disposed) return;
    this.release(); this.disposed = true;
  }
}
