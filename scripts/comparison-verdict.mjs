// The verdict of one model in the physics comparison, from the pairs that both builds finished.

/** The middle value. Of two values it is the larger, which is the cautious choice for a cost ratio. */
export const median = values => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

/**
 * Each entry of `runs` is one pair. It carries `ratio`, the candidate's step cost over the
 * reference's, only when both builds finished that pair. A reference that fails in a later pair
 * leaves the earlier ratios in place, and they are judged. A model with no ratio at all was not
 * compared and passes, because the candidate's own runs are held to the limits elsewhere.
 */
export function comparisonVerdict(runs, limit) {
  const ratios = runs.map(run => run.ratio).filter(ratio => ratio !== undefined);
  if (!ratios.length) return {compared: 0, passed: true};
  const ratio = median(ratios);
  return {compared: ratios.length, ratio, passed: ratio <= limit};
}
