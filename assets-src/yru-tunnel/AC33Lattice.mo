model AC33Lattice
  parameter Integer n=40;
  input Real corners[n,4,3];
  input Real jet(start=7.284);
  output Real force[n,3],effective[n,3],gamma[n];
protected
  Real air[n,3];
equation
  for i in 1:n loop
    air[i,:]={jet,0,0};
  end for;
  (force,effective,gamma)=Marine.Sailing.SailVortexLattice.solve(corners,air,{1,0,0},fill(true,n));
end AC33Lattice;
