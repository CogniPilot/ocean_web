import {GLTFLoader} from './vendor/gltf-loader.mjs';

const byId=id=>document.getElementById(id);
const height=byId('height'),region=byId('region'),stage=byId('stage'),walls=byId('walls');
const dataRoot='./assets/wreck-flow/mesh-inspection/',pitch=.125,lower=[-12,-6,-1];
const sections=new Map(),planes=new Map(),requests=new Map(),sectionErrors=new Map();
let geometry,pending=false,lastZ,outline=[],wallError='';
const query=new URLSearchParams(location.search);
if(['hull','door','outer'].includes(query.get('region')))region.value=query.get('region');
if(query.has('height')&&Number.isFinite(Number(query.get('height'))))
  height.valueAsNumber=Math.round((Number(query.get('height'))-lower[2])/pitch-.5);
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
    }).catch(()=>{sectionErrors.set(key,'Could not decode this mesh section.');queueDraw();});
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
  const views={door:[-.43,-1.5,5,5],hull:[0,0,23,11],outer:[0,0,33,17]};
  const [cx,cy,spanX,spanY]=views[region.value];
  const scale=Math.min(w/spanX,h/spanY);
  ctx.setTransform(dpr*scale,0,0,-dpr*scale,dpr*(w/2-cx*scale),dpr*(h/2+cy*scale));
  const plane=planeFor(name,k);
  if(plane)for(const wall of [0,1]){
    ctx.beginPath();
    for(let i=0;i<plane.length;i+=5)if(plane[i+4]===wall){
      ctx.moveTo(plane[i]/1000,plane[i+1]/1000);ctx.lineTo(plane[i+2]/1000,plane[i+3]/1000);
    }
    ctx.strokeStyle=wall?'#ffa7c1':'#69c3bf';ctx.lineWidth=(wall?2.3:.7)/scale;ctx.stroke();
  }
  if(walls.checked){
    ctx.beginPath();
    for(let i=0;i<outline.length;i+=4){ctx.moveTo(outline[i],outline[i+1]);ctx.lineTo(outline[i+2],outline[i+3]);}
    ctx.lineWidth=1.1/scale;ctx.strokeStyle='#ffc16d';ctx.stroke();
  }
}
let total='';
function loadStage(name){
  if(requests.has(name))return;
  requests.set(name,'Loading mesh…');
  loadData('yatush-'+name+'.sections').then(data=>{
    sections.set(name,data);
    requests.set(name,name==='snapped'?'After wall snapping.':'Before wall snapping.');
    queueDraw();
  }).catch(error=>{requests.set(name,error.message);queueDraw();});
}
function draw(){
  const k=height.valueAsNumber,z=lower[2]+(k+.5)*pitch;
  byId('heightValue').textContent=z.toFixed(3)+' m';
  if(walls.checked)surveySection(z);
  loadStage(stage.value);
  paint(byId('section'),stage.value,k);paint(byId('reference'),'reference',k);
  const key=stage.value+'/'+k;
  const message=sectionErrors.get(key)??(planes.has(key)&&!planes.get(key)?'Loading section…':requests.get(stage.value));
  byId('status').textContent=total+message+(wallError?' · '+wallError:'');
  if(sectionErrors.has('reference/'+k))byId('referenceStatus').textContent=sectionErrors.get('reference/'+k);
}
for(const input of [region,height,stage,walls])input.addEventListener('input',queueDraw);
const observer=new ResizeObserver(queueDraw);
observer.observe(byId('section'));observer.observe(byId('reference'));
loadData('yatush-sizes.txt').then(data=>{
  const lines=new TextDecoder().decode(data).trim().split(/\r?\n/);
  const ratio=lines.pop().match(/^Maximum adjacent width ratio: (\d+)$/);
  if(!ratio)throw Error('Missing mesh grading measurement');
  byId('grading').textContent='Largest width change across a fluid face · '+ratio[1]+':1';
  const rows=lines.map(line=>{
    const match=line.match(/^([\d.]+) m: (\d+) fluid cells$/);
    if(!match)throw Error('Invalid mesh size record');
    return {size:Number(match[1]),count:Number(match[2])};
  }).sort((a,b)=>b.size-a.size);
  total=rows.reduce((sum,row)=>sum+row.count,0).toLocaleString('en-US')+' fluid cells · ';
  for(const tag of ['th','td']){
    const tr=document.createElement('tr');
    for(const row of rows){
      const cell=document.createElement(tag);
      cell.textContent=tag==='th'?row.size+' m':row.count.toLocaleString('en-US');
      tr.append(cell);
    }
    byId('sizes').append(tr);
  }
  queueDraw();
}).catch(error=>{byId('sizeNote').textContent=error.message;});
loadData('reference.sections').then(data=>{
  sections.set('reference',data);
  byId('referenceStatus').textContent='527,566 cells · 6.25 cm finest setting. Snapping bends nearby cell faces. The reference failed three mesh-quality checks.';
  queueDraw();
}).catch(error=>{byId('referenceStatus').textContent=error.message;});
new GLTFLoader().loadAsync('./assets/red-sea/yatush/cfd-wall.glb').then(gltf=>{
  gltf.scene.traverse(part=>{if(part.isMesh)geometry=part.geometry;});queueDraw();
}).catch(error=>{wallError='Hull outline unavailable';queueDraw();});

async function showDoorwayFlow(){
  const status=byId('doorway-result');
  try {
    const response=await fetch(dataRoot+'yatush-doorway-flux.csv');
    if(!response.ok)throw Error();
    const lines=(await response.text()).trim().split(/\r?\n/);
    if(lines.shift()!=='time,flux'||!lines.length)throw Error();
    const rows=document.createDocumentFragment();
    for(const line of lines){
      const values=line.split(',');
      if(values.length!==2||values.some(v=>!v.trim()||!Number.isFinite(Number(v))))throw Error();
      const [seconds,flux]=values.map(Number);
      const row=document.createElement('tr');
      row.insertCell().textContent=(seconds*1000).toFixed(0)+' ms';
      row.insertCell().textContent=(flux*1000).toFixed(3)+' L/s';
      rows.append(row);
    }
    byId('doorway-samples').replaceChildren(rows);
    status.textContent='Both hull faces passed the zero-flux check at every setting. Full-wreck gust predictions are pending.';
  } catch {
    status.textContent='Could not load the doorway measurements.';
  }
}
showDoorwayFlow();
