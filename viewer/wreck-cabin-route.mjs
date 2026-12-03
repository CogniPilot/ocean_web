// Survey ENU metres. The camera approaches the aft deck from astern, passes
// the aft cabin door, rises into the wheelhouse and exits over the foredeck.
// Straight legs were checked against the cleaned CFD wall and fitted bed.
export const sternRoute = [
  [-10, .3, 2.5], [-5.6, .4, 2.3], [-4, .4, 1.9], [-3.8, .1, 1.9],
  [-2.4, 0, 1.8], [-1.9, -.2, 2.9], [-1.6, -.2, 3], [-.5, -.2, 3.2],
  [1.2, 0, 3.9], [1.3, 0, 3.9], [2.5, 0, 4.2], [3.4, 0, 4.2], [6.5, 0, 3.4],
];
// Concentrate interior seeds between the stern doorway and wheelhouse exit.
export const cabinPassage = sternRoute.slice(1, -1);
export function nearCabinRoute(x,y,z,route,radius){
  return route.some((b,i)=>{
    if(!i)return false;
    const a=route[i-1],dx=b[0]-a[0],dy=b[1]-a[1],dz=b[2]-a[2];
    const t=Math.max(0,Math.min(1,((x-a[0])*dx+(y-a[1])*dy+(z-a[2])*dz)/(dx*dx+dy*dy+dz*dz)));
    return (x-a[0]-t*dx)**2+(y-a[1]-t*dy)**2+(z-a[2]-t*dz)**2<=radius*radius;
  });
}
