// Version de three servie aux pages. r188 n'est pas publiée sur npm (jalon du 2026-11-25) : les pages chargent un
// build de la branche dev de mrdoob/three.js, au commit épinglé ci-dessous, installé par `npm run three:dev` dans
// vendor/three-r188 (hors dépôt). node_modules/three reste en 0.187.0 : types, variante « preview » et repli.
// `--stable` sur une commande de build (THREE_STABLE=1 pour les tests), ou l'absence du dossier, ramène les pages à r187.
import fs from 'node:fs';

export const THREE_DEV_COMMIT = '084ec06444244980752a420f0e1af5cd8f112aa1'; // dev du 2026-11-24, 260 commits après r187
export const THREE_DEV_REVISION = '188dev';
export const THREE_DEV_DIR = 'vendor/three-r188';

const stableVersion = () => JSON.parse(fs.readFileSync('package.json', 'utf8')).dependencies.three;

/** Commit du build installé dans vendor/three-r188, ou null. */
export function installedDevCommit() {
  try { return fs.readFileSync(`${THREE_DEV_DIR}/COMMIT`, 'utf8').trim(); } catch { return null; }
}

/**
 * Racines de three pour les importmaps : `local` (servie par tools/serve.mjs) et `cdn` (pages autonomes).
 * En dev, le CDN sert le dépôt GitHub au même commit : ses addons sont ceux du commit, son dossier build/ est le
 * dernier « Updated builds » amont (2026-11-06), donc sans les correctifs du cœur des 7 au 10 novembre.
 */
export function threeBases(argv = process.argv) {
  const stable = argv.includes('--stable') || process.env.THREE_STABLE === '1';
  const installed = installedDevCommit();
  if (!stable && installed && installed !== THREE_DEV_COMMIT) {
    throw new Error(`vendor/three-r188 est au commit ${installed.slice(0, 9)}, ${THREE_DEV_COMMIT.slice(0, 9)} attendu : relancer npm run three:dev.`);
  }
  if (stable || !installed) {
    const v = stableVersion();
    return { dev: false, label: v, local: '/node_modules/three', cdn: `https://cdn.jsdelivr.net/npm/three@${v}` };
  }
  return { dev: true, label: `${THREE_DEV_REVISION} (${THREE_DEV_COMMIT.slice(0, 9)})`, local: `/${THREE_DEV_DIR}`,
    cdn: `https://cdn.jsdelivr.net/gh/mrdoob/three.js@${THREE_DEV_COMMIT}` };
}
