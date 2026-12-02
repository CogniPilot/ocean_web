import assert from 'node:assert/strict';
import {test} from 'node:test';
import {fleetTurnLoader,legacyFleetService,normalizeFleetNetwork} from '../viewer/fleet-network.mjs';
import {optionalFleetSeat} from '../viewer/fleet-seat.mjs';
import {publicChannel} from '../viewer/fleet-directory.mjs';

test('explicit empty relays stay empty and the default uses no legacy endpoints',()=>{
  const defaults=normalizeFleetNetwork();
  assert.equal(defaults.useLegacyServices,false);
  assert.equal(legacyFleetService('lobby',defaults),undefined);
  assert.equal(fleetTurnLoader(defaults).load,undefined);
  const custom=normalizeFleetNetwork({
    discoveryRelays:['wss://relay.example','wss://relay.example/'],
    stunServers:[],turnProviders:['https://home.example/ice/invite'],torrentTrackers:[]
  });
  assert.deepEqual(custom.discoveryRelays,['wss://relay.example/']);
  assert.deepEqual(custom.stunServers,[]);
  assert.deepEqual(custom.torrentTrackers,[]);
  assert.throws(()=>normalizeFleetNetwork({turnProviders:['https://user:pw@home.example/ice']}));
  assert.throws(()=>normalizeFleetNetwork({discoveryRelays:['ws://untrusted.example']}));
  assert.throws(()=>normalizeFleetNetwork({stunServers:['stun:stun.example:99999']}));
  assert.deepEqual(normalizeFleetNetwork({stunServers:['stun:[2001:db8::1]:3478']}).stunServers,['stun:[2001:db8::1]:3478']);
});

test('optional admission falls back after legacy service failure',async t=>{
  t.mock.method(globalThis,'fetch',async()=>{throw Error('Service unavailable');});
  assert.equal(await optionalFleetSeat('https://not-running.invalid/rooms','regatta',3),null);
  assert.equal(publicChannel(3),'regatta/fleet/3');
  t.mock.restoreAll();
  t.mock.method(globalThis,'fetch',async()=>new Response('{}',{status:409}));
  await assert.rejects(optionalFleetSeat('https://test.invalid/rooms','regatta',3),/Fleet full/);
});

test('a failed TURN endpoint does not block another configured provider',async t=>{
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,options)=>{
    calls.push(url);
    assert.equal(options.credentials,'omit');
    assert.equal(options.redirect,'error');
    if(url.includes('dead'))throw Error('Service unavailable');
    return Response.json({iceServers:[
      {urls:'stun:unrelated.example:3478'},
      {urls:'turn:invalid.example:99999',username:'temporary',credential:'fixture'},
      {urls:['turns:home.example:443?transport=tcp'],username:'temporary',credential:'fixture'}
    ]});
  });
  const config=normalizeFleetNetwork({turnProviders:['https://dead.invalid/ice','https://home.example/ice']});
  const turn=fleetTurnLoader(config);
  assert.equal(calls.length,0,'do not request credentials before fallback');
  const first=turn.load();
  assert.equal(turn.load(),first);
  assert.equal(calls.length,2,'try providers concurrently');
  assert.deepEqual(await first,[{urls:['turns:home.example:443?transport=tcp'],username:'temporary',credential:'fixture'}]);
  assert.equal(turn.status(),'Credentials received');
  assert.equal(fleetTurnLoader({...config,allowRelayFallback:false}).load,undefined);
});
