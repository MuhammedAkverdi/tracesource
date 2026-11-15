using Microsoft.AspNetCore.Builder;
using Microsoft.Extensions.DependencyInjection;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddCors(options => {
    options.AddPolicy("MySpecialPolicy", policy => policy.WithOrigins("http://localhost:5000"));
});
builder.Services.AddControllers();

var app = builder.Build();
app.UseRouting();
app.UseCors();
app.MapControllers();
app.Run();
