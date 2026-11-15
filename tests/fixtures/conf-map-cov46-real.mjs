// Source-only reproduction of the COV46 fix brief. No customer/twin sources.
export function realComponentFixture() {
  const web = '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Refit" Version="7.1.2"/><PackageReference Include="Refit.HttpClientFactory" Version="7.1.2"/></ItemGroup></Project>';
  return new Map([
    ['Ornek.Web/Ornek.Web.csproj', web],
    ['Ornek.Web/Program.cs', `using Refit; using Ornek.Web; using Microsoft.Extensions.Options;
var builder=WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
builder.Services.AddRefitClient<IOrnekClient>().ConfigureHttpClient(c=>c.BaseAddress=new Uri("http://127.0.0.1:7311"));
builder.Services.AddScoped<EkClient>(); builder.Services.AddScoped<StandartKayit>(); builder.Services.AddScoped<OncelikliKayit>();
builder.Services.AddScoped<IKayitClient>(sp=>sp.GetRequiredService<IOptions<KayitOptions>>().Value.Oncelikli ? sp.GetRequiredService<OncelikliKayit>() : sp.GetRequiredService<StandartKayit>());
var app=builder.Build(); app.MapControllers();`],
    ['Ornek.Web/Clients.cs', `using Refit; namespace Ornek.Web;
public interface IOrnekClient { [Get("/api/v1/ornekler/{id}")] Task<List<OrnekView>> Detail(int id); [Get("/api/v1/ornekler/active")] Task<List<OrnekView>> Active(); }
public class OrnekView { public int Id {get;set;} }
public class EkClient {} public interface IKayitClient {} public class StandartKayit:IKayitClient {} public class OncelikliKayit:IKayitClient {} public class KayitOptions { public bool Oncelikli {get;set;} }`],
    ['Ornek.Web/Controllers/IncelemeController.cs', `using Microsoft.AspNetCore.Mvc; namespace Ornek.Web.Controllers;
public abstract class OperasyonWebController:Controller {}
[Route("ornek")] public sealed class IncelemeController(IOrnekClient client, EkClient ekler, IKayitClient kayit):OperasyonWebController {
 [HttpGet("")] public IActionResult Index()=>View();
 [HttpGet("ozet")] public IActionResult Summary()=>View();
}`],
    ['Ornek.Web/Components/OrnekOzetViewComponent.cs', `using Microsoft.AspNetCore.Mvc; namespace Ornek.Web.Components;
public sealed class OrnekOzetViewComponent(IOrnekClient client):ViewComponent {
 public async Task<IViewComponentResult> InvokeAsync()=>View(await client.Active());
}`],
    ['Ornek.Web/Views/Inceleme/Index.cshtml', '<button id="ornek-ozet" onclick="location.href=\'/ornek/ozet\'">Özet</button>'],
    ['Ornek.Web/Views/Inceleme/Summary.cshtml', '@await Component.InvokeAsync("OrnekOzet")'],
    ['Ornek.Api/Ornek.Api.csproj', web.replace('<ItemGroup>', '<ItemGroup><PackageReference Include="MediatR" Version="12.4.1"/><PackageReference Include="Microsoft.EntityFrameworkCore" Version="8.0.0"/><PackageReference Include="Microsoft.EntityFrameworkCore.InMemory" Version="8.0.0"/><PackageReference Include="Microsoft.EntityFrameworkCore.Relational" Version="8.0.0"/>')],
    ['Ornek.Api/Program.cs', `using MediatR; using Microsoft.EntityFrameworkCore; var builder=WebApplication.CreateBuilder(args); builder.Services.AddControllers(); builder.Services.AddMediatR(c=>c.RegisterServicesFromAssemblyContaining<ActiveHandler>()); builder.Services.AddScoped<IOrnekRepository,OrnekRepository>(); builder.Services.AddDbContext<OrnekContext>(o=>o.UseInMemoryDatabase("synthetic")); var app=builder.Build(); app.MapControllers();`],
    ['Ornek.Api/OrneklerController.cs', `using Microsoft.AspNetCore.Mvc; using MediatR; using Microsoft.EntityFrameworkCore;
[ApiController][Route("api/v1/ornekler")] public class OrneklerController:ControllerBase { private readonly ISender sender; public OrneklerController(ISender sender){this.sender=sender;} [HttpGet("active")] public Task<object> Active() { var query=new ActiveQuery {}; return sender.Send(query); } }
public class ActiveQuery:IRequest<object> {}
public class ActiveHandler:IRequestHandler<ActiveQuery,object> { private readonly IOrnekRepository repository; public ActiveHandler(IOrnekRepository repository){this.repository=repository;} public Task<object> Handle(ActiveQuery request,CancellationToken cancellationToken)=>repository.Active(); }
public interface IOrnekRepository { Task<object> Active(); }
public class OrnekRepository:IOrnekRepository { private readonly OrnekContext db; public OrnekRepository(OrnekContext db){this.db=db;} public async Task<object> Active()=>await db.Ornekler.ToListAsync(); }`],
    ['Ornek.Api/OrnekContext.cs', `using Microsoft.EntityFrameworkCore; using Microsoft.EntityFrameworkCore.Metadata.Builders;
public class OrnekRow { public int Id {get;set;} }
public class OrnekContext:DbContext { public OrnekContext(DbContextOptions<OrnekContext> options):base(options) {} public DbSet<OrnekRow> Ornekler {get;set;} protected override void OnModelCreating(ModelBuilder builder) { builder.ApplyConfiguration(new OrnekConfiguration()); } }
public class OrnekConfiguration:IEntityTypeConfiguration<OrnekRow> { public void Configure(EntityTypeBuilder<OrnekRow> builder) { builder.ToTable("ornek_kayit","dbo"); } }`],
  ]);
}
export const realComponentInput={id:'cov46-real',page:'/ornek',selector:'#ornek-ozet',interaction:'click'};
