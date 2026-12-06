// Network-namespace topology for the multiplayer network matrix. It needs
// root (GitHub's Ubuntu runners have passwordless sudo) and the ip, iptables,
// tc and tcpdump tools. Every rule is applied here, so the topology is
// configuration in one place rather than a shell program.
//
//   public 10.99.0.0/24 (namespace fm-pub, bridge fm-br):
//     signal 10.99.0.10, STUN/TURN 10.99.0.20, router uplinks 10.99.0.1N,
//     default route via the core
//   core fm-wan: 10.99.0.1, silently drops everything sent through it
//   router fm-rN: uplink 10.99.0.1N, LAN 10.10.N.1/24, masquerades the LAN,
//     default route via the core
//   client fm-cN: 10.10.N.10, default route via its router
//
// The public network has no route into the LANs, so a client is reachable
// only through its router's NAT, as behind a home or carrier router. Traffic
// to any other address, such as a peer's private address, goes to the core
// and is lost there, as on the internet. Without a default route the sender
// gets 'network unreachable' instead, and coturn stops relaying for an
// allocation after one such send.
import {execFileSync, spawn} from 'node:child_process';
import {createWriteStream, writeFileSync} from 'node:fs';
import {join} from 'node:path';

// sudo's secure PATH does not include the Nix profile used by CI.
export function networkTool(name) {
  const bin = process.env.OCEAN_CI_NETWORK_BIN;
  return bin ? join(bin, name) : name;
}

const sudo = (...args) => execFileSync('sudo', args, {stdio: ['ignore', 'pipe', 'pipe']}).toString();
const inNs = (ns, ...args) => sudo('ip', 'netns', 'exec', ns, ...args);
export const PUBLIC = 'fm-pub';
export const SIGNAL_IP = '10.99.0.10';
export const RELAY_IP = '10.99.0.20';
// Names for the same services, for scenarios that resolve them through a LAN resolver.
export const SIGNAL_NAME = 'signal.matrix.test', RELAY_NAME = 'turn.matrix.test';
const CORE = 'fm-wan', CORE_IP = '10.99.0.1';
export const routerNs = n => 'fm-r' + n;
export const clientNs = n => 'fm-c' + n;
export const clientIp = n => '10.10.' + n + '.10';

function link(a, nsA, b, nsB) {
  sudo('ip', 'link', 'add', a, 'netns', nsA, 'type', 'veth', 'peer', 'name', b, 'netns', nsB);
}
function up(ns, dev, cidr) {
  if (cidr) inNs(ns, 'ip', 'addr', 'add', cidr, 'dev', dev);
  inNs(ns, 'ip', 'link', 'set', dev, 'up');
}

/** Build the public network, `routers` routers and one client behind each. */
export function buildTopology({routers = 2, symmetric = []} = {}) {
  teardown();
  sudo('ip', 'netns', 'add', PUBLIC);
  up(PUBLIC, 'lo');
  inNs(PUBLIC, 'ip', 'link', 'add', 'fm-br', 'type', 'bridge');
  up(PUBLIC, 'fm-br', '10.99.0.254/24');
  // Services listen on addresses of the bridge itself.
  for (const ip of [SIGNAL_IP, RELAY_IP]) inNs(PUBLIC, 'ip', 'addr', 'add', ip + '/24', 'dev', 'fm-br');
  sudo('ip', 'netns', 'add', CORE);
  up(CORE, 'lo');
  link('wan', CORE, 'brw', PUBLIC);
  inNs(PUBLIC, 'ip', 'link', 'set', 'brw', 'master', 'fm-br');
  up(PUBLIC, 'brw');
  up(CORE, 'wan', CORE_IP + '/24');
  // A blackhole default discards whatever is routed through the core, without an error back.
  // A core that forwarded with no route of its own would answer 'network unreachable'.
  inNs(CORE, 'ip', 'route', 'add', 'blackhole', 'default');
  inNs(PUBLIC, 'ip', 'route', 'add', 'default', 'via', CORE_IP);
  for (let n = 1; n <= routers; n++) {
    const router = routerNs(n), client = clientNs(n);
    sudo('ip', 'netns', 'add', router);
    sudo('ip', 'netns', 'add', client);
    up(router, 'lo');
    up(client, 'lo');
    link('up' + n, router, 'br' + n, PUBLIC);
    inNs(PUBLIC, 'ip', 'link', 'set', 'br' + n, 'master', 'fm-br');
    up(PUBLIC, 'br' + n);
    up(router, 'up' + n, '10.99.0.1' + n + '/24');
    link('lan' + n, router, 'eth0', client);
    up(router, 'lan' + n, '10.10.' + n + '.1/24');
    up(client, 'eth0', clientIp(n) + '/24');
    inNs(client, 'ip', 'route', 'add', 'default', 'via', '10.10.' + n + '.1');
    inNs(router, 'ip', 'route', 'add', 'default', 'via', CORE_IP);
    inNs(router, 'sysctl', '-q', '-w', 'net.ipv4.ip_forward=1');
    // Port-preserving masquerade by default; --random-fully gives a symmetric NAT.
    inNs(router, 'iptables', '-t', 'nat', '-A', 'POSTROUTING', '-o', 'up' + n, '-j', 'MASQUERADE',
      ...(symmetric.includes(n) ? ['--random-fully'] : []));
    // Like a consumer router, drop unsolicited traffic to the router itself instead of
    // answering it. A port-unreachable reply to a peer's first connectivity check, sent
    // before this side has punched its own mapping, makes some browsers give up on the pair.
    // Replies to the router's own connections (its proxy, when it runs one) still come in.
    inNs(router, 'iptables', '-A', 'INPUT', '-i', 'up' + n, '-m', 'conntrack', '--ctstate', 'ESTABLISHED,RELATED', '-j', 'ACCEPT');
    inNs(router, 'iptables', '-A', 'INPUT', '-i', 'up' + n, '-j', 'DROP');
  }
}

/** Remove every namespace this module creates, and the resolver files it wrote for them. */
export function teardown() {
  const existing = sudo('ip', 'netns', 'list').split('\n').map(line => line.split(' ')[0]);
  for (const ns of existing) if (ns.startsWith('fm-')) {
    sudo('ip', 'netns', 'delete', ns);
    sudo('rm', '-f', '/etc/netns/' + ns + '/resolv.conf');
    try { sudo('rmdir', '/etc/netns/' + ns); } catch {}
  }
}

/** Apply an iptables rule in a router's forward chain (for example drop UDP). */
export function forwardRule(n, ...rule) {
  inNs(routerNs(n), 'iptables', '-A', 'FORWARD', ...rule);
}

/** Replace the router's LAN-side queueing with a netem profile, or clear it. */
export function netem(n, profile) {
  const dev = 'lan' + n;
  try { inNs(routerNs(n), 'tc', 'qdisc', 'del', 'dev', dev, 'root'); } catch {}
  if (profile) inNs(routerNs(n), 'tc', 'qdisc', 'add', 'dev', dev, 'root', 'netem', ...profile);
}

/** Bring a router's uplink down or up (a link drop). */
export function uplink(n, on) {
  inNs(routerNs(n), 'ip', 'link', 'set', 'up' + n, on ? 'up' : 'down');
  // Taking the link down removed the default route through it.
  if (on) inNs(routerNs(n), 'ip', 'route', 'replace', 'default', 'via', CORE_IP);
}

/**
 * Start a process inside a namespace as the invoking user, with this
 * process's environment. Returns the child.
 */
export function spawnIn(ns, command, args, options = {}) {
  const user = process.env.USER || execFileSync('id', ['-un']).toString().trim();
  return spawn('sudo', ['-E', 'ip', 'netns', 'exec', ns, 'sudo', '-E', '-u', user,
    'env', 'PATH=' + process.env.PATH, 'HOME=' + process.env.HOME, command, ...args], options);
}

/** Capture a router's uplink traffic to a pcap until the returned child is killed. */
export function capture(n, file) {
  return spawn('sudo', ['ip', 'netns', 'exec', routerNs(n), networkTool('tcpdump'), '-q', '-n', '-i', 'up' + n, '-w', file],
    {stdio: 'ignore'});
}

/** Drop UDP forwarded from a router's LAN: only TCP leaves that network. */
export function blockUdp(n) {
  inNs(routerNs(n), 'iptables', '-I', 'FORWARD', '-i', 'lan' + n, '-p', 'udp', '-j', 'DROP');
}

/** Drop everything forwarded from a router's LAN: only the router's own proxy reaches out. */
export function blockEgress(n) {
  inNs(routerNs(n), 'iptables', '-I', 'FORWARD', '-i', 'lan' + n, '-j', 'DROP');
}

/** The address of the proxy a router runs for its LAN, as browsers are given it. */
export const proxyUrl = n => 'http://10.10.' + n + '.1:3128';

/**
 * Start the matrix proxy in a router, listening on its LAN address, as a corporate
 * gateway would. `args` are the proxy's own options after the address. Returns the child.
 */
export function startProxy(n, args, options = {}) {
  return spawnIn(routerNs(n), process.execPath, [new URL('./fleet-matrix-proxy.mjs', import.meta.url).pathname,
    '--host', '10.10.' + n + '.1', '--port', '3128', ...args], options);
}

/**
 * Start the matrix resolver in a router on its LAN address, port 53, and make it the resolver of
 * the router and the client behind it (ip netns exec mounts /etc/netns/NS/resolv.conf over /etc/resolv.conf).
 * `args` are the resolver's own options after the address. Returns the child.
 */
export function startDns(n, args, options = {}) {
  inNs(routerNs(n), 'sysctl', '-q', '-w', 'net.ipv4.ip_unprivileged_port_start=53');
  // The router uses it too, for its proxy: its own resolv.conf names a resolver it cannot reach.
  for (const ns of [clientNs(n), routerNs(n)]) {
    sudo('mkdir', '-p', '/etc/netns/' + ns);
    execFileSync('sudo', ['tee', '/etc/netns/' + ns + '/resolv.conf'],
      {input: 'nameserver 10.10.' + n + '.1\n', stdio: ['pipe', 'ignore', 'pipe']});
  }
  return spawnIn(routerNs(n), process.execPath, [new URL('./fleet-matrix-dns.mjs', import.meta.url).pathname,
    '--host', '10.10.' + n + '.1', '--port', '53', ...args], options);
}

/** Apply a one-way netem profile in both directions through a router, or clear it. */
export function netemBoth(n, profile) {
  for (const dev of ['lan' + n, 'up' + n]) {
    try { inNs(routerNs(n), 'tc', 'qdisc', 'del', 'dev', dev, 'root'); } catch {}
    if (profile) inNs(routerNs(n), 'tc', 'qdisc', 'add', 'dev', dev, 'root', 'netem', ...profile);
  }
}

/**
 * Move client n onto a new link behind router m, with a new address, then
 * drop its old link: the client's network changes under a running session,
 * as when a phone leaves Wi-Fi for its cellular network.
 */
export function moveClient(n, m) {
  const net = '10.10.' + (100 + n) + '.';
  link('mv' + n, clientNs(n), 'lanx' + n, routerNs(m));
  up(routerNs(m), 'lanx' + n, net + '1/24');
  up(clientNs(n), 'mv' + n, net + '10/24');
  inNs(clientNs(n), 'ip', 'link', 'del', 'eth0');
  inNs(clientNs(n), 'ip', 'route', 'add', 'default', 'via', net + '1');
}

/**
 * Start coturn and the TURN credential service on the public network. The
 * shared secret goes to coturn in a mode-600 config file and to the
 * credential service in its environment, never on a command line. Returns
 * the children and the provider URL the signal service proxies on /ice.
 */
export function startTurn({dir, logFile, origin, cert, key, randomHex, tls = false, urlHost = RELAY_IP}) {
  const secret = randomHex(32), invite = randomHex(24);
  const conf = dir + '/turnserver.conf';
  const lines = ['listening-ip=' + RELAY_IP, 'relay-ip=' + RELAY_IP, 'listening-port=3478', 'tls-listening-port=443',
    'realm=fleet-matrix', 'use-auth-secret', 'static-auth-secret=' + secret, 'no-cli', 'no-dtls',
    'allow-loopback-peers', 'cert=' + cert, 'pkey=' + key, 'log-file=stdout', 'verbose'];
  writeFileSync(conf, lines.join('\n') + '\n', {mode: 0o600});
  // coturn runs as root; its log goes through this process into a file the runner can upload.
  // No -n here: -n tells coturn to ignore every config file, including this one.
  const turn = spawn('sudo', ['ip', 'netns', 'exec', PUBLIC, networkTool('turnserver'), '-c', conf], {stdio: ['ignore', 'pipe', 'pipe']});
  const log = createWriteStream(logFile);
  turn.stdout.pipe(log);
  turn.stderr.pipe(log);
  // With tls, TURN over TLS on 443 is offered as well: the one TURN transport an HTTP proxy can carry.
  // urlHost: the address or name the credentials give the browser for this server.
  const urls = ['turn:' + urlHost + ':3478', 'turn:' + urlHost + ':3478?transport=tcp',
    ...(tls ? ['turns:' + urlHost + ':443?transport=tcp'] : [])].join(',');
  const issuer = spawnIn(PUBLIC, process.execPath, [new URL('../services/turn-credentials.mjs', import.meta.url).pathname],
    {stdio: 'ignore', env: {...process.env, OCEAN_TURN_SECRET: secret, OCEAN_TURN_INVITE: invite,
      OCEAN_TURN_URLS: urls, OCEAN_ORIGINS: origin, OCEAN_TURN_PORT: '8788'}});
  return {children: [turn, issuer], provider: 'http://127.0.0.1:8788/ice/' + invite};
}
