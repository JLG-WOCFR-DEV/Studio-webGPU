import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';
const out='shots/cedea-v1'; fs.mkdirSync(out,{recursive:true});
const models=['cedea-enrosadira-naturale','cedea-enrosadira-frizzante','cedea-81-naturale','cedea-81-frizzante'];
const browser=await chromium.launch(launchOptions());
const errors=[], results=[], checks={};
try {
  const page=await browser.newPage({viewport:{width:1200,height:950}});
  page.on('pageerror',e=>errors.push(e.message));
  page.on('console',m=>{if(m.type()==='error'&&!/404|net::ERR/.test(m.text())) errors.push(m.text());});
  // Existing custom soda labels must not replace a newly selected CEDEA bottle.
  for(const model of models) {
    await page.goto(`http://localhost:${process.env.PORT??5173}/dist/studio.html?modele=${model}&noloop&nots&givre=0&buee=0&gouttes=0`);
    await page.waitForFunction(()=>document.documentElement.dataset.ready==='1',null,{timeout:120000});
    const data=await page.evaluate(async model=>{
      const s=__studio;
      s.seek(0);s.controls.enableDamping=false;
      s.camera.position.set(1.12,.82,2.25);s.controls.target.set(0,.56,0);s.controls.update();
      s.bs.image.configure({...s.bs.image.currentFlags,dof:false,traa:false});await s.bs.image.prepare();
      for(let i=0;i<14;i++)s.render();
      await s.renderer.backend.device.queue.onSubmittedWorkDone();
      const b=s.bs, md=b.glass.glass.medium;
      const atlas=document.createElement('canvas');atlas.width=2048;atlas.height=2048;
      const ac=atlas.getContext('2d'),d=b.label;
      for(const shift of [-1,0,1])ac.drawImage(b.labelLayers.ink.image,(d.u0+shift)*2048,(1-d.v0-d.dv)*2048,d.du*2048,d.dv*2048);
      return {model,info:s.bottleInfo(model),drink:b.drink,co2:s.state().co2,foam:md.foamThickness.value,
        texts:s.label.layers.map(l=>l.text), finite:Array.from(b.glassMesh.geometry.attributes.position.array).every(Number.isFinite),
        selected:document.querySelector('#o-model').value,
        decal:b.label, ink:b.labelLayers.ink.image.toDataURL('image/png'),atlas:atlas.toDataURL('image/png')};
    },model);
    assert.equal(data.selected,model);assert.equal(data.drink,'eau');assert.equal(data.foam,0);assert.ok(data.finite);
    assert.equal(data.co2,model.endsWith('naturale')?0:.35);
    assert.ok(data.texts.includes(model.includes('enrosadira')?'Cedea':'8.1'));
    assert.equal(data.info.axeBas,0);assert.equal(data.info.axeHaut,0);
    assert.ok(data.info.remplissage<data.info.capBas);
    fs.writeFileSync(`sources/cedea-v1/${model}-ink.png`,Buffer.from(data.ink.split(',')[1],'base64'));
    fs.writeFileSync(`sources/cedea-v1/${model}-atlas.png`,Buffer.from(data.atlas.split(',')[1],'base64'));
    delete data.ink;delete data.atlas;
    await page.screenshot({path:`${out}/${model}.png`});
    // The real opening control must remove the cap and keep the clear medium.
    await page.evaluate(()=>{__studio.setHandling(true);__studio.manipulation.uncork();});
    await page.evaluate(()=>__studio.advance(.1,1/60));
    const open=await page.evaluate(()=>__studio.manipulation.state);
    assert.equal(open.opened,true);
    await page.evaluate(()=>__studio.manipulation.reset());
    results.push(data);
    console.log('PASS',model);
  }
  // Pour using actual pointer interaction, then verify reset and a model change from the UI.
  await page.evaluate(()=>{__studio.setHandling(true);__studio.manipulation.uncork();__studio.manipulation.tiltMode=true;});
  const point=await page.evaluate(async()=>{
    const {Box3,Vector3}=await import('three/webgpu');
    const p=new Box3().setFromObject(__studio.bs.glassMesh).getCenter(new Vector3()).project(__studio.camera);
    const r=__studio.renderer.domElement.getBoundingClientRect();return {x:r.left+(p.x+1)*r.width/2,y:r.top+(1-p.y)*r.height/2};
  });
  await page.mouse.move(point.x,point.y);await page.mouse.down();
  await page.mouse.move(point.x+260,point.y,{steps:12});
  await page.evaluate(()=>__studio.advance(2,1/60));
  const poured=await page.evaluate(()=>__studio.manipulation.state);
  assert.ok(poured.remaining<.98,'open water bottle pours when tilted');
  await page.mouse.up();await page.evaluate(()=>__studio.manipulation.reset());
  assert.equal(await page.evaluate(()=>__studio.manipulation.state.remaining),1);
  checks.pouringAndReset=true;
  console.log('PASS water pouring and reset');
  await page.keyboard.press('Escape');
  await page.click('#more');await page.click('#p-model button[data-value="studio"]');
  await page.waitForFunction(()=>document.documentElement.dataset.ready==='1'&&__studio.bs.bottle.model==='studio',null,{timeout:120000});
  assert.equal(await page.evaluate(()=>__studio.bs.drink),'soda');
  await page.click('#more');await page.click('#p-model button[data-value="cedea-enrosadira-naturale"]');
  await page.waitForFunction(()=>document.documentElement.dataset.ready==='1'&&__studio.bs.bottle.model==='cedea-enrosadira-naturale',null,{timeout:120000});
  assert.equal(await page.evaluate(()=>__studio.bs.drink),'eau');
  assert.equal(await page.evaluate(()=>__studio.state().co2),0);
  await page.setViewportSize({width:390,height:844});
  await page.evaluate(async()=>{ __studio.seek(0);for(let i=0;i<12;i++)__studio.render();await __studio.renderer.backend.device.queue.onSubmittedWorkDone(); });
  await page.screenshot({path:`${out}/mobile.png`});
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  checks.modelNavigation=true;checks.mobileLayout=true;
  console.log('PASS soda/water menu navigation and mobile layout');
  assert.deepEqual(errors,[]);
} finally { await browser.close();fs.writeFileSync(`${out}/results.json`,JSON.stringify({results,checks,errors},null,2)); }
