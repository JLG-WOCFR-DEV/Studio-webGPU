// Glass Lab's build copies Mutracer 0.4.0 before wiring in the label BSDF.
// Check the six upstream generators before writing anything into that copy.
import { createHash } from 'node:crypto';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

const chunks = 'wgsl/chunks/';
const originals = new Map([
  ['wgpuMaterialConstants.js', '5bac40dba5d1842329849a2157b9270f356bea39a3c43a8523b2ca539c751e5f'],
  ['wgpuBindlessSource.js', '9f75ba23ef48a78bd72091d60b86277f7ebba38153400d0cae3f99f70e6b998d'],
  [chunks + 'rayTraceCore.wgsl.js', '2b7b4b3d131161c73489a59d6b7efdcb73385bb2cf04ee609852bbbfdde824d7'],
  [chunks + 'materialBuffer.wgsl.js', 'a8a9fc6523c556e5dfcf28cdd6fee694efe02e6d760c19fb544e5eb59d81ad5c'],
  [chunks + 'intersect.wgsl.js', '74052d84c1db69e1547d58167cf733f03d297cd23e1a70486399a632aa483d50'],
  [chunks + 'openPbrBsdf.wgsl.js', 'd2d6cdc3f5c3bcc2bbf95e441870bf959a0ccd0542b77763e1247bf5d3716b64'],
]);

const resolveLabel = `
(*ma).glassFoilActive = false;
if (glassLabLabelMaterial(matData)) {
  (*ma).specularColor = vec3f(1.0);
  let paramsIndex = i32(matData.specularColorMapIndex);
  let labelUV = getMapUvSet(paramsIndex, uv, uv1);
  let params = glassLabLabelTexel(paramsIndex, labelUV);
  let encoded = u32(round(params.r * 255.0));
  let finish = encoded >> 4u;
  if (finish == 5u || (finish >= 7u && finish <= 11u)) {
    (*ma).glassFoilActive = true;
    (*ma).glassFoilParams = params;
    let sizeM = matData.specularColor.rg / max(vec2f(0.000001), 1.0 - matData.specularColor.rg);
    (*ma).glassFoilMM = labelUV * sizeM * 1000.0;
    (*ma).glassFoilBudget0 = vec4u(0u);
    (*ma).glassFoilBudget1 = vec4u(0u);
    (*ma).glassFoilBudget2 = vec4u(0u);
    if (finish != 11u && (encoded & 8u) != 0u) {
      // Card foil: 24 settings of 16 bits replace the centre map (foilBudget.ts).
      let budgetIndex = i32(matData.specularWeightMapIndex);
      var words: array<u32, 12>;
      for (var i = 0; i < 12; i++) {
        let lo = vec3u(round(glassLabLabelTexel(budgetIndex, vec2f((f32(i * 2) + 0.5) / 24.0, 0.5)) * 255.0));
        let hi = vec3u(round(glassLabLabelTexel(budgetIndex, vec2f((f32(i * 2 + 1) + 0.5) / 24.0, 0.5)) * 255.0));
        words[i] = lo.r | (lo.g << 8u) | (hi.r << 16u) | (hi.g << 24u);
      }
      (*ma).glassFoilBudget0 = vec4u(words[0], words[1], words[2], words[3]);
      (*ma).glassFoilBudget1 = vec4u(words[4], words[5], words[6], words[7]);
      (*ma).glassFoilBudget2 = vec4u(words[8], words[9], words[10], words[11]);
      if (finish == 10u || (finish == 5u && (encoded & 7u) != 0u)) {
        let centre = unpack2x16unorm(words[6]) * 2.0 - 0.5;
        (*ma).glassFoilMM = (labelUV - centre) * sizeM * 1000.0;
      }
    } else if (encoded == 180u || encoded == 181u) {
      (*ma).glassFoilAtlas = i32(matData.specularWeightMapIndex);
      (*ma).glassFoilPatch = (labelUV - 0.5) * sizeM / max(min(sizeM.x, sizeM.y), 1e-6);
    } else if (finish >= 10u || (finish == 5u && (encoded & 15u) != 0u)) {
      let centreIndex = i32(matData.specularWeightMapIndex);
      let bytes = vec3u(round(glassLabLabelTexel(centreIndex, getMapUvSet(centreIndex, uv, uv1)) * 255.0));
      let centre = vec2f(vec2u(bytes.r * 4u + (bytes.b >> 6u), bytes.g * 4u + ((bytes.b >> 4u) & 3u))) / 1023.0;
      let centredM = (labelUV - centre) * sizeM;
      (*ma).glassFoilMM = centredM * 1000.0;
      let spanM = 0.00025 * exp2(f32(bytes.b & 15u) * 0.5);
      (*ma).glassFoilPatch = centredM / spanM;
    }
  }
} else {`;

function change(source, anchor, inserted) {
  if (source.split(anchor).length !== 2) throw new Error('Mutracer 0.4.0: unexpected anchor ' + anchor);
  return source.replace(anchor, () => inserted);
}

function integrate(name, source, kernel) {
  if (name === 'wgpuMaterialConstants.js') {
    // eJ already constructs the UV derivatives and handles mirrored/degenerate triangles.
    return change(source, 'USE_ANISOTROPY_DIRECTIONS: USE_COAT_NORMAL_FRAMES ||',
      'USE_ANISOTROPY_DIRECTIONS: USE_COAT_NORMAL_FRAMES || materials.some(m => m.specularColorMap && m.specularWeightMap && Math.abs(m.specularColor[2] - 0.77123) < 0.00001) ||');
  }
  if (name === 'wgpuBindlessSource.js') {
    return change(source, 'fn sampleMap(idx:',
      `fn glassLabLabelTexel(idx: i32, uv: vec2f) -> vec3f {
  let info = materialTextureInfo[idx];
  let size = vec2i(info.extent.xy);
  let xy = uv * info.uvTransform.xy + info.uvTransform.zw;
  let pixel = clamp(vec2i(floor(xy * vec2f(size))), vec2i(0), size - vec2i(1));
  return textureLoad(getResource<texture_2d<f32>>(info.resources.x), pixel, 0).rgb;
}
fn sampleMap(idx:`);
  }
  if (name.endsWith('/rayTraceCore.wgsl.js')) {
    return change(source, 'struct OpenPbrResolvedMaterial{',
      `struct OpenPbrResolvedMaterial {
glassFoilActive: bool,
glassFoilAtlas: i32,
glassFoilParams: vec3f,
glassFoilMM: vec2f,
glassFoilPatch: vec2f,
glassFoilBudget0: vec4u,
glassFoilBudget1: vec4u,
glassFoilBudget2: vec4u,`);
  }
  if (name.endsWith('/materialBuffer.wgsl.js')) {
    // The bindless generator replaces the sampling functions up to getMaterialEmission().
    // Atlas getMapUV() already clamps to the centre of the tile's first and last texels.
    source = change(source, 'fn sampleMap(idx:',
      `fn glassLabLabelTexel(idx: i32, uv: vec2f) -> vec3f {
  \${independentTextures ? \`let pixel = vec2i(floor(getMapUV(idx, uv) * getMapSize(idx)));
  return textureLoad(map[getMapLayer(idx)], pixel, 0).rgb;\` : \`let pixel = vec2i(floor(getMapUV(idx, uv) * vec2f(textureDimensions(map).xy)));
  return textureLoad(map, pixel, getMapLayer(idx), 0).rgb;\`}
}
fn sampleMap(idx:`);
    source = change(source, 'fn aL(roughness:f32,anisotropy:f32)',
      `fn glassLabLabelMaterial(material: MaterialBuffer) -> bool {
  return USE_SPECULAR_COLOR_MAPS && USE_SPECULAR_WEIGHT_MAPS &&
    abs(material.specularColor.b - 0.77123) < 0.00001 &&
    material.specularColorMapIndex >= 0.0 && material.specularWeightMapIndex >= 0.0;
}
fn aL(roughness:f32,anisotropy:f32)`);
    const weight = "${simpleTextureSample('specularWeightMap', 'wgsl')}";
    const color = "${simpleTextureSample('specularColorMap', 'wgsl')}";
    source = change(source, weight, resolveLabel + '\n' + weight);
    return change(source, color, color + '\n}');
  }
  if (name.endsWith('/intersect.wgsl.js')) {
    return change(source, 'directionMaterial.anisotropyMapIndex>=0.0${materialHooks.materialXNormals',
      'glassLabLabelMaterial(directionMaterial)||directionMaterial.anisotropyMapIndex>=0.0${materialHooks.materialXNormals');
  }
  // Both NEE/RIS and continuation rays use openpbr_eval_prepared(). Use the same mixture PDF
  // when sampling jE() and when evaluating a direction proposed by a light.
  const atlasRead = 'fn glassFoilAtlasRed(index: i32, uv: vec2f) -> f32 { return glassLabLabelTexel(index, uv).r; }\n';
  source = change(source, 'const LOBE_INDICES =', 'const glassLabKernel = ' + JSON.stringify(atlasRead + kernel) + ';\nconst LOBE_INDICES =');
  source = change(source, 'struct OpenPbrPreparedBsdf{', 'struct OpenPbrPreparedBsdf{\nglassFoilNormal: vec3f,');
  const setView = 'prepared.viewLocal=openpbr_to_local(prepared.basis,bF);';
  source = change(source, setView, setView + `
if (material.glassFoilActive) {
  let code = u32(round(material.glassFoilParams.r * 255.0));
  if (code == 180u || code == 181u) {
    prepared.glassFoilNormal = glassFoilImportedNormal(material.glassFoilAtlas,
      material.glassFoilParams, material.glassFoilPatch, prepared.viewLocal);
  }
}`);
  source = change(source, 'fn openpbr_eval_prepared(', '${glassLabKernel}\n\nfn openpbr_eval_prepared(');
  source = change(source, 'return ol(prepared,lightDirection,-1,pdf);',
    `let surface = ol(prepared, lightDirection, -1, pdf);
if (!prepared.material.glassFoilActive) { return surface; }
let localLight = openpbr_to_local(prepared.basis, lightDirection);
*pdf = 0.5 * (*pdf + max(0.0, localLight.z) * 0.31830988618);
return surface + glassLabFoil(prepared.material.glassFoilParams, prepared.material.glassFoilMM,
  prepared.material.glassFoilPatch, prepared.viewLocal, localLight, prepared.glassFoilNormal,
  prepared.material.glassFoilBudget0, prepared.material.glassFoilBudget1, prepared.material.glassFoilBudget2);`);
  source = change(source, 'prepared.coatBasis=prepared.basis;',
    `if (material.glassFoilActive) {
  prepared.basis = fu(material.geometryTangent, normal, 1.0);
  if (dot(prepared.basis.bitangent, material.geometryBitangent) < 0.0) {
    prepared.basis.bitangent = -prepared.basis.bitangent;
  }
}
prepared.coatBasis=prepared.basis;`);
  source = change(source, 'let bn=ce.z;', 'var bn=ce.z;');
  return change(source, 'var cdf:array<f32,OPENPBR_LOBE_COUNT>;',
    `if (material.glassFoilActive) {
  if (bn < 0.5) {
    *lightDirection = openpbr_to_world(prepared.basis, aM(ce.xy));
    return true;
  }
  bn = (bn - 0.5) * 2.0;
}
var cdf:array<f32,OPENPBR_LOBE_COUNT>;`);
}

export async function patchMutracerFoil(rootPath, sharedWgsl) {
  const renderer = await realpath(join(rootPath, 'lib', 'renderer'));
  if (renderer.split(/[\\/]/).includes('node_modules')) throw new Error('Patch the distributed copy of Mutracer.');
  if (!sharedWgsl.includes('fn glassLabFoil(')) throw new Error('Missing shared Glass Lab WGSL.');
  const updates = await Promise.all([...originals].map(async ([name, expected]) => {
    const path = join(renderer, name);
    const source = (await readFile(path, 'utf8')).replaceAll('\r\n', '\n');
    if (createHash('sha256').update(source).digest('hex') !== expected) {
      throw new Error('Unexpected Mutracer 0.4.0 source: ' + name);
    }
    return [path, integrate(name, source, sharedWgsl)];
  }));
  await Promise.all(updates.map(([path, patched]) => writeFile(path, patched)));
}
