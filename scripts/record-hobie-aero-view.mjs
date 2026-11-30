// Record native Modelica output for the wind-tunnel companion view.
// node scripts/record-hobie-aero-view.mjs [runtime directory]
import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const runtime=pathToFileURL(resolve(process.argv[2]??'viewer/fmi3')+'/');
const {prepareInstance}=await import(new URL('instance.mjs',runtime));
const create=await prepareInstance('Hobie16',async url=>new Response(await readFile(url)));
const rows=[['upwind-port',48,6],['upwind-starboard',-48,6],['beam-reach',90,9],['broad-reach',132,9]];
const methods=['legacy','steady-vlm','unsteady-vlm'];
const dt=.01, sampleEvery=5, warmup=200, samples=24;
const rounded=values=>Array.from(values,value=>Math.round(value*1e5)/1e5);
const transposeYaw=([x,y,z],c,s)=>[c*x+s*y,c*y-s*x,z];

function matrixVector(matrix,offset,x,y,z){
  return [0,1,2].map(row=>{
    const i=offset+3*row;
    return matrix[i]*x+matrix[i+1]*y+matrix[i+2]*z;
  });
}

function sample(boat,mode){
  const [heading,east,north,heave,rig,origin,main,jib,mainAir,jibAir,drive,side]=boat.getMany([
    'heading','east','north','heave','rig','origin','cloth[1].vertex','cloth[2].vertex','cloth[1].air','cloth[2].air','sailForward','sailPort'
  ]);
  const c=Math.cos(heading),s=Math.sin(heading);
  const sails=[main,jib].map((points,sail)=>{
    const vertices=[];
    for(let i=0;i<points.length;i+=3){
      const level=matrixVector(rig,9*sail,...points.slice(i,i+3));
      vertices.push(...level.map((value,axis)=>value+origin[3*sail+axis]));
    }
    return rounded(vertices);
  });
  const incident=[matrixVector(rig,0,...mainAir),matrixVector(rig,9,...jibAir)];
  const air=incident[0].map((value,i)=>.5*(value+incident[1][i]));
  const frame={sails,air:rounded(air),incident:incident.map(rounded),drive:rounded(drive),side:rounded(side),method:boat.get('activeSailAerodynamics')};
  assert.equal(frame.method,mode,'Recorded method fell back');
  if(mode===0){
    const pressure=boat.getMany(['cloth[1].panelPressureJump','cloth[2].panelPressureJump']);
    frame.pressureJump=rounded(pressure.flatMap(values=>Array.from(values)));
    assert.equal(frame.pressureJump.length,3*((main.length+jib.length)/12-2));
  }
  if(mode){
    frame.circulation=rounded(boat.get('sailCirculation'));
    const force=boat.get('sailBoundForce');
    const mainPanels=3*(main.length/12-1);
    frame.force=rounded(Array.from({length:force.length/3},(_,i)=>matrixVector(rig,i<mainPanels?0:9,...force.slice(3*i,3*i+3))).flat());
  }
  if(mode===2){
    const wake=boat.get('sailWake'),strength=boat.get('sailWakeStrength');
    const rows=boat.get('activeVortexWakeRows'),capacity=strength.length/(frame.circulation.length/3);
    assert(rows>0&&rows<=capacity);
    frame.wake=[];
    for(let strip=0;strip<frame.circulation.length/3;strip++)for(let age=0;age<rows;age++){
      const cell=strip*capacity+age;
      const points=[];
      for(let vertex=0;vertex<4;vertex++){
        const i=12*cell+3*vertex;
        points.push(...transposeYaw([wake[i]-east,wake[i+1]-north,wake[i+2]-heave],c,s));
      }
      frame.wake.push(...rounded([strength[cell],...points]));
    }
  }
  assert(Object.values(frame).flat(3).every(Number.isFinite));
  return frame;
}

const cases={};
for(const [label,angle,wind] of rows){
  const heading=-2.1, direction=heading+Math.PI+angle*Math.PI/180;
  const common={launchEast:-1200,launchNorth:-1200,launchHeading:heading,launchHeight:.20,launchSpeed:2,
    windEast:wind*Math.cos(direction),windNorth:wind*Math.sin(direction),
    currentEast:0,currentNorth:0,downhaulInput:.5,manualHelm:0,reachTrial:1};
  cases[label]={};
  for(const [mode,method] of methods.entries()){
    const boat=await create({...common,sailVortexLattice:mode,recordPanelPressure:mode===0?1:0});
    try{
      for(let i=0;i<warmup;i++)boat.advance(dt);
      const frames=[];
      for(let i=0;i<samples;i++){
        for(let tick=0;tick<sampleEvery;tick++)boat.advance(dt);
        frames.push(sample(boat,mode));
      }
      cases[label][method]=frames;
      console.log(label,method,frames.length,frames[0].wake?.length/13||0,'wake rings');
    }finally{boat.close();}
  }
}
const output=new URL('../viewer/assets/yru-tunnel/hobie-flow.json',import.meta.url);
await writeFile(output,JSON.stringify({sampleSeconds:dt*sampleEvery,cases}));
