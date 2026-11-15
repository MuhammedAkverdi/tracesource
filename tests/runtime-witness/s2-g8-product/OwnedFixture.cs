extern alias G8Host;
using System.Diagnostics;
using System.IO;
using Microsoft.AspNetCore.Builder;
using Microsoft.AspNetCore.Connections;
using Microsoft.AspNetCore.Hosting;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Http;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.Mvc.ViewFeatures.Buffers;
using Microsoft.Extensions.DependencyInjection;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.Logging;
using G8Host::Trace.ReceivingRequestSpike;
using G8Host::Trace.RuntimeWitness.CompilerSpike;
using G8Host::Trace.RuntimeWitness.G8ResponseSpike;

internal sealed class OwnedFixture : IAsyncDisposable
{
    readonly NativeParserAuthority native;
    readonly ILoggerFactory logging;
    readonly ReceivingRequestRuntime receiver;
    readonly WebApplication app;
    readonly ServiceProvider rendering;
    readonly IServiceScope pool;
    readonly string image;
    int renderReturned, completionCallbacks;
    string renderFailure = "NONE";
    readonly System.Collections.Concurrent.ConcurrentQueue<object> serverEvents = new();
    long? responseLength, responseWritten;
    bool? abortedAtCompletion, abortedBeforeRender, abortedAfterRender;
    internal object CompletionDiagnostic {
        get {
            // Fixture-only observation of the existing native retirement bits.
            // No request/body/header values are serialized or used as evidence.
            const System.Reflection.BindingFlags flags = System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance;
            var type = receiver.GetType();
            lock (type.GetField("sync", flags)!.GetValue(receiver)!) {
                var rows = (System.Collections.IEnumerable)type.GetField("retained", flags)!.GetValue(receiver)!;
                var faults = new List<uint>();
                foreach (var row in rows) faults.Add((uint)row.GetType().GetField("FaultFlags", flags)!.GetValue(row)!);
                return new { renderReturned, completionCallbacks, renderFailure, responseLength, responseWritten, abortedBeforeRender, abortedAfterRender, abortedAtCompletion, serverEvents = serverEvents.ToArray(), native = receiver.Snapshot().Select(r => new { state = r.State.ToString(), r.Outcome }), faultFlags = faults };
            }
        }
    }
    internal OwnedRazorSourceRegistration Source { get; }
    internal Uri Address { get; private set; } = null!;
    OwnedFixture(string root, string nativePath)
    {
        native = new(nativePath); logging = LoggerFactory.Create(b => b.AddProvider(new FixtureLog(serverEvents)).SetMinimumLevel(LogLevel.Debug)); receiver = new(native, logging);
        // A fixed host compiler input, not a customer template snapshot file.
        var ownedImports = Path.Combine(root, "TraceOwned"); Directory.CreateDirectory(ownedImports);
        File.WriteAllText(Path.Combine(ownedImports, "Imports.cshtml"), "@inherits Microsoft.AspNetCore.Mvc.Razor.RazorPage<object>\n", new System.Text.UTF8Encoding(false));
        image = Path.Combine(Path.GetTempPath(), "trace-g8-owned-image-" + Guid.NewGuid().ToString("N") + ".dll");
        Source = OwnedRazorSourceRegistration.Open(receiver, root, "/Web/Views/Owned.cshtml", ["/TraceOwned/Imports.cshtml"], image);
        var builder = WebApplication.CreateSlimBuilder(); builder.Logging.ClearProviders();
        builder.Logging.AddProvider(new FixtureLog(serverEvents));
        builder.Logging.SetMinimumLevel(LogLevel.Debug);
        builder.WebHost.ConfigureKestrel(o => o.Listen(System.Net.IPAddress.Loopback, 0));
        builder.Services.AddMvc(); builder.Services.RemoveAll<IConnectionListenerFactory>(); builder.Services.AddSingleton(receiver.TransportFactory);
        var descriptor = builder.Services.Last(d => d.ServiceType == typeof(IServer)); builder.Services.Remove(descriptor);
        builder.Services.AddSingleton<IServer>(sp => new Server((IServer)(descriptor.ImplementationFactory?.Invoke(sp) ??
            ActivatorUtilities.CreateInstance(sp, descriptor.ImplementationType!)), receiver));
        app = builder.Build(); pool = app.Services.CreateScope();
        var services = new ServiceCollection(); services.AddLogging(); services.AddSingleton(new DiagnosticListener("G8OwnedProduct"));
        services.AddSingleton<DiagnosticSource>(sp => sp.GetRequiredService<DiagnosticListener>()); services.AddMvc();
        services.AddSingleton<IViewBufferScope>(new OwnedMvcBufferTree.BufferScope(pool.ServiceProvider.GetRequiredService<IViewBufferScope>()));
        rendering = services.BuildServiceProvider();
        app.Run(async http => {
            if (http.Request.Path != "/owned") { http.Response.StatusCode = 404; return; }
            http.Response.OnCompleted(() => {
                responseLength = http.Response.ContentLength;
                const System.Reflection.BindingFlags flags = System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance;
                var protocol = G8Host::Trace.ReceivingRequestSpike.NativeParserAuthority.Protocol;
                responseWritten = (long?)protocol.GetField("_responseBytesWritten", flags)!.GetValue(http.Features);
                abortedAtCompletion = (bool?)protocol.GetField("_connectionAborted", flags)!.GetValue(http.Features);
                Interlocked.Increment(ref completionCallbacks); return Task.CompletedTask;
            });
            http.RequestServices = rendering;
            abortedBeforeRender = IsAborted(http);
            try { await Source.RenderAsync(http); abortedAfterRender = IsAborted(http); Interlocked.Increment(ref renderReturned); }
            catch (Exception error) { renderFailure = error.GetType().Name; throw; }
        });
    }
    static bool? IsAborted(HttpContext http) => (bool?)NativeParserAuthority.Protocol.GetField("_connectionAborted",
        System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance)!.GetValue(http.Features);
    internal static async Task<OwnedFixture> OpenAsync(string root, string native)
    {
        var fixture = new OwnedFixture(root, native);
        try {
            await fixture.app.StartAsync();
            fixture.Address = new Uri(fixture.app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single() + "/owned");
            return fixture;
        } catch { await fixture.DisposeAsync(); throw; }
    }
    public async ValueTask DisposeAsync()
    {
        try { await app.StopAsync(); } finally { await app.DisposeAsync(); rendering.Dispose(); pool.Dispose(); Source.Dispose(); receiver.Dispose(); logging.Dispose(); native.Dispose(); File.Delete(image); }
    }
    sealed class Server(IServer inner, ReceivingRequestRuntime receiver) : IServer
    {
        public IFeatureCollection Features => inner.Features;
        public Task StartAsync<T>(IHttpApplication<T> app, CancellationToken token) where T : notnull => inner.StartAsync(receiver.Wrap(app), token);
        public Task StopAsync(CancellationToken token) => inner.StopAsync(token);
        public void Dispose() => inner.Dispose();
    }
    sealed class FixtureLog(System.Collections.Concurrent.ConcurrentQueue<object> events) : ILoggerProvider
    {
        public ILogger CreateLogger(string categoryName) => new Sink(events, categoryName.StartsWith("Microsoft.AspNetCore.Server.Kestrel", StringComparison.Ordinal),
            categoryName.Contains("Transport.Sockets", StringComparison.Ordinal) ? "SOCKET" : "HTTP");
        public void Dispose() { }
        sealed class Sink(System.Collections.Concurrent.ConcurrentQueue<object> events, bool kestrel, string layer) : ILogger
        {
            public IDisposable? BeginScope<TState>(TState state) where TState : notnull => null;
            public bool IsEnabled(LogLevel level) => kestrel && level >= LogLevel.Debug;
            public void Log<TState>(LogLevel level, EventId id, TState state, Exception? exception, Func<TState, Exception?, string> formatter)
            { if (IsEnabled(level) && events.Count < 64) events.Enqueue(new { layer, eventId = id.Id,
                eventName = id.Name is "ConnectionStart" or "ConnectionStop" or "ConnectionDisconnect" or "ConnectionKeepAlive" or
                    "ConnectionReadFin" or "ConnectionWriteFin" or "ApplicationError" or "ConnectionError" or
                    "ConnectionAccepted" or "ConnectionClosed" or "RequestProcessingError" ? id.Name : "UNCLASSIFIED",
                exception = exception?.GetType().Name,
                lengthMismatch = exception?.Message.StartsWith("Response Content-Length mismatch", StringComparison.Ordinal) == true }); }
        }
    }
}
