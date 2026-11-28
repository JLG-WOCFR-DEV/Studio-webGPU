// Photo-led reconstruction, in millimetres; 1 studio unit = 250 mm.
// V2 references: official front / top / inside / macro renders, sources/maui-jim-v2/references.json.
import { BufferGeometry, Float32BufferAttribute, CatmullRomCurve3, Vector2, Vector3, Quaternion, TubeGeometry, SphereGeometry, CylinderGeometry, LatheGeometry, Shape, ExtrudeGeometry, Color } from 'three/webgpu';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { StudioObject, StudioCap } from './objects.js';
import type { EYEWEAR_MARKS as MARKS_TYPE } from './eyewear-marks.generated.js';

// Lettrages des branches (≈ 1 Mo de sommets) : hors du bundle, lus à la demande (dist/data/eyewear-marks.json, écrit par
// tools/build.mjs depuis le module généré) avant la première paire. Les outils Node les fournissent par provideEyewearMarks.
type Marks = typeof MARKS_TYPE;
let EYEWEAR_MARKS: Marks | null = null;
export async function prepareEyewearMarks(url = 'data/eyewear-marks.json'): Promise<void> {
  if (EYEWEAR_MARKS) return;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`lunettes : lettrages introuvables (${res.status})`);
  EYEWEAR_MARKS = await res.json() as Marks;
}
export function provideEyewearMarks(marks: Marks): void { EYEWEAR_MARKS = marks; }

export const EYEWEAR = [
  { id: 'maui-hookipa-ultra-g', label: 'Ho’okipa Ultra G · B336-02A', sku: 'B336-02A', w: 65, h: 41, bridge: 15, temple: 130, radius: 102, frame: '#161a20', kind: 'ultra', lens: 'blue' },
  { id: 'maui-puali', label: 'Pū’ali · B363-14', sku: 'B363-14', w: 57, h: 44, bridge: 17, temple: 145, radius: 145, frame: '#969f9f', kind: 'full', lens: 'blue' },
  // Photographed pair (temple print « Ho'okipa MP-RM ») : matte black nylon, Hawaii Lava red-orange mirror.
  { id: 'maui-hookipa', label: 'Ho’okipa · MP-RM', sku: 'MP-RM', w: 64, h: 39, bridge: 14, temple: 140, radius: 105, frame: '#17181b', kind: 'classic', lens: 'lava' },
  { id: 'maui-mavericks', label: 'Mavericks · HS264-16', sku: 'HS264-16', w: 60, h: 49, bridge: 13, temple: 135, radius: 155, frame: '#d8b36b', kind: 'aviator', lens: 'bronze' },
] as const;
export type EyewearId = typeof EYEWEAR[number]['id'];
type Spec = typeof EYEWEAR[number];
type P = readonly [number, number];
const OUTLINES: Record<Spec['kind'], readonly P[]> = {
  ultra: [[0,.79],[.07,.94],[.36,1],[.73,.99],[.94,.91],[1,.76],[.98,.30],[.91,.09],[.58,.045],[.22,0],[.08,.16],[.015,.40]],
  // Rimless bottom: near-straight top under the brow, square nasal corner under the bridge block, full round lower edge.
  classic: [[0,.90],[.05,.995],[.45,1],[.85,.985],[.97,.93],[1,.80],[.99,.52],[.93,.23],[.78,.05],[.56,0],[.33,.04],[.17,.16],[.07,.40],[.02,.70]],
  full: [[0,.84],[.10,.98],[.49,1],[.90,.98],[1,.86],[.96,.43],[.84,.09],[.64,0],[.22,.04],[.07,.20]],
  aviator: [[0,.76],[.06,.93],[.28,1],[.68,.98],[.94,.83],[1,.57],[.95,.22],[.76,.025],[.52,0],[.26,.20],[.09,.48]],
};
const S = .004;
function curve(points: Vector3[], closed = false) { return new CatmullRomCurve3(points, closed, 'centripetal'); }
function tube(points: Vector3[], radius: number, closed = false, segments = 64): BufferGeometry {
  return new TubeGeometry(curve(points, closed), segments, radius, 10, closed);
}
function merge(parts: BufferGeometry[]): BufferGeometry {
  const g = mergeGeometries(parts); if (!g) throw new Error('Eyewear mesh merge failed');
  parts.forEach(p => p.dispose()); return g;
}
function sphere(p: Vector3, size: Vector3) {
  const g = new SphereGeometry(1, 16, 12); g.scale(size.x, size.y, size.z); g.translate(p.x, p.y, p.z); return g;
}
/** Rounded rectangular section. Unlike a tube, this retains the flat polished faces of a moulded frame. */
function sweep(path: CatmullRomCurve3, section: (t:number)=>readonly[number,number], from=0, to=1, steps=80, exponent=.45): BufferGeometry {
  const p:number[]=[],uv:number[]=[],idx:number[]=[],n=16;
  for(let i=0;i<=steps;i++){
    const t=from+(to-from)*i/steps,center=path.getPoint(t),tan=path.getTangent(t),across=new Vector3(tan.z,0,-tan.x).normalize(),up=new Vector3().crossVectors(tan,across).normalize();
    const [w,h]=section(t);
    for(let j=0;j<n;j++){const a=2*Math.PI*j/n,c=Math.cos(a),s=Math.sin(a),v=center.clone().addScaledVector(across,Math.sign(c)*Math.abs(c)**exponent*w).addScaledVector(up,Math.sign(s)*Math.abs(s)**exponent*h);p.push(...v.toArray());uv.push(j/n,t);}
  }
  for(let i=0;i<steps;i++)for(let j=0;j<n;j++){const a=i*n+j,b=i*n+(j+1)%n;idx.push(a,b,b+n,a,b+n,a+n);}
  for(let j=1;j<n-1;j++){idx.push(0,j+1,j);const b=steps*n;idx.push(b,b+j,b+j+1);}
  const g=new BufferGeometry();g.setAttribute('position',new Float32BufferAttribute(p,3));g.setAttribute('uv',new Float32BufferAttribute(uv,2));g.setIndex(idx);g.computeVertexNormals();return g;
}
function cylinder(p:Vector3,r:number,h:number,axis:Vector3=new Vector3(0,1,0)){
  const g=new CylinderGeometry(r,r,h,20);g.applyQuaternion(new Quaternion().setFromUnitVectors(new Vector3(0,1,0),axis.clone().normalize()));g.translate(p.x,p.y,p.z);return g;
}
function box(p:Vector3,w:number,h:number,d:number,r=.12){
  const g=new RoundedBoxGeometry(w,h,d,3,r);if(!g.index)g.setIndex(Array.from({length:g.attributes.position!.count},(_,i)=>i));g.translate(p.x,p.y,p.z);return g;
}
function barrel(p:Vector3,r:number,h:number){
  const b=.10;
  const g=new LatheGeometry([[0,-h/2],[r-b,-h/2],[r,-h/2+b],[r,h/2-b],[r-b,h/2],[0,h/2]].map(([x,y])=>new Vector2(x!,y!)),32);
  g.translate(p.x,p.y,p.z);return g;
}
/** Two half-discs above a recessed slot floor: real depth, not a stripe painted on a screw. */
function splitScrewHead(p:Vector3,r:number){
  const halves:BufferGeometry[]=[];
  for(const sign of [-1,1]){
    const s=new Shape(),gap=.13,a=Math.asin(gap/r),points:Vector2[]=[];
    for(let i=0;i<=24;i++){const t=a+(Math.PI-2*a)*i/24;points.push(new Vector2(r*Math.cos(t),sign*r*Math.sin(t)));}
    s.setFromPoints(points);s.closePath();
    const g=new ExtrudeGeometry(s,{depth:.13,bevelEnabled:true,bevelSegments:2,bevelSize:.025,bevelThickness:.025,steps:1});
    if(!g.index)g.setIndex(Array.from({length:g.attributes.position!.count},(_,i)=>i));g.rotateX(-Math.PI/2);g.translate(p.x,p.y,p.z);halves.push(g);
  }
  return merge(halves);
}
/** Ribbed rubber nose pad: stacked lobes give the corrugated outline of the photos; broad face turned to the nose. */
function ribbedPad(c:Vector3,side:number){
  const lobes:BufferGeometry[]=[sphere(new Vector3(),new Vector3(2.5,5.4,1.0))];
  for(let i=0;i<6;i++){const v=(i-2.5)/2.5,k=Math.sqrt(Math.max(.3,1-(v*.8)**2));lobes.push(sphere(new Vector3(0,v*4.6,0),new Vector3(3.0*k,1.02,1.3*k)));}
  const g=merge(lobes);g.rotateZ(side*.16);g.rotateY(side*.5);g.translate(c.x,c.y,c.z);return g;
}
function paint(g:BufferGeometry,fn:(p:Vector3)=>Color){const c:number[]=[],v=new Vector3(),a=g.getAttribute('position');for(let i=0;i<a.count;i++)c.push(...fn(v.fromBufferAttribute(a,i)).toArray());g.setAttribute('color',new Float32BufferAttribute(c,3));return g;}
function mottling(x:number,y:number,z:number):number {
  const hash=(a:number,b:number,c:number)=>{const h=Math.sin(a*127.1+b*311.7+c*74.7)*43758.5453;return h-Math.floor(h);};
  const ix=Math.floor(x),iy=Math.floor(y),iz=Math.floor(z),s=(v:number)=>v*v*(3-2*v),u=s(x-ix),v=s(y-iy),w=s(z-iz);
  let n=0;for(let a=0;a<2;a++)for(let b=0;b<2;b++)for(let c=0;c<2;c++)n+=hash(ix+a,iy+b,iz+c)*(a?u:1-u)*(b?v:1-v)*(c?w:1-w);
  return n;
}
/** Flat bevelled rim with an actual inner opening, rather than a round wire. */
function flatRim(boundary:Vector3[],cx:number,cy:number,full:boolean):BufferGeometry {
  const pos:number[]=[],uv:number[]=[],idx:number[]=[],count=boundary.length;
  for(let j=0;j<count;j++){
    const e=boundary[j]!,radial=new Vector3(e.x-cx,e.y-cy,0).normalize();
    const width=full?(e.y>cy+10?3.0:2.1):.9,depth=full?1.8:.62,b=full?.38:.18;
    const profile=[[-.35,-depth+b],[-.35+b,-depth],[width-b,-depth],[width,-depth+b],[width,depth-b],[width-b,depth],[-.35+b,depth],[-.35,depth-b]];
    for(let k=0;k<8;k++){const [r,z]=profile[k]!;pos.push(e.x+radial.x*r!,e.y+radial.y*r!,e.z+z!);uv.push(j/count,k/8);}
  }
  for(let j=0;j<count;j++)for(let k=0;k<8;k++){const a=j*8+k,b=((j+1)%count)*8+k,c=((j+1)%count)*8+(k+1)%8,d=j*8+(k+1)%8;idx.push(a,b,c,a,c,d);}
  const g=new BufferGeometry();g.setAttribute('position',new Float32BufferAttribute(pos,3));g.setAttribute('uv',new Float32BufferAttribute(uv,2));g.setIndex(idx);g.computeVertexNormals();return g;
}
function lettering(kind:keyof Marks,width:number,map:(x:number,y:number,z:number)=>Vector3){
  if(!EYEWEAR_MARKS)throw new Error('lunettes : lettrages non chargés (prepareEyewearMarks)');
  const data=EYEWEAR_MARKS[kind],p:number[]=[];
  for(let i=0;i<data.position.length;i+=3)p.push(...map(data.position[i]!*width,data.position[i+1]!*width,data.position[i+2]!*width).toArray());
  const g=new BufferGeometry();g.setAttribute('position',new Float32BufferAttribute(p,3));g.setAttribute('uv',new Float32BufferAttribute(new Array(p.length/3*2).fill(0),2));g.setIndex(data.index);g.computeVertexNormals();return g;
}
export interface EyewearMeshes { lenses: BufferGeometry; parts: { name: string; geometry: BufferGeometry; material: Omit<StudioCap, 'geometry' | 'parts'> }[]; spec: Spec }
/** Closed curved lens volumes, bevelled edges, open temples and separately editable hardware. */
export function eyewearMeshes(id: EyewearId): EyewearMeshes {
  const d = EYEWEAR.find(x => x.id === id)!;
  const full = d.kind === 'full', aviator = d.kind === 'aviator', ultra = d.kind === 'ultra', classic = d.kind === 'classic';
  const frame: BufferGeometry[] = [], rubber: BufferGeometry[] = [], pads: BufferGeometry[] = [], metal: BufferGeometry[] = [], detail: BufferGeometry[] = [], lenses: BufferGeometry[] = [], slots:BufferGeometry[]=[], marks:BufferGeometry[]=[], rear:BufferGeometry[]=[];
  const hinges:BufferGeometry[]=[],hingeLeaves:BufferGeometry[]=[];
  // Front faces the +Z camera. Sag follows a spherical wrap, not two flat extrusions.
  const surface = (x: number, y: number, depth = 0) => new Vector3(x, y + 3, 46 - (d.radius - Math.sqrt(Math.max(1, d.radius*d.radius - x*x - .28*(y-d.h*.5)**2))) + depth);
  const outline = curve(OUTLINES[d.kind].map(([u,v]) => new Vector3(u,v,0)), true);
  const count = 128;
  const screw=(p:Vector3,axis=new Vector3(0,1,0),r=.65)=>{
    metal.push(cylinder(p,r,.22,axis));
    const cross=new Vector3(1,0,0);if(Math.abs(axis.x)>.9)cross.set(0,0,1);
    const c=p.clone().addScaledVector(axis,.12);
    slots.push(tube([c.clone().addScaledVector(cross,-r*.68),c.clone().addScaledVector(cross,r*.68)],.075,false,2));
  };
  for (const side of [-1, 1]) {
    const raw = Array.from({length: count}, (_,i) => outline.getPoint(i/count));
    const minX = Math.min(...raw.map(p=>p.x)), maxX = Math.max(...raw.map(p=>p.x));
    const minY = Math.min(...raw.map(p=>p.y)), maxY = Math.max(...raw.map(p=>p.y));
    const edge = raw.map(p=>new Vector3((p.x-minX)/(maxX-minX), (p.y-minY)/(maxY-minY),0));
    // Work counter-clockwise on both lenses to preserve outward normals after mirroring.
    if (side > 0) edge.reverse();
    const centerX = side*(d.bridge/2+d.w*.5), centerY=d.h*.53;
    const boundary = edge.map(p=>surface(side*(d.bridge/2+p.x*d.w), p.y*d.h));
    const pos: number[] = [], uv: number[] = [], indices: number[] = [];
    const rings = 26, thickness = aviator ? 1.65 : 1.8;
    for (let face=0;face<2;face++) {
      const center = surface(centerX,centerY,face===0?thickness*.5:-thickness*.5);
      pos.push(...center.toArray()); uv.push(.5,.5);
      for(let r=1;r<=rings;r++) for(let j=0;j<count;j++) {
        const t=r<=24?r/24*.985:r===25?.995:1, e=boundary[j]!;
        const x=centerX+(e.x-centerX)*t, y=centerY+(e.y-3-centerY)*t;
        const bevel = r===rings ? .25 : r===25?.055:0;
        const p=surface(x,y,(face===0?1:-1)*(thickness*.5-bevel));
        pos.push(...p.toArray()); uv.push((x-side*d.bridge/2)/(side*d.w), y/d.h);
      }
      const base=face*(1+rings*count);
      const tri=(a:number,b:number,c:number)=>face===0?indices.push(a,b,c):indices.push(a,c,b);
      for(let j=0;j<count;j++) tri(base,base+1+j,base+1+(j+1)%count);
      for(let r=1;r<rings;r++) for(let j=0;j<count;j++) {
        const a=base+1+(r-1)*count+j,b=base+1+(r-1)*count+(j+1)%count,c=a+count,e=b+count;
        tri(a,c,e); tri(a,e,b);
      }
    }
    const back=1+rings*count, outer=1+(rings-1)*count;
    for(let j=0;j<count;j++){const a=outer+j,b=outer+(j+1)%count;indices.push(a,back+b,b,a,back+a,back+b);}
    const lens=new BufferGeometry(); lens.setAttribute('position',new Float32BufferAttribute(pos,3)); lens.setAttribute('uv',new Float32BufferAttribute(uv,2)); lens.setIndex(indices); lens.computeVertexNormals(); lenses.push(lens);
    if(full || aviator) frame.push(flatRim(boundary,centerX,centerY+3,full));
    else if(classic){
      // Photos: matte black brow rail behind the top edge, with a lip over the lens forming the channel it sits in.
      const top=edge.filter(p=>p.y>.8).sort((a,b)=>a.x-b.x),at=(p:Vector3,dy:number,dz:number)=>surface(side*(d.bridge/2+p.x*d.w),p.y*d.h+dy,dz);
      rear.push(sweep(curve(top.map(p=>at(p,-.3,-2.0))),()=>[1.1,1.5],0,1,72,.35));
      rear.push(sweep(curve(top.map(p=>at(p,.68,0))),()=>[1.15,.55],0,1,72,.35));
      const yAt=(u:number)=>top.reduce((a,b)=>Math.abs(b.x-u)<Math.abs(a.x-u)?b:a).y*d.h;
      for(const u of [.07,.92])screw(surface(side*(d.bridge/2+u*d.w),yAt(u)-.3,-3.2),new Vector3(0,0,-1),.55);
    }else {
      // Seen in the official interior renders: a structural brow rail BEHIND each rimless lens.
      const brow=edge.filter(p=>p.y>.78).sort((a,b)=>a.x-b.x).map(p=>surface(side*(d.bridge/2+p.x*d.w),p.y*d.h-1.0,-2.5));
      brow.unshift(surface(side*(d.bridge/2+1),d.h*.78,-2.5));brow.push(surface(side*(d.bridge/2+d.w-1),d.h*.76,-2.5));
      rear.push(sweep(curve(brow),()=>[1.1,ultra?1.65:1.25],0,1,64));
      for(const u of [.04,.94])screw(surface(side*(d.bridge/2+u*d.w),d.h*.77,-3.8),new Vector3(0,0,-1));
      if(ultra)screw(surface(side*(d.bridge/2+2.5),d.h*.69,-3.8),new Vector3(0,0,-1),.52);
    }
    // A small stylised signature on the left lens; typography is explicitly approximate.
    if(side<0) marks.push(lettering('signature',8.2,(a,b,c)=>surface(-d.bridge/2-d.w*.87+a,d.h*.82+b,1.02+c)));
    const x=side*(d.bridge/2+d.w+(full?2:-1)), y=d.h*(full?.87:aviator?.69:classic?.82:.76);
    const hinge=surface(x,y,-1.8);
    const endZ=hinge.z-d.temple+8;
    const arm=[hinge,new Vector3(side*(Math.abs(x)+3),y+2,hinge.z-14),new Vector3(side*(Math.abs(x)+5),y+1,hinge.z-46),new Vector3(side*(Math.abs(x)+3),y-2,endZ+42),new Vector3(side*(Math.abs(x)-3),full?y-9:aviator?y-8:17,endZ+18),new Vector3(side*(Math.abs(x)-10),full?14:9.8,endZ)];
    const path=curve(arm);
    const section=(t:number):readonly[number,number]=>{
      const tip=Math.max(.2,Math.min(1,(1-t)*23));
      return [(full?1.25:ultra?1.45:classic?1.0:1.2)*tip,(full?4.8-2*t:ultra?2.05:classic?2.1-.7*t:1.65)*tip];
    };
    if(aviator){
      frame.push(sweep(path,()=>[.55,.7],.045,.76,72,.7));
      const g=sweep(path,t=>{const k=Math.min(1,(t-.69)*18,Math.max(.18,(1-t)*18));return[1.45*k,2.2*k];},.70,1,48,.75);
      const dark=new Color('#281612'),amber=new Color('#c88730');
      rubber.push(paint(g,p=>{const n=mottling(p.x*.42,p.y*.42,p.z*.30)*.8+mottling(p.x*.9,p.y*.9,p.z*.7)*.2;return dark.clone().lerp(amber,Math.min(1,Math.max(0,(n-.34)*2.9)));}));
    }else{
      frame.push(sweep(path,section,.055,ultra?.64:1));
      if(ultra)rubber.push(sweep(path,t=>{const [w,h]=section(t);return[w+.1,h+.12];},.63,1,48,.7));
      if(classic){
        // Rubber tip sleeve with a row of grip bumps on the inner face (photos of the temple ends).
        rubber.push(sweep(path,t=>{const [w,h]=section(t),k=Math.min(1,.7+(t-.78)*14);return[w+.34*k,h+.4*k];},.78,1,48,.7));
        for(let i=0;i<9;i++){
          const t=.815+i*.019,p=path.getPoint(t),tan=path.getTangent(t),across=new Vector3(tan.z,0,-tan.x).normalize(),[w,h]=section(t);
          if(across.x*side>0)across.negate();
          p.addScaledVector(across,w+.3);p.y-=h*.35;detail.push(sphere(p,new Vector3(.36,.44,.44)));
        }
      }
    }
    // An actual break in the temple exposes the joint: fixed fork, moving tongue, pin and leaves.
    const hingePin=hinge.clone().add(new Vector3(side*.55,0,-3.4));
    const pitch=full?2.05:aviator?.87:1.25,r=full?1.03:aviator?.65:.85;
    const front=hinge.clone().add(new Vector3(0,0,.7)),branchSeat=path.getPoint(aviator?.06:.075);
    if(full){
      // Broad moulded endpiece joins the rim, but stops before the pivot.
      frame.push(sweep(curve([surface(x-side*2,y,0),front,hingePin.clone().add(new Vector3(-side*.3,0,1.5))]),()=>[1.5,3.9],0,1,16,.3));
    }else if(aviator){
      frame.push(sweep(curve([surface(x,y,0),front,hingePin.clone().add(new Vector3(0,0,1))]),()=>[.58,1.1],0,1,12,.4));
    }
    for(let i=-1;i<=1;i++){
      const p=hingePin.clone().add(new Vector3(0,i*pitch,0));
      hinges.push(barrel(p,r,pitch-.16));
      const end=i===0?branchSeat:front;
      const e=end.clone();e.y=p.y;
      hingeLeaves.push(sweep(curve([p,e]),()=>[r*.72,(pitch-.20)/2],0,1,8,.3));
    }
    // Embedded side plates remain visible at the hinge edge, as in the macro reference.
    const plate=branchSeat.clone().add(new Vector3(side*(aviator?.55:1.18),0,-.3));
    hingeLeaves.push(box(plate,.25,full?4.5:aviator?1.7:2.7,full?2.6:2.2,.08));
    const head=hingePin.clone().add(new Vector3(0,pitch*1.5+.03,0));
    hinges.push(barrel(head.clone().add(new Vector3(0,-.05,0)),r*.91,.18));
    slots.push(cylinder(head,r*.82,.035));
    metal.push(splitScrewHead(head.clone().add(new Vector3(0,.035,0)),r*.83));
    // Thin dark rings reveal the two mechanical clearances without an oversized black band.
    for(const q of [-.5,.5])slots.push(cylinder(hingePin.clone().add(new Vector3(0,q*pitch,0)),r*.93,.10));
    metal.push(barrel(hingePin.clone().add(new Vector3(0,-pitch*1.5,0)),r*.67,.18));
    // Raised lettering on the outside of the temple, following its curve.
    if(!aviator){
      const text=lettering(d.kind==='classic'?'sport':'signature',full?11:10,(a,b,c)=>{
        const t=.12+a/d.temple,p=path.getPoint(t);p.x+=side*(section(t)[0]+.06+c);p.y+=b-1.1;return p;
      });
      if(side<0){const idx=text.index!;for(let i=0;i<idx.count;i+=3){const b=idx.getX(i+1);idx.setX(i+1,idx.getX(i+2));idx.setX(i+2,b);}text.computeVertexNormals();}
      (full?slots:marks).push(text);
    }
    if(classic){
      // Black end piece: a small dome at the lens corner wrapping back to the hinge; the hinge screw shows on its inner face.
      frame.push(tube([surface(side*(d.bridge/2+d.w-4.5),y,1.2),surface(x,y,1),hinge],1.35,false,20));
      frame.push(sphere(surface(side*(d.bridge/2+d.w-4.5),y,1.2),new Vector3(1.45,1.45,1.45)));
      screw(hinge.clone().add(new Vector3(-side*1.38,0,-.3)),new Vector3(-side,0,0),.55);
    }else if(!full && !aviator) {
      frame.push(tube([surface(side*(d.bridge/2+d.w-10),y,1.3),surface(x,y,1),hinge],1.8,false,20));
      frame.push(sphere(surface(side*(d.bridge/2+d.w-10),y,1.3),new Vector3(1.8,1.8,1.8)));
      metal.push(sphere(surface(side*(d.bridge/2+d.w-8),y,1.9),new Vector3(.65,.65,.3)));
    }
    const pad=classic?surface(side*(d.bridge/2+1.9),d.h*.54,-4.6):surface(side*(d.bridge/2+(full?1.5:1.2)),d.h*(full?.52:.47),full?-3.0:-6.0);
    if(classic){
      // Short screwed post under each end of the arched bridge, carrying the ribbed pad on a stem.
      const post=surface(side*(d.bridge/2+1.8),d.h*.83,-3.4);
      frame.push(box(post,1.7,6.6,1.8,.5));
      screw(post.clone().add(new Vector3(0,.9,-.95)),new Vector3(0,0,-1),.5);
      frame.push(tube([post.clone().add(new Vector3(0,-3,0)),post.clone().add(new Vector3(-side*.1,-4.6,-.8)),pad.clone().add(new Vector3(0,4.8,0))],.6,false,16));
      rubber.push(ribbedPad(pad,side));
    }else{
      const padG=sphere(pad,new Vector3(full?3:2.8,full?8:6.5,full?4:aviator?1.45:2));
      (aviator?pads:full?frame:rubber).push(padG);
    }
    if(!full&&!classic)frame.push(tube([surface(side*(d.bridge/2+2),d.h*.72,-2.5),pad.clone().add(new Vector3(side*1,2,-1)),pad],aviator?.48:1.15,false,24));
    if(aviator){
      metal.push(sphere(pad,new Vector3(1.3,2.2,.62)));
      screw(pad.clone().add(new Vector3(0,0,-1.6)),new Vector3(0,0,-1),.45);
    }
    if(ultra)for(let i=0;i<10;i++){
      const y=-4.8+i*(ultra?1.05:1.7),w=2.45*Math.sqrt(Math.max(.1,1-(y/6.5)**2));
      detail.push(tube([pad.clone().add(new Vector3(-w,y,1.4)),pad.clone().add(new Vector3(0,y+.45,2.05)),pad.clone().add(new Vector3(w,y,1.4))],.23,false,10));
    }
    // Concentric waves follow the actual inside wall, rather than floating parallel ribs.
    if(full || ultra)for(let i=0;i<(full?24:12);i++){
      const points:Vector3[]=[];
      for(let j=0;j<=22;j++){
        const v=j/22,base=full?.40:.77,t=base+i*(full?.013:.011)+.035*Math.sin(v*Math.PI*1.35+i*.12);
        if(t>.97)continue;const p=path.getPoint(t),[w,h]=section(t);p.x-=side*(w+.04);p.y+=(v*2-1)*h*.84;points.push(p);
      }
      if(points.length>2)detail.push(tube(points,full?.065:.08,false,22));
    }
  }
  const bridgeY=d.h*(aviator?.80:full?.83:.78);
  if(full){
    const b=d.bridge/2+3.5;
    const path=curve(Array.from({length:17},(_,i)=>{const x=(i/8-1)*b;return surface(x,d.h*.89-.9*(x/b)**2,-.35);}));
    frame.push(sweep(path,t=>[1.5-.65*Math.abs(2*t-1)**4,2.8+1.1*(2*t-1)**2],0,1,64,.32));
  }else if(classic){
    // Arched bridge between the brow rails, with clamp blocks over the lenses' upper nasal corners.
    const b=d.bridge/2,yEnd=d.h*.93,yTop=d.h*.985;
    frame.push(sweep(curve([surface(-b-2.4,yEnd-.4,-1.7),surface(-b+.4,yEnd+.9,-1.6),surface(0,yTop,-1.5),surface(b-.4,yEnd+.9,-1.6),surface(b+2.4,yEnd-.4,-1.7)]),t=>[1.35,1.45-.25*Math.sin(Math.PI*t)],0,1,48,.5));
    for(const s of [-1,1])frame.push(box(surface(s*(b+2.1),yEnd-.2,-.4),4.0,4.2,4.4,.7));
  }else frame.push(sweep(curve([surface(-d.bridge/2-3,bridgeY,1),surface(-d.bridge/2+1,bridgeY+1,1.6),surface(0,bridgeY+(aviator?4:1.5),2),surface(d.bridge/2-1,bridgeY+1,1.6),surface(d.bridge/2+3,bridgeY,1)]),()=>[aviator?.6:1.4,aviator?.9:1.65],0,1,48,.6));
  if(aviator)frame.push(sweep(curve([surface(-24,d.h*.98),surface(0,d.h*1.01),surface(24,d.h*.98)]),()=>[.55,.75],0,1,48,.45));
  const parts: EyewearMeshes['parts']=[
    { name:'Monture et branches',geometry:merge(frame),material:{color:d.frame,metalness:aviator?1:0,roughness:aviator?.16:classic?.5:.10,transmission:full?.91:0} },
    { name:'Charnières et vis',geometry:merge(metal),material:{color:aviator?'#e1bc77':'#9ba6b0',metalness:1,roughness:.23} },
    // Ho'okipa: the hinge is enclosed in the matte black end piece; only the screws stay metallic.
    { name:'Charnières articulées',geometry:merge(hinges),material:classic?{color:d.frame,metalness:0,roughness:.5}:{color:aviator?'#d2ae69':'#8a9298',metalness:1,roughness:.16} },
    { name:'Pattes de fixation des charnières',geometry:merge(hingeLeaves),material:classic?{color:d.frame,metalness:0,roughness:.5}:{color:aviator?'#aa8440':'#505960',metalness:1,roughness:.24} },
  ];
  if(rubber.length)parts.push({name:aviator?'Embouts écaille':'Plaquettes et embouts',geometry:merge(rubber),material:{color:aviator?'#ffffff':classic?'#121315':'#858991',metalness:0,roughness:aviator?.20:classic?.78:.4}});
  if(pads.length)parts.push({name:'Plaquettes silicone',geometry:merge(pads),material:{color:'#d9d5cb',metalness:0,roughness:.22,transmission:.72}});
  if(rear.length)parts.push({name:'Renforts arrière des verres',geometry:merge(rear),material:{color:d.frame,metalness:0,roughness:classic?.5:.12,transmission:ultra||classic?0:.65}});
  if(detail.length)parts.push({name:'Rainures et motif ondulé',geometry:merge(detail),material:{color:full?'#535b60':ultra?'#707780':'#121315',metalness:0,roughness:classic?.78:.42}});
  if(slots.length)parts.push({name:'Fentes de vis et marquages sombres',geometry:merge(slots),material:{color:'#303539',metalness:.25,roughness:.35}});
  if(marks.length)parts.push({name:'Marquages stylisés',geometry:merge(marks),material:{color:'#d6dbd7',metalness:.15,roughness:.38}});
  const geometry=merge(lenses);
  if(aviator)paint(geometry,p=>{const t=Math.min(1,Math.max(0,(p.y-3)/d.h));return new Color().setRGB(1-.68*t,1-.73*t,1-.76*t);});
  for(const g of [geometry,...parts.map(p=>p.geometry)]) {g.scale(S,S,S);g.computeBoundingBox();g.computeBoundingSphere();}
  return {lenses:geometry,parts,spec:d};
}
export function createEyewear(id: EyewearId): StudioObject {
  const {lenses,parts,spec}=eyewearMeshes(id), first=parts[0]!;
  return { id,geometry:lenses,y:0,rotationY:-.22,wrapU:false,credit:'Maui Jim · reconstruction d’après photographies',orbit:1.05,height:(spec.h+6)*S,plate:'laque-blanche',
    cap:{geometry:first.geometry,...first.material,parts:parts.slice(1).map(p=>({geometry:p.geometry,...p.material,name:p.name}))},
    eyewear:{bronze:spec.lens==='bronze',lens:spec.lens},caustics:{extent:.46,centerY:.10,grid:256} };
}

