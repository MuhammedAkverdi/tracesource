using Microsoft.AspNetCore.Builder;using Microsoft.Extensions.DependencyInjection;using Microsoft.Extensions.DependencyInjection.Extensions;using App;
var b = WebApplication.CreateBuilder(args);
b.Services.AddControllersWithViews();
b.Services.AddKeyedScoped<IStore, FirstStore>("k");
b.Services.Replace(ServiceDescriptor.KeyedScoped<IStore, SecondStore>("k"));
b.Services.RemoveAllKeyed<IStore>("k");
var app = b.Build();
app.MapControllers();
app.Run();