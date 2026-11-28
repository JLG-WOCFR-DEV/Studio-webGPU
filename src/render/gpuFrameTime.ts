// Temps GPU d'une image. r188 remplace `trackTimestamp` et `resolveTimestampsAsync` par GPUTimer (three #35412, #35519) ;
// l'ancienne voie reste pour les pages servies en r187 (`--stable`, « Reflets avancés »).
import * as THREE from 'three/webgpu';

interface Timer { begin(): void; end(): Promise<{ delta: number } | null> }
type TimerClass = new (renderer: THREE.WebGPURenderer) => Timer;
const TimerClass = (THREE as unknown as { GPUTimer?: TimerClass }).GPUTimer;

/** Options du renderer pour la mesure : rien en r188, où l'option retirée déclenche un avertissement. */
export const timestampOptions = (on: boolean): { trackTimestamp?: boolean } => (TimerClass ? {} : { trackTimestamp: on });

export class GpuFrameTime {
  private readonly timer: Timer | null;
  private readonly legacy: boolean;
  private pending = false;
  private measuring = false;
  private sample: number | null = null;

  /** Après `renderer.init()`. */
  constructor(private readonly renderer: THREE.WebGPURenderer, on: boolean) {
    const supported = on && renderer.hasFeature('timestamp-query');
    this.timer = supported && TimerClass ? new TimerClass(renderer) : null;
    this.legacy = supported && !TimerClass;
  }

  /** À appeler avant le rendu de l'image ; sans effet tant qu'une mesure est en lecture. */
  begin(): void {
    if (this.pending || this.measuring || !(this.timer || this.legacy)) return;
    this.measuring = true;
    this.timer?.begin();
  }

  /** À appeler après le rendu de l'image mesurée. */
  end(): void {
    if (!this.measuring) return;
    this.measuring = false;
    this.pending = true;
    const read: Promise<number | undefined> = this.timer ? this.timer.end().then(r => r?.delta)
      : (this.renderer as unknown as { resolveTimestampsAsync(type: string): Promise<number | undefined> }).resolveTimestampsAsync('render');
    read.then(ms => { if (typeof ms === 'number' && Number.isFinite(ms) && ms > 0) this.sample = ms; }, () => { /* mesure indisponible */ })
      .finally(() => { this.pending = false; });
  }

  /** Dernière mesure (ms), lue une fois ; null si aucune nouvelle. */
  take(): number | null {
    const ms = this.sample;
    this.sample = null;
    return ms;
  }
}
