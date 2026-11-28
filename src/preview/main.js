// Atelier isolé : la scène et le verre viennent de l'app ; le graphe de réflexion utilise les trois PR épinglées.
import * as THREE from 'three/webgpu';
import { screenUV, vec3, vec4 } from 'three/tsl';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { traa } from 'three/addons/tsl/display/TRAANode.js';
import { computeHaltonOffsets } from 'three/addons/tsl/utils/TAAUtils.js';
import { buildBottleScene, STUDIO_DEFAULTS } from '../studio/assemble.js';
import { IMAGE_FLAGS_OFF } from '../render/pipeline.js';
import { glassJitterUV } from '../glass/uniforms.js';
import { Panel } from '../lab/ui.js';
import { createAdvancedReflections } from './reflections.js';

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
  const requestedFrost = Number(query.get('givre') ?? STUDIO_DEFAULTS.frost);
  const surface = { frost: Number.isFinite(requestedFrost) ? Math.max(0, Math.min(1, requestedFrost)) : STUDIO_DEFAULTS.frost,
    fog: query.get('buee') !== '0', drops: query.get('gouttes') !== '0', animate: true, time: 0 };
  bs.setFrost(surface.frost); bs.setFog(STUDIO_DEFAULTS.fog); bs.setShow(surface.fog, surface.drops);
  bs.setLabelLayers(bs.classicLayers());
  // Deux surfaces témoins rendent lisible la différence entre reflets d'écran et décor capturé.
  const witnesses = new THREE.Group(); scene.add(witnesses);
  for (const [x, color, level] of [[-0.78, 0xdcae72, 0.12], [0.78, 0xd6e3ed, 0.28]]) {
    const ball = new THREE.Mesh(new THREE.SphereGeometry(0.22, 48, 32),
      new THREE.MeshStandardNodeMaterial({ color, metalness: 1, roughness: level }));
    ball.position.set(x, bs.stage.socleTop + 0.22, 0); witnesses.add(ball);
  }
  bs.simulate(0, camera, host.clientHeight);
  await bs.prepare();
  const advanced = createAdvancedReflections({ renderer, scene, camera, exclude: [bs.root, witnesses] });
  const { probes, beauty, depth, motion, reflections, denoiser, filtered, enabled, localEnabled, denoiseEnabled } = advanced;
  let busy = false;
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
  const wetSec = panel.section('Surface du verre', 'Givre, buée et gouttes utilisent la même simulation que le Studio.');
  panel.slider(wetSec, 'Givre', 0, 1, 0.01, () => surface.frost, v => { surface.frost = v; bs.setFrost(v); resetHistory(); }, v => `${Math.round(v * 100)} %`);
  panel.toggle(wetSec, 'Buée et givre visibles', () => surface.fog, v => { surface.fog = v; bs.setShow(v, surface.drops); resetHistory(); });
  panel.toggle(wetSec, 'Gouttes visibles', () => surface.drops, v => { surface.drops = v; bs.setShow(surface.fog, v); resetHistory(); });
  panel.toggle(wetSec, 'Animer la condensation', () => surface.animate, v => { surface.animate = v; });
  panel.button(wetSec, 'Avancer de 10 secondes', () => { advance(10); resetHistory(); });
  panel.readout(wetSec, 'Temps simulé', () => `${surface.time.toFixed(1)} s`);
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
    try { advanced.rebake(); resetHistory(); await renderer.backend.device.queue.onSubmittedWorkDone(); }
    finally { busy = false; panel.refreshAll(); }
  }
  panel.button(envSec, 'Recalculer la sonde', () => { void rebake().catch(e => { status.hidden = false; status.textContent = e.message; }); }, () => busy);
  panel.readout(envSec, 'Captures', () => String(advanced.bakeCount));
  panel.readout(envSec, 'Filtrage PMREM', () => 'Compute · actif');
  panel.refreshAll();
  const offsets = computeHaltonOffsets(32), size = new THREE.Vector2();
  let frameId = -1, disposed = false;
  function advance(seconds) {
    for (let remaining = Math.max(0, seconds); remaining > 1e-8;) {
      const dt = Math.min(1 / 60, remaining);
      bs.simulate(dt, camera, renderer.getDrawingBufferSize(size).y);
      surface.time += dt; remaining -= dt;
    }
    panel.refreshAll();
  }
  function render() {
    if (busy || disposed) return;
    advanced.beforeRender(); controls.update(); bs.simulate(0, camera, renderer.getDrawingBufferSize(size).y);
    bs.scheduler.run(); bs.manager.capture(scene, camera);
    const frame = renderer._nodes.nodeFrame;
    if (frame.frameId === frameId) frame.frameId++;
    frameId = frame.frameId;
    const rebuild = pipeline.needsUpdate || pipeline._toneMapping !== renderer.toneMapping || pipeline._outputColorSpace !== renderer.outputColorSpace;
    if (outputMode === 'image' && !rebuild) {
      const offset = offsets[temporal._jitterIndex % offsets.length];
      glassJitterUV.value.set((0.5 - offset[0]) / size.x, (0.5 - offset[1]) / size.y);
    } else glassJitterUV.value.set(0, 0);
    advanced.render(() => pipeline.render());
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
  let lastTime = performance.now();
  if (!query.has('noloop')) renderer.setAnimationLoop(() => {
    const now = performance.now(), dt = Math.min(0.05, (now - lastTime) / 1000); lastTime = now;
    if (surface.animate && !busy && !document.hidden) advance(dt);
    render();
  });
  function dispose() {
    if (disposed) return; disposed = true;
    renderer.setAnimationLoop(null); window.removeEventListener('resize', resize); controls.dispose();
    for (const n of [temporal, pipeline]) n.dispose();
    advanced.dispose();
    for (const m of witnesses.children) { m.geometry.dispose(); m.material.dispose(); }
    bs.dispose(); renderer.dispose();
    THREE.PMREMGenerator.prototype._applyPMREMCompute = originalCompute;
  }
  window.addEventListener('pagehide', dispose, { once: true });
  window.__preview = { renderer, scene, camera, bs, probes, pmremStats, gpuErrors, reflections, denoiser, pipeline,
    enabled, localEnabled, denoiseEnabled, temporal, render, rebake, setView, dispose, advance, surface, controls, witnesses };
}
