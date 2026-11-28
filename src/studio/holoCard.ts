// Carte holographique du Studio (63 × 88 mm) : feuille diffractante sous un vernis, d'après les cartes de holo.spot
// (Dmitry Kurash, licence MIT, https://github.com/dmitrykurash/holospot). Les six surfaces passent par le moteur de feuille
// du Studio (src/glass/foilOptics.ts, hologramme en volume par src/studio/objectFoil.ts) ; leurs réglages et ceux de la
// carte sont dans holoCardParams.ts. Tous les curseurs agissent sur des uniformes : seul un changement de surface
// recompile le matériau ; la forme (cambrure, coins, épaisseur) refait la géométrie.
import {
  BufferGeometry, CanvasTexture, Color, Float32BufferAttribute, Group, Mesh, MeshPhysicalMaterial,
  MeshPhysicalNodeMaterial, NearestFilter, RepeatWrapping, Uint32BufferAttribute, Vector2, Vector4, type Material, type Node, type Texture,
} from 'three/webgpu';
import {
  cos, dFdx, dFdy, exp, float, length, max, min, mix, mx_noise_vec3, normalize, normalViewGeometry,
  select, smoothstep, tangentGeometry, tangentView, texture, uniform, uv, vec2, vec3,
} from 'three/tsl';
import { FoilLightingModel, type FoilDirect } from '../glass/GlassLightingModel.js';
import { buildFoilOptics, foilElementCoverage, FOIL_STYLES, type FoilOpticsInputs, type FoilStyle } from '../glass/foilOptics.js';
import { bakeReliefNormal, getReliefCanvas, isImportedRelief, type ImportedRelief } from './holoCardRelief.js';
import { budgetTexture, gratingPhase, mirrorColor } from '../glass/foilBudget.js';
import { FINISHES } from '../glass/printFinish.js';
import { FOIL_MATERIAL_TAG } from './traceLabelMaps.js';
import type { MT, OpenPBR } from './pathtracer.js';
import { ObjectFoilMaterial } from './objectFoil.js';
import {
  BUMP_PARAMS, CARD_PARAMS, defaults, HOLO_SURFACES, SURFACE_PARAMS, type HoloSurface, type HoloValues,
} from './holoCardParams.js';

type U = Node<'float'>;
const WIDTH_MM = 63, HEIGHT_MM = 88;
const DEG = Math.PI / 180;

// ---------------------------------------------------------------- géométrie
interface Shape { bow: number; across: boolean; corner: number; thickness: number }
/** Hauteur de la cambrure (m) en un point de la carte (mm, centré). */
function bowAt(s: Shape, x: number, y: number): number {
  const t = s.across ? x / (WIDTH_MM / 2) : y / (HEIGHT_MM / 2);
  return s.bow * (1 - t * t) / 1000;
}
/** Projette un point de la grille sur le rectangle aux coins arrondis. */
function rounded(s: Shape, x: number, y: number): [number, number] {
  const hw = WIDTH_MM / 2 - s.corner, hh = HEIGHT_MM / 2 - s.corner;
  if (Math.abs(x) <= hw || Math.abs(y) <= hh) return [x, y];
  const cx = Math.sign(x) * hw, cy = Math.sign(y) * hh, dx = x - cx, dy = y - cy, d = Math.hypot(dx, dy);
  return d <= s.corner ? [x, y] : [cx + dx / d * s.corner, cy + dy / d * s.corner];
}
/** Mailles de la grille d'une face (0,5 mm). */
const NX = 126, NY = 176;
/** Contour de la grille (pas la même ligne deux fois) : la tranche reprend ces sommets, sans jour avec les faces. */
const OUTLINE: readonly (readonly [number, number])[] = [
  ...Array.from({ length: NX }, (_, i) => [i, 0] as const), ...Array.from({ length: NY }, (_, j) => [NX, j] as const),
  ...Array.from({ length: NX }, (_, i) => [NX - i, NY] as const), ...Array.from({ length: NY }, (_, j) => [0, NY - j] as const), [0, 0],
];
function grid(count: number, indices: number[]): BufferGeometry {
  const g = new BufferGeometry();
  for (const [name, size] of [['position', 3], ['normal', 3], ['tangent', 4], ['uv', 2]] as const) {
    g.setAttribute(name, new Float32BufferAttribute(new Float32Array(count * size), size));
  }
  g.setIndex(new Uint32BufferAttribute(indices, 1));
  return g;
}
/** Face avant (side 1) ou arrière (side −1) : grille de 0,5 mm, remplie par `shapeFace`. */
function face(side: 1 | -1): BufferGeometry {
  const idx: number[] = [];
  for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) {
    const a = j * (NX + 1) + i, b = a + 1, c = a + NX + 1, d = c + 1;
    if (side === 1) idx.push(a, b, d, a, d, c); else idx.push(a, d, b, a, c, d);
  }
  return grid((NX + 1) * (NY + 1), idx);
}
/** Place les sommets d'une face ; normale et tangente exactes de la parabole. Topologie et tampons gardés. */
function shapeFace(g: BufferGeometry, s: Shape, side: 1 | -1): void {
  const P = g.attributes.position!.array, N = g.attributes.normal!.array, T = g.attributes.tangent!.array, U = g.attributes.uv!.array;
  const half = (s.across ? WIDTH_MM : HEIGHT_MM) / 2;
  let k = 0;
  for (let j = 0; j <= NY; j++) for (let i = 0; i <= NX; i++, k++) {
    const [x, y] = rounded(s, (i / NX - 0.5) * WIDTH_MM, (j / NY - 0.5) * HEIGHT_MM);
    P[k * 3] = x / 1000; P[k * 3 + 1] = y / 1000; P[k * 3 + 2] = bowAt(s, x, y) + side * s.thickness / 2000;
    U[k * 2] = side === 1 ? x / WIDTH_MM + 0.5 : 0.5 - x / WIDTH_MM; U[k * 2 + 1] = y / HEIGHT_MM + 0.5;
    const slope = -2 * s.bow * (s.across ? x : y) / (half * half), n = side / Math.hypot(1, slope);
    N[k * 3] = s.across ? -slope * n : 0; N[k * 3 + 1] = s.across ? 0 : -slope * n; N[k * 3 + 2] = n;
    const t = side / (s.across ? Math.hypot(1, slope) : 1);
    T[k * 4] = t; T[k * 4 + 1] = 0; T[k * 4 + 2] = s.across ? slope * t : 0; T[k * 4 + 3] = 1;
  }
  touch(g);
}
/** Tranche : bande le long du contour des faces. */
function rim(): BufferGeometry {
  const idx: number[] = [];
  for (let k = 1; k < OUTLINE.length; k++) { const a = 2 * k - 2; idx.push(a, a + 1, a + 2, a + 2, a + 1, a + 3); }
  return grid(OUTLINE.length * 2, idx);
}
function shapeRim(g: BufferGeometry, s: Shape): void {
  const P = g.attributes.position!.array, U = g.attributes.uv!.array, half = s.thickness / 2000;
  OUTLINE.forEach(([i, j], k) => {
    const [x, y] = rounded(s, (i / NX - 0.5) * WIDTH_MM, (j / NY - 0.5) * HEIGHT_MM), z = bowAt(s, x, y);
    P.set([x / 1000, y / 1000, z + half, x / 1000, y / 1000, z - half], k * 6);
    U.set([k / (OUTLINE.length - 1), 1, k / (OUTLINE.length - 1), 0], k * 4);
  });
  g.computeVertexNormals();
  g.computeTangents();
  touch(g);
}
function touch(g: BufferGeometry): void {
  for (const name of ['position', 'normal', 'tangent', 'uv']) g.attributes[name]!.needsUpdate = true;
  g.computeBoundingBox(); g.computeBoundingSphere();
}

// ---------------------------------------------------------------- uniformes partagés par les matériaux successifs
class CardUniforms {
  readonly pitch = uniform(1000); readonly orient = uniform(0); readonly fan = uniform(0.15); readonly tilt = uniform(0.1);
  readonly coverage = uniform(1); readonly pitchSet = uniform(new Vector2(1, 1)); readonly swirl = uniform(15);
  readonly hand = uniform(1); readonly bands = uniform(24); readonly contrast = uniform(0.2); readonly shape = uniform(0);
  readonly seed = uniform(new Vector2()); readonly phase = uniform(0.857);
  readonly mirrorTint = uniform(new Color(1, 1, 1)); readonly tint = uniform(new Vector4(0, 505, 35, 0.06));
  readonly rough = uniform(0.007); readonly grooveSpread = uniform(0); readonly pitchSpread = uniform(0.005);
  readonly feature = uniform(1); readonly pattern = uniform(1); readonly centre = uniform(new Vector2());
  readonly coatRough = uniform(0.1); readonly metalRough = uniform(0.08); readonly waviness = uniform(0);
  readonly peel = uniform(0); readonly baseColor = uniform(new Color('#0c0a24')); readonly metal = uniform(new Color(0.5, 0.49, 0.47));
  readonly bumpStrength = uniform(0.31); readonly bumpTiling = uniform(2.5); readonly bumpFoil = uniform(1); readonly bumpSign = uniform(-1);
  readonly bumpSize = uniform(new Vector2(512, 512));
  readonly embossMode = uniform(1); readonly embossPitch = uniform(0.26); readonly embossHeight = uniform(0.0005);
  readonly embossFoil = uniform(0); readonly border = uniform(0); readonly borderColor = uniform(new Color('#ece9e2'));
  readonly wear = uniform(0); readonly backColor = uniform(new Color('#22304a'));
  readonly noiseSeed = uniform(0);
  readonly resolve = uniform(1); readonly stars = uniform(new Vector2(3, 0.03));
}

function cardNormals(u: CardUniforms, bump: ReturnType<typeof texture>) {
  const tc = uv(), mm = tc.mul(vec2(WIDTH_MM, HEIGHT_MM));
  const pixelMM = max(length(dFdx(mm)), length(dFdy(mm)));
  // Pentes (rad) dans le repère tangent : ondulation du film, relief de la carte choisie, gaufrage du vernis.
  const noise = (scaleMM: number, offset: number) => mx_noise_vec3(vec3(mm.div(scaleMM), u.noiseSeed.add(offset))).xy;
  const waviness = noise(24, 0).mul(u.waviness);
  const peel = noise(1.6, 7).mul(u.peel);
  const coord = mm.div(WIDTH_MM).mul(u.bumpTiling).mul(vec2(1, u.bumpSize.x.div(u.bumpSize.y)));
  const h = (dx: number, dy: number) => (bump.sample(coord.add(vec2(dx, dy).div(u.bumpSize))) as unknown as Node<'vec4'>).r;
  const toMM = u.bumpTiling.div(WIDTH_MM);
  // 10 µm de relief pour une tuile pleine échelle à l'intensité 1 ; s'efface quand un texel tombe sous le pixel.
  const fade = smoothstep(float(0.5), float(2), pixelMM.mul(toMM).mul(u.bumpSize.x)).oneMinus();
  const bumpSlope = vec2(h(1, 0).sub(h(-1, 0)), h(0, 1).sub(h(0, -1))).mul(u.bumpSize.x.mul(0.5)).mul(toMM)
    .mul(u.bumpStrength.mul(0.01).mul(u.bumpSign).mul(fade.mul(0.7).add(0.3)));
  const k = u.embossPitch.reciprocal().mul(2 * Math.PI);
  const embossAmp = u.embossHeight.mul(k).mul(exp(pixelMM.mul(k).pow(2).mul(-0.5)));
  const lines = vec2(cos(mm.x.mul(k)), 0);
  const diag = (sx: number) => cos(mm.x.mul(sx).add(mm.y).mul(k).mul(Math.SQRT1_2)).mul(Math.SQRT1_2);
  const hatch = vec2(diag(1).add(diag(-1).negate()), diag(1).add(diag(-1)));
  const emboss = select(u.embossMode.lessThan(0.5), vec2(0), select(u.embossMode.lessThan(1.5), lines, hatch)).mul(embossAmp);
  const foilSlope = waviness.add(bumpSlope.mul(u.bumpFoil)).add(emboss.mul(u.embossFoil));
  const coatSlope = waviness.add(peel).add(bumpSlope).add(emboss);
  const T = tangentView as unknown as Node<'vec3'>;
  const B = normalize(normalViewGeometry.cross(T)).mul(tangentGeometry.w);
  const tilted = (s: Node<'vec2'>) => normalize(normalViewGeometry.sub(T.mul(s.x)).sub(B.mul(s.y)));
  const foilNormal = tilted(foilSlope).toVar();
  return { foilNormal, coatNormal: tilted(coatSlope) };
}

/** Matériau du recto : métal sous la feuille, relief, vernis, cadre imprimé et usure ; diffraction dans l'éclairage direct. */
class HoloCardMaterial extends MeshPhysicalNodeMaterial {
  private readonly foilDirect: FoilDirect;
  constructor(style: FoilStyle, u: CardUniforms, bump: ReturnType<typeof texture>) {
    super({ metalness: 1, roughness: 0.1, clearcoat: 1, clearcoatRoughness: 0.1 });
    this.name = 'Feuille holographique';
    const tc = uv(), mm = tc.mul(vec2(WIDTH_MM, HEIGHT_MM));
    const { foilNormal, coatNormal } = cardNormals(u, bump);
    this.normalNode = foilNormal;
    this.clearcoatNormalNode = coatNormal;
    this.clearcoatRoughnessNode = u.coatRough;
    // Cadre imprimé (3 mm) et usure : le blanc du carton revient le long du bord, irrégulièrement.
    const edge = min(min(mm.x, mm.y), min(float(WIDTH_MM).sub(mm.x), float(HEIGHT_MM).sub(mm.y)));
    const ink = u.border.mul(smoothstep(3.1, 2.9, edge));
    const ragged = mx_noise_vec3(vec3(mm.mul(0.9), u.noiseSeed.add(3))).x.mul(0.6);
    const wornEdge = smoothstep(u.wear.mul(1.6), u.wear.mul(1.6).sub(0.25), edge.add(ragged)) as unknown as U;
    const worn = wornEdge.mul(select(u.wear.greaterThan(0.001), float(1), float(0)));
    const inputs: FoilOpticsInputs = {
      uv: tc, patternUV: tc.sub(u.centre.mul(0.5)), sizeM: vec2(WIDTH_MM / 1000, HEIGHT_MM / 1000), normalView: foilNormal,
      style: float(FOIL_STYLES.indexOf(style)), pitchNm: u.pitch, orientationRad: u.orient, featureSizeMM: u.feature,
      strength: float(1), styles: [style], prismPattern: style === 'prism' ? u.pattern : undefined,
      params: {
        fan: u.fan, tilt: u.tilt, coverage: u.coverage, pitchSet: u.pitchSet, swirl: u.swirl, hand: u.hand, bands: u.bands,
        contrast: u.contrast, shape: u.shape, seed: u.seed, phase: u.phase, mirrorTint: u.mirrorTint as unknown as Node<'vec3'>,
        tint: u.tint, roughness: u.rough, grooveSpread: u.grooveSpread, pitchSpread: u.pitchSpread,
        resolve: u.resolve, stars: style === 'nebula' ? u.stars : undefined,
      },
    };
    // Paillettes dans un liant sombre : le métal n'occupe que la surface des paillettes.
    const flakes = style === 'nebula' ? foilElementCoverage(style, inputs) : float(1);
    const foil = flakes.mul(ink.oneMinus()).mul(worn.oneMinus()).toVar();
    const binder = select(float(style === 'nebula' ? 1 : 0).greaterThan(0.5), u.baseColor, u.metal);
    const paper = vec3(0.86, 0.85, 0.82);
    this.colorNode = mix(mix(binder, u.borderColor, ink), paper, worn).mul(foil.oneMinus()).add((u.metal as unknown as Node<'vec3'>).mul(u.mirrorTint as unknown as Node<'vec3'>).mul(foil));
    this.metalnessNode = foil;
    this.roughnessNode = mix(float(0.42), u.metalRough, foil);
    // La couverture des paillettes est déjà comptée dans la réponse optique : seuls le cadre et l'usure masquent.
    const cover = ink.oneMinus().mul(worn.oneMinus());
    this.foilDirect = (direction, radiance, radius) => buildFoilOptics(inputs, direction, radiance, radius).mul(cover);
  }
  override setupLightingModel(): FoilLightingModel {
    return new FoilLightingModel(true, false, false, false, this.foilDirect);
  }
}

// ---------------------------------------------------------------- la carte
export interface HoloCardState { importedRelief?: ImportedRelief; surface: HoloSurface; surfaces: Partial<Record<HoloSurface, HoloValues>>; bump: HoloValues; card: HoloValues }

export function defaultCardState(): HoloCardState {
  return { surface: 'prism', surfaces: {}, bump: defaults(BUMP_PARAMS), card: defaults(CARD_PARAMS) };
}

export class HoloCard {
  readonly group = new Group();
  readonly front: Mesh;
  readonly back: Mesh;
  readonly edge: Mesh;
  private readonly u = new CardUniforms();
  private readonly bumpNode;
  private heightTexture: CanvasTexture;
  private baked?: { source: HTMLCanvasElement; amplitude: number; texture: CanvasTexture };
  private readonly backMaterial = new MeshPhysicalNodeMaterial({ roughness: 0.5, clearcoat: 0.35, clearcoatRoughness: 0.3 });
  private readonly edgeMaterial = new MeshPhysicalMaterial({ color: '#f1efe8', roughness: 0.8 });
  private frontMaterial: Material;
  private shapeKey = '';
  private reshape = 0;
  private traced?: { key: string; style: CanvasTexture; budget: CanvasTexture };
  /** Géométrie refaite (ombres, lanceurs de rayons). */
  onReshape?: () => void;
  state: HoloCardState;

  constructor(state: HoloCardState = defaultCardState()) {
    this.state = state;
    this.heightTexture = new CanvasTexture(getReliefCanvas('none'));
    this.heightTexture.wrapS = this.heightTexture.wrapT = RepeatWrapping;
    this.bumpNode = texture(this.heightTexture);
    this.backMaterial.name = 'Verso';
    this.backMaterial.colorNode = this.u.backColor;
    this.edgeMaterial.name = 'Tranche';
    this.front = new Mesh(face(1), this.edgeMaterial);
    this.front.name = 'Recto · feuille holographique';
    this.back = new Mesh(face(-1), this.backMaterial);
    this.back.name = 'Verso';
    this.edge = new Mesh(rim(), this.edgeMaterial);
    this.rebuildShape();
    this.edge.name = 'Tranche';
    this.group.add(this.front, this.back, this.edge);
    this.frontMaterial = this.buildFront();
    this.frontMaterial.userData.holoRelief = () => this.traceRelief();
    if (this.frontMaterial instanceof HoloCardMaterial) this.frontMaterial.userData.traceFoil = this.traceFoil.bind(this);
    this.front.material = this.frontMaterial;
    this.sync();
  }

  get values(): HoloValues {
    return (this.state.surfaces[this.state.surface] ??= defaults(SURFACE_PARAMS[this.state.surface]));
  }

  private shape(): Shape {
    const c = this.state.card;
    return { bow: Number(c.bow), across: c.bowAxis !== 'along', corner: Number(c.corner), thickness: Number(c.thickness) };
  }

  private buildFront(): Material {
    const s = this.state.surface;
    if (s === 'volume') {
      const v = this.values;
      const variant = (v.subject === 'compass' ? 2 : 0) + (v.type === 'rainbow' ? 1 : 0);
      return new ObjectFoilMaterial({ finish: 'volume', variant, angle: 0, scale: Number(v.size) / 44 },
        WIDTH_MM / 1000, HEIGHT_MM / 1000, this.edgeMaterial, cardNormals(this.u, this.bumpNode));
    }
    return new HoloCardMaterial(s === 'prism' ? 'prism' : s, this.u, this.bumpNode);
  }

  /** Change de surface (recompilation) ; les réglages de chaque surface sont gardés. */
  setSurface(surface: HoloSurface): void {
    if (surface === this.state.surface) return;
    this.state.surface = surface;
    this.rebuildFront();
  }

  private rebuildFront(): void {
    const old = this.frontMaterial;
    this.frontMaterial = this.buildFront();
    this.frontMaterial.userData.holoRelief = () => this.traceRelief();
    if (this.frontMaterial instanceof HoloCardMaterial) this.frontMaterial.userData.traceFoil = this.traceFoil.bind(this);
    this.front.material = this.frontMaterial;
    old.dispose();
    this.sync();
  }

  /** Réglage `id` de la surface, du relief ou de la carte. */
  set(scope: 'surface' | 'bump' | 'card', id: string, value: number | string | boolean): void {
    const target = scope === 'surface' ? this.values : scope === 'bump' ? this.state.bump : this.state.card;
    target[id] = value;
    if (scope === 'surface' && this.state.surface === 'volume') { this.rebuildFront(); return; }
    this.sync();
  }

  setImportedRelief(imported: ImportedRelief): void {
    if (!isImportedRelief(imported)) throw new Error('Carte de relief invalide.');
    this.state.importedRelief = imported;
    this.set('bump', 'map', 'custom');
  }

  private traceRelief() {
    const u = this.u;
    if (!u.bumpStrength.value) return null;
    const source = this.heightTexture.image as HTMLCanvasElement;
    const amplitude = u.bumpStrength.value * u.bumpSign.value * 0.01 * u.bumpTiling.value / WIDTH_MM;
    if (this.baked?.source !== source || this.baked.amplitude !== amplitude) {
      const image = bakeReliefNormal(source, amplitude);
      let normal = this.baked?.texture;
      if (normal && normal.image.width === image.width && normal.image.height === image.height) {
        normal.image = image;
        normal.needsUpdate = true;
      } else {
        normal?.dispose();
        normal = new CanvasTexture(image);
        normal.wrapS = normal.wrapT = RepeatWrapping;
      }
      this.baked = { source, amplitude, texture: normal };
    }
    const repeat: [number, number] = [u.bumpTiling.value, u.bumpTiling.value * HEIGHT_MM / WIDTH_MM * source.width / source.height];
    return { normal: this.baked.texture, repeat, foil: !!u.bumpFoil.value };
  }

  resetSurface(): void {
    this.state.surfaces[this.state.surface] = defaults(SURFACE_PARAMS[this.state.surface]);
    if (this.state.surface === 'volume') this.rebuildFront(); else this.sync();
  }

  /** Traduit les réglages en uniformes (unités du moteur de feuille) et refait la géométrie si la forme a changé. */
  private sync(): void {
    const u = this.u, v = this.values, s = this.state.surface, n = (id: string, d = 0) => Number(v[id] ?? d);
    if (s !== 'volume') {
      const pitch = s === 'shatter' ? n('pitchA') : s === 'nebula' ? n('pitchMin') : n('pitch');
      u.pitch.value = pitch;
      // Angle des sillons → direction de dispersion (perpendiculaire aux sillons).
      u.orient.value = (n('grooveAngle', 120) + 90) * DEG;
      // Étalement le long des sillons : 7° de holo.spot ≈ 0,15 de la feuille de référence (|L+V| projeté).
      u.fan.value = n('fan', 7) * DEG * 1.23;
      u.tilt.value = 2 * n('tilt') * DEG;
      u.coverage.value = s === 'nebula' ? Math.sqrt(n('coverage') / 0.65) : s === 'sparkle' ? Math.sqrt(n('coverage') / 0.4) : n('coverage', 1);
      u.pitchSet.value.set(s === 'shatter' ? n('pitchB') / pitch : n('pitchMax', pitch) / pitch, s === 'shatter' ? n('pitchC') / pitch : 1);
      u.swirl.value = n('swirl', 15);
      u.hand.value = v.handedness === 'cw' ? -1 : 1;
      u.bands.value = n('bands', 24);
      u.contrast.value = n('contrast', 0.45) * 0.44;
      u.shape.value = v.shape === 'square' ? 1 : v.shape === 'round' ? 2 : 0;
      const seed = n('seed', 1);
      u.seed.value.set(seed * 1.37, seed * 0.71);
      u.noiseSeed.value = seed * 0.173;
      u.phase.value = gratingPhase(n('depth', 50), n('nc', 1.5));
      const mode = v.tint === 'longpass' ? 1 : v.tint === 'shortpass' ? 2 : 0;
      u.tint.value.set(mode, n('tintEdge', 505), n('tintWidth', 35), n('tintFloor', 0.06));
      u.mirrorTint.value.copy(mirrorColor(u.phase.value, { mode, edge: n('tintEdge', 505), width: n('tintWidth', 35), floor: n('tintFloor', 0.06) }));
      const roughRad = n('roughness', 0.2) * DEG;
      u.rough.value = 2 * roughRad;
      u.metalRough.value = Math.max(0.05, Math.sqrt(2 * roughRad));
      u.grooveSpread.value = (s === 'sparkle' ? n('orientJitter') : n('sigTheta')) * DEG;
      u.pitchSpread.value = (s === 'sparkle' ? n('pitchJitter') : n('sigPitch')) / 100;
      // Paillettes : chaque éclat reste distinct jusqu'à quatre fois plus petit que le pixel (scintillement de holo.spot).
      u.resolve.value = s === 'nebula' || s === 'sparkle' ? 4 : 1;
      u.stars.value.set(n('starSize', 600) / Math.max(1, n('size', 200)), n('starDensity', 3) / 100);
      u.feature.value = s === 'shatter' ? n('size', 2.5) : s === 'nebula' || s === 'sparkle' ? n('size') / 1000 : 1;
      u.pattern.value = v.pattern === 'concentric' ? 1 : v.pattern === 'radial' ? 2 : 0;
      u.centre.value.set(n('centreX'), n('centreY'));
      u.coatRough.value = Math.sqrt(n('coatAlpha', 0.04));
      u.waviness.value = n('waviness') * DEG;
      // Peau d'orange : amplitude (µm) sur des ondulations de quelques millimètres.
      u.peel.value = 2 * Math.PI * n('orangePeel') / 1000 / 1.6;
      if (typeof v.baseColor === 'string') u.baseColor.value.set(v.baseColor);
      (this.frontMaterial as HoloCardMaterial).clearcoatRoughness = u.coatRough.value;
    } else {
      u.waviness.value = 0;
      u.peel.value = 0;
    }
    const b = this.state.bump;
    const kind = String(b.map);
    const canvas = getReliefCanvas(kind, this.state.importedRelief);
    if (this.heightTexture.image !== canvas) {
      const previous = this.heightTexture;
      this.heightTexture = new CanvasTexture(canvas);
      this.heightTexture.wrapS = this.heightTexture.wrapT = RepeatWrapping;
      this.bumpNode.value = this.heightTexture;
      u.bumpSize.value.set(canvas.width, canvas.height);
      previous.dispose();
    }
    u.bumpStrength.value = kind === 'none' ? 0 : Number(b.strength);
    u.bumpTiling.value = Number(b.tiling);
    u.bumpFoil.value = b.layer === 'foil' ? 1 : 0;
    u.bumpSign.value = b.invert ? -1 : 1;
    const c = this.state.card;
    u.embossMode.value = c.emboss === 'lines' ? 1 : c.emboss === 'crosshatch' ? 2 : 0;
    u.embossPitch.value = Number(c.embossPitch);
    u.embossHeight.value = Number(c.embossHeight) / 1000;
    u.embossFoil.value = c.embossLayer === 'foil' ? 1 : 0;
    u.border.value = c.border === 'ink' ? 1 : 0;
    u.borderColor.value.set(String(c.borderColor));
    u.backColor.value.set(String(c.backColor));
    u.wear.value = Number(c.wear);
    const silver = !!c.edgeSilver;
    this.edgeMaterial.color.set(silver ? '#c9ccd1' : '#f1efe8');
    this.edgeMaterial.metalness = silver ? 1 : 0;
    this.edgeMaterial.roughness = silver ? 0.25 : 0.8;
    const shape = this.shape(), key = JSON.stringify(shape);
    if (key !== this.shapeKey) {
      const first = !this.shapeKey;
      this.shapeKey = key;
      // Un curseur envoie plusieurs crans par image : les 45 000 sommets ne sont replacés qu'une fois.
      if (!first && !this.reshape) this.reshape = requestAnimationFrame(() => { this.reshape = 0; this.rebuildShape(); });
    }
  }

  private rebuildShape(): void {
    const shape = this.shape();
    shapeFace(this.front.geometry, shape, 1);
    shapeFace(this.back.geometry, shape, -1);
    shapeRim(this.edge.geometry, shape);
    this.onReshape?.();
  }

  /**
   * Feuille des lanceurs de rayons, dont le noyau lit les mêmes réglages physiques que le shader temps réel (foilBudget.ts).
   * Deux petites textures : style et orientation, puis le budget.
   */
  private traceFoil(m: OpenPBR, texOf: (source: Texture, srgb: boolean) => InstanceType<MT['Texture']>): void {
    const u = this.u, s = this.state.surface;
    const finish = FINISHES.indexOf(s === 'prism' ? 'holo' : s as 'shatter' | 'nebula' | 'sparkle' | 'vortex');
    const code = finish * 16 + 8 + (s === 'prism' ? u.pattern.value : 0);
    const angle = Math.round((u.orient.value % (2 * Math.PI)) / (2 * Math.PI) * 256) & 255;
    const tint = u.tint.value as Vector4;
    const values = {
      phase: u.phase.value, fan: u.fan.value, rough: u.rough.value, pitch: u.pitch.value,
      tintMode: tint.x, tintEdge: tint.y, tintWidth: tint.z, tintFloor: tint.w,
      coverage: u.coverage.value, feature: u.feature.value, pitchSpread: u.pitchSpread.value, grooveSpread: u.grooveSpread.value,
      centreX: 0.5 + u.centre.value.x * 0.5, centreY: 0.5 + u.centre.value.y * 0.5, tilt: u.tilt.value, pitchSetX: u.pitchSet.value.x,
      pitchSetY: u.pitchSet.value.y, swirl: u.swirl.value, hand: u.hand.value, bands: u.bands.value,
      contrast: u.contrast.value, shape: u.shape.value, seedX: u.seed.value.x, seedY: u.seed.value.y,
    };
    const key = JSON.stringify([code, angle, values]);
    if (this.traced?.key !== key) {
      const canvas = (this.traced?.style.image as HTMLCanvasElement | undefined) ?? document.createElement('canvas');
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext('2d')!;
      ctx.fillStyle = `rgb(${code},${angle},128)`; ctx.fillRect(0, 0, 1, 1);
      const style = this.traced?.style ?? new CanvasTexture(canvas);
      style.minFilter = style.magFilter = NearestFilter; style.generateMipmaps = false; style.needsUpdate = true;
      this.traced = { key, style, budget: budgetTexture(values, this.traced?.budget) };
    }
    const metal = (u.metal.value as Color).clone().multiply(u.mirrorTint.value as Color);
    // Paillettes : le métal n'occupe que leur part de la surface, le reste est le liant (moyenne, sans motif ici).
    const share = s === 'nebula' ? Math.min(1, 0.30 * u.coverage.value ** 2) : 1;
    metal.lerpColors(u.baseColor.value as Color, metal, share);
    m.baseColor = [metal.r, metal.g, metal.b];
    m.baseMetalness = share;
    m.specularRoughness = u.metalRough.value;
    const w = WIDTH_MM / 1000, h = HEIGHT_MM / 1000;
    m.specularColor = [w / (1 + w), h / (1 + h), FOIL_MATERIAL_TAG];
    m.specularColorMap = texOf(this.traced.style, false);
    m.specularWeightMap = texOf(this.traced.budget, false);
  }

  /** Surfaces proposées (pour le volet). */
  static readonly surfaces = HOLO_SURFACES;

  dispose(): void {
    cancelAnimationFrame(this.reshape);
    this.traced?.style.dispose(); this.traced?.budget.dispose();
    this.frontMaterial.dispose(); this.backMaterial.dispose(); this.edgeMaterial.dispose();
    this.baked?.texture.dispose();
    this.heightTexture.dispose();
    for (const mesh of [this.front, this.back, this.edge]) mesh.geometry.dispose();
  }
}
