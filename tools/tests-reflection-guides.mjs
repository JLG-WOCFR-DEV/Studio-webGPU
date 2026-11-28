import assert from 'node:assert/strict';
import fs from 'node:fs';
import {chromium} from 'playwright';
import {launchOptions} from './harness.mjs';
const browser=await chromium.launch(launchOptions()),report={runs:[],errors:[]};
try {
 for(const variant of ['before','after']){
  const page=await browser.newPage({viewport:{width:2560,height:1440},deviceScaleFactor:1});
  page.on('pageerror',e=>report.errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error'&&!m.location().url.endsWith('/favicon.ico'))report.errors.push(m.text());});
  const file=variant==='before'?'studio-reflections-v4-reference':'studio-reflections-v4-candidate';
  await page.goto(`http://localhost:${process.env.PORT??5193}/dist/${file}.html?noloop&nots&givre=.4`);
  await page.waitForFunction(()=>document.documentElement.dataset.ready,null,{timeout:180000});
  await page.evaluate(()=>{window.guideErrors=[];__studio.renderer.backend.device.addEventListener('uncapturederror',e=>guideErrors.push(e.error.message));});
  for(const [width,height]of [[2560,1440],[641,359]]){
   await page.setViewportSize({width,height});
   const row=await page.evaluate(async()=>{
    const s=__studio,b=s.bs,r=b.image.reflections,q=s.renderer.backend.device.queue;
    s.controls.enableDamping=false;r.reset();r.reflections._noiseIndex.value=0;b.image.traaNode._jitterIndex=0;
    for(let i=0;i<32;i++){s.render();await q.onSubmittedWorkDone();}
    const guides=r.reflections.depthNode.passNode.getRenderTarget();
    const hash=async data=>[...new Uint8Array(await crypto.subtle.digest('SHA-256',data))].map(x=>x.toString(16).padStart(2,'0')).join('');
    const depth=await s.renderer.readRenderTargetPixelsAsync(guides,0,0,guides.width,guides.height,0);
    const normal=await s.renderer.readRenderTargetPixelsAsync(guides,0,0,guides.width,guides.height,1);
    const describe=rt=>rt.textures.map(t=>{const gpu=s.renderer.backend.get(t).texture;
     return {name:t.name,width:gpu.width,height:gpu.height,format:gpu.format};});
    return {source:describe(r.source.renderTarget),guides:describe(guides),grain:r.grainHash?describe(r.grainHash.target):[],depth:await hash(depth),normal:await hash(normal),finite:depth.every(Number.isFinite),errors:guideErrors};
   });
   assert.deepEqual(row.errors,[]);assert.equal(row.finite,true);
   report.runs.push({variant,width,height,...row});
  }
  const released=await page.evaluate(async()=>{const s=__studio,b=s.bs,r=b.image.reflections,textures=[...r.reflections.depthNode.passNode.getRenderTarget().textures,...(r.grainHash?.target.textures??[])];b.dispose();await s.renderer.backend.device.queue.onSubmittedWorkDone();return textures.every(t=>!s.renderer.backend.has(t));});
  assert.equal(released,true);await page.close();
 }
 const bytesPerPixel={'rgba16float':8,'rgba32float':16,'rgba8unorm':4};
 const bytes=row=>[...row.source,...row.guides,...row.grain].reduce((sum,t)=>{assert.ok(bytesPerPixel[t.format],t.format);return sum+t.width*t.height*bytesPerPixel[t.format];},0);
 report.comparisons=[];
 for(const width of [2560,641]){
  const before=report.runs.find(r=>r.variant==='before'&&r.width===width),after=report.runs.find(r=>r.variant==='after'&&r.width===width);
  assert.equal(after.depth,before.depth,'Depth/selected UV must be bit-identical');
  assert.equal(after.normal,before.normal,'Normals/roughness must be bit-identical');
  assert.equal(before.source.length-after.source.length,1);assert.equal(before.guides.length-after.guides.length,1);
  const savedBytes=bytes(before)-bytes(after),expected=4*(width*before.height+before.guides[0].width*before.guides[0].height)-after.grain.reduce((n,t)=>n+t.width*t.height*bytesPerPixel[t.format],0);
  assert.equal(savedBytes,expected);report.comparisons.push({width,height:before.height,savedBytes,savedMiB:savedBytes/2**20});
 }
 assert.deepEqual(report.errors,[]);fs.writeFileSync('shots/reflections-v4-guides-tests.json',JSON.stringify(report,null,2));
 console.log('PASS reflection guides: exact guides, even/odd resize, measured texture saving, disposal',report.comparisons);
}finally{await browser.close();}
