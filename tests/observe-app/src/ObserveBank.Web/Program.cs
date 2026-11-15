using ObserveBank.Web.Services;

var builder = WebApplication.CreateBuilder(args);

builder.Services.AddControllersWithViews();
builder.Services.AddHttpClient<IBankGatewayClient, BankGatewayClient>(client =>
{
    var baseUrl = builder.Configuration["BankApi:BaseUrl"] ?? "http://127.0.0.1:5192";
    client.BaseAddress = new Uri(baseUrl);
});

var app = builder.Build();

app.UseStaticFiles();
app.UseRouting();
app.MapControllers();

app.Run();
