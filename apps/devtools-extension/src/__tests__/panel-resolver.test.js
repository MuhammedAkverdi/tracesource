import test from 'node:test';
import assert from 'node:assert';
import { readFileSync, existsSync } from 'node:fs';

test('resolver import regression', () => {
    const js = readFileSync('panel.js', 'utf8');
    
    // Assert source has the import
    const hasImport = js.includes("import { resolveTrace } from '../../packages/evidence-model/src/index.js'");
    assert.ok(hasImport, 'panel.js source must import resolveTrace from evidence-model');
    
    // Build should succeed and produce the file
    assert.ok(existsSync('dist/panel.js'), 'dist/panel.js must have been successfully built');
});