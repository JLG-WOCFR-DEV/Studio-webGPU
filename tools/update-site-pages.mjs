// Après npm run build et assemble-artifact.mjs : node tools/update-site-pages.mjs <artefact assemblé> <dist du site>.
// Les textures, les traceurs et les dépendances du site sont déjà servis à côté des pages.
import fs from 'node:fs/promises';
import path from 'node:path';
import { build } from 'esbuild';

const [artifact, site] = process.argv.slice(2);
if (!artifact || !site) throw new Error('Indiquer le dossier de l’artefact assemblé et le dist du site.');
const read = file => fs.readFile(file, 'utf8');
const write = (name, html) => fs.writeFile(path.join(site, name), html);
const standard = await read(path.join(artifact, 'index.html'));
const nav = (await read('dist/studio.html')).match(/<nav class="pages-nav[^]*?<\/style>/)[0];
const mapTag = /<script type="importmap">([^]*?)<\/script>/;
const importsOf = html => JSON.parse(html.match(mapTag)[1]).imports;
const withImports = (html, imports) => html.replace(mapTag, () => `<script type="importmap">${JSON.stringify({ imports })}</script>`);
const imports = importsOf(standard);
Object.assign(imports, {
  'oidn-webgpu': './deps/oidn-webgpu/dist/oidn.js',
  'three-mesh-bvh': './deps/three-mesh-bvh/src/index.js',
  'three-mesh-bvh/webgpu': './deps/three-mesh-bvh/src/webgpu/index.js',
});
for (const url of Object.values(imports)) {
  if (!url.startsWith('./')) throw new Error(`Dépendance non locale : ${url}`);
  await fs.access(path.join(site, url));
}
const studio = withImports(standard, imports).replace('</body>', () => nav + '\n</body>');
await write('index.html', studio);
await write('studio.html', studio);
await write('local.html', (await read('dist/local.html')).replaceAll('/vendor/three-r188/', './three/'));

const preview = path.resolve('dist/three-preview');
const aliases = {
  'three/addons': path.join(preview, 'examples/jsm'),
  'three/examples/jsm': path.join(preview, 'examples/jsm'),
  'three/tsl': path.join(preview, 'build/three.tsl.js'),
  'three/webgpu': path.join(preview, 'build/three.webgpu.js'),
  three: path.join(preview, 'build/three.webgpu.js'),
};
// esbuild suit les imports statiques et dynamiques des deux applications, y compris les modules three modifiés.
// Conserver leur arborescence et les importmaps d'origine garantit une seule instance de three par page.
const scripts = ['studio-preview.js', 'lab-advanced.js'];
const graph = await build({
  entryPoints: scripts.map(name => 'dist/' + name), alias: aliases,
  packages: 'external', bundle: true, format: 'esm', outdir: 'dist', allowOverwrite: true,
  metafile: true, write: false, logLevel: 'warning',
});
for (const input of Object.keys(graph.metafile.inputs)) {
  const relative = path.relative(path.resolve('dist'), path.resolve(input));
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error(`Module extérieur au build : ${input}`);
  const destination = path.join(site, relative);
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.copyFile(input, destination);
}
for (const name of ['LICENSE', 'preview-lock.json']) {
  await fs.copyFile(path.join(preview, name), path.join(site, 'three-preview', name));
}
const shim = standard.match(/<meta charset="utf-8">\s*(<script>[^]*?<\/script>)/)[1];
for (const name of ['studio-advanced.html', 'lab-advanced.html']) {
  const html = await read('dist/' + name);
  const advancedImports = { ...importsOf(html) };
  for (const key of Object.keys(advancedImports)) {
    if (!advancedImports[key].startsWith('./three-preview/')) advancedImports[key] = imports[key];
  }
  if (name === 'studio-advanced.html') advancedImports['jolt-physics'] = imports['jolt-physics'];
  await write(name, withImports(html, advancedImports).replace('<meta charset="utf-8">', () => '<meta charset="utf-8">\n' + shim + '\n<meta name="dragon-url" content="dragon.b64.txt">'));
}
