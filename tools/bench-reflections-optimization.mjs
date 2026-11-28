import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';

const browser = await chromium.launch(launchOptions());
const output = process.env.OPT_BENCH_OUTPUT??'shots/reflections-optimization-benchmark.json';
const width=Number(process.env.OPT_BENCH_WIDTH??1440),height=Number(process.env.OPT_BENCH_HEIGHT??900);
const report = { date: new Date().toISOString(), viewport: [width,height], dpr: 1,
  protocol: 'Native WebGPU, full default Studio quality including DOF/bloom/TRAA. Precompiled pages, sequential ABBA runs, 2s warmup + 6s rAF, then 5 fenced batches of 32 frames. Animated wet simulation and camera. Other desktop GPU activity not isolated.', runs: [], errors: [] };
const pages = {};
try {
  for (const [mode,file] of Object.entries({before:process.env.OPT_BENCH_BEFORE??'studio-reflections-before',after:process.env.OPT_BENCH_AFTER??'studio-advanced',standard:'studio'})) {
    const page = await browser.newPage({viewport:{width,height},deviceScaleFactor:1});pages[mode]=page;
    page.on('pageerror',e=>report.errors.push(e.message));
    page.on('console',m=>{if(m.type()==='error'&&!m.location().url.endsWith('/favicon.ico'))report.errors.push(m.text());});
    await page.goto(`http://localhost:${process.env.PORT??5193}/dist/${file}.html?noloop&nots&givre=0.4`);
    await page.waitForFunction(()=>document.documentElement.dataset.ready||document.documentElement.dataset.error,null,{timeout:180000});
    assert.equal(await page.evaluate(()=>document.documentElement.dataset.error),undefined);
    await page.evaluate(async()=>{
      const s=__studio,b=s.bs;s.controls.enableDamping=false;
      b.setFrost(.4);b.setFog(.2);b.setShow(true,true);
      window.benchErrors=[];s.renderer.backend.device.addEventListener('uncapturederror',e=>benchErrors.push(e.error.message));
      for(let i=0;i<64;i++){s.render();await s.renderer.backend.device.queue.onSubmittedWorkDone();}
    });
  }
  for(const [round,order] of [['AB',['standard','before','after']],['BA',['after','before','standard']]]) {
    for(const mode of order){
      const page=pages[mode];await page.bringToFront();
      const result=await page.evaluate(async()=>{
        const s=__studio,b=s.bs,q=s.renderer.backend.device.queue;
        b.wet.clear();s.controls.target.set(0,.48,0);s.camera.position.set(.9,.6,1.4);s.controls.update();
        for(let i=0;i<1200;i++)b.simulate(1/60,s.camera,s.renderer.domElement.height);
        b.image.reflections?.reset();let elapsed=0;
        const render=dt=>{elapsed+=dt;s.camera.position.x=.9+.2*Math.sin(elapsed*.5);s.controls.update();b.simulate(dt,s.camera,s.renderer.domElement.height);s.render();};
        for(let i=0;i<32;i++){render(1/60);await q.onSubmittedWorkDone();}
        async function raf(ms){
          let start=null,prev=null;const intervals=[];
          await new Promise(resolve=>{function frame(t){if(start===null)start=t;const dt=prev===null?1/60:(t-prev)/1000;if(prev!==null)intervals.push(t-prev);prev=t;render(Math.min(dt,.1));if(t-start>=ms)resolve();else requestAnimationFrame(frame);}requestAnimationFrame(frame);});
          await q.onSubmittedWorkDone();return intervals;
        }
        await raf(2000);const intervals=await raf(6000),batchMs=[];
        for(let j=0;j<5;j++){const t=performance.now();for(let i=0;i<32;i++)render(1/60);await q.onSubmittedWorkDone();batchMs.push((performance.now()-t)/32);}
        const sorted=[...intervals].sort((a,b)=>a-b);
        return {fps:1000*intervals.length/intervals.reduce((a,b)=>a+b,0),frameP95:sorted[Math.floor(sorted.length*.95)],
          completeFrameMs:[...batchMs].sort((a,b)=>a-b)[2],batchMs,intervals,flags:b.image.currentFlags,
          drops:b.wet.drops.length,frost:b.wet.params.frost,visibility:document.visibilityState,errors:benchErrors};
      });
      assert.equal(result.visibility,'visible');assert.deepEqual(result.errors,[]);assert.ok(result.drops>0);
      report.runs.push({mode,round,...result});fs.writeFileSync(output,JSON.stringify(report,null,2));
      console.log(`${round} ${mode}: ${result.fps.toFixed(1)} FPS, ${result.completeFrameMs.toFixed(2)} ms, p95 ${result.frameP95.toFixed(1)} ms`);
    }
  }
  assert.deepEqual(report.errors,[]);
}finally{await browser.close();}
