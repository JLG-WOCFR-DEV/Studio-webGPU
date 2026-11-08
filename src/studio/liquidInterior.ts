import { BufferGeometry, Color, DoubleSide, DynamicDrawUsage, Float32BufferAttribute, InstancedMesh, Matrix4, Mesh, MeshBasicNodeMaterial, MeshPhysicalNodeMaterial, Object3D, Quaternion, SphereGeometry, Vector3, type Scene } from 'three/webgpu';
import { abs, cameraPosition, dot, normalWorld, positionWorld, pow } from 'three/tsl';
import { BACKDROP_ONLY_LAYER } from '../glass/layers.js';
import type { LiquidDynamics } from './liquidDynamics.js';

/** Internal crest fans, detached spray and entrained air. Captured through the glass like the existing CO₂. */
export class LiquidInterior {
  readonly spray: InstancedMesh;
  readonly air: InstancedMesh;
  readonly foam: InstancedMesh;
  readonly crests: Mesh;
  private crestGeometry = new BufferGeometry();
  private crestPositions = new Float32Array(16 * 7 * 5 * 3);
  private dummy = new Object3D();
  private liquid: MeshPhysicalNodeMaterial;
  constructor(scene: Scene, color: Color) {
    this.liquid = new MeshPhysicalNodeMaterial({ color, roughness: 0.1, clearcoat: 1 });
    const sheetMaterial = this.liquid.clone(); sheetMaterial.side = DoubleSide;
    this.crestGeometry.setAttribute('position', new Float32BufferAttribute(this.crestPositions, 3).setUsage(DynamicDrawUsage));
    this.crestGeometry.setAttribute('normal', new Float32BufferAttribute(new Float32Array(this.crestPositions.length), 3).setUsage(DynamicDrawUsage));
    const indices: number[] = [];
    for (let group = 0; group < 16; group++) for (let x = 0; x < 6; x++) for (let y = 0; y < 4; y++) {
      const a = group * 35 + x * 5 + y; indices.push(a, a + 5, a + 1, a + 1, a + 5, a + 6);
    }
    this.crestGeometry.setIndex(indices); this.crestGeometry.setDrawRange(0, 0);
    this.crests = new Mesh(this.crestGeometry, sheetMaterial);
    this.crests.name = 'breaking-crests'; this.crests.layers.set(BACKDROP_ONLY_LAYER); this.crests.frustumCulled = false; scene.add(this.crests);
    const bubble = new MeshBasicNodeMaterial({ color: new Color(0xe5f4ff).multiplyScalar(3), transparent: true, depthWrite: false });
    bubble.opacityNode = pow(abs(dot(normalWorld, cameraPosition.sub(positionWorld).normalize())).oneMinus(), 2).mul(0.75).add(0.025);
    const foam = new MeshBasicNodeMaterial({ color: 0xe9e8dc, transparent: true, opacity: 0.45, depthWrite: false });
    this.spray = new InstancedMesh(new SphereGeometry(1, 12, 8), this.liquid, 112);
    this.air = new InstancedMesh(new SphereGeometry(1, 20, 12), bubble, 24);
    this.foam = new InstancedMesh(new SphereGeometry(1, 8, 6), foam, 64);
    for (const [name, mesh] of [['crest-spray', this.spray], ['glug-air', this.air], ['breaking-foam', this.foam]] as const) {
      mesh.count = 0; mesh.name = name; mesh.frustumCulled = false;
      mesh.layers.set(BACKDROP_ONLY_LAYER); scene.add(mesh);
    }
  }
  clear(): void { this.spray.count = this.air.count = this.foam.count = 0; this.crestGeometry.setDrawRange(0, 0); }
  update(f: LiquidDynamics, pose: Matrix4, color: Color): void {
    this.liquid.color.copy(color);
    (this.crests.material as MeshPhysicalNodeMaterial).color.copy(color);
    const rotation = new Quaternion().setFromRotationMatrix(pose), up = new Vector3(0, 1, 0);
    // The youngest intact fan is a curved sheet rooted on the free surface. Its packets become
    // separate droplets after the crest overturns, or sooner when a wall breaks the fan apart.
    const sheetRuns = new Set<number>(); let sheetCount = 0, dropCount = 0;
    for (const run of new Set(f.spray.filter(p => p.age < 0.065 && p.run >= 0).map(p => p.run))) {
      const group = f.spray.filter(p => p.run === run);
      if (group.length !== 7 || sheetCount >= 16) continue;
      sheetRuns.add(run);
      group.forEach((p, x) => {
        const anchor = p.p.clone().addScaledVector(p.velocity, -p.age * 0.8);
        for (let i = 0; i < 4; i++) anchor.addScaledVector(f.normal, f.fill - f.surfaceCoordinate(anchor));
        const height = Math.max(0.003, anchor.distanceTo(p.p));
        const c1 = anchor.clone().addScaledVector(f.normal, height * 0.9);
        const c2 = p.p.clone().addScaledVector(p.velocity.clone().normalize(), -height * 0.4);
        for (let y = 0; y < 5; y++) {
          const t = y / 4, u = 1 - t;
          const v = anchor.clone().multiplyScalar(u ** 3).addScaledVector(c1, 3 * u * u * t)
            .addScaledVector(c2, 3 * u * t * t).addScaledVector(p.p, t ** 3);
          // Prevent the visual sheet from bridging through a narrowing shoulder.
          v.y = Math.max(f.shape.bottom, Math.min(f.shape.top, v.y));
          const radial = Math.hypot(v.x, v.z), radius = f.wallRadius(v.y);
          if (radial > radius) { v.x *= radius / radial; v.z *= radius / radial; }
          v.applyMatrix4(pose); this.crestPositions.set(v.toArray(), (sheetCount * 35 + x * 5 + y) * 3);
        }
      });
      sheetCount++;
    }
    f.spray.forEach(p => {
      if (sheetRuns.has(p.run)) return;
      const r = Math.cbrt(3 * p.volume / (4 * Math.PI));
      // A crest starts as a thin overlapping fan; it rounds into drops as its ballistic arc folds over.
      const stretch = 1 + 2.5 * Math.max(0, 1 - p.age / 0.09);
      this.dummy.position.copy(p.p).applyMatrix4(pose);
      this.dummy.quaternion.setFromUnitVectors(up, p.tangent.clone().applyQuaternion(rotation));
      this.dummy.scale.set(r / Math.sqrt(stretch), r * stretch, r / Math.sqrt(stretch));
      this.dummy.updateMatrix(); this.spray.setMatrixAt(dropCount++, this.dummy.matrix);
    });
    f.air.forEach((b, i) => {
      this.dummy.position.copy(b.p).applyMatrix4(pose);
      const wobble = 1 + Math.sin(b.age * 27) * 0.12;
      this.dummy.quaternion.identity(); this.dummy.scale.set(b.radius * wobble, b.radius / (wobble * wobble), b.radius * wobble);
      this.dummy.updateMatrix(); this.air.setMatrixAt(i, this.dummy.matrix);
    });
    f.foam.forEach((p, i) => {
      this.dummy.position.copy(p.p).applyMatrix4(pose);
      this.dummy.quaternion.setFromUnitVectors(up, f.normal.clone().applyQuaternion(rotation));
      const r = p.radius * Math.sqrt(Math.max(0, 1 - p.age / 0.55));
      this.dummy.scale.set(r, r * 0.12, r * 0.65);
      this.dummy.updateMatrix(); this.foam.setMatrixAt(i, this.dummy.matrix);
    });
    this.spray.count = dropCount; this.air.count = f.air.length; this.foam.count = f.foam.length;
    this.crestGeometry.setDrawRange(0, sheetCount * 144);
    if (sheetCount) {
      this.crestGeometry.getAttribute('position').array.set(this.crestPositions);
      this.crestGeometry.getAttribute('position').needsUpdate = true; this.crestGeometry.computeVertexNormals();
    }
    for (const mesh of [this.spray, this.air, this.foam]) mesh.instanceMatrix.needsUpdate = true;
  }
}
