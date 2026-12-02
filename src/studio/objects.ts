import { Cake, CAKE_OBJECTS, type CakeId } from './cakes.js';
// Objets du lab dans le studio : le verre de la scène est l'objet au lieu de la bouteille (décor, lumières, givre,
// caustiques et pipeline d'image inchangés ; capsule, liquide, bulles, étiquette et débouchage absents).
// Tailles : à l'échelle de la bouteille du studio (1 unité de haut), posés sur le socle (sauf le nœud, qui flotte comme
// dans le lab). La surface mouillée (givre, gouttes) exige des UV : le dragon, qui n'en a pas, reçoit une projection
// cylindrique autour de Y (u = angle, v = hauteur).
//
// Bières (catégorie « Bières ») : verre tulipe à pied de la gamme modélisée dans Blender (tools/copa-cola-blender.py,
// profil TULIP, bières BEERS), refait ici en volume plein comme la bouteille : le moteur voit le contenu d'un verre par
// le milieu composite (C10, liquide, mousse et air selon la hauteur), pas par des maillages imbriqués. Pied et jambe
// sous le fond du liquide (`liquidBottom`) : verre plein (milieu « air » à l'ior du verre).
//
// Parfums (catégorie « Parfums ») : flacon taillé « For Her » de tools/parfum-blender.py (src/studio/perfume.ts), volume
// plein lui aussi ; son haut fumé est la bande de « mousse » du milieu, sombre et sans lueur, et son capot doré un
// maillage opaque à part (`cap`). Le flacon Lady Million (src/studio/lady.ts) fait exception : sa cavité et
// son jus sont des maillages vus seulement dans les captures, réfractés par les facettes (`interior`).
//
// Loupe (catégorie « Objets du lab ») : lentille biconvexe en verre (le verre de la scène), monture et manche opaques (le
// capot). Elle n'est pas posée : elle se tourne vers le soleil et se place pour que son foyer tombe sur le socle (`aim`),
// où elle concentre le soleil en un point (démonstration des caustiques).
//
// Lampe à pétrole (catégorie « Objets du lab ») : le verre de lampe est le verre de la scène, le laiton est le capot ;
// flamme, lumière et fumée simulée dans src/studio/oilLamp.ts et smoke.ts.
//
// Prisme (catégorie « Objets du lab ») : prisme équilatéral en verre (le verre de la scène) sur une table ronde (le capot),
// traversé par le faisceau d'une lampe sur pied qui s'ouvre en spectre sur le socle (src/studio/prismBeam.ts).
import { BufferAttribute, BufferGeometry, Color, LatheGeometry, SphereGeometry, TorusKnotGeometry, Vector2, type MeshPhysicalNodeMaterial } from 'three/webgpu';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { LiquidType } from './liquidType.js';
import { Inflatable } from './inflatable.js';
import { createBarGlass, type BarContents, type BarGlassId } from './barware.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { loadDragon, DRAGON_CREDIT } from '../lab/dragon.js';
import { createCan, createIceTray, type Can, type CanFinish, type IceTray } from './can.js';
import type { PlateId } from './plates.js';
import {
  PERFUME_BODY_HEIGHT, PERFUME_BOWL, PERFUME_JUICE_BOTTOM, PERFUME_SMOKE_FROM, engraveBrand, perfumeBodyGeometry, perfumeCapGeometry,
  perfumeJewelsGeometry,
} from './perfume.js';
import { engraveLadyTable, ladyButtonGeometry, ladyCapParts, ladyGlassGeometry, ladyInterior, type LadyInterior } from './lady.js';
import { EYEWEAR, createEyewear, prepareEyewearMarks, type EyewearId } from './eyewear.js';
import { FRUIT_OBJECTS, createFruitScene, type FruitScene, type StudioFruitId } from './fruits.js';
import { PRISM, PrismBeam, prismGeometry, prismRiserGeometry } from './prismBeam.js';
import { OilLamp, brassGeometry, chimneyGeometry, galleryGeometry, wickGeometry, wickKnobGeometry } from './oilLamp.js';

export type StudioBeerId = 'biere-blonde' | 'biere-blanche' | 'biere-ambree' | 'biere-rousse' | 'biere-brune';
export type StudioCanId = 'canette-glacons' | 'canette' | 'canette-alu' | 'canette-alu-glacons';
export type StudioPerfumeId = 'parfum-for-her' | 'parfum-for-her-edp' | 'parfum-for-her-diamonds';
export type StudioLadyId = 'lady-million' | 'lady-million-royal';
export type StudioObjectId = 'typographie' | 'dragon' | 'boule' | 'cube' | 'noeud' | 'loupe' | 'prisme' | 'lampe-petrole' | 'ballon' | StudioBeerId | BarGlassId | StudioCanId | StudioPerfumeId | StudioLadyId | EyewearId | StudioFruitId | CakeId;
export type StudioCategory = 'objets' | 'bieres' | 'bar' | 'canettes' | 'parfums' | 'lunettes' | 'fruits' | 'gateaux';

/** Objets proposés, par catégorie, dans l'ordre des menus. */
export const STUDIO_OBJECTS: readonly { id: StudioObjectId; label: string; category: StudioCategory }[] = [
  ...EYEWEAR.map(({id,label}) => ({id,label,category:'lunettes' as const})),
  ...CAKE_OBJECTS.map(({ id, label }) => ({ id, label, category: 'gateaux' as const })),
  ...FRUIT_OBJECTS.map(({ id, label }) => ({ id, label, category: 'fruits' as const })),
  { id: 'dragon', label: 'Dragon', category: 'objets' }, { id: 'boule', label: 'Boule', category: 'objets' },
  { id: 'cube', label: 'Cube', category: 'objets' }, { id: 'noeud', label: 'Nœud', category: 'objets' },
  { id: 'loupe', label: 'Loupe', category: 'objets' },
  { id: 'prisme', label: 'Prisme', category: 'objets' },
  { id: 'lampe-petrole', label: 'Lampe à pétrole', category: 'objets' },
  { id: 'ballon', label: 'Ballon gonflable', category: 'objets' },
  { id: 'typographie', label: 'Typographie liquide', category: 'objets' },
  { id: 'biere-blonde', label: 'Blonde', category: 'bieres' }, { id: 'biere-blanche', label: 'Blanche', category: 'bieres' },
  { id: 'biere-ambree', label: 'Ambrée', category: 'bieres' }, { id: 'biere-rousse', label: 'Rousse', category: 'bieres' },
  { id: 'biere-brune', label: 'Brune', category: 'bieres' },
  { id: 'whisky', label: 'Whisky sur glace', category: 'bar' },
  { id: 'martini', label: 'Martini à l’olive', category: 'bar' },
  { id: 'coupe-cocktail', label: 'Cosmopolitan en coupe', category: 'bar' },
  { id: 'pina-colada', label: 'Piña colada', category: 'bar' },
  { id: 'mojito', label: 'Mojito', category: 'bar' },
  { id: 'canette-glacons', label: 'Imprimée, bac à glaçons', category: 'canettes' },
  { id: 'canette', label: 'Imprimée', category: 'canettes' },
  { id: 'canette-alu', label: 'Aluminium brut', category: 'canettes' },
  { id: 'canette-alu-glacons', label: 'Aluminium brut, bac à glaçons', category: 'canettes' },
  { id: 'parfum-for-her-edp', label: 'Million Gold · Eau de Parfum', category: 'parfums' },
  { id: 'parfum-for-her', label: 'Million Gold · Parfum', category: 'parfums' },
  { id: 'parfum-for-her-diamonds', label: 'Million Gold · Pure Diamonds', category: 'parfums' },
  { id: 'lady-million', label: 'Lady Million · Eau de Parfum', category: 'parfums' },
  { id: 'lady-million-royal', label: 'Lady Million · Royal', category: 'parfums' },
];

/**
 * Canette (src/studio/can.ts) : corps et languette en métal, qui portent la surface mouillée ; bac et glaçons en option.
 * Les glaçons sont le verre de la scène (ior de la glace) ; sans bac, le verre est caché.
 */
export interface StudioCan {
  readonly can: Can;
  readonly finish: CanFinish;
  readonly tray: IceTray | null;
}

/** Contenu d'un verre (milieu composite) : hauteurs en unités de scène au-dessus de la base de l'objet. */
export interface StudioMedium {
  /** Haut de la mousse (surface du milieu), fond du liquide, épaisseur de la mousse. */
  fill: number;
  bottom: number;
  foamThickness: number;
  /** Couleur (linéaire) atteinte après `liquidDistance` (unités) dans la bière. */
  liquid: Color;
  liquidDistance: number;
  foamColor: Color;
  foamDensity: number;
  /** Diffusion dans la bière (σs, C17) : lueur du rétroéclairage dans le liquide (1), trouble de la blanche (6). */
  scatter: number;
  /** Lueur ambiante et diffusion (σs) de la mousse ; absentes : celles de la boisson « bière ». */
  foamAmbient?: number;
  foamScatter?: number;
  /** Fond du liquide en cuvette : remontée par unité² de distance à l'axe (unités⁻¹) ; absent : fond plat. */
  bottomCurve?: number;
  /** Col de mousse en 3D posé sur le buvant (foamHead.ts) : rayon intérieur du buvant, sa hauteur, hauteur du dôme. */
  head?: { radius: number; y: number; dome: number };
  /**
   * Bulles de CO₂ dans le liquide (bière) : profil extérieur du verre (r, y en unités, du pied au buvant), d'où leur
   * rayon intérieur. Elles naissent au fond du liquide et crèvent sous la mousse. Absent : liquide plat (parfums).
   */
  bubbles?: { profile: readonly { x: number; y: number }[] };
}

/** Pièce opaque posée sur l'objet (capot d'un flacon), dans le repère de l'objet. */
export interface StudioCap {
  readonly transmission?: number;
  readonly name?: string;
  readonly parts?: readonly StudioCap[];
  readonly geometry: BufferGeometry;
  readonly color: string;
  readonly metalness: number;
  readonly roughness: number;
  /** Gravure de la marque (flacon) : greffe le masque sur le matériau du capot, renvoie le changement de texte. */
  readonly engrave?: (mat: MeshPhysicalNodeMaterial) => { setText(text: string): void };
  /** Marque gravée par défaut. */
  readonly brand?: string;
}

/**
 * Objet orienté par le soleil (loupe) : l'axe Y local pointe vers le soleil, l'axe X local (le manche) est
 * perpendiculaire, incliné vers le socle sans le toucher. Le centre est à `focal` du point `focus` du socle, en amont
 * du soleil : le foyer tombe sur le socle quelle que soit la direction du soleil.
 */
export interface StudioAim {
  /** Distance focale (unités de scène), du centre de la lentille au foyer. */
  readonly focal: number;
  /** Foyer sur le socle (x, z). */
  readonly focus: readonly [number, number];
  /** Rayon hors tout de la lentille et de sa monture, longueur du manche depuis l'axe (garde au socle). */
  readonly radius: number;
  readonly reach: number;
}

export interface StudioObject {
  readonly barContents?: BarContents;
  readonly inflatable?: Inflatable;
  readonly lettering?: LiquidType;
  /** Prisme : faisceau de la lampe et spectre, tracés sur le verre de la scène. */
  readonly prism?: PrismBeam;
  /** Lampe à pétrole : flamme, sa lumière et la fumée simulée (le verre de la scène est le verre de lampe). */
  readonly lamp?: OilLamp;
  readonly eyewear?: { readonly bronze: boolean; readonly lens?: 'blue' | 'bronze' | 'lava' };
  /** Fruits (diffusion sous la surface) : le verre de la scène est caché, `geometry` n'est qu'un repère. */
  readonly fruit?: FruitScene;
  readonly cake?: Cake;
  /** Intérieur d'un flacon (Lady Million) : cavité, jus et pompe, vus à travers le verre. */
  readonly interior?: LadyInterior;
  readonly id: StudioObjectId;
  /** Géométrie avec UV (surface mouillée). */
  readonly geometry: BufferGeometry;
  /** Hauteur du repère de l'objet au-dessus du socle, et rotation autour de Y (rad). */
  readonly y: number;
  readonly rotationY: number;
  /** UV périodiques en u (couture) : surface mouillée continue à travers la couture. */
  readonly wrapU: boolean;
  /** Mention obligatoire (licence du modèle), affichée par la page. */
  readonly credit: string | null;
  /** Contenu (bières) ; absent : verre plein. */
  readonly medium?: StudioMedium;
  /** Rayon du balancement de la chorégraphie (défaut 2,6). */
  readonly orbit?: number;
  /** Canette (catégorie « Canettes ») : `geometry` est alors son corps, `y` la hauteur de sa base. */
  readonly can?: StudioCan;
  /** Couleur du fond (cyclorama) propre à l'objet ; absente : celle de la page. */
  readonly background?: string;
  /** Capot opaque (parfums), monture et manche (loupe). */
  readonly cap?: StudioCap;
  /** Strass serties sur le chaînon (parfum « Pure Diamonds »), dans le repère de l'objet. */
  readonly jewels?: BufferGeometry;
  /**
   * Cadre des caustiques serré sur l'objet : demi-taille de la zone vue depuis le soleil et hauteur de son centre
   * au-dessus de la base (unités). Absent : cadre du studio (±2,6 autour de y = 0,5), fait pour la bouteille d'une unité.
   * La grille de rayons et la carte E couvrent ce cadre : sur un petit objet, le cadre du studio laisse une vingtaine de
   * rayons sur sa largeur, et l'ombre claire du verre devient un escalier. Vu du soleil, l'ombre et les caustiques
   * tombent près de l'objet (à la déviation par réfraction près) : un cadre à peine plus grand que lui suffit.
   */
  readonly caustics?: { readonly extent: number; readonly centerY: number; readonly grid?: number };
  /** Pose suivant le soleil (loupe) ; absente : posé sur le socle, en `y` et `rotationY`. */
  readonly aim?: StudioAim;
  /** Hauteur pour la chorégraphie (cible à 0,45 × hauteur) ; absente : haut de la géométrie et du capot. */
  readonly height?: number;
  /**
   * Plaque du socle quand l'adresse n'en donne pas (absente : laque noire). Loupe : laque blanche, la laque noire absorbe
   * presque toute la lumière et sa tache focale n'y est qu'un point.
   */
  readonly plate?: PlateId;
}

/** Échelle du studio : 1 unité = 25 cm (bouteille de `createBottle({ scale: 4 })`). */
const SCALE = 4;

/** Profil extérieur du verre tulipe (r, z en mètres, du centre du pied au buvant) : TULIP de tools/copa-cola-blender.py. */
const TULIP: readonly [number, number][] = [
  [0.0, 0.0022], [0.0200, 0.0012], [0.0345, 0.0002], [0.0368, 0.0], [0.0376, 0.0010], [0.0368, 0.0022],
  [0.0300, 0.0036], [0.0200, 0.0052], [0.0110, 0.0072], [0.0064, 0.0125], [0.0049, 0.0195],
  [0.0045, 0.0260], [0.0046, 0.0320], [0.0052, 0.0370], [0.0064, 0.0408], [0.0084, 0.0438],
  [0.0125, 0.0466], [0.0195, 0.0502], [0.0272, 0.0562], [0.0350, 0.0650], [0.0410, 0.0750],
  [0.0438, 0.0850], [0.0441, 0.0950], [0.0429, 0.1070], [0.0409, 0.1200], [0.0389, 0.1350],
  [0.0371, 0.1530], [0.0358, 0.1700], [0.0351, 0.1815],
  [0.0349, 0.1840], [0.0345, 0.1850], [0.0337, 0.1851],
];
/** Hauteurs du script Blender (m) : buvant, fond intérieur du bol (bas de la bière), col de mousse de 2,4 cm. */
const RIM = 0.1851, BEER_BOTTOM = 0.0532, HEAD = 0.024, FOAM_TOP = RIM - 0.0015;

/**
 * Volume plein du verre tulipe : profil de Catmull-Rom par les points de TULIP, fermé au buvant par un disque (la
 * surface de la mousse), rééchantillonné à longueur d'arc constante (uv.y = abscisse normalisée, comme bottle.ts).
 */
function tulipGeometry(): BufferGeometry {
  const pts = [...TULIP, [0.0, RIM] as [number, number]].map(([r, z]) => new Vector2(r * SCALE, z * SCALE));
  const dense: Vector2[] = [];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)]!, p1 = pts[i]!, p2 = pts[i + 1]!, p3 = pts[Math.min(pts.length - 1, i + 2)]!;
    for (let k = 0; k < 16; k++) {
      const t = k / 16, t2 = t * t, t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number): number =>
        0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      dense.push(new Vector2(Math.max(0, f(p0.x, p1.x, p2.x, p3.x)), f(p0.y, p1.y, p2.y, p3.y)));
    }
  }
  dense.push(pts[pts.length - 1]!.clone());
  // Longueur d'arc constante : 320 points.
  const acc = [0];
  for (let i = 1; i < dense.length; i++) acc.push(acc[i - 1]! + dense[i]!.distanceTo(dense[i - 1]!));
  const total = acc[acc.length - 1]!, out: Vector2[] = [];
  for (let j = 0, i = 1; j < 320; j++) {
    const s = (total * j) / 319;
    while (i < dense.length - 1 && acc[i]! < s) i++;
    const t = (s - acc[i - 1]!) / Math.max(1e-9, acc[i]! - acc[i - 1]!);
    out.push(dense[i - 1]!.clone().lerp(dense[i]!, Math.min(1, Math.max(0, t))));
  }
  out[0]!.x = 0; out[out.length - 1]!.x = 0;
  return new LatheGeometry(out, 160);
}

/**
 * Bières : couleur après 5 cm de bière (unités de scène : 0,2), d'après l'absorption du script Blender
 * (σ = densité × (1 − couleur) par mètre) : exp(−σ × 0,05). Mousses : couleurs du script.
 */
const lin = (r: number, g: number, b: number): Color => new Color().setRGB(r, g, b);
const BEERS: Record<StudioBeerId, { liquid: Color; foam: Color; scatter: number }> = {
  'biere-blonde': { liquid: lin(0.835, 0.544, 0.11), foam: lin(0.97, 0.96, 0.93), scatter: 1 },
  'biere-blanche': { liquid: lin(0.976, 0.741, 0.05), foam: lin(0.97, 0.96, 0.93), scatter: 6 },
  'biere-ambree': { liquid: lin(0.607, 0.174, 0.011), foam: lin(0.95, 0.90, 0.80), scatter: 1 },
  'biere-rousse': { liquid: lin(0.367, 0.027, 0.0133), foam: lin(0.95, 0.90, 0.80), scatter: 1 },
  'biere-brune': { liquid: lin(0.041, 0.00088, 0.00007), foam: lin(0.80, 0.64, 0.46), scatter: 1 },
};

/**
 * Parfums « Million Gold For Her » (Rabanne), même flacon taillé : couleur du jus après `distance` (unités de scène),
 * haut fumé (bande sombre du milieu, flacon « Parfum »), strass sur le maillon (édition limitée « Pure Diamonds », 2026 :
 * maillon XL serti de strass de verre). Couleurs relevées sur les photos : Eau de Parfum dorée et claire, Parfum ambré au
 * verre fumé, Pure Diamonds rose pêche.
 */
const PERFUMES: Record<StudioPerfumeId, { juice: Color; distance: number; smoke: boolean; jewels: boolean }> = {
  'parfum-for-her-edp': { juice: lin(0.80, 0.52, 0.14), distance: 0.06, smoke: false, jewels: false },
  'parfum-for-her': { juice: lin(0.59, 0.22, 0.01), distance: 0.06, smoke: true, jewels: false },
  // Pure Diamonds : rouge corail du gros plan (rose pêche plus clair dans les fins, rouge profond dans l'épaisseur).
  'parfum-for-her-diamonds': { juice: lin(0.82, 0.12, 0.07), distance: 0.05, smoke: false, jewels: true },
};

/**
 * UV cylindriques autour de Y (u = angle / 2π, v = hauteur / `height`), sur une copie sans index : un triangle à
 * cheval sur la couture garde des u voisins (les petits u passent au-delà de 1, la carte est périodique en u).
 */
function cylindricalUV(src: BufferGeometry, height: number): BufferGeometry {
  const g = src.index ? src.toNonIndexed() : src.clone();   // déjà sans index (flacon) : copie, sans l'avertissement de three
  const pos = g.attributes.position as BufferAttribute;
  const uv = new Float32Array(pos.count * 2);
  for (let t = 0; t < pos.count; t += 3) {
    const u = [0, 1, 2].map((k) => (Math.atan2(pos.getX(t + k), pos.getZ(t + k)) / (2 * Math.PI) + 1) % 1);
    const hi = Math.max(...u);
    for (let k = 0; k < 3; k++) {
      uv[2 * (t + k)] = hi - u[k]! > 0.5 ? u[k]! + 1 : u[k]!;
      uv[2 * (t + k) + 1] = pos.getY(t + k) / height;
    }
  }
  g.setAttribute('uv', new BufferAttribute(uv, 2));
  return g;
}

/**
 * Loupe de 10 cm (unités de scène) : rayon de la lentille, rayon de courbure des deux faces, épaisseur au bord, ior du
 * verre du studio (STUDIO_DEFAULTS.glass.ior). Focale ≈ 20 cm : la lentille reste à une hauteur de main du socle.
 */
const LOUPE = { a: 0.05 * SCALE, R: 0.2 * SCALE, edge: 0.003 * SCALE, ior: 1.5 };
/** Monture : rayon intérieur (elle pince le bord de la lentille), extérieur, demi-hauteur. */
const LOUPE_RIM = { inner: LOUPE.a - 0.0015 * SCALE, outer: LOUPE.a + 0.0035 * SCALE, half: LOUPE.edge / 2 + 0.0035 * SCALE };
/** Manche (r, s) en mètres, s le long du manche depuis la monture : col, virole, poignée renflée, bout arrondi. */
const LOUPE_HANDLE: readonly [number, number][] = [
  [0.0025, 0], [0.0025, 0.0075], [0.0045, 0.008], [0.0045, 0.019], [0.0038, 0.02], [0.0042, 0.03], [0.0055, 0.06],
  [0.006, 0.08], [0.0055, 0.1], [0.0045, 0.108], [0.0025, 0.1115], [0, 0.1125],
];

/** Demi-épaisseur d'une face de la lentille au rayon r (sphère de rayon R, bord à edge / 2). */
function loupeFace(r: number): number {
  const { a, R, edge } = LOUPE;
  return edge / 2 + Math.sqrt(R * R - r * r) - Math.sqrt(R * R - a * a);
}

/**
 * Distance du centre de la lentille épaisse à son foyer image (rayons paraxiaux) : focale de la lentille épaisse
 * (1/f = (n − 1)(2/R − (n − 1)t/(nR²))), moins le recul du plan principal, plus la demi-épaisseur.
 */
function loupeFocus(): number {
  const { R, ior: n } = LOUPE, t = 2 * loupeFace(0);
  const f = 1 / ((n - 1) * (2 / R - ((n - 1) * t) / (n * R * R)));
  return t / 2 + f - (f * (n - 1) * t) / (n * R);
}

/** Lentille biconvexe pleine, axe Y, centrée à l'origine (tour : de la face du bas au bord puis à la face du haut). */
function loupeLensGeometry(): BufferGeometry {
  const { a } = LOUPE, N = 48, pts: Vector2[] = [];
  for (let i = 0; i <= N; i++) { const r = (a * i) / N; pts.push(new Vector2(r, -loupeFace(r))); }
  for (let i = N; i >= 0; i--) { const r = (a * i) / N; pts.push(new Vector2(r, loupeFace(r))); }
  const g = new LatheGeometry(pts, 128);
  g.computeBoundingBox(); g.computeBoundingSphere();
  return g;
}

/** Monture (anneau à bords arrondis autour du bord de la lentille) et manche le long de +X, d'un seul tenant. */
function loupeFrameGeometry(): BufferGeometry {
  const { inner, outer, half } = LOUPE_RIM, k = 0.0012 * SCALE;
  // Rectangle (r, y) parcouru dans le sens de la lentille (normales vers l'extérieur), coins arrondis de rayon k.
  const ring: Vector2[] = [];
  const corners: [number, number, number][] = [[inner + k, -half + k, -Math.PI / 2], [outer - k, -half + k, 0], [outer - k, half - k, Math.PI / 2], [inner + k, half - k, Math.PI]];
  for (const [cx, cy, a0] of corners) for (let j = 0; j <= 4; j++) { const t = a0 - Math.PI / 2 + (j * Math.PI) / 8; ring.push(new Vector2(cx + k * Math.cos(t), cy + k * Math.sin(t))); }
  ring.push(ring[0]!.clone());
  const rim = new LatheGeometry(ring, 128);
  // Manche : tour autour de Y depuis l'intérieur de la monture, couché sur +X (rotation de −90° autour de Z).
  const handle = new LatheGeometry(LOUPE_HANDLE.map(([r, s]) => new Vector2(r * SCALE, outer - 0.001 * SCALE + s * SCALE)), 32);
  handle.rotateZ(-Math.PI / 2);
  const g = mergeGeometries([rim, handle])!;
  rim.dispose(); handle.dispose();
  return g;
}

/** Crée l'objet `id` (le dragon est chargé depuis `dragonUrl`). */
export async function createStudioObject(id: StudioObjectId, dragonUrl: string): Promise<StudioObject> {
  if (id.startsWith('gateau-')) {
    const cake = new Cake(id as CakeId);
    return { id, cake, geometry: new SphereGeometry(0.01, 6, 4), y: 0, rotationY: 0,
      wrapU: false, credit: null, orbit: 1.65, height: cake.height };
  }
  if (id.startsWith('fruit-')) {
    const fruit = await createFruitScene(id as StudioFruitId);
    return {
      id, fruit, geometry: new SphereGeometry(0.01, 6, 4), y: 0, rotationY: 0, wrapU: false, credit: null, orbit: fruit.orbit, height: fruit.height,
      background: '#2b2622', plate: 'bois',
    };
  }
  switch (id) {
    case 'whisky': case 'martini': case 'coupe-cocktail': case 'pina-colada': case 'mojito':
      return createBarGlass(id);
    case 'ballon':
      return { id, inflatable: new Inflatable(), geometry: new SphereGeometry(0.001, 4, 3),
        y: 0, rotationY: 0, height: 1.95, orbit: 4.75, wrapU: false, credit: null, background: '#505b75', plate: 'beton' };
    case 'typographie':
      return { id, lettering: new LiquidType(), geometry: new SphereGeometry(0.001, 4, 3),
        y: 0, rotationY: 0, height: 0.55, orbit: 2.45, wrapU: false, credit: null, background: '#493b43' };
    case 'maui-hookipa-ultra-g': case 'maui-puali': case 'maui-hookipa': case 'maui-mavericks':
      await prepareEyewearMarks();
      return createEyewear(id);
    case 'dragon': {
      // Longueur 1,1 : à peu près la place de la bouteille vue de face, pattes sur le socle.
      const raw = await loadDragon(dragonUrl, 1.1);
      raw.computeBoundingBox();
      const geometry = cylindricalUV(raw, raw.boundingBox!.max.y);
      geometry.computeBoundingBox(); geometry.computeBoundingSphere();
      return { id, geometry, y: 0, rotationY: 0.42, wrapU: true, credit: DRAGON_CREDIT };
    }
    case 'boule':
      return { id, geometry: new SphereGeometry(0.36, 128, 96), y: 0.36, rotationY: 0, wrapU: true, credit: null };
    case 'cube':
      return { id, geometry: new RoundedBoxGeometry(0.52, 0.52, 0.52, 8, 0.05), y: 0.26, rotationY: 0.6, wrapU: false, credit: null };
    case 'noeud':
      return { id, geometry: new TorusKnotGeometry(0.25, 0.09, 320, 48), y: 0.5, rotationY: 0.3, wrapU: true, credit: null };
    case 'loupe': {
      // Foyer sur le socle, un peu à droite et en avant du centre : avec le soleil par défaut (az −101°), la lentille est
      // à gauche et la tache à droite, toutes deux dans le champ des plans. Monture et manche en laiton nickelé.
      const reach = LOUPE_RIM.outer + LOUPE_HANDLE[LOUPE_HANDLE.length - 1]![1] * SCALE;
      return {
        id, geometry: loupeLensGeometry(), y: 0, rotationY: 0, wrapU: true, credit: null, orbit: 2.2, height: 0.75,
        cap: { geometry: loupeFrameGeometry(), color: '#d9d6cf', metalness: 1, roughness: 0.22 },
        aim: { focal: loupeFocus(), focus: [0.3, 0.25], radius: LOUPE_RIM.outer, reach }, plate: 'laque-blanche',
      };
    }
    case 'prisme':
      // Prisme de 12,5 cm de côté sur une table de 6 cm : place sous le faisceau pour la lampe, spectre sur le socle à droite.
      // Fond sombre (le faisceau se voit dans la brume), plaque de béton : assez claire pour recevoir le spectre.
      return {
        id, geometry: prismGeometry(), y: PRISM.riser, rotationY: 0, wrapU: false, credit: null, orbit: 2.3, height: 0.75,
        background: '#1b1d22', plate: 'beton', prism: new PrismBeam(),
        cap: { geometry: prismRiserGeometry(), color: '#17181b', metalness: 0.4, roughness: 0.45 },
        caustics: { extent: 1.1, centerY: 0.3, grid: 512 },
      };
    case 'lampe-petrole':
      // Lampe de 33 cm (1,32 unité) et sa fumée jusqu'à 1 unité au-dessus du verre : cadrage plus haut et plus large.
      // Fond sombre et chaud (la fumée éclairée s'y détache), plateau en bois.
      return {
        id, geometry: chimneyGeometry(), y: 0, rotationY: 0, wrapU: true, credit: null, orbit: 4.6, height: 2.6,
        background: '#26211d', plate: 'bois', lamp: new OilLamp(),
        cap: {
          geometry: brassGeometry(), color: '#d6ae6a', metalness: 1, roughness: 0.24,
          parts: [
            { name: 'galerie', geometry: galleryGeometry(), color: '#d6ae6a', metalness: 1, roughness: 0.3 },
            { name: 'molette', geometry: wickKnobGeometry(), color: '#c9a35f', metalness: 1, roughness: 0.38 },
            { name: 'mèche', geometry: wickGeometry(), color: '#17130f', metalness: 0, roughness: 0.95 },
          ],
        },
        caustics: { extent: 1.1, centerY: 0.7, grid: 512 },
      };
    case 'canette-glacons': case 'canette': case 'canette-alu': case 'canette-alu-glacons': {
      // Canette de 33 cl (11,6 cm → 0,46 unité) ; dans le bac, posée sur son fond intérieur. Fond bleu froid du bac à
      // glaçons (photo de référence), rose du studio sinon.
      const can = createCan();
      const tray = id.endsWith('glacons') ? createIceTray({ canRadius: can.radius }) : null;
      return {
        id, geometry: can.body, y: tray ? tray.floorY : 0, rotationY: 0, wrapU: true, credit: null,
        orbit: tray ? 2.0 : 1.6, can: { can, finish: id.startsWith('canette-alu') ? 'brute' : 'imprimee', tray },
        // Glaçons (seul verre de la scène) : bac d'environ 1 unité de large, tas bas ; cadre des caustiques à sa taille.
        // Sans bac, pas de verre visible : caustiques coupées (assemble.ts), cadre inutile.
        ...(tray ? { background: '#6d8ba6', caustics: { extent: 0.9, centerY: 0.1, grid: 512 } } : {}),
      };
    }
    case 'parfum-for-her': case 'parfum-for-her-edp': case 'parfum-for-her-diamonds': {
      // Flacon de 13,7 cm (0,55 unité). Jus (PERFUMES) du fond épais en cristal clair jusqu'au col ; haut fumé (Parfum) :
      // bande de « mousse » brun presque noir, sans lueur ni diffusion. Fond clair de photo produit.
      const v = PERFUMES[id];
      const geometry = cylindricalUV(perfumeBodyGeometry(SCALE), PERFUME_BODY_HEIGHT * SCALE);
      geometry.computeBoundingBox(); geometry.computeBoundingSphere();
      const H = PERFUME_BODY_HEIGHT * SCALE;
      return {
        id, geometry, y: 0, rotationY: 0.2, wrapU: true, credit: null, orbit: 1.5, background: '#d8d0c6',
        // Flacon de 0,55 unité : cadre de ±0,75 (texels 3,5 fois plus serrés que le cadre du studio) et grille de 512
        // rayons de côté (au lieu de 384) : les bords de l'ombre claire suivaient encore le pas de la grille. À 768, plus
        // d'un rayon par texel de la carte E (1024) : semis de points en bordure. Les caustiques ne sont recalculées
        // qu'au changement de soleil ou de verre, pas quand la caméra bouge.
        caustics: { extent: 0.75, centerY: 0.26, grid: 512 },
        // Or du script Blender (linéaire 1 ; 0,71 ; 0,32) en sRGB.
        cap: {
          geometry: perfumeCapGeometry(SCALE, v.jewels), color: '#ffdc9a', metalness: 1, roughness: 0.14,
          engrave: (mat) => engraveBrand(mat, SCALE), brand: 'rabanne',
        },
        ...(v.jewels ? { jewels: perfumeJewelsGeometry(SCALE) } : {}),
        medium: {
          fill: H, bottom: PERFUME_JUICE_BOTTOM * H, foamThickness: v.smoke ? (1 - PERFUME_SMOKE_FROM) * H : 0,
          liquid: v.juice, liquidDistance: v.distance * SCALE, foamColor: lin(0.03, 0.015, 0.008), foamDensity: 12,
          // Cuvette : remontée BOWL·r² en mètres → BOWL / SCALE par unité² en unités de scène.
          scatter: 0.5, foamAmbient: 0, foamScatter: 0, bottomCurve: PERFUME_BOWL / SCALE,
        },
      };
    }
    case 'lady-million': case 'lady-million-royal': {
      // Lady Million (src/studio/lady.ts), relevé sur un flacon réel : posé sur le flanc (pose dans la géométrie), capot
      // d'or champagne dont le bouton gravé est la pièce principale. Le jus vit dans `interior` : le milieu du verre garde
      // seulement son niveau (manipulation) et ne teinte plus rien (distance très longue), sinon les parois seraient
      // ambrées. Doré (Eau de Parfum) ou rubis (Royal : « motif floral rouge », d'après les revendeurs).
      const glass = ladyGlassGeometry(SCALE);
      glass.computeBoundingBox();
      const geometry = cylindricalUV(glass, glass.boundingBox!.max.y);
      geometry.computeBoundingBox(); geometry.computeBoundingSphere();
      const juice = id === 'lady-million' ? lin(0.86, 0.55, 0.07) : lin(0.75, 0.08, 0.12);
      const gold = '#edc994', interior = ladyInterior(SCALE, juice, 0.05 * SCALE);
      return {
        // Plaque gravée vers la caméra, orifice en bas, comme sur les photos.
        id, geometry, y: 0, rotationY: 0, wrapU: true, credit: null, orbit: 1.4, background: '#d8d0c6',
        caustics: { extent: 0.6, centerY: 0.16, grid: 512 },
        cap: {
          geometry: ladyButtonGeometry(SCALE), color: gold, metalness: 1, roughness: 0.17,
          engrave: (mat) => engraveLadyTable(mat, SCALE), brand: 'Lady Million', parts: ladyCapParts(SCALE, gold),
        },
        interior,
        medium: {
          fill: interior.fill, bottom: interior.floor, foamThickness: 0,
          liquid: juice, liquidDistance: 1000, foamColor: lin(0.03, 0.015, 0.008), foamDensity: 12,
          scatter: 0, foamAmbient: 0, foamScatter: 0,
        },
      };
    }
    default: {
      const b = BEERS[id as StudioBeerId];
      return {
        id, geometry: tulipGeometry(), y: 0, rotationY: 0, wrapU: true, credit: null, orbit: 2.0,
        // Verre de 0,74 unité : cadre des caustiques de ±1 centré à mi-hauteur (au lieu du ±2,6 du studio).
        caustics: { extent: 1.0, centerY: 0.37, grid: 512 },
        medium: {
          fill: FOAM_TOP * SCALE, bottom: BEER_BOTTOM * SCALE, foamThickness: HEAD * SCALE,
          liquid: b.liquid, liquidDistance: 0.05 * SCALE, foamColor: b.foam, foamDensity: 40, scatter: b.scatter,
          // Dôme de 4 mm au-dessus du buvant, jusqu'à 0,5 mm du bord extérieur (33,7 mm) : la mousse couvre la lèvre.
          head: { radius: (0.0337 - 0.0005) * SCALE, y: RIM * SCALE, dome: 0.004 * SCALE },
          bubbles: { profile: TULIP.map(([r, z]) => ({ x: r * SCALE, y: z * SCALE })) },
        },
      };
    }
  }
}
