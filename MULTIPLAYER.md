# Ocean Web multiplayer recovery

## Host a class

1. Open [Ocean Web multiplayer](https://cognipilot.github.io/ocean_web/?menu=fleet) on the desktop. Select **Host a server**, enter a name, and press **Host server**. Keep the game open.
2. In **Settings → Multiplayer fleet**, check the listing status. A relay acknowledgement means at least one discovery relay accepted the listing. Students can open **Multiplayer** and select the server by name. Each fleet has ten seats including the host.
3. For a phone, the host can open **Show room QR** or use **Copy room link**. Use a publicly reachable HTTPS copy on the desktop so the URL also opens on the phones. The QR opens the room directly. Discovery and the subsequent WebRTC connection still need a shared signaling path.

**Invite a friend** and a custom room entered in **Settings → Multiplayer fleet → Room name** create unlisted rooms. Share their QR or link. If a phone sees the server but cannot connect, open **Connection details** and check whether it found a peer and reported a direct-connection failure. That distinguishes a connectivity problem from an empty server list.

## Follow a connection step by step

Add `?mpdebug=1` to the page address, or `&mpdebug=1` to an invitation link, on each device. The page then logs every step of joining: the signaling relays in use and whether each accepted the page's events, every WebRTC connection's states, the size of each offer and answer and whether it carries the data channel, the kinds of ICE candidate found, ICE server errors, and the route of an established connection. A line in capitals marks a failure, such as `NO DATA CHANNEL`, `REJECTED` or `JOIN ERROR`. The log holds no addresses and no messages between players. A relay's own notices and rejection reasons, and the browser's reason when it refuses a description, appear up to 160 characters long, with anything that looks like an address cut out.

Lines go to the browser console and to a **Multiplayer log** panel at the bottom of the page. **Copy** puts the whole log on the clipboard, which is the way to collect it from a phone. Compare the logs of the two players who cannot connect.

## Join from independent copies

The default game joins public or password-protected rooms using publicly reachable Nostr signaling and browser-to-browser WebRTC. The published game uses its configured TURN provider when a direct connection fails. Tabs on the same origin also discover and communicate through BroadcastChannel. For remote players, at least one working signaling endpoint must be shared, unless the peers already have a connection.

If the original relays disappear, open **Network settings** in the main menu or **Settings → Multiplayer fleet**, replace `discoveryRelays` with Nostr relays whose operators permit the game's signaling traffic, and save. Share the exported JSON with the other players so they can paste it into their copies. Peers can suggest addresses over existing game connections. Review those addresses before using them. The game tries all configured signaling relays and reconnects to available ones. Saving a new configuration reconnects the current room.

Use `stunServers: []` to disable third-party STUN. Local network connections may still work. Replace the STUN URLs if you operate your own STUN service. Set `turnProviders` to use your own TURN credential endpoints. An empty list uses the endpoint provided by the static build, when configured. Set `allowRelayFallback: false` to disable TURN. `useLegacyServices: true` enables the optional lobby, which can return a separate private channel for its seat holders. A failed reservation falls back to the decentralized fleet. An expired reservation leaves established connections in place.

### WebTorrent discovery

If you have a compatible WebTorrent tracker, import the following settings into both copies. Choose a tracker whose operator permits the connection. An empty tracker list makes no requests.

```json
{
  "signaling": "torrent",
  "torrentTrackers": ["wss://relay.example.net/tracker"],
  "discoveryRelays": [],
  "stunServers": ["stun:relay.example.net:3478"],
  "turnProviders": []
}
```

Both copies need the same signaling strategy. When using only trackers, share the room name or invitation. The server list uses Nostr announcements. A WebTorrent tracker exchanges only WebRTC offers and answers. TURN addresses configured in tracker mode are gathered alongside direct candidates in the first exchange.

The optional tracker launcher uses the [WebTorrent tracker server](https://github.com/webtorrent/bittorrent-tracker#server). With Node.js 22 or newer, set `OCEAN_ORIGINS` as below and start it from the extracted archive.

```sh
npm install --prefix relay --no-save --ignore-scripts bittorrent-tracker@11.2.3
node relay/tracker.mjs
```

The example Caddy configuration exposes the tracker on `wss://relay.example.net/tracker`. The tracker binds to loopback and limits sockets, rooms, frame size and requests. Its packets carry signaling.

## Spawn models from a Git repository

As the room host, open **Settings → Spawn NPC → Repository models**. Paste a public GitHub repository or folder URL and click **Load catalog**. For a private repository or another Git provider, clone it with your usual Git credentials, then choose the local folder containing `ocean-models.json`. To try the included model, select the `examples/fleet-models` folder in an Ocean Web checkout. [Survey probe and its catalog](examples/fleet-models/)

Choose **Survey probe → Spawn in view**. Its origin is eight metres down the camera's line of sight. The probe flies a circle under its own Modelica equations. All players see the motion. Use **Running models → Remove model** to remove a spawn. A host change removes the outgoing host's models.

A version 1 catalog lists up to 64 named models. Each entry specifies a relative `.mo` file, the class to instantiate, an optional `dependencies` array of additional relative `.mo` paths, a six-element `pose` and up to 24 drawable parts. Pose entries are scalar variable names or numeric constants in the order **east, north, up, roll, pitch, yaw**. Positions are metre offsets from spawn, and angles are radians about forward, left and up with Z–Y–X rotation order. Each part declares `shape` (box, sphere or vertical cylinder), full XYZ dimensions in metres (`size`), a body-frame `offset` in metres and a six-digit hex `color`.

Only the selected class's declared sources are read. Include the package declarations and dependency files the class uses, up to 32 additional files, 1 MiB per file and 4 MiB total. GitHub sources all come from the same commit. Libraries can be vendored in the repository.

The host can run three instances at once. Its browser loads the pinned Rumoca compiler on the first spawn (about 51 MiB of uncompressed WebAssembly, internet access required on a cold cache). Each model advances in a dedicated worker on the fleet clock. The host's Performance panel shows runtime loading, dependency parsing, compilation, and simulation step times for each instance. Public GitHub catalogs resolve to one commit for consistent source reads. Private checkout files stay on the host. Other players receive the model name, primitive shapes and poses.

This interface supports autonomous models that supply their own dynamics. Player controls, contacts with built-in vehicles, and custom meshes are outside this version's contract.

## Run an optional home TURN relay

Install coturn, Caddy, Node.js 24 and OpenSSL on your relay machine. Use a name that points to a reachable public address and a browser-trusted TLS certificate for that name. A dynamic DNS name can work. Bind services to your LAN address and forward traffic from your router. The instructions use the paths in a portable archive. In the source tree, the credential service is `services/turn-credentials.mjs` and the sample configuration is under `services/home-relay/`. [coturn](https://github.com/coturn/coturn), [Caddy](https://caddyserver.com/docs/).

1. Generate a coturn shared secret and a separate invite. Keep the shared secret on the relay machine.

   ```sh
   umask 077
   export OCEAN_TURN_SECRET="$(openssl rand -hex 32)"
   export OCEAN_TURN_INVITE="$(openssl rand -hex 24)"
   export OCEAN_RELAY_HOST=relay.example.net
   export OCEAN_ORIGINS=https://game.example.net
   export OCEAN_TURN_URLS="turn:$OCEAN_RELAY_HOST:3478,turn:$OCEAN_RELAY_HOST:3478?transport=tcp,turns:$OCEAN_RELAY_HOST:5349?transport=tcp"
   sed "s/REPLACE_WITH_OCEAN_TURN_SECRET/$OCEAN_TURN_SECRET/" relay/turnserver.conf.example > "$HOME/ocean-turn.conf"
   ```

2. In `$HOME/ocean-turn.conf`, set the hostname, server and public IPs, and the certificate and key paths. If your machine has the public IP directly, use its address as the listening and relay IP and omit the NAT mapping. Forward TCP 80 and 443 for HTTPS and certificate provisioning, UDP and TCP 3478 for TURN, TCP 5349 for TURN/TLS, and UDP 49160–49223 for relay traffic. Keep TCP 8788 and 8789 private. Caddy can provision its HTTPS certificate. Give coturn its own certificate and renewal path, or let it read a securely managed copy of the same certificate.

3. Run each service in its own process with the environment from step 1. The credential service has no database.

   ```sh
   turnserver -c "$HOME/ocean-turn.conf"
   node relay/turn-credentials.mjs
   caddy run --config relay/Caddyfile --adapter caddyfile
   ```

4. Add `https://relay.example.net/ice/<OCEAN_TURN_INVITE>` to `turnProviders` in **Network settings** and share it privately with eligible players. Add all hosting origins players actually use to `OCEAN_ORIGINS`, separated by commas, including any localhost port they use. The invite authorizes credential issuance. It cannot generate TURN credentials offline. Avoid logging or publishing the invite URL. Rotating it stops new requests with the old invite. Issued credentials expire within an hour.

5. To use TURN/TLS on TCP 443, forward public TCP 443 on a second public IP to coturn's TLS listener, or move the credential HTTPS service to another reachable address or port. Use the resulting port in `OCEAN_TURN_URLS`. Raw TURN/TLS and HTTPS require distinct listeners. Write every `turns:` entry with the certificate's hostname, never an IP address: Firefox does not use a `turns:` address given as an IP, and the credential service refuses to start with one. Behind an HTTP proxy that allows only HTTPS ports, TURN/TLS on 443 is the relay path that works, in Chromium and Firefox. Some corporate proxies block TURN even on port 443.

The relay quotas cap active allocations and bandwidth, and the example denies access to local and reserved networks. The credential service limits request rates and concurrent handlers. A home behind carrier-grade NAT may need reachable IPv6, a public address from the ISP, or a different community relay. IPv6 deployments need an IPv6 coturn listener, matching firewall rules, and a certificate-valid address. Stop the local services whenever you want. Active sessions that depend on their allocations may disconnect. Established direct connections continue, and configured alternative providers can be used on a new connection attempt.

## Protocol and recovery boundaries

Open **Connection details** in the fleet controls to measure multiplayer payload bandwidth. The rolling sample shows WebRTC and local-tab traffic, plus the busiest actions by send rate, receive rate, and message count. WebRTC sends count once per destination. These are application payload bytes before transport headers and retransmissions. Keep the panel open on the host and on a guest to compare their load.

**Players & NPCs** and player nameplates show application round-trip ping. Connection details separates outgoing pose deadlines, WebRTC backpressure skips, and incoming deadlines. Vehicle poses are due every 100 ms and player anchors for MicroDuck and wildlife are due every 200 ms. The receiver allows half a period for jitter, then records how many update opportunities elapsed. The nearby warning uses the last reported position within 80 m. A deadline miss means a fresh position was unavailable in time. Sender stalls, receiver stalls, delayed delivery, and packet loss can all cause the same symptom. Ping measures a round trip and can remain low during a pose outage.

The **Performance timeline** counts skipped 30 Hz render slots and shows the physics reply deadline for the last two seconds. A physics batch has a 1× budget of 10 ms per centisecond of simulation advanced. Compare worker service with total round-trip time to distinguish compute cost from queueing and reply delivery. Multiplayer caps simulation scheduling at 1× and expires old step credit when the solver falls behind. **Save responsiveness log** exports raw timing, expired step counts, pose playback holds, and recent receive gaps for correlation between peers. Times in an export are local to that page and relative to its `timeOrigin`. The loopback `?stallMonitor=1` mode additionally forwards sampled local events to the development server.

- The WebRTC application identifier remains `pelagic-sailing-v1` for compatibility with existing copies of Ocean Web. Public fleet 1 uses `regatta`, and subsequent public fleets use `regatta/fleet/N`. Named identifiers and the password-based PBKDF2 derivation are in [fleet-directory.mjs](fleet-directory.mjs). Room names and channels are independent of the hosting origin. Private room channels use PBKDF2-SHA-256 with 310,000 rounds, salt `ocean-web/<room-id>` and a 256-bit output encoded as lowercase hex after `locked-`.
- Nostr carries transient directory and Trystero signaling events. Directory announcements are occupancy hints. The current elected host enforces an approximate ten-player cap using the existing moderation messages. Disconnected partitions can independently admit players.
- [fleet-room.mjs](fleet-room.mjs) exposes the same action interface to gameplay. Per-peer binary snapshots preserve their existing formats and latest-state-only delivery over BroadcastChannel or WebRTC data channels. The `sail-pose` action carries binary Float32 snapshots. A rigid vehicle starts with its kind (1 submarine, 2 drone, 3 cruiser, 4 Whaler), sender time in seconds, position XYZ and quaternion XYZW. Vehicle-specific controls extend that prefix. Sailboats use a 232-float rig packet, with sender time at index 215. Exact layouts and capability announcements are in the compiled viewer's `fleet.mjs`. Reliable actions such as `harbor-npcs`, `weather`, `sea-clock`, `race-finish` and `best-laps` retain their existing formats. TURN relays WebRTC's encrypted traffic.
- A replacement host retains the latest state it received. Unsynchronized events can be lost on abrupt departure. Peers report separately established room histories when they meet. A split within the same history can still choose one host's checkpoint when the partition heals. Two copies must support compatible action and snapshot formats.
- Peers advertise binary fish-school checkpoint support in their harbor hello. Supported links carry the packed school bytes alongside the usual harbor metadata. Older peers receive the base64 JSON checkpoint.
- Nearby Hobies exchange quantized rig-contact geometry when both peers support it. The packed message is 786 bytes at 0.625 mm geometry resolution. Older peers still receive the 1,568-byte Float32 representation. The host can request that traffic indirectly by running Hobie NPCs, whose collision solver also needs current nearby geometry.
- A Hobie also sends the shape of its mast and sails, as its solver has them, on the `sail-view` action: 286 bytes, with the mast at 0.625 mm resolution and the cloth at one byte a coordinate across each sail (about 3 cm at most), five times a second to boats within 40 m and once a second to boats within 400 m, whose players have announced on `view-format` that they read it. No other player is sent one, because the transport keeps every packet of an action its receiver has not registered. Another player's copy of the boat is drawn with that shape and moves evenly from the shape it shows to the next. The pose packet carries no rig, so the copy of a boat that sends no shape, from an older client, is drawn from the pose alone and its mast and sails do not match the boat it stands for. With `?mpdebug=1` the log says how many players the shape goes to.
- A secure WebSocket carrying gameplay, peer forwarding, and periodic migration of healthy TURN connections to direct ICE are future work. The optional WSS tracker handles signaling. If available networks block WebRTC entirely, including TURN over TCP/TLS, use a different permitted network. Network resumption triggers reannouncement. Browsers may discard a suspended tab and require it to rejoin.

## Scaling the fleet

The current fleet uses direct pose fanout and an elected host for NPCs and shared state. Full mesh is simple for the current ten-player limit, where each client maintains up to nine peer links. A large fleet can keep that pattern among nearby participants and use less frequent updates for distant observers. Hold membership through short boundary crossings and give approaching vehicles time to receive collision data before contact. Donnybrook's attention sets and Colyseus's interest-based replication support limiting the detailed updates to entities a client actually interacts with. [Donnybrook](https://www.microsoft.com/en-us/research/publication/donnybrook-enabling-large-scale-high-speed-peer-to-peer-games/), [Colyseus](https://static.usenix.org/event/nsdi06/tech/full_papers/bharambe/bharambe_html/index.html).

For larger rooms, a proposed extension is to assign one owner per NPC or interaction region, with a sequenced checkpoint and authority epoch on handoff. Keep weather and race decisions on the room host and keep discrete shared results on reliable actions. Render nearby poses from buffered snapshots and use measured inputs for physics. A partition can keep local movement available, while disputed shared outcomes need to wait for authority recovery if the room requires strict agreement. [Colyseus](https://static.usenix.org/event/nsdi06/tech/full_papers/bharambe/bharambe_html/index.html), [Gilbert and Lynch](https://groups.csail.mit.edu/tds/papers/Gilbert/Brewer6.pdf).

Keep the hot paths as compact fixed-layout binary. For the next reduction, measure bounds on the remaining 928-byte sail-pose fields, then quantize positions relative to a shared origin, pack flags, and send infrequently changing data separately. Independently decodable poses tolerate missed packets. An unordered, partially reliable WebRTC channel would let newer poses pass outdated ones in the transport, while ordered delivery remains appropriate for important events. The current latest-only guard skips updates in the application when a link is busy. [WebRTC Data Channels, RFC 8831](https://www.rfc-editor.org/rfc/rfc8831.html), [Snapshot Compression](https://github.com/mas-bandwidth/gafferongames/blob/main/content/post/snapshot_compression.md).

Protobuf is a possible fit for larger, infrequent control messages that benefit from schema evolution and generated cross-language bindings. Packed integer fields can be compact, and the quantization decision still determines the precision and data size. FlatBuffers and Cap'n Proto are useful for accessing complex structured buffers, with offsets or aligned words and pointers whose benefit is limited for these small fixed layouts. None changes link fanout, delivery deadlines, or relay reachability. [Protocol Buffers encoding](https://protobuf.dev/programming-guides/encoding/), [FlatBuffers internals](https://flatbuffers.dev/internals/), [Cap'n Proto encoding](https://capnproto.org/encoding.html).

GitHub Pages can serve the official build alongside mirrors and archived copies. The current protocol advertises support for optional packet formats. For a future incompatible change, version the room protocol itself, display the mismatch before joining, and keep the last compatible build available as a tagged archive. A release identifier helps identify a build during debugging. A peer's claimed release identifier provides no proof about the code it runs.

Casual rooms can check impossible movement, require valid mark order and gate crossings, and use host moderation. On a peer-owned simulator, a modified client can fabricate its own trajectory, and a dishonest host can fabricate shared results. A ranked fleet would need a trusted result authority or a replay protocol that independently verifies the relevant inputs, model, and outcomes. That can be an optional room policy while casual rooms keep running from static copies.

## Race courses

Open **Set course** in the race panel as the host or in solo play. Pick a preset and edit its mark positions, or choose **Custom sequence** to edit the full JSON definition. The editor turns the sequence into sailing instructions. Set the course to start a new countdown. The committee board and race panel show the course designation and mark order. The harbor chart shows the route and both lines.

Custom courses load an expanded physics model when selected. The fleet connection stays active during the brief model reload. The default triangular course uses the compact model.

```json
{
  "coordinates": [
    [22, -6.5],
    [-42, -6.5],
    [-10, -206.5],
    [15, -206.5]
  ],
  "sequence": [
    [2, "port"],
    [3, "port"],
    [1, 0]
  ]
}
```

Coordinates are `[east, north]` in metres and indices start at zero. Coordinates 0 and 1 are the starting pin and committee boat. A sequence entry such as `[2, "port"]` rounds buoy 2 counterclockwise. Use `"starboard"` for clockwise, or use the aliases `"ccw"` and `"cw"`. Two indices make a gate, and the last pair is the finish line. Order the ends so boats cross toward the left when looking from the first end toward the second. Repeat entries to sail extra legs. The current limit is eight buoys, including the pin, and 32 legs.

Presets supply their committee-board designations. For a custom sequence, add an optional `"designation": "LA1"`. Custom definitions use `X1` by default.

The host simulates the drifting anchored bodies and distributes their pose and velocity. Race scoring, local contact and the rendered course use those shared poses. Impact loads from a guest are calculated on the guest's boat. The host's buoy still responds to its own simulation forces. Course definitions survive host migration along with the fleet habitat. A new host may briefly show a different mooring position when its local simulation takes over.

Course designations follow the letter groups described by [Sail Canada](https://www.sailing.ca/course-diagrams/). The Olympic example uses `X2` because `O` denotes an outer trapezoid in that system.
