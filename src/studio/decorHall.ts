// Décor « salle » : salle dorée inondée. L'objet est posé sur un socle de marbre qui sort d'une eau sombre en miroir ;
// autour, une salle d'or bruni rythmée de pilastres de marbre, de lunettes en arc éclairées par l'arrière et de lavages
// de lumière sous les spots du plafond ; au fond, une haute porte à deux battants couverts de pointes de diamant dorées
// disposées en chevrons, entrouverte sur une lumière chaude.
//
// L'eau est un sol verni (clearcoat) : avec coatSSR, elle reflète l'objet, son socle, les murs et la porte à l'écran,
// donc dorée ; ses ondes (cercles autour du socle, houle lente) déforment ces reflets. Hors écran, l'environnement
// doré prend le relais. Les murs, le plafond et la porte sont hors de la carte des caustiques et des ombres (±2,6 et
// ±3,2 unités) : ils ne reçoivent que l'éclairage et leurs lueurs.
//
// Unités du studio (1 unité = 25 cm) : salle de 3,5 m de large, 6,5 m de long et 3 m sous plafond ; porte de 2,1 m.
import {
  BackSide, BoxGeometry, ConeGeometry, CylinderGeometry, InstancedMesh, Matrix4, Mesh, MeshPhysicalNodeMaterial,
  MeshStandardNodeMaterial, Object3D, PlaneGeometry, Quaternion, SpotLight, Vector3, type Material, type Node,
} from 'three/webgpu';
import {
  abs, color, exp, float, fract, materialColor, max, min, mix, mx_fractal_noise_float, mx_noise_float, normalWorld, positionLocal,
  positionWorld, sin, smoothstep, time, vec2, vec3, length, uniform,
} from 'three/tsl';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { filteredNoise, metalFinish, reliefNormal } from './material-detail.js';
import { PEDESTAL, planeBump, type DecorContext, type DecorParts } from './decor.js';
import { HALL_WATER_DEFAULTS, HALL_WATER_MIN, HALL_WATER_MAX, type HallWaterSettings, type HallWaterControls } from './hall-water-controls.js';

type F = Node<'float'>;
const p = positionWorld;
const n01 = (x: F): F => x.mul(0.5).add(0.5);

/** Salle : demi-largeur, fond (porte), devant, hauteur sous plafond (unités, depuis l'eau). */
const HALL = { halfWidth: 7, back: -16, front: 10, height: 12 };
/** Travée des murs (pilastre à pilastre) et largeur d'un pilastre. */
const BAY = 4, PILASTER = 0.7;
/** Porte : largeur d'un battant, hauteur, entrebâillement (fente de lumière entre les battants). */
const DOOR = { leaf: 2.2, height: 8.6, gap: 0.09 };
/** Or bruni des murs, or poli de la porte, lumière chaude derrière elle et dans les lunettes. */
const GOLD_WALL = '#b8893f', GOLD_DOOR = '#e2b765', WARM = '#ffcf8f';

/**
 * Marbre crème (Calacatta) : fond ivoire, veines grises et dorées déchiquetées, voile laiteux, poli brillant. Veinage
 * dans le repère de l'objet (positionLocal) quand `local` : le socle garde ses veines s'il tourne.
 */
function marbleNodes(seed: number, local: boolean, base: string): { color: Node<'vec3'>; vein: F; mineral: F } {
  const q = (local ? positionLocal : p).mul(0.9).add(seed);
  const bend = mx_fractal_noise_float(q.mul(0.6), 3, 2, 0.5).mul(0.7);
  const jag = mx_fractal_noise_float(q.mul(3.4).add(4.1), 4, 2.1, 0.55).mul(0.12);
  const v = abs(sin(q.dot(vec3(0.7, 0.62, -0.35)).mul(1.1).add(bend).add(jag).mul(Math.PI)));
  const v2 = abs(sin(q.dot(vec3(-0.4, 0.8, 0.5)).mul(2.6).add(bend.mul(1.4)).mul(Math.PI)));
  const strength = smoothstep(-0.3, 0.5, mx_noise_float(q.mul(0.8).add(2.2)));
  const vein = max(smoothstep(0.03, 0.0, v).mul(strength), smoothstep(0.012, 0.0, v2).mul(0.5)) as F;
  const haze = smoothstep(0.3, 0.0, v).mul(strength);
  const mineral = filteredNoise(p.mul(140).add(seed));
  const c = mix(mix(color(base), color('#c9bba5'), haze.mul(0.45)), color('#8b7550'), vein).mul(mineral.mul(0.02).add(1));
  return { color: c as Node<'vec3'>, vein, mineral };
}
function creamMarble(m: MeshPhysicalNodeMaterial, seed: number, local = false): MeshPhysicalNodeMaterial {
  const { color: c, vein, mineral } = marbleNodes(seed, local, '#' + m.color.getHexString());
  m.colorNode = c;
  m.roughnessNode = float(m.roughness).add(vein.mul(0.05)).add(mineral.mul(0.02)).clamp(0.08, 0.6);
  m.normalNode = reliefNormal(mineral.mul(0.00003).add(vein.mul(0.00002)));
  return m;
}

/**
 * Murs de la salle (une boîte vue de l'intérieur) : `a` court le long du mur (z pour les murs latéraux, x pour le fond
 * et le devant), `h` est la hauteur au-dessus de l'eau. Travées d'or bruni à panneaux moulurés, pilastres de marbre,
 * lunette en arc éclairée en haut de chaque travée, lavage de lumière en écaille sous chaque spot. Au fond, la zone de
 * la porte reste lisse (encadrement et battants sont des pièces à part).
 */
function hallWalls(waterY: number): { material: MeshPhysicalNodeMaterial; glow: Node<'vec3'> } {
  const m = new MeshPhysicalNodeMaterial({ color: GOLD_WALL, metalness: 1, roughness: 0.34, side: BackSide });
  const side = smoothstep(0.5, 0.9, abs(normalWorld.x));   // 1 sur les murs latéraux, 0 au fond et devant
  const a = mix(p.x, p.z, side) as F, h = p.y.sub(waterY) as F;
  const local = fract(a.div(BAY).add(0.5)).sub(0.5).mul(BAY) as F;   // position dans la travée, 0 au centre
  const doorZone = float(1).sub(side).mul(smoothstep(3.3, 3.1, abs(a))).mul(smoothstep(10.2, 10.0, h))
    .mul(smoothstep(HALL.back + 1, HALL.back + 0.5, p.z));
  const pil = smoothstep(BAY / 2 - PILASTER / 2 + 0.02, BAY / 2 - PILASTER / 2, abs(local)).oneMinus().mul(doorZone.oneMinus());
  // Panneau mouluré : cadre en creux à 0,25 du bord de la travée et du soubassement.
  const px = abs(local).sub(BAY / 2 - PILASTER / 2 - 0.35), py = abs(h.sub(3.4)).sub(2.6);
  const frame = max(px, py);
  const groove = smoothstep(0.06, 0.0, abs(frame.add(0.05))).mul(pil.oneMinus()).mul(doorZone.oneMinus());
  // Lunette : arc de rayon 1,3 au-dessus d'un linteau à 8,2 ; anneau d'or poli autour.
  const ah = h.sub(8.2), archR = length(vec2(local, max(ah, 0)));
  const inArch = smoothstep(1.32, 1.26, archR).mul(smoothstep(-1.6, -1.55, ah)).mul(pil.oneMinus()).mul(doorZone.oneMinus());
  const archRing = smoothstep(0.1, 0.0, abs(archR.sub(1.38))).mul(smoothstep(-1.7, -1.6, ah)).mul(pil.oneMinus()).mul(doorZone.oneMinus());
  const lunette = inArch.mul(smoothstep(1.4, 0.0, archR).mul(0.6).add(0.4));
  // Lavage en écaille : bord haut parabolique sous le spot (centre de travée), fondu vers l'eau.
  const top = float(6.6).sub(local.mul(local).mul(0.9));
  const wash = smoothstep(top, top.sub(0.5), h).mul(smoothstep(0.0, 5.5, h)).mul(exp(local.mul(local).mul(-0.35)))
    .mul(pil.oneMinus()).mul(doorZone.oneMinus());

  const brush = n01(mx_noise_float(vec3(a.mul(0.8), h.mul(14), 1.7)));
  const gold = materialColor.mul(brush.mul(0.08).add(0.92)).mul(groove.mul(0.45).oneMinus());
  const stone = marbleNodes(3.1, false, '#efe7d8').color;
  m.colorNode = mix(gold, stone, pil);
  m.metalnessNode = mix(float(1), float(0), pil);
  m.roughnessNode = mix(mix(float(0.36), float(0.22), archRing), float(0.16), pil).add(brush.mul(0.05));
  m.normalNode = reliefNormal(groove.mul(-0.004).add(filteredNoise(p.mul(vec3(2, 500, 2))).mul(0.00004)));
  // Lunettes : lueur dorée plus forte vers le bas de l'arc (source cachée derrière), pas un vitrage blanc.
  const glow = color(WARM).mul(lunette.mul(smoothstep(1.4, -1.6, ah).mul(0.9).add(0.35))).mul(color('#ffb862'))
    .add(color(WARM).mul(wash.mul(0.22))) as Node<'vec3'>;
  return { material: m, glow };
}

/** Plafond : caissons de bronze sombre et spots encastrés (disques très lumineux, le bloom les auréole). */
function hallCeiling(): MeshStandardNodeMaterial {
  const m = new MeshStandardNodeMaterial({ color: '#2a1d0e', metalness: 0.8, roughness: 0.45, side: BackSide });
  const cx = fract(p.x.div(BAY).add(0.5)).sub(0.5).mul(BAY), cz = fract(p.z.div(BAY).add(0.5)).sub(0.5).mul(BAY);
  const coffer = smoothstep(0.08, 0.0, min(abs(abs(cx).sub(1.6)), abs(abs(cz).sub(1.6))));
  m.colorNode = materialColor.mul(coffer.mul(1.6).add(1));
  const spot = smoothstep(0.24, 0.2, length(vec2(cx, cz)));
  m.emissiveNode = color(WARM).mul(spot.mul(14));
  return m;
}

/**
 * Battant de porte : panneau d'or sombre couvert de pointes de diamant (pyramides à base carrée) en quinconce. Chaque
 * pointe penche vers l'axe vertical du battant : les reflets dessinent des chevrons qui changent avec le point de vue.
 */
function doorLeaf(x0: number, waterY: number, studMat: Material, panelMat: Material): Mesh[] {
  const panel = new Mesh(new RoundedBoxGeometry(DOOR.leaf, DOOR.height, 0.14, 2, 0.03), panelMat);
  panel.position.set(x0, waterY + DOOR.height / 2, HALL.back + 0.22);
  const step = 0.3, cols = Math.floor((DOOR.leaf - 0.3) / step), rows = Math.floor((DOOR.height - 0.4) / step);
  const stud = new ConeGeometry(0.15, 0.09, 4, 1).rotateY(Math.PI / 4).rotateX(Math.PI / 2);
  const studs = new InstancedMesh(stud, studMat, cols * rows);
  const m = new Matrix4(), q = new Quaternion(), s = new Vector3(1, 1, 1), pos = new Vector3(), axis = new Vector3(0, 1, 0);
  let i = 0;
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const x = x0 - DOOR.leaf / 2 + 0.3 + (c + (r % 2) * 0.5) * step;
      if (x > x0 + DOOR.leaf / 2 - 0.2) continue;
      pos.set(x, waterY + 0.35 + r * step, HALL.back + 0.33);
      // Chevrons : la pointe penche de ±0,3 rad vers l'axe du battant, en sens alterné par bandes de 6 rangées.
      const lean = Math.sign(x0 - x) * (Math.floor(r / 6) % 2 ? 0.3 : -0.3);
      q.setFromAxisAngle(axis, lean);
      studs.setMatrixAt(i++, m.compose(pos, q, s));
    }
  }
  studs.count = i;
  studs.instanceMatrix.needsUpdate = true;
  return [panel, studs];
}

export function goldHall({ socleTop }: DecorContext): DecorParts {
  const waterY = socleTop - PEDESTAL.height;
  const { material: wallMat, glow } = hallWalls(waterY);
  wallMat.emissiveNode = glow;
  const ceilMat = hallCeiling();
  // Boîte vue de l'intérieur : murs (±x, ±z) et plafond (+y) ; la face du bas est sous l'eau.
  const W = HALL.halfWidth * 2, L = HALL.front - HALL.back;
  const room = new Mesh(new BoxGeometry(W, HALL.height + 1, L), [wallMat, wallMat, ceilMat, wallMat, wallMat, wallMat]);
  room.name = 'salle-murs';
  room.position.set(0, waterY + (HALL.height + 1) / 2 - 1, (HALL.front + HALL.back) / 2);
  room.receiveShadow = true;

  // Margelles de marbre le long des murs, au ras de l'eau.
  const ledgeMat = creamMarble(new MeshPhysicalNodeMaterial({ color: '#efe7d8', roughness: 0.14, clearcoat: 0.4, clearcoatRoughness: 0.05 }), 7.7);
  const ledges: Mesh[] = [];
  for (const sx of [-1, 1]) {
    const ledge = new Mesh(new BoxGeometry(1.4, 0.9, L - 1), ledgeMat);
    ledge.position.set(sx * (HALL.halfWidth - 0.7), waterY + 0.25, (HALL.front + HALL.back) / 2 + 0.5);
    ledges.push(ledge);
  }

  // Porte : lumière derrière (fente et pourtour), encadrement de marbre, chambranle d'or, deux battants entrouverts.
  const light = new Mesh(new PlaneGeometry(DOOR.leaf * 2 + 0.4, DOOR.height + 0.2),
    new MeshStandardNodeMaterial({ color: '#000000', emissive: WARM, emissiveIntensity: 6 }));
  light.position.set(0, waterY + DOOR.height / 2, HALL.back + 0.05);
  const frameMat = creamMarble(new MeshPhysicalNodeMaterial({ color: '#efe7d8', roughness: 0.15 }), 12.4);
  const jambW = 0.75, frameH = DOOR.height + 1.1;
  const frame: Mesh[] = [];
  for (const sx of [-1, 1]) {
    const jamb = new Mesh(new BoxGeometry(jambW, frameH, 0.7), frameMat);
    jamb.position.set(sx * (DOOR.leaf + jambW / 2 + DOOR.gap / 2), waterY + frameH / 2, HALL.back + 0.35);
    frame.push(jamb);
  }
  const lintel = new Mesh(new BoxGeometry(DOOR.leaf * 2 + jambW * 2 + 0.6, 0.9, 0.8), frameMat);
  lintel.position.set(0, waterY + frameH + 0.45, HALL.back + 0.4);
  frame.push(lintel);
  const casingMat = metalFinish(new MeshPhysicalNodeMaterial({ color: GOLD_DOOR, metalness: 1, roughness: 0.2 }), false);
  const casing = new Mesh(new BoxGeometry(DOOR.leaf * 2 + DOOR.gap + 0.3, 0.18, 0.5), casingMat);
  casing.position.set(0, waterY + DOOR.height + 0.09, HALL.back + 0.45);
  frame.push(casing);
  const studMat = metalFinish(new MeshPhysicalNodeMaterial({ color: '#c99a48', metalness: 1, roughness: 0.24 }), false);
  const panelMat = metalFinish(new MeshPhysicalNodeMaterial({ color: '#6e4e22', metalness: 1, roughness: 0.4 }));
  const leaves = [
    ...doorLeaf(-(DOOR.leaf + DOOR.gap) / 2, waterY, studMat, panelMat),
    ...doorLeaf((DOOR.leaf + DOOR.gap) / 2, waterY, studMat, panelMat),
  ];

  // Eau : surface vernie très sombre et chaude ; ondes concentriques depuis le socle, houle lente et rides du vent.
  const waterSettings = { ...HALL_WATER_DEFAULTS };
  const reflection = uniform(waterSettings.intensity), waveAmplitude = uniform(waterSettings.waves);
  const water = new MeshPhysicalNodeMaterial({ color: '#0b0804', roughness: 0.06, metalness: 0, ior: 1.333,
    clearcoat: 1, clearcoatRoughness: 0.025, envMapIntensity: 0.9 });
  // Garder le lobe compilé même à intensité zéro ; son poids reste un uniform.
  water.clearcoatNode = reflection;
  water.specularIntensityNode = reflection;
  // Le pipeline lit ce poids et la rugosité locale sans modifier les passes de capture du décor.
  water.userData.localCoatSSR = true;
  const hallWater: HallWaterControls = {
    get: () => ({ ...waterSettings }),
    set(next) {
      for (const key of Object.keys(HALL_WATER_DEFAULTS) as (keyof HallWaterSettings)[]) {
        const value = next[key];
        if (value !== undefined && Number.isFinite(value)) waterSettings[key] = Math.min(HALL_WATER_MAX[key], Math.max(HALL_WATER_MIN[key], value));
      }
      reflection.value = waterSettings.intensity;
      waveAmplitude.value = waterSettings.waves;
      water.envMapIntensity = 0.9 * waterSettings.intensity;
      water.roughness = 0.02 + 0.22 * (1 - waterSettings.sharpness);
      water.clearcoatRoughness = 0.008 + 0.18 * (1 - waterSettings.sharpness);
    },
  };
  hallWater.set(waterSettings);
  const waves = planeBump((u, v) => {
    const r = length(vec2(u, v));
    const rings = sin(r.mul(16).sub(time.mul(1.4))).mul(smoothstep(6, 0.4, r)).mul(smoothstep(0.32, 0.6, r)).mul(0.0035);
    const swell = sin(u.mul(0.9).add(v.mul(0.5)).add(time.mul(0.45))).mul(0.004);
    const ripples = mx_fractal_noise_float(vec3(u.mul(2.2), v.mul(2.2).add(time.mul(0.12)), time.mul(0.07)), 3, 2, 0.5).mul(0.0025);
    return rings.add(swell).add(ripples).mul(waveAmplitude) as F;
  }, 'floor');
  water.normalNode = waves;
  water.clearcoatNormalNode = waves;

  // Socle : tambour de marbre crème cerclé d'or en haut et en bas.
  const pedMat = creamMarble(new MeshPhysicalNodeMaterial({ color: '#f1eadc', roughness: 0.12, clearcoat: 0.6, clearcoatRoughness: 0.04 }), 21.5, true);
  const y = positionLocal.y, H = PEDESTAL.height / 2;
  const band = smoothstep(H - 0.03, H - 0.025, y).add(smoothstep(-H + 0.03, -H + 0.025, y));
  pedMat.colorNode = mix(pedMat.colorNode as Node<'vec3'>, color(GOLD_DOOR), band.clamp(0, 1));
  pedMat.metalnessNode = band.clamp(0, 1);

  // Spots : deux douches chaudes sur l'objet depuis le plafond (sans ombre portée : le soleil du décor s'en charge).
  const spots: Object3D[] = [];
  for (const [x, z] of [[-2.2, 2.6], [2.4, -1.8]] as const) {
    const s = new SpotLight(WARM, 90, 0, 0.32, 0.6, 2);
    s.position.set(x, waterY + HALL.height - 0.3, z);
    s.target.position.set(0, socleTop + 0.4, 0);
    spots.push(s, s.target);
  }

  return {
    // Mur du décor (à 0,75 m derrière l'objet) inutile : la salle l'entoure ; caché par sa matière.
    wall: new MeshStandardNodeMaterial({ color: '#000000', visible: false }), floor: water,
    floorGeometry: new PlaneGeometry(W, L).translate(0, -((HALL.front + HALL.back) / 2 - 4.25), 0),
    pedestal: { geometry: new CylinderGeometry(0.34, 0.36, PEDESTAL.height, 96, 1), material: pedMat },
    extras: [room, ...ledges, light, ...frame, ...leaves],
    lights: spots, hallWater,
  };
}
