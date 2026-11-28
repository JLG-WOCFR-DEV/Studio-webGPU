// Classe de GPU au démarrage, pour choisir le préréglage de départ sans attendre que la résolution dynamique descende :
// « modeste » (mobile, GPU intégré, adaptateur logiciel) part en Équilibré avec la résolution automatique.
// Indices seulement (l'adaptateur ne dit pas sa puissance) : la page vérifie ensuite la cadence réelle (main.ts).

export type GpuTier = 'modeste' | 'standard';

/** Forme minimale de GPUAdapterInfo (types WebGPU absents du projet). */
export interface AdapterInfoLike { vendor?: string; architecture?: string; description?: string; isFallbackAdapter?: boolean }

export function detectGpuTier(info: AdapterInfoLike | undefined, nav: Navigator = navigator): { tier: GpuTier; reason: string } {
  // Navigateur piloté (tests, captures) : toujours le préréglage d'origine, pour des résultats reproductibles.
  if (nav.webdriver) return { tier: 'standard', reason: 'navigateur automatisé' };
  if (info?.isFallbackAdapter) return { tier: 'modeste', reason: 'adaptateur logiciel' };
  const ua = nav.userAgent;
  const mobile = (nav as Navigator & { userAgentData?: { mobile?: boolean } }).userAgentData?.mobile
    || /Android|iPhone|iPad|iPod/i.test(ua) || (/Macintosh/.test(ua) && nav.maxTouchPoints > 1);
  if (mobile) return { tier: 'modeste', reason: 'appareil mobile' };
  const vendor = (info?.vendor ?? '').toLowerCase(), arch = (info?.architecture ?? '').toLowerCase();
  if (['qualcomm', 'arm', 'imagination', 'samsung', 'mediatek'].includes(vendor)) return { tier: 'modeste', reason: `GPU ${vendor}` };
  // Intel : les cartes Arc (Xe-HPG, Alchemist, Battlemage) sont dédiées ; le reste est intégré au processeur.
  if (vendor === 'intel' && !/xe-hpg|xe-hpc|alchemist|battlemage|xe2-hpg/.test(arch)) return { tier: 'modeste', reason: 'GPU Intel intégré' };
  return { tier: 'standard', reason: [vendor, arch].filter(Boolean).join(' ') || 'GPU inconnu' };
}
