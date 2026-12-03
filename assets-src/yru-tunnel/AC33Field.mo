model AC33Field "Steady inviscid streamline and thin-sheet pressure recovery"
  import V=Marine.Sailing.SailVortexLattice;
  function trace
    input Real corners[40,4,3],gamma[40],jet,seed[3];
    output Real path[33,3];
  protected
    Real a[40,3],b[40,3],core[40],chord[3],span[3],u[3],p[3];
    constant Real downstream[3]={1,0,0};
  algorithm
    for j in 1:40 loop
      a[j,:]:=.75*corners[j,1,:]+.25*corners[j,2,:];
      b[j,:]:=.75*corners[j,4,:]+.25*corners[j,3,:];
      chord:=.5*(corners[j,2,:]-corners[j,1,:]+corners[j,3,:]-corners[j,4,:]);
      span:=b[j,:]-a[j,:];
      core[j]:=max(.002,.04*min(sqrt(chord*chord),sqrt(span*span)));
    end for;
    path:=zeros(33,3);
    path[1,:]:=seed;
    for i in 2:33 loop
      p:=path[i-1,:];
      for stage in 1:2 loop
        u:=jet*downstream;
        for j in 1:40 loop
          u:=u+gamma[j]*(V.boundVelocity(p,a[j,:],b[j,:],core[j])+V.wakeVelocity(p,a[j,:],b[j,:],downstream,core[j]));
        end for;
        p:=path[i-1,:]+(if stage==1 then .045 else .09)*u/max(1e-8,sqrt(u*u));
      end for;
      path[i,:]:=p;
    end for;
  end trace;
  input Real corners[40,4,3],gamma[40],jet(start=7.284),seed[3];
  output Real path[33,3];
equation
  path=trace(corners,gamma,jet,seed);
end AC33Field;
