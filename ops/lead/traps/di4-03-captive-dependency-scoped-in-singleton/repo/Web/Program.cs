using Microsoft.AspNetCore.Mvc;
using Web.Controllers;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
builder.Services.AddScoped<IScopedService, ScopedService>();
builder.Services.AddSingleton<IStoreService, BrokenStoreService>();

var app = builder.Build();
app.UseRouting();
app.MapControllerRoute(name: "default", pattern: "{controller=Store}/{action=Index}/{id?}");
app.Run();
