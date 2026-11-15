using System.Collections.Concurrent;
using System.Diagnostics;
using System.Reflection;
using System.IO.Pipelines;
using System.Security.Cryptography;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using Microsoft.AspNetCore.Connections;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.AspNetCore.Mvc;
using Microsoft.AspNetCore.Mvc.Abstractions;
using Microsoft.AspNetCore.Mvc.Razor;
using Microsoft.AspNetCore.Mvc.Rendering;
using Microsoft.AspNetCore.Mvc.ViewEngines;
using Microsoft.AspNetCore.Mvc.ViewFeatures;
using Microsoft.AspNetCore.Mvc.ViewFeatures.Buffers;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Trace.ReceivingRequestSpike;
using Trace.RuntimeWitness.CompilerFixture;
using Trace.RuntimeWitness.CompilerSpike;
using Trace.RuntimeWitness.G8ResponseSpike;

internal static partial class Program
{
    static int passed, failed;
    static readonly List<string> failures = [];
    static readonly List<object> profiles = [];
    static string? nativeSha256, fixtureSha256;
    static void Check(bool ok, string code) {
        if (ok) Interlocked.Increment(ref passed);
        else { Interlocked.Increment(ref failed); lock (failures) failures.Add(code); }
    }
    sealed class Server(IServer inner, ReceivingRequestRuntime receiver) : IServer
    {
        public IFeatureCollection Features => inner.Features;
        public Task StartAsync<T>(IHttpApplication<T> app, CancellationToken token) where T : notnull => inner.StartAsync(receiver.Wrap(app), token);
        public Task StopAsync(CancellationToken token) => inner.StopAsync(token);
        public void Dispose() => inner.Dispose();
    }
    sealed class Engine : IRazorViewEngine
    {
        public ViewEngineResult FindView(ActionContext c, string n, bool main) => ViewEngineResult.NotFound(n, []);
        public ViewEngineResult GetView(string? path, string n, bool main) => ViewEngineResult.NotFound(n, []);
        public RazorPageResult FindPage(ActionContext c, string n) => new(n, []);
        public RazorPageResult GetPage(string? path, string n) => new(n, []);
        public string GetAbsolutePath(string? path, string? n) => n ?? "";
    }
    sealed class TempData : ITempDataProvider
    {
        public IDictionary<string, object> LoadTempData(HttpContext c) => new Dictionary<string, object>();
        public void SaveTempData(HttpContext c, IDictionary<string, object> values) { }
    }
    sealed class CompletedFlushWriter(PipeWriter inner) : PipeWriter
    {
        public override void Advance(int bytes) => inner.Advance(bytes);
        public override Memory<byte> GetMemory(int hint = 0) => inner.GetMemory(hint);
        public override Span<byte> GetSpan(int hint = 0) => inner.GetSpan(hint);
        public override void CancelPendingFlush() => inner.CancelPendingFlush();
        public override void Complete(Exception? error = null) => inner.Complete(error);
        public override async ValueTask<FlushResult> FlushAsync(CancellationToken cancellation = default)
        {
            var actual = await inner.FlushAsync(cancellation);
            return new(actual.IsCanceled, true);
        }
    }
    sealed class CompletedFlushBody(IHttpResponseBodyFeature inner) : IHttpResponseBodyFeature
    {
        public Stream Stream => inner.Stream;
        public PipeWriter Writer { get; } = new CompletedFlushWriter(inner.Writer);
        public void DisableBuffering() => inner.DisableBuffering();
        public Task StartAsync(CancellationToken cancellation = default) => inner.StartAsync(cancellation);
        public Task CompleteAsync() => inner.CompleteAsync();
        public Task SendFileAsync(string path, long offset, long? count, CancellationToken cancellation = default) => inner.SendFileAsync(path, offset, count, cancellation);
    }
    const string Expected = "<button>ş😀</button>";
    static async Task<(OwnedMvcBufferTree Tree, ReceivingMvcResponse Output)> Render(CompiledPage compiled, HttpContext http,
        ReceivingRequestRuntime receiver, bool foreign)
    {
        var page = compiled.Create();
        var tree = new OwnedMvcBufferTree(http);
        var output = new ReceivingMvcResponse(receiver, foreign ? new DefaultHttpContext() : http, tree);
        var view = new RazorView(new Engine(), http.RequestServices.GetRequiredService<IRazorPageActivator>(), [], page,
            HtmlEncoder.Default, http.RequestServices.GetRequiredService<DiagnosticListener>());
        var context = new ViewContext(new ActionContext(http, new Microsoft.AspNetCore.Routing.RouteData(), new ActionDescriptor()),
            view, page.ViewContext.ViewData, new TempDataDictionary(http, new TempData()), tree.Writer, new HtmlHelperOptions());
        try { await view.RenderAsync(context); } finally { tree.Dispose(); }
        return (tree, output);
    }
    static async Task<int> Child(string native, string profile)
    {
        using var authority = new NativeParserAuthority(native);
        using var logging = LoggerFactory.Create(_ => { });
        using var receiver = new ReceivingRequestRuntime(authority, logging);
        var built = FixtureCompiler.Build("@inherits Microsoft.AspNetCore.Mvc.Razor.RazorPage<object>\n" + Expected, viewPath: "/Views/G8Http.cshtml");
        string path = Path.Combine(Path.GetTempPath(), "trace-g8-http-" + Guid.NewGuid().ToString("N") + ".dll");
        File.WriteAllBytes(path, built.Image);
        try {
            using var binding = built.BuildOutput!.LoadPinned(path);
            var compiled = built with { Assembly = binding.Assembly, Type = binding.Assembly.GetType(built.Type.FullName!)!, Binding = binding };
            EmitterRuntime.Reset(); compiled.Register();
            var builder = WebApplication.CreateSlimBuilder(); builder.Logging.ClearProviders();
            builder.WebHost.ConfigureKestrel(o => o.Listen(System.Net.IPAddress.Loopback, 0));
            builder.Services.AddMvc(); builder.Services.RemoveAll<IConnectionListenerFactory>(); builder.Services.AddSingleton(receiver.TransportFactory);
            var descriptor = builder.Services.Last(d => d.ServiceType == typeof(IServer)); builder.Services.Remove(descriptor);
            builder.Services.AddSingleton<IServer>(sp => new Server((IServer)(descriptor.ImplementationFactory?.Invoke(sp) ??
                ActivatorUtilities.CreateInstance(sp, descriptor.ImplementationType!)), receiver));
            await using var app = builder.Build();
            using var pool = app.Services.CreateScope();
            var rendering = new ServiceCollection(); rendering.AddLogging(); rendering.AddSingleton(new DiagnosticListener("G8HttpFixture"));
            rendering.AddSingleton<DiagnosticSource>(sp => sp.GetRequiredService<DiagnosticListener>()); rendering.AddMvc();
            rendering.AddSingleton<IViewBufferScope>(new OwnedMvcBufferTree.BufferScope(pool.ServiceProvider.GetRequiredService<IViewBufferScope>()));
            using var services = rendering.BuildServiceProvider();
            using var ledger = new CompletedResponseLedger(receiver);
            using var bounded = new CompletedResponseLedger(receiver, 1);
            using var foreignReceiver = new ReceivingRequestRuntime(authority, logging);
            using var foreignLedger = new CompletedResponseLedger(foreignReceiver);
            var rows = new ConcurrentQueue<(string Mode, ReceivingMvcSnapshot Snapshot, bool TreeLive, CompletedResponseLedger.Ticket? Ticket)>();
            CompletedResponseLedger.Ticket? retainedTicket = null, boundedTicket = null, heldTicket = null;
            ReceivingMvcResponse? retired = null;
            OwnedMvcBufferTree? retiredTree = null;
            var started = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var release = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var axisStarted = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var axisRelease = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
            var axisTickets = new ConcurrentDictionary<string, CompletedResponseLedger.Ticket>();
            bool observedBeforeAbort = false;
            bool pendingBeforeAbort = false;
            string cleanTrace = "", cleanParent = "";
                app.Run(async http => {
                http.RequestServices = services;
                string mode = http.Request.Path.Value!;
                var rendered = await Render(compiled, http, receiver, mode == "/foreign");
                var tree = rendered.Tree; var output = rendered.Output;
                var features = http.Features;
                var body = features.Get<IHttpResponseBodyFeature>()!;
                var requestFeature = features.Get<IHttpRequestFeature>()!;
                var responseFeature = features.Get<IHttpResponseFeature>()!;
                if (mode == "/clean") {
                    var flags = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic;
                    var exact = NativeParserAuthority.Protocol.Assembly.GetType("Microsoft.AspNetCore.Server.Kestrel.Core.Internal.Http.Http1Connection`1", true)!
                        .MakeGenericType(NativeParserAuthority.HostingContext);
                    Check(features.GetType() == exact, "G8_HTTP1_EXACT_FEATURES");
                    Check(ReferenceEquals(body, features), "G8_HTTP1_EXACT_BODY");
                    Check(body.Writer.GetType().Name == "HttpResponsePipeWriter", "G8_HTTP1_EXACT_WRITER");
                    Check(NativeParserAuthority.Protocol.GetProperty("ResponseBodyPipeWriter", flags) != null, "G8_HTTP1_WRITER_PROPERTY");
                    Check(NativeParserAuthority.Protocol.GetProperty("Output", flags)?.GetValue(features)?.GetType().Name == "Http1OutputProducer", "G8_HTTP1_EXACT_OUTPUT");
                }
                if (mode == "/late") output = new ReceivingMvcResponse(receiver, http, tree);
                // Kestrel executes completion callbacks in reverse order. The
                // ledger observes first; this abort follows before DisposeContext.
                if (mode == "/completionabort") {
                    http.Response.ContentLength = Encoding.UTF8.GetByteCount(Expected);
                    http.RequestAborted = CancellationToken.None;
                    http.Response.OnCompleted(() => {
                        observedBeforeAbort = output.Read().State == "OBSERVED";
                        pendingBeforeAbort = ledger.Read(axisTickets[mode]).Code == "G8_COMPLETION_NATIVE_PENDING";
                        http.Abort();
                        return Task.CompletedTask;
                    });
                }
                var ticketLedger = mode == "/boundedfirst" ? bounded : ledger;
                var ticket = mode == "/latecompletion" ? null : ticketLedger.Register(output);
                if (mode.StartsWith("/axis", StringComparison.Ordinal) || mode == "/completionabort") {
                    if (ticket != null) axisTickets[mode] = ticket;
                    if (mode == "/axis-a") { axisStarted.TrySetResult(); await axisRelease.Task; }
                }
                if (mode != "/latecompletion") Check(ticket != null && ticketLedger.Read(ticket).State == "UNVERIFIED", "G8_COMPLETION_" + mode + "_NOT_EARLY_OBSERVED");
                if (mode == "/registerreplay") {
                    var duplicate = ledger.Register(output);
                    string rejected = profile == "clean" ? "G8_COMPLETION_REGISTRATION_REPLAY" : "G8_COMPLETION_OWNER_UNAVAILABLE";
                    Check(ledger.Read(ticket).Code == rejected && ledger.Read(duplicate).Code == rejected, "G8_COMPLETION_REPLAY_BOTH_REVOKED");
                }
                if (mode == "/foreignledger") {
                    var foreignTicket = foreignLedger.Register(output);
                    Check(foreignLedger.Read(foreignTicket).Code == "G8_COMPLETION_OWNER_UNAVAILABLE", "G8_COMPLETION_FOREIGN_RECEIVER_REJECTED");
                    Check(foreignLedger.Read(ticket).Code == "G8_COMPLETION_TICKET_UNAVAILABLE", "G8_COMPLETION_FOREIGN_TICKET_REJECTED");
                }
                if (mode == "/boundedfirst") boundedTicket = ticket;
                if (mode == "/boundednext") Check(bounded.Register(output) == null, "G8_COMPLETION_CAPACITY_NO_EVICTION");
                if (mode == "/features") ((DefaultHttpContext)http).Initialize(new FeatureCollection(features));
                if (mode == "/started") await http.Response.StartAsync();
                if (mode == "/startedflush") {
                    await http.Response.StartAsync(); await body.Writer.FlushAsync();
                    var flags = BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic;
                    Check(http.Response.HasStarted &&
                        (long)NativeParserAuthority.Protocol.GetField("_responseBytesWritten", flags)!.GetValue(features)! == 0 &&
                        (long)NativeParserAuthority.Protocol.GetProperty("UnflushedBytes", flags)!.GetValue(features)! == 0,
                        "G8_HTTP1_STARTED_ZERO_COUNTERS_FIXTURE");
                }
                if (mode == "/completedflush") features.Set<IHttpResponseBodyFeature>(new CompletedFlushBody(body));
                if (mode == "/encoded") http.Response.Headers.ContentEncoding = "gzip";
                if (mode == "/nobody") http.Response.StatusCode = 204;
                if (mode is "/length" or "/faultafter") http.Response.ContentLength = Encoding.UTF8.GetByteCount(Expected);
                if (mode == "/badlength") http.Response.ContentLength = Encoding.UTF8.GetByteCount(Expected) + 1;
                if (mode == "/responsefeature") features.Set<IHttpResponseFeature>(new HttpResponseFeature());
                if (mode == "/requestfeature") features.Set<IHttpRequestFeature>(new HttpRequestFeature { Method = "GET" });
                if (mode == "/prefix") await body.Writer.WriteAsync(new byte[] { (byte)'!' });
                if (mode == "/queuedprefix") { body.Writer.GetSpan(1)[0] = (byte)'!'; body.Writer.Advance(1); }
                if (mode == "/hold") { heldTicket = ticket; started.TrySetResult(); await release.Task; }
                if (mode == "/cancel") { using var cancelled = new CancellationTokenSource(); cancelled.Cancel(); await output.WriteAsync(cancelled.Token); }
                else await output.WriteAsync();
                if (mode == "/latecompletion") ticket = ledger.Register(output);
                if (mode == "/replay") await output.WriteAsync();
                if (mode == "/replace") http.Features.Set<IHttpResponseBodyFeature>(new StreamResponseBodyFeature(Stream.Null));
                if (mode == "/suffix") await body.Writer.WriteAsync(new byte[] { (byte)'!' });
                if (mode == "/queuedsuffix") { body.Writer.GetSpan(1)[0] = (byte)'!'; body.Writer.Advance(1); }
                if (mode == "/completedrestore") {
                    features.Set<IHttpResponseBodyFeature>(new CompletedFlushBody(body));
                    Check(output.Read() is { State: "UNVERIFIED", SourceByteLength: 0 }, "G8_HTTP1_REPLACED_BODY_NO_AUTHORITY");
                    features.Set(body);
                    Check(output.Read() is { State: "UNVERIFIED", SourceByteLength: 0 }, "G8_HTTP1_RESTORED_BODY_NO_REVIVAL");
                }
                if (mode == "/emptyflush") await body.Writer.FlushAsync();
                if (!mode.StartsWith("/axis", StringComparison.Ordinal) && mode != "/completionabort")
                    rows.Enqueue((mode, output.Read(), !tree.Read().Fault, ticket));
                if (mode == "/aftersnapshot") await body.Writer.WriteAsync(new byte[] { (byte)'!' });
                if (mode is "/responsefeature" or "/requestfeature") {
                    features.Set(requestFeature); features.Set(responseFeature);
                    Check(output.Read() is { State: "UNVERIFIED", SourceByteLength: 0 }, "G8_HTTP1_RESTORED_PROTOCOL_FEATURE_NO_REVIVAL");
                }
                if (mode == "/badlength") {
                    http.Response.ContentLength = null;
                    Check(output.Read() is { State: "UNVERIFIED", SourceByteLength: 0 }, "G8_HTTP1_RESTORED_LENGTH_NO_REVIVAL");
                }
                if (mode == "/completedflush") features.Set(body);
                if (mode == "/features") {
                    ((DefaultHttpContext)http).Initialize(features);
                    Check(tree.Read().Fault && output.Read().State == "UNVERIFIED", "G8_RECEIVE_RESTORED_FEATURES_NO_REVIVAL");
                }
                if (mode == "/clean") { retired = output; retiredTree = tree; retainedTicket = ticket; }
                if (mode == "/faultafter") throw new InvalidOperationException("G8_FIXTURE_REQUEST_FAULT");
            });
            await app.StartAsync();
            try {
                string address = app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single();
                using var client = new HttpClient(new SocketsHttpHandler { UseProxy = false, MaxConnectionsPerServer = 2 }) {
                    BaseAddress = new Uri(address), Timeout = TimeSpan.FromSeconds(15) };
                bool nativeAvailable = profile == "clean";
                int completedCount = 0;
                async Task AxisSend(string mode, string trace, string parent) {
                    using var message = new HttpRequestMessage(HttpMethod.Get, mode);
                    message.Headers.Add("traceparent", "00-" + trace + "-" + parent + "-01");
                    try {
                        using var received = await client.SendAsync(message);
                        byte[] bytes = await received.Content.ReadAsByteArrayAsync();
                        try { Check(Encoding.UTF8.GetString(bytes) == Expected, "G8_AXIS_CLIENT_BYTE_ORACLE"); }
                        finally { Array.Clear(bytes); }
                    } catch (HttpRequestException) when (mode == "/completionabort") { }
                }
                async Task WaitRetired(int count) {
                    var limit = Stopwatch.StartNew();
                    while (receiver.Snapshot().Count(r => r.State == ReceiveState.Completed) < count && limit.Elapsed < TimeSpan.FromSeconds(10))
                        await Task.Delay(1);
                    Check(receiver.Snapshot().Count(r => r.State == ReceiveState.Completed) >= count, "G8_AXIS_NATIVE_RETIRE_ORACLE");
                }
                if (nativeAvailable) {
                    string traceA = Guid.NewGuid().ToString("N"), traceB = Guid.NewGuid().ToString("N");
                    string parentA = "1111111111111111", parentB = "2222222222222222";
                    var first = AxisSend("/axis-a", traceA, parentA);
                    await axisStarted.Task.WaitAsync(TimeSpan.FromSeconds(10));
                    await AxisSend("/axis-b", traceB, parentB); await WaitRetired(1);
                    var ticketB = axisTickets["/axis-b"];
                    Check(ledger.ReadBoundEmitter(ticketB, traceA, parentA) is { State: "UNVERIFIED", Snapshot: null,
                        Code: "UNVERIFIED_RW_S2_CORRELATION_AXIS_MISMATCH" }, "G8_AXIS_CONCURRENT_A_CANNOT_BORROW_B_TICKET");
                    Check(ledger.ReadBoundEmitter(ticketB, traceB, parentB).State == "OBSERVED", "G8_AXIS_INDEPENDENT_B_PRESERVED");
                    axisRelease.TrySetResult(); await first; await WaitRetired(2);
                    var ticketA = axisTickets["/axis-a"];
                    Check(ledger.ReadBoundEmitter(ticketA, traceA, parentA).State == "OBSERVED", "G8_AXIS_A_SAME_NATIVE_OWNER_POSITIVE");
                    Check(ledger.ReadBoundEmitter(ticketA, traceB, parentB).State == "UNVERIFIED", "G8_AXIS_REVERSE_SUBSTITUTION_REJECTED");
                    Check(ledger.ReadBound(ticketA, traceA, parentB).State == "UNVERIFIED", "G8_AXIS_CROSSED_PARENT_REJECTED");
                    // The observer ran successfully, but the later actual
                    // protocol abort must revoke its retained emitter history.
                    await AxisSend("/completionabort", Guid.NewGuid().ToString("N"), "3333333333333333"); await WaitRetired(3);
                    var aborted = axisTickets["/completionabort"];
                    Check(observedBeforeAbort, "G8_COMPLETION_MANAGED_OBSERVATION_PRECEDES_ACTUAL_ABORT");
                    Check(pendingBeforeAbort, "G8_COMPLETION_CALLBACK_WITHOUT_NATIVE_DISPOSE_HAS_NO_AUTHORITY");
                    Check(ledger.ReadEmitter(aborted) is { State: "UNVERIFIED", Snapshot: null,
                        Code: "G8_COMPLETION_NATIVE_REQUEST_FAULT" }, "G8_COMPLETION_ABORT_AFTER_OBSERVATION_BEFORE_DISPOSE_REJECTED");
                    Check(ledger.ReadBoundEmitter(ticketA, traceA, parentA).State == "OBSERVED" &&
                        ledger.ReadBoundEmitter(ticketB, traceB, parentB).State == "OBSERVED", "G8_COMPLETION_ABORT_PRESERVES_INDEPENDENT_OWNERS");
                    foreach (var invalid in new[] { (Trace: (string)null!, Parent: (string)null!), ("", ""),
                        (new string('0', 32), parentB), (traceB, new string('0', 16)),
                        (traceB.ToUpperInvariant(), parentB), (traceB, "xyz"), (traceB + "0", parentB) })
                        Check(ledger.ReadBoundEmitter(ticketB, invalid.Item1, invalid.Item2) is { State: "UNVERIFIED", Snapshot: null }, "G8_AXIS_MALFORMED_IDENTITY_REJECTED");
                    await AxisSend("/axis-replay", traceA, parentA); await WaitRetired(4);
                    Check(ledger.ReadBoundEmitter(ticketA, traceA, parentA) is { State: "UNVERIFIED", Snapshot: null }, "G8_AXIS_LATE_REPLAY_REVOKES_ORIGINAL_BINDING");
                    Check(ledger.ReadBoundEmitter(axisTickets["/axis-replay"], traceA, parentA) is { State: "UNVERIFIED", Snapshot: null }, "G8_AXIS_REPLAY_CANNOT_PICK_NEW_TICKET");
                    Check(ledger.ReadBoundEmitter(ticketB, traceB, parentB).State == "OBSERVED", "G8_AXIS_REPLAY_PRESERVES_INDEPENDENT_B");
                    completedCount = 4;
                }
                async Task Verify(string mode) {
                    using var message = new HttpRequestMessage(mode == "head" ? HttpMethod.Head : HttpMethod.Get, "/" + mode);
                    string trace = Guid.NewGuid().ToString("N"), parent = Guid.NewGuid().ToString("N")[..16];
                    message.Headers.Add("traceparent", "00-" + trace + "-" + parent + "-01");
                    if (mode == "clean") { cleanTrace = trace; cleanParent = parent; }
                    using var received = await client.SendAsync(message);
                    received.EnsureSuccessStatusCode();
                    byte[] bytes = await received.Content.ReadAsByteArrayAsync();
                    try {
                        // Observe the existing receiver's actual Retire state.
                        // An outer IHttpApplication wrapper would change the
                        // certified Kestrel callsite and is deliberately absent.
                        if (nativeAvailable) {
                            int target = Interlocked.Increment(ref completedCount);
                            var limit = Stopwatch.StartNew();
                            while (receiver.Snapshot().Count(r => r.State == ReceiveState.Completed) < target && limit.Elapsed < TimeSpan.FromSeconds(10))
                                await Task.Delay(1);
                            Check(receiver.Snapshot().Count(r => r.State == ReceiveState.Completed) >= target, "G8_RECEIVE_" + mode + "_ACTUAL_RETIRE_COMPLETED");
                        }
                        Check(rows.TryDequeue(out var row) && row.Mode == "/" + mode, "G8_RECEIVE_" + mode + "_ACTUAL_ROW");
                        Check(row.TreeLive == (mode != "features"), "G8_RECEIVE_" + mode + "_SOURCE_TREE_SCOPE");
                        bool good = nativeAvailable && mode is "clean" or "hold" or "emptyflush" or "length" or "aftersnapshot" or "faultafter" or "foreignledger" or "boundedfirst" or "boundednext" or "latecompletion";
                        Check(good ? row.Snapshot is { State: "OBSERVED", Completed: true } :
                            row.Snapshot is { State: "UNVERIFIED", Completed: false, SourceByteLength: 0 }, "G8_RECEIVE_" + mode + "_STATE");
                        Check(row.Snapshot is { ProductCapability: "DISABLED", ParserLineage: "UNVERIFIED" }, "G8_RECEIVE_" + mode + "_NO_PARSER_PROMOTION");
                        string code = !nativeAvailable || mode == "foreign" ? "G8_NATIVE_RECEIVING_OWNER_MISSING" : mode switch {
                            "replay" => "G8_NATIVE_RECEIVING_WRITE_REPLAY", "replace" => "G8_RESPONSE_BINDING_CHANGED",
                            "late" => "G8_NATIVE_RECEIVING_RENDER_ALREADY_CLOSED", "features" => "G8_NATIVE_RECEIVING_OWNER_CHANGED",
                            "started" or "startedflush" or "prefix" or "queuedprefix" or "suffix" or "queuedsuffix" => "G8_HTTP1_RESPONSE_WINDOW_CHANGED",
                            "completedflush" or "responsefeature" or "requestfeature" => "G8_HTTP1_RESPONSE_PROFILE_UNSUPPORTED", "completedrestore" => "G8_RESPONSE_BINDING_CHANGED",
                            "head" or "nobody" or "encoded" or "badlength" => "G8_HTTP1_RESPONSE_SEMANTICS_UNSUPPORTED",
                            "cancel" => "G8_RESPONSE_WRITE_CANCELLED", _ => "G8_NATIVE_RECEIVING_MANAGED_WRITE_ONLY" };
                        if (nativeAvailable && mode == "registerreplay") code = "G8_COMPLETION_REGISTRATION_REPLAY";
                        Check(row.Snapshot?.Code == code, "G8_RECEIVE_" + mode + "_EXACT_CODE_" + row.Snapshot?.Code);
                        bool wrote = nativeAvailable && mode is "clean" or "hold" or "replace" or "replay" or "suffix" or "queuedsuffix" or "completedrestore" or "emptyflush" or "length" or "aftersnapshot" or "faultafter" or "foreignledger" or "boundedfirst" or "boundednext" or "latecompletion";
                        string oracle = (wrote ? Expected : "") + (mode is "prefix" or "queuedprefix" or "suffix" or "queuedsuffix" or "aftersnapshot" ? "!" : "");
                        Check(Encoding.UTF8.GetString(bytes) == oracle, "G8_RECEIVE_" + mode + "_CLIENT_ORACLE");
                        if (good) Check(row.Snapshot!.SourceByteLength == bytes.LongLength - (mode == "aftersnapshot" ? 1 : 0), "G8_RECEIVE_" + mode + "_BYTE_LENGTH");
                        var history = (mode == "boundedfirst" ? bounded : ledger).Read(row.Ticket);
                        bool historicalGood = good && mode is not "aftersnapshot" and not "faultafter" and not "latecompletion";
                        Check(historicalGood ? history is { State: "OBSERVED", NativeCompleted: true, SourceByteLength: > 0 } :
                            history is { State: "UNVERIFIED", NativeCompleted: false, SourceByteLength: 0 }, "G8_COMPLETION_" + mode + "_RETIRED_STATE");
                        Check(history is { ProductCapability: "DISABLED", ParserLineage: "UNVERIFIED", SourceClosure: "UNVERIFIED" }, "G8_COMPLETION_" + mode + "_NO_PROMOTION");
                        if (nativeAvailable && mode == "aftersnapshot") Check(history.Code == "G8_HTTP1_RESPONSE_WINDOW_CHANGED", "G8_COMPLETION_LATE_SUFFIX_REJECTED");
                        if (nativeAvailable && mode == "faultafter") Check(history.Code == "G8_COMPLETION_NATIVE_REQUEST_FAULT", "G8_COMPLETION_NATIVE_FAULT_REJECTED");
                        if (nativeAvailable && mode == "latecompletion") Check(history.Code == "G8_COMPLETION_REGISTRATION_TOO_LATE", "G8_COMPLETION_LATE_REGISTRATION_REJECTED");
                    } finally { Array.Clear(bytes); }
                }
                await Verify("clean");
                if (nativeAvailable) Check(ledger.Read(retainedTicket) is { State: "OBSERVED", NativeCompleted: true }, "G8_COMPLETION_RETIRED_CONTEXT_HISTORY_RETAINED");
                if (nativeAvailable) {
                    Check(ledger.ReadEmitter(retainedTicket) is { State: "OBSERVED", Snapshot.Fault: false, Snapshot.Closed: true,
                        HostCertificate: "UNVERIFIED", ProductCapability: "DISABLED" }, "G8_COMPLETION_RETIRED_SAME_OWNER_EMITTER_LIVE_LEASE");
                    Check(foreignLedger.ReadEmitter(retainedTicket) is { State: "UNVERIFIED", Snapshot: null }, "G8_COMPLETION_EMITTER_FOREIGN_LEDGER_NO_AUTHORITY");
                }
                if (nativeAvailable) Check(retiredTree!.Read() is { Fault: true, Ranges.Length: 0 }, "G8_RECEIVE_RETIRED_TREE_FAILS_CLOSED");
                // Same keep-alive connection, distinct parser occurrence. Do not
                // treat a pooled HttpContext reference as a persistent identity.
                await Verify("foreign");
                if (nativeAvailable) Check(ledger.Read(retainedTicket).State == "OBSERVED", "G8_COMPLETION_POOLED_CONTEXT_OTHER_REQUEST_PRESERVES_HISTORY");
                if (nativeAvailable) Check(ledger.ReadEmitter(retainedTicket).State == "OBSERVED", "G8_COMPLETION_POOLED_CONTEXT_PRESERVES_ORIGINAL_EMITTER");
                if (nativeAvailable) Check(ledger.ReadBoundEmitter(retainedTicket, cleanTrace, cleanParent).State == "OBSERVED", "G8_AXIS_POOLED_CONTEXT_ORIGINAL_CORRELATION_RETAINED");
                if (nativeAvailable) Check(retired!.Read() is { State: "UNVERIFIED", Code: "G8_NATIVE_RECEIVING_OWNER_CHANGED", SourceByteLength: 0 }, "G8_RECEIVE_RETIRED_CONTEXT_NO_AUTHORITY");
                await Verify("cancel"); await Verify("replay"); await Verify("replace"); await Verify("late"); await Verify("features");
                await Verify("started"); await Verify("startedflush"); await Verify("completedflush");
                await Verify("prefix"); await Verify("queuedprefix"); await Verify("suffix"); await Verify("queuedsuffix");
                await Verify("completedrestore"); await Verify("emptyflush"); await Verify("clean");
                await Verify("head"); await Verify("nobody"); await Verify("encoded"); await Verify("badlength");
                await Verify("responsefeature"); await Verify("requestfeature");
                await Verify("registerreplay"); await Verify("foreignledger"); await Verify("latecompletion");
                await Verify("boundedfirst"); await Verify("boundednext");
                if (nativeAvailable) {
                    Check(bounded.Read(boundedTicket).State == "OBSERVED", "G8_COMPLETION_CAPACITY_PRIOR_POSITIVE_RETAINED");
                    bounded.Dispose();
                    Check(bounded.Read(boundedTicket).Code == "G8_COMPLETION_LEDGER_CLOSED", "G8_COMPLETION_CLOSED_EPOCH_REVOKES_HISTORY");
                    Check(bounded.ReadEmitter(boundedTicket) is { State: "UNVERIFIED", Snapshot: null }, "G8_COMPLETION_CLOSED_LEDGER_REVOKES_EMITTER");
                    Check(ledger.Read(retainedTicket).State == "OBSERVED", "G8_COMPLETION_OTHER_LEDGER_CLOSE_PRESERVES_HISTORY");
                }
                await Verify("aftersnapshot");
                if (nativeAvailable) await Verify("faultafter");
                if (nativeAvailable) await Verify("length");
                await Verify("clean");
                if (nativeAvailable) {
                    var afterRetirement = ledger.Register(retired!);
                    Check(ledger.Read(retainedTicket).Code == "G8_COMPLETION_REGISTRATION_REPLAY" &&
                        ledger.Read(afterRetirement).Code == "G8_COMPLETION_REGISTRATION_REPLAY", "G8_COMPLETION_RETIRED_REGISTRATION_REPLAY_REVOKES_HISTORY");
                    Check(ledger.ReadEmitter(retainedTicket) is { State: "UNVERIFIED", Snapshot: null }, "G8_COMPLETION_REPLAY_REVOKES_EMITTER");
                    await Verify("clean");
                    var held = Verify("hold"); await started.Task.WaitAsync(TimeSpan.FromSeconds(10));
                    Check(ledger.Read(heldTicket).Code == "G8_COMPLETION_NATIVE_PENDING", "G8_COMPLETION_NATIVE_LIFETIME_PENDING");
                    Check(ledger.Read(retainedTicket).State == "OBSERVED", "G8_COMPLETION_INDEPENDENT_LIVE_SIBLING_PRESERVES_HISTORY");
                    Check(retired!.Read() is { State: "UNVERIFIED", SourceByteLength: 0 }, "G8_RECEIVE_OLD_OUTPUT_CANNOT_USE_FRESH_LIVE_OWNER");
                    await Verify("foreign"); release.TrySetResult(); await held;
                    Check(receiver.Snapshot().All(r => r.State == ReceiveState.Completed), "G8_RECEIVE_ACTUAL_RETAINED_LIFETIMES_COMPLETED");
                    receiver.Dispose();
                    Check(ledger.Read(retainedTicket).Code == "G8_COMPLETION_NATIVE_OWNER_CHANGED", "G8_COMPLETION_NATIVE_EPOCH_REVOKES_HISTORY");
                    Check(retired!.Read() is { State: "UNVERIFIED", Code: "G8_NATIVE_RECEIVING_OWNER_CHANGED" }, "G8_RECEIVE_NATIVE_EPOCH_REVOKED");
                }
            } finally {
                release.TrySetResult(); axisRelease.TrySetResult(); await app.StopAsync();
                Check(retiredTree!.Read() is { Fault: true, Ranges.Length: 0 }, "G8_RECEIVE_STOPPED_TREE_FAILS_CLOSED");
            }
            ledger.Dispose();
            Check(ledger.Read(new CompletedResponseLedger.Ticket()).Code == "G8_COMPLETION_TICKET_UNAVAILABLE", "G8_COMPLETION_UNREGISTERED_TICKET_REJECTED");
            Check(ledger.Register(retired!) == null, "G8_COMPLETION_CLOSED_REGISTER_REJECTED");
        } finally { File.Delete(path); }
        Emit(); return failed == 0 ? 0 : 1;
    }
    static void Emit() => Console.WriteLine(JsonSerializer.Serialize(new { state = failed == 0 ? "PASS" : "FAIL", passed, failed, failures,
        productCapability = "DISABLED", parserLineage = "UNVERIFIED", sourceClosure = "UNVERIFIED", confirmedClaims = 0, wrongConfirmed = 0,
        scope = "NATIVE_RECEIVING_MANAGED_MVC_RESPONSE_ONLY", nativeSha256, fixtureSha256, profiles }));
    static async Task<int> Main(string[] args)
    {
        try {
            if (args.Length == 2 && args[0] == "--browser") return await BrowserParent(args[1]);
            if (args.Length == 2 && args[0] == "--browser-child") return await BrowserChild(args[1]);
            if (args.Length == 3 && args[0] == "--child") return await Child(args[1], args[2]);
            string native = Path.GetFullPath(args[0]);
            using var pin = new FileStream(native, FileMode.Open, FileAccess.Read, FileShare.Read);
            string hash = Convert.ToHexString(SHA256.HashData(pin));
            nativeSha256 = hash.ToLowerInvariant();
            using var fixturePin = new FileStream(typeof(Program).Assembly.Location, FileMode.Open, FileAccess.Read, FileShare.Read);
            string fixtureHash = Convert.ToHexString(SHA256.HashData(fixturePin));
            fixtureSha256 = fixtureHash.ToLowerInvariant();
            foreach (string profile in new[] { "clean", "missing-parser", "disabled" }) {
                var start = new ProcessStartInfo(Environment.ProcessPath!) { RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false, CreateNoWindow = true };
                foreach (string value in new[] { typeof(Program).Assembly.Location, "--child", native, profile }) start.ArgumentList.Add(value);
                foreach (string key in start.Environment.Keys.Where(k => k.StartsWith("TRACE_RW_SPIKE_", StringComparison.Ordinal)).ToArray()) start.Environment.Remove(key);
                start.Environment["CORECLR_ENABLE_PROFILING"] = "1"; start.Environment["CORECLR_PROFILER"] = "{27DC5775-369D-4AAF-9A82-3FC3D75D8832}";
                start.Environment["CORECLR_PROFILER_PATH_64"] = native;
                MethodInfo target = profile == "missing-parser" ? typeof(Program).GetMethod(nameof(Emit), BindingFlags.Static | BindingFlags.NonPublic)! : NativeParserAuthority.Parser;
                start.Environment["TRACE_RW_SPIKE_TARGETS"] = target.Module.ModuleVersionId.ToString("D") + ":" + target.MetadataToken.ToString("x8");
                if (profile != "disabled") { start.Environment["TRACE_RW_SPIKE_CALLSITE"] = "1"; start.Environment["TRACE_RW_SPIKE_CALLSITE_ONLY"] = "1"; }
                start.Environment["COMPlus_ReadyToRun"] = "0"; start.Environment["COMPlus_TieredCompilation"] = "0";
                using var child = Process.Start(start)!;
                var output = child.StandardOutput.ReadToEndAsync(); var error = child.StandardError.ReadToEndAsync();
                try { await child.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(60)); }
                catch { child.Kill(true); await child.WaitForExitAsync(); throw; }
                using var json = JsonDocument.Parse(await output); await error;
                var result = json.RootElement;
                profiles.Add(new { name = profile, exit = child.ExitCode, state = result.GetProperty("state").GetString(),
                    passed = result.GetProperty("passed").GetInt32(), failed = result.GetProperty("failed").GetInt32() });
                Check(child.ExitCode == 0 && result.GetProperty("state").GetString() == "PASS", "G8_NATIVE_PROFILE_" + profile);
                passed += result.GetProperty("passed").GetInt32(); failed += result.GetProperty("failed").GetInt32();
                foreach (var code in result.GetProperty("failures").EnumerateArray()) failures.Add(profile + ":" + code.GetString());
            }
            pin.Position = 0; Check(Convert.ToHexString(SHA256.HashData(pin)) == hash, "G8_NATIVE_PIN_LIVE");
            fixturePin.Position = 0; Check(Convert.ToHexString(SHA256.HashData(fixturePin)) == fixtureHash, "G8_FIXTURE_PIN_LIVE");
        } catch (Exception e) { Check(false, "G8_HTTP_" + e.GetType().Name); }
        Emit(); return failed == 0 ? 0 : 1;
    }
}
