import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path';
const root = path.resolve(process.argv[2] || '.'); const port = +(process.argv[3] || process.env.PORT || 5173);
// Boucle locale par défaut ; HOST=0.0.0.0 pour l'ouvrir au réseau local (téléphone).
const host = process.env.HOST || '127.0.0.1';
const types = { '.html':'text/html', '.js':'text/javascript', '.mjs':'text/javascript', '.json':'application/json', '.png':'image/png', '.jpg':'image/jpeg', '.webp':'image/webp', '.svg':'image/svg+xml', '.hdr':'application/octet-stream' };
http.createServer((req, res) => {
  const fail = (code) => { res.writeHead(code); res.end(String(code)); };
  let p; try { p = decodeURIComponent(req.url.split('?')[0]); } catch { return fail(400); }
  if (p.endsWith('/')) p += 'index.html';
  // Confinement par chemin relatif : un préfixe de chaîne laissait passer un voisin « racine-xxx ».
  const f = path.join(root, p), rel = path.relative(root, f);
  if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return fail(404);
  fs.stat(f, (err, st) => {
    if (err || !st.isFile()) return fail(404);
    res.writeHead(200, { 'content-type': types[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).on('error', () => res.destroy()).pipe(res);
  });
}).listen(port, host, () => console.log('serving', root, port));
