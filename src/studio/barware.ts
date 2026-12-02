import {
  BufferAttribute, Color, Group, LatheGeometry, Matrix4, Mesh,
  Quaternion, Vector2, Vector3, type BufferGeometry, type Camera, type Scene, type Texture, type WebGPURenderer,
} from 'three/webgpu';
import { length, mrt, mx_noise_float, output, positionLocal, positionView, smoothstep, vec4 } from 'three/tsl';
import { BarLiquid } from './barLiquid.js';
import { Bubbles, type BubbleSupport } from './bubbles.js';
import { mintSprig, olivePick } from './barGarnish.js';
import { createCitrusGarnish } from './fruits.js';
import { GLASS_DEPTH_OUTPUT, GlassMaterial } from '../glass/GlassMaterial.js';
import { BackdropManager } from '../glass/BackdropManager.js';
import { createIceCube, MM } from './can.js';
import type { StudioObject } from './objects.js';

export type BarGlassId = 'whisky' | 'martini' | 'coupe-cocktail' | 'pina-colada' | 'mojito';
type Profile = readonly (readonly [number, number])[];

// Bandes verticales du studio photo, pour dessiner la paroi sur le bois sombre.
export const BAR_STRIP_LIGHTS = [
  { pos: [-1.4, 0.6, 1.1], w: 0.36, h: 2.4, intensity: 14, soft: 0.3 },
  { pos: [1.5, 0.6, -0.5], w: 0.22, h: 2.8, intensity: 10, soft: 0.45 },
] as const;

// Rayon et hauteur en mm. Les deux profils se rejoignent sur la lèvre arrondie.
const foot: Profile = [[0, 1.3], [24, 0.8], [31, 0], [32, 0.7], [31.5, 1.8], [22, 3], [8, 5], [4, 7], [3, 10]];
const glasses: Record<BarGlassId, { outer: Profile; inner: Profile; fill: number; tint: string; orbit: number }> = {
  whisky: {
    outer: [[0, 1.8], [27, 1.4], [32, 0], [34, 0.6], [35, 2.5], [35.5, 6], [40.7, 86], [41, 90], [40.8, 90.7], [40.1, 91]],
    inner: [[0, 9.5], [28, 9.5], [31, 10], [32.5, 12], [33.2, 15], [39.2, 89.9], [39.5, 90.7]],
    fill: 55, tint: '#f0a94b', orbit: 1.12,
  },
  martini: {
    outer: [...foot, [2.4, 17], [2.3, 76], [3, 81], [5, 85], [11, 91], [53.5, 136], [54, 136.8], [53.7, 137.4]],
    inner: [[0, 86.8], [3.2, 87.6], [8.8, 91.2], [52.7, 136.8], [53.1, 137.4]],
    fill: 128, tint: '#e5ebcb', orbit: 1.55,
  },
  'coupe-cocktail': {
    outer: [...foot, [2.6, 14], [2.5, 60], [3.1, 67], [5, 71], [12, 73], [22, 76], [31, 81],
      [39, 88], [45, 98], [47.9, 108], [48.5, 113], [48.2, 113.8]],
    inner: [[0, 74], [10, 74.6], [21, 77.5], [30, 82.4], [37.6, 89], [43.4, 98.7],
      [46.4, 108.4], [47.1, 113.3], [47.5, 113.8]],
    fill: 106, tint: '#e67c93', orbit: 1.36,
  },
  'pina-colada': {
    outer: [...foot, [3, 18], [4, 25], [11, 30], [25, 37], [35, 49], [40, 65], [40.5, 76],
      [38, 89], [32, 106], [29.5, 119], [30, 130], [34, 142], [37.5, 149], [37, 150]],
    inner: [[0, 31], [9, 33], [23, 40], [33, 51], [38, 65], [38.5, 76], [36, 89],
      [30, 106], [27.5, 119], [28, 130], [32, 142], [35.8, 150]],
    fill: 138, tint: '#ffe49c', orbit: 1.82,
  },
  mojito: {
    outer: [[0, 1.4], [23, 1.2], [27, 0], [29, 0.9], [30, 4], [31, 12], [35, 136], [35.1, 142], [34.5, 143]],
    inner: [[0, 7], [25, 7], [28.2, 9.5], [29, 13], [33.2, 136], [33.4, 143]],
    fill: 123, tint: '#e3efaf', orbit: 1.54,
  },
};

function lathe(profile: Profile) {
  return new LatheGeometry(profile.map(([r, y]) => new Vector2(r * MM, y * MM)), 144);
}

function glassShell(outer: Profile, inner: Profile) {
  const section = [...outer, ...[...inner].reverse()];
  const geometry = lathe(section);
  const uv = geometry.getAttribute('uv'), wet = new Float32Array(uv.count);
  const foot = outer.findIndex(([, y]) => y === 0);
  const arc = [0];
  for (let j = 1; j < section.length; j++) {
    const [r, y] = section[j]!, [prevR, prevY] = section[j - 1]!;
    arc.push(arc[j - 1]! + Math.hypot(r - prevR, y - prevY));
  }
  const lip = outer.length - 1, total = arc[arc.length - 1]!;
  for (let i = 0; i < uv.count; i++) {
    const ring = i % section.length;
    const exterior = ring >= foot && ring < outer.length;
    wet[i] = exterior && ring > foot && ring < lip ? 1 : 0;
    // Both walls run from low v to high v upwards. Keep even the dry lip and
    // bottom UV triangles non-degenerate for the shader's tangent frame.
    const v = ring < foot ? 0.015 * (1 - arc[ring]! / arc[foot]!)
      : ring <= lip ? (arc[ring]! - arc[foot]!) / (arc[lip]! - arc[foot]!)
      : (total - arc[ring]!) / (total - arc[lip]!);
    uv.setY(i, v);
  }
  geometry.setAttribute('aWet', new BufferAttribute(wet, 1));
  return geometry;
}

function clearMaterial(ior: number, roughness: number, tint: string, distance: number, thickness: number, stopAtInterior = false) {
  const material = new GlassMaterial({ samples: 4, stopAtInterior, physical: { roughness }, glass: {
    attenuationColor: new Color(tint), attenuationDistance: distance, thickness, dispersion: 0.02,
  } });
  material.setIOR(ior);
  material.mediumGraph = false;
  material.scatterGraph = false;
  return material;
}

// The clean capture stores the silhouettes that meet the liquid surface in its spare blue channel.
const interiorOutline = (occludes = true) => mrt({
  output, '': output, [GLASS_DEPTH_OUTPUT]: vec4(0, occludes ? length(positionView) : 0, -1, 0),
});

function iceCubes(sizeMM: number) {
  const placement = [[13, -15.5, 2, 0.28], [28, 15.5, -4, -0.22]] as const;
  return placement.map(([seed, x, z, tilt]) => {
    const geometry = createIceCube(sizeMM * MM, seed);
    // RoundedBoxGeometry already has continuous bevel normals across its duplicated triangle edges.
    geometry.rotateX(tilt).rotateY(seed * 0.07).rotateZ(tilt * 0.55);
    geometry.computeBoundingBox();
    const ice = clearMaterial(1.31, 0.06, '#ecf7fb', 0.8, 0.075);
    ice.mrtNode = interiorOutline();
    // Broad cloudy pockets and a little fine grain scatter the studio light.
    // In local coordinates they travel with each cube as it floats or falls.
    const p = positionLocal.div(sizeMM * MM).add(seed);
    const clouds = smoothstep(-0.2, 0.55, mx_noise_float(p.mul(3)).add(mx_noise_float(p.mul(16)).mul(0.23)));
    ice.transmissionNode = clouds.mul(0.3).add(0.02).oneMinus();
    ice.roughnessNode = clouds.mul(0.12).add(ice.roughness);
    const cube = new Mesh(geometry, ice);
    cube.name = 'Glaçon';
    cube.position.set(x * sizeMM / 25, 0, sizeMM < 25 ? z - 11 : z).multiplyScalar(MM);
    return cube;
  });
}

type Volume = Mesh<BufferGeometry, GlassMaterial>;
type Fallen = { point: Vector3; velocity: Vector3; rotation: Quaternion; restingRotation: Quaternion; clearance: number };
const up = new Vector3(0, 1, 0);

// Only the drink's refraction pass sees these bubbles. Layer 30 is shared
// by the other glass captures, which already see the shaded drink.
const MOJITO_BUBBLE_LAYER = 24;

/** Cache the contact vertices relative to the whole rigid piece, including the pick. */
function servingPiece(body: Volume | Group, floatDepth: number | null, restingPose?: 'pick' | 'slice') {
  body.updateWorldMatrix(true, true);
  const inverse = body.matrixWorld.clone().invert(), relative = new Matrix4();
  const contacts: Vector3[] = [];
  body.traverse(child => {
    if (!(child instanceof Mesh)) return;
    relative.multiplyMatrices(inverse, child.matrixWorld);
    const pos = child.geometry.getAttribute('position');
    for (let i = 0; i < pos.count; i++) contacts.push(new Vector3().fromBufferAttribute(pos, i).applyMatrix4(relative));
  });
  const axis = up.clone().applyQuaternion(body.quaternion.clone().invert());
  let low = Infinity, high = -Infinity;
  for (const p of contacts) { const y = p.dot(axis); low = Math.min(low, y); high = Math.max(high, y); }
  return { body, floatDepth, restingPose, contacts, low, high, home: body.position.clone(), orientation: body.quaternion.clone(),
    speed: 0, fallen: null as Fallen | null };
}

export class BarContents extends Group {
  readonly profile: Vector2[];
  readonly drink: Mesh<BarLiquid, GlassMaterial>;
  readonly cubes: Volume[];
  readonly bubbles: Bubbles | null;
  readonly initialLevel: number;
  private readonly hasInteriorObjects: boolean;
  private readonly pieces: ReturnType<typeof servingPiece>[];
  private readonly worldRotation = new Quaternion();
  private readonly glassAxis = new Vector3();
  private readonly point = new Vector3();
  private elapsed = 0;
  private level: number;
  private readonly normal = new Vector3(0, 1, 0);

  constructor(id: BarGlassId) {
    super();
    const spec = glasses[id];
    this.hasInteriorObjects = id === 'whisky' || id === 'mojito' || id === 'martini';
    this.profile = spec.inner.map(([r, h]) => new Vector2(r * MM, h * MM));
    this.initialLevel = this.level = spec.fill * MM;
    this.drink = new Mesh(new BarLiquid(this.profile), clearMaterial(1.35, 0.025, spec.tint, 0.22, 0.24, this.hasInteriorObjects));
    this.drink.name = 'Boisson';
    if (id === 'pina-colada') {
      this.drink.material.color.set('#fff0bc');
      this.drink.material.roughness = 0.28;
      this.drink.material.glass.transmission.value = 0.14;
    }
    this.cubes = id === 'whisky' ? iceCubes(25) : id === 'mojito' ? iceCubes(18) : [];
    this.pieces = this.cubes.map(cube => servingPiece(cube, id === 'whisky' ? 7 : 6));
    if (id === 'martini') this.pieces.push(servingPiece(olivePick(), null, 'pick'));
    if (id === 'pina-colada') {
      const lemon = createCitrusGarnish('lemon');
      lemon.position.set(36.3, 166, 0).multiplyScalar(MM);
      this.pieces.push(servingPiece(lemon, null, 'slice'));
    }
    if (id === 'mojito') {
      const supports: BubbleSupport[] = this.cubes.map((cube, i) => {
        const piece = this.pieces[i]!;
        return { body: cube, mesh: cube, count: 48, inGlass: () => !piece.fallen };
      });
      const lime = createCitrusGarnish('lime');
      lime.position.set(8, 118, 8).multiplyScalar(MM);
      lime.rotation.set(-0.58, -0.24, -0.3);
      const slice = servingPiece(lime, 7, 'slice');
      lime.traverse(part => {
        if (!(part instanceof Mesh)) return;
        part.material.mrtNode = interiorOutline();
        supports.push({ body: lime, mesh: part, count: part.name === 'Pulpe' ? 66 : 30, inGlass: () => !slice.fallen });
      });
      const { sprig, leaves } = mintSprig();
      const mint = servingPiece(sprig, -5);
      for (const leaf of leaves) {
        leaf.material.mrtNode ??= interiorOutline();
        supports.push({ body: sprig, mesh: leaf, count: 8, reverseNormal: true, inGlass: () => !mint.fallen });
      }
      this.pieces.push(slice, mint);
      this.bubbles = new Bubbles(this.profile.slice(1), this.initialLevel, {
        wallThicknessMm: 0.65, bottom: spec.inner[0]![1] * MM + 2.5 * MM,
        maxInstances: 160, attachedCount: 0, detachRate: 0.26, gain: 2.2, specGain: 1.8, seed: 29, supports,
      });
      this.bubbles.setStyle({ birthRate: 46, rMinMM: 0.36, rMaxMM: 0.72, riseSpeed: 0.23, streams: 9 });
      this.bubbles.material.alphaTest = 0.025;
      // The transparent bubble rims mark their silhouettes but do not stop the ray.
      this.bubbles.material.mrtNode = interiorOutline(false);
      this.bubbles.mesh.layers.set(MOJITO_BUBBLE_LAYER);
    } else this.bubbles = null;
    this.add(this.drink, ...this.pieces.map(p => p.body));
    this.setSurface(this.level, this.normal);
  }

  setSurface(level: number, normal: Vector3) {
    this.level = level;
    this.normal.copy(normal);
    this.drink.geometry.setSurface(level, normal);
    this.drink.visible = this.drink.geometry.drawRange.count > 0;
    this.bubbles?.setLiquidSurface(level, normal, this.drink.visible);
    this.update(0);
  }

  update(dt: number, tableRadius = Infinity, floorY = 0) {
    this.elapsed += Math.max(dt, 0);
    if (!this.pieces.length) return;
    this.getWorldQuaternion(this.worldRotation);
    this.glassAxis.set(0, 1, 0).applyQuaternion(this.worldRotation);
    const support = (p: Vector3) => Math.hypot(p.x, p.z) < tableRadius ? this.position.y : floorY;
    for (const [i, piece] of this.pieces.entries()) {
      const { body, contacts } = piece;
      if (!body.visible) continue;
      const clearanceAt = (rotation: Quaternion) => {
        const axis = this.point.copy(up).applyQuaternion(rotation.clone().invert());
        let clearance = -Infinity;
        for (const p of contacts) clearance = Math.max(clearance, -p.dot(axis));
        return clearance;
      };
      const loose = piece.fallen;
      if (loose) {
        if (dt > 0) {
          loose.velocity.y -= 39.24 * dt; // 1 scene unit = 0.25 m
          loose.point.addScaledVector(loose.velocity, dt);
          let ground = support(loose.point) + loose.clearance * body.scale.y;
          if (loose.point.y <= ground) {
            if (piece.restingPose && loose.rotation.angleTo(loose.restingRotation) > 0.0001) {
              loose.rotation.rotateTowards(loose.restingRotation, 6 * dt);
              loose.clearance = clearanceAt(loose.rotation);
              ground = support(loose.point) + loose.clearance * body.scale.y;
            }
            loose.point.y = ground; loose.velocity.y = 0;
            loose.velocity.multiplyScalar(Math.exp(-12 * dt));
          }
        }
        body.position.copy(this.worldToLocal(this.point.copy(loose.point)));
        body.quaternion.copy(this.worldRotation).invert().multiply(loose.rotation);
        continue;
      }
      const t = this.elapsed * 0.55 + i * 2;
      const bottom = this.profile[0]!.y - piece.low * body.scale.y;
      const lip = this.profile[this.profile.length - 1]!.y;
      const rim = lip - piece.high * body.scale.y;
      if (this.glassAxis.y < -0.08) {
        if (dt === 0) continue;
        piece.speed -= 39.24 * this.glassAxis.y * dt;
        body.position.y += piece.speed * dt;
        const world = this.localToWorld(body.position.clone());
        const rotation = body.getWorldQuaternion(new Quaternion());
        const clearance = clearanceAt(rotation);
        const ground = support(world) + clearance * body.scale.y;
        if (world.y < ground) {
          body.position.y -= (ground - world.y) / -this.glassAxis.y;
          piece.speed = 0;
        } else if (body.position.y + piece.low * body.scale.y >= lip) {
          const restingRotation = rotation.clone();
          if (piece.restingPose === 'pick') {
            const stick = new Vector3(1, 0, 0).applyQuaternion(rotation);
            const horizontal = new Vector3(stick.x, 0, stick.z);
            if (horizontal.lengthSq() < 1e-8) horizontal.set(1, 0, 0);
            restingRotation.premultiply(new Quaternion().setFromUnitVectors(stick, horizontal.normalize()));
          } else if (piece.restingPose === 'slice') {
            const face = new Vector3(0, 0, 1).applyQuaternion(rotation);
            const normal = new Vector3(0, Math.sign(face.y) || 1, 0);
            restingRotation.premultiply(new Quaternion().setFromUnitVectors(face, normal));
          }
          piece.fallen = { point: world, velocity: this.glassAxis.clone().multiplyScalar(piece.speed), rotation, restingRotation, clearance };
        }
        continue;
      }
      piece.speed = 0;
      if (piece.floatDepth === null) { body.position.copy(piece.home); continue; }
      const plane = (this.level - body.position.x * this.normal.x - body.position.z * this.normal.z)
        / Math.max(0.08, this.normal.y);
      // Mint and citrus may project above the rim, but stay supported when empty.
      const maxY = body instanceof Mesh ? rim : lip;
      body.position.y = Math.min(maxY, Math.max(bottom, plane - (piece.floatDepth + Math.sin(t) * 0.45) * MM * body.scale.y));
      if (body instanceof Mesh) body.rotation.y = body.position.y > bottom ? 0.06 * Math.sin(t) : 0;
    }
    this.bubbles?.syncSurfaceSites();
  }

  setMelt(fraction: number) {
    for (const cube of this.cubes) {
      cube.scale.setScalar(Math.cbrt(1 - Math.max(0, Math.min(1, fraction))));
      cube.visible = fraction < 1;
    }
    this.update(0);
  }

  resetPieces() {
    for (const piece of this.pieces) {
      piece.fallen = null; piece.speed = 0;
      piece.body.position.copy(piece.home); piece.body.quaternion.copy(piece.orientation);
    }
    this.update(0);
  }

  get hasMovingPieces() { return this.pieces.some(piece => piece.body.visible); }
  get spillBodyColor() {
    return this.drink.material.glass.transmission.value < 0.5 ? this.drink.material.color : undefined;
  }

  prepareCaptures(renderer: WebGPURenderer, shell: Mesh, environment: Texture | null) {
    // All cubes share the same clean capture, but each has its own measured back face.
    const layers = [this.cubes, [this.drink]].filter(meshes => meshes.length).map(meshes => {
      const manager = this.bubbles && meshes.includes(this.drink)
        ? new BackdropManager(renderer, { backdropOnlyLayer: MOJITO_BUBBLE_LAYER })
        : new BackdropManager(renderer);
      const groups = meshes.map(mesh => {
        mesh.material.envMap = environment;
        return manager.addGroup(mesh, { backside: mesh !== this.drink || !this.hasInteriorObjects,
          backdropResolutionScale: 1, backsideThickness: 0.016 });
      });
      return { meshes, manager, groups };
    });
    const drink = this.drink;
    function *passes() {
      const shellVisible = shell.visible, drinkVisible = drink.visible;
      try {
        shell.visible = false;
        for (const layer of layers) {
          drink.visible = layer.meshes.includes(drink) && drinkVisible;
          if (!layer.meshes.some(mesh => mesh.visible)) continue;
          yield layer.manager;
        }
      } finally {
        shell.visible = shellVisible;
        drink.visible = drinkVisible;
      }
    }
    return {
      capture(scene: Scene, camera: Camera, scale: number) {
        for (const manager of passes()) {
          manager.setRenderScale(scale);
          manager.capture(scene, camera);
        }
      },
      async compile(scene: Scene, camera: Camera) {
        for (const manager of passes()) await manager.compileAsync(scene, camera);
      },
      dispose: () => {
        for (const { manager, groups } of layers) for (const group of groups) manager.removeGroup(group);
        this.traverse(part => {
          if (part instanceof Mesh) { part.geometry.dispose(); part.material.dispose(); }
        });
      },
    };
  }
}

export function createBarGlass(id: BarGlassId): StudioObject {
  const spec = glasses[id];
  const contents = new BarContents(id);
  const height = spec.outer[spec.outer.length - 1]![1] * MM;
  return {
    id, geometry: glassShell(spec.outer, spec.inner), barContents: contents,
    y: 0, rotationY: 0, wrapU: true, credit: null, height: id === 'pina-colada' ? 184 * MM : height, orbit: spec.orbit, plate: 'bois',
    background: '#886e5b', caustics: { extent: 0.75, centerY: height / 2 },
  };
}
