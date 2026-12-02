import { PointLight, Vector3, type Node } from 'three/webgpu';
import {
  If, Loop, atan, cos, cross, dot, exp, float, length, max, mix, modelWorldMatrixInverse,
  mx_noise_float, positionLocal, sin, smoothstep, uniform, vec3, vec4,
} from 'three/tsl';

export const interiorColors = { neon: '#ff2474', brume: '#56daef', aurore: '#53f1a4' } as const;
export type InteriorMode = 'clair' | keyof typeof interiorColors;

/** Coordonnées normalisées dans le solide. Les champs suivent la pièce quand on la tourne. */
export class GlassInterior {
  readonly mode = uniform(0);
  readonly pressure = uniform(0.35);
  readonly clock = uniform(0);
  readonly light = new PointLight(0xffffff, 0);
  private readonly tint = uniform(new Vector3(1, 1, 1));
  private readonly density = uniform(1);
  paused = false;
  private readonly centre = uniform(new Vector3());
  private readonly axis = uniform(new Vector3(0, 1, 0));
  private readonly twist = uniform(0);
  private spin = 0;
  private spillIntensity = 0;
  private present = true;

  constructor(readonly halfSize: number, private readonly cubeChord?: Node<'float'>) {
    this.light.name = 'Lumière intérieure du verre';
    this.light.distance = 16 * halfSize;
    this.light.visible = false;
  }

  configure(mode: InteriorMode, color: string, spill: number, density: number): void {
    this.mode.value = { clair: 0, neon: 1, brume: 2, aurore: 3 }[mode];
    const { r, g, b } = this.light.color.set(color);
    this.tint.value.set(r, g, b);
    this.density.value = density;
    // Même éclairement relatif au contact pour les deux tailles de verre (décroissance en 1/r²).
    this.spillIntensity = mode === 'clair' ? 0 : 160 * this.halfSize ** 2 * spill * density;
    this.setPresent(this.present);
  }

  setPresent(present: boolean): void {
    this.present = present;
    // Le socle laqué garde sa propre liste de sources, même si le groupe du verre est masqué.
    this.light.intensity = present ? this.spillIntensity : 0;
    this.light.visible = this.light.intensity > 0;
  }

  update(dt: number): void {
    if (this.paused || !this.mode.value) return;
    this.clock.value += dt;
    this.spin *= Math.exp(-2.2 * dt);
    this.twist.value = (this.twist.value + this.spin * dt) * Math.exp(-0.7 * dt);
  }

  stir(localHit: Vector3, travel: Vector3): void {
    if (this.mode.value !== 2 || this.paused) return;
    const axis = new Vector3().crossVectors(localHit, travel);
    if (axis.lengthSq() < 1e-10) return;
    axis.normalize();
    let sign = 1;
    if (axis.dot(this.axis.value) < 0) { axis.negate(); sign = -1; }
    this.axis.value.lerp(axis, 0.45).normalize();
    this.centre.value.lerp(localHit.clone().multiplyScalar(0.55 / this.halfSize), 0.45);
    this.spin = Math.max(-14, Math.min(14, this.spin + sign * travel.length() * 18 / this.halfSize));
  }

  /** RGB prémultiplié et transmittance restante. Le pas est mesuré sur la corde réfractée. */
  sample(rayWorld: Node<'vec3'>): Node<'vec4'> {
    const dir = modelWorldMatrixInverse.mul(vec4(rayWorld, 0)).xyz.normalize().toVar();
    const origin = positionLocal.div(this.halfSize).toVar();
    // Intersection analytique de la sphère unité, y compris entre les sommets de sa triangulation.
    const b = dot(origin, dir);
    const chord = this.cubeChord ? this.cubeChord.div(this.halfSize) :
      b.negate().add(max(b.mul(b).add(1).sub(dot(origin, origin)), 0).sqrt());
    const steps = 32, ds = max(chord, 0).div(steps).toVar();
    const light = vec3(0).toVar(), through = float(1).toVar();
    const march = (field: (p: Node<'vec3'>) => { color: Node<'vec3'>; density: Node<'float'> }) => {
      Loop(steps, ({ i }) => {
        const p = origin.add(dir.mul(ds.mul(float(i).add(0.5)))).toVar();
        const edge = this.cubeChord ? max(max(p.x.abs(), p.y.abs()), p.z.abs()) : length(p);
        const envelope = smoothstep(0.78, 0.97, edge).oneMinus();
        const { color, density } = field(p);
        const transmit = exp(density.mul(this.density).mul(envelope).mul(ds).negate()).toVar();
        light.addAssign(color.mul(through).mul(transmit.oneMinus()));
        through.mulAssign(transmit);
      });
    };
    If(this.mode.lessThan(1.5), () => march(p => this.neon(p)))
      .ElseIf(this.mode.lessThan(2.5), () => march(p => this.mist(p)))
      .Else(() => march(p => this.aurora(p)));
    return vec4(light, through);
  }

  private neon(p: Node<'vec3'>) {
    const r = length(p).max(0.001).toVar(), t = this.clock.mul(0.62), pressure = this.pressure;
    const az = atan(p.z, p.x).toVar();
    const curl = sin(r.mul(8).sub(t).add(az.mul(2))).mul(0.26);
    const fan = sin(az.mul(3.5).add(curl).add(t.mul(0.19))).abs().mul(r);
    const height = p.y.sub(r.mul(sin(az.mul(3).add(t.mul(0.3))).mul(0.62).add(curl)));
    const filaments = exp(fan.mul(fan).mul(-180).sub(height.mul(height).mul(140))).toVar();
    // Trois anneaux dans des plans parallèles légèrement inclinés. Le tube garde
    // une section visible de profil et les vides restent transparents de face.
    const heightOnAxis = dot(p, vec3(0.22, 0.81, 0.54).normalize()).toVar();
    const radial = max(dot(p, p).sub(heightOnAxis.mul(heightOnAxis)), 0).sqrt();
    const spacing = sin(t).mul(0.025).add(0.32);
    const nearest = heightOnAxis.div(spacing).round().clamp(-1, 1).mul(spacing);
    const dh = heightOnAxis.sub(nearest), dr = radial.sub(nearest.abs().mul(-0.45).add(0.64));
    const tubes = exp(dr.mul(dr).add(dh.mul(dh)).mul(-460)).toVar();
    const rings = smoothstep(0.46, 0.84, pressure);
    const core = exp(r.mul(r).mul(-110));
    const density = mix(filaments.mul(4.5), tubes.mul(7), rings)
      .add(exp(r.mul(r).mul(-3)).mul(0.14)).add(core.mul(9));
    const bright = mix(filaments.mul(0.55), tubes.mul(0.78), rings).add(core).clamp();
    const color = mix(this.tint.mul(1.45), mix(this.tint, vec3(1), 0.18).mul(3.9), bright);
    return { density, color };
  }

  private mist(p: Node<'vec3'>) {
    const q = p.sub(this.centre).toVar(), axis = this.axis;
    const angle = this.twist.mul(exp(dot(q, q).mul(-1.75))).toVar();
    // Remonte localement la rotation imposée par le geste. Son élan persiste après le passage du doigt.
    const c = cos(angle), s = sin(angle);
    const v = this.centre.add(q.mul(c)).add(cross(axis, q).mul(s))
      .add(axis.mul(dot(axis, q)).mul(c.oneMinus())).toVar();
    const t = this.clock.mul(0.16);
    const flow = v.mul(2.4).add(sin(v.yzx.mul(2.7).add(t)).mul(0.85)).sub(vec3(0, t, 0)).toVar();
    const coarse = mx_noise_float(flow).toVar();
    const detail = mx_noise_float(flow.mul(2.8).add(coarse.mul(1.7))).toVar();
    const billow = coarse.add(detail.mul(0.34)).toVar();
    const veil = smoothstep(-0.28, 0.42, billow);
    const strand = exp(billow.sub(0.18).abs().mul(-14));
    const flecks = smoothstep(0.54, 0.78, mx_noise_float(flow.mul(13))).mul(smoothstep(-0.12, 0.24, coarse));
    const density = veil.mul(1.8).add(strand.mul(1.9)).add(flecks.mul(6));
    const color = mix(this.tint.mul(vec3(0.16, 0.07, 0.22)), this.tint, strand)
      .add(vec3(4.2, 1.55, 0.27).mul(flecks));
    return { density, color };
  }

  private aurora(p: Node<'vec3'>) {
    const t = this.clock.mul(0.27);
    // Une nappe plissée traverse le verre. Les stries suivent le pli en hauteur.
    const fold = sin(p.x.mul(4.5).add(t)).mul(0.34).add(sin(p.y.mul(2).sub(t)).mul(0.18));
    const sheet = exp(p.z.sub(fold).abs().mul(-15));
    const hem = sin(p.x.mul(3).sub(t)).mul(0.19).sub(0.42);
    const h = p.y.sub(hem);
    const ribs = sin(p.x.mul(38).add(p.y.mul(2)).add(t)).mul(0.5).add(0.5);
    const density = sheet.mul(smoothstep(-0.09, 0.04, h)).mul(exp(h.max(0).mul(-1.9)))
      .mul(ribs.mul(3).add(3));
    const color = mix(this.tint.mul(2.6), vec3(0.63, 0.12, 1.2), smoothstep(0.18, 0.92, h));
    return { density, color };
  }
}
