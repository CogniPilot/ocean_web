// The signaling service of the multiplayer network matrix: it serves the
// viewer's modules, the deterministic Nostr relay on /signal, and, when a TURN
// credential provider is configured, its answer on /ice. With a certificate it
// serves HTTPS and WSS, which the clients need off localhost: the network
// settings accept plain endpoints only on loopback, and room keys use
// SubtleCrypto, which needs a secure context.
//
//   OCEAN_MATRIX_TURN_PROVIDER=URL node scripts/fleet-matrix-signal.mjs --port 8443 [--cert FILE --key FILE --origin ORIGIN]
import {createServer as createHttp} from 'node:http';
import {createServer as createHttps} from 'node:https';
import {appendFileSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join, normalize, sep, extname} from 'node:path';
import {parseArgs} from 'node:util';
import {attachSignalRelay} from './fleet-signal-relay.mjs';

const viewer = fileURLToPath(new URL('../viewer/', import.meta.url));
// The game's own page and assets too, for scenarios that go through its multiplayer menu.
const types = {'.mjs': 'text/javascript', '.js': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm',
  '.html': 'text/html', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp',
  '.svg': 'image/svg+xml', '.glb': 'model/gltf-binary', '.bin': 'application/octet-stream', '.woff2': 'font/woff2'};

/** Start the service; resolves to the listening server. */
export async function startMatrixSignal({port = 0, host = '127.0.0.1', cert, key, turnProvider, origin, log} = {}) {
  async function handle(req, res) {
    const path = new URL(req.url, 'http://local').pathname;
    if (path === '/') {
      res.setHeader('Content-Type', 'text/html');
      res.end('<!doctype html><title>Fleet network matrix</title>');
      return;
    }
    if (path === '/ice' && turnProvider) {
      try {
        // The credential service answers only the game origins it is configured with.
        const reply = await fetch(turnProvider, {signal: AbortSignal.timeout(2000), headers: origin ? {Origin: origin} : {}});
        res.writeHead(reply.status, {'Content-Type': 'application/json', 'Cache-Control': 'no-store'});
        res.end(await reply.text());
      } catch {
        res.writeHead(502).end();
      }
      return;
    }
    const file = normalize(join(viewer, path));
    if (!file.startsWith(viewer) || file.split(sep).includes('..') || !types[extname(file)]) {
      res.writeHead(404).end();
      return;
    }
    try {
      const body = await readFile(file);
      res.writeHead(200, {'Content-Type': types[extname(file)]});
      res.end(body);
    } catch {
      res.writeHead(404).end();
    }
  }
  const server = cert ? createHttps({cert: await readFile(cert), key: await readFile(key)}, handle) : createHttp(handle);
  const relay = attachSignalRelay(server, '/signal', log ? entry => appendFileSync(log, JSON.stringify({t: Date.now() / 1000, ...entry}) + '\n') : null);
  // Stop at once, as a crashed service would: open sockets are cut, not drained.
  server.stopNow = () => {
    for (const socket of relay.clients) socket.terminate();
    relay.close();
    server.close();
    server.closeAllConnections();
  };
  await new Promise(resolve => server.listen(port, host, resolve));
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const {values} = parseArgs({options: {
    port: {type: 'string', default: '8443'}, host: {type: 'string', default: '0.0.0.0'},
    cert: {type: 'string'}, key: {type: 'string'}, origin: {type: 'string'}, log: {type: 'string'},
  }});
  const server = await startMatrixSignal({port: Number(values.port), host: values.host, cert: values.cert,
    // The provider URL carries the TURN invite, so it comes from the environment, not argv.
    key: values.key, turnProvider: process.env.OCEAN_MATRIX_TURN_PROVIDER || undefined, origin: values.origin, log: values.log});
  console.log(JSON.stringify({event: 'signal-listening', port: server.address().port}));
}
