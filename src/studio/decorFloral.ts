// Décor « floral » : fleurs en suspension, façon campagne de parfum ou de mode. Fond de studio sans raccord (le sol
// remonte en arrondi en un fond lointain) rose poudré, lueur douce derrière l'objet (papier rétroéclairé), socle rond de
// plâtre ; autour de l'objet, des roses et des pivoines sans tige flottent à différentes profondeurs, avec des pétales
// isolés qui tournoient lentement et quelques pétales tombés au sol. Palette en camaïeu : ivoire, poudre, rose et
// quelques touches de carmin.
//
// Les fleurs sont procédurales : pétales en nappes creusées (coupe), cambrées (ouverture qui croît vers la pointe) et
// ondulées au bord, disposés en spirale (angle d'or) du cœur fermé aux pétales extérieurs retournés. Une géométrie par
// variété, partagée par les fleurs de même variété ; un matériau par couleur. Les fleurs flottent (houle lente, léger
// roulis, rotation sur leur axe) ; les pétales isolés dérivent et tournent sur eux-mêmes. Elles projettent leur ombre sur
// le fond et le sol (soleil bas de devant à gauche).
//
// Placement : hors de l'objet (≥ 0,5 de l'axe à sa hauteur) et du secteur avant droit où passent les plans rapprochés
// de la chorégraphie (main.ts) ; quelques fleurs au premier plan, sur les côtés, pour les plans larges (flou du mode
// caméra). Unités du studio, dessus du socle en `socleTop`.
import {
  BufferGeometry, Box3, CylinderGeometry, DoubleSide, Euler, Float32BufferAttribute, Mesh, MeshPhysicalNodeMaterial,
  MeshStandardNodeMaterial, Quaternion, Vector3, type Node,
} from 'three/webgpu';
import { attribute, color, length, materialColor, mix, positionWorld, sin, smoothstep, uv, vec2, vec3 } from 'three/tsl';
import { filteredNoise, reliefNormal } from './material-detail.js';
import { PEDESTAL, WALL_Z, type DecorContext, type DecorParts } from './decor.js';

type F = Node<'float'>;
const p = positionWorld;
const n01 = (x: F): F => x.mul(0.5).add(0.5);

/** Fond sans raccord : avant du sol, début de l'arrondi, rayon, haut du fond, demi-largeur (unités). */
const SWEEP = { front: 8, bend: -1.5, radius: 1.1, top: 7, half: 9 };
/** Rose poudré du fond, plâtre du socle (couleurs d'origine, teintables). */
const BACKDROP = '#e8c5bf', PLASTER = '#f1ddd7';
/** Couleurs des fleurs : pétale, puis cœur (base des pétales, plus soutenue). */
const BLOOMS = {
  ivoire: ['#f5ebe1', '#e8cfa8'], poudre: ['#ecb2b3', '#cf6f78'], rose: ['#dc7790', '#a8344f'], carmin: ['#9c1f36', '#4e0816'],
} as const;
type Bloom = keyof typeof BLOOMS;

/** Générateur pseudo-aléatoire reproductible (mulberry32) : même bouquet à chaque chargement. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Fond sans raccord : sol plat de l'avant jusqu'à `bend`, quart de cercle, puis fond vertical. Sommets dans le repère du
 * sol de createDecorSet (plan tourné de −π/2 en x, posé en z = WALL_Z + 5) : y local = WALL_Z + 5 − z monde, z local =
 * hauteur au-dessus du sol.
 */
function sweepGeometry(): BufferGeometry {
  const { front, bend, radius: R, top, half } = SWEEP;
  const flat = front - bend, arc = (R * Math.PI) / 2, total = flat + arc + top - R;
  const NX = 48, NS = 380;
  const pos: number[] = [], idx: number[] = [];
  for (let j = 0; j <= NS; j++) {
    const s = (j / NS) * total;
    let z: number, h: number;
    if (s <= flat) { z = front - s; h = 0; }
    else if (s <= flat + arc) { const a = (s - flat) / R; z = bend - R * Math.sin(a); h = R * (1 - Math.cos(a)); }
    else { z = bend - R; h = R + s - flat - arc; }
    for (let i = 0; i <= NX; i++) pos.push(-half + (2 * half * i) / NX, WALL_Z + 5 - z, h);
  }
  for (let j = 0; j < NS; j++) for (let i = 0; i < NX; i++) {
    const a = j * (NX + 1) + i, b = a + NX + 1;
    idx.push(a, a + 1, b, a + 1, b + 1, b);
  }
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  // Face avant vers le haut (z local) sur le sol plat ; sinon, retourner l'ordre des triangles.
  if (g.getAttribute('normal').getZ(0) < 0) {
    const index = g.getIndex()!;
    for (let k = 0; k < index.count; k += 3) { const t = index.getX(k + 1); index.setX(k + 1, index.getX(k + 2)); index.setX(k + 2, t); }
    g.computeVertexNormals();
  }
  return g;
}

/** Un pétale : longueur, demi-largeur, ouverture au pied et cambrure vers la pointe (rad), coupe, ondulation du bord. */
interface PetalSpec {
  length: number; width: number; open: number; curl: number; cup: number; ruffle: number;
  /** Azimut autour de l'axe de la fleur, distance du pied à l'axe, hauteur du pied. */
  yaw: number; radius: number; lift: number;
  seed: number;
  /** 0 au cœur, 1 pour les pétales extérieurs (attribut `petal` : cœur plus sombre et plus soutenu). */
  depth: number;
}

const SEG_U = 10, SEG_V = 14;
const GOLDEN = Math.PI * (3 - Math.sqrt(5));

/**
 * Nappe d'un pétale. Ligne médiane dans le plan (rayon, axe) : angle à l'axe `open + curl·v²` (le pétale se cambre vers
 * l'extérieur en montant). Bords relevés vers l'intérieur de la fleur (coupe en u²), ondulés. uv : (travers, long).
 */
function addPetal(pos: number[], uvs: number[], depth: number[], idx: number[], s: PetalSpec): void {
  const cy = Math.cos(s.yaw), sy = Math.sin(s.yaw);
  const start = pos.length / 3, ds = s.length / SEG_V;
  let r = s.radius, y = s.lift;
  for (let j = 0; j <= SEG_V; j++) {
    const v = j / SEG_V, th = s.open + s.curl * v * v;
    const nr = -Math.cos(th), ny = Math.sin(th);   // normale intérieure : vers l'axe et le haut
    // Contour : onglet étroit au pied, plus large vers 60 %, pointe arrondie.
    const half = s.width * (0.2 * (1 - v) + 0.8 * Math.sqrt(Math.sin(Math.PI * Math.min(1, v ** 1.3))));
    for (let i = 0; i <= SEG_U; i++) {
      const u = (i / SEG_U) * 2 - 1, x = u * half;
      const ruffle = s.ruffle * s.length * (u * u * Math.sin(7 * v + 4 * u + s.seed) + v ** 3 * Math.sin(9 * u + 1.7 * s.seed));
      const z = s.cup * u * u * half + ruffle;
      const pr = r + nr * z, py = y + ny * z;
      pos.push(cy * pr - sy * x, py, sy * pr + cy * x);
      uvs.push(i / SEG_U, v);
      depth.push(s.depth);
    }
    r += Math.sin(th) * ds; y += Math.cos(th) * ds;
  }
  for (let j = 0; j < SEG_V; j++) for (let i = 0; i < SEG_U; i++) {
    const a = start + j * (SEG_U + 1) + i, b = a + SEG_U + 1;
    idx.push(a, b, a + 1, a + 1, b, b + 1);
  }
}

/** Géométrie d'une fleur ou d'un pétale, centrée (la fleur tourne autour de son centre). */
function bloomGeometry(specs: PetalSpec[]): BufferGeometry {
  const pos: number[] = [], uvs: number[] = [], depth: number[] = [], idx: number[] = [];
  for (const s of specs) addPetal(pos, uvs, depth, idx, s);
  const g = new BufferGeometry();
  g.setAttribute('position', new Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new Float32BufferAttribute(uvs, 2));
  g.setAttribute('petal', new Float32BufferAttribute(depth, 1));
  g.setIndex(idx);
  g.computeVertexNormals();
  g.center();
  g.computeBoundingSphere();
  return g;
}

/** Rose : cœur serré en spirale, pétales qui s'ouvrent et se retournent vers l'extérieur. */
function roseGeometry(seed: number): BufferGeometry {
  const rand = rng(seed), n = 24, specs: PetalSpec[] = [];
  for (let i = 0; i < n; i++) {
    const k = i / (n - 1), j = () => 1 + (rand() - 0.5) * 0.2;
    const length = (0.07 + 0.1 * k) * j();
    specs.push({
      length, width: length * (0.5 + 0.2 * k), open: 0.05 + 1.15 * k ** 1.6 + (rand() - 0.5) * 0.12,
      curl: 0.1 + 1.1 * k ** 2.2, cup: 1.1 - 0.6 * k, ruffle: 0.03, yaw: i * GOLDEN + (rand() - 0.5) * 0.3,
      radius: 0.004 + 0.035 * k, lift: -0.035 * k, seed: rand() * 10, depth: k,
    });
  }
  return bloomGeometry(specs);
}

/** Pivoine : boule de nombreux pétales froissés au cœur, larges et creusés autour. */
function peonyGeometry(seed: number): BufferGeometry {
  const rand = rng(seed), n = 46, specs: PetalSpec[] = [];
  for (let i = 0; i < n; i++) {
    const k = i / (n - 1), j = () => 1 + (rand() - 0.5) * 0.3;
    const length = (0.08 + 0.13 * k) * j();
    specs.push({
      length, width: length * (0.55 + 0.25 * k), open: 0.25 + 1.0 * k ** 1.3 + (rand() - 0.5) * 0.3,
      curl: 0.2 + 0.5 * k, cup: 0.8, ruffle: 0.05 + 0.12 * (1 - k), yaw: i * GOLDEN + (rand() - 0.5) * 0.5,
      radius: 0.01 + 0.05 * k, lift: -0.045 * k, seed: rand() * 10, depth: k,
    });
  }
  return bloomGeometry(specs);
}

/** Pétale isolé, creusé et cambré. */
function looseGeometry(seed: number): BufferGeometry {
  const rand = rng(seed), length = 0.11 + 0.05 * rand();
  return bloomGeometry([{
    length, width: length * (0.55 + 0.15 * rand()), open: 0, curl: 0.4 + 0.5 * rand(), cup: 0.45 + 0.3 * rand(),
    ruffle: 0.05, yaw: 0, radius: 0, lift: 0, seed: rand() * 10, depth: 1,
  }]);
}

/**
 * Pétale : velouté (lustre rasant de la couleur), base plus soutenue (cœur), nervures fines en long, pointe un peu plus
 * claire. Cœur de la fleur assombri (attribut `petal`) : les pétales intérieurs se font de l'ombre.
 */
function bloomMaterial([petalHex, heartHex]: readonly [string, string]): MeshPhysicalNodeMaterial {
  const m = new MeshPhysicalNodeMaterial({
    color: petalHex, roughness: 0.6, metalness: 0, sheen: 0.45, sheenColor: petalHex, sheenRoughness: 0.4, side: DoubleSide,
  });
  const st = uv(), inner = attribute('petal', 'float');
  const base = smoothstep(0.0, 0.5, st.y);
  const veins = n01(sin(st.x.mul(70).add(sin(st.y.mul(9)).mul(0.6)))).mul(0.06).add(0.94);
  const tip = smoothstep(0.7, 1.0, st.y).mul(0.1).add(1);
  m.colorNode = mix(color(heartHex), materialColor, base).mul(veins).mul(tip).mul(mix(0.75, 1, smoothstep(0.0, 0.8, inner)));
  m.roughnessNode = mix(0.72, 0.55, base);
  m.aoNode = mix(0.45, 1, smoothstep(0.0, 0.7, inner));
  m.normalNode = reliefNormal(sin(st.x.mul(70)).mul(0.00008));
  return m;
}

/** Fleur ou pétale qui flotte : pose de repos, houle (amplitude, pulsation, phase), rotation propre (rad/s, axe local). */
interface Floater { mesh: Mesh; base: Vector3; rest: Quaternion; amp: number; freq: number; phase: number; spin: number; axis: Vector3 }

export function floatingFloral(ctx: DecorContext): DecorParts {
  const { socleTop } = ctx;
  const floorY = socleTop - PEDESTAL.height;
  const rand = rng(1907);

  // Fond rose poudré : grain de papier, vignetage vers les bords ; lueur douce derrière l'objet, sur le fond seulement.
  const backdrop = new MeshStandardNodeMaterial({ color: BACKDROP, roughness: 0.92, metalness: 0 });
  const vignette = smoothstep(7, 1.2, length(p.sub(vec3(0, socleTop + 0.6, -1))));
  backdrop.colorNode = materialColor.mul(filteredNoise(p.mul(140)).mul(0.02).add(1)).mul(mix(0.8, 1.04, vignette));
  backdrop.normalNode = reliefNormal(filteredNoise(p.mul(140)).mul(0.00012));
  const halo = smoothstep(3.2, 0.0, length(vec2(p.x.mul(0.7), p.y.sub(socleTop + 0.8)))).mul(smoothstep(SWEEP.bend, SWEEP.bend - 0.9, p.z));
  const glow = materialColor.mul(halo.mul(halo).mul(0.22)) as unknown as Node<'vec3'>;

  // Socle : cylindre de plâtre lissé, d'un ton plus clair que le fond.
  const plaster = new MeshStandardNodeMaterial({ color: PLASTER, roughness: 0.85, metalness: 0 });
  plaster.colorNode = materialColor.mul(filteredNoise(p.mul(180)).mul(0.025).add(1));

  const materials = Object.fromEntries((Object.keys(BLOOMS) as Bloom[]).map((k) => [k, bloomMaterial(BLOOMS[k])])) as Record<Bloom, MeshPhysicalNodeMaterial>;
  const roses = [roseGeometry(3), roseGeometry(17), roseGeometry(29)];
  const peonies = [peonyGeometry(5), peonyGeometry(41)];
  const loose = [looseGeometry(7), looseGeometry(11), looseGeometry(23), looseGeometry(31)];

  const floaters: Floater[] = [], extras: Mesh[] = [];
  const Y = new Vector3(0, 1, 0), q = new Quaternion();
  /** Vers où regardent les fleurs : le plan large de face, à peu près. */
  const viewer = new Vector3(2.2, 1.3, 3.4);
  const add = (geometry: BufferGeometry, bloom: Bloom, name: string, scale: number): Mesh => {
    const mesh = new Mesh(geometry, materials[bloom]);
    mesh.name = name;
    mesh.scale.setScalar(scale);
    mesh.castShadow = true; mesh.receiveShadow = true;
    extras.push(mesh);
    return mesh;
  };

  // Fleurs : [variété, couleur, x, hauteur au-dessus du socle, z, échelle].
  const FLOWERS: [ 'rose' | 'pivoine', Bloom, number, number, number, number][] = [
    // derrière l'objet
    ['pivoine', 'poudre', -0.85, 0.9, -0.6, 1.25],
    ['rose', 'rose', 0.62, 0.32, -0.5, 1.1],
    ['rose', 'rose', 0.18, 1.6, -0.95, 1.0],
    ['pivoine', 'ivoire', -1.1, 0.2, -1.15, 1.4],
    ['rose', 'poudre', 1.2, 1.3, -1.2, 1.2],
    ['rose', 'carmin', -0.3, 1.78, -0.4, 0.85],
    ['pivoine', 'rose', 0.55, 2.15, -1.6, 1.3],
    ['rose', 'poudre', -1.55, 1.55, -1.4, 1.1],
    // sur les côtés
    ['pivoine', 'poudre', 0.9, 1.05, 0.12, 0.95],
    ['rose', 'ivoire', -0.78, 0.5, 0.28, 1.0],
    ['rose', 'carmin', -0.62, -0.12, 0.52, 0.9],
    ['pivoine', 'ivoire', 1.35, 0.02, 0.55, 1.15],
    // premier plan, sur les côtés (plans larges)
    ['rose', 'rose', 1.55, 1.72, 0.9, 1.0],
    ['pivoine', 'poudre', -1.5, 0.05, 0.85, 1.25],
  ];
  FLOWERS.forEach(([kind, bloom, x, h, z, scale], i) => {
    const geometry = kind === 'rose' ? roses[i % roses.length]! : peonies[i % peonies.length]!;
    const mesh = add(geometry, bloom, `fleur-${kind}-${i}`, scale);
    const base = new Vector3(x, socleTop + h, z);
    // Axe de la fleur vers le spectateur, dévié au hasard (certaines vues de trois quarts ou de profil).
    const facing = viewer.clone().sub(base).normalize().add(new Vector3(rand() - 0.5, rand() - 0.3, rand() - 0.5).multiplyScalar(1.1)).normalize();
    const rest = new Quaternion().setFromUnitVectors(Y, facing).multiply(q.setFromAxisAngle(Y, rand() * Math.PI * 2));
    floaters.push({ mesh, base, rest, amp: 0.025 + 0.02 * rand(), freq: 0.5 + 0.35 * rand(), phase: rand() * 7, spin: (rand() - 0.5) * 0.12, axis: Y });
  });

  // Pétales en suspension : hors de l'objet et du socle, hors du secteur avant des plans rapprochés.
  for (let n = 0, tries = 0; n < 26 && tries < 500; tries++) {
    const x = (rand() - 0.5) * 3.6, h = rand() * 2.4 - 0.2, z = -1.7 + rand() * 2.3;
    if (Math.hypot(x, z) < 0.5 && h < 1.5) continue;
    if (z > 0.55 && x > -0.9) continue;
    const mesh = add(loose[n % loose.length]!, (['poudre', 'ivoire', 'rose', 'poudre', 'carmin'] as const)[n % 5]!, `petale-${n}`, 0.8 + 0.5 * rand());
    const rest = new Quaternion().setFromEuler(new Euler(rand() * 6.3, rand() * 6.3, rand() * 6.3));
    const axis = new Vector3(rand() - 0.5, rand() - 0.5, rand() - 0.5).normalize();
    floaters.push({ mesh, base: new Vector3(x, socleTop + h, z), rest, amp: 0.04 + 0.04 * rand(), freq: 0.35 + 0.3 * rand(), phase: rand() * 7, spin: (0.15 + 0.25 * rand()) * (rand() < 0.5 ? -1 : 1), axis });
    n++;
  }

  // Pétales tombés au sol, autour du socle : à plat (dos vers le haut ou creux vers le haut), immobiles.
  const box = new Box3();
  for (let n = 0; n < 11; n++) {
    const a = rand() * Math.PI * 2, r = 0.42 + rand() * 1.1;
    const x = Math.sin(a) * r, z = Math.cos(a) * r * 0.8 - 0.1;
    const mesh = add(loose[n % loose.length]!, (['poudre', 'ivoire', 'carmin', 'rose'] as const)[n % 4]!, `petale-sol-${n}`, 0.8 + 0.4 * rand());
    // Le pétale est dans le plan (y, z) local : un quart de tour en z le couche, puis légère pente et azimut au hasard.
    mesh.quaternion.setFromEuler(new Euler((rand() - 0.5) * 0.3, rand() * 6.3, (rand() < 0.5 ? -1 : 1) * Math.PI / 2, 'YXZ'));
    mesh.position.set(x, 0, z);
    mesh.updateMatrixWorld();
    box.setFromObject(mesh);
    mesh.position.y = floorY - box.min.y + 0.002;
  }

  const tmp = new Quaternion(), wobble = new Euler();
  let elapsed = 0;
  const place = (): void => {
    for (const f of floaters) {
      const w = elapsed * f.freq + f.phase;
      f.mesh.position.set(
        f.base.x + f.amp * 0.4 * Math.sin(0.7 * w + 1.3),
        f.base.y + f.amp * Math.sin(w),
        f.base.z + f.amp * 0.3 * Math.sin(0.53 * w + 2.1),
      );
      if (f.axis === Y) {
        // Fleur : roulis léger et rotation lente sur son axe.
        wobble.set(0.08 * Math.sin(0.8 * w + 0.4), f.spin * elapsed, 0.07 * Math.sin(0.6 * w + 1.1));
        f.mesh.quaternion.copy(f.rest).multiply(tmp.setFromEuler(wobble));
      } else {
        f.mesh.quaternion.copy(f.rest).multiply(tmp.setFromAxisAngle(f.axis, f.spin * elapsed));
      }
    }
  };
  place();

  return {
    wall: new MeshStandardNodeMaterial({ color: BACKDROP, roughness: 1 }), hideWall: true,
    floor: backdrop, floorGeometry: sweepGeometry(), floorEmissive: glow,
    pedestal: { geometry: new CylinderGeometry(0.3, 0.3, PEDESTAL.height, 128), material: plaster },
    extras,
    update(dt) {
      if (!Number.isFinite(dt) || dt <= 0) return;
      elapsed += dt;
      place();
    },
    tint: [[backdrop, BACKDROP], [plaster, PLASTER]],
  };
}
