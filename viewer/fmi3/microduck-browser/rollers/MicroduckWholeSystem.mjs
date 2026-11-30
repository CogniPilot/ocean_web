// Temporary browser adapter for the benchmark's WASI reactor.
export default async function create({instantiateWasm}) {
  let core;
  const imports={wasi_snapshot_preview1:{
    fd_close:()=>8,
    fd_seek:()=>70,
    fd_write(fd,iov,count,size){
      if(fd!==1&&fd!==2)return 8;
      const memory=core.memory.buffer;
      const pointers=new DataView(memory);
      const decoder=new TextDecoder();
      let message='',length=0;
      for(let i=0;i<count;i++){
        const offset=pointers.getUint32(iov+i*8,true);
        const width=pointers.getUint32(iov+i*8+4,true);
        message+=decoder.decode(new Uint8Array(memory,offset,width),{stream:true});
        length+=width;
      }
      message+=decoder.decode();
      (fd===2?console.error:console.log)(message);
      pointers.setUint32(size,length,true);
      return 0;
    },
  }};
  instantiateWasm(imports,instance=>{core=instance.exports;});
  core._initialize();
  const runtime={
    get HEAPF64(){return new Float64Array(core.memory.buffer);},
    get HEAPU32(){return new Uint32Array(core.memory.buffer);},
    ccall(name,returnType,types,values){
      if(name!=='create_instance')throw Error('Unexpected call '+name);
      const token=new TextEncoder().encode(values[0]+'\0');
      new Uint8Array(core.memory.buffer,core.buffer(),token.length).set(token);
      return core.create_instance(core.buffer());
    },
  };
  for(const name of Object.keys(core)){
    if(typeof core[name]==='function'&&name!=='_initialize')runtime['_'+name]=core[name];
  }
  return runtime;
}
