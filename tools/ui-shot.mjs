import { open, writePNG } from './harness.mjs';
import fs from 'node:fs';
import { execFileSync } from 'node:child_process';
const [w, h, name, setup] = [+process.argv[2], +process.argv[3], process.argv[4], process.argv[5] || ''];
const { browser, page } = await open({ w, h });
if (setup) await page.evaluate((s) => { const L = window.__lab; const o = JSON.parse(s); if (o.mode) L.setMode(o.mode); if (o.scene) L.setScene(o.scene); if (o.preset) L.applyPreset(o.preset); if (o.thumbs) L.state.thumbs = true; if (o.open) document.getElementById('panel-toggle').click(); }, setup);
await page.evaluate(async () => { window.__lab.renderOnce(); await window.__lab.renderer.backend.device.queue.onSubmittedWorkDone(); });
const { w: cw, h: ch, b64 } = await page.evaluate(() => window.__readCanvas());
writePNG('shots/_canvas.png', cw, ch, Buffer.from(b64, 'base64'));
const rect = await page.evaluate(() => { const r = document.getElementById('canvas-host').getBoundingClientRect(); return [r.left, r.top, r.width, r.height]; });
await page.screenshot({ path: 'shots/_ui.png' });
execFileSync('python3', ['-c', `
from PIL import Image
ui=Image.open('shots/_ui.png').convert('RGB'); c=Image.open('shots/_canvas.png').convert('RGB')
x,y,w,h=${JSON.stringify(rect)}
c=c.resize((int(round(w)),int(round(h))))
base=Image.new('RGB', ui.size); base.paste(c,(int(round(x)),int(round(y))))
# l'UI (overlays) par-dessus : on reprend les pixels de l'UI hors fond de viewport
import numpy as np
u=np.array(ui).astype(int); b=np.array(base).astype(int)
bg=np.array([0x15,0x17,0x1b])
mask=(np.abs(u-bg).sum(axis=2)<6)
inside=np.zeros(mask.shape,bool); inside[int(y):int(y+h), int(x):int(x+w)]=True
out=np.where((mask&inside)[...,None], b, u)
Image.fromarray(out.astype('uint8')).save('shots/${name}.png')
`]);
await browser.close();
console.log('ok', name);
