using System.Collections.Generic;using Microsoft.AspNetCore.Builder;using Microsoft.Extensions.DependencyInjection;using App;
var b = WebApplication.CreateBuilder(args);
b.Services.AddControllersWithViews();
b.Services.AddKeyedScoped<IStore, FirstStore>(KeyedService.AnyKey);
var app = b.Build();
app.MapControllers();
app.Run();