import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { expandInstances, loadVariants, scatterPlugin } from './gltfPhysical.js';

export async function readStaticGLB(file: File) {
  const data = await file.arrayBuffer();
  const header = new DataView(data);
  if (data.byteLength < 20 || header.getUint32(0, true) !== 0x46546c67 || header.getUint32(4, true) !== 2
      || header.getUint32(8, true) !== data.byteLength || header.getUint32(16, true) !== 0x4e4f534a
      || header.getUint32(12, true) > data.byteLength - 20) throw new Error('Choisissez un fichier GLB 2.0 valide.');
  const doc = JSON.parse(new TextDecoder().decode(new Uint8Array(data, 20, header.getUint32(12, true))));
  if ([...(doc.buffers ?? []), ...(doc.images ?? [])].some((item: { uri?: string }) => item.uri && !item.uri.startsWith('data:')))
    throw new Error('Le GLB doit contenir ses textures et ses géométries.');
  const loader = new GLTFLoader();
  loader.register(scatterPlugin as never);
  const { scene, parser } = await loader.parseAsync(data, '');
  await loadVariants(scene, parser);
  expandInstances(scene);
  return scene;
}
