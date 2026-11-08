import {chromium} from 'playwright';
import {launchOptions} from './harness.mjs';
import fs from 'node:fs';
import assert from 'node:assert/strict';
const out='shots/maui-jim-v3';fs.mkdirSync(out,{recursive:true});
const browser=await chromium.launch(launchOptions());
const page=await browser.newPage({viewport:{width:1400,height:1000}}),errors=[];
page.on('pageerror',e=>errors.push(e.message));
try{
  if(process.argv.includes('--probe')){
  await page.goto(`http://localhost:${process.env.PORT??5190}/dist/studio.html?objet=maui-puali&noloop&nots`);
  await page.waitForFunction(()=>document.documentElement.dataset.ready==='1',null,{timeout:120000});
  await page.evaluate(async()=>{const s=__studio,b=s.bs;s.seek(0);s.controls.enableDamping=false;s.camera.position.set(.48,b.stage.socleTop+.32,.94);s.controls.target.set(0,b.stage.socleTop+.09,-.04);s.controls.update();b.image.configure({...b.image.currentFlags,dof:false,traa:true});await b.image.prepare();});
  for(const mode of ['normal','no-ssr','no-transmission','no-direct']){
    await page.evaluate(async mode=>{const s=__studio,b=s.bs;
      if(mode==='no-ssr'){b.image.configure({...b.image.currentFlags,ssr:false});await b.image.prepare();}
      if(mode==='no-transmission')b.glass.glass.transmission.value=0;
      if(mode==='no-direct')b.setLight({intensity:0});
      for(let i=0;i<32;i++)s.render();await s.renderer.backend.device.queue.onSubmittedWorkDone();
    },mode);
    await page.screenshot({path:`${out}/probe-${mode}.png`});
  }
  assert.deepEqual(errors,[]);
  }else{
    const results=[];
    for(const id of ['maui-puali','maui-mavericks']){
      await page.goto(`http://localhost:${process.env.PORT??5190}/dist/studio.html?objet=${id}&noloop&nots`);
      await page.waitForFunction(()=>document.documentElement.dataset.ready==='1',null,{timeout:120000});
      const material=await page.evaluate(async()=>{
        const s=__studio,b=s.bs,g=b.glass;
        const before=g.colorNode;b.setLabelLayers([]);
        s.seek(0);s.controls.enableDamping=false;
        b.image.configure({...b.image.currentFlags,dof:false,traa:true});await b.image.prepare();
        return {coatingPreserved:before===g.colorNode,hasColor:!!g.colorNode,hasSpecular:!!g.specularColorNode,metalness:g.metalness,roughness:g.roughness,environment:g.envMap.name};
      });
      assert.equal(material.coatingPreserved,true);assert.equal(material.hasColor,true);assert.equal(material.metalness,0);
      if(id==='maui-puali')assert.equal(material.hasSpecular,true);
      const angles={front:[0,.22,1.02],threequarter:[.48,.32,.94],interior:[.25,.32,-1.05]};
      for(const [name,p] of Object.entries(angles)){
        await page.evaluate(async p=>{const s=__studio,b=s.bs;s.camera.position.set(p[0],b.stage.socleTop+p[1],p[2]);s.controls.target.set(0,b.stage.socleTop+.09,-.04);s.controls.update();for(let i=0;i<40;i++)s.render();await s.renderer.backend.device.queue.onSubmittedWorkDone();},p);
        await page.screenshot({path:`${out}/${id}-${name}.png`});
      }
      await page.evaluate(async()=>{const s=__studio;s.bs.setAmbient(.25);s.bs.setLight({intensity:.3,azimuth:-70});for(let i=0;i<40;i++)s.render();await s.renderer.backend.device.queue.onSubmittedWorkDone();});
      await page.screenshot({path:`${out}/${id}-lowlight.png`});
      assert.notDeepEqual(fs.readFileSync(`${out}/${id}-interior.png`),fs.readFileSync(`${out}/${id}-lowlight.png`),'material responds to changed lighting');
      results.push({id,...material,angles:Object.keys(angles),lightResponse:true});
    }
    assert.deepEqual(errors,[]);
    fs.writeFileSync(`${out}/materials-results.json`,JSON.stringify({passed:true,results,errors},null,2));
  }
}finally{await browser.close();}
