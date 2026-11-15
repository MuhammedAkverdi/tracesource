// V12.7-A8: the served-source set is derived from the pinned LOCAL_WORKTREE_SNAPSHOT
// manifest and the exact working-tree bytes (never from HEAD, a branch or an analysis
// projection), with the measured served-text transform and exact URL ownership.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { createLocalWorktreeSnapshot, validateLocalWorkspaceConfig, sha256, canonicalJson } from '../../packages/multi-repo-workspace/src/index.js';
import { buildLiveSourceAuthoritySet, buildLocalLiveSourceAuthority, liveSourceAuthorityResponse, LIVE_SOURCE_LIMITS, LIVE_SOURCE_CONTRACT }
  from '../../packages/multi-repo-workspace/src/live-source-authority.js';

const temp = mkdtempSync(join(tmpdir(), 'trace-v12-7-a8-authority-'));
test.after(() => rmSync(temp, { recursive: true, force: true, maxRetries: 3 }));
const SENTINEL = 'TRACE_SOURCE_PRIVATE_SENTINEL_123456';

function repository(name) {
  const root = join(temp, name);
  mkdirSync(root, { recursive: true });
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', windowsHide: true, stdio: 'pipe',
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).trim();
  const put = (file, bytes) => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), bytes); };
  git('init', '-q'); git('config', 'user.name', 'TRACE Synthetic'); git('config', 'user.email', 'trace@example.invalid'); git('config', 'core.autocrlf', 'false');
  return { root, git, put };
}

const bank = repository('bank');
const admin = repository('admin');
const text = value => Buffer.from(value, 'utf8');
const S0 = text(`(function () {\n  const secret = '${SENTINEL}';\n  document.title = 'Islem Gecmisini Goster';\n})();\n`);
const S1 = text(`(function () {\n  const secret = '${SENTINEL}';\n  document.title = 'İşlem Geçmişini Göster';\n})();\n`);
bank.put('.gitignore', 'dist/\nnode_modules/\n');
bank.put('Web/wwwroot/js/app.js', S0);
bank.put('Web/wwwroot/js/staged.js', text('function staged() { return 0; }\n'));
bank.put('Web/wwwroot/js/crlf.js', text('function crlf() {\r\n  return 1;\r\n}\r\n'));
bank.put('Web/wwwroot/js/bom.js', Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), text('function bom() { return 2; }\n')]));
bank.put('Web/wwwroot/js/latin1.js', Buffer.concat([text("const cafe = 'caf"), Buffer.from([0xe9]), text("';\n")]));
bank.put('Web/wwwroot/js/dup.js', text('function dup() {}\n'));
bank.put('Admin/wwwroot/js/dup.js', text('function dup() {}\n'));
bank.put('Web/wwwroot/js/Case.js', text('function upper() {}\n'));
bank.put('Other/wwwroot/js/case.js', text('function lower() {}\n'));
bank.put('Web/wwwroot/js/a b.js', text('function spaced() {}\n'));
bank.put('Web/Scripts/legacy.js', text('function legacy() {}\n'));
bank.put('Web/wwwroot/js/shared.js', text('function shared() {}\n'));
bank.git('add', '.'); bank.git('commit', '-q', '-m', 'baseline');
admin.put('Web/wwwroot/js/shared.js', text('function shared() {}\n'));
admin.git('add', '.'); admin.git('commit', '-q', '-m', 'baseline');
// Working tree: modified (S1, not HEAD's S0), staged, untracked, ignored.
bank.put('Web/wwwroot/js/app.js', S1);
bank.put('Web/wwwroot/js/staged.js', text('function staged() { return 1; }\n'));
bank.git('add', 'Web/wwwroot/js/staged.js');
bank.put('Web/wwwroot/js/untracked.js', text('function untracked() {}\n'));
bank.put('dist/js/built.js', text('function built() {}\n'));
const config = validateLocalWorkspaceConfig({ version: 1, contracts: [], repositories: [
  { repoId: 'bank-web', role: 'frontend', root: bank.root, expectedCommit: bank.git('rev-parse', 'HEAD'), languages: ['javascript'] },
  { repoId: 'bank-admin', role: 'frontend', root: admin.root, expectedCommit: admin.git('rev-parse', 'HEAD'), languages: ['javascript'] }] });
const workspace = join(temp, 'workspace');
mkdirSync(workspace);
const statusBefore = bank.git('status', '--porcelain=v1', '--untracked-files=all');
const manifest = createLocalWorktreeSnapshot(config, join(workspace, 'local-worktree-snapshot.json'));
const built = buildLocalLiveSourceAuthority(config, manifest);
const record = (repoId, file) => built.set.files.find(item => item.repoId === repoId && item.file === file);

test('A8 set: every snapshot .js file, working-tree bytes and status, never HEAD', () => {
  assert.equal(built.state, 'READY');
  assert.equal(built.set.contract, LIVE_SOURCE_CONTRACT);
  assert.equal(built.set.snapshotSha256, manifest.snapshotSha256);
  const app = record('bank-web', 'Web/wwwroot/js/app.js');
  assert.equal(app.gitStatus, 'TRACKED_MODIFIED');
  assert.equal(app.contentSha256, sha256(S1));
  assert.notEqual(app.contentSha256, sha256(S0), 'modified bytes are never attributed to HEAD');
  assert.equal(app.liveSha256, sha256(S1));
  assert.equal(app.urlPath, 'js/app.js');
  assert.equal(record('bank-web', 'Web/wwwroot/js/staged.js').gitStatus, 'TRACKED_STAGED');
  assert.equal(record('bank-web', 'Web/wwwroot/js/staged.js').contentSha256, sha256(readFileSync(join(bank.root, 'Web/wwwroot/js/staged.js'))));
  assert.equal(record('bank-web', 'Web/wwwroot/js/untracked.js').gitStatus, 'UNTRACKED');
  assert.equal(built.set.files.some(item => item.file.startsWith('dist/')), false, 'ignored/generated output is not authority');
  const manifestJs = manifest.repositories.flatMap(repo => repo.files.filter(item => /\.js$/iu.test(item.relativePath)).map(item => `${repo.repositoryId}\0${item.relativePath}`));
  assert.deepEqual(built.set.files.map(item => `${item.repoId}\0${item.file}`).sort(), manifestJs.sort(), 'whole snapshot inventory, no projection');
});

test('A8 set: measured served-text transform, no normalization', () => {
  const crlf = record('bank-web', 'Web/wwwroot/js/crlf.js');
  assert.equal(crlf.liveSha256, crlf.contentSha256, 'CR kept');
  assert.notEqual(crlf.liveSha256, sha256(text('function crlf() {\n  return 1;\n}\n')));
  const bom = record('bank-web', 'Web/wwwroot/js/bom.js');
  assert.equal(bom.liveSha256, sha256(text('function bom() { return 2; }\n')), 'one UTF-8 BOM removed');
  assert.notEqual(bom.liveSha256, bom.contentSha256);
  const latin = record('bank-web', 'Web/wwwroot/js/latin1.js');
  assert.equal(latin.liveSha256, null);
  assert.deepEqual(latin.flags, ['FILE_NOT_UTF8']);
  assert.equal(record('bank-web', 'Web/wwwroot/js/app.js').liveSha256, sha256(S1), 'non-ASCII UTF-8 bytes hashed as they are');
});

test('A8 set: exact URL ownership, duplicates, case collisions, repositories', () => {
  for (const [repo, file] of [['bank-web', 'Web/wwwroot/js/dup.js'], ['bank-web', 'Admin/wwwroot/js/dup.js'], ['bank-web', 'Web/wwwroot/js/Case.js'],
    ['bank-web', 'Other/wwwroot/js/case.js'], ['bank-web', 'Web/wwwroot/js/shared.js'], ['bank-admin', 'Web/wwwroot/js/shared.js']])
    assert.ok(record(repo, file).flags.includes('URL_PATH_AMBIGUOUS'), `${repo}:${file} is not a unique URL owner`);
  assert.deepEqual(record('bank-web', 'Web/wwwroot/js/a b.js').flags, ['URL_PATH_UNMODELED'], 'a path needing escapes is not an exact URL path');
  assert.equal(record('bank-web', 'Web/wwwroot/js/a b.js').urlPath, null);
  assert.equal(record('bank-web', 'Web/Scripts/legacy.js').urlPath, null, 'only wwwroot is served by the v1 mapping');
  assert.deepEqual(record('bank-web', 'Web/Scripts/legacy.js').flags, []);
  assert.deepEqual(record('bank-web', 'Web/wwwroot/js/app.js').flags, []);
});

test('A8 set: deterministic response, whole-set receipt and no source text', () => {
  const again = buildLocalLiveSourceAuthority(config, manifest);
  assert.equal(again.setJson, built.setJson);
  const { body } = liveSourceAuthorityResponse(built);
  const parsed = JSON.parse(body);
  assert.equal(parsed.schemaVersion, 'trace.pilot.live-source-authority/1');
  assert.equal(parsed.state, 'READY');
  assert.equal(sha256(body.slice(body.indexOf('"set":') + 6, body.indexOf(',"setSha256":'))), parsed.setSha256);
  assert.equal(canonicalJson(parsed.set), built.setJson);
  for (const secret of [SENTINEL, 'İşlem', 'function', bank.root, admin.root]) assert.ok(!body.includes(secret), `set must not carry ${secret}`);
});

test('A8 set: drift, deletion and forged records stop the build (never a stale set)', () => {
  const file = join(bank.root, 'Web/wwwroot/js/app.js');
  writeFileSync(file, Buffer.concat([S1, text('//')]));
  assert.throws(() => buildLocalLiveSourceAuthority(config, manifest), { code: 'SOURCE_CHANGED_AFTER_SNAPSHOT' });
  unlinkSync(file);
  assert.throws(() => buildLocalLiveSourceAuthority(config, manifest), { code: 'SOURCE_MISSING_AFTER_SNAPSHOT' });
  writeFileSync(file, S1);
  assert.equal(buildLocalLiveSourceAuthority(config, manifest).setJson, built.setJson, 'the builder is stateless; session stickiness is the server contract');
  const forged = JSON.parse(JSON.stringify(manifest));
  forged.repositories.find(item => item.repositoryId === 'bank-web').files.find(item => item.relativePath === 'Web/wwwroot/js/app.js').contentSha256 = sha256(S0);
  assert.throws(() => buildLocalLiveSourceAuthority(config, forged), { code: 'SOURCE_CHANGED_AFTER_SNAPSHOT' });
  assert.throws(() => buildLiveSourceAuthoritySet({ ...manifest, authorityKind: 'HEAD_COMMIT' }, () => S1), { code: 'PILOT_FORGED_AUTHORITY' });
  const escaping = JSON.parse(JSON.stringify(manifest));
  escaping.repositories[1].files.push({ relativePath: '../outside.js', gitStatus: 'UNTRACKED', contentSha256: sha256(S1), size: S1.length, headBlobSha: null });
  assert.throws(() => buildLocalLiveSourceAuthority(config, escaping), { code: 'SOURCE_OUTSIDE_REPOSITORY_AUTHORITY' });
  const outside = join(temp, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'evil.js'), S1);
  symlinkSync(outside, join(bank.root, 'Web/wwwroot/linked'), process.platform === 'win32' ? 'junction' : 'dir');
  const junction = JSON.parse(JSON.stringify(manifest));
  junction.repositories[1].files.push({ relativePath: 'Web/wwwroot/linked/evil.js', gitStatus: 'UNTRACKED', contentSha256: sha256(S1), size: S1.length, headBlobSha: null });
  assert.throws(() => buildLocalLiveSourceAuthority(config, junction), { code: 'SOURCE_OUTSIDE_REPOSITORY_AUTHORITY' });
  rmSync(join(bank.root, 'Web/wwwroot/linked'));
  const unknown = JSON.parse(JSON.stringify(manifest));
  unknown.repositories[0].repositoryId = 'bank-other';
  assert.throws(() => buildLocalLiveSourceAuthority(config, unknown), { code: 'PILOT_FORGED_AUTHORITY' });
});

test('A8 set: bounds are explicit (whole set, never truncated)', () => {
  const files = Array.from({ length: LIVE_SOURCE_LIMITS.files + 1 }, (_, index) => ({ relativePath: `Web/wwwroot/js/f${index}.js`,
    gitStatus: 'UNTRACKED', contentSha256: sha256(text('1')), size: 1, headBlobSha: null }));
  const limited = buildLiveSourceAuthoritySet({ authorityKind: 'LOCAL_WORKTREE_SNAPSHOT', snapshotSha256: sha256('x'),
    repositories: [{ repositoryId: 'bank-web', files }] }, () => text('1'));
  assert.equal(limited.state, 'LIMIT');
  assert.equal(limited.set, null);
  const big = Buffer.alloc(LIVE_SOURCE_LIMITS.fileBytes + 1, 0x20);
  const large = buildLiveSourceAuthoritySet({ authorityKind: 'LOCAL_WORKTREE_SNAPSHOT', snapshotSha256: sha256('x'),
    repositories: [{ repositoryId: 'bank-web', files: [{ relativePath: 'Web/wwwroot/js/big.js', gitStatus: 'UNTRACKED', contentSha256: sha256(big), size: big.length, headBlobSha: null }] }] }, () => big);
  assert.deepEqual(large.set.files[0].flags, ['FILE_TOO_LARGE']);
});

test('A8 set: the customer repository is read-only', () => {
  assert.equal(bank.git('status', '--porcelain=v1', '--untracked-files=all'), statusBefore);
  assert.equal(bank.git('rev-parse', 'HEAD'), config.repositories.find(item => item.repoId === 'bank-web').expectedCommit);
});
