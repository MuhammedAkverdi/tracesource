var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
var app = builder.Build();

app.UseUrls("http://localhost:3000");

app.UseRouting();
app.MapDefaultControllerRoute();
app.Run();
