import { BUMP_PARAMS } from './holoCardParams.js';
import { getReliefCanvas, importReliefFile, type ImportedRelief } from './holoCardRelief.js';

export const RELIEF_MAP = BUMP_PARAMS.find(p => p.id === 'map')!;
export const RELIEF_OPTIONS = (RELIEF_MAP.options ?? []).filter(([id]) => id !== 'none' && id !== 'custom');

export function mountReliefPicker(root: HTMLElement, drawer: Element | null, prefix: string, callbacks: {
  read(): { map: string; imported?: ImportedRelief };
  select(map: string): void;
  remove(): void;
  import(relief: ImportedRelief): void;
  busy?(pending: boolean): void;
}) {
  const events = new AbortController();
  const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) => {
    const element = document.createElement(tag);
    if (cls) element.className = cls;
    if (text) element.textContent = text;
    return element;
  };
  const picker = el('div', 'holo-relief');
  const trigger = el('button', 'holo-relief-trigger');
  const preview = el('span', 'holo-relief-preview');
  const current = el('span', 'holo-relief-current');
  const chevron = el('span', 'holo-relief-chevron', '⌄');
  const palette = el('div', 'holo-relief-palette');
  const grid = el('div', 'holo-relief-grid');
  const actions = el('div', 'holo-relief-actions');
  const remove = el('button', 'btn', 'Supprimer');
  const importButton = el('button', 'btn', 'Importer une image');
  const input = el('input');
  const status = el('p', 'holo-relief-status');
  Object.assign(trigger, { id: `${prefix}-trigger`, type: 'button' });
  Object.assign(palette, { id: `${prefix}-palette`, hidden: true });
  Object.assign(remove, { id: `${prefix}-remove`, type: 'button' });
  Object.assign(importButton, { id: `${prefix}-import`, type: 'button' });
  Object.assign(input, { id: `${prefix}-file`, type: 'file', accept: 'image/*', hidden: true });
  status.id = `${prefix}-status`;
  status.setAttribute('role', 'status');
  grid.setAttribute('role', 'group');
  grid.setAttribute('aria-label', 'Motifs de relief');
  trigger.setAttribute('aria-expanded', 'false');
  trigger.setAttribute('aria-controls', palette.id);
  importButton.setAttribute('aria-describedby', status.id);
  chevron.setAttribute('aria-hidden', 'true');
  trigger.append(preview, current, chevron);
  actions.append(remove, importButton);
  palette.append(grid, actions);
  picker.append(trigger, palette, input, status);
  root.append(picker);

  const desktopPalette = window.matchMedia('(min-width: 690px)');

  function thumbnail(map: string, size: number, height = size): HTMLCanvasElement {
    const canvas = el('canvas');
    canvas.width = size;
    canvas.height = height;
    canvas.setAttribute('aria-hidden', 'true');
    const source = getReliefCanvas(map, callbacks.read().imported);
    const scale = (map === 'custom' ? Math.min : Math.max)(size / source.width, height / source.height);
    const drawnWidth = source.width * scale, drawnHeight = source.height * scale;
    canvas.getContext('2d')?.drawImage(source, (size - drawnWidth) / 2, (height - drawnHeight) / 2, drawnWidth, drawnHeight);
    return canvas;
  }

  function positionPalette(): void {
    if (!drawer || !palette.hasAttribute('popover') || palette.hidden) return;
    const panel = drawer.getBoundingClientRect(), anchor = trigger.getBoundingClientRect();
    if (!panel.width || !anchor.width) {
      setPalette(false);
      return;
    }
    const margin = 12, gap = 8;
    const { clientWidth, clientHeight } = document.documentElement;
    const { width, height } = palette.getBoundingClientRect();
    const right = panel.right + gap;
    const side = right + width + margin <= clientWidth ? right : panel.left - width - gap;
    const left = Math.max(margin, Math.min(side, clientWidth - width - margin));
    const targetTop = Math.max(panel.top, Math.min(anchor.top, panel.bottom));
    const top = Math.max(margin, Math.min(targetTop, clientHeight - height - margin));
    palette.style.left = `${left}px`;
    palette.style.top = `${top}px`;
  }

  function setPalette(open: boolean, restoreFocus = false): void {
    if (palette.hasAttribute('popover')) {
      palette.hidePopover();
      palette.removeAttribute('popover');
    }
    palette.hidden = !open;
    trigger.setAttribute('aria-expanded', String(open));
    if (open && drawer && desktopPalette.matches && typeof palette.showPopover === 'function') {
      palette.setAttribute('popover', 'manual');
      palette.showPopover();
      positionPalette();
    }
    if (restoreFocus) trigger.focus();
  }

  let importRevision = 0;
  function resetPicker(): void {
    importRevision++;
    importButton.removeAttribute('aria-disabled');
    status.textContent = '';
    callbacks.busy?.(false);
    setPalette(false, palette.contains(document.activeElement));
  }

  function paintRelief(): void {
    const selected = callbacks.read().map;
    const options = [...RELIEF_OPTIONS];
    const imported = callbacks.read().imported;
    if (imported) options.push(['custom', imported.name]);
    current.textContent = options.find(([id]) => id === selected)?.[1] ?? 'Aucune';
    trigger.setAttribute('aria-label', `Carte de relief : ${current.textContent}`);
    preview.replaceChildren(...(selected === 'none' ? [] : [thumbnail(String(selected), 40)]));
    remove.disabled = selected === 'none';
    grid.replaceChildren(...options.map(([id, name]) => {
      const item = el('button', 'holo-relief-option');
      item.type = 'button';
      item.dataset.relief = id;
      item.setAttribute('aria-pressed', String(id === selected));
      item.append(thumbnail(id, 112, 84), el('span', '', name));
      item.addEventListener('click', () => {
        resetPicker();
        callbacks.select(id);
        paintRelief();
      });
      return item;
    }));
  }

  trigger.addEventListener('click', () => setPalette(!!palette.hidden));
  desktopPalette.addEventListener('change', () => { if (!palette.hidden) setPalette(true); }, { signal: events.signal });
  window.addEventListener('resize', positionPalette, { signal: events.signal });
  drawer?.addEventListener('scroll', positionPalette, { passive: true, signal: events.signal });
  picker.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !palette.hidden) {
      event.preventDefault();
      event.stopPropagation();
      setPalette(false, true);
    }
  });
  picker.addEventListener('focusout', event => {
    if (event.relatedTarget instanceof Node && !picker.contains(event.relatedTarget)) setPalette(false);
  });
  root.closest('details')?.addEventListener('toggle', () => {
    if (!root.closest('details')?.open) setPalette(false);
  }, { signal: events.signal });
  document.addEventListener('pointerdown', event => {
    if (!palette.hidden && !picker.contains(event.target as Node)) setPalette(false);
  }, { signal: events.signal });
  remove.addEventListener('click', () => {
    resetPicker();
    callbacks.remove();
    paintRelief();
  });
  importButton.addEventListener('click', () => {
    if (importButton.getAttribute('aria-disabled') !== 'true') input.click();
  });
  input.addEventListener('change', async () => {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    const job = ++importRevision;
    importButton.setAttribute('aria-disabled', 'true');
    callbacks.busy?.(true);
    status.textContent = 'Importation du relief…';
    try {
      const imported = await importReliefFile(file);
      if (events.signal.aborted || importRevision !== job) return;
      resetPicker();
      callbacks.import(imported);
      paintRelief();
    } catch (error) {
      if (events.signal.aborted || importRevision !== job) return;
      status.textContent = error instanceof Error && !(error instanceof DOMException) ? error.message : 'Image de relief illisible.';
    } finally {
      if (importRevision === job) {
        importButton.removeAttribute('aria-disabled');
        callbacks.busy?.(false);
      }
    }
  });
  paintRelief();
  return {
    status,
    refresh() { resetPicker(); paintRelief(); },
    dispose() {
      events.abort();
      importRevision++;
      setPalette(false);
      picker.remove();
    },
  };
}
