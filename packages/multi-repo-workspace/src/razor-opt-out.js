// Razor removes the opt-out '!' from both tag names. Same-length normalization
// keeps attribute offsets and complete original start-tag spans stable for A3/A4.
import { parseServerMarkup } from '../../frontend-instrumenter/src/server-rendered.js';
export function parseTemplateMarkup(text, razor) {
  const original = parseServerMarkup(text);
  const offsets = new Set();
  const normalized = razor ? text.replace(/<(\/?)!([A-Za-z][A-Za-z0-9:_.-]*)(?=[\s/>])/gu, (match, slash, name, offset) => {
    if (name.toLowerCase()==='doctype' || original.rawRegions.some(([start,end])=>offset>=start && offset<end)) return match;
    if (!slash) offsets.add(offset);
    return `<${slash}${name} `;
  }) : text;
  const parsed = normalized===text ? original : parseServerMarkup(normalized);
  for (const element of parsed.elements) element.optOut=offsets.has(element.offset);
  return { text:normalized, parsed, offsets, rawRegions:original.rawRegions };
}
