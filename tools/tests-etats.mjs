// Parcours de changement d'état (audit du 2026-11-01), appelés par tools/tests.mjs (ou seuls : node tools/tests-etats.mjs,
// serveur lancé sur PORT). Les tests d'image ne voient pas ces défauts : courses asynchrones, imports refusés, destructions.
// E1-E2 : serveur de développement (dossier temporaire, aucun serveur requis). E3-E6 : pipeline d'image et ordonnanceur,
// dans Node, compilateur différé contrôlé. E7-E10 : page Studio dans Chrome, contexte WebGPU natif (sans le
// remplacement du harnais : Mutracer configure son propre canevas).
import { chromium } from 'playwright';
import { build } from 'esbuild';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { launchOptions } from './harness.mjs';

const PROJECT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const freePort = () => new Promise((resolve) => {
  const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});
const get = (port, target) => new Promise((resolve) => {
  const req = http.get({ hostname: '127.0.0.1', port, path: target }, (res) => {
    let body = ''; res.on('data', (c) => body += c);
    res.on('end', () => resolve({ status: res.statusCode, body }));
  });
  req.on('error', (e) => resolve({ error: e.code }));
  req.setTimeout(3000, () => req.destroy());
});

/** E1-E2 : racine `site/` à côté d'un voisin `site-voisin/` (même préfixe : le cas qui passait le contrôle par préfixe). */
async function serverTests(rec) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'glass-serve-'));
  fs.mkdirSync(path.join(tmp, 'site', 'dossier'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'site-voisin'));
  fs.writeFileSync(path.join(tmp, 'site', 'index.html'), 'racine');
  fs.writeFileSync(path.join(tmp, 'site-voisin', 'secret.txt'), 'voisin');
  const port = await freePort();
  const server = spawn(process.execPath, [path.join(PROJECT, 'tools/serve.mjs'), path.join(tmp, 'site'), String(port)], { stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    await new Promise((resolve, reject) => { server.stdout.once('data', resolve); server.once('exit', (c) => reject(new Error(`serveur arrêté au démarrage (${c})`))); });
    const voisin = await get(port, '/..%2fsite-voisin%2fsecret.txt');
    const remontee = await get(port, '/../site-voisin/secret.txt');
    const fichier = await get(port, '/index.html');
    rec('E1', 'Serveur : un dossier voisin au nom préfixé par la racine (/..%2fsite-voisin/…) n’est pas servi ; un fichier de la racine l’est',
      voisin.status === 404 && remontee.status === 404 && fichier.status === 200 && fichier.body === 'racine',
      { voisin: voisin.status ?? voisin.error, remontee: remontee.status ?? remontee.error, fichier: fichier.status ?? fichier.error });
    const malforme = await get(port, '/%');
    const dossier = await get(port, '/dossier');
    const apres = await get(port, '/index.html');
    await new Promise((r) => setTimeout(r, 100));
    rec('E2', 'Serveur : une URL malformée (/%) et un dossier (/dossier) reçoivent une réponse HTTP d’erreur, le serveur continue de servir',
      malforme.status === 400 && dossier.status === 404 && apres.status === 200 && server.exitCode === null,
      { malforme: malforme.status ?? malforme.error, dossier: dossier.status ?? dossier.error, apres: apres.status ?? apres.error, sortie: server.exitCode });
  } finally {
    server.kill();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** E3-E6 : composants dans Node (three/webgpu se charge sans GPU ; le renderer est un double avec compileAsync). */
async function componentTests(rec) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'glass-etats-'));
  const outfile = path.join(tmp, 'bundle.mjs');
  try {
    await build({
      stdin: { contents: "export { ImagePipeline } from './src/render/pipeline.ts'; export { FrameScheduler } from './src/render/FrameScheduler.ts'; export { Scene, PerspectiveCamera } from 'three/webgpu';", resolveDir: PROJECT },
      bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'silent',
    });
    const { ImagePipeline, FrameScheduler, Scene, PerspectiveCamera } = await import(pathToFileURL(outfile).href);
    const off = { ssr: false, traa: false, dof: false, bloom: false };
    /** Renderer dont chaque compilation attend qu'on la résolve (ou la rejette) à la main. */
    const deferred = () => {
      const pending = [];
      return { pending, renderer: { compileAsync() { return new Promise((resolve, reject) => pending.push({ resolve, reject })); } } };
    };
    const flush = () => new Promise((r) => setTimeout(r, 0));

    // E3 : reconfiguration pendant la compilation, avec et sans second prepare().
    {
      const { pending, renderer } = deferred();
      const p = new ImagePipeline(renderer, new Scene(), new PerspectiveCamera());
      p.configure(off);
      const a = p.prepare();
      p.configure({ ...off, bloom: true });
      const b = p.prepare();
      pending[0].resolve(); await flush();
      const apresAncienne = p.ready;
      pending[1]?.resolve();
      await Promise.all([a, b]);
      const avecSecond = { compilations: pending.length, memePromesse: a === b, pretApresAncienne: apresAncienne, pret: p.ready };

      const q = deferred();
      const p2 = new ImagePipeline(q.renderer, new Scene(), new PerspectiveCamera());
      p2.configure(off);
      const c = p2.prepare();
      p2.configure({ ...off, bloom: true });
      q.pending[0].resolve(); await flush();
      const apresAncienne2 = p2.ready;
      q.pending[1]?.resolve();
      await c;
      const sansSecond = { compilations: q.pending.length, pretApresAncienne: apresAncienne2, pret: p2.ready };
      rec('E3', 'Pipeline : un graphe reconfiguré pendant une compilation ne devient prêt qu’après sa propre compilation (avec ou sans second prepare)',
        avecSecond.compilations === 2 && !avecSecond.pretApresAncienne && avecSecond.pret && sansSecond.compilations === 2 && !sansSecond.pretApresAncienne && sansSecond.pret,
        { avecSecond, sansSecond });
    }

    // E4 : échec de compilation, puis nouvelle tentative (même graphe, puis graphe reconfiguré).
    {
      const { pending, renderer } = deferred();
      const p = new ImagePipeline(renderer, new Scene(), new PerspectiveCamera());
      p.configure(off);
      const first = p.prepare();
      pending[0].reject(new Error('compilation injectée'));
      const erreur = await first.then(() => null, (e) => e.message);
      const again = p.prepare();
      pending[1]?.resolve();
      await again.catch(() => {});
      const memeGraphe = p.ready;
      p.configure({ ...off, bloom: true });
      const third = p.prepare();
      pending[2]?.resolve();
      await third.catch(() => {});
      rec('E4', 'Pipeline : après un échec de compilation (erreur remontée), une nouvelle tentative recompile et le pipeline redevient prêt',
        erreur === 'compilation injectée' && memeGraphe && p.ready && pending.length === 3,
        { erreur, compilations: pending.length, pretMemeGraphe: memeGraphe, pretReconfigure: p.ready });
    }

    // E5 : la cible MRT de la passe de scène (créée par le pipeline) est détruite avec lui.
    {
      const p = new ImagePipeline(deferred().renderer, new Scene(), new PerspectiveCamera());
      p.configure(off);
      let destructions = 0;
      p.scenePass.renderTarget.addEventListener('dispose', () => destructions++);
      p.dispose();
      rec('E5', 'Pipeline : dispose() détruit la cible MRT de la passe de scène (une destruction)', destructions === 1, { destructions });
    }

    // E6 : une passe désactivée garde les changements de ses dépendances pour sa réactivation.
    {
      const s = new FrameScheduler();
      let input = 0, enabled = true, runs = 0;
      s.track('input', () => [input]);
      s.add('pass', { deps: ['input'], enabled: () => enabled, run: () => runs++ });
      s.run();
      enabled = false; input = 1; s.run();
      enabled = true; s.run();
      const reactivee = runs;
      s.run();
      rec('E6', 'Ordonnanceur : une dépendance changée pendant la désactivation d’une passe la fait tourner à la réactivation (2 exécutions), puis plus',
        reactivee === 2 && runs === 2, { executionsReactivation: reactivee, executionsApres: runs });
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

/** E7-E10 : page Studio. Chaque test qui détruit ou retarde un module a sa propre page (cache de module, scène détruite). */
async function studioTests(rec, logsAll) {
  const url = `http://localhost:${process.env.PORT ?? 5173}/dist/studio.html?nots&noloop&nossr`;
  const browser = await chromium.launch(launchOptions());
  /** Erreurs console attendues : filtre du harnais (open), plus l'image invalide que E9 importe exprès. */
  let expected = /TUNNEL|404|experimental/;
  const page0 = async () => {
    const page = await browser.newPage({ viewport: { width: 480, height: 320 } });
    page.on('console', (m) => { if (m.type() === 'error' && !expected.test(m.text())) logsAll.push(`[error] ${m.text().slice(0, 400)}`); });
    page.on('pageerror', (e) => logsAll.push(`[pageerror] ${e.message}`));
    await page.goto(url);
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 120000 });
    return page;
  };
  /** Exporte l'étiquette courante (bouton de la page) et renvoie le texte du fichier. */
  const exportLabel = async (page) => {
    const dl = page.waitForEvent('download');
    await page.locator('#l-export').evaluate((el) => el.click());
    return fs.readFileSync(await (await dl).path(), 'utf8');
  };
  const importLabel = async (page, name, text) => {
    await page.locator('#l-import').setInputFiles({ name, mimeType: 'application/json', buffer: Buffer.from(text) });
    await page.waitForFunction(() => document.getElementById('l-status').textContent !== '', null, { timeout: 10000 });
    return page.evaluate(() => document.getElementById('l-status').textContent);
  };
  const PIXEL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==';
  try {
    // E7 : bascules rapides de Mutracer pendant un premier chargement retardé du module.
    {
      const page = await page0();
      let release, requested;
      const gate = new Promise((r) => release = r), arrived = new Promise((r) => requested = r);
      await page.route('**/@meimu/mutracer/lib/main.js', async (route) => { requested(); await gate; await route.continue(); });
      let r;
      try {
        await page.evaluate(() => { window.__starts = [window.__studio.pt.setActive(true)]; });
        await Promise.race([arrived, new Promise((_, reject) => setTimeout(() => reject(new Error('module mutracer non demandé')), 15000))]);
        await page.evaluate(async () => { await window.__studio.pt.setActive(false); window.__starts.push(window.__studio.pt.setActive(true)); });
        release();
        await page.evaluate(() => Promise.all(window.__starts));
        const pendant = await page.evaluate(() => ({ canevas: document.querySelectorAll('.pt-canvas').length, actif: window.__studio.pt.active }));
        await page.evaluate(() => window.__studio.pt.setActive(false));
        const apres = await page.evaluate(() => {
          let proxys = 0;
          window.__studio.scene.traverse((o) => { if (o.name.startsWith('pt-')) proxys++; });
          return { canevas: document.querySelectorAll('.pt-canvas').length, proxys };
        });
        r = { pendant, apres };
      } catch (e) { r = { plantage: String(e.message ?? e).slice(0, 200) }; }
      rec('E7', 'Mutracer : activer, couper puis réactiver pendant le premier chargement du module donne une seule session ; à l’arrêt, ni canevas ni objet pt-* dans la scène',
        !r.plantage && r.pendant.canevas === 1 && r.pendant.actif && r.apres.canevas === 0 && r.apres.proxys === 0, r);
      await page.close();
    }

    // E8 : aller-retour export → import pour zéro, un et plusieurs calques (calques identiques, message de réussite).
    {
      const page = await page0();
      const base = await page.evaluate(() => window.__studio.label.layers);
      const cas = [];
      for (const n of [0, 1, base.length]) {
        await page.evaluate((layers) => window.__studio.label.set(layers), base.slice(0, n));
        const avant = await page.evaluate(() => window.__studio.label.layers);
        const text = await exportLabel(page);
        await page.evaluate(() => window.__studio.label.set([]));
        await page.evaluate(() => { document.getElementById('l-status').textContent = ''; });
        const message = await importLabel(page, `aller-retour-${n}.json`, text);
        const apres = await page.evaluate(() => window.__studio.label.layers);
        cas.push({ calques: avant.length, fidele: JSON.stringify(apres) === JSON.stringify(avant), message });
      }
      rec('E8', `Étiquette : export puis import fidèles pour 0, 1 et ${base.length} calques (y compris l’étiquette vide)`,
        base.length > 1 && cas.every((c) => c.fidele && !/illisible/.test(c.message)), { cas });
      await page.close();
    }

    // E9 : un import refusé (image invalide après une valide, puis police invalide) ne change rien.
    {
      const page = await page0();
      expected = /TUNNEL|404|experimental|ERR_INVALID_URL/;
      const etat = () => page.evaluate(() => ({
        calques: JSON.stringify(window.__studio.label.layers),
        stockage: JSON.stringify(Object.keys(localStorage).sort().map((k) => [k, localStorage.getItem(k)])),
        polices: document.fonts.size,
      }));
      await page.evaluate(() => localStorage.setItem('studio.etiquette.image.audit-partage', 'ancienne'));
      const base = await page.evaluate(() => window.__studio.label.layers);
      const avant = await etat();
      const imageCassee = await importLabel(page, 'partiel.json', JSON.stringify({ format: 'studio-etiquette', version: 1, layers: base, images: { 'audit-partage': PIXEL, 'audit-casse': 'data:image/png;base64,casse' } }));
      const apresImage = await etat();
      await page.evaluate(() => { document.getElementById('l-status').textContent = ''; });
      const policeCassee = await importLabel(page, 'police.json', JSON.stringify({ format: 'studio-etiquette', version: 1, layers: base, images: { 'audit-partage': PIXEL }, fonts: { x: { label: 'Audit', data: 'AAAA' } } }));
      const apresPolice = await etat();
      const inchange = (e) => e.calques === avant.calques && e.stockage === avant.stockage && e.polices === avant.polices;
      rec('E9', 'Étiquette : un import refusé (image invalide après une valide, police invalide) laisse calques, polices et sauvegarde identiques, et le dit',
        inchange(apresImage) && inchange(apresPolice) && /illisible/.test(imageCassee) && /illisible/.test(policeCassee),
        { imageCassee, policeCassee, inchangeImage: inchange(apresImage), inchangePolice: inchange(apresPolice) });
      await page.close();
      expected = /TUNNEL|404|experimental/;
    }

    // E10 : destruction de la scène Studio (en dernier : la page n'est plus utilisable après).
    {
      const page = await page0();
      const r = await page.evaluate(() => {
        const s = window.__studio, b = s.bs;
        const appels = { stage: 0, caustics: 0 };
        for (const k of Object.keys(appels)) { const fn = b[k].dispose.bind(b[k]); b[k].dispose = () => { appels[k]++; fn(); }; }
        const env = b.stage.environment;
        b.dispose();
        return { appels, attaches: [b.root, b.stage.group, b.key].filter((o) => o.parent !== null).length, environnement: s.scene.environment === env };
      });
      rec('E10', 'Scène Studio : dispose() détruit décor et caustiques, retire ses groupes et sa lumière de la scène et lui rend son environnement',
        r.appels.stage === 1 && r.appels.caustics === 1 && r.attaches === 0 && !r.environnement, r);
      await page.close();
    }
  } finally {
    await browser.close();
  }
}

/** Renvoie les erreurs des pages Studio (le verdict global de tests.mjs les compte). */
export async function runStateTests(rec) {
  const logsAll = [];
  await serverTests(rec);
  await componentTests(rec);
  await studioTests(rec, logsAll);
  return logsAll;
}

// Exécution seule : node tools/tests-etats.mjs (serveur sur PORT, dist/ construit)
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const results = [];
  const rec = (id, name, pass, detail) => { results.push({ id, name, pass, detail }); console.log(`${pass ? 'PASS' : 'FAIL'}  ${id}  ${name}\n      ${JSON.stringify(detail)}`); };
  const logs = await runStateTests(rec);
  console.log(`\n${results.filter((r) => r.pass).length}/${results.length} PASS`);
  if (logs.length) console.log('Erreurs page :\n' + logs.join('\n'));
  if (results.some((r) => !r.pass) || logs.length) process.exitCode = 1;
}
