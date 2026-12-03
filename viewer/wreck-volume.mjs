import T from './vendor/three-browser.mjs';
import {GLTFLoader} from './vendor/gltf-loader.mjs';
import {createTracers,fieldBytes,readTraces} from './wreck-volume-traces.mjs';
import {installOrbit} from './onrt-orbit.mjs';

const el=id=>document.getElementById(id);
const canvas=el('volume'),status=el('status'),focus=el('focus'),mode=el('mode');
const scene=new T.Scene(),camera=new T.PerspectiveCamera(40,1,.035,250);
scene.background=new T.Color(0x0d2632);
camera.up.set(0,0,1);
const renderer=new T.WebGLRenderer({canvas,antialias:true});
renderer.setPixelRatio(Math.min(1.5,devicePixelRatio));
renderer.localClippingEnabled=true;
scene.add(new T.HemisphereLight(0xe1f3ff,0x6f8d91,2));
const light=new T.DirectionalLight(0xfff3de,2.4);
light.position.set(-3,-5,9);scene.add(light);
const wallMaterial=new T.MeshStandardMaterial({color:0x8aadae,roughness:.9,emissive:0x163039,
  side:T.DoubleSide,transparent:true,opacity:.40,depthWrite:false});
const arrows=new T.LineSegments(new T.BufferGeometry(),new T.LineBasicMaterial({vertexColors:true}));
scene.add(arrows);
const tracers=createTracers(scene);
let paths=[],curl,extraError='';
const doorway=new T.Vector3(-.43,-1.5,1.56),hull=new T.Vector3(0,0,1.8);
const origin=()=>focus.value==='door'?doorway:hull;
let distance=30,yaw=-1.06,pitch=.46,data,wreck,wallError='',scheduled=false,visibleCells=[];
const offset=new T.Vector3(),target=new T.Vector3();
function draw(){
  target.copy(origin()).add(offset);
  const r=distance*Math.cos(pitch);
  camera.position.set(r*Math.cos(yaw),r*Math.sin(yaw),distance*Math.sin(pitch)).add(target);
  camera.lookAt(target);renderer.render(scene,camera);
}
function reset(){distance=focus.value==='door'?4.5:34;yaw=-1.06;pitch=.46;offset.set(0,0,0);draw();}
installOrbit(canvas,camera,offset,()=>distance,(dx,dy)=>{
  yaw+=dx*.006;pitch=T.MathUtils.clamp(pitch+dy*.005,-1.5,1.5);
},factor=>{distance=T.MathUtils.clamp(distance*factor,.16,85);},draw);
new ResizeObserver(()=>{
  const w=canvas.clientWidth,h=canvas.clientHeight;
  if(w&&h){renderer.setSize(w,h,false);camera.aspect=w/h;camera.updateProjectionMatrix();draw();}
}).observe(canvas.parentElement);

const colors=[0x56a6f0,0x51e0ba,0xf8d86a,0xff784f].map(c=>new T.Color(c));
function cellPriority(cell){
  let bits=Math.imul(cell^(cell>>>16),0x45d9f3b);
  bits=Math.imul(bits^(bits>>>16),0x45d9f3b);
  return (bits^(bits>>>16))>>>0;
}
const spinColors=[0x294683,0x997ac2,0xf4ab72,0xff574d].map(c=>new T.Color(c));
function paintCell(cell,color){
  const i=cell*6,spin=el('quantity').value==='curl';
  const value=spin?curl?.[cell]:Math.hypot(data[i+3],data[i+4],data[i+5])/1000;
  if(!Number.isFinite(value))return color.setHex(0x78898f);
  const ramp=spin?spinColors:colors,mix=Math.min(3,value*(spin?1.5:6)),k=Math.min(2,Math.floor(mix));
  return color.copy(ramp[k]).lerp(ramp[k+1],mix-k);
}
const normal=new T.Vector3(),plane=new T.Plane();
function refresh(){
  scheduled=false;
  const cut=mode.value!=='volume',near=focus.value==='door';
  el('plane').hidden=!cut;
  const angle=el('azimuth').valueAsNumber*Math.PI/180,tilt=el('elevation').valueAsNumber*Math.PI/180;
  const depth=el('depth').valueAsNumber;
  normal.set(Math.cos(tilt)*Math.sin(angle),Math.cos(tilt)*Math.cos(angle),Math.sin(tilt));
  const planeOffset=normal.dot(origin())+depth;
  plane.setComponents(-normal.x,-normal.y,-normal.z,planeOffset);
  wallMaterial.clippingPlanes=cut?[plane]:[];
  el('azimuthValue').textContent=el('azimuth').value+'°';
  el('elevationValue').textContent=el('elevation').value+'°';
  el('depthValue').textContent=depth.toFixed(2)+' m';
  if(wreck)wreck.visible=el('wall').checked;
  if(!data){draw();return;}
  // Choose an actual solved cell in each display bin. Stable priorities avoid
  // favouring a row or refinement level in the mesh's traversal order.
  const spacing=Number(el('density').value)*(near?.22:1);
  const representatives=new Map();
  for(let i=0;i<data.length;i+=6){
    const x=data[i]/1000,y=data[i+1]/1000,z=data[i+2]/1000;
    if(near&&(Math.abs(x-doorway.x)>2.3||Math.abs(y-doorway.y)>2.3||Math.abs(z-doorway.z)>1.6))continue;
    const side=normal.x*x+normal.y*y+normal.z*z-planeOffset;
    if(mode.value==='cut'&&side>0||mode.value==='slice'&&Math.abs(side)>Math.max(.035,.45*spacing))continue;
    const key=Math.floor((x+20)/spacing)+1024*(Math.floor((y+10)/spacing)+1024*Math.floor((z+2)/spacing));
    const previous=representatives.get(key);
    if(previous===undefined||cellPriority(i/6)<cellPriority(previous/6))representatives.set(key,i);
  }
  // Adjacent display bins can contain nearly coincident cells. Enforce a
  // physical separation across bin boundaries before building the arrows.
  const accepted=new Map();
  const ranked=[...representatives.entries()].sort((a,b)=>cellPriority(a[1]/6)-cellPriority(b[1]/6));
  for(const [key,i] of ranked){
    let close=false;
    for(let dz=-1;dz<=1&&!close;dz++)for(let dy=-1;dy<=1&&!close;dy++)for(let dx=-1;dx<=1&&!close;dx++){
      const j=accepted.get(key+dx+1024*(dy+1024*dz));
      if(j!==undefined)close=(data[i]-data[j])**2+(data[i+1]-data[j+1])**2+(data[i+2]-data[j+2])**2<(920*spacing)**2;
    }
    if(!close)accepted.set(key,i);
  }
  const pos=[],rgb=[],color=new T.Color(),tip=new T.Vector3(),base=new T.Vector3();
  const dir=new T.Vector3(),wing=new T.Vector3(),end=new T.Vector3();
  const segment=(a,b)=>{pos.push(a.x,a.y,a.z,b.x,b.y,b.z);for(let v=0;v<2;v++)rgb.push(color.r,color.g,color.b);};
  visibleCells=[];
  for(const i of accepted.values()){
    dir.set(data[i+3],data[i+4],data[i+5]).multiplyScalar(.001);
    const speed=dir.length();
    if(!speed)continue;
    dir.divideScalar(speed);
    paintCell(i/6,color);
    const length=spacing*(.24+.52*Math.min(1,speed/.5));
    base.set(data[i]/1000,data[i+1]/1000,data[i+2]/1000).addScaledVector(dir,-length/2);
    tip.copy(base).addScaledVector(dir,length);
    wing.set(0,0,1);
    if(Math.abs(dir.z)>.9)wing.set(0,1,0);
    wing.cross(dir).normalize();
    segment(base,tip);
    for(const sign of [-1,1]){
      end.copy(tip).addScaledVector(dir,-.28*length).addScaledVector(wing,sign*.15*length);
      segment(tip,end);
    }
    visibleCells.push(i);
  }
  const geometry=new T.BufferGeometry();
  geometry.setAttribute('position',new T.Float32BufferAttribute(pos,3));
  geometry.setAttribute('color',new T.Float32BufferAttribute(rgb,3));
  arrows.geometry.dispose();arrows.geometry=geometry;
  arrows.visible=el('arrows').checked;
  const clip=cut?[plane.clone()]:[];
  if(mode.value==='slice'){
    clip[0].constant+=Math.max(.035,.45*spacing);
    const lower=plane.clone().negate();lower.constant+=Math.max(.035,.45*spacing);clip.push(lower);
  }
  if(near){
    for(const axis of ['x','y','z'])for(const sign of [-1,1]){
      const n=new T.Vector3();n[axis]=sign;
      clip.push(new T.Plane(n,(axis==='z'?1.6:2.3)-sign*doorway[axis]));
    }
  }
  const pathCount=tracers.setPaths(paths,{near,planes:clip,budget:Math.ceil(140/Number(el('density').value)),
    paint:paintCell,showLines:el('streams').checked,showParticles:el('particles').checked});
  const spin=el('quantity').value==='curl';
  el('legendTitle').textContent=spin?'Vorticity magnitude':'Water speed';
  el('upper').textContent=spin?'≥2 s⁻¹':'≥0.5 m/s';el('curlNote').hidden=!spin;
  el('ramp').classList.toggle('spin',spin);
  status.textContent=(data.length/6).toLocaleString('en-US')+' solved cells · '+visibleCells.length.toLocaleString('en-US')+' arrows available · '+pathCount+' flow paths.'+wallError+extraError;
  animate();
  draw();
}
function schedule(){if(!scheduled){scheduled=true;requestAnimationFrame(refresh);}}
let frame=0,last=0;
function animate(){
  if(frame||document.hidden||!el('particles').checked||!paths.length)return;
  frame=requestAnimationFrame(now=>{
    frame=0;
    if(now-last>=32){
      const seconds=last?Math.min(.15,(now-last)*.001):0;last=now;
      if(tracers.update(seconds*Number(el('rate').value)))draw();
    }
    animate();
  });
}
document.addEventListener('visibilitychange',()=>{last=0;animate();});
for(const id of ['quantity','arrows','streams','particles','mode','density','azimuth','elevation','depth'])el(id).oninput=schedule;
el('wall').onchange=()=>{if(wreck)wreck.visible=el('wall').checked;draw();};
el('reset').onclick=reset;
focus.onchange=()=>{
  const near=focus.value==='door';
  mode.value=near?'cut':'volume';el('depth').value=near?'.4':'0';
  el('azimuth').value='0';el('elevation').value='90';reset();schedule();
};
const raycaster=new T.Raycaster();
let start;
canvas.addEventListener('pointerdown',e=>{start=[e.clientX,e.clientY];});
canvas.addEventListener('pointerup',e=>{
  if(!arrows.visible||!data||!start||e.button!==0||Math.hypot(e.clientX-start[0],e.clientY-start[1])>4)return;
  const bounds=canvas.getBoundingClientRect();
  raycaster.setFromCamera({x:2*(e.clientX-bounds.left)/bounds.width-1,y:1-2*(e.clientY-bounds.top)/bounds.height},camera);
  raycaster.params.Line.threshold=Math.max(.005,distance/bounds.height*4);
  const hit=raycaster.intersectObject(arrows)[0];
  if(!hit)return;
  const i=visibleCells[Math.floor(hit.index/6)],v=Array.from(data.slice(i+3,i+6),n=>n/1000);
  el('probe').textContent='Cell '+(i/6+1)+' · '+Math.hypot(...v).toFixed(3)+' m/s · E '+v[0].toFixed(3)+' · N '+v[1].toFixed(3)+' · Up '+v[2].toFixed(3)+' m/s · |curl| '+(Number.isFinite(curl?.[i/6])?curl[i/6].toFixed(3)+' s⁻¹':'unavailable');
});
async function loadVolume(){
  const unpacked=await fieldBytes('yatush-velocity.i16.gz');
  if(unpacked.byteLength!==558394*12)throw Error('Incomplete Yatush velocity volume.');
  data=new Int16Array(unpacked);schedule();
  await Promise.all([
    fieldBytes('yatush-streamlines.bin.gz').then(b=>{paths=readTraces(b,data);schedule();}),
    fieldBytes('yatush-curl.f32.gz').then(b=>{
      if(b.byteLength!==4*data.length/6)throw Error('Incomplete vorticity field.');
      curl=new Float32Array(b);el('quantity').options[1].disabled=false;schedule();
    }),
  ]).catch(e=>{extraError=' '+e.message;schedule();});
}
new GLTFLoader().loadAsync('./assets/red-sea/yatush/cfd-wall.glb').then(asset=>{
  wreck=asset.scene;wreck.rotation.x=Math.PI/2;
  wreck.traverse(part=>{if(part.isMesh){if(!part.geometry.getAttribute("normal"))part.geometry.computeVertexNormals();part.material=wallMaterial;}});wreck.visible=el('wall').checked;
  scene.add(wreck);draw();
}).catch(()=>{wallError=' Hull surface unavailable.';schedule();});
if(new URLSearchParams(location.search).get('focus')==='door'){focus.value='door';focus.onchange();}
loadVolume().catch(error=>{status.dataset.error='true';status.textContent=error.message;});
