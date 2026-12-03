package WreckFlowPhysics "Numerical kernels for the wreck current solver"
  model CurrentCondition "Runtime velocity boundary condition in east, north and up"
    input Real speed(min=0, unit="m/s");
    input Real bearing(unit="deg") "True heading toward which the water moves";
    output Real incident[3](each unit="m/s");
  protected
    constant Real radiansPerDegree=0.017453292519943295;
    Real heading;
  equation
    heading = radiansPerDegree*bearing;
    incident = {speed*sin(heading), speed*cos(heading), 0};
  end CurrentCondition;

  model Seawater "Reference-pressure seawater for shallow incompressible flow"
    input Real temperature(unit="degC");
    input Real salinity(unit="1") "Dissolved salt mass fraction";
    output Real density(unit="kg/m3");
    output Real dynamicViscosity(unit="Pa.s");
    output Real kinematicViscosity(unit="m2/s");
  protected
    Real pureWaterViscosity, correctionA, correctionB;
  equation
    pureWaterViscosity = 4.2844e-5 + 1/(0.157*(temperature + 64.993)^2 - 91.296);
    correctionA = 1.541 + temperature*(0.01998 - 9.520e-5*temperature);
    correctionB = 7.974 + temperature*(-0.07561 + 4.724e-4*temperature);
    dynamicViscosity = pureWaterViscosity*(1 + salinity*(correctionA + correctionB*salinity));
    density = 999.9 + temperature*(0.02034 + temperature*(-0.006162 +
      temperature*(2.261e-5 - 4.657e-8*temperature))) +
      salinity*(802 + temperature*(-2.001 + temperature*(0.01677 - 3.060e-5*temperature))) -
      1.613e-5*(salinity*temperature)^2;
    kinematicViscosity = dynamicViscosity/density;
    annotation(Documentation(info="<html><p>Sharqawy, Lienhard and Zubair (2010),
      equations 8, 22 and 23. <a href=\"https://doi.org/10.5004/dwt.2010.1079\">Thermophysical properties of seawater</a>.</p></html>"));
  end Seawater;

  model GridBlocks "Fixed ENU domains for the wake, hull and selected passage"
    input Real hullLower[3](each unit="m"), hullUpper[3](each unit="m");
    input Real focus[3](each unit="m");
    input Real bed(unit="m"), surface(unit="m");
    output Real lower[3,3](each unit="m"), upper[3,3](each unit="m");
    output Real spacing[3](each unit="m");
  protected
    Real length, beam, wakePadding, hullPadding;
    constant Real passageHalf[3]={2,1.6,1.4};
  equation
    length = max(hullUpper[1] - hullLower[1], hullUpper[2] - hullLower[2]);
    beam = min(hullUpper[1] - hullLower[1], hullUpper[2] - hullLower[2]);
    wakePadding = max(12, length);
    hullPadding = max(3, 0.8*beam);
    lower[1,:] = {hullLower[1] - wakePadding, hullLower[2] - wakePadding, bed};
    upper[1,:] = {hullUpper[1] + wakePadding, hullUpper[2] + wakePadding, surface};
    lower[2,:] = {hullLower[1] - hullPadding, hullLower[2] - hullPadding, bed};
    upper[2,:] = {hullUpper[1] + hullPadding, hullUpper[2] + hullPadding, surface};
    for axis in 1:3 loop
      lower[3,axis] = max(lower[2,axis], focus[axis] - passageHalf[axis]);
      upper[3,axis] = min(upper[2,axis], focus[axis] + passageHalf[axis]);
    end for;
    spacing = {if length > 30 then 1.5 else 1, 0.5, 0.1};
  end GridBlocks;

  model PlateLink "Two-sided segment intersection with a submerged plate"
    input Real startPoint[3], endPoint[3], triangle[3,3];
    output Boolean blocked;
  protected
    Real edgeA[3], edgeB[3], ray[3], determinant, denominator, p[3], q[3], r[3];
    Real u, v, distance;
    constant Real tolerance=1e-9;
  equation
    edgeA = triangle[2,:] - triangle[1,:];
    edgeB = triangle[3,:] - triangle[1,:];
    ray = endPoint - startPoint;
    p = cross(ray, edgeB);
    determinant = edgeA*p;
    denominator = if abs(determinant) > tolerance then determinant else 1;
    r = startPoint - triangle[1,:];
    q = cross(r, edgeA);
    u = (r*p)/denominator;
    v = (ray*q)/denominator;
    distance = (edgeB*q)/denominator;
    blocked = abs(determinant) > tolerance and u >= -tolerance and v >= -tolerance and
      u + v <= 1 + tolerance and distance >= -tolerance and distance <= 1 + tolerance;
  end PlateLink;

  model DeltaBlend "Fade a freestream-relative map patch into the background field"
    input Real background[3](each unit="m/s"), freestream[3](each unit="m/s");
    input Real delta[3](each unit="m/s");
    input Real edgeFraction "Distance from the patch edge divided by the fade width";
    output Real water[3](each unit="m/s");
  protected
    Real x, weight;
  equation
    x = min(1, max(0, edgeFraction));
    weight = x*x*(3 - 2*x);
    water = background + weight*(freestream + delta - background);
  end DeltaBlend;

  model Cell "D3Q19 collision with stationary walls and a velocity reservoir"
    input Real fromNeighbor[19], reflected[19];
    input Real wallMask[19], reservoirMask[19] "Zero or one for each link";
    input Real reservoirVelocity[3], viscosity, smagorinsky;
    output Real next[19], velocity[3], pressure;
  protected
    Real incoming[19], reservoir[19], unusedForce[3];
  equation
    reservoir = Robotics.Marine.Propulsion.PropellerFlow.equilibrium(
      1, reservoirVelocity[1], reservoirVelocity[2], reservoirVelocity[3]);
    for direction in 1:19 loop
      incoming[direction] = wallMask[direction]*reflected[direction] +
        (1 - wallMask[direction])*((1 - reservoirMask[direction])*fromNeighbor[direction] +
          reservoirMask[direction]*reservoir[direction]);
    end for;
    (next, unusedForce, velocity, pressure) = Robotics.Marine.Propulsion.PropellerFlow.collision(
      incoming, 0, 0, 0, 0, viscosity, smagorinsky, {1,1,1,0,0,0});
  end Cell;
end WreckFlowPhysics;
