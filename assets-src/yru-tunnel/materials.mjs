// node assets-src/yru-tunnel/materials.mjs /path/to/imagegen-atlas.png [sail-laminate.png]
import {execFileSync} from 'node:child_process';
import {mkdirSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const [source,sailSource]=process.argv.slice(2);
if(!source)throw Error('Pass the ImageGen material atlas');
const output=fileURLToPath(new URL('../../viewer/assets/yru-tunnel/materials/',import.meta.url));
mkdirSync(output,{recursive:true});
function decode(path){
  const [width,height]=execFileSync('ffprobe',['-v','error','-select_streams','v:0','-show_entries','stream=width,height',
    '-of','csv=p=0:s=x',path],{encoding:'utf8'}).trim().split('x').map(Number);
  const rgb=execFileSync('ffmpeg',['-v','error','-i',path,'-frames:v','1','-pix_fmt','rgb24','-f','rawvideo','-'],{maxBuffer:width*height*4});
  return {width,height,rgb};
}
const atlas=decode(source),sailTile=sailSource&&decode(sailSource);
const size=512, margin=24;
const finishes=[['floor',0,0,.77,.16],['wood',1,0,.68,.13],['sail',0,1,.61,.12],['beam',1,1,.52,.16]];
const wrap=value=>(value+size)%size;
const encode=(data,name,lossless)=>execFileSync('ffmpeg',['-v','error','-y','-f','rawvideo',
  '-pix_fmt','rgb24','-s',`${size}x${size}`,'-i','-','-frames:v','1','-c:v','libwebp',
  '-lossless',String(Number(lossless)),'-quality',lossless?'100':'86',`${output}${name}.webp`],{input:data});

function seam(position){
  const distance=Math.min(position,size-1-position);
  if(distance>=margin)return [[position,1]];
  const t=distance/margin, reflected=.5*(1-t*t*(3-2*t));
  return [[position,1-reflected],[size-1-position,reflected]];
}

for(const [name,column,row,roughness,relief] of finishes){
  const dedicated=sailTile&&name==='sail';
  const {width,height,rgb}=dedicated?sailTile:atlas;
  const left=Math.floor(width*(dedicated?.5:(column+.5)/2)-size/2);
  const top=Math.floor(height*(dedicated?.5:(row+.5)/2)-size/2);
  const base=Buffer.alloc(3*size*size);
  const luminance=new Float32Array(size*size);
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const p=3*(y*size+x),red=new Float64Array(3);
    for(const [u,wu] of seam(x))for(const [v,wv] of seam(y)){
      const i=3*((top+v)*width+left+u);
      for(let channel=0;channel<3;channel++)red[channel]+=rgb[i+channel]*wu*wv;
    }
    for(let channel=0;channel<3;channel++)base[p+channel]=Math.round(red[channel]);
    luminance[y*size+x]=(.2126*red[0]+.7152*red[1]+.0722*red[2])/255;
  }
  const at=(x,y)=>luminance[wrap(y)*size+wrap(x)];
  const normal=Buffer.alloc(base.length),rough=Buffer.alloc(base.length);
  for(let y=0;y<size;y++)for(let x=0;x<size;x++){
    const p=3*(y*size+x);
    const dx=6*relief*(at(x-1,y)-at(x+1,y)),dy=6*relief*(at(x,y+1)-at(x,y-1));
    const length=Math.hypot(dx,dy,1);
    [dx,dy,1].forEach((value,channel)=>{normal[p+channel]=Math.round(127.5*(1+value/length));});
    const local=at(x,y)-.25*(at(x-3,y)+at(x+3,y)+at(x,y-3)+at(x,y+3));
    rough.fill(Math.round(255*Math.max(0,Math.min(1,roughness-1.8*local))),p,p+3);
  }
  encode(base,`${name}-base`,false);
  encode(normal,`${name}-normal`,true);
  encode(rough,`${name}-roughness`,true);
}
