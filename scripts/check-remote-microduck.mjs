// Run against a packaged viewer with its MicroDuck assets.
import {once} from 'node:events';
import {mkdir,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {attachSignalRelay} from './fleet-signal-relay.mjs';
import {withSite,vehiclePage} from './check-timing-panel.mjs';
import {oceanVehicles} from '../viewer/vehicle-catalog.mjs';
import {stateAction} from '../viewer/fleet-state.mjs';

const [directory,engine='chromium']=process.argv.slice(2);
if(!directory)throw Error('Usage: node scripts/check-remote-microduck.mjs SITE [ENGINE]');

async function startMotionTrace(browser,outputDirectory,pairing){
  const session=await browser.newBrowserCDPSession();
  try{
    await session.send('Tracing.start',{
      transferMode:'ReturnAsStream',streamFormat:'json',streamCompression:'gzip',
      traceConfig:{recordMode:'recordContinuously',traceBufferSizeInKb:32768,includedCategories:[
        'toplevel','devtools.timeline','blink.user_timing','v8','disabled-by-default-v8.gc',
        'disabled-by-default-v8.cpu_profiler','gpu','disabled-by-default-gpu.service'
      ]}
    });
  }catch(error){
    await session.detach();
    throw error;
  }
  return async()=>{
    try{
      const complete=once(session,'Tracing.tracingComplete');
      await session.send('Tracing.end');
      const [{stream,dataLossOccurred}]=await complete;
      if(!stream)throw Error('Chromium did not return a trace stream');
      const chunks=[];
      try{
        let eof=false;
        while(!eof){
          const chunk=await session.send('IO.read',{handle:stream,size:1048576});
          chunks.push(Buffer.from(chunk.data,chunk.base64Encoded?'base64':'utf8'));
          eof=chunk.eof;
        }
      }finally{
        await session.send('IO.close',{handle:stream});
      }
      await mkdir(outputDirectory,{recursive:true});
      await writeFile(join(outputDirectory,'motion-'+pairing+'.trace.json.gz'),Buffer.concat(chunks));
      if(dataLossOccurred)console.warn('Chromium motion trace buffer dropped events for '+pairing);
    }finally{
      await session.detach();
    }
  };
}

function observeReplicaPrograms(){
  const gl=WebGL2RenderingContext.prototype;
  const {shaderSource,attachShader,linkProgram}=gl;
  const sources=new WeakMap(),programs=new WeakMap(),links=new Map();
  gl.shaderSource=function(shader,source){
    if(source.includes('varying float spawnLevel;'))sources.set(shader,source);
    shaderSource.call(this,shader,source);
  };
  gl.attachShader=function(program,shader){
    const source=sources.get(shader);
    if(source){
      const pair=programs.get(program)??{};
      const stage=source.includes('uniform float scanUpper, scanLower, scanHeight, scanTime;')?'fragment':'vertex';
      pair[stage]=source;
      programs.set(program,pair);
    }
    attachShader.call(this,program,shader);
  };
  gl.linkProgram=function(program){
    const pair=programs.get(program);
    if(pair?.vertex&&pair.fragment){
      const key=pair.vertex+'\n'+pair.fragment;
      const variant=pair.fragment.includes('float scanDistance=')?'wire':'surface';
      const result=links.get(key)??{variant,count:0};
      result.count++;
      links.set(key,result);
    }
    linkProgram.call(this,program);
  };
  globalThis.remoteDuckScanLinks=()=>[...links.values()];
}

async function prepareClient(browser,relayUrl){
  const context=await browser.newContext({viewport:{width:480,height:300}});
  await context.addInitScript(observeReplicaPrograms);
  await context.addInitScript(relayUrl=>{
    if(location.origin!=='null')localStorage.setItem('ocean-web-network-v1',JSON.stringify({
      discoveryRelays:[relayUrl],stunServers:[]
    }));
  },relayUrl);
  // Drop only player state during the expiry control, leaving the WebRTC link open.
  await context.route(url=>url.pathname.endsWith('/fleet-room.mjs'),async route=>{
    const response=await route.fetch();
    const source=await response.text();
    const send='async send(data,{target}={}){';
    if(!response.ok()||source.split(send).length!==2)throw Error('Cannot observe packaged fleet pose dispatch');
    const guard='\n          if(name==='+JSON.stringify(stateAction)+'&&globalThis.suspendRemoteDuckPose)return;';
    await route.fulfill({response,body:source.replace(send,send+guard)});
  });
  // Read the sender's existing gear-switch guard without changing the packaged viewer.
  await context.route(url=>url.pathname.endsWith('/microduck-play.mjs'),async route=>{
    const response=await route.fetch();
    const source=await response.text();
    const blocked=source.match(/if\(action==='rollers'\)\{\s*if\(([^\r\n]+)\)return;/)?.[1];
    const ready='  await ready;';
    if(!response.ok()||!blocked||!source.includes(ready)||source.indexOf(ready)!==source.lastIndexOf(ready))
      throw Error('Cannot observe the packaged MicroDuck gear-switch guard');
    const body=source.replace(ready,ready+'\n  if(!controller)globalThis.skateSwitchReady=()=>!('+blocked+');');
    await route.fulfill({response,body});
  });
  return context;
}

async function checkRemoteDucks(browser,peer,site,relayUrl){
  const senderContext=await prepareClient(browser,relayUrl);
  const observerContext=await prepareClient(peer,relayUrl);
  async function join(context,vehicle,room){
    const tab=await context.newPage();
    const url=new URL(vehiclePage(site,oceanVehicles.find(entry=>entry.id===vehicle)));
    url.searchParams.set('room',room);
    url.searchParams.set('join','1');
    url.searchParams.set('mpdebug','1');
    url.searchParams.set('mpposetrace','1');
    url.searchParams.set('netstats','1');
    await tab.goto(url.href,{waitUntil:'domcontentloaded'});
    await tab.locator('#startupScreen').waitFor({state:'hidden',timeout:360000});
    return tab;
  }
  const seesDuck=()=>[...(globalThis.oceanRemotePresentations?.values()??[])].some(({robot})=>
    robot?.group.parent&&robot.group.visible&&robot.group.children.some(body=>body.children.some(part=>part.isMesh)));
  const noDuck=()=>![...(globalThis.oceanRemotePresentations?.values()??[])].some(replica=>replica.model==='microduck');
  const duckScanFinished=()=>[...(globalThis.oceanRemotePresentations?.values()??[])].some(({robot})=>{
    if(!robot?.group.parent||!robot.group.visible)return false;
    let scanning=false;
    robot.group.traverse(part=>{if(part.userData.spawnWire)scanning=true;});
    return !scanning;
  });
  const jawReaches=({minimum,maximum})=>[...(globalThis.oceanRemotePresentations?.values()??[])].some(({robot})=>{
    const jaw=robot?.group.getObjectByName('MicroDuck jaw pivot');
    if(!jaw)return false;
    const angle=2*Math.acos(Math.min(1,Math.abs(jaw.quaternion.w)));
    return angle>=minimum&&angle<=maximum;
  });
  const skateVisible=equipped=>[...(globalThis.oceanRemotePresentations?.values()??[])].some(({robot,presentation})=>{
    const record=presentation?.latest;
    const group=robot?.group;
    if(!record||!group?.parent||!group.visible||Boolean(record.fields.wheels)!==equipped)return false;
    // A replica recreated from a walking snapshot has no skate meshes yet.
    return Boolean(group.getObjectByName('MicroDuck skate')?.visible)===equipped;
  });
  async function setSkates(duck,observer,equipped){
    await duck.bringToFront();
    await duck.evaluate(()=>document.activeElement?.blur());
    await duck.waitForFunction(cue=>document.hasFocus()&&globalThis.skateSwitchReady?.()&&
      document.querySelector('#readout')?.textContent.endsWith(cue),
      equipped?'Z skates':'Z walk',{timeout:30000});
    await duck.keyboard.press('z');
    await duck.waitForFunction(mode=>document.querySelector('#readout')?.textContent.includes(mode),
      equipped?'W/S skate':'W/S walk',{timeout:90000});
    await observer.waitForFunction(skateVisible,equipped,{timeout:90000});
  }
  for(const other of ['microduck','hobie']){
    const room='remote-duck-'+other+'-'+Date.now().toString(36);
    const duck=await join(senderContext,'microduck',room);
    const observer=await join(observerContext,other,room);
    await observer.waitForFunction(seesDuck,null,{timeout:90000});
    if(other==='microduck')await duck.waitForFunction(seesDuck,null,{timeout:90000});
    await observer.waitForFunction(jawReaches,{minimum:0,maximum:.03},{timeout:30000});
    await duck.bringToFront();
    await duck.evaluate(()=>document.activeElement?.blur());
    await duck.keyboard.down('Space');
    try{
      await observer.waitForFunction(jawReaches,{minimum:.24,maximum:.33},{timeout:30000});
    }finally{
      await duck.keyboard.up('Space');
    }
    await observer.waitForFunction(jawReaches,{minimum:0,maximum:.03},{timeout:30000});
    await setSkates(duck,observer,true);
    await setSkates(duck,observer,false);
    const traceDirectory=process.env.REMOTE_MICRODUCK_TRACE_DIR;
    const traces=traceDirectory&&engine==='chromium'
      ?(await Promise.all([[browser,'sender'],[peer,'observer']].map(([client,role])=>
        startMotionTrace(client,traceDirectory,other+'-'+role).catch(error=>{
          console.warn('Could not start Chromium motion trace for '+other+' '+role+': '+error);
          return null;
        })))).filter(Boolean):[];
    try{
      if(traces.length)await Promise.all([
        duck.evaluate(()=>performance.mark('remote-microduck-sender')),
        observer.evaluate(()=>performance.mark('remote-microduck-observer'))
      ]);
      const footsteps=await observer.evaluate(()=>globalThis.oceanRemoteDuckFootsteps??0);
      await duck.keyboard.down('w');
      try{
        await observer.waitForFunction(previous=>(globalThis.oceanRemoteDuckFootsteps??0)>previous,footsteps,{timeout:30000});
      }finally{
        await duck.keyboard.up('w');
      }
      const motionProbe=await observer.locator('#fleetDiagnostics').evaluateHandle((element,tracing)=>{
        if(tracing)performance.mark('remote-microduck-metrics-wait');
        const peerMotion=()=>[...(globalThis.oceanRemotePresentations?.values()??[])]
          .find(replica=>replica.model==='microduck')?.motion;
        const drawGapsMs=[];
        let lastDrawAt=peerMotion()?.drawnAt, longestDrawGapMs=0, gapsOver250Ms=0;
        const deadline=performance.now()+10000;
        function sampleDraw(now){
          const drawnAt=peerMotion()?.drawnAt;
          if(drawnAt!==undefined&&drawnAt!==lastDrawAt){
            if(lastDrawAt!==undefined){
              const gap=drawnAt-lastDrawAt;
              longestDrawGapMs=Math.max(longestDrawGapMs,gap);
              if(gap>250)gapsOver250Ms++;
              drawGapsMs.push(Math.round(gap));
              if(drawGapsMs.length>20)drawGapsMs.shift();
            }
            lastDrawAt=drawnAt;
          }
          if(now<deadline)requestAnimationFrame(sampleDraw);
        }
        element.open=true;
        requestAnimationFrame(sampleDraw);
        return ()=>{
          const now=performance.now();
          return {focus:document.hasFocus(),visibility:document.visibilityState,
            motion:peerMotion()?.summary(now)??null,
            drawGapsMs,longestDrawGapMs:Math.round(longestDrawGapMs),gapsOver250Ms,
            lastDrawAgeMs:lastDrawAt===undefined?null:Math.round(now-lastDrawAt),
            panel:document.querySelector('#fleetConnectionDetails')?.textContent};
        };
      },traces.length>0);
      try{
        await observer.waitForFunction(()=>{
          const output=document.querySelector('#fleetConnectionDetails').textContent;
          return output.includes('p95 jitter ')&&output.includes('p95 pose jump ');
        },null,{timeout:10000});
      }catch(error){
        const diagnostics=await Promise.race([
          motionProbe.evaluate(snapshot=>snapshot()).catch(probeError=>({error:String(probeError)})),
          new Promise(resolve=>setTimeout(resolve,8000,{error:'Observer did not return diagnostics'}).unref())
        ]);
        console.error('Remote MicroDuck motion diagnostics with '+other+': '+JSON.stringify(diagnostics));
        throw error;
      }
    }finally{
      if(traces.length){
        const result=await Promise.race([
          Promise.all(traces.map(stop=>stop().catch(error=>console.warn('Chromium motion trace failed for '+other+': '+error)))),
          new Promise(resolve=>setTimeout(resolve,12000,'timeout').unref())
        ]);
        if(result==='timeout')console.warn('Chromium motion trace timed out for '+other);
      }
    }
    console.log(await observer.locator('#fleetConnectionDetails').textContent());
    await duck.evaluate(()=>{globalThis.suspendRemoteDuckPose=true;});
    try{
      await observer.waitForFunction(noDuck,null,{timeout:30000});
    }finally{
      await duck.evaluate(()=>{globalThis.suspendRemoteDuckPose=false;});
    }
    await observer.waitForFunction(seesDuck,null,{timeout:30000});
    await observer.waitForFunction(duckScanFinished,null,{timeout:30000});
    const scanLinks=await observer.evaluate(()=>globalThis.remoteDuckScanLinks());
    if(!['wire','surface'].every(variant=>scanLinks.some(link=>link.variant===variant))||
      scanLinks.some(link=>link.count!==1))throw Error('Remote MicroDuck scan programs linked again after expiry: '+JSON.stringify(scanLinks));
    console.log('Remote MicroDuck scan programs linked once across expiry and recreation with '+other);
    await duck.close();
    await observer.waitForFunction(noDuck,null,{timeout:30000});
    await observer.close();
    console.log('Remote MicroDuck renders, opens and closes its jaw, sends footsteps, shows and removes skates, and clears with '+other);
  }
}

await withSite(directory,async (browser,site,peer)=>{
  const model=await fetch(new URL('microduck/microduck.glb',site),{method:'HEAD'});
  if(!model.ok)throw Error('The packaged MicroDuck model is unavailable (HTTP '+model.status+')');
  const server=createServer(),relay=attachSignalRelay(server);
  try{
    server.listen(0,'127.0.0.1');
    await once(server,'listening');
    const url='ws://127.0.0.1:'+server.address().port+'/signal';
    await checkRemoteDucks(browser,peer,site,url);
  }finally{
    for(const socket of relay.clients)socket.terminate();
    relay.close();
    server.close();
  }
},engine,{separatePeer:true});
