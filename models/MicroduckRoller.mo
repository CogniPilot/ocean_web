package MicroduckRoller "Passive Pollen inline skate wheels for the island MicroDuck"
  model Wheel
    import MB=MultiBodyLie; // Match the package bundled with the MicroDuck plant.
    parameter Real axlePosition[3] "Axle centre in the ankle frame, m";
    parameter Real axleRotation=0 "Fixed rotation about the ankle Y axis, degrees";
    parameter Real radius=0.015 "Measured radius of the Pollen tire mesh, m";
    parameter Real halfWidth=0.004 "Measured half-width of the Pollen tire mesh, m";
    input Real groundHeight;
    input Real selfWrench[6]=zeros(6);
    MB.Interfaces.Frame_a ankle;
    MB.Parts.FixedRotation axle(r=axlePosition,n={0,1,0},angle=axleRotation,animation=false);
    MB.Joints.Revolute bearing(n={0,0,1},armature=1e-4,phi(fixed=true),w(fixed=true),animation=false);
    Modelica.Mechanics.Rotational.Components.Damper bearingLoss(d=1.0e-4) "Estimated bearing loss, about one second of unloaded spin-down per e-fold";
    MB.Parts.Body tire(m=0.00447401,I_11=2.8556e-7,I_22=2.8556e-7,I_33=5.3687e-7,I_31=-6e-12,
        animation=false);
    MB.Forces.WorldForceAndTorque contact(animation=false);
    output Real pose[12] "World position and row-major rotation matrix";
    output Real probe[3] "Lowest point of the tire in world coordinates";
    output Real normal "Only the ground normal load, N";
    output Real axleRate "Angular speed of the passive wheel relative to its ankle, rad/s";
    Real toWorld[3,3], axis[3], velocity[3], angularVelocity[3], patch[3], force[3];
  equation
    connect(ankle,axle.frame_a);
    connect(axle.frame_b,bearing.frame_a);
    connect(bearingLoss.flange_a,bearing.axis);
    connect(bearingLoss.flange_b,bearing.support);
    connect(bearing.frame_b,tire.frame_a);
    connect(tire.frame_a,contact.frame_b);
    toWorld=transpose(tire.frame_a.R.T);
    velocity=tire.v_0;
    angularVelocity=toWorld*tire.frame_a.R.w;
    axis=toWorld[:,3];
    (patch,force)=groundForce(tire.r_0,axis,velocity,angularVelocity,groundHeight,radius,halfWidth);
    probe=tire.r_0+patch;
    contact.force=force+selfWrench[1:3];
    contact.torque=cross(patch,force)+selfWrench[4:6];
    pose=cat(1,tire.r_0,toWorld[1,:],toWorld[2,:],toWorld[3,:]);
    normal=force[3];
    axleRate=bearing.w;
  end Wheel;

  function groundForce "Compliant contact at a finite-width tire's lowest point"
    input Real centre[3];
    input Real axis[3];
    input Real velocity[3];
    input Real angularVelocity[3];
    input Real groundHeight;
    input Real radius;
    input Real halfWidth;
    output Real arm[3];
    output Real force[3];
  protected
    constant Real eps=1e-4;
    Real lateral[3],rolling[3],radial[3],v[3],horizontal,penetration,normal,slipForward,slipSide,scale;
  algorithm
    radial := {0,0,1}-axis[3]*axis;
    horizontal := sqrt(axis[1]^2+axis[2]^2+1e-10);
    // Blend to the loaded tread edge when the ankle leans.
    arm := -radius*radial/horizontal-halfWidth*axis[3]*axis/sqrt(axis[3]^2+0.04^2);
    penetration := groundHeight-centre[3]-arm[3];
    force := zeros(3);
    if penetration > -50*eps then
      v := velocity+cross(angularVelocity,arm);
      normal := 1500*contactSoftplus(penetration,eps)*contactSoftplus(1-7*v[3],0.05);
      rolling := {axis[2],-axis[1],0}/horizontal;
      lateral := {-rolling[2],rolling[1],0};
      slipForward := (v*rolling)/0.035;
      slipSide := (v*lateral)/0.012;
      scale := normal/sqrt(1+slipForward^2+slipSide^2);
      force := {0,0,normal}-scale*(slipForward*rolling+slipSide*lateral);
    end if;
  end groundForce;
end MicroduckRoller;
