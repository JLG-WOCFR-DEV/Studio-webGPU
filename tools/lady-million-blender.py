"""Flacon « Lady Million » (Rabanne) modélisé dans Blender (5.x), d'après les photos du site Rabanne : un diamant taillé
dont la couronne est le capot en or poli (table gravée « Lady MILLION ») et la base le verre facetté rempli de jus,
posé sur un grand octogone plat. Studio, lumières et utilitaires : ceux de parfum-blender.py (For Her).

Usage, dans Blender (Text Editor, console Python ou MCP) :
    p = r'.../glass-lab/tools/lady-million-blender.py'
    exec(open(p, encoding='utf-8').read(), {'__file__': p, '__name__': '__main__'})
ou sans interface :
    blender -b --factory-startup -P tools/lady-million-blender.py -- [--variant edp|royal | --all] [--render] [--export] [--save]
puis, au besoin : build(variant=...), save_blend(), export_glb(), render_png().
Fichiers : assets/parfum/lady-million<suffixe>.blend et .glb, shots/lady-million<suffixe>.png (suffixe vide pour l'Eau de
Parfum, « -royal » pour Royal).

Unités : mètres, Z vers le haut, base du flacon à z = 0, face avant vers −Y (l'export glTF passe en Y vers le haut).
Mêmes tables (rayons, hauteurs, coussin, faces) que le moteur (src/studio/lady.ts) : les garder identiques.
"""

import math
import os
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector

HERE = os.path.dirname(os.path.abspath(globals().get('__file__', r'I:\03_Code\07_Clone\Moteur-de-rendu\glass-lab\tools\x.py')))
ROOT = os.path.dirname(HERE)
OUT_DIR = os.path.join(ROOT, 'assets', 'parfum')
SHOT = os.path.join(ROOT, 'shots', 'lady-million.png')

# Studio, matériaux et utilitaires du flacon For Her (sans construire sa scène : __name__ différent de '__main__').
_PF_PATH = os.path.join(HERE, 'parfum-blender.py')
PF = {'__file__': _PF_PATH, '__name__': 'parfum'}
exec(open(_PF_PATH, encoding='utf-8').read(), PF)
CC = PF['CC']

# ---------------------------------------------------------------------------------------------------------------
# Dimensions (flacon de 80 ml : 9 cm de large au rondiste, 7,6 cm de haut) — mêmes valeurs que lady.ts

R, CUSHION = 0.045, 2.4
# Capot : bande droite d'or de 3,5 mm au bas (cap_band), couronne en pente régulière jusqu'à une table d'environ la
# moitié de la largeur (photo de trois quarts).
Y = dict(culet=0.0, pavilion=0.012, girdle=0.026, glass_top=0.029, cap_band=0.0327, mid=0.052, table=0.076)
K = dict(culet=0.62, pavilion=0.90, mid=0.80, table=0.46)
# Orifice du diffuseur : ovale sombre au milieu du cerf-volant de T(5) (angle 247,5°), à HOLE['at'] de sa hauteur ; le
# flacon est tourné de 22,5° pour que ce cerf-volant regarde la caméra (−Y). Demi-axes (m).
HOLE = dict(kite=5, at=0.55, ax=0.0020, ay=0.0033)
FRONT_ROTATION = math.pi / 8
CHAMFER = 0.0004
# Jus : du fond de verre épais au haut du verre (sous le capot), parois de 3 mm.
JUICE_BOTTOM, WALL = 0.005, 0.003
# Gravure de la table : « Lady » en anglaise sur « MILLION » en capitales à empattements, en léger relief.
SCRIPT_FONTS = ['C:/Windows/Fonts/ITCEDSCR.TTF', 'C:/Windows/Fonts/BRUSHSCI.TTF', 'C:/Windows/Fonts/segoesc.ttf']
SERIF_FONTS = ['C:/Windows/Fonts/timesbd.ttf', 'C:/Windows/Fonts/times.ttf']
GOLD = PF['GOLD']
# Variantes : suffixe des fichiers, jus (couleur, densité d'absorption) ; jus du moteur (couleur T après 5 cm) converti en
# absorption, σ = −ln(T) / d, couleur = 1 − σ / densité.
VARIANTS = {
    'edp': dict(suffix='', juice=((0.889, 0.701, 0.084), 40.0)),
    'royal': dict(suffix='-royal', juice=((0.904, 0.158, 0.293), 60.0)),
}
VARIANT = (globals().get('VARIANT') or '').strip() or 'edp'


def cushion(t):
    """Rayon du coussin (carré aux coins arrondis) à l'angle t : 1 sur les axes, ≈ 1,06 en diagonale."""
    return (abs(math.cos(t)) ** CUSHION + abs(math.sin(t)) ** CUSHION) ** (-1.0 / CUSHION)


def at(t, k, z):
    r = k * R * cushion(t)
    return (r * math.cos(t), r * math.sin(t), z)


def a8(i):
    return math.pi / 4 * i


def a16(k):
    return math.pi / 8 * k


def facet_mesh(name, verts, tris, chamfer=CHAMFER):
    """Volume à facettes planes, arêtes vives adoucies (biseau arrondi), normales recalculées vers l'extérieur."""
    bm = bmesh.new()
    vs = [bm.verts.new(v) for v in verts]
    for t in tris:
        try:
            bm.faces.new([vs[i] for i in t])
        except ValueError:
            pass
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    sharp = [e for e in bm.edges if len(e.link_faces) == 2 and e.calc_face_angle(0.0) > 0.01]
    bmesh.ops.bevel(bm, geom=sharp, offset=chamfer, offset_type='OFFSET', segments=3, profile=0.5, affect='EDGES',
                    clamp_overlap=True)
    uvl = bm.loops.layers.uv.new('UVMap')
    for f in bm.faces:
        f.smooth = True
        for loop in f.loops:
            x, y, z = loop.vert.co
            loop[uvl].uv = ((math.atan2(y, x) / (2 * math.pi)) % 1.0, z / Y['table'])
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    return me


def glass_parts():
    """Sommets et triangles du verre : fond octogonal, pavillon, rondiste et bande, dessus plat (sous le capot)."""
    v = [at(a8(i), K['culet'], Y['culet']) for i in range(8)]
    v += [at(a8(i), K['pavilion'], Y['pavilion']) for i in range(8)]
    v += [at(a16(k), 1.0, Y['girdle']) for k in range(16)]
    v += [at(a16(k), 1.0, Y['glass_top']) for k in range(16)]
    v += [(0.0, 0.0, Y['culet']), (0.0, 0.0, Y['glass_top'])]
    bottom, top = 48, 49
    C = lambda i: i % 8
    P = lambda i: 8 + i % 8
    G = lambda k: 16 + k % 16
    B = lambda k: 32 + k % 16
    tris = []
    for i in range(8):
        tris += [(bottom, C(i), C(i + 1)), (C(i), C(i + 1), P(i + 1)), (C(i), P(i + 1), P(i)),
                 (P(i), G(2 * i), G(2 * i + 1)), (P(i), G(2 * i + 1), P(i + 1)), (P(i + 1), G(2 * i + 1), G(2 * i + 2))]
    for k in range(16):
        tris += [(G(k), G(k + 1), B(k + 1)), (G(k), B(k + 1), B(k)), (top, B(k), B(k + 1))]
    return v, tris


def cap_mesh(name):
    """Capot en couronne : rondiste (sur le haut du verre), mi-couronne, table ; demi-rondiste, cerfs-volants, étoiles."""
    z0 = Y['glass_top'] + 0.0002
    v = [at(a16(k), 1.004, z0) for k in range(16)]
    v += [at(a8(i), K['mid'], Y['mid']) for i in range(8)]
    v += [at(a8(i) + math.pi / 8, K['table'], Y['table']) for i in range(8)]
    v += [at(a16(k), 1.004, Y['cap_band']) for k in range(16)]
    v += [(0.0, 0.0, z0), (0.0, 0.0, Y['table'])]
    base, top = 48, 49
    G = lambda k: k % 16
    M = lambda i: 16 + i % 8
    T = lambda i: 24 + i % 8
    Bd = lambda k: 32 + k % 16
    tris = []
    for i in range(8):
        tris += [(M(i), Bd(2 * i - 1), Bd(2 * i)), (M(i), Bd(2 * i), Bd(2 * i + 1)),
                 (T(i), M(i), Bd(2 * i + 1)), (T(i), Bd(2 * i + 1), M(i + 1)),
                 (T(i - 1), M(i), T(i)), (top, T(i), T(i + 1))]
    for k in range(16):
        tris += [(base, G(k + 1), G(k)), (G(k), G(k + 1), Bd(k + 1)), (G(k), Bd(k + 1), Bd(k))]
    return facet_mesh(name, v, tris)


def hole_mesh(name):
    """Orifice du diffuseur : ovale plat sombre posé (0,1 mm au-dessus) au milieu du cerf-volant de T(HOLE['kite'])."""
    t = a8(HOLE['kite']) + math.pi / 8
    lo, hi = Vector(at(t, 1.004, Y['cap_band'])), Vector(at(t, K['table'], Y['table']))
    sa, sb = Vector(at(a8(HOLE['kite']), K['mid'], Y['mid'])), Vector(at(a8(HOLE['kite'] + 1), K['mid'], Y['mid']))
    up, across = (hi - lo).normalized(), (sb - sa).normalized()
    nrm = across.cross(up).normalized()
    if nrm.dot(lo) < 0:
        nrm = -nrm
    c = lo.lerp(hi, HOLE['at']) + nrm * 0.0001
    bm = bmesh.new()
    ring = [bm.verts.new(c + across * HOLE['ax'] * math.cos(2 * math.pi * k / 32) + up * HOLE['ay'] * math.sin(2 * math.pi * k / 32))
            for k in range(32)]
    bm.faces.new(ring)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    return me


def juice_mesh(name):
    """Jus : enveloppe convexe des sommets du verre rentrés de WALL, coupée au fond (verre épais) et au haut du verre."""
    verts, _ = glass_parts()
    bm = bmesh.new()
    for x, y, z in verts:
        r = math.hypot(x, y)
        k = max(r - WALL, 0.0) / r if r > 1e-9 else 0.0
        bm.verts.new((x * k, y * k, min(max(z, JUICE_BOTTOM), Y['glass_top'] - 0.0005)))
    bmesh.ops.convex_hull(bm, input=bm.verts)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    for f in bm.faces:
        f.smooth = False
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    return me


def text_mesh(name, body, fonts, size, z, y_center, max_width):
    """Texte en léger relief posé à plat sur la table (lisible de face, haut des lettres vers l'arrière)."""
    cu = bpy.data.curves.new(name + '_tmp', 'FONT')
    cu.body = body
    font = CC['load_font'](fonts)
    if font:
        cu.font = font
    cu.size = size
    cu.extrude = 0.00004
    cu.align_x, cu.align_y = 'CENTER', 'CENTER'
    ob = bpy.data.objects.new(name + '_tmp', cu)
    bpy.context.scene.collection.objects.link(ob)
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    bpy.data.objects.remove(ob)
    bpy.data.curves.remove(cu)
    xs = [v.co.x for v in me.vertices]
    k = min(1.0, max_width / max(1e-6, max(xs) - min(xs)))
    me.transform(Matrix.Translation((0.0, y_center, z + 0.00004)) @ Matrix.Diagonal((k, 1.0, 1.0, 1.0)))
    me.name = name
    return me


def materials(v):
    M = {
        'cristal': PF['crystal'](False),
        'jus': CC['material']('LM_Jus', (1.0, 1.0, 1.0), rough=0.0, trans=1.0, ior=1.36, absorb=v['juice']),
        'or': CC['material']('LM_Or', GOLD, rough=0.1, metal=1.0),
        'gravure': CC['material']('LM_Or_Grave', (0.80, 0.55, 0.22), rough=0.35, metal=1.0),
        'orifice': CC['material']('LM_Orifice', (0.012, 0.01, 0.008), rough=0.7),
        'drapeau': CC['material']('PF_Drapeau', (0.004, 0.004, 0.004), rough=0.9),
        'fond': CC['material']('PF_Fond', (0.92, 0.92, 0.92), rough=0.6),
    }
    return M


def flacon(col, M):
    root = bpy.data.objects.new('PF_LadyMillion', None)
    col.objects.link(root)
    root.rotation_euler = (0.0, 0.0, FRONT_ROTATION)   # cerf-volant de l'orifice (247,5°) tourné vers la caméra (−Y)
    add = CC['add']
    gv, gt = glass_parts()
    add(col, 'PF_LM_Verre', facet_mesh('PF_LM_Verre', gv, gt), M['cristal'], root)
    add(col, 'PF_LM_Jus', juice_mesh('PF_LM_Jus'), M['jus'], root)
    add(col, 'PF_LM_Capot', cap_mesh('PF_LM_Capot'), M['or'], root)
    add(col, 'PF_LM_Orifice', hole_mesh('PF_LM_Orifice'), M['orifice'], root)
    # Table d'environ 2 × 0,02 m : « Lady » au-dessus (vers l'arrière, +Y), « MILLION » en dessous.
    add(col, 'PF_LM_Lady', text_mesh('PF_LM_Lady', 'Lady', SCRIPT_FONTS, 0.012, Y['table'], 0.0042, 0.025), M['gravure'], root)
    add(col, 'PF_LM_Million', text_mesh('PF_LM_Million', 'MILLION', SERIF_FONTS, 0.0056, Y['table'], -0.0065, 0.027),
        M['gravure'], root)
    return root


def build(variant=None):
    """Reconstruit le flacon de la variante `variant` (clé de VARIANTS, gardée pour les appels suivants)."""
    global VARIANT
    if variant:
        if variant not in VARIANTS:
            raise ValueError('variante inconnue : %s (%s)' % (variant, ', '.join(VARIANTS)))
        VARIANT = variant
    col = PF['clear']()
    M = materials(VARIANTS[VARIANT])
    flacon(col, M)
    PF['studio'](col, M)
    # Caméra de photo produit, un peu plongeante : on voit la table et la couronne, et le verre dessous.
    cam = bpy.context.scene.camera
    cam.location = (0.0, -0.36, 0.19)
    CC['look_at'](cam, (0.0, 0.0, 0.034))
    CC['render_settings'](samples=192, res=(1000, 1000))
    bpy.context.scene.view_settings.exposure = -2.0
    print('Flacon Lady Million (%s) :' % VARIANT, len(col.objects), 'objets')


def save_blend(path=None):
    os.makedirs(OUT_DIR, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=path or os.path.join(OUT_DIR, 'lady-million%s.blend' % VARIANTS[VARIANT]['suffix']))


def export_glb(path=None):
    """Flacon seul (sans décor ni lumières), Y vers le haut."""
    os.makedirs(OUT_DIR, exist_ok=True)
    for ob in bpy.context.view_layer.objects:
        ob.select_set(ob.name.startswith('PF_L') and (ob.type == 'EMPTY' or (ob.type == 'MESH' and ob.parent is not None)))
    bpy.ops.export_scene.gltf(filepath=path or os.path.join(OUT_DIR, 'lady-million%s.glb' % VARIANTS[VARIANT]['suffix']),
                              export_format='GLB', use_selection=True, export_apply=True, export_yup=True)


def render_png(path=None):
    bpy.context.scene.render.filepath = path or SHOT.replace('.png', VARIANTS[VARIANT]['suffix'] + '.png')
    bpy.ops.render.render(write_still=True)


if __name__ == '__main__':
    args = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    names = list(VARIANTS) if '--all' in args else [args[args.index('--variant') + 1] if '--variant' in args else VARIANT]
    for name in names:
        build(variant=name)
        if '--export' in args:
            export_glb()
        if '--save' in args:
            save_blend()
        if '--render' in args:
            render_png()
