import { BufferAttribute, BufferGeometry, DataTexture, DataUtils, HalfFloatType, LinearFilter, Mesh, MeshPhysicalNodeMaterial, RedFormat,
  type Texture } from 'three/webgpu';
import { color, cross, float, mix, normalLocal, positionLocal, smoothstep, texture, transformNormalToView, uv, vec2, vec3 } from 'three/tsl';

/** Une rangée de la nappe : position et normale de la surface porteuse (plan y-z), pente motrice (0 à plat, 1 à la verticale). */
export interface PuddleRow { y: number; z: number; ny: number; nz: number; slope: number }

// Épaisseur que la tension de surface retient au bord d'une nappe (1 unité = 250 mm), et épaisseur d'une cellule déjà mouillée.
const CAPILLARY = 0.005, WET = 0.3 * CAPILLARY, DRY = 0.0002;
// La mobilité (h³) est plafonnée : le pas explicite reste stable même sous un amas fraîchement tombé.
const THICK = 0.014;

/**
 * Nappe visqueuse sur un support : film mince en champ de hauteur (flux ∝ h³ × pente de la surface libre), ligne de
 * contact retenue tant que l'épaisseur ne dépasse pas la hauteur capillaire. Les rangées suivent le profil du support
 * (dessus, arête arrondie, chant) ; ce qui franchit la dernière rangée est rendu à l'appelant.
 */
export class Puddle {
  readonly mesh: Mesh<BufferGeometry, MeshPhysicalNodeMaterial>;
  readonly nz: number;
  private h: Float32Array;
  private delta: Float32Array;
  private half: Uint16Array;
  private map: DataTexture;
  private settle = 0;
  private stale = false;
  constructor(readonly nx: number, private rows: PuddleRow[], readonly cell: number, left: number) {
    const nz = this.nz = rows.length;
    this.h = new Float32Array(nx * nz); this.delta = new Float32Array(nx * nz);
    this.half = new Uint16Array(nx * nz);
    this.map = new DataTexture(this.half, nx, nz, RedFormat, HalfFloatType);
    this.map.minFilter = this.map.magFilter = LinearFilter; this.map.needsUpdate = true;
    const position = new Float32Array(nx * nz * 3), normal = new Float32Array(nx * nz * 3), coord = new Float32Array(nx * nz * 2);
    const indices: number[] = [];
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      const row = rows[j]!, v = j * nx + i;
      position.set([left + (i + 0.5) * cell, row.y + row.ny * 0.0005, row.z + row.nz * 0.0005], v * 3);
      normal.set([0, row.ny, row.nz], v * 3);
      coord.set([(i + 0.5) / nx, (j + 0.5) / nz], v * 2);
      if (i + 1 < nx && j + 1 < nz) indices.push(v, v + nx, v + 1, v + 1, v + nx, v + nx + 1);
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(position, 3));
    geometry.setAttribute('normal', new BufferAttribute(normal, 3));
    geometry.setAttribute('uv', new BufferAttribute(coord, 2));
    geometry.setIndex(indices);
    const material = new MeshPhysicalNodeMaterial({ roughness: 0.19, clearcoat: 1, clearcoatRoughness: 0.12 });
    const at = (du: number, dv: number) => texture(this.map, uv().add(vec2(du / nx, dv / nz))).r;
    const height = at(0, 0);
    // Contour lu sur une hauteur adoucie (quatre prises à cheval sur les cellules) : pas de marches le long du bord.
    const soft = at(-0.5, -0.5).add(at(0.5, -0.5)).add(at(-0.5, 0.5)).add(at(0.5, 0.5)).mul(0.25);
    material.maskNode = soft.greaterThan(0.0008);
    material.positionNode = positionLocal.add(normalLocal.mul(texture(this.map).level(float(0)).r.min(0.03)));
    // Normale de la surface libre : gradient de hauteur dans le repère (x, aval) du support.
    const across = vec3(1, 0, 0), along = cross(across, normalLocal);
    const relief = transformNormalToView(normalLocal.sub(across.mul(at(1, 0).sub(at(-1, 0)).div(2 * cell)))
      .sub(along.mul(at(0, 1).sub(at(0, -1)).div(2 * cell))).normalize());
    material.normalNode = material.clearcoatNormalNode = relief;
    material.colorNode = mix(color('#a11028'), color('#650b19'), smoothstep(0.002, 0.013, height));
    this.mesh = new Mesh(geometry, material);
    this.mesh.frustumCulled = false; this.mesh.receiveShadow = true; this.mesh.visible = false;
  }
  setEnvironment(map: Texture) { this.mesh.material.envMap = map; }
  /** Simulation en cours (apport récent ou nappe encore en mouvement). */
  get active() { return this.settle > 0; }
  /**
   * Dépose `volume` autour de la cellule (colonne, rangée), en coordonnées de grille fractionnaires. L'empreinte grandit
   * avec le volume : une grosse goutte arrive déjà étalée, sans pic de hauteur.
   */
  add(column: number, row: number, volume: number) {
    const radius = Math.max(2, Math.sqrt(volume / (0.006 * Math.PI)) / this.cell), reach = Math.ceil(radius);
    const i0 = Math.max(0, Math.round(column) - reach), i1 = Math.min(this.nx - 1, Math.round(column) + reach);
    const j0 = Math.max(0, Math.round(row) - reach), j1 = Math.min(this.nz - 1, Math.round(row) + reach);
    const weight = (i: number, j: number) => Math.max(0, 1 - ((i - column) ** 2 + (j - row) ** 2) / (radius * radius)) ** 2;
    let total = 0;
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) total += weight(i, j);
    if (!total) return;
    const depth = volume / (this.cell * this.cell * total);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) this.h[j * this.nx + i]! += depth * weight(i, j);
    this.settle = 1.5; this.stale = true;
  }
  /** Avance de `dt` ; `spill`, par colonne, reçoit le volume qui quitte la dernière rangée. */
  step(dt: number, mobility: number, spill?: Float32Array) {
    if (this.settle <= 0 || dt <= 0) return;
    const limit = 0.15 * this.cell * this.cell / (mobility * THICK ** 3);
    const count = Math.min(24, Math.ceil(dt / limit)), h = Math.min(limit, dt / count);
    let moved = 0;
    for (let n = 0; n < count; n++) moved = Math.max(moved, this.relax(mobility * h / (this.cell * this.cell), spill));
    // Au repos quand plus rien ne se déplace d'une fraction visible par seconde.
    this.settle = moved / h > 2e-5 ? 1.5 : this.settle - dt;
    this.stale = true;
  }
  private relax(k: number, spill?: Float32Array) {
    const { nx, nz, h, delta, cell, rows } = this;
    let moved = 0;
    delta.fill(0);
    for (let j = 0; j < nz; j++) {
      const slope = rows[j]!.slope;
      for (let i = 0; i < nx; i++) {
        const c = j * nx + i, a = h[c]!;
        for (let side = 0; side < 2; side++) {
          const down = side === 1;
          if (down ? j + 1 >= nz : i + 1 >= nx) {
            if (down && spill && a > DRY) {
              const q = Math.min(0.2 * a, k * Math.min(a, THICK) ** 3 * slope * cell);
              delta[c]! -= q; spill[i]! += q * cell * cell; moved = Math.max(moved, q);
            }
            continue;
          }
          const n = down ? c + nx : c + 1, b = h[n]!;
          if (a <= DRY && b <= DRY) continue;
          const head = a - b + (down ? slope * cell : 0);
          const donor = head > 0 ? a : b, receiver = head > 0 ? b : a;
          // Ligne de contact : une cellule sèche ne se mouille que sous une épaisseur suffisante, sauf à la verticale.
          const hold = receiver < WET ? CAPILLARY * (1 - receiver / WET) * (down ? 1 - slope : 1) : 0;
          const drive = Math.abs(head) - hold;
          if (drive <= 0) continue;
          const q = Math.min(0.2 * donor, k * Math.min(donor, THICK) ** 3 * drive) * Math.sign(head);
          delta[c]! -= q; delta[n]! += q; moved = Math.max(moved, Math.abs(q));
        }
      }
    }
    for (let c = 0; c < h.length; c++) h[c] = Math.max(0, h[c]! + delta[c]!);
    return moved;
  }
  /** Envoie la carte de hauteur si elle a changé. */
  draw() {
    if (!this.stale) return;
    this.stale = false;
    let wet = false;
    for (let c = 0; c < this.h.length; c++) {
      const value = this.h[c]!;
      if (value > 0.0006) wet = true;
      this.half[c] = DataUtils.toHalfFloat(value);
    }
    this.mesh.visible = wet;
    this.map.needsUpdate = true;
  }
  clear() { this.h.fill(0); this.settle = 0; this.stale = true; this.draw(); }
  dispose() { this.mesh.geometry.dispose(); this.mesh.material.dispose(); this.map.dispose(); }
}
