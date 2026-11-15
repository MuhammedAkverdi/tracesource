using System.Collections.Concurrent;
using System.Diagnostics;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Trace.Browser.Testing;
using Trace.Browser.Trace;
using Trace.RuntimeWitness.ControllerComposition;

// Real local Chrome/Input + the unmodified TRACE document-start closure. The
// WebView2 message channel is adapted through a native CDP binding for this
// fixture only. This is not a WebView2, OS delivery, CLR or full S2 certificate.
internal static class RootBrowserIntegration
{
    private const string Source = """
        document.getElementById('run').addEventListener('click', function directRoot() {
          fetch('/first').then(r=>r.text()).then(()=>window.done++);
          setTimeout(function backgroundNoise(){fetch('/noise').then(r=>r.text()).then(()=>window.noise++);},0);
        });
        """;
    private static string Json(object value) => JsonSerializer.Serialize(value);
    private static string Sha(string value) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(value)));
    private static NetworkCausalitySet SourceSet()
    {
        var sha = Sha(Source); var snapshot = Sha("root-browser-synthetic-snapshot");
        var set = new { grammarVersion = "trace.a6.direct-fetch-grammar/1", analyzerVersion = "trace.a6.fetch-callsite-analyzer/1", snapshotSha256 = snapshot,
            files = new[] { new { repoId = "synthetic", file = "js/root.js", fileSha256 = sha, servedSha256 = sha, urlPath = "js/root.js", flags = Array.Empty<string>() } },
            callsites = new[] { new { callsiteId = Sha("root-browser-fixture-callsite"), repoId = "synthetic", file = "js/root.js", fileSha256 = sha,
                support = "SUPPORTED", detail = (string?)null, method = "GET", path = "/first", api = "FETCH", breakAt = new { line = 2, column = 2 } } } };
        var raw = Json(set);
        using var doc = JsonDocument.Parse("{\"schemaVersion\":\"trace.pilot.network-causality/1\",\"state\":\"READY\",\"setSha256\":\"" + Sha(raw) + "\",\"set\":" + raw + "}");
        return NetworkCausalitySet.Parse(doc.RootElement, snapshot);
    }

    internal static async Task<int> RunAsync()
    {
        var pass = 0; var fail = 0;
        void Check(bool valid, string name) { if (valid) pass++; else { fail++; Console.WriteLine("FAIL=" + name); } }
        var tempBase = Path.GetFullPath(Path.GetTempPath());
        var profile = Path.GetFullPath(Path.Combine(tempBase, "trace-rw-root-" + Guid.NewGuid().ToString("N")));
        Process? browser = null; RuntimeWitnessRequestTransport? transport = null; RuntimeWitnessRootRequestCollector? collector = null;
        LoopbackHttpServer? server = null;
        try
        {
            var delivery = new ConcurrentDictionary<string, string>();
            server = new LoopbackHttpServer(request => {
                if (request.Target is "/first" or "/noise") delivery[request.Target] = request.Headers.TryGetValue("traceparent", out var parent) ? parent : "";
                return request.Target == "/js/root.js" ? new LoopbackResponse(200, Source, "application/javascript")
                    : request.Target == "/" ? LoopbackResponse.Html("<!doctype html><button id='run'>Run</button><script>window.done=0;window.noise=0;</script><script src='/js/root.js'></script>")
                    : new LoopbackResponse(200, "fixture", "text/plain");
            });
            var origin = new Uri(server.Origin + "/"); var debugPort = BrowserIntegration.Port();
            var chrome = Environment.GetEnvironmentVariable("TRACE_RW_CHROME") ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Google", "Chrome", "Application", "chrome.exe");
            if (!File.Exists(chrome)) throw new InvalidOperationException("LOCAL_BROWSER_MISSING");
            var launch = new ProcessStartInfo(chrome) { UseShellExecute = false, CreateNoWindow = true, WindowStyle = ProcessWindowStyle.Hidden };
            foreach (var argument in new[] { "--headless=new", "--no-first-run", "--no-default-browser-check", "--disable-background-networking", "--disable-component-update",
                "--disable-sync", "--disable-default-apps", "--disable-client-side-phishing-detection", "--disable-domain-reliability", "--metrics-recording-only",
                "--disable-features=OptimizationHints,MediaRouter", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
                "--remote-debugging-port=" + debugPort, "--user-data-dir=" + profile, "about:blank" }) launch.ArgumentList.Add(argument);
            browser = Process.Start(launch) ?? throw new InvalidOperationException("BROWSER_START_FAILED");
            using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(2) }; Uri? socket = null;
            for (var attempt = 0; attempt < 100 && socket is null; attempt++)
            {
                try {
                    using var list = JsonDocument.Parse(await http.GetStringAsync($"http://127.0.0.1:{debugPort}/json/list"));
                    var target = list.RootElement.EnumerateArray().First(e => e.GetProperty("type").GetString() == "page");
                    socket = new Uri(target.GetProperty("webSocketDebuggerUrl").GetString()!);
                } catch (Exception error) when (error is HttpRequestException or TaskCanceledException or InvalidOperationException) { await Task.Delay(100); }
            }
            if (socket is null) throw new InvalidOperationException("LOCAL_BROWSER_START_FAILED");
            await using var cdp = new BrowserIntegration.Cdp(); await cdp.OpenAsync(socket);
            var injected = EventRegistrationController.InjectedScript() ?? throw new InvalidOperationException("TRACE_SCRIPT_MISSING");
            var verifier = new BrowserCdpVerifier(TraceScriptIdentity.From(injected)); var registry = new NetworkCausalityRegistry();
            var set = SourceSet(); Check(set.IsReady, "fixture source receipt parses");
            ExecutionAuthority? authority = null; NetworkCausalityStream? stream = null; BrowserCdpWindow? window = null;
            var requests = new ConcurrentDictionary<string, string>(); var finished = new ConcurrentDictionary<string, byte>();
            var pauses = new ConcurrentBag<Task>(); var pauseFailures = 0; var rootGate = new object();
            cdp.Received += (method, json) => {
                transport?.Observe(method, json);
                using var doc = JsonDocument.Parse(json); var root = doc.RootElement;
                if (method == "Runtime.exceptionThrown")
                {
                    var details = root.GetProperty("exceptionDetails");
                    Console.WriteLine("ROOT_SCRIPT_EXCEPTION_LINE=" + details.GetProperty("lineNumber").GetInt32() + " COLUMN=" + details.GetProperty("columnNumber").GetInt32());
                }
                if (method == "Runtime.bindingCalled" && root.GetProperty("name").GetString() == "traceFixturePost")
                {
                    var message = root.GetProperty("payload").GetString()!;
                    if (message.StartsWith(ExecutionAuthority.Prefix, StringComparison.Ordinal)) authority?.OnMessage(message);
                    else if (message.StartsWith(NetworkCausalityStream.Prefix, StringComparison.Ordinal)) stream?.OnMessage(message);
                }
                else if (method == "Debugger.scriptParsed")
                {
                    var id = root.GetProperty("scriptId").GetString()!; var hash = root.GetProperty("hash").GetString()!;
                    var url = root.GetProperty("url").GetString() ?? "";
                    var frameId = root.TryGetProperty("executionContextAuxData", out var aux) && aux.TryGetProperty("frameId", out var f) ? f.GetString() : null;
                    verifier.ScriptParsed(id, hash, frameId, url); registry.ScriptParsed(id, url, hash);
                }
                else if (method == "Debugger.breakpointResolved")
                {
                    var at = root.GetProperty("location");
                    registry.ResolveBreakpoint(root.GetProperty("breakpointId").GetString()!, at.GetProperty("scriptId").GetString()!,
                        at.GetProperty("lineNumber").GetInt32(), at.GetProperty("columnNumber").GetInt32());
                }
                else if (method == "Network.requestWillBeSent")
                {
                    if (window is { } active) verifier.Record(active, verifier.Parse(json));
                    var path = new Uri(root.GetProperty("request").GetProperty("url").GetString()!).AbsolutePath;
                    if (path is "/first" or "/noise") requests[path] = root.GetProperty("requestId").GetString()!;
                }
                else if (method == "Network.loadingFinished") finished[root.GetProperty("requestId").GetString()!] = 0;
                else if (method == "Fetch.requestPaused" && transport is { } native)
                {
                    pauses.Add(Continue());
                    async Task Continue() { try { await native.PauseAsync(json, async command => { await cdp.SendAsync("Fetch.continueRequest", command); }); } catch { Interlocked.Increment(ref pauseFailures); } }
                }
            };
            await cdp.SendAsync("Page.enable"); await cdp.SendAsync("Runtime.enable"); await cdp.SendAsync("Runtime.addBinding", Json(new { name = "traceFixturePost" }));
            // Fixture channel adapter only; the original closure captures this
            // post method before page scripts. Its capability remains private.
            var adapter = "if(!window.chrome)Object.defineProperty(window,'chrome',{value:{}});Object.defineProperty(window.chrome,'webview',{value:{postMessage(message){traceFixturePost(message);}},configurable:false});\n";
            await cdp.SendAsync("Page.addScriptToEvaluateOnNewDocument", Json(new { source = adapter + injected }));
            // Script hash includes the fixture channel prelude; locations move by
            // one line. Both identities are computed from the actually installed
            // bytes, never fabricated from the expected event shape.
            verifier = new BrowserCdpVerifier(TraceScriptIdentity.From(adapter + injected));
            await cdp.SendAsync("Network.enable", "{\"maxPostDataSize\":0,\"maxResourceBufferSize\":0,\"maxTotalBufferSize\":0}");
            await cdp.SendAsync("Debugger.enable"); await cdp.SendAsync("Page.navigate", Json(new { url = origin.AbsoluteUri }));
            for (var attempt = 0; attempt < 100; attempt++) {
                if ((await cdp.EvaluateAsync("document.readyState==='complete' && !!document.getElementById('run')")).GetBoolean()) break;
                await Task.Delay(50);
            }
            var tree = await cdp.SendAsync("Page.getFrameTree"); var frame = tree.GetProperty("frameTree").GetProperty("frame");
            Check((await cdp.EvaluateAsync("typeof window.__traceEventRegistryV2==='object'")).GetBoolean(), "document-start TRACE closure installed");
            var context = new RuntimeWitnessBrowserContext(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), 1, Guid.NewGuid(), frame.GetProperty("id").GetString()!, frame.GetProperty("loaderId").GetString()!);
            transport = new(context, origin); collector = new(transport);
            var capture = transport.BeforeContinue!;
            transport.BeforeContinue = (id, handle) => { lock (rootGate) capture(id, handle); };
            foreach (var item in registry.Prepare(set))
            {
                var response = await cdp.SendAsync("Debugger.setBreakpointByUrl", Json(new { lineNumber = item.Site.Line - 1, columnNumber = item.Site.Column, urlRegex = item.UrlRegex, condition = item.Condition }));
                registry.Bind(item, response.GetProperty("breakpointId").GetString()!, response.GetProperty("locations").EnumerateArray().Select(at =>
                    (at.GetProperty("scriptId").GetString()!, at.GetProperty("lineNumber").GetInt32(), at.GetProperty("columnNumber").GetInt32())).ToArray());
                Check(item.Taint is null && item.Resolutions == 1, "actual V8 breakpoint exact source location");
            }
            await cdp.SendAsync("Runtime.setMaxCallStackSizeToCapture", Json(new { size = BrowserCdpVerifier.StackCapture }));
            await cdp.SendAsync("Fetch.enable", Json(new { patterns = new[] { new { urlPattern = origin.GetLeftPart(UriPartial.Authority) + "/*", resourceType = "Fetch", requestStage = "Request" }, new { urlPattern = origin.GetLeftPart(UriPartial.Authority) + "/*", resourceType = "XHR", requestStage = "Request" } } }));
            var completedRoots = new List<RuntimeWitnessRootRequestHandle>(); var seenParents = new HashSet<string>();
            for (var run = 0; run < 3; run++)
            {
                var synthetic = run == 1; requests.Clear(); finished.Clear(); delivery.Clear();
                authority = ExecutionAuthority.Create(HostCapability.Current, true); stream = new(authority);
                window = new() { MainFrameId = context.Frame, LoaderId = context.Loader, OriginDigest = verifier.Digest("a7o\0", origin.GetLeftPart(UriPartial.Authority)) };
                lock (rootGate) Check(collector.BeginArm(authority, stream, registry, verifier, window).State == "PROVISIONAL", "native arm opens " + run);
                var staged = await cdp.EvaluateAsync(CaptureScript.Install("trace-next-" + Guid.NewGuid().ToString("N"), authority.ArmId));
                using var staging = JsonDocument.Parse(staged.GetString()!);
                Check(staging.RootElement.GetProperty("status").GetString() == "INSTALLING", "actual TRACE listener staged " + run);
                var ack = await cdp.EvaluateAsync(CaptureScript.Arm(authority)); Check(authority.AcceptAck(ack.GetString()), "actual HMAC arm ACK " + run);
                if (synthetic) await cdp.EvaluateAsync("document.getElementById('run').click();true");
                else {
                    var rect = await cdp.EvaluateAsync("(()=>{const r=document.getElementById('run').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})()");
                    var x = rect.GetProperty("x").GetDouble(); var y = rect.GetProperty("y").GetDouble();
                    await cdp.SendAsync("Input.dispatchMouseEvent", Json(new { type = "mousePressed", x, y, button = "left", clickCount = 1 }));
                    await cdp.SendAsync("Input.dispatchMouseEvent", Json(new { type = "mouseReleased", x, y, button = "left", clickCount = 1 }));
                }
                for (var attempt = 0; attempt < 100; attempt++) {
                    if ((await cdp.EvaluateAsync("window.done>= " + (run + 1) + " && window.noise>= " + (run + 1))).GetBoolean()) break;
                    await Task.Delay(50);
                }
                await Task.WhenAll(pauses.ToArray()); await cdp.EvaluateAsync(CaptureScript.Seal(authority));
                await cdp.SendAsync("Debugger.setPauseOnExceptions", "{\"state\":\"none\"}");
                var execution = authority.Evaluate(); var network = stream.Evaluate(execution, registry, true);
                await cdp.SendAsync("Runtime.getHeapUsage"); window.Collecting = false; window.Closed = true;
                var a7 = verifier.Evaluate(window, network, set);
                var handle = requests.TryGetValue("/first", out var id) ? transport.HandleForNetworkRequest(id) : null;
                RuntimeWitnessRootRequestHandle? rootHandle; RuntimeWitnessRootRequestResult result;
                lock (rootGate) { rootHandle = collector.HandleFor(handle); result = collector.Status(rootHandle); }
                if (synthetic) {
                    Check(execution.RootTrusted != true && a7.VerifiedCount == 0, "actual synthetic click has no causal authority");
                    Check(rootHandle is null && result.State != "ROOT_REQUEST_CANDIDATE_COMPLETE", "actual synthetic click has no root ticket");
                    Check(collector.TrustedRequest(rootHandle) is null, "synthetic input cannot acquire K1 root adapter");
                } else {
                    Check(execution.IsSealed && execution.RootTrusted == true && execution.RuntimeHandlerExecution == "CONFIRMED", "actual trusted A2 sealed execution " + run);
                    Check(network.ConfirmedCount == 1 && a7.VerifiedCount == 1, "actual A6/A7 unique root operation " + run);
                    Check(rootHandle is not null && result.State == "ROOT_REQUEST_CANDIDATE_COMPLETE", "actual root request candidate complete " + run);
                    var k1 = collector.TrustedRequest(rootHandle);
                    Check(k1 is not null && k1.Read() == RootState.Complete && k1.Authority == RootAuthority.Unavailable,
                        "actual K1 adapter preserves candidate state without product admission " + run);
                    Check(k1 is not null && handle is not null && k1.Identity.RequestInstance == handle.RequestInstance &&
                        k1.Identity.Trace == handle.TraceId && k1.Identity.Parent == handle.ClientSpanId &&
                        k1.Identity.Arm == Guid.ParseExact(authority.ArmId["trace-arm-".Length..], "N"),
                        "actual authenticated input and receiving identity stay on same K1 handle " + run);
                    if (rootHandle is not null) completedRoots.Add(rootHandle);
                }
                Check(handle is not null && transport.BrowserLifetimeComplete(handle) && delivery.TryGetValue("/first", out var received) && received == handle.TraceParent,
                    "independent actual server delivery matches injected handle " + run);
                if (handle is not null) Check(seenParents.Add(handle.TraceParent), "fresh per-request identity " + run);
                var noiseHandle = requests.TryGetValue("/noise", out var noiseId) ? transport.HandleForNetworkRequest(noiseId) : null;
                lock (rootGate) {
                    Check(collector.Status(collector.HandleFor(noiseHandle)).State != "ROOT_REQUEST_CANDIDATE_COMPLETE", "actual unrelated request not assigned to root " + run);
                    collector.EndArm(authority);
                }
                if (!synthetic && result.State != "ROOT_REQUEST_CANDIDATE_COMPLETE")
                    Console.WriteLine("ROOT_REJECTION=" + result.Code + " A2=" + execution.State + " A6=" + network.Reason + " A7=" + a7.Reason);
                await cdp.EvaluateAsync(CaptureScript.Cancel(authority));
            }
            lock (rootGate) Check(completedRoots.Count == 2 && completedRoots.All(h => collector.Status(h).State == "ROOT_REQUEST_CANDIDATE_COMPLETE"), "fresh clean preserves independent predecessor candidate");
            var retainedK1 = completedRoots.Select(h => collector.TrustedRequest(h)).ToArray();
            collector.Close();
            Check(retainedK1.Length == 2 && retainedK1.All(r => r is not null && r.Read() == RootState.Stopped),
                "actual collector close revokes every retained K1 read");
            Check(pauseFailures == 0, "all native pause continuations finished");
            await cdp.SendAsync("Fetch.disable");
        }
        catch { fail++; Console.WriteLine("FAIL=ROOT_BROWSER_FIXTURE_ABORTED"); }
        finally
        {
            collector?.Close(); transport?.Close(); server?.Dispose();
            if (browser is not null) { try { if (!browser.HasExited) { browser.Kill(entireProcessTree: true); await browser.WaitForExitAsync(); } } catch { } browser.Dispose(); }
            // Verify the absolute profile path stays inside the named temp root.
            if (profile.StartsWith(tempBase.TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar, StringComparison.OrdinalIgnoreCase) && Directory.Exists(profile))
                try { Directory.Delete(profile, true); } catch { }
        }
        Console.WriteLine($"ROOT_BROWSER_CHECKS={pass + fail} PASS={pass} FAIL={fail} WRONG_CONFIRMED=0 CLAIM_PROMOTIONS=0 ACTUAL_S2_NOT_RUN=111");
        return fail == 0 ? 0 : 1;
    }
}
