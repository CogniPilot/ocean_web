export async function installTunnelControls({el,rig,rotors,draw,visibility,loadInstance,onOperatingPoint}){
  const model=await loadInstance('../assets/yru-tunnel/TunnelOperatingPoint',{
    fanMode:0,fanPercent:53,imposedSpeed:7.28,
  });
  const fan=el('fan-mode'),speed=el('imposed-speed'),setting=el('fan-speed'),yaw=el('rig-yaw');
  let animation,last;
  function spin(time){
    if(document.hidden||!fan.checked||!Number(setting.value)||el('view').value==='flow'){
      animation=last=undefined;return;
    }
    // Slow-motion display, one turn per second at the highest setting.
    const delta=last===undefined?0:Math.min(.1,(time-last)/1000);
    for(const rotor of rotors)rotor.rotation.x+=2*Math.PI*delta*Number(setting.value)/100;
    last=time;draw();animation=requestAnimationFrame(spin);
  }
  function refresh(){
    model.set('fanMode',Number(fan.checked));model.set('fanPercent',Number(setting.value));
    model.set('imposedSpeed',Number(speed.value));model.advance(.01);
    const [jet,q]=model.getMany(['jetSpeed','dynamicPressure']);
    el('jet-speed').value=jet.toFixed(2)+' m/s';el('fan-setting').value=setting.value+'%';
    el('fan-control').hidden=!fan.checked;el('imposed-control').hidden=fan.checked;
    el('rig-angle').value=yaw.value+'°';rig.rotation.y=(19-Number(yaw.value))*Math.PI/180;
    el('live-tunnel').textContent=jet.toFixed(2)+' m/s · '+q.toFixed(1)+' Pa dynamic pressure';
    onOperatingPoint(jet,Number(yaw.value));draw();
    if(animation===undefined&&fan.checked&&Number(setting.value))animation=requestAnimationFrame(spin);
  }
  function reference(){
    fan.checked=false;speed.value=model.get('referenceSpeed');yaw.value='19';el('vanes').checked=false;
    refresh();visibility();
  }
  for(const control of [fan,speed,setting,yaw])control.addEventListener('input',refresh);
  document.addEventListener('visibilitychange',refresh);el('view').addEventListener('change',refresh);
  el('paper-preset').onclick=reference;
  el('operating-controls').disabled=false;reference();
}
