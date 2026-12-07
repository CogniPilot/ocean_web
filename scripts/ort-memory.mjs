// onnxruntime-web's glue creates its wasm memory as shared with a 4 GiB maximum
// (65536 pages), even when it runs on one thread. A shared memory cannot move, so
// iOS WebKit reserves the whole maximum up front, and an iPhone's WebContent
// process cannot: the wasm backend then fails with 'RangeError: Out of memory'.
// MicroDuck's policies are under 1 MB each, so a 512 MiB maximum leaves ample room.
// Remove this once onnxruntime-web ships a smaller or configurable maximum.
export const ORT_MEMORY_PAGES=8192;
const requested='new WebAssembly.Memory({initial:256,maximum:65536,shared:!0})';
const capped=/new WebAssembly\.Memory\(\{initial:256,maximum:(\d+),shared:!0\}\)/g;

export function capOrtMemory(glue){
  const count=glue.split(requested).length-1;
  if(count!==1)throw Error('onnxruntime-web glue: expected one 4 GiB shared memory request, found '+count+
    '; check whether this ORT version still needs the iOS memory cap');
  return glue.replace(requested,'new WebAssembly.Memory({initial:256,maximum:'+ORT_MEMORY_PAGES+',shared:!0})');
}

// The maximum, in pages, of the one shared memory the glue creates.
export function ortMemoryMaximum(glue){
  const found=[...glue.matchAll(capped)];
  if(found.length!==1)throw Error('onnxruntime-web glue: expected one shared memory request, found '+found.length);
  return Number(found[0][1]);
}
