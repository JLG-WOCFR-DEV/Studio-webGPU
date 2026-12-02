import { Matrix4, Quaternion, Vector2, Vector3 } from 'three/webgpu';
import { LiquidFilm } from './liquidFilm.js';

export const LIQUID_STEP = 1 / 120;
const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
const UP = new Vector3(0, 1, 0);
/** Foam volume per deposited volume for a reference impact (fall of 0.8 unit ≈ 20 cm), times `foaminess`. */
const FOAM_EXPANSION = 1;
/** Impacts faster than ~1.2 m/s (4.8 units/s) splash; at most this share of the packet leaves as a crown of droplets. */
const SPLASH_SPEED = 4.8, SPLASH_SHARE = 0.05, MAX_SPLASHES = 160;
/** Water drops in flight at most, and volume (units³) from which a landing one throws a crown of droplets. */
const MAX_WATER = 200, CROWN_VOLUME = 2e-6;
export type VolumeCell = { p: Vector3; weight: number };
export type LiquidParcel = { p: Vector3; velocity: Vector3; volume: number; age: number; run: number; water?: boolean };
export type AirSlug = { p: Vector3; radius: number; age: number };
export type CrestParcel = LiquidParcel & { tangent: Vector3 };
export type FoamPatch = { p: Vector3; age: number; radius: number };
export interface LiquidShape {
  cells: VolumeCell[]; mouth: Vector3; mouthRadius: number; bottom: number; top: number; radius: number;
  /** Scene geometry uses four units per metre in Studio, independent of photographic lens settings. */
  metersPerUnit: number; floorY: number; plinthRadius: number;
  /** Floor around the plinth (default 0): a pedestal stands on a floor lower than the studio one. */
  groundY?: number;
  bottle?: boolean;
  walls?: { y: number; radius: number }[];
}

/** Reduced free-surface model. SI gravity converted to scene units; all volumes in scene units³.
 * Three damped surface modes, quadrature of the wetted aperture, ballistic volume parcels, shallow-water films on the
 * plinth and the floor (liquidFilm.ts).
 * Reduced gas-head oscillator and crest shedding; not a full two-phase pressure solve.
 * Internal spray remains part of the contained volume. Foam and air are visual markers, not liquid mass. */
export class LiquidDynamics {
  readonly normal = new Vector3(0, 1, 0);
  readonly basisX = new Vector3(1, 0, 0);
  readonly basisZ = new Vector3(0, 0, 1);
  readonly origin = new Vector3();
  readonly amplitudes = new Vector3();
  readonly waveNumbers = new Vector3();
  readonly parcels: LiquidParcel[] = [];
  /** Spilled liquid: plinth top (~3 mm cells) and the floor around it (~5 mm cells). */
  readonly films: LiquidFilm[];
  readonly spray: CrestParcel[] = [];
  readonly air: AirSlug[] = [];
  readonly foam: FoamPatch[] = [];
  /** Droplets thrown back by impacts on the table: liquid mass, airborne until they land (they do not splash again). */
  readonly splashes: LiquidParcel[] = [];
  readonly outlet = new Vector3();
  readonly capacity: number;
  readonly gravity: number;
  volume = 0;
  initialVolume = 0;
  fill = 0;
  flow = 0;
  exitSpeed = 0;
  glugs = 0;
  breaks = 0;
  pressureHead = 0;
  /** Condensation in flight from the outside of the vessel: never part of the initial volume. */
  condensed = 0;
  /** A water drop reached the table or the floor. It stops being simulated there. */
  onWaterLanded: ((at: Vector3, volume: number) => void) | null = null;
  /** Foam produced by an impact on the table: 0 (perfume, water) to ~1 (beer). */
  foaminess = 0;
  /** Time constant (s) of the foam draining on the table: ~20 s for a beer, a few seconds for a soda. */
  foamLifetime = 20;
  private splashCount = 0;
  private filmTicks = 0;
  private airTime = 0;
  private breakCooldown = 0;
  private slopes = new Vector2();
  private slopeVelocity = new Vector2();
  private waveVelocity = new Vector3();
  private heights: Float64Array;
  private running = false;
  private run = 0;
  private readonly aperture: Vector3[] = [];

  constructor(readonly shape: LiquidShape, fill: number) {
    this.capacity = shape.cells.reduce((s, c) => s + c.weight, 0);
    this.gravity = 9.81 / shape.metersPerUnit;
    this.heights = new Float64Array(shape.cells.length);
    const rim = shape.plinthRadius, mpu = shape.metersPerUnit;
    this.films = [
      new LiquidFilm({ y: shape.floorY, half: rim, n: 128, metersPerUnit: mpu, radius: rim, spills: true,
        edge: (x, z) => rim - 0.002 - Math.hypot(x, z) }),
      new LiquidFilm({ y: shape.groundY ?? 0, half: rim + 0.75, n: 192, metersPerUnit: mpu, radius: rim, spills: false,
        edge: (x, z) => Math.hypot(x, z) - rim - 0.002 }),
    ];
    for (const c of shape.cells) this.origin.addScaledVector(c.p, c.weight / Math.max(this.capacity, 1e-12));
    const k = 1.84 / Math.max(shape.radius, 0.01);
    this.waveNumbers.set(k * 1.6, k * 2.1, k * 2.6);
    for (let i = 0; i < 48; i++) {
      const r = shape.mouthRadius * Math.sqrt((i + 0.5) / 48), a = i * 2.39996323;
      this.aperture.push(shape.mouth.clone().add(new Vector3(r * Math.cos(a), 0, r * Math.sin(a))));
    }
    this.reset(fill);
  }

  reset(fill: number): void {
    // Same smoothed quadrature as solveFill (upright, calm surface): at rest the solved level gives back `fill`, not the
    // next sample layer.
    this.initialVolume = this.volume = this.uprightVolume(fill);
    this.fill = fill; this.flow = this.exitSpeed = 0; this.running = false; this.run = 0;
    this.normal.copy(UP); this.basisX.set(1, 0, 0); this.basisZ.set(0, 0, 1);
    this.slopes.set(0, 0); this.slopeVelocity.set(0, 0); this.amplitudes.set(0, 0, 0); this.waveVelocity.set(0, 0, 0);
    this.parcels.length = this.splashes.length = 0;
    for (const film of this.films) film.clear();
    this.spray.length = this.air.length = this.foam.length = 0;
    this.glugs = this.breaks = this.pressureHead = this.airTime = this.breakCooldown = this.splashCount = this.filmTicks = 0;
    this.condensed = 0;
  }
  /** Drop of clear water leaving the outside of the vessel; it does not foam on impact. */
  addDrip(p: Vector3, velocity: Vector3, volume: number): void {
    if (this.splashes.length >= MAX_WATER) return;
    this.splashes.push({ p, velocity, volume, age: 0, run: -1, water: true });
    this.condensed += volume;
  }
  /** Level imposed from outside (a gush of foam emptied part of the bottle): the books start again from it. */
  setLevel(fill: number): void {
    const volume = this.uprightVolume(fill);
    this.initialVolume += volume - this.volume; this.volume = volume; this.fill = fill;
  }
  private uprightVolume(height: number): number {
    const band = this.fillBand;
    return this.shape.cells.reduce((sum, cell) => sum + cell.weight * clamp((height - cell.p.y) / (2 * band) + 0.5, 0, 1), 0);
  }
  /** Height after setting a tilted glass upright with the remaining contents. */
  uprightLevel(): number {
    if (this.containedVolume <= 1e-12) return this.shape.bottom;
    let lo = this.shape.bottom, hi = this.shape.top;
    for (let i = 0; i < 24; i++) {
      const mid = (lo + hi) / 2;
      if (this.uprightVolume(mid) < this.containedVolume) lo = mid; else hi = mid;
    }
    return (lo + hi) / 2;
  }
  get containedVolume(): number { return this.volume + this.spray.reduce((s, p) => s + p.volume, 0); }
  get ledger() {
    const airborne = this.parcels.reduce((s, p) => s + p.volume, 0) + this.splashes.reduce((s, p) => s + p.volume, 0);
    const deposited = this.films.reduce((s, f) => s + f.volume, 0);
    return { initial: this.initialVolume, inside: this.containedVolume, airborne, deposited,
      error: this.containedVolume + airborne + deposited - this.initialVolume - this.condensed };
  }

  wallRadius(y: number): number {
    const walls = this.shape.walls;
    if (!walls?.length) return this.shape.radius;
    for (let i = 1; i < walls.length; i++) {
      const a = walls[i - 1]!, b = walls[i]!;
      if (y <= b.y) return a.radius + (b.radius - a.radius) * clamp((y - a.y) / (b.y - a.y), 0, 1);
    }
    return walls[walls.length - 1]!.radius;
  }

  private confine(p: Vector3, margin = 0): void {
    p.y = clamp(p.y, this.shape.bottom + margin, this.shape.top - margin);
    const radius = Math.max(0, this.wallRadius(p.y) - margin), r = Math.hypot(p.x, p.z);
    if (r > radius) { p.x *= radius / r; p.z *= radius / r; }
  }

  private addFoam(p: Vector3, radius: number): void {
    if (this.foam.length >= 64) this.foam.shift();
    this.foam.push({ p: p.clone(), age: 0, radius });
  }

  /** Steep, moving crests shed real reservoir volume. The initial fan folds into separated droplets. */
  private breakCrest(dt: number): void {
    this.breakCooldown = Math.max(0, this.breakCooldown - dt);
    const steepness = Math.abs(this.amplitudes.x * this.waveNumbers.x)
      + Math.abs(this.amplitudes.y * this.waveNumbers.y) + Math.abs(this.amplitudes.z * this.waveNumbers.z);
    if (this.breakCooldown > 0 || steepness < 0.38 || this.waveVelocity.length() < 0.035
      || this.volume < this.capacity * 0.01 || this.spray.length > 105) return;
    let crest: Vector3 | null = null, score = -Infinity;
    for (const c of this.shape.cells) {
      const s = this.waveAt(c.p) - Math.abs(this.surfaceCoordinate(c.p) - this.fill) * 3;
      if (s > score) { score = s; crest = c.p; }
    }
    if (!crest) return;
    const centre = crest.clone();
    for (let i = 0; i < 4; i++) centre.addScaledVector(this.normal, this.fill - this.surfaceCoordinate(centre));
    if (centre.y <= this.shape.bottom || centre.y >= this.shape.top
      || Math.hypot(centre.x, centre.z) > this.wallRadius(centre.y) * 0.97) return;
    const direction = this.basisX.clone().multiplyScalar(this.waveVelocity.x)
      .addScaledVector(this.basisZ, this.waveVelocity.y + this.waveVelocity.z * Math.SQRT1_2).normalize();
    if (direction.lengthSq() < 0.5) direction.copy(this.basisX);
    const tangent = new Vector3().crossVectors(this.normal, direction).normalize();
    const amount = Math.min(this.volume * 0.008, this.capacity * 0.0015 * Math.min(steepness, 1.5));
    const speed = Math.sqrt(this.gravity * this.shape.radius) * clamp(steepness, 0.3, 1) * 1.3;
    for (let i = 0; i < 7; i++) {
      const across = (i - 3) / 3, p = centre.clone().addScaledVector(tangent, across * this.shape.radius * 0.22);
      for (let j = 0; j < 3; j++) p.addScaledVector(this.normal, this.fill - this.surfaceCoordinate(p) + 0.002);
      this.confine(p, 0.002);
      const velocity = this.normal.clone().multiplyScalar(speed * (1 - 0.3 * Math.abs(across)))
        .addScaledVector(direction, speed * 0.65).addScaledVector(tangent, across * speed * 0.2);
      this.spray.push({ p, velocity, volume: amount / 7, age: 0, run: this.breaks, tangent: tangent.clone() });
    }
    this.volume -= amount; this.breaks++; this.breakCooldown = 0.085;
    this.addFoam(centre, this.shape.radius * 0.13);
    // Dissipate the energy carried by the breaking crest; no perpetual spray at rest.
    this.amplitudes.multiplyScalar(0.88); this.waveVelocity.multiplyScalar(0.78);
  }

  private interior(dt: number, pose: Matrix4, rotation: Quaternion, acceleration: Vector3,
    linearVelocity: Vector3, angularVelocity: Vector3, angularAcceleration: Vector3, opened: boolean): void {
    const inverse = rotation.clone().invert(), up = UP.clone().applyQuaternion(inverse);
    const force = acceleration.clone().multiplyScalar(-1).addScaledVector(UP, -this.gravity).applyQuaternion(inverse);
    const omega = angularVelocity.clone().applyQuaternion(inverse), alpha = angularAcceleration.clone().applyQuaternion(inverse);
    for (let i = this.spray.length - 1; i >= 0; i--) {
      const p = this.spray[i]!, before = p.p.clone(), r = Math.cbrt(3 * p.volume / (4 * Math.PI));
      const radial = p.p.clone().sub(this.origin);
      const localForce = force.clone().sub(new Vector3().crossVectors(alpha, radial))
        .sub(new Vector3().crossVectors(omega, new Vector3().crossVectors(omega, radial)))
        .addScaledVector(new Vector3().crossVectors(omega, p.velocity), -2);
      p.age += dt; p.p.addScaledVector(p.velocity, dt).addScaledVector(localForce, dt * dt * 0.5);
      p.velocity.addScaledVector(localForce, dt);
      if (opened && p.p.y > this.shape.top && before.y <= this.shape.top) {
        const hit = before.clone().lerp(p.p, (this.shape.top - before.y) / (p.p.y - before.y));
        if (Math.hypot(hit.x, hit.z) + r < this.shape.mouthRadius) {
          const position = p.p.clone().applyMatrix4(pose);
          const radial = position.clone().sub(this.origin.clone().applyMatrix4(pose));
          const velocity = p.velocity.clone().applyQuaternion(rotation).add(linearVelocity)
            .add(new Vector3().crossVectors(angularVelocity, radial));
          this.parcels.push({ p: position, velocity, volume: p.volume, age: 0.2, run: -1 });
          this.spray.splice(i, 1); continue;
        }
      }
      const unconstrained = p.p.clone(); this.confine(p.p, r);
      const contact = unconstrained.sub(p.p);
      if (contact.lengthSq() > 1e-12) {
        contact.normalize(); const outward = p.velocity.dot(contact);
        if (outward > 0) p.velocity.addScaledVector(contact, -1.15 * outward);
        p.velocity.multiplyScalar(0.7);
      }
      if (p.age > 0.025 && this.surfaceCoordinate(p.p) <= this.fill + r * 0.3) {
        this.volume += p.volume; this.addFoam(p.p, r * 2); this.spray.splice(i, 1);
      }
    }
    for (let i = this.air.length - 1; i >= 0; i--) {
      const b = this.air[i]!; b.age += dt;
      b.p.addScaledVector(up, Math.sqrt(this.gravity * b.radius) * 0.85 * dt);
      this.confine(b.p, b.radius);
      if (this.surfaceCoordinate(b.p) >= this.fill - b.radius * 0.3 || b.age > 4) {
        this.addFoam(b.p, b.radius); this.air.splice(i, 1);
      }
    }
    for (let i = this.foam.length - 1; i >= 0; i--) {
      const f = this.foam[i]!; f.age += dt;
      for (let j = 0; j < 3; j++) f.p.addScaledVector(this.normal, this.fill - this.surfaceCoordinate(f.p));
      this.confine(f.p);
      if (f.age > 0.55 || this.volume < 1e-12) this.foam.splice(i, 1);
    }
  }
  /** Same weakly nonlinear harmonics as liquidSurface.ts: steeper crests, broader troughs. */
  waveAt(p: Vector3): number {
    const x = (p.x - this.origin.x) * this.basisX.x + (p.y - this.origin.y) * this.basisX.y + (p.z - this.origin.z) * this.basisX.z;
    const z = (p.x - this.origin.x) * this.basisZ.x + (p.y - this.origin.y) * this.basisZ.y + (p.z - this.origin.z) * this.basisZ.z;
    const mode = (a: number, k: number, d: number) => a * Math.sin(k * d) - 0.5 * a * a * k * Math.cos(2 * k * d);
    return mode(this.amplitudes.x, this.waveNumbers.x, x)
      + mode(this.amplitudes.y, this.waveNumbers.y, z)
      + mode(this.amplitudes.z, this.waveNumbers.z, (x + z) * Math.SQRT1_2);
  }
  surfaceCoordinate(p: Vector3): number { return p.dot(this.normal) - this.waveAt(p); }

  private inertia(dt: number, acceleration: Vector3, angularVelocity: Vector3, angularAcceleration: Vector3, rotation: Quaternion): void {
    const radius = this.shape.radius, depth = Math.max(0.015, (this.shape.top - this.shape.bottom) * this.volume / Math.max(this.capacity, 1e-12));
    const k = 1.84 / Math.max(radius, 0.01);
    const omega = clamp(Math.sqrt(this.gravity * k * Math.tanh(k * depth)), 4, 28);
    // Wall motion drives the free surface even when the vessel turns about the liquid's centre.
    const drive = angularAcceleration.clone().cross(UP).multiplyScalar(radius * 0.4)
      .add(angularVelocity.clone().cross(UP).multiplyScalar(radius * angularVelocity.length() * 0.15)).add(acceleration);
    const tx = clamp(drive.x / this.gravity, -0.7, 0.7), tz = clamp(drive.z / this.gravity, -0.7, 0.7);
    this.slopeVelocity.x += (omega * omega * (tx - this.slopes.x) - omega * 0.22 * this.slopeVelocity.x) * dt;
    this.slopeVelocity.y += (omega * omega * (tz - this.slopes.y) - omega * 0.22 * this.slopeVelocity.y) * dt;
    this.slopes.addScaledVector(this.slopeVelocity, dt).clampScalar(-0.8, 0.8);
    const normalWorld = new Vector3(this.slopes.x, 1, this.slopes.y).normalize();
    const xWorld = new Vector3(1, 0, 0).addScaledVector(normalWorld, -normalWorld.x).normalize();
    const zWorld = new Vector3().crossVectors(xWorld, normalWorld).normalize();
    const inverse = rotation.clone().invert();
    this.normal.copy(normalWorld).applyQuaternion(inverse);
    this.basisX.copy(xWorld).applyQuaternion(inverse); this.basisZ.copy(zWorld).applyQuaternion(inverse);
    const force = [tx, tz, (tx - tz) * 0.6 + angularVelocity.y * 0.025];
    for (let j = 0; j < 3; j++) {
      const w = omega * (1.25 + j * 0.28), a = this.amplitudes.getComponent(j), speed = this.waveVelocity.getComponent(j);
      const nextSpeed = speed + (w * w * (force[j]! * radius * 0.16 - a) - w * 0.16 * speed) * dt;
      const limit = radius * 0.1;
      const next = clamp(a + nextSpeed * dt, -limit, limit);
      this.amplitudes.setComponent(j, next);
      this.waveVelocity.setComponent(j, Math.abs(next) === limit ? 0 : nextSpeed);
    }
  }

  /** Half-width of the smoothed cell indicator used to turn a volume into a level. */
  private get fillBand(): number { return Math.max(0.001, (this.shape.top - this.shape.bottom) / 96); }

  private solveFill(): void {
    let low = Infinity, high = -Infinity;
    const cells = this.shape.cells;
    for (let i = 0; i < cells.length; i++) {
      const h = this.surfaceCoordinate(cells[i]!.p); this.heights[i] = h;
      low = Math.min(low, h); high = Math.max(high, h);
    }
    // Smooth quadrature avoids a staircase as the surface passes successive sample layers.
    const band = this.fillBand;
    if (this.volume <= 1e-12) { this.fill = low - band - 0.03; return; }
    low -= band; high += band;
    for (let n = 0; n < 13; n++) {
      const h = (low + high) / 2;
      let v = 0;
      for (let i = 0; i < cells.length; i++) v += cells[i]!.weight * clamp((h - this.heights[i]!) / (2 * band) + 0.5, 0, 1);
      if (v < this.volume) low = h; else high = h;
    }
    this.fill = (low + high) / 2;
  }

  step(dt: number, pose: Matrix4, rotation: Quaternion, acceleration: Vector3, linearVelocity: Vector3,
    angularVelocity: Vector3, angularAcceleration: Vector3, opened: boolean): void {
    this.inertia(dt, acceleration, angularVelocity, angularAcceleration, rotation);
    this.solveFill(); this.flow = this.exitSpeed = 0;
    const previousVolume = this.volume, previousBreaks = this.breaks;
    this.interior(dt, pose, rotation, acceleration, linearVelocity, angularVelocity, angularAcceleration, opened);
    this.breakCrest(dt);
    // Returning droplets change the volume; a breaking crest also changes the wave shape.
    if (this.volume !== previousVolume || this.breaks !== previousBreaks) this.solveFill();
    this.airTime = Math.max(0, this.airTime - dt);
    if (!opened) { this.pressureHead = 0; this.airTime = 0; }
    if (opened && this.volume > 1e-12) {
      // Integrate only the submerged part of the opening (Cd=.62). Wide rims and narrow necks differ by area.
      let speedSum = 0, wet = 0, head = 0;
      const origin = new Vector3();
      for (const p of this.aperture) {
        const h = Math.max(0, this.fill - this.surfaceCoordinate(p));
        head += h; if (h > 0.0005) wet++;
      }
      head /= this.aperture.length;
      const trapped = this.shape.bottle && this.shape.mouthRadius < this.shape.radius * 0.7 && wet >= 47;
      if (!trapped) { this.pressureHead *= Math.exp(-30 * dt); this.airTime = 0; }
      else if (this.airTime <= 0 && this.pressureHead >= Math.max(0.001, head * 0.72)) {
        this.airTime = 0.10 + 0.08 * (1 - this.volume / this.capacity);
        this.glugs++; this.run++;
        if (this.air.length >= 24) this.air.shift();
        this.air.push({ p: this.shape.mouth.clone().addScaledVector(UP, -this.shape.mouthRadius),
          radius: this.shape.mouthRadius * 0.65, age: 0 });
      }
      if (this.airTime > 0) this.pressureHead *= Math.exp(-45 * dt);
      for (const p of this.aperture) {
        const speed = Math.sqrt(2 * this.gravity * Math.max(0, this.fill - this.surfaceCoordinate(p) - this.pressureHead))
          * (this.airTime > 0 ? 0.06 : 1);
        speedSum += speed; origin.addScaledVector(p, speed);
      }
      if (speedSum > 1e-7) {
        origin.divideScalar(speedSum);
        const requested = 0.62 * Math.PI * this.shape.mouthRadius ** 2 * speedSum / this.aperture.length;
        const volume = Math.min(this.volume, requested * dt);
        if (trapped && this.airTime <= 0) {
          const headspace = Math.max(this.capacity * 0.02, this.capacity - this.containedVolume);
          // Isothermal gas expansion, expressed as metres of liquid head and converted to scene units.
          const atmosphere = 10.33 / this.shape.metersPerUnit;
          this.pressureHead += (atmosphere - this.pressureHead) * volume / (headspace + volume);
        }
        this.volume -= volume; this.flow = volume / dt; this.exitSpeed = speedSum / this.aperture.length;
        if (!this.running) this.run++;
        this.outlet.copy(origin).applyMatrix4(pose);
        // Outward flow plus the velocity of the moving opening, including rotational velocity.
        const out = UP.clone().applyQuaternion(rotation);
        const radial = this.outlet.clone().sub(this.origin.clone().applyMatrix4(pose));
        const velocity = out.multiplyScalar(this.exitSpeed * 0.62).add(linearVelocity)
          .add(new Vector3().crossVectors(angularVelocity, radial));
        this.parcels.push({ p: this.outlet.clone(), velocity, volume, age: 0, run: this.run });
        this.solveFill();
      }
    }
    this.running = this.flow > 0;
    this.transport(dt);
    // Coarsen very long falls/runoff instead of deleting mass at the render pool limit.
    while (this.parcels.length > 480) {
      const a = this.parcels[0]!, b = this.parcels[1]!, total = a.volume + b.volume;
      b.p.multiplyScalar(b.volume).addScaledVector(a.p, a.volume).divideScalar(total);
      b.velocity.multiplyScalar(b.volume).addScaledVector(a.velocity, a.volume).divideScalar(total);
      b.volume = total; b.run = -1; this.parcels.shift();
    }
  }

  /** A water drop ends on the table: no shallow-water film for a few drops, only its small crown. */
  private landWater(at: Vector3, p: LiquidParcel): void {
    this.condensed -= p.volume;
    this.onWaterLanded?.(at, p.volume);
    if (p.volume < CROWN_VOLUME) return;
    for (let i = 0; i < 3; i++) {
      const h = (k: number) => { const x = Math.sin(++this.splashCount * 12.9898 + k * 78.233) * 43758.5453; return x - Math.floor(x); };
      const a = h(1) * 2 * Math.PI, out = 0.5 + 0.7 * h(2);
      this.addDrip(at.clone().setY(at.y + 0.002), new Vector3(Math.cos(a) * out, 0.7 + 0.8 * h(3), Math.sin(a) * out), p.volume * 0.03);
    }
  }

  private deposit(p: Vector3, volume: number, velocity: Vector3): void {
    // A drop landing on the very rim of the plinth runs onto its top, not past its edge.
    const radial = Math.hypot(p.x, p.z), rim = this.shape.plinthRadius - 0.02, onPlinth = p.y === this.shape.floorY;
    if (onPlinth && radial > rim) { p = p.clone(); p.x *= rim / radial; p.z *= rim / radial; }
    // Entrained air grows with the impact energy per volume: a gentle trickle barely foams, a high pour does.
    const speed = velocity.length();
    const foam = volume * this.foaminess * FOAM_EXPANSION * clamp(speed * speed / (this.gravity * 1.6), 0.1, 2);
    this.films[onPlinth ? 0 : 1]!.deposit(p.x, p.z, volume, foam, velocity.x, velocity.z, speed);
  }

  /** Crown of droplets from a fast impact, taken from the packet (volume conserved); deterministic directions. */
  private splash(at: Vector3, p: LiquidParcel): void {
    const speed = p.velocity.length(), share = SPLASH_SHARE * clamp((speed - SPLASH_SPEED) / 8, 0, 1);
    if (share <= 0 || this.splashes.length >= MAX_SPLASHES) return;
    const count = speed > 10 ? 6 : 4, volume = p.volume * share / count;
    const along = new Vector3(p.velocity.x, 0, p.velocity.z);
    for (let i = 0; i < count; i++) {
      const h = (k: number) => { const x = Math.sin(++this.splashCount * 12.9898 + k * 78.233) * 43758.5453; return x - Math.floor(x); };
      const a = h(1) * 2 * Math.PI, out = speed * (0.12 + 0.2 * h(2)), up = speed * (0.12 + 0.18 * h(3));
      const velocity = new Vector3(Math.cos(a) * out, up, Math.sin(a) * out).addScaledVector(along, 0.25);
      this.splashes.push({ p: at.clone().setY(at.y + 0.002), velocity, volume, age: 0, run: -1 });
      p.volume -= volume;
    }
  }

  private transport(dt: number): void {
    this.fly(this.parcels, dt, true);
    this.fly(this.splashes, dt, false);
    this.spread(dt);
  }

  private fly(list: LiquidParcel[], dt: number, splashing: boolean): void {
    for (let i = list.length - 1; i >= 0; i--) {
      const p = list[i]!, before = p.p.clone();
      p.age += dt; p.p.addScaledVector(p.velocity, dt); p.p.y -= 0.5 * this.gravity * dt * dt; p.velocity.y -= this.gravity * dt;
      // Swept crossing of the plinth top; fast droplets cannot tunnel through the display surface.
      let impact: Vector3 | null = null;
      const ground = this.shape.groundY ?? 0;
      for (const y of [this.shape.floorY, ground]) {
        if (before.y >= y && p.p.y <= y) {
          const t = (before.y - y) / Math.max(1e-12, before.y - p.p.y);
          const hit = before.clone().lerp(p.p, t); hit.y = y;
          if (y === ground || Math.hypot(hit.x, hit.z) <= this.shape.plinthRadius) { impact = hit; break; }
        }
      }
      if (impact) {
        if (p.water) this.landWater(impact, p);
        else {
          if (splashing) this.splash(impact, p);
          this.deposit(impact, p.volume, p.velocity);
        }
        list.splice(i, 1);
      }
    }
  }

  private spread(dt: number): void {
    // Liquid running over the edge of the plinth falls to the floor as drops.
    const overflow = (x: number, z: number, nx: number, nz: number, speed: number, volume: number) => {
      const out = 0.12 + speed;
      this.parcels.push({ p: new Vector3(x, this.shape.floorY + 0.001, z), velocity: new Vector3(nx * out, 0, nz * out),
        volume, age: 0.2, run: -1 });
    };
    // The films flow at 60 Hz: slow, millimetre-thin sheets do not need the 120 Hz of the jet.
    if (++this.filmTicks % 2 === 0) for (const film of this.films) film.step(2 * dt, this.gravity, this.foamLifetime, overflow);
  }
}
