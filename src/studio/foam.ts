// Débouchage (C22) : le bouchon (ou la capsule) saute, un jet de mousse sort du goulot, la mousse déborde, coule le long
// du verre et s'étale sur le socle, où elle retombe en liquide dans la flaque. Repère : le monde ; la base du verre est
// à `baseY` (socleTop), l'axe de la bouteille est l'axe y. Unités : mètres de scène (bouteille de 1 m à l'échelle 4).
//
// Échelle : la scène est la bouteille réelle (0,25 m) agrandie `scale` fois. Pour que le geste dure le temps réel, la
// gravité est multipliée par la même échelle (similitude de Froude : t ∝ √(L/g)) ; vitesses réelles × scale.
//
// Physique, simplifiée :
//   - pression : la bouteille secouée se vide par le goulot. Débit du jet ∝ e^(−t/τj), vitesse de sortie
//     v(t) = v₀·e^(−t/2τj) (Bernoulli : v ∝ √Δp, Δp ∝ e^(−t/τj)). Le débordement (mousse qui monte sans pression)
//     prend le relais, débit ∝ e^(−t/τo), sortie presque sans vitesse au bord de la lèvre ;
//   - paquets en vol : gravité, traînée quadratique (∝ 1/rayon : la mousse est légère), cohésion entre voisins
//     (lissage des vitesses XSPH et ressort vers 0,5 × la somme des rayons, grille de hachage) : le jet reste un ruban ;
//   - au contact du verre : film qui glisse le long du profil (vitesse limite ∝ rayon, × pente), se décroche sous les
//     surplombs (arrondi du pied), s'égoutte (le rayon décroît) ; il essuie la buée et sème des gouttes (crochets) ;
//   - au sol : la mousse s'étale, s'arrête, retombe en liquide (rayon ∝ e^(−t/tenue)) ; ce volume nourrit la flaque ;
//   - bouchon : balistique, rotation libre, rebonds amortis sur le socle et le sol ;
//   - dans la bouteille : la mousse monte jusqu'à la lèvre, puis retombe ; le liquide baisse du volume sorti
//     (crochet `onMedium`, branché sur le milieu composite du verre).
//
// Rendu : un InstancedMesh d'icosaèdres (≤ maxParticles), matière blanche crémeuse dont la normale suit des cellules
// de Voronoï (les bulles de la mousse, ≈ 2 mm réels), aplatis contre le verre et au sol, étirés dans le sens de la
// vitesse en vol. Bouffée de condensation au goulot (CO₂ détendu, 0,4 s). Calcul sur le CPU, pas fixes de 1/120 s :
// résultats reproductibles (graine), comme les bulles (C14).

import {
  Box3, Color, Group, IcosahedronGeometry, InstancedBufferAttribute, InstancedMesh, LatheGeometry, Mesh,
  MeshBasicNodeMaterial, MeshPhysicalNodeMaterial, Quaternion, SphereGeometry, Vector2, Vector3,
  BufferAttribute, type BufferGeometry, type Object3D,
} from 'three/webgpu';
import {
  Fn, abs, attribute, cameraViewMatrix, clamp, dot, faceDirection, float, length, max, mix, mx_fractal_noise_float, mx_worley_noise_float,
  normalView, normalize, positionGeometry, positionView, positionWorld, pow, smoothstep, uniform, vec2, vec3, vec4,
} from 'three/tsl';
import type { Node as TslNode } from 'three/webgpu';
import type { Bottle } from './bottle.js';

export interface FoamParams {
  /** Secousse (0–1) : volume de mousse, vitesse et durée du jet. */
  shake: number;
  /** Pression (0–1) : CO₂ dissous (la page la lie au curseur CO₂). À 0, le bouchon tombe presque et rien ne mousse. */
  pressure: number;
  /** Vitesse du bouchon à pleine pression (m/s réels). */
  corkSpeed: number;
  /** Tenue de la mousse (s) : temps caractéristique de retour en liquide, au sol (× 1,6 sur le verre). */
  hold: number;
  /** Taille des paquets (× défaut) : le volume total est gardé (nombre ∝ 1/taille³, borné). */
  size: number;
  /** Inclinaison du jet par rapport à l'axe (degrés), vers l'azimut du bouchon. */
  tilt: number;
}

/** Boissons (C22b). Le profil fixe ce que la secousse ne change pas : pression, tenue et texture de la mousse, jet ou débordement. */
export type Drink = 'soda' | 'biere' | 'champagne' | 'eau';
export const DRINK_IDS: readonly Drink[] = ['soda', 'biere', 'champagne', 'eau'];

/**
 * Profil d'une boisson. Valeurs rapportées (à 20 °C) :
 *   - pression et CO₂ dissous : champagne ≈ 6 bar, 4,6–6 volumes (9–12 g/L) ; soda (cola) ≈ 3–3,5 bar, 3–3,5 volumes
 *     (6–7 g/L) ; bière blonde ≈ 2,2–2,6 bar, 2,5 volumes (5 g/L) [guides de carbonatation, UF/IFAS FS379] ;
 *   - bouchon de champagne : un peu moins de 40 km/h à 4 °C, près de 55 km/h à 18 °C ; 5 % seulement de l'énergie libérée
 *     va au bouchon [Liger-Belair et al., J. Food Eng. 2013] ;
 *   - panache : brouillard gris-blanc au-dessus du goulot, voile bleu (CO₂ détendu, jusqu'à −90 °C) dans le goulot, d'autant
 *     plus bleu que la bouteille est froide [Liger-Belair et al., Sci. Rep. 2017 ; Sci. Adv. 2019] ;
 *   - mousse : celle de la bière tient (protéines, petites bulles régulières, demi-vie de l'ordre de la minute) ; celles du
 *     champagne (bulles fines) et du soda (grosses bulles, sans protéines) crèvent en quelques secondes et retombent en
 *     liquide [Krüss AR275 ; revues de mécanique des fluides culinaires] ;
 *   - bière tapée ou secouée : pas de jet, un « volcan » de mousse dense qui sort du goulot en quelques centaines de
 *     millisecondes puis déborde [Rodríguez-Rodríguez et al., Phys. Rev. Lett. 2014].
 */
export interface DrinkProfile {
  label: string;
  /** Pression dans la bouteille (bar) : vitesse de sortie ∝ √(p / P_REF). */
  bar: number;
  /** Vitesse du bouchon ou de la capsule à pleine pression (m/s réels). */
  corkSpeed: number;
  /** Part de la mousse qui sort en jet ; le reste déborde. */
  jetShare: number;
  /** Durées du jet et du débordement (s) : [base, gain × secousse]. */
  tauJ: readonly [number, number];
  tauO: readonly [number, number];
  /** Volume de mousse (× soda). */
  volume: number;
  /** Tenue de la mousse (s), comme FoamParams.hold. */
  hold: number;
  /** Vitesse limite du film sur une paroi verticale, pour un paquet de R_REF (m/s réels). */
  filmV: number;
  /** Taille des bulles de la mousse (mm réels). */
  bubbleMM: number;
  /** Paquets par amas (bornes) : petits amas = jet pulvérisé, gros amas = mousse qui se tient. */
  clump: readonly [number, number];
  /** Gouttelettes de la bouffée initiale (× défaut). */
  mist: number;
  /** Fraction du liquide perdue (secousse 1, pression 1). */
  loss: number;
  /** Mousse mouillée (0 sèche, 1 très mouillée) : elle laisse plus de gouttes sur le verre et nourrit la flaque. */
  wet: number;
  /** Couleur de la mousse. */
  color: string;
  /** Gouttes de liquide dans le jet, par paquet de mousse du jet. */
  liquid: number;
  /** Opacité du liquide vu de face (cola dense, champagne presque clair) ; le bord (Fresnel) est opaque. */
  liquidOpacity: number;
  /** Bouffée au goulot : couleur (linéaire) et opacité. */
  plume: { color: readonly [number, number, number]; opacity: number };
}

export const DRINKS: Readonly<Record<Drink, DrinkProfile>> = {
  eau: {
    label: 'Eau minérale', bar: 2.5, corkSpeed: 0, jetShare: 0.15, tauJ: [0.1, 0.2], tauO: [0.3, 0.6], volume: 0.15, hold: 0.4,
    filmV: 0.08, bubbleMM: 0.6, clump: [3, 9], mist: 0.15, loss: 0.05, wet: 1, color: '#ffffff', liquid: 1, liquidOpacity: 0.1,
    plume: { color: [1, 1, 1], opacity: 0.03 },
  },
  soda: {
    label: 'Soda', bar: 3.5, corkSpeed: 3, jetShare: 0.6, tauJ: [0.3, 0.7], tauO: [1, 2], volume: 1, hold: 2.5,
    filmV: 0.06, bubbleMM: 3, clump: [8, 30], mist: 1.3, loss: 0.4, wet: 0.85, color: '#ecd6bc', liquid: 0.6, liquidOpacity: 0.8,
    plume: { color: [0.93, 0.94, 0.96], opacity: 0.2 },
  },
  biere: {
    label: 'Bière', bar: 2.4, corkSpeed: 2.5, jetShare: 0.15, tauJ: [0.2, 0.25], tauO: [2, 4], volume: 1.35, hold: 30,
    filmV: 0.018, bubbleMM: 0.9, clump: [30, 90], mist: 0.2, loss: 0.28, wet: 0.25, color: '#f8eedb', liquid: 0.15, liquidOpacity: 0.5,
    plume: { color: [0.95, 0.95, 0.95], opacity: 0.12 },
  },
  champagne: {
    label: 'Champagne', bar: 6, corkSpeed: 12, jetShare: 0.8, tauJ: [0.2, 0.4], tauO: [0.8, 1.2], volume: 0.9, hold: 3.5,
    filmV: 0.05, bubbleMM: 1.1, clump: [5, 18], mist: 3, loss: 0.3, wet: 0.7, color: '#fdf9f0', liquid: 0.9, liquidOpacity: 0.35,
    plume: { color: [0.74, 0.84, 1], opacity: 0.45 },
  },
};

export const FOAM_DEFAULTS: Readonly<FoamParams> = { shake: 0.65, pressure: 0.8, corkSpeed: DRINKS.soda.corkSpeed, hold: DRINKS.soda.hold, size: 1, tilt: 2 };

export interface FoamOptions {
  /** Échelle de la bouteille (défaut : hauteur / 0,25 m). */
  scale?: number;
  /** Instances au plus (défaut 5000). */
  maxParticles?: number;
  /** Graine (défaut 7). */
  seed?: number;
  /** Boisson (défaut soda). */
  drink?: Drink;
  /** Couleur de la mousse (défaut : celle de la boisson). */
  color?: string;
  /** Épaisseur de la bande de mousse au repos (m), celle du milieu composite : la colonne en part et y revient. */
  foamThickness?: number;
  /** Rayon du socle (m) ; au-delà, le sol est en y = 0. */
  socleRadius?: number;
  /** Azimut du départ du bouchon (radians, atan2(x, z)) ; défaut : vers la gauche des plans, loin du mur. */
  azimuth?: number;
  /**
   * Milieu dans la bouteille : haut de la colonne de mousse (y monde), épaisseur de mousse (m, liquide en dessous) et
   * intensité du moussage (0–1). Appelé à chaque pas tant que la colonne bouge, puis une fois au repos.
   */
  onMedium?: (top: number, thickness: number, k: number) => void;
  /** Le film de mousse passe sur le verre en (u, v) (UV du verre) : rayon (m), et vrai s'il faut aussi y laisser une goutte. */
  onFilm?: (u: number, v: number, radius: number, drop: boolean) => void;
  /** Volume rendu à la flaque (unités de la flaque : coulures). */
  onPuddle?: (dV: number) => void;
  /**
   * La bouteille s'ouvre (débouchage) ou se referme (reset) : la page remplace la géométrie du verre par `openGlass`
   * (goulot percé) ou remet celle de la bouteille.
   */
  onOpen?: (open: boolean) => void;
}

/** États d'une particule. */
const DEAD = 0, AIR = 1, FILM = 2, FLOOR = 3;
type State = typeof DEAD | typeof AIR | typeof FILM | typeof FLOOR;

interface Particle {
  state: State;
  /** Gouttelette de la bouffée initiale (pas de cohésion, pas de film). */
  mist: boolean;
  /** Liquide (gouttes du jet, filets sur le verre, flaques) : rendu à part, sans cohésion. */
  liq: boolean;
  x: number; y: number; z: number;
  vx: number; vy: number; vz: number;
  r: number; r0: number; age: number; seed: number;
  /** Amas (paquets émis ensemble) et sa graine : la cohésion le tient, la turbulence le pousse d'un bloc. */
  clump: number; cseed: number;
  /** Film : angle autour de l'axe, hauteur (repère de la bouteille), vitesse le long du profil, chemin parcouru. */
  phi: number; yb: number; s: number; trail: number;
  /** Sol : hauteur du sol sous la particule. */
  fy: number;
}

interface Puff { x: number; y: number; z: number; vx: number; vy: number; vz: number; r0: number; r: number; age: number; life: number }

const MM = 1e-3;
const TWO_PI = Math.PI * 2;
/** Pas de calcul (s) : stable aux vitesses du jet (≈ 15 m/s de scène, 12 cm par pas). */
const STEP = 1 / 120;
/** Rayon de référence d'un paquet (mm réels) et bornes des paquets du jet et des gouttelettes de la bouffée. */
const R_REF_MM = 5;
const R_JET_MM: readonly [number, number] = [4, 11];
const R_MIST_MM: readonly [number, number] = [0.5, 1.2];
/** Taille d'une bulle de la mousse (mm réels) : cellules de Voronoï de la normale. */
/** Pression de référence de la vitesse de sortie (bar). */
const P_REF = 4;
/** Traînée quadratique d'un paquet de R_REF (1/m réels) : vitesse limite ≈ √(g/k) ≈ 3 m/s. */
const DRAG = 1.1;
/** Vitesse de sortie du jet (m/s réels) : base + secousse × gain, × √pression. */
const JET_V0 = 1.2, JET_VK = 3.4;
/** Paquets du jet et du débordement à secousse 1, pression 1, taille 1. */
const N_FOAM = 3600, N_MIST = 140;
/** Volume de flaque par paquet de R_REF retombé en liquide. */
const PUDDLE_PER_REF = 0.0015;
/** Turbulence latérale du jet (× g), par amas. */
const TURB = 0.2;
/** Âge caractéristique de la rupture du jet (s) : la cohésion entre paquets s'éteint en e^(−âge/BREAKUP_S). */
const BREAKUP_S = 0.3;
/**
 * Liquide (C22c) : gouttes du jet (rayons, mm réels), vitesse limite d'un filet sur une paroi verticale pour un paquet de
 * R_REF (m/s réels ; le liquide coule bien plus vite que la mousse), durées de vie d'un filet sur le verre et d'une flaque
 * au sol (s), étalement final d'une flaque (× rayon), rayon du liquide laissé par un paquet de mousse effondré (× rayon :
 * la mousse est surtout du gaz, ≈ 1/8 de liquide en volume).
 */
const R_LIQ_MM: readonly [number, number] = [1, 3.5];
const LIQ_FILM_V = 0.2, LIQ_FILM_S = 6, LIQ_FLOOR_S = 45, LIQ_SPREAD = 3.2, LIQ_FROM_FOAM = 0.5;
/** Paquets aplatis (film, sol) : opaques jusqu'à cette fraction du rayon, puis fondu jusqu'au bord. */
const EDGE_SOFT = 0.35;
/** Mousse au sol : durée de l'étalement après l'impact (s), étalement final (× rayon), portée de la coalescence (s). */
const SPREAD_S = 0.6, SPREAD_MAX = 2.1, MERGE_S = 2.5;
/** Voisins examinés au plus par tache (coalescence au sol). */
const MAX_NEIGHBOURS = 24;
/** Grille de cohésion : taille de table (puissance de 2). */
const HASH_SIZE = 8192;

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

const smooth = (a: number, b: number, x: number): number => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/**
 * Normale de la mousse : dômes des bulles (cellules de Voronoï sur la sphère unité, à l'échelle du rayon de l'instance),
 * par gradient de hauteur en espace écran (dérivées non normalisées, comme la feuille de surbouchage d'assemble.ts).
 * `base` : normale de vue avant le relief. Renvoie aussi la profondeur des creux (0 au sommet d'une bulle, 1 dans les parois) pour assombrir et dépolir.
 */
function bubbleRelief(base: TslNode<'vec3'>, cellsPerUnit: TslNode<'float'>, seed: TslNode<'float'>, heightM: TslNode<'float'>): { normal: TslNode<'vec3'>; crease: TslNode<'float'> } {
  const p = positionGeometry.mul(cellsPerUnit).add(vec3(seed.mul(17.3), seed.mul(-9.1), seed.mul(5.7)));
  const d = clamp(mx_worley_noise_float(p), 0, 1);
  // Hauteur en mètres (la normale est dérivée en espace vue) : dôme de chaque bulle, creux dans les parois.
  const h = float(1).sub(d.mul(d)).mul(heightM);
  const normal = Fn(() => {
    const dPdx = positionView.dFdx(), dPdy = positionView.dFdy();
    const R1 = dPdy.cross(base), R2 = base.cross(dPdx);
    const det = dPdx.dot(R1).mul(faceDirection);
    const dH = vec2(h.dFdx(), h.dFdy());
    const grad = det.sign().mul(dH.x.mul(R1).add(dH.y.mul(R2)));
    return det.abs().mul(base).sub(grad).normalize();
  })() as TslNode<'vec3'>;
  return { normal, crease: smoothstep(float(0.35), float(0.9), d) as TslNode<'float'> };
}

/**
 * Verre débouché. Le verre de bottle.ts est un volume plein, fermé sur l'axe au sommet : bouchon parti, on verrait un disque
 * de verre à la place de l'ouverture. Ici, même profil jusqu'à ce que le sommet passe sous le rayon de l'alésage, puis la
 * paroi intérieure (arêtes chanfreinées) et un fond refermé sur l'axe : en regardant dans le goulot, on voit ses parois et,
 * au fond, le liquide (milieu composite sous ce fond).
 * Paroi intérieure : l'alésage `boreR` au-dessus de `boreY` (la bague de verre reste pleine), puis le profil extérieur moins
 * l'épaisseur `wall`, qui s'évase avec l'épaule comme dans une vraie bouteille (un cylindre droit jusqu'au liquide se voyait
 * à travers l'épaule comme un tube planté dans le goulot). Avec `wall` > 0, la paroi descend jusqu'au fond de la bouteille et
 * `userData.fitBottom(y)` replie les rangs sous `y` sur le fond : le fond suit la surface du liquide (jet, versement, curseur)
 * au lieu de rester en l'air quand le niveau baisse.
 * UV : celles du verre d'origine sur la partie commune (la surface mouillée, construite sur le verre fermé, reste valable) ;
 * l'alésage reprend le v de l'arête de la lèvre.
 */
export function openNeckGeometry(bottle: Bottle, boreR: number, bottomY: number, wall = 0, boreY = Infinity): BufferGeometry {
  const prof = bottle.profile, N = prof.length, H = bottle.height, c = 0.004 * H;
  // Dernier point du profil encore hors de l'alésage (le sommet revient vers l'axe à hauteur constante).
  let k = N - 1;
  while (k > 0 && prof[k]!.x < boreR + c) k--;
  const yTop = prof[k]!.y;
  // Plus bas fond possible : au-dessus du fond de la bouteille (piqûre comprise), qui précède le point le plus bas du profil.
  let k0 = 0;
  for (let j = 1; j < N; j++) if (prof[j]!.y < prof[k0]!.y) k0 = j;
  let minY = 0.02 * H;
  for (let j = 0; j <= k0; j++) minY = Math.max(minY, prof[j]!.y);
  minY += 2 * c;
  const inner: Vector2[] = [];
  if (wall > 0) {
    let lastY = yTop - c;
    for (let j = k; j > k0; j--) {
      const p = prof[j]!;
      if (p.y >= lastY - 0.25 * c) continue;
      if (p.y <= minY + c) break;
      inner.push(new Vector2(p.y >= boreY ? boreR : Math.max(boreR, p.x - wall), p.y)); lastY = p.y;
    }
  }
  /** Rayon de la paroi intérieure à la hauteur y (interpolé entre les rangs). */
  const innerAt = (y: number): number => {
    for (let j = 1; j < inner.length; j++) if (inner[j]!.y <= y) {
      const a = inner[j]!, b = inner[j - 1]!; return a.x + (b.x - a.x) * ((y - a.y) / Math.max(b.y - a.y, 1e-9));
    }
    return inner.length ? inner[inner.length - 1]!.x : boreR;
  };
  const yLow = wall > 0 ? minY : bottomY;
  const rLow = wall > 0 ? innerAt(yLow + c) : boreR;
  const lip = [new Vector2(boreR + 0.3 * c, yTop - 0.2 * c), new Vector2(boreR, yTop - c)];
  const pts = [
    ...prof.slice(0, k + 1).map((p) => p.clone()), ...lip, ...inner,
    new Vector2(rLow, yLow + c), new Vector2(rLow - c, yLow), new Vector2(0, yLow),
  ];
  const segments = (bottle.glass as LatheGeometry).parameters?.segments ?? 128;
  // Normales calculées sur la paroi entière (aucun rang replié) ; le repliement ne déplace que des positions.
  const geo = new LatheGeometry(pts, segments);
  geo.name = 'bouteille-verre-debouchee';
  const uv = geo.attributes.uv as BufferAttribute, n = pts.length;
  // aWet : 1 sur la partie commune, 0 dans l'alésage (pas de buée ni de gouttes à l'intérieur du goulot).
  const dry = new Float32Array(uv.count);
  for (let i = 0; i <= segments; i++) for (let j = 0; j < n; j++) { uv.setY(i * n + j, Math.min(j, k) / (N - 1)); dry[i * n + j] = j <= k ? 1 : 0; }
  uv.needsUpdate = true;
  geo.setAttribute('aWet', new BufferAttribute(dry, 1));
  if (wall > 0) {
    const pos = geo.attributes.position as BufferAttribute, first = k + 1 + lip.length;
    const sin = Float32Array.from({ length: segments + 1 }, (_, i) => Math.sin((i / segments) * 2 * Math.PI));
    const cos = Float32Array.from({ length: segments + 1 }, (_, i) => Math.cos((i / segments) * 2 * Math.PI));
    const setRow = (j: number, r: number, y: number): void => {
      for (let i = 0; i <= segments; i++) pos.setXYZ(i * n + j, r * sin[i]!, y, r * cos[i]!);
    };
    let fitted = NaN;
    geo.userData.fitBottom = (y: number): void => {
      const b = Math.min(Math.max(y, minY), yTop - 3 * c);
      if (Math.abs(b - fitted) < 1e-5) return;
      fitted = b;
      const rB = innerAt(b + c);
      for (let j = 0; j < inner.length; j++) {
        const p = inner[j]!;
        if (p.y > b + c) setRow(first + j, p.x, p.y); else setRow(first + j, rB, b + c);
      }
      setRow(n - 3, rB, b + c); setRow(n - 2, rB - c, b); setRow(n - 1, 0, b);
      pos.needsUpdate = true;
    };
    geo.userData.fitBottom(bottomY);
  }
  return geo;
}

export class FoamGusher {
  /** Paquets, bouffée et bouchon (à ajouter à la scène, au repère du monde). */
  readonly group = new Group();
  /** Lumière ambiante de la scène (1 : réglage d'origine, 0 : aucune), comme `GlassMaterial.setAmbientLight`. */
  setAmbientLight(v: number): void { this.ambientU.value = Math.max(0, v); }
  readonly mesh: InstancedMesh;
  /** Liquide : gouttes, filets et flaques (matière transparente teintée par la boisson). */
  readonly liquidMesh: InstancedMesh;
  /** Couleur du liquide (uniform), mince épaisseur : voir setLiquidColor. */
  readonly liquidColor = new Color(0.6, 0.3, 0.1);
  private readonly liquidOpacityU = uniform(0.6);
  /** Lumière ambiante de la scène (setAmbientLight) : la lueur propre des paquets et des gouttes la suit. */
  private readonly ambientU = uniform(1);
  private readonly liqAttr: InstancedBufferAttribute;
  readonly material: MeshPhysicalNodeMaterial;
  readonly params: FoamParams = { ...FOAM_DEFAULTS };
  /** Couleur de la mousse (uniform du matériau). */
  readonly color: Color;
  /** Boisson en cours (setDrink). */
  private profile: DrinkProfile = DRINKS.soda;
  private drinkId: Drink = 'soda';
  /** Taille des bulles de la mousse (m de scène) et couleur de la bouffée : suivent la boisson. */
  private readonly bubbleU = uniform(DRINKS.soda.bubbleMM * MM * 4);
  private readonly plumeColor = uniform(new Color(...DRINKS.soda.plume.color));

  private readonly scale: number;
  private readonly G: number;
  private readonly H: number;
  private readonly baseY: number;
  private readonly top: number;
  private readonly rTop: number;
  private readonly rBore: number;
  private readonly socleR: number;
  private socleX = 0;
  private socleZ = 0;
  private readonly azimuth: number;
  /** Niveau au repos (haut de la bande de mousse, m au-dessus de la base) : point de départ du jet et du rebouchage. */
  private fill0: number;
  private readonly foam0: number;
  /** Profil extérieur tabulé : hauteurs croissantes (repère de la bouteille), rayons, v du verre (UV). */
  private readonly ys: number[] = [];
  private readonly rs: number[] = [];
  private readonly vs: number[] = [];
  private readonly rnd: () => number;
  private readonly seed: number;
  private readonly pool: Particle[];
  private readonly freeList: number[] = [];
  private readonly attr: InstancedBufferAttribute;
  private readonly massAttr: InstancedBufferAttribute;
  private readonly hashHead = new Int32Array(HASH_SIZE);
  private readonly hashNext: Int32Array;
  private readonly cell: number;
  private readonly hooks: Pick<FoamOptions, 'onMedium' | 'onFilm' | 'onPuddle' | 'onOpen'>;
  /** Verre débouché : même profil jusqu'à la lèvre, puis l'alésage du goulot (voir openNeckGeometry). */
  readonly openGlass: BufferGeometry;

  // ---------------------------------------------------------------- débouchage
  private popped = false;
  private shakeAtPop = 0;
  private T = 0;
  private acc = { jet: 0, over: 0, mist: 0, liq: 0 };
  private plan = { jet: 0, over: 0, mist: 0, liq: 0, tauJ: 0.5, tauO: 2, v0: 0 };
  private emitted = 0;
  private settled = true;
  private lastMedium = { top: 0, thickness: 0, k: 0 };
  private filmPending: { u: number; v: number; r: number; drop: boolean } | null = null;
  private dropBudget = 0;
  /** Amas en cours d'émission : numéro, graine, paquets restants. */
  private clump = { id: 0, seed: 0, left: 0 };
  /** Volume rendu à la flaque pendant l'update en cours (un seul appel du crochet par update). */
  private puddleAcc = 0;

  // ---------------------------------------------------------------- bouchon
  private readonly cap: Mesh;
  private readonly capCentre: Vector3;
  private readonly capPivot = new Group();
  private capHome: { parent: Object3D | null; position: Vector3 } | null = null;
  private readonly cork: Group | null;
  private projectile: Object3D | null = null;
  private readonly corkState = { pos: new Vector3(), vel: new Vector3(), w: new Vector3(), half: 0, flying: false };
  private readonly dq = new Quaternion();

  // ---------------------------------------------------------------- bouffée de condensation
  private readonly puffMesh: InstancedMesh;
  private readonly puffAttr: InstancedBufferAttribute;
  private readonly puffs: Puff[] = [];

  constructor(bottle: Bottle, baseY: number, cap: Mesh, opts: FoamOptions = {}) {
    this.H = bottle.height;
    this.scale = opts.scale ?? bottle.height / 0.25;
    this.G = 9.81 * this.scale;
    this.baseY = baseY;
    this.socleR = opts.socleRadius ?? 1.5;
    this.azimuth = opts.azimuth ?? Math.atan2(-0.9, 0.45);
    this.fill0 = bottle.liquid.fillHeight;
    this.foam0 = opts.foamThickness ?? 0.025;
    this.seed = opts.seed ?? 7;
    this.rnd = mulberry32(this.seed);
    this.hooks = { onMedium: opts.onMedium, onFilm: opts.onFilm, onPuddle: opts.onPuddle, onOpen: opts.onOpen };
    this.group.name = 'debouchage';

    // Profil extérieur, de l'anneau d'appui au sommet (y strictement croissant), et v du verre (profil équidistant :
    // v = j / (n − 1), voir bottle.ts).
    const prof = bottle.profile, n = prof.length;
    let k0 = 0;
    for (let i = 1; i < n; i++) if (prof[i]!.y < prof[k0]!.y) k0 = i;
    for (let i = k0; i < n; i++) {
      const p = prof[i]!;
      if (p.x <= 0) break;
      if (this.ys.length && p.y <= this.ys[this.ys.length - 1]!) continue;
      this.ys.push(p.y); this.rs.push(p.x); this.vs.push(i / (n - 1));
    }
    this.top = this.ys[this.ys.length - 1]!;
    this.rTop = this.rs[this.rs.length - 1]!;
    // Alésage du goulot : paroi nominale de 3 mm réels (comme les bulles) sous le rayon du goulot.
    const wall = 3 * MM * this.scale;
    this.rBore = Math.max(0.4 * this.rTop, this.radiusAt(this.top - 0.03 * this.H) - wall);
    // Fond de l'alésage : la surface de la mousse au repos (le liquide est dessous), au moins 2 % de H sous la lèvre.
    this.openGlass = openNeckGeometry(bottle, this.rBore, Math.min(this.top - 0.02 * this.H, this.fill0 + 0.005 * this.H), wall, this.top - 0.03 * this.H);

    // ---------------------------------------------------------------- paquets
    const max = opts.maxParticles ?? 5000;
    this.pool = Array.from({ length: max }, (): Particle => ({
      state: DEAD, mist: false, liq: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, r: 0, r0: 0, age: 0, seed: 0, clump: 0, cseed: 0,
      phi: 0, yb: 0, s: 0, trail: 0, fy: 0,
    }));
    for (let i = max - 1; i >= 0; i--) this.freeList.push(i);
    this.hashNext = new Int32Array(max);
    this.cell = 3.4 * R_JET_MM[1] * MM * this.scale;   // ≥ portée de la cohésion (1,5 × deux rayons max)

    this.color = new Color(DRINKS.soda.color);
    this.material = this.buildFoamMaterial();
    const geo = new IcosahedronGeometry(1, 2);
    geo.name = 'paquet-mousse';
    this.attr = new InstancedBufferAttribute(new Float32Array(max * 4), 4);
    geo.setAttribute('aFoam', this.attr);
    this.massAttr = new InstancedBufferAttribute(new Float32Array(max * 4), 4);
    geo.setAttribute('aMass', this.massAttr);
    this.mesh = new InstancedMesh(geo, this.material, max);
    this.mesh.name = 'mousse';
    this.mesh.count = 0;
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
    this.group.add(this.mesh);

    // ---------------------------------------------------------------- liquide
    const lg = new IcosahedronGeometry(1, 2);
    lg.name = 'goutte-liquide';
    this.liqAttr = new InstancedBufferAttribute(new Float32Array(max * 4), 4);
    lg.setAttribute('aLiq', this.liqAttr);
    this.liquidMesh = new InstancedMesh(lg, this.buildLiquidMaterial(), max);
    this.liquidMesh.name = 'liquide';
    this.liquidMesh.count = 0;
    this.liquidMesh.frustumCulled = false;
    this.liquidMesh.renderOrder = 1;
    this.group.add(this.liquidMesh);

    // ---------------------------------------------------------------- bouchon
    this.cap = cap;
    const box = new Box3().setFromBufferAttribute(cap.geometry.attributes.position as BufferAttribute);
    this.capCentre = box.getCenter(new Vector3());
    this.capPivot.name = 'capsule-envol';
    this.group.add(this.capPivot);
    this.cork = bottle.capKind === 'surbouchage' ? this.buildCork() : null;
    if (this.cork) { this.cork.visible = false; this.group.add(this.cork); }

    // ---------------------------------------------------------------- bouffée
    const pm = new MeshBasicNodeMaterial();
    pm.name = 'bouffee-co2';
    pm.transparent = true;
    pm.depthWrite = false;
    pm.colorNode = this.plumeColor;
    const facing = abs(dot(normalize(normalView), normalize(positionView.negate())));
    pm.opacityNode = attribute('aPuff', 'float').mul(pow(facing, float(2)));
    const pg = new SphereGeometry(1, 16, 10);
    this.puffAttr = new InstancedBufferAttribute(new Float32Array(8), 1);
    pg.setAttribute('aPuff', this.puffAttr);
    this.puffMesh = new InstancedMesh(pg, pm, 8);
    this.puffMesh.name = 'bouffee-co2';
    this.puffMesh.count = 0;
    this.puffMesh.frustumCulled = false;
    this.group.add(this.puffMesh);

    this.setDrink(opts.drink ?? 'soda');
    if (opts.color) this.color.set(opts.color);
  }

  // ================================================================ géométrie du verre
  /** Rayon extérieur du verre à la hauteur yb (repère de la bouteille), bornes prolongées. */
  radiusAt(yb: number): number { return this.lookup(this.rs, yb); }

  private lookup(t: readonly number[], yb: number): number {
    const ys = this.ys, n = ys.length;
    if (yb <= ys[0]!) return t[0]!;
    if (yb >= ys[n - 1]!) return t[n - 1]!;
    let lo = 0, hi = n - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (ys[mid]! <= yb) lo = mid; else hi = mid; }
    const f = (yb - ys[lo]!) / (ys[hi]! - ys[lo]!);
    return t[lo]! + (t[hi]! - t[lo]!) * f;
  }

  /** dR/dy du profil (différence centrée sur 4 ‰ de la hauteur). */
  private slopeAt(yb: number): number {
    const e = 0.004 * this.H;
    return (this.radiusAt(yb + e) - this.radiusAt(yb - e)) / (2 * e);
  }

  private floorAt(x: number, z: number): number { return Math.hypot(x + this.socleX, z + this.socleZ) < this.socleR ? this.baseY : 0; }

  // ================================================================ matériaux
  private buildFoamMaterial(): MeshPhysicalNodeMaterial {
    const m = new MeshPhysicalNodeMaterial({ roughness: 0.42, metalness: 0, sheen: 1, sheenRoughness: 0.5 });
    m.name = 'mousse';
    const aF = attribute('aFoam', 'vec4');
    const tint = uniform(this.color);
    // Bulles de la boisson (bubbleU, m) sur la sphère unité de rayon aF.x : cellules par unité = rayon / taille de bulle.
    const cells = max(aF.x.div(this.bubbleU), float(0.8));
    // Normale de la masse : les sphères qui se recouvrent sont ombrées comme un seul volume. aMass.xyz = point d'où part
    // la normale de masse (centre de l'amas en vol, point de l'axe sur la normale du verre pour le film, point sous le
    // paquet au sol), aMass.w = poids du mélange avec la normale de la sphère.
    const aM = attribute('aMass', 'vec4');
    const massWorld = normalize(positionWorld.sub(aM.xyz));
    const massView = normalize(cameraViewMatrix.mul(vec4(massWorld, 0)).xyz);
    const base = normalize(mix(normalView, massView, aM.w)) as TslNode<'vec3'>;
    const relief = bubbleRelief(base, cells, aF.y, this.bubbleU.mul(0.35));
    // Paquet mouillé (film, sol) : plus lisse et plus brillant, un peu teinté par le liquide qui draine (aF.z).
    const wet = aF.z;
    m.colorNode = tint.mul(mix(float(1), float(0.78), relief.crease)).mul(mix(float(1), float(0.86), wet));
    m.roughnessNode = mix(float(0.32), float(0.6), relief.crease).mul(mix(float(1), float(0.55), wet));
    m.normalNode = relief.normal;
    m.sheenNode = tint;
    // Diffusion multiple dans la mousse (fausse) : les creux ne tombent pas au noir. En proportion de la lumière ambiante :
    // dans le noir, la mousse ne brille plus d'elle-même.
    m.emissiveNode = tint.mul(0.1).mul(this.ambientU);
    // Bord doux des paquets aplatis (film, sol ; aF.w = 1) : l'axe x de la géométrie est la normale de la surface, le bord
    // est donc à |yz| → 1. Opacité tramée (alphaHash), que la TRAA moyenne en un fondu : les nappes n'ont plus de bord net.
    m.alphaHash = true;
    // Contour irrégulier : le rayon du fondu varie de ±25 % autour du paquet (bruit sur la sphère unité, graine propre).
    const ragged = mx_fractal_noise_float(positionGeometry.mul(2.2).add(vec3(aF.y.mul(3.1), 0, aF.y.mul(-1.7))), 2, 2, 0.5).mul(0.25);
    const rim = smoothstep(float(1), float(EDGE_SOFT), length(positionGeometry.yz).add(ragged));
    m.opacityNode = mix(float(1), rim, aF.w);
    return m;
  }

  /**
   * Liquide : couleur de la boisson en mince épaisseur, transparent de face (liquidOpacity), opaque au bord (Fresnel
   * (1 − |n·v|)³), reflets de la scène (rugosité faible). Filets et flaques (aLiq.x = 1) : bord fondu, comme la mousse.
   */
  private buildLiquidMaterial(): MeshPhysicalNodeMaterial {
    const m = new MeshPhysicalNodeMaterial({ roughness: 0.05, metalness: 0, transparent: true, depthWrite: false });
    m.name = 'liquide';
    const aL = attribute('aLiq', 'vec4');
    const tint = uniform(this.liquidColor);
    const facing = abs(dot(normalize(normalView), normalize(positionView.negate())));
    const fres = pow(float(1).sub(facing), float(3));
    const rim = mix(float(1), smoothstep(float(1), float(0.45), length(positionGeometry.yz)), aL.x);
    // Un liquide ne diffuse presque pas : couleur diffuse sombre, il teinte surtout ce qui est derrière (mélange alpha).
    m.colorNode = tint.mul(0.35);
    // Pellicules (aL.x = 1) vues en rasant sur le socle verni : sans le Fresnel ni le plein spéculaire, elles virent au
    // blanc (deux reflets superposés, celui du vernis et le leur) ; une flaque mince teinte le socle, à peine brillante.
    m.opacityNode = mix(this.liquidOpacityU, float(1), fres.mul(float(1).sub(aL.x.mul(0.85)))).mul(rim);
    m.specularIntensityNode = mix(float(1), float(0.35), aL.x);
    // Lumière transmise (fausse) : la goutte s'éclaire de sa couleur au lieu de virer au noir à l'ombre.
    m.emissiveNode = tint.mul(mix(float(0.1), float(0.03), aL.x)).mul(this.ambientU);
    return m;
  }

  /**
   * Couleur du liquide : celle du milieu composite est la transmission à la distance d'absorption (≈ 25–60 cm de scène) ;
   * une goutte ou un filet n'a que quelques millimètres d'épaisseur, d'où la racine (transmission à mi-distance), plus claire.
   */
  setLiquidColor(c: Color): void { this.liquidColor.setRGB(Math.sqrt(c.r), Math.sqrt(c.g), Math.sqrt(c.b)); }

  /** Bouchon de champagne sorti : tige qui reprend du volume, tête en champignon, plaque de muselet dorée. */
  private buildCork(): Group {
    const H = this.H, rb = this.rBore * 1.02;
    const pts = [
      [0, 0], [rb * 1.06, 0], [rb * 1.1, 0.006 * H], [rb * 1.02, 0.02 * H], [rb * 0.96, 0.05 * H], [rb * 1.0, 0.056 * H],
      [rb * 1.36, 0.06 * H], [rb * 1.42, 0.072 * H], [rb * 1.36, 0.086 * H], [rb * 1.1, 0.094 * H], [0, 0.096 * H],
    ].map(([r, y]) => new Vector2(r!, y! - 0.048 * H));
    const geo = new LatheGeometry(pts, 48);
    geo.name = 'bouchon';
    geo.computeVertexNormals();
    const mat = new MeshPhysicalNodeMaterial({ roughness: 0.85, metalness: 0 });
    mat.name = 'liege';
    // Liège : grain fin, lenticelles sombres (cellules), agglomérés plus clairs dans la tige.
    const p = positionGeometry.mul(1 / (0.6 * MM * this.scale));
    const grain = mx_fractal_noise_float(p, 3, 2, 0.5);
    const pits = smoothstep(float(0.12), float(0.02), mx_worley_noise_float(p.mul(0.35)));
    mat.colorNode = mix(vec3(0.62, 0.45, 0.28), vec3(0.42, 0.28, 0.16), clamp(grain.mul(0.6).add(0.5), 0, 1)).mul(mix(float(1), float(0.5), pits));
    const cork = new Mesh(geo, mat);
    cork.castShadow = true; cork.receiveShadow = true;
    const plaque = new Mesh(
      new LatheGeometry([new Vector2(0, 0), new Vector2(rb * 1.18, 0), new Vector2(rb * 1.2, 0.004 * H), new Vector2(0, 0.0045 * H)].map((v) => new Vector2(v.x, v.y + 0.048 * H)), 48),
      new MeshPhysicalNodeMaterial({ color: 0xd8b25a, metalness: 0.9, roughness: 0.25 }),
    );
    plaque.castShadow = true;
    const g = new Group();
    g.name = 'bouchon';
    g.add(cork, plaque);
    this.corkState.half = 0.05 * H;
    return g;
  }

  // ================================================================ API
  /** Boisson en cours. */
  get drink(): Drink { return this.drinkId; }

  /**
   * Boisson : pression, jet ou débordement, tenue et texture de la mousse, liquide perdu, bouffée. Remet la vitesse du
   * bouchon, la tenue et la couleur de la mousse aux valeurs de la boisson (réglables ensuite). Prise au prochain débouchage.
   */
  setDrink(d: Drink): void {
    const D = DRINKS[d];
    this.drinkId = d;
    this.profile = D;
    this.params.corkSpeed = D.corkSpeed;
    this.params.hold = D.hold;
    this.color.set(D.color);
    this.bubbleU.value = D.bubbleMM * MM * this.scale;
    (this.plumeColor.value as Color).setRGB(...D.plume.color);
    this.liquidOpacityU.value = D.liquidOpacity;
  }

  /** Vrai depuis le débouchage, jusqu'à `reset`. */
  get isPopped(): boolean { return this.popped; }

  /** Vrai tant que quelque chose bouge (paquets, bouchon, colonne de mousse) : la scène doit refaire ses ombres. */
  get active(): boolean {
    return this.popped && (!this.settled || this.mesh.count > 0 || this.corkState.flying || this.puffs.length > 0);
  }

  /** Vrai pendant le jet : le niveau du liquide suit la mousse qui sort. */
  get gushing(): boolean { return this.popped && !this.settled; }

  /** Bouteille posée ailleurs sur le socle : position (x, z) de son axe, le centre du socle n'est plus sur cet axe. */
  setBase(x: number, z: number): void { this.socleX = x; this.socleZ = z; }

  /** Arrête le jet : le niveau rejoint tout de suite sa valeur finale. La mousse déjà partie finit sa course. */
  settle(): void {
    if (!this.gushing) return;
    this.plan.jet = this.plan.over = this.plan.liq = 0;
    this.updateMedium();
  }

  /** Préchauffage : une instance vide, pour que le premier débouchage ne compile rien (voir ObjectManipulation.warm). */
  warm(on: boolean): void { this.mesh.count = this.liquidMesh.count = this.puffMesh.count = on ? 1 : 0; }

  /** La bouteille est soulevée : ce qui coulait sur le verre s'en détache et retombe. */
  releaseFilm(): void {
    for (const p of this.pool) if (p.state === FILM) {
      const rho = this.radiusAt(p.yb) + 0.6 * p.r;
      p.state = AIR; p.vx = p.vy = p.vz = 0;
      p.x = rho * Math.sin(p.phi); p.z = rho * Math.cos(p.phi); p.y = this.baseY + p.yb;
    }
  }

  /** Temps depuis le débouchage (s), −1 avant. */
  get time(): number { return this.popped ? this.T : -1; }

  /** Débouche : le bouchon part, le jet commence. `shake` : secousses reçues (0–1), réglage du panneau par défaut. Sans effet si déjà débouchée. */
  /**
   * Niveau au repos choisi par la page (curseur de remplissage) : le jet part de là, et le rebouchage y revient. Sans lui,
   * le débouchage remontait le liquide au niveau d'origine de la bouteille. Ignoré une fois débouchée.
   */
  setRestFill(h: number): void { if (!this.popped && Number.isFinite(h)) this.fill0 = Math.min(this.top - 0.02 * this.H, Math.max(0.02 * this.H, h)); }

  pop(shake = this.params.shake): void {
    if (this.popped) return;
    this.shakeAtPop = shake;
    this.popped = true;
    this.settled = false;
    this.T = 0;
    this.emitted = 0;
    this.acc = { jet: 0, over: 0, mist: 0, liq: 0 };
    const P = this.params, sh = Math.min(1, Math.max(0, shake)), pr = Math.min(1, Math.max(0, P.pressure));
    const D = this.profile, k = pr * D.volume * (0.25 + 0.75 * sh) * Math.min(8, 1 / Math.max(0.35, P.size) ** 3);
    this.plan = {
      jet: N_FOAM * D.jetShare * k, over: N_FOAM * (1 - D.jetShare) * k, mist: N_MIST * pr * D.mist,
      liq: N_FOAM * D.jetShare * k * D.liquid,
      tauJ: D.tauJ[0] + D.tauJ[1] * sh, tauO: D.tauO[0] + D.tauO[1] * sh,
      v0: (JET_V0 + JET_VK * sh) * Math.sqrt(pr * D.bar / P_REF) * this.scale,
    };
    this.launchCork(pr);
    this.hooks.onOpen?.(true);
    this.spawnPuffs(pr);
  }

  /** Rebouche : paquets retirés, capsule remise, milieu d'origine. */
  reset(): void {
    for (let i = 0; i < this.pool.length; i++) if (this.pool[i]!.state !== DEAD) this.kill(i);
    this.mesh.count = 0;
    this.liquidMesh.count = 0;
    this.puffs.length = 0;
    this.puffMesh.count = 0;
    this.popped = false;
    this.settled = true;
    this.T = 0;
    this.corkState.flying = false;
    if (this.capHome) {
      this.capHome.parent?.add(this.cap);
      this.cap.position.copy(this.capHome.position);
      this.capPivot.quaternion.identity();
      this.capHome = null;
    }
    this.cap.visible = true;
    if (this.cork) this.cork.visible = false;
    this.projectile = null;
    this.hooks.onMedium?.(this.baseY + this.fill0, this.foam0, 0);
    this.hooks.onOpen?.(false);
  }

  /** Avance de dt secondes (pas fixes). dt = 0 : rien. */
  update(dt: number): void {
    if (!this.popped || !(dt > 0)) return;
    this.dropBudget = Math.min(2, this.dropBudget + dt * 6 * (0.3 + this.profile.wet));
    let left = Math.min(dt, 0.1);
    while (left > 1e-9) { const h = Math.min(STEP, left); this.step(h); left -= h; }
    // Cohésion en vol et coalescence au sol : une fois par image (corrections de position douces, stables au pas de
    // l'image) ; aux pas de 1/120 s, elles coûtaient l'essentiel du temps de calcul (12 à 36 ms au pic du champagne).
    const hf = Math.min(dt, 0.1);
    this.cohesion(hf);
    this.mergeFloor(hf);
    this.updateMedium();
    if (this.puddleAcc > 0) { this.hooks.onPuddle?.(this.puddleAcc); this.puddleAcc = 0; }
    if (this.filmPending) {
      const f = this.filmPending;
      this.hooks.onFilm?.(f.u, f.v, f.r, f.drop);
      this.filmPending = null;
    }
    this.write();
  }

  /** État courant (tests, panneau). */
  stats() {
    let air = 0, film = 0, floor = 0, liquid = 0;
    for (const p of this.pool) { if (p.state !== DEAD && p.liq) liquid++; if (p.state === AIR) air++; else if (p.state === FILM) film++; else if (p.state === FLOOR) floor++; }
    return {
      popped: this.popped, t: this.time, air, film, floor, liquid, emitted: this.emitted,
      medium: { ...this.lastMedium }, settled: this.settled,
      cork: this.projectile ? { position: this.projectile.position.toArray(), flying: this.corkState.flying } : null,
    };
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.openGlass.dispose();
    this.liquidMesh.geometry.dispose();
    (this.liquidMesh.material as MeshPhysicalNodeMaterial).dispose();
    this.material.dispose();
    this.puffMesh.geometry.dispose();
    (this.puffMesh.material as MeshBasicNodeMaterial).dispose();
    this.cork?.traverse((o) => { const m = o as Mesh; if (m.isMesh) { m.geometry.dispose(); (m.material as MeshPhysicalNodeMaterial).dispose(); } });
  }

  // ================================================================ simulation
  /** Direction de l'axe incliné de `deg` degrés vers l'azimut du bouchon (et d'un écart aléatoire `spread`, degrés). */
  private direction(deg: number, spread: number, out: Vector3): Vector3 {
    const a = this.azimuth, t = (deg * Math.PI) / 180;
    out.set(Math.sin(t) * Math.sin(a), Math.cos(t), Math.sin(t) * Math.cos(a));
    if (spread > 0) {
      // Cône uniforme autour de la direction.
      const c = Math.cos((spread * Math.PI) / 180), u = c + (1 - c) * this.rnd(), ph = TWO_PI * this.rnd(), sn = Math.sqrt(1 - u * u);
      const w = out.clone(), b = Math.abs(w.y) < 0.9 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0);
      const e1 = b.cross(w).normalize(), e2 = w.clone().cross(e1);
      out.copy(w.multiplyScalar(u)).addScaledVector(e1, sn * Math.cos(ph)).addScaledVector(e2, sn * Math.sin(ph));
    }
    return out;
  }

  private launchCork(pr: number): void {
    const cs = this.corkState, H = this.H;
    if (this.cork) {
      this.cap.visible = false;
      this.cork.visible = true;
      this.cork.position.set(0, this.baseY + this.top + 0.02 * H, 0);
      this.cork.quaternion.identity();
      this.projectile = this.cork;
    } else {
      // Capsule couronne : elle s'envole elle-même, autour de son centre.
      this.capHome = { parent: this.cap.parent, position: this.cap.position.clone() };
      this.capPivot.position.set(0, this.baseY + this.capCentre.y, 0);
      this.capPivot.quaternion.identity();
      this.capPivot.add(this.cap);
      this.cap.position.set(0, -this.capCentre.y, 0);
      cs.half = 0.01 * H;
      this.projectile = this.capPivot;
    }
    cs.pos.copy(this.projectile.position);
    const speed = (0.6 + this.params.corkSpeed * Math.sqrt(pr) * (0.9 + 0.2 * this.rnd())) * this.scale;
    cs.vel.copy(this.direction(this.params.tilt + 12, 6, new Vector3())).multiplyScalar(speed);
    cs.w.set(this.rnd() - 0.5, this.rnd() - 0.5, this.rnd() - 0.5).normalize().multiplyScalar(18 + 20 * pr);
    cs.flying = true;
  }

  private stepCork(h: number): void {
    const cs = this.corkState, obj = this.projectile;
    if (!cs.flying || !obj) return;
    cs.vel.y -= this.G * h;
    const sp = cs.vel.length();
    cs.vel.multiplyScalar(1 / (1 + 0.004 * sp * h * this.scale));
    cs.pos.addScaledVector(cs.vel, h);
    const wl = cs.w.length();
    if (wl > 1e-4) { this.dq.setFromAxisAngle(cs.w.clone().divideScalar(wl), wl * h); obj.quaternion.premultiply(this.dq); }
    const fy = this.floorAt(cs.pos.x, cs.pos.z) + cs.half;
    if (cs.pos.y < fy) {
      cs.pos.y = fy;
      if (cs.vel.y < 0) cs.vel.y = -cs.vel.y * 0.32;
      cs.vel.x *= 0.62; cs.vel.z *= 0.62; cs.w.multiplyScalar(0.55);
      if (cs.vel.length() < 0.25 * this.scale) { cs.flying = false; cs.vel.set(0, 0, 0); }
    }
    // Hors du décor (au-delà du mur ou très loin) : le bouchon disparaît du plan, on cesse de le suivre.
    if (Math.abs(cs.pos.x) > 25 || Math.abs(cs.pos.z) > 25) cs.flying = false;
    obj.position.copy(cs.pos);
  }

  private spawnPuffs(pr: number): void {
    if (pr <= 0.02) return;
    const y = this.baseY + this.top + 0.01 * this.H, d = new Vector3();
    for (let i = 0; i < 6; i++) {
      this.direction(this.params.tilt, 22, d);
      const v = (1.2 + 2 * this.rnd()) * this.scale * Math.sqrt(pr);
      const r0 = this.rBore * (0.7 + 0.4 * this.rnd());
      this.puffs.push({ x: 0, y, z: 0, vx: d.x * v, vy: d.y * v, vz: d.z * v, r0, r: r0, age: 0, life: 0.28 + 0.25 * this.rnd() });
    }
  }

  private stepPuffs(h: number): void {
    for (let i = this.puffs.length - 1; i >= 0; i--) {
      const q = this.puffs[i]!;
      q.age += h;
      if (q.age >= q.life) { this.puffs.splice(i, 1); continue; }
      const damp = Math.exp(-h * 9);
      q.vx *= damp; q.vy *= damp; q.vz *= damp;
      q.x += q.vx * h; q.y += q.vy * h; q.z += q.vz * h;
      q.r = q.r0 * (1 + 3.5 * Math.sqrt(q.age / q.life));
    }
  }

  private alloc(): Particle | null {
    const i = this.freeList.pop();
    if (i === undefined) return null;
    const p = this.pool[i]!;
    p.age = 0; p.trail = 0; p.s = 0; p.seed = this.rnd(); p.liq = false;
    const C = this.profile.clump;
    if (this.clump.left-- <= 0) this.clump = { id: this.clump.id + 1, seed: this.rnd(), left: C[0] + Math.floor((C[1] - C[0]) * this.rnd()) };
    p.clump = this.clump.id; p.cseed = this.clump.seed;
    this.emitted++;
    return p;
  }

  private kill(i: number): void {
    const p = this.pool[i]!;
    if (p.state === DEAD) return;
    p.state = DEAD;
    this.freeList.push(i);
  }

  private radiusMM(lo: number, hi: number): number {
    // Log-uniforme : beaucoup de petits paquets, quelques gros.
    return Math.exp(Math.log(lo) + (Math.log(hi) - Math.log(lo)) * this.rnd()) * MM * this.scale * this.params.size;
  }

  private emitJet(v: number, mist: boolean): void {
    const p = this.alloc();
    if (!p) return;
    const d = this.direction(this.params.tilt, mist ? 12 : 11, new Vector3());
    const a = TWO_PI * this.rnd(), q = this.rBore * 0.85 * Math.sqrt(this.rnd());
    p.state = AIR; p.mist = mist;
    p.r0 = p.r = mist ? this.radiusMM(R_MIST_MM[0], R_MIST_MM[1]) / this.params.size : this.radiusMM(R_JET_MM[0], R_JET_MM[1]);
    p.x = q * Math.sin(a); p.z = q * Math.cos(a); p.y = this.baseY + this.top + 0.3 * p.r;
    const s = v * (0.85 + 0.3 * this.rnd()) * (mist ? 1.3 : 1);
    p.vx = d.x * s; p.vy = d.y * s; p.vz = d.z * s;
  }

  /** Goutte de liquide du jet : plus petite, plus rapide et plus dispersée que la mousse, presque sans traînée. */
  private emitLiquid(v: number): void {
    const p = this.alloc();
    if (!p) return;
    const d = this.direction(this.params.tilt, 9, new Vector3());
    const a = TWO_PI * this.rnd(), q = this.rBore * 0.85 * Math.sqrt(this.rnd());
    p.state = AIR; p.mist = false; p.liq = true;
    p.r0 = p.r = this.radiusMM(R_LIQ_MM[0], R_LIQ_MM[1]) / this.params.size;
    p.x = q * Math.sin(a); p.z = q * Math.cos(a); p.y = this.baseY + this.top + 0.3 * p.r;
    const s = v * (0.95 + 0.35 * this.rnd());
    p.vx = d.x * s; p.vy = d.y * s; p.vz = d.z * s;
  }

  private emitOverflow(): void {
    const p = this.alloc();
    if (!p) return;
    const a = TWO_PI * this.rnd(), q = this.rBore * (0.4 + 0.5 * this.rnd());
    p.state = AIR; p.mist = false;
    // La pression retombe : le débordement tardif sort en paquets plus petits.
    p.r0 = p.r = this.radiusMM(R_JET_MM[0], R_JET_MM[1] * 1.1) * (0.45 + 0.55 * Math.exp(-this.T / this.plan.tauO));
    p.x = q * Math.sin(a); p.z = q * Math.cos(a); p.y = this.baseY + this.top + 0.6 * p.r;
    // La mousse pousse vers le haut et déborde : elle suinte, à peine vers l'extérieur.
    const out = (0.04 + 0.1 * this.rnd()) * this.scale, up = (0.02 + 0.08 * this.rnd()) * this.scale;
    p.vx = Math.sin(a) * out; p.vz = Math.cos(a) * out; p.vy = up;
  }

  private step(h: number): void {
    const T0 = this.T, T1 = (this.T += h), P = this.plan;
    // Émission : intégrales exactes des débits exponentiels sur le pas.
    // Fin nette après quelques constantes de temps : sinon la queue de l'exponentielle sort encore un paquet isolé de
    // temps en temps, bien après que le goulot a fini de mousser.
    if (T1 < 5 * P.tauJ) {
      const f = Math.exp(-T0 / P.tauJ) - Math.exp(-T1 / P.tauJ);
      this.acc.jet += P.jet * f;
      this.acc.liq += P.liq * f;
    }
    if (T1 < 4 * P.tauO) this.acc.over += P.over * (Math.exp(-T0 / P.tauO) - Math.exp(-T1 / P.tauO)) * smooth(0.05, 0.4, T1);
    if (T0 < 0.05) this.acc.mist += P.mist * (Math.min(T1, 0.05) - T0) / 0.05;
    const v = P.v0 * Math.exp(-T1 / (2 * P.tauJ));
    for (; this.acc.mist >= 1; this.acc.mist--) this.emitJet(v, true);
    for (; this.acc.jet >= 1; this.acc.jet--) this.emitJet(v, false);
    for (; this.acc.over >= 1; this.acc.over--) this.emitOverflow();
    for (; this.acc.liq >= 1; this.acc.liq--) this.emitLiquid(v);

    this.stepCork(h);
    this.stepPuffs(h);

    const pool = this.pool;
    for (let i = 0; i < pool.length; i++) {
      const p = pool[i]!;
      if (p.state === DEAD) continue;
      p.age += h;
      if (p.state === AIR) this.stepAir(i, p, h);
      else if (p.state === FILM) this.stepFilm(i, p, h);
      else this.stepFloor(i, p, h);
    }
  }

  /**
   * Cohésion des paquets en vol : lissage des vitesses (XSPH) et ressort vers 0,5 × la somme des rayons. Les sphères se
   * recouvrent : vues ensemble, elles font une masse de mousse et non des billes.
   */
  private cohesion(h: number): void {
    const head = this.hashHead, next = this.hashNext, cs = this.cell, pool = this.pool;
    head.fill(-1);
    const key = (ix: number, iy: number, iz: number): number => (Math.imul(ix, 73856093) ^ Math.imul(iy, 19349663) ^ Math.imul(iz, 83492791)) & (HASH_SIZE - 1);
    for (let i = 0; i < pool.length; i++) {
      const p = pool[i]!;
      if (p.state !== AIR || p.mist || p.liq) continue;
      const k = key(Math.floor(p.x / cs), Math.floor(p.y / cs), Math.floor(p.z / cs));
      next[i] = head[k]!; head[k] = i;
    }
    const cv = Math.min(0.5, 10 * h);
    for (let i = 0; i < pool.length; i++) {
      const a = pool[i]!;
      if (a.state !== AIR || a.mist || a.liq) continue;
      const ix = Math.floor(a.x / cs), iy = Math.floor(a.y / cs), iz = Math.floor(a.z / cs);
      for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (let dz = -1; dz <= 1; dz++) {
        for (let j = head[key(ix + dx, iy + dy, iz + dz)]!; j >= 0; j = next[j]!) {
          if (j <= i) continue;
          const b = pool[j]!;
          const ex = b.x - a.x, ey = b.y - a.y, ez = b.z - a.z;
          const d2 = ex * ex + ey * ey + ez * ez, R = a.r + b.r, reach = 1.5 * R;
          if (d2 >= reach * reach || d2 < 1e-12) continue;
          // La colonne reste d'un tenant près du goulot, puis se brise en amas : entre amas, la cohésion s'éteint avec
          // l'âge ; dans un amas, elle reste (la mousse se tient).
          const tie = a.clump === b.clump ? 1 : Math.exp(-Math.min(a.age, b.age) / BREAKUP_S);
          const d = Math.sqrt(d2), w = (1 - d / reach) * tie;
          // Vitesses : chacun va vers la moyenne de la paire, pondéré par la proximité.
          const c = 0.5 * cv * w;
          const ux = (b.vx - a.vx) * c, uy = (b.vy - a.vy) * c, uz = (b.vz - a.vz) * c;
          a.vx += ux; a.vy += uy; a.vz += uz; b.vx -= ux; b.vy -= uy; b.vz -= uz;
          // Positions : ressort vers la distance de repos, ferme en compression, faible en traction (sinon le jet se
          // ramasse en quelques boules détachées du goulot).
          const stretch = d - 0.5 * R;
          const corr = stretch * (stretch < 0 ? 0.2 : 0.025) * w / d;
          a.x += ex * corr; a.y += ey * corr; a.z += ez * corr;
          b.x -= ex * corr; b.y -= ey * corr; b.z -= ez * corr;
        }
      }
    }
  }

  private stepAir(i: number, p: Particle, h: number): void {
    p.vy -= this.G * h;
    // Turbulence du jet : poussée latérale lente, propre à chaque paquet (le panache s'ouvre au lieu de rester un cordon).
    if (!p.mist && !p.liq) {
      const k = TURB * this.G * h, ph = p.cseed * 97;
      p.vx += k * Math.sin(ph + p.age * 7.1); p.vz += k * Math.cos(1.7 * ph + p.age * 6.3);
    }
    const sp = Math.hypot(p.vx, p.vy, p.vz);
    const k = (DRAG / this.scale) * (R_REF_MM * MM * this.scale / p.r) * (p.mist ? 0.5 : p.liq ? 0.25 : 1);
    const damp = 1 / (1 + k * sp * h);
    p.vx *= damp; p.vy *= damp; p.vz *= damp;
    p.x += p.vx * h; p.y += p.vy * h; p.z += p.vz * h;
    // Gouttelettes : elles s'évaporent dans l'air.
    if (p.mist) { p.r = p.r0 * Math.max(0, 1 - p.age / 0.7); if (p.r <= 0.2 * p.r0) { this.kill(i); return; } }

    const yb = p.y - this.baseY, rho = Math.hypot(p.x, p.z);
    if (yb >= -0.01 && yb <= this.top + 0.5 * p.r) {
      const R = yb > this.top ? this.rTop : this.radiusAt(yb);
      if (rho < R + 0.5 * p.r) {
        // Au-dessus de l'alésage : un paquet qui retombe rentre dans la bouteille ; un paquet qui sort continue.
        if (yb > this.top - 0.02 * this.H && rho < this.rBore) { if (p.vy < 0) this.kill(i); return; }
        if (p.mist) { this.kill(i); return; }
        this.toFilm(p, Math.min(yb, this.top - 1e-4));
        return;
      }
    }
    const fy = this.floorAt(p.x, p.z);
    if (p.y - 0.35 * p.r < fy) {
      if (p.mist) { this.kill(i); return; }
      this.toFloor(p, fy);
      return;
    }
    if (Math.abs(p.x) > 14 || Math.abs(p.z) > 14 || p.y < -0.5) this.kill(i);
  }

  private toFilm(p: Particle, yb: number): void {
    p.state = FILM;
    p.phi = Math.atan2(p.x, p.z);
    p.yb = yb;
    p.s = Math.max(0, -p.vy) * 0.25;
    p.trail = 0;
  }

  private toFloor(p: Particle, fy: number): void {
    p.state = FLOOR;
    p.fy = fy;
    p.y = fy + 0.2 * p.r;
    p.vx *= 0.3; p.vz *= 0.3; p.vy = 0;
    p.trail = 0;                                   // au sol : âge depuis l'impact (étalement, coalescence)
  }

  private stepFilm(i: number, p: Particle, h: number): void {
    const Rp = this.slopeAt(p.yb), L = Math.sqrt(1 + Rp * Rp), ny = -Rp / L;
    const R = this.radiusAt(p.yb);
    // Surplomb (arrondi du pied) : la mousse se décroche et tombe.
    if (ny < -0.4) {
      const nr = 1 / L, rho = R + 0.6 * p.r;
      p.state = AIR;
      p.x = rho * Math.sin(p.phi); p.z = rho * Math.cos(p.phi); p.y = this.baseY + p.yb;
      const tr = -Rp / L, ty = -1 / L;
      p.vx = (tr * p.s + nr * 0.05 * this.scale) * Math.sin(p.phi); p.vz = (tr * p.s + nr * 0.05 * this.scale) * Math.cos(p.phi); p.vy = ty * p.s;
      return;
    }
    // Vitesse limite ∝ rayon (mousse) ou √rayon (filet de liquide), × pente (1/L : composante de la gravité le long du profil).
    const rr = p.r / (R_REF_MM * MM * this.scale);
    const target = (p.liq ? LIQ_FILM_V * Math.sqrt(rr) : this.profile.filmV * rr) * this.scale / L;
    p.s += (target - p.s) * Math.min(1, h * 6);
    p.yb -= (p.s * h) / L;
    p.trail += p.s * h;
    // Méandres : les filets dévient un peu, chacun à sa façon.
    p.phi += (Math.sin(p.seed * 40 + this.T * 1.3) * 0.06 * p.s * h) / Math.max(R, 0.01);
    p.r *= Math.exp(-h / (p.liq ? LIQ_FILM_S : this.params.hold * 1.6));
    if (p.r < 0.3 * p.r0) {
      // La mousse effondrée redevient liquide : un filet qui continue de couler.
      if (p.liq) { this.kill(i); return; }
      this.toLiquid(p);
    }
    if (p.yb <= 0.003 * this.H) {
      const rho = this.radiusAt(0) + 0.6 * p.r;
      p.x = rho * Math.sin(p.phi); p.z = rho * Math.cos(p.phi);
      p.vx = Math.sin(p.phi) * p.s * 0.5; p.vz = Math.cos(p.phi) * p.s * 0.5;
      this.toFloor(p, this.baseY);
      return;
    }
    const rho = R + 0.42 * p.r;
    p.x = rho * Math.sin(p.phi); p.z = rho * Math.cos(p.phi); p.y = this.baseY + p.yb;
    // Trace sur le verre : la mousse essuie la buée ; de temps en temps, une goutte reste et coule.
    if (p.trail > 0.04 * this.H) {
      p.trail = 0;
      const drop = this.dropBudget >= 1 && this.rnd() < (p.liq ? 0.7 : 0.15 + 0.5 * this.profile.wet);
      if (drop) this.dropBudget -= 1;
      if (!this.filmPending || drop) {
        this.filmPending = { u: ((p.phi / TWO_PI) + 1) % 1, v: this.lookup(this.vs, p.yb), r: p.r, drop };
      }
    }
  }

  private stepFloor(i: number, p: Particle, h: number): void {
    const damp = Math.exp(-5 * h);
    p.trail += h;
    p.vx *= damp; p.vz *= damp;
    p.x += p.vx * h; p.z += p.vz * h;
    const fy = this.floorAt(p.x, p.z);
    p.fy = fy;
    let rho = Math.hypot(p.x, p.z);
    if (fy === this.baseY) {
      const R0 = this.radiusAt(0) + 0.5 * p.r;
      if (rho < R0) { const k = R0 / Math.max(rho, 1e-6); p.x *= k; p.z *= k; rho = R0; }
    }
    const r1 = p.r * Math.exp(-h / (p.liq ? LIQ_FLOOR_S : this.params.hold));
    if (!p.liq && fy === this.baseY && rho < 0.8) {
      const ref = R_REF_MM * MM * this.scale;
      this.puddleAcc += PUDDLE_PER_REF * (0.4 + this.profile.wet) * (p.r ** 3 - r1 ** 3) / ref ** 3;
    }
    p.r = r1;
    // Une flaque de liquide est une pellicule posée sur le socle (hauteur fixe, au-dessus du vernis).
    p.y = fy + (p.liq ? 0.002 : 0.2 * p.r);
    if (p.r < 0.3 * p.r0) {
      // La mousse effondrée laisse une flaque de la couleur de la boisson ; la flaque, elle, finit par sécher.
      if (p.liq) this.kill(i); else { this.toLiquid(p); p.trail = 0; }
    }
  }

  /** Paquet de mousse effondré → le liquide qu'il contenait (même place, même état). */
  private toLiquid(p: Particle): void {
    p.liq = true;
    p.r0 = p.r = Math.max(R_LIQ_MM[0] * MM * this.scale, LIQ_FROM_FOAM * p.r0);
  }

  /** Demi-largeur d'une tache au sol (mousse ou flaque), après étalement. */
  private floorWidth(p: Particle): number {
    return p.r * (1.3 + ((p.liq ? LIQ_SPREAD : SPREAD_MAX) - 1.3) * this.floorSpread(p));
  }

  /** Étalement d'un paquet au sol (0 à l'impact, 1 après SPREAD_S). */
  private floorSpread(p: Particle): number { return smooth(0, SPREAD_S, p.trail); }

  /**
   * Coalescence au sol : deux taches qui se touchent (bords à moins de 1,3 × la somme des demi-largeurs) se rapprochent
   * jusqu'à se recouvrir à moitié. Les éclaboussures voisines se rejoignent en nappes au lieu de rester des pastilles.
   * Seulement dans les MERGE_S secondes après l'impact (ensuite la mousse ne bouge plus) ; grille de hachage 2D. Mousse
   * seulement : les flaques de liquide s'étalent sans se déplacer.
   */
  private mergeFloor(h: number): void {
    const head = this.hashHead, next = this.hashNext, pool = this.pool;
    const cs = 2 * 1.3 * SPREAD_MAX * R_JET_MM[1] * 1.1 * MM * this.scale * this.params.size;
    const key = (ix: number, iz: number): number => (Math.imul(ix, 73856093) ^ Math.imul(iz, 83492791)) & (HASH_SIZE - 1);
    head.fill(-1);
    let any = false;
    for (let i = 0; i < pool.length; i++) {
      const p = pool[i]!;
      if (p.state !== FLOOR || p.liq || p.trail > MERGE_S) continue;
      const k = key(Math.floor(p.x / cs), Math.floor(p.z / cs));
      next[i] = head[k]!; head[k] = i; any = true;
    }
    if (!any) return;
    const pull = Math.min(1, 3 * h);
    for (let i = 0; i < pool.length; i++) {
      const a = pool[i]!;
      if (a.state !== FLOOR || a.liq || a.trail > MERGE_S) continue;
      const ix = Math.floor(a.x / cs), iz = Math.floor(a.z / cs);
      const wa = this.floorWidth(a);
      let seen = 0;
      for (let dx = -1; dx <= 1; dx++) for (let dz = -1; dz <= 1; dz++) {
        for (let j = head[key(ix + dx, iz + dz)]!; j >= 0 && seen < MAX_NEIGHBOURS; j = next[j]!) {
          if (j <= i) continue;
          seen++;
          const b = pool[j]!;
          if (b.fy !== a.fy) continue;
          const ex = b.x - a.x, ez = b.z - a.z, d = Math.hypot(ex, ez);
          const W = wa + this.floorWidth(b);
          if (d >= 1.3 * W || d < 1e-6) continue;
          // Vers la moitié de recouvrement (d = W/2), le plus léger bouge le plus.
          const gap = d - 0.5 * W;
          if (gap <= 0) continue;
          const ma = a.r ** 3, mb = b.r ** 3, m = ma + mb;
          const c = (gap * pull * (1 - d / (1.3 * W))) / d;
          a.x += ex * c * (mb / m); a.z += ez * c * (mb / m);
          b.x -= ex * c * (ma / m); b.z -= ez * c * (ma / m);
        }
      }
    }
  }

  /** Colonne de mousse dans la bouteille et liquide qui baisse du volume sorti. */
  private updateMedium(): void {
    if (this.settled) return;
    const P = this.plan, T = this.T;
    const planned = Math.max(1, P.jet + P.over + P.liq);
    const out = Math.min(1, Math.max(0, this.emitted - P.mist) / planned);
    const liq0 = this.fill0 - this.foam0;
    // Le liquide baisse au fur et à mesure que la mousse sort (le volume sorti est du liquide moussé) : fraction `loss`
    // de la colonne de liquide au-dessus du fond, à pleine secousse et pleine pression.
    const lost = this.profile.loss * Math.min(1, this.shakeAtPop) * this.params.pressure * out;
    const liq = liq0 - lost * Math.max(0, liq0 - 0.03 * this.H);
    const rise = smooth(0, 0.15, T);
    const gush = Math.min(1, 1.6 * Math.max(Math.exp(-T / (1.2 * P.tauO)), Math.exp(-T / P.tauJ)));
    const k = P.jet + P.over > 1 ? rise * gush : 0;
    const top = liq + this.foam0 + (this.top - (liq + this.foam0)) * k;
    this.lastMedium = { top: this.baseY + top, thickness: top - liq, k };
    this.hooks.onMedium?.(this.baseY + top, top - liq, k);
    if (k < 0.002 && T > 1) this.settled = true;
  }

  // ================================================================ rendu
  private write(): void {
    const arr = this.mesh.instanceMatrix.array as Float32Array, fa = this.attr.array as Float32Array, ma = this.massAttr.array as Float32Array;
    // Centres des amas en vol (normale de masse).
    const centres = new Map<number, [number, number, number, number]>();
    for (const p of this.pool) {
      if (p.state !== AIR || p.mist || p.liq) continue;
      const c = centres.get(p.clump);
      if (c) { c[0] += p.x; c[1] += p.y; c[2] += p.z; c[3]++; } else centres.set(p.clump, [p.x, p.y, p.z, 1]);
    }
    let n = 0;
    const ax = new Vector3(), bx = new Vector3(), cx = new Vector3();
    for (const p of this.pool) {
      if (p.state === DEAD || p.liq) continue;
      const grow = Math.min(1, 0.3 + p.age / 0.05), r = p.r * grow;
      let sa = r, sb = r, sc = r, wet = 0, soft = 0;
      if (p.state === AIR) {
        const sp = Math.hypot(p.vx, p.vy, p.vz);
        if (sp > 1e-4) ax.set(p.vx / sp, p.vy / sp, p.vz / sp); else ax.set(0, 1, 0);
        // Étirement dans le sens de la vitesse : ≈ le chemin parcouru en 1/120 s, borné.
        sa = r * (1 + Math.min(p.mist ? 3 : 0.35, (sp / 120) / r));
        const ref = Math.abs(ax.y) < 0.9 ? cx.set(0, 1, 0) : cx.set(1, 0, 0);
        bx.crossVectors(ref, ax).normalize(); cx.crossVectors(ax, bx);
      } else if (p.state === FILM) {
        const Rp = this.slopeAt(p.yb), L = Math.sqrt(1 + Rp * Rp), sn = Math.sin(p.phi), cs = Math.cos(p.phi);
        ax.set((sn * 1) / L, -Rp / L, (cs * 1) / L);           // normale au verre
        bx.set(cs, 0, -sn);                                       // autour de l'axe
        cx.crossVectors(ax, bx);                                  // le long du profil
        sa = r * 0.4; sb = r * 1.7; sc = r * 1.9; wet = 0.6; soft = 1;
      } else {
        ax.set(0, 1, 0); bx.set(0, 0, 1); cx.set(1, 0, 0);          // repère direct (y × z = x)
        // Étalement après l'impact : la flaque de mousse s'élargit et s'aplatit.
        const k = this.floorSpread(p);
        sa = r * (0.38 - 0.14 * k); sb = sc = r * (1.3 + (SPREAD_MAX - 1.3) * k); wet = 1; soft = 1;
      }
      const o = n * 16;
      arr[o] = ax.x * sa; arr[o + 1] = ax.y * sa; arr[o + 2] = ax.z * sa; arr[o + 3] = 0;
      arr[o + 4] = bx.x * sb; arr[o + 5] = bx.y * sb; arr[o + 6] = bx.z * sb; arr[o + 7] = 0;
      arr[o + 8] = cx.x * sc; arr[o + 9] = cx.y * sc; arr[o + 10] = cx.z * sc; arr[o + 11] = 0;
      arr[o + 12] = p.x; arr[o + 13] = p.y; arr[o + 14] = p.z; arr[o + 15] = 1;
      const f = n * 4;
      fa[f] = p.r0; fa[f + 1] = p.seed * 100; fa[f + 2] = wet; fa[f + 3] = soft;
      if (p.state === AIR) {
        const c = p.mist ? undefined : centres.get(p.clump);
        // Amas d'un seul paquet, ou gouttelette : normale de la sphère.
        if (c && c[3] > 1) { ma[f] = c[0] / c[3]; ma[f + 1] = c[1] / c[3]; ma[f + 2] = c[2] / c[3]; ma[f + 3] = 0.65; }
        else { ma[f] = p.x; ma[f + 1] = p.y; ma[f + 2] = p.z; ma[f + 3] = 0; }
      } else if (p.state === FILM) {
        // Point de l'axe sur la normale du verre : y + ρ·R'.
        const rho = Math.hypot(p.x, p.z);
        ma[f] = 0; ma[f + 1] = p.y + rho * this.slopeAt(p.yb); ma[f + 2] = 0; ma[f + 3] = 0.75;
      } else {
        ma[f] = p.x; ma[f + 1] = p.y - 1; ma[f + 2] = p.z; ma[f + 3] = 0.9;
      }
      n++;
    }
    this.mesh.count = n;
    this.mesh.instanceMatrix.needsUpdate = true;
    this.attr.needsUpdate = true;
    this.massAttr.needsUpdate = true;
    this.writeLiquid(ax, bx, cx);

    const pa = this.puffMesh.instanceMatrix.array as Float32Array, po = this.puffAttr.array as Float32Array;
    let m = 0;
    for (const q of this.puffs) {
      if (m >= 8) break;
      const o = m * 16;
      pa.fill(0, o, o + 16);
      pa[o] = q.r; pa[o + 5] = q.r; pa[o + 10] = q.r;
      pa[o + 12] = q.x; pa[o + 13] = q.y; pa[o + 14] = q.z; pa[o + 15] = 1;
      po[m] = this.profile.plume.opacity * (1 - q.age / q.life) ** 1.5;
      m++;
    }
    this.puffMesh.count = m;
    this.puffMesh.instanceMatrix.needsUpdate = true;
    this.puffAttr.needsUpdate = true;
  }

  /**
   * Liquide : gouttes étirées dans le sens de la vitesse (en vol), filets plats et allongés le long du profil (verre),
   * pellicules étalées (sol). Mêmes repères que la mousse (axe x de la géométrie = normale de la surface).
   */
  private writeLiquid(ax: Vector3, bx: Vector3, cx: Vector3): void {
    const arr = this.liquidMesh.instanceMatrix.array as Float32Array, la = this.liqAttr.array as Float32Array;
    let n = 0;
    for (const p of this.pool) {
      if (p.state === DEAD || !p.liq) continue;
      const r = p.r;
      let sa = r, sb = r, sc = r, soft = 0;
      if (p.state === AIR) {
        const sp = Math.hypot(p.vx, p.vy, p.vz);
        if (sp > 1e-4) ax.set(p.vx / sp, p.vy / sp, p.vz / sp); else ax.set(0, 1, 0);
        sa = r * (1 + Math.min(4, (sp / 120) / r));
        const ref = Math.abs(ax.y) < 0.9 ? cx.set(0, 1, 0) : cx.set(1, 0, 0);
        bx.crossVectors(ref, ax).normalize(); cx.crossVectors(ax, bx);
      } else if (p.state === FILM) {
        const Rp = this.slopeAt(p.yb), L = Math.sqrt(1 + Rp * Rp), sn = Math.sin(p.phi), cs = Math.cos(p.phi);
        ax.set(sn / L, -Rp / L, cs / L); bx.set(cs, 0, -sn); cx.crossVectors(ax, bx);
        sa = r * 0.18; sb = r * 1.1; sc = r * (1.6 + Math.min(2, p.s / Math.max(r, 1e-4) * 0.05)); soft = 1;
      } else {
        ax.set(0, 1, 0); bx.set(0, 0, 1); cx.set(1, 0, 0);
        sa = r * 0.04; sb = sc = this.floorWidth(p); soft = 1;
      }
      const o = n * 16;
      arr[o] = ax.x * sa; arr[o + 1] = ax.y * sa; arr[o + 2] = ax.z * sa; arr[o + 3] = 0;
      arr[o + 4] = bx.x * sb; arr[o + 5] = bx.y * sb; arr[o + 6] = bx.z * sb; arr[o + 7] = 0;
      arr[o + 8] = cx.x * sc; arr[o + 9] = cx.y * sc; arr[o + 10] = cx.z * sc; arr[o + 11] = 0;
      arr[o + 12] = p.x; arr[o + 13] = p.y; arr[o + 14] = p.z; arr[o + 15] = 1;
      la[n * 4] = soft;
      n++;
    }
    this.liquidMesh.count = n;
    this.liquidMesh.instanceMatrix.needsUpdate = true;
    this.liqAttr.needsUpdate = true;
  }
}
