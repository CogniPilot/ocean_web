# Run a surviving copy of Ocean Web

Unpack the archive into an empty directory and start an ordinary static file server.

```sh
mkdir -p ocean-web
tar -xzf ocean-web-portable.tar.gz -C ocean-web
python3 -m http.server 8080 --bind 127.0.0.1 --directory ocean-web
```

Open [Ocean Web on localhost](http://127.0.0.1:8080/). The archive contains the viewer, bundled libraries and assets, and the compiled Rumoca vehicle and world runtimes. It can launch with the internet disconnected. Browsers require localhost or HTTPS for the cryptography used by multiplayer. The optional Electrode ground station is distributed separately. The drone can be flown from the simulator.

To share a copy over the internet, serve the extracted directory over HTTPS on any static host and preserve its folder structure. Configure the host to serve `.wasm` as `application/wasm`. Your copy can live at any origin and path. Localhost links and QR codes refer to the machine that opens them, so send other players a link to a copy they can reach.

Players with compatible copies can use the same room name on different sites. If the default signaling relays go away, use **Network settings** on each copy to import the same replacement configuration. The default configuration is in `network-config.json` next to the game. A host can edit it without rebuilding. A saved browser configuration takes precedence.

The archive contains the home TURN tools in `relay/`. See [Multiplayer recovery and home relays](MULTIPLAYER.md) for recovery instructions and the protocol.
