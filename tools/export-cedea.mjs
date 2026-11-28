// Export the exact runtime meshes for the editable Blender source, without a second hand-maintained profile.
import { build } from 'esbuild';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const out = path.resolve('sources/cedea-v1');
fs.mkdirSync(out, { recursive: true });
await build({ entryPoints: ['src/studio/cedea.ts'], bundle: true, platform: 'node', format: 'esm', outfile: path.join(out,'cedea-export.mjs'), packages: 'external' });
const c = await import(pathToFileURL(path.join(out,'cedea-export.mjs')));
const mesh = g => ({ positions: Array.from(g.attributes.position.array), uv: Array.from(g.attributes.uv.array), indices: Array.from(g.index.array) });
const models = c.CEDEA_MODELS.map(id => {
  const b = c.createCedeaBottle(id, 4), heel = c.cedeaHeel(id);
  const data = { id, label: c.CEDEA_LABELS[id], profile: b.profile.map(p=>[p.x,p.y]), glass: mesh(b.glass), cap: mesh(b.cap), heel: heel ? mesh(heel.geometry) : null, layers: c.cedeaLayers(id), fill: b.liquid.fillHeight };
  b.glass.dispose(); b.cap.dispose(); heel?.geometry.dispose(); heel?.material.dispose(); return data;
});
fs.writeFileSync(path.join(out,'models.json'), JSON.stringify({estimatedHeightM: .32, sources:['https://cedea.com/enrosadira.php','https://cedea.com/ottopuntouno.php','https://cedea.com/brand/design.php'],models}));
console.log('Exported four CEDEA models for Blender');
