// Disposable customer-style source. TRACE runs only after this fixture is frozen.
// No customer source is written by the analyzer or browser driver.
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const PRIVATE_VALUES = ['ACC-PRIVATE-123456', 'TRACE_SOURCE_PRIVATE_SENTINEL_123456', 'integrated-token-FAKE-abcdef'];
const files = {
  '.gitignore': 'bin/\nobj/\n',
  'Web/Bank.Web.csproj': `<Project Sdk="Microsoft.NET.Sdk.Web">
  <PropertyGroup><TargetFramework>net9.0</TargetFramework><Nullable>enable</Nullable><ImplicitUsings>enable</ImplicitUsings></PropertyGroup>
</Project>
`,
  // Equivalent executable entrypoint that is also valid in a library oracle.
  'Web/Program.cs': `using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
public static class Program
{
public static void Main(string[] args)
{
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
builder.Services.AddScoped<Bank.Services.HistoryService>();
builder.Services.AddScoped<Bank.DataAccess.HistoryRepository>();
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
    public IActionResult Index() => View();
}
`,
  'Web/Controllers/HistoryController.cs': `using Microsoft.AspNetCore.Mvc;
namespace Bank.Controllers;
[ApiController]
[Route("api/accounts/history")]
public sealed class HistoryController : ControllerBase
{
    private readonly Bank.Services.HistoryService service;
    public HistoryController(Bank.Services.HistoryService service) { this.service = service; }
    [HttpGet]
    public IActionResult History() => Ok(service.Load());
}
`,
  'Web/Services/HistoryService.cs': `namespace Bank.Services;
public sealed class HistoryService
{
    private readonly Bank.DataAccess.HistoryRepository repository;
    public HistoryService(Bank.DataAccess.HistoryRepository repository) { this.repository = repository; }
    public int Load() => repository.ReadHistory();
}
`,
  'Web/Entities/AccountTransaction.cs': `using System.ComponentModel.DataAnnotations.Schema;
namespace Bank.Entities;
[Table("AccountTransactions", Schema = "ledger")]
public sealed class AccountTransaction { public long Id { get; set; } }
`,
  // Genuine System.Data.Common property authority, using a local disposable provider.
  // This proves the accepted static ADO.NET TABLE edge, never Entity data access.
  'Web/DataAccess/HistoryRepository.cs': `using System.Data.Common;
namespace Bank.DataAccess;
public sealed class HistoryRepository
{
    public int ReadHistory()
    {
        DbCommand command = new Bank.Infrastructure.DisposableCommand();
        command.CommandText = "SELECT Id FROM ledger.AccountTransactions";
        return (int)command.ExecuteScalar()!;
    }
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
  'Web/Views/Home/Index.cshtml': `@{ Layout = null; }
<!doctype html>
<html lang="tr"><head><meta charset="utf-8"><title>Hesap Detayı</title></head>
<body>
<h1>Hesap Detayı</h1>
<a id="historyAction" class="history-action" href="#">İşlem Geçmişini <strong>Göster</strong></a>
<button id="localAction" type="button">Yerel görünümü aç</button>
<output id="localResult"></output>
<input id="privateAccount" value="ACC-PRIVATE-123456">
<script src="/js/history.js"></script>
</body></html>
`,
  'Web/wwwroot/js/history.js': `// TRACE_SOURCE_PRIVATE_SENTINEL_123456
// integrated-token-FAKE-abcdef
document.getElementById('historyAction').addEventListener('click', loadHistory);
document.getElementById('localAction').addEventListener('click', localOnly);
function loadHistory(event) {
    event.preventDefault();
    fetch('/api/accounts/history', { method: 'GET' });
}
function localOnly() {
    document.getElementById('localResult').textContent = 'Yerel görünüm açıldı';
}
`
};

// F-01: genuine static elements whose current operation binds exactly while the
// static backend tail stops: no controller, controller without downstream call,
// and a dynamic ADO.NET CommandText after Controller -> Service -> Repository.
const staticStopFiles = {
  'Web/Controllers/LimitsController.cs': `using Microsoft.AspNetCore.Mvc;
namespace Bank.Controllers;
[ApiController]
[Route("api/accounts/limits")]
public sealed class LimitsController : ControllerBase
{
    [HttpGet]
    public IActionResult Limits() => Ok(0);
}
`,
  'Web/Controllers/AuditController.cs': `using Microsoft.AspNetCore.Mvc;
namespace Bank.Controllers;
[ApiController]
[Route("api/accounts/audit")]
public sealed class AuditController : ControllerBase
{
    private readonly Bank.Services.AuditService service;
    public AuditController(Bank.Services.AuditService service) { this.service = service; }
    [HttpGet]
    public IActionResult Audit() => Ok(service.Load());
}
`,
  'Web/Services/AuditService.cs': `namespace Bank.Services;
public sealed class AuditService
{
    private readonly Bank.DataAccess.AuditRepository repository;
    public AuditService(Bank.DataAccess.AuditRepository repository) { this.repository = repository; }
    public int Load() => repository.ReadAudit();
}
`,
  'Web/DataAccess/AuditRepository.cs': `using System.Data.Common;
namespace Bank.DataAccess;
public sealed class AuditRepository
{
    private readonly string table = "ledger.AuditEntries";
    public int ReadAudit()
    {
        DbCommand command = new Bank.Infrastructure.DisposableCommand();
        command.CommandText = "SELECT Id FROM " + table;
        return (int)command.ExecuteScalar()!;
    }
}
`
};
const staticStopMarkup = `<a id="statementAction" href="#">Hesap Ekstresi</a>
<a id="limitsAction" href="#">Limitler</a>
<a id="auditAction" href="#">Denetim</a>
`;
const staticStopScript = `document.getElementById('statementAction').addEventListener('click', loadStatement);
document.getElementById('limitsAction').addEventListener('click', loadLimits);
document.getElementById('auditAction').addEventListener('click', loadAudit);
function loadStatement(event) {
    event.preventDefault();
    fetch('/api/accounts/statement', { method: 'GET' });
}
function loadLimits(event) {
    event.preventDefault();
    fetch('/api/accounts/limits', { method: 'GET' });
}
function loadAudit(event) {
    event.preventDefault();
    fetch('/api/accounts/audit', { method: 'GET' });
}
`;

export function createIntegratedBank(root, { backendCases = false, staticStops = false } = {}) {
  const currentFiles = { ...files };
  if (staticStops) {
    Object.assign(currentFiles, staticStopFiles);
    currentFiles['Web/Program.cs'] = currentFiles['Web/Program.cs'].replace('var app = builder.Build();',
      'builder.Services.AddScoped<Bank.Services.AuditService>();\nbuilder.Services.AddScoped<Bank.DataAccess.AuditRepository>();\nvar app = builder.Build();');
    currentFiles['Web/Views/Home/Index.cshtml'] = currentFiles['Web/Views/Home/Index.cshtml'].replace('<script src="/js/history.js">',
      staticStopMarkup + '<script src="/js/history.js">');
    currentFiles['Web/wwwroot/js/history.js'] += staticStopScript;
  }
  if (backendCases) currentFiles['Web/wwwroot/js/history.js'] += `
const wrongButton = document.createElement('button');
wrongButton.id = 'wrongSource'; wrongButton.textContent = 'Same route, other callsite';
document.body.appendChild(wrongButton);
wrongButton.addEventListener('click', wrongSource);
function wrongSource() { fetch('/api/accounts/history', { method: 'GET' }); }
const unrelatedButton = document.createElement('button');
unrelatedButton.id = 'unrelated'; unrelatedButton.textContent = 'Unrelated';
document.body.appendChild(unrelatedButton);
unrelatedButton.addEventListener('click', unrelated);
function unrelated() { fetch('/api/help', { method: 'GET' }); }
const twoButton = document.createElement('button');
twoButton.id = 'two'; twoButton.textContent = 'Two operations';
document.body.appendChild(twoButton);
twoButton.addEventListener('click', two);
function two() { fetch('/api/accounts/history', { method: 'GET' }); fetch('/api/help', { method: 'GET' }); }
const repeatButton = document.createElement('button');
repeatButton.id = 'repeat'; repeatButton.textContent = 'Repeat callsite';
document.body.appendChild(repeatButton);
repeatButton.addEventListener('click', repeat);
function repeat() { for (let i=0;i<2;i++) fetch('/api/accounts/history', { method: 'GET' }); }
const asyncButton = document.createElement('button');
asyncButton.id = 'async'; asyncButton.textContent = 'Async';
document.body.appendChild(asyncButton);
asyncButton.addEventListener('click', asyncRequest);
function asyncRequest() { setTimeout(() => fetch('/api/accounts/history', { method: 'GET' }), 0); }
const routeButton = document.createElement('button');
routeButton.id = 'dynamicRoute'; routeButton.textContent = 'Dynamic route';
document.body.appendChild(routeButton);
routeButton.addEventListener('click', dynamicRoute);
function dynamicRoute() { const route = '/api/accounts/history'; fetch(route, { method: 'GET' }); }
const methodButton = document.createElement('button');
methodButton.id = 'dynamicMethod'; methodButton.textContent = 'Dynamic method';
document.body.appendChild(methodButton);
methodButton.addEventListener('click', dynamicMethod);
function dynamicMethod() { const method = 'GET'; fetch('/api/accounts/history', { method }); }
const xhrButton = document.createElement('button');
xhrButton.id = 'xhr'; xhrButton.textContent = 'XHR';
document.body.appendChild(xhrButton);
xhrButton.addEventListener('click', xhrRequest);
function xhrRequest() { const xhr = new XMLHttpRequest(); xhr.open('GET', '/api/accounts/history'); xhr.send(); }
`;
  for (const [file, source] of Object.entries(currentFiles)) {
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
  git('commit', '-q', '-m', 'disposable integrated bank');
  return { root, head: git('rev-parse', 'HEAD'), project: join(root, 'Web/Bank.Web.csproj'), git };
}
