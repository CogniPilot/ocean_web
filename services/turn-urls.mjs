// What a TURN address list must satisfy before it is handed to browsers. The home relay's credential
// service refuses its list by these rules; the hosted Worker keeps its own copy of the turns: rule,
// and check-turn-credentials holds the two to the same answers.

/**
 * Why a list of ICE addresses cannot be handed to browsers, or null: a turns: address must name its
 * host. Firefox does not use one given as an IP address, and the TLS certificate is checked against
 * the name. Other entries, such as stun: addresses, are left alone.
 */
export function turnsHostProblem(urls) {
  const literal = urls.find(url => /^turns:(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:.]+\])(:\d+)?(\?|$)/i.test(url));
  return literal ? 'Use the TLS certificate\'s hostname in ' + literal + ': Firefox does not use a turns: address given as an IP.' : null;
}

/** Why `urls`, the home relay's OCEAN_TURN_URLS, cannot be handed to browsers as TURN addresses, or null. */
export function turnUrlsProblem(urls) {
  if (urls.length > 8 || urls.some(url => !/^turns?:[^\s,]+$/.test(url))) {
    return 'Set OCEAN_TURN_URLS to the comma-separated public TURN addresses.';
  }
  return turnsHostProblem(urls);
}
