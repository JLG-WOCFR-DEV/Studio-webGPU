// Rebuild the reference against the same surrounding app sources as the candidate.
// Only this iteration's rendering changes are replaced with their saved originals.
import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {build} from 'esbuild';
const archive='../reflections-optimization-v4-2026-11-02';
const replacements=new Map([
 [path.resolve('src/preview/reflections.js'),`${archive}/reflections-before.js`],
 [path.resolve('src/glass/surface.ts'),`${archive}/surface-before.ts`],
]);
const snapshot=new Map();
const html=await fs.readFile('dist/studio-advanced.html','utf8');
for(const variant of ['reference','candidate']){
await build({entryPoints:['src/preview/studio.js'],bundle:true,format:'esm',target:'es2022',
 outfile:`dist/studio-reflections-v4-${variant}.js`,external:['three','three/webgpu','three/tsl','three/addons/*','@meimu/mutracer', '@meimu/mutracer/three'],
 plugins:[{name:'saved-reflections-reference',setup(b){b.onLoad({filter:/\.(js|ts)$/},async args=>{
  const saved=variant==='reference'?replacements.get(args.path):null;
  const file=saved??args.path;
  if(!snapshot.has(file))snapshot.set(file,await fs.readFile(file,'utf8'));
  return {contents:snapshot.get(file),loader:args.path.endsWith('.ts')?'ts':'js',resolveDir:path.dirname(args.path)};
 });}}]});
await fs.writeFile(`dist/studio-reflections-v4-${variant}.html`,html.replace('studio-preview.js',`studio-reflections-v4-${variant}.js`));
}
await fs.writeFile(`${archive}/paired-build-inputs.json`,JSON.stringify([...snapshot].map(([file,contents])=>({file,sha256:createHash('sha256').update(contents).digest('hex')})),null,2));
console.log('Reference and candidate frozen from one shared snapshot of the surrounding app.');
