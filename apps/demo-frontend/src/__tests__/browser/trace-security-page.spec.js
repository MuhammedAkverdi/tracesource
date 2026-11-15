import { test, expect } from '@playwright/test';

test.describe('TRACE-007 Security: Ordinary Page Fetch', () => {
  test('ordinary page cannot fetch trace endpoints', async ({ page }) => {
    await page.goto('http://localhost:5174/');
    
    // Attempt to fetch manifest without token
    const manifestResult = await page.evaluate(async () => {
      try {
        const res = await fetch('/__trace/manifest.json');
        if (res.status === 200) {
            const text = await res.text();
            if (text.includes('"mappings"') && text.includes('"edges"')) return { status: 200, exposed: true };
            if (text.trim().startsWith('<')) return { status: 404, exposed: false }; // SPA fallback
        }
        return { status: res.status, exposed: false };
      } catch (e) {
        return { error: e.message };
      }
    });
    
    expect(manifestResult.status).toBe(404);
    expect(manifestResult.exposed).toBe(false);
    
    // Attempt to fetch backend evidence without token
    const backendResult = await page.evaluate(async () => {
      try {
        const res = await fetch('/__trace/backend/evidence');
        if (res.status === 200) {
            const text = await res.text();
            if (text.includes('"evidence"')) return { status: 200, exposed: true };
            if (text.trim().startsWith('<')) return { status: 404, exposed: false }; // SPA fallback
        }
        return { status: res.status, exposed: false };
      } catch (e) {
        return { error: e.message };
      }
    });
    
    expect(backendResult.status).toBe(404);
    expect(backendResult.exposed).toBe(false);

    // Attempt to fetch java index without token
    const javaResult = await page.evaluate(async () => {
      try {
        const res = await fetch('/__trace/java-index.json');
        if (res.status === 200) {
            const text = await res.text();
            if (text.includes('"records"')) return { status: 200, exposed: true };
            if (text.trim().startsWith('<')) return { status: 404, exposed: false }; // SPA fallback
        }
        return { status: res.status, exposed: false };
      } catch (e) {
        return { error: e.message };
      }
    });
    
    expect(javaResult.status).toBe(404);
    expect(javaResult.exposed).toBe(false);
  });
});
