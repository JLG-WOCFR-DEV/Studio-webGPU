// Shared by the Studio path tracers. See foilOptics.ts, foilSpectrum.ts,
// and foilReliefVolume.ts for the corresponding raster implementation.
// Surface preparation. The renderer supplies glassFoilAtlasRed(index, logicalUV).
fn glassFoilSlice(index: i32, xy: vec2f, z: i32) -> f32 {
  let tile = vec2f(vec2i(z % 8, z / 8)) * 64.0;
  let uv = (tile + floor(xy) + 0.5) / 512.0;
  let delta = min(vec2f(1.0), 63.0 - floor(xy)) / 512.0;
  let f = fract(xy);
  let a = mix(glassFoilAtlasRed(index, uv), glassFoilAtlasRed(index, uv + vec2f(delta.x, 0.0)), f.x);
  let b = mix(glassFoilAtlasRed(index, uv + vec2f(0.0, delta.y)), glassFoilAtlasRed(index, uv + delta), f.x);
  return mix(a, b, f.y);
}

fn glassFoilDistance(index: i32, p: vec3f) -> f32 {
  let grid = clamp((p + 0.5) * 64.0 - 0.5, vec3f(0.0), vec3f(63.0));
  let z = i32(grid.z);
  return mix(glassFoilSlice(index, grid.xy, z), glassFoilSlice(index, grid.xy, min(z + 1, 63)), fract(grid.z)) - 128.0 / 255.0;
}

// Cache the first surface normal for all lighting proposals at this hit.
fn glassFoilImportedNormal(index: i32, params: vec3f, patchUV: vec2f, view: vec3f) -> vec3f {
  let angle = params.y * (255.0 * 6.283185307179586 / 256.0);
  let u = vec2f(cos(angle), sin(angle));
  let v = vec2f(-u.y, u.x);
  let scale = exp2((params.z * 255.0 - 128.0) / 63.0);
  let origin = vec3f(vec2f(dot(patchUV, u), dot(patchUV, v)) / scale, 0.5);
  let rainbow = (u32(round(params.r * 255.0)) & 1u) != 0u;
  let rayXY = -vec2f(dot(view.xy, u), select(dot(view.xy, v), 0.0, rainbow)) / 1.49;
  let ray = vec3f(rayXY, -sqrt(max(1.0 - dot(rayXY, rayXY), 0.001)));
  var travel = 0.0;
  var far = -1.0 / ray.z;
  for (var axis = 0u; axis < 2u; axis++) {
    if (abs(ray[axis]) < 1e-7) {
      if (abs(origin[axis]) > 0.5) { return vec3f(0.0); }
    } else {
      let a = (-0.5 - origin[axis]) / ray[axis];
      let b = (0.5 - origin[axis]) / ray[axis];
      travel = max(travel, min(a, b));
      far = min(far, max(a, b));
    }
  }
  for (var step = 0u; step < 96u && travel <= far; step++) {
    let p = origin + ray * travel;
    let d = glassFoilDistance(index, p);
    if (d < 0.006) {
      let e = vec3f(1.0 / 64.0, 0.0, 0.0);
      let gradient = vec3f(glassFoilDistance(index, p + e) - glassFoilDistance(index, p - e),
        glassFoilDistance(index, p + e.yxy) - glassFoilDistance(index, p - e.yxy),
        glassFoilDistance(index, p + e.yyx) - glassFoilDistance(index, p - e.yyx));
      return select(-ray, gradient / max(length(gradient), 1e-7), length(gradient) > 1e-7);
    }
    travel += max(0.002, d * 0.8);
  }
  return vec3f(0.0);
}

// BSDF evaluation
const glassFoilPi = 3.141592653589793;
const glassFoilTau = 6.283185307179586;

fn glassFoilGaussian(x: f32) -> f32 {
  return exp(-0.5 * x * x);
}

fn glassFoilAxis(angle: f32) -> vec2f {
  return vec2f(cos(angle), sin(angle));
}

fn glassFoilPerp(v: vec2f) -> vec2f {
  return vec2f(-v.y, v.x);
}

fn glassFoilRandomCell(id: vec2f, seed: f32) -> f32 {
  let a = fract((id + seed) * vec2f(0.1031, 0.11369));
  let b = a + dot(a, a.yx + 19.19);
  return fract(b.x * b.y);
}

// Integral of Wyman, Sloan & Shirley's piecewise Gaussian CIE 1931 fit.
// The error function uses the Abramowitz & Stegun 7.1.26 approximation.
fn glassFoilGaussianIntegral(edge: f32, center: f32, left: f32, right: f32) -> f32 {
  let delta = edge - center;
  let width = select(right, left, delta < 0.0);
  let x = delta * width;
  let t = 1.0 / (1.0 + 0.231641888392889 * abs(x));
  let polynomial = (((((1.061405429 * t - 1.453152027) * t)
    + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t;
  return sign(delta) * (1.0 - polynomial * glassFoilGaussian(x)) * 1.2533141373155 / width;
}

fn glassFoilBand(low: f32, high: f32, center: f32, left: f32, right: f32) -> f32 {
  return glassFoilGaussianIntegral(high, center, left, right)
    - glassFoilGaussianIntegral(low, center, left, right);
}

fn glassFoilSpectrum(wavelength: f32, blur: f32) -> vec3f {
  // Match the raster's box bandwidth for the 12 nm intrinsic RMS linewidth.
  let halfBand = sqrt(3.0 * (blur * blur + 144.0));
  let low = max(wavelength - halfBand, 360.0);
  let high = min(wavelength + halfBand, 830.0);
  if (low >= high) { return vec3f(0.0); }
  let x = 0.362 * glassFoilBand(low, high, 442.0, 0.0624, 0.0374)
    + 1.056 * glassFoilBand(low, high, 599.8, 0.0264, 0.0323)
    - 0.065 * glassFoilBand(low, high, 501.1, 0.049, 0.0382);
  let y = 0.821 * glassFoilBand(low, high, 568.8, 0.0213, 0.0247)
    + 0.286 * glassFoilBand(low, high, 530.9, 0.0613, 0.0322);
  let z = 1.217 * glassFoilBand(low, high, 437.0, 0.0845, 0.0278)
    + 0.681 * glassFoilBand(low, high, 459.0, 0.0385, 0.0725);
  // Normalize against illuminant E over the same 360–830 nm range as the LUT.
  let xyz = vec3f(x, y, z) / vec3f(106.71448, 106.94618, 106.85543) * (50.0 / halfBand);
  let rgb = vec3f(
    dot(xyz, vec3f(3.14666, -1.66646, -0.48020)),
    dot(xyz, vec3f(-0.99552, 1.95576, 0.03976)),
    dot(xyz, vec3f(0.06359, -0.21456, 1.15097))
  );
  let lowest = min(min(rgb.r, rgb.g), rgb.b);
  let luminance = max(dot(rgb, vec3f(0.2126, 0.7152, 0.0722)), 0.0);
  let chroma = clamp(luminance / max(luminance - min(lowest, 0.0), 1e-8), 0.0, 1.0);
  return max(mix(vec3f(luminance), rgb, chroma), vec3f(0.0));
}

// Physical settings of a card foil (foilBudget.ts, same fields, bounds and formulas). Labels leave `on` false.
struct GlassFoilBudget {
  on: bool,
  a: vec4f, // phase at 550 nm, fan, roughness, pitch (nm)
  dye: vec4f, // mode, edge (nm), width (nm), floor
  c: vec4f, // coverage, feature (mm), pitch spread, groove spread
  d: vec4f, // centre, tilt, pitch set x
  e: vec4f, // pitch set y, swirl, handedness, bands
  f: vec4f, // contrast, shape, seed
}

fn glassFoilUnpack(on: bool, w0: vec4u, w1: vec4u, w2: vec4u) -> GlassFoilBudget {
  var b: GlassFoilBudget;
  b.on = on;
  if (!on) { return b; }
  b.a = mix(vec4f(0.0, 0.0, 0.0, 200.0), vec4f(4.0, 1.0, 0.2, 2500.0), vec4f(unpack2x16unorm(w0.x), unpack2x16unorm(w0.y)));
  b.dye = mix(vec4f(0.0, 400.0, 0.0, 0.0), vec4f(2.0, 700.0, 200.0, 1.0), vec4f(unpack2x16unorm(w0.z), unpack2x16unorm(w0.w)));
  b.c = mix(vec4f(0.0), vec4f(2.0, 10.0, 0.1, 0.5), vec4f(unpack2x16unorm(w1.x), unpack2x16unorm(w1.y)));
  b.d = mix(vec4f(-0.5, -0.5, 0.0, 0.0), vec4f(1.5, 1.5, 1.0, 4.0), vec4f(unpack2x16unorm(w1.z), unpack2x16unorm(w1.w)));
  b.e = mix(vec4f(0.0, 0.0, -1.0, 0.0), vec4f(4.0, 80.0, 1.0, 100.0), vec4f(unpack2x16unorm(w2.x), unpack2x16unorm(w2.y)));
  b.f = mix(vec4f(0.0), vec4f(1.0, 2.0, 1500.0, 1500.0), vec4f(unpack2x16unorm(w2.z), unpack2x16unorm(w2.w)));
  return b;
}

// Abramowitz & Stegun 9.4.1, 9.4.3.
fn glassFoilJ0(x: f32) -> f32 {
  let y = x * x / 9.0;
  let t = 3.0 / max(x, 3.0);
  let low = 1.0 + y * (-2.2499997 + y * (1.2656208 + y * (-0.3163866 + y * (0.0444479 + y * (-0.0039444 + y * 0.00021)))));
  let amp = 0.79788456 + t * (-0.00000077 + t * (-0.0055274 + t * (-0.00009512 + t * (0.00137237 + t * (-0.00072805 + t * 0.00013558)))));
  let phase = -0.78539816 + t * (-0.04166397 + t * (-0.00003954 + t * (0.00262573 + t * (-0.00054125 + t * (-0.00029333 + t * 0.00013558)))));
  return select(amp * cos(x + phase) / sqrt(max(x, 3.0)), low, x < 3.0);
}

// Abramowitz & Stegun 9.4.4, 9.4.6.
fn glassFoilJ1(x: f32) -> f32 {
  let y = x * x / 9.0;
  let t = 3.0 / max(x, 3.0);
  let low = x * (0.5 + y * (-0.56249985 + y * (0.21093573 + y * (-0.03954289 + y * (0.00443319 + y * (-0.00031761 + y * 0.00001109))))));
  let amp = 0.79788456 + t * (0.00000156 + t * (0.01659667 + t * (0.00017105 + t * (-0.00249511 + t * (0.00113653 + t * -0.00020033)))));
  let phase = -2.35619449 + t * (0.12499612 + t * (0.0000565 + t * (-0.00637879 + t * (0.00074348 + t * (0.00079824 + t * -0.00029166)))));
  return select(amp * cos(x + phase) / sqrt(max(x, 3.0)), low, x < 3.0);
}

// Order efficiency and lacquer dye at a wavelength, relative to the reference foil (1 for labels).
fn glassFoilGain(b: GlassFoilBudget, order: u32, nm: f32) -> f32 {
  if (!b.on) { return select(0.28, 1.0, order == 1u); }
  let x = b.a.x * 550.0 / max(nm, 300.0);
  var j = glassFoilJ1(x);
  if (order == 2u) { j = select(2.0 * j / max(x, 0.05) - glassFoilJ0(x), x * x * 0.125, x < 0.05); }
  return j * j * 6.56545756 * glassFoilDye(b, nm);
}

fn glassFoilDye(b: GlassFoilBudget, nm: f32) -> f32 {
  if (!b.on || b.dye.x < 0.5) { return 1.0; }
  let pass_ = 1.0 / (1.0 + exp(-4.0 * (nm - b.dye.y) / max(b.dye.z, 1.0)));
  return b.dye.w + (1.0 - b.dye.w) * select(1.0 - pass_, pass_, b.dye.x < 1.5);
}

fn glassFoilMirror(b: GlassFoilBudget, nm: f32) -> f32 {
  if (!b.on) { return 1.0; }
  let j = glassFoilJ0(b.a.x * 550.0 / nm);
  return j * j * 1.47021793 * glassFoilDye(b, nm);
}

struct GlassFoilElement {
  angleOffset: f32,
  relativePitch: f32,
  fan: f32,
  area: f32,
  tilt: vec2f,
  mirror: f32,
  unresolved: f32,
}

fn glassFoilElement(finish: u32, variant: u32, p: vec2f, angle: f32, b: GlassFoilBudget) -> GlassFoilElement {
  let seed = b.f.zw;
  if (finish == 5u) {
    if (variant == 0u) {
      return GlassFoilElement(0.0, 1.0, select(0.15, b.a.y, b.on), select(1.0, b.c.x, b.on), vec2f(0.0), 0.32, 0.0);
    }
    let radius = length(p);
    let radial = select(vec2f(1.0, 0.0), p, radius > 1e-7);
    let azimuth = atan2(radial.y, radial.x) + select(0.0, glassFoilPi * 0.5, variant >= 2u);
    let unresolved = 1.0 - smoothstep(1e-7, 1e-5, radius);
    return GlassFoilElement(azimuth - angle, 1.0, select(0.15, b.a.y, b.on), select(1.0, b.c.x, b.on), vec2f(0.0), 0.32, unresolved);
  }
  if (finish == 10u) {
    let hand = select(1.0, b.e.z, b.on);
    let radius = max(length(p), 0.001);
    let theta = atan2(p.y * hand, p.x + 1e-8);
    let swirl = select(1.25, max(b.e.y, 0.001), b.on);
    let chirp = swirl / radius;
    let phase = select(4.0, b.e.w / 6.0, b.on) * (theta + radius / swirl);
    let contrast = select(0.20, b.f.x, b.on);
    return GlassFoilElement((theta + atan(chirp)) * hand, inverseSqrt(1.0 + chirp * chirp),
      select(0.19, b.a.y, b.on), 1.0 - contrast + contrast * cos(phase), vec2f(0.0), 0.42, 0.0);
  }
  if (finish == 9u) {
    let skew = vec2f(p.x + p.y * 0.42, p.y * 0.88);
    let grid = skew + vec2f(glassFoilRandomCell(vec2f(floor(skew.y), 0.0) + seed, 4.0), 0.0);
    let cell = floor(grid);
    let local = fract(grid);
    let diagonal = select(local.x, 1.0 - local.x, glassFoilRandomCell(cell + seed, 6.0) > 0.5);
    let shard = cell * 2.0 + vec2f(select(0.0, 1.0, local.y > diagonal), 0.0);
    let tilt = glassFoilAxis(glassFoilRandomCell(shard + seed, 19.0) * glassFoilTau) * select(0.13, b.d.z, b.on);
    let pick = glassFoilRandomCell(shard + seed, 31.0);
    let die = select(select(b.e.x, b.d.w, pick < 2.0 / 3.0), 1.0, pick < 1.0 / 3.0);
    let border = min(local, 1.0 - local);
    let edge = min(min(border.x, border.y), abs(local.y - diagonal) * 0.70710678118655);
    return GlassFoilElement(glassFoilRandomCell(shard + seed, 9.0) * glassFoilPi,
      select(pick * 0.30 + 0.85, die, b.on), select(0.19, b.a.y, b.on), select(1.0, b.c.x, b.on), tilt, 0.55,
      1.0 - smoothstep(0.0, 1e-5, edge));
  }
  let nebula = finish == 7u;
  let lattice = p + select(vec2f(0.0), vec2f(glassFoilRandomCell(vec2f(floor(p.y), 0.0) + seed, 61.0), 0.0), b.on);
  let cell = floor(lattice) + seed;
  let center = (vec2f(glassFoilRandomCell(cell, 13.0), glassFoilRandomCell(cell, 23.0)) - 0.5) * 0.24;
  let local = fract(lattice) - 0.5 - center;
  let random = glassFoilRandomCell(cell, 7.0);
  let turn = glassFoilRandomCell(cell, 17.0) * glassFoilTau;
  let oriented = glassFoilAxis(turn);
  let flake = abs(vec2f(dot(local, oriented), dot(local, glassFoilPerp(oriented))));
  let hexagon = max(flake.x, flake.x * 0.5 + flake.y * 0.8660254);
  let outline = select(select(length(flake), max(flake.x, flake.y), b.f.y < 1.5), hexagon, !b.on || b.f.y < 0.5);
  let distance = select(length(flake), outline, nebula);
  let radius = min(select(random * 0.09 + 0.14, random * 0.11 + 0.23, nebula) * select(1.0, b.c.x, b.on), 0.49);
  let coverage = 1.0 - smoothstep(radius - 0.001, radius + 0.001, distance);
  return GlassFoilElement(select((random - 0.5) * 0.42, turn, nebula),
    select(1.0, select(random * 0.38 + 0.84, mix(1.0, b.d.w, random), b.on), nebula), select(select(0.12, b.a.y, b.on), 0.28, nebula), coverage,
    oriented * select(select(0.10, 0.24, nebula), b.d.z, b.on), coverage * select(2.1, 1.15, nebula), 0.0);
}

const glassFoilPlanetRadius = 0.215;
const glassFoilPlanetAxis = vec3f(-0.2904942607, 0.8213975648, 0.4908351302);

struct GlassFoilPlanetField {
  planet: f32,
  ring: f32,
  axial: f32,
  planar: vec3f,
  radius: f32,
  radialDelta: f32,
}

fn glassFoilPlanet(p: vec3f) -> GlassFoilPlanetField {
  let axial = dot(p, glassFoilPlanetAxis);
  let planar = p - glassFoilPlanetAxis * axial;
  let radius = length(planar);
  let radialDelta = radius - clamp(radius, 0.286, 0.402);
  return GlassFoilPlanetField(length(p) - glassFoilPlanetRadius,
    length(vec2f(radialDelta, axial)) - 0.010, axial, planar, radius, radialDelta);
}

fn glassFoilCompassOutline(xy: vec2f, tip: f32, notch: f32) -> f32 {
  let q = abs(xy);
  let folded = vec2f(max(q.x, q.y) - tip, min(q.x, q.y));
  let edge = vec2f(notch - tip, notch);
  let projection = clamp(dot(folded, edge) / dot(edge, edge), 0.0, 1.0);
  let offset = length(folded - edge * projection);
  return select(offset, -offset, folded.y * edge.x - folded.x * edge.y > 0.0);
}

fn glassFoilCompass(p: vec3f) -> vec2f {
  let diagonal = vec2f(p.x + p.y, p.y - p.x) * 0.70710678118655;
  let outline = min(glassFoilCompassOutline(p.xy, 0.40, 0.069),
    glassFoilCompassOutline(diagonal, 0.267, 0.047));
  let bevel = (outline + (abs(p.z) - 0.006) * 0.82) / 1.29321305282618;
  let star = max(outline, bevel);
  let hoop = length(vec2f(length(p.xy) - 0.302, p.z + 0.095)) - 0.015;
  return vec2f(min(star, hoop), select(4.0, 3.0, star < hoop));
}

fn glassFoilVolume(variant: u32, patchUV: vec2f, view: vec3f, light: vec3f, importedNormal: vec3f) -> vec3f {
  let rainbow = (variant & 1u) != 0u;
  let compass = variant >= 2u;
  let rayXY = -vec2f(view.x, select(view.y, 0.0, rainbow)) / 1.49;
  let ray = vec3f(rayXY, -sqrt(max(1.0 - dot(rayXY, rayXY), 0.001)));
  if (variant == 4u || variant == 5u) {
    if (dot(importedNormal, importedNormal) < 0.5) { return vec3f(0.0); }
    return glassFoilReplay(importedNormal, view, light, ray, rainbow, 1.0, 1.0);
  }
  let origin = vec3f(patchUV, 0.38);
  let b = dot(origin, ray);
  let discriminant = b * b - dot(origin, origin) + 0.412 * 0.412;
  if (discriminant <= 0.0) { return vec3f(0.0); }
  let span = sqrt(discriminant);
  let far = -b + span;
  var travel = max(-b - span, 0.0);
  var p = vec3f(0.0);
  var hit = 0.0;
  for (var step = 0u; step < 32u && travel <= far; step++) {
    p = origin + ray * travel;
    var field: vec2f;
    if (compass) {
      field = glassFoilCompass(p);
    } else {
      let s = glassFoilPlanet(p);
      field = vec2f(min(s.planet, s.ring), select(1.0, 2.0, s.ring < s.planet));
    }
    if (field.x < 0.0012) {
      hit = field.y;
      break;
    }
    travel += field.x;
  }
  if (hit == 0.0) { return vec3f(0.0); }
  var normal: vec3f;
  var band: f32;
  var visibility = 1.0;
  if (compass) {
    let e = vec3f(1.0, -1.0, -1.0);
    let gradient = e * glassFoilCompass(p + 0.001 * e).x
      + e.yxy * glassFoilCompass(p + 0.001 * e.yxy).x
      + e.yyx * glassFoilCompass(p + 0.001 * e.yyx).x
      + e.xxx * glassFoilCompass(p + 0.001 * e.xxx).x;
    normal = gradient / max(length(gradient), 0.000001);
    band = select(1.0, 0.76, hit == 4.0);
  } else {
    let s = glassFoilPlanet(p);
    let isRing = hit == 2.0;
    let ringNormal = s.planar * (s.radialDelta / max(s.radius, 0.0001)) + glassFoilPlanetAxis * s.axial;
    let gradient = select(p, ringNormal, isRing);
    normal = gradient / max(length(gradient), 0.0001);
    band = select(0.82 + 0.12 * cos(s.axial * 84.0), 0.86 + 0.12 * cos(s.radius * 215.0), isRing);
    if (isRing) {
      let shadowDistance = length(p + light * max(-dot(p, light), 0.0));
      visibility = smoothstep(glassFoilPlanetRadius - 0.012, glassFoilPlanetRadius + 0.012, shadowDistance);
    }
  }
  return glassFoilReplay(normal, view, light, ray, rainbow, band, visibility);
}

fn glassFoilReplay(normal: vec3f, view: vec3f, light: vec3f, ray: vec3f, rainbow: bool, band: f32, visibility: f32) -> vec3f {
  let diffuse = max(dot(normal, light), 0.0) * visibility;
  let replay = clamp((view.z + light.z) * 0.5, 0.0, 1.0);
  let reflectionTint = mix(vec3f(0.09, 0.42, 0.96), vec3f(0.17, 0.96, 0.42), replay * replay);
  let wavelength = (view.y + light.y * 0.45) * 225.0 + 545.0;
  let bands = (vec3f(wavelength) - vec3f(615.0, 535.0, 453.0)) / vec3f(70.0, 55.0, 57.0);
  let tint = select(reflectionTint, exp2(-bands * bands), rainbow);
  let brightness = (diffuse * 0.82 + 0.17) * band;
  let halfDirection = light - ray;
  let spec = pow(max(dot(normal, halfDirection / max(length(halfDirection), 0.0001)), 0.0), 36.0);
  let replayGain = smoothstep(-0.12, 0.55, light.z) * smoothstep(0.0, 0.035, light.z);
  return (tint * brightness + vec3f(spec * diffuse * 0.18)) * replayGain;
}

// An additional reflected BSDF times cosine, evaluated for one incident direction.
// params is the nearest-filtered finish RGB. Positions are in the unrotated
// tangent frame, with patchUV normalized by the shorter side of the window.
fn glassLabFoil(params: vec3f, pMM: vec2f, patchUV: vec2f, view: vec3f, light: vec3f, importedNormal: vec3f,
  w0: vec4u, w1: vec4u, w2: vec4u) -> vec3f {
  let packed = u32(round(params.x * 255.0));
  let finish = packed >> 4u;
  if (finish < 5u || finish == 6u || finish > 11u || view.z <= 0.0 || light.z <= 0.0) {
    return vec3f(0.0);
  }
  let variant = packed & 15u;
  let angle = params.y * (255.0 * glassFoilTau / 256.0);
  let scale = exp2((params.z * 255.0 - 128.0) / 63.0);
  if (finish == 11u) {
    let u = glassFoilAxis(angle);
    let v = glassFoilPerp(u);
    let window = vec2f(dot(patchUV, u), dot(patchUV, v)) / scale;
    let volumeView = vec3f(dot(view.xy, u), dot(view.xy, v), view.z);
    let volumeLight = vec3f(dot(light.xy, u), dot(light.xy, v), light.z);
    return glassFoilVolume(variant, window, volumeView, volumeLight, importedNormal);
  }

  var pitch = 1000.0;
  var feature = 1.0;
  switch finish {
    case 7u: { pitch = 702.0; feature = 0.5; }
    case 8u: { feature = 0.82; }
    case 9u: { pitch = 1050.0; feature = 2.5; }
    case 10u: { pitch = 1250.0; feature = 12.0; }
    default: {}
  }
  // Bit 3 of the variant: the physical settings of a card replace the label calibration.
  let b = glassFoilUnpack((variant & 8u) != 0u, w0, w1, w2);
  if (b.on) { pitch = b.a.w; feature = b.c.y; }
  let element = glassFoilElement(finish, variant & 7u, pMM / max(feature * select(scale, 1.0, b.on), 0.02), angle, b);
  // Pigment flakes and metallized dots occupy only a fraction of each cell.
  if (element.area == 0.0) { return vec3f(0.0); }
  let sum = light + view;
  let q = sum.xy - element.tilt * (1.0 - element.unresolved) * sum.z;
  let grating = glassFoilAxis(angle + element.angleOffset);
  let nominalPitch = clamp(pitch * select(scale, 1.0, b.on), 250.0, 4500.0);
  let wavelength = abs(dot(q, grating)) * nominalPitch * element.relativePitch;
  let transverse = dot(q, glassFoilPerp(grating));
  let sigma = b.a.z;
  let fan = sqrt(element.fan * element.fan + sigma * sigma + b.c.w * b.c.w + 1e-6);
  let envelope = glassFoilGaussian(transverse / fan) * element.fan / fan;
  let blur = length(vec2f(sigma * nominalPitch, wavelength * b.c.z));
  let orders = glassFoilSpectrum(wavelength, blur) * glassFoilGain(b, 1u, wavelength)
    + glassFoilSpectrum(wavelength * 0.5, blur * 0.5) * glassFoilGain(b, 2u, wavelength * 0.5);
  let mirrorVar = 0.0144 + sigma * sigma;
  let mirrorColor = vec3f(glassFoilMirror(b, 610.0), glassFoilMirror(b, 545.0), glassFoilMirror(b, 460.0));
  let mirror = glassFoilGaussian(length(q) / sqrt(mirrorVar)) * 0.0144 / mirrorVar * element.mirror;
  var reflected = orders * (envelope * element.area) + mirrorColor * mirror;
  if (element.unresolved > 0.0) {
    let radial = length(sum.xy);
    let meanOrders = glassFoilSpectrum(radial * nominalPitch, nominalPitch * 0.09);
    let meanGain = select(1.0, glassFoilGain(b, 1u, radial * nominalPitch) * element.area, b.on);
    let mean = meanOrders * (0.19 / (radial + 0.19) * meanGain) + mirrorColor * (glassFoilGaussian(radial / 0.37) * 0.25);
    reflected = mix(reflected, mean, element.unresolved);
  }
  return reflected * light.z * smoothstep(0.0, 0.035, view.z);
}
