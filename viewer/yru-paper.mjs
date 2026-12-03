import {paperPanels,tunnelPoint} from './yru-paper-geometry.mjs';
import {plotPaperPressure} from './yru-paper-chart.mjs';

export function createPaperView(T,el,rig,facility,draw){
  const surfaceGroup=new T.Group(),tracksGroup=new T.Group(),tapsGroup=new T.Group();
  // Convert the solver's Z-up tunnel axes to Three.js Y-up.
  for(const group of [surfaceGroup,tapsGroup,tracksGroup])group.rotation.x=-Math.PI/2;
  rig.add(surfaceGroup,tapsGroup);facility.add(tracksGroup);
  const material=new T.MeshStandardMaterial({color:0x999fa0,side:T.DoubleSide,roughness:.86});
  const streamMaterial=new T.LineBasicMaterial({color:0x9ae5da,transparent:true,opacity:.84});
  const tapMaterial=new T.PointsMaterial({color:0xffc874,size:.009});
  const choice=el('paper-case'),sail=el('paper-sail'),section=el('paper-section');
  let shapes,observations,published,worker,id=0,solution,jet,yaw=19,panels;
  const meshes={},dots={};
  function clearTracks(){
    for(const line of [...tracksGroup.children]){line.geometry.dispose();tracksGroup.remove(line);}
  }
  function plots(){
    if(!observations)return;
    const records=observations[choice.value][sail.value],z=Number(section.value);
    const row=Object.keys(records).map(Number).indexOf(z);
    if(row<0)return;
    const family=sail.value==='Genoa'?choice.value.slice(0,2):choice.value.slice(2);
    const prediction=[];
    if(solution&&jet>0){
      // Interpolate the two panel-centre rows that bracket the pressure tap plane.
      const levels=shapes[family].sections.map(p=>p[0][1]);
      const weight=(2*z-levels[row]-levels[row+1])/(levels[row+2]-levels[row]);
      const base=(sail.value==='Genoa'?0:20)+4*row;
      for(const values of [solution.lee,solution.windward]){
        prediction.push(Array.from({length:4},(_,i)=>[(i+.5)/4,
          values[base+i]*(1-weight)+values[base+i+4]*weight]));
      }
    }
    let reference=null;
    if(choice.value==='G3M2')reference=published[sail.value][row].map(side=>side.map((v,i)=>[published.x[i],v]));
    plotPaperPressure(el('paper-chart'),records[z],prediction,reference);
    el('paper-source').textContent=reference?'Dashed curves digitized from Figure 8, at 13 chord positions per side.':
      'The authors published their VLM curve for G3M2 only.';
  }
  function sections(){
    const previous=section.selectedIndex;
    section.replaceChildren(...Object.keys(observations[choice.value][sail.value]).map((z,i)=>
      new Option((i+1)+' · '+z+' mm above plate',z)));
    section.selectedIndex=Math.max(0,Math.min(3,previous));plots();
  }
  function compute(){
    if(!worker || jet===undefined)return;
    id++;solution=undefined;clearTracks();plots();
    el('paper-status').textContent='Solving '+choice.value+'…';
    panels=paperPanels(shapes,choice.value,yaw);
    worker.postMessage({id,panels,jet,showStreams:el('paper-streams').checked});draw();
  }
  function select(reset){
    const key=choice.value;
    for(const name of Object.keys(meshes))meshes[name].visible=dots[name].visible=key.includes(name);
    const index=Number(key[1])-1,main=Number(key[3])-1;
    el('paper-angles').textContent='Sheet offsets from tightest trim · genoa '+[0,1.4,2.7,4.1][index]+'° · main '+main+'°';
    el('paper-figure').href='https://www.pure.ed.ac.uk/ws/portalfiles/portal/14078555/Viola_etal_2011IJSCT.pdf#page='+(7+index);
    const url=new URL(location.href);url.searchParams.set('trim',key);history.replaceState(null,'',url);
    if(reset)el('paper-preset').click();
    sections();compute();
  }
  function result({data}){
    if(data.id!==id)return;
    if(data.error){el('paper-status').textContent='Steady solve failed · '+data.error;return;}
    solution=data;clearTracks();
    if(data.tracks.length){
      const points=[];
      for(const track of data.tracks)for(let i=3;i<track.length;i+=3)points.push(...track.slice(i-3,i+3));
      const g=new T.BufferGeometry();
      g.setAttribute('position',new T.Float32BufferAttribute(points,3));
      tracksGroup.add(new T.LineSegments(g,streamMaterial));
    }
    const custom=Math.abs(yaw-19)>.01||Math.abs(jet-7.2843)>.005;
    el('paper-status').textContent=choice.value+' · 40-panel steady inviscid solve · '+Math.round(data.elapsed)+' ms'+
      (custom?' · custom inflow. Measured points use the paper inlet.':' · 19° apparent wind, 32.5 Pa');
    plots();draw();
  }
  async function load(){
    async function json(file){
      const response=await fetch('./assets/yru-tunnel/'+file+'.json');
      if(!response.ok)throw Error('Could not load '+file);return response.json();
    }
    [shapes,observations,published]=await Promise.all(['ac33-surfaces','ac33-pressures','ac33-figure8'].map(json));
    for(const [name,shape] of Object.entries(shapes)){
      const g=new T.BufferGeometry(),vertices=[];
      for(let i=0;i<shape.positions.length;i+=3)vertices.push(...tunnelPoint(shape.positions.slice(i,i+3)));
      g.setAttribute('position',new T.Float32BufferAttribute(vertices,3));g.setIndex(shape.indices);g.computeVertexNormals();
      const skin=new T.Mesh(g,material);skin.castShadow=skin.receiveShadow=true;surfaceGroup.add(skin);meshes[name]=skin;
      const taps=new T.BufferGeometry();
      taps.setAttribute('position',new T.Float32BufferAttribute(shape.taps.flatMap(p=>tunnelPoint(p)),3));
      const markers=new T.Points(taps,tapMaterial);tapsGroup.add(markers);dots[name]=markers;
    }
    choice.replaceChildren(...Object.keys(observations).map(key=>new Option(key,key)));
    const key=new URLSearchParams(location.search).get('trim');choice.value=Object.hasOwn(observations,key)?key:'G3M2';
    worker=new Worker(new URL('./yru-paper-worker.mjs',import.meta.url),{type:'module'});
    worker.onmessage=result;worker.onerror=event=>{el('paper-status').textContent='Steady solve failed · '+event.message;};
    choice.disabled=false;choice.onchange=()=>select(true);
    sail.onchange=sections;section.onchange=plots;el('paper-streams').onchange=compute;select(false);
  }
  load().catch(error=>{el('paper-status').textContent=error.message;});
  return {
    operatingPoint(speed,angle){if(speed===jet&&angle===yaw)return;jet=speed;yaw=angle;compute();},
    view(choice){
      surfaceGroup.visible=choice!=='tubing';tapsGroup.visible=surfaceGroup.visible&&el('stations').checked;
      tracksGroup.visible=choice==='experiment';el('paper-controls').hidden=choice!=='experiment';
    }
  };
}
