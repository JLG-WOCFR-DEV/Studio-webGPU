// Passes WGSL de l'étage `sdfgi` (sdfGI.ts), portées de Fast-SDF-AO (wrong-nebula, prototype du 28 nov. 2026 :
// proto-render-2026-11-28/vendor/fast-sdf-ao/src/webgpu*.js) et réécrites pour glass-lab :
//   - repère Y-up du monde de three, aucun axe privilégié (le prototype est Z-up : sol en z = 0, signe par rayon +Z) ;
//   - distance NON signée : le Studio est fait de surfaces ouvertes (cyclorama, plans), où la parité d'un rayon +Z
//     (signe du prototype) se trompe. La marche s'arrête à une fraction de pas de la surface ;
//   - BVH de src/gi/bvh.ts (sans pile, liens « miss »), déjà construit en espace monde pour le DDGI ;
//   - les sources de lumière sont celles de la scène (soleil, projecteurs, boîtes à lumière), pas un soleil codé en dur ;
//   - le traçage se fait depuis des sondes fixes (une par voxel), pas depuis les pixels : le résultat ne dépend pas de la
//     caméra, et rien n'est retracé en orbite une fois convergé.
//
// Passes : bakeDist (SDF statique, et SDF + albédo de l'objet mobile dans son repère local) → bakeSurf (albédo,
// normale, émission des voxels de surface) → direct (éclairement direct des voxels de surface, ombre douce SDF) →
// inject (radiance sortante = direct + rebond des sondes : rebonds multiples par rétroaction) → trace (sondes :
// harmoniques sphériques L1 de la radiance et de la visibilité, mélange temporel) → atlas lu par les matériaux.

export const MAX_LIGHTS = 8;
/** Taille du bloc d'uniforms `U` en octets (voir U_STRUCT). */
export const U_BYTES = 9 * 16 + 8 * 16 + MAX_LIGHTS * 64;
/** Taille de `BakeU` en octets. */
export const BAKE_U_BYTES = 4 * 16;

const U_STRUCT = /* wgsl */`
const PI = 3.14159265;
struct Light {
  pos: vec4f,   // xyz : position monde ; w : type (0 directionnelle, 1 ponctuelle, 2 projecteur, 3 boîte rectangulaire)
  dir: vec4f,   // xyz : vers la lumière (0), axe du cône (2), face éclairante (3) ; w : cos de l'angle (2)
  color: vec4f, // rgb : couleur × intensité ; w : cos de l'angle intérieur, pénombre comprise (2)
  extra: vec4f, // x : distance de coupure, y : décroissance, z : aire (3)
};
struct U {
  bmin: vec4f,   // xyz : coin min du volume (monde) ; w : pas des sondes
  bsize: vec4f,  // xyz : taille du volume ; w : pas de la SDF statique
  dims: vec4u,   // xyz : sondes par axe ; w : nombre de lumières
  sdims: vec4u,  // xyz : SDF statique par axe ; w : objet mobile présent
  p0: vec4f,     // x : poids de la frame (mélange temporel), y : rayons par sonde, z : rayon de l'AO, w : gain des rebonds
  p1: vec4f,     // x : longueur max d'un rayon, y : distance d'activation des sondes, z : frame, w : pas de la SDF objet (local)
  rot0: vec4f, rot1: vec4f, rot2: vec4f,          // rotation aléatoire du motif de rayons (lignes)
  objInv0: vec4f, objInv1: vec4f, objInv2: vec4f, // monde → local de l'objet (lignes d'une 3×4)
  objRot0: vec4f, objRot1: vec4f, objRot2: vec4f, // local → monde, rotation seule (lignes) ; objRot0.w : échelle monde / local
  omin: vec4f,   // xyz : coin min de la grille objet (local) ; w : marge autour de la géométrie (local)
  osize: vec4f,  // xyz : taille de la grille objet (local)
  lights: array<Light, ${MAX_LIGHTS}>,
};
@group(0) @binding(0) var<uniform> u: U;

fn probeIndex(c: vec3u) -> u32 { return (c.z * u.dims.y + c.y) * u.dims.x + c.x; }
fn probeCenter(c: vec3u) -> vec3f { return u.bmin.xyz + (vec3f(c) + 0.5) * u.bmin.w; }

// Irradiance (E, au sens de three : couleur × intensité × cosinus) reçue d'une harmonique L1 pour la normale n.
// Coefficients de Ramamoorthi et Hanrahan : π·Y00 = 0,886227 ; (2π/3)·Y1 = 1,023328.
fn shIrradiance(c0: vec4f, c1: vec4f, c2: vec4f, c3: vec4f, n: vec3f) -> vec3f {
  return max(vec3f(
    c0.r * 0.886227 + dot(c1.xyz, n) * 1.023328,
    c0.g * 0.886227 + dot(c2.xyz, n) * 1.023328,
    c0.b * 0.886227 + dot(c3.xyz, n) * 1.023328), vec3f(0.0));
}

// Éclairement direct non ombré d'une lumière ; L : direction vers la lumière, dist : distance (ombre).
fn lightIrr(i: u32, p: vec3f, n: vec3f, L: ptr<function, vec3f>, dist: ptr<function, f32>) -> vec3f {
  let l = u.lights[i];
  let kind = u32(l.pos.w + 0.5);
  if (kind == 0u) {
    *L = normalize(l.dir.xyz);
    *dist = 1e4;
    return l.color.rgb * max(dot(n, *L), 0.0);
  }
  let v = l.pos.xyz - p;
  let d = max(length(v), 1e-4);
  *L = v / d;
  *dist = d;
  let ndl = max(dot(n, *L), 0.0);
  if (ndl <= 0.0) { return vec3f(0.0); }
  if (kind == 3u) {
    // Boîte rectangulaire (RectAreaLight, LTC de three : face -Z, un seul côté) : facteur de forme ponctuel A·cosθl·cosθs/(π d²),
    // borné à 1 ; three éclaire en couleur × facteur de forme, soit E = π × couleur × F.
    let cosl = max(dot(l.dir.xyz, -*L), 0.0);
    let F = min(l.extra.z * cosl * ndl / (PI * d * d), 1.0);
    return l.color.rgb * (PI * F);
  }
  // Décroissance de three (getDistanceAttenuation).
  var att = 1.0 / max(pow(d, l.extra.y), 0.01);
  if (l.extra.x > 0.0) {
    let r = clamp(1.0 - pow(d / l.extra.x, 4.0), 0.0, 1.0);
    att *= r * r;
  }
  if (kind == 2u) {
    att *= smoothstep(l.dir.w, l.color.w, dot(-*L, l.dir.xyz));
  }
  return l.color.rgb * (att * ndl);
}
`;

const SDF_BINDINGS = /* wgsl */`
@group(0) @binding(1) var sdfTex: texture_3d<f32>;
@group(0) @binding(2) var linSamp: sampler;
@group(0) @binding(3) var objSdfTex: texture_3d<f32>;
@group(0) @binding(4) var objAlbTex: texture_3d<f32>;

fn inStatic(p: vec3f) -> bool {
  let g = (p - u.bmin.xyz) / u.bsize.xyz;
  return all(g >= vec3f(0.0)) && all(g <= vec3f(1.0));
}
fn sdfStatic(p: vec3f) -> f32 {
  let g = (p - u.bmin.xyz) / u.bsize.xyz;
  if (any(g < vec3f(0.0)) || any(g > vec3f(1.0))) { return 1e4; }
  return textureSampleLevel(sdfTex, linSamp, g, 0.0).r;
}
fn toLocal(p: vec3f) -> vec3f {
  return vec3f(dot(u.objInv0.xyz, p) + u.objInv0.w, dot(u.objInv1.xyz, p) + u.objInv1.w, dot(u.objInv2.xyz, p) + u.objInv2.w);
}
// Distance à l'objet mobile (monde) : grille locale suivie par la matrice de l'objet. Hors de sa grille : distance à la boîte
// (minorant sûr, la géométrie est dedans), plus la moitié de la marge.
fn sdfObject(p: vec3f) -> f32 {
  if (u.sdims.w == 0u) { return 1e4; }
  let lp = toLocal(p);
  let g = (lp - u.omin.xyz) / u.osize.xyz;
  let s = u.objRot0.w;
  let o = max(max(-g, g - vec3f(1.0)), vec3f(0.0)) * u.osize.xyz;
  let od = length(o);
  if (od > 0.0) { return (od + 0.5 * u.omin.w) * s; }
  return textureSampleLevel(objSdfTex, linSamp, g, 0.0).r * s;
}
fn sdfScene(p: vec3f) -> f32 { return min(sdfStatic(p), sdfObject(p)); }
fn objLocalSample(lp: vec3f) -> f32 {
  return textureSampleLevel(objSdfTex, linSamp, (lp - u.omin.xyz) / u.osize.xyz, 0.0).r;
}
fn objNormal(p: vec3f) -> vec3f {
  let lp = toLocal(p);
  let e = u.p1.w;
  let g = vec3f(
    objLocalSample(lp + vec3f(e, 0.0, 0.0)) - objLocalSample(lp - vec3f(e, 0.0, 0.0)),
    objLocalSample(lp + vec3f(0.0, e, 0.0)) - objLocalSample(lp - vec3f(0.0, e, 0.0)),
    objLocalSample(lp + vec3f(0.0, 0.0, e)) - objLocalSample(lp - vec3f(0.0, 0.0, e)));
  let w = vec3f(dot(u.objRot0.xyz, g), dot(u.objRot1.xyz, g), dot(u.objRot2.xyz, g));
  return select(vec3f(0.0, 1.0, 0.0), normalize(w), dot(w, w) > 1e-12);
}
fn objAlbedo(p: vec3f) -> vec3f {
  return textureSampleLevel(objAlbTex, linSamp, (toLocal(p) - u.omin.xyz) / u.osize.xyz, 0.0).rgb;
}

// Ombre douce par marche dans la SDF (Quilez), depuis la surface décalée le long de sa normale.
fn softShadow(p: vec3f, n: vec3f, L: vec3f, maxT: f32) -> f32 {
  let sc = u.bsize.w;
  let ro = p + n * (1.5 * sc);
  var t = sc;
  var res = 1.0;
  for (var s = 0u; s < 56u; s++) {
    let q = ro + L * t;
    if (!inStatic(q)) { break; }
    let d = sdfScene(q);
    if (d < 0.35 * sc) { return 0.0; }
    res = min(res, 8.0 * d / t);
    t += max(d * 0.9, 0.5 * sc);
    if (t > maxT) { break; }
  }
  return clamp(res, 0.0, 1.0);
}
`;

/** Distances au BVH (bakeDist, bakeSurf). `withAlbedo` : variante de l'objet, qui range aussi l'albédo le plus proche. */
function bakeSource(entry: 'dist' | 'obj' | 'surf'): string {
  return /* wgsl */`
struct BakeU {
  gmin: vec4f,   // xyz : coin min de la grille ; w : distance de coupure
  gsize: vec4f,  // xyz : taille de la grille ; w : seuil des voxels de surface (bakeSurf)
  dims: vec4u,   // xyz : voxels par axe ; w : mots u32 par ligne (bakeDist)
  extra: vec4u,  // x : nombre de nœuds du BVH ; y : première tranche z de la soumission
};
@group(0) @binding(0) var<uniform> b: BakeU;
@group(0) @binding(1) var<storage, read> nodes: array<vec4f>;
@group(0) @binding(2) var<storage, read> tris: array<vec4f>;
@group(0) @binding(3) var<storage, read> meshes: array<vec4f>;
${entry === 'surf'
    ? '@group(0) @binding(4) var<storage, read_write> surf: array<vec4f>;'
    : '@group(0) @binding(4) var<storage, read_write> outPairs: array<u32>;'}
${entry === 'obj' ? '@group(0) @binding(5) var albOut: texture_storage_3d<rgba8unorm, write>;' : ''}

// Point du triangle (a, a+ab, a+ac) le plus proche de p (Ericson, 5.1.5).
fn closestOnTri(p: vec3f, a: vec3f, ab: vec3f, ac: vec3f) -> vec3f {
  let ap = p - a;
  let d1 = dot(ab, ap);
  let d2 = dot(ac, ap);
  if (d1 <= 0.0 && d2 <= 0.0) { return a; }
  let bp = p - (a + ab);
  let d3 = dot(ab, bp);
  let d4 = dot(ac, bp);
  if (d3 >= 0.0 && d4 <= d3) { return a + ab; }
  let vc = d1 * d4 - d3 * d2;
  if (vc <= 0.0 && d1 >= 0.0 && d3 <= 0.0) { return a + ab * (d1 / (d1 - d3)); }
  let cp = p - (a + ac);
  let d5 = dot(ab, cp);
  let d6 = dot(ac, cp);
  if (d6 >= 0.0 && d5 <= d6) { return a + ac; }
  let vb = d5 * d2 - d1 * d6;
  if (vb <= 0.0 && d2 >= 0.0 && d6 <= 0.0) { return a + ac * (d2 / (d2 - d6)); }
  let va = d3 * d6 - d5 * d4;
  if (va <= 0.0 && (d4 - d3) >= 0.0 && (d5 - d6) >= 0.0) {
    return a + ab + (ac - ab) * ((d4 - d3) / ((d4 - d3) + (d5 - d6)));
  }
  let den = 1.0 / (va + vb + vc);
  return a + ab * (vb * den) + ac * (vc * den);
}

struct Near { d2: f32, tri: i32, q: vec3f };

// Triangle le plus proche à moins de sqrt(maxD2) : parcours sans pile du BVH (src/gi/bvh.ts), boîtes trop loin écartées.
fn nearest(p: vec3f, maxD2: f32) -> Near {
  var r = Near(maxD2, -1, p);
  var idx = 0;
  for (var guard = 0u; guard < 4194304u; guard++) {
    if (idx < 0 || u32(idx) >= b.extra.x) { break; }
    let mn = nodes[idx * 2];
    let mx = nodes[idx * 2 + 1];
    let dd = max(max(mn.xyz - p, p - mx.xyz), vec3f(0.0));
    if (dot(dd, dd) < r.d2) {
      let leaf = i32(mx.w);
      if (leaf >= 0) {
        let st = leaf / 8;
        let cnt = leaf - st * 8;
        for (var k = st; k < st + cnt; k++) {
          let v0 = tris[k * 4];
          let q = closestOnTri(p, v0.xyz, tris[k * 4 + 1].xyz, tris[k * 4 + 2].xyz);
          let e = p - q;
          let d2 = dot(e, e);
          if (d2 < r.d2) { r = Near(d2, k, q); }
        }
        idx = i32(mn.w);
      } else {
        idx = idx + 1;
      }
    } else {
      idx = i32(mn.w);
    }
  }
  return r;
}

fn voxelCenter(c: vec3u) -> vec3f { return b.gmin.xyz + (vec3f(c) + 0.5) * (b.gsize.xyz / vec3f(b.dims.xyz)); }

${entry === 'surf' ? /* wgsl */`
// Voxels de surface de la grille des sondes : albédo et émission du triangle le plus proche, normale tournée vers le
// voxel (p − q : la face vue depuis ce côté ; une surface ouverte a deux côtés), distance à la surface.
@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let gid = vec3u(id.x, id.y, id.z + b.extra.y);
  if (any(gid >= b.dims.xyz)) { return; }
  let i = (gid.z * b.dims.y + gid.y) * b.dims.x + gid.x;
  let p = voxelCenter(gid);
  let th = b.gsize.w;
  let h = nearest(p, th * th);
  if (h.tri < 0) {
    surf[i * 3] = vec4f(0.0);
    surf[i * 3 + 1] = vec4f(0.0, 1.0, 0.0, 0.0);
    surf[i * 3 + 2] = vec4f(0.0);
    return;
  }
  let mesh = u32(tris[h.tri * 4].w);
  let d = sqrt(h.d2);
  var n = cross(tris[h.tri * 4 + 1].xyz, tris[h.tri * 4 + 2].xyz);
  if (d > 1e-5) { n = (p - h.q) / d; } else if (dot(n, n) > 1e-20) { n = normalize(n); } else { n = vec3f(0.0, 1.0, 0.0); }
  surf[i * 3] = vec4f(meshes[mesh * 2].rgb, 1.0);
  surf[i * 3 + 1] = vec4f(n, d);
  surf[i * 3 + 2] = vec4f(meshes[mesh * 2 + 1].rgb, 0.0);
}` : /* wgsl */`
// Deux voxels voisins en x par fil, rangés en demi-flottants (pack2x16float), copiés ensuite dans une texture r16float
// filtrable (même schéma que webgpu-bake.js du prototype).
@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) id: vec3u) {
  let gid = vec3u(id.x, id.y, id.z + b.extra.y);
  let nx = b.dims.x;
  if (gid.x * 2u >= nx || gid.y >= b.dims.y || gid.z >= b.dims.z) { return; }
  let clip = b.gmin.w;
  var d = vec2f(clip);
  for (var k = 0u; k < 2u; k++) {
    let x = gid.x * 2u + k;
    if (x >= nx) { break; }
    let c = vec3u(x, gid.y, gid.z);
    let h = nearest(voxelCenter(c), clip * clip);
    d[k] = min(sqrt(h.d2), clip);
    ${entry === 'obj' ? /* wgsl */`
    var alb = vec3f(0.5);
    if (h.tri >= 0) { alb = meshes[u32(tris[h.tri * 4].w) * 2].rgb; }
    textureStore(albOut, vec3i(c), vec4f(alb, 1.0));` : ''}
  }
  outPairs[(gid.z * b.dims.y + gid.y) * b.dims.w + gid.x] = pack2x16float(d);
}`}
`;
}

export const BAKE_DIST_WGSL = bakeSource('dist');
export const BAKE_OBJ_WGSL = bakeSource('obj');
export const BAKE_SURF_WGSL = bakeSource('surf');

/** Éclairement direct des voxels de surface (toutes les lumières de la scène, ombre douce SDF statique + objet). */
export const DIRECT_WGSL = U_STRUCT + SDF_BINDINGS + /* wgsl */`
@group(0) @binding(5) var<storage, read> surf: array<vec4f>;
@group(0) @binding(6) var<storage, read_write> direct: array<vec4f>;

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (any(gid >= u.dims.xyz)) { return; }
  let i = probeIndex(gid);
  let s0 = surf[i * 3];
  if (s0.a < 0.5) { direct[i] = vec4f(0.0); return; }
  let s1 = surf[i * 3 + 1];
  let n = s1.xyz;
  let ps = probeCenter(gid) - n * s1.w;
  var E = vec3f(0.0);
  for (var l = 0u; l < u.dims.w; l++) {
    var L = vec3f(0.0);
    var dist = 0.0;
    let e = lightIrr(l, ps, n, &L, &dist);
    if (max(e.r, max(e.g, e.b)) > 1e-6) { E += e * softShadow(ps, n, L, dist); }
  }
  direct[i] = vec4f(s0.rgb * E / PI + surf[i * 3 + 2].rgb, 1.0);
}
`;

/** Radiance sortante des voxels de surface : direct + rebond des sondes voisines (rétroaction : rebonds multiples). */
export const INJECT_WGSL = U_STRUCT + /* wgsl */`
@group(0) @binding(1) var<storage, read> surf: array<vec4f>;
@group(0) @binding(2) var<storage, read> direct: array<vec4f>;
@group(0) @binding(3) var<storage, read> sh: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> rad: array<vec4f>;

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (any(gid >= u.dims.xyz)) { return; }
  let i = probeIndex(gid);
  let s0 = surf[i * 3];
  if (s0.a < 0.5) { rad[i] = vec4f(0.0); return; }
  let n = surf[i * 3 + 1].xyz;
  // Sonde voisine du côté de la normale : son hémisphère arrière (la surface elle-même) est éteint par le lobe en cosinus.
  let c = vec3u(clamp(vec3i(gid) + vec3i(round(n)), vec3i(0), vec3i(u.dims.xyz) - 1));
  let j = probeIndex(c) * 4u;
  let E = shIrradiance(sh[j], sh[j + 1u], sh[j + 2u], sh[j + 3u], n);
  rad[i] = vec4f(direct[i].rgb + s0.rgb * E * (u.p0.w / PI), 1.0);
}
`;

/** Sondes : R rayons (spirale de Fibonacci tournée à chaque frame) dans la SDF ; harmoniques L1 de la radiance et de la visibilité. */
export const TRACE_WGSL = U_STRUCT + SDF_BINDINGS + /* wgsl */`
@group(0) @binding(5) var<storage, read> surf: array<vec4f>;
@group(0) @binding(6) var<storage, read> rad: array<vec4f>;
@group(0) @binding(7) var<storage, read_write> sh: array<vec4f>;
@group(0) @binding(8) var atlas: texture_storage_3d<rgba16float, write>;

// Radiance au point touché : interpolation trilinéaire des voxels de surface voisins, pondérée par l'orientation de leur
// normale vers le rayon (une paroi plus fine qu'un voxel ne prête pas la lumière de sa face cachée).
fn radianceAt(q: vec3f, dir: vec3f) -> vec3f {
  let g = (q - u.bmin.xyz) / u.bmin.w - 0.5;
  let bf = floor(g);
  let f = g - bf;
  let bi = vec3i(bf);
  var acc = vec3f(0.0);
  var wsum = 0.0;
  for (var k = 0u; k < 8u; k++) {
    let o = vec3u(k & 1u, (k >> 1u) & 1u, k >> 2u);
    let c = bi + vec3i(o);
    if (any(c < vec3i(0)) || any(c >= vec3i(u.dims.xyz))) { continue; }
    let j = probeIndex(vec3u(c));
    let s0 = surf[j * 3u];
    if (s0.a < 0.5) { continue; }
    let wt = select(1.0 - f, f, o == vec3u(1u));
    let w = wt.x * wt.y * wt.z * (max(dot(surf[j * 3u + 1u].xyz, -dir), 0.0) + 0.02);
    acc += rad[j].rgb * w;
    wsum += w;
  }
  return select(vec3f(0.0), acc / max(wsum, 1e-6), wsum > 1e-5);
}

// Objet mobile touché : albédo de sa grille × éclairement direct non ombré (normale du gradient de sa SDF).
fn objectRadiance(q: vec3f) -> vec3f {
  let n = objNormal(q);
  var E = vec3f(0.0);
  for (var l = 0u; l < u.dims.w; l++) {
    var L = vec3f(0.0);
    var dist = 0.0;
    E += lightIrr(l, q, n, &L, &dist);
  }
  return objAlbedo(q) * E / PI;
}

@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (any(gid >= u.dims.xyz)) { return; }
  let p = probeCenter(gid);
  // Sondes loin de toute surface : jamais lues par les matériaux (ils lisent à moins de 2 pas d'une surface).
  if (sdfScene(p) > u.p1.y) { return; }
  let i = probeIndex(gid);
  let sc = min(u.bsize.w, select(1e4, u.p1.w * u.objRot0.w, u.sdims.w != 0u));
  let eps = 0.6 * u.bsize.w;
  let R = u32(u.p0.y);
  var s0 = vec4f(0.0);
  var sR = vec3f(0.0);
  var sG = vec3f(0.0);
  var sB = vec3f(0.0);
  var sV = vec3f(0.0);
  for (var r = 0u; r < R; r++) {
    let fz = 1.0 - 2.0 * (f32(r) + 0.5) / f32(R);
    let fr = sqrt(max(0.0, 1.0 - fz * fz));
    let phi = f32(r) * 2.39996323;
    let d = vec3f(fr * cos(phi), fr * sin(phi), fz);
    let dir = normalize(vec3f(dot(u.rot0.xyz, d), dot(u.rot1.xyz, d), dot(u.rot2.xyz, d)));
    var t = 1.2 * eps;
    var hit = 0u;
    for (var s = 0u; s < 72u; s++) {
      let q = p + dir * t;
      if (!inStatic(q)) { break; }
      let ds = sdfStatic(q);
      let dob = sdfObject(q);
      let dd = min(ds, dob);
      if (dd < eps) { hit = select(1u, 2u, dob < ds); break; }
      t += max(dd * 0.9, 0.3 * sc);
      if (t > u.p1.x) { break; }
    }
    var L = vec3f(0.0);
    var vis = 1.0;
    if (hit != 0u) {
      vis = clamp(t / u.p0.z, 0.0, 1.0);
      let q = p + dir * t;
      if (hit == 1u) { L = radianceAt(q, dir); } else { L = objectRadiance(q); }
    }
    let y1 = dir * 0.488603;
    s0 += vec4f(L, vis) * 0.282095;
    sR += L.r * y1;
    sG += L.g * y1;
    sB += L.b * y1;
    sV += vis * y1;
  }
  let k = 4.0 * PI / f32(R);
  let a = u.p0.x;
  let j = i * 4u;
  let o0 = mix(sh[j], s0 * k, a);
  let o1 = mix(sh[j + 1u], vec4f(sR, sV.x) * k, a);
  let o2 = mix(sh[j + 2u], vec4f(sG, sV.y) * k, a);
  let o3 = mix(sh[j + 3u], vec4f(sB, sV.z) * k, a);
  sh[j] = o0;
  sh[j + 1u] = o1;
  sh[j + 2u] = o2;
  sh[j + 3u] = o3;
  let nz = i32(u.dims.z);
  let c = vec3i(gid);
  textureStore(atlas, c, o0);
  textureStore(atlas, c + vec3i(0, 0, nz), o1);
  textureStore(atlas, c + vec3i(0, 0, 2 * nz), o2);
  textureStore(atlas, c + vec3i(0, 0, 3 * nz), o3);
}
`;

/** Remise à zéro de l'atlas lu par les matériaux (nouvelle cuisson). */
export const CLEAR_ATLAS_WGSL = U_STRUCT + /* wgsl */`
@group(0) @binding(1) var atlas: texture_storage_3d<rgba16float, write>;
@compute @workgroup_size(4, 4, 4)
fn main(@builtin(global_invocation_id) gid: vec3u) {
  if (gid.x >= u.dims.x || gid.y >= u.dims.y || gid.z >= u.dims.z * 4u) { return; }
  textureStore(atlas, vec3i(gid), vec4f(0.0));
}
`;
