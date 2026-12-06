model CurlKernel
  input Real positions[25,3],velocities[25,3];
  output Real curl[3];
  output Boolean valid;
equation
  (curl,valid)=Rumoca.CFD.FiniteVolume.cellVorticity(positions,velocities);
end CurlKernel;
