import { PhysicalLightingModel, type Node, type NodeBuilder } from 'three/webgpu';
import { cross, diffuseColor, dot, float, length, max, mix, normalize, positionView, transmission } from 'three/tsl';

/** Radiance diffractée pour une source. La couleur inclut déjà son atténuation et son ombre. */
export type FoilDirect = (direction: Node<'vec3'>, radiance: Node<'vec3'>, angularRadius: Node<'float'>) => Node<'vec3'>;

/** Spéculaire PBR et diffraction directe pour le verre imprimé et les objets opaques. */
export class FoilLightingModel extends PhysicalLightingModel {
  constructor(
    clearcoat: boolean,
    sheen: boolean,
    iridescence: boolean,
    anisotropy: boolean,
    private readonly foilDirect: FoilDirect | null = null,
  ) {
    super(clearcoat, sheen, iridescence, anisotropy, /* transmission */ false, /* dispersion */ false);
  }

  override direct(data: Parameters<PhysicalLightingModel['direct']>[0], builder: NodeBuilder): void {
    super.direct(data, builder);
    if (this.foilDirect) {
      (data.reflectedLight.directSpecular as Node<'vec3'>).addAssign(this.foilDirect(data.lightDirection as Node<'vec3'>, data.lightColor as Node<'vec3'>, float(0)));
    }
  }

  override directRectArea(data: Parameters<PhysicalLightingModel['directRectArea']>[0], builder: NodeBuilder): void {
    super.directRectArea(data, builder);
    if (!this.foilDirect) return;
    const ray = (data.lightPosition as Node<'vec3'>).sub(positionView);
    const distance = max(length(ray), 1e-5);
    const direction = ray.div(distance);
    const panel = cross(data.halfWidth as Node<'vec3'>, data.halfHeight as Node<'vec3'>);
    // Le panneau émet vers -Z local. Son aire projetée détermine l'angle solide et la largeur des bandes.
    const projected = max(dot(panel, direction), 0).mul(4);
    const solidAngle = projected.div(distance.mul(distance)).min(2 * Math.PI);
    const radius = solidAngle.div(Math.PI).sqrt().atan();
    (data.reflectedLight.directSpecular as Node<'vec3'>).addAssign(this.foilDirect(normalize(direction), (data.lightColor as Node<'vec3'>).mul(solidAngle), radius));
  }
}

/**
 * Remplace la transmission native de Three par le fond réfracté du Studio.
 * LightsNode combine ensuite le fond transmis et le spéculaire avec les mêmes conventions d'alpha.
 */
export class GlassLightingModel extends FoilLightingModel {
  constructor(clearcoat: boolean, sheen: boolean, iridescence: boolean, anisotropy: boolean,
    private readonly buildBackdrop: () => Node<'vec4'>, foilDirect: FoilDirect | null = null) {
    super(clearcoat, sheen, iridescence, anisotropy, foilDirect);
  }

  override start(builder: NodeBuilder): void {
    const context = builder.context as { backdrop: Node | null; backdropAlpha: Node | null;
      glassBackdropOutput?: Node<'vec4'>; resolveGlassBackdrop?: (value: Node<'vec4'>) => Node<'vec4'> };
    const computed = this.buildBackdrop();
    const backdrop = context.resolveGlassBackdrop ? context.resolveGlassBackdrop(computed) : computed;
    context.glassBackdropOutput?.assign(backdrop);
    context.backdrop = backdrop;
    context.backdropAlpha = transmission;
    diffuseColor.a.mulAssign(mix(float(1.0), backdrop.a, transmission));
    super.start(builder);
  }
}
