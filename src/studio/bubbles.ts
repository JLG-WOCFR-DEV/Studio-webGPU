// Bulles de CO₂ (C14). Repère : celui de la bouteille (base du verre à y = 0, comme `createBottle().profile`),
// en mètres. La scène pose le maillage à la base du verre (socleTop).
//
// Le verre est un volume plein (C9) : il n'y a pas de paroi modélisée. Le « rayon intérieur » est le rayon du
// profil à la hauteur courante moins une épaisseur de paroi nominale (3 mm × échelle), et toute bulle reste dans ce rayon.
//
// Deux familles, un seul InstancedMesh (≤ 400 instances) :
//   - sites collés (150) : fixes sur la paroi intérieure, tous dans le liquide (juste sous la ligne de remplissage,
//     corps) ; ils se décrochent de temps en temps quand le CO₂ est fort, puis se réattachent ;
//   - bulles libres : naissent au fond, montent à vitesse ∝ √rayon avec une oscillation latérale, croissent un peu, et
//     crèvent quand leur sommet atteint la ligne de remplissage (`onPop`).
//
// Matériau transparent : aucun cœur opaque. Une bulle d'air ne fait voir que son liseré (Fresnel rasant) et un petit
// point spéculaire ; le fond reste visible à travers. Le reflet d'environnement est limité au Fresnel, pour que le
// PMREM chaud ne teinte pas la bulle en pleine face. Une bulle plus petite que ~1,5 px à l'écran s'estompe
// (fondu par taille apparente, calculé sur le CPU) au lieu de scintiller.
//
// Les bulles sont sur BACKDROP_ONLY_LAYER (couche 30) : elles n'existent que dans les captures du BackdropManager,
// donc vues et réfractées à travers le verre, et absentes du rendu principal.

import { InstancedBufferAttribute, InstancedMesh, Matrix4, MeshBasicNodeMaterial, SphereGeometry, Vector3, type Mesh, type Object3D, type Texture } from 'three/webgpu';
import { MeshSurfaceSampler } from 'three/addons/math/MeshSurfaceSampler.js';
import { Fn, attribute, clamp, cameraPosition, dot, float, mix, normalize, normalWorld, pmremTexture, pow, positionWorld, reflect, uniform, vec3 } from 'three/tsl';
import { BACKDROP_ONLY_LAYER } from '../glass/layers.js';

export interface BubbleSupport {
  /** Rigid piece in drink-local coordinates and the part of its surface to sample. */
  body: Object3D;
  mesh: Mesh;
  count: number;
  /** Place the bead on the other side of a double-sided sheet. */
  reverseNormal?: boolean;
  inGlass: () => boolean;
}

export interface BubblesOptions {
  supports?: BubbleSupport[];
  /** Échelle de la bouteille (défaut 4, comme `createBottle`). Les dimensions en mm sont multipliées par elle. */
  scale?: number;
  /** Épaisseur nominale de la paroi, en mm × échelle (défaut 3). */
  wallThicknessMm?: number;
  /** Nombre d'instances : sites collés + bulles libres (défaut 400). */
  maxInstances?: number;
  /** Nombre de sites collés (défaut 150). */
  attachedCount?: number;
  /** Taux de naissance au fond à CO₂ = 1, en bulles par seconde (défaut 14). */
  birthRate?: number;
  /** Taux de décrochage par site collé sous la ligne de remplissage à CO₂ = 1, en 1/s (défaut 0,01). */
  detachRate?: number;
  /** Vitesse de montée d'une bulle de rayon 1 mm × échelle, en m/s (défaut 0,05). Vitesse ∝ √rayon. */
  riseSpeed?: number;
  /** Gain du liseré (Fresnel) : opacité au bord (défaut 3). Le Beer-Lambert du liquide assombrit le chemin entier. */
  gain?: number;
  /** Gain du point spéculaire (défaut 2). */
  specGain?: number;
  /** Exposant du lobe spéculaire : plus grand = point plus petit (défaut 80). */
  specPower?: number;
  /** Saturation du reflet d'environnement, 0 = gris, 1 = PMREM brut (défaut 0,5 : le PMREM du studio est chaud). */
  saturation?: number;
  /**
   * Fond du liquide (m, repère de la bouteille) : les bulles libres y naissent, les sites collés sont au-dessus (défaut
   * 0,04 : au-dessus de l'anneau d'appui de la bouteille). Verre à pied : le haut de la jambe, où commence le bol.
   */
  bottom?: number;
  /** Graine du générateur pseudo-aléatoire (défaut 1) : résultats reproductibles. */
  seed?: number;
  /** Environnement PMREM pour les reflets (peut être changé ensuite par `setEnvironment`). */
  environment?: Texture | null;
  /** Appelé quand une bulle libre atteint la ligne de remplissage : hauteur (repère de la bouteille) et rayon. */
  onPop?: (y: number, radius: number) => void;
}

interface Site { y: number; d: number; th: number; r: number; away: boolean; timer: number }
interface Free { y: number; d: number; th: number; r0: number; r: number; age: number; wob: number; freq: number; phase: number; jit: number;
  release?: { position: Vector3; outward: Vector3 } }
interface GarnishSite { center: Vector3; normal: Vector3; radius: number; recovery: number; wet: boolean }

const MM = 1e-3;
const TWO_PI = Math.PI * 2;
/** Pas de calcul maximal (s) : la dynamique reste stable quel que soit le pas de rendu. */
const STEP_MAX = 1 / 60;
/** Hauteur de naissance des bulles libres par défaut (m, repère de la bouteille) : le fond, au-dessus de l'anneau d'appui. */
const SPAWN_Y = 0.04;
/** Croissance relative entre le fond et la ligne de remplissage (détente). */
const GROWTH = 0.12;
/** Amplitude de l'oscillation latérale, en fraction du rayon ; fréquence de base (Hz). */
const WOBBLE = 0.5;
const WOBBLE_HZ = 1.5;
/** Dispersion relative de la vitesse de montée (±). */
const JITTER = 0.08;
/** Fondu par taille apparente : nul sous FADE_LO px de rayon, plein au-delà de FADE_HI px. */
const FADE_LO_PX = 0.5;
const FADE_HI_PX = 1.5;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Bubbles {
  /** Maillage à poser dans la scène (à la base du verre). Couche BACKDROP_ONLY. */
  readonly mesh: InstancedMesh;
  readonly material: MeshBasicNodeMaterial;

  private co2 = 0;
  private fill: number;
  private surfaceNormal: Vector3 | null = null;
  private env: Texture | null;
  private readonly rnd: () => number;
  private readonly scale: number;
  private readonly wall: number;
  /** Hauteur de naissance des bulles libres (option `bottom`). */
  private readonly spawnY: number;
  private rMin: number;
  private rMax: number;
  private readonly rRef: number;
  private readonly attachedCount: number;
  private birthRate: number;
  private readonly detachRate: number;
  private riseSpeed: number;
  private readonly gain: number;
  private readonly specGain: number;
  private readonly specPower: number;
  private readonly saturation: number;
  private readonly onPop: ((y: number, radius: number) => void) | undefined;
  /** Direction (unitaire, repère de la bouteille) vers la lumière principale du studio : point spéculaire. */
  private readonly lightU = uniform(new Vector3(-0.8, 0.4, -0.2).normalize());
  /** Position de la caméra (monde) et pixels par mètre à distance 1 : fondu par taille apparente. null = pas de fondu. */
  private readonly cam = new Vector3();
  private pxPerM: number | null = null;
  /** Fondu par instance (1 = plein), lu par le matériau. */
  private readonly fade: InstancedBufferAttribute;
  /** Rayon intérieur tabulé : ys croissants (m), rs = rayon extérieur du profil (m). */
  private readonly ys: number[] = [];
  private readonly rs: number[] = [];
  private readonly sites: Site[] = [];
  private free: (Free | null)[];
  private birthAcc = 0;
  /** Sites de nucléation (setStyle) : les bulles libres y naissent en trains ; vide = naissances au hasard sur le fond. */
  private streams: { y: number; d: number; th: number }[] = [];
  private streamNext = 0;
  private readonly m = new Matrix4();
  private readonly point = new Vector3();
  private readonly surfaceDirection = new Vector3();
  private readonly supports: { support: BubbleSupport; first: number; sites: GarnishSite[] }[] = [];

  constructor(profile: readonly { readonly x: number; readonly y: number }[], fillHeight: number, opts: BubblesOptions = {}) {
    this.scale = opts.scale ?? 4;
    this.wall = (opts.wallThicknessMm ?? 3) * MM * this.scale;
    this.spawnY = opts.bottom ?? SPAWN_Y;
    this.rMin = 0.4 * MM * this.scale;
    this.rMax = 1.5 * MM * this.scale;
    this.rRef = 1 * MM * this.scale;
    const max = opts.maxInstances ?? 400;
    this.attachedCount = Math.min(opts.attachedCount ?? 150, max);
    this.birthRate = opts.birthRate ?? 14;
    this.detachRate = opts.detachRate ?? 0.01;
    this.riseSpeed = opts.riseSpeed ?? 0.05;
    this.gain = opts.gain ?? 3;
    this.specGain = opts.specGain ?? 2;
    this.specPower = opts.specPower ?? 80;
    this.saturation = opts.saturation ?? 0.5;
    this.onPop = opts.onPop;
    this.rnd = mulberry32(opts.seed ?? 1);
    this.fill = fillHeight;
    this.env = opts.environment ?? null;
    this.free = new Array<Free | null>(max - this.attachedCount).fill(null);

    // Profil extérieur, de l'anneau d'appui vers le goulot (y strictement croissant : le fond concave et le sommet fermé sont exclus).
    let k0 = 0;
    for (let i = 1; i < profile.length; i++) if (profile[i]!.y < profile[k0]!.y) k0 = i;
    for (let i = k0; i < profile.length; i++) {
      const p = profile[i]!;
      if (p.x <= 0) break;
      if (this.ys.length && p.y <= this.ys[this.ys.length - 1]!) continue;
      this.ys.push(p.y); this.rs.push(p.x);
    }

    this.material = new MeshBasicNodeMaterial();
    this.material.name = 'bulles-co2';
    this.material.transparent = true;
    this.material.depthWrite = false;
    this.buildMaterialNodes();

    // Reserve extra instances after the free bubbles. Sample the actual triangles once,
    // so the pattern follows each piece through rotation, melting and refilling.
    let capacity = max;
    const sampleRandom = mulberry32((opts.seed ?? 1) + 531);
    for (const support of opts.supports ?? []) {
      const { body, mesh, count } = support;
      mesh.updateWorldMatrix(true, false);
      const toBody = body.matrixWorld.clone().invert().multiply(mesh.matrixWorld);
      const sampler = new MeshSurfaceSampler(mesh).build();
      // Three exposes this method at runtime, but the installed declarations omit it.
      (sampler as MeshSurfaceSampler & { setRandomGenerator(rng: () => number): void }).setRandomGenerator(sampleRandom);
      const normal = new Vector3();
      const sites = Array.from({ length: count }, () => {
        const center = new Vector3();
        sampler.sample(center, normal);
        if (support.reverseNormal) normal.negate();
        const radius = (0.27 + 0.53 * sampleRandom() ** 1.5) * MM * this.scale;
        center.applyMatrix4(toBody).addScaledVector(normal.transformDirection(toBody), radius * 0.72);
        return { center, normal: normal.clone(), radius, recovery: 0, wet: false };
      });
      this.supports.push({ support, first: capacity, sites });
      capacity += count;
    }

    const geo = new SphereGeometry(1, 12, 8);
    geo.name = 'bulle';
    this.fade = new InstancedBufferAttribute(new Float32Array(capacity).fill(1), 1);
    geo.setAttribute('aFade', this.fade);
    this.mesh = new InstancedMesh(geo, this.material, capacity);
    this.mesh.name = 'bulles-co2';
    this.mesh.layers.set(BACKDROP_ONLY_LAYER);
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = false;
    this.buildSites();
    this.write();
  }

  /** Environnement courant (suivi par la scène : il change quand le fond change). */
  get environment(): Texture | null { return this.env; }

  /** Rayon intérieur du verre à la hauteur y (m) : profil extérieur moins l'épaisseur de paroi. */
  innerRadius(y: number): number {
    const ys = this.ys, rs = this.rs, n = ys.length;
    let r: number;
    if (y <= ys[0]!) r = rs[0]!;
    else if (y >= ys[n - 1]!) r = rs[n - 1]!;
    else {
      let lo = 0, hi = n - 1;
      while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (ys[mid]! <= y) lo = mid; else hi = mid; }
      const t = (y - ys[lo]!) / (ys[hi]! - ys[lo]!);
      r = rs[lo]! + (rs[hi]! - rs[lo]!) * t;
    }
    return Math.max(0, r - this.wall);
  }

  /** CO₂ de 0 à 1. À 0 : toutes les instances sont retirées (aucune bulle, ni collée ni libre). */
  setCO2(v: number): void {
    const c = Math.min(1, Math.max(0, Number.isFinite(v) ? v : 0));
    if (c === this.co2) return;
    this.co2 = c;
    if (c === 0) this.clear(); else this.write();
  }

  get CO2(): number { return this.co2; }

  /** Ligne de remplissage (m, repère de la bouteille). Les sites collés sont répartis à nouveau. */
  /**
   * Style des bulles libres (C22b, boissons) : taux de naissance à CO₂ = 1 (bulles/s), rayons (mm réels), vitesse de montée
   * d'une bulle de 1 mm × échelle (m/s) et nombre de sites de nucléation (0 : naissances au hasard sur le fond, comme C14).
   * Les sites sont sur la paroi (deux tiers) et au fond : chaque site émet un train de bulles, comme le perlage d'une bière
   * ou d'un champagne. Les bulles libres en cours sont retirées.
   */
  setStyle(o: { birthRate: number; rMinMM: number; rMaxMM: number; riseSpeed: number; streams: number }): void {
    this.birthRate = o.birthRate;
    this.rMin = o.rMinMM * MM * this.scale;
    this.rMax = o.rMaxMM * MM * this.scale;
    this.riseSpeed = o.riseSpeed;
    this.streams = [];
    this.streamNext = 0;
    for (let i = 0; i < o.streams; i++) {
      const wall = i % 3 !== 0;
      const y = wall ? this.spawnY + (Math.max(this.spawnY, this.fill * 0.75) - this.spawnY) * this.rnd() : this.spawnY;
      const rin = this.innerRadius(y);
      this.streams.push({ y, d: wall ? rin : Math.sqrt(this.rnd()) * rin * 0.9, th: TWO_PI * this.rnd() });
    }
    this.free.fill(null);
    this.birthAcc = 0;
    this.write();
  }

  /** Hauteur de remplissage en cours (celle de `setFillHeight`). */
  get fillHeight(): number { return this.fill; }
  setFillHeight(h: number): void {
    if (h === this.fill) return;
    this.fill = h;
    this.buildSites();
    this.write();
  }

  /** Follow the free surface of a drink represented by a separate liquid mesh. */
  setLiquidSurface(level: number, normal: Vector3, hasLiquid: boolean): void {
    if (this.mesh.visible === hasLiquid && level === this.fill && this.surfaceNormal?.equals(normal)) return;
    this.fill = level;
    (this.surfaceNormal ??= new Vector3()).copy(normal);
    this.mesh.visible = hasLiquid;
    if (hasLiquid) this.write(); else this.clear();
  }

  /** Direction vers la lumière principale (repère de la bouteille, ou monde : le maillage n'a pas de rotation). */
  setLightDirection(d: { readonly x: number; readonly y: number; readonly z: number }): void {
    this.lightU.value.set(d.x, d.y, d.z).normalize();
  }

  /**
   * Caméra (position monde) et pixels par mètre à distance 1 (= hauteur du tampon / (2 tan(fov/2))), pour le fondu
   * par taille apparente. Sans appel, les bulles restent pleines (tests, bancs).
   */
  setView(cameraPosition: { readonly x: number; readonly y: number; readonly z: number }, pxPerMetre: number): void {
    this.cam.set(cameraPosition.x, cameraPosition.y, cameraPosition.z);
    this.pxPerM = pxPerMetre;
  }

  setEnvironment(tex: Texture | null): void {
    if (tex === this.env) return;
    this.env = tex;
    this.buildMaterialNodes();
    this.material.needsUpdate = true;
  }

  /** Avance la simulation de dt secondes (par pas ≤ 1/60 s). Sans effet à CO₂ = 0. */
  update(dt: number): void {
    if (this.co2 <= 0 || (this.surfaceNormal && !this.mesh.visible)) return;
    let left = Math.max(0, dt);
    while (left > 1e-9) {
      const h = Math.min(STEP_MAX, left);
      this.step(h);
      left -= h;
    }
    this.write();
  }

  /**
   * Instances réellement actives (échelle > 0 et dans le compte de dessin), lues dans le tampon GPU, en repère de la
   * bouteille. `i` < attachedCount : site collé ; sinon bulle libre.
   */
  activeInstances(): { i: number; x: number; y: number; z: number; r: number }[] {
    const a = this.mesh.instanceMatrix.array;
    const out: { i: number; x: number; y: number; z: number; r: number }[] = [];
    const n = Math.min(this.mesh.instanceMatrix.count, this.mesh.count);
    for (let i = 0; i < n; i++) {
      const s = a[i * 16]!;
      if (s > 0) out.push({ i, x: a[i * 16 + 12]!, y: a[i * 16 + 13]!, z: a[i * 16 + 14]!, r: s });
    }
    return out;
  }

  /** Nombre de sites collés (les `attachedCount` premières instances). */
  get attachedSlots(): number { return this.attachedCount; }

  /** Bulles libres vivantes : hauteur, rayon et vitesse de montée courante (diagnostic et tests). */
  freeBubbles(): { y: number; r: number; v: number }[] {
    const out: { y: number; r: number; v: number }[] = [];
    for (const b of this.free) if (b) out.push({ y: b.y, r: b.r, v: this.speed(b) });
    return out;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.material.dispose();
    this.mesh.dispose();
  }

  // ------------------------------------------------------------------------------------------------ interne

  /**
   * Couleur et opacité. Couleur : reflet PMREM (niveau 0), désaturé, blanci au point spéculaire. Opacité : liseré
   * Fresnel (1 − |n·v|)³ × gain, plus le point spéculaire, × fondu par taille apparente. Aucun terme de cœur.
   */
  private buildMaterialNodes(): void {
    const env = this.env, light = this.lightU;
    const sat = float(this.saturation), sg = float(this.specGain), pw = float(this.specPower), gain = float(this.gain);
    this.material.colorNode = Fn(() => {
      const n = normalize(normalWorld);
      const v = normalize(cameraPosition.sub(positionWorld));
      const spec = pow(clamp(dot(n, normalize(light.add(v))), 0, 1), pw).toVar();
      const refl = reflect(v.negate(), n).toVar();
      // Niveau 0 explicite : le PMREM attend un niveau de rugosité nœud (null lève une erreur TSL).
      const e = env ? pmremTexture(env, refl, float(0)) : vec3(0);
      const lum = dot(e, vec3(0.2126, 0.7152, 0.0722));
      return mix(mix(vec3(lum), e, sat), vec3(1), spec);
    })();
    this.material.opacityNode = Fn(() => {
      const n = normalize(normalWorld);
      const v = normalize(cameraPosition.sub(positionWorld));
      const fres = pow(float(1).sub(clamp(dot(n, v), 0, 1)), float(3));
      const spec = pow(clamp(dot(n, normalize(light.add(v))), 0, 1), pw);
      return clamp(fres.mul(gain).add(spec.mul(sg)), 0, 1).mul(attribute('aFade', 'float'));
    })();
  }

  private radius(): number { return this.rMin + (this.rMax - this.rMin) * this.rnd(); }

  private speed(b: Free): number { return this.riseSpeed * Math.sqrt(b.r / this.rRef) * b.jit; }

  private newFree(y: number, d: number, th: number, r0: number): Free {
    return {
      y, d, th, r0, r: r0, age: 0,
      wob: WOBBLE * r0 * (0.6 + 0.8 * this.rnd()),
      freq: WOBBLE_HZ * (0.8 + 0.4 * this.rnd()),
      phase: TWO_PI * this.rnd(),
      jit: 1 + JITTER * (2 * this.rnd() - 1),
    };
  }

  /**
   * Sites collés, tous dans le liquide : le CO₂ ne s'accroche à la paroi que mouillée. Moitié en couronne juste sous la
   * ligne (là où les bulles s'amassent), le reste dans le corps. Il n'y en a plus dans l'air du goulot : des bulles
   * au-dessus du liquide n'ont pas de sens (ce qu'on y voit sur une vraie bouteille, ce sont des gouttes de condensation).
   */
  private buildSites(): void {
    this.sites.length = 0;
    const S = this.attachedCount;
    const nNear = Math.round(S * 0.5), nBody = S - nNear;
    const add = (y: number) => {
      const r = this.radius();
      this.sites.push({ y, d: Math.max(0, this.innerRadius(y) - r), th: TWO_PI * this.rnd(), r, away: false, timer: 0 });
    };
    for (let i = 0; i < nNear; i++) add(this.fill - 0.03 + 0.025 * this.rnd());
    const bodyLo = this.spawnY + 0.01, bodyHi = Math.max(bodyLo, this.fill - 0.03);
    for (let i = 0; i < nBody; i++) add(bodyLo + (bodyHi - bodyLo) * this.rnd());
  }

  private clear(): void {
    this.free.fill(null);
    for (const s of this.sites) { s.away = false; s.timer = 0; }
    for (const group of this.supports) for (const site of group.sites) site.recovery = 0;
    this.birthAcc = 0;
    this.write();
  }

  private step(h: number): void {
    const fill = this.fill, co2 = this.co2;
    const n = this.surfaceNormal, rim = this.ys[this.ys.length - 1]!;
    const depth = n ? rim - this.spawnY : fill - this.spawnY;
    // Naissances (taux × CO₂, plafonnées par les emplacements libres) : au hasard sur le fond, ou à tour de rôle sur les
    // sites de nucléation (trains de bulles).
    this.birthAcc += this.birthRate * co2 * h;
    while (this.birthAcc >= 1) {
      this.birthAcc -= 1;
      const k = this.free.indexOf(null);
      if (k < 0) { this.birthAcc = 0; break; }
      const r0 = this.radius();
      const site = this.streams.length ? this.streams[this.streamNext++ % this.streams.length]! : null;
      if (site && site.y < fill) this.free[k] = this.newFree(site.y, Math.max(0, site.d - r0), site.th, r0);
      else {
        const rmax = Math.max(0, this.innerRadius(this.spawnY) - r0);
        this.free[k] = this.newFree(this.spawnY, Math.sqrt(this.rnd()) * rmax, TWO_PI * this.rnd(), r0);
      }
    }
    // Sites : décrochage (sous la ligne seulement) et réattachement après un délai.
    for (const s of this.sites) {
      if (s.away) { s.timer -= h; if (s.timer <= 0) s.away = false; continue; }
      if (s.y < fill && this.rnd() < this.detachRate * co2 * h) {
        const k = this.free.indexOf(null);
        if (k < 0) continue;
        this.free[k] = this.newFree(s.y, s.d, s.th, s.r);
        s.away = true;
        s.timer = 2 + 4 * this.rnd();
      }
    }
    // Bulles libres : croissance, montée, éclatement à la ligne de remplissage.
    for (let k = 0; k < this.free.length; k++) {
      const b = this.free[k];
      if (!b) continue;
      b.age += h;
      if (b.release && n) {
        const { position, outward } = b.release;
        // Peel off along the face normal, then accelerate towards the free surface.
        const peel = Math.exp(-b.age * 11);
        const travel = this.speed(b) * h;
        position.addScaledVector(outward, travel * 0.85 * peel);
        position.addScaledVector(n, travel * (0.95 - 0.72 * peel));
        b.y = position.y;
        const radial = Math.hypot(position.x, position.z);
        const limit = Math.max(0, this.innerRadius(b.y) - b.r);
        if (radial > limit) { position.x *= limit / radial; position.z *= limit / radial; }
        if (position.dot(n) + b.r >= fill || b.y + b.r >= rim || b.y - b.r <= this.ys[0]!) {
          this.free[k] = null;
          this.onPop?.(fill, b.r);
        }
        continue;
      }
      const frac = Math.min(1, Math.max(0, (b.y - this.spawnY) / depth));
      b.r = b.r0 * (1 + GROWTH * frac);
      b.y += this.speed(b) * h;
      const surfaceDistance = n ? b.y * n.y + b.d * (Math.cos(b.th) * n.x + Math.sin(b.th) * n.z) : b.y;
      if (surfaceDistance + b.r >= fill || (n && b.y + b.r >= rim)) {
        this.free[k] = null;
        this.onPop?.(fill, b.r);
      }
    }
    if (n) this.releaseFromGarnishes(h, n);
  }

  private releaseFromGarnishes(dt: number, up: Vector3): void {
    const chance = this.detachRate * this.co2 * dt;
    for (const { support, sites } of this.supports) {
      for (const site of sites) {
        if (site.recovery > 0) { site.recovery = Math.max(0, site.recovery - dt); continue; }
        if (!site.wet || this.rnd() >= chance) continue;
        const { body } = support;
        const radius = site.radius * body.scale.x;
        const center = this.point.copy(site.center).applyMatrix4(body.matrix);
        if (this.fill - center.dot(up) < 4 * radius) continue;
        const outward = site.normal.clone().transformDirection(body.matrix);
        // Only release from surfaces with a clear upward tangent or outward path.
        if (outward.dot(up) < -0.05) continue;
        const slot = this.free.indexOf(null);
        if (slot < 0) return;
        const bubble = this.newFree(center.y, Math.hypot(center.x, center.z), Math.atan2(center.z, center.x), radius);
        bubble.release = { position: center.clone(), outward };
        this.free[slot] = bubble;
        site.recovery = 1.5 + this.rnd() * 2.5;
      }
    }
  }

  /** Écrit les matrices (translation + échelle uniforme) et le fondu : sites puis bulles libres. Sans CO₂, tout est à zéro. */
  private write(): void {
    const on = this.co2 > 0;
    const S = this.sites.length;
    for (let i = 0; i < S; i++) {
      const s = this.sites[i]!;
      const visible = on && !s.away;
      this.place(i, s.d, 0, s.th, s.y, visible ? s.r : 0, s.r);
    }
    for (let k = 0; k < this.free.length; k++) {
      const b = this.free[k];
      if (!b || !on) { this.place(S + k, 0, 0, 0, 0, 0, 0); continue; }
      if (b.release) {
        const p = b.release.position;
        const wet = this.surfaceNormal && p.dot(this.surfaceNormal) + b.r < this.fill;
        this.writeSphere(S + k, p.x, p.y, p.z, wet ? b.r : 0);
        continue;
      }
      const sway = b.wob * Math.sin(TWO_PI * b.freq * b.age + b.phase);
      this.place(S + k, b.d, sway, b.th, b.y, b.r, b.r);
    }
    this.syncSurfaceSites();
    this.mesh.count = on && (!this.surfaceNormal || this.mesh.visible) ? this.mesh.instanceMatrix.count : 0;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.fade.needsUpdate = true;
  }

  /** Refresh attached bubbles immediately when the bar moves or scales a garnish. */
  syncSurfaceSites(): void {
    if (!this.supports.length) return;
    const n = this.surfaceNormal;
    for (const { support, first, sites } of this.supports) {
      const { body } = support;
      body.updateMatrix();
      const wet = n && this.mesh.visible && body.visible && support.inGlass();
      for (const [i, site] of sites.entries()) {
        const p = this.point.copy(site.center).applyMatrix4(body.matrix);
        const r = site.radius * body.scale.x;
        site.wet = !!wet && r > 0 && i + 0.5 <= this.co2 * sites.length && p.dot(n) + r < this.fill
          && Math.hypot(p.x, p.z) + r <= this.innerRadius(p.y)
          && p.y - r >= this.ys[0]! && p.y + r <= this.ys[this.ys.length - 1]!;
        // A fresh bead grows at the same pore during the last second of recovery.
        const growth = Math.max(0, 1 - site.recovery);
        if (growth > 0 && growth < 1) {
          p.addScaledVector(this.surfaceDirection.copy(site.normal).transformDirection(body.matrix), (growth - 1) * r * 0.72);
        }
        this.writeSphere(first + i, p.x, p.y, p.z, site.wet ? r * growth : 0);
      }
    }
    this.mesh.instanceMatrix.needsUpdate = true;
    this.fade.needsUpdate = true;
  }

  /** Fondu d'une instance selon son rayon apparent (px) : une bulle sous ~1,5 px s'estompe au lieu de scintiller. */
  private fadeOf(x: number, y: number, z: number, r: number): number {
    if (this.pxPerM === null || r <= 0) return 1;
    const p = this.mesh.position;
    const d = Math.hypot(x + p.x - this.cam.x, y + p.y - this.cam.y, z + p.z - this.cam.z);
    const px = (r * this.pxPerM) / Math.max(d, 1e-3);
    return Math.min(1, Math.max(0, (px - FADE_LO_PX) / (FADE_HI_PX - FADE_LO_PX)));
  }

  /**
   * Position d'une instance : rayon radial d, décalage tangentiel s, azimut th, hauteur y. Ramenée dans le rayon
   * intérieur à la hauteur y (rayon de la bulle `rBubble` soustrait) : l'oscillation ne sort jamais du verre.
   */
  private place(i: number, d: number, s: number, th: number, y: number, scale: number, rBubble: number): void {
    const c = Math.cos(th), sn = Math.sin(th);
    let x = d * c - s * sn, z = d * sn + s * c;
    const rmax = Math.max(0, this.innerRadius(y) - rBubble);
    const rad = Math.hypot(x, z);
    if (rad > rmax && rad > 0) { const f = rmax / rad; x *= f; z *= f; }
    const n = this.surfaceNormal;
    if (n && y * n.y + x * n.x + z * n.z + rBubble >= this.fill) scale = 0;
    this.writeSphere(i, x, y, z, scale);
  }

  private writeSphere(i: number, x: number, y: number, z: number, scale: number): void {
    this.m.makeScale(scale, scale, scale);
    this.m.setPosition(x, y, z);
    this.mesh.setMatrixAt(i, this.m);
    this.fade.setX(i, this.fadeOf(x, y, z, scale));
  }
}
