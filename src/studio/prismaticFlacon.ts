import {
  BufferGeometry, Color, CylinderGeometry, Float32BufferAttribute, Group, Mesh, MeshPhysicalMaterial, Vector2, Vector3,
} from 'three/webgpu';
import { engravedStocks, type ObjectFoilLook } from './objectFoil.js';

// Dimensions d'atelier en mm. Le contour octogonal garde une vraie table plane devant et derrière.
type Section = readonly [height: number, halfWidth: number, halfDepth: number];
function cutCrystal(sections: readonly Section[], closeEnds = true): BufferGeometry {
  const positions: number[] = [], normals: number[] = [], uv: number[] = [], indices: number[] = [];
  const outline = [[-.79, 1], [.79, 1], [1, .55], [1, -.55], [.79, -1], [-.79, -1], [-1, -.55], [-1, .55]] as const;
  const corners = outline.map(([x, z]) => new Vector2(x, z));
  const ring: { p: Vector2; tangent: Vector2 }[] = [];
  for (let i = 0; i < corners.length; i++) {
    const p = corners[i]!;
    const a = p.clone().lerp(corners[(i + 7) % 8]!, .10);
    const b = p.clone().lerp(corners[(i + 1) % 8]!, .10);
    for (let j = 0; j <= 6; j++) {
      const t = j / 6;
      const left = a.clone().lerp(p, t), right = p.clone().lerp(b, t);
      ring.push({ p: left.clone().lerp(right, t), tangent: right.sub(left) });
    }
  }
  const low = sections[0]!, high = sections[sections.length - 1]!;
  for (let s = 0; s < sections.length - 1; s++) {
    const bottom = sections[s]!, top = sections[s + 1]!;
    const start = positions.length / 3;
    for (const section of [bottom, top]) {
      for (let i = 0; i <= ring.length; i++) {
        const { p, tangent } = ring[i % ring.length]!;
        positions.push(p.x * section[1], section[0], p.y * section[2]);
        const along = new Vector3(tangent.x * section[1], 0, tangent.y * section[2]);
        const rise = new Vector3(p.x * (top[1] - bottom[1]), top[0] - bottom[0], p.y * (top[2] - bottom[2]));
        const n = along.cross(rise).normalize();
        normals.push(n.x, n.y, n.z);
        uv.push(i / ring.length, (section[0] - low[0]) / (high[0] - low[0]));
      }
    }
    for (let i = 0; i < ring.length; i++) {
      const a = start + i, b = a + ring.length + 1;
      indices.push(a, a + 1, b, b, a + 1, b + 1);
    }
  }
  for (const section of closeEnds ? [low, high] : []) {
    const start = positions.length / 3;
    // Trianguler depuis le centre évite des triangles aplatis au droit des chanfreins.
    positions.push(0, section[0], 0); uv.push(.5, .5);
    normals.push(0, section === high ? 1 : -1, 0);
    for (const { p: { x, y: z } } of ring) {
      positions.push(x * section[1], section[0], z * section[2]);
      uv.push(.5 + .5 * x, .5 + .5 * z);
      normals.push(0, section === high ? 1 : -1, 0);
    }
    for (let i = 0; i < ring.length; i++) {
      const a = start + 1 + i, b = start + 1 + (i + 1) % ring.length;
      if (section === high) indices.push(start, a, b);
      else indices.push(start, b, a);
    }
  }
  const geo = surface(positions, uv, indices);
  geo.setAttribute('normal', new Float32BufferAttribute(normals, 3));
  return geo;
}

function surface(positions: number[], uv: number[], indices: number[]): BufferGeometry {
  const geo = new BufferGeometry();
  geo.setAttribute('position', new Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new Float32BufferAttribute(uv, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/** Palmette double face. Chaque côte est bombée, séparée du verre par une gorge et
 * dotée d'UV longitudinaux qui suivent sa courbe de la naissance jusqu'à la pointe. */
function palmette(odd: boolean): BufferGeometry {
  const positions: number[] = [], uv: number[] = [], indices: number[] = [];
  const rows = 32, columns = 12;
  for (const side of [1, -1]) for (let reed = -4; reed <= 4; reed++) {
    if (Boolean(Math.abs(reed) % 2) !== odd) continue;
    const spread = reed / 4, start = positions.length / 3;
    for (let row = 0; row <= rows; row++) {
      const t = row / rows;
      const y = 8 + (71 - 20 * spread ** 2) * t;
      const fanWidth = 5.8 + 22.2 * Math.sin(t * 1.28) ** 1.23;
      const x = spread * fanWidth;
      // Les feuilles se referment en ogive. Une pointe étroite garde les UV et tangentes définies.
      const halfWidth = .07 + .115 * fanWidth * Math.sqrt(1 - t ** 8);
      for (let col = 0; col <= columns; col++) {
        const u = col / columns, transverse = 2 * u - 1;
        const crown = Math.sin(u * Math.PI) * Math.sin(Math.PI * (.015 + .97 * t)) ** .6;
        const z = 16.08 + crown * (.88 + .12 * Math.cos(transverse * Math.PI));
        positions.push(side * (x + transverse * halfWidth), y, side * z);
        uv.push(u, t);
        if (row === rows || col === columns) continue;
        const a = start + row * (columns + 1) + col, b = a + columns + 1;
        indices.push(a, a + 1, b, b, a + 1, b + 1);
      }
    }
  }
  return surface(positions, uv, indices);
}

/** Bague de pompe moletée, avec de vrais plats qui accrochent la lumière de profil. */
function reededCollar(): BufferGeometry {
  const positions: number[] = [], uv: number[] = [], indices: number[] = [];
  const teeth = 56, count = teeth * 4;
  for (const [y, scale] of [[88, .94], [88.5, 1], [94, 1], [94.5, .94]] as const) {
    for (let i = 0; i <= count; i++) {
      const theta = i / count * 2 * Math.PI;
      const r = scale * (i % 4 === 1 || i % 4 === 2 ? 11.1 : 10.7);
      positions.push(Math.sin(theta) * r, y, Math.cos(theta) * r);
      uv.push(i / count, (y - 88) / 6.5);
    }
  }
  for (let j = 0; j < 3; j++) for (let i = 0; i < count; i++) {
    const a = j * (count + 1) + i, b = a + count + 1;
    indices.push(a, a + 1, b, b, a + 1, b + 1);
  }
  return surface(positions, uv, indices);
}

export function prismaticFlacon(): { group: Group; looks: (ObjectFoilLook | null)[] } {
  const group = new Group();
  group.scale.setScalar(.001);
  const looks: (ObjectFoilLook | null)[] = [];
  const glass = new MeshPhysicalMaterial({ color: '#c5e4df', metalness: 0, roughness: .095,
    clearcoat: .3, clearcoatRoughness: .075, transmission: .94, thickness: .10, ior: 1.52 });
  const perfume = new MeshPhysicalMaterial({ color: '#18676b', roughness: .18, metalness: .08,
    clearcoat: .6, clearcoatRoughness: .16, ior: 1.37 });
  const enamel = new MeshPhysicalMaterial({ color: '#143d45', metalness: .48, roughness: .23,
    clearcoat: .85, clearcoatRoughness: .13 });
  const champagne = new MeshPhysicalMaterial({ color: '#d9b98a', metalness: .92, roughness: .25 });
  const niobium = new MeshPhysicalMaterial({ color: '#647679', metalness: .86, roughness: .26 });
  engravedStocks.set(niobium, {
    base: new Color('#57666b'),
    ruling(u, v) {
      // Guillochage en plume. Deux familles de traits cintrés se rejoignent sur le rachis.
      const across = 2 * u - 1;
      const arch = Math.sqrt(across * across + .014);
      const phase = Math.PI * 2 * (v * 12 - arch * .68);
      return { angle: 34 * across / arch + 23 * Math.sin(phase), pitch: 1 + .16 * Math.cos(phase) + .12 * v };
    },
  });
  const add = (name: string, geometry: BufferGeometry, material: MeshPhysicalMaterial, look: ObjectFoilLook | null = null) => {
    const mesh = new Mesh(geometry, material);
    mesh.name = name;
    group.add(mesh);
    looks.push(look);
    return mesh;
  };
  add('Palmette · plumes guillochées', palmette(false), niobium, { finish: 'holo', variant: 0, angle: 7, scale: .92 });
  add('Palmette · contre-taille', palmette(true), niobium, { finish: 'holo', variant: 0, angle: -17, scale: 1.09 });
  add('Réservoir · cristal taillé', cutCrystal([
    [0, 24.2, 12.5], [2.4, 27.2, 14.4], [7.4, 28.3, 16], [42, 35.6, 16],
    [66, 36.1, 16], [72, 34, 16], [80, 25.7, 16], [86, 14, 10.5], [88.3, 10.2, 9.4],
  ]), glass);
  add('Parfum · cœur bleu pétrole', cutCrystal([
    [6.3, 21, 10.9], [8.6, 24.9, 12.2], [42, 32.4, 13.1], [65.4, 32.8, 13.1],
    [71.3, 30.6, 13.1], [74.6, 27.1, 12.7], [75.2, 26.9, 12.5],
  ]), perfume);
  add('Talon · filet champagne', cutCrystal([[2.5, 27.3, 14.5], [2.9, 27.5, 14.7], [3.25, 27.46, 14.69]], false), champagne);
  for (const side of [1, -1]) {
    const mount = add(side > 0 ? 'Sertissure · face' : 'Sertissure · revers', cutCrystal([
      [7.6, 4.5, .60], [8.2, 6.2, .90], [9.1, 6.4, .90], [9.5, 6.25, .65],
    ]), champagne);
    mount.position.z = side * 16.05;
  }
  add('Bague · cannelures', reededCollar(), champagne);
  add('Joint du bouchon', new CylinderGeometry(9.8, 9.8, 2.2, 64), enamel).position.y = 94.8;
  add('Bouchon · laque taillée', cutCrystal([
    [95.3, 13.5, 8.1], [97.2, 17, 10.3], [104.7, 20, 11.7], [108.1, 18, 10.4], [109.8, 14, 8.1],
  ]), enamel);
  add('Bouchon · listel champagne', cutCrystal([[97.35, 17.12, 10.43], [97.9, 17.36, 10.52]]), champagne);
  // Table de taille émeraude sur le dessus du bouchon.
  add('Table du bouchon · spirale', cutCrystal([[109.74, 11.8, 6.5], [110.6, 10.8, 5.5]]), champagne,
    { finish: 'vortex', variant: 0, angle: 0, scale: .65 });
  return { group, looks };
}
