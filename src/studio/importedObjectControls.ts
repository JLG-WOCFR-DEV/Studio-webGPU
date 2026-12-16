import { importGLB, OBJECT_SAMPLES, objectSample, type ImportedObject, type ObjectSample } from './importedObjects.js';
import { OBJECT_FOILS, type ObjectFoil, type ObjectFoilLook } from './objectFoil.js';
import { ObjectLibrary, type SavedModel, type SavedObject } from './importedObjectLibrary.js';
import { importStamp, type StampSettings } from './foilStamp.js';
import { importVolumeSubject } from './volumeSubject.js';
import { mountHoloCardPanel } from './holoCardControls.js';
import { DEFAULT_PART_RELIEF, type PartRelief } from './partRelief.js';
import { mountReliefPicker } from './reliefPicker.js';
import { loadMaterialX, type MaterialXDocument } from './materialxImport.js';

const VARIANTS: Partial<Record<ObjectFoil, readonly string[]>> = {
  holo: ['Parallèle', 'Concentrique', 'Radial'],
  emboss: ['En relief', 'En creux'],
  volume: ['Saturne · réflexion', 'Saturne · arc-en-ciel', 'Rose des vents · réflexion', 'Rose des vents · arc-en-ciel'],
};
/** Reflets d'un objet : studio de la page, bandes « prismes » dans le décor gardé ou sur fond sombre. */
export type ObjectLight = 'studio' | 'prismes' | 'prismes-sombre';
const ACTIVE_OBJECT_KEY = 'studio.imported-object';

function activeObjectID(id?: string | null): string | null {
  try {
    if (id === undefined) return localStorage.getItem(ACTIVE_OBJECT_KEY);
    if (id === null) localStorage.removeItem(ACTIVE_OBJECT_KEY);
    else localStorage.setItem(ACTIVE_OBJECT_KEY, id);
  } catch { /* The library itself remains available if localStorage is disabled. */ }
  return null;
}

export function mountImportedObjects(socle: number, events: {
  mount(asset: ImportedObject, sample?: ObjectSample): void; unmount(): void; changed(): void;
  /** Reflets de l'objet : studio de la page ou studio « prismes ». */
  light(asset: ImportedObject, choice: ObjectLight): void;
}) {
  const get = <T extends HTMLElement>(id: string) => document.getElementById(`asset-${id}`) as T;
  const file = get<HTMLInputElement>('file'), sample = get<HTMLSelectElement>('sample');
  const part = get<HTMLSelectElement>('part'), finish = get<HTMLSelectElement>('finish'), variant = get<HTMLSelectElement>('variant');
  const angle = get<HTMLInputElement>('angle'), scale = get<HTMLInputElement>('scale'), size = get<HTMLInputElement>('size');
  const panel = get('options'), name = get('name'), status = get('status');
  const librarySelect = get<HTMLSelectElement>('library'), save = get<HTMLButtonElement>('save');
  const library = new ObjectLibrary();
  const stock = get<HTMLSelectElement>('stock'), metal = get<HTMLSelectElement>('metal');
  const art = get<HTMLInputElement>('art'), depth = get<HTMLInputElement>('depth');
  const volumeFile = get<HTMLInputElement>('volume-file'), volumeName = get('volume-name');
  let selectedLook: ObjectFoilLook | null = null;
  let artRequest = 0;
  let preparingVolume = false, preparingRelief = false, preparingMaterialX = false;
  let asset: ImportedObject | null = null;
  let unmountCard: (() => void) | null = null;
  const cardPanel = get('card'), light = get<HTMLSelectElement>('light'), gltfVariant = get<HTMLSelectElement>('gltf-variant');
  type Source = { model: SavedModel; id: string | null };
  let source: Source | null = null;
  let request = 0;
  let revision = 0, savedRevision = -1;
  let saving = false;
  const byPart = new Option('Finitions par pièce', 'by-part');
  byPart.disabled = true;
  byPart.hidden = true;
  finish.add(byPart);
  for (const [id, label] of OBJECT_SAMPLES) sample.add(new Option(label, id));
  for (const [id, label] of OBJECT_FOILS) finish.add(new Option(label, id));

  const reliefSection = get('relief'), reliefNote = get('relief-note'), reliefRoot = get('relief-picker');
  const strength = get<HTMLInputElement>('relief-strength'), tiling = get<HTMLInputElement>('relief-tiling');
  const layer = get<HTMLSelectElement>('relief-layer'), invert = get<HTMLInputElement>('relief-invert');
  const selectedPart = () => part.selectedIndex >= 0 ? Number(part.value) : -1;

  // Matière MaterialX de la pièce choisie (« Tout l’objet » : celle de la première pièce).
  const mtlxFile = get<HTMLInputElement>('mtlx-file'), mtlxRemove = get<HTMLButtonElement>('mtlx-remove');
  const mtlxChoice = get<HTMLSelectElement>('mtlx-choice'), mtlxNote = get('mtlx-note');
  const MTLX_HINT = mtlxNote.textContent ?? '';
  let mtlxDoc: MaterialXDocument | null = null, mtlxRequest = 0;

  function mtlxSummary(doc: MaterialXDocument): string {
    const missing = [...doc.errors, ...doc.warnings].flatMap(m => /Failed to load texture "([^"]+)"/.exec(m)?.[1] ?? [])
      .map(uri => uri.slice(uri.lastIndexOf('/') + 1));
    if (missing.length) return `MaterialX « ${doc.name} » : ${missing.length === 1 ? 'image introuvable' : `${missing.length} images introuvables`} (${missing.join(', ')}). Sélectionnez-les avec le .mtlx, ou choisissez l’archive .mtlx.zip.`;
    const issues = [...doc.errors, ...doc.warnings];
    if (!issues.length) return `MaterialX « ${doc.name} »${doc.materials.size > 1 ? `, ${doc.materials.size} matières` : ''}.`;
    return `MaterialX « ${doc.name} » : ${doc.errors.length} erreur(s), ${doc.warnings.length} avertissement(s). ${issues[0]}`;
  }

  function paintMaterialX() {
    const index = selectedPart();
    const current = asset ? asset.materialX(Math.max(0, index)) : null;
    const any = !!asset && (index < 0 ? asset.parts.some((_, i) => asset!.materialX(i)) : !!current);
    mtlxDoc = current?.doc ?? null;
    asset?.pinMaterialX(mtlxDoc);
    mtlxRemove.hidden = !any;
    const names = mtlxDoc ? [...mtlxDoc.materials.keys()] : [];
    mtlxChoice.replaceChildren(...names.map(n => new Option(n, n)));
    if (current) mtlxChoice.value = current.name;
    get('mtlx-choice-field').hidden = names.length < 2;
    mtlxNote.textContent = mtlxDoc ? mtlxSummary(mtlxDoc) : MTLX_HINT;
  }

  function applyMaterialX(doc: MaterialXDocument | null, name = '') {
    if (!asset || asset.holo) return;
    asset.setMaterialX(selectedPart(), doc ? { doc, name } : null);
    refresh(asset.look(selectedPart()));
    if (selectedPart() < 0) finish.value = byPart.value;
    paintReliefControls();
    paintMaterialX();
    revision++;
    if (source?.id) status.textContent = 'Modifications à enregistrer.';
    updateSave();
    events.changed();
  }

  mtlxFile.addEventListener('change', async () => {
    const chosen = [...mtlxFile.files ?? []];
    mtlxFile.value = '';
    if (!chosen.length || !asset) return;
    const job = ++mtlxRequest, object = asset, objectRequest = request;
    preparingMaterialX = true;
    updateSave();
    mtlxNote.textContent = 'Traduction du document MaterialX…';
    try {
      const doc = await loadMaterialX(chosen);
      if (asset !== object || request !== objectRequest || job !== mtlxRequest) { doc.dispose(); return; }
      applyMaterialX(doc, doc.materials.keys().next().value!);
    } catch (error) {
      if (job === mtlxRequest) mtlxNote.textContent = error instanceof Error ? error.message : 'Document MaterialX illisible.';
    } finally {
      if (job === mtlxRequest) { preparingMaterialX = false; updateSave(); }
    }
  });
  mtlxChoice.addEventListener('change', () => { if (mtlxDoc) applyMaterialX(mtlxDoc, mtlxChoice.value); });
  mtlxRemove.addEventListener('click', () => applyMaterialX(null));
  const readRelief = () => asset?.relief(selectedPart()) ?? DEFAULT_PART_RELIEF;
  let reliefPicker: ReturnType<typeof mountReliefPicker> | undefined;

  function paintReliefControls() {
    const relief = readRelief();
    for (const [input, value] of [[strength, relief.strength], [tiling, relief.tiling]] as const) {
      input.value = String(value);
      const min = Number(input.min), max = Number(input.max);
      input.style.setProperty('--t', String((value - min) / (max - min)));
    }
    get('relief-strength-value').textContent = relief.strength.toFixed(2).replace('.', ',');
    get('relief-tiling-value').textContent = `${relief.tiling.toFixed(1).replace('.', ',')} ×`;
    layer.value = relief.layer;
    invert.checked = relief.invert;
    for (const input of [strength, tiling, layer, invert]) input.disabled = relief.map === 'none';
  }

  function selectReliefPart() {
    const eligible = !!asset && !asset.holo;
    reliefSection.hidden = !eligible || selectedPart() < 0;
    reliefNote.hidden = !eligible || selectedPart() >= 0;
    if (reliefSection.hidden) {
      reliefPicker?.dispose();
      reliefPicker = undefined;
      preparingRelief = false;
      updateSave();
      return;
    }
    if (reliefPicker) reliefPicker.refresh();
    else {
      reliefPicker = mountReliefPicker(reliefRoot, reliefRoot.closest('.opts'), 'asset-relief', {
        read: readRelief,
        select: map => applyRelief({ ...readRelief(), map }),
        remove: () => applyRelief(null),
        import: imported => applyRelief({ ...readRelief(), map: 'custom', imported }),
        busy(pending) { preparingRelief = pending; updateSave(); },
      });
    }
    paintReliefControls();
  }

  function applyRelief(relief: PartRelief | null) {
    const index = selectedPart();
    if (!asset || asset.holo || index < 0) return;
    asset.setRelief(index, relief);
    paintReliefControls();
    revision++;
    if (source?.id) status.textContent = 'Modifications à enregistrer.';
    updateSave();
    events.changed();
  }

  for (const [input, key] of [[strength, 'strength'], [tiling, 'tiling']] as const) {
    let frame = 0;
    const commit = () => {
      cancelAnimationFrame(frame);
      frame = 0;
      const relief = readRelief();
      if (relief.map !== 'none' && relief[key] !== input.valueAsNumber) applyRelief({ ...relief, [key]: input.valueAsNumber });
    };
    input.addEventListener('input', () => {
      if (!input.matches(':active')) { commit(); return; }
      if (frame) return;
      const current = asset, index = selectedPart();
      frame = requestAnimationFrame(() => {
        frame = 0;
        if (current === asset && index === selectedPart()) commit();
      });
    });
    input.addEventListener('change', commit);
  }
  layer.addEventListener('change', () => applyRelief({ ...readRelief(), layer: layer.value === 'varnish' ? 'varnish' : 'foil' }));
  invert.addEventListener('change', () => applyRelief({ ...readRelief(), invert: invert.checked }));

  function refresh(look: ObjectFoilLook | null) {
    selectedLook = look;
    artRequest++;
    preparingVolume = false;
    updateSave();
    finish.value = look?.finish ?? '';
    let variants = look ? VARIANTS[look.finish] ?? [] : [];
    if (look?.finish === 'volume' && look.subject) variants = [...variants, 'Sujet importé · réflexion', 'Sujet importé · arc-en-ciel'];
    variant.replaceChildren(...variants.map((label, i) => new Option(label, String(i))));
    variant.value = String(look?.variant ?? 0);
    get('variant-field').hidden = variants.length === 0;
    get('pattern-field').hidden = !look || (look.finish === 'emboss' && look.stamp?.metal !== 'prism');
    angle.value = String(look?.angle ?? 0);
    scale.value = String(look?.scale ?? 1);
    get('stamp').hidden = look?.finish !== 'emboss';
    get('volume').hidden = look?.finish !== 'volume';
    get('engine-comparison').hidden = look?.finish !== 'volume' && !source?.model.glb;
    volumeName.textContent = look?.subject?.name ?? '';
    if (look?.finish === 'emboss') {
      stock.value = look.stamp?.paper ? 'paper' : 'metal';
      metal.value = look.stamp?.metal ?? 'gold';
      depth.value = String(look.stamp?.depthMM ?? .24);
      get('art-name').textContent = look.stamp?.artwork?.name ?? 'Rosette';
      get<HTMLButtonElement>('rosette').disabled = !look.stamp?.artwork;
    }
  }

  function updateSave() {
    save.hidden = !source;
    save.disabled = saving || preparingVolume || preparingRelief || preparingMaterialX || revision === savedRevision;
    save.textContent = saving ? 'Enregistrement…' : source?.id ? 'Mettre à jour l’objet' : 'Enregistrer l’objet';
  }

  async function refreshLibrary() {
    const entries = await library.list();
    const names = new Intl.DateTimeFormat('fr', { dateStyle: 'short', timeStyle: 'medium' });
    librarySelect.replaceChildren(new Option('Choisir un objet…', ''), ...entries.map(({ id, name, updatedAt }) =>
      new Option(entries.some(e => e.name === name && e.id !== id) ? `${name} · ${names.format(updatedAt)}` : name, id)));
    get('library-field').hidden = entries.length === 0;
  }

  function install(next: ImportedObject, example?: ObjectSample, imported?: Source) {
    unmountCard?.(); unmountCard = null;
    asset?.dispose();
    asset = next;
    source = imported ?? (example === 'medaillon' ? { model: { sample: example }, id: null } : null);
    revision++;
    savedRevision = source?.id ? revision : -1;
    activeObjectID(source?.id ?? null);
    events.mount(next, example);
    gltfVariant.replaceChildren(new Option('Par défaut', '-1'), ...next.variantNames.map((n, i) => new Option(n, String(i))));
    gltfVariant.value = String(next.variant);
    get('gltf-variant-field').hidden = next.variantNames.length === 0;
    light.value = example === 'carte-holo' ? 'prismes-sombre' : example === 'matieres' ? 'prismes' : 'studio';
    events.light(next, light.value as ObjectLight);
    name.textContent = next.name;
    panel.hidden = false;
    size.value = String(next.sizeMM);
    part.replaceChildren(new Option('Tout l’objet', '-1'), ...next.parts.map((p, i) => new Option(p.name, String(i))));
    const first = example === 'medaillon' ? next.parts.findIndex(p => p.name === 'Sceau volumétrique') : 0;
    part.value = String(Math.max(0, first));
    refresh(next.look(Number(part.value)));
    selectReliefPart();
    mtlxRequest++;
    preparingMaterialX = false;
    paintMaterialX();
    status.textContent = `${next.parts.length} ${next.parts.length === 1 ? 'pièce' : 'pièces'}${source?.id ? ' · objet sauvegardé' : ''}`;
    // Carte holographique : son volet remplace les finitions par pièce.
    panel.classList.toggle('holo-mode', !!next.holo);
    if (next.holo) {
      next.holo.onReshape = events.changed;
      unmountCard = mountHoloCardPanel(cardPanel, next.holo, () => { next.refreshEnvironment(); events.changed(); });
      status.textContent = 'Carte de 63 × 88 mm.';
    }
    updateSave();
  }

  async function openSaved(id: string) {
    const job = ++request;
    status.textContent = 'Ouverture de l’objet sauvegardé…';
    let next: ImportedObject | undefined;
    try {
      const record = await library.get(id);
      if (request !== job) return;
      if (!record) {
        if (activeObjectID() === id) activeObjectID(null);
        await refreshLibrary();
        throw new Error('Cet objet a disparu de la bibliothèque locale.');
      }
      const model: SavedModel = record.sample ? { sample: record.sample } : { glb: record.glb };
      next = model.sample ? objectSample(model.sample, socle)
        : await importGLB(new File([model.glb], record.name, { type: 'model/gltf-binary' }), socle);
      if (request !== job) return;
      if (record.looks.length !== next.parts.length) throw new Error('Les pièces sauvegardées ne correspondent plus au modèle.');
      next.setSizeMM(record.sizeMM);
      if (record.variant !== undefined) next.setVariant(record.variant);
      record.looks.forEach((look, i) => { if (look || next!.look(i)) next!.setLook(i, look); });
      if (Array.isArray(record.reliefs) && record.reliefs.length === next.parts.length) {
        record.reliefs.forEach((relief, i) => { if (relief) next!.setRelief(i, relief); });
      }
      if (Array.isArray(record.materialX) && record.materialX.length === next.parts.length) {
        // Un même document posé sur plusieurs pièces n'est traduit qu'une fois (mêmes fichiers dans l'enregistrement).
        const docs = new Map<readonly File[], Promise<MaterialXDocument>>();
        for (const [i, saved] of record.materialX.entries()) {
          if (!saved) continue;
          if (!docs.has(saved.files)) docs.set(saved.files, loadMaterialX(saved.files));
          const doc = await docs.get(saved.files)!;
          if (request !== job) { for (const d of docs.values()) void d.then(x => x.dispose(), () => {}); return; }
          if (doc.materials.has(saved.material)) next.setMaterialX(i, { doc, name: saved.material });
        }
        // Un document dont la matière a disparu n'est tenu par aucune pièce : libéré tout de suite.
        for (const d of docs.values()) { const doc = await d; next.pinMaterialX(doc); next.pinMaterialX(null); }
      }
      install(next, model.sample, { model, id });
      next = undefined;
    } catch (error) {
      if (request === job) status.textContent = error instanceof Error ? error.message : 'Impossible de rouvrir l’objet.';
    } finally {
      next?.dispose();
    }
  }

  librarySelect.addEventListener('change', () => {
    const id = librarySelect.value;
    librarySelect.value = '';
    if (id) void openSaved(id);
  });
  save.addEventListener('click', () => {
    if (!asset || !source || save.disabled) return;
    const current = asset, currentSource = source, currentRevision = revision;
    const reliefs = current.parts.map((_, i) => current.relief(i));
    const materialX = current.parts.map((_, i) => {
      const choice = current.materialX(i);
      return choice ? { files: choice.doc.files, material: choice.name } : null;
    });
    const record: SavedObject = {
      id: currentSource.id ?? crypto.randomUUID(),
      name: current.name,
      ...currentSource.model,
      sizeMM: current.sizeMM,
      ...(current.variant >= 0 ? { variant: current.variant } : {}),
      looks: current.parts.map((_, i) => current.look(i)),
      ...(reliefs.some(Boolean) ? { reliefs } : {}),
      ...(materialX.some(Boolean) ? { materialX } : {}),
      updatedAt: Date.now(),
    };
    saving = true;
    updateSave();
    void library.save(record).then(() => {
      if (asset === current) {
        currentSource.id = record.id;
        activeObjectID(record.id);
        savedRevision = currentRevision;
        status.textContent = revision === savedRevision ? 'Objet sauvegardé sur cet appareil.' : 'Modifications à enregistrer.';
      }
      void refreshLibrary().catch(() => {
        if (asset === current) status.textContent = 'Objet sauvegardé. La liste locale n’a pas pu être actualisée.';
      });
    }).catch((error: unknown) => {
      if (asset === current) status.textContent = error instanceof DOMException && error.name === 'QuotaExceededError'
        ? 'Stockage du navigateur plein. Les réglages précédemment sauvegardés restent disponibles.'
        : 'Impossible d’enregistrer cet objet dans le stockage du navigateur.';
    }).finally(() => { saving = false; updateSave(); });
  });

  void refreshLibrary().then(() => {
    if (request !== 0) return;
    const id = activeObjectID();
    if (id) void openSaved(id);
  }).catch(() => {
    if (request === 0) status.textContent = 'Bibliothèque locale indisponible dans ce navigateur.';
  });

  file.addEventListener('change', () => {
    const chosen = file.files?.[0];
    file.value = '';
    if (!chosen) return;
    const id = ++request;
    status.textContent = 'Chargement du GLB…';
    void importGLB(chosen, socle).then(next => {
      if (request === id) install(next, undefined, { model: { glb: chosen }, id: null }); else next.dispose();
    }).catch((error: unknown) => {
      if (request === id) status.textContent = error instanceof Error ? error.message : 'Import GLB impossible.';
    });
  });
  sample.addEventListener('change', () => {
    const value = sample.value;
    sample.value = '';
    if (!value) return;
    ++request;
    install(objectSample(value as ObjectSample, socle), value as ObjectSample);
  });
  gltfVariant.addEventListener('change', () => {
    if (!asset) return;
    asset.setVariant(Number(gltfVariant.value));
    refresh(asset.look(Number(part.value)));
    paintMaterialX();
    revision++;
    if (source?.id) status.textContent = 'Modifications à enregistrer.';
    updateSave();
    events.changed();
  });
  light.addEventListener('change', () => { if (asset) events.light(asset, light.value as ObjectLight); });
  get('close').addEventListener('click', () => {
    ++request;
    unmountCard?.(); unmountCard = null;
    panel.classList.remove('holo-mode');
    asset?.dispose();
    asset = null;
    source = null;
    selectReliefPart();
    mtlxRequest++;
    preparingMaterialX = false;
    paintMaterialX();
    activeObjectID(null);
    panel.hidden = true;
    status.textContent = '';
    updateSave();
    events.unmount();
  });
  part.addEventListener('change', () => {
    refresh(asset?.look(Number(part.value)) ?? null);
    if (part.value === '-1') finish.value = byPart.value;
    selectReliefPart();
    paintMaterialX();
  });
  function apply(look: ObjectFoilLook | null) {
    if (!asset) return;
    asset.setLook(Number(part.value), look);
    refresh(look);
    revision++;
    if (source?.id) status.textContent = 'Modifications à enregistrer.';
    updateSave();
    events.changed();
  }
  finish.addEventListener('change', () => {
    apply(finish.value ? { finish: finish.value as ObjectFoil, angle: 0, scale: 1, variant: 0 } : null);
  });
  for (const el of [angle, scale, variant]) el.addEventListener('change', () => {
    if (!finish.value || finish.value === byPart.value) return;
    apply({ ...selectedLook, finish: finish.value as ObjectFoil, angle: Math.max(-360, Math.min(360, angle.valueAsNumber || 0)),
      scale: Math.max(0.25, Math.min(4, scale.valueAsNumber || 1)), variant: Number(variant.value) });
  });
  function changeStamp(change: Partial<StampSettings>) {
    if (selectedLook?.finish === 'emboss') apply({ ...selectedLook, stamp: { ...selectedLook.stamp, ...change } });
  }
  stock.addEventListener('change', () => changeStamp({ paper: stock.value === 'paper' }));
  metal.addEventListener('change', () => changeStamp({ metal: metal.value as StampSettings['metal'] }));
  depth.addEventListener('change', () => {
    const value = depth.valueAsNumber;
    if (Number.isFinite(value)) changeStamp({ depthMM: Math.max(0, Math.min(1, value)) });
    else depth.value = String(selectedLook?.stamp?.depthMM ?? .24);
  });
  get('rosette').addEventListener('click', () => changeStamp({ artwork: undefined }));
  art.addEventListener('change', async () => {
    const chosen = art.files?.[0], job = ++artRequest, object = asset, objectRequest = request;
    art.value = '';
    if (!chosen || !asset) return;
    const stillSelected = () => asset === object && request === objectRequest && artRequest === job;
    try {
      const artwork = await importStamp(chosen);
      if (stillSelected()) changeStamp({ artwork });
    } catch {
      if (stillSelected()) status.textContent = 'Motif illisible ou vide. Choisissez un PNG ou un SVG transparent, ou un motif sombre sur fond blanc.';
    }
  });
  volumeFile.addEventListener('change', async () => {
    const file = volumeFile.files?.[0];
    volumeFile.value = '';
    if (!file || selectedLook?.finish !== 'volume') return;
    const look = selectedLook, job = ++artRequest, objectRequest = request;
    preparingVolume = true;
    updateSave();
    volumeName.textContent = 'Préparation du volume…';
    const current = () => objectRequest === request && job === artRequest;
    try {
      const subject = await importVolumeSubject(file);
      if (current()) {
        status.textContent = 'Sujet importé.';
        apply({ ...look, subject, variant: 4 + (look.variant % 2) });
      }
    } catch (error) {
      if (current()) status.textContent = error instanceof Error ? error.message : 'Impossible de convertir le sujet.';
    } finally {
      if (job === artRequest) {
        preparingVolume = false;
        volumeName.textContent = selectedLook?.subject?.name ?? '';
        updateSave();
      }
    }
  });
  size.addEventListener('change', () => {
    if (!asset) return;
    asset.setSizeMM(size.valueAsNumber);
    size.value = String(asset.sizeMM);
    revision++;
    if (source?.id) status.textContent = 'Modifications à enregistrer.';
    updateSave();
    events.changed();
  });
}
