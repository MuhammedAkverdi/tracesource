var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews()
    .ConfigureApplicationPartManager(apm => apm.ApplicationParts.Clear());
var app = builder.Build();
app.MapControllers();
app.Run();
