// Message bref en haut de la page (annuler, rétablir, préréglage, qualité abaissée…), avec une action facultative.
// Un seul à la fois : le suivant remplace le précédent. Annoncé aux lecteurs d'écran (role="status" du modèle).

let timer = 0;

export function toast(message: string, opts: { ms?: number; action?: { label: string; run(): void } } = {}): void {
  const el = document.getElementById('toast');
  if (!el) return;
  el.replaceChildren(document.createTextNode(message));
  if (opts.action) {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = opts.action.label;
    const run = opts.action.run;
    b.addEventListener('click', () => { hideToast(); run(); });
    el.append(b);
  }
  el.hidden = false;
  clearTimeout(timer);
  timer = window.setTimeout(hideToast, opts.ms ?? (opts.action ? 6000 : 2400));
}

export function hideToast(): void {
  const el = document.getElementById('toast');
  if (el) el.hidden = true;
  clearTimeout(timer);
}
