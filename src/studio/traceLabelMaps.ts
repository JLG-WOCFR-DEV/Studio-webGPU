import { CanvasTexture, type Texture } from 'three/webgpu';
import type { DecalLayout } from '../glass/surface.js';
import { FINISH_ROUGHNESS } from '../glass/printFinish.js';
import type { LayerLabel } from './layers.js';
type FinishAtlases = Pick<LayerLabel, 'finish' | 'ink' | 'finishCenters' | 'used'>;

/** Reserved RGB tag for the shader adapters. Red/green store the physical label dimensions. */
export const FOIL_MATERIAL_TAG = 0.77123;

function texture(name: string): CanvasTexture {
  const t = new CanvasTexture(document.createElement('canvas'));
  t.name = name;
  return t;
}

function canvasContext(t: Texture, width: number, height: number): CanvasRenderingContext2D {
  const c = t.image as HTMLCanvasElement;
  if (c.width !== width || c.height !== height) { c.width = width; c.height = height; }
  return c.getContext('2d', { willReadFrequently: true })!;
}

function rgba(t: Texture): ImageData {
  const c = t.image as HTMLCanvasElement;
  return canvasContext(t, c.width, c.height).getImageData(0, 0, c.width, c.height);
}

/** Auxiliary atlas for path tracing. The original ink alpha continues to cut the sleeve. */
export class TraceLabelMaps {
  readonly material = texture('Studio étiquette · métal/rugosité');
  readonly color = texture('Studio étiquette · encre et feuille');
  readonly normal = texture('Studio étiquette · gaufrage');
  private readonly emptyCenter = texture('Studio étiquette · centre neutre');
  private version = -1;
  private reliefVersion = '';

  center(label: FinishAtlases): Texture {
    if (label.finishCenters) return label.finishCenters;
    canvasContext(this.emptyCenter, 1, 1);
    return this.emptyCenter;
  }

  update(label: FinishAtlases, layout: DecalLayout): void {
    const key = `${layout.widthM}|${layout.heightM}`;
    if (this.version === label.finish.version && this.reliefVersion === key) return;
    const field = rgba(label.finish), ink = rgba(label.ink);
    const { width, height } = field;
    const mr = canvasContext(this.material, width, height);
    const mrPixels = mr.createImageData(width, height);
    const relief = label.used.has('emboss') ? new Float32Array(width * height) : null;
    for (let y = 0; y < height; y++) {
      const inkRow = Math.floor((y + 0.5) * ink.height / height) * ink.width;
      for (let x = 0; x < width; x++) {
        const index = y * width + x, i = index * 4;
        const code = field.data[i]!, finish = code >> 4;
        mrPixels.data[i + 1] = Math.round(255 * (FINISH_ROUGHNESS[finish] ?? 0.45));
        mrPixels.data[i + 2] = finish === 3 || finish >= 5 ? 255 : 0;
        mrPixels.data[i + 3] = 255;
        if (relief && finish === 6) {
          const j = (inkRow + Math.floor((x + 0.5) * ink.width / width)) * 4;
          relief[index] = ink.data[j + 3]! / 255 * (((code & 15) === 1) ? -1 : 1) * 0.00024;
        }
      }
    }
    mr.putImageData(mrPixels, 0, 0);
    this.material.needsUpdate = true;

    const color = canvasContext(this.color, ink.width, ink.height);
    for (let y = 0; y < ink.height; y++) {
      const finishRow = Math.floor((y + 0.5) * height / ink.height) * width;
      for (let x = 0; x < ink.width; x++) {
        const i = (y * ink.width + x) * 4;
        if (!ink.data[i + 3]) continue;
        const finish = field.data[(finishRow + Math.floor((x + 0.5) * width / ink.width)) * 4]! >> 4;
        if (finish < 5 || finish === 6) continue;
        // Same linear albedos as the real-time PBR foil substrates, encoded in sRGB.
        const gold = finish === 9 || finish === 10;
        ink.data[i] = finish === 11 ? 36 : gold ? 200 : 181;
        ink.data[i + 1] = finish === 11 ? 58 : gold ? 158 : 182;
        ink.data[i + 2] = finish === 11 ? 66 : gold ? 85 : 184;
      }
    }
    color.putImageData(ink, 0, 0);
    this.color.needsUpdate = true;

    if (relief) {
      const normal = canvasContext(this.normal, width, height);
      const pixels = normal.createImageData(width, height);
      // UV v increases upwards, while the atlas rows run down. Difference across
      // a finite physical span so the same die depth works across label sizes.
      const dx = Math.max(1, Math.round(0.00032 * width / (layout.widthM * 0.25)));
      const dy = Math.max(1, Math.round(0.00032 * height / (layout.heightM * 0.25)));
      const stepU = 2 * dx * layout.widthM * 0.25 / width;
      const stepV = 2 * dy * layout.heightM * 0.25 / height;
      for (let y = 0; y < height; y++) {
        const cy = y * width, bottom = Math.min(height - 1, y + dy) * width, top = Math.max(0, y - dy) * width;
        for (let x = 0; x < width; x++) {
          const index = cy + x, i = index * 4;
          let u = 0, v = 0;
          if ((field.data[i]! >> 4) === 6) {
            u = (relief[cy + Math.max(0, x - dx)]! - relief[cy + Math.min(width - 1, x + dx)]!) / stepU;
            v = (relief[bottom + x]! - relief[top + x]!) / stepV;
          }
          const length = Math.hypot(u, v, 1);
          pixels.data[i] = Math.round(127.5 + 127.5 * u / length);
          pixels.data[i + 1] = Math.round(127.5 + 127.5 * v / length);
          pixels.data[i + 2] = Math.round(127.5 + 127.5 / length);
          pixels.data[i + 3] = 255;
        }
      }
      normal.putImageData(pixels, 0, 0);
      this.normal.needsUpdate = true;
    }
    this.version = label.finish.version;
    this.reliefVersion = key;
  }

  dispose(): void {
    this.material.dispose(); this.color.dispose(); this.normal.dispose(); this.emptyCenter.dispose();
  }
}
