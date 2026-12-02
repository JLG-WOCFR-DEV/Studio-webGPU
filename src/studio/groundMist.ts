import {
  BackSide, BoxGeometry, Color, DataTexture, LinearFilter, Mesh, MeshBasicNodeMaterial, RedFormat, RepeatWrapping, Vector3,
  type Node, type PointLight,
} from 'three/webgpu';
import {
  Fn, If, Loop, cameraNear, cameraFar, cameraPosition, exp, float, max, min, mrt, perspectiveDepthToViewZ,
  positionView, positionWorld, screenUV, select, step, smoothstep, texture, uniform, vec2, vec3, vec4, viewportDepthTexture,
} from 'three/tsl';
import { AFTER_GLASS_LAYER } from '../glass/layers.js';
import { GLASS_DEPTH_OUTPUT } from '../glass/GlassMaterial.js';
import type { PrismBeam } from './prismBeam.js';
import { SOCLE_RADIUS } from './stage.js';

export const MAX_PLACED_LIGHTS = 4;

/** Bruit périodique à deux échelles, échantillonné dans le repère du plateau. */
function mistTexture(): DataTexture {
  const size = 96, data = new Uint8Array(size * size);
  let seed = 41;
  for (const cells of [6, 12]) {
    const grid = Float32Array.from({ length: cells * cells }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 4294967296;
    });
    const sample = (x: number, y: number) => grid[(y % cells) * cells + x % cells]!;
    const fade = (t: number) => t * t * (3 - 2 * t);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const u = x * cells / size, v = y * cells / size, i = Math.floor(u), j = Math.floor(v);
      const a = fade(u-i), b = fade(v-j);
      const lo = sample(i,j)*(1-a) + sample(i+1,j)*a, hi = sample(i,j+1)*(1-a) + sample(i+1,j+1)*a;
      const k = y*size+x;
      data[k] = data[k]! + Math.round((lo*(1-b) + hi*b) * (cells === 6 ? 174 : 80));
    }
  }
  const map = new DataTexture(data, size, size, RedFormat);
  map.wrapS = map.wrapT = RepeatWrapping;
  map.minFilter = map.magFilter = LinearFilter;
  map.needsUpdate = true;
  return map;
}

export class GroundMist {
  readonly laserOn = uniform(false);
  readonly density = uniform(0.35);
  readonly height = uniform(0.10);
  readonly time = uniform(0);
  readonly tint = uniform(new Color('#c6d9e3'));
  readonly ambient = uniform(0.7);
  private readonly lamps = Array.from({length: MAX_PLACED_LIGHTS}, () => ({
    position: uniform(new Vector3()), flux: uniform(new Color(0,0,0)),
  }));
  readonly mesh: Mesh;

  constructor(floor: number, prism?: PrismBeam) {
    const map = mistTexture();
    const m = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false, depthTest: false, side: BackSide });
    m.userData.realtimeOnly = true;
    const radius = SOCLE_RADIUS, steps = 14;
    m.colorNode = Fn(() => {
      const ro = cameraPosition;
      const dir = positionWorld.sub(ro).normalize().toVar();
      // Intervalle entre les deux faces de la boîte, même lorsque la caméra entre dans la nappe.
      const inv = step(vec3(0), dir).mul(2).sub(1).div(max(dir.abs(), vec3(0.00001)));
      const a = vec3(-radius, floor, -radius).sub(ro).mul(inv);
      const b = vec3(radius, float(floor).add(this.height), radius).sub(ro).mul(inv);
      const lo = min(a,b), hi = max(a,b);
      const start = max(0, max(lo.x, max(lo.y,lo.z))).toVar();
      const depth = perspectiveDepthToViewZ(viewportDepthTexture(screenUV).x, cameraNear, cameraFar);
      const end = min(min(hi.x,min(hi.y,hi.z)), depth.div(min(positionView.normalize().z,-0.0001)));
      const ds = max(0, end.sub(start)).div(steps).toVar();
      const trans = float(1).toVar(), scatter = vec3(0).toVar();
      const drift = this.time.mul(vec2(0.019,-0.011));
      const extinctionAt = (p: Node<'vec3'>) => {
        const uv = p.xz.mul(0.62).add(drift);
        const n = texture(map, uv).level(float(0)).r.mul(0.72)
          .add(texture(map, p.xz.mul(1.37).sub(drift).add(p.y.mul(0.8))).level(float(0)).r.mul(0.28));
        const top = n.mul(0.78).add(0.22);
        const h = p.y.sub(floor).div(this.height);
        const profile = float(1).sub(smoothstep(top.mul(0.15), top, h));
        const edge = float(1).sub(smoothstep(radius*0.76, radius, p.xz.length()));
        return profile.mul(edge).mul(n.mul(n)).mul(this.density).mul(10);
      };
      // Intersection du rayon de vue avec chaque tube fini. Un laser plus fin qu’un pas de marche
      // reste visible : on intègre uniquement la portion du pas effectivement éclairée.
      const radiusSq = prism?.waist.mul(1.8).pow(2);
      const tubes = prism?.laserSegments.map(segment => {
        const offset = ro.sub(segment.origin);
        const along = dir.dot(segment.axis).toVar();
        const axial = offset.dot(segment.axis).toVar();
        const perp = dir.sub(segment.axis.mul(along)).toVar();
        const base = offset.sub(segment.axis.mul(axial)).toVar();
        const slopeSq = perp.dot(perp).toVar();
        const safeSlope = max(slopeSq, 1e-10);
        const center = base.dot(perp).negate().div(safeSlope);
        const closest = base.add(perp.mul(center));
        const clearance = radiusSq!.sub(closest.dot(closest));
        const half = max(clearance, 0).div(safeSlope).sqrt();
        const parallel = slopeSq.lessThan(1e-10);
        const nearSide = select(parallel, start, center.sub(half));
        const farSide = select(parallel, end, center.add(half));
        const safeAlong = select(along.abs().lessThan(1e-6), float(1), along);
        const cap0 = axial.negate().div(safeAlong), cap1 = segment.length.sub(axial).div(safeAlong);
        const crosswise = along.abs().lessThan(1e-6);
        const near = max(nearSide, select(crosswise, start, min(cap0, cap1))).toVar();
        const far = min(farSide, select(crosswise, end, max(cap0, cap1)));
        const hits = clearance.greaterThan(0).and(segment.length.greaterThan(0))
          .and(crosswise.not().or(axial.greaterThanEqual(0).and(axial.lessThanEqual(segment.length))));
        return { near, far: select(hits, far, near).toVar(), base, perp, slopeSq, flux: segment.flux };
      });
      Loop(steps, ({ i }) => {
        const stepStart = start.add(float(i).mul(ds)).toVar();
        const p = ro.add(dir.mul(stepStart.add(ds.mul(0.5)))).toVar();
        const extinction = extinctionAt(p);
        const alpha = float(1).sub(exp(ds.mul(extinction).negate())).toVar();
        const lit = vec3(this.ambient).toVar();
        for (const lamp of this.lamps) {
          const delta = lamp.position.sub(p);
          lit.addAssign(lamp.flux.div(delta.dot(delta).add(0.045)));
        }
        scatter.addAssign(trans.mul(alpha).mul(lit));
        if (prism && tubes && radiusSq) {
          If(this.laserOn.and(prism.power.greaterThan(0)), () => {
            for (const tube of tubes) {
              const enter = max(stepStart, tube.near), leave = min(stepStart.add(ds), tube.far);
              If(leave.greaterThan(enter), () => {
                const span = leave.sub(enter), mid = enter.add(leave).mul(0.5);
                const radial = tube.base.add(tube.perp.mul(mid));
                // Moyenne exacte du profil parabolique sur le tronçon traversé.
                const meanSq = radial.dot(radial).add(tube.slopeSq.mul(span.mul(span)).div(12));
                const profile = max(0, float(1).sub(meanSq.div(radiusSq)));
                const localDensity = extinctionAt(ro.add(dir.mul(mid)));
                const weight = trans.mul(localDensity).mul(span).mul(profile).mul(prism.power).mul(0.35).div(prism.waist);
                scatter.addAssign(tube.flux.mul(weight));
              });
            }
          });
        }
        trans.mulAssign(float(1).sub(alpha));
      });
      const alpha = float(1).sub(trans);
      return vec4(scatter.mul(this.tint).div(max(alpha, 0.0001)), alpha);
    })();
    m.mrtNode = mrt({ normal: vec4(0), velocity: vec4(0), metalrough: vec4(0), sss: vec4(0), [GLASS_DEPTH_OUTPUT]: vec4(0) });
    this.mesh = new Mesh(new BoxGeometry(radius*2, 1, radius*2), m);
    this.mesh.name = 'Brume au sol';
    this.mesh.layers.set(AFTER_GLASS_LAYER);
    this.mesh.userData.realtimeOnly = this.mesh.userData.noSdfGI = true;
    this.mesh.renderOrder = 5;
    this.setHeight(floor, this.height.value);
  }

  setHeight(floor: number, height: number): void {
    this.height.value = height;
    this.mesh.scale.y = height;
    this.mesh.position.y = floor + height/2;
  }

  setLights(lights: PointLight[]): void {
    this.lamps.forEach((lamp, i) => {
      const light = lights[i];
      if (!light) { lamp.flux.value.setRGB(0,0,0); return; }
      lamp.position.value.copy(light.position);
      lamp.flux.value.copy(light.color).multiplyScalar(light.intensity * 0.14);
    });
  }
}

