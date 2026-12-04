# Mobile wreck meshes

The sources are the Eilat Satil and Yatush photogrammetric surveys. Keep the original OBJ, MTL and JPEG files together when extracting the nested archives. Original source, authors and CC BY 4.0 terms are recorded in the [dataset](https://doi.org/10.5281/zenodo.10988972) and the [asset attribution](../../../viewer/assets/red-sea/ATTRIBUTION.md).

The shipped GLBs contain the processed survey meshes. Check all three detail levels, then export the contact surface in east–north–up coordinates for the physics worker.

```sh
node scripts/benchmarks/red-sea/check-geometry.mjs viewer/assets/red-sea/satil
node scripts/benchmarks/red-sea/check-geometry.mjs viewer/assets/red-sea/yatush
node scripts/benchmarks/red-sea/export-collision.mjs viewer/assets/red-sea/yatush/collision.glb /tmp/yatush-collision.json
```

For source reconstruction, use the original v5.1.1 Blender workflow and component removal lists from the [pinned asset-authoring revision](https://github.com/CogniPilot/ocean_web/tree/59b7035d3455ec6006d44530b943da3d7ae59112/scripts/benchmarks/red-sea). That revision contains the complete raw-survey processing commands and surface-distance checks used for the recorded reports.

The component inspection groups coincident positions across texture seams for classification. It reports size, extent and clearance from larger surfaces. The explicit source-specific ID lists preserve larger components such as the seabed, interior structures and separate deck fittings. Keep the listed IDs with the exact published source archive. Only the omitted faces change in the intermediate OBJ.

Satil retains 849 of 1,192 connected components. The excluded 343 compact islands contained 4,701 faces. Their extents reach at most 0.34 m on any axis. Very small, isolated fragments were selected using component size and separation from the larger surfaces. Long, narrow shapes were retained as potential hardware.

Both levels share a transformation derived from the source. The original units are treated as metres. Positive glTF Y points up, positive X toward the bow, with the survey centred horizontally. The lowest reconstructed keel station sets zero height in the final assets. Satil's main hull extends 44.58 m, and the surrounding survey apron increases the scan extent to approximately 50.19 m. The final clip follows the 44.60 m hull profile. The apron is removed. About 0.6 m of bedding brings a flat seabed to the observed lower side contact on Satil.

The dive mesh collapses edges without filling photographed openings, preserving corner texture coordinates. A single embedded JPEG atlas covers its one PBR material. The far mesh uses vertex clustering with photosampled vertex colours in linear light. The photographic surface uses one draw call. The lower hull adds a second draw call and uses its own material. Neither level requires a geometry decoder.

Each `mesh-report.json` includes the local transform, exported extents and triangle count, file size, and two directed surface-distance samples. Each direction draws 30,000 deterministic random points by triangle area and measures their shortest distance to the other surface. The reported maximum is the maximum of those samples. These meshes reproduce only the surfaces observed by the survey. Small openings and railings can be lost at distance.


The archived asset build uses NumPy and fast-simplification 0.2.0. Each station in the source-specific profile gives longitudinal X, lower cut Y, left/right Z at the cut, keel Y and upper left/right Z. The profile interpolates across the actual trim triangle. New vertices interpolate their original triangle corner attributes, including UVs at seams, and the tool independently checks those UVs against source-triangle barycentric coordinates. It sweeps a separate closed keel between measured cuts. A short inward lip bridges rough scan edges immediately above the cut. The enclosed bottom and its interior floor are inferred geometry. The visible hull, deck, openings and fittings above the cut retain the photographed material.

The collision GLB has the same coordinate system and reconstructed lower hull with a reduced geometry-only survey surface. The Node geometry check verifies two-face edge incidence, orientation, upward and oblique ray coverage, and low horizontal flank rays in every exported level. The archived mesh reports also record remaining boundaries in the photographed sheet, including hatches, scan gaps and texture-split seams after positional welding. The sealed lower hull does not imply a watertight scan above it. The Yatush vehicle-clearance test in `check-geometry.mjs` independently sweeps the Piccard envelope in both the visible scan and the contact mesh.
