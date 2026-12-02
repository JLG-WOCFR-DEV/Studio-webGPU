/**
 * Groups consecutive submissions during a synchronous image render. Queue writes,
 * readbacks and Three resource destruction are barriers: submit everything before
 * them so a reused uniform buffer can never change an earlier draw's inputs.
 * Hooks belong to this queue/backend instance and are removed before returning.
 */
const batches = new WeakMap();
export function createSubmissionBatch(renderer) {
  const backend = renderer.backend, queue = backend.device?.queue;
  if (!backend.isWebGPUBackend || !queue) return draw => draw();
  const cached = batches.get(backend);
  if (cached?.queue === queue) return cached.render;
  let active = false, paused = false, disabled = false, pending = [];
  const submit = queue.submit;
  const flush = () => {
    if (!pending.length) return;
    const commands = pending; pending = [];
    submit.call(queue, commands);
  };
  const entries = [];
  function intercept(owner, name, wrapper) {
    const original = owner[name];
    if (typeof original !== 'function') return;
    entries.push({ owner, name, wrapper: wrapper(original) });
  }
  intercept(queue, 'submit', original => function(commands) {
    if (!paused && this === queue) pending.push(...commands);
    else { flush(); original.call(this, commands); }
  });
  for (const name of ['writeBuffer', 'writeTexture', 'copyExternalImageToTexture', 'onSubmittedWorkDone']) {
    intercept(queue, name, original => function(...args) { flush(); return original.apply(this, args); });
  }
  // These operations may destroy resources or start mapAsync before returning.
  for (const name of ['destroyTexture', 'destroyUniformBuffer', 'destroyAttribute', 'destroyCanvasTarget',
    'copyTextureToBuffer', 'getArrayBufferAsync', 'initTimestampQuery', 'resolveTimestampsAsync', 'resolveOccludedAsync', 'dispose']) {
    intercept(backend, name, original => function(...args) {
      // Ordinary timestamp allocation records no commands. On pool rollover it
      // submits a copy and calls mapAsync directly. Let that submit flush earlier
      // passes and run immediately, before the result buffer becomes unavailable.
      if (name !== 'initTimestampQuery') flush();
      const previous = paused; paused = true;
      try { return original.apply(this, args); } finally { paused = previous; }
    });
  }
  const render = draw => {
    if (active || disabled) return draw();
    const installed = [];
    const restore = () => {
      for (const { entry, descriptor } of installed.reverse()) {
        if (descriptor) Object.defineProperty(entry.owner, entry.name, descriptor);
        else delete entry.owner[entry.name];
      }
    };
    try {
      for (const entry of entries) {
        const descriptor = Object.getOwnPropertyDescriptor(entry.owner, entry.name);
        Object.defineProperty(entry.owner, entry.name, { value: entry.wrapper, writable: true, configurable: true });
        installed.push({ entry, descriptor });
      }
    } catch {
      restore(); disabled = true; return draw();
    }
    active = true;
    try { return draw(); }
    finally {
      try { flush(); }
      finally { active = false; paused = false; restore(); }
    }
  };
  batches.set(backend, { queue, render });
  return render;
}
