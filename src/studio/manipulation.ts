import {
  Box3, Color, InstancedMesh, MeshPhysicalNodeMaterial, Object3D, Plane, Quaternion,
  Raycaster, SphereGeometry, Vector2, Vector3, type PerspectiveCamera, type Scene,
} from 'three/webgpu';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { BottleScene } from './assemble.js';
import { SOCLE_RADIUS } from './stage.js';

const UP = new Vector3(0, 1, 0);
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
type Cell = { p: Vector3; weight: number; height: number };
type Drop = { p: Vector3; v: Vector3; age: number; radius: number; landed: boolean };

/** Interactive rigid object + reduced free-surface model (volume samples, damped slosh, ballistic spill).
 * This is a visual approximation, not a CFD solver. The renderer shares the same liquid plane.
 * No animation or allocations of GPU resources while the mode is disabled. */
export class ObjectManipulation {
  enabled = false;
  opened = false;
  tiltMode = false;
  private pointer: number | null = null;
  private target = new Vector3();
  private offset = new Vector3();
  private velocity = new Vector3();
  private previous = new Vector3();
  private slosh = new Vector2();
  private sloshV = new Vector2();
  private tilt = new Vector2();
  private targetRotation = new Quaternion();
  private pivot = new Vector3();
  private homePosition: Vector3;
  private homeRotation: Quaternion;
  private item: Object3D;
  private ray = new Raycaster();
  private plane = new Plane();
  private grabOffset = new Vector3();
  private lastPointer = new Vector2();
  private cells: Cell[] = [];
  private initialVolume = 0;
  private volume = 0;
  private capacity = 0;
  private fill = 0;
  private normal = new Vector3(0, 1, 0);
  private mouth = new Vector3();
  private mouthRadius = 0;
  private initialFill = 0;
  private foamAmount = 0;
  private foamHead: Object3D | undefined;
  private bubbleVisible = false;
  private drops: Drop[] = [];
  private particles: InstancedMesh | null = null;
  private particleMatrix = new Object3D();
  private emission = 0;
  private controlsWereEnabled = true;
  private previousTouchAction = '';

  constructor(private bs: BottleScene, private scene: Scene, private camera: PerspectiveCamera,
    private canvas: HTMLCanvasElement, private controls: OrbitControls,
    private onChange: () => void, private canStart: () => boolean) {
    // Ice and its tray remain on the table when the can is picked up.
    this.item = bs.root.getObjectByName('canette')?.children.length
      ? bs.root.getObjectByName('canette')! : bs.root;
    this.homePosition = this.item.position.clone();
    this.homeRotation = this.item.quaternion.clone();
    const bounds = new Box3().setFromObject(bs.object?.can ? this.item : bs.glassMesh);
    bounds.getCenter(this.pivot);
    this.foamHead = bs.root.getObjectByName('foam-head');
    this.makeCells(bounds);
    canvas.addEventListener('pointerdown', e => this.down(e), { capture: true });
    canvas.addEventListener('pointermove', e => this.move(e), { capture: true });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const)
      canvas.addEventListener(type, e => this.up(e), { capture: true });
    window.addEventListener('blur', () => this.release());
    document.addEventListener('visibilitychange', () => { if (document.hidden) this.release(); });
  }

  get held(): boolean { return this.pointer !== null; }
  get hasLiquid(): boolean { return this.capacity > 0; }
  get canOpen(): boolean { return !this.bs.object; }
  get remaining(): number { return this.initialVolume > 0 ? this.volume / this.initialVolume : 0; }
  get state() {
    return { enabled: this.enabled, held: this.held, opened: this.opened, remaining: this.remaining,
      offset: this.offset.toArray(), normal: this.normal.toArray(), fill: this.fill,
      drops: this.drops.length, spilled: this.initialVolume - this.volume };
  }

  private makeCells(bounds: Box3): void {
    const bs = this.bs, md = bs.glass.glass.medium;
    if ((md.enabled.value as number) < 0.5 || bs.object?.can) return;
    const profile = bs.object?.medium?.bubbles?.profile ?? (!bs.object ? bs.bottle.profile : null);
    const base = bs.glassMesh.position.y;
    const bottom = Math.max(bounds.min.y + 0.012, md.liquidBottom.value as number);
    const top = bounds.max.y - 0.006;
    this.initialFill = md.fillHeight.value as number;
    const fallbackRadius = Math.max(bounds.max.x - bounds.min.x, bounds.max.z - bounds.min.z) * 0.46;
    const radiusAt = (y: number) => {
      if (!profile) return fallbackRadius;
      let radius = 0;
      for (let i = 1; i < profile.length; i++) {
        const a = profile[i - 1]!, b = profile[i]!;
        if (y >= Math.min(a.y, b.y) && y <= Math.max(a.y, b.y) && Math.abs(b.y - a.y) > 1e-7)
          radius = Math.max(radius, a.x + (b.x - a.x) * (y - a.y) / (b.y - a.y));
      }
      return Math.max(0.004, radius - 0.003);
    };
    const dy = (top - bottom) / 48;
    for (let j = 0; j < 48; j++) {
      const y = bottom + (j + 0.5) * dy, radius = radiusAt(y - base);
      for (let k = 0; k < 36; k++) {
        // Equal-area disk quadrature, golden-angle sampling avoids rows along the surface.
        const r = radius * Math.sqrt((k + 0.5) / 36), a = k * 2.39996323 + j * 0.17;
        const p = new Vector3(r * Math.cos(a), y, r * Math.sin(a));
        if (y < (md.liquidBottom.value as number) + (md.liquidBottomCurve.value as number) * r * r) continue;
        const weight = Math.PI * radius * radius * dy / 36;
        this.cells.push({ p, weight, height: y }); this.capacity += weight;
        if (y <= this.initialFill) this.initialVolume += weight;
      }
    }
    this.volume = this.initialVolume;
    this.mouth.set(0, top, 0); this.mouthRadius = radiusAt(top - base - 0.005);
  }

  setEnabled(on: boolean): void {
    if (on === this.enabled) return;
    if (on) {
      this.bs.recork();
      this.initialFill = this.bs.glass.glass.medium.fillHeight.value as number;
      this.initialVolume = this.cells.reduce((sum, c) => sum + (c.p.y <= this.initialFill ? c.weight : 0), 0);
      this.foamAmount = this.bs.glass.glass.medium.foamTopAmount.value as number;
      this.bubbleVisible = this.bs.bubbles.mesh.visible;
      this.previousTouchAction = this.canvas.style.touchAction;
      this.canvas.style.touchAction = 'none';
      this.enabled = true;
      this.reset();
      if (this.hasLiquid) this.bs.glass.glass.medium.motion.value = 1;
    } else {
      this.reset(); this.enabled = false;
      const md = this.bs.glass.glass.medium;
      md.motion.value = 0; md.inverseMotion.value.identity(); md.surfaceNormal.value.copy(UP);
      md.fillHeight.value = this.initialFill; md.foamTopAmount.value = this.foamAmount;
      this.bs.bubbles.mesh.visible = this.bubbleVisible;
      if (this.foamHead) this.foamHead.visible = true;
      this.canvas.style.touchAction = this.previousTouchAction;
    }
    this.canvas.style.cursor = on ? 'grab' : '';
    this.onChange();
  }

  reset(): void {
    this.release(); this.offset.set(0, 0, 0); this.target.set(0, 0, 0); this.previous.set(0, 0, 0);
    this.velocity.set(0, 0, 0); this.tilt.set(0, 0); this.slosh.set(0, 0); this.sloshV.set(0, 0);
    this.targetRotation.identity(); this.item.position.copy(this.homePosition); this.item.quaternion.copy(this.homeRotation);
    this.item.updateMatrixWorld(true); this.volume = this.initialVolume; this.fill = this.initialFill;
    this.drops = []; if (this.particles) this.particles.count = 0;
    this.opened = !!this.bs.object?.medium && !this.bs.object.cap;
    this.bs.setHandlingOpen(false);
    this.bs.glass.glass.medium.fillHeight.value = this.initialFill;
    this.bs.glass.glass.medium.inverseMotion.value.identity();
    this.bs.glass.glass.medium.surfaceNormal.value.copy(UP);
    this.bs.scheduler.invalidate(); this.bs.key.shadow.needsUpdate = true;
  }

  toggleOpen(): void {
    if (!this.enabled || !this.canOpen) return;
    this.opened = !this.opened; this.bs.setHandlingOpen(this.opened); this.onChange();
  }

  private cast(x: number, y: number): void {
    const r = this.canvas.getBoundingClientRect();
    this.ray.setFromCamera(new Vector2((x - r.left) / r.width * 2 - 1, 1 - (y - r.top) / r.height * 2), this.camera);
  }
  private down(e: PointerEvent): void {
    if (!this.enabled || this.held || e.button !== 0 || !this.canStart()) return;
    this.item.updateMatrixWorld(true); this.cast(e.clientX, e.clientY);
    const hit = this.ray.intersectObject(this.item, true).find(h => {
      if (h.object === this.bs.bubbles.mesh) return false;
      for (let o: Object3D | null = h.object; o; o = o.parent) if (!o.visible) return false;
      return true;
    });
    if (!hit) return;
    e.preventDefault(); e.stopImmediatePropagation();
    this.pointer = e.pointerId; this.controlsWereEnabled = this.controls.enabled; this.controls.enabled = false;
    this.canvas.setPointerCapture(e.pointerId); this.canvas.style.cursor = 'grabbing';
    this.plane.setFromNormalAndCoplanarPoint(this.camera.getWorldDirection(new Vector3()), hit.point);
    this.grabOffset.copy(hit.point).sub(this.target);
    this.lastPointer.set(e.clientX, e.clientY);
    this.target.y = Math.max(this.target.y, 0.12);
    this.onChange();
  }
  private move(e: PointerEvent): void {
    if (e.pointerId !== this.pointer) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (this.tiltMode || e.shiftKey) {
      this.tilt.x += (e.clientY - this.lastPointer.y) * 0.012;
      this.tilt.y += (e.clientX - this.lastPointer.x) * 0.012;
      const right = new Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
      const forward = this.camera.getWorldDirection(new Vector3());
      this.targetRotation.setFromAxisAngle(right, this.tilt.x)
        .premultiply(new Quaternion().setFromAxisAngle(forward, this.tilt.y));
    } else {
      this.cast(e.clientX, e.clientY);
      const p = this.ray.ray.intersectPlane(this.plane, new Vector3());
      if (p) {
        this.target.copy(p).sub(this.grabOffset);
        this.target.x = clamp(this.target.x, -1.3, 1.3); this.target.z = clamp(this.target.z, -1.3, 1.3);
        this.target.y = clamp(this.target.y, 0.04, 1.8);
      }
    }
    this.lastPointer.set(e.clientX, e.clientY); this.onChange();
  }
  private up(e: PointerEvent): void {
    if (e.pointerId !== this.pointer) return;
    e.preventDefault(); e.stopImmediatePropagation(); this.release();
  }
  private release(): void {
    const id = this.pointer; this.pointer = null;
    if (id !== null) {
      if (this.canvas.hasPointerCapture(id)) this.canvas.releasePointerCapture(id);
      this.controls.enabled = this.controlsWereEnabled;
    }
    this.target.set(0, 0, 0); this.targetRotation.identity(); this.tilt.set(0, 0);
    this.canvas.style.cursor = this.enabled ? 'grab' : '';
  }

  update(dt: number): void {
    if (!this.enabled || dt <= 0) return;
    dt = Math.min(dt, 1 / 20);
    const bs = this.bs, md = bs.glass.glass.medium;
    this.previous.copy(this.offset);
    this.offset.lerp(this.target, 1 - Math.exp(-12 * dt));
    const v = this.offset.clone().sub(this.previous).divideScalar(dt);
    const accel = v.clone().sub(this.velocity).divideScalar(dt); this.velocity.copy(v);
    this.item.quaternion.slerp(this.targetRotation.clone().multiply(this.homeRotation), 1 - Math.exp(-10 * dt));
    const rotation = this.item.quaternion.clone().multiply(this.homeRotation.clone().invert());
    this.item.position.copy(this.pivot).sub(this.pivot.clone().sub(this.homePosition).applyQuaternion(rotation)).add(this.offset);
    this.item.updateMatrixWorld(true);
    // Keep the rigid object above the display surface, even when held sideways.
    const minY = new Box3().setFromObject(bs.object?.can ? this.item : bs.glassMesh).min.y;
    if (minY < bs.stage.socleTop) {
      this.item.position.y += bs.stage.socleTop - minY;
      this.item.updateMatrixWorld(true);
    }
    if (this.hasLiquid) {
      this.sloshV.x += (-30 * this.slosh.x - 4.8 * this.sloshV.x + clamp(accel.x, -12, 12) * 0.35) * dt;
      this.sloshV.y += (-30 * this.slosh.y - 4.8 * this.sloshV.y + clamp(accel.z, -12, 12) * 0.35) * dt;
      this.slosh.addScaledVector(this.sloshV, dt); this.slosh.clampScalar(-0.35, 0.35);
      const worldNormal = new Vector3(this.slosh.x, 1, this.slosh.y).normalize();
      this.normal.copy(worldNormal).applyQuaternion(rotation.clone().invert());
      // Root is identity at rest; its inverse maps fragments back to the coordinates of the samples.
      md.inverseMotion.value.copy(bs.root.matrixWorld).invert(); md.surfaceNormal.value.copy(this.normal);
      let low = Infinity, high = -Infinity;
      for (const c of this.cells) { c.height = c.p.dot(this.normal); low = Math.min(low, c.height); high = Math.max(high, c.height); }
      const volumeBelow = (h: number) => this.cells.reduce((s, c) => s + (c.height <= h ? c.weight : 0), 0);
      for (let i = 0; i < 13; i++) { const h = (low + high) / 2; if (volumeBelow(h) < this.volume) low = h; else high = h; }
      this.fill = this.volume <= 1e-9 ? low - 0.05 : (low + high) / 2;
      const rim = this.mouth.clone();
      const lateral = Math.hypot(this.normal.x, this.normal.z);
      if (lateral > 1e-5) { rim.x -= this.mouthRadius * this.normal.x / lateral; rim.z -= this.mouthRadius * this.normal.z / lateral; }
      const head = this.fill - rim.dot(this.normal);
      if (this.opened && head > 0 && this.volume > 0) {
        const loss = Math.min(this.volume, this.capacity * Math.sqrt(head) * dt * 1.8);
        this.volume -= loss; this.emit(rim.applyMatrix4(bs.root.matrixWorld), loss, dt);
      }
      md.fillHeight.value = this.fill;
      md.foamTopAmount.value = 1;
      if (this.foamHead) this.foamHead.visible = false;
      // The legacy CO₂ paths are vertical in container space; omit them while the liquid is tilted.
      bs.bubbles.mesh.visible = this.bubbleVisible && this.normal.y > 0.995 && this.remaining > 0.98;
    }
    this.updateDrops(dt);
    if (this.offset.lengthSq() > 1e-8 || rotation.angleTo(new Quaternion()) > 1e-4 || this.held || this.drops.some(d => !d.landed)) {
      bs.scheduler.invalidate(); bs.key.shadow.needsUpdate = true;
    }
  }

  private emit(origin: Vector3, volume: number, dt: number): void {
    if (!this.particles) {
      const material = new MeshPhysicalNodeMaterial({ color: this.bs.glass.glass.medium.liquidColor.value as Color,
        roughness: 0.16, metalness: 0, clearcoat: 1, transparent: true, opacity: 0.8 });
      this.particles = new InstancedMesh(new SphereGeometry(1, 8, 6), material, 240);
      this.particles.frustumCulled = false; this.particles.count = 0; this.scene.add(this.particles);
    }
    this.emission += dt * 110;
    while (this.emission >= 1) {
      this.emission--;
      if (this.drops.length >= 240) this.drops.shift();
      const spread = this.drops.length * 2.39996;
      this.drops.push({ p: origin.clone(), v: new Vector3(Math.sin(spread) * 0.06, -0.12, Math.cos(spread) * 0.06).addScaledVector(this.velocity, 0.3),
        radius: clamp(Math.cbrt(volume / Math.max(1, dt * 110)) * 0.3, 0.005, 0.012), age: 0, landed: false });
    }
  }
  private updateDrops(dt: number): void {
    if (!this.particles) return;
    const floor = this.bs.stage.socleTop;
    this.drops = this.drops.filter(d => d.age < 18);
    this.drops.forEach((d, i) => {
      d.age += dt;
      if (!d.landed) {
        d.v.y -= 3.8 * dt; d.p.addScaledVector(d.v, dt);
        // Outside the display plinth, droplets continue down to the studio floor.
        const ground = Math.hypot(d.p.x, d.p.z) < SOCLE_RADIUS ? floor : 0;
        if (d.p.y <= ground + 0.003) { d.p.y = ground + 0.003; d.landed = true; }
      }
      const r = d.radius * Math.min(1, (18 - d.age) / 2);
      this.particleMatrix.position.copy(d.p);
      this.particleMatrix.scale.set(r * (d.landed ? 2.7 : 1), r * (d.landed ? 0.18 : 1.6), r * (d.landed ? 2.7 : 1));
      this.particleMatrix.updateMatrix(); this.particles!.setMatrixAt(i, this.particleMatrix.matrix);
    });
    this.particles.count = this.drops.length; this.particles.instanceMatrix.needsUpdate = true;
  }
}
