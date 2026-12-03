# Wreck Flow CFD handoff

The inspector has a velocity-arrow toggle and color-coded streamlines. Streamlines trace total flow and share the selected velocity or freestream-delta color scale. Build the Pages preview to replay the published simulator field and any available wreck recordings. See the [harbor-current instructions](README.md) for the build and recording catalog.

## Recompute the simulator field

After building the site, harbor grid and native FMU, run:

~~~sh
cargo xtask serve build/pages 8074 --harbor
~~~

**Current settings → Recompute simulator current** runs the existing graded harbor FMU and shows sweep progress. The server keeps the last converged result active until a replacement is ready. Results are written under the ignored build directory for that server. The page reloads the field after convergence. The game picks up the new field on reload. A local run at 0.22 m/s toward 080° converged in 528 sweeps (621.6 seconds), with a relative update of 9.967e-5 and divergence of 2.998e-10 per second. Hull-fitted CFD remains pending.

## Clean the source geometry

The raw Yatush collision surface had 194 disconnected parts and 849 self-intersections in OpenFOAM's surface check. Two reference snappyHexMesh v2412 cases placed finer cells against the hull using the input as a thin, two-sided baffle. Both made 31,556 cells. The shared-point baffle failed three strict mesh checks (11 skew faces, 622 low-determinant cells, 1,687 concave cells). The split baffle failed two (695 low-determinant cells, 1,395 concave cells). The final stage retained zero wall layers in both cases. [OpenFOAM snappyHexMesh reference](https://doc.openfoam.com/2606/tools/pre-processing/mesh/generation/snappyhexmesh/)

The cleanup tool below generates an indexed Y-up GLB and an ENU STL suitable for the OpenFOAM reference. It removes detached components before reconstructing a thin closed envelope around the connected source triangles. The envelope thickens the source by the supplied half-thickness, so check that door gaps and flooded compartments survive the cleanup. The original collision and display GLBs provide geometry and clearance references.

~~~sh
export CLEAN_CFD_SURFACE="$(nix build --no-link --print-out-paths .#onrt-vtk)/bin/clean-cfd-surface"
cargo xtask clean-wreck-surface viewer/assets/red-sea/yatush/collision.json build/wreck-cfd/yatush 0.05 0.06
cargo xtask clean-wreck-surface viewer/assets/red-sea/satil/collision.json build/wreck-cfd/satil 0.075 0.08
~~~

On the first cleanup pass, OpenFOAM reported two faces per edge on both reconstructed surfaces. Yatush had 14 components and 102 reported self-intersections. Satil had 42 components and 112 reported self-intersections. The known Yatush cabin route's six centerline segments had zero surface crossings. The later clearance and surface checks are reported below. The game continues to load the original assets.

## Reproduce the reference mesh checks

The [OpenFOAM reference inputs](openfoam-reference/) include the exact raw Yatush surface used in both trials, shifted down 0.12 m in up coordinates, and both mesh configurations. With OpenFOAM v2412 on PATH, run the following from the repo root. For the split run use a fresh case directory and replace `system/snappyHexMeshDict` with `snappyHexMeshDict.split` before `blockMesh`.

~~~sh
mkdir -p build/wreck-reference/constant/triSurface
cp -R scripts/harbor-flow/openfoam-reference/system build/wreck-reference/
gzip -dc scripts/harbor-flow/openfoam-reference/yatush-input.stl.gz > build/wreck-reference/constant/triSurface/wreck.stl
cd build/wreck-reference
surfaceCheck -checkSelfIntersection constant/triSurface/wreck.stl
blockMesh
snappyHexMesh -overwrite
checkMesh -allTopology -allGeometry
~~~

Run `surfaceCheck -checkSelfIntersection wall.stl` on each regenerated candidate. The [Rumoca probes](openfoam-reference/probes/) reproduce the shared mesher and distance-grid compile issues. Put the raw STL next to the mesh probe as `yatush.stl` and compile the probes with the configured Rumoca Modelica library and MSL source roots.

## Initial validation plan

1. Resolve the remaining detached reconstructed shells and intersections without closing flooded passages. Verify passage connectivity and compare the known Yatush cabin route with the clearance in its mesh report. Check sensitivity to spacing and wall thickness before selecting the shipping CFD GLBs.
2. Build the reusable hull-following volume mesh in Rumoca's Modelica Meshing package. Refine at wall features and narrow gaps, snap the cells, then grow wall-normal layers locally with limits from opposing surfaces. Coarsen outside the wreck and keep a downstream domain long enough for wake development. Validate layer coverage, cell volumes, skewness and fluid-region connectivity. The existing shared `ExternalFlowMesh` path fails in Rumoca at `mesh.nFaces` in `writePolyMesh`. An isolated distance-grid test fails explicit shape proof for the three output dimensions. Fix those upstream or introduce an equivalent shape-explicit interface in the shared library.
3. Build an OpenFOAM reference using the same cleaned geometry, seabed, seawater properties, boundary conditions and drive. Start with a flooded compartment with a measurable recirculation region, then run both wrecks on at least three mesh resolutions. Compare passage flux, velocity probe traces, recirculation location and strength, and inlet/outlet mass balance. Use a transient run and compare spectra or time statistics for claims about vortex shedding.
4. Feed the validated fitted volume mesh into a solver that supports its cell topology and publish the validated signed velocity delta for the game. The existing Cartesian D3Q19 recording format cannot use an arbitrary body-fitted mesh directly. Keep the local legacy solve button operational during the cutover.

## Related handoff work

The shared collision, sail-load and MicroDuck roller-skate interfaces merged upstream in [Rumoca PR 864](https://github.com/CogniPilot/rumoca/pull/864).

The repository-wide source policy is in place. `cargo xtask check-no-scripts` still fails on the branch's 46 `.py` files and 14 `.sh` files. Port or retire those entry points, update their CI and documentation callers, and rerun the check against the entire tracked tree.

## Yatush mesh inspection

Open [the side-by-side comparison](http://127.0.0.1:8074/wreck-mesh.html?region=door) with the local preview running. The height and region controls apply to both panels in the same ENU frame. A gold contour is an intersection with the cleaned survey surface. The OpenFOAM reference uses the v2412 geometry-fit trial with 527,566 cells. It passed the positive-volume check but failed checks for skewness, determinant and concavity. The earlier passage velocity recording averages 90.8–163.4 simulated seconds on a separate 10 cm Cartesian grid.

The regenerated CFD surfaces are shipped as `assets/red-sea/{yatush,satil}/cfd-wall.glb`. OpenFOAM's independent surface check found one closed component, two faces per edge, no illegal triangles and no self-intersections on each. The swept rectangular Piccard body envelope intersected zero Yatush triangles on all six axis-aligned segments of the published cabin route. This checks one known route and does not establish the fidelity of every opening.

The adaptive sizing and face topology are implemented in [Rumoca's Modelica Meshing package](https://github.com/CogniPilot/rumoca/pull/866). See the [method review](https://github.com/CogniPilot/rumoca/blob/feat/surface-gap-refinement/docs/modelica/meshing-for-fluid-passages.md). The coarse comparison used 93,109 pre-snap fluid cells and a 12.5 cm finest interval. The map-specific [YatushMesh](YatushMesh.mo) recipe requests a 2 m base with five halvings to 6.25 cm. It moves wall vertices, checks closure, positive volumes and face pyramids, and exports the resulting face loops for visualization. The property checks precede writing the final section archive. A separate attempt to grow a continuous prism layer on all 517,860 Yatush input triangles stopped because a common outward extrusion direction could not be found at the requested angular margin.

The viewer uses recorded velocities only where a flow field is available. Use **Harbor current settings** to edit inflow speed and true bearing. The local harbor solver accepts one queued setting while a run is active. Strong gusts in the doorway still require a time-resolved volume solution and grid/time-step convergence.

## Reproduce the current Yatush section comparison

Use the Yatush cleanup command above. It writes `wall.mat` with one untransformed ENU corner per row in matrix P alongside the GLB and STL. The regenerated input contains 517,860 triangles. Use an empty output directory for each run.

Load MSL, the upstream Meshing package and `YatushMesh.mo`. Call `YatushMesh.writeSectionData("wall.mat","section.mat",517860)` at initialization. The archived full mesh was generated in OpenModelica for offline validation. See the fitted-volume flow results below for the Rumoca compiler status.

The 2 m base and five halvings yield 6.25 cm cells at the wall. The two-cell-width finest band follows surveyed triangles including cabin partitions. The pre-snap and snapped displays share the same cells, faces and physical slice height. Generate the two compressed archives with these commands from the repository root, substituting your case directory for CASE:

~~~sh
node scripts/harbor-flow/pack-mesh-sections.mjs modelica CASE/section.mat viewer/assets/wreck-flow/mesh-inspection/yatush-snapped.sections
node scripts/harbor-flow/pack-mesh-sections.mjs modelica-original CASE/section.mat viewer/assets/wreck-flow/mesh-inspection/yatush-original.sections
cp CASE/sizes.txt viewer/assets/wreck-flow/mesh-inspection/yatush-sizes.txt
~~~

OpenFOAM used surface snapping and disabled prism-layer insertion. The reference reported three highly skew faces, one cell with low determinant, and 21,955 concave cells. These are whole-volume counts. A kink in a particular slice does not establish where a flagged cell lies.

The current run produced 558,394 cells in a 32 × 16 × 8 m box. The maximum adjacent width ratio is 2. The earlier four-width run produced 744,055 cells. All 177,318 wall faces had a nominal unsnapped span no larger than 6.25 cm along any grid axis. Snapping moved 177,222 vertices by up to 3.75 cm. The signed-volume, closure and face-pyramid checks passed, with a minimum volume of 4.16064e-6 m³. The full mesh took 229 seconds within the Modelica simulation on the build machine. Both displayed stages have 64 sections. The generated sections and size table ship with the viewer.

## Fitted-volume flow solver

The mesh recipe also writes `section.mat.volume`, containing the points, face loops, owners, neighbours and boundary patch numbers of the snapped mesh. Its 1,830,497 faces comprise 1,651,075 internal faces, 177,318 hull faces, 1,034 seabed faces and 1,070 prescribed-flow faces. The generic pressure projection and momentum update live in [Rumoca Meshing.Flow](https://github.com/CogniPilot/rumoca/pull/866). The [solver review](https://github.com/CogniPilot/rumoca/blob/feat/surface-gap-refinement/docs/modelica/polyhedral-flow.md) describes the discretization and accuracy limits.

The local doorway probe uses the actual face loops and vertices of cells 246832 and 246831. It prescribes balanced flux on two cut faces, advances one explicit transport step, and checks the connecting flux, cellwise balance and both stationary wall faces. Run from the Ocean Web root with the upstream Meshing checkout available:

~~~sh
rumoca sim scripts/harbor-flow/YatushDoorwayProbe.mo -m YatushDoorwayProbe --source-root /path/to/rumoca/modelica/Meshing --t-end 0.02 --dt 0.01 -o doorway.csv
~~~

On the Rumoca branch `fix/native-record-function-shapes`, one simulation produces passage fluxes of 0.100, 0.101 and 0.102 L/s at 0, 10 and 20 ms. At each sample the Modelica function runs a fresh startup step at the specified inflow. Both hull faces must have exactly zero normal flux and the continuity residual must stay below 1e-12 m³/s. This checks conservation on the two cut cells. Measuring doorway gusts requires advancing the full field through time.

`YatushFlow.run("section.mat.volume","velocity.mat",speed,bearing,nu,dt,steps)` is the full-volume case. Bearing is the direction of travel in degrees from true north. The standard Rumoca path gets through flattening and stops in checked DAE construction (ED019). The runtime archive reader returns a mesh whose cell count sizes the velocity buffer. The compiler needs a shape contract between archive loading and the solver before it can allocate that buffer. The 558,394-cell transient, browser execution and WebGPU throughput remain unverified. The visualizer labels the earlier recordings separately.

## Fitted-volume startup visualization

[Orbit the full volume](http://127.0.0.1:8074/wreck-volume.html) or [open the cabin cutaway](http://127.0.0.1:8074/wreck-volume.html?focus=door). The two views show the archived initial Modelica pressure projection from the experimental offline backend. The seabed-fitted solve covered 554,460 wet cells. Its recorded L2 net flux was 9.79e-9 m³/s and its maximum wall-normal flux was zero. No transient momentum steps are present in this recording. The earlier Cartesian passage recording covers a different mesh and time interval.

The original hull-only mesh has SHA-256 `00c17317be6e67d6a8708b828550f6bc51fe7a5eeaaef52850f785e3a5b21252`. The wet mesh has SHA-256 `5bf1888f4dca1a405a14c06d5fba1aaa40587b6120468ede6460fdad84f5c9c1`. The startup velocity and flux MAT archive has SHA-256 `9b2ab3e57c40b99bd4df4111e206a625fac22094e81576e833442fc06c512067`. The visualizer packer reads the recorded ENU velocities by original volume-cell ID. The 3D glyph anchor is the average of its incident face corners. Locations and velocity components are rounded to millimetres and millimetres per second. Viewer thinning affects only the drawn glyphs. Repack either file from the corresponding raw mesh and velocity archives:

~~~sh
node scripts/harbor-flow/pack-mesh-sections.mjs volume mesh.mat yatush-velocity.i16.gz projection.mat
node scripts/harbor-flow/pack-mesh-sections.mjs velocity mesh.mat yatush-vectors.sections projection.mat
~~~

A separate standard FMI 3 experiment supplied the topology and points through numeric inputs and fixed the mesh dimensions before translation. The two-cell source FMU compiled. The full-volume one-step case advanced to Solve IR lowering. Its aggregate call requested 296,747,696 bytes of registers against a 268,435,456-byte budget. A production full-volume FMU still requires a more memory-efficient call path.

The 3D view includes streamlines traced upstream and downstream from their seeds. Each segment follows the recorded velocity in its fluid cell up to a triangulated face. Traces stop at walls, open boundaries or a discontinuity with no forward continuation. Particles replay the travel time along these steady paths. The least-squares vorticity estimate uses unquantized recorded velocities from face-connected neighbours at the visualization sample positions. Rumoca evaluated `Meshing.Flow.cellVorticity` through its standard FMI 3 WASM output. 550,850 cells passed the stencil conditioning check. The other 3,610 have no reported curl.

Regenerate the layers with the mesh and velocity archives listed above. The curl importer accepts a standard WASI reactor compiled from the Rumoca FMI 3 sources and its matching XML. Export `malloc`, `fmi3InstantiateCoSimulation`, `fmi3EnterInitializationMode`, `fmi3ExitInitializationMode`, `fmi3SetFloat64`, `fmi3GetFloat64`, `fmi3GetBoolean` and `fmi3FreeInstance`. The importer checks solid-body rotation and rank deficiency before processing the field.

~~~sh
rumoca compile scripts/harbor-flow/CurlKernel.mo -m CurlKernel --source-root /path/to/rumoca/modelica/Meshing --target fmi3 -o build/curl-fmu
node scripts/harbor-flow/pack-fitted-traces.mjs mesh.mat projection.mat viewer/assets/wreck-flow/mesh-inspection paths
node scripts/harbor-flow/pack-fitted-traces.mjs mesh.mat projection.mat viewer/assets/wreck-flow/mesh-inspection curl kernel.wasm build/curl-fmu/CurlKernel/modelDescription.xml
~~~

## Seabed, cabin tour and filled sections

Both wreck sites lie on the level outer harbor bed at −13.7 m in Ocean Web. Yatush’s bed is +0.12 m in survey coordinates. The Modelica SeabedFace FMU clips the fitted polygons at this elevation and closes the wet cells with 2,390 stationary bed faces. The survey hull can overhang the floor. The 3D viewer renders the solver bed faces with the game’s carbonate sand and reef rubble material, sampled in harbor coordinates.

Compile `SeabedFace.mo` to a Rumoca FMI 3 WASI reactor using the same export list as the curl kernel. Run the following before the velocity and curl packing commands above.

~~~sh
node scripts/harbor-flow/fit-yatush-bed.mjs original.mat mesh.mat bed.wasm SeabedFace/modelDescription.xml
~~~

Run the Modelica startup projection on `mesh.mat` with seawater kinematic viscosity 1.1e−6 m²/s and the packaged harbor current of 0.20 m/s east and 0.04 m/s north (0.204 m/s toward 78.69° true). The experimental offline run took 858 pressure iterations, with a maximum Courant number of 0.0832 at a 2 ms trial step. Reproduce the visualization geometry with the following commands.

~~~sh
node scripts/harbor-flow/pack-volume-geometry.mjs mesh.mat viewer/assets/wreck-flow/mesh-inspection
node scripts/harbor-flow/pack-mesh-sections.mjs wet-edges mesh.mat viewer/assets/wreck-flow/mesh-inspection/yatush-wet-edges.sections projection.mat
~~~

The 17.77 m camera route approaches from astern, enters through the aft cabin door, rises into the wheelhouse and looks back from the foredeck. Its centerline clears the cleaned hull triangles by at least 0.186 m and the fitted bed by at least 1.68 m. The vehicle hull needs its own swept clearance check. Seeds sample the interior route at 14 cm spacing within 45 cm and at 20 cm spacing out to 85 cm where fluid cells are available. The route is a camera demonstration. Particles follow the independently recorded fluid velocities. Filled slices intersect the fitted cell faces at the requested angle and offset. Colors are piecewise constant per wet cell. The logarithmic vorticity legend clips at the 5th and 95th percentiles of positive resolved samples in the selected region.

## Changing the incident current in the 3D inspector

Yatush uses the fitted polyhedral mesh. Satil uses 10,200 wet cells extracted from the harbor grid with the original blocked faces, a bed at +0.60 m in survey coordinates and its own 48.51 m camera route. Satil’s grid gives less doorway detail. The route centerline clears the cleaned survey wall by at least 0.32 m.

At zero transient steps the fixed-mesh pressure projection is linear in the imposed east and north velocities. For each wreck, run the existing startup solve twice on the same mesh with unit east and unit north inlets. Each solve checks the cell balances and zero wall flux. Store each velocity together with its three signed Modelica curl components. In the browser, the Rumoca FMI kernel generated from `StartupResponse.mo` combines both responses for the selected speed and true bearing. The worker retraces both directions through connected fluid cells and reports completed cells and seeds. The displayed flow stays in place until all new layers are ready. The viewer runs from static assets.

To regenerate Satil’s topology, run `node scripts/harbor-flow/export-harbor-volume.mjs viewer/assets/harbor-current satil OUT`. Use the same packers as Yatush and pass the site name to the geometry packer. Pass `--satil` to the trace packer for Satil. Alongside the initial velocity, paths and scalar curl, pack each unit projection with the `east` or `north` task and the same curl FMU. Run the `seeds` task on the mesh with its default projection. Compile StartupResponse with Rumoca’s FMI 3 target and build a WASI reactor with the FMI entry points listed above. Ship its WASM and matching modelDescription.xml as startup-response.wasm and startup-response.xml.

The independent 0.22 m/s, 80° native projection and the packed unit responses agreed to within 3.5e−7 m/s per velocity component on Yatush and 2.3e−8 m/s on Satil. This verifies the startup recomputation. Predicting time-varying gusts needs transient momentum integration and validation.

## Playing the default wreck current

Piccard reads the same precomputed cell velocities displayed in the CFD inspector. The wreck catalog in `mesh-inspection/harbor.json` lists the Yatush and Satil patches for the packaged harbor field key. Each patch records its harbor field key, ENU origin, incident vector and SHA-256 checksums. After packing the velocity file for each wreck, generate its point-location index from the identical mesh.

~~~sh
node scripts/harbor-flow/pack-current-locator.mjs SITE mesh.mat OUT/SITE-velocity.i16.gz OUT viewer/assets/harbor-current/active.json
~~~

Replace SITE with yatush or satil and OUT with the mesh-inspection asset directory. The locator traces to the nearest east-facing intersection of the actual solved faces and reads the fluid cell on its west side. Solid intervals have zero flow. A one-metre band at the outer horizontal boundaries and top joins the recording to the surrounding harbor field. A custom harbor field uses its own recorded grid.

Piccard samples a port and a starboard station at each of three hull sections every physics step. Wreck.Plant computes their ENU locations from the current pose. Wreck.stationDrag applies the change in local relative-flow drag and its moment about the body origin. Each station receives one sixth of the existing linear and quadratic drag coefficients. The existing drag calibration applies to uniform flow. The six-station approximation models differential loads in steady spatial gradients. Resolving transient gusts requires a time-dependent CFD recording.

Enable **Settings → View & diagnostics → Physics view → Wreck current streamlines** to see the speed-colored paths from the active default recording. Water current arrows can be toggled independently. Check both packaged fields and the Piccard FMU with `node scripts/check-wreck-station-current.mjs`.
