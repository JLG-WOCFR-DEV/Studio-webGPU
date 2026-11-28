import assert from 'node:assert/strict';
import fs from 'node:fs';
import {chromium} from 'playwright';
import {launchOptions} from './harness.mjs';
const output=process.env.OPT_OUTPUT??'shots/reflections-optimization';fs.mkdirSync(output,{recursive:true});
const variants=(process.env.OPT_VARIANTS??'before,after').split(',');
const cases=(process.env.OPT_CASES??'wet,metal,motion,no-drops,dry').split(',');
const browser=await chromium.launch(launchOptions()),report={runs:[],errors:[]};
try{
 for(const variant of variants){
  const page=await browser.newPage({viewport:{width:Number(process.env.OPT_WIDTH??1280),height:Number(process.env.OPT_HEIGHT??720)},deviceScaleFactor:1});
  page.on('pageerror',e=>{report.errors.push(e.message);console.error(e.message);});
  page.on('console',m=>{if(m.type()==='error'&&!m.location().url.endsWith('/favicon.ico')){report.errors.push(m.text());console.error(m.text().slice(0,400));}});
  const file=variant.startsWith('before')?(process.env.OPT_BEFORE_PAGE??'studio-reflections-before.html'):(process.env.OPT_AFTER_PAGE??'studio-advanced.html');
  await page.goto(`http://localhost:${process.env.PORT??5193}/dist/${file}?noloop&nots&givre=0.4`);
  await page.waitForFunction(()=>document.documentElement.dataset.ready||document.documentElement.dataset.error,null,{timeout:180000});
  assert.equal(await page.evaluate(()=>document.documentElement.dataset.error),undefined);
  await page.evaluate(()=>{
   const s=__studio,b=s.bs;s.controls.enableDamping=false;
   b.setFrost(.4);b.setFog(.2);b.setShow(true,true);b.wet.clear();
   for(let i=0;i<1200;i++)b.simulate(1/60,s.camera,s.renderer.domElement.height);
   window.optGPU=[];s.renderer.backend.device.addEventListener('uncapturederror',e=>optGPU.push(e.error.message));
  });
  await page.addStyleTag({content:'body *{visibility:hidden!important} #canvas-host,#canvas-host canvas{visibility:visible!important}'});
  for(const name of cases){
   const r=await page.evaluate(async name=>{
    const s=__studio,b=s.bs,ref=b.image.reflections,queue=s.renderer.backend.device.queue;
    s.camera.position.set(.9,.6,1.4);s.controls.target.set(0,.48,0);s.controls.update();
    b.setShow(name!=='dry',!['no-drops','dry'].includes(name));
    if(name.startsWith('grain-')){
     b.wet.params.grainCell=({'grain-fine':.0005,'grain-coarse':.08,'grain-seam':.01})[name]??.004;
     b.wet.params.grain=name==='grain-disabled'?0:1;
     b.simulate(0,s.camera,s.renderer.domElement.height);
     if(name==='grain-seam'){s.camera.position.set(-.9,.6,-1.4);s.controls.update();}
    }
    if(name==='metal'){
     b.setPlate({color:0xb8b8bc,roughness:.32,metalness:1,clearcoat:.02,clearcoatRoughness:.3,repeat:1,envColor:0x3c3c40,maps:null});
     s.camera.position.set(1.3,.75,2);s.controls.target.set(0,.45,0);s.controls.update();
    }
    ref.reset();ref.reflections._noiseIndex.value=0;
    if(b.image.traaNode)b.image.traaNode._jitterIndex=0;
    for(let i=0;i<64;i++){
     if(name==='motion'){s.camera.position.x=.9+.2*Math.sin(i*.05);s.controls.update();b.simulate(1/60,s.camera,s.renderer.domElement.height);}
     s.render();await queue.onSubmittedWorkDone();
    }
    const rt=b.image.scenePass.renderTarget,pixels=await s.renderer.readRenderTargetPixelsAsync(rt,0,0,rt.width,rt.height);
    const bytes=new Uint8Array(pixels.buffer,pixels.byteOffset,pixels.byteLength);let bin='';
    for(let i=0;i<bytes.length;i+=32768)bin+=String.fromCharCode(...bytes.subarray(i,i+32768));
    const batches=[];for(let j=0;j<5;j++){const t=performance.now();for(let i=0;i<32;i++)s.render();await queue.onSubmittedWorkDone();batches.push((performance.now()-t)/32);}
    return {base64:btoa(bin),width:rt.width,height:rt.height,batchMs:batches,ms:[...batches].sort((a,b)=>a-b)[2],
     flags:b.image.currentFlags,drops:b.wet.drops.length,drips:b.wet.drips,frost:b.wet.params.frost,errors:optGPU,
     samePass:ref.geometry===ref.source,ssrScale:ref.reflections.resolutionScale,glassCache:!!ref.glassBackdrop};
   },name);
   const {base64,...result}=r;fs.writeFileSync(`${output}/${variant}-${name}.rgba16`,Buffer.from(base64,'base64'));
   assert.deepEqual(result.errors,[]);assert.ok(result.drops>0);
   await page.locator('canvas').first().screenshot({path:`${output}/${variant}-${name}.png`});
   report.runs.push({variant,name,...result});fs.writeFileSync(`${output}/results.json`,JSON.stringify(report,null,2));
   console.log(variant,name,JSON.stringify({...result,batchMs:undefined,flags:undefined}));
  }
  await page.close();
 }
 assert.deepEqual(report.errors,[]);
 // Half-float HDR comparisons include the SSR contribution before photographic post-processing.
 const half=n=>{const e=(n>>10)&31,m=n&1023;return (n&32768?-1:1)*(e===0?2**-14*m/1024:e===31?m?NaN:Infinity:2**(e-15)*(1+m/1024));};
 report.comparisons=[];
 for(const name of cases){
  const before=report.runs.find(r=>r.variant==='before'&&r.name===name),after=report.runs.find(r=>r.variant==='after'&&r.name===name);if(!before||!after)continue;
  const a=fs.readFileSync(`${output}/before-${name}.rgba16`),b=fs.readFileSync(`${output}/after-${name}.rgba16`);
  assert.equal(a.length,b.length);let sum=0,max=0,relative=0,changed=0,n=0,bad=0;
  for(let i=0;i<a.length;i+=2){if((i/2)%4===3)continue;const x=half(a.readUInt16LE(i)),y=half(b.readUInt16LE(i));if(!Number.isFinite(x)||!Number.isFinite(y)){bad++;continue;}const d=Math.abs(x-y);sum+=d;max=Math.max(max,d);relative+=d/Math.max(.1,Math.abs(x));if(d>1e-3)changed++;n++;}
  const metrics={name,mae:sum/n,max,relativeMAE:relative/n,changedFraction:changed/n,bad,gain:1-after.ms/before.ms};
  metrics.bitIdentical=a.equals(b);
  report.comparisons.push(metrics);console.log('COMPARE',JSON.stringify(metrics));assert.equal(bad,0);
  assert.ok(metrics.bitIdentical,`HDR regression in ${name}: optimization must preserve every channel`);
 }
 fs.writeFileSync(`${output}/results.json`,JSON.stringify(report,null,2));
}finally{await browser.close();}
