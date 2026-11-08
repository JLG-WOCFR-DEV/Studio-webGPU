/** Mini-framework de panneau (sans dépendance). Chaque contrôle se ré-synchronise via refresh(). */

type Getter<T> = () => T;
type Setter<T> = (v: T) => void;

export interface Control { el: HTMLElement; refresh(): void; setVisible(v: boolean): void }

let uid = 0;
const nextId = (p: string) => `${p}-${++uid}`;

function h<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string): HTMLElementTagNameMap[K] {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

function wrap(el: HTMLElement, refresh: () => void): Control {
  return { el, refresh, setVisible: (v) => { el.hidden = !v; } };
}

type Value = string | number | boolean;
/** Réglage transférable : lecture, écriture, validité d'une valeur reçue, et actif ou non. */
interface Tracked { get(): Value; set(v: Value): void; accepts(v: unknown): boolean; disabled?(): boolean }

export class Panel {
  readonly controls: Control[] = [];
  private readonly values = new Map<string, Tracked>();
  constructor(readonly root: HTMLElement) {}

  /** Clé « section/libellé » (les libellés se répètent d'une section à l'autre). */
  private track(parent: HTMLElement, label: string, t: Tracked): void {
    const base = `${parent.querySelector('.sec-title')?.textContent ?? ''}/${label}`;
    let key = base;
    for (let n = 2; this.values.has(key); n++) key = `${base}#${n}`;
    this.values.set(key, t);
  }

  /** Valeurs des curseurs, interrupteurs, couleurs et choix, par clé : transfert vers une autre page (changement de moteur). */
  state(): Record<string, Value> {
    return Object.fromEntries([...this.values].map(([k, t]) => [k, t.get()]));
  }

  /** Réapplique un `state()` : seules les clés connues, actives, valides et différentes sont écrites. */
  restore(s: Record<string, unknown>): void {
    for (const [k, t] of this.values) {
      const v = s[k];
      if (v === undefined || v === t.get() || !t.accepts(v) || t.disabled?.()) continue;
      t.set(v as Value);
    }
    this.refreshAll();
  }

  section(title: string, note?: string): HTMLElement {
    const s = h('section', 'sec');
    const head = h('header', 'sec-head');
    head.append(h('h2', 'sec-title', title));
    if (note) head.append(h('span', 'sec-note', note));
    s.append(head);
    this.root.append(s);
    return s;
  }

  private add(parent: HTMLElement, c: Control): Control { parent.append(c.el); this.controls.push(c); return c; }

  segmented<T extends string | number>(parent: HTMLElement, label: string, options: readonly { value: T; label: string }[], get: Getter<T>, set: Setter<T>): Control {
    const row = h('div', 'row row-seg');
    const id = nextId('seg');
    const lab = h('span', 'lbl', label); lab.id = id;
    const seg = h('div', 'seg'); seg.setAttribute('role', 'radiogroup'); seg.setAttribute('aria-labelledby', id);
    const btns = options.map((o) => {
      const b = h('button', 'seg-btn', o.label); b.type = 'button'; b.setAttribute('role', 'radio');
      b.addEventListener('click', () => { set(o.value); this.refreshAll(); });
      seg.append(b); return { b, v: o.value };
    });
    // Groupe radio : une seule étape de tabulation (le choix courant), flèches et Début/Fin pour changer de choix.
    seg.addEventListener('keydown', (e) => {
      const i = btns.findIndex(({ b }) => b === document.activeElement);
      const step = e.key === 'ArrowRight' || e.key === 'ArrowDown' ? 1 : e.key === 'ArrowLeft' || e.key === 'ArrowUp' ? -1 : 0;
      const j = e.key === 'Home' ? 0 : e.key === 'End' ? btns.length - 1 : step ? (i + step + btns.length) % btns.length : -1;
      if (i < 0 || j < 0) return;
      e.preventDefault(); e.stopPropagation();
      btns[j]!.b.focus(); btns[j]!.b.click();
    });
    if (label) row.append(lab);
    row.append(seg);
    this.track(parent, label, { get, set: set as Setter<Value>, accepts: (v) => options.some((o) => o.value === v) });
    return this.add(parent, wrap(row, () => {
      const cur = get();
      const any = btns.some(({ v }) => v === cur);
      btns.forEach(({ b, v }, i) => {
        const on = v === cur; b.classList.toggle('on', on); b.setAttribute('aria-checked', String(on));
        b.tabIndex = on || (!any && i === 0) ? 0 : -1;
      });
    }));
  }

  slider(parent: HTMLElement, label: string, min: number, max: number, step: number, get: Getter<number>, set: Setter<number>, fmt: (v: number) => string = (v) => v.toFixed(2), aux?: () => string): Control {
    const row = h('div', 'row row-slider');
    const id = nextId('rng');
    const lab = h('label', 'lbl', label); lab.htmlFor = id;
    const val = h('output', 'val');
    const input = h('input', 'rng'); input.type = 'range'; input.id = id;
    input.min = String(min); input.max = String(max); input.step = String(step);
    const auxEl = h('span', 'aux');
    input.addEventListener('input', () => { set(parseFloat(input.value)); val.textContent = fmt(get()); if (aux) auxEl.textContent = aux(); });
    input.addEventListener('change', () => this.refreshAll());
    const top = h('div', 'row-top'); top.append(lab, val);
    row.append(top, input);
    if (aux) row.append(auxEl);
    this.track(parent, label, { get, set: set as Setter<Value>, accepts: (v) => typeof v === 'number' && v >= min && v <= max });
    return this.add(parent, wrap(row, () => {
      const v = get(); input.value = String(v); val.textContent = fmt(v); if (aux) auxEl.textContent = aux();
      const t = (v - min) / (max - min); input.style.setProperty('--t', String(Math.min(1, Math.max(0, t))));
    }));
  }

  /** `disabled` (optionnel) : interrupteur grisé et inopérant quand il renvoie vrai. */
  toggle(parent: HTMLElement, label: string, get: Getter<boolean>, set: Setter<boolean>, disabled?: Getter<boolean>): Control {
    const row = h('label', 'row row-toggle');
    const input = h('input', 'tgl'); input.type = 'checkbox'; input.id = nextId('tgl');
    input.addEventListener('change', () => { set(input.checked); this.refreshAll(); });
    row.append(h('span', 'lbl', label), input);
    this.track(parent, label, { get, set: set as Setter<Value>, accepts: (v) => typeof v === 'boolean', disabled });
    return this.add(parent, wrap(row, () => {
      input.checked = get();
      input.disabled = disabled?.() ?? false;
      row.classList.toggle('off', input.disabled);
    }));
  }

  color(parent: HTMLElement, label: string, get: Getter<string>, set: Setter<string>): Control {
    const row = h('label', 'row row-color');
    const input = h('input', 'clr'); input.type = 'color'; input.id = nextId('clr');
    const val = h('span', 'val');
    input.addEventListener('input', () => { set(input.value); val.textContent = input.value; });
    row.append(h('span', 'lbl', label), val, input);
    this.track(parent, label, { get, set: set as Setter<Value>, accepts: (v) => typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) });
    return this.add(parent, wrap(row, () => { const v = get(); input.value = v; val.textContent = v; }));
  }

  /** `disabled` (optionnel) : bouton grisé et inopérant quand il renvoie vrai. */
  button(parent: HTMLElement, label: string, run: () => void, disabled?: Getter<boolean>): Control {
    const row = h('div', 'row row-button');
    const b = h('button', 'seg-btn', label); b.type = 'button';
    b.addEventListener('click', () => { run(); this.refreshAll(); });
    row.append(b);
    return this.add(parent, wrap(row, () => { b.disabled = disabled?.() ?? false; }));
  }

  /** Barre de progression : `value` 0..1, ou null (avancement inconnu : barre animée) ; `text` dessous, sur plusieurs lignes. */
  meter(parent: HTMLElement, label: string, get: Getter<{ value: number | null; text: string }>): Control {
    const row = h('div', 'row row-meter');
    const val = h('span', 'val');
    const top = h('div', 'row-top'); top.append(h('span', 'lbl', label), val);
    const bar = h('div', 'meter'); const fill = h('i'); bar.append(fill);
    bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-label', label);
    bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', '100');
    const auxEl = h('span', 'aux');
    row.append(top, bar, auxEl);
    return this.add(parent, wrap(row, () => {
      const m = get();
      const pct = Math.round(Math.min(1, Math.max(0, m.value ?? 0)) * 100);
      val.textContent = m.value === null ? '' : `${pct} %`;
      auxEl.textContent = m.text;
      bar.classList.toggle('indeterminate', m.value === null);
      fill.style.width = m.value === null ? '' : `${pct}%`;
      if (m.value === null) bar.removeAttribute('aria-valuenow'); else bar.setAttribute('aria-valuenow', String(pct));
    }));
  }

  readout(parent: HTMLElement, label: string, get: Getter<string>): Control {
    const row = h('div', 'row row-readout');
    const val = h('span', 'val');
    row.append(h('span', 'lbl', label), val);
    return this.add(parent, wrap(row, () => { val.textContent = get(); }));
  }

  refreshAll(): void { for (const c of this.controls) c.refresh(); }
}
