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
