import { Plane, Raycaster, Vector3, type PerspectiveCamera, type Vector2 } from 'three/webgpu';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { ClothCorners } from './decorDamier.js';

export function bindClothDrag(
  cloth: ClothCorners, canvas: HTMLCanvasElement, camera: PerspectiveCamera, controls: OrbitControls,
  imageToNdc: (x: number, y: number) => Vector2, available: () => boolean, suspend: () => void,
) {
  const ray = new Raycaster();
  const plane = new Plane(), normal = new Vector3(), point = new Vector3(), vertex = new Vector3();
  let drag: { pointer: number; corner: number; grip: Vector3; orbit: boolean } | null = null;

  function cast(e: PointerEvent): DOMRect {
    const r = canvas.getBoundingClientRect();
    camera.updateMatrixWorld();
    cloth.mesh.updateWorldMatrix(true, false);
    camera.getWorldDirection(normal);
    ray.setFromCamera(imageToNdc((e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height), camera);
    return r;
  }

  function pick(e: PointerEvent): number {
    const r = cast(e);
    const hit = ray.intersectObject(cloth.mesh, false)[0];
    const uv = hit?.uv;
    if (uv && uv.y <= 0.22 && Math.min(uv.x, 1 - uv.x) <= 0.21) return uv.x < 0.5 ? 0 : 1;
    if (hit) return -1;
    // Une petite marge côté extérieur permet de prendre la pointe, notamment au doigt.
    for (const [corner, index] of cloth.vertices.entries()) {
      cloth.mesh.localToWorld(cloth.mesh.getVertexPosition(index, vertex));
      const depth = point.copy(vertex).sub(camera.position).dot(normal);
      if (depth <= camera.near) continue;
      plane.setFromNormalAndCoplanarPoint(normal, vertex);
      const at = ray.ray.intersectPlane(plane, point);
      const radius = (e.pointerType === 'touch' ? 27 : 16) * 2 * depth / (camera.projectionMatrix.elements[5]! * r.height);
      if (at && at.distanceToSquared(vertex) <= radius * radius) return corner;
    }
    return -1;
  }

  function consume(e: PointerEvent): void {
    e.preventDefault();
    e.stopImmediatePropagation();
  }
  function end(): void {
    if (!drag) return;
    const { pointer, corner, orbit } = drag;
    drag = null;
    cloth.release(corner);
    if (canvas.hasPointerCapture(pointer)) canvas.releasePointerCapture(pointer);
    controls.enabled = orbit;
    delete canvas.dataset.clothCursor;
  }

  canvas.addEventListener('pointerdown', e => {
    if (drag) { consume(e); return; }
    if (e.button !== 0 || !available()) return;
    const corner = pick(e);
    if (corner < 0) return;
    cloth.mesh.localToWorld(cloth.mesh.getVertexPosition(cloth.vertices[corner]!, vertex));
    plane.setFromNormalAndCoplanarPoint(normal, vertex);
    if (!ray.ray.intersectPlane(plane, point)) return;
    consume(e);
    const grip = point.clone().sub(vertex);
    drag = { pointer: e.pointerId, corner, grip, orbit: controls.enabled };
    cloth.pull(corner, cloth.mesh.getVertexPosition(cloth.vertices[corner]!, vertex));
    controls.enabled = false;
    canvas.setPointerCapture(e.pointerId);
    canvas.dataset.clothCursor = 'grabbing';
    suspend();
  }, { capture: true });
  canvas.addEventListener('pointermove', e => {
    if (!drag) {
      if (!e.buttons && e.pointerType !== 'touch' && available() && pick(e) >= 0) canvas.dataset.clothCursor = 'grab';
      else delete canvas.dataset.clothCursor;
      return;
    }
    consume(e);
    if (e.pointerId !== drag.pointer) return;
    if (!available()) { end(); return; }
    cast(e);
    if (ray.ray.intersectPlane(plane, point)) {
      cloth.pull(drag.corner, cloth.mesh.worldToLocal(point.sub(drag.grip)));
      suspend();
    }
  }, { capture: true });
  for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const) {
    canvas.addEventListener(type, e => {
      if (e.pointerId !== drag?.pointer) return;
      consume(e);
      end();
    }, { capture: true });
  }
  canvas.addEventListener('pointerleave', () => { if (!drag) delete canvas.dataset.clothCursor; });
  window.addEventListener('blur', end);
  document.addEventListener('visibilitychange', () => { if (document.hidden) end(); });
  return { get held() { return drag !== null; }, end };
}
