package SurveyDynamics "Planar flight dynamics for the repository model example"
  model ConstantRateTurn
    parameter Real speed(unit="m/s");
    parameter Real turnRate(unit="rad/s");
    output Real east(unit="m", start=0, fixed=true);
    output Real north(unit="m", start=0, fixed=true);
    output Real heading(unit="rad", start=0, fixed=true);
  equation
    der(heading) = turnRate;
    der(east) = speed * cos(heading);
    der(north) = speed * sin(heading);
  end ConstantRateTurn;
end SurveyDynamics;
