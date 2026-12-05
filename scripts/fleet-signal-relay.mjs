// A deterministic Nostr signaling relay for multiplayer tests. It keeps no
// history: an event reaches the subscriptions open when it arrives, matched
// by kind, `since` and `#x` topic, which is what the production Nostr client
// relies on for directory and WebRTC signaling.
import {WebSocketServer} from 'ws';

function matches(filter, event) {
  return filter.kinds.includes(event.kind) && event.created_at >= (filter.since ?? 0) &&
    event.tags.some(([type, tag]) => type === 'x' && filter['#x'].includes(tag));
}

/** Serve the relay on `path` of an HTTP server. Returns the WebSocketServer. */
export function attachSignalRelay(server, path = '/signal') {
  const relay = new WebSocketServer({server, path});
  const subscriptions = new Map();
  relay.on('connection', socket => {
    const filters = new Map();
    subscriptions.set(socket, filters);
    socket.on('close', () => subscriptions.delete(socket));
    socket.on('message', data => {
      const [action, value, filter] = JSON.parse(data);
      if (action === 'REQ') {
        filters.set(value, filter);
        socket.send(JSON.stringify(['EOSE', value]));
      } else if (action === 'CLOSE') filters.delete(value);
      else if (action === 'EVENT') {
        socket.send(JSON.stringify(['OK', value.id, true, '']));
        for (const [client, topics] of subscriptions)
          for (const [id, topic] of topics)
            if (matches(topic, value)) client.send(JSON.stringify(['EVENT', id, value]));
      }
    });
  });
  return relay;
}
