/** Les deux moteurs ont des importmaps distinctes : un changement recharge la page. */
export const advancedRendering = /(?:studio-preview|studio-advanced|lab-advanced)\.html$/.test(location.pathname);
export const localRenderModes = !location.pathname.endsWith('artifact.html');
type Snapshot = { position: number[]; target: number[]; fov: number; state?: unknown; flags?: unknown };
const key = 'glass-render-mode-transfer';
export function changeRenderMode(surface: 'studio' | 'lab', advanced: boolean, snapshot: Snapshot, renderer?: string): void {
  const url = new URL(location.href);
  const page = surface === 'studio'
    ? advanced ? 'studio-advanced.html' : 'studio.html'
    : advanced ? 'lab-advanced.html' : 'local.html';
  url.pathname = new URL(page, url).pathname;
  if (renderer) url.searchParams.set('renderer', renderer); else url.searchParams.delete('renderer');
  if (surface === 'lab') url.searchParams.set('aa', 'off');
  try { sessionStorage.setItem(key, JSON.stringify({ url: url.href, snapshot })); } catch { /* URL conserve les réglages partageables. */ }
  location.assign(url.href);
}
export function takeRenderSnapshot(): Snapshot | null {
  try {
    const raw = sessionStorage.getItem(key); sessionStorage.removeItem(key);
    if (!raw) return null;
    const saved = JSON.parse(raw);
    return saved.url === location.href ? saved.snapshot : null;
  } catch { return null; }
}
