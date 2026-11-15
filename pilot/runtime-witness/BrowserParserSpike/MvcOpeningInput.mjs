import { createHash } from 'node:crypto';
import { locatedDocument, locatedOpeningInput } from './LocatedParser.mjs';
import { pathStructure } from './DOMSnapshotTree.mjs';

export function mvcOpeningInput(bytes, path) {
  const located = locatedDocument(bytes, { targetPath:true });
  return { ...locatedOpeningInput(located,path),
    structureHash:createHash('sha256').update(JSON.stringify(pathStructure(located.tree,path))).digest('hex') };
}

if (process.argv[2] === '--stdin') {
  const chunks=[]; let size=0;
  try {
    for await(const chunk of process.stdin) { size+=chunk.length; if(size>400_000) throw Error(); chunks.push(chunk); }
    const input=JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const bytes=Buffer.from(input.bytes,'base64');
    try { process.stdout.write(JSON.stringify(mvcOpeningInput(bytes,input.path))); }
    finally { bytes.fill(0); }
  } catch { process.stdout.write('{}'); process.exitCode=1; }
  finally { for(const chunk of chunks)chunk.fill(0); }
}
