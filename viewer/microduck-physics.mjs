import {groundParameters} from './microduck-ground.mjs';
import {islandObstacleSlots} from './island-obstacles.mjs';
import {requireComponentCoSimulation} from './fmi3/co-simulation.mjs';

export const microduckModel='MicroduckWholeSystem';
export const microduckDt=.02;
export const microduckWalkingBatch=4;
const assets=new URL('./microduck/',import.meta.url);
const indexed=(name,length)=>Array.from({length},(_,i)=>name+'['+(i+1)+']');
const bodyNames=Array.from({length:15},(_,i)=>[
  ...Array.from({length:3},(_,j)=>'bodyPosition['+(i+1)+','+(j+1)+']'),
  ...Array.from({length:9},(_,j)=>'bodyRotation['+(i+1)+','+(Math.floor(j/3)+1)+','+(j%3+1)+']')
]).flat();
const controlNames=['forwardVelocity','lateralVelocity','steeringRate',...indexed('previousPolicyAction',14),
  ...indexed('previousCommand',3),'hasPreviousPositionCommand',...indexed('previousPositionCommand',15),
  ...indexed('policyAction',14),'usePolicyController','usePolicyPosition'];
const actionFiles={pick:'alpha_ground_pick.onnx',stand:'BEST_alpha_stand.onnx',sit:'BEST_alpha_sitstand.onnx',
  kickLeft:'ball_kick_left.onnx',kickRight:'ball_kick_right.onnx',roller:'BEST_roller.onnx',crouch:'BEST_roller_crouch.onnx'};
const policyJoint=[0,1,2,3,4,5,6,7,8,10,11,12,13,14];
const policyCommandOffset=48;
const flatMatrix=(name,rows,columns)=>Array.from({length:rows},(_,i)=>
  Array.from({length:columns},(_,j)=>`${name}[${i+1},${j+1}]`)).flat();

const runtimes=new Map();
const contactForces=['plant.leftSoleContact.fz','plant.rightSoleContact.fz'];
const probeNames=flatMatrix('groundProbe',17,3);
const collisionOutputs=['groundShapes','headGroundWire','selfShapes','selfContactStatus','obstacleContactStatus'];
const islandObstacles=['obstacleBoxes','obstacleCapsules'];
const rollerOutputs=['wheelPose','wheelRate','wheelLoad','wheelProbe','wheelDimensions'];
async function loadRuntime(terrain,rollers,positionServo,boardwalkRequested){
  const directory=new URL(rollers?'rollers/':terrain?'island/':'prebuilt/',assets);
  const [{loadFmuIndex,openFmuSession},{modelOptions},{wholeModelOptions,PAGE_FIXED_VALUES,scalarNames},ort,response]=await Promise.all([
    import(new URL('fmu-session.js',assets)),import(new URL('simulation-options.js',assets)),import(new URL('fmu-page-contract.js',assets)),
    import(new URL('vendor/onnxruntime-1.31.1/ort.js',assets)),fetch(new URL('manifest.json',directory),{cache:'no-cache'})
  ]);
  if(!response.ok)throw Error('MicroDuck runtime manifest could not be loaded');
  const manifest=await response.json();
  const boardwalk=boardwalkRequested?manifest.boardwalk:undefined;
  if(boardwalkRequested&&!boardwalk)throw Error('This Ocean build does not include the MicroDuck boardwalk FMU');
  const offer=boardwalk??(terrain?manifest:manifest.models.MicroduckJawLocked.fmu);
  const base=new URL(offer.index,directory);
  const vendor=new URL('vendor/onnxruntime-1.31.1/',assets);
  ort.env.wasm.numThreads=1;
  ort.env.wasm.wasmPaths={
    mjs:new URL('ort-wasm-simd-threaded.js',vendor).href,wasm:new URL('ort-wasm-simd-threaded.wasm',vendor).href
  };
  const actions=new Map();
  function motionPolicy(motion){
    if(!actions.has(motion)){
      const url=motion==='walk'?new URL('policies/velstand.onnx',assets):
        new URL('assets/microduck-policies/'+actionFiles[motion],import.meta.url);
      actions.set(motion,ort.InferenceSession.create(url.href,{executionProviders:['wasm']}));
    }
    return actions.get(motion);
  }
  const [index,,hulls]=await Promise.all([loadFmuIndex(base,offer.sha256),motionPolicy(rollers?'roller':'walk'),
    boardwalk&&fetch(new URL(boardwalk.hulls.file,directory),{integrity:boardwalk.hulls.integrity}).then(response=>{
      if(!response.ok)throw Error('MicroDuck boardwalk collision geometry could not be loaded');
      return response.json();
    })]);
  requireComponentCoSimulation(index);
  const numericFall=index.variables.some(variable=>variable.name==='poseFallen'&&variable.type==='Float64'&&!variable.dimensions?.length);
  if(terrain&&!rollers){
    for(const motion of ['stand','sit']){
      void motionPolicy(motion).catch(error=>{
        actions.delete(motion);
        console.warn('MicroDuck '+motion+' policy preload:',error);
      });
    }
  }
  const extras=rollers?[...collisionOutputs,...rollerOutputs]:collisionOutputs;
  const collisions=terrain?index.variables.filter(variable=>extras.includes(variable.name))
    .map(({name,dimensions})=>[name,scalarNames(name,dimensions)]):[];
  const obstacleInputs=terrain&&islandObstacles.every(name=>index.variables.some(variable=>variable.name===name))?
    islandObstacles.flatMap(name=>flatMatrix(name,islandObstacleSlots,7)):[];
  const {parameters}=wholeModelOptions(modelOptions('MicroduckJawLocked'));
  if(rollers){parameters['plant.leftSoleContact.k']=0;parameters['plant.rightSoleContact.k']=0;}
  const options={parameters,fixedValues:PAGE_FIXED_VALUES};
  let direct;
  function warm(){
    if(!terrain||boardwalk)return;
    const files=positionServo?offer.positionServo:offer.browser;
    if(!files&&positionServo)throw Error('MicroDuck position-servo build is missing');
    if(!files)return;
    direct??=import('./microduck-direct.mjs').then(({prepareMicroduckDirect})=>prepareMicroduckDirect(directory,files))
      .catch(error=>{
        if(positionServo){direct=undefined;throw error;}
        console.warn('MicroDuck direct runtime:',error);
      });
    return direct;
  }
  async function open(spawn){
    const create=await warm();
    if(create){
      try{return await create(options);}
      catch(error){if(positionServo)throw error;console.warn('MicroDuck direct initialization:',error);}
    }
    if(boardwalk){
      const origin={};
      if(spawn){
        const point=[spawn.site.x,spawn.site.y,spawn.top];
        for(const name of ['localOrigin','spawnSurface']){
          indexed(name,3).forEach((key,i)=>{origin[key]=point[i];});
        }
      }
      const session=await openFmuSession({index,base,parameters:{...hulls,...origin}});
      if(!session.dimensions){
        const shapes=new Map(index.variables.map(({name,dimensions})=>[name,dimensions??[]]));
        session.dimensions=name=>shapes.get(name);
      }
      session.fittedGround=true;
      return session;
    }
    const fittedGround=index.variables.some(variable=>variable.name==='plant.leftSoleContact.vertices');
    const session=await openFmuSession({index,base,...options,parameters:groundParameters(parameters,fittedGround)});
    session.fittedGround=fittedGround;
    return session;
  }
  function collisionBindings(model){
    if(!model.dimensions)return collisions;
    return extras.flatMap(name=>{
      const shape=model.dimensions(name);
      return shape?[[name,scalarNames(name,shape)]]:[];
    });
  }
  return {open,warm,numericFall,boardwalk,
    motionPolicy,collisionBindings,obstacleInputs,tensor:values=>new ort.Tensor('float32',values,[1,61])};
}

function runtimeFor(terrain,rollers,positionServo,boardwalk=false){
  const key=(rollers?'rollers':terrain?'island':'flat')+(positionServo?'-position':'')+(boardwalk?'-boardwalk':'');
  if(!runtimes.has(key))runtimes.set(key,loadRuntime(terrain,rollers,positionServo,boardwalk).catch(error=>{runtimes.delete(key);throw error;}));
  return runtimes.get(key);
}

export async function preloadMicroduck(rollers,positionServo=false){
  await (await runtimeFor(true,rollers,positionServo)).warm();
}

export async function openMicroduck(terrain=false,rollers=false,positionServo=false,{spawn,boardwalk:requested=false}={}){
  const {open,motionPolicy,collisionBindings,obstacleInputs,numericFall,tensor,boardwalk}=await runtimeFor(terrain,rollers,positionServo,
    requested&&terrain&&positionServo&&!rollers);
  const model=await open(spawn);
  // A direct plant may export a different manifold from the component FMU.
  const collisions=collisionBindings(model);
  // Position-servo reactors have their own inventory, independent of the component index.
  const hasNumericFall=model.dimensions?model.dimensions('poseFallen')?.length===0:numericFall;
  let bind,actionBinding,observe,commands,poses,ground,direct,holdPosition,homes,clockStart,stepIndex,priorMotion='walk';
  let obstacleBinding,obstacleValues,tofBinding,environment,gripOffset,neckRead;
  const tofValues=new Float64Array(129);
  const inputs=new Float64Array(controlNames.length);
  const directInputs=new Float64Array(17);
  const observationValues=new Float32Array(61);
  const observationTensor=tensor(observationValues);
  const flatSkateGround=rollers?new Float64Array(29):null;
  const encode=names=>JSON.stringify(names);
  function bindValues(){
    tofBinding=undefined;environment=gripOffset=neckRead=undefined;
    const soles=boardwalk?indexed('soleForce',2):contactForces;
    const frameNames=[...bodyNames,hasNumericFall?'poseFallen':'fallen',...(terrain?[...probeNames,...soles]:[]),
      ...collisions.flatMap(([,names])=>names)];
    if(model.dimensions?.('gripActive')){
      environment=model.bind_inputs(encode(['gripActive',...indexed('gripTarget',3),...indexed('gripVelocity',3),'waterHeight',...indexed('waterVelocity',3)]));
      gripOffset=frameNames.length;
      frameNames.push(...indexed('gripForce',3),'gripUtilization',...indexed('beakVelocity',3),'gripCapacity');
    }
    bind=model.bind_inputs(encode(controlNames));
    observe=model.bind_outputs(encode(indexed('policyObservation',61)));
    actionBinding=model.bind_inputs(encode(indexed('policyAction',14)));
    commands=model.bind_outputs(encode([...indexed('filteredCommand',3),...indexed('positionCommand',15)]));
    poses=model.bind_outputs(encode(frameNames));
    if(terrain){
      if(!boardwalk)ground=model.bind_inputs(encode([...indexed('groundHeight',17),...(rollers?[...indexed('wheelGroundHeight',4),...flatMatrix('wheelGroundSlope',4,2)]:[])]));
      if(obstacleInputs.length)obstacleBinding=model.bind_inputs(encode(obstacleInputs));
      if(obstacleBinding!==undefined&&obstacleValues)model.write_bound(obstacleBinding,obstacleValues);
      direct=model.bind_inputs(encode([...indexed('policyPosition',15),'usePolicyController','usePolicyPosition']));
      holdPosition=model.bind_outputs(encode(indexed('commandedPosition',15)));
      homes=model.read_bound(model.bind_outputs(encode(indexed('policyJointHome',14))));
      directInputs.fill(0);directInputs[16]=1;
    }
    priorMotion='walk';
    clockStart=model.time();stepIndex=0;
    inputs.fill(0);inputs[inputs.length-2]=inputs[inputs.length-1]=1;
  }
  function frame(){
    const values=model.read_bound(poses);
    if(!values.every(Number.isFinite))throw Error('Nonfinite MicroDuck pose');
    // Both FMI adapters return an owned snapshot. Keep its views together
    // when the worker transfers this tick to the renderer or the taxi.
    const sample={rig:values.subarray(0,180),fallen:!!values[180],time:model.time()};
    if(gripOffset!==undefined)sample.grip=values.subarray(gripOffset);
    if(terrain){
      sample.fittedGround=!!model.fittedGround;
      sample.probes=values.subarray(181,232);sample.soleForces=values.subarray(232,234);
      let offset=234;
      for(const [key,names] of collisions){sample[key]=values.subarray(offset,offset+names.length);offset+=names.length;}
      if(rollers){
        sample.soleForces[0]=sample.wheelLoad[0]+sample.wheelLoad[1];
        sample.soleForces[1]=sample.wheelLoad[2]+sample.wheelLoad[3];
        sample.rollers=true;
      }
    }
    return sample;
  }
  async function infer(motion,observation){
    const policy=await motionPolicy(motion);
    observationValues.set(observation);
    const result=await policy.run({[policy.inputNames[0]]:observationTensor});
    const actions=result[policy.outputNames[0]]?.data;
    if(actions?.length!==14||!actions.every(Number.isFinite))throw Error('Invalid MicroDuck '+motion+' policy output');
    return actions;
  }
  function step(){
    // Match the scheduled policy clock at every communication boundary.
    model.advance_to(clockStart+(stepIndex+1)*microduckDt);
    stepIndex++;
  }
  async function moveDirect(motion,twist,job){
    if(motion==='hold'){
      if(priorMotion!=='hold')directInputs.set(model.read_bound(holdPosition));
    }else{
      if(motion!==priorMotion&&['stand','sit','pick'].includes(motion))inputs.fill(0,3,17);
      inputs[inputs.length-2]=0;
      model.write_bound(bind,inputs);
      const observation=model.read_bound(observe);
      observation.set(motion==='roller'?[Math.max(-.5,Math.min(.6,twist[0])),0,Math.max(-.3,Math.min(.3,twist[2]))]:twist,
        policyCommandOffset);
      if(motion==='pick')observation.fill(0,policyCommandOffset+3);
      job?.phase('Control inputs and observation', 'input');
      const actions=await infer(motion==='hang'?'stand':motion,observation);
      job?.phase('ONNX inference', 'control');
      // Pollen's simulator uses unit-scale radians relative to the standing pose.
      // The FMU still computes the servo drive, joint stops and contact response.
      for(let joint=0;joint<policyJoint.length;joint++)directInputs[policyJoint[joint]]=homes[joint]+actions[joint];
      if(motion==='hang'){
        // Seat an upward pull toward the throat by pitching the nose down.
        // Both pitch axes are local +Z and the beak points along head -Z.
        neckRead??=model.bind_outputs(encode(['jointPosition[6]','jointPosition[7]',
          ...[7,8,10].flatMap(link=>[1,2,3].map(row=>'bodyRotation['+link+','+row+',3]'))]));
        const [qNeck,qHead,nx,ny,,hx,hy,,bx,by,bz]=model.read_bound(neckRead);
        const jn=ny*bx-nx*by,jh=hy*bx-hx*by;
        const correction=(bz-Math.sin(Math.PI/6))/(jn*jn+jh*jh+.08);
        const clip=(value,limit)=>Math.max(-limit,Math.min(limit,value));
        directInputs[5]=Math.max(-Math.PI/2,Math.min(Math.PI/3,qNeck+clip(jn*correction,.24)));
        directInputs[6]=clip(qHead+clip(jh*correction,.24),Math.PI/2);
      }
      inputs.set(actions,3);
    }
    model.write_bound(direct,directInputs);
    job?.phase('Command mapping', 'control');
    step();
    job?.phase('FMI solve', 'solve');
    inputs.set(directInputs.subarray(0,15),21);
    inputs[20]=1;
  }
  try{bindValues();}catch(error){model.free();throw error;}
  return {frame,get needsGroundInputs(){return ground!==undefined;},
    checkpoint(){
      if(!model.checkpoint)throw Error('This MicroDuck FMI component does not support state transfer');
      return {plant:model.checkpoint(),clockStart,stepIndex,priorMotion,inputs:inputs.slice(),directInputs:directInputs.slice()};},
    restore(saved){
      if(!Number.isFinite(saved?.clockStart)||!Number.isSafeInteger(saved.stepIndex)||saved.stepIndex<0||
        typeof saved.priorMotion!=='string'||!(saved.inputs instanceof Float64Array)||saved.inputs.length!==inputs.length||
        !(saved.directInputs instanceof Float64Array)||saved.directInputs.length!==directInputs.length)throw Error('Invalid MicroDuck control state');
      if(!model.restore)throw Error('This MicroDuck FMI component does not support state transfer');
      model.restore(saved.plant);clockStart=saved.clockStart;stepIndex=saved.stepIndex;priorMotion=saved.priorMotion;
      inputs.set(saved.inputs);directInputs.set(saved.directInputs);},
    setEnvironment(values){if(environment)model.write_bound(environment,values);},setTof({distance_mm,status,t_ns}){
    tofBinding??=model.bind_inputs(encode([...flatMatrix('lidarRange',8,8),...flatMatrix('lidarValid',8,8),'lidarTimestamp']));
    for(let i=0;i<64;i++){
      const valid=status[i]===5;
      tofValues[i]=valid?distance_mm[i]/1000:4;
      tofValues[64+i]=valid?1:0;
    }
    tofValues[128]=t_ns*1e-9;
    model.write_bound(tofBinding,tofValues);
  },reset(){model.reset();bindValues();return frame();},setObstacles(values){
    obstacleValues=values;
    if(obstacleBinding!==undefined)model.write_bound(obstacleBinding,values);
  },async advance(twist,heights,motion='walk',job){
    if(ground!==undefined){
      // A caller supplying only the 17 pad and four wheel heights describes level patches.
      if(flatSkateGround&&heights?.length===21){flatSkateGround.set(heights);heights=flatSkateGround;}
      model.write_bound(ground,heights);
    }
    if(rollers&&motion==='walk')motion='roller';
    if(terrain&&motion!=='walk'){
      await moveDirect(motion,twist,job);
      priorMotion=motion;
      return frame();
    }
    if(priorMotion==='sit'||priorMotion==='stand')inputs.fill(0,3,17);
    if(priorMotion!=='walk')inputs.fill(0,17,20);
    priorMotion='walk';
    inputs[inputs.length-2]=1;
    inputs.set(twist,0);
    model.write_bound(bind,inputs);
    const observation=model.read_bound(observe);
    job?.phase('Control inputs and observation', 'input');
    const actions=await infer('walk',observation);
    job?.phase('ONNX inference', 'control');
    inputs.set(actions,36);
    model.write_bound(actionBinding,inputs.subarray(36,50));
    const mapped=model.read_bound(commands);
    job?.phase('Command mapping', 'control');
    step();
    job?.phase('FMI solve', 'solve');
    inputs.set(actions,3);inputs.set(mapped.subarray(0,3),17);
    inputs[20]=1;inputs.set(mapped.subarray(3),21);
    return frame();
  },close:()=>model.free()};
}
