// Planche des options de la page Studio → shots/studio-modeles.png : les six modèles de bouteille (rangée du haut, plaque
// laque noire) et les six plaques (rangée du bas, modèle studio), même pose, temps simulé fixe.
// Usage : node tools/studio-models-shot.mjs   (PORT=… pour un autre port ; 5182 par défaut)
import { spawn } from 'node:child_process';
import { open, writePNG } from './harness.mjs';

const port = process.env.PORT ?? '5182';
process.env.PORT = port;
const W = 320, H = 440;
const MODELS = ['studio', 'c9', 'bordelaise', 'alsacienne', 'bourguignonne', 'champenoise'];
const PLATES = ['laque', 'laque-blanche', 'marbre', 'bois', 'beton', 'acier'];

const srv = spawn(process.execPath, ['tools/serve.mjs', '.', port], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 1500));

/** Une vignette : page neuve (le modèle change la géométrie), plaque, 9 s simulées, pose de trois quarts. */
async function tile(model, plate) {
  const { browser, page } = await open({ w: W, h: H, qs: `?nots&noloop&modele=${model}&plaque=${plate}`, file: 'studio.html' });
  const im = await page.evaluate(async () => {
    const S = window.__studio, B = S.bs, q = S.renderer.backend.device.queue;
    S.advance(9, 1 / 30);
    S.seek(9.4);
    S.camera.position.set(1.0, 0.8, 1.42); S.controls.target.set(0, 0.48, 0); S.camera.lookAt(0, 0.48, 0);
    B.image.dofFocus.value = S.camera.position.distanceTo(S.controls.target);
    for (let k = 0; k < 24; k++) { S.render(); await q.onSubmittedWorkDone(); }
    return window.__readCanvas();
  });
  await browser.close();
  return Buffer.from(im.b64, 'base64');
}

try {
  const tiles = [];
  for (const m of MODELS) { tiles.push(await tile(m, 'laque')); console.log('modèle', m); }
  for (const p of PLATES) { tiles.push(await tile('studio', p)); console.log('plaque', p); }
  const cols = 6, rows = 2, out = Buffer.alloc(W * cols * H * rows * 4);
  tiles.forEach((t, k) => {
    const cx = (k % cols) * W, cy = Math.floor(k / cols) * H;
    for (let y = 0; y < H; y++) t.copy(out, ((cy + y) * W * cols + cx) * 4, y * W * 4, (y + 1) * W * 4);
  });
  writePNG('shots/studio-modeles.png', W * cols, H * rows, out);
  console.log('planche : shots/studio-modeles.png');
} finally { srv.kill(); }
