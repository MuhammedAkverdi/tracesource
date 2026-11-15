// BANK HOTFIX 010: synthetic ASP.NET Core MVC "bank" repository with the shape seen
// in the real bank (Presentation web project, Controllers, Views, ViewComponents,
// wwwroot JavaScript, jQuery). Scaffolded from the local SDK's own `mvc` template
// (no network: restore is pinned to an empty local folder), so the vendor files
// (jQuery, jquery.validate, bootstrap) are exactly what such an app ships.
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export function resolveDotnet() {
  const candidates = [process.env.TRACE_DOTNET, join(process.env.LOCALAPPDATA || '', 'Microsoft', 'dotnet', 'dotnet.exe'),
    join(process.env.ProgramFiles || '', 'dotnet', 'dotnet.exe')].filter(Boolean);
  return candidates.find(candidate => existsSync(candidate)) || null;
}

const put = (root, file, text) => { mkdirSync(dirname(join(root, file)), { recursive: true }); writeFileSync(join(root, file), text); };
const controller = (name, route, verb, action, service, method) => `using Microsoft.AspNetCore.Mvc;
using Bank.Presentation.Services;

namespace Bank.Presentation.Controllers.Api;

[ApiController]
[Route("${route}")]
public class ${name} : ControllerBase
{
    private readonly ${service} service = new ${service}();

    [${verb}]
    public IActionResult ${action}()
    {
        return Ok(service.${method}());
    }
}
`;

// Files added to the template app. Every UI pattern the bank test matrix needs.
export const BANK_FILES = Object.freeze({
  'Presentation/Controllers/Api/AccountHistoryController.cs': controller('AccountHistoryController', 'api/accounts/history', 'HttpGet', 'History', 'AccountHistoryService', 'Load'),
  'Presentation/Controllers/Api/AccountStatementController.cs': controller('AccountStatementController', 'api/accounts/statement', 'HttpGet', 'Statement', 'AccountStatementService', 'Build'),
  'Presentation/Controllers/Api/AccountLimitsController.cs': controller('AccountLimitsController', 'api/accounts/limits', 'HttpGet', 'Limits', 'AccountLimitsService', 'Read'),
  'Presentation/Services/AccountHistoryService.cs': `namespace Bank.Presentation.Services;

public class AccountHistoryService
{
    private readonly Bank.Presentation.Data.AccountHistoryRepository repository = new Bank.Presentation.Data.AccountHistoryRepository();

    public object Load()
    {
        return repository.ReadHistory();
    }
}
`,
  'Presentation/Services/AccountStatementService.cs': `namespace Bank.Presentation.Services;

public class AccountStatementService
{
    public object Build()
    {
        return new { lines = 0 };
    }
}
`,
  'Presentation/Services/AccountLimitsService.cs': `namespace Bank.Presentation.Services;

public class AccountLimitsService
{
    public object Read()
    {
        return new { daily = 0 };
    }
}
`,
  'Presentation/Data/AccountHistoryRepository.cs': `namespace Bank.Presentation.Data;

public class AccountHistoryRepository
{
    public object ReadHistory()
    {
        return new Bank.Presentation.Entities.AccountTransaction();
    }
}
`,
  'Presentation/Entities/AccountTransaction.cs': `using System.ComponentModel.DataAnnotations.Schema;

namespace Bank.Presentation.Entities;

[Table("AccountTransactions")]
public class AccountTransaction
{
    public long Id { get; set; }
}
`,
  'Presentation/ViewComponents/AccountSummaryViewComponent.cs': `using Microsoft.AspNetCore.Mvc;

namespace Bank.Presentation.ViewComponents;

public class AccountSummaryViewComponent : ViewComponent
{
    public IViewComponentResult Invoke()
    {
        return View();
    }
}
`,
  'Presentation/Views/Shared/Components/AccountSummary/Default.cshtml': `<div class="account-summary">
    <button id="btnSummaryRefresh" type="button">Ozet</button>
</div>
`,
  'Presentation/Views/Home/Index.cshtml': `@{
    ViewData["Title"] = "Hesap Detayi";
}

<div class="text-center">
    <h1 class="display-4">@ViewData["Title"]</h1>
    <button id="btnHistory" type="button" class="btn btn-primary">Islem Gecmisini Goster</button>
    <button id="btnStatement" type="button" class="btn btn-secondary">Ekstre</button>
    <button type="button" class="btn btn-link" onclick="loadLimits()">Limitler</button>
    <button id="btnPlain" type="button">Baglantisiz</button>
    @await Component.InvokeAsync("AccountSummary")
</div>

@section Scripts {
    <script>
        function loadLimits() {
            fetch('/api/accounts/limits', { method: 'GET' });
        }
    </script>
}
`,
  'Presentation/wwwroot/js/account.js': `// Hesap detayi ekrani.
$(function () {
    $('#btnHistory').on('click', loadHistory);
    document.getElementById('btnStatement').addEventListener('click', function () {
        const xhr = new XMLHttpRequest();
        xhr.open('GET', '/api/accounts/statement');
        xhr.send();
    });
});

function loadHistory() {
    $.ajax({
        url: '/api/accounts/history',
        type: 'GET',
        dataType: 'json'
    });
}
`
});

function git(root, ...args) {
  return execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', windowsHide: true, stdio: 'pipe', env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).trim();
}

export function createAspNetMvcBankFixture(root, { dotnet = resolveDotnet(), emptyFeed } = {}) {
  if (!dotnet) throw new Error('dotnet SDK not available');
  const env = { ...process.env, DOTNET_CLI_TELEMETRY_OPTOUT: '1', DOTNET_NOLOGO: '1', DOTNET_SKIP_FIRST_TIME_EXPERIENCE: '1' };
  mkdirSync(root, { recursive: true });
  execFileSync(dotnet, ['new', 'mvc', '-o', join(root, 'Presentation'), '-n', 'Bank.Presentation', '--no-restore', '--no-https'], { env, windowsHide: true, stdio: 'pipe' });
  for (const [file, text] of Object.entries(BANK_FILES)) put(root, file, text);
  // The bank's Startup.cs-era pipeline serves wwwroot with classic UseStaticFiles();
  // .NET 9's MapStaticAssets (template default) is replaced to mirror that shape.
  const programPath = join(root, 'Presentation/Program.cs');
  const program = readFileSync(programPath, 'utf8');
  if (!program.includes('app.MapStaticAssets();') || !program.includes('.WithStaticAssets();')) throw new Error('template Program.cs changed');
  // Keep the runtime entrypoint valid in the static library oracle as well.
  const executableProgram = program.replace('app.MapStaticAssets();', 'app.UseStaticFiles();').replace(/\)\s*\.WithStaticAssets\(\);/u, ');');
  writeFileSync(programPath, `using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.Hosting;
public static class Program {
public static void Main(string[] args) {
${executableProgram}
}
}
`);
  const homeController = join(root, 'Presentation/Controllers/HomeController.cs');
  writeFileSync(homeController, 'using Microsoft.Extensions.Logging;\n' + readFileSync(homeController, 'utf8'));
  const layoutPath = join(root, 'Presentation/Views/Shared/_Layout.cshtml');
  const layout = readFileSync(layoutPath, 'utf8');
  const siteScript = layout.match(/[ \t]*<script src="~\/js\/site\.js"[^>]*><\/script>\r?\n/u);
  if (!siteScript) throw new Error('template layout changed');
  writeFileSync(layoutPath, layout.replace(siteScript[0], `${siteScript[0]}${siteScript[0].replace('site.js', 'account.js')}`));
  put(root, '.gitignore', 'bin/\nobj/\n');
  git(root, 'init', '-q');
  git(root, 'config', 'user.name', 'TRACE Synthetic');
  git(root, 'config', 'user.email', 'trace@example.invalid');
  git(root, 'config', 'core.autocrlf', 'false');
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'synthetic aspnet mvc bank');
  return { root, project: join(root, 'Presentation', 'Bank.Presentation.csproj'), head: git(root, 'rev-parse', 'HEAD'), env, emptyFeed };
}

export function createHotfix011AspNetMvcBankFixture(root, options = {}) {
  const fixture = createAspNetMvcBankFixture(root, options);
  const presentationProject = readFileSync(fixture.project, 'utf8');
  const target = /<TargetFramework>([^<]+)<\/TargetFramework>/u.exec(presentationProject)?.[1];
  if (!target) throw new Error('template target framework unresolved');
  const project = references => `<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup><TargetFramework>${target}</TargetFramework><ImplicitUsings>enable</ImplicitUsings><Nullable>enable</Nullable></PropertyGroup>
  ${references.length ? `<ItemGroup>${references.map(reference => `<ProjectReference Include="${reference}" />`).join('')}</ItemGroup>` : ''}
</Project>
`;
  put(root, 'Entities/Bank.Entities.csproj', project([]));
  put(root, 'Entities/AccountTransaction.cs', `using System.ComponentModel.DataAnnotations.Schema;
namespace Bank.Entities;
[Table("AccountTransactions", Schema = "ledger")]
public sealed class AccountTransaction { public long Id { get; set; } }
`);
  put(root, 'App/Bank.App.csproj', project(['../Entities/Bank.Entities.csproj']));
  put(root, 'App/Accounts.cs', `namespace Bank.App;
public interface IAccountService { object Load(); }
public interface IAccountRepository { object ReadHistory(); }
public sealed class AccountService : IAccountService
{
    private readonly IAccountRepository repository;
    public AccountService(IAccountRepository repository) { this.repository = repository; }
    public object Load() => repository.ReadHistory();
}
`);
  put(root, 'DataAccess/Bank.DataAccess.csproj', project(['../App/Bank.App.csproj', '../Entities/Bank.Entities.csproj']));
  put(root, 'DataAccess/AccountRepository.cs', `namespace Bank.DataAccess;
public sealed class AccountRepository : Bank.App.IAccountRepository
{
    public object ReadHistory() => new Bank.Entities.AccountTransaction();
}
`);
  put(root, 'Presentation/Controllers/Api/AccountHistoryController.cs', `using Microsoft.AspNetCore.Mvc;
namespace Bank.Presentation.Controllers.Api;
[ApiController]
[Route("api/accounts/history")]
public sealed class AccountHistoryController : ControllerBase
{
    private readonly Bank.App.IAccountService service;
    public AccountHistoryController(Bank.App.IAccountService service) { this.service = service; }
    [HttpGet]
    public IActionResult History() => Ok(service.Load());
}
`);
  put(root, 'Presentation/Composition.cs', `using Microsoft.Extensions.DependencyInjection;
namespace Bank.Presentation;
public static class Composition
{
    public static void Configure(IServiceCollection services)
    {
        services.AddScoped<Bank.App.IAccountService, Bank.App.AccountService>();
        services.AddScoped<Bank.App.IAccountRepository, Bank.DataAccess.AccountRepository>();
    }
}
`);
  for (const obsolete of ['Presentation/Services/AccountHistoryService.cs', 'Presentation/Data/AccountHistoryRepository.cs',
    'Presentation/Entities/AccountTransaction.cs']) rmSync(join(root, obsolete));
  const withReferences = presentationProject.replace('</Project>', `  <ItemGroup>
    <ProjectReference Include="..\\App\\Bank.App.csproj" />
    <ProjectReference Include="..\\DataAccess\\Bank.DataAccess.csproj" />
  </ItemGroup>
</Project>`);
  writeFileSync(fixture.project, withReferences);
  const programPath = join(root, 'Presentation/Program.cs');
  const program = readFileSync(programPath, 'utf8');
  const marker = 'builder.Services.AddControllersWithViews();';
  if (!program.includes(marker)) throw new Error('template service registration changed');
  writeFileSync(programPath, program.replace(marker, `${marker}
Bank.Presentation.Composition.Configure(builder.Services);`));
  git(root, 'add', '.');
  git(root, 'commit', '-q', '-m', 'synthetic downstream csharp chain');
  return { ...fixture, head: git(root, 'rev-parse', 'HEAD') };
}
