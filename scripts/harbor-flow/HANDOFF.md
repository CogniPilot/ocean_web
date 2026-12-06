# Wreck Flow CFD handoff

Open **Menu → Wreck Flow CFD** for the 3D recordings. The viewer supports changing the inlet, recomputing the displayed field, and inspecting speed or vorticity. [Harbor-current build instructions](README.md)

## Clean the source geometry

The raw Yatush collision surface had 194 disconnected parts and 849 self-intersections in OpenFOAM's surface check. Two reference snappyHexMesh v2412 cases placed finer cells against the hull using the input as a thin, two-sided baffle. Both made 31,556 cells. The shared-point baffle failed three strict mesh checks (11 skew faces, 622 low-determinant cells, 1,687 concave cells). The split baffle failed two (695 low-determinant cells, 1,395 concave cells). The final stage retained zero wall layers in both cases. [OpenFOAM snappyHexMesh reference](https://doc.openfoam.com/2606/tools/pre-processing/mesh/generation/snappyhexmesh/)

The cleanup tool below generates an indexed Y-up GLB and an ENU STL suitable for the OpenFOAM reference. It measures the distance from a voxel grid to every source triangle, including the synthetic lower hull, and takes the hull as everything within the supplied half-thickness. Water is the part of the grid that a flood fill from the domain boundary reaches through voxel faces. [ManifoldPlus](https://github.com/hjwdzh/ManifoldPlus) and snappyHexMesh's `locationInMesh` choose the fluid side the same way. Water the flood cannot reach is sealed inside the thickened hull. The tool fills it and prints the volume, size and centre of each pocket. It also prints and removes hull pieces that reach the main hull through no voxel face. A pocket inside a removed piece is water again, so it is listed with the removed pieces and not among the filled pockets. Hull and water each join through voxel faces only, which does not guarantee a single closed boundary. `clean-wreck-surface` therefore runs the check below on the wall it has made, and writes nothing when the wall fails. `check-wreck-surface` repeats that check on a finished wall. Distance magnitudes below 2.5% of the spacing are raised to that value, which keeps surface vertices off the grid nodes and avoids sliver triangles. The surface is then smoothed, which moves its points and leaves its connectivity unchanged. The envelope thickens the source by the half-thickness, so read the printed pockets to confirm that door gaps and flooded compartments survive. The original collision and display GLBs provide geometry and clearance references.

~~~sh
export CLEAN_CFD_SURFACE="$(nix build --no-link --print-out-paths .#onrt-vtk)/bin/clean-cfd-surface"
cargo xtask clean-wreck-surface viewer/assets/red-sea/yatush/collision.json build/wreck-cfd/yatush 0.05 0.06
cargo xtask clean-wreck-surface viewer/assets/red-sea/satil/collision.json build/wreck-cfd/satil 0.075 0.08
cargo xtask check-wreck-surface build/wreck-cfd/yatush/wall.stl viewer/assets/red-sea/yatush/mesh-report.json
cargo xtask check-wreck-surface build/wreck-cfd/satil/wall.stl
~~~

On the first cleanup pass, OpenFOAM reported two faces per edge on both reconstructed surfaces. Yatush had 14 components and 102 reported self-intersections. Satil had 42 components and 112 reported self-intersections. The known Yatush cabin route's six centerline segments had zero surface crossings. The later clearance and surface checks are reported below. The game continues to load the original assets.

`check-wreck-surface` fails unless the wall is one shell, every edge is shared by two opposed faces, no edge passes through a face, and the faces around every point form one fan, so the surface touches itself nowhere. The pierce test leaves out a face that shares a point with the edge and a face that lies in one plane with it, so two faces that overlap in a plane are not reported. Given a mesh report, it repeats the report's Piccard cabin-route sweep against the wall. On the raw Yatush collision surface it counts 194 shells and 875 edges piercing a face, where OpenFOAM reported 194 parts and 849 self-intersections, and it reproduces the report's 0.2819 m route clearance and four endpoint ranges. OpenFOAM has not been run on the surfaces below.

| | Yatush, 0.05 m spacing, 0.06 m half-thickness | Satil, 0.075 m spacing, 0.08 m half-thickness |
|---|---|---|
| Triangles | 580,368 | 888,464 |
| Shells | 1 | 1 |
| Edges piercing a face | 0 | 0 |
| Points where the surface touches itself | 0 | 0 |
| Shortest edge | 4.5 mm | 2.8 mm |
| Enclosed volume | 76.85 m³ | 330.28 m³ |
| Sealed water filled | 31.07 m³ in 37 pockets | 133.30 m³ in 86 pockets |
| Detached pieces removed | 0.006 m³ in 2 pieces | 2.58 m³ in 43 pieces |
| Sealed water inside removed pieces | None | 0.017 m³ in 1 pocket |
| Cabin route clearance on each axis | 0.2233 m (collision surface 0.2819 m) | No route in its report |

The largest pocket in each wreck is the inside of the watertight synthetic lower hull, 30.5 m³ on Yatush and 133.1 m³ on Satil. Yatush has one more pocket above 0.006 m³, 0.53 m³ under the wheelhouse roof near 1.4 m east and 4.6 m up. A crop of that region cleaned at 0.02 m spacing and half-thickness still seals it, at 1.05 m³, so the collision surface itself encloses that space. Compare it with the display surface and the survey before treating it as solid. Satil's other pockets are below 0.07 m³.

Satil loses two sizeable detached pieces. One is 2.08 m³ and 3.0 × 2.85 × 1.4 m, centred 9.9 m east and 2.6 m up. It stays separate at 0.12 m half-thickness and joins the hull at 0.2 m, so it lies 0.24 to 0.40 m from the nearest surface. The other is 0.20 m³ of hull around a sealed pocket of 0.017 m³, centred 4.2 m east and 6.5 m up. Decide whether to keep such pieces as separate bodies before selecting the shipping surface.

| Wreck | Spacing, half-thickness | Enclosed volume | Pockets above 0.01 m³ besides the lower hull | Cabin route clearance |
|---|---|---|---|---|
| Yatush | 0.04 m, 0.04 m | 65.10 m³ | Roof, 0.78 m³ | 0.2439 m |
| Yatush | 0.05 m, 0.06 m | 76.85 m³ | Roof, 0.53 m³ | 0.2233 m |
| Yatush | 0.07 m, 0.10 m | 99.62 m³ | Roof, 0.10 and 0.07 m³. New, 0.14 m³ at 4.7 m east, 1.5 m north, 1.8 m up | 0.1864 m |
| Satil | 0.07 m, 0.07 m | 310.41 m³ | Four, 0.025 to 0.074 m³. One of 0.023 m³ inside a removed piece | |
| Satil | 0.075 m, 0.08 m | 330.28 m³ | The same four, 0.018 to 0.065 m³, and one of 0.011 m³. One of 0.017 m³ inside a removed piece | |
| Satil | 0.10 m, 0.12 m | 409.47 m³ | One, 0.025 m³ | |

Every row is one shell with no edge piercing a face and no point where the surface touches itself. A 0.10 m half-thickness seals a 0.14 m³ Yatush compartment that stays open at 0.06 and 0.04 m, so keep Yatush at 0.06 m or thinner. The wall's own volume changes the blockage: the enclosed volume grows by half between 0.04 and 0.10 m. Satil cannot be cleaned below about 0.07 m spacing within the tool's 14 million voxel limit, so its thin-wall behaviour is untested.

Two earlier versions of the tool kept only the largest connected part of the source. That left out about 128 of 401 m² on Yatush and about 760 of 1,290 m² on Satil, including both synthetic lower hulls. The first produced the 14 and 42 components above, and every extra one was a sealed pocket. The checker finds no edge piercing a face on those surfaces, where OpenFOAM reported 102 and 112 self-intersections. They contained edges shorter than 1 µm, so sliver triangles probably caused those reports. That explanation is untested. The second kept the largest shell of the envelope and produced the `cfd-wall.glb` files that shipped until the walls above replaced them. On those, `check-wreck-surface` and OpenFOAM agreed on one closed shell with no self-intersections. They had 517,860 and 460,808 triangles, enclosed 32.4 and 83.5 m³, and had no surface below 0.80 m up on Yatush and 1.20 m up on Satil. The walls above reach down to −0.06 and −0.08 m. The Yatush bed is at +0.12 m, so the fitted mesh built from that wall had water where the lower hull lies. In the Yatush current packaged from it, all 1,960 points of a lattice through that space were wet, with a mean speed of 0.217 m/s against 0.204 m/s incident. The lattice runs 6 m east and west of the origin, from 1.0 m south to 0.8 m north and from 0.3 to 0.75 m up.

The shipped `cfd-wall.glb` files, the Yatush fitted mesh and the packaged Yatush current are now regenerated from the walls above. In that current, 1,919 of the lattice's 1,960 points are solid. The other 41 are in its end rows, 4.25 m or more east or west of the origin. `check-wreck-walls`, described under the default wreck current below, compares the whole wall with the current. Satil's current is not regenerated yet. Regenerate it before comparing Satil's flow with OpenFOAM.

Also open: decide whether Satil's detached pieces stay in the flow as separate bodies, compare the sealed space under the Yatush wheelhouse roof with the display surface, and raise the voxel limit or crop Satil to test a thinner wall.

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
4. Feed the validated fitted volume mesh into a solver that supports its cell topology and publish the validated signed velocity delta for the game. The existing Cartesian D3Q19 recording format cannot use an arbitrary body-fitted mesh directly.

## Related handoff work

The shared collision, sail-load and MicroDuck roller-skate interfaces merged upstream in [Rumoca PR 864](https://github.com/CogniPilot/rumoca/pull/864).

The repository-wide source policy is enforced by `cargo xtask check-no-scripts`.

## Yatush mesh inspection

Open [the side-by-side comparison](http://127.0.0.1:8074/wreck-mesh.html?region=door) with the local preview running. The height and region controls apply to both panels in the same ENU frame. A gold contour is an intersection with the cleaned survey surface. The OpenFOAM reference uses the v2412 geometry-fit trial with 527,566 cells. It passed the positive-volume check but failed checks for skewness, determinant and concavity. The earlier passage velocity recording averages 90.8–163.4 simulated seconds on a separate 10 cm Cartesian grid.

The regenerated CFD surfaces are shipped as `assets/red-sea/{yatush,satil}/cfd-wall.glb`. On each, `check-wreck-surface` finds one closed shell, two opposed faces on every edge, no edge piercing a face and no point where the surface touches itself. OpenFOAM's surface check has not been run on these two files. The swept rectangular Piccard body envelope intersected zero Yatush triangles on all six axis-aligned segments of the published cabin route. This checks one known route and does not establish the fidelity of every opening.

The adaptive sizing and face topology are implemented in [Rumoca's Modelica Meshing package](https://github.com/CogniPilot/rumoca/pull/866). See the [method review](https://github.com/CogniPilot/rumoca/blob/feat/surface-gap-refinement/docs/modelica/meshing-for-fluid-passages.md). The coarse comparison used 93,109 pre-snap fluid cells and a 12.5 cm finest interval. The map-specific [YatushMesh](YatushMesh.mo) recipe requests a 2 m base with five halvings to 6.25 cm. It moves wall vertices, checks closure, positive volumes and face pyramids, and exports the resulting face loops for visualization. The property checks precede writing the final section archive. A separate attempt to grow a continuous prism layer on all 517,860 Yatush input triangles stopped because a common outward extrusion direction could not be found at the requested angular margin.

The viewer uses recorded velocities only where a flow field is available. Use **Incident current** to edit inflow speed and true bearing in the viewer. Strong gusts in the doorway still require a time-resolved volume solution and grid/time-step convergence.

## Reproduce the current Yatush section comparison

Use the Yatush cleanup command above. It writes `wall.mat` with one untransformed ENU corner per row in matrix P alongside the GLB and STL. The shipped walls, sections, mesh and Yatush current come from this command's 580,368-triangle wall, which includes the lower hull. An earlier 517,860-triangle wall stopped 0.80 m above the lowest surveyed point, and the current solved around it ran through the lower hull. Pass the triangle count the command prints. Use an empty output directory for each run.

Load MSL and the Rumoca library, then call `YatushMesh.writeSectionData("wall.mat","section.mat",580368)` at initialization. The shipped mesh was generated in OpenModelica with the script below, run as `omc mesh.mos` in the case directory. A function called straight from the script returned nothing, so the call sits in the initial algorithm of a model. See the fitted-volume flow results below for the Rumoca compiler status.

~~~modelica
loadFile(".deps/msl/Complex.mo");
loadFile(".deps/msl/ModelicaServices/package.mo");
loadFile(".deps/msl/Modelica/package.mo");
loadFile(".deps/rumoca-library/modelica/Rumoca/package.mo");
loadString("model YatushMeshWriter
initial algorithm
  assert(Rumoca.Worlds.Ocean.ShipwreckFlow.YatushMesh.writeSectionData(\"wall.mat\",\"section.mat\",580368)>0,\"Mesh generation failed\");
end YatushMeshWriter;");
simulate(YatushMeshWriter, stopTime=0);
~~~

Give the four library paths in full when the case directory is outside the repository.

The 2 m base and five halvings yield 6.25 cm cells at the wall. The two-cell-width finest band follows surveyed triangles including cabin partitions. The pre-snap and snapped displays share the same cells, faces and physical slice height. Generate the two compressed archives with these commands from the repository root, substituting your case directory for CASE:

~~~sh
node scripts/harbor-flow/pack-mesh-sections.mjs modelica CASE/section.mat viewer/assets/wreck-flow/mesh-inspection/yatush-snapped.sections
node scripts/harbor-flow/pack-mesh-sections.mjs modelica-original CASE/section.mat viewer/assets/wreck-flow/mesh-inspection/yatush-original.sections
cp CASE/sizes.txt viewer/assets/wreck-flow/mesh-inspection/yatush-sizes.txt
~~~

OpenFOAM used surface snapping and disabled prism-layer insertion. The reference reported three highly skew faces, one cell with low determinant, and 21,955 concave cells. These are whole-volume counts. A kink in a particular slice does not establish where a flagged cell lies.

The current run produced 586,466 cells in a 32 × 16 × 8 m box. The maximum adjacent width ratio is 2. The earlier four-width run produced 744,055 cells. All 193,276 wall faces had a nominal unsnapped span no larger than 6.25 cm along any grid axis. Snapping moved 193,218 vertices by up to 3.75 cm. The signed-volume, closure and face-pyramid checks passed, with a minimum volume of 7.52608e-6 m³. The full mesh took 335 seconds within the Modelica simulation on a build machine that was busy with other work. Both displayed stages have 64 sections. The generated sections and size table ship with the viewer.

## Fitted-volume flow solver

The mesh recipe also writes `section.mat.volume`, containing the points, face loops, owners, neighbours and boundary patch numbers of the snapped mesh. Its 1,924,219 faces comprise 1,727,891 internal faces, 193,276 hull faces, 1,982 seabed faces and 1,070 prescribed-flow faces. The generic pressure projection and momentum update live in [Rumoca Meshing.Flow](https://github.com/CogniPilot/rumoca/pull/866). The [solver review](https://github.com/CogniPilot/rumoca/blob/feat/surface-gap-refinement/docs/modelica/polyhedral-flow.md) describes the discretization and accuracy limits.

The local doorway probe uses the actual face loops and vertices of cells 246832 and 246831. It prescribes balanced flux on two cut faces, advances one explicit transport step, and checks the connecting flux, cellwise balance and both stationary wall faces. Run from the Ocean Web root with the upstream Meshing checkout available:

~~~sh
rumoca sim scripts/harbor-flow/YatushDoorwayProbe.mo -m YatushDoorwayProbe --source-root /path/to/rumoca/modelica/Meshing --t-end 0.02 --dt 0.01 -o doorway.csv
~~~

On the Rumoca branch `fix/native-record-function-shapes`, one simulation produces passage fluxes of 0.100, 0.101 and 0.102 L/s at 0, 10 and 20 ms. At each sample the Modelica function runs a fresh startup step at the specified inflow. Both hull faces must have exactly zero normal flux and the continuity residual must stay below 1e-12 m³/s. This checks conservation on the two cut cells. Measuring doorway gusts requires advancing the full field through time.

`YatushFlow.run("section.mat.volume","velocity.mat",speed,bearing,nu,dt,steps)` is the full-volume case. Bearing is the direction of travel in degrees from true north. The standard Rumoca path gets through flattening and stops in checked DAE construction (ED019). The runtime archive reader returns a mesh whose cell count sizes the velocity buffer. The compiler needs a shape contract between archive loading and the solver before it can allocate that buffer. The 586,466-cell transient, browser execution and WebGPU throughput remain unverified. The visualizer labels the earlier recordings separately.

## Fitted-volume startup visualization

[Orbit the full volume](http://127.0.0.1:8074/wreck-volume.html) or [open the cabin cutaway](http://127.0.0.1:8074/wreck-volume.html?focus=door). The two views show the initial Modelica pressure projection, run in OpenModelica. The seabed-fitted solve covered 544,600 wet cells. Its recorded L2 net flux was 9.71e-9 m³/s. The solver assigns no flux to a wall face. No transient momentum steps are present in this recording. The earlier Cartesian passage recording covers a different mesh and time interval.

The original hull-only mesh has SHA-256 `ea6afea41586b15b97729e828b3ff23a4e33437eff4cbf2489443fa9e08a4388`. The wet mesh has SHA-256 `e44b4d370c19a7986aa58627ab7e9628dffed6db09458a075498c1c0b9ee653b`. The startup velocity MAT archive has SHA-256 `e590351f5d910b30205a6fec6f5228e8c19fbf1e008e9d7ebe0ccbe1bd88b9cb`. The visualizer packer reads the recorded ENU velocities by original volume-cell ID. The 3D glyph anchor is the average of its incident face corners. Locations and velocity components are rounded to millimetres and millimetres per second. Viewer thinning affects only the drawn glyphs. Repack either file from the corresponding raw mesh and velocity archives:

~~~sh
node scripts/harbor-flow/pack-mesh-sections.mjs volume mesh.mat yatush-velocity.i16.gz projection.mat
node scripts/harbor-flow/pack-mesh-sections.mjs velocity mesh.mat yatush-vectors.sections projection.mat
~~~

A separate standard FMI 3 experiment supplied the topology and points through numeric inputs and fixed the mesh dimensions before translation. The two-cell source FMU compiled. The full-volume one-step case advanced to Solve IR lowering. Its aggregate call requested 296,747,696 bytes of registers against a 268,435,456-byte budget. A production full-volume FMU still requires a more memory-efficient call path.

The 3D view includes streamlines traced upstream and downstream from their seeds. Each segment follows the recorded velocity in its fluid cell up to a triangulated face. Traces stop at walls, open boundaries or a discontinuity with no forward continuation. Particles replay the travel time along these steady paths. The least-squares vorticity estimate uses unquantized recorded velocities from face-connected neighbours at the visualization sample positions. Rumoca evaluated `Rumoca.CFD.FiniteVolume.cellVorticity` through its standard FMI 3 WASM output. 540,629 cells passed the stencil conditioning check. The other 3,971 have no reported curl.

Regenerate the layers with the mesh and velocity archives listed above. The curl importer accepts a standard WASI reactor compiled from the Rumoca FMI 3 sources and its matching XML. Compile the generated C sources with `-DFMI3_OVERRIDE_FUNCTION_PREFIX=1`, so the reactor exports the FMI names without a model prefix. Export `malloc`, `fmi3InstantiateCoSimulation`, `fmi3EnterInitializationMode`, `fmi3ExitInitializationMode`, `fmi3SetFloat64`, `fmi3GetFloat64`, `fmi3GetBoolean` and `fmi3FreeInstance`. The importer checks solid-body rotation and rank deficiency before processing the field.

~~~sh
rumoca compile scripts/harbor-flow/CurlKernel.mo -m CurlKernel --source-root .deps/rumoca-library/modelica --source-root .deps/msl --target fmi3 -o build/curl-fmu
node scripts/harbor-flow/pack-fitted-traces.mjs mesh.mat projection.mat viewer/assets/wreck-flow/mesh-inspection paths
node scripts/harbor-flow/pack-fitted-traces.mjs mesh.mat projection.mat viewer/assets/wreck-flow/mesh-inspection curl kernel.wasm build/curl-fmu/CurlKernel/modelDescription.xml
~~~

## Seabed, cabin tour and filled sections

Both wreck sites lie on the level outer harbor bed at −13.7 m in Ocean Web. Yatush’s bed is +0.12 m in survey coordinates. The Modelica SeabedFace FMU clips the fitted polygons at this elevation and closes the wet cells with 8,065 stationary bed faces. The survey hull can overhang the floor. Yatush's hull is also buried: its lowest surveyed point is 0.12 m under the bed, so the bed cuts the fitted cells along the keel as well as the coarse outer cells.

The cut alone leaves 551,263 wet cells. Two things about them are wrong for a flow, and the fit puts both right before it writes the mesh.

- 922 of them have no chain of shared faces to an open boundary, 882 in one pocket near 4.3 m east, 1.6 m north and 1.8 m up. Water that is closed off cannot flow, but on snapped cells the projection is not exact and left up to 0.43 m/s there. The fit leaves these cells out, so the current reads solid in them.
- 46 of them are under 1e−7 m³ and the smallest is 6.6e−13 m³: slivers that the bed leaves of a cell. The packed field stores a point of each cell to the millimetre, and for seven of them that point lay outside the cell. The fit joins a cell that keeps under a tenth of its volume to the neighbour it shares the most area with, which is the usual treatment of small cells in a cut-cell mesh. It takes a neighbour only if every wall face of the joined cell still faces away from its centre and every shared face from the owner's centre to the other's, as the flow solver requires. A small cell that no neighbour can take stays a cell, and the fit reports how many did.

For Yatush that joins 5,741 cells and none stays. The mesh has 544,600 wet cells, the smallest 7.7e−6 m³. The 3D viewer renders the solver bed faces with the game’s carbonate sand and reef rubble material, sampled in harbor coordinates.

Compile `SeabedFace.mo` to a Rumoca FMI 3 WASI reactor using the same export list as the curl kernel. Run the following before the velocity and curl packing commands above.

~~~sh
node scripts/harbor-flow/fit-wreck-bed.mjs original.mat mesh.mat bed.wasm SeabedFace/modelDescription.xml SITE
~~~

Run the Modelica startup projection on `mesh.mat` with seawater kinematic viscosity 1.1e−6 m²/s and the packaged harbor current of 0.20 m/s east and 0.04 m/s north (0.204 m/s toward 78.69° true). Call `YatushFlow.run("mesh.mat","projection.mat",0.20396078054371142,78.69006752597979,1.1e-6,0.002,0)` from the initial algorithm of a model, as for the mesh. The run in OpenModelica took 1,407 pressure iterations and 319 seconds. Its maximum Courant number at a 2 ms trial step is 0.30, where the earlier mesh had 0.0832. Before the fit joined the small cells it was 57.0. Reproduce the visualization geometry with the following commands.

~~~sh
node scripts/harbor-flow/pack-volume-geometry.mjs mesh.mat viewer/assets/wreck-flow/mesh-inspection
node scripts/harbor-flow/pack-mesh-sections.mjs wet-edges mesh.mat viewer/assets/wreck-flow/mesh-inspection/yatush-wet-edges.sections projection.mat
~~~

The 17.77 m camera route approaches from astern, enters through the aft cabin door, rises into the wheelhouse and looks back from the foredeck. Its centerline clears the cleaned hull triangles by at least 0.188 m and the fitted bed by at least 1.68 m. The vehicle hull needs its own swept clearance check. Seeds sample the interior route at 14 cm spacing within 45 cm and at 20 cm spacing out to 85 cm where fluid cells are available. The route is a camera demonstration. Particles follow the independently recorded fluid velocities. Filled slices intersect the fitted cell faces at the requested angle and offset. Colors are piecewise constant per wet cell. The logarithmic vorticity legend clips at the 5th and 95th percentiles of positive resolved samples in the selected region.

## Changing the incident current in the 3D inspector

Yatush uses the fitted polyhedral mesh. Satil uses 10,200 wet cells extracted from the harbor grid with the original blocked faces, a bed at +0.60 m in survey coordinates and its own 48.51 m camera route. Satil’s grid gives less doorway detail, and its current was solved before its wall had the lower hull: faces are blocked and no cell is solid, so the game's current has water throughout Satil's hull. The route centerline clears the cleaned survey wall by at least 0.32 m.

At zero transient steps the fixed-mesh pressure projection is linear in the imposed east and north velocities. For each wreck, run the existing startup solve twice on the same mesh with unit east and unit north inlets. Each solve checks the cell balances and zero wall flux. Store each velocity together with its three signed Modelica curl components. In the browser, the Rumoca FMI kernel generated from `StartupResponse.mo` combines both responses for the selected speed and true bearing. The worker retraces both directions through connected fluid cells and reports completed cells and seeds. The displayed flow stays in place until all new layers are ready. The viewer runs from static assets.

To regenerate Satil’s topology, run `node scripts/harbor-flow/export-harbor-volume.mjs viewer/assets/harbor-current satil OUT`. Use the same packers as Yatush and pass the site name to the geometry packer. Pass `--satil` to the trace packer for Satil. Alongside the initial velocity, paths and scalar curl, pack each unit projection with the `east` or `north` task and the same curl FMU. Run the `seeds` task on the mesh with its default projection. Compile StartupResponse with Rumoca’s FMI 3 target and build a WASI reactor with the FMI entry points listed above. Ship its WASM and matching modelDescription.xml as startup-response.wasm and startup-response.xml.

On the present Yatush mesh the independent solve at the packaged current and the two unit responses, 1,451 and 1,470 pressure iterations, agree to within 5.9e−8 m/s per velocity component. On Satil an independent 0.22 m/s, 80° projection and its unit responses agreed to within 2.3e−8 m/s. This verifies the startup recomputation. Predicting time-varying gusts needs transient momentum integration and validation.

## Playing the default wreck current

Piccard reads the same precomputed cell velocities displayed in the CFD inspector. The wreck catalog in `mesh-inspection/harbor.json` lists the Yatush and Satil patches for the packaged harbor field key. Each patch records its harbor field key, ENU origin, incident vector and SHA-256 checksums. After packing the velocity file for each wreck, generate its point-location index from the identical mesh.

~~~sh
node scripts/harbor-flow/pack-current-locator.mjs SITE mesh.mat OUT/SITE-velocity.i16.gz OUT viewer/assets/harbor-current/active.json
~~~

Replace SITE with yatush or satil and OUT with the mesh-inspection asset directory. The locator traces to the nearest east-facing intersection of the actual solved faces and reads the fluid cell on its west side. Solid intervals have zero flow. A one-metre band at the outer horizontal boundaries and top joins the recording to the surrounding harbor field. A custom harbor field uses its own recorded grid.

The projection has no viscosity, so a narrow gap in the survey carries a fast leak. In the packaged 0.204 m/s current, 256 of Yatush's 544,600 cells exceed 1 m/s. They lie at two gaps: under the edge of the foredeck at the bow, near 8.2 m east and 2.4 to 2.5 m up, where the fastest cell has 4.4 m/s, and at the stern near 8.3 m west, 2.2 m south and 1 to 1.5 m up, with up to 3.5 m/s. The current solved around the earlier wall had 23 such cells, with up to 1.7 m/s at the same bow gap. A vehicle station that enters one of these cells reads that speed.

`node scripts/check-wreck-walls.mjs` compares each shipped wall with its survey, and the packaged current with the wall. The wall has to reach the survey's lowest point and follow 99% of Yatush's surveyed area and 97% of Satil's. Yatush's current has to be solid at 99% of the points more than 0.15 m inside the wall and water at 99% of those more than 0.15 m outside it. Every one of its wet cells has to be joined to open water by a chain of shared faces, and the point stored for every cell has to lie inside that cell. The check prints all four for Satil and does not yet require them.

Piccard samples a port and a starboard station at each of three hull sections every physics step. Wreck.Plant computes their ENU locations from the current pose. Wreck.stationDrag applies the change in local relative-flow drag and its moment about the body origin. Each station receives one sixth of the existing linear and quadratic drag coefficients. The existing drag calibration applies to uniform flow. The six-station approximation models differential loads in steady spatial gradients. Resolving transient gusts requires a time-dependent CFD recording.

Enable **Settings → View & diagnostics → Physics view → Wreck current streamlines** to see the speed-colored paths from the active default recording. Water current arrows can be toggled independently. Check both packaged fields and the Piccard FMU with `node scripts/check-wreck-station-current.mjs`.
