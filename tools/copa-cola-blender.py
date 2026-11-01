"""Gamme de cola (marque au choix, « La Breizh » par défaut) modélisée dans Blender (5.x) : bouteille contour en
verre 24 cl, PET 50 cl (original et zéro), canette 33 cl, et une pinte nonic de bière blonde 50 cl, avec décor studio,
lumières et caméra. Second plan, au même endroit de la scène : cinq bières (brune, blanche, blonde, rousse, ambrée) en
verre tulipe à pied sur un comptoir de bar, avec leurs propres lumières et caméra.

Usage, dans Blender (Text Editor, console Python ou MCP) :
    p = r'.../glass-lab/tools/copa-cola-blender.py'
    exec(open(p, encoding='utf-8').read(), {'__file__': p, '__name__': '__main__'})
(ajouter 'BRAND': 'Mon nom' au dictionnaire pour une autre marque, ou build(brand='Mon nom') ensuite),
puis, au besoin : save_blend(), export_glb(shot=...), render_png(shot=...) (shot : 'gamme' ou 'bieres', show(shot) pour
l'afficher), et export_light() pour le moteur. Fichiers légers ≈ 230 k triangles, 7 Mo (copa-cola-light.glb) et
≈ 120 k triangles, 2,3 Mo (copa-cola-bieres-light.glb), contre 3,1 M / 84 Mo et 2,6 M / 47 Mo au détail complet.

Unités : mètres, Z vers le haut, base de chaque produit à z = 0 (l'export glTF passe en Y vers le haut).
Les objets sont des tours (lathe) : profil (rayon, hauteur) lissé (Catmull-Rom), rééchantillonné à longueur d'arc
constante, puis révolu ; uv.x = angle / 2π, uv.y = abscisse curviligne normalisée (comme src/studio/bottle.ts).
Le PET est une coque (Solidify vers l'intérieur) ; le verre, une coque fermée modélisée face externe cannelée puis face
interne presque lisse ; le liquide est un volume fermé décollé de la paroi.
Les textes sont des maillages de police découpés en lanières puis enroulés sur la surface.
"""

import math
import os
import random

import bmesh
import bpy
from mathutils import Matrix, Vector

HERE = os.path.dirname(os.path.abspath(globals().get('__file__', r'I:\03_Code\07_Clone\Moteur-de-rendu\glass-lab\tools\x.py')))
ROOT = os.path.dirname(HERE)
OUT_DIR = os.path.join(ROOT, 'assets', 'copa-cola')
# Deux plans dans la même scène, au même endroit : la gamme de cola, et cinq bières en verre tulipe.
SHOTS = {'gamme': os.path.join(ROOT, 'shots', 'copa-cola-gamme.png'),
         'bieres': os.path.join(ROOT, 'shots', 'copa-cola-bieres.png')}
CAMERAS = {'gamme': 'CC_Camera', 'bieres': 'CC_Camera_Bieres'}
GLB = {'gamme': 'copa-cola', 'bieres': 'copa-cola-bieres'}

COLLECTION = 'CopaCola'
# Nom de marque des logos (canette, verre, PET) : passé par exec (globals) ou par build(brand=...).
BRAND = (globals().get('BRAND') or '').strip() or 'La Breizh'
# Niveau de détail (build(detail=...)) : 1 = rendu Blender ; < 1 = export léger pour le moteur. DETAIL réduit les
# segments autour de l'axe et le pas de découpe des textes ; TOL simplifie les profils (Douglas-Peucker, en mètres)
# en gardant les petits reliefs (bague, collerette, sertissage) que l'échantillonnage régulier écraserait.
DETAIL = 1.0
TOL = 0.0
BACKLIGHT = 4.0  # W par panneau de contre-jour derrière chaque bouteille de cola
SCRIPT_FONTS = ['C:/Windows/Fonts/BRUSHSCI.TTF', 'C:/Windows/Fonts/segoesc.ttf']
SANS_FONTS = ['C:/Windows/Fonts/segoeuib.ttf', 'C:/Windows/Fonts/arialbd.ttf']


# ---------------------------------------------------------------------------------------------------------------
# Profils

def smooth(ctrl, n=12):
    """Catmull-Rom uniforme passant par les points de contrôle (extrémités dupliquées)."""
    pts = [ctrl[0]] + list(ctrl) + [ctrl[-1]]
    out = []
    for k in range(1, len(pts) - 2):
        p0, p1, p2, p3 = pts[k - 1], pts[k], pts[k + 1], pts[k + 2]
        for s in range(n):
            t = s / n
            out.append(tuple(0.5 * (2 * p1[c] + (-p0[c] + p2[c]) * t + (2 * p0[c] - 5 * p1[c] + 4 * p2[c] - p3[c]) * t * t
                                    + (-p0[c] + 3 * p1[c] - 3 * p2[c] + p3[c]) * t ** 3) for c in range(2)))
    out.append(tuple(ctrl[-1]))
    return [(max(r, 0.0), z) for r, z in out]


def resample(pts, count):
    """Points équidistants le long du profil (longueur d'arc)."""
    L = [0.0]
    for a, b in zip(pts, pts[1:]):
        L.append(L[-1] + math.dist(a, b))
    out, k = [], 0
    for i in range(count):
        s = L[-1] * i / (count - 1)
        while k < len(L) - 2 and L[k + 1] < s:
            k += 1
        seg = L[k + 1] - L[k] or 1.0
        f = min(max((s - L[k]) / seg, 0.0), 1.0)
        out.append((pts[k][0] + f * (pts[k + 1][0] - pts[k][0]), pts[k][1] + f * (pts[k + 1][1] - pts[k][1])))
    out[0], out[-1] = tuple(pts[0]), tuple(pts[-1])
    return out


def profile(ctrl, count):
    return resample(smooth(ctrl), count)


def offset_path(prof, d):
    """Profil décalé de d vers l'intérieur (d : mètres, ou fonction d(z))."""
    n = len(prof)
    off = []
    for k, (r, z) in enumerate(prof):
        # Tangente sur ±2 points : un petit repli local du profil ne retourne pas la normale.
        a, b = prof[max(k - 2, 0)], prof[min(k + 2, n - 1)]
        tr, tz = b[0] - a[0], b[1] - a[1]
        l = math.hypot(tr, tz) or 1.0
        dk = d(z) if callable(d) else d
        q = (max(r - dk * tz / l, 0.0), z + dk * tr / l)
        # Dans un arrondi plus serré que dk, le décalage se replie en boucle vers la paroi : on écarte ces points.
        if min(math.dist(q, p) for p in prof) >= 0.97 * dk:
            off.append(q)
    return off


def offset_fill(prof, d, fill):
    """Profil décalé de d vers l'intérieur, coupé à la hauteur fill et refermé sur l'axe (volume du liquide).
    d : distance en mètres, ou fonction d(z)."""
    off = offset_path(prof, d)
    res = []
    for p in off:
        if res and p[1] >= fill:
            q = res[-1]
            f = (fill - q[1]) / (p[1] - q[1])
            res.append((q[0] + f * (p[0] - q[0]), fill))
            break
        res.append(p)
    while res and res[0][0] <= 1e-5:
        res.pop(0)
    return [(0.0, res[0][1])] + res + [(0.0, fill)]


def radius_at(prof, z, zmin, zmax):
    """Rayon du profil à la hauteur z, sur la partie montante [zmin, zmax] (corps)."""
    part = [p for p in prof if zmin <= p[1] <= zmax]
    for a, b in zip(part, part[1:]):
        if a[1] <= z <= b[1]:
            f = (z - a[1]) / ((b[1] - a[1]) or 1.0)
            return a[0] + f * (b[0] - a[0])
    return part[0][0] if z < part[0][1] else part[-1][0]


def simplify(pts, tol):
    """Douglas-Peucker : garde les points qui s'écartent de plus de tol de la corde."""
    keep = [False] * len(pts)
    keep[0] = keep[-1] = True
    stack = [(0, len(pts) - 1)]
    while stack:
        i, j = stack.pop()
        (ar, az), (br, bz) = pts[i][:2], pts[j][:2]
        dr, dz = br - ar, bz - az
        l = math.hypot(dr, dz) or 1e-12
        best, k = 0.0, -1
        for m in range(i + 1, j):
            d = abs((pts[m][0] - ar) * dz - (pts[m][1] - az) * dr) / l
            if d > best:
                best, k = d, m
        if best > tol:
            keep[k] = True
            stack += [(i, k), (k, j)]
    return [p for p, kp in zip(pts, keep) if kp]


def segs(n, feat=1, min_per=4):
    """Segments autour de l'axe au niveau de détail courant, multiple du nombre de motifs (cannelures, crans)."""
    return feat * max(min_per, round(n * DETAIL / feat))


def smoothstep(a, b, x):
    t = min(max((x - a) / (b - a), 0.0), 1.0)
    return t * t * (3 - 2 * t)


# ---------------------------------------------------------------------------------------------------------------
# Maillages

def lathe(name, prof, segs, rmod=None, tol=None):
    """Révolution du profil (r, z) autour de Z. rmod(angle, r, z) -> (facteur de rayon, décalage en z).
    Un point (r, z, w) dose l'effet de rmod par w (0 : rond, 1 : plein effet).
    tol : tolérance de simplification du profil (défaut : TOL)."""
    tol = TOL if tol is None else tol
    if tol > 0 and len(prof) > 2:
        prof = simplify(prof, tol)
    bm = bmesh.new()
    uvl = bm.loops.layers.uv.new('UVMap')
    L = [0.0]
    for a, b in zip(prof, prof[1:]):
        L.append(L[-1] + math.dist(a[:2], b[:2]))
    tot = L[-1] or 1.0
    rings = []
    for p in prof:
        r, z = p[0], p[1]
        w = p[2] if len(p) > 2 else 1.0
        if r < 1e-7:
            rings.append([bm.verts.new((0.0, 0.0, z))] * segs)
            continue
        ring = []
        for i in range(segs):
            t = 2 * math.pi * i / segs
            s, dz = rmod(t, r, z) if rmod else (1.0, 0.0)
            s, dz = 1 + (s - 1) * w, dz * w
            ring.append(bm.verts.new((r * s * math.cos(t), r * s * math.sin(t), z + dz)))
        rings.append(ring)
    for j in range(len(rings) - 1):
        A, B = rings[j], rings[j + 1]
        for i in range(segs):
            i2 = (i + 1) % segs
            q = []
            for item in ((A[i], i, j), (A[i2], i + 1, j), (B[i2], i + 1, j + 1), (B[i], i, j + 1)):
                if not any(item[0] is o[0] for o in q):
                    q.append(item)
            if len(q) < 3:
                continue
            try:
                f = bm.faces.new([x[0] for x in q])
            except ValueError:
                continue
            for loop, (_, ii, jj) in zip(f.loops, q):
                loop[uvl].uv = (ii / segs, L[jj] / tot)
            f.smooth = True
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=1e-7)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    return me


def ribbon(name, radius, zc, amp, w0, w1, n=240):
    """Bande ondulée autour du corps : centre zc + amp·sin, largeur variant entre w0 et w1."""
    n = segs(n)
    bm = bmesh.new()
    lo, hi = [], []
    for i in range(n):
        t = 2 * math.pi * i / n
        c = zc + amp * math.sin(t + 0.6)
        w = w0 + (w1 - w0) * (0.5 + 0.5 * math.sin(2 * t + 1.9))
        x, y = radius * math.cos(t), radius * math.sin(t)
        lo.append(bm.verts.new((x, y, c - w / 2)))
        hi.append(bm.verts.new((x, y, c + w / 2)))
    for i in range(n):
        i2 = (i + 1) % n
        bm.faces.new((lo[i], lo[i2], hi[i2], hi[i])).smooth = True
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    return me


def load_font(paths):
    for p in paths:
        if os.path.exists(p):
            return bpy.data.fonts.load(p, check_existing=True)
    return None


def wrapped_text(name, body, font, width, zc, surf_r, lift=0.00006, thick=0.00012, step=0.0007, max_h=None):
    """Texte en relief enroulé sur une surface de révolution, centré face à -Y.

    width : longueur d'arc du texte (m) ; zc : hauteur du centre ; surf_r(z) : rayon de la surface.
    Le maillage plat est découpé en lanières de `step` (verticales et horizontales) pour suivre la courbure."""
    cu = bpy.data.curves.new(name + '_tmp', 'FONT')
    cu.body = body
    if font:
        cu.font = font
    cu.size = 1.0
    cu.extrude = 0.01
    cu.resolution_u = max(3, round(6 * DETAIL))
    cu.align_x = 'CENTER'
    ob = bpy.data.objects.new(name + '_tmp', cu)
    bpy.context.scene.collection.objects.link(ob)
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(dg))
    bpy.data.objects.remove(ob)
    bpy.data.curves.remove(cu)

    xs = [v.co.x for v in me.vertices]
    ys = [v.co.y for v in me.vertices]
    zs = [v.co.z for v in me.vertices]
    s = width / (max(xs) - min(xs))
    if max_h:
        s = min(s, max_h / (max(ys) - min(ys)))
    cx, cy = (max(xs) + min(xs)) / 2, (max(ys) + min(ys)) / 2
    z0, z1 = min(zs), max(zs)

    step /= DETAIL
    bm = bmesh.new()
    bm.from_mesh(me)
    bpy.data.meshes.remove(me)
    for v in bm.verts:
        v.co = Vector(((v.co.x - cx) * s, (v.co.y - cy) * s, (v.co.z - z0) / ((z1 - z0) or 1.0)))
    # Découpe en lanières : chaque facette reste presque plane une fois enroulée.
    for axis, lo, hi in ((0, -width / 2, width / 2), (1, min(ys) * s - cy * s, max(ys) * s - cy * s)):
        x = lo + step
        while x < hi:
            co = Vector((0, 0, 0))
            co[axis] = x
            no = Vector((0, 0, 0))
            no[axis] = 1.0
            geom = list(bm.verts) + list(bm.edges) + list(bm.faces)
            bmesh.ops.bisect_plane(bm, geom=geom, plane_co=co, plane_no=no)
            x += step
    bmesh.ops.triangulate(bm, faces=bm.faces, quad_method='BEAUTY', ngon_method='EAR_CLIP')
    for v in bm.verts:
        u, h, w = v.co
        z = zc + h
        R = surf_r(z) + lift + w * thick
        a = u / surf_r(zc)
        v.co = Vector((R * math.sin(a), -R * math.cos(a), z))
    bm.normal_update()
    out = bpy.data.meshes.new(name)
    bm.to_mesh(out)
    bm.free()
    return out


# ---------------------------------------------------------------------------------------------------------------
# Matériaux

def _principled(m):
    try:
        m.use_nodes = True
    except Exception:
        pass
    nt = m.node_tree
    bsdf = next((n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED'), None)
    out = next((n for n in nt.nodes if n.type == 'OUTPUT_MATERIAL'), None)
    if out is None:
        out = nt.nodes.new('ShaderNodeOutputMaterial')
    if bsdf is None:
        bsdf = nt.nodes.new('ShaderNodeBsdfPrincipled')
        nt.links.new(bsdf.outputs[0], out.inputs[0])
    return nt, bsdf, out


def material(name, color, rough=0.4, metal=0.0, trans=0.0, ior=1.5, coat=0.0, coat_rough=0.05, absorb=None,
             scatter=None, extra=None):
    """absorb, scatter : (couleur, densité[, anisotropie]) du volume (absorption ; diffusion pour un liquide trouble).
    extra : autres entrées du Principled BSDF, par nom (ex. diffusion sous-surface)."""
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    nt, bsdf, out = _principled(m)
    for n in [n for n in nt.nodes if n.type in ('VOLUME_ABSORPTION', 'VOLUME_SCATTER', 'ADD_SHADER')]:
        nt.nodes.remove(n)
    vals = {'Base Color': (*color, 1.0), 'Roughness': rough, 'Metallic': metal, 'Transmission Weight': trans,
            'IOR': ior, 'Coat Weight': coat, 'Coat Roughness': coat_rough, **(extra or {})}
    for k, v in vals.items():
        if k in bsdf.inputs:
            bsdf.inputs[k].default_value = v
    vols = []
    for spec, kind in ((absorb, 'ShaderNodeVolumeAbsorption'), (scatter, 'ShaderNodeVolumeScatter')):
        if spec:
            vol = nt.nodes.new(kind)
            vol.inputs['Color'].default_value = (*spec[0], 1.0)
            vol.inputs['Density'].default_value = spec[1]
            if len(spec) > 2 and 'Anisotropy' in vol.inputs:
                vol.inputs['Anisotropy'].default_value = spec[2]
            vol.location = (bsdf.location.x + 250 * len(vols), bsdf.location.y - 400)
            vols.append(vol.outputs[0])
    if len(vols) == 2:
        mix = nt.nodes.new('ShaderNodeAddShader')
        mix.location = (bsdf.location.x + 500, bsdf.location.y - 400)
        nt.links.new(vols[0], mix.inputs[0])
        nt.links.new(vols[1], mix.inputs[1])
        vols = [mix.outputs[0]]
    if vols:
        nt.links.new(vols[0], out.inputs['Volume'])
    m.diffuse_color = (*color, 1.0 if trans < 0.5 else 0.3)
    for attr, val in (('use_raytrace_refraction', trans > 0), ('use_transparency_overlap', True)):
        try:
            setattr(m, attr, val)
        except Exception:
            pass
    return m


def wood():
    """Comptoir en chêne verni : veines (Wave) le long de X, bruitées, entre deux bruns ; vernis brillant."""
    m = material('CC_Bois', (0.08, 0.04, 0.015), rough=0.45, coat=0.4, coat_rough=0.22)
    nt = m.node_tree
    bsdf = next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')
    for n in [n for n in nt.nodes if n.type in ('TEX_COORD', 'MAPPING', 'TEX_WAVE', 'VALTORGB')]:
        nt.nodes.remove(n)
    tc = nt.nodes.new('ShaderNodeTexCoord')
    mp = nt.nodes.new('ShaderNodeMapping')
    mp.inputs['Scale'].default_value = (1.0, 6.0, 1.0)
    wave = nt.nodes.new('ShaderNodeTexWave')
    wave.wave_type = 'BANDS'
    wave.bands_direction = 'Y'
    wave.inputs['Scale'].default_value = 6.0
    wave.inputs['Distortion'].default_value = 9.0
    wave.inputs['Detail'].default_value = 5.0
    wave.inputs['Detail Scale'].default_value = 0.8
    ramp = nt.nodes.new('ShaderNodeValToRGB')
    ramp.color_ramp.elements[0].color = (0.035, 0.016, 0.006, 1.0)
    ramp.color_ramp.elements[1].color = (0.13, 0.065, 0.026, 1.0)
    for k, n in enumerate((tc, mp, wave, ramp)):
        n.location = (bsdf.location.x - 1000 + 250 * k, bsdf.location.y)
    nt.links.new(tc.outputs['Object'], mp.inputs['Vector'])
    nt.links.new(mp.outputs['Vector'], wave.inputs['Vector'])
    nt.links.new(wave.outputs['Color'], ramp.inputs['Fac'])
    nt.links.new(ramp.outputs['Color'], bsdf.inputs['Base Color'])
    return m


def materials():
    return {
        # Verre vert léger : la teinte s'applique à chaque traversée de surface (4 à travers la bouteille), pas à
        # l'épaisseur ; plus soutenue, elle éteint le rouge du cola en contre-jour.
        'verre': material('CC_Verre', (0.92, 0.98, 0.94), rough=0.0, trans=1.0, ior=1.52),
        'pet': material('CC_PET', (0.95, 0.98, 0.97), rough=0.02, trans=1.0, ior=1.57),
        'cola': material('CC_Cola', (1.0, 1.0, 1.0), rough=0.0, trans=1.0, ior=1.34,
                         absorb=((0.76, 0.26, 0.07), 420.0)),  # 1 cm : orangé ; 5 cm : presque noir
        'rouge': material('CC_Rouge', (0.55, 0.004, 0.012), rough=0.32, coat=0.6, coat_rough=0.08),
        'rouge_metal': material('CC_RougeMetal', (0.55, 0.006, 0.014), rough=0.28, metal=0.55, coat=1.0),
        'noir': material('CC_Noir', (0.012, 0.012, 0.013), rough=0.45, coat=0.25, coat_rough=0.08),
        'blanc': material('CC_Blanc', (0.88, 0.88, 0.86), rough=0.35),
        'alu': material('CC_Alu', (0.80, 0.81, 0.83), rough=0.22, metal=1.0),
        'fond': material('CC_Fond', (0.78, 0.76, 0.73), rough=0.65),
        'drapeau': material('CC_Drapeau', (0.004, 0.004, 0.004), rough=0.9),
        'verre_clair': material('CC_VerreClair', (0.98, 0.99, 0.985), rough=0.0, trans=1.0, ior=1.52),
        # Blonde (lager) : à travers 8 cm, ≈ 85 % du rouge, 62 % du vert, 8 % du bleu : or jaune, pas ambré.
        'biere': material('CC_Biere', (1.0, 1.0, 1.0), rough=0.0, trans=1.0, ior=1.34,
                          absorb=((0.943, 0.829, 0.10), 35.0)),
        'mousse': material('CC_Mousse', (0.96, 0.93, 0.85), rough=0.75,
                           extra={'Subsurface Weight': 0.6, 'Subsurface Radius': (1.0, 0.9, 0.7),
                                  'Subsurface Scale': 0.002}),
        # Bulle de CO₂ dans la bière : interface bière → air, IOR relatif 1/1,34.
        'bulle': material('CC_Bulle', (1.0, 1.0, 1.0), rough=0.0, trans=1.0, ior=0.746),
        # Bières du verre tulipe (coefficient d'absorption = densité × (1 − couleur), par mètre ; ≈ 8 cm traversés).
        'biere_brune': material('CC_BiereBrune', (1.0, 1.0, 1.0), rough=0.0, trans=1.0, ior=1.34,
                                absorb=((0.71, 0.36, 0.13), 220.0)),  # presque noire, rubis sur les bords
        'biere_blanche': material('CC_BiereBlanche', (1.0, 1.0, 1.0), rough=0.0, trans=1.0, ior=1.34,
                                  absorb=((0.992, 0.90, 0.0), 60.0),
                                  scatter=((1.0, 0.95, 0.75), 50.0, 0.85)),  # trouble : levure et protéines du blé
        'biere_rousse': material('CC_BiereRousse', (1.0, 1.0, 1.0), rough=0.0, trans=1.0, ior=1.34,
                                 absorb=((0.833, 0.40, 0.28), 120.0)),
        'biere_ambree': material('CC_BiereAmbree', (1.0, 1.0, 1.0), rough=0.0, trans=1.0, ior=1.34,
                                 absorb=((0.90, 0.65, 0.10), 100.0)),
        'mousse_blanche': material('CC_MousseBlanche', (0.97, 0.96, 0.93), rough=0.75,
                                   extra={'Subsurface Weight': 0.8, 'Subsurface Radius': (1.0, 0.95, 0.85),
                                          'Subsurface Scale': 0.005}),
        'biere_blonde': material('CC_BiereBlonde', (1.0, 1.0, 1.0), rough=0.0, trans=1.0, ior=1.34,
                                 absorb=((0.92, 0.73, 0.02), 45.0)),  # dorée, plus soutenue que la lager de la pinte
        'mousse_creme': material('CC_MousseCreme', (0.95, 0.90, 0.80), rough=0.75,
                                 extra={'Subsurface Weight': 0.8, 'Subsurface Radius': (1.0, 0.85, 0.65),
                                        'Subsurface Scale': 0.005}),
        'mousse_brune': material('CC_MousseBrune', (0.80, 0.64, 0.46), rough=0.75,
                                 extra={'Subsurface Weight': 0.8, 'Subsurface Radius': (1.0, 0.8, 0.6),
                                        'Subsurface Scale': 0.005}),
        'eau': material('CC_Eau', (1.0, 1.0, 1.0), rough=0.0, trans=1.0, ior=1.33),  # buée du verre de blonde
        'bois': wood(),
        'mur': material('CC_Mur', (0.035, 0.036, 0.040), rough=0.9),
        'lampe': material('CC_Lampe', (0.0, 0.0, 0.0), rough=0.5,
                          extra={'Emission Color': (1.0, 0.50, 0.16, 1.0), 'Emission Strength': 60.0}),
    }


# ---------------------------------------------------------------------------------------------------------------
# Produits

def add(col, name, me, mat=None, parent=None):
    ob = bpy.data.objects.new(name, me)
    col.objects.link(ob)
    if mat is not None:
        me.materials.append(mat)
    if parent is not None:
        ob.parent = parent
    return ob


def solidify(ob, thickness):
    mod = ob.modifiers.new('Epaisseur', 'SOLIDIFY')
    mod.thickness = thickness
    mod.offset = -1.0
    mod.use_even_offset = True
    mod.use_quality_normals = True
    return mod


def empty(col, name, x, cam_dist):
    e = bpy.data.objects.new(name, None)
    e.empty_display_type = 'PLAIN_AXES'
    e.empty_display_size = 0.03
    e.location = (x, 0.0, 0.0)
    e.rotation_euler = (0.0, 0.0, math.atan2(-x, cam_dist))  # le logo (vers -Y) regarde la caméra
    col.objects.link(e)
    return e


def glass_bottle(col, M, fonts, x, cam_dist):
    """Bouteille en verre 24 cl, galbe « contour » relevé sur une photo de profil (silhouette extraite ligne à ligne,
    hauteur totale 195 mm, ⌀ max 57,8 mm) : hanches larges juste au-dessus du fond, taille fine (⌀ 48 mm), cannelures
    du fond jusqu'à un ressaut à 81 mm ; ventre lisse (logo peint, ACL) jusqu'à un second ressaut à 121 mm ; épaule
    cannelée qui s'efface vers 150 mm ; long col, bague de transfert sous la capsule couronne."""
    name = 'CC_Verre_24cl'
    root = empty(col, name, x, cam_dist)
    ctrl = [(0.0, 0.0065), (0.0120, 0.0052), (0.0210, 0.0023), (0.0246, 0.0004), (0.0258, 0.0), (0.0270, 0.0008),
            (0.0278, 0.0023), (0.0282, 0.0046), (0.0287, 0.0076), (0.0289, 0.0107),
            # hanches puis taille
            (0.0284, 0.0158), (0.0275, 0.0208), (0.0261, 0.0259), (0.0249, 0.0310), (0.0241, 0.0361),
            (0.02405, 0.0412), (0.0245, 0.0463), (0.0251, 0.0514), (0.0257, 0.0564), (0.0264, 0.0615),
            (0.02715, 0.0666), (0.0277, 0.0717), (0.0284, 0.0768), (0.0287, 0.0793),
            # ressaut bas : les côtes dépassent le ventre
            (0.0286, 0.0806), (0.0282, 0.0818), (0.0281, 0.0835),
            # ventre lisse
            (0.0281, 0.0920), (0.0280, 0.0971), (0.0278, 0.1022), (0.0273, 0.1073), (0.0267, 0.1124),
            (0.0259, 0.1170), (0.0256, 0.1196),
            # ressaut haut, puis épaule
            (0.0259, 0.1207), (0.0263, 0.1215), (0.0259, 0.1236), (0.0249, 0.1276), (0.0232, 0.1327),
            (0.0214, 0.1378), (0.0196, 0.1429), (0.0176, 0.1479), (0.01586, 0.1530), (0.01475, 0.1581),
            (0.01368, 0.1632), (0.0132, 0.1683), (0.0130, 0.1734), (0.01276, 0.1785),
            # bague de transfert, col sous la capsule, buvant
            (0.0131, 0.1795), (0.0141, 0.1805), (0.01424, 0.1815), (0.0140, 0.1826), (0.0136, 0.1836),
            (0.0133, 0.1846), (0.0128, 0.1856), (0.0124, 0.1866), (0.0121, 0.1876), (0.0120, 0.1890),
            (0.0122, 0.1912), (0.0125, 0.1927), (0.0124, 0.1937), (0.0116, 0.1941), (0.0102, 0.1942)]
    prof = profile(ctrl, 600)
    N = 12  # cannelures

    def flutes(t, r, z):
        # Gorges étroites entre côtes arrondies : du fond jusqu'au ressaut bas, puis du ressaut haut dans l'épaule.
        x = (N * t / (2 * math.pi)) % 1.0 - 0.5
        groove = math.exp(-(x / 0.11) ** 2)
        low = smoothstep(0.003, 0.009, z) * (1 - smoothstep(0.0784, 0.0800, z))
        high = smoothstep(0.1218, 0.1232, z) * (1 - smoothstep(0.146, 0.158, z))
        return 1 - groove * (0.050 * low + 0.055 * high), 0.0

    # Coque fermée : face externe cannelée, puis face interne parcourue en sens inverse, où les cannelures ne laissent
    # qu'une ondulation (verre moulé). Paroi de 2,7 mm, 3,7 mm dans le col, plus épaisse au fond.
    INNER = 0.2
    wall = lambda z: 0.0027 + 0.0010 * smoothstep(0.150, 0.168, z) + 0.0015 * (1 - smoothstep(0.004, 0.014, z))
    inner = offset_path(prof, wall)
    shell = [(r, z, 1.0) for r, z in prof] + [(r, z, INNER) for r, z in reversed(inner)]
    if shell[-1][0] > 0:
        shell.append((0.0, shell[-1][1], INNER))
    tol = TOL * 0.25  # le profil garde des anneaux là où les cannelures naissent et meurent
    add(col, name + '_verre', lathe(name + '_verre', shell, segs(288, N, 10), flutes, tol), M['verre'], root)
    # Jeu de 0,4 mm sous la face interne, un peu plus dans l'arrondi serré de l'anneau d'appui.
    gap = lambda z: wall(z) + 0.0004 + 0.0006 * (1 - smoothstep(0.004, 0.012, z))
    liquid = [(r, z, INNER) for r, z in offset_fill(prof, gap, 0.1597)]
    add(col, name + '_cola', lathe(name + '_cola', liquid, segs(288, N, 10), flutes, tol), M['cola'], root)

    cap = [(0.01385, 0.1879), (0.01370, 0.1886), (0.01345, 0.1905), (0.01340, 0.1925), (0.01320, 0.1940),
           (0.0121, 0.1947), (0.0075, 0.1951), (0.0, 0.1952)]

    def crimp(t, r, z):
        return 1 + 0.045 * (1 - smoothstep(0.1912, 0.1928, z)) * (0.5 + 0.5 * math.cos(21 * t)), 0.0

    capo = add(col, name + '_capsule', lathe(name + '_capsule', profile(cap, 90), segs(252, 21), crimp),
               M['rouge_metal'], root)
    solidify(capo, 0.00025)

    surf = lambda z: radius_at(prof, z, 0.083, 0.119)
    add(col, name + '_logo', wrapped_text(name + '_logo', BRAND, fonts['script'], 0.046, 0.1005, surf,
                                          max_h=0.016), M['blanc'], root)
    return root


def pet_bottle(col, M, fonts, x, cam_dist, name, label_mat, text_mat, wave_mat, cap_mat, subtitle):
    """PET 50 cl : fond pétaloïde à 5 pieds, anneaux de prise, étiquette enveloppante, bouchon à vis strié."""
    root = empty(col, name, x, cam_dist)
    ctrl = [(0.0, 0.0055), (0.0100, 0.0045), (0.0190, 0.0015), (0.0245, 0.0), (0.0290, 0.0020), (0.0315, 0.0080),
            (0.0324, 0.0160), (0.0325, 0.0260), (0.0325, 0.0340), (0.0316, 0.0380), (0.0325, 0.0420),
            (0.0325, 0.0460), (0.0316, 0.0500), (0.0325, 0.0540), (0.0325, 0.0600), (0.0325, 0.0660),
            (0.0325, 0.0950), (0.0325, 0.1240), (0.0325, 0.1280), (0.0318, 0.1310), (0.0325, 0.1340),
            (0.0322, 0.1400), (0.0300, 0.1490), (0.0255, 0.1590), (0.0195, 0.1690), (0.0148, 0.1770),
            (0.0128, 0.1830), (0.0125, 0.1865), (0.0125, 0.1871), (0.0168, 0.1875), (0.0171, 0.1882),
            (0.0168, 0.1889), (0.0125, 0.1893), (0.0125, 0.1920), (0.0128, 0.2030), (0.0125, 0.2050),
            (0.0110, 0.2056)]
    prof = profile(ctrl, 480)

    def petal(t, r, z):
        valley = (0.5 - 0.5 * math.cos(5 * t)) ** 1.5
        pinch = 1 - 0.13 * valley * (1 - smoothstep(0.004, 0.026, z)) * smoothstep(0.012, 0.024, r)
        lift = 0.0055 * valley * (1 - smoothstep(0.0, 0.010, z)) * smoothstep(0.008, 0.022, r)
        return pinch, lift

    pet = add(col, name + '_pet', lathe(name + '_pet', prof, segs(200, 5), petal), M['pet'], root)
    solidify(pet, 0.0004)
    # Plus de jeu dans le fond : le pincement des pieds n'est pas le même sur la paroi et sur le liquide.
    gap = lambda z: 0.0009 + 0.0012 * (1 - smoothstep(0.008, 0.030, z))
    add(col, name + '_cola', lathe(name + '_cola', offset_fill(prof, gap, 0.171), segs(200, 5), petal), M['cola'], root)

    cap = [(0.0150, 0.1905), (0.0150, 0.1934), (0.0145, 0.1940), (0.0150, 0.1946), (0.0150, 0.2084),
           (0.0146, 0.2098), (0.0130, 0.2104), (0.0, 0.2106)]

    def knurl(t, r, z):
        w = smoothstep(0.1950, 0.1956, z) * (1 - smoothstep(0.2078, 0.2084, z))
        return 1 + 0.012 * w * (0.5 + 0.5 * math.cos(60 * t)), 0.0

    capo = add(col, name + '_bouchon', lathe(name + '_bouchon', profile(cap, 90), segs(360, 60, 2), knurl), cap_mat, root)
    solidify(capo, 0.0008)

    R = 0.0329
    add(col, name + '_etiquette', lathe(name + '_etiquette', [(R, 0.066 + 0.058 * k / 8) for k in range(9)], segs(200)),
        label_mat, root)
    add(col, name + '_vague', ribbon(name + '_vague', R + 0.00012, 0.087, 0.0045, 0.0018, 0.0042), wave_mat, root)
    surf = lambda z: R
    add(col, name + '_logo', wrapped_text(name + '_logo', BRAND, fonts['script'], 0.062, 0.1085, surf,
                                          max_h=0.020), text_mat, root)
    add(col, name + '_mention', wrapped_text(name + '_mention', subtitle, fonts['sans'], 0.030, 0.0742, surf,
                                             step=0.0005, max_h=0.0045), text_mat, root)
    return root


def revolve_volume(prof):
    """Volume (m³) du solide de révolution d'un profil fermé (r, z) : somme des troncs de cône."""
    v = 0.0
    for a, b in zip(prof, prof[1:] + prof[:1]):
        v += (a[0] * a[0] + a[0] * b[0] + b[0] * b[0]) * (b[1] - a[1])
    return abs(v) * math.pi / 3


def pint(col, M, x, cam_dist, head=0.0195):
    """Pinte « nonic » 50 cl : verre conique à bulbe sous le buvant (il évite l'ébréchure et l'empilement serré),
    talon épais ; bière blonde, col de mousse bombé et irrégulier, filets de bulles de CO₂.
    head : épaisseur de mousse au bord ; la mousse affleure le buvant."""
    name = 'CC_Pinte_50cl'
    root = empty(col, name, x, cam_dist)
    ctrl = [(0.0, 0.0020), (0.0160, 0.0014), (0.0262, 0.0004), (0.0286, 0.0), (0.0298, 0.0012), (0.0303, 0.0040),
            (0.0306, 0.0080), (0.0312, 0.0160), (0.0321, 0.0280), (0.0340, 0.0500), (0.0372, 0.0900),
            (0.0398, 0.1120),
            # bulbe
            (0.0420, 0.1195), (0.0432, 0.1240), (0.0428, 0.1280), (0.0419, 0.1320),
            # buvant
            (0.0418, 0.1380), (0.0419, 0.1430), (0.0416, 0.1447), (0.0408, 0.1452), (0.0398, 0.1450)]
    ctrl = [(r * 1.04, z * 1.035) for r, z in ctrl]  # ⌀ 87 mm au buvant, 150 mm de haut : ≈ 54 cl à ras bord
    prof = profile(ctrl, 420)
    rim = max(z for _, z in prof)
    beer_top = rim - 0.0015 - head
    # Paroi de 2,5 mm, talon de 8 mm. Coque fermée : face externe puis face interne parcourue en sens inverse.
    wall = lambda z: 0.0025 + 0.0055 * (1 - smoothstep(0.003, 0.014, z))
    inner = offset_path(prof, wall)
    shell = prof + inner[::-1]
    if shell[-1][0] > 0:
        shell.append((0.0, shell[-1][1]))
    add(col, name + '_verre', lathe(name + '_verre', shell, segs(192)), M['verre_clair'], root)

    gap = lambda z: wall(z) + 0.0003 + 0.0008 * (1 - smoothstep(0.004, 0.016, z))  # plus de jeu dans le talon
    beer, foam = pour(col, root, name, prof, gap, beer_top, head, M['biere'], M['mousse'], M['bulle'])

    cavity = [(0.0, inner[-1][1])] + inner[::-1] + [(0.0, inner[0][1])]
    print(f'Pinte : à ras bord {revolve_volume(cavity) * 1e6:.0f} cm³, bière {revolve_volume(beer) * 1e6:.0f} cm³, '
          f'mousse {revolve_volume(foam) * 1e6:.0f} cm³, buvant à {rim * 1000:.1f} mm')
    return root


def pour(col, root, name, prof, gap, beer_top, head, beer_mat, foam_mat, bubble_mat, seed=11, streams=(6, 3),
         free=90, dome=0.0040, spread=0.016):
    """Bière, col de mousse et bulles dans un verre de profil externe prof ; gap(z) : écart profil externe → bière.
    streams : filets de bulles (depuis le fond, depuis la paroi) ; free : bulles libres ; dome : bombé de la mousse."""
    beer = offset_fill(prof, gap, beer_top)
    add(col, name + '_biere', lathe(name + '_biere', beer, segs(192)), beer_mat, root)

    # Mousse : contre la paroi de beer_top au bord, puis dôme irrégulier qui affleure le buvant.
    zf, ze = beer_top + 0.00015, beer_top + head
    side = [p for p in offset_path(prof, gap) if zf < p[1] < ze]
    r_e = side[-1][0]
    top = [(r_e * math.cos(a), ze + dome * math.sin(a)) for a in (math.pi / 2 * k / 14 for k in range(1, 14))]
    foam = [(0.0, zf), (side[0][0], zf)] + side + top + [(0.0, ze + dome)]

    def froth(t, r, z):
        w = smoothstep(ze - 0.0004, ze + 0.0010, z)
        n = math.sin(5 * t + r * 310) * math.sin(3 * t - r * 530 + 1.3) + 0.5 * math.sin(11 * t + r * 870 + 0.4)
        return 1.0, 0.0007 * w * n

    add(col, name + '_mousse', lathe(name + '_mousse', foam, segs(192), froth), foam_mat, root)
    if not (sum(streams) or free):
        return beer, foam

    # Bulles : filets qui partent de points de nucléation (fond et paroi), s'espacent et grossissent en montant,
    # plus quelques bulles libres. Toutes restent dans la bière, à 1 mm au moins de la paroi et de la surface.
    z0, z1 = beer[1][1] + 0.0012, beer_top - 0.0015
    r_in = lambda z: radius_at(beer, z, z0 - 0.001, beer_top) - 0.001
    rnd = random.Random(seed)
    bm = bmesh.new()

    def bubble(px, py, pz, rad):
        lim = r_in(pz) - rad
        rr = math.hypot(px, py)
        if rr > lim:
            px, py = px * lim / rr, py * lim / rr
        bmesh.ops.create_icosphere(bm, subdivisions=1, radius=rad, matrix=Matrix.Translation((px, py, pz)))

    lines = [(rnd.uniform(0.0, spread), rnd.uniform(0, 2 * math.pi), False) for _ in range(streams[0])]
    lines += [(1.0, rnd.uniform(0, 2 * math.pi), True) for _ in range(streams[1])]  # sur la paroi
    for r0, a0, on_wall in lines:
        z, k = z0, 0
        while z < z1:
            f = (z - z0) / (z1 - z0)
            rr = r_in(z) - 0.0006 if on_wall else r0 + 0.0008 * math.sin(k * 0.7)
            bubble(rr * math.cos(a0), rr * math.sin(a0), z, 0.00020 + 0.00030 * f)
            z += 0.0012 + 0.0050 * f
            k += 1
    for _ in range(free):
        z = rnd.uniform(z0, z1)
        rr, a = r_in(z) * math.sqrt(rnd.random()), rnd.uniform(0, 2 * math.pi)
        bubble(rr * math.cos(a), rr * math.sin(a), z, rnd.uniform(0.00015, 0.00040))
    for f in bm.faces:
        f.smooth = True
    me = bpy.data.meshes.new(name + '_bulles')
    bm.to_mesh(me)
    bm.free()
    add(col, name + '_bulles', me, bubble_mat, root)
    return beer, foam


def droplets(name, prof, z0, z1, n, seed=5):
    """Buée : n gouttes d'eau en calotte aplatie sur la face externe du profil, entre z0 et z1 (partie montante).
    Base plane tangente, 0,02 mm au-dessus du verre : les deux volumes ne se croisent pas."""
    part = [p for p in prof if z0 - 0.002 <= p[1] <= z1 + 0.002]
    rnd = random.Random(seed)
    k = max(5, round(8 * DETAIL ** 0.5))  # côtés de la calotte
    rings = 3 if DETAIL >= 0.6 else 2
    bm = bmesh.new()
    for _ in range(n):
        z, t = rnd.uniform(z0, z1), rnd.uniform(0, 2 * math.pi)
        rad = rnd.uniform(0.0004, 0.0011) if rnd.random() < 0.8 else rnd.uniform(0.0012, 0.0019)
        a, b = next((a, b) for a, b in zip(part, part[1:]) if a[1] <= z <= b[1])
        f = (z - a[1]) / ((b[1] - a[1]) or 1.0)
        r = a[0] + f * (b[0] - a[0])
        tr, tz = b[0] - a[0], b[1] - a[1]
        l = math.hypot(tr, tz) or 1.0
        c, s = math.cos(t), math.sin(t)
        nrm = Vector((tz / l * c, tz / l * s, -tr / l))  # normale sortante
        up = Vector((tr / l * c, tr / l * s, tz / l))  # le long du profil, vers le haut
        side = nrm.cross(up)
        base = Vector((r * c, r * s, z)) + nrm * 0.00002
        h = rad * rnd.uniform(0.45, 0.6)
        sag = rnd.uniform(1.0, 1.25)  # les gouttes s'étirent un peu vers le bas
        top = bm.verts.new(base + nrm * h)
        ctr = bm.verts.new(base)
        loops = []
        for j in range(rings):
            phi = math.pi / 2 * (j + 1) / rings
            ring = []
            for i in range(k):
                u = 2 * math.pi * i / k
                dv = math.sin(u) * (sag if math.sin(u) < 0 else 1.0)
                ring.append(bm.verts.new(base + (side * math.cos(u) + up * dv) * rad * math.sin(phi)
                                         + nrm * h * math.cos(phi)))
            loops.append(ring)
        for i in range(k):
            i2 = (i + 1) % k
            bm.faces.new((top, loops[0][i], loops[0][i2]))
            for j in range(rings - 1):
                bm.faces.new((loops[j][i], loops[j + 1][i], loops[j + 1][i2], loops[j][i2]))
            bm.faces.new((ctr, loops[-1][i2], loops[-1][i]))
    for f in bm.faces:
        f.smooth = True
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    return me


# Verre tulipe à pied ≈ 50 cl (photo de bar : pied ⌀ 75 mm, jambe ⌀ 9 mm, ventre ⌀ 88 mm à mi-hauteur du bol,
# buvant resserré ⌀ 70 mm, 185 mm de haut). Points (r, z) en mètres, du centre du pied au buvant.
TULIP = [(0.0, 0.0022), (0.0200, 0.0012), (0.0345, 0.0002), (0.0368, 0.0), (0.0376, 0.0010), (0.0368, 0.0022),
         (0.0300, 0.0036), (0.0200, 0.0052), (0.0110, 0.0072), (0.0064, 0.0125), (0.0049, 0.0195),
         # jambe, légèrement renflée sous le bol
         (0.0045, 0.0260), (0.0046, 0.0320), (0.0052, 0.0370), (0.0064, 0.0408), (0.0084, 0.0438),
         # bol
         (0.0125, 0.0466), (0.0195, 0.0502), (0.0272, 0.0562), (0.0350, 0.0650), (0.0410, 0.0750),
         (0.0438, 0.0850), (0.0441, 0.0950), (0.0429, 0.1070), (0.0409, 0.1200), (0.0389, 0.1350),
         (0.0371, 0.1530), (0.0358, 0.1700), (0.0351, 0.1815),
         # buvant
         (0.0349, 0.1840), (0.0345, 0.1850), (0.0337, 0.1851)]
TULIP_BOWL = 0.0466  # les points du bol commencent ici ; en dessous, le bol est prolongé jusqu'à l'axe

# (nom, bière, mousse, bulles (filets du fond, filets de paroi, libres), gouttes de buée), du fond vers l'avant.
BEERS = [('Brune', 'biere_brune', 'mousse_brune', (0, 0, 0), 0),
         ('Blanche', 'biere_blanche', 'mousse_blanche', (2, 1, 25), 0),
         ('Blonde', 'biere_blonde', 'mousse_blanche', (6, 3, 90), 320),
         ('Rousse', 'biere_rousse', 'mousse_creme', (4, 2, 50), 0),
         ('Ambree', 'biere_ambree', 'mousse_creme', (5, 2, 60), 0)]


def tulip(col, M, parent, x, cam_dist, label, beer, foam_mat, bubbles=(5, 2, 60), drops=0, seed=1, head=0.024):
    """Verre tulipe à pied : pied et jambe pleins, bol à paroi fine (1,2 mm au buvant) et fond épais ; bière, col de
    mousse de 2,4 cm affleurant le buvant, bulles, et buée en option."""
    name = 'CC_Tulipe_' + label
    root = empty(col, name, x, cam_dist)
    root.parent = parent
    prof = profile(TULIP, 520)
    rim = max(z for _, z in prof)
    # Face interne et bière : décalées d'un bol virtuel prolongé jusqu'à l'axe (le vrai profil plonge dans la jambe).
    bowl = profile([(0.0, 0.0445), (0.0070, 0.0452)] + [p for p in TULIP if p[1] >= TULIP_BOWL], 400)
    wall = lambda z: 0.0012 + 0.0006 * (1 - smoothstep(0.07, 0.13, z)) + 0.0060 * (1 - smoothstep(0.046, 0.058, z))
    inner = offset_path(bowl, wall)
    shell = prof + inner[::-1]
    if shell[-1][0] > 0:
        shell.append((0.0, shell[-1][1]))
    add(col, name + '_verre', lathe(name + '_verre', shell, segs(192)), M['verre_clair'], root)

    gap = lambda z: wall(z) + 0.0003 + 0.0006 * (1 - smoothstep(0.050, 0.064, z))
    beer_top = rim - 0.0015 - head
    liquid, foam = pour(col, root, name, bowl, gap, beer_top, head, M[beer], M[foam_mat], M['bulle'], seed=seed,
                        streams=bubbles[:2], free=bubbles[2], dome=0.0025, spread=0.012)
    if drops:
        add(col, name + '_buee', droplets(name + '_buee', prof, 0.066, beer_top - 0.002, drops, seed + 100),
            M['eau'], root)
    cavity = [(0.0, inner[-1][1])] + inner[::-1] + [(0.0, inner[0][1])]
    print(f'Tulipe {label} : à ras bord {revolve_volume(cavity) * 1e6:.0f} cm³, bière '
          f'{revolve_volume(liquid) * 1e6:.0f} cm³, mousse {revolve_volume(foam) * 1e6:.0f} cm³')
    return root


BEER_LIGHT = (1.2, 14.0, 12.0, 5.0)  # contre-jour (× BACKLIGHT), douche, clé, face (W)


def beer_flight(col, M, cam_loc=(0.60, -0.52, 0.16), target=(-0.04, 0.0, 0.105)):
    """Cinq bières en verre tulipe, alignées sur X (10,5 cm d'axe à axe) et vues en biais depuis l'avant droit,
    comme une photo de comptoir : brune au fond, puis blanche, blonde, rousse, et ambrée au premier plan.
    Elles occupent la place de la gamme : un plan à part (render_png(shot='bieres'))."""
    flight = bpy.data.objects.new('CC_Bieres', None)
    flight.empty_display_type = 'PLAIN_AXES'
    flight.empty_display_size = 0.05
    col.objects.link(flight)
    for k, (label, beer, foam, bub, drops) in enumerate(BEERS):
        tulip(col, M, flight, -0.21 + 0.105 * k, 1.05, label, beer, foam, bub, drops, seed=k + 1)

    cd = bpy.data.cameras.new('CC_Camera_Bieres')
    cd.lens = 50
    cd.dof.use_dof = True
    cd.dof.aperture_fstop = 2.8
    cam = bpy.data.objects.new('CC_Camera_Bieres', cd)
    cam.location = cam_loc
    look_at(cam, target)
    cd.dof.focus_distance = (cam.location - Vector((0.105, 0.0, 0.10))).length  # mise au point sur la rousse
    col.objects.link(cam)

    # Éclairage de comptoir, comme la photo : surtout du contre-jour (un grand panneau derrière la rangée, face à la
    # caméra, ouvert comme pour la pinte), une douche douce sur la mousse et une faible clé à gauche de la caméra ;
    # le fond n'est pas éclairé et reste sombre, les verres s'y détachent.
    v = Vector(cam_loc) - Vector(target)
    frame = Matrix.Translation((target[0], target[1], 0.0)) @ Matrix.Rotation(math.atan2(v.x, -v.y), 4, 'Z')
    backlight(col, flight, 0.30, 0.70, BACKLIGHT * BEER_LIGHT[0], behind=0.30, spread=180, lift=0.001, frame=frame)
    for ob in (area(col, 'CC_Bieres_Haut', (target[0], target[1], 0.55), 0.5, BEER_LIGHT[1],
                    target=(target[0], 0.0, 0.18)),
               area(col, 'CC_Bieres_Cle', frame @ Vector((-0.45, -0.45, 0.45)), 0.6, BEER_LIGHT[2],
                    target=(target[0], 0.0, 0.12)),
               # face douce derrière la caméra : éclaire le flanc des mousses, vu à travers le verre
               area(col, 'CC_Bieres_Face', frame @ Vector((0.10, -1.05, 0.30)), 0.8, BEER_LIGHT[3],
                    target=(target[0], 0.0, 0.17))):
        ob.data.spread = math.radians(55)  # sur les verres, pas sur le fond
    bar_set(col, M, cam)
    return flight


def bar_set(col, M, cam):
    """Décor du plan des bières, comme la photo : comptoir en chêne verni, mur sombre, trois lampes floues au fond.
    Sombre autour des verres : leurs reflets restent noirs et les bières gardent leur couleur (un décor clair les
    voile de blanc)."""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=(1.6, 0.42, 0.04), verts=bm.verts)
    bmesh.ops.translate(bm, vec=(0.0, 0.02, -0.02), verts=bm.verts)  # dessus à z = 0
    bmesh.ops.bevel(bm, geom=[e for e in bm.edges if e.verts[0].co.z > -0.001 and e.verts[1].co.z > -0.001],
                    offset=0.004, segments=4, affect='EDGES')
    me = bpy.data.meshes.new('CC_Comptoir')
    bm.to_mesh(me)
    bm.free()
    add(col, 'CC_Comptoir', me, M['bois'])
    rot = cam.rotation_euler.to_matrix()
    fwd = rot @ Vector((0.0, 0.0, -1.0))
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=1.5)
    me = bpy.data.meshes.new('CC_Mur')
    bm.to_mesh(me)
    bm.free()
    wall = add(col, 'CC_Mur', me, M['mur'])
    wall.location = cam.location + Vector((fwd.x, fwd.y, 0.0)).normalized() * 2.2 + Vector((0.0, 0.0, 0.6))
    wall.rotation_euler = (math.pi / 2, 0.0, math.atan2(-fwd.x, fwd.y))
    # Lampes : en haut à gauche du cadre, loin derrière la mise au point (bokeh).
    for k, (u, v) in enumerate(((-0.62, 0.30), (-0.42, 0.31), (-0.22, 0.29))):
        bm = bmesh.new()
        bmesh.ops.create_uvsphere(bm, u_segments=16, v_segments=8, radius=0.025)
        me = bpy.data.meshes.new('CC_Lampe_%d' % k)
        bm.to_mesh(me)
        bm.free()
        lamp = add(col, 'CC_Lampe_%d' % k, me, M['lampe'])
        lamp.location = cam.location + rot @ Vector((u, v, -2.0))


def can(col, M, fonts, x, cam_dist):
    """Canette 33 cl : fond bombé, col rétreint, couvercle serti, opercule ; corps rouge, fonds aluminium."""
    root = empty(col, 'CC_Canette_33cl', x, cam_dist)
    ctrl = [(0.0, 0.0100), (0.0180, 0.0062), (0.0240, 0.0020), (0.0262, 0.0), (0.0282, 0.0006), (0.0312, 0.0045),
            (0.0330, 0.0120), (0.0330, 0.0160), (0.0330, 0.0600), (0.0330, 0.0940), (0.0330, 0.0980), (0.0312, 0.1040), (0.0287, 0.1090),
            (0.0274, 0.1120), (0.0277, 0.1138), (0.0272, 0.1150), (0.0263, 0.1147), (0.0259, 0.1128),
            (0.0254, 0.1110), (0.0240, 0.1108), (0.0, 0.1110)]
    prof = profile(ctrl, 460)
    body = add(col, 'CC_Canette_33cl_corps', lathe('CC_Canette_33cl_corps', prof, segs(200)), M['rouge_metal'], root)
    body.data.materials.append(M['alu'])
    for poly in body.data.polygons:
        poly.material_index = 0 if 0.0125 < poly.center.z < 0.0975 else 1

    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=(0.020, 0.011, 0.0007), verts=bm.verts)
    bmesh.ops.bevel(bm, geom=[e for e in bm.edges if abs(e.verts[0].co.z - e.verts[1].co.z) > 1e-6],
                    offset=0.0045, segments=6, affect='EDGES')
    me = bpy.data.meshes.new('CC_Canette_33cl_opercule')
    bm.to_mesh(me)
    bm.free()
    tab = add(col, 'CC_Canette_33cl_opercule', me, M['alu'], root)
    tab.location = (0.0, -0.0045, 0.11145)
    for p in me.polygons:
        p.use_smooth = True

    surf = lambda z: 0.0330
    add(col, 'CC_Canette_33cl_logo', wrapped_text('CC_Canette_33cl_logo', BRAND, fonts['script'], 0.068, 0.062,
                                                  surf, max_h=0.024), M['blanc'], root)
    add(col, 'CC_Canette_33cl_vague', ribbon('CC_Canette_33cl_vague', 0.03312, 0.040, 0.004, 0.0016, 0.0038),
        M['blanc'], root)
    add(col, 'CC_Canette_33cl_mention', wrapped_text('CC_Canette_33cl_mention', '33 cl', fonts['sans'], 0.011, 0.024,
                                                     surf, step=0.0005), M['blanc'], root)
    return root


# ---------------------------------------------------------------------------------------------------------------
# Studio

def look_at(ob, target):
    ob.rotation_euler = (Vector(target) - ob.location).to_track_quat('-Z', 'Y').to_euler()


def backlight(col, root, height, width, energy, behind=0.065, spread=30, lift=0.012, frame=None):
    """Panneau lumineux juste derrière une bouteille, tourné vers elle et invisible pour la caméra : vu à travers le
    verre et le liquide (réfraction), il fait rougeoyer le cola comme une photo de produit en contre-jour.
    frame : repère du panneau (−Y vers la caméra) à la place de celui de root."""
    ld = bpy.data.lights.new(root.name + '_contrejour', 'AREA')
    ld.shape = 'RECTANGLE'
    ld.size, ld.size_y = width, height
    ld.energy = energy
    try:
        ld.spread = math.radians(spread)  # faisceau vers la bouteille et la caméra, peu de lumière sur le sol
    except AttributeError:
        pass
    ob = bpy.data.objects.new(root.name + '_contrejour', ld)
    m = frame or root.matrix_world
    zc = lift + height * 0.5  # bord bas au-dessus du sol : sinon un faisceau serré éclaire le sol devant lui
    ob.location = m @ Vector((0.0, behind, zc))
    look_at(ob, m @ Vector((0.0, -1.0, zc)))
    ob.visible_camera = False
    col.objects.link(ob)
    return ob


def area(col, name, loc, size, energy, size_y=None, target=(0, 0, 0.11)):
    ld = bpy.data.lights.new(name, 'AREA')
    ld.energy = energy
    if size_y:
        ld.shape = 'RECTANGLE'
        ld.size, ld.size_y = size, size_y
    else:
        ld.size = size
    ob = bpy.data.objects.new(name, ld)
    ob.location = loc
    look_at(ob, target)
    col.objects.link(ob)
    return ob


def studio(col, M, cam_dist):
    # Cyclo : sol qui remonte en arrondi vers le fond.
    bm = bmesh.new()
    sec = [(y, 0.0) for y in (-1.5, -0.6, 0.0, 0.25)]
    sec += [(0.25 + 0.5 * math.sin(a), 0.5 - 0.5 * math.cos(a)) for a in [math.pi / 2 * k / 16 for k in range(1, 17)]]
    sec += [(0.75, 1.0), (0.75, 1.6)]
    rows = [[bm.verts.new((x, y, z)) for (y, z) in sec] for x in (-1.6, 1.6)]
    for k in range(len(sec) - 1):
        bm.faces.new((rows[0][k], rows[1][k], rows[1][k + 1], rows[0][k + 1])).smooth = True
    me = bpy.data.meshes.new('CC_Cyclo')
    bm.to_mesh(me)
    bm.free()
    add(col, 'CC_Cyclo', me, M['fond'])['cc_shot'] = 'gamme'  # les bières sont sur un comptoir (bar_set)

    # Lumières de la gamme ; les bières ont les leurs (beer_flight).
    area(col, 'CC_Lum_Cle', (-0.75, -0.65, 0.75), 0.9, 18)
    area(col, 'CC_Lum_Remplissage', (0.9, -0.6, 0.35), 1.2, 5)
    area(col, 'CC_Lum_Bord_G', (-0.55, 0.30, 0.25), 0.08, 9, size_y=0.9)
    area(col, 'CC_Lum_Bord_D', (0.55, 0.30, 0.25), 0.08, 9, size_y=0.9)
    area(col, 'CC_Lum_Fond', (0.0, -0.1, 0.35), 0.8, 14, target=(0.0, 0.7, 0.35))
    area(col, 'CC_Lum_Haut', (0.0, 0.0, 0.95), 0.7, 6)
    for ob in col.objects:
        if ob.name.startswith('CC_Lum_'):
            ob['cc_shot'] = 'gamme'

    # Drapeaux noirs hors champ, de part et d'autre : le verre et le liquide y reflètent du noir au lieu du fond
    # clair (sans eux, un voile blanc rosit le cola en contre-jour), et les bords des bouteilles foncent.
    for name, x in (('CC_Drapeau_G', -0.40), ('CC_Drapeau_D', 0.40)):
        bm = bmesh.new()
        bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=0.5)
        bmesh.ops.scale(bm, vec=(0.40, 0.65, 1.0), verts=bm.verts)
        me = bpy.data.meshes.new(name)
        bm.to_mesh(me)
        bm.free()
        flag = add(col, name, me, M['drapeau'])
        flag['cc_shot'] = 'gamme'  # le droit couperait la vue en biais des bières
        flag.location = (x, -0.20, 0.32)
        flag.rotation_euler = (math.pi / 2, 0.0, math.pi / 2 if x < 0 else -math.pi / 2)

    cd = bpy.data.cameras.new('CC_Camera')
    cd.lens = 60
    cd.dof.use_dof = True
    cd.dof.aperture_fstop = 8.0
    cam = bpy.data.objects.new('CC_Camera', cd)
    cam.location = (0.0, -cam_dist, 0.20)
    look_at(cam, (0.0, 0.0, 0.112))
    cd.dof.focus_distance = (cam.location - Vector((0.0, 0.0, 0.112))).length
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
        bg.inputs['Color'].default_value = (0.05, 0.05, 0.055, 1.0)
        bg.inputs['Strength'].default_value = 1.0


def render_settings(samples=256, res=(1600, 900)):
    sc = bpy.context.scene
    try:
        sc.render.engine = 'CYCLES'
    except TypeError as e:
        print('moteur :', e)
    sc.cycles.samples = samples
    sc.cycles.use_denoising = True
    sc.cycles.max_bounces = 24
    sc.cycles.transmission_bounces = 16
    sc.cycles.transparent_max_bounces = 16
    sc.cycles.glossy_bounces = 8
    sc.cycles.volume_bounces = 6  # trouble de la blanche : diffusion multiple
    sc.cycles.caustics_refractive = True
    sc.cycles.blur_glossy = 0.5
    sc.render.resolution_x, sc.render.resolution_y = res
    sc.render.resolution_percentage = 100
    # Khronos PBR Neutral garde les rouges saturés (AgX les tire vers le rose quand ils s'éclairent : étiquettes
    # saumon, cola rose en contre-jour). Repli sur AgX si la transformation manque.
    try:
        sc.view_settings.view_transform = 'Khronos PBR Neutral'
        sc.view_settings.exposure = -1.6
    except TypeError:
        sc.view_settings.view_transform = 'AgX'
        sc.view_settings.exposure = -1.3
        try:
            sc.view_settings.look = 'AgX - Punchy'
        except TypeError:
            pass
    prefs = bpy.context.preferences.addons['cycles'].preferences
    for t in ('OPTIX', 'CUDA', 'HIP', 'ONEAPI'):
        try:
            prefs.compute_device_type = t
            prefs.get_devices()
            gpus = [d for d in prefs.devices if d.type == t]
            if gpus:
                for d in prefs.devices:
                    d.use = d.type == t
                sc.cycles.device = 'GPU'
                break
        except Exception:
            continue


# ---------------------------------------------------------------------------------------------------------------

def clear():
    # Objets de la scène de démarrage de Blender : le cube de 2 m enfermerait le décor et les caméras, la lampe de
    # 1000 W fausserait l'éclairage.
    for name, kind in (('Cube', 'MESH'), ('Light', 'LIGHT'), ('Camera', 'CAMERA')):
        ob = bpy.data.objects.get(name)
        if ob is not None and ob.type == kind and ob.data.name == name:
            bpy.data.objects.remove(ob)
    col = bpy.data.collections.get(COLLECTION)
    if col:
        for ob in list(col.objects):
            data = ob.data
            bpy.data.objects.remove(ob)
            if data is not None and data.users == 0:
                if isinstance(data, bpy.types.Mesh):
                    bpy.data.meshes.remove(data)
                elif isinstance(data, bpy.types.Light):
                    bpy.data.lights.remove(data)
                elif isinstance(data, bpy.types.Camera):
                    bpy.data.cameras.remove(data)
    else:
        col = bpy.data.collections.new(COLLECTION)
        bpy.context.scene.collection.children.link(col)
    return col


def build(detail=1.0, tol=0.0, brand=None):
    """Reconstruit la gamme. `brand` change le nom des logos (gardé pour les appels suivants : export_light)."""
    global DETAIL, TOL, BRAND
    DETAIL, TOL = detail, tol
    if brand and brand.strip():
        BRAND = brand.strip()
    col = clear()
    M = materials()
    fonts = {'script': load_font(SCRIPT_FONTS), 'sans': load_font(SANS_FONTS)}
    D = 1.05
    # Produits côte à côte, 3,5 cm entre eux : canette ⌀ 66, verre ⌀ 58, PET ⌀ 65, pinte ⌀ 87 mm.
    can(col, M, fonts, -0.207, D)
    verre = glass_bottle(col, M, fonts, -0.110, D)
    pets = [pet_bottle(col, M, fonts, -0.0135, D, 'CC_PET_50cl_original', M['rouge'], M['blanc'], M['blanc'],
                       M['rouge'], 'GOÛT ORIGINAL'),
            pet_bottle(col, M, fonts, 0.0865, D, 'CC_PET_50cl_zero', M['noir'], M['rouge'], M['rouge'], M['noir'],
                       'ZÉRO SUCRES')]
    pinte = pint(col, M, 0.1975, D)
    bpy.context.view_layer.update()  # matrices des racines pour placer les contre-jours
    backlight(col, verre, 0.16, 0.08, BACKLIGHT)
    for root in pets:
        backlight(col, root, 0.17, 0.085, BACKLIGHT)
    # Bière claire : le panneau se voit à travers. Plus grand et plus loin, ses bords sortent du champ vu à travers
    # le verre ; faisceau ouvert, sinon les rayons obliques (effet de lentille du liquide) le voient s'éteindre net.
    backlight(col, pinte, 0.22, 0.24, BACKLIGHT * 0.3, behind=0.11, spread=180, lift=0.001)
    tag(col, set(), 'gamme')
    before = set(col.objects)
    beer_flight(col, M)
    tag(col, before, 'bieres')
    studio(col, M, D)
    render_settings()
    show('gamme')
    print('Gamme « %s » :' % BRAND, len(col.objects), 'objets')


def tag(col, before, shot):
    """Range les objets créés depuis `before` dans un plan (gamme, bieres) : show() masque les autres plans."""
    for ob in col.objects:
        if ob not in before and ob.type != 'CAMERA':
            ob['cc_shot'] = shot


def show(shot):
    """Affiche un plan (rendu et vue 3D) et prend sa caméra ; décor et lumières communs restent visibles."""
    col = bpy.data.collections[COLLECTION]
    for ob in col.objects:
        hide = ob.get('cc_shot', shot) != shot
        ob.hide_render = hide
        ob.hide_set(hide)
    bpy.context.scene.camera = bpy.data.objects[CAMERAS[shot]]


def save_blend(path=None):
    os.makedirs(OUT_DIR, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=path or os.path.join(OUT_DIR, 'copa-cola.blend'))


def export_glb(path=None, shot='gamme'):
    """Produits d'un plan seuls (sans décor ni lumières), modificateurs appliqués, Y vers le haut."""
    os.makedirs(OUT_DIR, exist_ok=True)
    show(shot)
    col = bpy.data.collections[COLLECTION]
    for ob in bpy.context.view_layer.objects:
        ob.select_set(False)
    for ob in col.objects:
        if ob.get('cc_shot') == shot and (ob.type == 'EMPTY' or (ob.type == 'MESH' and ob.parent is not None)):
            ob.select_set(True)
    bpy.ops.export_scene.gltf(filepath=path or os.path.join(OUT_DIR, GLB[shot] + '.glb'), export_format='GLB',
                              use_selection=True, export_apply=True, export_yup=True)
    show('gamme')


def export_light(detail=0.3, tol=0.00004):
    """Export léger pour le moteur (glTF sans compression : GLTFLoader seul suffit), puis reconstruit la scène
    au détail complet."""
    build(detail, tol)
    for shot in GLB:
        export_glb(os.path.join(OUT_DIR, GLB[shot] + '-light.glb'), shot)
    build()


def render_png(path=None, shot='gamme'):
    show(shot)
    bpy.context.scene.render.filepath = path or SHOTS[shot]
    bpy.ops.render.render(write_still=True)
    show('gamme')


if __name__ == '__main__':
    build()
