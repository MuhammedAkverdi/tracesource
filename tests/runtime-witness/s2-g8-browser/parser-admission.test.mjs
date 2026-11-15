import test from 'node:test';
import assert from 'node:assert/strict';
import { parserAdmission } from '../../../pilot/runtime-witness/BrowserParserSpike/ParserAdmission.mjs';
import { snapshotDocument, pathStructure } from '../../../pilot/runtime-witness/BrowserParserSpike/DOMSnapshotTree.mjs';

const clean={responseBodyHashEqual:true,boundDocumentLoader:true,snapshotPathEqual:true,snapshotNodeBound:true,
  mutationProfileSupported:true,observationComplete:true,readStable:true,targetTouched:false,ancestorTouched:false};
test('all EK4(C) checks observed never grant host capability or claims',()=> {
  assert.deepEqual(parserAdmission(clean),{state:'OBSERVED',code:'RW_S2_PARSER_REQUIRED_CHECKS_OBSERVED',confirmedClaims:0});
  assert.equal(parserAdmission({...clean,state:'CONFIRMED',hostCertified:true}).state,'OBSERVED');
});
for (const key of Object.keys(clean)) for (const value of [undefined,null,!clean[key],'true',1])
  test(`missing or forged parser predicate ${key}/${String(value)}`,()=> {
    const result=parserAdmission({...clean,[key]:value}); assert.equal(result.state,'UNVERIFIED');assert.equal(result.confirmedClaims,0);
  });
const make=()=>({strings:['frame','#document','','HTML','BODY','BUTTON','id','target'],documents:[{frameId:0,nodes:{
  nodeType:[9,1,1,1],parentIndex:[-1,0,1,2],nodeName:[1,3,4,5],nodeValue:[2,2,2,2],
  backendNodeId:[10,11,12,13],attributes:[[],[],[],[6,7]]}}]});
test('bounded DOMSnapshot preserves raw node identity and exact ancestor path',()=> {
  const r=snapshotDocument(make(),'frame');assert.equal(r.root.children[0].children[0].children[0].backendNodeId,13);
  assert.ok(pathStructure(r.tree,[0,0,0]));
});
test('CDP empty optional string sentinel and document doctype IDs are preserved',()=> {
  const x=make(),n=x.documents[0].nodes;n.nodeValue.fill(-1);n.attributes[3]=[6,-1];
  assert.equal(snapshotDocument(x,'frame').root.children[0].children[0].children[0].tree[3][0][1],'');
  n.nodeType[3]=10;n.attributes[3]=[];x.documents[0].publicId=-1;x.documents[0].systemId=-1;
  assert.deepEqual(snapshotDocument(x,'frame').root.children[0].children[0].children[0].tree.slice(6),['','']);
  n.nodeValue[3]=-2;assert.throws(()=>snapshotDocument(x,'frame'),/STRING_INDEX/);
});
for(const [name,mutate] of [
  ['foreign frame',x=>x.documents[0].frameId=2],['foreign document',x=>x.documents.push(x.documents[0])],
  ['duplicate backend id',x=>x.documents[0].nodes.backendNodeId[3]=12],
  ['missing node array',x=>delete x.documents[0].nodes.attributes],
  ['cyclic parent',x=>x.documents[0].nodes.parentIndex[3]=3],
  ['foreign content document',x=>x.documents[0].nodes.contentDocumentIndex={index:[3],value:[1]}],
  ['shadow root',x=>x.documents[0].nodes.shadowRootType={index:[3],value:[2]}],
  ['invalid string',x=>x.documents[0].nodes.nodeName[3]=99],
  ['invalid attributes',x=>x.documents[0].nodes.attributes[3]=[6]],
  ['duplicate attributes',x=>x.documents[0].nodes.attributes[3]=[6,7,6,7]],
  ['template',x=>{x.strings.push('TEMPLATE');x.documents[0].nodes.nodeName[3]=8;}]
])test(`invalid DOMSnapshot fails closed: ${name}`,()=>{const x=make();mutate(x);assert.throws(()=>snapshotDocument(x,'frame'),/G8_BROWSER_/);});
test('path comparison includes earlier siblings and excludes later independent siblings',()=> {
  const tree=snapshotDocument(make(),'frame').tree;
  tree[4][0][4][0][4].unshift([1,'I','',[],[],null]);
  const before=JSON.stringify(pathStructure(tree,[0,0,1]));
  tree[4][0][4][0][4].push([1,'SECTION','',[],[],null]);
  assert.equal(JSON.stringify(pathStructure(tree,[0,0,1])),before);
  tree[4][0][4][0][4][0][1]='B';
  assert.notEqual(JSON.stringify(pathStructure(tree,[0,0,1])),before);
});
