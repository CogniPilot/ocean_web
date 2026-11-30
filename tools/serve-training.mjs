// Same-origin local training API for a Rumoca batch runner. The runner takes
// one JSON request per line on stdin and emits one JSON reply per line.
import http from 'node:http';
import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {randomUUID} from 'node:crypto';
import {createInterface} from 'node:readline';
import {readFileSync} from 'node:fs';
import {dirname,resolve} from 'node:path';
import {binaryObservationType} from '../viewer/training-observations.mjs';
import {readObservationReplies,observationHeader} from './fmi-cuda-batch/observation-replies.mjs';

const [portText,viewerUrl,selection,command,...args]=process.argv.slice(2);
if(!command)throw Error('Usage: node tools/serve-training.mjs PORT VIEWER_URL --registry FILE or PORT VIEWER_URL PLANT RUNNER [args...]');
const port=Number(portText),viewer=new URL(viewerUrl),sessions=new Map(),prefix='/api/training';
const closing=new Map();
const runners=new Map();
if(selection==='--registry'){
  const base=dirname(resolve(command));
  for(const [name,entry] of Object.entries(JSON.parse(readFileSync(command,'utf8')))){
    const env={...process.env};
    for(const [field,variable] of [['stackBytes','RUMOCA_CUDA_STACK_BYTES'],['arenaBytes','RUMOCA_CUDA_ARENA_BYTES']]){
      if(entry[field]===undefined)continue;
      if(!Number.isSafeInteger(entry[field])||entry[field]<1)throw Error('Invalid '+field+' for '+name);
      env[variable]=String(entry[field]);
    }
    runners.set(name,{executable:resolve(base,entry.runner),args:[resolve(base,entry.cubin),resolve(base,entry.metadata)],env});
  }
}else{
  runners.set(selection,{executable:command,args,env:process.env});
}
const execute=promisify(execFile);
let probeQueue=Promise.resolve();
function probe(name,fresh=false){
  const runner=runners.get(name);
  if(!fresh&&runner.cached&&Date.now()<runner.expires)return Promise.resolve(runner.cached);
  if(runner.pending)return runner.pending;
  // Probe one CUDA context at a time, even when several plants are selected.
  runner.pending=probeQueue.then(async()=>{
    await Promise.all(closing.values());
    const {stdout}=await execute(runner.executable,[...runner.args,'--capabilities'],{env:runner.env,timeout:30000});
    const info=JSON.parse(stdout);
    if(!Number.isSafeInteger(info.maxLanes)||info.maxLanes<1)throw Error(info.error??'GPU capacity unavailable');
    runner.expires=Date.now()+60000;
    runner.failure=null;
    runner.cached={backend:'CUDA',device:info.device,maxCount:info.maxLanes,freeBytes:info.freeBytes,bytesPerLane:info.bytesPerLane,token:info.token,
      binaryObservations:info.binaryObservations===true};
    return runner.cached;
  }).catch(error=>{
    const message=error.stderr?.trim()||error.message;
    if(!/out of memory|insufficient memory/i.test(message))runner.cached=null;
    runner.failure={message,until:Date.now()+10000};
    throw Error(message);
  }).finally(()=>{runner.pending=null;});
  probeQueue=runner.pending.catch(()=>{});
  return runner.pending;
}
async function capabilities(plant=null){
  const byPlant=Object.create(null),errors=Object.create(null);
  const activePlants=[...new Set(Array.from(sessions.values(),session=>session.plant))];
  const names=plant===null?runners.keys():[plant];
  for(const name of names){
    const runner=runners.get(name);
    if(!runner)continue;
    try{
      // Leave the running training allocation alone and report the last estimate.
      if(sessions.size||closing.size){
        if(!runner.cached)throw Error('GPU in use; this plant has not been measured yet.');
        byPlant[name]={...runner.cached,busy:true};
      }else if(runner.failure&&Date.now()<runner.failure.until){
        throw Error(runner.failure.message);
      }else{
        byPlant[name]=await probe(name);
      }
    }catch(error){
      errors[name]=error.message;
      if(runner.cached&&/out of memory|insufficient memory/i.test(error.message)){
        byPlant[name]={...runner.cached,busy:true};
      }
    }
  }
  const plants=Object.keys(byPlant);
  const single=plants.length===1?byPlant[plants[0]]:{};
  return {...single,plants,byPlant,errors,activePlants,registeredPlants:[...runners.keys()]};
}
function end(id,reason='GPU training session ended'){
  const session=sessions.get(id);if(!session)return closing.get(id);
  sessions.delete(id);clearTimeout(session.timeout);
  const exited=stopRunner(session);
  if(exited){
    closing.set(id,exited);
    void exited.then(()=>closing.delete(id));
  }
  session.pending?.reject(Error(reason));
  return exited;
}
function timeout(id){
  const session=sessions.get(id);clearTimeout(session.timeout);
  session.timeout=setTimeout(()=>end(id),120000);
}
function create(plant,maxCount,binary){
  const id=randomUUID();
  sessions.set(id,{plant,maxCount,binary});
  timeout(id);
  return id;
}
function stopRunner(session){
  const active=session.runner;
  if(!active)return session.retiring;
  session.runner=null;
  session.retiring=active.exited;
  active.proc.kill();
  return active.exited;
}
function launch(id,session,lanes){
  const runner=runners.get(session.plant);
  const env={...runner.env,RUMOCA_CUDA_HEAP_LANES:String(lanes)};
  const proc=spawn(runner.executable,runner.args,{env,stdio:['pipe','pipe','pipe']});
  const active={proc,lanes};
  session.runner=active;
  session.retiring=null;
  const isActive=()=>session.runner===active;
  const fail=reason=>{if(isActive())end(id,reason);};
  let diagnostic='';
  proc.stderr.setEncoding('utf8');
  proc.stderr.on('data',chunk=>{diagnostic=(diagnostic+chunk).slice(-2048);process.stderr.write(chunk);});
  if(session.binary){
    void readObservationReplies(proc.stdout,result=>{
      if(!isActive()||!session.pending)return;
      if(result.info.ok!==true){fail(result.info.error??'GPU step failed');return;}
      const pending=session.pending;
      session.pending=null;
      pending.resolve(result);
    }).catch(error=>fail(error.message));
  }else createInterface({input:proc.stdout}).on('line',line=>{
    const pending=session.pending;if(!pending)return;
    if(!isActive())return;
    session.pending=null;
    // The native runner emits this envelope only after encoding every lane.
    // Forward its completed payload without building a second set of rows.
    if(line.startsWith('{"ok":true,"lanes":[')&&line.endsWith('}')){pending.resolve(line);return;}
    try{const result=JSON.parse(line);if(!result.ok)throw Error(result.error??'GPU step failed');pending.resolve(line);}
    catch(error){pending.reject(error);fail(error.message);}
  });
  proc.stdin.on('error',error=>fail(diagnostic.trim()||error.message));
  proc.on('error',error=>fail(error.message));
  active.exited=new Promise(resolve=>proc.once('close',(code,signal)=>{
    fail(diagnostic.trim()||'GPU physics process exited ('+(signal??code)+')');
    resolve();
  }));
  return active;
}
async function runBatch(id,session,request){
  session.busy=true;
  clearTimeout(session.timeout);
  try{
    const count=request.lanes.length;
    let active=session.runner;
    if(active?.lanes!==count){
      await stopRunner(session);
      if(!sessions.has(id))throw Error('GPU training session unavailable');
      active=launch(id,session,count);
    }
    return await new Promise((resolve,reject)=>{
      session.pending={resolve,reject};
      active.proc.stdin.write(JSON.stringify(request)+'\n');
    });
  }finally{
    session.busy=false;
    if(sessions.has(id))timeout(id);
  }
}
async function read(req,maxBytes=2_000_000){
  const chunks=[];let bytes=0;
  for await(const chunk of req){
    bytes+=chunk.length;if(bytes>maxBytes)throw Error('Training request too large');chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString());
}
const server=http.createServer(async(req,res)=>{
  const [path,query]=req.url.split('?',2);
  if(!path.startsWith(prefix+'/')){
    const upstream=http.request({hostname:viewer.hostname,port:viewer.port||80,path:req.url,method:req.method,headers:{...req.headers,host:viewer.host}},r=>{
      res.writeHead(r.statusCode,r.headers);r.pipe(res);
    });
    upstream.on('error',()=>res.writeHead(502).end());req.pipe(upstream);return;
  }
  const sendJson=(code,payload)=>{res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(payload);};
  const reply=(code,obj)=>sendJson(code,JSON.stringify(obj));
  try{
    const host=req.headers.host;
    if(!['127.0.0.1:'+port,'localhost:'+port].includes(host)||(req.headers.origin&&req.headers.origin!=='http://'+host))
      return reply(403,{error:'Local origin required'});
    if(req.method==='GET'&&path===prefix+'/capabilities')return reply(200,await capabilities(new URLSearchParams(query).get('plant')));
    if(req.method==='POST'&&req.headers['content-type']!=='application/json')return reply(415,{error:'Expected JSON'});
    if(req.method==='POST'&&path===prefix+'/sessions'){
      const request=await read(req);if(!runners.has(request.plant))return reply(400,{error:'Unknown plant'});
      const info=await probe(request.plant,true);
      if(res.destroyed)return;
      if(request.token&&info.token&&request.token!==info.token)return reply(409,{error:'GPU physics and viewer must use the same FMU version.'});
      if(sessions.size>=4)return reply(429,{error:'GPU training sessions are occupied'});
      const id=create(request.plant,info.maxCount,info.binaryObservations&&request.binaryObservations===true);
      res.once('close',()=>{if(!res.writableFinished)end(id);});
      return reply(201,{id,maxCount:info.maxCount});
    }
    if(!path.startsWith(prefix+'/sessions/'))return reply(404,{error:'Unknown training endpoint'});
    const id=path.slice((prefix+'/sessions/').length),session=sessions.get(id);
    if(req.method==='DELETE'){await end(id);return reply(200,{ok:true});}
    if(!session)return reply(404,{error:'GPU training session unavailable'});
    if(req.method!=='POST')return reply(405,{error:'Expected POST or DELETE'});
    const request=await read(req,Math.max(2_000_000,session.maxCount*4096));
    if(!['reset','advance'].includes(request.op)||!Array.isArray(request.lanes)||request.lanes.length<1||request.lanes.length>session.maxCount||
       !Array.isArray(request.outputs)||request.outputs.length>64||request.outputs.some(n=>typeof n!=='string'))
      return reply(400,{error:'Invalid batch'});
    if(session.busy)return reply(409,{error:'Previous GPU step still running'});
    if(request.op==='advance'&&session.runner?.lanes!==request.lanes.length)
      return reply(400,{error:'Reset before advancing or changing batch size'});
    delete request.observationFormat;
    if(session.binary)request.observationFormat='f64le';
    res.once('close',()=>{if(!res.writableEnded)end(id);});
    const payload=await runBatch(id,session,request);
    if(session.binary){
      res.writeHead(200,{'Content-Type':binaryObservationType,'Cache-Control':'no-store'});
      res.write(observationHeader(payload.info));
      return res.end(payload.bytes);
    }
    return sendJson(200,payload);
  }catch(error){return reply(400,{error:error.message});}
});
server.listen(port,'127.0.0.1',()=>{
  console.log('Training on http://127.0.0.1:'+port);
  void capabilities();
});
process.on('exit',()=>{for(const id of sessions.keys())end(id);});
