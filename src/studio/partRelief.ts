import type { ImportedRelief } from './holoCardRelief.js';

/** Independent of the finish, so selecting the original GLB material keeps its relief. */
export interface PartRelief {
  map: string;
  strength: number;
  tiling: number;
  layer: 'foil' | 'varnish';
  invert: boolean;
  imported?: ImportedRelief;
}

export const DEFAULT_PART_RELIEF: Readonly<PartRelief> = {
  map: 'none', strength: 0.31, tiling: 2.5, layer: 'foil', invert: true,
};
