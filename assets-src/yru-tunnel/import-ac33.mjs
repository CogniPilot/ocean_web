// Import the authors' workbook XML and the eight tessellated FreeCAD parts.
import assert from 'node:assert/strict';
import {readFileSync,readdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';

const [workbook,parts,destination]=process.argv.slice(2);
const xml=name=>readFileSync(join(workbook,'xl',name),'utf8');
const strings=[...xml('sharedStrings.xml').matchAll(/<si>(.*?)<\/si>/gs)].map(m=>
  [...m[1].matchAll(/<t(?: [^>]*)?>(.*?)<\/t>/gs)].map(t=>t[1]).join(''));
const rows={};
for(const m of xml('worksheets/sheet1.xml').matchAll(/<c r="([A-Z]+)(\d+)"([^>]*?)(?<!\/)><v>([^<]+)<\/v><\/c>/g)){
  (rows[m[2]]??={})[m[1]]=m[3].includes('t="s"')?strings[Number(m[4])]:Number(m[4]);
}
assert.equal(rows[2].E,'Cp on the windward side of the sails');
assert.equal(rows[2].V,'Cp on the leeward side of the sails');
const columns=Object.entries(rows[3]).filter(([,v])=>/^G[1-4]M[1-4]$/.test(v));
const cases={};
let sail;
for(const [row,values] of Object.entries(rows)){
  if(Number(row)<4 || !Number.isFinite(values.B))continue;
  if(values.A)sail=values.A;
  for(let c=0;c<16;c++){
    const [windward,key]=columns[c],[leeward,key2]=columns[c+16];
    assert.equal(key,key2);
    const sections=((cases[key]??={})[sail]??={});
    const datum=col=>values[col]==='n.a.'?null:values[col];
    const sample=[values.B,datum(leeward),datum(windward)];
    assert(sample.every(v=>v===null||Number.isFinite(v)));
    (sections[values.C]??=[]).push(sample);
  }
}
for(const c of Object.values(cases))for(const name of ['Genoa','Mainsail'])assert.equal(Object.keys(c[name]).length,4);
writeFileSync(join(destination,'ac33-pressures.json'),JSON.stringify(cases));

const sails={};
const files=readdirSync(parts).filter(f=>f.endsWith('.brp.obj')).sort();
assert.equal(files.length,8);
// In the imported coordinate system +X is aft, +Y is up and -Z is leeward.
// The IGES baseline layer contains the third main and second genoa in file order (M2,G3).
for(const [i,file] of files.entries()){
  const positions=[],indices=[];
  for(const line of readFileSync(join(parts,file),'utf8').trim().split(/\r?\n/)){
    const [kind,...fields]=line.split(/\s+/),v=fields.map(Number);
    if(kind==='v')positions.push(v);
    if(kind==='f')indices.push(...v.map(index=>index-1));
  }
  const name=i<4?'M'+(4-i):'G'+(8-i);
  // Intersect the tessellated CAD skin with horizontal planes. The VLM uses
  // four chordwise cells in each of five spanwise bands.
  const ymin=Math.min(...positions.map(p=>p[1])),ymax=Math.max(...positions.map(p=>p[1]));
  const stations=i<4?[90,583,983,1383,1983,ymax-1]:[1,300,700,1100,1500,ymax-4];
  function section(y,fractions=[0,.25,.5,.75,1]){
    const hits=[];
    for(let t=0;t<indices.length;t+=3)for(let k=0;k<3;k++){
      const a=positions[indices[t+k]],b=positions[indices[t+(k+1)%3]];
      if((a[1]>y)===(b[1]>y))continue;
      const f=(y-a[1])/(b[1]-a[1]);
      hits.push([a[0]+f*(b[0]-a[0]),y,a[2]+f*(b[2]-a[2])]);
    }
    hits.sort((a,b)=>a[0]-b[0]);assert(hits.length>=2 && y>ymin);
    return fractions.map(u=>{
      const x=hits[0][0]+(hits.at(-1)[0]-hits[0][0])*u;
      const hi=hits.findIndex(p=>p[0]>=x);
      if(hi<=0)return hi<0?hits.at(-1):hits[0];
      const a=hits[hi-1],b=hits[hi],f=(x-a[0])/(b[0]-a[0]);
      return [x,y,a[2]+f*(b[2]-a[2])];
    });
  }
  const records=cases.G3M2[i<4?'Mainsail':'Genoa'];
  const taps=Object.entries(records).flatMap(([z,samples])=>section(Number(z),samples.map(p=>p[0])));
  sails[name]={positions:positions.flat(),indices,sections:stations.map(z=>section(z)),taps};
}
writeFileSync(join(destination,'ac33-surfaces.json'),JSON.stringify(sails));
