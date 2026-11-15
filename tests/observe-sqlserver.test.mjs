import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseSqlServerStatements,
  parseSqlServerTables,
  isSqlServerDbSystem
} from '../packages/cli/src/trace-map/observe-sqlserver.js';
import { parseSqlTables } from '../packages/cli/src/trace-map/observe-chain.js';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const fixture = JSON.parse(readFileSync(join(ROOT, 'tests/fixtures/sqlserver-statements/statements.json'), 'utf8'));

const sortEntries = (entries) => [...entries]
  .map(e => ({ table: e.table ?? null, operation: e.operation, ...(e.procedure ? { procedure: e.procedure } : {}) }))
  .sort((a, b) => `${a.table}|${a.operation}|${a.procedure ?? ''}`.localeCompare(`${b.table}|${b.operation}|${b.procedure ?? ''}`));

const normalizeStatement = (st) => ({ status: st.status ?? 'OK', entries: sortEntries(st.entries ?? []) });

test('SQLSRV-0: fikstur seti >= 40 ifade, kaynakli ve benzersiz kimlikli', () => {
  assert.ok(fixture.cases.length >= 40, `fikstur sayisi ${fixture.cases.length}`);
  assert.ok(fixture.sources.ef && fixture.sources.ado);
  assert.equal(new Set(fixture.cases.map(c => c.id)).size, fixture.cases.length);
  for (const c of fixture.cases) assert.ok(fixture.sources[c.origin], `${c.id} kaynaksiz`);
});

for (const c of fixture.cases) {
  test(`SQLSRV fikstur ${c.id}`, () => {
    const actual = parseSqlServerStatements(c.sql);
    assert.deepEqual(actual.map(normalizeStatement), c.expected.map(normalizeStatement), `${c.id}: ${JSON.stringify(actual)}`);
    c.expected.forEach((exp, idx) => {
      if (exp.warning) assert.equal(actual[idx].warning, exp.warning, `${c.id} uyari`);
    });
  });
}

test('SQLSRV-N1: tablo uydurma 0 — TVF/CTE/#tmp/@tbl/degisken/sistem katalogu hicbir kayitta tablo olmaz', () => {
  const forbidden = ['OPENJSON', 'STRING_SPLIT', 'recent', 'Tree', 'x', 'tmp', 'recent', 'ids', 'ufn_OpenOrders', 'GetCustomerTotals', 'tables', 'Secrets', 'Evil', 'value', 'i', 'j', 's', 'f'];
  for (const c of fixture.cases) {
    for (const st of parseSqlServerStatements(c.sql)) {
      for (const e of st.entries) {
        if (!e.table) continue;
        const bare = e.table.split('.').at(-1);
        assert.ok(!forbidden.includes(bare), `${c.id}: uydurma tablo ${e.table}`);
        assert.ok(!/[@#\[\]]/.test(e.table), `${c.id}: kanonik degil ${e.table}`);
      }
    }
  }
});

test('SQLSRV-N2: belirsiz ifade yazma sayilmaz ve uyari tasir', () => {
  for (const sql of ['EXEC sp_executesql @sql', 'EXEC (@x)', "SELECT Id FROM dbo.A WHERE n = 'abc", '', '   ', 'DBCC CHECKDB', 'UPDATE', 'WAITFOR DELAY 00']) {
    const out = parseSqlServerStatements(sql);
    for (const st of out) {
      if (st.status === 'AMBIGUOUS') {
        assert.deepEqual(st.entries, [], sql);
        assert.match(st.warning, /belirsiz/, sql);
      }
    }
    assert.ok(out.some(st => st.status === 'AMBIGUOUS'), `belirsiz bekleniyordu: ${JSON.stringify(sql)}`);
    const summary = parseSqlServerTables(sql);
    assert.equal(summary.tables.length, 0, sql);
    assert.ok(!summary.operations.some(op => ['INSERT', 'UPDATE', 'DELETE', 'MERGE'].includes(op)), sql);
  }
});

test('SQLSRV-N3: SP cagrisinda tablo uydurulmaz, EXEC yazma sayilir ve uyari verir', () => {
  const summary = parseSqlServerTables('EXEC dbo.usp_X @a = 1');
  assert.deepEqual(summary.tables, []);
  assert.deepEqual(summary.procedures, ['dbo.usp_X']);
  assert.deepEqual(summary.operations, ['EXEC']);
  assert.equal(summary.status, 'UNRESOLVED');
  assert.equal(summary.reason, 'OBSERVED_SQL_STORED_PROCEDURE');
  assert.equal(summary.warning, 'SP: icerik bilinmiyor');
});

test('SQLSRV-N4: OUTPUT INSERTED yazma tablosunu degistirmez; MERGE hedefi yazma, USING kaynagi okuma', () => {
  const upd = parseSqlServerTables('UPDATE [dbo].[A] SET [x] = 1 OUTPUT INSERTED.[x] WHERE [id] = @i');
  assert.deepEqual(upd.perTable, [{ table: 'A', qualified: 'dbo.A', operations: ['UPDATE'] }]);
  const merge = parseSqlServerTables('MERGE [dbo].[T] AS t USING [dbo].[S] AS s ON t.k = s.k WHEN MATCHED THEN UPDATE SET t.v = s.v;');
  assert.deepEqual(merge.perTable.map(p => [p.qualified, p.operations]), [['dbo.T', ['MERGE']], ['dbo.S', ['SELECT']]]);
});

test('SQLSRV-N5: OUTPUT ... INTO @tablo / #gecici tablo degildir; OUTPUT INTO gercek tablo yazmadir', () => {
  const a = parseSqlServerTables('DELETE FROM dbo.Q OUTPUT DELETED.Id INTO @gone WHERE Id = @i');
  assert.deepEqual(a.perTable.map(p => p.qualified), ['dbo.Q']);
  const b = parseSqlServerTables('DELETE FROM dbo.Q OUTPUT DELETED.Id INTO dbo.QArchive WHERE Id = @i');
  assert.deepEqual(b.perTable.map(p => [p.qualified, p.operations]).sort(), [['dbo.Q', ['DELETE']], ['dbo.QArchive', ['INSERT']]]);
});

test('SQLSRV-N6: yalniz mssql dbSystem SQL Server lehcesini secer; SQLite yolu degismez', () => {
  assert.ok(isSqlServerDbSystem('mssql'));
  assert.ok(isSqlServerDbSystem('microsoft.sql_server'));
  assert.ok(!isSqlServerDbSystem('sqlite'));
  assert.ok(!isSqlServerDbSystem(null));
  const sqlite = parseSqlTables('INSERT INTO "Orders" ("Total") VALUES (@p0) RETURNING "Id"');
  assert.equal(sqlite.status, 'RESOLVED');
  assert.deepEqual(sqlite.tables, ['Orders']);
  // SQL Server metni varsayilan (SQLite) yolda eski davranisini korur: EXEC fail-closed
  assert.equal(parseSqlTables('EXEC dbo.usp_X').status, 'UNRESOLVED');
});

test('SQLSRV-I1: parseSqlTables(mssql) toplu komutta tablo basina islem birlestirir', () => {
  const sql = 'SET NOCOUNT ON;\nINSERT INTO [dbo].[Orders] ([Total]) OUTPUT INSERTED.[OrderId] VALUES (@p0);\nSELECT [OrderId] FROM [dbo].[Orders] WHERE @@ROWCOUNT = 1;';
  const parsed = parseSqlTables(sql, { dbSystem: 'mssql' });
  assert.equal(parsed.status, 'RESOLVED');
  assert.deepEqual(parsed.tables, ['Orders']);
  assert.deepEqual(parsed.perTable, [{ table: 'Orders', qualified: 'dbo.Orders', operations: ['INSERT', 'SELECT'] }]);
});
