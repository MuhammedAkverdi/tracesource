import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, mkdtemp, cp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, relative, isAbsolute } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyVendor } from '../../../pilot/runtime-witness/BrowserParserSpike/VendorIntegrity.mjs';
import { strictUtf8, locatedDocument, mapLocatedTarget } from '../../../pilot/runtime-witness/BrowserParserSpike/LocatedParser.mjs';

const vendor = fileURLToPath(new URL('../../../pilot/runtime-witness/vendor/',import.meta.url));
const shell = '<!doctype html><html><head><meta charset="utf-8"></head><body>';
const input = inner => Buffer.from(shell+inner+'</body></html>','utf8');
function pathFor(document,id) {
  function find(node,path) {
    if (node.attrs?.some(a => a.name === 'id' && a.value === id)) return path;
    for (let i=0;i<(node.childNodes?.length ?? 0);i++) {
      const result = find(node.childNodes[i],[...path,i]); if(result) return result;
    }
  }
  return find(document,[]);
}
function owners(length,disposition='LITERAL') {
  return [{start:0,length,occurrence:1,page:1,site:1,disposition,regions:[{start:70,length:600}]}];
}
function mapping(bytes,id='target',ranges=owners(bytes.length)) {
  const located = locatedDocument(bytes);
  return mapLocatedTarget(located,pathFor(located.document,id),ranges,bytes.length);
}

test('offline vendor manifest pins all 27 distribution/license/metadata files', async () => {
  assert.equal(verifyVendor().files,27);
  const manifest = JSON.parse(await readFile(join(vendor,'manifest.json')));
  assert.equal(manifest.tarballIntegrityVerified,false);
  for(const file of manifest.files.filter(f=>f.path.endsWith('.js'))) {
    const source = await readFile(join(vendor,file.path),'utf8');
    const imports = [...source.matchAll(/(?:from\s*|import\s*)['"]([^'"]+)['"]/g)].map(m=>m[1]);
    assert.equal(imports.every(spec=>spec.startsWith('.')),true,'all imports must be vendor-relative');
    assert.equal(source.includes('node_modules'),false);
  }
});

test('rewritten vendor file, rewritten manifest and added file cannot self-admit', async () => {
  const work = await mkdtemp(join(tmpdir(),'trace-g8-vendor-'));
  try {
    await cp(vendor,work,{recursive:true});
    const file = join(work,'parse5-7.2.1/dist/index.js'), original = await readFile(file);
    await writeFile(file,Buffer.concat([original,Buffer.from('\n')]));
    assert.throws(()=>verifyVendor(work),/G8_VENDOR_FILE_MISMATCH/);
    await writeFile(file,original); await writeFile(join(work,'parse5-7.2.1/extra.js'),'');
    assert.throws(()=>verifyVendor(work),/G8_VENDOR_FILE_SET_MISMATCH/);
    await writeFile(join(work,'manifest.json'),'{}');
    assert.throws(()=>verifyVendor(work),/G8_VENDOR_MANIFEST_MISMATCH/);
    assert.equal(verifyVendor().files,27,'independent original remains valid');
  } finally {
    const base=resolve(tmpdir()), target=resolve(work), rel=relative(base,target);
    if(!rel || rel.startsWith('..') || isAbsolute(rel)) throw Error('G8_VENDOR_TEST_CLEANUP_SCOPE');
    await rm(target,{recursive:true,force:true});
  }
});

test('strict UTF8 positions preserve CRLF, entities and emoji without interior surrogate boundaries', () => {
  const decoded = strictUtf8(Buffer.from('ş😀\r\n&amp;'));
  assert.deepEqual(decoded.byteRange(1,3),{start:2,length:4});
  assert.deepEqual(decoded.byteRange(3,5),{start:6,length:2});
  assert.throws(()=>decoded.byteRange(2,3),/G8_LOCATED_OFFSET_INVALID/);
  assert.throws(()=>decoded.byteRange(1,2),/G8_LOCATED_OFFSET_INVALID/);
  const bytes=input('ş😀\r\n<button id="target">ş😀&amp;</button>');
  const mapped=mapping(bytes);
  assert.equal(mapped.byteRange.start,Buffer.byteLength(shell+'ş😀\r\n'));
  assert.equal(mapped.byteRange.length,Buffer.byteLength('<button id="target">ş😀&amp;</button>'));
  assert.equal(mapped.disposition,'LITERAL'); assert.equal(mapped.confirmedClaims,0);
});

test('invalid UTF8 and BOM cannot enter the decoder profile',()=> {
  assert.throws(()=>strictUtf8(Buffer.from([0xc0,0xaf])),/G8_LOCATED_INVALID_UTF8/);
  assert.throws(()=>strictUtf8(Buffer.from([0xed,0xa0,0x80])),/G8_LOCATED_INVALID_UTF8/);
  assert.throws(()=>strictUtf8(Buffer.from([0xef,0xbb,0xbf,0x61])),/G8_LOCATED_DECODER_UNSUPPORTED/);
});

test('same serialized elements map distinct occurrences by tree position',()=> {
  const bytes=input('<button id="target">same</button><button id="second">same</button>');
  const first=mapping(bytes), second=mapping(bytes,'second');
  assert.ok(second.byteRange.start>=first.byteRange.start+first.byteRange.length);
  assert.equal(first.state,'OBSERVED'); assert.equal(second.confirmedClaims,0);
});

test('multiple actual writes preserve owner boundaries and TRANSFORM disposition',()=> {
  const bytes=input('<button id="target">same</button>');
  const start=Buffer.byteLength(shell), end=start+Buffer.byteLength('<button id="target">same</button>');
  const ranges=[{...owners(bytes.length)[0],length:start},
    {...owners(bytes.length,'TRANSFORM')[0],start,length:end-start,occurrence:2,site:2},
    {...owners(bytes.length)[0],start:end,length:bytes.length-end,occurrence:3,site:3}];
  const mapped=mapping(bytes,'target',ranges);
  assert.equal(mapped.disposition,'TRANSFORM'); assert.equal(mapped.owners.length,1);
  assert.equal(mapped.owners[0].occurrence,2);
  assert.equal(mapped.sourcePrecision,'EMITTER_REGION');
});

test('emitter gap, overlap, foreign-length or missing region fails closed',()=> {
  const bytes=input('<button id="target">same</button>');
  for(const fields of [{start:1},{length:bytes.length-1},{regions:[]},{occurrence:0},{disposition:'CONFIRMED'}])
    assert.throws(()=>mapping(bytes,'target',[{...owners(bytes.length)[0],...fields}]),/G8_LOCATED_EMITTER_INCOMPLETE/);
  const located=locatedDocument(bytes);
  assert.throws(()=>mapLocatedTarget(located,pathFor(located.document,'target'),owners(bytes.length),bytes.length+1),/G8_LOCATED_EMITTER_INCOMPLETE/);
  const unicode=input('<button id="target">😀</button>'), cut=Buffer.byteLength(shell+'<button id="target">')+1;
  assert.throws(()=>mapping(unicode,'target',[
    {...owners(unicode.length)[0],length:cut},
    {...owners(unicode.length)[0],start:cut,length:unicode.length-cut,occurrence:2}
  ]),/G8_LOCATED_EMITTER_INCOMPLETE/);
});

test('implicit tbody target and omitted end tag fail while repaired independent sibling stays mapped',()=> {
  assert.throws(()=>mapping(input('<table id="target"><tr><td>cell</td></tr></table>')),/G8_LOCATED_REPAIRED_TARGET/);
  assert.throws(()=>mapping(input('<button id="target">text')),/G8_LOCATED_REPAIRED_TARGET/);
  assert.throws(()=>mapping(input('<table><button id="target">same</button><tr><td>cell</td></tr></table>')),/G8_LOCATED_REPAIRED_TARGET/);
  const mapped=mapping(input('<table><b>foster</b><tr><td>cell</td></tr></table><button id="target">same</button>'));
  assert.equal(mapped.disposition,'LITERAL');
});

test('script, event-handler, noscript, custom element and foreign content profiles cannot yield offsets candidate',()=> {
  for(const extra of ['<script></script>','<img onerror="void 0">','<noscript>x</noscript>','<g8-custom></g8-custom>','<svg></svg>'])
    assert.throws(()=>mapping(input('<button id="target">same</button>'+extra)),/G8_LOCATED_PARSER_CONTEXT_UNSUPPORTED/);
});
