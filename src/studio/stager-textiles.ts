// Cartes réellement exportées depuis Adobe Substance 3D Stager, voir sources/stager-textiles-v1.
import { RepeatWrapping, SRGBColorSpace, TextureLoader, type Texture, type MeshPhysicalNodeMaterial } from 'three/webgpu';
import { fwidth, length, materialColor, normalMap, smoothstep, texture, uv, vec2 } from 'three/tsl';
import { textileUniforms } from './textile-controls.js';

type Textile = 'satin' | 'silk';
type Maps = { color: Texture; surface: Texture; normal: Texture; anisotropy: Texture };
const loaded = new Map<Textile, Maps>();
const pending = new Map<Textile, Promise<void>>();

/** Chargement à la demande, avant la construction/compilation du décor. Échec : tissu procédural conservé. */
export async function prepareStagerTextile(decor: string): Promise<void> {
  const kind = decor === 'soie' || decor === 'satinrose' ? 'satin' : decor === 'soiefluide' ? 'silk' : null;
  if (!kind || loaded.has(kind)) return;
  let job = pending.get(kind);
  if (!job) {
    const loader = new TextureLoader();
    // Cartes de données en WebP (tools/compress-textures.py, mesures dans manifest.json) ; le PNG d'origine sert de repli.
    const read = async (name: string, srgb = false, fallback?: string): Promise<Texture> => {
      const url = (file: string) => `textiles/stager-v1/${kind}-${file}`;
      let map: Texture;
      try { map = await loader.loadAsync(url(name)); } catch (error) {
        if (!fallback) throw error;
        console.warn(`Texture ${url(name)} illisible, repli sur ${fallback}`);
        map = await loader.loadAsync(url(fallback));
      }
      map.wrapS = map.wrapT = RepeatWrapping;
      map.anisotropy = 8;
      if (srgb) map.colorSpace = SRGBColorSpace;
      return map;
    };
    job = (async () => {
      const results = await Promise.allSettled([read('color.jpg', true), read('surface.webp', false, 'surface.png'), read('normal.webp', false, 'normal.png'), read('anisotropy.webp', false, 'anisotropy.png')]);
      if (results.some(r => r.status === 'rejected')) {
        for (const r of results) if (r.status === 'fulfilled') r.value.dispose();
        throw new Error(`Textures Stager ${kind} indisponibles`);
      }
      const [color, surface, normal, anisotropy] = results.map(r => (r as PromiseFulfilledResult<Texture>).value) as [Texture, Texture, Texture, Texture];
      loaded.set(kind, { color, surface, normal, anisotropy });
    })();
    pending.set(kind, job);
  }
  try { await job; } catch (error) {
    pending.delete(kind);
    console.warn(error);
  }
}

/** Une tuile représente 64 mm (échelle artistique de fibres fines ; 1 unité Studio = 250 mm). */
export function applyStagerTextile(m: MeshPhysicalNodeMaterial, kind: Textile, span: [number, number]): void {
  const maps = loaded.get(kind);
  if (!maps) return;
  const controls = textileUniforms(m);
  const st = uv().mul(vec2(...span)).mul(250 / 64).mul(controls.fineness);
  const surface = texture(maps.surface, st);
  const direction = texture(maps.anisotropy, st);
  const unresolved = smoothstep(1, 6, length(fwidth(st.mul(2048))));
  // La couleur source neutre E0E0E0 devient une modulation ; la teinte du Studio reste éditable.
  m.colorNode = materialColor.mul(texture(maps.color, st).rgb.div(0.7454).clamp(0.78, 1.12));
  m.normalNode = normalMap(texture(maps.normal, st).rgb, vec2(kind === 'satin' ? 0.5 : 0.35).mul(controls.relief));
  m.roughnessNode = surface.g.add(unresolved.mul(0.045)).clamp(0.22, 0.65);
  m.aoNode = surface.r.mix(1, 0.65);
  // glTF : RG direction signée, B intensité. Les cartes suivent les UV du drapé.
  m.anisotropyNode = direction.rg.mul(2).sub(1).normalize().mul(direction.b).mul(kind === 'satin' ? 0.88 : 0.72);
  m.name = kind === 'satin' ? 'Satin • Substance Stager' : 'Soie • Substance Stager';
  m.userData.stagerTextile = { kind, tileMillimeters: 64, textureSize: 2048 };
}
