// An RDD2 landing on the committee launch's deck settles: touchdown and rest cost about what flight costs, and a
// landed, disarmed drone holds its place on a moving deck and on a deck tilted 5 degrees.
// Costs are measured against the same run's flight before touchdown, so a slower machine does not change the verdict.
// Run as `node scripts/check-deck-settle.mjs`.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {loadInstance} from '../viewer/fmi3/instance.mjs';

const read = async url => new Response(await readFile(url));
const deck = (overrides = {}) => [-3, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0].map((value, i) => overrides[i] ?? value);
const launch = () => loadInstance('Rdd2Survey', {pilot: 1, deckState: deck(), deckEnabled: 1, climb: -.8}, read);
const problems = [], report = {};

// One descent onto the deck, timed in 100-step windows: flight (steps 801-900), touchdown (1001-1100) and rest (1201-1300).
{
  const drone = await launch(), windows = [];
  let start = performance.now();
  for (let i = 1; i <= 1300; i++) {
    drone.advance(.005);
    if (i % 100 === 0) { windows.push((performance.now() - start) / 100); start = performance.now(); }
  }
  const flight = windows[8], touchdown = windows[10], rest = windows[12];
  report.msPerStep = {flight: +flight.toFixed(2), touchdown: +touchdown.toFixed(1), rest: +rest.toFixed(2)};
  // Measured with the struts' elastic grip: about 150-165x and 2-3x.
  if (touchdown > 400 * flight) problems.push('touchdown costs ' + (touchdown / flight).toFixed(0) + 'x flight');
  if (rest > 5 * flight) problems.push('resting costs ' + (rest / flight).toFixed(1) + 'x flight');
}

// Creep: land, cut the motors, then 60 s on a heaving, rolling deck and 60 s on a steady 5 degree roll.
async function landed() {
  const drone = await launch();
  for (let i = 0; i < 1800; i++) drone.advance(.005);
  drone.set('motorCut', 1); drone.set('climb', 0);
  for (let i = 0; i < 400; i++) drone.advance(.005);
  return drone;
}
const where = drone => Array.from(drone.get('position')).slice(0, 2);
const driftMm = (a, b) => 1000 * Math.hypot(b[0] - a[0], b[1] - a[1]);
{
  const drone = await landed(), before = where(drone);
  for (let i = 0; i < 12000; i++) {
    const t = i * .005;
    drone.set('deckState', deck({2: .04 * Math.sin(t), 4: .025 * Math.sin(t), 8: .04 * Math.cos(t), 9: .025 * Math.cos(t)}));
    drone.advance(.005);
  }
  report.movingDeckDriftMm = +driftMm(before, where(drone)).toFixed(2);
  if (report.movingDeckDriftMm > 15) problems.push('drifted ' + report.movingDeckDriftMm + ' mm on the moving deck');
}
{
  const drone = await landed();
  drone.set('deckState', deck({4: 5 * Math.PI / 180}));
  for (let i = 0; i < 400; i++) drone.advance(.005);
  const before = where(drone);
  for (let i = 0; i < 12000; i++) drone.advance(.005);
  report.tiltedDeckDriftMm = +driftMm(before, where(drone)).toFixed(2);
  // Without the grip the drone slid 467 mm in this minute.
  if (report.tiltedDeckDriftMm > 5) problems.push('crept ' + report.tiltedDeckDriftMm + ' mm down the 5 degree deck');
}
console.log(JSON.stringify(report));
assert.deepEqual(problems, [], 'An RDD2 on the committee launch settles and holds its place');
console.log('An RDD2 lands on the committee launch and settles: touchdown and rest cost ' +
  (report.msPerStep.touchdown / report.msPerStep.flight).toFixed(0) + 'x and ' + (report.msPerStep.rest / report.msPerStep.flight).toFixed(1) +
  'x flight, and it holds within ' + report.movingDeckDriftMm + ' mm on a moving deck and ' + report.tiltedDeckDriftMm + ' mm on a 5 degree roll.');
