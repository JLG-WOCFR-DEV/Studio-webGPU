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
//   soiefluide  soie fine et fluide : plis nombreux et coulants, lustre doux, reflets changeants (deux tons selon l'angle)
//   travertin  dalles de travertin (strates, vacuoles en creux, joints), socle du même travertin
//   eau      eau noire en miroir, ondes concentriques animées autour de l'objet, mur d'ardoise et sa lueur basse, sans socle
//   petale   grand pétale d'arum sculpté derrière l'objet (liseré d'or), fond de « nuit », sans socle
//   bokeh    ondes d'obsidienne, reflets argentés et poussière lumineuse hexagonale en dérive lente
//   vent     boiserie dorée, voilages de mousseline et rubans de satin soulevés par un ventilateur (windCloth.ts),
//            piédestal de laiton, sol laqué noir miroir
//
// Le mur et le sol reçoivent les caustiques (émissif `receiverNode()` du CausticsManager) et les ombres. Les caustiques
// suivent le diffus direct : les murs gardent une part diélectrique (or, métal brossé, feuille d'or), sans quoi elles
// s'éteindraient. Le mur est à 0,75 m de l'axe : dans la carte des caustiques (±2,6 m) et assez près pour qu'un soleil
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
  MeshStandardNodeMaterial, PlaneGeometry, type Node,
} from 'three/webgpu';
import {
  abs, cameraViewMatrix, color, dot, floor, fract, length, materialColor, max, min, mix, mx_fractal_noise_float, mx_noise_float,
  normalView, positionView, positionWorld, pow, sin, smoothstep, time, uv, vec2, vec3, vec4,
} from 'three/tsl';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { createWindCloth, type WindControls } from './windCloth.js';

export type DecorId = 'studio' | 'or' | 'chaux' | 'metal' | 'velours' | 'marbre' | 'feuille' | 'nuit' | 'soie' | 'soiefluide' | 'travertin'
  | 'eau' | 'petale' | 'bokeh' | 'vent';

/** Soleil d'un décor (degrés ; azimut atan2(x, z) de la direction vers le soleil). */
export interface DecorSun { readonly az: number; readonly el: number; readonly intensity: number }
export interface DecorDef {
  readonly id: DecorId;
  readonly label: string;
  /** Soleil du décor ; absent : celui des réglages (studio). */
  readonly sun?: DecorSun;
  /** Couleur de l'environnement (reflets) : le cyclorama est caché, sa couleur ne sert plus qu'à l'environnement PMREM. */
  readonly environment?: string;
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
  { id: 'soiefluide', label: 'Soie fluide', sun: { az: -42, el: 26, intensity: 1.5 }, environment: '#a8928a' },
  { id: 'travertin', label: 'Travertin', sun: { az: -50, el: 20, intensity: 1.7 }, environment: '#b09a7a' },
  { id: 'eau', label: 'Eau, miroir', sun: { az: -30, el: 16, intensity: 1.4 }, environment: '#6a5236' },
  { id: 'petale', label: 'Pétale sculpté', sun: { az: -40, el: 22, intensity: 1.5 }, environment: '#2a1d10' },
  { id: 'bokeh', label: 'Bokeh, ondes d’argent', sun: { az: -32, el: 24, intensity: 1.2 }, environment: '#526b70' },
  { id: 'vent', label: 'Soie au vent', sun: { az: -40, el: 22, intensity: 1.6 }, environment: '#6e5634' },
];
export const decorDef = (id: DecorId): DecorDef => DECORS.find((d) => d.id === id)!;

/** Piédestal (côté, hauteur), distance du mur à l'axe. */
const PEDESTAL = { side: 0.56, height: 0.30 }, WALL_Z = -0.75;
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
  /** Décor animé (tissus au vent) : un pas simulé, puis, avant chaque frame rendue, l'état de la frame (vélocités). */
  update?(dt: number): void;
  beforeRender?(): void;
  /** Ventilateur du décor « vent » ; null ailleurs. */
  readonly wind: WindControls | null;
  dispose(): void;
}

/** Ce que chaque décor fournit ; géométries du mur et du sol : plans par défaut. */
interface DecorParts {
  wall: MeshStandardNodeMaterial;
  floor: MeshStandardNodeMaterial;
  wallGeometry?: BufferGeometry;
  floorGeometry?: BufferGeometry;
  pedestal?: { geometry: BufferGeometry; material: Material };
  /** Émissif du mur ajouté aux caustiques (fumée de « nuit »). */
  emissive?: Node;
  /** Lueurs du sol, ajoutées à ses caustiques. */
  floorEmissive?: Node<'vec3'>;
  /** Autres pièces du décor (pétale), ajoutées telles quelles au groupe. */
  extras?: Mesh[];
  /** Matières teintables : la première est la principale (couleur choisie) ; couleur d'origine de chacune. */
  tint?: [Material & { color: Color }, string][];
  /** Pièces animées (voir DecorSet.update). */
  update?: (dt: number) => void;
  beforeRender?: () => void;
  wind?: WindControls;
}

/** Ce que les décors reçoivent : dessus du socle et nœud de caustiques neuf par matériau récepteur. */
interface DecorContext { socleTop: number; receiver: () => Node }

type F = Node<'float'>;
const p = positionWorld;
/** Bruit de [-1, 1] vers [0, 1]. */
const n01 = (x: F): F => x.mul(0.5).add(0.5);

/**
 * Relief d'un plan du décor : normale (repère vue) d'une hauteur h(u, v) en unités, par différences finies dans le
 * repère monde. Mur : u = x, v = y, normale +z ; sol : u = x, v = z, normale +y.
 */
function planeBump(h: (u: F, v: F) => F, plane: 'wall' | 'floor'): Node {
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
  return new MeshPhysicalNodeMaterial({ color: '#0b0b0c', roughness: 0.4, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.03, envMapIntensity: MIRROR_ENV });
}

// ------------------------------------------------------------------------------------------------ décors

/** Mur d'or brossé : coups de brosse horizontaux (bruit étiré en x), marbrures larges, voile plus clair au centre. */
function gold(): DecorParts {
  const wall = new MeshStandardNodeMaterial({ color: '#c9973f', roughness: 0.5, metalness: 0.2 });
  const strokes = n01(mx_noise_float(vec3(p.x.mul(0.9), p.y.mul(16), p.z)));
  const mottle = n01(mx_noise_float(vec3(p.x.mul(1.4).add(p.y.mul(0.6)), p.y.mul(1.8), 3.1)));
  const streak = smoothstep(0.35, 0.95, strokes).mul(0.55).add(mottle.mul(0.45));
  const glow = smoothstep(2.2, 0.0, abs(p.x).add(abs(p.y.sub(0.6)).mul(0.8)));
  wall.colorNode = mix(materialColor.mul(0.55), materialColor.mul(1.15), streak).mul(glow.mul(0.35).add(0.75));
  wall.roughnessNode = mix(0.62, 0.38, streak);
  // Sol : table sombre, brun chaud, satinée. Piédestal : bloc d'or poli aux arêtes adoucies.
  const floorMat = new MeshStandardNodeMaterial({ color: '#3d2c1b', roughness: 0.45, metalness: 0 });
  const pedMat = new MeshPhysicalNodeMaterial({ color: '#d9a24a', metalness: 1, roughness: 0.22, clearcoat: 0.5, clearcoatRoughness: 0.1 });
  return {
    wall, floor: floorMat,
    pedestal: { geometry: new RoundedBoxGeometry(PEDESTAL.side, PEDESTAL.height, PEDESTAL.side, 4, 0.008), material: pedMat },
    tint: [[wall, '#c9973f']],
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
    const grain = mx_noise_float(p.mul(90)).mul(0.025);
    m.colorNode = mix(materialColor.mul(0.72), materialColor.mul(light), tone).add(grain);
    m.roughnessNode = mix(0.97, 0.86, tone);
    return m;
  };
  const trowel = (u: F, v: F): F => mx_fractal_noise_float(vec3(u.mul(5), v.mul(5), 0.7), 3, 2, 0.5).mul(0.006);
  const wall = limeMaterial('#d9cbb4', 1.06);
  wall.normalNode = planeBump(trowel, 'wall');
  const floorMat = limeMaterial('#cbbba1', 1.02);
  floorMat.normalNode = planeBump(trowel, 'floor');
  const pedMat = limeMaterial('#e4d8c4', 1.04);
  return {
    wall, floor: floorMat,
    pedestal: { geometry: new RoundedBoxGeometry(PEDESTAL.side, PEDESTAL.height, PEDESTAL.side, 6, 0.03), material: pedMat },
    tint: [[wall, '#d9cbb4'], [floorMat, '#cbbba1'], [pedMat, '#e4d8c4']],
  };
}

/**
 * Acier champagne brossé : rayures fines horizontales et bandes plus larges (couleur et rugosité), reflets étirés en
 * travers des rayures (anisotropie, tangentes du plan). Métal à 85 % : la part diffuse garde ombre et caustiques.
 */
function brushedMetal(): DecorParts {
  const brushed = (m: MeshPhysicalNodeMaterial): MeshPhysicalNodeMaterial => {
    const fine = n01(mx_noise_float(vec3(p.x.add(p.z).mul(0.8), p.y.mul(260), 0.5)));
    const band = n01(mx_noise_float(vec3(p.x.add(p.z).mul(0.35), p.y.mul(24), 2.5)));
    const b = fine.mul(0.6).add(band.mul(0.4));
    m.colorNode = mix(materialColor.mul(0.78), materialColor.mul(1.05), b);
    m.roughnessNode = mix(0.36, 0.22, b);
    return m;
  };
  const wall = brushed(new MeshPhysicalNodeMaterial({ color: '#c3bcb0', metalness: 0.85, roughness: 0.3, anisotropy: 0.75, anisotropyRotation: Math.PI / 2 }));
  const wallGeometry = new PlaneGeometry(14, 7);
  wallGeometry.computeTangents();
  const pedMat = brushed(new MeshPhysicalNodeMaterial({ color: '#b9b2a6', metalness: 0.9, roughness: 0.28 }));
  return {
    wall, wallGeometry, floor: blackLacquer(),
    pedestal: { geometry: new RoundedBoxGeometry(PEDESTAL.side, PEDESTAL.height, PEDESTAL.side, 4, 0.006), material: pedMat },
    tint: [[wall, '#c3bcb0'], [pedMat, '#b9b2a6']],
  };
}

/** Plis d'une draperie (amplitude en unités selon x), plus profonds vers le bas. */
function drapeGeometry(): BufferGeometry {
  const g = new PlaneGeometry(14, 7, 900, 12);
  const pos = g.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i);
    const fold = 0.06 * Math.sin(x * 7.0 + 0.6) + 0.03 * Math.sin(x * 13.1 + 1.9 + y * 0.3) + 0.012 * Math.sin(x * 23.7 + 0.4 - y * 0.5);
    pos.setZ(i, fold * (1.05 - 0.1 * y / 3.5));
  }
  g.computeVertexNormals();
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
 * (en partie diffus : en métal pur, il ne reflétait que l'environnement bleu nuit et paraissait noir).
 */
function velvet(): DecorParts {
  const velvetMaterial = (sheen: number): MeshPhysicalNodeMaterial => {
    const m = new MeshPhysicalNodeMaterial({ color: '#101c48', roughness: 0.9, metalness: 0, sheen: 1, sheenRoughness: 0.45 });
    const crush = n01(mx_fractal_noise_float(p.mul(3), 3, 2, 0.5));
    m.colorNode = materialColor.mul(crush.mul(0.5).add(0.75));
    // Lustre : la couleur du velours éclaircie (#101c48 → ≈ #7088dc), pour suivre la couleur choisie.
    m.sheenNode = min(materialColor.mul(10).add(0.04), vec3(1)).mul(crush.mul(0.8).add(0.6)).mul(sheen);
    return m;
  };
  const pedMat = new MeshPhysicalNodeMaterial({ color: '#d8b060', metalness: 0.65, roughness: 0.3, clearcoat: 0.4, clearcoatRoughness: 0.08 });
  const wall = velvetMaterial(1), floorMat = velvetMaterial(0.35);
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
    m.colorNode = mix(mix(materialColor, color('#2e2d2b'), haze.mul(0.45)), color('#e6dfd2'), veins);
    return m;
  };
  // Mur adouci (rugosité 0,6) : plus lisse, le noir renvoyait une boîte à lumière en tache blanche dure.
  const wall = marbleMaterial(new MeshPhysicalNodeMaterial({ color: '#0d0d0f', roughness: 0.6, metalness: 0 }), 0);
  const floorMat = marbleMaterial(new MeshPhysicalNodeMaterial({ color: '#0d0d0f', roughness: 0.15, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.02, envMapIntensity: MIRROR_ENV }), 11.3);
  return { wall, floor: floorMat, tint: [[wall, '#0d0d0f'], [floorMat, '#0d0d0f']] };
}

/**
 * Feuille d'or (dorure à la main) : carreaux de ~10 cm décalés d'une rangée à l'autre, quasi plans mais chacun
 * légèrement incliné (le reflet change d'un carreau à l'autre, comme sur une vraie dorure) et de sa teinte, bords qui se
 * chevauchent (liseré plus sombre), plis fins et nets (crêtes d'un bruit, pas des bosses : un relief en bosses faisait
 * de l'or martelé), craquelures éparses où paraît l'assiette brune. Sol laqué noir miroir, sans socle.
 */
function goldLeaf(): DecorParts {
  const wall = new MeshPhysicalNodeMaterial({ color: '#e2b45a', metalness: 0.8, roughness: 0.3 });
  const S = 0.42;
  /** Carreau (indices) et position dans le carreau [0, 1)² au point (u, v) du mur. */
  const tile = (u: F, v: F) => {
    const t = vec2(u.div(S).add(floor(v.div(S)).mul(0.37)), v.div(S));
    return { cell: floor(t), f: fract(t) };
  };
  // Plis : crêtes très fines et clairsemées, par plages (sans masque, ils couvraient tout en labyrinthe).
  const crease = (u: F, v: F): F => abs(mx_noise_float(vec3(u.mul(9), v.mul(9), 3))).oneMinus().pow(12)
    .mul(smoothstep(0.1, 0.6, mx_noise_float(vec3(u.mul(1.2), v.mul(1.2), 4.4))));
  const { cell, f } = tile(p.x, p.y);
  const tone = n01(mx_noise_float(vec3(cell.mul(1.37).add(0.5), 1.3)));
  const mottle = n01(mx_fractal_noise_float(vec3(p.x.mul(1.5), p.y.mul(1.5), 6.2), 3, 2, 0.5));
  const edge = min(min(f.x, f.y), min(f.x.oneMinus(), f.y.oneMinus()));
  const seam = smoothstep(0.02, 0.0, edge);
  const folds = crease(p.x, p.y);
  const crackLine = smoothstep(0.025, 0.0, abs(mx_noise_float(vec3(p.x.mul(6), p.y.mul(6), 8.1).add(mx_noise_float(p.mul(14)).mul(0.3)))));
  const crack = crackLine.mul(smoothstep(0.15, 0.5, mx_noise_float(vec3(p.x.mul(1.5), p.y.mul(1.5), 2.2))));
  // Feuille : de la couleur du matériau assombrie (#e2b45a → ≈ #a87a2c) à éclaircie (≈ #f2d27f), pour suivre la teinte.
  const leaf = mix(materialColor.mul(0.62), min(materialColor.mul(1.22), vec3(1)), tone.mul(0.7).add(mottle.mul(0.3)))
    .mul(seam.mul(-0.3).add(1)).mul(folds.mul(-0.12).add(1));
  wall.colorNode = mix(leaf, color('#3a2610'), crack);
  wall.metalnessNode = mix(0.8, 0.0, crack);
  wall.roughnessNode = mix(0.14, 0.26, tone).add(folds.mul(0.15)).add(crack.mul(0.4));
  // Relief : pente propre au carreau (jusqu'à ~5°) et plis.
  wall.normalNode = planeBump((u, v) => {
    const { cell: c, f: g } = tile(u, v);
    const tilt = vec2(mx_noise_float(vec3(c.mul(1.37).add(0.5), 2.1)), mx_noise_float(vec3(c.mul(1.37).add(0.5), 3.9))).mul(0.08 * S);
    return g.sub(0.5).dot(tilt).add(crease(u, v).mul(0.0005));
  }, 'wall');
  return { wall, floor: blackLacquer(), tint: [[wall, '#e2b45a']] };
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
  // Sol : paillettes en partie diffuses (en métal pur, elles ne renvoyaient que l'environnement sombre), nappes de
  // poussière plus denses autour de l'objet.
  const floorMat = new MeshStandardNodeMaterial({ color: '#070605', roughness: 0.7, metalness: 0 });
  const density = smoothstep(0.3, 0.75, n01(mx_fractal_noise_float(vec3(p.x.mul(1.2), p.z.mul(1.2), 0.9), 3, 2, 0.5)))
    .mul(smoothstep(2.5, 0.2, length(vec2(p.x, p.z))));
  const sparkle = smoothstep(0.42, 0.55, mx_noise_float(p.mul(300))).mul(density);
  floorMat.colorNode = mix(materialColor.add(color('#3a260f').mul(density.mul(0.8))), color('#e8b85a'), sparkle);
  floorMat.metalnessNode = sparkle.mul(0.5);
  floorMat.roughnessNode = mix(0.7, 0.25, sparkle);
  return { wall, floor: floorMat, emissive: smoke };
}

/** |x| arrondi : creux de pli en courbe douce (rayon `k`) au lieu d'un angle vif. */
const softAbs = (x: number, k: number): number => Math.sqrt(x * x + k * k) - k;

/**
 * Plis d'un satin drapé : obliques (le tissu tombe en biais), amplitude modulée le long du pli, plis secondaires
 * croisés. Crêtes et creux arrondis (|sin| adouci) : un satin épais se plie en courbes souples ; en |sin| franc, avec un
 * frisson fin par-dessus, les creux faisaient des cassures nettes et le tissu paraissait raide et froissé. Tangentes
 * calculées : les reflets s'étirent le long des fils (anisotropie).
 */
function silkDrapeGeometry(): BufferGeometry {
  const g = new PlaneGeometry(14, 7, 560, 280);
  const pos = g.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i);
    const d1 = 0.9 * x + 0.45 * y, d2 = 0.75 * x - 0.6 * y;
    const fold = 0.13 * softAbs(Math.sin(2.0 * d1 + 0.9 * Math.sin(1.1 * y + 0.5)), 0.35) * (0.6 + 0.4 * Math.sin(0.7 * x + 1.3))
      + 0.05 * softAbs(Math.sin(3.8 * d2 + 1.1), 0.4);
    pos.setZ(i, fold);
  }
  g.computeVertexNormals();
  g.computeTangents();
  return g;
}

/** Satin tombé au sol : plis lâches et ronds, à plat sous l'objet (rayon 0,3) pour qu'il y repose. */
function silkFloorGeometry(): BufferGeometry {
  const g = new PlaneGeometry(14, 10, 420, 300);
  const pos = g.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = WALL_Z + 5 - y;   // y local → z monde (plan tourné de -90° en x)
    const r = Math.hypot(x, z), flat = Math.min(1, Math.max(0, (r - 0.3) / 0.4));
    const fold = 0.07 * softAbs(Math.sin(1.6 * x + 0.9 * z + 0.4), 0.35) + 0.03 * softAbs(Math.sin(3.2 * x - 1.5 * z + 1.2), 0.4);
    pos.setZ(i, fold * flat * flat);
  }
  g.computeVertexNormals();
  g.computeTangents();
  return g;
}

/**
 * Satin champagne, doux : lustre large et velouté (rugosité 0,24, lustre aux incidences rasantes plus étalé) plutôt
 * que des reflets de miroir (0,16 : tissu dur, presque plastique), reflets étirés le long des fils, moiré très léger
 * du tissage. Drapé au mur et au sol, l'objet posé sur le tissu.
 */
function satin(): DecorParts {
  const satinMaterial = (): MeshPhysicalNodeMaterial => {
    const m = new MeshPhysicalNodeMaterial({
      color: '#c9ab7c', roughness: 0.24, metalness: 0, sheen: 0.9, sheenColor: '#fff1dc', sheenRoughness: 0.42, anisotropy: 0.5,
    });
    m.colorNode = materialColor.mul(n01(mx_noise_float(vec3(p.x.mul(2), p.y.mul(30), p.z.mul(30)))).mul(0.05).add(0.975));
    // Lustre : la couleur du tissu éclaircie vers le crème (suit la couleur choisie ; fixe, il blanchissait le tissu teint).
    m.sheenNode = mix(materialColor, vec3(1, 0.95, 0.86), 0.55);
    return m;
  };
  const wall = satinMaterial(), floorMat = satinMaterial();
  return {
    wall, wallGeometry: silkDrapeGeometry(), floor: floorMat, floorGeometry: silkFloorGeometry(),
    tint: [[wall, '#c9ab7c'], [floorMat, '#c9ab7c']],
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
  const silkMaterial = (): MeshPhysicalNodeMaterial => {
    const m = new MeshPhysicalNodeMaterial({
      color: '#e3cfc6', roughness: 0.34, metalness: 0, sheen: 1, sheenColor: '#fff6ee', sheenRoughness: 0.35, anisotropy: 0.3,
    });
    const grazing = pow(dot(normalView, positionView.normalize().negate()).abs().oneMinus(), 2);
    const shot = min(materialColor.mul(vec3(1.12, 1.02, 0.9)).add(vec3(0.05, 0.03, 0.0)), vec3(1));
    m.colorNode = mix(materialColor, shot, grazing.mul(0.7)).mul(n01(mx_noise_float(vec3(p.x.mul(40), p.y.mul(3), p.z.mul(40)))).mul(0.04).add(0.98));
    // Lustre : la couleur de la soie éclaircie (suit la couleur choisie ; blanc fixe, le sol vu en rasant blanchissait).
    m.sheenNode = mix(materialColor, vec3(1), 0.4);
    return m;
  };
  const wall = silkMaterial(), floorMat = silkMaterial();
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
  wall.normalNode = planeBump((u, v) => pores(u, v, p.z).add(wallJoint(u, v)).mul(-0.002), 'wall');
  const floorMat = stone('#d2bf9e', p.x, p.z, p.y, floorJoint(p.x, p.z));
  floorMat.normalNode = planeBump((u, v) => pores(u, v, p.y).add(floorJoint(u, v)).mul(-0.002), 'floor');
  const pedMat = stone('#dccaa9', p.x, p.y, p.z);
  return {
    wall, floor: floorMat,
    pedestal: { geometry: new RoundedBoxGeometry(PEDESTAL.side, PEDESTAL.height, PEDESTAL.side, 4, 0.01), material: pedMat },
    tint: [[wall, '#d8c6a6'], [floorMat, '#d2bf9e'], [pedMat, '#dccaa9']],
  };
}

/**
 * Eau noire en miroir : ondes concentriques qui partent du pied de l'objet et s'amortissent (animées), risée fine qui
 * dérive. Mur d'ardoise sombre et lueur chaude basse, que l'eau reflète. L'eau est un miroir métallique sombre : en
 * diélectrique verni, elle ne renvoyait que l'environnement sombre (le SSR des vernis ne pèse que coatReflect) et les
 * ondes restaient invisibles ; en métal, le SSR la reflète pleinement et le Fresnel monte en rasant.
 */
function water({ socleTop }: DecorContext): DecorParts {
  const wall = new MeshStandardNodeMaterial({ color: '#1b2226', roughness: 0.9, metalness: 0 });
  wall.colorNode = materialColor.mul(mx_fractal_noise_float(vec3(p.x.mul(1.5), p.y.mul(1.5), 0.2), 4, 2, 0.5).mul(0.15).add(1));
  const band = smoothstep(0.9, 0.0, abs(p.y.sub(socleTop + 0.35))).mul(smoothstep(2.4, 0.0, abs(p.x)));
  const glow = color('#8a6a40').mul(band.mul(band).mul(0.9));
  const floorMat = new MeshPhysicalNodeMaterial({ color: '#5d666c', roughness: 0.03, metalness: 1 });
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
function hexagonalBokeh({ socleTop }: DecorContext): DecorParts {
  const wave = (u: F, v: F): F => {
    const phase = v.mul(5.8).add(sin(u.mul(2.3).add(time.mul(0.13))).mul(1.2)).sub(time.mul(0.16));
    return sin(phase).mul(0.045).add(sin(v.mul(11).sub(u.mul(2.8)).add(time.mul(0.11))).mul(0.012));
  };
  const lights = (u: F, v: F, scale: number, seed: number, radius: number, softness: number): F => {
    const q = vec2(u, v).mul(scale).add(vec2(time.mul(0.015), time.mul(-0.009)));
    const cell = floor(q), f = fract(q).sub(0.5);
    const random = n01(mx_noise_float(vec3(cell, seed)));
    const jitter = vec2(mx_noise_float(vec3(cell, seed + 7)), mx_noise_float(vec3(cell, seed + 13))).mul(0.2);
    const h = abs(f.sub(jitter));
    // Intersection de trois paires de demi-plans : véritable silhouette à six côtés.
    const hex = max(h.x.mul(0.8660254).add(h.y.mul(0.5)), h.y);
    const size = random.mul(0.5).add(0.5).mul(radius);
    const disk = smoothstep(size.add(softness), size.sub(softness), hex);
    const rim = smoothstep(size.mul(0.6), size, hex).mul(0.35).add(0.65);
    const flicker = sin(time.mul(0.4).add(random.mul(40))).mul(0.15).add(0.85);
    return disk.mul(rim).mul(smoothstep(0.52, 0.74, random)).mul(flicker);
  };
  const dust = (u: F, v: F): F => lights(u, v, 16, 2.1, 0.045, 0.018).mul(2.8)
    .add(lights(u, v, 4.8, 9.3, 0.13, 0.035).mul(0.45))
    .add(lights(u, v, 2.2, 17.8, 0.22, 0.065).mul(0.14));
  const wall = new MeshPhysicalNodeMaterial({ color: '#17272a', metalness: 0.65, roughness: 0.28, envMapIntensity: 0.45 });
  const v = p.y.sub(socleTop);
  const ridge = sin(v.mul(5.8).add(sin(p.x.mul(2.3).add(time.mul(0.13))).mul(1.2)).sub(time.mul(0.16)));
  const lowGlow = smoothstep(2.6, 0.1, v);
  wall.colorNode = materialColor.mul(mix(0.35, 1.4, n01(ridge)));
  wall.normalNode = planeBump(wave, 'wall');
  // Crêtes lumineuses étroites dans une brume bleu argent, plus sombre en haut du cadre.
  const ribbon = smoothstep(0.76, 1, ridge).pow(3).mul(lowGlow).mul(0.24);
  const tintLight = materialColor.mul(3).add(color('#bddfe2'));
  const wallGlow = tintLight.mul(dust(p.x, v).mul(lowGlow.mul(0.75).add(0.25)).add(ribbon));
  const floorMat = new MeshPhysicalNodeMaterial({
    color: '#33474a', metalness: 0.8, roughness: 0.16, clearcoat: 0.6, clearcoatRoughness: 0.09, envMapIntensity: 0.65,
  });
  // Ondes amorties au pied : contact stable et lisible pour tous les objets du studio.
  floorMat.normalNode = planeBump((u, w) => wave(u, w).mul(smoothstep(0.18, 0.65, length(vec2(u, w)))), 'floor');
  const floorGlow = materialColor.mul(2).add(color('#bddfe2')).mul(dust(p.x, p.z).mul(0.55));
  return {
    wall, floor: floorMat, emissive: wallGlow, floorEmissive: floorGlow,
    tint: [[wall, '#17272a'], [floorMat, '#33474a']],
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
  mat.metalnessNode = rim.mul(0.6);   // en métal pur, le liseré ne reflétait que le fond noir

  mat.roughnessNode = mix(0.45, 0.18, rim);
  mat.emissiveNode = ctx.receiver();
  const spathe = new Mesh(spatheGeometry(ctx.socleTop), mat);
  spathe.name = 'petale';
  spathe.castShadow = true; spathe.receiveShadow = true;
  return { ...night(ctx), extras: [spathe], tint: [[mat, '#e6ded0']] };
}

/**
 * Soie au vent : boiserie dorée (grands panneaux encadrés de moulures en or, soubassement, cimaise), voilages de
 * mousseline et rubans de satin noués au piédestal de laiton, soulevés par le ventilateur (windCloth.ts), sol laqué noir
 * miroir (avec coatSSR, il reflète l'objet et les rubans). Couleur réglable : celle de la mousseline, le satin suit.
 */
function windSilk({ socleTop }: DecorContext): DecorParts {
  const floorY = socleTop - PEDESTAL.height;
  const wall = new MeshPhysicalNodeMaterial({ color: '#8a7150', roughness: 0.62, metalness: 0 });
  /** Moulures : distance (m) au cadre le plus proche ; panneaux de 1,5 m centrés sur l'axe. */
  const frames = (u: F, v: F): F => {
    const x = abs(fract(u.div(1.5).add(0.5)).sub(0.5)).mul(1.5);
    const y = v.sub(floorY);
    const rect = (cy: number, hh: number): F => abs(max(x.sub(0.56), abs(y.sub(cy)).sub(hh)));
    const rail = abs(y.sub(0.86));
    return min(min(rect(2.55, 1.5), rect(0.47, 0.27)), rail);
  };
  const bead = (u: F, v: F): F => smoothstep(0.028, 0.004, frames(u, v));
  const b = bead(p.x, p.y);
  const patina = n01(mx_fractal_noise_float(vec3(p.x.mul(1.2), p.y.mul(1.2), 0.6), 3, 2, 0.5));
  wall.colorNode = mix(materialColor.mul(patina.mul(0.2).add(0.9)), color('#e0b25c'), b);
  wall.metalnessNode = mix(0.0, 0.85, b);
  wall.roughnessNode = mix(0.62, 0.3, b);
  wall.normalNode = planeBump((u, v) => bead(u, v).mul(0.004), 'wall');
  const pedMat = new MeshPhysicalNodeMaterial({ color: '#d8b060', metalness: 0.65, roughness: 0.3, clearcoat: 0.4, clearcoatRoughness: 0.08 });
  const cloth = createWindCloth({ socleTop, floorY, radius: 0.26, wallZ: WALL_Z });
  for (const m of cloth.meshes) m.receiveShadow = true;
  return {
    wall, floor: blackLacquer(),
    pedestal: { geometry: new CylinderGeometry(0.26, 0.26, PEDESTAL.height, 128), material: pedMat },
    extras: cloth.meshes, tint: cloth.tint,
    update: cloth.update, beforeRender: cloth.beforeRender, wind: cloth.controls,
  };
}

/** Mur, sol et piédestal du décor `id` (autre que « studio ») ; `receiver()` donne un nœud de caustiques neuf par matériau récepteur. */
export function createDecorSet(id: Exclude<DecorId, 'studio'>, socleTop: number, receiver: () => Node): DecorSet {
  const ctx: DecorContext = { socleTop, receiver };
  const parts: DecorParts = {
    or: gold, chaux: lime, metal: brushedMetal, velours: velvet, marbre: marble, feuille: goldLeaf, nuit: night,
    soie: satin, soiefluide: fluidSilk, travertin: travertine, eau: water, petale: petal, bokeh: hexagonalBokeh, vent: windSilk,
  }[id](ctx);
  const group = new Group();
  group.name = `decor-${id}`;
  const floorY = parts.pedestal ? socleTop - PEDESTAL.height : socleTop - PEDESTAL_GAP;

  parts.wall.emissiveNode = parts.emissive ? (receiver() as Node<'vec3'>).add(parts.emissive as Node<'vec3'>) : receiver();
  const wall = new Mesh(parts.wallGeometry ?? new PlaneGeometry(14, 7), parts.wall);
  wall.name = `mur-${id}`;
  wall.position.set(0, floorY + 3.5, WALL_Z);
  wall.receiveShadow = true;
  group.add(wall);

  parts.floor.emissiveNode = parts.floorEmissive ? (receiver() as Node<'vec3'>).add(parts.floorEmissive) : receiver();
  const floorMesh = new Mesh(parts.floorGeometry ?? new PlaneGeometry(14, 10), parts.floor);
  floorMesh.name = `sol-${id}`;
  floorMesh.rotation.x = -Math.PI / 2;
  floorMesh.position.set(0, floorY, WALL_Z + 5);
  floorMesh.receiveShadow = true;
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

  const tint = parts.tint ?? [];
  const primary = tint[0] ? new Color(tint[0][1]) : null;
  const envDefault = decorDef(id).environment ?? '#808080';
  /** Luminance relative (linéaire) : les matières secondaires gardent leur clarté par rapport à la principale. */
  const lum = (c: Color): number => Math.max(1e-4, 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b);
  return {
    group, wall, floor: floorMesh, pedestal,
    defaultColor: tint[0] ? tint[0][1] : null,
    ...(parts.update ? { update: parts.update } : {}),
    ...(parts.beforeRender ? { beforeRender: parts.beforeRender } : {}),
    wind: parts.wind ?? null,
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
      for (const m of [wall, floorMesh, pedestal, ...extras]) { if (!m) continue; m.geometry.dispose(); (m.material as Material).dispose(); }
    },
  };
}
