// Volet de la carte holographique (tiroir « Objets et finitions ») : vignettes des six surfaces, puis les réglages de la
// surface choisie, de la carte de relief et de la finition de la carte, groupés comme dans holo.spot.
import { BUMP_PARAMS, CARD_PARAMS, defaults, HOLO_SURFACES, SURFACE_PARAMS, type HoloParam, type HoloSurface } from './holoCardParams.js';
import { defaultCardState, type HoloCard, type HoloCardState } from './holoCard.js';
import { isImportedRelief } from './holoCardRelief.js';
import { mountReliefPicker, RELIEF_MAP, RELIEF_OPTIONS } from './reliefPicker.js';

const STORE = 'studio.carte-holographique';

/** Réglages gardés dans ce navigateur (commodité locale ; un état illisible revient aux valeurs de holo.spot). */
export function loadCardState(): HoloCardState {
  const state = defaultCardState();
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) ?? 'null') as Partial<HoloCardState> | null;
    if (saved && HOLO_SURFACES.some(s => s.id === saved.surface)) state.surface = saved.surface!;
    const keep = (target: Record<string, unknown>, from: unknown, list: readonly HoloParam[]) => {
      if (!from || typeof from !== 'object') return;
      for (const p of list) {
        const v = (from as Record<string, unknown>)[p.id];
        if (typeof v === typeof p.value) target[p.id] = v;
      }
    };
    for (const s of HOLO_SURFACES) {
      const from = saved?.surfaces?.[s.id];
      if (from) { const values = defaults(SURFACE_PARAMS[s.id]); keep(values, from, SURFACE_PARAMS[s.id]); state.surfaces[s.id] = values; }
    }
    keep(state.bump, saved?.bump, BUMP_PARAMS);
    if (isImportedRelief(saved?.importedRelief)) state.importedRelief = saved.importedRelief;
    const map = state.bump.map;
    if (map !== 'none' && !RELIEF_OPTIONS.some(([id]) => id === map) && !(map === 'custom' && state.importedRelief)) {
      state.bump.map = RELIEF_MAP.value;
    }
    keep(state.card, saved?.card, CARD_PARAMS);
  } catch { /* valeurs de holo.spot */ }
  return state;
}
function saveCardState(state: HoloCardState): boolean {
  try {
    localStorage.setItem(STORE, JSON.stringify(state));
    return true;
  } catch {
    return false;
  }
}

function format(p: HoloParam, v: number): string {
  const digits = (p.step ?? 1) >= 1 ? 0 : (p.step ?? 1) >= 0.1 ? 1 : 2;
  const text = v.toFixed(digits).replace('.', ',').replace('-', '−');
  return p.unit ? `${text} ${p.unit}` : text;
}

/** Monte le volet dans `root` pour `card` ; `changed` est appelé à chaque réglage. Renvoie de quoi le démonter. */
export function mountHoloCardPanel(root: HTMLElement, card: HoloCard, changed: () => void): () => void {
  let saveTimer = 0;
  const events = new AbortController();
  function flushSave(): void {
    clearTimeout(saveTimer);
    saveTimer = 0;
    if (!saveCardState(card.state)) status.textContent = 'Le stockage local est indisponible. Les modifications restent actives pendant cette séance.';
  }
  window.addEventListener('pagehide', () => { if (saveTimer) flushSave(); }, { signal: events.signal });
  const touched = () => {
    changed();
    clearTimeout(saveTimer);
    saveTimer = window.setTimeout(flushSave, 300);
  };
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) => {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text) e.textContent = text;
    return e;
  };
  let uid = 0;
  /** Une commande ; `get` relit la valeur courante (réinitialisation). */
  function control(p: HoloParam, scope: 'surface' | 'bump' | 'card', get: () => number | string | boolean): HTMLElement {
    const id = `holo-${scope}-${p.id}-${++uid}`;
    if (p.kind === 'range') {
      const box = el('div', 'ctl'), top = el('div', 'ctl-top'), label = el('label', '', p.label), out = el('output');
      label.htmlFor = id; out.htmlFor.add(id);
      const input = el('input', 'rng');
      Object.assign(input, { type: 'range', id, min: String(p.min), max: String(p.max), step: String(p.step ?? 1) });
      const paint = () => {
        const v = Number(input.value);
        out.textContent = format(p, v);
        input.style.setProperty('--t', String((v - p.min!) / (p.max! - p.min!)));
      };
      input.value = String(get()); paint();
      input.addEventListener('input', () => { card.set(scope, p.id, input.valueAsNumber); paint(); touched(); });
      top.append(label, out); box.append(top, input);
      return box;
    }
    if (p.kind === 'toggle') {
      const label = el('label', 'chk'), input = el('input');
      input.type = 'checkbox'; input.checked = !!get();
      input.addEventListener('change', () => { card.set(scope, p.id, input.checked); touched(); });
      label.append(input, document.createTextNode(p.label));
      return label;
    }
    const label = el('label', 'holo-field', p.label);
    if (p.kind === 'color') {
      const input = el('input', 'holo-color');
      input.type = 'color'; input.value = String(get());
      input.addEventListener('input', () => { card.set(scope, p.id, input.value); touched(); });
      label.append(input);
      return label;
    }
    const select = el('select', 'txt');
    select.setAttribute('aria-label', p.label);
    for (const [value, text] of p.options ?? []) select.add(new Option(text, value));
    select.value = String(get());
    select.addEventListener('change', () => { card.set(scope, p.id, select.value); touched(); });
    label.append(select);
    return label;
  }
  /** Section repliable, ouverte par défaut, avec le nombre de réglages comme dans holo.spot. */
  function section(title: string, count: number, open = true): [HTMLDetailsElement, HTMLElement] {
    const details = el('details', 'holo-sec'), summary = el('summary'), body = el('div', 'holo-body');
    details.open = open;
    summary.append(el('span', '', title), el('span', 'holo-count', String(count)));
    details.append(summary, body);
    return [details, body];
  }

  const tiles = el('div', 'holo-tiles');
  tiles.setAttribute('role', 'radiogroup');
  tiles.setAttribute('aria-label', 'Surface de la carte');
  const surfaceBox = el('div', 'holo-surface');
  for (const s of HOLO_SURFACES) {
    const tile = el('button', 'holo-tile');
    tile.type = 'button';
    tile.setAttribute('role', 'radio');
    tile.dataset.surface = s.id;
    const swatch = el('span', 'holo-swatch');
    swatch.style.background = s.swatch;
    tile.append(swatch, el('strong', '', s.name), el('span', '', s.hint));
    tile.addEventListener('click', () => { card.setSurface(s.id); paintSurface(); touched(); });
    tiles.append(tile);
  }
  function paintSurface(): void {
    for (const t of tiles.querySelectorAll<HTMLButtonElement>('.holo-tile')) {
      const on = t.dataset.surface === card.state.surface;
      t.setAttribute('aria-checked', String(on));
      t.tabIndex = on ? 0 : -1;
    }
    const surface = card.state.surface as HoloSurface;
    const info = HOLO_SURFACES.find(s => s.id === surface)!;
    const params = SURFACE_PARAMS[surface];
    const groups = new Map<string, HoloParam[]>();
    for (const p of params) groups.set(p.group, [...(groups.get(p.group) ?? []), p]);
    const nodes: HTMLElement[] = [];
    const [head] = section(info.name, params.length);
    head.classList.add('holo-title');
    head.querySelector('.holo-body')!.remove();
    nodes.push(head);
    for (const [group, list] of groups) {
      const [details, body] = section(group, list.length, group !== 'Métal et teinte');
      for (const p of list) body.append(control(p, 'surface', () => card.values[p.id]!));
      nodes.push(details);
    }
    const reset = el('button', 'btn holo-reset', `Réinitialiser ${info.name.toLowerCase()}`);
    reset.type = 'button';
    reset.addEventListener('click', () => { card.resetSurface(); paintSurface(); touched(); });
    nodes.push(reset);
    surfaceBox.replaceChildren(...nodes);
  }
  const [surfaceSec, surfaceBody] = section('Surface', HOLO_SURFACES.length);
  surfaceBody.append(tiles);
  const [bumpSec, bumpBody] = section('Carte de relief', BUMP_PARAMS.length);
  const picker = mountReliefPicker(bumpBody, root.closest('.opts'), 'holo-relief', {
    read: () => ({ map: String(card.state.bump.map), imported: card.state.importedRelief }),
    select(map) { card.set('bump', 'map', map); changed(); flushSave(); },
    remove() {
      if (card.state.bump.map === 'custom') delete card.state.importedRelief;
      card.set('bump', 'map', 'none');
      changed();
      flushSave();
    },
    import(imported) { card.setImportedRelief(imported); changed(); flushSave(); },
  });
  const { status } = picker;
  for (const p of BUMP_PARAMS) {
    if (p.id !== 'map') bumpBody.append(control(p, 'bump', () => card.state.bump[p.id]!));
  }
  const cardGroups = new Map<string, HoloParam[]>();
  for (const p of CARD_PARAMS) cardGroups.set(p.group, [...(cardGroups.get(p.group) ?? []), p]);
  const cardSecs = [...cardGroups].map(([group, list]) => {
    const [details, body] = section(group, list.length, false);
    for (const p of list) body.append(control(p, 'card', () => card.state.card[p.id]!));
    return details;
  });
  const credit = el('p', 'note', 'Surfaces et réglages d’après holo.spot (Dmitry Kurash, licence MIT). Mutracer et Three GPU reprennent le relief de la feuille et du vernis.');
  root.replaceChildren(surfaceSec, surfaceBox, bumpSec, ...cardSecs, credit);
  paintSurface();
  root.hidden = false;
  return () => { picker.dispose(); events.abort(); clearTimeout(saveTimer); saveCardState(card.state); root.replaceChildren(); root.hidden = true; };
}
