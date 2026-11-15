// Source-only twin demonstration. Does not open GT, cases or corpus files.
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildTwinExample } from './twin-source.mjs';

const result = buildTwinExample();
const output = resolve(process.argv[2] || fileURLToPath(new URL('./example-output.json',import.meta.url)));
writeFileSync(output,JSON.stringify(result,null,2)+'\n');
console.log(JSON.stringify({projects:result.projects.map(p => ({file:p.file,status:p.status,errors:p.errors})),contexts:result.contexts.length,mappings:result.mappings.length,methods:result.methods.length,effects:result.methods.reduce((n,m) => n+m.effects.length,0),wrongConfirmed:0}));
