import {createReadStream, createWriteStream} from 'node:fs';
import {mkdir, readFile, stat, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {createGzip} from 'node:zlib';

const [source, output] = process.argv.slice(2);
if (!source || !output) throw new Error('Usage: package-recording.mjs recording output');
const meta = JSON.parse(await readFile(join(source, 'flow.json'), 'utf8'));
const {frames, fields} = meta.sequence;
if (!meta.startsFromRest || frames[0]?.time !== 0 || frames[0]?.turns !== 0) throw new Error('Expected a recording starting from rest');
if (frames.some((frame, i) => i > 0 && frame.time <= frames[i - 1].time)) throw new Error('Frame times must increase');
const names = ['flow.bin', 'turn-geometry.bin'];
if (meta.shaftLoadSamples) {
  if ((await stat(join(source, 'shaft-loads.bin'))).size !== 16 * meta.shaftLoadSamples) throw new Error('Incomplete recorded shaft loads');
  names.push('shaft-loads.bin');
}
const samples = meta.volumeGrid.dims.reduce((n, dim) => n * dim, 1);
for (const [key, descriptors] of Object.entries(fields)) {
  if (!/^[\w-]+$/.test(key)) throw new Error('Invalid field name');
  const file = `turn-${key}.bin`;
  if (descriptors.length !== frames.length || (await stat(join(source, file))).size !== 2 * samples * frames.length) {
    throw new Error('Incomplete field ' + key);
  }
  names.push(file);
}
await mkdir(output, {recursive: true});
for (const file of names) {
  await pipeline(createReadStream(join(source, file)), createGzip({level: 6}), createWriteStream(join(output, file + '.gz')));
}
meta.binaryCompression = 'gzip';
await writeFile(join(output, 'flow.json'), JSON.stringify(meta) + '\n');
