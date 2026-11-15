var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
var app = builder.Build();
app.MapDefaultControllerRoute();
app.MapControllerRoute("a", "Home/Next", new { controller = "Home", action = "Next" });
app.MapControllerRoute("b", "Home/Next", new { controller = "Other", action = "Next" });
app.Run();