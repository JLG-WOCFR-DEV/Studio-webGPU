// Rayons de lumière (godrays) : diffusion simple d'un soleil dans un air légèrement chargé, calculée en volume sur la
// carte d'ombre de la lumière (pas un flou radial d'écran : les rayons passent derrière les objets et s'arrêtent à
// leurs ombres).
//
// Pour chaque pixel, le rayon caméra → surface (profondeur de la passe de scène) est découpé par la boîte de la caméra
// d'ombre. Cette caméra est orthographique : les coordonnées d'ombre sont affines le long du rayon, et l'intersection
// se fait par dalles, sans boucle. Le segment est échantillonné en `steps` points décalés d'un bruit IGN qui change à
// chaque frame : l'étage est placé avant la TRAA, qui en lisse le grain. Chaque point éclairé (compare() sur la carte
// d'ombre) ajoute σs·Δl·p(θ), p étant la phase de Henyey-Greenstein normalisée à 1 pour une diffusion isotrope :
// les rayons sont plus lumineux face au soleil (contre-jour), comme une poussière réelle.
//
// La boîte d'ombre n'est pas infinie : sans estompage, sa colonne (6,4 unités dans le Studio) dessinerait un prisme net.
// Le milieu s'efface donc à l'approche de ses bords latéraux (`edge`, en part de la largeur).
//
// La carte d'ombre n'existe qu'après la première compilation d'un matériau qui la reçoit : le nœud lit d'abord une
// profondeur factice, puis `update()` branche la vraie carte (et la suit si three la recrée). Les copies du nœud de
// texture suivent leur nœud de base (TextureNode.referenceNode, r187) : aucune recompilation.
import { DepthTexture, LessEqualCompare, Vector3, type Camera, type DirectionalLight, type Node } from 'three/webgpu';
import {
  Fn, uniform, float, vec2, vec3, vec4, Loop, int, uv, getViewPosition, texture, screenCoordinate, interleavedGradientNoise,
  max, min, smoothstep, step, select, renderGroup, reference, dot, fract, lightShadowMatrix,
} from 'three/tsl';

/* eslint-disable @typescript-eslint/no-explicit-any */
type T = any;

/**
 * Carte d'ombre d'une lumière lisible depuis un autre matériau : profondeur factice tant que three ne l'a pas créée,
 * puis la vraie, suivie à chaque `update()`. `compareAt(c)` : 1 si le point (coordonnées d'ombre de shadow.matrix) est éclairé.
 */
export class LiveShadowMap {
  private readonly placeholder = new DepthTexture(1, 1);
  private readonly base: T;
  constructor(private readonly light: DirectionalLight) {
    this.placeholder.compareFunction = LessEqualCompare;
    this.base = texture(this.placeholder);
  }
  /** Comparaison au point `c` (coordonnées de shadow.matrix, y retourné comme ShadowNode sous WebGPU). */
  compareAt(c: T): T { return this.base.sample(vec2(c.x, c.y.oneMinus())).compare(c.z).r; }
  update(): void {
    const map = this.light.shadow.map?.depthTexture ?? this.placeholder;
    if (this.base.value !== map) this.base.value = map;
  }
  dispose(): void { this.placeholder.dispose(); }
}

export class LightShafts {
  /** Coefficient de diffusion σs (par unité de scène). */
  readonly density = uniform(0.016).setGroup(renderGroup);
  /** Gain sur la lumière diffusée (1 = physique pour σs donné). */
  readonly intensity = uniform(1).setGroup(renderGroup);
  /** Anisotropie g de Henyey-Greenstein (0 = isotrope, vers 1 = diffusion vers l'avant). */
  readonly anisotropy = uniform(0.55).setGroup(renderGroup);
  /** Échantillons le long du rayon. */
  readonly steps = uniform(28, 'int').setGroup(renderGroup);
  /** Estompage aux bords latéraux de la boîte d'ombre (part de sa largeur). */
  readonly edge = uniform(0.18).setGroup(renderGroup);
  /**
   * Début du milieu le long de la lumière (profondeur de la carte d'ombre, 0–1) : l'air situé plus près du soleil ne
   * diffuse pas. Avec un cache, c'est son plan : l'extérieur de la « fenêtre » reste sombre.
   */
  readonly mediumStart = uniform(0).setGroup(renderGroup);
  private readonly frame = uniform(0).setGroup(renderGroup);
  /** Direction vers la lumière (monde, normée). */
  private readonly toLight = uniform(new Vector3(0, 1, 0)).setGroup(renderGroup);
  private readonly shadowMap: LiveShadowMap;
  private readonly cameraWorld: T;
  private readonly projectionInverse: T;

  constructor(readonly light: DirectionalLight, private readonly camera: Camera) {
    this.shadowMap = new LiveShadowMap(light);
    this.cameraWorld = uniform(camera.matrixWorld);
    this.projectionInverse = uniform(camera.projectionMatrixInverse);
  }

  /** Lumière diffusée (radiance linéaire, à ajouter à la couleur de la scène) pour la profondeur `depth` de la passe. */
  node(depth: T): Node<'vec3'> {
    const L = this.light;
    const color = reference('color', 'color', L).setGroup(renderGroup);
    const power = reference('intensity', 'float', L).setGroup(renderGroup);
    const shadowMatrix = lightShadowMatrix(L) as T;
    const camPos = vec3(this.cameraWorld.element(3).xyz);
    const fn = Fn(() => {
      const st = uv();
      const view = getViewPosition(st, depth.sample(st).r, this.projectionInverse);
      const world = this.cameraWorld.mul(vec4(view, 1)).xyz.toConst();
      // Coordonnées d'ombre des deux bouts : affines le long du rayon (caméra d'ombre orthographique).
      const c0 = shadowMatrix.mul(vec4(camPos, 1)).xyz.toConst();
      const c1 = shadowMatrix.mul(vec4(world, 1)).xyz.toConst();
      const dc = c1.sub(c0).toConst();
      // Intersection par dalles avec [0, 1]³ ; composante nulle remplacée par un pas minuscule (pas de division par 0).
      const safe = select(dc.abs().lessThan(1e-6), vec3(1e-6), dc);
      const ta = vec3(0).sub(c0).div(safe), tb = vec3(1).sub(c0).div(safe);
      const tn = min(ta, tb), tf = max(ta, tb);
      const t0 = max(max(tn.x, tn.y), max(tn.z, 0)).toConst();
      const t1 = min(min(tf.x, tf.y), min(tf.z, 1)).toConst();
      const len = world.sub(camPos).length().toConst();
      const rayDir = world.sub(camPos).div(max(len, 1e-6));
      // Phase de Henyey-Greenstein × 4π : 1 pour g = 0.
      const g = this.anisotropy, cosT = dot(rayDir, this.toLight);
      const gg = g.mul(g);
      const phase = gg.oneMinus().div(gg.add(1).sub(g.mul(2).mul(cosT)).max(1e-4).pow(1.5));
      const n = float(this.steps);
      const jitter = fract(interleavedGradientNoise(screenCoordinate.xy).add(float(this.frame).mul(0.618034)));
      const lit = float(0).toVar();
      const sc = vec3(0).toVar();
      const sample = this.shadowMap.compareAt(sc);
      Loop({ start: int(0), end: this.steps, type: 'int', condition: '<' }, ({ i }: { i: T }) => {
        const t = t0.add(t1.sub(t0).mul(float(i).add(jitter).div(n)));
        const c = c0.add(dc.mul(t));
        sc.assign(c);
        const side = min(min(c.x, c.x.oneMinus()), min(c.y, c.y.oneMinus()));
        lit.addAssign(sample.mul(smoothstep(0, this.edge, side)).mul(step(this.mediumStart, c.z)));
      });
      // Longueur éclairée = part éclairée × longueur du segment dans la boîte.
      const seg = max(t1.sub(t0), 0).mul(len);
      const scatter = lit.div(n).mul(seg).mul(this.density).mul(phase);
      return color.mul(power).mul(this.intensity).mul(scatter);
    });
    return fn() as Node<'vec3'>;
  }

  /** Avant chaque rendu : direction de la lumière, bruit de la frame, carte d'ombre courante. */
  update(): void {
    const L = this.light;
    (this.toLight.value as Vector3).copy(L.position).sub(L.target.position).normalize();
    this.frame.value = ((this.frame.value as number) + 1) % 4096;
    this.shadowMap.update();
  }

  dispose(): void { this.shadowMap.dispose(); }
}
