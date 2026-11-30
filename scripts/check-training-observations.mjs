import assert from 'node:assert/strict';
import {Readable} from 'node:stream';
import {decodeObservations} from '../viewer/training-observations.mjs';
import {observationHeader,readObservationReplies} from '../tools/fmi-cuda-batch/observation-replies.mjs';

const metadata={token:'fixture',variables:{x:[1,'Float64',2],armed:[2,'Boolean',1],flags:[3,'Boolean',2]}};
const request={outputs:['x','armed','flags'],lanes:[{},{}]};
const values=[10*Number.MIN_VALUE,-0,1,0,1,Math.PI,1/3,0,1,0];
const payload=Buffer.alloc(values.length*8);
values.forEach((value,index)=>payload.writeDoubleLE(value,index*8));
assert.equal(payload[0],10);
const info={ok:true,token:metadata.token,observationBytes:payload.length,dispatches:2};
const empty={...info,observationBytes:0};
const stream=Buffer.concat([
  Buffer.from(JSON.stringify(info)+'\n'),payload,
  Buffer.from(JSON.stringify(empty)+'\n{"ok":false,"error":"invalid input"}\n')
]);
for(const chunkSize of [1,13,stream.length]){
  const chunks=[];
  for(let offset=0;offset<stream.length;offset+=chunkSize)chunks.push(stream.subarray(offset,offset+chunkSize));
  const replies=[];
  await readObservationReplies(Readable.from(chunks),message=>replies.push(message));
  assert.deepEqual(replies,[{info,bytes:payload},{info:empty,bytes:Buffer.alloc(0)},
    {info:{ok:false,error:'invalid input'},bytes:undefined}]);
}
await assert.rejects(readObservationReplies(Readable.from([stream.subarray(0,stream.length-1)]),()=>{}),
  /Incomplete CUDA observation reply/);
await assert.rejects(readObservationReplies(Readable.from([Buffer.from('{"ok":true,"observationBytes":3}\n')]),()=>{}),
  /Invalid CUDA observation length/);

const view=(header,body)=>Uint8Array.from(Buffer.concat([observationHeader(header),body])).buffer;
const decoded=decodeObservations(view(info,payload),metadata,request);
assert.equal(decoded.dispatches,2);
assert.deepEqual(decoded.lanes.map(row=>({...row})),[
  {x:[values[0],-0],armed:true,flags:[false,true]},
  {x:[Math.PI,1/3],armed:false,flags:[true,false]}
]);
assert.throws(()=>decodeObservations(view(info,payload.subarray(1)),metadata,request),/Incomplete GPU observation buffer/);
assert.throws(()=>decodeObservations(view({...info,token:'other'},payload),metadata,request),/same FMU version/);
assert.deepEqual(decodeObservations(view(empty,Buffer.alloc(0)),metadata,{outputs:[],lanes:[{}]}).lanes.map(row=>({...row})),[{}]);
const protoMetadata={...metadata,variables:{['__proto__']:[4,'Float64',1]}};
const proto=decodeObservations(view({...info,observationBytes:8},payload.subarray(0,8)),protoMetadata,
  {outputs:['__proto__'],lanes:[{}]}).lanes[0];
assert.equal(Object.getPrototypeOf(proto),Object.prototype);
assert.equal(proto.__proto__,values[0]);
console.log('Binary GPU replies preserve scalar, Boolean, array, framing and FMI identity semantics.');
