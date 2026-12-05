export const islandObstacleSlots=6;

// Blender exports the dimensions of the same boxes it adds to the mesh.
export function boardwalkObstacleBoxes(shell){
  let boxes=[];
  shell.traverse(({userData})=>{
    if(userData.postBoxes)boxes=JSON.parse(userData.postBoxes);
  });
  return boxes;
}

function obstacleBounds(row,capsule){
  if(capsule){
    const [ax,ay,az,bx,by,bz,r]=row;
    return [Math.min(ax,bx)-r,Math.min(ay,by)-r,Math.min(az,bz)-r,
      Math.max(ax,bx)+r,Math.max(ay,by)+r,Math.max(az,bz)+r];
  }
  const [x,y,z,hx,hy,hz,yaw]=row,c=Math.abs(Math.cos(yaw)),s=Math.abs(Math.sin(yaw));
  const dx=c*hx+s*hy,dy=s*hx+c*hy;
  return [x-dx,y-dy,z-hz,x+dx,y+dy,z+hz];
}

// The scene sends a few nearby static shapes in the actor's reference frame.
// The FMU owns all body contacts and loads.
export function islandObstacleInput({boxes=[],caps=[]}={},origin){
  const lists=[boxes,caps].map((shapes,kind)=>shapes.map(row=>({row,bounds:obstacleBounds(row,kind===1)})));
  const worldOffset=[origin.x,origin.y,origin.z];
  const values=new Float64Array(2*islandObstacleSlots*7);
  const cellLength=.35;
  let previousCell,hadModels=false;
  return (position,modelCapsules)=>{
    const cell=[position.x,position.y,position.z].map(value=>Math.floor(value/cellLength));
    const moved=worldOffset[0]!==origin.x||worldOffset[1]!==origin.y||worldOffset[2]!==origin.z;
    if(moved){worldOffset[0]=origin.x;worldOffset[1]=origin.y;worldOffset[2]=origin.z;}
    if(!moved&&!hadModels&&!modelCapsules?.length&&previousCell?.every((value,index)=>value===cell[index]))return;
    previousCell=cell;hadModels=Boolean(modelCapsules?.length);
    const centre=cell.map(value=>(value+.5)*cellLength);
    values.fill(0);
    lists.forEach((shapes,kind)=>{
      const candidates=[];
      for(const {row,bounds} of shapes){
        const distanceSquared=centre.reduce((sum,value,axis)=>
          sum+Math.max(0,bounds[axis]-value,value-bounds[axis+3])**2,0);
        if(distanceSquared<.8**2)candidates.push({row,distanceSquared});
      }
      if(kind===1&&modelCapsules?.length){
        // Rank against the receiver itself. A coarse static cache cell can be
        // wider than an entire robot and would select limbs on the far side.
        for(let i=0;i<modelCapsules.length;i+=7){
          const row=modelCapsules.slice(i,i+7);
          const dx=row[3]-row[0],dy=row[4]-row[1],dz=row[5]-row[2];
          const x=position.x-row[0],y=position.y-row[1],z=position.z-row[2];
          const t=Math.max(0,Math.min(1,(dx*x+dy*y+dz*z)/(dx*dx+dy*dy+dz*dz||1)));
          const gap=Math.max(0,Math.hypot(x-dx*t,y-dy*t,z-dz*t)-row[6]);
          candidates.push({row,distanceSquared:gap*gap});
        }
      }
      candidates.sort((a,b)=>a.distanceSquared-b.distanceSquared);
      candidates.slice(0,islandObstacleSlots).forEach(({row},index)=>{
        const offset=(kind*islandObstacleSlots+index)*7;
        values.set(row,offset);
        for(let axis=0;axis<3;axis++){
          values[offset+axis]-=worldOffset[axis];
          if(kind===1)values[offset+axis+3]-=worldOffset[axis];
        }
      });
    });
    return values;
  };
}
