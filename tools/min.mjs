import { chromium } from 'playwright';
const b = await chromium.launch({ executablePath: '/opt/pw-browsers/chromium-1194/chrome-linux/chrome', args: process.argv.slice(3) });
const p = await b.newPage(); const t0 = Date.now();
await p.addInitScript(() => { const o = GPUTexture.prototype.createView; GPUTexture.prototype.createView = function (d) { if (d && typeof d.swizzle === 'string') { d = { ...d }; delete d.swizzle; } return o.call(this, d); }; });
p.on('console', (m) => console.log(((Date.now()-t0)/1000).toFixed(1), m.text().slice(0, 160)));
await p.goto('http://localhost:5173/public/min.html' + (process.argv[2] || ''));
await p.waitForTimeout(20000); await b.close();
