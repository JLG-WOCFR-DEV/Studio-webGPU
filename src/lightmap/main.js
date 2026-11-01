import * as THREE from 'three/webgpu';
import { texture, uv } from 'three/tsl';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { BakedGI, QUALITY } from './BakedGI.js';

const $ = id => document.getElementById(id);
const status = $('status');
let cleanup = () => {};
function fail(error) {
  console.error(error);
  status.textContent = `Le moteur de test est indisponible. ${error.message}\nLe lien « Retour au Studio » reste accessible.`;
  document.documentElement.dataset.error = error.message;
  $('scene-controls').disabled = true;
}
try { await start(); } catch (error) { cleanup(); fail(error); }

async function start() {
  const query = new URLSearchParams(location.search);
  if (!navigator.gpu || !await navigator.gpu.requestAdapter()) throw new Error('WebGPU est requis sur ce navigateur.');
  const host = $('view');
  const renderer = new THREE.WebGPURenderer({ antialias: true });
  cleanup = () => renderer.dispose();
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
  renderer.setSize(host.clientWidth, host.clientHeight);
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1;
  renderer.shadowMap.enabled = true;
  host.prepend(renderer.domElement);
  await renderer.init();
  if (!renderer.backend.isWebGPUBackend) throw new Error('Le backend WebGPU est requis.');
  const gpuErrors = [];
  renderer.backend.device.addEventListener('uncapturederror', event => { gpuErrors.push(event.error.message); fail(event.error); });
  renderer.backend.device.lost.then(info => { if (info.reason !== 'destroyed') fail(new Error(`Connexion GPU perdue : ${info.message}`)); });
  const scene = new THREE.Scene(); scene.background = new THREE.Color('#22272f');
  const room = new THREE.Group(); scene.add(room);
  const camera = new THREE.PerspectiveCamera(43, host.clientWidth / host.clientHeight, 0.1, 40);
  camera.position.set(7.4, 6, 9.4);
  const controls = new OrbitControls(camera, renderer.domElement);
  controls.target.set(0, 1, 0); controls.enableDamping = true; controls.minDistance = 4; controls.maxDistance = 17;
  controls.maxPolarAngle = Math.PI * 0.49; controls.update();
  function box(name, size, position, color) {
    const material = new THREE.MeshStandardNodeMaterial({ color, roughness: 0.9, metalness: 0 });
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(...size), material);
    mesh.name = name; mesh.position.set(...position); mesh.castShadow = mesh.receiveShadow = true;
    room.add(mesh); return mesh;
  }
  box('Sol', [6.4, 0.3, 5.4], [0, -0.15, 0], '#d7d1bf');
  box('Mur du fond', [6.4, 3.2, 0.3], [0, 1.6, -2.7], '#d7d1bf');
  box('Mur rouge', [0.3, 3.2, 5.4], [-3.2, 1.6, 0], '#a44430');
  box('Mur bleu', [0.3, 3.2, 3.2], [3.2, 1.6, -1.1], '#3c7082');
  const wall = box('Cloison mobile', [0.3, 2.3, 2.1], [0, 1.15, -0.6], '#cd593a');
  box('Socle', [1.15, 0.95, 1.1], [-1.5, 0.475, -1.2], '#e1ddcb');
  box('Bloc', [1, 1.55, 1], [1.55, 0.775, -1.5], '#e1ddcb');
  const sphere = new THREE.Mesh(new THREE.SphereGeometry(0.52, 24, 16), new THREE.MeshStandardNodeMaterial({ color: '#e5dec9', roughness: 0.85 }));
  sphere.position.set(-1.4, 0.52, 1); sphere.castShadow = sphere.receiveShadow = true; room.add(sphere);
  const sun = new THREE.DirectionalLight('#fff0db', 3.5);
  sun.castShadow = true; sun.shadow.mapSize.set(1024, 1024);
  Object.assign(sun.shadow.camera, { left: -6, right: 6, top: 6, bottom: -6, near: 0.1, far: 25 });
  sun.shadow.normalBias = 0.025;
  scene.add(sun, sun.target);
  function direction(degrees) {
    const angle = THREE.MathUtils.degToRad(degrees);
    sun.position.set(Math.sin(angle) * 7, 8, Math.cos(angle) * 7);
    sun.target.position.set(0, 0, -0.5);
  }
  direction(-35);
  const quality = QUALITY[query.get('quality')] ? query.get('quality') : 'balanced';
  $('quality').value = quality;
  const baker = new BakedGI(renderer, scene, room, camera, quality);
  const atlasMaterial = new THREE.MeshBasicNodeMaterial({ depthTest: false, depthWrite: false });
  // La lightmap utilise uv1 sur la scène, mais le quad d'aperçu ne possède que uv.
  atlasMaterial.colorNode = texture(baker.mapper.texture, uv());
  const atlasQuad = new THREE.QuadMesh(atlasMaterial);
  let disposed = false, showAtlas = false, job = null;
  function render() {
    if (disposed) return;
    controls.update();
    if (showAtlas && baker.valid) atlasQuad.render(renderer);
    else renderer.render(scene, camera);
  }
  function setMode(enabled) {
    baker.setEnabled(enabled);
    $('direct').setAttribute('aria-pressed', String(!enabled));
    $('indirect').setAttribute('aria-pressed', String(enabled));
    render();
  }
  async function bake() {
    if (job) return job;
    $('scene-controls').disabled = true;
    status.textContent = 'Préparation des rebonds…';
    const execute = async () => {
      try {
        const result = await baker.bake((sample, total) => {
          $('progress').value = sample / total;
          $('samples').textContent = `${sample} / ${total}`;
          status.textContent = sample ? `Calcul de la lumière · ${sample} / ${total}` : 'Préparation du volume et des shaders…';
        });
        $('duration').textContent = `${(result.totalMs / 1000).toFixed(2)} s`;
        $('unwrap').textContent = `${result.unwrapMs.toFixed(1)} ms`;
        $('resolution').textContent = `${result.resolution} px / ${result.voxels}`;
        status.textContent = `Lumière prête · calcul n° ${result.bakes}.`;
        document.documentElement.dataset.ready = '1';
        render(); return result;
      } catch (error) { fail(error); throw error; }
      finally { job = null; $('scene-controls').disabled = !!document.documentElement.dataset.error; }
    };
    job = execute(); return job;
  }
  async function change({ wallX, lightAngle, color, quality: nextQuality, intensity } = {}) {
    if (baker.busy) throw new Error('Attendre la fin du calcul.');
    if (wallX !== undefined) { wall.position.x = wallX; $('wall').value = wallX; $('wall-value').value = `${wallX.toFixed(2)} m`; }
    if (lightAngle !== undefined) { direction(lightAngle); $('light').value = lightAngle; $('light-value').value = `${lightAngle}°`; }
    if (color !== undefined) wall.material.color.set(color);
    if (intensity !== undefined) sun.intensity = intensity;
    if (nextQuality !== undefined) {
      baker.configure(nextQuality); $('quality').value = nextQuality;
      atlasMaterial.colorNode = texture(baker.mapper.texture, uv()); atlasMaterial.needsUpdate = true;
    }
    baker.invalidate(wallX !== undefined || color !== undefined);
    return bake();
  }
  $('direct').onclick = () => setMode(false);
  $('indirect').onclick = () => setMode(true);
  $('bake').onclick = () => { void bake().catch(() => {}); };
  const changed = values => { void change(values).catch(error => { if (!document.documentElement.dataset.error) fail(error); }); };
  $('wall').oninput = () => { $('wall-value').value = `${Number($('wall').value).toFixed(2)} m`; };
  $('wall').onchange = () => changed({ wallX: Number($('wall').value) });
  $('light').oninput = () => { $('light-value').value = `${$('light').value}°`; };
  $('light').onchange = () => changed({ lightAngle: Number($('light').value) });
  $('wall-color').onchange = () => changed({ color: $('wall-color').value });
  $('quality').onchange = () => changed({ quality: $('quality').value });
  $('atlas').onchange = () => {
    showAtlas = $('atlas').checked; controls.enabled = !showAtlas;
    $('hint').textContent = showAtlas ? 'Atlas de lumière indirecte · affichage avec exposition' : 'Glisser pour tourner · molette pour rapprocher';
    render();
  };
  const observer = new ResizeObserver(() => {
    if (disposed) return;
    camera.aspect = host.clientWidth / host.clientHeight; camera.updateProjectionMatrix();
    renderer.setSize(host.clientWidth, host.clientHeight); render();
  });
  observer.observe(host);
  function dispose() {
    if (disposed) return;
    if (baker.busy) throw new Error('Attendre la fin du calcul.');
    disposed = true; renderer.setAnimationLoop(null); observer.disconnect(); controls.dispose();
    baker.dispose(); atlasMaterial.dispose();
    room.traverse(object => { if (object.isMesh) { object.geometry.dispose(); object.material.dispose(); } });
    sun.shadow.dispose(); renderer.dispose();
  }
  cleanup = dispose;
  window.__lightmap = { renderer, scene, camera, baker, wall, sun, gpuErrors, render, bake, change, setMode, dispose };
  if (!query.has('noloop')) renderer.setAnimationLoop(render);
  await bake();
}
