// Col de mousse en 3D (C25) : le dessus de la mousse d'un verre à bière, posé sur le buvant. Le verre est un volume
// plein fermé au buvant par un disque, que le shader du verre peignait en mousse vue de dessus : une surface plate. Ici,
// un dôme qui dépasse un peu du buvant, bosselé, avec le relief des bulles (deux tailles, bruit de Worley), des creux plus
// sombres entre les bulles et de petits reflets mouillés sur leurs calottes. Côté verre, la bande de mousse du milieu
// composite (transmissionNodes, mousse détaillée) reste ce qu'on voit à travers la paroi.
//
// Repère : celui du verre (axe Y, base de l'objet à y = 0), unités de scène (1 unité = 25 cm).
import { BufferAttribute, BufferGeometry, Color, Mesh, MeshPhysicalNodeMaterial } from 'three/webgpu';
import {
  abs, clamp, cross, dFdx, dFdy, dot, float, fwidth, length, mix, mx_worley_noise_vec2, normalView, normalize, positionLocal,
  mx_noise_float, positionView, positionWorld, sign, smoothstep, uniform, vec3,
} from 'three/tsl';

export interface FoamHeadOptions {
  /** Rayon intérieur du buvant (bord de la mousse) et hauteur du buvant. */
  radius: number;
  y: number;
  /** Hauteur du dôme au centre, au-dessus du buvant. */
  dome: number;
  /** Couleur de la mousse (linéaire). */
  color: Color;
}

export interface FoamHead {
  readonly mesh: Mesh;
  setColor(c: Color): void;
  dispose(): void;
}

/** Taille d'une bulle du dessus (unités) : grosses ~2 mm, fines ~0,7 mm. */
const CELL_BIG = 0.008, CELL_FINE = 0.0028;

/** Bruit de valeur 2D lissé, déterministe (bosses du dessus). */
function valueNoise(x: number, z: number): number {
  const h = (i: number, j: number): number => { const s = Math.sin(i * 127.1 + j * 311.7) * 43758.5453; return s - Math.floor(s); };
  const xi = Math.floor(x), zi = Math.floor(z), xf = x - xi, zf = z - zi;
  const u = xf * xf * (3 - 2 * xf), v = zf * zf * (3 - 2 * zf);
  const a = h(xi, zi), b = h(xi + 1, zi), c = h(xi, zi + 1), d = h(xi + 1, zi + 1);
  return (a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v) * 2 - 1;
}

/**
 * Dôme en grille polaire : 40 anneaux × 160 secteurs. Profil (1 − t²)^0,45 (bord raide, comme une mousse qui dépasse du
 * verre), bosses de deux fréquences nulles au bord (la mousse touche le buvant tout autour).
 */
function headGeometry(o: FoamHeadOptions): BufferGeometry {
  const RINGS = 40, SEG = 160;
  const pos: number[] = [], idx: number[] = [];
  const height = (x: number, z: number, t: number): number => {
    const prof = Math.pow(Math.max(0, 1 - t * t), 0.45);
    const bumps = 0.22 * valueNoise(x * 28, z * 28) + 0.08 * valueNoise(x * 90 + 17, z * 90 - 5);
    return o.y + o.dome * (prof + bumps * (1 - Math.pow(t, 6)));
  };
  pos.push(0, height(0, 0, 0), 0);
  for (let i = 1; i <= RINGS; i++) {
    const t = i / RINGS, r = o.radius * t;
    for (let j = 0; j < SEG; j++) {
      const a = (j / SEG) * Math.PI * 2, x = r * Math.cos(a), z = r * Math.sin(a);
      pos.push(x, height(x, z, t), z);
    }
  }
  for (let j = 0; j < SEG; j++) idx.push(0, 1 + ((j + 1) % SEG), 1 + j);
  for (let i = 1; i < RINGS; i++) {
    const a0 = 1 + (i - 1) * SEG, a1 = 1 + i * SEG;
    for (let j = 0; j < SEG; j++) {
      const j1 = (j + 1) % SEG;
      idx.push(a0 + j, a0 + j1, a1 + j, a0 + j1, a1 + j1, a1 + j);
    }
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

export function createFoamHead(o: FoamHeadOptions): FoamHead {
  const color = uniform(o.color.clone());
  const mat = new MeshPhysicalNodeMaterial({ roughness: 0.62, metalness: 0, sheen: 1, sheenRoughness: 0.55, clearcoat: 0.45, clearcoatRoughness: 0.14 });
  mat.name = 'mousse';

  // Bulles du dessus : calottes (1 − F1²) de deux tailles ; F2 − F1 petit : creux entre deux bulles. Le relief et les
  // creux s'effacent quand une bulle couvre moins de ~2,5 px (pas de scintillement de loin).
  const p = positionLocal;
  const wB = mx_worley_noise_vec2(p.div(CELL_BIG)), wF = mx_worley_noise_vec2(p.div(CELL_FINE).add(vec3(13.7, 0, 5.1)));
  const foot = length(fwidth(positionWorld));
  const visB = float(1.0).sub(smoothstep(float(0.18), float(0.45), foot.div(CELL_BIG)));
  const visF = float(1.0).sub(smoothstep(float(0.18), float(0.45), foot.div(CELL_FINE)));
  // Grosses bulles par plaques (bruit lent) : une mousse crémeuse, fine partout, avec quelques zones plus ouvertes.
  const patch = smoothstep(float(-0.1), float(0.45), mx_noise_float(p.mul(9.0)));
  const capB = float(1.0).sub(wB.x.mul(wB.x)), capF = float(1.0).sub(wF.x.mul(wF.x));
  const h = capB.mul(CELL_BIG * 0.14).mul(visB).mul(patch).add(capF.mul(CELL_FINE * 0.2).mul(visF));
  const gap = float(1.0).sub(smoothstep(float(0.0), float(0.2), wB.y.sub(wB.x))).mul(visB).mul(patch)
    .add(float(1.0).sub(smoothstep(float(0.0), float(0.2), wF.y.sub(wF.x))).mul(visF).mul(0.5));
  mat.colorNode = color.mul(mix(float(1.0), float(0.84), clamp(gap, 0.0, 1.0)));

  // Relief : normale perturbée par les dérivées écran de la hauteur (méthode de Mikkelsen, comme BumpMapNode de three,
  // qui ne prend qu'une texture). Hauteur en unités de scène, repère vue.
  const dpdx = dFdx(positionView), dpdy = dFdy(positionView);
  const dHdx = dFdx(h), dHdy = dFdy(h);
  const r1 = cross(dpdy, normalView), r2 = cross(normalView, dpdx);
  const det = dot(dpdx, r1);
  const grad = sign(det).mul(r1.mul(dHdx).add(r2.mul(dHdy)));
  const bumped = normalize(abs(det).mul(normalView).sub(grad));
  mat.normalNode = bumped;
  mat.clearcoatNormalNode = bumped;
  mat.sheenNode = color;

  const mesh = new Mesh(headGeometry(o), mat);
  mesh.name = 'col de mousse';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return {
    mesh,
    setColor(c) { (color.value as Color).copy(c); },
    dispose() { mesh.geometry.dispose(); mat.dispose(); },
  };
}
