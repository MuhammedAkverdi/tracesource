using Sikayet.Web;
using Microsoft.Extensions.Options;
using Refit;
var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
builder.Services.Configure<RegistrationOptions>(builder.Configuration.GetSection("Registration"));
builder.Services.AddRefitClient<ITaleplerClient>().ConfigureHttpClient(c => c.BaseAddress = new Uri("http://127.0.0.1:7311"));
builder.Services.AddHttpClient("sikayet", c => c.BaseAddress = new Uri("http://127.0.0.1:7311"));
builder.Services.AddScoped<AttachmentClient>();
builder.Services.AddScoped<StandardRegistration>();
builder.Services.AddScoped<PriorityRegistration>();
builder.Services.AddScoped<IRegistrationClient>(sp => sp.GetRequiredService<IOptions<RegistrationOptions>>().Value.Priority
    ? sp.GetRequiredService<PriorityRegistration>() : sp.GetRequiredService<StandardRegistration>());
var app = builder.Build();
app.UseStaticFiles();
app.MapControllers();
app.Run();
