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
  const vendor = (info?.vendor ?? '').toLowerCase(), arch = (info?.architecture ?? '').toLowerCase(), desc = (info?.description ?? '').toLowerCase();
  if (['qualcomm', 'arm', 'imagination', 'samsung', 'mediatek'].includes(vendor)) return { tier: 'modeste', reason: `GPU ${vendor}` };
  // Intel : les cartes Arc (Xe-HPG, Alchemist, Battlemage) sont dédiées ; le reste (UHD, Iris, HD Graphics) est intégré.
  if ((vendor === 'intel' && !/xe-hpg|xe-hpc|alchemist|battlemage|xe2-hpg/.test(arch))
    || /\b(?:uhd|iris(?:\s+(?:xe|plus|pro))?|hd\s+graphics)\b/.test(desc)) {
    return { tier: 'modeste', reason: 'GPU Intel intégré' };
  }
  // AMD : GPU intégrés (Vega, Radeon Graphics sans RX/Pro, séries 680M/780M/890M, RDNA intégré / APU).
  const amdText = `${arch} ${desc}`;
  if ((vendor === 'amd' || /\bradeon\b/.test(desc))
    && /\bradeon(?:\(tm\))?\s+(?:graphics|vega\b|[678]\d0m\b|r[2-7]\b)|\bvega(?:\s*(?:[3-9]|1[01]))?\b|\b(?:610m|660m|680m|740m|760m|780m|880m|890m)\b|\b(?:rdna.*integrat\w*|integrat\w*.*rdna|apu)\b/.test(amdText)) {
    return { tier: 'modeste', reason: 'GPU AMD intégré' };
  }
  // Anciens GPU dédiés ou mobiles d'entrée/milieu de gamme (GTX 1050/1060/1070, séries 600-900, GT, MX).
  if (/\b(?:gtx\s*(?:10[567]0|[6-9]\d{2}m?)|gt\s*\d{3,4}m?|mx\s*\d{3})\b/.test(desc)) {
    return { tier: 'modeste', reason: 'GPU modeste' };
  }
  return { tier: 'standard', reason: [vendor, arch].filter(Boolean).join(' ') || 'GPU inconnu' };
}
