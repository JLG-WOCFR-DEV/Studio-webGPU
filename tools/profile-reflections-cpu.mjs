import fs from 'node:fs';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {launchOptions} from './harness.mjs';
const browser=await chromium.launch(launchOptions()),report=[];
try{
 for(const file of ['studio-reflections-v1','studio-advanced']){
  const page=await browser.newPage({viewport:{width:1440,height:900},deviceScaleFactor:1});
  await page.goto(`http://localhost:${process.env.PORT??5193}/dist/${file}.html?noloop&nots&givre=.4`);
  await page.waitForFunction(()=>document.documentElement.dataset.ready,null,{timeout:180000});
  await page.evaluate(async()=>{
   const s=__studio,b=s.bs;s.controls.enableDamping=false;s.camera.position.set(.9,.6,1.4);s.controls.target.set(0,.48,0);s.controls.update();
   b.setFrost(.4);b.setFog(.2);b.setShow(true,true);b.wet.clear();for(let i=0;i<1200;i++)b.simulate(1/60,s.camera,s.renderer.domElement.height);
   for(let i=0;i<64;i++){s.render();await s.renderer.backend.device.queue.onSubmittedWorkDone();}
   const {ReflectionProbesNode}=await import('three/addons/tsl/lighting/ReflectionProbesNode.js');
   const update=ReflectionProbesNode.prototype.updateBefore;window.probeCounts={count:0,ms:0};
   ReflectionProbesNode.prototype.updateBefore=function(...args){const t=performance.now();try{return update.apply(this,args);}finally{probeCounts.count++;probeCounts.ms+=performance.now()-t;}};
  });
  const cdp=await page.context().newCDPSession(page);await cdp.send('Profiler.enable');await cdp.send('Profiler.start');
  const times=await page.evaluate(async()=>{const s=__studio,q=s.renderer.backend.device.queue;let cpu=0,wait=0;for(let i=0;i<240;i++){let t=performance.now();s.render();cpu+=performance.now()-t;t=performance.now();await q.onSubmittedWorkDone();wait+=performance.now()-t;}return {cpu:cpu/240,wait:wait/240,probes:probeCounts};});
  const {profile}=await cdp.send('Profiler.stop');fs.writeFileSync(`shots/${file}.cpuprofile`,JSON.stringify(profile));
  const names=new Map(profile.nodes.map(n=>[n.id,n.callFrame.functionName+' '+n.callFrame.url.split('/').at(-1)+':'+n.callFrame.lineNumber]));
  const weights={};profile.samples.forEach((id,i)=>{const name=names.get(id);weights[name]=(weights[name]??0)+profile.timeDeltas[i];});
  const hottest=Object.entries(weights).sort((a,b)=>b[1]-a[1]).slice(0,20);
  report.push({file,...times,hottest});console.log(JSON.stringify(report.at(-1),null,2));await page.close();
 }
 fs.writeFileSync('shots/reflections-v2-cpu.json',JSON.stringify(report,null,2));
}finally{await browser.close();}
