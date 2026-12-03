import {randomBytes} from 'node:crypto';
import {createServer} from 'node:http';
import {resolve} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {fileURLToPath} from 'node:url';
import {iceServers, reply, tokenHash} from './relay-http.mjs';

const CAPACITY = 10;
export const LEASE_SECONDS = 120;
export class FleetFull extends Error {}
export class SeatExpired extends Error {}

export function openLobby(path) {
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA busy_timeout=5000;
    PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS seats (
      token TEXT PRIMARY KEY, room TEXT NOT NULL, fleet INTEGER NOT NULL,
      channel TEXT NOT NULL, expires REAL NOT NULL
    );
    CREATE INDEX IF NOT EXISTS seats_by_room ON seats(room, fleet);
    CREATE INDEX IF NOT EXISTS seats_by_expiry ON seats(expires);
  `);
  const list = db.prepare("SELECT fleet, count(*) AS count FROM seats WHERE room = 'regatta' AND expires > ? GROUP BY fleet ORDER BY fleet LIMIT 128");
  const expire = db.prepare('DELETE FROM seats WHERE expires <= ?');
  const remove = db.prepare('DELETE FROM seats WHERE token = ?');
  const find = db.prepare('SELECT room, fleet, channel FROM seats WHERE token = ?');
  const renew = db.prepare('UPDATE seats SET expires = ? WHERE token = ?');
  const byRoom = db.prepare('SELECT fleet, count(*) AS count, min(channel) AS channel FROM seats WHERE room = ? GROUP BY fleet');
  const insert = db.prepare('INSERT INTO seats VALUES (?, ?, ?, ?, ?)');
  return {
    assign(data, now) {
      const {action, token, room, fleet: preferred = 1, exact} = data;
      if (action === 'list') return {fleets: list.all(now)};
      if (!['join', 'renew', 'leave'].includes(action) || typeof token !== 'string' || !/^[0-9a-f-]{36}$/.test(token)) {
        throw new TypeError('Invalid seat request');
      }
      if (action === 'join' && (typeof room !== 'string' || !room.trim() ||
          Array.from(room.trim()).length > 64 || !Number.isInteger(preferred) || preferred < 1 || preferred > 1e6)) {
        throw new TypeError('Invalid room');
      }
      const key = tokenHash(token);
      db.exec('BEGIN IMMEDIATE');
      try {
        expire.run(now);
        if (action === 'leave') {
          remove.run(key);
          db.exec('COMMIT');
          return {};
        }
        const seat = find.get(key);
        let fleet, channel;
        if (seat) {
          ({fleet, channel} = seat);
          renew.run(now + LEASE_SECONDS, key);
        } else {
          if (action === 'renew') throw new SeatExpired();
          const fleets = new Map(byRoom.all(room).map(row => [row.fleet, row]));
          const full = number => fleets.get(number)?.count >= CAPACITY;
          fleet = (fleets.has(preferred) && !full(preferred)) || exact === true ? preferred : 1;
          if (exact === true && full(fleet)) throw new FleetFull();
          while (full(fleet)) fleet++;
          channel = fleets.get(fleet)?.channel ?? randomBytes(24).toString('base64url');
          insert.run(key, room, fleet, channel, now + LEASE_SECONDS);
        }
        db.exec('COMMIT');
        return {fleet, channel, leaseSeconds: LEASE_SECONDS};
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    close() { db.close(); },
  };
}

export function lobbyServer({database, origins, secret, urls}) {
  const lobby = openLobby(database);
  const server = createServer({requestTimeout: 5000, headersTimeout: 5000}, async (request, response) => {
    const send = (status, body) => reply(request, response, origins, status, body);
    if (request.method === 'OPTIONS') return send(200);
    if (request.method !== 'POST') return send(405);
    if (request.url !== '/rooms') return send(404);
    if (!origins.includes(request.headers.origin)) return send(403);
    const length = Number(request.headers['content-length']);
    if (!Number.isInteger(length) || length < 1 || length > 2048) return send(400);
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const data = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(chunks)));
      if (data === null || typeof data !== 'object' || Array.isArray(data)) return send(400);
      const now = Date.now() / 1000;
      const result = lobby.assign(data, now);
      if (result.channel && secret && (data.action === 'join' || data.refreshTurn === true)) {
        result.iceServers = iceServers(secret, urls, data.token, now);
      }
      send(200, result);
    } catch (error) {
      if (error instanceof FleetFull) return send(409, {error: 'fleet_full'});
      if (error instanceof SeatExpired) return send(410);
      if (error instanceof SyntaxError || error instanceof TypeError) return send(400);
      send(503);
    }
  });
  server.on('close', () => lobby.close());
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const {OCEAN_LOBBY_DB = 'ocean-lobby.sqlite3', OCEAN_ORIGINS = 'https://cognipilot.github.io',
    OCEAN_TURN_SECRET: secret, OCEAN_TURN_URLS = '', PORT = '8787'} = process.env;
  if (Boolean(secret) !== Boolean(OCEAN_TURN_URLS)) {
    throw new Error('Set both OCEAN_TURN_SECRET and OCEAN_TURN_URLS for relay credentials');
  }
  lobbyServer({database: OCEAN_LOBBY_DB, origins: OCEAN_ORIGINS.split(','), secret,
    urls: OCEAN_TURN_URLS.split(',')}).listen(Number(PORT), '127.0.0.1');
}
