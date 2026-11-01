// Résolution explicite entre PR #35228 et la correction TRAA fusionnée #35299.
// L'ancienne branche SSR échange les textures entre cibles : le cache de render pass garde alors
// des vues détruites au resize. On reprend l'échange des cibles et la profondeur séparée de #35299.
export function integrateTRAASwap(source, merged) {
  const replace = (before, after) => {
    if (!source.includes(before)) throw new Error(`TRAA preview : motif absent ${before.slice(0, 70)}`);
    source = source.replace(before, after);
  };
  replace('depthBuffer: false, type: HalfFloatType, depthTexture: new DepthTexture()', 'depthBuffer: false, type: HalfFloatType');
  replace("this._resolveRenderTarget.texture.name = 'TRAANode.resolve';", "this._resolveRenderTarget.texture.name = 'TRAANode.resolve';\n\n\t\tthis._previousDepthRenderTarget = new RenderTarget( 1, 1, { depthBuffer: false, depthTexture: new DepthTexture(), count: 0 } );\n\t\tthis._previousDepthRenderTarget.depthTexture.name = 'TRAANode.previousDepth';");
  source = source.replaceAll('this._historyRenderTarget.depthTexture', 'this._previousDepthRenderTarget.depthTexture');
  const sizeCode = merged.slice(merged.indexOf('\t\tconst previousDepthTexture ='), merged.indexOf('\n\t\tthis._invSize.value.set'));
  replace('\t\tthis._invSize.value.set', `${sizeCode}\n\t\tthis._invSize.value.set`);
  const start = source.indexOf('\t\t// swap history instead of copying');
  const end = source.indexOf('\n\t\t// every time when the dimensions change', start);
  const swapStart = merged.indexOf('\t\t// swap history and resolve');
  const swapEnd = merged.indexOf('\n\t\t// every time when the dimensions change', swapStart);
  if (Math.min(start, end, swapStart, swapEnd) < 0) throw new Error('TRAA preview : échange absent');
  source = source.slice(0, start) + merged.slice(swapStart, swapEnd) + source.slice(end);
  replace('\t\tthis._resolveRenderTarget.dispose();', '\t\tthis._resolveRenderTarget.dispose();\n\t\tthis._previousDepthRenderTarget.dispose();');
  return source;
}
