// Mutracer 0.4 sépare la conversion des scènes three du moteur : les deux entrées, chargées à la demande, en un seul objet.
export type MT = typeof import('@meimu/mutracer') & typeof import('@meimu/mutracer/three');

export async function loadMutracer(): Promise<MT> {
  const [engine, three] = await Promise.all([import('@meimu/mutracer'), import('@meimu/mutracer/three')]);
  return { ...engine, ...three };
}
