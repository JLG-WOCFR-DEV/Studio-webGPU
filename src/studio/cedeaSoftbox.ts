import { LIGHT_BOXES } from './stage.js';

/** Les cinq curseurs natifs servent aussi à l'historique et aux looks. Le plan pilote X et Z. */
export function mountCedeaSoftbox(group: HTMLElement, apply: (x: number, z: number, width: number, height: number, yaw: number) => void): void {
  const initial = LIGHT_BOXES[0];
  const extent = 3;
  const controls = group.querySelector<HTMLElement>('.softbox-controls')!;
  const plan = group.querySelector<HTMLElement>('.softbox-plan')!;
  const marker = plan.querySelector<HTMLElement>('.softbox-marker')!;
  const makeSlider = (id: string, label: string, initialValue: number, min: number, max: number, step: number, unit: string) => {
    const row = document.createElement('div');
    row.className = 'ctl';
    const top = document.createElement('div');
    top.className = 'ctl-top';
    const input = document.createElement('input');
    input.type = 'range'; input.className = 'rng'; input.id = 'softbox-' + id;
    input.min = String(min); input.max = String(max); input.step = String(step);
    input.defaultValue = String(initialValue);
    const name = document.createElement('label');
    name.htmlFor = input.id; name.textContent = label;
    const output = document.createElement('output'); output.htmlFor.add(input.id);
    const paint = () => { output.value = input.valueAsNumber.toLocaleString('fr-FR') + unit; };
    top.append(name, output); row.append(top, input); controls.append(row);
    return { input, paint };
  };
  const fields = [
    makeSlider('x', 'Position X', initial.pos[0], -extent, extent, 0.05, ' m'),
    makeSlider('z', 'Position Z', initial.pos[2], -extent, extent, 0.05, ' m'),
    makeSlider('width', 'Largeur', initial.w, 0.10, 2, 0.05, ' m'),
    makeSlider('height', 'Hauteur', initial.h, 0.2, 3, 0.05, ' m'),
    makeSlider('yaw', 'Orientation', 0, -75, 75, 1, '°'),
  ] as const;
  const values = () => fields.map(f => f.input.valueAsNumber) as [number, number, number, number, number];
  const defaults = values().join(',');
  let applied = defaults;
  let timer = 0;
  const update = () => {
    clearTimeout(timer); timer = 0;
    const v = values(), key = v.join(',');
    if (key === applied) return;
    apply(...v);
    applied = key;
  };
  const paint = () => {
    fields.forEach(f => f.paint());
    const [x, z, width, , yaw] = values();
    marker.style.left = (50 + x / (2 * extent) * 100) + '%';
    marker.style.top = (50 + z / (2 * extent) * 100) + '%';
    marker.style.width = (width / (2 * extent) * 100) + '%';
    marker.style.transform = `translate(-50%, -50%) rotate(${Math.atan2(-x, -z) * -180 / Math.PI - yaw}deg)`;
  };
  group.addEventListener('input', () => {
    paint();
    // Regrouper les captures PMREM pendant le glisser. Le dernier réglage est appliqué au relâchement.
    if (!timer) timer = window.setTimeout(update, 100);
  });
  group.addEventListener('change', () => {
    update();
    const url = new URL(location.href), key = values().join(',');
    if (key === defaults) url.searchParams.delete('boite-gauche'); else url.searchParams.set('boite-gauche', key);
    if (url.href !== location.href) history.replaceState(null, '', url);
  });
  const place = (e: PointerEvent) => {
    const r = plan.getBoundingClientRect();
    fields[0].input.valueAsNumber = ((e.clientX - r.left) / r.width - 0.5) * 2 * extent;
    fields[1].input.valueAsNumber = ((e.clientY - r.top) / r.height - 0.5) * 2 * extent;
    fields[0].input.dispatchEvent(new Event('input', { bubbles: true }));
  };
  plan.addEventListener('pointerdown', e => {
    if (!e.isPrimary || e.button !== 0) return;
    plan.setPointerCapture(e.pointerId); place(e);
  });
  plan.addEventListener('pointermove', e => { if (plan.hasPointerCapture(e.pointerId)) place(e); });
  plan.addEventListener('lostpointercapture', () => fields[0].input.dispatchEvent(new Event('change', { bubbles: true })));
  group.querySelector('button')!.addEventListener('click', () => {
    fields.forEach(f => { f.input.value = f.input.defaultValue; });
    fields[0].input.dispatchEvent(new Event('input', { bubbles: true }));
    fields[0].input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  const saved = new URL(location.href).searchParams.get('boite-gauche')?.split(',');
  if (saved?.length === fields.length && saved.every(s => s.trim() && Number.isFinite(Number(s)))) {
    fields.forEach((f, i) => { f.input.value = saved[i]!; });
    update();
  }
  paint(); group.hidden = false;
}
