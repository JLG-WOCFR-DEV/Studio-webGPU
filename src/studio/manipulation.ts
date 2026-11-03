import {
  Box3, Color, Object3D, Plane, Quaternion,
  Raycaster, Vector2, Vector3, type PerspectiveCamera, type Scene,
} from 'three/webgpu';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { BottleScene } from './assemble.js';
import { SOCLE_RADIUS } from './stage.js';
import { LIQUID_STEP, LiquidDynamics, type VolumeCell } from './liquidDynamics.js';
import { LiquidSpill } from './liquidSpill.js';
import { LiquidInterior } from './liquidInterior.js';
import { LiquidLace } from './liquidLace.js';
import { LiquidAudio } from './liquidAudio.js';

const UP = new Vector3(0, 1, 0);
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** Interactive rigid object + reduced free-surface model (volume samples, damped slosh, ballistic spill).
 * This is a visual approximation, not a CFD solver. The renderer shares the same wavy surface.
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
  private angularVelocity = new Vector3();
  private previousRotation = new Quaternion();
  private accumulator = 0;
  private steps = 0;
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
  private fluid: LiquidDynamics | null = null;
  private spill: LiquidSpill | null = null;
  private interior: LiquidInterior | null = null;
  private lace: LiquidLace | null = null;
  private audio = new LiquidAudio();
  private audioActive = true;
  private initialFill = 0;
  private foamAmount = 0;
  private foamHead: Object3D | undefined;
  private bubbleVisible = false;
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
    window.addEventListener('blur', () => { this.audioActive = false; this.release(); this.audio.silence(this.fluid?.glugs); });
    window.addEventListener('focus', () => { this.audioActive = true; });
    document.addEventListener('visibilitychange', () => { if (document.hidden) { this.release(); this.audio.silence(this.fluid?.glugs); } });
  }

  get held(): boolean { return this.pointer !== null; }
  get hasLiquid(): boolean { return this.fluid !== null; }
  get canOpen(): boolean { return !this.bs.object; }
  get remaining(): number {
    const fraction = this.fluid && this.fluid.initialVolume > 0 ? this.fluid.containedVolume / this.fluid.initialVolume : 0;
    return Math.abs(1 - fraction) < 1e-12 ? 1 : clamp(fraction, 0, 1);
  }
  get soundEnabled(): boolean { return this.audio.enabled; }
  async toggleSound(): Promise<boolean> { return this.audio.toggle(this.fluid?.glugs ?? 0); }
  get state() {
    return { enabled: this.enabled, held: this.held, opened: this.opened, remaining: this.remaining,
      offset: this.offset.toArray(), normal: this.fluid?.normal.toArray() ?? [0, 1, 0], fill: this.fluid?.fill ?? 0,
      drops: (this.fluid?.parcels.length ?? 0) + (this.fluid?.films.reduce((s, f) => s + f.wetCells, 0) ?? 0),
      spilled: this.fluid ? Math.max(0, this.fluid.initialVolume - this.fluid.containedVolume) : 0,
      glugs: this.fluid?.glugs ?? 0, breaks: this.fluid?.breaks ?? 0, spray: this.fluid?.spray.length ?? 0,
      airBubbles: this.fluid?.air.length ?? 0, pressureHead: this.fluid?.pressureHead ?? 0,
      ledger: this.fluid?.ledger ?? null, waves: this.fluid?.amplitudes.toArray() ?? [0, 0, 0],
      flow: this.fluid?.flow ?? 0, fixedSteps: this.steps, simulatedSeconds: this.steps * LIQUID_STEP };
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
    const cells: VolumeCell[] = [];
    for (let j = 0; j < 48; j++) {
      const y = bottom + (j + 0.5) * dy, radius = radiusAt(y - base);
      for (let k = 0; k < 36; k++) {
        // Equal-area disk quadrature, golden-angle sampling avoids rows along the surface.
        const r = radius * Math.sqrt((k + 0.5) / 36), a = k * 2.39996323 + j * 0.17;
        const p = new Vector3(r * Math.cos(a), y, r * Math.sin(a));
        if (y < (md.liquidBottom.value as number) + (md.liquidBottomCurve.value as number) * r * r) continue;
        const weight = Math.PI * radius * radius * dy / 36;
        cells.push({ p, weight });
      }
    }
    this.fluid = new LiquidDynamics({ cells, mouth: new Vector3(0, top, 0), mouthRadius: radiusAt(top - base - 0.005),
      radius: fallbackRadius, bottom, top, metersPerUnit: 0.25, floorY: bs.stage.socleTop, plinthRadius: SOCLE_RADIUS,
      bottle: !bs.object, walls: Array.from({ length: 65 }, (_, i) => {
        const y = bottom + (top - bottom) * i / 64; return { y, radius: radiusAt(y - base) };
      }) }, this.initialFill);
    // Carbonated drinks foam on impact (beers, the default bottle); perfumes do not.
    this.fluid.foaminess = !bs.object ? 0.6 : bs.object.medium?.bubbles ? 1 : 0;
    // Soda foam collapses in seconds; a beer head is held by its proteins.
    this.fluid.foamLifetime = !bs.object ? 5 : 20;
  }

  setEnabled(on: boolean): void {
    if (on === this.enabled) return;
    if (on) {
      this.bs.recork();
      this.initialFill = this.bs.glass.glass.medium.fillHeight.value as number;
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
      md.waveAmplitudes.value.set(0, 0, 0);
      md.fillHeight.value = this.initialFill; md.foamTopAmount.value = this.foamAmount;
      this.bs.bubbles.mesh.visible = this.bubbleVisible;
      if (this.foamHead) this.foamHead.visible = true;
      this.canvas.style.touchAction = this.previousTouchAction;
    }
    this.canvas.style.cursor = on ? 'grab' : '';
    this.onChange();
  }

  /** Fill level chosen in the panel while handling: it becomes the starting volume and the scene restarts from it. */
  setFill(height: number): boolean {
    if (!this.enabled) return false;
    this.initialFill = height; this.reset(); this.onChange();
    return true;
  }

  reset(): void {
    this.release(); this.offset.set(0, 0, 0); this.target.set(0, 0, 0); this.previous.set(0, 0, 0);
    this.velocity.set(0, 0, 0); this.tilt.set(0, 0); this.angularVelocity.set(0, 0, 0); this.previousRotation.identity();
    this.accumulator = this.steps = 0;
    this.targetRotation.identity(); this.item.position.copy(this.homePosition); this.item.quaternion.copy(this.homeRotation);
    this.item.updateMatrixWorld(true); this.fluid?.reset(this.initialFill); this.spill?.clear();
    this.interior?.clear(); this.lace?.clear(); this.audio.silence();
    if (this.fluid) this.previous.copy(this.fluid.origin).applyMatrix4(this.bs.root.matrixWorld);
    this.opened = !!this.bs.object?.medium && !this.bs.object.cap;
    this.bs.setHandlingOpen(false);
    this.bs.glass.glass.medium.fillHeight.value = this.initialFill;
    this.bs.glass.glass.medium.inverseMotion.value.identity();
    this.bs.glass.glass.medium.surfaceNormal.value.copy(UP);
    this.bs.glass.glass.medium.waveAmplitudes.value.set(0, 0, 0);
    this.bs.scheduler.invalidate(); this.bs.key.shadow.needsUpdate = true;
  }

  toggleOpen(): void {
    if (!this.enabled || !this.canOpen) return;
    this.opened = !this.opened; this.bs.setHandlingOpen(this.opened); this.onChange();
    if (!this.opened) this.audio.silence(this.fluid?.glugs);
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
    if (!this.enabled || dt <= 0 || !Number.isFinite(dt)) return;
    // Bounded catch-up after interruptions; ordinary 15/30/60/144 Hz all execute the same 120 Hz physics.
    this.accumulator += Math.min(dt, 0.25);
    while (this.accumulator + 1e-10 >= LIQUID_STEP) {
      this.substep(LIQUID_STEP); this.steps++;
      this.accumulator = Math.max(0, this.accumulator - LIQUID_STEP);
    }
    const f = this.fluid, bs = this.bs, md = bs.glass.glass.medium;
    if (f) {
      md.inverseMotion.value.copy(bs.root.matrixWorld).invert(); md.surfaceNormal.value.copy(f.normal);
      md.waveOrigin.value.copy(f.origin); md.waveBasisX.value.copy(f.basisX); md.waveBasisZ.value.copy(f.basisZ);
      md.waveNumbers.value.copy(f.waveNumbers); md.waveAmplitudes.value.copy(f.amplitudes);
      md.fillHeight.value = f.fill; md.foamTopAmount.value = 1;
      if (this.foamHead) this.foamHead.visible = false;
      bs.bubbles.mesh.visible = this.bubbleVisible && f.normal.y > 0.995 && this.remaining > 0.98;
      if (!this.spill && (f.parcels.length || f.films.some(m => m.active)))
        this.spill = new LiquidSpill(this.scene, bs.stage.materials.socle.envMap);
      this.spill?.update(f, md.liquidColor.value as Color, md.liquidDistance.value as number,
        bs.object?.medium?.foamColor ?? md.foamTopColor.value as Color);
      if (!this.interior && (f.spray.length || f.air.length || f.foam.length))
        this.interior = new LiquidInterior(this.scene, md.liquidColor.value as Color);
      this.interior?.update(f, bs.root.matrixWorld, md.liquidColor.value as Color);
      // Foam lace on the wall of a beer glass (a head of foam on the liquid).
      if (bs.object?.medium?.head) {
        this.lace ??= new LiquidLace(bs.root, f);
        this.lace.update(f, dt, md.foamThickness.value as number, bs.object.medium.foamColor);
      }
      if (this.audioActive) this.audio.update(f.glugs, f.shape.mouthRadius * 0.65 * f.shape.metersPerUnit);
      else this.audio.silence(f.glugs);
    }
    if (this.offset.lengthSq() > 1e-8 || this.item.quaternion.angleTo(this.homeRotation) > 1e-4 || this.held
      || (f && (f.parcels.length || f.splashes.length || f.spray.length || f.air.length || f.foam.length || f.amplitudes.lengthSq() > 1e-10))) {
      bs.scheduler.invalidate(); bs.key.shadow.needsUpdate = true;
    }
  }

  private substep(dt: number): void {
    const bs = this.bs;
    this.offset.lerp(this.target, 1 - Math.exp(-12 * dt));
    this.item.quaternion.slerp(this.targetRotation.clone().multiply(this.homeRotation), 1 - Math.exp(-10 * dt));
    const rotation = this.item.quaternion.clone().multiply(this.homeRotation.clone().invert());
    this.item.position.copy(this.pivot).sub(this.pivot.clone().sub(this.homePosition).applyQuaternion(rotation)).add(this.offset);
    this.item.updateMatrixWorld(true);
    const minY = new Box3().setFromObject(bs.object?.can ? this.item : bs.glassMesh).min.y;
    if (minY < bs.stage.socleTop) {
      this.item.position.y += bs.stage.socleTop - minY; this.item.updateMatrixWorld(true);
    }
    if (!this.fluid) return;
    // Measure actual motion of the fluid centre, including rotation about the hand and contact correction.
    const centre = this.fluid.origin.clone().applyMatrix4(bs.root.matrixWorld);
    const v = centre.clone().sub(this.previous).divideScalar(dt);
    const acceleration = v.clone().sub(this.velocity).divideScalar(dt);
    this.previous.copy(centre); this.velocity.copy(v);
    const dq = rotation.clone().multiply(this.previousRotation.clone().invert());
    if (dq.w < 0) dq.set(-dq.x, -dq.y, -dq.z, -dq.w);
    const axis = new Vector3(dq.x, dq.y, dq.z), length = axis.length();
    const omega = length > 1e-10 ? axis.multiplyScalar(2 * Math.atan2(length, dq.w) / (length * dt)) : axis;
    const alpha = omega.clone().sub(this.angularVelocity).divideScalar(dt);
    this.angularVelocity.copy(omega); this.previousRotation.copy(rotation);
    this.fluid.step(dt, bs.root.matrixWorld, rotation, acceleration, v, omega, alpha, this.opened);
  }
}
