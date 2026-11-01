"""Cocktails classiques modélisés dans Blender (5.x) : dix cocktails dans leur verre (mojito, piña colada, margarita,
caïpirinha, daiquiri, cosmopolitan, spritz, moscow mule, tequila sunrise, old fashioned), avec glaçons, liquides et
fruits modélisés, sur une table en bois vieilli ; plus un trio (orange, citron vert-menthe, fruits rouges) dans des
gobelets à pied bosselé, comme la photo de départ.

Usage, dans Blender (Text Editor, console Python ou MCP) :
    p = r'.../glass-lab/tools/cocktails-blender.py'
    exec(open(p, encoding='utf-8').read(), {'__file__': p, '__name__': '__main__'})
puis show('mojito'), render_png('mojito'), save_blend(), export_glb().
En ligne de commande (sans interface) :
    blender --background --factory-startup --python tools/cocktails-blender.py -- render [plans…] [--samples N] [--scale P]
    (plans : mojito, pina_colada, …, trio ; aucun = tous), puis `save` et `glb` en option ;
    blender --background --factory-startup --python tools/cocktails-blender.py -- light
    (export léger pour le moteur, assets/cocktails/cocktails-light.glb).

Chaque cocktail est un plan (propriété ck_shot) : sa racine, son verre, son contenu, sa caméra et ses lumières ;
show() masque les autres. Les plans sont alignés sur X, 0,6 m d'axe à axe ; la table et le fond sont communs.

Fruits (procéduraux, matériaux Cycles sans image) :
  agrumes : rondelle (fente pour le buvant), demi-rondelle, quartier, zeste torsadé, écorce ; la coupe montre
            quartiers, membranes, vésicules, ziste et écorce, d'après les UV (u = rayon relatif, v = angle) ;
  menthe (feuilles dentées, nervures, translucidité), ananas (quartier avec écorce et feuilles), cerise, fraise
  (akènes, calice), myrtille (couronne, pruine), framboise (drupéoles).
Les glaçons sont découpés dans le liquide (booléen, jeu de 0,3 mm) : pas de double absorption dans la glace.

Réutilise les outils de copa-cola-blender.py (profils, tour, matériaux, lumières, réglages Cycles).
Unités : mètres, Z vers le haut, base de chaque verre à z = 0.
"""

import math
import os
import random
import sys

import bmesh
import bpy
from mathutils import Matrix, Vector

HERE = os.path.dirname(os.path.abspath(globals().get('__file__', r'I:\03_Code\07_Clone\Moteur-de-rendu\glass-lab\tools\x.py')))
ROOT = os.path.dirname(HERE)
OUT_DIR = os.path.join(ROOT, 'assets', 'cocktails')
SHOT_DIR = os.path.join(ROOT, 'shots', 'cocktails')
COLLECTION = 'Cocktails'

_CC = os.path.join(HERE, 'copa-cola-blender.py')
CC = {'__file__': _CC, '__name__': 'copa_cola'}
exec(compile(open(_CC, encoding='utf-8').read(), _CC, 'exec'), CC)
profile, offset_path, offset_fill, smoothstep = CC['profile'], CC['offset_path'], CC['offset_fill'], CC['smoothstep']
lathe, material, add, solidify, look_at = CC['lathe'], CC['material'], CC['add'], CC['solidify'], CC['look_at']
droplets, revolve_volume = CC['droplets'], CC['revolve_volume']

SPACING = 0.6
RIM_GAP = 0.0003  # jeu entre la face interne du verre et le liquide
# Niveau de détail (build(detail=..., tol=...)) : 1 = rendu Blender ; < 1 = export léger pour le moteur. DETAIL réduit
# les segments autour de l'axe, les gouttes de buée et les grains de sel ; TOL simplifie les profils des verres et des
# liquides (Douglas-Peucker, en mètres).
DETAIL = 1.0
TOL = 0.0


def nseg(n, least=12):
    return max(least, round(n * DETAIL))


# ---------------------------------------------------------------------------------------------------------------
# Nœuds de matériaux

def _sock(nt, v, inp):
    if hasattr(v, 'is_output'):
        nt.links.new(v, inp)
    elif inp.type == 'RGBA' and len(v) == 3:
        inp.default_value = (*v, 1.0)
    else:
        inp.default_value = v


def mathn(nt, op, a, b=0.0):
    n = nt.nodes.new('ShaderNodeMath')
    n.operation = op
    _sock(nt, a, n.inputs[0])
    _sock(nt, b, n.inputs[1])
    return n.outputs[0]


def maprange(nt, v, a, b, c=0.0, d=1.0, smooth=True):
    n = nt.nodes.new('ShaderNodeMapRange')
    if smooth:
        n.interpolation_type = 'SMOOTHSTEP'
    _sock(nt, v, n.inputs['Value'])
    for k, x in (('From Min', a), ('From Max', b), ('To Min', c), ('To Max', d)):
        n.inputs[k].default_value = x
    return n.outputs['Result']


def ramp(nt, fac, stops, interp='LINEAR'):
    """Rampe de couleurs : stops [(position, couleur)] dans l'ordre."""
    n = nt.nodes.new('ShaderNodeValToRGB')
    cr = n.color_ramp
    cr.interpolation = interp
    els = cr.elements
    els[0].position, els[0].color = stops[0][0], (*stops[0][1], 1.0)
    els[1].position, els[1].color = stops[-1][0], (*stops[-1][1], 1.0)
    for p, c in stops[1:-1]:
        els.new(p).color = (*c, 1.0)
    _sock(nt, fac, n.inputs['Fac'])
    return n.outputs['Color']


def mix(nt, fac, a, b):
    n = nt.nodes.new('ShaderNodeMix')
    n.data_type = 'RGBA'
    _sock(nt, fac, n.inputs[0])
    _sock(nt, a, n.inputs[6])
    _sock(nt, b, n.inputs[7])
    return n.outputs[2]


def texc(nt, out='Object'):
    return nt.nodes.new('ShaderNodeTexCoord').outputs[out]


def sep(nt, vec):
    n = nt.nodes.new('ShaderNodeSeparateXYZ')
    nt.links.new(vec, n.inputs[0])
    return n.outputs[0], n.outputs[1], n.outputs[2]


def noise(nt, vec, scale, detail=4.0, rough=0.55, distort=0.0):
    n = nt.nodes.new('ShaderNodeTexNoise')
    _sock(nt, vec, n.inputs['Vector'])
    n.inputs['Scale'].default_value = scale
    n.inputs['Detail'].default_value = detail
    n.inputs['Roughness'].default_value = rough
    n.inputs['Distortion'].default_value = distort
    return n.outputs['Fac']


def voronoi(nt, vec, scale, rand=1.0):
    n = nt.nodes.new('ShaderNodeTexVoronoi')
    _sock(nt, vec, n.inputs['Vector'])
    n.inputs['Scale'].default_value = scale
    n.inputs['Randomness'].default_value = rand
    return n.outputs['Distance']


def scaled(nt, vec, s):
    n = nt.nodes.new('ShaderNodeMapping')
    nt.links.new(vec, n.inputs['Vector'])
    n.inputs['Scale'].default_value = s
    return n.outputs['Vector']


def bump(nt, h, strength, dist):
    n = nt.nodes.new('ShaderNodeBump')
    n.inputs['Strength'].default_value = strength
    n.inputs['Distance'].default_value = dist
    _sock(nt, h, n.inputs['Height'])
    return n.outputs['Normal']


def bsdf_of(m):
    nt = m.node_tree
    return nt, next(n for n in nt.nodes if n.type == 'BSDF_PRINCIPLED')


def fresh(name, *args, **kw):
    """Matériau neuf (les nœuds ajoutés ne s'empilent pas d'une construction à l'autre)."""
    old = bpy.data.materials.get(name)
    if old is not None:
        bpy.data.materials.remove(old)
    return material(name, *args, **kw)


def translucent(m, color, fac):
    """Mélange une part de BSDF translucide (feuilles fines : la lumière passe au travers)."""
    nt, b = bsdf_of(m)
    out = next(n for n in nt.nodes if n.type == 'OUTPUT_MATERIAL')
    tr = nt.nodes.new('ShaderNodeBsdfTranslucent')
    _sock(nt, color, tr.inputs['Color'])
    if 'Normal' in tr.inputs and b.inputs['Normal'].links:
        nt.links.new(b.inputs['Normal'].links[0].from_socket, tr.inputs['Normal'])
    mx = nt.nodes.new('ShaderNodeMixShader')
    mx.inputs[0].default_value = fac
    nt.links.new(b.outputs[0], mx.inputs[1])
    nt.links.new(tr.outputs[0], mx.inputs[2])
    nt.links.new(mx.outputs[0], out.inputs['Surface'])
    return m


# ---------------------------------------------------------------------------------------------------------------
# Matériaux

def citrus_flesh(name, pulp, peel, n, pith=(0.80, 0.80, 0.62)):
    """Coupe d'agrume d'après les UV (u = rayon relatif, v = angle / 2π) : cœur blanc, n quartiers séparés par des
    membranes (largeur constante en mètres, donc plus fines en angle vers l'extérieur), vésicules, ziste, écorce."""
    m = fresh(name, pulp, rough=0.2, extra={'Subsurface Weight': 0.9, 'Subsurface Radius': (1.0, 0.75, 0.35),
                                             'Subsurface Scale': 0.004, 'Coat Weight': 0.3, 'Coat Roughness': 0.1})
    nt, b = bsdf_of(m)
    u, v, _ = sep(nt, texc(nt, 'UV'))
    seg = mathn(nt, 'FRACT', mathn(nt, 'MULTIPLY', v, float(n)))
    d = mathn(nt, 'MINIMUM', seg, mathn(nt, 'SUBTRACT', 1.0, seg))
    arc = mathn(nt, 'MULTIPLY', mathn(nt, 'MULTIPLY', d, 2 * math.pi / n), u)
    memb = maprange(nt, arc, 0.016, 0.034, 1.0, 0.0)
    ves = voronoi(nt, scaled(nt, texc(nt), (1.0, 1.0, 1.0)), 420.0)
    dark = tuple(c * 0.55 for c in pulp)
    light = tuple(min(1.0, c * 1.25 + 0.04) for c in pulp)
    body = ramp(nt, ves, [(0.0, light), (0.45, pulp), (1.0, dark)])
    memc = tuple(0.25 * a + 0.75 * p for a, p in zip(pulp, pith))
    body = mix(nt, mathn(nt, 'MULTIPLY', memb, 0.9), body, memc)
    region = ramp(nt, u, [(0.0, pith), (0.935, pith), (0.955, peel), (1.0, peel)])
    mask = ramp(nt, u, [(0.0, (1, 1, 1)), (0.035, (1, 1, 1)), (0.06, (0, 0, 0)), (0.86, (0, 0, 0)),
                        (0.89, (1, 1, 1)), (1.0, (1, 1, 1))])
    nt.links.new(mix(nt, mask, body, region), b.inputs['Base Color'])
    h = mathn(nt, 'SUBTRACT', mathn(nt, 'MULTIPLY', ves, 0.7), memb)
    nt.links.new(bump(nt, h, 0.35, 0.0005), b.inputs['Normal'])
    return m


def citrus_peel(name, c1, c2):
    """Écorce : deux teintes bruitées, glandes à huile en creux, cireuse."""
    m = fresh(name, c1, rough=0.38, coat=0.35, coat_rough=0.2,
              extra={'Subsurface Weight': 0.15, 'Subsurface Radius': (1.0, 0.6, 0.3), 'Subsurface Scale': 0.002})
    nt, b = bsdf_of(m)
    o = texc(nt)
    nt.links.new(ramp(nt, noise(nt, o, 90.0, 3.0), [(0.3, c1), (0.7, c2)]), b.inputs['Base Color'])
    nt.links.new(bump(nt, voronoi(nt, o, 650.0), 0.25, 0.0003), b.inputs['Normal'])
    return m


def leaf_mat(name, c, vein, veins=8.0, transl=0.3, quilt=0.4):
    """Feuille d'après les UV (u le long, v en travers) : nervure médiane, nervures latérales, gaufrage, translucide."""
    m = fresh(name, c, rough=0.42, coat=0.25, coat_rough=0.15)
    nt, b = bsdf_of(m)
    s, v, _ = sep(nt, texc(nt, 'UV'))
    w = mathn(nt, 'MULTIPLY', mathn(nt, 'ABSOLUTE', mathn(nt, 'SUBTRACT', v, 0.5)), 2.0)
    mid = maprange(nt, w, 0.0, 0.07, 1.0, 0.0)
    vm = mid
    if veins:
        f = mathn(nt, 'FRACT', mathn(nt, 'SUBTRACT', mathn(nt, 'MULTIPLY', s, veins), mathn(nt, 'MULTIPLY', w, 1.4)))
        lat = maprange(nt, mathn(nt, 'MINIMUM', f, mathn(nt, 'SUBTRACT', 1.0, f)), 0.0, 0.07, 1.0, 0.0)
        lat = mathn(nt, 'MULTIPLY', lat, maprange(nt, w, 0.95, 0.55, 0.0, 1.0))
        vm = mathn(nt, 'MAXIMUM', mid, mathn(nt, 'MULTIPLY', lat, 0.8))
    tone = ramp(nt, noise(nt, texc(nt), 120.0, 3.0), [(0.3, tuple(x * 0.8 for x in c)), (0.7, c)])
    nt.links.new(mix(nt, mathn(nt, 'MULTIPLY', vm, 0.75), tone, vein), b.inputs['Base Color'])
    h = mathn(nt, 'SUBTRACT', mathn(nt, 'MULTIPLY', noise(nt, texc(nt), 260.0, 2.0), quilt), vm)
    nt.links.new(bump(nt, h, 0.3, 0.0004), b.inputs['Normal'])
    return translucent(m, tuple(min(1.0, x * 1.6) for x in c), transl)


def strawberry_mat():
    m = fresh('CK_Fraise', (0.6, 0.02, 0.03), rough=0.28, coat=0.7, coat_rough=0.12,
              extra={'Subsurface Weight': 0.35, 'Subsurface Radius': (1.0, 0.25, 0.2), 'Subsurface Scale': 0.003})
    nt, b = bsdf_of(m)
    o = texc(nt)
    _, _, z = sep(nt, o)
    zn = mathn(nt, 'ADD', mathn(nt, 'DIVIDE', z, 0.035), mathn(nt, 'MULTIPLY', noise(nt, o, 160.0), 0.12))
    nt.links.new(ramp(nt, zn, [(0.0, (0.22, 0.002, 0.008)), (0.45, (0.40, 0.004, 0.012)), (0.80, (0.48, 0.012, 0.016)),
                               (0.93, (0.70, 0.20, 0.08)), (1.0, (0.75, 0.50, 0.30))]), b.inputs['Base Color'])
    nt.links.new(bump(nt, noise(nt, o, 500.0, 2.0), 0.15, 0.0003), b.inputs['Normal'])
    return m


def blueberry_mat():
    """Myrtille : bleu-noir sous une pruine cireuse bleutée, inégale."""
    m = fresh('CK_Myrtille', (0.02, 0.025, 0.07), rough=0.55,
              extra={'Sheen Weight': 1.0, 'Sheen Tint': (0.45, 0.52, 0.72, 1.0), 'Sheen Roughness': 0.35})
    nt, b = bsdf_of(m)
    o = texc(nt)
    nt.links.new(ramp(nt, noise(nt, o, 220.0, 3.0), [(0.35, (0.012, 0.014, 0.04)), (0.65, (0.07, 0.08, 0.17))]),
                 b.inputs['Base Color'])
    nt.links.new(bump(nt, noise(nt, o, 700.0, 2.0), 0.1, 0.0002), b.inputs['Normal'])
    return m


def pineapple_flesh():
    m = fresh('CK_AnanasChair', (0.95, 0.65, 0.08), rough=0.2,
              extra={'Subsurface Weight': 0.8, 'Subsurface Radius': (1.0, 0.8, 0.3), 'Subsurface Scale': 0.005,
                     'Coat Weight': 0.4, 'Coat Roughness': 0.1})
    nt, b = bsdf_of(m)
    u, v, _ = sep(nt, texc(nt, 'UV'))
    # Fibres rayonnantes : bruit étiré le long du rayon (u varie lentement, v vite).
    cmb = nt.nodes.new('ShaderNodeCombineXYZ')
    nt.links.new(mathn(nt, 'MULTIPLY', u, 6.0), cmb.inputs[0])
    nt.links.new(mathn(nt, 'MULTIPLY', v, 900.0), cmb.inputs[1])
    fib = noise(nt, cmb.outputs[0], 1.0, 3.0)
    flesh = ramp(nt, fib, [(0.3, (0.80, 0.48, 0.03)), (0.7, (0.98, 0.72, 0.12))])
    region = ramp(nt, u, [(0.0, (0.92, 0.80, 0.42)), (0.30, (0.92, 0.80, 0.42)), (0.36, (0.0, 0.0, 0.0)),
                          (0.90, (0.0, 0.0, 0.0)), (0.93, (0.55, 0.40, 0.10)), (1.0, (0.30, 0.18, 0.05))])
    mask = ramp(nt, u, [(0.0, (1, 1, 1)), (0.30, (1, 1, 1)), (0.36, (0, 0, 0)), (0.90, (0, 0, 0)),
                        (0.93, (1, 1, 1)), (1.0, (1, 1, 1))])
    nt.links.new(mix(nt, mask, flesh, region), b.inputs['Base Color'])
    nt.links.new(bump(nt, fib, 0.3, 0.0004), b.inputs['Normal'])
    return m


def pineapple_skin():
    """Écorce d'ananas : yeux en losange (cellules de Voronoï), creux sombres, bords verts-jaunes."""
    m = fresh('CK_AnanasEcorce', (0.35, 0.22, 0.05), rough=0.6)
    nt, b = bsdf_of(m)
    o = scaled(nt, texc(nt), (1.0, 1.0, 1.4))
    vor = voronoi(nt, o, 110.0, 0.35)
    nt.links.new(ramp(nt, vor, [(0.0, (0.10, 0.05, 0.01)), (0.25, (0.30, 0.17, 0.03)), (0.55, (0.55, 0.42, 0.08)),
                                (0.85, (0.30, 0.38, 0.06))]), b.inputs['Base Color'])
    nt.links.new(bump(nt, vor, 0.8, 0.0015), b.inputs['Normal'])
    return m


def copper():
    """Cuivre martelé : facettes (Voronoï) en relief, teinte inégale."""
    m = fresh('CK_Cuivre', (0.93, 0.55, 0.40), rough=0.22, metal=1.0)
    nt, b = bsdf_of(m)
    o = texc(nt)
    nt.links.new(ramp(nt, noise(nt, o, 30.0, 4.0), [(0.3, (0.80, 0.42, 0.28)), (0.7, (0.96, 0.62, 0.46))]),
                 b.inputs['Base Color'])
    b.inputs['Roughness'].default_value = 0.2
    nt.links.new(bump(nt, voronoi(nt, o, 75.0), 0.35, 0.001), b.inputs['Normal'])
    return m


def weathered_wood():
    """Table en planches de bois vieilli, grisé (comme la photo) : planches le long de X, joints sombres, veines."""
    m = fresh('CK_Table', (0.3, 0.28, 0.25), rough=0.85)
    nt, b = bsdf_of(m)
    o = texc(nt)
    br = nt.nodes.new('ShaderNodeTexBrick')
    br.offset = 0.37
    nt.links.new(o, br.inputs['Vector'])
    for k, val in (('Scale', 1.0), ('Mortar Size', 0.003), ('Mortar Smooth', 0.4), ('Bias', 0.0),
                   ('Brick Width', 2.4), ('Row Height', 0.115)):
        br.inputs[k].default_value = val
    br.inputs['Color1'].default_value = (0.85, 0.85, 0.85, 1.0)
    br.inputs['Color2'].default_value = (1.1, 1.08, 1.05, 1.0)
    wave = nt.nodes.new('ShaderNodeTexWave')
    wave.wave_type = 'BANDS'
    wave.bands_direction = 'Y'
    nt.links.new(scaled(nt, o, (0.5, 7.0, 1.0)), wave.inputs['Vector'])
    for k, val in (('Scale', 2.5), ('Distortion', 22.0), ('Detail', 8.0), ('Detail Scale', 1.5)):
        wave.inputs[k].default_value = val
    grain = ramp(nt, wave.outputs['Fac'], [(0.0, (0.04, 0.036, 0.03)), (0.45, (0.13, 0.12, 0.105)),
                                           (1.0, (0.24, 0.225, 0.20))])
    stain = noise(nt, scaled(nt, o, (0.5, 3.0, 1.0)), 3.0, 5.0)
    grain = mix(nt, maprange(nt, stain, 0.4, 0.75, 0.0, 0.6), grain, (0.07, 0.065, 0.055))
    tinted = mathn_rgb(nt, grain, br.outputs['Color'])
    nt.links.new(mix(nt, br.outputs['Fac'], tinted, (0.015, 0.013, 0.011)), b.inputs['Base Color'])
    h = mathn(nt, 'SUBTRACT', mathn(nt, 'MULTIPLY', wave.outputs['Fac'], 0.35), br.outputs['Fac'])
    nt.links.new(bump(nt, h, 0.6, 0.002), b.inputs['Normal'])
    return m


def mathn_rgb(nt, a, b):
    n = nt.nodes.new('ShaderNodeMix')
    n.data_type = 'RGBA'
    n.blend_type = 'MULTIPLY'
    n.inputs[0].default_value = 1.0
    _sock(nt, a, n.inputs[6])
    _sock(nt, b, n.inputs[7])
    return n.outputs[2]


def sunrise_mat(z0, z1):
    """Tequila sunrise : grenadine rouge au fond, jus d'orange trouble au-dessus, fondu entre les deux (le volume
    suit la hauteur, coordonnées de l'objet)."""
    m = fresh('CK_Sunrise', (1.0, 1.0, 1.0), rough=0.0, trans=1.0, ior=1.34)
    nt, b = bsdf_of(m)
    out = next(n for n in nt.nodes if n.type == 'OUTPUT_MATERIAL')
    _, _, z = sep(nt, texc(nt))
    t = maprange(nt, z, z0, z1, 0.0, 1.0, smooth=False)
    ab = nt.nodes.new('ShaderNodeVolumeAbsorption')
    nt.links.new(ramp(nt, t, [(0.0, (0.80, 0.02, 0.06)), (0.28, (0.85, 0.08, 0.06)), (0.55, (0.97, 0.45, 0.06)),
                              (1.0, (0.98, 0.62, 0.10))]), ab.inputs['Color'])
    nt.links.new(maprange(nt, t, 0.3, 0.65, 90.0, 28.0), ab.inputs['Density'])
    sc = nt.nodes.new('ShaderNodeVolumeScatter')
    sc.inputs['Color'].default_value = (1.0, 0.62, 0.15, 1.0)
    nt.links.new(maprange(nt, t, 0.3, 0.65, 0.0, 45.0), sc.inputs['Density'])
    if 'Anisotropy' in sc.inputs:
        sc.inputs['Anisotropy'].default_value = 0.6
    ad = nt.nodes.new('ShaderNodeAddShader')
    nt.links.new(ab.outputs[0], ad.inputs[0])
    nt.links.new(sc.outputs[0], ad.inputs[1])
    nt.links.new(ad.outputs[0], out.inputs['Volume'])
    return m


def ice_mat():
    m = fresh('CK_Glace', (1.0, 1.0, 1.0), rough=0.02, trans=1.0, ior=1.31, scatter=((1.0, 1.0, 1.0), 6.0, 0.3))
    nt, b = bsdf_of(m)
    nt.links.new(bump(nt, noise(nt, texc(nt), 90.0, 3.0), 0.12, 0.0006), b.inputs['Normal'])
    return m


def liquid(name, color, density, scatter=None):
    return fresh(name, (1.0, 1.0, 1.0), rough=0.0, trans=1.0, ior=1.34, absorb=(color, density), scatter=scatter)


def materials():
    lime_peel, lime_pulp = (0.03, 0.16, 0.008), (0.30, 0.55, 0.035)
    orange_peel, orange_pulp = (0.75, 0.16, 0.005), (0.82, 0.16, 0.004)
    M = {
        'verre': fresh('CK_Verre', (0.97, 0.99, 0.985), rough=0.0, trans=1.0, ior=1.52),
        'eau': fresh('CK_Eau', (1.0, 1.0, 1.0), rough=0.0, trans=1.0, ior=1.33),
        'glace': ice_mat(),
        'bulle': fresh('CK_Bulle', (1.0, 1.0, 1.0), rough=0.0, trans=1.0, ior=0.746),
        'citron_chair': citrus_flesh('CK_CitronVertChair', lime_pulp, lime_peel, 10, pith=(0.78, 0.82, 0.60)),
        'citron_ecorce': citrus_peel('CK_CitronVertEcorce', lime_peel, (0.13, 0.36, 0.03)),
        'orange_chair': citrus_flesh('CK_OrangeChair', orange_pulp, orange_peel, 11, pith=(0.85, 0.78, 0.58)),
        'orange_ecorce': citrus_peel('CK_OrangeEcorce', orange_peel, (0.90, 0.36, 0.02)),
        'ziste_orange': fresh('CK_ZisteOrange', (0.85, 0.75, 0.52), rough=0.6,
                              extra={'Subsurface Weight': 0.5, 'Subsurface Radius': (1.0, 0.8, 0.5),
                                     'Subsurface Scale': 0.002}),
        'menthe': leaf_mat('CK_Menthe', (0.02, 0.13, 0.008), (0.07, 0.24, 0.03), quilt=0.7),
        'tige': fresh('CK_Tige', (0.06, 0.16, 0.03), rough=0.5),
        'calice': leaf_mat('CK_Calice', (0.03, 0.12, 0.015), (0.07, 0.2, 0.03), veins=0.0, quilt=0.1),
        'ananas_feuille': leaf_mat('CK_AnanasFeuille', (0.04, 0.12, 0.05), (0.08, 0.18, 0.08), veins=0.0, quilt=0.1,
                                   transl=0.15),
        'fraise': strawberry_mat(),
        'akene': fresh('CK_Akene', (0.65, 0.45, 0.08), rough=0.45),
        'myrtille': blueberry_mat(),
        'framboise': fresh('CK_Framboise', (0.45, 0.01, 0.05), rough=0.3, coat=0.5, coat_rough=0.15,
                           extra={'Subsurface Weight': 0.8, 'Subsurface Radius': (1.0, 0.2, 0.3),
                                  'Subsurface Scale': 0.003}),
        'cerise': fresh('CK_Cerise', (0.42, 0.0, 0.01), rough=0.15, coat=1.0, coat_rough=0.03,
                        extra={'Subsurface Weight': 0.5, 'Subsurface Radius': (1.0, 0.1, 0.1),
                               'Subsurface Scale': 0.002}),
        'cerise_noire': fresh('CK_CeriseNoire', (0.06, 0.0, 0.005), rough=0.12, coat=1.0, coat_rough=0.03),
        'queue': fresh('CK_Queue', (0.12, 0.10, 0.03), rough=0.6),
        'ananas_chair': pineapple_flesh(),
        'ananas_ecorce': pineapple_skin(),
        'sel': fresh('CK_Sel', (0.95, 0.95, 0.95), rough=0.12, trans=0.55, ior=1.54),
        'paille': fresh('CK_Paille', (0.012, 0.012, 0.013), rough=0.55),
        'pique': fresh('CK_Pique', (0.55, 0.40, 0.22), rough=0.6),
        'cuivre': copper(),
        'colada': fresh('CK_Colada', (0.92, 0.84, 0.62), rough=0.4,
                        extra={'Subsurface Weight': 1.0, 'Subsurface Radius': (1.0, 0.85, 0.6),
                               'Subsurface Scale': 0.006}),
        'table': weathered_wood(),
        'fond': fresh('CK_Fond', (0.3, 0.28, 0.25), rough=0.9,
                      extra={'Emission Color': (0.85, 0.80, 0.72, 1.0), 'Emission Strength': 0.35}),
        # Liquides : coefficient d'absorption = densité × (1 − couleur), par mètre.
        'mojito': liquid('CK_LiqMojito', (0.97, 0.99, 0.88), 4.0, scatter=((1.0, 1.0, 1.0), 4.0, 0.5)),
        'margarita': liquid('CK_LiqMargarita', (0.95, 0.98, 0.78), 14.0, scatter=((1.0, 1.0, 0.92), 35.0, 0.6)),
        'caipi': liquid('CK_LiqCaipi', (0.97, 0.99, 0.86), 5.0, scatter=((1.0, 1.0, 1.0), 12.0, 0.6)),
        'daiquiri': liquid('CK_LiqDaiquiri', (0.94, 0.98, 0.80), 12.0, scatter=((1.0, 1.0, 0.95), 22.0, 0.7)),
        'cosmo': liquid('CK_LiqCosmo', (0.95, 0.30, 0.42), 45.0),
        'spritz': liquid('CK_LiqSpritz', (0.98, 0.55, 0.05), 50.0),
        'mule': liquid('CK_LiqMule', (0.96, 0.88, 0.62), 18.0, scatter=((1.0, 1.0, 0.95), 25.0, 0.6)),
        'whisky': liquid('CK_LiqWhisky', (0.82, 0.42, 0.12), 65.0),
        'punch': liquid('CK_LiqPunch', (0.93, 0.10, 0.20), 55.0),
        'orange_jus': liquid('CK_LiqOrange', (0.98, 0.72, 0.07), 45.0),
    }
    return M


# ---------------------------------------------------------------------------------------------------------------
# Construction de maillages

class Mesh:
    """bmesh avec une couche UV ; les faces dédoublonnent les sommets répétés (pôles, axes)."""

    def __init__(self, name):
        self.name = name
        self.bm = bmesh.new()
        self.uv = self.bm.loops.layers.uv.new('UVMap')

    def v(self, co):
        return self.bm.verts.new(co)

    def face(self, verts, uvs, mat=0, smooth=True):
        q = []
        for vv, uv in zip(verts, uvs):
            if not any(vv is o[0] for o in q):
                q.append((vv, uv))
        if len(q) < 3:
            return None
        try:
            f = self.bm.faces.new([x[0] for x in q])
        except ValueError:
            return None
        for loop, (_, uv) in zip(f.loops, q):
            loop[self.uv].uv = uv
        f.material_index = mat
        f.smooth = smooth
        return f

    def grid(self, rows, uvs, mat=0, smooth=True):
        for j in range(len(rows) - 1):
            A, B, UA, UB = rows[j], rows[j + 1], uvs[j], uvs[j + 1]
            for i in range(len(A) - 1):
                self.face((A[i], A[i + 1], B[i + 1], B[i]), (UA[i], UA[i + 1], UB[i + 1], UB[i]), mat, smooth)

    def finish(self, recalc=True, outward=None):
        bmesh.ops.remove_doubles(self.bm, verts=self.bm.verts, dist=1e-7)
        if recalc:
            bmesh.ops.recalc_face_normals(self.bm, faces=self.bm.faces)
        if outward is not None and self.bm.faces:
            f = self.bm.faces[0]
            if f.normal.dot(outward(f.calc_center_median())) < 0:
                bmesh.ops.reverse_faces(self.bm, faces=self.bm.faces)
        me = bpy.data.meshes.new(self.name)
        self.bm.to_mesh(me)
        self.bm.free()
        return me


def frame3(x, y):
    """Rotation dont l'axe local X vaut x et Y vaut y (orthonormalisé)."""
    x = Vector(x).normalized()
    z = x.cross(Vector(y)).normalized()
    y = z.cross(x)
    return Matrix((x, y, z)).transposed()


def place(ob, loc, rot=None, scale=1.0):
    m = Matrix.Translation(Vector(loc))
    if rot is not None:
        m = m @ (rot.to_4x4() if len(rot) == 3 else rot)
    ob.matrix_basis = m @ Matrix.Scale(scale, 4)
    return ob


def group(col, name, parent, loc=(0, 0, 0), rot=None, scale=1.0):
    e = bpy.data.objects.new(name, None)
    e.empty_display_type = 'PLAIN_AXES'
    e.empty_display_size = 0.01
    col.objects.link(e)
    e.parent = parent
    return place(e, loc, rot, scale)


def slab(name, R, t, span, a0, n, r0=0.0, nr=12, na=96):
    nr, na = max(4, round(nr * DETAIL)), nseg(na, 24)
    """Tranche d'un fruit dans le plan XY local, épaisseur t (Z) : secteur d'anneau r0..R, angles a0..a0+span.
    Matériaux : 0 la coupe (UV u = r/R, v = angle/2π), 1 l'écorce (bord extérieur). Bords légèrement arrondis.
    Les faces de coupe radiales (secteur partiel) et l'anneau intérieur (r0 > 0) prennent la coupe, au milieu
    d'un quartier (v = 0,5/n) : pas de membrane."""
    m = Mesh(name)
    full = span >= 2 * math.pi - 1e-6
    k = max(6, round(na * span / (2 * math.pi)))
    angs = [a0 + span * i / k for i in range(k + 1)]
    vv = [span * i / k / (2 * math.pi) for i in range(k + 1)]
    Rf = R * 0.985

    def ring(r, z):
        row = [m.v((r * math.cos(a), r * math.sin(a), z)) for a in (angs[:-1] if full else angs)]
        if full:
            row.append(row[0])
        return row

    rs = [r0 + (Rf - r0) * j / nr for j in range(nr + 1)]
    faces = {}
    for side, z in (('haut', t / 2), ('bas', -t / 2)):
        rows = [ring(r, z) if r > 1e-7 else [m.v((0.0, 0.0, z))] * (k + 1) for r in rs]
        m.grid(rows, [[(r / R, v) for v in vv] for r in rs], 0)
        faces[side] = rows
    band = [faces['haut'][-1], ring(R, t / 4), ring(R, -t / 4), faces['bas'][-1]]
    m.grid(band, [[(v, f) for v in vv] for f in (0.0, 0.3, 0.7, 1.0)], 1)
    mid = 0.5 / n
    if r0 > 0:
        inner = [faces['haut'][0], ring(r0 * 0.99, 0.0), faces['bas'][0]]
        m.grid(inner, [[(r0 / R, v) for v in vv] for _ in inner], 0)
    if not full:
        for i in (0, k):
            line_t = [row[i] for row in faces['haut']] + [band[1][i]]
            line_b = [row[i] for row in faces['bas']] + [band[2][i]]
            us = [(r / R, mid) for r in rs] + [(1.0, mid)]
            m.grid([line_t, line_b], [us, us], 0, smooth=False)
    me = m.finish()
    return me


def citrus_wedge(name, a, b, span, n, ns=28, nk=10, nq=6):
    """Quartier d'agrume coupé dans la longueur : fruit ellipsoïde (demi-longueur a sur X, rayon b), secteur
    d'angle span autour de X. Matériaux : 0 coupe (UV u = distance relative à l'axe), 1 écorce."""
    m = Mesh(name)

    def rho(s):
        return b * math.sqrt(max(1.0 - s * s, 0.0)) * (1.0 + 0.06 * math.exp(-((abs(s) - 0.93) / 0.05) ** 2))

    S = [-math.cos(math.pi * i / ns) for i in range(ns + 1)]
    phis = [span * k / nk for k in range(nk + 1)]
    outer = [[m.v((a * s, rho(s) * math.cos(p), rho(s) * math.sin(p))) for p in phis] for s in S]
    m.grid(outer, [[(k / nk, i / ns) for k in range(nk + 1)] for i in range(ns + 1)], 1)
    axis = [m.v((a * s * 0.97, 0.0, 0.0)) for s in S]
    for k in (0, nk):
        p = phis[k]
        rows = []
        for i, s in enumerate(S):
            r = rho(s)
            row = [axis[i]] + [m.v((a * s, r * q / nq * math.cos(p), r * q / nq * math.sin(p))) for q in range(1, nq)]
            rows.append(row + [outer[i][k]])
        m.grid(rows, [[(q / nq, 0.5 / n) for q in range(nq + 1)] for _ in S], 0, smooth=False)
    return m.finish()


def leaf(m, M, L, W, serr=9, fold=0.25, curl=0.15, mat=0, ns=14, nw=4, seed=0):
    """Feuille dans le Mesh m (repère M : X le long, Y en travers, Z normale) : contour ovale pointu, bord denté,
    pliée en V le long de la nervure, recourbée."""
    rnd = random.Random(seed)
    ph = rnd.uniform(0, 6.28)
    rows, uvs = [], []
    for i in range(ns + 1):
        s = i / ns
        h = 0.5 * W * math.sin(math.pi * min(s ** 0.72, 1.0)) ** 0.85
        tooth = 1.0 - 0.13 * ((s * serr + 0.3) % 1.0) if serr else 1.0
        row = []
        for j in range(-nw, nw + 1):
            w = j / nw
            y = w * h * (tooth if abs(j) == nw else 1.0)
            z = fold * abs(y) + curl * L * s * s + 0.0003 * math.sin(19 * s + 7 * w + ph) * (1 - abs(w))
            row.append(m.v(M @ Vector((s * L, y, z))))
        rows.append(row)
        uvs.append([(s, 0.5 + 0.5 * j / nw) for j in range(-nw, nw + 1)])
    m.grid(rows, uvs, mat)


def tube(m, pts, radii, sides=8, mat=0, cap=True):
    """Tige : anneaux le long d'une polyligne (Vector)."""
    rings = []
    n = len(pts)
    for k, p in enumerate(pts):
        t = (pts[min(k + 1, n - 1)] - pts[max(k - 1, 0)]).normalized()
        q = t.to_track_quat('Z', 'Y')
        ring = [m.v(p + q @ Vector((radii[k] * math.cos(2 * math.pi * i / sides),
                                    radii[k] * math.sin(2 * math.pi * i / sides), 0.0))) for i in range(sides)]
        rings.append(ring + [ring[0]])
    m.grid(rings, [[(i / sides, k / (n - 1)) for i in range(sides + 1)] for k in range(n)], mat)
    if cap:
        for ring, p in ((rings[0], pts[0]), (rings[-1], pts[-1])):
            c = m.v(p)
            for i in range(sides):
                m.face((c, ring[i], ring[i + 1]), ((0.5, 0.5),) * 3, mat)


def surface_points(prof, n, z0, z1, seed, rmod=None):
    """n points répartis (spirale de Fibonacci) sur la surface de révolution du profil, entre z0 et z1 :
    (position, normale sortante)."""
    up = [p for p in prof if z0 - 0.002 <= p[1] <= z1 + 0.002]
    out = []
    rnd = random.Random(seed)
    golden = math.pi * (3 - math.sqrt(5))
    for i in range(n):
        z = z0 + (z1 - z0) * (i + 0.5) / n
        t = i * golden + rnd.uniform(-0.15, 0.15)
        seg = next(((a, b) for a, b in zip(up, up[1:]) if a[1] <= z <= b[1]), None)
        if seg is None:
            continue
        a, b = seg
        f = (z - a[1]) / ((b[1] - a[1]) or 1.0)
        r = a[0] + f * (b[0] - a[0])
        if rmod:
            r *= rmod(t, r, z)[0]
        dr, dz = b[0] - a[0], b[1] - a[1]
        l = math.hypot(dr, dz) or 1.0
        c, s = math.cos(t), math.sin(t)
        out.append((Vector((r * c, r * s, z)), Vector((dz / l * c, dz / l * s, -dr / l))))
    return out


# ---------------------------------------------------------------------------------------------------------------
# Fruits

def lime_wheel(col, M, parent, name, R=0.025, t=0.0045, gap=0.16, half=False):
    """Rondelle de citron vert (ou d'orange : M['orange_*'] via orange_wheel). gap : fente pour le buvant (vers −Y
    local) ; half : demi-rondelle."""
    span, a0 = (math.pi, 0.0) if half else (2 * math.pi - gap, -math.pi / 2 + gap / 2)
    ob = add(col, name, slab(name, R, t, span, a0, 10), M['citron_chair'], parent)
    ob.data.materials.append(M['citron_ecorce'])
    return ob


def orange_wheel(col, M, parent, name, R=0.033, t=0.005, gap=0.14, half=False):
    span, a0 = (math.pi, 0.0) if half else (2 * math.pi - gap, -math.pi / 2 + gap / 2)
    ob = add(col, name, slab(name, R, t, span, a0, 11), M['orange_chair'], parent)
    ob.data.materials.append(M['orange_ecorce'])
    return ob


def lime_wedge(col, M, parent, name):
    ob = add(col, name, citrus_wedge(name, 0.030, 0.0225, math.pi / 4, 10), M['citron_chair'], parent)
    ob.data.materials.append(M['citron_ecorce'])
    return ob


def mint_sprig(col, M, parent, name, h=0.075, pairs=4, seed=1):
    """Brin de menthe : tige, paires de feuilles opposées croisées (décussées), plus petites vers le haut,
    bourgeon terminal. La base est à l'origine, le brin monte selon +Z."""
    rnd = random.Random(seed)
    m = Mesh(name)
    lean = Vector((rnd.uniform(-1, 1), rnd.uniform(-1, 1), 0.0)) * 0.08
    pts = [Vector((0.0, 0.0, h * k / 10)) + lean * (k / 10) ** 2 * h * 3 for k in range(11)]
    tube(m, pts, [0.0014 - 0.0006 * k / 10 for k in range(11)], 7, mat=1)
    sizes = [0.019, 0.027, 0.033, 0.037, 0.038][:pairs]
    for k, L in enumerate(sizes):
        z = h * (0.96 - 0.10 * k - 0.025 * k * k)
        base = pts[0].lerp(pts[-1], z / h)
        yaw0 = math.pi / 4 + (k % 2) * math.pi / 2 + rnd.uniform(-0.25, 0.25)
        pitch = math.radians(62 - 7 * k)
        for yaw in (yaw0, yaw0 + math.pi):
            yaw += rnd.uniform(-0.15, 0.15)
            x = Vector((math.cos(pitch) * math.cos(yaw), math.cos(pitch) * math.sin(yaw), math.sin(pitch)))
            y = Matrix.Rotation(rnd.uniform(-0.5, 0.5), 3, x) @ Vector((-math.sin(yaw), math.cos(yaw), 0.0))
            leaf(m, Matrix.Translation(base) @ frame3(x, y).to_4x4(), L, L * 0.74, serr=11,
                 fold=0.16, curl=-0.42 + 0.06 * k, seed=seed * 10 + k)
    # bourgeon : deux petites feuilles dressées
    for k, yaw in enumerate((0.3, 0.3 + math.pi, 0.3 + math.pi / 2, 0.3 - math.pi / 2)):
        x = Vector((0.45 * math.cos(yaw), 0.45 * math.sin(yaw), 1.0))
        L = 0.011 if k < 2 else 0.007
        leaf(m, Matrix.Translation(pts[-1]) @ frame3(x, (-math.sin(yaw), math.cos(yaw), 0)).to_4x4(), L, L * 0.6,
             serr=7, fold=0.5, curl=0.15)
    ob = add(col, name, m.finish(recalc=False), M['menthe'], parent)
    ob.data.materials.append(M['tige'])
    return ob


def mint_leaf(col, M, parent, name, L=0.03, seed=0):
    m = Mesh(name)
    leaf(m, Matrix.Translation((-L / 2, 0, 0)), L, L * 0.62, serr=9, fold=0.12, curl=0.05, seed=seed)
    return add(col, name, m.finish(recalc=False), M['menthe'], parent)


STRAWBERRY = [(0.0, 0.0), (0.0035, 0.0016), (0.0075, 0.0055), (0.0108, 0.011), (0.0130, 0.0175), (0.0140, 0.0235),
              (0.0136, 0.0285), (0.0118, 0.0322), (0.0080, 0.0345), (0.0035, 0.0352), (0.0, 0.0350)]


def strawberry(col, M, parent, name, loc, rot=None, scale=1.0, seed=3):
    """Fraise : cœur conique bosselé, akènes jaunes à demi enfoncés, calice de sépales et queue."""
    g = group(col, name, parent, loc, rot, scale)
    prof = profile(STRAWBERRY, 70)
    a, b = random.Random(seed).uniform(0, 6), random.Random(seed + 1).uniform(0, 6)

    def lumpy(t, r, z):
        return 1.0 + 0.035 * math.sin(3 * t + a) + 0.02 * math.sin(5 * t + z * 300 + b), 0.0

    add(col, name + '_chair', lathe(name + '_chair', prof, nseg(64, 16), lumpy), M['fraise'], g)
    bm = bmesh.new()
    for p, nrm in surface_points(prof, 230, 0.0025, 0.0315, seed, lumpy):
        rot_s = nrm.to_track_quat('Z', 'Y').to_matrix().to_4x4()
        bmesh.ops.create_uvsphere(bm, u_segments=6, v_segments=4, radius=1.0,
                                  matrix=Matrix.Translation(p - nrm * 0.0001) @ rot_s @
                                  Matrix.Diagonal((0.00045, 0.00045, 0.0007, 1.0)))
    me = bpy.data.meshes.new(name + '_akenes')
    bm.to_mesh(me)
    bm.free()
    add(col, name + '_akenes', me, M['akene'], g)
    m = Mesh(name + '_calice')
    rnd = random.Random(seed)
    for k in range(9):
        yaw = 2 * math.pi * k / 9 + rnd.uniform(-0.1, 0.1)
        pitch = math.radians(rnd.uniform(-25, -5))
        x = Vector((math.cos(pitch) * math.cos(yaw), math.cos(pitch) * math.sin(yaw), math.sin(pitch)))
        leaf(m, Matrix.Translation((0, 0, 0.0346)) @ frame3(x, (-math.sin(yaw), math.cos(yaw), 0)).to_4x4(),
             rnd.uniform(0.011, 0.015), 0.0055, serr=0, fold=0.3, curl=0.12, seed=k)
    tube(m, [Vector((0, 0, 0.034)), Vector((0.0005, 0, 0.040)), Vector((0.0018, 0, 0.046))],
         [0.0012, 0.0010, 0.0009], 7, mat=1)
    ob = add(col, name + '_calice', m.finish(recalc=False), M['calice'], g)
    ob.data.materials.append(M['tige'])
    return g


def blueberry(col, M, parent, name, loc, rot=None, scale=1.0):
    prof = profile([(0.0, 0.0003), (0.0030, 0.0006), (0.0051, 0.0022), (0.0058, 0.0048), (0.0053, 0.0078),
                    (0.0040, 0.0093), (0.0027, 0.0097), (0.0021, 0.0100), (0.0016, 0.0092), (0.0, 0.0089)], 40)

    def crown(t, r, z):
        w = smoothstep(0.0090, 0.0099, z)
        return 1.0 + 0.30 * w * math.cos(5 * t), 0.0004 * w * math.cos(5 * t)

    ob = add(col, name, lathe(name, prof, nseg(40, 15), crown), M['myrtille'], parent)
    return place(ob, loc, rot, scale)


def raspberry(col, M, parent, name, loc, rot=None, scale=1.0, seed=5):
    """Framboise : drupéoles en spirale sur un dôme creux (ouvert en dessous, où était le réceptacle)."""
    bm = bmesh.new()
    rnd = random.Random(seed)
    golden = math.pi * (3 - math.sqrt(5))
    n = 80
    for i in range(n):
        th = math.acos(1 - 1.55 * (i + 0.5) / n)  # du sommet jusqu'à ≈ 125° : le bas reste ouvert
        ph = i * golden
        p = Vector((0.0080 * math.sin(th) * math.cos(ph), 0.0080 * math.sin(th) * math.sin(ph),
                    0.0105 * math.cos(th) + 0.0085))
        r = 0.0021 * rnd.uniform(0.9, 1.1)
        bmesh.ops.create_icosphere(bm, subdivisions=2 if DETAIL >= 0.6 else 1, radius=r, matrix=Matrix.Translation(p))
    bmesh.ops.create_uvsphere(bm, u_segments=16, v_segments=8, radius=1.0,
                              matrix=Matrix.Translation((0, 0, 0.0085)) @ Matrix.Diagonal((0.0072, 0.0072, 0.0095, 1)))
    for f in bm.faces:
        f.smooth = True
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    return place(add(col, name, me, M['framboise'], parent), loc, rot, scale)


def cherry(col, M, parent, name, loc, rot=None, dark=False, stem=0.035):
    g = group(col, name, parent, loc, rot)
    prof = profile([(0.0, 0.0), (0.0050, 0.0007), (0.0085, 0.0040), (0.0096, 0.0090), (0.0086, 0.0145),
                    (0.0058, 0.0175), (0.0026, 0.0179), (0.0009, 0.0166), (0.0, 0.0161)], 40)
    add(col, name + '_fruit', lathe(name + '_fruit', prof, nseg(40)), M['cerise_noire' if dark else 'cerise'], g)
    if stem:
        m = Mesh(name + '_queue')
        pts = [Vector((0.006 * (k / 8) ** 2, 0.0, 0.0162 + stem * k / 8)) for k in range(9)]
        tube(m, pts, [0.0008] * 9, 6)
        add(col, name + '_queue', m.finish(), M['queue'], g)
    return g


def pineapple_wedge(col, M, parent, name, loc, rot=None, leaves=2, seed=7):
    """Quartier de tranche d'ananas (avec écorce et un bout de cœur) et feuilles du plumet piquées sur le cœur.
    Repère de on_rim : la tranche est dans le plan XY local, écorce vers +X (dehors), cœur vers −X (au-dessus du
    verre) ; le milieu de la chair est à l'origine (la fente pour le buvant)."""
    g = group(col, name, parent, loc, rot)
    span = math.radians(55)
    ob = add(col, name + '_tranche', slab(name + '_tranche', 0.047, 0.013, span, -math.pi / 2 - span / 2, 1,
                                          r0=0.010, nr=10), M['ananas_chair'], g)
    ob.data.materials.append(M['ananas_ecorce'])
    ob.matrix_basis = Matrix.Rotation(math.pi / 2, 4, 'Z') @ Matrix.Translation((0.0, 0.028, 0.0))
    m = Mesh(name + '_feuilles')
    rnd = random.Random(seed)
    for k in range(leaves):
        x = Vector((rnd.uniform(-0.45, -0.15), 1.0, rnd.uniform(-0.2, 0.2)))
        leaf(m, Matrix.Translation((-0.014 + 0.003 * k, 0.004, rnd.uniform(-0.003, 0.003))) @
             frame3(x, (0, 0, 1)).to_4x4(), rnd.uniform(0.085, 0.11), 0.013, serr=0, fold=0.35, curl=-0.12, ns=18,
             seed=k)
    add(col, name + '_feuilles', m.finish(recalc=False), M['ananas_feuille'], g)
    return g


def peel_ribbon(col, M, parent, name, center, width, n=90, thick=0.0016, orange=True):
    """Ruban d'écorce : center(t) -> (position, normale sortante, direction de la largeur), t dans [0, 1].
    Solidifié vers l'intérieur : face externe écorce, face interne et tranche ziste blanc."""
    m = Mesh(name)
    rows, uvs = [], []
    for i in range(n + 1):
        t = i / n
        p, nrm, acr = center(t)
        w = width * (math.sin(math.pi * min(max(t, 0.0), 1.0)) ** 0.35)
        rows.append([m.v(p - acr * w / 2), m.v(p), m.v(p + acr * w / 2)])
        uvs.append([(t, 0.0), (t, 0.5), (t, 1.0)])
    m.grid(rows, uvs, 0)
    nrm0 = {}

    def outward(c):
        # normale voulue au point le plus proche de la ligne centrale
        best = min(range(n + 1), key=lambda i: (center(i / n)[0] - c).length)
        return center(best / n)[1]

    ob = add(col, name, m.finish(recalc=True, outward=outward), M['orange_ecorce' if orange else 'citron_ecorce'], parent)
    ob.data.materials.append(M['ziste_orange'])
    mod = solidify(ob, thick)
    mod.material_offset = 1
    mod.material_offset_rim = 1
    return ob


def twist(col, M, parent, name, loc, rot=None, turns=2.2, radius=0.007, pitch=0.016, width=0.008):
    """Zeste torsadé : ruban hélicoïdal, l'écorce vers l'extérieur."""
    T = 2 * math.pi * turns

    def center(t):
        th = T * t
        p = Vector((radius * math.cos(th), radius * math.sin(th), pitch * th / (2 * math.pi)))
        nrm = Vector((math.cos(th), math.sin(th), 0.0))
        tan = Vector((-radius * math.sin(th), radius * math.cos(th), pitch / (2 * math.pi))).normalized()
        return p, nrm, tan.cross(nrm).normalized()

    return place(peel_ribbon(col, M, parent, name, center, width, 160), loc, rot)


def peel_strip(col, M, parent, name, loc, rot=None, length=0.055, width=0.022, bend=0.03, orange=True,
               vertical=False):
    """Écorce plaquée contre un cylindre de rayon bend, axe Z, centrée sur +X : bande ovale qui en fait le tour
    (large écorce de l'old fashioned) ou, vertical, lanière de zeste qui monte le long de la paroi."""
    ang = length / bend

    def center(t):
        if vertical:
            th = 0.06 * math.sin(5 * t)
            nrm = Vector((math.cos(th), math.sin(th), 0.0))
            return nrm * bend + Vector((0.0, 0.0, length * t)), nrm, Vector((-math.sin(th), math.cos(th), 0.0))
        th = -ang / 2 + ang * t
        nrm = Vector((math.cos(th), math.sin(th), 0.0))
        return nrm * bend, nrm, Vector((0.0, 0.0, 1.0))

    return place(peel_ribbon(col, M, parent, name, center, width, 60, 0.0022, orange), loc, rot)


def straw(col, M, parent, name, a, b, r=0.003):
    """Paille creuse de a à b."""
    a, b = Vector(a), Vector(b)
    L = (b - a).length
    me = lathe(name, [(r, 0.0), (r, L), (r - 0.0004, L), (r - 0.0004, 0.0), (r, 0.0)], nseg(24, 8))
    ob = add(col, name, me, M['paille'], parent)
    return place(ob, a, (b - a).normalized().to_track_quat('Z', 'Y').to_matrix())


def salt_rim(col, M, parent, name, prof, z_top, depth=0.007, n=1400, seed=9):
    """Givrage de sel sur le buvant (margarita) : grains cubiques en désordre sur la face externe."""
    bm = bmesh.new()
    rnd = random.Random(seed)
    for p, nrm in surface_points(prof, round(n * DETAIL), z_top - depth, z_top - 0.0003, seed):
        p = p + nrm * 0.0003
        s = rnd.uniform(0.00035, 0.0009)
        rot = Matrix.Rotation(rnd.uniform(0, 6.3), 4, Vector((rnd.random(), rnd.random(), rnd.random())).normalized())
        bmesh.ops.create_cube(bm, size=1.0, matrix=Matrix.Translation(p) @ rot @ Matrix.Diagonal((s, s * rnd.uniform(0.7, 1.2), s * 0.8, 1)))
    me = bpy.data.meshes.new(name)
    bm.to_mesh(me)
    bm.free()
    return add(col, name, me, M['sel'], parent)


def on_rim(r, z, alpha, tilt=0.0, roll=0.0):
    """Repère d'une garniture piquée sur le buvant à l'angle alpha : X local = rayon (vers l'extérieur),
    Y local = vertical, Z local = tangente ; la fente (−Y local) reçoit la paroi. tilt penche vers l'extérieur."""
    radial = Vector((math.cos(alpha), math.sin(alpha), 0.0))
    up = Vector((0.0, 0.0, 1.0))
    rot = frame3(radial, up)
    rot = Matrix.Rotation(roll, 3, up) @ Matrix.Rotation(tilt, 3, radial.cross(up)) @ rot
    return Vector((r * math.cos(alpha), r * math.sin(alpha), z)), rot


# ---------------------------------------------------------------------------------------------------------------
# Verres

def hb_wall(base, w=0.0018):
    return lambda z: w + base * (1 - smoothstep(0.003, base + 0.004, z))


def stem_wall(bowl, w=0.0015):
    return lambda z: w + 0.005 * (1 - smoothstep(bowl, bowl + 0.008, z))


FOOT = [(0.0, 0.0028), (0.022, 0.0018), (0.036, 0.0004), (0.0385, 0.0), (0.039, 0.0014), (0.037, 0.0032),
        (0.022, 0.0055), (0.010, 0.0090), (0.0050, 0.016)]

GLASSES = {
    # Tumbler haut (highball) 36 cl : ⌀ 64 → 72 mm, 150 mm, fond lourd de 12 mm.
    'highball': dict(ctrl=[(0.0, 0.0015), (0.015, 0.0010), (0.028, 0.0003), (0.0315, 0.0), (0.0322, 0.0012),
                           (0.0324, 0.004), (0.0330, 0.03), (0.0345, 0.09), (0.0358, 0.145), (0.0360, 0.1495),
                           (0.0356, 0.150)], wall=hb_wall(0.011)),
    # Tumbler bas (old fashioned) 30 cl : ⌀ 82 mm, 88 mm, fond de 14 mm.
    'rocks': dict(ctrl=[(0.0, 0.0015), (0.02, 0.0010), (0.036, 0.0003), (0.0400, 0.0), (0.0408, 0.0015),
                        (0.0410, 0.005), (0.0412, 0.04), (0.0415, 0.087), (0.0412, 0.088)], wall=hb_wall(0.013, 0.0022)),
    # Hurricane 45 cl : pied court, bulbe ⌀ 80, taille ⌀ 59, buvant évasé ⌀ 82, 210 mm.
    'hurricane': dict(ctrl=FOOT[:7] + [(0.012, 0.010), (0.0085, 0.020), (0.0090, 0.028), (0.012, 0.034),
                                       (0.022, 0.040), (0.033, 0.052), (0.039, 0.068), (0.040, 0.080), (0.036, 0.100),
                                       (0.030, 0.120), (0.0295, 0.135), (0.033, 0.160), (0.0385, 0.185),
                                       (0.041, 0.205), (0.0412, 0.2095), (0.0408, 0.210)], bowl=0.034),
    # Verre à margarita : pied, jambe, petite coupe ⌀ 49 puis large bord ⌀ 120.
    'margarita': dict(ctrl=FOOT + [(0.0042, 0.030), (0.0040, 0.055), (0.0048, 0.068), (0.0075, 0.074),
                                   (0.014, 0.078), (0.021, 0.086), (0.024, 0.097), (0.0245, 0.104), (0.027, 0.107),
                                   (0.038, 0.112), (0.050, 0.120), (0.057, 0.132), (0.0595, 0.145), (0.0600, 0.150),
                                   (0.0597, 0.1505)], bowl=0.074),
    # Coupe : jambe de 85 mm, bol ⌀ 105 peu profond.
    'coupe': dict(ctrl=FOOT + [(0.0040, 0.040), (0.0040, 0.085), (0.0060, 0.095), (0.010, 0.100), (0.022, 0.104),
                               (0.035, 0.111), (0.045, 0.121), (0.0505, 0.132), (0.0525, 0.142), (0.0526, 0.1448),
                               (0.0522, 0.1452)], bowl=0.100),
    # Verre à martini : cône à 60°, ⌀ 117.
    'martini': dict(ctrl=FOOT + [(0.0042, 0.040), (0.0042, 0.088), (0.0060, 0.094), (0.012, 0.100), (0.030, 0.123),
                                 (0.050, 0.150), (0.058, 0.163), (0.0586, 0.1660), (0.0582, 0.1665)], bowl=0.094),
    # Verre à vin ballon (spritz) : ⌀ 91 au ventre, buvant ⌀ 72, 215 mm.
    'vin': dict(ctrl=FOOT + [(0.0042, 0.040), (0.0042, 0.070), (0.0070, 0.078), (0.016, 0.083), (0.030, 0.094),
                             (0.040, 0.110), (0.0455, 0.130), (0.0455, 0.150), (0.042, 0.175), (0.0375, 0.200),
                             (0.0361, 0.2135), (0.0358, 0.2148)], bowl=0.078),
    # Gobelet à pied bosselé de la photo : ⌀ 76 → 80, 95 mm, fond de 16 mm en bulles de verre.
    'bosse': dict(ctrl=[(0.0, 0.0030), (0.016, 0.0020), (0.030, 0.0004), (0.0345, 0.0), (0.0365, 0.0030),
                        (0.0372, 0.009), (0.0368, 0.016), (0.0372, 0.022), (0.0385, 0.060), (0.0398, 0.094),
                        (0.0399, 0.0948), (0.0395, 0.0952)], wall=hb_wall(0.015, 0.002), knobs=True),
}


def knobs(t, r, z):
    """Pied bosselé : rangées de bulles de verre en quinconce sur les 18 premiers mm."""
    w = smoothstep(0.0, 0.003, z) * (1 - smoothstep(0.013, 0.019, z))
    row = 0 if z < 0.009 else 1
    lobes = max(0.0, math.cos(11 * t + row * math.pi / 11 + 0.25 * math.sin(3 * t))) ** 2
    vert = math.sin(math.pi * ((z / 0.009) % 1.0)) ** 0.7
    return 1.0 + 0.085 * w * lobes * vert, 0.0


def radius_in(prof, z):
    """Rayon du profil (paroi montante) à la hauteur z ; le plus grand s'il y en a plusieurs ; 0 hors du profil."""
    best = 0.0
    for a, b in zip(prof, prof[1:]):
        lo, hi = min(a[1], b[1]), max(a[1], b[1])
        if lo <= z <= hi and hi > lo:
            f = (z - a[1]) / (b[1] - a[1])
            best = max(best, a[0] + f * (b[0] - a[0]))
    return best


def build_glass(col, M, root, kind, name):
    """Verre d'après GLASSES[kind] : coque fermée (face externe, puis face interne en sens inverse).
    Renvoie (profil externe, cavité, fonction de remplissage fill -> profil du liquide, z du buvant)."""
    g = GLASSES[kind]
    prof = profile(g['ctrl'], 420)
    rim = max(z for _, z in prof)
    bz = g.get('bowl')
    if bz is not None:
        # Verre à pied : face interne décalée d'un bol virtuel prolongé jusqu'à l'axe (comme le verre tulipe).
        bowl = profile([(0.0, bz - 0.003), (0.0070, bz - 0.0023)] + [p for p in g['ctrl'] if p[1] >= bz], 360)
        wall = stem_wall(bz)
        inner = offset_path(bowl, wall)
        base = bowl
    else:
        wall = g['wall']
        inner = offset_path(prof, wall)
        base = prof
    w_in = 0.0 if g.get('knobs') else 1.0
    shell = [(r, z, 1.0) for r, z in prof] + [(r, z, w_in) for r, z in reversed(inner)]
    if shell[-1][0] > 0:
        shell.append((0.0, shell[-1][1], w_in))
    add(col, name + '_verre', lathe(name + '_verre', shell, nseg(200, 66) if g.get('knobs') else nseg(160),
                                    knobs if g.get('knobs') else None, TOL), M['verre'], root)
    gap = lambda z: wall(z) + RIM_GAP
    cavity = [(0.0, inner[-1][1])] + inner[::-1] + [(0.0, inner[0][1])]

    def fill(level):
        return offset_fill(base, gap, level)

    return prof, inner, fill, rim


# ---------------------------------------------------------------------------------------------------------------
# Glaçons et liquide

def pack(rnd, n_max, size, rin, z0, z1, obstacles=(), margin=0.0012, tries=6000, reach=0.62):
    """Places sans chevauchement (sphères englobantes) dans la cavité de rayon rin(z), entre z0 et z1."""
    placed = []
    for _ in range(tries):
        if len(placed) >= n_max:
            break
        s = rnd.uniform(*size)
        z = rnd.uniform(z0 + s * 0.55, z1 - s * 0.45)
        rmin = min(rin(z - s * 0.5), rin(z), rin(z + s * 0.5))
        room = rmin - reach * s - margin
        if room <= 0:
            continue
        rho = math.sqrt(rnd.random()) * room
        a = rnd.uniform(0, 2 * math.pi)
        c = Vector((rho * math.cos(a), rho * math.sin(a), z))
        if all((c - p).length >= (s + q) * 0.5 * 1.12 for p, q in placed) and \
                all((c - Vector(o)).length >= orad + s * 0.55 for o, orad in obstacles):
            placed.append((c, s))
    return placed


def ice_meshes(name, items, rnd, crushed=False, gap=0.0003):
    """Glaçons (cubes arrondis) ou glace pilée (éclats convexes) ; et leurs gabarits de découpe, un peu plus gros."""
    out = []
    for grow in (0.0, gap):
        bm = bmesh.new()
        r2 = random.Random(rnd.random())
        for c, s in items:
            rot = (Matrix.Rotation(r2.uniform(0, 6.3), 4, 'Z') @ Matrix.Rotation(r2.uniform(-0.4, 0.4), 4, 'X') @
                   Matrix.Rotation(r2.uniform(-0.4, 0.4), 4, 'Y'))
            if crushed:
                pts = [Vector((r2.gauss(0, 1), r2.gauss(0, 1), r2.gauss(0, 1))).normalized() *
                       r2.uniform(0.35, 0.5) * s for _ in range(11)]
                vs = [bm.verts.new(Matrix.Translation(c) @ rot @ (p * (1 + grow / max(p.length, 1e-6)))) for p in pts]
                res = bmesh.ops.convex_hull(bm, input=vs)
                bmesh.ops.delete(bm, geom=list({g for g in res['geom_interior'] + res['geom_unused']
                                                if isinstance(g, bmesh.types.BMVert)}), context='VERTS')
            else:
                dims = (s, s * r2.uniform(0.9, 1.04), s * r2.uniform(0.85, 1.0))
                sub = bmesh.new()
                bmesh.ops.create_cube(sub, size=1.0)
                bmesh.ops.scale(sub, vec=[d + 2 * grow for d in dims], verts=sub.verts)
                bmesh.ops.bevel(sub, geom=list(sub.edges), offset=0.13 * s, segments=3, affect='EDGES')
                me = bpy.data.meshes.new('_tmp')
                sub.transform(Matrix.Translation(c) @ rot)
                sub.to_mesh(me)
                sub.free()
                bm.from_mesh(me)
                bpy.data.meshes.remove(me)
        for f in bm.faces:
            f.smooth = not crushed
        me = bpy.data.meshes.new(name + ('_decoupe' if grow else ''))
        bm.to_mesh(me)
        bm.free()
        out.append(me)
    return out


def pour(col, M, root, name, fill_prof, liq_mat, ice=None, crushed=False):
    """Liquide (volume fermé) ; s'il y a de la glace, le liquide est découpé autour (booléen exact, jeu 0,3 mm)."""
    liq = add(col, name + '_liquide', lathe(name + '_liquide', fill_prof, nseg(160), tol=TOL), liq_mat, root)
    if ice:
        rnd = random.Random(len(ice) * 7 + 1)
        me_ice, me_cut = ice_meshes(name + '_glace', ice, rnd, crushed)
        add(col, name + '_glace', me_ice, M['glace'], root)
        cut = add(col, name + '_decoupe', me_cut, None, root)
        cut['ck_cutter'] = True
        cut.hide_render = True
        cut.display_type = 'WIRE'
        mod = liq.modifiers.new('Glace', 'BOOLEAN')
        mod.operation = 'DIFFERENCE'
        mod.object = cut
        try:
            mod.solver = 'EXACT'
            mod.use_self = True
            mod.use_hole_tolerant = True
        except (TypeError, AttributeError):
            pass
    return liq


# ---------------------------------------------------------------------------------------------------------------
# Cocktails (repère local de la racine : verre centré à l'origine, caméra vers −Y)

def mojito(col, M, root):
    prof, inner, fill, rim = build_glass(col, M, root, 'highball', 'CK_Mojito')
    level = 0.124
    rin = lambda z: radius_in(inner, min(z, rim - 0.002))
    floor = min(z for r, z in inner if r < 0.01)
    rnd = random.Random(11)
    # rondelles de citron vert plaquées contre la paroi, côté caméra
    wheels = []
    for k, (alpha, z) in enumerate(((-math.pi / 2 + 0.35, 0.045), (-math.pi / 2 - 0.45, 0.090))):
        R = 0.022
        rr = rin(z) - 0.0035
        c = Vector((rr * math.cos(alpha), rr * math.sin(alpha), z))
        radial = Vector((math.cos(alpha), math.sin(alpha), 0))
        # plan de la rondelle tangent à la paroi : X local = tangente, Y local = vertical, Z local = rayon
        rot = frame3(Vector((-math.sin(alpha), math.cos(alpha), 0)), (0, 0, 1))
        place(lime_wheel(col, M, root, 'CK_Mojito_rondelle_%d' % k, R, 0.0045, gap=0.0), c, rot)
        wheels.append((c - radial * 0.004, R * 0.95))
    for k in range(6):
        alpha = rnd.uniform(-math.pi, math.pi)
        z = rnd.uniform(floor + 0.01, level - 0.004)
        rr = rin(z) - 0.0012
        lf = mint_leaf(col, M, root, 'CK_Mojito_feuille_%d' % k, rnd.uniform(0.022, 0.032), seed=k)
        rot = frame3(Vector((-math.sin(alpha), math.cos(alpha), rnd.uniform(-0.6, 0.6))),
                     (0, 0, 1)) @ Matrix.Rotation(rnd.uniform(-0.6, 0.6), 3, 'Z')
        place(lf, (rr * math.cos(alpha), rr * math.sin(alpha), z), rot)
        wheels.append((Vector((rr * math.cos(alpha), rr * math.sin(alpha), z)), 0.008))
    ice = pack(rnd, 8, (0.021, 0.025), rin, floor, level + 0.012, wheels)
    pour(col, M, root, 'CK_Mojito', fill(level), M['mojito'], ice)
    place(mint_sprig(col, M, root, 'CK_Mojito_menthe', 0.085, 4, seed=3), (0.010, 0.008, 0.115),
          Matrix.Rotation(0.12, 3, 'X') @ Matrix.Rotation(-0.1, 3, 'Y'))
    loc, rot = on_rim(GLASSES_RIM(prof), rim, math.radians(-35), tilt=0.15)
    place(lime_wheel(col, M, root, 'CK_Mojito_rondelle_buvant', 0.025, 0.0045), loc, rot)
    straw(col, M, root, 'CK_Mojito_paille', (-0.012, 0.012, floor + 0.004), (-0.026, 0.030, 0.215))
    add(col, 'CK_Mojito_buee', droplets('CK_Mojito_buee', prof, 0.02, 0.135, drops(260), 21), M['eau'], root)
    return dict(target=0.115, height=0.27)


def drops(n):
    """Nombre de gouttes de buée au niveau de détail courant."""
    return round(n * DETAIL ** 0.5)


def GLASSES_RIM(prof):
    """Rayon au buvant (point le plus haut du profil externe)."""
    return max(prof, key=lambda p: p[1])[0]


def pina_colada(col, M, root):
    prof, inner, fill, rim = build_glass(col, M, root, 'hurricane', 'CK_PinaColada')
    level = 0.188
    liq = add(col, 'CK_PinaColada_liquide', lathe('CK_PinaColada_liquide', fill(level), nseg(160), tol=TOL), M['colada'],
              root)
    # dôme crémeux au-dessus du niveau
    rtop = radius_in(inner, level) - RIM_GAP
    dome = [(0.0, level + 0.0075)] + [(rtop * k / 8, level + 0.0075 * (1 - (k / 8) ** 2.4) + 0.0002) for k in range(1, 9)] + [(rtop, level - 0.001)]
    add(col, 'CK_PinaColada_mousse', lathe('CK_PinaColada_mousse', dome, nseg(160),
                                            lambda t, r, z: (1.0, 0.0012 * math.sin(5 * t) * (r / rtop) ** 2)),
        M['colada'], root)
    loc, rot = on_rim(GLASSES_RIM(prof), rim - 0.004, math.radians(-50), tilt=0.1)
    pineapple_wedge(col, M, root, 'CK_PinaColada_ananas', loc, rot)
    cherry(col, M, root, 'CK_PinaColada_cerise', (0.008, -0.006, level + 0.006), Matrix.Rotation(0.4, 3, 'X'))
    straw(col, M, root, 'CK_PinaColada_paille', (-0.010, 0.010, 0.06), (-0.030, 0.032, 0.265))
    return dict(target=0.135, height=0.31)


def margarita(col, M, root):
    prof, inner, fill, rim = build_glass(col, M, root, 'margarita', 'CK_Margarita')
    pour(col, M, root, 'CK_Margarita', fill(0.131), M['margarita'])
    salt_rim(col, M, root, 'CK_Margarita_sel', prof, rim)
    loc, rot = on_rim(GLASSES_RIM(prof), rim, math.radians(-40), tilt=0.2)
    place(lime_wheel(col, M, root, 'CK_Margarita_rondelle', 0.026, 0.0045), loc, rot)
    return dict(target=0.105, height=0.21)


def caipirinha(col, M, root):
    prof, inner, fill, rim = build_glass(col, M, root, 'rocks', 'CK_Caipirinha')
    level = 0.074
    rin = lambda z: radius_in(inner, min(z, rim - 0.002))
    floor = min(z for r, z in inner if r < 0.01)
    rnd = random.Random(5)
    obst = []
    for k in range(7):
        alpha = -math.pi / 2 + rnd.uniform(-1.0, 1.0) if k < 4 else rnd.uniform(-math.pi, math.pi)
        z = floor + 0.010 + rnd.uniform(0.0, 0.040)
        rr = rin(z) - 0.016
        c = Vector((rr * math.cos(alpha), rr * math.sin(alpha), z))
        rot = (Matrix.Rotation(alpha + rnd.uniform(-0.5, 0.5), 3, 'Z') @ Matrix.Rotation(rnd.uniform(-1.2, 1.2), 3, 'X')
               @ Matrix.Rotation(math.pi / 2 + rnd.uniform(-0.6, 0.6), 3, 'Y'))
        place(lime_wedge(col, M, root, 'CK_Caipirinha_quartier_%d' % k), c, rot, 0.85)
        obst.append((c, 0.017))
    ice = pack(rnd, 110, (0.008, 0.013), rin, floor, rim + 0.012, obst, reach=0.42, tries=20000)
    pour(col, M, root, 'CK_Caipirinha', fill(level), M['caipi'], ice, crushed=True)
    straw(col, M, root, 'CK_Caipirinha_paille', (0.010, 0.010, floor + 0.004), (0.022, 0.030, 0.140))
    add(col, 'CK_Caipirinha_buee', droplets('CK_Caipirinha_buee', prof, 0.018, 0.075, drops(200), 23), M['eau'], root)
    return dict(target=0.065, height=0.17)


def daiquiri(col, M, root):
    prof, inner, fill, rim = build_glass(col, M, root, 'coupe', 'CK_Daiquiri')
    pour(col, M, root, 'CK_Daiquiri', fill(0.1385), M['daiquiri'])
    loc, rot = on_rim(GLASSES_RIM(prof), rim, math.radians(-40), tilt=0.25)
    place(lime_wheel(col, M, root, 'CK_Daiquiri_rondelle', 0.024, 0.0045), loc, rot)
    return dict(target=0.098, height=0.20)


def cosmopolitan(col, M, root):
    prof, inner, fill, rim = build_glass(col, M, root, 'martini', 'CK_Cosmo')
    pour(col, M, root, 'CK_Cosmo', fill(0.156), M['cosmo'])
    r = GLASSES_RIM(prof)
    a = math.radians(-35)
    twist(col, M, root, 'CK_Cosmo_zeste', (r * math.cos(a) + 0.004, r * math.sin(a), rim - 0.038),
          Matrix.Rotation(a, 3, 'Z') @ Matrix.Rotation(-0.25, 3, 'Y'))
    return dict(target=0.11, height=0.21)


def spritz(col, M, root):
    prof, inner, fill, rim = build_glass(col, M, root, 'vin', 'CK_Spritz')
    level = 0.168
    rin = lambda z: radius_in(inner, min(z, rim - 0.002))
    rnd = random.Random(8)
    alpha = -math.pi / 2 - 0.25
    z = 0.120
    rr = rin(z) - 0.0035
    c = Vector((rr * math.cos(alpha), rr * math.sin(alpha), z))
    rot = frame3(Vector((-math.sin(alpha), math.cos(alpha), 0)), (0, 0, 1)) @ Matrix.Rotation(-math.pi / 2 + 0.2, 3, 'Z')
    place(orange_wheel(col, M, root, 'CK_Spritz_orange', 0.032, 0.005, half=True), c, rot)
    ice = pack(rnd, 6, (0.022, 0.026), rin, 0.092, level + 0.012, [(c, 0.026)])
    pour(col, M, root, 'CK_Spritz', fill(level), M['spritz'], ice)
    return dict(target=0.122, height=0.29)


def moscow_mule(col, M, root):
    """Mug en cuivre martelé, anse ; glace, citron vert et menthe."""
    name = 'CK_Mule'
    ctrl = [(0.0, 0.002), (0.030, 0.0012), (0.039, 0.0), (0.0415, 0.003), (0.0425, 0.020), (0.0435, 0.050),
            (0.0435, 0.075), (0.0428, 0.0925), (0.0432, 0.0950), (0.0425, 0.0958)]
    prof = profile(ctrl, 260)
    wall = lambda z: 0.0013 + 0.0012 * (1 - smoothstep(0.002, 0.006, z))
    inner = offset_path(prof, wall)
    shell = prof + inner[::-1]
    if shell[-1][0] > 0:
        shell.append((0.0, shell[-1][1]))
    add(col, name + '_mug', lathe(name + '_mug', shell, nseg(160), tol=TOL), M['cuivre'], root)
    m = Mesh(name + '_anse')
    R = 0.0435
    pts = []
    for k in range(25):
        a = math.pi * k / 24
        pts.append(Vector((R - 0.002 + 0.028 * math.sin(a) * (1 + 0.15 * math.sin(a)), 0.0, 0.050 + 0.030 * math.cos(a))))
    tube(m, pts, [0.0045] * 25, 12)
    place(add(col, name + '_anse', m.finish(), M['cuivre'], root), (0, 0, 0), Matrix.Rotation(math.radians(130), 3, 'Z'))
    level = 0.083
    rim = max(z for _, z in prof)
    rin = lambda z: radius_in(inner, min(z, rim - 0.002))
    rnd = random.Random(4)
    ice = pack(rnd, 9, (0.022, 0.026), rin, 0.03, level + 0.015)
    pour(col, M, root, name, offset_fill(prof, lambda z: wall(z) + RIM_GAP, level), M['mule'], ice)
    loc, rot = on_rim(GLASSES_RIM(prof), rim, math.radians(-60), tilt=0.15)
    place(lime_wheel(col, M, root, name + '_rondelle', 0.025, 0.0045), loc, rot)
    place(mint_sprig(col, M, root, name + '_menthe', 0.06, 3, seed=8), (0.012, 0.016, 0.07),
          Matrix.Rotation(0.2, 3, 'X'))
    add(col, name + '_buee', droplets(name + '_buee', prof, 0.012, 0.085, drops(180), 31), M['eau'], root)
    return dict(target=0.07, height=0.19)


def tequila_sunrise(col, M, root):
    prof, inner, fill, rim = build_glass(col, M, root, 'highball', 'CK_Sunrise')
    level = 0.128
    rin = lambda z: radius_in(inner, min(z, rim - 0.002))
    floor = min(z for r, z in inner if r < 0.01)
    rnd = random.Random(13)
    ice = pack(rnd, 6, (0.021, 0.025), rin, floor + 0.030, level + 0.012)
    pour(col, M, root, 'CK_Sunrise', fill(level), sunrise_mat(floor, level), ice)
    loc, rot = on_rim(GLASSES_RIM(prof), rim, math.radians(-30), tilt=0.15)
    place(orange_wheel(col, M, root, 'CK_Sunrise_orange', 0.032, 0.005), loc, rot)
    cherry(col, M, root, 'CK_Sunrise_cerise', (-0.010, -0.004, level + 0.010), Matrix.Rotation(-0.3, 3, 'Y'))
    straw(col, M, root, 'CK_Sunrise_paille', (0.012, 0.012, floor + 0.004), (0.026, 0.028, 0.215))
    add(col, 'CK_Sunrise_buee', droplets('CK_Sunrise_buee', prof, 0.02, 0.135, drops(220), 25), M['eau'], root)
    return dict(target=0.115, height=0.26)


def old_fashioned(col, M, root):
    prof, inner, fill, rim = build_glass(col, M, root, 'rocks', 'CK_OldFashioned')
    level = 0.054
    s = 0.044
    ice = [(Vector((0.0, 0.002, level - 0.004)), s)]
    pour(col, M, root, 'CK_OldFashioned', fill(level), M['whisky'], ice)
    # large écorce exprimée puis glissée contre la paroi avant, à moitié hors du liquide
    peel_strip(col, M, root, 'CK_OldFashioned_ecorce', (0.0, 0.0, level - 0.002),
               Matrix.Rotation(math.radians(-80), 3, 'Z') @ Matrix.Rotation(0.12, 3, 'X'),
               length=0.058, width=0.022, bend=radius_in(inner, level) - 0.0035)
    cherry(col, M, root, 'CK_OldFashioned_cerise', (0.022, 0.012, level - 0.030), dark=True, stem=0.0)
    return dict(target=0.06, height=0.16)


def photo_glass(col, M, root, name, liq, level, seed):
    prof, inner, fill, rim = build_glass(col, M, root, 'bosse', name)
    rin = lambda z: radius_in(inner, min(z, rim - 0.002))
    floor = min(z for r, z in inner if r < 0.01)
    return prof, inner, fill, rim, rin, floor


def trio(col, M, root):
    """Les trois verres de la photo : orange (rondelle sur le buvant, lanières de zeste), citron vert-menthe
    (grande rondelle contre la paroi avant, brin de menthe), fruits rouges (myrtilles, framboises, fraise)."""
    # orange, au fond à gauche
    a = group(col, 'CK_Trio_orange', root, (-0.088, 0.055, 0.0))
    prof, inner, fill, rim, rin, floor = photo_glass(col, M, a, 'CK_Trio_orange', None, 0.08, 1)
    level = 0.080
    rnd = random.Random(31)
    for k in range(2):
        al = -math.pi / 2 + (k - 0.5) * 0.9
        peel_strip(col, M, a, 'CK_Trio_orange_zeste_%d' % k, (0, 0, floor + 0.004 + 0.004 * k),
                   Matrix.Rotation(al, 3, 'Z'), length=0.068, width=0.0075, bend=rin(0.05) - 0.0028, vertical=True)
    ice = pack(rnd, 5, (0.022, 0.025), rin, floor + 0.006, level + 0.014)
    pour(col, M, a, 'CK_Trio_orange', fill(level), M['orange_jus'], ice)
    loc, rot = on_rim(GLASSES_RIM(prof), rim, math.radians(120), tilt=-0.1)
    place(orange_wheel(col, M, a, 'CK_Trio_orange_rondelle', 0.031, 0.005), loc, rot)
    add(col, 'CK_Trio_orange_buee', droplets('CK_Trio_orange_buee', prof, 0.024, 0.085, drops(160), 41), M['eau'], a)

    # citron vert et menthe, au premier plan
    b = group(col, 'CK_Trio_menthe', root, (0.0, -0.035, 0.0))
    prof, inner, fill, rim, rin, floor = photo_glass(col, M, b, 'CK_Trio_menthe', None, 0.08, 2)
    level = 0.082
    rnd = random.Random(32)
    al = -math.pi / 2 - 0.15
    rr = rin(0.05) - 0.0035
    c = Vector((rr * math.cos(al), rr * math.sin(al), 0.052))
    place(lime_wheel(col, M, b, 'CK_Trio_menthe_rondelle', 0.032, 0.005, gap=0.0), c,
          frame3(Vector((-math.sin(al), math.cos(al), 0.0)), (0, 0, 1)))
    ice = pack(rnd, 5, (0.022, 0.025), rin, floor + 0.006, level + 0.014, [(c, 0.034)])
    pour(col, M, b, 'CK_Trio_menthe', fill(level), M['mojito'], ice)
    place(mint_sprig(col, M, b, 'CK_Trio_menthe_brin', 0.06, 4, seed=12), (-0.004, 0.010, 0.072),
          Matrix.Rotation(-0.15, 3, 'X'))
    add(col, 'CK_Trio_menthe_buee', droplets('CK_Trio_menthe_buee', prof, 0.024, 0.088, drops(180), 42), M['eau'], b)

    # fruits rouges, à droite
    c3 = group(col, 'CK_Trio_fruits', root, (0.095, 0.045, 0.0))
    prof, inner, fill, rim, rin, floor = photo_glass(col, M, c3, 'CK_Trio_fruits', None, 0.08, 3)
    level = 0.080
    rnd = random.Random(33)
    obst = []
    for k in range(7):
        al = rnd.uniform(-math.pi, math.pi) if k > 3 else -math.pi / 2 + rnd.uniform(-0.9, 0.9)
        z = rnd.uniform(floor + 0.012, level + 0.002)
        rr = rin(z) - 0.0068
        p = Vector((rr * math.cos(al), rr * math.sin(al), z - 0.005))
        blueberry(col, M, c3, 'CK_Trio_myrtille_%d' % k, p, Matrix.Rotation(rnd.uniform(0, 6), 3, Vector((rnd.random(), rnd.random(), 1)).normalized()))
        obst.append((p + Vector((0, 0, 0.005)), 0.007))
    for k in range(3):
        al = -math.pi / 2 + (k - 1) * 0.8 + rnd.uniform(-0.2, 0.2)
        z = rnd.uniform(floor + 0.012, level - 0.015)
        rr = rin(z) - 0.010
        p = Vector((rr * math.cos(al), rr * math.sin(al), z - 0.0085))
        raspberry(col, M, c3, 'CK_Trio_framboise_%d' % k, p, Matrix.Rotation(rnd.uniform(0.5, 2.5), 3, Vector((rnd.random(), rnd.random(), 0.3)).normalized()), seed=k + 1)
        obst.append((p + Vector((0, 0, 0.0085)), 0.011))
    ice = pack(rnd, 5, (0.021, 0.024), rin, floor + 0.006, level + 0.014, obst)
    pour(col, M, c3, 'CK_Trio_fruits', fill(level), M['punch'], ice)
    al = math.radians(55)
    R = GLASSES_RIM(prof)
    strawberry(col, M, c3, 'CK_Trio_fraise', (R * math.cos(al) + 0.004, R * math.sin(al), rim - 0.012),
               Matrix.Rotation(al, 3, 'Z') @ Matrix.Rotation(-0.35, 3, 'Y'), 1.15)
    add(col, 'CK_Trio_fruits_buee', droplets('CK_Trio_fruits_buee', prof, 0.024, 0.085, drops(160), 43), M['eau'], c3)
    return dict(target=0.06, height=0.17, wide=True)


# (identifiant, titre, fonction)
COCKTAILS = [('mojito', 'Mojito', mojito), ('pina_colada', 'Piña colada', pina_colada),
             ('margarita', 'Margarita', margarita), ('caipirinha', 'Caïpirinha', caipirinha),
             ('daiquiri', 'Daiquiri', daiquiri), ('cosmopolitan', 'Cosmopolitan', cosmopolitan),
             ('spritz', 'Spritz', spritz), ('moscow_mule', 'Moscow mule', moscow_mule),
             ('tequila_sunrise', 'Tequila sunrise', tequila_sunrise), ('old_fashioned', 'Old fashioned', old_fashioned),
             ('trio', 'Trio de la photo', trio)]


# ---------------------------------------------------------------------------------------------------------------
# Décor, lumières, caméras

LIGHT = dict(key=40.0, back=5.0, fill=6.0, top=4.0, world=0.3, exposure=-0.6)


def light(col, name, loc, size, energy, target, size_y=None, spread=None, cam=True):
    ld = bpy.data.lights.new(name, 'AREA')
    ld.energy = energy
    if size_y:
        ld.shape = 'RECTANGLE'
        ld.size, ld.size_y = size, size_y
    else:
        ld.size = size
    if spread is not None:
        ld.spread = math.radians(spread)
    ob = bpy.data.objects.new(name, ld)
    ob.location = loc
    look_at(ob, target)
    ob.visible_camera = cam
    col.objects.link(ob)
    return ob


def set_shot(col, root, shot, info):
    """Caméra et lumières d'un plan, dans le repère de la racine (caméra vers +Y depuis −Y)."""
    o = root.location
    T = Vector((o.x, o.y, info['target']))
    H = info['height']
    cd = bpy.data.cameras.new('CK_Cam_' + shot)
    cd.lens = 70 if not info.get('wide') else 60
    cd.sensor_fit = 'AUTO'
    cd.dof.use_dof = True
    cd.dof.aperture_fstop = 4.0
    cam = bpy.data.objects.new('CK_Cam_' + shot, cd)
    elev = math.radians(24 if info.get('wide') else 11)
    fov = 2 * math.atan(18 / cd.lens)
    d = (H / 2) / math.tan(fov / 2) / 0.92
    if info.get('wide'):
        d = (0.30 / 2) / math.tan(fov / 2)  # la largeur du trio (≈ 0,30 m) remplit le cadre 16:10
    cam.location = T + Vector((0.0, -d * math.cos(elev), d * math.sin(elev)))
    look_at(cam, T)
    cd.dof.focus_distance = (cam.location - T).length
    col.objects.link(cam)
    cam['ck_shot'] = shot
    cam['ck_res'] = (1600, 1000) if info.get('wide') else (1000, 1250)
    L = LIGHT
    obs = [light(col, 'CK_Lum_Cle_' + shot, o + Vector((-0.45, 0.55, 0.60)), 0.45, L['key'], T),
           light(col, 'CK_Lum_ContreJour_' + shot, o + Vector((0.0, 0.32, info['target'] + 0.02)), 0.40, L['back'],
                 o + Vector((0.0, -1.0, info['target'] + 0.02)), size_y=0.30, spread=60, cam=False),
           light(col, 'CK_Lum_Face_' + shot, o + Vector((0.65, -0.75, 0.35)), 0.9, L['fill'], T),
           light(col, 'CK_Lum_Haut_' + shot, o + Vector((0.05, 0.05, 0.75)), 0.4, L['top'], T)]
    for ob in obs:
        ob['ck_shot'] = shot
    return cam


def set_stage(col, M):
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=1.0)
    bmesh.ops.scale(bm, vec=(4.5, 2.2, 1.0), verts=bm.verts)
    bmesh.ops.translate(bm, vec=(2.6, 1.0, 0.0), verts=bm.verts)
    me = bpy.data.meshes.new('CK_Table')
    bm.to_mesh(me)
    bm.free()
    add(col, 'CK_Table', me, M['table'])
    bm = bmesh.new()
    bmesh.ops.create_grid(bm, x_segments=1, y_segments=1, size=1.0)
    bmesh.ops.scale(bm, vec=(4.5, 1.2, 1.0), verts=bm.verts)
    me = bpy.data.meshes.new('CK_Fond')
    bm.to_mesh(me)
    bm.free()
    wall = add(col, 'CK_Fond', me, M['fond'])
    wall.location = (2.6, 3.2, 1.0)
    wall.rotation_euler = (math.pi / 2, 0.0, 0.0)
    # Douche large et invisible au-dessus du fond de la table : sans elle, le bois lointain fait une bande noire
    # entre la table éclairée et le mur.
    light(col, 'CK_Lum_Table', (2.6, 2.1, 1.4), 9.0, 260.0, (2.6, 2.1, 0.0), size_y=2.0, cam=False)
    w = bpy.context.scene.world or bpy.data.worlds.new('World')
    bpy.context.scene.world = w
    try:
        w.use_nodes = True
    except Exception:
        pass
    bg = next((n for n in w.node_tree.nodes if n.type == 'BACKGROUND'), None)
    if bg:
        bg.inputs['Color'].default_value = (0.95, 0.92, 0.88, 1.0)
        bg.inputs['Strength'].default_value = LIGHT['world']


# ---------------------------------------------------------------------------------------------------------------

def clear():
    for name, kind in (('Cube', 'MESH'), ('Light', 'LIGHT'), ('Camera', 'CAMERA')):
        ob = bpy.data.objects.get(name)
        if ob is not None and ob.type == kind:
            bpy.data.objects.remove(ob)
    col = bpy.data.collections.get(COLLECTION)
    if col:
        for ob in list(col.objects):
            bpy.data.objects.remove(ob)
        for coll in (bpy.data.meshes, bpy.data.lights, bpy.data.cameras):
            for d in list(coll):
                if d.users == 0:
                    coll.remove(d)
    else:
        col = bpy.data.collections.new(COLLECTION)
        bpy.context.scene.collection.children.link(col)
    return col


def build(only=None, detail=1.0, tol=0.0):
    """Construit la scène ; only : liste d'identifiants (plans à construire), tous par défaut."""
    global DETAIL, TOL
    DETAIL, TOL = detail, tol
    CC['DETAIL'] = detail  # droplets() de copa-cola : côtés et anneaux des gouttes
    col = clear()
    M = materials()
    set_stage(col, M)
    for k, (shot, title, fn) in enumerate(COCKTAILS):
        if only and shot not in only:
            continue
        before = set(col.objects)
        root = bpy.data.objects.new('CK_' + shot, None)
        root.empty_display_type = 'PLAIN_AXES'
        root.empty_display_size = 0.05
        root.location = (SPACING * k, 0.0, 0.0)
        col.objects.link(root)
        info = fn(col, M, root)
        bpy.context.view_layer.update()
        set_shot(col, root, shot, info)
        for ob in col.objects:
            if ob not in before:
                ob['ck_shot'] = shot
        print('%-16s %3d objets' % (shot, len(set(col.objects) - before)))
    render_settings()
    first = next(s for s, _, _ in COCKTAILS if not only or s in only)
    show(first)


def render_settings(samples=256):
    CC['render_settings'](samples)
    sc = bpy.context.scene
    sc.cycles.volume_bounces = 4
    sc.cycles.caustics_reflective = False
    # Khronos PBR Neutral garde les couleurs saturées des fruits et des liquides (AgX les pâlit en s'éclairant).
    try:
        sc.view_settings.view_transform = 'Khronos PBR Neutral'
    except TypeError:
        sc.view_settings.view_transform = 'AgX'
    sc.view_settings.exposure = LIGHT['exposure']


def show(shot):
    col = bpy.data.collections[COLLECTION]
    for ob in col.objects:
        hide = ob.get('ck_cutter', False) or ob.get('ck_shot', shot) != shot
        ob.hide_render = hide
        ob.hide_set(hide)
    cam = bpy.data.objects['CK_Cam_' + shot]
    sc = bpy.context.scene
    sc.camera = cam
    sc.render.resolution_x, sc.render.resolution_y = cam['ck_res']


def render_png(shot, path=None, samples=None, scale=100):
    show(shot)
    sc = bpy.context.scene
    if samples:
        sc.cycles.samples = samples
    sc.render.resolution_percentage = scale
    os.makedirs(SHOT_DIR, exist_ok=True)
    try:
        sc.render.image_settings.file_format = 'JPEG'
        sc.render.image_settings.quality = 92
        ext = '.jpg'
    except TypeError:
        ext = '.png'
    sc.render.filepath = path or os.path.join(SHOT_DIR, shot + ext)
    bpy.ops.render.render(write_still=True)
    print('rendu', sc.render.filepath)


def save_blend(path=None):
    os.makedirs(OUT_DIR, exist_ok=True)
    bpy.ops.wm.save_as_mainfile(filepath=path or os.path.join(OUT_DIR, 'cocktails.blend'))


def export_glb(path=None):
    """Tous les cocktails (sans décor, lumières ni gabarits), modificateurs appliqués, Y vers le haut."""
    os.makedirs(OUT_DIR, exist_ok=True)
    col = bpy.data.collections[COLLECTION]
    for ob in col.objects:
        ob.hide_set(False)
        ob.hide_render = False
    for ob in bpy.context.view_layer.objects:
        ob.select_set(ob.name in col.objects and not ob.get('ck_cutter') and ob.type in ('MESH', 'EMPTY')
                      and ob.name not in ('CK_Table', 'CK_Fond'))
    bpy.ops.export_scene.gltf(filepath=path or os.path.join(OUT_DIR, 'cocktails.glb'), export_format='GLB',
                              use_selection=True, export_apply=True, export_yup=True)


def export_light(detail=0.3, tol=0.00004):
    """Export léger pour le moteur (glTF sans compression : GLTFLoader seul suffit), puis reconstruit la scène
    au détail complet."""
    build(detail=detail, tol=tol)
    export_glb(os.path.join(OUT_DIR, 'cocktails-light.glb'))
    build()


def main(argv):
    shots, samples, scale, cmds = [], None, 100, []
    it = iter(argv)
    for a in it:
        if a == '--samples':
            samples = int(next(it))
        elif a == '--scale':
            scale = int(next(it))
        elif a in ('render', 'save', 'glb', 'build', 'light'):
            cmds.append(a)
        else:
            shots.append(a)
    if cmds == ['light']:
        export_light()
        return
    build(shots or None)
    if 'render' in cmds:
        for s in (shots or [s for s, _, _ in COCKTAILS]):
            render_png(s, samples=samples, scale=scale)
    if 'save' in cmds:
        save_blend()
    if 'glb' in cmds:
        export_glb()


if __name__ == '__main__':
    main(sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else [])
