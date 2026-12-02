import { BufferAttribute, BufferGeometry, DynamicDrawUsage, LatheGeometry, Vector2, Vector3 } from 'three/webgpu';

/** Intersect the inside of a glass with the liquid half-space, including the free surface. */
export class BarLiquid extends BufferGeometry {
  private readonly wall: LatheGeometry;
  private readonly points = Array.from({ length: 5 }, () => new Vector3());
  private readonly normals = Array.from({ length: 5 }, () => new Vector3());
  private readonly distances = new Float64Array(3);
  private readonly polygon = new Uint8Array(4);
  private readonly centre = new Vector3();
  private readonly lastNormal = new Vector3();
  private lastLevel = NaN;
  private used = 0;
  private readonly positions: BufferAttribute;
  private readonly shading: BufferAttribute;

  constructor(profile: readonly Vector2[]) {
    super();
    const rim = profile[profile.length - 1]!;
    const rings = profile.map(p => new Vector2(Math.max(0, p.x - 0.0004), p.y + 0.0001));
    rings.push(new Vector2(0, rim.y + 0.0001));
    this.wall = new LatheGeometry(rings, 72);
    // At most two clipped wall triangles and one cap triangle per source triangle.
    const floats = this.wall.index!.count * 9;
    this.positions = new BufferAttribute(new Float32Array(floats), 3).setUsage(DynamicDrawUsage);
    this.shading = new BufferAttribute(new Float32Array(floats), 3).setUsage(DynamicDrawUsage);
    this.setAttribute('position', this.positions);
    this.setAttribute('normal', this.shading);
    this.wall.computeBoundingSphere();
    this.boundingSphere = this.wall.boundingSphere!.clone();
  }

  private vertex(p: Vector3, n: Vector3) {
    this.positions.setXYZ(this.used, p.x, p.y, p.z);
    this.shading.setXYZ(this.used++, n.x, n.y, n.z);
  }

  setSurface(level: number, normal: Vector3) {
    if (Math.abs(level - this.lastLevel) < 0.00002 && normal.distanceToSquared(this.lastNormal) < 1e-8) return;
    this.lastLevel = level;
    this.lastNormal.copy(normal);
    const index = this.wall.index!, pos = this.wall.getAttribute('position'), nor = this.wall.getAttribute('normal');
    const previous = this.used;
    this.used = 0;
    let haveCentre = false;
    for (let t = 0; t < index.count; t += 3) {
      for (let j = 0; j < 3; j++) {
        const k = index.getX(t + j);
        const p = this.points[j]!.fromBufferAttribute(pos, k);
        this.normals[j]!.fromBufferAttribute(nor, k);
        this.distances[j] = p.dot(normal) - level;
      }
      let count = 0, cut = 3, entry = -1, exit = -1;
      for (let j = 0; j < 3; j++) {
        const next = (j + 1) % 3, a = this.distances[j]!, b = this.distances[next]!;
        if (a <= 0) this.polygon[count++] = j;
        if ((a <= 0) === (b <= 0)) continue;
        const f = a / (a - b);
        this.points[cut]!.lerpVectors(this.points[j]!, this.points[next]!, f);
        this.normals[cut]!.lerpVectors(this.normals[j]!, this.normals[next]!, f).normalize();
        if (a <= 0) exit = cut; else entry = cut;
        this.polygon[count++] = cut++;
      }
      for (let j = 2; j < count; j++) {
        this.corner(0); this.corner(j - 1); this.corner(j);
      }
      if (entry >= 0 && exit >= 0) {
        if (!haveCentre) { this.centre.copy(this.points[entry]!); haveCentre = true; }
        this.vertex(this.centre, normal); this.vertex(this.points[entry]!, normal); this.vertex(this.points[exit]!, normal);
      }
    }
    // Some ray tracer importers read the complete attribute irrespective of drawRange.
    if (previous > this.used) (this.positions.array as Float32Array).fill(0, this.used * 3, previous * 3);
    this.setDrawRange(0, this.used);
    this.positions.needsUpdate = this.shading.needsUpdate = true;
  }

  private corner(slot: number) {
    const k = this.polygon[slot]!;
    this.vertex(this.points[k]!, this.normals[k]!);
  }

  override dispose() { this.wall.dispose(); super.dispose(); }
}
