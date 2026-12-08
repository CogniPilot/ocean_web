import {execFileSync,spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';
process.chdir(fileURLToPath(new URL('../..',import.meta.url)));
const work='build/trystero-refresh';
execFileSync('npm',['install','--prefix',work,'--no-save','--no-package-lock','esbuild@0.27.4','@trystero-p2p/nostr@0.25.3','@trystero-p2p/torrent@0.25.3','@noble/secp256k1@3.1.0'],{stdio:'inherit'});
for(const name of ['trystero-turn-fallback','trystero-handshake']){
  const patchArgs=['--directory',work+'/node_modules/@trystero-p2p/core/dist','tools/peers/'+name+'.patch'];
  if(spawnSync('git',['apply','--reverse','--check',...patchArgs]).status!==0){
    execFileSync('git',['apply',...patchArgs],{stdio:'inherit'});
  }
}
import {readFileSync,writeFileSync} from 'node:fs';

function patch(file,edits){
  const path=work+'/node_modules/@trystero-p2p/'+file;
  let source=readFileSync(path,'utf8');
  for(const [before,after] of edits){
    if(source.includes(after))continue;
    if(source.split(before).length!==2)throw Error('Unexpected vendored source in '+file);
    source=source.replace(before,after);
  }
  writeFileSync(path,source);
}
// Ephemeral signaling is timestamped by the sender. Allow skew when
// subscribing or a fast local clock will exclude a live peer's SDP/candidates.
patch('nostr/dist/index.mjs',[
  ['const since = now();','const since = now() - 120;'],
  ['since: now(),','since: now() - 120,'],
  ['subIds: [],','client,\n\t\tsubIds: [],'],
  ['const resubscribeOnReconnect = (client) => {',
   'export function refreshRelaySubscriptions() {\n\tfor (const {client} of Object.values(batchers)) {\n\t\tif (client.socket.readyState === WebSocket.OPEN) flushBatch(client);\n\t}\n}\nconst resubscribeOnReconnect = (client) => {']
]);
// Expose the existing announcement restart without touching live connections.
// Ignore completions from a prior announcement cycle when refreshing it.
patch('core/dist/strategy.mjs',[
  ['const announceTimeouts = [];','const announceTimeouts = [];\n\t\tlet announceGeneration = 0;'],
  ['const queueAnnounce = async (relay, i) => {','const queueAnnounce = async (relay, i) => {\n\t\t\t\tconst generation = announceGeneration;'],
  ['if (didLeaveRoom || isPassive && !ctx.isActive) return;','if (generation !== announceGeneration || didLeaveRoom || isPassive && !ctx.isActive) return;'],
  ['ctx.requeueAnnounce = () => {','ctx.requeueAnnounce = () => {\n\t\t\t\tannounceGeneration++;'],
  ['}, roomOptions);','}, roomOptions);\n\t\tjoinedRoom.reannounce = () => ctx.requeueAnnounce?.();\n\t\tjoinedRoom.getDiscoveredPeers = () => keys(ctx.peerStates);'],
  ['const unsubFns = initPromises.map(async (relayP, i) => subscribe(await relayP, await rootTopicP, await selfTopicP, handleMessage(i), (n) => pool.getOffers(n, encryptOffer), strategyContext));',
   'const unsubFns = initPromises.map(async (relayP, i) => {\n\t\t\tconst [relay, root, own] = await all([relayP, rootTopicP, selfTopicP]);\n\t\t\treturn didLeaveRoom ? noOp : subscribe(relay, root, own, handleMessage(i), (n) => pool.getOffers(n, encryptOffer), strategyContext);\n\t\t});']
]);
// Chromium drops the data channel from an offer made after rolling back the first one,
// so a refreshed offer could never connect. An offer older than its lifetime, or one that
// was sent and not answered, is replaced by a new connection and never offered again.
patch('core/dist/offer-pool.mjs',[
  ['const peers = this.shift(n);',
   'const peers = this.shift(n).map((peer) => {\n\t\t\tif (Date.now() - peer.created <= offerTtl) return peer;\n\t\t\tpeer.destroy();\n\t\t\treturn this.makeOffer();\n\t\t});'],
  ['\t\tif (peer.connection.remoteDescription) {\n\t\t\tpeer.destroy();\n\t\t\treturn;\n\t\t}\n\t\tif (!this.active) {\n\t\t\tpeer.destroy();\n\t\t\treturn;\n\t\t}\n\t\tthis.recycling.add(peer);\n\t\tpeer.setHandlers({\n\t\t\tconnect: noOp,\n\t\t\tclose: noOp,\n\t\t\terror: noOp\n\t\t});\n\t\tpeer.getOffer(true).then((offer) => {\n\t\t\tif (!offer || offer.type !== "offer" || peer.isDead || !this.active) {\n\t\t\t\tpeer.destroy();\n\t\t\t\treturn;\n\t\t\t}\n\t\t\tthis.push(peer);\n\t\t}).catch(() => peer.destroy()).finally(() => this.recycling.delete(peer));',
   '\t\tpeer.destroy(); // never offered again']
]);
patch('core/dist/strategy.mjs',[
  ['const plainOffer = await peer.getOffer(Date.now() - peer.created > offerTtl);','const plainOffer = await peer.getOffer();']
]);
// A candidate names the offer it belongs to. While an answer to a new offer waits for TURN servers, the
// answering peer is still the one made for the previous offer; a candidate handed to it was parked under the
// wrong ICE credentials and lost with it, so the new connection never heard from the offerer. Track the offer
// each answering peer was made for, and park a candidate for another offer until that offer's peer exists.
patch('core/dist/signal-handler.mjs',[
  ['\tstate.answeringPeer = answerPeer;\n\tstate.answeringWithTurn = turnFallback;',
   '\tstate.answeringPeer = answerPeer;\n\tstate.answeringOfferId = offerId ?? null;\n\tstate.answeringWithTurn = turnFallback;'],
  ['const answeringPeer = state?.answeringPeer ?? null;',
   'const answeringPeer = state?.answeringPeer && (!offerId || !state.answeringOfferId || state.answeringOfferId === offerId) ? state.answeringPeer : null;']
]);
// A runtime STUN list replaces the built-in list without discarding TURN.
patch('core/dist/peer.mjs',[
  ['iceServers: defaultIceServers.concat(turnConfig ?? []),\n\t\t...rtcConfig',
   '...rtcConfig,\n\t\ticeServers: (rtcConfig?.iceServers ?? defaultIceServers).concat(turnConfig ?? [])']
]);
patch('core/dist/utils.mjs',[
  ['const selfId = genId(20);',
   'import {fleetPeerId} from "../fleet-identity.mjs";\nconst selfId = fleetPeerId(() => genId(20));'],
  ['let didOpen = false;', 'let didOpen = false;\n\tlet disposed = false;\n\tlet retryTimer;'],
  ['const init = () => {\n\t\tisReconnectPending = false;',
   'const init = () => {\n\t\tif (disposed) return;\n\t\tisReconnectPending = false;'],
  ['if (isReconnectPending) return;', 'if (disposed || isReconnectPending) return;'],
  ['setTimeout(init, Math.random() * period);','retryTimer = setTimeout(init, Math.random() * period);'],
  ['init();\n\treturn client;', 'init();\n\tclient.dispose = () => {\n\t\tdisposed = true;\n\t\tclearTimeout(retryTimer);\n\t\tclient.socket.close();\n\t\tresolveReady(client);\n\t};\n\treturn client;'],
  ['\t\tkeyOf,\n\t\tscoped,','\t\tdispose: () => {\n\t\t\tfor (const [key, relay] of entries(relays)) {\n\t\t\t\trelay.dispose();\n\t\t\t\tdelete relays[key];\n\t\t\t}\n\t\t},\n\t\tkeyOf,\n\t\tscoped,']
]);
patch('core/dist/room.mjs',[
  ['await leaveAction.send("");','let timer;\n\t\ttry {\n\t\t\tawait Promise.race([leaveAction.send(""), new Promise((resolve) => { timer = setTimeout(resolve, 350); })]);\n\t\t} catch {} finally { clearTimeout(timer); }']
]);
for(const strategy of ['nostr','torrent']){
  patch(strategy+'/dist/index.mjs',[
    ['const getRelaySockets = relayManager.getSockets;','const getRelaySockets = relayManager.getSockets;\nexport const closeRelaySockets = relayManager.dispose;']
  ]);
}
writeFileSync(work+'/entry.mjs',readFileSync('tools/peers/entry.mjs'));
writeFileSync(work+'/torrent.mjs',"export {joinRoom,selfId,getRelaySockets,closeRelaySockets} from '@trystero-p2p/torrent';\n");
for(const [entry,output] of [['entry','trystero'],['torrent','trystero-torrent']]){
  execFileSync(resolve(work,'node_modules/.bin/esbuild'),[work+'/'+entry+'.mjs','--bundle','--minify','--format=esm','--external:../fleet-identity.mjs','--outfile=viewer/vendor/'+output+'.mjs'],{stdio:'inherit'});
}
