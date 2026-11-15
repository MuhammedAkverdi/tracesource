using Sube.Domain;
using Asp.Versioning;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllers();
builder.Services.AddApiVersioning(o => { o.DefaultApiVersion = new ApiVersion(1, 0); o.ApiVersionReader = new UrlSegmentApiVersionReader(); }).AddMvc();
builder.Services.AddSubeCore();
var app = builder.Build();
app.MapControllers();
app.Run();
