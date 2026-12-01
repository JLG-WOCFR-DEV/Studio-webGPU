import {
  Color, Float32BufferAttribute, Group, LatheGeometry, Mesh, MeshPhysicalNodeMaterial, MeshSSSNodeMaterial, Vector2, Vector3,
  type Texture,
} from 'three/webgpu';
import { attribute, float, mx_noise_float, positionLocal, uniform } from 'three/tsl';

const CAKES = {
  'gateau-flan': { label: 'Flan caramel', color: '#f5bc63', scatter: '#ffac50', glaze: '#b04e1b',
    flutes: 0, size: 0.29, height: 0.29, transmission: 0.16, roughness: 0.27, softness: 1.65 },
  'gateau-framboise': { label: 'Gelée framboise', color: '#ba2648', scatter: '#ff305c', glaze: '#901835',
    flutes: 10, size: 0.31, height: 0.24, transmission: 0.43, roughness: 0.19, softness: 1 },
  'gateau-citron': { label: 'Panna cotta citron', color: '#ffdf9a', scatter: '#ffc36c', glaze: '#e49925',
    flutes: 16, size: 0.27, height: 0.26, transmission: 0.10, roughness: 0.32, softness: 0.62 },
} as const;
export type CakeId = keyof typeof CAKES;
export const CAKE_OBJECTS = Object.entries(CAKES).map(([id, cake]) => ({ id: id as CakeId, label: cake.label }));

const SEGMENTS = 120;
const BASE = 0.025;
const tau = Math.PI * 2;

function lathe(profile: readonly (readonly [number, number])[]) {
  return new LatheGeometry(profile.map(([r, y]) => new Vector2(r, y)), SEGMENTS);
}

export class Cake {
  readonly group = new Group();
  readonly body: Mesh<LatheGeometry, MeshSSSNodeMaterial>;
  readonly height: number;
  readonly softFlan: boolean;
  private readonly scattering = uniform(1);
  private readonly surfaces: { mesh: Mesh; rest: Float32Array; normals: Float32Array; dripWeights?: Float32Array }[] = [];
  private readonly swing = new Vector3();
  private readonly speed = new Vector3();
  private readonly target = new Vector3();
  private flow = 0;
  private readonly bodyRadius: number;
  private readonly softness: number;
  private active = false;
  get gripping() { return this.target.lengthSq() > 0; }
  get moving() { return this.active; }

  constructor(id: CakeId) {
    const spec = CAKES[id];
    this.group.name = spec.label;
    this.height = spec.height + BASE;
    this.softness = spec.softness;
    this.softFlan = id === 'gateau-flan';
    this.bodyRadius = spec.size;

    const porcelain = new MeshPhysicalNodeMaterial({ color: '#eee8db', roughness: 0.22, clearcoat: 0.38, clearcoatRoughness: 0.2 });
    const plate = new Mesh(lathe([[0, .003], [.37,.003], [.41,.008], [.445,.022],
      [.45,.031], [.445,.036], [.421,.035], [.375,.024], [0,.024]]), porcelain);
    plate.name = 'Assiette en porcelaine';
    plate.receiveShadow = true;
    plate.castShadow = true;
    this.group.add(plate);

    const gel = new MeshSSSNodeMaterial({ color: spec.color, roughness: spec.roughness, ior: 1.36,
      transmission: spec.transmission, thickness: spec.size * 0.63, attenuationColor: new Color(spec.color),
      attenuationDistance: spec.size * 1.5, clearcoat: 0.24, clearcoatRoughness: 0.23 });
    // Éclairage direct diffusé dans le gel. La silhouette transmet davantage que le cœur épais.
    gel.thicknessColorNode = uniform(new Color(spec.scatter)).mul(this.scattering);
    gel.thicknessDistortionNode = float(0.23);
    gel.thicknessAmbientNode = float(0.035);
    gel.thicknessAttenuationNode = float(0.48);
    gel.thicknessPowerNode = float(3.2);
    gel.thicknessScaleNode = float(1.45);
    gel.roughnessNode = mx_noise_float(positionLocal.mul(285)).mul(0.052).add(spec.roughness);

    const radius = (fraction: number) => spec.size * (1 - 0.19 * fraction);
    const relief = (theta: number, y: number) => spec.flutes
      ? 1 + (0.047 * Math.cos(spec.flutes * theta) + 0.007 * Math.cos(spec.flutes * theta * 2)) * (0.8 - 0.3 * y)
      : 1 + 0.005 * Math.sin(theta * 4 + y) + 0.003 * Math.sin(theta * 7 - y);
    const h = spec.height;
    const profile: [number, number][] = [[0, BASE], [radius(0) * 0.9, BASE],
      [radius(0) * 0.97, BASE + h * .012], [radius(0.03), BASE + h * .036]];
    for (let i = 1; i <= 25; i++) {
      const t = 0.036 + (0.884 * i) / 25;
      profile.push([radius(t), BASE + h * t]);
    }
    profile.push([radius(.94) * .996, BASE + h * .957], [radius(.97) * .971, BASE + h * .982],
      [radius(1) * .91, BASE + h * .997], [radius(1) * .71, BASE + h], [0, BASE + h]);
    const shell = lathe(profile);
    const positions = shell.getAttribute('position');
    for (let i = 0; i < positions.count; i++) {
      const x = positions.getX(i), y = positions.getY(i), z = positions.getZ(i);
      const scale = relief(Math.atan2(x, z), (y - BASE) / h);
      positions.setXYZ(i, x * scale, y, z * scale);
    }
    this.body = new Mesh(shell, gel);
    this.body.name = spec.label;
    this.addSurface(this.body, profile.length);

    const syrup = new MeshPhysicalNodeMaterial({ color: spec.glaze, roughness: 0.16, ior: 1.43,
      clearcoat: 0.72, clearcoatRoughness: 0.13 });
    if (this.softFlan) {
      const filmDepth = attribute<'float'>('caramelDepth');
      syrup.thicknessNode = filmDepth;
      syrup.transmissionNode = float(0.82).sub(filmDepth.mul(15)).max(0.33);
      syrup.attenuationColor.set('#e77823');
      syrup.attenuationDistance = 0.028;
      syrup.roughnessNode = mx_noise_float(positionLocal.mul(66)).mul(0.032).add(0.128);
    }
    const crownProfile = Array.from({ length: 19 }, (_, i) => [1, i / 18] as [number, number]);
    crownProfile.push([.977,.979], [.944,.996], [.885,1.005], [.7,1.008], [0,1.008]);
    // Chaque coulure a sa propre longueur. Le sommet reste arrondi et continu.
    const crown = lathe(crownProfile);
    const glazing = crown.getAttribute('position');
    const filmDepth = new Float32Array(glazing.count);
    const dripWeights = new Float32Array(glazing.count);
    for (let j = 0; j <= SEGMENTS; j++) {
      const theta = j / SEGMENTS * tau;
      const wave = Math.sin(5 * theta + .48 * Math.sin(theta * 3));
      const drip = this.softFlan ? .60 - .37 * Math.pow((wave + 1) / 2, 3) + .065 * Math.sin(3 * theta + 1.2)
        : .53 + .14 * Math.sin(6 * theta + .38 * Math.sin(theta * 3)) + .074 * Math.sin(9 * theta + 1.2);
      const edge = id === 'gateau-flan' ? drip : .85 + .19 * (drip - .53);
      for (let k = 0; k < crownProfile.length; k++) {
        const [scale, fraction] = crownProfile[k]!;
        const t = k < 19 ? edge + (.92 - edge) * fraction : fraction;
        const lip = this.softFlan ? 0.0014 + 0.006 * Math.min(1, fraction * 7) : k === 0 ? 0.0015 : 0.0045;
        const index = j * crownProfile.length + k;
        filmDepth[index] = k === 0 ? 0.003 : 0.006 + 0.021 * fraction;
        dripWeights[index] = k < 19 ? (1 - fraction) ** 2 * (.18 + .82 * ((wave + 1) / 2) ** 2) : 0;
        const r = (radius(t) + lip) * scale * relief(theta, t);
        glazing.setXYZ(index, Math.sin(theta) * r, BASE + h * t, Math.cos(theta) * r);
      }
    }
    if (this.softFlan) crown.setAttribute('caramelDepth', new Float32BufferAttribute(filmDepth, 1));
    const topping = new Mesh(crown, syrup);
    topping.name = 'Nappage';
    this.addSurface(topping, crownProfile.length, this.softFlan ? dripWeights : undefined);

    const pool = new Mesh(lathe([[spec.size*1.15,.025],[spec.size*1.14,.0265],
      [spec.size*1.10,.026],[spec.size*.98,.026],[0,.0245]]), syrup);
    const film = pool.geometry.getAttribute('position');
    for (let i = 0; i < film.count; i++) {
      const x = film.getX(i), z = film.getZ(i), a = Math.atan2(x, z);
      const s = 1 + .047 * Math.sin(3 * a) + .032 * Math.cos(5 * a + .2);
      film.setXYZ(i, x * s, film.getY(i), z * s);
    }
    if (this.softFlan) {
      const depth = Float32Array.from({ length: film.count }, (_, i) => [0.002, 0.004, 0.007, 0.014, 0.018][i % 5]!);
      pool.geometry.setAttribute('caramelDepth', new Float32BufferAttribute(depth, 1));
    }
    pool.geometry.computeVertexNormals();
    pool.name = 'Coulis sur l’assiette';
    pool.receiveShadow = true;
    this.group.add(pool);
  }

  private addSurface(mesh: Mesh, rings: number, dripWeights?: Float32Array) {
    const geometry = mesh.geometry;
    this.smoothSurface(mesh, rings);
    const normals = geometry.getAttribute('normal');
    const rest = Float32Array.from(geometry.getAttribute('position').array);
    this.surfaces.push({ mesh, rest, normals: Float32Array.from(normals.array), dripWeights });
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private smoothSurface(mesh: Mesh, rings: number) {
    mesh.geometry.computeVertexNormals();
    const normals = mesh.geometry.getAttribute('normal');
    const n = new Vector3(), other = new Vector3();
    // La couture de la surface de révolution partage la même normale des deux côtés.
    for (let j = 0; j < rings; j++) {
      const k = SEGMENTS * rings + j;
      n.fromBufferAttribute(normals, j).add(other.fromBufferAttribute(normals, k)).normalize();
      normals.setXYZ(j, n.x, n.y, n.z);
      normals.setXYZ(k, n.x, n.y, n.z);
    }
  }

  setEnvironment(map: Texture) {
    const materials = new Set(this.group.children.map(o => (o as Mesh).material as MeshPhysicalNodeMaterial));
    for (const material of materials) material.envMap = map;
  }

  setScattering(enabled: boolean) { this.scattering.value = enabled ? 1 : 0; }

  tap(direction: Vector3) {
    this.speed.x += direction.x * 0.51 * this.softness;
    this.speed.z += direction.z * 0.51 * this.softness;
    this.speed.y -= 0.39 * this.softness;
    this.speed.clampLength(0, 0.85);
    this.active = true;
  }

  press(offset: Vector3) {
    this.target.set(offset.x * 0.75, -0.035 + offset.y * 0.62, offset.z * 0.75);
    this.target.y = Math.min(0.025, Math.max(-0.09, this.target.y));
    this.target.clampLength(0, 0.12);
    this.active = true;
  }

  release() { this.target.set(0, 0, 0); }

  update(dt: number): boolean {
    if (!this.active || dt <= 0) return false;
    const decay = this.softFlan ? 3.4 : 4.1, frequency = this.softFlan ? 10.4 : 15.5, time = Math.min(dt, .1);
    // Solution du ressort amorti. La réponse garde le même rythme d'un écran à l'autre.
    const damp = Math.exp(-decay * time), c = Math.cos(frequency * time), s = Math.sin(frequency * time);
    for (const axis of ['x', 'y', 'z'] as const) {
      const x = this.swing[axis] - this.target[axis], v = this.speed[axis];
      this.swing[axis] = this.target[axis] + damp * (x * c + (v + decay * x) * s / frequency);
      this.speed[axis] = damp * (v * c - (decay * v + (decay ** 2 + frequency ** 2) * x) * s / frequency);
    }
    this.flow += (Math.min(0.21, this.swing.length() * 1.75 + this.speed.length() * 0.08) - this.flow) * (1 - Math.exp(-3.2 * time));
    if (this.target.lengthSq() === 0 && this.flow < 0.001 && this.speed.lengthSq() < 0.000013 && this.swing.lengthSq() < 0.0000001) {
      this.active = false;
      this.flow = 0;
      this.swing.set(0, 0, 0);
      this.speed.set(0, 0, 0);
    }
    const normal = new Vector3(), h = this.height - BASE;
    for (const { mesh, rest, normals, dripWeights } of this.surfaces) {
      const position = mesh.geometry.getAttribute('position'), n = mesh.geometry.getAttribute('normal');
      for (let i = 0; i < rest.length; i += 3) {
        let x = rest[i]!, y = rest[i + 1]!, z = rest[i + 2]!;
        if (dripWeights) {
          const slide = Math.min(this.flow * dripWeights[i / 3]!, Math.max(0, (y - BASE) / h - 0.045));
          const grow = 1 + this.bodyRadius * 0.19 * slide / Math.max(0.05, Math.hypot(x, z));
          x *= grow;
          z *= grow;
          y -= h * slide;
        }
        const t = (y - BASE) / h;
        const horizontal = 1 - this.swing.y * t * 1.3;
        const dScale = -this.swing.y * 1.3 / h;
        const dx = this.swing.x * 2 * t / h + x * dScale, dz = this.swing.z * 2 * t / h + z * dScale;
        position.setXYZ(i / 3, x * horizontal + this.swing.x * t * t, y + this.swing.y * t * t, z * horizontal + this.swing.z * t * t);
        const nx = normals[i]! / horizontal, nz = normals[i + 2]! / horizontal;
        normal.set(nx, (normals[i + 1]! - dx * nx - dz * nz) / (1 + this.swing.y * 2 * t / h), nz).normalize();
        n.setXYZ(i / 3, normal.x, normal.y, normal.z);
      }
      position.needsUpdate = n.needsUpdate = true;
      if (dripWeights) this.smoothSurface(mesh, position.count / (SEGMENTS + 1));
      mesh.geometry.computeBoundingSphere();
    }
    return true;
  }

  dispose() {
    const materials = new Set<Mesh['material']>();
    for (const part of this.group.children as Mesh[]) { part.geometry.dispose(); materials.add(part.material); }
    for (const material of materials) if (!Array.isArray(material)) material.dispose();
  }
}
