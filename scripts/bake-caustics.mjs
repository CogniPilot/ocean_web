// Encode the CausticTile Modelica result as a static grayscale PNG.
import {execFileSync} from 'node:child_process';
import {mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {crc32, deflateSync} from 'node:zlib';
import {sourceDescription} from './fmi-source-description.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const work = await mkdtemp(join(tmpdir(), 'caustic-tile-'));
try {
  const compiler = process.env.RUMOCA ?? join(root, '.deps/rumoca-upstream/target/debug/rumoca');
  execFileSync(compiler, ['compile', join(root, 'models/CausticTile.mo'), '-m', 'CausticTile', '--target', 'fmi3', '-o', work],
    {stdio: 'inherit'});
  const model = join(work, 'CausticTile'), c = join(model, 'sources'), reader = join(work, 'read-tile');
  const {token, variables} = sourceDescription(await readFile(join(model, 'modelDescription.xml'), 'utf8'));
  const [reference, , [count]] = variables.pixels;
  const size = Math.sqrt(count);
  if (!Number.isInteger(size) || size < 1 || size > 1024) throw new Error('Expected one square tile');
  const files = (await readdir(c)).filter(name => name.endsWith('.c')).sort().map(name => join(c, name));
  const headers = join(root, '.deps/rumoca-upstream/crates/rumoca-phase-codegen/src/templates/fmi-ls-wasm/fmi3-headers');
  execFileSync(process.env.CC ?? 'cc', ['-O0', '-I' + c, '-I' + headers, ...files,
    join(root, 'scripts/read-caustic-tile.c'), '-lm', '-o', reader], {stdio: 'inherit'});
  const pixels = execFileSync(reader, [token, String(reference), String(count)]);
  if (pixels.length !== count) throw new Error('The FMU returned an incomplete tile');
  const rows = Buffer.alloc((size + 1) * size);
  for (let y = 0; y < size; y++) pixels.copy(rows, y * (size + 1) + 1, y * size, (y + 1) * size);
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;
  await writeFile(process.argv[2] ?? join(root, 'viewer/assets/caustic-flux.png'), Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(rows, {level: 9})),
    chunk('IEND', Buffer.alloc(0)),
  ]));
} finally {
  await rm(work, {recursive: true, force: true});
}

function chunk(kind, data) {
  const result = Buffer.alloc(data.length + 12);
  result.writeUInt32BE(data.length);
  result.write(kind, 4, 'ascii');
  data.copy(result, 8);
  result.writeUInt32BE(crc32(result.subarray(4, 8 + data.length)), 8 + data.length);
  return result;
}
