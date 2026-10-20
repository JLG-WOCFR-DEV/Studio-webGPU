# Extrait le dragon du glTF Khronos « DragonAttenuation » vers assets/dragon.bin (format DRG1, cf. src/lab/dragon.ts).
# Source : https://raw.githubusercontent.com/KhronosGroup/glTF-Sample-Assets/main/Models/DragonAttenuation/glTF-Binary/DragonAttenuation.glb
# Licence du maillage : Stanford Graphics (recherche, non commercial, crédit obligatoire).
import json, struct, sys, numpy as np
src = sys.argv[1] if len(sys.argv) > 1 else 'DragonAttenuation.glb'
b = open(src, 'rb').read()
l = struct.unpack('<I', b[12:16])[0]; j = json.loads(b[20:20 + l])
o = 20 + l; BIN = b[o + 8:o + 8 + struct.unpack('<I', b[o:o + 4])[0]]
CT = {5126: np.float32, 5125: np.uint32, 5123: np.uint16}; NC = {'SCALAR': 1, 'VEC3': 3}
def acc(i):
    a = j['accessors'][i]; bv = j['bufferViews'][a['bufferView']]; dt = CT[a['componentType']]; n = NC[a['type']]
    return np.frombuffer(BIN, dtype=dt, count=a['count'] * n, offset=bv.get('byteOffset', 0) + a.get('byteOffset', 0)).reshape(a['count'], n)
mesh = next(m for m in j['meshes'] if m.get('name') == 'Dragon')['primitives'][0]
P = acc(mesh['attributes']['POSITION']).astype(np.float64); N = acc(mesh['attributes']['NORMAL']).astype(np.float64)
I = acc(mesh['indices']).ravel().astype(np.uint32)
P = np.stack([P[:, 0], -P[:, 2], P[:, 1]], 1); N = np.stack([N[:, 0], -N[:, 2], N[:, 1]], 1)  # nœud glTF : +90° autour de X
N /= np.linalg.norm(N, axis=1, keepdims=True)
mn, mx = P.min(0), P.max(0)
body = struct.pack('<4sII6f', b'DRG1', len(P), len(I), *mn, *mx)
body += np.round((P - mn) / (mx - mn) * 65535).astype(np.uint16).tobytes() + np.round(N * 32767).astype(np.int16).tobytes()
body += b'\0' * ((-len(body)) % 4)
open('assets/dragon.bin', 'wb').write(body + I.tobytes())
print(len(P), 'sommets,', len(I) // 3, 'triangles')
