# Island boardwalk

Open `IslandBoardwalk.blend` to edit the deck, helipad footbridge, rails and dune grasses. The scene uses metre-based east, north and up coordinates from the island survey. Run `blender -b --factory-startup --python assets-src/island-boardwalk/build-blender.py` from the repository to regenerate the scene and `viewer/assets/island/boardwalk.glb`. The GLB carries the deck elevation profile, loop outline and footbridge bounds used for MicroDuck’s terrain queries.

ImageGen supplied the two albedo textures. The wood prompt called for a seamless close-up of salt-weathered boardwalk timber grain, with muted gray-brown colors and diffuse lighting. The rope prompt called for a seamless close-up of dark braided hemp fibers under diffuse lighting. The Blender generator derives normal and roughness maps from the grain and packs the textures into the GLB.

The beach towel prints the brain and wing from the official color-on-light CogniPilot artwork. [CogniPilot brand guide](https://cognipilot.com/brand/)
