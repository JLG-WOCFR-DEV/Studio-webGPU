import type { Node } from 'three/webgpu';
import type { VXGIVolume } from 'three/addons/lighting/vxgi/VXGIVolume.js';

export function vxgiIrradiance(volume: VXGIVolume, options?: { coneCount?: number }):
  (position: Node<'vec3'>, normal: Node<'vec3'>, sample?: Node<'float'>) => Node<'vec3'>;
