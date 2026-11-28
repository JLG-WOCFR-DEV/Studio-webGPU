import { CylinderGeometry, DoubleSide, Mesh, MeshPhysicalNodeMaterial, MeshStandardNodeMaterial, PlaneGeometry, Vector3 } from 'three/webgpu';
import { color, fwidth, max, mix, sin, uv, vec2 } from 'three/tsl';
import { PEDESTAL, type DecorContext, type DecorParts } from './decor.js';

export interface ClothCorners {
  mesh: Mesh;
  vertices: readonly [number, number];
  pull(corner: number, local: Vector3): void;
  release(corner: number): void;
}

export function checkeredCloth({ socleTop }: DecorContext): DecorParts {
  const columns = 64, rows = 48;
  const g = new PlaneGeometry(1, 1, columns, rows);
  const pos = g.getAttribute('position'), coords = g.getAttribute('uv');
  const pleats = new Float32Array(pos.count);
  for (let i = 0; i < pos.count; i++) {
    const s = coords.getX(i), u = s * 2 - 1, drop = 1 - coords.getY(i);
    const phase = u * 8 + drop * 2;
    pleats[i] = phase;
    pos.setXYZ(i, u * (0.72 + 0.42 * drop), 1.45 - drop * 1.32 - 0.30 * u * u,
      (0.055 + drop * 0.11) * Math.sin(phase));
  }
  g.computeVertexNormals();
  const rest = Float32Array.from(pos.array);
  const mat = new MeshPhysicalNodeMaterial({ side: DoubleSide, roughness: 0.65, sheen: 0.35, sheenColor: '#bbb9d9' });
  const wave = sin(uv().mul(vec2(10, 7)).mul(Math.PI));
  const edge = max(fwidth(wave), vec2(0.001));
  const bands = wave.div(edge).clamp(-1, 1);
  mat.colorNode = mix(color('#2732ad'), color('#f4eddb'), bands.x.mul(bands.y).mul(0.5).add(0.5));
  const cloth = new Mesh(g, mat);
  cloth.name = 'tissu-damier';
  cloth.castShadow = cloth.receiveShadow = true;
  cloth.position.set(-0.18, socleTop + 0.03, -0.42);
  cloth.userData.dynamicLightmap = true;
  // Grille de masses couplées. Les déplacements sont relatifs au drapé au repos.
  // Le maillage de rendu interpole quatre cellules, avec les mêmes UV pour toute la trajectoire.
  const nx = 17, ny = 13, count = nx * ny;
  const field = new Float32Array(count * 3), speed = new Float32Array(count * 3);
  const reduced = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
  const pins = [(ny - 1) * nx, count - 1];
  let held = -1, releaseTime = 2, accumulator = 0;
  function integrate(h: number) {
    const damping = Math.exp(-(reduced?.matches ? 16 : 5.2) * h);
    for (let n = nx; n < count; n++) {
      if (n === held) continue;
      const x = n % nx;
      const left = x > 0 ? n - 1 : n, right = x < nx - 1 ? n + 1 : n;
      const down = n + nx < count ? n + nx : n;
      const twist = field[down * 3]! - field[(n - nx) * 3]!
        + field[right * 3 + 1]! - field[left * 3 + 1]!;
      const bend = 95 * twist * Math.cos(8 * (2 * x / (nx - 1) - 1) + 2 * Math.floor(n / nx) / (ny - 1));
      for (let k = 0; k < 3; k++) {
        const j = n * 3 + k, d = field[j]!;
        const across = field[left * 3 + k]! + field[right * 3 + k]! - 2 * d;
        const along = field[(n - nx) * 3 + k]! + field[down * 3 + k]! - 2 * d;
        speed[j] = (speed[j]! + h * (640 * across + 870 * along - 12 * d + (k === 2 ? bend : 0))) * damping;
      }
    }
    for (let j = 3 * nx; j < field.length; j++) field[j] = field[j]! + h * speed[j]!;
  }
  const clothCorners: ClothCorners = {
    mesh: cloth, vertices: [rows * (columns + 1), pos.count - 1],
    pull(corner, local) {
      held = pins[corner]!;
      const j = this.vertices[corner]! * 3, k = held * 3;
      field[k] = Math.max(-0.48, Math.min(0.48, local.x - rest[j]!));
      field[k + 1] = Math.max(-0.09, Math.min(0.54, local.y - rest[j + 1]!));
      field[k + 2] = Math.max(-0.08, Math.min(0.19, local.z - rest[j + 2]!));
      speed.fill(0, k, k + 3);
      releaseTime = 0;
    },
    release() { held = -1; releaseTime = 0; },
  };
  const plaster = () => new MeshStandardNodeMaterial({ color: '#e8e2d8', roughness: 0.88 });
  return {
    wall: plaster(), floor: plaster(), extras: [cloth], clothCorners,
    pedestal: { geometry: new CylinderGeometry(0.30, 0.30, PEDESTAL.height, 64), material: plaster() },
    update(dt) {
      if (held < 0 && releaseTime >= 1.75) return false;
      if (held < 0) releaseTime += dt;
      accumulator += Math.min(dt, 0.25);
      const h = 1 / 120;
      while (accumulator + 1e-9 >= h) { integrate(h); accumulator -= h; }
      if (releaseTime >= 1.75) { field.fill(0); speed.fill(0); }
      for (let i = 0; i < pos.count; i++) {
        const x = (i % (columns + 1)) / 4, y = Math.floor(i / (columns + 1)) / 4;
        const ix = Math.min(nx - 2, Math.floor(x)), iy = Math.min(ny - 2, Math.floor(y));
        const a = (iy * nx + ix) * 3, b = a + nx * 3, fx = x - ix, fy = y - iy;
        const j = 3 * i;
        for (let k = 0; k < 3; k++) {
          const d = (field[a+k]! * (1-fx) + field[a+3+k]! * fx) * (1-fy)
            + (field[b+k]! * (1-fx) + field[b+3+k]! * fx) * fy;
          pos.array[j+k] = rest[j+k]! + d;
        }
        // Le cisaillement incline les plis. Cette composante s'annule aux coins et à la tringle.
        const envelope = Math.sin(Math.PI * x / (nx - 1)) * y / (ny - 1);
        const shear = (field[b]! - field[a]!) + (field[a+4]! - field[a+1]!);
        const phase = pleats[i]!;
        pos.array[j+2] = pos.array[j+2]! + 0.16 * envelope * (Math.sin(phase + 14 * shear) - Math.sin(phase));
      }
      pos.needsUpdate = true;
      g.computeVertexNormals();
      g.computeBoundingSphere();
      if (g.boundingBox) g.computeBoundingBox();
      return true;
    },
  };
}
