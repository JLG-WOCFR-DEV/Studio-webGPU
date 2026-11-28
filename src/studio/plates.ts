// Matières de la plaque (socle) de la page Studio. Textures 1k de Poly Haven (CC0) : marbre « Marble 01 », bois « Wood
// Table 001 », béton « Concrete Floor Worn 001 », copiées dans dist/plaques par tools/build.mjs. Chargées à la demande.
import { DataTexture, LinearMipmapLinearFilter, RepeatWrapping, SRGBColorSpace, TextureLoader, type Texture } from 'three/webgpu';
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
  'laque': { label: 'Laque noire', look: { softReflection: true, color: 0x0c0c0e, roughness: 0.18, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.045, normalScale: 0.08, repeat: 28, envColor: 0x0c0c0e } },
  'laque-blanche': { label: 'Laque blanche', look: { color: 0xc9c4be, roughness: 0.27, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.065, normalScale: 0.06, repeat: 28, envColor: 0x6a6662 } },
  'marbre': { label: 'Marbre', maps: 'marble_01', look: { color: 0xffffff, roughness: 0.5, metalness: 0, clearcoat: 0.12, clearcoatRoughness: 0.07, normalScale: 0.12, repeat: 1.5, envColor: 0x5c5853 } },
  'bois': { label: 'Bois', maps: 'wood_table_001', look: { color: 0xffffff, roughness: 0.85, metalness: 0, clearcoat: 0.32, clearcoatRoughness: 0.2, normalScale: 0.32, repeat: 1.5, envColor: 0x2a170c } },
  'beton': { label: 'Béton', maps: 'concrete_floor_worn_001', look: { color: 0xffffff, roughness: 1, metalness: 0, clearcoat: 0, clearcoatRoughness: 0.7, normalScale: 0.5, repeat: 1.5, envColor: 0x3a3836 } },
  'acier': { label: 'Acier brossé', look: { color: 0xb8b8bc, roughness: 0.34, metalness: 1, clearcoat: 0, clearcoatRoughness: 0.3, anisotropy: 0.65, normalScale: 0.2, repeat: 12, envColor: 0x3c3c40 } },
};

const loader = new TextureLoader();
const cache = new Map<string, Promise<PlateLook['maps']>>();
const finishes = new Map<string, NonNullable<PlateLook['maps']>>();

/** Textures répétables, mipmaps : grain de laque et brossage restent stables en rasant. */
function finishMaps(metal: boolean): NonNullable<PlateLook['maps']> {
  const key = metal ? 'metal' : 'lacquer';
  const existing = finishes.get(key); if (existing) return existing;
  const size = 256, col = new Uint8Array(size * size * 4), rough = col.slice(), normals = col.slice();
  const tau = Math.PI * 2;
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const u=x/size*tau, v=y/size*tau, i=(y*size+x)*4;
    const grain=metal ? (Math.sin(v*61)+0.35*Math.sin(v*37+Math.sin(u)*0.3))/1.35
      : Math.sin(u*13+0.6*Math.sin(v*7))*Math.sin(v*17+0.4*Math.cos(u*5));
    const dx=metal ? Math.sin(u)*0.015 : Math.cos(u*13+0.6*Math.sin(v*7))*0.22;
    const dy=metal ? grain*0.38 : Math.cos(v*17+0.4*Math.cos(u*5))*0.22;
    const l=Math.hypot(dx,dy,1);
    col.set([255,255,255,255],i);
    const r=Math.round(225+grain*(metal?28:12)); rough.set([r,r,r,255],i);
    normals.set([Math.round((dx/l*.5+.5)*255),Math.round((dy/l*.5+.5)*255),Math.round((1/l*.5+.5)*255),255],i);
  }
  const make=(data:Uint8Array,srgb=false):Texture=>{
    const t=new DataTexture(data,size,size); t.wrapS=t.wrapT=RepeatWrapping;
    t.generateMipmaps=true; t.minFilter=LinearMipmapLinearFilter; t.anisotropy=8;
    if(srgb)t.colorSpace=SRGBColorSpace; t.needsUpdate=true; return t;
  };
  const result={color:make(col,true),roughness:make(rough),normal:make(normals)};
  finishes.set(key,result); return result;
}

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
  if (!def.maps) return { ...def.look, maps: finishMaps(id === 'acier') };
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
