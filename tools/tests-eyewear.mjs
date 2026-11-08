import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';
const out='shots/maui-jim-v4';fs.mkdirSync(out,{recursive:true});
const ids=['maui-hookipa-ultra-g','maui-puali','maui-hookipa','maui-mavericks'];
const browser=await chromium.launch(launchOptions()), errors=[],results=[];
try{
  const page=await browser.newPage({viewport:{width:1400,height:1000}});
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error'&&!/404|net::ERR/.test(m.text()))errors.push(m.text());});
  const mobileOnly=process.argv.includes('--mobile');
  for(const variant of mobileOnly?['studio-advanced']:['studio','studio-advanced']) for(const id of mobileOnly?['maui-puali']:ids){
    await page.goto(`http://localhost:${process.env.PORT??5187}/dist/${variant}.html?objet=${id}&noloop&nots`);
    await page.waitForFunction(()=>document.documentElement.dataset.ready==='1',null,{timeout:120000});
    const result=await page.evaluate(async()=>{
      const s=__studio,b=s.bs;s.seek(0);s.controls.enableDamping=false;
      s.camera.position.set(.48,b.stage.socleTop+.32,.94);s.controls.target.set(0,b.stage.socleTop+.09,-.04);s.controls.update();
      b.image.configure({...b.image.currentFlags,dof:false,traa:false});await b.image.prepare();
      for(let i=0;i<10;i++)s.render();await s.renderer.backend.device.queue.onSubmittedWorkDone();
      const cap=b.root.getObjectByName('capot');
      return {id:b.object.id,category:document.querySelector('#o-category')?.value,selected:document.querySelector('#o-model').value,finite:Array.from(b.glassMesh.geometry.attributes.position.array).every(Number.isFinite),parts:cap.children.length+1,medium:b.glass.glass.medium.enabled.value,canOpen:s.manipulation.canOpen,frameTransmission:cap.material.transmission,glassIor:b.glass.ior};
    });
    assert.equal(result.id,id);assert.equal(result.selected,id);assert.equal(result.finite,true);assert.ok(result.parts>=3);assert.equal(result.medium,0);assert.equal(result.canOpen,false);
    await page.screenshot({path:`${out}/${variant}-${id}.png`});results.push({variant,...result});console.log('PASS',variant,id);
  }
  await page.click('#more');
  assert.equal(await page.locator('#p-model button').count(),4);
  await page.click('#p-model button[data-value="maui-puali"]');
  await page.waitForFunction(()=>document.documentElement.dataset.ready==='1'&&__studio.bs.object?.id==='maui-puali',null,{timeout:120000});
  await page.setViewportSize({width:390,height:844});
  await page.reload();
  await page.waitForFunction(()=>document.documentElement.dataset.ready==='1',null,{timeout:120000});
  assert.ok(await page.evaluate(()=>Math.abs(__studio.camera.aspect-innerWidth/innerHeight)<.01));
  await page.evaluate(async()=>{__studio.seek(0);for(let i=0;i<12;i++)__studio.render();await __studio.renderer.backend.device.queue.onSubmittedWorkDone();});
  const fit=await page.evaluate(async()=>{
    const {Vector3}=await import('three/webgpu'),s=__studio,p=new Vector3();let maxX=0,maxY=0;
    for(const root of [s.bs.glassMesh,s.bs.root.getObjectByName('capot')])root.traverse(o=>{
      if(!o.isMesh)return;const a=o.geometry.attributes.position;
      for(let i=0;i<a.count;i++){p.fromBufferAttribute(a,i).applyMatrix4(o.matrixWorld).project(s.camera);maxX=Math.max(maxX,Math.abs(p.x));maxY=Math.max(maxY,Math.abs(p.y));}
    });return {maxX,maxY};
  });
  assert.ok(fit.maxX<.95 && fit.maxY<.9,JSON.stringify(fit));
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await page.screenshot({path:`${out}/mobile.png`});
  await page.goto(`http://localhost:${process.env.PORT??5187}/dist/studio.html?objet=loupe&noloop&nots`);
  await page.waitForFunction(()=>document.documentElement.dataset.ready==='1',null,{timeout:120000});
  assert.equal(await page.evaluate(()=>__studio.object),'loupe');
  await page.goto(`http://localhost:${process.env.PORT??5187}/dist/studio.html?modele=studio&noloop&nots`);
  await page.waitForFunction(()=>document.documentElement.dataset.ready==='1',null,{timeout:120000});
  assert.equal(await page.evaluate(()=>__studio.object),null);
  assert.equal(await page.evaluate(()=>__studio.manipulation.canOpen),true);
  assert.deepEqual(errors,[]);
  fs.writeFileSync(`${out}/${mobileOnly?'mobile-results':'results'}.json`,JSON.stringify({results,menu:true,mobile:true,fit,existingLoupeAndBottle:true,errors},null,2));
}finally{await browser.close();}

