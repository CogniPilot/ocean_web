// The RDD2's position lights sit on its drawn airframe: red on the front-left arm and green on the front-right one,
// as seen from behind, and white on the middle of the body's rear face. Each lens (10 mm radius) must touch the drawn
// surface it is mounted on, so none floats beside the frame.
// Run as `node scripts/check-rdd2-lights.mjs [chromium] [site directory]`.
import assert from 'node:assert/strict';
import {withSite} from './check-timing-panel.mjs';

const [engine = 'chromium', directory = 'viewer'] = process.argv.slice(2);
await withSite(directory, async (browser, site) => {
  const page = await (await browser.newContext()).newPage();
  await page.goto(site + 'favicon.svg');
  const result = await page.evaluate(async () => {
    const T = await import('./vendor/three.module.mjs'), {remoteDroneMesh, positionLights} = await import('./drone.mjs');
    const airframe = await remoteDroneMesh(T);
    airframe.updateMatrixWorld(true);
    // Every triangle of the frame (not the propellers), in the airframe's frame: a light's gap is the distance from
    // its lens's centre to the nearest drawn surface. (A bounding box would not do: a diagonal arm's box is mostly air.)
    const triangles = [], boxes = [];
    airframe.traverse(mesh => {
      if (!mesh.isMesh || /rotor/i.test(mesh.parent?.name ?? '')) return;
      boxes.push(new T.Box3().setFromObject(mesh, true));
      const position = mesh.geometry.attributes.position, index = mesh.geometry.index;
      const vertex = i => new T.Vector3().fromBufferAttribute(position, i).applyMatrix4(mesh.matrixWorld);
      const count = index ? index.count : position.count;
      for (let k = 0; k < count; k += 3) {
        const [a, b, c] = [0, 1, 2].map(j => vertex(index ? index.getX(k + j) : k + j));
        triangles.push(new T.Triangle(a, b, c));
      }
    });
    const body = boxes.reduce((a, b) => b.getSize(new T.Vector3()).length() > a.getSize(new T.Vector3()).length() ? b : a);
    const nearest = new T.Vector3();
    return positionLights.map(([name, at, color]) => {
      const point = new T.Vector3(...at);
      const gap = Math.min(...triangles.map(triangle => triangle.closestPointToPoint(point, nearest).distanceTo(point)));
      return {name, at, color, gap: +gap.toFixed(4), bodyRear: +body.min.x.toFixed(3)};
    });
  });
  const [port, starboard, aft] = result;
  assert(port.color === 0xff2420 && port.at[1] > 0 && port.at[0] > 0, 'the red light is not on the front left: ' + JSON.stringify(port));
  assert(starboard.color === 0x23ff5b && starboard.at[1] < 0 && starboard.at[0] > 0, 'the green light is not on the front right: ' + JSON.stringify(starboard));
  for (const light of result) assert(light.gap <= .010, light.name + ' floats ' + (light.gap * 1000).toFixed(1) + ' mm off the airframe');
  assert(aft.at[1] === 0 && Math.abs(aft.at[0] - aft.bodyRear) <= .010, 'the white light is not on the body\'s rear face: ' + JSON.stringify(aft));
  console.log('The RDD2 position lights sit on the airframe: ' + result.map(light => light.name + ' ' + (light.gap * 1000).toFixed(1) + ' mm').join(', ') + '.');
}, engine);
