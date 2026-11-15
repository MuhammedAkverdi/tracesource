using Bank.Web.Services;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddControllersWithViews();

builder.Services.AddHttpClient<IBankApiClient, BankApiClient>((sp, client) =>
{
    var config = sp.GetRequiredService<IConfiguration>();
    var baseUrl = config["BankApi:BaseUrl"] ?? "http://127.0.0.1:5188";
    client.BaseAddress = new Uri(baseUrl);
});

var app = builder.Build();

app.UseStaticFiles();
app.UseRouting();

// Yalnızca Attribute Route mapping (konvansiyonel 0; D-039)
app.MapControllers();

app.Run();
