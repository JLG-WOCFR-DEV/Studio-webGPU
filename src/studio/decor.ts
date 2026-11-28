// Décors du studio (?decor=…), façon photo de parfum de luxe. « Studio » : cyclorama et socle laqué de stage.ts. Les
// autres remplacent le cyclorama, le socle et le disque de rétroéclairage par un mur tout proche derrière l'objet, un sol
// et, selon le décor, un piédestal dont le dessus est celui du socle (l'objet ne bouge pas) ; sans piédestal, l'objet
// est posé sur le sol, au niveau du socle. Chaque décor apporte son soleil, bas et de devant à gauche : l'ombre de
// l'objet et ses caustiques montent sur le mur derrière, à droite.
//
//   or       mur d'or brossé, piédestal carré en or poli, sol sombre et chaud
//   chaux    enduit à la chaux (nuages croisés des coups de brosse, relief fin), socle monolithe du même enduit
//   metal    acier champagne brossé (reflets étirés), socle brossé, sol laqué noir miroir
//   velours  draperie de velours bleu nuit (plis, lustre rasant), velours au sol, socle rond en laiton
//   marbre   Nero Marquina veiné de blanc, sol de marbre poli miroir, sans socle
//   feuille  feuilles d'or posées à la main (carreaux, froissures, craquelures), sol laqué noir miroir, sans socle
//   nuit     fond noir, volutes de fumée chaude, sol noir pailleté d'or, sans socle
//   soie     satin champagne drapé en plis obliques, ronds et souples (reflets étirés le long des fils), tombé au sol
//   satinrose  satin rose « pub parfum » : fond suspendu en plis verticaux, sol en gros plis roulés autour de l'objet,
//            lumière haute et douce (ombre large)
//   soiefluide  soie fine : plis coulants, armure toile, lustre et reflets orientés selon les fils
//   travertin  dalles de travertin (strates, vacuoles en creux, joints), socle du même travertin
//   eau      eau noire en miroir, ondes concentriques animées autour de l'objet, mur d'ardoise et sa lueur basse, sans socle
//   salle    salle dorée inondée : socle de marbre dans l'eau qui ondule, pilastres, lunettes, porte à pointes de diamant
//            (decorHall.ts)
//   petale   grand pétale d'arum sculpté derrière l'objet (liseré d'or), fond de « nuit », sans socle
//   bokeh    ondes d'obsidienne, reflets argentés et poussière lumineuse hexagonale en dérive lente
//   floral   fleurs en suspension (campagne de mode) : roses, pivoines et pétales flottants, fond sans raccord rose
//            poudré, socle rond de plâtre (decorFloral.ts)
//
// Le mur et le sol reçoivent les caustiques (émissif `receiverNode()` du CausticsManager) et les ombres. Les métaux
// utilisent une réponse conductrice ; seule l'assiette visible entre les feuilles d'or reste diélectrique.
// Le mur est à 0,75 m de l'axe : dans la carte des caustiques (±2,6 m) et assez près pour qu'un soleil
// bas y porte la lumière réfractée plutôt que sur le sol. Les piédestaux métalliques ne les montrent pas (pas de diffus).
// Les sols « miroir » sont vernis : avec coatSSR, ils reflètent l'objet.
//
// Couleur : chaque décor désigne ses matières « teintables » (mur, sol, socle, tissu) et leur couleur d'origine ; la
// couleur choisie remplace celle de la matière principale, les autres suivent à luminance relative gardée (DecorSet.
// setColor). Uniforms seulement : pas de recompilation. L'environnement des reflets suit de même.
//
// Unités : celles du studio (1 unité = 25 cm), dessus du socle en `socleTop`.
import {
  BufferGeometry, Color, CylinderGeometry, DoubleSide, Float32BufferAttribute, Group, Material, Mesh, MeshPhysicalNodeMaterial,
  MeshStandardNodeMaterial, PlaneGeometry, type Node, type Object3D,
} from 'three/webgpu';
import {
  abs, cameraViewMatrix, color, dot, floor, fract, fwidth, length, materialColor, max, min, mix, mx_fractal_noise_float, mx_noise_float,
  normalView, positionView, positionWorld, pow, sin, smoothstep, time, uniform, uv, vec2, vec3, vec4,
} from 'three/tsl';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { SATIN_ROSE, satinGeometry, satinMaterial } from './satin.js';
import { filteredNoise, reliefNormal, lacquerFinish, metalFinish } from './material-detail.js';
import { textileMaterial } from './textiles.js';
import { collectTextileControls, type TextileControls } from './textile-controls.js';
import type { HallWaterControls } from './hall-water-controls.js';
import { goldHall } from './decorHall.js';
import { floatingFloral } from './decorFloral.js';
import { checkeredCloth, type ClothCorners } from './decorDamier.js';
import { excludeFromParallax } from '../render/parallaxEnv.js';

export type DecorId = 'studio' | 'or' | 'chaux' | 'metal' | 'velours' | 'marbre' | 'feuille' | 'nuit' | 'soie' | 'satinrose' | 'soiefluide'
  | 'travertin' | 'eau' | 'salle' | 'petale' | 'bokeh' | 'atelier' | 'floral' | 'damier';

/** Soleil d'un décor (degrés ; azimut atan2(x, z) de la direction vers le soleil). */
export interface DecorSun { readonly az: number; readonly el: number; readonly intensity: number }
export interface DecorDef {
  readonly id: DecorId;
  readonly label: string;
  /** Soleil du décor ; absent : celui des réglages (studio). */
  readonly sun?: DecorSun;
  /** Couleur de l'environnement (reflets) : le cyclorama est caché, sa couleur ne sert plus qu'à l'environnement PMREM. */
  readonly environment?: string;
  /** Lumière ambiante de départ (curseur « Ambiance ») ; absente : 1. */
  readonly ambient?: number;
  /** Rayons de lumière (étage `godrays`, poussière, cache du soleil) actifs à l'ouverture. */
  readonly godrays?: boolean;
  /** Demi-angle apparent du soleil (degrés) : douceur des ombres et des caustiques ; absent : 0,27° (soleil net). */
  readonly softness?: number;
}
export const DECORS: readonly DecorDef[] = [
  { id: 'studio', label: 'Studio' },
  { id: 'or', label: 'Or, piédestal', sun: { az: -38, el: 15, intensity: 1.5 }, environment: '#8a6631' },
  { id: 'chaux', label: 'Mur à la chaux', sun: { az: -55, el: 22, intensity: 1.7 }, environment: '#b5a184' },
  { id: 'metal', label: 'Métal brossé', sun: { az: -32, el: 24, intensity: 1.4 }, environment: '#625e57' },
  { id: 'velours', label: 'Velours', sun: { az: -42, el: 20, intensity: 1.6 }, environment: '#1f2a52' },
  { id: 'marbre', label: 'Marbre noir', sun: { az: -35, el: 18, intensity: 1.6 }, environment: '#3a3632' },
  { id: 'feuille', label: "Feuille d'or", sun: { az: -38, el: 15, intensity: 1.5 }, environment: '#7d5a2a' },
  { id: 'nuit', label: "Nuit, poussière d'or", sun: { az: -24, el: 20, intensity: 1.3 }, environment: '#2a1d10' },
  { id: 'soie', label: 'Satin drapé', sun: { az: -45, el: 24, intensity: 1.5 }, environment: '#a08868' },
  { id: 'satinrose', label: 'Satin rose, pub', sun: { az: -32, el: 50, intensity: 1.4 }, environment: '#f0cfc8', ambient: 1.35, softness: 2.4 },
  { id: 'soiefluide', label: 'Soie fluide', sun: { az: -42, el: 26, intensity: 1.5 }, environment: '#a8928a' },
  { id: 'damier', label: 'Drapé à damier', sun: { az: -42, el: 35, intensity: 1.5 }, environment: '#b5b1bc' },
  { id: 'travertin', label: 'Travertin', sun: { az: -50, el: 20, intensity: 1.7 }, environment: '#b09a7a' },
  { id: 'eau', label: 'Eau, miroir', sun: { az: -30, el: 16, intensity: 1.4 }, environment: '#6a5236' },
  { id: 'salle', label: 'Salle dorée, eau', sun: { az: -30, el: 38, intensity: 1.1 }, environment: '#6b4a1f' },
  { id: 'petale', label: 'Pétale sculpté', sun: { az: -40, el: 22, intensity: 1.5 }, environment: '#2a1d10' },
  { id: 'bokeh', label: 'Bokeh, ondes d’argent', sun: { az: -32, el: 24, intensity: 1.2 }, environment: '#172425' },
  { id: 'floral', label: 'Fleurs en suspension', sun: { az: -40, el: 30, intensity: 1.5 }, environment: '#d6b0aa' },
  // Soleil de derrière, haut à gauche, à travers le cache « fenêtre » : faisceaux et poussière vers la caméra.
  { id: 'atelier', label: 'Atelier, rayons de soleil', sun: { az: -138, el: 30, intensity: 2.2 }, environment: '#2b241c', ambient: 0.3, godrays: true },
];
export const decorDef = (id: DecorId): DecorDef => DECORS.find((d) => d.id === id)!;

export interface BokehSettings { speed: number; amplitude: number; density: number; size: number; blur: number; brightness: number }
export const BOKEH_DEFAULTS: Readonly<BokehSettings> = { speed: 1, amplitude: 1, density: 1, size: 1, blur: 1, brightness: 1 };
export const BOKEH_MIN: Readonly<BokehSettings> = { speed: 0, amplitude: 0, density: 0, size: 0.25, blur: 0, brightness: 0 };
export const BOKEH_MAX: Readonly<BokehSettings> = { speed: 3, amplitude: 2, density: 3, size: 2, blur: 3, brightness: 4 };
interface BokehControls {
  get(): BokehSettings;
  set(settings: Partial<BokehSettings>): void;
}

/** Piédestal (côté, hauteur), distance du mur à l'axe. */
export const PEDESTAL = { side: 0.56, height: 0.30 }, WALL_Z = -0.75;
/** Retrait du dessus du piédestal (ou du sol) sous le fond de l'objet (0,4 mm réels) : au même plan que le fond de
 * l'objet, les deux faces se disputaient la profondeur (scintillement sous le flacon). */
const PEDESTAL_GAP = 0.0015;

export interface DecorSet {
  readonly group: Group;
  readonly wall: Mesh;
  readonly floor: Mesh;
  readonly pedestal: Mesh | null;
  /** Couleur d'origine de la matière principale (#rrggbb) ; null : décor sans couleur réglable. */
  readonly defaultColor: string | null;
  /**
   * Couleur du décor (#rrggbb ; null : couleurs d'origine) : matière principale à cette couleur, les autres matières
   * teintables à luminance relative gardée. Renvoie la couleur d'environnement (reflets) qui va avec.
   */
  setColor(hex: string | null): string;
  /** Animation géométrique, une fois par pas simulé, avant toutes les passes de rendu. */
  update?(dt: number): boolean | void;
  clothCorners?: ClothCorners;
  readonly bokeh?: BokehControls;
  readonly hallWater?: HallWaterControls;
  readonly textile?: TextileControls;
  dispose(): void;
}

/** Ce que chaque décor fournit ; géométries du mur et du sol : plans par défaut. */
export interface DecorParts {
  wall: MeshStandardNodeMaterial;
  floor: MeshStandardNodeMaterial;
  wallGeometry?: BufferGeometry;
  /** Décor continu : le terrain remonte derrière l'objet et remplace le mur. */
  hideWall?: boolean;
  floorGeometry?: BufferGeometry;
  update?: (dt: number) => boolean | void;
  clothCorners?: ClothCorners;
  bokeh?: BokehControls;
  hallWater?: HallWaterControls;
  pedestal?: { geometry: BufferGeometry; material: Material };
  /** Émissif du mur ajouté aux caustiques (fumée de « nuit »). */
  emissive?: Node;
  /** Lueurs du sol, ajoutées à ses caustiques. */
  floorEmissive?: Node<'vec3'>;
  /** Autres pièces du décor (pétale), ajoutées telles quelles au groupe. */
  extras?: Mesh[];
  /** Lumières propres au décor (spots de la salle, et leurs cibles), ajoutées au groupe. */
  lights?: Object3D[];
  /** Matières teintables : la première est la principale (couleur choisie) ; couleur d'origine de chacune. */
  tint?: [Material & { color: Color }, string][];
}

/** Ce que les décors reçoivent : dessus du socle et nœud de caustiques neuf par matériau récepteur. */
export interface DecorContext { socleTop: number; receiver: () => Node }

type F = Node<'float'>;
const p = positionWorld;
/** Bruit de [-1, 1] vers [0, 1]. */
const n01 = (x: F): F => x.mul(0.5).add(0.5);

/**
 * Relief d'un plan du décor : normale (repère vue) d'une hauteur h(u, v) en unités, par différences finies dans le
 * repère monde. Mur : u = x, v = y, normale +z ; sol : u = x, v = z, normale +y.
 */
export function planeBump(h: (u: F, v: F) => F, plane: 'wall' | 'floor'): Node {
  const e = 0.002;
  const u: F = p.x, v: F = plane === 'wall' ? p.y : p.z;
  const h0 = h(u, v);
  const du = h(u.add(e), v).sub(h0).div(e), dv = h(u, v.add(e)).sub(h0).div(e);
  const nW = plane === 'wall' ? vec3(du.negate(), dv.negate(), 1) : vec3(du.negate(), 1, dv.negate());
  return cameraViewMatrix.mul(vec4(nW.normalize(), 0)).xyz.normalize();
}

/** Sols vernis : environnement atténué, sans quoi le vernis renvoie les boîtes à lumière en taches blanches dures. */
const MIRROR_ENV = 0.35;

/** Laque noire vernie (sol miroir) : avec coatSSR, le vernis reflète l'objet. */
function blackLacquer(): MeshPhysicalNodeMaterial {
  return lacquerFinish(new MeshPhysicalNodeMaterial({ color: '#0b0b0c', roughness: 0.36, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.055, envMapIntensity: MIRROR_ENV }));
}

// ------------------------------------------------------------------------------------------------ décors

/** Mur d'or brossé : coups de brosse horizontaux (bruit étiré en x), marbrures larges, voile plus clair au centre. */
function gold(): DecorParts {
  const wall = metalFinish(new MeshPhysicalNodeMaterial({ color: '#e5bc73', roughness: 0.38, metalness: 1, anisotropyRotation: Math.PI / 2 }));
  const strokes = n01(mx_noise_float(vec3(p.x.mul(0.9), p.y.mul(16), p.z)));
  const mottle = n01(mx_noise_float(vec3(p.x.mul(1.4).add(p.y.mul(0.6)), p.y.mul(1.8), 3.1)));
  const streak = smoothstep(0.35, 0.95, strokes).mul(0.55).add(mottle.mul(0.45));
  wall.colorNode = materialColor.mul(streak.mul(0.09).add(0.91));
  wall.roughnessNode = mix(0.44, 0.3, streak).add(filteredNoise(p.mul(vec3(2, 600, 2))).mul(0.035));
  // Sol : table sombre, brun chaud, satinée. Piédestal : bloc d'or poli aux arêtes adoucies.
  const floorMat = lacquerFinish(new MeshPhysicalNodeMaterial({ color: '#3d2c1b', roughness: 0.4, metalness: 0, clearcoat: 0.25, clearcoatRoughness: 0.18 }));
  const pedMat = metalFinish(new MeshPhysicalNodeMaterial({ color: '#e5bc73', metalness: 1, roughness: 0.22 }), false);
  return {
    wall, floor: floorMat,
    pedestal: { geometry: new RoundedBoxGeometry(PEDESTAL.side, PEDESTAL.height, PEDESTAL.side, 4, 0.008), material: pedMat },
    tint: [[wall, '#e5bc73']],
  };
}

/**
 * Enduit à la chaux : nuages larges, coups de brosse croisés en diagonale (le badigeon se pose en X), grain fin et
 * relief de truelle. Le même enduit en 3D habille le socle monolithe aux arêtes très adoucies.
 */
function lime(): DecorParts {
  const limeMaterial = (hex: string, light: number): MeshStandardNodeMaterial => {
    const m = new MeshStandardNodeMaterial({ color: hex, roughness: 0.92, metalness: 0 });
    const big = mx_fractal_noise_float(p.mul(0.7).add(0.3), 4, 2, 0.5);
    const swA = mx_noise_float(vec3(p.x.add(p.y).add(p.z).mul(1.3), p.x.sub(p.y).sub(p.z).mul(6), p.z.mul(2).add(1.7)));
    const swB = mx_noise_float(vec3(p.x.sub(p.y).sub(p.z).mul(1.3), p.x.add(p.y).add(p.z).mul(6), p.z.mul(2).add(4.2)));
    const tone = smoothstep(-0.7, 0.8, big.mul(0.55).add(max(swA, swB).mul(0.45)));
    const grain = filteredNoise(p.mul(190));
    m.colorNode = mix(materialColor.mul(0.8), materialColor.mul(light), tone).mul(grain.mul(0.035).add(1));
    m.roughnessNode = mix(0.97, 0.86, tone);
    m.normalNode = reliefNormal(grain.mul(0.00025));
    return m;
  };
  const trowel = (u: F, v: F): F => mx_fractal_noise_float(vec3(u.mul(5), v.mul(5), 0.7), 3, 2, 0.5).mul(0.006);
  const wall = limeMaterial('#d9cbb4', 1.06);
  wall.normalNode = reliefNormal(filteredNoise(p.mul(190)).mul(0.00025), planeBump(trowel, 'wall') as Node<'vec3'>);
  const floorMat = limeMaterial('#cbbba1', 1.02);
  floorMat.normalNode = reliefNormal(filteredNoise(p.mul(190)).mul(0.00025), planeBump(trowel, 'floor') as Node<'vec3'>);
  const pedMat = limeMaterial('#e4d8c4', 1.04);
  return {
    wall, floor: floorMat,
    pedestal: { geometry: new RoundedBoxGeometry(PEDESTAL.side, PEDESTAL.height, PEDESTAL.side, 6, 0.03), material: pedMat },
    tint: [[wall, '#d9cbb4'], [floorMat, '#cbbba1'], [pedMat, '#e4d8c4']],
  };
}

/**
 * Acier champagne brossé : rayures fines horizontales et bandes plus larges (couleur et rugosité), reflets étirés en
 * travers des rayures (anisotropie, tangentes du plan). Réponse conductrice, sans vernis artificiel.
 */
function brushedMetal(): DecorParts {
  const wall = metalFinish(new MeshPhysicalNodeMaterial({ color: '#c3bcb0', metalness: 1, roughness: 0.3, anisotropyRotation: Math.PI / 2 }));
  const wallGeometry = new PlaneGeometry(14, 7);
  wallGeometry.computeTangents();
  const pedMat = metalFinish(new MeshPhysicalNodeMaterial({ color: '#b9b2a6', metalness: 1, roughness: 0.28 }));
  return {
    wall, wallGeometry, floor: blackLacquer(),
    pedestal: { geometry: new RoundedBoxGeometry(PEDESTAL.side, PEDESTAL.height, PEDESTAL.side, 4, 0.006), material: pedMat },
    tint: [[wall, '#c3bcb0'], [pedMat, '#b9b2a6']],
  };
}

/** Plis d'une draperie (amplitude en unités selon x), plus profonds vers le bas. */
function drapeGeometry(): BufferGeometry {
  const g = new PlaneGeometry(14, 7, 320, 140);
  const pos = g.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i);
    const phase = x * 4.2 + 0.35 * Math.sin(y * 0.8 + x * 0.7);
    const fold = 0.10 * Math.sin(phase) + 0.025 * Math.sin(2.1 * phase + 1.9) + 0.009 * Math.sin(x * 18 - y * 0.4);
    pos.setZ(i, fold * (1.1 - 0.15 * y / 3.5));
  }
  g.computeVertexNormals();
  g.computeTangents();
  return g;
}

/** Velours tombé au sol : ondulations douces (normale du plan local : +y monde). */
function clothGeometry(): BufferGeometry {
  const g = new PlaneGeometry(14, 10, 280, 200);
  const pos = g.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i);
    pos.setZ(i, 0.012 * Math.sin(x * 2.3 + y * 0.9) + 0.007 * Math.sin(x * 5.1 - y * 2.7 + 1.3));
  }
  g.computeVertexNormals();
  return g;
}

/**
 * Velours bleu nuit : base sombre, lustre (sheen) clair aux incidences rasantes, poil écrasé par plaques (couleur et
 * lustre modulés). Draperie au mur, velours tombé au sol (vu en rasant : lustre réduit), socle rond en laiton satiné
 * métallique, avec une rugosité suffisante pour accrocher les sources du studio.
 */
function velvet(): DecorParts {
  const pedMat = metalFinish(new MeshPhysicalNodeMaterial({ color: '#d8b060', metalness: 1, roughness: 0.3 }));
  const wall = textileMaterial('velvet', [14, 7], '#101c48'), floorMat = textileMaterial('velvet', [14, 10], '#101c48');
  return {
    wall, wallGeometry: drapeGeometry(),
    floor: floorMat, floorGeometry: clothGeometry(),
    pedestal: { geometry: new CylinderGeometry(0.26, 0.26, PEDESTAL.height, 128), material: pedMat },
    tint: [[wall, '#101c48'], [floorMat, '#101c48']],
  };
}

/**
 * Nero Marquina : noir profond, veines blanches en diagonale (zéros d'un sinus déformé par un bruit fractal : traits
 * longs et ouverts ; les zéros d'un bruit seul faisaient des boucles, des courbes de niveau) dans un voile gris plus
 * large. Deux familles croisées : maîtresses espacées et franches, secondaires serrées, fines et pâles. Largeur et
 * intensité varient le long du tracé (les veines s'amincissent et s'effacent). Mur adouci, sol poli et verni (miroir) ;
 * l'objet est posé dessus.
 */
function marble(): DecorParts {
  const marbleMaterial = (m: MeshPhysicalNodeMaterial, seed: number): MeshPhysicalNodeMaterial => {
    const q = p.mul(0.5).add(seed);
    /** 0 sur les veines ; `freq` veines par unité de q le long de `dir`, `turb` amplitude du déplacement. */
    // Déformation : large et modérée (au-delà, le sinus se replie en boucles), plus un détail fin qui déchiquette le trait.
    const field = (dir: [number, number, number], freq: number, turb: number, off: number): F => {
      const bend = mx_fractal_noise_float(q.mul(0.5).add(off), 3, 2, 0.5).mul(turb);
      const jag = mx_fractal_noise_float(q.mul(3.2).add(off), 5, 2.1, 0.55).mul(0.14);
      return abs(sin(q.dot(vec3(...dir)).mul(freq).add(bend).add(jag).mul(Math.PI)));
    };
    const v = field([0.78, 0.55, -0.3], 0.9, 0.55, 3.3), v2 = field([-0.45, 0.85, 0.6], 2.0, 0.5, 7.9);
    const width = n01(mx_noise_float(q.mul(1.3).add(5.1))).mul(0.04).add(0.012);
    const strength = smoothstep(-0.4, 0.4, mx_noise_float(q.mul(0.9).add(2.7)));
    const vein = smoothstep(width, 0.0, v).mul(strength), haze = smoothstep(0.35, 0.0, v).mul(strength);
    const fine = smoothstep(0.02, 0.0, v2).mul(smoothstep(0.0, 0.6, mx_noise_float(q.mul(1.7).add(1.3))));
    const veins = max(vein.mul(0.9), fine.mul(0.4));
    const mineral = filteredNoise(p.mul(145).add(seed));
    const polish = filteredNoise(p.mul(vec3(18, 8, 24)).add(seed + 1.3));
    m.colorNode = mix(mix(materialColor, color('#2e2d2b'), haze.mul(0.35)), color('#e6dfd2'), veins)
      .mul(mineral.mul(0.025).add(1));
    // Le veinage appartient à la pierre : il reste presque à niveau après polissage.
    m.roughnessNode = mix(m.roughness, m.roughness + 0.045, veins).add(polish.mul(0.025)).clamp(0.12, 0.75);
    m.normalNode = reliefNormal(mineral.mul(0.000035).add(veins.mul(0.000025)));
    m.clearcoatRoughnessNode = polish.mul(0.01).add(0.06);
    return m;
  };
  // Mur adouci (rugosité 0,6) : plus lisse, le noir renvoyait une boîte à lumière en tache blanche dure.
  const wall = marbleMaterial(new MeshPhysicalNodeMaterial({ color: '#101113', roughness: 0.42, metalness: 0, ior: 1.52 }), 0);
  const floorMat = marbleMaterial(new MeshPhysicalNodeMaterial({ color: '#101113', roughness: 0.2, metalness: 0, ior: 1.52, clearcoat: 0.12, clearcoatRoughness: 0.06, envMapIntensity: 0.55 }), 11.3);
  return { wall, floor: floorMat, tint: [[wall, '#101113'], [floorMat, '#101113']] };
}

/**
 * Feuille d'or (dorure à la main) : carreaux de ~10 cm décalés d'une rangée à l'autre, quasi plans mais chacun
 * légèrement incliné (le reflet change d'un carreau à l'autre, comme sur une vraie dorure) et de sa teinte, bords qui se
 * chevauchent (liseré plus sombre), plis fins et nets (crêtes d'un bruit, pas des bosses : un relief en bosses faisait
 * de l'or martelé), craquelures éparses où paraît l'assiette brune. Sol laqué noir miroir, sans socle.
 */
function goldLeaf(): DecorParts {
  const wall = new MeshPhysicalNodeMaterial({ color: '#e8c47c', metalness: 1, roughness: 0.3 });
  const S = 0.42;
  /** Carreau (indices) et position dans le carreau [0, 1)² au point (u, v) du mur. */
  const tile = (u: F, v: F) => {
    const t = vec2(u.div(S).add(floor(v.div(S)).mul(0.37)), v.div(S));
    return { cell: floor(t), f: fract(t) };
  };
  // Plis : crêtes très fines et clairsemées, par plages (sans masque, ils couvraient tout en labyrinthe).
  const crease = (u: F, v: F): F => {
    const warp = mx_noise_float(vec3(u.mul(7), v.mul(7), 3.1)).mul(0.7);
    const q = vec3(u.mul(95).add(v.mul(21)).add(warp), v.mul(17).sub(u.mul(5)), 1.8);
    const ridge = smoothstep(0.18, 0.0, abs(mx_noise_float(q)));
    return ridge.mul(smoothstep(1.5, 0.3, length(fwidth(q))))
      .mul(smoothstep(0.05, 0.45, mx_noise_float(vec3(u.mul(9), v.mul(9), 4.4))));
  };
  const { cell, f } = tile(p.x, p.y);
  const tone = n01(mx_noise_float(vec3(cell.mul(1.37).add(0.5), 1.3)));
  const mottle = n01(mx_fractal_noise_float(vec3(p.x.mul(1.5), p.y.mul(1.5), 6.2), 3, 2, 0.5));
  const edge = min(min(f.x, f.y), min(f.x.oneMinus(), f.y.oneMinus()));
  const seam = smoothstep(0.02, 0.0, edge);
  const folds = crease(p.x, p.y);
  const crackLine = smoothstep(0.025, 0.0, abs(mx_noise_float(vec3(p.x.mul(6), p.y.mul(6), 8.1).add(mx_noise_float(p.mul(14)).mul(0.3)))));
  const crack = crackLine.mul(smoothstep(0.15, 0.5, mx_noise_float(vec3(p.x.mul(1.5), p.y.mul(1.5), 2.2))));
  // Feuille : de la couleur du matériau assombrie (#e2b45a → ≈ #a87a2c) à éclaircie (≈ #f2d27f), pour suivre la teinte.
  const leaf = mix(materialColor.mul(0.82), min(materialColor.mul(1.08), vec3(1)), tone.mul(0.7).add(mottle.mul(0.3)))
    .mul(seam.mul(-0.3).add(1)).mul(folds.mul(-0.12).add(1));
  wall.colorNode = mix(leaf, color('#3a2610'), crack);
  wall.metalnessNode = crack.oneMinus();
  wall.roughnessNode = mix(0.2, 0.31, tone).add(folds.mul(0.12)).add(crack.mul(0.4)).add(filteredNoise(p.mul(240)).mul(0.018));
  // Relief : pente propre au carreau (jusqu'à ~5°) et plis.
  wall.normalNode = planeBump((u, v) => {
    const { cell: c, f: g } = tile(u, v);
    const tilt = vec2(mx_noise_float(vec3(c.mul(1.37).add(0.5), 2.1)), mx_noise_float(vec3(c.mul(1.37).add(0.5), 3.9))).mul(0.08 * S);
    return g.sub(0.5).dot(tilt).add(crease(u, v).mul(0.00007));
  }, 'wall');
  return { wall, floor: blackLacquer(), tint: [[wall, '#e8c47c']] };
}

/**
 * Nuit : fond noir mat où montent des volutes de fumée chaude (émissif faible, plus dense derrière l'objet), sol noir
 * semé de poussière d'or (paillettes métalliques, nappes plus denses autour de l'objet).
 */
function night({ socleTop }: DecorContext): DecorParts {
  const wall = new MeshStandardNodeMaterial({ color: '#0a0806', roughness: 0.95, metalness: 0 });
  // Fumée : filaments (crêtes fines d'un bruit déformé, étiré en hauteur) dans un voile doux, halo chaud derrière
  // l'objet. Un bruit seul, lissé, faisait des veines de bois.
  const q = vec3(p.x.mul(1.4), p.y.mul(0.7), 0.4);
  const warp = mx_fractal_noise_float(q.mul(0.7), 3, 2, 0.5);
  const filament = abs(mx_fractal_noise_float(q.add(warp.mul(1.4)), 4, 2, 0.5)).oneMinus().pow(8);
  const veil = n01(mx_fractal_noise_float(q.mul(0.6).add(2), 3, 2, 0.5));
  const halo = smoothstep(1.6, 0.0, length(vec2(p.x.mul(0.8), p.y.sub(socleTop + 0.45))));
  const smoke = color('#7a4c1e').mul(filament.mul(0.6).add(veil.mul(0.15)).mul(halo.mul(0.9).add(0.1)).mul(0.35))
    .add(color('#3a2410').mul(halo.mul(halo).mul(0.25)));
  // Facettes métalliques irrégulières : normales orientées par grain, sans émission artificielle.
  const floorMat = new MeshStandardNodeMaterial({ color: '#070605', roughness: 0.7, metalness: 0 });
  const density = smoothstep(0.3, 0.75, n01(mx_fractal_noise_float(vec3(p.x.mul(1.2), p.z.mul(1.2), 0.9), 3, 2, 0.5)))
    .mul(smoothstep(2.5, 0.2, length(vec2(p.x, p.z))));
  const grid = vec2(p.x, p.z).mul(95), cell = floor(grid);
  const hash = (offset: number) => fract(sin(dot(cell.add(offset), vec2(127.1, 311.7))).mul(43758.5453));
  const jitter = vec2(hash(0), hash(9.7)).sub(0.5).mul(0.72);
  const dist = length(fract(grid).sub(0.5).add(jitter));
  const radius = hash(2.8).mul(0.08).add(0.06);
  const aa = max(fwidth(dist), 0.01);
  const sparkle = smoothstep(radius.add(aa), radius.sub(aa), dist).mul(density).mul(smoothstep(0.6, 0.61, hash(21.3)));
  floorMat.colorNode = mix(materialColor.add(color('#3a260f').mul(density.mul(0.8))), color('#e8b85a'), sparkle);
  floorMat.metalnessNode = sparkle;
  floorMat.roughnessNode = mix(0.7, 0.25, sparkle);
  const facet = vec3(jitter.x.mul(1.8), 1, jitter.y.mul(1.8)).normalize();
  const facetView = cameraViewMatrix.mul(vec4(facet, 0)).xyz.normalize();
  floorMat.normalNode = mix(reliefNormal(filteredNoise(p.mul(170)).mul(0.00006)), facetView, sparkle).normalize();
  wall.normalNode = reliefNormal(filteredNoise(p.mul(110)).mul(0.00015));
  return { wall, floor: floorMat, emissive: smoke };
}

/**
 * Satin continu relaxé dans Blender : gros plis géométriques, microfibres en UV,
 * rugosité variable et lustre modéré. Le même tissu descend du fond jusqu'au sol.
 */
function satin(): DecorParts {
  const wall = new MeshStandardNodeMaterial({ color: '#b69a72', roughness: 1 });
  const floorMat = satinMaterial();
  return {
    wall, hideWall: true, floor: floorMat, floorGeometry: satinGeometry(),
    tint: [[floorMat, '#b69a72']],
  };
}

/**
 * Satin rose de pub parfum, monté comme sur un plateau (sources/satin-rose-v1) : un fond suspendu à une tringle,
 * dont le pied s'étale sur le sol juste derrière l'objet, et un sol tombé sur des rouleaux cachés. Mur réel (non masqué) :
 * c'est le fond drapé ; les deux pièces partagent la teinte et les réglages de matière.
 */
function satinRose(): DecorParts {
  const wall = satinMaterial(SATIN_ROSE.wall.size, '#f0c4ba');
  const floorMat = satinMaterial(SATIN_ROSE.floor.size, '#f0c4ba');
  return {
    wall, wallGeometry: satinGeometry(SATIN_ROSE.wall), floor: floorMat, floorGeometry: satinGeometry(SATIN_ROSE.floor),
    tint: [[floorMat, '#f0c4ba'], [wall, '#f0c4ba']],
  };
}

/**
 * Soie fine et fluide : tissu léger qui coule en plis nombreux, serrés et souples (cascade verticale, ondulations
 * croisées, aucune cassure), retombant en vagues lâches au sol.
 */
function fluidSilkGeometry(floor: boolean): BufferGeometry {
  const g = floor ? new PlaneGeometry(14, 10, 480, 340) : new PlaneGeometry(14, 7, 700, 300);
  const pos = g.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i);
    if (floor) {
      const z = WALL_Z + 5 - y, r = Math.hypot(x, z), flat = Math.min(1, Math.max(0, (r - 0.3) / 0.45));
      const wave = 0.035 * Math.sin(3.1 * x + 1.2 * Math.sin(1.7 * z) + 0.4) + 0.018 * Math.sin(5.3 * x - 2.1 * z + 1.1)
        + 0.012 * Math.sin(8.2 * (x + 0.3 * z) + 0.7);
      pos.setZ(i, (wave + 0.05) * flat * flat);
    } else {
      // Plis verticaux qui s'évasent vers le bas (le tissu tombe), décalés par une ondulation lente.
      const flare = 0.6 + 0.4 * (1 - (y + 3.5) / 7);
      const phase = 4.6 * x + 0.8 * Math.sin(0.9 * y + 0.3) + 0.5 * Math.sin(2.3 * x);
      const fold = 0.055 * Math.sin(phase) + 0.025 * Math.sin(2.1 * phase + 1.3) + 0.012 * Math.sin(9.5 * x - 0.6 * y + 0.2);
      pos.setZ(i, (fold + 0.06) * flare);
    }
  }
  g.computeVertexNormals();
  g.computeTangents();
  return g;
}

/**
 * Soie fluide : lustre doux et diffus (rugosité 0,34, lustre rasant large), reflets peu étirés (fils fins) et deux tons
 * changeants selon l'angle (soie changeante : chaîne et trame de nuances voisines), la couleur virant au plus clair et
 * plus chaud en incidence rasante. Rosé nacré par défaut.
 */
function fluidSilk(): DecorParts {
  const wall = textileMaterial('silk', [14, 7], '#e3cfc6'), floorMat = textileMaterial('silk', [14, 10], '#e3cfc6');
  return {
    wall, wallGeometry: fluidSilkGeometry(false), floor: floorMat, floorGeometry: fluidSilkGeometry(true),
    tint: [[wall, '#e3cfc6'], [floorMat, '#e3cfc6']],
  };
}

/**
 * Travertin : beige, strates fines ondulées (bruit très étiré le long des couches), vacuoles allongées dans le sens des
 * strates, en creux et plus sombres. Mur en dalles (joints fins), sol en carreaux (joints décalés de l'objet), socle
 * du même travertin.
 */
function travertine(): DecorParts {
  /** Vacuoles ; u le long des couches, v à travers, w troisième axe. */
  // Petites et nombreuses (à 9 × 30, elles faisaient de grandes taches éparses).
  const pores = (u: F, v: F, w: F): F => smoothstep(0.38, 0.52, mx_noise_float(vec3(u.mul(22), v.mul(70), w.mul(22).add(1.7))))
    .mul(smoothstep(-0.3, 0.3, mx_noise_float(vec3(u.mul(1.5), v.mul(4), w.mul(1.5).add(4.1)))));
  /** `joint` : joints des dalles (0 en plein, 1 sur le joint). */
  const stone = (hex: string, u: F, v: F, w: F, joint: F | number = 0): MeshStandardNodeMaterial => {
    const m = new MeshStandardNodeMaterial({ color: hex, roughness: 0.75, metalness: 0 });
    const bands = mx_fractal_noise_float(vec3(u.mul(0.35), v.mul(12).add(mx_noise_float(vec3(u, v, w).mul(0.8)).mul(0.8)), w.mul(0.35)), 4, 2, 0.6);
    const tone = smoothstep(-0.45, 0.45, bands);
    const hole = pores(u, v, w);
    const mottle = mx_noise_float(vec3(u, v, w).mul(4)).mul(0.05);
    const body = mix(mix(materialColor.mul(0.76), materialColor.mul(1.1), tone).add(mottle), color('#7d6648'), hole.mul(0.75));
    m.colorNode = mix(body, color('#6e5a40'), joint);
    m.roughnessNode = mix(0.72, 0.95, hole);
    m.normalNode = reliefNormal(hole.mul(-0.0012).add(filteredNoise(p.mul(150)).mul(0.00016)));
    m.aoNode = hole.mul(-0.3).add(1); // Occlusion dans les pores, sans assombrir tout le matériau.
    return m;
  };
  /** Joints : 0 en plein, 1 sur le joint (~2 mm réels) ; dalles de `a` × `b` unités. */
  const joints = (u: F, v: F, a: number, b: number): F => {
    const fu = fract(u.div(a)), fv = fract(v.div(b));
    return smoothstep(0.008, 0.003, min(min(fu, fu.oneMinus()).mul(a), min(fv, fv.oneMinus()).mul(b)));
  };
  const wallJoint = (u: F, v: F): F => joints(u.add(0.8), v, 1.6, 0.8);
  const floorJoint = (u: F, v: F): F => joints(u.add(0.6), v.add(0.6), 1.2, 1.2);
  const wall = stone('#d8c6a6', p.x, p.y, p.z, wallJoint(p.x, p.y));
  wall.normalNode = reliefNormal(filteredNoise(p.mul(150)).mul(0.00016), planeBump((u, v) => pores(u, v, p.z).add(wallJoint(u, v)).mul(-0.002), 'wall') as Node<'vec3'>);
  const floorMat = stone('#d2bf9e', p.x, p.z, p.y, floorJoint(p.x, p.z));
  floorMat.normalNode = reliefNormal(filteredNoise(p.mul(150)).mul(0.00016), planeBump((u, v) => pores(u, v, p.y).add(floorJoint(u, v)).mul(-0.002), 'floor') as Node<'vec3'>);
  const pedMat = stone('#dccaa9', p.x, p.y, p.z);
  return {
    wall, floor: floorMat,
    pedestal: { geometry: new RoundedBoxGeometry(PEDESTAL.side, PEDESTAL.height, PEDESTAL.side, 4, 0.01), material: pedMat },
    tint: [[wall, '#d8c6a6'], [floorMat, '#d2bf9e'], [pedMat, '#dccaa9']],
  };
}

/**
 * Eau noire en miroir : ondes concentriques qui partent du pied de l'objet et s'amortissent (animées), risée fine qui
 * dérive. Mur d'ardoise sombre et lueur chaude basse. Surface diélectrique sur fond sombre,
 * IOR 1,333 ; approximation opaque d'une eau profonde, sans transmission volumique.
 */
function water({ socleTop }: DecorContext): DecorParts {
  const wall = new MeshStandardNodeMaterial({ color: '#1b2226', roughness: 0.9, metalness: 0 });
  wall.colorNode = materialColor.mul(mx_fractal_noise_float(vec3(p.x.mul(1.5), p.y.mul(1.5), 0.2), 4, 2, 0.5).mul(0.15).add(1));
  wall.normalNode = reliefNormal(filteredNoise(p.mul(vec3(28, 110, 28))).mul(0.0005));
  const band = smoothstep(0.9, 0.0, abs(p.y.sub(socleTop + 0.35))).mul(smoothstep(2.4, 0.0, abs(p.x)));
  const glow = color('#8a6a40').mul(band.mul(band).mul(0.9));
  // Surface d'eau opaque sur un fond sombre : Fresnel diélectrique (IOR de l'eau), pas de faux métal.
  const floorMat = new MeshPhysicalNodeMaterial({ color: '#09161c', roughness: 0.055, metalness: 0, ior: 1.333,
    clearcoat: 0, envMapIntensity: 0.8 });
  floorMat.normalNode = planeBump((u, v) => {
    const r = length(vec2(u, v));
    const rings = sin(r.mul(30).sub(time.mul(1.8))).mul(smoothstep(2.5, 0.0, r)).mul(smoothstep(0.12, 0.25, r)).mul(0.002);
    const wind = mx_fractal_noise_float(vec3(u.mul(3), v.mul(3).add(time.mul(0.08)), time.mul(0.05)), 3, 2, 0.5).mul(0.0015);
    return rings.add(wind);
  }, 'floor');
  return { wall, floor: floorMat, emissive: glow, tint: [[wall, '#1b2226']] };
}

/**
 * Interprétation du décor de Robert Leitl (Hexagonal Bokeh Blur) : nappes sombres argentées et points froids.
 * Les hexagones sont des taches procédurales du décor, pas un flou appliqué à l'objet ou une nouvelle passe DoF.
 * Trois échelles donnent des grains nets et des halos défocalisés ; aucun asset ni texture supplémentaire.
 */
function hexagonalBokeh(_ctx: DecorContext): DecorParts {
  const settings: BokehSettings = { ...BOKEH_DEFAULTS };
  const density = uniform(settings.density), brightness = uniform(settings.brightness);
  const grainScale = uniform(settings.size);
  const grainBlur = uniform(settings.blur);
  // Vraie nappe vallonnée : sommets déplacés, silhouettes, occultations et normales géométriques.
  // Le plan est tourné de -π/2 puis translaté par createDecorSet : y local devient -z monde.
  const terrain = new PlaneGeometry(24, 24, 240, 240);
  const positions = terrain.getAttribute('position') as Float32BufferAttribute;
  const normals = terrain.getAttribute('normal') as Float32BufferAttribute;
  // Pas de DynamicDrawUsage (three renverrait les deux attributs à chaque rendu de scène) : `deform` pose needsUpdate.
  // Pré-calcul spatial : aucune trigonométrie par sommet pendant l'animation.
  const envelope = new Float32Array(positions.count), base = new Float32Array(positions.count);
  const phaseSin = new Float32Array(positions.count * 3), phaseCos = new Float32Array(positions.count * 3);
  const envelopeX = new Float32Array(positions.count), envelopeZ = new Float32Array(positions.count);
  const baseX = new Float32Array(positions.count), baseZ = new Float32Array(positions.count), phaseX = new Float32Array(positions.count);
  for (let i = 0; i < positions.count; i++) {
    const x = positions.getX(i), z = WALL_Z + 5 - positions.getY(i);
    const r = Math.hypot(x, z);
    const t = Math.min(1, Math.max(0, (r - 0.48) / 1.2));
    const apron = t * t * (3 - 2 * t);
    const phases = [1.8 * z + 0.8 * Math.sin(1.25 * x), 2.5 * x - 1.15 * z + 0.6, 3.8 * z + 1.7 * x + 0.9];
    for (let k = 0; k < 3; k++) {
      phaseSin[i * 3 + k] = Math.sin(phases[k]!);
      phaseCos[i * 3 + k] = Math.cos(phases[k]!);
    }
    // Les coteaux montent progressivement derrière et sur les côtés, sans jonction mur/sol.
    const rear = 0.14 * Math.max(0, -z - 0.65) ** 2;
    const banks = 0.065 * Math.max(0, Math.abs(x) - 1.1) ** 2;
    // L'avant reste bas : les vues rasantes de la chorégraphie ne traversent pas une colline.
    const frontT = Math.min(1, Math.max(0, (z - 0.1) / 1.6));
    const foreground = 1 - 0.94 * frontT * frontT * (3 - 2 * frontT);
    envelope[i] = apron * foreground;
    base[i] = 0.28 + rear + banks;
    const apronSlope = 6 * t * (1 - t) / (1.2 * Math.max(r, 1e-6));
    envelopeX[i] = apronSlope * x * foreground;
    envelopeZ[i] = apronSlope * z * foreground - apron * 0.94 * 6 * frontT * (1 - frontT) / 1.6;
    baseX[i] = 0.13 * Math.max(0, Math.abs(x) - 1.1) * Math.sign(x);
    baseZ[i] = -0.28 * Math.max(0, -z - 0.65);
    phaseX[i] = Math.cos(1.25 * x); // dérivée de 0,8 sin(1,25 x)
  }
  let elapsed = 0;
  const deform = (): void => {
    // Périodes de 39, 57 et 30 s : trois houles lentes croisées, sans translation de la nappe.
    const a = elapsed * -0.16, b = elapsed * 0.11, c = elapsed * -0.21;
    const sa = Math.sin(a), ca = Math.cos(a), sb = Math.sin(b), cb = Math.cos(b), sc = Math.sin(c), cc = Math.cos(c);
    for (let i = 0; i < positions.count; i++) {
      const j = i * 3;
      const swell = 0.30 * (phaseSin[j]! * ca + phaseCos[j]! * sa)
        + 0.19 * (phaseSin[j + 1]! * cb + phaseCos[j + 1]! * sb)
        + 0.09 * (phaseSin[j + 2]! * cc + phaseCos[j + 2]! * sc);
      const h = base[i]! + swell * settings.amplitude, e = envelope[i]!;
      positions.array[j + 2] = e * h;
      const da = settings.amplitude * 0.30 * (phaseCos[j]! * ca - phaseSin[j]! * sa);
      const db = settings.amplitude * 0.19 * (phaseCos[j + 1]! * cb - phaseSin[j + 1]! * sb);
      const dc = settings.amplitude * 0.09 * (phaseCos[j + 2]! * cc - phaseSin[j + 2]! * sc);
      const dx = envelopeX[i]! * h + e * (baseX[i]! + da * phaseX[i]! + db * 2.5 + dc * 1.7);
      const dz = envelopeZ[i]! * h + e * (baseZ[i]! + da * 1.8 - db * 1.15 + dc * 3.8);
      // Normale analytique exacte de la hauteur ; y local = -z monde.
      const invLength = 1 / Math.sqrt(dx * dx + dz * dz + 1);
      normals.array[j] = -dx * invLength;
      normals.array[j + 1] = dz * invLength;
      normals.array[j + 2] = invLength;
    }
    positions.needsUpdate = true;
    normals.needsUpdate = true;
  };
  deform();
  terrain.computeBoundingBox();
  terrain.computeBoundingSphere();
  // Couvre aussi l'amplitude maximale, sans recalculer les bornes pendant un glissement.
  const waveMargin = 0.58 * (1 + BOKEH_MAX.amplitude);
  terrain.boundingBox!.min.z -= waveMargin;
  terrain.boundingBox!.max.z += waveMargin;
  terrain.boundingSphere!.radius += waveMargin;
  const lights = (u: F, v: F, scale: number, seed: number, radius: number, softness: number): F => {
    // x/z restent attachés aux sommets : les grains montent avec le relief sans dérive latérale.
    const q = vec2(u, v).mul(scale);
    const cell = floor(q).toVar(), f = fract(q).sub(0.5);
    const hash = (offset: number): F => fract(sin(dot(cell, vec2(127.1, 311.7)).add(seed + offset)).mul(43758.5453));
    const random = hash(0).toVar();
    const jitter = vec2(hash(7), hash(13)).sub(0.5).mul(0.62);
    // Petites facettes irrégulières, tantôt rondes, tantôt allongées.
    const h = abs(f.sub(jitter)).mul(vec2(random.mul(0.8).add(0.65), 1));
    // Intersection de trois paires de demi-plans : véritable silhouette à six côtés.
    const hex = max(h.x.mul(0.8660254).add(h.y.mul(0.5)), h.y).toVar();
    // Rayon uniquement : même sélection de grains, mêmes centres, même radiance.
    const size = hash(23).mul(0.65).add(0.35).mul(radius).mul(grainScale).toVar();
    // Filtrage de la taille en pixels avant fract : évite le scintillement des points subpixel.
    // Le flou élargit la transition autour du même rayon, sans déplacer les facettes.
    // À zéro, seul l'antialiasing nécessaire aux grains subpixel est conservé.
    const aa = max(length(fwidth(q)).mul(0.55), grainScale.mul(softness).mul(grainBlur.pow(2))).toVar();
    const disk = smoothstep(size.add(aa), max(0, size.sub(aa)), hex);
    const coverage = min(1, size.div(max(size, aa)).pow(2));
    const facet = smoothstep(0.7, 0.0, hex.div(size)).mul(0.65).add(0.35);
    const facing = dot(normalView, vec3(0.32, 0.62, 0.71)).mul(12);
    const glint = sin(time.mul(0.65).add(random.mul(70)).add(facing)).mul(0.5).add(0.5).pow(8);
    // Seuil seulement : changer la densité conserve la taille et l'ancrage des grains existants.
    // L'epsilon évite des bornes identiques à densité nulle ; aucun grain ne passe alors.
    const populated = smoothstep(density.mul(-0.09).add(1), density.mul(-0.025).add(1.000001), random);
    return disk.mul(coverage).mul(facet).mul(populated).mul(glint.mul(1.6).add(0.35));
  };
  const dust = (u: F, v: F): F => lights(u, v, 26, 2.1, 0.065, 0.008).mul(14)
    .add(lights(u, v, 14, 9.3, 0.055, 0.009).mul(8))
    .add(lights(u, v, 8, 17.8, 0.095, 0.025).mul(0.6));
  const wall = new MeshStandardNodeMaterial({ color: '#020607', roughness: 1 });
  const floorMat = new MeshPhysicalNodeMaterial({
    color: '#10191a', metalness: 0.12, roughness: 0.48, clearcoat: 0,
    specularIntensity: 0.12, envMapIntensity: 0.07,
  });
  // La normale interpolée du maillage reste intacte : le relief n'est plus simulé par un bump de plan.
  floorMat.colorNode = materialColor.mul(mx_noise_float(p.mul(1.3)).mul(0.12).add(0.88));
  floorMat.roughnessNode = filteredNoise(p.mul(24)).mul(0.035).add(0.48);
  const distanceVeil = smoothstep(4.5, 0.4, p.y).mul(0.8).add(0.2);
  const floorGlow = materialColor.mul(0.25).add(color('#f1f8f6')).mul(dust(p.x, p.z).mul(distanceVeil).mul(brightness));
  return {
    wall, hideWall: true, floor: floorMat, floorGeometry: terrain, floorEmissive: floorGlow,
    update(dt) {
      if (!Number.isFinite(dt) || dt <= 0 || settings.speed === 0) return;
      elapsed += dt * settings.speed;
      deform();
    },
    bokeh: {
      get: () => ({ ...settings }),
      set(next) {
        const previousAmplitude = settings.amplitude;
        for (const key of Object.keys(BOKEH_DEFAULTS) as (keyof BokehSettings)[]) {
          const value = next[key];
          if (typeof value === 'number' && Number.isFinite(value)) settings[key] = Math.max(BOKEH_MIN[key], Math.min(BOKEH_MAX[key], value));
        }
        density.value = settings.density;
        grainScale.value = settings.size;
        grainBlur.value = settings.blur;
        brightness.value = settings.brightness;
        if (settings.amplitude !== previousAmplitude) deform();
      },
    },
    tint: [[floorMat, '#10191a']],
  };
}

/**
 * Pétale d'arum (spathe) : nappe en entonnoir, serrée en bas, ouverte et penchée en arrière à droite en haut, pointe
 * fine, lèvre qui se retourne vers l'extérieur sur les bords. Face concave vers la caméra, derrière l'objet (sans le
 * toucher : bords à ~0,38 de l'axe). Paramètres : s ∈ [0, 1] du pied à la pointe, t ∈ [-1, 1] d'un bord à l'autre.
 */
function spatheGeometry(socleTop: number): BufferGeometry {
  const NS = 140, NT = 90, H = 1.15;
  const pos: number[] = [], uvs: number[] = [], idx: number[] = [];
  for (let i = 0; i <= NS; i++) {
    const s = i / NS;
    const half = (0.1 + 0.45 * Math.sqrt(s)) * Math.pow(Math.max(0, 1 - s * s * s), 0.7);
    const R = 0.05 + 0.45 * s;
    const xc = -0.03 + 0.22 * s * s, zc = -0.4 - 0.25 * s * s;
    for (let j = 0; j <= NT; j++) {
      const t = (j / NT) * 2 - 1;
      const lip = Math.max(0, Math.abs(t) - 0.6) ** 2 * 4 * (0.3 + s);
      const phi = (t * half) / R - Math.sign(t) * lip;
      pos.push(xc + R * Math.sin(phi), socleTop - 0.01 + s * H, zc + R * (1 - Math.cos(phi)));
      uvs.push(j / NT, s);
    }
  }
  for (let i = 0; i < NS; i++) for (let j = 0; j < NT; j++) {
    const a = i * (NT + 1) + j, b = a + NT + 1;
    idx.push(a, a + 1, b, a + 1, b + 1, b);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/**
 * Pétale sculpté : arum blanc crème (gorge plus chaude en bas, nervures longitudinales très fines, lustre de pétale)
 * au liseré d'or métallique, derrière l'objet, sur le fond de « nuit » (fumée, poussière d'or). Blanc cassé et creux
 * assombri (occlusion du fond de l'entonnoir) : en blanc pur, uniformément éclairé, il paraissait plat.
 */
function petal(ctx: DecorContext): DecorParts {
  const mat = new MeshPhysicalNodeMaterial({
    color: '#e6ded0', roughness: 0.55, metalness: 0, sheen: 0.5, sheenColor: '#ffffff', sheenRoughness: 0.5, side: DoubleSide,
  });
  const st = uv();
  const rim = smoothstep(0.04, 0.025, min(st.x, st.x.oneMinus()));
  const veins = n01(sin(st.x.mul(140))).mul(0.06).add(0.94);
  const across = abs(st.x.sub(0.5)).mul(2);
  const hollow = smoothstep(0.7, 0.0, across).mul(smoothstep(0.7, 0.0, st.y)).mul(0.45);
  const cream = mix(color('#d8c49a'), materialColor, smoothstep(0.0, 0.5, st.y)).mul(hollow.oneMinus());
  mat.colorNode = mix(cream.mul(veins), color('#e3b45a'), rim);
  mat.metalnessNode = rim;

  mat.roughnessNode = mix(0.45, 0.18, rim);
  const tissue = filteredNoise(vec3(st.x.mul(600), st.y.mul(85), 2.3));
  mat.normalNode = reliefNormal(sin(st.x.mul(140)).mul(0.00012).add(tissue.mul(0.00006)).mul(rim.oneMinus()));
  mat.sheenNode = materialColor.mul(0.16).mul(rim.oneMinus());
  mat.emissiveNode = ctx.receiver();
  const spathe = new Mesh(spatheGeometry(ctx.socleTop), mat);
  spathe.name = 'petale';
  spathe.castShadow = true; spathe.receiveShadow = true;
  return { ...night(ctx), extras: [spathe], tint: [[mat, '#e6ded0']] };
}

/**
 * Atelier sous les toits (décor d'essai des rayons de lumière) : enduit sombre taloché, plancher de chêne patiné,
 * billot de bois. Sombre à dessein : les faisceaux et la poussière n'existent que par contraste.
 */
function workshop(): DecorParts {
  const wall = new MeshStandardNodeMaterial({ color: '#5b5248', roughness: 0.95, metalness: 0 });
  const blotch = smoothstep(-0.8, 0.8, mx_fractal_noise_float(p.mul(0.8).add(2.1), 4, 2, 0.5));
  const plaster = filteredNoise(p.mul(160));
  wall.colorNode = materialColor.mul(blotch.mul(0.35).add(0.8)).mul(plaster.mul(0.05).add(1));
  const trowel = (u: F, v: F): F => mx_fractal_noise_float(vec3(u.mul(4), v.mul(4), 1.3), 3, 2, 0.5).mul(0.008);
  wall.normalNode = reliefNormal(plaster.mul(0.0003), planeBump(trowel, 'wall') as Node<'vec3'>);
  /** Bois : lames de `w` unités le long de v, ton propre à chaque lame, fil étiré le long de la lame, joints sombres. */
  const wood = (hex: string, u: F, v: F, w: number): MeshStandardNodeMaterial => {
    const m = new MeshStandardNodeMaterial({ color: hex, roughness: 0.7, metalness: 0 });
    const k = floor(u.div(w)), fu = fract(u.div(w));
    const tone = fract(sin(k.mul(91.7)).mul(43758.5));
    const fibre = mx_fractal_noise_float(vec3(u.mul(38), v.mul(1.2).add(k.mul(7.3)), k), 3, 2, 0.55);
    const seam = smoothstep(0.012, 0.004, min(fu, fu.oneMinus()).mul(w));
    m.colorNode = mix(mix(materialColor.mul(0.72), materialColor.mul(1.12), tone).mul(fibre.mul(0.22).add(1)), color('#1a120b'), seam);
    m.roughnessNode = mix(0.62, 0.85, fibre.mul(0.5).add(0.5)).add(seam.mul(0.1));
    m.normalNode = reliefNormal(fibre.mul(0.0004).sub(seam.mul(0.002)));
    return m;
  };
  const floorMat = wood('#7a5a3c', p.x, p.z, 0.6);
  const pedMat = wood('#6b4c32', p.x, p.y, 0.14);
  return {
    wall, floor: floorMat,
    pedestal: { geometry: new RoundedBoxGeometry(PEDESTAL.side, PEDESTAL.height, PEDESTAL.side, 4, 0.012), material: pedMat },
    tint: [[wall, '#5b5248'], [floorMat, '#7a5a3c'], [pedMat, '#6b4c32']],
  };
}

/** Mur, sol et piédestal du décor `id` (autre que « studio ») ; `receiver()` donne un nœud de caustiques neuf par matériau récepteur. */
export function createDecorSet(id: Exclude<DecorId, 'studio'>, socleTop: number, receiver: () => Node): DecorSet {
  const ctx: DecorContext = { socleTop, receiver };
  const parts: DecorParts = {
    or: gold, chaux: lime, metal: brushedMetal, velours: velvet, marbre: marble, feuille: goldLeaf, nuit: night,
    soie: satin, satinrose: satinRose, soiefluide: fluidSilk, travertin: travertine, eau: water, salle: goldHall, petale: petal, bokeh: hexagonalBokeh,
    atelier: workshop, floral: floatingFloral, damier: checkeredCloth,
  }[id](ctx);
  const group = new Group();
  group.name = `decor-${id}`;
  const floorY = parts.pedestal ? socleTop - PEDESTAL.height : socleTop - PEDESTAL_GAP;

  parts.wall.emissiveNode = parts.emissive ? (receiver() as Node<'vec3'>).add(parts.emissive as Node<'vec3'>) : receiver();
  const wall = new Mesh(parts.wallGeometry ?? new PlaneGeometry(14, 7), parts.wall);
  wall.name = `mur-${id}`;
  wall.position.set(0, floorY + 3.5, WALL_Z);
  wall.receiveShadow = true;
  // Fond drapé du satin rose : ses plis s'ombrent et son pied porte ombre sur le sol.
  if (id === 'satinrose') wall.castShadow = true;
  wall.visible = !parts.hideWall;
  group.add(wall);

  parts.floor.emissiveNode = parts.floorEmissive ? (receiver() as Node<'vec3'>).add(parts.floorEmissive) : receiver();
  const floorMesh = new Mesh(parts.floorGeometry ?? new PlaneGeometry(14, 10), parts.floor);
  floorMesh.name = `sol-${id}`;
  floorMesh.rotation.x = -Math.PI / 2;
  floorMesh.position.set(0, floorY, WALL_Z + 5);
  floorMesh.receiveShadow = true;
  // Le drapé continu projette ses propres ombres dans les plis et sur sa retombée.
  if (id === 'soie' || id === 'satinrose') floorMesh.castShadow = true;
  group.add(floorMesh);

  // Piédestal : dessus au niveau du socle, abaissé de PEDESTAL_GAP.
  let pedestal: Mesh | null = null;
  if (parts.pedestal) {
    pedestal = new Mesh(parts.pedestal.geometry, parts.pedestal.material);
    pedestal.name = 'piedestal';
    pedestal.position.set(0, socleTop - PEDESTAL_GAP - PEDESTAL.height / 2, 0);
    pedestal.rotation.y = 0.12;
    pedestal.castShadow = true; pedestal.receiveShadow = true;
    group.add(pedestal);
  }

  const extras = parts.extras ?? [];
  for (const m of extras) group.add(m);
  const lights = parts.lights ?? [];
  for (const l of lights) group.add(l);
  // Décor fixe : reflets à l'infini, sans correction de parallaxe (parallaxEnv.ts).
  excludeFromParallax(group);

  const tint = parts.tint ?? [];
  const primary = tint[0] ? new Color(tint[0][1]) : null;
  const envDefault = decorDef(id).environment ?? '#808080';
  /** Luminance relative (linéaire) : les matières secondaires gardent leur clarté par rapport à la principale. */
  const lum = (c: Color): number => Math.max(1e-4, 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b);
  return {
    group, wall, floor: floorMesh, pedestal, update: parts.update, clothCorners: parts.clothCorners, bokeh: parts.bokeh, hallWater: parts.hallWater,
    textile: collectTextileControls([parts.wall, parts.floor]),
    defaultColor: tint[0] ? tint[0][1] : null,
    setColor(hex) {
      if (!primary || !hex) {
        for (const [m, d] of tint) m.color.set(d);
        return envDefault;
      }
      const chosen = new Color(hex);
      for (const [m, d] of tint) m.color.copy(chosen).multiplyScalar(lum(new Color(d)) / lum(primary));
      return '#' + chosen.clone().multiplyScalar(lum(new Color(envDefault)) / lum(primary)).getHexString();
    },
    dispose() {
      for (const m of [wall, floorMesh, pedestal, ...extras]) {
        if (!m) continue;
        m.geometry.dispose();
        for (const mat of new Set([m.material].flat())) (mat as Material).dispose();
      }
      for (const l of lights) (l as Object3D & { dispose?: () => void }).dispose?.();
    },
  };
}
