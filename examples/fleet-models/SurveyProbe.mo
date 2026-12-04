model SurveyProbe "Autonomous survey probe flying a horizontal circle"
  extends SurveyDynamics.ConstantRateTurn(speed=0.6, turnRate=0.15);
end SurveyProbe;
