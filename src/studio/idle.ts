// Mise en veille du rendu : quand la vue et la scène sont fixes depuis un moment, la page cesse de redessiner la même
// image (le canevas garde la dernière). Réveil au premier geste, au premier changement de la vue, ou dès qu'un
// sous-système se remet à bouger. La TRAA et les caustiques cumulées ont convergé pendant le délai d'attente.

/** Délai sans geste ni mouvement avant la veille (ms) : ≈ 180 images à 60 i/s, la TRAA converge en 16 à 32. */
export const SLEEP_DELAY_MS = 3000;

export class RenderSleep {
  /** La page ne dessine plus (dernière image affichée). */
  asleep = false;
  /** Veille permise (?veille=0 la coupe : mesures de cadence, enregistrements). */
  enabled: boolean;
  /** Nombre de mises en veille depuis le chargement (tests, diagnostic). */
  sleeps = 0;
  private lastActivity = performance.now();
  private signature: Float64Array | null = null;

  constructor(enabled = true, private readonly delayMs = SLEEP_DELAY_MS, target: EventTarget = window) {
    this.enabled = enabled;
    // Phase de capture : un volet qui arrête la propagation réveille quand même la page.
    const wake = (): void => this.wake();
    for (const type of ['pointerdown', 'pointermove', 'wheel', 'keydown', 'input', 'change', 'resize', 'focus', 'touchstart']) {
      target.addEventListener(type, wake, { capture: true, passive: true });
    }
  }

  /** Activité (geste, réglage, changement venu du code) : réveil immédiat et nouveau délai. */
  wake(): void {
    this.lastActivity = performance.now();
    this.asleep = false;
  }

  /**
   * Une image de la boucle. `view` : état de la vue (matrices de la caméra, taille du tampon…) ; `calm` : aucun
   * sous-système n'anime la scène. Renvoie vrai s'il faut dessiner cette image.
   */
  frame(now: number, view: ArrayLike<number>, calm: boolean): boolean {
    if (!this.enabled) { this.asleep = false; return true; }
    const active = this.changed(view) || !calm;
    if (active) this.lastActivity = now;
    if (this.asleep) {
      if (!active) return false;
      this.asleep = false;
    }
    if (now - this.lastActivity >= this.delayMs) { this.asleep = true; this.sleeps++; }
    return true;
  }

  private changed(view: ArrayLike<number>): boolean {
    const prev = this.signature;
    if (!prev || prev.length !== view.length) { this.signature = Float64Array.from(view); return true; }
    let moved = false;
    for (let i = 0; i < view.length; i++) {
      const v = view[i]!;
      if (Math.abs(v - prev[i]!) > 1e-7 * Math.max(1, Math.abs(v))) { moved = true; prev[i] = v; }
    }
    return moved;
  }
}
