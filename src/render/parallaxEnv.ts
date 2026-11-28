// Reflets d'environnement à parallaxe corrigée (cube map projetée sur une boîte, « box-projected / parallax-corrected
// cubemap », Bjorke 2004, Lagarde 2012 ; `getParallaxCorrectNormal` de three/tsl pour une boîte centrée sur la capture).
//
// Une PMREM capturée en un point suppose son contenu à l'infini : le reflet d'une boîte à lumière posée à 2 m garde la
// même direction partout sur l'objet et quand on le déplace. Ici, le rayon réfléchi part du point de la surface, coupe
// la boîte qui approche le contenu de la capture (murs du cyclorama, boîtes à lumière), et c'est la direction de la
// capture vers ce point qui lit la PMREM : le reflet reste ancré au décor. Le point de surface est ramené dans la boîte
// avant le calcul : une surface qui en déborde (sol, mur d'un décor) prend la correction du point le plus proche, sans
// couture au bord de la boîte.
//
// Branchement : seule la PMREM d'une texture enregistrée (`registerParallaxBox`, faite par stage.ts pour chacun de ses
// environnements) est corrigée, pour les reflets (base et vernis, pas l'irradiance) des matériaux des objets ; ceux du
// plateau et des décors en sont exclus (`excludeFromParallax`), comme les autres environnements (studio des lunettes,
// équirectangulaire à l'infini). `?parallaxenv=0` : rien n'est compilé (mesure).
// Interrupteur à chaud : uniform (`setParallaxEnv`), sans recompilation.
import { Material, NodeMaterial, PMREMNode, Vector3, type Mesh, type Node, type NodeBuilder, type Object3D, type Texture } from 'three/webgpu';
import { clamp, float, max, min, mix, normalize, positionWorld, step, uniform } from 'three/tsl';

const query = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('parallaxenv');
/** Correction compilée dans les matériaux (faux seulement avec `?parallaxenv=0`). */
const compiled = query !== '0';
/** Réglage de départ : actif sauf `?parallaxenv=0`. */
export const PARALLAX_ENV_DEFAULT = compiled;
const enabled = uniform(PARALLAX_ENV_DEFAULT ? 1 : 0);

const vec3Uniform = (v: Vector3) => uniform(v.clone());
interface Box { probe: ReturnType<typeof vec3Uniform>; min: ReturnType<typeof vec3Uniform>; max: ReturnType<typeof vec3Uniform> }
const boxes = new WeakMap<Texture, Box>();

/**
 * Déclare la boîte (monde) qui approche le contenu de l'environnement `texture`, capturé en `probe`. Rappeler avec la
 * même texture (environnement re-rendu) met la boîte à jour sans recompilation.
 */
export function registerParallaxBox(texture: Texture, probe: Vector3, boxMin: Vector3, boxMax: Vector3): void {
  const b = boxes.get(texture);
  if (b) { b.probe.value.copy(probe); b.min.value.copy(boxMin); b.max.value.copy(boxMax); return; }
  boxes.set(texture, { probe: vec3Uniform(probe), min: vec3Uniform(boxMin), max: vec3Uniform(boxMax) });
}

/**
 * Matériaux du plateau (cyclorama, socle, murs, sols et piédestaux des décors) : sans correction. Ils ne bougent pas
 * (rien à ancrer), leur aspect a été réglé sur l'environnement à l'infini, et leurs grandes surfaces touchent les faces de
 * la boîte, où la projection dégénère (reflet démesuré d'une boîte à lumière dans le socle miroir).
 */
export function excludeFromParallax(root: Object3D): void {
  root.traverse((o) => {
    const m = (o as Mesh).material;
    if (m) for (const x of Array.isArray(m) ? m : [m]) x.userData.noParallaxEnv = true;
  });
}

/** Correction active (uniform : effet immédiat ; sans effet si `?parallaxenv=0`). */
export function setParallaxEnv(on: boolean): void { enabled.value = on ? 1 : 0; }
export function parallaxEnvActive(): boolean { return compiled && (enabled.value as number) > 0.5; }
export const parallaxEnvCompiled = compiled;

/** Direction de lecture corrigée pour la direction monde `dir` (reflet ou normale) au point de surface courant. */
function correct(dir: Node<'vec3'>, b: Box): Node<'vec3'> {
  const d = normalize(dir).toVar();
  const eps = float(1e-4);
  const p = clamp(positionWorld, b.min.add(1e-3), b.max.sub(1e-3)).toVar();
  // Composantes écartées de zéro, signe gardé (step : 1 où d ≥ 0) : distances finies le long des axes.
  const safe = mix(min(d, eps.negate()), max(d, eps), step(0, d));
  const tFar = max(b.max.sub(p).div(safe), b.min.sub(p).div(safe));
  const t = min(min(tFar.x, tFar.y), tFar.z);
  const hit = normalize(p.add(d.mul(t)).sub(b.probe));
  return mix(d, hit, enabled);
}

if (compiled) {
  const proto = PMREMNode.prototype as unknown as {
    setup(this: { uvNode: Node | null; value: Texture | null }, builder: NodeBuilder): Node;
  };
  const setup = proto.setup;
  proto.setup = function (builder) {
    const ctx = builder.context as {
      getUV?: (node: unknown, builder: NodeBuilder) => Node<'vec3'>; getTextureLevel?: (node: unknown) => Node & { isConstNode?: boolean; value?: unknown };
    };
    const b = this.uvNode === null && this.value && !builder.material?.userData.noParallaxEnv ? boxes.get(this.value) : undefined;
    // Irradiance (niveau constant 1 : createIrradianceContext de three) : lumière diffuse venue de tout l'hémisphère,
    // laissée telle quelle ; seuls les reflets (base, vernis) sont corrigés.
    const level = b ? ctx.getTextureLevel?.(this) : undefined;
    if (!b || !ctx.getUV || (level?.isConstNode && level.value === 1)) return setup.call(this, builder);
    // Le contexte (reflet, vernis) donne la direction ; la PMREM lit la direction corrigée.
    this.uvNode = correct(ctx.getUV(this, builder), b);
    try { return setup.call(this, builder); } finally { this.uvNode = null; }
  };
  // Deux matériaux identiques dont l'un lit une envMap sans boîte ne partagent pas de programme.
  for (const p of [NodeMaterial.prototype, Material.prototype]) {
    if (!Object.hasOwn(p, 'customProgramCacheKey')) continue;
    const key = p.customProgramCacheKey;
    p.customProgramCacheKey = function (this: Material & { envMap?: Texture | null }) {
      const env = this.envMap;
      return key.call(this) + (env && !boxes.has(env) ? '|penv0' : '') + (this.userData.noParallaxEnv ? '|penvX' : '');
    };
  }
}
