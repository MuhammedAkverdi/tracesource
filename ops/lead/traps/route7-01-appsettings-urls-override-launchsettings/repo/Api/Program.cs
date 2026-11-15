using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddCors(options => {
    options.AddDefaultPolicy(p => p.WithOrigins("http://localhost:5000").AllowAnyMethod().AllowAnyHeader());
});
builder.Services.AddControllers();
var app = builder.Build();
app.UseCors();
app.MapControllers();
app.Run();
