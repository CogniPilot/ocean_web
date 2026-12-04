// Build a shaft-aligned OpenFOAM v2412 MRF case from the published port propeller.
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve, basename} from 'node:path';
import {parseArgs} from 'node:util';

const {positionals, values} = parseArgs({allowPositionals: true, options: {
  advance: {type: 'string', default: '0.8'}, rpm: {type: 'string', default: '538'},
  refinement: {type: 'string', default: '2'},
}});
assert.equal(positionals.length, 2, 'Usage: node prepare.mjs onrt_dim_ps_propeller.igs EMPTY_CASE [--advance J --rpm RPM --refinement 2|3|4]');
const [source, destination] = positionals.map(path => resolve(path));
const advance = Number(values.advance), rpm = Number(values.rpm), refinement = Number(values.refinement);
assert(advance >= 0.1 && advance <= 1.7 && rpm > 0 && Number.isFinite(rpm));
assert([2,3,4].includes(refinement));
assert.equal(createHash('sha256').update(await readFile(source)).digest('hex'),
  '5ed16c1a3f341a556ddd5b818cc2e2ffc474e839dbeeed58d4345c8c49bb3fc1', 'Expected the v5 dimensional port propeller IGES');
await mkdir(destination, {recursive: true});
assert.equal((await readdir(destination)).length, 0, 'Choose an empty case directory');
const diameter = 0.1066, speed = advance * rpm / 60 * diameter;
const omega = -2 * Math.PI * rpm / 60;
const k = 1.5 * (speed * 0.01) ** 2, turbOmega = Math.sqrt(k) / (0.09 ** 0.25 * 0.07 * diameter);
const dot = (a,b) => a.reduce((s, x, i) => s + x * b[i], 0);
const cross = (a,b) => [a[1]*b[2]-a[2]*b[1], a[2]*b[0]-a[0]*b[2], a[0]*b[1]-a[1]*b[0]];
const difference = (a,b) => a.map((x,i) => x-b[i]);

const tmp = await mkdtemp(join(tmpdir(), 'onrt-cad-'));
let measuredDiameter = 0;
try {
  await copyFile(source, join(tmp, 'propeller.igs'));
  await writeFile(join(tmp, 'blade.geo'), `SetFactory("OpenCASCADE");
Merge "propeller.igs";
a() = CenterOfMass Surface {1};
b() = CenterOfMass Surface {2};
Printf("%.16g %.16g %.16g %.16g %.16g %.16g", a(0),a(1),a(2),b(0),b(1),b(2)) > "centres.txt";
Mesh.MeshSizeMax = 1.1;
Mesh.MeshSizeFromCurvature = 24;
Mesh.Binary = 0;
`);
  execFileSync(process.env.GMSH || 'gmsh', ['blade.geo','-2','-format','msh2','-o','blade.msh','-v','2'], {cwd: tmp, stdio:'inherit'});
  const ends = (await readFile(join(tmp, 'centres.txt'), 'utf8')).trim().split(/\s+/).map(Number);
  assert(ends.length === 6 && ends.every(Number.isFinite));
  const a = ends.slice(0,3), b = ends.slice(3);
  const delta = difference(b,a), axis = delta.map(x => x / Math.hypot(...delta));
  const up = cross(axis, [0,1,0]), basis = [axis, cross(up, axis), up];
  const origin = a.map((x,i) => (x+b[i])*0.5);
  const msh = (await readFile(join(tmp,'blade.msh'), 'utf8')).split(/\r?\n/);
  const nodes = new Map(), start = msh.indexOf('$Nodes'), elements = msh.indexOf('$Elements');
  assert(start >= 0 && elements > start);
  for (let i = start+2; i < start+2+Number(msh[start+1]); i++) {
    const [id, ...xyz] = msh[i].trim().split(/\s+/).map(Number);
    const p = basis.map(v => 0.001 * dot(v, difference(xyz,origin)));
    measuredDiameter = Math.max(measuredDiameter, 2*Math.hypot(p[1], p[2]));
    nodes.set(id,p);
  }
  assert(Math.abs(measuredDiameter - diameter) < 0.0005, 'Tessellated tip diameter out of tolerance');
  const stl = ['solid propeller'];
  for (let i = elements+2; i < elements+2+Number(msh[elements+1]); i++) {
    const row = msh[i].trim().split(/\s+/).map(Number);
    if (row[1] !== 2) continue;
    const [p,q,r] = row.slice(3+row[2]).map(id => nodes.get(id));
    const normal = cross(difference(q,p),difference(r,p)), length = Math.hypot(...normal);
    if (length < 1e-15) continue;
    stl.push('facet normal '+normal.map(x => x/length).join(' '), 'outer loop',
      ...[p,q,r].map(v => 'vertex '+v.join(' ')), 'endloop', 'endfacet');
  }
  assert(stl.length > 1);
  await mkdir(join(destination,'constant/triSurface'), {recursive:true});
  await writeFile(join(destination,'constant/triSurface/propeller.stl'), stl.join('\n')+'\nendsolid propeller\n');
} finally {
  await rm(tmp, {recursive:true, force:true});
}
await mkdir(join(destination,'0'));
await mkdir(join(destination,'system'));
async function write(path, body, kind='dictionary') {
  const header = 'FoamFile { version 2.0; format ascii; class '+kind+'; object '+basename(path)+'; }\n';
  await writeFile(join(destination,path),header+body+'\n');
}


await write("system/meshQualityDict", `#includeEtc "caseDicts/mesh/generation/meshQualityDict.cfg"`);
await write("system/blockMeshDict", `
scale ${diameter};
vertices ((-3 -2 -2)(6 -2 -2)(6 2 -2)(-3 2 -2)(-3 -2 2)(6 -2 2)(6 2 2)(-3 2 2));
blocks (hex (0 1 2 3 4 5 6 7) (72 32 32) simpleGrading (1 1 1));
boundary (
 inlet {type patch; faces ((0 4 7 3));}
 outlet {type patch; faces ((1 2 6 5));}
 sides {type patch; faces ((0 1 5 4)(3 7 6 2)(0 3 2 1)(4 5 6 7));}
);
`);
await write("system/snappyHexMeshDict", `
#includeEtc "caseDicts/mesh/generation/snappyHexMeshDict.cfg"
castellatedMesh true; snap true; addLayers false;
geometry {
 propeller.stl {type triSurfaceMesh; name propeller;}
 rotor {type searchableCylinder; point1 (-0.034 0 0); point2 (0.034 0 0); radius 0.071;}
}
castellatedMeshControls {
 maxLocalCells 3000000; maxGlobalCells 3000000; minRefinementCells 0;
 nCellsBetweenLevels 3; features (); resolveFeatureAngle 35;
 refinementSurfaces { propeller {level (${refinement} ${refinement}); patchInfo {type wall;} } }
 refinementRegions { rotor {mode inside; levels ((1e15 ${refinement-1}));} }
 locationInMesh (-0.2 0.011 0.013); allowFreeStandingZoneFaces true;
}
meshQualityControls {
#includeEtc "caseDicts/mesh/generation/meshQualityDict.cfg"
}
mergeTolerance 1e-7;
`);
await write("system/topoSetDict", `
actions (
 {name rotorCells; type cellSet; action new; source cylinderToCell;
  p1 (-0.034 0 0); p2 (0.034 0 0); radius 0.071;}
 {name rotor; type cellZoneSet; action new; source setToCellZone; set rotorCells;}
);
`);
await write("constant/MRFProperties", `
propellerFrame {cellZone rotor; active yes; nonRotatingPatches (); origin (0 0 0); axis (1 0 0); omega ${omega};}
`);
await write("constant/transportProperties", `transportModel Newtonian; nu [0 2 -1 0 0 0 0] 1.054e-6;`);
await write("constant/turbulenceProperties", `simulationType RAS; RAS {RASModel kOmegaSST; turbulence on; printCoeffs on;}`);
await write("system/controlDict", `
application simpleFoam; startFrom startTime; startTime 0; stopAt endTime; endTime 300;
deltaT 1; writeControl timeStep; writeInterval 100; purgeWrite 2; writeFormat binary;
runTimeModifiable false;
functions {
 wallStress {type wallShearStress; libs (fieldFunctionObjects); patches (propeller); writeControl writeTime;}
 wallComponents {type components; libs (fieldFunctionObjects); field U; writeControl writeTime;}
 shaftLoads {type forces; libs (forces); patches (propeller); rho rhoInf; rhoInf 998.6;
 CofR (0 0 0); writeControl timeStep; writeInterval 1;}
}
`);
await write("system/fvSchemes", `
ddtSchemes {default steadyState;}
gradSchemes {default cellLimited Gauss linear 1;}
divSchemes {default none; div(phi,U) bounded Gauss linearUpwind grad(U);
 div(phi,k) bounded Gauss upwind; div(phi,omega) bounded Gauss upwind;
 div((nuEff*dev2(T(grad(U))))) Gauss linear;}
laplacianSchemes {default Gauss linear limited 0.5;}
interpolationSchemes {default linear;}
snGradSchemes {default limited 0.5;}
wallDist {method meshWave;}
`);
await write("system/fvSolution", `
solvers {
 p {solver GAMG; smoother GaussSeidel; tolerance 1e-7; relTol 0.05;}
 "(U|k|omega)" {solver smoothSolver; smoother symGaussSeidel; tolerance 1e-7; relTol 0.08;}
}
SIMPLE {nNonOrthogonalCorrectors 1; consistent yes;}
relaxationFactors {fields {p 0.25;} equations {U 0.6; k 0.5; omega 0.5;}}
`);
for (const [field, units, initial, inlet, outlet, side, wall] of [
  ['U', '0 1 -1', '('+speed+' 0 0)', 'fixedValue', 'zeroGradient', 'slip', 'noSlip'],
  ['p', '0 2 -2', '0', 'zeroGradient', 'fixedValue', 'zeroGradient', 'zeroGradient'],
  ['k', '0 2 -2', k, 'fixedValue', 'zeroGradient', 'zeroGradient', 'kqRWallFunction'],
  ['omega', '0 0 -1', turbOmega, 'fixedValue', 'zeroGradient', 'zeroGradient', 'omegaWallFunction'],
  ['nut', '0 2 -1', '0', 'calculated', 'calculated', 'calculated', 'nutkWallFunction'],
]) {
  const bcs = [inlet,outlet,side,wall].map((type,i) => ['inlet','outlet','sides','propeller'][i]+' { type '+type+'; value uniform '+initial+'; }');
  const body = 'dimensions ['+units+' 0 0 0 0];\ninternalField uniform '+initial+';\nboundaryField {'+bcs.join('\n')+'}';
  await write('0/'+field, body, field === 'U' ? 'volVectorField' : 'volScalarField');
}
await writeFile(join(destination,'case.json'), JSON.stringify({J:advance, rpm, diameter_m:diameter,
  measured_mesh_diameter_m:measuredDiameter, rho_kg_m3:998.6, refinement}, null, 2)+'\n');
