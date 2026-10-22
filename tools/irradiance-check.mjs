// Irradiance diffuse : vérité terrain contre PMREM (audit r186).
// Rend la RoomEnvironment dans une cubemap 512², intègre E = ∫ L cos θ dω (16 k directions cosinus) et compare à
// l'irradiance que three lit dans le PMREM (niveau de rugosité 1, × π), pour cinq normales.
// Usage : node tools/serve.mjs . 5173, puis PW_GPU=1 node tools/irradiance-check.mjs
import { open } from './harness.mjs';
const { browser, page, logs } = await open({ w: 640, h: 400, qs: '?nots&noloop&gi=low' });
const out = await page.evaluate(async () => {
  const T = await import('three/webgpu'), S = await import('three/tsl');
  const { RoomEnvironment } = await import('three/addons/environments/RoomEnvironment.js');
  const R = window.__lab.renderer;
  const room = new RoomEnvironment();
  const rt = new T.CubeRenderTarget(512, { type: T.HalfFloatType, generateMipmaps: false });
  const cc = new T.CubeCamera(0.1, 100, rt); cc.update(R, room);
  const pm = new T.PMREMGenerator(R).fromScene(new RoomEnvironment(), 0.04).texture;
  const dirs = { haut: [0, 1, 0], bas: [0, -1, 0], x: [1, 0, 0], z: [0, 0, 1], oblique: [0.577, 0.577, 0.577] };
  const res = {};
  for (const [k, d] of Object.entries(dirs)) {
    const n = S.vec3(...d).normalize();
    // Vérité terrain : irradiance E = ∫ L cosθ dω, échantillonnage cosinus (spirale de Fibonacci, 16 k directions) sur la cubemap brute.
    const N = 16384;
    const truth = S.Fn(() => {
      const acc = S.vec3(0).toVar();
      const t = S.normalize(S.select(S.abs(n.y).lessThan(0.99), S.cross(n, S.vec3(0, 1, 0)), S.cross(n, S.vec3(1, 0, 0)))).toVar();
      const b = S.cross(n, t).toVar();
      S.Loop(N, ({ i }) => {
        const u = S.float(i).add(0.5).div(N), phi = S.float(i).mul(2.399963229728653);
        const r = S.sqrt(u), z = S.sqrt(S.float(1).sub(u));
        const w = t.mul(r.mul(S.cos(phi))).add(b.mul(r.mul(S.sin(phi)))).add(n.mul(z));
        acc.addAssign(S.cubeTexture(rt.texture, w).level(0).rgb);
      });
      return S.vec4(acc.div(N).mul(Math.PI), 1);
    })();
    const pmremE = S.vec4(S.pmremTexture(pm, n, S.float(1)).rgb.mul(Math.PI), 1);
    const read = async (node) => {
      const tgt = new T.RenderTarget(1, 1, { type: T.FloatType });
      const mat = new T.MeshBasicNodeMaterial(); mat.outputNode = node;
      const q = new T.QuadMesh(mat); const prev = R.getRenderTarget();
      R.setRenderTarget(tgt); q.render(R); R.setRenderTarget(prev);
      const px = await R.readRenderTargetPixelsAsync(tgt, 0, 0, 1, 1);
      return Array.from(px).slice(0, 3).map((v) => +v.toFixed(4));
    };
    const tr = await read(truth), pe = await read(pmremE);
    res[k] = { verite: tr, pmrem: pe, rapportVert: +(pe[1] / tr[1]).toFixed(3) };
  }
  return res;
});
console.log(JSON.stringify(out, null, 1)); const e = logs.filter((l) => /error/i.test(l)); if (e.length) console.log(e.slice(0, 5).join('\n')); await browser.close();
