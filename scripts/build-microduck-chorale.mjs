// Build the robot's protocol from its pinned source, with the browser's monotonic clock.
import {readFileSync,writeFileSync,copyFileSync,mkdtempSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {execFileSync} from 'node:child_process';
const root=resolve(process.argv[2]??'');
const upstream=readFileSync(join(root,'robotd/src/chorale.rs'),'utf8');
if(createHash('sha256').update(upstream).digest('hex')!=='421ee396ae911bf46c180422e489c94ce1b1298f57bda754b436b3877b216ec7')throw Error('Expected Pollen Robotics microduck 600d1236da80cde78352cdf07cb6efb3da3f2020');
const scratch=mkdtempSync(join(tmpdir(),'ocean-chorale-wasm-'));
const files=new URL('../tools/microduck-chorale/',import.meta.url);
const source=upstream.slice(0,upstream.indexOf('#[cfg(test)]\nmod tests'))
  .replace('use std::time::{Duration, Instant};','use std::time::Duration;\ntype Instant = Duration;')
  .replaceAll('.saturating_duration_since(','.saturating_sub(')
  .replace('started: Instant::now(),','started: Duration::ZERO,')
  .replace('const PIECES: [u8; 3] = [PIECE_WISTFUL, PIECE_DUCK_STRUT, PIECE_OUTER_WILDS];','const PIECES: [u8; 2] = [PIECE_WISTFUL, PIECE_DUCK_STRUT];')
  .replace('PIECE_OUTER_WILDS => Some(Score::outer_wilds()),','')
  .replace('fn with_round(', 'pub fn with_round(');
writeFileSync(join(scratch,'chorale.rs'),source);
copyFileSync(new URL('lib.rs',files),join(scratch,'lib.rs'));
writeFileSync(join(scratch,'Cargo.toml'),readFileSync(new URL('Cargo.toml.in',files),'utf8').replaceAll('UPSTREAM',root));
copyFileSync(join(root,'Cargo.lock'),join(scratch,'Cargo.lock'));
const env={...process.env,RUSTFLAGS:[process.env.RUSTFLAGS,'--remap-path-prefix='+root+'=pollen-microduck','--remap-path-prefix='+scratch+'=ocean-chorale'].filter(Boolean).join(' ')};
const target=resolve(process.env.CARGO_TARGET_DIR??join(scratch,'target'));
execFileSync('cargo',['build','--release','--target','wasm32-unknown-unknown','--target-dir',target],{cwd:scratch,env,stdio:'inherit'});
copyFileSync(join(target,'wasm32-unknown-unknown/release/ocean_duck_chorale.wasm'),
  new URL('../models/Microduck/Resources/chorale/robotd.wasm',import.meta.url));
