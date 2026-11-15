import test from 'node:test';
import assert from 'node:assert/strict';
import { decoderWitness, metaPrescan } from '../../../pilot/runtime-witness/BrowserParserSpike/DecoderWitness.mjs';
import { locatedDocument, mapLocatedTarget } from '../../../pilot/runtime-witness/BrowserParserSpike/LocatedParser.mjs';
const bytes = html => Buffer.from(html,'utf8');
const doc = '<!doctype html><html><head><meta charset="utf-8"></head><body><button>ş😀</button></body></html>';
const read = (html = doc, header = 'text/html; charset=utf-8', encoding = 'UTF-8') => decoderWitness(bytes(html),header,encoding);

test('transport UTF8 authority agrees with live encoding and strict codepoint offsets', () => {
  const value = read(); assert.equal(value.observation.authority,'TRANSPORT');
  assert.equal(value.observation.browserEncodingEqual,true); assert.equal(value.observation.consumptionCertified,false);
  assert.equal(value.decoded.text === doc,true); assert.equal(value.decoded.isByteBoundary(bytes(doc).length),true);
});
test('quoted UTF8 aliases and MIME parameters remain explicit transport authority', () => {
  for (const label of ['UTF-8','utf8','unicode-1-1-utf-8'])
    assert.equal(read(doc,`TEXT/HTML; boundary="a;b"; charset="${label}"`).observation.authority,'TRANSPORT');
});
test('meta charset and pragma within 1024 original bytes supply authority without transport charset', () => {
  assert.equal(read(doc,'text/html').observation.authority,'META_PRESCAN');
  const pragma = doc.replace('<meta charset="utf-8">',"<META content='text/html; charset=utf-8' HTTP-EQUIV='Content-Type'>");
  assert.equal(read(pragma,'text/html').observation.authority,'META_PRESCAN');
});
test('UTF8 BOM outranks transport and meta with original-byte offset shift', () => {
  const value = read('\ufeff'+doc,'text/html; charset=windows-1254');
  assert.equal(value.observation.authority,'BOM'); assert.equal(value.observation.bomBytes,3);
  assert.equal(value.decoded.isByteBoundary(0),true); assert.equal(value.decoded.isByteBoundary(1),false);
  assert.equal(value.decoded.byteRange(0,15).start,3);
  const plain = locatedDocument(bytes(doc)), bom = locatedDocument(bytes('\ufeff'+doc),{allowUtf8Bom:true});
  assert.deepEqual(bom.tree,plain.tree);
  const target = bom.document.childNodes[1].childNodes[1].childNodes[0];
  assert.equal(bom.decoded.byteRange(target.sourceCodeLocation.startOffset,target.sourceCodeLocation.endOffset).start,
    bytes(doc.slice(0,doc.indexOf('<button'))).length+3);
  const total=bytes('\ufeff'+doc).length;
  const mapped=mapLocatedTarget(bom,[1,1,0],[{start:0,length:total,occurrence:1,page:1,site:1,
    disposition:'LITERAL',regions:[{start:0,length:doc.length+1}]}],total);
  assert.equal(mapped.disposition,'LITERAL'); assert.equal(mapped.byteRange.start,bytes(doc.slice(0,doc.indexOf('<button'))).length+3);
});
test('transport precedence ignores contradictory meta without guessing', () => {
  const value = read(doc.replace('charset="utf-8"','charset="windows-1254"'));
  assert.equal(value.observation.authority,'TRANSPORT');
});
test('commented declaration, content without pragma and late meta cannot establish UTF8', () => {
  for (const html of ['<!-- <meta charset=utf-8> --><button>x</button>',
    '<meta content="text/html; charset=utf-8"><button>x</button>', ' '.repeat(1024)+'<meta charset=utf-8>'])
    assert.throws(()=>read(html,'text/html'),/G8_BROWSER_DECODER_PROFILE_UNSUPPORTED/);
});
test('first duplicate attribute and first meta declaration control prescan', () => {
  assert.equal(metaPrescan(bytes('<meta charset=utf-8 charset=windows-1254>')).first,'utf-8');
  assert.throws(()=>read('<meta charset=windows-1254 charset=utf-8><meta charset=utf-8>','text/html'),
    /G8_BROWSER_DECODER_PROFILE_UNSUPPORTED/);
});
test('duplicate charset, malformed transport, incomplete meta and conflicting pragma fail closed', () => {
  assert.throws(()=>read(doc,'text/html; charset=utf-8; charset=utf-8'),/G8_DECODER_TRANSPORT_AMBIGUOUS/);
  for (const header of ['text/html; charset=utf-8, text/html','text/html; charset="utf-8','application/xhtml+xml'])
    assert.throws(()=>read(doc,header),/G8_BROWSER_DECODER_PROFILE_UNSUPPORTED/);
  assert.throws(()=>read('<meta charset="utf-8','text/html'),/G8_DECODER_META_PRESCAN_INCOMPLETE/);
  assert.throws(()=>read('<meta http-equiv=content-type content="charset=utf-8; charset=utf-8">','text/html'),/G8_DECODER_META_AMBIGUOUS/);
});
test('live browser encoding disagreement, unsupported BOM and invalid UTF8 never become candidates', () => {
  assert.throws(()=>read(doc,undefined,'windows-1254'),/G8_DECODER_BROWSER_ENCODING_MISMATCH/);
  assert.throws(()=>decoderWitness(Uint8Array.of(255,254,60,0),'text/html','UTF-8'),/G8_BROWSER_DECODER_PROFILE_UNSUPPORTED/);
  assert.throws(()=>decoderWitness(Uint8Array.of(0xc0,0x80),'text/html; charset=utf-8','UTF-8'),/G8_LOCATED_INVALID_UTF8/);
});
