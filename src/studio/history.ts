// Historique Annuler / Rétablir et « looks » (jeux de réglages nommés) du Studio.
//
// Les réglages vivent dans des contrôles natifs (curseurs, cases, listes, couleurs) et dans les groupes radio du
// mini-framework de panneau (src/lab/ui.ts). Plutôt que de doubler chaque réglage d'un état sérialisable, l'historique
// photographie ces contrôles : au début d'un geste (appui, touche, prise de focus), puis à sa fin (`change`, clic) ; la
// différence devient une entrée. Annuler réécrit les anciennes valeurs et émet les mêmes événements qu'un geste
// (`input`, `change`, clic), donc passe par les gestionnaires existants : aucun réglage n'est oublié, aucun n'est
// appliqué de travers. Les changements faits par la page entre deux gestes (fonte automatique, préréglage recompilé)
// sont absorbés au geste suivant, sans entrée.
//
// Hors historique : `[data-history="off"]` et ses descendants (contrôles qui rechargent la page, calques de
// l'étiquette, qui ont leur propre entrée), fichiers, boutons ordinaires.

export interface HistoryEntry { label: string; undo(): void; redo(): void }

type Field = HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
/** Contrôle suivi : champ natif, ou groupe radio (valeur : libellé du bouton choisi). */
interface Ctl { key: string; el: Field | HTMLElement; radio: boolean }

const MAX_ENTRIES = 200;
/** Deux ajustements du même réglage à moins de ce délai (ms) font une seule entrée (flèches du clavier, molette). */
const MERGE_MS = 800;

/** Libellé lisible d'un contrôle : son <label>, son aria-label, la ligne de panneau, sinon sa clé. */
export function labelOf(el: HTMLElement): string {
  const own = el.getAttribute('aria-label');
  if (own) return own;
  const by = el.getAttribute('aria-labelledby');
  if (by) { const t = document.getElementById(by)?.textContent?.trim(); if (t) return t; }
  const lab = (el as Field).labels?.[0] ?? el.closest('label');
  if (lab?.textContent?.trim()) return lab.textContent.trim().replace(/\s+/g, ' ');
  const row = el.closest('.row, .ctl, .grp');
  const lbl = row?.querySelector('.lbl, label, .name, h3')?.textContent?.trim();
  return lbl || el.id || 'réglage';
}

export class SettingsHistory {
  private readonly undoStack: HistoryEntry[] = [];
  private readonly redoStack: HistoryEntry[] = [];
  private baseline = new Map<string, string>();
  private applying = false;
  /** Geste en cours (événements `input` depuis la dernière photo) : la photo de début de geste attend. */
  private dirty = false;
  private pending = 0;
  /** Dernière entrée née d'un geste, pour y fondre l'ajustement suivant du même réglage. */
  private last: { entry: HistoryEntry; changes: [string, string, string][]; t: number } | null = null;
  /** Appelé après chaque changement de la pile (boutons Annuler et Rétablir). */
  onChange: () => void = () => {};

  constructor(private readonly roots: () => HTMLElement[]) {
    const start = (e: Event): void => {
      if (this.applying || this.dirty || !this.inScope(e.target)) return;
      this.baseline = this.snapshot();
    };
    const end = (e: Event): void => {
      if (this.applying || !this.inScope(e.target)) return;
      // Après les gestionnaires de la page (préréglages, ambiances qui écrivent d'autres curseurs).
      clearTimeout(this.pending);
      this.pending = window.setTimeout(() => this.commit(), 0);
    };
    for (const t of ['pointerdown', 'keydown', 'focusin']) document.addEventListener(t, start, true);
    document.addEventListener('input', (e) => { if (!this.applying && this.inScope(e.target)) this.dirty = true; }, true);
    document.addEventListener('change', end, true);
    document.addEventListener('click', end, true);
  }

  get canUndo(): boolean { return this.undoStack.length > 0; }
  get canRedo(): boolean { return this.redoStack.length > 0; }
  get undoLabel(): string | null { return this.undoStack.at(-1)?.label ?? null; }
  get redoLabel(): string | null { return this.redoStack.at(-1)?.label ?? null; }

  /** Dernière entrée (fusion des frappes successives d'une même édition). */
  peek(): HistoryEntry | undefined { return this.undoStack.at(-1); }

  /** Début d'un geste venu du code (commande de la palette) : l'état présent devient la référence. */
  mark(): void { if (!this.dirty) this.baseline = this.snapshot(); }

  /** Point de départ (après le démarrage) : l'état présent devient la référence, la pile est vide. */
  reset(): void { this.baseline = this.snapshot(); this.undoStack.length = 0; this.redoStack.length = 0; this.dirty = false; this.onChange(); }

  /** Entrée venue d'ailleurs (calques de l'étiquette, look appliqué). */
  push(entry: HistoryEntry): void {
    this.undoStack.push(entry);
    if (this.undoStack.length > MAX_ENTRIES) this.undoStack.shift();
    this.redoStack.length = 0;
    this.onChange();
  }

  /** Retire des entrées devenues sans objet (objet importé refermé) : Annuler ne doit pas annoncer un geste sans effet. */
  forget(test: (entry: HistoryEntry) => boolean): void {
    const before = this.undoStack.length + this.redoStack.length;
    for (const stack of [this.undoStack, this.redoStack]) {
      const kept = stack.filter((e) => !test(e));
      stack.splice(0, stack.length, ...kept);
    }
    if (this.last && test(this.last.entry)) this.last = null;
    if (this.undoStack.length + this.redoStack.length !== before) this.onChange();
  }

  undo(): string | null {
    const e = this.undoStack.pop();
    if (!e) return null;
    this.run(() => e.undo());
    this.redoStack.push(e);
    this.onChange();
    return e.label;
  }

  redo(): string | null {
    const e = this.redoStack.pop();
    if (!e) return null;
    this.run(() => e.redo());
    this.undoStack.push(e);
    this.onChange();
    return e.label;
  }

  /** Valeurs de tous les contrôles suivis, par clé (look, lien partagé). */
  snapshot(): Map<string, string> {
    const m = new Map<string, string>();
    for (const c of this.controls()) m.set(c.key, read(c));
    return m;
  }

  /**
   * Applique des valeurs (look) comme une seule entrée d'historique ; clés inconnues ou contrôles absents de cette
   * scène ignorés. Renvoie le nombre de réglages changés.
   */
  apply(values: Record<string, string>, label: string): number {
    const before = this.snapshot();
    const changes: [string, string, string][] = [];
    for (const [k, v] of Object.entries(values)) {
      const old = before.get(k);
      if (old !== undefined && old !== v) changes.push([k, old, v]);
    }
    if (!changes.length) return 0;
    this.run(() => this.write(changes.map(([k, , v]) => [k, v])));
    // Effets en chaîne (un préréglage réécrit d'autres curseurs) : la différence réelle fait l'entrée.
    const after = this.snapshot();
    const real = [...after].filter(([k, v]) => before.get(k) !== v).map(([k, v]) => [k, before.get(k)!, v] as [string, string, string]);
    this.push(this.entry(label, real));
    return real.length;
  }

  private commit(): void {
    this.dirty = false;
    const now = this.snapshot();
    const changes: [string, string, string][] = [];
    for (const [k, v] of now) { const old = this.baseline.get(k); if (old !== undefined && old !== v) changes.push([k, old, v]); }
    this.baseline = now;
    if (!changes.length) return;
    // Même réglage ajusté coup sur coup (une flèche du clavier émet `change` à chaque appui) : une seule entrée, qui
    // garde la valeur d'avant le premier appui. Sans cela, Annuler ne défaisait qu'un cran, selon la vitesse de frappe.
    const t = performance.now(), L = this.last;
    if (L && this.undoStack.at(-1) === L.entry && t - L.t < MERGE_MS && L.changes.length === changes.length
      && changes.every(([k]) => L.changes.some(([lk]) => lk === k))) {
      for (const [k, , v] of changes) L.changes.find(([lk]) => lk === k)![2] = v;
      L.t = t;
      // Retour à la valeur de départ (interrupteur basculé deux fois) : l'entrée n'a plus rien à annuler.
      if (L.changes.every(([, old, v]) => old === v)) { this.undoStack.pop(); this.last = null; }
      this.redoStack.length = 0;
      this.onChange();
      return;
    }
    const first = this.controls().find((c) => c.key === changes[0]![0]);
    const label = first ? labelOf(first.el) + (changes.length > 1 ? ` (+${changes.length - 1})` : '') : 'Réglage';
    const entry = this.entry(label, changes);
    this.push(entry);
    this.last = { entry, changes, t };
  }

  private entry(label: string, changes: [string, string, string][]): HistoryEntry {
    return {
      label,
      undo: () => this.write(changes.map(([k, old]) => [k, old])),
      redo: () => this.write(changes.map(([k, , v]) => [k, v])),
    };
  }

  private run(fn: () => void): void {
    this.applying = true;
    try { fn(); } finally { this.applying = false; }
    this.baseline = this.snapshot();
    this.dirty = false;
  }

  private write(values: [string, string][]): void {
    const byKey = new Map(this.controls().map((c) => [c.key, c]));
    // Groupes radio d'abord (préréglages), puis les curseurs qu'ils auraient réécrits reprennent leur valeur.
    const sorted = [...values].sort((a, b) => Number(byKey.get(b[0])?.radio ?? false) - Number(byKey.get(a[0])?.radio ?? false));
    for (const [k, v] of sorted) { const c = byKey.get(k); if (c) write(c, v); }
  }

  private inScope(t: EventTarget | null): boolean {
    const el = t as HTMLElement | null;
    if (!el?.closest || el.closest('[data-history="off"]')) return false;
    return this.roots().some((r) => r.contains(el));
  }

  /** Contrôles suivis, relus à chaque fois (les volets se construisent et se reconstruisent). */
  private controls(): Ctl[] {
    const out: Ctl[] = [];
    const seen = new Map<string, number>();
    const add = (key: string, el: Field | HTMLElement, radio: boolean): void => {
      const n = (seen.get(key) ?? 0) + 1;
      seen.set(key, n);
      out.push({ key: n > 1 ? `${key}#${n}` : key, el, radio });
    };
    for (const root of this.roots()) {
      for (const el of root.querySelectorAll<HTMLElement>('input, select, textarea, [role="radiogroup"]')) {
        if (el.closest('[data-history="off"]')) continue;
        if (el instanceof HTMLInputElement && ['file', 'button', 'submit', 'reset', 'hidden', 'radio'].includes(el.type)) continue;
        // Clé stable d'une visite à l'autre (looks) : l'identifiant écrit dans la page ; sinon (contrôles des panneaux,
        // numérotés à la construction : rng-12, tgl-3…) la section et le libellé.
        const generated = !el.id || /^(rng|tgl|clr|seg)-\d+$/.test(el.id);
        const key = generated ? `${el.closest('.sec')?.querySelector('.sec-title')?.textContent?.trim() ?? ''}/${labelOf(el)}` : el.id;
        add(key, el, el.getAttribute('role') === 'radiogroup');
      }
    }
    return out;
  }
}

function read(c: Ctl): string {
  if (c.radio) return c.el.querySelector('[role="radio"][aria-checked="true"]')?.textContent?.trim() ?? '';
  const el = c.el as Field;
  return el instanceof HTMLInputElement && el.type === 'checkbox' ? (el.checked ? '1' : '0') : el.value;
}

function write(c: Ctl, v: string): void {
  if (c.radio) {
    const b = [...c.el.querySelectorAll<HTMLElement>('[role="radio"]')].find((x) => x.textContent?.trim() === v);
    if (b && b.getAttribute('aria-checked') !== 'true' && !(b as HTMLButtonElement).disabled) b.click();
    return;
  }
  const el = c.el as Field;
  if (el instanceof HTMLInputElement && el.type === 'checkbox') {
    const on = v === '1';
    if (el.checked === on || el.disabled) return;
    el.checked = on;
  } else {
    if (el.value === v || el.disabled) return;
    el.value = v;
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

// ---------------------------------------------------------------- looks

export interface Look { name: string; date: string; values: Record<string, string> }
const LOOKS_KEY = 'studio.looks';

export function storedLooks(): Look[] {
  try {
    const v = JSON.parse(localStorage.getItem(LOOKS_KEY) ?? '[]') as unknown;
    return Array.isArray(v) ? v.filter((l): l is Look => !!l && typeof l === 'object' && typeof (l as Look).name === 'string' && typeof (l as Look).values === 'object') : [];
  } catch { return []; }
}
export function storeLooks(looks: Look[]): boolean {
  try { localStorage.setItem(LOOKS_KEY, JSON.stringify(looks)); return true; } catch { return false; }
}
export function parseLook(text: string): Look | null {
  try {
    const v = JSON.parse(text) as Partial<Look> & { studioLook?: number };
    if (!v || typeof v.values !== 'object' || v.values === null) return null;
    const values = Object.fromEntries(Object.entries(v.values).filter(([, x]) => typeof x === 'string')) as Record<string, string>;
    return { name: typeof v.name === 'string' ? v.name.slice(0, 80) : 'Look importé', date: typeof v.date === 'string' ? v.date : new Date().toISOString(), values };
  } catch { return null; }
}
export const lookFile = (l: Look): string => JSON.stringify({ studioLook: 1, ...l }, null, 1);

const b64url = (bytes: Uint8Array): string => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
const unb64url = (s: string): Uint8Array => Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
async function pipe(bytes: Uint8Array, stream: CompressionStream | DecompressionStream): Promise<Uint8Array> {
  const out = new Response(new Blob([bytes as BlobPart]).stream().pipeThrough(stream));
  return new Uint8Array(await out.arrayBuffer());
}
/** Look compressé pour un fragment d'adresse (#look=…). */
export async function encodeLook(l: Look): Promise<string> {
  return b64url(await pipe(new TextEncoder().encode(JSON.stringify(l)), new CompressionStream('deflate-raw')));
}
export async function decodeLook(s: string): Promise<Look | null> {
  try { return parseLook(new TextDecoder().decode(await pipe(unb64url(s), new DecompressionStream('deflate-raw')))); } catch { return null; }
}
