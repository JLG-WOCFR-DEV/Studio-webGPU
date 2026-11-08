import {chromium} from 'playwright';
import {launchOptions} from './harness.mjs';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const before=process.argv.includes('--before'),out='shots/maui-jim-v4'+(before?'/before':'');fs.mkdirSync(out,{recursive:true});
const specs=JSON.parse(fs.readFileSync('sources/maui-jim-v3/specifications.json')).models;
const browser=await chromium.launch(launchOptions()),errors=[],results=[];
try{
 const page=await browser.newPage({viewport:{width:1400,height:900}});
 page.on('pageerror',e=>errors.push(e.message));
 for(const d of specs){
  await page.goto(`http://localhost:${process.env.PORT??5190}/dist/studio.html?objet=${d.id}&noloop&nots`);
  await page.waitForFunction(()=>document.documentElement.dataset.ready==='1',null,{timeout:120000});
  const info=await page.evaluate(async d=>{
   const {Vector3}=await import('three/webgpu');const s=__studio,b=s.bs;s.seek(0);s.controls.enableDamping=false;
   b.image.configure({...b.image.currentFlags,dof:false,traa:true});await b.image.prepare();
   const x=d.bridge/2+d.w+(d.kind==='full'?2:-1),y=d.h*(d.kind==='full'?.87:d.kind==='aviator'?.69:.76);
   const z=46-(d.radius-Math.sqrt(d.radius*d.radius-x*x-.28*(y-d.h*.5)**2))-1.8;
   b.glassMesh.updateWorldMatrix(true,false);
   const center=new Vector3(x*.004,(y+3)*.004,(z-4)*.004),eye=center.clone().add(new Vector3(.14,.055,.12));
   s.camera.position.copy(eye.applyMatrix4(b.glassMesh.matrixWorld));s.controls.target.copy(center.applyMatrix4(b.glassMesh.matrixWorld));s.controls.update();
   for(let i=0;i<48;i++)s.render();await s.renderer.backend.device.queue.onSubmittedWorkDone();
   const hinge=b.root.getObjectByName('Charnières articulées');
   return {hinge:!!hinge,triangles:hinge?hinge.geometry.index.count/3:0,environment:hinge?.material.envMap?.name};
  },d);
  await page.screenshot({path:`${out}/${d.id}-hinge.png`});
  if(!before)assert.ok(info.hinge&&info.triangles>1000,'actual articulated hinge mesh');
  results.push({id:d.id,...info});
 }
 assert.deepEqual(errors,[]);fs.writeFileSync(`${out}/hinges-results.json`,JSON.stringify({passed:true,results,errors},null,2));
}finally{await browser.close();}
