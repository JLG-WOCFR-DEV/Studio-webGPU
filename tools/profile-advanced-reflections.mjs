import fs from 'node:fs';
import {chromium} from 'playwright';
import {launchOptions} from './harness.mjs';
const browser=await chromium.launch(launchOptions());
try{
 const page=await browser.newPage({viewport:{width:Number(process.env.PROFILE_WIDTH??1440),height:Number(process.env.PROFILE_HEIGHT??900)},deviceScaleFactor:1});
 page.on('pageerror',e=>console.error(e.message));
 const file=process.env.PROFILE_PAGE??'studio-advanced.html';
 await page.goto(`http://localhost:${process.env.PORT??5193}/dist/${file}?noloop&givre=0.4`);
 await page.waitForFunction(()=>document.documentElement.dataset.ready,null,{timeout:180000});
 const result=await page.evaluate(async()=>{
  const s=__studio,b=s.bs,r=b.image.reflections,renderer=s.renderer;
  s.controls.enableDamping=false;s.camera.position.set(.9,.6,1.4);s.controls.target.set(0,.48,0);s.controls.update();
  b.setFrost(.4);b.setFog(.2);b.setShow(true,true);b.wet.clear();
  for(let i=0;i<1200;i++)b.simulate(1/60,s.camera,renderer.domElement.height);
  const labels=new Map([[r.geometry.renderTarget,'geometry'],[r.source.renderTarget,'source'],[r.beauty.renderTarget,'beauty']]);
  const inspect=(node,name)=>{for(const [key,v]of Object.entries(node??{}))if(v?.isRenderTarget&&!labels.has(v))labels.set(v,name+'.'+key);};
  for(const key of ['reflections','denoiser'])inspect(r[key],key);
  for(const node of b.image.owned??[])inspect(node,node.constructor.name);
  const names=new Map(),samples={};
  const original=renderer.inspector.beginRender.bind(renderer.inspector);
  renderer.inspector.beginRender=(uid,scene,camera,target)=>{
   names.set(uid,labels.get(target)??(target?'other:'+target.textures.map(t=>t.name).join(','):'screen'));original(uid,scene,camera,target);
  };
  const queue=renderer.backend.device.queue;
  for(let i=0;i<32;i++){s.render();await queue.onSubmittedWorkDone();await renderer.resolveTimestampsAsync('render');}
  for(let i=0;i<12;i++){
   names.clear();s.render();await renderer.resolveTimestampsAsync('render');
   const sums={};for(const [uid,ms]of renderer.backend.timestampQueryPool.render.timestamps){const name=names.get(uid);if(name)sums[name]=(sums[name]??0)+ms;}
   for(const [name,ms]of Object.entries(sums))(samples[name]??=[]).push(ms);
  }
  const stages=Object.entries(samples).map(([name,values])=>({name,ms:values.reduce((a,b)=>a+b,0)/values.length})).sort((a,b)=>b.ms-a.ms);
  return {stages,ms:stages.reduce((s,r)=>s+r.ms,0),flags:b.image.currentFlags,drops:b.wet.drops.length,
    glassCache:!!r.glassBackdrop,glassCacheSafe:r.glassCacheSafe?.value};
 });
 fs.writeFileSync(process.env.PROFILE_OUTPUT??'shots/reflections-profile.json',JSON.stringify(result,null,2));console.log(JSON.stringify(result,null,2));
}finally{await browser.close();}
