model CompassTelemetry "Model-derived navigation and wind readouts for the browser compass"
  input Real heading=0 "ENU yaw in radians";
  input Real quaternion[4]={1,0,0,0};
  input Real wind[3]=zeros(3) "Valid, east and north airflow toward downwind";
  input Real vane[2]={-1,0} "Apparent speed and counterclockwise angle from bow";
  input Real current[3]=zeros(3) "Valid, east and north current";
  input Real noGo=-1;
  input Real velocity[2]=zeros(2);
  input Real track[10]=zeros(10) "Previous ENU, current ENU, elapsed seconds, and ENU current";
  input Real waypoint[4]=zeros(4) "Vessel east/north and waypoint east/north";
  output Real attitudeHeading=atan2(2*(quaternion[1]*quaternion[4]+quaternion[2]*quaternion[3]),
    1-2*(quaternion[3]^2+quaternion[4]^2));
  output Real speed=sqrt(velocity*velocity);
  output Real trackedSpeed=trackSpeed(track);
  output Real navigation[3]={sqrt(toMark*toMark),markAngle,bearing(markAngle)};
  output Real readout[9]=readCompass(heading,wind,vane,current,noGo);
protected
  Real toMark[2]=waypoint[3:4]-waypoint[1:2];
  Real markAngle=atan2(toMark[2],toMark[1]);
  function trackSpeed
    input Real track[10];
    output Real speed;
  protected
    Real delta[3],elapsed,velocity[3];
  algorithm
    delta:=track[4:6]-track[1:3];
    elapsed:=track[7];
    speed:=-1;
    if elapsed>0 and sqrt(delta*delta)<=12+80*min(elapsed,.5) then
      velocity:=delta/elapsed-track[8:10];
      speed:=sqrt(velocity*velocity);
    end if;
  end trackSpeed;

  function readCompass
    input Real heading,wind[3],vane[2],current[3],noGo;
    output Real value[9];
  protected
    Real trueSpeed,trueFrom,currentSpeed;
  algorithm
    trueSpeed:=if wind[1]>.5 then sqrt(wind[2]^2+wind[3]^2) else 0;
    trueFrom:=wrap(heading-atan2(-wind[3],-wind[2]));
    currentSpeed:=if current[1]>.5 then sqrt(current[2]^2+current[3]^2) else -1;
    value:={bearing(heading),trueSpeed,trueFrom,vane[1],wrap(-vane[2]),
      if noGo>=0 and trueSpeed>.01 and abs(trueFrom)<=noGo then 1 else 0,
      currentSpeed,if currentSpeed>.005 then bearing(atan2(current[3],current[2])) else -1,wind[1]};
  end readCompass;
  function wrap
    input Real angle;
    output Real signedAngle;
  algorithm
    signedAngle:=atan2(sin(angle),cos(angle));
  end wrap;
  function bearing
    input Real angle;
    output Real degrees;
  algorithm
    degrees:=mod(floor(90-angle*180/3.141592653589793+.5),360);
  end bearing;
end CompassTelemetry;
