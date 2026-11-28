/** Ordre des identifiants du masque de finition. La sauvegarde JSON conserve les noms. */
export const FINISHES = [
  'mat', 'brillant', 'fluo', 'metal', 'irise', 'holo', 'emboss', 'nebula', 'sparkle', 'shatter', 'vortex', 'volume',
] as const;
export type Finish = (typeof FINISHES)[number];

/** Même rugosité de base pour le matériau TSL et la conversion OpenPBR. */
export const FINISH_ROUGHNESS = [0.45, 0.1, 0.35, 0.16, 0.08, 0.15, 0.19, 0.23, 0.18, 0.16, 0.14, 0.22] as const;
