import { parse } from './VendorIntegrity.mjs';

const limit = 8192;
const htmlNamespace = 'http://www.w3.org/1999/xhtml';
const voidTags = new Set(['area','base','br','col','embed','hr','img','input','link','meta','param','source','track','wbr']);
const fail = code => { throw Error(code); };

// Exact inverse of strict UTF8 decoding. Surrogate interiors are NOT boundaries.
export function strictUtf8(bytes, { allowUtf8Bom = false } = {}) {
  const bom = bytes?.[0] === 0xef && bytes?.[1] === 0xbb && bytes?.[2] === 0xbf ? 3 : 0;
  if (!(bytes instanceof Uint8Array) || bytes.length > 256_000 || bom && !allowUtf8Bom)
    fail('G8_LOCATED_DECODER_UNSUPPORTED');
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { fail('G8_LOCATED_INVALID_UTF8'); }
  if (!Buffer.from(text, 'utf8').equals(Buffer.from(bytes.subarray(bom)))) fail('G8_LOCATED_DECODER_UNSUPPORTED');
  const offsets = Array(text.length + 1).fill(null); offsets[0] = bom;
  let byte = bom;
  for (let i = 0; i < text.length;) {
    const point = text.codePointAt(i), width = point > 0xffff ? 2 : 1;
    byte += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
    i += width; offsets[i] = byte;
  }
  const boundaries = new Set(offsets.filter(value => value !== null));
  if (bom) boundaries.add(0); // Complete BOM may belong to the first emitter write.
  return { text, byteLength: bytes.length, isByteBoundary:value => boundaries.has(value), byteRange(start, end) {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end <= start ||
        end > text.length || offsets[start] === null || offsets[end] === null) fail('G8_LOCATED_OFFSET_INVALID');
    return { start: offsets[start], length: offsets[end] - offsets[start] };
  } };
}

function serialize(node, budget) {
  if (++budget.count > limit || budget.depth++ > 128) fail('G8_LOCATED_TREE_LIMIT');
  let value;
  if (node.nodeName === '#documentType') value = [10,node.name,'',[],[],null,node.publicId,node.systemId];
  else {
    const type = node.nodeName === '#document' ? 9 : node.nodeName === '#document-fragment' ? 11 :
      node.nodeName === '#text' ? 3 : node.nodeName === '#comment' ? 8 : 1;
    if (type === 1 && node.namespaceURI !== htmlNamespace) budget.unsupported = true;
    if (type === 1 && (node.tagName.includes('-') || ['noscript','iframe','object','embed'].includes(node.tagName) ||
        node.tagName === 'template' && budget.targetPath ||
        node.tagName === 'script' && !budget.targetPath))
      budget.unsupported = true;
    if (!budget.targetPath && (node.attrs ?? []).some(a => /^on/i.test(a.name))) budget.unsupported = true;
    const attrs = (node.attrs ?? []).map(a => [a.name,a.value]).sort((a,b) => a[0]<b[0]?-1:a[0]>b[0]?1:0);
    value = [type, type === 1 ? node.tagName.toUpperCase() : node.nodeName,
      node.value ?? node.data ?? '',attrs,(node.childNodes ?? []).map(n => serialize(n,budget)),
      node.content ? serialize(node.content,budget) : null];
  }
  budget.depth--; return value;
}

export function locatedDocument(bytes, options) {
  const decoded = strictUtf8(bytes, options);
  const errors = [];
  const document = parse(decoded.text, { sourceCodeLocationInfo:true, scriptingEnabled:true,
    onParseError: e => { if (errors.length < limit) errors.push({code:e.code,start:e.startOffset,end:e.endOffset}); } });
  // Scripted replay is an observation profile only. Its caller must separately
  // prove the target path's document-start mutation history; parsing is inert.
  const budget = {count:0,depth:0,unsupported:false,targetPath:options?.targetPath === true};
  const tree = serialize(document,budget);
  return { document, tree, decoded, profileSupported:!budget.unsupported, parseErrors:errors.length,parseErrorLocations:errors };
}

function targetNode(document,path) {
  if (!Array.isArray(path) || !path.length || path.length > 128) fail('G8_LOCATED_TARGET_INVALID');
  let node = document;
  for (const index of path) {
    if (!Number.isSafeInteger(index) || index < 0 || !node.childNodes?.[index]) fail('G8_LOCATED_TARGET_INVALID');
    node = node.childNodes[index];
  }
  if (!node.tagName) fail('G8_LOCATED_TARGET_INVALID');
  return node;
}

function explicitSubtree(node,decoded,parentRange,budget) {
  if (++budget.count > limit) fail('G8_LOCATED_TREE_LIMIT');
  const loc = node.sourceCodeLocation;
  if (!loc || node.content) fail('G8_LOCATED_REPAIRED_TARGET');
  if (node.tagName && (!loc.startTag || (!voidTags.has(node.tagName) && !loc.endTag))) fail('G8_LOCATED_REPAIRED_TARGET');
  const range = decoded.byteRange(loc.startOffset,loc.endOffset);
  if (parentRange && (range.start < parentRange.start || range.start+range.length > parentRange.start+parentRange.length))
    fail('G8_LOCATED_REPAIRED_TARGET');
  let previous = range.start;
  for (const child of node.childNodes ?? []) {
    const childRange = explicitSubtree(child,decoded,range,budget);
    if (childRange.start < previous) fail('G8_LOCATED_REPAIRED_TARGET');
    previous = childRange.start+childRange.length;
  }
  return range;
}

function repairIdentity(document,target) {
  const ancestors = new Set();
  for(let node=target.parentNode;node;node=node.parentNode) ancestors.add(node);
  const start=target.sourceCodeLocation.startOffset,end=target.sourceCodeLocation.endOffset;
  const occurrences = new Map();
  function visit(node) {
    const loc=node.sourceCodeLocation;
    if(node.tagName && loc) {
      const key=loc.startOffset+':'+loc.endOffset;
      occurrences.set(key,(occurrences.get(key) ?? 0)+1);
    }
    if(node!==target && node.tagName && loc && loc.startOffset<=start && loc.endOffset>=end && !ancestors.has(node))
      fail('G8_LOCATED_REPAIRED_TARGET');
    for(const child of node.childNodes ?? []) visit(child);
    if(node.content) visit(node.content);
  }
  visit(document);
  function unique(node) {
    const loc=node.sourceCodeLocation;
    if(node.tagName && loc && occurrences.get(loc.startOffset+':'+loc.endOffset)!==1) fail('G8_LOCATED_REPAIRED_TARGET');
    for(const child of node.childNodes ?? []) unique(child);
  }
  unique(target);
  // A source element enclosing this interval must also enclose the target
  // in the actual tree. Fostered/adoption-cloned ranges cannot act as origins.
  for(const ancestor of ancestors) {
    const loc=ancestor.sourceCodeLocation;
    if(loc && (loc.startOffset>start || loc.endOffset<end)) fail('G8_LOCATED_REPAIRED_TARGET');
  }
}

// Fixture observation seam: ranges come from SAME actual managed response.
// These plain values cannot create a host receipt or a product CONFIRMED claim.
// Parser-only output. The typed host subsequently maps these boundaries to
// its retained Ticket; no caller-supplied emitter range participates here.
export function locatedOpeningInput(located, path) {
  if (!located.profileSupported) fail('G8_LOCATED_PARSER_CONTEXT_UNSUPPORTED');
  const node = targetNode(located.document,path), loc = node.sourceCodeLocation;
  explicitSubtree(node,located.decoded,null,{count:0}); repairIdentity(located.document,node);
  if (!loc?.startTag || located.parseErrorLocations.some(e => e.start >= loc.startTag.startOffset && e.start < loc.startTag.endOffset))
    fail('G8_LOCATED_OPENING_AMBIGUOUS');
  const ids = node.attrs.filter(a => a.name === 'id');
  if (ids.length !== 1 || !/^[a-zA-Z_][a-zA-Z0-9_-]{0,127}$/.test(ids[0].value)) fail('G8_LOCATED_IDENTITY_MISSING');
  let matches = 0;
  const visit = n => { if(n.attrs?.some(a=>a.name==='id' && a.value===ids[0].value)) matches++; for(const c of n.childNodes??[])visit(c); };
  visit(located.document);
  if (matches !== 1) fail('G8_LOCATED_IDENTITY_AMBIGUOUS');
  return { ...located.decoded.byteRange(loc.startTag.startOffset,loc.startTag.endOffset), selector:'#'+ids[0].value };
}

export function mapLocatedTarget(located,path,ranges,byteLength) {
  if (!located.profileSupported) fail('G8_LOCATED_PARSER_CONTEXT_UNSUPPORTED');
  if (!Number.isSafeInteger(byteLength) || byteLength < 1 || byteLength > 256_000 ||
      !Array.isArray(ranges) || !ranges.length || ranges.length > limit) fail('G8_LOCATED_EMITTER_INCOMPLETE');
  if (located.decoded.byteLength !== byteLength) fail('G8_LOCATED_EMITTER_INCOMPLETE');
  let end = 0;
  for (const r of ranges) {
    if (!Number.isSafeInteger(r.start) || !Number.isSafeInteger(r.length) || r.start !== end || r.length < 1 ||
        r.start+r.length > byteLength || !located.decoded.isByteBoundary(r.start) || !located.decoded.isByteBoundary(r.start+r.length) ||
        ![r.occurrence,r.page,r.site].every(n => Number.isSafeInteger(n) && n > 0) ||
        !['LITERAL','TRANSFORM'].includes(r.disposition) || !Array.isArray(r.regions) || !r.regions.length || r.regions.length > limit ||
        !r.regions.every(s => Number.isSafeInteger(s.start) && Number.isSafeInteger(s.length) && s.start >= 0 && s.length > 0 && s.start+s.length <= 0x7fffffff))
      fail('G8_LOCATED_EMITTER_INCOMPLETE');
    end = r.start+r.length;
  }
  if (end !== byteLength) fail('G8_LOCATED_EMITTER_INCOMPLETE');
  const node = targetNode(located.document,path), range = explicitSubtree(node,located.decoded,null,{count:0});
  repairIdentity(located.document,node);
  const owners = ranges.filter(r => r.start < range.start+range.length && r.start+r.length > range.start);
  // Preserve every intersecting actual write; never fill emitter gaps or use
  // same text in a different occurrence. Exact source span stays conservative.
  return { byteRange:range, disposition:owners.every(r => r.disposition === 'LITERAL') ? 'LITERAL' : 'TRANSFORM',
    owners:owners.map(r => ({occurrence:r.occurrence,page:r.page,site:r.site,
      start:Math.max(r.start,range.start),length:Math.min(r.start+r.length,range.start+range.length)-Math.max(r.start,range.start),
      regions:r.regions.map(s => ({start:s.start,length:s.length}))})),
    offsetUnit:'STRICT_UTF8_RESPONSE_BYTES',sourceOffsetUnit:'RAZOR_SOURCE_UTF16_REGIONS',
    sourcePrecision:'EMITTER_REGION',state:'OBSERVED',confirmedClaims:0 };
}

// The opening tag and its identity attribute must have one actual emitter
// owner. An enclosing source region is retained as EMITTER_REGION, never
// misrepresented as an exact attribute callsite or a host-certified span.
export function mapLocatedOpening(located,path,ranges,byteLength,identityName='id') {
  const mapped = mapLocatedTarget(located,path,ranges,byteLength);
  const node = targetNode(located.document,path), loc = node.sourceCodeLocation;
  if (typeof identityName !== 'string' || !/^[a-z][a-z0-9-]*$/.test(identityName) ||
      !loc?.startTag || !loc.attrs?.[identityName] ||
      node.attrs.filter(a => a.name === identityName).length !== 1)
    fail('G8_LOCATED_IDENTITY_MISSING');
  const opening = located.decoded.byteRange(loc.startTag.startOffset,loc.startTag.endOffset);
  if (located.parseErrorLocations.some(e=>e.start>=loc.startTag.startOffset&&e.start<loc.startTag.endOffset))
    fail('G8_LOCATED_OPENING_AMBIGUOUS');
  const attribute = located.decoded.byteRange(loc.attrs[identityName].startOffset,loc.attrs[identityName].endOffset);
  const owners = ranges.filter(r => r.start < opening.start+opening.length && r.start+r.length > opening.start);
  if (owners.length !== 1 || owners[0].regions.length !== 1 ||
      owners[0].start > opening.start || owners[0].start+owners[0].length < opening.start+opening.length)
    fail('G8_LOCATED_OPENING_AMBIGUOUS');
  const row = owners[0];
  return { ...mapped, byteRange:opening, identityByteRange:attribute,
    owners:[{occurrence:row.occurrence,page:row.page,site:row.site,start:opening.start,length:opening.length,
      regions:row.regions.map(s=>({start:s.start,length:s.length}))}],
    disposition:row.disposition, sourcePrecision:'EMITTER_REGION', state:'OBSERVED', confirmedClaims:0 };
}
