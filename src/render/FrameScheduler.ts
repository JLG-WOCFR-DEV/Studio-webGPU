// Ordonnanceur de frame : des passes nommées, dans l'ordre d'enregistrement, chacune exécutée seulement si elle
// est « sale » (une entrée a changé) ou pas encore convergée (accumulation temporelle en cours).
//
// L'invalidation vient d'un ChangeTracker : il calcule à chaque frame une signature des entrées déclarées
// (lumières : direction, couleur, intensité ; objets : matrice monde, visibilité ; valeurs arbitraires) et compare
// avec la frame précédente. Une passe déclare ses dépendances par nom de traqueur.
import { type Object3D, type Light, Matrix4 } from 'three/webgpu';

export interface PassSpec {
  /** Traqueurs dont le changement invalide la passe. */
  deps?: readonly string[];
  /** Vrai tant que la passe doit encore tourner après invalidation (accumulation). Absent : une seule exécution. */
  converged?: () => boolean;
  /** Passe toujours exécutée (rendu principal, captures dépendant de la caméra). */
  always?: boolean;
  /** Passe active ? (une passe inactive n'est ni exécutée ni comptée). */
  enabled?: () => boolean;
  run: () => void;
}

interface Pass extends PassSpec { name: string; dirty: boolean; runs: number; skips: number; lastRan: boolean }

type Signature = number[];

interface Tracker { sample: () => Signature; last: Signature | null; changed: boolean }

const _m = new Matrix4();

export class FrameScheduler {
  private readonly passes: Pass[] = [];
  private readonly trackers = new Map<string, Tracker>();
  frame = 0;
  /** Force toutes les passes à chaque frame (mesure du pire cas, débogage). */
  forceAll = false;

  /** Traqueur générique : une fonction qui renvoie des nombres ; changement si l'un d'eux bouge de plus de `eps`. */
  track(name: string, sample: () => Signature): void {
    this.trackers.set(name, { sample, last: null, changed: true });
  }

  /** Traqueur d'objets : matrice monde et visibilité de chaque objet (liste évaluée à chaque frame). */
  trackObjects(name: string, objects: () => readonly Object3D[]): void {
    this.track(name, () => {
      const out: number[] = [];
      for (const o of objects()) {
        o.updateWorldMatrix(true, false);
        _m.copy(o.matrixWorld);
        out.push(o.visible ? 1 : 0, ...(_m.elements as number[]));
      }
      return out;
    });
  }

  /** Traqueur de lumière directionnelle : direction, couleur, intensité. */
  trackLight(name: string, light: () => Light & { target?: Object3D }): void {
    this.track(name, () => {
      const l = light();
      l.updateWorldMatrix(true, false);
      const e = l.matrixWorld.elements;
      const t = l.target ? (l.target.updateWorldMatrix(true, false), l.target.matrixWorld.elements) : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
      return [e[12]!, e[13]!, e[14]!, t[12]!, t[13]!, t[14]!, l.color.r, l.color.g, l.color.b, l.visible ? l.intensity : 0];
    });
  }

  add(name: string, spec: PassSpec): void {
    this.passes.push({ ...spec, name, dirty: true, runs: 0, skips: 0, lastRan: false });
  }

  /** Invalide une passe (ou toutes) à la main. */
  invalidate(name?: string): void {
    for (const p of this.passes) if (!name || p.name === name) p.dirty = true;
  }

  /** Une frame : échantillonne les traqueurs, puis exécute les passes dans l'ordre. */
  run(): void {
    for (const t of this.trackers.values()) {
      const s = t.sample();
      t.changed = t.last === null || s.length !== t.last.length || s.some((v, i) => Math.abs(v - t.last![i]!) > 1e-6 * (1 + Math.abs(v)));
      t.last = s;
    }
    for (const p of this.passes) {
      p.lastRan = false;
      // Invalidation avant le test d'activation : un changement pendant la désactivation vaut pour la réactivation.
      if (p.deps?.some((d) => this.trackers.get(d)?.changed)) p.dirty = true;
      if (p.enabled && !p.enabled()) continue;
      const due = this.forceAll || p.always || p.dirty || (p.converged ? !p.converged() : false);
      if (!due) { p.skips++; continue; }
      p.run();
      p.runs++; p.lastRan = true;
      p.dirty = false;
    }
    this.frame++;
  }

  /** État lisible (panneau, tests). */
  get status(): { name: string; ran: boolean; runs: number; skips: number; converged: boolean | null }[] {
    return this.passes.map((p) => ({ name: p.name, ran: p.lastRan, runs: p.runs, skips: p.skips, converged: p.converged ? p.converged() : null }));
  }

  changed(tracker: string): boolean { return this.trackers.get(tracker)?.changed ?? false; }
}
