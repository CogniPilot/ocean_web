// Exercise the same compiled Co-Simulation models and batched reads as the HUD.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {loadInstance} from '../viewer/fmi3/instance.mjs';

const read=async url=>new Response(await readFile(url));
const sensor=await loadInstance('MicroduckPerception',{},read);
const singer=await loadInstance('MicroduckSingalong',{},read);
const close=(a,b,tolerance=1e-8)=>assert.ok(Math.abs(a-b)<tolerance,`${a} vs ${b}`);

const beams=sensor.get('beam');
const slants=[],noise=[],distances=[],statuses=[];
for(let row=0;row<8;row++)for(let col=0;col<8;col++){
  const i=8*row+col,[front,left,up]=beams.slice(3*i,3*i+3);
  close(Math.hypot(front,left,up),1);
  close(Math.atan2(left,front)*180/Math.PI,(3.5-col)*45/8);
  close(Math.asin(up)*180/Math.PI,(3.5-row)*45/8);
  // Include a plane one metre in front of the sensor, misses and range boundaries.
  const slant=[1/front,-1,0,4,4.001,.75,.5,1.5][col],normal=row%3-1;
  slants.push(slant);noise.push(normal);
  const valid=slant>=0&&slant<=4;
  statuses.push(valid?5:255);
  distances.push(valid?Math.floor(1000*Math.max(0,slant+normal*(.003+.020*slant/4))):0);
}
sensor.set('slant',slants);sensor.set('gaussian',noise);
assert.deepEqual(sensor.getMany(['distanceMm','zoneStatus']),[distances,statuses]);

function sound(frames) {
  let prior=[.003,0,0,0,0];
  const states=[];
  for(const rms of frames) {
    sensor.set('rms',rms);sensor.set('prior',prior);
    const [next,event]=sensor.getMany(['next','eventCode']);
    states.push({next,event});prior=next;
  }
  return states;
}
const repeat=(n,value)=>Array(n).fill(value);
for(const [duration,event] of [[1,1],[12,1],[13,2],[30,2]]){
  const states=sound([...repeat(duration,.1),0,0,0,.1,...repeat(30,0),.1]);
  assert.equal(states[0].next[1],1);assert.equal(states[0].next[4],32);
  assert.deepEqual(states.filter(s=>s.event).map(s=>s.event),[event]);
  assert.equal(states[duration+2].next[3],31);
  assert.equal(states[duration+3].next[1],0,'cooldown');
  assert.equal(states.at(-1).next[1],1,'rearm');
}
const continuous=sound(repeat(95,.1));
assert.equal(continuous.at(-1).next[1],0);
close(continuous.at(-1).next[0],.05);
assert.ok(continuous.every(s=>s.event===0));
assert.ok(sound(repeat(64,.001)).every(s=>s.next[4]===0));

const profiles=[
  [6.35,2.23,3.48,2.33,4.38,4.09,2.52,5.19,2.39,3.66,2.29,2.88],
  [6.33,2.68,3.52,5.38,2.60,3.53,2.54,4.75,3.98,2.69,3.34,3.17],
];
const outputs=['chroma','tonic','minor','confidence','correlation','voicing','level'];
for(const [minor,profile] of profiles.entries())for(let tonic=0;tonic<12;tonic++){
  const bands=repeat(60,0),history=repeat(12,0);
  for(let i=0;i<12;i++)bands[(i+tonic)%12+12*(i%5)]=profile[i];
  singer.set('history',history);singer.set('pitchEnergy',bands);
  singer.set('rms',.1);singer.set('elapsed',.032);
  for(let frame=0;frame<64;frame++)singer.set('history',singer.get('chroma'));
  const [chroma,pitch,scale,margin,match,notes,level]=singer.getMany(outputs);
  assert.equal(pitch,tonic);assert.equal(scale,minor);close(match,1);
  assert.ok(margin>.1);close(level,.3);
  close(chroma.reduce((a,b)=>a+b),1-Math.exp(-65*.032/3));
  assert.ok(notes.every((n,i)=>Number.isInteger(n)&&(!i||n>notes[i-1])));
  assert.deepEqual(notes.map(n=>n%12),[tonic,(tonic+7)%12,(tonic+(minor?3:4))%12,tonic]);
}
singer.set('rms',0);assert.equal(singer.get('level'),0);
singer.set('rms',.2);singer.set('history',repeat(12,0));singer.set('pitchEnergy',repeat(60,1));
assert.equal(singer.get('level'),0,'flat chroma');
singer.set('pitchEnergy',repeat(60,0));assert.equal(singer.get('level'),0,'silence');
sensor.close();singer.close();
console.log('Passed all 64 ray directions and returns, microphone event boundaries and cooldown, and all 24 transposed keys and four-part voicings.');
