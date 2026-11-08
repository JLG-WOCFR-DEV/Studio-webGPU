"""Create reusable vector lettering from local fonts; stylised lettering, not an exact logo trace."""
import bpy,json
from pathlib import Path
root=Path(__file__).resolve().parents[1]
out={}
for key,text,fontpath in [('signature','Maui Jim','C:/Windows/Fonts/segoesc.ttf'),('sport','MJ SPORT','C:/Windows/Fonts/arial.ttf')]:
    c=bpy.data.curves.new(key,'FONT');c.body=text;c.size=1;c.resolution_u=5;c.extrude=.002
    if Path(fontpath).exists():c.font=bpy.data.fonts.load(fontpath)
    ob=bpy.data.objects.new(key,c);bpy.context.collection.objects.link(ob)
    bpy.context.view_layer.objects.active=ob;ob.select_set(True)
    bpy.ops.object.convert(target='MESH');mesh=ob.data;mesh.calc_loop_triangles()
    verts=[tuple(v.co) for v in mesh.vertices];xmin=min(p[0] for p in verts);xmax=max(p[0] for p in verts);ymin=min(p[1] for p in verts);ymax=max(p[1] for p in verts)
    out[key]={'position':[(p[0]-xmin)/(xmax-xmin) if a==0 else (p[1]-ymin)/(xmax-xmin) if a==1 else p[2]/(xmax-xmin) for p in verts for a in range(3)],'index':[i for t in mesh.loop_triangles for i in t.vertices],'aspect':(ymax-ymin)/(xmax-xmin)}
    ob.select_set(False)
dest=root/'src/studio/eyewear-marks.generated.ts'
dest.write_text('// Stylised local-font lettering; regenerate with tools/eyewear-marks.py.\nexport const EYEWEAR_MARKS = '+json.dumps(out,separators=(',',':'))+';\n',encoding='utf-8')
print(dest)
