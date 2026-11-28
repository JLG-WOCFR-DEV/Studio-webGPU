// Comparateur avant / après en rideau : l'image A est figée (copie du canevas au moment du clic), l'image B reste en
// direct dessous ; une poignée verticale règle la séparation (glisser, ou flèches au clavier). Sert à juger un réglage,
// un préréglage, une lightmap ou un lancer de rayons contre le temps réel, au même cadrage (la chorégraphie est
// suspendue tant que le rideau est ouvert, voir main.ts).

export class CompareCurtain {
  readonly el: HTMLElement;
  private readonly still: HTMLCanvasElement;
  private readonly handle: HTMLElement;
  private readonly tagA: HTMLElement;
  private readonly tagB: HTMLElement;
  private split = 0.5;
  /** Ce qui a été figé en A (libellé affiché). */
  private labelA = 'A';
  onClose: () => void = () => {};

  constructor(private readonly host: HTMLElement, private readonly canvas: HTMLCanvasElement, private readonly redraw: () => void) {
    this.el = document.createElement('div');
    this.el.className = 'compare';
    this.el.hidden = true;
    this.el.dataset.history = 'off';
    this.still = document.createElement('canvas');
    this.still.className = 'compare-still';
    this.still.setAttribute('aria-hidden', 'true');
    this.handle = document.createElement('div');
    this.handle.className = 'compare-handle';
    this.handle.tabIndex = 0;
    this.handle.setAttribute('role', 'slider');
    this.handle.setAttribute('aria-label', 'Séparation entre l’image figée A et l’image en direct B');
    this.handle.setAttribute('aria-valuemin', '0');
    this.handle.setAttribute('aria-valuemax', '100');
    this.tagA = document.createElement('span'); this.tagA.className = 'compare-tag compare-tag-a';
    this.tagB = document.createElement('span'); this.tagB.className = 'compare-tag compare-tag-b'; this.tagB.textContent = 'B · en direct';
    const bar = document.createElement('div');
    bar.className = 'compare-bar';
    const refreeze = document.createElement('button'); refreeze.type = 'button'; refreeze.textContent = 'Refiger A';
    refreeze.addEventListener('click', () => this.freeze(this.labelA));
    const close = document.createElement('button'); close.type = 'button'; close.textContent = 'Fermer le rideau';
    close.addEventListener('click', () => this.close());
    bar.append(refreeze, close);
    this.el.append(this.still, this.handle, this.tagA, this.tagB, bar);
    // Juste après le conteneur du canevas, pas dedans (« #canvas-host canvas » reste le seul canevas de rendu) : avant
    // l'interface dans l'ordre du document, donc dessous (les volets restent lisibles par-dessus l'image A).
    host.after(this.el);

    const drag = (e: PointerEvent): void => {
      const r = this.el.getBoundingClientRect();
      this.setSplit((e.clientX - r.left) / Math.max(1, r.width));
    };
    this.handle.addEventListener('pointerdown', (e) => {
      e.preventDefault(); e.stopPropagation();
      this.handle.setPointerCapture(e.pointerId);
      this.handle.classList.add('dragging');
    });
    this.handle.addEventListener('pointermove', (e) => { if (this.handle.hasPointerCapture(e.pointerId)) drag(e); });
    const end = (e: PointerEvent): void => { if (this.handle.hasPointerCapture(e.pointerId)) this.handle.releasePointerCapture(e.pointerId); this.handle.classList.remove('dragging'); };
    this.handle.addEventListener('pointerup', end);
    this.handle.addEventListener('pointercancel', end);
    this.handle.addEventListener('keydown', (e) => {
      const step = e.shiftKey ? 0.1 : 0.02;
      if (e.key === 'ArrowLeft') this.setSplit(this.split - step);
      else if (e.key === 'ArrowRight') this.setSplit(this.split + step);
      else if (e.key === 'Home') this.setSplit(0);
      else if (e.key === 'End') this.setSplit(1);
      else if (e.key === 'Escape') this.close();
      else return;
      e.preventDefault(); e.stopPropagation();
    });
    new ResizeObserver(() => { if (this.active) this.close(); }).observe(host);
  }

  get active(): boolean { return !this.el.hidden; }

  /** Fige l'image en cours en A (rendu immédiat puis copie, dans la même tâche que le rendu) et ouvre le rideau. */
  freeze(label = 'A · figée'): void {
    this.labelA = label;
    this.redraw();
    const w = this.canvas.width, h = this.canvas.height;
    this.still.width = w; this.still.height = h;
    const g = this.still.getContext('2d');
    if (!g) return;
    g.drawImage(this.canvas, 0, 0, w, h);
    this.tagA.textContent = label;
    this.el.hidden = false;
    this.setSplit(this.split);
    this.handle.focus({ preventScroll: true });
  }

  close(): void {
    if (this.el.hidden) return;
    this.el.hidden = true;
    this.onClose();
  }

  private setSplit(v: number): void {
    this.split = Math.min(1, Math.max(0, v));
    const pct = this.split * 100;
    // A à gauche de la poignée : la copie figée est coupée à droite, l'image en direct se voit au-delà.
    this.still.style.clipPath = `inset(0 ${100 - pct}% 0 0)`;
    this.handle.style.left = `${pct}%`;
    this.handle.setAttribute('aria-valuenow', String(Math.round(pct)));
    this.handle.setAttribute('aria-valuetext', `${Math.round(pct)} % de l’image figée A`);
    this.tagA.style.opacity = pct < 12 ? '0' : '1';
    this.tagB.style.opacity = pct > 88 ? '0' : '1';
  }
}
