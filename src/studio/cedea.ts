// CEDEA photo study, 2026-11-02. Proportions are estimates, not manufacturing drawings.
// Profiles are shared with the Blender authoring scene via tools/export-cedea.mjs.
import { BufferAttribute, Color, LatheGeometry, Mesh, MeshPhysicalNodeMaterial, Vector2 } from 'three/webgpu';
import type { Bottle } from './bottle.js';
import { newLayer, type Layer, type LayerLabel } from './layers.js';
import { CEDEA_LOGO, CEDEA_81_LOGO } from './cedea-logos.js';

const logos = new Map<string, HTMLImageElement>();
export async function prepareCedeaLogos(): Promise<void> {
  await Promise.all([['cedea-logo', CEDEA_LOGO], ['cedea-81-logo', CEDEA_81_LOGO]].map(async ([id, svg]) => {
    if (logos.has(id!)) return;
    const image = new Image();
    // Explicit dimensions keep SVG intrinsic sizing consistent across Canvas and Blender exports.
    // 2048 px de large : le logo 8.1 occupe ~1600 px de haut dans le canevas de l'étiquette, sans agrandissement du raster.
    image.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg!.replace('<svg ', '<svg width="2048" height="'+(id==='cedea-logo'?424:2606)+'" '));
    await image.decode(); logos.set(id!, image);
  }));
}
export function installCedeaLogos(label: LayerLabel): void { for (const [id, image] of logos) label.images.set(id,image); }

export const CEDEA_MODELS = ['cedea-enrosadira-naturale', 'cedea-enrosadira-frizzante', 'cedea-81-naturale', 'cedea-81-frizzante'] as const;
export type CedeaModel = typeof CEDEA_MODELS[number];
export const isCedea = (id: string): id is CedeaModel => (CEDEA_MODELS as readonly string[]).includes(id);
export const isSparkling = (id: string): boolean => id.endsWith('frizzante');
export const isEnrosadira = (id: string): boolean => id.includes('enrosadira');
export const CEDEA_LABELS: Record<CedeaModel, string> = {
  'cedea-enrosadira-naturale': 'CEDEA · Enrosadira · plate',
  'cedea-enrosadira-frizzante': 'CEDEA · Enrosadira · pétillante',
  'cedea-81-naturale': 'CEDEA · 8.1 pH · plate',
  'cedea-81-frizzante': 'CEDEA · 8.1 pH · pétillante',
};
// [radius, height], height including cap = 1; base diameter/height read from official packshots.
export const CEDEA_PROFILES: Record<'enrosadira' | '81', [number, number][]> = {
  enrosadira: [[0,.027],[.04,.024],[.105,.008],[.12,.009],[.125,.017],[.127,.032],[.127,.09],[.124,.18],[.116,.30],[.104,.43],[.088,.56],[.070,.68],[.049,.80],[.039,.85],[.035,.90],[.035,.95],[.040,.956],[.040,.966],[.035,.969],[0,.969]],
  '81': [[0,.022],[.06,.015],[.115,.007],[.130,.011],[.136,.025],[.137,.06],[.133,.16],[.124,.29],[.110,.43],[.093,.55],[.071,.67],[.050,.76],[.041,.81],[.038,.89],[.038,.945],[.044,.951],[.044,.965],[.038,.969],[0,.969]],
};

// Smooth monotonic segments avoid overshoot at the lip; equidistant arc samples preserve the label/wet UV contract.
export function cedeaProfile(id: CedeaModel, H = 1): Vector2[] {
  const controls = CEDEA_PROFILES[isEnrosadira(id) ? 'enrosadira' : '81'];
  const points: Vector2[] = [];
  for (let i = 0; i < controls.length - 1; i++) {
    const a = controls[i]!, b = controls[i + 1]!;
    const prev = controls[Math.max(0, i - 1)]!, next = controls[Math.min(controls.length - 1, i + 2)]!;
    for (let j = 0; j < 12; j++) {
      const t = j / 12, t2 = t*t, t3 = t2*t;
      const component = (k: 0 | 1) => .5*((2*a[k])+(-prev[k]+b[k])*t+(2*prev[k]-5*a[k]+4*b[k]-next[k])*t2+(-prev[k]+3*a[k]-3*b[k]+next[k])*t3);
      points.push(new Vector2(Math.max(0, component(0)), Math.max(0, component(1))));
    }
  }
  points.push(new Vector2(...controls[controls.length-1]!));
  const arc = [0];
  for (let i=1;i<points.length;i++) arc.push(arc[i-1]! + points[i]!.distanceTo(points[i-1]!));
  const result: Vector2[] = []; let segment = 0;
  for (let i=0;i<256;i++) {
    const s = arc[arc.length-1]! * i/255;
    while (segment < points.length-2 && arc[segment+1]! < s) segment++;
    result.push(points[segment]!.clone().lerp(points[segment+1]!, (s-arc[segment]!)/(arc[segment+1]!-arc[segment]!)).multiplyScalar(H));
  }
  return result;
}

export function createCedeaBottle(id: CedeaModel, scale: number): Bottle {
  const H = .25*scale, profile = cedeaProfile(id,H);
  const glass = new LatheGeometry(profile,128);
  const p = glass.attributes.position as BufferAttribute;
  // Broad, subtly twisted three-lobed section: interpretation of the highlights in the official photographs.
  for(let i=0;i<p.count;i++) {
    const y=p.getY(i)/H, angle=Math.atan2(p.getX(i),p.getZ(i));
    const w=Math.sin(Math.PI*Math.min(1,Math.max(0,y/.86)));
    const k=1+(isEnrosadira(id)?.035:.055)*w*w*Math.cos(3*angle+1.3*y);
    p.setXYZ(i,p.getX(i)*k,p.getY(i),p.getZ(i)*k);
    if(y<.035) p.setY(i,p.getY(i)+.002*H*Math.sin(5*angle+18*Math.hypot(p.getX(i),p.getZ(i))/H)**2);
  }
  glass.computeVertexNormals();
  glass.name = id+'.glass';
  const radius = isEnrosadira(id) ? .044 : .048;
  const cp = [[0,.970],[radius-.003,.970],[radius-.003,.945],[radius,.945],[radius,.993],[radius-.002,1],[0,1]];
  const cap = new LatheGeometry(cp.map(([r,y])=>new Vector2(r!*H,y!*H)),128);
  cap.name = id+'.screw-cap';
  let arc=0; for(let i=1;i<profile.length;i++) arc+=profile[i]!.distanceTo(profile[i-1]!);
  return {glass,cap,profile,metersPerV:arc,height:H,radius:Math.max(...profile.map(p=>p.x))*1.055,
    liquid:{fillHeight:.83*H},model:id,capKind:'vis',labelBottom:.30*H};
}

export function cedeaLayers(id: CedeaModel): Layer[] {
  const enro=isEnrosadira(id), blue=isSparkling(id), color=enro?'#91959c':'#ffffff';
  const text=(s:string,y:number,size:number,patch:Partial<Layer>={})=>newLayer('text',{text:s,y,size,color,weight:400,...patch});
  if(enro) return [
    newLayer('image',{id:'marque',image:'cedea-logo',y:.46,size:.058,rot:90,text:'Cedea'}),
    text('· DOLOMITI ·',.115,.011,{spacing:.08,weight:600}),
    text('ACQUA MINERALE ENROSADIRA',.094,.0068),
    text(blue?'FRIZZANTE':'NATURALE',.077,.0075),
    newLayer('rule',{y:.827,size:.004,width:.28,color:blue?'#168cab':'#bb3b63',finish:'brillant'}),
  ];
  return [newLayer('image',{id:'marque',image:'cedea-81-logo',y:.405,size:.155,text:'8.1'}),
    text('ACQUA\nMINERALE\nALCALINA\nDELLE\nDOLOMITI',.257,.015),text('SORGENTE\nCEDEA',.152,.011),
    newLayer('rule',{y:.101,size:.023,width:.125,color:blue?'#008baa':'#cb2052',finish:'brillant'}),
    text(blue?'frizzante':'naturale',.101,.011,{italic:true}),
  ];
}

/** Colored glass heel, kept as an actual mesh for manipulation and path tracing. */
export function cedeaHeel(id: CedeaModel): Mesh | null {
  if(!isEnrosadira(id)) return null;
  const points: Vector2[]=[];
  for(const [r,y] of [[.104,.011],[.120,.010],[.126,.020],[.126,.045],[.121,.049],[.105,.040],[.104,.011]]) points.push(new Vector2(r!,y!));
  const geometry=new LatheGeometry(points,128);
  const p=geometry.attributes.position as BufferAttribute;
  for(let i=0;i<p.count;i++) {const a=Math.atan2(p.getX(i),p.getZ(i));p.setY(i,p.getY(i)+.002*Math.sin(5*a)**2);}
  geometry.computeVertexNormals();
  const material=new MeshPhysicalNodeMaterial({color:new Color(isSparkling(id)?'#008cce':'#d71962'),metalness:0,roughness:.12,transmission:.58,thickness:.015,ior:1.5});
  const mesh=new Mesh(geometry,material);mesh.name='CEDEA.colored-rose-heel';return mesh;
}
