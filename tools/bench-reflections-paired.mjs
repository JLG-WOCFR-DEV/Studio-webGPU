import fs from 'node:fs';
import assert from 'node:assert/strict';
import {chromium} from 'playwright';
import {launchOptions} from './harness.mjs';
const browser=await chromium.launch(launchOptions()),pages={};
const output=process.env.PAIR_OUTPUT??'shots/reflections-v2-paired.json';
const width=Number(process.env.PAIR_WIDTH??1440),height=Number(process.env.PAIR_HEIGHT??900);
const report={date:new Date().toISOString(),viewport:[width,height],runs:[],errors:[],protocol:'Native WebGPU, full quality, wet animation and camera, precompiled pages. Six AB/BA pairs, 8 completed warm frames, 2s rAF then 5 batches of 16 frames fenced on GPU completion. Other GPU activity not isolated.'};
try{
 for(const [mode,file] of Object.entries({before:process.env.PAIR_BEFORE??'studio-reflections-v1',after:process.env.PAIR_AFTER??'studio-advanced'})){
  const page=await browser.newPage({viewport:{width,height},deviceScaleFactor:1});pages[mode]=page;
  page.on('pageerror',e=>report.errors.push(e.message));
  await page.goto(`http://localhost:${process.env.PORT??5193}/dist/${file}.html?noloop&nots&givre=.4`);
  await page.waitForFunction(()=>document.documentElement.dataset.ready||document.documentElement.dataset.error,null,{timeout:180000});
  assert.equal(await page.evaluate(()=>document.documentElement.dataset.error),undefined);
  await page.evaluate(async()=>{const s=__studio,b=s.bs;s.controls.enableDamping=false;b.setFrost(.4);b.setFog(.2);b.setShow(true,true);s.controls.target.set(0,.48,0);s.camera.position.set(.9,.6,1.4);s.controls.update();
   window.pairErrors=[];s.renderer.backend.device.addEventListener('uncapturederror',e=>pairErrors.push(e.error.message));
   for(let i=0;i<64;i++){s.render();await s.renderer.backend.device.queue.onSubmittedWorkDone();}
  });
 }
 for(let round=0;round<6;round++)for(const mode of round%2?['after','before']:['before','after']){
  const page=pages[mode];await page.bringToFront();
  const row=await page.evaluate(async()=>{
   const s=__studio,b=s.bs,q=s.renderer.backend.device.queue;b.wet.clear();s.camera.position.set(.9,.6,1.4);s.controls.update();
   for(let i=0;i<1200;i++)b.simulate(1/60,s.camera,s.renderer.domElement.height);
   b.image.reflections.reset();let elapsed=0;
   const draw=dt=>{elapsed+=dt;s.camera.position.x=.9+.2*Math.sin(elapsed*.5);s.controls.update();b.simulate(dt,s.camera,s.renderer.domElement.height);s.render();};
   for(let i=0;i<8;i++){draw(1/60);await q.onSubmittedWorkDone();}
   let start=null,prev=null;const intervals=[];
   await new Promise(resolve=>{function step(t){if(start===null)start=t;const dt=prev===null?1/60:(t-prev)/1000;if(prev!==null)intervals.push(t-prev);prev=t;draw(Math.min(dt,.1));if(t-start>=2000)resolve();else requestAnimationFrame(step);}requestAnimationFrame(step);});await q.onSubmittedWorkDone();
   const batchMs=[];for(let j=0;j<5;j++){const t=performance.now();for(let i=0;i<16;i++)draw(1/60);await q.onSubmittedWorkDone();batchMs.push((performance.now()-t)/16);}
   return {fps:1000*intervals.length/intervals.reduce((s,x)=>s+x,0),completeFrameMs:[...batchMs].sort((a,b)=>a-b)[2],batchMs,intervals,flags:b.image.currentFlags,errors:pairErrors,drops:b.wet.drops.length,visibility:document.visibilityState};
  });
  assert.deepEqual(row.errors,[]);assert.equal(row.visibility,'visible');assert.ok(row.drops>0);
  report.runs.push({round,mode,...row});fs.writeFileSync(output,JSON.stringify(report,null,2));console.log(round,mode,row.fps.toFixed(1),row.completeFrameMs.toFixed(3));
 }
 assert.deepEqual(report.errors,[]);
 const median=a=>{a.sort((x,y)=>x-y);return (a[2]+a[3])/2;};
 const pairs=Array.from({length:6},(_,round)=>{const a=report.runs.find(x=>x.round===round&&x.mode==='before'),b=report.runs.find(x=>x.round===round&&x.mode==='after');return {round,timeGain:1-b.completeFrameMs/a.completeFrameMs,fpsGain:b.fps/a.fps-1};});
 report.summary={pairs,medianTimeGain:median(pairs.map(x=>x.timeGain)),medianFpsGain:median(pairs.map(x=>x.fpsGain))};
 fs.writeFileSync(output,JSON.stringify(report,null,2));console.log(JSON.stringify(report.summary));
}finally{await browser.close();}
