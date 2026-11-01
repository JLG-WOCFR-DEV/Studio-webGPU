// Références réelles (C23) : une bouteille du commerce, sa photo et son étiquette, pour comparer le rendu à la réalité.
//
// Les fiches (JSON) et leurs fichiers (photos, logos, profils relevés sur les photos) sont dans assets/references/, hors
// dépôt : marques déposées, photos sous licences avec attribution (assets/references/CREDITS.md). Ce module ne contient
// aucune donnée de marque ; sans ce dossier, la page ne propose aucune référence et rien ne change.
//
// Une fiche donne : la bouteille (silhouette relevée sur la photo, ou modèle existant), la boisson, le verre et le liquide,
// le fond, l'étiquette (recettes dessinées dans un canvas : fond, cadre, logos recolorés, vague, étoile, textes) et la
// prise de vue de la photo (élévation de la caméra au-dessus du haut et du pied, place de la bouteille dans l'image). La
// page reprend cette prise de vue (téléobjectif, même élévation) et montre la photo à côté du rendu, à la même échelle.
import { Color, Vector3, type PerspectiveCamera } from 'three/webgpu';
import type { BottleScene, StudioSettings } from './assemble.js';
import { createCrownBottle, type Bottle, type BottleModel, type CrownSilhouette } from './bottle.js';
import { DRINK_IDS, type Drink } from './foam.js';
import { newLayer, type Layer } from './layers.js';

/** Dossier des références, servi à la racine du serveur local (la page est dans dist/). */
export const REFERENCE_DIR = '/assets/references/';

/** Étiquette dessinée : positions et tailles en fractions de l'étiquette (x de gauche à droite, y de haut en bas). */
export interface LabelRecipe {
  /** Centre (fraction de la hauteur de la bouteille H) et hauteur (fraction de H). */
  y: number;
  height: number;
  /** Largeur : tour complet × wrap (bande), ou largeur en fraction de H. */
  wrap?: number;
  width?: number;
  /** Angle du centre autour de l'axe (degrés, 0 = face aux plans). */
  turn?: number;
  background: string;
  /** Cadre : couleur, épaisseur (fraction de la hauteur) ; coins arrondis (fraction de la hauteur). */
  border?: { color: string; width: number };
  radius?: number;
  logos?: { src: string; color?: string; at: [number, number]; height: number }[];
  /** Vague (ruban) sous le logo : hauteur moyenne, amplitude et épaisseur (fractions de la hauteur). */
  wave?: { color: string; at: number; amplitude: number; thickness: number };
  /** Étoile à cinq branches : centre et rayon (fraction de la hauteur). */
  star?: { color: string; at: [number, number]; size: number };
  /** Textes ; `rot` : rotation (degrés, sens horaire), pour un texte vertical sur un col. */
  texts?: { text: string; color: string; at: [number, number]; size: number; font?: string; weight?: number; rot?: number }[];
  /** Disques pleins (médaillon) : centre et rayon (fraction de la hauteur), cerclage éventuel. */
  discs?: { color: string; at: [number, number]; size: number; ring?: string }[];
}

export interface ReferenceSpec {
  id: string;
  /** Nom affiché. */
  name: string;
  /** Photo (fichier du dossier) et crédit affiché sous elle. */
  photo: string;
  credit: string;
  drink: Drink;
  bottle: { silhouette: CrownSilhouette } | { model: BottleModel };
  /**
   * Verre : couleur, absorption ; `tint` multiplie les couleurs du milieu dans la bouteille (liquide et air). Le verre est
   * un volume plein rempli du milieu : sans elle, un verre vert ou presque noir laisse voir le liquide de sa propre couleur.
   */
  glass?: { color?: string; attenuationColor?: string; attenuationDistance?: number; tint?: string };
  /** Liquide : couleur, distance d'absorption (m) ; épaisseur de la mousse au repos (m, 0 : pas de mousse). */
  liquid?: { color: string; distance: number; foam?: number };
  background?: string;
  /** Rétroéclairage du studio (× référence) : 0 pour une photo sans lumière par le fond. */
  backlight?: number;
  /**
   * Prise de vue de la photo : haut et pied de la bouteille (fractions de la hauteur de l'image) ; élévation de la
   * caméra (degrés) vue depuis le haut et depuis le pied (lue sur l'ellipse du dessus de la capsule et celle du fond).
   */
  photoView: { top: number; base: number; elevationDeg: [number, number] };
  labels: LabelRecipe[];
}

/** Liste des références (index.json du dossier) ; vide si le dossier n'existe pas. */
export async function listReferences(): Promise<{ id: string; label: string }[]> {
  try {
    const r = await fetch(REFERENCE_DIR + 'index.json');
    if (!r.ok) return [];
    const l = await r.json() as { id: string; label: string }[];
    return Array.isArray(l) ? l.filter((e) => typeof e.id === 'string' && typeof e.label === 'string') : [];
  } catch { return []; }
}

/** Fiche d'une référence ; null si absente ou illisible. */
export async function loadReference(id: string): Promise<ReferenceSpec | null> {
  if (!/^[a-z0-9-]+$/.test(id)) return null;
  try {
    const r = await fetch(`${REFERENCE_DIR}${id}.json`);
    if (!r.ok) return null;
    const s = await r.json() as ReferenceSpec;
    return s && typeof s.photo === 'string' && DRINK_IDS.includes(s.drink) && Array.isArray(s.labels) ? s : null;
  } catch { return null; }
}

/** Réglages de la page pour la référence : fond, modèle (si la fiche nomme un modèle existant). */
export function referenceSettings(base: StudioSettings, s: ReferenceSpec): StudioSettings {
  return {
    ...base,
    ...(s.background ? { background: s.background } : {}),
    ...('model' in s.bottle ? { model: s.bottle.model } : {}),
  };
}

/** Bouteille de la référence (silhouette relevée), ou null : modèle des réglages. */
export function referenceBottle(s: ReferenceSpec, scale = 4): Bottle | null {
  return 'silhouette' in s.bottle ? createCrownBottle(s.bottle.silhouette, scale) : null;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  const img = new Image();
  img.src = src;
  return img.decode().then(() => img);
}

/** Logo recoloré (toute la couverture dans `color`), ou tel quel. */
function tinted(img: HTMLImageElement, w: number, h: number, color?: string): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w)); c.height = Math.max(1, Math.round(h));
  const ctx = c.getContext('2d')!;
  ctx.drawImage(img, 0, 0, c.width, c.height);
  if (color) { ctx.globalCompositeOperation = 'source-in'; ctx.fillStyle = color; ctx.fillRect(0, 0, c.width, c.height); }
  return c;
}

/** Dessine une étiquette (canvas de largeur/hauteur en proportion de l'étiquette sur le verre). */
async function drawLabel(r: LabelRecipe, aspect: number): Promise<HTMLCanvasElement> {
  const Hp = 512, Wp = Math.min(4096, Math.max(64, Math.round(Hp * aspect)));
  const c = document.createElement('canvas');
  c.width = Wp; c.height = Hp;
  const ctx = c.getContext('2d')!;
  const rad = (r.radius ?? 0) * Hp;
  ctx.beginPath();
  ctx.roundRect(0, 0, Wp, Hp, rad);
  ctx.fillStyle = r.background;
  ctx.fill();
  ctx.save();
  ctx.clip();
  if (r.wave) {
    // Ruban : bande entre deux sinusoïdes d'une période sur la largeur de l'étiquette.
    const { at, amplitude, thickness } = r.wave;
    const yAt = (x: number, off: number): number => (at + off + amplitude * Math.sin((x / Wp) * Math.PI * 2 + 0.6)) * Hp;
    ctx.beginPath();
    for (let x = 0; x <= Wp; x += 8) ctx.lineTo(x, yAt(x, -thickness / 2));
    for (let x = Wp; x >= 0; x -= 8) ctx.lineTo(x, yAt(x, thickness / 2) + Math.sin((x / Wp) * Math.PI * 4) * 0.015 * Hp);
    ctx.closePath();
    ctx.fillStyle = r.wave.color;
    ctx.fill();
  }
  // Ordre : fond, ruban, médaillons, logos, étoile, textes (une étoile ou un logo se pose sur un médaillon).
  for (const dk of r.discs ?? []) {
    ctx.beginPath();
    ctx.arc(dk.at[0] * Wp, dk.at[1] * Hp, dk.size * Hp, 0, Math.PI * 2);
    ctx.fillStyle = dk.color;
    ctx.fill();
    if (dk.ring) { ctx.lineWidth = dk.size * Hp * 0.12; ctx.strokeStyle = dk.ring; ctx.stroke(); }
  }
  for (const l of r.logos ?? []) {
    const img = await loadImage(REFERENCE_DIR + l.src);
    const h = l.height * Hp, w = h * (img.naturalWidth / Math.max(1, img.naturalHeight));
    ctx.drawImage(tinted(img, w, h, l.color), l.at[0] * Wp - w / 2, l.at[1] * Hp - h / 2, w, h);
  }
  if (r.star) {
    const { at, size } = r.star, cx = at[0] * Wp, cy = at[1] * Hp, R = size * Hp;
    ctx.beginPath();
    for (let k = 0; k < 10; k++) {
      const a = -Math.PI / 2 + (k * Math.PI) / 5, rr = k % 2 ? R * 0.4 : R;
      ctx.lineTo(cx + rr * Math.cos(a), cy + rr * Math.sin(a));
    }
    ctx.closePath();
    ctx.fillStyle = r.star.color;
    ctx.fill();
  }
  for (const t of r.texts ?? []) {
    ctx.save();
    ctx.translate(t.at[0] * Wp, t.at[1] * Hp);
    if (t.rot) ctx.rotate((t.rot * Math.PI) / 180);
    ctx.font = `${t.weight ?? 600} ${Math.round(t.size * Hp)}px ${t.font ?? 'Georgia, serif'}`;
    ctx.fillStyle = t.color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(t.text, 0, 0);
    ctx.restore();
  }
  ctx.restore();
  if (r.border) {
    const bw = r.border.width * Hp;
    ctx.beginPath();
    ctx.roundRect(bw / 2, bw / 2, Wp - bw, Hp - bw, Math.max(0, rad - bw / 2));
    ctx.strokeStyle = r.border.color;
    ctx.lineWidth = bw;
    ctx.stroke();
  }
  return c;
}

/**
 * Applique la référence à la scène : boisson, liquide, verre, étiquettes (images des calques). Renvoie les calques de
 * l'étiquette (la page les garde comme les siens, sans les enregistrer).
 */
export async function applyReference(bs: BottleScene, s: ReferenceSpec): Promise<Layer[]> {
  bs.setDrink(s.drink);
  if (s.liquid) {
    const c = new Color(s.liquid.color);
    bs.glass.setMedium({ liquidColor: c, liquidDistance: s.liquid.distance, ...(s.liquid.foam !== undefined ? { foamThickness: s.liquid.foam } : {}) });
    bs.foam.setLiquidColor(c);
  }
  if (s.glass?.tint) {
    // Teinte du verre sur le milieu seulement : le liquide qui jaillit (foam.setLiquidColor) garde sa couleur.
    const t = new Color(s.glass.tint), md = bs.glass.glass.medium;
    bs.glass.setMedium({
      liquidColor: (md.liquidColor.value as Color).clone().multiply(t),
      airColor: (md.airColor.value as Color).clone().multiply(t),
    });
  }
  if (s.backlight !== undefined) bs.setBacklight(s.backlight);
  if (s.glass?.color) bs.glass.color.set(s.glass.color);
  if (s.glass?.attenuationColor || s.glass?.attenuationDistance) {
    bs.glass.setGlassParams({
      ...(s.glass.attenuationColor ? { attenuationColor: new Color(s.glass.attenuationColor) } : {}),
      ...(s.glass.attenuationDistance ? { attenuationDistance: s.glass.attenuationDistance } : {}),
    });
  }
  const H = bs.bottle.height, layers: Layer[] = [];
  for (const [i, r] of s.labels.entries()) {
    const y = r.y * H, h = r.height * H;
    const w = r.wrap ? 2 * Math.PI * bs.labelLayers.radiusAt(y) * r.wrap : (r.width ?? r.height) * H;
    const id = `ref-${s.id}-${i}`;
    bs.labelLayers.images.set(id, await drawLabel(r, w / h));
    layers.push(newLayer('image', { id, image: id, y, size: h, turn: r.turn ?? 0 }));
  }
  return layers;
}

/**
 * Prise de vue de la photo, reprise dans la scène : distance et hauteur de la caméra d'après les deux élévations (le haut
 * et le pied vus sous e1 et e2 degrés), champ vertical tel que la bouteille occupe la même part de l'image, visée sur
 * le centre de l'image. `shift` (fraction de la largeur visible) décale le cadre latéralement, caméra et cible ensemble
 * (sans changer la perspective) : la bouteille passe à droite, à côté de la photo.
 */
export function referenceCamera(s: ReferenceSpec, bs: BottleScene, camera: PerspectiveCamera, frontAzimuth: number, shift: number): { fov: number; position: Vector3; target: Vector3 } {
  const base = bs.stage.socleTop, top = base + bs.bottle.height;
  const [e1, e2] = s.photoView.elevationDeg.map((d) => (d * Math.PI) / 180) as [number, number];
  const d = (top - base) / (Math.tan(e2) - Math.tan(e1));
  const camY = top + Math.tan(e1) * d;
  const span = s.photoView.base - s.photoView.top;
  const fov = Math.min(60, Math.max(1, (((e2 - e1) / span) * 180) / Math.PI));
  // Direction du centre de l'image, sous l'horizontale.
  const ec = e1 + ((0.5 - s.photoView.top) / span) * (e2 - e1);
  const dir = new Vector3(Math.sin(frontAzimuth), 0, Math.cos(frontAzimuth));
  const right = new Vector3(Math.cos(frontAzimuth), 0, -Math.sin(frontAzimuth));
  const halfW = Math.tan(((fov * Math.PI) / 180) / 2) * camera.aspect * d;
  const off = right.multiplyScalar(-shift * 2 * halfW);
  const position = dir.clone().multiplyScalar(d).add(new Vector3(0, camY, 0)).add(off);
  const target = new Vector3(0, camY - Math.tan(ec) * d, 0).add(off);
  return { fov, position, target };
}

/**
 * Panneau de comparaison : la photo à gauche, à la hauteur de la page (même échelle que le rendu), son crédit, et la
 * liste des références. Renvoie l'élément (la page l'ajoute) ; `onToggle` reçoit l'état d'affichage de la photo.
 */
export function mountReferencePanel(s: ReferenceSpec, list: { id: string; label: string }[], onToggle: (shown: boolean) => void): HTMLElement {
  const el = document.createElement('aside');
  el.className = 'reference';
  el.setAttribute('aria-label', 'Référence réelle');
  el.style.cssText = 'position:absolute;left:0;top:0;bottom:0;display:flex;flex-direction:column;pointer-events:none;z-index:2;';
  const img = document.createElement('img');
  img.src = REFERENCE_DIR + s.photo;
  img.alt = `Photo de référence : ${s.name}`;
  img.style.cssText = 'height:100%;width:auto;display:block;object-fit:contain;';
  const bar = document.createElement('div');
  bar.style.cssText = 'position:absolute;left:8px;right:8px;bottom:8px;display:grid;gap:6px;pointer-events:auto;'
    + 'font:400 11px/1.35 system-ui,sans-serif;color:#fff;text-shadow:0 1px 2px #000a;';
  const credit = document.createElement('div');
  credit.textContent = `${s.name}. ${s.credit}`;
  const row = document.createElement('div');
  row.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px;align-items:center;';
  const btn = (txt: string, on: () => void): HTMLButtonElement => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = txt;
    b.style.cssText = 'font:500 11px/1 system-ui,sans-serif;padding:6px 9px;border-radius:6px;border:1px solid #fff8;background:#0008;color:#fff;cursor:pointer;';
    b.addEventListener('click', on);
    return b;
  };
  let shown = true;
  const toggle = btn('Masquer la photo', () => {
    shown = !shown;
    img.style.visibility = shown ? 'visible' : 'hidden';
    toggle.textContent = shown ? 'Masquer la photo' : 'Afficher la photo';
    onToggle(shown);
  });
  row.append(toggle);
  for (const e of list) {
    if (e.id === s.id) continue;
    row.append(btn(e.label, () => { const q = new URLSearchParams(location.search); q.set('reference', e.id); location.search = q.toString(); }));
  }
  row.append(btn('Quitter la référence', () => { const q = new URLSearchParams(location.search); q.delete('reference'); location.search = q.toString(); }));
  bar.append(credit, row);
  el.append(img, bar);
  return el;
}
