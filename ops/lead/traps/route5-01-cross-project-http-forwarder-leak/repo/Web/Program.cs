using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Http;
using Microsoft.Extensions.DependencyInjection;
using Yarp.ReverseProxy.Forwarder;

var builder = WebApplication.CreateBuilder(args);
builder.Services.AddControllersWithViews();
builder.Services.AddHttpForwarder();

var app = builder.Build();
app.UseRouting();
app.MapControllers();

app.Map("/specific-proxy", async (HttpContext ctx, IHttpForwarder forwarder) => {
    await forwarder.SendAsync(ctx, "http://localhost:5001", HttpMessageInvoker.Empty);
});

app.Run();
