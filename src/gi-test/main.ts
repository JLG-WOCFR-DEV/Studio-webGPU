// Page de mise au point du volume GI (headless) : four blanc, occultation, rebond coloré.
import { WebGPURenderer, Scene, PerspectiveCamera, Mesh, BoxGeometry, PlaneGeometry, MeshStandardNodeMaterial, MeshBasicNodeMaterial,
  DirectionalLight, PMREMGenerator, Color, Vector3, BackSide, SphereGeometry, RenderTarget, HalfFloatType } from 'three/webgpu';
import { DDGIVolume } from '../gi/DDGIVolume.js';

const renderer = new WebGPURenderer({ antialias: false });
await renderer.init();
renderer.setSize(256, 256, false);
document.body.append(renderer.domElement);
const scene = new Scene();
const cam = new PerspectiveCamera(40, 1, 0.1, 50); cam.position.set(0, 3, 5); cam.lookAt(0, 0.5, 0);
const pmrem = new PMREMGenerator(renderer);
function whiteEnv() { const s = new Scene(); s.add(new Mesh(new SphereGeometry(10, 16, 8), new MeshBasicNodeMaterial({ color: 0xffffff, side: BackSide }))); s.background = new Color(1, 1, 1); return pmrem.fromScene(s, 0).texture; }
scene.environment = whiteEnv(); scene.environmentIntensity = 1;
const floorMat = new MeshStandardNodeMaterial({ color: 0x808080, roughness: 1, metalness: 0 });
const floor = new Mesh(new PlaneGeometry(8, 8), floorMat); floor.rotation.x = -Math.PI / 2; scene.add(floor);
const boxMat = new MeshStandardNodeMaterial({ color: 0x808080, roughness: 1 });
const box = new Mesh(new BoxGeometry(1, 1, 1), boxMat); box.position.set(0, 0.5, 0);
const panelMat = new MeshStandardNodeMaterial({ color: 0xff6010, roughness: 1 });
const panel = new Mesh(new BoxGeometry(0.1, 2, 3), panelMat); panel.position.set(-1.5, 1, 0);
const sun = new DirectionalLight(0xffffff, 0); sun.position.set(4, 5, 1); scene.add(sun);
const gi = new DDGIVolume(renderer, { min: new Vector3(-3, 0.2, -3), max: new Vector3(3, 2.6, 3), spacing: 0.75, rays: 64 });
gi.applyTo(floorMat); gi.applyTo(boxMat); gi.applyTo(panelMat);

const rt = new RenderTarget(256, 256, { type: HalfFloatType });
async function readFloor(points: Vector3[]): Promise<number[][]> {
  renderer.setRenderTarget(rt); renderer.render(scene, cam); renderer.setRenderTarget(null);
  const raw = await renderer.readRenderTargetPixelsAsync(rt, 0, 0, 256, 256) as Uint16Array;
  const stride = (raw.length - 256 * 4) / 255;
  const f = (h: number) => { const e = (h >> 10) & 31, m = h & 1023; return e === 0 ? m / 1024 * 2 ** -14 : (1 + m / 1024) * 2 ** (e - 15); };
  return points.map((p) => { const v = p.clone().project(cam); const x = Math.round((v.x * 0.5 + 0.5) * 255), y = Math.round((v.y * 0.5 + 0.5) * 255);
    // readRenderTargetPixels : ligne 0 = haut en WebGPU
    const yy = 255 - y; const o = yy * stride + x * 4; return [f(raw[o]!), f(raw[o + 1]!), f(raw[o + 2]!)]; });
}
function setScene(kind: 'floor' | 'box' | 'panel'): void {
  scene.remove(box, panel);
  const ms = [floor];
  if (kind === 'box') { scene.add(box); ms.push(box); }
  if (kind === 'panel') { scene.add(panel); ms.push(panel); }
  gi.setGeometry(ms);
}
(window as unknown as { __gi: unknown }).__gi = {
  gi, sun, scene, setScene, readFloor: (pts: number[][]) => readFloor(pts.map((p) => new Vector3(...p))),
  update: (n: number) => gi.update(scene, sun, n),
  setGI: (on: boolean) => { gi.enabledU.value = on ? 1 : 0; },
  readProbe: (i: number, d: number[]) => gi.readProbe(i, new Vector3(...d).normalize()),
  stats: () => gi.stats,
  shader: async () => { const sh = await (renderer as any).debug.getShaderAsync(scene, cam, floor); return sh.fragmentShader as string; },
  readTex: async (which: 'albedo' | 'env', x: number, y: number) => { const t = (gi.textures as any)[which]; const rtx = which === 'albedo' ? (gi as any).albedo : (gi as any).env; const raw = await renderer.readRenderTargetPixelsAsync(rtx, x, y, 1, 1) as Uint16Array; const f = (h: number) => { const e = (h >> 10) & 31, m = h & 1023; return e === 0 ? m / 1024 * 2 ** -14 : (1 + m / 1024) * 2 ** (e - 15); }; return [f(raw[0]!), f(raw[1]!), f(raw[2]!), f(raw[3]!), t ? 1 : 0]; },
  done: async () => { await (renderer.backend as unknown as { device: { queue: { onSubmittedWorkDone(): Promise<void> } } }).device.queue.onSubmittedWorkDone(); },
};
document.title = 'ready';
