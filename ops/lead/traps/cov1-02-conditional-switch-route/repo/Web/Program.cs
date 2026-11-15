var b = WebApplication.CreateBuilder(args);
b.Services.AddControllersWithViews();
var app = b.Build();
switch (args.Length) {
    case 999:
        app.MapControllerRoute("default", "{controller=Dock}/{action=Index}/{id?}");
        break;
}
