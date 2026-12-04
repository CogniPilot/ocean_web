# Flooded wreck current

Piccard uses the fitted Yatush and Satil recordings. See the [harbor solve and bake instructions](../../harbor-flow/README.md) and [in-game hull-station checks](../../harbor-flow/HANDOFF.md#playing-the-default-wreck-current).

The earlier Cartesian D3Q19 benchmark used a flooded passage beside a sealed compartment. The [pinned OpenCL solver, geometry preparation and run instructions](https://github.com/CogniPilot/ocean_web/tree/59b7035d3455ec6006d44530b943da3d7ae59112/scripts/benchmarks/wreck-current) reproduce those four historical recordings from the generated Rumoca operator. The model treated both faces of each plate as walls and used a flat no-slip bottom, slip sides and a rigid slip surface.

## Read the result

`field.json` records the geometry hashes, axes, first cell centre, grid spacing, units, acceptance diagnostics and file checksums. Each cell occupies seven bytes on disk. The first six are three signed little-endian velocity components in east, north and up order. The last byte lives in a separate file and stores six Cartesian wall-face flags. `loadWreckCurrent` in `viewer/wreck-current.mjs` checks the selected geometry and both binary payloads. It returns a velocity sampler that excludes disconnected cells across plates and signals when a position leaves the recorded domain.

## Check the flooded-compartment recordings

```sh
node scripts/benchmarks/wreck-current/check-duct.mjs build/wreck-check
node scripts/benchmarks/wreck-current/check-sampler.mjs build/wreck-check/dx-0.25-bearing-90
```

The synthetic test has an open four-metre passage next to a sealed compartment. It uses a deliberately viscous liquid for a repeatable laminar check. At 0.30 m/s eastward inflow the 0.25 m grid gave 0.268 m/s east at the open passage centre and zero speed in the closed compartment. Reversing the flow gave a centre-speed discrepancy of 0.86% of inflow speed. Refining the spacing from 0.16 m to 0.125 m changed the worst of three passage probes by 5.24% of inflow speed. The script checks three grid spacings, both through-flow directions, seal integrity and inlet/outlet balance. These results describe the synthetic duct. They establish no measured currents for the K-18 Bryza.
