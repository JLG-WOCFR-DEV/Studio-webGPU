// Scène « bouteille » de la page Studio (C18) et du banc « studio complet » : décor, verre, liquide, givre, étiquette,
// bulles, flaque et pipeline d'image. Ce fichier relie les modules existants (src/studio, src/glass, src/surface,
// src/caustics, src/render) et fixe les réglages d'ensemble de la page (STUDIO_DEFAULTS). Il ne change aucun défaut
// des modules : le graphe du verre et le lab restent ceux de v2.6 (tests « absent ≡ inchangé »).
import {
  BoxGeometry, BufferAttribute, Color, Group, Matrix4, Mesh, Scene, Vector3, DirectionalLight, MeshPhysicalNodeMaterial,
  type WebGPURenderer, type PerspectiveCamera, type Texture,
} from 'three/webgpu';
import {
  Fn, abs, add, attribute, clamp, faceDirection, float, length, materialColor, materialRoughness, max, mix, mx_fractal_noise_float,
  mx_noise_float, normalLocal, normalView, positionLocal, positionView, smoothstep, vec2, vec3,
} from 'three/tsl';
import type { Node as TslNode } from 'three/webgpu';
import { GlassMaterial, BackdropManager, applyGlassScatter, type GlassGroup } from '../glass/index.js';
import { WetGlass } from '../surface/WetGlass.js';
import { CausticsManager } from '../caustics/CausticsManager.js';
import { FrameScheduler } from '../render/FrameScheduler.js';
import { ImagePipeline, type ImageFlags } from '../render/pipeline.js';
import { installPCSS, type PCSSHandle } from '../render/pcssShadow.js';
import { createBottle, type Bottle, type BottleModel } from './bottle.js';
import { createStage, SOCLE_RADIUS, type EnvBox, type PlateLook, type PuddleLook, type Stage } from './stage.js';
import { Bubbles } from './bubbles.js';
import { createFoamHead, type FoamHead } from './foamHead.js';
import type { StudioObject } from './objects.js';
import { PedestalMirror, MIRROR_MAX_ROUGHNESS } from './pedestalMirror.js';
import { createDecorSet, decorDef, PEDESTAL, type DecorId, type DecorSet } from './decor.js';
import { FoamGusher, type Drink } from './foam.js';
import type { DecalLayout } from '../glass/surface.js';
import { LayerLabel, type Layer } from './layers.js';
import { createCanMaterials, createTrayMaterial, trayInner, type CanMaterials } from './can.js';
import { IceLook } from './ice.js';
import { createJewelMaterial } from './perfume.js';
import { applyEyewearLensLook, createEyewearEnvironment } from './eyewear-materials.js';

/**
 * Réglages d'ensemble de la page Studio. Ce sont des valeurs de la scène studio uniquement : le lab garde ses défauts.
 * Écarts visés (planche de référence, revue de C18) : liquide rouge-brun sombre et translucide, verre mouillé clair
 * (voile léger, gouttes nettes), mousse sans lueur forte, bulles denses, encre plus blanche, cadrages dans le décor.
 */
export const STUDIO_DEFAULTS = {
  /**
   * Modèle de bouteille (src/studio/bottle.ts) : `studio`, goulot à bague et capsule couronne à plis évasés ; `c9`, la
   * bouteille d'origine (page C18) ; quatre silhouettes de bouteilles de vin (Poly Haven, CC0).
   */
  model: 'studio' as BottleModel,
  /**
   * Options du panneau (page Studio) : masques d'affichage de la buée et des gouttes, plaque à matière interchangeable.
   * false : graphes du verre et du socle de T83 (page C18, tests).
   */
  liveOptions: true as boolean,
  /** Curseurs (0–1 pour le givre et le CO₂, multiplicateur pour le rétroéclairage). */
  frost: 0.4,
  co2: 0.8,
  backlight: 1,
  /** Fond du cyclorama (rose chaud, celui du lab). */
  background: '#b67971',
  /** Largeur du cyclorama (m) : à 16 m (lab), les plans de biais voient au-delà de ses bords (mesuré sur la boucle). */
  cycloramaWidth: 60,
  /**
   * Milieu : liquide rouge sombre et translucide (distance d'absorption courte : la couleur vient du volume), air,
   * mousse. Lueur ambiante de la mousse basse : la ligne de remplissage est une bande jaune-orangé, pas un anneau.
   * Rouge plus franc qu'en C18 (#6a2410, rouge-brun) : la référence est rouge cerise là où le verre est clair.
   */
  medium: {
    liquid: '#891f0d', liquidDistance: 0.25, airColor: '#e6f2ea', airDistance: 2,
    foamColor: '#ffa124', foam: 12, foamThickness: 0.025, foamAmbient: 0.3,
    /** Mousse vue de dessus (C20) : couleur, gain de la lueur et poids (voir GlassMedium). */
    foamTopColor: '#eadcc0', foamTopGain: 0.5, foamTopDensity: 150, foamTopScatter: 0, foamTopAmount: 1,
  },
  /** Terme de mousse vue de dessus dans le graphe (C20). false : graphe de C17 (page « C18 », tests). */
  foamTop: true,
  /** Mousse détaillée (C25) : alvéoles contre la paroi, lumière principale, bas ondulé. false : bande unie d'avant. */
  foamDetail: true,
  /**
   * Aspect de la flaque (options de createStage), d'après la référence : petite mare qui épouse le pied, ménisque bombé
   * au reflet net (le vernis du socle suit la pente de l'eau), gouttelettes qui scintillent, lueur du rétroéclairage
   * modérée. L'essai de C20 (bord 0,024, rugosité 0,02, spéculaire 3) donnait un disque rose mat : reflet net d'un mur
   * uniforme, sans relief qui accroche les boîtes.
   */
  puddleLook: {
    edge: 0.01, meniscusWidth: 0.016, meniscusHeight: 0.016, coatNormal: true, maxRadius: 0.17, rimWidth: 0.012, rimGain: 0.6,
  } as PuddleLook,
  /** Reflets du socle à sa propre hauteur ; le verre garde son environnement photographique séparé. */
  localFloorEnvironment: true,
  /**
   * Boîtes de l'environnement du verre seulement (le décor garde le sien), à diffuseur (luminance en cloche) : leurs
   * reflets sont des taches larges et douces, comme sur la référence. Gauche, à 75° de l'axe de l'étiquette : son reflet
   * tombe dans le tiers gauche du corps (les boîtes du décor, à 136° et 60°, ne se reflètent que près de la silhouette).
   * Face, faible et large, derrière la caméra des plans : sans elle, le centre du verre reflète le noir du devant de la
   * scène. Le flux total reste proche de celui de la boîte nette d'avant (6 × 1,4 × 1,8) : plus de lumière éclaire aussi
   * le voile de la buée, qui grisait le corps.
   */
  envBoxes: [
    { pos: [-1.3, 1.2, 1.5], w: 3, h: 3.2, intensity: 6, soft: 1 },
    { pos: [1.4, 1.0, 2.0], w: 4, h: 3, intensity: 3, soft: 1 },
  ] as readonly EnvBox[],
  /** Gain du cyclorama dans l'environnement du verre (1 = celui du décor). */
  envCyclorama: 1,
  /** Bloom de la page : intensité et seuil (une bande de mousse sous le seuil ne déborde pas en halo). */
  bloom: { strength: 0.15, threshold: 1.2 },
  /** Lueur du rétroéclairage dans l'eau de la flaque : facteur sur la lueur du module (1 = défaut du module). */
  puddleGlow: 0.35,
  /** Encre de l'étiquette : couleur linéaire (une valeur > 1 rend le blanc plus franc après tone mapping). */
  ink: [1.35, 1.35, 1.35] as const,
  /** Relief de l'encre (mm). */
  inkRelief: 0.05,
  /**
   * Givre : buée visée au départ (le givre la pilote aussi, buée ≥ givre). Le voile laiteux vient de l'opacité et de la
   * rugosité de la buée : voir `fogOpacity` et `fogRoughness` ci-dessous (verre translucide, gouttes nettes).
   */
  fog: 0.2,
  /** Buée : opacité de base (le voile croît avec le givre, formule du module) et rugosité (dépoli). */
  fogOpacity: 0.05,
  fogRoughness: 0.15,
  /**
   * Rugosité des reflets de la buée dense (négatif : celle de la transmission, `fogRoughness`). Plus rugueuse en reflet
   * qu'en transmission : la buée étale les boîtes en taches douces sans rendre le liquide laiteux ; les gouttes, qui
   * effacent la buée, gardent des reflets nets.
   */
  fogSheen: 0.6,
  /**
   * Teinte du voile de buée devant le liquide (null : couleur du verre partout). La buée renvoie surtout la lumière qui
   * sort du liquide : un voile blanc, éclairé par les boîtes, grisait le corps (saturation 0,35, référence 0,37 sur une
   * bouteille plus claire) ; teinté, le corps reste rouge. Au-dessus de la ligne de remplissage, le voile reste blanc.
   */
  veilTint: '#ff9080' as string | null,
  /** Flaque : volume initial (coulures). 0 = aucune au démarrage ; les coulures la remplissent. */
  puddle: 0,
  /**
   * Verre (clair, comme le préréglage « clair » du lab). Teinte rosée : elle teinte aussi la lumière transmise à travers
   * le givre, qui devient rosé au lieu de blanc (la buée n'a pas d'autre couleur que la lumière qu'elle laisse passer).
   * Rugosité du verre lisse : jusqu'à C20, la page gardait la valeur par défaut de three (1) et les reflets du verre étaient
   * flous au maximum (le lab la règle à 0 dans ses préréglages).
   */
  glass: { ior: 1.5, thickness: 0.7, dispersion: 0.25, color: '#fff9f4', attenuationColor: '#e9f7f2', attenuationDistance: 3, samples: 4 as const, roughness: 0.04 },
  /** Diffusion dans le liquide (C17) : σs et couleurs. Moins qu'en C18 (2,5), où le liquide devenait laiteux. */
  scatter: { liquid: 0.8, foam: 600, g: 0.6 },
  /** Lumière du studio : boîte gauche (direction du soleil de la scène). */
  sun: { az: -101, el: 28, intensity: 1.0 },
  /**
   * Surface mouillée : condensation et gouttes (valeurs du lab). Givre fin (`grain`, × givre) : microgouttelettes de
   * 0,15–0,3 mm de rayon sur la buée dense, à bord sombre et reflet ponctuel, visibles en gros plan (texture givrée de la
   * référence) ; 0 = sans grain (graphe du verre de T82).
   * Taille des gouttes ×1 : la bouteille de 1 m vaut ≈ 22 cm réels (× 4,5) ; coulures de 2–3 mm réels, décrochage vers
   * 0,5 mm de rayon. ×3 donnait des coulures de ≈ 5–8 mm (irréalistes) ; sous ×1, les gouttes tombent à ≈ 3 texels de
   * rayon sur la texture mouillée de 1024 (scintillement).
   */
  wet: { condensation: 0.5, evaporation: 0.15, rain: 0, nucleation: 6, lens: 0.4, scale: 1, glint: 2.5, grain: 1 },
  /** Pipeline d'image : étages actifs (TRAA, DoF, bloom, réflexions d'écran sur la capsule et sur le socle verni). */
  image: { ssr: true, traa: true, dof: true, bloom: true, coatSSR: true as boolean } satisfies ImageFlags,
  /** Profondeur de champ : ouverture (disque de flou) et distance de transition (m). */
  dof: { aperture: 1.5, focalLength: 1.0 },
};

/** Forme des réglages de la page (STUDIO_DEFAULTS, ou une variante complète comme STUDIO_DEFAULTS_C18). */
export type StudioSettings = typeof STUDIO_DEFAULTS;

/**
 * Réglages de la page avant C20 (master 6b380fa, ticket C18). Servent aux tests (variante « avant ») et à la planche
 * avant/après, par `?c18` dans la page. Les valeurs nouvelles de C20 sont à leur neutre : mousse de dessus coupée,
 * flaque sans aspect (valeurs de C15), reflet des gouttes à 1. Le rendu est celui de master, au bit près.
 */
export const STUDIO_DEFAULTS_C18: StudioSettings = {
  model: 'c9',
  liveOptions: false,
  frost: 0.4,
  co2: 0.8,
  backlight: 1,
  background: '#b67971',
  cycloramaWidth: 60,
  medium: {
    liquid: '#6a2410', liquidDistance: 0.4, airColor: '#e6f2ea', airDistance: 2,
    foamColor: '#ffa124', foam: 12, foamThickness: 0.025, foamAmbient: 0.3,
    foamTopColor: '#ffffff', foamTopGain: 1, foamTopDensity: 1, foamTopScatter: 1, foamTopAmount: 0,
  },
  foamTop: false,
  foamDetail: false,
  puddleLook: { edge: 0.006, roughness: 0.04, albedo: 0.6, rimWidth: 0.012, rimGain: 1 },
  localFloorEnvironment: false,
  envBoxes: [],
  envCyclorama: 1,
  fog: 0.2,
  fogOpacity: 0.05,
  fogRoughness: 0.15,
  fogSheen: -1,
  veilTint: null,
  puddle: 0,
  glass: { ior: 1.5, thickness: 0.7, dispersion: 0.25, color: '#fff9f4', attenuationColor: '#e9f7f2', attenuationDistance: 3, samples: 4 as const, roughness: 1 },
  scatter: { liquid: 2.5, foam: 600, g: 0.6 },
  sun: { az: -101, el: 28, intensity: 1.0 },
  wet: { condensation: 0.5, evaporation: 0.15, rain: 0, nucleation: 2.5, lens: 0.25, scale: 2.5, glint: 1, grain: 0 },
  image: { ssr: true, traa: true, dof: true, bloom: true, coatSSR: false },
  dof: { aperture: 1.5, focalLength: 1.0 },
  bloom: { strength: 0.15, threshold: 1.2 },
  puddleGlow: 0.35,
  ink: [1.35, 1.35, 1.35] as const,
  inkRelief: 0.05,
};

/**
 * Reflets du verre d'avant les boîtes à diffuseur (master 2f9b7d7) : une boîte frontale nette, buée de même rugosité en
 * reflet qu'en transmission, voile blanc. Par `?nette` dans la page (variante « avant » de T82).
 */
export const STUDIO_REFLETS_NETS: Pick<StudioSettings, 'envBoxes' | 'fogSheen' | 'veilTint'> = {
  envBoxes: [{ pos: [-1.64, 1.2, 1.15], w: 1.4, h: 1.8, intensity: 6 }],
  fogSheen: -1,
  veilTint: null,
};

/**
 * Liquide des boissons autres que le soda (C22b) : couleur transmise à la distance d'absorption et bande de mousse. Bière
 * blonde : ambre doré ; champagne : paille pâle, presque incolore sous 10 cm (on voit à travers une flûte).
 */
const DRINK_MEDIUM: Record<Exclude<Drink, 'soda'>, DrinkMedium> = {
  biere: { liquid: '#e39a2c', liquidDistance: 0.35, foamColor: '#fff0d2', foamAmbient: 0.12, foamScatter: 90 },
  champagne: { liquid: '#f0de9a', liquidDistance: 0.6, foamColor: '#fff7e2', foamAmbient: 0.08, foamScatter: 40 },
};
/**
 * Bulles de chaque boisson (Bubbles.setStyle). Soda : celles de C14 (au hasard sur le fond). Bière et champagne : trains
 * de bulles fines qui partent de sites de nucléation sur la paroi et le fond (le perlage), plus nombreuses et plus rapides.
 * Les bulles du champagne sont les plus fines et les plus nombreuses (CO₂ dissous ≈ 2 × celui de la bière).
 */
const DRINK_BUBBLES: Record<Drink, { birthRate: number; rMinMM: number; rMaxMM: number; riseSpeed: number; streams: number }> = {
  soda: { birthRate: 14, rMinMM: 0.4, rMaxMM: 1.5, riseSpeed: 0.05, streams: 0 },
  biere: { birthRate: 140, rMinMM: 0.45, rMaxMM: 1.1, riseSpeed: 0.11, streams: 12 },
  champagne: { birthRate: 200, rMinMM: 0.35, rMaxMM: 0.8, riseSpeed: 0.12, streams: 16 },
};
/**
 * Milieu d'une boisson. foamAmbient et foamScatter (σs de la mousse, C17) : un liquide clair laisse passer le rétroéclairage
 * jusqu'à la mousse ; avec le σs du soda (600), la colonne de mousse du débouchage s'allumait comme une ampoule.
 */
interface DrinkMedium { liquid: string; liquidDistance: number; foamColor: string; foamAmbient: number; foamScatter: number }

/** Couleur (linéaire) du disque de rétroéclairage du studio (même valeur que src/studio/stage.ts). */
const BACKLIGHT_RGB = 0xffd7a0;
/** Capsule rouge métallisée (C9). */
const CAP_COLOR = 0xb3121b;
/** Couleur du soleil du studio, et teintes extrêmes du réglage « teinte » (multipliées par la couleur de base). */
const KEY_COLOR = 0xfff4e6;
const WARM_TINT = 0xffb877;
const COOL_TINT = 0xb9d0ff;
/** Capsules de surbouchage des bouteilles de vin : couleur de la feuille (linéaire, métal). */
const SEAL_COLORS: Partial<Record<BottleModel, number>> = {
  bordelaise: 0x4a0710, alsacienne: 0xc9a24a, bourguignonne: 0x141414, champenoise: 0xd8b25a,
};
/** Relief de la feuille (× défaut) : coiffe de champagne en aluminium mince, très froissée ; capsules de vin plus lisses. */
const SEAL_RELIEF: Partial<Record<BottleModel, number>> = { champenoise: 1, bordelaise: 0.35, alsacienne: 0.35, bourguignonne: 0.35 };

/**
 * Relief procédural d'une feuille de surbouchage (repère local, mètres) : plis verticaux de fronçage là où la feuille,
 * taillée pour le plus grand diamètre, se resserre sur le goulot (rayon < rMax), plus un froissage fin partout. Normale par
 * gradient de hauteur en espace écran (Mikkelsen, dérivées non normalisées : relief en mètres, indépendant de la
 * résolution) ; rugosité modulée par le froissage.
 */
function foilRelief(rMax: number, amount: number): { normal: TslNode<'vec3'>; roughness: TslNode<'float'> } {
  const p = positionLocal, r = max(length(p.xz), float(1e-4));
  // Plis : bruit étiré le long de l'axe (≈ 4 mm × 5 cm), crêtes vives (1 − |n|) ; coordonnées sur un cylindre de rayon
  // fixe, pour une largeur de pli constante quel que soit le rayon local (et sans couture en φ).
  const c = p.xz.div(r).mul(0.05);
  const pleat = (k: number, kv: number) => float(1).sub(abs(mx_noise_float(vec3(c.x.mul(k), c.y.mul(k), p.y.mul(kv)))));
  // Fronçage irrégulier : plis par paquets (bruit lent), zones lisses entre eux.
  const patches = smoothstep(float(-0.25), float(0.35), mx_noise_float(vec3(c.x.mul(40), c.y.mul(40), p.y.mul(12))));
  // Pas de plis sur le dessus (normale proche de l'axe) : la hauteur y est constante, le bruit n'y dépendrait que de
  // l'angle et dessinerait des rayons convergeant vers l'axe ; le disque de la feuille reste plan, froissage seul.
  const side = smoothstep(float(0.55), float(0.85), abs(normalLocal.y)).oneMinus();
  const gather = clamp(float(rMax).sub(r).div(0.15 * rMax), 0.2, 1).mul(patches.mul(0.8).add(0.2)).mul(side);
  const crumple = mx_fractal_noise_float(p.mul(90), 3, 2.1, 0.5);
  const h = pleat(190, 18).add(pleat(470, 40).mul(0.35)).mul(gather).mul(0.0006).add(crumple.mul(0.00006)).mul(amount);
  const normal = Fn(() => {
    const dPdx = positionView.dFdx(), dPdy = positionView.dFdy();
    const R1 = dPdy.cross(normalView), R2 = normalView.cross(dPdx);
    const det = dPdx.dot(R1).mul(faceDirection);
    const dH = vec2(h.dFdx(), h.dFdy());
    const grad = det.sign().mul(dH.x.mul(R1).add(dH.y.mul(R2)));
    return det.abs().mul(normalView).sub(grad).normalize();
  })() as TslNode<'vec3'>;
  return { normal, roughness: materialRoughness.add(crumple.mul(0.12 * amount)) as TslNode<'float'> };
}

export interface BottleSceneOptions {
  /** Bouteille déjà construite (C23 : silhouette relevée d'une référence réelle) ; défaut : modèle des réglages. */
  bottle?: Bottle;
  /** Taille de la carte de givre (texels, carré). */
  wetSize?: number;
  /** Graine des gouttes (déterministe). */
  seed?: number;
  /** Réflexions d'écran (SSR) : false pour les compilateurs qui n'acceptent pas le shader SSR (FXC, voir README). */
  ssr?: boolean;
  /** Miroir plan du dessus d'un piédestal poli (pedestalMirror.ts) ; false : SSR seules, comme avant. Défaut true. */
  pedestalMirror?: boolean;
  /** Réglages (défaut : STUDIO_DEFAULTS ; STUDIO_DEFAULTS_C18 pour la variante « avant » des tests et de la planche). */
  settings?: StudioSettings;
  /**
   * Objet du lab à la place de la bouteille (src/studio/objects.ts) : verre plein, sans capsule, liquide, bulles,
   * étiquette ni débouchage (créés quand même, cachés : l'interface reste celle de la bouteille).
   */
  object?: StudioObject | null;
  /** Décor (src/studio/decor.ts) ; défaut 'studio'. Le soleil du décor est dans `settings.sun` (main.ts). */
  decor?: DecorId;
  /** Lumière indirecte en espace écran (étage `gi`) et ombres de contact du soleil ; par défaut actives pour les fruits. */
  gi?: boolean;
  contactShadows?: boolean;
  /**
   * Ombres et caustiques en haute définition (option « Haute » du volet Graphismes) : carte d'ombre de 4096² au lieu
   * de 2048², cartes des caustiques de 2048² au lieu de 1024² et grille de rayons doublée (même rapport rayons / texels :
   * plus dense, elle sème des points). Mémoire vidéo : ≈ 720 Mo au lieu de ≈ 180 Mo (`shadowCausticsMemory`).
   */
  highQuality?: boolean;
}

/** Mémoire vidéo (octets) des cartes d'ombre et de caustiques : 6 cartes géométriques Float32 RGBA, 3 d'éclairement
 *  Half RGBA, une profondeur 32 bits par carte de caustiques ; profondeur 32 bits de la carte d'ombre. */
export function shadowCausticsMemory(highQuality: boolean): number {
  const c = highQuality ? 2048 : 1024, s = highQuality ? 4096 : 2048;
  return c * c * (6 * 16 + 3 * 8 + 9 * 4) + s * s * 4;
}

export interface BottleScene {
  readonly stage: Stage;
  readonly bottle: Bottle;
  /** Objet du lab montré à la place de la bouteille (null : la bouteille). */
  readonly object: StudioObject | null;
  readonly caustics: CausticsManager;
  readonly glass: GlassMaterial;
  readonly glassMesh: Mesh;
  readonly wet: WetGlass;
  readonly bubbles: Bubbles;
  /** Débouchage (C22) : bouchon, jet de mousse, film sur le verre, mousse au sol. */
  readonly foam: FoamGusher;
  readonly key: DirectionalLight;
  readonly image: ImagePipeline;
  readonly scheduler: FrameScheduler;
  readonly root: Group;
  /** Rectangle de l'étiquette en UV (null : aucun calque visible). */
  readonly label: DecalLayout | null;
  /** Étiquette en calques : textures, images, sélection et contours des calques (src/studio/layers.ts). */
  readonly labelLayers: LayerLabel;
  readonly manager: BackdropManager;
  readonly group: GlassGroup;
  /** Givre (0–1) : pilote la buée cible et les microgouttes. */
  setFrost(v: number): void;
  /** Buée visée (0–1) : plancher de la buée avant le givre (la page s'en sert au démarrage). */
  setFog(v: number): void;
  /** CO₂ (0–1) : nombre et montée des bulles. */
  setCO2(v: number): void;
  /** Rétroéclairage (× référence) : disque, lumière de la base et diffusion dans le liquide. */
  setBacklight(v: number): void;
  /** Débouche la bouteille (C22) ; sans effet si elle l'est déjà. */
  pop(): void;
  /** Ouverture sans jet de mousse, pour le versement manuel. */
  setHandlingOpen(open: boolean): void;
  /**
   * Boisson (C22b) : profil du débouchage (pression, jet ou débordement, mousse) et couleurs du liquide. Le soda garde les
   * couleurs de la page. Rebouche d'abord si la bouteille est ouverte.
   */
  setDrink(d: Drink): void;
  /** Boisson en cours. */
  readonly drink: Drink;
  /** Rebouche : capsule remise, mousse retirée, milieu et flaque d'avant le débouchage. */
  recork(): void;
  /**
   * Lumière du studio : intensité (× réglage de la page) du soleil et des deux boîtes à lumière, azimut du soleil (degrés)
   * et teinte (−1 froide, 0 neutre, +1 chaude). Ombres et caustiques sont recalculées.
   */
  setLight(o: { intensity?: number; azimuth?: number; warmth?: number; elevation?: number }): void;
  /** Lumière du studio en cours (facteur d'intensité, azimut et élévation du soleil en degrés, teinte). */
  getLight(): { intensity: number; azimuth: number; warmth: number; elevation: number };
  /** Ombre douce du soleil (PCSS) : demi-angle de la source (degrés, uniform). */
  readonly pcss: PCSSHandle;
  /** Ambiance : intensité de l'environnement (reflets des boîtes, éclairage indirect), 1 = réglage de la page. */
  setAmbient(v: number): void;
  /** Affichage de la buée et du givre, et des gouttes (option liveOptions ; la simulation continue). */
  setShow(fog: boolean, drops: boolean): void;
  /** Matière de la plaque (option liveOptions). */
  setPlate(look: PlateLook): void;
  /** Calques de l'étiquette (copiés) : redessine les textures et replace le rectangle (uniforms, sans recompilation). */
  setLabelLayers(layers: readonly Layer[]): void;
  /** Marque gravée sur le capot de l'objet (flacon) ; sans gravure, sans effet. */
  setCapBrand(text: string): void;
  /**
   * Couleur du décor (#rrggbb ; null : d'origine) : matières teintables du décor (decor.ts) et couleur des reflets ;
   * décor « studio » : fond du cyclorama. Uniforms et environnement seulement, sans recompilation.
   */
  setDecorColor(hex: string | null): void;
  /** Couleur d'origine du décor (#rrggbb) ; null : décor sans couleur réglable. */
  readonly decorDefaultColor: string | null;
  /** Fonte des glaçons du bac (0 : givrés, 1 : petits, ronds, mouillés, dans l'eau de fonte) ; sans bac, sans effet. */
  setIceMelt(m: number): void;
  /** La scène a des glaçons (canette dans le bac). */
  readonly hasIce: boolean;
  /**
   * Canette imprimée : matériau du corps et impression cuite (couleur, métal / rugosité ; can.ts) pour le lancer de
   * rayons, qui ne lit pas les nœuds TSL. Null : pas de canette, ou finition brute.
   */
  readonly canPrint: { body: MeshPhysicalNodeMaterial; color: Texture; metalRough: Texture } | null;
  /** Le capot de l'objet porte une marque gravée. */
  readonly hasCapBrand: boolean;
  /** Calques de l'étiquette d'origine pour ce modèle de bouteille. */
  classicLayers(): Layer[];
  /** Pas de simulation : surface mouillée, flaque et bulles. dt = 0 : état inchangé. */
  simulate(dt: number, camera: PerspectiveCamera, drawingHeight: number): void;
  /** Rendu : capture du décor, puis pipeline (tant que sa compilation n'est pas finie, la frame d'avant reste affichée). */
  render(scene: Scene, camera: PerspectiveCamera): void;
  /**
   * Compile le pipeline d'image et la scène dans ses contextes de rendu, puis préchauffe ; résolu quand le GPU a fini
   * (à attendre avant la première frame présentée).
   */
  prepare(): Promise<void>;
  dispose(): void;
}

/**
 * Construit la scène « bouteille » dans `scene` (le décor et les lumières y sont ajoutés). Le renderer doit être sans
 * MSAA du canevas (`antialias: false`) : le pipeline d'image (TRAA, copies de profondeur) l'exige.
 */
export function buildBottleScene(renderer: WebGPURenderer, scene: Scene, camera: PerspectiveCamera, opts: BottleSceneOptions = {}): BottleScene {
  const SET: StudioSettings = opts.settings ?? STUDIO_DEFAULTS;
  const obj = opts.object ?? null;
  /** Canette (catégorie « Canettes ») : le verre de la scène devient les glaçons du bac (caché sans bac). */
  const CAN = obj?.can ?? null;
  /** Fruits : maillages à eux, verre caché, pas de caustiques. */
  const FRUIT = obj?.fruit ?? null;
  /** Fond du cyclorama du décor « studio » (couleur d'origine de setDecorColor). */
  const studioBackground = obj?.background ?? SET.background;
  // Décor : cyclorama, socle, flaque, disque de rétroéclairage, environnement PMREM des boîtes à lumière.
  const stage = createStage(renderer, {
    backlightRadius: 0.10, objectHeight: 1.0, cycloramaWidth: SET.cycloramaWidth, puddle: SET.puddleLook,
    localFloorEnvironment: SET.localFloorEnvironment,
    // Autres décors que « studio » : le cyclorama est caché, sa couleur ne sert plus qu'à l'environnement (reflets).
    background: (opts.decor && decorDef(opts.decor).environment) ?? studioBackground,
    envBoxes: SET.envBoxes, envCycloramaGain: SET.envCyclorama, plate: SET.liveOptions,
  });
  scene.add(stage.group);
  stage.backlight.setIntensity(SET.backlight);
  scene.environment = stage.environment;
  scene.environmentIntensity = 1;

  // Soleil du studio : direction de la boîte gauche (source des caustiques et des ombres).
  // Carte d'ombre active. L'avertissement « ShadowDepthTexture détruite » venait du premier rappel du ResizeObserver de la
  // page, qui recréait les cibles pendant la compilation (main.ts ignore désormais les redimensionnements de même taille).
  renderer.shadowMap.enabled = true;
  const key = new DirectionalLight(KEY_COLOR, SET.sun.intensity);
  const el = SET.sun.el * Math.PI / 180, az = SET.sun.az * Math.PI / 180;
  key.position.set(Math.cos(el) * Math.sin(az), Math.sin(el), Math.cos(el) * Math.cos(az)).multiplyScalar(8);
  key.castShadow = true;
  key.shadow.autoUpdate = false;
  const SHADOW_SIZE = opts.highQuality ? 4096 : 2048;
  key.shadow.mapSize.set(SHADOW_SIZE, SHADOW_SIZE);
  key.shadow.camera.left = -3.2; key.shadow.camera.right = 3.2; key.shadow.camera.top = 3.2; key.shadow.camera.bottom = -3.2;
  key.shadow.camera.near = 1; key.shadow.camera.far = 20;
  key.shadow.bias = -0.0005; key.shadow.normalBias = 0.02;
  scene.add(key);
  const pcss = installPCSS(key, { halfAngleDeg: 0.27 });
  key.shadow.needsUpdate = true;
  // Réglages de lumière du panneau (setLight) : facteurs sur les valeurs de la page.
  const light = { intensity: 1, azimuth: SET.sun.az, warmth: 0, elevation: SET.sun.el };
  const rectBase = stage.rectLights.map((l) => l.intensity);

  // Caustiques de la base et du cyclorama, lueur de la flaque dans l'eau (C15).
  // Cadre serré sur un petit objet (obj.caustics) : mêmes cartes et grille, plus de rayons et de texels sur lui.
  // Haute définition : cartes et grille doublées (voir `highQuality`).
  const CF = obj?.caustics, HQ = opts.highQuality ? 2 : 1;
  const caustics = new CausticsManager(renderer, {
    ...(CF ? { extent: CF.extent, center: new Vector3(0, stage.socleTop + obj!.y + CF.centerY, 0) } : { extent: 2.6, center: new Vector3(0, 0.5, 0) }),
    mapSize: 1024 * HQ, gridSize: (CF?.grid ?? 384) * HQ,
  });
  caustics.options.dispersion = true;
  caustics.options.softness = 0.27;
  caustics.options.accumulate = true;
  stage.materials.socle.emissiveNode = add(caustics.receiverNode() as TslNode<'vec3'>, stage.puddle.glow.mul(SET.puddleGlow));
  stage.materials.cyclorama.emissiveNode = caustics.receiverNode();
  // Autres décors : mur, sol et piédestal à la place du cyclorama, du socle et du disque de rétroéclairage.
  let decorSet: DecorSet | null = null;
  if (opts.decor && opts.decor !== 'studio') {
    decorSet = createDecorSet(opts.decor, stage.socleTop, () => caustics.receiverNode());
    stage.group.add(decorSet.group);
    stage.cyclorama.visible = false;
    stage.socle.visible = false;
    stage.backlight.disk.visible = false;
  }

  // Bouteille (C9), capsule, verre custom avec UV périodiques (couture) pour la surface mouillée (C12).
  const root = new Group();
  scene.add(root);
  const bottle = opts.bottle ?? createBottle({ scale: 4, model: SET.model });
  const glass = new GlassMaterial({ samples: SET.glass.samples });
  glass.color.set(SET.glass.color);
  glass.roughness = SET.glass.roughness;
  // Reflets du verre : environnement de la scène plus la boîte frontale (envBoxes), le décor garde le sien.
  if (stage.highlightEnvironment) glass.envMap = stage.highlightEnvironment;
  glass.setIOR(SET.glass.ior);
  glass.setGlassParams({
    thickness: SET.glass.thickness, thicknessMode: 'measured', dispersion: SET.glass.dispersion,
    transmission: 1, internalBlur: 0, attenuationColor: new Color(SET.glass.attenuationColor),
    attenuationDistance: SET.glass.attenuationDistance, distortion: 0, distortionScale: 0.6, temporalDistortion: 0.2,
  });
  const glassGeometry = CAN ? CAN.tray?.ice ?? new BoxGeometry(0.01, 0.01, 0.01) : obj ? obj.geometry : bottle.glass;
  const glassMesh = new Mesh(glassGeometry, glass);
  glassMesh.name = 'glass';
  glassMesh.position.set(0, stage.socleTop + (CAN ? 0 : obj?.y ?? 0), 0);
  glassMesh.rotation.y = CAN ? 0 : obj?.rotationY ?? 0;
  glassMesh.userData.wrapU = obj ? obj.wrapU : true;
  glassMesh.visible = !FRUIT && (!CAN || CAN.tray !== null);
  root.add(glassMesh);
  const eyewearEnvironment = obj?.eyewear ? createEyewearEnvironment(renderer) : null;
  if (CAN) {
    // Glace : ior 1,31, dispersion faible, légère teinte bleutée dans l'épaisseur, flou interne (glace trouble au cœur)
    // et surface fondue un peu rugueuse.
    glass.color.set('#ffffff');
    glass.roughness = 0.07;
    glass.setIOR(1.31);
    glass.setGlassParams({
      thickness: 0.1, dispersion: 0.08, internalBlur: 0.25, attenuationColor: new Color('#d3ecf7'), attenuationDistance: 0.5,
    });
  }
  if (obj?.interior) {
    // Contenu en maillages : la réfraction s'arrête à la cavité, 4 mm derrière la paroi. Avec la mesure jusqu'à la face arrière, le
    // rayon sortait loin de la cavité et le jus ne se voyait plus qu'au centre. Le disque du rétroéclairage déborderait
    // du petit fond du flacon.
    glass.setGlassParams({ thickness: 0.018 });
    stage.backlight.disk.visible = false;
  }
  // Glaçons : givre de surface, cœur laiteux et fonte (src/studio/ice.ts ; rugosité et flou interne repris par la fonte).
  const ice = CAN?.tray ? new IceLook(CAN.tray.ice, glass, { count: CAN.tray.count, floorY: CAN.tray.floorY, trayInner }) : null;
  /** Canette : corps (surface mouillée), languette, bac ; matériaux posés après la surface mouillée. */
  const canGroup = new Group();
  canGroup.name = 'canette';
  const canBody = CAN ? new Mesh(CAN.can.body) : null;
  let canMats: CanMaterials | null = null;
  const trayMat = CAN?.tray ? createTrayMaterial() : null;
  if (CAN && canBody) {
    canGroup.position.set(0, stage.socleTop + obj!.y, 0);
    canGroup.rotation.y = obj!.rotationY;
    canBody.name = 'canette.corps';
    canBody.castShadow = true; canBody.receiveShadow = true;
    canGroup.add(canBody);
    root.add(canGroup);
    if (CAN.tray && trayMat) {
      const tray = new Mesh(CAN.tray.tray, trayMat);
      tray.name = 'bac';
      tray.position.set(0, stage.socleTop, 0);
      tray.castShadow = true; tray.receiveShadow = true;
      root.add(tray);
      if (ice) tray.add(ice.water);   // eau de fonte : repère du bac
    }
  }
  const manager = new BackdropManager(renderer);
  const group = manager.addGroup(glassMesh, { captureSamples: 1 });
  // Contenu en maillages (obj.interior) : il n'existe que dans ces captures, à pleine résolution pour rester net.
  manager.setGroupOptions(group, { backside: true, backsideThickness: 0.35, backdropResolutionScale: obj?.interior ? 1 : 0.75, backsideResolutionScale: obj?.interior ? 1 : 0.5 });
  caustics.addSource(glassMesh);
  // Canette sans bac : pas de verre visible, pas de caustiques.
  if ((CAN && !CAN.tray) || FRUIT) caustics.enabled = false;
  if (FRUIT) {
    root.add(FRUIT.group);
    scene.add(FRUIT.back, FRUIT.back.target);
    FRUIT.attach(stage.environment, key, () => scene.environmentIntensity);
    // Pas de disque de rétroéclairage sous une planche ; carte du soleil resserrée : 0,8 mm par texel au lieu de 1,6, et
    // un décalage de normale de 5 mm laisserait la lumière passer entre les drupes.
    stage.backlight.disk.visible = false;
    stage.backlight.light.visible = false;
    const k = key.shadow.camera;
    k.left = -1.6; k.right = 1.6; k.top = 1.6; k.bottom = -1.6;
    k.updateProjectionMatrix();
    key.shadow.normalBias = 0.004; key.shadow.bias = -0.0003;
    key.shadow.needsUpdate = true;
  }
  /** Ouverture de la profondeur de champ : celle du studio floute tout à la distance d'un plan rapproché. */
  const dofAperture = FRUIT ? 0.14 : SET.dof.aperture;

  const seal = bottle.capKind === 'surbouchage';
  const capMat = seal
    ? new MeshPhysicalNodeMaterial({ color: SEAL_COLORS[bottle.model] ?? CAP_COLOR, metalness: 0.9, roughness: 0.3, clearcoat: 0.3, clearcoatRoughness: 0.2 })
    : new MeshPhysicalNodeMaterial({ color: CAP_COLOR, metalness: 0.6, roughness: 0.28, clearcoat: 1, clearcoatRoughness: 0.05 });
  capMat.name = 'capsule';
  if (seal) {
    bottle.cap.computeBoundingBox();
    const foil = foilRelief(bottle.cap.boundingBox!.max.x, SEAL_RELIEF[bottle.model] ?? 0.35);
    capMat.normalNode = foil.normal;
    capMat.clearcoatNormalNode = foil.normal;   // le vernis suit la feuille froissée
    capMat.roughnessNode = foil.roughness;
  }
  if (bottle.model === 'studio') {
    // Capsule couronne : anneau imprimé sur le dessus (rayon 0,041–0,044 H), plus clair, comme le cercle de la référence.
    const H = bottle.height, r = length(positionLocal.xz).div(H);
    const ring = smoothstep(float(0.0405), float(0.0412), r).mul(smoothstep(float(0.0436), float(0.0443), r).oneMinus());
    const top = smoothstep(float(0.9985 * H), float(0.9995 * H), positionLocal.y);
    capMat.colorNode = mix(materialColor, vec3(0.85, 0.62, 0.56), ring.mul(top));
  }
  const cap = new Mesh(bottle.cap, capMat);
  cap.position.set(0, stage.socleTop, 0); cap.castShadow = true; cap.receiveShadow = true;
  cap.visible = !obj;
  root.add(cap);
  // Capot opaque de l'objet (flacon de parfum, monture de la loupe) : dans le repère du verre.
  let objCap: Mesh | null = null;
  /** Marque gravée sur le capot (flacon) ; null : capot sans gravure. */
  let capBrand: { setText(text: string): void } | null = null;
  if (obj?.cap) {
    const C = obj.cap;
    const capMatObj = new MeshPhysicalNodeMaterial({ color: C.color, metalness: C.metalness, roughness: C.roughness });
    // Reflets du verre (boîte frontale comprise) : une face plate tournée vers la caméra (bande sertie de « Pure
    // Diamonds ») reflétait sinon le devant sombre de la scène et virait au brun.
    if (stage.highlightEnvironment) capMatObj.envMap = stage.highlightEnvironment;
    if (C.engrave) { capBrand = C.engrave(capMatObj); capBrand.setText(C.brand ?? ''); }
    objCap = new Mesh(C.geometry, capMatObj);
    objCap.name = 'capot';
    objCap.position.copy(glassMesh.position); objCap.rotation.y = glassMesh.rotation.y;
    objCap.castShadow = true; objCap.receiveShadow = true;
    root.add(objCap);
    for (const part of C.parts ?? []) {
      const material = new MeshPhysicalNodeMaterial({color:part.color,metalness:part.metalness,roughness:part.roughness,transmission:part.transmission??0,thickness:.008,ior:1.46,vertexColors:part.geometry.hasAttribute('color')});
      if(stage.highlightEnvironment) material.envMap=stage.highlightEnvironment;
      const mesh=new Mesh(part.geometry,material);mesh.name=part.name??'Détail de monture';mesh.castShadow=true;mesh.receiveShadow=true;objCap.add(mesh);
    }
  }
  // Strass du chaînon (« Pure Diamonds ») : taille brillant, facettes claires et sombres, éclats (createJewelMaterial,
  // perfume.ts) ; reflets : l'environnement du verre (boîte frontale comprise).
  if (obj?.jewels) {
    const jm = createJewelMaterial(stage.highlightEnvironment);
    const jewels = new Mesh(obj.jewels, jm);
    jewels.name = 'strass';
    jewels.position.copy(glassMesh.position); jewels.rotation.y = glassMesh.rotation.y;
    // Pas d'ombre portée : des pierres de 2 à 3 mm sont plus petites qu'un texel de la carte d'ombre ; leurs ombres sur la
    // bande et les chatons changeaient d'une image à l'autre (taches qui vibraient derrière les pierres).
    jewels.castShadow = false;
    root.add(jewels);
  }
  /**
   * Loupe (obj.aim) : axe Y local vers le soleil, centre à la focale du foyer visé sur le socle. Manche (X local) dans le
   * plan perpendiculaire à l'axe, du côté du fond, incliné vers le socle autant que sa longueur le permet sans le toucher.
   * Soleil rasant : la lentille est relevée au-dessus du socle (le foyer passe alors sous sa surface).
   */
  const aimObject = (): void => {
    const A = obj?.aim;
    if (!A) return;
    const axis = key.position.clone().sub(key.target.position).normalize();
    const centre = new Vector3(A.focus[0], stage.socleTop, A.focus[1]).addScaledVector(axis, A.focal);
    const clearance = 0.02;
    centre.y = Math.max(centre.y, stage.socleTop + A.radius * Math.sqrt(Math.max(0, 1 - axis.y * axis.y)) + clearance);
    const side = new Vector3(0, 1, 0).cross(axis);
    if (side.lengthSq() < 1e-6) side.set(1, 0, 0);
    side.normalize();
    if (side.z > 0) side.negate();
    const down = new Vector3().crossVectors(axis, side);
    if (down.y > 0) down.negate();
    const room = (centre.y - stage.socleTop - clearance) / (A.reach * Math.max(1e-3, -down.y));
    const tilt = Math.asin(Math.min(Math.sin(Math.PI / 3), Math.max(0, room)));
    const handle = side.multiplyScalar(Math.cos(tilt)).addScaledVector(down, Math.sin(tilt)).normalize();
    const basis = new Matrix4().makeBasis(handle, axis, new Vector3().crossVectors(handle, axis));
    for (const m of [glassMesh, objCap]) {
      if (!m) continue;
      m.position.copy(centre);
      m.quaternion.setFromRotationMatrix(basis);
    }
  };
  aimObject();

  // Intérieur du flacon : maillages de capture, dans le repère du verre.
  for (const part of obj?.interior?.meshes(glass.glass.medium, stage.highlightEnvironment ?? null, glassMesh.position.y) ?? []) {
    part.position.copy(glassMesh.position); part.rotation.y = glassMesh.rotation.y;
    root.add(part);
  }

  // Milieu composite (C10) : liquide sous la ligne de remplissage, mousse dorée, air dans le goulot. Objet : verre plein.
  const M = SET.medium;
  glass.setMedium({
    enabled: !obj, fillHeight: stage.socleTop + bottle.liquid.fillHeight, foamThickness: M.foamThickness,
    liquidColor: new Color(M.liquid), liquidDistance: M.liquidDistance,
    airColor: new Color(M.airColor), airDistance: M.airDistance,
    foamColor: new Color(M.foamColor), foamDensity: M.foam, foamAmbient: M.foamAmbient,
    foamTopColor: new Color(M.foamTopColor), foamTopGain: M.foamTopGain, foamTopDensity: M.foamTopDensity, foamTopScatter: M.foamTopScatter, foamTopAmount: M.foamTopAmount,
    iorLiquid: 1.34, iorAir: 1.02,
  });
  /** Contenu d'un verre à bière (objet avec milieu), posé après la boisson par défaut (voir `setDrink` plus bas). */
  const OM = obj?.medium;
  glass.foamTopGraph = SET.foamTop;
  glass.foamDetailGraph = SET.foamDetail;
  glass.setMedium({ foamDetail: SET.foamDetail ? 1 : 0, foamCellSize: 0.012 });

  // Diffusion dans le liquide (C17) : la lumière du rétroéclairage entre par la base.
  const S = SET.scatter;
  const applyScatterNow = (backlight: number): void => applyGlassScatter(glass.glass, {
    liquid: new Color('#ffffff').multiplyScalar(obj ? OM?.scatter ?? 0 : S.liquid),
    foam: new Color('#ffffff').multiplyScalar(obj && !OM ? 0 : OM?.foamScatter ?? S.foam),
    g: S.g,
    backlight: new Color(BACKLIGHT_RGB).multiplyScalar(backlight),
    baseY: stage.socleTop,
  });
  applyScatterNow(SET.backlight);

  // Étiquette (C13) en calques, posés sur la bouteille ; turn = 0 face à l'azimut des plans de la chorégraphie.
  const labelU = (Math.atan2(0.95, 1.35) / (2 * Math.PI) + 1) % 1;
  const labelLayers = new LayerLabel({ profile: bottle.profile, metersPerV: bottle.metersPerV, frontU: labelU });
  let layers: Layer[] = labelLayers.classic(bottle.labelBottom);
  let label: DecalLayout | null = null;
  // Aucun calque : rectangle vide (du = 0, rien n'est dedans), le décalque reste en place (pas de recompilation).
  const EMPTY: DecalLayout = { u0: 0, v0: 0, du: 0, dv: 1, widthM: 1, heightM: 1 };
  /**
   * Redessine les calques et replace le rectangle : uniforms seulement (encre, relief et bascule du panneau Moteur
   * gardés). Les finitions n'entrent dans le graphe du verre que si un calque visible les utilise : l'étiquette mate
   * garde le graphe d'avant les finitions, et une finition nouvelle recompile une fois.
   */
  function drawLabel(first = false): void {
    // Eyewear has no bottle label. Composing an invisible decal would replace its coating nodes.
    if (obj?.eyewear) return;
    label = labelLayers.draw(layers);
    const D = glass.decalU, used = labelLayers.used;
    const finishKinds = { metal: used.has('metal'), fluo: used.has('fluo'), irid: used.has('irise'), holo: used.has('holo') };
    const finish = [...used].some((f) => f !== 'mat') ? labelLayers.finish : null;
    glass.setDecal(labelLayers.ink, first
      ? { layout: label ?? EMPTY, inkColor: new Color(...SET.ink), relief: SET.inkRelief, enabled: !obj, finish, finishKinds }
      : { layout: label ?? EMPTY, inkColor: D.inkColor.value as Color, relief: D.reliefMM.value as number, enabled: (D.enabled.value as number) > 0.5, finish, finishKinds });
  }
  drawLabel(true);
  labelLayers.onFontLoaded = () => drawLabel();

  // Surface mouillée : givre et gouttes. Les coulures alimentent la flaque (C15).
  const W = SET.wet;
  // Canette : la surface mouillée est sur le métal (corps), pas sur les glaçons.
  const wet = new WetGlass(renderer, canBody ?? glassMesh, { size: opts.wetSize ?? 1024, seed: opts.seed ?? 1234, wrapU: glassMesh.userData.wrapU === true, grain: W.grain > 0, show: SET.liveOptions });
  Object.assign(wet.params, {
    fogTarget: 0, frost: 0, condensation: W.condensation, evaporation: W.evaporation, rain: W.rain,
    nucleation: W.nucleation, lensDepth: W.lens, scale: W.scale,
    fogOpacity: SET.fogOpacity, fogRoughness: SET.fogRoughness, fogSheen: SET.fogSheen, glint: W.glint, grain: W.grain,
  });
  wet.clear();
  // Coulures → flaque au pied ; dans le bac, l'eau reste entre les glaçons.
  if (!CAN?.tray) wet.onDripEnd(() => stage.puddle.addDrip());
  // Masque par sommet `aWet` (C22) : 1 sur le verre, 0 dans le goulot percé du débouchage (foam.ts, openNeckGeometry), où
  // il n'y a ni buée ni gouttes. Sans lui, la ligne de la lèvre, étirée sur tout l'alésage, y dessinait des larmes en étoile.
  bottle.glass.setAttribute('aWet', new BufferAttribute(new Float32Array(bottle.glass.attributes.position!.count).fill(1), 1));
  const wetIn = wet.inputs;
  if (CAN && canBody) {
    canMats = createCanMaterials(CAN.can, CAN.finish, wetIn);
    canBody.material = canMats.body;
    const tab = new Mesh(CAN.can.tab, canMats.tab);
    tab.name = 'canette.languette';
    tab.castShadow = true; tab.receiveShadow = true;
    canGroup.add(tab);
  } else if (!obj?.eyewear) glass.setSurface({ ...wetIn, show: (wetIn.show ?? vec2(1, 1)).mul(attribute('aWet', 'float')) });
  // Glaçons : leur propre couche de surface (givre fixe, perles de fonte), la surface mouillée restant sur le métal.
  if (ice) { glass.setSurface(ice.inputs); ice.setLightDirection(key.position); }
  // Voile teinté devant le liquide rouge de la bouteille seulement (devant une bière, la buée reste blanche).
  glass.setVeilTint(SET.veilTint && !obj ? new Color(SET.veilTint) : null);
  if(obj?.eyewear){
    applyEyewearLensLook(glass,obj.eyewear.lens??(obj.eyewear.bronze?'bronze':'blue'));
    glass.envMap=eyewearEnvironment!.texture;
    objCap?.traverse(o=>{if(o instanceof Mesh && o.material instanceof MeshPhysicalNodeMaterial)o.material.envMap=eyewearEnvironment!.texture;});
  }
  if (SET.puddle > 0) stage.puddle.setVolume(SET.puddle);

  // Bulles de CO₂ (C14) : repère de la bouteille, à sa base ; vues à travers le verre seulement.
  // 1 400 instances : les trains de bulles de la bière et du champagne (C22b) en demandent plus que les 400 de C14.
  // Verre à bière (objet dont le contenu a des bulles) : profil du verre, du fond du liquide au bas de la mousse.
  const OB = obj?.medium?.bubbles ? obj.medium : null;
  const bubbles = OB
    ? new Bubbles(OB.bubbles!.profile, OB.fill - OB.foamThickness, { scale: 4, environment: stage.environment, maxInstances: 1400, bottom: OB.bottom + 0.01 })
    : new Bubbles(bottle.profile, bottle.liquid.fillHeight, { scale: 4, environment: stage.environment, maxInstances: 1400 });
  bubbles.mesh.position.set(0, stage.socleTop + (OB ? obj!.y : 0), 0);
  const box = stage.rectLights[0];
  if (box) bubbles.setLightDirection({ x: box.position.x, y: box.position.y - stage.socleTop, z: box.position.z });
  bubbles.setCO2(SET.co2);
  bubbles.mesh.visible = !obj || !!OB;
  root.add(bubbles.mesh);

  // Débouchage (C22) : la mousse sort par le goulot, coule sur le verre (elle essuie la buée et y sème des gouttes) et
  // retombe en liquide dans la flaque. Pendant le jet, la colonne de mousse du milieu composite monte à la lèvre et prend
  // la couleur de la mousse ; les bulles s'emballent. Au repos, le liquide reste plus bas (le volume est sorti).
  let co2 = SET.co2;
  let mediumRest: Color | null = null;
  const foam = new FoamGusher(bottle, stage.socleTop, cap, {
    scale: 4, foamThickness: M.foamThickness, socleRadius: SOCLE_RADIUS,
    onMedium(top, thickness, k) {
      const md = glass.glass.medium;
      if (k > 0 && !mediumRest) mediumRest = (md.foamColor.value as Color).clone();
      const foamColor = mediumRest ? mediumRest.clone().lerp(foam.color, Math.min(1, 1.5 * k)) : undefined;
      glass.setMedium({ fillHeight: top, foamThickness: thickness, ...(foamColor ? { foamColor } : {}) });
      bubbles.setCO2(Math.max(co2, k));
      if (k === 0) { mediumRest = null; bubbles.setFillHeight(top - stage.socleTop); }
    },
    onFilm(u, v, r, drop) {
      wet.wipe(u, v, 1.6 * r, 0.9);
      if (drop) wet.addDrop(u, v, Math.min(0.01, 0.28 * r));
    },
    onPuddle(dV) { stage.puddle.setVolume(stage.puddle.volume + dV); },
    // Bouchon parti : le goulot est percé (sinon le sommet du verre plein reste un disque de verre fermé).
    onOpen(open) { glassMesh.geometry = open ? foam.openGlass : bottle.glass; scheduler.invalidate(); },
  });
  foam.params.pressure = SET.co2;
  foam.group.visible = !obj;
  root.add(foam.group);
  let puddleAtPop = 0;
  /** Liquide et bande de mousse de chaque boisson ; le soda garde ceux de la page (SET.medium). */
  const drinkMedium = (d: Drink): DrinkMedium => d === 'soda'
    ? { liquid: M.liquid, liquidDistance: M.liquidDistance, foamColor: M.foamColor, foamAmbient: M.foamAmbient, foamScatter: S.foam }
    : DRINK_MEDIUM[d];
  const setDrink = (d: Drink): void => {
    if (foam.isPopped) { foam.reset(); stage.puddle.setVolume(puddleAtPop); bubbles.setCO2(co2); }
    foam.setDrink(d);
    bubbles.setStyle(DRINK_BUBBLES[d]);
    foam.params.pressure = co2;
    if (OM) return;   // verre à bière : son contenu est fixe (ci-dessous)
    const m = drinkMedium(d);
    glass.setMedium({ liquidColor: new Color(m.liquid), liquidDistance: m.liquidDistance, foamColor: new Color(m.foamColor), foamAmbient: m.foamAmbient });
    applyGlassScatter(glass.glass, { foam: new Color('#ffffff').multiplyScalar(m.foamScatter) });
    // Gouttes, filets et flaques du débouchage : couleur du liquide de la boisson (en mince épaisseur, voir foam.ts).
    foam.setLiquidColor(new Color(m.liquid));
  };
  // Bouteille champenoise : champagne ; les autres : soda (la page peut en choisir une autre). Verre à bière : bulles
  // de la bière (trains de bulles fines).
  setDrink(OB ? 'biere' : bottle.model === 'champenoise' ? 'champagne' : 'soda');
  // Verre à bière (objet avec contenu) : bière entre le fond du bol et la mousse ; dessous (pied, jambe) et dans le
  // mince espace sous le buvant, « air » à l'ior et à l'atténuation du verre. Mousse : celle de la boisson « bière »
  // (ambiant et σs faibles : avec le σs du soda, la mousse s'allumait en orange au rétroéclairage).
  // Col de mousse en 3D sur le buvant (mousse détaillée seulement), dans le repère du verre.
  let foamHead: FoamHead | null = null;
  if (OM?.head && SET.foamDetail) {
    foamHead = createFoamHead({ ...OM.head, color: OM.foamColor });
    foamHead.mesh.name = 'foam-head';
    foamHead.mesh.position.copy(glassMesh.position); foamHead.mesh.rotation.y = glassMesh.rotation.y;
    root.add(foamHead.mesh);
  }
  if (OM) {
    const base = stage.socleTop + obj!.y;
    glass.setMedium({
      enabled: true, fillHeight: base + OM.fill, liquidBottom: base + OM.bottom, liquidBottomCurve: OM.bottomCurve ?? 0, foamThickness: OM.foamThickness,
      liquidColor: OM.liquid, liquidDistance: OM.liquidDistance,
      airColor: new Color(SET.glass.attenuationColor), airDistance: SET.glass.attenuationDistance, iorAir: SET.glass.ior,
      foamColor: OM.foamColor, foamDensity: OM.foamDensity, foamAmbient: OM.foamAmbient ?? DRINK_MEDIUM.biere.foamAmbient,
      // Col de mousse en 3D : il fait le dessus ; la bande vue à travers le verre garde la mousse détaillée sous tous les angles.
      ...(foamHead ? { foamTopAmount: 0 } : {}),
    });
    applyGlassScatter(glass.glass, {
      liquid: new Color('#ffffff').multiplyScalar(OM.scatter),
      foam: new Color('#ffffff').multiplyScalar(OM.foamScatter ?? DRINK_MEDIUM.biere.foamScatter),
    });
  }

  // Pipeline d'image (C16) : scène en MRT, réflexions d'écran, TRAA, profondeur de champ, bloom, AgX/ACES.
  // Cible `sss` : 40 octets par échantillon. Sous cette limite (mobiles), le rendu garde tout sauf le flou d'écran.
  const attachmentBytes = (renderer.backend as unknown as { device?: { limits?: { maxColorAttachmentBytesPerSample?: number } } }).device?.limits?.maxColorAttachmentBytesPerSample ?? 32;
  // Couleur diffuse rangée dans les canaux libres de la passe de scène : l'étage `gi` la remultiplie au rebond.
  const image = new ImagePipeline(renderer, scene, camera, FRUIT && attachmentBytes >= 40 ? FRUIT.stage : null, { albedo: true });
  image.contactLight = key;
  // Fruits : reflets d'écran sur les vernis (jus, drupes, grains), rebond entre les fruits, ombres de contact.
  image.configure({
    ...SET.image, ssr: opts.ssr ?? (FRUIT ? true : SET.image.ssr),
    ...(FRUIT ? { coatSSR: opts.ssr ?? true } : {}), gi: opts.gi ?? !!FRUIT, contactShadows: opts.contactShadows ?? !!FRUIT,
  });
  image.bloomStrength.value = SET.bloom.strength;
  image.bloomThreshold.value = SET.bloom.threshold;
  // Profondeur de champ : ouverture et transition modérées. À l'ouverture du lab (4) et à 1 à 2 m de la cible, le disque
  // de flou couvre toute l'image (mesuré : image plate).
  image.dofAperture.value = dofAperture;
  image.dofFocalLength.value = SET.dof.focalLength;

  // Ordonnanceur : ombres et caustiques ne sont recalculées que si la scène a changé (ou tant qu'elles convergent).
  const scheduler = new FrameScheduler();
  scheduler.trackLight('sun', () => key);
  scheduler.trackObjects('glass', () => [glassMesh]);
  scheduler.add('caustiques', {
    deps: ['sun', 'glass'], enabled: () => caustics.enabled,
    converged: () => caustics.converged, run: () => caustics.update(scene, key, [glassMesh]),
  });
  scheduler.invalidate();

  // Dessus du support poli : miroir plan sous l'objet, à la place des SSR (src/studio/pedestalMirror.ts). Piédestal des
  // décors s'il est assez lisse ; socle du décor « studio » quand le reflet du socle (coatSSR) est demandé et que la
  // plaque est assez lisse (elle change sur place, d'où la condition vérifiée à chaque image).
  const pedestal = decorSet?.pedestal ?? null;
  let mirror: PedestalMirror | null = null;
  if (opts.pedestalMirror !== false) {
    if (pedestal) {
      const m = pedestal.material;
      if (m instanceof MeshPhysicalNodeMaterial && (m.clearcoat >= 0.5 ? m.clearcoatRoughness : m.roughness) <= MIRROR_MAX_ROUGHNESS) {
        mirror = new PedestalMirror(pedestal, pedestal.position.y + PEDESTAL.height / 2);
      }
    } else if (!decorSet) {
      mirror = new PedestalMirror(stage.socle, stage.socleTop, () => image.currentFlags?.coatSSR === true);
    }
  }
  mirror?.include(root);

  return {
    stage, bottle, object: obj, caustics, glass, glassMesh, wet, bubbles, foam, key, image, scheduler, root, manager, group, pcss,
    get label() { return label; },
    labelLayers,
    setFrost(v) { wet.params.frost = Math.min(1, Math.max(0, v)); },
    setFog(v) { wet.params.fogTarget = Math.min(1, Math.max(0, v)); },
    setCO2(v) { co2 = v; foam.params.pressure = v; bubbles.setCO2(v); },
    // Seule la source de la diffusion suit le rétroéclairage : σs et g restent ceux du panneau Moteur.
    setDrink,
    get drink() { return foam.drink; },
    pop() { if (!obj && !foam.isPopped) { puddleAtPop = stage.puddle.volume; foam.pop(); } },
    setHandlingOpen(open) {
      if (obj) return;
      glassMesh.geometry = open ? foam.openGlass : bottle.glass;
      cap.visible = !open;
      scheduler.invalidate(); key.shadow.needsUpdate = true;
    },
    recork() { if (foam.isPopped) { foam.reset(); stage.puddle.setVolume(puddleAtPop); bubbles.setCO2(co2); } },
    setBacklight(v) { stage.backlight.setIntensity(v); applyGlassScatter(glass.glass, { backlight: new Color(BACKLIGHT_RGB).multiplyScalar(v) }); },
    setLight(o) {
      if (o.intensity !== undefined) light.intensity = Math.max(0, o.intensity);
      if (o.azimuth !== undefined) light.azimuth = o.azimuth;
      if (o.warmth !== undefined) light.warmth = Math.min(1, Math.max(-1, o.warmth));
      if (o.elevation !== undefined) light.elevation = Math.min(89, Math.max(2, o.elevation));
      const tint = (base: number): Color => {
        const c = new Color(base), w = light.warmth;
        return w >= 0 ? c.lerp(new Color(WARM_TINT).multiply(c), w) : c.lerp(new Color(COOL_TINT).multiply(c), -w);
      };
      key.intensity = SET.sun.intensity * light.intensity;
      key.color.copy(tint(KEY_COLOR));
      const a = light.azimuth * Math.PI / 180, e = light.elevation * Math.PI / 180;
      key.position.set(Math.cos(e) * Math.sin(a), Math.sin(e), Math.cos(e) * Math.cos(a)).multiplyScalar(8);
      aimObject();
      key.shadow.needsUpdate = true;
      stage.rectLights.forEach((l, i) => { l.intensity = rectBase[i]! * light.intensity; l.color.copy(tint(0xffffff)); });
    },
    getLight() { return { ...light }; },
    setAmbient(v) {
      scene.environmentIntensity = Math.max(0, v);
      glass.envMapIntensity = Math.max(0, v);
    },
    setShow(fog, drops) { wet.setShow(fog ? 1 : 0, drops ? 1 : 0); },
    setPlate(look) { stage.setPlate(look); },
    setLabelLayers(next) { layers = next.map((l) => ({ ...l })); drawLabel(); },
    setCapBrand(text) { capBrand?.setText(text); },
    setDecorColor(hex) {
      stage.setBackground(decorSet ? decorSet.setColor(hex) : hex ?? studioBackground);
    },
    decorDefaultColor: decorSet ? decorSet.defaultColor : '#' + new Color(studioBackground).getHexString(),
    setIceMelt(m) {
      if (!ice || m === ice.value) return;
      ice.setMelt(m);
      scheduler.invalidate();   // caustiques : la forme des glaçons a changé
      key.shadow.needsUpdate = true;
    },
    hasIce: ice !== null,
    canPrint: canMats?.pathTracerMaps ? { body: canMats.body, ...canMats.pathTracerMaps } : null,
    hasCapBrand: capBrand !== null,
    classicLayers() { return labelLayers.classic(bottle.labelBottom); },
    simulate(dt, camera, drawingHeight) {
      const pxPerMetre = drawingHeight / (2 * Math.tan((camera.fov * Math.PI) / 360));
      bubbles.setView(camera.position, pxPerMetre);
      // Mousse détaillée : la lumière principale (direction, teinte, intensité relative à celle du décor).
      glass.setFoamLight(key.position.clone().sub(key.target.position), key.color.clone().multiplyScalar(key.intensity / SET.sun.intensity));
      FRUIT?.update(renderer);
      if (dt <= 0) return;
      wet.setLight(key.position);
      ice?.setLightDirection(key.position);
      if ((glass.glass.medium.motion.value as number) === 0) foam.update(dt);
      // La mousse en mouvement change les ombres (carte d'ombre recalculée à la demande, voir le soleil plus haut).
      if (foam.active) key.shadow.needsUpdate = true;
      if (!wet.idle || foam.active) wet.update(dt);
      stage.puddle.update(dt);
      bubbles.update(dt);
    },
    render(sceneNow, cam) {
      scheduler.run();
      // Miroir du support : capture du verre pour sa caméra, son rendu, puis la capture de la vue principale.
      // Les captures du verre suivent l'échelle de rendu de la scène (suréchantillonnage temporel).
      manager.setRenderScale(image.renderScale);
      if (image.ready && mirror?.active) { manager.capture(sceneNow, mirror.camera(cam)); mirror.update(renderer, sceneNow, cam); }
      else mirror?.update(renderer, sceneNow, cam);
      manager.capture(sceneNow, cam);
      // Pipeline en recompilation (reconfiguration) : pas de rendu direct, dont les pipelines (cible du canevas, sans MRT)
      // ne sont plus compilés au chargement et se créeraient en synchrone ; la frame d'avant reste à l'écran.
      if (image.ready) image.render(); else image.reset();
    },
    async prepare() {
      // Compilation, puis trois frames de préchauffage : après une (re)configuration du pipeline, les deux premières
      // frames sont sombres (les nœuds du graphe se compilent au premier rendu ; mesuré, voir README).
      // Le planificateur tourne aussi pendant le préchauffage : les caustiques se calculent avant la première frame présentée.
      await image.prepare();
      // Captures du verre compilées en asynchrone, dans leurs vrais contextes (la page compilait la scène pour le canevas,
      // que le pipeline d'image n'utilise pas). La passe de scène ne se précompile pas : rendue à l'intérieur du graphe
      // d'image, elle reçoit de three r186 un WGSL aux déclarations dans un autre ordre que celui de compileAsync, même
      // avec sa cible et son MRT (PassNode.compileAsync), donc d'autres pipelines (mesuré) ; les siens se créent au
      // préchauffage.
      await manager.compileAsync(scene, camera);
      for (let k = 0; k < 3; k++) {
        scheduler.run();
        if (mirror?.active) manager.capture(scene, mirror.camera(camera));
        mirror?.update(renderer, scene, camera);
        manager.capture(scene, camera);
        image.render();
      }
      // « Prêt » quand le GPU a fini ces frames : les pipelines créés au préchauffage (ombres, caustiques, étages de
      // l'image) y sont compilés ; sans cette attente, la page restait figée ≈ 5 s après « prêt » (mesuré, Chrome).
      await (renderer.backend as unknown as { device: { queue: { onSubmittedWorkDone(): Promise<void> } } }).device.queue.onSubmittedWorkDone();
    },
    dispose() {
      mirror?.dispose();
      image.dispose();
      FRUIT?.dispose();
      decorSet?.dispose();
      ice?.dispose();
      wet.dispose();
      bubbles.dispose();
      foamHead?.dispose();
      foam.dispose();
      labelLayers.dispose();
      caustics.dispose();
      manager.removeGroup(group);
      glass.dispose();
      eyewearEnvironment?.dispose();
      capMat.dispose();
      if(obj?.eyewear && objCap) objCap.traverse(o=>{if(o instanceof Mesh){o.geometry.dispose();const mats=Array.isArray(o.material)?o.material:[o.material];mats.forEach(m=>m.dispose());}});
      canMats?.dispose();
      trayMat?.dispose();
      // La scène est à l'appelant ; ce qui y a été ajouté ici (décor, soleil, bouteille, environnement) est retiré.
      root.removeFromParent();
      key.removeFromParent();
      key.dispose();
      stage.group.removeFromParent();
      if (scene.environment === stage.environment) scene.environment = null;
      stage.dispose();
    },
  };
}
