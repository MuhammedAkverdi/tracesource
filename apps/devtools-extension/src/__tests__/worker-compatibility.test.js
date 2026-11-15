import test from 'node:test';
import assert from 'node:assert';
import { readFileSync, existsSync } from 'node:fs';

test('service worker module compatibility', () => {
    assert.ok(existsSync('dist/background.js'), 'dist/background.js must exist');
    assert.ok(existsSync('dist/manifest.json'), 'dist/manifest.json must exist');
    
    const bg = readFileSync('dist/background.js', 'utf8');
    const manifest = JSON.parse(readFileSync('dist/manifest.json', 'utf8'));
    
    const hasExport = /\bexport\b/.test(bg);
    const hasImport = /\bimport\b/.test(bg);
    const isESM = hasExport || hasImport;
    
    const bgType = manifest.background?.type;
    
    if (isESM) {
        assert.strictEqual(bgType, 'module', 'If background.js is ESM, manifest background.type MUST be "module"');
    } else {
        assert.notStrictEqual(bgType, 'module', 'If background.js is not ESM, manifest background.type should not be "module"');
    }
    
    assert.strictEqual(manifest.manifest_version, 3, 'Manifest must remain MV3');
});