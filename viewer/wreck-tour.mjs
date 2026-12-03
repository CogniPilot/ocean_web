import T from './vendor/three-browser.mjs';

// Follow the collision-checked straight segments exactly. Smooth only the
// viewing direction so the camera never cuts a corner through a bulkhead.
export function cabinTour(route){
  const points=route.map(p=>new T.Vector3(...p)),travel=[0];
  for(let i=1;i<points.length;i++)travel.push(travel[i-1]+points[i].distanceTo(points[i-1]));
  const length=travel.at(-1),aim=new T.Vector3(),heading=new T.Vector3();
  function sample(s,out){
    let i=1;while(i<points.length-1&&s>travel[i])i++;
    return out.lerpVectors(points[i-1],points[i],T.MathUtils.clamp((s-travel[i-1])/(travel[i]-travel[i-1]),0,1));
  }
  return {length,pose(camera,s){
    sample(s,camera.position);
    const start=sample(Math.max(0,s-.12),heading);
    sample(Math.min(length,s+.25),aim).sub(start).normalize();
    // Keep a level horizon while looking along steep descent legs.
    if(Math.hypot(aim.x,aim.y)<.08)aim.y+=.08;
    camera.lookAt(aim.add(camera.position));
  }};
}
