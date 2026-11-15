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

// Explicit UseRouting called AFTER UseCors:
// CorsMiddleware executes before EndpointRoutingMiddleware, so HttpContext.GetEndpoint() is null.
// The [EnableCors("Custom")] attribute on DataController cannot be read and preflight fails closed.
app.UseCors();
app.UseRouting();
app.MapControllers();
app.Run();
