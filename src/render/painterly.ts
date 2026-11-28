import type { Node, TextureNode } from 'three/webgpu';
import {
  Fn, atan, clamp, cos, dot, float, interleavedGradientNoise, length, min, mix,
  mx_noise_float, screenCoordinate, screenSize, sin, smoothstep, uv, vec2, vec3, vec4,
} from 'three/tsl';

/** Touches guidées par la couleur HDR, puis grain fixe dans les coordonnées de l'écran. */
export function painterly(source: TextureNode, intensity: Node<'float'>): Node<'vec4'> {
  // Comprime les valeurs HDR pour que le gradient reste sensible aux variations des tons moyens.
  const guide = (rgb: Node<'vec3'>) => rgb.div(rgb.abs().add(0.5));

  return Fn(() => {
    const coord = uv();
    const pixel = screenCoordinate.xy;
    const texel = vec2(1).div(screenSize).toVar();
    const center = source.sample(coord).toVar();
    const centerGuide = guide(center.rgb).toVar();
    const gradientX = vec2(1.5, 0).mul(texel);
    const gradientY = vec2(0, 1.5).mul(texel);
    const dx = guide(source.sample(coord.add(gradientX)).rgb).sub(guide(source.sample(coord.sub(gradientX)).rgb)).toVar();
    const dy = guide(source.sample(coord.add(gradientY)).rgb).sub(guide(source.sample(coord.sub(gradientY)).rgb)).toVar();

    // Direction dominante du tenseur de structure RGB, y compris aux transitions entre teintes de même luminance.
    const xx = dot(dx, dx).toVar();
    const yy = dot(dy, dy).toVar();
    const xy = dot(dx, dy).toVar();
    const angle = atan(xy.mul(2), xx.sub(yy).add(1e-6)).mul(0.5).toVar();
    const tangent = vec2(sin(angle).negate(), cos(angle));
    const normal = vec2(cos(angle), sin(angle));
    const brush = mx_noise_float(pixel.div(9)).toVar();
    const radius = clamp(min(screenSize.x, screenSize.y).mul(0.019), 5, 18);
    const stroke = tangent.mul(radius.mul(brush.mul(0.4).add(1))).mul(texel).toVar();
    // Projeter une direction fixe rend le décalage invariant si le tenseur inverse le signe de la normale.
    const crossStroke = normal.mul(dot(normal, vec2(0.7, 0.72)));
    const drift = crossStroke.mul(brush.mul(3.4)).mul(texel).toVar();

    const sum = center.rgb.toVar();
    const weights = float(1).toVar();
    for (const offset of [-1, -0.45, 0.45, 1]) {
      const color = source.sample(coord.add(stroke.mul(offset)).add(drift)).rgb.toVar();
      const difference = length(guide(color).sub(centerGuide));
      const weight = smoothstep(0.035, 0.17, difference).oneMinus().toVar();
      sum.addAssign(color.mul(weight));
      weights.addAssign(weight);
    }

    const edge = smoothstep(0.055, 0.25, xx.add(yy).sqrt());
    const luminance = dot(center.rgb, vec3(0.2126, 0.7152, 0.0722)).toVar();
    const highlight = smoothstep(0.85, 2.6, luminance);
    const paintWeight = edge.mul(0.77).max(highlight.mul(0.92)).oneMinus().toVar();
    const painted = mix(center.rgb, sum.div(weights), paintWeight).toVar();
    const grain = interleavedGradientNoise(pixel).sub(0.5);
    const pigment = grain.mul(0.13).add(brush.mul(0.08)).mul(luminance.add(0.018)).mul(paintWeight);
    return vec4(mix(center.rgb, painted.add(pigment).max(0), intensity), center.a);
  })();
}
