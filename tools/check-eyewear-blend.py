"""Cold-open the delivered blend with Blender -b <file> --python this_script."""
import bpy, json, math, hashlib
from pathlib import Path

out=Path(__file__).resolve().parents[1]/'sources/maui-jim-v4'
scene=bpy.data.scenes['Maui Jim — quatre études photographiques']
specs=json.loads((out/'specifications.json').read_text(encoding='utf8'))
results=[]
for spec in specs['models']:
    collection=bpy.data.collections[spec['label']]
    objects=list(collection.objects)
    assert 6 <= len(objects) <= 10
    assert all(o.type=='MESH' and not o.hide_render for o in objects)
    for ob in objects:
        assert len(ob.data.vertices)>0 and len(ob.data.polygons)>0
        assert all(math.isfinite(v) for p in ob.data.vertices for v in p.co)
        assert len(ob.data.materials)==1
        assert len(ob.data.uv_layers)==1
    colors=[ob for ob in objects if len(ob.data.color_attributes)]
    if spec['kind']=='aviator':
        assert len(colors)==2
        assert all(ob.data.color_attributes['Color'].domain=='POINT' for ob in colors)
    results.append({'id':spec['id'],'objects':len(objects),'vertices':sum(len(o.data.vertices) for o in objects),'coloredParts':len(colors)})
blend=Path(bpy.data.filepath)
assert blend.name=='Maui-Jim-collection-v4.blend'
assert scene.unit_settings.system=='METRIC'
report={'passed':True,'file':blend.name,'sha256':hashlib.sha256(blend.read_bytes()).hexdigest(),'models':results}
(out/'cold-reopen-validation.json').write_text(json.dumps(report,indent=2),encoding='utf8')
print(json.dumps(report))

