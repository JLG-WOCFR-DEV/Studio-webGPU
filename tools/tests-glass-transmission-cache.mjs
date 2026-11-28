import assert from 'node:assert/strict';
import fs from 'node:fs';
import {chromium} from 'playwright';
import {launchOptions} from './harness.mjs';
const browser=await chromium.launch(launchOptions()),report={cases:[],errors:[]};
try {
 for(const limited of [false,true]) {
  const page=await browser.newPage({viewport:{width:900,height:600},deviceScaleFactor:1});
  page.on('pageerror',e=>report.errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error'&&!m.location().url.endsWith('/favicon.ico'))report.errors.push(m.text());});
  if(limited)await page.addInitScript(()=>{
   const request=navigator.gpu.requestAdapter.bind(navigator.gpu);
   navigator.gpu.requestAdapter=async options=>{const adapter=await request(options);return new Proxy(adapter,{get(target,key){
    if(key==='limits')return new Proxy(target.limits,{get(limits,name){return name==='maxColorAttachmentBytesPerSample'?32:Reflect.get(limits,name,limits);}});
    const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
   }});};
  });
  await page.goto(`http://localhost:${process.env.PORT??5193}/dist/studio-advanced.html?noloop&nots&givre=.4`);
  await page.waitForFunction(()=>document.documentElement.dataset.ready||document.documentElement.dataset.error,null,{timeout:180000});
  assert.equal(await page.evaluate(()=>document.documentElement.dataset.error),undefined);
  const result=await page.evaluate(async()=>{
   const s=__studio,b=s.bs,r=b.image.reflections,q=s.renderer.backend.device.queue;
   const THREE=await import('three/webgpu');const errors=[];s.renderer.backend.device.addEventListener('uncapturederror',e=>errors.push(e.error.message));
   s.controls.enableDamping=false;s.camera.position.set(.9,.6,1.4);s.controls.target.set(0,.48,0);s.controls.update();
   b.setFrost(.4);b.setFog(.2);b.setShow(true,true);b.wet.clear();for(let i=0;i<1200;i++)b.simulate(1/60,s.camera,s.renderer.domElement.height);
   async function capture(){r.reset();r.reflections._noiseIndex.value=0;b.image.traaNode._jitterIndex=0;
    for(let i=0;i<64;i++){s.render();await q.onSubmittedWorkDone();}
    const rt=b.image.scenePass.renderTarget,data=await s.renderer.readRenderTargetPixelsAsync(rt,0,0,rt.width,rt.height);
    return [...new Uint8Array(await crypto.subtle.digest('SHA-256',data))].map(x=>x.toString(16).padStart(2,'0')).join('');
   }
   const normal=await capture(),before=r.beforeRender;
   r.beforeRender=()=>{before();r.glassCacheSafe.value=0;};const uncached=await capture();r.beforeRender=before;
   let data=null;
   if(r.glassBackdrop){const rt=r.source.renderTarget,index=rt.textures.indexOf(r.glassBackdrop.value);
    const pixels=await s.renderer.readRenderTargetPixelsAsync(rt,0,0,rt.width,rt.height,index);
    data={float32:pixels instanceof Float32Array,finite:pixels.every(Number.isFinite),nonzero:pixels.reduce((n,v)=>n+(v!==0),0)};
   }
   b.glass.transparent=true;b.glass.needsUpdate=true;for(let i=0;i<8;i++){s.render();await q.onSubmittedWorkDone();}
   const blendedSafe=r.glassCacheSafe.value;b.glass.transparent=false;b.glass.needsUpdate=true;
   s.render();await q.onSubmittedWorkDone();const restoredSafe=r.glassCacheSafe.value;
   const group=new THREE.Group(),geometry=new THREE.BufferGeometry(),material=new THREE.MeshBasicNodeMaterial();group.visible=false;
   for(let i=0;i<2050;i++)group.add(new THREE.Mesh(geometry,material));s.scene.add(group);r.beforeRender();const overflowSafe=r.glassCacheSafe.value;
   s.scene.remove(group);geometry.dispose();material.dispose();
   const texture=r.glassBackdrop?.value,enabled=!!texture;
   b.dispose();await q.onSubmittedWorkDone();const released=!texture||!s.renderer.backend.has(texture);
   return {enabled,normal,uncached,data,blendedSafe,restoredSafe,overflowSafe,released,errors};
  });
  assert.equal(result.enabled,!limited);assert.equal(result.normal,result.uncached,'The cached and original transmission must be identical');
  assert.equal(result.blendedSafe,0);assert.equal(result.restoredSafe,1);assert.equal(result.overflowSafe,0);assert.equal(result.released,true);
  if(!limited){assert.equal(result.data.float32,true);assert.equal(result.data.finite,true);assert.ok(result.data.nonzero>100);}
  assert.deepEqual(result.errors,[]);report.cases.push({limited,...result});console.log('PASS transmission cache',limited?'device fallback':'float32 cache');await page.close();
 }
 assert.deepEqual(report.errors,[]);fs.writeFileSync('shots/reflections-v3-cache-tests.json',JSON.stringify(report,null,2));
}finally{await browser.close();}
