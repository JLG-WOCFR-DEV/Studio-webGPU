import assert from 'node:assert/strict';
import fs from 'node:fs';
import { build } from 'esbuild';
import { Matrix4, Quaternion, Vector3 } from 'three/webgpu';
fs.mkdirSync('shots/fluid-v2', { recursive: true });
await build({ entryPoints: ['src/studio/liquidDynamics.ts'], outfile: 'shots/fluid-v2/dynamics.mjs', bundle: true, format: 'esm', platform: 'node', external: ['three/webgpu'] });
const { LiquidDynamics, LIQUID_STEP } = await import('../shots/fluid-v2/dynamics.mjs');
const zero = new Vector3(), identity = new Quaternion(), pose = new Matrix4();
function fixture(mouthRadius = 0.04) {
  const cells = [], radius = 0.12, bottom = 0.05, top = 0.7;
  for (let j = 0; j < 40; j++) for (let k = 0; k < 32; k++) {
    const r = radius * Math.sqrt((k + 0.5) / 32), a = k * 2.39996;
    cells.push({ p: new Vector3(r * Math.cos(a), bottom + (top - bottom) * (j + 0.5) / 40, r * Math.sin(a)), weight: Math.PI * radius ** 2 * (top - bottom) / (40 * 32) });
  }
  return new LiquidDynamics({ cells, mouth: new Vector3(0, top, 0), mouthRadius, bottom, top, radius,
    metersPerUnit: 0.25, floorY: 0.04, plinthRadius: 1.5 }, 0.55);
}
function step(f, { rotation = identity, acceleration = zero, omega = zero, alpha = zero, opened = false } = {}) {
  pose.compose(new Vector3(0, 1.3, 0), rotation, new Vector3(1, 1, 1));
  f.step(LIQUID_STEP, pose, rotation, acceleration, zero, omega, alpha, opened);
  const b = f.ledger;
  assert.ok(Math.abs(b.error) < 1e-11, `lost volume: ${JSON.stringify(b)}`);
  assert.ok(b.inside >= 0 && Number.isFinite(f.fill));
}
const result = {};
const sealed = fixture();
for (let i = 0; i < 300; i++) step(sealed, { rotation: new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), i * 0.035),
  acceleration: new Vector3(12 * Math.sin(i * 0.1), 0, 7 * Math.cos(i * 0.08)) });
assert.ok(Math.abs(sealed.containedVolume - sealed.initialVolume) < 1e-12); assert.equal(sealed.parcels.length, 0);
result.sealed = sealed.ledger;
const still = fixture(); for (let i = 0; i < 120; i++) step(still, { opened: true });
assert.equal(still.volume, still.initialVolume); assert.equal(still.amplitudes.length(), 0);
const rotating = fixture();
for (let i = 0; i < 30; i++) step(rotating, { omega: new Vector3(0, 0, 4), alpha: new Vector3(0, 0, i < 3 ? 120 : 0) });
const peak = rotating.amplitudes.length(); assert.ok(peak > 0.0002, 'rotation must excite actual waves');
for (let i = 0; i < 1200; i++) step(rotating);
assert.ok(rotating.amplitudes.length() < peak * 0.02, 'surface must settle without perpetual animation');
result.waves = { excited: peak, settled: rotating.amplitudes.length() };
const upside = new Quaternion().setFromAxisAngle(new Vector3(0, 0, 1), Math.PI * 0.8);
const narrow = fixture(0.025), wide = fixture(0.08);
for (let i = 0; i < 60; i++) { step(narrow, { rotation: upside, opened: true }); step(wide, { rotation: upside, opened: true }); }
assert.ok(wide.volume < narrow.volume, 'a wide opening must drain faster than a narrow neck');
result.aperture = { narrowRemaining: narrow.volume / narrow.initialVolume, wideRemaining: wide.volume / wide.initialVolume };
for (let i = 0; i < 1800; i++) step(wide, { rotation: upside, opened: true });
assert.ok(wide.ledger.deposited > wide.initialVolume * 0.99); assert.ok(wide.parcels.length < 2);
const deposit = wide.ledger.deposited;
for (let i = 0; i < 2400; i++) step(wide, { rotation: upside, opened: false });
assert.ok(Math.abs(wide.ledger.deposited - deposit) < 1e-12, 'puddles must not disappear after 18 seconds');
result.drained = wide.ledger;
// A fast parcel crossing the top in one step is caught; liquid reaching the rim runs down to the ground.
const edge = fixture();
edge.volume -= 0.01;
edge.parcels.push({ p: new Vector3(1.3, 0.1, 0), velocity: new Vector3(0, -30, 0), volume: 0.01, age: 0, run: -1 });
step(edge);
const [plinth, floor] = edge.films;
assert.ok(plinth.volume > 0 && floor.volume === 0 && edge.ledger.deposited > 0);
assert.ok(edge.parcels.every(p => p.p.x > edge.shape.plinthRadius), 'only newly emitted rim runoff may remain airborne');
for (let i = 0; i < 1200; i++) step(edge);
assert.ok(floor.volume > 0, 'overflow must reach ground, not float outside the plinth');
// The plinth holds a pool of a few millimetres; what it cannot hold has run over its edge.
const held = plinth.volume / (plinth.wetCells * plinth.area);
assert.ok(held > 0.006 && held < 0.02, `resting depth ${held}`);
result.edgeRunoff = { ...edge.ledger, plinth: plinth.volume, floor: floor.volume, depth: held };
// Compare the same timed forcing through four frame accumulators, including frames slower than 20 Hz.
function cadence(hz) {
  const f = fixture(); let accumulator = 0, ticks = 0;
  for (let frame = 0; frame < hz * 3; frame++) {
    accumulator += 1 / hz;
    while (accumulator + 1e-10 >= LIQUID_STEP) {
      const t = ticks * LIQUID_STEP;
      step(f, { rotation: upside, opened: t > 0.6, acceleration: new Vector3(Math.sin(t * 5) * 6, 0, 0) });
      accumulator = Math.max(0, accumulator - LIQUID_STEP); ticks++;
    }
  }
  return { ticks, ledger: f.ledger, waves: f.amplitudes.toArray(), fill: f.fill };
}
result.cadences = Object.fromEntries([15, 30, 60, 144].map(hz => [hz, cadence(hz)]));
for (const r of Object.values(result.cadences)) assert.deepEqual(r, result.cadences[60]);
wide.reset(0.55); assert.ok(wide.parcels.length === 0 && wide.films.every(f => f.volume === 0 && !f.active)); assert.equal(wide.ledger.error, 0);
fs.writeFileSync('shots/fluid-v2/physics-results.json', JSON.stringify(result, null, 2));
console.log('PASS fluid physics: sealed vessel, equilibrium, rotational inertia, wave damping, aperture-dependent flow, volume conservation, persistent shallow-water films, edge runoff, reset, identical 15/30/60/144 Hz.');
