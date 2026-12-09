// Exercise recovery without depending on a public signaling relay.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {joinFleetRoom} from '../viewer/fleet-room.mjs';
import {packStateFrame, readStateFrame, stateAction, StatePresentation} from '../viewer/fleet-state.mjs';

test('discovery continues with a local sailor and after a WebRTC join',t=>{
  t.mock.timers.enable({apis:['setTimeout','setInterval']});
  const counts={refresh:0,announce:0},network={
    reannounce(){counts.announce++;},getPeers(){return {};},leave(){}
  };
  let bus;
  t.mock.method(globalThis,'BroadcastChannel',function(){
    bus={postMessage(){},close(){}};
    return bus;
  });
  const room=joinFleetRoom({selfId:'a',joinRoom:()=>network,
    refreshRelaySubscriptions(){counts.refresh++;}
  },{appId:'test'},'discovery');
  bus.onmessage({data:{type:'hello',from:'local'}});
  t.mock.timers.tick(6500);
  t.mock.timers.tick(810);
  assert.equal(counts.refresh,1);
  assert.equal(counts.announce,1);
  network.onPeerJoin('remote');
  t.mock.timers.tick(13000);
  t.mock.timers.tick(810);
  assert.equal(counts.announce,2);
  room.leave();
  t.mock.timers.tick(90000);
  assert.equal(counts.announce,2);
});

test('a pending snapshot on a departed link cannot block its replacement',async t=>{
  const sends=[],network={getPeers:()=>({}),reannounce(){},leave(){},
    makeAction:()=>({send:()=>new Promise(resolve=>sends.push(resolve))})
  };
  const room=joinFleetRoom({selfId:'a',joinRoom:()=>network},{appId:'test'},'snapshots');
  t.after(()=>room.leave());
  const action=room.makeAction('pose',{latest:true});
  network.onPeerJoin('b');
  const old=action.send(1);
  network.onPeerLeave('b');
  network.onPeerJoin('b');
  const current=action.send(2);
  assert.equal(sends.length,2);
  sends[0]();
  await old;
  await action.send(3);
  assert.equal(sends.length,2);
  sends[1]();
  await current;
  const next=action.send(4);
  assert.equal(sends.length,3);
  sends[2]();
  await next;
});

test('excluded peers cannot rejoin over either transport',t=>{
  let bus,receive,closed=0;
  t.mock.method(globalThis,'BroadcastChannel',function(){
    bus={postMessage(){},close(){}};
    return bus;
  });
  const network={getPeers:()=>({b:{close(){closed++;}}}),reannounce(){},leave(){},makeAction(){
    const action={send(){return Promise.resolve();}};
    receive=()=>action.onMessage('pose',{peerId:'b'});
    return action;
  }};
  const room=joinFleetRoom({selfId:'a',joinRoom:()=>network},{appId:'test'},'moderation');
  t.after(()=>room.leave());
  const events=[],action=room.makeAction('pose');
  room.onPeerJoin=id=>events.push(['join',id]);
  room.onPeerLeave=id=>events.push(['leave',id]);
  action.onMessage=(_,meta)=>events.push(['receive',meta.peerId]);
  const post=(type,from)=>bus.onmessage({data:{type,from,action:'pose',data:'hello'}});
  network.onPeerJoin('b');post('hello','b');receive();
  room.exclude('b');network.onPeerLeave('b');receive();post('data','b');
  network.onPeerJoin('b');post('hello','b');network.onPeerLeave('b');
  post('hello','c');post('data','c');
  assert.equal(closed,2);
  assert.deepEqual(events,[['join','b'],['receive','b'],['leave','b'],['join','c'],['receive','c']]);
});

test('bandwidth counts UTF-8 and binary payloads by action and actual route',async t=>{
  let bus,now=100,receive;
  t.mock.method(performance,'now',()=>now);
  t.mock.method(globalThis,'BroadcastChannel',function(){
    bus={postMessage(){},close(){}};
    return bus;
  });
  const network={getPeers:()=>({}),reannounce(){},leave(){},makeAction(){
    const action={async send(){}};
    receive=(data,peerId)=>action.onMessage(data,{peerId});
    return action;
  }};
  const room=joinFleetRoom({selfId:'a',joinRoom:()=>network},{appId:'test'},'metering');
  t.after(()=>room.leave());
  for(const id of ['b','c','d'])network.onPeerJoin(id);
  bus.onmessage({data:{type:'hello',from:'b'}});
  assert.equal((await room.diagnostics()).bandwidth,undefined);
  room.measureBandwidth(true);
  const action=room.makeAction('harbor-npcs',{latest:true});
  action.onMessage=()=>{};
  const snapshot={type:'harbor',name:'Café'};
  const length=Buffer.byteLength(JSON.stringify(snapshot));
  await action.send(snapshot);
  receive(Uint8Array.of(1,2,3),'c');
  bus.onmessage({data:{type:'data',from:'b',action:'harbor-npcs',data:snapshot}});
  now+=2000;
  const {bandwidth}=await room.diagnostics();
  assert.deepEqual(bandwidth,{
    seconds:2,webRTC:{sent:2*length,received:3},local:{sent:length,received:length},
    actions:[
      {name:'harbor-npcs:harbor',sent:3*length,received:length,sentMessages:3,receivedMessages:1},
      {name:'harbor-npcs:school',sent:0,received:3,sentMessages:0,receivedMessages:1}
    ]
  });
  room.measureBandwidth(false);
  now+=2000;
  assert.equal((await room.diagnostics()).bandwidth,undefined);
});

test('one state action accepts a complete authorized frame across model schemas',t=>{
  let bus;
  t.mock.method(globalThis,'BroadcastChannel',function(){
    bus={postMessage(){},close(){}};
    return bus;
  });
  const network={getPeers:()=>({}),reannounce(){},leave(){},makeAction:()=>({async send(){}})};
  const room=joinFleetRoom({selfId:'observer',joinRoom:()=>network},{appId:'test'},'system-state');
  t.after(()=>room.leave());
  const current=new Map();
  let owner='a',epoch=1;
  const hull={entity:'player:a',model:'test-hull',revision:1,generation:0,sequence:1,sampledAt:550,payload:Uint8Array.of(1,2)};
  const prop={entity:'world:prop',model:'test-prop',revision:1,generation:epoch,sequence:3,sampledAt:600,payload:Uint8Array.of(3,1,0)};
  const schema=(width,read)=>({revision:1,maxBytes:width,read:bytes=>bytes.length===width?read(bytes):undefined});
  const hullSchema=schema(2,bytes=>Array.from(bytes));
  const propSchema=schema(3,bytes=>bytes[1]<=1?Array.from(bytes):undefined);
  const action=room.makeAction(stateAction,{latest:true});
  action.onMessage=(data,{peerId})=>{
    const frame=readStateFrame(data,peerId,(sender,{entity,model})=>{
      if(entity===hull.entity&&model===hull.model&&sender==='a')
        return {generation:0,schema:hullSchema,previous:current.get(entity)};
      if(entity===prop.entity&&model===prop.model&&sender===owner)
        return {generation:epoch,schema:propSchema,previous:current.get(entity)};
    });
    for(const record of frame??[])current.set(record.entity,record);
  };
  const send=(from,records)=>bus.onmessage({data:{type:'data',from,action:stateAction,data:packStateFrame(records)}});
  for(const from of ['a','b'])bus.onmessage({data:{type:'hello',from}});
  send('a',[hull,{...prop,payload:Uint8Array.of(3,2,0)}]);
  assert.equal(current.size,0);
  send('b',[prop]);
  assert.equal(current.size,0);
  send('a',[hull,prop]);
  assert.deepEqual([...current.values()].map(record=>record.fields),[[1,2],[3,1,0]]);
  owner='b';epoch=2;
  const newer={...prop,generation:2,sequence:0,sampledAt:10};
  send('a',[newer]);
  send('b',[{...newer,revision:2}]);
  assert.equal(current.get(prop.entity).generation,1);
  send('b',[newer]);
  send('b',[{...newer,sequence:1,sampledAt:5}]);
  assert.equal(current.get(prop.entity).generation,2);
  assert.equal(current.get(prop.entity).sequence,0);
});

test('discrete state follows the rendered clock and a new generation starts with its own sample',()=>{
  const presentation=new StatePresentation(100);
  const first={generation:1,sampledAt:100,fields:{x:0,equipped:false}};
  const second={generation:1,sampledAt:200,fields:{x:1,equipped:true}};
  presentation.accept(first,110);
  presentation.accept(second,210);
  const before=presentation.at(280);
  assert.equal(before.discrete.equipped,false);
  assert.ok(before.fraction>0&&before.fraction<1);
  assert.equal(presentation.latest,second);
  const after=presentation.at(430);
  assert.equal(after.discrete.equipped,true);
  const next={generation:2,sampledAt:20,fields:{x:4,equipped:false}};
  presentation.accept(next,500);
  assert.equal(presentation.at(500).discrete,next.fields);
  assert.equal(presentation.latest,next);
});
