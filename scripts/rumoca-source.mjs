import {fileURLToPath} from 'node:url';
import {resolve} from 'node:path';

// The Nix shell and source-build checkout use the same flake.lock revision.
export const rumocaLibrary = process.env.RUMOCA_LIBRARY ??
  fileURLToPath(new URL('../.deps/rumoca-library/modelica/', import.meta.url));

export function rumocaSource(className) {
  return resolve(rumocaLibrary, className.replaceAll('.', '/') + '.mo');
}
