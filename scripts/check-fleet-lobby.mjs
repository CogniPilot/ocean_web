import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {FleetFull, LEASE_SECONDS, SeatExpired, lobbyServer, openLobby} from '../services/fleet-lobby.mjs';

const directory = await mkdtemp(join(tmpdir(), 'check-fleet-lobby-'));
const database = join(directory, 'seats.db');
const origin = 'https://independent-game.example';
const sailors = Array.from({length: 31}, () => randomUUID());
try {
  const server = lobbyServer({database, origins: [origin]});
  server.listen(0, '127.0.0.1');
  let seats;
  try {
    await once(server, 'listening');
    const url = 'http://127.0.0.1:' + server.address().port + '/rooms';
    seats = await Promise.all(sailors.map(async token => {
      const response = await fetch(url, {method: 'POST', headers: {Origin: origin, 'Content-Type': 'application/json'},
        body: JSON.stringify({action: 'join', token, room: 'regatta'})});
      assert.equal(response.status, 200);
      return response.json();
    }));
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
  assert.deepEqual([1, 2, 3, 4].map(fleet => seats.filter(seat => seat.fleet === fleet).length), [10, 10, 10, 1]);
  assert.equal(new Set(seats.map(seat => seat.channel)).size, 4);
  const lobby = openLobby(database);
  try {
    let now = Date.now() / 1000;
    const request = (token, action = 'join', room = 'regatta', fleet = 1, exact = false) =>
      lobby.assign({action, token, room, fleet, exact}, now);
    for (const [i, sailor] of sailors.entries()) {
      assert.deepEqual(request(sailor), seats[i]);
      assert.deepEqual(request(sailor, 'renew'), seats[i]);
    }
    const first = seats.findIndex(seat => seat.fleet === 1);
    request(sailors[first], 'leave');
    assert.equal(request(randomUUID(), 'join', 'regatta', 4).fleet, 4);
    assert.deepEqual(request(randomUUID()), seats[first]);
    const separate = request(randomUUID(), 'join', 'another room');
    assert(!seats.some(seat => seat.channel === separate.channel));
    const spare = randomUUID();
    assert.equal(request(spare, 'join', 'regatta', 2).fleet, 4);
    assert.equal(lobby.assign({action: 'list'}, now).fleets.reduce((sum, row) => sum + row.count, 0), 33);
    assert.throws(() => request(randomUUID(), 'join', 'regatta', 2, true), FleetFull);
    now += LEASE_SECONDS;
    assert.deepEqual(lobby.assign({action: 'list'}, now), {fleets: []});
    assert.throws(() => request(spare, 'renew'), SeatExpired);
    const fresh = request(randomUUID());
    assert.equal(fresh.fleet, 1);
    assert.notEqual(fresh.channel, seats[first].channel);
  } finally {
    lobby.close();
  }
} finally {
  await rm(directory, {recursive: true, force: true});
}
console.log('Concurrent 10/10/10/1, restart, retry, invites, leave, refill and expiry passed.');
