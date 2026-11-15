import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';

test('validateOrigin allows explicit origins properly', (t) => {
    const bgPath = path.resolve(import.meta.dirname, '../../background.js');
    const code = fs.readFileSync(bgPath, 'utf8');
    const cleanCode = code.replace(/import\.meta\.env/g, '{}').replace(/import\.meta/g, '{}');
    const bg = new Function('chrome', cleanCode + ';\nreturn { validateOrigin };');
    const { validateOrigin } = bg({ runtime: { onMessage: { addListener: () => {} } } });
    
    assert.strictEqual(validateOrigin('http://localhost:8080'), 'http://localhost:8080');
    assert.strictEqual(validateOrigin('http://127.0.0.1:3000'), 'http://127.0.0.1:3000');
    
    assert.throws(() => validateOrigin('https://example.com'), /Unsupported host/);
    assert.throws(() => validateOrigin('http://localhost:0'), /Invalid port/);
    assert.throws(() => validateOrigin('ftp://localhost:8080'), /Unsupported protocol/);
});
