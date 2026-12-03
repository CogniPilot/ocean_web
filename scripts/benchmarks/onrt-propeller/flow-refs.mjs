import {readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {sourceDescription} from '../../fmi-source-description.mjs';

const directory = process.argv[2];
const {token, variables} = sourceDescription(await readFile(join(directory, 'PropellerFlow/modelDescription.xml'), 'utf8'));
const groups = {
  input: ['populations', 'fraction', 'y', 'z', 'omega', 'nu', 'cs', 'wallTensor'],
  output: ['post', 'force', 'velocity', 'pressure'],
};
const lines = [`#define FLOW_TOKEN ${JSON.stringify(token)}`];
for (const [group, names] of Object.entries(groups)) {
  lines.push(`static const fmi3ValueReference ${group}_refs[] = {${names.map(name => variables[name][0]).join(',')}};`);
}
await writeFile(join(directory, 'flow_refs.h'), lines.join('\n') + '\n');
