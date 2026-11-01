"""Flacon de parfum « For Her » (Rabanne, flacon taillé comme une pierre) modélisé dans Blender (5.x) : corps en cristal
facetté, haut fumé, jus ambré, bague, col gravé « rabanne » et capot dorés, avec un petit studio blanc de photo produit.

Usage, dans Blender (Text Editor, console Python ou MCP) :
    p = r'.../glass-lab/tools/parfum-blender.py'
    exec(open(p, encoding='utf-8').read(), {'__file__': p, '__name__': '__main__'})
ou sans interface :
    blender -b --factory-startup -P tools/parfum-blender.py -- [--variant edp|parfum|pure-diamonds | --all] [--render] [--export] [--save]
puis, au besoin : build(variant=...), save_blend(), export_glb(), render_png().
Variantes « Million Gold For Her » (VARIANTS) : Eau de Parfum (jus doré, cristal clair), Parfum (jus ambré, haut fumé ;
par défaut) et Pure Diamonds (jus rose pêche, maillon serti de strass). Fichiers : assets/parfum/for-her<suffixe>.blend
et .glb, shots/parfum-for-her<suffixe>.png (suffixe vide pour Parfum).

Unités : mètres, Z vers le haut, base du flacon à z = 0 (l'export glTF passe en Y vers le haut).
Le corps est un antiprisme taillé : anneaux de N sommets (RINGS : hauteur et rayon relatifs, décalage d'un demi-pas
d'un anneau à l'autre), facettes triangulaires planes, faces plates en haut et en bas. RINGS, WOBBLE et les profils de
la bague, du col et du capot sont repris tels quels par le moteur (src/studio/perfume.ts) : les garder identiques.
Les utilitaires (lathe, wrapped_text, material, area, look_at, render_settings) viennent de copa-cola-blender.py.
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
SHOT = os.path.join(ROOT, 'shots', 'parfum-for-her.png')
COLLECTION = 'Parfum'

# Utilitaires de la gamme de cola, sans construire sa scène (__name__ différent de '__main__').
_CC_PATH = os.path.join(HERE, 'copa-cola-blender.py')
CC = {'__file__': _CC_PATH, '__name__': 'copa_cola'}
exec(open(_CC_PATH, encoding='utf-8').read(), CC)

# ---------------------------------------------------------------------------------------------------------------
# Dimensions (relevées sur la photo du flacon de 80 ml : 13,7 cm de haut, corps de 7,1 cm de large)

HB = 0.096       # hauteur du corps en cristal
R = 0.0353       # rayon à la ceinture (sommets)
N = 8            # sommets par anneau
# Anneaux du corps, du fond au col : (hauteur / HB, rayon / R, décalage en demi-pas). Les décalages alternent : chaque
# bande est une couronne de triangles (taille en pierre) ; le profil est convexe (volume plein sans creux). Base claire
# en pointes, deux rangs de losanges jusqu'à la ceinture (0,64), couronne en cerf-volant jusqu'au col.
RINGS = [(0.000, 0.70, 0), (0.030, 0.74, 1), (0.170, 0.82, 0), (0.400, 0.92, 1), (0.640, 1.00, 0), (0.820, 0.93, 1),
         (0.940, 0.66, 0), (1.000, 0.48, 1)]
# Taille irrégulière : rayon × (1 + WOBBLE·sin(3θ + 1,7·j)) au sommet d'angle θ de l'anneau j.
WOBBLE = 0.035
# Arêtes adoucies (verre poli au feu) : biseau de 0,5 mm en 3 segments.
CHAMFER = 0.0005
# Jus : du fond épais en cristal clair (17 % de HB) au niveau de remplissage ; parois de 3,5 mm. Fond presque plat,
# à peine relevé vers les parois : remonte de BOWL × r² (m), ≈ 2 mm à 2,8 cm de l'axe (photos). Même valeur que perfume.ts.
JUICE_BOTTOM, JUICE_TOP, WALL = 0.17, 0.93, 0.0035
BOWL = 2.5
# Haut fumé : densité d'absorption (par mètre) qui monte de 0 à SMOKE_DENSITY entre ces hauteurs relatives ; couleur
# du volume (absorbe 1 − couleur) : brun presque noir.
SMOKE_FROM, SMOKE_TO = 0.60, 0.95
SMOKE_DENSITY, SMOKE_COLOR = 220.0, (0.42, 0.25, 0.12)
# Jus ambré : absorption (1 − couleur) × densité par mètre ; ≈ (0,59, 0,22, 0,01) après 4 cm.
JUICE_COLOR, JUICE_DENSITY = (0.89, 0.68, 0.0), 120.0
# Variantes (même flacon) : suffixe des fichiers, jus (couleur, densité d'absorption), haut fumé, strass sur le maillon.
# Eau de Parfum et Pure Diamonds : jus de PERFUMES (src/studio/objects.ts, couleur T après d) converti en absorption,
# σ = −ln(T) / d, couleur = 1 − σ / densité ; Parfum : le jus réglé à l'œil sur la photo (ci-dessus).
VARIANTS = {
    'parfum': dict(suffix='', juice=(JUICE_COLOR, JUICE_DENSITY), smoke=True, jewels=False),
    'edp': dict(suffix='-edp', juice=((0.907, 0.727, 0.18), 40.0), smoke=False, jewels=False),
    'pure-diamonds': dict(suffix='-pure-diamonds', juice=((0.934, 0.293, 0.113), 60.0), smoke=False, jewels=True),
}
VARIANT = (globals().get('VARIANT') or '').strip() or 'parfum'   # variante construite (VARIANT par exec, ou build(variant=…))

# Collerette et bague (anneau doré arrondi posé sur le corps), col gravé et capot : profils (r, z − HB).
RING_PROFILE = [(0.0, 0.0), (0.0172, 0.0), (0.0174, 0.0004), (0.0170, 0.0008), (0.0182, 0.0010), (0.0193, 0.0018),
                (0.0197, 0.0038), (0.0193, 0.0058), (0.0180, 0.0070), (0.0165, 0.0073)]
COLLAR_PROFILE = [(0.0158, 0.0073), (0.0160, 0.0076), (0.0160, 0.0124), (0.0157, 0.0127), (0.0154, 0.0129)]
CAP_PROFILE = [(0.0154, 0.0131), (0.0161, 0.0134), (0.0161, 0.0400), (0.0158, 0.0408), (0.0150, 0.0412), (0.0, 0.0413)]
ENGRAVING = (globals().get('BRAND') or '').strip() or 'rabanne'   # marque gravée (BRAND par exec, ou build(brand=…))
ENGRAVING_Z = 0.0100   # centre de la gravure au-dessus du corps
MONOGRAM_SIZE = 0.012  # initiale de la marque sur le dessus du capot
GOLD = (1.0, 0.71, 0.32)
# Chaînon : maillon ovale (demi-largeur, demi-hauteur de l'axe, rayon du tube, centre z, jeu devant la face) et attache
# (demi-écart des tiges, rayon, haut z − HB, distance à l'axe en haut, jeu sur la couronne). Mêmes valeurs que perfume.ts.
LINK = dict(a=0.0105, b=0.0172, tube=0.0023, z=0.0608, gap=0.0004)
STAPLE = dict(a=0.0024, tube=0.0009, top=0.0030, top_y=0.0210, clear=0.0013)
# Maillon serti de « Pure Diamonds » (gros plan) : bande d'or plate en stade (largeur, épaisseur, arêtes adoucies), 20
# emplacements de pierres sur son axe dont les deux du haut vides (sous l'attache), diamètre des pierres / largeur de la
# bande. Mêmes valeurs que perfume.ts.
BAND = dict(width=0.0066, depth=0.0028, bevel=0.0004, slots=20, stone=0.62)
# Taille brillant (r, z en rayons de la pierre), du bas vers le haut : pavillon, rondiste, couronne en deux étages, table.
BRILLIANT = [(0.0, -0.62), (0.42, -0.4), (1.0, 0.0), (1.0, 0.1), (0.8, 0.28), (0.48, 0.42), (0.0, 0.42)]


def body_vertex(j, i):
    """Sommet i de l'anneau j du corps (mètres)."""
    zr, rr, half = RINGS[j]
    t = 2 * math.pi * (i + 0.5 * half) / N
    r = rr * R * (1 + WOBBLE * math.sin(3 * t + 1.7 * j))
    return (r * math.cos(t), r * math.sin(t), zr * HB)


def body_triangles():
    """Facettes du corps : (sommets en (anneau, index) ou 'bas' / 'haut'), sens direct vu de l'extérieur."""
    tris = []
    for j in range(len(RINGS) - 1):
        a_half, b_half = RINGS[j][2], RINGS[j + 1][2]
        for i in range(N):
            i2 = (i + 1) % N
            if b_half > a_half:     # B_i entre A_i et A_i+1
                tris += [((j, i), (j, i2), (j + 1, i)), ((j + 1, i), (j, i2), (j + 1, i2))]
            elif b_half < a_half:   # B_i+1 entre A_i et A_i+1
                tris += [((j, i), (j, i2), (j + 1, i2)), ((j + 1, i), (j, i), (j + 1, i2))]
            else:
                tris += [((j, i), (j, i2), (j + 1, i2)), ((j, i), (j + 1, i2), (j + 1, i))]
    last = len(RINGS) - 1
    for i in range(N):
        i2 = (i + 1) % N
        tris.append(('bas', (0, i2), (0, i)))
        tris.append(('haut', (last, i), (last, i2)))
    return tris


def body_mesh(name):
    bm = bmesh.new()
    verts = {(j, i): bm.verts.new(body_vertex(j, i)) for j in range(len(RINGS)) for i in range(N)}
    verts['bas'] = bm.verts.new((0.0, 0.0, 0.0))
    verts['haut'] = bm.verts.new((0.0, 0.0, HB))
    for tri in body_triangles():
        bm.faces.new([verts[k] for k in tri]).smooth = False
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    # Arêtes adoucies : biseau arrondi sur les arêtes vives (pas entre triangles coplanaires du fond et du dessus).
    sharp = [e for e in bm.edges if len(e.link_faces) == 2 and e.calc_face_angle(0.0) > 0.01]
    bmesh.ops.bevel(bm, geom=sharp, offset=CHAMFER, offset_type='OFFSET', segments=3, profile=0.5,
                    affect='EDGES', clamp_overlap=True)
    for f in bm.faces:
        f.smooth = True
    uvl = bm.loops.layers.uv.new('UVMap')
    for f in bm.faces:
        for loop in f.loops:
            x, y, z = loop.vert.co
            loop[uvl].uv = ((math.atan2(y, x) / (2 * math.pi)) % 1.0, z / HB)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    return me


def wall_radius(z):
    """Rayon intérieur moyen de la paroi à la hauteur z (anneaux sans irrégularité, rentrés de WALL)."""
    for (z0, r0, _), (z1, r1, _) in zip(RINGS, RINGS[1:]):
        if z0 * HB <= z <= z1 * HB:
            f = (z - z0 * HB) / ((z1 - z0) * HB)
            return (r0 + f * (r1 - r0)) * R - WALL
    return RINGS[-1][1] * R - WALL


def juice_mesh(name):
    """Jus : enveloppe convexe des sommets du corps rentrés de WALL au-dessus du fond, et d'une cuvette
    z = fond + BOWL·r² (convexe : l'enveloppe la garde), coupée au niveau de remplissage."""
    zb = JUICE_BOTTOM * HB
    bm = bmesh.new()
    for j in range(len(RINGS)):
        for i in range(N):
            x, y, z = body_vertex(j, i)
            r = math.hypot(x, y)
            k = max(r - WALL, 0.0) / r
            if z > zb + BOWL * (r * k) ** 2:
                bm.verts.new((x * k, y * k, z))
    for s in range(1, 13):
        for a in range(32):
            t = 2 * math.pi * a / 32
            r = 0.95 * wall_radius(zb) * s / 12
            z = zb + BOWL * r * r
            if r <= 0.95 * wall_radius(z):
                bm.verts.new((r * math.cos(t), r * math.sin(t), z))
    bm.verts.new((0.0, 0.0, zb))
    bmesh.ops.convex_hull(bm, input=bm.verts)
    geom = list(bm.verts) + list(bm.edges) + list(bm.faces)
    bmesh.ops.bisect_plane(bm, geom=geom, plane_co=(0, 0, JUICE_TOP * HB), plane_no=(0, 0, 1), clear_outer=True)
    bmesh.ops.holes_fill(bm, edges=bm.edges, sides=0)
    bmesh.ops.triangulate(bm, faces=bm.faces)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    for f in bm.faces:
        f.smooth = abs(f.normal.z) < 0.999 and f.calc_center_median().z < zb + 0.012
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    return me


def shifted(prof):
    return [(r, z + HB) for r, z in prof]


def curve_mesh(name, pts, tube, cyclic=True):
    """Tube de rayon `tube` le long de la polyligne `pts`, converti en maillage."""
    cu = bpy.data.curves.new(name + '_tmp', 'CURVE')
    cu.dimensions = '3D'
    cu.bevel_depth = tube
    cu.bevel_resolution = 6
    sp = cu.splines.new('POLY')
    sp.points.add(len(pts) - 1)
    for p, q in zip(sp.points, pts):
        p.co = (*q, 1.0)
    sp.use_cyclic_u = cyclic
    ob = bpy.data.objects.new(name + '_tmp', cu)
    bpy.context.scene.collection.objects.link(ob)
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    me.name = name
    bpy.data.objects.remove(ob)
    bpy.data.curves.remove(cu)
    for p in me.polygons:
        p.use_smooth = True
    return me


def stadium(c, u, v, half, a, n=24):
    """Boucle en stade : centre c, grand axe u (demi-longueur half), petit axe v (demi-largeur a)."""
    c, u, v = Vector(c), Vector(u), Vector(v)
    s, pts = half - a, []
    for k in range(n):
        pts.append(c + u * (-s + 2 * s * k / n) + v * a)
    for k in range(n):
        f = math.pi * k / n
        pts.append(c + u * (s + a * math.sin(f)) + v * (a * math.cos(f)))
    for k in range(n):
        pts.append(c + u * (s - 2 * s * k / n) - v * a)
    for k in range(n):
        f = math.pi * k / n
        pts.append(c + u * (-s - a * math.sin(f)) - v * (a * math.cos(f)))
    return [tuple(p) for p in pts]


def chain_meshes(jeweled=False):
    """Maillon ovale devant la face avant (−Y) et attache depuis la bague : même placement que perfume.ts."""
    def front(j):
        return max(-body_vertex(j, i)[1] for i in range(N)), RINGS[j][0] * HB
    top_z, top_d = HB + STAPLE['top'], STAPLE['top_y']
    bottom_z = LINK['z'] + LINK['b'] - 0.0015
    fr, need = 0.0, 0.0
    for j in range(len(RINGS)):
        d, z = front(j)
        if LINK['z'] - LINK['b'] - LINK['tube'] < z < LINK['z'] + LINK['b'] + LINK['tube']:
            fr = max(fr, d)
        if bottom_z < z < top_z:
            need = max(need, top_d + (d + STAPLE['clear'] - top_d) * (top_z - bottom_z) / (top_z - z))
    link_d = max(fr + LINK['tube'] + LINK['gap'], need)
    link = curve_mesh('PF_Maillon', stadium((0, -link_d, LINK['z']), (0, 0, 1), (1, 0, 0), LINK['b'], LINK['a']),
                      LINK['tube'])
    if jeweled:
        return link, wrapping_staple('PF_Attache', link_d, top_z, top_d), link_d
    t, b = Vector((0, -top_d, top_z)), Vector((0, -link_d, bottom_z))
    axis = t - b
    staple = curve_mesh('PF_Attache', stadium(tuple((t + b) / 2), tuple(axis.normalized()), (1, 0, 0),
                                              axis.length / 2, STAPLE['a'], n=16), STAPLE['tube'])
    return link, staple, link_d


def catmull_closed(pts, n=10):
    """Courbe de Catmull-Rom fermée passant par les points (3D), n points par segment."""
    out = []
    m = len(pts)
    for i in range(m):
        p0, p1, p2, p3 = (Vector(pts[(i + k) % m]) for k in (-1, 0, 1, 2))
        for j in range(n):
            t = j / n
            out.append(tuple(0.5 * (2 * p1 + (-p0 + p2) * t + (2 * p0 - 5 * p1 + 4 * p2 - p3) * t * t
                                    + (-p0 + 3 * p1 - 3 * p2 + p3) * t ** 3)))
    return out


def wrapping_staple(name, link_d, top_z, top_d):
    """Attache double de « Pure Diamonds » (photo) : elle entoure la barre du haut de la bande sertie. Les deux tiges
    descendent devant la bande, passent sous la barre dans l'ouverture en reculant vers le flacon et s'y rejoignent en U ;
    en haut, un U les rejoint dans la bague. Même tracé que wrappingStaple (perfume.ts) ; face avant vers −Y."""
    a, ao = STAPLE['a'], LINK['a'] + LINK['tube']
    y_out = LINK['z'] + (LINK['b'] - LINK['a']) + ao
    y_in = y_out - BAND['width']
    back = link_d - LINK['tube']
    d_f = back + BAND['depth'] + STAPLE['tube'] + 0.0002
    d_b = back + 0.0008
    low = y_in - 0.0026

    def side(x):
        return [(x, -top_d, top_z), (x, -d_f, y_out + 0.0015), (x, -d_f, y_in + 0.0006),
                (x, -((d_f + d_b) / 2 + 0.0004), y_in - 0.0012), (x, -d_b, low + 0.0006)]
    pts = side(a)
    pts += [(a * math.cos(math.pi * k / 8), -d_b, low + 0.0006 - 0.8 * a * math.sin(math.pi * k / 8)) for k in range(1, 8)]
    pts += list(reversed(side(-a)))
    pts += [(a * math.cos(math.pi + math.pi * k / 8), -top_d, top_z - 0.8 * a * math.sin(math.pi + math.pi * k / 8)) for k in range(1, 8)]
    return curve_mesh(name, catmull_closed(pts), STAPLE['tube'])


def stadium_at(a, s):
    """Point de l'axe d'un stade (demi-largeur a, demi-longueur droite s) à l'abscisse curviligne t (0 : bas du côté
    droit, sens trigonométrique), et son périmètre."""
    per = 4 * s + 2 * math.pi * a

    def at(t):
        t %= per
        if t < 2 * s:
            return a, -s + t
        t -= 2 * s
        if t < math.pi * a:
            return a * math.cos(t / a), s + a * math.sin(t / a)
        t -= math.pi * a
        if t < 2 * s:
            return -a, s - t
        f = (t - 2 * s) / a
        return -a * math.cos(f), -s - a * math.sin(f)
    return at, per


def stone_slots(link_d):
    """Pierres de « Pure Diamonds » : (x, z, distance de la face avant de la bande à l'axe, rayon) ; emplacements à pas
    régulier symétriques autour du haut, les deux du haut (sous l'attache) vides : 18 pierres."""
    a = LINK['a'] + LINK['tube'] - BAND['width'] / 2
    at, per = stadium_at(a, LINK['b'] - LINK['a'])
    top, pitch = 2 * (LINK['b'] - LINK['a']) + math.pi * a / 2, per / BAND['slots']
    front = link_d - LINK['tube'] + BAND['depth']
    r = BAND['width'] / 2 * BAND['stone']
    out = []
    for k in range(1, BAND['slots'] - 1):
        x, dz = at(top + (k + 0.5) * pitch)
        out.append((x, LINK['z'] + dz, front, r))
    return out


def band_mesh(name, link_d):
    """Bande sertie : stade plat évidé (courbe 2D pleine avec trou), épaisse de BAND['depth'], arêtes adoucies, dans le
    plan de la face avant, dos sur le dos du maillon rond."""
    ao = LINK['a'] + LINK['tube']
    s = LINK['b'] - LINK['a']
    cu = bpy.data.curves.new(name + '_tmp', 'CURVE')
    cu.dimensions = '2D'
    cu.fill_mode = 'BOTH'
    cu.extrude = BAND['depth'] / 2 - BAND['bevel']
    cu.bevel_depth = BAND['bevel']
    cu.bevel_resolution = 3
    for a in (ao, ao - BAND['width']):
        at, per = stadium_at(a, s)
        sp = cu.splines.new('POLY')
        pts = [at(per * i / 96) for i in range(96)]
        sp.points.add(len(pts) - 1)
        for pt, (x, y) in zip(sp.points, pts):
            pt.co = (x, y, 0.0, 1.0)
        sp.use_cyclic_u = True
    ob = bpy.data.objects.new(name + '_tmp', cu)
    bpy.context.scene.collection.objects.link(ob)
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    bpy.data.objects.remove(ob)
    bpy.data.curves.remove(cu)
    # Plan xy de la courbe → plan xz de la face avant ; épaisseur vers −Y (devant), centrée à mi-épaisseur de la bande.
    me.transform(Matrix.Translation((0.0, -(link_d - LINK['tube'] + BAND['depth'] / 2), LINK['z'])) @ Matrix.Rotation(math.pi / 2, 4, 'X'))
    me.name = name
    for poly in me.polygons:
        poly.use_smooth = True
    return me


def settings_mesh(name, link_d):
    """Chatons d'or : un anneau autour de chaque pierre, posé sur la bande."""
    bm = bmesh.new()
    for x, z, front, r in stone_slots(link_d):
        pts = [(x + 1.06 * r * math.cos(2 * math.pi * i / 28), -(front + 0.12 * r), z + 1.06 * r * math.sin(2 * math.pi * i / 28))
               for i in range(28)]
        tmp = curve_mesh(name + '_anneau', pts, 0.16 * r)
        bm.from_mesh(tmp)
        bpy.data.meshes.remove(tmp)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    for poly in me.polygons:
        poly.use_smooth = True
    return me


def jewels_mesh(name, link_d):
    """Strass (Pure Diamonds) : taille brillant (16 facettes de couronne, table, pavillon enfoncé dans la bande),
    facettes planes, tournés d'une pierre à l'autre ; table vers l'avant (−Y)."""
    bm = bmesh.new()
    for k, (x, z, front, r) in enumerate(stone_slots(link_d)):
        tmp = CC['lathe'](name + '_pierre', [(px * r, pz * r) for px, pz in BRILLIANT], 16, tol=0.0)
        tmp.transform(Matrix.Translation((x, -(front + 0.12 * r), z)) @ Matrix.Rotation(math.pi / 2, 4, 'X')
                      @ Matrix.Rotation(k * 0.37, 4, 'Z'))
        bm.from_mesh(tmp)
        bpy.data.meshes.remove(tmp)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    for f in bm.faces:
        f.smooth = False
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    return me


def monogram_mesh(name, letter, font):
    """Initiale de la marque en léger relief sur le disque du dessus du capot, lisible de face."""
    cu = bpy.data.curves.new(name + '_tmp', 'FONT')
    cu.body = letter
    if font:
        cu.font = font
    cu.size = MONOGRAM_SIZE
    cu.extrude = 0.00005
    cu.align_x, cu.align_y = 'CENTER', 'CENTER'
    ob = bpy.data.objects.new(name + '_tmp', cu)
    ob.location = (0.0, 0.0, HB + 0.0413 + 0.00005)
    bpy.context.scene.collection.objects.link(ob)
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    for v in me.vertices:
        v.co.z += HB + 0.0413 + 0.00005
    me.name = name
    bpy.data.objects.remove(ob)
    bpy.data.curves.remove(cu)
    return me


# ---------------------------------------------------------------------------------------------------------------
# Matériaux

def crystal(smoke=True):
    """Cristal : transmission totale ; haut fumé (variante Parfum) par absorption volumique dont la densité suit la
    hauteur dans l'objet (une teinte de surface ne compte qu'aux traversées et reste pâle)."""
    m = CC['material']('PF_Cristal', (1.0, 1.0, 1.0), rough=0.0, trans=1.0, ior=1.52)
    if not smoke:
        return m
    nt = m.node_tree
    bsdf = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    out = next(n for n in nt.nodes if n.type == 'OUTPUT_MATERIAL')
    tc = nt.nodes.new('ShaderNodeTexCoord')
    sep = nt.nodes.new('ShaderNodeSeparateXYZ')
    rng = nt.nodes.new('ShaderNodeMapRange')
    vol = nt.nodes.new('ShaderNodeVolumeAbsorption')
    for k, n in enumerate((tc, sep, rng, vol)):
        n.location = (bsdf.location.x - 900 + 260 * k, bsdf.location.y - 450)
    rng.interpolation_type = 'SMOOTHSTEP'
    rng.inputs['From Min'].default_value = SMOKE_FROM * HB
    rng.inputs['From Max'].default_value = SMOKE_TO * HB
    rng.inputs['To Max'].default_value = SMOKE_DENSITY
    vol.inputs['Color'].default_value = (*SMOKE_COLOR, 1.0)
    nt.links.new(tc.outputs['Object'], sep.inputs[0])
    nt.links.new(sep.outputs['Z'], rng.inputs['Value'])
    nt.links.new(rng.outputs['Result'], vol.inputs['Density'])
    nt.links.new(vol.outputs[0], out.inputs['Volume'])
    return m


def materials(v):
    """Matériaux de la variante `v` (entrée de VARIANTS)."""
    # Strass : verre taillé sur fond miroir argenté, rendu en argent à facettes planes (les facettes renvoient le studio :
    # clair et sombre), avec 40 % de diffus blanc (la lumière qui rebondit dans la pierre) ; film mince pour les reflets
    # colorés. En verre transparent, la pierre laissait voir l'or de la bande (pêche) ; en miroir pur, les pierres du bas
    # reflétaient une zone sombre du studio et viraient au noir.
    strass = CC['material']('PF_Strass', (0.95, 0.95, 0.97), rough=0.03, metal=0.6, coat=1.0, coat_rough=0.02,
                            extra={'Thin Film Thickness': 380.0, 'Thin Film IOR': 1.8})
    return {
        'cristal': crystal(v['smoke']),
        'jus': CC['material']('PF_Jus', (1.0, 1.0, 1.0), rough=0.0, trans=1.0, ior=1.36, absorb=v['juice']),
        'strass': strass,
        'drapeau': CC['material']('PF_Drapeau', (0.004, 0.004, 0.004), rough=0.9),
        'or': CC['material']('PF_Or', GOLD, rough=0.12, metal=1.0),
        'gravure': CC['material']('PF_Or_Grave', (0.80, 0.55, 0.22), rough=0.35, metal=1.0),
        'fond': CC['material']('PF_Fond', (0.92, 0.92, 0.92), rough=0.6),
    }


# ---------------------------------------------------------------------------------------------------------------
# Scène

def clear():
    for name, kind in (('Cube', 'MESH'), ('Light', 'LIGHT'), ('Camera', 'CAMERA')):
        ob = bpy.data.objects.get(name)
        if ob is not None and ob.type == kind and ob.data.name == name:
            bpy.data.objects.remove(ob)
    col = bpy.data.collections.get(COLLECTION)
    if col:
        for ob in list(col.objects):
            bpy.data.objects.remove(ob)
    else:
        col = bpy.data.collections.new(COLLECTION)
        bpy.context.scene.collection.children.link(col)
    return col


def flacon(col, M, v):
    """Le flacon seul de la variante `v` (racine vide PF_ForHer, base à l'origine)."""
    root = bpy.data.objects.new('PF_ForHer', None)
    col.objects.link(root)
    add = CC['add']
    add(col, 'PF_Corps', body_mesh('PF_Corps'), M['cristal'], root)
    add(col, 'PF_Jus', juice_mesh('PF_Jus'), M['jus'], root)
    for name, prof in (('PF_Bague', RING_PROFILE), ('PF_Col', COLLAR_PROFILE), ('PF_Capot', CAP_PROFILE)):
        add(col, name, CC['lathe'](name, shifted(prof), 128, tol=0.0), M['or'], root)
    link, staple, link_d = chain_meshes(v['jewels'])
    add(col, 'PF_Attache', staple, M['or'], root)
    if v['jewels']:
        # Pure Diamonds : bande plate sertie au lieu du maillon rond.
        bpy.data.meshes.remove(link)
        add(col, 'PF_Maillon', band_mesh('PF_Maillon', link_d), M['or'], root)
        add(col, 'PF_Chatons', settings_mesh('PF_Chatons', link_d), M['or'], root)
        add(col, 'PF_Strass', jewels_mesh('PF_Strass', link_d), M['strass'], root)
    else:
        add(col, 'PF_Maillon', link, M['or'], root)
    font = CC['load_font'](['C:/Windows/Fonts/GOTHIC.TTF', 'C:/Windows/Fonts/arial.ttf', 'C:/Windows/Fonts/segoeui.ttf'])
    if ENGRAVING:
        me = CC['wrapped_text']('PF_Gravure', ENGRAVING, font, 0.0175, HB + ENGRAVING_Z, lambda z: 0.0160,
                                lift=0.00002, thick=0.00010, step=0.0006, max_h=0.0036)
        add(col, 'PF_Gravure', me, M['gravure'], root)
        add(col, 'PF_Monogramme', monogram_mesh('PF_Monogramme', ENGRAVING[0].upper(), font), M['gravure'], root)
    return root


def studio(col, M):
    """Fond blanc sans raccord, boîtes à lumière de photo produit, caméra de face un peu plongeante."""
    bm = bmesh.new()
    sec = [(y, 0.0) for y in (-0.8, 0.0, 0.10)]
    sec += [(0.10 + 0.25 * math.sin(a), 0.25 - 0.25 * math.cos(a)) for a in [math.pi / 2 * k / 16 for k in range(1, 17)]]
    sec += [(0.35, 0.9)]
    rows = [[bm.verts.new((x, y, z)) for (y, z) in sec] for x in (-0.8, 0.8)]
    for k in range(len(sec) - 1):
        bm.faces.new((rows[0][k], rows[1][k], rows[1][k + 1], rows[0][k + 1])).smooth = True
    me = bpy.data.meshes.new('PF_Cyclo')
    bm.to_mesh(me)
    bm.free()
    CC['add'](col, 'PF_Cyclo', me, M['fond'])

    target = (0.0, 0.0, 0.065)
    CC['area'](col, 'PF_Lum_Cle', (-0.35, -0.40, 0.35), 0.5, 22, target=target)
    CC['area'](col, 'PF_Lum_Remplissage', (0.45, -0.35, 0.20), 0.6, 9, target=target)
    CC['area'](col, 'PF_Lum_Bord_G', (-0.25, 0.15, 0.12), 0.05, 6, size_y=0.5, target=target)
    CC['area'](col, 'PF_Lum_Bord_D', (0.25, 0.15, 0.12), 0.05, 6, size_y=0.5, target=target)
    # Fond : derrière le flacon, tournée vers le mur. Placée devant (y = −0,05), elle était dans le champ de ce que
    # reflètent les faces avant (strass blancs en haut du maillon, gris en bas) et surexposait le flacon.
    CC['area'](col, 'PF_Lum_Fond', (0.0, 0.08, 0.10), 0.4, 10, target=(0.0, 0.5, 0.2))
    CC['area'](col, 'PF_Lum_Haut', (0.0, 0.0, 0.5), 0.4, 8, target=target)
    # Drapeaux noirs hors champ : les facettes y reflètent du noir (facettes sombres de la photo produit).
    for name, x in (('PF_Drapeau_G', -0.21), ('PF_Drapeau_D', 0.21)):
        bm = bmesh.new()
        bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=0.5)
        bmesh.ops.scale(bm, vec=(0.30, 0.40, 1.0), verts=bm.verts)
        me = bpy.data.meshes.new(name)
        bm.to_mesh(me)
        bm.free()
        flag = CC['add'](col, name, me, M['drapeau'])
        flag.location = (x, -0.08, 0.10)
        flag.rotation_euler = (math.pi / 2, 0.0, math.pi / 2 + (0.5 if x < 0 else -0.5))

    cd = bpy.data.cameras.new('PF_Camera')
    cd.lens = 85
    cam = bpy.data.objects.new('PF_Camera', cd)
    cam.location = (0.0, -0.62, 0.11)
    CC['look_at'](cam, (0.0, 0.0, 0.066))
    col.objects.link(cam)
    bpy.context.scene.camera = cam

    w = bpy.context.scene.world or bpy.data.worlds.new('World')
    bpy.context.scene.world = w
    try:
        w.use_nodes = True
    except Exception:
        pass
    bg = next((n for n in w.node_tree.nodes if n.type == 'BACKGROUND'), None)
    if bg:
        bg.inputs['Color'].default_value = (1.0, 1.0, 1.0, 1.0)
        bg.inputs['Strength'].default_value = 0.35


def build(brand=None, variant=None):
    """Reconstruit le flacon ; `brand` change la marque gravée, `variant` la variante (clé de VARIANTS), toutes deux
    gardées pour les appels suivants (save_blend, export_glb, render_png nomment leurs fichiers d'après la variante)."""
    global ENGRAVING, VARIANT
    if brand and brand.strip():
        ENGRAVING = brand.strip()
    if variant:
        if variant not in VARIANTS:
            raise ValueError('variante inconnue : %s (%s)' % (variant, ', '.join(VARIANTS)))
        VARIANT = variant
    v = VARIANTS[VARIANT]
    col = clear()
    M = materials(v)
    flacon(col, M, v)
    studio(col, M)
    CC['render_settings'](samples=192, res=(1000, 1000))
    # Fond juste blanc : plus clair, la lumière vue à travers le jus sature et le tone mapping la vire au saumon.
    bpy.context.scene.view_settings.exposure = -2.0
    print('Flacon For Her (%s) :' % VARIANT, len(col.objects), 'objets')


def save_blend(path=None):
    os.makedirs(OUT_DIR, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=path or os.path.join(OUT_DIR, 'for-her%s.blend' % VARIANTS[VARIANT]['suffix']))


def export_glb(path=None):
    """Flacon seul (sans décor ni lumières), Y vers le haut."""
    os.makedirs(OUT_DIR, exist_ok=True)
    for ob in bpy.context.view_layer.objects:
        ob.select_set(ob.name.startswith('PF_') and (ob.type == 'EMPTY' or (ob.type == 'MESH' and ob.parent is not None)))
    bpy.ops.export_scene.gltf(filepath=path or os.path.join(OUT_DIR, 'for-her%s.glb' % VARIANTS[VARIANT]['suffix']),
                              export_format='GLB',
                              use_selection=True, export_apply=True, export_yup=True)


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
