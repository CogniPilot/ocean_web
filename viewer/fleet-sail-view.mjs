// The mast and sails that a sailing player's boat shows to the others. The solver gives the mast
// stations, the gooseneck and the mainsheet blocks, and the cloth of both sails, all in the boat's
// frame. The pose packet carries none of that, so a copy drawn from the pose alone has a different
// rig from the boat it stands for. This shape travels beside the pose at a lower rate, as 16-bit
// integers at the scale the sail contact packet uses.
import {geometryScale} from './sail-contact-data.mjs';

/** Values in each part: mast stations, gooseneck, mainsheet blocks, mainsail cloth, jib cloth. */
export const sailViewParts=[24,3,6,120,72];
const rigParts=3,values=sailViewParts.reduce((sum,count)=>sum+count,0);
export const sailViewBytes=4+2*values;
/** Milliseconds between two shapes from one boat. */
export const sailViewPeriod=200;

/**
 * Pack the solver's `rig` and `cloth` arrays with the sender's pose stamp. Returns nothing when a
 * part is missing, has another length, or holds a value that does not fit.
 */
export function packSailView(stamp,rig,cloth){
  const parts=[...(rig??[]),...(cloth??[])];
  if(parts.length!==sailViewParts.length||parts.some((part,index)=>part?.length!==sailViewParts[index]))return;
  const bytes=new Uint8Array(sailViewBytes),view=new DataView(bytes.buffer);
  view.setFloat32(0,stamp,true);
  let at=4;
  for(const part of parts)for(const value of part){
    const scaled=Math.round(value*geometryScale);
    if(!(Math.abs(scaled)<=32767))return;
    view.setInt16(at,scaled,true);at+=2;
  }
  return bytes;
}

/** The shape in a packet, as `{stamp, rig, cloth}` ready to pass to the boat mesh, or nothing. */
export function unpackSailView(bytes){
  if(!(bytes instanceof Uint8Array)||bytes.byteLength!==sailViewBytes)return;
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),stamp=view.getFloat32(0,true);
  if(!Number.isFinite(stamp))return;
  let at=4;
  const parts=sailViewParts.map(count=>{
    const part=new Float32Array(count);
    for(let i=0;i<count;i++,at+=2)part[i]=view.getInt16(at,true)/geometryScale;
    return part;
  });
  return {stamp,rig:parts.slice(0,rigParts),cloth:parts.slice(rigParts)};
}

/** Move `shown` to the shape `blend` of the way from `before` to `after`, and return it. */
export function blendSailView(before,after,blend,shown){
  const t=before?Math.max(0,Math.min(1,blend)):1;
  shown??={rig:after.rig.map(part=>new Float32Array(part.length)),cloth:after.cloth.map(part=>new Float32Array(part.length))};
  for(const name of ['rig','cloth'])for(const [index,part] of after[name].entries()){
    const from=before?.[name][index]??part,out=shown[name][index];
    for(let i=0;i<part.length;i++)out[i]=from[i]+t*(part[i]-from[i]);
  }
  return shown;
}
