// The physics comparison must judge every pair that both builds finished, also when the reference
// fails in a later pair. Run as `node scripts/check-physics-comparison.mjs`.
import assert from 'node:assert/strict';
import {comparisonVerdict} from './comparison-verdict.mjs';

const limit = 1.25, pairs = ratios => ratios.map(ratio => ratio === null ? {candidate: {}} : {reference: {}, candidate: {}, ratio});

assert.deepEqual(comparisonVerdict(pairs([1.0, 1.3, 1.1]), limit), {compared: 3, ratio: 1.1, passed: true});
assert.deepEqual(comparisonVerdict(pairs([1.3, 1.4, 1.2]), limit), {compared: 3, ratio: 1.3, passed: false});
// The reference fails only in the third pair, after the candidate measured slow twice.
assert.deepEqual(comparisonVerdict(pairs([1.6, 1.5, null]), limit), {compared: 2, ratio: 1.6, passed: false},
  'Two finished pairs above the limit fail, whatever happened to the third');
assert.deepEqual(comparisonVerdict(pairs([1.05, null, null]), limit), {compared: 1, ratio: 1.05, passed: true});
// Of two finished pairs the larger ratio decides.
assert.deepEqual(comparisonVerdict(pairs([1.1, 1.4, null]), limit), {compared: 2, ratio: 1.4, passed: false});
// The reference never ran: nothing to compare, and the candidate's runs were held to the limits.
assert.deepEqual(comparisonVerdict(pairs([null, null, null]), limit), {compared: 0, passed: true});
console.log('Finished pairs are judged when the reference fails late, and a model with none is not compared.');
