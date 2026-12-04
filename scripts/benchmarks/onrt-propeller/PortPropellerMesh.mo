model PortPropellerMesh
  extends Meshing.ExternalFlowMesh(
    surfacePath="port.stl",meshDirectory="constant/polyMesh",
    lower={-0.32,-0.214,-0.214},upper={0.64,0.214,0.214},
    baseCells={60,27,27},levels=4,smoothSurfaceLevel=3,
    gradingCells=2,captureThinSolids=true,expectedBodyComponents=1);
end PortPropellerMesh;
