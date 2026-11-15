const project = tfm => `<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>${tfm}</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Refit" Version="7.1.2"/><PackageReference Include="Refit.HttpClientFactory" Version="7.1.2"/><PackageReference Include="Asp.Versioning.Mvc" Version="8.1.0"/><PackageReference Include="Dapper" Version="2.1.35"/><PackageReference Include="Microsoft.Data.SqlClient" Version="5.2.2"/></ItemGroup></Project>`;
export const combinedReader = 'o.ApiVersionReader = ApiVersionReader.Combine(new QueryStringApiVersionReader(), new UrlSegmentApiVersionReader());';
export function queryVersionFixture(tfm = 'net8.0', reader = combinedReader) {
  return new Map([
    ['Web/Web.csproj', project(tfm).replace('</ItemGroup>', '<ProjectReference Include="../Api/Api.csproj"/></ItemGroup>')],
    ['Api/Api.csproj', project(tfm)],
    ['Web/Program.cs', `using Refit; var builder=WebApplication.CreateBuilder(args); builder.Services.AddControllersWithViews(); builder.Services.AddRefitClient<IRemote>(); builder.Services.AddHttpClient<IHistory,History>(client=>{client.BaseAddress=new System.Uri("http://localhost:5200");}); var app=builder.Build(); app.MapControllers(); app.Run();`],
    ['Api/Program.cs', `using Asp.Versioning; var builder=WebApplication.CreateBuilder(args); builder.Services.AddControllers(); builder.Services.AddScoped<IStore,Store>(); builder.Services.AddScoped<IRepository,Repository>(); builder.Services.AddApiVersioning(o => { o.DefaultApiVersion = new ApiVersion(1,0); o.AssumeDefaultVersionWhenUnspecified = true; ${reader} }).AddMvc(); var app=builder.Build(); app.MapControllers(); app.Run();`],
    ['Web/Source.cs', `using Microsoft.AspNetCore.Mvc; using Refit; using System.Net.Http.Json;
public interface IRemote { [Get("/api/Hesaplar/ozet?api-version=2.0")] Task<List<OzetDto>> Ozet(); }
public class OzetDto { public int Id {get;set;} }
public interface IHistory { Task<object> Read(); }
public class History:IHistory { private readonly HttpClient client; public History(HttpClient client){this.client=client;} public async Task<object> Read()=>await client.GetFromJsonAsync<object>("/api/Hesaplar/ozet?api-version=2.0"); }
[Route("probe")] public class ProbeController:Controller {
 private readonly IRemote api; private readonly IHistory history; public ProbeController(IRemote api,IHistory history){this.api=api;this.history=history;}
 [HttpGet] public IActionResult Index()=>View();
 [HttpGet("ozet")] public async Task<object> Ozet()=>await api.Ozet();
 [HttpGet("history")] public async Task<object> History()=>await history.Read();
}`],
    ['Web/Views/Probe/Index.cshtml', `<a id="refit" href="/probe/ozet">Ozet</a><a id="http" href="/probe/history">History</a><button id="browser" onclick="location.href='/api/Hesaplar/ozet?api-version=2.0'">Direct</button>`],
    ['Api/Controllers.cs', `using Microsoft.AspNetCore.Mvc; using Asp.Versioning;
[ApiController] [ApiVersion("2.0")] [Route("api/[controller]")]
public class HesaplarController:ControllerBase {
 private readonly IStore store; public HesaplarController(IStore store){this.store=store;}
 [HttpGet("ozet")] public object Ozet()=>store.Read(7);
}
[ApiController] [ApiVersion("2.0")] [Route("api/v{version:apiVersion}/hesaplar")]
public class HesaplarV2Controller:ControllerBase { [HttpGet("ozet")] public object Ozet()=>new {ok=true}; }
`],
    ['Api/Store.cs', `using Dapper; using System.Data; using Microsoft.Data.SqlClient;
public interface IStore { object Read(int id); }
public class Store:IStore { private readonly IRepository repository; public Store(IRepository repository){this.repository=repository;} public object Read(int id)=>repository.Read(id); }
public interface IRepository { object Read(int id); }
public class Repository:IRepository { public object Read(int id){using IDbConnection conn=new SqlConnection(""); return conn.Execute("ledger.Read",new {Id=id},commandType:CommandType.StoredProcedure);} }`]
  ]);
}
export function edit(s, file, from, to) {
  if (!s.get(file)?.includes(from)) throw new Error('FIXTURE_EDIT_MISSING: ' + file);
  s.set(file, s.get(file).replaceAll(from, to));
}
export function duplicateController(s, version = '2.0') {
  s.set('Api/Other.cs', `using Microsoft.AspNetCore.Mvc; using Asp.Versioning; [ApiController] ${version === 'neutral' ? '[ApiVersionNeutral]' : `[ApiVersion("${version}")]`} [Route("api/hesaplar")] public class OtherController:ControllerBase { [HttpGet("ozet")] public object Read()=>new {ok=true}; }`);
}
