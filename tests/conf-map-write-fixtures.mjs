export const writeSources = () => new Map([
  ['App/App.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net9.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore.Relational" Version="9.0.9" /></ItemGroup></Project>'],
  ['App/Source.cs', `using System.Linq;
using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using Microsoft.EntityFrameworkCore.Metadata.Builders;
using Microsoft.Extensions.DependencyInjection;
namespace WriteChecks;
[Route("items")] public class ItemsController : Controller {
 readonly StockRepository repo;
 public ItemsController(StockRepository input) { repo = input; }
 [HttpGet("")] public object Index() => View();
 [HttpGet("memory")] public object Memory() => repo.Memory("x");
 [HttpGet("query")] public object Query() => repo.Query();
 [HttpGet("unknown")] public object Unknown() => repo.Unknown(true);
 [HttpGet("switch")] public object Switch() => repo.Switch(true);
 [HttpPost("save")] public object Save() => Ok();
 [HttpPost("other")] public object Other() => Ok();
}
public class StockRepository {
 readonly StoreContext db;
 public StockRepository(StoreContext input) { db = input; }
 public async Task<List<Row>> Memory(string query) {
  var list = await db.Rows.ToListAsync();
  var result = list.AsEnumerable();
  if (!string.IsNullOrWhiteSpace(query)) result = result.Where(r => r.Label.Contains(query, StringComparison.OrdinalIgnoreCase));
  return result.OrderByDescending(r => r.Id).Skip(1).Take(10).ToList();
 }
 public Task<List<Row>> Query() => db.Rows.AsNoTracking().Where(r => r.Id > 0)
  .OrderByDescending(r => r.Id).Skip(1).Take(10).ToListAsync();
 public object Unknown(bool flag) {
  var query = db.Rows.AsQueryable();
  if (flag) query = query.Mystery();
  return query.ToList();
 }
 public object Switch(bool flag) {
  var query = db.Rows.Select(r => r.Id);
  if (flag) query = db.Logs.Select(r => r.Id);
  return query.ToList();
 }
}
public static class CustomExtensions {
 public static IQueryable<Row> Mystery(this IQueryable<Row> query) => query;
}
public class Row { public int Id { get; set; } public string Label { get; set; } }
public class Log { public int Id { get; set; } }
public class StoreContext : DbContext {
 public DbSet<Row> Rows { get; set; }
 public DbSet<Log> Logs { get; set; }
 protected override void OnModelCreating(ModelBuilder b) { b.ApplyConfiguration(new RowConfig()); b.ApplyConfiguration(new LogConfig()); }
}
public class RowConfig : IEntityTypeConfiguration<Row> { public void Configure(EntityTypeBuilder<Row> b) => b.ToTable("Items", "store"); }
public class LogConfig : IEntityTypeConfiguration<Log> { public void Configure(EntityTypeBuilder<Log> b) => b.ToTable("Events", "store"); }
public class Startup { public void Configure(IServiceCollection s) { s.AddScoped<StockRepository>(); s.AddScoped<StoreContext>(); } }
`],
  ['App/Views/Items/Index.cshtml', '<a id="memory" href="/items/memory">Read</a><a id="query" href="/items/query">Query</a><a id="unknown" href="/items/unknown">Unknown</a><a id="switch" href="/items/switch">Switch</a>']
]);

export const writeCase = name => ({ id: name, page: '/items', selector: '#' + name, interaction: 'click' });
