import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';

const base=pathToFileURL(resolve(process.argv[2]??'viewer/fmi3')+'/');
const {loadInstance}=await import(new URL('instance.mjs',base));
const read=async url=>new Response(await readFile(url));

for(const windNorth of [-6,6]){
  const boat=await loadInstance('Hobie16',{
    launchEast:-700,launchNorth:-700,launchHeading:0,launchSpeed:2,manualHelm:1,
    deckManual:1,jibCarInput:.4,jibTrimInput:0,trimInput:-1,windEast:-6,windNorth
  },read);
  try{
    const vertices=boat.get('cloth[2].vertex');
    assert(vertices[11]<vertices[2]-.30,'The cut lowers the clew below the tack');
    let clearance=Infinity;
    for(let step=0;step<750;step++){
      boat.advance(.01);
      if(step<400||step%10!==0)continue;
      const [side,loads,gaps,mainGap]=boat.getMany([
        'jibWorkingSide','jibSheetLoads','jibBlockClearance','mainBlockClearance'
      ]);
      const working=windNorth>0?0:1;
      if(mainGap<.0254&&Math.sign(side)===Math.sign(windNorth)&&loads[working]>1&&loads[1-working]===0){
        clearance=Math.min(clearance,gaps[working]);
      }
    }
    assert(clearance<.0254,`Full trim closes the loaded tackle on wind ${windNorth}: ${clearance} m`);
    console.log({windNorth,clearance});
  }finally{
    boat.close();
  }
}
