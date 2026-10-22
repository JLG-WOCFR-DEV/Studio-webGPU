// Studio : décor photographique pour un objet de verre posé sur un socle.
//   - cyclorama rose : sol qui remonte en mur par un quart de cylindre (rayon 1,5 m), sans texture ;
//   - socle noir laqué, légèrement surélevé ;
//   - environnement PMREM (cyclorama simplifié + 3 boîtes à lumière émissives) : c'est lui qui fait les reflets ;
//   - deux RectAreaLight aux positions des boîtes gauche et droite (lumière directe cohérente avec les reflets) ;
//   - rétroéclairage : disque émissif chaud encastré dans le socle + SpotLight vers le haut, sans ombre.
// Unités : mètres. Le socle est en y = 0 ; son dessus est `socleTop`. L'objet posé (bouteille de 1 m) a sa base à
// `socleTop` ; les lumières visent son centre `targetY = socleTop + objectHeight / 2`.
import {
  Color, Group, Mesh, Scene, Vector3, BufferGeometry, Float32BufferAttribute, CylinderGeometry, CircleGeometry,
  PlaneGeometry, PMREMGenerator, MeshBasicNodeMaterial, MeshStandardNodeMaterial, MeshPhysicalNodeMaterial,
  RectAreaLight, RectAreaLightNode, SpotLight, DoubleSide,
  type ColorRepresentation, type Texture, type RenderTarget, type WebGPURenderer, type Material,
} from 'three/webgpu';
import { uniform, renderGroup } from 'three/tsl';
import { RectAreaLightTexturesLib } from 'three/addons/lights/RectAreaLightTexturesLib.js';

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
const SOCLE_RADIUS = 1.5;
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
const LIGHT_BOXES = [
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

export interface Stage {
  /** Tous les objets du décor (cyclorama, socle, disque, lumières). À ajouter à la scène. */
  readonly group: Group;
  /**
   * Environnement PMREM : à affecter à `scene.environment`. Remplacé par `setBackground` (ne pas le garder en cache) ;
   * l'intensité de l'environnement reste celle de la scène (`scene.environmentIntensity`).
   */
  environment: Texture;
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
  dispose(): void;
}

let ltcReady = false;
/** Textures LTC des RectAreaLight (WebGPU) : à faire une fois avant la première compilation. */
function initLTC(): void {
  if (ltcReady) return;
  RectAreaLightNode.setLTC(RectAreaLightTexturesLib.init());
  ltcReady = true;
}

/**
 * Cyclorama : profil (z, y) sol → quart de cercle → mur, extrudé en x sur ±WIDTH/2. Les normales du profil
 * pointent vers l'espace ouvert (centre du quart de cercle en (z = 0, y = COVE_RADIUS)).
 */
function cycloramaGeometry(): BufferGeometry {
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
    for (const x of [-WIDTH / 2, WIDTH / 2]) {
      pos.push(x, p.y, p.z); nrm.push(0, p.ny, p.nz);
      uv.push((x + WIDTH / 2) / WIDTH, i / (prof.length - 1));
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
  const cycGeo = cycloramaGeometry();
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
      spot.intensity = SPOT_BASE * v;
    },
    get intensity() { return level; },
  };

  // Environnement : cyclorama simplifié (sans éclairage, couleur du cyclorama) + boîtes émissives.
  let envTarget: RenderTarget | null = null;
  const buildEnvironment = (): RenderTarget => {
    const env = new Scene();
    env.background = new Color(0x000000);
    const envMats: Material[] = [];
    const cycEnvMat = new MeshBasicNodeMaterial({ color: new Color().copy(cycMat.color).multiplyScalar(ENV_CYCLORAMA_GAIN), side: DoubleSide });
    envMats.push(cycEnvMat);
    env.add(new Mesh(cycGeo, cycEnvMat));
    for (const b of LIGHT_BOXES) {
      const mat = new MeshBasicNodeMaterial({ color: new Color(1, 1, 1).multiplyScalar(b.intensity), side: DoubleSide });
      envMats.push(mat);
      const m = new Mesh(new PlaneGeometry(b.w, b.h), mat);
      m.position.set(b.pos[0], b.pos[1], b.pos[2]);
      m.lookAt(0, targetY, 0);
      env.add(m);
    }
    const rt = pmrem.fromScene(env, 0, 0.1, 100, { size: 256, position: new Vector3(0, targetY, 0) });
    for (const m of envMats) m.dispose();
    return rt;
  };
  envTarget = buildEnvironment();

  const stage: Stage = {
    group,
    environment: envTarget.texture,
    backlight,
    materials: { cyclorama: cycMat, socle: socleMat },
    cyclorama, socle, rectLights,
    socleTop: SOCLE_TOP,
    targetY,
    setBackground(color: ColorRepresentation) {
      cycMat.color.set(color);
      const old = envTarget;
      envTarget = buildEnvironment();
      stage.environment = envTarget.texture;
      old?.dispose();
    },
    dispose() {
      envTarget?.dispose();
      envTarget = null;
      pmrem.dispose();
      cycGeo.dispose(); socleGeo.dispose(); cycMat.dispose(); socleMat.dispose(); diskMat.dispose();
      disk.geometry.dispose();
    },
  };
  return stage;
}
