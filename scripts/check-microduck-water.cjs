// Compare the Modelica wave probe with one water-height input per physics tick.
const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const terrain = require('./fixtures/microduck-boardwalk.json');

async function replay({terrain, batched}) {
  terrain.site = {x: 300, y: 300};
  terrain.top = -.12;
  const worker = new Worker('./microduck-worker.mjs', {type: 'module'});
  function request(command) {
    return new Promise((resolve, reject) => {
      const frames = [];
      worker.onerror = event => reject(Error(event.message));
      worker.onmessage = ({data}) => {
        if (data.error) {
          reject(Error(data.error));
          return;
        }
        frames.push(data);
        if (!data.batchMore) resolve(frames);
      };
      worker.postMessage(command);
    });
  }
  try {
    let [pose] = await request({terrain, rollers: false, positionServo: true, boardwalk: false});
    if (!pose.hasWaterProbe) throw Error('The island position-servo FMU lacks a Modelica water probe');
    const transport = {base: [terrain.site.x - pose.rig[0], terrain.site.y - pose.rig[1], terrain.top]};
    const wind = (x, y) => .003*(x-300) - .004*(y-300) + .00057*(x-300)*(y-300);
    const wake = (x, y) => .005*(x-300) + .001*(y-300) - .00042*(x-300)*(y-300);
    const swell = [.014,.29,.023,.045], tide = .026;
    const spacing = [1,1.3], origins = [299,299,298.6,298.6];
    const tiles = [wind,wake].flatMap((height, tile) => Array.from({length: 16}, (_, cell) => {
      const x = origins[tile*2] + spacing[tile]*(cell%4);
      const y = origins[tile*2+1] + spacing[tile]*Math.floor(cell/4);
      return height(x,y);
    }));
    const snapshot = {tide,swell,spacing,origins,tiles};
    function surface(frame) {
      const x = transport.base[0]+frame.rig[0], y = transport.base[1]+frame.rig[1];
      return tide+swell[0]*Math.sin(swell[1]+x*swell[2]+y*swell[3])+wind(x,y)+wake(x,y);
    }
    function command(steps, waterSnapshot, recovery) {
      const waterHeight = surface(pose)-terrain.top;
      return {transport, twist: [0,0,0], motion: 'hold', steps, recovery, waterSnapshot,
        environment: [0,0,0,0,0,0,0,waterHeight,.2,.04,0]};
    }
    const trace = [];
    let maxSurfaceError = 0, partialDepthFrames = 0;
    while (trace.length < 120) {
      const stepCount = batched ? Math.min(4,120-trace.length) : 1;
      const frames = await request(command(stepCount, batched ? snapshot : undefined, batched ? 'wet' : undefined));
      for (const frame of frames) {
        const height = surface(frame);
        if (batched) {
          if (!Number.isFinite(frame.waterSurface)) throw Error('No observation at a covered pose');
          maxSurfaceError = Math.max(maxSurfaceError,Math.abs(frame.waterSurface-height));
        }
        if (Math.abs(height-terrain.top-frame.rig[2]) < .09) partialDepthFrames++;
        trace.push([frame.time,...frame.rig]);
        pose = frame;
      }
    }
    const boundary = batched ? await request(command(4,{...snapshot,origins:[900,900,800,800]},'wet')) : [];
    const crossing = batched ? await request(command(4,snapshot,'falling')) : [];
    return {trace,maxSurfaceError,partialDepthFrames,boundaryFrames:boundary.length,crossingFrames:crossing.length};
  } finally {
    worker.terminate();
  }
}

async function main() {
  const [site] = process.argv.slice(2);
  assert.ok(site, 'Pass a local Ocean preview URL containing the position-servo MicroDuck');
  const browser = await chromium.launch({executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});
  try {
    const page = await browser.newPage();
    const url = new URL('microduck-water-replay.html',site.endsWith('/') ? site : site+'/').href;
    await page.route(url, route => route.fulfill({contentType:'text/html',body:'<title>MicroDuck water replay</title>'}));
    await page.goto(url);
    const single = await page.evaluate(replay,{terrain,batched:false});
    const batch = await page.evaluate(replay,{terrain,batched:true});
    let maxPoseError = 0;
    for (const [i, frame] of batch.trace.entries()) {
      for (const [j, value] of frame.entries()) {
        maxPoseError = Math.max(maxPoseError,Math.abs(value-single.trace[i][j]));
      }
    }
    assert.ok(batch.partialDepthFrames > 0);
    assert.equal(batch.boundaryFrames,1);
    assert.equal(batch.crossingFrames,1);
    assert.ok(batch.maxSurfaceError < 1e-12, `Water probe error ${batch.maxSurfaceError}`);
    assert.ok(maxPoseError < 1e-8, `Batched pose error ${maxPoseError}`);
    console.log(JSON.stringify({frames:batch.trace.length, partialDepthFrames:batch.partialDepthFrames,
      maxSurfaceError:batch.maxSurfaceError,maxPoseError,boundaryFrames:batch.boundaryFrames,
      crossingFrames:batch.crossingFrames}));
  } finally {
    await browser.close();
  }
}

main().catch(error => {console.error(error); process.exitCode=1;});
