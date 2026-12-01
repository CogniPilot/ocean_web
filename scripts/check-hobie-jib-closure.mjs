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
      if(mainGap<.0254&&Math.sign(side)===Math.sign(windNorth)&&loads[working]>1&&loads[1-working]<2){
        clearance=Math.min(clearance,gaps[working]);
      }
    }
    assert(clearance<.0254,`Full trim closes the loaded tackle on wind ${windNorth}: ${clearance} m`);
    console.log({windNorth,clearance});
  }finally{
    boat.close();
  }
}

// A manual command can load the windward sheet while the other remains free.
for(const command of [-1,1]){
  const boat=await loadInstance('Hobie16',{
    launchEast:-700,launchNorth:-700,launchHeading:0,launchSpeed:2,manualHelm:1,
    deckManual:1,jibCarInput:.4,windEast:-6,windNorth:command*6,
    jibSheetCommand:command,mainsheetCommand:.6
  },read);
  try{
    const working=command<0?0:1;
    assert.equal(boat.get('jibWorkingSide'),-command);
    let load=0;
    for(let step=0;step<450;step++){
      boat.advance(.01);
      const loads=boat.get('jibSheetLoads');
      assert(loads[1-working]<2,'A released sheet carries only its passive weight');
      load=Math.max(load,loads[working]);
    }
    assert(load>5,'The selected windward sheet gains load');
    assert(Math.abs(boat.get('payout')-(.012+.578*.6))<.001,'The mainsheet follows the payout command');
    boat.set('jibSheetCommand',0);boat.advance(.01);
    const passiveLoads=Array.from(boat.get('jibSheetLoads'));
    assert(passiveLoads.every(value=>value>0&&value<2),'Neutral releases both sheets while retaining their weight');
    boat.set('jibSheetCommand',2);boat.advance(.01);
    assert(boat.get('jibTrimTarget')<1,'Auto jib resumes with manual travelers');
    console.log({command,load,centerLoads:passiveLoads});
  }finally{
    boat.close();
  }
}

for(const windNorth of [-3,3]){
  const boat=await loadInstance('Hobie16',{
    launchEast:-700,launchNorth:-700,launchHeading:0,launchSpeed:2,manualHelm:1,
    windEast:-5,windNorth,jibSheetCommand:2,mainsheetCommand:0
  },read);
  try{
    const working=windNorth>0?0:1;
    let closed=0;
    for(let i=0;i<900;i++){
      boat.advance(.01);
      if(i>=600&&i%10===0&&boat.get('jibBlockClearance')[working]<.0254)closed++;
    }
    assert.equal(boat.get('jibTrimTarget'),0,'Auto jib aims for block to block upwind');
    assert(closed>=24,'The working jib stays within an inch of block to block upwind');
    assert.equal(boat.get('jibPurchase'),1);
    assert.equal(boat.get('purchase'),1);
  }finally{boat.close();}
}
