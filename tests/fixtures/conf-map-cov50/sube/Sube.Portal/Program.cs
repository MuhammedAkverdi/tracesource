using Sube.Portal.Clients;
using Refit;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
builder.Services.AddTransient<PortalHeaderHandler>();
builder.Services.AddScoped<GiseGateway>();
builder.Services.AddRefitClient<IGiseApi>().ConfigureHttpClient(c =>
    c.BaseAddress = new Uri(builder.Configuration["GiseApi:BaseUrl"] ?? "https://gise-api.invalid"))
    .AddHttpMessageHandler<PortalHeaderHandler>();
builder.Services.AddHttpClient<HistoryClient>(c => c.BaseAddress = new Uri(builder.Configuration["GiseApi:BaseUrl"] ?? "https://gise-api.invalid"));
builder.Services.AddHttpClient<KumbaraDetailClient>(c => c.BaseAddress = new Uri(builder.Configuration["GiseApi:BaseUrl"] ?? "https://gise-api.invalid"));
var app = builder.Build();
app.UseStaticFiles();
app.UseRouting();
app.MapControllers();
app.MapControllerRoute("areas", "{area:exists}/{controller=Gise}/{action=Index}/{id?}");
app.Run();
