import {createProfiledWorker} from './worker-profile.mjs';
const inputsPerSphere=7,sphereCount=52;

export function loadCocktail(anchor,surfaceHeight){
  const worker=createProfiledWorker(new URL('./microduck-cocktail-worker.mjs',import.meta.url),"Cocktail contact");
  const spheres=new Float64Array(sphereCount*inputsPerSphere);
  const priorSpheres=spheres.slice(),floor=new Float64Array(6);
  let frame,shapes,lastTime,priorCollision,collisionTime,pending=true,failed=false;
  function fail(message){
    failed=true;
    worker.terminate();
    console.warn('Island cocktail physics unavailable',message);
  }
  worker.onmessage=({data})=>{
    if(data.error){fail(data.error);return;}
    pending=false;frame=data.frame;shapes??=data.shapes;
  };
  worker.onerror=event=>fail(event.message);
  worker.postMessage({anchor});

  function setColliders(collision,time){
    if(collision===priorCollision)return false;
    priorSpheres.set(spheres);
    spheres.fill(0);
    const stamp=collision?.time??time,elapsed=stamp-collisionTime;
    const velocitySamples=priorCollision?.origin===collision?.origin&&elapsed>0&&elapsed<.20;
    let offset=0;
    function push(x,y,z,radius){
      if(offset===spheres.length)return;
      spheres[offset]=x+collision.origin.x-anchor[0];
      spheres[offset+1]=y+collision.origin.y-anchor[1];
      spheres[offset+2]=z+collision.origin.z-anchor[2];
      spheres[offset+3]=radius;
      if(velocitySamples&&priorSpheres[offset+3]===radius){
        for(let i=0;i<3;i++)spheres[offset+4+i]=(spheres[offset+i]-priorSpheres[offset+i])/elapsed;
      }
      offset+=inputsPerSphere;
    }
    if(collision?.groundShapes){
      const rows=collision.groundShapes;
      for(let i=0;i<rows.length;i+=4)push(rows[i],rows[i+1],rows[i+2],rows[i+3]);
    }
    if(collision?.selfShapes){
      const rows=collision.selfShapes;
      // Represent every capsule before filling the remaining slots with endpoints.
      for(let i=0;i<rows.length;i+=7){
        const [x,y,z,X,Y,Z,radius]=rows.subarray(i,i+7);
        push((x+X)/2,(y+Y)/2,(z+Z)/2,radius);
      }
      for(let i=0;i<rows.length;i+=7){
        const [x,y,z,X,Y,Z,radius]=rows.subarray(i,i+7);
        push(x,y,z,radius);
        push(X,Y,Z,radius);
      }
    }
    priorCollision=collision;collisionTime=stamp;
    return true;
  }

  function floorAt(values,offset=0){
    return surfaceHeight(values[offset],values[offset+1])-anchor[2];
  }

  return {
    get shapes(){return shapes;},
    advance(time,collision){
      if(pending||failed)return frame;
      const elapsed=time-lastTime;
      lastTime=time;
      if(!(elapsed>0))return frame;
      floor[0]=floorAt(frame.position);
      for(let i=0;i<4;i++)floor[i+1]=floorAt(frame.pieces,i*7);
      floor[5]=frame.puddle[3]>.0001?floorAt(frame.puddle):floor[0];
      pending=true;
      worker.postMessage({dt:Math.min(.08,elapsed),floor,spheres:setColliders(collision,time)?spheres:undefined});
      return frame;
    },
    close:()=>worker.terminate()
  };
}
