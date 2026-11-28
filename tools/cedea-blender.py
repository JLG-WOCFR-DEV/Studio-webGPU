"""Editable CEDEA study, headless: blender -b --python tools/cedea-blender.py.
Run node tools/export-cedea.mjs and the CEDEA browser test first (meshes + ink atlases).
Creates a NEW scene; never clears an existing user's scene. Dimensions are photo estimates.
"""
import bpy, bmesh, json, math
from pathlib import Path
from mathutils import Vector

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / 'sources/cedea-v1'
DATA = json.loads((OUT/'models.json').read_text())
RESULTS = json.loads((ROOT/'shots/cedea-v1/results.json').read_text())['results']
S = DATA['estimatedHeightM']
scene = bpy.data.scenes.new('CEDEA — Luxury Water — étude photographique')
bpy.context.window.scene = scene
scene.unit_settings.system = 'METRIC'
scene['source_urls'] = '\n'.join(DATA['sources'])
scene['accuracy'] = 'Reconstruction visuelle. Hauteur 320 mm et épaisseur 1.8 mm estimées; pas un plan industriel. 750 ml indicatif, volume non calibré.'
scene['workflow'] = 'Caméras : Gamme, Face, Profil, Fond. Collection Plans = contours et photos officielles, désactivée au rendu.'
scene.render.engine = 'CYCLES'
scene.cycles.samples = 48
scene.cycles.use_denoising = True
scene.cycles.max_bounces = 16
scene.cycles.transmission_bounces = 12
try:
    prefs=bpy.context.preferences.addons['cycles'].preferences
    prefs.compute_device_type='OPTIX';prefs.get_devices()
    gpu=[d for d in prefs.devices if d.type=='OPTIX']
    if gpu:
        for d in prefs.devices:d.use=d in gpu
        scene.cycles.device='GPU'
except Exception as exc:
    print('Cycles CPU fallback:',exc)
scene.render.resolution_x = 1600
scene.render.resolution_y = 1100
scene.render.resolution_percentage = 100
scene.view_settings.exposure = -0.6
scene.world = bpy.data.worlds.new('CEDEA studio world')
scene.world.use_nodes = True
bg = next(n for n in scene.world.node_tree.nodes if n.type == 'BACKGROUND')
bg.inputs['Color'].default_value = (.72,.79,.85,1)
bg.inputs['Strength'].default_value = .35

def collection(name):
    c = bpy.data.collections.new(name); scene.collection.children.link(c); return c

products = collection('CEDEA • quatre variantes')
plans = collection('Plans • références et contours estimés')
plans.hide_render = True
studio = collection('Studio • éclairage et caméras')

def material(name, color, transmission=0, metallic=0, rough=.15, ior=1.5):
    m=bpy.data.materials.new(name); m.use_nodes=True
    p=next(n for n in m.node_tree.nodes if n.type=='BSDF_PRINCIPLED')
    p.inputs['Base Color'].default_value=(*color,1)
    p.inputs['Transmission Weight'].default_value=transmission
    p.inputs['Metallic'].default_value=metallic
    p.inputs['Roughness'].default_value=rough
    p.inputs['IOR'].default_value=ior
    return m

glass=material('Verre clair • IOR 1.50',(.97,.99,1),1,rough=.035)
water=material('Eau claire • IOR 1.333',(.99,1,1),1,rough=.015,ior=1.333)
silver=material('Capsule aluminium brossé',(.65,.70,.76),metallic=.93,rough=.23)
rose=material('Fond Enrosadira • rose',(.65,.015,.095),.68,rough=.10)
blue=material('Fond Enrosadira • bleu',(.008,.29,.62),.68,rough=.10)

def mesh(name, data, mat, parent=None, inflate=1):
    p=data['positions']; verts=[(p[i]*S*inflate,-p[i+2]*S*inflate,p[i+1]*S) for i in range(0,len(p),3)]
    ix=data['indices']; faces=[ix[i:i+3] for i in range(0,len(ix),3)]
    me=bpy.data.meshes.new(name); me.from_pydata(verts,[],faces); me.update()
    uv=me.uv_layers.new(name='UVMap')
    for poly in me.polygons:
        poly.use_smooth=True
        for li in poly.loop_indices:
            vi=me.loops[li].vertex_index; uv.data[li].uv=data['uv'][2*vi:2*vi+2]
    ob=bpy.data.objects.new(name,me); products.objects.link(ob)
    if mat: me.materials.append(mat)
    ob.parent=parent
    return ob

def decal_material(model):
    mat=bpy.data.materials.new(model['id']+' • sérigraphie officielle');mat.use_nodes=True
    nodes=mat.node_tree.nodes;links=mat.node_tree.links
    tex=nodes.new('ShaderNodeTexImage');tex.image=bpy.data.images.load(str(OUT/(model['id']+'-atlas.png')))
    opaque=next(n for n in nodes if n.type=='BSDF_PRINCIPLED')
    opaque.inputs['Roughness'].default_value=.35
    links.new(tex.outputs['Color'],opaque.inputs['Base Color'])
    links.new(tex.outputs['Alpha'],opaque.inputs['Alpha'])
    return mat


def line(name, points, width=.00035):
    curve=bpy.data.curves.new(name,'CURVE');curve.dimensions='3D';curve.bevel_depth=width
    spline=curve.splines.new('POLY');spline.points.add(len(points)-1)
    for p,co in zip(spline.points,points):p.co=(*co,1)
    ob=bpy.data.objects.new(name,curve);plans.objects.link(ob);return ob

for index,model in enumerate(DATA['models']):
    root=bpy.data.objects.new(model['label'],None);products.objects.link(root)
    root.location.x=(index-1.5)*.12;root.rotation_euler.z=-math.atan2(.95,1.35)
    root['estimated_height_mm']=S*1000
    body=mesh(model['id']+' • coque ouverte',model['glass'],glass,root)
    # Remove the synthetic top closure used by the realtime composite-volume renderer.
    bm=bmesh.new();bm.from_mesh(body.data)
    bmesh.ops.remove_doubles(bm,verts=list(bm.verts),dist=1e-6)
    cut=[f for f in bm.faces if all(v.co.z>.965*S for v in f.verts) and f.normal.z>.2]
    bmesh.ops.delete(bm,geom=cut,context='FACES');bm.to_mesh(body.data);bm.free()
    mod=body.modifiers.new('Paroi estimée 1.8 mm','SOLIDIFY');mod.thickness=.0018;mod.offset=-1
    mesh(model['id']+' • capsule à vis',model['cap'],silver,root)
    if model['heel']:mesh(model['id']+' • fond rose sculpté',model['heel'],blue if model['id'].endswith('frizzante') else rose,root)
    mesh(model['id']+' • marquage',model['glass'],decal_material(model),root,1.002)
    # Water is a separate closed volume, inset from the shell, ending below the cap.
    # Follow the same lobes as the glass; a circular volume would intersect the inner shell.
    side=[(max(0,r-.007)*S,y*S) for r,y in model['profile'] if .055<=y<=model['fill']]
    prof=[(0,side[0][1]),*side]
    prof += [(prof[-1][0],model['fill']*S),(0,model['fill']*S)]
    vertices=[];faces=[];n=len(prof);segments=96
    for a in range(segments):
        angle=2*math.pi*a/segments
        for r,z in prof:
            y=z/S;w=math.sin(math.pi*min(1,max(0,y/.86)))
            k=1+(.035 if 'enrosadira' in model['id'] else .055)*w*w*math.cos(3*angle+1.3*y)
            vertices.append((r*k*math.sin(angle),-r*k*math.cos(angle),z))
    for a in range(segments):
        for j in range(n-1):
            k=a*n+j;l=((a+1)%segments)*n+j;faces.append((k,l,l+1,k+1))
    me=bpy.data.meshes.new('Eau');me.from_pydata(vertices,[],faces);me.materials.append(water)
    ob=bpy.data.objects.new(model['id']+' • eau',me);products.objects.link(ob);ob.parent=root
    for p in me.polygons:p.use_smooth=True
    # Orthographic profile drawing, separate from the product scene.
    x=(index-1.5)*.12
    outline=[(x+r*S,.18,z*S) for r,z in model['profile']]+[(x-r*S,.18,z*S) for r,z in reversed(model['profile'])]
    line(model['id']+' • contour estimé',outline)
    line(model['id']+' • hauteur 320 mm estimée',[(x+.05,.18,0),(x+.05,.18,S)])

for i,name in enumerate(['bottiglie-cedea-enrosadira-naturale-frizzante.webp','cedea-8-1ph-famiglia.webp']):
    ob=bpy.data.objects.new('PHOTO OFFICIELLE • '+name,None);plans.objects.link(ob)
    ob.empty_display_type='IMAGE';ob.data=bpy.data.images.load(str(OUT/'references'/name));ob.empty_display_size=.45
    ob.location=((i-.5)*.55,.28,.20);ob.rotation_euler=(math.pi/2,0,0)
    ob['source']='https://cedea.com/images/'+name

def aim(ob,target):ob.rotation_euler=(Vector(target)-ob.location).to_track_quat('-Z','Y').to_euler()
def camera(name,location,target,ortho):
    data=bpy.data.cameras.new(name);data.type='ORTHO';data.ortho_scale=ortho;data.clip_start=.001
    ob=bpy.data.objects.new(name,data);studio.objects.link(ob);ob.location=location;aim(ob,target);return ob
scene.camera=camera('01 • Gamme',(.20,-1,.32),(0,0,.16),.62)
camera('02 • Face orthographique',(0,-1,.16),(0,0,.16),.60)
camera('03 • Profil orthographique',(1,0,.16),(0,0,.16),.48)
camera('04 • Détail du fond rose',(-.18,-.40,.10),(-.18,0,.022),.13)
for name,loc,power,size,target in [('Key',(-.4,-.3,.6),75,.5,(0,0,.15)),('Rim',(.35,.2,.45),100,.4,(0,0,.15)),('Strip',(-.3,.12,.25),45,.3,(0,0,.15))]:
    data=bpy.data.lights.new(name,'AREA');data.energy=power;data.shape='RECTANGLE';data.size=size;data.size_y=size*2
    ob=bpy.data.objects.new(name,data);studio.objects.link(ob);ob.location=loc;aim(ob,target)
bpy.ops.mesh.primitive_plane_add(size=200,location=(0,0,-.0005))
floor=bpy.context.object;floor.name='Fond studio perle';floor.data.materials.append(material('Perle',(.29,.32,.35),rough=.25))
for c in list(floor.users_collection):c.objects.unlink(floor)
studio.objects.link(floor)
scene.render.image_settings.file_format='PNG'
scene.render.filepath=str(OUT/'cedea-gamme-blender.png')
bpy.ops.file.pack_all()
bpy.ops.wm.save_as_mainfile(filepath=str(OUT/'CEDEA-Luxury-Water-v1.blend'))
# Export the product collection only; keep lights, plans and reference photos out of the GLB.
bpy.ops.object.select_all(action='DESELECT')
for ob in products.objects:ob.select_set(True)
export_options = dict(filepath=str(OUT/'CEDEA-Luxury-Water-v1.glb'),use_selection=True,export_apply=True)
export_properties = bpy.ops.export_scene.gltf.get_rna_type().properties
if 'use_active_scene' in export_properties: export_options['use_active_scene']=True
else:
    # Older exporter fallback: clear selections outside this generated scene.
    for other in bpy.data.scenes:
        if other==scene:continue
        for ob in other.objects:ob.select_set(False,view_layer=other.view_layers[0])
bpy.ops.export_scene.gltf(**export_options)
bpy.ops.render.render(write_still=True)
print('CEDEA scene, GLB and render completed')
