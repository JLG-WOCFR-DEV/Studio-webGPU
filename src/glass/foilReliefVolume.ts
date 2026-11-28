import type { Node, Texture } from 'three/webgpu';
import {
  Break, Fn, If, Loop, abs, clamp, cos, dot, exp2, float, length, max, min, mix, normalize,
  floor, fract, pow, select, smoothstep, sqrt, texture, vec2, vec3, vec4,
} from 'three/tsl';

type Scalar = Node<'float'>;
type UV = Node<'vec2'>;
type Direction = Node<'vec3'>;

/** Hot-stamped artwork. maskAt samples the current artwork's coverage, including its finish mask.
 * The two physical gradients also plug into the material normal, so scene lighting follows the die.
 * sizeM is the physical size of one UV interval. Negative height produces a recessed stamp. */
export function buildFoilEmbossRelief(
  uv: UV, maskAt: (at: UV) => Scalar,
  uvStep: UV, sizeM: UV, heightMM: Scalar = float(0.24),
) {
  const halfStepM = max(uvStep.mul(sizeM), vec2(0.00001));
  const dx = vec2(uvStep.x, 0), dy = vec2(0, uvStep.y);
  const heightM = heightMM.mul(0.001);
  const slopeU = maskAt(uv.add(dx)).sub(maskAt(uv.sub(dx))).mul(heightM).div(halfStepM.x.mul(2)).toVar();
  const slopeV = maskAt(uv.add(dy)).sub(maskAt(uv.sub(dy))).mul(heightM).div(halfStepM.y.mul(2)).toVar();
  const normal = normalize(vec3(slopeU.negate(), slopeV.negate(), 1)).toVar();
  return { slopeU, slopeV, normal };
}

// A ringed planet, recorded at a depth of 0.38 times the patch's shorter side.
// Its ring is a rounded annulus. Both distances and their surface normals are analytic.
const PLANET_RADIUS = 0.215;
const RING_INNER = 0.286;
const RING_OUTER = 0.402;
const RING_BEVEL = 0.010;
const BOUND_RADIUS = RING_OUTER + RING_BEVEL;

function planetField(p: Direction, axis: Direction) {
  const axial = dot(p, axis).toVar();
  const planar = p.sub(axis.mul(axial)).toVar();
  const radius = length(planar).toVar();
  const radialDelta = radius.sub(clamp(radius, RING_INNER, RING_OUTER)).toVar();
  const ring = length(vec2(radialDelta, axial)).sub(RING_BEVEL).toVar();
  const planet = length(p).sub(PLANET_RADIUS).toVar();
  return { distance: min(ring, planet), ring, planet, axial, planar, radius, radialDelta };
}

/** Fold a four-pointed outline into one octant; distance to its single boundary segment. */
function compassOutline(xy: UV, tip: number, notch: number) {
  const q = abs(xy);
  const folded = vec2(max(q.x, q.y), min(q.x, q.y)).sub(vec2(tip, 0));
  const edge = vec2(notch - tip, notch);
  const projection = clamp(dot(folded, edge).div((notch - tip) ** 2 + notch ** 2), 0, 1);
  const offset = folded.sub(edge.mul(projection));
  const inside = folded.y.mul(notch - tip).sub(folded.x.mul(notch)).greaterThan(0);
  return select(inside, length(offset).negate(), length(offset));
}

// Eight faceted compass points float in front of a separate metal hoop. The folded outline is
// an exact planar distance; intersecting the bevels gives a conservative step in 3D.
const compassField = Fn(([p]: [Direction]) => {
  const diagonal = vec2(p.x.add(p.y), p.y.sub(p.x)).mul(Math.SQRT1_2);
  const outline = min(compassOutline(p.xy, 0.40, 0.069), compassOutline(diagonal, 0.267, 0.047)).toVar();
  const bevel = outline.add(abs(p.z).sub(0.006).mul(0.82)).div(Math.hypot(1, 0.82));
  const star = max(outline, bevel);
  const hoop = length(vec2(length(p.xy).sub(0.302), p.z.add(0.095))).sub(0.015);
  return vec2(min(star, hoop), select(star.lessThan(hoop), 3, 4));
}).setLayout({ name: 'glassCompassVolumeSDF', type: 'vec2', inputs: [{ name: 'p', type: 'vec3' }] });

/** A first intersection through the local print window. aspect is physical width / height.
 * Variant 0/1 records a planet; 2/3 a compass rose. Even variants have two-axis parallax.
 * Odd variants are Benton rainbow holograms, with horizontal parallax and a vertical colour sweep. */
export function traceVolumeHologram(
  uv: UV, viewTS: Direction, weight: Scalar, aspect: Scalar = float(1), variant: Scalar = float(0),
) {
  const axis = normalize(vec3(-0.29, 0.82, 0.49)).toVar();
  const rainbow = variant.mod(2).greaterThan(0.5).toVar();
  const compass = variant.greaterThan(1.5).toVar();
  // Snell refraction at the recording film (n ≈ 1.49), z positive toward the viewer.
  const rayXY = vec2(viewTS.x, select(rainbow, 0, viewTS.y)).mul(-1 / 1.49);
  const ray = vec3(rayXY, sqrt(max(float(1).sub(dot(rayXY, rayXY)), 0.001)).negate()).toVar();
  const sample = Fn(() => {
    const result = vec4(0).toVar();
    If(weight.greaterThan(0), () => {
      const safeAspect = max(aspect, 0.0001);
      const scale = vec2(max(safeAspect, 1), max(float(1).div(safeAspect), 1));
      const origin = vec3(uv.sub(0.5).mul(scale), 0.38).toVar();
      const b = dot(origin, ray).toVar();
      const discriminant = b.mul(b).sub(dot(origin, origin)).add(BOUND_RADIUS ** 2).toVar();
      If(discriminant.greaterThan(0), () => {
        const span = sqrt(discriminant).toVar();
        const far = b.negate().add(span).toVar();
        const march = (field: (p: Direction) => UV) => {
          const travel = max(b.negate().sub(span), 0).toVar();
          Loop(32, () => {
            If(travel.greaterThan(far), () => { Break(); });
            const p = origin.add(ray.mul(travel)).toVar();
            const sample = field(p).toVar();
            If(sample.x.lessThan(0.0012), () => {
              result.assign(vec4(p, sample.y));
              Break();
            });
            travel.addAssign(sample.x);
          });
        };
        If(compass, () => { march(p => compassField(p)); }).Else(() => {
          march(p => {
            const s = planetField(p, axis);
            return vec2(s.distance, select(s.ring.lessThan(s.planet), 2, 1));
          });
        });
      });
    });
    return result;
  })().toVar();
  const p = sample.xyz;
  const isRing = sample.w.equal(2).toVar();
  const surface = Fn(() => {
    const optical = vec4(0).toVar();
    If(sample.w.greaterThan(2), () => {
      // Tetrahedral differences capture the blade facets and the hoop's rounded edge.
      const gradient = vec3(0).toVar();
      for (const [x, y, z] of [[1,-1,-1],[-1,-1,1],[-1,1,-1],[1,1,1]] as const) {
        const e = vec3(x, y, z);
        gradient.addAssign(e.mul(compassField(p.add(e.mul(0.001))).x));
      }
      optical.assign(vec4(gradient.div(max(length(gradient), 0.000001)), select(sample.w.equal(4), 0.76, 1)));
    }).ElseIf(sample.w.greaterThan(0), () => {
      const s = planetField(p, axis);
      const ringNormal = s.planar.mul(s.radialDelta.div(max(s.radius, 0.0001))).add(axis.mul(s.axial));
      const gradient = select(isRing, ringNormal, p);
      const band = select(isRing, cos(s.radius.mul(215)).mul(0.12).add(0.86),
        cos(s.axial.mul(84)).mul(0.12).add(0.82));
      optical.assign(vec4(gradient.div(max(length(gradient), 0.0001)), band));
    });
    return optical;
  })().toVar();
  return { position: p, normal: surface.xyz, band: surface.w, isRing, hit: float(sample.w.greaterThan(0)), ray, rainbow };
}

/** Sample the imported recording in local XYZ. Each 64² tile is a Z slice.
 * The half-texel clamp keeps linear filtering inside each tile, including at the bounds. */
export function traceImportedHologram(uv: UV, viewTS: Direction, weight: Scalar, variant: Scalar, atlas: Texture) {
  const rainbow = variant.mod(2).greaterThan(.5).toVar();
  const rayXY = vec2(viewTS.x, select(rainbow, 0, viewTS.y)).mul(-1 / 1.49);
  const ray = vec3(rayXY, sqrt(max(float(1).sub(dot(rayXY, rayXY)), .001)).negate()).toVar();
  const map = texture(atlas);
  const field = Fn(([p]: [Direction]) => {
    const grid = clamp(p.add(.5).mul(64).sub(.5), 0, 63).toVar();
    const z = floor(grid.z);
    const slice = (layer: Scalar) => {
      const tile = vec2(layer.mod(8), floor(layer.div(8)));
      return map.sample(tile.mul(64).add(grid.xy).add(.5).div(512)).level(float(0)).r;
    };
    return mix(slice(z), slice(min(z.add(1), 63)), fract(grid.z)).sub(128 / 255);
  });
  const origin = vec3(uv.sub(.5), .5).toVar();
  const sample = Fn(() => {
    const result = vec4(0).toVar();
    If(weight.greaterThan(0), () => {
      const travel = float(0).toVar(), far = float(-1).div(ray.z);
      Loop(96, () => {
        If(travel.greaterThan(far), () => { Break(); });
        const p = origin.add(ray.mul(travel)).toVar();
        const d = field(p).toVar();
        If(d.lessThan(.006), () => { result.assign(vec4(p, 1)); Break(); });
        travel.addAssign(max(.002, d.mul(.8)));
      });
    });
    return result;
  })().toVar();
  const normal = Fn(() => {
    const n = vec3(0).toVar();
    If(sample.w.greaterThan(0), () => {
      const p = sample.xyz, h = 1 / 64;
      const difference = (axis: Direction) => field(p.add(axis)).sub(field(p.sub(axis)));
      const g = vec3(difference(vec3(h, 0, 0)), difference(vec3(0, h, 0)), difference(vec3(0, 0, h))).toVar();
      n.assign(g.div(max(length(g), .000001)));
    });
    return n;
  })().toVar();
  return { position: sample.xyz, normal, band: float(1), isRing: float(0).greaterThan(1), hit: sample.w, ray, rainbow };
}

/** Replay of a single scene light; all lights share the same first intersection and normal. */
interface VolumeHit {
  position: Direction; normal: Direction; band: Scalar; hit: Scalar; ray: Direction;
  isRing: Node<'bool'>; rainbow: Node<'bool'>;
}
export function shadeVolumeHologram(trace: VolumeHit, viewTS: Direction, lightTS: Direction) {
  const { position, isRing, hit, normal, ray, band } = trace;
  const illumination = max(dot(normal, lightTS), 0).toVar();
  // The globe casts its shadow onto the far ring. Closest point on the light ray.
  const shadowDistance = length(position.add(lightTS.mul(max(dot(position, lightTS).negate(), 0))));
  const visibility = select(isRing, smoothstep(PLANET_RADIUS - 0.012, PLANET_RADIUS + 0.012, shadowDistance), 1);
  const diffuse = illumination.mul(visibility).toVar();
  const replay = clamp(viewTS.z.add(lightTS.z).mul(0.5), 0, 1);
  const reflectionTint = mix(vec3(0.09, 0.42, 0.96), vec3(0.17, 0.96, 0.42), replay.mul(replay));
  const wavelength = viewTS.y.add(lightTS.y.mul(0.45)).mul(225).add(545);
  const bands = vec3(wavelength).sub(vec3(615, 535, 453)).div(vec3(70, 55, 57));
  const tint = select(trace.rainbow, exp2(bands.mul(bands).negate()), reflectionTint);
  const brightness = diffuse.mul(0.82).add(0.17).mul(band);
  const halfDirection = lightTS.sub(ray);
  const spec = pow(max(dot(normal, halfDirection.div(max(length(halfDirection), 0.0001))), 0), 36);
  const replayGain = smoothstep(-0.12, 0.55, lightTS.z).mul(hit).toVar();
  return { color: tint.mul(brightness).mul(replayGain), sparkle: spec.mul(diffuse).mul(replayGain).mul(0.18) };
}
