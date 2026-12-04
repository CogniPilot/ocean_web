// Verify the survey exports directly, including the enclosed Piccard route and hatch.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {basename, join} from 'node:path';
import {Box3, Ray, Triangle, Vector3} from '../../../viewer/vendor/three.module.mjs';

const site = process.argv[2];
assert(site, 'Usage: node check-geometry.mjs viewer/assets/red-sea/{satil|yatush}');
const report = JSON.parse(await readFile(join(site,'mesh-report.json')));
const origin = new Vector3(...report.sourceOriginGltfXYZMetres);
const vec = a => new Vector3(...a);

async function geometry(name) {
  const file = await readFile(join(site,name + '.glb'));
  assert.equal(file.toString('ascii',0,4),'glTF');
  const length = file.readUInt32LE(12), doc = JSON.parse(file.toString('utf8',20,20+length));
  const bin = 28+length;
  function accessor(index) {
    const acc = doc.accessors[index], view = doc.bufferViews[acc.bufferView];
    assert.equal(view.buffer,0);
    assert(!acc.sparse && !view.byteStride, 'Expected packed exported geometry');
    const Type = ({5126:Float32Array,5123:Uint16Array,5125:Uint32Array})[acc.componentType];
    const n = ({VEC3:3,SCALAR:1})[acc.type];
    return new Type(file.buffer,file.byteOffset+bin+(view.byteOffset||0)+(acc.byteOffset||0),acc.count*n);
  }
  return doc.meshes[0].primitives.map(p => {
    const indices=accessor(p.indices), positions=accessor(p.attributes.POSITION), normals=p.attributes.NORMAL === undefined ? null : accessor(p.attributes.NORMAL);
    const vertices=Array.from({length:positions.length/3}, (_,i)=> new Vector3().fromArray(positions,3*i));
    const triangles=[];
    for(let i=0;i<indices.length;i+=3) triangles.push(new Triangle(vertices[indices[i]],vertices[indices[i+1]],vertices[indices[i+2]]));
    return {indices, positions, normals, triangles};
  });
}

function checkClosedHull({indices, triangles}) {
  const edges=new Map();
  let volume=0;
  const v=new Vector3();
  for(let i=0;i<indices.length;i++) {
    const a=indices[i], b=indices[i - i%3 + (i%3+1)%3];
    const key=Math.min(a,b)+','+Math.max(a,b), edge=edges.get(key)||[0,0];
    edge[0]++; edge[1]+=Math.sign(a-b); edges.set(key,edge);
  }
  for(const [count,orientation] of edges.values()) assert(count===2 && orientation===0,'Lower hull must close with consistent orientation');
  for(const t of triangles) volume+=t.a.dot(v.crossVectors(t.b,t.c))/6;
  assert(volume>0, 'Expected a positive enclosed hull volume');
  return volume;
}

const temp=new Vector3();
function firstHit(triangles, origin, direction) {
  const ray=new Ray(origin,direction);
  let nearest=Infinity;
  for(const {a,b,c} of triangles) {
    if(ray.intersectTriangle(a,b,c,false,temp)) nearest=Math.min(nearest,temp.distanceTo(origin));
  }
  return nearest;
}

function checkUnderside(triangles, stations) {
  const directions=[[0,1,0],[0.24,1,0.12],[-0.18,1,-0.26]].map(vec);
  for(let i=1;i<stations.length;i++) for(let j=1;j<5;j++) {
    const [x,y,left,right]=stations[i-1].map((v,k)=>v+(stations[i][k]-v)*j/5);
    for(let n=0;n<=20;n++) {
      const z=left+(right-left)*(0.02+0.96*n/20);
      for(const dir of directions) {
        const point=new Vector3(x,y,z).sub(origin).addScaledVector(dir,-20);
        assert(Number.isFinite(firstHit(triangles,point,dir)), 'Gap in reconstructed hull underside');
      }
    }
    for(const [side,sign] of [[left,1],[right,-1]]) {
      const point=new Vector3(x,y+0.012,side-2*sign).sub(origin);
      assert(Number.isFinite(firstHit(triangles, point, new Vector3(0,0,sign))), 'Gap at lower hull flank');
    }
  }
}

function roofLookup(triangles) {
  const bins=new Map(), dir=new Vector3(0,-1,0);
  const key=(x,z)=>x+','+z;
  for(const {a,b,c} of triangles) {
    for(let x=Math.floor(Math.min(a.x,b.x,c.x));x<=Math.floor(Math.max(a.x,b.x,c.x));x++) {
      for(let z=Math.floor(Math.min(a.z,b.z,c.z));z<=Math.floor(Math.max(a.z,b.z,c.z));z++) {
        const index=key(x,z);
        if(!bins.has(index)) bins.set(index,[]);
        bins.get(index).push({a,b,c});
      }
    }
  }
  return (x,z)=>8-firstHit(bins.get(key(Math.floor(x),Math.floor(z)))||[],new Vector3(x,8,z),dir);
}

function checkRoof(dive,far) {
  for(const member of ['positions','indices','normals']) assert.deepEqual(dive[1][member],far[1][member], 'Lower-hull geometry must match at both detail levels');
  const ref=roofLookup(dive[0].triangles), lod=roofLookup(far[0].triangles);
  const errors=[];
  let wheelLoss=0,aftLoss=0,closedHatch=0;
  for(let i=-172;i<=172;i++) for(let j=-46;j<=46;j++) {
    const x=i/20,z=j/20;
    const wheel=x>=0.58 && x<=2.1 && Math.abs(z)<=1.4;
    const aft=x>=-5.48 && x<=-2.65 && Math.abs(z)<=1.23;
    const hatch=x>=4.6 && x<=5.16 && Math.abs(z)<=0.34;
    if(!wheel && !aft && !hatch) continue;
    const h=ref(x,z), v=lod(x,z), err=Math.abs(h-v);
    if(wheel && Number.isFinite(h) && err>0.2) wheelLoss++;
    if(aft && h>2.9) {
      if(err>0.2) aftLoss++;
      if(Number.isFinite(err)) errors.push(err);
    }
    if(hatch && !Number.isFinite(h) && Number.isFinite(v)) closedHatch++;
  }
  errors.sort((a,b)=>a-b);
  assert(wheelLoss===0 && aftLoss<=3 && errors[Math.floor(0.95*errors.length)]<0.04 && closedHatch===0,
    'Distant roof or bow hatch regressed');
}

async function piccardExtents() {
  const table=await readFile(new URL('../../../Wreck/PiccardSolids.mo',import.meta.url),'utf8');
  const numbers=s=>s.split(',').map(Number);
  const dome=numbers(table.match(/dome\[4\]=\{([^}]+)\}/)[1]);
  const hull=table.match(/primitives\[count,7\]=\[([^\]]+)\]/)[1].split(';').map(numbers);
  hull.push([...dome.slice(0,3),dome[3],dome[3],dome[3]]);
  return vec([1,2,0].map(i=>(Math.max(...hull.map(r=>r[i]+r[i+3]))-Math.min(...hull.map(r=>r[i]-r[i+3])))/2));
}
function checkPassage(mesh, extent) {
  const path=[[0.151575,2.300160,3.537716],[0.151575,2.300160,0.537716],[0.151575,1.820160,0.537716],
    [0.151575,1.820160,0.417716],[0.151575,1.460160,0.417716],[0.991575,1.460160,0.417716],
    [0.991575,1.460160,0.177716]].map(a=>vec(a).sub(origin));
  const triangles=mesh.flatMap(p=>p.triangles);
  const half=extent.clone().addScalar(0.03);
  for(let i=1;i<path.length;i++) {
    const box=new Box3().setFromPoints([path[i-1],path[i]]).expandByVector(half);
    for(const tri of triangles) assert(!box.intersectsTriangle(tri),'Piccard swept envelope plus 3 cm margin intersects hull');
  }
  const directions=[[0,1,0],[0,-1,0],[0,0,1],[0,0,-1]];
  for(const [i,d] of directions.entries()) assert(firstHit(triangles,path.at(-1),vec(d))<=[2.65,2,3.85,3.85][i],'Missing cabin roof, floor or wall');
}

const dive=await geometry('dive'), far=await geometry('far'), collision=await geometry('collision');
const profile = process.argv[3] || new URL('./'+basename(site)+'-profile.json', import.meta.url);
const {stations} = JSON.parse(await readFile(profile));
for(const [name,mesh] of Object.entries({dive,far,collision})) {
  console.log(name,checkClosedHull(mesh[1]).toFixed(4),'m³ lower hull');
  checkUnderside(mesh[1].triangles,stations);
}
assert(report.uvCheck.maxUvDeviation<=1e-5,'Original texture interpolation check failed');
if(report.piccardCabinRoute || /(?:^|[\\/])yatush[\\/]?$/.test(site)) {
  const half=await piccardExtents();
  checkPassage(dive,half);
  checkPassage(collision,half);
  checkRoof(dive,far);
  console.log('Verified Piccard passage, photographed cabin, distant roofs and bow hatch');
}
