const project = '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore" Version="8.0.0" /></ItemGroup></Project>';

export function wrapperFixture({ jquery = false, declaration = 'public class ItemClient : IItemClient', body = 'return await _http.GetStringAsync($"/api/items/{id}");', ctor = 'public ItemClient(HttpClient http) { _http = http; }', extra = '', contractBody = null, service = false, direct = false } = {}) {
  const contract = service ? 'IItemService' : 'IItemClient';
  const owner = service ? 'ItemService' : 'ItemClient';
  const files = new Map([
    ['Web/Web.csproj', project],
    ['Web/Program.cs', `var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
builder.Services.AddHttpClient<${contract}, ${owner}>(c => c.BaseAddress = new System.Uri("http://localhost:5200"));
var app = builder.Build(); app.MapControllers(); app.Run();`],
    ['Web/Views/Home/Index.cshtml', jquery ? '<button id="go">Go</button><script src="/lib/jquery.min.js"></script><script src="/js/app.js"></script>' : '<a id="go" href="/home/load/1">Go</a>'],
    ['Web/wwwroot/lib/jquery.min.js', '/*! jQuery v3.7.1 */'],
    ['Web/wwwroot/js/app.js', "$('#go').on('click', function() { $.get('/home/load/1'); });"],
    ['Web/Controller.cs', `using Microsoft.AspNetCore.Mvc;
using System.Net.Http;
[Route("home")]
public class HomeController : Controller {
  private readonly ${direct ? 'HttpClient' : contract} _client;
  public HomeController(${direct ? 'HttpClient' : contract} client) { _client = client; }
  [HttpGet("")] public IActionResult Index() => View();
  [HttpGet("load/{id:int}")]
  public async Task<object> Load(int id) {
    return await _client.${direct ? 'GetStringAsync($"http://localhost:5200/api/items/{id}")' : 'ReadAsync(id)'};
  }
}`],
    ['Web/Client.cs', `using System.Net.Http;
using System.Threading.Tasks;
public interface ${contract} {
  Task<string> ReadAsync(int id)${contractBody ? ` { ${contractBody} }` : ';'}
}
${(service ? 'public class ItemService : IItemService' : declaration)} {
  private readonly HttpClient _http;
  ${ctor.replaceAll('ItemClient', owner)}
  public async Task<string> ReadAsync(int id) {
    ${body}
  }
}
${extra}`],
    ['Api/Api.csproj', project],
    ['Api/Program.cs', `var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllers();
builder.Services.AddScoped<ItemLogic>();
builder.Services.AddScoped<ItemRepository>();
builder.Services.AddDbContext<ItemContext>();
var app = builder.Build(); app.MapControllers(); app.Run();`],
    ['Api/Items.cs', `using Microsoft.AspNetCore.Mvc;
using Microsoft.EntityFrameworkCore;
using System.ComponentModel.DataAnnotations.Schema;
[ApiController] [Route("api/items")]
public class ItemsController : ControllerBase {
  private readonly ItemLogic _logic;
  public ItemsController(ItemLogic logic) { _logic = logic; }
  [HttpGet("{id:int}")]
  public object Read(int id) => _logic.Read(id);
  [HttpGet("other/{id:int}")]
  public object Other(int id) => _logic.Read(id);
}
public class ItemLogic {
  private readonly ItemRepository _repo;
  public ItemLogic(ItemRepository repo) { _repo = repo; }
  public object Read(int id) => _repo.Read(id);
}
public class ItemRepository {
  private readonly ItemContext _db;
  public ItemRepository(ItemContext db) { _db = db; }
  public object Read(int id) => _db.Items.Where(x => x.Id == id).ToList();
}
public class ItemContext : DbContext {
  public ItemContext(DbContextOptions<ItemContext> options) : base(options) { }
  public DbSet<Item> Items { get; set; }
}
[Table("items")] public class Item { public int Id { get; set; } }
`]
  ]);
  return files;
}

export const wrapperInput = { id: 'cov34', page: '/home', selector: '#go', interaction: 'click' };

export function wrapperCases() {
  const cases = {
    mvc: wrapperFixture(),
    jquery: wrapperFixture({ jquery: true }),
    multiple: wrapperFixture({ body: 'await _http.GetStringAsync($"/api/items/other/{id}"); return await _http.GetStringAsync($"/api/items/{id}");' }),
    unassigned: wrapperFixture({ ctor: 'public ItemClient(HttpClient http) { }' }),
    lambda: wrapperFixture({ body: 'Func<Task<string>> read = () => _http.GetStringAsync($"/api/items/{id}"); return await read();' }),
    local: wrapperFixture({ body: 'Task<string> ReadLocal() => _http.GetStringAsync($"/api/items/{id}"); return await ReadLocal();' }),
    partial: wrapperFixture({ declaration: 'public partial class ItemClient : IItemClient' }),
    generic: wrapperFixture({ declaration: 'public class ItemClient<T> : IItemClient' }),
    service: wrapperFixture({ service: true }),
    direct: wrapperFixture({ direct: true }),
    external: wrapperFixture({ body: 'return await _http.GetStringAsync("https://outside.example/items");' }),
    defaultInterface: wrapperFixture({ contractBody: 'var http = new HttpClient(); return http.GetStringAsync("https://outside.example/items");' })
  };
  cases.partial.set('Web/Client.Other.cs', 'public partial class ItemClient { public int Other => 1; }');
  cases.generic.set('Web/Program.cs', cases.generic.get('Web/Program.cs').replace('IItemClient, ItemClient>', 'IItemClient, ItemClient<string>>'));
  cases.defaultInterface.set('Web/Client.cs', cases.defaultInterface.get('Web/Client.cs').replace(/  public async Task<string> ReadAsync\(int id\) \{[\s\S]*?\n  \}/, ''));
  return cases;
}
