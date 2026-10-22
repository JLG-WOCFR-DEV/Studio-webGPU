import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';
const opts = launchOptions(); if (process.env.BIN) opts.executablePath = process.env.BIN;
if (process.argv.length > 3) opts.args = process.argv.slice(3); if (process.argv[2] === 'headful') opts.headless = false;
const b = await chromium.launch(opts);
const p = await b.newPage(); const t0 = Date.now();
p.on('console', (m) => console.log(((Date.now()-t0)/1000).toFixed(1), m.text().slice(0, 160)));
p.on('pageerror', (e) => console.log('ERR', e.message));
await p.goto('http://localhost:5173/public/' + (process.env.PAGE || 'raw.html') + ''); await p.waitForTimeout(7000); await b.close();
