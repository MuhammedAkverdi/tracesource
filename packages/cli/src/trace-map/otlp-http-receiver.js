#!/usr/bin/env node
import http from 'node:http';
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';

const utf8Decoder = new TextDecoder('utf-8', { fatal: true });
const MAX_BODY_BYTES = 32 * 1024 * 1024;
const MAX_GUNZIP_BYTES = 64 * 1024 * 1024;

export const OTLP_RECEIVER_ERROR_CODES = Object.freeze({
  EXPORTER_HOST_FORBIDDEN: 'OBSERVE_H3_EXPORTER_HOST_FORBIDDEN',
  MALFORMED_REQUEST: 'OTLP_RECEIVER_MALFORMED_REQUEST'
});

function createMalformedError(message) {
  const err = new Error(message);
  err.code = OTLP_RECEIVER_ERROR_CODES.MALFORMED_REQUEST;
  return err;
}

export function validateReceiverBindHost(hostInput = '127.0.0.1') {
  const raw = typeof hostInput === 'string' ? hostInput.trim() : '';
  if (raw !== '127.0.0.1') {
    const err = new Error(
      `HATA [${OTLP_RECEIVER_ERROR_CODES.EXPORTER_HOST_FORBIDDEN}]: ` +
      `Ne oldu: Yerel OTLP/HTTP alicisi yalniz 127.0.0.1 adresine baglanabilir (verilen: "${raw || 'bos'}"). ` +
      `Ne yapmali: --host 127.0.0.1 kullanin; 0.0.0.0, localhost veya dis IP adresleri gizlilik kurali geregi reddedilir.`
    );
    err.code = OTLP_RECEIVER_ERROR_CODES.EXPORTER_HOST_FORBIDDEN;
    return { ok: false, code: err.code, message: err.message, error: err };
  }
  return { ok: true, host: '127.0.0.1' };
}

function decodeUtf8(buf) {
  try {
    return utf8Decoder.decode(buf);
  } catch {
    throw createMalformedError('OTLP_PROTO_INVALID_UTF8');
  }
}

function readVarint(buf, offset, end) {
  let result = 0n;
  let shift = 0n;
  let pos = offset;
  while (pos < end) {
    const byte = buf[pos++];
    result |= BigInt(byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value: result, nextOffset: pos };
    }
    shift += 7n;
    if (shift >= 70n) {
      throw createMalformedError('OTLP_PROTO_VARINT_OVERFLOW');
    }
  }
  throw createMalformedError('OTLP_PROTO_TRUNCATED_VARINT');
}

function readTag(buf, offset, end) {
  const { value, nextOffset } = readVarint(buf, offset, end);
  const fieldNumber = Number(value >> 3n);
  const wireType = Number(value & 7n);
  if (!Number.isInteger(fieldNumber) || fieldNumber < 1 || wireType > 5 || wireType === 3 || wireType === 4) {
    throw createMalformedError(`OTLP_PROTO_INVALID_TAG:${fieldNumber}:${wireType}`);
  }
  return { fieldNumber, wireType, nextOffset };
}

function readLengthDelimited(buf, offset, end) {
  const { value, nextOffset } = readVarint(buf, offset, end);
  const len = Number(value);
  if (!Number.isSafeInteger(len) || len < 0 || nextOffset + len > end) {
    throw createMalformedError('OTLP_PROTO_TRUNCATED_BYTES');
  }
  return {
    slice: buf.subarray(nextOffset, nextOffset + len),
    nextOffset: nextOffset + len
  };
}

function readFixed64(buf, offset, end) {
  if (offset + 8 > end) {
    throw createMalformedError('OTLP_PROTO_TRUNCATED_FIXED64');
  }
  return {
    value: buf.readBigUInt64LE(offset),
    nextOffset: offset + 8
  };
}

function readFixed32(buf, offset, end) {
  if (offset + 4 > end) {
    throw createMalformedError('OTLP_PROTO_TRUNCATED_FIXED32');
  }
  return {
    value: buf.readUInt32LE(offset),
    nextOffset: offset + 4
  };
}

function skipField(buf, offset, end, wireType) {
  switch (wireType) {
    case 0:
      return readVarint(buf, offset, end).nextOffset;
    case 1:
      return readFixed64(buf, offset, end).nextOffset;
    case 2:
      return readLengthDelimited(buf, offset, end).nextOffset;
    case 5:
      return readFixed32(buf, offset, end).nextOffset;
    default:
      throw createMalformedError(`OTLP_PROTO_UNSUPPORTED_WIRE_TYPE:${wireType}`);
  }
}

function decodeArrayValue(buf) {
  const values = [];
  let offset = 0;
  const end = buf.length;
  while (offset < end) {
    const tag = readTag(buf, offset, end);
    offset = tag.nextOffset;
    if (tag.fieldNumber === 1) {
      if (tag.wireType !== 2) throw createMalformedError('OTLP_PROTO_INVALID_ARRAY_VALUE_WIRE');
      const ld = readLengthDelimited(buf, offset, end);
      offset = ld.nextOffset;
      values.push(decodeAnyValue(ld.slice));
    } else {
      throw createMalformedError(`OTLP_PROTO_UNKNOWN_ARRAY_VALUE_FIELD:${tag.fieldNumber}`);
    }
  }
  return { values };
}

function decodeKeyValueList(buf) {
  const values = [];
  let offset = 0;
  const end = buf.length;
  while (offset < end) {
    const tag = readTag(buf, offset, end);
    offset = tag.nextOffset;
    if (tag.fieldNumber === 1) {
      if (tag.wireType !== 2) throw createMalformedError('OTLP_PROTO_INVALID_KVLIST_WIRE');
      const ld = readLengthDelimited(buf, offset, end);
      offset = ld.nextOffset;
      values.push(decodeKeyValue(ld.slice));
    } else {
      throw createMalformedError(`OTLP_PROTO_UNKNOWN_KVLIST_FIELD:${tag.fieldNumber}`);
    }
  }
  return { values };
}

function decodeAnyValue(buf) {
  let offset = 0;
  const end = buf.length;
  const out = {};
  while (offset < end) {
    const tag = readTag(buf, offset, end);
    offset = tag.nextOffset;
    switch (tag.fieldNumber) {
      case 1: {
        if (tag.wireType !== 2) throw createMalformedError('OTLP_PROTO_INVALID_STRING_VALUE_WIRE');
        const ld = readLengthDelimited(buf, offset, end);
        offset = ld.nextOffset;
        out.stringValue = decodeUtf8(ld.slice);
        break;
      }
      case 2: {
        if (tag.wireType !== 0) throw createMalformedError('OTLP_PROTO_INVALID_BOOL_VALUE_WIRE');
        const v = readVarint(buf, offset, end);
        offset = v.nextOffset;
        out.boolValue = v.value !== 0n;
        break;
      }
      case 3: {
        if (tag.wireType !== 0) throw createMalformedError('OTLP_PROTO_INVALID_INT_VALUE_WIRE');
        const v = readVarint(buf, offset, end);
        offset = v.nextOffset;
        out.intValue = String(BigInt.asIntN(64, v.value));
        break;
      }
      case 4: {
        if (tag.wireType !== 1) throw createMalformedError('OTLP_PROTO_INVALID_DOUBLE_VALUE_WIRE');
        if (offset + 8 > end) throw createMalformedError('OTLP_PROTO_TRUNCATED_DOUBLE');
        out.doubleValue = buf.readDoubleLE(offset);
        offset += 8;
        break;
      }
      case 5: {
        if (tag.wireType !== 2) throw createMalformedError('OTLP_PROTO_INVALID_ARRAY_VALUE_WIRE');
        const ld = readLengthDelimited(buf, offset, end);
        offset = ld.nextOffset;
        out.arrayValue = decodeArrayValue(ld.slice);
        break;
      }
      case 6: {
        if (tag.wireType !== 2) throw createMalformedError('OTLP_PROTO_INVALID_KVLIST_VALUE_WIRE');
        const ld = readLengthDelimited(buf, offset, end);
        offset = ld.nextOffset;
        out.kvlistValue = decodeKeyValueList(ld.slice);
        break;
      }
      case 7: {
        if (tag.wireType !== 2) throw createMalformedError('OTLP_PROTO_INVALID_BYTES_VALUE_WIRE');
        const ld = readLengthDelimited(buf, offset, end);
        offset = ld.nextOffset;
        out.bytesValue = ld.slice.toString('base64');
        break;
      }
      default:
        throw createMalformedError(`OTLP_PROTO_UNKNOWN_ANY_VALUE_FIELD:${tag.fieldNumber}`);
    }
  }
  return out;
}

function decodeKeyValue(buf) {
  let offset = 0;
  const end = buf.length;
  let key = '';
  let value = {};
  let hasKey = false;
  while (offset < end) {
    const tag = readTag(buf, offset, end);
    offset = tag.nextOffset;
    if (tag.fieldNumber === 1) {
      if (tag.wireType !== 2) throw createMalformedError('OTLP_PROTO_INVALID_KV_KEY_WIRE');
      const ld = readLengthDelimited(buf, offset, end);
      offset = ld.nextOffset;
      key = decodeUtf8(ld.slice);
      hasKey = true;
    } else if (tag.fieldNumber === 2) {
      if (tag.wireType !== 2) throw createMalformedError('OTLP_PROTO_INVALID_KV_VALUE_WIRE');
      const ld = readLengthDelimited(buf, offset, end);
      offset = ld.nextOffset;
      value = decodeAnyValue(ld.slice);
    } else {
      throw createMalformedError(`OTLP_PROTO_UNKNOWN_KV_FIELD:${tag.fieldNumber}`);
    }
  }
  if (!hasKey) {
    throw createMalformedError('OTLP_PROTO_KV_KEY_MISSING');
  }
  return { key, value };
}

function decodeResource(buf) {
  let offset = 0;
  const end = buf.length;
  const attributes = [];
  let droppedAttributesCount = 0;
  while (offset < end) {
    const tag = readTag(buf, offset, end);
    offset = tag.nextOffset;
    if (tag.fieldNumber === 1) {
      if (tag.wireType !== 2) throw createMalformedError('OTLP_PROTO_INVALID_RESOURCE_ATTR_WIRE');
      const ld = readLengthDelimited(buf, offset, end);
      offset = ld.nextOffset;
      attributes.push(decodeKeyValue(ld.slice));
    } else if (tag.fieldNumber === 2) {
      if (tag.wireType !== 0) throw createMalformedError('OTLP_PROTO_INVALID_RESOURCE_DROPPED_WIRE');
      const v = readVarint(buf, offset, end);
      offset = v.nextOffset;
      droppedAttributesCount = Number(v.value);
    } else {
      offset = skipField(buf, offset, end, tag.wireType);
    }
  }
  const out = { attributes };
  if (droppedAttributesCount > 0) out.droppedAttributesCount = droppedAttributesCount;
  return out;
}

function decodeInstrumentationScope(buf) {
  let offset = 0;
  const end = buf.length;
  let name = '';
  let version = '';
  const attributes = [];
  let droppedAttributesCount = 0;
  while (offset < end) {
    const tag = readTag(buf, offset, end);
    offset = tag.nextOffset;
    if (tag.fieldNumber === 1) {
      if (tag.wireType !== 2) throw createMalformedError('OTLP_PROTO_INVALID_SCOPE_NAME_WIRE');
      const ld = readLengthDelimited(buf, offset, end);
      offset = ld.nextOffset;
      name = decodeUtf8(ld.slice);
    } else if (tag.fieldNumber === 2) {
      if (tag.wireType !== 2) throw createMalformedError('OTLP_PROTO_INVALID_SCOPE_VERSION_WIRE');
      const ld = readLengthDelimited(buf, offset, end);
      offset = ld.nextOffset;
      version = decodeUtf8(ld.slice);
    } else if (tag.fieldNumber === 3) {
      if (tag.wireType !== 2) throw createMalformedError('OTLP_PROTO_INVALID_SCOPE_ATTR_WIRE');
      const ld = readLengthDelimited(buf, offset, end);
      offset = ld.nextOffset;
      attributes.push(decodeKeyValue(ld.slice));
    } else if (tag.fieldNumber === 4) {
      if (tag.wireType !== 0) throw createMalformedError('OTLP_PROTO_INVALID_SCOPE_DROPPED_WIRE');
      const v = readVarint(buf, offset, end);
      offset = v.nextOffset;
      droppedAttributesCount = Number(v.value);
    } else {
      offset = skipField(buf, offset, end, tag.wireType);
    }
  }
  const out = {};
  if (name) out.name = name;
  if (version) out.version = version;
  if (attributes.length > 0) out.attributes = attributes;
  if (droppedAttributesCount > 0) out.droppedAttributesCount = droppedAttributesCount;
  return out;
}

function decodeStatus(buf) {
  let offset = 0;
  const end = buf.length;
  let message = '';
  let code = 0;
  while (offset < end) {
    const tag = readTag(buf, offset, end);
    offset = tag.nextOffset;
    if (tag.fieldNumber === 2) {
      if (tag.wireType !== 2) throw createMalformedError('OTLP_PROTO_INVALID_STATUS_MSG_WIRE');
      const ld = readLengthDelimited(buf, offset, end);
      offset = ld.nextOffset;
      message = decodeUtf8(ld.slice);
    } else if (tag.fieldNumber === 3) {
      if (tag.wireType !== 0) throw createMalformedError('OTLP_PROTO_INVALID_STATUS_CODE_WIRE');
      const v = readVarint(buf, offset, end);
      offset = v.nextOffset;
      code = Number(v.value);
    } else {
      offset = skipField(buf, offset, end, tag.wireType);
    }
  }
  const out = {};
  if (message) out.message = message;
  if (code !== 0) out.code = code;
  return out;
}

function decodeSpanEvent(buf) {
  let offset = 0;
  const end = buf.length;
  let timeUnixNano = '0';
  let name = '';
  const attributes = [];
  let droppedAttributesCount = 0;
  while (offset < end) {
    const tag = readTag(buf, offset, end);
    offset = tag.nextOffset;
    if (tag.fieldNumber === 1) {
      if (tag.wireType === 1) {
        const f = readFixed64(buf, offset, end);
        offset = f.nextOffset;
        timeUnixNano = String(f.value);
      } else if (tag.wireType === 0) {
        const v = readVarint(buf, offset, end);
        offset = v.nextOffset;
        timeUnixNano = String(v.value);
      } else {
        throw createMalformedError('OTLP_PROTO_INVALID_EVENT_TIME_WIRE');
      }
    } else if (tag.fieldNumber === 2) {
      if (tag.wireType !== 2) throw createMalformedError('OTLP_PROTO_INVALID_EVENT_NAME_WIRE');
      const ld = readLengthDelimited(buf, offset, end);
      offset = ld.nextOffset;
      name = decodeUtf8(ld.slice);
    } else if (tag.fieldNumber === 3) {
      if (tag.wireType !== 2) throw createMalformedError('OTLP_PROTO_INVALID_EVENT_ATTR_WIRE');
      const ld = readLengthDelimited(buf, offset, end);
      offset = ld.nextOffset;
      attributes.push(decodeKeyValue(ld.slice));
    } else if (tag.fieldNumber === 4) {
      if (tag.wireType !== 0) throw createMalformedError('OTLP_PROTO_INVALID_EVENT_DROPPED_WIRE');
      const v = readVarint(buf, offset, end);
      offset = v.nextOffset;
      droppedAttributesCount = Number(v.value);
    } else {
      offset = skipField(buf, offset, end, tag.wireType);
    }
  }
  const out = { timeUnixNano, name };
  if (attributes.length > 0) out.attributes = attributes;
  if (droppedAttributesCount > 0) out.droppedAttributesCount = droppedAttributesCount;
  return out;
}

function decodeSpan(buf) {
  let offset = 0;
  const end = buf.length;
  let traceId = '';
  let spanId = '';
  let traceState = '';
  let parentSpanId = '';
  let flags = 0;
  let name = '';
  let kind = 1;
  let startTimeUnixNano = '0';
  let endTimeUnixNano = '0';
  const attributes = [];
  const events = [];
  let status = {};

  while (offset < end) {
    const tag = readTag(buf, offset, end);
    offset = tag.nextOffset;
    switch (tag.fieldNumber) {
      case 1: {
        if (tag.wireType !== 2) throw createMalformedError('OTLP_PROTO_INVALID_TRACE_ID_WIRE');
        const ld = readLengthDelimited(buf, offset, end);
        offset = ld.nextOffset;
        if (ld.slice.length !== 16) throw createMalformedError('OTLP_PROTO_INVALID_TRACE_ID_LEN');
        traceId = ld.slice.toString('hex').toLowerCase();
        break;
      }
      case 2: {
        if (tag.wireType !== 2) throw createMalformedError('OTLP_PROTO_INVALID_SPAN_ID_WIRE');
        const ld = readLengthDelimited(buf, offset, end);
        offset = ld.nextOffset;
        if (ld.slice.length !== 8) throw createMalformedError('OTLP_PROTO_INVALID_SPAN_ID_LEN');
        spanId = ld.slice.toString('hex').toLowerCase();
        break;
      }
      case 3: {
        if (tag.wireType !== 2) throw createMalformedError('OTLP_PROTO_INVALID_TRACE_STATE_WIRE');
        const ld = readLengthDelimited(buf, offset, end);
        offset = ld.nextOffset;
        traceState = decodeUtf8(ld.slice);
        break;
      }
      case 4: {
        if (tag.wireType !== 2) throw createMalformedError('OTLP_PROTO_INVALID_PARENT_SPAN_ID_WIRE');
        const ld = readLengthDelimited(buf, offset, end);
        offset = ld.nextOffset;
        if (ld.slice.length !== 0 && ld.slice.length !== 8) {
          throw createMalformedError('OTLP_PROTO_INVALID_PARENT_SPAN_ID_LEN');
        }
        const hex = ld.slice.toString('hex').toLowerCase();
        if (hex && !/^0+$/.test(hex)) {
          parentSpanId = hex;
        }
        break;
      }
      case 5: {
        if (tag.wireType !== 2) throw createMalformedError('OTLP_PROTO_INVALID_SPAN_NAME_WIRE');
        const ld = readLengthDelimited(buf, offset, end);
        offset = ld.nextOffset;
        name = decodeUtf8(ld.slice);
        break;
      }
      case 6: {
        if (tag.wireType !== 0) throw createMalformedError('OTLP_PROTO_INVALID_SPAN_KIND_WIRE');
        const v = readVarint(buf, offset, end);
        offset = v.nextOffset;
        kind = Number(v.value);
        break;
      }
      case 7: {
        if (tag.wireType === 1) {
          const f = readFixed64(buf, offset, end);
          offset = f.nextOffset;
          startTimeUnixNano = String(f.value);
        } else if (tag.wireType === 0) {
          const v = readVarint(buf, offset, end);
          offset = v.nextOffset;
          startTimeUnixNano = String(v.value);
        } else {
          throw createMalformedError('OTLP_PROTO_INVALID_START_TIME_WIRE');
        }
        break;
      }
      case 8: {
        if (tag.wireType === 1) {
          const f = readFixed64(buf, offset, end);
          offset = f.nextOffset;
          endTimeUnixNano = String(f.value);
        } else if (tag.wireType === 0) {
          const v = readVarint(buf, offset, end);
          offset = v.nextOffset;
          endTimeUnixNano = String(v.value);
        } else {
          throw createMalformedError('OTLP_PROTO_INVALID_END_TIME_WIRE');
        }
        break;
      }
      case 9: {
        if (tag.wireType !== 2) throw createMalformedError('OTLP_PROTO_INVALID_SPAN_ATTR_WIRE');
        const ld = readLengthDelimited(buf, offset, end);
        offset = ld.nextOffset;
        attributes.push(decodeKeyValue(ld.slice));
        break;
      }
      case 10:
      case 12:
      case 14: {
        if (tag.wireType !== 0) throw createMalformedError('OTLP_PROTO_INVALID_DROPPED_COUNT_WIRE');
        offset = readVarint(buf, offset, end).nextOffset;
        break;
      }
      case 11: {
        if (tag.wireType !== 2) throw createMalformedError('OTLP_PROTO_INVALID_SPAN_EVENT_WIRE');
        const ld = readLengthDelimited(buf, offset, end);
        offset = ld.nextOffset;
        events.push(decodeSpanEvent(ld.slice));
        break;
      }
      case 13: {
        if (tag.wireType !== 2) throw createMalformedError('OTLP_PROTO_INVALID_SPAN_LINK_WIRE');
        offset = readLengthDelimited(buf, offset, end).nextOffset;
        break;
      }
      case 15: {
        if (tag.wireType !== 2) throw createMalformedError('OTLP_PROTO_INVALID_SPAN_STATUS_WIRE');
        const ld = readLengthDelimited(buf, offset, end);
        offset = ld.nextOffset;
        status = decodeStatus(ld.slice);
        break;
      }
      case 16: {
        if (tag.wireType === 5) {
          const f = readFixed32(buf, offset, end);
          offset = f.nextOffset;
          flags = f.value;
        } else if (tag.wireType === 0) {
          const v = readVarint(buf, offset, end);
          offset = v.nextOffset;
          flags = Number(v.value);
        } else {
          throw createMalformedError('OTLP_PROTO_INVALID_SPAN_FLAGS_WIRE');
        }
        break;
      }
      default:
        throw createMalformedError(`OTLP_PROTO_UNKNOWN_SPAN_FIELD:${tag.fieldNumber}`);
    }
  }

  if (!traceId || /^0+$/.test(traceId) || !spanId || /^0+$/.test(spanId)) {
    throw createMalformedError('OTLP_PROTO_SPAN_IDS_MISSING');
  }

  const out = {
    traceId,
    spanId,
    ...(traceState ? { traceState } : {}),
    ...(parentSpanId ? { parentSpanId } : {}),
    ...(flags ? { flags } : {}),
    name,
    kind,
    startTimeUnixNano,
    endTimeUnixNano,
    attributes,
    ...(events.length > 0 ? { events } : {}),
    status
  };
  return out;
}

function decodeScopeSpans(buf) {
  let offset = 0;
  const end = buf.length;
  let scope = {};
  const spans = [];
  let schemaUrl = '';
  while (offset < end) {
    const tag = readTag(buf, offset, end);
    offset = tag.nextOffset;
    if (tag.fieldNumber === 1) {
      if (tag.wireType !== 2) throw createMalformedError('OTLP_PROTO_INVALID_SCOPE_WIRE');
      const ld = readLengthDelimited(buf, offset, end);
      offset = ld.nextOffset;
      scope = decodeInstrumentationScope(ld.slice);
    } else if (tag.fieldNumber === 2) {
      if (tag.wireType !== 2) throw createMalformedError('OTLP_PROTO_INVALID_SPANS_WIRE');
      const ld = readLengthDelimited(buf, offset, end);
      offset = ld.nextOffset;
      spans.push(decodeSpan(ld.slice));
    } else if (tag.fieldNumber === 3) {
      if (tag.wireType !== 2) throw createMalformedError('OTLP_PROTO_INVALID_SCOPE_SCHEMA_WIRE');
      const ld = readLengthDelimited(buf, offset, end);
      offset = ld.nextOffset;
      schemaUrl = decodeUtf8(ld.slice);
    } else {
      throw createMalformedError(`OTLP_PROTO_UNKNOWN_SCOPE_SPANS_FIELD:${tag.fieldNumber}`);
    }
  }
  const out = { scope, spans };
  if (schemaUrl) out.schemaUrl = schemaUrl;
  return out;
}

function decodeResourceSpans(buf) {
  let offset = 0;
  const end = buf.length;
  let resource = { attributes: [] };
  const scopeSpans = [];
  let schemaUrl = '';
  while (offset < end) {
    const tag = readTag(buf, offset, end);
    offset = tag.nextOffset;
    if (tag.fieldNumber === 1) {
      if (tag.wireType !== 2) throw createMalformedError('OTLP_PROTO_INVALID_RESOURCE_WIRE');
      const ld = readLengthDelimited(buf, offset, end);
      offset = ld.nextOffset;
      resource = decodeResource(ld.slice);
    } else if (tag.fieldNumber === 2 || tag.fieldNumber === 1000) {
      if (tag.wireType !== 2) throw createMalformedError('OTLP_PROTO_INVALID_RESOURCE_SCOPE_SPANS_WIRE');
      const ld = readLengthDelimited(buf, offset, end);
      offset = ld.nextOffset;
      scopeSpans.push(decodeScopeSpans(ld.slice));
    } else if (tag.fieldNumber === 3) {
      if (tag.wireType !== 2) throw createMalformedError('OTLP_PROTO_INVALID_RESOURCE_SCHEMA_WIRE');
      const ld = readLengthDelimited(buf, offset, end);
      offset = ld.nextOffset;
      schemaUrl = decodeUtf8(ld.slice);
    } else {
      throw createMalformedError(`OTLP_PROTO_UNKNOWN_RESOURCE_SPANS_FIELD:${tag.fieldNumber}`);
    }
  }
  const out = { resource, scopeSpans };
  if (schemaUrl) out.schemaUrl = schemaUrl;
  return out;
}

export function decodeExportTraceServiceRequest(inputBuffer) {
  if (!inputBuffer || !(inputBuffer instanceof Uint8Array) || inputBuffer.length === 0) {
    throw createMalformedError('OTLP_PROTO_EMPTY_BODY');
  }
  const buf = Buffer.isBuffer(inputBuffer) ? inputBuffer : Buffer.from(inputBuffer.buffer, inputBuffer.byteOffset, inputBuffer.byteLength);
  let offset = 0;
  const end = buf.length;
  const resourceSpans = [];

  while (offset < end) {
    const tag = readTag(buf, offset, end);
    offset = tag.nextOffset;
    if (tag.fieldNumber === 1) {
      if (tag.wireType !== 2) throw createMalformedError('OTLP_PROTO_INVALID_ROOT_WIRE');
      const ld = readLengthDelimited(buf, offset, end);
      offset = ld.nextOffset;
      resourceSpans.push(decodeResourceSpans(ld.slice));
    } else {
      throw createMalformedError(`OTLP_PROTO_UNKNOWN_ROOT_FIELD:${tag.fieldNumber}`);
    }
  }

  let totalSpans = 0;
  for (const rs of resourceSpans) {
    for (const ss of rs.scopeSpans || []) {
      totalSpans += (ss.spans || []).length;
    }
  }
  if (resourceSpans.length === 0 || totalSpans === 0) {
    throw createMalformedError('OTLP_PROTO_NO_SPANS_IN_REQUEST');
  }

  return { resourceSpans };
}

function validateJsonTracePayload(parsed) {
  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.resourceSpans) || parsed.resourceSpans.length === 0) {
    throw createMalformedError('OTLP_JSON_MISSING_RESOURCE_SPANS');
  }
  let totalSpans = 0;
  for (const rs of parsed.resourceSpans) {
    if (!rs || typeof rs !== 'object' || !Array.isArray(rs.scopeSpans)) {
      throw createMalformedError('OTLP_JSON_INVALID_RESOURCE_SPANS');
    }
    for (const ss of rs.scopeSpans) {
      if (!ss || typeof ss !== 'object' || !Array.isArray(ss.spans)) {
        throw createMalformedError('OTLP_JSON_INVALID_SCOPE_SPANS');
      }
      for (const sp of ss.spans) {
        if (!sp || typeof sp.traceId !== 'string' || !/^[0-9a-f]{32}$/i.test(sp.traceId) || /^0+$/.test(sp.traceId) ||
            typeof sp.spanId !== 'string' || !/^[0-9a-f]{16}$/i.test(sp.spanId) || /^0+$/.test(sp.spanId)) {
          throw createMalformedError('OTLP_JSON_INVALID_SPAN_IDS');
        }
        totalSpans++;
      }
    }
  }
  if (totalSpans === 0) {
    throw createMalformedError('OTLP_JSON_NO_SPANS');
  }
  return { resourceSpans: parsed.resourceSpans };
}

export async function startOtlpHttpReceiver(options = {}) {
  const hostCheck = validateReceiverBindHost(options.host ?? '127.0.0.1');
  if (!hostCheck.ok) {
    throw hostCheck.error;
  }
  const host = hostCheck.host;
  const requestedPort = options.port !== undefined ? Number(options.port) : 14318;
  if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) {
    throw new Error(`Gecersiz OTLP port numarasi: ${options.port}`);
  }
  const spansFile = options.spansFile ? resolve(options.spansFile) : null;
  if (spansFile) {
    mkdirSync(dirname(spansFile), { recursive: true });
  }
  const rawDumpDir = options.rawDumpDir ? resolve(options.rawDumpDir) : null;
  if (rawDumpDir) {
    mkdirSync(rawDumpDir, { recursive: true });
  }

  let requestsAccepted = 0;
  let requestsRejected = 0;
  let spansWritten = 0;
  let dumpSeq = 0;

  const server = http.createServer((req, res) => {
    try {
      const remoteAddr = req.socket?.remoteAddress || '';
      if (remoteAddr && remoteAddr !== '127.0.0.1' && remoteAddr !== '::ffff:127.0.0.1') {
        requestsRejected++;
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end('{"error":"Forbidden: loopback only"}');
        return;
      }

      const parsedUrl = new URL(req.url || '/', 'http://127.0.0.1');
      if (parsedUrl.pathname !== '/v1/traces') {
        requestsRejected++;
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end('{"error":"Not Found"}');
        return;
      }

      if (req.method !== 'POST') {
        requestsRejected++;
        res.writeHead(405, { 'Content-Type': 'application/json' });
        res.end('{"error":"Method Not Allowed"}');
        return;
      }

      const chunks = [];
      let totalLen = 0;
      let aborted = false;

      req.on('data', chunk => {
        if (aborted) return;
        totalLen += chunk.length;
        if (totalLen > MAX_BODY_BYTES) {
          aborted = true;
          requestsRejected++;
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end('{"error":"Payload Too Large"}');
          req.destroy();
          return;
        }
        chunks.push(chunk);
      });

      req.on('error', () => {
        if (!res.headersSent) {
          requestsRejected++;
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end('{"error":"Bad Request"}');
        }
      });

      req.on('end', () => {
        if (aborted) return;
        try {
          let bodyBuf = Buffer.concat(chunks);
          if (bodyBuf.length === 0) {
            throw createMalformedError('OTLP_EMPTY_HTTP_BODY');
          }

          const encoding = String(req.headers['content-encoding'] || '').trim().toLowerCase();
          if (encoding === 'gzip' || encoding === 'x-gzip') {
            try {
              bodyBuf = gunzipSync(bodyBuf, { maxOutputLength: MAX_GUNZIP_BYTES });
            } catch {
              throw createMalformedError('OTLP_INVALID_GZIP');
            }
          } else if (encoding && encoding !== 'identity') {
            throw createMalformedError(`OTLP_UNSUPPORTED_ENCODING:${encoding}`);
          }

          const rawContentType = String(req.headers['content-type'] || 'application/x-protobuf').split(';')[0].trim().toLowerCase();
          let decodedPayload;
          let isJson = false;

          if (rawContentType === 'application/x-protobuf' || rawContentType === 'application/protobuf' || rawContentType === '') {
            decodedPayload = decodeExportTraceServiceRequest(bodyBuf);
            if (rawDumpDir) {
              dumpSeq++;
              const dumpFile = join(rawDumpDir, `otlp-trace-${String(dumpSeq).padStart(4, '0')}.bin`);
              try { writeFileSync(dumpFile, bodyBuf); } catch {}
            }
          } else if (rawContentType === 'application/json') {
            isJson = true;
            let parsed;
            try {
              parsed = JSON.parse(decodeUtf8(bodyBuf));
            } catch {
              throw createMalformedError('OTLP_INVALID_JSON');
            }
            decodedPayload = validateJsonTracePayload(parsed);
          } else {
            throw createMalformedError(`OTLP_UNSUPPORTED_CONTENT_TYPE:${rawContentType}`);
          }

          let batchSpans = 0;
          for (const rs of decodedPayload.resourceSpans) {
            for (const ss of rs.scopeSpans || []) {
              batchSpans += (ss.spans || []).length;
            }
          }

          if (spansFile) {
            appendFileSync(spansFile, JSON.stringify(decodedPayload) + '\n', 'utf8');
          }

          requestsAccepted++;
          spansWritten += batchSpans;

          if (isJson) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end('{}');
          } else {
            res.writeHead(200, { 'Content-Type': 'application/x-protobuf', 'Content-Length': '0' });
            res.end(Buffer.alloc(0));
          }
        } catch {
          requestsRejected++;
          if (!res.headersSent) {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end('{"error":"Bad Request"}');
          }
        }
      });
    } catch {
      requestsRejected++;
      if (!res.headersSent) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end('{"error":"Bad Request"}');
      }
    }
  });

  await new Promise((resolveListen, rejectListen) => {
    const onError = err => {
      server.removeListener('listening', onListening);
      rejectListen(err);
    };
    const onListening = () => {
      server.removeListener('error', onError);
      resolveListen();
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen({ host, port: requestedPort, exclusive: true });
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : requestedPort;

  return {
    server,
    host,
    port: actualPort,
    endpoint: `http://${host}:${actualPort}`,
    tracesUrl: `http://${host}:${actualPort}/v1/traces`,
    spansFile,
    getStats() {
      return { requestsAccepted, requestsRejected, spansWritten };
    },
    async close() {
      await new Promise(r => server.close(() => r()));
    }
  };
}

function parseReceiverCliArgs(argv) {
  const opts = {
    host: '127.0.0.1',
    port: 14318,
    spansFile: null,
    rawDumpDir: null
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--host' && i + 1 < argv.length) {
      opts.host = argv[++i];
    } else if (arg === '--port' && i + 1 < argv.length) {
      opts.port = Number(argv[++i]);
    } else if ((arg === '--out' || arg === '--spans-file') && i + 1 < argv.length) {
      opts.spansFile = argv[++i];
    } else if (arg === '--dump-raw-dir' && i + 1 < argv.length) {
      opts.rawDumpDir = argv[++i];
    }
  }
  return opts;
}

async function cliMain() {
  const opts = parseReceiverCliArgs(process.argv.slice(2));
  const check = validateReceiverBindHost(opts.host);
  if (!check.ok) {
    process.stderr.write(check.message + '\n');
    process.exit(2);
  }
  const receiver = await startOtlpHttpReceiver(opts);
  process.stdout.write(`OTLP_HTTP_RECEIVER_READY ${receiver.endpoint}\n`);
  const shutdown = () => {
    receiver.close().finally(() => process.exit(0));
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

if (process.argv[1] && existsSync(process.argv[1]) && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  cliMain().catch(err => {
    process.stderr.write(`${err?.message || err}\n`);
    process.exit(err?.code === OTLP_RECEIVER_ERROR_CODES.EXPORTER_HOST_FORBIDDEN ? 2 : 1);
  });
}
