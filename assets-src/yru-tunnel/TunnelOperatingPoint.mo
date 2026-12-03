model TunnelOperatingPoint "Quasi-steady empty-tunnel operating point for two identical fans at a common speed"
  parameter Real rho(unit="kg/m3")=1.225;
  parameter Real referencePressure(unit="Pa")=32.5;
  parameter Real nominalJetSpeed(unit="m/s")=50/3.6 "Estimated from the reported maximum facility speed";
  input Real fanMode(start=0) "1 selects fan affinity scaling, 0 prescribes uniform speed";
  input Real fanPercent(start=53);
  input Real imposedSpeed(unit="m/s",start=7.28431359);
  output Real jetSpeed(unit="m/s");
  output Real dynamicPressure(unit="Pa");
  output Real referenceSpeed(unit="m/s");
  output Real diskFlowRate(unit="m3/s") "Volume flow per fan, assuming a uniform 7 by 3.5 metre jet";
equation
  referenceSpeed=sqrt(2*referencePressure/rho);
  jetSpeed=if fanMode>0.5 then nominalJetSpeed*min(100,max(0,fanPercent))/100 else max(0,imposedSpeed);
  dynamicPressure=0.5*rho*jetSpeed^2;
  diskFlowRate=if fanMode>0.5 then jetSpeed*7*3.5/2 else 0;
end TunnelOperatingPoint;
