using Microsoft.AspNetCore.Mvc;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllers();
builder.Services.AddCors(options => options.AddDefaultPolicy(p => p.WithOrigins("http://localhost:5000/").AllowAnyMethod().AllowAnyHeader()));
var app = builder.Build();
app.UseRouting();
app.UseCors();
app.MapControllers();
app.Run();
