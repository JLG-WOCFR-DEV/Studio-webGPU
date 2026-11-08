/** A short procedural bubble resonance; exported so the actual sound can be measured offline. */
export function scheduleGlug(ctx: BaseAudioContext, radiusMetres: number, onEnd: (voice: OscillatorNode) => void = () => {}): OscillatorNode[] {
  const base = Math.max(110, Math.min(650, 3.26 / Math.max(radiusMetres, 0.001))), t = ctx.currentTime;
  return [0, 1].map(i => {
    const voice = ctx.createOscillator(), gain = ctx.createGain(), start = t + i * 0.024;
    voice.type = 'sine'; voice.frequency.setValueAtTime(base * (1.2 - i * 0.15), start);
    voice.frequency.exponentialRampToValueAtTime(base * 0.65, start + 0.13);
    gain.gain.setValueAtTime(0, start); gain.gain.linearRampToValueAtTime(0.07 / (i + 1), start + 0.006);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.16);
    voice.connect(gain); gain.connect(ctx.destination);
    voice.onended = () => { voice.disconnect(); gain.disconnect(); onEnd(voice); };
    voice.start(start); voice.stop(start + 0.17);
    return voice;
  });
}

/** Small synthesized bubble resonances, triggered by air admission, never a looping soundtrack. */
export class LiquidAudio {
  enabled = false;
  private context: AudioContext | null = null;
  private voices = new Set<OscillatorNode>();
  private heard = 0;
  private lastTime = -Infinity;

  async toggle(eventCount: number): Promise<boolean> {
    if (this.enabled) { this.enabled = false; this.silence(eventCount); return false; }
    this.context ??= new AudioContext();
    await this.context.resume();
    this.heard = eventCount;
    this.enabled = this.context.state === 'running';
    return this.enabled;
  }

  silence(eventCount = 0): void {
    for (const voice of this.voices) { try { voice.stop(); } catch { /* already ended */ } }
    this.voices.clear(); this.heard = eventCount; this.lastTime = -Infinity;
  }

  update(eventCount: number, radiusMetres: number): void {
    const fresh = eventCount > this.heard; this.heard = eventCount;
    const ctx = this.context;
    if (!fresh || !this.enabled || !ctx || ctx.state !== 'running' || document.hidden) return;
    const t = ctx.currentTime;
    // Coalesce catch-up ticks after a slow frame; do not queue delayed glugs.
    if (t - this.lastTime < 0.055) return;
    this.lastTime = t;
    for (const voice of scheduleGlug(ctx, radiusMetres, voice => this.voices.delete(voice))) this.voices.add(voice);
  }
}
