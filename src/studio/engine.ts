// Panneau « Moteur » de la page Studio : les réglages du rendu (verre, liquide, diffusion, surface, lumière, décor, image),
// sur le mini-framework du banc (src/lab/ui.ts). Chaque contrôle lit sa valeur sur la scène (matériaux, uniforms,
// pipeline) : ouvrir le panneau ne change rien à l'image. Presque tout est en uniforms ; seuls les étages d'image, le
// tone mapping et les échantillons du verre recompilent (la page rend en direct pendant la compilation).
import { ACESFilmicToneMapping, AgXToneMapping, NeutralToneMapping, type Color, type Vector3, type WebGPURenderer } from 'three/webgpu';
import { Panel } from '../lab/ui.js';
import { GLASS_SAMPLE_VARIANTS, type GlassSamples } from '../glass/index.js';
import type { ImageFlags } from '../render/pipeline.js';
import type { BottleScene } from './assemble.js';
import { GOBOS, type ShaftSettings } from './shafts.js';
import { parallaxEnvActive, parallaxEnvCompiled, setParallaxEnv } from '../render/parallaxEnv.js';
import { photoelastic, photoelasticCompiled, photoelasticOn, setPhotoelastic } from '../render/photoelastic.js';
import { polarizerAxis } from '../render/polarizer.js';
import { glassOptics } from '../glass/glassOptics.js';

export interface EngineContext {
  bs: BottleScene;
  renderer: WebGPURenderer;
  /** Réflexions d'écran possibles (faux sous ?nossr : le compilateur refuse leur shader). */
  ssr: boolean;
  /** Appelé après chaque réglage (la page suspend la chorégraphie). */
  onChange(): void;
  /** Niveau du liquide demandé pendant une manipulation : vrai si elle le prend comme volume de départ. */
  setFill?(height: number): boolean;
}

export interface EnginePanel {
  readonly panel: Panel;
  /** Relit toutes les valeurs (après un réglage fait ailleurs, par exemple l'ambiance du tiroir). */
  refresh(): void;
}

const hex = (c: Color): string => '#' + c.getHexString();
const f2 = (v: number): string => v.toFixed(2);
const f3 = (v: number): string => v.toFixed(3);
const deg = (v: number): string => `${v.toFixed(v < 10 ? 2 : 0)}°`;
const cm = (v: number): string => `${(v * 100).toFixed(1)} cm`;
const pct = (v: number): string => `${Math.round(v * 100)} %`;

type Tone = 'agx' | 'aces' | 'neutral';
const TONES = { agx: AgXToneMapping, aces: ACESFilmicToneMapping, neutral: NeutralToneMapping } as const;

export function mountEnginePanel(root: HTMLElement, ctx: EngineContext): EnginePanel {
  const { bs, renderer } = ctx;
  const g = bs.glass, U = g.glass, M = U.medium, SC = U.scatter, W = bs.wet.params, img = bs.image;
  const panel = new Panel(root);

  /** Réglage optique ou de lumière : caustiques et ombres à recalculer. */
  const relight = (): void => { bs.scheduler.invalidate(); ctx.onChange(); };
  /** Réglage de la surface mouillée : ses uniforms sont écrits par `update`, qui ne tourne plus quand la carte est au repos. */
  const rewet = (): void => { if (bs.wet.idle) bs.wet.update(0); ctx.onChange(); };
  const num = (u: { value: unknown }) => (): number => u.value as number;
  const setNum = (u: { value: unknown }, after = ctx.onChange) => (v: number): void => { u.value = v; after(); };
  const vec = (u: { value: unknown }) => (): number => (u.value as Vector3).x;
  const setVec = (u: { value: unknown }) => (v: number): void => { (u.value as Vector3).set(v, v, v); ctx.onChange(); };
  const col = (u: { value: unknown }) => (): string => hex(u.value as Color);
  const setCol = (u: { value: unknown }, after = ctx.onChange) => (v: string): void => { (u.value as Color).set(v); after(); };

  // ------------------------------------------------------------------ verre
  const glassSec = panel.section('Verre', 'verre custom : réfraction de la capture, passe des faces arrière');
  panel.slider(glassSec, 'Indice de réfraction', 1, 2.333, 0.001, () => g.ior, (v) => { g.setIOR(v); relight(); }, f3);
  panel.slider(glassSec, 'Dispersion', 0, 10, 0.01, num(U.dispersion), setNum(U.dispersion, relight),
    f2, () => (U.dispersion.value as number) > 0 ? `nombre d’Abbe ≈ ${(20 / (U.dispersion.value as number)).toFixed(1)}` : 'sans dispersion');
  panel.slider(glassSec, 'Épaisseur', 0, 4, 0.01, num(U.thickness), setNum(U.thickness), f2);
  panel.slider(glassSec, 'Rugosité', 0, 0.5, 0.005, () => g.roughness, (v) => { g.roughness = v; ctx.onChange(); }, f3);
  panel.slider(glassSec, 'Reflets (environnement)', 0, 3, 0.01, () => g.envMapIntensity, (v) => { g.envMapIntensity = v; ctx.onChange(); }, (v) => `×${f2(v)}`);
  panel.color(glassSec, 'Teinte du verre', () => hex(g.color), (v) => { g.color.set(v); ctx.onChange(); });
  panel.color(glassSec, 'Couleur d’atténuation', col(U.attenuationColor), setCol(U.attenuationColor));
  panel.slider(glassSec, 'Distance d’atténuation', 0.05, 10, 0.01, num(U.attenuationDistance), setNum(U.attenuationDistance), (v) => `${f2(v)} m`);
  // Optique du verre plein (glassOptics.ts) : seconde réfraction par la face arrière, réflexion totale, rayon suivi dans le
  // décor ; dispersion par longueurs d'onde tirées à chaque image (CIE 1931) au lieu de trois couleurs fixes.
  panel.toggle(glassSec, 'Sortie exacte du rayon', () => (glassOptics.exit.value as number) > 0.5, (v) => { glassOptics.exit.value = v ? 1 : 0; ctx.onChange(); });
  panel.toggle(glassSec, 'Dispersion spectrale', () => (glassOptics.spectral.value as number) > 0.5, (v) => { glassOptics.spectral.value = v ? 1 : 0; ctx.onChange(); });
  panel.segmented(glassSec, 'Échantillons de réfraction', GLASS_SAMPLE_VARIANTS.map((n) => ({ value: n, label: String(n) })),
    () => g.samples, (v) => { g.samples = v as GlassSamples; ctx.onChange(); });
  const grp = bs.group;
  panel.toggle(glassSec, 'Passe des faces arrière', () => grp.options.backside, (v) => { bs.manager.setGroupOptions(grp, { backside: v }); ctx.onChange(); });
  panel.slider(glassSec, 'Épaisseur arrière', 0, 3, 0.01, () => grp.options.backsideThickness,
    (v) => { bs.manager.setGroupOptions(grp, { backsideThickness: v }); ctx.onChange(); }, f2);
  panel.slider(glassSec, 'Résolution de la capture', 0.25, 1, 0.05, () => grp.options.backdropResolutionScale,
    (v) => { bs.manager.setGroupOptions(grp, { backdropResolutionScale: v }); ctx.onChange(); }, (v) => `×${f2(v)}`);

  // ------------------------------------------------------------------ liquide et mousse
  const medSec = panel.section('Liquide et mousse', 'milieu composite : liquide sous la ligne de remplissage, mousse, air dans le goulot');
  const base = bs.stage.socleTop;
  panel.slider(medSec, 'Niveau du liquide', 0.05, 0.95, 0.005, () => (M.fillHeight.value as number) - base,
    (v) => { if (!ctx.setFill?.(base + v)) M.fillHeight.value = base + v; bs.bubbles.setFillHeight(v); ctx.onChange(); }, (v) => `${f2(v)} m`);
  panel.color(medSec, 'Couleur du liquide', col(M.liquidColor), setCol(M.liquidColor));
  panel.slider(medSec, 'Distance d’absorption', 0.02, 2, 0.01, num(M.liquidDistance), setNum(M.liquidDistance), (v) => `${f2(v)} m`,
    () => 'courte : couleur dense ; longue : liquide clair');
  panel.color(medSec, 'Couleur de la mousse', col(M.foamColor), setCol(M.foamColor));
  panel.slider(medSec, 'Densité de la mousse', 0, 30, 0.1, num(M.foamDensity), setNum(M.foamDensity), (v) => `${v.toFixed(1)} /m`);
  panel.slider(medSec, 'Épaisseur de la mousse', 0, 0.1, 0.001, num(M.foamThickness), setNum(M.foamThickness), cm);
  panel.slider(medSec, 'Lueur de la mousse', 0, 1, 0.01, num(M.foamAmbient), setNum(M.foamAmbient), f2);
  panel.slider(medSec, 'Mousse vue de dessus', 0, 1, 0.01, num(M.foamTopAmount), setNum(M.foamTopAmount), pct);
  panel.color(medSec, 'Couleur de l’air (goulot)', col(M.airColor), setCol(M.airColor));

  // ------------------------------------------------------------------ diffusion
  const scatSec = panel.section('Diffusion dans le liquide', 'la lumière du rétroéclairage entre par la base et diffuse ; la mousse s’allume');
  panel.slider(scatSec, 'Diffusion du liquide (σs)', 0, 4, 0.01, vec(SC.liquid), setVec(SC.liquid), (v) => `${f2(v)} /m`);
  panel.slider(scatSec, 'Diffusion de la mousse (σs)', 0, 4000, 10, vec(SC.foam), setVec(SC.foam), (v) => `${v.toFixed(0)} /m`);
  panel.slider(scatSec, 'Phase g (vers l’avant)', 0, 0.9, 0.01, num(SC.g), setNum(SC.g), f2);

  // ------------------------------------------------------------------ surface mouillée
  const wetSec = panel.section('Buée et gouttes', 'simulation de la surface ; le givre se règle dans la bande du bas (interrupteur et curseur)');
  const wetSlider = (label: string, k: keyof typeof W, min: number, max: number, step: number, fmt = f2): void => {
    panel.slider(wetSec, label, min, max, step, () => W[k], (v) => { W[k] = v; rewet(); }, fmt);
  };
  wetSlider('Condensation', 'condensation', 0.05, 3, 0.05, (v) => `${f2(v)} /s`);
  wetSlider('Évaporation', 'evaporation', 0, 1, 0.01, (v) => `${f2(v)} /s`);
  wetSlider('Gouttes de condensation', 'nucleation', 0, 20, 0.1, (v) => v.toFixed(1));
  wetSlider('Pluie', 'rain', 0, 200, 1, (v) => `${v.toFixed(0)} /s·m²`);
  wetSlider('Taille des gouttes', 'scale', 0.5, 6, 0.05, (v) => `×${f2(v)}`);
  wetSlider('Effet loupe des gouttes', 'lensDepth', 0, 1, 0.01);
  wetSlider('Reflet des gouttes', 'glint', 0, 4, 0.05, (v) => `×${f2(v)}`);
  wetSlider('Opacité de la buée', 'fogOpacity', 0, 1, 0.01);
  wetSlider('Rugosité de la buée', 'fogRoughness', 0, 1, 0.01);
  wetSlider('Rugosité des reflets de la buée', 'fogSheen', -0.01, 1, 0.01, (v) => (v < 0 ? 'celle de la buée' : f2(v)));
  wetSlider('Givre fin (grain)', 'grain', 0, 1, 0.01, pct);
  wetSlider('Cellule du givre fin', 'grainCell', 0.001, 0.012, 0.0005, (v) => `${(v * 1000).toFixed(1)} mm`);

  // ------------------------------------------------------------------ débouchage
  // Lus au prochain débouchage (bouton « Déboucher ») ; la pression suit le curseur CO₂.
  const F = bs.foam.params;
  const foamSec = panel.section('Débouchage', 'jet de mousse, film sur le verre, flaque ; pression : curseur CO₂ ; pris au prochain débouchage');
  const foamSlider = (label: string, k: 'shake' | 'corkSpeed' | 'hold' | 'size' | 'tilt', min: number, max: number, step: number, fmt: (v: number) => string): void => {
    panel.slider(foamSec, label, min, max, step, () => F[k], (v) => { F[k] = v; ctx.onChange(); }, fmt);
  };
  foamSlider('Secousse', 'shake', 0, 1, 0.01, pct);
  foamSlider('Vitesse du bouchon', 'corkSpeed', 0, 14, 0.1, (v) => `${v.toFixed(1)} m/s`);
  foamSlider('Tenue de la mousse', 'hold', 1, 20, 0.1, (v) => `${v.toFixed(1)} s`);
  foamSlider('Taille des paquets', 'size', 0.5, 2, 0.01, (v) => `×${f2(v)}`);
  foamSlider('Inclinaison du jet', 'tilt', 0, 45, 0.5, (v) => `${v.toFixed(1)}°`);
  panel.color(foamSec, 'Couleur de la mousse', () => hex(bs.foam.color), (v) => { bs.foam.color.set(v); ctx.onChange(); });

  // ------------------------------------------------------------------ lumière, ombres, caustiques
  const lightSec = panel.section('Lumière et caustiques', 'intensité, direction, teinte et ambiances : bouton « Lumière », en haut à droite');
  panel.slider(lightSec, 'Élévation du soleil', 2, 89, 1, () => bs.getLight().elevation, (v) => { bs.setLight({ elevation: v }); relight(); }, deg);
  panel.slider(lightSec, 'Douceur de l’ombre', 0, 3, 0.01, num(bs.pcss.halfAngle), setNum(bs.pcss.halfAngle), deg, () => 'demi-angle apparent du soleil');
  panel.toggle(lightSec, 'Ombres des boîtes à lumière', () => bs.rectShadows.enabled, (v) => { bs.rectShadows.enabled = v; ctx.onChange(); });
  const C = bs.caustics;
  panel.toggle(lightSec, 'Caustiques', () => C.enabled, (v) => { C.enabled = v; relight(); });
  panel.toggle(lightSec, 'Dispersion des caustiques', () => C.options.dispersion, (v) => { C.options.dispersion = v; relight(); });
  panel.toggle(lightSec, 'Spectre continu des caustiques', () => C.options.spectrum, (v) => { C.options.spectrum = v; relight(); });
  panel.slider(lightSec, 'Étalement spectral des caustiques', 0, 40, 0.5, () => C.options.dispersionScale, (v) => { C.options.dispersionScale = v; relight(); }, (v) => `×${v.toFixed(1)}`);
  panel.slider(lightSec, 'Flou des caustiques', 0, 1.5, 0.01, () => C.options.softness, (v) => { C.options.softness = v; relight(); }, deg);
  panel.toggle(lightSec, 'Accumulation des caustiques', () => C.options.accumulate, (v) => { C.options.accumulate = v; relight(); });

  // ------------------------------------------------------------------ rayons de lumière
  const shaftSec = panel.section('Rayons de lumière', 'diffusion du soleil dans l’air (carte d’ombre), poussière en suspension, cache découpant les faisceaux');
  const sh = img.shafts, SH = bs.shafts;
  const shaftsOn = (): boolean => img.currentFlags?.godrays ?? false;
  const offHint = (): string => (shaftsOn() ? '' : 'activer les rayons pour voir cet effet');
  panel.toggle(shaftSec, 'Rayons de lumière', shaftsOn, (v) => {
    const f = img.currentFlags;
    if (!f) return;
    img.configure({ ...f, godrays: v });
    bs.shafts.setEnabled(v);
    img.prepare().then(() => panel.refreshAll(), (e: unknown) => console.warn('Moteur : graphe d’image non compilé', e));
    ctx.onChange();
  });
  if (sh) {
    panel.slider(shaftSec, 'Densité de l’air', 0, 0.3, 0.002, num(sh.density), setNum(sh.density), (v) => `${f3(v)} /u`,
      () => 'σs : part de la lumière diffusée par unité de longueur');
    panel.slider(shaftSec, 'Intensité des rayons', 0, 4, 0.01, num(sh.intensity), setNum(sh.intensity), (v) => `×${f2(v)}`);
    panel.slider(shaftSec, 'Diffusion vers l’avant', 0, 0.9, 0.01, num(sh.anisotropy), setNum(sh.anisotropy), f2,
      () => 'g de Henyey-Greenstein : plus fort, rayons plus vifs en contre-jour');
    panel.segmented(shaftSec, 'Échantillons', [16, 28, 48].map((n) => ({ value: n, label: String(n) })), num(sh.steps), setNum(sh.steps));
  }
  const shaftSet = <K extends keyof ShaftSettings>(k: K) => (v: ShaftSettings[K]): void => { SH.set({ [k]: v } as Partial<ShaftSettings>); ctx.onChange(); };
  panel.segmented(shaftSec, 'Cache du soleil', GOBOS.map((o) => ({ value: o.id, label: o.label })), () => SH.get().gobo, shaftSet('gobo'));
  panel.slider(shaftSec, 'Poussière', 0, 1, 0.01, () => SH.get().dust, shaftSet('dust'), pct, offHint);
  panel.slider(shaftSec, 'Taille des grains', 0.3, 3, 0.01, () => SH.get().dustSize, shaftSet('dustSize'), (v) => `×${f2(v)}`);
  panel.slider(shaftSec, 'Éclat des grains', 0, 4, 0.01, () => SH.get().dustBrightness, shaftSet('dustBrightness'), (v) => `×${f2(v)}`);
  panel.slider(shaftSec, 'Dérive de la poussière', 0, 3, 0.01, () => SH.get().dustSpeed, shaftSet('dustSpeed'), (v) => `×${f2(v)}`);

  // ------------------------------------------------------------------ décor et étiquette
  const setSec = panel.section('Décor et étiquette', 'cyclorama, flaque, encre imprimée sur le verre');
  const stage = bs.stage;
  panel.color(setSec, 'Couleur du fond', () => hex(stage.materials.cyclorama.color), (v) => { stage.setBackground(v); ctx.onChange(); });
  panel.toggle(setSec, 'Reflets à parallaxe corrigée', parallaxEnvActive, (v) => { setParallaxEnv(v); ctx.onChange(); },
    () => !parallaxEnvCompiled);
  panel.slider(setSec, 'Flaque', 0, 12, 0.1, () => stage.puddle.volume, (v) => { stage.puddle.setVolume(v); ctx.onChange(); }, (v) => v.toFixed(1));
  const D = g.decalU;
  panel.toggle(setSec, 'Étiquette', () => (D.enabled.value as number) > 0.5, (v) => { D.enabled.value = v ? 1 : 0; ctx.onChange(); });
  panel.slider(setSec, 'Relief de l’encre', 0, 0.3, 0.005, num(D.reliefMM), setNum(D.reliefMM), (v) => `${f3(v)} mm`);

  // ------------------------------------------------------------------ image
  const imgSec = panel.section('Image', 'scène en MRT → réflexions d’écran → TRAA → flou de mouvement → profondeur de champ → bloom → tone mapping');
  panel.readout(imgSec, 'Pipeline', () => (img.ready ? 'actif' : 'compilation…'));
  /** Étage du pipeline : reconstruit le graphe, puis le compile (rendu direct en attendant). */
  const stageToggle = (label: string, k: keyof ImageFlags, needsSSR = false): void => {
    panel.toggle(imgSec, label, () => img.currentFlags?.[k] ?? false, (v) => {
      const f = img.currentFlags;
      if (!f) return;
      img.configure({ ...f, [k]: v });
      img.prepare().then(() => panel.refreshAll(), (e: unknown) => console.warn('Moteur : graphe d’image non compilé', e));
      ctx.onChange();
    }, needsSSR ? () => !ctx.ssr : undefined);
  };
  stageToggle('Anticrénelage temporel (TRAA)', 'traa');
  stageToggle('Occlusion ambiante (XeGTAO)', 'ao');
  stageToggle('Réflexions d’écran', 'ssr', true);
  stageToggle('Lumière indirecte (SSGI)', 'gi');
  // Lumière indirecte SDF (src/gi/sdfGI.ts) : étage expérimental, désactivé par défaut et hors des préréglages de qualité ;
  // ?sdfgi=1 l'active au chargement. L'objet posé (bs.root) a sa propre SDF, suivie par sa matrice (plateau, manipulation).
  img.sdfgiDynamicRoots = [bs.root];
  const sdfSet = { intensity: 1, ao: 0, rect: true };
  const applySdf = (): void => { const s = img.sdfgi; if (s) { s.intensity.value = sdfSet.intensity; s.aoStrength.value = sdfSet.ao; s.includeRectLights = sdfSet.rect; } };
  const setSdfGI = (v: boolean, notify = true): void => {
    img.setSdfGI(v);
    applySdf();
    img.prepare().then(() => panel.refreshAll(), (e: unknown) => console.warn('Moteur : graphe d’image non compilé', e));
    if (notify) ctx.onChange();
  };
  panel.toggle(imgSec, 'Lumière indirecte SDF (expérimental)', () => img.sdfgiActive, (v) => setSdfGI(v));
  const sdfStatus = panel.readout(imgSec, 'Sondes SDF', () => {
    const s = img.sdfgi?.stats;
    if (!img.sdfgiActive || !s) return 'inactif';
    if (s.state === 'erreur') return `erreur : ${s.error}`;
    if (s.state === 'cuisson' || !s.bakes) return 'cuisson…';
    return `${s.state} · ${s.frames} fr · cuisson ${(s.bakeMs / 1000).toFixed(2)} s · ${s.dims.join('×')} · ${s.memoryMB.toFixed(0)} Mo`;
  });
  panel.slider(imgSec, 'Intensité de la lumière SDF', 0, 3, 0.01, () => sdfSet.intensity, (v) => { sdfSet.intensity = v; applySdf(); ctx.onChange(); }, (v) => `×${f2(v)}`);
  panel.slider(imgSec, 'Occlusion SDF (ambiant)', 0, 1, 0.01, () => sdfSet.ao, (v) => { sdfSet.ao = v; applySdf(); ctx.onChange(); }, pct,
    () => 'sondes de 10 cm : occlusion d’échelle moyenne, le contact reste à XeGTAO');
  panel.toggle(imgSec, 'Boîtes à lumière dans les rebonds (SDF)', () => sdfSet.rect, (v) => { sdfSet.rect = v; applySdf(); ctx.onChange(); });
  panel.button(imgSec, 'Recalculer la SDF', () => { img.sdfgi?.rebake(); ctx.onChange(); }, () => !img.sdfgiActive);
  // Statut de la cuisson et de la convergence : relu tant que le panneau est ouvert.
  setInterval(() => { if (root.offsetParent !== null && img.sdfgiActive) sdfStatus.refresh(); }, 500);
  if (typeof location !== 'undefined' && new URLSearchParams(location.search).get('sdfgi') === '1') setSdfGI(true, false);
  stageToggle('Ombres de contact', 'contactShadows');
  stageToggle('Reflet de la bouteille sur le socle', 'coatSSR', true);
  stageToggle('Profondeur de champ', 'dof');
  stageToggle('Flou de mouvement', 'motionBlur');
  stageToggle('Aberration chromatique', 'chroma');
  stageToggle('Bloom', 'bloom');
  stageToggle('Poussières sur l’objectif', 'lensDirt');
  stageToggle('Peinture', 'painterly');
  panel.slider(imgSec, 'Intensité de la peinture', 0, 1, 0.01, num(img.painterlyIntensity), setNum(img.painterlyIntensity), pct);
  panel.slider(imgSec, 'Intensité des poussières', 0, 8, 0.05, num(img.lensDirtIntensity), setNum(img.lensDirtIntensity), f2,
    () => img.currentFlags?.bloom ? 'révélées par les zones lumineuses' : 'activer le bloom pour voir cet effet');
  panel.slider(imgSec, 'Ouverture (flou)', 0, 12, 0.05, num(img.dofAperture), setNum(img.dofAperture), (v) => `×${f2(v)}`, () => 'mise au point : la cible de la caméra');
  panel.slider(imgSec, 'Transition du flou', 0.05, 3, 0.01, num(img.dofFocalLength), setNum(img.dofFocalLength), (v) => `${f2(v)} m`);
  panel.slider(imgSec, 'Intensité du bloom', 0, 2, 0.01, num(img.bloomStrength), setNum(img.bloomStrength), f2);
  panel.slider(imgSec, 'Seuil du bloom', 0, 4, 0.01, num(img.bloomThreshold), setNum(img.bloomThreshold), f2);
  panel.slider(imgSec, 'Poids du reflet du socle', 0, 0.6, 0.01, num(img.coatReflect), setNum(img.coatReflect), f2);
  panel.slider(imgSec, 'Exposition', 0.25, 3, 0.01, () => renderer.toneMappingExposure, (v) => { renderer.toneMappingExposure = v; ctx.onChange(); }, (v) => `×${f2(v)}`);
  const tone = (): Tone => (renderer.toneMapping === AgXToneMapping ? 'agx' : renderer.toneMapping === NeutralToneMapping ? 'neutral' : 'aces');
  panel.segmented(imgSec, 'Tone mapping', [{ value: 'aces', label: 'ACES' }, { value: 'agx', label: 'AgX' }, { value: 'neutral', label: 'Neutral' }] as const,
    tone, (v) => { renderer.toneMapping = TONES[v]; img.pipeline.needsUpdate = true; ctx.onChange(); });

  panel.refreshAll();
  return { panel, refresh: () => panel.refreshAll() };
}

/**
 * Réglages fins de l'objectif simulé (lens.ts) : relevés et gains, montés dans le tiroir « Caméra » et montrés seulement
 * en mode appareil photo (le panneau Graphismes ne les porte pas).
 */
export function mountLensPanel(root: HTMLElement, ctx: Pick<EngineContext, 'bs' | 'onChange'>): EnginePanel {
  const img = ctx.bs.image, L = img.lens;
  const panel = new Panel(root);
  const lensSec = panel.section('Réglages de l’objectif', 'calibrations Lensfun (CC BY-SA 3.0)');
  panel.readout(lensSec, 'Objectif', () => (img.currentFlags?.lens ? `${L.profile.label}, f/${L.fNumber.toFixed(1)}` : 'aucun (caméra virtuelle)'));
  panel.readout(lensSec, 'Champ (h × v)', () => `${L.readout.hfov.toFixed(1)}° × ${L.readout.vfov.toFixed(1)}°`);
  panel.readout(lensSec, 'Mise au point', () => `${L.readout.focusM.toFixed(2)} m, recul ×${L.readout.dolly.toFixed(2)}`);
  panel.readout(lensSec, 'Flou à l’infini', () => `${L.readout.farBlurPx.toFixed(1)} px (borné à ${L.readout.maxBlurPx.toFixed(1)})`);
  panel.slider(lensSec, 'Taille réelle de la bouteille', 0.1, 1, 0.01, () => L.metersPerUnit, (v) => { L.metersPerUnit = v; ctx.onChange(); },
    (v) => `${Math.round(v * 100)} cm`, () => 'échelle de la scène pour la profondeur de champ');
  panel.slider(lensSec, 'Distorsion', 0, 4, 0.05, () => L.distortionGain, (v) => { L.distortionGain = v; ctx.onChange(); }, (v) => `×${f2(v)}`);
  panel.slider(lensSec, 'Vignetage', 0, 2, 0.05, () => L.vignettingGain, (v) => { L.vignettingGain = v; ctx.onChange(); }, (v) => `×${f2(v)}`);
  panel.slider(lensSec, 'Aberration chromatique latérale', 0, 40, 0.5, () => L.tcaGain, (v) => { L.tcaGain = v; ctx.onChange(); },
    (v) => `×${v.toFixed(1)}`, () => 'mesurée : moins d’un pixel au coin');
  panel.slider(lensSec, 'Flou maximal', 0.01, 0.08, 0.005, () => L.maxBlur, (v) => { L.maxBlur = v; ctx.onChange(); },
    (v) => `${(v * 100).toFixed(1)} % de la hauteur`, () => 'borne le coût du bokeh (96 échantillons)');
  panel.toggle(lensSec, 'Bokeh avant / arrière séparés', () => img.bokehSplit, (v) => {
    img.setBokehSplit(v);
    img.prepare().then(() => panel.refreshAll(), (e: unknown) => console.warn('Objectif : graphe d’image non compilé', e));
    ctx.onChange();
  });

  // Photoélasticité (photoelastic.ts) : le filtre polarisant sert d'analyseur, croisé avec un rétroéclairage polarisé.
  const PE = photoelastic;
  const peSec = panel.section('Contraintes (photoélasticité)', 'franges isochromatiques du verre entre polariseur et analyseur croisés');
  const peHint = (): string => ((polarizerAxis.strength.value as number) > 0 ? '' : 'activer le filtre polarisant');
  panel.toggle(peSec, 'Contraintes (photoélasticité)', photoelasticOn, (v) => { setPhotoelastic(v); ctx.onChange(); }, () => !photoelasticCompiled);
  panel.readout(peSec, 'Filtre', () => peHint() || 'analyseur : filtre polarisant de l’objectif');
  panel.segmented(peSec, 'Polariscope', [{ value: 0, label: 'Circulaire' }, { value: 1, label: 'Plan' }] as const,
    () => ((PE.plane.value as number) > 0.5 ? 1 : 0), (v) => { PE.plane.value = v; ctx.onChange(); });
  panel.slider(peSec, 'Retard de référence', 100, 2000, 10, () => PE.retardNm.value as number, (v) => { PE.retardNm.value = v; ctx.onChange(); },
    (v) => `${Math.round(v)} nm`, () => 'contrainte 1 à l’épaisseur nominale ; 550 nm : rouge du premier ordre');

  panel.refreshAll();
  return { panel, refresh: () => panel.refreshAll() };
}
