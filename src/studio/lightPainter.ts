import { Matrix3, Mesh, Raycaster, Vector2, Vector3, type Object3D, type PerspectiveCamera } from 'three/webgpu';
import type { Stage } from './stage.js';

interface PainterHost {
  viewport: HTMLElement;
  root: Object3D;
  camera: PerspectiveCamera;
  stage: Stage;
  ndc(x: number, y: number): Vector2;
  panel(open: boolean): void;
  available(): boolean;
  changed(): void;
  notice(message: string): void;
}

export function mountLightPainter(host: PainterHost) {
  const button = document.querySelector<HTMLButtonElement>('#paint-highlight')!;
  const cancel = document.querySelector<HTMLButtonElement>('#paint-cancel')!;
  const flag = document.querySelector<HTMLInputElement>('#paint-flag')!;
  const reset = document.querySelector<HTMLButtonElement>('#paint-reset')!;
  const ray = new Raycaster();
  let active = false;
  let stroke: { pointer: number; point: Vector3; emitter: Vector3; start: Vector2 } | undefined;

  function finish() {
    active = false;
    const id = stroke?.pointer;
    stroke = undefined;
    if (id !== undefined && host.viewport.hasPointerCapture(id)) host.viewport.releasePointerCapture(id);
    host.viewport.classList.remove('placing-light');
    cancel.hidden = true;
    host.panel(true);
    button.focus();
  }
  button.addEventListener('click', () => {
    if (!host.available()) { host.notice('Passez en caméra orbitale et en rendu temps réel pour peindre.'); return; }
    active = true;
    host.panel(false);
    host.viewport.classList.add('placing-light');
    cancel.hidden = false;
    cancel.focus();
  });
  cancel.addEventListener('click', finish);
  window.addEventListener('keydown', e => {
    if (active && e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); finish(); }
  }, true);
  host.viewport.addEventListener('pointerdown', e => {
    if (!active || e.target === cancel || !e.isPrimary || e.button !== 0) return;
    e.preventDefault(); e.stopImmediatePropagation();
    const rect = host.viewport.getBoundingClientRect();
    host.camera.updateMatrixWorld();
    host.root.updateWorldMatrix(true, true);
    ray.setFromCamera(host.ndc((e.clientX-rect.left)/rect.width, (e.clientY-rect.top)/rect.height), host.camera);
    const meshes: Mesh[] = [];
    host.root.traverseVisible(obj => {
      if (obj instanceof Mesh && obj.layers.test(host.camera.layers)) meshes.push(obj);
    });
    ray.layers.mask = host.camera.layers.mask;
    const hit = ray.intersectObjects(meshes, false).find(h => h.face && h.object instanceof Mesh &&
      (Array.isArray(h.object.material) ? h.object.material[h.face.materialIndex] : h.object.material)?.visible);
    if (!hit?.face) { host.notice('Touchez une surface de l’objet.'); return; }
    const normal = (hit.normal ?? hit.face.normal).clone().applyNormalMatrix(new Matrix3().getNormalMatrix(hit.object.matrixWorld));
    const emitter = hit.point.clone().addScaledVector(ray.ray.direction.clone().reflect(normal), 2);
    stroke = { pointer: e.pointerId, point: hit.point, emitter, start: new Vector2(e.clientX, e.clientY) };
    host.viewport.setPointerCapture(e.pointerId);
  }, true);
  host.viewport.addEventListener('pointerup', e => {
    if (!stroke || e.pointerId !== stroke.pointer) return;
    e.preventDefault(); e.stopImmediatePropagation();
    const distance = stroke.start.distanceTo(new Vector2(e.clientX, e.clientY));
    const width = Math.min(1.6, 0.18 + 4 * distance / Math.max(1, host.viewport.clientHeight));
    host.stage.paintSoftbox(stroke.emitter, stroke.point, width);
    host.changed();
    finish();
  }, true);
  for (const event of ['pointercancel', 'lostpointercapture'] as const) {
    host.viewport.addEventListener(event, e => { if (stroke?.pointer === e.pointerId) finish(); });
  }
  flag.addEventListener('change', () => { host.stage.setSoftboxFlag(flag.checked); host.changed(); });
  reset.addEventListener('click', () => { flag.checked = false; host.stage.resetPaintedSoftbox(); host.changed(); });
  return { get active() { return active; } };
}
