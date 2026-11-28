import { BufferAttribute, BufferGeometry, Mesh, type Material } from 'three/webgpu';

// Dimensions en pixels du masque des glyphes. Le volume est proportionnel au cube du rayon.
interface Strand {
  x: number; y: number; z: number; edgeX: number; volume: number; gap: number;
  length: number; age: number; pinch: number; retract: number; headCapacity: number; feedRate: number;
}
export interface DetachedDrop { x: number; y: number; z: number; radius: number }
const LIMIT = 80, RINGS = 29, SIDES = 20;
// Anneaux resserrés vers la pointe : le bulbe y change vite de section.
const AT = Float32Array.from({ length: RINGS }, (_, k) => Math.sin(Math.PI / 2 * k / (RINGS - 1)));

export class HangingLiquid {
  readonly mesh: Mesh;
  readonly strands: Strand[] = [];
  private positions = new BufferAttribute(new Float32Array(LIMIT * RINGS * SIDES * 3), 3);
  private normals = new BufferAttribute(new Float32Array(LIMIT * RINGS * SIDES * 3), 3);
  private radii = new Float32Array(RINGS);
  private cos = Array.from({ length: SIDES }, (_, j) => Math.cos(j * 2 * Math.PI / SIDES));
  private sin = Array.from({ length: SIDES }, (_, j) => Math.sin(j * 2 * Math.PI / SIDES));
  constructor(material: Material, private width: number, private baseline: number, private unit: number) {
    const geometry = new BufferGeometry(), indices: number[] = [];
    for (let i = 0; i < LIMIT * RINGS; i++) {
      if (i % RINGS === RINGS - 1) continue;
      for (let j = 0; j < SIDES; j++) {
        const a = i * SIDES + j, b = i * SIDES + (j + 1) % SIDES;
        indices.push(a, b, a + SIDES, b, b + SIDES, a + SIDES);
      }
    }
    geometry.setAttribute('position', this.positions);
    geometry.setAttribute('normal', this.normals);
    geometry.setIndex(indices); geometry.setDrawRange(0, 0);
    this.mesh = new Mesh(geometry, material);
    this.mesh.frustumCulled = false;
  }
  /** Alimente le filament actif à moins de `reach` pixels, sinon en amorce un. */
  feed(x: number, y: number, edgeX: number, z: number, volume: number, gap: number, reach = 8) {
    // Un bulbe absorbe ce qui coule à portée de son rayon : deux gouttes ne se traversent pas.
    let site: Strand | undefined, nearest = Infinity;
    for (const s of this.strands) {
      const bulb = Math.cbrt(s.volume), dx = Math.abs(s.x - x), dy = Math.abs(s.y - y);
      if (s.retract > 0 || dx >= Math.max(reach, 1.3 * bulb) || dy >= Math.max(5, 0.8 * bulb)) continue;
      const distance = Math.hypot(dx, dy);
      if (distance < nearest) { nearest = distance; site = s; }
    }
    // Débit moyen sur une demi-seconde : un apport isolé fait une larme courte,
    // un apport soutenu étire le filament même lorsque la tête a atteint sa taille de rupture.
    if (site) { site.volume += volume; site.feedRate += 2 * volume; return true; }
    if (this.strands.length >= LIMIT) return false;
    // Diamètre de rupture choisi en mm. La largeur de contact varie légèrement le long de l'arête.
    const grain = Math.sin(x * 0.73 + y * 0.41) * 437.3;
    const radius = (1.15 + 0.50 * (grain - Math.floor(grain))) / (250 * this.unit);
    this.strands.push({ x, y, edgeX, z, volume, gap, length: 0.5, age: 0, pinch: 0, retract: 0,
      headCapacity: radius ** 3, feedRate: 2 * volume });
    return true;
  }
  /** Un filament actif pend déjà à cet endroit. */
  has(x: number, y: number, reach = 8) {
    return this.strands.some(s => s.retract === 0 && Math.abs(s.x - x) < reach && Math.abs(s.y - y) < 5);
  }
  step(dt: number, stretchTime: number, stretchLength: number, detach: (drop: DetachedDrop) => void) {
    const decay = Math.exp(-2 * dt);
    for (let i = this.strands.length - 1; i >= 0; i--) {
      const s = this.strands[i]!;
      if (s.retract > 0) {
        s.length *= Math.exp(-19 * dt); s.retract -= dt;
        if (s.retract <= 0) this.strands.splice(i, 1);
        continue;
      }
      s.age += dt;
      s.feedRate *= decay;
      const load = s.volume / s.headCapacity;
      const bulb = Math.cbrt(Math.min(s.volume, s.headCapacity));
      // L'excédent reste dans la coulure et alimente les ruptures suivantes.
      const speed = 1 + Math.min(40, Math.max(0, load - 1) * 1.25);
      const response = 1 - Math.exp(-dt * 1.8 * speed / stretchTime);
      const supply = 1 - Math.exp(-s.feedRate / (2 * s.headCapacity));
      const target = Math.min(s.gap, (3 + bulb * (2.8 + 6.4 * supply) + Math.min(14, load * 1.8)) * stretchLength);
      s.length += Math.max(0, target - s.length) * response;
      if (s.length > target * 0.76 && (load >= 1 || s.age > 1.45 * stretchTime)) s.pinch += dt * 2.3 * speed / stretchTime;
      if (s.pinch >= 1) {
        detach({ x: s.x, y: Math.min(this.baseline, s.y + s.length), z: s.z, radius: bulb });
        if (s.volume <= s.headCapacity) { s.length *= 0.38; s.retract = 0.20; }
        else { s.volume -= s.headCapacity; s.length *= 0.62; s.pinch = s.age = 0; }
      }
    }
  }
  draw() {
    const P = this.positions.array as Float32Array, N = this.normals.array as Float32Array;
    for (const [i, s] of this.strands.entries()) {
      const bulb = Math.cbrt(Math.min(s.volume, s.headCapacity)) * (s.retract > 0 ? s.retract / 0.20 : 1);
      for (let k = 0; k < RINGS; k++) {
        const t = AT[k]!;
        const aboveTip = s.length * (1 - t);
        const headLength = Math.min(3.1 * bulb, s.length * 0.68);
        const u = Math.min(1, aboveTip / Math.max(0.01, headLength));
        const neck = 1 - 0.95 * Math.min(1, s.pinch) * Math.exp(-((aboveTip - headLength) ** 2) / Math.max(0.3, bulb ** 2));
        const stem = bulb * (0.21 + 0.51 * Math.exp(-s.length * t / 2.6)) * neck;
        // Profil en poire, arrondi à la pointe puis raccordé progressivement au fil.
        const head = s.retract > 0 ? 0 : Math.min(bulb, headLength / 2) * 2.1 * Math.sqrt(u) * (1 - u) ** 1.3;
        this.radii[k] = Math.hypot(stem * Math.min(1, Math.sqrt(4 * u)), head);
      }
      for (let k = 0; k < RINGS; k++) {
        const radius = this.radii[k]!, t = AT[k]!;
        const a = Math.max(0, k - 1), b = Math.min(RINGS - 1, k + 1);
        const slope = (this.radii[b]! - this.radii[a]!) / Math.max(1e-4, (AT[b]! - AT[a]!) * s.length);
        const scale = 1 / Math.hypot(1, slope);
        const x = s.x + (s.edgeX - s.x) * (1 - t) ** 6 - this.width / 2, y = (this.baseline - s.y - t * s.length) * this.unit;
        for (let j = 0, at = (i * RINGS + k) * SIDES * 3; j < SIDES; j++, at += 3) {
          const c = this.cos[j]!, d = this.sin[j]!;
          N[at] = c * scale; N[at + 1] = slope * scale; N[at + 2] = d * scale;
          P[at] = (x + c * radius) * this.unit; P[at + 1] = y; P[at + 2] = (s.z + radius * d) * this.unit;
        }
      }
    }
    for (const attr of [this.positions, this.normals]) {
      attr.clearUpdateRanges();
      if (this.strands.length) {
        attr.addUpdateRange(0, this.strands.length * RINGS * SIDES * 3);
        attr.needsUpdate = true;
      }
    }
    const g = this.mesh.geometry;
    g.setDrawRange(0, this.strands.length * (RINGS - 1) * SIDES * 6);
  }
  clear() { this.strands.length = 0; this.mesh.geometry.setDrawRange(0, 0); }
  dispose() { this.mesh.geometry.dispose(); }
}
