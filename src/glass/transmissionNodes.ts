import { TSL, type Node, type TextureNode, type UniformNode, type Vector2 } from 'three/webgpu';
import {
  Fn, If, Loop, vec2, vec3, vec4, float, int, ivec2, floor, positionView, refract, normalize, length, dot, max, min, clamp,
  log, log2, exp, mix, select, sqrt, cos, sin, abs, dFdx, dFdy, mx_noise_vec3, time,
  interleavedGradientNoise, screenCoordinate, screenUV, cameraPosition, positionWorld, normalWorld,
  modelWorldMatrix, cameraViewMatrix, cameraProjectionMatrix, ior, roughness, materialRoughness,
  specularF90, DFGLUT,
} from 'three/tsl';
import type { GlassUniforms } from './uniforms.js';

// Propriétés internes de three (r185, r186) non ré-exportées par three/tsl (présentes dans le namespace TSL).
const { diffuseContribution, specularColorBlended } = TSL;

export interface BackdropInputs {
  u: GlassUniforms;
  /** Épaisseur effective (thickness pour les faces avant, backsideThickness pour la passe arrière). */
  thicknessNode: Node<'float'>;
  /** Nœud texture dont `.value` est la cible de capture lue (assignée par le BackdropManager). */
  backdrop: TextureNode;
  /** Taille en texels de la cible lue. */
  texSize: UniformNode<'vec2', Vector2>;
  /** Nombre de niveaux de mip de la cible lue. */
  mipCount: UniformNode<'float', number>;
  /** Taille du drawing buffer principal (px physiques) : rend flou et LOD indépendants des échelles de capture. */
  refSize: UniformNode<'vec2', Vector2>;
  /** Constante de compilation. 1 = pas de boucle. */
  samples: number;
  /**
   * Distance caméra → face arrière écrite par la passe arrière (faces avant uniquement ; null = passe
   * arrière elle-même, constante de compilation). Lue en texel exact (textureLoad) : pas de filtrage entre
   * verre et décor (r = 0) aux silhouettes.
   */
  backDepth: {
    texture: TextureNode;
    size: UniformNode<'vec2', Vector2>;
    /** 1 = cible arrière rendue pour ce groupe. */
    enabled: UniformNode<'float', number>;
  } | null;
  /** Couche de surface (eau, buée) : null = graphe v2.4 inchangé. */
  surface?: { fog: Node<'float'>; lens: Node<'vec3'>; fogRoughness: Node<'float'> } | null;
}

const GOLDEN_ANGLE = 2.399963229728653;
const TAU = 6.283185307179586;

/**
 * Construit le nœud vec4 « backdrop » (rgb = lumière transmise déjà pondérée par 1−F, a = alpha)
 * avec la même convention que getIBLVolumeRefraction de three (r185, r186), mais lisant une cible dédiée.
 * Doit être appelé depuis LightingModel.start() : tout est émis dans le flux principal du fragment.
 */
export function buildGlassBackdrop(inp: BackdropInputs): Node<'vec4'> {
  const { u, thicknessNode, backdrop, texSize, mipCount, refSize, samples, backDepth } = inp;
  const surface = inp.surface ?? null;

  return Fn(() => {
    const v = cameraPosition.sub(positionWorld).normalize().toVar('glassV');

    // --- Normale de réfraction (distorsion optionnelle, branche sur uniform) -----------------
    const n = vec3(normalWorld).toVar('glassN');
    If(u.distortion.greaterThan(0), () => {
      // Bruit de Perlin (MaterialX) lisse, animé : ondulation de gel plutôt que veinage.
      const p = positionWorld.mul(u.distortionScale).add(vec3(0.0, time.mul(u.temporalDistortion), 0.0));
      const d = mx_noise_vec3(p);
      n.assign(normalize(n.add(d.mul(u.distortion))));
    });

    // --- Rayon de volume (longueur estimée ou mesurée, direction réfractée ; pas une intersection) ---
    // Échelle indépendante de la rotation : longueurs des colonnes de la matrice monde (comme le natif).
    const modelScale = vec3(
      length(modelWorldMatrix.mul(vec4(1.0, 0.0, 0.0, 0.0)).xyz),
      length(modelWorldMatrix.mul(vec4(0.0, 1.0, 0.0, 0.0)).xyz),
      length(modelWorldMatrix.mul(vec4(0.0, 0.0, 1.0, 0.0)).xyz),
    ).toVar('glassModelScale');

    // --- Épaisseur : uniforme (thickness × échelle) ou mesurée par pixel ------------------------
    // Mesurée = distance(caméra → face arrière la plus proche, même pixel) − distance(caméra → fragment),
    // en unités monde (espace vue sans échelle). Bornée à 4 × l'épaisseur uniforme (faces arrière
    // manquantes, sous-résolution aux silhouettes) ; repli uniforme là où la cible arrière n'a pas de verre.
    const thickUniform = modelScale.mul(thicknessNode).toVar('glassThickU');
    const thickUniformS = thicknessNode.mul(max(modelScale.x, max(modelScale.y, modelScale.z))).toVar('glassThickUS');
    const thickVec = vec3(thickUniform).toVar('glassThick');
    const thickS = float(thickUniformS).toVar('glassThickS');
    const measuredUsed = float(0.0).toVar('glassThickMeasured');
    if (backDepth) {
      const px = ivec2(clamp(floor(vec2(screenUV).mul(backDepth.size)), vec2(0.0), backDepth.size.sub(1.0)));
      const dBack = backDepth.texture.load(px).r;
      const tm = min(max(dBack.sub(length(positionView)), 0.0), thickUniformS.mul(4.0));
      const on = u.thicknessMode.greaterThan(0.5).and(backDepth.enabled.greaterThan(0.5)).and(dBack.greaterThan(0.0));
      measuredUsed.assign(select(on, float(1.0), float(0.0)));
      thickS.assign(select(on, tm, thickUniformS));
      thickVec.assign(select(on, vec3(tm), thickUniform));
    }

    const rayOffset = (iorN: Node<'float'>): Node<'vec3'> => {
      const r = refract(v.negate(), n, float(1.0).div(iorN)).toVar();
      // PROTECTION NUMÉRIQUE (vecteur dégénéré / NaN de distorsion) — pas une réflexion totale interne :
      // dans le domaine v1 (air → ior ≥ 1, vecteurs unitaires) le discriminant de refract est ≥ 0.
      const safe = select(dot(r, r).lessThan(1e-8), n.negate(), r);
      const off = normalize(safe).mul(thickVec);
      return surface ? off.add(surface.lens) : off;
    };

    const projectUV = (offset: Node<'vec3'>): Node<'vec2'> => {
      const exit = positionWorld.add(offset);
      const clip = cameraProjectionMatrix.mul(cameraViewMatrix.mul(vec4(exit, 1.0)));
      const ndc = clip.xy.div(clip.w);
      const uv = ndc.mul(0.5).add(0.5);
      return vec2(uv.x, uv.y.oneMinus()); // convention WebGPU (y vers le bas), identique au natif
    };

    // Fondu vers l'UV écran (toujours dans l'image) quand le rayon réfracté approche du bord.
    const edgeFade = (uvR: Node<'vec2'>): Node<'vec2'> => {
      const e = min(min(uvR.x, uvR.y), min(uvR.x.oneMinus(), uvR.y.oneMinus()));
      const w = clamp(e.div(max(u.uvMargin, 1e-4)), 0.0, 1.0);
      return clamp(mix(vec2(screenUV), uvR, w), vec2(0.0), vec2(1.0));
    };

    // --- Dispersion RGB (Khronos), rouge protégé ≥ 1 -------------------------------------------
    const half = ior.sub(1.0).mul(u.dispersion).mul(0.025);
    const iorR = max(ior.sub(half), float(1.0));
    const iorB = ior.add(half);

    const offG = rayOffset(ior).toVar('glassOffG');
    const uvG = edgeFade(projectUV(offG)).toVar('glassUvG');
    const uvR = edgeFade(projectUV(rayOffset(iorR))).toVar('glassUvR');
    const uvB = edgeFade(projectUV(rayOffset(iorB))).toVar('glassUvB');

    // --- LOD [heuristique] : dérivées sur l'UV non jitté, AVANT toute boucle/branche -------------
    const fpx = dFdx(uvG).mul(texSize);
    const fpy = dFdy(uvG).mul(texSize);
    const footprint = max(length(fpx), length(fpy));
    const lodGeom = log2(max(footprint, 1.0));
    // Le natif vise une largeur de flou de W^r' pixels écran (W = largeur écran, r' = applyIorToRoughness).
    // Pour garder cette largeur ÉCRAN quelle que soit l'échelle s = texW/W de la cible lue :
    //   lod = r'·log2(W) + log2(texW / W)          (≡ natif à s = 1)
    // Rugosité brute du paramètre (le natif utilise la rugosité clampée ≥ 0.0525).
    const rIor0 = materialRoughness.mul(clamp(ior.mul(2.0).sub(2.0), 0.0, 1.0));
    // Buée : diffusion par des gouttelettes sous-résolues ≡ rugosité forte du fond réfracté.
    const rIor = surface ? max(rIor0, surface.fog.mul(surface.fogRoughness)) : rIor0;
    const lodRough = rIor.mul(log2(refSize.x)).add(log2(texSize.x.div(refSize.x)));
    const lod = clamp(max(lodGeom, lodRough), 0.0, mipCount.sub(1.0)).toVar('glassLod');

    // --- Échantillonnage -------------------------------------------------------------------
    const acc = vec3(0.0).toVar('glassAcc');
    const accA = float(0.0).toVar('glassAccA');
    const tap = (uvS: Node<'vec2'>): Node<'vec4'> => backdrop.sample(uvS).level(lod);

    const doTap = (o: Node<'vec2'>): void => {
      If(u.dispersion.greaterThan(0.0), () => {
        const sR = tap(uvR.add(o));
        const sG = tap(uvG.add(o));
        const sB = tap(uvB.add(o));
        acc.addAssign(vec3(sR.r, sG.g, sB.b));
        accA.addAssign(sR.a.add(sG.a).add(sB.a).div(3.0));
      }).Else(() => {
        const s = tap(uvG.add(o));
        acc.addAssign(s.rgb);
        accA.addAssign(s.a);
      });
    };

    if (samples <= 1) {
      doTap(vec2(0.0));
    } else {
      // La rugosité est portée par le LOD ; le jitter ne porte QUE internalBlur (pas de double flou).
      // Rayon en pixels du drawing buffer principal → indépendant de l'échelle de capture.
      // Sous un effet de loupe (footprint < 1 pixel de référence par pixel écran), le jitter est réduit
      // d'autant : le flou garde une largeur ÉCRAN stable au lieu d'être agrandi par la lentille. [heuristique]
      const footprintRef = footprint.mul(refSize.x.div(texSize.x));
      const radius = u.internalBlur.mul(u.jitterScale).mul(clamp(footprintRef, 0.2, 1.0));
      const phase = interleavedGradientNoise(screenCoordinate).mul(TAU);
      // Raccourci sur uniform : sans flou interne, les N taps seraient identiques → une seule lecture.
      // Flux uniforme (uniform matériau) : les dérivées déjà calculées restent valides.
      If(u.internalBlur.greaterThan(0.0), () => {
      Loop({ start: int(0), end: int(samples), type: 'int', condition: '<' }, ({ i }: { i: Node<'int'> }) => {
        const fi = float(i);
        const rr = sqrt(fi.add(0.5).div(samples));
        const th = fi.mul(GOLDEN_ANGLE).add(phase);
        const o = vec2(cos(th), sin(th)).mul(rr.mul(radius)).div(refSize);
        doTap(o);
      });
      acc.divAssign(samples);
      accA.divAssign(samples);
      }).Else(() => { doTap(vec2(0.0)); });
    }

    // --- Absorption Beer-Lambert (KHR_materials_volume) ---------------------------------------
    const L = select(u.debugLength.greaterThanEqual(0.0), float(u.debugLength), length(offG));
    const sigma = log(max(u.attenuationColor, vec3(1e-4))).negate().div(max(u.attenuationDistance, 1e-4));
    const T = select(u.attenuationEnabled.greaterThan(0.5), exp(sigma.negate().mul(L)), vec3(1.0)).toVar('glassT');

    // --- Fresnel : même EnvironmentBRDF que le natif (DFG LUT), sur la normale non distordue ----
    const dotNV = normalWorld.dot(v).clamp();
    const fab = DFGLUT({ dotNV, roughness }) as unknown as Node<'vec2'>; // typings r186 : OperatorNode non paramétré
    const F = specularColorBlended.mul(fab.x).add(specularF90.mul(fab.y));

    const transmittance = diffuseContribution.mul(T);
    const meanT = transmittance.r.add(transmittance.g).add(transmittance.b).div(3.0);
    const out = vec4(
      F.oneMinus().mul(transmittance).mul(acc),
      accA.oneMinus().mul(meanT).oneMinus(),
    ).toVar('glassBackdrop');

    // --- Vues de debug (lab) ---------------------------------------------------------------
    If(u.debugView.equal(1), () => { out.assign(vec4(abs(uvG.sub(screenUV)).mul(50.0), 0.0, 1.0)); });
    If(u.debugView.equal(2), () => { out.assign(vec4(vec3(lod.div(max(mipCount.sub(1.0), 1.0))), 1.0)); });
    If(u.debugView.equal(3), () => { out.assign(vec4(T, 1.0)); });
    If(u.debugView.equal(4), () => { out.assign(vec4(acc, 1.0)); });
    If(u.debugView.equal(5), () => { out.assign(vec4(thickS, measuredUsed, 0.0, 1.0)); });
    if (surface) If(u.debugView.equal(6), () => { out.assign(vec4(surface.fog, length(surface.lens).mul(20.0), 0.0, 1.0)); });

    return out;
  })();
}
