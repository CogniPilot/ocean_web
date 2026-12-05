// Dimensions in metres. Both the rendered cloth and the contact sampler use
// these same triangles, including the diagonal chosen by THREE.PlaneGeometry.
export const towelWidth=1.38,towelLength=.64,towelColumns=44,towelRows=24,towelYaw=.037;
const heights=new Float64Array((towelColumns+1)*(towelRows+1));
const index=(i,j)=>j*(towelColumns+1)+i;
for(let j=0;j<=towelRows;j++)for(let i=0;i<=towelColumns;i++){
  const u=(i/towelColumns-.5)*towelWidth,v=(.5-j/towelRows)*towelLength;
  const edge=Math.min(1,i,towelColumns-i,j,towelRows-j);
  const fold=u+.07+.37*v+.055*Math.sin(9*v);
  const ripple=.0038*Math.exp(-((fold/.082)**2))+.0016*Math.exp(-(((u-.27-.28*v)/.1)**2));
  heights[index(i,j)]=.0006+edge*(.0015+ripple+.00032*Math.sin(28*u+6*v)**2);
}
export function towelVertexHeight(i){return heights[i];}
export function towelOrigin(site){return {x:site.x-.45,y:site.y+.23};}
const c=Math.cos(towelYaw),s=Math.sin(towelYaw);
export function towelRise(origin,x,y){
  const dx=x-origin.x,dy=y-origin.y;
  if(Math.abs(dx)>.72||Math.abs(dy)>.35)return 0;
  const u=((c*dx+s*dy)/towelWidth+.5)*towelColumns,v=(.5-(-s*dx+c*dy)/towelLength)*towelRows;
  if(u<0||u>towelColumns||v<0||v>towelRows)return 0;
  const i=Math.min(Math.floor(u),towelColumns-1),j=Math.min(Math.floor(v),towelRows-1);
  const a=u-i,b=v-j,k=index(i,j),stride=towelColumns+1;
  if(a+b<=1)return (1-a-b)*heights[k]+a*heights[k+1]+b*heights[k+stride];
  return (a+b-1)*heights[k+stride+1]+(1-a)*heights[k+stride]+(1-b)*heights[k+1];
}
