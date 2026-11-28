import assert from 'node:assert/strict';
import { Group, Mesh, PerspectiveCamera, SphereGeometry } from 'three/webgpu';
import { createFruitSoftness } from '../src/studio/fruitSoft.ts';

// Fruit rond de 80 mm. Même contrôleur, cage et solveur que dans le Studio.
const geometry = new SphereGeometry(0.16, 48, 32).translate(0, 0.16, 0);
const mesh = new Mesh(geometry);
const group = new Group();
group.add(mesh);
const fruit = createFruitSoftness({
  group, meshes: [mesh], camera: new PerspectiveCamera(), canvas: new EventTarget(),
  onGesture() {}, setOrbit() {}, onDeform() {},
});
const advance = frames => { for (let i = 0; i < frames; i++) fruit.update(1 / 60); };
const state = () => fruit.state().fruits[0];
try {
  await fruit.pressTop(0);
  advance(45);
  const dent = state().shiftMm;
  fruit.release();
  advance(360);
  await fruit.carry(0, 0, 0.8, 0);
  advance(90);
  const held = state();
  fruit.release();
  advance(6);
  const drop = held.atMm[1] - state().atMm[1];
  console.log({ dentMm: dent, heldDeformationMm: held.shiftMm, dropAfter100msMm: drop });
  assert.ok(dent > 0.2 && dent < 5, 'appui perceptible et limité à 5 mm');
  assert.ok(held.shiftMm < 5, 'le fruit garde sa forme pendant le porté');
  assert.ok(drop > 15 && drop < 35, 'chute lisible depuis une prise immobile');
  advance(720);
  assert.ok(!fruit.busy && Math.abs(state().atMm[1] - 40) < 5, 'retour au repos sur la planche');
} finally {
  fruit.dispose();
  geometry.dispose();
}
