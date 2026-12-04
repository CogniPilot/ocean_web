// Compare four published flooded-duct recordings using the same sampler as the viewer.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {loadWreckCurrent} from '../../../viewer/wreck-current.mjs';

const root = process.argv[2];
assert(root, 'Usage: node check-duct.mjs DIRECTORY_WITH_FOUR_RECORDINGS');
const points = [[-2,0,-3],[0,0,-3],[2,0,-3],[0,2,-3]];
const digest = bytes => createHash('sha256').update(new Uint8Array(bytes)).digest('hex');
const fetchFile = async path => new Response(await readFile(path));
const result = [];
let geometry;
for (const [spacing, bearing] of [[0.25,90],[0.16,90],[0.125,90],[0.25,270]]) {
  const url = pathToFileURL(resolve(root,'dx-'+spacing+'-bearing-'+bearing,'field.json'));
  const meta = JSON.parse(await readFile(url,'utf8'));
  geometry ??= meta.geometrySha256;
  assert.equal(meta.bearingTrueDeg,bearing);
  assert.equal(meta.spacingM,spacing);
  assert.equal(meta.incidentSpeedMps,0.3);
  assert(meta.inletOutletMassImbalance<0.001, 'Duct mass imbalance exceeds 0.1%');
  const flow = await loadWreckCurrent(url,geometry,digest,fetchFile);
  const values = points.map(point => {
    const out = [0,0,0];
    assert(flow(point,out),'Duct probe is outside recorded bounds');
    return out;
  });
  assert(Math.max(...values[3].map(Math.abs))<0.0001, 'Flow into sealed chamber');
  assert(values.slice(0,3).every(([east])=>(bearing===90?east:-east)>0.1), 'Through-flow lost');
  result.push(values);
}
const changes = result[2].slice(0,3).map((v,i)=>Math.hypot(...v.map((x,k)=>x-result[1][i][k])));
const finestChange = Math.max(...changes)/0.3, reversedMismatch = Math.abs(result[0][1][0]+result[3][1][0])/0.3;
assert(finestChange < 0.08 && reversedMismatch < 0.03, 'Grid convergence or directional symmetry regression');
console.log({finestPairProbeChangeOverInflow:finestChange,reversedBearingCenterMismatchOverInflow:reversedMismatch});
