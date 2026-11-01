// Flacon « Lady Million » (Rabanne ; catégorie « Parfums » du studio), d'après les photos du site Rabanne : un diamant
// taillé (inspiré du Régent) dont la couronne est le capot en or poli et le pavillon le verre, en vue de dessus un carré
// aux coins coupés (coussin). La table du capot porte « Lady MILLION » gravé.
//
// Taille (brillant simplifié, 8 secteurs) :
//   verre : fond (grand octogone plat), pavillon (8 sommets), rondiste (16 sommets) et bande droite sous le
//   capot, dessus plat (caché par le capot) ;
//   capot : rondiste, 8 sommets de mi-couronne, table octogonale ; faces : demi-rondiste, cerfs-volants, étoiles, table.
// Arêtes adoucies comme le flacon For Her (softFacets de perfume.ts). Le jus remplit le verre (milieu composite).
//
// Unités : mètres ici (× scale), Y vers le haut, base du flacon à y = 0, face avant vers +Z. Flacon de 80 ml : 9 cm
// de large au rondiste, 7,6 cm de haut.
import { BufferGeometry, CanvasTexture, NoColorSpace, Vector3, type MeshPhysicalNodeMaterial } from 'three/webgpu';
import { abs, dot, float, materialColor, materialRoughness, max, mix, positionLocal, step, texture, vec2, vec3 } from 'three/tsl';
import { orientOutward, softFacets } from './perfume.js';

/** Demi-largeur au rondiste (sur les axes) et exposant du coussin (carré aux coins arrondis : rayon × 1,06 en diagonale). */
const R = 0.045, CUSHION = 2.4;
/**
 * Hauteurs : colette (fond), pavillon, rondiste, haut du verre (sous le capot), haut de la bande droite du capot (bande
 * d'or de 3,5 mm visible au bas du capot), mi-couronne, table.
 */
const Y = { culet: 0, pavilion: 0.012, girdle: 0.026, glassTop: 0.029, capBand: 0.0327, mid: 0.052, table: 0.076 };
/**
 * Rayons relatifs (× R × coussin) : fond (large octogone plat, le flacon tient debout), pavillon, mi-couronne, table.
 * Photo de trois quarts : la table fait environ la moitié de la largeur du capot et la couronne descend en pente
 * régulière jusqu'à la bande (0,60 et une mi-couronne haute donnaient un dessus trop large, un capot en dôme).
 */
const K = { culet: 0.62, pavilion: 0.90, mid: 0.80, table: 0.46 };
/** Chanfrein des arêtes (verre poli au feu, or poli). */
const CHAMFER = 0.0004;
/** Haut du verre et du flacon (m) ; fond intérieur du jus (fond de verre épais) ; demi-côté du carré de gravure. */
export const LADY_GLASS_TOP = Y.glassTop, LADY_HEIGHT = Y.table, LADY_JUICE_BOTTOM = 0.005, LADY_TABLE_HALF = 0.017;
/**
 * Orifice du diffuseur : ovale sombre au milieu d'un cerf-volant du capot (celui de T(5), angle 247,5°, tourné vers la
 * caméra par `rotationY` dans objects.ts), à `HOLE.at` de sa hauteur ; demi-axes (m).
 */
const HOLE = { kite: 5, at: 0.55, ax: 0.0020, ay: 0.0033 };
/** Rotation de l'objet qui tourne le cerf-volant de l'orifice vers la caméra (+Z). */
export const LADY_FRONT_ROTATION = Math.PI / 8;

/** Rayon du coussin à l'angle t (1 sur les axes). */
const cushion = (t: number): number => (Math.abs(Math.cos(t)) ** CUSHION + Math.abs(Math.sin(t)) ** CUSHION) ** (-1 / CUSHION);
/** Sommet à l'angle t (rad), rayon relatif k, hauteur y (m). */
const at = (t: number, k: number, y: number, scale: number): Vector3 => {
  const r = k * R * cushion(t) * scale;
  return new Vector3(r * Math.cos(t), y * scale, -r * Math.sin(t));
};
const A8 = (i: number): number => (Math.PI / 4) * i;
const A16 = (k: number): number => (Math.PI / 8) * k;

/** Verre : colette, pavillon, rondiste et bande, dessus plat. */
export function ladyGlassGeometry(scale: number): BufferGeometry {
  const v: Vector3[] = [];
  const C = (i: number): number => ((i % 8) + 8) % 8;
  const P = (i: number): number => 8 + (((i % 8) + 8) % 8);
  const G = (k: number): number => 16 + (((k % 16) + 16) % 16);
  const B = (k: number): number => 32 + (((k % 16) + 16) % 16);
  for (let i = 0; i < 8; i++) v.push(at(A8(i), K.culet, Y.culet, scale));
  for (let i = 0; i < 8; i++) v.push(at(A8(i), K.pavilion, Y.pavilion, scale));
  for (let k = 0; k < 16; k++) v.push(at(A16(k), 1, Y.girdle, scale));
  for (let k = 0; k < 16; k++) v.push(at(A16(k), 1, Y.glassTop, scale));
  const bottom = v.push(new Vector3(0, Y.culet * scale, 0)) - 1, top = v.push(new Vector3(0, Y.glassTop * scale, 0)) - 1;
  const raw: [number, number, number][] = [];
  for (let i = 0; i < 8; i++) {
    raw.push([bottom, C(i), C(i + 1)]);
    raw.push([C(i), C(i + 1), P(i + 1)], [C(i), P(i + 1), P(i)]);
    // Demi-rondiste inférieur et pavillon : P(i) est à l'angle de G(2i).
    raw.push([P(i), G(2 * i), G(2 * i + 1)], [P(i), G(2 * i + 1), P(i + 1)], [P(i + 1), G(2 * i + 1), G(2 * i + 2)]);
  }
  for (let k = 0; k < 16; k++) raw.push([G(k), G(k + 1), B(k + 1)], [G(k), B(k + 1), B(k)], [top, B(k), B(k + 1)]);
  return softFacets(v, orientOutward(v, raw, new Vector3(0, 0.6 * Y.girdle * scale, 0)), CHAMFER * scale);
}

/** Capot en couronne : rondiste (sur le haut du verre), mi-couronne, table ; fond plat (caché). */
export function ladyCapGeometry(scale: number): BufferGeometry {
  const v: Vector3[] = [];
  const G = (k: number): number => ((k % 16) + 16) % 16;
  const M = (i: number): number => 16 + (((i % 8) + 8) % 8);
  const T = (i: number): number => 24 + (((i % 8) + 8) % 8);
  const Bd = (k: number): number => 32 + (((k % 16) + 16) % 16);
  // Rondiste du capot un rien plus large que le verre, posé 0,2 mm au-dessus : pas de faces confondues. La couronne part
  // du haut de la bande droite (Bd), pas du rondiste.
  for (let k = 0; k < 16; k++) v.push(at(A16(k), 1.004, Y.glassTop + 0.0002, scale));
  for (let i = 0; i < 8; i++) v.push(at(A8(i), K.mid, Y.mid, scale));
  // Table : sommets dans les diagonales (côtés longs face aux axes, comme sur la photo de dessus).
  for (let i = 0; i < 8; i++) v.push(at(A8(i) + Math.PI / 8, K.table, Y.table, scale));
  for (let k = 0; k < 16; k++) v.push(at(A16(k), 1.004, Y.capBand, scale));
  const base = v.push(new Vector3(0, (Y.glassTop + 0.0002) * scale, 0)) - 1, top = v.push(new Vector3(0, Y.table * scale, 0)) - 1;
  const raw: [number, number, number][] = [];
  for (let i = 0; i < 8; i++) {
    // M(i) est à l'angle de G(2i), T(i) à celui de G(2i + 1), entre M(i) et M(i + 1).
    raw.push([M(i), Bd(2 * i - 1), Bd(2 * i)], [M(i), Bd(2 * i), Bd(2 * i + 1)]);   // demi-rondiste supérieur
    raw.push([T(i), M(i), Bd(2 * i + 1)], [T(i), Bd(2 * i + 1), M(i + 1)]);         // cerf-volant
    raw.push([T(i - 1), M(i), T(i)]);                                           // étoile
    raw.push([top, T(i), T(i + 1)]);                                            // table
  }
  for (let k = 0; k < 16; k++) raw.push([base, G(k + 1), G(k)], [G(k), G(k + 1), Bd(k + 1)], [G(k), Bd(k + 1), Bd(k)]);
  return softFacets(v, orientOutward(v, raw, new Vector3(0, 0.5 * (Y.glassTop + Y.table) * scale, 0)), CHAMFER * scale);
}

/**
 * Gravure de la table du capot (repère du capot, à l'échelle `scale`) : « Lady » en écriture anglaise sur « MILLION » en
 * capitales à empattements, plus sombres et satinées que l'or poli (masque en canevas posé sur la table, vue de dessus,
 * lisible de face). Texte d'une marque autre : premier mot en anglaise, le reste en capitales.
 */
export function engraveLadyTable(mat: MeshPhysicalNodeMaterial, scale: number): { setText(text: string): void } {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  const tex = new CanvasTexture(canvas);
  tex.colorSpace = NoColorSpace;
  tex.anisotropy = 8;
  const half = LADY_TABLE_HALF * scale, p = positionLocal;
  const onTable = step((Y.table - 0.0003) * scale, p.y).mul(step(max(p.x.abs(), p.z.abs()), half));
  const m = texture(tex, vec2(p.x.div(2 * half).add(0.5), p.z.div(-2 * half).add(0.5))).r.mul(onTable);
  // Orifice du diffuseur : repère du cerf-volant (bas au rondiste, haut au sommet de table), ovale dans son plan.
  const lo = at(A8(HOLE.kite) + Math.PI / 8, 1.004, Y.capBand, scale), hi = at(A8(HOLE.kite) + Math.PI / 8, K.table, Y.table, scale);
  const sideA = at(A8(HOLE.kite), K.mid, Y.mid, scale), sideB = at(A8(HOLE.kite + 1), K.mid, Y.mid, scale);
  const up = hi.clone().sub(lo).normalize(), across = sideB.clone().sub(sideA).normalize();
  const nrm = new Vector3().crossVectors(across, up).normalize();
  const centre = lo.clone().lerp(hi, HOLE.at);
  const d = p.sub(vec3(centre.x, centre.y, centre.z));
  const ex = dot(d, vec3(across.x, across.y, across.z)).div(HOLE.ax * scale);
  const ey = dot(d, vec3(up.x, up.y, up.z)).div(HOLE.ay * scale);
  const hole = step(ex.mul(ex).add(ey.mul(ey)), float(1)).mul(step(abs(dot(d, vec3(nrm.x, nrm.y, nrm.z))), float(0.0008 * scale)));
  mat.colorNode = mix(mix(materialColor, materialColor.mul(0.45), m), vec3(0.012, 0.01, 0.008), hole);
  mat.roughnessNode = mix(mix(materialRoughness, float(0.4), m), float(0.7), hole);
  return {
    setText(text: string) {
      const words = text.trim().split(/\s+/).filter(Boolean);
      ctx.fillStyle = '#000';
      ctx.fillRect(0, 0, 512, 512);
      if (words.length) {
        ctx.fillStyle = '#fff';
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        const fit = (t: string, font: string, y: number, maxW: number): void => {
          ctx.font = font;
          const k = Math.min(1, maxW / ctx.measureText(t).width);
          ctx.setTransform(k, 0, 0, 1, 256, y);
          ctx.fillText(t, 0, 0);
          ctx.setTransform(1, 0, 0, 1, 0, 0);
        };
        const rest = words.slice(1).join(' ').toUpperCase();
        fit(words[0]!, "italic 400 150px 'Edwardian Script ITC', 'Brush Script MT', 'Segoe Script', cursive", rest ? 205 : 256, 380);
        if (rest) fit(rest, "600 84px 'Trajan Pro', 'Times New Roman', serif", 330, 380);
      }
      tex.needsUpdate = true;
    },
  };
}
