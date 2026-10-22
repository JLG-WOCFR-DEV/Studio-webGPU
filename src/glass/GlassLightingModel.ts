import { PhysicalLightingModel, type Node, type NodeBuilder } from 'three/webgpu';
import { diffuseColor, float, mix, transmission } from 'three/tsl';

/**
 * Couche épinglée three@0.186.1 (src/nodes/functions/PhysicalLightingModel.js:544–574, branche transmission de
 * start() ; structure inchangée depuis r185, alors aux lignes 484–564).
 *
 * - Le flag `transmission` du parent est FORCÉ à false : la branche native (getIBLVolumeRefraction,
 *   viewportOpaqueMipTexture/viewportMipTexture, alpha natif) n'est jamais construite.
 * - On reproduit exactement sa structure avec un autre nœud de lecture : context.backdrop (vec4),
 *   context.backdropAlpha = transmission, diffuseColor.a *= mix(1, backdrop.a, transmission).
 * - La composition reste celle de LightsNode (mix(totalDiffuse, backdrop, backdropAlpha) + spéculaire) :
 *   une seule pondération Fresnel, une seule absorption, une seule teinte, un seul alpha.
 * - super.start() est appelé en dernier : en r186 il prépare aussi le DFG partagé et la compensation
 *   multi-diffusion du spéculaire direct (Turquin), dont hérite le verre comme le natif.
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
