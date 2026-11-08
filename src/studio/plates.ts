// Matières de la plaque (socle) de la page Studio. Textures 1k de Poly Haven (CC0) : marbre « Marble 01 », bois « Wood
// Table 001 », béton « Concrete Floor Worn 001 », copiées dans dist/plaques par tools/build.mjs. Chargées à la demande.
import { RepeatWrapping, SRGBColorSpace, TextureLoader, type Texture } from 'three/webgpu';
import type { PlateLook } from './stage.js';

export type PlateId = 'laque' | 'laque-blanche' | 'marbre' | 'bois' | 'beton' | 'acier';

interface PlateDef {
  label: string;
  look: Omit<PlateLook, 'maps'>;
  /** Préfixe des fichiers (dist/plaques/<prefixe>_diff_1k.jpg, _rough_1k, _nor_gl_1k) ; absent : matière unie. */
  maps?: string;
}

/** `laque` : le socle d'origine (noir laqué, rugosité 0,15, vernis 1). */
export const PLATES: Record<PlateId, PlateDef> = {
  'laque': { label: 'Laque noire', look: { softReflection: true, color: 0x0c0c0e, roughness: 0.15, metalness: 0, clearcoat: 1, clearcoatRoughness: 0, repeat: 1, envColor: 0x0c0c0e } },
  'laque-blanche': { label: 'Laque blanche', look: { color: 0xc9c4be, roughness: 0.3, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.02, repeat: 1, envColor: 0x6a6662 } },
  'marbre': { label: 'Marbre', maps: 'marble_01', look: { color: 0xffffff, roughness: 0.6, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.03, repeat: 1.5, envColor: 0x5c5853 } },
  'bois': { label: 'Bois', maps: 'wood_table_001', look: { color: 0xffffff, roughness: 1, metalness: 0, clearcoat: 0.6, clearcoatRoughness: 0.12, repeat: 1.5, envColor: 0x2a170c } },
  'beton': { label: 'Béton', maps: 'concrete_floor_worn_001', look: { color: 0xffffff, roughness: 1, metalness: 0, clearcoat: 0.05, clearcoatRoughness: 0.6, repeat: 1.5, envColor: 0x3a3836 } },
  'acier': { label: 'Acier brossé', look: { color: 0xb8b8bc, roughness: 0.32, metalness: 1, clearcoat: 0.02, clearcoatRoughness: 0.3, repeat: 1, envColor: 0x3c3c40 } },
};

const loader = new TextureLoader();
const cache = new Map<string, Promise<PlateLook['maps']>>();

function load(url: string, srgb: boolean): Promise<Texture> {
  return loader.loadAsync(url).then((t) => {
    t.wrapS = t.wrapT = RepeatWrapping;
    t.anisotropy = 8;
    if (srgb) t.colorSpace = SRGBColorSpace;
    return t;
  });
}

/** Matière complète (textures chargées une fois). `base` : dossier des textures (défaut « plaques/ », relatif à la page). */
export async function plateLook(id: PlateId, base = 'plaques/'): Promise<PlateLook> {
  const def = PLATES[id];
  if (!def.maps) return { ...def.look, maps: null };
  const p = def.maps;
  let maps = cache.get(p);
  if (!maps) {
    maps = Promise.all([load(`${base}${p}_diff_1k.jpg`, true), load(`${base}${p}_rough_1k.jpg`, false), load(`${base}${p}_nor_gl_1k.jpg`, false)])
      .then(([color, roughness, normal]) => ({ color, roughness, normal }));
    cache.set(p, maps);
    maps.catch(() => cache.delete(p));
  }
  return { ...def.look, maps: await maps };
}
