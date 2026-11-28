import { build } from 'esbuild';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const out='sources/maui-jim-v4';fs.mkdirSync(out,{recursive:true});
await build({entryPoints:['src/studio/eyewear.ts'],bundle:true,platform:'node',format:'esm',packages:'external',outfile:`${out}/geometry.mjs`});
const {EYEWEAR,eyewearMeshes,provideEyewearMarks}=await import(`../${out}/geometry.mjs`);
provideEyewearMarks((await import('../src/studio/eyewear-marks.generated.ts')).EYEWEAR_MARKS);
await build({entryPoints:['src/studio/eyewear-materials.ts'],bundle:true,platform:'node',format:'esm',packages:'external',outfile:`${out}/materials.mjs`});
const {EYEWEAR_LENS_LOOK}=await import(`../${out}/materials.mjs`);
function data(g){
  const p=Array.from(g.attributes.position.array), n=Array.from(g.attributes.normal.array);
  assert.ok(p.every(Number.isFinite));assert.ok(n.every(Number.isFinite));
  return {position:p,normal:n,uv:Array.from(g.attributes.uv.array),index:Array.from(g.index.array),...(g.attributes.color?{color:Array.from(g.attributes.color.array)}:{})};
}
const result=[];
for(const spec of EYEWEAR){
  const m=eyewearMeshes(spec.id),lens=data(m.lenses);
  // Each lens is a closed manifold: every indexed edge has two incident faces and positive signed volume.
  const edges=new Map();let volume=0;
  for(let i=0;i<lens.index.length;i+=3){
    const ids=lens.index.slice(i,i+3);
    for(let j=0;j<3;j++){const a=ids[j],b=ids[(j+1)%3],key=a<b?`${a},${b}`:`${b},${a}`;edges.set(key,(edges.get(key)??0)+1);}
    const [a,b,c]=ids.map(j=>lens.position.slice(j*3,j*3+3));
    volume+=(a[0]*(b[1]*c[2]-b[2]*c[1])+a[1]*(b[2]*c[0]-b[0]*c[2])+a[2]*(b[0]*c[1]-b[1]*c[0]))/6;
  }
  assert.ok([...edges.values()].every(v=>v===2),'closed lenses');assert.ok(volume>0,'outward normals');
  const look=spec.kind==='aviator'?EYEWEAR_LENS_LOOK.bronze:EYEWEAR_LENS_LOOK.blue;
  result.push({spec,volume,parts:[{name:'Verres',geometry:lens,material:{...look,transmission:spec.kind==='aviator'?look.transmission:.28}},...m.parts.map(p=>({...p,geometry:data(p.geometry)}))]});
  console.log(spec.sku, 'closed lenses', lens.index.length/3,'triangles; full model',result.at(-1).parts.reduce((n,p)=>n+p.geometry.index.length/3,0));
}
fs.writeFileSync(`${out}/meshes.json`,JSON.stringify(result));
const previous=JSON.parse(fs.readFileSync('sources/maui-jim-v3/meshes.json'));
const changed=['Monture et branches','Charnières et vis','Fentes de vis et marquages sombres'];let preserved=0;
for(let k=0;k<result.length;k++)for(const part of previous[k].parts){
  if(changed.includes(part.name))continue;
  const current=result[k].parts.find(p=>p.name===part.name);
  assert.ok(JSON.stringify(current.geometry)===JSON.stringify(part.geometry),'V3 lenses and unrelated detail geometry preserved');preserved++;
}
fs.writeFileSync(`${out}/geometry-preservation.json`,JSON.stringify({passed:true,comparedTo:'maui-jim-v3/meshes.json',models:result.length,preservedParts:preserved,changedParts:changed,added:['Charnières articulées','Pattes de fixation des charnières'],attributes:['position','normal','uv','index','color']},null,2));
fs.writeFileSync(`${out}/specifications.json`,JSON.stringify({unit:'mm',studioUnitsPerMetre:4,accuracy:'Photo reconstruction, not industrial CAD. Lens thickness, wrap radii and hardware estimated. No optical polarization simulation.',models:EYEWEAR,sources:[
 'https://www.mauijim.com/en-hk/shop/sunglasses/rimless/ho-okipa-ultra-g.html?variantCode=B336-02A',
 'https://www.mauijim.com/US/en_US/shop/sunglasses/rectangular/p%C5%AB-ali?variantCode=B363-14',
 'https://www.mauijim.com/fr-fr/boutique/lunettes-de-soleil/rimless/ho-okipa.html?variantCode=B407-03',
 'https://www.mauijim.com/shop/sunglasses/aviator/mavericks?variantCode=HS264-16'],referenceManifest:'references.json',uncertainty:'Ho’okipa webpage gives 64/14/140, height 39; FW26 PDF differs. Mavericks follows current official page (60/13/135, height 49), not the older 2017 bulletin. Spherical wrap, thickness, hinge dimensions and lettering remain estimates. Script lettering uses Segoe Script, not the exact proprietary signature.'},null,2));

