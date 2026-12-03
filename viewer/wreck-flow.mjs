import T from './vendor/three-browser.mjs';
import {flowParticleMaterial} from './wreck-particle-material.mjs';
import {GLTFLoader} from './vendor/gltf-loader.mjs';
import {sha256Hex} from './vendor/sha256.mjs';
import {installOrbit} from './onrt-orbit.mjs';
import {loadWreckCurrent} from './wreck-current.mjs';
import {loadHarborCurrent} from './harbor-current.mjs';
import {releaseWreck,wreckSites} from './red-sea-sites.mjs';
import './bathymetry.js';

const bed=globalThis.harborBed;
const byId=id=>document.getElementById(id);
const canvas=byId('view'),status=byId('status'),controls=byId('controls'),mode=byId('mode');
const siteSelect=byId('site');
const velocityMode=byId('velocityMode'),exportDelta=byId('exportDelta');
for(const site of wreckSites)siteSelect.append(new Option(site.name,site.id));
siteSelect.append(new Option('Offline recording','recording'));
const scene=new T.Scene(),camera=new T.PerspectiveCamera(42,1,.04,2000);
scene.background=new T.Color(0x081a23);
const renderer=new T.WebGLRenderer({canvas,antialias:true});
renderer.setPixelRatio(Math.min(1.5,devicePixelRatio));
renderer.localClippingEnabled=true;
renderer.setClearColor(0x081a23);
camera.up.set(0,0,1);
scene.add(new T.HemisphereLight(0xcaf4ff,0x63818a,2.1));
const sun=new T.DirectionalLight(0xffede1,2.2);
sun.position.set(7,-4,12);scene.add(sun);
const arrows=new T.LineSegments(new T.BufferGeometry(),new T.LineBasicMaterial({vertexColors:true}));
scene.add(arrows);
const sliceColors=new T.Mesh(new T.BufferGeometry(),new T.MeshBasicMaterial({
  vertexColors:true,side:T.DoubleSide,transparent:true,opacity:.72,depthWrite:false,
}));
scene.add(sliceColors);
const streamlines=new T.LineSegments(new T.BufferGeometry(),new T.LineBasicMaterial({
  vertexColors:true,transparent:true,opacity:.85,depthWrite:false,
}));
const cellGrid=new T.LineSegments(new T.BufferGeometry(),new T.LineBasicMaterial({
  vertexColors:true,transparent:true,opacity:.35,depthWrite:false,
}));
streamlines.visible=cellGrid.visible=false;
scene.add(streamlines,cellGrid);
const mesh=new T.Mesh(new T.BufferGeometry(),new T.MeshStandardMaterial({
  color:0x858e91,side:T.DoubleSide,transparent:true,opacity:.43,depthWrite:false,roughness:1,
}));
mesh.renderOrder=1;mesh.visible=false;scene.add(mesh);
const target=new T.Vector3(),offset=new T.Vector3();
const slicePlane=new T.Plane(new T.Vector3(0,0,-1));
const sliceInputs=['sliceEast','sliceNorth','sliceUp','sliceAzimuth','sliceTilt'].map(byId);
const currentInputs=['currentSpeed','currentBearing'].map(byId);
function showValue(input,unit,precision){
  byId(input.id+'Value').textContent=input.valueAsNumber.toFixed(precision)+unit;
}
for(const [index,input] of currentInputs.entries()){
  const update=()=>showValue(input,index?'°T':' m/s',index?0:2);
  input.oninput=update;update();
}
const selectionMarker=new T.Mesh(new T.SphereGeometry(.15,12,8),new T.MeshBasicMaterial({color:0x70f8dc,depthTest:false}));
selectionMarker.visible=false;selectionMarker.renderOrder=2;scene.add(selectionMarker);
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
},factor=>{distance=T.MathUtils.clamp(distance*factor,.15,extent*12);},draw);
new ResizeObserver(()=>{
  const {clientWidth:w,clientHeight:h}=canvas;
  if(!w||!h)return;
  renderer.setSize(w,h,false);camera.aspect=w/h;camera.updateProjectionMatrix();draw();
}).observe(canvas.parentElement);
byId('reset').onclick=resetCamera;
byId('focusSlice').onclick=()=>{
  offset.copy(sliceOrientation().center).sub(target);
  distance=Math.max(.5,Math.min(3,extent));draw();
};
byId('showGeometry').onchange=()=>{
  mesh.visible=byId('showGeometry').checked;
  seabed.visible=mesh.visible&&siteSelect.value!=='recording';draw();
};
byId('showWire').onchange=async()=>{
  mesh.material.wireframe=byId('showWire').checked;draw();
  const site=wreckSites.find(site=>site.id===siteSelect.value);
  if(!mesh.material.wireframe||!site||trialShowing)return;
  const token=request;
  try{
    const geometry=await surveyMesh(site);
    if(token!==request){geometry.dispose();return;}
    mesh.geometry.dispose();mesh.geometry=geometry;geometry.computeBoundingBox();
    drawVectors();
  }catch(error){if(token===request)setStatus(error.message,true);}
};
byId('showGrid').onchange=()=>{drawCellGrid();draw();};

function setStatus(text,error=false){status.textContent=text;status.dataset.error=String(error);}
function colorAt(speed,max,color){
  const position=T.MathUtils.clamp(speed/max,0,1)*3,i=Math.min(2,Math.floor(position));
  return color.copy(palette[i]).lerp(palette[i+1],position-i);
}
function speedScale(){
  return 1.5*Math.max(.01,record.incidentSpeedMps??1);
}
function updateLegends(){
  if(!record)return;
  const vorticity=mode.value==='vorticity';
  const fieldVisible=arrows.visible||sliceColors.visible;
  byId('speedScale').hidden=!(streamlines.visible||(fieldVisible&&!vorticity));
  byId('vorticityScale').hidden=!(fieldVisible&&vorticity);
  byId('lowerScale').textContent=velocityMode.value==='delta'?'Δ 0 m/s':'0 m/s';
  byId('upperScale').textContent='≥ '+speedScale().toFixed(2)+' m/s';
}
function incidentVector(speed,bearing){
  const angle=T.MathUtils.degToRad(bearing);
  return [speed*Math.sin(angle),speed*Math.cos(angle),0];
}
function displayVelocity(position,velocity){
  if(!sample(position,velocity))return false;
  if(velocityMode.value==='delta'){
    for(let i=0;i<3;i++)velocity[i]-=record.incident[i];
  }
  return true;
}
function sliceOrientation(){
  const values=sliceInputs.map(input=>input.valueAsNumber);
  const center=new T.Vector3(...values.slice(0,3).map((value,axis)=>Number.isFinite(value)?value:target.getComponent(axis)));
  const theta=T.MathUtils.degToRad(values[3]||0);
  const tilt=T.MathUtils.degToRad(T.MathUtils.clamp(values[4]||0,-90,90));
  const across=new T.Vector3(Math.cos(theta),-Math.sin(theta),0);
  const rise=new T.Vector3(Math.sin(theta)*Math.cos(tilt),Math.cos(theta)*Math.cos(tilt),Math.sin(tilt));
  return {center,across,rise,normal:new T.Vector3().crossVectors(across,rise)};
}
function slicePoints({axes,coordinates,spacingM},orientation,limit,cellStride=1){
  const {center,across,rise}=orientation,u=[],v=[];
  const bounds=coordinates.map(a=>[a[0],a.at(-1)]);
  const corner=new T.Vector3(),world=new Float64Array(3);
  for(const x of bounds[0])for(const y of bounds[1])for(const z of bounds[2]){
    corner.fromArray(worldPoint(axes,[x,y,z],world)).sub(center);
    u.push(corner.dot(across));v.push(corner.dot(rise));
  }
  const u0=Math.min(...u),u1=Math.max(...u),v0=Math.min(...v),v1=Math.max(...v);
  const pitch=Math.max(cellStride*spacingM,(u1-u0)/limit,(v1-v0)/limit),points=[];
  for(let j=v0+pitch/2;j<=v1;j+=pitch)for(let i=u0+pitch/2;i<=u1;i+=pitch){
    corner.copy(center).addScaledVector(across,i).addScaledVector(rise,j);
    const isInside=axes.every((axis,index)=>{
      const coordinate=axis[0]*corner.x+axis[1]*corner.y+axis[2]*corner.z;
      return coordinate>=bounds[index][0]&&coordinate<=bounds[index][1];
    });
    if(isInside)points.push(corner.clone());
  }
  return {points,pitch};
}
function drawVectors(){
  if(!record)return;
  const slice=mode.value!=='volume';
  const vortex=mode.value==='vorticity';
  byId('sliceControl').hidden=!slice;
  const {axes,spacingM}=record;
  const maxSpeed=speedScale();
  const orientation=sliceOrientation();
  const density=byId('arrowDensity').valueAsNumber;
  const maxVorticity=Math.max(.01,maxSpeed/(6*spacingM));
  byId('curlLower').textContent='CW −'+maxVorticity.toFixed(2)+' s⁻¹';
  byId('curlUpper').textContent='CCW +'+maxVorticity.toFixed(2)+' s⁻¹';
  arrows.visible=byId('showArrows').checked;
  sliceColors.visible=slice&&byId('showSliceColors').checked;
  updateLegends();
  slicePlane.setFromNormalAndCoplanarPoint(orientation.normal.clone().negate(),orientation.center);
  mesh.material.clippingPlanes=slice?[slicePlane]:[];
  streamlines.material.clippingPlanes=slice?[slicePlane]:[];
  particles.material.clippingPlanes=slice?[slicePlane]:[];
  const probe=new Float64Array(3),center=orientation.center.toArray(),normal=orientation.normal.toArray();
  const inBounds=axes.every((a,i)=>{
    const coordinate=a[0]*center[0]+a[1]*center[1]+a[2]*center[2],axis=record.coordinates[i];
    return coordinate>=axis[0]&&coordinate<=axis.at(-1);
  });
  const quantity=velocityMode.value==='delta'?'Center delta':'Center velocity';
  byId('probe').textContent=inBounds&&displayVelocity(center,probe)?
    `${quantity} ${Math.hypot(...probe).toFixed(3)} m/s · E ${probe[0].toFixed(3)} · N ${probe[1].toFixed(3)} · Up ${probe[2].toFixed(3)} m/s`:
    'Slice center is outside the displayed field.';
  if(vortex&&inBounds){
    const curl=sample.vorticity(center,normal);
    byId('probe').textContent+=Number.isFinite(curl)?
      ' · Normal vorticity '+curl.toFixed(3)+' s⁻¹':' · Vorticity unavailable at a wall or field edge';
  }
  if(!arrows.visible&&!sliceColors.visible){drawCellGrid();draw();return;}
  const hullTop=mesh.geometry.boundingBox?.max.z;
  const positions=[],colors=[],p=new T.Vector3(),v=new T.Vector3(),tip=new T.Vector3(),cross=new T.Vector3();
  const left=new T.Vector3(),right=new T.Vector3(),up=new T.Vector3(0,0,1),east=new T.Vector3(1,0,0);
  const enu=new Float64Array(3),point=new Float64Array(3),color=new T.Color();
  const neutral=new T.Color(0x8ca0a2),clockwise=new T.Color(0x55afff),counterclockwise=new T.Color(0xff895d);
  const tiles=[],tileColors=[];
  const setCurlColor=curl=>color.copy(neutral).lerp(curl<0?clockwise:counterclockwise,Math.min(1,Math.abs(curl)/maxVorticity));
  const segment=(from,to)=>{
    positions.push(from.x,from.y,from.z,to.x,to.y,to.z);
    colors.push(color.r,color.g,color.b,color.r,color.g,color.b);
  };
  const arrow=span=>{
    if(!displayVelocity(p.toArray(point),enu))return;
    v.fromArray(enu);
    const speed=v.length();
    if(speed<1e-5)return;
    if(vortex){
      const curl=sample.vorticity(point,normal);
      if(!Number.isFinite(curl))return;
      setCurlColor(curl);
    }else colorAt(speed,maxSpeed,color);
    v.divideScalar(speed);
    const length=span*Math.min(1,Math.max(.12,speed/maxSpeed));
    tip.copy(p).addScaledVector(v,length);
    cross.crossVectors(v,Math.abs(v.z)>.9?east:up).normalize();
    left.copy(tip).addScaledVector(v,-length*.27).addScaledVector(cross,length*.14);
    right.copy(tip).addScaledVector(v,-length*.27).addScaledVector(cross,-length*.14);
    segment(p,tip);segment(tip,left);segment(tip,right);
  };
  const blocks=record.blocks??[record];
  const cellCount=block=>block.coordinates.reduce((count,axis)=>count*axis.length,1);
  const cells=blocks.reduce((sum,block)=>sum+cellCount(block),0);
  const stride=Math.max(1,Math.ceil(Math.cbrt(cells/[180,600,2500,10000,40000][density])));
  for(const [index,block] of blocks.entries()){
    const children=blocks.slice(index+1);
    const visible=()=>!children.some(child=>pointInBlock(child,p));
    const {coordinates:[xs,ys,zs],axes,spacingM}=block;
    if(slice){
      if(sliceColors.visible){
        const {points,pitch}=slicePoints(block,orientation,100);
        for(const position of points){
          p.copy(position);
          if(!visible()||!displayVelocity(p.toArray(point),enu))continue;
          if(vortex){
            const curl=sample.vorticity(point,normal);
            if(!Number.isFinite(curl))continue;
            setCurlColor(curl);
          }else colorAt(Math.hypot(...enu),maxSpeed,color);
          for(const [u,v] of tileCorners){
            tip.copy(p).addScaledVector(orientation.across,u*pitch).addScaledVector(orientation.rise,v*pitch);
            tiles.push(tip.x,tip.y,tip.z);tileColors.push(color.r,color.g,color.b);
          }
        }
      }
      if(arrows.visible){
        const {points,pitch}=slicePoints(block,orientation,100,stride);
        for(const position of points){
          p.copy(position);
          if(visible())arrow(pitch*.87);
        }
      }
    }else{
      const top=siteSelect.value!=='recording'&&Number.isFinite(hullTop)?
        Math.max(0,zs.findLastIndex(z=>z<=hullTop+2*spacingM)):zs.length-1;
      for(let k=0;k<=top;k+=stride)for(let j=0;j<ys.length;j+=stride)for(let i=0;i<xs.length;i+=stride){
        p.fromArray(worldPoint(axes,[xs[i],ys[j],zs[k]],point));
        if(visible())arrow(stride*spacingM*.87);
      }
    }
  }
  const geometry=new T.BufferGeometry();
  sliceColors.geometry.dispose();sliceColors.geometry=new T.BufferGeometry();
  sliceColors.geometry.setAttribute('position',new T.Float32BufferAttribute(tiles,3));
  sliceColors.geometry.setAttribute('color',new T.Float32BufferAttribute(tileColors,3));
  geometry.setAttribute('position',new T.Float32BufferAttribute(positions,3));
  geometry.setAttribute('color',new T.Float32BufferAttribute(colors,3));
  arrows.geometry.dispose();arrows.geometry=geometry;drawCellGrid();draw();
}
const tileCorners=[[-.48,-.48],[.48,-.48],[.48,.48],[-.48,-.48],[.48,.48],[-.48,.48]];
mode.onchange=byId('showArrows').onchange=byId('showSliceColors').onchange=drawVectors;
const densityInput=byId('arrowDensity');
densityInput.oninput=()=>{
  byId('arrowDensityValue').textContent=['Sparse','Low','Medium','High','Dense'][densityInput.valueAsNumber];
  if(densityFrame===undefined)densityFrame=requestAnimationFrame(()=>{densityFrame=undefined;drawVectors();refreshParticles();});
};
byId('arrowDensityValue').textContent='Medium';
velocityMode.onchange=()=>{drawStreamlines();drawVectors();};
let sliceFrame,densityFrame;
function updateSliceLabels(){
  for(const [i,input] of sliceInputs.entries())showValue(input,i<3?' m':i===3?'°T':'°',i<3?2:0);
}
for(const input of sliceInputs)input.oninput=()=>{
  updateSliceLabels();
  if(sliceFrame===undefined)sliceFrame=requestAnimationFrame(()=>{sliceFrame=undefined;drawVectors();});
};

function worldPoint(axes,coordinates,out){
  for(let j=0;j<3;j++)out[j]=axes[0][j]*coordinates[0]+axes[1][j]*coordinates[1]+axes[2][j]*coordinates[2];
  return out;
}
function worldBounds({axes,coordinates}){
  const bounds=new T.Box3(),corner=new T.Vector3(),world=new Float64Array(3);
  const [xs,ys,zs]=coordinates.map(axis=>[axis[0],axis.at(-1)]);
  for(const x of xs)for(const y of ys)for(const z of zs)
    bounds.expandByPoint(corner.fromArray(worldPoint(axes,[x,y,z],world)));
  return bounds;
}

function pointInBlock(block,point){
  return block.faces.every((values,axis)=>{
    const local=block.axes[axis][0]*point.x+block.axes[axis][1]*point.y+block.axes[axis][2]*point.z;
    return local>=values[0]&&local<=values.at(-1);
  });
}

function segmentInBlock(block,start,end){
  let first=0,last=1;
  for(let axis=0;axis<3;axis++){
    const [x,y,z]=block.axes[axis],faces=block.faces[axis];
    const a=x*start.x+y*start.y+z*start.z,b=x*end.x+y*end.y+z*end.z;
    if(Math.abs(b-a)<1e-9){
      if(a<faces[0]||a>faces.at(-1))return null;
      continue;
    }
    const entry=(faces[0]-a)/(b-a),exit=(faces.at(-1)-a)/(b-a);
    first=Math.max(first,Math.min(entry,exit));last=Math.min(last,Math.max(entry,exit));
    if(last<=first)return null;
  }
  return [first,last];
}

function drawCellGrid(){
  cellGrid.visible=Boolean(record?.faces&&byId('showGrid').checked);
  const legend=byId('gridLegend');
  legend.hidden=!cellGrid.visible;
  cellGrid.geometry.dispose();
  cellGrid.geometry=new T.BufferGeometry();
  if(!cellGrid.visible)return;
  const slice=mode.value!=='volume';
  const blocks=record.blocks??[record],positions=[],colors=[];
  const palette=[0x699baf,0x75d6bc,0xfabc71].map(value=>new T.Color(value));
  legend.textContent=blocks.map(block=>block.spacingM>=1?`${block.spacingM} m`:`${100*block.spacingM} cm`).join(' / ');
  for(const [index,block] of blocks.entries()){
    gridLines(block,slice,(start,end)=>{
      let pieces=[[0,1]];
      for(const child of blocks.slice(index+1)){
        const hidden=segmentInBlock(child,start,end);
        if(hidden)pieces=pieces.flatMap(([a,b])=>{
          if(hidden[1]<=a||hidden[0]>=b)return [[a,b]];
          return [[a,Math.max(a,hidden[0])],[Math.min(b,hidden[1]),b]].filter(([start,end])=>end-start>1e-7);
        });
      }
      const point=new T.Vector3(),color=palette[index%palette.length];
      for(const [a,b] of pieces){
        positions.push(...point.copy(start).lerp(end,a).toArray(),...point.copy(start).lerp(end,b).toArray());
        colors.push(color.r,color.g,color.b,color.r,color.g,color.b);
      }
    });
  }
  cellGrid.geometry.setAttribute('position',new T.Float32BufferAttribute(positions,3));
  cellGrid.geometry.setAttribute('color',new T.Float32BufferAttribute(colors,3));
}

function gridLines({axes,faces},slice,drawLine){
  const lines=faces.map(values=>values.filter((_,index)=>index%Math.ceil(values.length/80)===0||index===values.length-1));
  const local=[0,0,0],point=new Float64Array(3);
  const vector=()=>new T.Vector3().fromArray(worldPoint(axes,local,point));
  for(let axis=0;axis<3;axis++){
    const a=(axis+1)%3,b=(axis+2)%3;
    if(slice){
      for(const level of lines[axis]){
        const corners=[[0,0],[1,0],[1,1],[0,1]].map(([x,y])=>{
          local[axis]=level;local[a]=faces[a].at(x?-1:0);local[b]=faces[b].at(y?-1:0);
          return vector();
        });
        const hits=[];
        for(let i=0;i<4;i++){
          const start=corners[i],end=corners[(i+1)%4];
          const d=slicePlane.distanceToPoint(start),e=slicePlane.distanceToPoint(end);
          if(Math.abs(d)<1e-8)hits.push(start);
          else if(d*e<0)hits.push(start.clone().lerp(end,d/(d-e)));
        }
        if(hits.length===2)drawLine(...hits);
      }
      continue;
    }
    for(const x of lines[a])for(const y of lines[b]){
      local[a]=x;local[b]=y;
      local[axis]=faces[axis][0];const start=vector();
      local[axis]=faces[axis].at(-1);drawLine(start,vector());
    }
  }
}

const pathBudgets=[32,72,144,224,320];
const particleCapacity=pathBudgets.at(-1),particlePositions=new Float32Array(particleCapacity*3);
const particleGeometry=new T.BufferGeometry();
const particleVertices=new T.BufferAttribute(particlePositions,3).setUsage(T.DynamicDrawUsage);
particleGeometry.setAttribute('position',particleVertices);
const particles=new T.Points(particleGeometry,flowParticleMaterial({color:0xaee9ff,size:.14}));
particles.frustumCulled=false;particles.visible=false;scene.add(particles);
let paths=[],particleFrame;

function simulatePaths(){
  paths=[];
  if(!record||(!byId('showParticles').checked&&!byId('showStreamlines').checked)||
     !(record.incidentSpeedMps>1e-5))return;
  const {coordinates,axes,incidentSpeedMps}=record;
  const lo=coordinates.map(a=>a[0]),hi=coordinates.map(a=>a.at(-1));
  const p=new Float64Array(3),v=new Float64Array(3),seed=new T.Vector3();
  const mid=new Float64Array(3),next=new Float64Array(3);
  const inView=point=>axes.every((axis,i)=>{
    const value=axis[0]*point[0]+axis[1]*point[1]+axis[2]*point[2];
    return value>=lo[i]&&value<=hi[i];
  });
  const spread=(i,f)=>(i*f)%1;
  const blocks=record.blocks??[record];
  const sizes=blocks.map(block=>block.coordinates.reduce((count,axis)=>count*axis.length,1));
  const total=sizes.reduce((a,b)=>a+b,0),budget=pathBudgets[densityInput.valueAsNumber];
  const fractions=[.754877666,.569840291,.43804631];
  let cumulative=0;
  for(const [index,block] of blocks.entries()){
    cumulative+=sizes[index];
    const target=Math.round(budget*cumulative/total);
    const traceStep=block.spacingM*.17/incidentSpeedMps;
    const children=blocks.slice(index+1);
    for(let i=1,tries=4*(target-paths.length);i<=tries&&paths.length<target;i++){
      const local=block.coordinates.map((axis,d)=>axis[Math.floor(spread(i,fractions[d])*axis.length)]);
      worldPoint(block.axes,local,p);
      seed.fromArray(p);
      if(children.some(child=>pointInBlock(child,seed)))continue;
      const points=[],velocities=[];
      // Sample the recorded velocities once to build the visible tracer paths.
      const steps=block.spacingM<=.1?360:140;
      for(let j=0;j<steps&&inView(p)&&sample(p,v);j++){
        if(Math.hypot(v[0],v[1],v[2])<1e-5)break;
        points.push(p[0],p[1],p[2]);
        velocities.push(v[0],v[1],v[2]);
        for(let axis=0;axis<3;axis++)mid[axis]=p[axis]+.5*v[axis]*traceStep;
        if((sample.openSegment&&!sample.openSegment(p,mid))||!sample(mid,v))break;
        for(let axis=0;axis<3;axis++)next[axis]=p[axis]+v[axis]*traceStep;
        if(sample.openSegment&&!sample.openSegment(p,next))break;
        p.set(next);
      }
      if(points.length>=9)paths.push({points:Float32Array.from(points),velocities:Float32Array.from(velocities),traceStep});
    }
  }
}

function drawStreamlines(){
  streamlines.visible=byId('showStreamlines').checked&&paths.length>0;
  streamlines.geometry.dispose();
  streamlines.geometry=new T.BufferGeometry();
  updateLegends();
  if(!streamlines.visible)return;
  const lines=[],colors=[],color=new T.Color(),max=speedScale();
  const [east,north,up]=velocityMode.value==='delta'?record.incident:[0,0,0];
  for(const {points,velocities} of paths){
    for(let i=0;i<points.length;i+=3){
      const speed=Math.hypot(velocities[i]-east,velocities[i+1]-north,velocities[i+2]-up);
      colorAt(speed,max,color);
      const repeats=i===0||i===points.length-3?1:2;
      for(let j=0;j<repeats;j++){
        lines.push(points[i],points[i+1],points[i+2]);
        colors.push(color.r,color.g,color.b);
      }
    }
  }
  streamlines.geometry.setAttribute('position',new T.Float32BufferAttribute(lines,3));
  streamlines.geometry.setAttribute('color',new T.Float32BufferAttribute(colors,3));
}

function animateParticles(at){
  particleFrame=undefined;
  if(!paths.length||!byId('showParticles').checked||document.hidden){particles.visible=false;draw();return;}
  for(const [i,{points:path,traceStep}] of paths.entries()){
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
  simulatePaths();drawStreamlines();animateParticles(performance.now());
}
byId('showParticles').onchange=byId('showStreamlines').onchange=refreshParticles;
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
  selectionMarker.visible=false;
  mode.options[2].disabled=!sample.verticalVorticity;
  if(mode.options[2].disabled&&mode.value==='vorticity')mode.value='slice';
  mesh.geometry.dispose();mesh.geometry=geometry??new T.BufferGeometry();
  geometry?.computeBoundingBox();
  seabed.geometry.dispose();seabed.geometry=bedGeometry??new T.BufferGeometry();
  const withGeometry=Boolean(geometry||bedGeometry);
  byId('geometryControl').hidden=!withGeometry;
  byId('wireControl').hidden=!geometry;
  byId('gridControl').hidden=!record.faces;
  const visible=withGeometry&&byId('showGeometry').checked;
  mesh.visible=Boolean(visible&&geometry);seabed.visible=Boolean(visible&&bedGeometry);
  const {coordinates,axes}=record;
  const mid=coordinates.map(axis=>(axis[0]+axis.at(-1))/2);
  target.fromArray(worldPoint(axes,mid,new Float64Array(3)));
  extent=Math.max(1,...coordinates.map(axis=>axis.at(-1)-axis[0]));
  const bounds=worldBounds(record);
  for(let axis=0;axis<3;axis++){
    const input=sliceInputs[axis];
    input.min=bounds.min.getComponent(axis);input.max=bounds.max.getComponent(axis);
    input.value=target.getComponent(axis);
  }
  updateSliceLabels();
  controls.hidden=false;
  byId('metadata').textContent=description;
  resetCamera();drawVectors();refreshParticles();
}

const worldAxes=[[1,0,0],[0,1,0],[0,0,1]];
const wreckMeshes=new Map();
const surveyMeshes=new Map();
async function surveyMesh(site){
  if(!surveyMeshes.has(site.id)){
    surveyMeshes.set(site.id,(async()=>{
      const url=new URL('./assets/red-sea/'+site.id+'/dive.glb',import.meta.url);
      const {scene:survey}=await new GLTFLoader().loadAsync(url.href);
      survey.rotation.x=Math.PI/2;
      survey.position.set(site.east,site.north,bed.height(site.east,site.north)-site.burial);
      survey.updateMatrixWorld(true);
      const positions=[],indices=[],point=new T.Vector3();
      survey.traverse(part=>{
        const vertices=part.geometry?.getAttribute('position');
        if(!vertices)return;
        const start=positions.length/3;
        for(let i=0;i<vertices.count;i++){
          point.fromBufferAttribute(vertices,i).applyMatrix4(part.matrixWorld);
          positions.push(point.x,point.y,point.z);
        }
        const index=part.geometry.index;
        for(let i=0;i<(index?.count??vertices.count);i++)indices.push(start+(index?index.getX(i):i));
      });
      releaseWreck(survey);
      const geometry=new T.BufferGeometry();
      geometry.setAttribute('position',new T.Float32BufferAttribute(positions,3));
      geometry.setIndex(indices);geometry.computeVertexNormals();
      return geometry;
    })().catch(error=>{surveyMeshes.delete(site.id);throw error;}));
  }
  return (await surveyMeshes.get(site.id)).clone();
}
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

async function showSelection({refreshCurrent=false}={}){
  const token=++request;
  trialShowing=false;
  exportDelta.hidden=true;
  byId('levelControl').hidden=true;
  updateTrialControls();
  if(siteSelect.value==='recording'){
    if(offline)offline();
    else{controls.hidden=true;arrows.visible=mesh.visible=seabed.visible=sliceColors.visible=cellGrid.visible=false;record=undefined;refreshParticles();
      setStatus('Choose the three files from an offline CFD recording.');}
    return;
  }
  const site=wreckSites.find(value=>value.id===siteSelect.value);
  setStatus('Loading '+site.name+' current…');
  try{
    const [field,geometry]=await Promise.all([loadHarborCurrent({refresh:refreshCurrent}),wreckMesh(site)]);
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
    const incident=speed?' · '+speed.toFixed(3)+' m/s toward '+bearing.toFixed(1)+'°T':' · Calm';
    const description=(field.key?'Precomputed harbor field':'Calm water')+incident+
      (field.key?' · '+coordinates.map(axis=>axis.length).join(' × ')+' cells shown':'');
    const faces=coordinates.map((axis,i)=>{
      const first=field.centers?.[i].indexOf(axis[0])??-1;
      return first<0?undefined:field.faces[i].slice(first,first+axis.length+1);
    });
    showField({coordinates,axes:worldAxes,spacingM,incidentSpeedMps:speed,incident:field.incident,
      faces:faces.every(Boolean)?faces:undefined},field.sample,
      geometry,seabedMesh(coordinates),description);
    setStatus(site.name+' · Simulator current');
  }catch(error){if(token===request)setStatus(error.message,true);}
}
siteSelect.onchange=()=>{
  selectionMarker.visible=false;
  canvas.dataset.picking='false';
  updateTrialControls();
  void showSelection();
};

function latticeView({dimensions,firstCenter,spacingM,axes,incidentSpeedMps,bearingTrueDeg}){
  const coordinates=dimensions.map((count,axis)=>Array.from({length:count},(_,i)=>firstCenter[axis]+i*spacingM));
  const faces=dimensions.map((count,axis)=>Array.from({length:count+1},(_,i)=>firstCenter[axis]+(i-.5)*spacingM));
  return {coordinates,faces,spacingM,axes,incidentSpeedMps,
    incident:incidentVector(incidentSpeedMps??0,bearingTrueDeg??0)};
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
    const {dimensions:d,spacingM:dx,incidentSpeedMps,bearingTrueDeg}=next;
    const inlet=Number.isFinite(incidentSpeedMps)&&Number.isFinite(bearingTrueDeg)?
      ' · '+incidentSpeedMps.toFixed(2)+' m/s toward '+bearingTrueDeg.toFixed(0)+'°T':'';
    offline=()=>{
      showField(latticeView(next),field,bytes?stlGeometry(bytes):null,null,
        'Offline CFD · '+d.join(' × ')+' cells · '+dx+' m spacing'+inlet);
      setStatus((next.geometry??'Recording')+' · Converged');
    };
    siteSelect.value='recording';trialShowing=false;exportDelta.hidden=true;updateTrialControls();offline();
  }catch(error){
    if(token===request)setStatus(error.message,true);
  }
};

const toggleTrial=byId('toggleTrial'),pick=byId('pickPassage'),passageStatus=byId('passageStatus'),levelSelect=byId('level');
let trials={},pointerStart;
function currentTrial(){
  return Object.hasOwn(trials,siteSelect.value)?trials[siteSelect.value]:undefined;
}
function updateTrialControls(){
  pick.hidden=siteSelect.value==='recording';
  passageStatus.hidden=true;
  toggleTrial.hidden=!trialShowing&&!currentTrial();
  byId('inspectPassage').hidden=!currentTrial()?.levels.some(grid=>grid.name==='passage');
  toggleTrial.textContent=trialShowing?'Show simulator current':'Show recorded CFD';
}
byId('inspectPassage').onclick=()=>showWreckTrial(currentTrial(),'passage').catch(error=>setStatus(error.message,true));
pick.onclick=async()=>{
  const site=wreckSites.find(site=>site.id===siteSelect.value);
  const token=request;
  try{
    const geometry=await surveyMesh(site);
    if(token!==request){geometry.dispose();return;}
    mesh.geometry.dispose();mesh.geometry=geometry;geometry.computeBoundingBox();mesh.visible=true;
    canvas.dataset.picking='true';
    passageStatus.hidden=false;
    passageStatus.textContent='Select a point in the slice to move its center.';
    if(matchMedia('(max-width:720px)').matches)canvas.scrollIntoView({block:'start'});
    draw();
  }catch(error){passageStatus.textContent=error.message;}
};
canvas.addEventListener('pointerdown',event=>{pointerStart=[event.clientX,event.clientY];});
canvas.addEventListener('pointerup',event=>{
  if(canvas.dataset.picking!=='true'||!pointerStart||
     Math.hypot(event.clientX-pointerStart[0],event.clientY-pointerStart[1])>6)return;
  const box=canvas.getBoundingClientRect();
  const ray=new T.Raycaster();
  ray.setFromCamera(new T.Vector2(2*(event.clientX-box.left)/box.width-1,1-2*(event.clientY-box.top)/box.height),camera);
  const point=mode.value==='volume'?ray.intersectObject(mesh)[0]?.point:
    ray.ray.intersectPlane(slicePlane,new T.Vector3());
  if(!point||!record.axes.every((axis,i)=>{
    const coordinate=point.x*axis[0]+point.y*axis[1]+point.z*axis[2];
    return coordinate>=record.coordinates[i][0]&&coordinate<=record.coordinates[i].at(-1);
  }))return;
  point.toArray().forEach((value,i)=>{sliceInputs[i].value=Number(value.toFixed(3));});
  updateSliceLabels();
  selectionMarker.position.copy(point);selectionMarker.visible=true;
  canvas.dataset.picking='false';updateTrialControls();drawVectors();
  if(matchMedia('(max-width:720px)').matches)byId('probe').scrollIntoView({block:'nearest'});
});
toggleTrial.onclick=()=>{
  if(trialShowing)void showSelection();
  else showWreckTrial(currentTrial()).catch(error=>setStatus(error.message,true));
};

async function loadGrid(grid){
  const url=new URL(grid.manifest,import.meta.url);
  const fetchRecording=(url)=>fetch(url,{cache:'no-store'});
  const [response,field]=await Promise.all([
    fetchRecording(url),loadWreckCurrent(url,grid.geometrySha256,sha256Hex,fetchRecording),
  ]);
  const data=await response.json();
  return {data,view:latticeView(data),field};
}

function combinedSampler(layers){
  const finest=[...layers].reverse();
  const pos=new T.Vector3();
  const fieldAt=p=>{
    pos.fromArray(p);
    return finest.find(({view})=>pointInBlock(view,pos))?.field;
  };
  function sample(p,out){
    return finest.some(layer=>layer.field(p,out));
  }
  sample.vorticity=(p,normal)=>fieldAt(p)?.vorticity(p,normal)??NaN;
  sample.verticalVorticity=p=>sample.vorticity(p,[0,0,1]);
  sample.openSegment=(start,end)=>{
    const a=fieldAt(start),b=fieldAt(end);
    return a&&b&&(a===b?a:finest.at(-1).field).openSegment(start,end);
  };
  return sample;
}

async function showWreckTrial(result,level=result.levels.length>1?'composite':result.name){
  const token=++request,site=wreckSites.find(site=>site.id===result.site);
  const composite=level==='composite';
  const layers=await Promise.all(result.levels.filter(grid=>composite||grid.name===level).map(loadGrid));
  layers.sort((a,b)=>b.view.spacingM-a.view.spacingM);
  if(token!==request)return;
  const [{data,view,field}]=layers;
  const {axes,spacingM,incidentSpeedMps,bearingTrueDeg,seawater}=data;
  if(composite)view.blocks=layers.map(layer=>({...layer.view}));
  const geometry=await surveyMesh(site);
  if(token!==request){geometry.dispose();return;}
  if(composite&&!trialShowing)byId('showGrid').checked=true;
  const waterLabel=seawater?` · ν ${seawater.kinematicViscosityM2S.toExponential(3)} m²/s`:'';
  const gridLabel=composite?'Nested grids':spacingM+' m cells';
  const mean=Number.isFinite(data.startOfAverageS)&&Number.isFinite(data.endOfAverageS)
    ?' · Mean over '+data.startOfAverageS.toFixed(1)+'–'+data.endOfAverageS.toFixed(1)+' s':'';
  showField(view,composite?combinedSampler(layers):field,geometry,seabedMesh(view.coordinates,axes),
    `Recorded CFD · ${gridLabel} · ${incidentSpeedMps.toFixed(3)} m/s toward ${bearingTrueDeg.toFixed(1)}°T${mean}${waterLabel}`);
  trialShowing=true;updateTrialControls();
  exportDelta.hidden=false;
  const options=[...result.levels].reverse().map(grid=>new Option(grid.label,grid.name));
  if(result.levels.length>1)options.unshift(new Option('All nested grids','composite'));
  levelSelect.replaceChildren(...options);
  levelSelect.value=level;
  byId('levelControl').hidden=result.levels.length<2;
  if(level==='passage'){
    mode.value='vorticity';
    distance=Math.max(.5,extent*.85);
    drawVectors();
  }
  setStatus(site.name+' · Recorded CFD');
}
levelSelect.onchange=()=>showWreckTrial(currentTrial(),levelSelect.value).catch(error=>setStatus(error.message,true));

function base64(bytes){
  let data='';
  const view=new Uint8Array(bytes);
  for(let i=0;i<view.length;i+=8192)data+=String.fromCharCode(...view.subarray(i,i+8192));
  return btoa(data);
}
exportDelta.onclick=async()=>{
  const trial=currentTrial();
  if(!trial)return;
  exportDelta.disabled=true;
  try{
    const incident=incidentVector(trial.speed,trial.bearing);
    const grids=await Promise.all(trial.levels.map(async grid=>{
      const url=new URL(grid.manifest,import.meta.url);
      const read=async name=>{
        const response=await fetch(new URL(name,url),{cache:'no-store'});
        if(!response.ok)throw Error('The recording could not be exported.');
        return response.arrayBuffer();
      };
      const [manifest,velocityBytes,walls]=await Promise.all(['field.json','velocity.i16','wall-faces.u8'].map(read));
      const field=JSON.parse(new TextDecoder().decode(manifest));
      if(field.geometrySha256!==grid.geometrySha256||!field.converged||
         await sha256Hex(velocityBytes)!==field.velocitySha256||await sha256Hex(walls)!==field.faceSha256)
        throw Error('Recording changed during export. Try again.');
      const velocity=new DataView(velocityBytes),delta=new Float64Array(velocity.byteLength/2);
      let largest=0;
      for(let i=0;i<delta.length;i++){
        delta[i]=velocity.getInt16(i*2,true)*field.velocityScale-incident[i%3];
        largest=Math.max(largest,Math.abs(delta[i]));
      }
      field.velocityScale=largest/32766||1;
      const packed=new DataView(new ArrayBuffer(velocity.byteLength));
      for(let i=0;i<delta.length;i++)packed.setInt16(i*2,Math.round(delta[i]/field.velocityScale),true);
      field.velocitySha256=await sha256Hex(packed.buffer);
      return {field,delta:base64(packed.buffer),walls:base64(walls)};
    }));
    const blob=new Blob([JSON.stringify({format:'harbor-wreck-delta-v1',incident,grids})],{type:'application/json'});
    const url=URL.createObjectURL(blob),link=document.createElement('a');
    link.href=url;link.download='wreck-delta-'+trial.site+'.json';link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  }catch(error){setStatus(error.message,true);}
  finally{exportDelta.disabled=false;}
};

async function loadTrials(){
  try{
    const response=await fetch(new URL('./assets/wreck-flow/trial-index.json',import.meta.url));
    if(response.status===404)return;
    if(!response.ok)throw Error('Could not load recorded CFD index.');
    trials=await response.json();
    updateTrialControls();
    const passage=new URLSearchParams(location.search).get('passage');
    if(passage&&passage===siteSelect.value&&trials[passage]?.levels.some(grid=>grid.name==='passage')){
      await showWreckTrial(trials[passage],'passage');
    }
  }catch(error){setStatus(error.message,true);}
}
void showSelection();
void loadTrials();

const solveURL=new URL('./api/wreck-current',import.meta.url);
const recomputeCurrent=byId('recomputeCurrent'),currentProgress=byId('currentProgress');
const currentSolveStatus=byId('currentSolveStatus');
let followedSolve,solverPoll;

function showSolveProgress(job){
  clearTimeout(solverPoll);
  const running=job.phase==='running';
  recomputeCurrent.disabled=false;
  recomputeCurrent.textContent=running?'Queue harbor current':'Recompute harbor current';
  currentProgress.hidden=!running;
  if(running){
    followedSolve=job.id;
    if(job.sweeps){
      currentProgress.max=job.sweepLimit;
      currentProgress.value=job.sweeps;
      currentSolveStatus.textContent=`${job.sweeps} sweeps · ${job.elapsed.toFixed(0)} s · change ${job.relativeUpdate.toExponential(2)}`;
    }else{
      currentProgress.removeAttribute('value');
      currentSolveStatus.textContent='Preparing the local harbor solve…';
    }
    currentSolveStatus.textContent+=' · Solving '+job.speed+' m/s toward '+job.bearing+'°T';
    if(job.next)currentSolveStatus.textContent+=' · Queued '+job.next.speed+' m/s toward '+job.next.bearing+'°T';
    solverPoll=setTimeout(checkLocalSolver,1000);
    return;
  }
  if(job.phase==='failed'){
    followedSolve=undefined;
    currentSolveStatus.textContent=job.error;
  }else if(job.phase==='complete'){
    currentSolveStatus.textContent=job.reused?'Saved current loaded.':'Simulator current updated.';
    if(followedSolve){
      followedSolve=undefined;
      if(siteSelect.value==='recording')siteSelect.value=wreckSites[0].id;
      void showSelection({refreshCurrent:true});
    }
  }else{
    currentSolveStatus.textContent='Recomputes the harbor grid. The fine passage is a saved recording.';
  }
}

async function checkLocalSolver(){
  try{
    const response=await fetch(solveURL,{cache:'no-store'});
    if(!response.ok)throw Error('Solver unavailable');
    const job=await response.json();
    recomputeCurrent.hidden=false;
    showSolveProgress(job);
  }catch{
    if(followedSolve){
      currentSolveStatus.textContent='Waiting for the local solver…';
      solverPoll=setTimeout(checkLocalSolver,2000);
    }else{
      recomputeCurrent.hidden=true;
      currentSolveStatus.textContent='Recomputation is available when the local harbor solver is enabled.';
    }
  }
}

recomputeCurrent.onclick=async()=>{
  recomputeCurrent.disabled=true;
  try{
    const [speed,bearing]=currentInputs.map(input=>input.valueAsNumber);
    const response=await fetch(solveURL,{method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({speed,bearing})});
    const job=await response.json();
    if(!response.ok)throw Error(job.error??'The solver is busy. Try again when the current solve finishes.');
    followedSolve=job.id;
    showSolveProgress(job);
  }catch(error){
    recomputeCurrent.disabled=false;
    currentSolveStatus.textContent=error.message;
  }
};
if(['127.0.0.1','localhost'].includes(location.hostname))void checkLocalSolver();
else currentSolveStatus.textContent='Recomputation is available when the local harbor solver is enabled.';
