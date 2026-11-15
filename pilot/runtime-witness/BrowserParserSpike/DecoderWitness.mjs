import { strictUtf8 } from './LocatedParser.mjs';

const fail = code => { throw Error(code); };
const space = c => c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === '\f';
const utf8 = value => typeof value === 'string' && /^(utf-8|utf8|unicode-1-1-utf-8)$/i.test(value.trim());

// Bounded HTML encoding prescan, performed on original bytes, before decoding.
// Attribute duplicates keep the first occurrence, as in the HTML prescan.
// Unsupported/malformed declarations never become an encoding guess.
export function metaPrescan(bytes) {
  const input = Buffer.from(bytes.subarray(0, 1024)).toString('latin1');
  const declarations = []; let i = 0;
  while (i < input.length) {
    if (input[i++] !== '<') continue;
    if (input.slice(i, i + 3) === '!--') {
      const end = input.indexOf('-->', i + 3);
      if (end < 0) break;
      i = end + 3; continue;
    }
    if (!/[a-z]/i.test(input[i] ?? '')) continue;
    const start = i;
    while (i < input.length && !space(input[i]) && input[i] !== '/' && input[i] !== '>') i++;
    const name = input.slice(start, i).toLowerCase();
    const attrs = new Map(); let ended = false;
    while (i < input.length) {
      while (space(input[i]) || input[i] === '/') i++;
      if (input[i] === '>') { i++; ended = true; break; }
      const attrStart = i;
      while (i < input.length && !space(input[i]) && !['=', '/', '>'].includes(input[i])) i++;
      if (i === attrStart) { i++; continue; }
      const attr = input.slice(attrStart, i).toLowerCase();
      while (space(input[i])) i++;
      let value = '';
      if (input[i] === '=') {
        i++; while (space(input[i])) i++;
        const quote = input[i];
        if (quote === '"' || quote === "'") {
          const valueStart = ++i;
          while (i < input.length && input[i] !== quote) i++;
          if (i === input.length) break;
          value = input.slice(valueStart, i++);
        } else {
          const valueStart = i;
          while (i < input.length && !space(input[i]) && input[i] !== '>') i++;
          value = input.slice(valueStart, i);
        }
      }
      if (!attrs.has(attr)) attrs.set(attr, value);
    }
    if (name !== 'meta') continue;
    if (!ended) fail('G8_DECODER_META_PRESCAN_INCOMPLETE');
    if (attrs.has('charset')) declarations.push(attrs.get('charset'));
    else if (attrs.get('http-equiv')?.trim().toLowerCase() === 'content-type' && attrs.has('content')) {
      // Constrained content declaration: require a single unambiguous charset.
      const matches = [...attrs.get('content').matchAll(/charset\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s;]+))/gi)];
      if (matches.length > 1) fail('G8_DECODER_META_AMBIGUOUS');
      if (matches.length === 1) declarations.push(matches[0][1] ?? matches[0][2] ?? matches[0][3]);
    }
  }
  return { first: declarations[0] ?? null, declarations: declarations.length };
}

function transportCharset(contentType) {
  if (typeof contentType !== 'string' || contentType.length > 1024) fail('G8_BROWSER_DECODER_PROFILE_UNSUPPORTED');
  // Quoted parameters are accepted; commas, duplicate charset and escapes are
  // excluded from this profile rather than interpreted as trusted metadata.
  const parts = contentType.match(/(?:[^;"']|"[^"\\]*"|'[^'\\]*')+/g);
  if (!parts || parts.join(';') !== contentType || parts.shift().trim().toLowerCase() !== 'text/html')
    fail('G8_BROWSER_DECODER_PROFILE_UNSUPPORTED');
  let charset = null;
  for (const part of parts) {
    const match = /^\s*([a-z0-9!#$%&'*+.^_`|~-]+)\s*=\s*(?:"([^"\\]*)"|'([^'\\]*)'|([^\s;,]+))\s*$/i.exec(part);
    if (!match) fail('G8_BROWSER_DECODER_PROFILE_UNSUPPORTED');
    if (match[1].toLowerCase() !== 'charset') continue;
    if (charset !== null) fail('G8_DECODER_TRANSPORT_AMBIGUOUS');
    charset = match[2] ?? match[3] ?? match[4];
  }
  return charset;
}

export function decoderWitness(bytes, contentType, browserEncoding) {
  if (!(bytes instanceof Uint8Array) || bytes.length > 256_000) fail('G8_DECODER_BYTES_UNAVAILABLE');
  const transport = transportCharset(contentType);
  if (bytes[0] === 0xff && bytes[1] === 0xfe || bytes[0] === 0xfe && bytes[1] === 0xff)
    fail('G8_BROWSER_DECODER_PROFILE_UNSUPPORTED');
  const bomBytes = bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf ? 3 : 0;
  const meta = metaPrescan(bytes);
  const selected = bomBytes ? 'BOM' : transport !== null ? 'TRANSPORT' : meta.first !== null ? 'META_PRESCAN' : null;
  const label = bomBytes ? 'utf-8' : transport ?? meta.first;
  if (!selected || !utf8(label)) fail('G8_BROWSER_DECODER_PROFILE_UNSUPPORTED');
  if (browserEncoding !== 'UTF-8') fail('G8_DECODER_BROWSER_ENCODING_MISMATCH');
  const decoded = strictUtf8(bytes, { allowUtf8Bom: true });
  return { decoded, observation: { state: 'OBSERVED', code: 'G8_DECODER_UTF8_SELECTED',
    encoding: 'UTF-8', authority: selected, bomBytes, metaDeclarations: meta.declarations,
    browserEncodingEqual: true, consumptionCertified: false } };
}
