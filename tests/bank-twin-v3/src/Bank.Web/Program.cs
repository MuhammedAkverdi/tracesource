using Bank.Web.Services;
using Refit;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddControllersWithViews()
    .AddApplicationPart(typeof(Bank.Core.Controllers.BaseController).Assembly);

builder.Services.AddRefitClient<IBankApi>()
    .ConfigureHttpClient(client =>
    {
        var baseUrl = builder.Configuration["BankApi:BaseUrl"] ?? "http://127.0.0.1:5188";
        client.BaseAddress = new Uri(baseUrl);
    });

builder.Services.AddScoped<Bank.Core.Services.IAccountSummaryProvider, AccountSummaryProvider>();

var app = builder.Build();

app.UseStaticFiles();

var coreAssembly = typeof(Bank.Core.Controllers.BaseController).Assembly;
app.UseStaticFiles(new StaticFileOptions
{
    FileProvider = new Microsoft.Extensions.FileProviders.EmbeddedFileProvider(coreAssembly, "Bank.Core.wwwroot"),
    RequestPath = "/_content/Bank.Core"
});

app.UseRouting();

// Yalnızca Attribute Route mapping (konvansiyonel 0; D-039)
app.MapControllers();

app.Run();
