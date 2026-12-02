// Prisme (catégorie « Objets du lab ») : un faisceau blanc, sorti d'une lampe sur pied, traverse un prisme équilatéral et
// s'ouvre en spectre jusqu'au socle. Idée reprise du « Prism » du terrain de jeu de Spektral ; ici le prisme est le verre
// de la scène (réfraction, reflets, caustiques du soleil, lanceurs de rayons), et le faisceau est tracé exactement.
//
// Tracé : 96 longueurs d'onde de 400 à 700 nm, chacune réfractée par la loi de Snell aux faces planes du prisme, avec la
// part transmise de Fresnel (lumière non polarisée) et la réflexion totale interne quand elle se produit ; la sortie est
// lancée sur le décor (Raycaster) jusqu'à la surface qui reçoit le spectre. L'indice suit le verre affiché : n_d = son
// indice, nombre d'Abbe V = 20 / dispersion (convention de three, GlassMaterial), loi de Cauchy n(λ) = A + B / λ². Le
// faisceau n'est recalculé que quand le prisme, la lampe ou le verre changent.
//
// Rendu, en temps réel seulement (les lanceurs de rayons voient le prisme et la lampe, pas le faisceau) :
// - le faisceau dans l'air se voit parce que la brume le diffuse : ruban tourné vers la caméra, profil gaussien,
//   luminance ∝ brume × flux × phase de Henyey-Greenstein / sin(angle de vue) (longueur de brume traversée). Plus fin
//   qu'un pixel, il est élargi au pixel à énergie constante (sinon il scintille) ;
// - les segments déjà déviés par Snell sont composés ensemble après le verre ; la profondeur du décor masque ceux
//   qui passent derrière un objet opaque ;
// - sur le socle, une tache elliptique par longueur d'onde (section du faisceau projetée), éclairement ∝ cos(incidence).
// Rubans et taches sont additifs, sans profondeur écrite, sur la couche de la poussière (vue par la caméra et les
// captures, pas par les caméras des caustiques ni la carte d'ombre).
import {
  AdditiveBlending, BufferAttribute, BufferGeometry, Color, CylinderGeometry, DoubleSide, Float32BufferAttribute, Group,
  Matrix4, Mesh, MeshBasicNodeMaterial, MeshPhysicalNodeMaterial, Object3D, Raycaster, Sphere, TorusGeometry, Vector3,
  CircleGeometry, type PerspectiveCamera, type Texture,
} from 'three/webgpu';
import { attribute, cameraPosition, clamp, cross, dot, exp, float, ivec2, max, mix, mrt, positionView, screenUV, uniform, varying, vec2, vec4 } from 'three/tsl';
import { cie } from '../glass/foilBudget.js';
import { GLASS_DEPTH_OUTPUT, type GlassMaterial } from '../glass/GlassMaterial.js';
import { AFTER_GLASS_LAYER } from '../glass/layers.js';
import { DUST_LAYER } from './shafts.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
type T = any;

/** Prisme équilatéral (unités de scène) : côté de la section, longueur, hauteur et rayon de la table qui le porte. */
export const PRISM = { side: 0.5, length: 0.62, riser: 0.25, riserRadius: 0.3 } as const;
const APEX = Math.PI / 3;
const HEIGHT = PRISM.side * Math.sin(APEX);
/** Point visé sur la face d'entrée (repère du prisme, prisme non tourné) et distance de la lentille à ce point. */
const AIM_Y = 0.22, THROW = 0.45;
/** Rayon du faisceau (1/e², unités de scène : 2,5 mm à l'échelle du studio). */
const WAIST = 0.01;
const SAMPLES = 96, NM0 = 400, NM1 = 700;

/** Verres proposés : indice à 587,6 nm et nombre d'Abbe (catalogue Schott ; « Démonstration » exagère la dispersion). */
export const PRISM_GLASSES = [
  { id: 'bk7', label: 'Crown', detail: 'N-BK7 · n 1,517 · V 64', nd: 1.5168, abbe: 64.17 },
  { id: 'f2', label: 'Flint', detail: 'F2 · n 1,620 · V 36', nd: 1.62, abbe: 36.37 },
  { id: 'sf11', label: 'Flint dense', detail: 'SF11 · n 1,785 · V 26', nd: 1.7847, abbe: 25.68 },
  { id: 'demo', label: 'Démonstration', detail: 'n 1,620 · V 8', nd: 1.62, abbe: 8 },
] as const;
export type PrismGlassId = (typeof PRISM_GLASSES)[number]['id'];
export const PRISM_DEFAULT_GLASS: PrismGlassId = 'sf11';

/** Inclinaison du faisceau (rad, au-dessus de l'horizontale) qui donne la déviation minimale à 587,6 nm. */
export function minimumDeviationTilt(nd: number): number {
  return Math.asin(Math.min(1, nd * Math.sin(APEX / 2))) - APEX / 2;
}
/** Brume par défaut (densité relative : 1 = air de plateau enfumé). */
export const PRISM_HAZE = 0.3;
/** Bornes de l'inclinaison : la lampe reste au-dessus du socle et sous le sommet. */
export const TILT_RANGE = [-10, 36] as const;

/** Section triangulaire extrudée, faces planes, UV par face. Base à y = 0, sommet en haut, axe le long de z. */
export function prismGeometry(): BufferGeometry {
  const s = PRISM.side / 2, h = HEIGHT, z = PRISM.length / 2;
  const A = [-s, 0], B = [s, 0], C = [0, h];
  const pos: number[] = [], uv: number[] = [];
  const quad = (p: number[][], u: number[][]) => {
    for (const i of [0, 1, 2, 0, 2, 3]) { pos.push(...p[i]!); uv.push(...u[i]!); }
  };
  const tri = (p: number[][], u: number[][]) => { for (const i of [0, 1, 2]) { pos.push(...p[i]!); uv.push(...u[i]!); } };
  const unit = [[0, 0], [1, 0], [1, 1], [0, 1]];
  quad([[A[0]!, A[1]!, z], [A[0]!, A[1]!, -z], [B[0]!, B[1]!, -z], [B[0]!, B[1]!, z]], unit);        // base
  quad([[B[0]!, B[1]!, z], [B[0]!, B[1]!, -z], [C[0]!, C[1]!, -z], [C[0]!, C[1]!, z]], unit);        // face droite
  quad([[C[0]!, C[1]!, z], [C[0]!, C[1]!, -z], [A[0]!, A[1]!, -z], [A[0]!, A[1]!, z]], unit);        // face gauche
  tri([[A[0]!, A[1]!, z], [B[0]!, B[1]!, z], [C[0]!, C[1]!, z]], [[0, 0], [1, 0], [0.5, 1]]);       // bout avant
  tri([[A[0]!, A[1]!, -z], [C[0]!, C[1]!, -z], [B[0]!, B[1]!, -z]], [[0, 0], [0.5, 1], [1, 0]]);    // bout arrière
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  g.computeVertexNormals();
  g.computeBoundingBox(); g.computeBoundingSphere();
  return g;
}

/** Table ronde sous le prisme (repère du prisme : son dessus en y = 0). */
export function prismRiserGeometry(): BufferGeometry {
  const g = new CylinderGeometry(PRISM.riserRadius, PRISM.riserRadius * 1.04, PRISM.riser, 96);
  g.translate(0, -PRISM.riser / 2, 0);
  return g;
}

/** Faces du prisme dans son repère : n·p ≤ d à l'intérieur, n sortante. */
const PLANES: readonly { n: Vector3; d: number }[] = (() => {
  const c = Math.cos(APEX / 2), s = Math.sin(APEX / 2), side = new Vector3(-c, s, 0);
  return [
    { n: side, d: side.dot(new Vector3(-PRISM.side / 2, 0, 0)) },
    { n: new Vector3(c, s, 0), d: side.dot(new Vector3(-PRISM.side / 2, 0, 0)) },
    { n: new Vector3(0, -1, 0), d: 0 },
    { n: new Vector3(0, 0, 1), d: PRISM.length / 2 },
    { n: new Vector3(0, 0, -1), d: PRISM.length / 2 },
  ];
})();
export { PLANES as PRISM_PLANES };

export type PrismSource = 'blanc' | 'raies' | 'laser';
interface SpectralLine { nm: number; color: Color }

function lineColor(nm: number): Color {
  const [x, y, z] = cie(nm);
  return new Color(Math.max(0, 3.2406*x - 1.5372*y - 0.4986*z),
    Math.max(0, -0.9689*x + 1.8758*y + 0.0415*z), Math.max(0, 0.0557*x - 0.204*y + 1.057*z));
}

// Même blanc incident pour les deux sources polychromatiques. Leurs projections diffèrent après réfraction.
function whiteSpectrum(wavelengths: number[]): SpectralLine[] {
  const lines = wavelengths.map(nm => ({ nm, color: lineColor(nm) }));
  const sum = lines.reduce((acc, line) => acc.add(line.color), new Color(0, 0, 0));
  for (const { color } of lines) color.setRGB(color.r / sum.r, color.g / sum.g, color.b / sum.b);
  return lines;
}
const CONTINUOUS = whiteSpectrum(Array.from({ length: SAMPLES }, (_, i) => NM0 + (NM1 - NM0) * (i + 0.5) / SAMPLES));
const THREE_LINES = whiteSpectrum([450, 532, 638]);

function sourceSpectrum(source: PrismSource, wavelength: number): SpectralLine[] {
  if (source === 'blanc') return CONTINUOUS;
  if (source === 'raies') return THREE_LINES;
  const color = lineColor(wavelength);
  color.multiplyScalar(1 / Math.max(color.r, color.g, color.b, 1e-8));
  return [{ nm: wavelength, color }];
}

/** Loi de Cauchy à partir de n_d et du nombre d'Abbe (raies d, F et C, en µm). */
function cauchy(nd: number, abbe: number): (nm: number) => number {
  if (!(abbe > 0) || !Number.isFinite(abbe)) return () => nd;
  const B = (nd - 1) / abbe / (1 / 0.4861 ** 2 - 1 / 0.6563 ** 2), A = nd - B / 0.5876 ** 2;
  return (nm) => A + B / (nm / 1000) ** 2;
}
/** Réflectance de Fresnel, lumière non polarisée. */
function fresnel(cosi: number, cost: number, n1: number, n2: number): number {
  const rs = (n1 * cosi - n2 * cost) / (n1 * cosi + n2 * cost), rp = (n2 * cosi - n1 * cost) / (n2 * cosi + n1 * cost);
  return (rs * rs + rp * rp) / 2;
}
/** Réfraction (n sortante opposée au rayon) : direction transmise et réflectance, ou null si réflexion totale. */
function refract(d: Vector3, n: Vector3, eta: number, out: Vector3): number | null {
  const cosi = -d.dot(n), k = 1 - eta * eta * (1 - cosi * cosi);
  if (k < 0) return null;
  const cost = Math.sqrt(k);
  out.copy(d).multiplyScalar(eta).addScaledVector(n, eta * cosi - cost).normalize();
  return fresnel(cosi, cost, 1, 1 / eta);
}

/** Rubans (faisceaux) ou taches : 4 sommets par élément, attributs réécrits seulement quand le tracé change. */
class Strokes {
  readonly geometry = new BufferGeometry();
  private readonly a: BufferAttribute; private readonly b: BufferAttribute; private readonly c: BufferAttribute; private readonly col: BufferAttribute;
  count = 0;
  constructor(readonly capacity: number) {
    const v = capacity * 4;
    this.a = new BufferAttribute(new Float32Array(v * 3), 3);
    this.b = new BufferAttribute(new Float32Array(v * 3), 3);
    this.c = new BufferAttribute(new Float32Array(v * 3), 3);
    this.col = new BufferAttribute(new Float32Array(v * 3), 3);
    const corner = new Float32Array(v * 2), index: number[] = [];
    for (let i = 0; i < capacity; i++) {
      corner.set([0, -1, 1, -1, 1, 1, 0, 1], i * 8);
      const k = i * 4; index.push(k, k + 1, k + 2, k, k + 2, k + 3);
    }
    this.geometry.setAttribute('position', this.a);
    this.geometry.setAttribute('aB', this.b);
    this.geometry.setAttribute('aC', this.c);
    this.geometry.setAttribute('aColor', this.col);
    this.geometry.setAttribute('aCorner', new BufferAttribute(corner, 2));
    this.geometry.setIndex(index);
    this.geometry.boundingSphere = new Sphere(new Vector3(), 20);
    this.geometry.setDrawRange(0, 0);
  }
  begin(): void { this.count = 0; }
  push(a: Vector3, b: Vector3, c: Vector3, color: Color, gain: number): void {
    if (this.count >= this.capacity) return;
    for (let k = 0; k < 4; k++) {
      const i = this.count * 4 + k;
      this.a.setXYZ(i, a.x, a.y, a.z); this.b.setXYZ(i, b.x, b.y, b.z); this.c.setXYZ(i, c.x, c.y, c.z);
      this.col.setXYZ(i, color.r * gain, color.g * gain, color.b * gain);
    }
    this.count++;
  }
  end(): void {
    for (const x of [this.a, this.b, this.c, this.col]) x.needsUpdate = true;
    this.geometry.setDrawRange(0, this.count * 6);
  }
}

/** Sorties neutres pour les autres cibles de la passe de scène et des captures : le mélange additif n'y ajoute rien. */
const NEUTRAL = () => mrt({ normal: vec4(0), velocity: vec4(0), metalrough: vec4(0), sss: vec4(0), [GLASS_DEPTH_OUTPUT]: vec4(0) });

export interface PrismTrace {
  /**
   * Déviation à 587,6 nm (degrés) ; étalement violet–rouge (degrés), quand tout le spectre sort par la seconde face ;
   * longueurs d'onde (nm) renvoyées par réflexion totale, null s'il n'y en a pas.
   */
  deviation: number | null;
  spread: number | null;
  totalReflection: [number, number] | null;
  /** Le faisceau manque le prisme. */
  missed: boolean;
}

export interface PrismBeamHost {
  /** Verre du prisme (repère : base au centre, à y = 0). */
  glass: Object3D;
  material: GlassMaterial;
  /** Ce qui reçoit le faisceau : décor (socle, cyclorama, décors) et table du prisme. */
  receivers(): Object3D[];
  ior(): number;
  dispersion(): number;
  environment?: Texture | null;
}

export class PrismBeam {
  readonly group = new Group();
  readonly lamp = new Group();
  /** Inclinaison du faisceau (rad) ; brume (0 à 1) ; puissance de la lampe. */
  tilt = minimumDeviationTilt(PRISM_GLASSES.find(g => g.id === PRISM_DEFAULT_GLASS)!.nd);
  readonly haze = uniform(PRISM_HAZE);
  source: PrismSource = 'blanc';
  wavelength = 532;
  readonly waist = uniform(WAIST);
  readonly projection = uniform(1);
  readonly power = uniform(1);
  // Trajets dans l’air du laser monochromatique : incident, réfléchi, transmis.
  readonly laserSegments = Array.from({ length: 3 }, () => ({
    origin: uniform(new Vector3()), axis: uniform(new Vector3(1, 0, 0)),
    length: uniform(0), flux: uniform(new Color(0, 0, 0)),
  }));
  /** Appelé après chaque nouveau tracé (mesures pour le tiroir). */
  onTrace: ((trace: PrismTrace) => void) | null = null;
  private readonly pixel = uniform(0.001);
  private readonly outside = new Strokes(SAMPLES + 4);
  private readonly inside = new Strokes(SAMPLES * 6 + 2);
  private readonly spots = new Strokes(SAMPLES + 4);
  private readonly ray = new Raycaster();
  private host: PrismBeamHost | null = null;
  private key = '';
  private rest = new Matrix4();
  trace: PrismTrace = { deviation: null, spread: null, totalReflection: null, missed: false };
  private readonly parts: { body: Group; rod: Mesh; foot: Mesh; lens: Mesh };
  private readonly ribbons: MeshBasicNodeMaterial[];

  constructor() {
    this.group.name = 'prisme · faisceau';
    const ribbon = (gain: number) => {
      const m = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest: false, blending: AdditiveBlending, side: DoubleSide });
      const a: T = attribute('position', 'vec3'), b: T = attribute('aB', 'vec3'), corner: T = attribute('aCorner', 'vec2');
      const axis: T = b.sub(a).normalize(), p: T = mix(a, b, corner.x), toCam: T = cameraPosition.sub(p);
      // Convolution du cœur gaussien par l'empreinte d'un pixel. Sa largeur
      // et son énergie évoluent continûment quand la caméra s'éloigne.
      const footprint: T = toCam.length().mul(this.pixel);
      const radius: T = footprint.mul(footprint).mul(0.5).add(this.waist.mul(this.waist)).sqrt();
      const tangent: T = cross(axis, toCam);
      m.positionNode = p.add(tangent.div(tangent.length().max(1e-6)).mul(corner.y.mul(radius).mul(3)));
      const view: T = toCam.normalize();
      const g = 0.45, cosTheta: T = dot(axis, view);
      const phase: T = float(1 - g * g).div(float(1 + g * g).sub(cosTheta.mul(2 * g)).max(1e-3).pow(1.5));
      const sinView: T = cross(axis, view).length().max(0.12);
      const energy: T = varying(this.waist.div(radius).div(sinView).mul(phase));
      const s: T = corner.y.mul(3);
      const s2: T = s.mul(s);
      const profile: T = exp(s2.mul(-2)).mul(0.85).add(exp(s2.mul(-0.5)).mul(0.075));
      m.colorNode = vec4(attribute('aColor', 'vec3').mul(energy).mul(profile).mul(this.haze).mul(this.power).mul(gain), 1);
      m.mrtNode = NEUTRAL();
      return m;
    };
    const spot = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: AdditiveBlending, side: DoubleSide });
    {
      const c: T = attribute('position', 'vec3'), u: T = attribute('aB', 'vec3'), v: T = attribute('aC', 'vec3'), corner: T = attribute('aCorner', 'vec2');
      const x: T = corner.x.mul(2).sub(1).mul(2.2), y: T = corner.y.mul(2.2);
      spot.positionNode = c.add(u.mul(x)).add(v.mul(y));
      spot.colorNode = vec4(attribute('aColor', 'vec3').mul(exp(x.mul(x).add(y.mul(y)).mul(-2))).mul(this.power).mul(this.projection), 1);
      spot.mrtNode = NEUTRAL();
    }
    const add = (strokes: Strokes, material: MeshBasicNodeMaterial, layer: number, name: string) => {
      const mesh = new Mesh(strokes.geometry, material);
      mesh.name = name; mesh.frustumCulled = false; mesh.layers.set(layer); mesh.renderOrder = 3;
      mesh.userData.realtimeOnly = true;
      this.group.add(mesh);
    };
    const air = ribbon(1), glass = ribbon(0.65);
    this.ribbons = [air, glass];
    add(this.outside, air, AFTER_GLASS_LAYER, 'faisceau');
    add(this.inside, glass, AFTER_GLASS_LAYER, 'faisceau · dans le verre');
    add(this.spots, spot, DUST_LAYER, 'spectre');
    this.parts = this.buildLamp();
    this.group.add(this.lamp);
  }

  /** Lampe : pied rond, tige, corps anodisé à ailettes, bague chromée, lentille. */
  private buildLamp(): { body: Group; rod: Mesh; foot: Mesh; lens: Mesh } {
    const black = new MeshPhysicalNodeMaterial({ color: '#1c1d20', metalness: 0.7, roughness: 0.36 });
    const chrome = new MeshPhysicalNodeMaterial({ color: '#dcdcdc', metalness: 1, roughness: 0.1 });
    const lensMat = new MeshPhysicalNodeMaterial({ color: '#ffffff', emissive: '#ffffff', emissiveIntensity: 4, roughness: 0.05 });
    const shade = (m: Mesh) => { m.castShadow = true; m.receiveShadow = true; return m; };
    const foot = shade(new Mesh(new CylinderGeometry(0.052, 0.058, 0.012, 48), black));
    const rod = shade(new Mesh(new CylinderGeometry(0.0055, 0.0055, 1, 16), chrome));
    const body = new Group();
    // Corps le long de +x (direction du faisceau), lentille à l'avant en x = 0.
    const tube = shade(new Mesh(new CylinderGeometry(0.024, 0.024, 0.13, 48).rotateZ(-Math.PI / 2).translate(-0.075, 0, 0), black));
    const bezel = shade(new Mesh(new CylinderGeometry(0.029, 0.027, 0.022, 48).rotateZ(-Math.PI / 2).translate(-0.006, 0, 0), chrome));
    const cap = shade(new Mesh(new CylinderGeometry(0.021, 0.024, 0.012, 48).rotateZ(-Math.PI / 2).translate(-0.146, 0, 0), black));
    body.add(tube, bezel, cap);
    for (let i = 0; i < 6; i++) body.add(shade(new Mesh(new TorusGeometry(0.0245, 0.0028, 8, 40).rotateY(Math.PI / 2).translate(-0.1 - i * 0.008, 0, 0), black)));
    const yoke = shade(new Mesh(new TorusGeometry(0.031, 0.0035, 8, 32, Math.PI).rotateZ(Math.PI).translate(-0.075, 0, 0), chrome));
    body.add(yoke);
    const lens = new Mesh(new CircleGeometry(0.021, 40).rotateY(Math.PI / 2).translate(0.0052, 0, 0), lensMat);
    body.add(lens);
    this.lamp.add(foot, rod, body);
    this.lamp.name = 'lampe';
    return { body, rod, foot, lens };
  }

  /** Branche le faisceau sur le verre de la scène (pose de repos = pose actuelle) et le décor. */
  attach(host: PrismBeamHost): void {
    this.host = host;
    const mat = host.material, size = mat.cleanSize;
    const px = ivec2(clamp(screenUV.sub(mat.glass.jitterUV).mul(size).floor(), vec2(0), size.sub(1)));
    const opaqueDistance = mat.cleanDepthNode.load(px).g;
    for (const ribbon of this.ribbons) {
      ribbon.maskNode = opaqueDistance.lessThanEqual(0).or(positionView.length().lessThanEqual(opaqueDistance.add(0.001)));
    }
    host.glass.updateMatrixWorld(true);
    this.rest.copy(host.glass.matrixWorld);
    if (host.environment) {
      this.lamp.traverse(o => { const m = (o as Mesh).material; if (m instanceof MeshPhysicalNodeMaterial) m.envMap = host.environment!; });
    }
    this.key = '';
  }

  /** Lentille et direction du faisceau (monde) pour l'inclinaison actuelle, prisme au repos. */
  private aim(lens: Vector3, dir: Vector3): void {
    // Point visé sur la face gauche (repère du prisme) : la face monte de (−côté/2, 0) au sommet avec une pente de 60°.
    const entry = new Vector3(-PRISM.side / 2 + AIM_Y / Math.tan(APEX), AIM_Y, 0);
    dir.set(Math.cos(this.tilt), Math.sin(this.tilt), 0).transformDirection(this.rest);
    lens.copy(entry).applyMatrix4(this.rest).addScaledVector(dir, -THROW);
  }

  /** À chaque image : rubans à la taille du pixel, et nouveau tracé si le prisme, la lampe ou le verre ont changé. */
  update(camera: PerspectiveCamera, heightPx: number): boolean {
    this.pixel.value = 2 * Math.tan((camera.fov * Math.PI) / 360) / Math.max(1, heightPx) / Math.max(1e-6, camera.zoom);
    const host = this.host;
    if (!host) return false;
    host.glass.updateWorldMatrix(true, false);
    const key = [host.glass.matrixWorld.elements.join(), host.ior(), host.dispersion(), this.tilt, this.source, this.wavelength, this.waist.value, host.glass.visible].join('|');
    if (key === this.key) return false;
    this.key = key;
    // Les sommets du tracé et la lampe sont déjà en coordonnées monde.
    if (this.group.parent) {
      this.group.matrixAutoUpdate = false;
      this.group.matrix.copy(this.group.parent.matrixWorld).invert();
      this.group.updateMatrixWorld(true);
    }
    this.retrace(host);
    return true;
  }

  private retrace(host: PrismBeamHost): void {
    const lens = new Vector3(), dir = new Vector3();
    this.aim(lens, dir);
    this.placeLamp(lens, dir);
    const world = host.glass.matrixWorld, toLocal = new Matrix4().copy(world).invert();
    const n = cauchy(host.ior(), host.dispersion() > 0 ? 20 / host.dispersion() : Infinity);
    this.outside.begin(); this.inside.begin(); this.spots.begin();
    for (const segment of this.laserSegments) segment.length.value = 0;
    const spectrum = sourceSpectrum(this.source, this.wavelength);
    const incident = this.source === 'laser' ? spectrum[0]!.color : new Color(1, 1, 1);
    const lensMaterial = this.parts.lens.material as MeshPhysicalNodeMaterial;
    lensMaterial.color.copy(incident);
    lensMaterial.emissive.copy(incident);
    const o = lens.clone().applyMatrix4(toLocal), d = dir.clone().transformDirection(toLocal);
    // Entrée : premier plan franchi depuis l'extérieur.
    let tNear = -Infinity, tFar = Infinity, entryPlane = -1;
    PLANES.forEach((p, i) => {
      const den = p.n.dot(d), num = p.d - p.n.dot(o);
      if (Math.abs(den) < 1e-9) { if (num < 0) tFar = -Infinity; return; }
      const t = num / den;
      if (den < 0 && t > tNear) { tNear = t; entryPlane = i; }
      if (den > 0 && t < tFar) tFar = t;
    });
    const trace: PrismTrace = { deviation: null, spread: null, totalReflection: null, missed: false };
    if (!host.glass.visible || entryPlane < 0 || !(tNear > 0 && tNear < tFar)) {
      trace.missed = true;
      this.ribbonToDecor(lens, dir, incident, 1, host);
    } else {
      const entry = o.clone().addScaledVector(d, tNear), N = PLANES[entryPlane]!.n;
      const entryW = entry.clone().applyMatrix4(world);
      this.airSegment(lens, entryW, incident, 1);
      // Reflet de la première face (blanc, Fresnel à 587,6 nm).
      const inD = new Vector3(), R = refract(d, N, 1 / n(587.6), inD) ?? 1;
      const reflected = d.clone().addScaledVector(N, -2 * d.dot(N)).transformDirection(world);
      this.ribbonToDecor(entryW, reflected, incident, R, host);
      const outs: (Vector3 | null)[] = [];
      for (const { nm, color } of spectrum) {
        const idx = n(nm);
        const inside = new Vector3();
        const r1 = refract(d, N, 1 / idx, inside);
        if (r1 === null) { outs.push(null); continue; }
        let energy = 1 - r1, p = entry.clone(), from = entryW.clone(), out: Vector3 | null = null, direct = true;
        for (let bounce = 0; bounce < 6 && energy > 1e-3; bounce++) {
          let t = Infinity, plane = -1;
          PLANES.forEach((q, j) => {
            const den = q.n.dot(inside);
            if (den <= 1e-9) return;
            const tt = (q.d - q.n.dot(p)) / den;
            if (tt > 1e-6 && tt < t) { t = tt; plane = j; }
          });
          if (plane < 0) break;
          p = p.clone().addScaledVector(inside, t);
          const pW = p.clone().applyMatrix4(world);
          this.inside.push(from, pW, pW, color, energy);
          from = pW;
          const Nq = PLANES[plane]!.n.clone().negate();   // tournée vers l'intérieur, opposée au rayon sortant
          const exitDir = new Vector3(), r2 = refract(inside, Nq, idx, exitDir);
          if (r2 === null) {
            const r = trace.totalReflection;
            trace.totalReflection = r ? [Math.min(r[0], nm), Math.max(r[1], nm)] : [nm, nm];
            inside.addScaledVector(PLANES[plane]!.n, -2 * inside.dot(PLANES[plane]!.n));
            direct = false;
            continue;
          }
          energy *= 1 - r2;
          out = exitDir.transformDirection(world);
          this.ribbonToDecor(pW, out, color, energy, host);
          break;
        }
        // Mesures : seulement les rayons sortis par la seconde face, sans réflexion totale.
        outs.push(direct ? out : null);
      }
      const reference = this.source === 'blanc' ? Math.round((587.6 - NM0) / (NM1 - NM0) * SAMPLES - 0.5) : this.source === 'raies' ? 1 : 0;
      const mid = outs[reference], first = outs[0], last = outs[outs.length - 1];
      if (mid) trace.deviation = (Math.acos(Math.min(1, Math.max(-1, mid.dot(dir)))) * 180) / Math.PI;
      if (outs.length > 1 && first && last && !trace.totalReflection) trace.spread = (Math.acos(Math.min(1, Math.max(-1, first.dot(last)))) * 180) / Math.PI;
    }
    this.outside.end(); this.inside.end(); this.spots.end();
    this.trace = trace;
    this.onTrace?.(trace);
  }

  private airSegment(from: Vector3, to: Vector3, color: Color, energy: number): void {
    if (this.source === 'laser') {
      const segment = this.laserSegments[this.outside.count]!;
      segment.origin.value.copy(from);
      segment.axis.value.subVectors(to, from);
      segment.length.value = segment.axis.value.length();
      segment.axis.value.normalize();
      segment.flux.value.copy(color).multiplyScalar(energy);
    }
    this.outside.push(from, to, to, color, energy);
  }

  /** Ruban de `from` le long de `dir` jusqu'au décor (tache à l'arrivée), ou sur 3 unités s'il ne rencontre rien. */
  private ribbonToDecor(from: Vector3, dir: Vector3, color: Color, energy: number, host: PrismBeamHost): void {
    this.ray.set(from, dir);
    this.ray.near = 1e-4; this.ray.far = 6;
    const hit = this.ray.intersectObjects(host.receivers(), true).find(h => {
      if (!(h.object as Mesh).isMesh) return false;
      for (let part: Object3D | null = h.object; part; part = part.parent) if (!part.visible) return false;
      return true;
    });
    const end = hit ? hit.point : from.clone().addScaledVector(dir, 3);
    this.airSegment(from, end, color, energy);
    if (!hit?.face) return;
    const normal = hit.face.normal.clone().transformDirection(hit.object.matrixWorld);
    if (normal.dot(dir) > 0) normal.negate();
    const cos = Math.max(0.08, -normal.dot(dir));
    // Grand axe : direction du faisceau projetée sur la surface, allongée de 1 / cos ; petit axe : perpendiculaire.
    const along = dir.clone().addScaledVector(normal, -dir.dot(normal));
    if (along.lengthSq() < 1e-8) along.set(1, 0, 0).addScaledVector(normal, -normal.x);
    along.normalize();
    const across = new Vector3().crossVectors(normal, along).normalize();
    const centre = hit.point.clone().addScaledVector(normal, 0.0015);
    // Éclairement de crête ∝ flux / aire de la tache = cos(incidence) ; albédo moyen du décor (0,5) / π.
    this.spots.push(centre, along.multiplyScalar(this.waist.value / cos), across.multiplyScalar(this.waist.value), color, energy * cos * 0.5 / Math.PI * 40);
  }

  /** Lampe : lentille en `lens`, corps dans l'axe du faisceau, tige verticale jusqu'au pied posé sur le décor. */
  private placeLamp(lens: Vector3, dir: Vector3): void {
    const { body, rod, foot } = this.parts;
    body.position.copy(lens);
    body.quaternion.setFromUnitVectors(new Vector3(1, 0, 0), dir);
    const pivot = lens.clone().addScaledVector(dir, -0.075);
    this.ray.set(new Vector3(pivot.x, pivot.y + 0.5, pivot.z), new Vector3(0, -1, 0));
    this.ray.near = 0; this.ray.far = 4;
    const floor = this.host ? this.ray.intersectObjects(this.host.receivers(), true).find(h => h.object.visible)?.point.y ?? 0 : 0;
    foot.position.set(pivot.x, floor + 0.006, pivot.z);
    const top = pivot.y - 0.031, bottom = floor + 0.012, h = Math.max(0.005, top - bottom);
    rod.scale.set(1, h, 1);
    rod.position.set(pivot.x, bottom + h / 2, pivot.z);
  }

  /** Puissance relative de la lampe (1 par défaut). */
  setPower(v: number): void {
    this.power.value = v;
    (this.parts.lens.material as MeshPhysicalNodeMaterial).emissiveIntensity = 4 * v;
  }

  dispose(): void {
    this.group.traverse(o => {
      const m = o as Mesh;
      if (!m.isMesh) return;
      m.geometry.dispose();
      (Array.isArray(m.material) ? m.material : [m.material]).forEach(x => x.dispose());
    });
    this.group.removeFromParent();
  }
}
