import {
  BufferAttribute,
  BufferGeometry,
  LatheGeometry,
  Vector2,
  DynamicDrawUsage,
  Mesh,
  MeshPhysicalNodeMaterial,
  Group,
  Quaternion,
  Vector3,
} from 'three/webgpu';

import { BalloonSkin } from './balloonSkin.js';
import { BalloonFlight, BALLOON_STEP } from './balloonFlight.js';

/** Deux panneaux de vinyle soudés sur leur pourtour. Les mêmes sommets servent aux deux états de gonflage. */
export class Inflatable {
  readonly mesh: Mesh<BufferGeometry, MeshPhysicalNodeMaterial>;
  private readonly tieGeometry = new LatheGeometry(
    [
      new Vector2(0, -0.031),
      new Vector2(0.022, -0.03),
      new Vector2(0.011, -0.014),
      new Vector2(0.02, -0.01),
      new Vector2(0.021, -0.003),
      new Vector2(0.012, 0.002),
      new Vector2(0.024, 0.014),
    ],
    24,
  );
  private readonly full: Float32Array;
  private readonly flat: Float32Array;
  readonly group = new Group();
  private readonly flight = new BalloonFlight();
  private readonly skin: BalloonSkin;
  private carry = 0;
  private grabbed = false;
  private readonly target = new Vector3();
  private readonly fullGrip = new Vector3();
  private readonly flatGrip = new Vector3();
  private readonly pushDirection = new Vector3();
  private readonly pull = new Vector3();
  private readonly localOffset = new Vector3();
  private readonly inverse = new Quaternion();
  private remaining = 0;
  private pressure = 1;

  constructor() {
    const sectors = 128,
      rings = 48;
    const count = sectors * (rings - 1) + 2;
    this.full = new Float32Array(3 * count);
    this.flat = new Float32Array(3 * count);
    const indices: number[] = [];
    const ringAt = (ring: number, sector: number) => 1 + (ring - 1) * sectors + (sector % sectors);
    for (let ring = 0; ring <= rings; ring++) {
      const latitude = Math.PI * (ring / rings - 0.5);
      const radius = Math.cos(latitude),
        depth = Math.sin(latitude);
      const edge = Math.abs(depth);
      // La bande thermosoudée reste mince. Les fronces se dissipent vers le centre de chaque face.
      const lip = Math.exp(-Math.pow(edge / 0.13, 2));
      const folds = Math.exp(-Math.pow((edge - 0.32) / 0.23, 2)) * radius;
      const pole = ring === 0 || ring === rings;
      for (let i = 0; i < (pole ? 1 : sectors); i++) {
        const a = (2 * Math.PI * i) / sectors;
        const index = pole ? (ring === 0 ? 0 : count - 1) : ringAt(ring, i);
        const x = radius * Math.cos(a),
          y = radius * Math.sin(a);
        const wrinkle = folds * Math.pow(0.5 + 0.5 * Math.cos(37 * a + 2 * Math.sin(5 * a) + 4 * edge), 4);
        const face = Math.sign(depth);
        const z = depth * (1 - 0.83 * lip);
        this.full.set([0.52 * x, 0.53 * Math.max(0, y + 0.98), 0.34 * z - face * 0.012 * wrinkle], 3 * index);
        this.flat.set(
          [
            0.56 * x,
            0.32 * Math.max(0, y + 0.98),
            0.08 * z - face * 0.029 * wrinkle + 0.09 * y * y + 0.023 * Math.sin(8 * x + 2 * y) * radius,
          ],
          3 * index,
        );
        if (pole) continue;
        const next = ringAt(ring, i + 1);
        if (ring === 1) indices.push(0, next, index);
        if (ring === rings - 1) indices.push(index, next, count - 1);
        else {
          const upper = ringAt(ring + 1, i),
            diagonal = ringAt(ring + 1, i + 1);
          indices.push(index, next, upper, next, diagonal, upper);
        }
      }
    }
    const geometry = new BufferGeometry();
    geometry.setIndex(indices);
    geometry.setAttribute('position', new BufferAttribute(this.full.slice(), 3).setUsage(DynamicDrawUsage));
    geometry.setAttribute(
      'normal',
      new BufferAttribute(new Float32Array(3 * count), 3).setUsage(DynamicDrawUsage),
    );
    geometry.computeVertexNormals();
    const vinyl = new MeshPhysicalNodeMaterial({
      color: '#214bcb',
      roughness: 0.32,
      clearcoat: 0.36,
      clearcoatRoughness: 0.23,
    });
    this.mesh = new Mesh(geometry, vinyl);
    this.mesh.name = 'Ballon en vinyle';
    const tie = new Mesh(this.tieGeometry, vinyl);
    tie.name = 'Nœud du ballon';
    tie.castShadow = true;
    this.mesh.add(tie);
    this.skin = new BalloonSkin(this.full, sectors, rings);
    this.group.add(this.flight.group, this.mesh);
    this.mesh.position.copy(this.flight.neck);
    this.mesh.quaternion.copy(this.flight.attitude);
    this.mesh.castShadow = this.mesh.receiveShadow = true;
  }

  releaseAir(): void {
    this.remaining = 0.85;
  }
  get held(): boolean {
    return this.grabbed;
  }

  grab(localHit: Vector3, normal: Vector3, vertices: readonly number[], target: Vector3): void {
    // Interpolate the material point of the contacted triangle in both inflation states.
    const pos = this.mesh.geometry.getAttribute('position');
    const v = new Vector3();
    const weight = vertices.map(
      (i) => 1 / Math.max(1e-5, v.fromBufferAttribute(pos, i).distanceToSquared(localHit)),
    );
    const sum = weight.reduce((a, b) => a + b, 0);
    this.fullGrip.set(0, 0, 0);
    this.flatGrip.set(0, 0, 0);
    vertices.forEach((index, k) => {
      this.fullGrip.addScaledVector(v.fromArray(this.full, index * 3), weight[k]! / sum);
      this.flatGrip.addScaledVector(v.fromArray(this.flat, index * 3), weight[k]! / sum);
    });
    this.skin.select(this.fullGrip);
    this.pushDirection.copy(normal).normalize();
    this.target.copy(target);
    this.grabbed = true;
  }
  drag(target: Vector3): void {
    this.target.copy(target);
  }
  release(): void {
    this.grabbed = false;
  }

  update(dt: number): boolean {
    if (dt <= 0) return false;
    this.carry += Math.min(dt, 0.1);
    const before = this.pressure,
      wasActive = this.skin.active;
    while (this.carry >= BALLOON_STEP) {
      this.carry -= BALLOON_STEP;
      const vent = Math.min(BALLOON_STEP, this.remaining);
      this.remaining -= vent;
      this.pressure *= Math.exp(-7 * vent);
      this.pressure = 1 - (1 - this.pressure) * Math.exp(-3 * (BALLOON_STEP - vent));
      if (this.remaining === 0 && this.pressure > 0.999) this.pressure = 1;
      this.pull.set(0, 0, 0);
      if (this.grabbed) {
        const grip = this.pull
          .copy(this.flatGrip)
          .lerp(this.fullGrip, this.pressure)
          .applyQuaternion(this.flight.attitude)
          .add(this.flight.neck);
        grip.sub(this.target).negate().clampLength(0, 0.65);
        this.inverse.copy(this.flight.attitude).invert();
        this.localOffset
          .copy(grip)
          .applyQuaternion(this.inverse)
          .addScaledVector(this.pushDirection, -0.15)
          .clampLength(0, 0.29);
        this.pull.multiplyScalar(65);
      }
      this.skin.step(BALLOON_STEP, this.grabbed ? this.localOffset : null, this.pressure);
      this.flight.step(this.pressure, this.pull);
    }
    this.mesh.position.copy(this.flight.neck);
    this.mesh.quaternion.copy(this.flight.attitude);
    this.flight.drawCord();
    if (before === this.pressure && !wasActive && !this.skin.active) return true;
    const geometry = this.mesh.geometry;
    const position = geometry.getAttribute('position') as BufferAttribute;
    const out = position.array as Float32Array;
    for (let i = 0; i < out.length; i++)
      out[i] = this.flat[i]! + this.pressure * (this.full[i]! - this.flat[i]!);
    this.skin.apply(out, this.full);
    position.needsUpdate = true;
    geometry.computeVertexNormals();
    geometry.computeBoundingSphere();
    geometry.computeBoundingBox();
    return true;
  }

  dispose(): void {
    this.tieGeometry.dispose();
    this.flight.dispose();
    this.mesh.geometry.dispose();
    this.mesh.material.dispose();
  }
}
