import { Vector3 } from 'three/webgpu';

// A coarse elastic skin shares the angular coordinates of the rendered vinyl.
// Offsets propagate between neighbours. Their mean normal displacement estimates
// the change of enclosed volume and couples a local squeeze to the opposite face.
const A = 32,
  B = 16,
  COUNT = A * (B - 1) + 2;
const at = (r: number, s: number): number => (r === 0 ? 0 : r === B ? COUNT - 1 : 1 + (r - 1) * A + (s % A));

export class BalloonSkin {
  private offsets = new Float32Array(COUNT * 3);
  private velocities = new Float32Array(COUNT * 3);
  private rest = new Float32Array(COUNT * 3);
  private normals = new Float32Array(COUNT * 3);
  private area = new Float32Array(COUNT);
  private neighbours: number[][] = Array.from({ length: COUNT }, () => []);
  private grip = new Float32Array(COUNT);
  private corners: Uint16Array;
  private weights: Float32Array;
  active = false;

  constructor(full: Float32Array, sectors: number, rings: number) {
    const count = full.length / 3;
    this.corners = new Uint16Array(count * 4);
    this.weights = new Float32Array(count * 4);
    const normal = new Vector3();
    for (let r = 0; r <= rings; r++) {
      const pole = r === 0 || r === rings;
      for (let s = 0; s < (pole ? 1 : sectors); s++) {
        const i = pole ? (r === 0 ? 0 : count - 1) : 1 + (r - 1) * sectors + s;
        const u = (s * A) / sectors,
          v = (r * B) / rings;
        const a = Math.floor(u),
          b = Math.floor(v),
          h = u - a,
          k = v - b;
        const hi = Math.min(B, b + 1);
        this.corners.set([at(b, a), at(b, a + 1), at(hi, a), at(hi, a + 1)], i * 4);
        this.weights.set([(1 - h) * (1 - k), h * (1 - k), (1 - h) * k, h * k], i * 4);
        if (h || k) continue;
        const j = at(b, a);
        normal.fromArray(full, 3 * i).toArray(this.rest, 3 * j);
        normal
          .set(normal.x / 0.52 ** 2, (normal.y - 0.52) / 0.53 ** 2, normal.z / 0.34 ** 2)
          .normalize()
          .toArray(this.normals, 3 * j);
        this.area[j] = Math.max(0.02, Math.sin((Math.PI * b) / B));
        this.neighbours[j] = pole
          ? Array.from({ length: A }, (_, n) => at(b === 0 ? 1 : B - 1, n))
          : [at(b, a + 1), at(b, a + A - 1), at(b - 1, a), at(b + 1, a)];
      }
    }
  }

  select(point: Vector3): void {
    const sample = new Vector3();
    for (let j = 0; j < COUNT; j++)
      this.grip[j] = Math.exp(-sample.fromArray(this.rest, 3 * j).distanceToSquared(point) / 0.018);
    this.active = true;
  }

  step(dt: number, target: Vector3 | null, inflation: number): void {
    if (!this.active) return;
    const x = this.offsets,
      v = this.velocities;
    let volume = 0,
      area = 0,
      energy = 0;
    for (let j = 0; j < COUNT; j++) {
      const i = 3 * j,
        w = this.area[j]!;
      volume +=
        w * (x[i]! * this.normals[i]! + x[i + 1]! * this.normals[i + 1]! + x[i + 2]! * this.normals[i + 2]!);
      area += w;
    }
    const damping = Math.exp(-dt * 11);
    const pressure = (-volume / area) * (120 + 380 * inflation);
    for (let j = 0; j < COUNT; j++) {
      const adjacent = this.neighbours[j]!,
        grip = target ? 560 * this.grip[j]! : 0;
      for (let axis = 0; axis < 3; axis++) {
        const i = 3 * j + axis,
          here = x[i]!;
        let mean = 0;
        for (const n of adjacent) mean += x[3 * n + axis]!;
        const force =
          280 * (mean / adjacent.length - here) -
          (35 + 35 * inflation) * here +
          pressure * this.normals[i]! +
          grip * ((target?.getComponent(axis) ?? 0) - here);
        v[i] = (v[i]! + force * dt) * damping;
        energy = Math.max(energy, Math.abs(here), Math.abs(v[i]!));
      }
    }
    this.active = target !== null || energy > 0.0008;
    if (!this.active) {
      x.fill(0);
      v.fill(0);
      return;
    }
    for (let i = 0; i < x.length; i++) x[i] = x[i]! + v[i]! * dt;
  }

  apply(out: Float32Array, rest: Float32Array): void {
    if (!this.active) return;
    for (let i = 0; i < out.length / 3; i++) {
      const mobility = Math.min(1, rest[3 * i + 1]! / 0.1); // La peau reste liée au nœud.
      for (let k = 0; k < 4; k++) {
        const w = this.weights[4 * i + k]!,
          j = 3 * this.corners[4 * i + k]!;
        for (let a = 0; a < 3; a++) out[3 * i + a] = out[3 * i + a]! + mobility * w * this.offsets[j + a]!;
      }
    }
  }
}
