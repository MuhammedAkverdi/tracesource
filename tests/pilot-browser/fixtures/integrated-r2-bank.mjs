// Integrated V12.7 R2 disposable customer-style bank. TRACE runs only after this fixture is
// committed to its own throwaway Git repository; neither analysis nor the browser driver writes it.
//
// GROUND TRUTH is carried by construction, never by TRACE output:
//   - every `// @R2:<name>` marker is the exact source line of one fetch callsite;
//   - `ACTIONS` declares, per Razor element, which route/chain it must reach (or must not).
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const PRIVATE_VALUES = [
  'ACC-PRIVATE-123456',
  'TRACE_SOURCE_PRIVATE_SENTINEL_123456',
  'integrated-token-FAKE-abcdef',
  'bank-core.internal.example',
  'CUST-9988776655'
];

// ------------------------------------------------------------------ backend families
function command(sql) {
  return `        DbCommand command = new Bank.Infrastructure.DisposableCommand();
        command.CommandText = ${sql};
        return (int)command.ExecuteScalar()!;`;
}
// One exact Controller -> Service -> Repository -> (ADO.NET) family.
function family({ ns = 'Bank', name, route, verb = 'HttpGet', sql, repoBody, repoExtra = '', usings = '' }) {
  const files = {};
  const d = ns === 'Bank' ? '' : 'Legacy/';
  files[`Web/${d}Controllers/${name}Controller.cs`] = `using Microsoft.AspNetCore.Mvc;
namespace ${ns === 'Bank' ? 'Bank.Controllers' : ns + '.Controllers'};
[ApiController]
[Route("${route}")]
public sealed class ${name}Controller : ControllerBase
{
    private readonly ${ns === 'Bank' ? 'Bank' : ns}.Services.${name}Service service;
    public ${name}Controller(${ns === 'Bank' ? 'Bank' : ns}.Services.${name}Service service) { this.service = service; }
    [${verb}]
    public IActionResult Run() => Ok(service.Load());
}
`;
  files[`Web/${d}Services/${name}Service.cs`] = `namespace ${ns === 'Bank' ? 'Bank.Services' : ns + '.Services'};
public sealed class ${name}Service
{
    private readonly ${ns === 'Bank' ? 'Bank' : ns}.DataAccess.${name}Repository repository;
    public ${name}Service(${ns === 'Bank' ? 'Bank' : ns}.DataAccess.${name}Repository repository) { this.repository = repository; }
    public int Load() => repository.Read();
}
`;
  files[`Web/${d}DataAccess/${name}Repository.cs`] = `using System.Data.Common;
${usings}namespace ${ns === 'Bank' ? 'Bank.DataAccess' : ns + '.DataAccess'};
public sealed class ${name}Repository
{
${repoExtra}    public int Read()
    {
${repoBody ?? command(sql)}
    }
}
`;
  return files;
}

const backend = {
  ...family({ name: 'History', route: 'api/accounts/history', sql: '"SELECT Id FROM ledger.AccountTransactions"' }),
  ...family({ name: 'HistorySearch', route: 'api/accounts/history/search', verb: 'HttpPost', sql: '"SELECT Id FROM ledger.SearchIndex"' }),
  ...family({ name: 'Balance', route: 'api/accounts/balance', sql: '"SELECT Id FROM ledger.Balances"' }),
  ...family({ name: 'Overview', route: 'api/accounts/overview', sql: '"SELECT Id FROM ledger.Overview"' }),
  ...family({ name: 'Twin', route: 'api/accounts/twin', sql: '"SELECT Id FROM ledger.TwinRows"' }),
  // Lookalikes: similar names, exact different routes and tables. Nothing may attach by similarity.
  ...family({ name: 'HistoryArchive', route: 'api/accounts/history-archive', sql: '"SELECT Id FROM ledger.AccountTransactionsArchive"' }),
  ...family({ ns: 'Bank.Legacy', name: 'History', route: 'api/legacy/history', sql: '"SELECT Id FROM legacy.Transactions"' }),
  // Static stops after a sound HTTP consumer.
  ...family({ name: 'Limits', route: 'api/accounts/limits' }) // controller without downstream proof (replaced below)
};
// limits: controller that never calls a service (DOWNSTREAM_SOURCE_LINK_UNVERIFIED)
delete backend['Web/Services/LimitsService.cs'];
delete backend['Web/DataAccess/LimitsRepository.cs'];
backend['Web/Controllers/LimitsController.cs'] = `using Microsoft.AspNetCore.Mvc;
namespace Bank.Controllers;
[ApiController]
[Route("api/accounts/limits")]
public sealed class LimitsController : ControllerBase
{
    [HttpGet]
    public IActionResult Limits() => Ok(0);
}
`;
Object.assign(backend,
  // dynamic SQL after Controller -> Service -> Repository
  family({ name: 'Audit', route: 'api/accounts/audit', repoExtra: '    private readonly string table = "ledger.AuditEntries";\n',
    repoBody: `        DbCommand command = new Bank.Infrastructure.DisposableCommand();
        command.CommandText = "SELECT Id FROM " + table;
        return (int)command.ExecuteScalar()!;` }),
  // repository merely instantiates an entity: no Repository -> Entity proof exists
  family({ name: 'EntityProbe', route: 'api/accounts/entity-probe', usings: '',
    repoBody: `        var entity = new Bank.Entities.AccountTransaction();
        return (int)entity.Id;` }),
  // two possible tables: no single deterministic persistence target
  family({ name: 'Ambiguous', route: 'api/accounts/ambiguous', usings: 'using System;\n', repoExtra: '    private static bool Flag() => Environment.TickCount % 2 == 0;\n',
    repoBody: `        DbCommand command = new Bank.Infrastructure.DisposableCommand();
        command.CommandText = Flag() ? "SELECT Id FROM ledger.AlphaRows" : "SELECT Id FROM ledger.BetaRows";
        return (int)command.ExecuteScalar()!;` }),
  // fake command shape: an application class with a CommandText property is not ADO.NET
  family({ name: 'Fake', route: 'api/accounts/fake',
    repoBody: `        var command = new Bank.Infrastructure.FakeCommand();
        command.CommandText = "SELECT Id FROM ledger.FakeRows";
        return command.Run();` }));
// the statement route has NO controller at all (HTTP_CONTROLLER_LINK_UNVERIFIED); help likewise.

const infrastructure = {
  'Web/Entities/AccountTransaction.cs': `using System.ComponentModel.DataAnnotations.Schema;
namespace Bank.Entities;
[Table("AccountTransactions", Schema = "ledger")]
public sealed class AccountTransaction { public long Id { get; set; } }
`,
  'Web/Models/AccountModel.cs': `namespace Bank.Models;
public sealed class AccountModel
{
    public string State { get; init; } = "blocked";
    public string AccountId { get; init; } = "TR330006100519786457841326";
}
`,
  'Web/Infrastructure/DisposableCommand.cs': `using System;
using System.Data;
using System.Data.Common;
namespace Bank.Infrastructure;
// An ordinary application-owned ADO.NET provider; no network or database credential.
public sealed class DisposableCommand : DbCommand
{
    public override string CommandText { get; set; } = "";
    public override int CommandTimeout { get; set; }
    public override CommandType CommandType { get; set; }
    public override bool DesignTimeVisible { get; set; }
    public override UpdateRowSource UpdatedRowSource { get; set; }
    protected override DbConnection? DbConnection { get; set; }
    protected override DbTransaction? DbTransaction { get; set; }
    protected override DbParameterCollection DbParameterCollection => throw new NotSupportedException();
    public override void Cancel() { }
    public override int ExecuteNonQuery() => 0;
    public override object ExecuteScalar() => 0;
    public override void Prepare() { }
    protected override DbParameter CreateDbParameter() => throw new NotSupportedException();
    protected override DbDataReader ExecuteDbDataReader(CommandBehavior behavior) => throw new NotSupportedException();
}
`,
  'Web/Infrastructure/FakeCommand.cs': `namespace Bank.Infrastructure;
// Looks like a command but is not System.Data.Common: it proves no persistence target.
public sealed class FakeCommand
{
    public string CommandText { get; set; } = "";
    public int Run() => CommandText.Length;
}
`
};

const services = ['History', 'HistorySearch', 'Balance', 'Overview', 'Twin', 'HistoryArchive', 'Audit', 'EntityProbe', 'Ambiguous', 'Fake'];
const registrations = services.flatMap(name => [
  `builder.Services.AddScoped<Bank.Services.${name}Service>();`,
  `builder.Services.AddScoped<Bank.DataAccess.${name}Repository>();`
]).concat(['builder.Services.AddScoped<Bank.Legacy.Services.HistoryService>();',
  'builder.Services.AddScoped<Bank.Legacy.DataAccess.HistoryRepository>();']);

const base = {
  '.gitignore': 'bin/\nobj/\n',
  'Web/Bank.Web.csproj': `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup><TargetFramework>net9.0</TargetFramework><Nullable>enable</Nullable><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>
</Project>
`,
  'Web/Program.cs': `using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
public static class Program
{
public static void Main(string[] args)
{
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
${registrations.join('\n')}
var app = builder.Build();
app.UseStaticFiles();
app.MapControllers();
app.MapControllerRoute("default", "{controller=Home}/{action=Index}");
app.Run();
}
}
`,
  'Web/Controllers/HomeController.cs': `using Microsoft.AspNetCore.Mvc;
namespace Bank.Controllers;
public sealed class HomeController : Controller
{
    public IActionResult Index() => View(new Bank.Models.AccountModel());
}
`
};

// ------------------------------------------------------------------ page
// ACTIONS: ground truth per element. `route` is the static route its OWN fetch/callsite reaches.
//   chain: 'TABLE' | 'STOP:<reason>' | null (no static backend graph expected / not attachable)
// Elements whose current-interaction binding is expected are tagged `bind: true`.
export const ACTIONS = {
  historyAction: { route: '/api/accounts/history', chain: 'TABLE', marker: 'history' },
  searchAction: { route: '/api/accounts/history/search', method: 'POST', chain: 'TABLE', marker: 'search' },
  attrAction: { route: '/api/accounts/balance', chain: 'TABLE', marker: 'balance' },
  overviewAction: { route: '/api/accounts/overview', chain: 'TABLE', marker: 'overview' },
  archiveAction: { route: '/api/accounts/history-archive', chain: 'TABLE', marker: 'archive' },
  legacyAction: { route: '/api/legacy/history', chain: 'TABLE', marker: 'legacy' },
  siteB: { route: '/api/accounts/history', chain: 'TABLE', marker: 'siteB' },
  statementAction: { route: '/api/accounts/statement', chain: 'STOP:HTTP_CONTROLLER_LINK_UNVERIFIED', marker: 'statement' },
  limitsAction: { route: '/api/accounts/limits', chain: 'STOP:DOWNSTREAM_SOURCE_LINK_UNVERIFIED', marker: 'limits' },
  auditAction: { route: '/api/accounts/audit', chain: 'STOP:DYNAMIC_SQL_UNVERIFIED', marker: 'audit' },
  entityProbeAction: { route: '/api/accounts/entity-probe', chain: 'STOP', marker: 'entityProbe' },
  ambiguousAction: { route: '/api/accounts/ambiguous', chain: 'STOP', marker: 'ambiguous' },
  fakeAction: { route: '/api/accounts/fake', chain: 'STOP', marker: 'fake' },
  helpAction: { route: '/api/help', chain: 'STOP:HTTP_CONTROLLER_LINK_UNVERIFIED', marker: 'help' },
  mixedAction: { route: '/api/accounts/balance', chain: 'TABLE', marker: 'mixed' },
  mismatchAction: { route: '/api/accounts/overview', chain: 'TABLE', marker: 'mismatch' }
};

const view = `@model Bank.Models.AccountModel
@{ Layout = null; }
<!doctype html>
<html lang="tr"><head><meta charset="utf-8"><title>Hesap Detayı</title></head>
<body>
<h1>Hesap Detayı</h1>
<a id="historyAction" class="history-action" href="#">İşlem Geçmişini <strong>Göster</strong></a>
<button id="localPlain" type="button">Yerel görünüm (arka uç yok)</button>
<button id="localAction" type="button">Yerel görünümü aç</button>
<output id="localResult"></output>
<button id="searchAction" type="button" data-account-id="@Model.AccountId">Geçmişte ara</button>
<button id="searchBodyAction" type="button">Gövdeli ara</button>
<button id="attrAction" type="button" class="attr-action" data-account-id="@Model.AccountId">Bakiye</button>
<button id="mixedAction" type="button" class="mixed-action @Model.State">Karışık sınıf</button>
<button id="overviewAction" type="button"><span>Genel <b>Bakış</b></span></button>
<a id="statementAction" href="#">Hesap Ekstresi</a>
<a id="limitsAction" href="#">Limitler</a>
<a id="auditAction" href="#">Denetim</a>
<a id="entityProbeAction" href="#">Varlık sondası</a>
<a id="ambiguousAction" href="#">Belirsiz tablo</a>
<a id="fakeAction" href="#">Sahte komut</a>
<a id="archiveAction" href="#">Geçmiş arşivi</a>
<a id="legacyAction" href="#">Eski geçmiş</a>
<a id="helpAction" href="#">Yardım</a>
<button id="siteB" type="button">Aynı yol, başka çağrı yeri</button>
<button id="bgAction" type="button">Arka plan</button>
<button id="asyncAction" type="button">Eşzamansız</button>
<button id="dynRouteAction" type="button">Dinamik yol</button>
<button id="dynMethodAction" type="button">Dinamik yöntem</button>
<button id="multiAction" type="button">İki istek</button>
<button id="repeatAction" type="button">Tekrar</button>
<button id="a7Outer" type="button">A7 dış</button>
<button id="a7Inner" type="button">A7 iç</button>
<button class="twin" type="button">İkiz</button>
<button class="twin" type="button">İkiz</button>
<button id="mismatchAction" type="button">Dağıtım farkı</button>
<button id="controlAction" type="button">Kontrol düzlemi</button>
<button id="boundsAction" type="button">Sınır</button>
<div id="dynHost"></div>
<iframe id="frameA" src="/frame.html" title="frame" width="320" height="60"></iframe>
<input id="privateAccount" value="ACC-PRIVATE-123456">
<input id="privateCustomer" value="CUST-9988776655">
<script src="/js/history.js"></script>
<script src="/js/mismatch.js"></script>
<script src="/js/dyn.js"></script>
<script src="/js/drift.js"></script>
</body></html>
`;

const historyJs = `// TRACE_SOURCE_PRIVATE_SENTINEL_123456
// integrated-token-FAKE-abcdef bank-core.internal.example CUST-9988776655
document.getElementById('historyAction').addEventListener('click', loadHistory);
document.getElementById('localPlain').addEventListener('click', localPlain);
document.getElementById('localAction').addEventListener('click', localOnly);
document.getElementById('searchAction').addEventListener('click', loadSearch);
document.getElementById('searchBodyAction').addEventListener('click', loadSearchBody);
document.getElementById('attrAction').addEventListener('click', loadBalance);
document.getElementById('mixedAction').addEventListener('click', loadMixed);
document.getElementById('overviewAction').addEventListener('click', loadOverview);
document.getElementById('statementAction').addEventListener('click', loadStatement);
document.getElementById('limitsAction').addEventListener('click', loadLimits);
document.getElementById('auditAction').addEventListener('click', loadAudit);
document.getElementById('entityProbeAction').addEventListener('click', loadEntityProbe);
document.getElementById('ambiguousAction').addEventListener('click', loadAmbiguous);
document.getElementById('fakeAction').addEventListener('click', loadFake);
document.getElementById('archiveAction').addEventListener('click', loadArchive);
document.getElementById('legacyAction').addEventListener('click', loadLegacy);
document.getElementById('helpAction').addEventListener('click', loadHelp);
document.getElementById('siteB').addEventListener('click', loadHistoryB);
document.getElementById('bgAction').addEventListener('click', loadHistory);
document.getElementById('asyncAction').addEventListener('click', loadAsync);
document.getElementById('dynRouteAction').addEventListener('click', loadDynamicRoute);
document.getElementById('dynMethodAction').addEventListener('click', loadDynamicMethod);
document.getElementById('multiAction').addEventListener('click', loadMulti);
document.getElementById('repeatAction').addEventListener('click', loadRepeat);
document.getElementById('a7Outer').addEventListener('click', a7Outer);
document.getElementById('a7Inner').addEventListener('click', a7Inner);
for (const twin of document.querySelectorAll('.twin')) twin.addEventListener('click', loadTwin);
document.getElementById('controlAction').addEventListener('click', loadControl);
document.getElementById('boundsAction').addEventListener('click', loadBounds);
function loadHistory(event) {
    event.preventDefault();
    fetch('/api/accounts/history', { method: 'GET' }); // @R2:history
}
function localPlain() {
    document.getElementById('localResult').textContent = 'Yerel görünüm (arka uç yok)';
}
function localOnly() {
    document.getElementById('localResult').textContent = 'Yerel görünüm açıldı';
}
function loadSearch() {
    fetch('/api/accounts/history/search', { method: 'POST' }); // @R2:search
}
function loadSearchBody() {
    const body = JSON.stringify({ account: document.getElementById('privateAccount').value, customer: document.getElementById('privateCustomer').value });
    fetch('/api/accounts/history/search', { method: 'POST', body: body, headers: { Authorization: 'Bearer integrated-token-FAKE-abcdef' } }); // @R2:searchBody
}
function loadBalance() {
    fetch('/api/accounts/balance', { method: 'GET' }); // @R2:balance
}
function loadMixed() {
    fetch('/api/accounts/balance', { method: 'GET' }); // @R2:mixed
}
function loadOverview() {
    fetch('/api/accounts/overview', { method: 'GET' }); // @R2:overview
}
function loadStatement(event) {
    event.preventDefault();
    fetch('/api/accounts/statement', { method: 'GET' }); // @R2:statement
}
function loadLimits(event) {
    event.preventDefault();
    fetch('/api/accounts/limits', { method: 'GET' }); // @R2:limits
}
function loadAudit(event) {
    event.preventDefault();
    fetch('/api/accounts/audit', { method: 'GET' }); // @R2:audit
}
function loadEntityProbe(event) {
    event.preventDefault();
    fetch('/api/accounts/entity-probe', { method: 'GET' }); // @R2:entityProbe
}
function loadAmbiguous(event) {
    event.preventDefault();
    fetch('/api/accounts/ambiguous', { method: 'GET' }); // @R2:ambiguous
}
function loadFake(event) {
    event.preventDefault();
    fetch('/api/accounts/fake', { method: 'GET' }); // @R2:fake
}
function loadArchive(event) {
    event.preventDefault();
    fetch('/api/accounts/history-archive', { method: 'GET' }); // @R2:archive
}
function loadLegacy(event) {
    event.preventDefault();
    fetch('/api/legacy/history', { method: 'GET' }); // @R2:legacy
}
function loadHelp(event) {
    event.preventDefault();
    fetch('/api/help', { method: 'GET' }); // @R2:help
}
function loadHistoryB() {
    fetch('/api/accounts/history', { method: 'GET' }); // @R2:siteB
}
function loadAsync() {
    setTimeout(function () { fetch('/api/accounts/history', { method: 'GET' }); }, 0); // @R2:async
}
function loadDynamicRoute() {
    const route = '/api/accounts/history';
    fetch(route, { method: 'GET' }); // @R2:dynRoute
}
function loadDynamicMethod() {
    const method = 'GET';
    fetch('/api/accounts/history', { method }); // @R2:dynMethod
}
function loadMulti() {
    fetch('/api/accounts/balance', { method: 'GET' }); // @R2:multiA
    fetch('/api/accounts/overview', { method: 'GET' }); // @R2:multiB
}
function loadRepeat() {
    for (let i = 0; i < 2; i++) fetch('/api/accounts/history', { method: 'GET' }); // @R2:repeat
}
function a7Shared() {
    fetch('/api/accounts/overview', { method: 'GET' }); // @R2:a7Shared
}
function a7Outer() {
    a7Shared();
    document.getElementById('a7Inner').click();
}
function a7Inner() {
    a7Shared();
}
function loadTwin() {
    fetch('/api/accounts/twin', { method: 'GET' }); // @R2:twin
}
function loadControl() {
    fetch('http://127.0.0.1:8082/__trace/ready', { method: 'GET', mode: 'no-cors' }); // @R2:control
}
function loadBounds() {
    for (let i = 0; i < 1100; i++) fetch('/api/accounts/history', { method: 'GET' }); // @R2:bounds
}
// Background traffic hooks used by the harness; never part of a click listener stack.
window.r2Background = function () { fetch('/api/accounts/history', { method: 'GET' }); }; // @R2:background
window.r2StartPolling = function () {
    window.r2Polls = [setInterval(function () { loadHistory({ preventDefault: function () {} }); }, 5), setInterval(window.r2Background, 5)];
};
window.r2StopPolling = function () { (window.r2Polls || []).forEach(clearInterval); window.r2Polls = []; };
`;

// Deployed bytes of this file are changed (same length, same positions) AFTER the snapshot to
// model "browser runs S'": a comment-only difference that keeps every callsite position.
export const MISMATCH_MARK_SOURCE = 'BUILD-S';
export const MISMATCH_MARK_DEPLOYED = 'BUILD-X';
const mismatchJs = `// ${MISMATCH_MARK_SOURCE}
document.getElementById('mismatchAction').addEventListener('click', loadMismatch);
function loadMismatch() {
    fetch('/api/accounts/overview', { method: 'GET' }); // @R2:mismatch
}
`;

const dynJs = `// Dynamic attribute / DOM operations of the integrated bank.
// Supported A4 shape: the Razor data-account-id attribute is never written by script.
const attribute = document.getElementById('attrAction');
attribute.className = 'attr-action runtime-mark';
attribute.setAttribute('data-ui-state', 'ready');
const host = document.getElementById('dynHost');
// Supported A5 operations (literal tag, local receiver). The handler reaches the SAME exact
// fetch callsite as the Razor history action; a click must still be judged by that A6 operation.
const created = document.createElement('button');
created.id = 'dynHistory';
created.textContent = 'Dinamik geçmiş';
host.appendChild(created);
created.addEventListener('click', function (event) { loadHistory(event); });
// Coverage-gap shape: a created element with its OWN fetch callsite has no static UI graph.
const own = document.createElement('button');
own.id = 'dynOwn';
own.textContent = 'Dinamik kendi çağrı';
host.appendChild(own);
own.addEventListener('click', function () { fetch('/api/accounts/history', { method: 'GET' }); }); // @R2:dynOwn
// Unsupported A5 operation: computed tag. Its handler also reaches the exact history callsite.
const tag = window.location.pathname === '/' ? 'button' : 'span';
const computed = document.createElement(tag);
computed.id = 'dynTag';
computed.textContent = 'Hesaplanmış etiket';
host.appendChild(computed);
computed.addEventListener('click', function (event) { loadHistory(event); });
`;

const driftJs = `// Drift probe: the harness changes this file on disk AFTER the snapshot, then restores it.
window.r2Drift = 'snapshot';
`;

const frameHtml = `<!doctype html>
<html lang="tr"><head><meta charset="utf-8"><title>Frame</title></head>
<body>
<button id="frameHistory" type="button">Çerçeve geçmişi</button>
<script src="/js/frame.js"></script>
</body></html>
`;
const frameJs = `document.getElementById('frameHistory').addEventListener('click', loadFrameHistory);
function loadFrameHistory() {
    fetch('/api/accounts/history', { method: 'GET' }); // @R2:frame
}
`;

export function createIntegratedR2Bank(root) {
  const files = {
    ...base, ...backend, ...infrastructure,
    'Web/Views/Home/Index.cshtml': view,
    'Web/wwwroot/js/history.js': historyJs,
    'Web/wwwroot/js/mismatch.js': mismatchJs,
    'Web/wwwroot/js/dyn.js': dynJs,
    'Web/wwwroot/js/drift.js': driftJs,
    'Web/wwwroot/frame.html': frameHtml,
    'Web/wwwroot/js/frame.js': frameJs
  };
  for (const [file, source] of Object.entries(files)) {
    const path = join(root, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, source, 'utf8');
  }
  const git = (...args) => execFileSync('git', ['-C', root, ...args], {
    encoding: 'utf8', windowsHide: true, stdio: 'pipe', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }
  }).trim();
  git('init', '-q');
  git('config', 'core.autocrlf', 'false');
  git('config', 'user.name', 'TRACE Synthetic');
  git('config', 'user.email', 'trace@example.invalid');
  git('add', '.');
  git('commit', '-q', '-m', 'disposable integrated r2 bank');
  return { root, head: git('rev-parse', 'HEAD'), project: join(root, 'Web/Bank.Web.csproj'), git, files };
}

// Exact 1-based line of a `// @R2:<marker>` fetch statement in a file of the fixture (ground truth).
export function markerLine(source, marker) {
  const lines = source.replace(/\r\n?/gu, '\n').split('\n');
  const hits = lines.map((text, index) => [text, index + 1]).filter(([text]) => text.endsWith('// @R2:' + marker));
  if (hits.length !== 1) throw new Error('R2_MARKER_NOT_UNIQUE ' + marker);
  return hits[0][1];
}
