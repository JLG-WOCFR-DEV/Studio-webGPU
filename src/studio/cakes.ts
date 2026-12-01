import {
  Color, Group, LatheGeometry, Mesh, MeshPhysicalNodeMaterial, MeshSSSNodeMaterial, Vector2, Vector3,
  type Texture,
} from 'three/webgpu';
import { float, mx_noise_float, positionLocal, uniform } from 'three/tsl';

const CAKES = {
  'gateau-flan': { label: 'Flan caramel', color: '#f5bc63', scatter: '#ffac50', glaze: '#8a2c15',
    flutes: 0, size: 0.29, height: 0.29, transmission: 0.16, roughness: 0.27, softness: 0.75 },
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
  private readonly scattering = uniform(1);
  private readonly surfaces: { mesh: Mesh; rest: Float32Array; normals: Float32Array }[] = [];
  private readonly swing = new Vector3();
  private readonly speed = new Vector3();
  private readonly softness: number;
  private active = false;
  get moving() { return this.active; }

  constructor(id: CakeId) {
    const spec = CAKES[id];
    this.group.name = spec.label;
    this.height = spec.height + BASE;
    this.softness = spec.softness;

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
    const crownProfile = Array.from({ length: 19 }, (_, i) => [1, i / 18] as [number, number]);
    crownProfile.push([.977,.979], [.944,.996], [.885,1.005], [.7,1.008], [0,1.008]);
    // Chaque coulure a sa propre longueur. Le sommet reste arrondi et continu.
    const crown = lathe(crownProfile);
    const glazing = crown.getAttribute('position');
    for (let j = 0; j <= SEGMENTS; j++) {
      const theta = j / SEGMENTS * tau;
      const drip = .53 + .14 * Math.sin(6 * theta + .38 * Math.sin(theta * 3)) + .074 * Math.sin(9 * theta + 1.2);
      const edge = id === 'gateau-flan' ? drip : .85 + .19 * (drip - .53);
      for (let k = 0; k < crownProfile.length; k++) {
        const [scale, fraction] = crownProfile[k]!;
        const t = k < 19 ? edge + (.92 - edge) * fraction : fraction;
        const lip = k === 0 ? 0.0015 : 0.0045;
        const r = (radius(t) + lip) * scale * relief(theta, t);
        glazing.setXYZ(j * crownProfile.length + k, Math.sin(theta) * r, BASE + h * t, Math.cos(theta) * r);
      }
    }
    const topping = new Mesh(crown, syrup);
    topping.name = 'Nappage';
    this.addSurface(topping, crownProfile.length);

    const pool = new Mesh(lathe([[spec.size*1.15,.025],[spec.size*1.14,.0265],
      [spec.size*1.10,.026],[spec.size*.98,.026],[0,.0245]]), syrup);
    const film = pool.geometry.getAttribute('position');
    for (let i = 0; i < film.count; i++) {
      const x = film.getX(i), z = film.getZ(i), a = Math.atan2(x, z);
      const s = 1 + .047 * Math.sin(3 * a) + .032 * Math.cos(5 * a + .2);
      film.setXYZ(i, x * s, film.getY(i), z * s);
    }
    pool.geometry.computeVertexNormals();
    pool.name = 'Coulis sur l’assiette';
    pool.receiveShadow = true;
    this.group.add(pool);
  }

  private addSurface(mesh: Mesh, rings: number) {
    const geometry = mesh.geometry;
    geometry.computeVertexNormals();
    const normals = geometry.getAttribute('normal');
    // La couture de la surface de révolution partage la même normale des deux côtés.
    for (let j = 0; j < rings; j++) {
      const k = SEGMENTS * rings + j;
      const n = new Vector3().fromBufferAttribute(normals, j).add(new Vector3().fromBufferAttribute(normals, k)).normalize();
      normals.setXYZ(j, n.x, n.y, n.z);
      normals.setXYZ(k, n.x, n.y, n.z);
    }
    const rest = Float32Array.from(geometry.getAttribute('position').array);
    this.surfaces.push({ mesh, rest, normals: Float32Array.from(normals.array) });
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.group.add(mesh);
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

  update(dt: number): boolean {
    if (!this.active || dt <= 0) return false;
    const decay = 4.1, frequency = 15.5, time = Math.min(dt, .1);
    // Solution du ressort amorti. La réponse garde le même rythme d'un écran à l'autre.
    const damp = Math.exp(-decay * time), c = Math.cos(frequency * time), s = Math.sin(frequency * time);
    for (const axis of ['x', 'y', 'z'] as const) {
      const x = this.swing[axis], v = this.speed[axis];
      this.swing[axis] = damp * (x * c + (v + decay * x) * s / frequency);
      this.speed[axis] = damp * (v * c - (decay * v + (decay ** 2 + frequency ** 2) * x) * s / frequency);
    }
    if (this.speed.lengthSq() < 0.000013 && this.swing.lengthSq() < 0.0000001) {
      this.active = false;
      this.swing.set(0, 0, 0);
      this.speed.set(0, 0, 0);
    }
    const normal = new Vector3(), h = this.height - BASE;
    for (const { mesh, rest, normals } of this.surfaces) {
      const position = mesh.geometry.getAttribute('position'), n = mesh.geometry.getAttribute('normal');
      for (let i = 0; i < rest.length; i += 3) {
        const x = rest[i]!, y = rest[i + 1]!, z = rest[i + 2]!, t = (y - BASE) / h;
        const horizontal = 1 - this.swing.y * t * 1.3;
        const dScale = -this.swing.y * 1.3 / h;
        const dx = this.swing.x * 2 * t / h + x * dScale, dz = this.swing.z * 2 * t / h + z * dScale;
        position.setXYZ(i / 3, x * horizontal + this.swing.x * t * t, y + this.swing.y * t * t, z * horizontal + this.swing.z * t * t);
        const nx = normals[i]! / horizontal, nz = normals[i + 2]! / horizontal;
        normal.set(nx, (normals[i + 1]! - dx * nx - dz * nz) / (1 + this.swing.y * 2 * t / h), nz).normalize();
        n.setXYZ(i / 3, normal.x, normal.y, normal.z);
      }
      position.needsUpdate = n.needsUpdate = true;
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
