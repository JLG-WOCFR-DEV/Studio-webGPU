"""Flacon « Lady Million » (Rabanne) modélisé dans Blender (5.x), relevé sur un flacon réel (photos et vidéo du 3 novembre
2026) : un diamant taillé à symétrie d'ordre 4 dont le capot en or champagne porte un bouton gravé « Lady MILLION », replié
sur la facette arrière (« rabanne »), et dont le verre renferme une cavité lisse, le jus, la pompe et sa tige. Il n'a pas de
fond plat : il se pose sur le flanc, l'axe couché à 55°. Studio, lumières et utilitaires : ceux de parfum-blender.py (For Her).

Usage, dans Blender (Text Editor, console Python ou MCP) :
    p = r'.../glass-lab/tools/lady-million-blender.py'
    exec(open(p, encoding='utf-8').read(), {'__file__': p, '__name__': '__main__'})
ou sans interface :
    blender -b --factory-startup -P tools/lady-million-blender.py -- [--variant edp|royal | --all] [--render] [--export] [--save]
puis, au besoin : build(variant=...), save_blend(), export_glb(), render_png().
Fichiers : assets/parfum/lady-million<suffixe>.blend et .glb, shots/lady-million<suffixe>.png (suffixe vide pour l'Eau de
Parfum, « -royal » pour Royal).

Unités : mètres, Z vers le haut. Maillages modelés droits (axe Z, fond à z = 0, orifice vers −Y, retour « rabanne » vers +Y),
couchés par leur parent `PF_LadyMillion` (l'export glTF passe en Y vers le haut). Mêmes tables (hauteurs, octogones, rondiste, facettes) que le moteur (src/studio/lady.ts) : les garder
identiques.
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
# Dimensions (8,5 cm de large, 8,75 cm le long de l'axe) — mêmes valeurs que lady.ts

R = 0.0425
Y = dict(apex=-0.002, culet=0.0, pavilion=0.0236, girdle=0.0442, glass_top=0.0517, cap_band=0.0602, table=0.0875)
# Rondiste vu de dessus, en × R : milieu du côté en (0, 1), pied de la bande d'angle en (±x, z).
RIM = dict(x=0.64, z=0.955)
# Octogones : demi-côté et coin coupé, en × R.
PLATE = dict(half=0.56, cut=0.125)
WAIST = dict(half=0.66, cut=0.16)
CULET = dict(half=0.28, cut=0.08)
# Retour arrière du bouton : part de la longueur du triangle arrière ; fente autour du bouton (m).
FLAP = 0.4
SLOT = dict(width=0.0005, depth=0.0005)
CHAMFER = dict(glass=0.0004, cap=0.00045, button=0.0003)
# Orifice : à `at` de la hauteur du triangle avant, demi-axes du stade, jonc doré (m).
HOLE = dict(at=0.52, ax=0.00125, ay=0.0019, rim=0.00032)
# Cavité : profil (rayon, hauteur) du fond au sommet, 4 mm de verre sur le pavillon, arrondi par cavity_profile ; plan en coussin.
CAVITY = [(0.0, 0.0065), (0.0095, 0.0065), (0.0135, 0.0085), (0.0236, 0.0236), (0.0368, 0.0415), (0.0382, 0.0445), (0.0362, 0.0478),
          (0.026, 0.0486), (0.0, 0.0486)]
CAVITY_PLAN = 2.5
# Jus : niveau au-dessus de la table, 90 % de la cavité ; pellicule d'air entre verre et jus.
JUICE_LEVEL, JUICE_GAP = 0.0502, 0.0002
PUMP = dict(radius=0.0034, bottom=0.0462, tube=0.0006, tube_bottom=0.0085)
# Pose sur le flanc : axe couché vers l'orifice, sur le triangle avant du pavillon (rad).
TILT = math.radians(55.0)
# Gravure : « Lady » en anglaise, « MILLION » en capitales à empattements, en léger relief, arabesques en courbes.
SCRIPT_FONTS = ['C:/Windows/Fonts/ITCEDSCR.TTF', 'C:/Windows/Fonts/BRUSHSCI.TTF', 'C:/Windows/Fonts/segoesc.ttf']
SERIF_FONTS = ['C:/Windows/Fonts/timesbd.ttf', 'C:/Windows/Fonts/times.ttf']
SANS_FONTS = ['C:/Windows/Fonts/GOTHICB.TTF', 'C:/Windows/Fonts/arialbd.ttf']
# Relevé de la plaque sur la photo de dessus : pixels (origine et taille), courbes de Bézier (départ, puis triplets).
SURVEY = dict(x=110, y=335, width=1190, height=1105)
SWASHES = [
    [310, 690, 380, 668, 430, 700, 500, 722, 540, 735, 570, 745, 592, 745],
    [500, 820, 530, 770, 590, 750, 650, 755, 730, 762, 780, 795, 860, 795, 930, 795, 990, 770, 1030, 722],
    [500, 975, 570, 1020, 640, 1060, 720, 1098],
    [720, 1098, 800, 1040, 900, 985, 985, 990, 1055, 1000, 1055, 1080, 985, 1105, 900, 1130, 810, 1115, 730, 1090],
    [730, 1090, 640, 1088, 560, 1040, 475, 1062, 410, 1085, 420, 1162, 482, 1166, 560, 1172, 640, 1135, 705, 1090],
    [680, 1130, 760, 1150, 830, 1210, 830, 1270, 830, 1332, 750, 1372, 700, 1332, 660, 1300, 680, 1240, 730, 1240, 772, 1240, 772, 1292, 740, 1292],
    [520, 1190, 498, 1232, 552, 1262, 592, 1240, 622, 1220, 602, 1198, 575, 1205],
    [705, 1092, 712, 1050, 732, 1020, 762, 1026, 792, 1036, 762, 1058, 745, 1046],
]
GOLD = PF['GOLD']
# Variantes : suffixe des fichiers, jus (couleur, densité d'absorption) ; jus du moteur (couleur T après 5 cm) converti en
# absorption, σ = −ln(T) / d, couleur = 1 − σ / densité.
VARIANTS = {
    'edp': dict(suffix='', juice=((0.950, 0.801, 0.113), 60.0)),
    'royal': dict(suffix='-royal', juice=((0.904, 0.158, 0.293), 60.0)),
}
VARIANT = (globals().get('VARIANT') or '').strip() or 'edp'


def P3(x, y, z):
    """Point du moteur (Y vers le haut, avant +Z) dans le repère de Blender (Z vers le haut, avant −Y)."""
    return (x, -z, y)


def turn(k, x, z):
    q = k % 4
    return (x, z) if q == 0 else (z, -x) if q == 1 else (-x, -z) if q == 2 else (-z, x)


def rim12(k, i, y, grow=1.0):
    """Rondiste : pied gauche de la bande d'angle (i = 0), milieu du côté (1), pied droit (2) du côté k."""
    x, z = turn(k, 0.0, 1.0) if i == 1 else turn(k, (i - 1) * RIM['x'], RIM['z'])
    return P3(x * R * grow, y, z * R * grow)


def oct8(k, i, o, y):
    x, z = turn(k, (i * 2 - 1) * (o['half'] - o['cut']), o['half'])
    return P3(x * R, y, z * R)


def crown_tris(o, g, k):
    """Côté k entre un octogone et le rondiste : triangle central, flancs, bande d'angle vers le côté suivant."""
    return [(o(k, 0), o(k, 1), g(k, 1)), (o(k, 0), g(k, 1), g(k, 0)), (o(k, 1), g(k, 2), g(k, 1)),
            (o(k, 1), o(k + 1, 0), g(k + 1, 0)), (o(k, 1), g(k + 1, 0), g(k, 2))]


def facet_mesh(name, verts, tris, chamfer):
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
    """Verre : fond en pointe très plate, pavillon en miroir de la couronne, rondiste droit, dessus plat (sous le capot)."""
    v = [oct8(k, i, CULET, Y['culet']) for k in range(4) for i in (0, 1)]
    v += [oct8(k, i, WAIST, Y['pavilion']) for k in range(4) for i in (0, 1)]
    v += [rim12(k, i, Y['girdle']) for k in range(4) for i in (0, 1, 2)]
    v += [rim12(k, i, Y['glass_top']) for k in range(4) for i in (0, 1, 2)]
    v += [P3(0.0, Y['apex'], 0.0), P3(0.0, Y['glass_top'], 0.0)]
    bottom, top = 40, 41
    C = lambda k, i: 2 * (k % 4) + i
    W = lambda k, i: 8 + C(k, i)
    G = lambda k, i: 16 + 3 * (k % 4) + i
    B = lambda k, i: 28 + 3 * (k % 4) + i
    tris = []
    for k in range(4):
        tris += crown_tris(W, G, k)
        tris += [(bottom, C(k, 0), C(k, 1)), (bottom, C(k, 1), C(k + 1, 0)),
                 (C(k, 0), C(k, 1), W(k, 1)), (C(k, 0), W(k, 1), W(k, 0)),
                 (C(k, 1), C(k + 1, 0), W(k + 1, 0)), (C(k, 1), W(k + 1, 0), W(k, 1))]
        g, b = [G(k, 0), G(k, 1), G(k, 2), G(k + 1, 0)], [B(k, 0), B(k, 1), B(k, 2), B(k + 1, 0)]
        for i in range(3):
            tris += [(g[i], g[i + 1], b[i + 1]), (g[i], b[i + 1], b[i]), (top, b[i], b[i + 1])]
    return v, tris


def flap_plane():
    """Plan du triangle arrière (repère du moteur) : pliure, direction descendante, normale extérieure, longueur."""
    fold, tip = Vector((0.0, Y['table'], -PLATE['half'] * R)), Vector((0.0, Y['cap_band'], -R))
    down = tip - fold
    length = down.length
    down = down / length
    return fold, down, Vector((0.0, -down.z, down.y)), length


def press_outline(inset, sink):
    """Contour du bouton (repère du moteur) : 8 sommets dans le plan de la plaque, 2 au bas du retour arrière."""
    P, Q = PLATE['half'] * R - inset, PLATE['cut'] * R - 0.586 * inset
    fold, down, normal, length = flap_plane()
    y = Y['table'] - sink
    edge, pad = (PLATE['half'] - PLATE['cut']) * R, 1.15 * inset if inset > 0 else 0.0
    x_fold, x_low, s = edge - pad, edge * (1 - FLAP) - pad, FLAP * length - inset
    low = lambda x: Vector((x, 0.0, 0.0)) + fold + down * s - normal * sink
    return [Vector((-(P - Q), y, P)), Vector((P - Q, y, P)), Vector((P, y, P - Q)), Vector((P, y, -(P - Q))),
            Vector((x_fold, y, -P)), low(x_low), low(-x_low), Vector((-x_fold, y, -P)),
            Vector((-P, y, -(P - Q))), Vector((-P, y, P - Q))]


def press_solid(name, top, depth, chamfer):
    """Volume sous un contour de bouton : dessus (plaque et retour), flanc, dessous à `depth`."""
    normal = flap_plane()[2]
    up = Vector((0.0, 1.0, 0.0))
    bottom = [p - (normal if i in (5, 6) else up) * depth for i, p in enumerate(top)]
    v = [P3(*p) for p in top + bottom] + [P3(0.0, top[0].y, 0.0), P3(0.0, top[0].y - depth, 0.0)]
    n, centre, under = len(top), 2 * len(top), 2 * len(top) + 1
    tris = []
    plate = [0, 1, 2, 3, 4, 7, 8, 9]
    for i, p in enumerate(plate):
        q = plate[(i + 1) % len(plate)]
        tris += [(centre, p, q), (under, p + n, q + n)]
    tris += [(4, 5, 6), (4, 6, 7), (4 + n, 5 + n, 6 + n), (4 + n, 6 + n, 7 + n)]
    for i in range(n):
        j = (i + 1) % n
        tris += [(i, j, j + n), (i, j + n, i + n)]
    return facet_mesh(name, v, tris, chamfer)


def crown_mesh(name):
    """Couronne : bande droite, triangles, flancs, bandes d'angle, ouverte sur le bouton ; fond plat, paroi de la fente."""
    T = lambda k, i: 2 * (k % 4) + i
    G = lambda k, i: 8 + 3 * (k % 4) + i
    L = lambda k, i: 20 + 3 * (k % 4) + i
    v = [oct8(k, i, PLATE, Y['table']) for k in range(4) for i in (0, 1)]
    v += [rim12(k, i, Y['cap_band']) for k in range(4) for i in (0, 1, 2)]
    v += [rim12(k, i, Y['glass_top'] + 0.0002, 1.002) for k in range(4) for i in (0, 1, 2)]
    lerp = lambda a, b, t: tuple(a[c] + (b[c] - a[c]) * t for c in range(3))
    fa, fb, base = len(v), len(v) + 1, len(v) + 2
    v += [lerp(v[T(2, 0)], v[G(2, 1)], FLAP), lerp(v[T(2, 1)], v[G(2, 1)], FLAP), P3(0.0, Y['glass_top'] + 0.0002, 0.0)]
    tris = []
    for k in range(4):
        if k == 2:
            a, b, m = T(2, 0), T(2, 1), G(2, 1)
            tris += [(fa, fb, m), (a, fa, G(2, 0)), (fa, m, G(2, 0)), (b, G(2, 2), fb), (fb, G(2, 2), m),
                     (b, T(3, 0), G(3, 0)), (b, G(3, 0), G(2, 2))]
        else:
            tris += crown_tris(T, G, k)
        g, l = [G(k, 0), G(k, 1), G(k, 2), G(k + 1, 0)], [L(k, 0), L(k, 1), L(k, 2), L(k + 1, 0)]
        for i in range(3):
            tris += [(l[i], l[i + 1], g[i + 1]), (l[i], g[i + 1], g[i]), (base, l[i + 1], l[i])]
    # Paroi de la fente : même ordre que press_outline.
    outline = [T(0, 0), T(0, 1), T(1, 0), T(1, 1), T(2, 0), fa, fb, T(2, 1), T(3, 0), T(3, 1)]
    first = len(v)
    v += [P3(*p) for p in press_outline(0.0, SLOT['depth'] + 0.0003)]
    for i, p in enumerate(outline):
        j = (i + 1) % len(outline)
        tris += [(p, outline[j], first + j), (p, first + j, first + i)]
    return facet_mesh(name, v, tris, CHAMFER['cap'])


def hole_frame():
    """Repère de l'orifice sur le triangle avant (Blender) : centre, axes, normale extérieure."""
    tip, top = Vector(P3(0.0, Y['cap_band'], R)), Vector(P3(0.0, Y['table'], PLATE['half'] * R))
    up, across = (top - tip).normalized(), Vector((1.0, 0.0, 0.0))
    nrm = across.cross(up).normalized()
    if nrm.y > 0:
        nrm = -nrm
    return tip.lerp(top, HOLE['at']), across, up, nrm


def stadium_points():
    c, across, up, nrm = hole_frame()
    s = HOLE['ay'] - HOLE['ax']
    pts = []
    for k in range(28):
        f = 2 * math.pi * k / 28
        pts.append(c + across * (HOLE['ax'] * math.cos(f)) + up * (HOLE['ax'] * math.sin(f) + s * math.copysign(1.0, math.sin(f))))
    return pts, nrm


def tube_mesh(name, points, radius, closed=False, sides=10):
    """Tube de section circulaire autour d'une polyligne."""
    bm = bmesh.new()
    n, rings = len(points), []
    for i, p in enumerate(points):
        a = points[(i - 1) % n] if closed or i > 0 else p
        b = points[(i + 1) % n] if closed or i < n - 1 else p
        t = (b - a).normalized()
        u = t.orthogonal().normalized()
        w = t.cross(u)
        rings.append([bm.verts.new(p + (u * math.cos(2 * math.pi * s / sides) + w * math.sin(2 * math.pi * s / sides)) * radius)
                      for s in range(sides)])
    for i in range(n if closed else n - 1):
        r0, r1 = rings[i], rings[(i + 1) % n]
        for s in range(sides):
            bm.faces.new((r0[s], r0[(s + 1) % sides], r1[(s + 1) % sides], r1[s]))
    if not closed:
        bm.faces.new(rings[0])
        bm.faces.new(rings[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    for f in bm.faces:
        f.smooth = True
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    return me


def hole_well_mesh(name):
    pts, nrm = stadium_points()
    bm = bmesh.new()
    bm.faces.new([bm.verts.new(p + nrm * 0.00008) for p in pts])
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    return me


def cushion(t):
    n = CAVITY_PLAN
    return (abs(math.cos(t)) ** n + abs(math.sin(t)) ** n) ** (-1.0 / n)


def cavity_profile(inset=0.0):
    """Profil de la cavité, du fond au sommet, arrondi (coupe de coins), rentré de `inset` : [rayon, z]."""
    p = [(max(0.0, r - inset), z + inset if z < 0.0265 else z - inset) for r, z in CAVITY]
    for _ in range(3):
        q = [p[0]]
        for a, b in zip(p, p[1:]):
            q += [(0.75 * a[0] + 0.25 * b[0], 0.75 * a[1] + 0.25 * b[1]), (0.25 * a[0] + 0.75 * b[0], 0.25 * a[1] + 0.75 * b[1])]
        p = q + [p[-1]]
    return p


def cushion_volume(name, profile, inward=False):
    """Volume à plan en coussin ; `inward` : normales vers l'axe (paroi intérieure du verre)."""
    seg = 72
    bm = bmesh.new()
    rings = []
    for r, z in profile:
        ring = []
        for i in range(seg):
            t = 2 * math.pi * i / seg
            k = max(r, 1e-6) * cushion(t)
            ring.append(bm.verts.new((k * math.cos(t), k * math.sin(t), z)))
        rings.append(ring)
    for j in range(len(rings) - 1):
        for i in range(seg):
            bm.faces.new((rings[j][i], rings[j][(i + 1) % seg], rings[j + 1][(i + 1) % seg], rings[j + 1][i]))
    bm.faces.new(rings[0])
    bm.faces.new(rings[-1])
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    if inward:
        bmesh.ops.reverse_faces(bm, faces=bm.faces)
    for f in bm.faces:
        f.smooth = True
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    return me


def rest_pose():
    """Pose sur le flanc : matrice (rotation, puis soulèvement) qui amène le point le plus bas sur la table."""
    rot = Matrix.Rotation(TILT, 4, 'X')
    pts = [Vector(oct8(k, i, o, y)) for k in range(4) for i in (0, 1) for o, y in ((CULET, Y['culet']), (WAIST, Y['pavilion']))]
    pts += [Vector(rim12(k, 1, Y['girdle'])) for k in range(4)]
    return Matrix.Translation((0.0, 0.0, -min((rot @ p).z for p in pts))) @ rot


def juice_mesh(name):
    """Jus : la cavité rentrée de la pellicule d'air, aplatie au niveau (horizontal, flacon couché)."""
    me = cushion_volume(name, cavity_profile(JUICE_GAP)[1:-1])
    pose = rest_pose()
    back = pose.inverted()
    for v in me.vertices:
        w = pose @ v.co
        if w.z > JUICE_LEVEL:
            w.z = JUICE_LEVEL
            v.co = back @ w
    return me


def pump_mesh(name):
    """Col de la pompe : cylindre sous le dessus du verre, épaulé en bas."""
    r, z0, z1 = PUMP['radius'], PUMP['bottom'], Y['glass_top']
    return cushion_volume(name, [(r * 0.75, z0), (r, z0 + 0.0012), (r, z1)])


def stem_points():
    knots = [(0.0, PUMP['bottom'], 0.0), (0.0004, 0.025, -0.0002), (0.0014, PUMP['tube_bottom'] + 0.002, -0.0006),
             (0.002, PUMP['tube_bottom'], -0.0008)]
    pts = []
    for a, b in zip(knots, knots[1:]):
        pts += [Vector(P3(*[a[c] + (b[c] - a[c]) * t / 8 for c in range(3)])) for t in range(8)]
    return pts + [Vector(P3(*knots[-1]))]


def survey_point(x, y):
    """Pixel du relevé de la plaque (origine au coin arrière gauche) vers le plan de la plaque, en Blender."""
    half = PLATE['half'] * R - SLOT['width']
    u, v = (x - SURVEY['x']) / SURVEY['width'], (y - SURVEY['y']) / SURVEY['height']
    return Vector((half * (2 * u - 1), half * (1 - 2 * v), Y['table'] + 0.00004))


def bezier_points(pts, steps=14):
    out = []
    p0 = (pts[0], pts[1])
    for i in range(2, len(pts) - 5, 6):
        c1, c2, p3 = (pts[i], pts[i + 1]), (pts[i + 2], pts[i + 3]), (pts[i + 4], pts[i + 5])
        for s in range(steps):
            t = s / steps
            u = 1 - t
            out.append(tuple(u ** 3 * p0[c] + 3 * u * u * t * c1[c] + 3 * u * t * t * c2[c] + t ** 3 * p3[c] for c in (0, 1)))
        p0 = p3
    return out + [p0]


def text_mesh(name, body, fonts, size, centre, max_width, flap=False):
    """Texte en léger relief : à plat sur la plaque (lisible de face) ou sur le retour arrière (lisible de l'arrière)."""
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
    pose = Matrix.Diagonal((k, 1.0, 1.0, 1.0))
    if flap:
        # Plan du retour : les lettres tournées vers +Y, le haut vers la pliure, couchées selon la pente de la facette.
        _, down, _, _ = flap_plane()
        pose = Matrix.Rotation(math.atan2(-down.y, -down.z), 4, 'X') @ Matrix.Rotation(math.pi, 4, 'Z') @ pose
    me.transform(Matrix.Translation(centre) @ pose)
    me.name = name
    return me


def materials(v):
    M = {
        'cristal': PF['crystal'](False),
        'jus': CC['material']('LM_Jus', (1.0, 1.0, 1.0), rough=0.0, trans=1.0, ior=1.36, absorb=v['juice']),
        'or': CC['material']('LM_Or', GOLD, rough=0.12, metal=1.0),
        'bouton': CC['material']('LM_Bouton', GOLD, rough=0.17, metal=1.0),
        'gravure': CC['material']('LM_Or_Grave', (0.80, 0.55, 0.28), rough=0.3, metal=1.0),
        'fente': CC['material']('LM_Fente', (0.006, 0.006, 0.005), rough=0.75),
        'orifice': CC['material']('LM_Orifice', (0.004, 0.004, 0.004), rough=0.18),
        'pompe': CC['material']('LM_Pompe', GOLD, rough=0.22, metal=1.0),
        'drapeau': CC['material']('PF_Drapeau', (0.004, 0.004, 0.004), rough=0.9),
        'fond': CC['material']('PF_Fond', (0.92, 0.92, 0.92), rough=0.6),
    }
    return M


def flacon(col, M):
    root = bpy.data.objects.new('PF_LadyMillion', None)
    col.objects.link(root)
    root.matrix_world = rest_pose()
    add = CC['add']
    gv, gt = glass_parts()
    add(col, 'PF_LM_Verre', facet_mesh('PF_LM_Verre', gv, gt, CHAMFER['glass']), M['cristal'], root)
    add(col, 'PF_LM_Cavite', cushion_volume('PF_LM_Cavite', cavity_profile()[1:-1], inward=True), M['cristal'], root)
    add(col, 'PF_LM_Jus', juice_mesh('PF_LM_Jus'), M['jus'], root)
    add(col, 'PF_LM_Pompe', pump_mesh('PF_LM_Pompe'), M['pompe'], root)
    add(col, 'PF_LM_Tige', tube_mesh('PF_LM_Tige', stem_points(), PUMP['tube']), M['cristal'], root)
    add(col, 'PF_LM_Couronne', crown_mesh('PF_LM_Couronne'), M['or'], root)
    add(col, 'PF_LM_Fente', press_solid('PF_LM_Fente', press_outline(0.0, SLOT['depth']), 0.001, 0.00001), M['fente'], root)
    add(col, 'PF_LM_Bouton', press_solid('PF_LM_Bouton', press_outline(SLOT['width'], 0.0), 0.0016, CHAMFER['button']), M['bouton'], root)
    pts, _ = stadium_points()
    add(col, 'PF_LM_Jonc', tube_mesh('PF_LM_Jonc', pts, HOLE['rim'], closed=True), M['or'], root)
    add(col, 'PF_LM_Orifice', hole_well_mesh('PF_LM_Orifice'), M['orifice'], root)
    # Plaque : « Lady » vers l'arrière (+Y), « MILLION » dessous, arabesques ; « rabanne » sur le retour arrière.
    z = Y['table'] + 0.00004
    lady, million = survey_point(715, 585), survey_point(712, 905)
    add(col, 'PF_LM_Lady', text_mesh('PF_LM_Lady', 'Lady', SCRIPT_FONTS, 0.016, (lady.x, lady.y, z), 0.0325), M['gravure'], root)
    add(col, 'PF_LM_Million', text_mesh('PF_LM_Million', 'MILLION', SERIF_FONTS, 0.0066, (million.x, million.y, z), 0.0345), M['gravure'], root)
    for i, curve in enumerate(SWASHES):
        line = [survey_point(*p) for p in bezier_points(curve)]
        add(col, 'PF_LM_Arabesque%d' % i, tube_mesh('PF_LM_Arabesque%d' % i, line, 0.00014, sides=6), M['gravure'], root)
    fold, down, normal, length = flap_plane()
    c = fold + down * (0.63 * FLAP * length) + normal * 0.00004
    add(col, 'PF_LM_Rabanne', text_mesh('PF_LM_Rabanne', 'rabanne', SANS_FONTS, 0.0036, P3(*c), 0.0222, flap=True), M['gravure'], root)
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
