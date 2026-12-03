// The Piccard clearance report uses glTF coordinates. CFD and the inspection
// camera share survey ENU. Keep the route piecewise linear at checked corners.
export function cabinRoute(report){
  return report.piccardCabinRoute.routeGltfXYZM.map(([x,y,z])=>[x,-z,y]);
}
export function nearCabinRoute(x,y,z,route,radius){
  return route.some((b,i)=>{
    if(!i)return false;
    const a=route[i-1],dx=b[0]-a[0],dy=b[1]-a[1],dz=b[2]-a[2];
    const t=Math.max(0,Math.min(1,((x-a[0])*dx+(y-a[1])*dy+(z-a[2])*dz)/(dx*dx+dy*dy+dz*dz)));
    return (x-a[0]-t*dx)**2+(y-a[1]-t*dy)**2+(z-a[2]-t*dz)**2<=radius*radius;
  });
}
