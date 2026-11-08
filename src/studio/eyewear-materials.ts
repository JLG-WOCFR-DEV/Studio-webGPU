import { Color, DataTexture, FloatType, RGBAFormat, EquirectangularReflectionMapping, PMREMGenerator, type WebGPURenderer } from 'three/webgpu';
import { abs, color, dot, float, materialColor, mix, normalLocal, normalView, normalize, positionView, smoothstep, uv } from 'three/tsl';
import type { GlassMaterial } from '../glass/GlassMaterial.js';

/** Photo-matched coating approximation, not a measured multilayer/polarisation model. */
export const EYEWEAR_LENS_LOOK = {
  blue: { color:'#159dc8', edge:'#44318c', metalness:.78, roughness:.09, transmission:.86, attenuation:'#737a80', distance:.006 },
  bronze: { color:'#a58b6c', edge:'#a58b6c', metalness:0, roughness:.065, transmission:.90, attenuation:'#a77e55', distance:.018 },
  // Hawaii Lava (photos of the owner's Ho'okipa): red-orange mirror over a bronze base; brown seen from the wearer's side.
  lava: { color:'#ff3c0c', edge:'#ffb12a', metalness:.78, roughness:.08, transmission:.82, attenuation:'#7a4626', distance:.0055 },
} as const;
export type EyewearLens = keyof typeof EYEWEAR_LENS_LOOK;

export function applyEyewearLensLook(glass:GlassMaterial, lens:EyewearLens):void {
  const bronze=lens==='bronze',look=EYEWEAR_LENS_LOOK[lens];
  glass.vertexColors=false;
  glass.color.set(look.color);glass.metalness=0;glass.roughness=look.roughness;
  glass.specularColor.set('#ffffff');glass.specularIntensity=1;glass.setIOR(1.53);
  glass.setGlassParams({transmission:look.transmission,thickness:.0072,dispersion:0,attenuationColor:new Color(look.attenuation),attenuationDistance:look.distance});
  if(bronze){
    // Dark upper tint, warmer and more transparent lower half; no metallic blue coating.
    const height=smoothstep(.05,.95,uv().y);
    glass.colorNode=mix(color('#d7b890'),color('#8d7762'),height).mul(materialColor).div(color(look.color).rgb);
    glass.transmissionNode=glass.glass.transmission.mul(mix(float(.94/look.transmission),float(.83/look.transmission),height)).clamp();
  }else if(lens==='lava'){
    // Photos: gold-orange at the top and at grazing angles, deep red-orange lower down; seen from behind, a brown lens.
    const incidence=float(1).sub(abs(dot(normalView,normalize(positionView).negate())));
    const height=smoothstep(.1,.95,uv().y);
    const mirror=mix(mix(materialColor,color('#ff6a14'),height),color(look.edge),smoothstep(.15,.75,incidence));
    const front=smoothstep(-.2,.2,normalLocal.z);
    glass.colorNode=mix(color('#b98a5e'),color('#4a2a18'),front);
    glass.specularColorNode=mix(color('#f2d6c4'),mirror.mul(15),front);
    glass.transmissionNode=glass.glass.transmission.mul(mix(float(.92/look.transmission),float(1),front)).clamp();
  }else{
    // The coating shifts with incidence. It is neither an emission nor a fixed reflection image.
    const incidence=float(1).sub(abs(dot(normalView,normalize(positionView).negate())));
    const shift=smoothstep(.08,.60,incidence);
    const mirror=mix(materialColor,color(look.edge),shift);
    const front=smoothstep(-.2,.2,normalLocal.z);
    // A dielectric substrate with coloured coating reflectance, not a metal sheet.
    // Keeps the screen-space metal reflection pass from adding an untinted second reflection.
    glass.colorNode=mix(color('#9caaa7'),color('#35424a'),front);
    glass.specularColorNode=mix(color('#ffffff'),mirror.mul(14),front);
    glass.transmissionNode=glass.glass.transmission.mul(mix(float(.95/look.transmission),float(1),front)).clamp();
  }
}

/** Neutral product-photography light tent. Smooth broad sources avoid the bottle pedestal's hard reflected horizon. */
export function createEyewearEnvironment(renderer:WebGPURenderer){
  const w=512,h=256,pixels=new Float32Array(w*h*4);
  const lobe=(yaw:number,pitch:number,cy:number,cp:number,sy:number,sp:number)=>{
    const d=Math.atan2(Math.sin(yaw-cy),Math.cos(yaw-cy));
    return Math.exp(-((d/sy)**4+((pitch-cp)/sp)**4));
  };
  for(let y=0;y<h;y++)for(let x=0;x<w;x++){
    const yaw=(x+.5)/w*2*Math.PI-Math.PI,pitch=(y+.5)/h*Math.PI-Math.PI/2;
    const fill=.22+.22*(Math.sin(pitch)+1)/2;
    const light=fill+3.2*lobe(yaw,pitch,Math.PI/2,.35,.65,.48)+3.8*lobe(yaw,pitch,2.8,.1,.14,.8)+1.8*lobe(yaw,pitch,-.5,.65,.8,.3);
    const i=(y*w+x)*4;pixels[i]=pixels[i+1]=pixels[i+2]=light;pixels[i+3]=1;
  }
  const source=new DataTexture(pixels,w,h,RGBAFormat,FloatType);source.mapping=EquirectangularReflectionMapping;source.needsUpdate=true;
  const generator=new PMREMGenerator(renderer),target=generator.fromEquirectangular(source);
  target.texture.name='Maui Jim / neutral softboxes';source.dispose();generator.dispose();
  return target;
}


