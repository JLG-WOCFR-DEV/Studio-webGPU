import fs from 'node:fs';
import assert from 'node:assert/strict';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Box3, Vector3 } from 'three';
const dir='sources/maui-jim-v4';
const specs=JSON.parse(fs.readFileSync(`${dir}/specifications.json`));
const results=[];
for(const d of specs.models){
  const b=fs.readFileSync(`${dir}/${d.id}.glb`);
  const gltf=await new GLTFLoader().parseAsync(b.buffer.slice(b.byteOffset,b.byteOffset+b.byteLength),'');
  assert.equal(gltf.scenes.length,1,'only the model scene');
  let meshes=0,triangles=0,coloredMeshes=0;
  gltf.scene.traverse(o=>{if(o.isMesh){meshes++;assert.ok(!/Cube/.test(o.name));assert.ok(Array.from(o.geometry.attributes.position.array).every(Number.isFinite));triangles+=(o.geometry.index?.count??o.geometry.attributes.position.count)/3;}});
  gltf.scene.traverse(o=>{if(o.isMesh && o.geometry.attributes.color){coloredMeshes++;assert.ok(o.material.vertexColors,'vertex colour material survives export');assert.ok(Array.from(o.geometry.attributes.color.array).every(Number.isFinite));}});
  if(d.id==='maui-mavericks')assert.equal(coloredMeshes,2,'bronze lens gradient and tortoiseshell tips survive export');
  const size=new Box3().setFromObject(gltf.scene).getSize(new Vector3());
  assert.ok(meshes>=6 && meshes<=10);assert.ok(size.x>.12 && size.x<.18,'metric frame width');assert.ok(size.y>.035 && size.y<.065,'Y-up metric height');assert.ok(size.z>.10 && size.z<.19,'temples exported');
  results.push({id:d.id,bytes:b.length,meshes,triangles,coloredMeshes,dimensionsMetres:size.toArray()});
  console.log('PASS GLB',d.sku,meshes,'parts',triangles,'triangles');
}
fs.writeFileSync(`${dir}/export-validation.json`,JSON.stringify({passed:true,results},null,2));

