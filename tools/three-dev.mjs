// Installe three r188dev dans vendor/three-r188, depuis la branche dev de mrdoob/three.js au commit épinglé
// (tools/three-version.mjs). Le dossier build/ du dépôt n'est régénéré qu'à certains commits : il est reconstruit ici
// avec la configuration rollup de three, pour correspondre exactement au commit.
// Usage : npm run three:dev  (git et npm requis ; clone partiel, node_modules/three n'est pas touché).
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { THREE_DEV_COMMIT, THREE_DEV_DIR, THREE_DEV_REVISION } from './three-version.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'three-dev-'));
const repo = path.join(tmp, 'three');
fs.mkdirSync(repo);
const run = (cmd, args, cwd) => execFileSync(cmd, args, { cwd, stdio: ['ignore', 'ignore', 'inherit'], shell: process.platform === 'win32' && cmd === 'npm',
  env: { ...process.env, MSYS_NO_PATHCONV: '1' } });
const git = (...args) => run('git', args, repo);
try {
  git('init', '-q');
  git('config', 'core.autocrlf', 'false');
  git('remote', 'add', 'origin', 'https://github.com/mrdoob/three.js.git');
  git('sparse-checkout', 'set', '--no-cone', '/build/', '/examples/jsm/', '/src/', '/utils/build/', '/package.json', '/LICENSE');
  git('fetch', '-q', '--depth', '1', '--filter=blob:none', 'origin', THREE_DEV_COMMIT);
  git('checkout', '-q', 'FETCH_HEAD');
  // rollup et magic-string seulement, installés à côté du clone : pas les dépendances de développement de three.
  fs.writeFileSync(path.join(tmp, 'package.json'), '{"name":"three-dev-build","private":true}');
  run('npm', ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--silent', 'rollup@^4.6.0', 'magic-string@^1.0.0'], tmp);
  run(process.execPath, [path.join(tmp, 'node_modules/rollup/dist/bin/rollup'), '-c', 'utils/build/rollup.config.js', '--silent'], repo);
  const rev = /REVISION = '([^']+)'/.exec(fs.readFileSync(path.join(repo, 'build/three.core.js'), 'utf8'))?.[1];
  if (rev !== THREE_DEV_REVISION) throw new Error(`Révision ${rev} construite, ${THREE_DEV_REVISION} attendue.`);
  const dest = path.resolve(THREE_DEV_DIR);
  fs.rmSync(dest, { recursive: true, force: true });
  fs.mkdirSync(dest, { recursive: true });
  for (const f of ['build', 'package.json', 'LICENSE']) fs.cpSync(path.join(repo, f), path.join(dest, f), { recursive: true });
  fs.cpSync(path.join(repo, 'examples/jsm'), path.join(dest, 'examples/jsm'), { recursive: true });
  fs.writeFileSync(path.join(dest, 'COMMIT'), THREE_DEV_COMMIT + '\n');
  console.log(`three ${rev} (${THREE_DEV_COMMIT.slice(0, 9)}) installé dans ${THREE_DEV_DIR}`);
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
