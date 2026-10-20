import { PhysicalLightingModel, type Node, type NodeBuilder } from 'three/webgpu';
import { diffuseColor, float, mix, transmission } from 'three/tsl';

/**
 * Couche épinglée three@0.185.1 (src/nodes/functions/PhysicalLightingModel.js:484–564).
 *
 * - Le flag `transmission` du parent est FORCÉ à false : la branche native (getIBLVolumeRefraction,
 *   viewportOpaqueMipTexture/viewportMipTexture, alpha natif) n'est jamais construite.
 * - On reproduit exactement sa structure avec un autre nœud de lecture : context.backdrop (vec4),
 *   context.backdropAlpha = transmission, diffuseColor.a *= mix(1, backdrop.a, transmission).
 * - La composition reste celle de LightsNode (mix(totalDiffuse, backdrop, backdropAlpha) + spéculaire) :
 *   une seule pondération Fresnel, une seule absorption, une seule teinte, un seul alpha.
 */
export class GlassLightingModel extends PhysicalLightingModel {
  private readonly buildBackdrop: () => Node<'vec4'>;

  constructor(
    clearcoat: boolean,
    sheen: boolean,
    iridescence: boolean,
    anisotropy: boolean,
    buildBackdrop: () => Node<'vec4'>,
  ) {
    super(clearcoat, sheen, iridescence, anisotropy, /* transmission */ false, /* dispersion */ false);
    this.buildBackdrop = buildBackdrop;
  }

  override start(builder: NodeBuilder): void {
    const backdrop = this.buildBackdrop();
    const context = builder.context as { backdrop: Node | null; backdropAlpha: Node | null };
    context.backdrop = backdrop;
    context.backdropAlpha = transmission;
    diffuseColor.a.mulAssign(mix(float(1.0), backdrop.a, transmission));
    super.start(builder);
  }
}
