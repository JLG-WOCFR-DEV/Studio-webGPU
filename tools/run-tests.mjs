// Lanceur portable (Windows, macOS, Linux) : build, serveur local, suite, arrêt du serveur.
// Usage : node tools/run-tests.mjs <script de test> [arguments…]  (PORT=… pour un autre port que 5173)
import { spawn } from 'node:child_process';
import http from 'node:http';

const [script = 'tools/tests.mjs', ...args] = process.argv.slice(2);
const port = process.env.PORT ?? '5173';
const run = (file, argv = []) => new Promise((resolve) => {
  const child = spawn(process.execPath, [file, ...argv], { stdio: 'inherit', env: { ...process.env, PORT: port } });
  child.on('exit', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
});
const ping = () => new Promise((resolve) => {
  http.get(`http://localhost:${port}/`, (res) => { res.resume(); resolve(true); }).on('error', () => resolve(false));
});

const t0 = Date.now();
let code = await run('tools/build.mjs');
if (code === 0) {
  if (await ping()) { console.error(`Le port ${port} est déjà occupé : arrête ce serveur ou choisis PORT=…`); process.exit(1); }
  const server = spawn(process.execPath, ['tools/serve.mjs', '.', port], { stdio: 'ignore' });
  try {
    let up = false;
    for (let i = 0; i < 100 && !up; i++) { up = await ping(); if (!up) await new Promise((r) => setTimeout(r, 100)); }
    if (!up) { console.error(`Le serveur ne répond pas sur le port ${port}`); code = 1; }
    else code = await run(script, args);
  } finally {
    server.kill();
  }
}
console.log(`Durée totale : ${((Date.now() - t0) / 1000).toFixed(0)} s`);
process.exitCode = code;
