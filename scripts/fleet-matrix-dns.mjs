// A DNS resolver for the multiplayer network matrix, standing in for a corporate
// resolver with an allow-list. It answers A queries for the names it knows and
// allows, and NXDOMAIN for everything else, as a filtering resolver does. Every
// query is logged, one JSON line each, so a run shows which names each browser
// tried.
//
//   node scripts/fleet-matrix-dns.mjs --host 10.10.1.1 --port 53 --log FILE \
//     --name signal.matrix.test=10.99.0.10 --name turn.matrix.test=10.99.0.20 --allow signal.matrix.test
import {createSocket} from 'node:dgram';
import {appendFileSync} from 'node:fs';
import {parseArgs} from 'node:util';
import {fileURLToPath} from 'node:url';

/** The question of a DNS query: id, name in lower case, type, and where the question ends. */
export function parseQuery(message) {
  if (message.length < 12) return null;
  const id = message.readUInt16BE(0), questions = message.readUInt16BE(4);
  if (questions !== 1) return null;
  const labels = [];
  let at = 12;
  for (;;) {
    if (at >= message.length) return null;
    const length = message[at];
    if (length === 0) { at++; break; }
    if (length > 63 || at + 1 + length > message.length) return null;
    labels.push(message.toString('latin1', at + 1, at + 1 + length));
    at += 1 + length;
  }
  if (at + 4 > message.length) return null;
  return {id, name: labels.join('.').toLowerCase(), type: message.readUInt16BE(at), end: at + 4};
}

/** The answer to `message`: the address for an allowed A query, no data for an allowed name's other types, else NXDOMAIN. */
export function answer(message, query, {names, allow}) {
  const address = allow.has(query.name) ? names.get(query.name) : undefined;
  const header = Buffer.alloc(12);
  header.writeUInt16BE(query.id, 0);
  // QR, opcode 0, AA, RD copied from the query, RA; RCODE 3 (NXDOMAIN) for a name it will not give out.
  header.writeUInt16BE(0x8400 | (message.readUInt16BE(2) & 0x0100) | 0x0080 | (address ? 0 : 3), 2);
  header.writeUInt16BE(1, 4);
  const question = message.subarray(12, query.end);
  if (!address || query.type !== 1) return Buffer.concat([header, question]);
  header.writeUInt16BE(1, 6);
  const record = Buffer.alloc(16);
  record.writeUInt16BE(0xc00c, 0);
  record.writeUInt16BE(1, 2);
  record.writeUInt16BE(1, 4);
  record.writeUInt32BE(60, 6);
  record.writeUInt16BE(4, 10);
  address.split('.').forEach((part, i) => { record[12 + i] = Number(part); });
  return Buffer.concat([header, question, record]);
}

export function startMatrixDns({host = '127.0.0.1', port = 53, names, allow, log}) {
  const socket = createSocket('udp4');
  socket.on('message', (message, from) => {
    const query = parseQuery(message);
    if (!query) return;
    const given = allow.has(query.name) && names.has(query.name);
    if (log) appendFileSync(log, JSON.stringify({t: Date.now() / 1000, event: given ? 'answered' : 'refused',
      name: query.name, type: query.type}) + '\n');
    socket.send(answer(message, query, {names, allow}), from.port, from.address);
  });
  return new Promise(resolve => socket.bind(port, host, () => resolve(socket)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const {values} = parseArgs({options: {
    host: {type: 'string', default: '127.0.0.1'}, port: {type: 'string', default: '53'}, log: {type: 'string'},
    name: {type: 'string', multiple: true, default: []}, allow: {type: 'string', multiple: true, default: []},
  }});
  const names = new Map(values.name.map(entry => entry.toLowerCase().split('=')));
  const socket = await startMatrixDns({host: values.host, port: Number(values.port), log: values.log, names,
    allow: new Set(values.allow.map(name => name.toLowerCase()))});
  console.log(JSON.stringify({event: 'dns-listening', port: socket.address().port}));
}
