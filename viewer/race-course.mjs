// The first buoy is the start pin. The committee boat is the other end.
export const courseBuoyCapacity=8;
export const courseLegCapacity=32;
const pin={id:'PIN',at:[22,-6.5]},committee=[-42,-6.5];
const windward={id:'1',at:[-10,-206.5]},reach={id:'2',at:[163.2,-106.5]};
const leeward={id:'3',at:[-10,53.5]};
const port=mark=>({mark,side:'port'});
export const courseExamples={
  windwardLeeward:{type:'L',beats:2,buoys:[pin,windward,{id:'4P',at:[-29,53.5]},
    {id:'4S',at:[9,53.5]}],committee,legs:[port('1'),{gate:['4P','4S']},port('1')],finishGate:['COM','PIN']},
  olympic:{type:'X',beats:2,buoys:[pin,windward,reach,leeward],committee,
    legs:[port('1'),port('2'),port('3'),port('1')],finishGate:['COM','PIN']},
  outerTrapezoid:{type:'O',finish:'R',beats:2,buoys:[pin,windward,{id:'2',at:[123,-165]},
    {id:'3P',at:[105,15]},{id:'3S',at:[141,15]},{id:'F1',at:[51,44]},{id:'F2',at:[37,20]}],
    committee,legs:[port('1'),port('2'),{gate:['3P','3S']},port('2'),port('3P')],finishGate:['F2','F1']}
};

const coordinate=value=>Array.isArray(value)&&value.length===2&&
  value.every(component=>Number.isFinite(component)&&Math.abs(component)<=2000);
const markName=value=>typeof value==='string'&&/^[A-Z0-9]{1,8}$/i.test(value);

function expandCoordinateCourse({coordinates,sequence,designation='X1'}){
  if(!Array.isArray(coordinates)||coordinates.length<2||coordinates.length>courseBuoyCapacity+1||
    !coordinates.every(coordinate))throw Error('Enter east/north coordinates for the pin, committee boat and up to seven more buoys.');
  if(!Array.isArray(sequence)||sequence.length<2||sequence.length>courseLegCapacity+1)
    throw Error('Enter 1 to 32 roundings or gates followed by a finish line.');
  const code=typeof designation==='string'&&/^([LMWIOTX])([RGSLW]?)(A?)([1-9])$/.exec(designation);
  if(!code)throw Error('Enter a valid course designation, such as L1 or OR2.');
  const [,type,finish,modifier,beats]=code;
  function markId(index){
    if(!Number.isInteger(index)||index<0||index>=coordinates.length)
      throw Error('Each coordinate index must be between 0 and '+(coordinates.length-1)+'.');
    return index===1?'COM':String(index);
  }
  const buoys=coordinates.flatMap((at,index)=>index===1?[]:[{id:markId(index),at}]);
  const legs=sequence.slice(0,-1).map(entry=>{
    if(!Array.isArray(entry)||entry.length!==2)
      throw Error('Use [index, "port"] or [index, "starboard"] for a rounding and two indices for a gate.');
    const [first,second]=entry;
    if(typeof second==='number')return {gate:[markId(first),markId(second)]};
    const side=second==='ccw'?'port':second==='cw'?'starboard':second;
    return {mark:markId(first),side};
  });
  const line=sequence.at(-1);
  if(!Array.isArray(line)||line.length!==2||!line.every(Number.isInteger))
    throw Error('The last sequence entry must contain the two finish-line coordinate indices.');
  return {type,finish,modifier,beats:Number(beats),buoys,committee:coordinates[1],legs,finishGate:line.map(markId)};
}

export function parseRaceCourse(source){
  if(!source||typeof source!=='object')throw Error('Enter a course definition.');
  if(Object.hasOwn(source,'coordinates')||Object.hasOwn(source,'sequence'))source=expandCoordinateCourse(source);
  const {type,finish='',modifier='',beats,buoys,committee,legs,finishGate}=source;
  if(!['L','M','W','I','O','T','X'].includes(type)||
    !['','R','G','S','L','W'].includes(finish)||!['','A'].includes(modifier)||
    !Number.isInteger(beats)||beats<1||beats>9)throw Error('Enter a valid course designation.');
  if(!Array.isArray(buoys)||buoys.length<1||buoys.length>courseBuoyCapacity||
    !coordinate(committee))throw Error('Enter the start pin, committee boat and up to seven other buoys.');
  const indices=new Map([['COM',courseBuoyCapacity+1]]);
  const points=new Map([['COM',committee]]);
  const marks=buoys.map((buoy,index)=>{
    const {id,at}=buoy??{};
    if(!markName(id)||indices.has(id)||!coordinate(at))throw Error('Use unique buoy names and east/north positions.');
    indices.set(id,index+1);
    points.set(id,at);
    return {id,at:[...at]};
  });
  function gate(ends){
    if(!Array.isArray(ends)||ends.length!==2||!ends.every(id=>indices.has(id))||
      Math.hypot(...points.get(ends[0]).map((value,i)=>value-points.get(ends[1])[i]))<2)
      throw Error('A gate needs two different marks at least 2 m apart.');
    return [...ends];
  }
  gate([marks[0].id,'COM']);
  if(!Array.isArray(legs)||!legs.length||legs.length>courseLegCapacity)
    throw Error('Enter 1 to 32 roundings or gates in sailing order.');
  const route=legs.map(leg=>{
    if(leg?.gate)return {gate:gate(leg.gate)};
    if(!indices.has(leg?.mark)||!['port','starboard'].includes(leg.side))
      throw Error('A rounding needs a mark and a side.');
    return {mark:leg.mark,side:leg.side};
  });
  return {type,finish,modifier,beats,buoys:marks,committee:[...committee],legs:route,
    finishGate:gate(finishGate)};
}

export const courseCode=({type,finish,modifier,beats})=>[type,finish,modifier,beats].join('');

export function formatRaceCourse(course){
  if(!course)return 'null';
  const [pin,...marks]=course.buoys;
  const coordinates=[pin.at,course.committee,...marks.map(mark=>mark.at)];
  const indices=new Map([[pin.id,0],['COM',1],...marks.map(({id},i)=>[id,i+2])]);
  const index=id=>indices.get(id);
  const sequence=course.legs.map(leg=>leg.gate?leg.gate.map(index):[index(leg.mark),leg.side]);
  sequence.push(course.finishGate.map(index));
  const list=entries=>'[\n'+entries.map(entry=>'    '+JSON.stringify(entry)).join(',\n')+'\n  ]';
  const designation=courseCode(course);
  const label=designation==='X1'?'':`,\n  "designation": ${JSON.stringify(designation)}`;
  return `{\n  "coordinates": ${list(coordinates)},\n  "sequence": ${list(sequence)}${label}\n}`;
}

export function courseInputs(course){
  if(!course)return {courseBuoyCount:0,courseLength:0};
  const positions=new Float64Array(2*(courseBuoyCapacity+1)),indices=new Map();
  for(const [index,mark] of course.buoys.entries()){
    positions.set(mark.at,index*2);
    indices.set(mark.id,index+1);
  }
  positions.set(course.committee,courseBuoyCapacity*2);
  indices.set('COM',courseBuoyCapacity+1);
  const route=new Float64Array(3*courseLegCapacity);
  for(const [index,leg] of course.legs.entries()){
    if(leg.gate)route.set([2,...leg.gate.map(id=>indices.get(id))],index*3);
    else route.set([leg.side==='port'?1:-1,indices.get(leg.mark),1],index*3);
  }
  return {courseBuoyCount:course.buoys.length,courseLayout:positions,courseLength:course.legs.length,
    courseRoute:route,courseFinish:course.finishGate.map(id=>indices.get(id))};
}
