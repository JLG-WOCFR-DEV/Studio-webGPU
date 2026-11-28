import { CanvasTexture, Color, MeshPhysicalNodeMaterial, NearestFilter, type Material, type Node, type Texture } from 'three/webgpu';
import { float, normalView, vec3 } from 'three/tsl';
import { FoilLightingModel, type FoilDirect } from '../glass/GlassLightingModel.js';
import { FINISHES, FINISH_ROUGHNESS } from '../glass/printFinish.js';
import { buildDecalNodes, buildLayerNodes, type DecalLayout } from '../glass/surface.js';
import type { MT, OpenPBR } from './pathtracer.js';
import { FOIL_MATERIAL_TAG, TraceLabelMaps } from './traceLabelMaps.js';
import { paperStampMaps, stampMask, STAMP_METALS, type StampSettings } from './foilStamp.js';
import type { VolumeSubject } from './volumeSubject.js';

export const OBJECT_FOILS = [
  ['holo', 'Prisme arc-en-ciel'], ['emboss', 'Dorure gaufrée'], ['nebula', 'Paillettes nébuleuses'],
  ['sparkle', 'Scintillement prismatique'], ['shatter', 'Métal facetté'], ['vortex', 'Spirale dorée'], ['volume', 'Hologramme en volume'],
] as const;
export type ObjectFoil = typeof OBJECT_FOILS[number][0];
export interface ObjectFoilLook { finish: ObjectFoil; angle: number; scale: number; variant: number; stamp?: StampSettings; subject?: VolumeSubject }

/** Atelier material stock with a spatially engraved grating. Angles are in degrees,
 * relative pitches multiply the user's setting. RGB is still evaluated by each renderer. */
interface EngravedStock {
  base: Color;
  ruling: (u: number, v: number) => { angle: number; pitch: number };
}
export const engravedStocks = new WeakMap<Material, EngravedStock>();

function makeTexture(size: number, draw: (context: CanvasRenderingContext2D) => void): CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size;
  draw(canvas.getContext('2d')!);
  const texture = new CanvasTexture(canvas);
  return texture;
}

function metadata(red: number, green: number, blue: number): CanvasTexture {
  const texture = makeTexture(1, ctx => { ctx.fillStyle = `rgb(${red},${green},${blue})`; ctx.fillRect(0, 0, 1, 1); });
  texture.magFilter = texture.minFilter = NearestFilter;
  texture.generateMipmaps = false;
  return texture;
}

function volumeTexture(subject: VolumeSubject): CanvasTexture {
  const resolution = 64, tiles = 8, side = resolution * tiles;
  if (subject.voxels.length !== resolution ** 3) throw new Error('Enregistrement volumétrique incomplet.');
  const atlas = makeTexture(side, ctx => {
    const img = ctx.createImageData(side, side);
    for (let z = 0; z < resolution; z++) {
      const left = z % tiles * resolution, bottom = Math.floor(z / tiles) * resolution;
      for (let y = 0; y < resolution; y++) {
        const row = (side - 1 - bottom - y) * side + left;
        const source = (z * resolution + y) * resolution;
        for (let x = 0; x < resolution; x++) {
          img.data[(row + x) * 4] = subject.voxels[source + x]!;
          img.data[(row + x) * 4 + 3] = 255;
        }
      }
    }
    ctx.putImageData(img, 0, 0);
  });
  atlas.generateMipmaps = false;
  atlas.minFilter = atlas.magFilter;
  return atlas;
}

function engravedMetadata(red: number, look: ObjectFoilLook, ruling: EngravedStock['ruling']): CanvasTexture {
  const size = 256;
  const texture = makeTexture(size, ctx => {
    const pixels = ctx.createImageData(size, size);
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4;
      const cut = ruling((x + .5) / size, 1 - (y + .5) / size);
      pixels.data[i] = red;
      pixels.data[i + 1] = Math.round((look.angle + cut.angle) * 256 / 360) & 255;
      pixels.data[i + 2] = 128 + Math.round(63 * Math.log2(look.scale * cut.pitch));
      pixels.data[i + 3] = 255;
    }
    ctx.putImageData(pixels, 0, 0);
  });
  texture.magFilter = texture.minFilter = NearestFilter;
  texture.generateMipmaps = false;
  return texture;
}

/** A stamped rosette in the material's native UV coordinates. Its alpha drives the die height. */
function dieMask(): CanvasTexture {
  return makeTexture(256, ctx => {
    ctx.strokeStyle = '#fff'; ctx.fillStyle = '#fff'; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.arc(128, 128, 81, 0, 2 * Math.PI); ctx.stroke();
    ctx.beginPath(); ctx.arc(128, 128, 69, 0, 2 * Math.PI); ctx.stroke();
    ctx.beginPath();
    for (let i = 0; i < 16; i++) {
      const angle = i * Math.PI / 8 - Math.PI / 2;
      const radius = i % 2 ? 18 : i % 4 ? 45 : 57;
      const x = 128 + Math.cos(angle) * radius, y = 128 + Math.sin(angle) * radius;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.closePath(); ctx.fill();
  });
}

export class ObjectFoilMaterial extends MeshPhysicalNodeMaterial {
  private readonly directFoil: FoilDirect | null;
  private readonly finishTex: CanvasTexture;
  private readonly centerTex: CanvasTexture;
  private readonly normalTex: CanvasTexture | null;

  /** Dimensions of the material's UV domain in physical metres. */
  constructor(readonly look: ObjectFoilLook, readonly widthM: number, readonly heightM: number, source: Material,
    cardNormals?: { foilNormal: Node<'vec3'>; coatNormal: Node<'vec3'> }, usePartNormal = false) {
    const finish = look.finish, id = FINISHES.indexOf(finish);
    const stock = finish === 'holo' ? engravedStocks.get(source) : undefined;
    const base = stock?.base ?? (finish === 'volume' ? new Color().setRGB(0.018, 0.042, 0.054)
      : finish === 'shatter' || finish === 'vortex' ? new Color().setRGB(0.58, 0.34, 0.09)
      : finish === 'emboss' ? new Color(STAMP_METALS[look.stamp?.metal ?? 'gold']) : new Color().setRGB(0.46, 0.47, 0.48));
    super({ color: base, metalness: 1, roughness: FINISH_ROUGHNESS[id], side: source.side });
    this.name = source.name;
    if (cardNormals) {
      this.normalNode = cardNormals.foilNormal;
      this.clearcoat = 1;
      this.clearcoatRoughness = 0.1;
      this.clearcoatNormalNode = cardNormals.coatNormal;
    }
    const red = id * 16 + look.variant;
    const angleByte = Math.round(look.angle * 256 / 360) & 255;
    const scaleByte = Math.round(Math.log2(look.scale) * 63) + 128;
    const prismaticStamp = finish === 'emboss' && look.stamp?.metal === 'prism';
    const ink = finish === 'emboss'
      ? (look.stamp?.artwork ? stampMask(look.stamp.artwork, widthM, heightM) : dieMask())
      : null;
    if (ink && prismaticStamp) {
      const size = ink.image.width;
      this.finishTex = makeTexture(size, ctx => {
        const pixels = ink.image.getContext('2d')!.getImageData(0, 0, size, size);
        for (let i = 0; i < pixels.data.length; i += 4) {
          pixels.data[i] = pixels.data[i + 3]! >= 128 ? FINISHES.indexOf('holo') * 16 : 0;
          pixels.data[i + 1] = angleByte; pixels.data[i + 2] = scaleByte; pixels.data[i + 3] = 255;
        }
        ctx.putImageData(pixels, 0, 0);
      });
      this.finishTex.magFilter = this.finishTex.minFilter = NearestFilter;
      this.finishTex.generateMipmaps = false;
    } else this.finishTex = stock && look.variant === 0 ? engravedMetadata(red, look, stock.ruling) : metadata(red, angleByte, scaleByte);
    // Same packed UV center and aperture as bottle foil. A large part receives
    // a local hologram window, like a small physical foil seal.
    const aperture = Math.round(Math.max(0, Math.min(15, 2 * Math.log2(4 * Math.min(widthM, heightM) / 0.001))));
    const subject = finish === 'volume' && look.variant >= 4 ? look.subject : undefined;
    this.centerTex = subject ? volumeTexture(subject) : metadata(128, 128, aperture);
    this.normalTex = null;
    this.directFoil = null;
    const layout: DecalLayout = { u0: 0, v0: 0, du: 1, dv: 1, widthM: widthM * 4, heightM: heightM * 4 };
    if (ink) {
      const stamp = look.stamp;
      // The normal bake reads a per-texel finish atlas at the same resolution as the mask.
      const size = ink.image.width;
      const uniformFinish = makeTexture(size, c => { c.fillStyle = `rgb(${red},0,0)`; c.fillRect(0, 0, size, size); });
      const maps = new TraceLabelMaps();
      maps.update({ ink, finish: uniformFinish, finishCenters: null, used: new Set(['emboss']) }, layout);
      this.normalTex = maps.normal.clone();
      this.normalTex.needsUpdate = true;
      this.normalMap = this.normalTex;
      this.normalScale.setScalar((stamp?.depthMM ?? .24) / .24);
      if (stamp?.paper) {
        const maps = paperStampMaps(ink.image, STAMP_METALS[stamp.metal ?? 'gold'], this.roughness);
        this.color.setRGB(1, 1, 1);
        this.roughness = 1;
        this.map = maps.color;
        this.metalnessMap = this.roughnessMap = maps.metalRough;
      }
      maps.dispose(); ink.dispose(); uniformFinish.dispose();
    }
    if (!ink || prismaticStamp) {
      // The optical graph shares the calibrated label code, with full surface coverage.
      const decal = buildDecalNodes({
        tex: this.finishTex, u0: float(0), v0: float(0), du: float(1), dv: float(1),
        wm: float(layout.widthM), hm: float(layout.heightM), inkColor: vec3(1), reliefMM: float(0), enabled: float(1),
        finishTex: this.finishTex, finishCenters: this.centerTex, volumeAtlas: subject ? this.centerTex : undefined,
        layerStyle: true, finishKinds: {
          metal: false, fluo: false, irid: false, [prismaticStamp ? 'holo' : finish]: true, holo: finish === 'holo' || prismaticStamp,
        },
      });
      const surface = buildLayerNodes(null, decal);
      this.directFoil = decal.finish?.foil?.lighting(cardNormals?.foilNormal ?? (prismaticStamp || usePartNormal ? normalView : surface.normalView), surface.tangent, surface.bitangent, float(1)) ?? null;
    }
  }

  override setupLightingModel(): FoilLightingModel {
    return new FoilLightingModel(this.clearcoat > 0, false, false, false, this.directFoil);
  }

  override customProgramCacheKey(): string {
    return `${super.customProgramCacheKey()}|${this.finishTex.uuid}`;
  }

  trace(m: OpenPBR, texture: (source: Texture, srgb: boolean, repeat?: number, repeatY?: number) => InstanceType<MT['Texture']>): void {
    m.baseColor = [this.color.r, this.color.g, this.color.b];
    m.baseMetalness = 1;
    m.specularRoughness = this.roughness;
    if (this.normalMap) {
      const map = this.normalMap;
      m.normalMap = texture(map, false, map.repeat.x, map.repeat.y);
      m.normalScale = [this.normalScale.x, this.normalScale.y];
    }
    if (this.clearcoatNormalMap) {
      const map = this.clearcoatNormalMap;
      m.coatNormalMap = texture(map, false, map.repeat.x, map.repeat.y);
      m.coatNormalScale = [this.clearcoatNormalScale.x, this.clearcoatNormalScale.y];
      m.coatWeight = this.clearcoat;
      m.coatRoughness = this.clearcoatRoughness;
    }
    if (this.map) m.map = texture(this.map, true);
    if (this.metalnessMap) m.metallicRoughnessMap = texture(this.metalnessMap, false);
    if (this.directFoil) {
      m.specularColor = [this.widthM / (1 + this.widthM), this.heightM / (1 + this.heightM), FOIL_MATERIAL_TAG];
      m.specularColorMap = texture(this.finishTex, false);
      m.specularWeightMap = texture(this.centerTex, false);
    }
  }

  override dispose(): void {
    this.finishTex.dispose(); this.centerTex.dispose(); this.normalTex?.dispose();
    this.map?.dispose(); this.metalnessMap?.dispose();
    super.dispose();
  }
}
