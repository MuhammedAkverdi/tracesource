using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
var app = builder.Build();
for (var i = 0; i < 1; i++) {
    app.MapControllerRoute("dead", "custom-dead/{action}", new { controller = "Dead" });
}
app.MapDefaultControllerRoute();
app.Run();
