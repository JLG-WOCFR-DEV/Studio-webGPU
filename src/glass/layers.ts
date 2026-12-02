/**
 * Layer réservé au contenu visible uniquement dans les captures (donc seulement à travers le verre).
 * Un objet BACKDROP_ONLY doit être placé UNIQUEMENT sur ce bit : `obj.layers.set(BACKDROP_ONLY_LAYER)`.
 * v1 : global à toutes les captures (pas de filtrage par groupe).
 */
export const BACKDROP_ONLY_LAYER = 30;

/**
 * Comme BACKDROP_ONLY, mais seulement dans la capture sans verre (pas la passe arrière, qui la lit déjà) : pour un filtre
 * ou des reflets transparents à l'intérieur d'un verre, qui effaceraient la profondeur arrière (attache MRT sans mélange).
 */
export const CLEAN_CAPTURE_LAYER = 29;

/**
 * Passe de la face arrière la plus lointaine (sortie exacte du rayon dans un verre creux rempli, glassOptics.ts) : seul
 * le maillage du groupe y est rendu (profondeur inversée). Pas 28 : couche de la poussière et des faisceaux (DUST_LAYER,
 * shafts.ts), qui se dessineraient dans cette passe ; 27 est celle du miroir du support, 29 et 30 sont prises.
 */
export const GLASS_FAR_LAYER = 26;

/** Lumière composée après le verre, testée contre la profondeur du décor sans verre. */
export const AFTER_GLASS_LAYER = 25;
