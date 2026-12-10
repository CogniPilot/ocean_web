import {readFile} from 'node:fs/promises';
import {SourceTextModule} from 'node:vm';

const root = new URL('../viewer/', import.meta.url);
const manifest = new URL('../xtask/src/pages-files.txt', import.meta.url);
const files = new Set((await readFile(manifest, 'utf8')).trim().split(/\r?\n/));
const generated = new Set(process.argv.slice(2));

function checkImport(importer, specifier) {
  if (!specifier.startsWith('.') && !specifier.startsWith('/')) return;
  const url = new URL(specifier, new URL(importer, root));
  if (!url.pathname.startsWith(root.pathname) || !(files.has(url.pathname.slice(root.pathname.length)) || generated.has(url.pathname.slice(root.pathname.length)))) {
    throw Error(importer + ' imports ' + specifier + ', which is missing from pages-files.txt');
  }
}

for (const file of files) {
  if (!/\.(?:m?js|html)$/.test(file)) continue;
  const source = await readFile(new URL(file, root), 'utf8');
  if (file.endsWith('.html')) {
    for (const [, path] of source.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)) {
      if (!/^(?:[a-z]+:|\/\/)/i.test(path)) checkImport(file, path.startsWith('/') ? path : './' + path);
    }
  } else {
    const module = new SourceTextModule(source, {identifier: file});
    for (const path of module.dependencySpecifiers) checkImport(file, path);
  }
}
console.log('Pages manifest includes every local static import.');
