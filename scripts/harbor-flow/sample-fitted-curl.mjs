// Offline FMI import. The least-squares velocity gradient is evaluated in Modelica.
import {readFileSync} from 'node:fs';
import {WASI} from 'node:wasi';
export async function evaluateCellCurl({count,offset,incident,owner,other,centres,V,wasmPath,xmlPath,components=false}){
  const wasi=new WASI({version:'preview1'});
  const {instance}=await WebAssembly.instantiate(readFileSync(wasmPath),wasi.getImportObject());
  wasi.initialize(instance);
  const f=instance.exports,xml=readFileSync(xmlPath,'utf8');
  const id=f.malloc(8),out=f.malloc(24),ok=f.malloc(1),buffer=f.malloc(25*6*8);
  const refs=new Uint32Array(f.memory.buffer,id,2);
  function vr(name){return Number(xml.match(new RegExp('name="'+name+'" valueReference="(\\d+)"'))[1]);}
  const ids=['positions','velocities','curl','valid'].map(vr);
  function string(s){const p=f.malloc(s.length+1);new Uint8Array(f.memory.buffer,p,s.length+1).set(new TextEncoder().encode(s+'\0'));return p;}
  const model=f.fmi3InstantiateCoSimulation(string('curl'),string(xml.match(/instantiationToken="([^"]+)"/)[1]),0,0,0,0,0,0,0,0,0,0);
  if(!model||f.fmi3EnterInitializationMode(model,0,0,0,0,0)||f.fmi3ExitInitializationMode(model))throw Error('FMI initialization failed');
  const state=new Float64Array(f.memory.buffer,buffer,150),values=new Float64Array(f.memory.buffer,out,3);
  function evaluate(){
    refs.set(ids.slice(0,2));
    if(f.fmi3SetFloat64(model,id,2,buffer,150))throw Error('FMI rejected the stencil');
    refs[0]=ids[2];if(f.fmi3GetFloat64(model,id,1,out,3))throw Error('FMI curl evaluation failed');
    refs[0]=ids[3];if(f.fmi3GetBoolean(model,id,1,ok,1))throw Error('FMI quality read failed');
    return Boolean(new Uint8Array(f.memory.buffer,ok,1)[0]);
  }
  // Solid-body rotation u=(-y,x,0) has exact curl (0,0,2).
  for(let d=0;d<3;d++)state[3*(d+1)+d]=1;
  state[75+4]=1;state[75+6]=-1;
  if(!evaluate()||Math.hypot(values[0],values[1],values[2]-2)>1e-10)throw Error('Rigid rotation check failed: '+values);
  state.fill(0);if(evaluate())throw Error('Singular stencil accepted');
  const samples=new Float32Array(components?3*count:count);let valid=0;
  for(let c=0;c<count;c++){
    let row=0;
    function insert(n){
      for(let d=0;d<3;d++){state[3*row+d]=centres[3*n+d];state[75+3*row+d]=V[3*n+d];}
      row++;
    }
    insert(c);
    for(let j=offset[c];j<offset[c+1];j++){
      const face=incident[j],n=owner[face]===c?other[face]:owner[face];
      if(n>=0){if(row===25)throw Error('Stencil exceeds compiled extent in cell '+c);insert(n);}
    }
    while(row<25)insert(c);
    if(evaluate()){
      if(!values.every(Number.isFinite))throw Error('Invalid curl in cell '+c);
      if(components)samples.set(values,3*c);else samples[c]=Math.hypot(...values);
      valid++;
    }else if(components)samples.fill(NaN,3*c,3*c+3);else samples[c]=NaN;
  }
  f.fmi3FreeInstance(model);console.log(valid+' full-rank stencils of '+count);
  return samples;
}
