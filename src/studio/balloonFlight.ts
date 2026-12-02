import {
  BufferAttribute,
  BufferGeometry,
  CylinderGeometry,
  DynamicDrawUsage,
  Group,
  Mesh,
  MeshStandardNodeMaterial,
  Quaternion,
  Vector3,
} from 'three/webgpu';

const SEGMENTS = 14,
  LENGTH = 0.78,
  STEP = 1 / 120;
const ANCHOR_Y = 0.04;
const UP = new Vector3(0, 1, 0);
const YAW = new Quaternion().setFromAxisAngle(UP, -0.28);

// Position-based cord, from the weight on the pedestal to the neck of the balloon.
// The last particle represents its centre of buoyancy, held above the neck by the inflated envelope.
export class BalloonFlight {
  readonly group = new Group();
  readonly neck = new Vector3();
  readonly attitude = new Quaternion();
  private points: Vector3[] = [];
  private previous: Vector3[] = [];
  private delta = new Vector3();
  private velocity = new Vector3();
  private axis = new Vector3();
  private right = new Vector3();
  private cross = new Vector3();
  private cord = new BufferGeometry();
  private material = new MeshStandardNodeMaterial({
    color: '#f2e7d2',
    roughness: 0.92,
    emissive: '#49433b',
    emissiveIntensity: 0.34,
  });
  private weight = new Mesh(
    new CylinderGeometry(0.057, 0.067, ANCHOR_Y, 32),
    new MeshStandardNodeMaterial({ color: '#988061', metalness: 0.62, roughness: 0.43 }),
  );
  private time = 0;

  constructor() {
    for (let i = 0; i <= SEGMENTS; i++) {
      const t = i / SEGMENTS;
      this.points.push(new Vector3(0.24 * Math.sin(Math.PI * t), ANCHOR_Y + 0.51 * t, 0.06 * t));
    }
    this.points.push(this.points[SEGMENTS]!.clone().add(new Vector3(0.03, 0.53, 0)));
    this.previous = this.points.map((p) => p.clone());
    const sides = 6,
      indices: number[] = [];
    for (let i = 0; i < SEGMENTS; i++)
      for (let j = 0; j < sides; j++) {
        const a = i * sides + j,
          b = i * sides + ((j + 1) % sides);
        indices.push(a, b, a + sides, b, b + sides, a + sides);
      }
    this.cord.setIndex(indices);
    for (const key of ['position', 'normal'])
      this.cord.setAttribute(
        key,
        new BufferAttribute(new Float32Array((SEGMENTS + 1) * sides * 3), 3).setUsage(DynamicDrawUsage),
      );
    const string = new Mesh(this.cord, this.material);
    string.name = 'Ficelle';
    string.castShadow = true;
    this.weight.name = 'Lest';
    this.weight.position.y = ANCHOR_Y / 2;
    this.weight.receiveShadow = this.weight.castShadow = true;
    this.group.add(string, this.weight);
    this.pose();
    this.drawCord();
  }

  private constrain(a: number, b: number, length: number, wa: number, wb: number, tautOnly: boolean): void {
    const p = this.points[a]!,
      q = this.points[b]!;
    const d = this.delta.subVectors(q, p),
      distance = d.length();
    if (distance < 1e-7 || (tautOnly && distance <= length)) return;
    d.multiplyScalar((distance - length) / (distance * (wa + wb)));
    p.addScaledVector(d, wa);
    q.addScaledVector(d, -wb);
  }

  step(inflation: number, pull: Vector3): void {
    this.time += STEP;
    const centre = SEGMENTS + 1;
    // SI mass in grams. Studio coordinates use four units per metre.
    const volume =
      (((4 * Math.PI) / 3) *
        (0.56 - 0.04 * inflation) *
        (0.32 + 0.21 * inflation) *
        (0.08 + 0.26 * inflation)) /
      64;
    const displaced = 1200 * volume,
      mass = 4 + 166 * volume;
    const acceleration = (4 * 9.81 * (displaced - mass)) / (mass + 0.5 * displaced);
    for (let i = 1; i <= centre; i++) {
      const p = this.points[i]!,
        old = this.previous[i]!;
      const v = this.velocity.subVectors(p, old).multiplyScalar(Math.exp(-STEP * (i === centre ? 1.1 : 1.8)));
      old.copy(p);
      p.add(v);
      if (i === centre) {
        p.y += STEP * STEP * acceleration;
        // Faible courant d'air : le lest et la longueur de la ficelle bornent la dérive.
        p.x += STEP * STEP * (0.6 + 0.45 * Math.sin(this.time * 1.17));
        p.z += STEP * STEP * 0.35 * Math.cos(this.time * 0.83);
        p.addScaledVector(pull, STEP * STEP);
      } else p.y -= STEP * STEP * (i === SEGMENTS ? 2 : 4 * 9.81);
    }
    const height = 0.32 + 0.21 * inflation;
    for (let k = 0; k < 12; k++) {
      for (let i = 1; i <= SEGMENTS; i++) {
        const j = k % 2 ? SEGMENTS + 1 - i : i;
        this.constrain(j - 1, j, LENGTH / SEGMENTS, j === 1 ? 0 : 1, j === SEGMENTS ? 0.08 : 1, false);
      }
      this.constrain(0, SEGMENTS, LENGTH, 0, 1, true);
      this.constrain(SEGMENTS, centre, height, 1, 0.025, false);
      for (let i = 1; i <= SEGMENTS; i++) this.points[i]!.y = Math.max(0.006, this.points[i]!.y);
      const c = this.points[centre]!,
        n = this.axis.subVectors(c, this.points[SEGMENTS]!).normalize();
      const support = Math.hypot(
        height * n.y,
        (0.56 - 0.04 * inflation) * Math.sqrt(Math.max(0, 1 - n.y * n.y)),
      );
      c.y = Math.max(c.y, support);
    }
    this.pose();
  }

  private pose(): void {
    this.neck.copy(this.points[SEGMENTS]!);
    this.axis.subVectors(this.points[SEGMENTS + 1]!, this.neck).normalize();
    this.attitude.setFromUnitVectors(UP, this.axis).multiply(YAW);
  }

  drawCord(): void {
    const pos = this.cord.getAttribute('position'),
      norm = this.cord.getAttribute('normal');
    for (let i = 0; i <= SEGMENTS; i++) {
      const p = this.points[i]!;
      this.axis
        .subVectors(this.points[Math.min(SEGMENTS, i + 1)]!, this.points[Math.max(0, i - 1)]!)
        .normalize();
      this.right.set(0, 0, 1);
      if (Math.abs(this.axis.z) > 0.95) this.right.set(1, 0, 0);
      this.right.cross(this.axis).normalize();
      this.cross.crossVectors(this.axis, this.right);
      for (let j = 0; j < 6; j++) {
        const a = (2 * Math.PI * j) / 6;
        const n = this.delta
          .copy(this.right)
          .multiplyScalar(Math.cos(a))
          .addScaledVector(this.cross, Math.sin(a));
        norm.setXYZ(i * 6 + j, n.x, n.y, n.z);
        pos.setXYZ(i * 6 + j, p.x + 0.0055 * n.x, p.y + 0.0055 * n.y, p.z + 0.0055 * n.z);
      }
    }
    pos.needsUpdate = norm.needsUpdate = true;
    this.cord.computeBoundingSphere();
  }

  dispose(): void {
    this.cord.dispose();
    this.material.dispose();
    this.weight.geometry.dispose();
    this.weight.material.dispose();
  }
}

export const BALLOON_STEP = STEP;
