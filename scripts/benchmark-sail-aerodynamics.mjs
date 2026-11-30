// Run the same flat-water sailing cases against each aero method in one FMU.
// node scripts/benchmark-sail-aerodynamics.mjs [runtime directory] [ticks] [modes, e.g. 0,1]
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const [directory='viewer/fmi3',count='500',requestedModes]=process.argv.slice(2);
const ticks=Number(count);
assert(Number.isSafeInteger(ticks)&&ticks>=100,'Use at least 100 physics ticks');
const runtime=pathToFileURL(resolve(directory)+'/');
const {prepareInstance}=await import(new URL('instance.mjs',runtime));
const read=async url=>new Response(await readFile(url));
const create=await prepareInstance('Hobie16',read);
const fields=['heading','heel','surge','sway','sailForward','sailPort'];
const methodInput='sailVortexLattice',dt=.01,warmup=200;
const cases=[
  {label:'upwind-port',angle:48,wind:6},
  {label:'upwind-starboard',angle:-48,wind:6},
  {label:'beam-reach',angle:90,wind:9},
  {label:'broad-reach',angle:132,wind:9}
];

function seed(test){
  const heading=-2.1,windToward=heading+Math.PI+test.angle*Math.PI/180;
  return {
    launchEast:-1200,launchNorth:-1200,launchHeading:heading,launchHeight:.20,launchSpeed:2,
    windEast:test.wind*Math.cos(windToward),windNorth:test.wind*Math.sin(windToward),
    currentEast:0,currentNorth:0,downhaulInput:.5,manualHelm:0,reachTrial:1
  };
}

function moments(values){
  const sorted=[...values].sort((a,b)=>a-b);
  return {
    mean:values.reduce((sum,value)=>sum+value,0)/values.length,
    p50:sorted[Math.ceil(.50*sorted.length)-1],
    p95:sorted[Math.ceil(.95*sorted.length)-1]
  };
}

const reference=await create(seed(cases[0]));
const hasVlm=reference.has(methodInput);
reference.close();
const modes=requestedModes?.split(',').map(Number)??(hasVlm?[0,1]:[0]);
assert(modes.length&&modes.every(mode=>Number.isInteger(mode)&&mode>=0&&mode<=2));
assert(hasVlm||modes.every(mode=>mode===0),'This FMU only has the legacy aerodynamic model');
const names=['legacy','steady-vlm','unsteady-vlm'];

async function run(test,mode){
  const boat=await create({...seed(test),...(hasVlm?{[methodInput]:mode}:{})});
  try{
    for(let i=0;i<warmup;i++)boat.advance(dt);
    const stepMs=[],sampleMs=[];
    let speedSum=0,heelSum=0,largestHeel=0,headingError=0,sampleCount=0;
    const drive=[0,0],side=[0,0],applied=[0,0,0];
    const observeApplied=boat.has('activeSailAerodynamics');
    let peakCirculation=0;
    for(let i=0;i<ticks;i++){
      const started=performance.now();
      boat.advance(dt);
      const advanced=performance.now();
      stepMs.push(advanced-started);
      if(i%10!==9)continue;
      const [heading,heel,surge,sway,forward,port]=boat.getMany(fields);
      if(observeApplied){
        const actual=boat.get('activeSailAerodynamics');
        assert(Number.isInteger(actual)&&actual>=0&&actual<=2,test.label+' applied method');
        applied[actual]++;
      }
      if(boat.has('sailCirculation')){
        const gamma=boat.get('sailCirculation');
        assert(gamma.every(Number.isFinite),test.label+' '+names[mode]+' circulation');
        peakCirculation=Math.max(peakCirculation,...gamma.map(Math.abs));
      }
      sampleMs.push(performance.now()-advanced);
      assert([heading,heel,surge,sway,...forward,...port].every(Number.isFinite),test.label+' '+names[mode]);
      sampleCount++;
      speedSum+=Math.hypot(surge,sway);
      heelSum+=heel;
      largestHeel=Math.max(largestHeel,Math.abs(heel));
      headingError+=Math.abs(Math.atan2(Math.sin(heading+2.1),Math.cos(heading+2.1)));
      for(let sail=0;sail<2;sail++){drive[sail]+=forward[sail];side[sail]+=port[sail];}
    }
    const elapsed=stepMs.reduce((sum,ms)=>sum+ms,0)+sampleMs.reduce((sum,ms)=>sum+ms,0);
    return {
      case:test.label,windMps:test.wind,trueWindAngleDeg:test.angle,method:names[mode],ticks,warmup,
      stepMs:moments(stepMs),sampleMs:moments(sampleMs),stepsPerSecond:1000*ticks/elapsed,
      averageGroundSpeedMps:speedSum/sampleCount,averageHeelDeg:heelSum*180/Math.PI/sampleCount,
      peakHeelDeg:largestHeel*180/Math.PI,averageHeadingErrorDeg:headingError*180/Math.PI/sampleCount,
      sailDriveN:drive.map(value=>value/sampleCount),sailSideN:side.map(value=>value/sampleCount),peakCirculation,
      appliedSamples:observeApplied?Object.fromEntries(names.map((name,index)=>[name,applied[index]])):undefined
    };
  }finally{boat.close();}
}

for(let i=0;i<cases.length;i++){
  const order=i%2===0?modes:[...modes].reverse();
  for(const mode of order)console.log(JSON.stringify(await run(cases[i],mode)));
}
