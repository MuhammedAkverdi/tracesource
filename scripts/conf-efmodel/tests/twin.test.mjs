import test from 'node:test';
import assert from 'node:assert/strict';
import { buildTwinExample } from '../twin-source.mjs';

test('twin source model and repository CRUD agree with source declarations without GT', () => {
  const r = buildTwinExample();
  assert.equal(r.projects.length,4); assert.ok(r.projects.every(p => p.status === 'AVAILABLE' && p.errors === 0));
  const ctx = r.contexts.find(c => c.name === 'Bank.Api.Data.BankDbContext');
  assert.equal(ctx.baseTypes[0],'Bank.Core.Data.BaseDbContext'); assert.equal(ctx.dbSets.length,5);
  const mappings = r.mappings.filter(m => m.context === ctx.name);
  assert.deepEqual(mappings.map(m => m.table).sort(),['Accounts','Cards','Customers','Transactions','TransferTemplates'].sort());
  assert.ok(mappings.every(m => m.status === 'RESOLVED' && m.schema === null && m.schemaSource === 'PROVIDER_DEFAULT_UNRESOLVED'));
  const method = (type,name) => r.methods.find(m => m.type === 'Bank.Api.Repositories.'+type && m.method === name);
  assert.deepEqual(method('AccountRepository','GetAllAsync').effects.map(e => [e.table,e.op]),[['Accounts','READ']]);
  assert.ok(method('AccountRepository','UpdateStatusAsync').effects.some(e => e.table === 'Accounts' && e.op === 'UPDATE' && e.status === 'RESOLVED'));
  assert.deepEqual(method('TransactionRepository','AddAsync').effects.map(e => [e.table,e.op]),[['Transactions','INSERT']]);
  const transfer = method('TransferRepository','ExecuteTransferAsync');
  assert.deepEqual(transfer.effects.map(e => [e.table,e.op]).sort(),[['Accounts','READ'],['Accounts','UPDATE'],['Transactions','INSERT'],['Transactions','READ']].sort());
  assert.equal(transfer.status,'RESOLVED');
  assert.ok(transfer.effects.every(e => e.status === 'RESOLVED' && e.confidence >= .9));
  const json = JSON.stringify(r);
  assert.equal(json.includes('CONFIRMED'),false); assert.equal(json.includes('IdentityNumber'),false); assert.equal(json.includes('FullName'),false);
  assert.equal(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/.test(json),false);
});
