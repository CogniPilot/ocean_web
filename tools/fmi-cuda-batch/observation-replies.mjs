import {observationOffset} from '../../viewer/training-observations.mjs';

export async function readObservationReplies(stream,receive){
  let fragments=[],info,bytes,received=0;
  function finish(){
    receive({info,bytes});
    info=bytes=undefined;
    received=0;
  }
  for await(const chunk of stream){
    let remaining=chunk;
    while(remaining.length){
      if(!info){
        const newline=remaining.indexOf(10);
        if(newline<0){fragments.push(remaining);break;}
        fragments.push(remaining.subarray(0,newline));
        info=JSON.parse(Buffer.concat(fragments).toString('utf8'));
        fragments=[];
        remaining=remaining.subarray(newline+1);
        if(info.ok!==true){finish();continue;}
        const size=info.observationBytes;
        if(!Number.isSafeInteger(size)||size<0||size%8)throw Error('Invalid CUDA observation length');
        bytes=Buffer.allocUnsafe(size);
        if(!size)finish();
      }else{
        const take=Math.min(remaining.length,bytes.length-received);
        remaining.copy(bytes,received,0,take);
        remaining=remaining.subarray(take);
        received+=take;
        if(received===bytes.length)finish();
      }
    }
  }
  if(info||fragments.length)throw Error('Incomplete CUDA observation reply');
}

export function observationHeader(info){
  const text=Buffer.from(JSON.stringify(info));
  const header=Buffer.alloc(observationOffset(text.length));
  header.writeUInt32LE(text.length);
  text.copy(header,4);
  return header;
}
