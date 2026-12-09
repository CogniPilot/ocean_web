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
  for(const other of ['microduck','hobie']){
    const room='remote-duck-'+other;
    const duck=await join('microduck',room);
    const observer=await join(other,room);
    await observer.waitForFunction(seesDuck,null,{timeout:90000});
    if(other==='microduck')await duck.waitForFunction(seesDuck,null,{timeout:90000});
    await duck.close();
    await observer.waitForFunction(()=>globalThis.oceanRemoteDucks?.size===0,null,{timeout:30000});
    await observer.close();
    console.log('Remote MicroDuck renders and clears with '+other);
  }
},engine);
