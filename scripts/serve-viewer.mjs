import {createReadStream} from 'node:fs';
import {stat} from 'node:fs/promises';
import {createServer} from 'node:http';
import {extname,resolve,sep} from 'node:path';

const [directory='viewer',port='8074']=process.argv.slice(2);
const root=resolve(directory);
const harbor=process.env.OCEAN_HARBOR_XTASK
  ?(await import('./harbor-flow/recompute.mjs')).localHarborSolver(root,process.env)
  :null;
const types={
  '.css':'text/css', '.html':'text/html', '.js':'text/javascript',
  '.json':'application/json', '.mjs':'text/javascript', '.wasm':'application/wasm',
  '.png':'image/png', '.jpg':'image/jpeg', '.jpeg':'image/jpeg', '.webp':'image/webp',
  '.svg':'image/svg+xml', '.glb':'model/gltf-binary', '.gltf':'model/gltf+json',
  '.mp3':'audio/mpeg', '.ogg':'audio/ogg', '.wav':'audio/wav',
  '.webm':'video/webm', '.mp4':'video/mp4',
};
const server=createServer(async (request,response)=>{
  if(harbor&&await harbor.handle(request,response))return;
  if(request.method!=='GET'&&request.method!=='HEAD'){
    response.writeHead(405,{Allow:'GET, HEAD'}).end();
    return;
  }
  let path,file;
  try{
    const url=new URL(request.url,'http://localhost');
    const pathname=decodeURIComponent(url.pathname);
    if(pathname==='/wreck-flow.html'){
      response.writeHead(308,{Location:'/wreck-volume.html'+url.search}).end();
      return;
    }
    path=resolve(root,'.'+pathname);
    if(path!==root&&!path.startsWith(root+sep)){
      response.writeHead(403).end();
      return;
    }
    path=(await harbor?.asset(pathname))??path;
    file=await stat(path);
    if(file.isDirectory()){
      path=resolve(path,'index.html');
      file=await stat(path);
    }
    if(!file.isFile()){response.writeHead(404).end();return;}
  }catch(error){
    response.writeHead(error instanceof URIError?400:404).end();
    return;
  }

  const headers={
    'Content-Type':types[extname(path).toLowerCase()]??'application/octet-stream',
    'Cache-Control':'no-cache',
    'Accept-Ranges':'bytes',
  };
  const range=request.headers.range?.match(/^bytes=(\d*)-(\d*)$/);
  let start=0,end=file.size-1,code=200;
  if(range&&(range[1]||range[2])){
    start=range[1]?Number(range[1]):Math.max(0,file.size-Number(range[2]));
    end=range[1]&&range[2]?Math.min(end,Number(range[2])):end;
    if(start>end){response.writeHead(416,{'Content-Range':'bytes */'+file.size}).end();return;}
    headers['Content-Range']='bytes '+start+'-'+end+'/'+file.size;
    code=206;
  }
  headers['Content-Length']=end-start+1;
  response.writeHead(code,headers);
  if(request.method==='HEAD'||!file.size){response.end();return;}
  const stream=createReadStream(path,{start,end});
  stream.on('error',()=>response.destroy());
  response.on('close',()=>stream.destroy());
  stream.pipe(response);
});
server.listen(Number(port),'127.0.0.1',()=>console.log('Ocean Web at http://127.0.0.1:'+server.address().port));
