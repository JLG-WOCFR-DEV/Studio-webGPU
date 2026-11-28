// node tools/tests-foil-volume.mjs — exercise the native TSL on an offscreen WebGPU target.
// No Studio server or dist build required. Browser options are shared with the integration tests.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { transform } from 'esbuild';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';

const source = await readFile(new URL('../src/glass/foilReliefVolume.ts', import.meta.url), 'utf8');
const shader = await transform(source, { loader: 'ts', format: 'esm' });
const browser = await chromium.launch(launchOptions());
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('pageerror', error => errors.push(error.message));
  // Intercept every request. The localhost origin gives the page a secure context for WebGPU.
  const origin = 'http://localhost:50392';
  await page.route(origin + '/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/') {
      const imports = { 'three/webgpu': '/three.webgpu.js', 'three/tsl': '/three.tsl.js' };
      return route.fulfill({ contentType: 'text/html', body: '<script type="importmap">' + JSON.stringify({ imports }) + '</script>' });
    }
    if (path === '/foil.js') return route.fulfill({ contentType: 'text/javascript', body: shader.code });
    if (!['/three.core.js', '/three.webgpu.js', '/three.tsl.js'].includes(path)) return route.fulfill({ status: 204 });
    return route.fulfill({ contentType: 'text/javascript', body: await readFile(new URL('../node_modules/three/build' + path, import.meta.url)) });
  });
  await page.goto(origin);
  const readings = await page.evaluate(async () => {
    const [T, S, F] = await Promise.all([import('three/webgpu'), import('three/tsl'), import('/foil.js')]);
    const renderer = new T.WebGPURenderer();
    await renderer.init();
    if (!renderer.backend.isWebGPUBackend) throw Error('WebGPU unavailable');
    const size = 96;
    const target = new T.RenderTarget(size, size, { type: T.UnsignedByteType });
    const scene = new T.Scene(), camera = new T.OrthographicCamera(-1, 1, 1, -1, 0.1, 4);
    camera.position.z = 2;
    const material = new T.MeshBasicNodeMaterial();
    const uv = S.uv(), view = S.uniform(new T.Vector3(0, 0, 1)), light = S.uniform(new T.Vector3(0.8, 0, 0.6));
    const output = S.uniform(0), height = S.uniform(0.24), variant = S.uniform(0);
    const maskAt = at => S.smoothstep(0.21, 0.22, S.length(at.sub(0.5)));
    const relief = F.buildFoilEmbossRelief(uv, maskAt, S.vec2(0.011), S.vec2(0.025), height);
    const embossed = S.vec3(S.max(S.dot(relief.normal, light), 0)).mul(0.8);
    const trace = F.traceVolumeHologram(uv, view, S.float(1), S.float(1), variant);
    const replay = F.shadeVolumeHologram(trace, view, light);
    // Output 2 identifies the first surface hit, independent of the replay colour or light intensity.
    material.colorNode = S.select(output.greaterThan(1.5), S.vec3(S.float(trace.isRing), trace.hit, 0),
      S.select(output.greaterThan(0.5), embossed, replay.color.add(replay.sparkle)));
    scene.add(new T.Mesh(new T.PlaneGeometry(2, 2), material));
    renderer.setRenderTarget(target);
    await renderer.compileAsync(scene, camera);
    const frame = async () => {
      renderer.render(scene, camera);
      const pixels = await renderer.readRenderTargetPixelsAsync(target, 0, 0, size, size);
      let count = 0, sumX = 0;
      for (let i = 0; i < pixels.length; i += 4) {
        if (pixels[i] + pixels[i + 1] + pixels[i + 2] > 12) { count++; sumX += (i / 4) % size; }
      }
      return { pixels, count, centroidX: sumX / count };
    };
    const difference = (a, b) => a.pixels.reduce((sum, value, i) => sum + Math.abs(value - b.pixels[i]), 0) / size ** 2;
    const front = await frame();
    view.value.set(0.8, 0, 0.6);
    const tilted = await frame();
    light.value.set(-0.8, 0, 0.6);
    const relit = await frame();
    output.value = 1;
    const stamp = await frame();
    light.value.set(0.8, 0, 0.6);
    const stampOpposite = await frame();
    height.value = 0;
    const flat = await frame();
    height.value = -0.24;
    const recessed = await frame();
    view.value.set(0, 0, 1);
    output.value = 2;
    const ids = await frame();
    // Two opposite points of the projected overlap: the near ring obscures the globe on one side.
    const idAt = (x, y) => Array.from(ids.pixels.subarray((size * y + x) * 4, (size * y + x) * 4 + 2));
    const variants = [];
    for (let index = 0; index < 4; index++) {
      variant.value = index;
      view.value.set(0, 0, 1); output.value = 0;
      const centered = await frame();
      output.value = 2;
      const centerMask = await frame();
      view.value.set(0, 0.55, Math.sqrt(1 - 0.55 ** 2));
      const verticalMask = await frame();
      output.value = 0;
      variants.push({ index, count: centered.count, verticalMask: difference(verticalMask, centerMask),
        verticalColor: difference(centered, await frame()) });
    }
    // Two known recording depths. A translated flat texture would move both silhouettes equally.
    const atlasPixels = new Uint8Array(512 * 512 * 4);
    for (let z = 0; z < 64; z++) for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
      const px = (x + .5) / 64 - .5, py = (y + .5) / 64 - .5, pz = (z + .5) / 64 - .5;
      const distance = Math.min(Math.hypot(px, py - .15, pz - .17), Math.hypot(px, py + .15, pz + .17)) - .085;
      const i = 4 * (x + z % 8 * 64 + 512 * (y + Math.floor(z / 8) * 64));
      atlasPixels[i] = Math.max(0, Math.min(255, Math.round(128 + 255 * distance)));
      atlasPixels[i + 3] = 255;
    }
    const atlas = new T.DataTexture(atlasPixels, 512, 512);
    atlas.minFilter = atlas.magFilter = T.LinearFilter;
    atlas.needsUpdate = true;
    const recorded = F.traceImportedHologram(uv, view, S.float(1), variant, atlas);
    const mask = new T.MeshBasicNodeMaterial();
    mask.colorNode = S.vec3(recorded.position.z.greaterThan(0), recorded.position.z.lessThan(0), 0).mul(recorded.hit);
    scene.children[0].material = mask;
    function centroids(frame) {
      return [0, 1].map(channel => {
        let sum = 0, count = 0;
        for (let i = channel; i < frame.pixels.length; i += 4) if (frame.pixels[i] > 128) {
          sum += Math.floor(i / 4) % size; count++;
        }
        if (count < 40) throw new Error('Missing recorded surface.');
        return sum / count;
      });
    }
    variant.value = 4; view.value.set(0, 0, 1);
    const referenceMask = await frame(), referenceX = centroids(referenceMask);
    view.value.set(.65, 0, Math.sqrt(1 - .65 ** 2));
    const tiltedX = centroids(await frame());
    const depthShifts = tiltedX.map((x, i) => x - referenceX[i]);
    view.value.set(0, .5, Math.sqrt(.75));
    const verticalReflection = difference(referenceMask, await frame());
    variant.value = 5;
    const verticalRainbow = difference(referenceMask, await frame());
    return {
      depthShifts, verticalReflection, verticalRainbow,
      parallaxPx: tilted.centroidX - front.centroidX, relighting: difference(tilted, relit),
      embossLight: difference(stamp, stampOpposite), embossHeight: difference(stampOpposite, flat),
      embossRecess: difference(stampOpposite, recessed), overlap: [idAt(48, 31), idAt(47, 64)], variants,
    };
  });
  assert.deepEqual(errors, [], 'WebGPU shader diagnostics');
  assert.ok(readings.depthShifts[0] > 5 && readings.depthShifts[1] > readings.depthShifts[0] + 10, 'depth-dependent parallax of the imported volume');
  assert.ok(readings.verticalReflection > 2 && readings.verticalRainbow === 0, 'imported reflection and rainbow parallax');
  assert.ok(Math.abs(readings.parallaxPx) > 6, 'horizontal parallax');
  assert.ok(readings.relighting > 3 && readings.embossLight > 1, 'light direction changes both finishes');
  assert.ok(readings.embossHeight > 1 && readings.embossRecess > 1, 'raised, flat and recessed artwork');
  assert.deepEqual(readings.overlap, [[0, 255], [255, 255]], 'globe then ring at the mirrored overlap');
  for (const v of readings.variants) {
    assert.ok(v.count > 600 && v.verticalColor > 2, 'visible subject and angular colour, variant ' + v.index);
    if (v.index % 2) assert.equal(v.verticalMask, 0, 'rainbow has horizontal-only parallax');
    else assert.ok(v.verticalMask > 2, 'reflection retains vertical parallax');
  }
  assert.ok(Math.abs(readings.variants[0].count - readings.variants[2].count) > 300, 'distinct subject silhouettes');
  console.log(JSON.stringify(readings, null, 2));
} finally {
  await browser.close();
}
