// Pinned files from the Apache-2.0 @cognipilot/rumoca npm release.
const base='https://unpkg.com/@cognipilot/rumoca@0.11.0/';
const integrity=['sha384-K0x+Lfbo0sp+xTV9aGRESeHpy1zavF1ltAMCElqav+2HaUnrQfD2Pxgp18DM11u3',
  'sha384-6Va8x6W7vB9HyRLunws/rXvIRK9JvsZ7Ct6wZuU37g1aTvVnp4nhFH3s0qMepyxW'];
async function runtime(){
  const responses=await Promise.all(['rumoca_bind_wasm.js','rumoca_bind_wasm_bg.wasm'].map(async(file,i)=>{
    const response=await fetch(base+file,{integrity:integrity[i],credentials:'omit',referrerPolicy:'no-referrer'});
    if(!response.ok)throw Error('Rumoca runtime returned HTTP '+response.status);
    return response;
  }));
  const url=URL.createObjectURL(new Blob([await responses[0].arrayBuffer()],{type:'application/javascript'}));
  try{
    const rumoca=await import(url);
    await rumoca.default({module_or_path:responses[1]});
    return rumoca;
  }finally{URL.revokeObjectURL(url);}
}
let session,keys,names;
self.onmessage=async({data})=>{
  try{
    if(data.model){
      const rumoca=await runtime();
      if(Object.keys(data.workspace).length)rumoca.sync_workspace_sources(JSON.stringify(data.workspace));
      session=rumoca.WasmSimulationSession.withInteractiveConfiguration(data.source,data.model.className,'{}');
      keys=data.model.pose;
      names=JSON.stringify(keys.filter(key=>typeof key==='string'));
    }else session.advance_to(data.time);
    const values=session.read_values(names);
    let index=0;
    const pose=keys.map(key=>typeof key==='string'?values[index++]:key);
    self.postMessage({pose,time:session.time()});
  }catch(error){
    self.postMessage({error:String(error?.message??error).slice(0,500)});
    self.close();
  }
};
