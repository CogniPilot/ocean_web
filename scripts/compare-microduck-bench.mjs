// Replay BAM's recorded pendulum inputs against the two Ocean actuator laws.
// Usage: node scripts/compare-microduck-bench.mjs <extracted xl330_raw.zip directory>
import {readdir,readFile} from 'node:fs/promises';
import {join} from 'node:path';

const directory=process.argv[2];
if(!directory)throw Error('Pass the directory containing the extracted XL330 JSON recordings');
const kt=.3459739511711113,resistance=2.501880848390462;
const errorGain=200*4096/(2*Math.PI*256*885);
const clamp=(x,limit)=>Math.max(-limit,Math.min(limit,x));

function replay(log,electrical){
  // The measured supply isolates the actuator from the battery model. Hold winding resistance at ambient.
  const entries=log.entries,armMass=log['arm-mass'],length=log.length;
  const inertia=(log.mass+armMass/3)*length**2+(electrical ? .001573222677933975 : .0018);
  const gravity=(log.mass+armMass/2)*9.80665*length;
  let angle=entries[0].position,speed=entries[0].speed,absoluteError=0,duration=0;
  for(let i=1;i<entries.length;i++){
    const input=entries[i-1],dt=entries[i].timestamp-input.timestamp;
    if(!(dt>0&&Number.isFinite(input.input_volts)))throw Error('Invalid bench sample');
    const steps=Math.ceil(dt/.0005),h=dt/steps;
    for(let j=0;j<steps;j++){
      const error=input.goal_position-angle;
      const torque=electrical
        ? kt*(input.input_volts*clamp(errorGain*error,1)-kt*speed)/resistance
          -.011919956825702578*Math.tanh(speed/.005)-.005788445053875673*speed
        : clamp(.55*error,.96)-.0048*Math.tanh(speed/.005)-.053*speed;
      speed+=h*(torque-gravity*Math.sin(angle))/inertia;
      angle+=h*speed;
    }
    absoluteError+=dt*Math.abs(angle-entries[i].position);
    duration+=dt;
  }
  return absoluteError/duration;
}

const errors={position:[],electrical:[]};
for(const file of (await readdir(directory,{recursive:true})).filter(name=>name.endsWith('.json')).sort()){
  const log=JSON.parse(await readFile(join(directory,file),'utf8'));
  if(log.motor!=='xl330'||log.kp!==200||!log.entries.every(e=>e.torque_enable))continue;
  errors.position.push(replay(log,false));
  errors.electrical.push(replay(log,true));
}
if(!errors.position.length)throw Error('No continuously driven XL330 gain-200 recordings');
const mean=values=>values.reduce((a,b)=>a+b,0)/values.length;
console.log(JSON.stringify({recordings:errors.position.length,meanOfRunMeanAbsoluteErrorsRad:{
  position:mean(errors.position),electrical:mean(errors.electrical)}},null,2));
