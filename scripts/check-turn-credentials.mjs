import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {once} from 'node:events';
import {credentialsServer} from '../services/turn-credentials.mjs';
import {turnsHostProblem, turnUrlsProblem} from '../services/turn-urls.mjs';

const secret = 'test-turn-secret-long-enough-for-tests';
const invite = 'test-invitation-long-enough-to-use';
const origin = 'https://independent-game.example';
const urls = ['turns:relay.example:443?transport=tcp'];
let now = 0;
const server = credentialsServer({secret, invite, origins: [origin], urls, monotonic: () => now});
server.listen(0, '127.0.0.1');
try {
  await once(server, 'listening');
  const address = 'http://127.0.0.1:' + server.address().port;
  const get = (path = '/ice/' + invite, value = origin) =>
    fetch(address + path, {headers: {Origin: value}, signal: AbortSignal.timeout(2000)});
  const response = await get();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), origin);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  const {iceServers: [relay]} = await response.json();
  assert.deepEqual(relay.urls, urls);
  const seconds = Number(relay.username.split(':')[0]) - Date.now() / 1000;
  assert(seconds >= 1700 && seconds <= 3600);
  assert.equal(relay.credential, createHmac('sha1', secret).update(relay.username).digest('base64'));
  assert.equal((await get('/ice/' + invite, 'https://different.example')).status, 403);
  assert.equal((await get('/ice/incorrect')).status, 404);
  for (let i = 0; i < 57; i++) assert.equal((await get()).status, 200);
  assert.equal((await get()).status, 429);
  now++;
  assert.equal((await get()).status, 200);
} finally {
  await new Promise(resolve => server.close(resolve));
}
// A turns: address must name its host: Firefox does not use one given as an IP address.
assert.equal(turnUrlsProblem(['turn:203.0.113.5:3478', 'turns:turn.example.org:443?transport=tcp']), null);
assert.match(turnUrlsProblem(['turns:203.0.113.5:443?transport=tcp']), /hostname/);
assert.match(turnUrlsProblem(['turns:[2001:db8::1]:443']), /hostname/);
assert.match(turnUrlsProblem(['stun:turn.example.org']), /OCEAN_TURN_URLS/);
// The rule alone, as a hosted provider's list is held to it: stun: entries and many servers are fine.
assert.equal(turnsHostProblem(['stun:203.0.113.5:3478', ...Array(9).fill('turns:relay.example.org:443')]), null);
assert.match(turnsHostProblem(['stun:relay.example.org', 'turns:203.0.113.5:443']), /hostname/);
// The hosted Worker serves an operator's list without the turns: entries Firefox cannot use, and
// keeps everything else. Its own copy of the rule must agree with the home relay's on every case.
const worker = (await import('../services/metered-turn.mjs')).default;
const hosted = async servers => {
  const response = await worker.fetch(new Request('https://relay.example/ice'), {METERED_ICE_SERVERS: JSON.stringify(servers)});
  return {status: response.status, body: await response.json()};
};
const warn = console.warn;
console.warn = () => {};
try {
  const cases = ['turns:203.0.113.5:443?transport=tcp', 'turns:[2001:db8::1]:443', 'turns:relay.example.org:443?transport=tcp',
    'turns:1.2.3.4.example.org:443', 'turn:203.0.113.5:3478', 'stun:203.0.113.5:3478'];
  const served = await hosted([{urls: cases, username: 'u', credential: 'c'}]);
  assert.equal(served.status, 200);
  assert.deepEqual(served.body.iceServers[0].urls, cases.filter(url => turnsHostProblem([url]) === null));
  assert.deepEqual(served.body.iceServers[0].urls, cases.slice(2));
  assert.equal(served.body.iceServers[0].username, 'u');
  // A server left with no usable address goes; the others stay as they were.
  const mixed = await hosted([{urls: 'turns:203.0.113.5:443'}, {urls: 'stun:relay.example.org'}]);
  assert.deepEqual(mixed.body.iceServers, [{urls: 'stun:relay.example.org'}]);
  // Nothing usable left: refused, as an empty list would be.
  assert.equal((await hosted([{urls: ['turns:203.0.113.5:443']}])).status, 502);
} finally {
  console.warn = warn;
}
console.log('Home TURN invite, CORS, credential HMAC, expiry, rate limit and turns: hostnames passed, and the hosted list drops what Firefox cannot use.');
