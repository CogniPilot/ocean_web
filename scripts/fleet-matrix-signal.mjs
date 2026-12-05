// The signaling service of the multiplayer network matrix: it serves the
// viewer's modules, the deterministic Nostr relay on /signal, and, when a TURN
// credential provider is configured, its answer on /ice. With a certificate it
// serves HTTPS and WSS, which the clients need off localhost: the network
// settings accept plain endpoints only on loopback, and room keys use
// SubtleCrypto, which needs a secure context.
//
//   node scripts/fleet-matrix-signal.mjs --port 8443 [--cert FILE --key FILE] [--turn-provider URL]
import {createServer as createHttp} from 'node:http';
import {createServer as createHttps} from 'node:https';
import {readFile} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {join, normalize, sep, extname} from 'node:path';
import {parseArgs} from 'node:util';
import {attachSignalRelay} from './fleet-signal-relay.mjs';

const viewer = fileURLToPath(new URL('../viewer/', import.meta.url));
const types = {'.mjs': 'text/javascript', '.js': 'text/javascript', '.json': 'application/json', '.wasm': 'application/wasm'};

/** Start the service; resolves to the listening server. */
export async function startMatrixSignal({port = 0, host = '127.0.0.1', cert, key, turnProvider} = {}) {
  async function handle(req, res) {
    const path = new URL(req.url, 'http://local').pathname;
    if (path === '/') {
      res.setHeader('Content-Type', 'text/html');
      res.end('<!doctype html><title>Fleet network matrix</title>');
      return;
    }
    if (path === '/ice' && turnProvider) {
      try {
        const reply = await fetch(turnProvider, {signal: AbortSignal.timeout(2000)});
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
  attachSignalRelay(server);
  await new Promise(resolve => server.listen(port, host, resolve));
  return server;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const {values} = parseArgs({options: {
    port: {type: 'string', default: '8443'}, host: {type: 'string', default: '0.0.0.0'},
    cert: {type: 'string'}, key: {type: 'string'}, 'turn-provider': {type: 'string'},
  }});
  const server = await startMatrixSignal({port: Number(values.port), host: values.host, cert: values.cert,
    key: values.key, turnProvider: values['turn-provider']});
  console.log(JSON.stringify({event: 'signal-listening', port: server.address().port}));
}
