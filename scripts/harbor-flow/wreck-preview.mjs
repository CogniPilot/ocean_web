import {createHash} from 'node:crypto';
import {existsSync} from 'node:fs';
import {mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import bed from '../../viewer/bathymetry.js';
import {wreckSites} from '../../viewer/red-sea-sites.mjs';

export const recordingFiles=['field.json','velocity.i16','wall-faces.u8'];

export function wreckPreview(root,repository,launch){
  const operator=join(repository,'build/wreck-operator/PropellerFlow');
  const enabled=process.env.OCEAN_WRECK_PYTHON&&existsSync(join(operator,'sources/rmc_assign.c'));
  const records=new Map();

  async function solve(site,speed,bearing,progress){
    const wreck=wreckSites.find(wreck=>wreck.id===site);
    const {positions,indices}=JSON.parse(await readFile(join(root,'assets/red-sea',site,'collision.json')));
    const floor=bed.height(wreck.east,wreck.north),origin=[wreck.east,wreck.north,floor-wreck.burial];
    // The collision mesh is in site-local ENU, with the same placement as the game.
    const geometry=Buffer.alloc(84+50*indices.length/3);
    geometry.writeUInt32LE(indices.length/3,80);
    for(let i=0;i<indices.length;i++)for(let d=0;d<3;d++){
      geometry.writeFloatLE(positions[3*indices[i]+d]+origin[d],96+50*Math.floor(i/3)+12*(i%3)+4*d);
    }
    const geometrySha256=createHash('sha256').update(geometry).digest('hex');
    const work=await mkdtemp(join(tmpdir(),'ocean-wreck-cfd-'));
    try{
      const mesh=join(work,site+'.stl');
      await writeFile(mesh,geometry);
      await launch(process.env.OCEAN_WRECK_PYTHON,[
        join(repository,'scripts/benchmarks/wreck-current/solve.py'),operator,mesh,work,
        '--floor',String(floor),'--speed',String(speed),'--bearing',String(bearing),
        '--spacing','1','--margin','6','--lattice-speed','0.035','--average-transits','6','--transits','40',
      ],progress);
      const files=new Map(await Promise.all(recordingFiles.map(async name=>[name,await readFile(join(work,name))])));
      records.set(site,files);
      return {geometrySha256,manifest:'./api/harbor-current/records/'+site+'/field.json'};
    }finally{await rm(work,{recursive:true,force:true});}
  }
  return {
    enabled:Boolean(enabled),
    validSite:site=>wreckSites.some(wreck=>wreck.id===site),
    getFile:(site,name)=>records.get(site)?.get(name),
    solve,
  };
}
