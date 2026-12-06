// An HTTP proxy for the multiplayer network matrix, standing in for a corporate
// gateway. Browsers reach HTTPS and WSS only through CONNECT to an allowed port.
// With --inspect it also terminates TLS with a certificate from a local CA, as a
// TLS-inspecting proxy does on managed devices, forwards plain requests to the
// origin and refuses WebSocket upgrades (--allow-upgrades passes them through,
// as most inspecting proxies do). Every connection is logged, one JSON
// line each, so a run shows what the browser tried to reach.
//
//   node scripts/fleet-matrix-proxy.mjs --host 10.10.1.1 --port 3128 --allow-ports 443,8443 \
//     --log FILE [--inspect [--allow-upgrades] --ca-cert FILE --ca-key FILE --origin-ca FILE --work DIR]
import {createServer, request as httpRequest} from 'node:http';
import {request as httpsRequest} from 'node:https';
import {connect} from 'node:net';
import {TLSSocket} from 'node:tls';
import {execFileSync} from 'node:child_process';
import {appendFileSync, readFileSync, writeFileSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {join} from 'node:path';
import {parseArgs} from 'node:util';
import {fileURLToPath} from 'node:url';

/** A leaf certificate for `host`, signed by the inspection CA, made once per host. */
function leafFor(host, {caCert, caKey, work}, cache) {
  if (cache.has(host)) return cache.get(host);
  const name = host.replace(/[^a-z0-9.-]/gi, '_'), key = join(work, name + '.key'), cert = join(work, name + '.crt');
  const san = /^[0-9.]+$/.test(host) ? 'IP:' + host : 'DNS:' + host;
  execFileSync('openssl', ['req', '-new', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:prime256v1', '-nodes',
    '-keyout', key, '-out', cert + '.csr', '-subj', '/CN=' + host], {stdio: 'ignore'});
  writeFileSync(cert + '.ext', 'subjectAltName=' + san + '\n');
  execFileSync('openssl', ['x509', '-req', '-in', cert + '.csr', '-CA', caCert, '-CAkey', caKey,
    '-set_serial', '0x' + randomBytes(8).toString('hex'), '-days', '1', '-out', cert, '-extfile', cert + '.ext'], {stdio: 'ignore'});
  const leaf = {cert: readFileSync(cert), key: readFileSync(key)};
  cache.set(host, leaf);
  return leaf;
}

export function startMatrixProxy({host = '127.0.0.1', port = 0, allowPorts = [443], log, inspect = null}) {
  const record = (event, data) => {
    if (log) appendFileSync(log, JSON.stringify({t: Date.now() / 1000, event, ...data}) + '\n');
  };
  const leaves = new Map(), originCa = inspect?.originCa ? readFileSync(inspect.originCa) : undefined;
  // Plain requests, after TLS is terminated, go on to the origin over TLS.
  const inspector = createServer((req, res) => {
    const target = req.socket.matrixTarget;
    record('inspected-request', {target, method: req.method, path: req.url.split('?')[0]});
    const upstream = httpsRequest({host: target.host, port: target.port, method: req.method, path: req.url,
      headers: req.headers, ca: originCa, servername: /^[0-9.]+$/.test(target.host) ? undefined : target.host}, answer => {
      res.writeHead(answer.statusCode, answer.headers);
      answer.pipe(res);
    });
    upstream.on('error', error => {
      record('upstream-error', {target, error: error.code ?? String(error)});
      if (!res.headersSent) res.writeHead(502);
      res.end();
    });
    req.pipe(upstream);
  });
  inspector.on('upgrade', (req, socket, head) => {
    const target = socket.matrixTarget;
    // The restrictive policy: no WebSocket through inspection.
    if (!inspect.allowUpgrades) {
      record('refused-upgrade', {target, path: req.url.split('?')[0]});
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    // The common policy: the upgrade goes on to the origin, and the frames are relayed as read.
    record('inspected-upgrade', {target, path: req.url.split('?')[0]});
    const upstream = httpsRequest({host: target.host, port: target.port, method: req.method, path: req.url,
      headers: req.headers, ca: originCa, servername: /^[0-9.]+$/.test(target.host) ? undefined : target.host});
    upstream.on('upgrade', (answer, origin, originHead) => {
      const lines = ['HTTP/1.1 101 Switching Protocols'];
      for (let i = 0; i < answer.rawHeaders.length; i += 2) lines.push(answer.rawHeaders[i] + ': ' + answer.rawHeaders[i + 1]);
      socket.write(lines.join('\r\n') + '\r\n\r\n');
      if (originHead.length) socket.write(originHead);
      if (head.length) origin.write(head);
      origin.pipe(socket);
      socket.pipe(origin);
      origin.on('error', () => socket.destroy());
      socket.on('error', () => origin.destroy());
    });
    upstream.on('response', answer => {
      record('upgrade-refused-by-origin', {target, status: answer.statusCode});
      socket.end('HTTP/1.1 ' + answer.statusCode + ' ' + answer.statusMessage + '\r\nContent-Length: 0\r\n\r\n');
    });
    upstream.on('error', error => {
      record('upstream-error', {target, error: error.code ?? String(error)});
      socket.destroy();
    });
    upstream.end();
  });
  const server = createServer((req, res) => {
    // Only CONNECT is served: the matrix uses HTTPS and WSS throughout.
    record('refused-request', {method: req.method, url: req.url.split('?')[0]});
    res.writeHead(405, {'content-length': 0});
    res.end();
  });
  server.on('connect', (req, client, head) => {
    const at = req.url.lastIndexOf(':');
    const target = {host: req.url.slice(0, at).replace(/^\[|\]$/g, ''), port: Number(req.url.slice(at + 1))};
    if (!allowPorts.includes(target.port)) {
      record('refused-connect', {target});
      client.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n');
      return;
    }
    if (inspect) {
      record('inspected-connect', {target});
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      let leaf;
      try { leaf = leafFor(target.host, inspect, leaves); } catch (error) {
        record('certificate-error', {target, error: String(error)});
        client.destroy();
        return;
      }
      const tls = new TLSSocket(client, {isServer: true, ...leaf});
      tls.matrixTarget = target;
      if (head.length) client.unshift(head);
      tls.on('error', error => record('client-tls-error', {target, error: error.code ?? String(error)}));
      inspector.emit('connection', tls);
      return;
    }
    const upstream = connect(target.port, target.host, () => {
      record('tunnel', {target});
      client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      upstream.pipe(client);
      client.pipe(upstream);
    });
    upstream.on('error', error => {
      record('upstream-error', {target, error: error.code ?? String(error)});
      client.end('HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n');
    });
    client.on('error', () => upstream.destroy());
  });
  return new Promise(resolve => server.listen(port, host, () => resolve(server)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const {values} = parseArgs({options: {
    host: {type: 'string', default: '127.0.0.1'}, port: {type: 'string', default: '3128'},
    'allow-ports': {type: 'string', default: '443'}, log: {type: 'string'}, inspect: {type: 'boolean', default: false}, 'allow-upgrades': {type: 'boolean', default: false},
    'ca-cert': {type: 'string'}, 'ca-key': {type: 'string'}, 'origin-ca': {type: 'string'}, work: {type: 'string'},
  }});
  const server = await startMatrixProxy({host: values.host, port: Number(values.port), log: values.log,
    allowPorts: values['allow-ports'].split(',').map(Number),
    inspect: values.inspect ? {allowUpgrades: values['allow-upgrades'], caCert: values['ca-cert'], caKey: values['ca-key'], originCa: values['origin-ca'],
      work: values.work} : null});
  console.log(JSON.stringify({event: 'proxy-listening', port: server.address().port}));
}
