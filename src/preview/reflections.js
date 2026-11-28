// Atelier isolé : la scène et le verre viennent de l'app ; le graphe de réflexion utilise les trois PR épinglées.
import * as THREE from 'three/webgpu';
import { pass, mrt, output, normalView, velocity, roughness, screenUV, sample,
  packNormalToRGB, unpackRGBToNormal, vec3, vec4, Fn, If, uniform, context, cameraWorldMatrix,
  indirectSpecular, environmentSpecular, pmremTexture, reference, materialEnvIntensity, property, textureLoad, screenCoordinate } from 'three/tsl';
import { ReflectionProbe, ReflectionProbes } from 'three/addons/lighting/ReflectionProbes.js';
import { reflectionProbes } from 'three/addons/tsl/lighting/ReflectionProbesNode.js';
import { ssr } from 'three/addons/tsl/display/SSRNode.js';
import { hiZ } from 'three/addons/tsl/display/HiZNode.js';
import { reflectionGuides } from './reflection-guides.js';
import { coverageDenoise } from 'three/addons/tsl/display/CoverageDenoiseNode.js';
import { jointBilateralUpsample } from 'three/addons/tsl/display/JointBilateralUpsample.js';
import { resolveSSRHitDistance } from 'three/addons/tsl/utils/SpecularHelpers.js';
import { createSubmissionBatch } from './submission-batch.js';

export function createAdvancedReflections({ renderer, scene, camera, scenePass = null, exclude = [] }) {
  let nextId = 1;
  const ids = new WeakMap();
  const glassCacheSafe = uniform(1);
  function identify() {
    scene.traverse(object => {
      if (!object.isMesh) return;
      if (!ids.has(object)) ids.set(object, nextId++);
      object.userData.ssrSurfaceId = ids.get(object);
      object.userData.ssrReactive ??= 0;
    });
    // Les normales des gouttes et du givre changent sans déplacement de la géométrie.
    for (const root of exclude) root.traverse(object => { if (object.isMesh) object.userData.ssrReactive = 1; });
    // Half-float guide IDs are exact through 2048. Blended custom glass must keep
    // its per-layer transmission, rather than reuse the last visible surface.
    let safe = nextId <= 2049;
    scene.traverseVisible(object => {
      if (!object.isMesh || (object.isInstancedMesh && object.count === 0)) return;
      for (const m of Array.isArray(object.material) ? object.material : [object.material]) {
        if (m.isGlassMaterial && (m.transparent || (m.blending !== THREE.NormalBlending && m.blending !== THREE.NoBlending))) safe = false;
      }
    });
    glassCacheSafe.value = +safe;
  }
  identify();
  const probes = new ReflectionProbes();
  const probe = new ReflectionProbe(6, 4, 6);
  probe.position.set(0, 1, 0); probe.blendDistance = 0.65;
  probes.add(probe); scene.add(probes);
  let bakeCount = 0, dirty = false, disposed = false;
  function bake() {
    // Le verre dépend de captures écran : il ne doit pas être figé dans la cubemap du décor.
    const visibility = exclude.map(object => object.visible);
    for (const object of exclude) object.visible = false;
    try { probes.bake(renderer, scene, { resolution: 256 }); bakeCount++; }
    finally { exclude.forEach((object, i) => { object.visible = visibility[i]; }); }
  }
  bake();
  const enabled = uniform(1), localEnabled = uniform(1), denoiseEnabled = uniform(1);
  // Le verre possède un environnement spécifique avec une boîte frontale : garder ce choix artistique.
  const scenePMREM = pmremTexture(scene.environment);
  const capture = q => Fn(builder => environmentSpecular(
    builder.material.envMap ? pmremTexture(builder.material.envMap) : scenePMREM
  )(q))();
  // Share probe transforms/uniforms between the base, coat and irradiance queries.
  const probeSamples = new WeakMap();
  const localCapture = q => {
    let node = probeSamples.get(q.position);
    if (!node) { node = reflectionProbes(probes); node.positionNode = q.position; probeSamples.set(q.position, node); }
    return node.context({ getUV: () => q.direction, getTextureLevel: () => q.roughness })
      .mul(vec4(vec3(materialEnvIntensity), 1));
  };
  const local = q => Fn(builder => {
    if (builder.material.envMap) return vec4(0);
    const c = localCapture(q); return vec4(c.rgb, c.a.mul(localEnabled));
  })();
  const fallback = [local, capture];
  // Les guides géométriques et la radiance source partagent la même visibilité et
  // la même profondeur : écrire leurs sorties MRT ensemble évite un dessin de scène.
  const source = pass(scene, camera);
  // The source pass already computes glass transmission. Keep its result at
  // shader precision for the beauty pass of this frame (never a temporal cache).
  const cacheEnabled = renderer.backend.device.limits.maxColorAttachmentBytesPerSample >= 48
    && renderer.backend.device.limits.maxSampledTexturesPerShaderStage >= 26
    && renderer.backend.device.features.has('float32-blendable');
  const glassBackdropOutput = cacheEnabled ? property('vec4', 'advancedGlassBackdrop') : null;
  // This pass runs inside the beauty context: explicitly clear its reader to
  // avoid sampling the attachment we are currently writing.
  source.contextNode = context({ indirectSpecularNode: indirectSpecular(fallback), resolveGlassBackdrop: null,
    ...(cacheEnabled ? { glassBackdropOutput } : {}) });
  source.setMRT(mrt({ output: vec4(output.rgb, 1), normalRoughness: vec4(packNormalToRGB(normalView), roughness),
    velocity: vec4(velocity, reference('userData.ssrSurfaceId', 'float'), reference('userData.ssrReactive', 'float')),
    ...(cacheEnabled ? { glassBackdrop: glassBackdropOutput } : {}) }));
  const glassBackdrop = cacheEnabled ? source.getTextureNode('glassBackdrop') : null;
  if (glassBackdrop) {
    glassBackdrop.value.type = THREE.FloatType;
    glassBackdrop.value.minFilter = glassBackdrop.value.magFilter = THREE.NearestFilter;
  }
  const geometry = source; // alias des guides, également utilisé par les outils de diagnostic
  const nr = geometry.getTextureNode('normalRoughness');
  const depth = geometry.getTextureNode('depth'), motion = geometry.getTextureNode('velocity');
  const normal = sample(uv => unpackRGBToNormal(nr.sample(uv).rgb).normalize());
  const guides = reflectionGuides(depth, nr); guides.resolutionScale = 0.5;
  const effectDepth = guides.getTextureNode(), effectNR = guides.getTextureNode('normal');
  const effectNormal = guides.getViewNormalNode(), effectMotion = guides.resample(motion);
  const hierarchy = hiZ(effectDepth);
  const reflections = ssr(guides.resample(source.getTextureNode()), effectDepth, effectNormal, {
    camera, stochastic: true, outputCoverage: true, hiZ: hierarchy, hiZTraversal: 'adaptive',
    traceMaskNode: effectNR.a.lessThan(0.8), roughnessNode: effectNR.a,
    hitReactiveNode: sample(uv => effectMotion.sample(uv).w),
  });
  reflections.maxDistance.value = 5; reflections.thickness.value = 0.03;
  const denoiser = coverageDenoise(reflections.getTextureNode(), camera, {
    depth: effectDepth, normal: effectNR, velocity: effectMotion,
    surfaceId: sample(uv => effectMotion.sample(uv).z),
    reactive: sample(uv => reflections.getHitNode().sample(uv).g.max(effectMotion.sample(uv).w)),
    hitDistance: sample(uv => resolveSSRHitDistance(reflections.getHitNode().sample(uv).r, reflections.getTextureNode().sample(uv).a)),
  });
  const filtered = jointBilateralUpsample(denoiser.getTextureNode(), effectDepth, effectNormal, depth, normal, camera);
  // A shared shader variable avoids rebuilding the same full-precision sample per lobe.
  const reconstructed = filtered.sample(screenUV).toVar('advancedFilteredReflection');
  const screenReflection = ({ normal: queryNormal, viewDirection, direction, roughness: level }) => Fn(() => {
    const result = vec4(0).toVar();
    // La couverture est déjà nulle au-delà de 0,8, avec une tolérance de correspondance
    // de 0,01. La borne conservatrice 0,9 élimine notamment la requête diffuse (1).
    If(enabled.greaterThan(0).and(level.lessThan(0.9)), () => {
      const baseNormal = normal.sample(screenUV).transformDirection(cameraWorldMatrix);
      const baseLevel = nr.sample(screenUV).a;
      const baseDirection = baseLevel.pow4().mix(viewDirection.negate().reflect(baseNormal), baseNormal).normalize();
      const matches = level.sub(baseLevel).abs().lessThan(0.01).and(queryNormal.dot(baseNormal).greaterThan(0.999))
        .and(direction.dot(baseDirection).greaterThan(0.999));
      const fade = baseLevel.smoothstep(0.7, 0.8).oneMinus();
      // Même masque qu'avant ; éviter les lectures et le filtre quand son poids est nul.
      If(matches.and(fade.greaterThan(0)), () => {
        const value = denoiseEnabled.mix(reflections.getTextureNode().sample(screenUV), reconstructed);
        result.assign(vec4(value.rgb, value.a.mul(enabled).mul(fade)));
      });
    });
    return result;
  })();
  const beauty = scenePass ?? pass(scene, camera);
  const resolveGlassBackdrop = value => Fn(() => {
    const result = vec4(0).toVar();
    If(glassCacheSafe.greaterThan(0).and(textureLoad(motion, screenCoordinate).z.equal(reference('userData.ssrSurfaceId', 'float'))), () => {
      result.assign(textureLoad(glassBackdrop, screenCoordinate));
    }).Else(() => { result.assign(value); });
    return result;
  })();
  beauty.contextNode = context({ indirectSpecularNode: indirectSpecular([screenReflection, ...fallback]), glassBackdropOutput: null,
    ...(cacheEnabled ? { resolveGlassBackdrop } : {}) });

  function reset() { denoiser.reset(); }
  function rebake() { bake(); dirty = false; reset(); }
  function dispose() {
    if (disposed) return; disposed = true;
    for (const node of [denoiser, reflections, hierarchy, guides, source, probes]) node.dispose();
    if (!scenePass) beauty.dispose();
    scene.remove(probes);
  }
  return { probes, geometry, source, beauty, depth, motion, reflections, denoiser, filtered, glassBackdrop, glassCacheSafe,
    render: createSubmissionBatch(renderer),
    enabled, localEnabled, denoiseEnabled, reset, rebake, dispose,
    get bakeCount() { return bakeCount; },
    configure(on) { if (enabled.value !== +on) { enabled.value = +on; reset(); } },
    invalidate() { dirty = true; },
    beforeRender() { if (scenePMREM.value !== scene.environment) scenePMREM.value = scene.environment; identify(); if (dirty) rebake(); },
  };
}
