model SeabedFace "Clip a survey ENU polygon to the sediment contact profile of Yatush"
  function elevation
    input Real p[3], stations[31,4], origin[3], burial;
    output Real z;
  protected
    Real x=p[1]+origin[1], side=origin[3]-p[2], t, contact, left, right, beyond;
    Integer i=1;
  algorithm
    while i<30 and x>stations[i+1,1] loop i:=i+1; end while;
    t:=min(1,max(0,(x-stations[i,1])/max(1e-12,stations[i+1,1]-stations[i,1])));
    contact:=(1-t)*stations[i,2]+t*stations[i+1,2]-origin[2]+burial;
    left:=(1-t)*stations[i,3]+t*stations[i+1,3];
    right:=(1-t)*stations[i,4]+t*stations[i+1,4];
    beyond:=max(0,max(stations[1,1]-x,x-stations[31,1]));
    // Continue from the surveyed hull cut to the level outer harbor at 1:2.
    z:=max(burial,contact-0.5*sqrt(beyond^2+max(0,max(left-side,side-right))^2));
  end elevation;

  function clip
    input Real vertices[16,3], count, stations[31,4], origin[3], burial;
    output Real wet[32,4] "Positive vertex or negative crossed edge, followed by ENU metres";
  protected
    Integer k=0,next;
    Real gap[16]=zeros(16),lo,hi,mid,p[3]=zeros(3);
  algorithm
    wet:=zeros(32,4);
    for j in 1:16 loop
      if j<=count then
        gap[j]:=vertices[j,3]-elevation(vertices[j,:],stations,origin,burial);
      end if;
    end for;
    for j in 1:16 loop
      if j<=count then
        next:=if j==integer(count) then 1 else j+1;
        if gap[j]>=0 then
          k:=k+1;wet[k,1]:=j;wet[k,2:4]:=vertices[j,:];
        end if;
        if gap[j]*gap[next]<0 then
          lo:=0;hi:=1;
          // Evaluate the same surface along full and subdivided shared edges.
          for iteration in 1:48 loop
            mid:=(lo+hi)/2;p:=vertices[j,:]+mid*(vertices[next,:]-vertices[j,:]);
            if (p[3]>=elevation(p,stations,origin,burial))==(gap[j]>=0) then
              lo:=mid;
            else
              hi:=mid;
            end if;
          end for;
          k:=k+1;wet[k,1]:=-j;wet[k,2:4]:=p;
        end if;
      end if;
    end for;
  end clip;

  input Real vertices[16,3], count, burial;
  input Real stations[31,4] "Source-frame x, survey cut elevation, left and right hull limits";
  input Real origin[3] "Survey source origin in glTF axes";
  output Real ground=elevation(vertices[1,:],stations,origin,burial);
  output Real polygon[32,4]=clip(vertices,count,stations,origin,burial);
end SeabedFace;
