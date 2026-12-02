// Avec tools/run-tests.mjs. Une image fixe ne révèle pas les sauts de réfraction
// dans les facettes. Observe le verre en gros plan pendant six petits pas de caméra.
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';

const browser = await chromium.launch(launchOptions());
try {
  for (const [object, roi] of [
    ['prisme', { x: 315, y: 300, w: 275, h: 250 }],
    ['cube', { x: 310, y: 530, w: 430, h: 103 }],
  ]) {
    const page = await browser.newPage({ viewport: { width: 1000, height: 720 } });
    await page.goto(`http://localhost:${process.env.PORT ?? 5173}/dist/studio.html?objet=${object}&noloop&res=1`);
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 180000 });
    const result = await page.evaluate(async ({ object, roi }) => {
      const s = window.__studio;
      await s.bs.image.prepare();
      s.advance(0.1);
      const target = s.bs.glassMesh.position.clone();
      if (object === 'prisme') target.y += 0.17;
      s.camera.position.copy(target).add(target.clone().set(0.52, 0.22, 1.24));
      s.controls.target.copy(target);
      s.controls.update();
      const crop = new OffscreenCanvas(roi.w, roi.h).getContext('2d', { willReadFrequently: true });
      const peaks = { fixed: 0, moving: 0 };
      let previous, range = 0;
      for (let frame = 0; frame < 19; frame++) {
        const moving = frame >= 13;
        if (moving) s.camera.position.x += 0.0015;
        s.camera.lookAt(target);
        s.camera.updateMatrixWorld();
        s.render();
        if (frame < 8) continue;
        crop.drawImage(s.renderer.domElement, roi.x, roi.y, roi.w, roi.h, 0, 0, roi.w, roi.h);
        const pixels = crop.getImageData(0, 0, roi.w, roi.h).data;
        let dark = 255, bright = 0, jumps = 0;
        for (let i = 0; i < pixels.length; i += 4) {
          dark = Math.min(dark, pixels[i]);
          bright = Math.max(bright, pixels[i]);
          if (previous && (Math.abs(pixels[i] - previous[i]) > 16 ||
            Math.abs(pixels[i+1] - previous[i+1]) > 16 || Math.abs(pixels[i+2] - previous[i+2]) > 16)) jumps++;
        }
        const phase = moving ? 'moving' : 'fixed';
        peaks[phase] = Math.max(peaks[phase], jumps / (roi.w * roi.h));
        range = bright - dark;
        previous = pixels;
      }
      return { ...peaks, range };
    }, { object, roi });
    console.log(object, result);
    assert.ok(result.range > 50, 'le recadrage doit contenir du verre éclairé');
    assert.ok(result.fixed < 0.01 && result.moving < 0.03, 'sauts de couleur entre images consécutives');
    await page.close();
  }
} finally {
  await browser.close();
}
