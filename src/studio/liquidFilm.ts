// Film of liquid on a flat support (plinth top, floor): shallow water on a grid of "virtual pipes" (Mei et al. 2007;
// viscous variant after Dagenais et al. 2018). Depth per cell, velocity per face, volume exchanged through the faces with
// an outflow limiter, so no cell goes negative and the volume is conserved exactly. Thin films are braked by viscosity
// (Poiseuille, 3ν/h²); a contact line only advances once the edge is thicker than the liquid's resting depth, which stops
// a pool at a few millimetres like real beer on a table. Foam rides on the liquid and is carried by the same fluxes.
// Only tiles where the liquid moves are solved (and their neighbours): a settled pool costs nothing.

/** Resting depth of a pool (units, ~3.5 mm): a front thinner than this does not advance (contact angle, capillarity).
 * A spreading pool stops at about the lowest value met along its edge, ~3 mm. */
const ADVANCE = 0.014;
/** Spatial variation of the resting depth (surface heterogeneity): ragged, lobed contours instead of grid diamonds. */
const ADVANCE_VARIATION = 0.2;
/** A sharp edge holds more liquid before it runs over (Gibbs pinning). */
const EDGE_HOLD = 1.4;
/** Below this depth (units) a cell is dry for the contact line. */
const DRY = 1e-7;
/** Beer and water: ~1.5 mm²/s. */
const VISCOSITY = 1.5e-6;
/** Extra braking (1/s): contact-line dissipation, keeps a settled pool from sloshing. */
const DAMPING = 5;
/** Part of the impact speed that becomes radial spreading of the thin sheet under the jet. */
const RADIAL = 0.12;
/** Fastest film flow (units/s, ~40 cm/s): spreading sheets and gravity currents of a few millimetres stay below it. */
const MAX_SPEED = 1.6;
/** Change of depth (units, 5 µm) before the drawn surface follows the flow. */
const REDRAW = 2e-5;
/** Foam rides the surface, which runs 1.5 times faster than the film's mean flow (Poiseuille), but it holds still below
 * ~5 mm/s (yield stress of the bubble raft): it gathers at the advancing edge and stays heaped where the flow is slow. */
const FOAM_SURFACE = 1.5, FOAM_YIELD = 0.02;
/** The heap of foam at the impact spreads out in ~3 s. */
const FOAM_FRESH_LIFETIME = 3;
/** A wet trace stays darker for ~45 s after the liquid has left. */
const WET_LIFETIME = 45;
/** Overflow is collected per sector of the edge and released as drops of about 2 mm. */
const SECTORS = 64, DROP_VOLUME = 2e-6;
/** Tiles of 8 × 8 cells; one falls asleep once its faces stay slower than WAKE (units/s) for AWAKE steps. */
const TILE = 8, WAKE = 1e-3, AWAKE = 30;

export type FilmOptions = {
  y: number; half: number; n: number; metersPerUnit: number;
  /** Signed distance (units) from (x, z) to the support's boundary, positive on the support. */
  edge: (x: number, z: number) => number;
  /** Liquid crossing the support's boundary leaves it (plinth edge); otherwise the boundary is a wall. */
  spills: boolean;
  radius: number;
};
export type FilmOverflow = (x: number, z: number, nx: number, nz: number, speed: number, volume: number) => void;

/** Share of a cell's foam crossing a face that carries `share` of its liquid at velocity v; at most a quarter per face,
 * so a cell never gives more foam than it has. */
function carried(share: number, v: number): number {
  const speed = v < 0 ? -v : v;
  if (speed <= FOAM_YIELD) return 0;
  const s = share * FOAM_SURFACE * Math.min(1, (speed - FOAM_YIELD) / FOAM_YIELD);
  return s > 0.25 ? 0.25 : s < -0.25 ? -0.25 : s;
}
const hash = (i: number, j: number, k: number) => { const s = Math.sin(i * 127.1 + j * 311.7 + k * 74.7) * 43758.5453; return s - Math.floor(s); };
/** Smooth value noise in [0, 1] on the integer lattice. */
function valueNoise(x: number, z: number, k: number): number {
  const xi = Math.floor(x), zi = Math.floor(z), tx = x - xi, tz = z - zi;
  const sx = tx * tx * (3 - 2 * tx), sz = tz * tz * (3 - 2 * tz);
  const a = hash(xi, zi, k), b = hash(xi + 1, zi, k), c = hash(xi, zi + 1, k), d = hash(xi + 1, zi + 1, k);
  return a + (b - a) * sx + (c - a) * sz + (a - b - c + d) * sx * sz;
}

export class LiquidFilm {
  readonly y: number;
  readonly half: number;
  readonly n: number;
  readonly cell: number;
  readonly area: number;
  /** Depth (units) per cell, row-major j * n + i, cell centre at ((i + 0.5) cell − half, (j + 0.5) cell − half). */
  readonly h: Float64Array;
  /** Foam volume and its fresh (heaped) part per cell: visual markers carried by the liquid, not liquid mass. */
  readonly foam: Float64Array;
  readonly fresh: Float64Array;
  /** 1 under liquid, then fades once it has left. */
  readonly wet: Float32Array;
  readonly inside: Uint8Array;
  readonly edge: (x: number, z: number) => number;
  /** Cells that may hold anything, inclusive; empty when i1 < i0. */
  readonly box = { i0: 0, i1: -1, j0: 0, j1: -1 };
  /** Changes whenever the drawn state changes; `dirty`: cells changed since the last `takeDirty`. */
  version = 0;
  private readonly dirty = { i0: 0, i1: -1, j0: 0, j1: -1 };
  private readonly taken = { i0: 0, i1: -1, j0: 0, j1: -1 };
  private pending = 0;
  wetCells = 0;
  private readonly pin: Float32Array;
  /** Face velocities: u between (i − 1, j) and (i, j), index j * (n + 1) + i; w between (i, j − 1) and (i, j), j * n + i. */
  private readonly u: Float64Array;
  private readonly w: Float64Array;
  private readonly qu: Float64Array;
  private readonly qw: Float64Array;
  /** Foam and fresh foam carried through each face during a substep. */
  private readonly fu: Float64Array;
  private readonly fw: Float64Array;
  private readonly ru: Float64Array;
  private readonly rw: Float64Array;
  /** Face kinds: 0 closed (wall or outside), 1 between two cells of the support, 2 or 3 open edge with the support on the
   * lower or upper side. */
  private readonly ku: Uint8Array;
  private readonly kw: Uint8Array;
  private readonly scale: Float64Array;
  private readonly overflow = new Float64Array(SECTORS);
  private readonly overflowSpeed = new Float64Array(SECTORS);
  private readonly nu: number;
  /** Liquid runs over the boundary (plinth edge) instead of resting against it (wall). */
  readonly spills: boolean;
  private readonly radius: number;
  private readonly tiles: number;
  /** Steps left before a tile sleeps; tiles solved this substep (awake ones and their neighbours). */
  private readonly awake: Int16Array;
  private readonly solved: Uint8Array;
  private readonly list: Int32Array;
  private readonly tileSpeed: Float64Array;
  private count = 0;
  private slow = 0;
  private sinceAll = 0;
  private sinceFlow = 0;
  private fastest = 0;
  private deepest = 0;

  constructor(o: FilmOptions) {
    this.y = o.y; this.half = o.half; this.edge = o.edge; this.n = o.n; this.spills = o.spills; this.radius = o.radius;
    this.cell = 2 * o.half / o.n; this.area = this.cell * this.cell;
    this.nu = VISCOSITY / (o.metersPerUnit * o.metersPerUnit);
    const n = o.n, cells = n * n;
    this.h = new Float64Array(cells); this.foam = new Float64Array(cells); this.fresh = new Float64Array(cells);
    this.wet = new Float32Array(cells); this.inside = new Uint8Array(cells); this.pin = new Float32Array(cells);
    this.scale = new Float64Array(cells);
    const faces = (n + 1) * n;
    this.u = new Float64Array(faces); this.qu = new Float64Array(faces); this.fu = new Float64Array(faces); this.ru = new Float64Array(faces);
    this.w = new Float64Array(faces); this.qw = new Float64Array(faces); this.fw = new Float64Array(faces); this.rw = new Float64Array(faces);
    this.ku = new Uint8Array(faces); this.kw = new Uint8Array(faces);
    this.tiles = Math.ceil(n / TILE);
    const tiles = this.tiles * this.tiles;
    this.awake = new Int16Array(tiles); this.solved = new Uint8Array(tiles); this.list = new Int32Array(tiles);
    this.tileSpeed = new Float64Array(tiles);
    // Lobes of ~2 cm and ~6 mm (scene units are 25 cm).
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const k = j * n + i, x = (i + 0.5) * this.cell - o.half, z = (j + 0.5) * this.cell - o.half;
      this.inside[k] = o.edge(x, z) > 0 ? 1 : 0;
      const v = valueNoise(x / 0.08, z / 0.08, 1) * 0.65 + valueNoise(x / 0.025, z / 0.025, 2) * 0.35;
      this.pin[k] = ADVANCE * (1 + ADVANCE_VARIATION * (2 * v - 1));
    }
    const kind = (a: number, b: number) => a && b ? 1 : (a || b) && this.spills ? (a ? 2 : 3) : 0;
    for (let j = 0; j < n; j++) for (let i = 0; i <= n; i++)
      this.ku[j * (n + 1) + i] = kind(i > 0 ? this.inside[j * n + i - 1]! : 0, i < n ? this.inside[j * n + i]! : 0);
    for (let j = 0; j <= n; j++) for (let i = 0; i < n; i++)
      this.kw[j * n + i] = kind(j > 0 ? this.inside[(j - 1) * n + i]! : 0, j < n ? this.inside[j * n + i]! : 0);
  }

  get active(): boolean { return this.box.i1 >= this.box.i0; }
  /** Liquid on the support plus overflow not yet released as drops. */
  get volume(): number {
    const { i0, i1, j0, j1 } = this.box, n = this.n;
    let s = 0;
    for (let j = j0; j <= j1; j++) for (let k = j * n + i0, to = j * n + i1; k <= to; k++) s += this.h[k]!;
    s *= this.area;
    for (let i = 0; i < SECTORS; i++) s += this.overflow[i]!;
    return s;
  }

  clear(): void {
    this.h.fill(0); this.foam.fill(0); this.fresh.fill(0); this.wet.fill(0);
    this.u.fill(0); this.w.fill(0); this.overflow.fill(0); this.overflowSpeed.fill(0); this.awake.fill(0);
    this.box.i0 = this.box.j0 = 0; this.box.i1 = this.box.j1 = -1; this.wetCells = 0; this.version++;
    this.slow = this.sinceAll = this.sinceFlow = this.fastest = this.deepest = this.pending = 0;
    this.dirty.i0 = this.dirty.j0 = 0; this.dirty.i1 = this.dirty.j1 = -1;
  }

  /** Cells changed since the previous call (inclusive box, empty when i1 < i0); resets it. */
  takeDirty(): { i0: number; i1: number; j0: number; j1: number } {
    Object.assign(this.taken, this.dirty);
    this.dirty.i0 = this.dirty.j0 = 0; this.dirty.i1 = this.dirty.j1 = -1;
    return this.taken;
  }

  private touch(i0: number, i1: number, j0: number, j1: number): void {
    const d = this.dirty;
    if (d.i1 < d.i0) { d.i0 = i0; d.i1 = i1; d.j0 = j0; d.j1 = j1; return; }
    if (i0 < d.i0) d.i0 = i0; if (i1 > d.i1) d.i1 = i1; if (j0 < d.j0) d.j0 = j0; if (j1 > d.j1) d.j1 = j1;
  }

  private grow(i: number, j: number): void {
    const b = this.box, n = this.n;
    const i0 = Math.max(0, i - 1), i1 = Math.min(n - 1, i + 1), j0 = Math.max(0, j - 1), j1 = Math.min(n - 1, j + 1);
    if (b.i1 < b.i0) { b.i0 = i0; b.i1 = i1; b.j0 = j0; b.j1 = j1; return; }
    b.i0 = Math.min(b.i0, i0); b.i1 = Math.max(b.i1, i1); b.j0 = Math.min(b.j0, j0); b.j1 = Math.max(b.j1, j1);
  }

  /** Nearest cell of the support to (x, z). */
  private nearestInside(x: number, z: number): number {
    const n = this.n, ci = Math.floor((x + this.half) / this.cell), cj = Math.floor((z + this.half) / this.cell);
    for (let r = 0; r < n; r++) {
      let best = -1, distance = Infinity;
      for (let j = cj - r; j <= cj + r; j++) for (let i = ci - r; i <= ci + r; i++) {
        if (i < 0 || j < 0 || i >= n || j >= n || (Math.abs(i - ci) !== r && Math.abs(j - cj) !== r)) continue;
        const k = j * n + i;
        if (!this.inside[k]) continue;
        const d = ((i + 0.5) * this.cell - this.half - x) ** 2 + ((j + 0.5) * this.cell - this.half - z) ** 2;
        if (d < distance) { distance = d; best = k; }
      }
      if (best >= 0) return best;
    }
    return 0;
  }

  /** Volume landing at (x, z) with horizontal velocity (vx, vz) and impact speed `speed`; spread over the 4 nearest cells. */
  deposit(x: number, z: number, volume: number, foam: number, vx: number, vz: number, speed: number): void {
    const n = this.n, fx = (x + this.half) / this.cell - 0.5, fz = (z + this.half) / this.cell - 0.5;
    const i = Math.floor(fx), j = Math.floor(fz), tx = fx - i, tz = fz - j;
    const targets: [number, number, number][] = [];
    let total = 0;
    for (const [di, dj, weight] of [[0, 0, (1 - tx) * (1 - tz)], [1, 0, tx * (1 - tz)], [0, 1, (1 - tx) * tz], [1, 1, tx * tz]] as const) {
      const a = i + di, b = j + dj;
      if (a < 0 || b < 0 || a >= n || b >= n || !this.inside[b * n + a] || weight <= 0) continue;
      targets.push([a, b, weight]); total += weight;
    }
    if (total <= 0) { const k = this.nearestInside(x, z); targets.length = 0; targets.push([k % n, Math.floor(k / n), 1]); total = 1; }
    for (const [a, b, weight] of targets) {
      const k = b * n + a, dv = volume * weight / total, m = this.h[k]! * this.area, blend = dv / (m + dv);
      // Faces of the cell take the impact's horizontal velocity plus a radial push away from the impact point.
      const cx = (a + 0.5) * this.cell - this.half, cz = (b + 0.5) * this.cell - this.half;
      const push = (face: Float64Array, index: number, along: number, offset: number) => {
        const target = along + RADIAL * speed * Math.sign(offset);
        face[index] = face[index]! + (target - face[index]!) * blend;
      };
      push(this.u, b * (n + 1) + a, vx, cx - this.cell / 2 - x); push(this.u, b * (n + 1) + a + 1, vx, cx + this.cell / 2 - x);
      push(this.w, b * n + a, vz, cz - this.cell / 2 - z); push(this.w, (b + 1) * n + a, vz, cz + this.cell / 2 - z);
      this.h[k] = this.h[k]! + dv / this.area;
      this.foam[k] = this.foam[k]! + foam * weight / total; this.fresh[k] = this.fresh[k]! + foam * weight / total;
      this.grow(a, b); this.touch(a, a, b, b);
      this.deepest = Math.max(this.deepest, this.h[k]!);
      this.awake[Math.floor(b / TILE) * this.tiles + Math.floor(a / TILE)] = AWAKE;
    }
    this.version++;
  }

  /** One fixed step. `onOverflow` receives drops leaving the support over its edge. */
  step(dt: number, gravity: number, foamLifetime: number, onOverflow: FilmOverflow): void {
    if (!this.active) return;
    let changed = 0;
    if (this.gather()) {
      // Gravity waves and the flow itself cross at most 0.6 cell per substep (speeds of the previous step; the outflow
      // limiter keeps it stable).
      const fastest = Math.sqrt(gravity * this.deepest) + this.fastest;
      const substeps = Math.min(8, Math.max(1, Math.ceil(fastest * dt / (0.6 * this.cell))));
      this.fastest = this.deepest = 0;
      for (let s = 0; s < substeps; s++) changed += this.substep(dt / substeps, gravity);
      for (let t = 0; t < this.awake.length; t++) {
        if (!this.solved[t]) continue;
        if (this.tileSpeed[t]! > WAKE) this.awake[t] = AWAKE;
        else if (this.awake[t]! > 0 && --this.awake[t]! === 0) this.still(t);
      }
    }
    for (let k = 0; k < SECTORS; k++) {
      if (this.overflow[k]! < DROP_VOLUME) continue;
      const a = (k + 0.5) / SECTORS * 2 * Math.PI, c = Math.cos(a), sn = Math.sin(a), r = this.radius + 0.004;
      onOverflow(c * r, sn * r, c, sn, this.overflowSpeed[k]!, this.overflow[k]!);
      this.overflow[k] = 0; this.overflowSpeed[k] = 0;
    }
    // Slow changes 20 times a second: foam drains, its heap settles, wet traces fade, the box shrinks to what remains;
    // they are drawn 4 times a second, the flow (at most 30 times a second) once it has moved enough.
    this.slow += dt; this.sinceAll += dt; this.sinceFlow += dt; this.pending += changed;
    if (this.slow >= 0.05 - 1e-9) { this.fade(this.slow, foamLifetime); this.slow = 0; }
    if (this.sinceAll >= 0.25 - 1e-9) {
      const b = this.box; if (b.i1 >= b.i0) this.touch(b.i0, b.i1, b.j0, b.j1);
      this.version++; this.pending = this.sinceAll = this.sinceFlow = 0;
    } else if (this.pending > REDRAW && this.sinceFlow >= 1 / 30 - 1e-9) { this.version++; this.pending = this.sinceFlow = 0; }
  }

  /** Tiles to solve: awake ones and their neighbours. False when the whole film is at rest. */
  private gather(): boolean {
    const nt = this.tiles, { awake, solved, list } = this;
    solved.fill(0);
    let any = false;
    for (let t = 0; t < awake.length; t++) {
      if (awake[t]! <= 0) continue;
      any = true;
      const tx = t % nt, ty = (t - tx) / nt;
      for (let y = Math.max(0, ty - 1); y <= Math.min(nt - 1, ty + 1); y++)
        for (let x = Math.max(0, tx - 1); x <= Math.min(nt - 1, tx + 1); x++) solved[y * nt + x] = 1;
    }
    let count = 0;
    for (let t = 0; t < solved.length; t++) if (solved[t]) list[count++] = t;
    this.count = count;
    return any;
  }

  /** A tile falls asleep: its faces stop. */
  private still(t: number): void {
    const n = this.n, nt = this.tiles, tx = t % nt, ty = (t - tx) / nt;
    for (let j = ty * TILE; j < Math.min(n, ty * TILE + TILE); j++) for (let i = tx * TILE; i < Math.min(n, tx * TILE + TILE); i++) {
      this.u[j * (n + 1) + i] = 0; this.w[j * n + i] = 0;
    }
  }

  private fade(dt: number, foamLifetime: number): void {
    const n = this.n, { h, foam, fresh, wet } = this;
    const drain = Math.exp(-dt / foamLifetime), settle = Math.exp(-dt / FOAM_FRESH_LIFETIME), dry = Math.exp(-dt / WET_LIFETIME);
    const { i0, i1, j0, j1 } = this.box;
    let a0 = n, a1 = -1, b0 = n, b1 = -1, wetCells = 0;
    for (let j = j0; j <= j1; j++) for (let i = i0, k = j * n + i0; i <= i1; i++, k++) {
      let f = foam[k]! * drain;
      if (f < 1e-14) f = 0;
      foam[k] = f; fresh[k] = f > 0 ? fresh[k]! * drain * settle : 0;
      const d = h[k]!;
      if (d > 1e-5) { wet[k] = 1; wetCells++; }
      else if (wet[k]! > 0) { const v = wet[k]! * dry; wet[k] = v < 1e-3 ? 0 : v; }
      if (d > 0 || wet[k]! > 0 || f > 0) { if (i < a0) a0 = i; if (i > a1) a1 = i; if (j < b0) b0 = j; b1 = j; }
    }
    this.wetCells = wetCells;
    const b = this.box;
    if (a1 < a0) { b.i0 = b.j0 = 0; b.i1 = b.j1 = -1; }
    else { b.i0 = Math.max(0, a0 - 1); b.i1 = Math.min(n - 1, a1 + 1); b.j0 = Math.max(0, b0 - 1); b.j1 = Math.min(n - 1, b1 + 1); }
  }

  /** Velocity on one face from the depths on both sides (kind: see `ku`); returns the new velocity. */
  private face(v: number, kind: number, ha: number, hb: number, pa: number, pb: number, sub: number, gravity: number): number {
    if (ha <= DRY && hb <= DRY) return 0;
    v -= sub * gravity * (hb - ha) / this.cell;
    // Contact line: liquid enters a dry cell (or leaves over the edge) only from a cell deeper than its resting depth.
    if (v > 0 && hb <= DRY && (kind === 3 || ha < pa * (kind === 2 ? EDGE_HOLD : 1))) return 0;
    if (v < 0 && ha <= DRY && (kind === 2 || hb < pb * (kind === 3 ? EDGE_HOLD : 1))) return 0;
    const depth = Math.max(0.5 * (ha + hb), 2e-4);
    v /= 1 + sub * (DAMPING + 3 * this.nu / (depth * depth));
    const limit = Math.min(MAX_SPEED, 0.6 * this.cell / sub);
    v = v > limit ? limit : v < -limit ? -limit : v;
    const deep = ha > hb ? ha : hb;
    if (deep > this.deepest) this.deepest = deep;
    return v;
  }

  private substep(sub: number, gravity: number): number {
    const n = this.n, n1 = n + 1, nt = this.tiles;
    const { h, u, w, qu, qw, ku, kw, pin, scale, foam, fresh, fu, fw, ru, rw, inside, area, cell, solved, list, tileSpeed } = this;
    const b = this.box;
    let changed = 0, d0 = n, d1 = -1, e0 = n, e1 = -1;
    // Each tile owns the faces on its low sides; those on its high sides too where the next tile is not solved. A face
    // between a solved and an unsolved tile stays closed for this substep (both sides at rest).
    for (let pass = 0; pass < 4; pass++) for (let l = 0; l < this.count; l++) {
      const t = list[l]!, tx = t % nt, ty = (t - tx) / nt;
      const x0 = tx * TILE, x1 = Math.min(n, x0 + TILE) - 1, y0 = ty * TILE, y1 = Math.min(n, y0 + TILE) - 1;
      const leftOpen = tx === 0 || solved[t - 1] === 1, rightOwned = tx === nt - 1 || !solved[t + 1];
      const rightOpen = tx === nt - 1, downOpen = ty === 0 || solved[t - nt] === 1;
      const upOwned = ty === nt - 1 || !solved[t + nt], upOpen = ty === nt - 1;
      const iu1 = rightOwned ? x1 + 1 : x1, jw1 = upOwned ? y1 + 1 : y1;
      if (pass === 0) {
        // 1. Face velocities and volume fluxes (upwind depth).
        let fastest = 0;
        for (let j = y0; j <= y1; j++) for (let i = x0, f = j * n1 + x0, c = j * n + x0; i <= iu1; i++, f++, c++) {
          const kind = ku[f]!;
          if (kind === 0 || (i === x0 && !leftOpen) || (i === x1 + 1 && !rightOpen)) { u[f] = qu[f] = 0; continue; }
          const ha = kind === 3 ? 0 : h[c - 1]!, hb = kind === 2 ? 0 : h[c]!;
          const v = this.face(u[f]!, kind, ha, hb, kind === 3 ? 0 : pin[c - 1]!, kind === 2 ? 0 : pin[c]!, sub, gravity);
          u[f] = v; qu[f] = v * (v > 0 ? ha : hb) * cell * sub;
          const s = v < 0 ? -v : v; if (s > fastest) fastest = s;
        }
        for (let j = y0; j <= jw1; j++) for (let i = x0, f = j * n + x0; i <= x1; i++, f++) {
          const kind = kw[f]!;
          if (kind === 0 || (j === y0 && !downOpen) || (j === y1 + 1 && !upOpen)) { w[f] = qw[f] = 0; continue; }
          const ha = kind === 3 ? 0 : h[f - n]!, hb = kind === 2 ? 0 : h[f]!;
          const v = this.face(w[f]!, kind, ha, hb, kind === 3 ? 0 : pin[f - n]!, kind === 2 ? 0 : pin[f]!, sub, gravity);
          w[f] = v; qw[f] = v * (v > 0 ? ha : hb) * cell * sub;
          const s = v < 0 ? -v : v; if (s > fastest) fastest = s;
        }
        tileSpeed[t] = fastest;
        if (fastest > this.fastest) this.fastest = fastest;
      } else if (pass === 1) {
        // 2. Outflow limiter: a cell gives at most what it holds.
        for (let j = y0; j <= y1; j++) for (let i = x0, k = j * n + x0, f = j * n1 + x0; i <= x1; i++, k++, f++) {
          const left = qu[f]!, right = qu[f + 1]!, down = qw[k]!, up = qw[k + n]!;
          const out = (left < 0 ? -left : 0) + (right > 0 ? right : 0) + (down < 0 ? -down : 0) + (up > 0 ? up : 0);
          const held = h[k]! * area;
          scale[k] = out > held ? held / out : 1;
        }
      } else if (pass === 2) {
        // 3. Limited fluxes and the foam they carry (from the upwind cell); a face to the outside feeds the overflow.
        for (let j = y0; j <= y1; j++) for (let i = x0, f = j * n1 + x0, c = j * n + x0; i <= iu1; i++, f++, c++) {
          let q = qu[f]!;
          if (q === 0) { fu[f] = ru[f] = 0; continue; }
          const from = q > 0 ? c - 1 : c;
          q *= scale[from]!; qu[f] = q;
          const r = carried(q / (h[from]! * area), u[f]!);
          fu[f] = foam[from]! * r; ru[f] = fresh[from]! * r;
          if ((ku[f] === 2 && q > 0) || (ku[f] === 3 && q < 0)) this.spill(i * cell - this.half, (j + 0.5) * cell - this.half, q < 0 ? -q : q, u[f]!);
        }
        for (let j = y0; j <= jw1; j++) for (let i = x0, f = j * n + x0; i <= x1; i++, f++) {
          let q = qw[f]!;
          if (q === 0) { fw[f] = rw[f] = 0; continue; }
          const from = q > 0 ? f - n : f;
          q *= scale[from]!; qw[f] = q;
          const r = carried(q / (h[from]! * area), w[f]!);
          fw[f] = foam[from]! * r; rw[f] = fresh[from]! * r;
          if ((kw[f] === 2 && q > 0) || (kw[f] === 3 && q < 0)) this.spill((i + 0.5) * cell - this.half, j * cell - this.half, q < 0 ? -q : q, w[f]!);
        }
      } else {
        // 4. Each cell of the support gains what flows in and loses what flows out.
        for (let j = y0; j <= y1; j++) for (let i = x0, k = j * n + x0, f = j * n1 + x0; i <= x1; i++, k++, f++) {
          if (!inside[k]) continue;
          const dv = qu[f]! - qu[f + 1]! + qw[k]! - qw[k + n]!;
          if (dv === 0) continue;
          const change = dv < 0 ? -dv : dv;
          if (change > changed) changed = change;
          const d = h[k]! + dv / area;
          h[k] = d > 0 ? d : 0;
          const df = foam[k]! + fu[f]! - fu[f + 1]! + fw[k]! - fw[k + n]!, dr = fresh[k]! + ru[f]! - ru[f + 1]! + rw[k]! - rw[k + n]!;
          foam[k] = df > 0 ? df : 0; fresh[k] = dr > 0 ? dr : 0;
          if (d > 0) { if (i < b.i0) b.i0 = i; if (i > b.i1) b.i1 = i; if (j < b.j0) b.j0 = j; if (j > b.j1) b.j1 = j; }
          if (i < d0) d0 = i; if (i > d1) d1 = i; if (j < e0) e0 = j; if (j > e1) e1 = j;
        }
      }
    }
    if (d1 >= d0) this.touch(d0, d1, e0, e1);
    return changed / area;
  }

  private spill(x: number, z: number, volume: number, speed: number): void {
    const sector = Math.floor((Math.atan2(z, x) / (2 * Math.PI) + 1) * SECTORS) % SECTORS;
    this.overflow[sector] = this.overflow[sector]! + volume;
    this.overflowSpeed[sector] = Math.max(this.overflowSpeed[sector]!, Math.abs(speed));
  }
}
