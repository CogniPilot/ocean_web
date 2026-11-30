// A worker may start its next batch ahead of another worker's committed state.
// Measure progress from joining the session so spawns and resets keep local time.
export function simulationProgress(leadSeconds){
  const clocks=new Map();
  return {
    add(id,time,anchor){clocks.set(id,{origin:time,last:time,anchor});},
    remove(id){clocks.delete(id);},
    update(id,time,anchor){
      const clock=clocks.get(id);
      if(time<clock.last){clock.origin=time;clock.anchor=anchor;}
      clock.last=time;
    },
    limit(id){
      const clock=clocks.get(id);
      let limit=Infinity;
      for(const [other,peer] of clocks){
        if(other!==id)limit=Math.min(limit,peer.anchor+peer.last-peer.origin);
      }
      return limit+leadSeconds-clock.anchor+clock.origin;
    }
  };
}
