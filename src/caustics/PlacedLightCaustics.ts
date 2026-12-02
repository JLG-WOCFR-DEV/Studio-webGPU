import {
  Color, FloatType, HalfFloatType, LinearFilter, Matrix4, Mesh, NearestFilter, PointLight,
  RenderTarget, Vector2, Vector3, TSL,
  type Node, type Scene, type WebGPURenderer,
} from 'three/webgpu';
import {
  Fn, If, PI, abs, clamp, dot, length, max, positionWorld, normalWorld,
  renderGroup, select, texture, uniform, vec2, vec3, vec4,
} from 'three/tsl';
import { CausticsManager } from './CausticsManager.js';
import { GlassMaterial } from '../glass/GlassMaterial.js';

const { diffuseContribution } = TSL;
const SLOTS = 4;
const MAP_SIZE = 384;
const GRID_SIZE = 256;

/** The named PointLights are the pool installed by the Studio's « Lumières à poser » panel. */
const PLACED_LIGHT_NAME = 'Lumière placée';

function lightSlot(index: number) {
  return {
    tile: new Vector2(index * MAP_SIZE, 0),
    projection: uniform(new Matrix4()).setGroup(renderGroup),
    origin: uniform(new Vector3()).setGroup(renderGroup),
    color: uniform(new Color(0, 0, 0)).setGroup(renderGroup),
    active: uniform(0).setGroup(renderGroup),
    distance: uniform(0).setGroup(renderGroup),
    decay: uniform(2).setGroup(renderGroup),
    light: null as PointLight | null,
    previousOrigin: new Vector3(),
  };
}

/**
 * Reuses one light-space tracer for the point lights. Two atlases preserve each result
 * so receivers need only two additional texture bindings, independent of the light count.
 */
export class PlacedLightCaustics {
  private readonly slots = Array.from({ length: SLOTS }, (_, index) => lightSlot(index));
  private readonly energy = new RenderTarget(MAP_SIZE * SLOTS, MAP_SIZE, {
    type: HalfFloatType, minFilter: LinearFilter, magFilter: LinearFilter, depthBuffer: false,
  });
  private readonly receivers = new RenderTarget(MAP_SIZE * SLOTS, MAP_SIZE, {
    type: FloatType, minFilter: NearestFilter, magFilter: NearestFilter, depthBuffer: false,
  });
  private readonly origin = new Vector3();
  private view: CausticsManager | null = null;
  private glassState: number[] = [];

  constructor(private readonly renderer: WebGPURenderer) {
    this.energy.texture.name = 'Caustiques des lumières à poser';
    this.receivers.texture.name = 'Récepteurs des lumières à poser';
  }

  update(scene: Scene, glass: Mesh, enabled: boolean, geometryChanged: boolean): void {
    const lights = enabled ? scene.children.filter((object): object is PointLight =>
      object instanceof PointLight && object.name === PLACED_LIGHT_NAME) : [];
    const material = glass.material;
    if (lights.some(light => light.visible && light.intensity > 0) && material instanceof GlassMaterial) {
      const attenuation = material.glass;
      const tint = attenuation.attenuationColor.value as Color;
      const state = [glass.geometry.id, material.ior, material.color.r, material.color.g, material.color.b,
        tint.r, tint.g, tint.b, attenuation.attenuationDistance.value as number, attenuation.attenuationEnabled.value as number];
      geometryChanged ||= state.some((value, i) => value !== this.glassState[i]);
      this.glassState = state;
    }

    for (const [index, slot] of this.slots.entries()) {
      const light = lights[index];
      if (!light?.visible || light.intensity <= 0) {
        slot.active.value = 0;
        slot.light = null;
        continue;
      }
      slot.active.value = 1;
      light.getWorldPosition(this.origin);
      slot.origin.value.copy(this.origin);
      slot.color.value.copy(light.color).multiplyScalar(light.intensity);
      slot.distance.value = light.distance;
      slot.decay.value = light.decay;
      if (!geometryChanged && slot.light === light && slot.previousOrigin.equals(this.origin)) continue;

      if (!this.view) {
        this.view = new CausticsManager(this.renderer, {
          mapSize: MAP_SIZE, gridSize: GRID_SIZE, extent: 1, maxRatio: 256,
          softness: 0, accumulate: false, dispersion: false,
        }, true);
        this.view.addSource(glass);
        this.renderer.initRenderTarget(this.energy);
        this.renderer.initRenderTarget(this.receivers);
      }
      this.view.update(scene, light, [glass]);
      const camera = this.view.pointCamera!;
      slot.projection.value.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
      this.renderer.copyTextureToTexture(this.view.map.texture, this.energy.texture, null, slot.tile);
      this.renderer.copyTextureToTexture(this.view.receivers.texture, this.receivers.texture, null, slot.tile);
      slot.light = light;
      slot.previousOrigin.copy(this.origin);
    }
  }

  receiverNode(): Node<'vec3'> {
    return Fn(() => {
      const energy = texture(this.energy.texture);
      const receivers = texture(this.receivers.texture);
      const contribution = vec3(0).toVar();
      const p = positionWorld.toVar();
      const n = normalWorld.toVar();
      for (const [index, slot] of this.slots.entries()) {
        If(slot.active.greaterThan(0.5), () => {
          const clip = slot.projection.mul(vec4(p, 1));
          const ndc = clip.xy.div(max(clip.w, 1e-4));
          const limit = 1 - 2 / (GRID_SIZE - 1);
          const inside = clip.w.greaterThan(0).and(abs(ndc.x).lessThan(limit)).and(abs(ndc.y).lessThan(limit));
          // Clamp to the interior of this tile before sampling the bilinear irradiance atlas.
          const local = clamp(vec2(ndc.x, ndc.y.negate()).mul(0.5).add(0.5), 0.5 / MAP_SIZE, 1 - 0.5 / MAP_SIZE);
          const uv = vec2(local.x.add(index).div(SLOTS), local.y);
          const r = receivers.sample(uv);
          const lightVector = slot.origin.sub(p);
          const d = max(length(lightVector), 1e-4);
          const direction = lightVector.div(d);
          const depthError = abs(dot(r.xyz.sub(p), direction));
          const seen = inside.and(r.w.greaterThan(0.5)).and(depthError.lessThan(max(0.008, d.mul(0.018))));
          const inverseFalloff = max(d.pow(slot.decay), 0.01).reciprocal();
          const cutoff = select(slot.distance.greaterThan(0),
            clamp(d.div(max(slot.distance, 1e-4)).pow(4).oneMinus(), 0, 1).pow(2), 1);
          const irradiance = slot.color.mul(inverseFalloff).mul(cutoff).mul(max(dot(n, direction), 0));
          const redirected = energy.sample(uv).rgb.sub(1);
          contribution.addAssign(select(seen, irradiance.mul(redirected), vec3(0)));
        });
      }
      return diffuseContribution.mul(contribution).div(PI);
    })();
  }

  dispose(): void {
    this.view?.dispose();
    this.energy.dispose();
    this.receivers.dispose();
  }
}
