// Prépare uniquement les fichiers modifiés par trois PR épinglées. Aucun changement de node_modules.
import fs from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { integrateTRAASwap } from './preview-traa.mjs';

const lock = JSON.parse(await fs.readFile('vendor/preview-lock.json', 'utf8'));
const installed = JSON.parse(await fs.readFile('node_modules/three/package.json', 'utf8')).version;
if (installed !== lock.baseline) throw new Error(`Installer three ${lock.baseline} avant la préparation.`);
const root = 'vendor/three-preview';
const cache = '.cache/preview-upstream';
const hashes = {};
async function upstream(repo, sha, file) {
  const dest = path.join(cache, sha, file);
  try { return await fs.readFile(dest, 'utf8'); } catch {}
  const response = await fetch(`https://raw.githubusercontent.com/${repo}/${sha}/${file}`);
  if (!response.ok) throw new Error(`${response.status}: ${repo}/${sha}/${file}`);
  const data = await response.text();
  await fs.mkdir(path.dirname(dest), { recursive: true });
  await fs.writeFile(dest, data);
  return data;
}
await fs.mkdir(root, { recursive: true });
await fs.copyFile('node_modules/three/LICENSE', `${root}/LICENSE`);
const current = new Map();
for (const recipe of lock.recipes) {
  console.log(`PR #${recipe.pr} @ ${recipe.head}`);
  // Téléchargements bornés : trois fichiers à la fois, source et ancêtre.
  for (let i = 0; i < recipe.files.length; i += 3) {
    const batch = recipe.files.slice(i, i + 3);
    const sources = await Promise.all(batch.map(async f => ({ ...f,
      incoming: f.status === 'removed' ? '' : await upstream(recipe.repo, recipe.head, f.path),
      base: f.status === 'added' ? '' : await upstream('mrdoob/three.js', recipe.base, f.path),
    })));
    for (const f of sources) {
      if (f.status === 'removed') continue; // Les anciens addons restent disponibles, mais ne sont pas importés.
      let ours = current.get(f.path);
      if (ours === undefined) {
        try { ours = await fs.readFile(`node_modules/three/${f.path}`, 'utf8'); } catch { ours = ''; }
      }
      let merged = f.incoming;
      // Le nouveau SSR remplace entièrement ses addons (il reprend aussi les corrections r187).
      const replaceAddon = recipe.pr === 35228 && f.path.startsWith('examples/jsm/');
      if (!replaceAddon && ours !== f.base && ours !== f.incoming) {
        const dir = path.join(cache, 'merge'); await fs.mkdir(dir, { recursive: true });
        await fs.writeFile(`${dir}/ours`, ours);
        await fs.writeFile(`${dir}/base`, f.base);
        await fs.writeFile(`${dir}/theirs`, f.incoming);
        const result = spawnSync('git', ['merge-file', '-p', '--diff3', `${dir}/ours`, `${dir}/base`, `${dir}/theirs`], { encoding: 'utf8' });
        if (result.status !== 0) {
          await fs.writeFile(`${cache}/conflict-${recipe.pr}-${path.basename(f.path)}`, result.stdout);
          throw new Error(`Conflit à résoudre explicitement : PR ${recipe.pr}, ${f.path}`);
        }
        merged = result.stdout;
      }
      if (recipe.pr === 35228 && f.path === 'examples/jsm/tsl/display/TRAANode.js') {
        merged = integrateTRAASwap(merged, await fs.readFile('vendor/r188/TRAANode.js', 'utf8'));
      }
      current.set(f.path, merged);
      const dest = path.join(root, f.path);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.writeFile(dest, merged);
      hashes[f.path] = createHash('sha256').update(merged).digest('hex');
    }
  }
}
await fs.writeFile(`${root}/sha256.json`, JSON.stringify(hashes, null, 2) + '\n');
console.log(`${Object.keys(hashes).length} fichiers préparés, empreintes enregistrées.`);
