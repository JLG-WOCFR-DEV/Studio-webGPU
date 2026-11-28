import { registerStudioReflections } from '../render/scene-reflections.js';
import { createAdvancedReflections } from './reflections.js';

export async function startAdvanced(surface, start) {
  try {
    const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter || adapter.limits.maxSampledTexturesPerShaderStage < 24) {
      throw new Error('Les reflets avancés demandent WebGPU et au moins 24 textures par shader.');
    }
    const cacheSupported = adapter.limits.maxColorAttachmentBytesPerSample >= 48
      && adapter.limits.maxSampledTexturesPerShaderStage >= 26 && adapter.features.has('float32-blendable');
    registerStudioReflections(createAdvancedReflections, cacheSupported
      ? { maxSampledTexturesPerShaderStage: 26, maxColorAttachmentBytesPerSample: 48 }
      : { maxSampledTexturesPerShaderStage: 24 });
    await start();
    document.documentElement.dataset.reflections = 'advanced';
  } catch (error) {
    document.documentElement.dataset.error = error.message;
    delete document.documentElement.dataset.ready;
    const status = document.getElementById('status'); status.hidden = false;
    status.replaceChildren(document.createTextNode(`${error.message} `));
    const link = document.createElement('a');
    link.href = `${surface === 'studio' ? 'studio' : 'local'}.html${location.search}`;
    link.textContent = `Retour au ${surface === 'studio' ? 'Studio' : 'Lab'} standard`;
    status.append(link);
    console.error(error);
  }
}
