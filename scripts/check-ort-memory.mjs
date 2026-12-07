// The built site's onnxruntime-web glue asks for a shared memory that iOS can reserve.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {ORT_MEMORY_PAGES,capOrtMemory,ortMemoryMaximum} from './ort-memory.mjs';

const [site]=process.argv.slice(2);
assert(site,'Usage: node scripts/check-ort-memory.mjs SITE');
const glue=await readFile(resolve(site,'microduck/vendor/onnxruntime-1.31.1/ort-wasm-simd-threaded.js'),'utf8');
assert.equal(ortMemoryMaximum(glue),ORT_MEMORY_PAGES,'MicroDuck ORT glue keeps its 4 GiB shared memory');

const request='new WebAssembly.Memory({initial:256,maximum:65536,shared:!0})';
assert.equal(ortMemoryMaximum(capOrtMemory('a;'+request+';b')),ORT_MEMORY_PAGES);
assert.throws(()=>capOrtMemory('no memory request'),/found 0/);
assert.throws(()=>capOrtMemory(request+request),/found 2/);
console.log('MicroDuck ORT shared memory maximum: '+ORT_MEMORY_PAGES+' pages ('+ORT_MEMORY_PAGES*64/1024+' MiB)');
