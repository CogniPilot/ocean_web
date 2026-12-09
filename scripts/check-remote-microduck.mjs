// Run against a packaged viewer with its MicroDuck assets.
import {withSite,vehiclePage} from './check-timing-panel.mjs';
import {oceanVehicles} from '../viewer/vehicle-catalog.mjs';

const [directory,engine='chromium']=process.argv.slice(2);
if(!directory)throw Error('Usage: node scripts/check-remote-microduck.mjs SITE [ENGINE]');

await withSite(directory,async (browser,site)=>{
  const model=await fetch(new URL('microduck/microduck.glb',site),{method:'HEAD'});
  if(!model.ok)throw Error('The packaged MicroDuck model is unavailable (HTTP '+model.status+')');
  const context=await browser.newContext({viewport:{width:480,height:300}});
  await context.addInitScript(()=>localStorage.setItem('ocean-web-network-v1',JSON.stringify({
    discoveryRelays:['ws://127.0.0.1:9/signal'],stunServers:[]
  })));
  await context.addInitScript(()=>{
    const prototype=BroadcastChannel.prototype;
    const descriptor=Object.getOwnPropertyDescriptor(prototype,'onmessage');
    Object.defineProperty(prototype,'onmessage',{...descriptor,set(handler){
      descriptor.set.call(this,function(event){
        if(globalThis.oceanJawOnlyObserver){
          const {action,data}=event.data??{};
          if(action==='duck-skates-v1'){
            if(data?.byteLength===196)globalThis.oceanIgnoredSkatePose=true;
            return;
          }
          if(action==='duck-pose-v2'&&data?.byteLength!==756)return;
        }
        return handler?.call(this,event);
      });
    }});
  });
  async function join(vehicle,room){
    const tab=await context.newPage();
    const url=new URL(vehiclePage(site,oceanVehicles.find(entry=>entry.id===vehicle)));
    url.searchParams.set('room',room);
    url.searchParams.set('join','1');
    url.searchParams.set('mpdebug','1');
    await tab.goto(url.href,{waitUntil:'domcontentloaded'});
    await tab.locator('#startupScreen').waitFor({state:'hidden',timeout:360000});
    return tab;
  }
  const seesDuck=()=>[...(globalThis.oceanRemoteDucks?.values()??[])].some(({robot})=>
    robot?.group.parent&&robot.group.visible&&robot.group.children.some(body=>body.children.some(part=>part.isMesh)));
  const jawReaches=({minimum,maximum})=>[...(globalThis.oceanRemoteDucks?.values()??[])].some(({robot})=>{
    const jaw=robot?.group.getObjectByName('MicroDuck jaw pivot');
    if(!jaw)return false;
    const angle=2*Math.acos(Math.min(1,Math.abs(jaw.quaternion.w)));
    return angle>=minimum&&angle<=maximum;
  });
  const skateVisible=visible=>[...(globalThis.oceanRemoteDucks?.values()??[])].some(({robot})=>
    robot?.group.getObjectByName('MicroDuck skate')?.visible===visible);
  for(const other of ['microduck','hobie']){
    const room='remote-duck-'+other;
    const duck=await join('microduck',room);
    const observer=await join(other,room);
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
    if(other==='microduck')await observer.evaluate(()=>{globalThis.oceanJawOnlyObserver=true;});
    await duck.keyboard.press('z');
    if(other==='microduck'){
      await observer.waitForFunction(()=>globalThis.oceanIgnoredSkatePose,null,{timeout:90000});
      await duck.keyboard.down('Space');
      try{
        await observer.waitForFunction(jawReaches,{minimum:.24,maximum:.33},{timeout:30000});
      }finally{
        await duck.keyboard.up('Space');
      }
      await observer.waitForFunction(jawReaches,{minimum:0,maximum:.03},{timeout:30000});
      await observer.evaluate(()=>{globalThis.oceanJawOnlyObserver=false;});
    }
    await observer.waitForFunction(skateVisible,true,{timeout:90000});
    await duck.keyboard.press('z');
    await observer.waitForFunction(skateVisible,false,{timeout:90000});
    const footsteps=await observer.evaluate(()=>globalThis.oceanRemoteDuckFootsteps??0);
    await duck.keyboard.down('w');
    try{
      await observer.waitForFunction(previous=>(globalThis.oceanRemoteDuckFootsteps??0)>previous,footsteps,{timeout:30000});
    }finally{
      await duck.keyboard.up('w');
    }
    await duck.close();
    await observer.waitForFunction(()=>globalThis.oceanRemoteDucks?.size===0,null,{timeout:30000});
    await observer.close();
    console.log('Remote MicroDuck renders, opens and closes its jaw, sends footsteps, shows and removes skates, and clears with '+other);
  }
},engine);
