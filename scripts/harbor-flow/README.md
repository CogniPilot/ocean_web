# Harbor mean current

The default field uses an eastward inlet of 0.20 m/s and a northward inlet of 0.04 m/s. The native FMI 3 co-simulation FMU solves the static harbor offline. Piccard loads the checksum-verified harbor field and the matching precomputed wreck volumes. Its six hull stations sample local water velocity every physics step. [Bake and station details](HANDOFF.md#playing-the-default-wreck-current) Selecting calm water requires only an updated descriptor.

Run the legacy offline pipeline from the repository root. The native solver requires Linux and a C compiler. Set `OMC` to the OpenModelica executable if it is outside PATH.

```sh
cargo xtask harbor-mesh
cargo xtask harbor-build build/harbor-flow/HarborCurrentSolver.fmu
cargo xtask harbor-publish --east 0.20 --north 0.04
```

Use `--speed` and `--bearing` together to set the current by speed in m/s and true bearing toward which it flows. Use `--output DIR` to publish in a separate directory. To run a standalone solve and inspect its diagnostics, use `cargo xtask harbor-solve FMU GRID EAST NORTH OUT --verbose`.

## Inspect the field

Open **Menu → Wreck Flow CFD** to see the published current at Yatush or Satil. The viewer can also open converged CFD recordings. A static deployment can put a recording catalog at `assets/wreck-flow/trial-index.json` to expose saved runs directly in the viewer.

In a velocity or vorticity slice, set an east, north and up center, then set the azimuth and elevation. Elevation tilts the plane from horizontal and positive tilt rises toward the azimuth. The probe reports the velocity at the center. Independent switches show the surveyed triangles, CFD cells and total-flow streamlines.

To start a new simulator current in the browser, launch the local preview with
`cargo xtask serve build/pages 8074 --harbor` after generating the grid and FMU
above. Open **Current settings**, set the speed and true bearing the water flows
toward, and choose **Recompute simulator current**. The progress display tracks
solver sweeps. A successful solve activates the new field for the local server
and the inspector loads it immediately. Reload the game to load that field in an
existing simulation. Static hosting can play recordings and the published
simulator field.

The button runs the legacy graded harbor solver. The separate wreck recordings
show their own solved conditions.

When a recording has multiple levels, **All nested grids** displays them together. Each block uses its own spacing and color. A finer block takes precedence within its bounds. Individual levels are available for close inspection.

**Freestream delta** displays the computed velocity minus the incident current. **Download map delta** exports the signed ENU difference for each recorded grid together with its mesh, wall links and incident velocity. The exported format is `harbor-wreck-delta-v1`. The default simulation samples the published harbor field and the matching native-cell Yatush and Satil recordings.

## Modelica replacement

`models/WreckFlow/WreckFlowPhysics.mo` defines the numerical kernels in Ocean Web. It uses the generic Rumoca Modelica D3Q19 operator. The local models define the fixed ENU blocks, plate intersections, velocity boundaries, seawater properties and blending for this map. Rumoca can compile the cell to FMI 3.

```sh
rumoca compile models/WreckFlow/WreckFlowPhysics.mo -m WreckFlowPhysics.Cell \
  --source-root .deps/rumoca-modelica/modelica --source-root .deps/msl \
  --target fmi3 -o build/wreck-flow-cell
```

The block layout reserves a hull length on each side for wake development. The finest block uses 10 cm cells. Real passages must be present as open geometry in the survey. The seawater model uses the reference-pressure density and viscosity correlations in equations 8, 22 and 23. A representative Gulf of Eilat condition is 24 °C and 41 g/kg. Site conditions depend on depth and season. [Seawater correlations](https://doi.org/10.5004/dwt.2010.1079) · [Gulf of Eilat measurements](https://doi.org/10.1029/2005JC003373)

The web viewer serves recorded fields while the Rumoca volume solver and browser dispatch are being integrated. Recorded fields describe mean flow. A time-varying result would be needed to show vortex shedding.

## Geometry and numerics

Run `cargo xtask harbor-mesh [OUT]` to regenerate the grid. The default output is `build/harbor-flow/grid.json`. This legacy mesh command uses OpenModelica for the Modelica axis functions and Node.js for collision-mesh sampling. Set `OMC`, `MODELICA_MODELS` or `MSL` to use local installations outside the default paths.

HarborGrid.mo calls `Robotics.Meshing.loftHexMesh` and `Robotics.Meshing.stretchFarField` to generate graded hexahedral axis strips. Their tensor product covers east −190 to 260 m, north −245 to 185 m, and up −50 to 0 m. The 74 × 68 × 26 grid refines toward both wrecks and the shallow water column. The smallest spacings are approximately 1.24 m east, 1.26 m north and 0.92 m vertically. grid.mjs samples the same seabed and island height used by the simulation. Two-sided segment–triangle tests close fluid connections across the collision meshes of Yatush, Satil and the static abyss cave, including thin decks whose two adjacent cell centres both contain water. This grid contains 71,788 wet cells. Land and terrain-buried cells store zero velocity.

The solver advances cell momentum using conservative first-order upwind transport, central diffusion and a constant effective kinematic viscosity of 0.000001 + 0.28 × inlet speed in SI units. Face-normal fluxes are corrected by a variable-spacing pressure projection with modified incomplete Cholesky preconditioned conjugate gradients. Wet cells on opposite sides of a blocked face exchange zero normal flux. Lateral inflow is prescribed, outlet pressure is fixed, the surface is a free-slip rigid lid, and submerged walls exert a quadratic tangential stress with coefficient 0.005. These are grid-scale closure choices. Viscosity, roughness and near-wake velocities have not been calibrated against site measurements.

The steady criterion requires RMS cell-vector change below 0.0001 of inlet speed per iteration and RMS velocity divergence below 0.000001 per second. The published array holds three little-endian Float32 ENU velocities per cell, indexed east first, then north and up. The browser interpolates reachable fluid cells without crossing a blocked face and returns the incident flow outside the map. Under-resolved cave details, coral, moving animals, moving vessels, propeller wash and wave orbital velocities are outside this static mean-field solve.
