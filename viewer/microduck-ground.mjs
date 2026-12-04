export function boardwalkSurfaceFromLayout(layout,roof){
  const {deckHeight,halfWidth,helipadSpurBounds}=layout,points=JSON.parse(layout.centerline);
  const segments=points.map(([x,y,z=deckHeight],i)=>{
    const [nx,ny,nz=deckHeight]=points[(i+1)%points.length],dx=nx-x,dy=ny-y;
    return {x,y,z,dx,dy,dz:nz-z,lengthSquared:dx*dx+dy*dy,
      xMin:Math.min(x,nx)-halfWidth,xMax:Math.max(x,nx)+halfWidth,
      yMin:Math.min(y,ny)-halfWidth,yMax:Math.max(y,ny)+halfWidth};
  });
  const normals=layout.deckNormals?JSON.parse(layout.deckNormals):segments.map(({dx,dy,lengthSquared})=>{
    const length=Math.sqrt(lengthSquared);return [dy/length,-dx/length];
  });
  const sections=points.map(([x,y,z=deckHeight],i)=>{
    const [nx,ny]=normals[i];
    return [-1,1].map(side=>[x+side*halfWidth*nx,y+side*halfWidth*ny,z]);
  });
  const wire=[];
  sections.forEach(([left,right],i)=>{
    const [nextLeft,nextRight]=sections[(i+1)%sections.length];
    wire.push(...left,...right,...left,...nextLeft,...right,...nextRight);
  });
  function rectangle(west,east,south,north,z){
    wire.push(west,south,z,east,south,z,east,south,z,east,north,z,east,north,z,west,north,z,west,north,z,west,south,z);
  }
  if(helipadSpurBounds)rectangle(...helipadSpurBounds,deckHeight);
  if(roof)rectangle(roof.x-roof.width/2,roof.x+roof.width/2,roof.y-roof.length/2,roof.y+roof.length/2,roof.height);
  function heightAt(x,y){
    if(roof&&Math.abs(x-roof.x)<=roof.width/2&&Math.abs(y-roof.y)<=roof.length/2)return roof.height;
    if(helipadSpurBounds){
      const [west,east,south,north]=helipadSpurBounds;
      if(x>=west&&x<=east&&y>=south&&y<=north)return deckHeight;
    }
    let nearest=halfWidth*halfWidth,height=null;
    for(const segment of segments){
      if(x<segment.xMin||x>segment.xMax||y<segment.yMin||y>segment.yMax)continue;
      const {x:sx,y:sy,z,dx,dy,dz,lengthSquared}=segment,rx=x-sx,ry=y-sy;
      const u=Math.min(1,Math.max(0,(rx*dx+ry*dy)/lengthSquared)),ex=rx-u*dx,ey=ry-u*dy;
      const d=ex*ex+ey*ey;
      if(d<=nearest){nearest=d;height=z+u*dz;}
    }
    return height;
  }
  return {deckHeight,heightAt,centerline:points,wire,contains:(x,y)=>heightAt(x,y)!==null};
}

export function microduckSurface(walk,ground,site,start,top,localX,localY,localZ){
  const x=site.x+localX-start[0],y=site.y+localY-start[1];
  const support=walk.heightAt(x,y);
  const elevated=support!==null&&top+localZ>=support-.055;
  const worldHeight=elevated?support:ground(x,y);
  return {x,y,height:worldHeight-top,worldHeight,wood:elevated};
}

export function microduckTipped(up,aboveGround,walking){
  return up<.5||aboveGround<.035&&walking;
}

// The upstream sphere calibration only applies to plants with spherical ground contacts.
export function groundParameters(parameters,fittedGround){
  if(!fittedGround)return parameters;
  return Object.fromEntries(Object.entries(parameters).filter(([name])=>
    !/^plant\.\w+Contact\.(k|d|mu|v_eps)$/.test(name)));
}
