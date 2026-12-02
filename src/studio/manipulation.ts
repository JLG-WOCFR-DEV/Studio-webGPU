import {
  Box3, Color, MathUtils, Matrix4, Object3D, Plane, Quaternion,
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
import { isCedea } from './cedea.js';

const UP = new Vector3(0, 1, 0);
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
/** Acceleration of the bottle (m/s²) from which shaking builds pressure, and above which it builds at full rate. */
const SHAKE_FROM = 6, SHAKE_FULL = 20;
/** Seconds of full shaking from calm to full pressure, and time constant (s) of its fall once left alone. */
const SHAKE_FILL = 2.5, PRESSURE_TAU = 30;
/** Extra foam (units) under the cap at full pressure. */
const PRESSURE_FOAM = 0.1;
/** Height (units) above the plinth from which the bottle counts as lifted. */
const LIFTED = 0.02;
/** Volume (units³) of a drop leaving the glass, about 3 mm in radius at 4 units per metre. */
const DRIP_VOLUME = 8e-6;
/** Water gathered at the foot of a misted glass (drops at most, drops per second at full mist), and pause between two drops (s). */
const RIM_WATER = 10, RIM_FILL = 0.5, RIM_PAUSE = 0.35;
/** Droplets thrown off a misted glass: per second at full shaking, and volume of each (units³, about 1.5 mm in radius). */
const FLING_RATE = 45, FLING_VOLUME = 1e-6;
/** Distance (units) from the foot of the bottle within which a drop lands in its puddle. */
const PUDDLE_REACH = 0.35;
/** Seconds after the cork leaves before the bottle can be picked up: the jet stops there. */
const JET_LOCK = 2.5;
/**
 * Bottle in hand: it floats at this height, and only quick moves of the pointer shake it. Their effect fades with this time
 * constant (s) and is limited to this distance (units), so a slow move leaves it in place and the cursor can reach the cap.
 */
const HAND_HEIGHT = 0.16, SWAY_TAU = 0.25, SWAY_MAX = 0.5;
/** Gap (units) kept between the object and the edge of the table, and horizontal distance at which it comes down. */
const TABLE_MARGIN = 0.02, ARRIVED = 0.02;
/** Distance (units) from its puddle at which the bottle leaves it behind, and time constant (s) of that puddle drying up. */
const PUDDLE_LEFT = 0.12, PUDDLE_DRYING = 0.5;
/** Drops kept for the next puddle while the object stands away from the old one: a fresh puddle, not a flood. */
const MAX_HELD_DRIPS = 40;
/** Pointer travel (px) that turns a press on the cap into a lift, and smallest radius (px) of the cap's target. */
const CAP_DRAG = 6, CAP_TARGET = 20;
/** Delay (ms) between hover tests: each one is a raycast of the whole object. */
const HOVER_DELAY = 50;

/** Interactive rigid object + reduced free-surface model (volume samples, damped slosh, ballistic spill).
 * This is a visual approximation, not a CFD solver. The renderer shares the same wavy surface.
 * No animation or allocations of GPU resources while the mode is disabled. */
export class ObjectManipulation {
  enabled = false;
  opened = false;
  tiltMode = false;
  /** Pressure built by shaking the sealed bottle: 0 (calm) to 1 (it gushes when uncorked). */
  pressure = 0;
  private pointer: number | null = null;
  /** Press on the cap, until it ends as a click (uncork) or moves far enough to be a lift. */
  private capPress: Vector2 | null = null;
  private capPoint = new Vector3();
  private cap: Object3D | undefined;
  private pendingPop = false;
  /** Taken with a click: held without a button pressed, until the next click. */
  private hand = false;
  /** Drops that ran down while the object stood away from its puddle: the next puddle at its foot starts with them. */
  private heldDrips = 0;
  private dragged = false;
  private pressAt = new Vector2();
  private handRest = new Vector3();
  private sway = new Vector3();
  private handPoint: Vector3 | null = null;
  private gushing = false;
  private lifted = false;
  private shake = 0;
  private rimWater = RIM_WATER / 2;
  private rimWait = 0;
  private flung = 0;
  private drawn = 0;
  private foamBase = 0;
  private co2Shown = -1;
  private hoverAt = 0;
  private hovering = false;
  private homeMatrix = new Matrix4();
  /** Pose of the bottle when uncorked: the foam stays there, whatever the bottle does next. */
  private anchor = new Matrix4();
  private footRadius = 0;
  /** Sent to a spot of the table with a click: flies there before coming down. */
  private travel = false;
  private target = new Vector3();
  private offset = new Vector3();
  private velocity = new Vector3();
  private previous = new Vector3();
  private angularVelocity = new Vector3();
  private previousRotation = new Quaternion();
  private accumulator = 0;
  private steps = 0;
  // Drawn state. Physics runs in fixed 1/120 s steps, so a frame holds one step or two (or none) depending on the display
  // rate: drawn as is, the object and its liquid advance unevenly from one frame to the next (measured at 82 Hz: frame to
  // frame change of speed 63 % of the speed, against 3 to 6 % at 120 Hz). What is drawn is blended between the last two
  // steps by the time left in the accumulator; the simulation keeps its own pose and resumes from it.
  private stepFrom = { valid: false, position: new Vector3(), rotation: new Quaternion(), normal: new Vector3(0, 1, 0), fill: 0,
    origin: new Vector3(), basisX: new Vector3(1, 0, 0), basisZ: new Vector3(0, 0, 1), amplitudes: new Vector3(), waveNumbers: new Vector3() };
  private shown = { normal: new Vector3(0, 1, 0), fill: 0, origin: new Vector3(), basisX: new Vector3(1, 0, 0), basisZ: new Vector3(0, 0, 1),
    amplitudes: new Vector3(), waveNumbers: new Vector3() };
  private simPosition = new Vector3();
  private simRotation = new Quaternion();
  private drawnPose = false;
  // Bubbles: level they were last built for, and whether the surface counted as upright (hysteresis).
  private bubbleRest = 0;
  private bubbleFill = Number.NaN;
  private bubblesUpright = true;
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
    private onChange: () => void, private canStart: () => boolean, private engage: () => void) {
    // Ice and its tray remain on the table when the can is picked up.
    this.item = bs.root.getObjectByName('canette')?.children.length
      ? bs.root.getObjectByName('canette')! : bs.root;
    this.homePosition = this.item.position.clone();
    this.homeRotation = this.item.quaternion.clone();
    const bounds = new Box3().setFromObject(bs.object?.can ? this.item : bs.glassMesh);
    bounds.getCenter(this.pivot);
    this.footRadius = Math.max(bounds.max.x - bounds.min.x, bounds.max.z - bounds.min.z) / 2;
    this.foamHead = bs.root.getObjectByName('foam-head');
    if (!bs.object) this.cap = bs.root.getObjectByName('bouteille-capsule');
    this.makeCells(bounds);
    // Foam and cork stay where they landed when the bottle is lifted: their group cancels the motion of its parent.
    this.homeMatrix.copy(bs.root.matrixWorld); this.anchor.copy(this.homeMatrix);
    bs.foam.group.matrixAutoUpdate = false;
    bs.setDripSink(u => this.detachDrip(u));
    if (this.fluid) this.fluid.onWaterLanded = (at, volume) => {
      const puddle = bs.stage.puddle;
      if (Math.hypot(at.x - puddle.centre.x, at.z - puddle.centre.y) < PUDDLE_REACH)
        puddle.add(volume / DRIP_VOLUME);
    };
    canvas.addEventListener('pointerdown', e => this.down(e), { capture: true });
    canvas.addEventListener('pointermove', e => this.move(e), { capture: true });
    for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const)
      canvas.addEventListener(type, e => this.up(e), { capture: true });
    window.addEventListener('blur', () => { this.audioActive = false; this.release(); this.audio.silence(this.fluid?.glugs); });
    window.addEventListener('focus', () => { this.audioActive = true; });
    document.addEventListener('visibilitychange', () => { if (document.hidden) { this.release(); this.audio.silence(this.fluid?.glugs); } });
  }

  get held(): boolean { return this.pointer !== null; }
  get inHand(): boolean { return this.hand; }
  get hasLiquid(): boolean { return this.fluid !== null; }
  get canOpen(): boolean { return !this.bs.object; }
  /** Carbonated default bottle: shaking builds pressure and the cap gushes. Still water just opens. */
  get canBurst(): boolean { return !this.bs.object && !isCedea(this.bs.bottle.model); }
  /** A can goes back to its tray, whose height is not the table's. */
  private get canPlace(): boolean { return this.item === this.bs.root; }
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
      pressure: this.pressure, lifted: this.lifted, gushing: this.gushing, condensed: this.fluid?.condensed ?? 0,
      glugs: this.fluid?.glugs ?? 0, breaks: this.fluid?.breaks ?? 0, spray: this.fluid?.spray.length ?? 0,
      airBubbles: this.fluid?.air.length ?? 0, pressureHead: this.fluid?.pressureHead ?? 0,
      ledger: this.fluid?.ledger ?? null, waves: this.fluid?.amplitudes.toArray() ?? [0, 0, 0],
      flow: this.fluid?.flow ?? 0, fixedSteps: this.steps, simulatedSeconds: this.steps * LIQUID_STEP };
  }

  private makeCells(bounds: Box3): void {
    const bs = this.bs, md = bs.glass.glass.medium;
    const bar = bs.object?.barContents;
    if ((!bar && (md.enabled.value as number) < 0.5) || bs.object?.can) return;
    const profile = bar?.profile ?? bs.object?.medium?.bubbles?.profile ?? (!bs.object ? bs.bottle.profile : null);
    const base = bs.glassMesh.position.y;
    const bottom = Math.max(bounds.min.y + 0.012, md.liquidBottom.value as number);
    const top = bar ? base + bar.profile[bar.profile.length - 1]!.y : bounds.max.y - 0.006;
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
      return Math.max(0.004, radius - (bar ? 0.0004 : 0.003));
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
      radius: fallbackRadius, bottom, top, metersPerUnit: 0.25, floorY: bs.stage.socleTop, plinthRadius: bs.plinth.radius, groundY: bs.plinth.groundY,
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
      this.foamBase = this.bs.glass.glass.medium.foamThickness.value as number;
      this.bubbleVisible = this.bs.bubbles.mesh.visible;
      this.bubbleRest = this.bs.bubbles.fillHeight;
      this.previousTouchAction = this.canvas.style.touchAction;
      this.canvas.style.touchAction = 'none';
      this.enabled = true;
      this.reset();
      if (this.hasLiquid) this.bs.glass.glass.medium.motion.value = 1;
    } else {
      if (this.bs.object?.barContents && this.fluid) this.initialFill = this.fluid.uprightLevel();
      this.reset(); this.enabled = false;
      const md = this.bs.glass.glass.medium;
      md.motion.value = 0; md.inverseMotion.value.identity(); md.surfaceNormal.value.copy(UP);
      md.waveAmplitudes.value.set(0, 0, 0);
      md.fillHeight.value = this.initialFill; md.foamTopAmount.value = this.foamAmount; md.foamThickness.value = this.foamBase;
      if (!this.bs.object?.barContents?.bubbles) {
        this.bs.bubbles.mesh.visible = this.bubbleVisible;
        this.bs.bubbles.setFillHeight(this.bubbleRest);
      }
      if (this.foamHead) this.foamHead.visible = true;
      this.canvas.style.touchAction = this.previousTouchAction;
    }
    this.onChange();
  }

  /**
   * Fill level chosen in the panel while handling: the liquid takes it in place (pose, cap and spilled drops are kept),
   * and it becomes the volume the scene goes back to when it is reset.
   */
  setFill(height: number): boolean {
    const bar = this.bs.object?.barContents;
    if (!this.enabled && !bar) return false;
    if (bar) {
      const base = this.bs.glassMesh.position.y;
      height = clamp(height, base + bar.profile[0]!.y, base + bar.profile[bar.profile.length - 1]!.y);
      bar.setSurface(height - base, UP);
    }
    this.bubbleRest += height - this.initialFill; this.initialFill = height;
    // The medium takes it at once (the panel reads it back); the liquid model then keeps it up to date.
    this.fluid?.setLevel(height); this.bs.glass.glass.medium.fillHeight.value = height;
    this.onChange();
    return true;
  }

  reset(): void {
    this.release(); this.offset.set(0, 0, 0); this.target.set(0, 0, 0); this.previous.set(0, 0, 0);
    this.bs.recork(); this.bs.foam.group.matrix.identity(); this.bs.foam.group.matrixWorldNeedsUpdate = true;
    this.pressure = this.shake = this.flung = this.rimWait = 0; this.rimWater = RIM_WATER / 2;
    this.pendingPop = this.gushing = this.lifted = this.travel = false; this.co2Shown = -1; this.heldDrips = 0;
    this.anchor.copy(this.homeMatrix); this.bs.foam.setBase(0, 0);
    this.bs.stage.backlight.moveTo(0, 0); this.bs.stage.puddle.setCentre(0, 0);
    this.velocity.set(0, 0, 0); this.tilt.set(0, 0); this.angularVelocity.set(0, 0, 0); this.previousRotation.identity();
    this.accumulator = this.steps = 0;
    this.stepFrom.valid = this.drawnPose = false; this.bubbleFill = Number.NaN; this.bubblesUpright = true;
    this.targetRotation.identity(); this.item.position.copy(this.homePosition); this.item.quaternion.copy(this.homeRotation);
    this.item.updateMatrixWorld(true); this.fluid?.reset(this.initialFill); this.spill?.clear();
    this.interior?.clear(); this.lace?.clear(); this.audio.silence();
    if (this.fluid) this.previous.copy(this.fluid.origin).applyMatrix4(this.bs.root.matrixWorld);
    this.opened = !!this.bs.object?.barContents || (!!this.bs.object?.medium && !this.bs.object.cap);
    this.bs.setHandlingOpen(false);
    this.bs.glass.glass.medium.fillHeight.value = this.initialFill;
    if (this.enabled) this.bs.glass.glass.medium.foamThickness.value = this.foamBase;
    this.bs.glass.glass.medium.inverseMotion.value.identity();
    this.bs.glass.glass.medium.surfaceNormal.value.copy(UP);
    this.bs.object?.barContents?.setSurface(this.initialFill - this.bs.glassMesh.position.y, UP);
    this.bs.glass.glass.medium.waveAmplitudes.value.set(0, 0, 0);
    this.bs.scheduler.invalidate(); this.bs.key.shadow.needsUpdate = true;
  }

  toggleOpen(): void {
    if (!this.enabled || !this.canOpen || this.bs.foam.isPopped) return;
    this.opened = !this.opened; this.bs.setHandlingOpen(this.opened); this.onChange();
    if (!this.opened) this.audio.silence(this.fluid?.glugs);
  }

  /** The bottle back on the table, at rest: the only pose the gush of foam knows how to start from. */
  private get landed(): boolean {
    return !this.held && !this.travel && this.offset.distanceTo(this.target) < 0.015 && this.item.quaternion.angleTo(this.homeRotation) < 0.03;
  }

  /** Takes the cap off, with a gush as strong as the shaking it received. Waits for the bottle to land if needed. */
  uncork(): void {
    if (!this.enabled || !this.canOpen || this.opened) return;
    if (!this.canBurst) { this.toggleOpen(); return; }
    if (!this.landed) { this.pendingPop = true; return; }
    this.pendingPop = false; this.opened = this.gushing = true;
    this.anchor.copy(this.bs.root.matrixWorld);
    this.bs.foam.setBase(this.anchor.elements[12]! - this.homeMatrix.elements[12]!, this.anchor.elements[14]! - this.homeMatrix.elements[14]!);
    this.bs.pop(this.pressure); this.pressure = 0; this.onChange();
  }

  /** A drop reaching the bottom of the lifted glass falls from there: the table only gets what lands on it. */
  private detachDrip(u: number): boolean {
    if (!this.enabled) return false;
    if (this.lifted) { if (this.fluid) this.fall(u); return true; }
    // Set down away from its puddle: the drop runs to the new foot, not into the puddle left behind (which kept being fed
    // there, rippling at every drop, and never dried). It joins the puddle that starts at the foot once the old one is gone.
    if (this.awayFromPuddle()) { this.heldDrips = Math.min(this.heldDrips + 1, MAX_HELD_DRIPS); return true; }
    return false;
  }
  private awayFromPuddle(): boolean {
    const c = this.bs.stage.puddle.centre;
    return Math.hypot(this.item.position.x - this.homePosition.x - c.x, this.item.position.z - this.homePosition.z - c.y) >= PUDDLE_LEFT;
  }
  /** Repeatable series in 0–1: the same at every frame rate, since the liquid runs at a fixed step. */
  private random(): number { const x = Math.sin(++this.drawn * 12.9898) * 43758.5453; return x - Math.floor(x); }
  /** One drop leaves the foot of the glass: at azimuth `u` upright, at its lowest point once tilted. */
  private fall(u: number): void {
    const f = this.fluid!, down = new Vector3(0, -1, 0).applyQuaternion(this.item.quaternion.clone().invert());
    const a = Math.hypot(down.x, down.z) > 0.15 ? Math.atan2(down.x, down.z) + (u - 0.5) * 0.5 : u * Math.PI * 2;
    const r = f.wallRadius(f.shape.bottom + 0.03);
    const p = new Vector3(r * Math.sin(a), f.shape.bottom, r * Math.cos(a)).applyMatrix4(this.bs.root.matrixWorld);
    f.addDrip(p, this.velocity.clone(), DRIP_VOLUME * (0.7 + 0.6 * this.random()));
  }
  /** A misted glass gathers water at its foot, which falls once lifted; shaking throws droplets off its sides and clears them. */
  private shed(dt: number): void {
    const f = this.fluid!, wet = this.bs.wet, fog = wet.fog;
    if (fog < 0.02) return;
    this.rimWater = Math.min(RIM_WATER, this.rimWater + fog * RIM_FILL * dt);
    if (!this.lifted) return;
    this.rimWait -= dt;
    if (this.rimWait <= 0 && this.rimWater >= 1) {
      this.rimWater--; this.rimWait = RIM_PAUSE * (1 + 1.6 * this.random()); this.fall(this.random());
    }
    this.flung += clamp((this.shake - SHAKE_FROM) / (SHAKE_FULL - SHAKE_FROM), 0, 1) * Math.sqrt(fog) * FLING_RATE * dt;
    const pose = this.bs.root.matrixWorld, { bottom, top } = f.shape;
    for (; this.flung >= 1; this.flung--) {
      const a = this.random() * Math.PI * 2, y = bottom + this.random() * 0.8 * (top - bottom), r = f.wallRadius(y) + 0.012;
      const out = new Vector3(Math.sin(a), 0, Math.cos(a));
      const p = out.clone().multiplyScalar(r).setY(y).applyMatrix4(pose);
      f.addDrip(p, this.velocity.clone().addScaledVector(out.transformDirection(pose), 0.6 + 1.4 * this.random()), FLING_VOLUME);
      wet.wipe(a / (Math.PI * 2), (y - bottom) / (top - bottom), 0.012, 0.7);
    }
  }

  /**
   * First use of the spill, interior and foam materials compiles their shaders synchronously: 1 s for the first drop, 4 s for
   * the first puddle (measured). Drawn once with placeholder content during the warm-up frames, before the page shows.
   */
  warm(): void {
    const f = this.fluid, bs = this.bs, md = bs.glass.glass.medium;
    if (!bs.object) bs.foam.warm(true);
    if (!f) return;
    const at = f.shape.mouth, parcel = (y: number, run: number) => ({ p: at.clone().setY(at.y + y), velocity: new Vector3(0, -1, 0), volume: 2e-5, age: 0.01, run });
    const crest = (run: number) => ({ ...parcel(0, run), volume: 1e-6, tangent: new Vector3(0, 1, 0) });
    f.parcels.push(parcel(0, 0), parcel(0.05, 0)); f.splashes.push(parcel(0.1, -1));
    f.spray.push(crest(-1), ...Array.from({ length: 7 }, () => crest(1)));
    f.air.push({ p: at.clone(), radius: 0.01, age: 0 }); f.foam.push({ p: at.clone(), radius: 0.01, age: 0 });
    for (const film of f.films) film.deposit(0.3, 0.3, 1e-3, 1e-4, 0, 0, 0);
    this.spill = new LiquidSpill(this.scene, bs.stage.materials.socle.envMap, bs.object?.barContents?.spillBodyColor);
    this.interior = new LiquidInterior(this.scene, md.liquidColor.value as Color);
    this.spill.update(f, md.liquidColor.value as Color, md.liquidDistance.value as number, md.foamTopColor.value as Color);
    this.interior.update(f, bs.root.matrixWorld, md.liquidColor.value as Color);
  }
  /** End of the warm-up: nothing of it stays. */
  cool(): void {
    if (!this.bs.object) this.bs.foam.warm(false);
    this.fluid?.reset(this.initialFill); this.spill?.clear(); this.interior?.clear();
  }

  private cast(x: number, y: number): void {
    const r = this.canvas.getBoundingClientRect();
    this.ray.setFromCamera(new Vector2((x - r.left) / r.width * 2 - 1, 1 - (y - r.top) / r.height * 2), this.camera);
  }
  /** Point of the object under the pointer: foam left on the table and bubbles are not the object. */
  private pick(x: number, y: number): Vector3 | null {
    this.item.updateMatrixWorld(true); this.cast(x, y);
    const hit = this.ray.intersectObject(this.item, true).find(h => {
      if (h.object === this.bs.bubbles.mesh) return false;
      for (let o: Object3D | null = h.object; o; o = o.parent) if (!o.visible || o === this.bs.foam.group) return false;
      return true;
    });
    return hit?.point ?? null;
  }
  /** Cap under the pointer: it is small on screen, so its target is wider than its outline. */
  private capAt(x: number, y: number): Vector3 | null {
    if (!this.cap?.visible || !this.canOpen || this.opened) return null;
    const box = new Box3().setFromObject(this.cap), centre = box.getCenter(new Vector3()), r = this.canvas.getBoundingClientRect();
    const reach = box.getSize(new Vector3()).length() / 2, distance = centre.distanceTo(this.camera.position);
    const pixels = reach * r.height / (2 * distance * Math.tan(MathUtils.degToRad(this.camera.fov) / 2));
    const p = centre.clone().project(this.camera);
    const near = Math.hypot(r.left + (p.x + 1) * r.width / 2 - x, r.top + (1 - p.y) * r.height / 2 - y) <= Math.max(CAP_TARGET, 1.3 * pixels);
    return near ? centre : null;
  }
  private hover(e: PointerEvent): void {
    const now = performance.now();
    if (e.pointerType === 'touch' || e.buttons || now < this.hoverAt) return;
    this.hoverAt = now + HOVER_DELAY;
    const object = this.canStart() && !!this.pick(e.clientX, e.clientY);
    const locked = this.gushing && this.bs.foam.time < JET_LOCK;
    const cursor = !this.canStart() ? '' : this.capAt(e.clientX, e.clientY) ? 'pointer' : object ? locked ? 'wait' : 'grab' : '';
    // The label drawer and the camera own the cursor too: only clear what was set here.
    if (cursor || this.hovering) this.canvas.style.cursor = cursor;
    this.hovering = !!cursor;
  }
  /** Point of the table under the pointer, if it can take the object. */
  private tableAt(x: number, y: number): Vector3 | null {
    if (!this.canPlace) return null;
    this.cast(x, y);
    const p = this.ray.ray.intersectPlane(new Plane(UP, -this.bs.stage.socleTop), new Vector3());
    return p && Math.hypot(p.x, p.z) <= this.bs.tableRadius ? p : null;
  }
  /** Rests the object at this offset, kept on the table with its whole foot. */
  private restAt(x: number, z: number): void {
    const reach = Math.max(0, this.bs.tableRadius - this.footRadius - TABLE_MARGIN), r = Math.hypot(x, z), k = r > reach ? reach / r : 1;
    this.target.set(x * k, 0, z * k);
  }
  /** In hand, the next click ends it: on the cap the bottle is set down and uncorked, on the table it goes there, else it comes down. */
  private clickInHand(e: PointerEvent): void {
    e.preventDefault(); e.stopImmediatePropagation();
    const onCap = !!this.capAt(e.clientX, e.clientY);
    const spot = onCap || this.pick(e.clientX, e.clientY) ? null : this.tableAt(e.clientX, e.clientY);
    this.release();
    if (spot) { this.restAt(spot.x - this.homeMatrix.elements[12]!, spot.z - this.homeMatrix.elements[14]!); this.travel = true; }
    this.onChange();
    if (onCap) this.uncork();
  }
  /** A press that did not move: the bottle stays in the hand and the button is free. */
  private takeInHand(x: number, y: number): void {
    const id = this.pointer!;
    this.hand = true;
    if (this.canvas.hasPointerCapture(id)) this.canvas.releasePointerCapture(id);
    this.handRest.copy(this.target).setY(Math.max(this.target.y, HAND_HEIGHT));
    this.sway.set(0, 0, 0); this.target.copy(this.handRest);
    this.cast(x, y); this.handPoint = this.ray.ray.intersectPlane(this.plane, new Vector3());
    this.onChange();
  }
  /** Sets down what is in the hand; Escape does it before leaving, as the cursor has no button to let go of. */
  putDown(): void { this.release(); this.onChange(); }
  private moveInHand(e: PointerEvent): void {
    this.cast(e.clientX, e.clientY);
    const p = this.ray.ray.intersectPlane(this.plane, new Vector3());
    if (p && this.handPoint) this.sway.add(this.handPoint.clone().sub(p).negate()).clampLength(0, SWAY_MAX);
    this.handPoint = p;
    const now = performance.now();
    if (now >= this.hoverAt) {
      this.hoverAt = now + HOVER_DELAY;
      this.canvas.style.cursor = this.capAt(e.clientX, e.clientY) ? 'pointer' : this.tableAt(e.clientX, e.clientY) ? 'crosshair' : 'grabbing';
    }
  }
  private down(e: PointerEvent): void {
    if (e.button !== 0) return;
    if (this.hand) { this.clickInHand(e); return; }
    if (this.held || !this.canStart()) return;
    const onCap = !!this.capAt(e.clientX, e.clientY);
    if (!onCap && !this.pick(e.clientX, e.clientY)) return;
    if (!this.enabled) this.engage();
    if (!this.enabled) return;
    // Picked again: engaging puts the object back in its starting pose.
    const point = this.capAt(e.clientX, e.clientY) ?? this.pick(e.clientX, e.clientY);
    if (!point) return;
    e.preventDefault(); e.stopImmediatePropagation();
    if (this.gushing) {
      if (this.bs.foam.time < JET_LOCK) return;
      this.bs.foam.settle();
    }
    this.pointer = e.pointerId; this.controlsWereEnabled = this.controls.enabled; this.controls.enabled = false;
    this.canvas.setPointerCapture(e.pointerId);
    if (onCap) { this.capPress = new Vector2(e.clientX, e.clientY); this.capPoint.copy(point); }
    else this.lift(point, e.clientX, e.clientY);
  }
  private lift(point: Vector3, x: number, y: number): void {
    this.canvas.style.cursor = 'grabbing'; this.pendingPop = this.travel = false; this.dragged = false; this.pressAt.set(x, y);
    this.bs.foam.releaseFilm();
    this.plane.setFromNormalAndCoplanarPoint(this.camera.getWorldDirection(new Vector3()), point);
    this.grabOffset.copy(point).sub(this.target);
    this.lastPointer.set(x, y);
    this.target.y = Math.max(this.target.y, 0.12);
    this.onChange();
  }
  private move(e: PointerEvent): void {
    if (e.pointerId !== this.pointer) { if (this.pointer === null) this.hover(e); return; }
    e.preventDefault(); e.stopImmediatePropagation();
    if (this.capPress) {
      if (this.capPress.distanceTo(new Vector2(e.clientX, e.clientY)) < CAP_DRAG) return;
      const from = this.capPress; this.capPress = null;
      this.lift(this.capPoint, from.x, from.y);
    }
    if (!this.dragged && this.pressAt.distanceTo(new Vector2(e.clientX, e.clientY)) >= CAP_DRAG) this.dragged = true;
    if (this.tiltMode || e.shiftKey) {
      this.tilt.x += (e.clientY - this.lastPointer.y) * 0.012;
      this.tilt.y += (e.clientX - this.lastPointer.x) * 0.012;
      const right = new Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
      const forward = this.camera.getWorldDirection(new Vector3());
      this.targetRotation.setFromAxisAngle(right, this.tilt.x)
        .premultiply(new Quaternion().setFromAxisAngle(forward, this.tilt.y));
    } else if (this.hand) this.moveInHand(e);
    else {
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
    if (e.pointerId !== this.pointer || this.hand) return;
    e.preventDefault(); e.stopImmediatePropagation();
    const clicked = e.type === 'pointerup';
    if (clicked && this.capPress) { this.release(); this.uncork(); return; }
    // Touch has no hovering pointer to carry the bottle with: it keeps press and drag.
    if (clicked && !this.dragged && e.pointerType === 'mouse') { this.takeInHand(e.clientX, e.clientY); return; }
    this.release();
  }
  private release(): void {
    const id = this.pointer, from = this.hand ? this.handRest : this.target;
    this.pointer = null; this.capPress = null; this.hand = false; this.handPoint = null;
    if (id !== null) {
      if (this.canvas.hasPointerCapture(id)) this.canvas.releasePointerCapture(id);
      this.controls.enabled = this.controlsWereEnabled;
    }
    if (this.canPlace) this.restAt(from.x, from.z); else this.target.set(0, 0, 0);
    this.targetRotation.identity(); this.tilt.set(0, 0);
    if (id !== null) this.canvas.style.cursor = '';
  }

  update(dt: number): void {
    if (!this.enabled || dt <= 0 || !Number.isFinite(dt)) return;
    // Bounded catch-up after interruptions; ordinary 15/30/60/144 Hz all execute the same 120 Hz physics.
    this.accumulator += Math.min(dt, 0.25);
    // The item carries the blended pose that was drawn: put the simulated one back before stepping.
    if (this.drawnPose) {
      this.item.position.copy(this.simPosition); this.item.quaternion.copy(this.simRotation); this.item.updateMatrixWorld(true);
      this.drawnPose = false;
    }
    while (this.accumulator + 1e-10 >= LIQUID_STEP) {
      const from = this.stepFrom, g = this.fluid;
      from.position.copy(this.item.position); from.rotation.copy(this.item.quaternion); from.valid = true;
      if (g) {
        from.normal.copy(g.normal); from.fill = g.fill; from.origin.copy(g.origin); from.basisX.copy(g.basisX); from.basisZ.copy(g.basisZ);
        from.amplitudes.copy(g.amplitudes); from.waveNumbers.copy(g.waveNumbers);
      }
      this.substep(LIQUID_STEP); this.steps++;
      this.accumulator = Math.max(0, this.accumulator - LIQUID_STEP);
    }
    const f = this.fluid, bs = this.bs, md = bs.glass.glass.medium;
    // Share of the next step already elapsed: 1 draws the last step as it is (also before any step since a reset).
    const blend = this.stepFrom.valid ? clamp(this.accumulator / LIQUID_STEP, 0, 1) : 1;
    if (blend < 1) {
      const from = this.stepFrom;
      this.simPosition.copy(this.item.position); this.simRotation.copy(this.item.quaternion);
      this.item.position.lerpVectors(from.position, this.simPosition, blend);
      this.item.quaternion.slerpQuaternions(from.rotation, this.simRotation, blend);
      this.item.updateMatrixWorld(true); this.drawnPose = true;
    }
    if (f) {
      const from = this.stepFrom, s = this.shown;
      if (blend < 1) {
        s.normal.lerpVectors(from.normal, f.normal, blend).normalize(); s.fill = from.fill + (f.fill - from.fill) * blend;
        s.origin.lerpVectors(from.origin, f.origin, blend);
        s.basisX.lerpVectors(from.basisX, f.basisX, blend).normalize(); s.basisZ.lerpVectors(from.basisZ, f.basisZ, blend).normalize();
        s.amplitudes.lerpVectors(from.amplitudes, f.amplitudes, blend); s.waveNumbers.lerpVectors(from.waveNumbers, f.waveNumbers, blend);
      } else {
        s.normal.copy(f.normal); s.fill = f.fill; s.origin.copy(f.origin); s.basisX.copy(f.basisX); s.basisZ.copy(f.basisZ);
        s.amplitudes.copy(f.amplitudes); s.waveNumbers.copy(f.waveNumbers);
      }
    }
    if (this.pendingPop && this.landed) this.uncork();
    if (bs.foam.isPopped) {
      const group = bs.foam.group;
      group.matrix.copy(bs.root.matrixWorld).invert().multiply(this.anchor); group.matrixWorldNeedsUpdate = true;
    }
    if (this.canPlace) this.followFoot(dt);
    // Once the jet is over the liquid model takes the level over from the foam.
    const gushing = bs.foam.gushing;
    if (this.gushing && !gushing) f?.setLevel(md.fillHeight.value as number);
    this.gushing = gushing;
    if (f) {
      const s = this.shown;
      const bar = bs.object?.barContents;
      md.inverseMotion.value.copy(bs.root.matrixWorld).invert(); md.surfaceNormal.value.copy(s.normal);
      md.waveOrigin.value.copy(s.origin); md.waveBasisX.value.copy(s.basisX); md.waveBasisZ.value.copy(s.basisZ);
      md.waveNumbers.value.copy(s.waveNumbers); md.waveAmplitudes.value.copy(s.amplitudes);
      if (!gushing) {
        // The head floats on what is left: never thicker than the liquid, so it sinks with it and goes once the glass is empty
        // (a band left above an empty glass drew a hollow tube of foam inside it).
        const depth = Math.max(0, s.fill - (md.liquidBottom.value as number));
        md.fillHeight.value = s.fill; md.foamThickness.value = Math.min(this.foamBase + this.pressure * PRESSURE_FOAM, depth);
        bar?.setSurface(f.volume <= 1e-12 ? -1 : s.fill - bs.glassMesh.position.y * s.normal.y, s.normal);
        // The bottle shows its pressure: foam and bubbles build up under the cap.
        const co2 = Math.max(bs.foam.params.pressure, this.pressure);
        if (!bar?.bubbles && !bs.foam.isPopped && Math.abs(co2 - this.co2Shown) > 0.02) { bs.bubbles.setCO2(co2); this.co2Shown = co2; }
      }
      md.foamTopAmount.value = 1;
      if (this.foamHead) this.foamHead.visible = false;
      // Bubbles rise along the axis of the vessel: drawn while it stands upright and holds liquid, from the level that is
      // left (they used to go for good once 2 % had been poured, which changed the look of a beer). Hysteresis on the tilt:
      // a sloshing surface does not blink them.
      if (!bar?.bubbles) {
        this.bubblesUpright = f.normal.y > (this.bubblesUpright ? 0.99 : 0.998);
        const bubbling = this.bubbleVisible && this.bubblesUpright && f.fill - (md.liquidBottom.value as number) > 0.02;
        if (bubbling && !(Math.abs(f.fill - this.bubbleFill) <= 0.004)) {
          this.bubbleFill = f.fill; bs.bubbles.setFillHeight(this.bubbleRest + f.fill - this.initialFill);
        }
        bs.bubbles.mesh.visible = bubbling;
      }
      if (!this.spill && (f.parcels.length || f.splashes.length || f.films.some(m => m.active)))
        this.spill = new LiquidSpill(this.scene, bs.stage.materials.socle.envMap, bs.object?.barContents?.spillBodyColor);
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
    if (this.offset.distanceToSquared(this.target) > 1e-8 || this.item.quaternion.angleTo(this.homeRotation) > 1e-4 || this.held
      || this.pressure > 0.005 || bs.foam.active
      || (f && (f.parcels.length || f.splashes.length || f.spray.length || f.air.length || f.foam.length || f.amplitudes.lengthSq() > 1e-10))) {
      bs.scheduler.invalidate(); bs.key.shadow.needsUpdate = true;
    }
  }

  /** The light stays under the object; a puddle left behind dries up, then the next one starts at its foot. */
  private followFoot(dt: number): void {
    const x = this.item.position.x - this.homePosition.x, z = this.item.position.z - this.homePosition.z;
    const stage = this.bs.stage, puddle = stage.puddle;
    stage.backlight.moveTo(x, z);
    if (this.lifted || this.held || this.travel || Math.hypot(x - puddle.centre.x, z - puddle.centre.y) < PUDDLE_LEFT) return;
    if (puddle.volume > 0.05) puddle.dry(dt, PUDDLE_DRYING);
    else {
      puddle.clear(); puddle.setCentre(x, z);
      for (; this.heldDrips > 0; this.heldDrips--) puddle.addDrip();
    }
  }

  private substep(dt: number): void {
    const bs = this.bs;
    if (this.travel) {
      const away = Math.hypot(this.offset.x - this.target.x, this.offset.z - this.target.z) > ARRIVED;
      this.target.y = away ? HAND_HEIGHT : 0; this.travel = away;
    }
    if (this.hand) {
      this.sway.multiplyScalar(Math.exp(-dt / SWAY_TAU));
      this.target.copy(this.handRest).add(this.sway);
      this.target.y = Math.max(this.target.y, 0.04);
    }
    // Tightly held in the hand, a quick shake reaches the bottle; set down softly.
    this.offset.lerp(this.target, 1 - Math.exp(-(this.held ? 24 : 12) * dt));
    this.item.quaternion.slerp(this.targetRotation.clone().multiply(this.homeRotation), 1 - Math.exp(-10 * dt));
    const rotation = this.item.quaternion.clone().multiply(this.homeRotation.clone().invert());
    this.item.position.copy(this.pivot).sub(this.pivot.clone().sub(this.homePosition).applyQuaternion(rotation)).add(this.offset);
    this.item.updateMatrixWorld(true);
    const minY = new Box3().setFromObject(bs.object?.can ? this.item : bs.glassMesh).min.y;
    if (minY < bs.stage.socleTop) {
      this.item.position.y += bs.stage.socleTop - minY; this.item.updateMatrixWorld(true);
    }
    this.lifted = minY > bs.stage.socleTop + LIFTED;
    if (!this.fluid) return;
    // Measure actual motion of the fluid centre, including rotation about the hand and contact correction.
    const centre = this.fluid.origin.clone().applyMatrix4(bs.root.matrixWorld);
    const v = centre.clone().sub(this.previous).divideScalar(dt);
    const acceleration = v.clone().sub(this.velocity).divideScalar(dt);
    this.previous.copy(centre); this.velocity.copy(v);
    const moved = this.held ? acceleration.length() * this.fluid.shape.metersPerUnit : 0;
    this.shake += (moved - this.shake) * (1 - Math.exp(-dt / 0.08));
    if (this.canBurst && !this.opened) {
      const rate = clamp((this.shake - SHAKE_FROM) / (SHAKE_FULL - SHAKE_FROM), 0, 1) / SHAKE_FILL;
      this.pressure = Math.min(1, this.pressure * Math.exp(-dt / PRESSURE_TAU) + rate * dt);
    }
    this.shed(dt);
    const dq = rotation.clone().multiply(this.previousRotation.clone().invert());
    if (dq.w < 0) dq.set(-dq.x, -dq.y, -dq.z, -dq.w);
    const axis = new Vector3(dq.x, dq.y, dq.z), length = axis.length();
    const omega = length > 1e-10 ? axis.multiplyScalar(2 * Math.atan2(length, dq.w) / (length * dt)) : axis;
    const alpha = omega.clone().sub(this.angularVelocity).divideScalar(dt);
    this.angularVelocity.copy(omega); this.previousRotation.copy(rotation);
    this.fluid.step(dt, bs.root.matrixWorld, rotation, acceleration, v, omega, alpha, this.opened);
  }
}
