import assert from 'node:assert/strict';
import fs from 'node:fs';
import { build } from 'esbuild';
import { Matrix4, Quaternion, Vector3 } from 'three/webgpu';
fs.mkdirSync('shots/fluid-v3', { recursive: true });
await build({ entryPoints: ['src/studio/liquidDynamics.ts'], outfile: 'shots/fluid-v3/dynamics.mjs', bundle: true, format: 'esm', platform: 'node', external: ['three/webgpu'] });
const { LiquidDynamics, LIQUID_STEP: dt } = await import('../shots/fluid-v3/dynamics.mjs');
const zero = new Vector3(), identity = new Quaternion(), z = new Vector3(0, 0, 1);
function fixture({ bottle = true, fill = 0.55 } = {}) {
  const cells = [], radius = 0.12, bottom = 0.05, top = 0.7;
  for (let j = 0; j < 40; j++) for (let k = 0; k < 32; k++) {
    const r = radius * Math.sqrt((k + 0.5) / 32), a = k * 2.39996;
    cells.push({ p: new Vector3(r * Math.cos(a), bottom + (top - bottom) * (j + 0.5) / 40, r * Math.sin(a)), weight: Math.PI * radius ** 2 * (top - bottom) / 1280 });
  }
  return new LiquidDynamics({ cells, mouth: new Vector3(0, top, 0), mouthRadius: 0.04, bottom, top, radius,
    bottle, metersPerUnit: 0.25, floorY: 0.04, plinthRadius: 1.5 }, fill);
}
function step(f, { rotation = identity, acceleration = zero, omega = zero, alpha = zero, opened = false } = {}) {
  const pose = new Matrix4().compose(new Vector3(0, 1.3, 0), rotation, new Vector3(1, 1, 1));
  f.step(dt, pose, rotation, acceleration, zero, omega, alpha, opened);
  assert.ok(Math.abs(f.ledger.error) < 1e-11, `volume ledger: ${JSON.stringify(f.ledger)}`);
  assert.ok(f.volume >= 0 && Number.isFinite(f.pressureHead) && Number.isFinite(f.fill));
  for (const p of f.spray) {
    assert.ok(p.p.y >= f.shape.bottom && p.p.y <= f.shape.top);
    assert.ok(Math.hypot(p.p.x, p.p.z) <= f.wallRadius(p.p.y) + 1e-9, 'spray may not pass through walls');
  }
}
const result = {}, inverted = new Quaternion().setFromAxisAngle(z, Math.PI);
const glug = fixture(), flow = []; let maxAir = 0;
for (let i = 0; i < 600; i++) {
  step(glug, { rotation: inverted, opened: true });
  flow.push(glug.flow); maxAir = Math.max(maxAir, glug.air.length);
}
assert.ok(glug.glugs >= 3 && maxAir > 0, 'submerged bottle neck must admit repeated air slugs');
const maxFlow = Math.max(...flow), troughs = flow.filter(v => v > 0 && v < maxFlow * 0.2).length;
assert.ok(troughs > 30, 'flow must pulse with real interruptions');
result.glug = { events: glug.glugs, maxAir, maxFlow, troughs, ledger: glug.ledger };
const last = glug.glugs;
for (let i = 0; i < 120; i++) step(glug, { rotation: inverted });
assert.equal(glug.glugs, last); assert.equal(glug.flow, 0);
const vented = fixture({ fill: 0.375 }), glass = fixture({ bottle: false }), still = fixture();
for (let i = 0; i < 240; i++) {
  step(vented, { rotation: new Quaternion().setFromAxisAngle(z, Math.PI / 2), opened: true });
  step(glass, { rotation: inverted, opened: true }); step(still, { opened: true });
}
assert.equal(vented.glugs + glass.glugs + still.glugs + still.breaks, 0, 'vented rims and quiet liquid must not glug');
result.vented = { glugs: vented.glugs, discharged: vented.initialVolume - vented.containedVolume };
const shake = fixture(); let maxSpray = 0;
for (let i = 0; i < 480; i++) {
  step(shake, { acceleration: new Vector3(50 * Math.sin(i * dt * 22), 0, 30 * Math.cos(i * dt * 17)) });
  maxSpray = Math.max(maxSpray, shake.spray.length);
}
assert.ok(shake.breaks > 3 && maxSpray >= 7, 'strong shaking must detach crests');
assert.equal(shake.parcels.length, 0); assert.ok(Math.abs(shake.containedVolume - shake.initialVolume) < 1e-11);
const breaks = shake.breaks;
for (let i = 0; i < 1200; i++) step(shake);
assert.equal(shake.spray.length + shake.foam.length, 0, 'spray must rejoin the liquid and foam settle');
result.breaking = { eventsWhileShaking: breaks, maxSpray, finalEvents: shake.breaks, settled: shake.ledger };
// An actual crest packet can escape only through an open mouth; the same packet hits a closed lid.
for (const opened of [false, true]) {
  const f = fixture(), volume = 1e-6;
  f.volume -= volume;
  f.spray.push({ p: new Vector3(0, f.shape.top - 0.002, 0), velocity: new Vector3(0, 2, 0),
    tangent: new Vector3(1, 0, 0), volume, age: 0.03, run: -2 });
  step(f, { opened });
  assert.equal(f.parcels.length, opened ? 1 : 0);
  if (!opened) assert.ok(Math.abs(f.containedVolume - f.initialVolume) < 1e-12);
}
function cadence(hz) {
  const f = fixture(); let ticks = 0, accumulator = 0;
  for (let frame = 0; frame < hz * 3; frame++) {
    accumulator += 1 / hz;
    while (accumulator + 1e-10 >= dt) {
      step(f, { rotation: inverted, opened: ticks > 120,
        acceleration: new Vector3(45 * Math.sin(ticks * dt * 22), 0, 0) });
      accumulator = Math.max(0, accumulator - dt); ticks++;
    }
  }
  return { ticks, ledger: f.ledger, glugs: f.glugs, breaks: f.breaks, pressure: f.pressureHead, spray: f.spray.length };
}
result.cadences = Object.fromEntries([15, 30, 60, 144].map(hz => [hz, cadence(hz)]));
for (const r of Object.values(result.cadences)) assert.deepEqual(r, result.cadences[60]);
glug.reset(0.55); assert.equal(glug.air.length + glug.spray.length + glug.foam.length + glug.glugs + glug.breaks, 0);
assert.equal(glug.ledger.error, 0);
fs.writeFileSync('shots/fluid-v3/physics-results.json', JSON.stringify(result, null, 2));
console.log('PASS glugging, vented opening, silent equilibrium, breaking crests, wall/lid collision, reabsorption, open-mouth spray, conservation, 15/30/60/144 Hz and reset.');
