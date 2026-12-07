model PatrolNavigation "Steer an autonomous harbor patrol through the same harbor traffic as the sailboat pilots"
  parameter Real initialEast=0,initialNorth=0,initialHeading=0,initialSpeed=0;
  parameter Real powered=1;
  input Real target[2]={0,0};
  input Real cruiseSpeed=0,upwind=0;
  input Real traffic[14,9]=zeros(14,9);
  output Real east(start=initialEast,fixed=true),north(start=initialNorth,fixed=true);
  output Real heading(start=initialHeading,fixed=true),speed(start=initialSpeed,fixed=true);
  output Real ve,vn,yawRate;
protected
  discrete Real course(start=initialHeading,fixed=true),targetSpeed(start=initialSpeed,fixed=true);
  Real waypoint[2],desired;
equation
  waypoint=SailingTactics.islandWaypoint({east,north},heading,target);
  desired=atan2(waypoint[2]-north,waypoint[1]-east);
  when sample(0,.1) then
    course=SailingTactics.guardCourse({east,north},heading,speed,desired,upwind,0,traffic,powered>.5);
    targetSpeed=if powered>.5 and SailingTactics.collisionRisk(
      {east,north},heading,max(.8,speed),course,upwind,traffic,true)>0 then 0 else cruiseSpeed;
  end when;
  yawRate=max(-.40,min(.40,SailingTactics.wrap(course-heading)/.45));
  der(heading)=yawRate;
  der(speed)=max(-1.8,min(1.2,(targetSpeed-speed)/.8));
  ve=speed*cos(heading);
  vn=speed*sin(heading);
  der(east)=ve;
  der(north)=vn;
end PatrolNavigation;
