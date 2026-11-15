var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
var app = builder.Build();

app.UseRouting();

// First conventional route: registered first -> Order = 1
app.MapControllerRoute(
    name: "generic",
    pattern: "calc/{id}",
    defaults: new { controller = "Generic", action = "GetById" });

// Second conventional route: registered second -> Order = 2
// Although "calc/special" has a literal segment which would have higher precedence in PrecedenceComparer,
// OrderComparer compares Order before PrecedenceComparer (1 < 2).
// Therefore, the first route wins and SpecialController.GetSpecial is never reached.
app.MapControllerRoute(
    name: "special",
    pattern: "calc/special",
    defaults: new { controller = "Special", action = "GetSpecial" });

app.MapControllers();
app.Run();
