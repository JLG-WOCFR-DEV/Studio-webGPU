import { DataTexture, DataUtils, HalfFloatType, LinearFilter, RGBAFormat, type Node } from 'three/webgpu';
import { clamp, dot, float, max, min, mix, sqrt, texture, vec2, vec3 } from 'three/tsl';

/**
 * CIE 1931 2° observer, Wyman, Sloan & Shirley, JCGT 2(2), 2013, Table 1.
 * https://jcgt.org/published/0002/02/01/
 * Fit coefficients also used in Holospot's engine/spectral/cmf.ts.
 *
 * MIT License
 * Copyright (c) 2026 Dmitry Kurash
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to deal
 * in the Software without restriction, including without limitation the rights
 * to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
 * copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in all
 * copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
 * OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
 * SOFTWARE.
 */
const FIRST_NM = 360;
const STEP_NM = 2;
const SAMPLES = 236; // Includes 830 nm.

/** Each entry specifies amplitude, centre (nm) and left/right inverse widths (1/nm). */
const OBSERVER = [
  [[0.362, 442, 0.0624, 0.0374], [1.056, 599.8, 0.0264, 0.0323], [-0.065, 501.1, 0.049, 0.0382]],
  [[0.821, 568.8, 0.0213, 0.0247], [0.286, 530.9, 0.0613, 0.0322]],
  [[1.217, 437, 0.0845, 0.0278], [0.681, 459, 0.0385, 0.0725]],
] as const;

let integral: DataTexture | undefined;

/** Shared integral of the observer under a flat reference SPD, normalized to E.
 * A difference of two texels integrates an arbitrary waveband,
 * including bands that extend beyond the visible domain. */
function observerIntegral(): DataTexture {
  if (integral) return integral;
  const pixels = new Uint16Array(SAMPLES * 4);
  for (const [channel, lobes] of OBSERVER.entries()) {
    const area = new Float64Array(SAMPLES);
    let previous = 0;
    for (let i = 0; i < SAMPLES; i++) {
      const lambda = FIRST_NM + i * STEP_NM;
      let value = 0;
      for (const [amplitude, centre, left, right] of lobes) {
        const distance = (lambda - centre) * (lambda < centre ? left : right);
        value += amplitude * Math.exp(-0.5 * distance * distance);
      }
      if (i > 0) area[i] = area[i - 1]! + (previous + value) * (STEP_NM / 2);
      previous = value;
    }
    const scale = 1 / area[SAMPLES - 1]!;
    for (let i = 0; i < SAMPLES; i++) pixels[i * 4 + channel] = DataUtils.toHalfFloat(area[i]! * scale);
  }
  integral = new DataTexture(pixels, SAMPLES, 1, RGBAFormat, HalfFloatType);
  integral.name = 'Foil CIE 1931 observer integral';
  integral.minFilter = integral.magFilter = LinearFilter;
  integral.generateMipmaps = false;
  integral.needsUpdate = true;
  return integral;
}

export function foilSpectrum(lambdaNm: Node<'float'>, angularBlurNm: Node<'float'>): Node<'vec3'> {
  // Box filter with the same variance as the intrinsic 12 nm RMS linewidth plus
  // the apparent source size and the pixel's angular footprint. Both share nm units.
  const halfBand = sqrt(angularBlurNm.mul(angularBlurNm).add(12 * 12)).mul(Math.sqrt(3));
  const table = texture(observerIntegral());
  const sample = (nm: Node<'float'>) => {
    const x = nm.sub(FIRST_NM).div(STEP_NM).add(0.5).div(SAMPLES);
    return table.sample(vec2(x, 0.5)).level(float(0)).rgb;
  };
  const xyz = sample(lambdaNm.add(halfBand)).sub(sample(lambdaNm.sub(halfBand)))
    .mul(float(100 / 2).div(halfBand)).toVar(); // Reference bandwidth of 100 nm.
  // Bradford E → D65 adaptation composed with XYZ → linear sRGB.
  const rgb = vec3(
    dot(xyz, vec3(3.14666, -1.66646, -0.48020)),
    dot(xyz, vec3(-0.99552, 1.95576, 0.03976)),
    dot(xyz, vec3(0.06359, -0.21456, 1.15097)),
  ).toVar();
  // Project out-of-gamut monochromatic samples toward neutral at constant luminance.
  // Leave the upper range open for HDR and linear superposition of lights.
  const lowest = min(min(rgb.r, rgb.g), rgb.b);
  const y = max(dot(rgb, vec3(0.2126, 0.7152, 0.0722)), 0);
  const chroma = clamp(y.div(max(y.sub(min(lowest, 0)), 1e-8)), 0, 1);
  return max(mix(vec3(y), rgb, chroma), vec3(0));
}
