import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';

const out = 'shots/first-grab-' + Date.now();
fs.mkdirSync(out, { recursive: true });
const browser = await chromium.launch(launchOptions());
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('http://127.0.0.1:' + (process.env.PORT || 5173) + '/dist/studio.html', { waitUntil:'domcontentloaded' });
  await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, {timeout:120000});
  const report = await page.evaluate(() => ({
    readyObservedMs:performance.now(), backend:__studio.renderer.backend.isWebGPUBackend,
    adapter:__studio.renderer.backend.device?.adapterInfo?.architecture, steps:[]
  }));
  assert.ok(report.backend);
  for (const pass of [1,2]) {
    const point = await page.evaluate(async () => {
      const { Box3, Vector3 } = await import('three/webgpu');
      const s = __studio, v = new Box3().setFromObject(s.bs.glassMesh).getCenter(new Vector3()).project(s.camera);
      const r = s.renderer.domElement.getBoundingClientRect();
      return { x:r.left+(1+v.x)*r.width/2, y:r.top+(1-v.y)*r.height/2 };
    });
    await page.mouse.move(point.x,point.y);
    await page.evaluate(() => {
      document.addEventListener('pointerdown', () => {
        window.grabTimes = [performance.now()];
        const tick = () => { window.grabTimes.push(performance.now()); window.grabFrame = requestAnimationFrame(tick); };
        window.grabFrame = requestAnimationFrame(tick);
      }, {once:true,capture:true});
    });
    const profiler = process.env.GRAB_PROFILE ? await page.context().newCDPSession(page) : null;
    if (profiler) { await profiler.send('Profiler.enable'); await profiler.send('Profiler.start'); }
    await page.mouse.down();
    await page.keyboard.down('Shift');
    await page.mouse.move(point.x + 115, point.y - 45, {steps:12});
    await page.keyboard.up('Shift');
    await page.waitForFunction(() => __studio.manipulation.state.held && __studio.manipulation.state.normal[1] < .96);
    const stats = await page.evaluate(() => {
      cancelAnimationFrame(window.grabFrame);
      const t = window.grabTimes, intervals=t.slice(1).map((v,i)=>v-t[i]).sort((a,b)=>a-b);
      return {frames:intervals.length, firstFrameMs:t[1]-t[0], worstMs:intervals.at(-1),p95Ms:intervals[Math.ceil(.95*intervals.length)-1],normal:__studio.manipulation.state.normal};
    });
    assert.ok(stats.frames > 1);
    if (profiler) {
      const {profile} = await profiler.send('Profiler.stop');
      fs.writeFileSync(out+'/grab-'+pass+'.cpuprofile',JSON.stringify(profile));
      await profiler.detach();
    }
    report.steps.push(stats);
    if(pass===1) await page.screenshot({path:out+'/rotation.png'});
    await page.mouse.up();
    await page.waitForFunction(()=>!__studio.manipulation.state.held);
    await page.keyboard.press('Escape');
    await page.waitForFunction(()=>!__studio.manipulation.state.enabled);
  }
  report.rest = await page.evaluate(async () => {
    const intervals = [];
    let last = await new Promise(requestAnimationFrame);
    for (let i=0;i<45;i++) {
      const now = await new Promise(requestAnimationFrame);
      intervals.push(now-last); last=now;
    }
    intervals.sort((a,b)=>a-b);
    return {medianMs:intervals[22],p95Ms:intervals[42],worstMs:intervals.at(-1)};
  });
  report.errors = errors;
  fs.writeFileSync(out+'/report.json',JSON.stringify(report,null,2));
  console.log(out,report);
  assert.deepEqual(errors,[]);
} finally { await browser.close(); }
