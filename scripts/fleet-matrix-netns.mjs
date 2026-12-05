// Network-namespace topology for the multiplayer network matrix. It needs
// root (GitHub's Ubuntu runners have passwordless sudo) and the ip, iptables,
// tc and tcpdump tools. Every rule is applied here, so the topology is
// configuration in one place rather than a shell program.
//
//   public 10.99.0.0/24 (namespace fm-pub, bridge fm-br):
//     signal 10.99.0.10, STUN/TURN 10.99.0.20, router uplinks 10.99.0.1N
//   router fm-rN: uplink 10.99.0.1N, LAN 10.10.N.1/24, masquerades the LAN
//   client fm-cN: 10.10.N.10, default route via its router
//
// The public namespace has no route into the LANs, so a client is reachable
// only through its router's NAT, as behind a home or carrier router.
import {execFileSync, spawn} from 'node:child_process';

const sudo = (...args) => execFileSync('sudo', args, {stdio: ['ignore', 'pipe', 'pipe']}).toString();
const inNs = (ns, ...args) => sudo('ip', 'netns', 'exec', ns, ...args);
export const PUBLIC = 'fm-pub';
export const SIGNAL_IP = '10.99.0.10';
export const RELAY_IP = '10.99.0.20';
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
  for (const [name, ip] of [['sig', SIGNAL_IP], ['rel', RELAY_IP]]) {
    // Services listen on addresses of the bridge itself.
    inNs(PUBLIC, 'ip', 'addr', 'add', ip + '/24', 'dev', 'fm-br');
    void name;
  }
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
    inNs(router, 'sysctl', '-q', '-w', 'net.ipv4.ip_forward=1');
    // Port-preserving masquerade by default; --random-fully gives a symmetric NAT.
    inNs(router, 'iptables', '-t', 'nat', '-A', 'POSTROUTING', '-o', 'up' + n, '-j', 'MASQUERADE',
      ...(symmetric.includes(n) ? ['--random-fully'] : []));
    // Like a consumer router, drop unsolicited traffic to the router itself instead of
    // answering it. A port-unreachable reply to a peer's first connectivity check, sent
    // before this side has punched its own mapping, makes some browsers give up on the pair.
    inNs(router, 'iptables', '-A', 'INPUT', '-i', 'up' + n, '-j', 'DROP');
  }
}

/** Remove every namespace this module creates. */
export function teardown() {
  const existing = sudo('ip', 'netns', 'list').split('\n').map(line => line.split(' ')[0]);
  for (const ns of existing) if (ns.startsWith('fm-')) sudo('ip', 'netns', 'delete', ns);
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
  return spawn('sudo', ['ip', 'netns', 'exec', routerNs(n), 'tcpdump', '-q', '-n', '-i', 'up' + n, '-w', file],
    {stdio: 'ignore'});
}
