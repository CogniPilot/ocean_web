import {beginWorkerJob} from './worker-profile.mjs';
import {loadInstance} from './fmi3/instance.mjs';

const outputs=['position','quaternion','liquidFraction','spill','puddle','pieces'];
export function attachBoardwalkContact(port){
  let model,origin,closed=false;

  function readFrame(){
    const [position,quaternion,liquidFraction,spill,puddle,pieces]=model.getMany(outputs);
    for(const values of [position,spill,puddle])for(let i=0;i<3;i++)values[i]+=origin[i];
    for(let row=0;row<pieces.length;row+=7)for(let i=0;i<3;i++)pieces[row+i]+=origin[i];
    return {position,quaternion,liquidFraction,spill,puddle,pieces};
  }

  port.onmessage=async({data})=>{
    if(data.close){closed=true;model?.close();port.close();return;}
    const job=beginWorkerJob(data.anchor?'Initialize boardwalk glass':'Advance boardwalk glass',1000*data.dt);
    try{
      let shapes;
      if(data.anchor){
        origin=data.anchor;
        model=await loadInstance('MicroduckCocktail',{});
        if(closed){model.close();return;}
        const [capsules,foot,lip,pieces]=model.getMany(['glassCapsules','glassFoot','glassLip','pieceRadii']);
        shapes={capsules,foot,lip,pieces};
      }else{
        if(data.spheres)model.set('duckSpheres',data.spheres);
        model.set('floor',data.floor);
        job?.phase('Contact inputs', 'input');
        model.advance(data.dt);
        job?.phase('FMI solve', 'solve');
      }
      port.postMessage({frame:readFrame(),shapes});
    }catch(error){port.postMessage({error:error.message});}finally{job?.finish();}
  };
}
