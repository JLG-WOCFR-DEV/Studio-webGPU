import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';
const browser=await chromium.launch(launchOptions()),result={scenes:[],errors:[]};
try {
  const page=await browser.newPage({viewport:{width:900,height:600}});
  page.on('pageerror',e=>result.errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error'&&!m.location().url.endsWith('/favicon.ico'))result.errors.push(m.text());});
  await page.goto(`http://localhost:${process.env.PORT??5193}/dist/lab-advanced.html?nots&noloop`);
  await page.waitForFunction(()=>document.documentElement.dataset.reflections==='advanced'||document.documentElement.dataset.error,null,{timeout:180000});
  assert.equal(await page.evaluate(()=>document.documentElement.dataset.error),undefined);
  await page.evaluate(()=>{window.gpuErrors=[];__lab.renderer.backend.device.addEventListener('uncapturederror',e=>gpuErrors.push(e.error.message));});
  for(const scene of ['boule','bouteille','vitre']) for(const mode of ['custom','native']) {
    const r=await page.evaluate(async({scene,mode})=>{
      const l=__lab,{DataUtils}=await import('three/webgpu');l.setScene(scene);l.setMode(mode);
      if(mode==='custom')l.setWet({on:true,frost:.4,auto:false});
      for(let i=0;i<16;i++){l.renderOnce();await l.renderer.backend.device.queue.onSubmittedWorkDone();}
      const rt=l.image.scenePass.renderTarget,data=await l.renderer.readRenderTargetPixelsAsync(rt,0,0,rt.width,rt.height);
      let bad=0,peak=0;for(let i=0;i<data.length;i++){const v=DataUtils.fromHalfFloat(data[i]);if(!Number.isFinite(v))bad++;if(i%4<3)peak=Math.max(peak,v);}
      return {bad,peak,gi:l.state.gi,ssr:l.image.reflections.enabled.value,bakes:l.image.reflections.bakeCount,errors:gpuErrors};
    },{scene,mode});
    assert.equal(r.bad,0);assert.ok(r.peak>0);assert.equal(r.gi,true);assert.equal(r.ssr,1);assert.deepEqual(r.errors,[]);
    result.scenes.push({scene,mode,...r});console.log(scene,mode,'PASS');
  }
  await page.getByRole('radio',{name:'Comparer',exact:true}).click();
  await page.waitForURL('**/local.html?*');await page.waitForFunction(()=>document.documentElement.dataset.ready,null,{timeout:180000});
  assert.equal(await page.evaluate(()=>__lab.state.mode),'split');
  assert.deepEqual(result.errors,[]);fs.writeFileSync('shots/lab-advanced-results.json',JSON.stringify(result,null,2));
}finally{await browser.close();}
