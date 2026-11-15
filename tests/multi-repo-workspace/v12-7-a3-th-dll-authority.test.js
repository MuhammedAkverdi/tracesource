import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {execFileSync} from 'node:child_process';
import {createLocalWorktreeSnapshot,assertLocalWorktreeSnapshot,discoverLocalFiles} from '../../packages/multi-repo-workspace/src/local-worktree-snapshot.js';
import {sha256} from '../../packages/multi-repo-workspace/src/canonical.js';
test('A3T DLL snapshot authority covers local bytes and rejects drift',async t=>{
  const temp=mkdtempSync(join(tmpdir(),'trace-a3th-authority-'));const repo=join(temp,'repo');mkdirSync(repo);
  const git=(...args)=>execFileSync('git',['-C',repo,...args],{encoding:'utf8',windowsHide:true,stdio:'pipe',env:{...process.env,GIT_OPTIONAL_LOCKS:'0'}}).trim();
  try {
    git('init','-q');git('config','user.name','Synthetic');git('config','user.email','synthetic@example.invalid');git('config','core.autocrlf','false');
    mkdirSync(join(repo,'lib'));mkdirSync(join(repo,'bin'));mkdirSync(join(repo,'obj'));
    writeFileSync(join(repo,'.gitignore'),'bin/\nobj/\nlib/Ignored.dll\n');
    const bytes=Buffer.from('synthetic pinned binary\0');writeFileSync(join(repo,'lib','Helper.dll'),bytes);
    writeFileSync(join(repo,'lib','Ignored.dll'),bytes);writeFileSync(join(repo,'bin','Generated.dll'),bytes);writeFileSync(join(repo,'obj','Generated.dll'),bytes);
    git('add','.');git('commit','-q','-m','synthetic');
    const config={version:1,contracts:[],repositories:[{repoId:'web',role:'frontend',root:repo,expectedCommit:git('rev-parse','HEAD'),languages:['csharp']}]};
    const snapshot=createLocalWorktreeSnapshot(config,join(temp,'snapshot.json'));
    await t.test('POS tracked DLL digest is pinned',()=>assert.equal(snapshot.repositories[0].files.find(f=>f.relativePath==='lib/Helper.dll').contentSha256,sha256(bytes)));
    await t.test('NEG generated/ignored DLLs are outside authority',()=>assert.deepEqual(discoverLocalFiles(repo).filter(f=>f.endsWith('.dll')),['lib/Helper.dll']));
    await t.test('POS unchanged DLL snapshot reproves',()=>assert.equal(assertLocalWorktreeSnapshot(config,snapshot),true));
    writeFileSync(join(repo,'lib','Helper.dll'),Buffer.from('tampered pinned binary\0'));
    await t.test('NEG replacement DLL fails before metadata',()=>assert.throws(()=>assertLocalWorktreeSnapshot(config,snapshot),e=>e.code==='SOURCE_CHANGED_AFTER_SNAPSHOT'));
  } finally {
    // Only the resolved synthetic temp subtree owned by this test is removed.
    assert.ok(temp.startsWith(join(tmpdir(),'trace-a3th-authority-')));rmSync(temp,{recursive:true,force:true,maxRetries:3});
  }
});
