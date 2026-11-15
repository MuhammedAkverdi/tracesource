import { enterprisePartialFixture } from './conf-map-cov54b.mjs';
import { posix } from 'node:path';

// ASP.NET source bases and absent EF contracts deliberately share one file.
export function mixedPartialFixture(options = {}) {
  const sources = enterprisePartialFixture({ bodyErrors: true, duplicateNames: true, ...options });
  sources.delete('Kurum.Framework/Controllers.cs');
  sources.delete('Kurum.Framework/UnrelatedEf.cs');
  sources.set('Kurum.Framework/KurumTemelleri.cs', `using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Filters;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Diagnostics;
using Microsoft.Extensions.Logging;
namespace Kurum.Framework;
public abstract class KurumController : Controller { }
[ApiController] public abstract class KurumApiController : ControllerBase { }
public abstract class KurumDbContext : DbContext {
    protected KurumDbContext(DbContextOptions options) : base(options) { }
    public DbSet<KurumRow> Rows { get; set; }
}
public class KurumRow { public int Id { get; set; } }
public class KurumInterceptor : SaveChangesInterceptor { }
public class KurumFilter : IActionFilter {
    public void OnActionExecuting(ActionExecutingContext context) { }
    public void OnActionExecuted(ActionExecutedContext context) { }
}`);
  return sources;
}

// Cross-application source references, never flattened fixture source files.
export function transitivePartialFixture({ depth = 2, privateAssets = null, disableAt = null } = {}) {
  const sources = mixedPartialFixture();
  const framework = 'app1-police/Kurum.Framework/Kurum.Framework.csproj';
  for (const [file, text] of [...sources]) if (file.startsWith('Kurum.Framework/')) {
    sources.delete(file); sources.set('app1-police/' + file, text);
  }
  const project = (tfm, assembly, target, disabled = false, hidden = null) =>
    `<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>${tfm}</TargetFramework><AssemblyName>${assembly}</AssemblyName>${disabled ? '<DisableTransitiveProjectReferences>true</DisableTransitiveProjectReferences>' : ''}</PropertyGroup><ItemGroup><ProjectReference Include="${target}"${hidden ? ` PrivateAssets="${hidden}"` : ''} /></ItemGroup></Project>`;
  for (const [i, tfm] of ['net6.0', 'net7.0', 'net8.0'].entries()) {
    const domain = `App${i}/X.Domain/X.Domain.csproj`;
    const contract = `app2-ledger/Contracts${i}/Contracts${i}.csproj`;
    if (depth === 3) sources.set(contract, project(tfm, `Contracts${i}`, posix.relative(posix.dirname(contract), framework)));
    const target = depth === 3 ? contract : framework;
    sources.set(domain, project(tfm, `Domain${i}`, posix.relative(posix.dirname(domain), target), disableAt === 'domain', privateAssets));
    sources.set(`App${i}/X.Domain/Marker.cs`, `namespace Domain${i}; public class Marker { }`);
    for (const app of ['Web', 'Api']) {
      const file = `App${i}/${app}/${app}.csproj`;
      sources.set(file, sources.get(file).replace('../../Kurum.Framework/Kurum.Framework.csproj', '../X.Domain/X.Domain.csproj')
        .replace('</PropertyGroup>', `${disableAt === 'consumer' ? '<DisableTransitiveProjectReferences>true</DisableTransitiveProjectReferences>' : ''}</PropertyGroup>`));
    }
  }
  return sources;
}
