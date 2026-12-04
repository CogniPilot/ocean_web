// Export the same closed sail faces as STL or as a conforming Gmsh domain.
import assert from 'node:assert/strict';
import {readFileSync,writeFileSync} from 'node:fs';
import {tunnelPoint} from '../../viewer/yru-paper-geometry.mjs';

const output=process.argv[2];
if(!output)throw Error('Pass an output .stl or .geo path');
const trim=process.argv[3]??'G3M2';
assert.match(trim,/^G[1-4]M[1-4]$/);
const source=new URL('../../viewer/assets/yru-tunnel/ac33-surfaces.json',import.meta.url);
const cad=JSON.parse(readFileSync(source,'utf8'));
function triples(values){
  return Array.from({length:values.length/3},(_,i)=>values.slice(3*i,3*i+3));
}
const surfaces=[trim.slice(0,2),trim.slice(2)].map(key=>({
  positions:triples(cad[key].positions).map(point=>tunnelPoint(point)),
  triangles:triples(cad[key].indices),
}));
const shells=surfaces.map(({positions,triangles})=>{
  // The published CAD defines skins. The volume mesh assumes a transverse
  // thickness of 3 mm, within the reported 4 mm bound.
  const n=positions.length,thickness=.003;
  const points=[...positions.map(([x,y,z])=>[x,y-thickness/2,z]),
    ...positions.map(([x,y,z])=>[x,y+thickness/2,z])];
  const allFaces=[];
  const boundary=new Map();
  for(const face of triangles){
    allFaces.push(face,face.toReversed().map(i=>i+n));
    for(let i=0;i<3;i++){
      const a=face[i],b=face[(i+1)%3],key=`${Math.min(a,b)},${Math.max(a,b)}`;
      if(boundary.has(key))boundary.delete(key);else boundary.set(key,[a,b]);
    }
  }
  for(const [a,b] of boundary.values())allFaces.push([b,a,a+n],[b,a+n,b+n]);
  let volume=0;
  for(const [i,j,k] of allFaces){
    const [a,b,c]=[points[i],points[j],points[k]];
    volume+=(a[0]*(b[1]*c[2]-b[2]*c[1])+a[1]*(b[2]*c[0]-b[0]*c[2])+a[2]*(b[0]*c[1]-b[1]*c[0]))/6;
  }
  assert(Math.abs(volume)>1e-6);
  return {points,faces:volume>0?allFaces:allFaces.map(face=>face.toReversed())};
});

function stl(){
  const lines=['solid rigid_sails'];
  for(const {points,faces} of shells)for(const face of faces){
    lines.push('facet normal 0 0 0','outer loop');
    for(const i of face)lines.push('vertex '+points[i].join(' '));
    lines.push('endloop','endfacet');
  }
  return [...lines,'endsolid rigid_sails'];
}

function fittedDomain(){
  const lines=['SetFactory("Built-in");','Mesh.MshFileVersion = 2.2;','Mesh.Algorithm3D = 10;',
    'Mesh.MeshSizeExtendFromBoundary = 0;','Mesh.MeshSizeFromPoints = 0;'];
  let nodes=0,edges=0,faces=0,loops=0;
  function appendShell({points,faces:polygons}){
    const ownEdges=new Map();
    const tags=points.map(point=>{
      lines.push(`Point(${++nodes}) = {${point.join(',')}};`);
      return nodes;
    });
    const surfaceTags=polygons.map(face=>{
      const curves=face.map((vertex,i)=>{
        const a=tags[vertex],b=tags[face[(i+1)%face.length]];
        const key=`${Math.min(a,b)},${Math.max(a,b)}`;
        if(!ownEdges.has(key)){
          ownEdges.set(key,++edges);
          lines.push(`Line(${edges}) = {${Math.min(a,b)},${Math.max(a,b)}};`);
        }
        return Math.sign(b-a)*ownEdges.get(key);
      });
      lines.push(`Curve Loop(${++faces}) = {${curves.join(',')}};`,
        `Plane Surface(${faces}) = {${faces}};`);
      return faces;
    });
    lines.push(`Surface Loop(${++loops}) = {${surfaceTags.join(',')}};`);
    return {loop:loops,surfaceTags};
  }
  const outer=appendShell({
    points:[[-3,-2,0],[5,-2,0],[5,2,0],[-3,2,0],[-3,-2,4],[5,-2,4],[5,2,4],[-3,2,4]],
    faces:[[0,4,7,3],[1,2,6,5],[0,1,5,4],[3,7,6,2],[0,3,2,1],[4,5,6,7]],
  });
  const bodies=shells.map(appendShell),walls=bodies.flatMap(body=>body.surfaceTags);
  lines.push(`Volume(1) = {${[outer.loop,...bodies.map(body=>body.loop)].join(',')}};`);
  for(const [i,name] of ['xmin','xmax','ymin','ymax','zmin','zmax'].entries())
    lines.push(`Physical Surface("${name}",${i+1}) = {${outer.surfaceTags[i]}};`);
  lines.push(`Physical Surface("body",7) = {${walls.join(',')}};`,'Physical Volume("fluid",8) = {1};',
    'Field[1] = Box;','Field[1].VIn = 0.065;','Field[1].VOut = 0.30;',
    'Field[1].XMin = -1.3;','Field[1].XMax = 1.1;',
    'Field[1].YMin = -0.55;','Field[1].YMax = 0.55;',
    'Field[1].ZMin = 0.5;','Field[1].ZMax = 3.1;',
    'Field[1].Thickness = 0.45;','Background Field = 1;');
  return lines;
}
writeFileSync(output,(output.endsWith('.geo')?fittedDomain():stl()).join('\n')+'\n');
