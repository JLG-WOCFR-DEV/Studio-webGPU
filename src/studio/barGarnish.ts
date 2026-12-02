import {
  BufferGeometry, CanvasTexture, Color, CylinderGeometry, DoubleSide, Float32BufferAttribute, Group,
  Mesh, MeshPhysicalNodeMaterial, SphereGeometry, SRGBColorSpace, Vector3, type Texture,
} from 'three/webgpu';
import { positionGeometry, texture, uv } from 'three/tsl';
import { MM } from './can.js';
import { filteredNoise, reliefNormal } from './material-detail.js';
import type { OpenPBR } from './pathtracer.js';

function finish(color: string, roughness: number) {
  return new MeshPhysicalNodeMaterial({ color, roughness });
}

/** The olive is pierced by the pick. Their shared pivot is the olive's centre of mass. */
export function olivePick() {
  const body = new Group();
  body.name = 'Olive sur pique';
  const length = Math.hypot(79, 29) * MM;
  const pick = new Mesh(new CylinderGeometry(0.65 * MM, 0.45 * MM, length, 12), finish('#b99766', 0.55));
  pick.name = 'Pique';
  pick.rotation.z = -Math.PI / 2;
  pick.position.x = length * 0.28;
  const olive = new Mesh(new SphereGeometry(7.5 * MM, 32, 24), finish('#768533', 0.32));
  olive.name = 'Olive';
  olive.material.clearcoat = 0.3;
  olive.scale.x = 1.4;
  body.add(pick, olive);
  body.rotation.z = Math.atan2(29, 79);
  body.position.set(-21 + 79 * 0.22, 114 + 29 * 0.22, 0).multiplyScalar(MM);
  return body;
}

// The lateral veins curve towards the tip. Use the same coordinates for
// the wrinkles in the mesh and the veins painted on its surface.
function veinPhase(t: number, across: number, side: number) {
  return (t - 0.10 - across * (0.24 - 0.10 * across) + side * across * 0.009) / 0.109;
}

function mintTexture() {
  const width = 256, height = 512;
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d')!, pixels = ctx.createImageData(width, height);
  for (let y = 0; y < height; y++) {
    const t = y / (height - 1);
    for (let x = 0; x < width; x++) {
      const u = (x / (width - 1)) * 2 - 1, s = Math.abs(u);
      const phase = veinPhase(t, s, Math.sign(u));
      const vein = Math.round(phase), offset = phase - vein;
      const fade = vein >= 0 && vein <= 6 ? Math.sin(Math.PI * t) * (1 - 0.55 * s) : 0;
      const lateral = Math.max(0, 1 - Math.abs(offset) / (0.055 - 0.024 * s)) * fade;
      const midrib = Math.max(0, 1 - s / (0.032 - 0.019 * t)) * (1 - t);
      const tertiaryPhase = phase * 3 - s * 4.5;
      const tertiary = Math.max(0, 1 - Math.abs(tertiaryPhase - Math.round(tertiaryPhase)) / 0.09)
        * fade * Math.sin(s * Math.PI) * 0.13;
      const veins = Math.max(lateral * 0.53, midrib * 0.74, tertiary);
      const folds = Math.cos(offset * Math.PI * 2) * fade;
      const mottling = Math.sin(24 * t + 6 * u) * Math.sin(12 * u - 31 * t)
        + 0.32 * Math.sin(94 * t + 51 * u) * Math.cos(38 * u - 119 * t);
      const tip = 13 * t + 9 * s ** 4;
      const k = (y * width + x) * 4;
      pixels.data[k] = 45 + tip + 7 * mottling + 58 * veins - 3 * folds;
      pixels.data[k + 1] = 102 + tip + 9 * mottling + 52 * veins - 4 * folds;
      pixels.data[k + 2] = 39 + 0.24 * tip + 4 * mottling + 22 * veins - 2 * folds;
      pixels.data[k + 3] = 255;
    }
  }
  ctx.putImageData(pixels, 0, 0);
  const map = new CanvasTexture(canvas);
  map.colorSpace = SRGBColorSpace;
  map.flipY = false;
  map.anisotropy = 8;
  return map;
}

function mintLeaf(size: number, index: number, material: MeshPhysicalNodeMaterial) {
  const rows = 88, columns = 16;
  const pos: number[] = [], uv: number[] = [], indices: number[] = [];
  for (let row = 0; row <= rows; row++) {
    const t = row / rows, belly = Math.sin(Math.PI * t);
    const width = 0.002 + 0.32 * belly ** 0.8 * (1.20 - 0.5 * t);
    for (let col = 0; col <= columns; col++) {
      const lateral = col / columns * 2 - 1, s = Math.abs(lateral), side = Math.sign(lateral);
      const toothPhase = t * (10.4 + (index % 3) * 0.4) + side * 0.31 + 0.09 * Math.sin(21 * t + index);
      const tooth = toothPhase - Math.floor(toothPhase);
      const edge = 1 - 0.11 * Math.min(tooth * 2.9, (1 - tooth) * 1.53);
      const skew = 0.042 * t * t * Math.sin(index * 2.3 + t);
      const phase = veinPhase(t, s, side);
      const quilt = (1 - Math.cos(2 * Math.PI * phase)) * 0.010 * Math.sin(Math.PI * s) * belly;
      const ridge = 0.014 * belly * Math.exp(-27 * s);
      const roll = 0.024 * s ** 3 * belly * Math.sin(17 * t + 1.7 * side + index);
      const centre = 0.08 * belly + (0.02 + 0.092 * Math.sin(1.7 * index)) * t * t;
      const z = centre - 0.105 * width * s + quilt + ridge + roll;
      pos.push((skew + lateral * width * edge) * size, t * size, z * size);
      uv.push(col / columns, t);
      const k = row * (columns + 1) + col, upper = k + columns + 1;
      if (row < rows && col < columns) indices.push(k, k + 1, upper, k + 1, upper + 1, upper);
    }
  }

  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(pos, 3));
  geo.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  geo.setIndex(indices); geo.computeVertexNormals();
  return new Mesh(geo, material);
}

export function mintSprig() {
  const sprig = new Group();
  sprig.name = 'Brin de menthe';
  const stemMaterial = finish('#577a2f', 0.53);
  const stem = new Mesh(new CylinderGeometry(0.38 * MM, 0.75 * MM, 36 * MM, 4), stemMaterial);
  stem.position.y = 3 * MM;
  sprig.add(stem);

  const map = mintTexture();
  const leafMaterial = new MeshPhysicalNodeMaterial({
    map, side: DoubleSide, roughness: 0.47, specularIntensity: 0.55,
    clearcoat: 0.18, clearcoatRoughness: 0.33, sheen: 0.24, sheenColor: new Color('#709d54'),
  });
  leafMaterial.emissiveNode = texture(map, uv()).rgb.mul(0.20);
  leafMaterial.normalNode = reliefNormal(filteredNoise(positionGeometry.mul(1710)).mul(0.000055));
  leafMaterial.userData.subsurfaceLook = (o: OpenPBR, tex: (t: Texture, srgb: boolean) => NonNullable<OpenPBR['map']>): void => {
    o.map = tex(map, true);
    o.geometryThinWalled = true;
    o.subsurfaceWeight = 0.22;
    o.subsurfaceColor = [0.18, 0.36, 0.075];
    o.subsurfaceRadius = 0.28 * MM;
  };
  leafMaterial.addEventListener('dispose', () => map.dispose());

  const up = new Vector3(0, 1, 0);
  const leaves = [];
  for (let i = 0; i < 8; i++) {
    const pair = Math.floor(i / 2);
    const length = (23 - pair * 2.5 + (i % 2 ? -1.5 : 0)) * MM;
    const leaf = mintLeaf(length, i, leafMaterial);
    const yaw = pair === 0 ? [-0.76, 1.69][i]! : 0.90 + (i % 2) * Math.PI + pair * 1.62;
    leaf.rotation.order = 'YXZ';
    leaf.rotation.set(1.04 - 0.16 * pair + 0.12 * Math.sin(i * 3), yaw, 0.11 * Math.sin(i));
    // The basal pair grows from the submerged end of the sprig.
    const node = new Vector3(0, (pair === 0 ? -14 : pair * 7 - 3) * MM, 0);
    const stalk = up.clone().applyQuaternion(leaf.quaternion).multiplyScalar((2.8 - 0.42 * pair) * MM);
    const petiole = new Mesh(new CylinderGeometry(0.15 * MM, 0.28 * MM, stalk.length(), 6), stemMaterial);
    petiole.position.copy(node).addScaledVector(stalk, 0.5);
    petiole.quaternion.setFromUnitVectors(up, stalk.clone().normalize());
    leaf.position.copy(node).add(stalk);
    sprig.add(petiole, leaf);
    leaves.push(leaf);
  }
  sprig.rotation.z = 0.12;
  sprig.position.set(-5, 130, -2).multiplyScalar(MM);
  return { sprig, leaves };
}
