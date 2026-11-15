import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

test('selection synchronization regression', () => {
    const js = readFileSync('panel.js', 'utf8');
    
    // Check unlock-btn code block specifically
    const unlockBlock = js.match(/document\.getElementById\('unlock-btn'\)\.addEventListener.*?\}\);/s)[0];
    
    const hasUnlockOnSelection = unlockBlock.includes('onSelectionChanged()');
    assert.ok(hasUnlockOnSelection, 'Unlock must explicitly call onSelectionChanged()');
    
    const hasUnlockResolve = unlockBlock.includes('resolveSelection()');
    assert.ok(!hasUnlockResolve, 'Unlock must not call resolveSelection() directly on stale state');
    
    // Check refresh-btn code block
    const refreshBlock = js.match(/document\.getElementById\('refresh-btn'\)\.addEventListener.*?\);/s)[0];
    const hasRefreshOnSelection = refreshBlock.includes('onSelectionChanged()');
    assert.ok(hasRefreshOnSelection, 'Refresh must explicitly call onSelectionChanged()');
    
    // Init
    const initMatch = js.match(/function init\(\).*?else\s*\{\s*hideAuthView\(\);\s*document\.getElementById\('lock-btn'\)\.classList\.remove\('hidden'\);\s*onSelectionChanged\(\);\s*\}/s);
    assert.ok(initMatch, 'init() must call onSelectionChanged() if token exists');
    
    // Trace JSON
    const evalMatch = js.match(/return JSON\.stringify\(\{\s*tag:\s*el\.tagName\.toLowerCase\(\),\s*traceId:\s*traceId\s*\}\)/);
    assert.ok(evalMatch, 'Eval must serialize traceId in JSON');
});