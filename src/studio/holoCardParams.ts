// Réglages de la carte holographique, repris du kit holo.spot de Dmitry Kurash (licence MIT,
// https://github.com/dmitrykurash/holospot, commit 7ca9873, src/data/params.json et presets/card-*.json) : mêmes
// identifiants, plages et valeurs par défaut de la carte. Seuls figurent les réglages que le moteur de feuille du
// Studio (src/glass/foilOptics.ts) sait traduire ; les autres sont listés en bas de fichier.

export type HoloSurface = 'prism' | 'shatter' | 'nebula' | 'sparkle' | 'vortex' | 'volume';

export interface HoloParam {
  id: string;
  label: string;
  group: string;
  kind: 'range' | 'select' | 'color' | 'toggle';
  min?: number; max?: number; step?: number; unit?: string;
  options?: readonly (readonly [string, string])[];
  value: number | string | boolean;
}

/** Les six surfaces de la carte : nom, sous-titre, aperçu (dégradé CSS de la vignette). */
export const HOLO_SURFACES: readonly { id: HoloSurface; name: string; hint: string; swatch: string }[] = [
  { id: 'prism', name: 'Prisme arc-en-ciel', hint: 'lisse',
    swatch: 'conic-gradient(from 20deg, #f25 0, #fb3 .17turn, #5e6 .33turn, #3cf .5turn, #85f .67turn, #f4c .83turn, #f25 1turn)' },
  { id: 'shatter', name: 'Or éclaté', hint: 'fragmenté',
    swatch: 'linear-gradient(135deg, #7a5410 0 18%, #e8c25a 18% 31%, #4fa36a 31% 42%, #d79b2e 42% 58%, #c84a3b 58% 66%, #f0d77d 66% 80%, #8a6a1c 80%)' },
  { id: 'nebula', name: 'Paillettes nébuleuses', hint: 'scintillantes',
    swatch: 'radial-gradient(circle at 30% 30%, #8fd2ff 0 4%, transparent 5%), radial-gradient(circle at 70% 60%, #fff 0 3%, transparent 4%), radial-gradient(circle at 45% 75%, #59f 0 3%, transparent 4%), radial-gradient(circle, #2b58c8, #0c0a24 70%)' },
  { id: 'sparkle', name: 'Ciel scintillant', hint: 'arc-en-ciel pointillé',
    swatch: 'radial-gradient(circle, rgba(255,255,255,.9) 0 18%, transparent 19%) 0 0 / 7px 7px, radial-gradient(circle at 40% 40%, #e8f6ff, #7fb6d8 70%)' },
  { id: 'vortex', name: 'Vortex doré', hint: 'spirale cinétique',
    swatch: 'conic-gradient(from 0deg, #f7d35a, #e23b3b, #2d2a8a, #43c2d9, #f7e27a, #f7d35a)' },
  { id: 'volume', name: 'Hologramme en volume', hint: 'profondeur 3D',
    swatch: 'radial-gradient(ellipse at 50% 45%, #f2e75a 0 12%, #2f8f3a 30%, #0d2a12 75%)' },
];

const TINT = [['clear', 'Incolore'], ['longpass', 'Jaune (passe-haut)'], ['shortpass', 'Bleu (passe-bas)']] as const;

/** Teinte du vernis et surface du film, communes à toutes les surfaces sauf le volume. */
function finish(nc: number, rough: number, tint: string, edge: number, width: number, floor: number,
  waviness: number, coat: number, peel: number, seed: number, metal = true): HoloParam[] {
  const m = 'Métal et teinte', s = 'Surface';
  return [
    { id: 'nc', label: 'Indice du vernis', group: m, kind: 'range', min: 1.4, max: 1.7, step: 0.01, value: nc },
    ...(metal ? [{ id: 'roughness', label: 'Rugosité du métal', group: m, kind: 'range', min: 0.05, max: 3, step: 0.05, unit: '°', value: rough } as HoloParam] : []),
    { id: 'tint', label: 'Teinte du vernis', group: m, kind: 'select', options: TINT, value: tint },
    { id: 'tintEdge', label: 'Bord de la teinte', group: m, kind: 'range', min: 400, max: 700, step: 1, unit: 'nm', value: edge },
    { id: 'tintWidth', label: 'Douceur du bord', group: m, kind: 'range', min: 5, max: 150, step: 1, unit: 'nm', value: width },
    { id: 'tintFloor', label: 'Plancher de la teinte', group: m, kind: 'range', min: 0, max: 1, step: 0.01, value: floor },
    { id: 'waviness', label: 'Ondulation du film', group: s, kind: 'range', min: 0, max: 1, step: 0.01, unit: '°', value: waviness },
    { id: 'coatAlpha', label: 'Rugosité du vernis', group: s, kind: 'range', min: 0.01, max: 0.5, step: 0.005, unit: 'α', value: coat },
    { id: 'orangePeel', label: 'Peau d’orange', group: s, kind: 'range', min: 0, max: 2, step: 0.05, unit: 'µm', value: peel },
    { id: 'seed', label: 'Variation', group: 'Variation', kind: 'range', min: 1, max: 999, step: 1, value: seed },
  ];
}

const G = 'Réseau';
export const SURFACE_PARAMS: Record<HoloSurface, readonly HoloParam[]> = {
  // Carte de holo.spot : réseau concentrique au pas grossier (aspect de disque compact), vernis glacé.
  prism: [
    { id: 'pitch', label: 'Pas des sillons', group: G, kind: 'range', min: 500, max: 2000, step: 5, unit: 'nm', value: 1765 },
    { id: 'grooveAngle', label: 'Angle des sillons', group: G, kind: 'range', min: 0, max: 180, step: 1, unit: '°', value: 120 },
    { id: 'pattern', label: 'Motif des sillons', group: G, kind: 'select', value: 'concentric',
      options: [['linear', 'Parallèle'], ['concentric', 'Concentrique'], ['radial', 'Radial']] },
    { id: 'depth', label: 'Profondeur des sillons', group: G, kind: 'range', min: 0, max: 200, step: 1, unit: 'nm', value: 50 },
    { id: 'coverage', label: 'Couverture arc-en-ciel', group: G, kind: 'range', min: 0, max: 1, step: 0.01, value: 1 },
    { id: 'fan', label: 'Étalement des couleurs', group: G, kind: 'range', min: 0, max: 20, step: 0.1, unit: '°', value: 7 },
    { id: 'sigTheta', label: 'Tremblement des sillons', group: G, kind: 'range', min: 0, max: 5, step: 0.05, unit: '°', value: 0.3 },
    { id: 'sigPitch', label: 'Tremblement du pas', group: G, kind: 'range', min: 0, max: 3, step: 0.05, unit: '%', value: 0.5 },
    ...finish(1.56, 0.2, 'clear', 505, 35, 0.06, 0, 0.01, 0, 291),
  ],
  shatter: [
    { id: 'size', label: 'Taille des éclats', group: G, kind: 'range', min: 0.5, max: 8, step: 0.1, unit: 'mm', value: 2.5 },
    { id: 'tilt', label: 'Inclinaison des éclats', group: G, kind: 'range', min: 0, max: 6, step: 0.05, unit: '°', value: 1 },
    { id: 'fan', label: 'Étalement des couleurs', group: G, kind: 'range', min: 0, max: 15, step: 0.1, unit: '°', value: 5 },
    { id: 'pitchA', label: 'Pas de la matrice A', group: G, kind: 'range', min: 500, max: 2000, step: 5, unit: 'nm', value: 1150 },
    { id: 'pitchB', label: 'Pas de la matrice B', group: G, kind: 'range', min: 500, max: 2000, step: 5, unit: 'nm', value: 1080 },
    { id: 'pitchC', label: 'Pas de la matrice C', group: G, kind: 'range', min: 500, max: 2000, step: 5, unit: 'nm', value: 870 },
    { id: 'depth', label: 'Profondeur des sillons', group: G, kind: 'range', min: 0, max: 200, step: 1, unit: 'nm', value: 95 },
    { id: 'coverage', label: 'Couverture du réseau', group: G, kind: 'range', min: 0.2, max: 1, step: 0.01, value: 0.7 },
    ...finish(1.5, 0.45, 'longpass', 500, 70, 0.25, 0.3, 0.05, 0.6, 7),
  ],
  nebula: [
    { id: 'size', label: 'Taille des paillettes', group: G, kind: 'range', min: 50, max: 400, step: 5, unit: 'µm', value: 200 },
    { id: 'shape', label: 'Forme des paillettes', group: G, kind: 'select', value: 'hex',
      options: [['hex', 'Hexagone'], ['square', 'Carré'], ['round', 'Rond']] },
    { id: 'tilt', label: 'Inclinaison des paillettes', group: G, kind: 'range', min: 0, max: 20, step: 0.1, unit: '°', value: 4.6 },
    { id: 'coverage', label: 'Couverture', group: G, kind: 'range', min: 0, max: 1, step: 0.01, value: 0.65 },
    { id: 'pitchMin', label: 'Pas minimal', group: G, kind: 'range', min: 400, max: 2000, step: 5, unit: 'nm', value: 665 },
    { id: 'pitchMax', label: 'Pas maximal', group: G, kind: 'range', min: 400, max: 2000, step: 5, unit: 'nm', value: 740 },
    { id: 'depth', label: 'Profondeur des sillons', group: G, kind: 'range', min: 0, max: 200, step: 1, unit: 'nm', value: 100 },
    { id: 'starSize', label: 'Taille des étoiles', group: G, kind: 'range', min: 150, max: 1500, step: 10, unit: 'µm', value: 600 },
    { id: 'starDensity', label: 'Densité des étoiles', group: G, kind: 'range', min: 0, max: 30, step: 0.5, unit: '%', value: 3 },
    { id: 'baseColor', label: 'Couleur du liant', group: G, kind: 'color', value: '#0c0a24' },
    ...finish(1.5, 0.2, 'shortpass', 525, 30, 0.15, 0.3, 0.06, 0.6, 3, false),
  ],
  sparkle: [
    { id: 'size', label: 'Taille des points', group: G, kind: 'range', min: 100, max: 1500, step: 5, unit: 'µm', value: 470 },
    { id: 'coverage', label: 'Couverture', group: G, kind: 'range', min: 0.1, max: 0.8, step: 0.01, value: 0.4 },
    { id: 'tilt', label: 'Inclinaison des points', group: G, kind: 'range', min: 0, max: 5, step: 0.05, unit: '°', value: 0.3 },
    { id: 'orientJitter', label: 'Désordre d’orientation', group: G, kind: 'range', min: 0, max: 15, step: 0.1, unit: '°', value: 2 },
    { id: 'pitch', label: 'Pas des sillons', group: G, kind: 'range', min: 500, max: 2000, step: 5, unit: 'nm', value: 1000 },
    { id: 'grooveAngle', label: 'Angle des sillons', group: G, kind: 'range', min: 0, max: 180, step: 1, unit: '°', value: 120 },
    { id: 'depth', label: 'Profondeur des sillons', group: G, kind: 'range', min: 0, max: 200, step: 1, unit: 'nm', value: 55 },
    { id: 'fan', label: 'Étalement des couleurs', group: G, kind: 'range', min: 0, max: 30, step: 0.1, unit: '°', value: 12 },
    { id: 'pitchJitter', label: 'Tremblement du pas', group: G, kind: 'range', min: 0, max: 5, step: 0.05, unit: '%', value: 1.5 },
    ...finish(1.5, 0.2, 'shortpass', 600, 90, 0.5, 0.3, 0.05, 0.6, 5, false),
  ],
  vortex: [
    { id: 'pitch', label: 'Pas des sillons', group: G, kind: 'range', min: 600, max: 2000, step: 5, unit: 'nm', value: 1250 },
    { id: 'swirl', label: 'Enroulement', group: G, kind: 'range', min: 0, max: 60, step: 0.5, unit: 'mm', value: 15 },
    { id: 'handedness', label: 'Sens', group: G, kind: 'select', value: 'ccw', options: [['ccw', 'Trigonométrique'], ['cw', 'Horaire']] },
    { id: 'centreX', label: 'Centre horizontal', group: G, kind: 'range', min: -1, max: 1, step: 0.01, value: 0 },
    { id: 'centreY', label: 'Centre vertical', group: G, kind: 'range', min: -1, max: 1, step: 0.01, value: 0 },
    { id: 'depth', label: 'Profondeur des sillons', group: G, kind: 'range', min: 0, max: 200, step: 1, unit: 'nm', value: 45 },
    { id: 'fan', label: 'Étalement des couleurs', group: G, kind: 'range', min: 0, max: 10, step: 0.1, unit: '°', value: 1.5 },
    { id: 'bands', label: 'Bandes', group: G, kind: 'range', min: 0, max: 96, step: 1, value: 24 },
    { id: 'contrast', label: 'Contraste des bandes', group: G, kind: 'range', min: 0, max: 1, step: 0.01, value: 0.45 },
    ...finish(1.5, 0.25, 'longpass', 500, 50, 0.3, 0.3, 0.045, 0.6, 9),
  ],
  volume: [
    { id: 'type', label: 'Enregistrement', group: 'Hologramme', kind: 'select', value: 'reflection',
      options: [['reflection', 'Réflexion (parallaxe complète)'], ['rainbow', 'Arc-en-ciel (parallaxe horizontale)']] },
    { id: 'subject', label: 'Sujet', group: 'Hologramme', kind: 'select', value: 'saturn',
      options: [['saturn', 'Saturne'], ['compass', 'Rose des vents']] },
    { id: 'size', label: 'Taille du sujet', group: 'Hologramme', kind: 'range', min: 10, max: 80, step: 1, unit: 'mm', value: 44 },
  ],
};

/** Carte de relief et finition de la carte (holo.spot : bump.* et card.*). */
export const BUMP_PARAMS: readonly HoloParam[] = [
  { id: 'map', label: 'Carte de relief', group: 'Carte de relief', kind: 'select', value: 'scratches', options: [
    ['none', 'Aucune'], ['scratches', 'Rayures'], ['brushed', 'Brossé'], ['hammered', 'Martelé'], ['crinkle', 'Froissé'],
    ['linen', 'Toile'], ['fingerprint', 'Empreinte de doigt'], ['sandblast', 'Sablé']] },
  { id: 'strength', label: 'Intensité du relief', group: 'Carte de relief', kind: 'range', min: 0, max: 3, step: 0.01, value: 0.31 },
  { id: 'tiling', label: 'Répétition', group: 'Carte de relief', kind: 'range', min: 1, max: 12, step: 0.1, value: 2.5 },
  { id: 'layer', label: 'Couche', group: 'Carte de relief', kind: 'select', value: 'foil',
    options: [['foil', 'Feuille gaufrée (courbe les reflets et l’arc-en-ciel)'], ['varnish', 'Vernis seul']] },
  { id: 'invert', label: 'Inverser le relief', group: 'Carte de relief', kind: 'toggle', value: true },
];

export const CARD_PARAMS: readonly HoloParam[] = [
  { id: 'border', label: 'Bordure', group: 'Finition et usure', kind: 'select', value: 'foil', options: [['foil', 'Feuille jusqu’au bord'], ['ink', 'Cadre imprimé']] },
  { id: 'borderColor', label: 'Couleur du cadre', group: 'Finition et usure', kind: 'color', value: '#ece9e2' },
  { id: 'backColor', label: 'Couleur du verso', group: 'Finition et usure', kind: 'color', value: '#22304a' },
  { id: 'edgeSilver', label: 'Tranche argentée', group: 'Finition et usure', kind: 'toggle', value: false },
  { id: 'wear', label: 'Usure', group: 'Finition et usure', kind: 'range', min: 0, max: 1, step: 0.01, value: 0 },
  { id: 'emboss', label: 'Gaufrage du vernis', group: 'Finition et usure', kind: 'select', value: 'lines',
    options: [['none', 'Aucun'], ['lines', 'Lignes'], ['crosshatch', 'Croisillons']] },
  { id: 'embossPitch', label: 'Pas du gaufrage', group: 'Finition et usure', kind: 'range', min: 0.15, max: 2, step: 0.01, unit: 'mm', value: 0.26 },
  { id: 'embossHeight', label: 'Hauteur du gaufrage', group: 'Finition et usure', kind: 'range', min: 0, max: 15, step: 0.1, unit: 'µm', value: 0.5 },
  { id: 'embossLayer', label: 'Couche gaufrée', group: 'Finition et usure', kind: 'select', value: 'varnish', options: [['varnish', 'Vernis'], ['foil', 'Feuille']] },
  { id: 'bow', label: 'Cambrure', group: 'Forme', kind: 'range', min: 0, max: 2, step: 0.05, unit: 'mm', value: 1.6 },
  { id: 'bowAxis', label: 'Axe de la cambrure', group: 'Forme', kind: 'select', value: 'across', options: [['across', 'En largeur'], ['along', 'En hauteur']] },
  { id: 'corner', label: 'Rayon des coins', group: 'Forme', kind: 'range', min: 2.5, max: 3.2, step: 0.05, unit: 'mm', value: 3.2 },
  { id: 'thickness', label: 'Épaisseur', group: 'Forme', kind: 'range', min: 0.28, max: 0.33, step: 0.005, unit: 'mm', value: 0.33 },
];

/** Réglages de holo.spot non repris (le moteur de feuille du Studio n'a pas l'élément optique correspondant). */
export const NOT_PORTED = {
  shatter: ['jitter', 'chords', 'orientK', 'chirp', 'ridgeH', 'ridgeW', 'creaseShare'],
  nebula: ['layers', 'curv'],
  sparkle: ['irregularity', 'dome', 'speck*', 'matte', 'sand*', 'haze*'],
  volume: ['depth', 'yaw', 'pitch', 'recLight', 'speckle', 'backdrop*', 'pattern*', 'colour', 'bandwidth', 'reference', 'selectivity',
    'slit', 'efficiency', 'recording', 'views', 'viewBlend', 'viewZone', 'coat'],
  emboss: ['toute la famille : la dorure gaufrée existe déjà dans « Objets et finitions »'],
} as const;

export type HoloValues = Record<string, number | string | boolean>;
export const defaults = (list: readonly HoloParam[]): HoloValues => Object.fromEntries(list.map(p => [p.id, p.value]));
