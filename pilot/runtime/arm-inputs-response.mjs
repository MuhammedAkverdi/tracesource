import { uiBindingsResponse, templateOriginsResponse, attributeOriginsResponse,
  UI_BINDINGS_MAX_BYTES, UI_BINDINGS_MAX_TOTAL_BYTES, TEMPLATE_ORIGINS_MAX_BYTES,
  ATTRIBUTE_ORIGINS_MAX_BYTES } from './pilot-interaction-index.mjs';

export const ARM_INPUTS_PATH = '/__trace/arm-inputs';
// This is transport composition only. The caller must re-prove the pinned
// snapshot on EVERY request before invoking it; no cached authority is created.
export function armInputsResponse(uiIndex, snapshot, staticIndex, templates, attributes) {
  const bindings = uiBindingsResponse(uiIndex, snapshot, staticIndex);
  const origins = templateOriginsResponse(templates);
  const definitions = attributeOriginsResponse(attributes);
  if (bindings.bytes - Buffer.byteLength(staticIndex.setJson, 'utf8') > UI_BINDINGS_MAX_BYTES ||
      bindings.bytes > UI_BINDINGS_MAX_TOTAL_BYTES || origins.bytes > TEMPLATE_ORIGINS_MAX_BYTES ||
      definitions.bytes > ATTRIBUTE_ORIGINS_MAX_BYTES) throw Error('PILOT_ARM_INPUTS_TOO_LARGE');
  const body = '{"schemaVersion":"trace.pilot.arm-inputs/1","bindings":' + bindings.body +
    ',"templates":' + origins.body + ',"attributes":' + definitions.body + '}';
  return { body, bytes: Buffer.byteLength(body, 'utf8') };
}
