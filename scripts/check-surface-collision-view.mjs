import * as T from '../viewer/vendor/three.module.mjs';
import {readIslandAsset} from './read-island-asset.mjs';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createRequire} from 'node:module';
import {runInNewContext} from 'node:vm';
import {surfaceCollisionShapes} from '../viewer/surface-collision-view.mjs';
import {collisionOverlay,drawVesselContacts,hullWires,compoundHullWires} from '../viewer/collision-view.mjs';
import {loadInstance} from '../viewer/fmi3/instance.mjs';

const require=createRequire(import.meta.url);
const read=path=>readFile(new URL('../'+path,import.meta.url),'utf8');
const [visuals,shore]=await Promise.all([
  read('viewer/visuals.js'),read('viewer/board/Shore.mo')
]);
function table(source,name){
  const match=source.match(new RegExp('constant Real '+name+'\\[\\d+,\\d+\\]=\\[([^\\]]+)\\]'));
  return match[1].split(';').map(row=>row.split(',').map(Number));
}
const rocks=table(shore,'rocks');
const scene=new T.Scene(),scope={T,scene,shoreAsset:await readIslandAsset(),harborBed:require('../viewer/bathymetry.js'),islandTextures:()=>({}),islandPalms:()=>()=>{},islandScrub:()=>{}};
runInNewContext(visuals+'\nbatchScenery=()=>{}; land=coast(T,scene,shoreAsset,true);',scope);
const island=scope.land,committee=new T.Group(),marks=Array.from({length:3},()=>new T.Group());
const hobie=new T.Group(),motor=new T.Group(),drone=new T.Group();
for(const [i,group] of [committee,...marks,hobie,motor,drone].entries()){
  group.position.set(i,-i/2,.8*i);
  group.rotation.set(.2,-.27,.18*i,'ZYX');
}
function near(actual,expected,tolerance=1e-6){
  assert.equal(actual.length,expected.length);
  for(let i=0;i<actual.length;i++)assert(Math.abs(actual[i]-expected[i])<tolerance,actual[i]+' vs '+expected[i]);
}
const shapes=surfaceCollisionShapes(T,island,committee,marks);
const boxes=[],spheres=[],points=[],wires=[];
const painter={
  box:(...args)=>boxes.push(args),sphere:(...args)=>spheres.push(args),
  points:(...args)=>points.push(args),lines:(...args)=>wires.push(args),staticLines:(...args)=>wires.push(args)
};
const cruiserMesh=hullWires([0,0,0,1,0,0,0,1,0,0,0,1],[1,2,3,1,3,4,1,4,2,2,4,3]);
const fmiRead=async url=>new Response(await readFile(url));
const [race,aircraft]=await Promise.all([loadInstance('Regatta',{},fmiRead),loadInstance('Rdd2Survey',{},fmiRead)]);
const [hull,faces,fittings,fittingFaces]=race.getMany(['committeeContactVertices','committeeContactFaces',
  'committeeFittingVertices','fittingContactFaces']);
const committeeMesh=[...hullWires(hull,faces),...compoundHullWires(fittings,fittingFaces)];
const droneMesh=compoundHullWires(...aircraft.getMany(['droneContactParts','droneContactFaces']));
shapes.draw(painter,hobie,{cat:true},motor,drone,cruiserMesh,committeeMesh,droneMesh);
assert.deepEqual(boxes[0].slice(0,3),[hobie,[-.425,0,.40],[.975,.97,.014]]);
assert.equal(boxes.length,1);
assert.equal(spheres.length,0);
assert.deepEqual(wires.at(-2).slice(0,2),[committee,committeeMesh]);
assert.deepEqual(wires.at(-1).slice(0,2),[drone,droneMesh]);
assert.equal(committeeMesh.length,(120+306)*6);
assert.equal(droneMesh.length,9*18*6);
assert.equal(points.length,0,'The fitted hulls use mesh wires instead of legacy probes');

const [sandFrame,sand]=wires.shift();
assert.equal(sandFrame,island);
assert.equal(sand.length,6*(74*63+75*62));
// Verify both grid directions in the first terrain cell.
const dx=58/74,dy=46/62,terrain=island.userData.chartTerrain.height;
near(sand.slice(0,12),[-29,-23,terrain(-29,-23),-29+dx,-23,terrain(-29+dx,-23),
  -29,-23,terrain(-29,-23),-29,-23+dy,terrain(-29,-23+dy)],3e-6);
assert.equal(wires.length,51);
for(let i=0;i<rocks.length;i++){
  const [frame]=wires[i],matrix=frame.matrixWorld;
  const columns=new T.Matrix3().setFromMatrix4(matrix).invert().transpose().elements;
  // The rock asset uses local Y-up axes and Shore stores the Z-up frame.
  const shoreNormals=[...columns.slice(0,3),...columns.slice(6,9).map(value=>-value),...columns.slice(3,6)];
  near(new T.Vector3().setFromMatrixPosition(matrix).toArray(),rocks[i].slice(0,3),3e-6);
  near(shoreNormals,rocks[i].slice(4),3e-6);
}
for(const [i,[frame,local]] of wires.slice(46,49).entries()){
  assert.equal(frame,marks[i]);
  assert.equal(local.length,36);
  for(let n=0;n<local.length;n+=3){
    const [x,y,z]=local.slice(n,n+3),lateral=1.34/(2*1.75)*(z-1.65);
    const outside=Math.max(y+lateral,Math.sqrt(3)/2*x-.5*y+lateral,-Math.sqrt(3)/2*x-.5*y+lateral,-z-.10);
    assert(Math.abs(outside)<1e-9);
  }
}
const sloop=new T.Group();
shapes.draw(painter,sloop,{cat:false},null,null);
assert.deepEqual(boxes.at(-1).slice(0,3),[sloop,[-.27,0,.154],[.37,.20,.0045]]);
assert.equal(points.at(-1)[1].length,39*3);
drawVesselContacts(T,painter,motor,2,null,null,null,null,null,cruiserMesh);
assert.deepEqual(wires.at(-1).slice(0,2),[motor,cruiserMesh]);
assert.equal(cruiserMesh.length,6*6);
const overlay=collisionOverlay(T);
function capsuleVertices(radius){
  overlay.begin();
  overlay.rigCapsules(null,[0,0,0,0,0,2,radius]);
  let count;
  overlay.render({autoClear:true,render(scene){
    const {geometry}=scene.children[1];
    count=geometry.drawRange.count;
    assert.deepEqual(geometry.attributes.position.updateRanges,[{start:0,count:3*count}]);
  }},null);
  return count;
}
assert(capsuleVertices(.006)<capsuleVertices(.065),'Thin wire outlines need fewer vertices');
console.log('Verified buoy proxies, landing shapes, rock frames, terrain grid and collision overlay uploads.');
