// Focused rerun of T1: execute exactly the block from the regression suite in a fresh WebGPU page.
import fs from 'node:fs';
import assert from 'node:assert/strict';
import { open } from './harness.mjs';
const source = fs.readFileSync('tools/tests.mjs', 'utf8');
const start = source.indexOf('// ------------------------------------------------------------------ T1 WGSL');
const end = source.indexOf('// ------------------------------------------------------------------ T2', start);
assert.ok(start >= 0 && end > start);
const block = source.slice(source.indexOf('{', start), end);
const { browser, page } = await open();
try {
  let result;
  const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
  await new AsyncFunction('ev', 'rec', block)(fn => page.evaluate(fn), (id, name, pass, detail) => { result = { id, name, pass, detail }; });
  fs.writeFileSync('shots/fluid-v2/transmission-result.json', JSON.stringify(result, null, 2));
  assert.equal(result.pass, true); console.log('PASS T1 after distinguishing scalar fluid steps from native vec4 bicubic weights.');
} finally { await browser.close(); }
