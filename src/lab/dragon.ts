// Dragon de Stanford (scan 1996, Stanford Computer Graphics Laboratory ; nettoyage Morgan McGuire ; extrait du
// glTF « DragonAttenuation » de Khronos). Licence : recherche et usage non commercial, crédit obligatoire ; pas
// d'usage commercial sans autorisation de Stanford ; ni animation, ni morphing, ni opérations booléennes.
//
// Format assets/dragon.bin (produit par tools/extract-dragon.py) :
//   'DRG1', u32 nbSommets, u32 nbIndices, f32 min[3], f32 max[3]
//   u16 positions[3n] quantifiées dans la boîte, i16 normales[3n] (×32767), bourrage à 4, u32 indices
// Orientation du nœud glTF cuite : dragon debout, Y en haut, pattes à y = 0.
import { BufferGeometry, BufferAttribute } from 'three/webgpu';

export const DRAGON_CREDIT = 'Dragon : © 1996 Stanford University Computer Graphics Laboratory, nettoyage © 2017 Morgan McGuire. Usage non commercial.';

let pending: Promise<BufferGeometry> | null = null;

/** Charge et met à l'échelle : longueur totale `length`, centré en X/Z, pattes à y = 0. */
export function loadDragon(url: string, length = 2.1): Promise<BufferGeometry> {
  pending ??= fetch(url).then(async (r) => {
    if (!r.ok) throw new Error(`dragon : HTTP ${r.status}`);
    // Variante .txt (base64) : l'hébergement des artefacts ne sert pas de binaire brut.
    const buf = url.endsWith('.txt') ? Uint8Array.from(atob((await r.text()).trim()), (c) => c.charCodeAt(0)).buffer : await r.arrayBuffer();
    const dv = new DataView(buf);
    if (String.fromCharCode(dv.getUint8(0), dv.getUint8(1), dv.getUint8(2), dv.getUint8(3)) !== 'DRG1') throw new Error('dragon : format inconnu');
    const n = dv.getUint32(4, true), ni = dv.getUint32(8, true);
    const mn = [0, 1, 2].map((k) => dv.getFloat32(12 + 4 * k, true)), mx = [0, 1, 2].map((k) => dv.getFloat32(24 + 4 * k, true));
    let off = 36;
    const q = new Uint16Array(buf, off, 3 * n); off += 6 * n;
    const nq = new Int16Array(buf, off, 3 * n); off += 6 * n;
    off += (4 - (off % 4)) % 4;
    const idx = new Uint32Array(buf, off, ni);
    const s = length / (mx[0]! - mn[0]!);
    const pos = new Float32Array(3 * n), nor = new Float32Array(3 * n);
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < 3; k++) {
        const v = mn[k]! + (q[3 * i + k]! / 65535) * (mx[k]! - mn[k]!);
        // centré en X et Z (boîte symétrique), pattes à 0 en Y
        pos[3 * i + k] = (k === 1 ? v - mn[1]! : v - (mn[k]! + mx[k]!) / 2) * s;
      }
      const a = nq[3 * i]! / 32767, b = nq[3 * i + 1]! / 32767, c = nq[3 * i + 2]! / 32767;
      const l = Math.hypot(a, b, c) || 1;
      nor[3 * i] = a / l; nor[3 * i + 1] = b / l; nor[3 * i + 2] = c / l;
    }
    const g = new BufferGeometry();
    g.setAttribute('position', new BufferAttribute(pos, 3));
    g.setAttribute('normal', new BufferAttribute(nor, 3));
    g.setIndex(new BufferAttribute(idx.slice(), 1));
    g.computeBoundingBox(); g.computeBoundingSphere();
    return g;
  });
  return pending;
}
