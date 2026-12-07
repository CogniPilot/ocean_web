# ocean_web

Sail a Pilothouse-inspired keelboat or a full-size Hobie 16, pilot an RDD2 drone, and explore the Yatush and Satil wrecks with a survey submarine. The browser steps precompiled Rumoca FMI 3 models and draws their outputs with Three.js. [Open the simulator](https://cognipilot.github.io/ocean_web/)

Medium and High keep waves, wakes, reflection and refraction. On touch devices they adjust rendering resolution under load. Rendering is capped at 30 FPS. The HUD reports frame rate and simulation speed separately. Use **Settings → Performance → Offline simulation speed** to request 1×, 1.5×, 2× or 10×. **Test frame rate** measures display cadence over 15 seconds, and **Test simulation headroom** measures how fast the physics can run. [Launch the Hobie on High](https://cognipilot.github.io/ocean_web/?boat=Hobie16&quality=high)

New sessions start with the selected vehicle or animal. Open **Settings → Spawn NPC** to add wildlife or a Hobie, sloop, cruiser, RDD2 or Piccard. The Hobie NPC times its approach to the fleet start, rounds the course marks and crosses the finish. Its completed laps appear in **Best laps** alongside player laps. In multiplayer, the host spawns the NPCs for the room. The other vessels follow automatic patrol routes. Each vessel has an orbit camera under **Camera**. The **Players & NPCs** panel shows names, models and racing NPCs’ progress. [Launch the cruiser](https://cognipilot.github.io/ocean_web/?control=motorboat&quality=fast) · [Fly the herring gull](https://cognipilot.github.io/ocean_web/?control=gull&quality=high)

To land the gull, push the right stick forward and glide into the water. It automatically switches to swimming. W paddles, A/D turns, and holding W and R together runs into takeoff. On touch screens, push the left stick forward to paddle and pull the right stick back to take off. The gull floats on the local wave surface and responds to local gusts in flight.

Choose **Piccard Sub** to explore the Yatush and Satil scans in manual control. **Start survey** engages waypoint guidance. **Take control** returns the helm to you, and **Resume survey** continues the route. Enable **Multiplayer** and share **Copy room link** to explore together, each in your own sub. [Launch the sub](https://cognipilot.github.io/ocean_web/?control=sub)

[Request tracker](TODO.md)

Multiplayer hosts can run their own Modelica models from a GitHub catalog or a local Git checkout. Other players see the host's live simulation, including players who join later. [Repository model guide and example](MULTIPLAYER.md#spawn-models-from-a-git-repository)

### Modelica sources and attribution

The root Nix flake pins the [Rumoca Library](https://github.com/CogniPilot/rumoca/tree/e588568d4a2d2d8ab4322b5fcadf3c3d2b0d3543/modelica/Rumoca) and exposes its Modelica source directory as `RUMOCA_LIBRARY` in the development shell. The Hobie race planner, shared control routines, harbor models and wind tunnel models use the library's Apache-2.0 code. The browser loads precompiled FMI modules from `viewer/fmi3` and `viewer/assets/yru-tunnel`.

The repository-model compiler uses the Apache-2.0 `@cognipilot/rumoca` npm distribution, version 0.11.0. The survey probe example and fleet catalog support are original contributions under this repository's license. [Rumoca source and license](https://github.com/CogniPilot/rumoca) · [Ocean Web license](LICENSE)

The tunnel's CAD, original pressure measurements, digitized curves and reconstructed facility geometry have separate provenance. See the [wind tunnel sources](assets-src/yru-tunnel/README.md), [asset notices](NOTICE) and [shared music and sound recording credits](https://github.com/CogniPilot/rumoca/blob/e588568d4a2d2d8ab4322b5fcadf3c3d2b0d3543/modelica/Rumoca/Worlds/Resources/Audio/README.md).

On the Hobie 16, the red port and green starboard bridle ribbons stream in the direction the apparent wind is going. A ribbon pointing aft means wind is coming over the bow. They hang down when the air is still relative to the boat. The main has two inspection windows and the jib has two. Each window has a telltale on both faces. The ribbons have five hinged segments that flutter under local apparent airflow and hang under gravity in light air. A lifting or reversing ribbon indicates possible separation. With sound enabled, the luffing sails audibly flutter. The sails have a satin woven finish, stitched batten pockets and clear inspection windows. Water is visible through the open-weave trampoline. The white fiberglass gelcoat and black anodized spars have separate lighting finishes.

Use **Settings → Sail trim → Mainsail outhaul** to move the Hobie’s main clew along the boom and change the loaded sail shape. The sailing compass shows boat speed over ground, the selected wind speed, and the bearing and distance to the next mark. In **Instruments**, **Wind display** selects apparent or true wind for the arrow and speed. **Detailed compass** adds heading, both wind readings and bow-relative wind angles. The Hobie defaults to apparent wind. **Physics view** under Settings works across vehicles. The sailboats show body and joint axes, mast stations, cloth nodes, full-length batten paths and wetted hull sections. The cruiser adds buoyancy strips, the Piccard shows thruster axes, measured loads and an optional 5 × 5 × 5 volume of mean water-current vectors, the RDD2 shows rotor axes, and the animals show the joints driven by the simulation.

Enable **Wave grids** to see the solver's sampled fields. On the Hobie, **Automatic** and **Pontoon water samples** show the 12 native Modelica water samples along each pontoon, including with wakes off. Choose **Local displacement wake** for the 25 cm near-hull grid and the nested 10 cm grid covering both spreading bow crests on the Hobie. **Surface height** samples the combined sea surface every 2 m, including analytic swell, wind sea and active wakes. **Automatic** shows this surface for vehicles without a dedicated water layer. For humpback and great white, **Automatic** and **Local displacement wake** show the local 64 × 64 Modelica wake lattice. Gold dots mark points that displace water. Choose **Wind sea** for the 2 m world grid, **Shared displacement wake** for the 1 m grid that drifts with the current, or **All fields** to inspect how they overlap. White dots show the surface elevations sampled by the hull sections. Enable **Collision shapes** in Settings to see the terrain and wreck contact meshes, landing targets, grounding probes and vessel contact geometry. **Inertia shapes** overlays an equivalent ellipsoid for a complete mass tensor and colored rings for individual moments. Press **M** or tap **Map** for a north-up chart with the island, course, players and spawned NPCs. The chart sits in the lower-right corner and stays available while you sail.

Local MicroDucks, Hobie rigs, and the boardwalk cocktail publish contact shapes through the [model contact registry](viewer/model-contacts.mjs). A model provides its rigid frame, broad-phase center and radius, and the spheres or capsules from its physics model. Register the shapes when attaching to a scene and unregister them on removal. Each receiving physics worker uses its most recent neighbor poses. The MicroDuck obstacle solver accepts up to six nearby capsules per update.

The Hobie opens in **Orbit**. Choose **Camera → Skipper** to ride with its movable ballast. The eye stays just above the marker as the ballast shifts on deck or out on the trapeze, and the horizon stays level as the hull heels. Drag or swipe to look around. Right-drag to pan, and scroll or pinch to zoom in any 3D view. **Settings → Crew & ballast → Ballast marker** toggles the sphere marking the movable ballast’s center of mass. The red no-go sector stays centered on the local true wind when you switch the wind pointer. [Skipper view](https://cognipilot.github.io/ocean_web/?boat=Hobie16&view=ballast)

On the Hobie, **↑/↓** move crew ballast forward/aft and **←/→** move it to port/starboard. Tap for a 5 cm step or hold to keep moving. The first arrow takes over from automatic ballast at the crew’s current position. Recheck **Auto ballast** to resume automatic trim. **R/F** ease/haul the selected jib sheet, **T/G** ease/haul the main traveler, and **Q/E** move the jib travelers inboard/outboard. A manual adjustment takes over from its automatic trim setting. While steering by hand, press **C** or tap **Ease traveler** to release the main traveler.

On a phone, the Hobie keeps the rudder and mainsheet above the toolbar. Tap **Trim** for jib sheet, travelers, crew ballast, and trim assists. Tap the **Race** clock for results and **Menu** for settings and instruments. On wider desktop views, **Crew & trim** opens beside the rudder. The rudder holds its setting when released and offers finer steering around center. Its handle goes from white to red as rudder side load rises. Drag the jib sheet toward either side to load that clew tackle, or center it to slack both sheets. Turn on **Auto jib** to hand it back to automatic trim.

Multiplayer sailing uses panel aerodynamics. Under the room settings, the host can allow automatic sail trim and helm autopilot independently.

**Auto ballast** starts enabled on the Hobie. It shifts crew weight windward as the rig loads up. Under sustained load, it can move the weight to the trapeze stance, 2.10 m from the centerline on either side. It also moves fore and aft to trim against the local wave face and shifts aft as the foredeck runs low on clearance. After a side capsize, Auto ballast eases both sheets and shifts the simulated crew onto the lower hull to lean out on the righting line. Gravity on the displaced crew supplies the righting moment.

The default **Swell** has a 30.48 m wavelength and a 0.65 m crest-to-trough height. **Steep swell** uses the same wavelength and a 1.2 m crest-to-trough height. **Long swell** has a 60.96 m primary wavelength and a 3.4 m crest-to-trough height. At 21.4 kn, its directional wind sea has a significant wave height of 0.47 m and a peak period of 5.2 s. The Hobie can catch a following wave as the pressure on its immersed hull accelerates it down the face.

With sound enabled, simulated water motion near the listener drives the surface wash. Slow hull motion adds close gurgles and lapping.

### Piccard optical frames

Select Piccard and open **Optical camera** in the sensor panel to enable the forward 320 × 238 RGB view. It keeps the same lens and mounting in FPV and external views and updates at up to five images per wall-clock second. Computer vision consumers can subscribe to the canvas in the running page.

```js
document.querySelector('#subOptical').open = true;
document.querySelector('#sensorCam').addEventListener('piccard-optical-frame', ({detail}) => {
  const {simulationTime, image} = detail;
  // image is top-down RGBA ImageData. Copy image.data to keep a frame after this callback.
});
```

The Modelica estimator uses its own 36 × 24 grayscale observation at survey ticks. Opening the RGB feed is independent of sonar and of the estimator's acquisition schedule.

### MicroDuck on the island

Select **MicroDuck** to start on the boardwalk. Follow the wooden footbridge onto the island helipad. Press **W/S** to walk, **A/D** to turn, **C** to sit or stand, **Q/E** to kick left or right, and **Space** to open the mouth. Hold **Shift** to double the walking and turning commands. Footstep sounds follow the simulated sole loads and the surface under each foot. After a fall on land, the duck attempts to stand on feet or skates. If it stalls, it rests briefly and retries in place. Press **C** to retry getting up. Use **Menu → Respawn** to choose a new starting point. Press **Z** while upright to put on or take off roller skates where you stand. The skate wheels have an estimated viscous bearing loss that slows an unloaded wheel to about 37% of its spin rate in one second.

Select **Controls → Singing mode → Pollen chorale**. A lone caller sings a solo while listening for other ducks. In **Settings → Spawn NPC**, select **MicroDuck** as the NPC model and press **Spawn NPC** for each of up to three patrols. The nearby camera hears each voice through **Settings → Audio → Sound effects volume**. Patrols within earshot approach along the boardwalk, sit by the singer, and join the current part of the song. Turn singing off to release the patrols. Fleet members hear the same performance and can join with their own MicroDuck. The ducks elect a conductor, seat the four parts by vocal register, and use a silent count-in before playing Pollen Robotics’ *Duck Strut* or *Wistful*. [Score, voice synthesis and timing](models/Microduck/Resources/chorale/SOURCE.md)

Select **Controls → Call RDD2 taxi** on the MicroDuck. Its chirp requests a pickup from a nearby drone. Stop on the boardwalk and tap **Grab rope** or press **Space**. The drone lowers a narrow crossbar across the duck’s approach, at the height where its beak closes during Pollen’s existing ground-pick. The duck completes that motion before adjusting its neck for the ride. Press **Space** again or tap **Open beak** to let go. The patrol can also spot a duck below it and offer a ride to the race committee boat. [Pollen Robotics ground-pick policy](https://huggingface.co/pollen-robotics/microduck-policies/blob/236d1835b03ac7b45d962efbf2fe3a6940206112/manifest.json)

Six tension-only cable elements respond to wind, gravity and passenger load. The force acts at the beak and loads the articulated neck. Estimated grip uses the simulated servo’s 0.346 N·m/A, a 1 A current limit, a 30 mm lever arm and an assumed pad friction coefficient of 0.55. A pull toward the throat increases the model’s holding capacity. Pollen publishes motor settings and jaw travel. A measured pull-out force for the assembled beak is still needed to validate this estimate. Rotor audio follows the guided aircraft’s estimated collective thrust. Water entry uses estimated displacement and drag. The Duck1 taxi chirp and ground-pick policy are by Pollen Robotics, distributed under Apache 2.0. [Motor settings](https://github.com/pollen-robotics/microduck/blob/main/duck-control/src/model.rs) · [Duck1 sound](https://huggingface.co/spaces/pollen-robotics/microduck-simulator/tree/efedf47f4d4ae52d17ad2e108a5b8795d41537a3/app/public/assets/voices/duck1)

To accompany music, select **Controls → Singing mode → Singalong** and play a track on the **Radio**. The duck can also hear the cruiser’s cabin radio when nearby. Each duck measures the playing audio, estimates a major or minor key from three seconds of pitch-class history, and sings one part of a four-note chord with Pollen’s voice synthesizer. Under **Instruments → MicroDuck sensors**, **Musical key** shows the current estimate and its profile correlation. Quiet audio and spectra without a clear tonal pattern leave the singer listening. [Key-profile method](https://doi.org/10.1037/0033-295X.89.4.334)

The same panel shows what the duck hears and an 8 × 8 grid of head-mounted ranges in metres. The top-left cell looks up and left. A dash marks a missing return. The grid follows the head pose, samples nearby scene surfaces at up to 15 Hz and includes the duck’s own beak. The microphone measures music and other ducks with a distance-dependent gain on nearby sources. Its level detector identifies short noises and longer voice-like events by duration. [Pollen head sensor](https://github.com/pollen-robotics/microduck/tree/600d1236da80cde78352cdf07cb6efb3da3f2020/tof) · [Microphone event detector](https://github.com/pollen-robotics/microduck/blob/600d1236da80cde78352cdf07cb6efb3da3f2020/pet-detect/src/worker.rs) · [Modelica inputs and eFMI export](MODEL-SOURCES.md#microduck-perception-and-accompaniment)

Use **Controls → MicroDuck actuators** to choose the Pollen browser position servos or the electrical servos with battery sag and winding heating. Changing the actuator preserves the robot’s location, heading, and choice of feet or skates. Both modes run the same walking policy. [Physical measurements and model comparison](PERFORMANCE.md#microduck-actuators-and-physical-recordings)

Enable **Collision shapes** to inspect the walking robot. Green outlines show the fitted Pollen meshes that support the feet, shins, hips, battery and head on the ground. Amber outlines show the capsules Ocean uses for collisions between links and with island obstacles. They follow the eight bodies with active collision geometry in Pollen’s walking model, including both hip-roll links. The skates have their own wheel contacts.

## Combined simulation component

The simulation must produce the same trajectory from the same initial state, seed, and inputs applied at the same simulation times. Host speed may change how long a run takes. It must never choose the model's step times, skip a sensor observation that feeds the model, or change the order of events. Capture control-affecting camera and range data from the committed pose at the sensor's simulation timestamp. Wait for the observation before advancing past that timestamp. The display may present fewer frames when the renderer falls behind.

The startup picker loads one Rumoca component for the selected vehicle. Each component includes the shared sea, wind and race infrastructure. The default keyboard layout is **WASD + Q/E + R/F** across the model picker and the ONR basin. A/D turns left/right on every vehicle. W/S controls its primary drive or sail trim. Select **WASD + arrows (Mode 2)** to use transmitter controls. The browser remembers the choice. Tap **Reset** to restart the local simulation from the current vehicle’s starting conditions. Vehicle changes through **Vehicle** start a fresh session and retain the room when multiplayer is active. The boats, drone and Piccard start in Manual. On Piccard, **Start survey** selects the nearer wreck. Returning to manual pauses the circuit. Resuming at the same wreck continues the current waypoint. [Launch the Hobie](https://cognipilot.github.io/ocean_web/?boat=Hobie16)

The coupled development scene uses one FMI 3 LS-WASM component for the Hobie, RDD2, submarine, wave field and onboard perception. Use it to switch between vehicles with their local states preserved or to try the wreck survey with the drone following overhead. In an FMI host, set `sailingManual`, `subManual` and `flightManual` to 1 for manual control or 0 for automatic control. [Open the coupled scene](https://cognipilot.github.io/ocean_web/?runtime=world) · [Open the coupled wreck survey](https://cognipilot.github.io/ocean_web/?runtime=world&demo=wreck&view=fpv) · [Download OceanWorld.fmu](https://cognipilot.github.io/ocean_web/fmi3/OceanWorld.fmu)

The playable models use FMI 3 Co-Simulation in both the direct WebAssembly and LS-WASM runtimes. When the camera follows a controllable NPC drone, the viewer prepares a flight FMU in the background. The patrol retains control until the receiving FMU has accepted the latest position, attitude, linear velocity and angular velocity. The receiving FMU stays at its initial communication point until takeover.

Hold **Tab** with the simulation focused to see the name, model, and controller above other players and NPCs. In multiplayer you can also toggle nameplates with **Players**.

Prepare the browser component with `node scripts/prepare-world-runtime.mjs` and run `node scripts/check-world-survey.mjs --clearance` to check the Yatush circuit, forward travel and hull clearance. Add `--satil` to start at Satil and check its separate circuit. Each visits eight stations around the selected wreck, then returns to its first station. The clearance check samples a 0.8 m sphere enclosing the submarine at 20 Hz. It reports the minimum margin against each collision scan and the seabed in metres. Add `--follow` with the combined OceanWorld runtime to engage the drone escort.

The Pages build also serves a dedicated simulation worker at `world/ocean-world-worker.mjs`. From a same-origin page, open a module worker, bind input and observation names once, then send fixed-step requests. Entire arrays such as `waves.height` and `subPilot` bind by name. The opening reply includes their shapes, offsets and lengths in FMI row-major order. Replies echo the request ID and contain simulation time and a transferable Float64Array. This example advances the world through one navigation update.

```js
const world = new Worker('./world/ocean-world-worker.mjs', {type: 'module'});
world.onmessage = ({data}) => console.log(data);
world.postMessage({
  id: 1, type: 'open', inputs: ['subPilot[1]'],
  outputs: ['boat.east', 'sub.position[1]', 'drone.position[3]', 'estimate[1]']
});
world.postMessage({id: 2, type: 'advance', steps: 21, values: Float64Array.of(0.7)});
```

## Live policy training

Open **Model training** on the landing screen or in **Controls**. Select a model, set the instance count, and choose the physics and policy-update devices independently. CPU physics runs the shipped Rumoca FMU in the browser. WebGPU can run the optimizer in a compatible browser. GPU physics requires the CUDA training service to serve the matching plant. Live paths show each rollout in metres and the reward chart compares the candidate with the best validated policy. **Use in simulation** applies the selected checkpoint to that model on this browser. **Restore default policy** returns control to its normal controller. [CUDA service setup](tools/fmi-cuda-batch/README.md)

**Import policies** accepts checkpoint files for any trainable model. Imported policies and the best checkpoint from each run stay in that browser's **Saved policy** list. Choose one to resume training, apply it in the simulation, or export it for another device. The great white's **Swim controller** menu also offers deterministic cruise and the shipped RL policy. Select a saved Hobie policy when spawning a competitor to race it against another policy or a built-in controller.

For sailing, the policy observes true and apparent wind speed and signed wind angles, course error, boat motion, heel and sheet payout. The Hobie 16 can steer, trim the mainsheet and jib sheet, adjust both travelers, downhaul, outhaul and jib halyard, and move the crew fore/aft and across the boat. The sloop can steer, trim its shared sheet winch and adjust the vang. After applying a checkpoint, open **Settings → Sail trim → Policy point of sail** and choose a target on either tack. The initial setting holds the signed wind angle from when the policy took the helm.

## Live build status

The **Room name** field defaults to `regatta`. Open **Settings → Multiplayer**, enter a name, and turn on **Multiplayer** to join that room. Editing the name while connected moves you to the new room. **Copy room link** and **Show room QR** invite another player to that room. On a phone, scan the code with the camera. Invite links point to the current copy. A phone needs its own reachable HTTPS copy for remote play. Press **Enter** or tap **Chat** to open room chat. Press **Enter** to send or **Escape** to return to sailing. The **Players & NPCs** roster identifies the host. In the Multiplayer pane, the host can **Transfer host** to another player or **Restart countdown** to schedule the next fleet start five minutes out. Current NPCs and recorded lap times carry over during transfer. Every harbor racer has a heading-up compass with a pink pointer, true bearing and range to its next gate or mark. The countdown follows the race committee clock. After the signal, the compass shows elapsed race time and leg progress. **Settings → View & diagnostics → Forces** shows loads at their hull or rig attachment points. The committee flag and island palms respond to the wind field at their locations.

The game defaults to decentralized rooms. The elected host maintains an approximate ten-player limit, and the server list shows occupancy announced by peers. The participating browsers continue running their own physics and pick a new host when the current one leaves. Configure replacements from **Network settings**. See [Multiplayer recovery and home relays](MULTIPLAYER.md).

The published game tries a direct WebRTC connection first and uses its configured TURN provider if peers need a relay. In **Network settings**, `turnProviders` selects your own providers and `allowRelayFallback: false` disables TURN. The optional legacy lobby still uses `useLegacyServices`. For a separate Pages deployment, set the `OCEAN_TURN_ENDPOINT` repository variable to your TURN credential endpoint. The included Metered Worker uses server-side configuration. [Metered credential endpoint](services/metered-turn.mjs)

Save the `ocean-web-portable` artifact from the Pages workflow to distribute the complete game independently. To package it locally with the standard Pages build dependencies, run `cargo xtask package-portable`. See [local launch instructions](PORTABLE.md).

The [Multiplayer browsers workflow](.github/workflows/multiplayer.yml) uses Chromium, Firefox, and WebKit. It verifies named room discovery with only one signaling relay reachable, sends binary packets between independent browsers, and checks departure. Its Linux Chromium run checks that direct peers connect without requesting credentials and that peers fall back to TURN/TCP when direct candidates are disabled.

To smoke-test a running Pages-compatible preview, install the workflow's Playwright and WebSocket dependencies, then run:

```sh
OCEAN_TEST_PAGE_URL=http://127.0.0.1:8074/ node scripts/check-fleet-browser.cjs chromium
```

This opens three independent browser profiles and tests hosting, joining from the server list, and joining from a copied invitation. It uses a local signaling fixture.

Select **Vehicle → RDD2 drone** to fly, or open `?control=drone`. Manual flight starts in **Position hold** with the WASD layout. R/F controls throttle or climb and descent in position hold. A/D controls yaw, W/S controls pitch or forward/back, and Q/E controls roll or strafe. Acro switches to **Mode 2**, with W/S for throttle and the arrows for pitch and roll. Leaving Acro restores the previous layout. Press **Z** to cycle flight modes, **X** to toggle the aircraft lights, **Shift+C** to arm or disarm, and **P** to pause or resume. With sound enabled, each propeller has a blade-pass tone driven by its simulated rotor speed. Holding a direction progressively increases the stick command. Select **Race autopilot** in the RDD2 or **Engage race autopilot** in the Hobie to fly or sail the scored regatta.

The drone compass shows heading, the next course target and estimated true wind speed and direction. The controller predicts position, velocity and accelerometer bias at 50 Hz from simulated inertial measurements, then corrects them with 10 Hz simulated GNSS fixes. Attitude propagates from the launch pose using the gyroscope. A separate filter estimates horizontal wind from drag inferred by the accelerometer and rotor speeds. Enable **Settings → Drone covariance** to see the one-standard-deviation uncertainty for position, velocity and horizontal wind.

The live page runs the Pilothouse-inspired sloop and full-size Hobie 16 as Rumoca FMI 3 WebAssembly modules. The race committee runs rolling five-minute UTC starts. The launch and all three inflatable marks drift under wind, current and contact loads until their anchor lines draw tight. The launch swings about its bow fairlead and samples waves at four points on the hull. Each line has a fixed seabed attachment, a paid-out length, axial stiffness and damping. Start upwind between the committee flag and orange pin. The line is initially laid 64 m long, perpendicular to the prevailing wind. Scoring follows the moving endpoints. Both sailboats start 14 m downwind of it. The Hobie starts on a beam reach, parallel to the line in the default wind. Sail 200 m to the windward mark, reach 200 m to the second mark, then return 200 m to finish across the line from the course side. Round each mark to port through its outside scoring gate. Enable **Wind & signals** for apparent-wind audio and a synthesized start signal. **Multiplayer** joins the selected room. Use `?room=NAME` to prefill the room or `?room=NAME&join=1` to join it directly. Tabs in the same browser profile and site also connect directly over BroadcastChannel. Across devices, participating browsers discover one another via public Nostr relays and exchange boat states over WebRTC. Choose a vehicle when opening the page or a room link. Changing **Control** opens a fresh simulation for that vehicle. A room can include any mix of supported vehicles. To join directly as a drone pilot, open `?room=harbor&join=1&control=drone&view=fpv`; a skipper can use `?room=harbor&join=1&control=boat` and a submarine pilot can use `?room=harbor&join=1&control=sub&view=fpv`. Each window runs one locally selected Rumoca component for its vehicle, wind, sea and race infrastructure. Peers send snapshots used for rendering and physics inputs such as sailboat contact and wind shadow. The drone uses nearby player and NPC vessel poses and velocities for landing contact. The locally simulated committee launch, coupled sailboat and active encounter cruiser receive the corresponding landing forces and moments. Open with `?runtime=world` to run the coupled three-vehicle development scene. Peer hull contact uses compliant contact sections and each browser's most recent peer snapshot. Delay affects contact timing. Rendering peers uses a separate camera layer.

Both motorboats have a bow anchor in **Controls → Throttle, lights & deck equipment**. Press **C** to lower or retrieve it. After the anchor reaches the seabed, back away gently to take up the rode and set the flukes. The panel reports the amount of rode paid out and its tension. The Modelica model assumes a sand bottom. The anchor can drag under excess load or break free under an upward pull. Hull guides route the rode outside the gunwale when it trails astern, and the windlass brake slips under a high load.


The sailing camera orbits through the surface. **Waterline** straddles it and **Under hull** shows the immersed foils. The Hobie integrates displacement and loads at 12 panels per hull. Adjacent panels are summed into six source bands per hull for the near wake and the 64 × 64 Fourier grid covering 64 m in each direction. Each Fourier source contributes its displaced volume at its subcell position. Finite depth sets the gravity-wave dispersion. The inverse FFT gives both the visible wake and the incoming peer wake. The hull samples the incident sea and wakes from other vessels for buoyancy. Its own radiated wake acts through wave resistance and yaw torque integrated over the displacement spectrum. The periodic domain moves with the surface residual current. Every browser in a room uses the same sea clock to position that domain, including when players join at different times. The near-bow pressure patch uses the wet forward sections to raise a crest on either shoulder of each Hobie hull. Its breaking estimate sets the foam coverage on the moving surface and the flow emitted as spray. Stern foam depends on water displaced by the wet aft sections and through-water speed. The spectral solver describes the broad wake shape. The separate HullWake model retains the earlier 14.4 m finite-difference comparison case.

Foil forces use local angular velocity, wave orbital motion, wet span, aspect ratio and induced drag. Hull viscous resistance uses the immersed skin and the ITTC-1957 correlation above the transition Reynolds number. The laminar-to-turbulent transition, form factor and foil coefficients are assumptions. Speed, leeway, turning radius and wave resistance still require validation against measured data for each hull. [ITTC resistance procedure](https://www.ittc.info/media/1575/75-02-02-01.pdf)

The GitHub Pages workflow packages the viewer and generates a browser host from the released LS-WASM archive. Use the development shell for the same integrated build locally.

```sh
nix develop
git clone https://github.com/CogniPilot/microduck_web .deps/microduck_web
git -C .deps/microduck_web checkout f567b8c452d5c759436a568ffad5632dc1046916
npm install --prefix .deps/ocean-component --no-save @bytecodealliance/jco-transpile@0.23.0
cargo xtask package-pages build/pages --world
cargo xtask serve
```

On an existing checkout, reuse the pinned microduck_web dependency. Open `http://127.0.0.1:8074/?runtime=world` for the integrated scene. The combined browser worker advances the vehicle plants and samples the submarine navigation sensors.

## Run

```sh
nix develop
cargo xtask serve
```

Open **http://127.0.0.1:8074**. The launcher serves the packaged viewer when available. If Rust and Node.js are already installed, run the xtask directly. The prebuilt simulator requires a WebGL2 browser with WebAssembly. Use `cargo xtask serve viewer` to serve the split-runtime development viewer.

Select **Sub: Piccard**, then open **Settings → Sub control mode**. Piccard starts in manual **Position hold**. In the WASD layout, W/S commands forward or reverse speed, Q/E or the horizontal arrows command port or starboard speed, and R/F commands rise or dive speed. A/D controls yaw independently. Releasing horizontal or vertical translation captures the corresponding measured position. The controller uses bottom-track DVL velocity, pressure and its current estimate to hold station, banking automatically to produce lateral thrust. **Auto level** commands pitch and roll angles and levels the sub when you release the attitude controls. **Acro** commands body rotation rates. Both attitude modes give the pilot direct heave control.

The same three modes are available with either keyboard layout and the touch sticks. In Position hold, W/S move forward and backward with the WASD layout, R/F rise and dive, and A/D yaw. With the transmitter layout, ↑/↓ move forward and backward and W/S rise and dive. V changes camera, Z toggles the lamp, X toggles the sonar map, and C shows the DVL rays. The survey button engages the wreck survey independently of the manual control mode.

Enable **DVL rays** under **Onboard sensors** to visualize the beams in **Orbit**. They move with the transducer, and amber dots indicate the measured slant ranges. The sensor panel shows forward color video, an amber range–bearing image and four DVL slant ranges with bottom-lock status. The underwater color preview has synthetic shot and read noise. The navigation model generates its own grayscale measurements. Press **Z** or tap **Lamp (Z)** to toggle the external lamp. In FPV the preview copies the current color frame. Orbit uses a separate forward camera at up to 5 Hz while the panel is open.

On the Sea Ray Sundancer 320, open **Argos 350 · 3D imaging sonar**. The simulated
unit has 100, 200, and 350 m slant-range settings, a 90° horizontal fan, and
an 18 kn operating rating. The perspective view links adjacent sonar returns
into seabed and structure surfaces. Tap a return to read its range, bearing,
and depth below the transducer. The north-up harbor chart shows the simulated
shoreline, depths in metres at mean sea level, the wreck, and the boat's
current sonar coverage. **Fit sonar range** changes the chart scale to show
the full fan. Choose **Sonar** or **Chart** on a narrow screen. Both views
also appear at the helm.

Hold **W** or **S** for forward or reverse throttle. The lever returns to
neutral when you release the key or touch control. Hold **Shift** for full throttle. Each motorboat cranks for one second and shuts off after ten seconds in neutral. The control panel shows fuel use and has a manual bilge pump. The searchlight and
underwater lights start off. Toggle them with **Z** and **X** or the
corresponding controls.

Both motorboats share Modelica bow pressure and stern foam calculations driven by each hull's geometry and motion. The Sundancer's two steerable drives sample immersion separately. The Whaler's foam reserve allows the boat to float when swamped, including after a rollover. Both show the simulated fuel level and bilge flow. [Sundancer simulation and benchmark](CRUISER-PROPULSION.md)

The bow transducer samples 231 beams down to 60° below horizontal, with
shallower beams at longer ranges. It intersects the wreck, shoreline and
seafloor, and tests line of sight to fish, sharks and whales. It updates up
to 2.5 times per second while the sonar or helm is visible, or at night when
sound is enabled or another player is present. A qualifying cluster or large
animal can trigger an audible alert. Run
`node scripts/check-cruiser-imaging-sonar.mjs` to check the coverage and returns.

## Piccard survey sensors and SLAM

The interior route follows the passages of the wreck lying on its side. The sub then ascends outside the stern, passes over the upper hull and returns to the stern at depth. Station arrival uses the onboard horizontal estimate and measured pressure.

| Reference instrument | Representation in the simulator |
| --- | --- |
| Blue Robotics Low-Light HD USB Camera, Sony IMX322/323, 80° horizontal and 64° vertical lens, up to 1080p30 | The pilot sees a color scene through the bow viewport. Navigation uses a 36 × 24 grayscale pinhole image covering the nominal lens aperture at 5 Hz. The raycaster uses illustrative lighting and texture. The color image and measured pixels are generated separately. [Camera specifications](https://bluerobotics.com/store/sensors-cameras/cameras/cam-usb-low-light-r1/) |
| QYSEA M750d, 750 kHz wide mode, 130° × 20° aperture | 65 azimuth samples and 15 elevation samples populate 128 slant-range bins out to 18 m. Echo strength includes occlusion, grazing angle, spreading across range bins and synthetic speckle. Only range and bearing enter registration. The 5 Hz scan rate and reduced resolution are simulation settings. [M750d specifications](https://fr.store.qysea.com/m750d-imaging-sonar.html) |
| Water Linked A50 Standard, 1 MHz, four Janus beams tilted 22.5° | Each beam intersects the wreck or seabed independently. The model projects body translation and mount rotation onto each beam, quantizes velocity to 0.1 mm/s and rejects overspeed or missing returns. It applies an assumed +0.6% scale bias and bounded 0.009 m/s noise. The project uses a fixed 5 Hz sensor clock. Real ping rate varies with altitude, and the upper 35–50 m of the altitude range depends on acoustic conditions. [A50 datasheet](https://waterlinked.com/datasheets/dvl-a50) and [output protocol](https://docs.waterlinked.com/dvl/dvl-json-protocol/) |

These are reference instruments. Piccard mounting offsets, water attenuation, bottom reflectivity and noise need calibration from hardware logs.

### Using the estimator with real measurements

`Wreck.SurveySLAM` exports the same Modelica sonar registration, visual feature matching, pressure/DVL/inertial odometry and keyframe loop-closure code used by the survey. Its FMI inputs are measurements. Its outputs include estimated ENU position, heading, roll/pitch, keyframes and accepted loop closures. Scan alignment estimates horizontal displacement and yaw. Depth comes from pressure and leveling from the IMU. Echo elevation remains ambiguous within the vertical sonar fan. The renderer draws the stored echoes as Gaussian splats.

The packaged `viewer/fmi3/Wreck_SurveySLAM.fmu` contains generated FMI 3 C sources. On Linux x86_64 or aarch64, build the shared library for the host with `node scripts/build-survey-slam-native.mjs viewer/fmi3/Wreck_SurveySLAM.fmu build/PiccardSurveySLAM-linux.fmu`. The builder accepts `--headers` for an installed FMI 3 C header directory and `CC` for the native compiler.

Initialize the FMU in a stationary, level cradle with the local X axis aligned with initial heading. Set `initialPosition` in local ENU metres and `pressureDatum` to the local ENU height of the reference water surface. Supply gauge pressure in Pa, specific force in m/s² including +g upright and angular rate in rad/s, both in forward/port/up coordinates. Resample synchronized measurements onto the 0.2 s estimator clock. Supply DVL radial velocities positive along the outward beam for instrument motion, with zero range for an invalid return. Supply 49 slant ranges across the fan in increasing port bearing and a rectified, row-major grayscale frame. Mark missing optical or sonar frames invalid. The hardware host must supply calibrated extrinsics, time alignment, measured density or pressure normalization and initial alignment. Initialize with the first synchronized sensor packet while stationary, then provide one packet per 0.2 s. The estimator retains up to 48 keyframes. Simulation and replay exercise the algorithm; independent wet-test logs are needed to measure field accuracy.

## Ocean and sub

The combined build targets Rumoca FMI 3 co-simulation. Body coordinates are forward, port and up. World coordinates are east, north and up. Both the wreck geometry and the trajectory use metres.

* `Marine.Environment.SpectralSea` constructs a directional JONSWAP-shaped wind sea on a 64 m periodic domain, with finite-depth dispersion, seeded random amplitudes and phases, a crossing swell, and fetch-dependent significant wave height. A separable 32 × 32 inverse radix-two FFT reconstructs the surface every 0.2 s. The plant evaluates the same Fourier modes at the vehicle for pressure and three-axis orbital velocity. This avoids interpolating an entire underwater volume. The renderer interpolates successive FMU tiles and adds short visual ripples, reflections, refraction, crest foam, shoreline foam and a yacht wake.
* `Wreck/package.mo` combines a depth-interpolated residual current, a semidiurnal tidal constituent and near-surface wind drift. Positive depth in `Ocean.profile` is below mean sea level. Each row holds depth in metres and the east/north residual velocities in m/s. Replace the example profile with site measurements, order rows by increasing depth, and set the tide coefficients independently. Subtract constituents already present in measurements before adding them separately.
* MultiBodyLie supplies six-degree-of-freedom rigid-body dynamics. Forces include displaced-water buoyancy with a centre-of-buoyancy offset, changing fore/aft tank weights and trim moments, axis-specific effective translational mass and water-relative drag. Both piston tanks have a finite volume, pump lag and pressure-dependent emptying rate. Two axial thrusters and four vertical thrusters have force limits and first-order response. The manual controllers, thruster allocation and immersion-scaled thrust run in Modelica. Propeller RPM is estimated from shaft demand and a static thrust coefficient. A pressure- and tip-speed-based inception model drives the cavitation bubble emitters. These coefficients are illustrative.

* Yatush and Satil use registered photogrammetry and a reconstructed lower hull. The browser selects nearby facets from each collision mesh. Modelica computes the contact forces and moments where Piccard’s hull, frame and motor guards approach these facets. The triangulated harbor bed supplies independent bottom contact.
* The 5 Hz sensor exchange uses four downward-looking DVL beams, a forward imaging sonar with a 130° horizontal fan and 20° vertical aperture tilted 6° down, a 36 × 24 raycast navigation camera, a pressure sensor and inertial measurements. The Modelica sensor traverses a 0.24 m voxelization of both collision scans, generated by `scripts/wreck-solids.mjs`. Occupied cells conservatively include source facets, so grazing beams can return early near silhouettes and openings. Sensor outputs include slant ranges, signed beam velocities, sonar returns, pressure, angular rates, specific force and image-patch measurements. The navigation front end matches sonar scans against cells accumulated from prior measurements. It tracks a camera patch by its brightness pattern. Modelica uses upstream FAST corner scoring to gate the visual angular-rate estimate and upstream pose-edge residuals to combine the scan match with DVL and gyro odometry. Pressure closes the depth loop and accelerometers help level the vehicle.
* The sonar integrates 15 elevation samples into 128 slant-range bins at each of 65 bearings. The display shows the same ping used to extract the strongest range returns for navigation. Each keyframe stores 48 selected returns projected onto the centre of the vertical aperture. Their elevation is uncertain. Fan registration corrects horizontal position and yaw. The four downward DVL beams provide measured 3D landmarks when bottom lock is valid. DVL velocity propagates height, pressure updates depth, and overlapping DVL footprints on a locally planar surface constrain vertical drift. The map displays those landmarks as white points. The navigation filter receives the integrated three-axis gyro increments over each 0.2 s acquisition interval. This preserves rotation through the tight turns between passages.

The [wreck navigation review](NAVIGATION.md) covers the current estimator, field-tested alternatives, and validation for real sensors.

### Sensor vector

| Plant input lanes (one-based) | Measurement or derived observation |
|---|---|
| 1–4, 5–8 | DVL radial velocities in m/s, slant ranges in m. A zero range marks an invalid beam. |
| 9–57 | Horizontal sonar fan slant ranges, 18 m maximum. Zero denotes no usable echo. |
| 58–59 | Yaw gyro in rad/s, gauge pressure in Pa. |
| 60–63 | Scan-matched east, north, yaw and DVL lock. |
| 64–67 | DVL surge/sway, mapped cells, valid sonar returns. |
| 68–85 | Sixteen FAST-circle intensity differences, tracked angular rate, patch-valid flag. |
| 86–91 | Accelerometer specific force and three-axis gyro. |

## Sailboat

`viewer/board/Sailboat.mo` runs the dynamics and autopilot in the precompiled **Rumoca FMI 3** WebAssembly module. The waypoint coordinates, no-go angle and cross-track switching band are in the Modelica source. A leg advances inside a 2.5 m capture radius. When the next mark is upwind, the controller chooses a close-hauled heading and changes tack using a cross-track band. The Hobie widens that band on long legs. If a tack stalls head-to-wind, the pilot centers the rudders, eases the mainsheet and holds the jib backed. After the water-speed log registers 0.22 m/s of sternway it reverses the rudders. It resumes forward steering above 0.09 m/s of headway and lets the boat accelerate on the new tack. Run `node scripts/check-hobie-tack.mjs` to reproduce the maneuver in both directions. Add `--race` for a complete 600 m scored triangle in steady wind.

Select **Head into wind** on the live page to swing the wind onto the current bow, switch to manual helm, and haul in the sheet. Orbit behind the rig to see the trailing edges cross the boom plane. S hauls in the main and working jib together. W eases them. On the catamaran, Downhaul lowers the tack and tensions the mainsail luff. The display gives luff load in newtons. The sloop has a separate Vang control. On the Hobie, the hoisted mainsail supports the boom with the sheet eased. Mainsheet and downhaul loads flex the raked mast and change the cloth shape in Modelica.

**Settings → Sail trim → Travelers & jib sheet → Jib tack assist** is on by default for the Hobie. When you steer through the wind, it briefly holds the old working sheet to back the jib. It releases after the crossing or a timeout. You control the rudders and mainsheet throughout the maneuver.

The Hobie main has 40 cloth nodes and 54 triangles. Its jib has 24 nodes and 30 triangles. Each full-length batten runs along a row of mesh edges and supplies mass, axial stiffness and bending stiffness along that row. The stitched pockets and physics overlay use the same edges. Wind and water loads act on the moving triangles. The luff and clew attach to the rig while the leech can move under load. Three.js draws the positions exported by Modelica. With sound on, the luffing effect requires both separated airflow and measurable leech motion. The flap frequency sets the cadence of the low cloth noise when a dominant frequency can be resolved. Run `node scripts/check-luff.mjs` to check the headwind maneuver against the browser FMU.

The Hobie hull is 5.04 m in the model, matching the class association's hull-length figure. The modeled mainsail has a nominal luff of 7.15 m and a 2.78 m foot. Its projected area is about 13.83 m². The simulated jib pattern uses a 4.877 m luff, 1.805 m foot and 4.795 m leech between corners. The pattern is fitted to the reference photos and the inboard traveler leads. Hobie publishes 13.77 m² and 5.12 m² for the two sails. Girths, cloth stiffness and aerodynamic coefficients remain engineering estimates. [Hobie specifications](https://hobie.co.za/catamarans/hobie-16/) · [IHCA class specifications](https://hobieclass.com/hobie-classes/hobie-16/)

The keel and rudder use local water-relative flow, yaw-induced velocity, effective aspect ratio, lift, drag and moment arms. The board model includes sway, surge, yaw, heel, wave-slope pitch and damped heave. The coefficients and dimensions describe an illustrative 64 kg sloop, rather than measured properties of the photographed RC boat.

## Herring gull flight

Choose **Herring gull** at launch or under **Control**. On the right stick,
push up or down to pitch and left or right to bank. On the default keyboard, R/F controls pitch and Q/E banks.
A/D turns, W flaps, S glides, and Space calls. Release the flap or glide
control to let the bird choose its stroke.

The harbour host advances each gull at 100 Hz. The articulated solve samples at 200 Hz. Six blade elements per wing resolve local wind, stroke velocity, roll rate, circulation and separated flow. Differential incidence produces a roll moment. Wing loading and the aft tail produce pitch moments. A bounded actuator trims each surface, and the accumulated lift banks the flight path. Guests receive the integrated attitude, wing pose and state needed to take over the flight.

The representative bird uses a mass of 0.705 kg, a span of 1.35 m and a wing area of 0.200 m². A field study reported these dimensions and an average equivalent airspeed of 13.4 ± 1.37 m/s over 47 herring gull runs. Separate migration observations reported active wingbeats at 3.13 Hz and airspeed of 11.8 ± 2.07 m/s. The model uses that wingbeat frequency as a calibration input. [Field airspeed and morphology](https://doi.org/10.1098/rsif.2013.0419) · [Measured wingbeats, Table 2](https://tethys.pnnl.gov/sites/default/files/publications/Pennycuick_2001.pdf)

Run `node scripts/check-herring-gull.mjs` to reproduce the checks against the shipped FMU. Three still-air glides settled to 0.52, 0.64 and 0.89 m/s of sink at horizontal airspeeds of 8.62, 10.42 and 12.47 m/s. The mid-speed run covered 16.2 m horizontally per metre descended. For a related-species comparison, Williamson and colleagues used 0.55 m/s as the minimum sink of their modeled lesser black-backed gull polar. In the simulated harbour with 11 m/s wind, the gull averaged 12.28 m/s of forward airspeed over the last 70 seconds of a 90-second run and changed between flapping and gliding 41 times. [Gull glide-polar methods and measurements](https://doi.org/10.2514/1.J059438)

The tail area, inertias, control gains and 35 W positive shaft-work limit are engineering estimates. During a water launch a swept-wing actuator-disk approximation converts measured shoulder and wrist work into a low-speed wake force. That contribution fades as airspeed or altitude increases. The separate foot forces depend on each web’s immersed area, ankle angle and slip velocity. The launch closure and web coefficients have not been fitted to force measurements. The six shafts share a positive work budget that includes limb acceleration and fluid reactions. The reported power excludes metabolic losses. Experimental gull studies resolve changes in static and dynamic stability across specific wing joint configurations. Feather deformation, sideslip dynamics, stall recovery and vertical gusts remain outside this model's calibrated envelope. [Gull dynamic pitch stability](https://pubmed.ncbi.nlm.nih.gov/36067296/)

## Fidelity and validation

This is a research prototype with a precomputed harbor current field, two surveyed wrecks, synthetic harbor bathymetry, and a reduced-order cloth and hydrodynamic model. The shared flow grid accounts for the seabed and the wreck collision meshes. Local interior flow has not been calibrated. Site-calibrated currents, resolved breaking waves, sail wrinkling, acoustic multipath, full camera calibration, measured cavitation performance and tether dynamics are future modelling work. The smooth-shaded Quaternius school, ray, dolphin, grass, island and foam are visual scenery. The optical sensor uses its own low-resolution headlamp and attenuation model on the shared structural geometry. [Harbor solver and Wreck Flow CFD](scripts/harbor-flow/README.md)

The waypoint controller is a baseline for later reinforcement-learning experiments. It already exposes observations suited to testing scan timing, retreat decisions and station keeping. No trained policy is included.

## Rebuild and verify

```sh
cargo xtask build-fmi
node scripts/check-sensor-geometry.mjs
node scripts/check.mjs
node scripts/check-rdd2.mjs
node scripts/check-luff.mjs
node scripts/check-wake-spectrum.mjs
```

The source build uses the pinned Rumoca compiler, Modelica Standard Library and Modelica libraries from Rumoca. The [Modelica source inventory](MODEL-SOURCES.md) identifies the owner of each model. Set `RUMOCA` to test a different compiler. The development shell supplies Node.js and the WASI C compiler. Run `cargo xtask rebuild-browser` after `cargo xtask build-fmi` to link the generated C to WebAssembly and repackage the site.

The editable geometry and export commands for the [Boston Whaler 190](assets-src/boston-whaler-190/README.md), [Sundancer 320 cockpit](assets-src/sea-ray-sundancer-320-cockpit/README.md), [cruiser windshield](assets-src/cabin-cruiser-windshield/README.md), and [Piccard](assets-src/piccard/README.md) live alongside their CAD and Blender files. The site loads their exported GLBs. The Modelica builds regenerate the whale and shark collision meshes with `node tools/build-swimmer-hulls.mjs --modelica-only`.

## Sources and licenses

* Sailboat inspiration and autonomous sailing background. [Pilothouse, a robotic sailboat](https://srlm.io/2015/07/02/introducing-pilothouse-a-robotic-sailboat/)
* Submarine and marine dynamics inspiration. [Piccard](https://piccard.science/)
* Animated fish and swim cycle, licensed CC0. [Quaternius Animated Fish Pack](https://quaternius.com/packs/animatedfish.html)
* Model spawns play *Magic Smite* by spookymodem, encoded as MP3. [Recording](https://opengameart.org/content/magic-smite) · [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/)
* Equipping and removing the MicroDuck skates plays *Rise03* and *Downer01* respectively, by WobbleBoxx Workshop. Both recordings were encoded as MP3. [Level Up, Power Up, Coin Get sound pack](https://opengameart.org/content/level-up-power-up-coin-get-13-sounds) · [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)
* The Ocean boardwalk cocktail plays *Glass Break* by Till Behrend, submitted by TinyWorlds. [OpenGameArt recording](https://opengameart.org/content/glass-break) · [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/)
* Hobie hull impact sound by Michel Baradari. [Water splashes](https://opengameart.org/content/water-splashes) · [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/)
* Spectral ocean synthesis. [Tessendorf, Simulating Ocean Water](https://people.computing.clemson.edu/~jtessen/reports/papers_files/simdoc.pdf)
* Finite-depth orbital motion and pressure. [USACE Automated Coastal Engineering System Technical Reference](https://usace.contentdm.oclc.org/digital/api/collection/p266001coll1/id/2320/download)
* Depth-specific current data. [NOAA current predictions FAQ](https://tidesandcurrents.noaa.gov/noaacurrents/faq.html)
* Acoustic navigation sensor reference. [Water Linked DVL A50 datasheet](https://waterlinked.com/datasheets/dvl-a50)
* Modelica rigid-body dynamics, vision and SLAM algorithms. [Rumoca Modelica libraries](https://github.com/CogniPilot/rumoca/tree/main/modelica)
* The MicroDuck position-servo variant uses Pollen Robotics’ Apache-2.0 MJCF actuator coefficients. Both WebAssembly plants are generated from the pinned Modelica sources in microduck_web with Ocean contact geometry. The calibration comparison reads externally downloaded hardware recordings. [Pollen model and license](https://github.com/pollen-robotics/microduck_rl/tree/bae39f5900b318f7e87fc485c30a31213cfa14eb) · [Model sources and measurements](PERFORMANCE.md#microduck-actuators-and-physical-recordings)
* The MicroDuck collision hulls in `models/MicroduckPollenContact.mo` and `viewer/assets/microduck-collision/hulls.json`, and the hip capsule fits in `compiler/microduck-ground-hulls.patch`, are adapted from Pollen Robotics’ MicroDuck robot meshes, © Pollen Robotics, under CC BY-NC-SA 4.0. The fitted convex surfaces use the body and sole-site frames from the simulator at revision `efedf47f4d4ae52d17ad2e108a5b8795d41537a3`. [Source simulator](https://huggingface.co/spaces/pollen-robotics/microduck-simulator/tree/efedf47f4d4ae52d17ad2e108a5b8795d41537a3/app/public/robot/mjlab) · [Upstream mesh notice](https://github.com/pollen-robotics/microduck_rl/blob/develop/LICENSE-MODELS.md) · [License](https://creativecommons.org/licenses/by-nc-sa/4.0/)
* Ocean Web’s procedural island supplies the boardwalk benchmark layout and obstacle coordinates under Apache-2.0. [Recorded fixture](scripts/fixtures/microduck-boardwalk.json)
* Browser runtime and architecture references. [Rumoca](https://github.com/CogniPilot/rumoca), [slam_web](https://github.com/CogniPilot/slam_web), [microduck_web](https://github.com/CogniPilot/microduck_web)

Original code, shaders and original assets are released under the [Apache License 2.0](LICENSE). Third-party code, models, and audio retain their individual terms. The optional soundtrack features Olivier Bérubé and Kevin MacLeod. [Distribution notices](viewer/licenses/NOTICE.txt)

### Drive the Iowa ONR Tumblehome

Select **ONR Tumblehome** in the model picker to enter the dedicated basin.
Choose **Free running**, press **538 rpm**, and steer with **A/D** or the helm
slider. **Straight tow** prescribes forward speed. **Wake contours** shows
hull-induced surface elevation in 5 mm intervals. The headless benchmark uses
the same ship model. [Experimental comparisons](scripts/benchmarks/README.md)

### Calm-water tow study

From the repository root, run `node scripts/tow-study.mjs 2 1.02 0 > tow.csv` for a 2 m/s tow with 1.02 m half-spacing and zero heading in radians. The test uses the loaded Hobie model’s section volumes, a fixed draft and trim, a two-second acceleration ramp, and zero wind and current. CSV output includes the signed wave resistance, side force, yaw moment, and wave-height extremes. Use short runs to limit contamination from the periodic boundary. Total resistance also includes viscous loads. Hull dimensions, wetted shape, speed, attitude and the measurement uncertainty must match the tow experiment before interpreting a design ranking. [Catamaran towing tests and interference measurements](https://eprints.soton.ac.uk/462776/) · [ITTC resistance-test uncertainty](https://www.ittc.info/media/8007/75-02-02-02.pdf)

For the default Hobie strip geometry and 1.02 m half-spacing, the level-tow model produced these averages over 7.1–12.0 s. The crest is the maximum elevation on the grid at each sample. These are numerical model outputs; comparison with a measured tow is still open.

| Tow speed | Wave resistance | Mean crest |
| --- | --- | --- |
| 0.5 m/s | 0.375 N | 0.451 mm |
| 2 m/s | 3.09 N | 7.60 mm |
| 5 m/s | 13.81 N | 33.81 mm |

Add `--wave-field wake.csv` to export the final Modelica wake grid with
hull-relative forward and port coordinates in meters. The resistance time
series still goes to standard output.

Use `--geometry hull.json` to compare custom strip geometries at a prescribed
draft and trim. Supply seven `stations` in increasing fore-aft order in meters
(aft to bow), seven corresponding `beamHalf` values in meters, and twelve
`volume` entries in cubic meters, six consecutive strips per side. Set
half-spacing to zero for a centered source and set the unused row's volumes to
zero. Keep displacement and test conditions matched when comparing designs.

Run `node scripts/check-kelvin-wake.mjs > kelvin.json` for a compact
displacement-source tow at three speeds in deep, still water. It measures
wave elevation along rays 12–22 m astern, verifies port/starboard symmetry and
positive wave resistance, and compares the RMS elevation around the analytical
19.47° Kelvin half-angle with the elevation outside the wedge. The angle of
maximum amplitude is printed separately because it can lie inside the Kelvin
envelope. The check exercises the 64×64 Modelica wave solver. Comparing actual
hull drag, trim and loads with tow-tank data requires a separate validation.
[Kelvin wake angles and finite disturbance size](https://arxiv.org/abs/1304.2653)
[University of Iowa tow and maneuver benchmarks](scripts/benchmarks/README.md)
include a reproducible spectral wake comparison against the 5512 tank profile.

In the viewer, select **Physics view → Wave grids → Wake elevation contours**
under **Settings → View & diagnostics** to inspect the radiated wake in
centimeters. Use Medium or High to enable wake radiation.


### Vehicle assets and underwater lighting

The [archived vehicle art tools](https://github.com/CogniPilot/ocean_web/tree/59b7035d3455ec6006d44530b943da3d7ae59112/tools) reproduce the original textured shells. The [wildlife texture recipes](https://github.com/CogniPilot/ocean_web/tree/59b7035d3455ec6006d44530b943da3d7ae59112/scripts) record how each source image was fitted and baked. The native CAD documents, Blender scenes, exported meshes, credits and licenses are in this checkout. The embedded glTF materials carry base color, roughness and metallic response. Dynamic sails, sheets, rudders, thrusters and lights attach to the simulated vehicle frames. Piccard’s working reconstruction measures approximately 0.655 m long, 0.426 m wide and 0.243 m tall. Its 106 mm thruster shrouds are an estimate based on build-log photos and 100 mm-class commercial thrusters. A 100 × 68 mm steel pickup plate bridges the pressure-barrel collars. Paired survey lamps flank the housing. Prototype dimensions, part numbers and mass properties remain unverified. Modelica assumes 18.4 L of total sealed displacement, including internal buoyancy. At 1,025 kg/m³ the 18 kg dry vehicle reaches neutral buoyancy with 0.839 L of water shared between its two 0.8 L trim tanks. Its glTF frame carries the six body-frame mounts and shaft axes from the Modelica plant. The RDD2 uses the upstream drone asset.

Medium and High use a pre-baked sunlight caustic texture, with a cached directional depth map for wreck shadows. Fast and Low skip caustics. Receiver depths use projection along the mean refracted ray. Regenerate the texture with `node scripts/bake-caustics.mjs`. The moving Piccard lamp still uses a live lighting pass.

### Wildlife cameras

Spawn a whale or shark from **Settings → Spawn NPC** to enable its camera in **Camera**. Drag to orbit the animal and scroll to zoom. Each player can choose a different camera while watching the host’s shared wildlife simulation. Return to **Orbit** or a vehicle camera to look back at your craft.

### Piloting and stepping the humpback

Choose **Humpback whale** or **Great white shark** under **Control**. W/S adjusts swim effort, A/D turns, R/F commands rise/dive, and Q/E banks port/starboard. The right touch stick uses the same directions. Release the roll input to command level bank. Space triggers the breach cycle. The great white targets a through-water launch speed of 15 m/s in the simulator. It builds speed with tail beats before pitching up. Shallow water, the wave phase and a depleted burst reserve can reduce its exit speed.

Node can step the same `HarborTraffic` Wasm plant without a renderer or room. Each action spans 0.01 s of simulated time. The five inputs range from −1 to +1. In order, they command port and starboard fin incidence (±1.20 rad each), peduncle angle relative to the body (±0.85 rad), fluke feather (±1.15 rad) and lateral sculling effort. The joint servo retains its torque and power limits. The ordinary depth, roll, course and speed pilots relinquish those actuators in direct mode.

```js
import {createWhaleEnvironment, stateNames} from './scripts/whale-env.mjs';

const whale = await createWhaleEnvironment({surface: 0, current: [0, 0]});
const observation = whale.step([0.4, -0.4, 0, 0, 0]);
console.log(Object.fromEntries(stateNames.map((name, i) => [name, observation.state[i]])));
await whale.reset();
```

`reset()` restores the initial conditions supplied at creation and returns a fresh observation at time zero. Pass `{state, surface, current}` to reset at a different 18-component state, sea elevation in metres and east/north current in m/s. The exported `stateNames` gives the state order. Position uses east, north and up in metres. Translational velocities use heading-forward, port and up in m/s. Attitudes and fin angles use radians and angular rates use rad/s. Each observation includes time in seconds, state, port/starboard fin lift and tail thrust in newtons, muscle power in watts, total terrain normal force in newtons, and minimum signed terrain clearance across seven sampled skin points in metres. Where a point enters a convex boulder, clearance also includes its signed distance to the nearest exit plane. Contact uses compliant skin points and permits transient overlap during impacts.

Surface-vessel contact uses eleven probes along each hull and oriented ellipsoids for the animal’s body, dorsal fin or flukes and pectoral fins. A submerged animal can pass under a boat when its collision envelope clears the hull. At closer range the simulation applies horizontal forces and yaw moments to the boat and animal. Each skipper computes hull response locally from the latest shared poses, while the harbor host computes the animal response. Sampling and network latency allow brief overlap. The model omits vertical lifting of the boat, foil strikes and tissue deformation. Run `node scripts/check-wildlife-contact.mjs` for approaches by the Hobie, sloop and cruiser against both species, including a spawned animal in the tenth shared slot.

### Sailing the triangle

The committee board identifies the local one-lap course as **TRI 1**. Its first-leg bearing is measured clockwise from true north at the midpoint of the start line. After the five-minute fleet signal, cross between the committee boat and pin toward mark 1. Tack to mark 1, then sail to mark 2, leaving both marks to port. At each mark, cross the outside of the turn within 18 m of the buoy with the buoy to port. Return through the same start gate from the course side. Each leg is 200 m. The lap clock starts at your own crossing and freezes at the finish. The sailing compass shows a pink pointer and true bearing to the start, next mark or finish. Select **Race committee** to fold or expand the race panel. **Best laps** ranks the ten fastest completed laps for the selected vehicle class. The RDD2 has its own standings and uses its horizontal position to cross the same gates at any altitude. Solo times stay on this device. In multiplayer, browsers share and cache finishes for the named room, including with later arrivals.

Select **RDD2 drone** and **Camera → Drone FPV** for the nose camera. Use the **Flight mode** selector in the HUD for **Race autopilot**, **Auto takeoff** or **Autoland**. The committee boat’s roof pad and the island pad have AprilTags in three sizes. The white cells light up at dusk. The landing camera uses the visible tag’s offset to estimate the pad center. Drone feet exchange forces and moments with the moving deck. The pin and both rounding marks sample waves individually and respond in heave, roll and pitch.

The world sits at 30.0° N, 40.0° W in the open Atlantic, where there is no island. The map (**M**) shows latitude and longitude beside east and north. Zoomed out past about 4 m a pixel, Sentinel-2 cloudless 2016 imagery from EOX IT Services (CC BY 4.0, https://s2maps.eu) fades in under the chart, and the simulation's own island, harbor and wrecks stay drawn over it. Out at sea that imagery is a flat ocean fill. **Overlay** lays an image of your own over any east, west, south and north metres, starting at the island chart's bounds. It is kept in your browser and never sent anywhere. The firmwares on the SITL page share that origin: ArduPilot's home and Betaflight's virtual GPS are at 30.0° N, 40.0° W.

Open **Instruments → Ground station** to load Electrode Web. The station shows the harbor chart and live Synapse telemetry. Enter waypoints in metres in east, north, up order and upload the route. Arm the RDD2 and select **Auto** in the harbor flight controls before choosing **Start mission**. **Hold position** pauses the route, and leaving Auto puts the mission on hold. Use **Open in new tab** to keep the harbor controls and the station separately accessible. Serve Electrode Web on the same origin as the viewer to enable telemetry and mission commands. Set `OCEAN_ELECTRODE_URL` to its path when packaging the viewer.

The RDD2's **Flight controller** selector lists the game's own controller, **Modelica (Cerebri)**, and each firmware pinned for the SITL page (ArduPilot and Betaflight, unmodified upstream builds compiled to WebAssembly). A firmware opens that page, which flies the same RDD2 model under it. There **Ground station** opens Electrode Web in its own window, connected over a same-origin channel: it shows the vehicle's telemetry and, under ArduPilot, flies an uploaded route of up to seven east, north, up waypoints in GUIDED mode. Betaflight has no position control, so the page refuses mission commands under it.

In drone FPV the pink cue on the heading tape identifies the next gate or mark, with its true bearing and horizontal distance. Off-scale cues point toward the required turn. In **Position hold**, hold **Shift** with the movement keys to command twice the horizontal speed. The heading tape and pitch ladder follow the onboard attitude estimate. The side readouts show ground speed and altitude in metres. The landing surfaces include island sand and boulders, the Hobie trampoline, the sloop’s raised hatch and the cabin cruiser’s exposed decks and roof. In **Piccard Sub FPV**, the camera looks out through the clear bow dome. The instruments show navigation heading, pitch, roll, depth and horizontal speed.

The drone FPV displays flight mode beside vertical speed and shows **Autoland acquired** while the landing controller has a helipad lock. Battery voltage and base-station RSSI are estimates from `Rdd2Telemetry.mo`. The model assumes a 4S 1.5 Ah LiPo, motor load estimated from rotor speeds, and a 20 dBm 2.4 GHz free-space link to the launch point.

In the integrated catamaran scene, boats transmit the positions and immersed volumes of twelve hull sections. The receiving Modelica solver propagates the resulting waves and applies them to hull buoyancy and wave loads. Up to four sending boats contribute inside the local 64 m water patch, with a 28.8 m source cutoff around the receiving sailboat. A new participant begins accumulating wakes upon joining. Existing waves keep propagating when a sender leaves. The separate pilothouse scene does not yet exchange hull sources.

### Scuba diver

Choose **Scuba diver** and **Island beach** to start ashore, or choose any Piccard dive site on the harbor chart. In a fleet, divers can also enter the water alongside a cruiser. **W** moves forward and **Shift + W** increases fin effort. **A/D** or lateral left-stick input commands a helicopter turn underwater. The leg on the turning side frog-kicks and the opposite leg back-kicks. Hold **↑** to inflate the buoyancy vest (BCD) from the cylinder or **↓** to vent. Release to close the valve. The readout shows displaced litres, which also change as the gas expands or compresses with depth. On touchscreens, use the center BCD slider. The model assumes a 15 L vest and starts with the 3 L needed for neutral buoyancy at the spawn depth. Use **R/F** to bias the power and recovery halves of each fin stroke. Combine pitch with **W**, **A/D** and **Q/E** to swim, turn and roll together. The right touch stick also sets pitch and bank. **V** switches between the mask and orbit cameras. With sound enabled, regulator exhales and fin strokes are audible nearby.

Choose **Controls → Dive mode → Learned swim** for the trained open-water fin controller. Hold **↑/↓** or **W/S** to swim forward or backward and **←/→** to turn. **Shift** doubles the requested speed and angular rates. Release to coast. Use **R/F** for pitch, **Q/E** for roll and **=/−** to inflate or vent the buoyancy vest. These axes can be combined. On touchscreens use both sticks, the **2×** rate toggle and the separate BCD slider. The normal gait resumes at the surface and on the beach. The worker makes a policy decision every 0.4 simulated seconds and sends joint targets to the same Modelica diver used in manual mode. Training uses the shipped FMU and the [Rumoca reverse-mode gradient helper](tools/diver-policy-vjp/README.md).

For direct FMI control, set `policyMode=1` and provide ten normalized `jointAction` values in left hip, knee, ankle, shoulder, elbow order, followed by the right side in the same order. Four additional normalized `lateralAction` inputs command hip abduction/adduction and ankle inversion/eversion on the left, then the right. Read their `lateralAngles`, `lateralRates` and `lateralTorque` outputs. `vestValve` commands inflation (+1), closed valves (0) or venting (−1). `vestGas` stores the pressure-volume inventory in bar L and `vestLitres` reports displaced litres. `bladderAction` retains the legacy positive trim demand and `soleAction` shifts foot pressure. Read `jointAngles` (rad), `jointRates` (rad/s), `jointTorque` (N m), `limbForces` (N), `mechanicalPower` (W) and `footContact` (N) from the same FMU used by the browser. See the [diver biomechanics review and validation criteria](MODEL-SOURCES.md#human-diver-locomotion).
