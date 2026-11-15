using System.Diagnostics;
using System.Reflection;
using System.Text;
using System.Text.Encodings.Web;
using System.Text.Json;
using Microsoft.AspNetCore.Connections;
using Microsoft.AspNetCore.Hosting.Server;
using Microsoft.AspNetCore.Hosting.Server.Features;
using Microsoft.AspNetCore.Mvc.ViewFeatures.Buffers;
using Microsoft.Extensions.DependencyInjection.Extensions;
using Trace.ReceivingRequestSpike;
using Trace.RuntimeWitness.CompilerFixture;
using Trace.RuntimeWitness.CompilerSpike;
using Trace.RuntimeWitness.G8ResponseSpike;

// Owned synthetic fixture only. Bodies travel through an anonymous local pipe
// and remain in bounded transient memory. No byte/hash/header/URL is emitted.
internal static partial class Program
{
    sealed record BrowserRange(long Start, long Length, long Occurrence, long Page, int Site, string Disposition, BrowserRegion[] Regions);
    sealed record BrowserRegion(int Start, int Length);
    sealed record BrowserRow(byte[] Bytes, CompletedResponseLedger.Ticket? Ticket, SourceArtifactBinding Binding,
        string Trace, string Parent);
    static BrowserRange[] BrowserRanges(OutputSubtreeSnapshot source) => source.ByteRanges.Select(r => {
        var owners = source.Ranges.Where(s => s.Occurrence == r.Occurrence && s.Page == r.Page && s.Site == r.Site).ToArray();
        bool literal = owners.Length > 0 && owners.All(s => s.Kind == SourceEmitterKind.Literal);
        var regions = owners.SelectMany(s => s.Regions).Distinct().Select(s => new BrowserRegion(s.AbsoluteIndex, s.Length)).ToArray();
        return new BrowserRange(r.Start, r.Length, r.Occurrence, r.Page, r.Site, literal ? "LITERAL" : "TRANSFORM", regions);
    }).ToArray();
    static async Task<int> BrowserParent(string native)
    {
        var start = new ProcessStartInfo(Environment.ProcessPath!) { RedirectStandardInput = true,
            RedirectStandardOutput = true, RedirectStandardError = true, UseShellExecute = false, CreateNoWindow = true };
        foreach (string value in new[] { typeof(Program).Assembly.Location, "--browser-child", Path.GetFullPath(native) }) start.ArgumentList.Add(value);
        foreach (string key in start.Environment.Keys.Where(k => k.StartsWith("TRACE_RW_SPIKE_", StringComparison.Ordinal)).ToArray()) start.Environment.Remove(key);
        start.Environment["CORECLR_ENABLE_PROFILING"] = "1";
        start.Environment["CORECLR_PROFILER"] = "{27DC5775-369D-4AAF-9A82-3FC3D75D8832}";
        start.Environment["CORECLR_PROFILER_PATH_64"] = Path.GetFullPath(native);
        var target = NativeParserAuthority.Parser;
        start.Environment["TRACE_RW_SPIKE_TARGETS"] = target.Module.ModuleVersionId.ToString("D") + ":" + target.MetadataToken.ToString("x8");
        start.Environment["TRACE_RW_SPIKE_CALLSITE"] = "1"; start.Environment["TRACE_RW_SPIKE_CALLSITE_ONLY"] = "1";
        start.Environment["COMPlus_ReadyToRun"] = "0"; start.Environment["COMPlus_TieredCompilation"] = "0";
        using var child = Process.Start(start)!;
        var output = child.StandardOutput.BaseStream.CopyToAsync(Console.OpenStandardOutput());
        var error = child.StandardError.BaseStream.CopyToAsync(Stream.Null);
        var input = Task.Run(async () => {
            while (await Console.In.ReadLineAsync() is { } line) {
                await child.StandardInput.WriteLineAsync(line); await child.StandardInput.FlushAsync();
                if (line == "STOP") break;
            }
            child.StandardInput.Close();
        });
        try { await child.WaitForExitAsync(); await output; await error; return child.ExitCode; }
        finally { if (!child.HasExited) child.Kill(true); }
    }

    static async Task<int> BrowserChild(string native)
    {
        const string shell = "<!doctype html><html><head><meta charset=\"utf-8\"><title>G8 fixture</title></head><body>";
        const string targets = "<button id=\"target\">ş😀</button><section id=\"sibling\">other</section>";
        var documents = new Dictionary<string, string> {
            ["clean"] = shell + targets + "</body></html>",
            ["repair"] = shell + "<table><b>foster</b><tr><td>cell</td></tr></table>" + targets + "</body></html>",
            ["script"] = shell + targets + "<script>const b=document.getElementById('target');b.setAttribute('data-temp','1');b.removeAttribute('data-temp');</script></body></html>",
            ["write"] = shell + targets + "<script>document.write('<i>inserted</i>');</script></body></html>",
            ["helper"] = shell + "<compiler-identical id=\"target\">same</compiler-identical><section id=\"sibling\">other</section></body></html>",
            ["duplicates"] = shell + "<button id=\"target\">same</button><button id=\"second\">same</button></body></html>"
        };
        documents.Add("charset", documents["clean"]);
        documents.Add("quoted-charset", documents["clean"]);
        documents.Add("meta-charset", documents["clean"]);
        documents.Add("bom", "\ufeff" + documents["clean"]);
        documents.Add("ambiguous-charset", documents["clean"]);
        documents.Add("meta-conflict", documents["clean"].Replace("charset=\"utf-8\"", "charset=\"windows-1254\""));
        documents.Add("no-charset", documents["clean"].Replace("<meta charset=\"utf-8\">", ""));
        documents.Add("script-replace", shell + targets + "<script>const b=document.getElementById('target');b.outerHTML=b.outerHTML;</script></body></html>");
        using var authority = new NativeParserAuthority(native);
        using var logging = LoggerFactory.Create(_ => { });
        using var receiver = new ReceivingRequestRuntime(authority, logging);
        using var ledger = new CompletedResponseLedger(receiver);
        var paths = new List<string>(); var bindings = new List<SourceArtifactBinding>();
        var ownedBuilds = new List<OwnedRazorBuild>();
        var pages = new Dictionary<string, CompiledPage>(); BrowserRow? retained = null;
        var rowSync = new object();
        EmitterRuntime.Reset();
        try {
            foreach (var pair in documents) {
                string imports = pair.Key == "helper" ? "@addTagHelper *, " + typeof(CompilerIdenticalHelper).Assembly.GetName().Name + "\n" : "";
                string path = Path.Combine(Path.GetTempPath(), "trace-g8-browser-" + Guid.NewGuid().ToString("N") + ".dll");
                paths.Add(path);
                CompiledPage page;
                if (pair.Key is "clean" or "helper") {
                    // Real owned source/import compiler transaction for the
                    // positive literal/helper candidates. Other profiles retain their
                    // existing fixture producer; no general bank certificate.
                    string view = Path.ChangeExtension(path, ".cshtml"), import = Path.ChangeExtension(path, ".imports.cshtml");
                    paths.Add(view); paths.Add(import);
                    var utf8 = new UTF8Encoding(false, true);
                    File.WriteAllText(view, pair.Value, utf8);
                    File.WriteAllText(import, "@inherits Microsoft.AspNetCore.Mvc.Razor.RazorPage<object>\n" + imports, utf8);
                    var build = pair.Key == "helper" ? OwnedRazorBuild.CompileWithOwnedHelpers(view, [import]) :
                        OwnedRazorBuild.Compile(view, [import]); ownedBuilds.Add(build);
                    File.WriteAllBytes(path, build.Image);
                    var binding = build.LoadPinned(path); bindings.Add(binding);
                    var type = new Microsoft.AspNetCore.Razor.Hosting.RazorCompiledItemLoader().LoadItems(binding.Assembly).Single().Type;
                    page = new(binding.Assembly, type, build.Sites, "", build.Source, build.Image) { Binding = binding };
                } else {
                    var built = FixtureCompiler.Build("@inherits Microsoft.AspNetCore.Mvc.Razor.RazorPage<object>\n" + imports + pair.Value,
                        viewPath: "/Views/G8Browser/" + pair.Key + ".cshtml");
                    File.WriteAllBytes(path, built.Image);
                    var binding = built.BuildOutput!.LoadPinned(path); bindings.Add(binding);
                    page = built with { Assembly = binding.Assembly, Type = binding.Assembly.GetType(built.Type.FullName!)!, Binding = binding };
                }
                page.Register(); pages.Add(pair.Key, page);
            }
            var builder = WebApplication.CreateSlimBuilder(); builder.Logging.ClearProviders();
            builder.WebHost.ConfigureKestrel(o => o.Listen(System.Net.IPAddress.Loopback, 0));
            builder.Services.AddMvc(); builder.Services.RemoveAll<IConnectionListenerFactory>(); builder.Services.AddSingleton(receiver.TransportFactory);
            var descriptor = builder.Services.Last(d => d.ServiceType == typeof(IServer)); builder.Services.Remove(descriptor);
            builder.Services.AddSingleton<IServer>(sp => new Server((IServer)(descriptor.ImplementationFactory?.Invoke(sp) ??
                ActivatorUtilities.CreateInstance(sp, descriptor.ImplementationType!)), receiver));
            await using var app = builder.Build(); using var pool = app.Services.CreateScope();
            var rendering = new ServiceCollection(); rendering.AddLogging(); rendering.AddSingleton(new DiagnosticListener("G8BrowserFixture"));
            rendering.AddSingleton<DiagnosticSource>(sp => sp.GetRequiredService<DiagnosticListener>()); rendering.AddMvc();
            rendering.AddSingleton<IViewBufferScope>(new OwnedMvcBufferTree.BufferScope(pool.ServiceProvider.GetRequiredService<IViewBufferScope>()));
            using var services = rendering.BuildServiceProvider();
            app.Run(async http => {
                string mode = http.Request.Path.Value?.Split('/').Last() ?? "";
                if (!pages.TryGetValue(mode, out var page)) { http.Response.StatusCode = 404; return; }
                http.RequestServices = services;
                http.Response.ContentType = mode switch {
                    "charset" => "text/html; charset=windows-1254",
                    "quoted-charset" => "text/html; charset=\"UTF-8\"",
                    "meta-charset" or "no-charset" => "text/html",
                    "ambiguous-charset" => "text/html; charset=utf-8; charset=utf-8",
                    // UTF8 BOM wins over conflicting transport declaration.
                    "bom" => "text/html; charset=windows-1254",
                    _ => "text/html; charset=utf-8"
                };
                var (tree, output) = await Render(page, http, receiver, false);
                var ticket = ledger.Register(output); var bytes = tree.CopyBytes();
                http.Response.ContentLength = bytes.LongLength;
                await output.WriteAsync();
                lock (rowSync) {
                    if (retained != null) Array.Clear(retained.Bytes);
                    var correlation = http.Request.Headers["traceparent"].ToString().Split('-');
                    retained = new(bytes, ticket, page.Binding!, correlation.Length == 4 ? correlation[1] : "",
                        correlation.Length == 4 ? correlation[2] : "");
                }
            });
            await app.StartAsync();
            try {
                var address = app.Services.GetRequiredService<IServer>().Features.Get<IServerAddressesFeature>()!.Addresses.Single();
                Console.WriteLine(JsonSerializer.Serialize(new { ready = true, port = new Uri(address).Port }));
                while (await Console.In.ReadLineAsync() is { } line && line != "STOP") {
                    byte[] received = [];
                    try {
                        if (line.Length > 350_000) throw new InvalidOperationException();
                        using var command = JsonDocument.Parse(line);
                        received = Convert.FromBase64String(command.RootElement.GetProperty("body").GetString()!);
                        if (received.Length > 256_000) throw new InvalidOperationException();
                        BrowserRow? row; lock (rowSync) row = retained;
                        if (row == null) throw new InvalidOperationException();
                        if (command.RootElement.TryGetProperty("revokeSource", out var revoke) && revoke.ValueKind == JsonValueKind.True)
                            row.Binding.Dispose();
                        if (command.RootElement.TryGetProperty("revokeHelpers", out var revokeHelpers) && revokeHelpers.ValueKind == JsonValueKind.True)
                            RazorHelperLineage.Reset();
                        var state = ledger.Read(row.Ticket);
                        for (int i = 0; i < 100 && state.Code == "G8_COMPLETION_NATIVE_PENDING"; i++) {
                            await Task.Delay(10); state = ledger.Read(row.Ticket);
                        }
                        // SAME actual producer bytes + existing completion ticket,
                        // not a socket/decoder/parser consumption certificate.
                        bool equal = received.AsSpan().SequenceEqual(row.Bytes);
                        var emitter = ledger.ReadEmitter(row.Ticket);
                        var mapped = emitter.Snapshot == null ? [] : BrowserRanges(emitter.Snapshot);
                        RazorSourceObservation? sourceRead = null;
                        object? sourceDiagnostic = null;
                        if (command.RootElement.TryGetProperty("readSource", out var sourceSelector)) {
                            var selector = new RazorSourceSelector(sourceSelector.GetProperty("identifier").GetString()!,
                                sourceSelector.GetProperty("sourceSha256").GetString()!);
                            var sourceLease = RazorSourceReadLease.Open(ledger, row.Ticket,
                                sourceSelector.TryGetProperty("trace", out var otherTrace) ? otherTrace.GetString()! : row.Trace,
                                sourceSelector.TryGetProperty("parent", out var otherParent) ? otherParent.GetString()! : row.Parent, selector);
                            sourceRead = sourceLease.Read();
                            sourceDiagnostic = new { buildRows = emitter.Builds.Length,
                                identifierEqual = emitter.Builds.Any(b => b.CompiledView.Identifier == selector.Identifier),
                                hashEqual = emitter.Builds.Any(b => string.Equals(b.CompiledView.SourceChecksum, selector.SourceSha256, StringComparison.OrdinalIgnoreCase)) };
                        }
                        Console.WriteLine(JsonSerializer.Serialize(new { compared = true, bodyEqual = equal,
                            sourceDiagnostic,
                            sourceRead = sourceRead == null ? null : new { state = sourceRead.State, code = sourceRead.Code,
                                disposition = sourceRead.Disposition, sourceClosure = sourceRead.SourceClosure,
                                hostCertificate = sourceRead.HostCertificate, confirmedClaims = sourceRead.ConfirmedClaims,
                                byteRanges = sourceRead.ByteRanges.Length, sourceRanges = sourceRead.SourceRanges.Length },
                            // Original decoder input; anonymous pipe only, never a log/receipt.
                            ownedBody = Convert.ToBase64String(row.Bytes),
                            byteLength = row.Bytes.Length, sourceRanges = mapped.Length, sourceObserved = emitter.State == "OBSERVED",
                            emitterOwnership = emitter.State, emitterCode = emitter.Code, hostCertificate = emitter.HostCertificate,
                            buildTransactionObserved = emitter.State == "OBSERVED" && emitter.Builds.Length > 0 &&
                                emitter.Builds.All(b => b is { State: "PROVEN", Build.TransactionState: "PROVEN" }),
                            helperRows = emitter.Helpers.Select(h => new { occurrence = h.Occurrence, page = h.Page, site = h.Site,
                                state = h.State, code = h.Code, mutationCoverage = h.MutationCoverage,
                                typeBinding = h.TypeBinding, executionCount = h.Executions.Length }),
                            // Source history from SAME native ledger ticket, rechecked live leases.
                            emitterRanges = mapped.Select(r => new { start = r.Start, length = r.Length, occurrence = r.Occurrence,
                                page = r.Page, site = r.Site, disposition = r.Disposition,
                                regions = r.Regions.Select(s => new { start = s.Start, length = s.Length }) }),
                            nativeCompleted = state.NativeCompleted, ledgerState = state.State, ledgerCode = state.Code,
                            parserLineage = "UNVERIFIED", productCapability = "DISABLED", confirmedClaims = 0 }));
                    } catch { Console.WriteLine("{\"compared\":false,\"code\":\"G8_BROWSER_COMPARE_FAILED\"}"); }
                    finally { Array.Clear(received); }
                }
            } finally { await app.StopAsync(); }
        } finally {
            if (retained != null) Array.Clear(retained.Bytes);
            foreach (var binding in bindings) binding.Dispose();
            foreach (var build in ownedBuilds) build.Dispose();
            foreach (string path in paths) File.Delete(path);
        }
        return 0;
    }
}
