package MicroduckHeadContact "Head-to-ground shell fitted to Pollen's MicroDuck mesh"
  // Extremal vertices from the collision geometry attached to jaw_soft in the
  // pinned Pollen robot.xml and GLB. The locked jaw uses the same head frame.
  constant Real vertices[20,3]={
    {.041833,0,-.082284},{-.004300,.045869,-.076002},{-.004500,0,.038500},
    {-.017423,-.007008,-.072517},{-.004300,-.045875,-.075569},{.039896,0,-.084190},
    {.024898,.027035,.008260},{.026068,-.025828,.008162},{-.013442,.034738,.017951},
    {-.013442,-.034738,.017951},{.032793,-.033322,-.080870},{.032718,.033309,-.081323},
    {.024005,0,.027904},{-.016590,.041955,-.073027},{.011693,-.044295,-.015671},
    {-.016590,-.041955,-.073027},{.004959,-.024235,.031152},{.004959,.024235,.031152},
    {.011457,.044251,-.014922},{-.015878,0,.035200}};
  constant Integer edges[54,2]={
    {1,6},{1,7},{1,8},{1,11},{1,12},{1,13},{2,5},{2,6},{2,9},{2,12},{2,14},{2,16},{2,19},
    {3,13},{3,17},{3,18},{3,20},{4,14},{4,16},{4,20},{5,6},{5,10},{5,11},{5,15},{5,16},
    {6,11},{6,12},{7,12},{7,13},{7,18},{7,19},{8,11},{8,13},{8,15},{8,17},
    {9,14},{9,18},{9,19},{9,20},{10,15},{10,16},{10,17},{10,20},{11,15},{12,19},
    {13,17},{13,18},{14,16},{14,20},{15,17},{16,20},{17,20},{18,19},{18,20}};
  constant Integer edgeCount=size(edges,1);

  model Ground "Apply the floor force at the convex head shell's support vertices"
    extends GroundContactBody(n=size(vertices,1),centre=vertices,radius=fill(.0005,n));
    output Real wire[edgeCount,2,3];
  equation
    for edge in 1:edgeCount loop
      wire[edge,1,:]=worldSpheres[edges[edge,1],1:3];
      wire[edge,2,:]=worldSpheres[edges[edge,2],1:3];
    end for;
  end Ground;
end MicroduckHeadContact;
