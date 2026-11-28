// Studio « prismes » des objets importés : bandes étroites et points vifs dans une pièce sombre. Le principe vient de
// l'environnement « prism » de Transparent Machines (glTF Research Scenes v1.3.0) : il dessine les arêtes du verre, fait
// ressortir la dispersion et donne aux métaux et aux feuilles holographiques quelque chose à refléter. Disposition
// d'ici, en boîtes : les mêmes sources éclairent l'environnement temps réel et les lanceurs de rayons.
import {
  Color, DoubleSide, Mesh, MeshBasicNodeMaterial, PlaneGeometry, PMREMGenerator, Scene, Vector3, type Texture, type WebGPURenderer,
} from 'three/webgpu';
import { materialColor, min, smoothstep, uv } from 'three/tsl';
import type { EnvBox } from './stage.js';

export const PRISM_BOXES: readonly EnvBox[] = [
  // Derrière la caméra : bandes verticales, reflétées de face par une carte ou un flacon.
  { pos: [-1.9, 1.1, 2.4], w: 0.16, h: 2.6, intensity: 16 },
  // Grand diffuseur faible : satin argenté des surfaces planes, en dégradé.
  { pos: [-0.5, 1.3, 3.0], w: 3.0, h: 3.2, intensity: 1.1, soft: 1 },
  { pos: [0.85, 1.2, 2.9], w: 0.14, h: 2.6, intensity: 15 },
  { pos: [1.35, 1.2, 2.7], w: 0.08, h: 2.6, intensity: 18 },
  // Côtés et contre-jour : liserés des silhouettes.
  { pos: [-2.7, 1.0, -0.4], w: 0.22, h: 2.8, intensity: 18 },
  { pos: [2.7, 1.0, -0.2], w: 0.22, h: 2.8, intensity: 18 },
  // Hautes et hors champ : un mince verre ou le socle miroir les montrerait derrière l'objet.
  { pos: [-2.4, 2.1, -1.9], w: 0.12, h: 1.6, intensity: 18 },
  { pos: [2.4, 2.1, -1.9], w: 0.12, h: 1.6, intensity: 18 },
  // Plafond : une longue bande et quatre points.
  { pos: [0, 3.0, 0.5], w: 2.6, h: 0.22, intensity: 14 },
  { pos: [-1.2, 2.5, 1.6], w: 0.16, h: 0.16, intensity: 45 },
  { pos: [1.1, 2.4, 1.8], w: 0.13, h: 0.13, intensity: 50 },
  { pos: [-0.3, 2.6, -1.5], w: 0.14, h: 0.14, intensity: 45 },
  { pos: [2.1, 1.9, 1.5], w: 0.12, h: 0.12, intensity: 50 },
];

/** Environnement préfiltré du studio « prismes », calculé au premier usage et gardé. */
export function createPrismEnvironment(renderer: WebGPURenderer, targetY: number): () => Texture {
  let map: Texture | null = null;
  return () => {
    if (map) return map;
    const env = new Scene();
    env.background = new Color(0.02, 0.022, 0.028);
    for (const b of PRISM_BOXES) {
      const material = new MeshBasicNodeMaterial({ color: new Color(b.intensity, b.intensity, b.intensity), side: DoubleSide });
      if (b.soft) {
        // Luminance en cloche d'un diffuseur, comme dans l'environnement du Studio (stage.ts).
        const e = min(uv(), uv().oneMinus()).mul(2);
        material.colorNode = materialColor.mul(smoothstep(0, b.soft, e.x).mul(smoothstep(0, b.soft, e.y)));
      }
      const mesh = new Mesh(new PlaneGeometry(b.w, b.h), material);
      mesh.position.set(...b.pos);
      mesh.lookAt(0, targetY, 0);
      env.add(mesh);
    }
    const pmrem = new PMREMGenerator(renderer);
    map = pmrem.fromScene(env, 0, 0.1, 100, { size: 512, position: new Vector3(0, targetY, 0) }).texture;
    map.name = 'Studio.prismes';
    for (const o of env.children as Mesh[]) { o.geometry.dispose(); (o.material as MeshBasicNodeMaterial).dispose(); }
    return map;
  };
}
