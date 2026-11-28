import fs from 'node:fs';
import assert from 'node:assert/strict';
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
    try {
      const legacy = options.qs.includes('&c18');
      const im = await context.page.evaluate(() => window.__readCanvas());
      writePNG(`shots/puddle-${legacy ? 'c18' : 'current'}.png`, im.w, im.h, Buffer.from(im.b64, 'base64'));
      if (legacy) {
        assert.equal(await context.page.evaluate(() => __studio.bs.stage.materials.socle.envMap), null);
      } else {
        const lifecycle = await context.page.evaluate(async () => {
          const { PMREMGenerator } = await import('three/webgpu');
          const s = __studio, b = s.bs, floor = b.stage.materials.socle;
          const original = PMREMGenerator.prototype.fromScene;
          const texture = floor.envMap, environment = s.scene.environment;
          const captures = [], errors = [], ambient = [];
          let target;
          s.renderer.backend.device.addEventListener('uncapturederror', e => errors.push(e.error.message));
          PMREMGenerator.prototype.fromScene = function (...args) {
            const result = original.apply(this, args);
            if (result.texture === texture) {
              captures.push({ y: args[4].position.y, size: args[4].size, reused: args[4].renderTarget === result });
              target = result;
            }
            return result;
          };
          try {
            for (const color of ['#314354', null]) {
              b.setDecorColor(color);
              s.render(); await s.renderer.backend.device.queue.onSubmittedWorkDone();
            }
            for (const value of [-1, 0.3, 1]) {
              b.setAmbient(value);
              ambient.push([s.scene.environmentIntensity, floor.envMapIntensity]);
              s.render(); await s.renderer.backend.device.queue.onSubmittedWorkDone();
            }
          } finally { PMREMGenerator.prototype.fromScene = original; }
          const stable = floor.envMap === texture && s.scene.environment === environment && texture !== environment;
          let disposals = 0;
          target?.addEventListener('dispose', () => disposals++);
          b.dispose();
          await s.renderer.backend.device.queue.onSubmittedWorkDone();
          await new Promise(resolve => setTimeout(resolve, 50));
          return { stable, captures, ambient, disposals, errors, height: b.stage.socleTop };
        });
        assert.equal(lifecycle.stable, true);
        assert.equal(lifecycle.captures.length, 2);
        for (const capture of lifecycle.captures) assert.deepEqual(capture, { y: lifecycle.height, size: 256, reused: true });
        assert.deepEqual(lifecycle.ambient, [[0, 0], [0.3, 0.3], [1, 1]]);
        assert.equal(lifecycle.disposals, 1);
        assert.deepEqual(lifecycle.errors, []);
        results.push({ id: 'floor-environment-lifecycle', pass: true, detail: lifecycle });
        console.log('PASS floor-environment-lifecycle', JSON.stringify(lifecycle));
      }
      assert.deepEqual(context.logs.filter(line => /\[(?:pageerror|error)\]/.test(line)), []);
    } finally { await close(); }
  };
  return context;
});
fs.writeFileSync('shots/puddle-results.json', JSON.stringify(results, null, 2));
