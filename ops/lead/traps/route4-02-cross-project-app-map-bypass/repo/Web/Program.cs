var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
var app = builder.Build();
app.UseRouting();
app.Map("/api", branch => {
    // Just a local middleware branch
});
app.MapDefaultControllerRoute();
app.Run();
