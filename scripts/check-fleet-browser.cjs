const assert=require('node:assert/strict');
const {createServer}=require('node:http');
const {readFile}=require('node:fs/promises');
const {randomUUID}=require('node:crypto');
const {join}=require('node:path');
const playwright=require('playwright');
const {WebSocketServer}=require('ws');

async function verify(engine,{turnUrl,pageUrl,relayOnly=false}){
  const {fleetRelays}=await import('../viewer/fleet-directory.mjs');
  const reachable=new URL(fleetRelays.at(-1)).href;
  const modules=new Set(['/fleet-room.mjs','/fleet-directory.mjs','/vendor/trystero.mjs','/vendor/names.js']);
  const server=createServer(async(req,res)=>{
    if(req.url==='/'){res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>Fleet WebRTC test</title>');return;}
    if(!modules.has(req.url)){res.writeHead(404).end();return;}
    res.setHeader('Content-Type','text/javascript');
    res.end(await readFile(join(__dirname,'../viewer',req.url)));
  });
  // Run the production Nostr client against a deterministic signaling relay.
  const relay=new WebSocketServer({server,path:'/signal'});
  const subscriptions=new Map();
  function deliver(socket,id,filter,event){
    if(filter.kinds.includes(event.kind)&&event.created_at>=(filter.since??0)&&
      event.tags.some(([type,tag])=>type==='x'&&filter['#x'].includes(tag)))
      socket.send(JSON.stringify(['EVENT',id,event]));
  }
  relay.on('connection',socket=>{
    const filters=new Map();subscriptions.set(socket,filters);
    socket.on('close',()=>subscriptions.delete(socket));
    socket.on('message',data=>{
      const [action,value,filter]=JSON.parse(data);
      if(action==='REQ'){
        filters.set(value,filter);
        socket.send(JSON.stringify(['EOSE',value]));
      }else if(action==='CLOSE')filters.delete(value);
      else if(action==='EVENT'){
        socket.send(JSON.stringify(['OK',value.id,true,'']));
        for(const [client,topics] of subscriptions)
          for(const [id,filter] of topics)deliver(client,id,filter,value);
      }
    });
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  const host='127.0.0.1:'+server.address().port,browsers=[];
  const id='fleet-p-'+randomUUID().replaceAll('-',''),password=randomUUID(),name='Sailing class';
  const turn=turnUrl?{urls:[turnUrl],username:'fleet-test',credential:'fleet-test-password'}:null;
  async function open(browserType){
    const isChromium=browserType==='chromium',executablePath=isChromium?process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE:undefined;
    const browser=await playwright[browserType].launch({executablePath,
      ...(isChromium?{args:['--disable-features=WebRtcHideLocalIpsWithMdns',
        ...(pageUrl?['--use-angle=swiftshader','--enable-unsafe-swiftshader']:[])]}:{}),
      ...(browserType==='firefox'?{firefoxUserPrefs:{'media.peerconnection.ice.obfuscate_host_addresses':false}}:{})});
    browsers.push(browser);
    const page=await browser.newPage(pageUrl?{permissions:['clipboard-read','clipboard-write']}:undefined);
    await page.addInitScript(({host,reachable,relayOnly})=>{
      globalThis.BroadcastChannel=undefined;
      const NativeSocket=globalThis.WebSocket;
      globalThis.WebSocket=class extends NativeSocket{
        constructor(url,protocols){
          // Only the final production relay is reachable in this test.
          const path=new URL(url).href===reachable?'/signal':'/blocked';
          super('ws://'+host+path,protocols);
        }
      };
      const connections=globalThis.testConnections=[];
      const NativePeer=globalThis.RTCPeerConnection;
      globalThis.RTCPeerConnection=class extends NativePeer{
        constructor(config){
          super(relayOnly?{...config,iceTransportPolicy:'relay'}:config);
          this.usesTurn=config.iceServers.some(server=>[server.urls].flat().some(url=>/^turns?:/.test(url)));
          this.directExchangedBeforeTurn=connections.some(pc=>!pc.usesTurn&&pc.didSetRemoteDescription);
          connections.push(this);
        }
        async setRemoteDescription(description){
          await super.setRemoteDescription(description);
          this.didSetRemoteDescription=true;
        }
      };
    },{host,reachable,relayOnly});
    if(!pageUrl)await page.goto('http://'+host+'/');
    return page;
  }
  async function verifyPage(){
    const base=new URL(pageUrl),roomName='Classroom '+id.slice(-6);
    const menu=new URL('?menu=fleet&quality=fast',base);
    const waitOnline=(page,count)=>page.waitForFunction(count=>
      document.querySelector('#online')?.textContent.includes(count+' online'),count,{timeout:60000});
    const hostPage=await open('chromium');
    await hostPage.goto(menu.href);
    await hostPage.getByLabel('Host a server').check();
    await hostPage.locator('#fleetName').fill(roomName);
    await hostPage.locator('#launchFleet').click();
    await waitOnline(hostPage,1);
    const listed=await open('chromium');
    await listed.goto(menu.href);
    await listed.getByRole('radio',{name:roomName,exact:true}).check({timeout:30000});
    await listed.locator('#launchFleet').click();
    await Promise.all([hostPage,listed].map(page=>waitOnline(page,2)));
    await hostPage.locator('#invite').evaluate(button=>button.click());
    await hostPage.waitForFunction(()=>document.querySelector('#invite').textContent==='Copied');
    const invite=new URL(await hostPage.evaluate(()=>navigator.clipboard.readText()));
    assert.equal(invite.searchParams.get('fleetName'),roomName);
    assert.equal(invite.searchParams.get('join'),'1');
    const invited=await open('chromium');
    const local=new URL(invite.search,base);
    local.searchParams.set('quality','fast');
    await invited.goto(local.href);
    await invited.locator('#launchFleet').click();
    await Promise.all([hostPage,listed,invited].map(page=>waitOnline(page,3)));
    await invited.close();
    await Promise.all([hostPage,listed].map(page=>waitOnline(page,2)));
    console.log('The Ocean Web menu hosted a room, joined from the list and joined from a copied invite in separate browser profiles.');
  }
  async function joinRoom(page,fleetHost){
    await page.evaluate(async({id,name,password,fleetHost,turn})=>{
      const transport=await import('/vendor/trystero.mjs');
      const {joinFleetRoom}=await import('/fleet-room.mjs');
      const {fleetRelays,namedRoomChannel,observeDirectory}=await import('/fleet-directory.mjs');
      const directory=new AbortController();
      if(fleetHost){
        observeDirectory({signal:directory.signal,getFleet:()=>({id,name,count:1})});
      }else{
        await new Promise((resolve,reject)=>{
          const timeout=setTimeout(()=>reject(Error('Named room never appeared in the directory')),18000);
          observeDirectory({signal:directory.signal,onList:list=>{
            if(list.some(room=>room.id===id&&room.name===name&&room.count===1)){
              clearTimeout(timeout);resolve();
            }
          }});
        });
        directory.abort();
      }
      const channel=await namedRoomChannel(id,password);
      window.received=[];
      window.joinErrors=[];
      window.turnRequests=0;
      window.fleet=joinFleetRoom(transport,{
        appId:'ocean-fleet-ci',relayConfig:{urls:fleetRelays,warnOnRelayFailure:false},
        ...(turn?{loadTurnServers:async()=>{turnRequests++;return [turn];}}:{})
      },channel,
        {onJoinError({error}){window.joinErrors.push(String(error));}});
      window.peers=new Set();
      fleet.onPeerJoin=id=>peers.add(id);
      fleet.onPeerLeave=id=>peers.delete(id);
      window.pose=fleet.makeAction('sail-pose',{latest:true});
      pose.onMessage=data=>received.push(Array.from(data));
    },{id,name,password,fleetHost,turn});
  }
  try{
    if(pageUrl){await verifyPage();return;}
    const first=await open('chromium');
    await joinRoom(first,true);
    const second=await open(engine);
    await joinRoom(second,false);
    await Promise.all([first,second].map(page=>page.waitForFunction(()=>peers.size===1,null,{timeout:30000})
      .catch(async error=>{throw Error(error.message+' '+JSON.stringify(await page.evaluate(()=>joinErrors)));})));
    await first.evaluate(()=>pose.send(Uint8Array.of(1,2,3)));
    await second.evaluate(()=>pose.send(Uint8Array.of(4,5,6)));
    await Promise.all([first,second].map(page=>page.waitForFunction(()=>received.length===1)));
    assert.deepEqual(await first.evaluate(()=>received),[[4,5,6]]);
    assert.deepEqual(await second.evaluate(()=>received),[[1,2,3]]);
    if(turn)await Promise.all([first,second].map(page=>page.waitForFunction(async useRelay=>{
      for(const pc of testConnections.filter(pc=>pc.connectionState==='connected')){
        const stats=await pc.getStats();
        for(const transport of stats.values()){
          if(transport.type!=='transport'||!transport.selectedCandidatePairId)continue;
          const pair=stats.get(transport.selectedCandidatePairId);
          const local=stats.get(pair?.localCandidateId)?.candidateType;
          const remote=stats.get(pair?.remoteCandidateId)?.candidateType;
          if(local&&remote&&(local==='relay')===useRelay&&(remote==='relay')===useRelay)return true;
        }
      }
      return false;
    },relayOnly)));
    if(turn)for(const page of [first,second]){
      assert.equal(await page.evaluate(()=>turnRequests),relayOnly?1:0,'TURN credentials should be requested only for the fallback');
      const attempts=await page.evaluate(()=>testConnections.filter(pc=>pc.usesTurn)
        .map(pc=>pc.directExchangedBeforeTurn));
      if(relayOnly)assert.deepEqual(attempts,[true],'exactly one TURN attempt should follow a direct exchange');
      else assert.deepEqual(attempts,[],'direct success should avoid configuring a TURN connection');
    }
    await second.evaluate(()=>fleet.leave());
    await second.close();
    // Closing the page also releases transport resources if the engine
    // defers the data-channel close notification during teardown.
    await first.waitForFunction(()=>peers.size===0,null,{timeout:30000});
    const path=relayOnly?'through TURN with direct candidates disabled':
      turn?'directly with TURN available':'through native WebRTC';
    console.log('Chromium and '+engine+' discovered a password-protected room through the surviving relay, exchanged binary data '+path+' and handled departure.');
  }finally{
    await Promise.all(browsers.map(browser=>browser.close()));
    for(const socket of relay.clients)socket.terminate();
    relay.close();server.close();
  }
}
async function main(){
  const engine=process.argv[2]??'chromium';
  const turnUrl=process.env.OCEAN_TEST_TURN_URL,pageUrl=process.env.OCEAN_TEST_PAGE_URL;
  await verify(engine,{turnUrl,pageUrl});
  if(turnUrl&&!pageUrl)await verify(engine,{turnUrl,relayOnly:true});
}
main().catch(error=>{console.error(error);process.exitCode=1;});
