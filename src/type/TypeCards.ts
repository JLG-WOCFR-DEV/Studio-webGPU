// Cartes volantes (C19) : un seul maillage instancié (plan 8 × 8 par carte), test alpha (profondeur écrite, pas de tri),
// double face. Pas d'instanceMatrix : tout le placement est dans `positionNode`.
//
// Trajectoire (une fonction de (temps, carte), évaluée au temps courant et au temps précédent) :
//  - t = easeOutExpo(saturate((time − delay)/dur)) (exactement 1 à la fin), puis dispersion : t × (1 − s²), s linéaire ;
//  - courbe de Bézier cubique de P0 (départ) à P3 (position finale), tangente finale = axe x du plan ;
//  - flexion : chaque sommet lit la courbe à son propre paramètre s_v = t − x_local · k (borné à [0, 1]) ; position
//    = B(s_v) + T(s_v)·x·w + N'(s_v)·y·h, N' tourné d'un roulis roll·(1 − t) autour de la tangente ;
//  - arrivée : mix(courbe, final, max(smoothstep(0,85 ; 1 ; t), step(1 ; t))) : à t = 1 la position est exactement la
//    position finale (au bit près) ; vanish : mix(B(t), pos, vis) réduit la carte à un point avant son départ et après la
//    dispersion.
//
// Vitesse (point dur, three r186) : VelocityNode compare positionLocal (déformée) à positionPrevious (géométrie brute).
// Comme Instance.js (ligne 229), positionPrevious est réaffecté avec la même trajectoire au temps précédent (uniform
// prevTime). `correct` = 0 retire cette correction (mesure de T72 : la vitesse redevient fausse et énorme).
import {
  Mesh, InstancedBufferGeometry, InstancedBufferAttribute, PlaneGeometry, DoubleSide, MeshBasicNodeMaterial, Texture, Color,
  type Node,
} from 'three/webgpu';
import {
  attribute, uniform, texture, uv, float, vec3, vec4, cos, sin, cross, normalize, mix, smoothstep, clamp, step, abs, max,
  pow, positionGeometry, positionPrevious, renderGroup, instanceIndex, normalView, Fn,
} from 'three/tsl';
import { PLANE_WIDTH, DISPERSE_AT_S, DISPERSE_DUR_S, type CardData } from './sequences.js';

/** Subdivisions du plan de chaque carte (8 × 8 : la flexion est lisse). */
export const CARD_SEGMENTS = 8;

type N = Node<'float'>;
type V3 = Node<'vec3'>;

const X = vec3(1, 0, 0), Y = vec3(0, 1, 0), Z = vec3(0, 0, 1);

/** easeOutExpo sans le cas t = 1 (exact : traité par l'appelant avec step). */
function easeOutExpo(x: N): N {
  return float(1).sub(pow(float(2), x.mul(-10)));
}

/** Bézier cubique B(s) et sa dérivée. */
function bezier(s: N, P0: V3, P1: V3, P2: V3, P3: V3): V3 {
  const a = float(1).sub(s);
  return P0.mul(a.mul(a).mul(a))
    .add(P1.mul(a.mul(a).mul(s).mul(3)))
    .add(P2.mul(a.mul(s).mul(s).mul(3)))
    .add(P3.mul(s.mul(s).mul(s)));
}
function dBezier(s: N, P0: V3, P1: V3, P2: V3, P3: V3): V3 {
  const a = float(1).sub(s);
  return P1.sub(P0).mul(a.mul(a).mul(3))
    .add(P2.sub(P1).mul(a.mul(s).mul(6)))
    .add(P3.sub(P2).mul(s.mul(s).mul(3)));
}

export class TypeCards {
  readonly mesh: Mesh;
  /**
   * Uniforms de la page, groupe de rendu (valeurs changées à chaque frame, piège 3 de _COMMUN.md) :
   * time / prevTime (s, local à la séquence), correct (1 = correction de positionPrevious, 0 = géométrie brute, T72),
   * flex (échelle de la flexion), dispAt / dispDur (dispersion, s), fade (0 = noir), view (0 texture, 1 couleur par
   * instance, 2 normales).
   */
  readonly u = {
    time: uniform(0).setGroup(renderGroup),
    prevTime: uniform(0).setGroup(renderGroup),
    correct: uniform(1).setGroup(renderGroup),
    flex: uniform(1).setGroup(renderGroup),
    dispAt: uniform(DISPERSE_AT_S).setGroup(renderGroup),
    dispDur: uniform(DISPERSE_DUR_S).setGroup(renderGroup),
    fade: uniform(1).setGroup(renderGroup),
    view: uniform(0).setGroup(renderGroup),
    /** Encre de la séquence : la texture ne porte que la couverture (alpha), la couleur vient de cet uniform. */
    ink: uniform(new Color('#000000')).setGroup(renderGroup),
  };
  /** Nœud de texture du texte : `texNode.value` reçoit la texture de chaque séquence. */
  private readonly texNode = texture(new Texture());
  private geo: InstancedBufferGeometry | null = null;
  /** Plan unité 8 × 8 partagé par les géométries d'instances (position, uv, index). */
  private readonly plane = new PlaneGeometry(1, 1, CARD_SEGMENTS, CARD_SEGMENTS);
  private count = 0;
  private readonly material: MeshBasicNodeMaterial;

  constructor() {
    this.material = new MeshBasicNodeMaterial();
    this.material.side = DoubleSide;
    this.material.alphaTest = 0.5;          // test alpha : profondeur écrite, pas de mélange
    this.material.transparent = false;
    this.mesh = new Mesh(new InstancedBufferGeometry(), this.material);
    this.mesh.frustumCulled = false;       // la géométrie de base est le plan unité : pas de volume englobant utile
    this.buildNodes();
  }

  /** Graphe de nœuds : positionNode (trajectoire + correction de la vitesse), couleur, opacité. */
  private buildNodes(): void {
    const a = {
      uvR: attribute('cUv', 'vec4'),
      fin: attribute('cFin', 'vec4'),
      p0: attribute('cP0', 'vec4'),
      p1: attribute('cP1', 'vec4'),
      p2: attribute('cP2', 'vec4'),
      tim: attribute('cTim', 'vec4'),
    };
    const u = this.u;
    const flex = u.flex;

    /** Position d'une carte au temps `time` (vec3, espace monde : la carte n'a pas de transformation). */
    const place = (time: N): V3 => {
      const delay = a.tim.x, dur = a.tim.y, outDelay = a.tim.z, kCard = a.tim.w;
      const rawIn = clamp(time.sub(delay).div(dur), 0, 1);
      const tIn = mix(easeOutExpo(rawIn), float(1), step(float(1), rawIn));
      const rawOut = clamp(time.sub(u.dispAt).sub(outDelay).div(u.dispDur), 0, 1);
      const t = tIn.mul(float(1).sub(rawOut.mul(rawOut))).toVar();
      const xl = positionGeometry.x, yl = positionGeometry.y;
      const w = a.fin.z, h = a.fin.w;
      const P0 = a.p0.xyz, P1 = a.p1.xyz, P2 = a.p2.xyz, P3 = vec3(a.fin.x, a.fin.y, float(0));
      // Flexion : paramètre propre à chaque sommet, k décroît vers 0 à l'arrivée (la carte devient plane).
      const kEff = kCard.mul(flex).mul(float(1).sub(smoothstep(float(0.6), float(1), t)));
      const s = clamp(t.sub(xl.mul(kEff)), float(0), float(1)).toVar() as unknown as N;
      const B = bezier(s, P0, P1, P2, P3);
      const T = normalize(dBezier(s, P0, P1, P2, P3)).toVar();
      // Repère : N0 = ref × T, ref = Y ou Z selon que la tangente pointe vers la caméra (jamais parallèles).
      const ref = mix(Z, Y, step(float(0.9), abs(T.z)));
      const N0 = normalize(cross(ref, T));
      const roll = a.p0.w.mul(float(1).sub(t));
      const N = N0.mul(cos(roll)).add(cross(T, N0).mul(sin(roll)));
      const curved = B.add(T.mul(xl.mul(w))).add(N.mul(yl.mul(h)));
      const finalPos = vec3(a.fin.x.add(xl.mul(w)), a.fin.y.add(yl.mul(h)), float(0));
      // À t = 1 : arrivée exacte sur la position finale (mix à 1 = finalPos au bit près).
      const arrive = max(smoothstep(float(0.85), float(1), t), step(float(1), t));
      const pos = mix(curved, finalPos, arrive);
      // Visibilité : carte réduite à un point (sur B(t)) avant son départ et après la dispersion.
      const vis = smoothstep(float(0), float(0.03), tIn).mul(float(1).sub(step(float(1), rawOut)));
      const anchor = bezier(t, P0, P1, P2, P3);
      return mix(anchor, pos, vis);
    };

    const positionNode = Fn(() => {
      const cur = place(u.time);
      // Vitesse : position précédente = même trajectoire au temps précédent (comme Instance.js, ligne 229).
      positionPrevious.assign(mix(positionGeometry, place(u.prevTime), u.correct));
      return cur;
    })();
    this.material.positionNode = positionNode;

    const tuv = mix(a.uvR.xy, a.uvR.zw, uv());
    const tex = this.texNode.sample(tuv);
    const hash = (n: N): N => {
      const v = n.mul(12.9898).sin().mul(43758.5453);
      return v.fract();
    };
    const id = float(instanceIndex);
    const inst = vec3(hash(id), hash(id.add(17.3)), hash(id.add(41.7)));
    const nrm = normalize(normalView).mul(0.5).add(0.5);
    // Vues : 0 texte (encre), 1 couleur par carte, 2 normales (view = 2 seul), 3 fil de fer (couleur par carte, wireframe).
    const isNormal = step(float(1.5), u.view).mul(float(1).sub(step(float(2.5), u.view)));
    const isInst = step(float(0.5), u.view).mul(float(1).sub(isNormal));
    const base = mix(mix(u.ink, inst, isInst), nrm, isNormal);
    this.material.colorNode = base.mul(u.fade);
    this.material.opacityNode = tex.a;
  }

  /** Fil de fer (vue 3) : arêtes des triangles de chaque carte. Le reste des vues est inchangé. */
  setWireframe(on: boolean): void {
    if (this.material.wireframe === on) return;
    this.material.wireframe = on;
    this.material.needsUpdate = true;
  }

  /**
   * Installe les cartes d'une séquence : attributs d'instance (un vec4 par champ) et texture du texte. Remplace la
   * géométrie d'instances (les nœuds gardent leurs noms d'attributs).
   */
  setCards(cards: readonly CardData[], map: Texture): void {
    const n = cards.length;
    const pack = (pick: (c: CardData) => readonly number[]) => {
      const arr = new Float32Array(n * 4);
      cards.forEach((c, i) => { const v = pick(c); arr.set([v[0]!, v[1]!, v[2]!, v[3]!], i * 4); });
      return new InstancedBufferAttribute(arr, 4);
    };
    const plane = this.plane;
    const geo = new InstancedBufferGeometry();
    geo.index = plane.index;
    geo.setAttribute('position', plane.getAttribute('position'));
    geo.setAttribute('uv', plane.getAttribute('uv'));
    geo.setAttribute('cUv', pack((c) => c.uv));
    geo.setAttribute('cFin', pack((c) => c.fin));
    geo.setAttribute('cP0', pack((c) => c.p0));
    geo.setAttribute('cP1', pack((c) => c.p1));
    geo.setAttribute('cP2', pack((c) => c.p2));
    geo.setAttribute('cTim', pack((c) => c.timing));
    geo.instanceCount = n;
    const old = this.geo;
    this.geo = geo;
    this.count = n;
    this.mesh.geometry = geo;
    this.texNode.value = map;
    old?.dispose();
  }

  get cardCount(): number { return this.count; }

  dispose(): void {
    this.geo?.dispose();
    this.plane.dispose();
    this.material.dispose();
  }
}

/**
 * Plan unique texturé (T71) : même matériau et même texture que les cartes, une seule pièce. Sert de référence « texte
 * non découpé » ; même repère que les cartes (centre à l'origine, largeur PLANE_WIDTH).
 */
export function makeFlatText(map: Texture, height: number, ink: Node<'color'>): Mesh {
  const m = new MeshBasicNodeMaterial();
  m.side = DoubleSide;
  m.alphaTest = 0.5;
  const t = texture(map);
  m.colorNode = ink;
  m.opacityNode = t.a;
  return new Mesh(new PlaneGeometry(PLANE_WIDTH, height), m);
}
