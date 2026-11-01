import fs from 'node:fs';
import { open, writePNG } from './harness.mjs';
import { runPuddleTest } from './tests-puddle.mjs';
const results = [];
await runPuddleTest((id, name, pass, detail) => {
  results.push({ id, name, pass, detail });
  console.log(`${pass ? 'PASS' : 'FAIL'} ${id}`, JSON.stringify(detail));
  if (!pass) process.exitCode = 1;
}, async options => {
  const context = await open(options);
  const close = context.browser.close.bind(context.browser);
  context.browser.close = async () => {
    const im = await context.page.evaluate(() => window.__readCanvas());
    writePNG(`shots/puddle-${options.qs.includes('&c18') ? 'c18' : 'current'}.png`, im.w, im.h, Buffer.from(im.b64, 'base64'));
    await close();
  };
  return context;
});
fs.writeFileSync('shots/puddle-results.json', JSON.stringify(results, null, 2));
