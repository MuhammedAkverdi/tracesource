import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

const projectRoot = resolve(__dirname, '../../../../../');
const tokenPath = resolve(projectRoot, 'build/trace-session-token.txt');
let traceToken = '';
try {
  traceToken = readFileSync(tokenPath, 'utf8').trim();
} catch (e) {}

test.describe('TRACE-007 Security: Token Leak', () => {
  test('token is not leaked in DOM or scripts', async ({ page }) => {
    await page.goto('http://localhost:5174/');
    
    // Check DOM
    const html = await page.content();
    expect(html).not.toContain(traceToken);
    
    // Check runtime evidence
    const runtimeEvidence = await page.evaluate(() => JSON.stringify(window.__traceRuntimeEvidence || []));
    expect(runtimeEvidence).not.toContain(traceToken);
  });
});
