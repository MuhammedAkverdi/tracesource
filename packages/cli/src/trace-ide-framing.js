export const MAX_IDE_REQUEST_BYTES = 1024 * 1024;
const HEADER_LIMIT = 8192;
const marker = Buffer.from('Content-Length:', 'ascii');

// Incremental, bounded decoder. A damaged header is resynchronised at the next
// Content-Length header; a known rejected body is discarded by its byte count.
export function createIdeDecoder({message, reject}) {
  let header = Buffer.alloc(0), chunks = [], remaining = null, discard = false, recovering = false;
  function bad(code) { reject(code); }
  function push(chunk) {
    let data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    while (data.length) {
      if (remaining !== null) {
        const n = Math.min(remaining, data.length);
        if (!discard) chunks.push(data.subarray(0, n));
        remaining -= n; data = data.subarray(n);
        if (!remaining) {
          const body = discard ? null : Buffer.concat(chunks);
          chunks = []; remaining = null; discard = false;
          if (body) message(body);
        }
        continue;
      }
      // Limit each concatenation even for a hostile, very large input chunk.
      const n = Math.min(data.length, HEADER_LIMIT - header.length);
      header = Buffer.concat([header, data.subarray(0, n)]); data = data.subarray(n);
      if (recovering) {
        const at = header.toString('latin1').toLowerCase().indexOf('content-length:');
        if (at < 0) { header = header.subarray(Math.max(0, header.length - marker.length + 1)); continue; }
        header = header.subarray(at); recovering = false;
      }
      const end = header.indexOf('\r\n\r\n');
      if (end < 0) {
        if (header.length === HEADER_LIMIT) { bad('TRACE_IDE_FRAME_INVALID'); header = header.subarray(header.length - marker.length + 1); recovering = true; }
        continue;
      }
      const text = header.subarray(0, end).toString('latin1');
      const tail = header.subarray(end + 4);
      header = Buffer.alloc(0);
      const lines = text.split('\r\n'), lengths = lines.filter(line => /^content-length:/i.test(line));
      const match = lengths.length === 1 && /^content-length:\s*(\d+)\s*$/i.exec(lengths[0]);
      const length = match ? Number(match[1]) : NaN;
      const valid = Number.isSafeInteger(length) && length > 0 && lines.every(line => /^[\w-]+:[\x20-\x7e]*$/.test(line)) &&
        lines.every(line => !/^content-type:/i.test(line) || /^content-type:\s*application\/vscode-jsonrpc(?:\s*;\s*charset=utf-?8)?\s*$/i.test(line));
      if (!valid) {
        bad('TRACE_IDE_FRAME_INVALID');
        if (Number.isSafeInteger(length) && length > 0) { remaining = length; discard = true; }
        else recovering = true;
      } else {
        remaining = length;
        discard = length > MAX_IDE_REQUEST_BYTES;
        if (discard) bad('TRACE_IDE_REQUEST_TOO_LARGE');
      }
      // Process bytes already received beyond the header before the next chunk.
      data = tail.length ? Buffer.concat([tail, data]) : data;
    }
  }
  return {push, end() {
    const incomplete = remaining !== null || header.length > 0 && !recovering;
    if (incomplete) bad('TRACE_IDE_FRAME_INVALID');
    header = Buffer.alloc(0); chunks = [];
    return !incomplete;
  }};
}
