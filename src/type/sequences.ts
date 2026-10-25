// Séquences de la page typo (C19) : textes inventés, couleurs, départs et règles d'arrivée (CPU, pur, testable).
// Inspirées de la référence (docs/ref/typo-planche-24.jpg) sans la copier : textes, polices et couleurs à nous.
import { splitWindows, arrivalRanks, mulberry32, type ArrivalRule, type Window } from './layout.js';

/** Largeur du texte dans le plan (unités monde). La hauteur suit le rapport d'aspect du bloc. */
export const PLANE_WIDTH = 2.6;
/** Fin de l'assemblage (s, temps local à la séquence) : la dernière carte arrive à cet instant. */
export const ASSEMBLY_S = 2.6;
/** Début de la dispersion (s) : après la tenue. */
export const DISPERSE_AT_S = 3.6;
/** Durée de la dispersion (s) : chaque carte repart sur la courbe inverse. */
export const DISPERSE_DUR_S = 1.4;
/** Durée d'une séquence (s), fondus compris. */
export const SEQUENCE_S = 6.0;

/** Famille du texte : Cinzel (empattements, capitales) ou Anton (gras, condensé). Repli : serif ou sans-serif gras. */
export type Face = 'Cinzel' | 'Anton';

export interface TextBlock {
  lines: string[];
  face: Face;
  /** Poids CSS (Cinzel 600, Anton 400). */
  weight: number;
  /** Corps en pixels de la texture (avant réduction pour la limite de 4096 px). */
  sizePx: number;
  /** Interligne, en fraction du corps. */
  lineHeight: number;
  align: 'left' | 'center' | 'right';
  /** Approche des lettres, en fraction du corps (letterSpacing du canevas). */
  tracking: number;
  ink: string;
}

/** Départ des cartes : au centre, derrière le plan ; près de la caméra ; sur le côté, en arc. */
export type StartMode = 'center' | 'camera' | 'side';

export interface SequenceSpec {
  id: 'A' | 'B' | 'C';
  /** Titre affiché dans le panneau. */
  title: string;
  bg: string;
  block: TextBlock;
  arrival: ArrivalRule;
  start: StartMode;
  /** Amplitude de la courbe (décalage des points de contrôle, fraction de la distance départ-arrivée). */
  bend: number;
  /** Rotation maximale autour de la tangente (rad) : torsion du ruban. */
  roll: number;
  /** Échelle de la flexion (k) : multiplie la pente de la fenêtre le long de la courbe. */
  flex: number;
  /** Taille de découpage : nombre de cartes par défaut. */
  cards: number;
  /** Graine de la séquence (découpage, départs). */
  seed: number;
}

export const SEQUENCES: readonly SequenceSpec[] = [
  {
    id: 'A', title: 'Inscription', bg: '#f3e9dc', arrival: 'centerOut', start: 'center', bend: 0.45, roll: 0.5, flex: 1.2, cards: 220, seed: 11,
    block: { lines: ['PRISCA LVCIA', 'DOMVM', 'SVIS SVMPTIBVS', 'FECIT'], face: 'Cinzel', weight: 600, sizePx: 150, lineHeight: 1.22,
      align: 'center', tracking: 0.04, ink: '#6b1424' },
  },
  {
    id: 'B', title: 'Chiffres', bg: '#9fb0b6', arrival: 'leftToRight', start: 'camera', bend: 0.6, roll: 0.9, flex: 1.8, cards: 360, seed: 23,
    block: { lines: ['1848'], face: 'Anton', weight: 400, sizePx: 520, lineHeight: 1, align: 'center', tracking: 0.0, ink: '#101a2a' },
  },
  {
    id: 'C', title: 'Mot en arcs', bg: '#000000', arrival: 'random', start: 'side', bend: 1.1, roll: 1.4, flex: 2.2, cards: 420, seed: 37,
    block: { lines: ['MERIDIAN'], face: 'Anton', weight: 400, sizePx: 420, lineHeight: 1, align: 'center', tracking: 0.02, ink: '#ffffff' },
  },
];

/** Données d'une carte pour le shader (quatre vec4 par attribut d'instance). */
export interface CardData {
  /** Rectangle de la texture (u0, v0, u1, v1) : v0 = bas de la fenêtre (uv, flipY). */
  uv: [number, number, number, number];
  /** Position finale au centre (cx, cy) et taille (w, h), dans le plan du texte. */
  fin: [number, number, number, number];
  /** Départ (x, y, z) et roulis (rad). */
  p0: [number, number, number, number];
  /** Premier point de contrôle (x, y, z), libre en w. */
  p1: [number, number, number, number];
  /** Second point de contrôle (x, y, z), libre en w. */
  p2: [number, number, number, number];
  /** Retard d'arrivée (s), durée (s), retard de dispersion (s), flexion k (sans dimension). */
  timing: [number, number, number, number];
}

/** Hauteur du plan du texte pour un bloc de W × H pixels. */
export function planeHeight(W: number, H: number): number {
  return PLANE_WIDTH * H / W;
}

/** Fenêtres et paramètres de toutes les cartes d'une séquence, pour une texture de W × H pixels. Déterministe. */
export function layoutSequence(spec: SequenceSpec, W: number, H: number, count: number = spec.cards): CardData[] {
  // Taille minimale : 2,2 % du côté court de la texture, pour que `count` fenêtres tiennent.
  const minSide = Math.max(4, Math.round(0.022 * Math.min(W, H)));
  const wins: Window[] = splitWindows(W, H, count, { seed: spec.seed, minSide });
  const ranks = arrivalRanks(wins, W, H, spec.arrival, spec.seed);
  const rnd = mulberry32(spec.seed * 7919 + 1);
  const Ht = planeHeight(W, H);
  const out: CardData[] = [];
  wins.forEach((r, i) => {
    const rank = ranks[i]!;
    const wWorld = (r.x1 - r.x0) / W * PLANE_WIDTH;
    const hWorld = (r.y1 - r.y0) / W * PLANE_WIDTH;
    const cx = ((r.x0 + r.x1) / 2 / W - 0.5) * PLANE_WIDTH;
    const cy = (0.5 - (r.y0 + r.y1) / 2 / H) * Ht;
    const C: [number, number, number] = [cx, cy, 0];
    // Départ selon le mode.
    const j = (a: number) => (rnd() - 0.5) * a;
    let P0: [number, number, number];
    if (spec.start === 'center') P0 = [cx * 0.1 + j(0.3), cy * 0.1 + j(0.3), -1.0 - rnd() * 0.8];
    else if (spec.start === 'camera') P0 = [cx * 0.4 + j(0.8), cy * 0.4 + j(0.8), 1.5 + rnd() * 0.6];
    else P0 = [-PLANE_WIDTH * 0.9 - rnd() * 1.2, cy + j(1.0), 0.4 + rnd() * 0.8];
    const dist = Math.hypot(C[0] - P0[0], C[1] - P0[1], C[2] - P0[2]);
    // Arrivée tangente à l'axe x du plan : P2 = C − x̂·L2 ; P1 tiré autour du segment, décalé par `bend`.
    const L2 = Math.max(0.15, 0.4 * dist) * (0.6 + 0.4 * rnd());
    const P2: [number, number, number] = [cx - L2, cy + j(0.2 * dist), j(0.2 * dist)];
    const ang = rnd() * Math.PI * 2;
    const off = spec.bend * dist * (0.35 + 0.5 * rnd());
    const P1: [number, number, number] = [
      P0[0] + (P2[0] - P0[0]) * 0.4 + Math.cos(ang) * off,
      P0[1] + (P2[1] - P0[1]) * 0.4 + Math.sin(ang) * off,
      P0[2] + (P2[2] - P0[2]) * 0.4 + off * 0.5 * (rnd() - 0.3),
    ];
    const L = Math.hypot(P1[0] - P0[0], P1[1] - P0[1], P1[2] - P0[2]) + Math.hypot(P2[0] - P1[0], P2[1] - P1[1], P2[2] - P1[2])
      + Math.hypot(C[0] - P2[0], C[1] - P2[1], C[2] - P2[2]);
    // Pente de la flexion : l'arête la plus en retard de la carte accuse environ 4·flex·w/L de retard sur la courbe.
    const k = Math.min(0.6, spec.flex * 4 * wWorld / Math.max(L, 0.3));
    const dur = 1.0 + 0.4 * rnd();
    const delay = rank * (ASSEMBLY_S - 1.4);
    const outDelay = (1 - rank) * 0.6 + 0.2 * rnd();
    out.push({
      uv: [r.x0 / W, 1 - r.y1 / H, r.x1 / W, 1 - r.y0 / H],
      fin: [cx, cy, wWorld, hWorld],
      p0: [P0[0], P0[1], P0[2], j(spec.roll * 2)],
      p1: [P1[0], P1[1], P1[2], 0],
      p2: [P2[0], P2[1], P2[2], 0],
      timing: [delay, dur, outDelay, k],
    });
  });
  return out;
}
