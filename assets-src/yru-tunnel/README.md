# Auckland rigid-sail benchmark

The preview uses the 2011 AC33 pressure rig. The turntable, plate elevation,
open-jet dimensions, and pressure station count come from the experiment.
The 47 mainsail and 41 genoa pressure points are documented in the companion
instrumentation paper. The reconstructed scene draws one PVC tube for each
point in the tubing illustration. The pressure-test view uses the authors’ CAD
surfaces and pressure workbook. Tube routing in the instrumentation view is
illustrative.

## Published trim series

Choose G1–G4 and M1–M4 in **Pressure test** to compare all 16 combinations.
The FreeCAD document contains eight trimmed IGES faces, one for each sail
setting. G3 and M2 are visible when the document opens. Toggle the named
parts in FreeCAD to inspect another pair. The browser skin uses the same
faces tessellated at 0.30 mm chordal deflection and 0.09 rad angular deflection.

The workbook supplies both sides at four heights on each sail. Missing
readings are preserved. Figure 8 supplies the published VLM comparison for
G3M2 only. Those curves are digitized approximations, particularly at the
steep suction peaks. The live Rumoca comparison uses 40 coupled horseshoes
and thin-sheet pressure recovery with a straight wake. It models steady
attached flow. It cannot predict viscous separation. The paper presets use
19° apparent wind and 32.5 Pa dynamic pressure.

- [Original IGES sail surfaces](https://web.archive.org/web/20250905152558id_/https://voilab.eng.ed.ac.uk/sites/voilab.eng.ed.ac.uk/files/attachments/Viola_et_al-IJSCT2010-sheet.igs)
- [Original pressure workbook](https://web.archive.org/web/20120625020943id_/http://www.ignazioviola.com/ignazio_maria_viola/home_files/Viola_et_al-IJSCT2010.xlsx)
- [Sheet angles and coordinate conventions in the follow-up study, section 2.1](https://www.pure.ed.ac.uk/ws/files/14072963/Viola_etal_2014CAF.pdf#page=9)

To reproduce the browser geometry, open the IGES in FreeCAD and save as
FCStd. Unzip the document and the original workbook into separate directories.
Build `freecad-surface.cc` against Open CASCADE (TKMesh, TKBRep, TKTopAlgo,
TKMath and TKernel). Run it for each native Shape.brp, saving stdout beside
the input as Shape.brp.obj. Pass the extracted workbook directory, the parts
directory and the destination asset directory to `node import-ac33.mjs`.

- [Pressure rig and published curves](https://www.pure.ed.ac.uk/ws/portalfiles/portal/14078555/Viola_etal_2011IJSCT.pdf)
- [Instrumentation and measurement counts](https://www.flair.monash.edu.au/intranet/proceedings/17afmc_proceedings/PDF/242_Paper.pdf)
- [Facility and tubing photographs](https://www.blur.se/2012/02/05/twisted-flow-wind-tunnel-in-auckland/)
- [Pressure tube bundle close-up](https://www.blur.se/images/tfwt11-7.jpg)

## Facility reconstruction

The standard open jet is 7 m wide and 3.5 m high. The visual twin shows the
two 3 m, four-blade fans, expansion plenum, 1 m honeycomb, two mesh screens,
15 m approach, profile bars, removable twisted vanes and raised test deck.
The fan photo reports 50 km/h, and published experiments use different
speeds depending on sidewall contraction. The blue canopy, bracing and inlet
finishes follow the facility photos. Deck height, fan-guard details, vane
count and pitch, and straightener cell pitch are estimated from the photos.
The scene omits the wooden suspension frame and its lines for visibility.
The pressure test used a uniform inlet, with the vanes hidden by default.

- [AC33 pressure experiment setup, section 2](https://www.pure.ed.ac.uk/ws/portalfiles/portal/11894562/Viola_1.pdf#page=4)
- [Later Auckland facility and two 3 m fans, section 3.1](https://www.jstage.jst.go.jp/article/jfst/10/2/10_2015jfst0019/_pdf/-char/ja#page=3)
- [Auckland uniform-flow setup and approach, section 4.3.1](https://www.researchgate.net/publication/327387892_Extended_Lifting_Line_Theory_applied_to_two_interacting_Yacht_Sails)
- [Zasso et al. on turning vanes and the original Auckland tunnel](https://www.pure.ed.ac.uk/ws/files/17535106/Zasso_etal_EACWE4.pdf#page=3)

## CAD and materials

`export.mjs` emits the editable geometry as OBJ with an MTL and emits the
input for `step.cc`. The Open CASCADE STEP export uses millimetres. Import
it into FreeCAD as a STEP assembly. Import the OBJ into Blender with Y up
and export the scene as binary glTF. Run `glb-materials.mjs` on the Blender
GLB to package the textures and the visibility groups in the web model. The nameplate texture is baked at export with FFmpeg and Liberation Serif.

The built-in ImageGen prompts asked for an evenly lit orthographic material
atlas with four tileable swatches. The materials are slate blue-painted
concrete, pale birch plywood, gray fiberglass laminate and navy powder-coated
steel. A second request used the rig photograph as a color reference for
neutral charcoal-slate gray matte fiberglass and epoxy, with vertical core
flutes and subtle resin mottling. `materials.mjs` processes the base-color
images into matching normal and roughness maps. The resulting maps are
under `viewer/assets/yru-tunnel/materials`.

<details>
<summary>ImageGen prompts</summary>

> Photorealistic material scan atlas for a 3D recreation of a 2010 university wind tunnel, strictly top-down orthographic, full bleed to each edge, evenly diffuse neutral lighting, exactly four equally sized square swatches arranged as a 2 by 2 grid, no margins or separators. Upper left medium slate blue-grey industrial painted concrete floor, fine stipple and subtle wear. Upper right warm pale birch plywood with straight fine grain, technical laboratory jig wood. Lower left light cool grey matte fiberglass sail laminate with fine fabric weave visible, subtle. Lower right dark desaturated navy powder-coated industrial steel slightly pebbled and worn. All all-over fine scale texture, muted true material color, seamless tile appearance, no perspective, no objects, no specular highlights, no lettering, no labels, no pronounced stains or shadows. Visual target is an authentic physical base-color scan. Each of the four regions has consistent material and no borders.

> Generate a single square tile of a photorealistic base-color material for the rigid pressure-tapped sails in the historical wind tunnel rig reference image. The sails are the two tapered upright grey objects in the center of the photograph. Their material is 2010 hand laid gray fiberglass and epoxy sandwich laminate. Match the neutral charcoal-slate gray in the reference with slight uneven resin mottling, dark fine embedded straight vertical flutes, and very subdued short fiberglass streaks. Matte neutral with a slight cool cast. Minute dull wrinkles in resin texture, no pronounced folds. Orthographic top-down evenly illuminated photogrammetry albedo, tileable, no highlights, no shadows, no printed tape, no cords, no labels, no visible sail silhouette, no other object, no border. Fill every pixel with the same material. The reference is for material color and finish only.

</details>

## Aerodynamic results

- `scripts/record-hobie-aero-view.mjs` records panel, VLM and UVLM replays
  from the Hobie 16 FMU. The UVLM output includes the aged wake rings.
- `scripts/record-hobie-lifting-line.mjs` runs the shared Modelica
  lifting-line solver on fixed geometry from the same Hobie cases.
- `rigid-sails.mjs` closes the archived AC33 skins for volume meshing.
  Pass the output path and trim (default G3M2). The previously recorded
  field used the earlier reconstructed skins. `RigidSailVolumeMesh.mo` uses `Meshing.ExternalFlowMesh` from
  `modelica_models`. The first exported mesh contained 161,887 cells and
  passed `checkMesh -allTopology -allGeometry` in OpenFOAM v2412.
- `openfoam-case.mjs` supplies the preliminary steady k-omega SST setup.
  This open-domain calculation omits the test deck and tunnel blockage and
  reached the 400-iteration cap. The figures should be interpreted as a first
  calculation on reconstructed surfaces. No mesh convergence or transition
  validation has been established. `export-openfoam.mjs` packages the
  sail-wall pressure and velocity and turbulent kinetic energy along 75
  OpenFOAM streamlines.
- The viewer also reads 25 horizontal slices of the same saved RANS field
  and 48 streamlines seeded near the slot. It distinguishes air speed in
  m/s from pressure coefficient. Generate the sampling dictionaries with
  `openfoam-case.mjs` and sample the saved solution with
  `postProcess -time 400 -func volumeSlices` and
  `simpleFoam -postProcess -time 400 -func slot085` (also `slot128`,
  `slot172` and `slot218`). Pass the resulting case directory as the
  third argument to `export-openfoam.mjs`.
- For the fitted mesh experiment, pass a `.geo` output path to
  `rigid-sails.mjs` and mesh it with `gmsh sails.geo -3 -format msh2`.
  Its two internal shells share the original CAD facets. The first
  tetrahedral export preserved the wall geometry but failed three
  cell-quality checks and had divergent RANS iterations. The viewer
  continues to use the earlier Cartesian result.

The browser displays a digitized comparison at the lowest genoa section.
The authors identify the reference plot as G3M4 in the erratum to Figure 4.
The digitized square markers have raster reading uncertainty. The separate pressure-test view uses the recovered original workbook.
Across 11 points per side, the approximate comparison has RMS errors of
0.42 on the suction side and 0.33 on the pressure side in pressure
coefficient. The comparison uses reconstructed sample locations.

- [Published RANS and measurements](https://www.pure.ed.ac.uk/ws/portalfiles/portal/11894562/Viola_1.pdf#page=8)
- [Benchmark catalog and erratum](https://voilab.eng.ed.ac.uk/benchmarks)
