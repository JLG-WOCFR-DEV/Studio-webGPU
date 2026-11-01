// Caméra libre, à côté de l'orbite d'OrbitControls (pages Lab et Studio). En libre, OrbitControls est coupé : Z/S avancent
// et reculent le long du regard, Q/D vont de côté, W et C montent et descendent (verticale de la scène), Maj triple la
// vitesse ; glisser oriente le regard, la molette avance. La cible de l'orbite reste devant la caméra, à la même distance
// (mise au point, recul de l'objectif, retour à l'orbite autour de ce point). Les gestes émettent `start` et `end` sur
// OrbitControls, comme les siens (suspension d'une chorégraphie, accumulation d'un lancer de rayons).
import { Vector3, type PerspectiveCamera } from 'three/webgpu';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';

/** Vitesse (m/s), multiplicateur de Maj, regard (rad par pixel) et molette (m par unité de deltaY). */
const SPEED = 1.2, FAST = 3, LOOK = 0.004, WHEEL = 0.0015;
/** Touches de déplacement (e.key en minuscules, clavier AZERTY) → direction locale [côté, haut, avant]. */
const KEYS: Record<string, readonly [number, number, number]> = {
  z: [0, 0, 1], s: [0, 0, -1], q: [-1, 0, 0], d: [1, 0, 0], w: [0, 1, 0], c: [0, -1, 0],
};
/** Aide affichée par les pages, selon le mode. */
export const FREE_CAMERA_HELP = {
  orbit: 'Glisser : tourner autour de la cible ; molette : zoom.',
  free: 'Z Q S D : avancer, reculer, aller de côté ; W et C : monter et descendre ; Maj : plus vite. Glisser : regarder autour ; molette : avancer.',
};

export interface FreeCamera {
  /** Mode libre (OrbitControls coupé) ; sinon, orbite. */
  active: boolean;
  /** Un pas de déplacement au clavier (temps réel, s). À appeler à chaque image, à la place de `controls.update()` en libre. */
  step(dt: number): void;
}

export interface FreeCameraOptions {
  camera: PerspectiveCamera;
  controls: OrbitControls;
  /** Mouvement de la caméra par l'utilisateur (clavier, regard, molette). */
  onMove?: () => void;
  /** Le glisser oriente le regard (faux : un autre geste de la page prend le pointeur, l'essuyage du Lab par exemple). */
  canLook?: () => boolean;
}

export function createFreeCamera(o: FreeCameraOptions): FreeCamera {
  const { camera, controls } = o;
  const dom = controls.domElement as HTMLElement;
  const held = new Set<string>();
  let shift = false;
  let active = false;
  const look = { id: -1, x: 0, y: 0 };

  /** Translation de la caméra et de la cible (la visée ne change pas). */
  const translate = (v: Vector3): void => { camera.position.add(v); controls.target.add(v); o.onMove?.(); };
  /** Fin d'un geste au clavier (toutes les touches relâchées). */
  const release = (k?: string): void => {
    if (k === undefined) held.clear(); else held.delete(k);
    if (held.size === 0) controls.dispatchEvent({ type: 'end' });
  };
  const typing = (t: EventTarget | null): boolean => !!(t as HTMLElement | null)?.closest?.('input[type="text"], textarea, select, [contenteditable]');

  document.addEventListener('keydown', (e) => {
    shift = e.shiftKey;
    const k = e.key.toLowerCase();
    if (!active || !(k in KEYS) || e.ctrlKey || e.metaKey || e.altKey || typing(e.target)) return;
    e.preventDefault();
    if (held.size === 0) controls.dispatchEvent({ type: 'start' });
    held.add(k);
  });
  document.addEventListener('keyup', (e) => {
    shift = e.shiftKey;
    const k = e.key.toLowerCase();
    if (held.has(k)) release(k);
  });
  window.addEventListener('blur', () => { if (held.size) release(); });

  // Regard au glisser : vers la droite, la caméra tourne à droite (lacet autour de la verticale, tangage borné à ±86°).
  dom.addEventListener('pointerdown', (e) => {
    if (!active || e.button !== 0 || !(o.canLook?.() ?? true)) return;
    look.id = e.pointerId; look.x = e.clientX; look.y = e.clientY;
    dom.setPointerCapture(e.pointerId);
    controls.dispatchEvent({ type: 'start' });
  });
  dom.addEventListener('pointermove', (e) => {
    if (e.pointerId !== look.id) return;
    const dx = e.clientX - look.x, dy = e.clientY - look.y;
    look.x = e.clientX; look.y = e.clientY;
    const off = controls.target.clone().sub(camera.position);
    const dist = off.length(), dir = off.divideScalar(dist);
    const yaw = Math.atan2(dir.x, dir.z) - dx * LOOK;
    const pitch = Math.min(1.5, Math.max(-1.5, Math.asin(Math.min(1, Math.max(-1, dir.y))) - dy * LOOK));
    dir.set(Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch));
    controls.target.copy(camera.position).addScaledVector(dir, dist);
    camera.lookAt(controls.target);
    o.onMove?.();
  });
  const endLook = (e: PointerEvent): void => {
    if (e.pointerId !== look.id) return;
    look.id = -1;
    controls.dispatchEvent({ type: 'end' });
  };
  dom.addEventListener('pointerup', endLook);
  dom.addEventListener('pointercancel', endLook);
  dom.addEventListener('wheel', (e) => {
    if (!active) return;
    e.preventDefault();
    translate(controls.target.clone().sub(camera.position).normalize().multiplyScalar(-e.deltaY * WHEEL * (e.shiftKey ? FAST : 1)));
  }, { passive: false });

  return {
    get active() { return active; },
    set active(on: boolean) {
      if (on === active) return;
      active = on;
      controls.enabled = !on;
      if (!on) { if (held.size) release(); look.id = -1; }
      // Distance de la cible gardée dans les bornes de l'orbite, pour un retour sans saut.
      const off = controls.target.clone().sub(camera.position);
      const dist = Math.min(controls.maxDistance, Math.max(controls.minDistance, off.length()));
      controls.target.copy(camera.position).addScaledVector(off.normalize(), dist);
    },
    step(dt: number): void {
      if (!active || held.size === 0) return;
      const fwd = controls.target.clone().sub(camera.position).normalize();
      const side = fwd.clone().cross(camera.up).normalize();
      const m = new Vector3();
      for (const k of held) { const [x, y, z] = KEYS[k]!; m.addScaledVector(side, x).addScaledVector(camera.up, y).addScaledVector(fwd, z); }
      if (m.lengthSq() > 0) translate(m.normalize().multiplyScalar(SPEED * (shift ? FAST : 1) * dt));
    },
  };
}
