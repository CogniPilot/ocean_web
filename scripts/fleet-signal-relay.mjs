// A deterministic Nostr signaling relay for multiplayer tests. It keeps no
// history: an event reaches the subscriptions open when it arrives, matched
// by kind, `since` and `#x` topic, which is what the production Nostr client
// relies on for directory and WebRTC signaling.
import {WebSocketServer} from 'ws';

function matches(filter, event) {
  return filter.kinds.includes(event.kind) && event.created_at >= (filter.since ?? 0) &&
    event.tags.some(([type, tag]) => type === 'x' && filter['#x'].includes(tag));
}

/**
 * Serve the relay on `path` of an HTTP server. Returns the WebSocketServer. `log`, if given, receives each
 * subscription and each published event (its kind, topics and time, and how many subscriptions it reached), which
 * shows whether a signal was sent and whether anyone was listening for it.
 */
export function attachSignalRelay(server, path = '/signal', log = null) {
  const relay = new WebSocketServer({server, path});
  const subscriptions = new Map();
  let sockets = 0;
  relay.on('connection', socket => {
    const filters = new Map(), id = ++sockets;
    log?.({event: 'open', socket: id});
    socket.on('close', () => log?.({event: 'close', socket: id}));
    subscriptions.set(socket, filters);
    socket.on('close', () => subscriptions.delete(socket));
    socket.on('message', data => {
      const [action, value, filter] = JSON.parse(data);
      if (action === 'REQ') {
        log?.({event: 'subscribe', socket: id, kinds: filter.kinds, topics: filter['#x'], since: filter.since});
        filters.set(value, filter);
        socket.send(JSON.stringify(['EOSE', value]));
      } else if (action === 'CLOSE') filters.delete(value);
      else if (action === 'EVENT') {
        socket.send(JSON.stringify(['OK', value.id, true, '']));
        let delivered = 0;
        for (const [client, topics] of subscriptions)
          for (const [subscription, topic] of topics)
            if (matches(topic, value)) { client.send(JSON.stringify(['EVENT', subscription, value])); delivered++; }
        log?.({event: 'publish', socket: id, kind: value.kind, topics: value.tags.filter(([type]) => type === 'x').map(([, tag]) => tag),
          createdAt: value.created_at, bytes: value.content?.length ?? 0, delivered});
      }
    });
  });
  return relay;
}
