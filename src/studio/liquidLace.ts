// Dentelle de mousse (« lacing ») : quand le niveau d'une bière baisse, la mousse qui touchait la paroi y reste accrochée
// en un réseau de parois de bulles. Grille hauteur × angle sur la paroi intérieure (les parois de LiquidDynamics, repère
// du verre) : une case qui sort de la bande de mousse vers l'air reçoit de la dentelle, une case replongée dans le liquide
// est lavée. La dentelle sèche lentement. Vue à travers le verre comme les bulles de CO₂ (capture d'arrière-plan).
import {
  BufferAttribute, BufferGeometry, Color, DataTexture, DoubleSide, LinearFilter, Mesh, MeshBasicNodeMaterial, RedFormat,
  RepeatWrapping, UnsignedByteType, Vector3, type Object3D,
} from 'three/webgpu';
import { float, mix, mx_noise_float, mx_worley_noise_vec2, positionLocal, smoothstep, texture, uniform, uv, vec3 } from 'three/tsl';
import { BACKDROP_ONLY_LAYER } from '../glass/layers.js';
import type { LiquidDynamics } from './liquidDynamics.js';

/** Secteurs autour de l'axe. */
const SECTORS = 64;
/** La dentelle sèche en ~2 min 30 s. */
const LACE_LIFETIME = 150;
/** Verre vidé (moins de 3 % du volume) : la dentelle coule vers le fond et s'efface en quelques secondes. */
const EMPTY_FRACTION = 0.03, EMPTY_LIFETIME = 3;
/** Coulure du verre vide : rangs descendus par seconde, part qui reste en place à chaque rang. */
const SLIDE_ROWS_PER_S = 8, SLIDE_KEEP = 0.4;
/**
 * Vitesse de la surface le long de la paroi (unités/s) : sous LACE_SLOW la mousse s'accroche pleinement, au-delà de LACE_FAST
 * elle glisse avec le liquide (verre incliné pour le vider : toute la paroi balayée en une seconde).
 */
const LACE_SLOW = 0.02, LACE_FAST = 0.1;
/** Dentelle séchée : en dessous, la case est vide. */
const LACE_GONE = 0.04;
/** Taille d'une alvéole de la dentelle (unités, ~2,5 mm). */
const LACE_CELL = 0.01;

export class LiquidLace {
  readonly mesh: Mesh;
  private readonly rows: number;
  private readonly amount: Float32Array;
  private readonly state: Int8Array;
  private readonly bytes: Uint8Array;
  private readonly map: DataTexture;
  private readonly color = uniform(new Color(1, 1, 1));
  private primed = false;
  /** Hauteur de la surface au-dessus de chaque case à l'image précédente (vitesse de passage). */
  private readonly prevS: Float32Array;
  private slide = 0;

  constructor(parent: Object3D, fluid: LiquidDynamics) {
    const walls = fluid.shape.walls ?? [];
    this.rows = walls.length;
    const cells = this.rows * SECTORS;
    this.amount = new Float32Array(cells); this.state = new Int8Array(cells); this.bytes = new Uint8Array(cells);
    this.prevS = new Float32Array(cells).fill(Number.NaN);
    this.map = new DataTexture(this.bytes, SECTORS, this.rows, RedFormat, UnsignedByteType);
    this.map.wrapS = RepeatWrapping; this.map.magFilter = this.map.minFilter = LinearFilter; this.map.needsUpdate = true;

    // Anneaux de la paroi, couture dupliquée pour les uv ; un rien à l'intérieur de la surface du liquide.
    const pos: number[] = [], uvs: number[] = [], idx: number[] = [];
    walls.forEach((w, j) => {
      for (let i = 0; i <= SECTORS; i++) {
        const a = i / SECTORS * 2 * Math.PI, r = Math.max(0, w.radius - 0.0004);
        pos.push(r * Math.cos(a), w.y, r * Math.sin(a)); uvs.push(i / SECTORS, (j + 0.5) / this.rows);
      }
    });
    for (let j = 0; j + 1 < this.rows; j++) for (let i = 0; i < SECTORS; i++) {
      const a = j * (SECTORS + 1) + i, b = a + SECTORS + 1;
      idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
    geometry.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
    geometry.setIndex(idx);

    // Réseau de parois de bulles (Worley F2 − F1), plus épais là où la dentelle est fraîche ; en bandes horizontales
    // déchirées (bruit étiré autour du verre), comme les anneaux laissés à chaque baisse du niveau.
    const amount = texture(this.map, uv()).r;
    const w = mx_worley_noise_vec2(positionLocal.div(LACE_CELL));
    const walls2 = smoothstep(float(0), amount.mul(0.3).add(0.08), w.y.sub(w.x)).oneMinus();
    const bands = mx_noise_float(positionLocal.mul(vec3(22, 75, 22))).mul(0.6).add(mx_noise_float(positionLocal.mul(60)).mul(0.4));
    const patches = smoothstep(0.52, 0.68, bands.mul(0.5).add(0.5).add(amount.mul(0.25)).sub(0.1));
    const material = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, side: DoubleSide });
    material.name = 'dentelle-mousse';
    material.colorNode = this.color.mul(mix(float(0.72), float(0.95), walls2));
    material.opacityNode = walls2.mul(amount).mul(patches).mul(0.8);
    this.mesh = new Mesh(geometry, material);
    this.mesh.name = 'dentelle-mousse'; this.mesh.layers.set(BACKDROP_ONLY_LAYER);
    this.mesh.frustumCulled = false; this.mesh.visible = false;
    parent.add(this.mesh);
  }

  clear(): void {
    this.amount.fill(0); this.bytes.fill(0); this.prevS.fill(Number.NaN); this.slide = 0; this.map.needsUpdate = true;
    this.primed = false; this.mesh.visible = false;
  }

  /**
   * `band` : épaisseur de la mousse sous la surface (unités) ; 0 : pas de mousse, pas de nouvelle dentelle.
   * La mousse ne s'accroche que si la surface descend lentement le long de la paroi (une gorgée) : balayée vite (verre
   * incliné pour le vider, vague), elle glisse avec le liquide. Verre vide : la dentelle coule vers le fond et s'efface.
   */
  update(fluid: LiquidDynamics, dt: number, band: number, color: Color): void {
    const walls = fluid.shape.walls;
    if (!walls || !(dt > 0)) return;
    // Ni mousse ni dentelle : rien à calculer. La reprise repart sans vitesse ni état d'avant (pas de dépôt à la première image).
    if (band <= 0 && !this.mesh.visible) {
      if (this.primed) { this.prevS.fill(Number.NaN); this.primed = false; this.slide = 0; }
      return;
    }
    this.color.value.copy(color);
    const empty = fluid.volume < EMPTY_FRACTION * Math.max(fluid.initialVolume, 1e-9);
    const q = new Vector3(), decay = Math.exp(-dt / (empty ? EMPTY_LIFETIME : LACE_LIFETIME));
    for (let j = 0; j < this.rows; j++) {
      const { y, radius } = walls[j]!;
      for (let i = 0; i < SECTORS; i++) {
        const a = (i + 0.5) / SECTORS * 2 * Math.PI, k = j * SECTORS + i;
        const s = fluid.surfaceCoordinate(q.set(radius * Math.cos(a), y, radius * Math.sin(a))) - fluid.fill;
        // 0 : dans le liquide ; 1 : dans la bande de mousse ; 2 : à l'air.
        const state = s < -band ? 0 : s <= 0.002 && band > 0 ? 1 : 2;
        const speed = Number.isFinite(this.prevS[k]!) ? Math.abs(s - this.prevS[k]!) / dt : 0;
        this.prevS[k] = s;
        let v = this.amount[k]!;
        if (state === 0) v = 0;
        else if (this.primed && state === 2 && this.state[k] === 1) {
          const h = Math.sin(k * 12.9898 + j * 4.1414) * 43758.5453;
          const cling = Math.min(1, Math.max(0, (LACE_FAST - speed) / (LACE_FAST - LACE_SLOW)));
          v = Math.max(v, cling * (0.55 + 0.45 * (h - Math.floor(h))));
        }
        this.amount[k] = v * decay; this.state[k] = state;
      }
    }
    if (empty) {
      // Coulure : la dentelle descend d'un rang à la fois (une part reste, le reste glisse au rang du dessous).
      const up = walls[this.rows - 1]!.y > walls[0]!.y ? 1 : -1;
      this.slide += dt * SLIDE_ROWS_PER_S;
      for (; this.slide >= 1; this.slide--) {
        for (let n = 0; n < this.rows; n++) {
          const j = up > 0 ? n : this.rows - 1 - n, above = j + up;
          for (let i = 0; i < SECTORS; i++) {
            const k = j * SECTORS + i, from = above >= 0 && above < this.rows ? this.amount[above * SECTORS + i]! : 0;
            this.amount[k] = SLIDE_KEEP * this.amount[k]! + (1 - SLIDE_KEEP) * from;
          }
        }
      }
    } else this.slide = 0;
    let changed = false, any = false;
    for (let k = 0; k < this.amount.length; k++) {
      // Sous LACE_GONE, plus rien : un voile de 1 % suffisait à marquer le fond capturé, et la bande lavée par le versement
      // s'y lisait comme un tube dans le verre vide.
      if (this.amount[k]! < LACE_GONE) this.amount[k] = 0;
      const byte = Math.round(this.amount[k]! * 255);
      if (byte !== this.bytes[k]) { this.bytes[k] = byte; changed = true; }
      if (byte) any = true;
    }
    this.primed = true;
    if (changed) this.map.needsUpdate = true;
    this.mesh.visible = any;
  }
}
