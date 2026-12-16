// Matières MaterialX dans les lanceurs de rayons. Le temps réel lit les nœuds TSL du MaterialXLoader de three ; les deux
// traceurs, eux, ne voient que des paramètres et des cartes :
// - Mutracer relit le document avec son propre traducteur (`@meimu/mutracer/materialx`) : constantes OpenPBR et graphe
//   MaterialX compilé par le moteur, images comprises. Le procédural (bruit, position) y est calculé, pas approché.
// - Three GPU ne connaît que MeshPhysicalMaterial : les entrées branchées sur un graphe sont cuites en textures dans
//   l'espace UV de la pièce, à partir des nœuds TSL du temps réel (couleur, rugosité et métal, normale, émission). Les
//   autres entrées branchées gardent leur constante, et le volet le dit.
import {
  CanvasTexture, Color, DoubleSide, FloatType, Mesh, MeshBasicNodeMaterial, NoColorSpace, OrthographicCamera, RenderTarget, RepeatWrapping,
  SRGBColorSpace, Scene, type BufferGeometry, type Material, type Texture, type WebGPURenderer,
} from 'three/webgpu';
import { bitangentView, dot, normalView, normalize, tangentView, uv, vec3, vec4 } from 'three/tsl';
import type { MaterialXDocument } from './materialxImport.js';

type Parsed = ReturnType<typeof import('@meimu/mutracer/materialx')['parseMaterialX']>;
type Graph = NonNullable<Parsed['graph']>;
/** Classe Texture de Mutracer (passée par l'appelant : le module du moteur est chargé à la demande). */
type MTTextureClass = new (image: ImageBitmap) => { colorSpace: 'srgb' | 'linear'; flipY: boolean; wrapS: string; wrapT: string };

/** Entrées OpenPBR que la cuisson sait rendre à Three GPU. */
const BAKED = ['baseColor', 'specularRoughness', 'baseMetalness', 'normal', 'emissionColor'] as const;
/** Nœuds dont la valeur dépend de la géométrie ou de la vue : cuits sur les UV, donc approchés si les UV se recouvrent. */
const SPATIAL = new Set(['position', 'normal', 'tangent', 'bitangent', 'viewdirection', 'frame', 'time', 'geomcolor', 'geompropvalue']);

export type EngineId = 'temps-reel' | 'mutracer' | 'three-gpu';
export type Fidelity = 'fidèle' | 'approximé' | 'partiel' | 'en attente';
export interface EngineReport { engine: EngineId; label: string; fidelity: Fidelity; detail: string }

/** Cuisson pour Three GPU : une carte (ou une constante) par entrée cuite ; `version` change quand elle aboutit. */
export interface BakedLook {
  version: number;
  color?: Texture | [number, number, number];
  roughness?: number; metalness?: number; metallicRoughness?: Texture;
  normal?: Texture;
  emissive?: Texture | [number, number, number]; emissiveIntensity?: number;
  /** Entrées branchées que la cuisson ne rend pas (constante gardée). */
  ignored: string[];
}

interface Analysis {
  parsed: Parsed | null;
  /** Échec du traducteur de Mutracer (document qu'il ne lit pas). */
  error?: string;
  connected: string[];
  spatial: boolean;
}

/** Analyse partagée par toutes les pièces qui portent la même matière d'un document. */
const analyses = new WeakMap<MaterialXDocument, Map<string, Promise<Analysis>>>();
const graphs = new WeakMap<MaterialXDocument, Map<string, Promise<{ values: Parsed['values']; graph?: Graph }>>>();

function analyse(doc: MaterialXDocument, name: string): Promise<Analysis> {
  let byName = analyses.get(doc);
  if (!byName) analyses.set(doc, byName = new Map());
  let out = byName.get(name);
  if (!out) {
    out = import('@meimu/mutracer/materialx').then(({ parseMaterialX }) => {
      const parsed = parseMaterialX(doc.text, name);
      const connected = Object.keys(parsed.graph?.terminal ?? {});
      const spatial = !!parsed.graph?.nodes.some(n => SPATIAL.has(n.category));
      return { parsed, connected, spatial };
    }).catch((error: unknown) => ({ parsed: null, error: error instanceof Error ? error.message : String(error), connected: [], spatial: false }));
    byName.set(name, out);
  }
  return out;
}

const traces = new WeakMap<Material, MaterialXTrace>();
/** Matière MaterialX d'un matériau du temps réel (celui d'une pièce, ou sa copie portant un relief). */
export const traceOf = (material: Material): MaterialXTrace | undefined => traces.get(material);
export function linkTrace(copy: Material, source: Material): void {
  const trace = traces.get(source);
  if (trace) traces.set(copy, trace);
}

const linearToSRGB = (c: number) => c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
const byte = (v: number) => Math.max(0, Math.min(255, Math.round(v * 255)));

/** Texels non couverts par les triangles : moyenne des voisins couverts, en couronnes (les coutures ne tirent pas du noir). */
function dilate(px: Float32Array, size: number): void {
  let covered = new Uint8Array(size * size);
  for (let i = 0; i < covered.length; i++) covered[i] = px[i * 4 + 3]! > 0.5 ? 1 : 0;
  for (let pass = 0; pass < 12; pass++) {
    const next = covered.slice();
    let grew = false;
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const i = y * size + x;
      if (covered[i]) continue;
      let n = 0, r = 0, g = 0, b = 0;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= size || yy >= size) continue;
        const j = yy * size + xx;
        if (!covered[j]) continue;
        n++; r += px[j * 4]!; g += px[j * 4 + 1]!; b += px[j * 4 + 2]!;
      }
      if (!n) continue;
      px[i * 4] = r / n; px[i * 4 + 1] = g / n; px[i * 4 + 2] = b / n; px[i * 4 + 3] = 1;
      next[i] = 1; grew = true;
    }
    covered = next;
    if (!grew) break;
  }
}

/** Valeur commune de tous les texels couverts (à 1/255 près), sinon null. */
function uniformValue(px: Float32Array): [number, number, number] | null {
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  let any = false;
  for (let i = 0; i < px.length; i += 4) {
    if (px[i + 3]! <= 0.5) continue;
    any = true;
    for (let c = 0; c < 3; c++) { const v = px[i + c]!; if (v < lo[c]!) lo[c] = v; if (v > hi[c]!) hi[c] = v; }
  }
  if (!any) return [0, 0, 0];
  return [0, 1, 2].every(c => hi[c]! - lo[c]! < 1 / 255) ? [(lo[0]! + hi[0]!) / 2, (lo[1]! + hi[1]!) / 2, (lo[2]! + hi[2]!) / 2] : null;
}

function canvasTexture(px: Float32Array, size: number, srgb: boolean, scale = 1): Texture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const image = ctx.createImageData(size, size);
  for (let i = 0; i < size * size; i++) {
    for (let c = 0; c < 3; c++) {
      const v = px[i * 4 + c]! / scale;
      image.data[i * 4 + c] = byte(srgb ? linearToSRGB(Math.max(0, v)) : v);
    }
    image.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
  const texture = new CanvasTexture(canvas);
  // Ligne 0 de la lecture = haut de la cible = v = 1 : l'orientation d'une image ordinaire (flipY).
  texture.flipY = true;
  texture.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
  texture.wrapS = texture.wrapT = RepeatWrapping;
  texture.needsUpdate = true;
  return texture;
}

export class MaterialXTrace {
  private analysis: Analysis | null = null;
  private readonly analysing: Promise<Analysis>;
  private baked: BakedLook | null = null;
  private baking: Promise<void> | null = null;
  private bakeError: string | null = null;
  private disposed = false;
  /** Appelé quand l'analyse ou la cuisson aboutit (volet de fidélité). */
  onChange: () => void = () => {};

  constructor(readonly doc: MaterialXDocument, readonly name: string, readonly material: Material, readonly geometry: BufferGeometry) {
    traces.set(material, this);
    this.analysing = analyse(doc, name).then(a => { this.analysis = a; if (!this.disposed) this.onChange(); return a; });
  }

  /** Analyse terminée (tests, volet). */
  ready(): Promise<unknown> { return this.analysing; }

  /**
   * Constantes et graphe pour Mutracer ; null tant que le document n'est pas traduit (images comprises). Le graphe est
   * partagé par les pièces qui portent la même matière : c'est une description, le moteur la compile une fois.
   */
  mutracer(Texture: MTTextureClass): { values: Parsed['values']; graph?: Graph } | null {
    let byName = graphs.get(this.doc);
    if (!byName) graphs.set(this.doc, byName = new Map());
    let pending = byName.get(this.name);
    if (!pending) {
      pending = this.analysing.then(async ({ parsed, error }) => {
        if (!parsed) throw new Error(error);
        const graph = parsed.graph;
        if (graph) {
          for (const [node, image] of parsed.images) {
            if (!graph.nodes.some(n => n.id === node)) continue;
            const file = image.file.slice(image.file.replace(/\\/g, '/').lastIndexOf('/') + 1).toLowerCase();
            const blob = this.doc.images.get(file);
            if (!blob) continue;   // image absente : valeur par défaut du nœud, comme le temps réel
            const texture = new Texture(await createImageBitmap(blob));
            texture.colorSpace = image.srgb ? 'srgb' : 'linear';
            texture.flipY = true;
            if (image.wrapS) texture.wrapS = image.wrapS;
            if (image.wrapT) texture.wrapT = image.wrapT;
            graph.setInput(node, 'file', { type: 'filename', value: texture as never });
          }
        }
        return { values: parsed.values, graph };
      });
      byName.set(this.name, pending);
      void pending.then(() => { if (!this.disposed) this.onChange(); }, () => {});
    }
    const value = settled.get(pending) as { values: Parsed['values']; graph?: Graph } | undefined;
    if (value) return value;
    track(pending);
    return null;
  }

  /** Cuisson pour Three GPU ; null tant qu'elle n'a pas abouti (elle démarre au premier appel). */
  threeGpu(renderer: WebGPURenderer): BakedLook | null {
    if (!this.baking && !this.disposed) {
      this.baking = this.analysing.then(a => this.bake(renderer, a)).catch((error: unknown) => {
        this.bakeError = error instanceof Error ? error.message : String(error);
      }).finally(() => { if (!this.disposed) this.onChange(); });
    }
    return this.baked;
  }

  private async bake(renderer: WebGPURenderer, analysis: Analysis): Promise<void> {
    const connected = new Set(analysis.connected);
    const ignored = analysis.connected.filter(t => !(BAKED as readonly string[]).includes(t));
    const out: BakedLook = { version: 1, ignored };
    if (!analysis.parsed?.graph) { this.baked = out; return; }   // constantes seules : la conversion OpenPBR suffit
    const m = this.material as Material & Partial<Record<'colorNode' | 'roughnessNode' | 'metalnessNode' | 'normalNode' | 'emissiveNode', unknown>>;
    const hasTangents = this.geometry.hasAttribute('tangent') && this.geometry.hasAttribute('uv');
    if (!this.geometry.hasAttribute('uv')) { out.ignored = analysis.connected; this.baked = out; return; }
    // Taille : celle de la plus grande image du document, sinon 1024 (comme la visionneuse de Mutracer), bornée à 2048.
    let size = 1024;
    for (const blob of this.doc.images.values()) {
      try { const b = await createImageBitmap(blob); size = Math.max(size, Math.min(2048, b.width, b.height)); b.close(); } catch { /* image illisible */ }
    }
    const pass = async (node: unknown): Promise<Float32Array> => {
      const material = new MeshBasicNodeMaterial();
      material.side = DoubleSide;
      material.depthTest = material.depthWrite = false;
      // Triangles posés à leurs coordonnées UV : chaque texel reçoit la valeur du point de surface qu'il représente.
      material.vertexNode = vec4(uv().mul(2).sub(1), 0, 1);
      material.fragmentNode = node as never;
      const mesh = new Mesh(this.geometry, material);
      mesh.frustumCulled = false;
      const scene = new Scene();
      scene.add(mesh);
      const camera = new OrthographicCamera(-1, 1, 1, -1, -1, 1);
      const target = new RenderTarget(size, size, { type: FloatType, depthBuffer: false });
      const previous = renderer.getRenderTarget();
      const clear = renderer.getClearColor(new Color()), alpha = renderer.getClearAlpha();
      try {
        renderer.setRenderTarget(target);
        renderer.setClearColor(0x000000, 0);
        renderer.clear();
        renderer.render(scene, camera);
        const px = await renderer.readRenderTargetPixelsAsync(target, 0, 0, size, size) as Float32Array;
        return new Float32Array(px);
      } finally {
        renderer.setRenderTarget(previous);
        renderer.setClearColor(clear, alpha);
        target.dispose();
        material.dispose();
      }
    };
    if (connected.has('baseColor') && m.colorNode) {
      const px = await pass(vec4(vec3(m.colorNode as never), 1));
      const flat = uniformValue(px);
      if (flat) out.color = flat;
      else { dilate(px, size); out.color = canvasTexture(px, size, true); }
    }
    const rough = connected.has('specularRoughness') && m.roughnessNode, metal = connected.has('baseMetalness') && m.metalnessNode;
    if (rough || metal) {
      const r = rough ? m.roughnessNode : (this.material as { roughness?: number }).roughness ?? 1;
      const k = metal ? m.metalnessNode : (this.material as { metalness?: number }).metalness ?? 0;
      const px = await pass(vec4(0, r as never, k as never, 1));
      const flat = uniformValue(px);
      if (flat) { out.roughness = flat[1]; out.metalness = flat[2]; }
      else { dilate(px, size); out.metallicRoughness = canvasTexture(px, size, false); }
    }
    if (connected.has('normal')) {
      if (m.normalNode && hasTangents) {
        // Caméra et objet à l'identité : l'espace vue est celui de l'objet ; la normale est ramenée dans le repère tangent.
        const n = normalize(m.normalNode as never) as never;
        const tangentSpace = vec3(dot(n, tangentView as never) as never, dot(n, bitangentView as never) as never, dot(n, normalView as never) as never).mul(0.5).add(0.5);
        const px = await pass(vec4(tangentSpace as never, 1));
        dilate(px, size);
        out.normal = canvasTexture(px, size, false);
      } else out.ignored.push('normal');
    }
    if (connected.has('emissionColor') && m.emissiveNode) {
      const px = await pass(vec4(vec3(m.emissiveNode as never), 1));
      const flat = uniformValue(px);
      if (flat) { out.emissive = flat; out.emissiveIntensity = 1; }
      else {
        let peak = 0;
        for (let i = 0; i < px.length; i += 4) if (px[i + 3]! > 0.5) peak = Math.max(peak, px[i]!, px[i + 1]!, px[i + 2]!);
        dilate(px, size);
        out.emissive = canvasTexture(px, size, true, peak || 1);
        out.emissiveIntensity = peak || 1;
      }
    }
    if (this.disposed) { disposeBaked(out); return; }
    this.baked = out;
  }

  /** Fidélité de chaque moteur pour cette matière. */
  report(): EngineReport[] {
    const warnings = this.doc.warnings.length;
    const realtime: EngineReport = { engine: 'temps-reel', label: 'Temps réel', fidelity: warnings ? 'approximé' : 'fidèle',
      detail: warnings ? `${warnings} entrée(s) ignorée(s) par le traducteur de three` : 'nœuds MaterialX traduits en TSL' };
    const a = this.analysis;
    if (!a) return [realtime,
      { engine: 'mutracer', label: 'Mutracer', fidelity: 'en attente', detail: 'analyse du document…' },
      { engine: 'three-gpu', label: 'Three GPU', fidelity: 'en attente', detail: 'analyse du document…' }];
    const p = a.parsed;
    const mutracer: EngineReport = !p
      ? { engine: 'mutracer', label: 'Mutracer', fidelity: 'partiel', detail: `document non lu par Mutracer : ${a.error}` }
      : p.coverage === 'complete'
        ? { engine: 'mutracer', label: 'Mutracer', fidelity: 'fidèle', detail: p.graph ? 'graphe MaterialX compilé par le moteur' : 'constantes OpenPBR' }
        : { engine: 'mutracer', label: 'Mutracer', fidelity: p.coverage === 'partial' ? 'partiel' : 'approximé',
          detail: `${p.warnings.length} point(s) non pris en charge : ${p.warnings[0] ?? p.coverage}` };
    let three: EngineReport;
    if (!p?.graph) three = { engine: 'three-gpu', label: 'Three GPU', fidelity: 'fidèle', detail: 'constantes OpenPBR' };
    else if (this.bakeError) three = { engine: 'three-gpu', label: 'Three GPU', fidelity: 'partiel', detail: `cuisson impossible : ${this.bakeError}` };
    else {
      const ignored = this.baked?.ignored ?? a.connected.filter(t => !(BAKED as readonly string[]).includes(t));
      const baked = a.connected.filter(t => !ignored.includes(t));
      const parts = [baked.length ? `cuit en textures : ${baked.join(', ')}` : '', ignored.length ? `constante gardée : ${ignored.join(', ')}` : ''].filter(Boolean);
      three = { engine: 'three-gpu', label: 'Three GPU', fidelity: ignored.length || a.spatial ? 'approximé' : 'fidèle',
        detail: (this.baked ? '' : 'cuisson à l’ouverture du moteur ; ') + parts.join(' ; ') + (a.spatial ? ' ; motif dépendant de la position, cuit sur les UV' : '') };
    }
    return [realtime, mutracer, three];
  }

  dispose(): void {
    this.disposed = true;
    if (this.baked) disposeBaked(this.baked);
    this.baked = null;
  }
}

function disposeBaked(b: BakedLook): void {
  for (const t of [b.color, b.metallicRoughness, b.normal, b.emissive]) if (t && !Array.isArray(t)) t.dispose();
}

// Promesses résolues, lues sans attendre (la conversion des traceurs est synchrone, rejouée à chaque image).
const settled = new WeakMap<Promise<unknown>, unknown>();
const tracked = new WeakSet<Promise<unknown>>();
function track(p: Promise<unknown>): void {
  if (tracked.has(p)) return;
  tracked.add(p);
  void p.then(v => settled.set(p, v), () => {});
}
