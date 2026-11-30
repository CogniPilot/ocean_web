// Initialize the steady RANS case and sampling on an OpenFOAM polyMesh.
import {mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';

const directory=process.argv[2];
if(!directory)throw Error('Pass the CFD case directory');
const u=Math.sqrt(2*32.5/1.225), intensity=.03, k=1.5*(u*intensity)**2;
const omega=Math.sqrt(k)/(.09**.25*.035);
const uniform=value=>`uniform ${value}`;
const fixed=value=>`type fixedValue; value ${uniform(value)};`;
const boundaries=['xmin','xmax','ymin','ymax','zmin','zmax','body'];
function write(folder,name,kind,body){
  mkdirSync(join(directory,folder),{recursive:true});
  writeFileSync(join(directory,folder,name),`FoamFile { version 2.0; format ascii; class ${kind}; object ${name}; }\n${body}\n`);
}
function field(name,dimensions,value,inlet,outlet,wall,far='type zeroGradient;'){
  const conditions=[inlet,outlet,far,far,far,far,wall];
  const patch=boundaries.map((boundary,index)=>`${boundary} { ${conditions[index]} }`).join('\n');
  write('0',name,name==='U'?'volVectorField':'volScalarField',`dimensions ${dimensions};
internalField ${uniform(value)};
boundaryField {\n${patch}\n}`);
}
const zero='type zeroGradient;';
field('U','[0 1 -1 0 0 0 0]',`(${u} 0 0)`,fixed(`(${u} 0 0)`),zero,'type noSlip;','type slip;');
field('p','[0 2 -2 0 0 0 0]',0,zero,fixed(0),zero);
field('k','[0 2 -2 0 0 0 0]',k,fixed(k),zero,`type kqRWallFunction; value ${uniform(k)};`);
field('omega','[0 0 -1 0 0 0 0]',omega,fixed(omega),zero,`type omegaWallFunction; value ${uniform(omega)};`);
field('nut','[0 2 -1 0 0 0 0]',0,'type calculated; value uniform 0;',
  'type calculated; value uniform 0;','type nutkWallFunction; value uniform 0;','type calculated; value uniform 0;');
write('constant','transportProperties','dictionary','transportModel Newtonian; nu [0 2 -1 0 0 0 0] 1.5e-5;');
write('constant','turbulenceProperties','dictionary','simulationType RAS; RAS { RASModel kOmegaSST; turbulence on; printCoeffs on; }');
write('system','controlDict','dictionary',`application simpleFoam;
startFrom startTime; startTime 0; stopAt endTime; endTime 400;
deltaT 1; writeControl timeStep; writeInterval 100; purgeWrite 2;
writeFormat ascii; writePrecision 8; writeCompression off;
functions {
  coefficients {
    type forceCoeffs; libs (forces); patches (body); rho rhoInf; rhoInf 1.225;
    dragDir (1 0 0); liftDir (0 1 0); pitchAxis (0 0 1); CofR (0 0 0.6);
    magUInf ${u}; lRef 0.49; Aref 1.8; writeControl timeStep; writeInterval 5;
  }
}`);
write('system','fvSchemes','dictionary',`ddtSchemes { default steadyState; }
gradSchemes { default Gauss linear; grad(U) cellLimited Gauss linear 1; }
divSchemes {
  default none;
  div(phi,U) bounded Gauss linearUpwind grad(U);
  div(phi,k) bounded Gauss upwind;
  div(phi,omega) bounded Gauss upwind;
  div((nuEff*dev2(T(grad(U))))) Gauss linear;
}
laplacianSchemes { default Gauss linear limited 0.5; }
interpolationSchemes { default linear; }
snGradSchemes { default limited 0.5; }
wallDist { method meshWave; }`);
write('system','fvSolution','dictionary',`solvers {
  p { solver GAMG; smoother GaussSeidel; tolerance 1e-7; relTol 0.04; }
  "(U|k|omega)" { solver smoothSolver; smoother symGaussSeidel; tolerance 1e-8; relTol 0.08; }
}
SIMPLE { nNonOrthogonalCorrectors 1; residualControl { p 1e-5; U 1e-6; "(k|omega)" 1e-6; } }
relaxationFactors { fields { p 0.3; } equations { U 0.6; k 0.6; omega 0.6; } }`);
write('system','decomposeParDict','dictionary','numberOfSubdomains 4; method scotch;');
for(const level of ['0.85','1.28','1.72','2.18','2.61']){
  const name=`stream${level.replace('.','')}`;
  write('system',name,'dictionary',`nLines 15;
start (-2.35 -0.95 ${level});
end (-2.35 0.95 ${level});
fields (U p k nut);
#includeEtc "caseDicts/postProcessing/visualization/streamlines.cfg"`);
}
const slotLevels=['0.85','1.28','1.72','2.18'];
for(const level of slotLevels){
  const name=`slot${level.replace('.','')}`;
  write('system',name,'dictionary',`nLines 13;
start (-0.13 -0.28 ${level});
end (-0.13 0.32 ${level});
fields (U p k nut);
#includeEtc "caseDicts/postProcessing/visualization/streamlines.cfg"`);
}
const nx=61,ny=31,nz=25;
const x0=-1.15,y0=-.52,z0=.61,dx=.04,dy=.035,dz=.0925;
const sliceSets=Array.from({length:nz},(_,k)=>{
  const points=[];
  for(let j=0;j<ny;j++)for(let i=0;i<nx;i++)
    points.push(`(${(x0+i*dx).toFixed(6)} ${(y0+j*dy).toFixed(6)} ${(z0+k*dz).toFixed(6)})`);
  return `slice${k} { type cloud; axis xyz; points (\n${points.join('\n')}\n); }`;
});
write('system','volumeSlices','dictionary',`type sets;
libs (sampling);
interpolationScheme cellPoint;
setFormat raw;
fields (p U);
sets (\n${sliceSets.join('\n')}\n);`);
writeFileSync(join(directory,'slice-grid.json'),JSON.stringify({nx,ny,nz,x0,y0,z0,dx,dy,dz,slotLevels}));
