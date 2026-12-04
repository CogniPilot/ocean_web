model SurveyProbe "Autonomous survey probe flying a horizontal circle"
  parameter Real speed(unit="m/s") = 0.6;
  parameter Real turnRate(unit="rad/s") = 0.15;
  output Real east(unit="m", start=0, fixed=true);
  output Real north(unit="m", start=0, fixed=true);
  output Real heading(unit="rad", start=0, fixed=true);
equation
  der(heading) = turnRate;
  der(east) = speed * cos(heading);
  der(north) = speed * sin(heading);
end SurveyProbe;
