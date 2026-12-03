import {prepareInstance} from './fmi3/instance.mjs';

let models;
let factories;
async function solve({panels,jet,showStreams}){
  const corners=panels.flat(2);
  factories??=Promise.all(['AC33Lattice','AC33SectionPressure','AC33Field'].map(name=>
    prepareInstance('../assets/yru-tunnel/'+name)));
  const [lattice,pressure,field]=await factories;
  models??={};
  async function evaluate(name,factory,inputs){
    if(!models[name])models[name]=await factory(inputs);
    else{
      for(const [key,value] of Object.entries(inputs))models[name].set(key,value);
      models[name].advance(.01);
    }
    return models[name];
  }
  const start=performance.now();
  const system=await evaluate('lattice',lattice,{corners,jet});
  const [gamma,effective]=system.getMany(['gamma','effective']);
  const recovery=await evaluate('pressure',pressure,{corners,jet,gamma,effective});
  const [lee,windward]=recovery.getMany(['lee','windward']);
  const tracks=[];
  if(showStreams && jet>0){
    const tracer=await evaluate('field',field,{corners,jet,gamma,seed:[-1,0,1]});
    for(const height of [.87,1.18,1.52,1.94,2.28,2.61])for(let col=-3;col<=3;col++){
      tracer.set('seed',[-1.1,col*.095,height]);tracer.advance(.01);
      tracks.push(tracer.get('path'));
    }
  }
  if(![...lee,...windward,...tracks.flat()].every(Number.isFinite))throw Error('Non-finite vortex solution');
  return {lee,windward,tracks,elapsed:performance.now()-start};
}
let pending,busy=false;
self.onmessage=async ({data})=>{
  pending=data;
  if(busy)return;
  busy=true;
  while(pending){
    const request=pending;pending=null;
    try{self.postMessage({id:request.id,...await solve(request)});}
    catch(error){self.postMessage({id:request.id,error:error.message});models=undefined;}
  }
  busy=false;
};
