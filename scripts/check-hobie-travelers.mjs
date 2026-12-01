import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const base=pathToFileURL(resolve(process.argv[2]??'viewer/fmi3')+'/');
const {loadInstance}=await import(new URL('instance.mjs',base));
const read=async url=>new Response(await readFile(url));
async function setting(speed,angle,extra={}){
  const bow=angle*Math.PI/180;
  const boat=await loadInstance('Hobie16',{launchHeading:0,manualHelm:0,
    windEast:-speed*Math.cos(bow),windNorth:-speed*Math.sin(bow),...extra},read);
  const [main,jib,payout,line,min,max,jibAtLaunch]=boat.getMany(['mainCarTarget','jibCarTarget','autoPayout','travelerCommand','travelerMinLine','travelerMaxLine','jibCar']);
  return {main,jib,payout,ease:(line-min)/(max-min),jibAtLaunch};
}
const light=await setting(3,50),moderate=await setting(8,50),gust=await setting(15,50);
const heavyCrew=await setting(15,50,{ballastMass:135});
const otherTack=await setting(8,-50),downwind=await setting(8,150);
const manual=await setting(8,50,{deckManual:1,mainCarInput:.66,jibCarInput:.72});
console.log({light,moderate,gust,heavyCrew,otherTack,downwind,manual});
assert(light.main<.03&&Math.abs(light.jib-.50)<1e-9);
assert.equal(light.jibAtLaunch,.53);
assert(moderate.main<.03,'Automatic upwind trim keeps the main centered in moderate wind');
assert(moderate.jib>=.50&&moderate.jib<=.56);
assert(gust.main>.15&&gust.main<.25&&gust.jib>moderate.jib,'Heavy-air upwind trim travels out by part of the rail');
assert(Math.abs(gust.payout-.030)<1e-9,'Automatic upwind trim hauls the main with enough lead for the battens to twist');
assert(heavyCrew.main<gust.main&&heavyCrew.jib<gust.jib);
assert.deepEqual(otherTack,moderate);
assert(downwind.main>.8&&downwind.jib>.8);
assert(Math.abs(manual.ease-.66)<1e-9);
assert.equal(manual.jib,.72);

async function rig(windNorth,step=.01,extra={}){
  const boat=await loadInstance('Hobie16',{launchEast:-140,launchNorth:-80,launchHeading:0,
    launchSpeed:windNorth?2:0,manualHelm:1,deckManual:1,jibCarInput:.40,jibTrimInput:.07,
    windEast:windNorth?-6:0,windNorth,...extra},read);
  const advance=seconds=>{
    for(let t=0;t<Math.round(seconds/step);t++)boat.advance(step);
    assert(boat.getMany(['mainCar','travelerVelocity','travelerTension','heel']).every(Number.isFinite));
  };
  return {boat,advance};
}
function peakJibLoads(boat,advance,seconds){
  const peaks=[0,0];
  for(let i=0;i<Math.round(seconds/.05);i++){
    advance(.05);
    boat.get('jibSheetLoads').forEach((load,side)=>{peaks[side]=Math.max(peaks[side],load);});
  }
  return peaks;
}
const {boat:calm,advance:advanceCalm}=await rig(0);
advanceCalm(2);
calm.set('mainCarInput',1);
advanceCalm(2.5);
assert(calm.get('travelerEase')>.97&&calm.get('travelerTension')===0);
assert(Math.abs(calm.get('mainCar'))<.025,'Easing an unloaded traveler cannot drive the car sideways');

for(const [windNorth,step] of [[-6,.01],[6,.02]]){
  const {boat,advance}=await rig(windNorth,step);
  advance(2);
  const loads=peakJibLoads(boat,advance,1);
  const [initial,jib,working,pins,spans,purchase]=boat.getMany([
    'mainCar','jibCar','jibWorkingSide','jibSheetPins','lineSpan','jibPurchase'
  ]);
  assert.equal(purchase,1);
  const selected=working>0?0:1;
  assert(loads[selected]>1&&loads[1-selected]<2,'The working sheet carries the load while the lazy sheet retains its weight');
  for(let i=0;i<2;i++){
    const expected=Math.hypot(...Array.from({length:3},(_,k)=>
      (pins[6*i+3+k]+pins[6*i+6+k])/2-pins[k]));
    assert(Math.abs(spans[i+1]-expected)<1e-10,'The direct sheet spans from the center of the lead to the clew');
  }
  boat.set('mainCarInput',1);
  advance(2.7);
  const released=boat.get('mainCar');
  assert(working*released>working*initial+.2,'Sheet load moves the released traveler leeward');
  const mounts=boat.get('travelerMounts');
  const legLength=(fixed,car)=>Math.hypot(...Array.from({length:3},(_,k)=>
    mounts[3*car+k]-mounts[3*fixed+k]+(k===1?released:0)));
  assert(Math.abs(boat.get('travelerSpan')-legLength(0,1)-legLength(3,2))<1e-10,
    'The two exposed spans use the cam eye and aft crossbar deadeye locations');
  assert(mounts[11]<mounts[8]&&mounts[9]<mounts[6],'The return line descends aft to the beam');
  assert(Math.abs(released)<.93,'The car stays on the rail');
  assert(Math.abs(boat.get('jibCar')-jib)<.001&&Math.abs(boat.get('jibSheet')-.07)<.001,
    'The traveler line and jib controls are independent');
  boat.set('jibTrimInput',1);
  advance(2.4);
  assert(boat.get('jibSheetLoads').every(load=>load<2),'Eased sheets only carry their own weight');
  boat.set('mainCarInput',0);
  boat.set('jibTrimInput',.07);
  advance(2.5);
  const newLoads=peakJibLoads(boat,advance,1);
  const [hauled,tension]=boat.getMany(['mainCar','travelerTension']);
  assert(Math.abs(hauled)<Math.abs(released)/3&&tension>0,'Hauling the line pulls the car inboard');
  assert(newLoads[selected]>1&&newLoads[1-selected]<2,'The working sheet takes the hauled load');
  console.log({windNorth,step,initial,released,hauled,tension,jibTailLoad:newLoads[selected]});
}

for(const windNorth of [-6,6]){
  const lateralDistance=[];
  for(const extra of [{jibExtraHaul:0},{}]){
    const {boat,advance}=await rig(windNorth,.01,{jibTrimInput:0,...extra});
    advance(6);
    const loads=peakJibLoads(boat,advance,1);
    const [working,pins]=boat.getMany(['jibWorkingSide','jibSheetPins']);
    const selected=working>0?0:1;
    assert(loads[selected]>1&&loads[1-selected]<2,'Full trim loads the working jib sheet');
    lateralDistance.push(Math.abs(pins[1]));
    boat.close();
  }
  assert(lateralDistance[1]<lateralDistance[0]-.10,'Full trim brings the loaded clew at least 10 cm farther inboard');
}

const {boat:tacking,advance:advanceTack}=await rig(-6);
advanceTack(2);
assert(peakJibLoads(tacking,advanceTack,1)[1]>1);
tacking.set('windNorth',6);
advanceTack(2);
const [portLoad,starboardLoad]=peakJibLoads(tacking,advanceTack,1);
assert(portLoad>1&&starboardLoad<2,'The load transfers to the opposite jib sheet when the wind crosses the bow');
