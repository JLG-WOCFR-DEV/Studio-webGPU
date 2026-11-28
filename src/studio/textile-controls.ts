import type { Material, MeshPhysicalNodeMaterial, Node } from 'three/webgpu';
import { max, min, mix, uniform } from 'three/tsl';

export interface TextileSettings { fineness: number; relief: number; brightness: number }
export const TEXTILE_DEFAULTS: Readonly<TextileSettings> = { fineness: 1, relief: 1, brightness: 1 };
export const TEXTILE_MIN: Readonly<TextileSettings> = { fineness: 0.25, relief: 0, brightness: 0 };
export const TEXTILE_MAX: Readonly<TextileSettings> = { fineness: 4, relief: 3, brightness: 2 };
export interface TextileControls {
  get(): TextileSettings;
  set(settings: Partial<TextileSettings>): void;
}
const makeUniforms = () => ({ fineness: uniform(1), relief: uniform(1), brightness: uniform(1) });
const uniforms = new WeakMap<Material, ReturnType<typeof makeUniforms>>();

/** Chaque matériau garde ses uniforms ; les textures partagées restent immuables. */
export function textileUniforms(material: Material): ReturnType<typeof makeUniforms> {
  let value = uniforms.get(material);
  if (!value) { value = makeUniforms(); uniforms.set(material, value); }
  return value;
}

/** Réponse mate à 0, finition d'origine à 1, reflets plus serrés à 2. */
export function textileBrilliance(material: MeshPhysicalNodeMaterial): void {
  const { brightness } = textileUniforms(material);
  const roughness = material.roughnessNode! as Node<'float'>;
  material.roughnessNode = mix(0.9, roughness, min(brightness, 1)).div(max(brightness, 1)).clamp(0.08, 0.95);
  if (material.sheenNode) material.sheenNode = (material.sheenNode as Node<'vec3'>).mul(brightness);
}

/** Relie le fond et le sol d'un même décor, sans coupler deux scènes différentes. */
export function collectTextileControls(materials: Material[]): TextileControls | undefined {
  const nodes = [...new Set(materials)].map(m => uniforms.get(m)).filter(n => n !== undefined);
  if (!nodes.length) return undefined;
  const state: TextileSettings = { ...TEXTILE_DEFAULTS };
  return {
    get: () => ({ ...state }),
    set(next) {
      for (const key of Object.keys(TEXTILE_DEFAULTS) as (keyof TextileSettings)[]) {
        const value = next[key];
        if (typeof value !== 'number' || !Number.isFinite(value)) continue;
        state[key] = Math.min(TEXTILE_MAX[key], Math.max(TEXTILE_MIN[key], value));
        for (const n of nodes) n[key].value = state[key];
      }
    },
  };
}
