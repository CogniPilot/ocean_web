import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {duckChoirRadio,microduckChorale,performanceAt,singingMouth} from '../viewer/microduck-chorale.mjs';
import {boardwalkPatrol} from '../viewer/microduck-patrol.mjs';

const resources=new URL('../models/Microduck/Resources/chorale/',import.meta.url);
const scores=JSON.parse(await readFile(new URL('scores.json',resources)));
const [strut,wistful]=scores;
assert.equal(performanceAt(scores,0).offset,-3*strut.beat);
assert.equal(performanceAt(scores,strut.duration+4*strut.beat+.001).score,wistful);
for(const score of scores){
  for(const [role,notes] of Object.entries(score.parts)){
    const [start,duration,open]=notes[0];
    assert.equal(singingMouth(notes,start+.1*duration),open);
    assert.equal(singingMouth(notes,start+.96*duration),.2*open);
    assert.equal((await readFile(new URL(score.name+'-'+role+'.ogg',resources))).subarray(0,4).toString(),'OggS');
  }
}

const patrol=boardwalkPatrol([[0,0],[10,0],[10,5],[0,5]],()=>.5);
let seated=false;
const frame={position:{x:.48,y:0,z:1},heading:Math.PI,time:1,
  choraleTarget:{x:0,y:0,z:1},choraleSlot:1,sitNearby(){seated=true;}};
assert.deepEqual(patrol.command(frame),[0,0,0]);
assert.equal(seated,true);
assert.ok(patrol.command({...frame,heading:0,choraleTarget:null})[0]>0);

const clock=performance,fetcher=globalThis.fetch;
let now=1000;
Object.defineProperty(globalThis,'performance',{configurable:true,value:{now:()=>now}});
globalThis.fetch=async()=>({ok:true,json:async()=>scores});
try{
  const channels=new Map(),views=new Map();
  const camera={position:{x:0,y:0,z:1},matrixWorld:{elements:[1,0,0]}};
  const duck=(x,ready)=>({subject:{position:{x,y:0,z:1}},seatedForChorale:ready,
    setChoraleTarget(target){this.target=target;},setSingingMouth(mouth){this.mouth=mouth;}});
  for(const id of ['a','b']){
    const radio=duckChoirRadio(),controller=new AbortController();
    const channel={async send(packet){
      for(const [peer,other] of channels)if(peer!==id)other.onMessage(packet,{peerId:id});
    }};
    channels.set(id,channel);radio.bind(channel,id);
    views.set(id,{radio,choir:microduckChorale(radio,()=>null,controller.signal),controller,
      ducks:new Map([['microduck',duck(0,false)],['microduck-patrol',duck(.6,true)]])});
  }
  const leads=new Set(['a']);
  async function step(){
    for(const [id,view] of views)view.choir.update(now,view.ducks,leads.has(id)?'microduck':undefined,camera,true,true);
    now+=100;
    await new Promise(resolve=>setImmediate(resolve));
  }
  for(let i=0;i<25;i++)await step();
  const a=views.get('a'),b=views.get('b');
  const initialSeats=new Map(b.radio.peers.get('a').seats);
  assert.deepEqual([...initialSeats.values()].sort(),['alto','bass','soprano']);
  leads.add('b');
  for(let i=0;i<8;i++)await step();
  const seats=new Map(b.radio.peers.get('a').seats);
  assert.equal(seats.size,4);
  for(const [id,part] of initialSeats)assert.equal(seats.get(id),part);
  assert.equal(seats.get('b/0'),'tenor');
  assert.ok(Math.abs(b.radio.peers.get('a').origin-1)<1e-9);
  assert.ok(b.ducks.get('microduck-patrol').target);
  const previous=b.radio.peers.get('a');
  channels.get('b').onMessage({lead:15,seats:[]},{peerId:'a'});
  assert.equal(b.radio.peers.get('a'),previous);
  leads.clear();
  for(let i=0;i<8;i++)await step();
  for(const view of [a,b]){
    assert.equal(view.ducks.get('microduck-patrol').target,undefined);
    assert.equal(view.ducks.get('microduck-patrol').mouth,0);
    view.controller.abort();
  }
}finally{
  Object.defineProperty(globalThis,'performance',{configurable:true,value:clock});
  globalThis.fetch=fetcher;
}
console.log('Both chorales, four stable seats, late joining, note cues, patrol approach and release passed.');
