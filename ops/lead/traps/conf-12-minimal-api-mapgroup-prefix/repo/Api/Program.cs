using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
var builder = WebApplication.CreateBuilder(args);
var app = builder.Build();
var v1 = app.MapGroup("/api/v1");
v1.MapGet("/health", () => Results.Ok("V1 Healthy"));
var v2 = app.MapGroup("/api/v2");
v2.MapGet("/health", () => Results.Ok("V2 Healthy"));
app.Run();