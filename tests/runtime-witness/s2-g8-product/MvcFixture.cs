extern alias G8Host;
using System.IO;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Connections;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.Mvc;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;
using G8Host::Trace.ReceivingRequestSpike;
using G8Host::Trace.RuntimeWitness.G8ResponseSpike;

// A real MVC ViewResult, emitter and native receiver, consumed by the product
// provider. No receipt factory or authority double is used by the fixture.
internal sealed class MvcFixture : IAsyncDisposable
{
    readonly NativeParserAuthority native;
    readonly ILoggerFactory logging;
    readonly ReceivingRequestRuntime receiver;
    readonly WebApplication app;
    readonly string output;
    internal OwnedMvcRazorRegistration Source { get; }
    internal Uri Address { get; private set; } = null!;
    MvcFixture(string root, string path)
    {
        native = new(path); logging = LoggerFactory.Create(_ => {}); receiver = new(native, logging);
        output = Path.Combine(Path.GetTempPath(), "trace-g8-mvc-product-" + Guid.NewGuid().ToString("N")); Directory.CreateDirectory(output);
        Source = OwnedMvcRazorRegistration.Open(receiver,
            [new(root, "/Web/Views/Owned.cshtml", ["/TraceOwned/Imports.cshtml"])], [], output);
        var builder = WebApplication.CreateBuilder(); builder.Logging.ClearProviders();
        builder.WebHost.ConfigureKestrel(o => o.Listen(System.Net.IPAddress.Loopback, 0));
        builder.Services.AddControllersWithViews().AddApplicationPart(typeof(G8FixtureController).Assembly);
        Source.ConfigureServices(builder.Services);
        builder.Services.RemoveAll<IConnectionListenerFactory>(); builder.Services.AddSingleton(receiver.TransportFactory);
        var descriptor = builder.Services.Last(d => d.ServiceType == typeof(IServer)); builder.Services.Remove(descriptor);
        builder.Services.AddSingleton<IServer>(p => new Server((IServer)(descriptor.ImplementationFactory?.Invoke(p) ??
            ActivatorUtilities.CreateInstance(p, descriptor.ImplementationType!)), receiver));
        app = builder.Build(); app.MapControllers();
    }
    internal static async Task<MvcFixture> OpenAsync(string root, string path)
    {
        var fixture = new MvcFixture(root, path);
        try {
            await fixture.app.StartAsync();
            fixture.Address = new(fixture.app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single() + "/owned");
            return fixture;
        } catch { await fixture.DisposeAsync(); throw; }
    }
    public async ValueTask DisposeAsync()
    {
        try { await app.StopAsync(); } finally {
            await app.DisposeAsync(); Source.Dispose(); receiver.Dispose(); logging.Dispose(); native.Dispose();
            foreach (var file in Directory.GetFiles(output)) File.Delete(file); Directory.Delete(output);
        }
    }
    sealed class Server(IServer inner, ReceivingRequestRuntime receiver) : IServer
    {
        public IFeatureCollection Features => inner.Features;
        public Task StartAsync<T>(IHttpApplication<T> app, CancellationToken token) where T : notnull => inner.StartAsync(receiver.Wrap(app), token);
        public Task StopAsync(CancellationToken token) => inner.StopAsync(token);
        public void Dispose() => inner.Dispose();
    }
}
public sealed class G8FixtureController : Controller
{
    [HttpGet("/owned")] public IActionResult Owned() => View("/Web/Views/Owned.cshtml");
}
