import { chromium } from 'playwright';
const b = await chromium.launch({ executablePath: process.env.BIN || '/opt/pw-browsers/chromium-1194/chrome-linux/chrome', args: process.argv.slice(3), headless: process.argv[2] !== 'headful' });
const p = await b.newPage(); const t0 = Date.now();
p.on('console', (m) => console.log(((Date.now()-t0)/1000).toFixed(1), m.text().slice(0, 160)));
p.on('pageerror', (e) => console.log('ERR', e.message));
await p.goto('http://localhost:5173/public/' + (process.env.PAGE || 'raw.html') + ''); await p.waitForTimeout(7000); await b.close();
