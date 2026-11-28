import { BoxGeometry, BufferAttribute, BufferGeometry, CanvasTexture, DirectionalLight, ExtrudeGeometry, Group, InstancedMesh, LatheGeometry, Mesh,
  MeshPhysicalNodeMaterial, Object3D, Path, PlaneGeometry, Shape, SphereGeometry, type Texture, Vector2 } from 'three/webgpu';
import { color, float, mix, normalMap, positionLocal, smoothstep, texture, uv, vec2, vec3 } from 'three/tsl';
import { HangingLiquid, type DetachedDrop } from './hangingLiquid.js';
import { Puddle, type PuddleRow } from './liquidPuddle.js';
import { contours } from 'd3-contour';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

export const TYPE_FACES = { 'bricolage-grotesque': 'Bricolage Grotesque', fraunces: 'Fraunces', oswald: 'Oswald' };
export type Face = keyof typeof TYPE_FACES;
export interface TypeSettings { text: string; face: Face; weight: number }
const W = 480, H = 176, BASE = H - 10, UNIT = 1.55 / W, DEPTH = 14;
// Socle à deux étages (unités de scène, repère du plateau haut) : les lettres portent sur un plateau en surplomb, le liquide
// y forme une nappe, franchit l'arête avant, pend en filaments puis s'étale sur le plateau bas, plus large et plus profond.
const CELL = 1.66 / 256, SLAB_NX = 256, LOWER_NX = 288, LOWER_ROWS = 40;
const SLAB_TOP = -0.0005, SLAB_FRONT = 0.15, SLAB_EDGE = 0.009, SLAB_THICK = 0.035, FOOT = 0.047;
const RISE = 0.165, LOWER_TOP = SLAB_TOP - RISE, LOWER_BACK = 0.068;
/** Volume de scène d'une goutte de rayon 1 px. */
const DROP = 4 / 3 * Math.PI * UNIT ** 3;
// Une unité du studio mesure 250 mm. Hauteur du film déposé, puis surépaisseur mobile.
const FILM_HEIGHT = 0.23 / 250, RIVULET_HEIGHT = 0.64 / 250;
/** Rangées de la nappe du plateau haut : dessus, arête arrondie, chant avant. */
function slabRows(): PuddleRow[] {
  const flat = SLAB_FRONT - SLAB_EDGE - FOOT, arc = SLAB_EDGE * Math.PI / 2, face = SLAB_THICK - 2 * SLAB_EDGE;
  return Array.from({ length: Math.round((flat + arc + face) / CELL) }, (_, j) => {
    const d = (j + 0.5) * CELL;
    // Dessus en légère pente vers l'avant : la nappe finit par gagner l'arête au lieu de s'étaler en tous sens.
    if (d < flat) return { y: SLAB_TOP, z: FOOT + d, ny: 1, nz: 0, slope: 0.1 };
    const turn = Math.min(Math.PI / 2, (d - flat) / SLAB_EDGE), drop = Math.max(0, d - flat - arc);
    return { y: SLAB_TOP - SLAB_EDGE * (1 - Math.cos(turn)) - drop, z: SLAB_FRONT - SLAB_EDGE * (1 - Math.sin(turn)),
      ny: Math.cos(turn), nz: Math.sin(turn), slope: Math.max(0.1, Math.sin(turn)) };
  });
}
// Godet (profil du tour, repère local) : point de la lèvre d'où part le filet, direction de la paroi intérieure vers la lèvre.
const CUP_LIP = new Vector2(0.0425, 0.002), CUP_WALL = new Vector2(0.01, 0.111).normalize();
/** Vitesse du liquide à la lèvre, hauteur de la lèvre au-dessus des lettres, pesanteur et vitesse limite (px, s). */
const EXIT = 90, LIFT = 55, GRAVITY = 9810 / (UNIT * 250), TERMINAL = 2200;
const fonts = new Map<Face, Promise<void>>();
function loadFace(face: Face) {
  let pending = fonts.get(face);
  if (!pending) {
    const font = new FontFace(TYPE_FACES[face], `url(type-fonts/${face}.woff2)`, { weight: '200 700' });
    pending = font.load().then(f => { document.fonts.add(f); }).catch(err => { fonts.delete(face); throw err; });
    fonts.set(face, pending);
  }
  return pending;
}
function surface() {
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H;
  return canvas.getContext('2d', { willReadFrequently: true })!;
}

/** Un même masque définit le volume des glyphes et la surface sur laquelle adhèrent les filets. */
function lettering({ text, face, weight }: TypeSettings) {
  const ctx = surface();
  ctx.font = `${weight} 128px "${TYPE_FACES[face]}"`;
  const m = ctx.measureText(text);
  const width = Math.max(1, m.actualBoundingBoxLeft + m.actualBoundingBoxRight);
  const scale = Math.min((W - 20) / width, (H - 36) / Math.max(1, m.actualBoundingBoxAscent + m.actualBoundingBoxDescent));
  ctx.translate((W - width * scale) / 2, BASE);
  ctx.scale(scale, scale);
  ctx.fillText(text, m.actualBoundingBoxLeft, -m.actualBoundingBoxDescent);
  const rgba = ctx.getImageData(0, 0, W, H).data;
  const mask = Uint8Array.from({ length: W * H }, (_, i) => rgba[i * 4 + 3]!);
  const polygons = contours().size([W, H]).contour(Array.from(mask), 128).coordinates;
  const shapes = polygons.map(rings => {
    const paths = rings.map(ring => ring.slice(0, -1).map(p => new Vector2((p[0]! - W / 2) * UNIT, (BASE - p[1]!) * UNIT)));
    const shape = new Shape(paths[0]);
    shape.holes = paths.slice(1).map(points => new Path(points));
    return shape;
  });
  const geometry = new ExtrudeGeometry(shapes, { depth: DEPTH * UNIT, bevelEnabled: true,
    bevelThickness: 0.0018, bevelSize: 0.0015, bevelSegments: 2, curveSegments: 2 });
  const pos = geometry.attributes.position!, uv = geometry.attributes.uv!;
  for (let i = 0; i < pos.count; i++) uv.setXY(i, pos.getX(i) / (W * UNIT) + 0.5, 1 - (BASE - pos.getY(i) / UNIT) / H);
  return { geometry, mask, canvas: ctx.canvas };
}

interface Drop extends DetachedDrop { vx: number; vy: number; wet: boolean; touched: boolean; fromStrand: boolean; born: number }
interface Faller { x: number; y: number; vy: number; radius: number }

// Une empreinte à bord doux conserve un gradient de hauteur au bord de la nappe.
function meniscus() {
  const c = document.createElement('canvas'); c.width = c.height = 32;
  const ctx = c.getContext('2d')!;
  const g = ctx.createRadialGradient(16, 16, 0, 16, 16, 16);
  g.addColorStop(0, 'rgba(255,255,255,0.30)'); g.addColorStop(0.65, 'rgba(255,255,255,0.19)');
  g.addColorStop(1, 'rgba(255,255,255,0)'); ctx.fillStyle = g; ctx.fillRect(0, 0, 32, 32);
  return c;
}
/**
 * Filet continu, du fond du godet au premier impact. L'appelant donne l'axe anneau par anneau (pixels du masque, y vers
 * le bas) ; la section est une ellipse d'épaisseur `thick` dans le plan de l'axe et de demi-largeur `wide` en profondeur,
 * posée (`rest`) et cintrée (`bend`) sur la paroi du godet de rayon `curve`.
 */
class PourStream {
  static readonly RINGS = 64;
  static readonly TONGUE = 8;
  private readonly sides = 18;
  readonly x = new Float32Array(PourStream.RINGS);
  readonly y = new Float32Array(PourStream.RINGS);
  readonly z = new Float32Array(PourStream.RINGS);
  readonly thick = new Float32Array(PourStream.RINGS);
  readonly wide = new Float32Array(PourStream.RINGS);
  readonly rest = new Float32Array(PourStream.RINGS);
  readonly bend = new Float32Array(PourStream.RINGS);
  private positions = new BufferAttribute(new Float32Array(PourStream.RINGS * this.sides * 3), 3);
  readonly geometry = new BufferGeometry();
  constructor() {
    const indices = [];
    for (let r = 0; r < PourStream.RINGS - 1; r++) for (let s = 0; s < this.sides; s++) {
      const a = r * this.sides + s, b = r * this.sides + (s + 1) % this.sides;
      indices.push(a, b, a + this.sides, b, b + this.sides, a + this.sides);
    }
    this.geometry.setAttribute('position', this.positions); this.geometry.setIndex(indices);
  }
  place(curve: number) {
    const last = PourStream.RINGS - 1;
    let tx = 0, ty = 1;
    for (let r = 0; r <= last; r++) {
      const a = Math.max(0, r - 1), b = Math.min(last, r + 1);
      const dx = this.x[b]! - this.x[a]!, dy = this.y[b]! - this.y[a]!, length = Math.hypot(dx, dy);
      if (length > 1e-4) { tx = dx / length; ty = dy / length; }
      // Normale de l'axe tournée vers le haut de la paroi : le liquide repose dessus.
      const nx = ty, ny = -tx, thick = this.thick[r]!, wide = this.wide[r]!;
      const cx = this.x[r]! + nx * thick * this.rest[r]!, cy = this.y[r]! + ny * thick * this.rest[r]!;
      for (let s = 0; s < this.sides; s++) {
        const angle = s * 2 * Math.PI / this.sides, side = wide * Math.sin(angle);
        const offset = thick * Math.cos(angle) + this.bend[r]! * (curve - Math.sqrt(Math.max(0, curve * curve - side * side)));
        this.positions.setXYZ(r * this.sides + s, (cx + nx * offset - W / 2) * UNIT, (BASE - cy - ny * offset) * UNIT,
          (this.z[r]! + side) * UNIT);
      }
    }
    this.positions.needsUpdate = true; this.geometry.computeVertexNormals();
  }
}
export class LiquidType {
  readonly group = new Group();
  private upper = new Group();
  private ink = surface();
  private film = new CanvasTexture(this.ink.canvas);
  private body = surface();
  private bodyFilm = new CanvasTexture(this.body.canvas);
  private edgeInk = surface();
  private edgeFilm = new CanvasTexture(this.edgeInk.canvas);
  private silhouette = new CanvasTexture(surface().canvas);
  private brush = meniscus();
  private glaze = new Mesh(new PlaneGeometry(W * UNIT, H * UNIT, 192, 72),
    new MeshPhysicalNodeMaterial({ color: '#910d24', roughness: 0.19, clearcoat: 1, clearcoatRoughness: 0.12 }));
  private material = new MeshPhysicalNodeMaterial({ metalness: 0.16, clearcoat: 0.55 });
  readonly letters = new Mesh(new BufferGeometry(), this.material);
  private drops = new InstancedMesh(new SphereGeometry(1, 20, 14),
    new MeshPhysicalNodeMaterial({ color: '#a40c22', roughness: 0.19, clearcoat: 1, clearcoatRoughness: 0.12 }), 720);
  private cup = new Mesh(new LatheGeometry([
    new Vector2(0, -0.116), new Vector2(0.035, -0.116), new Vector2(0.044, -0.005),
    new Vector2(0.045, 0), new Vector2(0.041, 0.002), new Vector2(0.031, -0.109), new Vector2(0, -0.109),
  ], 48), new MeshPhysicalNodeMaterial({ color: '#a88c78', metalness: 0.63, roughness: 0.23 }));
  private stamp = new Object3D();
  private stream = new PourStream();
  private jet = new Mesh(this.stream.geometry, this.drops.material);
  private hanging = new HangingLiquid(this.drops.material as MeshPhysicalNodeMaterial, W, BASE, UNIT);
  // Deux étages : plateau haut en surplomb sur un pied en retrait, plateau bas.
  private base = new Mesh(new RoundedBoxGeometry(1.66, SLAB_THICK, 0.30, 3, SLAB_EDGE),
    new MeshPhysicalNodeMaterial({ color: '#362f32', roughness: 0.28, metalness: 0.45 }));
  private riser = new Mesh(new BoxGeometry(1.5, RISE - SLAB_THICK, 0.2), this.base.material);
  private lower = new Mesh(new RoundedBoxGeometry(LOWER_NX * CELL + 0.02, SLAB_THICK, 0.49, 3, SLAB_EDGE), this.base.material);
  private sheet = new Puddle(SLAB_NX, slabRows(), CELL, -SLAB_NX * CELL / 2);
  private pond = new Puddle(LOWER_NX, Array.from({ length: LOWER_ROWS }, (_, j) => (
    { y: LOWER_TOP, z: LOWER_BACK + (j + 0.5) * CELL, ny: 1, nz: 0, slope: 0 })), CELL, -LOWER_NX * CELL / 2);
  /** Hauteur libre sous l'arête du plateau haut, en pixels du masque. */
  private gap: number;
  private drip: HangingLiquid;
  private cascade = new Group();
  private fallers: Faller[] = [];
  private falling = new InstancedMesh(this.drops.geometry, this.drops.material, 96);
  private spill = new Float32Array(SLAB_NX);
  private pending = new Float32Array(SLAB_NX);
  private particles: Drop[] = [];
  private mask = new Uint8Array(W * H);
  private revision = 0;
  private clock = 0;
  private pourTime = 0;
  private aimX: number | null = null;
  private emitted = 0;
  private emissionRate = 110;
  private dropScale = 1;
  private jetWidth = 1;
  private drainageSpeed = 34;
  private stretchTime = 1;
  private stretchLength = 1;
  private minX = 0;
  private maxX = W;
  private top = 0;
  private shadowDirty = false;
  private bodyWet = false;
  // Historique de la lèvre (position et vitesse de sortie par pas) : le filet dessine ce qui a réellement été versé.
  private ticks = 0;
  private run = { start: 0, end: -1e9, on: false };
  private lipX = new Float32Array(512);
  private lipVx = new Float32Array(512);
  private lipVy = new Float32Array(512);
  private tilt = -1.9;
  private aimed = 0;
  private carry = 0;
  private streamEnd = 0;
  private trace = { x: new Float32Array(420), y: new Float32Array(420), speed: new Float32Array(420), age: new Float32Array(420),
    length: new Float32Array(420) };
  constructor() {
    const film = texture(this.film).r;
    const edge = texture(this.edgeFilm).r;
    const depth = positionLocal.z.div(DEPTH * UNIT).oneMinus().clamp(0, 1);
    const wrap = smoothstep(0, 0.12, edge.sub(depth.mul(0.93)));
    const coverage = mix(film, wrap, smoothstep(0.01, 0.12, depth));
    this.material.colorNode = mix(color('#b7a594'), color('#8a0e22'), coverage);
    this.material.roughnessNode = mix(0.46, 0.16, coverage);
    this.material.bumpMap = this.film; this.material.bumpScale = 0.003;
    const outline = texture(this.silhouette).a;
    this.glaze.position.set(0, (BASE - H / 2) * UNIT, DEPTH * UNIT + 0.0018);
    this.glaze.material.maskNode = film.greaterThan(0.065).and(outline.greaterThan(0.5));
    const thickness = texture(this.bodyFilm).r;
    this.glaze.material.positionNode = positionLocal.add(vec3(0, 0,
      texture(this.film).level(float(0)).r.mul(FILM_HEIGHT).add(texture(this.bodyFilm).level(float(0)).r.mul(RIVULET_HEIGHT))));
    // Les dérivées du relief sont exprimées dans les mêmes unités que le volume extrudé.
    const height = (du: number, dv: number) => {
      const coord = uv().add(vec2(du / W, dv / H));
      return texture(this.film, coord).r.mul(FILM_HEIGHT).add(texture(this.bodyFilm, coord).r.mul(RIVULET_HEIGHT));
    };
    const relief = normalMap(vec3(height(-1, 0).sub(height(1, 0)), height(0, -1).sub(height(0, 1)), 2 * UNIT)
      .normalize().mul(0.5).add(0.5));
    this.glaze.material.normalNode = this.glaze.material.clearcoatNormalNode = relief;
    this.glaze.material.colorNode = mix(color('#b7a594'), mix(color('#a11028'), color('#650b19'), thickness),
      smoothstep(0.05, 0.8, film.add(thickness)));
    this.glaze.receiveShadow = true;
    this.letters.castShadow = this.letters.receiveShadow = true;
    this.drops.frustumCulled = this.falling.frustumCulled = false;
    this.falling.count = 0;
    this.base.position.y = SLAB_TOP - SLAB_THICK / 2;
    this.riser.position.set(0, SLAB_TOP - SLAB_THICK - (RISE - SLAB_THICK) / 2, LOWER_BACK - 0.1);
    this.lower.position.set(0, LOWER_TOP - SLAB_THICK / 2, 0.095);
    this.base.castShadow = this.riser.castShadow = true;
    this.base.receiveShadow = this.riser.receiveShadow = this.lower.receiveShadow = true;
    // Les filaments pendent de l'arête basse du chant avant, jusqu'au plateau bas.
    const rows = slabRows(), root = rows[rows.length - 1]!.y - CELL / 2;
    this.gap = Math.round((root - LOWER_TOP) / UNIT);
    this.drip = new HangingLiquid(this.drops.material as MeshPhysicalNodeMaterial, W, this.gap, UNIT);
    this.cascade.position.y = root - this.gap * UNIT;
    this.cascade.add(this.drip.mesh, this.falling);
    const softbox = new DirectionalLight('#ffe9dc', 2.0);
    softbox.position.set(-1.7, 2.4, 3);
    this.jet.frustumCulled = false;
    this.upper.position.y = RISE;
    this.upper.add(this.letters, this.glaze, this.drops, this.base, this.riser, this.lower, this.sheet.mesh, this.pond.mesh,
      this.cascade, this.cup, this.jet, this.hanging.mesh);
    this.group.add(this.upper, softbox, softbox.target);
    this.clear();
  }
  setEnvironment(map: Texture) {
    this.glaze.material.envMap = map;
    this.drops.material.envMap = map;
    this.sheet.setEnvironment(map); this.pond.setEnvironment(map);
  }
  setViscosity(fraction: number) {
    const offset = 2 * fraction - 1;
    this.drainageSpeed = 34 * 0.52 ** offset;
    this.stretchLength = 2.3 ** offset;
    this.stretchTime = 3.2 ** offset;
  }
  setFlow(fraction: number) {
    // À mi-course on retrouve le jet initial. Le volume émis vaut cadence × rayon³.
    const rate = 2 * fraction;
    this.emissionRate = 110 * rate ** 0.7;
    this.dropScale = rate ** 0.4;
    this.jetWidth = rate ** 0.95;
  }
  async set(settings: TypeSettings): Promise<boolean> {
    const revision = ++this.revision;
    await loadFace(settings.face);
    if (revision !== this.revision) return false;
    const { geometry, mask, canvas } = lettering(settings);
    this.letters.geometry.dispose();
    this.letters.geometry = geometry;
    this.mask = mask;
    this.silhouette.image = canvas; this.silhouette.needsUpdate = true;
    this.minX = W; this.maxX = 0; this.top = H;
    for (let i = 0; i < mask.length; i++) if (mask[i]! >= 128) {
      this.minX = Math.min(this.minX, i % W); this.maxX = Math.max(this.maxX, i % W);
      this.top = Math.min(this.top, Math.floor(i / W));
    }
    this.clear(); this.shadowDirty = true;
    return true;
  }
  pour() { this.aimX = null; if (this.top < H) this.pourTime = 4.4; }
  aim(localX: number) { this.aimX = Math.max(this.minX, Math.min(this.maxX, localX / UNIT + W / 2)); }
  /** Le godet se retire ; ce qui a déjà quitté la lèvre finit de tomber. */
  stopPour() { this.aimX = null; this.pourTime = 0; this.cup.visible = false; }
  clear() {
    this.stopPour();
    this.pourTime = this.emitted = this.clock = 0;
    this.run.on = false; this.run.end = -1e9; this.jet.visible = false;
    this.particles.length = this.drops.count = 0;
    this.fallers.length = this.falling.count = 0;
    this.spill.fill(0); this.pending.fill(0);
    this.sheet.clear(); this.pond.clear();
    this.hanging.clear(); this.drip.clear();
    this.cup.visible = false;
    this.ink.globalAlpha = this.edgeInk.globalAlpha = 1;
    this.ink.fillStyle = 'black'; this.ink.fillRect(0, 0, W, H);
    this.edgeInk.fillStyle = 'black'; this.edgeInk.fillRect(0, 0, W, H);
    this.body.fillStyle = 'black'; this.body.fillRect(0, 0, W, H);
    this.film.needsUpdate = this.edgeFilm.needsUpdate = this.bodyFilm.needsUpdate = true;
  }
  private solid(x: number, y: number) {
    return x >= 0 && x < W && y >= 0 && y < H && this.mask[Math.floor(y) * W + Math.floor(x)]! >= 128;
  }
  /** Premier contact le long du déplacement : une goutte en chute peut franchir un trait fin en un seul pas. */
  private impactFraction(x: number, y: number, dx: number, dy: number) {
    const steps = Math.max(1, Math.ceil(Math.max(Math.abs(dx), Math.abs(dy))));
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      if (y + dy * t >= BASE + 1 || this.solid(x + dx * t, y + dy * t)) return t;
    }
    return 1;
  }
  private spillOver(x: number, y: number, edgeX: number, d: Drop) {
    // L'espace libre sous le bord borne la longueur du filament (socle ou prochaine traverse).
    let gap = 0;
    while (y + gap < BASE && !this.solid(x, y + gap + 1)) gap++;
    if (gap < 6) return false;
    if (!this.hanging.feed(x, y, edgeX, DEPTH - 0.4, d.radius ** 3, gap)) return false;
    this.edgeInk.drawImage(this.brush, edgeX - 3, y - 3, 6, 6);
    this.ink.drawImage(this.brush, edgeX - 3, y - 3, 6, 6);
    return true;
  }
  private detach = (d: DetachedDrop) => {
    this.particles.push({ ...d, vx: 0, vy: 19, wet: false, touched: true, fromStrand: true, born: this.ticks });
  };
  private release = (d: DetachedDrop) => { this.fallers.push({ x: d.x, y: d.y, vy: 19, radius: d.radius }); };
  private tick(h: number) {
    if (this.pourTime > 0) {
      const u = Math.min(1, (4.4 - this.pourTime) / 4);
      const source = this.aimX ?? (this.minX + (this.maxX - this.minX) * (0.015 + 0.97 * u));
      // Godet basculé au-delà de l'horizontale : le liquide glisse sur la paroi basse, quitte la lèvre à la vitesse de la
      // paroi, puis tombe. La lèvre est reculée du trajet horizontal de la chute : l'impact reste à l'aplomb de la visée.
      const tilt = this.tilt = -1.9 - 0.3 * u, cos = Math.cos(tilt), sin = Math.sin(tilt);
      const slide = EXIT * (CUP_WALL.x * cos - CUP_WALL.y * sin), vy = -EXIT * (CUP_WALL.x * sin + CUP_WALL.y * cos);
      // Le liquide garde la vitesse du godet qui se déplace : le filet ne traîne pas derrière lui.
      if (!this.run.on) this.carry = this.aimX === null ? (this.maxX - this.minX) * 0.97 / 4 : 0;
      else this.carry += (Math.max(-220, Math.min(220, (source - this.aimed) / h)) - this.carry) * (1 - Math.exp(-h / 0.12));
      this.aimed = source;
      const vx = slide + this.carry;
      const lip = source - vx * (-vy + Math.sqrt(vy * vy + 2 * GRAVITY * LIFT)) / GRAVITY;
      this.cup.rotation.z = tilt;
      this.cup.visible = true;
      this.cup.position.set((lip - W / 2) * UNIT - (CUP_LIP.x * cos - CUP_LIP.y * sin),
        (BASE - this.top + LIFT) * UNIT - (CUP_LIP.x * sin + CUP_LIP.y * cos), DEPTH * UNIT);
      if (!this.run.on) { this.run.on = true; this.run.start = this.ticks; }
      this.run.end = this.ticks;
      const slot = this.ticks % this.lipX.length;
      this.lipX[slot] = lip; this.lipVx[slot] = vx; this.lipVy[slot] = vy;
      if (this.aimX === null) this.pourTime = Math.max(0, this.pourTime - h);
      this.emitted += this.emissionRate * h;
      while (this.emitted >= 1) {
        this.emitted--;
        if (this.particles.length + this.hanging.strands.length < this.drops.instanceMatrix.count) this.particles.push({
          x: lip + (Math.random() - 0.5) * 4, y: this.top - LIFT, vx: vx + (Math.random() - 0.5) * 9, vy,
          radius: (1.0 + Math.random() * 0.9) * this.dropScale, z: DEPTH + 1.0, wet: false, touched: false, fromStrand: false,
          born: this.ticks });
      }
    } else { this.cup.visible = false; this.run.on = false; }
    let wrote = false;
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const d = this.particles[i]!, x0 = d.x;
      const vy0 = d.vy;
      d.vy = Math.min(d.wet ? this.drainageSpeed : TERMINAL, d.vy + (d.wet ? this.drainageSpeed : GRAVITY) * h);
      const dy = (vy0 + d.vy) * 0.5 * h, dx = d.vx * h;
      const fraction = d.wet ? 1 : this.impactFraction(d.x, d.y, dx, dy);
      const y = d.y + dy * fraction;
      let x = d.x + dx * fraction;
      if (d.wet && !this.solid(x, y)) {
        // Au bord d'une diagonale, la goutte suit la face si elle reste à portée de son ménisque.
        for (let reach = 1; reach <= Math.ceil(d.radius); reach++) {
          if (this.solid(x - reach, y)) { x -= reach; break; }
          if (this.solid(x + reach, y)) { x += reach; break; }
        }
      }
      const wet = this.solid(x, y);
      if (wet || d.wet) this.ink.globalAlpha = this.edgeInk.globalAlpha = Math.min(1, (d.radius / 1.55) ** 3);
      // Le film suit les fûts et les joues. Seule la perte de support sous sa trajectoire crée un pendant.
      if (d.wet && !wet && this.spillOver(x, y, x0, d)) {
        this.particles.splice(i, 1); wrote = true; continue;
      }
      if (wet) {
        d.touched = true;
        // L'impact efface l'élan du filet : le liquide s'étale des deux côtés.
        if (!d.wet) { d.vy = 5; d.vx = (Math.random() - 0.5) * 55; }
        d.vx *= Math.exp(-h * 1.15);
        d.z += (DEPTH + 2.8 - d.z) * (1 - Math.exp(-10 * h));
        const spread = 2.65 * d.radius;
        this.ink.drawImage(this.brush, x - spread, y - spread, spread * 2, spread * 2);
        if (!this.solid(x - spread, y) || !this.solid(x + spread, y) || !this.solid(x, y - spread)) {
          this.edgeInk.drawImage(this.brush, x - spread, y - spread, spread * 2, spread * 2);
        }
        wrote = true;
      }
      d.x = x; d.y = y; d.wet = wet;
      if (y >= BASE + 1) {
        // Premier étage : le liquide rejoint la nappe au pied des lettres.
        this.sheet.add(((x - W / 2) * UNIT + SLAB_NX * CELL / 2) / CELL - 0.5, 0.6, DROP * d.radius ** 3);
        this.particles.splice(i, 1);
      }
    }
    this.hanging.step(h, this.stretchTime, this.stretchLength, this.detach);
    this.drip.step(h, this.stretchTime, this.stretchLength, this.release);
    for (let i = this.fallers.length - 1; i >= 0; i--) {
      const f = this.fallers[i]!;
      f.vy = Math.min(TERMINAL, f.vy + GRAVITY * h); f.y += f.vy * h;
      if (f.y < this.gap) continue;
      // Second étage : la goutte s'étale sur le plateau bas, à l'aplomb de l'arête.
      this.pond.add(((f.x - W / 2) * UNIT + LOWER_NX * CELL / 2) / CELL - 0.5, (SLAB_FRONT + 0.004 - LOWER_BACK) / CELL - 0.5,
        DROP * f.radius ** 3);
      this.fallers.splice(i, 1);
    }
    this.ticks++;
    return wrote;
  }
  /** Nappes des deux étages, et passage de l'une à l'autre par les filaments de l'arête. */
  private flow(dt: number) {
    const mobility = 600 * this.drainageSpeed / 34;
    this.sheet.step(dt, mobility, this.spill);
    this.pond.step(dt, mobility);
    const reach = Math.ceil(9 / (CELL * 250)); // voisinage collecté sous la lèvre, en cellules
    for (let i = 0; i < SLAB_NX; i++) this.pending[i] = this.pending[i]! + this.spill[i]! / DROP;
    this.spill.fill(0);
    for (let i = 0; i < SLAB_NX; i++) {
      const peak = this.pending[i]!;
      if (!peak) continue;
      const lo = Math.max(0, i - reach), hi = Math.min(SLAB_NX - 1, i + reach);
      let volume = 0, moment = 0, maximum = 0;
      for (let j = lo; j <= hi; j++) {
        const v = this.pending[j]!;
        volume += v; moment += (j + 0.5) * v; maximum = Math.max(maximum, v);
      }
      if (peak < maximum) continue;
      const x = (moment / volume - SLAB_NX / 2) * CELL / UNIT + W / 2;
      const mm = x * UNIT * 250;
      // Hystérésis de mouillage : l'arête retient un ménisque jusqu'à la rupture locale.
      // Une irrégularité fixe du bord module le seuil, puis le filet mouillé draine son voisinage.
      const pinning = 0.5 + 0.27 * Math.sin(mm * 0.19) + 0.23 * Math.sin(mm * 0.47 + 1.7);
      const capture = (11 + 6 * pinning) / (250 * UNIT);
      if (volume < 6 + 15 * pinning && !this.drip.has(x, 0, capture)) continue;
      if (this.drip.feed(x, 0, x, (SLAB_FRONT + 0.0015) / UNIT, volume, this.gap, capture)) this.pending.fill(0, lo, hi + 1);
    }
  }
  /** Reconstruit le filet à partir de l'historique de la lèvre ; renvoie faux s'il n'y a rien à montrer. */
  private placeStream() {
    const { run, trace, stream: s } = this;
    const first = run.on ? 0 : (this.ticks - run.end) / 120, head = (this.ticks - run.start) / 120;
    const origin = this.top - LIFT;
    let count = 0, landed = false;
    for (let age = first; count < trace.x.length; age += 1 / 240) {
      const a = Math.min(age, head);
      const at = Math.max(run.start, Math.min(run.end, this.ticks - a * 120)), i0 = Math.floor(at), f = at - i0;
      const s0 = i0 % this.lipX.length, s1 = Math.min(run.end, i0 + 1) % this.lipX.length;
      const vx = this.lipVx[s0]! * (1 - f) + this.lipVx[s1]! * f, vy = this.lipVy[s0]! * (1 - f) + this.lipVy[s1]! * f;
      const cut = (TERMINAL - vy) / GRAVITY;
      let x = this.lipX[s0]! * (1 - f) + this.lipX[s1]! * f + vx * a;
      let y = origin + (a < cut ? vy * a + GRAVITY / 2 * a * a : vy * cut + GRAVITY / 2 * cut * cut + TERMINAL * (a - cut));
      if (count) {
        const x0 = trace.x[count - 1]!, y0 = trace.y[count - 1]!, dx = x - x0, dy = y - y0;
        const hit = this.impactFraction(x0, y0, dx, dy);
        x = x0 + dx * hit; y = y0 + dy * hit;
      }
      trace.x[count] = x; trace.y[count] = y; trace.age[count] = a;
      trace.speed[count] = Math.hypot(vx, Math.min(TERMINAL, vy + GRAVITY * a));
      trace.length[count] = count ? trace.length[count - 1]! + Math.hypot(x - trace.x[count - 1]!, y - trace.y[count - 1]!) : 0;
      count++;
      if (y >= BASE || this.solid(x, y)) { landed = true; break; }
      if (age >= head) break;
    }
    const total = count ? trace.length[count - 1]! : 0;
    if (count < 2 || total < 0.5 || this.emissionRate <= 0) return false;
    this.streamEnd = trace.age[count - 1]!;
    const tongue = PourStream.TONGUE, rings = PourStream.RINGS - tongue, curve = 0.0405 / UNIT;
    const reference = 1.05 * this.jetWidth;
    let k = 0;
    for (let r = 0; r < rings; r++) {
      // Anneaux resserrés aux deux bouts : la nappe du bec et la tête (ou le pied) du filet y changent vite de section.
      const along = total * (0.5 - 0.5 * Math.cos(Math.PI * r / (rings - 1)));
      while (k < count - 2 && trace.length[k + 1]! < along) k++;
      const f = Math.max(0, Math.min(1, (along - trace.length[k]!) / Math.max(1e-6, trace.length[k + 1]! - trace.length[k]!)));
      const lerp = (v: Float32Array) => v[k]! * (1 - f) + v[k + 1]! * f;
      // Débit conservé : la section diminue quand le liquide accélère. Au bec, nappe large et mince qui se referme en fil.
      const radius = reference * Math.sqrt(320 / Math.max(70, lerp(trace.speed)));
      const sheet = Math.exp(-lerp(trace.age) / 0.08), after = total - along;
      let scale = 1;
      if (landed) scale += 0.8 * Math.exp(-after / (1.2 * radius));
      else {
        // Tête en vol : bulbe arrondi qui précède le fil.
        const bulb = 1.35 * radius;
        scale = after < bulb ? 1.35 * Math.sqrt(1 - (1 - after / bulb) ** 2) : 1 + 0.35 * Math.exp(-(after - bulb) / bulb);
      }
      if (!run.on) scale *= Math.min(1, along / (4 * radius)) ** 0.7;
      const ring = tongue + r;
      s.x[ring] = lerp(trace.x); s.y[ring] = lerp(trace.y); s.z[ring] = DEPTH + 1.6 * (1 - sheet);
      s.thick[ring] = radius * (1 - 0.5 * sheet) * scale;
      s.wide[ring] = Math.min(0.85 * curve, radius * (1 + 0.75 * sheet)) * scale;
      s.rest[ring] = s.bend[ring] = run.on ? sheet : 0;
    }
    // Langue : le liquide remonte la paroi basse du godet depuis l'intérieur jusqu'à la lèvre.
    const cos = Math.cos(this.tilt), sin = Math.sin(this.tilt), reach = 0.06 / UNIT;
    const wx = CUP_WALL.x * cos - CUP_WALL.y * sin, wy = -(CUP_WALL.x * sin + CUP_WALL.y * cos);
    for (let r = 0; r < tongue; r++) {
      const t = r / tongue, cap = run.on ? Math.sqrt(Math.sin(Math.PI / 2 * Math.min(1, t * 3))) : 0;
      const back = run.on ? reach * (1 - t) : 0;
      s.x[r] = s.x[tongue]! - wx * back; s.y[r] = s.y[tongue]! - wy * back; s.z[r] = DEPTH;
      s.thick[r] = s.thick[tongue]! * cap; s.wide[r] = s.wide[tongue]! * (0.6 + 0.4 * t) * cap;
      s.rest[r] = s.bend[r] = 1;
    }
    s.place(curve);
    return true;
  }
  update(dt: number) {
    const dirty = this.shadowDirty;
    this.shadowDirty = false;
    if (!this.pourTime && !this.particles.length && !this.hanging.strands.length && !this.jet.visible
      && !this.drip.strands.length && !this.fallers.length && !this.sheet.active && !this.pond.active) return dirty;
    this.clock += Math.min(dt, 0.2);
    let wrote = false, simulated = 0;
    while (this.clock >= 1 / 120) { wrote = this.tick(1 / 120) || wrote; this.clock -= 1 / 120; simulated += 1 / 120; }
    this.flow(simulated);
    if (wrote) this.film.needsUpdate = this.edgeFilm.needsUpdate = true;
    this.hanging.draw(); this.drip.draw();
    this.sheet.draw(); this.pond.draw();
    this.jet.visible = this.placeStream();
    // Le corps de la nappe ne change que si des gouttes mouillent les lettres (ou viennent de finir).
    const wet = this.particles.some(d => d.wet);
    if (wet || this.bodyWet) { this.body.fillRect(0, 0, W, H); this.bodyFilm.needsUpdate = true; }
    this.bodyWet = wet;
    this.drops.count = 0;
    for (let i = 0; i < this.particles.length; i++) {
      const d = this.particles[i]!;
      if (d.wet) {
        const rx = d.radius * 1.7, ry = rx * 2.5;
        this.body.drawImage(this.brush, d.x - rx, d.y - ry, 2 * rx, 2 * ry);
        continue;
      }
      // Le filet représente ce qui vole entre la lèvre et le premier impact.
      if (this.jet.visible && !d.touched && !d.fromStrand && d.born >= this.run.start
        && (this.ticks - d.born) / 120 <= this.streamEnd + 0.03) continue;
      const radius = d.radius * UNIT;
      this.stamp.position.set((d.x - W / 2) * UNIT, (BASE - d.y) * UNIT, d.z * UNIT);
      const stretch = Math.min(1.7, 1 + d.vy / 320);
      this.stamp.scale.set(radius / Math.sqrt(stretch), radius * stretch, radius / Math.sqrt(stretch));
      this.stamp.updateMatrix(); this.drops.setMatrixAt(this.drops.count++, this.stamp.matrix);
    }
    if (this.drops.count) this.drops.instanceMatrix.needsUpdate = true;
    this.falling.count = 0;
    for (const f of this.fallers) {
      if (this.falling.count >= this.falling.instanceMatrix.count) break;
      const radius = f.radius * UNIT, stretch = Math.min(1.7, 1 + f.vy / 320);
      this.stamp.position.set((f.x - W / 2) * UNIT, (this.gap - f.y) * UNIT, SLAB_FRONT + 0.004);
      this.stamp.scale.set(radius / Math.sqrt(stretch), radius * stretch, radius / Math.sqrt(stretch));
      this.stamp.updateMatrix(); this.falling.setMatrixAt(this.falling.count++, this.stamp.matrix);
    }
    if (this.falling.count) this.falling.instanceMatrix.needsUpdate = true;
    return dirty;
  }
  dispose() {
    ++this.revision;
    this.letters.geometry.dispose(); this.material.dispose(); this.film.dispose();
    this.drops.geometry.dispose(); (this.drops.material as MeshPhysicalNodeMaterial).dispose(); this.drops.dispose();
    this.falling.dispose(); this.base.geometry.dispose(); this.base.material.dispose();
    this.riser.geometry.dispose(); this.lower.geometry.dispose();
    this.sheet.dispose(); this.pond.dispose(); this.drip.dispose();
    this.cup.geometry.dispose(); this.cup.material.dispose();
    this.stream.geometry.dispose();
    this.glaze.geometry.dispose(); this.glaze.material.dispose();
    this.silhouette.dispose(); this.edgeFilm.dispose(); this.bodyFilm.dispose(); this.hanging.dispose();
  }
}
