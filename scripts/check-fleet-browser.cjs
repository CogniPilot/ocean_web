const assert=require('node:assert/strict');
const {createServer}=require('node:http');
const {readFile}=require('node:fs/promises');
const {randomUUID}=require('node:crypto');
const {join}=require('node:path');
const playwright=require('playwright');

async function verifyRepositoryModel(host,guest,packageDir){
  const catalogDir=join(__dirname,'../examples/fleet-models');
  const catalog=JSON.parse(await readFile(join(catalogDir,'ocean-models.json'),'utf8'));
  const html=await readFile(join(__dirname,'../viewer/index.html'),'utf8');
  const controls=html.match(/<details id="repositoryModels"[\s\S]+?<\/details>/)[0];
  const hostId=await host.evaluate(()=>fleetId);
  let downloads=0;
  await host.context().route('https://unpkg.com/@cognipilot/rumoca@0.11.0/*',async route=>{
    const file=new URL(route.request().url()).pathname.split('/').pop();
    assert(['rumoca_bind_wasm.js','rumoca_bind_wasm_bg.wasm'].includes(file));
    downloads++;
    await route.fulfill({path:join(packageDir,file),contentType:file.endsWith('.wasm')?'application/wasm':'application/javascript',
      headers:{'Access-Control-Allow-Origin':'*'}});
  });
  for(const page of [host,guest])await page.evaluate(async({hostId,controls})=>{
    const T=await import('/vendor/three.module.mjs');
    const {fleetRepositoryModels}=await import('/fleet-repository-models.mjs');
    const {bindRepositoryMenu}=await import('/fleet-repository-menu.mjs');
    const {watchWorkers,workerSnapshot}=await import('/worker-profile.mjs');
    window.testStopProfile=watchWorkers();window.testSnapshot=workerSnapshot;
    window.testPhases={};
    const authority={owner:hostId,host:hostId===fleetId};
    const scene=window.testScene=new T.Scene();
    const models=window.testModels=fleetRepositoryModels(T,scene,authority,()=>peers.size>0,id=>peers.has(id));
    const room={makeAction(name,options){
      const inner=fleet.makeAction(name,options);
      return {send(data,target){
        if(name==='model-roster')for(const row of data){
          if(Object.keys(row).sort().join(',')!=='id,name,pose,visual')throw Error('Unexpected model roster field');
        }
        return inner.send(data,target);
      },set onMessage(handler){inner.onMessage=handler;}};
    }};
    models.connect(room);
    document.body.insertAdjacentHTML('beforeend',controls);
    const refresh=bindRepositoryMenu(models,new AbortController().signal,()=>[3,4,2]);
    document.querySelector('#repositoryModels').open=true;
    window.testTick=setInterval(()=>{
      for(const {last} of workerSnapshot())if(last)testPhases[last.operation]=last.phases.map(([name])=>name);
      models.frame(performance.now(),performance.now()/1000);refresh();
    },40);
  },{hostId,controls});
  assert(await guest.locator('#repositoryModels').isHidden());
  assert.equal(downloads,0);
  await host.locator('#repositoryFolder').setInputFiles(catalogDir);
  await host.waitForFunction(()=>document.querySelector('#repositorySpawn').disabled===false);
  await host.locator('#repositorySpawn').click();
  await host.waitForFunction(()=>testModels.instances.length===1&&testScene.children.length===1||
    /error|failed|timed out|invalid/i.test(document.querySelector('#repositoryStatus').value),null,{timeout:60000});
  assert.equal(await host.locator('#repositoryStatus').textContent(),catalog.models[0].name+' is running.');
  await guest.waitForFunction(()=>testScene.children[0]?.position.x>3.1);
  assert.equal(await guest.evaluate(()=>testScene.children[0].children.length),catalog.models[0].visual.length);
  await host.waitForFunction(()=>testPhases['Step repository model']?.includes('Read pose'));
  assert.deepEqual(await host.evaluate(()=>testPhases['Compile repository model']),
    ['Load Rumoca','Parse dependencies','Compile and initialize','Read pose']);
  assert.deepEqual(await host.evaluate(()=>testPhases['Step repository model']),['Advance simulation','Read pose']);
  assert.equal(await guest.evaluate(()=>testSnapshot().length),0);
  assert.equal(downloads,2);
  // A fresh guest view recovers the initial roster and current pose after the spawn.
  await guest.evaluate(()=>{testModels.connect(null);});
  assert.equal(await guest.evaluate(()=>testScene.children.length),0);
  await guest.evaluate(()=>testModels.connect(fleet));
  await host.evaluate(()=>testModels.sync([...peers][0]));
  await guest.waitForFunction(()=>testScene.children[0]?.position.x>3);
  await assert.rejects(guest.evaluate(()=>testModels.spawn()),/host/);
  await host.locator('#repositoryRemove').click();
  await guest.waitForFunction(()=>testModels.instances.length===0);
  for(const page of [host,guest])await page.evaluate(()=>{clearInterval(testTick);testModels.connect(null);testStopProfile();});
  console.log('Compiled the local checkout with published Rumoca and replicated motion, late join and removal over WebRTC.');
}

async function verifyOfflineCopy(archiveUrl){
  const executablePath=process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
  const browser=await playwright.chromium.launch({executablePath,args:[
    '--mute-audio','--use-angle=swiftshader','--enable-unsafe-swiftshader'
  ]});
  try{
    const base=new URL(archiveUrl),context=await browser.newContext();
    await context.route('**/*',route=>new URL(route.request().url()).origin===base.origin?route.continue():route.abort());
    await context.addInitScript(()=>{
      localStorage.setItem('ocean-web-network-v1',JSON.stringify({discoveryRelays:[],stunServers:[]}));
      globalThis.BroadcastChannel=class extends BroadcastChannel{
        postMessage(message){
          if(window.dropTestPoses&&message?.type==='data'&&message.action==='system-state')return;
          return super.postMessage(message);
        }
      };
      globalThis.RTCPeerConnection=class extends RTCPeerConnection{
        constructor(config){super({...config,iceTransportPolicy:'relay'});}
      };
    });
    const pages=await Promise.all([context.newPage(),context.newPage()]);
    const url=new URL('?boat=Hobie16&room=offline-test-'+randomUUID().slice(0,8)+'&join=1&quality=fast&speed=8',base);
    await Promise.all(pages.map(page=>page.goto(url.href)));
    await Promise.all(pages.map(page=>page.waitForFunction(()=>
      document.querySelector('#startupScreen')?.hidden&&Number(document.body.dataset.simTime)>0&&
      document.querySelector('#online')?.textContent.includes('2 online')&&Number(document.body.dataset.visiblePeers)>0,
    null,{timeout:90000})));
    await Promise.all(pages.map(page=>page.waitForFunction(()=>
      Array.from(document.querySelectorAll('#fleetEntries td:first-child small'))
        .some(label=>/^Ping (?:<1|\d+) ms\b/.test(label.textContent)),null,{timeout:30000})));
    const [sender,receiver]=pages;
    assert(await sender.locator('#simulationSpeed').isDisabled());
    assert(await receiver.locator('#simulationSpeed').isDisabled());
    assert.equal(await sender.locator('#simulationSpeed').inputValue(),'8');
    await receiver.locator('#fleetDiagnostics').evaluate(details=>{details.open=true;});
    await sender.evaluate(()=>{window.dropTestPoses=true;});
    await receiver.waitForFunction(()=>/missed receive slots · [1-9]\d* overdue now/.test(
      document.querySelector('#fleetConnectionDetails').textContent),null,{timeout:15000});
    await sender.evaluate(()=>{window.dropTestPoses=false;});
    await receiver.waitForFunction(()=>{
      const text=document.querySelector('#fleetConnectionDetails').textContent;
      return /[1-9]\d* missed receive slots/.test(text)&&!text.includes('overdue now');
    },null,{timeout:15000});
    console.log('The extracted archive exchanged gameplay over BroadcastChannel without external requests. Ping, the 1× lock, and recovery after missed pose deadlines passed.');
  }finally{await browser.close();}
}

async function verify(engine,{turnUrl,turnProvider,pageUrl,secondPageUrl,relayOnly=false,replacement=false,dropFirstReady=false,tracker,iceDelayMs=0}){
  const {fleetRelays}=await import('../viewer/fleet-directory.mjs');
  const replacementUrl='wss://community.example.invalid/ocean';
  const reachable=replacement?replacementUrl:new URL(fleetRelays.at(-1)).href;
  const modules=new Set(['/fleet-room.mjs','/fleet-state.mjs','/fleet-timeline.mjs',
    '/fleet-debug.mjs','/fleet-directory.mjs','/fleet-network.mjs','/fleet-identity.mjs',
    '/vendor/trystero.mjs','/vendor/trystero-torrent.mjs','/vendor/names.js','/vendor/three.module.mjs',
    '/fleet-repository-catalog.mjs','/fleet-repository-worker.mjs','/fleet-repository-models.mjs','/fleet-repository-menu.mjs','/worker-profile.mjs','/model-spawn.mjs']);
  const turn=turnUrl?{urls:[turnUrl],username:'fleet-test',credential:'fleet-test-password'}:null;
  const server=createServer(async(req,res)=>{
    if(req.url==='/'){res.setHeader('Content-Type','text/html');res.end('<!doctype html><title>Fleet WebRTC test</title>');return;}
    if(req.url==='/ice'&&(turnProvider||turn)){
      // A slow credential service: the answer to a TURN offer waits for it while the offerer's candidates arrive.
      if(iceDelayMs)await new Promise(resolve=>setTimeout(resolve,iceDelayMs));
      try{
        const reply=turnProvider?await fetch(turnProvider,{signal:AbortSignal.timeout(2000),
          headers:{Origin:'http://localhost:43810'}}):Response.json({iceServers:[turn]});
        res.writeHead(reply.status,{'Content-Type':'application/json','Cache-Control':'no-store'});
        res.end(await reply.text());
      }catch{res.writeHead(502).end();}
      return;
    }
    if(!modules.has(req.url)){res.writeHead(404).end();return;}
    let body;
    try{body=await readFile(join(__dirname,'../viewer',req.url));}catch(error){
      console.error('The test server could not read '+req.url+': '+error.code);
      res.writeHead(500).end();return;
    }
    res.setHeader('Content-Type','text/javascript');
    res.end(body);
  });
  // Module requests the browser itself reports as failed in transit: no response reached the page.
  const failedModules=new Map();
  // Run the production Nostr client against a deterministic signaling relay.
  const {attachSignalRelay}=await import('./fleet-signal-relay.mjs');
  const relay=attachSignalRelay(server);
  await new Promise(resolve=>server.listen(tracker?43809:0,'127.0.0.1',resolve));
  const host='127.0.0.1:'+server.address().port,browsers=[];
  const id='fleet-p-'+randomUUID().replaceAll('-',''),password=randomUUID(),name='Sailing class';
  const hasTurn=Boolean(turn||turnProvider);
  async function open(browserType,secondOrigin=false,configured=replacement){
    const isChromium=browserType==='chromium',executablePath=isChromium?process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE:undefined;
    const browser=await playwright[browserType].launch({executablePath,
      ...(isChromium?{args:['--mute-audio','--disable-features=WebRtcHideLocalIpsWithMdns',
        ...(pageUrl?['--use-angle=swiftshader','--enable-unsafe-swiftshader']:[])]}:{}),
      ...(browserType==='firefox'?{firefoxUserPrefs:{'media.peerconnection.ice.obfuscate_host_addresses':false,'media.volume_scale':'0.0'}}:{})});
    browsers.push(browser);
    const page=await browser.newPage(pageUrl&&isChromium?{permissions:['clipboard-read','clipboard-write']}:undefined);
    page.on('requestfailed',request=>{
      const url=new URL(request.url());
      if(url.port!==String(server.address().port)||!modules.has(url.pathname))return;
      const error=request.failure()?.errorText;
      console.error('Module request failed in transit: '+url.pathname+' ('+error+')');
      failedModules.set(page,[...(failedModules.get(page)??[]),url.pathname+' ('+error+')']);
    });
    await page.addInitScript(({host,reachable,relayOnly,replacement,dropFirstReady,tracker})=>{
      globalThis.BroadcastChannel=undefined;
      if(replacement||tracker)localStorage.setItem('ocean-web-network-v1',JSON.stringify(tracker?{
        signaling:'torrent',discoveryRelays:[],torrentTrackers:[tracker],stunServers:[]
      }:{discoveryRelays:[reachable],stunServers:[]}));
      const NativeSocket=globalThis.WebSocket;
      globalThis.WebSocket=class extends NativeSocket{
        constructor(url,protocols){
          // Only the final production relay is reachable in this test.
          const path=new URL(url).href===reachable?'/signal':'/blocked';
          super(new URL(url).href===tracker?url:'ws://'+host+path,protocols);
        }
      };
      const connections=globalThis.testConnections=[];
      const NativePeer=globalThis.RTCPeerConnection;
      globalThis.droppedReady=false;
      function trackChannel(pc,channel){
        const trace={opened:false,closed:false,sent:0,received:0,inboundType:null};
        pc.channelTrace.push(trace);
        channel.addEventListener('open',()=>{trace.opened=true;});
        channel.addEventListener('close',()=>{trace.closed=true;});
        channel.addEventListener('message',({data})=>{trace.received++;trace.inboundType=data?.constructor?.name;});
        const send=channel.send.bind(channel);
        channel.send=data=>{
          if(dropFirstReady&&!globalThis.droppedReady){
            // A Trystero room frame carries a two-byte token length before the action name.
            const bytes=new Uint8Array(data);
            const action=3+(bytes[1]<<8)+bytes[2];
            if(bytes[0]===1&&new TextDecoder().decode(bytes.subarray(action,action+9))==='@_hsready'){
              globalThis.droppedReady=true;
              return;
            }
          }
          send(data);
          trace.sent++;
        };
        return channel;
      }
      globalThis.RTCPeerConnection=class extends NativePeer{
        constructor(config){
          super(relayOnly?{...config,iceTransportPolicy:'relay'}:config);
          this.usesTurn=config.iceServers.some(server=>[server.urls].flat().some(url=>/^turns?:/.test(url)));
          this.directExchangedBeforeTurn=connections.some(pc=>!pc.usesTurn&&pc.didSetRemoteDescription);
          this.channelTrace=[];
          this.addEventListener('datachannel',({channel})=>trackChannel(this,channel));
          connections.push(this);
        }
        createDataChannel(...args){return trackChannel(this,super.createDataChannel(...args));}
        async setRemoteDescription(description){
          await super.setRemoteDescription(description);
          this.didSetRemoteDescription=true;
        }
      };
    },{host,reachable,relayOnly,replacement:configured,dropFirstReady:dropFirstReady&&!secondOrigin,tracker});
    if(!pageUrl)await page.goto('http://'+(secondOrigin?host.replace('127.0.0.1','localhost'):host)+'/');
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
    const accepted=page=>page.waitForFunction(()=>document.getElementById('fleetListingStatus').textContent.includes('accepted this server listing'));
    await accepted(hostPage);
    await hostPage.reload();
    await waitOnline(hostPage,1);
    await accepted(hostPage);
    const listed=await open(engine,false,false);
    await listed.goto(secondPageUrl?new URL(menu.search,secondPageUrl).href:menu.href);
    await listed.locator('#vehiclePicker [data-fleet-network]').click();
    await listed.locator('#fleetNetworkJson').fill(JSON.stringify({discoveryRelays:[reachable],stunServers:[]}));
    await listed.locator('#fleetNetworkSave').click();
    assert.deepEqual(await listed.evaluate(()=>JSON.parse(localStorage.getItem('ocean-web-network-v1')).discoveryRelays),[reachable]);
    await listed.getByRole('radio',{name:roomName,exact:true}).check({timeout:30000});
    await listed.locator('#launchFleet').click();
    await Promise.all([hostPage,listed].map(page=>waitOnline(page,2)));
    await hostPage.locator('#invite').evaluate(button=>button.click());
    await hostPage.waitForFunction(()=>document.querySelector('#invite').textContent==='Copied');
    const invite=new URL(await hostPage.evaluate(()=>navigator.clipboard.readText()));
    assert.equal(invite.origin,base.origin,'invites must point to the current copy');
    assert.equal(invite.searchParams.get('fleetName'),roomName);
    assert.equal(invite.searchParams.get('join'),'1');
    const invited=await open('chromium');
    const local=new URL(invite.search,base);
    local.searchParams.set('quality','fast');
    await invited.goto(local.href);
    await invited.locator('#launchFleet').click();
    await Promise.all([hostPage,listed,invited].map(page=>waitOnline(page,3)));
    await hostPage.close();
    await Promise.all([listed,invited].map(page=>waitOnline(page,2)));
    await Promise.any([listed,invited].map(page=>page.waitForFunction(()=>
      document.querySelector('#online')?.textContent.includes(' · Host'),null,{timeout:15000})));
    console.log('Hosted, discovered and joined a room from separate game copies, then recovered after the host closed.');
  }
  async function joinRoom(page,fleetHost){
    // A module request can fail in transit (seen on Windows runners), and the page keeps that failure in its
    // module map. Then, and only then, reload the page and join once more. A 404, a server error or a module
    // that throws gets no retry.
    for(let attempt=1;;attempt++){
      try{await joinRoomOnce(page,fleetHost);return;}catch(error){
        const failed=failedModules.get(page)??[];
        if(attempt===2||!failed.length||!/Failed to fetch dynamically imported module|error loading dynamically imported module/.test(String(error)))throw error;
        console.log('Reloading the page and joining again after a module failed in transit: '+failed.join(', '));
        failedModules.delete(page);
        await page.reload();
      }
    }
  }
  async function joinRoomOnce(page,fleetHost){
    await page.evaluate(async({id,name,password,fleetHost,hasTurn})=>{
      const {joinFleetRoom}=await import('/fleet-room.mjs');
      const {namedRoomChannel,observeDirectory}=await import('/fleet-directory.mjs');
      const {fleetNetwork,fleetTurnLoader,fleetSignaling}=await import('/fleet-network.mjs');
      const config=fleetNetwork();
      const transport=await fleetSignaling(config);
      window.fleetId=transport.selfId;
      const directory=new AbortController();
      if(config.signaling!=='torrent'&&fleetHost){
        observeDirectory({signal:directory.signal,getFleet:()=>({id,name,count:1}),onStatus:message=>{window.directoryStatus=message;}});
      }else if(config.signaling!=='torrent'){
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
      if(hasTurn){
        const meta=document.createElement('meta');
        meta.name='ocean-turn-endpoint';
        meta.content=new URL('/ice',location.href).href;
        document.head.append(meta);
      }
      const loader=fleetTurnLoader(config);
      const loadTurnServers=loader.load?()=>{turnRequests++;return loader.load();}:undefined;
      const signalingRelays=config.signaling==='torrent'?config.torrentTrackers:config.discoveryRelays;
      window.handshakeStarted=performance.now();
      window.fleet=joinFleetRoom(transport,{
        appId:'ocean-fleet-ci',relayConfig:{urls:signalingRelays,warnOnRelayFailure:false},
        rtcConfig:{iceServers:config.stunServers.map(urls=>({urls}))},
        loadTurnServers
      },channel,
        {onJoinError({error}){window.joinErrors.push(String(error));}});
      window.addEventListener('pagehide',()=>{void fleet.leave();},{once:true});
      window.peers=new Set();
      fleet.onPeerJoin=id=>{peers.add(id);window.handshakeMs=performance.now()-handshakeStarted;};
      fleet.onPeerLeave=id=>peers.delete(id);
      window.pose=fleet.makeAction('system-state',{latest:true});
      pose.onMessage=data=>received.push(Array.from(data));
    },{id,name,password,fleetHost,hasTurn});
  }
  try{
    if(pageUrl){await verifyPage();return;}
    const first=await open('chromium');
    await joinRoom(first,true);
    if(!tracker)await first.waitForFunction(()=>window.directoryStatus==='A discovery relay accepted this server listing.');
    const second=await open(engine,true);
    await joinRoom(second,false);
    try{
      await Promise.all([first,second].map(page=>page.waitForFunction(()=>peers.size===1,null,{timeout:30000})));
    }catch(error){
      const traces=await Promise.all([first,second].map(page=>page.evaluate(()=>({
        errors:joinErrors,connections:testConnections.filter(pc=>pc.didSetRemoteDescription).map(pc=>({
          state:pc.connectionState,ice:pc.iceConnectionState,role:pc.localDescription?.type,channels:pc.channelTrace
        }))
      }))));
      throw Error(error.message+' '+JSON.stringify(traces));
    }
    await first.evaluate(()=>pose.send(Uint8Array.of(1,2,3)));
    await second.evaluate(()=>pose.send(Uint8Array.of(4,5,6)));
    await Promise.all([first,second].map(page=>page.waitForFunction(()=>received.length===1)));
    if(dropFirstReady)assert.equal(await first.evaluate(()=>droppedReady),true,'A peer recovered after its first readiness frame was lost');
    assert.deepEqual(await first.evaluate(()=>received),[[4,5,6]]);
    assert.deepEqual(await second.evaluate(()=>received),[[1,2,3]]);
    if(process.env.OCEAN_TEST_RUMOCA_NPM_DIR&&!hasTurn&&!tracker&&!replacement&&engine==='chromium')
      await verifyRepositoryModel(first,second,process.env.OCEAN_TEST_RUMOCA_NPM_DIR);
    const connectedMs=Math.round(await second.evaluate(()=>handshakeMs));
    if(replacement&&!hasTurn){
      const originalId=await second.evaluate(()=>fleetId);
      const alternateId=await second.evaluate(async()=>(await import('/vendor/trystero-torrent.mjs')).selfId);
      assert.equal(alternateId,originalId,'Both discovery providers use the same identity');
      const popupPromise=second.waitForEvent('popup');
      await second.evaluate(()=>{window.open(location.href);});
      const popup=await popupPromise;
      try{
        assert.notEqual(await popup.evaluate(async()=>(await import('/vendor/trystero.mjs')).selfId),
          originalId,'A new tab opened by a player gets its own identity');
      }finally{await popup.close();}
      await second.reload();
      await joinRoom(second,false);
      assert.equal(await second.evaluate(()=>fleetId),originalId,'Reload keeps the player identity');
      await second.waitForFunction(()=>peers.size===1,null,{timeout:30000});
      await second.evaluate(()=>pose.send(Uint8Array.of(6,5,4)));
      await first.waitForFunction(()=>received.at(-1)?.[0]===6);
      assert.deepEqual(await first.evaluate(()=>[...peers]),[originalId]);
      console.log('Reloaded a WebRTC peer and exchanged snapshots under its original ID.');
    }
    if(!tracker){
      for(const socket of relay.clients)socket.terminate();
      relay.close();
      await first.waitForFunction(async()=>!(await fleet.diagnostics()).relays.some(relay=>relay.open));
      await first.evaluate(()=>pose.send(Uint8Array.of(7,8,9)));
      await second.waitForFunction(()=>received.at(-1)?.[0]===7);
      assert.deepEqual(await second.evaluate(()=>received.at(-1)),[7,8,9]);
    }
    if(hasTurn)await Promise.all([first,second].map(page=>page.waitForFunction(async useRelay=>{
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
    for(const page of [first,second]){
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
    const path=relayOnly?'through TURN with direct candidates disabled'+(iceDelayMs?' and TURN credentials '+iceDelayMs+' ms late':''):
      hasTurn?'directly with TURN available':'through native WebRTC';
    const discovery=tracker?'the community WebTorrent tracker':replacement?
      'a configured replacement signaling relay':'the surviving default signaling relay';
    console.log('Chromium and '+engine+' connected '+path+' in '+connectedMs+' ms using '+discovery+
      '. Binary traffic and departure passed.'+(tracker?'':' Traffic survived signaling shutdown.'));
  }finally{
    await Promise.all(browsers.map(browser=>browser.close()));
    for(const socket of relay.clients)socket.terminate();
    relay.close();server.close();
  }
}
async function main(){
  const engine=process.argv[2]??'chromium';
  if(process.env.OCEAN_TEST_ARCHIVE_URL){await verifyOfflineCopy(process.env.OCEAN_TEST_ARCHIVE_URL);return;}
  const turnUrl=process.env.OCEAN_TEST_TURN_URL,turnProvider=process.env.OCEAN_TEST_TURN_PROVIDER,pageUrl=process.env.OCEAN_TEST_PAGE_URL;
  const tracker=process.env.OCEAN_TEST_TORRENT_TRACKER;
  if(tracker){await verify(engine,{tracker});return;}
  await verify(engine,{turnUrl,turnProvider,pageUrl,secondPageUrl:process.env.OCEAN_TEST_SECOND_PAGE_URL,replacement:Boolean(pageUrl)});
  if(!turnUrl&&!turnProvider&&!pageUrl&&engine==='chromium')await verify(engine,{replacement:true,dropFirstReady:true});
  if((turnUrl||turnProvider)&&!pageUrl){
    await verify(engine,{turnUrl,turnProvider,relayOnly:true});
    await verify(engine,{turnUrl,turnProvider,relayOnly:true,iceDelayMs:1500});
  }
}
main().catch(error=>{console.error(error);process.exitCode=1;});
