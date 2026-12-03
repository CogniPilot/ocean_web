model MeshProbe
  extends Meshing.ExternalFlowMesh(
    surfacePath="yatush.stl", meshDirectory="constant/polyMesh",
    lower={-26,-18,0},upper={26,18,14},baseCells={26,18,7},levels=3,
    snapFraction=0.25,captureThinSolids=true, smoothSurfaceLevel=2,
    layers=3,layerThickness=0.16,cacheDirectory="");
end MeshProbe;
