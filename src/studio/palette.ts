// Palette de commandes (Ctrl+K ou ⌘K) et aide des raccourcis (touche « ? ») du Studio.
// La palette cherche dans les actions, décors, objets, objectifs, préréglages et dans tous les réglages des volets
// (« aller au réglage » ouvre son volet et lui donne le focus). Recherche sans accents ni casse, mots dans le désordre.

export interface Command {
  /** Rubrique affichée à droite (Action, Décor, Objet…). */
  group: string;
  label: string;
  /** Mots en plus pour la recherche (synonymes). */
  keywords?: string;
  /** Raccourci affiché. */
  shortcut?: string;
  run(): void;
}

const fold = (s: string): string => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

/** Note d'une commande pour la requête (mots séparés, tous requis) ; −1 : écartée. */
function score(c: Command, words: string[]): number {
  if (!words.length) return 0;
  const label = fold(c.label), hay = `${label} ${fold(c.group)} ${fold(c.keywords ?? '')}`;
  let s = 0;
  for (const w of words) {
    const i = hay.indexOf(w);
    if (i < 0) return -1;
    s += (label.startsWith(w) ? 30 : 0) + (i < label.length ? 10 : 0) + (/\s/.test(hay[i - 1] ?? ' ') ? 5 : 0) - i * 0.01;
  }
  return s;
}

export class CommandPalette {
  readonly el: HTMLElement;
  private readonly input: HTMLInputElement;
  private readonly list: HTMLUListElement;
  private items: Command[] = [];
  private shown: Command[] = [];
  private active = 0;
  private returnFocus: HTMLElement | null = null;

  constructor(private readonly commands: () => Command[]) {
    this.el = document.createElement('div');
    this.el.className = 'palette';
    this.el.hidden = true;
    this.el.dataset.history = 'off';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-modal', 'true');
    this.el.setAttribute('aria-label', 'Palette de commandes');
    const box = document.createElement('div');
    box.className = 'palette-box';
    this.input = document.createElement('input');
    this.input.type = 'text';
    this.input.className = 'palette-input';
    this.input.placeholder = 'Rechercher une action, un décor, un objet, un réglage…';
    this.input.setAttribute('role', 'combobox');
    this.input.setAttribute('aria-expanded', 'true');
    this.input.setAttribute('aria-controls', 'palette-list');
    this.input.setAttribute('aria-autocomplete', 'list');
    this.input.spellcheck = false;
    this.list = document.createElement('ul');
    this.list.className = 'palette-list';
    this.list.id = 'palette-list';
    this.list.setAttribute('role', 'listbox');
    this.list.setAttribute('aria-label', 'Résultats');
    const foot = document.createElement('p');
    foot.className = 'palette-foot';
    foot.innerHTML = '<kbd>↑</kbd><kbd>↓</kbd> choisir · <kbd>Entrée</kbd> lancer · <kbd>Échap</kbd> fermer · <kbd>?</kbd> raccourcis';
    box.append(this.input, this.list, foot);
    this.el.append(box);
    document.body.append(this.el);
    this.input.addEventListener('input', () => { this.active = 0; this.render(); });
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = this.shown.length;
        if (n) this.active = (this.active + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
        this.paintActive();
      } else if (e.key === 'Enter') { e.preventDefault(); this.launch(this.shown[this.active]); }
      else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.close(); }
      else if (e.key === 'Tab') e.preventDefault();
    });
    this.el.addEventListener('pointerdown', (e) => { if (e.target === this.el) this.close(); });
  }

  get open(): boolean { return !this.el.hidden; }

  show(): void {
    this.returnFocus = document.activeElement as HTMLElement | null;
    this.items = this.commands();
    this.input.value = '';
    this.active = 0;
    this.el.hidden = false;
    this.render();
    this.input.focus();
  }

  close(): void {
    if (this.el.hidden) return;
    this.el.hidden = true;
    this.returnFocus?.focus?.();
  }

  private launch(c: Command | undefined): void {
    if (!c) return;
    this.el.hidden = true;
    c.run();
  }

  private render(): void {
    const words = fold(this.input.value).split(/\s+/).filter(Boolean);
    const scored = this.items.map((c, i) => ({ c, s: score(c, words), i })).filter((x) => x.s >= 0);
    if (words.length) scored.sort((a, b) => b.s - a.s || a.i - b.i);
    this.shown = scored.slice(0, 60).map((x) => x.c);
    this.list.replaceChildren(...this.shown.map((c, i) => {
      const li = document.createElement('li');
      li.id = `palette-opt-${i}`;
      li.setAttribute('role', 'option');
      const name = document.createElement('span'); name.className = 'pl-label'; name.textContent = c.label;
      const group = document.createElement('span'); group.className = 'pl-group'; group.textContent = c.group;
      li.append(name);
      if (c.shortcut) { const k = document.createElement('kbd'); k.textContent = c.shortcut; li.append(k); }
      li.append(group);
      li.addEventListener('pointermove', () => { if (this.active !== i) { this.active = i; this.paintActive(); } });
      li.addEventListener('click', () => this.launch(c));
      return li;
    }));
    if (!this.shown.length) {
      const li = document.createElement('li'); li.className = 'pl-empty'; li.textContent = 'Aucun résultat';
      this.list.append(li);
    }
    this.paintActive();
  }

  private paintActive(): void {
    [...this.list.children].forEach((li, i) => li.setAttribute('aria-selected', String(i === this.active)));
    const cur = this.list.children[this.active] as HTMLElement | undefined;
    if (cur?.id) { this.input.setAttribute('aria-activedescendant', cur.id); cur.scrollIntoView({ block: 'nearest' }); }
    else this.input.removeAttribute('aria-activedescendant');
  }
}

/** Fenêtre d'aide : raccourcis et gestes, par rubrique. */
export class ShortcutHelp {
  readonly el: HTMLElement;
  private returnFocus: HTMLElement | null = null;
  constructor(sections: { title: string; rows: [string, string][] }[]) {
    this.el = document.createElement('div');
    this.el.className = 'palette help';
    this.el.hidden = true;
    this.el.dataset.history = 'off';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-modal', 'true');
    this.el.setAttribute('aria-labelledby', 'help-title');
    const box = document.createElement('div');
    box.className = 'palette-box help-box';
    const h = document.createElement('h2'); h.id = 'help-title'; h.textContent = 'Raccourcis et gestes';
    const close = document.createElement('button'); close.type = 'button'; close.className = 'help-close'; close.textContent = 'Fermer';
    close.addEventListener('click', () => this.close());
    const head = document.createElement('div'); head.className = 'help-head'; head.append(h, close);
    box.append(head);
    for (const s of sections) {
      const t = document.createElement('h3'); t.textContent = s.title;
      const dl = document.createElement('dl');
      for (const [keys, what] of s.rows) {
        const dt = document.createElement('dt');
        for (const k of keys.split(' + ')) { const kb = document.createElement('kbd'); kb.textContent = k; dt.append(kb); }
        const dd = document.createElement('dd'); dd.textContent = what;
        dl.append(dt, dd);
      }
      box.append(t, dl);
    }
    this.el.append(box);
    document.body.append(this.el);
    this.el.addEventListener('pointerdown', (e) => { if (e.target === this.el) this.close(); });
    this.el.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); this.close(); } });
  }
  get open(): boolean { return !this.el.hidden; }
  show(): void {
    this.returnFocus = document.activeElement as HTMLElement | null;
    this.el.hidden = false;
    (this.el.querySelector('.help-close') as HTMLElement).focus();
  }
  close(): void {
    if (this.el.hidden) return;
    this.el.hidden = true;
    this.returnFocus?.focus?.();
  }
}
