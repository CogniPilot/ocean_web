import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {recordingFiles,wreckPreview} from './wreck-preview.mjs';

const repository=fileURLToPath(new URL('../../',import.meta.url));
const grid=resolve(repository,'build/harbor-flow/grid.json');
const model=resolve(repository,'build/harbor-flow/HarborCurrentSolver.fmu');
const publisher=fileURLToPath(new URL('./publish.py',import.meta.url));

function launch(command,args,onProgress){
  return new Promise((resolve,reject)=>{
    const processHandle=spawn(command,args,
      {cwd:repository,env:{...process.env,HARBOR_SOLVER_VERBOSE:'1'},stdio:['ignore','pipe','pipe']});
    let log='';
    for(const stream of [processHandle.stdout,processHandle.stderr])stream.on('data',data=>{
      log=(log+data.toString()).slice(-4096);
      const progress=log.match(/(?:\d+ sweeps: update |Step \d+[ /]|.* cells touching solid links)[^\n]*/g)?.at(-1);
      if(progress)onProgress(progress.trim());
    });
    processHandle.on('error',reject);
    processHandle.on('close',code=>{
      if(code===0)resolve();
      else{
        const lines=log.trim().split('\n');
        const details=lines.reverse().find(line=>line&&!/^\(options:|^Traceback/.test(line));
        console.error('Current solve failed',log.trim());
        reject(new Error(details||'Solver exited with code '+code+'.'));
      }
    });
  });
}

export function harborCurrentRoutes(root){
  const enabled=process.env.OCEAN_HARBOR_SOLVER==='1'&&existsSync(grid)&&existsSync(model);
  const wreck=wreckPreview(root,repository,launch);
  let job={state:'idle'};
  const reply=(response,status,data)=>response.writeHead(status,{'Content-Type':'application/json',
    'Cache-Control':'no-store'}).end(JSON.stringify(data));

  return async function handle(request,response){
    const {host}=request.headers;
    if(!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host??''))return reply(response,403,{});
    const pathname=new URL(request.url,'http://localhost').pathname;
    if(pathname!=='/api/harbor-current'){
      const [,site,name]=pathname.match(/^\/api\/harbor-current\/records\/([a-z]+)\/([^/]+)$/)??[];
      const bytes=request.method==='GET'&&recordingFiles.includes(name)&&wreck.getFile(site,name);
      if(!bytes)return reply(response,404,{});
      return response.writeHead(200,{'Cache-Control':'no-store',
        'Content-Type':name==='field.json'?'application/json':'application/octet-stream'}).end(bytes);
    }
    if(request.method==='GET')return reply(response,200,{enabled,wreckEnabled:wreck.enabled,...job});
    if(request.method!=='POST')return reply(response,405,{});
    if(request.headers.origin!=='http://'+host||request.headers['content-type']!=='application/json'){
      return reply(response,403,{error:'Open Wreck Flow on the local simulator to submit a solve.'});
    }
    let body='';
    for await(const chunk of request){
      body+=chunk.toString();
      if(body.length>1024)return reply(response,413,{error:'Current request is too large.'});
    }
    let parameters;
    try{parameters=JSON.parse(body);}catch{return reply(response,400,{error:'Invalid current request.'});}
    const {speed,bearing:requestedBearing,solver='harbor',site}=parameters??{};
    if(!Number.isFinite(speed)||speed<0||!Number.isFinite(requestedBearing)){
      return reply(response,400,{error:'Enter a nonnegative speed and a finite true bearing.'});
    }
    if(solver!=='harbor'&&solver!=='rumoca')return reply(response,400,{error:'Unknown current solver.'});
    const trial=solver==='rumoca';
    if(trial&&(!wreck.validSite(site)||speed<=0))return reply(response,400,{error:'Select a wreck and a positive speed for a Rumoca trial.'});
    if(trial?!wreck.enabled:!enabled)return reply(response,503,{error:'The selected local solver is unavailable.'});
    if(job.state==='running')return reply(response,409,{error:'A harbor solve is already running.'});
    const bearing=((requestedBearing%360)+360)%360;
    job={state:'running',speed,bearing,solver,site};
    const started=performance.now(),seconds=()=>((performance.now()-started)/1000).toFixed(1);
    const progress=progress=>{job.progress=progress;};
    const pending=trial?wreck.solve(site,speed,bearing,progress):launch(process.env.OCEAN_HARBOR_PYTHON??'python3',
      [publisher,'--output',resolve(root,'assets/harbor-current'),'--grid',grid,'--fmu',model,
        '--speed',String(speed),'--bearing',String(bearing)],progress);
    pending.then(record=>{job={...job,...record,state:'ready',seconds:seconds()};},
      error=>{job={...job,state:'failed',message:error.message,seconds:seconds()};});
    reply(response,202,job);
  };
}
