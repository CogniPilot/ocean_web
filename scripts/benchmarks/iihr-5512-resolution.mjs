// Reproduce the straight-tow spectral refinement independently of the FMU.
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';

function inverseFFT(real, imag, n, start, stride, cos, sin) {
  for (let i=1, j=0; i<n; i++) {
    let bit=n>>1;
    while (j & bit) { j^=bit; bit>>=1; }
    j^=bit;
    if (i>=j) continue;
    const a=start+i*stride, b=start+j*stride;
    const re=real[a], im=imag[a];
    real[a]=real[b]; imag[a]=imag[b]; real[b]=re; imag[b]=im;
  }
  for (let width=2; width<=n; width*=2) {
    const half=width/2;
    for (let block=0; block<n; block+=width) {
      for (let j=0; j<half; j++) {
        const a=start+(block+j)*stride, b=a+half*stride, k=j*(n/width);
        const re=real[b]*cos[k]-imag[b]*sin[k], im=real[b]*sin[k]+imag[b]*cos[k];
        real[b]=real[a]-re; imag[b]=imag[a]-im; real[a]+=re; imag[a]+=im;
      }
    }
  }
}

function straightTow({stations,beamHalf,volume}, probes, cells, dt) {
  const period=64, spacing=period/cells, size=cells*cells;
  const plane=()=>new Float64Array(size);
  const qRe=plane(), qIm=plane(), sourceRe=plane(), sourceIm=plane();
  const propRe=plane(), propIm=plane(), transportRe=plane(), transportIm=plane();
  const forcingRe=plane(), forcingIm=plane(), fieldRe=plane(), fieldIm=plane();
  const line=fn=>Float64Array.from({length:cells},(_,j)=>fn(j));
  const kAxis=line(j=>(j<cells/2?j:j-cells)*2*Math.PI/period);
  const cos=line(j=>Math.cos(j*2*Math.PI/cells)), sin=line(j=>Math.sin(j*2*Math.PI/cells));
  for (let y=0; y<cells; y++) {
    for (let x=0; x<cells; x++) {
      if ((x===0 && y===0) || x===cells/2 || y===cells/2) continue;
      const j=y*cells+x, kx=kAxis[x], ky=kAxis[y], k=Math.hypot(kx,ky);
      for (let s=0; s<stations.length-1; s++) {
        const length=stations[s+1]-stations[s], width=beamHalf[s]+beamHalf[s+1];
        const draft=volume[s]/(length*width), shape=((kx*length)**2+(ky*width)**2)/24;
        const amplitude=volume[s]/spacing**2*Math.exp(-0.5*k*draft-shape);
        const phase=-kx*(stations[s]+stations[s+1])/2;
        sourceRe[j]+=amplitude*Math.cos(phase); sourceIm[j]+=amplitude*Math.sin(phase);
      }
      const decay=Math.exp(-dt*.04*(1+.08*k*k));
      const phase=-dt*Math.sqrt(9.80665*k*Math.tanh(3*k));
      propRe[j]=decay*Math.cos(phase); propIm[j]=decay*Math.sin(phase);
    }
  }
  const totals=new Float64Array(probes.length);
  const wrap=j=>((j%cells)+cells)%cells;
  let distance=0, count=0, lastDelta;
  for (let i=1; i<=Math.round(45/dt); i++) {
    const time=i*dt, delta=.28*Math.sqrt(9.80665*3.048)*Math.min(1,time/2)*dt;
    distance+=delta;
    if (delta!==lastDelta) {
      for (let x=0; x<cells; x++) {
        const re=Math.cos(kAxis[x]*delta), im=Math.sin(kAxis[x]*delta);
        for (let j=x; j<size; j+=cells) {
          transportRe[j]=propRe[j]*re-propIm[j]*im;
          transportIm[j]=propRe[j]*im+propIm[j]*re;
          forcingRe[j]=sourceRe[j]*(1-re)+sourceIm[j]*im;
          forcingIm[j]=sourceIm[j]*(1-re)-sourceRe[j]*im;
        }
      }
      lastDelta=delta;
    }
    for (let j=0; j<size; j++) {
      const re=qRe[j], im=qIm[j];
      qRe[j]=re*transportRe[j]-im*transportIm[j]+forcingRe[j];
      qIm[j]=im*transportRe[j]+re*transportIm[j]+forcingIm[j];
    }
    if (time<=35) continue;
    for (let x=0; x<cells; x++) {
      const re=Math.cos(-kAxis[x]*distance), im=Math.sin(-kAxis[x]*distance);
      for (let j=x; j<size; j+=cells) {
        fieldRe[j]=qRe[j]*re-qIm[j]*im;
        fieldIm[j]=qRe[j]*im+qIm[j]*re;
      }
    }
    for (let y=0; y<cells; y++) inverseFFT(fieldRe,fieldIm,cells,y*cells,1,cos,sin);
    for (let x=0; x<cells; x++) inverseFFT(fieldRe,fieldIm,cells,x,cells,cos,sin);
    for (const [p,[px,py]] of probes.entries()) {
      const gx=(px+distance)/spacing, gy=py/spacing, x=Math.floor(gx), y=Math.floor(gy);
      const a=gx-x,b=gy-y;
      const at=(dx,dy)=>fieldRe[wrap(y+dy)*cells+wrap(x+dx)]/size;
      totals[p]+=(1-b)*((1-a)*at(0,0)+a*at(1,0))+b*((1-a)*at(0,1)+a*at(1,1));
    }
    count++;
  }
  return totals.map(v=>v/count);
}

const dir=process.argv[2];
assert(dir,'Usage: node iihr-5512-resolution.mjs COMBINED_FIELD_DIRECTORY');
const read=name=>readFileSync(join(dir,name),'utf8');
const geometry=JSON.parse(read('geometry.json')), probes=JSON.parse(read('profile-probes.json'));
const [header,...lines]=read('profile-comparison.csv').trim().split(/\r?\n/);
const columns=header.split(',');
const rows=lines.map(line=>Object.fromEntries(line.split(',').map((v,j)=>[columns[j],Number(v)]))).filter(row=>row.period_m===64);
assert(rows.length && rows.length===probes.length,'Expected one 64 m simulation per probe');
assert(rows.every(row=>row.dt_s===rows[0].dt_s && row.dt_s>0 && Number.isFinite(row.near_field_m)));
const measured=rows.map(row=>row.measurement_m), crest=measured.indexOf(Math.max(...measured));
console.log('grid_cells,spacing_m,at_measured_crest_mm,peak_mm,peak_x_over_L,profile_rmse_mm');
for (const cells of [64,128,256,512]) {
  const far=straightTow(geometry,probes,cells,rows[0].dt_s);
  if (cells===64) rows.forEach((r,i)=>assert(Math.abs(r.prediction_m-far[i])<=1e-10,'Native FMU mismatch at probe '+i));
  const combined=far.map((v,i)=>1000*(v+rows[i].near_field_m)), peak=combined.indexOf(Math.max(...combined));
  const rmse=Math.sqrt(combined.reduce((sum,v,i)=>sum+(v-1000*measured[i])**2,0)/rows.length);
  console.log([cells,64/cells,combined[crest].toFixed(2),combined[peak].toFixed(2),rows[peak].x_from_bow_over_length.toFixed(5),rmse.toFixed(2)].join(','));
}
