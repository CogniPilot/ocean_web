model AC33SectionPressure "Pressure recovery and virtual taps for the browser"
  extends Rumoca.Worlds.AucklandTwistedWindTunnel.PressureRig.AC33SectionPressure;
  input Real chord[83], measured[83,2];
  Rumoca.Worlds.AucklandTwistedWindTunnel.PressureRig.PressureTaps taps(corners=corners,lee=lee,windward=windward,chord=chord);
  output Real tapCp[83,2]=taps.cp,tapError[83,2]=taps.cp-measured;
end AC33SectionPressure;
