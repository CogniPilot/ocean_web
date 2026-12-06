// The one ArduPilot build this page trusts without asking: the build CI flies (scripts/check-sitl.mjs).
// The builds list is read only from autopilot_wasm's Pages site, never from the page's address. Visitors
// get this build unless they pick another from that list, which the page then labels as not flown by CI.
// Moving the pin is a deliberate commit, flown by the check before it ships.
export const buildsUrl = 'https://cognipilot.github.io/autopilot_wasm/builds.json';
export const pinnedBuild = {
  id: 'ardupilot-copter-master-2026-12-06',
  sha256: {
    'arducopter.js': 'b6f482953aed4f1ba6d835e1c5efd1a31a79e099e15611b1002c8ba1e5241b1a',
    'arducopter.wasm': 'c200f41f5eac480a0ccc242db346afc810fed0b7883d70470533e35a4ec02d8b',
  },
};
