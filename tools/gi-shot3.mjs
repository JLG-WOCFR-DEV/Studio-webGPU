import { open, snap } from './harness.mjs';
const qs = process.argv[2]; const tag = process.argv[3]; const caus = process.argv[4] === '1'; const conv = process.argv[5] === '1';
const { browser, page } = await open({ w: 400, h: 250, qs });
await page.evaluate((n) => { globalThis.__warm = n; }, Number(process.argv[6] ?? 0));
await page.evaluate(async ([c, cv]) => { const L = window.__lab; L.setCaustics(c); L.setMode('custom'); L.setScene('atelier'); if (cv) await L.convergeGI(5); L.setGI(false); L.setCamera([1.2, 3.6, 4.6], [0, 0.3, 0]); for (let i = 0; i < (globalThis.__warm ?? 0); i++) L.renderOnce(); }, [caus, conv]);
await snap(page, `/tmp/claude-0/-home-claude/b8df4fcf-5543-5972-abbf-b228f75888b3/scratchpad/s-${tag}.png`);
await browser.close();
