// Bounded, transient CDP DOMSnapshot decoder. No tree values leave this module's
// caller; only identity/path decisions may be retained. Unknown tree shapes fail.
export function snapshotDocument(snapshot, frameId) {
  const fail = (suffix='INVALID') => { throw Error('G8_BROWSER_DOM_SNAPSHOT_'+suffix); };
  const { documents, strings } = snapshot ?? {};
  if (!Array.isArray(strings) || strings.length > 65536 ||
      strings.some(s => typeof s !== 'string') || !Array.isArray(documents) || documents.length !== 1) fail();
  // CDP uses -1 for absent/empty optional strings (including nodeValue).
  // Names/frame IDs still require a real string table slot.
  const string = (i,empty=false) => empty && i === -1 ? '' :
    Number.isSafeInteger(i) && i >= 0 && i < strings.length ? strings[i] : fail('STRING_INDEX');
  const doc = documents[0], nodes = doc.nodes;
  if (string(doc.frameId) !== frameId || !nodes) fail('FRAME_MISMATCH');
  const count = nodes.nodeType?.length;
  if (!Number.isSafeInteger(count) || count < 1 || count > 8192) fail();
  for (const key of ['parentIndex', 'nodeName', 'nodeValue', 'backendNodeId', 'attributes'])
    if (!Array.isArray(nodes[key]) || nodes[key].length !== count) fail('ARRAY_LENGTH');
  for (const key of ['contentDocumentIndex', 'shadowRootType', 'pseudoType', 'pseudoIdentifier'])
    if (nodes[key]?.index?.length) throw Error('G8_BROWSER_TREE_PROFILE_UNSUPPORTED');
  const rows = [], ids = new Set(), depths = [];
  for (let i = 0; i < count; i++) {
    const type = nodes.nodeType[i], parent = nodes.parentIndex[i], id = nodes.backendNodeId[i];
    if (![1,3,8,9,10].includes(type) || !Number.isSafeInteger(id) || id <= 0 || ids.has(id) ||
        !Number.isSafeInteger(parent) || (i === 0 ? parent !== -1 || type !== 9 : parent < 0 || parent >= i || type === 9)) fail();
    ids.add(id); depths[i] = i ? depths[parent] + 1 : 0;
    if (depths[i] > 128) fail();
    const raw = nodes.attributes[i];
    if (!Array.isArray(raw) || raw.length % 2 || raw.length > 2048) fail();
    const attrs = [];
    for (let a = 0; a < raw.length; a += 2) attrs.push([string(raw[a]), string(raw[a+1],true)]);
    attrs.sort((a,b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
    if (new Set(attrs.map(a => a[0])).size !== attrs.length || type !== 1 && attrs.length) fail();
    const name = string(nodes.nodeName[i]);
    if (name === 'TEMPLATE') throw Error('G8_BROWSER_TREE_PROFILE_UNSUPPORTED');
    const tree = [type,name,string(nodes.nodeValue[i],true),attrs,[],null];
    if (type === 10) tree.push(string(doc.publicId,true),string(doc.systemId,true));
    rows.push({ tree, backendNodeId:id, children:[] });
    if (i) { rows[parent].tree[4].push(tree); rows[parent].children.push(rows[i]); }
  }
  return { tree:rows[0].tree, root:rows[0] };
}

// Every ancestor's own structure and every preceding sibling subtree are part
// of the raw-node path. Later independent siblings do not invalidate a target.
export function pathStructure(tree, path) {
  if (!Array.isArray(path) || !path.length || path.length > 128) throw Error('G8_BROWSER_PATH_INVALID');
  const prefix = []; let node = tree;
  for (const index of path) {
    if (!Array.isArray(node) || !Number.isSafeInteger(index) || index < 0 || !node[4]?.[index])
      throw Error('G8_BROWSER_PATH_INVALID');
    prefix.push([node[0],node[1],node[2],node[3],node[5],node[6],node[7],node[4].slice(0,index)]);
    node = node[4][index];
  }
  return [prefix,node];
}
