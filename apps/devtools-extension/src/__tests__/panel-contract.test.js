import test from 'node:test';
import assert from 'node:assert';
import { readFileSync } from 'node:fs';

test('panel DOM contract', () => {
    const html = readFileSync('panel.html', 'utf8');
    const js = readFileSync('panel.js', 'utf8');
    
    // Find all document.getElementById('xyz')
    const regex = /document\.getElementById\(['"]([^'"]+)['"]\)/g;
    let match;
    const jsIds = new Set();
    while ((match = regex.exec(js)) !== null) {
        jsIds.add(match[1]);
    }
    
    // Asserts all referenced IDs exist in HTML exactly once
    for (const id of jsIds) {
        const idStr = `id="${id}"`;
        const occurrences = html.split(idStr).length - 1;
        assert.strictEqual(occurrences, 1, `HTML must contain exactly one id="${id}"`);
    }
    
    // Specific critical IDs
    const critical = [
        'auth-view', 'token-input', 'unlock-btn', 'content', 'lock-btn', 
        'header-status', 'message', 'graph', 'meta', 'meta-tag', 'meta-id', 
        'meta-commit', 'refresh-btn'
    ];
    
    for (const id of critical) {
        assert.ok(jsIds.has(id), `JS must reference critical ID: ${id}`);
    }
});