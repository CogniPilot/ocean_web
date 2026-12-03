model DistanceProbe
  parameter Real triangles[4,3,3]={
    {{0,0,0},{0,1,0},{1,0,0}},{{0,0,0},{1,0,0},{0,0,1}},
    {{0,0,0},{0,0,1},{0,1,0}},{{1,0,0},{0,1,0},{0,0,1}}};
  output Real field[9,9,9]=Meshing.surfaceDistanceGrid(triangles,{-0.5,-0.5,-0.5},{1.5,1.5,1.5},{8,8,8});
  output Real testDistance=field[4,4,4];
end DistanceProbe;
