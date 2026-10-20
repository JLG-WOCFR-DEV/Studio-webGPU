/**
 * Layer réservé au contenu visible uniquement dans les captures (donc seulement à travers le verre).
 * Un objet BACKDROP_ONLY doit être placé UNIQUEMENT sur ce bit : `obj.layers.set(BACKDROP_ONLY_LAYER)`.
 * v1 : global à toutes les captures (pas de filtrage par groupe).
 */
export const BACKDROP_ONLY_LAYER = 30;
