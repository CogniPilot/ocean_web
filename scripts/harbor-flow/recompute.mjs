import {spawn} from 'node:child_process';
import {createHash,randomUUID} from 'node:crypto';
import {stat} from 'node:fs/promises';
import {resolve} from 'node:path';
import {createInterface} from 'node:readline';

const route='/api/wreck-current';
const sweepLimit=1600;

function json(response,code,value){
  response.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'});
  response.end(JSON.stringify(value));
}

export function localHarborSolver(siteRoot,environment){
  const {OCEAN_HARBOR_XTASK:xtask,OCEAN_HARBOR_GRID:grid,OCEAN_HARBOR_FMU:fmu}=environment;
  const site=createHash('sha256').update(siteRoot).digest('hex').slice(0,16);
  const output=resolve(environment.OCEAN_HARBOR_STATE??'build/harbor-local-current/'+site);
  let job={phase:'idle'};

  function start(speed,bearing){
    const active={id:randomUUID(),phase:'running',speed,bearing,sweeps:0,sweepLimit};
    job=active;
    const child=spawn(xtask,['harbor-publish','--output',output,'--grid',grid,'--fmu',fmu,
      '--speed',String(speed),'--bearing',String(bearing)],
      {env:{...environment,HARBOR_SOLVER_VERBOSE:'1'},stdio:['ignore','pipe','pipe']});
    let failure,report='';
    child.stdout.on('data',chunk=>{report=(report+chunk).slice(-512);});
    const lines=createInterface({input:child.stderr});
    lines.on('line',line=>{
      const progress=/^(\d+) sweeps: update (\S+), divergence (\S+)\/s; (\S+)s$/.exec(line);
      if(progress){
        const [sweeps,relativeUpdate,divergence,elapsed]=progress.slice(1).map(Number);
        Object.assign(active,{sweeps,relativeUpdate,divergence,elapsed});
      }else if(line.startsWith('xtask:')){
        console.error(line);
        failure=line.includes('did not converge')?'The harbor solve did not converge.':'The local harbor solver failed.';
      }
    });
    child.on('error',error=>{console.error(error);failure='The local harbor solver could not start.';});
    child.on('close',code=>{
      if(code===0){
        active.phase='complete';
        active.reused=report.startsWith('reused');
      }else{
        active.phase='failed';
        active.error=failure??'The local harbor solver stopped before publishing a field.';
      }
      if(active.next)start(active.next.speed,active.next.bearing);
    });
  }

  return {
    async handle(request,response){
      if(request.url.split('?')[0]!==route)return false;
      const origin='http://'+request.headers.host;
      if(!/^(?:127\.0\.0\.1|localhost)(?::\d+)?$/.test(request.headers.host??'')){
        json(response,403,{error:'Use the loopback Ocean Web address.'});
      }else if(request.method==='GET'){
        json(response,200,job);
      }else if(request.method!=='POST'){
        response.setHeader('Allow','GET, POST');
        json(response,405,{error:'Unsupported harbor solver request.'});
      }else if(request.headers.origin!==origin){
        json(response,403,{error:'Start the solve from the local Ocean Web page.'});
      }else if(request.headers['content-type']?.split(';')[0].trim()!=='application/json'){
        json(response,415,{error:'Expected a JSON request.'});
      }else{
        let settings;
        try{
          let body='';
          for await(const chunk of request.iterator({destroyOnReturn:false})){
            body+=chunk.toString();
            if(body.length>256){
              request.resume();
              json(response,413,{error:'Current settings request is too large.'});
              return true;
            }
          }
          settings=JSON.parse(body);
        }catch{
          json(response,400,{error:'Invalid current settings.'});
          return true;
        }
        const {speed,bearing}=settings??{};
        if(!Number.isFinite(speed)||speed<0||speed>3.5||
           !Number.isFinite(bearing)||bearing<0||bearing>=360){
          json(response,400,{error:'Use 0–3.5 m/s and a true bearing from 0° to 359°.'});
        }else if(job.phase==='running'){
          // Keep one pending inlet condition while the active field is being solved.
          job.next=(job.speed===speed&&job.bearing===bearing)?undefined:{speed,bearing};
          json(response,202,job);
        }else{
          start(speed,bearing);
          json(response,202,job);
        }
      }
      return true;
    },
    async asset(pathname){
      const match=/^\/assets\/harbor-current\/(active\.json|[a-f0-9]{64}\/(?:field\.json|velocity\.f32|walls\.u8))$/.exec(pathname);
      if(!match)return undefined;
      const path=resolve(output,match[1]);
      try{if((await stat(path)).isFile())return path;}
      catch(error){if(error.code!=='ENOENT')throw error;}
      return undefined;
    },
  };
}
