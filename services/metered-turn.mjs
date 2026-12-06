// Use a METERED_ICE_SERVERS JSON secret, or fetch the settings from Metered
// with METERED_WORKSPACE and METERED_CREDENTIAL_API_KEY.
// Firefox does not use a turns: address given as an IP, and a TLS certificate names a host. Such
// entries are dropped, with a warning naming each, and the rest are served: refusing the whole list
// would cut every player off the relay. This file stays self-contained, since it is deployed as a
// Worker; check-turn-credentials holds it to the home relay's rule in services/turn-urls.mjs.
const turnsOnIp=/^turns:(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:.]+\])(:\d+)?(\?|$)/i;
function usableIceServers(iceServers){
  return iceServers.flatMap(server=>{
    const urls=[].concat(server?.urls??[]);
    const kept=urls.filter(url=>{
      if(typeof url==='string'&&turnsOnIp.test(url)){
        console.warn('Dropped '+url+': use the TLS certificate\'s hostname, since Firefox does not use a turns: address given as an IP.');
        return false;
      }
      return true;
    });
    if(!kept.length)return [];
    return [kept.length===urls.length?server:{...server,urls:kept}];
  });
}

export default {
  async fetch(request,env){
    const origin=env.OCEAN_ORIGIN??'https://cognipilot.github.io';
    const headers={'Access-Control-Allow-Origin':origin,'Cache-Control':'no-store'};
    const reply=(body,status=200)=>Response.json(body,{status,headers});
    if(new URL(request.url).pathname!=='/ice')return reply({},404);
    if(request.method!=='GET')return reply({},405);
    try{
      let iceServers;
      if(env.METERED_ICE_SERVERS){
        iceServers=JSON.parse(env.METERED_ICE_SERVERS);
      }else{
        const workspace=env.METERED_WORKSPACE;
        if(!workspace||!/^[a-z0-9_-]+$/i.test(workspace)||!env.METERED_CREDENTIAL_API_KEY)
          return reply({},503);
        const upstream=new URL('/api/v1/turn/credentials','https://'+workspace+'.metered.live');
        upstream.searchParams.set('apiKey',env.METERED_CREDENTIAL_API_KEY);
        const response=await fetch(upstream,{signal:AbortSignal.timeout(3000),redirect:'manual'});
        if(!response.ok)return reply({},502);
        iceServers=await response.json();
      }
      if(!Array.isArray(iceServers))return reply({},502);
      iceServers=usableIceServers(iceServers);
      if(!iceServers.length)return reply({},502);
      return reply({iceServers});
    }catch{
      return reply({},502);
    }
  }
};
