using Microsoft.EntityFrameworkCore;
using ObserveBank.Api.Data;
using ObserveBank.Api.Services;

var builder = WebApplication.CreateBuilder(args);

var dbPath = builder.Configuration["BankDb:SqlitePath"]
    ?? Path.Combine(AppContext.BaseDirectory, "observe-bank.db");

builder.Services.AddDbContext<BankDbContext>(options =>
{
    options.UseSqlite($"Data Source={dbPath}");
});

builder.Services.AddScoped<IBankLedgerService, BankLedgerService>();
builder.Services.AddControllers();

var app = builder.Build();

using (var scope = app.Services.CreateScope())
{
    var db = scope.ServiceProvider.GetRequiredService<BankDbContext>();
    BankDbSeeder.EnsureSeeded(db);
}

app.UseRouting();
app.MapControllers();

app.Run();
