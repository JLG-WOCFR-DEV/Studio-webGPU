// Studio : décor photographique pour un objet de verre posé sur un socle.
//   - cyclorama rose : sol qui remonte en mur par un quart de cylindre (rayon 1,5 m), sans texture ;
//   - socle noir laqué, légèrement surélevé, avec une flaque au pied de l'objet (C15 : anneau mouillé, gouttelettes) ;
//   - environnement PMREM (cyclorama simplifié + 3 boîtes à lumière émissives) : c'est lui qui fait les reflets ;
//   - deux RectAreaLight aux positions des boîtes gauche et droite (lumière directe cohérente avec les reflets) ;
//   - rétroéclairage : disque émissif chaud encastré dans le socle + SpotLight vers le haut, sans ombre.
// Unités : mètres. Le socle est en y = 0 ; son dessus est `socleTop`. L'objet posé (bouteille de 1 m) a sa base à
// `socleTop` ; les lumières visent son centre `targetY = socleTop + objectHeight / 2`.
import {
  Color, Group, Mesh, Scene, Vector2, Vector3, Vector4, BufferGeometry, Float32BufferAttribute, CylinderGeometry, CircleGeometry,
  PlaneGeometry, PMREMGenerator, MeshBasicNodeMaterial, MeshStandardNodeMaterial, MeshPhysicalNodeMaterial,
  RectAreaLight, RectAreaLightNode, SpotLight, DoubleSide, DataTexture, LinearFilter, NoBlending, QuadMesh,
  type ColorRepresentation, type Texture, type CubeRenderTarget, type WebGPURenderer, type Material, type Node,
} from 'three/webgpu';
import {
  Fn, If, uniform, renderGroup, texture, uv, normalLocal, normalView, materialColor, materialRoughness, transformNormalToView,
  vec2, vec3, vec4, float, floor, fract, sin, dot, sqrt, exp, length, max, min, clamp, select, smoothstep, step, mix, normalize,
  normalMap, abs,
} from 'three/tsl';
import { RectAreaLightTexturesLib } from 'three/addons/lights/RectAreaLightTexturesLib.js';
import { createOverflow, mulberry32, type Overflow } from './overflow.js';

/**
 * Couleur du cyclorama, rugosité 0,9. Choisie pour le rendu à l'écran (après tone mapping) : mur au milieu
 * ≈ rgb(120, 75, 72), vieux rose moins saturé que #b46a63 (qui donnait ≈ rgb(169, 94, 85)).
 */
const CYCLORAMA_COLOR = 0xb67971;
/**
 * Gain de la radiance du cyclorama dans l'environnement PMREM (approximation : le cyclorama n'y est pas éclairé).
 * 0,5 : le reflet rose du cyclorama sur le socle reste discret, les reflets nets viennent des boîtes.
 */
const ENV_CYCLORAMA_GAIN = 0.5;
/** Rayon du quart de cylindre qui relie le sol au mur (m). */
const COVE_RADIUS = 1.5;
/** Étendue du cyclorama : sol jusqu'à z = FRONT_Z, mur jusqu'à y = WALL_TOP, largeur ±WIDTH/2. */
const FRONT_Z = 10;
const WALL_TOP = 8;
const WIDTH = 16;
export const SOCLE_RADIUS = 1.5;
const SOCLE_HEIGHT = 0.04;
/** Début du quart de cylindre : 0,35 m derrière le bord arrière du socle (≥ 0,3 m demandé). */
const COVE_START_Z = -SOCLE_RADIUS - 0.35;
/** Dessus du socle : y où repose l'objet. */
export const SOCLE_TOP = SOCLE_HEIGHT;
/** Couleur du disque de rétroéclairage (#ffd7a0). */
const BACKLIGHT_COLOR = 0xffd7a0;
/** Intensité de la SpotLight à « rétroéclairage = 1 » (candela, décroissance quadratique). Réglage sous la sphère. */
const SPOT_BASE = 0.05;

/**
 * Boîtes à lumière : position, taille (m), intensité de l'environnement. Les deux premières (gauche, droite) ont
 * aussi une RectAreaLight de mêmes position, taille et intensité. Le plafonnier n'existe que dans l'environnement.
 */
export const LIGHT_BOXES = [
  // Boîte gauche : centre (−2 ; 1,1 ; −0,4), hauteur 2 m. Abaissée et reculée pour que son reflet sur le socle tombe
  // dans la vue, devant la bouteille, à gauche (géométrie du miroir, caméra de la scène « bouteille »). Intensité inchangée.
  { name: 'gauche', pos: [-2.0, 1.1, -0.4] as const, w: 0.7, h: 2.0, intensity: 6, rect: true },
  { name: 'droite', pos: [1.9, 1.4, -0.2] as const, w: 0.14, h: 2.4, intensity: 4, rect: true },
  { name: 'plafonnier', pos: [0, 3.4, 0.4] as const, w: 1.6, h: 1.6, intensity: 2, rect: false },
] as const;

export interface StageOptions {
  /** Rayon du disque de rétroéclairage (m) : rayon d'appui du fond de la bouteille. Défaut 0,10. */
  backlightRadius?: number;
  /** Hauteur de l'objet posé sur le socle (m) : les lumières visent son centre (socleTop + h/2). Défaut 1,0 (bouteille). */
  objectHeight?: number;
  /** Couleur du cyclorama (fond). Défaut #b46a63. */
  background?: ColorRepresentation;
  /** Largeur du cyclorama (m), ouvert sur les côtés : à élargir pour les plans de biais. Défaut 16. */
  cycloramaWidth?: number;
  /** Aspect du film d'eau de la flaque (C20). Absent ou valeurs par défaut : celui de C15, au bit près. */
  puddle?: PuddleLook;
  /** Capture PMREM dédiée au socle, à la hauteur de son dessus. Défaut false (aspect historique). */
  localFloorEnvironment?: boolean;
  /**
   * Boîtes à lumière en plus, dans un second environnement seulement (`highlightEnvironment`, pas de RectAreaLight) : à
   * donner en `envMap` aux matériaux qui doivent les refléter. `environment` (scène) ne change pas. Absent ou vide : pas
   * de second environnement.
   */
  envBoxes?: readonly EnvBox[];
  /** Gain du cyclorama dans le second environnement (× celui de `environment`). Défaut 1. */
  envCycloramaGain?: number;
  /**
   * Plaque à matière interchangeable (`Stage.setPlate`) : textures de couleur, rugosité et normale sur le socle, coupées
   * par un uniform tant qu'aucune n'est chargée. Absent : socle d'origine, graphe inchangé.
   */
  plate?: boolean;
}

/**
 * Matière de la plaque (`Stage.setPlate`). Couleur et rugosité multiplient les textures quand il y en a ; la couleur du
 * socle dans le second environnement (reflet de la plaque dans le verre) est `envColor`.
 */
export interface PlateLook {
  color: ColorRepresentation;
  roughness: number;
  metalness: number;
  /** Vernis : > 0 (un vernis nul changerait le graphe du matériau, donc une recompilation). */
  clearcoat: number;
  clearcoatRoughness: number;
  /** Textures (couleur sRGB, rugosité et normale OpenGL, linéaires) ou null (matière unie). */
  maps: { color: Texture; roughness: Texture; normal: Texture } | null;
  /** Répétitions des textures sur le diamètre du socle (3 m). */
  repeat: number;
  /** Couleur moyenne de la plaque, pour son reflet dans le verre (second environnement). */
  envColor: ColorRepresentation;
}

/** Boîte émissive de l'environnement : centre (m), largeur et hauteur (m), luminance (× blanc). Elle vise le centre de l'objet. */
export interface EnvBox {
  pos: readonly [number, number, number];
  w: number;
  h: number;
  intensity: number;
  /**
   * Diffuseur [0, 1] : part de la demi-largeur (et de la demi-hauteur) sur laquelle la luminance décroît jusqu'au bord
   * (smoothstep). 0 ou absent : bords nets ; 1 : luminance en cloche, maximale au centre seulement (reflet en tache douce).
   */
  soft?: number;
}

/**
 * Aspect du film d'eau (C20). Chaque champ absent garde la valeur de C15 : bord net (demi-largeur 6 mm), rugosité 0,04,
 * albédo 0,6, liseré du ménisque 12 mm de large à gain 1 ; `specular` (absent) ne touche pas au socle.
 */
export interface PuddleLook {
  /** Demi-largeur (m) de la transition du bord mouillé : plus grande, bord plus doux. Défaut 0,006. */
  edge?: number;
  /** Rugosité du film (0–1). Défaut 0,04. */
  roughness?: number;
  /** Albédo du film (facteur sur la couleur du socle). Défaut 0,6. */
  albedo?: number;
  /** Demi-largeur (m) du liseré lumineux du ménisque et de la lueur du rétroéclairage. Défaut 0,012. */
  rimWidth?: number;
  /** Gain du liseré (1 : valeur de C15). */
  rimGain?: number;
  /** Intensité spéculaire du film (0–1 et plus) : reflets du socle et des boîtes. Absent : pas de changement. */
  specular?: number;
  /** Ménisque du bord : demi-largeur (m) et hauteur (m) du bourrelet. Défauts 0,006 et 0,002 (C15). */
  meniscusWidth?: number;
  meniscusHeight?: number;
  /**
   * Le vernis (clearcoat) du socle suit la pente de l'eau. Le reflet net du socle vient de son vernis : sans cette option,
   * ménisque et gouttelettes ne perturbent que la couche de base (floue) et ne captent jamais un reflet net. Défaut false.
   */
  coatNormal?: boolean;
  /** Rayon de la flaque à volume saturé (m). Défaut 0,26 (C15). Ignoré par la flaque physique (pas de plafond). */
  maxRadius?: number;
  /**
   * Flaque physique : volume conservé à épaisseur d'équilibre (rayon sans plafond), ligne de contact accrochée au
   * séchage puis reculant par à-coups, flaque décentrée du côté où arrivent les coulures, débordement au bord du socle.
   * Absent : modèle de C15 (rayon plafonné, séchage exponentiel), graphe inchangé au bit près.
   */
  physics?: PuddlePhysics;
}

/** Réglages de la flaque physique (unités de la scène, quatre fois le réel). Valeurs par défaut : constantes FILM_*. */
export interface PuddlePhysics {
  /** Épaisseur d'équilibre du film (m) : la ligne de contact avance au-delà. Défaut 0,009. */
  thickness?: number;
  /** Volume d'une coulure (m³). Défaut 1,6e-4 (réglage artistique). */
  dripVolume?: number;
  /** Évaporation (m d'épaisseur par seconde). Défaut 9e-5. */
  evaporation?: number;
  /** Fraction de l'épaisseur d'équilibre sous laquelle la ligne décroche. Défaut 0,6. */
  recede?: number;
  /** Fraction de l'épaisseur d'équilibre retrouvée après un glissement de la ligne. Défaut 0,8. */
  slip?: number;
}

/** État du film d'eau (flaque physique). */
export interface PuddleFilm {
  /** Épaisseur moyenne (m) ; 0 sans flaque. */
  readonly thickness: number;
  /** Centre du disque mouillé (m) : x et z du socle. */
  readonly center: readonly [number, number];
  /** Rayon au-delà duquel l'eau déborde, pour le centre actuel (m). */
  readonly edgeRadius: number;
  /** Volume parti par le bord du socle (coulures), cumulé depuis le dernier `clear()`. */
  readonly overflow: number;
  /** Apport continu (coulures/s, `setInflow`). */
  readonly inflow: number;
  /**
   * Canaux de débordement : angle θ du bord (rad ; x = R·sin θ, z = R·cos θ) et force (1 pendant que l'eau passe, puis
   * décroît au séchage). Un canal mouille le dessus du socle jusqu'à l'arête et le flanc jusqu'au sol.
   */
  readonly channels: readonly { theta: number; strength: number }[];
  /** Gouttes du débordement (arête → flanc → sol). */
  readonly drops: Overflow;
}

export interface Backlight {
  /** Disque émissif encastré dans le socle, sous l'objet. */
  readonly disk: Mesh;
  /** SpotLight vers le haut, sans ombre, placée juste sous le socle. */
  readonly light: SpotLight;
  /** Intensité de référence = 1 ; 0 éteint. Pilote la couleur du disque et l'intensité de la SpotLight. */
  setIntensity(v: number): void;
  readonly intensity: number;
}

/** Taille (texels, carré) du masque de bruit du socle : bord irrégulier de la flaque (texture statique). */
export const PUDDLE_MASK_SIZE = 512;
/** Rayon de la flaque à volume saturé (m) : R(V) = PUDDLE_R_MAX · (1 − e^(−V / PUDDLE_V_SCALE)). */
const PUDDLE_R_MAX = 0.26;
/** Échelle du volume (coulures) : R croît vite au début, puis lentement. */
const PUDDLE_V_SCALE = 3;
/** Séchage : le volume décroît en e^(−t/τ), τ en secondes (≈ 70 s pour la moitié). */
const PUDDLE_TAU = 100;
/** Rayon d'effet au-delà du rayon nominal (m) : aucun effet de la flaque au-delà (mesuré par T56). */
const PUDDLE_REACH = 0.12;
/** Pas de la grille des gouttelettes (m) ; rayon des gouttes 0,1 à 0,3 pas. */
const PUDDLE_CELL = 0.02;
/**
 * Bourrelet de bord (ménisque) : demi-largeur (m) et hauteur (m). Échelle de la scène (bouteille de 1 m, quatre fois
 * le réel) : un ménisque de 0,5 mm réel donne 2 mm ici.
 */
const PUDDLE_RIM_W = 0.006;
const PUDDLE_RIM_H = 0.002;
/** Densité de gouttelettes à volume saturé (fraction des cellules). */
const PUDDLE_DENSITY = 0.55;
/** Distance (m) au-delà du bord sur laquelle les gouttelettes s'estompent. */
const PUDDLE_DROP_SPAN = 0.11;
/** Zone mouillée (C15) : rugosité et facteur d'albédo (linéaire) ; le reste du socle garde 0,15 et ×1. */
const WET_ROUGHNESS = 0.04;
const WET_ALBEDO = 0.6;
/** Socle : le disque de la face supérieure couvre 2 × SOCLE_RADIUS m en UV [0, 1]. */
const SOCLE_UV_SPAN = 2 * SOCLE_RADIUS;
/** Volume en dessous duquel la flaque est absente (évite les restes infinitésimaux). */
const PUDDLE_MIN_VOLUME = 1e-3;
/**
 * Lueur du rétroéclairage dans l'eau (C15, retouche) : la lumière du disque sort par le fond de la bouteille et se
 * diffuse latéralement dans le film d'eau au contact du pied. Émission = couleur du disque (qui porte déjà l'intensité
 * du rétroéclairage) × K × S, S = W × max(décroissance depuis le pied, ménisque) + 0,3 × gouttelettes. Rayon du pied
 * PUDDLE_FOOT_R (m), décroissance 5 cm. Hors flaque, S = 0 et l'émission reste celle du caustique.
 */
const PUDDLE_GLOW_K = 0.1;
const PUDDLE_FOOT_R = 0.1;
/**
 * Flaque physique : épaisseur d'équilibre du film (m). Eau posée sur un vernis (angle de contact ≈ 50°) :
 * h = 2·l_c·sin(θ/2) ≈ 2,3 mm avec la longueur capillaire l_c = 2,7 mm ; quatre fois plus à l'échelle de la scène.
 */
const FILM_THICKNESS = 0.009;
/** Volume d'une coulure (m³) : dix coulures couvrent le disque de C15 (rayon ≈ 0,26 m). Réglage artistique. */
const FILM_DRIP_VOLUME = 1.6e-4;
/**
 * Évaporation (m/s) : le film perd son épaisseur d'équilibre en 100 s (le τ de C15), environ 800 fois le réel, pour que
 * le séchage se voie. Un à-coup toutes les 20 s ; chacun ôte un quart de l'aire (0,6 / 0,8).
 */
const FILM_EVAPORATION = 9e-5;
/** Décrochage de la ligne de contact sous 60 % de l'épaisseur d'équilibre ; après le glissement, 80 % (à-coups). */
const FILM_RECEDE = 0.6;
const FILM_SLIP = 0.8;
/** Distance minimale (m) entre le bord mouillé et le bord du socle : au-delà, l'eau déborde. */
const FILM_EDGE_MARGIN = 0.01;
/** Anneau (m) autour du pied sous lequel le film se rompt et sèche d'un coup. */
const FILM_MIN_RING = 0.003;
/** Le bruit du bord étend le rayon jusqu'à × 1,125 (`fields`, Re = R·(1 + (bruit − 0,5)·0,25)). */
const EDGE_NOISE_MAX = 1.125;
/** Angles où se cherche le point du bord mouillé le plus proche de l'arête (débordement). */
const EDGE_ANGLES = 256;
/** Canaux de débordement (uniforms) ; demi-largeur (m) d'un canal sur le dessus, sur le flanc (filet plus étroit). */
const FILM_CHANNELS = 4;
const CHANNEL_W = 0.022;
const CHANNEL_SIDE_W = 0.012;
/** Séchage d'un canal après le passage de l'eau : force × e^(−t/τ), τ en secondes ; éteint sous 2 %. */
const CHANNEL_TAU = 12;
/** Volume d'eau (m³, scène) que montre une goutte du débordement : le débit des gouttes reste lisible. */
const OVERFLOW_PACKET = 2.5e-5;

/** Rayon nominal (m) de la flaque pour un volume V (coulures). 0 sans flaque. */
function puddleRadiusOf(v: number, rMax = PUDDLE_R_MAX): number {
  return v > PUDDLE_MIN_VOLUME ? rMax * (1 - Math.exp(-v / PUDDLE_V_SCALE)) : 0;
}

/**
 * Flaque au pied de la bouteille (C15). Volume V (coulures arrivées en bas du verre, `addDrip`), décroissant au
 * séchage. Rayon R(V) = PUDDLE_R_MAX · (1 − e^(−V/3)) ; V = 0 : aucun effet (défaut, rendu inchangé).
 * Flaque physique (`PuddleLook.physics`) : R tel que V × volume d'une coulure = épaisseur × aire mouillée, sans plafond.
 */
export interface Puddle {
  /** Volume (unités : coulures). 0 = pas de flaque. */
  readonly volume: number;
  /** Rayon nominal de l'anneau mouillé (m). 0 sans flaque. */
  readonly radius: number;
  /**
   * Une coulure arrive en bas du verre : même effet que l'abonnement `onDripEnd` de la surface mouillée. `u` (∈ [0, 1],
   * u de la surface) : angle d'arrivée au pied, utilisé par la flaque physique seulement ; absent : au centre.
   */
  addDrip(u?: number): void;
  /** Ajoute `dv` coulures (≥ 0, débouchage, apport continu), arrivées à l'angle `u` comme `addDrip`. */
  addVolume(dv: number, u?: number): void;
  /** État du film (flaque physique) ; null avec le modèle de C15. */
  readonly film: PuddleFilm | null;
  /** Fixe le volume (≥ 0, fini). */
  setVolume(v: number): void;
  /**
   * Apport continu (coulures/s, ≥ 0), versé au pied à des angles tirés au hasard, dans `update`. Flaque physique seulement
   * (sans elle : sans effet). Au-delà de l'évaporation, la flaque grandit jusqu'au bord du socle puis déborde.
   */
  setInflow(rate: number): void;
  /** Séchage (et apport continu, gouttes du débordement) sur dt secondes réelles. */
  update(dt: number): void;
  /** Supprime la flaque. */
  clear(): void;
  /**
   * Quad plein écran (lecture de test) : sortie RGBA = (masque mouillé W, lueur S, |pente|, rugosité) dans l'espace UV
   * du socle. Mêmes expressions TSL que le matériau du socle.
   */
  readonly debugQuad: QuadMesh;
  /** Émission ajoutée au socle (vec3, lueur du rétroéclairage dans l'eau) : `add(caustics.receiverNode(), glow)`. */
  readonly glow: Node<'vec3'>;
}

export interface Stage {
  /** Tous les objets du décor (cyclorama, socle, disque, lumières). À ajouter à la scène. */
  readonly group: Group;
  /** Flaque au pied de la bouteille (C15) : volume, rayon, séchage. */
  readonly puddle: Puddle;
  /**
   * Environnement PMREM : à affecter à `scene.environment`. Re-rendu dans la même cible par `setBackground` (même texture) ;
   * l'intensité de l'environnement reste celle de la scène (`scene.environmentIntensity`).
   */
  environment: Texture;
  /** Environnement avec les boîtes `envBoxes` en plus (null sans elles). Re-rendu par `setBackground`, comme `environment`. */
  highlightEnvironment: Texture | null;
  readonly backlight: Backlight;
  readonly materials: { readonly cyclorama: MeshStandardNodeMaterial; readonly socle: MeshPhysicalNodeMaterial };
  readonly cyclorama: Mesh;
  readonly socle: Mesh;
  readonly rectLights: readonly RectAreaLight[];
  /** Dessus du socle (m). */
  readonly socleTop: number;
  /** Hauteur du centre de l'objet posé sur le socle (socleTop + objectHeight / 2) : cible des lumières et de l'environnement. */
  readonly targetY: number;
  /** Change la couleur du cyclorama et régénère l'environnement (`environment` est alors neuf). */
  setBackground(color: ColorRepresentation): void;
  /**
   * Matière de la plaque (option `plate`), sans recompilation : uniforms, textures échangées, second environnement rendu
   * dans la même cible (même texture). Sans l'option : erreur.
   */
  setPlate(look: PlateLook): void;
  dispose(): void;
}

/**
 * Bruit du bord de la flaque (R, 0–255), 512², en espace UV du socle : somme de trois octaves de bruit de valeurs
 * (cellules de 32, 16 et 8 texels, soit ≈ 19, 9 et 5 cm). Texture statique : seul le rayon change pendant le séchage.
 */
function puddleNoiseData(n: number): Uint8Array {
  const out = new Uint8Array(n * n * 4);
  const h = (x: number, y: number, s: number): number => {
    let k = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(s, 2246822519);
    k = Math.imul(k ^ (k >>> 13), 1274126177);
    return ((k ^ (k >>> 16)) >>> 0) / 4294967296;
  };
  const vnoise = (x: number, y: number, cell: number, s: number): number => {
    const fx = x / cell, fy = y / cell, ix = Math.floor(fx), iy = Math.floor(fy);
    let tx = fx - ix, ty = fy - iy;
    tx = tx * tx * (3 - 2 * tx); ty = ty * ty * (3 - 2 * ty);
    const a = h(ix, iy, s), b = h(ix + 1, iy, s), c = h(ix, iy + 1, s), d = h(ix + 1, iy + 1, s);
    return a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty;
  };
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) {
    const v = Math.min(1, Math.max(0, 0.5 * vnoise(x, y, 32, 1) + 0.3 * vnoise(x, y, 16, 2) + 0.2 * vnoise(x, y, 8, 3)));
    const o = (y * n + x) * 4;
    out[o] = Math.round(v * 255); out[o + 1] = out[o]!; out[o + 2] = out[o]!; out[o + 3] = 255;
  }
  return out;
}

/** Hachage par cellule (même forme que WetGlass) : valeur dans [0, 1). */
const cellHash = (c: Node<'vec2'>, k: number) => fract(sin(dot(c, vec2(127.1 + k, 311.7 - k))).mul(43758.5453));

/**
 * Flaque et socle mouillé (C15) : uniformes de groupe de rendu (rayon, présence, densité des gouttelettes), matériau
 * du socle et quad de lecture. Le volume est la seule variable d'état ; tout le reste se déduit de lui.
 */
/** Nœuds de la plaque (option `plate`) : textures échangeables, répétition et interrupteur (0 = socle d'origine). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type PN = any;
interface PlateNodes { on: PN; repeat: PN; color: PN; roughness: PN; normal: PN }

/** Force du relief des textures de la plaque (normale), sous le vernis : 1 donnait des reflets d'écran en blocs. */
export const PLATE_NORMAL_SCALE = 0.5;

function createPuddle(socleMat: MeshPhysicalNodeMaterial, backlightColor: Node<'vec3'>, look: PuddleLook, plate: PlateNodes | null): { puddle: Puddle; object?: Mesh; dispose(): void } {
  // Aspect (C20) : valeurs de C15 par défaut ; les nombres sont ceux des expressions d'origine (même graphe, au bit près).
  const edgeW = look.edge ?? 0.006;
  const rimW = look.rimWidth ?? 0.012;
  const rimGain = look.rimGain ?? 1;
  const wetRough = look.roughness ?? WET_ROUGHNESS;
  const wetAlbedo = look.albedo ?? WET_ALBEDO;
  const menW = look.meniscusWidth ?? PUDDLE_RIM_W;
  const menH = look.meniscusHeight ?? PUDDLE_RIM_H;
  const rMax = look.maxRadius ?? PUDDLE_R_MAX;
  const noiseData = puddleNoiseData(PUDDLE_MASK_SIZE);
  const noiseTex = new DataTexture(noiseData, PUDDLE_MASK_SIZE, PUDDLE_MASK_SIZE);
  noiseTex.magFilter = LinearFilter; noiseTex.minFilter = LinearFilter; noiseTex.generateMipmaps = false;
  noiseTex.needsUpdate = true;
  const onU = uniform(0).setGroup(renderGroup);
  const radiusU = uniform(0).setGroup(renderGroup);
  const densU = uniform(0).setGroup(renderGroup);
  // Flaque physique : centre du disque mouillé (m) et épaisseur relative (h / h_équilibre), qui règle la hauteur du
  // bourrelet. Absents du graphe sans l'option.
  const phys = look.physics;
  const centerU = phys ? uniform(new Vector2()).setGroup(renderGroup) : null;
  const thickU = phys ? uniform(1).setGroup(renderGroup) : null;
  // Canaux de débordement (flaque physique) : (sin θ, cos θ, force, θ / 2π) ; force 0 : canal fermé.
  const chanU = phys ? Array.from({ length: FILM_CHANNELS }, () => uniform(new Vector4()).setGroup(renderGroup)) : null;

  /**
   * Champs de la flaque au point UV du socle : (W, ∂h/∂x, ∂h/∂z, S) avec S la lueur du rétroéclairage (sans K). `capIn` vaut 1 sur la face supérieure, 0 ailleurs
   * (flanc et dessous du cylindre : même UV, à ne pas mouiller). Le point (x, z) en mètres : x ↔ v, z ↔ u du cylindre.
   * Piège 1 (_COMMUN.md) : tout ce qui sert dans plusieurs branches est déclaré avant la branche.
   */
  const fields = Fn(([uvIn, capIn]: [Node<'vec2'>, Node<'float'>]) => {
    const P = vec2(uvIn.y, uvIn.x).sub(0.5).mul(SOCLE_UV_SPAN).toVar('puddleP');
    // Q : point relatif au centre de la flaque (flaque physique) ; sans l'option, Q = P (même graphe).
    const Q = centerU ? P.sub(centerU).toVar('puddleQ') : P;
    const r = length(Q).toVar('puddleRad');
    const gate = onU.mul(capIn).toVar('puddleGate');
    const nz = texture(noiseTex, uvIn).level(float(0)).r;
    const Re = radiusU.mul(float(1).add(nz.sub(0.5).mul(0.25))).toVar('puddleEdge');
    const wetPool = float(1).sub(smoothstep(Re.sub(edgeW), Re.add(edgeW), r)).mul(gate).toVar('puddlePool');
    // bourrelet de bord : h = H·e^(−x²), x = (r − Re)/w ; pente radiale dh/dr = −2x/w · h
    const xr = r.sub(Re).div(menW).toVar('puddleRimX');
    const dhdr = xr.mul(-2).div(menW).mul(thickU ? thickU.mul(menH) : menH).mul(exp(xr.mul(xr).negate())).mul(gate).toVar('puddleRimSlope');
    const rimGrad = Q.div(max(r, 1e-4)).mul(dhdr).toVar('puddleRimGrad');
    // gouttelettes : calottes k·√(rd² − d²) dans la cellule de Voronoï (3 × 3), max des calottes ; hors de la flaque seulement
    const cover = float(0).toVar('puddleCover');
    const hBest = float(0).toVar('puddleHBest');
    const gBest = vec2(0, 0).toVar('puddleDropGrad');
    const g = P.div(PUDDLE_CELL);
    const gi = floor(g).toVar('puddleCell');
    // Le gate et le rayon étant nuls hors flaque, la branche est sautée (le socle sec n'exécute pas la grille).
    const inReach = gate.mul(step(r, radiusU.add(PUDDLE_REACH))).toVar('puddleInReach');
    const dropBlock = (): void => {
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const c = gi.add(vec2(dx, dy));
        const centre = c.add(vec2(cellHash(c, 0), cellHash(c, 7)).mul(0.7).add(0.15)).mul(PUDDLE_CELL);
        const rc = centerU ? length(centre.sub(centerU)) : length(centre);
        const rd = float(PUDDLE_CELL).mul(cellHash(c, 13).mul(0.2).add(0.1));
        const d = length(P.sub(centre));
        const present = step(cellHash(c, 29), densU)
          .mul(step(radiusU.add(0.003), rc))
          .mul(float(1).sub(smoothstep(radiusU.add(0.004), radiusU.add(PUDDLE_DROP_SPAN), rc)));
        const inCap = step(d, rd).mul(present);
        const root = sqrt(max(rd.mul(rd).sub(d.mul(d)), 1e-10));
        const hc = inCap.mul(root).mul(0.45);
        cover.assign(max(cover, inCap.mul(float(1).sub(smoothstep(rd.mul(0.8), rd, d)))));
        const grad = P.sub(centre).mul(-0.45).div(root).mul(inCap);
        gBest.assign(select(hc.greaterThan(hBest), grad, gBest));
        hBest.assign(max(hBest, hc));
      }
    };
    If(inReach.greaterThan(0.5), dropBlock);
    // Canaux de débordement (flaque physique) : bande au bord ondulé, de la flaque jusqu'à l'arête dans la direction θ,
    // bombée (h = H·(1 − (l/w)²), l l'écart latéral) pour accrocher les reflets ; sèche avec la force du canal. Pas sous
    // l'eau de la flaque (elle y est déjà), ni hors de la face supérieure. Absents du graphe sans l'option.
    let chanW: PN = null, chanGrad: PN = null;
    if (chanU) {
      const cw = float(0).toVar('puddleChanW');
      const cg = vec2(0, 0).toVar('puddleChanGrad');
      const dry = float(1).sub(wetPool).mul(capIn);
      for (const C of chanU) {
        const along = P.x.mul(C.x).add(P.y.mul(C.y));
        const lat = P.x.mul(C.y).sub(P.y.mul(C.x)).add(sin(along.mul(41).add(C.w.mul(37))).mul(0.005));
        const w = C.z.mul(0.6).add(0.4).mul(CHANNEL_W);
        const on = step(0.02, C.z).mul(step(0, along)).mul(min(C.z.mul(4), 1)).mul(dry);
        cw.assign(max(cw, float(1).sub(smoothstep(w.sub(edgeW), w.add(edgeW), abs(lat))).mul(on)));
        const dhdl = lat.mul(-2).div(w.mul(w)).mul(C.z.mul(menH)).mul(step(abs(lat), w)).mul(on);
        cg.addAssign(vec2(C.y, C.x.negate()).mul(dhdl));
      }
      chanW = cw; chanGrad = cg;
    }
    // pente totale (m/m), bornée à 1,2 : une calotte près de son bord tend vers l'infini
    const gTot = (chanGrad ? rimGrad.add(gBest).add(chanGrad) : rimGrad.add(gBest)).toVar('puddleGradTot');
    const gC = gTot.mul(min(float(1), float(1.2).div(max(length(gTot), 1e-6)))).toVar('puddleGrad');
    const mag = length(gC).toVar('puddleSlope');
    const W = clamp(chanW ? max(max(wetPool, cover), chanW) : max(wetPool, cover), 0, 1).toVar('puddleWet');
    // lueur (C15, retouche) : pied et ménisque (décroissance radiale) sur l'eau, un peu sur les gouttelettes
    // le pied est au centre du socle, pas au centre de la flaque
    const foot = exp(max((centerU ? length(P) : r).sub(PUDDLE_FOOT_R), 0).div(0.05).negate()).toVar('puddleFoot');
    const rimQ = r.sub(Re).div(rimW).toVar('puddleRimQ');
    const rimTerm = rimGain === 1 ? exp(rimQ.mul(rimQ).negate()) : exp(rimQ.mul(rimQ).negate()).mul(rimGain);
    const radial = max(foot, rimTerm).toVar('puddleRadial');
    const S = wetPool.mul(radial).add(cover.mul(0.3)).toVar('puddleGlow');
    return vec4(W, gC.x, gC.y, S);
  });

  // Socle : seule la face supérieure est mouillée (normale +y en objet). Sorties : x = W, y/z = pente, w = lueur.
  const F = fields(uv(), step(0.5, normalLocal.y)).toVar('socleFields');
  const slope = vec2(F.y, F.z);
  // Flanc du socle (flaque physique) : filet mouillé sous chaque canal de débordement, de l'arête au sol. UV du flanc :
  // u = θ / 2π (x = R·sin θ, z = R·cos θ), v de 0 (sol) à 1 (arête). Sans l'option : F.x seul, graphe inchangé.
  let wetMask: PN = F.x;
  if (chanU) {
    const side = float(1).sub(step(0.5, abs(normalLocal.y)));
    const su = uv();
    // Max des canaux en une expression (hors Fn : pas d'assign).
    let sw: PN = float(0);
    for (const C of chanU) {
      const lat = fract(su.x.sub(C.w).add(0.5)).sub(0.5).mul(2 * Math.PI * SOCLE_RADIUS)
        .add(sin(su.y.mul(23).add(C.w.mul(53))).mul(0.003));
      const w = C.z.mul(0.5).add(0.5).mul(CHANNEL_SIDE_W);
      sw = max(sw, float(1).sub(smoothstep(w.sub(0.003), w.add(0.003), abs(lat))).mul(step(0.02, C.z)).mul(min(C.z.mul(4), 1)));
    }
    wetMask = max(F.x, sw.mul(side)).toVar('socleWet');
  }
  // Plaque (option) : textures coupées par `on` (select : sans texture, valeurs d'origine au bit près).
  let baseColor: PN = vec3(materialColor), baseRough: PN = materialRoughness, baseN: PN = normalView;
  if (plate) {
    const pOn = plate.on.greaterThan(0.5);
    const pUV = uv().mul(plate.repeat);
    baseColor = select(pOn, vec3(materialColor).mul(plate.color.sample(pUV).rgb), vec3(materialColor)).toVar('plateColor');
    baseRough = select(pOn, materialRoughness.mul(plate.roughness.sample(pUV).g), materialRoughness).toVar('plateRough');
    baseN = mix(normalView, normalMap(plate.normal.sample(pUV).xyz, vec2(PLATE_NORMAL_SCALE)) as PN, select(pOn, float(1), float(0))).toVar('plateNormal');
  }
  socleMat.roughnessNode = mix(baseRough, float(wetRough), wetMask);
  socleMat.colorNode = baseColor.mul(mix(float(1), float(wetAlbedo), wetMask));
  // Reflets du film (C20, option) : intensité spéculaire mélangée sur la zone mouillée. Absente par défaut.
  if (look.specular !== undefined) socleMat.specularIntensityNode = mix(float(1), float(look.specular), wetMask);
  // Normale : pente réelle de l'eau (comme src/glass/surface.ts), hors zone mouillée la normale géométrique d'origine.
  // mix et non select : select émet une branche, et `normalView` (variable du sous-bloc NORMAL) y serait assignée
  // dans un seul chemin puis lue après (piège 1, lint T42). Poids 0 : mix(a, b, 0) = a au bit près.
  const slopeN = transformNormalToView(normalize(vec3(F.y.negate(), 1, F.z.negate())));
  socleMat.normalNode = mix(baseN, slopeN, step(float(1e-6), length(slope)));
  // Vernis : pente de l'eau seulement (la normale de la plaque reste sous le vernis, lisse comme un vrai vernis).
  if (look.coatNormal) socleMat.clearcoatNormalNode = plate ? mix(normalView, slopeN, step(float(1e-6), length(slope))) : socleMat.normalNode;
  // Lueur du rétroéclairage : la couleur du disque porte déjà son intensité (setIntensity).
  const glow = backlightColor.mul(F.w).mul(PUDDLE_GLOW_K).toVar('puddleEmissive');

  // Quad de lecture : même expression, sortie (W, lueur S, |pente|, rugosité) dans un render target.
  const dbgMat = new MeshBasicNodeMaterial({ depthTest: false, depthWrite: false });
  dbgMat.blending = NoBlending;
  dbgMat.outputNode = Fn(() => {
    const G = fields(uv(), float(1)).toVar('puddleDbg');
    return vec4(G.x, G.w, length(vec2(G.y, G.z)), mix(float(0.15), float(WET_ROUGHNESS), G.x));
  })();
  const debugQuad = new QuadMesh(dbgMat);
  const dispose = (): void => { noiseTex.dispose(); dbgMat.dispose(); };

  // Flaque physique : volume conservé (coulures), ligne de contact de rayon R, centre c, volume débordé cumulé.
  if (phys && centerU && thickU && chanU) {
    const hEq = phys.thickness ?? FILM_THICKNESS;
    const vDrip = phys.dripVolume ?? FILM_DRIP_VOLUME;
    const evap = phys.evaporation ?? FILM_EVAPORATION;
    const hRec = hEq * (phys.recede ?? FILM_RECEDE);
    const hSlip = hEq * (phys.slip ?? FILM_SLIP);
    const Rf = PUDDLE_FOOT_R;
    const rand = mulberry32(7919);
    const drops = createOverflow({ socleRadius: SOCLE_RADIUS, socleTop: SOCLE_TOP });
    let vol = 0, R = 0, cx = 0, cz = 0, spilled = 0, inflow = 0;
    /** Aire mouillée (m²) : disque de rayon R moins l'appui du pied, qui reste dans le disque (|c| ≤ R − Rf). */
    const area = (rad: number): number => Math.PI * Math.max(rad * rad - Rf * Rf, 0);
    /** Rayon de la ligne de contact pour un volume v (coulures) étalé à l'épaisseur h. */
    const radiusFor = (v: number, h: number): number => Math.sqrt((v * vDrip) / (Math.PI * h) + Rf * Rf);
    const thickness = (): number => (vol > 0 ? (vol * vDrip) / Math.max(area(R), 1e-12) : 0);
    /** Bruit du bord (le même texel que `fields`) au point (x, z) du socle. */
    const noiseAt = (x: number, z: number): number => {
      const N = PUDDLE_MASK_SIZE;
      const col = Math.min(N - 1, Math.max(0, Math.floor((z / SOCLE_UV_SPAN + 0.5) * N)));
      const row = Math.min(N - 1, Math.max(0, Math.floor((x / SOCLE_UV_SPAN + 0.5) * N)));
      return noiseData[(row * N + col) * 4]! / 255;
    };
    /**
     * Bord du socle vu du centre (cx, cz) : pour chaque angle θ, rayon nominal R_θ auquel le bord irrégulier
     * (Re = R·(1 + (bruit − 0,5)·0,25)) atteint le cercle de l'arête moins la marge. Le minimum est le rayon de
     * débordement ; l'eau passe là où R_θ en est proche. Recalculé quand le centre bouge.
     */
    const edgeAt = new Float64Array(EDGE_ANGLES);
    let edgeCx = NaN, edgeCz = NaN, edgeR = 0, edgeK = 0;
    const edge = (): void => {
      if (cx === edgeCx && cz === edgeCz) return;
      edgeCx = cx; edgeCz = cz; edgeR = Infinity;
      const lim = SOCLE_RADIUS - FILM_EDGE_MARGIN, c2 = cx * cx + cz * cz;
      for (let k = 0; k < EDGE_ANGLES; k++) {
        const th = (2 * Math.PI * k) / EDGE_ANGLES, dx = Math.sin(th), dz = Math.cos(th);
        const cd = cx * dx + cz * dz, rho = -cd + Math.sqrt(Math.max(cd * cd - c2 + lim * lim, 0));
        const Rk = rho / (1 + (noiseAt(cx + rho * dx, cz + rho * dz) - 0.5) * 0.25);
        edgeAt[k] = Rk;
        if (Rk < edgeR) { edgeR = Rk; edgeK = k; }
      }
    };
    const edgeRadius = (): number => {
      // Loin du bord (borne du bruit), pas de recherche.
      const bound = (SOCLE_RADIUS - FILM_EDGE_MARGIN - Math.hypot(cx, cz)) / EDGE_NOISE_MAX;
      if (R <= bound) return bound;
      edge();
      return Math.max(edgeR, bound);
    };
    /** Canaux de débordement : angle (indice de `edgeAt`), force, temps depuis le dernier passage de l'eau (s). */
    const channels: { k: number; s: number; t: number }[] = [];
    const angleOf = (k: number): number => (2 * Math.PI * k) / EDGE_ANGLES;
    /** L'eau passe l'arête : par un canal ouvert là où le bord touche, sinon par un nouveau canal là où il touche. */
    const overflowAt = (dv: number): void => {
      edge();
      const touch = (k: number): boolean => edgeAt[k]! <= edgeR * 1.01;
      const open = channels.filter((c) => c.s > 0.3 && touch(c.k));
      let ch = open.length > 0 ? open[Math.floor(rand() * open.length)]! : null;
      if (!ch) {
        const near: number[] = [];
        for (let k = 0; k < EDGE_ANGLES; k++) if (touch(k)) near.push(k);
        const k = near.length > 0 ? near[Math.floor(rand() * near.length)]! : edgeK;
        // Un canal voisin (à 5 pas d'angle près) se rouvre ; sinon un nouveau, ou le plus sec est déplacé.
        ch = channels.find((c) => Math.abs(((c.k - k + EDGE_ANGLES * 1.5) % EDGE_ANGLES) - EDGE_ANGLES / 2) < 5) ?? null;
        if (!ch) {
          if (channels.length < FILM_CHANNELS) channels.push(ch = { k, s: 0, t: 0 });
          else ch = channels.reduce((a, b) => (b.s < a.s ? b : a));
          ch.k = k;
        }
      }
      ch.s = 1; ch.t = 0;
      drops.emit(angleOf(ch.k), (dv * vDrip) / OVERFLOW_PACKET, CHANNEL_W / SOCLE_RADIUS);
    };
    const clampCenter = (): void => {
      const d = Math.hypot(cx, cz), lim = Math.max(R - Rf, 0);
      if (d > lim) { const k = lim / d; cx *= k; cz *= k; }
    };
    /** Débordement : la ligne s'arrête au bord du socle, le volume au-delà de l'épaisseur d'équilibre s'en va. */
    const spill = (): void => {
      const rMaxEdge = edgeRadius();
      if (R <= rMaxEdge) return;
      R = rMaxEdge;
      const cap = (area(R) * hEq) / vDrip;
      if (vol > cap) { const dv = vol - cap; spilled += dv; vol = cap; overflowAt(dv); }
    };
    const sync = (): void => {
      if (vol <= PUDDLE_MIN_VOLUME) { vol = 0; R = 0; cx = 0; cz = 0; }
      onU.value = vol > 0 ? 1 : 0;
      radiusU.value = R;
      densU.value = PUDDLE_DENSITY * (1 - Math.exp(-vol / PUDDLE_V_SCALE));
      centerU.value.set(cx, cz);
      thickU.value = vol > 0 ? thickness() / hEq : 1;
      chanU.forEach((u, i) => {
        const c = channels[i], th = c ? angleOf(c.k) : 0;
        u.value.set(Math.sin(th), Math.cos(th), c ? c.s : 0, c ? c.k / EDGE_ANGLES : 0);
      });
    };
    const addVolume = (dv: number, u?: number): void => {
      if (!(dv > 0)) return;
      // arrivée au pied, du côté de la coulure (LatheGeometry : x = r·sin 2πu, z = r·cos 2πu)
      const px = u === undefined ? 0 : Rf * Math.sin(2 * Math.PI * u);
      const pz = u === undefined ? 0 : Rf * Math.cos(2 * Math.PI * u);
      const v1 = vol + dv;
      if (vol <= 0) { R = radiusFor(v1, hEq); cx = px; cz = pz; }
      else if ((v1 * vDrip) / area(R) > hEq) {
        // la ligne avance : le nouveau disque contient l'ancien (|Δc| ≤ ΔR), décalé vers l'arrivée de l'eau
        const R1 = radiusFor(v1, hEq);
        const tx = ((px - cx) * dv) / v1, tz = ((pz - cz) * dv) / v1;
        const d = Math.hypot(tx, tz), k = d > R1 - R ? (R1 - R) / d : 1;
        cx += tx * k; cz += tz * k; R = R1;
      }
      // sinon la ligne reste accrochée : le film s'épaissit jusqu'à l'épaisseur d'équilibre
      vol = v1;
      clampCenter(); spill(); sync();
    };
    const film: PuddleFilm = {
      get thickness() { return thickness(); },
      get center() { return [cx, cz] as const; },
      get edgeRadius() { return edgeRadius(); },
      get overflow() { return spilled; },
      get inflow() { return inflow; },
      get channels() { return channels.map((c) => ({ theta: angleOf(c.k), strength: c.s })); },
      drops,
    };
    const filmPuddle: Puddle = {
      get volume() { return vol; },
      get radius() { return R; },
      film,
      addDrip(u?: number) { addVolume(1, u); },
      addVolume(dv: number, u?: number) {
        if (!Number.isFinite(dv) || dv < 0) throw new RangeError(`apport de flaque ∈ [0, ∞), reçu ${dv}`);
        addVolume(dv, u);
      },
      setVolume(v: number) {
        if (!Number.isFinite(v) || v < 0) throw new RangeError(`volume de flaque ∈ [0, ∞), reçu ${v}`);
        vol = v;
        R = v > PUDDLE_MIN_VOLUME ? radiusFor(v, hEq) : 0;
        clampCenter(); spill(); sync();
      },
      setInflow(rate: number) {
        if (!Number.isFinite(rate) || rate < 0) throw new RangeError(`apport de flaque ∈ [0, ∞), reçu ${rate}`);
        inflow = rate;
      },
      update(dt: number) {
        if (!(dt > 0)) return;
        // Canaux : la force reste à 1 tant que l'eau passe, puis le filet sèche.
        for (let i = channels.length - 1; i >= 0; i--) {
          const c = channels[i]!;
          c.t += dt;
          if (c.t > 0.3) c.s *= Math.exp(-dt / CHANNEL_TAU);
          if (c.s < 0.02) channels.splice(i, 1);
        }
        drops.update(dt);
        if (vol > 0) {
          // évaporation par unité d'aire : à ligne accrochée, l'épaisseur baisse linéairement
          vol -= (evap * area(R) * dt) / vDrip;
          if (vol > 0 && thickness() < hRec) {
            // la ligne décroche et glisse jusqu'à retrouver l'épaisseur hSlip (séchage par à-coups)
            R = radiusFor(vol, hSlip);
            if (R - Rf < FILM_MIN_RING) vol = 0;
            clampCenter();
          }
        }
        // Apport continu : versé au pied, à un angle tiré à chaque pas.
        if (inflow > 0) addVolume(inflow * dt, rand());
        sync();
      },
      clear() { vol = 0; spilled = 0; channels.length = 0; drops.clear(); sync(); },
      debugQuad,
      glow,
    };
    return { puddle: filmPuddle, object: drops.mesh, dispose() { dispose(); drops.dispose(); } };
  }

  let volume = 0;
  const apply = (v: number): void => {
    volume = v > PUDDLE_MIN_VOLUME ? v : 0;
    onU.value = volume > 0 ? 1 : 0;
    radiusU.value = puddleRadiusOf(volume, rMax);
    densU.value = PUDDLE_DENSITY * (1 - Math.exp(-volume / PUDDLE_V_SCALE));
  };
  const puddle: Puddle = {
    get volume() { return volume; },
    get radius() { return puddleRadiusOf(volume, rMax); },
    film: null,
    addDrip() { apply(volume + 1); },
    addVolume(dv: number) {
      if (!Number.isFinite(dv) || dv < 0) throw new RangeError(`apport de flaque ∈ [0, ∞), reçu ${dv}`);
      apply(volume + dv);
    },
    setInflow() { /* flaque physique seulement */ },
    setVolume(v: number) {
      if (!Number.isFinite(v) || v < 0) throw new RangeError(`volume de flaque ∈ [0, ∞), reçu ${v}`);
      apply(v);
    },
    update(dt: number) {
      if (!(dt > 0) || volume <= 0) return;
      apply(volume * Math.exp(-dt / PUDDLE_TAU));
    },
    clear() { apply(0); },
    debugQuad,
    glow,
  };
  return {
    puddle,
    dispose,
  };
}

let ltcReady = false;
/** Textures LTC des RectAreaLight (WebGPU) : à faire une fois avant la première compilation. */
function initLTC(): void {
  if (ltcReady) return;
  RectAreaLightNode.setLTC(RectAreaLightTexturesLib.init());
  ltcReady = true;
}

/**
 * Cyclorama : profil (z, y) sol → quart de cercle → mur, extrudé en x sur ±width/2. Les normales du profil
 * pointent vers l'espace ouvert (centre du quart de cercle en (z = 0, y = COVE_RADIUS)).
 */
function cycloramaGeometry(width = WIDTH): BufferGeometry {
  const prof: { z: number; y: number; nz: number; ny: number }[] = [];
  prof.push({ z: FRONT_Z, y: 0, nz: 0, ny: 1 }, { z: COVE_START_Z, y: 0, nz: 0, ny: 1 });
  const N = 32;
  for (let i = 1; i <= N; i++) {
    const phi = (i / N) * (Math.PI / 2);
    prof.push({ z: COVE_START_Z - COVE_RADIUS * Math.sin(phi), y: COVE_RADIUS * (1 - Math.cos(phi)), nz: Math.sin(phi), ny: Math.cos(phi) });
  }
  prof.push({ z: COVE_START_Z - COVE_RADIUS, y: WALL_TOP, nz: 1, ny: 0 });

  const pos: number[] = [], nrm: number[] = [], uv: number[] = [], idx: number[] = [];
  prof.forEach((p, i) => {
    for (const x of [-width / 2, width / 2]) {
      pos.push(x, p.y, p.z); nrm.push(0, p.ny, p.nz);
      uv.push((x + width / 2) / width, i / (prof.length - 1));
    }
  });
  // Triangles orientés pour que leur normale géométrique suive la normale du profil (DoubleSide : cohérence des faces).
  const tri = (a: number, b: number, c: number): void => {
    const A = [pos[a * 3]!, pos[a * 3 + 1]!, pos[a * 3 + 2]!], B = [pos[b * 3]!, pos[b * 3 + 1]!, pos[b * 3 + 2]!], C = [pos[c * 3]!, pos[c * 3 + 1]!, pos[c * 3 + 2]!];
    const e1 = [B[0]! - A[0]!, B[1]! - A[1]!, B[2]! - A[2]!], e2 = [C[0]! - A[0]!, C[1]! - A[1]!, C[2]! - A[2]!];
    const g = [e1[1]! * e2[2]! - e1[2]! * e2[1]!, e1[2]! * e2[0]! - e1[0]! * e2[2]!, e1[0]! * e2[1]! - e1[1]! * e2[0]!];
    const n = [nrm[a * 3]!, nrm[a * 3 + 1]!, nrm[a * 3 + 2]!];
    if (g[0]! * n[0]! + g[1]! * n[1]! + g[2]! * n[2]! >= 0) idx.push(a, b, c); else idx.push(a, c, b);
  };
  for (let i = 0; i < prof.length - 1; i++) {
    const a = i * 2, b = i * 2 + 1, c = (i + 1) * 2 + 1, d = (i + 1) * 2;
    tri(a, b, c); tri(a, c, d);
  }
  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(pos, 3));
  geo.setAttribute('normal', new Float32BufferAttribute(nrm, 3));
  geo.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  geo.setIndex(idx);
  return geo;
}

/**
 * Crée le décor. Le renderer doit être initialisé (`await renderer.init()`) : l'environnement est rendu tout de suite.
 * Ne crée aucune lumière dans la scène tant que le groupe n'est pas ajouté ; le caller choisit `group.visible`.
 */
export function createStage(renderer: WebGPURenderer, opts: StageOptions = {}): Stage {
  initLTC();
  const backlightRadius = opts.backlightRadius ?? 0.10;
  const targetY = SOCLE_TOP + (opts.objectHeight ?? 1.0) / 2;
  const pmrem = new PMREMGenerator(renderer);
  const group = new Group();
  group.name = 'studio';

  // Cyclorama
  const cycGeo = cycloramaGeometry(opts.cycloramaWidth ?? WIDTH);
  const cycMat = new MeshStandardNodeMaterial({ color: opts.background ?? CYCLORAMA_COLOR, roughness: 0.9, metalness: 0, side: DoubleSide });
  const cyclorama = new Mesh(cycGeo, cycMat);
  cyclorama.name = 'cyclorama';
  cyclorama.receiveShadow = true;
  group.add(cyclorama);

  // Socle noir laqué
  const socleMat = new MeshPhysicalNodeMaterial({ color: 0x0c0c0e, roughness: 0.15, metalness: 0, clearcoat: 1 });
  const socleGeo = new CylinderGeometry(SOCLE_RADIUS, SOCLE_RADIUS, SOCLE_HEIGHT, 128);
  const socle = new Mesh(socleGeo, socleMat);
  socle.name = 'socle';
  socle.position.y = SOCLE_HEIGHT / 2;
  socle.receiveShadow = true;
  group.add(socle);

  // Lumière directe : RectAreaLight gauche et droite, émises vers le centre de la sphère (-z local, lookAt).
  const rectLights: RectAreaLight[] = [];
  for (const b of LIGHT_BOXES) {
    if (!b.rect) continue;
    const l = new RectAreaLight(0xffffff, b.intensity, b.w, b.h);
    l.name = `rect-${b.name}`;
    l.position.set(b.pos[0], b.pos[1], b.pos[2]);
    l.lookAt(0, targetY, 0);
    group.add(l);
    rectLights.push(l);
  }

  // Rétroéclairage : disque sous l'objet (couleur pilotée par un uniform de groupe de rendu, mise à jour par frame)
  // et SpotLight juste sous le socle, vers le centre de l'objet, sans ombre.
  const backlightColor = uniform(new Color(BACKLIGHT_COLOR)).setGroup(renderGroup);
  // Même couleur en vec3 pour la lueur de la flaque (C15) : mise à jour avec backlightColor dans setIntensity.
  const backlightRGB = uniform(new Vector3(...new Color(BACKLIGHT_COLOR).toArray())).setGroup(renderGroup);
  // Flaque et socle mouillé (C15) : roughnessNode, colorNode, normalNode du socle ; lueur du rétroéclairage dans l'eau.
  // Flaque vide = rendu inchangé.
  // Plaque (option) : textures 1×1 neutres tant que `setPlate` n'en donne pas (et `on` = 0 : elles ne servent pas).
  const neutral = (r: number, g: number, b: number): DataTexture => {
    const t = new DataTexture(new Uint8Array([r, g, b, 255]), 1, 1);
    t.needsUpdate = true;
    return t;
  };
  const plateNodes: PlateNodes | null = opts.plate ? {
    on: uniform(0), repeat: uniform(1),
    color: texture(neutral(255, 255, 255)), roughness: texture(neutral(255, 255, 255)), normal: texture(neutral(128, 128, 255)),
  } : null;
  const puddleKit = createPuddle(socleMat, backlightRGB, opts.puddle ?? {}, plateNodes);
  // Gouttes du débordement (flaque physique) : dans le décor, au bord du socle.
  if (puddleKit.object) group.add(puddleKit.object);
  const diskMat = new MeshBasicNodeMaterial({ colorNode: backlightColor });
  const disk = new Mesh(new CircleGeometry(backlightRadius, 96), diskMat);
  disk.name = 'backlight';
  disk.rotation.x = -Math.PI / 2;
  disk.position.y = SOCLE_TOP + 0.001;
  group.add(disk);
  const spot = new SpotLight(BACKLIGHT_COLOR, SPOT_BASE, 0, (25 * Math.PI) / 180, 0.6, 2);
  spot.name = 'backlight-spot';
  spot.position.set(0, -0.1, 0);
  spot.castShadow = false;
  spot.target.position.set(0, targetY, 0);
  group.add(spot, spot.target);
  let level = 1;
  const backlight: Backlight = {
    disk, light: spot,
    setIntensity(v: number) {
      if (!Number.isFinite(v) || v < 0) throw new RangeError(`rétroéclairage ∈ [0, ∞), reçu ${v}`);
      level = v;
      (backlightColor.value as Color).set(BACKLIGHT_COLOR).multiplyScalar(v);
      const c = backlightColor.value as Color;
      (backlightRGB.value as Vector3).set(c.r, c.g, c.b);
      spot.intensity = SPOT_BASE * v;
    },
    get intensity() { return level; },
  };

  // Environnement : cyclorama simplifié (sans éclairage, couleur du cyclorama) + boîtes émissives.
  // Second environnement (envBoxes) : boîtes en plus et socle noir, que l'objet posé dessus reflète vers le bas (sans lui,
  // le bas d'un verre lisse refléterait le sol rose du cyclorama).
  let envTarget: CubeRenderTarget | null = null;
  /** Couleur du socle dans le second environnement (null : celle du matériau). */
  let socleEnvColor: Color | null = null;
  const buildEnvironment = (extra: readonly EnvBox[] = [], withSocle = false, cycGain = 1, into: CubeRenderTarget | null = null,
    captureY = targetY): CubeRenderTarget => {
    const env = new Scene();
    env.background = new Color(0x000000);
    const envMats: Material[] = [];
    const cycEnvMat = new MeshBasicNodeMaterial({ color: new Color().copy(cycMat.color).multiplyScalar(ENV_CYCLORAMA_GAIN * cycGain), side: DoubleSide });
    envMats.push(cycEnvMat);
    env.add(new Mesh(cycGeo, cycEnvMat));
    if (withSocle) {
      const socleEnvMat = new MeshBasicNodeMaterial({ color: (socleEnvColor ?? socleMat.color).clone() });
      envMats.push(socleEnvMat);
      const s = new Mesh(socleGeo, socleEnvMat);
      s.position.y = SOCLE_HEIGHT / 2;
      env.add(s);
    }
    const boxes: readonly EnvBox[] = [...LIGHT_BOXES, ...extra];
    for (const b of boxes) {
      const mat = new MeshBasicNodeMaterial({ color: new Color(1, 1, 1).multiplyScalar(b.intensity), side: DoubleSide });
      if (b.soft) {
        // Distance au bord le plus proche, 1 au centre, 0 au bord ; décroissance sur la part `soft`.
        const e = min(uv(), uv().oneMinus()).mul(2);
        mat.colorNode = materialColor.mul(smoothstep(0, b.soft, e.x).mul(smoothstep(0, b.soft, e.y)));
      }
      envMats.push(mat);
      const m = new Mesh(new PlaneGeometry(b.w, b.h), mat);
      m.position.set(b.pos[0], b.pos[1], b.pos[2]);
      m.lookAt(0, targetY, 0);
      env.add(m);
    }
    const rt = pmrem.fromScene(env, 0, 0.1, 100, { size: 256, position: new Vector3(0, captureY, 0), ...(into ? { renderTarget: into } : {}) });
    for (const m of envMats) m.dispose();
    return rt;
  };
  envTarget = buildEnvironment();
  // Les reflets rasants du film d'eau demandent le point de capture du socle, pas celui du milieu de la bouteille.
  // Même lumière, même résolution et même filtrage ; seul le point de vue de la capture change.
  let floorTarget = opts.localFloorEnvironment ? buildEnvironment([], false, 1, null, SOCLE_TOP) : null;
  if (floorTarget) {
    floorTarget.texture.name = 'Studio.floorEnvironment';
    socleMat.envMap = floorTarget.texture;
  }
  const extraBoxes = opts.envBoxes ?? [];
  const hiCycGain = opts.envCycloramaGain ?? 1;
  let hiTarget: CubeRenderTarget | null = extraBoxes.length > 0 ? buildEnvironment(extraBoxes, true, hiCycGain) : null;

  const stage: Stage = {
    group,
    environment: envTarget.texture,
    highlightEnvironment: hiTarget?.texture ?? null,
    backlight,
    materials: { cyclorama: cycMat, socle: socleMat },
    cyclorama, socle, rectLights,
    puddle: puddleKit.puddle,
    socleTop: SOCLE_TOP,
    targetY,
    setBackground(color: ColorRepresentation) {
      // Environnements rendus dans leurs cibles : mêmes textures, les matériaux qui les lisent ne se recompilent pas.
      cycMat.color.set(color);
      if (envTarget) buildEnvironment([], false, 1, envTarget);
      if (floorTarget) buildEnvironment([], false, 1, floorTarget, SOCLE_TOP);
      if (hiTarget) buildEnvironment(extraBoxes, true, hiCycGain, hiTarget);
    },
    setPlate(look: PlateLook) {
      if (!plateNodes) throw new Error('setPlate : socle créé sans l’option plate');
      socleMat.color.set(look.color);
      socleMat.roughness = look.roughness;
      socleMat.metalness = look.metalness;
      socleMat.clearcoat = Math.max(1e-3, look.clearcoat);
      socleMat.clearcoatRoughness = look.clearcoatRoughness;
      plateNodes.on.value = look.maps ? 1 : 0;
      plateNodes.repeat.value = look.repeat;
      if (look.maps) {
        plateNodes.color.value = look.maps.color;
        plateNodes.roughness.value = look.maps.roughness;
        plateNodes.normal.value = look.maps.normal;
      }
      // Reflet de la plaque dans le verre : second environnement rendu dans la même cible (le verre garde sa texture).
      socleEnvColor = new Color(look.envColor);
      if (hiTarget) buildEnvironment(extraBoxes, true, hiCycGain, hiTarget);
    },
    dispose() {
      envTarget?.dispose();
      hiTarget?.dispose();
      floorTarget?.dispose();
      envTarget = null;
      floorTarget = null;
      pmrem.dispose();
      cycGeo.dispose(); socleGeo.dispose(); cycMat.dispose(); socleMat.dispose(); diskMat.dispose();
      disk.geometry.dispose();
      puddleKit.dispose();
    },
  };
  return stage;
}
