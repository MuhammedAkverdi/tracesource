import test from 'node:test';
import assert from 'node:assert/strict';
import { createIdeDecoder } from '../packages/cli/src/trace-ide-framing.js';
import { frame } from './w2-k2-client.mjs';

for(const header of ['Content-Length: 0','Content-Length: -2','Content-Length: 9007199254740992',
  'Content-Length: 1\r\nContent-Length: 2','Broken header'])test('decoder resynchronizes: '+header,()=>{
  const messages=[],errors=[],decoder=createIdeDecoder({message:b=>messages.push(b.toString()),reject:e=>errors.push(e)});
  decoder.push(Buffer.concat([Buffer.from(header+'\r\n\r\n'),frame({safe:true})]));decoder.end();
  assert.deepEqual(errors,['TRACE_IDE_FRAME_INVALID']);assert.deepEqual(messages,['{"safe":true}']);
});
for(const type of ['text/plain','application/vscode-jsonrpc; charset=utf-16'])test('unsupported encoding discards exactly one body: '+type,()=>{
  const messages=[],errors=[],decoder=createIdeDecoder({message:b=>messages.push(b.toString()),reject:e=>errors.push(e)});
  decoder.push(Buffer.concat([Buffer.from('Content-Length: 2\r\nContent-Type: '+type+'\r\n\r\n{}'),frame({safe:true})]));
  assert.deepEqual(errors,['TRACE_IDE_FRAME_INVALID']);assert.deepEqual(messages,['{"safe":true}']);
});
for(const input of ['Content-Length: 10\r\n\r\n{}','Content-Length:'])test('truncated input rejects at EOF: '+input.length,()=>{
  const errors=[],decoder=createIdeDecoder({message:()=>assert.fail('no complete body'),reject:e=>errors.push(e)});
  decoder.push(Buffer.from(input));decoder.end();assert.deepEqual(errors,['TRACE_IDE_FRAME_INVALID']);
});
test('recovery marker may cross header bound and chunks',()=>{
  const errors=[],messages=[],decoder=createIdeDecoder({message:b=>messages.push(b.toString()),reject:e=>errors.push(e)});
  const bytes=Buffer.concat([Buffer.alloc(8187,88),frame({safe:true})]);
  for(let i=0;i<bytes.length;i+=7)decoder.push(bytes.subarray(i,i+7));decoder.end();
  assert.deepEqual(errors,['TRACE_IDE_FRAME_INVALID']);assert.deepEqual(messages,['{"safe":true}']);
});
