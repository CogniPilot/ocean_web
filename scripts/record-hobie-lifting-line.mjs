// Evaluate the shared Modelica lifting-line solver on fixed Hobie replay frames.
// node scripts/record-hobie-lifting-line.mjs RUMOCA MODELICA_MODELS MSL
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtempSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';

const [compiler,library,msl]=process.argv.slice(2);
assert(compiler&&library&&msl,'Pass the compiler, the Rumoca modelica directory, and the MSL source root');
const directory=mkdtempSync(join(tmpdir(),'hobie-lifting-line-'));
const replay=new URL('../viewer/assets/yru-tunnel/hobie-flow.json',import.meta.url);
const {cases}=JSON.parse(readFileSync(replay,'utf8'));
const format=value=>Array.isArray(value)?`{${value.map(format).join(',')}}`:String(value);
const equations=[],entries=Object.entries(cases);
const captured=[];
for(const [index,[name,methods]] of entries.entries()){
  const {sails,air,incident}=methods.legacy[0];
  const sections=[],velocities=[],sectionSail=[];
  for(const [sail,vertices] of sails.entries()){
    const point=index=>vertices.slice(3*index,3*index+3);
    for(let row=0;row<vertices.length/12-1;row++){
      const i=4*row;
      sections.push([point(i),point(i+3),point(i+7),point(i+4)]);
      velocities.push(incident[sail]);sectionSail.push(sail);
    }
  }
  assert.equal(sections.length,14);
  const suffix=index+1;
  equations.push(`  (force${suffix},gamma${suffix})=Robotics.Marine.Sailing.SailLiftingLine.solve(
    ${format(sections)},${format(velocities)},${format(air)},fill(2*Modelica.Constants.pi,14),fill(0.0,14));`);
  captured.push({name,sails,air,sections,sectionSail,suffix});
}
const model=join(directory,'HobieLiftingLine.mo'),csv=join(directory,'result.csv');
const fields=captured.map(({suffix})=>`  output Real force${suffix}[14,3],gamma${suffix}[14];`);
writeFileSync(model,`model HobieLiftingLine\n${fields.join('\n')}\nequation\n${equations.join('\n')}\nend HobieLiftingLine;\n`);
execFileSync(resolve(compiler),['sim',model,'--source-root',resolve(library),
  '--source-root',resolve(msl),'--t-end','0.01','--dt','0.01','-o',csv],{stdio:'inherit'});
const [header,row]=readFileSync(csv,'utf8').trim().split('\n');
const names=header.match(/"[^"]+"|[^,]+/g).map(value=>value.replaceAll('"',''));
const results=new Map(names.map((name,index)=>[name,Number(row.split(',')[index])]));
const output={};
for(const {name,sails,air,sections,sectionSail,suffix} of captured){
  const drive=[0,0],side=[0,0],circulation=[];
  for(const [i,sail] of sectionSail.entries()){
    const gamma=results.get(`gamma${suffix}[${i+1}]`);
    const x=results.get(`force${suffix}[${i+1},1]`),y=results.get(`force${suffix}[${i+1},2]`);
    assert([gamma,x,y].every(Number.isFinite));
    circulation.push(gamma);drive[sail]+=x;side[sail]+=y;
  }
  assert(circulation.some(value=>Math.abs(value)>.01));
  output[name]=[{sails,air,sections,circulation,drive,side,method:3}];
}
writeFileSync(new URL('../viewer/assets/yru-tunnel/hobie-lifting-line.json',import.meta.url),JSON.stringify(output));
console.log(directory);
