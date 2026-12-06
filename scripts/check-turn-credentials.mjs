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
console.log('Home TURN invite, CORS, credential HMAC, expiry, rate limit and turns: hostnames passed.');
