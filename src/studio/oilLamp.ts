// Lampe à pétrole (catégorie « Objets du lab ») : pied et réservoir en laiton, bec à mèche plate, verre de lampe bombé
// (le verre de la scène : réfraction, reflets, caustiques du soleil), flamme et fumée simulée au-dessus du verre
// (src/studio/smoke.ts). Mèche un peu haute : elle fume, comme une vraie lampe mal réglée.
//
// Dimensions d'une petite lampe de table (mètres, échelle du studio × 4) : pied de 12 cm, réservoir de 13 cm de large,
// verre de 19 cm (bulbe de 8 cm, col de 4,3 cm), hauteur totale 33 cm.
//
// La flamme n'existe que dans les captures du verre (BACKDROP_ONLY_LAYER) : elle est toujours vue à travers lui,
// réfractée. Elle éclaire la scène par une lumière ponctuelle sans ombre qui vacille avec elle, et la fumée par
// sa propre transmittance (smoke.ts). Les lanceurs de rayons voient la lampe et son verre, pas la flamme ni la fumée.
import {
  AdditiveBlending, BufferGeometry, Color, CylinderGeometry, DoubleSide, Group, LatheGeometry, Mesh, MeshBasicNodeMaterial,
  PointLight, Vector2, Vector3, type DirectionalLight, type WebGPURenderer,
} from 'three/webgpu';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { cameraPosition, dot, float, mix, mrt, normalWorld, positionLocal, positionWorld, pow, smoothstep, uniform, vec3, vec4 } from 'three/tsl';
import { GLASS_DEPTH_OUTPUT } from '../glass/GlassMaterial.js';
import { BACKDROP_ONLY_LAYER } from '../glass/layers.js';
import { SmokeVolume } from './smoke.js';

/* eslint-disable @typescript-eslint/no-explicit-any */
type T = any;

const SCALE = 4;
/** Hauteurs (m) : haut du bec, bas et haut du verre, flamme (base, hauteur), épaisseur du verre. */
export const LAMP = { burnerTop: 0.146, chimneyBottom: 0.141, chimneyTop: 0.33, flameBase: 0.1485, flameHeight: 0.036, wall: 0.0016 } as const;
/** Profil extérieur du verre (r, y en mètres) : embase dans la galerie, bulbe, col, léger évasement au bord. */
const CHIMNEY: readonly [number, number][] = [
  [0.0305, 0.141], [0.0305, 0.15], [0.036, 0.168], [0.0405, 0.19], [0.037, 0.212], [0.027, 0.235], [0.0215, 0.255],
  [0.021, 0.3], [0.0215, 0.325], [0.0225, 0.33],
];
/** Pied, réservoir, col et bec (r, y en mètres), d'un seul tour de laiton fermé. */
const BRASS: readonly [number, number][] = [
  [0, 0], [0.056, 0], [0.06, 0.003], [0.059, 0.007], [0.052, 0.01], [0.038, 0.014], [0.028, 0.022], [0.024, 0.03],
  [0.026, 0.036], [0.034, 0.042], [0.05, 0.05], [0.062, 0.062], [0.066, 0.076], [0.064, 0.088], [0.056, 0.098],
  [0.042, 0.106], [0.028, 0.111], [0.0235, 0.113], [0.0235, 0.124], [0.027, 0.126], [0.029, 0.134], [0.0295, 0.138],
  [0.024, 0.141], [0.016, 0.1445], [0.008, LAMP.burnerTop], [0, LAMP.burnerTop],
];

const NEUTRAL = (): T => mrt({ normal: vec4(0), velocity: vec4(0), metalrough: vec4(0), sss: vec4(0), [GLASS_DEPTH_OUTPUT]: vec4(0) });

/** Catmull-Rom par des points (r, y), `per` points par segment. */
function smoothProfile(pts: readonly [number, number][], per: number): Vector2[] {
  const P = pts.map(([r, y]) => new Vector2(r, y)), out: Vector2[] = [];
  for (let i = 0; i < P.length - 1; i++) {
    const p0 = P[Math.max(0, i - 1)]!, p1 = P[i]!, p2 = P[i + 1]!, p3 = P[Math.min(P.length - 1, i + 2)]!;
    for (let k = 0; k < per; k++) {
      const t = k / per, t2 = t * t, t3 = t2 * t;
      const f = (a: number, b: number, c: number, d: number): number => 0.5 * (2 * b + (-a + c) * t + (2 * a - 5 * b + 4 * c - d) * t2 + (-a + 3 * b - 3 * c + d) * t3);
      out.push(new Vector2(f(p0.x, p1.x, p2.x, p3.x), f(p0.y, p1.y, p2.y, p3.y)));
    }
  }
  out.push(P[P.length - 1]!.clone());
  return out;
}

/**
 * Verre de lampe : paroi fermée (face extérieure en montant, bord arrondi, face intérieure en descendant, embase
 * arrondie), unités de scène. Normales vers l'extérieur de la matière (sens de LatheGeometry).
 */
export function chimneyGeometry(): BufferGeometry {
  const outer = smoothProfile(CHIMNEY, 12);
  const t = LAMP.wall;
  const inner = outer.map((p, i) => {
    const a = outer[Math.max(0, i - 1)]!, b = outer[Math.min(outer.length - 1, i + 1)]!;
    const d = b.clone().sub(a).normalize();
    // Normale extérieure du profil montant : (dy, −dx) ; la face intérieure est à −t le long d'elle.
    return new Vector2(p.x - d.y * t, p.y + d.x * t);
  });
  const cap = (from: Vector2, to: Vector2, up: boolean): Vector2[] => {
    const c = from.clone().add(to).multiplyScalar(0.5), r = from.distanceTo(to) / 2, pts: Vector2[] = [];
    for (let k = 1; k < 8; k++) {
      const a = (k / 8) * Math.PI;
      // Demi-cercle de `from` à `to`, bombé vers le haut (bord) ou vers le bas (embase).
      pts.push(new Vector2(c.x + (up ? 1 : -1) * r * Math.cos(a), c.y + (up ? 1 : -1) * r * Math.sin(a)));
    }
    return pts;
  };
  const ring: Vector2[] = [...outer, ...cap(outer[outer.length - 1]!, inner[inner.length - 1]!, true), ...[...inner].reverse()];
  ring.push(...cap(inner[0]!, outer[0]!, false), outer[0]!.clone());
  const g = new LatheGeometry(ring.map((p) => new Vector2(p.x * SCALE, p.y * SCALE)), 128);
  g.computeBoundingBox(); g.computeBoundingSphere();
  return g;
}

/** Laiton : pied, réservoir et bec (un tour fermé), unités de scène. */
export function brassGeometry(): BufferGeometry {
  const pts = smoothProfile(BRASS, 4).map((p) => new Vector2(Math.max(0, p.x) * SCALE, p.y * SCALE));
  pts[0]!.x = 0; pts[pts.length - 1]!.x = 0;
  return new LatheGeometry(pts, 96);
}

/** Galerie qui tient le verre : anneau de laiton autour de son embase. */
export function galleryGeometry(): BufferGeometry {
  const r0 = 0.0312, r1 = 0.0345, y0 = 0.136, y1 = 0.1505, k = 0.0008;
  const pts = [[r0, y0 + k], [r0 + k, y0], [r1 - k, y0], [r1, y0 + k], [r1 + 0.0006, y1 - k], [r1 - 0.0004, y1], [r0 + k, y1], [r0, y1 - k], [r0, y0 + k]]
    .map(([r, y]) => new Vector2(r! * SCALE, y! * SCALE));
  return new LatheGeometry(pts, 96);
}

/** Molette de la mèche : tige horizontale sortant du bec, disque moleté au bout. */
export function wickKnobGeometry(): BufferGeometry {
  const shaft = new CylinderGeometry(0.0022 * SCALE, 0.0022 * SCALE, 0.03 * SCALE, 16).rotateZ(Math.PI / 2).translate(0.035 * SCALE, 0.13 * SCALE, 0);
  const wheel = new CylinderGeometry(0.009 * SCALE, 0.009 * SCALE, 0.004 * SCALE, 32).rotateZ(Math.PI / 2).translate(0.051 * SCALE, 0.13 * SCALE, 0);
  const g = mergeGeometries([shaft, wheel])!;
  shaft.dispose(); wheel.dispose();
  return g;
}

/** Mèche plate (coton noirci) qui dépasse du bec. */
export function wickGeometry(): BufferGeometry {
  return new CylinderGeometry(0.0075 * SCALE, 0.0075 * SCALE, 0.004 * SCALE, 24, 1).scale(1, 1, 0.22).translate(0, (LAMP.burnerTop + 0.0015) * SCALE, 0);
}

/** Flamme d'une mèche plate : goutte large dans le plan de la mèche, mince à travers. */
function flameGeometry(): BufferGeometry {
  const H = LAMP.flameHeight * SCALE, W = 0.0075 * SCALE, pts: Vector2[] = [];
  for (let i = 0; i <= 24; i++) {
    const s = i / 24;
    pts.push(new Vector2(W * Math.pow(Math.sin(Math.PI * Math.min(1, s * 1.08)), 0.7) * (1 - 0.6 * s) + (i === 24 ? 0 : 1e-5), s * H));
  }
  pts[0]!.x = 0; pts[24]!.x = 0;
  return new LatheGeometry(pts, 32).scale(1, 1, 0.42);
}

export interface OilLampHost {
  renderer: WebGPURenderer;
  /** Verre de la scène (le verre de lampe) : sa position donne celle de la lampe. */
  glass: Mesh;
  key: DirectionalLight;
}

export class OilLamp {
  /** Épaisseur de la paroi du verre dans les unités du Studio. */
  readonly wallThickness = LAMP.wall * SCALE;
  readonly group = new Group();
  readonly light = new PointLight(new Color(1, 0.6, 0.28), 0, 0, 2);
  smoke: SmokeVolume | null = null;
  /** Éclat de la flamme (×), intensité de la lumière ponctuelle à 1. */
  readonly brightness = uniform(1);
  private readonly flicker = uniform(1);
  private readonly flame: Mesh;
  private host: OilLampHost | null = null;
  private t = 0;
  private readonly anchor = new Vector3();
  private readonly flamePos = new Vector3();
  /** Intensité de base de la lumière ponctuelle (candelas dans les unités de la scène). */
  lightIntensity = 0.05;
  /** GPU modeste (page) : grilles de moitié, moins d'itérations de pression. À poser avant `attach`. */
  modest = false;

  constructor() {
    this.group.name = 'lampe à pétrole';
    const m = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, blending: AdditiveBlending, side: DoubleSide });
    const H = LAMP.flameHeight * SCALE;
    const s: T = (positionLocal as T).y.div(H).clamp(0, 1);
    // Base bleue (combustion complète), corps jaune orangé ; bord adouci par l'angle de vue.
    const blue: T = vec3(0.15, 0.3, 1.0).mul(2.5), body: T = vec3(1.0, 0.62, 0.22).mul(9), tip: T = vec3(1.0, 0.38, 0.08).mul(4);
    const col: T = mix(mix(blue, body, smoothstep(0.05, 0.28, s)), tip, smoothstep(0.55, 1.0, s));
    const view: T = (cameraPosition as T).sub(positionWorld).normalize();
    const edge: T = pow(dot(normalWorld, view).abs(), float(1.5));
    const fade: T = smoothstep(0.0, 0.12, s).mul(float(1).sub(smoothstep(0.75, 1.0, s)).mul(0.7).add(0.3));
    m.colorNode = vec4(col.mul(edge).mul(fade.max(0.15)).mul(this.flicker).mul(this.brightness), 1);
    m.mrtNode = NEUTRAL();
    m.name = 'flamme';
    this.flame = new Mesh(flameGeometry(), m);
    this.flame.name = 'flamme';
    this.flame.layers.set(BACKDROP_ONLY_LAYER);
    this.flame.renderOrder = 3;
    this.flame.userData.realtimeOnly = true;
    this.group.add(this.flame);
    this.light.name = 'flamme · lumière';
    this.light.castShadow = false;
    this.light.userData.realtimeOnly = true;
    this.group.add(this.light);
  }

  attach(host: OilLampHost): void {
    this.host = host;
    const g = host.glass.position;
    this.flame.position.set(g.x, g.y + LAMP.flameBase * SCALE, g.z);
    this.flamePos.set(g.x, g.y + (LAMP.flameBase + LAMP.flameHeight * 0.45) * SCALE, g.z);
    this.light.position.copy(this.flamePos);
    this.anchor.set(g.x, g.y + LAMP.chimneyTop * SCALE + 0.004, g.z);
    const inner = (CHIMNEY[CHIMNEY.length - 1]![0] - LAMP.wall) * SCALE;
    this.smoke = new SmokeVolume(host.renderer, {
      size: new Vector3(0.48, 0.96, 0.48), cells: this.modest ? 20 : 40, jetRadius: inner, sootRadius: inner * 0.42,
      pressureIterations: this.modest ? 16 : 24,
    });
    this.group.add(this.smoke.mesh);
  }

  /** Vacillement de la flamme, lumières vues par la fumée, pas de simulation. */
  update(dt: number): void {
    const host = this.host;
    if (!host || !this.smoke) return;
    this.t += Math.max(0, dt);
    const t = this.t;
    const f = 1 + 0.05 * Math.sin(t * 11.3) + 0.035 * Math.sin(t * 23.7 + 1.1) + 0.025 * Math.sin(t * 5.1 + 0.4);
    this.flicker.value = f;
    this.flame.scale.set(1 + 0.03 * Math.sin(t * 9.1), 1 + 0.06 * Math.sin(t * 7.3 + 0.6) + 0.03 * Math.sin(t * 17.9), 1);
    this.flame.rotation.z = 0.025 * Math.sin(t * 1.9) + 0.015 * Math.sin(t * 6.7);
    const b = this.brightness.value as number;
    this.light.intensity = this.lightIntensity * f * b;
    const key = host.key;
    (this.smoke.keyDirection.value as Vector3).copy(key.position).sub(key.target.position).normalize();
    (this.smoke.keyIrradiance.value as Color).copy(key.color).multiplyScalar(key.intensity);
    (this.smoke.flameIntensity.value as Color).copy(this.light.color).multiplyScalar(this.light.intensity);
    this.smoke.update(dt, this.anchor, this.flamePos);
  }

  dispose(): void {
    this.smoke?.dispose();
    this.flame.geometry.dispose();
    (this.flame.material as MeshBasicNodeMaterial).dispose();
    this.light.removeFromParent();
    this.group.removeFromParent();
  }
}
