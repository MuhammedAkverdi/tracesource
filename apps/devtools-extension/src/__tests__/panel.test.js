import test from 'node:test';
import assert from 'node:assert';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { resolveSelection } from '../../panel.js';

test('panel.js inspectedWindow.eval arguments are literal strings or bounded next-interaction builders', () => {
    const panelPath = existsSync('panel.js') ? 'panel.js' : resolve(import.meta.dirname, '../../panel.js');
    const file = readFileSync(panelPath, 'utf8');
    
    // Find all calls to chrome.devtools.inspectedWindow.eval(
    let index = 0;
    let evalCalls = 0;
    while (true) {
        index = file.indexOf('chrome.devtools.inspectedWindow.eval(', index);
        if (index === -1) break;
        
        evalCalls++;
        
        // Find the first argument
        const afterCall = file.substring(index + 'chrome.devtools.inspectedWindow.eval('.length).trim();
        
        const boundedBuilder = afterCall.startsWith('nextInteractionInstallExpression(nonce)') ||
          afterCall.startsWith('nextInteractionPollExpression(nonce)');
        if (boundedBuilder) {
          index++;
          continue;
        }

        // Other calls remain literal page expressions.
        assert.ok(afterCall.startsWith('`'), 'Argument must be a literal backtick string or bounded builder: ' + afterCall.substring(0, 50));
        
        // Verify there is no string interpolation inside the string (no ${...})
        const stringEndIndex = afterCall.indexOf('`', 1);
        const evalString = afterCall.substring(0, stringEndIndex + 1);
        
        assert.ok(!evalString.includes('${'), 'Eval string must not use interpolation: ' + evalString);
        
        index++;
    }
    
    assert.strictEqual(evalCalls, 4, 'There should be exactly 4 bounded calls to inspectedWindow.eval');
});

test('panel selection without host operation evidence stops before legacy runtime fallback', () => {
    const elements = new Map(['header-status', 'graph', 'meta', 'message'].map(id =>
      [id, { textContent: '', classList: { add() {}, remove() {} }, removeAttribute() {} }]));
    const previousDocument = globalThis.document;
    const previousChrome = globalThis.chrome;
    globalThis.document = { getElementById: id => elements.get(id) };
    globalThis.chrome = {
      runtime: { sendMessage() { assert.fail('Selection must not retrieve backend evidence without host operation authority'); } },
      devtools: { inspectedWindow: { eval() { assert.fail('Legacy page runtime must not authorize selection'); } } }
    };
    try {
      resolveSelection();
      assert.strictEqual(elements.get('header-status').textContent, 'TRACE_STOPPED');
      assert.strictEqual(elements.get('header-status').title, 'UNVERIFIED_BACKEND_INTERACTION_REQUIRED');
      assert.match(elements.get('message').textContent, /UNVERIFIED_BACKEND_INTERACTION_REQUIRED/u);
    } finally {
      if (previousDocument === undefined) delete globalThis.document;
      else globalThis.document = previousDocument;
      if (previousChrome === undefined) delete globalThis.chrome;
      else globalThis.chrome = previousChrome;
    }
});

