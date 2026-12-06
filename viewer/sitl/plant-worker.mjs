// The rumoca RDD2 plant for ArduPilot's JSON simulator protocol. It receives ArduPilot's servo packets as
// bytes and answers each with one JSON sensor line. Only Apache-2.0 code runs here; ArduPilot is in its own Worker.
import {loadInstance} from '../fmi3/instance.mjs';
const frd = v => [v[0], -v[1], -v[2]], ned = v => [v[1], v[0], -v[2]];
const apToRdd2 = a => [a[0], a[3], a[1], a[2]]; // ArduPilot quad X FR,RL,FL,RR -> RDD2 FR,RR,RL,FL
function attitudeNedFrd(R) {
  const r = (i, j) => R[3 * i + j];
  const m = [[r(1, 0), -r(1, 1), -r(1, 2)], [r(0, 0), -r(0, 1), -r(0, 2)], [-r(2, 0), r(2, 1), r(2, 2)]];
  return [Math.atan2(m[2][1], m[2][2]), -Math.asin(Math.max(-1, Math.min(1, m[2][0]))), Math.atan2(m[1][0], m[0][0])];
}
const enc = new TextEncoder();
let plant, physics, frames = 0, plantMs = 0, t0, lastFrame = -1, lastLine, repeats = 0, refused = 0;
onmessage = async ({data}) => {
  if (data.type !== 'start') return;
  physics = data.physics;
  plant = await loadInstance('Rdd2ArduPilot', {'commands.motor': [0, 0, 0, 0]});
  t0 = performance.now();
  physics.onmessage = ({data: bytes}) => {
    // A servo packet: magic 18458, a loop rate, a frame count and 16 (or 32) PWM channels. Anything else is counted and ignored.
    const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.byteLength < 40 || v.getUint16(0, true) !== 18458 || v.getUint16(2, true) === 0) { refused++; return; }
    const rate = v.getUint16(2, true), frame = v.getUint32(4, true);
    // ArduPilot re-sends a frame when a reply is late; answer it again without stepping, so time stays in lockstep.
    if (frame === lastFrame && lastLine) { repeats++; physics.postMessage(lastLine); return; }
    lastFrame = frame;
    const u = [0, 1, 2, 3].map(k => Math.min(1, Math.max(0, (v.getUint16(8 + 2 * k, true) - 1000) / 1000)));
    const f0 = performance.now();
    plant.set('commands.motor', apToRdd2(u));
    plant.advance(1 / rate);
    const [pos, vel, R, gyro, acc] = ['positionEnu', 'velocityBodyFlu', 'bodyToWorld', 'gyroFlu', 'specificForceFlu'].map(k => plant.get(k));
    plantMs += performance.now() - f0;
    const vw = [0, 1, 2].map(i => R[3 * i] * vel[0] + R[3 * i + 1] * vel[1] + R[3 * i + 2] * vel[2]);
    physics.postMessage(lastLine = enc.encode(JSON.stringify({timestamp: plant.time, imu: {gyro: frd(gyro), accel_body: frd(acc)},
      position: ned(pos), attitude: attitudeNedFrd(R), velocity: ned(vw),
      rc: {rc_1: 1500, rc_2: 1500, rc_3: 1000, rc_4: 1500, rc_5: 1000}}) + '\n'));
    if (++frames % 120 === 0) postMessage({type: 'state', time: plant.time, height: pos[2], x: pos[0], y: pos[1], tilt: Math.acos(Math.min(1, R[8])) * 180 / Math.PI,
      heading: (90 - Math.atan2(R[3], R[0]) * 180 / Math.PI + 360) % 360, yawRate: gyro[2] * 180 / Math.PI, refused,
      wall: (performance.now() - t0) / 1000, plantShare: plantMs / (performance.now() - t0), frames, repeats});
  };
};
