import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import { chromium } from 'playwright';
import { launchOptions } from './harness.mjs';

const browser = await chromium.launch(launchOptions());
const out = process.env.BARWARE_SHOTS;
try {
  const page = await browser.newPage({ viewport: { width: 1000, height: 720 } });
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && !/404/.test(m.text())) errors.push(m.text()); });
  if (out) await fs.mkdir(out, { recursive: true });
  async function frame(name) {
    if (!out) return;
    const data = await page.evaluate(() => { __studio.render(); return __studio.renderer.domElement.toDataURL(); });
    await fs.writeFile(`${out}/${name}.png`, Buffer.from(data.split(',')[1], 'base64'));
  }
  for (const id of ['whisky', 'martini', 'pina-colada', 'mojito', 'coupe-cocktail']) {
    await page.goto(`http://localhost:${process.env.PORT ?? 5173}/dist/studio.html?objet=${id}&noloop`);
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1', null, { timeout: 120000 });
    const ready = await page.evaluate(() => ({
      id: __studio.bs.object.id,
      liquid: __studio.manipulation.hasLiquid, fill: !document.querySelector('#g-fill').hidden,
      frost: Number(document.querySelector('#c-frost').value),
    }));
    assert.equal(ready.id, id);
    const garnishNames = { martini: ['Olive', 'Pique'], 'pina-colada': ['Tranche de citron'], mojito: ['Brin de menthe', 'Tranche de citron vert'] }[id] ?? [];
    const garnishPositions = () => page.evaluate(async names => {
      const {Vector3} = await import('three/webgpu'), bar = __studio.bs.object.barContents;
      return names.map(name => bar.getObjectByName(name).getWorldPosition(new Vector3()).toArray());
    }, garnishNames);
    const servedPositions = await garnishPositions();
    assert.ok(ready.liquid && ready.fill && ready.frost > 0, JSON.stringify(ready));
    const bubbleState = () => page.evaluate(async () => {
      const { Vector3 } = await import('three/webgpu');
      const { bubbles, object } = __studio.bs;
      const bar = object.barContents;
      const active = bubbles.activeInstances();
      const surface = bar.normal;
      const attached = bubbles.supports.map(({ support, first, sites }) => {
        const instances = active.filter(b => b.i >= first && b.i < first + sites.length);
        const position = new Vector3();
        return {
          count: instances.length,
          follows: instances.every(b => {
            const site = sites[b.i - first];
            position.set(b.x, b.y, b.z);
            const radius = site.radius * support.body.scale.x;
            const normal = site.normal.clone().transformDirection(support.body.matrix);
            const contact = site.center.clone().applyMatrix4(support.body.matrix).addScaledVector(normal, -0.72 * radius);
            return position.addScaledVector(normal, -0.72 * b.r).distanceTo(contact) < 1e-6 && b.r <= radius + 1e-6;
          }),
        };
      });
      return {
        amount: bubbles.CO2, visible: bubbles.mesh.visible, heights: active.map(b => [b.i, b.y]), attached,
        contained: active.every(b => b.x * surface.x + b.y * surface.y + b.z * surface.z + b.r <= bar.level + 1e-6
          && Math.hypot(b.x, b.z) + b.r <= bubbles.innerRadius(b.y) + 1e-6),
      };
    });
    if (id === 'mojito') {
      assert.equal(await page.locator('#c-co2').evaluate(el => el.closest('.ctl').style.display), '');
      const before = await bubbleState();
      assert.ok(before.amount > 0 && before.visible && before.contained && before.heights.length > 10);
      const checkServing = groups => {
        assert.ok(groups.every(group => group.follows));
        assert.ok(groups.slice(0, 4).every(group => group.count > 0), 'Expected beads on both cubes, lime pulp and rind');
        const mint = groups.slice(4);
        assert.equal(mint.length, 8);
        assert.ok(mint.some(leaf => leaf.count > 0) && mint.some(leaf => leaf.count === 0), 'Expected wet and dry leaves');
      };
      checkServing(before.attached);
      await page.evaluate(() => __studio.bs.object.barContents.setMelt(0.7));
      checkServing((await bubbleState()).attached);
      await page.evaluate(() => __studio.bs.object.barContents.setMelt(1));
      const melted = (await bubbleState()).attached;
      assert.ok(melted.slice(0, 2).every(group => group.count === 0) && melted.slice(2, 4).every(group => group.count > 0));
      assert.ok(melted.slice(4).some(leaf => leaf.count > 0));
      await page.evaluate(() => __studio.bs.object.barContents.setMelt(0));
      await page.evaluate(() => __studio.advance(0.1));
      const next = new Map((await bubbleState()).heights);
      assert.ok(before.heights.filter(([i, y]) => next.get(i) > y + 0.001).length > 10, 'Mojito bubbles did not rise');
      const co2 = value => page.locator('#c-co2').evaluate((el, v) => {
        el.value = String(v); el.dispatchEvent(new Event('input'));
      }, value);
      await co2(0);
      assert.equal((await bubbleState()).heights.length, 0);
      await co2(before.amount);
      const released = await page.evaluate(() => {
        const { bubbles, object } = __studio.bs;
        const bar = object.barContents;
        const pops = bubbles.supports.map(() => 0);
        const tracked = new Map();
        let prev = bubbles.activeInstances();
        for (let frame = 0; frame < 600; frame++) {
          bubbles.update(1 / 60);
          const current = new Map(bubbles.activeInstances().map(b => [b.i, b]));
          for (const [slot, path] of tracked) {
            const bubble = current.get(slot);
            if (bubble && bubbles.free[slot] === path.particle) {
              if (bubble.y <= path.last.y) throw Error('Released bead did not rise');
              path.last = bubble;
            } else {
              if (bar.level - path.last.y - path.last.r > 0.006) throw Error('Released bead disappeared below the surface');
              pops[path.group]++;
              tracked.delete(slot);
            }
          }
          for (const prior of prev) {
            const group = bubbles.supports.findIndex(g => prior.i >= g.first && prior.i < g.first + g.sites.length);
            if (group < 0 || current.has(prior.i)) continue;
            const bead = [...current.values()].find(b => b.i < bubbles.supports[0].first
              && Math.hypot(prior.x - b.x, prior.y - b.y, prior.z - b.z, prior.r - b.r) < 1e-6);
            if (!bead) throw Error('Garnish bubble jumped or vanished at release');
            tracked.set(bead.i, { group, last: bead, particle: bubbles.free[bead.i] });
          }
          prev = [...current.values()];
        }
        return pops;
      });
      assert.ok(released.slice(0, 4).every(count => count > 0), 'Expected releases reaching the surface from both cubes, pulp and rind: ' + released);
      assert.ok(released.slice(4).some(count => count > 0), 'Expected mint bubbles reaching the surface: ' + released);
      const tiltedRise = await page.evaluate(async () => {
        const { Vector3 } = await import('three/webgpu');
        const { bubbles, object } = __studio.bs, bar = object.barContents;
        const level = bar.level, upright = bar.normal.clone();
        const normal = new Vector3(0.55, 0.83, 0).normalize();
        bar.setSurface(level * normal.y, normal);
        let followed = 0;
        for (let frame = 0; frame < 360; frame++) {
          bubbles.update(1 / 60);
          for (const b of bubbles.free) {
            if (!b?.release || b.age < 0.12) continue;
            const start = b.release.position.clone();
            if (Math.hypot(start.x, start.z) + 2 * b.r >= bubbles.innerRadius(start.y)) continue;
            bubbles.update(1 / 60);
            const delta = b.release.position.clone().sub(start);
            if (delta.dot(normal) <= 0 || delta.x <= 0) throw Error('Detached bubble did not turn towards the tilted surface');
            followed++;
            break;
          }
        }
        bar.setSurface(level, upright);
        return followed;
      });
      assert.ok(tiltedRise > 0, 'No detached bubble observed in tilted liquid');
    }
    const wet = await page.evaluate(() => {
      const s = __studio, w = s.bs.wet;
      s.seek(4);
      for (let i = 0; i < 20 && !w.drips; i++) s.advance(1, 1 / 20);
      s.seek(1);
      return { drips: w.drips, fog: w.fog, down: w.flowAt(0.5, 0.75).dy };
    });
    assert.ok(wet.drips > 0 && wet.fog > 0 && wet.down < 0, JSON.stringify(wet));
    await frame(id + '-plein');
    const setFill = value => page.locator('#c-fill').evaluate((el, v) => {
      el.value = String(v); el.dispatchEvent(new Event('input'));
    }, value);
    if (id === 'mojito') {
      await setFill(0.45);
      await page.evaluate(() => __studio.advance(1.3));
      const partiallyFull = await bubbleState();
      assert.ok(partiallyFull.visible && partiallyFull.contained && partiallyFull.heights.length > 0);
      assert.ok(partiallyFull.attached.every(group => group.follows) && partiallyFull.attached.slice(0, 4).every(group => group.count > 0));
      assert.ok(partiallyFull.attached.slice(4).some(leaf => leaf.count > 0));
    }
    await setFill(0);
    assert.equal(await page.evaluate(() => __studio.bs.object.barContents.drink.visible), false);
    if (id === 'mojito') {
      const empty = await bubbleState();
      assert.ok(!empty.visible && empty.heights.length === 0, 'Empty mojito kept bubbles');
    }
    if (id === 'whisky' || id === 'mojito') {
      const ice = await page.evaluate(() => __studio.bs.object.barContents.cubes.map(cube =>
        cube.position.y + cube.geometry.boundingBox.min.y - __studio.bs.object.barContents.profile[0].y));
      assert.equal(ice.length, 2);
      assert.ok(ice.every(gap => Math.abs(gap) < 0.001), JSON.stringify(ice));
    }
    await frame(id + '-vide');
    await setFill(1);
    const hit = await page.evaluate(async () => {
      const s = __studio, {Vector3} = await import('three/webgpu');
      s.setHandling(true); s.manipulation.tiltMode = false;
      const bar = s.bs.object.barContents;
      const v = new Vector3(0, bar.initialLevel - 0.025, 0);
      s.bs.glassMesh.localToWorld(v).project(s.camera);
      const r = s.renderer.domElement.getBoundingClientRect();
      return { x: r.x + (1 + v.x) * r.width / 2, y: r.y + (1 - v.y) * r.height / 2 };
    });
    await page.mouse.move(hit.x, hit.y); await page.mouse.down();
    assert.ok(await page.evaluate(() => __studio.manipulation.held));
    await page.mouse.move(hit.x, hit.y - 140, { steps: 8 });
    await page.evaluate(() => __studio.advance(0.5));
    await page.keyboard.down('Shift');
    await page.mouse.move(hit.x + 105, hit.y - 140, { steps: 6 });
    await page.evaluate(() => __studio.advance(0.22));
    if (id === 'mojito') {
      const tilted = await bubbleState();
      assert.ok(tilted.contained && tilted.attached.every(group => group.follows), 'Tilt displaced mojito bubbles');
    }
    await frame(id + '-versement');
    await page.mouse.move(hit.x + 240, hit.y - 140, { steps: 8 });
    await page.evaluate(() => __studio.advance(2, 1 / 30));
    const poured = await page.evaluate(() => __studio.manipulation.state);
    assert.ok(poured.opened && poured.spilled > 0 && poured.remaining < 0.01, JSON.stringify(poured));
    if (id !== 'coupe-cocktail') {
      const onTable = await page.evaluate(async names => {
        const {Vector3} = await import('three/webgpu'), s = __studio;
        const bar = s.bs.object.barContents;
        return [...bar.cubes, ...names.map(name => bar.getObjectByName(name))].map(body => {
          const p = new Vector3();
          let min = Infinity;
          body.traverse(mesh => {
            if (!mesh.isMesh) return;
            const pos = mesh.geometry.getAttribute('position');
            for (let k = 0; k < pos.count; k++) min = Math.min(min, mesh.localToWorld(p.fromBufferAttribute(pos, k)).y);
          });
          return min - s.bs.stage.socleTop;
        });
      }, id === 'martini' ? ['Olive sur pique'] : garnishNames);
      assert.ok(onTable.every(gap => Math.abs(gap) < 0.002), id + ' contact: ' + onTable);
    }
    const droppedPositions = await garnishPositions();
    await page.mouse.up();
    await page.keyboard.up('Shift');
    const expectedLevel = await page.evaluate(() => {
      __studio.advance(0.8);
      const expected = __studio.manipulation.fluid.uprightLevel() - __studio.bs.glass.glass.medium.liquidBottom.value;
      __studio.setHandling(false);
      return expected;
    });
    const level = await page.evaluate(() => __studio.bs.glass.glass.medium.fillHeight.value -
      __studio.bs.glass.glass.medium.liquidBottom.value);
    assert.ok(Math.abs(level - expectedLevel) < 1e-6, 'The remaining volume changed when handling stopped');
    if (id === 'mojito') assert.equal((await bubbleState()).heights.length, 0);
    if (['whisky', 'martini', 'coupe-cocktail'].includes(id)) assert.ok(level < 0.01, 'The glass refilled when handling stopped');
    const releasedPositions = await garnishPositions();
    for (let i = 0; i < garnishNames.length; i++) {
      const distance = (a, b) => Math.hypot(...a.map((v, k) => v - b[k]));
      assert.ok(distance(releasedPositions[i], droppedPositions[i]) < 0.005, garnishNames[i] + ' followed released glass');
      assert.ok(distance(servedPositions[i], releasedPositions[i]) > 0.1, garnishNames[i] + ' stayed in serving');
    }
    if (garnishNames.length) await frame(id + '-garniture-tombee');
    await page.evaluate(() => __studio.setHandling(true));
    await page.locator('#pop-btn').click();
    await page.locator('#pop-yes').click();
    assert.ok(await page.evaluate(() => {
      const bar = __studio.bs.object.barContents;
      return bar.drink.visible && document.querySelector('#c-fill').value === '1' &&
        bar.cubes.every(c => c.position.y > bar.profile[0].y + 0.08 && Math.abs(c.position.x) < 0.08);
    }), 'Reset restores the original serving');
    const resetPositions = await garnishPositions();
    for (let i = 0; i < garnishNames.length; i++) {
      assert.ok(resetPositions[i].every((v,k) => Math.abs(v - servedPositions[i][k]) < 0.005), garnishNames[i] + ' reset');
    }
    console.log(id, { wet, remaining: poured.remaining, spilled: poured.spilled, level });
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
