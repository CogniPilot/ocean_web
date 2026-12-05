// Profile the released physics without a renderer or wall-clock pacing.
import assert from 'node:assert/strict';
import {closeSync, openSync, readFileSync, readSync, writeFileSync, writeSync} from 'node:fs';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {openFmuSession} from '../.deps/microduck_web/site/fmu-session.js';
import {fileFetch} from '../.deps/microduck_web/scripts/fmu-test-support.mjs';
import {abyssCave} from '../viewer/abyss-cave.mjs';
import {sailingStart, startGate, windBearing, windSpeed} from '../viewer/sailing-start.mjs';
import {requireComponentCoSimulation} from '../viewer/fmi3/co-simulation.mjs';

const [root='build/pages', role='sailing', count='400', ...options]=process.argv.slice(2);
const ticks=Number(count), step=.01;
const robot=role==='microduck-island'||role==='microduck-rollers';
const warmupOption=options.find(option=>option.startsWith('--warmup='));
const warmup=Number(warmupOption?.slice('--warmup='.length)??200);
const wakes=options.includes('--no-wakes')?0:1;
const banked=options.includes('--banked');
const cave=options.includes('--cave');
const subManual=Number(options.includes('--manual'));
const idleCamera=options.includes('--idle-sensors')?1:-1;
assert(Number.isSafeInteger(ticks)&&ticks>=20,'Provide at least 20 timed steps');
assert(Number.isSafeInteger(warmup)&&warmup>=0&&(!warmupOption||/^--warmup=\d+$/.test(warmupOption)),
  'Provide a nonnegative whole number of warmup steps');
assert(options.every(option=>option===warmupOption||option==='--no-wakes'||(role==='shark'&&option==='--banked')||
  (robot&&option==='--require-direct')||
  (role==='submarine'&&['--manual','--idle-sensors','--cave'].includes(option))),'Unknown profiling option');
const base=pathToFileURL(resolve(root)+'/');
const read=async url=>new Response(readFileSync(url));
const arrays=(name,count)=>Array.from({length:count},(_,i)=>name+'['+(i+1)+']');
const boatPose=['boat.east','boat.north','boat.heave','boat.heading','boat.heel','boat.pitch'];
const oceanFields=['boatWater.surface','wind.localEast','race.countdown'];
const cases={
  sailing:{inputs:{sailingManual:1,downhaul:.5,ballastManual:1},fields:boatPose,launch:true},
  sloop:{inputs:{sailingManual:1,vang:.5},fields:boatPose,launch:false},
  motorboat:{inputs:{throttleLever:.65,helmLever:.08},fields:[...arrays('boatPose',6),...arrays('engine',4)]},
  whaler:{inputs:{throttleLever:.65,helmLever:.08},fields:arrays('boatPose',6)},
  flight:{inputs:{station:[-5,0],flightManual:1,flightMode:0,flightPilot:[.2,-.1,0,.1]},fields:[...arrays('drone.position',3),...arrays('drone.quaternion',4),...arrays('drone.dragBody',3)]},
  'flight-idle':{runtime:'flight',inputs:{station:[-5,0],flightManual:1,flightMode:0,flightPilot:[0,0,0,0]},fields:arrays('focus',3)},
  submarine:{inputs:{subManual,idleCamera},fields:[...arrays('sub.position',3),...arrays('estimate',3),'sub.waypoint']},
  habitat:{inputs:{animalPosition:[9,-12,-4]},fields:arrays('focus',3)},
  world:{inputs:{sailingManual:1,subManual:0,idleCamera:-1,flightManual:0},fields:[...boatPose,...arrays('sub.position',3),...arrays('drone.position',3)],launch:true},
  whale:{model:'HarborTraffic',inputs:{whalePilot:[1,0,.65,-1],whaleTurn:.05},fields:['whale','swimmerState','tailForce','tailPower']},
  shark:{model:'HarborTraffic',
    inputs:{sharkPilot:[1,banked?-.15:0,.65,-1],sharkTurn:.05,...(banked?{sharkBank:.7}:{})},
    fields:['state','fish','sharkTailForce','sharkTailPower',...(banked?['sharkBankState']:[])]},
  gull:{model:'HerringGull',inputs:{wind:[0,11]},fields:['x','wings','memory','power']},
  manta:{model:'MantaRay',inputs:{pilot:[1,.1,0,.65,0]},fields:['state','wingJoints','musclePower']},
  diver:{model:'ScubaDiver',inputs:{pilot:[1,.05,0,.65,0],neutralTrim:1},fields:['state','jointAngles','gauge']},
  onrt:{model:'OnrTumblehome',inputs:{shaftDemand:.65,helm:.08},fields:['east','north','heave','heading','roll','pitch','rpm']},
  'hobie-npc':{model:'HobieFleetPilot',inputs:{windEast:0,windNorth:windSpeed,raceStart:10,initialSpeed:2.1},
    fields:['pose','raceStatus']},
};
const scenario=cases[role];
assert(scenario||robot,'Unknown vehicle '+role);
const dt=robot ? .02 : step;
// One step that takes this long is a failure in its own right. It ends the run with the step named.
const stepLimitMs=5000;
const requireTimelyStep=(phase,tick,ms)=>assert(ms<=stepLimitMs,
  `${role}: ${phase} step ${tick+1} took ${(ms/1000).toFixed(1)} s for ${dt} s of simulated time`);

async function openRobot(){
  const rollers=role==='microduck-rollers';
  const runtime=new URL(`microduck/${rollers?'rollers':'island'}/`,base);
  const {index:filename,browser}=JSON.parse(readFileSync(new URL('manifest.json',runtime)));
  if(options.includes('--require-direct'))assert(browser,'The packaged direct MicroDuck runtime is required');
  const [{prepareMicroduckDirect},{wholeModelOptions,PAGE_FIXED_VALUES},{modelOptions}]=await Promise.all([
    import(new URL('microduck-direct.mjs',base)),
    import(new URL('microduck/fmu-page-contract.js',base)),
    import(new URL('microduck/simulation-options.js',base)),
  ]);
  const {parameters}=wholeModelOptions(modelOptions('MicroduckJawLocked'));
  if(rollers){parameters['plant.leftSoleContact.k']=0;parameters['plant.rightSoleContact.k']=0;}
  const sessionOptions={parameters,fixedValues:PAGE_FIXED_VALUES};
  let session;
  if(browser){
    globalThis.fetch=fileFetch;
    const create=await prepareMicroduckDirect(runtime,browser);
    session=await create(sessionOptions);
  }else{
    const index=JSON.parse(readFileSync(new URL(filename,runtime)));
    requireComponentCoSimulation(index);
    session=await openFmuSession({index,base:runtime,fetch:fileFetch,...sessionOptions});
  }
  try{
    const names=arrays('jointPosition',15),home=session.read_bound(session.bind_outputs(JSON.stringify(names)));
    const inputs=session.bind_inputs(JSON.stringify([...arrays('policyPosition',15),'usePolicyController','usePolicyPosition']));
    const state=session.bind_outputs(JSON.stringify([...names,'bodyPosition[1,1]','bodyPosition[1,2]','bodyPosition[1,3]','fallen']));
    const controls=new Float64Array(17);
    controls[16]=1;
    let tick=0;
    return {advance(){
      const time=++tick*dt;
      for(let j=0;j<home.length;j++)controls[j]=home[j]+.035*Math.sin(2.8*time+j*.6);
      session.write_bound(inputs,controls);
      session.advance_to(time);
    },observe(){return session.read_bound(state);},close(){session.free();},runtime:browser?'direct':'component'};
  }catch(error){session.free();throw error;}
}

async function openVehicle(){
  if(robot)return openRobot();
  if(scenario.model){
    const instanceURL=new URL('fmi3/instance.mjs',base);
    const {loadInstance}=await import(instanceURL);
    const instance=await loadInstance(scenario.model,scenario.inputs,read);
    return {advance(){
      if(role==='hobie-npc')instance.set('utc',instance.time);
      instance.advance(step);
    },observe(){return instance.getMany(scenario.fields).flat();},close(){instance.close();}};
  }
  const runtime=new URL((scenario.runtime??role)+'/',base);
  const load=async name=>(await read(new URL(name,runtime))).json();
  const manifest=await load('manifest.json'),index=await load(manifest.index);
  requireComponentCoSimulation(index);
  const variables=new Map(index.variables.map(v=>[v.name,v]));
  const parameters={prevailingBearing:windBearing};
  if(cave){
    parameters['sub.spawnHeading']=abyssCave.heading;
    abyssCave.approach.forEach((value,i)=>{parameters['sub.spawnPosition['+(i+1)+']']=value;});
  }
  for(const [key,value] of Object.entries(startGate))parameters['race.'+key]=value;
  if(scenario.launch!==undefined){
    for(const [key,value] of Object.entries(sailingStart(scenario.launch)))parameters['boat.'+key]=value;
  }
  const fmu=await openFmuSession({index,base:runtime,fetch:fileFetch,parameters,downloadFirst:true});
  try{
    const controls={windSpeed,windBearing,seaState:.45,epoch:100,omitWake:1-wakes,...scenario.inputs};
    const inputs=Object.entries(controls).flatMap(([name,value])=>{
      const variable=variables.get(name);
      if(!variable)return [];
      return Array.isArray(value)?value.map((v,i)=>[name+'['+(i+1)+']',v]):[[name,value]];
    });
    fmu.set_inputs(JSON.stringify(inputs));
    const binding=fmu.bind_outputs(JSON.stringify([...scenario.fields,...oceanFields]));
    return {advance(){fmu.step(step);},observe(){return fmu.read_bound(binding);},close(){fmu.free();}};
  }catch(error){fmu.free();throw error;}
}

// perf's FIFO controls keep startup, WebAssembly compilation and warmup out of the sample.
const perfControl=process.env.OCEAN_PERF_CONTROL;
let control,ack;
function perf(command){
  if(!perfControl)return;
  writeSync(control,command+'\n');
  const reply=Buffer.alloc(1);
  for(let size=0;size<64;size++){
    assert.equal(readSync(ack,reply,0,1,null),1,'perf control closed');
    if(reply[0]===10)return;
  }
  throw Error('Unexpected reply from perf');
}
const vehicle=await openVehicle();
try{
  for(let tick=0;tick<warmup;tick++){
    const start=performance.now();
    vehicle.advance();
    requireTimelyStep('warmup',tick,performance.now()-start);
    assert(vehicle.observe().every(Number.isFinite));
  }
  if(perfControl){
    control=openSync(perfControl,'w');
    ack=openSync(process.env.OCEAN_PERF_ACK,'r');
  }
  const stepTimes=[],readTimes=[],trace=[];
  perf('enable');
  const cpuStart=process.threadCpuUsage?.();
  for(let tick=0;tick<ticks;tick++){
    const start=performance.now();
    vehicle.advance();
    const advanced=performance.now();
    requireTimelyStep('timed',tick,advanced-start);
    const pose=vehicle.observe();
    const observed=performance.now();
    assert(pose.every(Number.isFinite),role+' step '+tick);
    stepTimes.push(advanced-start);readTimes.push(observed-advanced);
    if(process.env.OCEAN_PHYSICS_TRACE)trace.push(Array.from(pose));
  }
  const cpu=cpuStart&&process.threadCpuUsage(cpuStart);
  perf('disable');
  const summarize=samples=>{
    const sorted=[...samples].sort((a,b)=>a-b);
    const quantile=p=>sorted[Math.ceil(sorted.length*p)-1];
    return {mean:samples.reduce((sum,x)=>sum+x,0)/samples.length,p50:quantile(.50),p95:quantile(.95)};
  };
  const timing={step:summarize(stepTimes),read:summarize(readTimes)};
  if(cpu)timing.threadCpuMsPerTick=(cpu.user+cpu.system)/(1000*ticks);
  if(process.env.OCEAN_PHYSICS_TRACE)writeFileSync(process.env.OCEAN_PHYSICS_TRACE,JSON.stringify(trace));
  console.log(JSON.stringify({role,ticks,warmup,wakes,banked,runtime:vehicle.runtime,
    ...(role==='submarine'?{subManual,idleCamera,...(cave?{spawn:'cave'}:{})}:{}),
    timing,realTimeFactor:1000*dt/(timing.step.mean+timing.read.mean)}));
}finally{
  vehicle.close();
  if(control!==undefined)closeSync(control);
  if(ack!==undefined)closeSync(ack);
}
