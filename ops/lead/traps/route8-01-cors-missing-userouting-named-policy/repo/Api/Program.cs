var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllers();
builder.Services.AddCors(options =>
{
    options.AddPolicy("Custom", policy =>
    {
        policy.WithOrigins("http://localhost:3000")
              .AllowAnyMethod()
              .AllowAnyHeader();
    });
});
var app = builder.Build();

app.UseUrls("http://localhost:5000");

// Missing app.UseRouting() causes CorsMiddleware to run before endpoint routing;
// HttpContext.GetEndpoint() returns null, so [EnableCors("Custom")] on DataController is ignored!
app.UseCors();
app.MapControllers();
app.Run();
