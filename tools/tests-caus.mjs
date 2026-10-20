// Exécute seulement T15–T17 (copie des blocs de tests.mjs).
import fs from 'node:fs';
const src = fs.readFileSync('tools/tests.mjs', 'utf8');
const head = src.slice(0, src.indexOf('// ------------------------------------------------------------------ T1 WGSL'));
const caus = src.slice(src.indexOf('// ------------------------------------------------------------------ T15–T17'), src.indexOf('const pageErrors = logs.filter'));
const tail = "console.log(`\\n${results.filter((r) => r.pass).length}/${results.length} PASS`); await browser.close();";
fs.writeFileSync('tools/_tc.mjs', head + 'const BASE = {};\n' + caus + tail);
