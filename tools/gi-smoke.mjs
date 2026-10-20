import { chromium } from 'playwright';
const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium-1194/chrome-linux/chrome', args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=swiftshader', '--use-webgpu-adapter=swiftshader'] });
const p = await b.newPage();
await p.addInitScript(() => { const o = GPUTexture.prototype.createView; GPUTexture.prototype.createView = function (d) { if (d && typeof d.swizzle === 'string') { d = { ...d }; delete d.swizzle; } return o.call(this, d); };
  const og = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (t, o2) { if (t !== 'webgpu') return og.call(this, t, o2); const c = this; return { canvas: c, _c: null, _t: null, configure(x) { this._c = x; }, unconfigure() {}, getConfiguration() { return this._c; }, getCurrentTexture() { if (!this._t || this._t.width !== c.width || this._t.height !== c.height) this._t = this._c.device.createTexture({ size: [c.width, c.height], format: this._c.format, usage: 0x10 | 0x01 | 0x04 | 0x02 }); return this._t; } }; }; });
const logs = []; p.on('console', (m) => logs.push(m.type() + ' ' + m.text().slice(0, 600))); p.on('pageerror', (e) => logs.push('ERR ' + e.message));
await p.goto('http://localhost:5173/dist/gi-test.html');
await p.waitForFunction(() => document.title === 'ready', null, { timeout: 120000 }).catch(() => {});
const step = process.argv[2] ?? 'all';
const out = await p.evaluate(async (step) => { if (step === 'dbg') globalThis.__bakeDebug = 1;
  const g = window.__gi; const r = {};
  const t0 = performance.now();
  g.setScene('floor'); g.update(1); await g.done(); r.firstMs = performance.now() - t0;
  g.update(20); await g.done();
  r.stats = g.stats();
  const [nx, ny] = r.stats.counts; const mid = Math.floor(nx / 2) + nx * (1 + ny * Math.floor(r.stats.counts[2] / 2));
  r.probeUp = await g.readProbe(mid, [0, 1, 0]); r.probeDown = await g.readProbe(mid, [0, -1, 0]);
  g.setGI(true); r.floorGI = await g.readFloor([[1.5, 0, 1.5], [0, 0, 2]]); g.setGI(false); r.floorIBL = await g.readFloor([[1.5, 0, 1.5], [0, 0, 2]]);
  r.alb = [await g.readTex('albedo', 500, 500), await g.readTex('albedo', 10, 10), await g.readTex('env', 64, 10), await g.readTex('env', 64, 60)];
  if (step === 'box2') {
    g.setScene('box'); g.update(25); await g.done();
    const [nx, ny] = r.stats.counts; r.near = []; for (let x = 0; x < nx; x++) r.near.push((await g.readProbe(x + nx * (0 + ny * 4), [0, 1, 0]))[0].toFixed(3));
    const pts = [[0.7, 0, 0.7], [1.0, 0, 1.0], [2, 0, 1.5], [-1.5, 0, 1]];
    g.setGI(true); r.b1 = await g.readFloor(pts); g.setGI(false); r.b0 = await g.readFloor(pts); g.setGI(true); r.b2 = await g.readFloor(pts);
  }
  if (step === 'tog') {
    g.setScene('box'); g.update(25); await g.done();
    const pts = [[0.7, 0, 0.7]];
    g.gi.specOccU.value = 0;
    { const [nx, ny] = r.stats.counts; r.corner = []; for (const z of [4, 5]) for (const y of [0, 1]) for (const x of [4, 5]) r.corner.push([x, y, z, (await g.readProbe(x + nx * (y + ny * z), [0, 1, 0]))[0].toFixed(3)].join(',')); }
    g.setGI(true); r.t1 = await g.readFloor(pts); g.setGI(false); r.t0 = await g.readFloor(pts);
    g.gi.enabledU.value = 3; r.t3 = await g.readFloor(pts);
    g.gi.enabledU.value = -2; r.tm = await g.readFloor(pts);
    g.sun.intensity = 2; r.ts = await g.readFloor(pts); g.scene.environmentIntensity = 0.2; r.te = await g.readFloor(pts);
  }
  if (step === 'shader') { r.frag = await g.shader(); }
  if (step === 'conv') { r.seq = []; for (let k = 0; k < 4; k++) { g.update(20); await g.done(); r.seq.push((await g.readProbe(mid, [0, -1, 0]))[0]); } }
  if (step === 'all') {
    g.setScene('box'); g.update(25); await g.done();
    g.setGI(true); r.boxGI = await g.readFloor([[0.65, 0, 0.65], [2.5, 0, 2.5]]); g.setGI(false); r.boxIBL = await g.readFloor([[0.65, 0, 0.65], [2.5, 0, 2.5]]);
    g.sun.intensity = 3; g.setScene('panel'); g.update(25); await g.done();
    g.setGI(true); r.panGI = await g.readFloor([[-1.2, 0, 0.5], [1.8, 0, 0.5]]); g.setGI(false); r.panIBL = await g.readFloor([[-1.2, 0, 0.5], [1.8, 0, 0.5]]);
  }
  return r;
}, step).catch((e) => 'EVAL ERR ' + e.message);
console.log(JSON.stringify(out, null, 0));
console.log(logs.filter((l) => !/TUNNEL|404|experimental|powerPreference/.test(l)).slice(0, 15).join('\n'));
await b.close();
