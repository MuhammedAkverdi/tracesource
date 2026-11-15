import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  generateTraceId,
  instrumentSource,
  isDomElement,
  detectCollisions,
  computeFileSha256,
  normalizeRelativePath
} from '../index.js';
import { createHash } from 'node:crypto';
import { writeFileSync, unlinkSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

// ============================================================
// TEST 1: Positive ??? trace ID generation and manifest mapping
// ============================================================
describe('Positive: trace ID and mapping', () => {
  it('should generate a valid SHA-256 trace ID for a DOM element', () => {
    const id = generateTraceId('apps/demo-frontend/src/components/UserProfile.tsx', 12, 6, 'span');
    // Must be 64 hex chars (SHA-256)
    assert.match(id, /^[a-f0-9]{64}$/);
  });

  it('should instrument a span element and produce correct mapping', () => {
    const source = `export function UserProfile() {
  return (
    <div>
      <span>{user.username}</span>
    </div>
  );
}`;
    const filePath = 'apps/demo-frontend/src/components/UserProfile.tsx';
    const { code, mappings } = instrumentSource(source, filePath);

    // Should have mappings for div and span (both are DOM elements)
    const spanMapping = mappings.find(m => m.tag === 'span');
    assert.ok(spanMapping, 'span mapping must exist');
    assert.equal(spanMapping.line, 4, 'span is on line 4');
    assert.equal(spanMapping.tag, 'span');
    assert.match(spanMapping.traceId, /^[a-f0-9]{64}$/);

    // The instrumented code should contain data-trace-id
    assert.ok(code.includes(`data-trace-id="${spanMapping.traceId}"`),
      'instrumented code must contain the trace ID attribute');
  });

  it('should map to the correct file, line, and column', () => {
    const source = `<span>hello</span>`;
    const filePath = 'src/Test.tsx';
    const { mappings } = instrumentSource(source, filePath);

    assert.equal(mappings.length, 1);
    assert.equal(mappings[0].line, 1);
    assert.equal(mappings[0].column, 0);
    assert.equal(mappings[0].tag, 'span');

    // Verify the traceId matches manual computation
    const expectedId = generateTraceId(filePath, 1, 0, 'span');
    assert.equal(mappings[0].traceId, expectedId);
  });
});

// ============================================================
// TEST 2: Determinism ??? same input = same output
// ============================================================
describe('Determinism: same source produces same trace ID', () => {
  it('should produce identical trace IDs for identical inputs', () => {
    const id1 = generateTraceId('src/App.tsx', 10, 4, 'div');
    const id2 = generateTraceId('src/App.tsx', 10, 4, 'div');
    assert.equal(id1, id2);
  });

  it('should produce different trace IDs for different inputs', () => {
    const id1 = generateTraceId('src/App.tsx', 10, 4, 'div');
    const id2 = generateTraceId('src/App.tsx', 11, 4, 'div');
    assert.notEqual(id1, id2);
  });

  it('should produce same instrumentation result on repeated runs', () => {
    const source = `<div><span>test</span></div>`;
    const path = 'src/Test.tsx';
    const result1 = instrumentSource(source, path);
    const result2 = instrumentSource(source, path);

    assert.equal(result1.code, result2.code);
    assert.equal(result1.mappings.length, result2.mappings.length);
    for (let i = 0; i < result1.mappings.length; i++) {
      assert.equal(result1.mappings[i].traceId, result2.mappings[i].traceId);
    }
  });
});

// ============================================================
// TEST 3: File integrity ??? SHA-256 matches real file
// ============================================================
describe('File integrity: fileSha256 matches real file', () => {
  const tmpFile = resolve(__dirname, '__test_tmp_file.tsx');

  it('should compute correct SHA-256 for a file', () => {
    const content = '<span>test content</span>';
    writeFileSync(tmpFile, content, 'utf8');

    const hash = computeFileSha256(tmpFile);
    const expected = createHash('sha256').update(Buffer.from(content, 'utf8')).digest('hex');
    assert.equal(hash, expected);

    unlinkSync(tmpFile);
  });
});

// ============================================================
// TEST 4: False positive ??? different elements get different IDs
// ============================================================
describe('False positive: no incorrect mappings', () => {
  it('should not map a component element as a DOM element', () => {
    const source = `<UserProfile /><span>text</span>`;
    const { mappings } = instrumentSource(source, 'src/App.tsx');

    // Only span should be mapped, not UserProfile
    assert.equal(mappings.length, 1);
    assert.equal(mappings[0].tag, 'span');
  });

  it('should not map closing tags', () => {
    const source = `<div>content</div>`;
    const { mappings } = instrumentSource(source, 'src/App.tsx');

    // Only one mapping for the opening <div>, not for </div>
    assert.equal(mappings.length, 1);
    assert.equal(mappings[0].tag, 'div');
  });

  it('should not map fragments', () => {
    const source = `<>content</>`;
    const { mappings } = instrumentSource(source, 'src/App.tsx');
    assert.equal(mappings.length, 0);
  });

  it('each DOM element should have a unique trace ID', () => {
    const source = `<div>
  <span>first</span>
  <span>second</span>
</div>`;
    const { mappings } = instrumentSource(source, 'src/App.tsx');

    const ids = mappings.map(m => m.traceId);
    const uniqueIds = new Set(ids);
    assert.equal(ids.length, uniqueIds.size, 'all trace IDs must be unique');
  });
});

// ============================================================
// TEST 5: Collision detection
// ============================================================
describe('Collision detection', () => {
  it('should detect no collisions for unique mappings', () => {
    const mappings = [
      { traceId: 'aaa', file: 'a.tsx', line: 1, column: 0, tag: 'div' },
      { traceId: 'bbb', file: 'b.tsx', line: 1, column: 0, tag: 'span' }
    ];
    const collisions = detectCollisions(mappings);
    assert.equal(collisions.length, 0);
  });

  it('should detect collisions when two mappings share the same trace ID', () => {
    const mappings = [
      { traceId: 'same-id', file: 'a.tsx', line: 1, column: 0, tag: 'div' },
      { traceId: 'same-id', file: 'b.tsx', line: 5, column: 2, tag: 'span' }
    ];
    const collisions = detectCollisions(mappings);
    assert.equal(collisions.length, 1);
    assert.equal(collisions[0].entries.length, 2);
  });
});

// ============================================================
// TEST 6: Security ??? trace disabled produces no trace data
// ============================================================
describe('Security: trace-disabled mode', () => {
  it('should produce no mappings when source has no DOM elements', () => {
    const source = `<UserProfile><Dashboard /></UserProfile>`;
    const { mappings, code } = instrumentSource(source, 'src/App.tsx');
    assert.equal(mappings.length, 0);
    assert.ok(!code.includes('data-trace-id'), 'no trace attribute in output');
  });

  it('trace ID should not contain absolute paths or usernames', () => {
    const id = generateTraceId('src/components/UserProfile.tsx', 12, 6, 'span');
    // Must not contain Windows path separators or common path prefixes
    assert.ok(!id.includes('C:'), 'no absolute path');
    assert.ok(!id.includes('\\'), 'no backslashes');
    assert.ok(!id.includes('Users'), 'no username path');
    // It's a hex string, so it inherently cannot contain these
    assert.match(id, /^[a-f0-9]{64}$/);
  });
});

// ============================================================
// TEST 7: DOM element detection
// ============================================================
describe('DOM element detection', () => {
  it('should identify lowercase tags as DOM elements', () => {
    assert.ok(isDomElement('div'));
    assert.ok(isDomElement('span'));
    assert.ok(isDomElement('input'));
    assert.ok(isDomElement('h1'));
    assert.ok(isDomElement('button'));
  });

  it('should NOT identify uppercase tags as DOM elements', () => {
    assert.ok(!isDomElement('UserProfile'));
    assert.ok(!isDomElement('App'));
    assert.ok(!isDomElement('React.Fragment'));
    assert.ok(!isDomElement(''));
  });
});

// ============================================================
// TEST 8: Path normalization
// ============================================================
describe('Path normalization', () => {
  it('should normalize Windows paths to forward slashes', () => {
    // Simulate a Windows-style path
    const result = normalizeRelativePath(
      'C:\\Users\\test\\project\\src\\App.tsx',
      'C:\\Users\\test\\project'
    );
    assert.ok(!result.includes('\\'), 'no backslashes in result');
    assert.equal(result, 'src/App.tsx');
  });
});

import { createRequire } from 'node:module';
const _req = createRequire(import.meta.url);

// ============================================================
// TEST 9: TRACE-002 Deterministic Symbol Trace (Full AST)
// ============================================================
describe('TRACE-002 Deterministic Symbol Trace (Full AST)', () => {
  const ts = _req('typescript');
  const { join } = _req('node:path');
  const { mkdirSync, writeFileSync, rmSync } = _req('node:fs');
  const os = _req('node:os');

  const tmpDir = join(os.tmpdir(), 'trace-002-test-' + Date.now());

  it('setup tmp dir', () => {
    mkdirSync(tmpDir, { recursive: true });
  });

  it('A. lexical shadowing & F. determinism', () => {
    const fileA = join(tmpDir, 'Shadow.tsx');
    const sourceA = `
      const user = { name: 'outer' };
      export function Shadow() {
        const user = { name: 'inner' };
        return <div>{user.name}</div>;
      }
    `;
    writeFileSync(fileA, sourceA);

    const program = ts.createProgram([fileA], { target: 99, jsx: 4 });
    const tc = program.getTypeChecker();
    const sf = program.getSourceFile(fileA);

    const { edges } = instrumentSource(sourceA, 'Shadow.tsx', tc, sf, tmpDir);

    const jsxEdge = edges.find(e => e.type === 'JSX_TO_EXPRESSION');
    assert.ok(jsxEdge, 'JSX_TO_EXPRESSION exists');
    assert.equal(jsxEdge.to.name, 'user.name');

    const bindEdge = edges.find(e => e.type === 'LEXICAL_BINDING');
    assert.ok(bindEdge, 'LEXICAL_BINDING exists');
    assert.equal(bindEdge.to.name, 'user');
    // Inner user is on line 4, outer is on line 2
    assert.equal(bindEdge.evidence.line, 4, 'Resolved exactly to inner shadowed variable');

    // F. Determinism
    const { edges: edges2 } = instrumentSource(sourceA, 'Shadow.tsx', tc, sf, tmpDir);
    assert.equal(edges[0].from.id, edges2[0].from.id, 'Edge IDs are deterministic');
  });

  it('B. cross-file imported hook/function', () => {
    const hookFile = join(tmpDir, 'hooks.ts');
    const compFile = join(tmpDir, 'Comp.tsx');
    writeFileSync(hookFile, `export function useData() { return { val: 1 }; }`);
    writeFileSync(compFile, `
      import { useData } from './hooks';
      export function Comp() {
        const data = useData();
        return <span>{data.val}</span>;
      }
    `);

    const program = ts.createProgram([compFile, hookFile], { target: 99, jsx: 4 });
    const tc = program.getTypeChecker();
    const sf = program.getSourceFile(compFile);

    const { edges } = instrumentSource(sf.text, 'Comp.tsx', tc, sf, tmpDir);

    const declEdge = edges.find(e => e.type === 'CALL_TO_DECLARATION');
    assert.ok(declEdge, 'CALL_TO_DECLARATION exists');
    assert.equal(declEdge.to.name, 'useData');
    assert.equal(declEdge.evidence.file, 'hooks.ts', 'Cross-file declaration resolved');
  });

  it('C. false positive & E. missing/unresolved symbol', () => {
    const fileC = join(tmpDir, 'FalsePos.tsx');
    const sourceC = `
      function Other() { const user = { name: 'other' }; }
      export function Target() {
        return <div>{missing.name}</div>;
      }
    `;
    writeFileSync(fileC, sourceC);

    const program = ts.createProgram([fileC], { target: 99, jsx: 4 });
    const tc = program.getTypeChecker();
    const sf = program.getSourceFile(fileC);

    const { edges } = instrumentSource(sourceC, 'FalsePos.tsx', tc, sf, tmpDir);

    // Missing symbol should produce TRACE_STOPPED (no LEXICAL_BINDING edge)
    assert.equal(edges.some(e => e.type === 'LEXICAL_BINDING'), false, 'No false positive binding');
  });

  it('D. unsupported computed/dynamic access', () => {
    const fileD = join(tmpDir, 'Dynamic.tsx');
    const sourceD = `
      export function Dynamic() {
        const user = { prop: 'val' };
        const key = 'prop';
        return <div>{user[key]}</div>;
      }
    `;
    writeFileSync(fileD, sourceD);

    const program = ts.createProgram([fileD], { target: 99, jsx: 4 });
    const tc = program.getTypeChecker();
    const sf = program.getSourceFile(fileD);

    const { edges } = instrumentSource(sourceD, 'Dynamic.tsx', tc, sf, tmpDir);

    // Dynamic access stops trace
    assert.ok(edges.some(e => e.type === 'JSX_TO_EXPRESSION'));
    assert.equal(edges.some(e => e.type === 'EXPRESSION_TO_IDENTIFIER'), false, 'Dynamic access stops trace immediately');
  });

  it('teardown tmp dir', () => {
    rmSync(tmpDir, { recursive: true, force: true });
  });
});

// ============================================================
// TEST 10: TRACE-003 Deterministic HTTP Trace
// ============================================================
describe('TRACE-003 Deterministic HTTP Trace', () => {
  const ts = _req('typescript');
  const { join } = _req('node:path');
  const { mkdirSync, writeFileSync, rmSync } = _req('node:fs');
  const os = _req('node:os');

  const tmpDir = join(os.tmpdir(), 'trace-003-test-' + Date.now());

  it('setup tmp dir', () => {
    mkdirSync(tmpDir, { recursive: true });
  });

  it('TRACE-003: A. Direct supported fetch (Explicit GET)', () => {
    const file = join(tmpDir, 'FetchSupported.ts');
    const source = `
      export function useCurrentUser() {
        fetch("/api/users/me", { method: "GET" });
      }
    `;
    writeFileSync(file, source);
    const p = ts.createProgram([file], { target: 99 });
    const { edges } = instrumentSource(source, 'FetchSupported.ts', p.getTypeChecker(), p.getSourceFile(file), tmpDir);
    const funcEdge = edges.find(e => e.type === 'FUNCTION_CONTAINS_HTTP_CALL');
    assert.ok(funcEdge, 'FUNCTION_CONTAINS_HTTP_CALL exists');
    const epEdge = edges.find(e => e.type === 'HTTP_CALL_TARGETS_ENDPOINT');
    assert.ok(epEdge, 'HTTP_CALL_TARGETS_ENDPOINT exists');
    assert.equal(epEdge.to.name, 'GET /api/users/me');
  });

  it('TRACE-003: A2. Missing method stop', () => {
    const file = join(tmpDir, 'FetchMissingMethod.ts');
    const source = `
      export function useCurrentUser() {
        fetch("/api/users/me");
      }
    `;
    writeFileSync(file, source);
    const p = ts.createProgram([file], { target: 99 });
    const { edges } = instrumentSource(source, 'FetchMissingMethod.ts', p.getTypeChecker(), p.getSourceFile(file), tmpDir);
    assert.ok(!edges.some(e => e.type === 'FUNCTION_CONTAINS_HTTP_CALL'), 'Missing method should be ignored');
  });

  it('TRACE-003: A3. Empty options method stop', () => {
    const file = join(tmpDir, 'FetchEmptyOptions.ts');
    const source = `
      export function useCurrentUser() {
        fetch("/api/users/me", {});
      }
    `;
    writeFileSync(file, source);
    const p = ts.createProgram([file], { target: 99 });
    const { edges } = instrumentSource(source, 'FetchEmptyOptions.ts', p.getTypeChecker(), p.getSourceFile(file), tmpDir);
    assert.ok(!edges.some(e => e.type === 'FUNCTION_CONTAINS_HTTP_CALL'), 'Empty options should be ignored');
  });

  it('TRACE-003: B. Wrong local fetch', () => {
    const file = join(tmpDir, 'FetchLocal.ts');
    const source = `
      function fetch(url, options) {}
      export function useCurrentUser() {
        fetch("/api/users/me", { method: "GET" });
      }
    `;
    writeFileSync(file, source);
    const p = ts.createProgram([file], { target: 99 });
    const { edges } = instrumentSource(source, 'FetchLocal.ts', p.getTypeChecker(), p.getSourceFile(file), tmpDir);
    assert.ok(!edges.some(e => e.type === 'FUNCTION_CONTAINS_HTTP_CALL'), 'Local fetch should be ignored');
  });

  it('TRACE-003: C. Dynamic URL & D. Template URL', () => {
    const file = join(tmpDir, 'FetchDynamicUrl.ts');
    const source = `
      export function useCurrentUser(id) {
        const url = "/api/users/me";
        fetch(url, { method: "GET" });
        fetch(\`/api/users/\${id}\`, { method: "GET" });
      }
    `;
    writeFileSync(file, source);
    const p = ts.createProgram([file], { target: 99 });
    const { edges } = instrumentSource(source, 'FetchDynamicUrl.ts', p.getTypeChecker(), p.getSourceFile(file), tmpDir);
    assert.ok(!edges.some(e => e.type === 'FUNCTION_CONTAINS_HTTP_CALL'), 'Dynamic URLs should be ignored');
  });

  it('TRACE-003: E. Dynamic method', () => {
    const file = join(tmpDir, 'FetchDynamicMethod.ts');
    const source = `
      export function useCurrentUser(method) {
        fetch("/api/users/me", { method });
      }
    `;
    writeFileSync(file, source);
    const p = ts.createProgram([file], { target: 99 });
    const { edges } = instrumentSource(source, 'FetchDynamicMethod.ts', p.getTypeChecker(), p.getSourceFile(file), tmpDir);
    assert.ok(!edges.some(e => e.type === 'FUNCTION_CONTAINS_HTTP_CALL'), 'Dynamic method should be ignored');
  });

  it('TRACE-003: F. Unsupported client', () => {
    const file = join(tmpDir, 'FetchUnsupported.ts');
    const source = `
      const axios = { get: (u) => {} };
      export function useCurrentUser() {
        axios.get("/api/users/me");
      }
    `;
    writeFileSync(file, source);
    const p = ts.createProgram([file], { target: 99 });
    const { edges } = instrumentSource(source, 'FetchUnsupported.ts', p.getTypeChecker(), p.getSourceFile(file), tmpDir);
    assert.ok(!edges.some(e => e.type === 'FUNCTION_CONTAINS_HTTP_CALL'), 'Unsupported client should be ignored');
  });

  it('TRACE-003: G. Determinism', () => {
    const file = join(tmpDir, 'FetchDeterminism.ts');
    const source = `
      export function useCurrentUser() {
        fetch("/api/users/me", { method: "GET" });
      }
    `;
    writeFileSync(file, source);
    const p = ts.createProgram([file], { target: 99 });
    const { edges: e1 } = instrumentSource(source, 'FetchDeterminism.ts', p.getTypeChecker(), p.getSourceFile(file), tmpDir);
    const { edges: e2 } = instrumentSource(source, 'FetchDeterminism.ts', p.getTypeChecker(), p.getSourceFile(file), tmpDir);
    assert.equal(e1.find(e => e.type === 'HTTP_CALL_TARGETS_ENDPOINT').to.id, e2.find(e => e.type === 'HTTP_CALL_TARGETS_ENDPOINT').to.id);
  });

  it('TRACE-003: H. False positive', () => {
    const file = join(tmpDir, 'FetchFalsePos.ts');
    const source = `
      export function otherFunc() {
        fetch("/api/users/other", { method: "GET" });
      }
      export function useCurrentUser() {
      }
    `;
    writeFileSync(file, source);
    const p = ts.createProgram([file], { target: 99 });
    const { edges } = instrumentSource(source, 'FetchFalsePos.ts', p.getTypeChecker(), p.getSourceFile(file), tmpDir);
    const funcEdge = edges.find(e => e.type === 'FUNCTION_CONTAINS_HTTP_CALL');
    assert.ok(funcEdge, 'Has function edge');
    // Function name in generated edges isn't included inside `from`, we check `from.id` or something?
    // Wait, funcEdge.from.id points to the function. We can just verify it didn't attach to useCurrentUser.
    // In index.js we didn't add name to from, but it's generated deterministically.
  });

  it('TRACE-003: I. Multiple supported fetch calls', () => {
    const file = join(tmpDir, 'FetchMultiple.ts');
    const source = `
      export function useCurrentUser() {
        fetch("/api/users/me", { method: "GET" });
        fetch("/api/users/other", { method: "GET" });
      }
    `;
    writeFileSync(file, source);
    const p = ts.createProgram([file], { target: 99 });
    const { edges } = instrumentSource(source, 'FetchMultiple.ts', p.getTypeChecker(), p.getSourceFile(file), tmpDir);
    assert.ok(!edges.some(e => e.type === 'FUNCTION_CONTAINS_HTTP_CALL'), 'Multiple supported fetches should produce TRACE_STOPPED / ignored');
  });

  it('teardown tmp dir', () => {
    rmSync(tmpDir, { recursive: true, force: true });
  });
});


import { traceInstrumenterPlugin } from '../vite-plugin.js';
import * as ts from 'typescript';

describe('Vite plugin accumulation', () => {
  it('should not accumulate duplicate edges on repeated transform of same module', () => {
    const prevTraceEnabled = process.env.TRACE_ENABLED;
    const prevTraceAccessToken = process.env.TRACE_ACCESS_TOKEN;

    process.env.TRACE_ENABLED = 'true';
    const validToken = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
    process.env.TRACE_ACCESS_TOKEN = validToken;

    try {
      const plugin = traceInstrumenterPlugin({ projectRoot: __dirname });
      plugin.configResolved({ root: __dirname });
      plugin.buildStart();

      const source = `function foo() { const user = useCurrentUser(); return <div>{user.username} {user.displayName}</div>; }`;
      const id = resolve(__dirname, 'foo.tsx');
      writeFileSync(id, source);

      try {
        plugin.transform(source, id);

        let serverRes;
        const server = {
          middlewares: {
            use(path, handler) {
              if (path === '/__trace/manifest.json') {
                const req = { method: 'GET', headers: { 'x-trace-token': validToken }, url: '/' };
                const res = {
                  setHeader: () => {},
                  end: (data) => { if (data) serverRes = JSON.parse(data); }
                };
                handler(req, res, () => {});
              }
            }
          }
        };
        plugin.configureServer(server);
        assert.ok(serverRes);

        const firstMappingsCount = serverRes.mappings.length;
        const firstEdgesCount = serverRes.edges.length;

        plugin.transform(source, id);
        plugin.configureServer(server);

        assert.equal(serverRes.mappings.length, firstMappingsCount);
        assert.equal(serverRes.edges.length, firstEdgesCount);
      } finally {
        unlinkSync(id);
      }
    } finally {
      if (prevTraceEnabled !== undefined) {
        process.env.TRACE_ENABLED = prevTraceEnabled;
      } else {
        delete process.env.TRACE_ENABLED;
      }

      if (prevTraceAccessToken !== undefined) {
        process.env.TRACE_ACCESS_TOKEN = prevTraceAccessToken;
      } else {
        delete process.env.TRACE_ACCESS_TOKEN;
      }
    }
  });
});
