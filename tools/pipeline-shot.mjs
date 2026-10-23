// Captures avant/après du pipeline d'image (C16) : scène « bouteille », givre 0,6, CO₂ 0,4, rétroéclairage 1,5.
//   avant : rendu direct (ACES), sans pipeline.
//   après : pipeline (TRAA, bloom, profondeur de champ sur la cible, réflexions d'écran sur les métaux, AgX).
// Usage : PW_GPU=1 PORT=5180 node tools/run-tests.mjs tools/pipeline-shot.mjs   (le lanceur démarre et arrête son serveur)
// Les réflexions d'écran (SSR) ne compilent pas avec le FXC de Chromium Playwright sous Windows : utiliser
// PW_CHROMIUM=<Chrome installé> (DXC) pour cette capture.
import { open, snap } from './harness.mjs';

const { browser, page, logs } = await open({ w: 1200, h: 675, qs: '?nots&noloop&gi=low&aa=off' });
await page.evaluate(async () => {
  const L = window.__lab;
  L.setMode('custom'); L.setCaustics(true); L.setGI(false); L.setMedium({ on: true });
  L.applyPreset('clair'); L.setScene('bouteille'); L.setStudio({ backlight: 1.5 });
  L.setWet({ on: false, frost: 0.6 }); L.setBubbles({ co2: 0.4 });
  L.setImage({ on: false, tone: 'aces' });
  // Givre : matériau recompilé (attente), puis simulation de la surface (60 pas de 1/30 s) ; bulles : quelques frames.
  await L.renderer.compileAsync(L.scene, L.camera);
  L.wetStep(60, 1 / 30);
  for (let k = 0; k < 20; k++) { L.renderOnce(); await L.renderer.backend.device.queue.onSubmittedWorkDone(); }
});
await snap(page, 'shots/pipeline-avant.png');
await page.evaluate(async () => {
  const L = window.__lab;
  L.setImage({ on: true, traa: true, bloom: true, dof: true, ssr: true, tone: "agx", dofAuto: true, dofAperture: 4 });
  await L.prepareImage();
  for (let k = 0; k < 6; k++) { L.renderOnce(); await L.renderer.backend.device.queue.onSubmittedWorkDone(); }
});
await snap(page, 'shots/pipeline-apres.png');
const errors = logs.filter((l) => /pageerror|\[error\]/.test(l));
console.log(errors.length ? 'Erreurs :\n' + errors.join('\n') : 'Captures écrites : shots/pipeline-avant.png, shots/pipeline-apres.png');
await browser.close();
