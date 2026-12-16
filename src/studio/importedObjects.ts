import {
  Box3, BufferGeometry, CircleGeometry, CylinderGeometry, Float32BufferAttribute, Group, Mesh, Uint32BufferAttribute,
  MeshPhysicalMaterial, Shape, ShapeGeometry, Vector2, Vector3, type Material, type Object3D, type Texture,
} from 'three/webgpu';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { readStaticGLB } from './readStaticGLB.js';
import { ObjectFoilMaterial, type ObjectFoilLook } from './objectFoil.js';
import { prismaticFlacon } from './prismaticFlacon.js';
import { bookplateStamp } from './foilStamp.js';
import { applyEnvironment, preparePhysicalMaterials, variantsOf, type GltfVariants } from './gltfPhysical.js';
import { materialBoard } from './materialBoard.js';
import { HoloCard } from './holoCard.js';
import { loadCardState } from './holoCardControls.js';

import type { PartRelief } from './partRelief.js';
import { applyPartRelief, copyPartMaterial } from './partReliefMaterial.js';
import type { MaterialXDocument } from './materialxImport.js';
import { MaterialXTrace, linkTrace, traceOf, type EngineReport } from './materialxTrace.js';

/** Matière d'un document MaterialX posée sur une pièce à la place de celle du modèle. */
export interface PartMaterialX { doc: MaterialXDocument; name: string }

/** État modifiable d'une pièce : matière de fond (MaterialX), finition par-dessus, relief. */
export interface PartState { look: ObjectFoilLook | null; relief: PartRelief | null; materialX: PartMaterialX | null }
/**
 * État complet d'un objet importé (historique, réouverture). Les valeurs sont gardées par référence : chaque
 * modification crée de nouveaux objets, donc la comparaison par identité suffit.
 */
export interface ObjectState { variant: number; sizeMM: number; parts: PartState[] }

interface Part {
  mesh: Mesh;
  slot: number;
  original: Material;
  name: string;
  foil: ObjectFoilMaterial | null;
  relief: PartRelief | null;
  reliefNormal: Texture | null;
  edited: Material | null;
  domain: Vector2;
  materialX: PartMaterialX | null;
}

/** Generate UVs for unwrapped models by projecting each triangle on its dominant plane. */
function boxUV(geometry: BufferGeometry): BufferGeometry {
  const g = geometry.index ? geometry.toNonIndexed() : geometry.clone();
  g.computeBoundingBox();
  const min = g.boundingBox!.min, size = g.boundingBox!.getSize(new Vector3());
  const p = g.getAttribute('position');
  const a = new Vector3(), b = new Vector3(), n = new Vector3();
  const values = new Float32Array(p.count * 2);
  for (let i = 0; i < p.count; i += 3) {
    a.fromBufferAttribute(p, i);
    b.fromBufferAttribute(p, i + 1).sub(a);
    n.fromBufferAttribute(p, i + 2).sub(a).cross(b);
    const nx = Math.abs(n.x), ny = Math.abs(n.y), nz = Math.abs(n.z);
    const uAxis = nx > ny && nx > nz ? 2 : 0;
    const vAxis = ny >= nx && ny >= nz ? 2 : 1;
    for (let corner = i; corner < i + 3; corner++) {
      a.fromBufferAttribute(p, corner).sub(min);
      values[corner * 2] = a.getComponent(uAxis) / Math.max(1e-8, size.getComponent(uAxis));
      values[corner * 2 + 1] = a.getComponent(vAxis) / Math.max(1e-8, size.getComponent(vAxis));
    }
  }
  g.setAttribute('uv', new Float32BufferAttribute(values, 2));
  return g;
}

/** UV-area weighted surface lengths. Isolated degenerate triangles have zero weight. */
function uvDomain(mesh: Mesh, slot?: number): Vector2 {
  const geom = mesh.geometry, p = geom.getAttribute('position'), uv = geom.getAttribute('uv'), idx = geom.index;
  const a = new Vector3(), b = new Vector3(), c = new Vector3(), d = new Vector3(), result = new Vector2();
  let area = 0;
  const count = idx?.count ?? p.count;
  const ranges = slot === undefined ? [{ start: 0, count }] : geom.groups.filter(group => group.materialIndex === slot);
  for (const range of ranges) for (let i = range.start; i + 2 < Math.min(count, range.start + range.count); i += 3) {
    const x = idx ? idx.getX(i) : i, y = idx ? idx.getX(i + 1) : i + 1, z = idx ? idx.getX(i + 2) : i + 2;
    const u1 = uv.getX(y) - uv.getX(x), u2 = uv.getX(z) - uv.getX(x);
    const v1 = uv.getY(y) - uv.getY(x), v2 = uv.getY(z) - uv.getY(x);
    const uvArea = Math.abs(u1 * v2 - u2 * v1);
    if (!(uvArea > 1e-11)) continue;
    a.fromBufferAttribute(p, x).applyMatrix4(mesh.matrixWorld);
    b.fromBufferAttribute(p, y).applyMatrix4(mesh.matrixWorld).sub(a);
    c.fromBufferAttribute(p, z).applyMatrix4(mesh.matrixWorld).sub(a);
    result.x += d.copy(b).multiplyScalar(v2).addScaledVector(c, -v1).length();
    result.y += d.copy(c).multiplyScalar(u1).addScaledVector(b, -u2).length();
    area += uvArea;
  }
  return area ? result.divideScalar(area) : result;
}

function prepareMesh(mesh: Mesh): Vector2 {
  let geo = mesh.geometry;
  let domain = geo.getAttribute('uv') ? uvDomain(mesh) : new Vector2();
  if (!(domain.x > 0 && domain.y > 0)) {
    geo = boxUV(geo);
    mesh.geometry = geo;
    domain = uvDomain(mesh);
  }
  if (!geo.getAttribute('normal')) geo.computeVertexNormals();
  if (!geo.getAttribute('tangent')) {
    // computeTangents requires an index. Sequential indices preserve groups and
    // keep generated UV seams split.
    if (!geo.index) {
      const count = geo.getAttribute('position').count;
      const sequential = new Uint32Array(count);
      for (let i = 0; i < count; i++) sequential[i] = i;
      geo.setIndex(new Uint32BufferAttribute(sequential, 1));
    }
    geo.computeTangents();
  }
  mesh.castShadow = mesh.receiveShadow = true;
  return domain;
}

function release(root: Object3D, otherGeometries: Iterable<BufferGeometry> = [], originalMaterials: Iterable<Material> = []): void {
  const geometries = new Set(otherGeometries), materials = new Set(originalMaterials), textures = new Set<Texture>();
  root.traverse(o => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    geometries.add(mesh.geometry);
    for (const mat of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) materials.add(mat);
  });
  for (const mat of materials) {
    if (!(mat instanceof ObjectFoilMaterial)) {
      for (const value of Object.values(mat)) if (value?.isTexture) textures.add(value);
    }
    mat.dispose();
  }
  for (const tex of textures) tex.dispose();
  for (const geo of geometries) geo.dispose();
}

export class ImportedObject {
  readonly group = new Group();
  readonly parts: Part[] = [];
  readonly maxDimension: number;
  readonly displayHeight: number;
  private readonly originalGeometries = new Set<BufferGeometry>();
  sizeMM: number;
  /** Carte holographique : ses matériaux et son volet propres remplacent les finitions par pièce. */
  holo: HoloCard | null = null;
  private environment: Texture | null = null;
  private shown: (material: Material) => Material = material => material;
  /** Variantes de matières du fichier ; `variant` −1 : matières par défaut. */
  private readonly variants: GltfVariants | null;
  private readonly defaults = new Map<Part, Material>();
  variant = -1;
  /**
   * Documents MaterialX chargés pour cet objet. Gardés jusqu'à sa fermeture, même sans pièce qui s'en serve : une entrée
   * d'historique (Annuler) ou la liste du volet peut encore y revenir.
   */
  private readonly materialXDocs = new Set<MaterialXDocument>();
  /** Copies par pièce des matières MaterialX (voir base). */
  private readonly materialXCopies = new Map<Part, Map<Material, Material>>();

  constructor(readonly name: string, model: Object3D, socle: number) {
    this.group.name = name;
    const box = new Box3().setFromObject(model);
    const size = box.getSize(new Vector3()), center = box.getCenter(new Vector3());
    this.maxDimension = Math.max(size.x, size.y, size.z);
    if (!(this.maxDimension > 1e-8 && Number.isFinite(this.maxDimension))) throw new Error('Le modèle est vide.');
    this.sizeMM = this.maxDimension > 3 ? 200 : Math.max(10, Math.round(this.maxDimension * 1000));
    model.traverse(o => {
      const mesh = o as Mesh;
      if (!mesh.isMesh) return;
      if (mesh.type === 'SkinnedMesh' || mesh.type === 'InstancedMesh' || mesh.morphTargetInfluences?.length)
        throw new Error('Choisissez un GLB statique sans squelette, instances GPU ni morph targets.');
      const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      this.originalGeometries.add(mesh.geometry);
      const domain = prepareMesh(mesh);
      for (let slot = 0; slot < mats.length; slot++) {
        const mat = mats[slot]!;
        const localDomain = mats.length > 1 ? uvDomain(mesh, slot) : domain;
        this.parts.push({ mesh, slot, original: mat, foil: null, relief: null, reliefNormal: null, edited: null, materialX: null,
          domain: localDomain.x > 0 && localDomain.y > 0 ? localDomain : domain,
          name: [mesh.name || `Maillage ${this.parts.length + 1}`, mats.length > 1 ? mat.name || `Matière ${slot + 1}` : ''].filter(Boolean).join(' · ') });
      }
    });
    if (!this.parts.length) throw new Error('Ce fichier ne contient aucun maillage utilisable.');
    const scale = 0.86 / this.maxDimension;
    this.variants = variantsOf(model);
    preparePhysicalMaterials(model, scale, this.variantMaterials());
    this.displayHeight = size.y * scale;
    this.group.add(model);
    this.group.scale.setScalar(scale);
    this.group.position.set(-center.x * scale, socle - box.min.y * scale, -center.z * scale);
  }

  private variantMaterials(): Material[] {
    return this.variants ? [...this.variants.meshes.values()].flat().filter(m => m !== null) : [];
  }

  get variantNames(): readonly string[] { return this.variants?.names ?? []; }

  /** Matières d'une variante (−1 : par défaut) ; les finitions et reliefs posés par pièce sont gardés. */
  setVariant(index: number): void {
    if (!this.variants) return;
    this.variant = index;
    for (const part of this.parts) {
      const table = this.variants.meshes.get(part.mesh);
      if (!table) continue;
      if (!this.defaults.has(part)) this.defaults.set(part, part.original);
      part.original = table[index] ?? this.defaults.get(part)!;
      this.rebuild(part, part.foil?.look ?? null, part.relief);
    }
  }

  /** Une matière du modèle (variantes comprises) diffuse la lumière en volume. */
  get hasScatter(): boolean {
    return [...this.parts.map(p => p.original), ...this.variantMaterials()].some(m => m.userData.gltfScatter);
  }

  /** Matière affichée à la place de celle d'une pièce (jumeau à diffusion, importedSkin.ts) ; l'originale reste la référence. */
  present(shown: (material: Material) => Material): void {
    this.shown = shown;
    for (const part of this.parts) this.show(part, part.edited ?? this.base(part));
    if (this.environment) this.refreshEnvironment();
  }

  private show(part: Part, source: Material): void {
    const material = this.shown(source);
    const list = Array.isArray(part.mesh.material);
    const previous = list ? (part.mesh.material as Material[])[part.slot]! : part.mesh.material as Material;
    if (list) {
      const materials = (part.mesh.material as Material[]).slice();
      materials[part.slot] = material;
      part.mesh.material = materials;
    } else part.mesh.material = material;
    if (previous !== material && previous.userData.skinTwin) previous.dispose();
  }

  /** Environnement propre à l'objet (studio « prismes ») ; null : celui de la scène. */
  setEnvironment(map: Texture | null): void {
    this.environment = map;
    this.refreshEnvironment();
  }

  /** À rappeler quand une matière vient d'être refaite. */
  refreshEnvironment(): void { applyEnvironment(this.group, this.environment); }

  look(index: number): ObjectFoilLook | null {
    return this.parts[index]?.foil?.look ?? null;
  }

  setLook(index: number, look: ObjectFoilLook | null): void {
    for (const part of index < 0 ? this.parts : this.parts.slice(index, index + 1)) this.rebuild(part, look, part.relief);
  }

  relief(index: number): PartRelief | null {
    return this.parts[index]?.relief ?? null;
  }

  setRelief(index: number, settings: PartRelief | null): void {
    for (const part of index < 0 ? this.parts : this.parts.slice(index, index + 1)) {
      this.rebuild(part, part.foil?.look ?? null, settings ? { ...settings } : null);
    }
  }

  private rebuild(part: Part, look: ObjectFoilLook | null, relief: PartRelief | null): void {
    const unitM = this.sizeMM / (1000 * this.maxDimension);
    const width = Math.max(.001, part.domain.x * unitM), height = Math.max(.001, part.domain.y * unitM);
    const active = relief && relief.map !== 'none' && relief.strength > 0 && relief.tiling > 0;
    const foil = look ? new ObjectFoilMaterial(look, width, height, this.base(part), undefined, !!active && relief.layer === 'foil') : null;
    const edited = foil ?? (active ? copyPartMaterial(this.base(part)) : null);
    // Copie portant un relief : les traceurs y retrouvent la matière MaterialX de la pièce.
    if (edited && !foil) linkTrace(edited, this.base(part));
    const normal = active && edited ? applyPartRelief(edited, relief, width, height) : null;
    this.show(part, edited ?? this.base(part));
    part.edited?.dispose();
    part.reliefNormal?.dispose();
    Object.assign(part, { edited, foil, relief, reliefNormal: normal });
    if (this.environment) this.refreshEnvironment();
  }

  /** Matière de départ d'une pièce : celle d'un document MaterialX si on en a posé une, sinon celle du modèle. */
  /**
   * Matière de départ d'une pièce : celle d'un document MaterialX si on en a posé une, sinon celle du modèle. Chaque pièce
   * reçoit sa copie de la matière du document (mêmes nœuds) : les traceurs la cuisent sur la géométrie de cette pièce.
   */
  private base(part: Part): Material {
    const choice = part.materialX, source = choice?.doc.materials.get(choice.name);
    if (!choice || !source) return part.original;
    let copies = this.materialXCopies.get(part);
    if (!copies) this.materialXCopies.set(part, copies = new Map());
    let copy = copies.get(source);
    if (!copy) {
      copy = source.clone();
      copy.name = source.name;
      const trace = new MaterialXTrace(choice.doc, choice.name, copy, part.mesh.geometry);
      trace.onChange = () => this.onMaterialXChange();
      copies.set(source, copy);
    }
    return copy;
  }

  /** Appelé quand l'analyse ou la cuisson d'une matière MaterialX aboutit (volet de fidélité). */
  onMaterialXChange: () => void = () => {};

  /** Fidélité par moteur de la matière MaterialX d'une pièce ; null : matière du modèle. */
  materialXReport(index: number): EngineReport[] | null {
    const part = this.parts[index];
    if (!part?.materialX) return null;
    return traceOf(this.base(part))?.report() ?? null;
  }

  /** Analyse MaterialX de toutes les pièces terminée (tests). */
  materialXReady(): Promise<unknown> {
    return Promise.all(this.parts.filter(p => p.materialX).map(p => traceOf(this.base(p))?.ready()));
  }

  materialX(index: number): PartMaterialX | null {
    return this.parts[index]?.materialX ?? null;
  }

  /**
   * Pose (ou retire, null) une matière MaterialX sur une pièce (−1 : toutes). Une matière posée remplace la finition
   * (ObjectFoilMaterial ne reprend rien de la matière de base) ; le relief est gardé, appliqué sur une copie.
   */
  setMaterialX(index: number, choice: PartMaterialX | null): void {
    if (choice && !choice.doc.materials.has(choice.name)) throw new Error(`Matière « ${choice.name} » absente du document.`);
    if (choice) this.materialXDocs.add(choice.doc);
    for (const part of index < 0 ? this.parts : this.parts.slice(index, index + 1)) {
      part.materialX = choice ? { ...choice } : null;
      this.rebuild(part, choice ? null : part.foil?.look ?? null, part.relief);
    }
  }

  /** Confie un document à l'objet, qui le libérera à sa fermeture. */
  retainMaterialX(doc: MaterialXDocument): void {
    this.materialXDocs.add(doc);
  }

  state(): ObjectState {
    return { variant: this.variant, sizeMM: this.sizeMM,
      parts: this.parts.map(p => ({ look: p.foil?.look ?? null, relief: p.relief, materialX: p.materialX })) };
  }

  /**
   * Remet un état (Annuler, Rétablir, réouverture) en une passe : matière de fond, finition et relief de chaque pièce
   * sont posés ensemble, donc une finition sur une matière MaterialX survit (setMaterialX, lui, retire la finition).
   */
  restore(state: ObjectState): void {
    if (state.parts.length !== this.parts.length) throw new Error('Les pièces enregistrées ne correspondent plus au modèle.');
    if (state.variant !== this.variant) this.setVariant(state.variant);
    const resized = Number.isFinite(state.sizeMM) && state.sizeMM >= 5 && state.sizeMM <= 5000 && state.sizeMM !== this.sizeMM;
    if (resized) this.sizeMM = state.sizeMM;
    state.parts.forEach((wanted, i) => {
      const part = this.parts[i]!;
      const mtlx = wanted.materialX && wanted.materialX.doc.materials.has(wanted.materialX.name) ? wanted.materialX : null;
      const sameMaterial = mtlx?.doc === part.materialX?.doc && mtlx?.name === part.materialX?.name;
      if (!resized && sameMaterial && wanted.look === (part.foil?.look ?? null) && wanted.relief === part.relief) return;
      if (mtlx) this.materialXDocs.add(mtlx.doc);
      part.materialX = mtlx;
      this.rebuild(part, wanted.look, wanted.relief);
    });
  }

  setSizeMM(size: number): void {
    if (!Number.isFinite(size) || size < 5 || size > 5000 || this.sizeMM === size) return;
    this.sizeMM = size;
    for (let i = 0; i < this.parts.length; i++) if (this.parts[i]!.edited) this.setLook(i, this.look(i));
  }

  dispose(): void {
    // La carte d'environnement est partagée : retirée avant la libération des textures des matières.
    this.setEnvironment(null);
    this.present(material => material);
    for (const m of this.variantMaterials()) if ('envMap' in m) m.envMap = null;
    for (const part of this.parts) if (part.edited) this.rebuild(part, null, null);
    // Les pièces reviennent à leur matière d'origine avant la libération des documents MaterialX.
    for (const part of this.parts) if (part.materialX) { part.materialX = null; this.show(part, part.original); }
    for (const copies of this.materialXCopies.values()) for (const copy of copies.values()) { traceOf(copy)?.dispose(); copy.dispose(); }
    this.materialXCopies.clear();
    for (const doc of this.materialXDocs) doc.dispose();
    this.materialXDocs.clear();
    this.holo?.dispose();
    this.group.removeFromParent();
    release(this.group, this.originalGeometries, [...this.parts.map(p => p.original), ...this.defaults.values(), ...this.variantMaterials()]);
  }
}

export async function importGLB(file: File, socle: number): Promise<ImportedObject> {
  const model = await readStaticGLB(file);
  try { return new ImportedObject(file.name, model, socle); }
  catch (error) { release(model); throw error; }
}

export const OBJECT_SAMPLES = [
  ['flacon', 'Flacon prismatique'], ['etui', 'Étui métallisé'], ['medaillon', 'Médaillon holographique'],
  ['carte', 'Carte ex-libris'], ['carte-holo', 'Carte holographique'],
  ['matieres', 'Planche de matières'],
] as const;
export type ObjectSample = typeof OBJECT_SAMPLES[number][0];

function paperCard(title: string, socle: number): ImportedObject {
  const group = new Group(), x = .0315, y = .044, r = .002, z = .00055;
  const shape = new Shape();
  shape.moveTo(-x + r, -y); shape.lineTo(x - r, -y); shape.quadraticCurveTo(x, -y, x, -y + r);
  shape.lineTo(x, y - r); shape.quadraticCurveTo(x, y, x - r, y);
  shape.lineTo(-x + r, y); shape.quadraticCurveTo(-x, y, -x, y - r);
  shape.lineTo(-x, -y + r); shape.quadraticCurveTo(-x, -y, -x + r, -y);
  const paper = new MeshPhysicalMaterial({ color: '#e8e1d0', roughness: .84 });
  const face = new ShapeGeometry(shape), p = face.getAttribute('position'), uv = face.getAttribute('uv');
  for (let i = 0; i < p.count; i++) uv.setXY(i, .5 + p.getX(i) / (2 * x), .5 + p.getY(i) / (2 * y));
  for (const sign of [1, -1]) {
    const mesh = new Mesh(face, paper);
    mesh.name = sign === 1 ? 'Recto · ex-libris' : 'Verso · papier ivoire';
    mesh.position.z = sign * z; mesh.rotation.y = sign === 1 ? 0 : Math.PI;
    group.add(mesh);
  }
  const outline = shape.getPoints(), vertices: number[] = [];
  for (let i = 1; i < outline.length; i++) {
    const a = outline[i - 1]!, b = outline[i]!;
    vertices.push(a.x,a.y,z, a.x,a.y,-z, b.x,b.y,z, b.x,b.y,z, a.x,a.y,-z, b.x,b.y,-z);
  }
  const edge = new BufferGeometry();
  edge.setAttribute('position', new Float32BufferAttribute(vertices, 3));
  const rim = new Mesh(edge, paper); rim.name = 'Tranche'; group.add(rim);
  const out = new ImportedObject(title, group, socle);
  out.setLook(0, { finish: 'emboss', angle: 18, scale: 1, variant: 0,
    stamp: { paper: true, metal: 'prism', depthMM: .32, artwork: bookplateStamp() } });
  return out;
}

export function objectSample(id: ObjectSample, socle: number): ImportedObject {
  const title = OBJECT_SAMPLES.find(o => o[0] === id)![1];
  if (id === 'carte') return paperCard(title, socle);
  if (id === 'carte-holo') {
    const card = new HoloCard(loadCardState());
    const out = new ImportedObject(title, card.group, socle);
    out.holo = card;
    return out;
  }
  if (id === 'matieres') return new ImportedObject(title, materialBoard(), socle);
  if (id === 'flacon') {
    const { group, looks } = prismaticFlacon();
    const flacon = new ImportedObject(title, group, socle);
    looks.forEach((look, i) => { if (look) flacon.setLook(i, look); });
    return flacon;
  }
  const group = new Group();
  const looks: ObjectFoilLook[] = [];
  const part = (name: string, geometry: BufferGeometry, finish: ObjectFoilLook['finish'],
    x = 0, y = 0, z = 0, variant = 0, angle = 0): Mesh => {
    const mesh = new Mesh(geometry, new MeshPhysicalMaterial({ color: '#bdad8f', metalness: 0.85, roughness: 0.28 }));
    mesh.name = name; mesh.position.set(x, y, z);
    group.add(mesh);
    looks.push({ finish, variant, angle, scale: 1 });
    return mesh;
  };
  if (id === 'etui') {
    part('Étui', new RoundedBoxGeometry(0.082, 0.112, 0.022, 4, 0.008), 'shatter');
    part('Plaque estampée', new RoundedBoxGeometry(0.041, 0.052, 0.0018, 3, 0.0008), 'emboss', 0, 0, 0.0117);
  } else {
    const edge = part('Tranche', new CylinderGeometry(0.036, 0.036, 0.004, 96), 'shatter');
    edge.rotation.x = Math.PI / 2;
    part('Sceau volumétrique', new CircleGeometry(0.033, 96), 'volume', 0, 0, 0.0021);
    const reverse = part('Revers', new CircleGeometry(0.034, 96), 'nebula', 0, 0, -0.0021);
    reverse.rotation.y = Math.PI;
  }
  const out = new ImportedObject(title, group, socle);
  for (let i = 0; i < looks.length; i++) out.setLook(i, looks[i]!);
  return out;
}
