// Export fixed-rate algorithms and exercise the emitted float32 C99 on this host.
import {execFileSync} from 'node:child_process';
import {join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=fileURLToPath(new URL('../',import.meta.url));
const out=resolve(process.argv[2]??join(root,'build/microduck-efmi'));
const compiler=process.env.RUMOCA??'rumoca';
const classes={
  MicroduckMicTick:'MicroduckPerception',
  MicroduckRangeTick:'MicroduckPerception',
  MicroduckSingerTick:'MicroduckSingalong',
};
const run=(command,args)=>execFileSync(command,args,{cwd:root,stdio:'inherit'});
const models=Object.keys(classes);
for(const model of models){
  run(compiler,['compile','models/embedded/'+model+'.mo','-m',model,
    '--source-root','models/'+classes[model]+'.mo','--target','galec-production','-o',out]);
}
const dirs=models.map(model=>join(out,model,'ProductionCode'));
const executable=join(out,'check-microduck');
run(process.env.CC??'cc',['-std=c99','-ffp-contract=off',...dirs.map(dir=>'-I'+dir),
  'scripts/check-microduck-efmi.c',...models.map((model,i)=>join(dirs[i],model+'.c')),
  join(dirs[0],'rumoca_galec_kernels.c'),'-lm','-o',executable]);
run(executable,[]);
