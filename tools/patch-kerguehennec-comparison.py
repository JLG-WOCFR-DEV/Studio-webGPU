from pathlib import Path
import shutil

root = Path('I:/03_Code/07_Clone/kerguehnnec_15-10-2026_nightly/Kerguehennec-S4-lightmap-pilot-20261101')
module = root / 'app/experiences/bibliotheque/js/vxgi-lightmap-trial.js'
page = root / 'app/experiences/bibliotheque/index.html'
tests = root / 'tests/vxgi-lightmap-trial.test.mjs'
backup = root / 'evidence/before-live-comparison'
backup.mkdir(exist_ok=True)
for p in (module, page, tests):
    target = backup / p.name
    if not target.exists(): shutil.copy2(p, target)

s = module.read_text(encoding='utf-8')
def replace(old, new):
    global s
    assert s.count(old) == 1, old
    s = s.replace(old, new)

replace("const supported = renderer.backend.isWebGPUBackend === true;", "const supported = renderer.backend.isWebGPUBackend === true;\n  const compare = $('vxgiCompare');\n  let enabled = true;")
replace("  function report() {", """  function appliedStrength() { return enabled ? Number($('vxgiBakeStrength').value) / 100 : 0; }
  function setEnabled(value) {
    enabled = Boolean(value);
    if (stage === 'ready') strength(appliedStrength());
    report();
  }
  function report() {""")
replace("ready: `Lumière calculée · ${bindings.length} surfaces · ${(bakeMs / 1000).toFixed(2)} s écoulées.`,", "ready: `${enabled ? 'Avec' : 'Sans'} lightmaps · ${bindings.length} surfaces · même éclairage direct.`,")
replace("    select.disabled = !supported || (mode === 'off' && !available());", """    if (compare) {
      compare.textContent = stage === 'ready' ? (enabled ? 'Désactiver les lightmaps' : 'Activer les lightmaps')
        : ['loading', 'waiting', 'baking', 'settling'].includes(stage) ? 'Calcul des rebonds…'
        : ['stale', 'paused'].includes(stage) ? 'Recalculer les lightmaps' : 'Activer les lightmaps';
      compare.setAttribute('aria-pressed', String(stage === 'ready' && enabled));
      compare.disabled = !supported || !available() || ['loading', 'waiting', 'baking', 'settling'].includes(stage);
      compare.title = text;
    }
    select.disabled = !supported || (mode === 'off' && !available());""")
replace("    mode = value; select.value = value;", "    enabled = true; mode = value; select.value = value;")
replace("  listen(select, 'change', () => void setMode(select.value));", """  if (compare) listen(compare, 'click', () => {
    if (stage === 'ready') setEnabled(!enabled);
    else if (mode === 'off') void setMode('quick');
    else if (stage === 'stale' || stage === 'paused') { enabled = true; invalidate(performance.now(), true); report(); }
  });
  listen(select, 'change', () => void setMode(select.value));""")
s = s.replace("strength(Number($('vxgiBakeStrength').value) / 100)", 'strength(appliedStrength())')
replace('    setMode,', '    setMode, setEnabled,')
replace("intensity: stage === 'ready' ? Number($('vxgiBakeStrength').value) / 100 : 0", "enabled, intensity: stage === 'ready' ? appliedStrength() : 0")
module.write_text(s, encoding='utf-8')
s = page.read_text(encoding='utf-8')
replace('    <div id="toolbar" role="toolbar" aria-label="Modes d\'affichage">', '''    <div id="toolbar" role="toolbar" aria-label="Modes d'affichage">
      <button id="vxgiCompare" type="button" aria-pressed="false" disabled title="Comparer uniquement les rebonds sur les murs, à éclairage identique">Activer les lightmaps</button>''')
page.write_text(s, encoding='utf-8')
s = tests.read_text(encoding='utf-8')
replace("dataset:{},textContent:''", "dataset:{},textContent:'',setAttribute(k,v){this[k]=v;}")
s += '''
test('before/after keeps the atlas, chosen strength and direct lighting without rebaking',async()=>{
  const f=setup();await bake(f);await f.settle();
  const geometry=f.receiver.geometry,map=f.receiver.material.lightMap;
  const control=f.controls.get('vxgiCompare');
  for(let i=0;i<3;i++){
    control.dispatchEvent(new Event('click'));
    assert.equal(f.api.state.enabled,false);assert.equal(f.receiver.material.lightMapIntensity,0);
    f.controls.get('vxgiBakeStrength').value='75';
    f.controls.get('vxgiBakeStrength').dispatchEvent(new Event('input'));
    assert.equal(f.receiver.material.lightMapIntensity,0);
    control.dispatchEvent(new Event('click'));
    assert.equal(f.receiver.material.lightMapIntensity,.75);
    assert.equal(f.receiver.material.lightMap,map);assert.equal(f.receiver.geometry,geometry);
    assert.equal(f.api.state.completed,1);assert.equal(f.lighting.state.profile,'off');
  }
  f.change();f.step();assert.equal(f.api.state.stage,'stale');
  f.api.setEnabled(true);assert.equal(f.receiver.material.lightMapIntensity,0);
  f.api.dispose();
});
'''
tests.write_text(s, encoding='utf-8')
print('Comparison button added only to ' + str(root))
