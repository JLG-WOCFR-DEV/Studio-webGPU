// Gros plans du couvercle de la canette → shots/<préfixe>-<objet>-<vue>.png : vue plongeante (comme la référence de
// l'utilisateur) et trois quarts rasant, canette imprimée dans le bac à glaçons et aluminium brut.
// Usage : node tools/canette-couvercle-shot.mjs [préfixe]   (PORT=… ; 5194 par défaut ; PW_GPU=1 pour le vrai GPU)
import { spawn } from 'node:child_process';
import { open, writePNG } from './harness.mjs';

const prefix = process.argv[2] || 'couvercle';
const port = process.env.PORT ?? '5194';
process.env.PORT = port;
const W = 720, H = 720;
const VIEWS = { plongee: [0.03, 0.2, 0.07], rasant: [0.0, 0.07, 0.2], large: [0.08, 0.5, 0.2], 'large-rasant': [0.0, 0.16, 0.45] };

const srv = spawn(process.execPath, ['tools/serve.mjs', '.', port], { stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 1500));

try {
  for (const objet of ['canette-glacons', 'canette-alu']) {
    const { browser, page, logs } = await open({ w: W, h: H, qs: `?nots&noloop&objet=${objet}`, file: 'studio.html' });
    for (const [vue, off] of Object.entries(VIEWS)) {
      const im = await page.evaluate(async (off) => {
        const S = window.__studio, q = S.renderer.backend.device.queue;
        S.advance(6, 1 / 30);
        const can = S.scene.getObjectByName('canette');
        can.updateMatrixWorld(true);
        const lid = can.localToWorld(new can.position.constructor(0, 0.4412, 0));
        S.camera.position.set(lid.x + off[0], lid.y + off[1], lid.z + off[2]);
        S.controls.target.copy(lid); S.camera.lookAt(lid);
        S.camera.fov = 30; S.camera.updateProjectionMatrix();
        if (S.bs.image?.dofFocus) S.bs.image.dofFocus.value = S.camera.position.distanceTo(lid);
        for (let k = 0; k < 24; k++) { S.render(); await q.onSubmittedWorkDone(); }
        return window.__readCanvas();
      }, off);
      writePNG(`shots/${prefix}-${objet}-${vue}.png`, im.w, im.h, Buffer.from(im.b64, 'base64'));
      console.log('ok', objet, vue);
    }
    console.log(logs.filter((l) => /error/i.test(l)).slice(0, 5).join('\n'));
    await browser.close();
  }
} finally { srv.kill(); }
