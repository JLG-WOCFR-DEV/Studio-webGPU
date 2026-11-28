// Filtre polarisant devant l'objectif (mode appareil photo du Studio).
//
// La lumière diffuse et celle des sources est supposée non polarisée : le filtre en garde la moitié, compensée par
// l'exposition comme le fait un photographe, donc la diffusion ne change pas. Le reflet d'un diélectrique (verre, vernis,
// plastique, eau) est partiellement polarisé : la composante s, perpendiculaire au plan d'incidence, domine, et l'écart
// est total à l'angle de Brewster. À travers un filtre tourné de φ dans l'image, le reflet est multiplié par
//   1 + P cos 2(φ − α),   P = (Rs − Rp) / (Rs + Rp),
// α étant la direction de s projetée dans l'image : le reflet reste entre Rp et Rs, jamais négatif ni au-delà de 1. Les
// métaux, dont le reflet est peu polarisé, ne sont pas touchés. Le facteur porte sur le reflet de base et sur le vernis de
// tout matériau physique (nœuds, matériaux classiques des GLB, verre), et sur le miroir du socle (pedestalMirror.ts).
// Simplifications : indice 1,5 pour tous, polarisation propre de l'environnement ignorée, pas de dépolarisation par la
// rugosité. Les lanceurs de rayons du Studio ne voient pas le filtre.
import { Material, NodeMaterial, PhysicalLightingModel, type Mesh, type Node, type NodeBuilder, type Object3D } from 'three/webgpu';
import { clearcoatNormalView, cross, dot, float, max, metalness, normalView, positionViewDirection, sqrt, uniform } from 'three/tsl';

/** Indice des diélectriques courants pour le degré de polarisation (verre, vernis). */
const IOR = 1.5;
/** 0 sans filtre, 1 avec ; cos 2φ et sin 2φ, φ depuis l'horizontale de l'image, sens trigonométrique. */
const strength = uniform(0), cos2 = uniform(1), sin2 = uniform(0);
/** Filtre en place et orientation de son axe, pour la photoélasticité (photoelastic.ts) : l'analyseur, c'est lui. */
export const polarizerAxis = { strength, cos2, sin2 } as const;
/** Le filtre a servi : les shaders construits depuis portent le facteur (aucun coût avant). */
let armed = false;

/** Part du reflet diélectrique qui passe le filtre, pour la normale `n` (repère de la caméra). */
export function polarizedReflection(n: Node<'vec3'>): Node<'float'> {
  const v = positionViewDirection;
  const ci = max(dot(n, v), 1e-4);
  const si2 = max(ci.mul(ci).oneMinus(), 0);
  const ct = sqrt(max(si2.div(-IOR * IOR).add(1), 0));
  const rs = ci.sub(ct.mul(IOR)).div(ci.add(ct.mul(IOR))).pow2();   // pow() de WGSL est indéfini sous zéro
  const rp = ci.mul(IOR).sub(ct).div(ci.mul(IOR).add(ct)).pow2();
  const degree = rs.sub(rp).div(max(rs.add(rp), 1e-6));
  // Direction s (normale au plan d'incidence) projetée dans l'image ; nulle de face, où le degré est nul aussi.
  const s = cross(v, n).xy;
  const s2 = max(dot(s, s), 1e-8);
  const c = s.x.mul(s.x).sub(s.y.mul(s.y)).div(s2), d = s.x.mul(s.y).mul(2).div(s2);
  // L'axe du filtre parallèle à s laisse passer le reflet, perpendiculaire il l'éteint.
  return max(float(1).add(strength.mul(degree).mul(cos2.mul(c).add(sin2.mul(d)))), 0);
}

type Finishing = {
  clearcoat: boolean; clearcoatSpecularDirect: Node<'vec3'>; clearcoatSpecularIndirect: Node<'vec3'>;
};
function install(): void {
  // En sortie de l'éclairage : le Fresnel qui partage l'énergie (diffusion, transmission) reste le Fresnel physique, seul
  // le reflet qui quitte la surface traverse le filtre.
  const model = PhysicalLightingModel.prototype as unknown as { finish(this: Finishing, builder: NodeBuilder): void };
  const finish = model.finish;
  model.finish = function (builder) {
    if (armed) {
      const { outgoingLight, reflectedLight } = builder.context as unknown as {
        outgoingLight: Node<'vec3'>; reflectedLight: { directSpecular: Node<'vec3'>; indirectSpecular: Node<'vec3'> };
      };
      const change = polarizedReflection(normalView).sub(1).mul(metalness.oneMinus()).toVar('polarized');
      (outgoingLight as Node<'vec3'> & { addAssign(n: Node): void })
        .addAssign(reflectedLight.directSpecular.add(reflectedLight.indirectSpecular).mul(change));
      if (this.clearcoat) {
        const k = polarizedReflection(clearcoatNormalView).toVar('polarizedCoat');
        this.clearcoatSpecularDirect.mulAssign(k);
        this.clearcoatSpecularIndirect.mulAssign(k);
      }
    }
    finish.call(this, builder);
  };
  // Les programmes d'avant le filtre ne doivent pas resservir : la clé des matériaux le mentionne.
  for (const proto of [NodeMaterial.prototype, Material.prototype]) {
    if (!Object.hasOwn(proto, 'customProgramCacheKey')) continue;
    const key = proto.customProgramCacheKey;
    proto.customProgramCacheKey = function () { return key.call(this) + (armed ? '|polariseur' : ''); };
  }
}
install();

export class Polarizer {
  private readonly rebuilt = new WeakSet<Material>();
  /** Matériaux refaits avec le facteur (relevé pour les tests). */
  patchedCount = 0;

  /** Filtre en place et orientation de son axe (°). Le premier usage refait les shaders de la scène. */
  set(on: boolean, angleDeg: number): void {
    const a = angleDeg * Math.PI / 90;
    cos2.value = Math.cos(a);
    sin2.value = Math.sin(a);
    strength.value = on ? 1 : 0;
    if (on) armed = true;
  }

  get active(): boolean { return strength.value > 0; }

  /** À appeler avant chaque rendu : chaque matériau d'avant le filtre est refait une fois. */
  patch(root: Object3D): void {
    if (!armed) return;
    root.traverse(o => {
      const m = (o as Mesh).material;
      if (!m) return;
      for (const x of Array.isArray(m) ? m : [m]) {
        if (this.rebuilt.has(x)) continue;
        this.rebuilt.add(x);
        this.patchedCount++;
        x.needsUpdate = true;
      }
    });
  }
}
