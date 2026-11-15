import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

test('IPC boundary trace ID transmission', () => {
    const js = readFileSync('panel.js', 'utf8');
    
    // The issue was that returning an object with { id: ... } from inspectedWindow.eval
    // causes conflicts with Chrome's internal DevTools Protocol JSON-RPC `id` field.
    // The eval MUST return a JSON string, and the property must be named traceId to avoid any ambiguity.
    
    const hasJsonStringify = js.includes('return JSON.stringify({ tag: el.tagName.toLowerCase(), traceId: traceId });');
    assert.ok(hasJsonStringify, 'Eval must serialize the result to a JSON string to bypass IPC object property clobbering');
    
    const hasJsonParse = js.includes('JSON.parse(resultStr)');
    assert.ok(hasJsonParse, 'Callback must explicitly parse the JSON string');
});