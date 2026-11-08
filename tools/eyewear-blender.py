"""Run export-eyewear.mjs first, then Blender -b --python tools/eyewear-blender.py.
New scene, metric meshes, editable named parts, individual GLBs and collection .blend.
"""
import bpy, json, math
from pathlib import Path
from mathutils import Vector
ROOT=Path(__file__).resolve().parents[1]
OUT=ROOT/'sources/maui-jim-v4'
MODELS=json.loads((OUT/'meshes.json').read_text(encoding='utf-8'))
scene=bpy.data.scenes.new('Maui Jim — quatre études photographiques')
bpy.context.window.scene=scene
scene.unit_settings.system='METRIC'
scene['accuracy']='Reconstruction photo, pas un modèle industriel. Cotes et incertitudes dans specifications.json.'
scene.render.engine='CYCLES';scene.cycles.samples=48;scene.cycles.use_denoising=True
scene.view_settings.exposure=-.65
try:
    prefs=bpy.context.preferences.addons['cycles'].preferences
    prefs.compute_device_type='OPTIX';prefs.get_devices()
    for dev in prefs.devices:dev.use=dev.type=='OPTIX'
    scene.cycles.device='GPU'
except Exception:pass
scene.world=bpy.data.worlds.new('Studio neutre');scene.world.use_nodes=True
bg=next(n for n in scene.world.node_tree.nodes if n.type=='BACKGROUND');bg.inputs['Color'].default_value=(.25,.29,.35,1);bg.inputs['Strength'].default_value=.35
def linear(v):return v/12.92 if v<=.04045 else ((v+.055)/1.055)**2.4
def rgba(h):return tuple(linear(int(h[i:i+2],16)/255) for i in (1,3,5))+(1,)
def material(name,params,bronze=False):
    m=bpy.data.materials.new(name);m.use_nodes=True
    bs=next(n for n in m.node_tree.nodes if n.type=='BSDF_PRINCIPLED')
    bs.inputs['Base Color'].default_value=rgba(params['color']);bs.inputs['Roughness'].default_value=params['roughness'];bs.inputs['Metallic'].default_value=params['metalness'];bs.inputs['Transmission Weight'].default_value=params.get('transmission',0);bs.inputs['IOR'].default_value=1.53
    if name.endswith('Verres'):
        bs.inputs['Coat Weight'].default_value=.22 if bronze else .08
        bs.inputs['Coat Roughness'].default_value=.08
        bs.inputs['Specular Tint'].default_value=rgba('#ffffff')
        # Bronze gradient is stored as vertex colour, preserved by glTF as well as the Studio.
    return m
all_objects=[];model_objects=[]
for k,model in enumerate(MODELS):
    spec=model['spec'];col=bpy.data.collections.new(spec['label']);scene.collection.children.link(col);objects=[]
    for part in model['parts']:
        g=part['geometry'];p=g['position'];idx=g['index']
        # Studio +Y up/+Z front -> Blender +Z up/-Y front. Studio 4 units/m -> metres.
        vertices=[(p[i]/4,-p[i+2]/4,p[i+1]/4) for i in range(0,len(p),3)]
        mesh=bpy.data.meshes.new(part['name']);mesh.from_pydata(vertices,[],[idx[i:i+3] for i in range(0,len(idx),3)]);mesh.update()
        uv=mesh.uv_layers.new(name='UVMap')
        for poly in mesh.polygons:
            poly.use_smooth=True
            for li in poly.loop_indices:
                vi=mesh.loops[li].vertex_index;uv.data[li].uv=g['uv'][vi*2:vi*2+2]
        ob=bpy.data.objects.new(spec['sku']+' · '+part['name'],mesh);col.objects.link(ob);mat=material(ob.name,part['material'],spec['kind']=='aviator');mesh.materials.append(mat);objects.append(ob)
        if 'color' in g:
            attr=mesh.color_attributes.new(name='Color',type='FLOAT_COLOR',domain='POINT')
            base=rgba(part['material']['color'])
            for i,c in enumerate(attr.data):c.color=tuple(g['color'][i*3+j]*base[j] for j in range(3))+(1,)
            bs=next(n for n in mat.node_tree.nodes if n.type=='BSDF_PRINCIPLED');vcol=mat.node_tree.nodes.new('ShaderNodeVertexColor');vcol.layer_name='Color'
            mat.node_tree.links.new(vcol.outputs['Color'],bs.inputs['Base Color'])
    bpy.ops.object.select_all(action='DESELECT')
    for ob in objects:ob.select_set(True)
    bpy.context.view_layer.objects.active=objects[0]
    bpy.ops.export_scene.gltf(filepath=str(OUT/(spec['id']+'.glb')),export_format='GLB',use_selection=True,use_active_scene=True,export_yup=True)
    # The GLB keeps a portable PBR approximation. Cycles gets the angle-dependent coating.
    lensmat=objects[0].data.materials[0];nodes=lensmat.node_tree.nodes;links=lensmat.node_tree.links
    bs=next(n for n in nodes if n.type=='BSDF_PRINCIPLED')
    output=next(n for n in nodes if n.type=='OUTPUT_MATERIAL')
    if spec['kind']!='aviator':
        facing=nodes.new('ShaderNodeLayerWeight');facing.inputs['Blend'].default_value=.5
        ramp=nodes.new('ShaderNodeValToRGB');ramp.color_ramp.interpolation='EASE'
        ramp.color_ramp.elements[0].position=.08;ramp.color_ramp.elements[0].color=rgba('#159dc8')
        ramp.color_ramp.elements[1].position=.60;ramp.color_ramp.elements[1].color=rgba('#44318c')
        links.new(facing.outputs['Facing'],ramp.inputs[0]);links.new(ramp.outputs['Color'],bs.inputs['Base Color'])
        bs.inputs['Metallic'].default_value=.78
    absorption=nodes.new('ShaderNodeVolumeAbsorption');absorption.inputs['Color'].default_value=rgba('#a77e55' if spec['kind']=='aviator' else '#737a80');absorption.inputs['Density'].default_value=60 if spec['kind']=='aviator' else 100
    links.new(absorption.outputs[0],output.inputs['Volume'])
    # Four models on one board, each independently editable in its own collection.
    dx=(-.115 if k%2==0 else .115);dy=(-.13 if k<2 else .13)
    for ob in objects:ob.location=(dx,dy,0)
    all_objects+=objects
    model_objects.append((spec,objects,dx,dy))
def area(name,loc,power,size,target=(0,0,0)):
    data=bpy.data.lights.new(name,'AREA');data.energy=power;data.shape='DISK';data.size=size
    ob=bpy.data.objects.new(name,data);scene.collection.objects.link(ob);ob.location=loc;ob.rotation_euler=(Vector(target)-ob.location).to_track_quat('-Z','Y').to_euler()
area('Softbox gauche',(-.35,-.2,.55),14,.4);area('Strip arrière',(.1,.35,.4),18,.3);area('Remplissage',(.45,-.35,.25),7,.25)
bpy.ops.mesh.primitive_plane_add(size=200,location=(0,0,-.0005));floor=bpy.context.object;floor.name='Fond studio';floor.data.materials.append(material('Fond',{'color':'#d9dedf','roughness':.7,'metalness':0}))
camdata=bpy.data.cameras.new('Collection');cam=bpy.data.objects.new('Collection',camdata);scene.collection.objects.link(cam);cam.location=(.19,-.74,.48);cam.rotation_euler=(Vector((0,0,.015))-cam.location).to_track_quat('-Z','Y').to_euler();camdata.type='ORTHO';camdata.ortho_scale=.60;scene.camera=cam
scene.render.resolution_x=1600;scene.render.resolution_y=1400;scene.render.resolution_percentage=100
camdata.clip_start=.001
scene.render.filepath=str(OUT/'collection.png')
bpy.ops.wm.save_as_mainfile(filepath=str(OUT/'Maui-Jim-collection-v4.blend'))
bpy.ops.render.render(write_still=True)
for spec,objects,dx,dy in model_objects:
    for ob in all_objects:ob.hide_render=ob not in objects
    cam.location=(dx+.16,dy-.31,.145);cam.rotation_euler=(Vector((dx,dy+.022,.024))-cam.location).to_track_quat('-Z','Y').to_euler();camdata.ortho_scale=.245
    scene.render.resolution_x=1400;scene.render.resolution_y=950
    scene.render.filepath=str(OUT/(spec['id']+'-detail.png'));bpy.ops.render.render(write_still=True)
    x=spec['bridge']/2+spec['w']+(2 if spec['kind']=='full' else -1)
    y=spec['h']*(.87 if spec['kind']=='full' else .69 if spec['kind']=='aviator' else .76)
    z=46-(spec['radius']-math.sqrt(spec['radius']**2-x*x-.28*(y-spec['h']*.5)**2))-1.8-3.4
    target=Vector((dx+x/1000,dy-z/1000,(y+3)/1000))
    cam.location=target+Vector((.038,-.035,.026));cam.rotation_euler=(target-cam.location).to_track_quat('-Z','Y').to_euler();camdata.ortho_scale=.035
    scene.render.filepath=str(OUT/(spec['id']+'-hinge.png'));bpy.ops.render.render(write_still=True)
    if spec['kind']=='ultra':
        camdata.ortho_scale=.245
        cam.location=(dx+.15,dy+.27,.16);cam.rotation_euler=(Vector((dx,dy-.01,.025))-cam.location).to_track_quat('-Z','Y').to_euler()
        scene.render.filepath=str(OUT/'ultra-interieur.png');bpy.ops.render.render(write_still=True)
print('Maui Jim collection saved',OUT)

