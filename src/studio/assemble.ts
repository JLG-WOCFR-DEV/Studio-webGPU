// Scène « bouteille » de la page Studio (C18) et du banc « studio complet » : décor, verre, liquide, givre, étiquette,
// bulles, flaque et pipeline d'image. Ce fichier relie les modules existants (src/studio, src/glass, src/surface,
// src/caustics, src/render) et fixe les réglages d'ensemble de la page (STUDIO_DEFAULTS). Il ne change aucun défaut
// des modules : le graphe du verre et le lab restent ceux de v2.6 (tests « absent ≡ inchangé »).
import {
  Box3, BoxGeometry, BufferAttribute, Color, Group, Matrix4, Mesh, Scene, Vector3, DirectionalLight, MeshPhysicalNodeMaterial,
  type WebGPURenderer, type Camera, type PerspectiveCamera, type Quaternion, type Texture,
} from 'three/webgpu';
import {
  Fn, abs, add, attribute, clamp, faceDirection, float, length, materialColor, materialRoughness, max, mix, mx_fractal_noise_float,
  mx_noise_float, normalLocal, normalView, positionLocal, positionView, smoothstep, vec2, vec3,
  cameraPosition, dot, materialIOR, min, modelWorldMatrixInverse, refract, select, vec4,
} from 'three/tsl';
import type { Node as TslNode } from 'three/webgpu';
import { PRISM_DEFAULT_GLASS, PRISM_GLASSES, PRISM_PLANES } from './prismBeam.js';
import { AFTER_GLASS_LAYER } from '../glass/layers.js';
import { GlassInterior } from './glassInterior.js';
import { GlassMaterial, BackdropManager, applyGlassScatter, type GlassGroup } from '../glass/index.js';
import { WetGlass } from '../surface/WetGlass.js';
import { CausticsManager } from '../caustics/CausticsManager.js';
import { PlacedLightCaustics } from '../caustics/PlacedLightCaustics.js';
import { FrameScheduler } from '../render/FrameScheduler.js';
import { ImagePipeline, type ImageFlags } from '../render/pipeline.js';
import { RectAreaLightShadow } from 'three-advanced-techniques';
import { studioReflectionsFactory } from '../render/scene-reflections.js';
import { installPCSS, type PCSSHandle } from '../render/pcssShadow.js';
import { LightShafts } from '../render/lightShafts.js';
import { LightShaftSet, type ShaftSettings } from './shafts.js';
import { createBottle, type Bottle, type BottleModel } from './bottle.js';
import { cedeaHeel, cedeaLayers, installCedeaLogos, isCedea, isSparkling } from './cedea.js';
import { createStage, SOCLE_RADIUS, type EnvBox, type PlateLook, type PuddleLook, type Stage } from './stage.js';
import { Bubbles } from './bubbles.js';
import { createFoamHead, type FoamHead } from './foamHead.js';
import type { StudioObject } from './objects.js';
import { PedestalMirror, MIRROR_MAX_ROUGHNESS } from './pedestalMirror.js';
import { createDecorSet, decorDef, PEDESTAL, type BokehSettings, type DecorId, type DecorSet } from './decor.js';
import type { TextileSettings } from './textile-controls.js';
import type { ClothCorners } from './decorDamier.js';
import type { HallWaterSettings } from './hall-water-controls.js';
import { FoamGusher, type Drink } from './foam.js';
import type { DecalLayout } from '../glass/surface.js';
import { LayerLabel, type Layer } from './layers.js';
import { createCanMaterials, createTrayMaterial, trayInner, type CanMaterials } from './can.js';
import { IceLook } from './ice.js';
import { createJewelMaterial } from './perfume.js';
import { applyEyewearLensLook, createEyewearEnvironment } from './eyewear-materials.js';

/** Sur une face plane en gros plan, une recherche dans la profondeur écran saute de face
 * au moindre déplacement. Coupe le rayon réfracté directement contre les plans du solide.
 * Les six plans du cube bornent aussi ses petits congés, dont la normale reste arrondie. */
function solidThickness(obj: StudioObject | null | undefined): TslNode<'float'> | undefined {
  if (!obj || (obj.id !== 'prisme' && obj.id !== 'cube')) return undefined;
  obj.geometry.computeBoundingBox();
  const bounds = obj.geometry.boundingBox!;
  const planes = obj.prism ? PRISM_PLANES : (['x', 'y', 'z'] as const).flatMap(axis => {
    const n = new Vector3(); n[axis] = 1;
    return [{ n, d: bounds.max[axis] }, { n: n.clone().negate(), d: -bounds.min[axis] }];
  });
  return Fn(() => {
    const eye = modelWorldMatrixInverse.mul(vec4(cameraPosition, 1)).xyz;
    const dir = refract(positionLocal.sub(eye).normalize(), normalLocal.normalize(), float(1).div(materialIOR)).toVar();
    const distance = float(bounds.min.distanceTo(bounds.max)).toVar();
    for (const { n, d } of planes) {
      const plane = vec3(n.x, n.y, n.z), speed = dot(plane, dir);
      const t = float(d).sub(dot(plane, positionLocal)).div(max(speed, 1e-5));
      distance.assign(select(speed.greaterThan(1e-5), min(distance, max(t, 0)), distance));
    }
    return distance;
  })();
}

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
  eau: { liquid: '#f5fcff', liquidDistance: 8, foamColor: '#ffffff', foamAmbient: 0, foamScatter: 0 },
  biere: { liquid: '#e39a2c', liquidDistance: 0.35, foamColor: '#fff0d2', foamAmbient: 0.12, foamScatter: 90 },
  champagne: { liquid: '#f0de9a', liquidDistance: 0.6, foamColor: '#fff7e2', foamAmbient: 0.08, foamScatter: 40 },
};
/**
 * Bulles de chaque boisson (Bubbles.setStyle). Soda : celles de C14 (au hasard sur le fond). Bière et champagne : trains
 * de bulles fines qui partent de sites de nucléation sur la paroi et le fond (le perlage), plus nombreuses et plus rapides.
 * Les bulles du champagne sont les plus fines et les plus nombreuses (CO₂ dissous ≈ 2 × celui de la bière).
 */
const DRINK_BUBBLES: Record<Drink, { birthRate: number; rMinMM: number; rMaxMM: number; riseSpeed: number; streams: number }> = {
  eau: { birthRate: 45, rMinMM: 0.2, rMaxMM: 0.55, riseSpeed: 0.07, streams: 6 },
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
  /** Rayons de lumière (étage `godrays`, poussière et cache) dès l'ouverture ; réglages de départ de la poussière et du cache. */
  godrays?: boolean;
  /** Lumière indirecte en espace écran (étage `gi`), occlusion ambiante XeGTAO (`ao`), ombres de contact du soleil et ombres des boîtes à lumière. */
  gi?: boolean;
  contactShadows?: boolean;
  ao?: boolean;
  rectShadows?: boolean;
  shafts?: Partial<ShaftSettings>;
  /**
   * Ombres et caustiques en haute définition (option « Haute » du volet Graphismes) : carte d'ombre de 4096² au lieu
   * de 2048², cartes des caustiques de 2048² au lieu de 1024² et grille de rayons doublée (même rapport rayons / texels :
   * plus dense, elle sème des points). Mémoire vidéo : ≈ 720 Mo au lieu de ≈ 180 Mo (`shadowCausticsMemory`).
   */
  highQuality?: boolean;
  /**
   * GPU modeste (iGPU, mobile, ancien GPU) : réduit les coûts fixes (caustiques 512² et grille moitié, ombres 2048²,
   * verre 1 échantillon, passe arrière 0.5x, miroir sans MSAA).
   */
  modest?: boolean;
}

/** Mémoire vidéo (octets) des cartes d'ombre et de caustiques : 6 cartes géométriques Float32 RGBA avec profondeur
 *  32 bits, 3 cartes d'éclairement Half RGBA sans profondeur ; profondeur 32 bits de la carte d'ombre. */
export function shadowCausticsMemory(highQuality: boolean, causticsMaps = true, modest = false): number {
  const c = causticsMaps ? (highQuality ? 2048 : modest ? 512 : 1024) : CAUSTICS_OFF_SIZE;
  const s = highQuality ? 8192 : modest ? 2048 : 4096;
  return c * c * (6 * 16 + 3 * 8 + 6 * 4) + s * s * 4;
}

/** Côté des cartes de caustiques d'une scène qui n'en a jamais (fruits, canette sans bac, lettrage) : quasi rien. */
const CAUSTICS_OFF_SIZE = 4;

export interface BottleScene {
  readonly stage: Stage;
  /** Cartes de caustiques à leur taille réelle ; faux : scène sans caustiques, cartes réduites (≈ 160 Mo libérés). */
  readonly causticsMaps: boolean;
  readonly bottle: Bottle;
  /** Objet du lab montré à la place de la bouteille (null : la bouteille). */
  readonly object: StudioObject | null;
  readonly caustics: CausticsManager;
  readonly glass: GlassMaterial;
  readonly glassMesh: Mesh;
  readonly glassInterior: GlassInterior | undefined;
  readonly wet: WetGlass;
  readonly bubbles: Bubbles;
  /** Débouchage (C22) : bouchon, jet de mousse, film sur le verre, mousse au sol. */
  readonly foam: FoamGusher;
  readonly key: DirectionalLight;
  readonly image: ImagePipeline;
  /** Ombres douces des boîtes à lumière (`RectAreaLightShadow`, trois-advanced-techniques) ; activables sans recompilation. */
  readonly rectShadows: { enabled: boolean };
  /** Poussière en suspension et cache du soleil, allumés avec l'étage `godrays` de l'image (src/studio/shafts.ts). */
  readonly shafts: LightShaftSet;
  readonly scheduler: FrameScheduler;
  readonly root: Group;
  readonly importedRoot: Group;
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
  /** Débouche la bouteille (C22) ; sans effet si elle l'est déjà. `shake` : secousses reçues (0–1), réglage du panneau par défaut. */
  pop(shake?: number): void;
  /** Rayon (m) de la surface où poser l'objet : le socle, ou le piédestal d'un décor, bien plus petit. */
  readonly tableRadius: number;
  /**
   * Support où le liquide renversé s'étale : rayon de son dessus (m ; piédestal carré : demi-côté, le disque inscrit) et
   * hauteur du sol autour. Sans ces mesures, la bière s'étalait dans le vide autour d'un piédestal, sur le socle invisible
   * de 1,5 m, et le sol de son film flottait à 0 au-dessus du vrai sol du décor.
   */
  readonly plinth: { readonly radius: number; readonly groundY: number };
  /** Coulure arrivée en bas du verre : `sink` la prend (vrai) quand la bouteille est en l'air, sinon elle va à la flaque. */
  setDripSink(sink: (u: number) => boolean): void;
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
  /** Pose manuelle de la loupe dans le repère du plateau. Sans pose, réaligne son foyer sur le socle. */
  setLoupePose(pose?: { position: Vector3; quaternion: Quaternion }): void;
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
  getBokehSettings(): BokehSettings | null;
  getHallWaterSettings(): HallWaterSettings | null;
  setHallWaterSettings(settings: Partial<HallWaterSettings>): void;
  setBokehSettings(settings: Partial<BokehSettings>): void;
  getTextileSettings(): TextileSettings | null;
  clothCorners?: ClothCorners;
  setTextileSettings(settings: Partial<TextileSettings>): void;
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
  /**
   * Vrai quand rien dans la scène ne bouge de lui-même (pas de bulles, mousse, coulures, flaque qui sèche, poussière,
   * eau ou reflets animés du décor) : la page peut alors cesser de redessiner une image fixe (mise en veille, main.ts).
   * Prudent : un sous-système inconnu ou douteux compte comme animé.
   */
  quiet(): boolean;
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
  const inputSettings: StudioSettings = opts.settings ?? STUDIO_DEFAULTS;
  const cedea = !opts.object && isCedea(opts.bottle?.model ?? inputSettings.model);
  const SET: StudioSettings = cedea ? {
    ...inputSettings, co2: isSparkling(opts.bottle?.model ?? inputSettings.model) ? 0.35 : 0,
    foamTop: false, foamDetail: false, veilTint: null,
    glass: { ...inputSettings.glass, color: '#ffffff', attenuationColor: '#ffffff', attenuationDistance: 8 },
    medium: { ...inputSettings.medium, liquid: '#f5fcff', liquidDistance: 8, airColor: '#ffffff', foamThickness: 0, foamTopAmount: 0 },
    scatter: { ...inputSettings.scatter, liquid: 0, foam: 0 },
  } : inputSettings;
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
  // 6,4 unités sur 4096 texels : un soleil rasant étire les texels au sol, et 2048 y laissait des marches visibles.
  // Sur GPU modeste, 2048 divise par 4 le coût et la mémoire de la carte d'ombre.
  const modest = !!opts.modest;
  const SHADOW_SIZE = opts.highQuality ? 8192 : modest ? 2048 : 4096;
  key.shadow.mapSize.set(SHADOW_SIZE, SHADOW_SIZE);
  key.shadow.camera.left = -3.2; key.shadow.camera.right = 3.2; key.shadow.camera.top = 3.2; key.shadow.camera.bottom = -3.2;
  key.shadow.camera.near = 1; key.shadow.camera.far = 20;
  key.shadow.bias = -0.0005; key.shadow.normalBias = 0.02;
  scene.add(key);
  // Taille apparente du soleil : celle du décor (lumière douce du satin rose), sinon un soleil net.
  const sunHalfAngle = (opts.decor && decorDef(opts.decor).softness) ?? 0.27;
  const pcss = installPCSS(key, { halfAngleDeg: sunHalfAngle });
  key.shadow.needsUpdate = true;
  // Réglages de lumière du panneau (setLight) : facteurs sur les valeurs de la page.
  const light = { intensity: 1, azimuth: SET.sun.az, warmth: 0, elevation: SET.sun.el };
  const rectBase = stage.rectLights.map((l) => l.intensity);

  // Caustiques de la base et du cyclorama, lueur de la flaque dans l'eau (C15).
  // Cadre serré sur un petit objet (obj.caustics) : mêmes cartes et grille, plus de rayons et de texels sur lui.
  // Haute définition : cartes et grille doublées ; GPU modeste : divisées par 2 (512², -75 % VRAM et rayons).
  const CF = obj?.caustics, causticsScale = opts.highQuality ? 2 : modest ? 0.5 : 1;
  // Canette sans bac, fruits, lettrage : jamais de caustiques. Leurs neuf cartes (6 Float32 + 3 Half, ≈ 160 Mo en
  // standard, 650 Mo en haute définition) et la grille de rayons restent minuscules ; rien d'autre ne change.
  const causticsOff = !!((CAN && !CAN.tray) || FRUIT || obj?.lettering || obj?.inflatable || obj?.cake);
  const caustics = new CausticsManager(renderer, {
    ...(CF ? { extent: CF.extent, center: new Vector3(0, stage.socleTop + obj!.y + CF.centerY, 0) } : { extent: 2.6, center: new Vector3(0, 0.5, 0) }),
    mapSize: causticsOff ? CAUSTICS_OFF_SIZE : Math.round(1024 * causticsScale),
    gridSize: causticsOff ? CAUSTICS_OFF_SIZE : Math.round((CF?.grid ?? 384) * causticsScale),
  });
  caustics.options.dispersion = true;
  caustics.options.softness = sunHalfAngle;
  caustics.options.accumulate = true;
  // Spectre continu : franges en dégradé au lieu de trois liserés rouge, vert, bleu, pour le même nombre de tracés.
  caustics.options.spectrum = true;
  const placedCaustics = causticsOff ? null : new PlacedLightCaustics(renderer);
  const receiverCaustics = () => {
    const sun = caustics.receiverNode() as TslNode<'vec3'>;
    return placedCaustics ? add(sun, placedCaustics.receiverNode()) : sun;
  };
  stage.materials.socle.emissiveNode = add(receiverCaustics(), stage.puddle.glow.mul(SET.puddleGlow));
  stage.materials.cyclorama.emissiveNode = receiverCaustics();
  // Autres décors : mur, sol et piédestal à la place du cyclorama, du socle et du disque de rétroéclairage.
  let decorSet: DecorSet | null = null;
  if (opts.decor && opts.decor !== 'studio') {
    decorSet = createDecorSet(opts.decor, stage.socleTop, receiverCaustics);
    stage.group.add(decorSet.group);
    stage.cyclorama.visible = false;
    stage.socle.visible = false;
    stage.backlight.disk.visible = false;
  }

  // Bouteille (C9), capsule, verre custom avec UV périodiques (couture) pour la surface mouillée (C12).
  const root = new Group();
  const importedRoot = new Group();
  importedRoot.name = 'Studio · modèle importé';
  scene.add(root, importedRoot);
  const bottle = opts.bottle ?? createBottle({ scale: 4, model: SET.model });
  const chord = solidThickness(obj);
  let glassInterior: GlassInterior | undefined;
  if (obj?.id === 'boule' || obj?.id === 'cube') {
    obj.geometry.computeBoundingBox();
    glassInterior = new GlassInterior(obj.geometry.boundingBox!.max.x, chord);
  }
  const glass = new GlassMaterial({ samples: modest ? 1 : SET.glass.samples, thicknessNode: chord, interior: glassInterior });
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
  glassMesh.visible = !causticsOff;
  if (obj?.cake) {
    obj.cake.group.position.y = stage.socleTop;
    if (stage.highlightEnvironment) obj.cake.setEnvironment(stage.highlightEnvironment);
    root.add(obj.cake.group);
    stage.backlight.disk.visible = false;
  }
  if (obj?.inflatable) {
    const { group, mesh } = obj.inflatable;
    group.position.y = stage.socleTop;
    if (stage.highlightEnvironment) mesh.material.envMap = stage.highlightEnvironment;
    root.add(group);
    stage.backlight.disk.visible = false;
  }
  if (obj?.lettering) {
    if (stage.highlightEnvironment) obj.lettering.setEnvironment(stage.highlightEnvironment);
    obj.lettering.group.position.y = stage.socleTop + 0.037;
    root.add(obj.lettering.group);
  }
  root.add(glassMesh);
  if (glassInterior) {
    // Le verre est masqué pendant la capture réfractée, la lumière doit encore éclairer le décor.
    glassInterior.light.position.copy(glassMesh.position);
    root.add(glassInterior.light);
  }
  const barCaptures = obj?.barContents?.prepareCaptures(renderer, glassMesh, stage.highlightEnvironment);
  if (obj?.barContents) {
    obj.barContents.position.copy(glassMesh.position);
    obj.barContents.rotation.y = glassMesh.rotation.y;
    root.add(obj.barContents);
    stage.backlight.disk.visible = false;
    glass.setGlassParams({ thicknessMode: 'uniform', thickness: 0.008 });
  }
  if (obj?.prism) {
    camera.layers.enable(AFTER_GLASS_LAYER);
    // Verre du prisme : celui du menu (prismBeam.ts) ; le faisceau relit l'indice et la dispersion à chaque tracé.
    const choice = PRISM_GLASSES.find(g => g.id === PRISM_DEFAULT_GLASS)!;
    glass.setIOR(choice.nd);
    glass.setGlassParams({ dispersion: 20 / choice.abbe, thickness: 0.3, attenuationDistance: 20 });
    root.add(obj.prism.group);
    obj.prism.attach({
      glass: glassMesh, material: glass, receivers: () => (objCap ? [stage.group, objCap] : [stage.group]), ior: () => glass.ior, dispersion: () => glass.glass.dispersion.value as number,
      environment: stage.highlightEnvironment,
    });
  }
  if (obj?.lamp) {
    // Verre de lampe : verre sodocalcique clair, à peine teinté ; la flamme, sa lumière et la fumée suivent le verre.
    glass.setIOR(1.52);
    glass.setGlassParams({ dispersion: 0.25, thicknessMode: 'uniform', thickness: obj.lamp.wallThickness, attenuationColor: new Color('#eef6ee'), attenuationDistance: 2 });
    root.add(obj.lamp.group);
    obj.lamp.attach({ renderer, glass: glassMesh, key });
  }
  const eyewearEnvironment = obj?.eyewear ? createEyewearEnvironment(renderer) : null;
  const waterHeel = cedea && isCedea(bottle.model) ? cedeaHeel(bottle.model) : null;
  if (waterHeel) glassMesh.add(waterHeel);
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
  const captureGlass = (sceneNow: Scene, cam: Camera) => {
    barCaptures?.capture(sceneNow, cam, image.renderScale);
    manager.capture(sceneNow, cam);
  };
  const group = manager.addGroup(glassMesh, { captureSamples: 1 });
  // Contenu en maillages (obj.interior) : il n'existe que dans ces captures, à pleine résolution pour rester net.
  // Au bord du verre de lampe, les deux faces de la paroi tiennent dans un pixel.
  // Réfracter directement la capture à travers cette paroi évite le pointillé de flamme et de laiton.
  manager.setGroupOptions(group, {
    backside: !obj?.lamp && !obj?.barContents && !chord, backsideThickness: obj?.lamp?.wallThickness ?? 0.35,
    backdropResolutionScale: obj?.interior || chord ? 1 : 0.75, backsideResolutionScale: modest ? 0.5 : 1,
  });
  caustics.addSource(glassMesh);
  // Canette sans bac : pas de verre visible, pas de caustiques.
  if (causticsOff) caustics.enabled = false;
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
  if (cedea) { capMat.color.set('#bcc5d0'); capMat.metalness = 0.92; capMat.roughness = 0.25; }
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
  cap.name = 'bouteille-capsule';
  cap.position.set(0, stage.socleTop, 0); cap.castShadow = true; cap.receiveShadow = true;
  cap.visible = !obj;
  root.add(cap);
  // Capot opaque de l'objet (flacon de parfum, monture de la loupe) : dans le repère du verre.
  let objCap: Mesh | null = null;
  /** Marque gravée sur le capot (flacon) ; null : capot sans gravure. */
  let capBrand: { setText(text: string): void } | null = null;
  if (obj?.cap) {
    const C = obj.cap;
    const capMatObj = new MeshPhysicalNodeMaterial({ color: C.color, metalness: C.metalness, roughness: C.roughness, transmission:C.transmission??0, thickness:.012, ior:1.48 });
    // Reflets du verre (boîte frontale comprise) : une face plate tournée vers la caméra (bande sertie de « Pure
    // Diamonds ») reflétait sinon le devant sombre de la scène et virait au brun.
    if (stage.highlightEnvironment) capMatObj.envMap = stage.highlightEnvironment;
    if (obj.prism) capMatObj.emissiveNode = receiverCaustics();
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
  let manualLoupe = false;
  const aimObject = (): void => {
    const A = obj?.aim;
    if (!A || manualLoupe) return;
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
  if (cedea) installCedeaLogos(labelLayers);
  const defaultLayers = (): Layer[] => cedea && isCedea(bottle.model) ? cedeaLayers(bottle.model) : labelLayers.classic(bottle.labelBottom);
  let layers: Layer[] = defaultLayers();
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
    const finishKinds = { metal: used.has('metal'), fluo: used.has('fluo'), irid: used.has('irise'), holo: used.has('holo'),
      emboss: used.has('emboss'), nebula: used.has('nebula'), sparkle: used.has('sparkle'), shatter: used.has('shatter'),
      vortex: used.has('vortex'), volume: used.has('volume') };
    const finish = [...used].some((f) => f !== 'mat') ? labelLayers.finish : null;
    glass.setDecal(labelLayers.ink, {
      layout: label ?? EMPTY, inkColor: first ? new Color(...SET.ink) : D.inkColor.value as Color,
      relief: first ? SET.inkRelief : D.reliefMM.value as number, enabled: first ? !obj : (D.enabled.value as number) > 0.5,
      finish, finishKinds, finishEncoding: 'layer-style', finishCenters: labelLayers.finishCenters,
    });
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
  let dripSink: ((u: number) => boolean) | null = null;
  if (!CAN?.tray) wet.onDripEnd((u) => { if (!dripSink?.(u)) stage.puddle.addDrip(); });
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
  } else if (!obj?.eyewear) {
    glass.setSurface({ ...wetIn,
      // The clear, thin wall catches a light veil of condensation. Keep the
      // water height, drop normals and trails at their simulated strength.
      ...(obj?.barContents ? { fogOpacity: wetIn.fogOpacity.mul(0.12), fogSheen: wetIn.fogRoughness } : {}),
      show: (wetIn.show ?? vec2(1, 1)).mul(attribute('aWet', 'float')),
    });
  }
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
  const barBubbles = obj?.barContents?.bubbles;
  const bubbles = barBubbles ?? (OB
    ? new Bubbles(OB.bubbles!.profile, OB.fill - OB.foamThickness, { scale: 4, environment: stage.environment, maxInstances: 1400, bottom: OB.bottom + 0.01 })
    : new Bubbles(bottle.profile, bottle.liquid.fillHeight, { scale: 4, environment: stage.environment, maxInstances: 1400 }));
  if (barBubbles) {
    bubbles.setEnvironment(stage.environment);
    bubbles.mesh.position.copy(glassMesh.position);
  } else {
    bubbles.mesh.position.set(0, stage.socleTop + (OB ? obj!.y : 0), 0);
    bubbles.mesh.visible = !obj || !!OB;
  }
  const box = stage.rectLights[0];
  if (box) bubbles.setLightDirection({ x: box.position.x, y: box.position.y - stage.socleTop, z: box.position.z });
  bubbles.setCO2(SET.co2);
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
    onPuddle(dV) { stage.puddle.add(dV); },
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
    if (!barBubbles) bubbles.setStyle(DRINK_BUBBLES[d]);
    foam.params.pressure = co2;
    if (OM || obj?.barContents) return;
    const m = drinkMedium(d);
    glass.setMedium({ liquidColor: new Color(m.liquid), liquidDistance: m.liquidDistance, foamColor: new Color(m.foamColor), foamAmbient: m.foamAmbient,
      foamThickness: d === 'eau' ? 0 : M.foamThickness, iorLiquid: d === 'eau' ? 1.333 : 1.34 });
    applyGlassScatter(glass.glass, { foam: new Color('#ffffff').multiplyScalar(m.foamScatter) });
    // Gouttes, filets et flaques du débouchage : couleur du liquide de la boisson (en mince épaisseur, voir foam.ts).
    foam.setLiquidColor(new Color(m.liquid));
  };
  // Bouteille champenoise : champagne ; les autres : soda (la page peut en choisir une autre). Verre à bière : bulles
  // de la bière (trains de bulles fines).
  setDrink(OB ? 'biere' : cedea ? 'eau' : bottle.model === 'champenoise' ? 'champagne' : 'soda');
  if (obj?.barContents) {
    const bar = obj.barContents, optics = bar.drink.material.glass;
    // Physics and spill shading share the studio's level and tint. The shell
    // stays clear because the drink itself is a distinct optical volume.
    glass.setMedium({ enabled: false, fillHeight: glassMesh.position.y + bar.initialLevel,
      liquidBottom: glassMesh.position.y + bar.profile[0]!.y, foamThickness: 0,
      liquidColor: optics.attenuationColor.value as Color, liquidDistance: optics.attenuationDistance.value as number });
  }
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
  image.reflections = studioReflectionsFactory?.({ renderer, scene, camera, scenePass: image.scenePass, exclude: [root] }) ?? null;
  // Rayons de lumière : diffusion sur la carte d'ombre du soleil ; poussière et cache autour de l'objet (devant le mur).
  image.shafts = new LightShafts(key, camera);
  const shafts = new LightShaftSet(scene, key, camera, new Vector3(0, stage.socleTop + 0.5, 0),
    { min: new Vector3(-1.7, stage.socleTop - 0.02, -0.72), max: new Vector3(1.7, stage.socleTop + 2.1, 1.6) });
  if (opts.shafts) shafts.set(opts.shafts);
  // Fruits : reflets d'écran sur les vernis (jus, drupes, grains), rebond entre les fruits, ombres de contact.
  // XeGTAO (`ao`) : occlusion ambiante en demi-résolution sur l'ambiant seul, active par défaut dans le Studio.
  // Garde-fou D3D12 (maxSamplersPerShaderStage = 16) : sur les fruits (SSS + 2× RectAreaLightShadow + contactShadows +
  // cartes PBR), cumuler XeGTAO dans le fragment shader atteint 17 samplers → on privilégie RectAreaLightShadow + contactShadows.
  const maxSamplers = (renderer.backend as unknown as { device?: { limits?: { maxSamplersPerShaderStage?: number } } }).device?.limits?.maxSamplersPerShaderStage ?? 16;
  const rectDefault = opts.rectShadows ?? Boolean(FRUIT || obj?.eyewear || obj?.can);
  const aoDefault = opts.ao ?? !(FRUIT && rectDefault && maxSamplers <= 16);
  image.configure({
    ...SET.image, ssr: opts.ssr ?? (FRUIT ? true : SET.image.ssr), godrays: opts.godrays ?? false,
    ...(FRUIT ? { coatSSR: opts.ssr ?? true } : {}), gi: opts.gi ?? !!FRUIT, contactShadows: opts.contactShadows ?? !!FRUIT,
    ao: aoDefault,
  });
  // Ombres douces des boîtes à lumière (RectAreaLightShadow, three-advanced-techniques) : actives d'office pour les
  // sujets opaques/semi-opaques (fruits, lunettes, canettes), commutables à chaud dans le panneau Moteur.
  const rectShadowList = stage.rectLights.map((light) => new RectAreaLightShadow(light, {
    // `mapSize` (et non `shadowMapSize`, ignoré) : 1024, la valeur par défaut avec laquelle le prototype et l'intégration
    // ont été mesurés (option mal nommée, donc sans effet, jusqu'au 28 nov.).
    rayLength: 5, mapSize: 1024, resolutionScale: 0.5, lightSamples: 8,
  }));
  let rectShadowsEnabled = rectDefault;
  for (const rs of rectShadowList) rs.enabled = rectShadowsEnabled;
  const rectShadows = {
    get enabled(): boolean { return rectShadowsEnabled; },
    set enabled(v: boolean) {
      rectShadowsEnabled = !!v;
      for (const rs of rectShadowList) rs.enabled = rectShadowsEnabled;
    },
  };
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
  const mirrorSamples: 1 | 4 = modest ? 1 : 4;
  if (opts.pedestalMirror !== false) {
    if (pedestal) {
      const m = pedestal.material;
      if (m instanceof MeshPhysicalNodeMaterial && (m.clearcoat >= 0.5 ? m.clearcoatRoughness : m.roughness) <= MIRROR_MAX_ROUGHNESS) {
        mirror = new PedestalMirror(pedestal, pedestal.position.y + PEDESTAL.height / 2, () => true, mirrorSamples);
      }
    } else if (!decorSet) {
      mirror = new PedestalMirror(stage.socle, stage.socleTop, () => image.currentFlags?.coatSSR === true, mirrorSamples);
    }
  }
  mirror?.include(root);
  mirror?.include(importedRoot);

  return {
    causticsMaps: !causticsOff,
    glassInterior,
    stage, bottle, object: obj, caustics, glass, glassMesh, wet, bubbles, foam, key, image, rectShadows, shafts, scheduler, root, importedRoot, manager, group, pcss,
    get label() { return label; },
    labelLayers,
    setFrost(v) { wet.params.frost = Math.min(1, Math.max(0, v)); },
    setFog(v) { wet.params.fogTarget = Math.min(1, Math.max(0, v)); },
    setCO2(v) { co2 = v; foam.params.pressure = v; bubbles.setCO2(v); },
    // Seule la source de la diffusion suit le rétroéclairage : σs et g restent ceux du panneau Moteur.
    setDrink,
    get drink() { return foam.drink; },
    pop(shake) {
      if (obj || foam.isPopped) return;
      puddleAtPop = stage.puddle.volume;
      // Le jet part du niveau réglé (curseur de remplissage), lu bouteille debout : inclinée, le milieu donne une coordonnée
      // le long de la normale de la surface, pas une hauteur.
      const md = glass.glass.medium;
      if ((md.surfaceNormal.value as Vector3).y > 0.99) foam.setRestFill((md.fillHeight.value as number) - glassMesh.position.y);
      foam.pop(shake);
    },
    setDripSink(sink) { dripSink = sink; },
    tableRadius: decorSet?.pedestal ? PEDESTAL.side / 2 : SOCLE_RADIUS,
    plinth: (() => {
      if (!pedestal) return { radius: SOCLE_RADIUS, groundY: 0 };
      pedestal.updateWorldMatrix(true, false);
      const b = new Box3().setFromObject(pedestal);
      return { radius: Math.min(b.max.x - b.min.x, b.max.z - b.min.z) / 2, groundY: b.min.y };
    })(),
    setHandlingOpen(open) {
      if (obj) return;
      glassMesh.geometry = open ? foam.openGlass : bottle.glass;
      cap.visible = !open;
      scheduler.invalidate(); key.shadow.needsUpdate = true;
    },
    recork() { if (foam.isPopped) { foam.reset(); stage.puddle.setVolume(puddleAtPop); bubbles.setCO2(co2); } },
    setBacklight(v) {
      stage.backlight.setIntensity(v); applyGlassScatter(glass.glass, { backlight: new Color(BACKLIGHT_RGB).multiplyScalar(v) });
      // Fruits : leur contre-jour suit ce curseur (réglage d'origine : ×1).
      FRUIT?.setBackScale(SET.backlight > 0 ? v / SET.backlight : v);
    },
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
      image.reflections?.invalidate();
    },
    getLight() { return { ...light }; },
    setLoupePose(pose) {
      if (!obj?.aim || !objCap) return;
      manualLoupe = !!pose;
      if (pose) {
        glassMesh.position.copy(pose.position);
        glassMesh.quaternion.copy(pose.quaternion);
        // Appui réel pour toutes les orientations, y compris le sommet de la lentille posée à plat.
        const up = new Vector3(0, 1, 0).applyQuaternion(pose.quaternion.clone().invert());
        let bottom = 0;
        for (const mesh of [objCap, glassMesh]) {
          const vertices = mesh.geometry.getAttribute('position');
          for (let i = 0; i < vertices.count; i++) {
            bottom = Math.min(bottom, up.x * vertices.getX(i) + up.y * vertices.getY(i) + up.z * vertices.getZ(i));
          }
        }
        glassMesh.position.y = Math.max(glassMesh.position.y, stage.socleTop - bottom + 0.001);
        objCap.position.copy(glassMesh.position);
        objCap.quaternion.copy(glassMesh.quaternion);
      } else aimObject();
      key.shadow.needsUpdate = true;
      image.reflections?.invalidate();
      scheduler.invalidate();
    },
    setAmbient(v) {
      scene.environmentIntensity = Math.max(0, v);
      glass.envMapIntensity = Math.max(0, v);
      glass.setAmbientLight(Math.max(0, v));
      for (const volume of [obj?.barContents?.drink, ...(obj?.barContents?.cubes ?? [])]) {
        if (volume) { volume.material.envMapIntensity = Math.max(0, v); volume.material.setAmbientLight(Math.max(0, v)); }
      }
      foam.setAmbientLight(v);
      // Une envMap explicite ne reprend pas scene.environmentIntensity.
      if (stage.materials.socle.envMap) stage.materials.socle.envMapIntensity = Math.max(0, v);
      image.reflections?.invalidate();
    },
    setShow(fog, drops) { wet.setShow(fog ? 1 : 0, drops ? 1 : 0); },
    setPlate(look) { stage.setPlate(look); image.reflections?.invalidate(); },
    setLabelLayers(next) { layers = next.map((l) => ({ ...l })); drawLabel(); },
    setCapBrand(text) { capBrand?.setText(text); },
    setDecorColor(hex) {
      stage.setBackground(decorSet ? decorSet.setColor(hex) : hex ?? studioBackground);
      image.reflections?.invalidate();
    },
    decorDefaultColor: decorSet ? decorSet.defaultColor : '#' + new Color(studioBackground).getHexString(),
    getBokehSettings: () => decorSet?.bokeh?.get() ?? null,
    getHallWaterSettings: () => decorSet?.hallWater?.get() ?? null,
    setHallWaterSettings(settings) {
      if (!decorSet?.hallWater) return;
      decorSet.hallWater.set(settings);
      image.reflections?.invalidate();
      image.reset();
    },
    setBokehSettings(settings) { decorSet?.bokeh?.set(settings); },
    getTextileSettings: () => decorSet?.textile?.get() ?? null,
    clothCorners: decorSet?.clothCorners,
    setTextileSettings(settings) {
      if (!decorSet?.textile) return;
      decorSet.textile.set(settings);
      image.reflections?.invalidate();
      image.reset();
    },
    setIceMelt(m) {
      if (obj?.barContents?.cubes.length) { obj.barContents.setMelt(m); return; }
      if (!ice || m === ice.value) return;
      ice.setMelt(m);
      scheduler.invalidate();   // caustiques : la forme des glaçons a changé
      key.shadow.needsUpdate = true;
    },
    hasIce: ice !== null || !!obj?.barContents?.cubes.length,
    canPrint: canMats?.pathTracerMaps ? { body: canMats.body, ...canMats.pathTracerMaps } : null,
    hasCapBrand: capBrand !== null,
    classicLayers() { return defaultLayers(); },
    quiet() {
      if (glassInterior?.mode.value && !glassInterior.paused) return false;
      if (co2 > 0 && bubbles.mesh.visible) return false;
      if (foam.active || !wet.idle || stage.puddle.volume > 0) return false;
      if (image.currentFlags?.godrays) return false;
      // Décors animés : eau et salle (ondes, temps de TSL), bokeh (scintillement), décors à pas de simulation (floral…).
      if (decorSet?.update || opts.decor === 'eau' || opts.decor === 'salle' || opts.decor === 'bokeh') return false;
      if (obj?.lettering || obj?.prism || obj?.lamp || obj?.inflatable || obj?.barContents?.hasMovingPieces) return false;
      return true;
    },
    simulate(dt, camera, drawingHeight) {
      glassInterior?.update(Math.max(dt, 0));
      obj?.barContents?.update(dt, this.plinth.radius, this.plinth.groundY);
      const pxPerMetre = drawingHeight / (2 * Math.tan((camera.fov * Math.PI) / 360));
      bubbles.setView(camera.position, pxPerMetre);
      // Mousse détaillée : la lumière principale (direction, teinte, intensité relative à celle du décor).
      glass.setFoamLight(key.position.clone().sub(key.target.position), key.color.clone().multiplyScalar(key.intensity / SET.sun.intensity));
      FRUIT?.update(renderer);
      shafts.update(Math.max(0, dt));
      // Goulot débouché : le fond de la cavité suit la surface du liquide (jet, versement, curseur du volet), sinon il reste en
      // l'air quand le niveau baisse et se voit comme une ligne au travers de l'épaule.
      // Bouteille debout seulement : inclinée, le milieu donne une coordonnée le long de la normale de la surface, pas une
      // hauteur ; le fond garde alors sa dernière place.
      const md = glass.glass.medium;
      if (glassMesh.geometry === foam.openGlass && (md.surfaceNormal.value as Vector3).y > 0.99) {
        foam.openGlass.userData.fitBottom?.((md.fillHeight.value as number) - glassMesh.position.y);
      }
      if (obj?.prism?.update(camera, renderer.domElement.height)) key.shadow.needsUpdate = true;
      obj?.lamp?.update(Math.max(0, dt));
      if (obj?.inflatable?.update(dt)) key.shadow.needsUpdate = true;
      if (dt <= 0) return;
      if (obj?.cake?.update(dt)) key.shadow.needsUpdate = true;
      if (obj?.lettering?.update(dt)) key.shadow.needsUpdate = true;
      if (decorSet?.update?.(dt)) key.shadow.needsUpdate = true;
      wet.setLight(key.position);
      ice?.setLightDirection(key.position);
      foam.update(dt);
      // La mousse en mouvement change les ombres (carte d'ombre recalculée à la demande, voir le soleil plus haut).
      if (foam.active) key.shadow.needsUpdate = true;
      if (!wet.idle || foam.active) wet.update(dt);
      stage.puddle.update(dt);
      bubbles.update(dt);
    },
    render(sceneNow, cam) {
      shafts.setEnabled(image.currentFlags?.godrays ?? false);
      if (image.shafts) image.shafts.mediumStart.value = shafts.mediumStart;
      scheduler.run();
      placedCaustics?.update(sceneNow, glassMesh, caustics.enabled && root.visible && glassMesh.visible,
        scheduler.changed('glass'));
      for (const rs of rectShadowList) rs.render(renderer, sceneNow, cam);
      // Miroir du support : capture du verre pour sa caméra, son rendu, puis la capture de la vue principale.
      // Les captures du verre suivent l'échelle de rendu de la scène (suréchantillonnage temporel).
      manager.setRenderScale(image.renderScale);
      if (image.ready && mirror?.active) { captureGlass(sceneNow, mirror.camera(cam)); mirror.update(renderer, sceneNow, cam); }
      else mirror?.update(renderer, sceneNow, cam);
      captureGlass(sceneNow, cam);
      // Pipeline en recompilation (reconfiguration) : pas de rendu direct, dont les pipelines (cible du canevas, sans MRT)
      // ne sont plus compilés au chargement et se créeraient en synchrone ; la frame d'avant reste à l'écran.
      if (image.ready) image.render(); else image.reset();
    },
    async prepare() {
      // Compilation, puis trois frames de préchauffage : après une (re)configuration du pipeline, les deux premières
      // frames sont sombres (les nœuds du graphe se compilent au premier rendu ; mesuré, voir README).
      // Le planificateur tourne aussi pendant le préchauffage : les caustiques se calculent avant la première frame présentée.
      for (const rs of rectShadowList) {
        if (rs.enabled) await rs.compileAsync(renderer, scene, camera);
      }
      await image.prepare();
      // Captures du verre compilées en asynchrone, dans leurs vrais contextes (la page compilait la scène pour le canevas,
      // que le pipeline d'image n'utilise pas). La passe de scène ne se précompile pas : rendue à l'intérieur du graphe
      // d'image, elle reçoit de three r186 un WGSL aux déclarations dans un autre ordre que celui de compileAsync, même
      // avec sa cible et son MRT (PassNode.compileAsync), donc d'autres pipelines (mesuré) ; les siens se créent au
      // préchauffage.
      await barCaptures?.compile(scene, camera);
      await manager.compileAsync(scene, camera);
      for (let k = 0; k < 3; k++) {
        scheduler.run();
        for (const rs of rectShadowList) rs.render(renderer, scene, camera);
        if (mirror?.active) captureGlass(scene, mirror.camera(camera));
        mirror?.update(renderer, scene, camera);
        captureGlass(scene, camera);
        image.render();
      }
      // « Prêt » quand le GPU a fini ces frames : les pipelines créés au préchauffage (ombres, caustiques, étages de
      // l'image) y sont compilés ; sans cette attente, la page restait figée ≈ 5 s après « prêt » (mesuré, Chrome).
      await (renderer.backend as unknown as { device: { queue: { onSubmittedWorkDone(): Promise<void> } } }).device.queue.onSubmittedWorkDone();
    },
    dispose() {
      for (const rs of rectShadowList) rs.dispose();
      mirror?.dispose();
      image.dispose();
      FRUIT?.dispose();
      obj?.lettering?.dispose();
      obj?.cake?.dispose();
      if (obj?.prism) { obj.prism.dispose(); camera.layers.disable(AFTER_GLASS_LAYER); }
      obj?.lamp?.dispose();
      glassInterior?.light.dispose();
      obj?.inflatable?.dispose();
      shafts.dispose();
      decorSet?.dispose();
      ice?.dispose();
      wet.dispose();
      bubbles.dispose();
      foamHead?.dispose();
      foam.dispose();
      labelLayers.dispose();
      placedCaustics?.dispose();
      caustics.dispose();
      manager.removeGroup(group);
      barCaptures?.dispose();
      glass.dispose();
      eyewearEnvironment?.dispose();
      capMat.dispose();
      if(obj?.eyewear && objCap) objCap.traverse(o=>{if(o instanceof Mesh){o.geometry.dispose();const mats=Array.isArray(o.material)?o.material:[o.material];mats.forEach(m=>m.dispose());}});
      if (waterHeel) { waterHeel.geometry.dispose(); (waterHeel.material as MeshPhysicalNodeMaterial).dispose(); }
      canMats?.dispose();
      trayMat?.dispose();
      // La scène est à l'appelant ; ce qui y a été ajouté ici (décor, soleil, bouteille, environnement) est retiré.
      root.removeFromParent();
      importedRoot.removeFromParent();
      key.removeFromParent();
      key.dispose();
      stage.group.removeFromParent();
      if (scene.environment === stage.environment) scene.environment = null;
      stage.dispose();
    },
  };
}
