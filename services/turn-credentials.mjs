import {timingSafeEqual} from 'node:crypto';
import {createServer} from 'node:http';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {iceServers, reply} from './relay-http.mjs';

/**
 * Why `urls` cannot be handed to browsers as TURN addresses, or null. A turns: address must name its
 * host: Firefox does not use one given as an IP address, and the TLS certificate is checked against
 * the name.
 */
export function turnUrlsProblem(urls) {
  if (urls.length > 8 || urls.some(url => !/^turns?:[^\s,]+$/.test(url))) {
    return 'Set OCEAN_TURN_URLS to the comma-separated public TURN addresses.';
  }
  const literal = urls.find(url => /^turns:(\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:.]+\])(:\d+)?(\?|$)/i.test(url));
  if (literal) return 'Use the TLS certificate\'s hostname in ' + literal + ': Firefox does not use a turns: address given as an IP.';
  return null;
}

export function credentialsServer({secret, urls, invite, origins, monotonic = () => performance.now() / 1000}) {
  const expected = Buffer.from('/ice/' + invite);
  let allowance = 60;
  let last = monotonic();
  const server = createServer({requestTimeout: 5000, headersTimeout: 5000, keepAliveTimeout: 1000}, (request, response) => {
    const send = (status, body) => reply(request, response, origins, status, body);
    if (request.method !== 'GET') return send(405);
    const now = monotonic();
    allowance = Math.min(60, allowance + now - last);
    last = now;
    if (allowance < 1) return send(429);
    allowance--;
    const candidate = Buffer.from(request.url);
    if (candidate.length !== expected.length || !timingSafeEqual(candidate, expected)) return send(404);
    if (origins.length && !origins.includes(request.headers.origin)) return send(403);
    // Stable usernames within a half-hour keep coturn's per-user quota meaningful.
    const epoch = Math.floor(Date.now() / 1800000) * 1800;
    send(200, {iceServers: iceServers(secret, urls, 'ocean-web', epoch)});
  });
  server.maxConnections = 16;
  server.setTimeout(5000, socket => socket.destroy());
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const {OCEAN_TURN_SECRET: secret = '', OCEAN_TURN_INVITE: invite = '', OCEAN_TURN_URLS = '',
    OCEAN_ORIGINS = '', OCEAN_TURN_PORT = '8788'} = process.env;
  const urls = OCEAN_TURN_URLS.split(','), origins = OCEAN_ORIGINS.split(',');
  if (secret.length < 24 || !/^[A-Za-z0-9_-]{24,128}$/.test(invite)) {
    throw new Error('Set separate high-entropy OCEAN_TURN_SECRET and OCEAN_TURN_INVITE values.');
  }
  const problem = turnUrlsProblem(urls);
  if (problem) throw new Error(problem);
  if (origins.some(origin => !/^https?:\/\/[^/\s]+$/.test(origin))) {
    throw new Error('Set OCEAN_ORIGINS to the comma-separated game origins.');
  }
  if (secret === invite) throw new Error('Use different values for OCEAN_TURN_SECRET and OCEAN_TURN_INVITE.');
  credentialsServer({secret, urls, invite, origins}).listen(Number(OCEAN_TURN_PORT), '127.0.0.1', function () {
    console.log(`Ocean Web credential endpoint listening on 127.0.0.1:${this.address().port}`);
  });
}
