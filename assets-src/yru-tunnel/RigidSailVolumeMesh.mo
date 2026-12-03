model RigidSailVolumeMesh "Preliminary open-domain flow mesh around the two reconstructed rigid sails"
  extends Meshing.ExternalFlowMesh(
    surfacePath="rigid-sails.stl",meshDirectory="constant/polyMesh",
    lower={-3,-2,0},upper={5,2,4},baseCells={32,16,16},levels=3,
    smoothSurfaceLevel=2,gradingCells=2,snapFraction=0.15,captureThinSolids=true,expectedBodyComponents=2,
    refinementBoxes={{{-1.35,-0.8,0.4},{2.75,0.85,3.2}}},boxLevels={1});
end RigidSailVolumeMesh;
