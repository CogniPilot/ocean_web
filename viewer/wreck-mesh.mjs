import {GLTFLoader} from './vendor/gltf-loader.mjs';

const byId=id=>document.getElementById(id);
const height=byId('height'),region=byId('region'),stage=byId('stage'),walls=byId('walls');
const dataRoot='./assets/wreck-flow/mesh-inspection/',pitch=.125,lower=[-12,-6,-1];
const sections=new Map(),planes=new Map();
let leaves,geometry,pending=false,lastZ,outline=[],wallError='';
if(new URLSearchParams(location.search).get('region')==='door')region.value='door';
function queueDraw(){
  if(pending)return;
  pending=true;
  requestAnimationFrame(()=>{pending=false;draw();});
}
async function loadData(file){
  const response=await fetch(dataRoot+file);
  if(!response.ok)throw Error('Could not load '+file);
  return response.arrayBuffer();
}
function planeFor(name,k){
  const archive=sections.get(name);
  if(!archive)return;
  const key=name+'/'+k;
  if(!planes.has(key)){
    planes.set(key,null);
    const header=new DataView(archive),lo=header.getUint32(k*4,true),hi=header.getUint32(k*4+4,true);
    const stream=new Blob([archive.slice(lo,hi)]).stream().pipeThrough(new DecompressionStream('gzip'));
    new Response(stream).arrayBuffer().then(bytes=>{
      planes.set(key,new Int16Array(bytes));queueDraw();
    }).catch(()=>{byId(name==='reference'?'referenceStatus':'status').textContent='Could not decode the selected mesh section.';});
  }
  return planes.get(key);
}
function surveySection(z){
  if(z===lastZ||!geometry)return;
  lastZ=z;outline=[];
  const vertex=geometry.getAttribute('position').array,faces=geometry.index.array;
  for(let f=0;f<faces.length;f+=3){
    for(let j=0;j<3;j++){
      // glTF is Y-up. Survey north is negative glTF Z.
      const a=3*faces[f+j],b=3*faces[f+(j+1)%3];
      if((vertex[a+1]>z)===(vertex[b+1]>z))continue;
      const t=(z-vertex[a+1])/(vertex[b+1]-vertex[a+1]);
      outline.push(vertex[a]+t*(vertex[b]-vertex[a]),-vertex[a+2]-t*(vertex[b+2]-vertex[a+2]));
    }
  }
}
function paint(canvas,name,k){
  const ctx=canvas.getContext('2d'),w=canvas.clientWidth,h=canvas.clientHeight,dpr=Math.min(2,devicePixelRatio);
  canvas.width=Math.round(w*dpr);canvas.height=Math.round(h*dpr);
  const [cx,cy,spanX,spanY]=region.value==='door'?[-.43,-1.5,5,5]:[0,0,23,11];
  const scale=Math.min(w/spanX,h/spanY);
  ctx.setTransform(dpr*scale,0,0,-dpr*scale,dpr*(w/2-cx*scale),dpr*(h/2+cy*scale));
  if(name==='initial'&&leaves){
    ctx.lineWidth=.7/scale;ctx.strokeStyle='#69c3bf';ctx.beginPath();
    for(let i=0;i<leaves.length;i+=4){
      const s=leaves[i+3],first=leaves[i+2];
      if(first<=k&&k<first+s)ctx.rect(lower[0]+leaves[i]*pitch,lower[1]+leaves[i+1]*pitch,s*pitch,s*pitch);
    }
    ctx.stroke();
  }else{
    const plane=planeFor(name,k);
    if(plane)for(const wall of [0,1]){
      ctx.beginPath();
      for(let i=0;i<plane.length;i+=5)if(plane[i+4]===wall){
        ctx.moveTo(plane[i]/1000,plane[i+1]/1000);ctx.lineTo(plane[i+2]/1000,plane[i+3]/1000);
      }
      ctx.strokeStyle=wall?'#ffa7c1':'#69c3bf';ctx.lineWidth=(wall?2.3:.7)/scale;ctx.stroke();
    }
  }
  if(walls.checked){
    ctx.beginPath();
    for(let i=0;i<outline.length;i+=4){ctx.moveTo(outline[i],outline[i+1]);ctx.lineTo(outline[i+2],outline[i+3]);}
    ctx.lineWidth=1.1/scale;ctx.strokeStyle='#ffc16d';ctx.stroke();
  }
}
const captions={initial:'93,109 cells · 12.5 cm finest · Before wall snapping.'};
function draw(){
  const k=height.valueAsNumber,z=lower[2]+(k+.5)*pitch;
  byId('heightValue').textContent=z.toFixed(3)+' m';
  if(walls.checked)surveySection(z);
  paint(byId('section'),stage.value,k);paint(byId('reference'),'reference',k);
  if(leaves)byId('status').textContent=captions[stage.value]+(wallError?' · '+wallError:'');
}
for(const input of [region,height,stage,walls])input.addEventListener('input',queueDraw);
const observer=new ResizeObserver(queueDraw);
observer.observe(byId('section'));observer.observe(byId('reference'));
loadData('yatush-leaves.u8').then(data=>{leaves=new Uint8Array(data);queueDraw();}).catch(error=>{byId('status').textContent=error.message;});
loadData('reference.sections').then(data=>{
  sections.set('reference',data);
  byId('referenceStatus').textContent='527,566 cells · 6.25 cm finest setting. Failed skewness, determinant and concavity checks.';
  queueDraw();
}).catch(error=>{byId('referenceStatus').textContent=error.message;});
new GLTFLoader().loadAsync('./assets/red-sea/yatush/cfd-wall.glb').then(gltf=>{
  gltf.scene.traverse(part=>{if(part.isMesh)geometry=part.geometry;});queueDraw();
}).catch(error=>{wallError='Hull outline unavailable';queueDraw();});
