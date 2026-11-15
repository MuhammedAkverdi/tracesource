using Asp.Versioning;
using Sikayet.Application;
using Sikayet.Infrastructure;
using MediatR;
using Microsoft.EntityFrameworkCore;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllers();
builder.Services.AddApiVersioning(o => o.ApiVersionReader = new UrlSegmentApiVersionReader()).AddMvc();
builder.Services.AddDbContext<TalepContext>(o => o.UseSqlServer(builder.Configuration.GetConnectionString("Fixture")));
builder.Services.AddScoped<ITalepRepository, TalepRepository>();
builder.Services.AddMediatR(c => {
    c.RegisterServicesFromAssemblyContaining<ReadTalepler>();
    c.AddOpenBehavior(typeof(ValidationBehavior<,>));
});
// Deliberately retain both registrations: the blind case must not choose a handler by name.
builder.Services.AddTransient<IRequestHandler<EscalateTalep, int>, FirstEscalationHandler>();
builder.Services.AddTransient<IRequestHandler<EscalateTalep, int>, SecondEscalationHandler>();
var app = builder.Build();
app.MapControllers();
app.Run();
