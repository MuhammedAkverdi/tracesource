export function minimalGroupFixture() {
  return new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore.SqlServer" Version="8.0.11" /></ItemGroup></Project>'],
    ['Web/Program.cs', `using Rapor.Merkez; using Rapor.Depo; using Microsoft.EntityFrameworkCore;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddRazorPages(o => o.Conventions.ConfigureFilter(new Microsoft.AspNetCore.Mvc.IgnoreAntiforgeryTokenAttribute()));
builder.Services.AddDbContext<RaporContext>(o => o.UseSqlServer(builder.Configuration.GetConnectionString("Fixture")));
builder.Services.AddScoped<RaporRepository>();
builder.Services.AddScoped<RaporService>();
var app = builder.Build(); app.UseStaticFiles(); app.MapRazorPages(); app.MapRaporGrubu(); app.Run();`],
    ['Web/RaporUclari.cs', `using Rapor.Depo;
namespace Rapor.Merkez;
public static class RaporUclari
{
    public static void MapRaporGrubu(this WebApplication app)
    {
        app.MapGroup("/api/v1/raporlar").MapGet("/{id:int}", RaporOku);
        app.MapPost("/api/v1/raporlar/{id:int}/yeniden-ac", RaporYenidenAc);
        app.MapPut("/api/v1/raporlar/{id:int}/uzlastir", RaporUzlastir);
    }
    public static async Task<IResult> RaporOku(int id, RaporService service) => Results.Ok(await service.Oku(id));
    public static async Task<IResult> RaporYenidenAc(int id, RaporService service) => Results.Ok(await service.YenidenAc(id));
    public static async Task<IResult> RaporUzlastir(int id, RaporService service) => Results.Ok(await service.Uzlastir(id));
}`],
    ['Web/Pages/Index.cshtml', '@page\n@model IndexModel\n<!DOCTYPE html><html><body><button id="rapor-oku">Oku</button><button id="rapor-yeniden-ac">Aç</button><button id="rapor-uzlastir">Uzlaştır</button><script src="https://code.jquery.com/jquery-3.7.1.min.js"></script><script src="/js/raporlar.js"></script></body></html>'],
    ['Web/Pages/Index.cshtml.cs', 'using Microsoft.AspNetCore.Mvc.RazorPages; public class IndexModel:PageModel { public void OnGet(){} }'],
    ['Web/wwwroot/js/raporlar.js', `$('#rapor-oku').on('click', function () { fetch('/api/v1/raporlar/89'); });
$('#rapor-yeniden-ac').on('click', function () { fetch('/api/v1/raporlar/89/yeniden-ac', { method: 'POST' }); });
$('#rapor-uzlastir').on('click', function () { fetch('/api/v1/raporlar/89/uzlastir', { method: 'PUT' }); });`],
    ['Web/Depo.cs', `using Microsoft.EntityFrameworkCore; namespace Rapor.Depo;
public class RaporKaydi { public int Id {get;set;} }
public class RaporContext:DbContext { public RaporContext(DbContextOptions<RaporContext> options):base(options){} public DbSet<RaporKaydi> Raporlar {get;set;} protected override void OnModelCreating(ModelBuilder modelBuilder){modelBuilder.Entity<RaporKaydi>().ToTable("tbl_rapor");} }
public class RaporRepository { private readonly RaporContext db; public RaporRepository(RaporContext db){this.db=db;} public Task<RaporKaydi> Oku(int id)=>db.Raporlar.FirstOrDefaultAsync(x=>x.Id==id); public Task<RaporKaydi> YenidenAc(int id)=>db.Raporlar.FirstOrDefaultAsync(x=>x.Id==id); public Task<RaporKaydi> Uzlastir(int id)=>db.Raporlar.FirstOrDefaultAsync(x=>x.Id==id); }
public class RaporService { private readonly RaporRepository repository; public RaporService(RaporRepository repository){this.repository=repository;} public Task<RaporKaydi> Oku(int id)=>repository.Oku(id); public Task<RaporKaydi> YenidenAc(int id)=>repository.YenidenAc(id); public Task<RaporKaydi> Uzlastir(int id)=>repository.Uzlastir(id); }`]
  ]);
}
export function edit(s, file, from, to) {
  if (!s.get(file)?.includes(from)) throw new Error('FIXTURE_EDIT_MISSING: '+file);
  s.set(file,s.get(file).replaceAll(from,to));
}
export const minimalGroupInputs = ['rapor-oku','rapor-yeniden-ac','rapor-uzlastir'].map(id=>({id,page:'/',selector:'#'+id,interaction:'click'}));
