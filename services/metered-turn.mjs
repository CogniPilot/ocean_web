// Use a METERED_ICE_SERVERS JSON secret, or fetch the settings from Metered
// with METERED_WORKSPACE and METERED_CREDENTIAL_API_KEY.
import {turnsHostProblem} from './turn-urls.mjs';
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
        // An operator's list is held to the rule the home relay's is; Metered's own answer names its hosts.
        const problem=Array.isArray(iceServers)?turnsHostProblem(iceServers.flatMap(server=>[].concat(server?.urls??[]))):null;
        if(problem)return reply({error:problem},503);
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
      return reply({iceServers});
    }catch{
      return reply({},502);
    }
  }
};
