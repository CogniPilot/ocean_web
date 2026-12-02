import T from './vendor/three-browser.mjs';
import {sha256Hex} from './vendor/sha256.mjs';
import {installOrbit} from './onrt-orbit.mjs';
import {loadWreckCurrent} from './wreck-current.mjs';

const byId=id=>document.getElementById(id);
const canvas=byId('view'),status=byId('status'),controls=byId('controls'),mode=byId('mode'),depth=byId('depth');
const scene=new T.Scene(),camera=new T.PerspectiveCamera(42,1,.04,2000);
const renderer=new T.WebGLRenderer({canvas,antialias:true});
renderer.setPixelRatio(Math.min(1.5,devicePixelRatio));
renderer.setClearColor(0x081a23);
camera.up.set(0,0,1);
scene.add(new T.HemisphereLight(0xcaf4ff,0x63818a,2.1));
const sun=new T.DirectionalLight(0xffede1,2.2);
sun.position.set(7,-4,12);scene.add(sun);
const arrows=new T.LineSegments(new T.BufferGeometry(),new T.LineBasicMaterial({vertexColors:true}));
scene.add(arrows);
const mesh=new T.Mesh(new T.BufferGeometry(),new T.MeshStandardMaterial({
  color:0x858e91,side:T.DoubleSide,transparent:true,opacity:.43,depthWrite:false,roughness:1,
}));
mesh.renderOrder=1;mesh.visible=false;scene.add(mesh);
const target=new T.Vector3(),offset=new T.Vector3();
let azimuth=-.85,elevation=.58,distance=30,extent=18,record,sample,request=0;
const palette=[0x2055a9,0x20ddd0,0xffde67,0xef5b4d].map(hex=>new T.Color(hex));

function draw(){
  const level=distance*Math.cos(elevation);
  const focus=target.clone().add(offset);
  camera.position.set(level*Math.cos(azimuth),level*Math.sin(azimuth),distance*Math.sin(elevation)).add(focus);
  camera.lookAt(focus);renderer.render(scene,camera);
}
function resetCamera(){
  azimuth=-.85;elevation=.58;distance=extent*1.5;offset.set(0,0,0);draw();
}
installOrbit(canvas,camera,offset,()=>distance,(x,y)=>{
  azimuth+=x*.006;elevation=T.MathUtils.clamp(elevation+y*.005,-1.45,1.45);
},factor=>{distance=T.MathUtils.clamp(distance*factor,extent*.12,extent*12);},draw);
new ResizeObserver(()=>{
  const {clientWidth:w,clientHeight:h}=canvas;
  if(!w||!h)return;
  renderer.setSize(w,h,false);camera.aspect=w/h;camera.updateProjectionMatrix();draw();
}).observe(canvas.parentElement);
byId('reset').onclick=resetCamera;
byId('showGeometry').onchange=()=>{mesh.visible=byId('showGeometry').checked;draw();};

function setStatus(text,error=false){status.textContent=text;status.dataset.error=String(error);}
function colorAt(speed,max,color){
  const position=T.MathUtils.clamp(speed/max,0,1)*3,i=Math.min(2,Math.floor(position));
  return color.copy(palette[i]).lerp(palette[i+1],position-i);
}
function drawVectors(){
  if(!record)return;
  const slice=mode.value==='slice';
  byId('sliceControl').hidden=!slice;
  const {dimensions:[nx,ny,nz],axes,firstCenter,spacingM,incidentSpeedMps}=record;
  const maxSpeed=1.5*Math.max(.01,incidentSpeedMps??1);
  byId('upperScale').textContent='≥ '+maxSpeed.toFixed(2)+' m/s';
  const selected=Number(depth.value),minimumZ=firstCenter[2];
  byId('elevation').textContent=(minimumZ+selected*spacingM).toFixed(2)+' m';
  const lateral=slice?36:18,stepX=Math.max(1,Math.ceil(nx/lateral)),stepY=Math.max(1,Math.ceil(ny/lateral));
  const levels=slice?[selected]:Array.from({length:Math.min(nz,8)},(_,i)=>Math.round(i*(nz-1)/(Math.min(nz,8)-1)));
  const positions=[],colors=[],p=new T.Vector3(),v=new T.Vector3(),tip=new T.Vector3(),cross=new T.Vector3();
  const left=new T.Vector3(),right=new T.Vector3(),up=new T.Vector3(0,0,1),east=new T.Vector3(1,0,0);
  const enu=new Float64Array(3),point=new Float64Array(3),color=new T.Color();
  const span=Math.min(stepX,stepY)*spacingM*.87;
  const segment=(from,to)=>{
    positions.push(from.x,from.y,from.z,to.x,to.y,to.z);
    colors.push(color.r,color.g,color.b,color.r,color.g,color.b);
  };
  for(const k of levels)for(let j=0;j<ny;j+=stepY)for(let i=0;i<nx;i+=stepX){
    const x=firstCenter[0]+i*spacingM,y=firstCenter[1]+j*spacingM,z=minimumZ+k*spacingM;
    p.set(axes[0][0]*x+axes[1][0]*y+axes[2][0]*z,axes[0][1]*x+axes[1][1]*y+axes[2][1]*z,
      axes[0][2]*x+axes[1][2]*y+axes[2][2]*z);
    if(!sample(p.toArray(point),enu))continue;
    v.fromArray(enu);
    const speed=v.length();
    if(speed<1e-5)continue;
    colorAt(speed,maxSpeed,color);
    v.divideScalar(speed);
    const length=span*Math.min(1,Math.max(.12,speed/maxSpeed));
    tip.copy(p).addScaledVector(v,length);
    cross.crossVectors(v,Math.abs(v.z)>.9?east:up).normalize();
    left.copy(tip).addScaledVector(v,-length*.27).addScaledVector(cross,length*.14);
    right.copy(tip).addScaledVector(v,-length*.27).addScaledVector(cross,-length*.14);
    segment(p,tip);segment(tip,left);segment(tip,right);
  }
  const geometry=new T.BufferGeometry();
  geometry.setAttribute('position',new T.Float32BufferAttribute(positions,3));
  geometry.setAttribute('color',new T.Float32BufferAttribute(colors,3));
  arrows.geometry.dispose();arrows.geometry=geometry;draw();
}
mode.onchange=depth.oninput=drawVectors;

function stlGeometry(bytes){
  const view=new DataView(bytes);
  let vertices;
  if(bytes.byteLength>=84 && 84+50*view.getUint32(80,true)===bytes.byteLength){
    const faces=view.getUint32(80,true);
    vertices=new Float32Array(9*faces);
    for(let i=0;i<faces;i++)for(let j=0;j<9;j++)vertices[9*i+j]=view.getFloat32(96+50*i+4*j,true);
  }else{
    const matches=new TextDecoder().decode(bytes).matchAll(/^\s*vertex\s+(\S+)\s+(\S+)\s+(\S+)\s*$/gm);
    vertices=Float32Array.from(Array.from(matches,match=>match.slice(1).map(Number)).flat());
  }
  if(!vertices.length||vertices.length%9||vertices.some(value=>!Number.isFinite(value)))throw Error('Invalid STL geometry');
  const geometry=new T.BufferGeometry();
  geometry.setAttribute('position',new T.BufferAttribute(vertices,3));geometry.computeVertexNormals();
  return geometry;
}

byId('recording').onchange=async event=>{
  const token=++request,files=new Map(Array.from(event.target.files,file=>[file.name,file]));
  const manifest=files.get('field.json');
  if(!manifest)return setStatus('Select field.json together with its two binary files.',true);
  setStatus('Checking recording…');
  try{
    const next=JSON.parse(await manifest.text()),geometryFile=files.get(next.geometry);
    const bytes=geometryFile?await geometryFile.arrayBuffer():null;
    const geometryHash=bytes?await sha256Hex(bytes):next.geometrySha256;
    const load=async url=>{const file=files.get(url.pathname.slice(1));return file?new Response(file):new Response(null,{status:404});};
    const field=await loadWreckCurrent(new URL('https://recording.invalid/field.json'),geometryHash,sha256Hex,load);
    if(token!==request)return;
    const geometry=bytes?stlGeometry(bytes):new T.BufferGeometry();
    mesh.geometry.dispose();mesh.geometry=geometry;
    byId('geometryControl').hidden=!bytes;mesh.visible=Boolean(bytes&&byId('showGeometry').checked);
    record=next;sample=field;
    const {dimensions:d,spacingM:dx,axes,firstCenter}=record;
    const mid=d.map((count,axis)=>firstCenter[axis]+dx*(count-1)/2);
    target.set(...[0,1,2].map(axis=>mid.reduce((sum,value,i)=>sum+value*axes[i][axis],0)));
    extent=dx*Math.max(...d);
    depth.max=String(d[2]-1);depth.value=String(Math.floor(d[2]/2));
    controls.hidden=false;
    const inlet=Number.isFinite(record.incidentSpeedMps)&&Number.isFinite(record.bearingTrueDeg)?
      ' · '+record.incidentSpeedMps.toFixed(2)+' m/s toward '+record.bearingTrueDeg.toFixed(0)+'°T':'';
    byId('metadata').textContent=d.join(' × ')+' cells · '+dx+' m spacing'+inlet;
    setStatus((record.geometry??'Recording')+' · Converged');
    resetCamera();drawVectors();
  }catch(error){
    if(token===request)setStatus(error.message,true);
  }
};
