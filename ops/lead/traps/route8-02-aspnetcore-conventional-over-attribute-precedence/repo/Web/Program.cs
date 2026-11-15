var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
var app = builder.Build();

app.UseRouting();

// Literal conventional route "calc/special" has higher precedence in ASP.NET Core DFA routing
// than the parameterized attribute route "calc/{id}".
app.MapControllerRoute(
    name: "special",
    pattern: "calc/special",
    defaults: new { controller = "Special", action = "GetSpecial" });

app.MapControllers();
app.Run();
