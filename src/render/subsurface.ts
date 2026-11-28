// Diffusion sous la surface en temps réel : ce que Jensen 2001 et la note PRMan (bake, nuage de points, ptfilter,
// brick map) calculaient en passes hors ligne, refait avec les techniques de production actuelles.
//
//   1. Profil de réflectance : diffusion normalisée de Burley (Christensen et Burley 2015), à la place du dipôle.
//      R(r) = A · (e^(−r/d) + e^(−r/3d)) / (8π d r), d = ℓ / s(A), s(A) = 1,85 − A + 7 |A − 0,8|³ (ajustement « searchlight »).
//      Paramètres : albédo et libre parcours moyen par canal, comme la note PRMan et comme OpenPBR : le lancer de rayons
//      du Studio reçoit les mêmes valeurs et sert de référence.
//   2. Diffusion en espace écran (Golubev 2018, méthode de Unity HDRP) : l'éclairage diffus sort de la passe de scène dans
//      une cible à part, puis chaque pixel le rééchantillonne selon la CDF inverse du profil. La rotation change à
//      chaque image, la TRAA moyenne le résultat. Pas de bake : la lumière peut bouger.
//   3. Transmission par l'épaisseur (Jimenez 2010, forme fermée de HDRP) : T(t) = A/4 · (e^(−t/d) + 3 e^(−t/3d)), avec
//      t mesuré depuis la lumière sur une carte de profondeur serrée autour des fruits, à la place du rayon `gather` vers
//      l'intérieur de la note. C'est ce terme qui allume un grain de raisin en contre-jour.
//   4. Texture après diffusion (« post-scatter » de HDRP) : la cible `sss` garde l'éclairement (diffus ÷ couleur de la
//      surface), l'étage floute l'éclairement puis le remultiplie par la couleur nette du pixel. Le pigment est dans la
//      peau, en surface : les pores d'un citron, les points d'une pomme, la pruine d'un raisin restent nets, seule la
//      lumière s'étale. La couleur du pixel voyage dans les canaux libres des autres cibles (normale.a, vitesse.zw).
//
// `output` garde toujours l'image complète : l'étage ajoute seulement (flou − diffus). Coupé, ou absent du GPU, le rendu
// reste juste. Les captures de la scène hors de la passe principale n'ont rien à savoir de cette cible.
import {
  BackSide, Color, DepthTexture, FloatType, Matrix4, Mesh, MeshBasicNodeMaterial, OrthographicCamera, PhysicalLightingModel, RenderTarget,
  Scene, Vector3, Vector4, MeshPhysicalNodeMaterial,
  type BufferGeometry, type Camera, type DirectionalLight, type Node, type NodeBuilder, type WebGPURenderer,
} from 'three/webgpu';
import {
  Fn, If, Loop, abs, cos, cross, diffuseColor, exp, float, floor, int, length, normalize, select, interleavedGradientNoise, ivec2, max, normalWorld, perspectiveDepthToViewZ,
  positionWorld, property, reference, renderGroup, screenCoordinate, sin, step, textureLoad, uniform, uniformArray, uv, vec2, vec3,
  vec4,
} from 'three/tsl';

/* eslint-disable @typescript-eslint/no-explicit-any */
type T = any;
export type RGB = readonly [number, number, number];

/**
 * Profils distincts dans une image (tableau d'uniforms de l'étage). L'identifiant (profil + 2 + hachage) est écrit en
 * demi-flottant : sous 16, son pas (1/128) reste plus fin que le seuil de comparaison des hachages (1/64).
 */
export const MAX_SUBSURFACE_PROFILES = 12;
/** Échantillons par pixel diffusant. Fixe : la qualité ne dépend pas du maillage, seulement de la TRAA. */
export const SUBSURFACE_SAMPLES = 21;
/** Bits d'identifiant de surface : deux grains voisins ne se mélangent pas (seuil de comparaison ci-dessous). */
const HASH_STEPS = 32;

export interface SubsurfaceProfile {
  readonly name: string;
  /** Albédo de diffusion multiple (linéaire), par canal. */
  readonly albedo: RGB;
  /** Libre parcours moyen de diffusion, en mm réels, par canal. */
  readonly mfp: RGB;
}

/** Ajustement de Christensen et Burley 2015 (éclairage « searchlight »), pour le libre parcours moyen de diffusion. */
export const burleyShape = (albedo: number): number => 1.85 - albedo + 7 * Math.abs(albedo - 0.8) ** 3;
/** Échelle d du profil à partir du libre parcours et de l'albédo. */
export const burleyD = (mfp: number, albedo: number): number => mfp / burleyShape(albedo);
/** Profil radial (∫ R 2πr dr = 1 pour A = 1). */
export const burleyProfile = (r: number, d: number): number => (Math.exp(-r / d) + Math.exp(-r / (3 * d))) / (8 * Math.PI * d * r);
/** Part de l'énergie sortie à moins de r. */
export const burleyCdf = (r: number, d: number): number => 1 - 0.25 * Math.exp(-r / d) - 0.75 * Math.exp(-r / (3 * d));
/** Inverse analytique de la CDF (Golubev 2018) : rayon r tel que burleyCdf(r, 1) = u. */
export function burleyInverseCdf(u: number): number {
  const q = 1 - u;
  const g = 1 + 4 * q * (2 * q + Math.sqrt(1 + 4 * q * q));
  const n = g ** (-1 / 3), p = g * n * n, c = 1 + p + n;
  return 3 * Math.log(c / (4 * q));
}
/** Transmission à travers une épaisseur t (intégrale du profil sur le plan opposé). */
export const burleyTransmittance = (t: number, d: number, albedo: number): number =>
  0.25 * albedo * (Math.exp(-t / d) + 3 * Math.exp(-t / (3 * d)));

/** Identifiant d'une surface diffusante : profil et, dans la partie fractionnaire, hachage du grain. */
const surfaceTag = (profile: number, hash: T): T => floor(hash.mul(HASH_STEPS)).div(HASH_STEPS).mul(0.9).add(profile + 2);

/** Éclairage diffus du fragment (direct, indirect, transmis), lu par la cible `sss` de la passe de scène. */
const sssDiffuse = property('vec3', 'SubsurfaceDiffuse') as T;

/** Couleur diffuse de la surface, plancher commun à l'écriture (÷) et à la relecture (×) par l'étage. */
export const subsurfaceAlbedo = (): T => diffuseColor.rgb.max(vec3(ALBEDO_FLOOR));
const ALBEDO_FLOOR = 0.004;

/**
 * Sortie `sss` du matériau, pour la MRT de la passe de scène : éclairement diffus (diffus ÷ couleur) et identifiant. Sans
 * identifiant (alpha < 1,5), l'étage ne touche pas le pixel.
 */
export const subsurfaceOutput = (profile: number, hash: T): T => vec4(sssDiffuse.div(subsurfaceAlbedo()), surfaceTag(profile, hash));

/**
 * Modèle d'éclairage physique dont le diffus est aussi écrit à part. `extra` : lumière ajoutée au diffus (transmission par
 * l'épaisseur, rebond coloré), pour que le flou d'écran la reçoive comme le reste.
 * `indirect` passe après toutes les lumières et avant que three additionne le diffus et le spéculaire.
 */
class SubsurfaceLightingModel extends PhysicalLightingModel {
  constructor(private readonly extra: T, private readonly indirectDiffuseScale: T, ...flags: boolean[]) {
    super(...(flags as []));
  }

  override indirect(builder: NodeBuilder): void {
    super.indirect(builder);
    const reflected = (builder as unknown as { context: { reflectedLight: T } }).context.reflectedLight;
    if (this.indirectDiffuseScale) reflected.indirectDiffuse.mulAssign(this.indirectDiffuseScale);
    if (this.extra) reflected.directDiffuse.addAssign(this.extra);
    sssDiffuse.assign(reflected.directDiffuse.add(reflected.indirectDiffuse));
  }
}

/** Matériau physique avec diffusion : `extraDiffuseNode` et `userData.sssOutput` sont posés par le fabricant du fruit. */
export class SubsurfaceMaterial extends MeshPhysicalNodeMaterial {
  static override get type(): string { return 'SubsurfaceMaterial'; }
  extraDiffuseNode: Node<'vec3'> | null = null;
  indirectDiffuseScaleNode: Node<'vec3'> | null = null;

  override setupLightingModel(): T {
    const m = this as unknown as Record<string, boolean>;
    return new SubsurfaceLightingModel(this.extraDiffuseNode, this.indirectDiffuseScaleNode, m.useClearcoat!, m.useSheen!, m.useIridescence!, m.useAnisotropy!, m.useTransmission!,
      m.useDispersion!, m.useRetroreflection ?? false, m.useDiffuseRoughness ?? false);
  }
}

/**
 * Étage de diffusion du pipeline d'image. Ses nombres sont des uniforms : régler le rayon ne recompile rien.
 * Passer `profiles` dans l'ordre des identifiants utilisés par les matériaux.
 */
export class SubsurfaceStage {
  /** 0 : étage sans effet (comparaison avant/après, sans recompilation). */
  readonly enabled = uniform(1).setGroup(renderGroup);
  /** Échelle de tous les rayons (curseur Diffusion). */
  readonly radius = uniform(1).setGroup(renderGroup);
  /** Unités de scène par mm réel (studio : 1 unité = 250 mm). */
  private readonly values: Vector4[];
  private readonly table: Vector4[] = [];
  private frame = 0;
  private readonly frameU = uniform(0).setGroup(renderGroup);

  constructor(readonly profiles: readonly SubsurfaceProfile[], private readonly unitsPerMm: number) {
    if (profiles.length > MAX_SUBSURFACE_PROFILES) throw new RangeError(`au plus ${MAX_SUBSURFACE_PROFILES} profils`);
    this.values = Array.from({ length: MAX_SUBSURFACE_PROFILES }, (_, i) => {
      const p = profiles[i];
      if (!p) return new Vector4(1e-4, 1e-4, 1e-4, 1e-4);
      const d = [0, 1, 2].map((c) => burleyD(p.mfp[c]!, p.albedo[c]!) * unitsPerMm);
      return new Vector4(d[0], d[1], d[2], Math.max(...d));
    });
    // Strates de la CDF, angle d'or : disque de Fibonacci à densité du profil.
    for (let i = 0; i < SUBSURFACE_SAMPLES; i++) {
      const a = i * 2.39996323;
      this.table.push(new Vector4(burleyInverseCdf((i + 0.5) / SUBSURFACE_SAMPLES), Math.cos(a), Math.sin(a), 0));
    }
  }

  /** Pose ou remplace un profil : uniformes seulement. */
  setProfile(id: number, p: SubsurfaceProfile): void {
    const d = [0, 1, 2].map((c) => burleyD(p.mfp[c]!, p.albedo[c]!) * this.unitsPerMm);
    this.values[id]!.set(d[0]!, d[1]!, d[2]!, Math.max(...d));
  }

  /** Échelle d (unités de scène) d'un profil, par canal : la transmission lit la même que le flou. */
  scale(id: number): Vector3 {
    const v = this.values[id]!;
    return new Vector3(v.x, v.y, v.z);
  }

  /** À chaque image : tourne le motif d'échantillons. */
  tick(): void { this.frameU.value = (this.frame = (this.frame + 1) % 64); }

  /**
   * Image `color` + couleur × (éclairement flouté − éclairement). `sss` et `depth` : textures de la passe de scène ;
   * `albedo(p)` : couleur diffuse écrite par la passe de scène au point p ; `normal` : normale de vue (texture).
   * Les échantillons sont pris dans le plan tangent de la surface puis projetés : sur une face rasante, le disque se
   * rétrécit à l'écran comme la surface, au lieu de déborder sur l'arrière-plan (flou d'écran plat surestimé).
   */
  node(color: T, sss: T, depth: T, camera: Camera, albedo: (p: T) => T, normal: T): T {
    const near = reference('near', 'float', camera), far = reference('far', 'float', camera);
    const px = uniform(1).setGroup(renderGroup).onRenderUpdate(() => camera.projectionMatrix.elements[0]!);
    const py = uniform(1).setGroup(renderGroup).onRenderUpdate(() => camera.projectionMatrix.elements[5]!);
    const profiles = uniformArray(this.values, 'vec4') as T, table = uniformArray(this.table, 'vec4') as T;
    const zAt = (p: T): T => perspectiveDepthToViewZ(depth.sample(p).level(0).r, near, far).negate();
    const N = SUBSURFACE_SAMPLES;
    return Fn(() => {
      const p0 = uv();
      const c0 = sss.sample(p0).level(0).toVar();
      const out = vec3(color.rgb).toVar();
      If(c0.a.greaterThan(1.5).and(this.enabled.greaterThan(0.5)), () => {
        const prof = profiles.element(int(c0.a.sub(2).floor())).toVar();
        const d = prof.xyz.mul(this.radius).max(vec3(1e-6)).toVar();
        const D = prof.w.mul(this.radius).max(1e-6).toVar();
        const z0 = zAt(p0).toVar();
        // Position de vue du pixel et repère tangent (l'axe Y de l'UV descend).
        const view = (p: T, z: T): T => vec3(p.x.sub(0.5).mul(2).mul(z).div(px), p.y.sub(0.5).mul(-2).mul(z).div(py), z.negate());
        const P0 = view(p0, z0).toVar();
        const n0: T = (normalize(normal.sample(p0).level(0).xyz) as T).toVar();
        const t1 = normalize(cross(select(abs(n0.y).lessThan(0.99), vec3(0, 1, 0), vec3(1, 0, 0)) as T, n0)).toVar();
        const t2 = cross(n0, t1).toVar();
        const noise = interleavedGradientNoise(screenCoordinate.xy.add(this.frameU.mul(5.588238))).mul(6.2831853).toVar();
        const cr = cos(noise).toVar(), sr = sin(noise).toVar();
        const sum = vec3(0).toVar(), weight = vec3(0).toVar();
        // Le centre garde la part du profil tombée dans la première strate : un canal à d bien plus petit que D (bleu
        // d'un fruit rouge) reste net au lieu de prendre le voisin le plus proche.
        const r0 = table.element(int(0)).x.mul(D);
        const w0 = float(N).mul(float(1).sub(exp(r0.negate().div(d)).mul(0.25)).sub(exp(r0.negate().div(d.mul(3))).mul(0.75))).toVar();
        sum.addAssign(c0.rgb.mul(w0));
        weight.addAssign(w0);
        Loop(N, ({ i }: T) => {
          const s = table.element(i).toVar();
          const r = s.x.mul(D).toVar();
          const P = P0.add(t1.mul(s.y.mul(cr).sub(s.z.mul(sr)).mul(r))).add(t2.mul(s.y.mul(sr).add(s.z.mul(cr)).mul(r))).toVar();
          const pz = P.z.negate().max(1e-4);
          const p = vec2(P.x.mul(px).div(pz).mul(0.5).add(0.5), P.y.mul(py).div(pz).mul(-0.5).add(0.5)).toVar();
          const c = sss.sample(p).level(0).toVar();
          // Distance réelle entre les deux points de la surface (relief compris), pour le profil.
          const rr = length(view(p, zAt(p)).sub(P0)).max(1e-6).toVar();
          const pdf = exp(r.negate().div(D)).add(exp(r.negate().div(D.mul(3)))).div(D.mul(r.max(1e-6)));
          const R = exp(rr.negate().div(d)).add(exp(rr.negate().div(d.mul(3)))).div(d.mul(rr));
          // Même grain seulement : la lumière ne saute pas d'un fruit à l'autre à travers l'air.
          const w = R.div(pdf).mul(step(abs(c.a.sub(c0.a)), 0.5 / HASH_STEPS)).toVar();
          sum.addAssign(c.rgb.mul(w));
          weight.addAssign(w);
        });
        out.addAssign(sum.div(weight.max(vec3(1e-6))).sub(c0.rgb).mul(albedo(p0).max(vec3(ALBEDO_FLOOR))));
      });
      return vec4(out, color.a);
    })();
  }
}

/** Lumière vue par la carte d'épaisseur : position de ses uniforms, partagés par tous les matériaux. */
export class ThicknessLight {
  readonly dir = uniform(new Vector3(0, 1, 0)).setGroup(renderGroup);
  readonly color = uniform(new Color(0, 0, 0)).setGroup(renderGroup);
  readonly matrix = uniform(new Matrix4()).setGroup(renderGroup);
  readonly range = uniform(1).setGroup(renderGroup);
  readonly camera = new OrthographicCamera();
  /** Première surface vue de la lumière (faces avant) et première sortie (faces arrière). */
  readonly target: RenderTarget;
  readonly back: RenderTarget;
  readonly last = new Vector3(Infinity, 0, 0);
  light: DirectionalLight | null = null;

  constructor(readonly size: number) {
    this.target = new RenderTarget(size, size, { depthBuffer: true, samples: 0 });
    this.target.depthTexture = new DepthTexture(size, size, FloatType);
    this.back = new RenderTarget(size, size, { depthBuffer: true, samples: 0 });
    this.back.depthTexture = new DepthTexture(size, size, FloatType);
  }
}

/**
 * Cartes de profondeur serrées autour des fruits, vues de chaque lumière. La carte d'ombre de la scène couvre tout le
 * plateau ; ici, 2048 texels sur le mètre d'un panier donnent une épaisseur lisible à l'échelle d'une drupe de framboise.
 * Scène à part sans lumière ni fond : le rendu n'est refait que si une lumière tourne (fruits fixes).
 */
export class ThicknessField {
  readonly lights: ThicknessLight[];
  private readonly scene = new Scene();
  private readonly material = new MeshBasicNodeMaterial({ colorWrite: false });
  private readonly backMaterial = new MeshBasicNodeMaterial({ colorWrite: false, side: BackSide });

  constructor(private readonly center: Vector3, private readonly radius: number, count: number, size = 2048) {
    this.lights = Array.from({ length: count }, () => new ThicknessLight(size));
  }

  add(geometry: BufferGeometry): void {
    const mesh = new Mesh(geometry, this.material);
    mesh.frustumCulled = false;
    this.scene.add(mesh);
  }

  /** Recopie la lumière dans les uniforms, et redessine la carte si elle a tourné. */
  update(renderer: WebGPURenderer): void {
    const rt = renderer.getRenderTarget();
    for (const t of this.lights) {
      const L = t.light;
      if (!L) continue;
      const dir = (t.dir.value as Vector3).copy(L.position).sub(L.target.position).normalize();
      (t.color.value as Color).copy(L.color).multiplyScalar(L.visible ? L.intensity : 0);
      if (dir.distanceToSquared(t.last) < 1e-8) continue;
      t.last.copy(dir);
      const c = t.camera, r = this.radius;
      c.left = -r; c.right = r; c.top = r; c.bottom = -r; c.near = 0.05; c.far = 2 * r + 0.1;
      c.coordinateSystem = renderer.coordinateSystem;
      c.position.copy(this.center).addScaledVector(dir, r + 0.05);
      c.lookAt(this.center);
      c.updateProjectionMatrix();
      c.updateMatrixWorld(true);
      (t.matrix.value as Matrix4).multiplyMatrices(c.projectionMatrix, c.matrixWorldInverse);
      t.range.value = c.far - c.near;
      renderer.setRenderTarget(t.target);
      renderer.clear();
      renderer.render(this.scene, c);
      // Seconde couche : la face arrière la plus proche, où la lumière ressort du premier objet traversé.
      this.scene.overrideMaterial = this.backMaterial;
      renderer.setRenderTarget(t.back);
      renderer.clear();
      renderer.render(this.scene, c);
      this.scene.overrideMaterial = null;
    }
    renderer.setRenderTarget(rt);
  }

  dispose(): void {
    for (const t of this.lights) { t.target.dispose(); t.back.dispose(); }
    this.material.dispose();
    this.backMaterial.dispose();
  }
}

/**
 * Part de la distance comptée comme de la matière au-delà du premier objet traversé et de l'épaisseur du fruit (voir
 * `transmittedLight`) : les objets suivants, que deux couches ne voient pas.
 */
const AIR_SHARE = 0.1;

/** Disque de quatre lectures autour du texel, tourné par fragment : pénombre d'épaisseur, lissée par la TRAA. */
const TAPS = [[0.35, 0.1], [-0.15, 0.62], [-0.72, -0.28], [0.3, -0.85]] as const;

/**
 * Lumière transmise par l'épaisseur, en irradiance × T(t), à ajouter au diffus. `d` et `albedo` : profil du fruit (vec3) ;
 * `seeds(dir)` : part de lumière arrêtée par les pépins sur le rayon vers la lumière (facultatif) ; `wrap` : éclairement
 * au-delà du terminateur (0,3 pour un volume, 1 pour une feuille qui transmet sur toute sa face d'ombre).
 * `own` : épaisseur du fruit lui-même. Deux couches vues de la lumière : l'entrée et la sortie du premier objet traversé.
 * Un fragment avant la sortie est dans cet objet (distance depuis l'entrée) ; au-delà, la lumière a traversé l'épaisseur
 * réelle du premier objet, puis de l'air, puis au plus `own` du fruit ; le reste (objets suivants) compte à `AIR_SHARE`.
 */
export function transmittedLight(lights: readonly ThicknessLight[], d: T, albedo: T, amount: T, wrap: T, bias: T, own: T, seeds?: (dir: T) => T): T {
  const N = normalWorld, P = positionWorld.sub(N.mul(bias));
  const noise = interleavedGradientNoise(screenCoordinate.xy).mul(6.2831853).toVar();
  const cr = cos(noise), sr = sin(noise);
  let total: T = vec3(0);
  for (const t of lights) {
    const clip = (t.matrix as T).mul(vec4(P, 1)).toVar();
    const u = clip.xy.mul(0.5).add(0.5).toVar();
    const texel = vec2(u.x, u.y.oneMinus()).mul(t.size).toVar();
    let sum: T = vec3(0);
    for (const [a, b] of TAPS) {
      const off = vec2(cr.mul(a).sub(sr.mul(b)), sr.mul(a).add(cr.mul(b))).mul(1.5);
      const at = ivec2(texel.add(off).clamp(vec2(0), vec2(t.size - 1)));
      const front = textureLoad(t.target.depthTexture!, at).r, exit = textureLoad(t.back.depthTexture!, at).r;
      const raw = clip.z.sub(front).max(0).mul(t.range);
      const first = exit.sub(front).max(0).mul(t.range);
      const rest = raw.sub(first).max(0);
      const inside = clip.z.lessThanEqual(exit.add(bias.div(t.range)));
      const dist = select(inside, raw, first.add(rest.min(own)).add(rest.sub(own).max(0).mul(AIR_SHARE)));
      sum = sum.add(exp(dist.negate().div(d)).add(exp(dist.negate().div(d.mul(3))).mul(3)));
    }
    const facing = max(float(0), N.dot(t.dir).negate().add(wrap)).div(wrap.add(1));
    const blocked = seeds ? seeds(t.dir) : float(1);
    total = total.add(sum.mul(0.25 / TAPS.length).mul(albedo).mul(t.color).mul(facing).mul(blocked).mul(1 / Math.PI));
  }
  return total.mul(amount);
}
