within Wreck;
function stationDrag "Six equal-area hull patches correcting the lumped uniform-flow drag"
  input Real arm[6,3], samples[6,4], center[4], worldToBody[3,3];
  input Real relativeVelocity[3], omega[3], wet, quadratic[3], linear;
  output Real wrench[6];
protected
  Real baseline[3], local[3], force[3];
algorithm
  wrench:=zeros(6);
  if wet>0 and center[1]>.5 then
    for i in 1:6 loop
      if samples[i,1]>.5 then
        baseline:=relativeVelocity+cross(omega,arm[i,:]);
        local:=baseline-worldToBody*(samples[i,2:4]-center[2:4]);
        // Subtract the same patch at the center current. Uniform-flow hull
        // drag and angular damping are already included in the vehicle plant.
        force:=(wet/6)*(linear*(baseline-local)+quadratic.*(baseline.*abs(baseline)-local.*abs(local)));
        wrench[1:3]:=wrench[1:3]+force;
        wrench[4:6]:=wrench[4:6]+cross(arm[i,:],force);
      end if;
    end for;
  end if;
end stationDrag;
