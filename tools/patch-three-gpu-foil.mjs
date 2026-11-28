import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Patches only the staged copy of three-gpu-pathtracer 0.0.28. Both WebGPU kernels
// construct SurfaceRecord and call the same glTF BSDF for NEE and scattered rays.
function replaceOnce(source, anchor, replacement, filename) {
  const offset = source.indexOf(anchor);
  if (offset < 0 || source.indexOf(anchor, offset + anchor.length) >= 0) {
    throw new Error(`Three GPU foil patch: expected one "${anchor.trim().split('\n')[0]}" in ${filename}`);
  }
  return source.slice(0, offset) + replacement + source.slice(offset + anchor.length);
}

const surfaceFields = `
	foilParams: 'vec3f',
	foilPositionMM: 'vec2f',
	foilNormal: 'vec3f',
	foilPatch: 'vec2f',
	foilBudget0: 'vec4u',
	foilBudget1: 'vec4u',
	foilBudget2: 'vec4u',`;

const readFoil = `
		// Glass Lab label metadata occupies the two specular maps on marked materials.
		let foilMaterial = abs(material.specularColor.b - 0.77123) < 1e-5
			&& material.specularColorMap != -1 && material.specularIntensityMap != -1;
		var foilParams = vec3f(0.0);
		var foilPositionMM = vec2f(0.0);
		var foilPatch = vec2f(0.0);
		var customVolume = false;
		var foilWords: array<u32, 12>;
		if (foilMaterial) {
			let uv = (material.specularColorMapTransform * vec3f(getUvFromChannel(vertexData, material.specularColorMap), 1.0)).xy;
			let params = sampleTexel(uv, material.specularColorMap, 0.0).rgb;
			let code = u32(round(params.r * 255.0));
			let finish = code / 16u;
			if (finish == 5u || (finish >= 7u && finish <= 11u)) {
				foilParams = params;
				let sizeM = material.specularColor.rg / max(vec2f(1e-6), 1.0 - material.specularColor.rg);
				customVolume = code == 180u || code == 181u;
				if (finish != 11u && (code & 8u) != 0u) {
					// Card foil: 24 settings of 16 bits replace the centre map (foilBudget.ts).
					for (var i = 0; i < 12; i++) {
						let lo = vec3u(round(sampleTexel(vec2f((f32(i * 2) + 0.5) / 24.0, 0.5), material.specularIntensityMap | 0x40000000, 0.0).rgb * 255.0));
						let hi = vec3u(round(sampleTexel(vec2f((f32(i * 2 + 1) + 0.5) / 24.0, 0.5), material.specularIntensityMap | 0x40000000, 0.0).rgb * 255.0));
						foilWords[i] = lo.r | (lo.g << 8u) | (hi.r << 16u) | (hi.g << 24u);
					}
					let centred = finish == 10u || (finish == 5u && (code & 7u) != 0u);
					let cardCentre = unpack2x16unorm(foilWords[6]) * 2.0 - 0.5;
					foilPositionMM = select(uv, uv - cardCentre, centred) * sizeM * 1000.0;
				} else if (customVolume) {
					foilPatch = (uv - 0.5) * sizeM / max(min(sizeM.x, sizeM.y), 1e-6);
				} else {
					let centerUV = (material.specularIntensityMapTransform * vec3f(getUvFromChannel(vertexData, material.specularIntensityMap), 1.0)).xy;
					let bytes = vec3u(round(sampleTexel(centerUV, material.specularIntensityMap, 0.0).rgb * 255.0));
					let centerBits = vec2u(bytes.r * 4u + (bytes.b >> 6u), bytes.g * 4u + ((bytes.b >> 4u) & 3u));
					let center = vec2f(centerBits) / 1023.0;
					let circular = (finish == 5u && code % 16u != 0u) || finish == 10u;
					foilPositionMM = select(uv, uv - center, circular) * sizeM * 1000.0;
					let windowM = 0.00025 * exp2(0.5 * f32(bytes.b & 15u));
					foilPatch = (uv - center) * sizeM / windowM;
				}
			}
		}`;

const orientFoil = `
		if (foilParams.r > 0.0) {
			// The optical angles reference the actual +U/+V of the label even with
			// isotropic base metal. Orthogonalize after the emboss normal is applied.
			let projected = vertexData.tangent.xyz - normal * dot(normal, vertexData.tangent.xyz);
			if (dot(projected, projected) > 1e-12 && vertexData.tangent.w != 0.0) {
				let t = normalize(projected);
				surfaceBasis = mat3x3f(t, cross(normal, t) * sign(vertexData.tangent.w) * side, normal);
			}
		}`;

export async function patchThreeGpuFoil(rootPath, sharedWgsl) {
  if (!/\bfn\s+glassLabFoil\s*\(/.test(sharedWgsl)) throw new Error('Three GPU foil patch: missing glassLabFoil WGSL');
  const record = 'var surf: SurfaceRecord;';
  const evalColor = 'result.color = ${ bsdfEvalFunc }( ctx, surf ) * abs( wi.z );';
  const [volume, bsdf] = sharedWgsl.split('// BSDF evaluation');
  if (!bsdf) throw new Error('Missing Glass Lab BSDF section');
  // Bit 30 selects a single texel load in this version's packed texture descriptor.
  const atlasRead = 'fn glassFoilAtlasRed(index: i32, uv: vec2f) -> f32 { return sampleTexel(uv, index | 0x40000000, 0.0).r; }\n';
  const edits = {
    'nodes/structs.wgsl.js': [
      ["export const surfaceRecordStruct = new StructTypeNode( {", "export const surfaceRecordStruct = new StructTypeNode( {" + surfaceFields],
    ],
    'nodes/material.wgsl.js': [
      ["import { wgslFn, mat3 }", "import { wgsl, wgslFn, mat3 }"],
      ['\n\tsampleTexel,', '\n\tsampleTexel,\n\twgsl(' + JSON.stringify(atlasRead + volume) + ', [sampleTexel]),'],
      ['var specularColor = material.specularColor;', readFoil.trimStart() + '\n\t\tvar specularColor = select(material.specularColor, vec3f(1.0), foilMaterial);'],
      ['if ( material.specularColorMap != -1 )', 'if ( material.specularColorMap != -1 && !foilMaterial )'],
      ['if ( material.specularIntensityMap != -1 )', 'if ( material.specularIntensityMap != -1 && !foilMaterial )'],
      [record, orientFoil.trimStart() + '\n\t\t' + record + `
		surf.foilParams = foilParams;
		surf.foilPositionMM = foilPositionMM;
		surf.foilPatch = foilPatch;
		surf.foilBudget0 = vec4u(foilWords[0], foilWords[1], foilWords[2], foilWords[3]);
		surf.foilBudget1 = vec4u(foilWords[4], foilWords[5], foilWords[6], foilWords[7]);
		surf.foilBudget2 = vec4u(foilWords[8], foilWords[9], foilWords[10], foilWords[11]);
		if (customVolume) {
			surf.foilNormal = glassFoilImportedNormal(material.specularIntensityMap, foilParams,
				foilPatch, transpose(surfaceBasis) * view);
		}`],
    ],
    'nodes/sampling.wgsl.js': [
      // Off-specular diffraction has very low probability under a polished GGX
      // proposal. Mix in the tracer's existing broad EON proposal. Sampling and
      // MIS PDF both read these weights, while the underlying glTF BSDF stays intact.
      ['return weights;', `if (surf.foilParams.r > 0.0) {
			weights.clearcoat *= 0.5;
			weights.specular *= 0.5;
			weights.transmission *= 0.5;
			weights.diffuse = 0.5 + 0.5 * weights.diffuse;
		}
		return weights;`],
    ],
    // r188 : `trackTimestamp` a laissé la place aux GPUTimer ; sans mesure, le budget par image ne s'adapte plus.
    'PathTracerBackend.js': [
      ['const timed = renderer.backend.trackTimestamp && ! this._timingFrame;',
        `const gpuTimer = renderer.backend.beginTimer && renderer.hasFeature( 'timestamp-query' ) && ! this._timingFrame
			? renderer.backend.beginTimer() : null;
		this._dispatched = false;
		const timed = ! renderer.backend.beginTimer && renderer.backend.trackTimestamp && ! this._timingFrame;`],
      ['this._renderTask.next();', `this._renderTask.next();
		if ( gpuTimer ) {

			const { timing, frameBudget } = this, dispatched = this._dispatched;
			this._timingFrame = true;
			renderer.backend.endTimer( gpuTimer ).then( result => {

				if ( ! dispatched || ! ( result?.delta > 0 ) ) return;
				timing.frameTime = result.delta;
				timing.frameBudget = frameBudget;
				timing.count ++;

			}, () => {} ).finally( () => { this._timingFrame = false; } );

		}`],
      ['renderer.compute( kernel.kernel, dispatchSize );', 'renderer.compute( kernel.kernel, dispatchSize );\n\t\tthis._dispatched = true;'],
    ],
    'WebGPUPathTracer.js': [
      ['const { trackTimestamp } = this._renderer.backend;',
        'const trackTimestamp = this._renderer.backend.trackTimestamp || !! this._renderer.backend.beginTimer;'],
    ],
    'materials/GltfCompliantMaterial.js': [
      ["import { float } from 'three/tsl';", "import { float, wgsl } from 'three/tsl';"],
      ['const CLEARCOAT_IOR', `const foilCode = wgsl(${JSON.stringify(bsdf)});\n\nconst CLEARCOAT_IOR`],
      [evalColor, evalColor + `
				\${ [foilCode] }
				if (surf.foilParams.r > 0.0 && wi.z > 0.0 && wo.z > 0.0) {
					result.color += glassLabFoil(surf.foilParams, surf.foilPositionMM, surf.foilPatch, wo, wi, surf.foilNormal, surf.foilBudget0, surf.foilBudget1, surf.foilBudget2);
				}`],
    ],
  };
  const updates = await Promise.all(Object.entries(edits).map(async ([name, replacements]) => {
    const path = join(rootPath, 'src', 'webgpu', name);
    let source = (await readFile(path, 'utf8')).replaceAll('\r\n', '\n');
    for (const [anchor, replacement] of replacements) source = replaceOnce(source, anchor, replacement, name);
    return { path, source };
  }));
  await Promise.all(updates.map(({ path, source }) => writeFile(path, source)));
}
