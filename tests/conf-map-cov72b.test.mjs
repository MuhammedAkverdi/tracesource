import test from 'node:test';
import assert from 'node:assert/strict';
import { createConfidenceMapper } from '../packages/multi-repo-workspace/src/confidence-map.js';
import PUBLIC_REASON_CODES from '../packages/cli/src/trace-map-public-codes.js';

function fixture({
  file = 'Web/Pages/Orders/Index.cshtml',
  directive = '@page',
  form = '<form method="post">',
  handler = 'OnPost',
  namespace = 'Demo.Pages.Orders',
  razorPagesCall = 'b.Services.AddRazorPages();',
  programExtra = '',
  viewImportsNamespace = '@namespace Demo.Pages'
} = {}) {
  return new Map([
    ['Web/Web.csproj', '<Project Sdk="Microsoft.NET.Sdk.Web"><PropertyGroup><TargetFramework>net8.0</TargetFramework><ImplicitUsings>enable</ImplicitUsings></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.EntityFrameworkCore.SqlServer" Version="8.0.11" /></ItemGroup></Project>'],
    ['Web/Program.cs', `using Microsoft.EntityFrameworkCore;var b=WebApplication.CreateBuilder(args);${razorPagesCall}b.Services.AddScoped<OrderService>();b.Services.AddScoped<OrderRepository>();b.Services.AddDbContext<OrderContext>(o=>o.UseSqlServer(b.Configuration.GetConnectionString("Fixture")));${programExtra}var app=b.Build();app.MapRazorPages();`],
    ['Web/_ViewImports.cshtml', '@addTagHelper *, Microsoft.AspNetCore.Mvc.TagHelpers'],
    ['Web/Pages/_ViewImports.cshtml', viewImportsNamespace],
    [file, `${directive}\n@model OrderModel\n${form}<button id="save" type="submit">Save</button></form>`],
    [file + '.cs', `using System.Threading.Tasks;using Microsoft.AspNetCore.Mvc;using Microsoft.AspNetCore.Mvc.RazorPages;namespace ${namespace};public class OrderModel:PageModel{private readonly OrderService service;public OrderModel(OrderService service){this.service=service;}public void OnGet(){}public ${handler.endsWith('Async') ? 'async Task<IActionResult>' : 'IActionResult'} ${handler}(){service.Save();return Page();}}`],
    ['Web/Data.cs', 'using Microsoft.EntityFrameworkCore;public class Order{public int Id{get;set;}}public class OrderContext:DbContext{public OrderContext(DbContextOptions<OrderContext> options):base(options){}public DbSet<Order> Orders{get;set;}protected override void OnModelCreating(ModelBuilder b){b.Entity<Order>().ToTable("OrderRows");}}public class OrderRepository{private readonly OrderContext db;public OrderRepository(OrderContext db){this.db=db;}public void Save(){db.Orders.Add(new Order());db.SaveChanges();}}public class OrderService{private readonly OrderRepository repo;public OrderService(OrderRepository repo){this.repo=repo;}public void Save(){repo.Save();}}']
  ]);
}

function map(sources, page = '/Orders', selector = '#save', interaction = 'click') {
  return createConfidenceMapper(sources, { semantic: true, metadata: { types: [], assemblies: [], semanticBinaries: [] } })({ id: 'cov72b', page, selector, interaction });
}

function assertHigh(result) {
  assert.ok(result.chainConfidence >= 0.90, `Expected >= 0.90, got ${result.chainConfidence}: ${JSON.stringify(result.links)}`);
  for (const kind of ['UI', 'FORM', 'ENDPOINT', 'WEB_ACTION', 'SERVICE', 'REPOSITORY', 'TABLE']) {
    const link = result.links.find(l => l.kind === kind);
    assert.ok(link, `Missing ${kind} link`);
    assert.ok(link.confidence >= 0.90, `Expected ${kind} >= 0.90, got ${link.confidence} (${link.reasons.join(',')})`);
  }
}

function assertCapped(result, expectedReason) {
  assert.ok(result.chainConfidence <= 0.65, `Expected <= 0.65, got ${result.chainConfidence}: ${JSON.stringify(result.links)}`);
  if (expectedReason) {
    assert.ok(
      result.links.some(l => l.reasons.includes(expectedReason)),
      `Expected reason ${expectedReason} in ${JSON.stringify(result.links.map(l => ({ kind: l.kind, reasons: l.reasons })))}`
    );
  }
}

test('cov72b 1.7.3: PAGE_ROUTE_AMBIGUOUS is registered in public reason codes and emitted on Orders.cshtml vs Orders/Index.cshtml conflict', () => {
  assert.ok(PUBLIC_REASON_CODES.has('PAGE_ROUTE_AMBIGUOUS'));

  // Case A: Both conflicting pages contain #save
  const both = fixture({ file: 'Web/Pages/Orders/Index.cshtml', namespace: 'Demo.Pages.Orders' });
  both.set('Web/Pages/Orders.cshtml', '@page\n@model Demo.Pages.OrdersPageModel\n<form method="post"><button id="save" type="submit">Save</button></form>');
  both.set('Web/Pages/Orders.cshtml.cs', 'using Microsoft.AspNetCore.Mvc.RazorPages;namespace Demo.Pages;public class OrdersPageModel:PageModel{public void OnGet(){}public void OnPost(){}}');
  assertCapped(map(both, '/Orders'), 'PAGE_ROUTE_AMBIGUOUS');

  // Case B: Only one of the conflicting pages contains #save
  const singleUi = fixture({ file: 'Web/Pages/Orders/Index.cshtml', namespace: 'Demo.Pages.Orders' });
  singleUi.set('Web/Pages/Orders.cshtml', '@page\n@model Demo.Pages.OrdersPageModel\n<div>Other</div>');
  singleUi.set('Web/Pages/Orders.cshtml.cs', 'using Microsoft.AspNetCore.Mvc.RazorPages;namespace Demo.Pages;public class OrdersPageModel:PageModel{public void OnGet(){}public void OnPost(){}}');
  assertCapped(map(singleUi, '/Orders'), 'PAGE_ROUTE_AMBIGUOUS');

  // Case C: Direct HTTP entry on conflicting /Orders route
  assertCapped(map(both, '/Orders', 'POST /Orders', 'http'), 'PAGE_ROUTE_AMBIGUOUS');
});

test('cov72b 1.7.3 negative: Single Index.cshtml or Orders/Index.cshtml alone retains >= 0.90 chain confidence', () => {
  // Single Pages/Index.cshtml accessed at / and /Index
  const rootIndex = fixture({ file: 'Web/Pages/Index.cshtml', namespace: 'Demo.Pages' });
  assertHigh(map(rootIndex, '/'));
  assertHigh(map(rootIndex, '/Index'));

  // Single Pages/Orders/Index.cshtml accessed at /Orders and /Orders/Index
  const ordersIndex = fixture({ file: 'Web/Pages/Orders/Index.cshtml', namespace: 'Demo.Pages.Orders' });
  assertHigh(map(ordersIndex, '/Orders'));
  assertHigh(map(ordersIndex, '/Orders/Index'));
});

test('cov72b 2.5 positive: Non-routing Razor Pages authorization conventions retain >= 0.90 chain confidence', () => {
  const nonRoutingCalls = [
    'b.Services.AddRazorPages(o => o.Conventions.ConfigureFilter(new Microsoft.AspNetCore.Mvc.IgnoreAntiforgeryTokenAttribute()));',
    'b.Services.AddRazorPages(o => o.Conventions.AuthorizePage("/Orders/Index"));',
    'b.Services.AddRazorPages(o => o.Conventions.AuthorizePage("/Orders/Index", "AdminPolicy"));',
    'b.Services.AddRazorPages(o => o.Conventions.AuthorizeFolder("/Orders"));',
    'b.Services.AddRazorPages(o => o.Conventions.AuthorizeAreaPage("Admin", "/Orders/Index"));',
    'b.Services.AddRazorPages(o => o.Conventions.AuthorizeAreaFolder("Admin", "/Orders"));',
    'b.Services.AddRazorPages(o => o.Conventions.AllowAnonymousToPage("/Orders/Index"));',
    'b.Services.AddRazorPages(o => o.Conventions.AllowAnonymousToFolder("/Orders"));',
    'b.Services.AddRazorPages(o => o.Conventions.AllowAnonymousToAreaPage("Admin", "/Orders/Index"));',
    'b.Services.AddRazorPages(o => o.Conventions.AllowAnonymousToAreaFolder("Admin", "/Orders"));',
    'b.Services.AddRazorPages(o => { o.Conventions.AuthorizeFolder("/Orders"); o.Conventions.AllowAnonymousToPage("/Orders/Index"); });',
    'b.Services.AddRazorPages(o => o.Conventions.AuthorizeFolder("/Orders").AllowAnonymousToPage("/Orders/Index"));'
  ];
  for (const razorPagesCall of nonRoutingCalls) {
    assertHigh(map(fixture({ razorPagesCall })));
  }
});

test('cov72b 2.5 negative: Route-mutating and unknown Razor Pages conventions remain capped <= 0.65', () => {
  // AddPageRoute
  assertCapped(
    map(fixture({ razorPagesCall: 'b.Services.AddRazorPages(o => o.Conventions.AddPageRoute("/Orders/Index", "/custom"));' })),
    'RAZOR_PAGE_ROUTE_CONVENTION_UNVERIFIED'
  );
  // AddAreaPageRoute
  assertCapped(
    map(fixture({ razorPagesCall: 'b.Services.AddRazorPages(o => o.Conventions.AddAreaPageRoute("Admin", "/Orders/Index", "/custom"));' })),
    'RAZOR_PAGE_ROUTE_CONVENTION_UNVERIFIED'
  );
  // AddFolderRouteModelConvention & AddPageRouteModelConvention
  assertCapped(
    map(fixture({ razorPagesCall: 'b.Services.AddRazorPages(o => o.Conventions.AddFolderRouteModelConvention("/Orders", m => {}));' })),
    'RAZOR_PAGE_ROUTE_CONVENTION_UNVERIFIED'
  );
  assertCapped(
    map(fixture({ razorPagesCall: 'b.Services.AddRazorPages(o => o.Conventions.AddPageRouteModelConvention("/Orders/Index", m => {}));' })),
    'RAZOR_PAGE_ROUTE_CONVENTION_UNVERIFIED'
  );
  // Custom IPageRouteModelConvention
  assertCapped(
    map(fixture({ programExtra: 'public class CustomRouteConvention : Microsoft.AspNetCore.Mvc.ApplicationModels.IPageRouteModelConvention { public void Apply(Microsoft.AspNetCore.Mvc.ApplicationModels.PageRouteModel model) {} }' })),
    'RAZOR_PAGE_ROUTE_CONVENTION_UNVERIFIED'
  );
  // RootDirectory change
  assertCapped(
    map(fixture({ razorPagesCall: 'b.Services.AddRazorPages(o => o.RootDirectory = "/CustomPages");' })),
    'RAZOR_PAGE_ROOT_UNVERIFIED'
  );
  // Unknown Conventions.X (fail-closed whitelist)
  assertCapped(
    map(fixture({ razorPagesCall: 'b.Services.AddRazorPages(o => o.Conventions.CustomConvention("/Orders/Index"));' })),
    'RAZOR_PAGE_ROUTE_CONVENTION_UNVERIFIED'
  );
  // AuthorizePage + AddPageRoute together (statement block & fluent chain)
  assertCapped(
    map(fixture({ razorPagesCall: 'b.Services.AddRazorPages(o => { o.Conventions.AuthorizePage("/Orders/Index"); o.Conventions.AddPageRoute("/Orders/Index", "/alias"); });' })),
    'RAZOR_PAGE_ROUTE_CONVENTION_UNVERIFIED'
  );
  assertCapped(
    map(fixture({ razorPagesCall: 'b.Services.AddRazorPages(o => o.Conventions.AuthorizePage("/Orders/Index").AddPageRoute("/Orders/Index", "/alias"));' })),
    'RAZOR_PAGE_ROUTE_CONVENTION_UNVERIFIED'
  );
});
