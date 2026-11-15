using System;using Microsoft.AspNetCore.Builder;using Microsoft.Extensions.DependencyInjection;using App;
var b = WebApplication.CreateBuilder(args);
b.Services.AddControllersWithViews();
b.Services.AddScoped<IStore, FirstStore>();
_ = args.Length > 0 && b.Services.AddScoped<IStore, SecondStore>() != null;
var app = b.Build();
app.MapControllers();
app.Run();