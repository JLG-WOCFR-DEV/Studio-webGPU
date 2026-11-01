// Atelier isolé : la scène et le verre viennent de l'app ; le graphe de réflexion utilise les trois PR épinglées.
import * as THREE from 'three/webgpu';
import { pass, mrt, output, normalView, velocity, metalness, roughness, diffuseColor, screenUV, sample,
  packNormalToRGB, unpackRGBToNormal, vec3, vec4, Fn, uniform, context, cameraWorldMatrix,
  indirectSpecular, environmentSpecular, pmremTexture, reference } from 'three/tsl';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { ReflectionProbe, ReflectionProbes } from 'three/addons/lighting/ReflectionProbes.js';
import { reflectionProbesSpecular } from 'three/addons/tsl/lighting/ReflectionProbesNode.js';
import { ssr } from 'three/addons/tsl/display/SSRNode.js';
import { hiZ } from 'three/addons/tsl/display/HiZNode.js';
import { screenSpaceGBuffer } from 'three/addons/tsl/display/ScreenSpaceGBufferNode.js';
import { coverageDenoise } from 'three/addons/tsl/display/CoverageDenoiseNode.js';
import { jointBilateralUpsample } from 'three/addons/tsl/display/JointBilateralUpsample.js';
import { resolveSSRHitDistance } from 'three/addons/tsl/utils/SpecularHelpers.js';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import { computeHaltonOffsets } from 'three/addons/tsl/utils/TAAUtils.js';
import { buildBottleScene, STUDIO_DEFAULTS } from '../studio/assemble.js';
import { IMAGE_FLAGS_OFF } from '../render/pipeline.js';
import { glassJitterUV } from '../glass/uniforms.js';
import { Panel } from '../lab/ui.js';

const status = document.getElementById('status');
try { await start(); } catch (error) {
  console.error(error); status.hidden = false;
  status.textContent = `La variante expérimentale n’a pas pu démarrer.\n${error.message}\nLe Studio r187 reste accessible par le lien en haut.`;
  document.documentElement.dataset.error = error.message;
}

async function start() {
  const query = new URLSearchParams(location.search);
  const host = document.getElementById('view');
  const adapter = await navigator.gpu?.requestAdapter({ powerPreference: 'high-performance' });
  if (!adapter || adapter.limits.maxSampledTexturesPerShaderStage < 24) {
    throw new Error('Cette combinaison de reflets demande WebGPU et au moins 24 textures par shader.');
  }
  const renderer = new THREE.WebGPURenderer({ antialias: false, powerPreference: 'high-performance',
    requiredLimits: { maxSampledTexturesPerShaderStage: 24 } });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
  renderer.setSize(host.clientWidth, host.clientHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  host.prepend(renderer.domElement);
  await renderer.init();
  if (!renderer.backend.isWebGPUBackend) throw new Error('Cette variante nécessite WebGPU.');
  const gpuErrors = [];
  renderer.backend.device.addEventListener('uncapturederror', event => gpuErrors.push(event.error.message));
  const pmremStats = { passes: 0, dispatches: 0 };
  const originalCompute = THREE.PMREMGenerator.prototype._applyPMREMCompute;
  THREE.PMREMGenerator.prototype._applyPMREMCompute = function (...args) {
    pmremStats.passes++;
    const result = originalCompute.apply(this, args);
    pmremStats.dispatches += this._computeNodes?.length ?? 0;
    return result;
  };
  const scene = new THREE.Scene();
  const camera = new THREE.PerspectiveCamera(35, host.clientWidth / host.clientHeight, 0.05, 40);
  camera.position.set(2.7, 1.55, 3.8);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 0.5, 0); controls.enableDamping = true; controls.update();
  const bs = buildBottleScene(renderer, scene, camera, { ssr: false,
    settings: { ...STUDIO_DEFAULTS, image: { ...IMAGE_FLAGS_OFF } } });
  bs.setFrost(0); bs.setFog(0); bs.setShow(false, false);
  bs.setLabelLayers(bs.classicLayers());
  // Deux surfaces témoins rendent lisible la différence entre reflets d'écran et décor capturé.
  const witnesses = new THREE.Group(); scene.add(witnesses);
  for (const [x, color, level] of [[-0.78, 0xdcae72, 0.12], [0.78, 0xd6e3ed, 0.28]]) {
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.22, 48, 32),
      new THREE.MeshStandardNodeMaterial({ color, metalness: 1, roughness: level }));
    ball.position.set(x, bs.stage.socleTop + 0.22, 0); witnesses.add(ball);
  }
  let surfaceId = 1;
  scene.traverse(object => { if (object.isMesh) { object.userData.ssrSurfaceId = surfaceId++; object.userData.ssrReactive = 0; } });
  bs.simulate(0, camera, host.clientHeight);
  await bs.prepare();
  const probes = new ReflectionProbes();
  const probe = new ReflectionProbe(6, 4, 6);
  probe.position.set(0, 1, 0); probe.blendDistance = 0.65;
  probes.add(probe); scene.add(probes);
  let busy = false, bakeCount = 0;
  function bake() {
    // Le verre dépend de captures écran : il ne doit pas être figé dans la cubemap du décor.
    const visible = bs.root.visible, spheresVisible = witnesses.visible;
    bs.root.visible = false; witnesses.visible = false;
    try { probes.bake(renderer, scene, { resolution: 256 }); bakeCount++; }
    finally { bs.root.visible = visible; witnesses.visible = spheresVisible; }
  }
  status.textContent = 'Capture des sondes locales…'; bake();
  const enabled = uniform(1), localEnabled = uniform(1), denoiseEnabled = uniform(1);
  // Le verre possède un environnement spécifique avec une boîte frontale : garder ce choix artistique.
  const capture = q => Fn(builder => environmentSpecular(
    pmremTexture(builder.material.envMap ?? scene.environment)
  )(q))();
  const localCapture = reflectionProbesSpecular(probes);
  const local = q => Fn(builder => {
    if (builder.material.envMap) return vec4(0);
    const c = localCapture(q); return vec4(c.rgb, c.a.mul(localEnabled));
  })();
  const fallback = [local, capture];
  const geometry = pass(scene, camera);
  geometry.contextNode = context({ indirectSpecularNode: indirectSpecular([]) });
  geometry.setMRT(mrt({ output: vec4(packNormalToRGB(normalView), roughness),
    albedo: vec4(diffuseColor.rgb, metalness),
    velocity: vec4(velocity, reference('userData.ssrSurfaceId', 'float'), reference('userData.ssrReactive', 'float')) }));
  geometry.getTexture('albedo').type = THREE.UnsignedByteType;
  const nr = geometry.getTextureNode(), albedo = geometry.getTextureNode('albedo');
  const depth = geometry.getTextureNode('depth'), motion = geometry.getTextureNode('velocity');
  const normal = sample(uv => unpackRGBToNormal(nr.sample(uv).rgb).normalize());
  const source = pass(scene, camera);
  source.contextNode = context({ indirectSpecularNode: indirectSpecular(fallback) });
  source.setMRT(mrt({ output: vec4(output.rgb, 1) }));
  const guides = screenSpaceGBuffer(depth, nr, albedo); guides.resolutionScale = 0.5;
  const effectDepth = guides.getTextureNode(), effectNR = guides.getTextureNode('normal');
  const effectNormal = guides.getViewNormalNode(), effectMotion = guides.resample(motion);
  const hierarchy = hiZ(effectDepth);
  const reflections = ssr(guides.resample(source.getTextureNode()), effectDepth, effectNormal, {
    camera, stochastic: true, outputCoverage: true, hiZ: hierarchy, hiZTraversal: 'adaptive',
    traceMaskNode: effectNR.a.lessThan(0.8), roughnessNode: effectNR.a,
  });
  reflections.maxDistance.value = 5; reflections.thickness.value = 0.03;
  const denoiser = coverageDenoise(reflections.getTextureNode(), camera, {
    depth: effectDepth, normal: effectNR, velocity: effectMotion,
    surfaceId: sample(uv => effectMotion.sample(uv).z),
    hitDistance: sample(uv => resolveSSRHitDistance(reflections.getHitNode().sample(uv).r, reflections.getTextureNode().sample(uv).a)),
  });
  const filtered = jointBilateralUpsample(denoiser.getTextureNode(), effectDepth, effectNormal, depth, normal, camera);
  const screenReflection = ({ normal: queryNormal, viewDirection, direction, roughness: level }) => Fn(() => {
    // Ne pas appliquer le lobe de la base au clearcoat, ni la géométrie d'un autre pixel (transparence).
    const baseNormal = normal.sample(screenUV).transformDirection(cameraWorldMatrix);
    const baseLevel = nr.sample(screenUV).a;
    const baseDirection = baseLevel.pow4().mix(viewDirection.negate().reflect(baseNormal), baseNormal).normalize();
    const matches = level.sub(baseLevel).abs().lessThan(0.01).and(queryNormal.dot(baseNormal).greaterThan(0.999))
      .and(direction.dot(baseDirection).greaterThan(0.999));
    const value = denoiseEnabled.mix(reflections.getTextureNode().sample(screenUV), filtered.sample(screenUV));
    const fade = baseLevel.smoothstep(0.7, 0.8).oneMinus();
    return vec4(value.rgb, value.a.mul(matches).mul(enabled).mul(fade));
  })();
  const beauty = pass(scene, camera);
  beauty.contextNode = context({ indirectSpecularNode: indirectSpecular([screenReflection, ...fallback]) });
  const temporal = traa(beauty, depth, motion, camera); temporal.useSubpixelCorrection = false;
  const pipeline = new THREE.RenderPipeline(renderer, temporal);
  let outputMode = 'image';
  const views = { image: temporal, coverage: vec4(vec3(filtered.sample(screenUV).a), 1),
    reflections: vec4(filtered.sample(screenUV).rgb.mul(filtered.sample(screenUV).a), 1) };
  function resetHistory() {
    denoiser.reset();
    // Cette révision n'expose pas reset() : une taille d'historique nulle déclenche sa réinitialisation au prochain rendu.
    temporal._historyRenderTarget.setSize(1, 1);
  }
  const panel = new Panel(document.getElementById('panel'));
  const sec = panel.section('Reflets', 'les zones sans reflet d’écran utilisent les sondes, puis l’environnement global');
  panel.toggle(sec, 'Reflets d’écran avancés', () => !!enabled.value, v => { enabled.value = +v; resetHistory(); });
  panel.toggle(sec, 'Débruitage temporel et spatial', () => !!denoiseEnabled.value, v => { denoiseEnabled.value = +v; resetHistory(); });
  panel.toggle(sec, 'Sonde locale', () => !!localEnabled.value, v => { localEnabled.value = +v; resetHistory(); });
  panel.toggle(sec, 'Correction de parallaxe', () => probes.boxProjection, v => { probes.boxProjection = v; resetHistory(); });
  panel.slider(sec, 'Rugosité des sphères', 0.03, 0.7, 0.01, () => witnesses.children[0].material.roughness,
    v => { for (const sphere of witnesses.children) sphere.material.roughness = v; resetHistory(); }, v => v.toFixed(2));
  const look = panel.section('Comparer', 'couverture : blanc = reflet d’écran disponible, noir = repli sur le décor');
  function setView(mode) { outputMode = mode; pipeline.outputNode = views[mode]; pipeline.needsUpdate = true; resetHistory(); panel.refreshAll(); }
  panel.segmented(look, 'Affichage', [{ value: 'image', label: 'Image' }, { value: 'coverage', label: 'Couverture' },
    { value: 'reflections', label: 'Reflets seuls' }], () => outputMode, setView);
  panel.slider(look, 'Exposition', 0.25, 2, 0.05, () => renderer.toneMappingExposure,
    v => { renderer.toneMappingExposure = v; }, v => `×${v.toFixed(2)}`);
  const envSec = panel.section('Décor capturé', 'sonde statique de 256 px par face ; la bouteille est exclue de la capture');
  async function rebake() {
    if (busy) return;
    busy = true; panel.refreshAll();
    try { bake(); resetHistory(); await renderer.backend.device.queue.onSubmittedWorkDone(); }
    finally { busy = false; panel.refreshAll(); }
  }
  panel.button(envSec, 'Recalculer la sonde', () => { void rebake().catch(e => { status.hidden = false; status.textContent = e.message; }); }, () => busy);
  panel.readout(envSec, 'Captures', () => String(bakeCount));
  panel.readout(envSec, 'Filtrage PMREM', () => 'Compute · actif');
  panel.refreshAll();
  const offsets = computeHaltonOffsets(32), size = new THREE.Vector2();
  let frameId = -1, disposed = false;
  function render() {
    if (busy || disposed) return;
    controls.update(); bs.simulate(0, camera, renderer.getDrawingBufferSize(size).y);
    bs.scheduler.run(); bs.manager.capture(scene, camera);
    const frame = renderer._nodes.nodeFrame;
    if (frame.frameId === frameId) frame.frameId++;
    frameId = frame.frameId;
    const rebuild = pipeline.needsUpdate || pipeline._toneMapping !== renderer.toneMapping || pipeline._outputColorSpace !== renderer.outputColorSpace;
    if (outputMode === 'image' && !rebuild) {
      const offset = offsets[temporal._jitterIndex % offsets.length];
      glassJitterUV.value.set((0.5 - offset[0]) / size.x, (0.5 - offset[1]) / size.y);
    } else glassJitterUV.value.set(0, 0);
    pipeline.render();
  }
  function resize() {
    if (disposed) return;
    const w = host.clientWidth, h = host.clientHeight;
    const current = renderer.getSize(new THREE.Vector2());
    if (w === current.x && h === current.y) return;
    camera.aspect = w / h; camera.updateProjectionMatrix(); renderer.setSize(w, h); resetHistory();
  }
  window.addEventListener('resize', resize);
  status.textContent = 'Compilation des reflets expérimentaux…';
  for (let i = 0; i < 8; i++) { render(); await renderer.backend.device.queue.onSubmittedWorkDone(); }
  if (gpuErrors.length) throw new Error(gpuErrors[0]);
  status.hidden = true; document.documentElement.dataset.ready = '1';
  if (!query.has('noloop')) renderer.setAnimationLoop(render);
  function dispose() {
    if (disposed) return; disposed = true;
    renderer.setAnimationLoop(null); window.removeEventListener('resize', resize); controls.dispose();
    for (const n of [temporal, denoiser, reflections, hierarchy, guides, beauty, source, geometry, pipeline, probes]) n.dispose();
    for (const m of witnesses.children) { m.geometry.dispose(); m.material.dispose(); }
    bs.dispose(); renderer.dispose();
    THREE.PMREMGenerator.prototype._applyPMREMCompute = originalCompute;
  }
  window.addEventListener('pagehide', dispose, { once: true });
  window.__preview = { renderer, scene, camera, bs, probes, pmremStats, gpuErrors, reflections, denoiser, pipeline,
    enabled, localEnabled, denoiseEnabled, temporal, render, rebake, setView, dispose };
}
