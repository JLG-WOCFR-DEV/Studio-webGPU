import {
  CanvasTexture, ClampToEdgeWrapping, Material, MirroredRepeatWrapping, NearestFilter, MeshBasicMaterial, MeshPhysicalMaterial, MeshStandardMaterial,
  RepeatWrapping, TangentSpaceNormalMap, type MeshPhysicalNodeMaterial, type Texture, type Vector2,
} from 'three/webgpu';
import { bakeReliefNormal, getReliefCanvas } from './holoCardRelief.js';
import type { PartRelief } from './partRelief.js';

/** Keep the original GLB textures as shared references. Both path tracers consume this native PBR copy. */
export function copyPartMaterial(source: Material): MeshPhysicalMaterial {
  if ((source as MeshPhysicalMaterial).isMeshPhysicalMaterial) return (source as MeshPhysicalMaterial).clone();
  const material = new MeshPhysicalMaterial();
  if ((source as MeshStandardMaterial).isMeshStandardMaterial) {
    MeshStandardMaterial.prototype.copy.call(material, source as MeshStandardMaterial);
    material.defines = { STANDARD: '', PHYSICAL: '' };
  } else {
    Material.prototype.copy.call(material, source);
    const basic = source as MeshBasicMaterial;
    if (basic.color) material.color.copy(basic.color);
    material.map = basic.map ?? null;
    material.alphaMap = basic.alphaMap ?? null;
  }
  return material;
}

type NormalImage = CanvasImageSource & { width: number; height: number; data?: unknown };
const bases = new WeakMap<Texture, { key: string; pixels: ImageData }>();

function texel(index: number, count: number, wrap: number): number {
  if (wrap === ClampToEdgeWrapping) return Math.max(0, Math.min(count - 1, index));
  const period = wrap === MirroredRepeatWrapping ? count * 2 : count;
  const n = (index % period + period) % period;
  return n >= count ? period - 1 - n : n;
}

/** Canvas can sample periodic transforms natively. A reflected second tile reproduces mirrored repeat. */
function periodicPixels(original: Texture, image: NormalImage, width: number, height: number): ImageData | null {
  const m = original.matrix.elements;
  const sign = original.flipY ? -1 : 1, w = image.width, h = image.height;
  const toSource = new DOMMatrix([m[0] * w / width, sign * m[1] * h / width, -m[3] * w / height,
    -sign * m[4] * h / height, (m[3] + m[6]) * w, ((original.flipY ? 1 : 0) + sign * (m[4] + m[7])) * h]);
  const toAtlas = toSource.inverse();
  if (!Number.isFinite(toAtlas.a)) return null;
  const mirrorX = original.wrapS === MirroredRepeatWrapping, mirrorY = original.wrapT === MirroredRepeatWrapping;
  let patternSource: CanvasImageSource = image;
  if (mirrorX || mirrorY) {
    const tile = document.createElement('canvas');
    tile.width = w * (mirrorX ? 2 : 1); tile.height = h * (mirrorY ? 2 : 1);
    const ctx = tile.getContext('2d')!;
    for (let y = 0; y < (mirrorY ? 2 : 1); y++) for (let x = 0; x < (mirrorX ? 2 : 1); x++) {
      ctx.setTransform(x ? -1 : 1, 0, 0, y ? -1 : 1, x * 2 * w, y * 2 * h);
      ctx.drawImage(image, 0, 0);
    }
    patternSource = tile;
  }
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingEnabled = original.magFilter !== NearestFilter;
  const pattern = ctx.createPattern(patternSource, 'repeat')!;
  pattern.setTransform(toAtlas);
  ctx.fillStyle = pattern;
  ctx.fillRect(0, 0, width, height);
  return ctx.getImageData(0, 0, width, height);
}

/** Rasterize the source once per transform and atlas size. Slider edits reuse the result. */
function basePixels(original: Texture, image: NormalImage, width: number, height: number): ImageData {
  const m = original.matrix.elements;
  const key = [original.version, width, height, ...m, original.flipY, original.wrapS, original.wrapT, original.magFilter].join(',');
  const cached = bases.get(original);
  if (cached?.key === key) return cached.pixels;
  const canvas = document.createElement('canvas');
  const identity = m[0] === 1 && m[1] === 0 && m[3] === 0 && m[4] === 1 && m[6] === 0 && m[7] === 0;
  if (!identity && original.wrapS !== ClampToEdgeWrapping && original.wrapT !== ClampToEdgeWrapping &&
    image.width <= 2048 && image.height <= 2048) {
    const pixels = periodicPixels(original, image, width, height);
    if (pixels) { bases.set(original, { key, pixels }); return pixels; }
  }
  const w = canvas.width = identity ? width : image.width;
  const h = canvas.height = identity ? height : image.height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  ctx.imageSmoothingEnabled = original.magFilter !== NearestFilter;
  if (identity && !original.flipY) { ctx.translate(0, h); ctx.scale(1, -1); }
  ctx.drawImage(image, 0, 0, w, h);
  const source = ctx.getImageData(0, 0, w, h);
  let pixels = source;
  if (!identity) {
    pixels = new ImageData(width, height);
    const output = pixels.data, input = source.data, nearest = original.magFilter === NearestFilter;
    for (let row = 0; row < height; row++) {
      const v = 1 - (row + .5) / height;
      for (let col = 0; col < width; col++) {
        const u = (col + .5) / width;
        const x = (m[0] * u + m[3] * v + m[6]) * w - .5;
        const t = m[1] * u + m[4] * v + m[7];
        const y = (original.flipY ? 1 - t : t) * h - .5;
        const i = (row * width + col) * 4;
        if (nearest) {
          const p = (texel(Math.round(y), h, original.wrapT) * w + texel(Math.round(x), w, original.wrapS)) * 4;
          for (let c = 0; c < 3; c++) output[i + c] = input[p + c]!;
        } else {
          const ix = Math.floor(x), iy = Math.floor(y), fx = x - ix, fy = y - iy;
          const left = texel(ix, w, original.wrapS), right = texel(ix + 1, w, original.wrapS);
          const top = texel(iy, h, original.wrapT) * w, bottom = texel(iy + 1, h, original.wrapT) * w;
          for (let c = 0; c < 3; c++) {
            const a = input[(top + left) * 4 + c]! * (1 - fx) + input[(top + right) * 4 + c]! * fx;
            const b = input[(bottom + left) * 4 + c]! * (1 - fx) + input[(bottom + right) * 4 + c]! * fx;
            output[i + c] = a * (1 - fy) + b * fy;
          }
        }
        output[i + 3] = 255;
      }
    }
  }
  bases.set(original, { key, pixels });
  return pixels;
}

/** Merge two tangent-space slopes on the first UV set. The atlas is needed because
 * native path tracer materials accept just one normal texture per optical layer. */
function combineNormals(original: Texture | null, scale: Vector2, relief: CanvasTexture): boolean {
  if (!original || original.channel !== 0 || original.mapping !== relief.mapping) return false;
  const image = original.image as NormalImage;
  if (!image?.width || !image.height || image.data) return false;
  if (original.matrixAutoUpdate) original.updateMatrix();
  const m = original.matrix.elements;
  const tile = relief.image as HTMLCanvasElement;
  const canvas = document.createElement('canvas');
  const width = canvas.width = Math.min(1024, Math.max(1, Math.ceil(Math.hypot(m[0] * image.width, m[1] * image.height)), Math.ceil(tile.width * relief.repeat.x)));
  const height = canvas.height = Math.min(1024, Math.max(1, Math.ceil(Math.hypot(m[3] * image.width, m[4] * image.height)), Math.ceil(tile.height * relief.repeat.y)));
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
  const base = basePixels(original, image, width, height).data;
  const stepX = width / relief.repeat.x, stepY = height / relief.repeat.y;
  const pattern = ctx.createPattern(tile, 'repeat')!;
  pattern.setTransform(new DOMMatrix().translate(0, height - stepY).scale(stepX / tile.width, stepY / tile.height));
  ctx.fillStyle = pattern;
  ctx.fillRect(0, 0, width, height);
  const result = ctx.getImageData(0, 0, width, height), detail = result.data;
  for (let i = 0; i < detail.length; i += 4) {
    const az = Math.max(1, base[i + 2]! - 127.5), bz = Math.max(1, detail[i + 2]! - 127.5);
    const x = (base[i]! - 127.5) / az * scale.x + (detail[i]! - 127.5) / bz;
    const y = (base[i + 1]! - 127.5) / az * scale.y + (detail[i + 1]! - 127.5) / bz;
    const k = 127.5 / Math.sqrt(1 + x * x + y * y);
    detail[i] = 127.5 + x * k; detail[i + 1] = 127.5 + y * k; detail[i + 2] = 127.5 + k;
    detail[i + 3] = 255;
  }
  ctx.putImageData(result, 0, 0);
  relief.image = canvas;
  relief.repeat.set(1, 1);
  return true;
}

export function applyPartRelief(material: MeshPhysicalMaterial | MeshPhysicalNodeMaterial,
  settings: PartRelief, widthM: number, heightM: number): CanvasTexture {
  const tile = getReliefCanvas(settings.map, settings.imported);
  const amplitude = settings.strength * (settings.invert ? -1 : 1) * .00001 * settings.tiling / widthM;
  const normal = new CanvasTexture(bakeReliefNormal(tile, amplitude));
  normal.wrapS = normal.wrapT = RepeatWrapping;
  normal.repeat.set(settings.tiling, settings.tiling * heightM / widthM * tile.width / tile.height);
  if (settings.layer === 'foil') {
    if (material.normalMapType === TangentSpaceNormalMap) combineNormals(material.normalMap, material.normalScale, normal);
    material.normalMap = normal;
    material.normalScale.set(1, 1);
    material.normalMapType = TangentSpaceNormalMap;
  } else {
    if (!material.clearcoat) {
      material.clearcoat = 1;
      material.clearcoatRoughness = .1;
    }
    combineNormals(material.clearcoatNormalMap, material.clearcoatNormalScale, normal);
    material.clearcoatNormalMap = normal;
    material.clearcoatNormalScale.set(1, 1);
  }
  return normal;
}
