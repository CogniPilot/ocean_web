import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {duckChoirRadio,microduckChorale} from '../viewer/microduck-chorale.mjs';
import {boardwalkPatrol} from '../viewer/microduck-patrol.mjs';

const module=await WebAssembly.compile(await readFile(new URL('../models/Microduck/Resources/chorale/robotd.wasm',import.meta.url)));
const w=new WebAssembly.Instance(module).exports;
const handle=w.machine_new(28,4);
w.active(handle,true,0);
const state=(i,t)=>[...new Float64Array(w.memory.buffer,w.tick(i,t),5)];
assert.deepEqual(state(handle,0).slice(0,2),[10,-1]);
assert.equal(new Uint8Array(w.memory.buffer,w.beacon(),1)[0],0xc1);
assert.equal(state(handle,12)[1],-1,'upstream listens alone');
w.machine_free(handle);
function songSamples(seed){
  w.voice_start(seed,2,3,false);
  const samples=[];
  for(let i=0;i<60;i++){
    const ptr=w.voice_block(1+i*128/48000/.47619,128);
    samples.push(...new Float32Array(w.memory.buffer,ptr,128));
  }
  return samples;
}
const reference=songSamples(28);
assert.ok(reference.some(x=>Math.abs(x)>.01));
assert.deepEqual(reference,songSamples(28));
assert.notDeepEqual(reference,songSamples(7));
const patrol=boardwalkPatrol([[0,0],[10,0],[10,5],[0,5]],()=>.5);
let seated=false;
const frame={position:{x:.48,y:0,z:1},heading:Math.PI,time:1,choraleTarget:{x:0,y:0,z:1},choraleSlot:1,sitNearby(){seated=true;}};
assert.deepEqual(patrol.command(frame),[0,0,0]);assert.ok(seated);

const realClock=performance;let now=1000;
Object.defineProperty(globalThis,'performance',{configurable:true,value:{now:()=>now}});
try{
  const clients=new Map(),channels=new Map(),leads=new Set(['a']);
  const camera={position:{x:0,y:0,z:1},matrixWorld:{elements:[1,0,0]}};
  function duck(x,ready){return {subject:{position:{x,y:0,z:1}},seatedForChorale:ready,
    setChoraleTarget(target){this.target=target;},setSingingMouth(mouth,part,head){Object.assign(this,{mouth,part,head});}};}
  for(const id of ['a','b']){
    const radio=duckChoirRadio(),controller=new AbortController(),levels=new Map(),messages=[];
    const channel={async send(rows){messages.push(structuredClone(rows));for(const [peer,other] of channels)if(peer!==id)other.onMessage(rows,{peerId:id});}};
    channels.set(id,channel);radio.bind(channel,id);
    clients.set(id,{radio,controller,levels,messages,choir:microduckChorale(radio,()=>null,controller.signal,
      (name,_,volume)=>levels.set(name,volume),async()=>module),ducks:new Map([['microduck',duck(0,false)]])});
  }
  async function seconds(seconds){
    const end=now+1000*seconds;
    while(now<end){
      for(const [id,c] of clients)c.choir.update(now,c.ducks,leads.has(id)?'microduck':undefined,camera,true,true);
      now+=20;await Promise.resolve();
    }
  }
  const a=clients.get('a'),b=clients.get('b');
  const rows=c=>c.messages.at(-1)??[];
  const singerRows=()=>[...rows(a),...rows(b)].filter(r=>r.frame&&!r.frame.solo);
  await seconds(4);
  assert.equal(rows(a)[0].frame.solo,true);
  assert.equal(rows(a)[0].beacon[1],0);
  a.ducks.set('microduck-patrol',duck(.6,true));b.ducks.set('microduck-patrol',duck(.8,true));
  await seconds(14);
  assert.equal(singerRows().length,3);
  assert.deepEqual(singerRows().map(r=>r.frame.part).sort(),[0,2,3]);
  assert.ok(singerRows().every(r=>r.beacon[0]===0xc1&&r.beacon[1]===r.frame.piece));
  const initialRound=singerRows()[0].beacon[8];
  leads.add('b');await seconds(12);
  const quartet=singerRows();
  assert.equal(quartet.length,4);
  assert.deepEqual(quartet.map(r=>r.frame.part).sort(),[0,1,2,3]);
  const seats=quartet.slice().sort((l,r)=>l.beacon[3]-r.beacon[3]).map(r=>r.frame.part);
  assert.deepEqual(seats,[0,1,2,3],'Pollen register seating');
  assert.ok(a.ducks.get('microduck').head?.some(v=>v!==0),'score drives head choreography');
  const seen=new Set(quartet.map(r=>r.beacon[8]));
  assert.equal(seen.size,1);
  assert.ok(a.messages.some(rows=>rows.some(r=>r.frame&&!r.frame.solo&&r.frame.beat<=-4)),'silent robot count-in');
  await seconds(62);
  assert.notEqual(singerRows()[0].beacon[8],initialRound,'next piece gets a new round');
  const peer=b.radio.peers.get('a');
  channels.get('b').onMessage([{beacon:[1,2,3]}],{peerId:'a'});
  assert.equal(b.radio.peers.get('a'),peer);
  leads.clear();await seconds(1);
  for(const c of clients.values()){
    assert.equal(c.ducks.get('microduck-patrol').target,undefined);
    assert.equal(c.ducks.get('microduck-patrol').mouth,0);
    c.controller.abort();
  }
}finally{Object.defineProperty(globalThis,'performance',{configurable:true,value:realClock});}
console.log('Robotd idle beacons, solo, count-in, register casting, late joins, rounds, expressive motion and seeded audio passed.');
