import { LoadingManager, type Material, type Texture } from 'three/webgpu';

/**
 * Document MaterialX importé : ses fichiers sources (gardés pour la bibliothèque locale) et les matières traduites
 * par le MaterialXLoader de three. Les matières d'un même document partagent leurs textures : on libère le document
 * entier, quand plus aucune pièce ne s'en sert (ImportedObject).
 */
export interface MaterialXDocument {
  /** Nom affiché : celui du fichier .mtlx ou de l'archive. */
  readonly name: string;
  /** Le .mtlx (ou l'archive .mtlx.zip) en tête, puis les images qui l'accompagnent. */
  readonly files: readonly File[];
  readonly materials: ReadonlyMap<string, Material>;
  /** Problèmes de traduction : nœuds non pris en charge, textures introuvables. */
  readonly errors: readonly string[];
  readonly warnings: readonly string[];
  /** Texte XML du document (celui de l'archive pour un .mtlx.zip) : relu par le traducteur de Mutracer. */
  readonly text: string;
  /** Images jointes, par nom de fichier en minuscules : celles de l'archive, sinon les fichiers choisis avec le .mtlx. */
  readonly images: ReadonlyMap<string, Blob>;
  dispose(): void;
}

const isDocument = (f: File) => /\.mtlx$/i.test(f.name) || /\.zip$/i.test(f.name);
const baseName = (url: string) => {
  const clean = url.split(/[?#]/)[0]!;
  let name = clean.slice(clean.lastIndexOf('/') + 1);
  try { name = decodeURIComponent(name); } catch { /* nom laissé tel quel */ }
  return name.toLowerCase();
};

/** Textures référencées par les nœuds TSL d'une matière (TextureNode.value). */
function texturesOf(material: Material, into: Set<Texture>): void {
  const seen = new Set<object>();
  const visit = (value: unknown, depth: number): void => {
    if (!value || typeof value !== 'object' || seen.has(value) || depth > 64) return;
    seen.add(value);
    const node = value as { isNode?: boolean; isTexture?: boolean; value?: unknown; getChildren?: () => Iterable<unknown> };
    if (node.isTexture) { into.add(value as Texture); return; }
    if (!node.isNode) return;
    if ((node.value as { isTexture?: boolean } | undefined)?.isTexture) into.add(node.value as Texture);
    for (const child of node.getChildren?.() ?? []) visit(child, depth + 1);
  };
  for (const [key, value] of Object.entries(material)) if (key.endsWith('Node')) visit(value, 0);
}

/** Texte du document et images qui l'accompagnent (archive .mtlx.zip lue avec fflate, comme le fait MaterialXLoader). */
async function documentSources(main: File, attached: readonly File[]): Promise<{ text: string; images: Map<string, Blob> }> {
  const images = new Map<string, Blob>(attached.map(f => [f.name.toLowerCase(), f]));
  const bytes = new Uint8Array(await main.arrayBuffer());
  if (!(bytes[0] === 0x50 && bytes[1] === 0x4b)) return { text: new TextDecoder().decode(bytes), images };
  const { unzipSync } = await import('three/addons/libs/fflate.module.js');
  let text = '';
  for (const [path, data] of Object.entries(unzipSync(bytes))) {
    const name = path.slice(path.replace(/\\/g, '/').lastIndexOf('/') + 1).toLowerCase();
    if (name.endsWith('.mtlx')) text = new TextDecoder().decode(data);
    else if (name) images.set(name, new Blob([data as Uint8Array<ArrayBuffer>]));
  }
  return { text, images };
}

/**
 * Charge un document MaterialX choisi par l'utilisateur : un .mtlx seul (procédural), un .mtlx avec ses images
 * (sélection multiple : les chemins du document sont rapprochés des fichiers par leur nom), ou une archive .mtlx.zip.
 */
export async function loadMaterialX(chosen: readonly File[]): Promise<MaterialXDocument> {
  const files = [...chosen];
  const main = files.find(isDocument);
  if (!main) throw new Error('Choisissez un fichier .mtlx ou une archive .mtlx.zip.');
  files.splice(files.indexOf(main), 1);
  files.unshift(main);

  const urls = new Map<string, string>();
  for (const f of files.slice(1)) urls.set(f.name.toLowerCase(), URL.createObjectURL(f));
  const documentURL = URL.createObjectURL(main);
  const manager = new LoadingManager();
  // Les textures du document visent des chemins relatifs au .mtlx d'origine : servies depuis les fichiers joints.
  manager.setURLModifier(url => url === documentURL ? url : urls.get(baseName(url)) ?? url);
  // Chargé à la demande : le traducteur MaterialX (≈ 4 700 lignes) n'alourdit pas l'ouverture du Studio.
  const { MaterialXLoader } = await import('three/addons/loaders/MaterialXLoader.js');
  const loader = new MaterialXLoader(manager);
  try {
    const { text, images } = await documentSources(main, files.slice(1));
    const result = await loader.loadAsync(documentURL, { throwOnErrors: false });
    const materials = new Map(Object.entries(result.materials) as [string, Material][]);
    if (!materials.size) {
      const reason = result.errors[0]?.message;
      throw new Error(reason ? `Aucune matière traduite : ${reason}` : 'Ce document ne contient aucune matière (surfacematerial).');
    }
    const textures = new Set<Texture>();
    for (const m of materials.values()) {
      texturesOf(m, textures);
      m.userData.materialX = main.name;
    }
    let disposed = false;
    return {
      name: main.name.replace(/\.zip$/i, '').replace(/\.mtlx$/i, ''),
      files,
      materials,
      errors: result.errors.map(e => e.message),
      warnings: result.warnings.map(w => w.message),
      text,
      images,
      dispose() {
        if (disposed) return;
        disposed = true;
        for (const m of materials.values()) m.dispose();
        for (const t of textures) t.dispose();
      },
    };
  } finally {
    // Les images sont décodées une fois le document résolu : les adresses blob ne servent plus.
    loader.dispose();
    URL.revokeObjectURL(documentURL);
    for (const url of urls.values()) URL.revokeObjectURL(url);
  }
}

const MISSING_IMAGE = /Failed to load texture "([^"]+)"/;

/** Images du document que le chargeur n'a pas trouvées (noms de fichier). */
export function missingImages(doc: MaterialXDocument): string[] {
  return [...doc.errors, ...doc.warnings].flatMap(m => MISSING_IMAGE.exec(m)?.[1] ?? []).map(uri => uri.slice(uri.lastIndexOf('/') + 1));
}

/** Erreurs de traduction qui rendent la matière inutilisable (nœud inconnu, graphe cassé) : tout sauf les images manquantes. */
export function blockingErrors(doc: MaterialXDocument): string[] {
  return doc.errors.filter(m => !MISSING_IMAGE.test(m));
}
