import assert from 'node:assert/strict';
import {WaterReflectionBudget,waterReflectionTiers} from '../viewer/water-reflection-budget.mjs';

const budget=new WaterReflectionBudget(1000/30);
let clock=0,simTime=0;
const changes=[];
function frame(gap,work,physicsRate=1){
  clock+=gap;
  simTime+=gap*physicsRate/1000;
  const reason=budget.sample({endMs:clock,gapMs:gap,previousDrawMs:work,time:simTime},true);
  if(reason)changes.push([budget.level,reason]);
}
function frames(count,gap,work,physicsRate){
  for(let i=0;i<count;i++)frame(gap,work,physicsRate);
}

frame(33,18);
frame(250,220);
frames(31,33,18);
assert.equal(budget.level,0,'An isolated stall keeps full quality');

frames(64,50,40);
assert.deepEqual(changes,[[1,'frame deadlines'],[2,'frame deadlines'],[3,'frame deadlines']]);
assert.equal(waterReflectionTiers[budget.level].intervalMs,Infinity);

frames(185,33,17,.75);
assert.equal(budget.level,3,'A slow physics clock prevents an upgrade');
frames(100,33,17);
assert.equal(budget.level,3,'A short recovery prevents an upgrade');
frames(290,33,17);
assert.deepEqual(changes.slice(3),[[2,'steady headroom'],[1,'steady headroom'],[0,'steady headroom']]);

frames(240,33,17,.75);
assert.equal(budget.level,0,'Physics behind realtime alone keeps water quality');
budget.pause();
frame(3000,2800);
frames(31,33,18);
assert.equal(budget.level,0,'Returning to a view discards a suspended interval');
