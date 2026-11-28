// Fruits mouillés : buée (fruit sorti du frigo), givre (fruit sorti du congélateur : haut du curseur « Givre ») et perles
// d'eau (fruit lavé), dans le matériau de la peau. Pas de
// simulation : la surface mouillée des bouteilles (src/surface/WetGlass.ts) vit dans le dépliage d'un solide de
// révolution, qu'une grappe ou un scan n'ont pas. Ici, des gouttes fixes sur la peau, en coordonnées de la géométrie
// (elles suivent le fruit sur le plateau tournant), dosées par deux uniforms.
//
// Unités de la scène des fruits : 4 par mètre (MM = 1/250).
import { MeshPhysicalNodeMaterial, type Node } from 'three/webgpu';
import {
  Fn, If, Loop, dot, float, floor, fract, fwidth, int, length, materialColor, materialNormal, materialRoughness, materialSheen,
  max, min, mix, modelViewMatrix, mx_noise_float, normalWorld, positionGeometry, select, sin, smoothstep, sqrt, transformDirection, vec3, vec4,
} from 'three/tsl';
import { filteredNoise, reliefNormal } from './material-detail.js';

const MM = 1 / 250;
type F = Node<'float'>;
type V3 = Node<'vec3'>;

const hash = (c: V3, k: readonly [number, number, number]): F => fract(sin(dot(c, vec3(...k))).mul(43758.5453)) as F;

/**
 * Voronoï des gouttes (coordonnées en cellules) : chaque cellule tire sa goutte (position, rayon, seuil d'apparition).
 * La goutte retenue est celle dont on est le plus à l'intérieur (distance au bord minimale) : une grosse goutte l'emporte
 * sur une petite voisine. Sortie : (distance au centre, rayon), en cellules ; rayon 0 hors de toute goutte.
 */
const nearestDrop = Fn(([p, amount, rMax]: [V3, F, F]) => {
  const ip = floor(p), fp = fract(p);
  const best = vec4(1e3, 0, 0, 0).toVar('wetBest');
  // Peau sèche (curseur à 0 : quantité nulle partout) : la boucle est sautée.
  If(amount.greaterThan(0), () => {
  Loop({ start: int(0), end: int(27), type: 'int', condition: '<' }, ({ i }: { i: Node<'int'> }) => {
    const o = vec3(float(i.mod(3)).sub(1), float(i.div(3).mod(3)).sub(1), float(i.div(9)).sub(1));
    const c = ip.add(o);
    const at = o.add(vec3(hash(c, [127.1, 311.7, 74.7]), hash(c, [269.5, 183.3, 246.1]), hash(c, [113.5, 271.9, 124.6])).mul(0.8).add(0.1));
    const size = hash(c, [419.2, 371.9, 168.2]), gate = hash(c, [53.7, 97.1, 241.3]);
    // Apparition une à une quand la quantité monte (fondu court : une goutte naît petite au lieu de surgir).
    const r = rMax.mul(mix(float(0.4), float(1), size)).mul(smoothstep(gate.sub(0.04), gate.add(0.04), amount));
    const d = length(at.sub(fp));
    const sd = d.sub(r);
    best.assign(select(sd.lessThan(best.x), vec4(sd, d, r, 0), best));
  });
  });
  return vec4(best.y, select(best.x.lessThan(0), best.z, float(0)), 0, 0);
});

/** Une couche de gouttes : cellules de `cellMM`, rayon jusqu'à `rMax` cellule. Sous ~1,5 pixel par goutte, elle s'efface. */
function dropLayer(amount: F, cellMM: number, rMax: number, seed: number): { cover: F; height: F; rim: F } {
  const p = positionGeometry, cell = cellMM * MM;
  const hit = nearestDrop(p.div(cell).add(seed), amount, float(rMax));
  const d = hit.x as F, r = hit.y as F;
  const t = d.div(max(r, 1e-4));
  const vis = float(1).sub(smoothstep(0.35, 0.75, length(fwidth(p)).div(max(r, 0.05).mul(2 * cell))));
  const inside = float(1).sub(smoothstep(0.88, 1.0, t)).mul(smoothstep(0.0, 0.03, r)).mul(vis) as F;
  // Dôme d'une goutte posée (angle de contact ~60°) : hauteur ≈ 0,5 × rayon.
  const height = sqrt(max(float(1).sub(t.mul(t)), 0)).mul(r).mul(cell * 0.5).mul(inside) as F;
  const rim = smoothstep(0.55, 1.0, t).mul(inside) as F;
  return { cover: inside, height, rim };
}

/** Part du curseur à partir de laquelle la buée gèle : en dessous, la peau garde sa buée seule (rendu d'avant le givre). */
const FROST_START = 0.35;
/** Givre : blanc à peine bleuté ; rugosité du voile, et des facettes de cristal qui accrochent la lumière. */
const FROST_COLOR = [0.9, 0.94, 0.98] as const, FROST_ROUGHNESS = 0.82, FACET_ROUGHNESS = 0.1;
/** Cristaux : cellules de 0,35 mm, une sur six porte une facette ; épaisseur du dépôt 0,12 mm. */
const FACET_MM = 0.35, FACET_SHARE = 1 / 6, FROST_HEIGHT_MM = 0.12;

/**
 * Givre de la peau : dépôt blanc par plaques (bruit lent de 5 mm, grain de 0,9 mm), qui gagne d'abord le dessus du fruit,
 * et facettes de cristal au hasard. Sorties : `cover` (0–1), `height` (unités de scène), `facet` (0–1, facette lisse) et
 * `tilt` (inclinaison de la facette, repère de la vue). Sous le pixel, grain et facettes se fondent dans leur moyenne.
 */
function frostLayer(ice: F): { cover: F; height: F; facet: F; tilt: V3 } {
  const p = positionGeometry;
  const field = (mx_noise_float(p.div(5 * MM)) as F).mul(0.6).add(filteredNoise(p.div(0.9 * MM).add(31)).mul(0.4));
  const growth = ice.mul(normalWorld.y.mul(0.375).add(0.925));
  const cover = smoothstep(-0.15, 0.25, growth.mul(1.5).sub(0.75).add(field.mul(0.45))).mul(smoothstep(0, 0.08, ice)) as F;
  const height = filteredNoise(p.div(0.5 * MM).add(7)).mul(0.5).add(0.5).mul(cover).mul(FROST_HEIGHT_MM * MM) as F;
  const q = p.div(FACET_MM * MM);
  const c = floor(q);
  const seen = float(1).sub(smoothstep(0.5, 1.5, length(fwidth(q))));
  const round = float(1).sub(smoothstep(0.3, 0.45, length(fract(q).sub(0.5))));
  const facet = smoothstep(1 - FACET_SHARE - 0.02, 1 - FACET_SHARE + 0.02, hash(c, [91.7, 37.3, 153.1])).mul(round).mul(cover).mul(seen) as F;
  const dir = vec3(hash(c, [127.1, 311.7, 74.7]), hash(c, [269.5, 183.3, 246.1]), hash(c, [113.5, 271.9, 124.6])).sub(0.5);
  // Inclinaison tirée dans le repère du fruit : les mêmes facettes s'allument quand il tourne sur le plateau.
  const tilt = (transformDirection(dir.add(vec3(0, 1e-4, 0)), modelViewMatrix) as V3).mul(facet.mul(0.85)) as V3;
  return { cover, height, facet, tilt };
}

/**
 * Mouille la peau d'un matériau de fruit. `fog` : voile de micro-gouttelettes (0–1), mat et clair, que les perles
 * effacent ; `drops` : quantité de perles (0–1), lisses et brillantes, bord sombre (la lumière y ressort ailleurs),
 * pruine et duvet aplatis dessous. Plus de perles sur le haut du fruit et par plaques (bruit lent). Le relief et la
 * rugosité d'origine restent en dessous. Au-delà de FROST_START, la buée gèle : givre blanc et cristaux (frostLayer),
 * absents sous les perles.
 */
export function wetSkin(m: MeshPhysicalNodeMaterial, fog: F, drops: F): void {
  // Graphe compilé avec le reste, au chargement ; à sec, la boucle des gouttes est sautée (nearestDrop).
  const patch = (mx_noise_float(positionGeometry.div(9 * MM)) as F).mul(0.5).add(0.5);
  const amount = drops.mul(patch.mul(0.7).add(0.55)).mul(normalWorld.y.mul(0.25).add(0.85)).clamp(0, 1) as F;
  const big = dropLayer(amount.mul(0.75), 4.5, 0.4, 0);
  const small = dropLayer(amount, 1.4, 0.36, 17);
  const free = float(1).sub(big.cover);
  const cover = min(big.cover.add(small.cover.mul(free)), 1) as F;
  const height = big.height.add(small.height.mul(free)) as F;
  const rim = big.rim.add(small.rim.mul(free)) as F;

  const frost = frostLayer(smoothstep(FROST_START, 1, fog) as F);
  const dry = float(1).sub(cover);
  const iced = frost.cover.mul(dry) as F, facet = frost.facet.mul(dry) as F;
  const relief = reliefNormal(height.add(frost.height.mul(dry)), (m.normalNode ?? materialNormal) as V3);
  m.normalNode = relief.add(frost.tilt.mul(dry)).normalize();
  const mist = fog.mul(dry);
  const rough = (m.roughnessNode ?? materialRoughness) as F;
  const veiled = mix(mix(rough, max(rough, 0.58), mist.mul(0.85)), float(FROST_ROUGHNESS), iced);
  m.roughnessNode = mix(mix(veiled, float(FACET_ROUGHNESS), facet), float(0.03), cover);
  const color = (m.colorNode ?? materialColor) as V3;
  // Buée : un peu plus claire et moins saturée ; givre : blanc couvrant ; goutte : bord assombri, cœur à peine plus foncé.
  m.colorNode = mix(mix(color, vec3(0.78, 0.8, 0.82), mist.mul(0.14)), vec3(...FROST_COLOR), iced.mul(0.8))
    .mul(float(1).sub(rim.mul(0.45)).sub(cover.mul(0.06)));
  if (m.sheen > 0) m.sheenNode = ((m.sheenNode ?? materialSheen) as V3).mul(float(1).sub(cover.mul(0.9)).sub(mist.mul(0.3)));
  m.needsUpdate = true;
}
