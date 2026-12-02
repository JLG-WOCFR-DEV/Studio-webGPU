// Canette de 33 cl (catégorie « Canettes » du studio) : corps en tour (fond bombé, anneau d'appui, col rétreint,
// sertissage, couvercle en cuvette), languette d'ouverture et rivet, matériaux aluminium et condensation.
// Le métal reçoit la surface mouillée de src/surface/WetGlass.ts (buée, givre, gouttes, coulures) par les mêmes nœuds
// que le verre (buildLayerNodes) : normale de l'eau, bord sombre et reflet des gouttes ; la buée y devient un voile mat.
//
// Deux finitions : « imprimée » (encres sur l'aluminium sous un vernis : les encres transparentes laissent voir le métal
// teinté, les encres opaques sont des pigments mats ; marque fictive « KRYO ») et « brute » (aluminium embouti-étiré,
// stries verticales d'étirage : reflets anisotropes). Couvercle et languette en tôle laminée (stries droites selon x).
//
// Bac à glaçons : bac rond en inox brossé et glaçons empilés autour de la canette, en un seul maillage (le verre de la
// scène, à l'ior de la glace) : le moteur ne voit pas un verre à travers un autre, un glaçon derrière un glaçon laisse
// voir le décor. Placement déterministe par carte de hauteur (chaque glaçon tombe au point le plus bas parmi des essais).
//
// Unités : échelle du studio, 1 unité = 25 cm (mesures réelles en millimètres × MM).
/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  BufferAttribute, BufferGeometry, CanvasTexture, Color, ExtrudeGeometry, LatheGeometry, MeshPhysicalNodeMaterial, NoColorSpace,
  Path, Quaternion, RepeatWrapping, SRGBColorSpace, Shape, Vector2, Vector3, Matrix4,
} from 'three/webgpu';
import * as TSLm from 'three/tsl';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { buildLayerNodes, type GlassSurfaceInputs } from '../glass/surface.js';

type U = any;
const {
  uv, vec2, vec3, vec4, float, texture, mix, smoothstep, max, length, dot, clamp, abs, positionLocal,
  normalView, normalLocal, modelViewMatrix, mx_noise_float, materialRoughness,
} = TSLm as U;

/** Un millimètre réel en unités du studio (1 unité = 25 cm). */
export const MM = 0.004;

/** Finition du corps : encres sous vernis, ou aluminium brut. */
export type CanFinish = 'imprimee' | 'brute';

/**
 * Profil extérieur d'une canette de 33 cl (r, y en mm, du centre du fond au centre du couvercle) : dôme du fond,
 * anneau d'appui (r 24,8), fond conique, corps de 66,2 mm, col rétreint, sertissage (bourrelet à 115,8 mm), paroi de
 * cuvette (chuck wall, légèrement conique), gorge de renfort en U (countersink, 6,7 mm sous le sertissage), rayon du
 * panneau, marche de renfort (r 19,5) et panneau central (4,7 mm sous le sertissage).
 */
const CAN_PROFILE: readonly [number, number][] = [
  [0, 10.0], [8, 9.5], [15, 7.8], [20, 5.0], [23.0, 2.0], [24.0, 0.5], [24.8, 0.0], [25.7, 0.4],
  [27.6, 1.9], [30.6, 4.7], [32.5, 7.4], [33.1, 10.0], [33.1, 14.0], [33.1, 97.5],
  [32.7, 100.4], [31.0, 103.6], [29.0, 106.8], [27.6, 109.6], [27.1, 111.8],
  [27.3, 113.0], [28.0, 114.2], [28.25, 115.1], [27.9, 115.65], [27.3, 115.85], [26.6, 115.65], [26.2, 115.0],
  [25.9, 113.5], [25.5, 111.5], [25.15, 110.0], [24.95, 109.3], [24.6, 109.1], [24.2, 109.15], [23.95, 109.5],
  [23.7, 110.2], [23.3, 110.6], [22.6, 110.8], [20.2, 110.8], [19.6, 111.05], [19.0, 111.1], [0, 111.1],
];
/** Hauteurs (mm) : début et fin de l'impression (fond conique → col), panneau central du couvercle. */
const PRINT_Y0 = 8.0, PRINT_Y1 = 104.5, LID_Y = 111.1;
/** Échantillonnage du profil : corps (jusqu'au haut du col), sertissage et cuvette (fins), panneau central (plat). */
const N_BODY = 400, N_RIM = 220, N_PANEL = 24, SEGMENTS = 240;

/** Coupe des coins de Chaikin (extrémités fixes) : arrondit les raccords sans dépasser le polygone. */
function chaikin(pts: Vector2[], iterations: number): Vector2[] {
  let p = pts;
  for (let k = 0; k < iterations; k++) {
    const q: Vector2[] = [p[0]!.clone()];
    for (let i = 0; i < p.length - 1; i++) {
      const a = p[i]!, b = p[i + 1]!;
      q.push(a.clone().lerp(b, 0.25), a.clone().lerp(b, 0.75));
    }
    q.push(p[p.length - 1]!.clone());
    p = q;
  }
  return p;
}

/**
 * Rééchantillonnage par tronçons à pas d'arc constant dans chaque tronçon (`cuts` : abscisses de fin, `counts` : points
 * par tronçon) ; renvoie aussi l'abscisse normalisée de chaque point (uv.y = abscisse curviligne, comme bottle.ts).
 */
function resample(dense: Vector2[], cuts: number[], counts: number[]): { pts: Vector2[]; v: number[] } {
  const acc = [0];
  for (let i = 1; i < dense.length; i++) acc.push(acc[i - 1]! + dense[i]!.distanceTo(dense[i - 1]!));
  const total = acc[acc.length - 1]!, pts: Vector2[] = [], v: number[] = [];
  let s0 = 0, i = 1;
  cuts.forEach((s1, k) => {
    const n = counts[k]!, last = k === cuts.length - 1;
    for (let j = 0; j < n; j++) {
      const s = s0 + ((s1 - s0) * j) / (last ? n - 1 : n);
      while (i < dense.length - 1 && acc[i]! < s) i++;
      const t = (s - acc[i - 1]!) / Math.max(1e-9, acc[i]! - acc[i - 1]!);
      pts.push(dense[i - 1]!.clone().lerp(dense[i]!, Math.min(1, Math.max(0, t))));
      v.push(s / total);
    }
    s0 = s1;
  });
  return { pts, v };
}

/** Abscisse curviligne du premier point de `dense` (après `from`) qui vérifie `test`. */
function arcAt(dense: readonly Vector2[], test: (p: Vector2) => boolean, from = 0): number {
  let s = 0;
  for (let i = 1; i < dense.length; i++) {
    s += dense[i]!.distanceTo(dense[i - 1]!);
    if (i >= from && test(dense[i]!)) return s;
  }
  return s;
}

/** v (abscisse normalisée) du premier point du profil, après l'indice `from`, dont la hauteur atteint `y`. */
function vAtHeight(pts: readonly Vector2[], v: readonly number[], y: number, from = 0): number {
  for (let j = from; j < pts.length; j++) if (pts[j]!.y >= y) return v[j]!;
  return 1;
}

export interface Can {
  /** Corps (tour fermé, UV : u = angle / 2π, v = abscisse curviligne normalisée). */
  readonly body: BufferGeometry;
  /** Languette et rivet (repère du corps). */
  readonly tab: BufferGeometry;
  /** Hauteur et rayon du corps (unités). */
  readonly height: number;
  readonly radius: number;
  /** Bande imprimée en v (bas, haut) et début du couvercle (v du sommet du sertissage). */
  readonly printV: readonly [number, number];
  readonly lidV: number;
  /** Hauteur du panneau du couvercle (unités). */
  readonly lidY: number;
}

/**
 * Canette : corps en tour (644 points, 240 segments ; pas de 0,5 mm sur le corps, 0,1 mm au sertissage et dans la
 * cuvette), languette et rivet. UV : v = abscisse curviligne (pas variable). Tangentes explicites (le repère tiré des
 * dérivées d'UV dégénère au centre du couvercle, où u est un angle : reflets anisotropes en pétales) : le long du tour
 * sur le corps et le sertissage, fixe (axe z) sur le panneau, dont les stries de laminage suivent l'axe x.
 */
export function createCan(): Can {
  const poly = CAN_PROFILE.map(([r, y]) => new Vector2(r * MM, y * MM));
  const dense = chaikin(poly, 4);
  const iNeck = dense.findIndex((p) => p.y >= 108 * MM);
  const sNeck = arcAt(dense, (p) => p.y >= 108 * MM);
  const sPanel = arcAt(dense, (p) => p.x <= 18.6 * MM, iNeck);
  const sEnd = arcAt(dense, () => false);
  const { pts, v } = resample(dense, [sNeck, sPanel, sEnd], [N_BODY, N_RIM, N_PANEL]);
  pts[0]!.x = 0; pts[pts.length - 1]!.x = 0;
  const body = new LatheGeometry(pts, SEGMENTS);
  body.name = 'canette';
  // Bande imprimée : du fond conique (après l'anneau d'appui) au col ; le couvercle commence au sommet du sertissage.
  const ring = pts.findIndex((p) => p.x > 30 * MM);
  const top = pts.reduce((best, p, j) => (p.y > pts[best]!.y ? j : best), 0);
  const n = pts.length, uvs = body.attributes.uv!, nor = body.attributes.normal!;
  const tan = new Float32Array(uvs.count * 4);
  for (let i = 0; i <= SEGMENTS; i++) {
    const phi = (i / SEGMENTS) * 2 * Math.PI, cx = Math.cos(phi), cz = -Math.sin(phi);
    for (let j = 0; j < n; j++) {
      const k = i * n + j;
      uvs.setY(k, v[j]!);
      let tx = cx, ty = 0, tz = cz;
      const ny = nor.getY(k);
      if (j > top && ny > 0.9) {
        // panneau : z projeté sur le plan tangent, fondu depuis la tangente du tour dans les flancs de la cuvette
        const nx = nor.getX(k), nz = nor.getZ(k), px = -nz * nx, py = -nz * ny, pz = 1 - nz * nz;
        const pl = Math.hypot(px, py, pz) || 1, w = Math.min(1, Math.max(0, (ny - 0.9) / 0.08));
        tx = cx + (px / pl - cx) * w; ty = (py / pl) * w; tz = cz + (pz / pl - cz) * w;
        const l = Math.hypot(tx, ty, tz) || 1; tx /= l; ty /= l; tz /= l;
      }
      tan.set([tx, ty, tz, 1], k * 4);
    }
  }
  body.setAttribute('tangent', new BufferAttribute(tan, 4));
  const tab = createTab(LID_Y * MM);
  return {
    body, tab, height: 115.8 * MM, radius: 33.1 * MM,
    printV: [vAtHeight(pts, v, PRINT_Y0 * MM, ring), vAtHeight(pts, v, PRINT_Y1 * MM, ring)], lidV: v[top]!,
    lidY: LID_Y * MM,
  };
}

/**
 * Languette (mm, dans le plan du couvercle ; rivet à l'origine, nez vers +x au-dessus de l'opercule, anneau vers −x) :
 * contour arrondi, grand trou de doigt, fente en arc autour du rivet (côté nez), bords roulés (biseau arrondi : la tôle
 * de 0,3 mm paraît 0,8 mm au bord) ; tête de rivet en dôme aplati. Languette à plat : le puits du doigt est dans le
 * panneau (lidRelief) ; plier les faces du dessus, triangulées en grandes pièces, les facetterait.
 * Normales lissées sauf aux arêtes vives (> 50°) ; tangente fixe (axe z) : stries de laminage le long de la languette.
 */
function createTab(lidY: number): BufferGeometry {
  const s = new Shape();
  const nose = 4.8, ring = 6.2, ax = Math.asin((ring - nose) / 15);   // côtés tangents aux deux arcs (centres 15 mm)
  s.absarc(6, 0, nose, -Math.PI / 2 + ax, Math.PI / 2 - ax, false);
  s.absarc(-9, 0, ring, Math.PI / 2 - ax, (3 * Math.PI) / 2 + ax, false);
  s.closePath();
  // Trous rétrécis de bevelSize à mi-épaisseur par le biseau : fente de 1,3 mm au dessin, 0,7 mm visible.
  const hole = new Path();
  hole.absellipse(-9.7, 0, 4.1, 3.6, 0, 2 * Math.PI, false, 0);
  const slot = new Path();
  slot.absarc(0, 0, 4.3, -1.9, 1.9, false);
  slot.absarc(0, 0, 3.0, 1.9, -1.9, true);
  slot.closePath();
  s.holes.push(hole, slot);
  const plate = new ExtrudeGeometry(s, { depth: 0.3, bevelEnabled: true, bevelThickness: 0.25, bevelSize: 0.3, bevelSegments: 4, curveSegments: 40 });
  plate.rotateX(-Math.PI / 2);   // plan (x, y) de la forme → plan (x, −z) du couvercle, épaisseur vers +y
  plate.translate(0, 0.27, 0);
  // Tête du rivet : dôme aplati r 2,1 mm, 0,45 mm au-dessus de la languette (dessus à 0,82 mm).
  const dome = [[2.1, 0.78], [2.05, 0.9], [1.85, 1.04], [1.4, 1.16], [0.8, 1.23], [0, 1.25]].map(([r, y]) => new Vector2(r, y));
  const rivet = new LatheGeometry(dome, 40).toNonIndexed();
  plate.deleteAttribute('uv'); plate.deleteAttribute('normal'); rivet.deleteAttribute('uv'); rivet.deleteAttribute('normal');
  const merged = mergeGeometries([plate, rivet]);   // ExtrudeGeometry est déjà sans index
  if (!merged) throw new Error('canette : fusion de la languette impossible');
  merged.scale(MM, MM, MM);
  merged.translate(0, lidY, 0);
  const g = toCreasedNormals(merged, (50 * Math.PI) / 180);
  // Faces du dessus et du dessous : normale exacte. Lissées avec la première facette du biseau (≈ 10°), les sommets du
  // contour penchaient et la pente s'étalait sur les grands triangles de la face (éventails visibles sur le métal).
  const gp = g.attributes.position!, gn = g.attributes.normal!, a = new Vector3(), b = new Vector3(), c = new Vector3();
  for (let i = 0; i < gp.count; i += 3) {
    a.fromBufferAttribute(gp, i); b.fromBufferAttribute(gp, i + 1); c.fromBufferAttribute(gp, i + 2);
    const ny = b.sub(a).cross(c.sub(a)).normalize().y;
    if (Math.abs(ny) > 0.999) for (let k = 0; k < 3; k++) gn.setXYZ(i + k, 0, Math.sign(ny), 0);
  }
  const tan = new Float32Array(g.attributes.position!.count * 4);
  for (let i = 0; i < tan.length; i += 4) tan.set([0, 0, 1, 1], i);
  g.setAttribute('tangent', new BufferAttribute(tan, 4));
  g.name = 'canette.languette';
  return g;
}

// ------------------------------------------------------------------------------------------------ impression

const PRINT_W = 2048, PRINT_H = 1024;

/**
 * Impression du corps (marque fictive « KRYO ») : deux toiles de même dessin. Couleur (sRGB) : teinte des encres.
 * Masque (canal r) : 1 = encre opaque (pigment, mat), 0 = encre transparente (le métal teinté reste visible, brillant).
 * u = 0 fait face aux plans de la chorégraphie : le logo y est centré (dessiné de part et d'autre de la couture).
 */
function createPrint(): { color: CanvasTexture; mask: CanvasTexture } {
  const mk = (): CanvasRenderingContext2D => {
    const c = document.createElement('canvas');
    c.width = PRINT_W; c.height = PRINT_H;
    const ctx = c.getContext('2d');
    if (!ctx) throw new Error('canette : contexte 2D indisponible');
    return ctx;
  };
  const col = mk(), msk = mk();
  /** Dessine `draw` sur les deux toiles : teinte `style` sur la couleur, opaque (blanc) ou métal (noir) sur le masque. */
  const layer = (style: string | CanvasGradient, opaque: boolean, draw: (c: CanvasRenderingContext2D) => void, stroke = false): void => {
    for (const [c, s] of [[col, style], [msk, opaque ? '#ffffff' : '#000000']] as const) {
      c.save();
      if (stroke) c.strokeStyle = s; else c.fillStyle = s;
      draw(c);
      c.restore();
    }
  };
  /** Répète un dessin centré en x de part et d'autre de la couture (x − W, x, x + W). */
  const wrapX = (x: number, f: (c: CanvasRenderingContext2D, x: number) => void) => (c: CanvasRenderingContext2D) => {
    for (const dx of [-PRINT_W, 0, PRINT_W]) f(c, x + dx);
  };

  // Fond : bleu métallisé (encre transparente), plus sombre vers le bas.
  const g = col.createLinearGradient(0, 0, 0, PRINT_H);
  g.addColorStop(0, '#3a78f0'); g.addColorStop(0.55, '#1f56c8'); g.addColorStop(1, '#0f2f86');
  layer(g, false, (c) => c.fillRect(0, 0, PRINT_W, PRINT_H));
  // Cristaux de glace : hexagones plus clairs, toujours en encre transparente (reflets du métal à travers).
  layer('#5b95ff', false, (c) => {
    c.lineWidth = 5;
    for (let j = 0; j < 7; j++) for (let i = 0; i < 18; i++) {
      const x = i * 118 + (j % 2) * 59, y = 120 + j * 120, r = 34 + ((i * 7 + j * 3) % 5) * 6;
      c.beginPath();
      for (let k = 0; k <= 6; k++) { const a = (k / 6) * Math.PI * 2 + 0.5; c.lineTo(x + r * Math.cos(a), y + r * Math.sin(a)); }
      c.stroke();
    }
  }, true);
  // Haut (col) : bande argentée (métal presque nu), filet rouge opaque.
  layer('#d4d9e0', false, (c) => c.fillRect(0, 0, PRINT_W, 86));
  layer('#d7262e', true, (c) => c.fillRect(0, 86, PRINT_W, 14));
  // Vague blanche opaque, puis filet rouge, sur tout le tour (période entière : continue à la couture).
  const wave = (y0: number, amp: number, thick: number, phase: number) => (c: CanvasRenderingContext2D) => {
    c.beginPath();
    for (let x = 0; x <= PRINT_W; x += 16) c.lineTo(x, y0 + amp * Math.sin((x / PRINT_W) * 4 * Math.PI + phase));
    for (let x = PRINT_W; x >= 0; x -= 16) c.lineTo(x, y0 + thick + amp * 0.7 * Math.sin((x / PRINT_W) * 4 * Math.PI + phase + 0.5));
    c.closePath(); c.fill();
  };
  layer('#f3f5f8', true, wave(640, 60, 110, 0.4));
  layer('#d7262e', true, wave(780, 50, 24, 0.9));
  // Logo : « KRYO » blanc à contour bleu nuit, incliné, centré sur u = 0 et u = 0,5.
  const logo = (c: CanvasRenderingContext2D, x: number, outline: boolean): void => {
    c.save();
    c.translate(x, 480); c.rotate(-0.08);
    c.font = 'italic 900 220px "Arial Black", "Segoe UI Black", Impact, sans-serif';
    c.textAlign = 'center'; c.textBaseline = 'middle';
    if (outline) { c.lineWidth = 20; c.lineJoin = 'round'; c.strokeText('KRYO', 0, 0); } else c.fillText('KRYO', 0, 0);
    c.restore();
  };
  for (const x0 of [0, PRINT_W / 2]) {
    layer('#0c2466', true, wrapX(x0, (c, x) => logo(c, x, true)), true);
    layer('#ffffff', true, wrapX(x0, (c, x) => logo(c, x, false)));
    layer('#ffffff', true, wrapX(x0, (c, x) => {
      c.font = '700 54px "Segoe UI", Arial, sans-serif'; c.textAlign = 'center';
      c.fillText('C O L A   G L A C É E', x, 330);
    }));
    layer('#0c2466', true, wrapX(x0, (c, x) => {
      c.font = '800 46px "Segoe UI", Arial, sans-serif'; c.textAlign = 'center';
      c.fillText('33 cl', x + 220, 735);
    }));
  }
  // Côtés : mentions (pavé blanc) à u = 0,25, code-barres à u = 0,75.
  layer('#f3f5f8', true, (c) => c.fillRect(PRINT_W / 4 - 120, 150, 240, 300));
  layer('#1b2a4a', true, (c) => {
    c.font = '600 20px "Segoe UI", Arial, sans-serif';
    ['VALEURS FICTIVES', 'pour 100 ml', 'énergie  —', 'sucres  —', 'marque inventée', 'rendu de test'].forEach((t, i) => c.fillText(t, PRINT_W / 4 - 100, 200 + i * 40));
  });
  layer('#f3f5f8', true, (c) => c.fillRect((3 * PRINT_W) / 4 - 90, 860, 180, 110));
  layer('#111111', true, (c) => {
    let x = (3 * PRINT_W) / 4 - 76, k = 7;
    while (x < (3 * PRINT_W) / 4 + 76) { const w = 2 + (k % 4) * 2; c.fillRect(x, 872, w, 74); x += w + 2 + (k % 3) * 2; k = (k * 13 + 5) % 31; }
  });
  // Bas : bande bleu nuit métallisée.
  layer('#0a1f5c', false, (c) => c.fillRect(0, PRINT_H - 60, PRINT_W, 60));

  const tex = (ctx: CanvasRenderingContext2D, name: string, srgb: boolean): CanvasTexture => {
    const t = new CanvasTexture(ctx.canvas);
    t.name = name;
    t.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
    t.wrapS = RepeatWrapping;
    t.anisotropy = 8;
    t.needsUpdate = true;
    return t;
  };
  return { color: tex(col, 'canette.encre', true), mask: tex(msk, 'canette.masque', false) };
}

// ------------------------------------------------------------------------------------------------ matériaux

/** Aluminium (F0 linéaire) et inox brossé. */
const ALU: [number, number, number] = [0.913, 0.922, 0.924];
const STEEL: [number, number, number] = [0.62, 0.61, 0.59];

/**
 * Stries de laminage de la tôle du couvercle et de la languette (le long de l'axe x local), en mm : deux octaves de
 * bruit étiré (périodes 0,33 et 0,11 mm en travers), chacune effacée quand le pixel couvre plus d'une demi-période
 * (sinon moiré). `lost` : part effacée, rendue en rugosité (les stries trop fines pour l'écran élargissent le lobe).
 */
function rollingGrain(): { g: U; lost: U } {
  const P = positionLocal.div(MM);
  const fw = length(P.fwidth());
  const octave = (across: number, along: number) => ({
    n: mx_noise_float(vec3(P.x.mul(along), P.z.mul(across), P.y.mul(across))),
    w: smoothstep(float(0.6), float(0.2), fw.mul(across)),
  });
  const a = octave(3, 0.08), b = octave(9, 0.25);
  return {
    g: a.n.mul(a.w).mul(0.6).add(b.n.mul(b.w).mul(0.4)),
    lost: a.w.oneMinus().mul(0.6).add(b.w.oneMinus().mul(0.4)),
  };
}

/** Distance signée à une capsule inégale (axe y de 0 à h, rayons r1 en bas, r2 en haut ; Quilez). */
function sdUnevenCapsule(p: U, r1: number, r2: number, h: number): U {
  const b = (r1 - r2) / h, a = Math.sqrt(1 - b * b);
  const q = vec2(abs(p.x), p.y);
  const k = dot(q, vec2(-b, a));
  return k.lessThan(0).select(length(q).sub(r1), k.greaterThan(a * h).select(length(q.sub(vec2(0, h))).sub(r2), dot(q, vec2(a, b)).sub(r1)));
}

/**
 * Relief du panneau central (mm, fonction de Q = (x, z) local en mm) : opercule (capsule inégale de x = 2,5 à 18 mm,
 * largeur 8 → 11,6 mm) légèrement bombé et cerné de sa ligne de rupture (gorge de 0,2 mm, 0,1 mm de creux), puits du
 * doigt sous l'anneau de la languette (−0,4 mm), bossage du rivet (+0,3 mm). Largeurs bornées par le pas du pixel `fw`
 * (amplitude réduite d'autant) : une gorge plus fine que le pixel ne crénèle pas.
 */
function lidRelief(Q: U, fw: U): U {
  const groove = (d: U, w: number): U => { const we = max(float(w), fw.mul(1.5)); return smoothstep(we, float(0), abs(d)).mul(float(w).div(we)); };
  const inside = (d: U, w: number): U => { const we = max(float(w), fw); return smoothstep(we, we.negate(), d); };
  const dTear = sdUnevenCapsule(vec2(Q.y, Q.x.sub(6.5)), 4.0, 5.8, 5.7);
  const wa = Q.sub(vec2(-14.5, 0)), wb = vec2(6.5, 0);
  const dWell = length(wa.sub(wb.mul(clamp(dot(wa, wb).div(dot(wb, wb)), 0, 1)))).sub(5.0);
  const h = groove(dTear, 0.2).mul(-0.1)
    .add(inside(dTear.add(0.5), 0.4).mul(0.08))
    .add(inside(dWell, 1.0).mul(-0.4))
    .add(inside(length(Q).sub(2.6), 0.5).mul(0.3));
  return h.mul(smoothstep(float(19.0), float(18.4), length(Q)));
}

/**
 * Stries d'un métal brossé : bruit étiré le long des stries, en coordonnées sur un cylindre de rayon 1 (pas de couture).
 * `vertical` : stries le long de l'axe (étirage du corps) ; sinon circulaires (bac tourné).
 */
function streaks(vertical: boolean): U {
  const p = positionLocal, r = max(length(p.xz), float(1e-4));
  const c = p.xz.div(r);
  const q = vertical ? vec3(c.x.mul(160), c.y.mul(160), p.y.mul(4)) : vec3(c.x.mul(3), c.y.mul(3), r.mul(900));
  return mx_noise_float(q).mul(0.6).add(mx_noise_float(q.mul(vec3(2.3, 2.3, 2.3))).mul(0.4));
}

export interface CanMaterials {
  body: MeshPhysicalNodeMaterial;
  tab: MeshPhysicalNodeMaterial;
  /**
   * Impression cuite pour le lancer de rayons (pathtracer.ts), qui ne lit pas les nœuds TSL : couleur et carte
   * métal / rugosité (convention glTF : G = rugosité, B = métal) sur tout l'UV du corps. Null : finition brute.
   */
  pathTracerMaps: { color: CanvasTexture; metalRough: CanvasTexture } | null;
  dispose(): void;
}

/**
 * Cuisson de l'impression pour le lancer de rayons, dans l'espace UV du corps (u autour, v le long du profil ; v = 1 en
 * haut de la toile, flipY) : hors de la bande imprimée [v0, v1], aluminium (couvercle lisse au-dessus de `lidV`) ;
 * dans la bande, l'encre, et métal = 1 − opacité, rugosité de 0,22 (métal sous vernis) à 0,5 (encre opaque), comme
 * le shader de createCanMaterials.
 */
function bakePrintMaps(print: { color: CanvasTexture; mask: CanvasTexture }, v0: number, v1: number, lidV: number):
  { color: CanvasTexture; metalRough: CanvasTexture } {
  const W = PRINT_W, H = Math.min(4096, Math.ceil(PRINT_H / Math.max(1e-3, v1 - v0)));
  const row = (v: number): number => Math.round((1 - v) * H);
  const mk = (): CanvasRenderingContext2D => {
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    return c.getContext('2d', { willReadFrequently: true })!;
  };
  const col = mk(), mr = mk();
  const top = row(v1), band = Math.max(1, row(v0) - top);
  col.fillStyle = new Color(...ALU).getStyle();
  col.fillRect(0, 0, W, H);
  col.drawImage(print.color.image as CanvasImageSource, 0, top, W, band);
  // Métal / rugosité : aluminium du corps (rugosité 0,24), couvercle plus lisse (0,12) ; bande : d'après le masque.
  mr.fillStyle = `rgb(0, ${Math.round(0.24 * 255)}, 255)`;
  mr.fillRect(0, 0, W, H);
  mr.fillStyle = `rgb(0, ${Math.round(0.12 * 255)}, 255)`;
  mr.fillRect(0, 0, W, row(lidV));
  const tmp = mk();
  tmp.drawImage(print.mask.image as CanvasImageSource, 0, 0, W, band);
  const px = tmp.getImageData(0, 0, W, band);
  for (let i = 0; i < px.data.length; i += 4) {
    const o = px.data[i]! / 255;
    px.data[i] = 0;
    px.data[i + 1] = Math.round((0.22 + 0.28 * o) * 255);
    px.data[i + 2] = Math.round((1 - o) * 255);
    px.data[i + 3] = 255;
  }
  mr.putImageData(px, 0, top);
  const tex = (c: CanvasRenderingContext2D, name: string, srgb: boolean): CanvasTexture => {
    const t = new CanvasTexture(c.canvas);
    t.name = name;
    t.colorSpace = srgb ? SRGBColorSpace : NoColorSpace;
    t.wrapS = RepeatWrapping;
    t.needsUpdate = true;
    return t;
  };
  return { color: tex(col, 'canette.rt.couleur', true), metalRough: tex(mr, 'canette.rt.metal-rugosite', false) };
}

/**
 * Matériaux de la canette. `wet` : surface mouillée (WetGlass.inputs) posée sur le métal, ou null (canette sèche).
 * - Impression : couleur = teinte de l'encre ; métal = 1 − opacité de l'encre ; vernis (clearcoat) sur la bande.
 * - Hors impression (fond, col) et finition brute : aluminium, stries d'étirage, reflets anisotropes perpendiculaires
 *   aux stries.
 * - Couvercle : sertissage et cuvette lisses ; panneau en tôle laminée (rollingGrain) sous un vernis léger (finition
 *   imprimée) ; relief du panneau (lidRelief : opercule, ligne de rupture, puits du doigt, bossage du rivet).
 * - Eau : normale des gouttes (aussi celle du vernis : les gouttes accrochent un reflet net), bord sombre, reflet des
 *   gouttes (émissif) ; buée = voile mat clair qui remplace le métal (opacité de la buée).
 */
export function createCanMaterials(can: Can, finish: CanFinish, wet: GlassSurfaceInputs | null): CanMaterials {
  const p = uv();
  const printed = finish === 'imprimee';
  const [v0, v1] = can.printV;
  const inPrint = printed ? smoothstep(float(v0), float(v0 + 0.002), p.y).mul(smoothstep(float(v1 - 0.002), float(v1), p.y).oneMinus()).toVar('canPrint') : float(0);
  const onLid = smoothstep(float(can.lidV), float(can.lidV + 0.002), p.y).toVar('canLid');
  // Panneau (plat) du couvercle : tôle laminée ; ailleurs sur le couvercle (sertissage, cuvette) : métal roulé, lisse.
  const flat = smoothstep(float(0.9), float(0.98), normalLocal.y).mul(onLid).toVar('canFlat');
  const print = printed ? createPrint() : null;
  const pathTracerMaps = print ? bakePrintMaps(print, v0, v1, can.lidV) : null;

  // Base : aluminium strié, ou impression.
  const alu = vec3(...ALU);
  const bodyStreak = streaks(true).toVar('canStreakV');
  const grain = rollingGrain(), lidGrain = grain.g.toVar('canGrain');
  const bodyRough = float(printed ? 0.24 : 0.16).add(bodyStreak.mul(0.06));
  const lidRough = mix(float(0.11), float(0.13).add(lidGrain.mul(0.04)).add(grain.lost.mul(0.03)), flat);
  let color: U = alu.mul(float(1).add(mix(bodyStreak.mul(0.025), lidGrain.mul(0.03).mul(flat), onLid)));
  let metal: U = float(1);
  let rough: U = mix(bodyRough, lidRough, onLid);
  if (print) {
    const tc = vec2(p.x, p.y.sub(v0).div(v1 - v0)).toVar('canTc');
    const ink = texture(print.color, tc).rgb;
    const opaque = texture(print.mask, tc).r.toVar('canOpaque');
    color = mix(color, ink, inPrint);
    metal = mix(float(1), opaque.oneMinus(), inPrint);
    rough = mix(rough, mix(float(0.22).add(bodyStreak.mul(0.04)), float(0.5), opaque), inPrint);
  }
  // Anisotropie (repère des tangentes explicites de createCan : tour sur le corps et le sertissage, axe z sur le
  // panneau). Corps : stries verticales → reflets étirés le long du tour ; sertissage roulé : le long du profil ;
  // panneau laminé (stries selon x) : le long de z. Sous l'impression, l'encre et le vernis la gomment en grande partie.
  const lidAniso = mix(vec2(0, 0.3), vec2(0.3, 0), flat);
  const aniso = mix(vec2(printed ? 0.35 : 0.75, 0), lidAniso, onLid).mul(inPrint.mul(0.7).oneMinus());

  // Relief du panneau central : normale par différences finies de lidRelief (espace objet, pas de 0,02 mm), filtrée
  // par le pas du pixel ; posée sur le panneau seulement (normale +y : le gradient s'y applique directement).
  const Q = positionLocal.xz.div(MM).toVar('canLidQ');
  const fwQ = max(Q.x.fwidth(), Q.y.fwidth()).toVar('canLidFw');
  const e = 0.02, h0 = lidRelief(Q, fwQ);
  const grad = vec2(lidRelief(Q.add(vec2(e, 0)), fwQ).sub(h0), lidRelief(Q.add(vec2(0, e)), fwQ).sub(h0)).div(e).mul(onLid);
  const toView = (d: U): U => modelViewMatrix.mul(vec4(d, 0)).xyz;
  const gradView = toView(vec3(grad.x, 0, grad.y)).div(length(toView(vec3(0, 1, 0))));

  const body = new MeshPhysicalNodeMaterial({ metalness: 1, roughness: 0.25, clearcoat: printed ? 1 : 0, clearcoatRoughness: 0.06 });
  body.name = 'canette';
  // Vernis : bande imprimée, et vernis extérieur incolore du couvercle (reflet net, léger, sur le métal satiné).
  if (printed) body.clearcoatNode = max(inPrint, onLid.mul(0.35));

  let N: U = normalView;
  if (wet) {
    const ln = buildLayerNodes(wet, null);
    // Buée : voile mat clair (gouttelettes de 10–50 µm) ; plus il est dense, moins le métal reste visible. Le voile
    // garde la teinte de l'encre dessous (lumière renvoyée par le métal à travers l'eau) : un voile gris délavait le bleu.
    const veil = clamp(ln.fog.mul(wet.fogOpacity).mul(0.9), 0, 1).toVar('canVeil');
    const sheen = wet.fogSheen ? max(wet.fogSheen, wet.fogRoughness) : wet.fogRoughness;
    color = mix(color, mix(color, vec3(0.85, 0.88, 0.9), 0.55), veil).mul(ln.dark.mul(0.5).oneMinus());
    metal = metal.mul(veil.oneMinus());
    rough = max(rough, ln.fog.mul(sheen));
    N = ln.normalView;
    body.emissiveNode = ln.glint;
  }
  N = N.sub(gradView).normalize().toVar('canNormal');
  body.colorNode = color;
  body.metalnessNode = metal;
  body.roughnessNode = rough;
  body.anisotropyNode = aniso;
  body.normalNode = N;
  if (printed) body.clearcoatNormalNode = N;

  // Languette : même tôle laminée (stries le long de la languette, tangente z de createTab), un peu plus satinée.
  const tab = new MeshPhysicalNodeMaterial({ color: 0xffffff, metalness: 1, roughness: 0.2 });
  tab.name = 'canette.languette';
  const tabGrain = rollingGrain();
  tab.colorNode = vec3(...ALU).mul(float(1).add(tabGrain.g.mul(0.03)));
  tab.roughnessNode = materialRoughness.add(tabGrain.g.mul(0.05)).add(tabGrain.lost.mul(0.03));
  tab.anisotropyNode = vec2(0.4, 0);
  return {
    body, tab, pathTracerMaps,
    dispose() {
      body.dispose(); tab.dispose(); print?.color.dispose(); print?.mask.dispose();
      pathTracerMaps?.color.dispose(); pathTracerMaps?.metalRough.dispose();
    },
  };
}

// ------------------------------------------------------------------------------------------------ bac à glaçons

export interface IceTray {
  /** Bac (tour à paroi mince, rebord roulé) ; repère : fond extérieur en y = 0. */
  readonly tray: BufferGeometry;
  /** Glaçons fusionnés (même repère). */
  readonly ice: BufferGeometry;
  /** Fond intérieur du bac (y) : la canette y est posée. */
  readonly floorY: number;
  /** Nombre de glaçons. */
  readonly count: number;
}

/** Profil du bac (unités de scène) : fond, paroi évasée, rebord roulé, puis paroi et fond intérieurs (épaisseur 6 mm). */
const TRAY_PROFILE: readonly [number, number][] = [
  [0, 0], [0.38, 0], [0.396, 0.004], [0.403, 0.014], [0.452, 0.094], [0.461, 0.101], [0.466, 0.107],
  [0.462, 0.113], [0.454, 0.111], [0.446, 0.101], [0.397, 0.020], [0.388, 0.010], [0.37, 0.006], [0, 0.006],
];
const TRAY_FLOOR = 0.006;
/** Rayon intérieur du bac à la hauteur y (paroi évasée, de 0,397 en y = 0,02 à 0,446 en y = 0,101). */
export const trayInner = (y: number): number => 0.397 + (Math.min(Math.max(y, 0.02), 0.101) - 0.02) * (0.049 / 0.081);
const TRAY_RIM = 0.101;

/** Générateur déterministe (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Glaçon de taille `s` : cube arrondi un peu irrégulier (côtés de 0,85 à 1,05 s), surface fondue (déplacement le long
 * de la normale, fonction de la position seule : les sommets dupliqués des arêtes bougent ensemble).
 */
function iceCube(s: number, rand: () => number): BufferGeometry {
  const g = new RoundedBoxGeometry(s, s * (0.85 + 0.1 * rand()), s * (0.92 + 0.13 * rand()), 3, s * (0.14 + 0.06 * rand()));
  const pos = g.attributes.position!, nor = g.attributes.normal!;
  const ph = [rand(), rand(), rand(), rand()].map((x) => x * 6.283);
  const k = 18 / s, a = 0.025 * s;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const d = a * (Math.sin(k * x + ph[0]!) * Math.sin(k * 0.8 * y + ph[1]!) + 0.6 * Math.sin(k * 1.3 * z + ph[2]!) * Math.cos(k * 0.7 * x + ph[3]!));
    pos.setXYZ(i, x + nor.getX(i) * d, y + nor.getY(i) * d, z + nor.getZ(i) * d);
  }
  return g;
}

export function createIceCube(size: number, seed: number): BufferGeometry {
  return iceCube(size, rng(seed));
}

/**
 * Bac et glaçons autour d'une canette de rayon `canRadius` posée au centre. Chaque glaçon tombe au point le plus bas
 * parmi 28 essais (carte de hauteur 96², empreinte ≈ 0,6 s), s'y enfonce un peu (empilement), avec un lacet quelconque
 * et une inclinaison jusqu'à 26°. Au-dessus du rebord, le tas forme un cône (pente 1,2) ; il s'arrête à `maxHeight`.
 */
export function createIceTray(opts: { canRadius: number; seed?: number; count?: number; maxHeight?: number }): IceTray {
  const rand = rng(opts.seed ?? 7);
  const G = 96, EXT = 0.5, cell = (2 * EXT) / G;
  const H = new Float32Array(G * G).fill(TRAY_FLOOR);
  const at = (x: number, z: number): number => {
    const i = Math.min(G - 1, Math.max(0, Math.floor((x + EXT) / cell))), j = Math.min(G - 1, Math.max(0, Math.floor((z + EXT) / cell)));
    return j * G + i;
  };
  const footprint = (x: number, z: number, f: number): number[] => {
    const out: number[] = [];
    for (let dz = -f; dz <= f + 1e-9; dz += cell) for (let dx = -f; dx <= f + 1e-9; dx += cell) {
      if (dx * dx + dz * dz <= f * f) out.push(at(x + dx, z + dz));
    }
    return out;
  };
  const cubes: BufferGeometry[] = [];
  const count = opts.count ?? 90, maxH = opts.maxHeight ?? 0.11;
  const m = new Matrix4(), q = new Quaternion(), axis = new Vector3();
  for (let n = 0; n < count; n++) {
    const s = 0.095 + 0.03 * rand(), f = 0.32 * s;
    let best: { x: number; z: number; y: number } | null = null;
    for (let t = 0; t < 28; t++) {
      const a = rand() * 2 * Math.PI, r = Math.sqrt(rand()) * 0.46;
      const x = r * Math.sin(a), z = r * Math.cos(a);
      if (r < opts.canRadius + 0.42 * s) continue;
      let y = 0;
      for (const k of footprint(x, z, f)) y = Math.max(y, H[k]!);
      // dans le bac : paroi évasée ; au-dessus du rebord : tas conique
      const lim = y < TRAY_RIM ? trayInner(y + 0.5 * s) : trayInner(TRAY_RIM) - 0.02 - (y - TRAY_RIM) * 1.2;
      if (r + 0.55 * s > lim) continue;
      const score = y + 0.01 * rand();
      if (!best || score < best.y) best = { x, z, y };
    }
    if (!best || best.y > maxH) continue;
    const yc = best.y + 0.4 * s;
    const g = iceCube(s, rand);
    axis.set(rand() - 0.5, 0, rand() - 0.5).normalize();
    q.setFromAxisAngle(axis, 0.45 * rand()).multiply(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), rand() * 2 * Math.PI));
    m.compose(new Vector3(best.x, yc, best.z), q, new Vector3(1, 1, 1));
    g.applyMatrix4(m);
    // Le centre seul ne suffit pas : les coins d'un glaçon incliné passaient sous le fond et dans la canette (T87). On
    // relève le glaçon au-dessus du fond, on l'écarte de la canette le long du rayon, et on l'abandonne s'il sort du bac.
    const pos = g.attributes.position!;
    let minY = Infinity;
    for (let i = 0; i < pos.count; i++) minY = Math.min(minY, pos.getY(i));
    if (minY < TRAY_FLOOR + 0.001) g.translate(0, TRAY_FLOOR + 0.001 - minY, 0);
    const rc = Math.hypot(best.x, best.z), ux = best.x / rc, uz = best.z / rc;
    for (let it = 0; it < 4; it++) {
      let pen = 0;
      for (let i = 0; i < pos.count; i++) pen = Math.max(pen, opts.canRadius + 0.002 - Math.hypot(pos.getX(i), pos.getZ(i)));
      if (pen <= 0) break;
      g.translate(ux * pen, 0, uz * pen);
    }
    let outside = false, top = -Infinity, cx = 0, cz = 0;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i), r = Math.hypot(x, z);
      if (r > (y < TRAY_RIM ? trayInner(y) + 0.002 : 0.462) || r < opts.canRadius) outside = true;
      top = Math.max(top, y); cx += x; cz += z;
    }
    if (outside) continue;
    for (const k of footprint(cx / pos.count, cz / pos.count, f * 1.25)) H[k] = Math.max(H[k]!, top - 0.08 * s);
    cubes.push(g);
  }
  const ice = mergeGeometries(cubes);
  if (!ice) throw new Error('glaçons : fusion impossible');
  ice.name = 'glacons';
  ice.computeBoundingBox(); ice.computeBoundingSphere();
  const prof = chaikin(TRAY_PROFILE.map(([r, y]) => new Vector2(r, y)), 3);
  prof[0]!.x = 0; prof[prof.length - 1]!.x = 0;
  const tray = new LatheGeometry(prof, 160);
  tray.name = 'bac';
  return { tray, ice, floorY: TRAY_FLOOR, count: cubes.length };
}

/** Bac en inox brossé : stries circulaires de tournage, reflets anisotropes le long du rayon. */
export function createTrayMaterial(): MeshPhysicalNodeMaterial {
  const m = new MeshPhysicalNodeMaterial({ metalness: 1, roughness: 0.28 });
  m.name = 'bac';
  const s = streaks(false);
  m.colorNode = vec3(...STEEL).mul(float(1).add(s.mul(0.03)));
  m.roughnessNode = materialRoughness.add(s.mul(0.08));
  m.anisotropyNode = vec2(0, 0.6);
  return m;
}
