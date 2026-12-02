import { TSL, type Node, type TextureNode, type UniformNode, type Vector2 } from 'three/webgpu';
import {
  Fn, If, Loop, vec2, vec3, vec4, float, int, ivec2, floor, positionView, refract, normalize, length, dot, max, min, clamp,
  log, log2, exp, mix, select, sqrt, cos, sin, abs, dFdx, dFdy, fwidth, mx_noise_vec3, mx_noise_float, mx_worley_noise_vec2, time,
  interleavedGradientNoise, screenCoordinate, screenUV, cameraPosition, positionWorld, normalWorld,
  modelWorldMatrix, cameraViewMatrix, cameraProjectionMatrix, ior, roughness, materialRoughness,
  specularF90, DFGLUT, pow, smoothstep, reflect, fract,
} from 'three/tsl';
import { SCATTER_STEPS, type GlassUniforms } from './uniforms.js';
import { liquidCoordinate } from './liquidSurface.js';
import { applyPhotoelastic } from '../render/photoelastic.js';
import { cauchyIor, fresnelDielectric, glassOptics, octDecode, spectralRGB, SPECTRAL_BANDS } from './glassOptics.js';

// Propriétés internes de three (r185, r186) non ré-exportées par three/tsl (présentes dans le namespace TSL).
const { diffuseContribution, specularColorBlended } = TSL;

export interface BackdropInputs {
  interior?: { mode: Node<'float'>; sample(direction: Node<'vec3'>): Node<'vec4'> };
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
  /**
   * Faces avant : distances de la capture du décor sans verre (g = distance caméra → surface visible, 0 = fond), pour la
   * sortie exacte du rayon (glassOptics.ts). La couleur lue est `backdrop` lui-même : sortie exacte active, le
   * BackdropManager y branche cette capture au lieu de la passe arrière (aucun sampler de plus : certaines scènes sont
   * déjà à la limite de 16 par étage). null : passe arrière (aucun nœud de sortie exacte émis).
   */
  clean?: {
    depth: TextureNode;
    size: UniformNode<'vec2', Vector2>;
    /**
     * Face arrière la plus lointaine (BackdropManager, passe 3), pour un verre à milieu : dans une bouteille creuse, la
     * face arrière la plus proche est la paroi intérieure ; le rayon ressort vraiment par la paroi extérieure du fond.
     */
    far: { texture: TextureNode; size: UniformNode<'vec2', Vector2>; enabled: UniformNode<'float', number> };
  } | null;
  stopAtInterior?: boolean;
  /**
   * Décalage TRAA de la frame (UV, C16 option C) : null = pas de compensation (passe arrière, graphe v2.6).
   * Non nul (faces avant) : les lectures du décor capturé (non décalé) sont décalées de −jitter. Avec jitter = 0,
   * x − 0 = x : résultat identique au bit près.
   */
  jitterUV: Node<'vec2'> | null;
  /** Couche de surface (eau, buée) : null = graphe v2.4 inchangé. */
  surface?: { fog: Node<'float'>; lens: Node<'vec3'>; fogRoughness: Node<'float'> } | null;
  /**
   * Milieu composite (C10) : true pour les faces avant seulement (la passe arrière ne voit pas le contenu, son
   * segment sort de la paroi). false : aucun nœud du milieu n'est émis (graphe identique à v2.6 pour cette passe).
   */
  medium: boolean;
  /**
   * Diffusion dans le liquide (C17) : true pour les faces avant du milieu seulement, et seulement si le graphe de
   * diffusion est demandé (`GlassMaterial.scatterGraph`). false : aucun nœud de diffusion n'est émis (variante T60).
   */
  scatter: boolean;
  /**
   * Mousse vue de dessus (C20) : true pour les faces avant du milieu seulement, et seulement si le graphe est demandé
   * (`GlassMaterial.foamTopGraph`). La couleur et le gain de la lueur passent de la mousse de côté (foamColor) à
   * `foamTopColor` × `foamTopGain` selon |v·y| (vue de dessus) et `foamTopAmount`. false : graphe inchangé.
   */
  foamTop: boolean;
  /**
   * Mousse détaillée (C25, `GlassMaterial.foamDetailGraph`) : alvéoles contre la paroi, lumière principale, bas ondulé
   * et fondu dans le liquide, pondérés par `foamDetail`. false : graphe inchangé.
   */
  foamDetail?: boolean;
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
    // UV écran du fragment dans la capture NON décalée : écran − décalage TRAA (0 hors pipeline). Déclaré avant les
    // branches (piège 1). Sert au fond de repli, à la lecture de profondeur arrière et à la vue de debug 1.
    const jit = inp.jitterUV;
    const screenUVTrue = (jit ? vec2(screenUV).sub(jit) : vec2(screenUV)).toVar('glassScreenUVTrue');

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
    const dBackV = float(0.0).toVar('glassDBack');
    if (backDepth) {
      const px = ivec2(clamp(floor(screenUVTrue.mul(backDepth.size)), vec2(0.0), backDepth.size.sub(1.0)));
      const dBack = backDepth.texture.load(px).r;
      dBackV.assign(dBack);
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
      const uvRaw = vec2(uv.x, uv.y.oneMinus()); // convention WebGPU (y vers le bas), identique au natif
      // Projection décalée (TRAA) → UV de la capture non décalée. Sans décalage : uvRaw − 0 = uvRaw (bit à bit).
      return jit ? uvRaw.sub(jit) : uvRaw;
    };

    // Fondu vers l'UV écran (toujours dans l'image) quand le rayon réfracté approche du bord.
    const edgeFade = (uvR: Node<'vec2'>): Node<'vec2'> => {
      const e = min(min(uvR.x, uvR.y), min(uvR.x.oneMinus(), uvR.y.oneMinus()));
      const w = clamp(e.div(max(u.uvMargin, 1e-4)), 0.0, 1.0);
      return clamp(mix(screenUVTrue, uvR, w), vec2(0.0), vec2(1.0));
    };

    // --- Milieu composite (C10), faces avant seulement -----------------------------------------
    if (inp.stopAtInterior && inp.clean) {
      // Ice or an olive can interrupt the refracted ray before it reaches the
      // far side of the drink. Read the depth of the same capture as the colour.
      const clean = inp.clean, offset = rayOffset(ior).toVar();
      const front = length(positionView);
      const hitAt = (t: Node<'float'>) => {
        const step = offset.mul(t), sample = projectUV(step);
        const px = ivec2(clamp(floor(sample.mul(clean.size)), vec2(0), clean.size.sub(1)));
        const depth = clean.depth.load(px).g;
        return depth.greaterThan(front.add(0.0001)).and(positionWorld.add(step).sub(cameraPosition).length().greaterThanEqual(depth));
      };
      const fraction = float(1).toVar();
      Loop({ start: int(1), end: int(9), type: 'int', condition: '<' }, ({ i }: { i: Node<'int'> }) => {
        const t = float(i).div(8);
        If(hitAt(t), () => { fraction.assign(min(fraction, t)); });
      });
      If(fraction.lessThan(1), () => {
        const low = fraction.sub(0.125).toVar();
        Loop({ start: int(0), end: int(3), type: 'int', condition: '<' }, () => {
          const mid = low.add(fraction).mul(0.5).toVar();
          If(hitAt(mid), () => { fraction.assign(mid); }).Else(() => { low.assign(mid); });
        });
        thickVec.mulAssign(fraction);
      });
    }
    // Tout ce qui sert dans et hors d'une branche est déclaré ici, AVANT la branche (piège 1, _COMMUN.md).
    // Premier passage : segment avec l'ior du verre (inchangé). Puis, si le milieu est actif, fraction du segment
    // sous la surface du liquide (y affine le long du segment), ior effectif, longueurs par milieu.
    // Le segment de sortie est alors recalculé avec l'ior effectif. Désactivé : offG et iorG valent ceux de v2.6.
    const offG = rayOffset(ior).toVar('glassOffG');
    const iorG = float(ior).toVar('glassIorG');
    const Lseg = length(offG).toVar('glassLSeg');
    const fLiqV = float(0.0).toVar('glassFLiq');
    const fFoamV = float(0.0).toVar('glassFFoam');
    const Lliq = float(0.0).toVar('glassLLiq');
    const Lair = float(0.0).toVar('glassLAir');
    const Lfoam = float(0.0).toVar('glassLFoam');
    const medOn = u.medium.enabled.greaterThan(0.5);
    const moving = u.medium.motion.greaterThan(0.5);
    const restP = u.medium.inverseMotion.mul(vec4(positionWorld, 1)).xyz;
    const restD = u.medium.inverseMotion.mul(vec4(offG, 0)).xyz;
    const liquidY = select(moving, liquidCoordinate(u.medium, restP), positionWorld.y);
    const liquidDY = select(moving, liquidCoordinate(u.medium, restP.add(restD)).sub(liquidCoordinate(u.medium, restP)), offG.y);
    const liquidStart = float(0).toVar('glassLiquidStart');
    // Poids de la mousse vue de dessus (C20), déclaré ici : utilisé par la mousse et par la diffusion (piège 1).
    // Absent (null) hors du terme : aucun nœud émis, graphe v2.6 / C17 inchangé.
    const wTop = inp.foamTop && inp.medium
      ? u.medium.foamTopAmount.mul(smoothstep(float(0.35), float(0.85), abs(v.y))).toVar('glassFoamTopW')
      : null;
    // Diffusion (C17) : valeurs lues dans la marche (boucle) et dans la branche, déclarées ici (piège 1).
    // dy1 : sens du premier segment (la portion liquide est au début si il monte, à la fin sinon).
    // pW : position du fragment, ign : bruit de décalage des pas. Émis seulement si la diffusion est compilée.
    const dy1 = inp.scatter && inp.medium ? float(liquidDY).toVar('glassDy1') : null;
    const pW = inp.scatter && inp.medium ? positionWorld.toVar('glassPW') : null;
    const ign = inp.scatter && inp.medium ? interleavedGradientNoise(screenCoordinate).toVar('glassIGN') : null;
    // Mousse détaillée (C25), déclarés ici (piège 1) : bas de la bande décalé par un bruit lent pris à la paroi (± 22 %
    // de l'épaisseur, fixe sur le verre), et empreinte d'un pixel en unités de scène (dérivées hors branche).
    const foamWave = inp.foamDetail && inp.medium
      ? mx_noise_float(vec3(positionWorld.xz.mul(1.6).div(max(u.medium.foamThickness, 1e-4)), 0.0))
        .mul(u.medium.foamThickness).mul(0.22).mul(u.medium.foamDetail).toVar('glassFoamWave')
      : null;
    const footP = inp.foamDetail && inp.medium ? length(fwidth(positionWorld)).toVar('glassFootP') : null;
    if (inp.medium) {
      If(medOn, () => {
        const ya = positionWorld.y;
        const yb = positionWorld.y.add(offG.y);
        const lo = min(ya, yb);
        // Fraction du segment au-dessous d'une hauteur h : (h − lo)/étendue (y affine), bornée à [0, 1].
        const span = max(max(ya, yb).sub(lo), 1e-6);
        const below = (h: Node<'float'>): Node<'float'> => clamp(h.sub(lo).div(span), 0.0, 1.0);
        // Liquide entre liquidBottom et fillHeight ; dessous (pied d'un verre à pied), le segment compte comme air.
        // liquidBottom par défaut très bas : below(liquidBottom) = 0 exactement, rendu inchangé.
        // Fond en cuvette (flacon) : + courbure × r², r au milieu du segment (axe x = z = 0) ; courbure 0 : fond plat.
        const mid = positionWorld.xz.add(offG.xz.mul(0.5));
        const bottom = u.medium.liquidBottom.add(u.medium.liquidBottomCurve.mul(dot(mid, mid))).toVar('glassLiqBottom');
        const fLiq = below(u.medium.fillHeight).sub(below(bottom)).toVar('glassFLiqB');
        // Bande de mousse bornée au liquide : [max(fillHeight − épaisseur, liquidBottom), fillHeight] (sans le max, un
        // segment tout entier sous le fond aurait une longueur de mousse négative). Par défaut, max(…) = fillHeight − épaisseur.
        const foamBase = foamWave ? u.medium.fillHeight.sub(u.medium.foamThickness).add(foamWave) : u.medium.fillHeight.sub(u.medium.foamThickness);
        const fFoam = below(u.medium.fillHeight).sub(below(max(foamBase, bottom))).toVar('glassFFoamB');
        If(moving, () => {
          // Intersection de deux demi-espaces : surface libre et fond solidaire du récipient.
          // Fonctionne aussi à l'horizontale et à l'envers (aucune division par cos(inclinaison)).
          const interval = (a: Node<'float'>, d: Node<'float'>, h: Node<'float'>) => {
            const safeD = select(abs(d).lessThan(1e-6), float(1e-6), d);
            const t = clamp(h.sub(a).div(safeD), 0, 1);
            const inside = select(a.lessThanEqual(h), float(1), float(0));
            return {
              lo: select(abs(d).lessThan(1e-6), float(0), select(d.greaterThan(0), float(0), t)),
              hi: select(abs(d).lessThan(1e-6), inside, select(d.greaterThan(0), t, float(1))),
            };
          };
          const midRest = restP.xz.add(restD.xz.mul(0.5));
          const bottomRest = u.medium.liquidBottom.add(u.medium.liquidBottomCurve.mul(dot(midRest, midRest)));
          const base = interval(restP.y.negate(), restD.y.negate(), bottomRest.negate());
          // Piecewise integration of the wavy interface; the sample volume and the renderer use the same modes.
          fLiq.assign(0); fFoam.assign(0); liquidStart.assign(1);
          const previousHeight = liquidCoordinate(u.medium, restP).toVar('liquidPreviousHeight');
          Loop({ start: int(0), end: int(6), type: 'int', condition: '<' }, ({ i }: { i: Node<'int'> }) => {
            const t = float(i).div(6);
            const nextHeight = liquidCoordinate(u.medium, restP.add(restD.mul(t.add(1 / 6)))).toVar('liquidNextHeight');
            const d = nextHeight.sub(previousHeight);
            const surface = interval(previousHeight, d, u.medium.fillHeight);
            const start = max(t.add(surface.lo.div(6)), base.lo), end = min(t.add(surface.hi.div(6)), base.hi);
            const foam = interval(previousHeight.negate(), d.negate(), foamBase.negate());
            const portion = max(end.sub(start), 0);
            liquidStart.assign(min(liquidStart, select(portion.greaterThan(0), start, float(1))));
            fLiq.addAssign(portion);
            fFoam.addAssign(max(min(end, t.add(foam.hi.div(6))).sub(max(start, t.add(foam.lo.div(6)))), 0));
            previousHeight.assign(nextHeight);
          });
        });
        fLiqV.assign(fLiq);
        fFoamV.assign(fFoam);
        Lliq.assign(Lseg.mul(fLiq));
        Lair.assign(Lseg.mul(fLiq.oneMinus()));
        Lfoam.assign(Lseg.mul(fFoam));
        // Ior effectif : mélange linéaire par la fraction de liquide (heuristique, voir README C10).
        iorG.assign(mix(u.medium.iorAir, u.medium.iorLiquid, fLiq));
        offG.assign(rayOffset(iorG));
      });
    }

    // --- Dispersion RGB (Khronos), rouge protégé ≥ 1 : autour de l'ior de réfraction iorG ---------
    // Spectrale (glassOptics.spectral) : trois longueurs d'onde tirées par pixel et par image dans trois bandes (le
    // décalage TRAA de l'image change le tirage), indices de Cauchy au nombre d'Abbe du réglage, poids CIE en sRGB.
    const half = iorG.sub(1.0).mul(u.dispersion).mul(0.025);
    const spec = glassOptics.spectral.greaterThan(0.5).and(u.dispersion.greaterThan(0.0));
    const xi = fract(interleavedGradientNoise(jit ? vec2(screenCoordinate).add(jit.mul(4093.0)) : vec2(screenCoordinate))).toVar('glassXi');
    const band = (k: number, o: number): Node<'float'> => mix(float(SPECTRAL_BANDS[k]![0]), float(SPECTRAL_BANDS[k]![1]), fract(xi.add(o)));
    const lR = band(0, 0.0).toVar('glassLambdaR');
    const lG = band(1, 1 / 3).toVar('glassLambdaG');
    const lB = band(2, 2 / 3).toVar('glassLambdaB');
    const iorR = select(spec, cauchyIor(iorG, u.dispersion, lR), max(iorG.sub(half), float(1.0))).toVar('glassIorR');
    const iorGs = select(spec, cauchyIor(iorG, u.dispersion, lG), iorG).toVar('glassIorGs');
    const iorB = select(spec, cauchyIor(iorG, u.dispersion, lB), iorG.add(half)).toVar('glassIorB');

    const uvG = edgeFade(projectUV(offG)).toVar('glassUvG');
    const uvR = edgeFade(projectUV(rayOffset(iorR))).toVar('glassUvR');
    const uvB = edgeFade(projectUV(rayOffset(iorB))).toVar('glassUvB');
    // Vert de la dispersion : tiré dans sa bande en spectral, sinon celui de la réfraction principale.
    const uvGd = select(spec, edgeFade(projectUV(rayOffset(iorGs))), uvG).toVar('glassUvGd');

    // --- Sortie exacte du rayon (glassOptics.ts) : faces avant d'un verre sans milieu --------------------------------
    // Déclarés avant la branche (piège 1) : lus par l'échantillonnage, l'absorption et le Fresnel.
    const clean = inp.clean ?? null;
    const exactUsed = float(0.0).toVar('glassExact');
    const exitW = float(1.0).toVar('glassExitW');   // part transmise à la sortie (1 − F, ou 1 en réflexion totale)
    const Lexact = float(0.0).toVar('glassLExact');
    if (clean && backDepth) {
      const camP = cameraPosition;
      const dFrontE = length(positionView);
      const texel = (t: TextureNode, size: Node<'vec2'>, uvS: Node<'vec2'>): Node<'vec4'> =>
        t.load(ivec2(clamp(floor(uvS.mul(size)), vec2(0.0), size.sub(1.0))));
      const inside = (uvS: Node<'vec2'>): Node<'bool'> =>
        uvS.x.greaterThanEqual(0.0).and(uvS.y.greaterThanEqual(0.0)).and(uvS.x.lessThanEqual(1.0)).and(uvS.y.lessThanEqual(1.0));
      // Verre plein : face arrière la plus proche (passe arrière), indice du verre. Verre à milieu (bouteille remplie) : face
      // arrière la plus lointaine (paroi extérieure du fond) et indice effectif du milieu iorG (liquide sous la ligne de
      // remplissage, air au-dessus) : les parois minces et presque parallèles dévient peu, le rayon traverse surtout le liquide.
      const useFar = u.medium.enabled.greaterThan(0.5);
      const farOk = clean.far.enabled.greaterThan(0.5);
      const farHere = texel(clean.far.texture, clean.far.size, screenUVTrue).r;
      const startOk = select(useFar, farOk.and(farHere.greaterThan(0.0)), dBackV.greaterThan(0.0));
      If(glassOptics.exit.greaterThan(0.5).and(backDepth.enabled.greaterThan(0.5)).and(startOk), () => {
        const P = positionWorld;
        const r1 = normalize(refract(v.negate(), n, float(1.0).div(iorG))).toVar('glassR1');
        // 1. Point de sortie : on part de la corde mesurée le long du rayon de vue, puis on projette le point de la face
        //    arrière vu au pixel du point courant sur le rayon réfracté (convexe : trois passes suffisent).
        const tE = max(select(useFar, farHere.sub(dFrontE), thickS), 1e-4).toVar('glassTE');
        const backE = vec4(0.0).toVar('glassBackE');
        const hitE = float(0.0).toVar('glassHitE');
        Loop({ start: int(0), end: int(3), type: 'int', condition: '<' }, () => {
          const pE = P.add(r1.mul(tE));
          const uvE = projectUV(pE.sub(P));
          const b = select(useFar, texel(clean.far.texture, clean.far.size, uvE), texel(backDepth.texture, backDepth.size, uvE));
          const ok = b.r.greaterThan(0.0).and(inside(uvE));
          const Q = camP.add(normalize(pE.sub(camP)).mul(b.r));
          const tN = max(dot(Q.sub(P), r1), tE.mul(0.1));
          tE.assign(select(ok, tN, tE));
          backE.assign(select(ok, b, backE));
          hitE.assign(select(ok, float(1.0), hitE));
        });
        const pE = P.add(r1.mul(tE)).toVar('glassPE');
        // 2. Réfraction de sortie (verre → air) sur la normale de la face arrière, ou réflexion totale interne.
        const nb = select(hitE.greaterThan(0.5), octDecode(backE.ba), r1).toVar('glassNB');
        const exitDir = (r: Node<'vec3'>, eta: Node<'float'>): { d: Node<'vec3'>; tir: Node<'bool'>; cos: Node<'float'> } => {
          const c = clamp(dot(r, nb), 0.0, 1.0);
          const k = float(1.0).sub(eta.mul(eta).mul(float(1.0).sub(c.mul(c))));
          const tir = k.lessThan(0.0).and(hitE.greaterThan(0.5));
          const d = select(hitE.greaterThan(0.5), select(tir, reflect(r, nb), refract(r, nb.negate(), eta)), r);
          return { d: normalize(d), tir, cos: c };
        };
        const ex = exitDir(r1, iorG);
        const r2 = vec3(ex.d).toVar('glassR2');
        exitW.assign(select(ex.tir, float(1.0), float(1.0).sub(select(hitE.greaterThan(0.5), fresnelDielectric(ex.cos, iorG), float(0.0)))));
        // 3. Rayon sorti dans le décor sans verre : marche géométrique contre ses distances (g), puis dichotomie. Un point du
        //    décor plus proche que la face avant est DEVANT le verre (capsule) : ignoré. g = 0 : fond, jamais touché.
        const s0 = max(tE, thickUniformS).mul(0.15).toVar('glassS0');
        const sCur = float(s0).toVar('glassSCur');
        const sLo = float(0.0).toVar('glassSLo');
        const sHi = float(0.0).toVar('glassSHi');
        const sOn = float(0.0).toVar('glassSOn');
        const found = float(0.0).toVar('glassFound');
        const hitAt = (sv: Node<'float'>): { hit: Node<'bool'>; on: Node<'bool'> } => {
          const X = pE.add(r2.mul(sv));
          const uvX = projectUV(X.sub(P));
          const on = inside(uvX);
          const dDec = texel(clean.depth, clean.size, uvX).g;
          const hit = on.and(dDec.greaterThan(dFrontE.mul(0.995))).and(length(X.sub(camP)).greaterThanEqual(dDec));
          return { hit, on };
        };
        Loop({ start: int(0), end: int(18), type: 'int', condition: '<' }, () => {
          const h = hitAt(sCur);
          const first = h.hit.and(found.lessThan(0.5));
          sHi.assign(select(first, sCur, sHi));
          sLo.assign(select(found.lessThan(0.5).and(h.hit.not()), sCur, sLo));
          sOn.assign(select(found.lessThan(0.5).and(h.on), sCur, sOn));
          found.assign(select(first, float(1.0), found));
          sCur.mulAssign(1.6);
        });
        Loop({ start: int(0), end: int(5), type: 'int', condition: '<' }, () => {
          const mid = sLo.add(sHi).mul(0.5);
          const h = hitAt(mid);
          sHi.assign(select(h.hit, mid, sHi));
          sLo.assign(select(h.hit, sLo, mid));
        });
        // Pas de surface touchée : le point le plus lointain encore à l'écran (fond lointain), sinon le premier pas.
        const sF = select(found.greaterThan(0.5), sHi, select(sOn.greaterThan(0.0), sOn, s0)).toVar('glassSF');
        const along = (iorL: Node<'float'>): Node<'vec2'> => {
          const r1L = normalize(refract(v.negate(), n, float(1.0).div(iorL)));
          const pL = P.add(r1L.mul(tE));
          const eL = exitDir(r1L, iorL);
          return edgeFade(projectUV(pL.add(eL.d.mul(sF)).sub(P)));
        };
        uvG.assign(edgeFade(projectUV(pE.add(r2.mul(sF)).sub(P))));
        uvR.assign(along(iorR));
        uvB.assign(along(iorB));
        uvGd.assign(select(spec, along(iorGs), uvG));
        // Milieu : l'absorption reste celle du modèle par segments (liquide, air) ; verre plein : la corde parcourue.
        Lexact.assign(select(useFar, length(offG), tE));
        exactUsed.assign(1.0);
      });
    }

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

    // --- Occultation : la capture ne garde que la surface la plus proche par pixel. Si le point lu est plus près de
    // la caméra que le fragment avant lui-même, c'est un objet DEVANT le verre (capsule vue en plongée, qui recouvre
    // à l'écran l'endroit où ressort le rayon du goulot) : il ne peut pas être vu à travers. Repli sur le pixel du
    // fragment (ce qui est juste derrière le verre). Après les dérivées du LOD (contrôle uniforme) ; select, pas de
    // branche (piège 1). Sans passe arrière (distances absentes), rien ne change.
    if (backDepth) {
      const dFront = length(positionView);
      const readG = (uvS: Node<'vec2'>): Node<'float'> =>
        backDepth.texture.load(ivec2(clamp(floor(uvS.mul(backDepth.size)), vec2(0.0), backDepth.size.sub(1.0)))).g;
      const hidden = (uvS: Node<'vec2'>): Node<'bool'> => {
        const d = readG(uvS);
        return backDepth.enabled.greaterThan(0.5).and(d.greaterThan(0.0)).and(d.lessThan(dFront.mul(0.995)));
      };
      // Sortie exacte : la marche écarte déjà ce qui est devant le verre (et cette carte-ci contient les faces arrière).
      const classic = exactUsed.lessThan(0.5);
      uvG.assign(select(hidden(uvG).and(classic), screenUVTrue, uvG));
      uvR.assign(select(hidden(uvR).and(classic), screenUVTrue, uvR));
      uvB.assign(select(hidden(uvB).and(classic), screenUVTrue, uvB));
      uvGd.assign(select(hidden(uvGd).and(classic), screenUVTrue, uvGd));
    }

    if (inp.stopAtInterior && clean) {
      // Ice and citrus are visible both directly and through the drink. Composite them at the
      // same pixel on either side of the waterline, while refracting the scenery.
      // Check both footprints so a refracted tap cannot create a second outline.
      const marker = (p: Node<'vec2'>) => clean.depth.load(ivec2(clamp(p, vec2(0), clean.size.sub(1)))).b;
      const hasOutline = (uv: Node<'vec2'>) => {
        const p = floor(uv.mul(clean.size).sub(0.5));
        return min(min(marker(p), marker(p.add(vec2(1, 0)))), min(marker(p.add(vec2(0, 1))), marker(p.add(vec2(1, 1))))).lessThan(-0.1);
      };
      // The hit depth jumps at object edges. Its UV derivative would select a
      // coarse background mip containing the object even on rays that missed it.
      lod.assign(clamp(lodRough, 0, mipCount.sub(1)));
      const crossesOutline = hasOutline(screenUVTrue).or(hasOutline(uvG));
      If(crossesOutline, () => {
        uvR.assign(screenUVTrue); uvG.assign(screenUVTrue); uvGd.assign(screenUVTrue); uvB.assign(screenUVTrue);
      });
    }

    // --- Échantillonnage -------------------------------------------------------------------
    const acc = vec3(0.0).toVar('glassAcc');
    const accA = float(0.0).toVar('glassAccA');
    const tap = (uvS: Node<'vec2'>): Node<'vec4'> => backdrop.sample(uvS).level(lod);
    // Poids spectraux (CIE en sRGB) des trois tirages ; renormalisés par canal : un fond uniforme reste inchangé.
    const wR = spectralRGB(lR).toVar('glassWR');
    const wG = spectralRGB(lG).toVar('glassWG');
    const wB = spectralRGB(lB).toVar('glassWB');
    const wSum = max(wR.add(wG).add(wB), vec3(1e-4)).toVar('glassWSum');

    const doTap = (o: Node<'vec2'>): void => {
      If(u.dispersion.greaterThan(0.0), () => {
        const sR = tap(uvR.add(o));
        const sG = tap(uvGd.add(o));
        const sB = tap(uvB.add(o));
        const spectral = sR.rgb.mul(wR).add(sG.rgb.mul(wG)).add(sB.rgb.mul(wB)).div(wSum);
        acc.addAssign(select(spec, spectral, vec3(sR.r, sG.g, sB.b)));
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
    const L = select(u.debugLength.greaterThanEqual(0.0), float(u.debugLength), select(exactUsed.greaterThan(0.5), Lexact, length(offG)));
    const sigma = log(max(u.attenuationColor, vec3(1e-4))).negate().div(max(u.attenuationDistance, 1e-4));
    const T = select(u.attenuationEnabled.greaterThan(0.5), exp(sigma.negate().mul(L)), vec3(1.0)).toVar('glassT');
    if (inp.medium) {
      // Milieu actif : transmission par segment (liquide, air), à la place de l'atténuation globale.
      If(medOn, () => {
        const sigL = log(max(u.medium.liquidColor, vec3(1e-4))).negate().div(max(u.medium.liquidDistance, 1e-4));
        const sigA = log(max(u.medium.airColor, vec3(1e-4))).negate().div(max(u.medium.airDistance, 1e-4));
        T.assign(exp(sigL.mul(Lliq).add(sigA.mul(Lair)).negate()));
      });
    }

    // --- Fresnel : même EnvironmentBRDF que le natif (DFG LUT), sur la normale non distordue ----
    const dotNV = normalWorld.dot(v).clamp();
    const fab = DFGLUT({ dotNV, roughness }) as unknown as Node<'vec2'>; // typings r186 : OperatorNode non paramétré
    const F = specularColorBlended.mul(fab.x).add(specularF90.mul(fab.y)).toVar('glassFresnel');

    const transmittance = diffuseContribution.mul(T);
    const meanT = transmittance.r.add(transmittance.g).add(transmittance.b).div(3.0);
    const out = vec4(
      F.oneMinus().mul(transmittance).mul(acc).mul(exitW),
      accA.oneMinus().mul(meanT).oneMinus(),
    ).toVar('glassBackdrop');

    if (inp.interior) {
      const interior = inp.interior;
      If(interior.mode.greaterThan(0.5), () => {
        const ray = normalize(refract(v.negate(), n, float(1).div(iorG)));
        const volume = interior.sample(ray).toVar();
        out.assign(vec4(out.rgb.mul(volume.a).add(volume.rgb.mul(F.oneMinus())), out.a));
      });
    }

    if (inp.medium) {
      // Mousse : une couche de densité optique foamDensity × longueur dans la bande. Elle masque le fond traversé
      // (1 − α) et ajoute sa diffusion : couleur × (ambiant + luminance du fond traversé), sous le même Fresnel.
      If(medOn, () => {
        // Mousse vue de dessus (C20) : sans le terme (graphe v2.6 / C17), expressions d'origine ; amount 0 : facteurs × 1 exacts.
        const dens = wTop ? u.medium.foamDensity.mul(mix(float(1.0), u.medium.foamTopDensity, wTop)) : u.medium.foamDensity;
        const alphaF = float(1.0).sub(exp(dens.negate().mul(Lfoam))).toVar('glassFoamA');
        const lumBg = dot(acc, vec3(0.2126, 0.7152, 0.0722));
        const glowSide = u.medium.foamColor.mul(lumBg.add(u.medium.foamAmbient.mul(u.medium.ambientLight))).mul(F.oneMinus());
        // Vue de dessus, la mousse est un diffuseur mat éclairé d'en haut (surface horizontale, normale +y) : lumière
        // principale enveloppante plus l'ambiant, PAS le fond traversé (rétroéclairage sous la bouteille : disque orange).
        // Sans source (lumière principale sous l'horizon, ambiant nul), elle reste sombre ; foamTopGain : intensité.
        const glow = wTop
          ? mix(glowSide, u.medium.foamLightColor.mul(clamp(u.medium.foamLightDir.y.add(0.6).div(1.6), 0.0, 1.0))
            .add(u.medium.foamAmbient.mul(u.medium.ambientLight)).mul(u.medium.foamTopColor as unknown as Node<'vec3'>)
            .mul(u.medium.foamTopGain).mul(F.oneMinus()), wTop)
          : glowSide;
        let alpha: Node<'float'> = alphaF;
        let glowOut: Node<'vec3'> = glow;
        if (foamWave && footP) {
          // Mousse détaillée (C25). s : hauteur dans la bande, à la paroi (0 : bas ondulé, 1 : haut).
          const md = u.medium;
          const th = max(md.foamThickness, 1e-4);
          // Poids : celui du réglage ; avec le terme de vue de dessus (C20) actif (foamTopAmount), seulement de côté
          // (|v·y| < 0,25, effacé à 0,55) : vue d'en haut, la mousse garde le rendu choisi pour la référence (pas de disque
          // lumineux). Verre à bière : foamTopAmount 0 (son dessus est le col de mousse en 3D), l'effet vaut sous tous les angles.
          const k = wTop
            ? md.foamDetail.mul(float(1.0).sub(smoothstep(float(0.25), float(0.55), abs(v.y)).mul(md.foamTopAmount)))
            : md.foamDetail;
          const s = clamp(liquidY.sub(md.fillHeight.sub(th).add(foamWave)).div(th), 0.0, 1.0);
          // Alvéoles : bulles écrasées contre le verre, fines en bas, plus grosses en haut. F2 − F1 petit : bord entre
          // deux bulles (plus sombre : la lumière y est déviée) ; intérieur d'une bulle clair. Effacées sous ~2,5 px par bulle.
          // Bulles bornées à 12 % de l'épaisseur de la bande : une mousse fine (goulot) a des bulles fines.
          const cell = min(md.foamCellSize, th.mul(0.12)).mul(mix(float(0.55), float(1.5), s));
          const w = mx_worley_noise_vec2(positionWorld.div(cell));
          const film = float(1.0).sub(smoothstep(float(0.0), float(0.22), w.y.sub(w.x)));
          const core = smoothstep(float(0.15), float(0.75), w.x);
          const vis = float(1.0).sub(smoothstep(float(0.18), float(0.45), footP.div(cell))).mul(k);
          const shade = mix(float(1.0), mix(float(1.06), float(0.74), film).mul(float(1.0).sub(core.mul(0.06))), vis);
          // Bas : la mousse se fond dans le liquide sur 30 % de l'épaisseur (bière chargée de bulles), pas de trait net.
          const fadeIn = smoothstep(float(0.0), float(0.3), s);
          alpha = alphaF.mul(mix(float(1.0), fadeIn.mul(mix(float(1.0), float(0.9).add(film.mul(0.1)), vis)), k));
          // Lumière : diffusion enveloppante de la lumière principale (normale de la paroi), plus la lumière du studio
          // venue de partout (0,6 : la mousse, très diffusante, renvoie presque tout) ; la lueur venue du fond traversé ne
          // compte plus que pour un tiers (la mousse ne s'allume plus comme un abat-jour). Ambiant et lueur propre suivent la
          // lumière ambiante de la scène (ambientLight) : dans le noir, la mousse s'éteint.
          const wrapD = clamp(dot(n, md.foamLightDir).add(0.6).div(1.6), 0.0, 1.0);
          const lit = md.foamLightColor.mul(wrapD).mul(0.85).add(lumBg.mul(0.35)).add(md.foamAmbient.add(0.6).mul(md.ambientLight));
          const glowD = lit.mul(md.foamColor as unknown as Node<'vec3'>).mul(shade).mul(F.oneMinus());
          glowOut = mix(glow, glowD, k);
        }
        out.assign(vec4(
          out.rgb.mul(alpha.oneMinus()).add(glowOut.mul(alpha)),
          out.a.oneMinus().mul(alpha.oneMinus()).oneMinus(),
        ));
      });
    }

    // --- Diffusion dans le liquide (C17) ----------------------------------------------------------
    // Marche de SCATTER_STEPS pas sur la portion liquide du segment réfracté. Au point x, à la position t du segment :
    //   σt = σa + σs(liquide), T = exp(−σt · s) (s : longueur depuis l'entrée du liquide),
    //   L_reçue = backlight · exp(−σt · d), d = hauteur au-dessus de la face inférieure (source étendue sous le fond :
    //   pas de rayon d'ombre), σs(x) = σs(mousse) dans la bande de mousse, sinon σs(liquide),
    //   phase = Henyey-Greenstein normalisée (1 pour g = 0), cos θ = v · ŷ (la lumière monte).
    //   Ajout : Σ T · σs · phase · L_reçue · Δs, sous le même (1 − F) que la transmission.
    // Branche uniforme : σs = 0 ou rétroéclairage = 0 → aucun pas, sortie inchangée.
    if (inp.scatter && inp.medium && dy1 && pW && ign) {
      const S = vec3(0.0).toVar('glassScatter');
      const sOn = dot(u.scatter.liquid.add(u.scatter.foam), vec3(1.0)).greaterThan(0.0)
        .and(dot(u.scatter.backlight, vec3(1.0)).greaterThan(0.0));
      If(medOn.and(sOn), () => {
        const sigT = log(max(u.medium.liquidColor, vec3(1e-4))).negate().div(max(u.medium.liquidDistance, 1e-4))
          .add(u.scatter.liquid).toVar('glassSigT');
        const t0 = select(moving, liquidStart, select(dy1.greaterThan(0.0), float(0.0), float(1.0).sub(fLiqV))).toVar('glassT0');
        const Lout = length(offG).toVar('glassLOut');
        const dt = fLiqV.div(float(SCATTER_STEPS)).toVar('glassDt');
        const cosT = v.y.toVar('glassCosT');
        const g = u.scatter.g.toVar('glassG');
        const ph = float(1.0).sub(g.mul(g)).div(pow(float(1.0).add(g.mul(g)).sub(g.mul(2.0).mul(cosT)), 1.5)).toVar('glassPhase');
        const ds = Lout.mul(dt).toVar('glassDs');
        Loop({ start: int(0), end: int(SCATTER_STEPS), type: 'int', condition: '<' }, ({ i }: { i: Node<'int'> }) => {
          const tk = t0.add(dt.mul(float(i).add(ign))).toVar('glassTk');
          const yk = pW.y.add(offG.y.mul(tk)).toVar('glassYk');
          const depth = max(yk.sub(u.scatter.baseY), 0.0);
          const lRecv = u.scatter.backlight.mul(exp(sigT.negate().mul(depth)));
          const tIn = exp(sigT.negate().mul(Lout.mul(tk.sub(t0))));
          // Mousse détaillée (C25) : elle est éclairée de face ; la lueur du rétroéclairage dans la mousse est ramenée au quart.
          const sigFoam = foamWave ? u.scatter.foam.mul(float(1.0).sub(u.medium.foamDetail.mul(0.75))) : u.scatter.foam;
          const sigS = select(liquidY.add(liquidDY.mul(tk)).greaterThan(u.medium.fillHeight.sub(u.medium.foamThickness)), sigFoam, u.scatter.liquid);
          S.addAssign(tIn.mul(sigS).mul(ph).mul(lRecv).mul(ds));
        });
      });
      // Mousse vue de dessus (C20) : la couche opaque masque la diffusion venue de dessous (amount 0 : × 1 exact).
      const sTop = wTop ? mix(float(1.0), u.medium.foamTopScatter, wTop) : null;
      out.assign(vec4(out.rgb.add(sTop ? S.mul(F.oneMinus()).mul(sTop) : S.mul(F.oneMinus())), out.a));
      If(u.debugView.equal(8), () => { out.assign(vec4(S, 1.0)); });
    }

    // --- Photoélasticité (filtre polarisant + contraintes, render/photoelastic.ts) : faces avant seulement ----------
    if (backDepth) applyPhotoelastic(out, thickS, thickUniformS, n, v);

    // --- Vues de debug (lab) ---------------------------------------------------------------
    If(u.debugView.equal(1), () => { out.assign(vec4(abs(uvG.sub(screenUVTrue)).mul(50.0), 0.0, 1.0)); });
    If(u.debugView.equal(2), () => { out.assign(vec4(vec3(lod.div(max(mipCount.sub(1.0), 1.0))), 1.0)); });
    If(u.debugView.equal(3), () => { out.assign(vec4(T, 1.0)); });
    If(u.debugView.equal(4), () => { out.assign(vec4(acc, 1.0)); });
    If(u.debugView.equal(5), () => { out.assign(vec4(thickS, measuredUsed, 0.0, 1.0)); });
    if (surface) If(u.debugView.equal(6), () => { out.assign(vec4(surface.fog, length(surface.lens).mul(20.0), 0.0, 1.0)); });
    if (inp.medium) If(u.debugView.equal(7), () => { out.assign(vec4(fLiqV, fFoamV, 0.0, 1.0)); });

    return out;
  })();
}
