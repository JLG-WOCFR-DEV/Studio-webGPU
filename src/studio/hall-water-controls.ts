/** Réglages propres à l'eau de la salle dorée, indépendants de l'éclairage du studio. */
export interface HallWaterSettings { intensity: number; sharpness: number; waves: number }
export const HALL_WATER_DEFAULTS: Readonly<HallWaterSettings> = { intensity: 1, sharpness: 0.8, waves: 0.65 };
export const HALL_WATER_MIN: Readonly<HallWaterSettings> = { intensity: 0, sharpness: 0, waves: 0 };
export const HALL_WATER_MAX: Readonly<HallWaterSettings> = { intensity: 1, sharpness: 1, waves: 2 };
export interface HallWaterControls {
  get(): HallWaterSettings;
  set(settings: Partial<HallWaterSettings>): void;
}
