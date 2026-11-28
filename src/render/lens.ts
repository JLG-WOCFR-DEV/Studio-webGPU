// Objectifs photo (C21) : focale et cadrage, profondeur de champ physique (lentille mince) au bokeh à lames, distorsion,
// aberration chromatique latérale (TCA) et vignetage d'objectifs réels.
//
// Données : base Lensfun (https://github.com/lensfun/lensfun, data/db/slr-canon.xml et slr-sigma.xml, licence des données
// CC BY-SA 3.0), calibrations plein format (cropfactor 1), vignetage au foyer infini (distance 1000). Modèles
// (include/lensfun/lensfun.h.in, libs/lensfun/modifier.cpp) :
//   distorsion ptlens : r_d = r_u (a r_u³ + b r_u² + c r_u + d), d = 1 − a − b − c (poly3 : a = 0, b = k1, c = 0) ;
//   TCA poly3 : r_d,R = r_u,R (b_R r² + c_R r + v_R), de même pour B (le vert est la référence) ;
//   vignetage pa : C_photo = C_scène (1 + k1 r² + k2 r⁴ + k3 r⁶).
//   Normalisation : r = 1 à la demi-hauteur du capteur de calibration pour la distorsion et la TCA (12 mm en plein format
//   3:2), au coin pour le vignetage (21,63 mm).
// Nombre de lames : fiches des constructeurs. Œil de chat (vignetage mécanique) : estimé, Lensfun ne le décrit pas.
//
// Ordre dans le pipeline (pipeline.ts) : bokeh juste après la passe de scène (avant la TRAA, qui lisse son bruit :
// rotation des échantillons à chaque frame), distorsion, TCA et vignetage en dernier (après le bloom), sur l'image
// rendue avec un champ élargi (`overscan`) pour que les coins distordus restent dans l'image.
import { Vector2, Vector3, Vector4, LinearFilter, LinearMipmapLinearFilter, RedFormat, type PerspectiveCamera, type Node } from 'three/webgpu';
import {
  uniform, renderGroup, convertToTexture, rtt, Fn, Loop, uv, vec2, vec3, vec4, float, int, abs, max, min, clamp, saturate,
  sqrt, cos, sin, mod, mix, length, fract, dot, screenCoordinate, select, smoothstep, If,
} from 'three/tsl';

/** Interrupteur de l'adresse (`?nom=0` ou `?nom=1`) ; absent : `fallback`. */
function urlFlag(name: string, fallback: boolean): boolean {
  const v = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get(name);
  return v === null ? fallback : v !== '0';
}

/**
 * Bokeh à couches avant / arrière séparées par rapport au plan net (`lensBokehSplit`), par défaut ; `?bokehsplit=0`
 * reprend l'ancienne collecte (couches relatives au pixel, `lensBokeh`).
 */
export const BOKEH_SPLIT_DEFAULT = urlFlag('bokehsplit', true);

/** Coefficients de TCA poly3 d'un canal : [b, c, v]. */
type Tca = readonly [number, number, number];

export interface LensProfile {
  readonly id: string;
  readonly label: string;
  /** Focale (mm). */
  readonly focal: number;
  /** Ouvertures extrêmes (nombre f). */
  readonly fMin: number;
  readonly fMax: number;
  /** Lames du diaphragme ; arrondies : disque à pleine ouverture, polygone en fermant. */
  readonly blades: number;
  readonly rounded: boolean;
  /** Œil de chat à pleine ouverture (décalage de la pupille au coin, en rayons d'ouverture). */
  readonly catEye: number;
  /** Distorsion ptlens [a, b, c] (Lensfun). */
  readonly dist: readonly [number, number, number];
  /** TCA poly3 du rouge et du bleu (Lensfun). */
  readonly tca: { readonly r: Tca; readonly b: Tca };
  /** Vignetage pa par ouverture, nombres f croissants (Lensfun). */
  readonly vig: readonly { readonly f: number; readonly k: readonly [number, number, number] }[];
}

/** Objectifs plein format, du grand-angle au téléobjectif. */
export const LENSES: readonly LensProfile[] = [
  {
    id: 'ef16-35', label: 'Canon EF 16-35 mm f/2.8L III à 16 mm', focal: 16, fMin: 2.8, fMax: 22, blades: 9, rounded: true, catEye: 0.3,
    dist: [0.0104208, -0.0275753, -0.00353756], tca: { r: [0.0000773, 0, 1.0001564], b: [-0.0000257, 0, 1.0000016] },
    vig: [{ f: 2.8, k: [-0.2764, -1.2603, 0.7727] }, { f: 4, k: [-0.6197, 0.1018, -0.1071] }, { f: 5.6, k: [-0.6727, 0.1945, -0.0389] },
      { f: 8, k: [-0.6444, 0.0485, 0.1125] }, { f: 22, k: [-0.6606, 0.0672, 0.1053] }],
  },
  {
    id: 'ef24-70', label: 'Canon EF 24-70 mm f/2.8L II à 24 mm', focal: 24, fMin: 2.8, fMax: 22, blades: 9, rounded: true, catEye: 0.3,
    dist: [0.02964, -0.07853, 0.02943], tca: { r: [-0.000022, 0, 1.0002104], b: [0, 0, 1.0000529] },
    vig: [{ f: 2.8, k: [-0.5334, -0.7926, 0.5243] }, { f: 4, k: [-0.6889, 0.5049, -0.5073] }, { f: 5.6, k: [-0.7003, 0.4412, -0.3183] },
      { f: 8, k: [-0.6826, 0.3334, -0.2021] }, { f: 22, k: [-0.6981, 0.3271, -0.171] }],
  },
  {
    id: 'sigma35', label: 'Sigma 35 mm f/1.4 DG HSM Art', focal: 35, fMin: 1.4, fMax: 16, blades: 9, rounded: true, catEye: 0.45,
    dist: [0, -0.00111476, 0], tca: { r: [0, 0, 1.0001811], b: [0, 0, 0.9999722] },
    vig: [{ f: 1.4, k: [-1.8858, 1.9295, -0.8556] }, { f: 2, k: [-0.227, -1.0931, 0.6582] }, { f: 2.8, k: [-0.2521, -0.1862, -0.0193] },
      { f: 4, k: [-0.3937, 0.2511, -0.2028] }, { f: 5.6, k: [-0.3411, 0.0175, 0.0299] }, { f: 8, k: [-0.3436, 0.0164, 0.0327] },
      { f: 16, k: [-0.367, 0.0498, 0.0171] }],
  },
  {
    id: 'ef50', label: 'Canon EF 50 mm f/1.8 II', focal: 50, fMin: 1.8, fMax: 22, blades: 5, rounded: false, catEye: 0.3,
    dist: [0.00163, -0.01449, 0.01568], tca: { r: [-0.0000048, 0, 1.0000353], b: [-0.0000112, 0, 1.0000073] },
    vig: [{ f: 1.8, k: [-1.4745, 1.1285, -0.4284] }, { f: 2, k: [-0.6486, -0.6256, 0.5536] }, { f: 2.8, k: [-0.1193, -0.462, 0.0523] },
      { f: 4, k: [-0.3777, 0.3437, -0.2804] }, { f: 5.6, k: [-0.3032, 0.0141, 0.0427] }, { f: 8, k: [-0.3008, -0.0022, 0.0549] },
      { f: 22, k: [-0.328, 0.0203, 0.0468] }],
  },
  {
    id: 'ef85', label: 'Canon EF 85 mm f/1.8 USM', focal: 85, fMin: 1.8, fMax: 22, blades: 8, rounded: false, catEye: 0.4,
    dist: [-0.000989, -0.002335, 0], tca: { r: [-0.0000287, 0, 1.0001408], b: [0.0000182, 0, 0.9998642] },
    vig: [{ f: 1.8, k: [-1.4465, 1.4135, -0.6464] }, { f: 2.5, k: [-0.0062, -0.9708, 0.5311] }, { f: 3.5, k: [0.097, -0.4142, 0.0058] },
      { f: 5, k: [-0.1769, 0.5484, -0.5646] }, { f: 22, k: [-0.0782, -0.0006, 0.065] }],
  },
  {
    id: 'ef100macro', label: 'Canon EF 100 mm f/2.8 Macro USM', focal: 100, fMin: 2.8, fMax: 32, blades: 8, rounded: false, catEye: 0.2,
    dist: [-0.00126, 0.00429, -0.00887], tca: { r: [-0.0000316, 0, 1.0003482], b: [0.0000299, 0, 0.9998855] },
    vig: [{ f: 2.8, k: [-1.3648, 1.3738, -0.6384] }, { f: 4, k: [0.0949, -0.9807, 0.4897] }, { f: 5.6, k: [-0.1127, 0.1457, -0.2155] },
      { f: 8, k: [-0.0855, -0.0358, 0.0486] }, { f: 32, k: [-0.0442, -0.1356, 0.1146] }],
  },
  {
    id: 'ef135', label: 'Canon EF 135 mm f/2L USM', focal: 135, fMin: 2, fMax: 32, blades: 8, rounded: false, catEye: 0.3,
    dist: [-0.007, 0.025, -0.019], tca: { r: [0, 0, 0.9999877], b: [0, 0, 1.0000394] },
    vig: [{ f: 2, k: [-0.5029396, 0.0773026, -0.0396684] }, { f: 2.8, k: [0.0543297, -0.5277796, 0.2136678] },
      { f: 4, k: [-0.0311125, 0.0549481, -0.1758831] }, { f: 5.6, k: [-0.0991785, 0.1866371, -0.147103] },
      { f: 8, k: [-0.0196277, -0.0153905, 0.0100609] }, { f: 32, k: [-0.0489879, -0.0068094, 0.0145685] }],
  },
];

/** Capteur plein format (mm) et rayons de normalisation de Lensfun (plein format 3:2). */
const SENSOR_W = 36, SENSOR_H = 24;
const NORM_DIST_MM = 12;
const NORM_VIG_MM = Math.hypot(18, 12);

/** Échantillons du bokeh (spirale de Vogel) et angle d'or. */
const BOKEH_SAMPLES = 96;
const GOLDEN = 2.399963229728653;

/** r_u → r_d (ptlens). */
const distort = (r: number, a: number, b: number, c: number, d: number): number => r * (a * r * r * r + b * r * r + c * r + d);
/** r_d → r_u par Newton (4 itérations, départ r_u = r_d : les objectifs rectilignes s'écartent de moins de 10 %). */
function undistort(rd: number, a: number, b: number, c: number, d: number): number {
  let x = rd;
  for (let k = 0; k < 4; k++) {
    const g = distort(x, a, b, c, d) - rd;
    const dg = 4 * a * x * x * x + 3 * b * x * x + 2 * c * x + d;
    x -= g / dg;
  }
  return x;
}
const tcaScale = (r: number, t: Tca, gain: number): number => gain * (t[0] * r * r + t[1] * r + t[2] - 1) + 1;

/** Champ et mise au point de la frame, donnés par la page. */
export interface LensFrame {
  /** Champ vertical (degrés) du cadrage de référence : la focale qui le donne garde la distance de la caméra. */
  baseFov: number;
  /** Cible de l'orbite : centre du recul, et point net sans `focusPoint`. */
  target: Vector3;
  /** Point net (scène), suivi quand la caméra bouge ; null = la cible. */
  focusPoint?: Vector3 | null;
  /** Pas de temps (s) : la mise au point rejoint sa distance en FOCUS_TAU ; 0 = immédiatement. */
  dt?: number;
  drawingWidth: number;
  drawingHeight: number;
}

/** Constante de temps de la mise au point (s) : un moteur d'autofocus parcourt un écart de netteté en ~3 τ. */
const FOCUS_TAU = 0.12;

/** Valeurs de la frame, après `frame()` (lecture : panneau, tests). */
export interface LensReadout {
  /** Facteur de recul appliqué à la distance caméra → cible (1 sans « garder le cadrage »). */
  dolly: number;
  /** Champ élargi du rendu pour la distorsion (≥ 1). */
  overscan: number;
  /** Champs de l'image finale (degrés), sans distorsion. */
  hfov: number;
  vfov: number;
  /** Mise au point (mètres réels). */
  focusM: number;
  /** Rayon maximal du flou (pixels du tampon). */
  maxBlurPx: number;
  /** Rayon du flou à l'infini (pixels du tampon, non borné). */
  farBlurPx: number;
}

/**
 * Objectif de la caméra : profil, ouverture, réglages, et uniforms des étages du pipeline. `frame()`, appelé à chaque pas,
 * règle le champ de la caméra et écrit les uniforms.
 */
export class CameraLens {
  profile: LensProfile = LENSES[3]!;
  /** Nombre f. */
  fNumber = LENSES[3]!.fMin;
  /** Mètres réels par unité de scène (la bouteille du studio mesure 1 unité : 0,25 = bouteille de 25 cm). */
  metersPerUnit = 0.25;
  /** Garder le cadrage : la caméra recule ou avance avec la focale (sinon elle reste en place et le champ change). */
  keepFraming = true;
  /** Gains des défauts (1 = mesure Lensfun). */
  distortionGain = 1;
  vignettingGain = 1;
  tcaGain = 1;
  /** Rayon maximal du flou, en fraction de la hauteur de l'image (coût du bokeh). */
  maxBlur = 0.03;
  /** Rotation des échantillons à chaque frame (lissée par la TRAA). Faux : motif fixe (tests). */
  animateNoise = true;
  /** Bokeh à couches séparées (`lensBokehSplit`) ; lu à la construction du graphe (ImagePipeline.setBokehSplit). */
  split = BOKEH_SPLIT_DEFAULT;

  readonly u = {
    /** Rayon du flou (px) = cocK · (z − s) / z, z et s en mm. */
    cocK: uniform(0).setGroup(renderGroup),
    focusMM: uniform(1000).setGroup(renderGroup),
    mmPerUnit: uniform(250).setGroup(renderGroup),
    maxR: uniform(8).setGroup(renderGroup),
    /** Niveau de mip des échantillons du bokeh : leur empreinte couvre l'espacement de la spirale. */
    lod: uniform(0).setGroup(renderGroup),
    invSize: uniform(new Vector2(1, 1)).setGroup(renderGroup),
    frameRot: uniform(0).setGroup(renderGroup),
    bladeSeg: uniform((2 * Math.PI) / 5).setGroup(renderGroup),
    bladeRot: uniform(0).setGroup(renderGroup),
    roundness: uniform(1).setGroup(renderGroup),
    catEye: uniform(0).setGroup(renderGroup),
    /** Capteur recadré au format de l'image (mm). */
    sensor: uniform(new Vector2(SENSOR_W, SENSOR_H)).setGroup(renderGroup),
    overscan: uniform(1).setGroup(renderGroup),
    /** Distorsion (a, b, c, d) avec le gain. */
    dist: uniform(new Vector4(0, 0, 0, 1)).setGroup(renderGroup),
    tcaR: uniform(new Vector3(0, 0, 1)).setGroup(renderGroup),
    tcaB: uniform(new Vector3(0, 0, 1)).setGroup(renderGroup),
    vig: uniform(new Vector3(0, 0, 0)).setGroup(renderGroup),
  };

  private frameIndex = 0;
  /** Mise au point courante (1/mm), qui rejoint celle du point net ; NaN = à régler sans transition. */
  private diopters = NaN;
  private last: LensReadout = { dolly: 1, overscan: 1, hfov: 0, vfov: 0, focusM: 0, maxBlurPx: 0, farBlurPx: 0 };

  get readout(): Readonly<LensReadout> { return this.last; }

  /** Change d'objectif ; l'ouverture est ramenée dans sa plage. */
  setProfile(id: string): void {
    const p = LENSES.find((l) => l.id === id);
    if (!p) throw new Error(`Objectif inconnu : ${id}`);
    this.profile = p;
    this.fNumber = Math.min(p.fMax, Math.max(p.fMin, this.fNumber));
  }

  /**
   * Position dans l'image finale (0..1, y vers le bas) → coordonnées normalisées (NDC) du rendu à champ élargi, non
   * distordu, de la dernière frame : le rayon de la caméra qui passe par ce pixel (clic de mise au point). Vert, sans TCA.
   */
  imageToNdc(x: number, y: number): Vector2 {
    const { x: sw, y: sh } = this.u.sensor.value;
    const D = this.u.dist.value;
    const px = (x - 0.5) * sw, py = (0.5 - y) * sh;
    const rd = Math.hypot(px, py) / NORM_DIST_MM;
    const k = rd > 1e-6 ? undistort(rd, D.x, D.y, D.z, D.w) / rd : 1 / D.w;
    const o = this.u.overscan.value;
    return new Vector2((2 * px * k) / (sw * o), (2 * py * k) / (sh * o));
  }

  /** Vignetage pa interpolé en diaphragmes (log₂ N) entre les ouvertures calibrées. */
  vignetting(n = this.fNumber): [number, number, number] {
    const v = this.profile.vig;
    if (n <= v[0]!.f) return [...v[0]!.k];
    for (let i = 1; i < v.length; i++) {
      const a = v[i - 1]!, b = v[i]!;
      if (n <= b.f) {
        const t = Math.log2(n / a.f) / Math.log2(b.f / a.f);
        return [0, 1, 2].map((j) => a.k[j]! + (b.k[j]! - a.k[j]!) * t) as [number, number, number];
      }
    }
    return [...v[v.length - 1]!.k];
  }

  /**
   * Règle le champ de `camera` (et sa matrice de projection) et les uniforms. Renvoie le facteur de recul à appliquer à la
   * distance caméra → cible (la page s'en charge : elle seule connaît la cible).
   */
  frame(camera: PerspectiveCamera, f: LensFrame): number {
    const P = this.profile, u = this.u, N = this.fNumber;
    // Capteur recadré au format de l'image : le plus grand rectangle de ce format dans 36 × 24 mm.
    const aspect = f.drawingWidth / f.drawingHeight;
    const sw = aspect >= SENSOR_W / SENSOR_H ? SENSOR_W : SENSOR_H * aspect;
    const sh = sw / aspect;
    u.sensor.value.set(sw, sh);

    // Distorsion et TCA avec leurs gains ; le champ du rendu est élargi pour que l'image distordue reste couverte.
    const g = this.distortionGain;
    const a = P.dist[0] * g, b = P.dist[1] * g, c = P.dist[2] * g, d = 1 - a - b - c;
    u.dist.value.set(a, b, c, d);
    const tg = this.tcaGain;
    u.tcaR.value.set(P.tca.r[0] * tg, P.tca.r[1] * tg, 1 + (P.tca.r[2] - 1) * tg);
    u.tcaB.value.set(P.tca.b[0] * tg, P.tca.b[1] * tg, 1 + (P.tca.b[2] - 1) * tg);
    const corner = Math.hypot(sw, sh) / 2 / NORM_DIST_MM;
    let overscan = 1;
    for (let i = 1; i <= 32; i++) {
      const rd = (corner * i) / 32;
      for (const t of [P.tca.r, P.tca.b, [0, 0, 1] as const]) {
        const r = rd / tcaScale(rd, t, tg);
        overscan = Math.max(overscan, undistort(r, a, b, c, d) / rd);
      }
    }
    u.overscan.value = overscan;
    const [k1, k2, k3] = this.vignetting(N).map((k) => k * this.vignettingGain) as [number, number, number];
    u.vig.value.set(k1, k2, k3);

    // Focale → champ ; recul pour garder le cadrage de référence.
    const fRef = (sh / 2) / Math.tan((f.baseFov * Math.PI) / 360);
    const dolly = this.keepFraming ? P.focal / fRef : 1;
    camera.fov = (2 * Math.atan((overscan * sh) / 2 / P.focal) * 180) / Math.PI;
    camera.updateProjectionMatrix();

    // Mise au point : profondeur du point net (axe de visée) depuis la caméra reculée ; derrière la caméra, la cible.
    // La bague tourne en dioptries (1/s) : la course est la même vers l'infini que de 1 à 2 m.
    const mmPerUnit = this.metersPerUnit * 1000;
    const eye = camera.position.clone().sub(f.target).multiplyScalar(dolly).add(f.target);
    const axis = camera.getWorldDirection(new Vector3());
    let depth = f.focusPoint ? f.focusPoint.clone().sub(eye).dot(axis) : 0;
    if (depth <= camera.near) depth = f.target.clone().sub(eye).dot(axis);
    const want = 1 / Math.max(2 * P.focal, depth * mmPerUnit);
    const dt = f.dt ?? 0;
    this.diopters = dt > 0 && Number.isFinite(this.diopters)
      ? this.diopters + (want - this.diopters) * (1 - Math.exp(-dt / FOCUS_TAU)) : want;
    // Lentille mince : diamètre du cercle de confusion f²/(N (s − f)) · |z − s| / z (mm sur le capteur), en rayon (px).
    const s = 1 / this.diopters;
    const pxPerMM = f.drawingHeight / (sh * overscan);
    const cocK = (0.5 * P.focal * P.focal) / (N * (s - P.focal)) * pxPerMM;
    // Rayon d'échantillonnage : le flou à l'infini (et à mi-distance devant, de même valeur) avec une marge, borné.
    const cap = this.maxBlur * f.drawingHeight;
    const maxR = Math.min(cap, Math.max(2, 1.5 * cocK));
    u.cocK.value = cocK;
    u.focusMM.value = s;
    u.mmPerUnit.value = mmPerUnit;
    u.maxR.value = maxR;
    u.lod.value = Math.max(0, Math.log2(Math.sqrt(Math.PI / BOKEH_SAMPLES) * maxR) - 0.5);
    u.invSize.value.set(1 / f.drawingWidth, 1 / f.drawingHeight);
    if (this.animateNoise) this.frameIndex++;
    u.frameRot.value = (this.frameIndex * GOLDEN) % (2 * Math.PI);

    // Diaphragme : polygone de `blades` côtés, arrondi à pleine ouverture (lames arrondies : sur 2,5 diaphragmes ;
    // droites : sur 0,4) ; œil de chat qui disparaît en 1,5 diaphragme.
    const stops = 2 * Math.log2(N / P.fMin);
    u.bladeSeg.value = (2 * Math.PI) / P.blades;
    u.bladeRot.value = Math.PI / 2;
    u.roundness.value = Math.max(0, 1 - stops / (P.rounded ? 2.5 : 0.4));
    u.catEye.value = P.catEye * Math.max(0, 1 - stops / 1.5);

    this.last = {
      dolly, overscan,
      hfov: (2 * Math.atan(sw / 2 / P.focal) * 180) / Math.PI,
      vfov: (2 * Math.atan(sh / 2 / P.focal) * 180) / Math.PI,
      focusM: s / 1000, maxBlurPx: maxR, farBlurPx: cocK,
    };
    return dolly;
  }
}

type LensUniforms = CameraLens['u'];
type Sampler = { sample(uv: Node<'vec2'>): Node<'vec4'> };
type MipSampler = { sample(uv: Node<'vec2'>): { level(l: Node<'float'>): Node<'vec4'> } & Node<'vec4'> };

/**
 * Profondeur de champ de l'objectif : rayon du flou (lentille mince, signé : négatif devant le plan net) rangé dans
 * l'alpha d'une copie de l'image, puis collecte « scatter as gather » sur une spirale de Vogel de BOKEH_SAMPLES points,
 * déformée en polygone du diaphragme et coupée par l'œil de chat. Deux couches :
 *   - fond (échantillons au niveau du pixel ou derrière ; ceux de derrière bornés au flou du pixel, pour qu'un fond flou ne
 *     déborde pas sur un objet net), moyenne pondérée par 1/aire du disque de flou ;
 *   - avant-plan (échantillons nettement devant), couverture Σ R²/(N c²), composée par-dessus.
 * Les échantillons sont lus dans les mips de la copie, au niveau dont le texel couvre l'espacement de la spirale : une
 * source ponctuelle (reflet, lampe) est vue par tous les pixels de son disque, pas par un échantillon sur vingt (bruit).
 */
export function lensBokeh(color: Node<'vec4'>, viewZ: Node<'float'>, u: LensUniforms): Node<'vec4'> {
  const z = viewZ.negate().mul(u.mmPerUnit);
  const coc = clamp(u.cocK.mul(z.sub(u.focusMM)).div(max(z, 1.0)), u.maxR.negate(), u.maxR);
  const packed = rtt(vec4(color.rgb, coc), null, null, {
    generateMipmaps: true, minFilter: LinearMipmapLinearFilter, magFilter: LinearFilter,
  }) as unknown as MipSampler;

  return Fn(() => {
    const uv0 = uv();
    const c = packed.sample(uv0).level(float(0)).toVar();
    const c0s = c.a, c0 = abs(c0s);
    const R = u.maxR;
    const w0 = float(1).div(max(c0, 0.5).mul(max(c0, 0.5)));
    const accB = c.rgb.mul(w0).toVar(), wB = w0.toVar();
    const accF = vec3(0.0).toVar(), wF = float(0).toVar();
    // Position du pixel (pixels, y vers le bas), 1 au coin : direction de l'œil de chat.
    const size = vec2(1.0).div(u.invSize);
    const q = uv0.sub(0.5).mul(size).div(length(size).mul(0.5)).toVar();
    // Rotation : bruit IGN par pixel + angle d'or par frame.
    const ign = fract(float(52.9829189).mul(fract(dot(screenCoordinate.xy, vec2(0.06711056, 0.00583715)))));
    const rot = ign.mul(2 * Math.PI).add(u.frameRot).toVar();
    const half = u.bladeSeg.mul(0.5);

    Loop({ start: int(0), end: int(BOKEH_SAMPLES), type: 'int', condition: '<' }, ({ i }: { i: Node<'int'> }) => {
      const fi = float(i);
      const th = fi.mul(GOLDEN).add(rot);
      const rho = sqrt(fi.add(0.5).div(BOKEH_SAMPLES));
      // Rayon du polygone dans la direction θ (1 aux sommets), mêlé au disque selon l'arrondi.
      const phi = mod(th.sub(u.bladeRot), u.bladeSeg).sub(half);
      const shape = mix(cos(half).div(cos(phi)), float(1), u.roundness);
      const off = vec2(cos(th), sin(th)).mul(rho.mul(R).mul(shape)).toVar();
      const s = packed.sample(uv0.add(off.mul(u.invSize))).level(u.lod).toVar();
      const cs = s.a, acs = abs(cs);
      const dist = rho.mul(R);
      // Œil de chat : la pupille, vue du coin, est l'intersection du diaphragme et d'un disque décalé de catEye · q.
      const cat = saturate(float(1).sub(length(off.div(max(acs, 0.5)).sub(q.mul(u.catEye)))).mul(acs).add(0.5));
      const front = select(cs.lessThan(c0s.sub(1.0)), float(1), float(0));
      // Avant-plan : couverture par le disque de l'échantillon, densité R²/N par échantillon.
      const covF = saturate(acs.sub(dist).add(0.5)).mul(cat);
      const wf = front.mul(covF).mul(R.mul(R)).div(max(acs, 0.5).mul(max(acs, 0.5)).mul(BOKEH_SAMPLES));
      accF.addAssign(s.rgb.mul(wf));
      wF.addAssign(wf);
      // Fond : un échantillon derrière le pixel ne le couvre pas au-delà du flou du pixel.
      const ce = select(cs.greaterThan(c0s), min(acs, c0), acs);
      const covB = saturate(ce.sub(dist).add(0.5)).mul(cat);
      const wb = float(1).sub(front).mul(covB).div(max(ce, 0.5).mul(max(ce, 0.5)));
      accB.addAssign(s.rgb.mul(wb));
      wB.addAssign(wb);
    });
    const bg = accB.div(wB);
    const fg = accF.div(max(wF, 1e-4));
    return vec4(mix(bg, fg, saturate(wF)), 1.0);
  })() as unknown as Node<'vec4'>;
}

/** Demi-largeur de la zone nette (px de flou) : en deçà, un point n'appartient ni à l'avant-plan ni à l'arrière-plan. */
const FOCUS_BAND = 0.75;
/** Échantillons de `lensBokehSplit` (deux lectures chacun) : 64, soit le coût de lecture de 128 de `lensBokeh`. */
const SPLIT_SAMPLES = 64;

/**
 * Profondeur de champ à couches avant / arrière séparées (`?bokehsplit`), même collecte que `lensBokeh` (spirale de
 * Vogel, diaphragme, œil de chat) avec trois corrections :
 *   1. Avant-plan = devant le plan net ET devant le pixel. Un détail net (|flou| < FOCUS_BAND) n'y entre jamais : dans
 *      `lensBokeh`, une branche nette devant un fond flou y entrait avec le poids R²/(N c²), énorme pour c ≈ 1 px, d'où
 *      les franges en poils autour des tiges et des branches nettes.
 *   2. Le flou de chaque échantillon est lu au niveau 0 (test de couverture exact) et, s'il est flou, sa couleur dans une
 *      copie mipmappée prémultipliée par le poids « hors zone nette » : un texel de mip à cheval sur une tige nette et le
 *      fond flou n'apporte au fond que la part du fond. Le fond ne déborde pas sur le net et ne
 *      l'aspire pas (pas de halo de la tige dans le fond).
 *   3. Pixel d'avant-plan : couverture par les échantillons d'avant-plan à sa profondeur ou devant (lui compris), posée
 *      sur ce qui est derrière lui (moyenne des voisins plus loin, sur son disque). Le bord intérieur d'un avant-plan flou
 *      devient translucide, continu avec son bord extérieur (avant : opaque jusqu'à la silhouette nette, puis 50 %).
 * La recherche se fait au rayon maximal pour tous les pixels : c'est la dilatation du flou d'avant-plan des moteurs à
 * tuiles, sans passe de plus. Coût : une copie mipmappée et une cible d'un canal de plus ; deux lectures par échantillon (trois pour un pixel
 * d'avant-plan), chaque pixel ne faisant que la boucle de sa couche (les deux dans la bande de transition).
 */
export function lensBokehSplit(color: Node<'vec4'>, viewZ: Node<'float'>, u: LensUniforms): Node<'vec4'> {
  const z = viewZ.negate().mul(u.mmPerUnit);
  const coc = clamp(u.cocK.mul(z.sub(u.focusMM)).div(max(z, 1.0)), u.maxR.negate(), u.maxR);
  const mips = { generateMipmaps: true, minFilter: LinearMipmapLinearFilter, magFilter: LinearFilter };
  const packed = rtt(vec4(color.rgb, coc), null, null, mips) as unknown as MipSampler;
  // Flou exact par pixel, lu au niveau 0 pour le test de couverture : un seul canal (2 octets par texel, la lecture la
  // moins cohérente de la collecte, sur tout le disque à chaque pixel).
  const cocTex = rtt(vec4(coc, 0, 0, 1), null, null, { format: RedFormat, minFilter: LinearFilter, magFilter: LinearFilter, resolutionScale: 0.5 }) as unknown as MipSampler;
  // Couleur des points hors de la zone nette, prémultipliée par leur poids (avant- et arrière-plan ensemble).
  const wBlur = smoothstep(FOCUS_BAND, FOCUS_BAND + 1, abs(coc));
  const blurred = rtt(vec4(color.rgb.mul(wBlur), wBlur), null, null, mips) as unknown as MipSampler;

  return Fn(() => {
    const uv0 = uv();
    const c = packed.sample(uv0).level(float(0)).toVar();
    const c0s = c.a, c0 = abs(c0s);
    const R = u.maxR;
    const covK = R.mul(R).div(SPLIT_SAMPLES);
    // Espacement de la spirale à SPLIT_SAMPLES points : mip un peu plus grossier que celui réglé pour BOKEH_SAMPLES.
    const lodS = u.lod.add(0.5 * Math.log2(BOKEH_SAMPLES / SPLIT_SAMPLES));
    const near0 = smoothstep(FOCUS_BAND, FOCUS_BAND + 1, c0s.negate()).toVar();
    const w0 = float(1).div(max(c0, 1.0).mul(max(c0, 1.0)));
    const size = vec2(1.0).div(u.invSize);
    const q = uv0.sub(0.5).mul(size).div(length(size).mul(0.5)).toVar();
    const ign = fract(float(52.9829189).mul(fract(dot(screenCoordinate.xy, vec2(0.06711056, 0.00583715)))));
    const rot = ign.mul(2 * Math.PI).add(u.frameRot).toVar();
    const half = u.bladeSeg.mul(0.5);
    /** Échantillon i : décalage (px), distance au centre (px), position (UV). */
    const tap = (i: Node<'int'>) => {
      const fi = float(i);
      const th = fi.mul(GOLDEN).add(rot);
      const rho = sqrt(fi.add(0.5).div(SPLIT_SAMPLES));
      const phi = mod(th.sub(u.bladeRot), u.bladeSeg).sub(half);
      const shape = mix(cos(half).div(cos(phi)), float(1), u.roundness);
      const off = vec2(cos(th), sin(th)).mul(rho.mul(R).mul(shape)).toVar();
      return { off, dist: rho.mul(R), at: uv0.add(off.mul(u.invSize)).toVar() };
    };
    /** Œil de chat (comme `lensBokeh`). */
    const catEye = (off: Node<'vec2'>, acs: Node<'float'>) =>
      saturate(float(1).sub(length(off.div(max(acs, 0.5)).sub(q.mul(u.catEye)))).mul(acs).add(0.5));
    const loop = (body: (i: Node<'int'>) => void) =>
      Loop({ start: int(0), end: int(SPLIT_SAMPLES), type: 'int', condition: '<' }, ({ i }: { i: Node<'int'> }) => body(i));

    // Pixel net ou d'arrière-plan : fond (accB) et avant-plan devant lui (accF, couverture wF). Un échantillon net ne
    // couvre que son demi-pixel : seuls les points flous comptent, leur couleur vient des mips prémultipliées (somme
    // couleur × w et somme des w à part, nB et nF : pas de division par échantillon). wF : couverture de l'avant-plan.
    const accB = c.rgb.mul(w0).toVar(), nB = w0.toVar();
    const accF = vec3(0.0).toVar(), nF = float(0).toVar(), wF = float(0).toVar();
    If(near0.lessThan(1.0), () => {
      loop((i) => {
        const { off, dist, at } = tap(i);
        const cs = cocTex.sample(at).level(float(0)).r.toVar();
        const acs = abs(cs);
        const bs = blurred.sample(at).level(lodS).toVar();
        const cat = catEye(off, acs);
        const front = smoothstep(FOCUS_BAND, FOCUS_BAND + 1, cs.negate()).mul(select(cs.lessThan(c0s.sub(1.0)), float(1), float(0)));
        const wf = front.mul(saturate(acs.sub(dist).add(0.5))).mul(cat).div(max(acs, 1.0).mul(max(acs, 1.0)));
        accF.addAssign(bs.rgb.mul(wf));
        nF.addAssign(bs.a.mul(wf));
        wF.addAssign(wf);
        const ce = select(cs.greaterThan(c0s), min(acs, c0), acs);
        const wb = float(1).sub(front).mul(saturate(ce.sub(dist).add(0.5))).mul(cat).div(max(ce, 1.0).mul(max(ce, 1.0)));
        accB.addAssign(bs.rgb.mul(wb));
        nB.addAssign(bs.a.mul(wb));
      });
    });
    // Pixel d'avant-plan : sa couche (échantillons d'avant-plan à sa profondeur ou devant, accS, couverture wS) sur ce
    // qui est derrière lui (voisins plus loin, sur son disque : accH, mip ordinaire, nets compris).
    const accS = c.rgb.mul(w0).toVar(), nS = w0.toVar(), wS = w0.toVar();
    const accH = vec3(0.0).toVar(), wH = float(0).toVar();
    If(near0.greaterThan(0.0), () => {
      loop((i) => {
        const { off, dist, at } = tap(i);
        const cs = cocTex.sample(at).level(float(0)).r.toVar();
        const acs = abs(cs);
        const behind = select(cs.greaterThan(c0s.add(1.0)), float(1), float(0));
        const ws = smoothstep(FOCUS_BAND, FOCUS_BAND + 1, cs.negate()).mul(float(1).sub(behind))
          .mul(saturate(acs.sub(dist).add(0.5))).mul(catEye(off, acs)).div(max(acs, 1.0).mul(max(acs, 1.0)));
        const bs = blurred.sample(at).level(lodS);
        accS.addAssign(bs.rgb.mul(ws));
        nS.addAssign(bs.a.mul(ws));
        wS.addAssign(ws);
        const wh = behind.mul(saturate(c0.sub(dist).add(0.5)));
        accH.addAssign(packed.sample(at).level(lodS).rgb.mul(wh));
        wH.addAssign(wh);
      });
    });
    const sharpOrFar = mix(accB.div(nB), accF.div(max(nF, 1e-6)), saturate(wF.mul(covK)));
    const self = accS.div(nS);
    const hidden = select(wH.greaterThan(1e-3), accH.div(max(wH, 1e-6)), self);
    const nearPx = mix(hidden, self, saturate(wS.mul(covK)));
    return vec4(mix(sharpOrFar, nearPx, near0), 1.0);
  })() as unknown as Node<'vec4'>;
}

/**
 * Distorsion, TCA et vignetage : pour chaque pixel de l'image finale (position sur le capteur, mm), chaque canal remonte
 * la TCA (un pas de point fixe : écart < 0,1 %) puis la distorsion (Newton) jusqu'à la position non distordue, lue dans
 * l'image rendue avec le champ élargi `overscan`. Le vignetage multiplie le tout.
 */
export function lensOptics(node: Node<'vec4'>, u: LensUniforms): Node<'vec4'> {
  const src = convertToTexture(node) as unknown as Sampler;
  return Fn(() => {
    const p = uv().sub(0.5).mul(vec2(u.sensor.x, u.sensor.y.negate())).toVar();
    const r = length(p);
    const rd = r.div(NORM_DIST_MM).toVar();
    const D = u.dist;
    const undist = (t: Node<'float'>): Node<'float'> => {
      const x = t.toVar();
      for (let k = 0; k < 4; k++) {
        const g = x.mul(D.x.mul(x.mul(x).mul(x)).add(D.y.mul(x.mul(x))).add(D.z.mul(x)).add(D.w)).sub(t);
        const dg = D.x.mul(4).mul(x.mul(x).mul(x)).add(D.y.mul(3).mul(x.mul(x))).add(D.z.mul(2).mul(x)).add(D.w);
        x.subAssign(g.div(dg));
      }
      return x;
    };
    const at = (t: Node<'vec3'> | null): Node<'vec4'> => {
      const rc = t ? rd.div(t.x.mul(rd.mul(rd)).add(t.y.mul(rd)).add(t.z)) : rd;
      const k = undist(rc).div(max(rd, 1e-6));
      const pu = p.mul(k).div(vec2(u.sensor.x, u.sensor.y.negate()).mul(u.overscan));
      return src.sample(pu.add(0.5));
    };
    const col = at(null).toVar();
    const red = at(u.tcaR).r, blue = at(u.tcaB).b;
    const rv = r.div(NORM_VIG_MM);
    const r2 = rv.mul(rv);
    const vig = clamp(float(1).add(r2.mul(u.vig.x.add(r2.mul(u.vig.y.add(r2.mul(u.vig.z)))))), 0.0, 2.0);
    return vec4(vec3(red, col.g, blue).mul(vig), col.a);
  })() as unknown as Node<'vec4'>;
}
