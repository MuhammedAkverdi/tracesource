using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
var builder = WebApplication.CreateBuilder(args);
var app = builder.Build();
var v1 = app.MapGroup("/api/v1");
var secure = v1.MapGroup("/secure");
secure.MapPost("/purge", () => Results.Ok());
app.Run();