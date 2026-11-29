// Passes WGSL de la fumée (smoke.ts) : fluide incompressible sur grille, d'après les méthodes publiées (Stam 1999,
// « Stable Fluids » ; Fedkiw, Stam et Jensen 2001, confinement des tourbillons ; GPU Gems 3, ch. 30 ; Selle et al. 2008,
// advection MacCormack). Idée reprise de l'exemple « censer » de typegpu-kit (Software Mansion), réécrite sans son code :
// sa licence n'est pas publiée.
//
// Deux grilles alignées sur les axes du monde, même boîte :
//   - grossière (vitesse xyz et chaleur w, vec4 f32), pas h ;
//   - fine (fumée, f32), pas h / 2 : les volutes gardent leur finesse sans payer la pression à cette résolution.
// Coordonnées « cellule » : le centre de la cellule i est en i + 0,5 ; vitesses en unités de scène par seconde.
// Bords ouverts : pression nulle hors de la boîte, vitesse prolongée (gradient nul), éponge sur les côtés.

/** Taille de l'uniforme commun (octets) : 8 vec4. */
export const SMOKE_U_BYTES = 128;

const PRELUDE = /* wgsl */`
struct U {
  dimsV: vec4<u32>,   // grille grossière (x, y, z)
  dimsS: vec4<u32>,   // grille fine
  p0: vec4<f32>,      // h (unités), dt (s), confinement, flottabilité (chaleur)
  p1: vec4<f32>,      // poids de la fumée, traînée (1/s), décroissance chaleur (1/s), décroissance fumée (1/s)
  src: vec4<f32>,     // centre x, z de la source (cellules grossières), épaisseur (cellules), rayon du jet (cellules)
  src2: vec4<f32>,    // vitesse du jet (unités/s), émission de fumée, temps (s), largeur de l'éponge (cellules)
  keyDir: vec4<f32>,  // direction vers le soleil, extinction σ (par unité de densité et d'unité de longueur)
  flame: vec4<f32>,   // flamme (cellules grossières, peut être sous la boîte), rayon de la fumée (cellules)
};
@group(0) @binding(0) var<uniform> u: U;

fn nV() -> vec3<i32> { return vec3<i32>(u.dimsV.xyz); }
fn nS() -> vec3<i32> { return vec3<i32>(u.dimsS.xyz); }
fn iV(c: vec3<i32>) -> u32 { let n = nV(); let q = clamp(c, vec3<i32>(0), n - 1); return u32(q.x + n.x * (q.y + n.y * q.z)); }
fn iS(c: vec3<i32>) -> u32 { let n = nS(); let q = clamp(c, vec3<i32>(0), n - 1); return u32(q.x + n.x * (q.y + n.y * q.z)); }
fn insideV(c: vec3<i32>) -> bool { return all(c >= vec3<i32>(0)) && all(c < nV()); }
fn insideS(c: vec3<i32>) -> bool { return all(c >= vec3<i32>(0)) && all(c < nS()); }
fn hash3(p: vec3<f32>) -> f32 { return fract(sin(dot(p, vec3<f32>(12.9898, 78.233, 37.719))) * 43758.5453); }
`;

/** Lecture trilinéaire de la vitesse (bords prolongés). */
const SAMPLE_V = /* wgsl */`
fn sampleV(p: vec3<f32>) -> vec4<f32> {
  let g = p - 0.5;
  let b = floor(g);
  let f = g - b;
  let i = vec3<i32>(b);
  let c000 = vel[iV(i)];
  let c100 = vel[iV(i + vec3<i32>(1, 0, 0))];
  let c010 = vel[iV(i + vec3<i32>(0, 1, 0))];
  let c110 = vel[iV(i + vec3<i32>(1, 1, 0))];
  let c001 = vel[iV(i + vec3<i32>(0, 0, 1))];
  let c101 = vel[iV(i + vec3<i32>(1, 0, 1))];
  let c011 = vel[iV(i + vec3<i32>(0, 1, 1))];
  let c111 = vel[iV(i + vec3<i32>(1, 1, 1))];
  return mix(mix(mix(c000, c100, f.x), mix(c010, c110, f.x), f.y), mix(mix(c001, c101, f.x), mix(c011, c111, f.x), f.y), f.z);
}
`;

/** Lecture trilinéaire d'un champ fin `NAME` (nul hors de la boîte : la fumée entrante est de l'air propre). */
const sampleS = (fn: string, buf: string): string => /* wgsl */`
fn ${fn}(p: vec3<f32>) -> f32 {
  let g = p - 0.5;
  let b = floor(g);
  let f = g - b;
  let i = vec3<i32>(b);
  var c: array<f32, 8>;
  for (var k = 0; k < 8; k++) {
    let o = vec3<i32>(k & 1, (k >> 1) & 1, (k >> 2) & 1);
    let q = i + o;
    c[k] = select(0.0, ${buf}[iS(q)], insideS(q));
  }
  return mix(mix(mix(c[0], c[1], f.x), mix(c[2], c[3], f.x), f.y), mix(mix(c[4], c[5], f.x), mix(c[6], c[7], f.x), f.y), f.z);
}
`;

/** Pondération du jet : 1 au centre de la source, 0 au-delà de `radius` (cellules), dans les `thick` premières couches. */
const SOURCE = /* wgsl */`
fn sourceWeight(p: vec3<f32>, radius: f32, thick: f32) -> f32 {
  let r = length(p.xz - u.src.xz);
  return (1.0 - smoothstep(0.55 * radius, radius, r)) * (1.0 - smoothstep(thick * 0.5, thick, p.y));
}
`;

const MAIN_V = /* wgsl */`@compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let c = vec3<i32>(gid);
  if (!insideV(c)) { return; }
  let idx = iV(c);
  let p = vec3<f32>(c) + 0.5;
`;
const MAIN_S = /* wgsl */`@compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  let c = vec3<i32>(gid);
  if (!insideS(c)) { return; }
  let idx = iS(c);
  let p = vec3<f32>(c) + 0.5;
`;

/** 1. Advection de la vitesse et de la chaleur (semi-lagrangienne, remontée RK2), traînée, éponge, jet de la cheminée. */
export const ADVECT_VEL_WGSL = PRELUDE + /* wgsl */`
@group(0) @binding(1) var<storage, read> vel: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> outV: array<vec4<f32>>;
` + SAMPLE_V + SOURCE + MAIN_V + /* wgsl */`
  let h = u.p0.x; let dt = u.p0.y;
  let v0 = vel[idx].xyz;
  let pm = p - 0.5 * dt * v0 / h;
  let vm = sampleV(pm).xyz;
  var v = sampleV(p - dt * vm / h);
  v = vec4<f32>(v.xyz / (1.0 + u.p1.y * dt), v.w * exp(-u.p1.z * dt));
  // Éponge : les côtés amortissent vitesse et chaleur (pas de rebond sur les parois de la boîte). Le haut reste libre :
  // amortie, la fumée s'y entassait en plafond plat.
  let n = vec3<f32>(nV());
  let edge = min(min(p.x, n.x - p.x), min(p.z, n.z - p.z));
  let sp = smoothstep(0.0, u.src2.w, edge);
  v = vec4<f32>(v.xyz * mix(0.92, 1.0, sp), v.w * mix(0.9, 1.0, sp));
  // Jet d'air chaud : sortie de la cheminée, vitesse vers le haut, léger balancement et bruit qui sèment les tourbillons.
  let a = sourceWeight(p, u.src.w, u.src.y);
  if (a > 0.0) {
    let t = u.src2.z;
    let sway = vec2<f32>(sin(t * 1.7) + 0.6 * sin(t * 4.3 + 1.3), cos(t * 1.3 + 0.4) + 0.5 * sin(t * 3.1 + 2.0)) * 0.06;
    let jitter = vec2<f32>(hash3(p + t * 17.0), hash3(p.zyx - t * 23.0)) - 0.5;
    let jet = vec3<f32>(u.src2.x * (sway.x + jitter.x * 0.25), u.src2.x, u.src2.x * (sway.y + jitter.y * 0.25));
    v = vec4<f32>(mix(v.xyz, jet, a), max(v.w, a));
  }
  outV[idx] = v;
}`;

/** 2. Rotationnel ω = ∇ × v (différences centrées), et |ω| en w. */
export const CURL_WGSL = PRELUDE + /* wgsl */`
@group(0) @binding(1) var<storage, read> vel: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> curl: array<vec4<f32>>;
` + MAIN_V + /* wgsl */`
  let h2 = 2.0 * u.p0.x;
  let vx0 = vel[iV(c - vec3<i32>(1, 0, 0))].xyz; let vx1 = vel[iV(c + vec3<i32>(1, 0, 0))].xyz;
  let vy0 = vel[iV(c - vec3<i32>(0, 1, 0))].xyz; let vy1 = vel[iV(c + vec3<i32>(0, 1, 0))].xyz;
  let vz0 = vel[iV(c - vec3<i32>(0, 0, 1))].xyz; let vz1 = vel[iV(c + vec3<i32>(0, 0, 1))].xyz;
  let w = vec3<f32>((vy1.z - vy0.z) - (vz1.y - vz0.y), (vz1.x - vz0.x) - (vx1.z - vx0.z), (vx1.y - vx0.y) - (vy1.x - vy0.x)) / h2;
  curl[idx] = vec4<f32>(w, length(w));
}`;

/** 3. Forces : confinement des tourbillons ε h (N × ω), flottabilité (chaleur moins poids de la fumée). */
export const FORCES_WGSL = PRELUDE + /* wgsl */`
@group(0) @binding(1) var<storage, read> vel: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> curl: array<vec4<f32>>;
@group(0) @binding(3) var<storage, read> smoke: array<f32>;
@group(0) @binding(4) var<storage, read_write> outV: array<vec4<f32>>;
` + MAIN_V + /* wgsl */`
  let h = u.p0.x; let dt = u.p0.y;
  let g = vec3<f32>(
    curl[iV(c + vec3<i32>(1, 0, 0))].w - curl[iV(c - vec3<i32>(1, 0, 0))].w,
    curl[iV(c + vec3<i32>(0, 1, 0))].w - curl[iV(c - vec3<i32>(0, 1, 0))].w,
    curl[iV(c + vec3<i32>(0, 0, 1))].w - curl[iV(c - vec3<i32>(0, 0, 1))].w);
  let lg = length(g);
  var f = vec3<f32>(0.0);
  if (lg > 1e-5) { f = u.p0.z * h * cross(g / lg, curl[idx].xyz); }
  // Fumée vue par la vitesse : moyenne des 8 cellules fines de la cellule.
  let b = c * 2;
  var s = 0.0;
  for (var k = 0; k < 8; k++) { s += smoke[iS(b + vec3<i32>(k & 1, (k >> 1) & 1, (k >> 2) & 1))]; }
  let v = vel[idx];
  f.y += u.p0.w * v.w - u.p1.x * s * 0.125;
  outV[idx] = vec4<f32>(v.xyz + dt * f, v.w);
}`;

/** 4. Divergence (différences centrées, bords prolongés). */
export const DIVERGENCE_WGSL = PRELUDE + /* wgsl */`
@group(0) @binding(1) var<storage, read> vel: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read_write> div: array<f32>;
` + MAIN_V + /* wgsl */`
  let d = (vel[iV(c + vec3<i32>(1, 0, 0))].x - vel[iV(c - vec3<i32>(1, 0, 0))].x)
        + (vel[iV(c + vec3<i32>(0, 1, 0))].y - vel[iV(c - vec3<i32>(0, 1, 0))].y)
        + (vel[iV(c + vec3<i32>(0, 0, 1))].z - vel[iV(c - vec3<i32>(0, 0, 1))].z);
  div[idx] = d / (2.0 * u.p0.x);
}`;

/** 5. Pression : Gauss-Seidel rouge-noir sur-relaxé (∇²q = ∇·v), q nul hors de la boîte (bords ouverts). */
export const PRESSURE_WGSL = PRELUDE + /* wgsl */`
@group(0) @binding(1) var<storage, read> div: array<f32>;
@group(0) @binding(2) var<storage, read_write> q: array<f32>;
@group(0) @binding(3) var<uniform> parity: vec4<u32>;
fn qAt(c: vec3<i32>) -> f32 { return select(0.0, q[iV(c)], insideV(c)); }
` + MAIN_V + /* wgsl */`
  if (u32(c.x + c.y + c.z) % 2u != parity.x) { return; }
  let h = u.p0.x;
  let sum = qAt(c + vec3<i32>(1, 0, 0)) + qAt(c - vec3<i32>(1, 0, 0)) + qAt(c + vec3<i32>(0, 1, 0))
          + qAt(c - vec3<i32>(0, 1, 0)) + qAt(c + vec3<i32>(0, 0, 1)) + qAt(c - vec3<i32>(0, 0, 1));
  let gs = (sum - h * h * div[idx]) / 6.0;
  q[idx] = mix(q[idx], gs, 1.2);
}`;

/** 6. Projection : v −= ∇q. */
export const PROJECT_WGSL = PRELUDE + /* wgsl */`
@group(0) @binding(1) var<storage, read> q: array<f32>;
@group(0) @binding(2) var<storage, read_write> vel: array<vec4<f32>>;
fn qAt(c: vec3<i32>) -> f32 { return select(0.0, q[iV(c)], insideV(c)); }
` + MAIN_V + /* wgsl */`
  let g = vec3<f32>(qAt(c + vec3<i32>(1, 0, 0)) - qAt(c - vec3<i32>(1, 0, 0)),
                    qAt(c + vec3<i32>(0, 1, 0)) - qAt(c - vec3<i32>(0, 1, 0)),
                    qAt(c + vec3<i32>(0, 0, 1)) - qAt(c - vec3<i32>(0, 0, 1))) / (2.0 * u.p0.x);
  let v = vel[idx];
  vel[idx] = vec4<f32>(v.xyz - g, v.w);
}`;

/** Remontée RK2 dans la grille fine (vitesse de la grille grossière). */
const TRACE_S = /* wgsl */`
fn traceS(p: vec3<f32>, sgn: f32) -> vec3<f32> {
  let hf = 0.5 * u.p0.x; let dt = u.p0.y * sgn;
  let v0 = sampleV(p * 0.5).xyz;
  let pm = p - 0.5 * dt * v0 / hf;
  return p - dt * sampleV(pm * 0.5).xyz / hf;
}
`;

/** 7a. MacCormack, prédiction : φ̂ = φ(remontée). */
export const SMOKE_FWD_WGSL = PRELUDE + /* wgsl */`
@group(0) @binding(1) var<storage, read> vel: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> src: array<f32>;
@group(0) @binding(3) var<storage, read_write> hat: array<f32>;
` + SAMPLE_V + sampleS('sampleSrc', 'src') + TRACE_S + MAIN_S + /* wgsl */`
  hat[idx] = sampleSrc(traceS(p, 1.0));
}`;

/** 7b. MacCormack, retour : φ̄ = φ̂(avancée). */
export const SMOKE_BACK_WGSL = PRELUDE + /* wgsl */`
@group(0) @binding(1) var<storage, read> vel: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> hat: array<f32>;
@group(0) @binding(3) var<storage, read_write> bar: array<f32>;
` + SAMPLE_V + sampleS('sampleHat', 'hat') + TRACE_S + MAIN_S + /* wgsl */`
  bar[idx] = sampleHat(traceS(p, -1.0));
}`;

/**
 * 7c. MacCormack, correction bornée : φ = φ̂ + ½(φ − φ̄), ramené entre les 8 valeurs qui entourent le point remonté
 * (pas de nouvel extremum). Décroissance, éponge, émission de suie à la sortie de la cheminée. Écrit dans le tampon de φ̄
 * (chaque fil ne lit que sa propre case de φ̄).
 */
export const SMOKE_FIX_WGSL = PRELUDE + /* wgsl */`
@group(0) @binding(1) var<storage, read> vel: array<vec4<f32>>;
@group(0) @binding(2) var<storage, read> src: array<f32>;
@group(0) @binding(3) var<storage, read> hat: array<f32>;
@group(0) @binding(4) var<storage, read_write> out: array<f32>;
` + SAMPLE_V + TRACE_S + SOURCE + MAIN_S + /* wgsl */`
  let pb = traceS(p, 1.0);
  let i = vec3<i32>(floor(pb - 0.5));
  var lo = 1e9; var hi = -1e9;
  for (var k = 0; k < 8; k++) {
    let q = i + vec3<i32>(k & 1, (k >> 1) & 1, (k >> 2) & 1);
    let s = select(0.0, src[iS(q)], insideS(q));
    lo = min(lo, s); hi = max(hi, s);
  }
  var s = clamp(hat[idx] + 0.5 * (src[idx] - out[idx]), lo, hi);
  s *= exp(-u.p1.w * u.p0.y);
  let n = vec3<f32>(nS());
  let edge = min(min(p.x, n.x - p.x), min(p.z, n.z - p.z));
  let sw = 2.0 * u.src2.w;
  s *= mix(0.9, 1.0, smoothstep(0.0, sw, edge));
  // Haut de la boîte : la fumée se dissipe sur son dernier tiers (jusqu'à 4 /s), elle n'atteint pas le plafond.
  let top = smoothstep(0.62, 1.0, p.y / n.y);
  s *= exp(-4.0 * top * top * u.p0.y);
  // Suie : un filet plus étroit que le jet, au centre de la cheminée ; bouffées lentes.
  let pc = p * 0.5;
  let a = sourceWeight(pc, u.flame.w, u.src.y);
  if (a > 0.0) {
    let t = u.src2.z;
    let puff = 0.65 + 0.35 * sin(t * 2.3 + 0.7 * sin(t * 0.9));
    s = max(s, u.src2.y * a * puff);
  }
  out[idx] = max(s, 0.0);
}`;

/**
 * 8. Lumière (grille grossière) : transmittance de chaque cellule vers le soleil, vers la flamme et vers le haut (lumière
 * ambiante du plafond du studio), par marche dans la fumée fine (lecture au plus proche, pas de 2 cellules fines).
 */
export const LIGHT_WGSL = PRELUDE + /* wgsl */`
@group(0) @binding(1) var<storage, read> smoke: array<f32>;
@group(0) @binding(2) var<storage, read_write> light: array<vec4<f32>>;
fn sAt(p: vec3<f32>) -> f32 { let q = vec3<i32>(floor(p)); return select(0.0, smoke[iS(q)], insideS(q)); }
fn march(p0: vec3<f32>, d: vec3<f32>, steps: i32) -> f32 {
  var od = 0.0;
  var p = p0 + d;
  let n = vec3<f32>(nS());
  for (var k = 0; k < steps; k++) {
    if (any(p < vec3<f32>(0.0)) || any(p > n)) { break; }
    od += sAt(p);
    p += d * 2.0;
  }
  return od * 2.0;
}
` + MAIN_V + /* wgsl */`
  let pf = p * 2.0;
  let k = u.keyDir.w * 0.5 * u.p0.x;
  let tk = exp(-k * march(pf, normalize(u.keyDir.xyz), 64));
  let toF = u.flame.xyz * 2.0 - pf;
  let lf = length(toF);
  let tf = exp(-k * march(pf, toF / max(lf, 1e-3), min(i32(lf * 0.5), 64)));
  let tu = exp(-k * march(pf, vec3<f32>(0.0, 1.0, 0.0), 48));
  light[idx] = vec4<f32>(tk, tf, tu, 0.0);
}`;

/**
 * 9. Volume lu par le rendu : fumée (fine), transmittances interpolées de la grille grossière. Le tampon de lumière est
 * lié sous le nom `vel` pour reprendre la lecture trilinéaire de la grille grossière.
 */
export const COMPOSITE_WGSL = PRELUDE + /* wgsl */`
@group(0) @binding(1) var<storage, read> smoke: array<f32>;
@group(0) @binding(2) var<storage, read> vel: array<vec4<f32>>;
@group(0) @binding(3) var volume: texture_storage_3d<rgba16float, write>;
` + SAMPLE_V + MAIN_S + /* wgsl */`
  let l = sampleV(p * 0.5);
  textureStore(volume, c, vec4<f32>(smoke[idx], l.x, l.y, l.z));
}`;

/** Remise à zéro d'un tampon (f32 ou vec4, compté en f32). */
export const CLEAR_WGSL = /* wgsl */`
@group(0) @binding(0) var<storage, read_write> buf: array<f32>;
@compute @workgroup_size(256) fn main(@builtin(global_invocation_id) gid: vec3<u32>) {
  if (gid.x < arrayLength(&buf)) { buf[gid.x] = 0.0; }
}`;
