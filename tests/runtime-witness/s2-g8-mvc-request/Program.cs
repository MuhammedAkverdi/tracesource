using System.Diagnostics;
using System.Reflection;
using System.Text;
using System.Text.Json;
using Bank.Web.Services;
using Microsoft.CodeAnalysis;
using Microsoft.CodeAnalysis.CSharp;
using Microsoft.AspNetCore.Connections;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Http.Features;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Microsoft.Extensions.FileProviders;
using Refit;
using Trace.ReceivingRequestSpike;
using Trace.RuntimeWitness.G8ResponseSpike;

internal static class Program
{
    static int passed, failed;
    static readonly List<string> failures = [];
    static void Check(bool value, string code) { if (value) passed++; else { failed++; failures.Add(code); } }
    static void Summary() => Console.WriteLine(JsonSerializer.Serialize(new { state = failed == 0 ? "PASS" : "FAIL", passed, failed, failures,
        scope = "ACTUAL_BANK_WEB_MVC_NATIVE_REQUEST", uiSource = 0, confirmedClaims = 0, wrongConfirmed = 0, bodyPersisted = false }));
    static async Task<int> Main(string[] args)
    {
        if (args is ["--child", var native]) {
            try { await Run(native); }
            catch (Exception e) { Check(false, "G8_MVC_REQUEST_" + e.GetType().Name + "_" +
                (e is InvalidOperationException && e.Message.StartsWith("G8_", StringComparison.Ordinal) ? e.Message : "UNCLASSIFIED")); }
            Summary(); return failed == 0 ? 0 : 1;
        }
        if (args.Length != 1) return 1;
        var start = new ProcessStartInfo(Environment.ProcessPath!) { UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardOutput = true, RedirectStandardError = true };
        foreach (string value in new[] { typeof(Program).Assembly.Location, "--child", Path.GetFullPath(args[0]) }) start.ArgumentList.Add(value);
        foreach (var key in start.Environment.Keys.Where(k => k.StartsWith("TRACE_RW_SPIKE_", StringComparison.Ordinal)).ToArray()) start.Environment.Remove(key);
        start.Environment["CORECLR_ENABLE_PROFILING"] = "1";
        start.Environment["CORECLR_PROFILER"] = "{27DC5775-369D-4AAF-9A82-3FC3D75D8832}";
        start.Environment["CORECLR_PROFILER_PATH_64"] = Path.GetFullPath(args[0]);
        var parser = NativeParserAuthority.Parser;
        start.Environment["TRACE_RW_SPIKE_TARGETS"] = parser.Module.ModuleVersionId.ToString("D") + ":" + parser.MetadataToken.ToString("x8");
        start.Environment["TRACE_RW_SPIKE_CALLSITE"] = "1"; start.Environment["TRACE_RW_SPIKE_CALLSITE_ONLY"] = "1";
        start.Environment["COMPlus_ReadyToRun"] = "0"; start.Environment["COMPlus_TieredCompilation"] = "0";
        using var child = Process.Start(start)!;
        var output = child.StandardOutput.ReadToEndAsync(); var error = child.StandardError.ReadToEndAsync();
        try { await child.WaitForExitAsync().WaitAsync(TimeSpan.FromSeconds(150)); }
        catch { child.Kill(true); await child.WaitForExitAsync(); throw; }
        await error; Console.Write(await output); return child.ExitCode;
    }
    static async Task Run(string native)
    {
        string root = Path.GetFullPath("tests/bank-twin-v3/src/Bank.Web"), core = Path.GetFullPath("tests/bank-twin-v3/src-external/Bank.Core");
        string directory = Path.Combine(Path.GetTempPath(), "trace-g8-mvc-request-" + Guid.NewGuid().ToString("N")); Directory.CreateDirectory(directory);
        using var authority = new NativeParserAuthority(native);
        using var logging = LoggerFactory.Create(_ => { });
        using var receiver = new ReceivingRequestRuntime(authority, logging);
        var sources = new[] { "/Views/Dashboard/Index.cshtml", "/Views/Shared/_Layout.cshtml", "/Views/Shared/_QuickActions.cshtml", "/Views/Shared/_TransactionRow.cshtml", "/Views/_ViewStart.cshtml" }
            .Select(v => new OwnedMvcRazorRegistration.Source(root, v, ["/Views/_ViewImports.cshtml"]))
            .Concat(new[] { "/Views/Shared/Components/Menu/Default.cshtml", "/Views/Shared/Components/NotificationAlerts/Default.cshtml", "/Views/Shared/Components/AccountSummary/Default.cshtml" }
                .Select(v => new OwnedMvcRazorRegistration.Source(core, v, ["/Views/_ViewImports.cshtml"]))).ToArray();
        string bin = Path.GetDirectoryName(typeof(Program).Assembly.Location)!;
        string[] references = new[] { "Bank.Web.dll", "Bank.Core.dll", "Bank.UiKit.dll", "Refit.dll" }.Select(n => Path.Combine(bin, n)).ToArray();
        using var registration = OwnedMvcRazorRegistration.Open(receiver, sources, references, directory);
        // Start the actual unchanged Bank.Api application on a unique loopback
        // port. It receives no profiler/channel/source authority from this child.
        using var listener = new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback, 0); listener.Start();
        int port = ((System.Net.IPEndPoint)listener.LocalEndpoint).Port; listener.Stop();
        string apiRoot = Path.GetFullPath("tests/bank-twin-v3/src/Bank.Api");
        var apiStart = new ProcessStartInfo(Environment.ProcessPath!) { WorkingDirectory = apiRoot, UseShellExecute = false, CreateNoWindow = true,
            RedirectStandardOutput = true, RedirectStandardError = true };
        apiStart.ArgumentList.Add(Path.Combine(apiRoot, "bin/Release/net9.0/Bank.Api.dll")); apiStart.ArgumentList.Add("--urls"); apiStart.ArgumentList.Add("http://127.0.0.1:" + port);
        apiStart.Environment["CORECLR_ENABLE_PROFILING"] = "0";
        foreach (var key in apiStart.Environment.Keys.Where(k => k.StartsWith("TRACE_", StringComparison.Ordinal)).ToArray()) apiStart.Environment.Remove(key);
        using var api = Process.Start(apiStart)!; var apiOut = api.StandardOutput.ReadToEndAsync(); var apiError = api.StandardError.ReadToEndAsync();
        try {
            using var client = new HttpClient { Timeout = TimeSpan.FromSeconds(10) };
            bool ready = false;
            for (int i = 0; i < 100 && !api.HasExited; i++) { try { using var r = await client.GetAsync("http://127.0.0.1:" + port + "/api/accounts"); await r.Content.ReadAsByteArrayAsync(); ready = r.IsSuccessStatusCode; } catch { } if (ready) break; await Task.Delay(100); }
            if (!ready) throw new InvalidOperationException("G8_MVC_REQUEST_API_NOT_READY");
            var builder = WebApplication.CreateBuilder(new WebApplicationOptions { ContentRootPath = root, ApplicationName = typeof(Bank.Web.Controllers.DashboardController).Assembly.FullName });
            builder.Logging.ClearProviders(); builder.WebHost.ConfigureKestrel(o => o.Listen(System.Net.IPAddress.Loopback, 0));
            builder.Services.AddControllersWithViews().AddApplicationPart(typeof(Bank.Web.Controllers.DashboardController).Assembly).AddApplicationPart(typeof(Bank.Core.Controllers.BaseController).Assembly);
            builder.Services.AddRefitClient<IBankApi>().ConfigureHttpClient(c => c.BaseAddress = new Uri("http://127.0.0.1:" + port));
            builder.Services.AddScoped<Bank.Core.Services.IAccountSummaryProvider, AccountSummaryProvider>();
            registration.ConfigureServices(builder.Services);
            builder.Services.RemoveAll<IConnectionListenerFactory>(); builder.Services.AddSingleton(receiver.TransportFactory);
            var descriptor = builder.Services.Last(d => d.ServiceType == typeof(IServer)); builder.Services.Remove(descriptor);
            builder.Services.AddSingleton<IServer>(p => new Server((IServer)(descriptor.ImplementationFactory?.Invoke(p) ?? ActivatorUtilities.CreateInstance(p, descriptor.ImplementationType!)), receiver));
            await using var app = builder.Build();
            app.UseStaticFiles(); app.UseStaticFiles(new StaticFileOptions { FileProvider = new EmbeddedFileProvider(typeof(Bank.Core.Controllers.BaseController).Assembly, "Bank.Core.wwwroot"), RequestPath = "/_content/Bank.Core" });
            app.UseRouting(); app.MapControllers(); await app.StartAsync();
            string address = app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single();
            using var response = await client.GetAsync(address + "/");
            byte[] bytes = await response.Content.ReadAsByteArrayAsync();
            try {
                Check(response.IsSuccessStatusCode, "G8_MVC_REQUEST_ACTUAL_DASHBOARD_200");
                var text = new UTF8Encoding(false, true).GetString(bytes);
                const string opening = "<button type=\"button\" class=\"tab-btn active\" id=\"tab-overview\" data-target=\"#panel-overview\">";
                int offset = text.IndexOf(opening, StringComparison.Ordinal);
                Check(offset >= 0 && text.IndexOf(opening, offset + 1, StringComparison.Ordinal) == -1 &&
                    text.Contains("/js/bank-app.js", StringComparison.Ordinal) && text.Contains("jquery.min.js", StringComparison.Ordinal), "G8_MVC_REQUEST_REAL_LAYOUT_SCRIPTS_OUTPUT");
                OwnedMvcRazorRegistration.Proof? proof = null;
                for (int i = 0; i < 100 && proof == null; i++) { proof = registration.VerifyResponse(bytes); if (proof == null) await Task.Delay(10); }
                Check(proof?.Current == true, "G8_MVC_REQUEST_SAME_NATIVE_TICKET_" + registration.Diagnostic);
                long start = offset < 0 ? -1 : Encoding.UTF8.GetByteCount(text.AsSpan(0, offset));
                var mapped = proof?.MapOpening(start, Encoding.UTF8.GetByteCount(opening));
                string source = File.ReadAllText(Path.Combine(root, "Views/Dashboard/Index.cshtml"));
                Check(mapped is { Identifier: "/Views/Dashboard/Index.cshtml", Occurrence: 1 } && mapped.SourceStart == source.IndexOf(opening, StringComparison.Ordinal) &&
                    mapped.SourceLength == opening.Length && mapped.ByteStart == start, "G8_MVC_REQUEST_BT2_001_SOURCE_OUTPUT_OCCURRENCE");
                Check(proof?.Peer != null, "G8_MVC_REQUEST_NATIVE_DOCUMENT_SOCKET_PEER");
                // Reflection-only receiver negatives temporarily revoke native
                // lifetime. Finish them before starting a live channel issuer.
                CheckDocumentPeer(receiver);
                var session = Guid.NewGuid(); var process = Guid.NewGuid();
                // Saturate the exact production capacity branch with one real
                // retained Ticket; an existing handle must remain readable.
                using var sourceChannel = new MvcSourceChannel(session, process, registration, () => proof?.Current == true, capacity: 1);
                using var sourceClient = new MvcSourceClient(session, process, Environment.ProcessId,
                    Process.GetCurrentProcess().StartTime.ToUniversalTime().Ticks, () => true);
                var remote = sourceClient.VerifyResponse(bytes);
                var remoteOpening = remote?.MapOpening(start, Encoding.UTF8.GetByteCount(opening));
                Check(remote?.Current == true && remoteOpening?.Opening == mapped,
                    "G8_MVC_CHANNEL_SAME_TICKET_OUTPUT_OCCURRENCE");
                var repeated = sourceClient.VerifyResponse(bytes);
                Check(repeated?.SameTicket(remote!) == true && repeated.Current && remote?.Current == true,
                    "G8_MVC_CHANNEL_SATURATED_EXISTING_TICKET_REUSED");
                var endpoint = remote?.Transport;
                Check(endpoint != null && endpoint == proof?.DocumentSocket && endpoint.ServerPort == new Uri(address).Port &&
                    MvcSocketWitness.MatchesDocument(endpoint, new Uri(address + "/"), endpoint.ServerAddress, endpoint.ServerPort),
                    "G8_MVC_DOCUMENT_EXACT_NATIVE_ENDPOINT");
                if (endpoint != null) {
                    Check(!MvcSocketWitness.MatchesDocument(endpoint, new Uri("http://127.0.0.1:" + (endpoint.ServerPort == 65535 ? 1 : endpoint.ServerPort + 1)), endpoint.ServerAddress, endpoint.ServerPort),
                        "G8_MVC_FOREIGN_DOCUMENT_ORIGIN_PORT_RET");
                    Check(!MvcSocketWitness.MatchesDocument(endpoint, new Uri(address), endpoint.ServerAddress, endpoint.ServerPort == 65535 ? 1 : endpoint.ServerPort + 1),
                        "G8_MVC_CDP_SOCKET_PORT_MISMATCH_RET");
                    Check(!MvcSocketWitness.MatchesDocument(endpoint, new Uri(address), "127.0.0.2", endpoint.ServerPort),
                        "G8_MVC_CDP_SOCKET_ADDRESS_MISMATCH_RET");
                }
                await CheckMalformedChannel(registration, () => proof?.Current == true);
                using var refusedClient = new MvcSourceClient(Guid.NewGuid(), Guid.NewGuid(), Environment.ProcessId,
                    Process.GetCurrentProcess().StartTime.ToUniversalTime().Ticks, () => false);
                Check(refusedClient.VerifyResponse(bytes) == null, "G8_MVC_CHANNEL_UNADMITTED_BROWSER_RET");
                bytes[0] ^= 1; Check(proof?.Current == true && registration.VerifyResponse(bytes) == null, "G8_MVC_REQUEST_BODY_HASH_MISMATCH_RET"); bytes[0] ^= 1;
                bytes[0] ^= 1; var mismatch = sourceClient.VerifyResponse(bytes); bool heldCurrent = remote?.Current == true;
                Check(mismatch == null && heldCurrent,
                    "G8_MVC_CHANNEL_BODY_HASH_MISMATCH_RET_" + sourceClient.Diagnostic); bytes[0] ^= 1;
                Check(proof?.Current == true && proof.MapOpening(-1, 1) == null && proof.MapOpening(0, long.MaxValue) == null, "G8_MVC_REQUEST_INVALID_OPENING_RANGE_RET");
                // Subresources are real independent requests and cannot replace
                // the initial document Ticket or invalidate its retained history.
                using var script = await client.GetAsync(address + "/js/bank-app.js"); var scriptBytes = await script.Content.ReadAsByteArrayAsync();
                Check(script.IsSuccessStatusCode && proof?.Current == true, "G8_MVC_REQUEST_SUBRESOURCE_ALLOWED");
                try { Check(sourceClient.VerifyResponse(scriptBytes) == null && remote?.Current == true,
                    "G8_MVC_CHANNEL_SUBRESOURCE_CANNOT_ISSUE_TICKET"); } finally { Array.Clear(scriptBytes); }
                using var second = await client.GetAsync(address + "/"); var duplicate = await second.Content.ReadAsByteArrayAsync();
                try { Check(proof?.Current == true && duplicate.AsSpan().SequenceEqual(bytes) && registration.VerifyResponse(bytes) == null,
                    "G8_MVC_REQUEST_IDENTICAL_DOCUMENT_AMBIGUITY_RET"); } finally { Array.Clear(duplicate); }
                Check(remote?.Current == false && sourceClient.VerifyResponse(bytes) == null,
                    "G8_MVC_CHANNEL_SECOND_MATCH_REVOKES_RETAINED_TICKET");
                registration.Dispose(); Check(proof?.Current == false && proof.MapOpening(start, opening.Length) == null,
                    "G8_MVC_REQUEST_REVOKED_PROOF_RET");
            } finally { Array.Clear(bytes); }
            await app.StopAsync();
        } finally {
            if (!api.HasExited) api.Kill(true); await api.WaitForExitAsync(); await apiOut; await apiError;
            registration.Dispose(); foreach (var file in Directory.GetFiles(directory)) File.Delete(file); Directory.Delete(directory);
        }
    }
    static async Task CheckMalformedChannel(OwnedMvcRazorRegistration registration, Func<bool> live)
    {
        foreach (var variant in new[] { "short-hash", "trailing", "unknown-op", "oversize", "negative-size", "overflow-size" }) {
            var session = Guid.NewGuid(); var process = Guid.NewGuid();
            using var channel = new MvcSourceChannel(session, process, registration, live);
            using var client = new System.IO.Pipes.NamedPipeClientStream(".", MvcSourceWire.Endpoint(session, process), System.IO.Pipes.PipeDirection.InOut, System.IO.Pipes.PipeOptions.Asynchronous);
            using var deadline = new CancellationTokenSource(3000); await client.ConnectAsync(deadline.Token);
            if (variant.EndsWith("size", StringComparison.Ordinal)) {
                int length = variant == "oversize" ? 8193 : variant == "negative-size" ? -1 : int.MaxValue;
                var header = new byte[4]; System.Buffers.Binary.BinaryPrimitives.WriteInt32LittleEndian(header, length);
                await client.WriteAsync(header, deadline.Token); await client.FlushAsync(deadline.Token);
            } else {
                var payload = variant == "short-hash" ? new byte[] { 1, 0 } : variant == "trailing" ? new byte[34] : new byte[] { 255 };
                if (variant == "trailing") payload[0] = 1;
                await Trace.RuntimeWitness.ControllerComposition.ControllerBrokerWire.WriteAsync(client, payload, deadline.Token);
            }
            try {
                _ = await Trace.RuntimeWitness.ControllerComposition.ControllerBrokerWire.ReadAsync(client, deadline.Token);
                Check(false, "G8_MVC_CHANNEL_MALFORMED_" + variant);
            } catch (EndOfStreamException) { Check(true, "G8_MVC_CHANNEL_MALFORMED_" + variant); }
            catch (IOException) { Check(true, "G8_MVC_CHANNEL_MALFORMED_" + variant); }
        }
    }
    static void CheckDocumentPeer(ReceivingRequestRuntime receiver)
    {
        var request = receiver.Snapshot().Single(r => r.State == ReceiveState.Completed && r.Outcome == 0).Request;
        var document = receiver.DocumentPeer(request);
        Check(document?.Peer != null && receiver.TransportPeer(request) == null && receiver.LastPeerGate == 25,
            "G8_DOCUMENT_PEER_HEADERLESS_K1_STILL_REJECTS");
        Check(receiver.DocumentPeer(0) == null && receiver.DocumentPeer(ulong.MaxValue) == null,
            "G8_DOCUMENT_PEER_UNKNOWN_REQUEST_RET");
        try { _ = (TcpProcessPeer)(object)document!; Check(false, "G8_DOCUMENT_PEER_K1_TYPE_RET"); }
        catch (InvalidCastException) { Check(true, "G8_DOCUMENT_PEER_K1_TYPE_RET"); }
        var flags = BindingFlags.NonPublic | BindingFlags.Instance;
        var row = ((System.Collections.IEnumerable)typeof(ReceivingRequestRuntime).GetField("retained", flags)!.GetValue(receiver)!)
            .Cast<object>().Single(r => (ulong)r.GetType().GetField("Id", flags)!.GetValue(r)! == request);
        void Reject(string field, object replacement, string code)
        {
            var slot = row.GetType().GetField(field, flags)!; var original = slot.GetValue(row);
            try { slot.SetValue(row, replacement); Check(receiver.DocumentPeer(request) == null && document?.Peer == null, code); }
            finally { slot.SetValue(row, original); }
        }
        Reject("State", ReceiveState.Processing, "G8_DOCUMENT_PEER_INCOMPLETE_RET");
        Reject("Outcome", (uint)1, "G8_DOCUMENT_PEER_ABORT_RET");
        Reject("Ordinal", (uint)row.GetType().GetField("Ordinal", flags)!.GetValue(row)! + 1, "G8_DOCUMENT_PEER_OCCURRENCE_MISMATCH_RET");
        Reject("SealedPeer", null!, "G8_DOCUMENT_PEER_MISSING_SEAL_RET");
        var seal = row.GetType().GetField("SealedPeer", flags)!.GetValue(row)!;
        var capture = seal.GetType().GetProperty("Capture")!.GetValue(seal)!;
        var peerSlot = capture.GetType().GetProperty("Peer")!; var peer = (TcpProcessPeer)peerSlot.GetValue(capture)!;
        try {
            peerSlot.SetValue(capture, peer with { ServerTicks = peer.ServerTicks + 1 });
            Check(receiver.DocumentPeer(request) == null && document?.Peer == null, "G8_DOCUMENT_PEER_PROCESS_PIN_RET");
        } finally { peerSlot.SetValue(capture, peer); }
        bool SamePeer(ReceivingRequestRuntime.SourceDocumentPeer.Transport? observed) => observed != null &&
            observed.ServerPid == peer.ServerPid && observed.ServerTicks == peer.ServerTicks &&
            observed.ClientPid == peer.ClientPid && observed.ClientTicks == peer.ClientTicks;
        Check(SamePeer(document?.Peer) && SamePeer(receiver.DocumentPeer(request)?.Peer), "G8_DOCUMENT_PEER_EXACT_SEAL_PRESERVED");
        CheckPeerCompilationContract();
    }
    static void CheckPeerCompilationContract()
    {
        // Compile the actual receiver sources, including private constructors,
        // with a same-assembly consumer. Even internal K1 code cannot assign
        // the G8 handle to its TcpProcessPeer without an explicit new bridge.
        var sources = Directory.GetFiles("pilot/runtime-witness/ReceivingRequestSpike", "*.cs")
            .Select(f => CSharpSyntaxTree.ParseText(File.ReadAllText(f))).ToList();
        sources.Add(CSharpSyntaxTree.ParseText("global using System; global using System.IO; global using System.Linq; global using System.Collections.Generic; global using System.Threading; global using System.Threading.Tasks;"));
        var references = ((string)AppContext.GetData("TRUSTED_PLATFORM_ASSEMBLIES")!).Split(Path.PathSeparator)
            .Select(p => MetadataReference.CreateFromFile(p)).ToArray();
        Diagnostic[] Compile(string consumer) => CSharpCompilation.Create("G8PeerCompileContract",
            sources.Append(CSharpSyntaxTree.ParseText(consumer)), references,
            new CSharpCompilationOptions(OutputKind.DynamicallyLinkedLibrary, allowUnsafe: true))
            .GetDiagnostics().Where(d => d.Severity == DiagnosticSeverity.Error).ToArray();
        const string prefix = "namespace Trace.ReceivingRequestSpike; internal static class PeerConsumer { internal static ";
        Check(Compile(prefix + "ReceivingRequestRuntime.SourceDocumentPeer? Read(ReceivingRequestRuntime r, ulong id) => r.DocumentPeer(id); }").Length == 0,
            "G8_DOCUMENT_PEER_TYPED_CONSUMER_COMPILES");
        var errors = Compile(prefix + "TcpProcessPeer? Read(ReceivingRequestRuntime r, ulong id) => r.DocumentPeer(id); }");
        Check(errors.Length == 1 && errors[0].Id == "CS0029", "G8_DOCUMENT_PEER_K1_ASSIGNMENT_COMPILE_RET");
        var extracted = Compile(prefix + "TcpProcessPeer? Read(ReceivingRequestRuntime r, ulong id) => r.DocumentPeer(id)?.Peer; }");
        Check(extracted.Length == 1 && extracted[0].Id == "CS0029", "G8_DOCUMENT_PEER_K1_EXTRACTED_PEER_COMPILE_RET");
    }
    sealed class Server(IServer inner, ReceivingRequestRuntime receiver) : IServer
    {
        public IFeatureCollection Features => inner.Features;
        public Task StartAsync<T>(IHttpApplication<T> app, CancellationToken token) where T : notnull => inner.StartAsync(receiver.Wrap(app), token);
        public Task StopAsync(CancellationToken token) => inner.StopAsync(token);
        public void Dispose() => inner.Dispose();
    }
}
