import type { WebGPURenderer, Scene, Camera, Object3D } from 'three/webgpu';
import type { pass } from 'three/tsl';

/** Extension facultative du rendu de la scène. Absente des pages stables. */
export interface SceneReflections {
  configure(enabled: boolean): void;
  invalidate(): void;
  beforeRender(): void;
  render?(draw: () => void): void;
  dispose(): void;
}
export type SceneReflectionsFactory = (options: {
  renderer: WebGPURenderer; scene: Scene; camera: Camera;
  scenePass: ReturnType<typeof pass>; exclude: Object3D[];
}) => SceneReflections;

export let studioReflectionsFactory: SceneReflectionsFactory | null = null;
export let studioReflectionsLimits: Record<string, number> = { maxSampledTexturesPerShaderStage: 24 };
/** Enregistré avant le chargement du Studio ou du Lab en mode Reflets avancés. */
export function registerStudioReflections(factory: SceneReflectionsFactory, limits = studioReflectionsLimits): void {
  studioReflectionsFactory = factory;
  studioReflectionsLimits = limits;
}
