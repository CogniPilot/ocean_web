import T from './vendor/three-browser.mjs';
import {sha256Hex} from './vendor/sha256.mjs';
import {installOrbit} from './onrt-orbit.mjs';
import {loadWreckCurrent} from './wreck-current.mjs';
import {loadHarborCurrent} from './harbor-current.mjs';
import {wreckSites} from './red-sea-sites.mjs';
import './bathymetry.js';

const bed=globalThis.harborBed;
const byId=id=>document.getElementById(id);
const canvas=byId('view'),status=byId('status'),controls=byId('controls'),mode=byId('mode'),depth=byId('depth');
const siteSelect=byId('site'),speedInput=byId('speed'),bearingInput=byId('bearing');
for(const site of wreckSites)siteSelect.append(new Option(site.name,site.id));
siteSelect.append(new Option('Offline recording','recording'));
const scene=new T.Scene(),camera=new T.PerspectiveCamera(42,1,.04,2000);
scene.background=new T.Color(0x081a23);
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
const seabed=new T.Mesh(new T.BufferGeometry(),new T.MeshStandardMaterial({color:0x31464a,side:T.DoubleSide}));
seabed.visible=false;scene.add(seabed);
let azimuth=-.85,elevation=.58,distance=30,extent=18,record,sample,request=0,offline,trialShowing=false;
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
byId('showGeometry').onchange=()=>{
  mesh.visible=byId('showGeometry').checked;
  seabed.visible=mesh.visible&&siteSelect.value!=='recording';draw();
};

function setStatus(text,error=false){status.textContent=text;status.dataset.error=String(error);}
function colorAt(speed,max,color){
  const position=T.MathUtils.clamp(speed/max,0,1)*3,i=Math.min(2,Math.floor(position));
  return color.copy(palette[i]).lerp(palette[i+1],position-i);
}
function drawVectors(){
  if(!record)return;
  const slice=mode.value==='slice';
  byId('sliceControl').hidden=!slice;
  const {coordinates:[xs,ys,zs],axes,spacingM,incidentSpeedMps}=record;
  const [nx,ny,nz]=[xs.length,ys.length,zs.length];
  const maxSpeed=1.5*Math.max(.01,incidentSpeedMps??1);
  byId('upperScale').textContent='≥ '+maxSpeed.toFixed(2)+' m/s';
  const selected=Number(depth.value);
  byId('elevation').textContent=zs[selected].toFixed(2)+' m';
  const lateral=slice?36:14,stepX=Math.max(1,Math.ceil(nx/lateral)),stepY=Math.max(1,Math.ceil(ny/lateral));
  const hullTop=mesh.geometry.boundingBox?.max.z;
  const top=!slice&&siteSelect.value!=='recording'&&Number.isFinite(hullTop)?
    Math.max(0,zs.findLastIndex(z=>z<=hullTop+2*spacingM)):nz-1;
  const levelCount=Math.min(top+1,5);
  const levels=slice?[selected]:Array.from({length:levelCount},(_,i)=>Math.round(i*top/Math.max(1,levelCount-1)));
  const positions=[],colors=[],p=new T.Vector3(),v=new T.Vector3(),tip=new T.Vector3(),cross=new T.Vector3();
  const left=new T.Vector3(),right=new T.Vector3(),up=new T.Vector3(0,0,1),east=new T.Vector3(1,0,0);
  const enu=new Float64Array(3),point=new Float64Array(3),color=new T.Color();
  const span=Math.min(stepX,stepY)*spacingM*.87;
  const segment=(from,to)=>{
    positions.push(from.x,from.y,from.z,to.x,to.y,to.z);
    colors.push(color.r,color.g,color.b,color.r,color.g,color.b);
  };
  for(const k of levels)for(let j=0;j<ny;j+=stepY)for(let i=0;i<nx;i+=stepX){
    const x=xs[i],y=ys[j],z=zs[k];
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

function worldPoint(axes,coordinates,out){
  for(let j=0;j<3;j++)out[j]=axes[0][j]*coordinates[0]+axes[1][j]*coordinates[1]+axes[2][j]*coordinates[2];
  return out;
}

const particleCapacity=120,particlePositions=new Float32Array(particleCapacity*3);
const particleGeometry=new T.BufferGeometry();
const particleVertices=new T.BufferAttribute(particlePositions,3).setUsage(T.DynamicDrawUsage);
particleGeometry.setAttribute('position',particleVertices);
const particles=new T.Points(particleGeometry,new T.PointsMaterial({color:0xaee9ff,size:.14,depthWrite:false}));
particles.frustumCulled=false;particles.visible=false;scene.add(particles);
let paths=[],traceStep=1,particleFrame;

function simulatePaths(){
  paths=[];
  if(!record||!byId('showParticles').checked||!(record.incidentSpeedMps>1e-5))return;
  const {coordinates,axes,spacingM,incidentSpeedMps}=record;
  const lo=coordinates.map(a=>a[0]),hi=coordinates.map(a=>a.at(-1));
  const span=hi.map((end,i)=>end-lo[i]),p=new Float64Array(3),v=new Float64Array(3);
  traceStep=spacingM*.17/incidentSpeedMps;
  const inView=point=>axes.every((axis,i)=>{
    const value=axis[0]*point[0]+axis[1]*point[1]+axis[2]*point[2];
    return value>=lo[i]&&value<=hi[i];
  });
  const spread=(i,f)=>(i*f)%1;
  for(let i=1;i<=particleCapacity;i++){
    worldPoint(axes,[lo[0]+span[0]*spread(i,.754877666),lo[1]+span[1]*spread(i,.569840291),
      lo[2]+span[2]*spread(i,.43804631)],p);
    const points=[];
    // Sample the recorded velocities once to build the visible tracer paths.
    for(let j=0;j<140&&inView(p)&&sample(p,v);j++){
      if(Math.hypot(v[0],v[1],v[2])<1e-5)break;
      points.push(p[0],p[1],p[2]);
      for(let axis=0;axis<3;axis++)p[axis]+=v[axis]*traceStep;
    }
    if(points.length>=9)paths.push(Float32Array.from(points));
  }
}

function animateParticles(at){
  particleFrame=undefined;
  if(!paths.length||!byId('showParticles').checked||document.hidden){particles.visible=false;draw();return;}
  for(const [i,path] of paths.entries()){
    const cycle=path.length/3-1;
    const time=(at*.012/traceStep+i*19.13)%cycle,step=Math.floor(time),blend=time-step;
    for(let axis=0;axis<3;axis++){
      const start=path[3*step+axis],end=path[3*(step+1)+axis];
      particlePositions[3*i+axis]=start+(end-start)*blend;
    }
  }
  particleGeometry.setDrawRange(0,paths.length);particleVertices.needsUpdate=true;
  particles.visible=true;draw();particleFrame=requestAnimationFrame(animateParticles);
}

function refreshParticles(){
  if(particleFrame!==undefined)cancelAnimationFrame(particleFrame);
  simulatePaths();animateParticles(performance.now());
}
byId('showParticles').onchange=refreshParticles;
document.addEventListener('visibilitychange',()=>{
  if(!document.hidden&&particleFrame===undefined&&paths.length)animateParticles(performance.now());
});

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

function showField(view,field,geometry,bedGeometry,description){
  record=view;sample=field;
  mesh.geometry.dispose();mesh.geometry=geometry??new T.BufferGeometry();
  geometry?.computeBoundingBox();
  seabed.geometry.dispose();seabed.geometry=bedGeometry??new T.BufferGeometry();
  const withGeometry=Boolean(geometry||bedGeometry);
  byId('geometryControl').hidden=!withGeometry;
  const visible=withGeometry&&byId('showGeometry').checked;
  mesh.visible=Boolean(visible&&geometry);seabed.visible=Boolean(visible&&bedGeometry);
  const {coordinates,axes}=record;
  const mid=coordinates.map(axis=>(axis[0]+axis.at(-1))/2);
  target.fromArray(worldPoint(axes,mid,new Float64Array(3)));
  extent=Math.max(1,...coordinates.map(axis=>axis.at(-1)-axis[0]));
  depth.max=String(coordinates[2].length-1);depth.value=String(Math.floor(coordinates[2].length/2));
  controls.hidden=false;
  byId('metadata').textContent=description;
  resetCamera();drawVectors();refreshParticles();
}

const worldAxes=[[1,0,0],[0,1,0],[0,0,1]];
const wreckMeshes=new Map();
async function wreckMesh(site){
  if(!wreckMeshes.has(site.id))wreckMeshes.set(site.id,fetch(new URL(
    './assets/red-sea/'+site.id+'/collision.json',import.meta.url)).then(response=>{
    if(!response.ok)throw Error(site.name+' mesh could not be loaded.');
    return response.json();
  }).catch(error=>{wreckMeshes.delete(site.id);throw error;}));
  const {positions,indices}=await wreckMeshes.get(site.id);
  const geometry=new T.BufferGeometry();
  geometry.setAttribute('position',new T.Float32BufferAttribute(positions,3));
  geometry.setIndex(indices);geometry.computeVertexNormals();
  geometry.translate(site.east,site.north,bed.height(site.east,site.north)-site.burial);
  return geometry;
}

function seabedMesh(coordinates,axes=worldAxes){
  const [xs,ys]=coordinates;
  const width=xs.at(-1)-xs[0],height=ys.at(-1)-ys[0];
  const geometry=new T.PlaneGeometry(width,height,Math.ceil(width/2),Math.ceil(height/2));
  geometry.translate(xs[0]+width/2,ys[0]+height/2,0);
  const position=geometry.getAttribute('position');
  for(let i=0;i<position.count;i++){
    const x=position.getX(i),y=position.getY(i);
    const east=axes[0][0]*x+axes[1][0]*y,north=axes[0][1]*x+axes[1][1]*y;
    position.setXYZ(i,east,north,bed.surfaceHeight(east,north));
  }
  geometry.computeVertexNormals();
  return geometry;
}

async function showSelection(refresh=false){
  const token=++request;
  trialShowing=false;
  updateSolveButton();
  if(siteSelect.value==='recording'){
    if(offline)offline();
    else{controls.hidden=true;arrows.visible=mesh.visible=seabed.visible=false;record=undefined;refreshParticles();
      setStatus('Choose the three files from an offline CFD recording.');}
    return;
  }
  const site=wreckSites.find(value=>value.id===siteSelect.value);
  setStatus('Loading '+site.name+' current…');
  try{
    const [field,geometry]=await Promise.all([loadHarborCurrent({refresh}),wreckMesh(site)]);
    if(token!==request){geometry.dispose();return;}
    const xSpan=site.halfLength+9,ySpan=site.halfBeam+12;
    const bottom=bed.height(site.east,site.north);
    const bounds=[[site.east-xSpan,site.east+xSpan],[site.north-ySpan,site.north+ySpan],[bottom,-.01]];
    const coordinates=bounds.map(([lo,hi],axis)=>{
      const points=field.centers?.[axis].filter(value=>lo<=value&&value<=hi);
      return points?.length>=2?points:[lo,hi];
    });
    const spacingM=Math.min(...coordinates.flatMap(axis=>axis.slice(1).map((value,i)=>value-axis[i])));
    const [east,north,up]=field.incident,speed=Math.hypot(east,north,up);
    const bearing=(Math.atan2(east,north)*180/Math.PI+360)%360;
    if(!speedInput.value||refresh)speedInput.value=String(Number(speed.toFixed(5)));
    if(!bearingInput.value||refresh)bearingInput.value=String(Number(bearing.toFixed(2)));
    arrows.visible=true;
    const incident=speed?' · '+speed.toFixed(3)+' m/s toward '+bearing.toFixed(1)+'°T':' · Calm';
    const description=(field.key?'Precomputed harbor field':'Calm water')+incident+
      (field.key?' · '+coordinates.map(axis=>axis.length).join(' × ')+' cells shown':'');
    showField({coordinates,axes:worldAxes,spacingM,incidentSpeedMps:speed},field.sample,
      geometry,seabedMesh(coordinates),description);
    setStatus(site.name+' · Simulator current');
  }catch(error){if(token===request)setStatus(error.message,true);}
}
siteSelect.onchange=()=>{
  updateSolveButton();
  void showSelection();
};

function recordedCoordinates({dimensions,firstCenter,spacingM}){
  return dimensions.map((count,axis)=>Array.from({length:count},(_,i)=>firstCenter[axis]+i*spacingM));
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
    const {dimensions:d,spacingM:dx,axes,incidentSpeedMps,bearingTrueDeg}=next;
    const coordinates=recordedCoordinates(next);
    const inlet=Number.isFinite(incidentSpeedMps)&&Number.isFinite(bearingTrueDeg)?
      ' · '+incidentSpeedMps.toFixed(2)+' m/s toward '+bearingTrueDeg.toFixed(0)+'°T':'';
    offline=()=>{
      arrows.visible=true;
      showField({coordinates,axes,spacingM:dx,incidentSpeedMps},field,bytes?stlGeometry(bytes):null,null,
        'Offline CFD · '+d.join(' × ')+' cells · '+dx+' m spacing'+inlet);
      setStatus((next.geometry??'Recording')+' · Converged');
    };
    siteSelect.value='recording';trialShowing=false;updateSolveButton();offline();
  }catch(error){
    if(token===request)setStatus(error.message,true);
  }
};

const endpoint=new URL('./api/harbor-current',import.meta.url),recalculate=byId('recalculate'),solverStatus=byId('solverStatus');
const solver=byId('solver'),toggleTrial=byId('toggleTrial');
let capabilities={};
function updateSolveButton(){
  recalculate.disabled=capabilities.state==='running'||(solver.value==='rumoca'?
    !capabilities.wreckEnabled||siteSelect.value==='recording':!capabilities.enabled);
  toggleTrial.hidden=!trialShowing&&!(capabilities.state==='ready'&&capabilities.solver==='rumoca'&&
    capabilities.site===siteSelect.value);
  toggleTrial.textContent=trialShowing?'Show simulator current':'Show Rumoca result';
}
solver.onchange=updateSolveButton;
toggleTrial.onclick=()=>{
  if(trialShowing)void showSelection();
  else showWreckTrial(capabilities).catch(error=>setStatus(error.message,true));
};

async function showWreckTrial(result){
  const token=++request,site=wreckSites.find(site=>site.id===result.site);
  const url=new URL(result.manifest,import.meta.url);
  const fetchRecording=(url)=>fetch(url,{cache:'no-store'});
  const [response,field]=await Promise.all([
    fetchRecording(url),loadWreckCurrent(url,result.geometrySha256,sha256Hex,fetchRecording),
  ]);
  const data=await response.json();
  if(token!==request)return;
  const {axes,spacingM,incidentSpeedMps,bearingTrueDeg}=data;
  const coordinates=recordedCoordinates(data);
  const geometry=await wreckMesh(site);
  if(token!==request){geometry.dispose();return;}
  speedInput.value=incidentSpeedMps;bearingInput.value=bearingTrueDeg;
  showField({coordinates,axes,spacingM,incidentSpeedMps},field,
    geometry,seabedMesh(coordinates,axes),
    `Rumoca GPU trial · ${spacingM} m cells · ${incidentSpeedMps.toFixed(3)} m/s toward ${bearingTrueDeg.toFixed(1)}°T`);
  trialShowing=true;updateSolveButton();
  setStatus(site.name+' · Rumoca CFD result');
}

async function solverState(initial=false){
  try{
    const response=await fetch(endpoint,{cache:'no-store'});
    const result=await response.json();
    capabilities=result;
    solver.options[0].disabled=!result.wreckEnabled;
    solver.options[1].disabled=!result.enabled;
    if(initial&&!result.wreckEnabled&&result.enabled)solver.value='harbor';
    updateSolveButton();
    if(!result.enabled&&!result.wreckEnabled){solverStatus.textContent='Start the local simulator with a current solver enabled.';return;}
    if(result.state==='running'){
      solverStatus.textContent=result.progress??'Preparing the solver. The current field remains available.';
      setTimeout(solverState,1500);
    }else if(result.state==='ready'){
      if(result.solver==='rumoca'){
        const timing=result.seconds?' in '+result.seconds+' s':'';
        solverStatus.textContent='Rumoca trial converged'+timing+'. The simulator still uses the published harbor field.';
        if(!initial&&siteSelect.value===result.site)await showWreckTrial(result);
      }else{
        solverStatus.textContent='Field published. Reload simulator tabs to use it.';
        if(!initial){
          if(siteSelect.value==='recording')await loadHarborCurrent({refresh:true});
          else await showSelection(true);
        }
      }
    }else if(result.state==='failed'){
      solverStatus.textContent='Solve failed. '+(result.message?.split('\n').at(-1)??'');
    }
  }catch(error){
    solverStatus.textContent=capabilities.wreckEnabled||capabilities.enabled?
      error.message:'Recalculation is available from the local simulator.';
  }
}
byId('solve').onsubmit=async event=>{
  event.preventDefault();recalculate.disabled=true;
  try{
    const response=await fetch(endpoint,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({speed:speedInput.valueAsNumber,bearing:bearingInput.valueAsNumber,
        solver:solver.value,site:siteSelect.value})});
    if(!response.ok)throw Error((await response.json()).error??'Unable to start solve.');
    await solverState();
  }catch(error){solverStatus.textContent=error.message;recalculate.disabled=false;}
};
void showSelection();
void solverState(true);
