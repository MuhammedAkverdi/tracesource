import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { tmpdir } from 'node:os';
import { instrumentSource } from '../index.js';

const require = createRequire(import.meta.url);
const ts = require('typescript');

const declarations = `
declare module 'axios' {
  const axios: any;
  export default axios;
}
declare module '@tanstack/react-query' {
  export function useQuery(options: any): any;
  export function useMutation(options: any): any;
}
`;

function analyzeProject(files) {
  const root = mkdtempSync(join(tmpdir(), 'TRACE 011 İ Network '));
  const paths = [];
  try {
    for (const [name, source] of Object.entries({ 'network-modules.d.ts': declarations, ...files })) {
      const path = join(root, name);
      mkdirSync(join(path, '..'), { recursive: true });
      writeFileSync(path, source, 'utf8');
      paths.push(path);
    }
    const program = ts.createProgram(paths, {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      jsx: ts.JsxEmit.ReactJSX,
      strict: true,
      skipLibCheck: true
    });
    const checker = program.getTypeChecker();
    const results = [];
    for (const path of paths.filter(path => !path.endsWith('.d.ts'))) {
      const sourceFile = program.getSourceFile(path);
      results.push(instrumentSource(
        readFileSync(path, 'utf8'),
        relative(root, path).split('\\').join('/'),
        checker,
        sourceFile,
        root,
        program
      ));
    }
    return {
      edges: results.flatMap(result => result.edges),
      code: results.map(result => result.code).join('\n')
    };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function endpoints(result) {
  return result.edges
    .filter(edge => edge.type === 'HTTP_CALL_TARGETS_ENDPOINT')
    .map(edge => edge.to.name)
    .sort();
}

function delegationEdges(result) {
  return result.edges.filter(edge =>
    edge.type === 'FUNCTION_CALLS_FUNCTION' || edge.type === 'FUNCTION_USES_QUERY_HANDLER'
  );
}

test('direct fetch and a local wrapper retain one exact HTTP route', () => {
  const result = analyzeProject({
    'client.ts': `
      function requestCustomer() {
        return fetch('/api/customers/42', { method: 'GET' });
      }
      export function useCustomer() {
        return requestCustomer();
      }
    `
  });
  assert.deepEqual(endpoints(result), ['GET /api/customers/42']);
  assert.equal(delegationEdges(result).length, 1);
  assert.match(result.code, /window\.__traceFetch/u);
});

test('a class method retains locked direct global fetch evidence', () => {
  const result = analyzeProject({
    'class-client.ts': `
      export class Api {
        load() {
          return fetch('/api/users/me', { method: 'GET' });
        }
      }
    `
  });
  assert.deepEqual(endpoints(result), ['GET /api/users/me']);
  const ownerEdge = result.edges.find(edge => edge.type === 'FUNCTION_CONTAINS_HTTP_CALL');
  assert.equal(ownerEdge?.from.type, 'METHOD_DECLARATION');
  assert.match(result.code, /window\.__traceFetch/u);
});

test('import aliases and deterministic multi-hop wrappers resolve without duplicate endpoints', () => {
  const files = {
    'request.ts': `export function requestCustomer() { return fetch('/api/customers/42', { method: 'GET' }); }`,
    'client.ts': `import { requestCustomer as load } from './request'; export const getCustomer = () => load();`,
    'hook.ts': `import { getCustomer as readCustomer } from './client'; export function useCustomer() { return readCustomer(); }`
  };
  const first = analyzeProject(files);
  const second = analyzeProject(files);
  assert.deepEqual(endpoints(first), ['GET /api/customers/42']);
  assert.equal(delegationEdges(first).length, 2, JSON.stringify(first.edges, null, 2));
  assert.deepEqual(
    [...first.edges].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
    [...second.edges].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)))
  );
});

test('unresolved and dynamic wrapper boundaries produce no endpoint evidence', () => {
  const result = analyzeProject({
    'dynamic.ts': `
      export function request(client: (url: string) => unknown, url: string) { return client(url); }
      export function useCustomer(client: (url: string) => unknown, id: string) {
        return request(client, \`/api/customers/\${id}\`);
      }
    `
  });
  assert.deepEqual(endpoints(result), []);
  assert.deepEqual(delegationEdges(result), []);
});

test('direct Axios method and exact config-object forms resolve literal method and path', () => {
  const result = analyzeProject({
    'axios-direct.ts': `
      import transport from 'axios';
      export function readCustomer() { return transport.get('/api/customers/42'); }
      export function createOrder(payload: unknown) { return transport.post('/api/orders', payload); }
      export function readConfig() { return transport({ url: '/api/customers/42', method: 'GET' }); }
    `
  });
  assert.deepEqual(endpoints(result), ['GET /api/customers/42', 'GET /api/customers/42', 'POST /api/orders']);
  assert.equal(result.edges.filter(edge => edge.type === 'FUNCTION_CONTAINS_HTTP_CALL').length, 3);
  assert.match(result.code, /window\.__traceStaticHttp/u);
});

test('deterministic Axios root aliases retain supported literal requests', () => {
  const result = analyzeProject({
    'axios-alias.ts': `
      import axios from 'axios';
      const first = axios;
      const second = first;
      export function readCustomer() { return second.get('/api/customers/42'); }
    `
  });
  assert.deepEqual(endpoints(result), ['GET /api/customers/42']);
  assert.match(result.code, /window\.__traceStaticHttp/u);
});

test('uninitialized declarations are not Axios aliases and do not interrupt safe evidence', () => {
  const result = analyzeProject({
    'axios-uninitialized.ts': `
      import axios from 'axios';
      let unrelated: unknown;
      let api;
      const transport = axios;
      export function readCustomer() { return transport.get('/api/customers/42'); }
    `
  });
  assert.deepEqual(endpoints(result), ['GET /api/customers/42']);
  assert.equal(result.edges.filter(edge => edge.type === 'FUNCTION_CONTAINS_HTTP_CALL').length, 1);
  assert.match(result.code, /window\.__traceStaticHttp/u);
});

test('a static Axios instance combines exact baseURL and request path', () => {
  const result = analyzeProject({
    'axios-instance.ts': `
      import axios from 'axios';
      const api = axios.create({ baseURL: '/api' });
      export function readCustomer() { return api.get('/customers/42'); }
    `
  });
  assert.deepEqual(endpoints(result), ['GET /api/customers/42']);
});

test('dynamic, intercepted, reassigned, and unknown Axios forms fail closed', () => {
  const cases = [
    `import axios from 'axios'; const root = '/api'; const api = axios.create({ baseURL: root }); export function run() { return api.get('/customers/42'); }`,
    `import axios from 'axios'; const api = axios.create({ baseURL: '/api' }); api.interceptors.request.use((value: unknown) => value); export function run() { return api.get('/customers/42'); }`,
    `import axios from 'axios'; let api = axios.create({ baseURL: '/api' }); api = axios.create({ baseURL: '/other' }); export function run() { return api.get('/customers/42'); }`,
    `const api = { get(value: string) { return value; } }; export function run() { return api.get('/api/customers/42'); }`,
    `import axios from 'axios'; export function run(url: string) { return axios.get(url); }`,
    `import axios from 'axios'; export function run(method: string) { return axios({ url: '/api/customers/42', method }); }`
  ];
  for (const [index, source] of cases.entries()) {
    assert.deepEqual(endpoints(analyzeProject({ [`case-${index}.ts`]: source })), []);
  }
});

test('Axios root mutation through original or aliased identities fails closed', () => {
  const cases = [
    `import axios from 'axios'; const alias = axios; alias.defaults.baseURL = '/other'; export function run() { return axios.get('/api/customers/42'); }`,
    `import axios from 'axios'; const alias = axios; alias.interceptors.request.use((value: unknown) => value); export function run() { return alias.get('/api/customers/42'); }`,
    `import axios from 'axios'; const first = axios; const second = first; second.defaults.baseURL = '/other'; export function run() { return first.get('/api/customers/42'); }`,
    `import axios from 'axios'; const alias = axios; axios.interceptors.request.use((value: unknown) => value); export function run() { return alias.get('/api/customers/42'); }`,
    `import axios from 'axios'; let alias = axios; alias = axios.create({ baseURL: '/other' }); export function run() { return alias.get('/api/customers/42'); }`
  ];
  for (const [index, source] of cases.entries()) {
    const result = analyzeProject({ [`axios-alias-mutation-${index}.ts`]: source });
    assert.deepEqual(endpoints(result), []);
    assert.equal(result.edges.some(edge => edge.type === 'FUNCTION_CONTAINS_HTTP_CALL'), false);
    assert.doesNotMatch(result.code, /window\.__traceStaticHttp/u);
  }
});

test('queryFn and mutationFn follow only their compiler-resolved network functions', () => {
  const result = analyzeProject({
    'query.ts': `
      import axios from 'axios';
      import { useQuery as query, useMutation } from '@tanstack/react-query';
      function getCustomer() { return fetch('/api/customers/42', { method: 'GET' }); }
      function createOrder(payload: unknown) { return axios.post('/api/orders', payload); }
      export function useCustomer() {
        return query({ queryKey: ['/not-an-endpoint', 'customer'], queryFn: () => getCustomer() });
      }
      export function useCreateOrder() {
        return useMutation({ mutationFn: createOrder });
      }
    `
  });
  assert.deepEqual(endpoints(result), ['GET /api/customers/42', 'POST /api/orders']);
  const queryEdges = result.edges.filter(edge => edge.type === 'FUNCTION_USES_QUERY_HANDLER');
  assert.equal(queryEdges.length, 2);
  assert.deepEqual(queryEdges.map(edge => edge.evidence.handler).sort(), ['mutationFn', 'queryFn']);
  assert.doesNotMatch(JSON.stringify(result.edges), /not-an-endpoint/u);
});

test('queryKey, hook names, comments, and local query lookalikes never create endpoint evidence', () => {
  const result = analyzeProject({
    'query-negative.ts': `
      import { useQuery } from '@tanstack/react-query';
      const localQuery = (value: unknown) => value;
      export function useNamedApiHook() {
        // GET /api/guessed must never be evidence.
        useQuery({ queryKey: ['/api/guessed'] });
        return localQuery({ queryFn: () => '/api/also-guessed' });
      }
    `
  });
  assert.deepEqual(endpoints(result), []);
  assert.deepEqual(delegationEdges(result), []);

  const reassignedHandler = analyzeProject({
    'query-reassigned.ts': `
      import { useQuery } from '@tanstack/react-query';
      function requestCustomer() { return fetch('/api/customers/42', { method: 'GET' }); }
      requestCustomer = () => fetch('/api/other', { method: 'GET' });
      export function useCustomer() { return useQuery({ queryKey: ['customer'], queryFn: requestCustomer }); }
    `
  });
  assert.equal(reassignedHandler.edges.some(edge => edge.type === 'FUNCTION_USES_QUERY_HANDLER'), false);
});

test('network evidence excludes bodies, tokens, Authorization, cookies, and customer values', () => {
  const marker = 'forbidden-customer-value';
  const result = analyzeProject({
    'security.ts': `
      import axios from 'axios';
      export function submit() {
        const payload = { value: '${marker}' };
        return axios.post('/api/orders', payload);
      }
    `
  });
  const evidence = JSON.stringify(result.edges);
  assert.doesNotMatch(evidence, new RegExp(marker, 'u'));
  assert.doesNotMatch(evidence, /authorization|cookie|credential|password|token|requestBody|responseBody/iu);
});
