import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';

const browser = await chromium.launch(launchOptions());
try {
  const page = await browser.newPage({ viewport: { width: 850, height: 640 } });
  await page.goto(`http://localhost:${process.env.PORT ?? 5173}/dist/studio.html?objet=whisky&noloop&givre=0&buee=0&gouttes=0`);
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 120000 });
  const results = await page.evaluate(async () => {
    const s = __studio, bar = s.bs.object.barContents, src = s.renderer.domElement;
    // Measure the optical pass directly. Bloom and temporal accumulation spread
    // a diagnostic emissive signal outside the geometry on both images.
    s.bs.image.configure({ ...s.bs.image.currentFlags, traa: false, bloom: false, ssr: false, coatSSR: false,
      dof: false, motionBlur: false, chroma: false, ao: false });
    await s.bs.image.prepare();
    const { Box3, Vector3 } = await import('three/webgpu');
    const { uniform, vec4 } = await import('three/tsl');
    const signals = bar.cubes.map(cube => {
      const red = uniform(0);
      cube.material.outputNode = vec4(red, 0, 0, 1);
      cube.material.needsUpdate = true;
      return red;
    });
    const canvas = document.createElement('canvas');
    canvas.width = src.width; canvas.height = src.height;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const pixels = () => {
      s.render(); s.render();
      ctx.drawImage(src, 0, 0);
      return ctx.getImageData(0, 0, src.width, src.height).data;
    };
    // Modulate only the selected cube. Its difference mask isolates its visible
    // silhouette including any duplicate created by the refraction pass.
    const mask = (signal, filled) => {
      bar.drink.visible = filled;
      const base = pixels();
      signal.value = 0.85;
      const lit = pixels();
      signal.value = 0;
      return Uint8Array.from({ length: base.length / 4 }, (_, i) => lit[i * 4] - base[i * 4] > 10 ? 1 : 0);
    };
    const results = [];
    for (const [azimuth, elevation] of [[0, 0.39], [0.6, 0.55], [-0.5, 0.72]]) {
      const floor = s.bs.stage.socleTop;
      s.controls.target.set(0, floor + 0.18, 0);
      s.camera.position.set(Math.sin(azimuth), floor + elevation, Math.cos(azimuth)); s.controls.update();
      for (const [i, cube] of bar.cubes.entries()) {
        const dry = mask(signals[i], false), wet = mask(signals[i], true);
        // Exclude the table mirror and include the full area reached by the old
        // displaced outline. Bounds are projected from the physical glass.
        const box = new Box3().setFromObject(s.bs.glassMesh);
        const yMax = new Vector3(0, box.min.y + 0.015, 0).project(s.camera).y;
        const bottomRow = Math.ceil((1 - yMax) * 0.5 * canvas.height);
        let both = 0, either = 0;
        for (let k = 0; k < Math.min(dry.length, bottomRow * canvas.width); k++) { both += dry[k] & wet[k]; either += dry[k] | wet[k]; }
        results.push({ azimuth, cube: i, area: either, overlap: both / either });
      }
    }
    return results;
  });
  console.table(results);
  assert.ok(results.every(m => m.area > 100 && m.overlap > 0.95), 'Submerged cube silhouette moved relative to the exposed cube');
} finally {
  await browser.close();
}
