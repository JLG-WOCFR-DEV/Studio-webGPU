// Résolution dynamique : choisit l'échelle de rendu de la scène pour tenir une cadence cible. Le suréchantillonnage
// temporel (TAAU, pipeline.ts) reconstruit l'image à la taille du canevas : un changement d'échelle ne vide pas son
// historique et ne se voit pas comme un saut de netteté.
//
// Deux mesures par image :
//   - le temps de travail du GPU (somme des passes de l'image, requêtes d'horodatage WebGPU), quand il est disponible.
//     C'est la bonne mesure : elle dit à la fois « le GPU sature » et « il reste de la marge » ;
//   - l'intervalle entre deux images (requestAnimationFrame). Il est calé sur l'écran : à 60 Hz il vaut 16,7 ms que le GPU
//     soit à 30 % ou à 95 % de charge, et il grandit aussi quand c'est le processeur qui limite. Il ne sert que sans
//     mesure du GPU.
//
// Décision par fenêtre d'au moins `window` ms, sur la médiane (une image de compilation ne compte pas).
// Avec mesure du GPU :
//   - descente d'un cran si le GPU dépasse `high` du budget (deux crans au-delà d'une fois et demie le budget) ;
//   - montée d'un cran si le coût prédit au cran supérieur (∝ pixels rendus) reste sous `low` du budget, deux fenêtres de
//     suite. L'intervalle est ignoré : une image lente à GPU peu chargé est limitée par le processeur, et rendre moins
//     de pixels n'y changerait rien.
// Sans mesure du GPU :
//   - descente si l'intervalle dépasse `slow` fois le budget. Si la descente n'améliore pas l'intervalle d'au moins 5 %,
//     la résolution n'est pas la cause : retour au cran d'avant, et plus de descente pendant `hold` ms ;
//   - montée d'essai après `wait` ms de cadence tenue ; un essai raté revient au cran d'avant et double l'attente
//     (jusqu'à `maxWait`).
// Après un changement, une fenêtre est ignorée (réallocation des cibles, images en vol).

export interface DynamicResolutionOptions {
  /** Cadence visée (images par seconde). */
  targetFps: number;
  /** Échelles permises, croissantes ; la dernière est la pleine résolution. */
  steps: readonly number[];
  /** Durée minimale d'une fenêtre de mesure (ms). */
  window: number;
  /** Part du budget au-dessus de laquelle le GPU est jugé saturé. */
  high: number;
  /** Part du budget sous laquelle le coût prédit au cran supérieur autorise la montée. */
  low: number;
  /** Sans mesure du GPU : rapport intervalle / budget au-delà duquel la cadence est jugée perdue. */
  slow: number;
  /** Sans mesure du GPU : attente avant un essai de montée (ms), et son plafond. */
  wait: number;
  maxWait: number;
  /** Sans mesure du GPU : durée sans descente après une descente restée sans effet (ms). */
  hold: number;
}

export const DYNAMIC_RESOLUTION_DEFAULTS: DynamicResolutionOptions = {
  targetFps: 60, steps: [0.5, 0.59, 0.67, 0.77, 0.87, 1], window: 500, high: 0.92, low: 0.72, slow: 1.15, wait: 3000, maxWait: 24000, hold: 15000,
};

const median = (a: number[]): number => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]!; };

export class DynamicResolution {
  readonly options: DynamicResolutionOptions;
  private index: number;
  private intervals: number[] = [];
  private gpu: number[] = [];
  private elapsed = 0;
  private settle = true;
  private calm = 0;
  /** Sans mesure du GPU : temps de cadence tenue au cran courant, attente en cours, cran de l'essai en cours (−1 : aucun). */
  private stable = 0;
  private wait: number;
  private trial = -1;
  /** Sans mesure du GPU : intervalle et cran d'avant la dernière descente (à vérifier), temps restant sans descente. */
  private before: { interval: number; index: number } | null = null;
  private held = 0;

  constructor(options: Partial<DynamicResolutionOptions> = {}) {
    this.options = { ...DYNAMIC_RESOLUTION_DEFAULTS, ...options };
    this.index = this.options.steps.length - 1;
    this.wait = this.options.wait;
  }

  /** Échelle courante. */
  get scale(): number { return this.options.steps[this.index]!; }

  /** Budget d'une image (ms). */
  get budget(): number { return 1000 / this.options.targetFps; }

  /** Repart de la pleine résolution (changement de scène, de mode). */
  reset(): void {
    this.index = this.options.steps.length - 1;
    this.wait = this.options.wait;
    this.trial = -1; this.before = null; this.held = 0;
    this.clear();
  }

  private clear(): void {
    this.intervals = []; this.gpu = []; this.elapsed = 0; this.settle = true; this.calm = 0; this.stable = 0;
  }

  /**
   * Une image affichée : `interval` (ms) depuis la précédente, `gpuMs` le temps de travail GPU d'une image récente s'il
   * est connu. Renvoie la nouvelle échelle quand elle change, sinon null.
   */
  frame(interval: number, gpuMs: number | null = null): number | null {
    // Onglet masqué, pause, point d'arrêt : la fenêtre en cours ne vaut plus rien.
    if (!(interval > 0) || interval > 1000) { this.clear(); return null; }
    this.intervals.push(interval);
    if (gpuMs !== null && gpuMs > 0) this.gpu.push(gpuMs);
    this.elapsed += interval;
    if (this.elapsed < this.options.window || this.intervals.length < 8) return null;

    const o = this.options, budget = this.budget, top = o.steps.length - 1;
    const span = this.elapsed, interval50 = median(this.intervals), gpu50 = this.gpu.length >= 3 ? median(this.gpu) : null;
    const settling = this.settle;
    this.intervals = []; this.gpu = []; this.elapsed = 0; this.settle = false;
    if (settling) return null;

    if (gpu50 !== null) {
      this.before = null; this.trial = -1;
      if (gpu50 > o.high * budget) return this.index === 0 ? null : this.move(Math.max(0, this.index - (gpu50 > 1.5 * budget ? 2 : 1)));
      if (this.index === top) return null;
      // Coût par pixel rendu : prédiction au cran supérieur, part fixe de l'image comprise (prudente).
      const up = o.steps[this.index + 1]! / this.scale;
      if (gpu50 * up * up < o.low * budget) { if (++this.calm >= 2) return this.move(this.index + 1); } else this.calm = 0;
      return null;
    }

    // ---- Sans mesure du GPU.
    this.held = Math.max(0, this.held - span);
    if (this.before) {
      // La descente précédente n'a rien changé : le processeur limite, pas les pixels.
      const { interval: was, index } = this.before;
      this.before = null;
      if (interval50 > 0.95 * was) { this.held = o.hold; return this.move(index); }
    }
    if (interval50 > o.slow * budget) {
      this.stable = 0;
      if (this.trial === this.index) {
        // Essai de montée raté : retour au cran d'avant, prochaine tentative plus tard.
        this.wait = Math.min(o.maxWait, this.wait * 2); this.trial = -1;
        return this.move(this.index - 1);
      }
      if (this.index === 0 || this.held > 0) return null;
      this.before = { interval: interval50, index: this.index };
      return this.move(Math.max(0, this.index - (interval50 > 1.5 * budget ? 2 : 1)));
    }
    if (this.index === top) { this.stable = 0; return null; }
    // Cadence tenue : un essai de montée qui a tenu toute l'attente est acquis, et l'attente revient à sa base.
    this.stable += span;
    if (this.stable < this.wait) return null;
    if (this.trial === this.index) this.wait = o.wait;
    this.trial = this.index + 1;
    return this.move(this.index + 1);
  }

  private move(index: number): number {
    this.index = index;
    this.clear();
    return this.scale;
  }
}
