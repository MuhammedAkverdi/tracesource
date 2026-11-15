var b = WebApplication.CreateBuilder(args);
b.Services.AddControllersWithViews();
var app = b.Build();
app.MapDefaultControllerRoute();
