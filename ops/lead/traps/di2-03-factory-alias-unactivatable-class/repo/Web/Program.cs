using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;
using Web.Controllers;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
builder.Services.AddScoped<OtherStoreService>();
builder.Services.AddScoped<IStoreService>(sp => sp.GetRequiredService<OtherStoreService>());

var app = builder.Build();
app.MapControllerRoute(
    name: "default",
    pattern: "{controller=Store}/{action=Index}/{id?}");
app.Run();
