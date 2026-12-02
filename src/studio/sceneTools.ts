import { Plane, PointLight, Raycaster, Vector2, Vector3, type PerspectiveCamera, type Scene } from 'three/webgpu';
import { AFTER_GLASS_LAYER } from '../glass/layers.js';
import { GroundMist, MAX_PLACED_LIGHTS } from './groundMist.js';

import type { PrismBeam } from './prismBeam.js';

interface SceneToolsHost {
  prism?: PrismBeam;
  objectRoot: { visible: boolean };
  scene: Scene;
  camera: PerspectiveCamera;
  floor: number;
  viewport: HTMLElement;
  ndc(x: number, y: number): Vector2;
  panel(open: boolean): void;
  changed(): void;
  /** Message bref à l'écran (préparation des lumières). */
  notice?(text: string): void;
}

/** Échelle du Studio : 1 unité = 25 cm (objects.ts). Les curseurs sont en centièmes d'unité, l'affichage en vrais centimètres. */
const CM_PER_STEP = 0.25;

export function mountSceneTools(host: SceneToolsHost) {
  const input = (id: string) => document.getElementById(id) as HTMLInputElement;
  const button = (id: string) => document.getElementById(id) as HTMLButtonElement;
  const enabled = input('mist-on'), density = input('mist-density'), height = input('mist-height'), tint = input('mist-tint');
  const select = document.getElementById('placed-select') as HTMLSelectElement;
  const add = button('placed-add'), move = button('placed-move'), remove = button('placed-remove');
  const cancel = button('placed-cancel');
  const color = input('placed-color'), power = input('placed-power');
  const x = input('placed-x'), y = input('placed-y'), z = input('placed-z');
  /**
   * Lumières allumées, dans l'ordre de la liste. Elles sortent d'une réserve de MAX_PLACED_LIGHTS sources créées d'un
   * coup à la première demande et jamais retirées de la scène (éteintes : intensité 0). three recompile tous les
   * matériaux dès que le nombre de lumières change : ajoutées une à une, chaque ajout et chaque retrait figeait la page
   * de 5 à 15 s (mesuré sur le cube et la bouteille). Avec la réserve, ce coût est payé une seule fois.
   */
  const lights: PointLight[] = [];
  const pool: PointLight[] = [];
  let mist: GroundMist | undefined, selected = 0, placing = false;
  const q = new URLSearchParams(location.search);
  const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
  const colorOK = (v: string) => /^#[0-9a-f]{6}$/i.test(v);
  enabled.checked = q.get('brume-sol') === '1';
  function restoreSlider(el: HTMLInputElement, key: string) {
    const raw = q.get(key);
    if (raw && Number.isFinite(Number(raw))) el.value = raw;
  }
  restoreSlider(density, 'densite-sol'); restoreSlider(height, 'hauteur-brume');
  if (colorOK(q.get('teinte-brume') ?? '')) tint.value = q.get('teinte-brume')!;
  function ensurePool() {
    while (pool.length < MAX_PLACED_LIGHTS) {
      const light = new PointLight('#ffffff', 0, 0, 2);
      light.name = 'Lumière placée';
      light.position.set(0, host.floor + 0.4, 0);
      host.scene.add(light); pool.push(light);
    }
  }
  function addLight(hex: string, watts: number, px: number, py: number, pz: number) {
    ensurePool();
    const light = pool.find(l => !lights.includes(l));
    if (!light) return;
    light.color.set(hex); light.intensity = watts;
    light.position.set(px, host.floor + py, pz);
    lights.push(light);
  }
  for (const row of (q.get('lampes') ?? '').split(';').slice(0, MAX_PLACED_LIGHTS)) {
    const [hex, ...fields] = row.split(',');
    const values = fields.map(Number);
    if (!colorOK('#'+hex) || values.length !== 4 || fields.some(v => !v) || !values.every(Number.isFinite)) continue;
    addLight('#'+hex, clamp(values[0]!,0,6), clamp(values[1]!,-2,2), clamp(values[2]!,0.03,2), clamp(values[3]!,-2,2));
  }
  const round = (n: number) => Math.round(n * 100) / 100;
  function save() {
    const url = new URL(location.href);
    const set = (key: string, value: string, initial: string) => {
      if (value === initial) url.searchParams.delete(key); else url.searchParams.set(key, value);
    };
    set('brume-sol', enabled.checked ? '1' : '0','0');
    set('densite-sol', density.value, density.defaultValue);
    set('hauteur-brume', height.value, height.defaultValue);
    set('teinte-brume', tint.value, tint.defaultValue);
    const layout = lights.map(l => [l.color.getHexString(), round(l.intensity), round(l.position.x), round(l.position.y-host.floor), round(l.position.z)].join(',')).join(';');
    set('lampes', layout,'');
    history.replaceState(null, '', url);
    host.changed();
  }
  function showValue(el: HTMLInputElement, unit: string) {
    const shown = unit === ' cm' ? String(Math.round(el.valueAsNumber * CM_PER_STEP * 10) / 10) : el.value;
    const text = shown.replace('.', ',') + unit;
    document.getElementById(el.id+'-value')!.textContent = text;
    el.setAttribute('aria-valuetext', text);
    el.style.setProperty('--t', String((el.valueAsNumber-Number(el.min))/(Number(el.max)-Number(el.min))));
  }
  function fog() {
    if (enabled.checked && !mist) {
      mist = new GroundMist(host.floor, host.prism);
      host.camera.layers.enable(AFTER_GLASS_LAYER);
      host.scene.add(mist.mesh);
    }
    if (mist) {
      mist.mesh.visible = enabled.checked && density.valueAsNumber > 0;
      mist.density.value = density.valueAsNumber/100;
      mist.setHeight(host.floor, height.valueAsNumber/100);
      mist.tint.value.set(tint.value); mist.setLights(lights);
    }
    document.getElementById('mist-settings')!.hidden = !enabled.checked;
    showValue(density,' %'); showValue(height,' cm');
  }
  for (const el of [enabled,density,height,tint]) el.addEventListener('input', () => { fog(); save(); });
  function lightValues() {
    const l = lights[selected];
    document.getElementById('placed-editor')!.hidden = !l;
    add.disabled = lights.length >= MAX_PLACED_LIGHTS;
    if (!l) return;
    select.value = String(selected);
    color.value = '#'+l.color.getHexString(); power.value = String(round(l.intensity));
    x.value = String(Math.round(l.position.x*100)); z.value = String(Math.round(l.position.z*100)); y.value = String(Math.round((l.position.y-host.floor)*100));
    for (const el of [x,y,z]) showValue(el,' cm');
    showValue(power,' cd');
  }
  function list() {
    select.replaceChildren(...lights.map((_,i) => new Option('Lumière '+(i+1), String(i))));
    lightValues(); mist?.setLights(lights);
  }
  select.addEventListener('change', () => { selected = select.selectedIndex; lightValues(); });
  function addNext() {
    if (lights.length >= MAX_PLACED_LIGHTS) return;
    const i = lights.length;
    const initial = [[-0.55,0.42,0.45],[0.55,0.32,0.22],[0.3,0.65,-0.5],[-0.45,0.22,-0.35]][i]!;
    addLight(['#ffd9a8','#a8ccff','#ffb8d5','#c1ffda'][i]!,1.4,initial[0]!,initial[1]!,initial[2]!);
    selected = i; list(); save();
  }
  add.addEventListener('click', () => {
    if (pool.length) { addNext(); return; }
    // Première lumière : la réserve entre dans la scène et les matériaux sont recompilés (page figée quelques secondes).
    // Le message s'affiche d'abord (deux images), le gel ensuite.
    add.disabled = true;
    host.notice?.('Préparation des lumières à poser, quelques secondes (une seule fois)…');
    requestAnimationFrame(() => requestAnimationFrame(() => { addNext(); add.focus(); }));
  });
  for (const el of [color,power,x,y,z]) el.addEventListener('input', () => {
    const l = lights[selected]; if (!l) return;
    l.color.set(color.value); l.intensity = power.valueAsNumber;
    l.position.set(x.valueAsNumber/100,host.floor+y.valueAsNumber/100,z.valueAsNumber/100);
    lightValues(); mist?.setLights(lights); save();
  });
  remove.addEventListener('click', () => {
    const [l] = lights.splice(selected,1); if (!l) return;
    l.intensity = 0; selected = Math.max(0,selected-1);
    list(); save(); (lights.length ? select : add).focus();
  });
  const ray = new Raycaster(), plane = new Plane(new Vector3(0,1,0),-host.floor);
  function placement(on: boolean) {
    placing = on; cancel.hidden = !on; host.viewport.classList.toggle('placing-light', on); host.panel(!on);
    (on ? cancel : move).focus();
  }
  move.addEventListener('click', () => placement(true));
  cancel.addEventListener('click', () => placement(false));
  window.addEventListener('keydown', e => {
    if (placing && e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); placement(false); }
  },true);
  host.viewport.addEventListener('pointerdown', e => {
    if (!placing || !e.isPrimary || e.button !== 0) return;
    e.preventDefault(); e.stopImmediatePropagation();
    const rect = host.viewport.getBoundingClientRect();
    host.camera.updateMatrixWorld();
    ray.setFromCamera(host.ndc((e.clientX-rect.left)/rect.width,(e.clientY-rect.top)/rect.height),host.camera);
    const hit = ray.ray.intersectPlane(plane,new Vector3());
    if (!hit || Math.abs(hit.x)>2 || Math.abs(hit.z)>2) return;
    const l = lights[selected]!;
    l.position.x = round(hit.x); l.position.z = round(hit.z);
    lightValues(); mist?.setLights(lights); save(); placement(false);
  },true);
  fog(); list();
  return {
    get placingLight() { return placing; },
    get moving() { return !!mist?.mesh.visible; },
    tick(dt: number, illumination: number) {
      if (mist?.mesh.visible) {
        mist.time.value += dt;
        mist.ambient.value = illumination;
        mist.laserOn.value = host.prism?.source === 'laser' && host.objectRoot.visible && host.prism.group.visible;
      }
    },
  };
}

