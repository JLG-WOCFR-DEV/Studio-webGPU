import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';
const browser = await chromium.launch(launchOptions());
const width=Number(process.env.BENCH_WIDTH??900), height=Number(process.env.BENCH_HEIGHT??600);
const output=process.env.BENCH_OUTPUT??'shots/render-modes-benchmark.json';
const surfaces=(process.env.BENCH_SURFACES??'studio,lab').split(',');
const report = { date: new Date().toISOString(), viewport: [width,height], dpr: 1,
  protocol: 'Native WebGPU, one test page at a time, AB then BA, 32 completed warm frames + 2s rAF warmup, 4s rAF frames, 3 batches of 32 frames with GPU queue fence. Frozen wet simulation. No simulated canvas. Other desktop GPU activity not isolated.',
  runs: [], errors: [] };
try {
  for (const surface of surfaces) for (let round = 0; round < 2; round++) {
    for (const mode of round === 0 ? ['standard','advanced'] : ['advanced','standard']) {
      const file = surface === 'studio' ? mode === 'standard' ? 'studio' : 'studio-advanced' : mode === 'standard' ? 'local' : 'lab-advanced';
      const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor:1 });
      page.on('pageerror', e => { report.errors.push(e.message); console.error(e.message); });
      page.on('console', m => { if (m.type() === 'error' && !m.location().url.endsWith('/favicon.ico')) { report.errors.push(m.text()); console.error(m.text().slice(0,300)); } });
      await page.goto(`http://localhost:${process.env.PORT ?? 5193}/dist/${file}.html?noloop&nots&givre=0.4&aa=off&mode=custom&gi=off`);
      await page.waitForFunction(() => document.documentElement.dataset.ready || document.documentElement.dataset.error, null,{timeout:180000});
      assert.equal(await page.evaluate(() => document.documentElement.dataset.error), undefined);
      const setup = await page.evaluate(async surface => {
        const s = surface === 'studio' ? __studio : __lab;
        window.benchGPU = []; s.renderer.backend.device.addEventListener('uncapturederror',e=>benchGPU.push(e.error.message));
        const adapter = await navigator.gpu.requestAdapter({powerPreference:'high-performance'});
        const device = { vendor: adapter.info.vendor, architecture:adapter.info.architecture, device:adapter.info.device, description:adapter.info.description };
        if (surface === 'studio') {
          s.controls.enableDamping = false;
          s.camera.position.set(.9,.6,1.4); s.controls.target.set(0,.48,0); s.controls.update();
          s.bs.setFrost(.4); s.bs.setFog(.2); s.bs.setShow(true,true); s.bs.wet.clear();
          for(let i=0;i<1200;i++) s.bs.simulate(1/60,s.camera,s.renderer.domElement.height);
          s.bs.image.configure({ssr:true,traa:true,coatSSR:true,dof:false,bloom:false}); await s.bs.image.prepare();
        } else {
          s.setScene('bouteille'); s.setMode('custom'); s.state.wet.auto=false;
          s.setCamera([1.5,1.1,2.1],[0,.5,0]);
          s.setImage({on:true,ssr:true,traa:true,dof:false,bloom:false});
          s.renderOnce(); await s.image.prepare();
        }
        return { device, width:s.renderer.domElement.width, height:s.renderer.domElement.height,
          camera:s.camera.position.toArray(), flags:(surface==='studio'?s.bs.image:s.image).currentFlags,
          drops:surface==='studio'?s.bs.wet.drops.length:null, frost:surface==='studio'?s.bs.wet.params.frost:null };
      },surface);
      for (const scene of surface === 'studio' ? ['wet','metal'] : ['bottle']) {
        const data = await page.evaluate(async ({surface,scene}) => {
          const s = surface === 'studio' ? __studio : __lab, queue=s.renderer.backend.device.queue;
          if(scene==='metal') {
            s.bs.setPlate({color:0xb8b8bc,roughness:.32,metalness:1,clearcoat:.02,clearcoatRoughness:.3,repeat:1,envColor:0x3c3c40,maps:null});
            s.bs.stage.puddle.setVolume(0);s.camera.position.set(1.3,.75,2);s.controls.target.set(0,.45,0);s.controls.update();
          }
          const render=()=>surface==='studio'?s.render():s.renderOnce();
          for(let k=0;k<32;k++){render();await queue.onSubmittedWorkDone();}
          async function raf(ms) {
            const intervals=[];let start=null,prev=null;
            await new Promise(resolve=>{function frame(t){if(start===null)start=t;if(prev!==null)intervals.push(t-prev);prev=t;render();if(t-start>=ms)resolve();else requestAnimationFrame(frame);}requestAnimationFrame(frame);});
            await queue.onSubmittedWorkDone();return intervals;
          }
          await raf(2000);const intervals=await raf(4000);
          const batches=[];
          for(let k=0;k<3;k++){const start=performance.now();for(let i=0;i<32;i++)render();await queue.onSubmittedWorkDone();batches.push((performance.now()-start)/32);}
          const sorted=[...intervals].sort((a,b)=>a-b),mean=intervals.reduce((a,b)=>a+b,0)/intervals.length;
          return { fps:1000/mean, frameP95:sorted[Math.floor(sorted.length*.95)], intervals, batchMs:batches,
            completeFrameMs:[...batches].sort((a,b)=>a-b)[1], gpuErrors:benchGPU, visibility:document.visibilityState };
        },{surface,scene});
        assert.deepEqual(data.gpuErrors,[]);assert.equal(data.visibility,'visible');
        report.runs.push({surface,mode,round,scene,setup,...data});
        fs.writeFileSync(output,JSON.stringify(report,null,2));
        console.log(`${surface}/${scene} ${mode} #${round+1}: ${data.fps.toFixed(1)} FPS · ${data.completeFrameMs.toFixed(2)} ms/frame complete · p95 ${data.frameP95.toFixed(1)} ms`);
      }
      await page.close();
    }
  }
  assert.deepEqual(report.errors,[]);
} finally { await browser.close(); }
