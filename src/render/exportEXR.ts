import { HalfFloatType, type RenderTarget, type WebGLRenderTarget, type WebGPURenderer } from 'three/webgpu';

export type EXRCompression = 'piz' | 'rle';

/** Exporte la passe couleur HDR linéaire, avant les effets photographiques et le tone mapping. */
export async function exportSceneEXR(renderer: WebGPURenderer, target: RenderTarget, compression: EXRCompression): Promise<Uint8Array> {
  const { EXRExporter, PIZ_COMPRESSION, RLE_COMPRESSION } = await import('three/addons/exporters/EXRExporter.js');
  // Les typings r187 nomment encore WebGLRenderTarget ; l'exporteur accepte RenderTarget + WebGPURenderer.
  return new EXRExporter().parse(renderer, target as WebGLRenderTarget, {
    type: HalfFloatType, textureIndex: 0, compression: compression === 'piz' ? PIZ_COMPRESSION : RLE_COMPRESSION,
  });
}

export function downloadEXR(bytes: Uint8Array, name: string): void {
  const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'image/x-exr' }));
  const link = document.createElement('a');
  link.href = url; link.download = name;
  document.body.append(link); link.click(); link.remove();
  // Laisse au navigateur le temps de démarrer la lecture de l'URL.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
