// Satin de référence : drapé Blender figé et armure satin à cinq fils, ancrée dans les UV.
// Aucun calcul de tissu au rendu. Les fréquences subpixel sont filtrées avant le normal mapping.
import { BufferGeometry, Float32BufferAttribute, Uint16BufferAttribute, MeshPhysicalNodeMaterial } from 'three/webgpu';
import { cos, floor, fract, fwidth, length, materialColor, max, mix, mod, mx_noise_float, normalMap,
  sin, smoothstep, step, uv, vec2, vec3 } from 'three/tsl';
import type { satinRoseFloor, satinRoseWall } from './satin-rose-mesh.generated.js';
import { applyStagerTextile } from './stager-textiles.js';
import { textileUniforms, textileBrilliance } from './textile-controls.js';

const bytes = (base64: string): Uint8Array => Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));

/** Drap figé sur une grille UV régulière : positions quantifiées (/2047), UV et indices reconstruits. */
export interface SatinLattice { readonly cols: number; readonly rows: number; readonly vertices: string }
type RoseLattices = { floor: typeof satinRoseFloor; wall: typeof satinRoseWall };

// Drapés figés (≈ 1 Mo de texte) : hors du bundle, lus à la demande (dist/data/, écrits par tools/build.mjs depuis les
// modules *.generated.ts) par les seuls décors en satin. Les outils Node les fournissent par provideSatinData.
let reference: SatinLattice | null = null;
let rose: RoseLattices | null = null;
const need = <T>(v: T | null, what: string): T => {
  if (!v) throw new Error(`satin : ${what} non chargé (prepareSatin avant la construction du décor)`);
  return v;
};
/** Charge les drapés du décor `decor` (« soie » : satin de référence, « satinrose » : fond et sol roses). */
export async function prepareSatin(decor: string, base = 'data/'): Promise<void> {
  const read = async <T>(file: string): Promise<T> => {
    const res = await fetch(base + file);
    if (!res.ok) throw new Error(`satin : ${file} introuvable (${res.status})`);
    return res.json() as Promise<T>;
  };
  if (decor === 'soie' && !reference) reference = await read<SatinLattice>('satin-mesh.json');
  if (decor === 'satinrose' && !rose) rose = await read<RoseLattices>('satin-rose-mesh.json');
}
/** Données fournies directement (outils Node qui importent les modules générés). */
export function provideSatinData(d: { reference?: SatinLattice; rose?: RoseLattices }): void {
  if (d.reference) reference = d.reference;
  if (d.rose) rose = d.rose;
}
/** Satin rose « pub parfum » : sol sur rouleaux cachés et fond suspendu, tailles au repos en unités. */
export const SATIN_ROSE = {
  get floor() { return need(rose, 'satin rose').floor; },
  get wall() { return need(rose, 'satin rose').wall; },
};

export function satinGeometry(lattice: SatinLattice = need(reference, 'satin de référence')): BufferGeometry {
  const { cols: satinCols, rows: satinRows } = lattice;
  const packed = bytes(lattice.vertices), data = new DataView(packed.buffer);
  const n = packed.length / 6, positions = new Float32Array(n * 3), texcoords = new Float32Array(n * 2);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < 3; j++) positions[i * 3 + j] = data.getInt16(i * 6 + j * 2, true) / 2047;
    texcoords[i * 2] = (i % (satinCols + 1)) / satinCols;
    texcoords[i * 2 + 1] = Math.floor(i / (satinCols + 1)) / satinRows;
  }
  const indices = new Uint16Array(satinCols * satinRows * 6);
  let cursor = 0;
  for (let y = 0; y < satinRows; y++) for (let x = 0; x < satinCols; x++) {
    const a = y * (satinCols + 1) + x, b = a + satinCols + 1;
    indices.set([a, b, a + 1, a + 1, b, b + 1], cursor); cursor += 6;
  }
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geometry.setAttribute('uv', new Float32BufferAttribute(texcoords, 2));
  geometry.setIndex(new Uint16BufferAttribute(indices, 1));
  geometry.computeVertexNormals();
  geometry.computeTangents();
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  // Grille continue sans couture : la lightmap la reprend telle quelle (voir src/studio/lightmap.ts).
  geometry.userData.lightmapFromUV = true;
  return geometry;
}

/** `span` : taille du drap au repos (unités), pour garder le pas des fils ; `color` : teinte d'origine. */
export function satinMaterial(span: readonly [number, number] = [14, 17.2], color = '#b69a72'): MeshPhysicalNodeMaterial {
  const m = new MeshPhysicalNodeMaterial({
    color, metalness: 0, roughness: 0.3, ior: 1.46,
    anisotropy: 0.72, sheen: 0.25, sheenRoughness: 0.5, clearcoat: 0, envMapIntensity: 0.65,
  });
  m.name = 'Satin • armure cinq fils';
  const controls = textileUniforms(m);
  const surface = uv().mul(vec2(...span));
  const q = surface.mul(700).mul(controls.fineness).toVar(); // Pas des fils ≈ 0,36 mm à 1×.
  const cell = floor(q), phase = fract(q).mul(Math.PI * 2);
  const warp = step(0.5, mod(cell.x.add(cell.y.mul(2)), 5));
  const footprint = length(fwidth(q));
  const resolved = smoothstep(1.4, 0.3, footprint).toVar();
  const strandX = sin(phase.x), strandY = sin(phase.y);
  // Les quatre flottés de chaîne dominent ; la trame réapparaît au cinquième croisement.
  const dx = strandX.mul(mix(0.025, 0.16, warp)).mul(resolved);
  const dy = strandY.mul(mix(0.16, 0.025, warp)).mul(resolved);
  m.normalNode = normalMap(vec3(dx, dy, 1).normalize().mul(0.5).add(0.5), vec2(controls.relief));
  const weave = mix(cos(phase.y), cos(phase.x), warp).mul(resolved);
  const variation = mx_noise_float(vec3(surface.mul(vec2(0.8, 5)), 2.7));
  m.colorNode = materialColor.mul(variation.mul(0.025).add(0.975)).mul(weave.mul(0.018).add(1));
  // La rugosité non résolue augmente légèrement au loin plutôt que de produire du moiré.
  m.roughnessNode = max(0.23, variation.mul(0.018).add(0.3).add(weave.mul(0.028)).add(resolved.oneMinus().mul(0.035)));
  const direction = mx_noise_float(vec3(surface.mul(0.35), 5.1)).mul(0.045).add(Math.PI / 2);
  m.anisotropyNode = vec2(cos(direction), sin(direction)).mul(0.72);
  m.sheenNode = materialColor.mul(0.28).add(vec3(0.025));
  applyStagerTextile(m, 'satin', [span[0], span[1]]);
  textileBrilliance(m);
  return m;
}
