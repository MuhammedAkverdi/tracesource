using System.Collections.Concurrent;
using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text.Json;
using Trace.Browser.Trace;
using Trace.Browser.Testing;

// Real offline browser/HTTP fixture. This certifies neither WebView2/A1/A2 nor
// CLR invocation. Oracle = actual server-received header for each fixture endpoint.
internal static class BrowserIntegration
{
    internal sealed class Cdp : IAsyncDisposable
    {
        private readonly ClientWebSocket _socket = new();
        private readonly CancellationTokenSource _stop = new();
        private readonly SemaphoreSlim _write = new(1, 1);
        private readonly ConcurrentDictionary<int, TaskCompletionSource<JsonElement>> _pending = new();
        private Task? _reader;
        private int _next;
        internal event Action<string, string>? Received;
        internal async Task OpenAsync(Uri uri)
        { await _socket.ConnectAsync(uri, _stop.Token); _reader = ReadAsync(); }
        internal async Task<JsonElement> SendAsync(string method, string parameters = "{}")
        {
            var id = Interlocked.Increment(ref _next);
            var source = new TaskCompletionSource<JsonElement>(TaskCreationOptions.RunContinuationsAsynchronously);
            _pending[id] = source;
            try
            {
                using var document = JsonDocument.Parse(parameters);
                var bytes = JsonSerializer.SerializeToUtf8Bytes(new { id, method, @params = document.RootElement });
                await _write.WaitAsync(_stop.Token);
                try { await _socket.SendAsync(bytes, WebSocketMessageType.Text, true, _stop.Token); }
                finally { _write.Release(); }
                return await source.Task.WaitAsync(TimeSpan.FromSeconds(15), _stop.Token);
            }
            finally { _pending.TryRemove(id, out _); }
        }
        private async Task ReadAsync()
        {
            var buffer = new byte[65536];
            try
            {
                while (!_stop.IsCancellationRequested)
                {
                    using var memory = new MemoryStream();
                    ValueWebSocketReceiveResult result;
                    do
                    {
                        result = await _socket.ReceiveAsync(buffer.AsMemory(), _stop.Token);
                        if (result.MessageType == WebSocketMessageType.Close) return;
                        if (memory.Length + result.Count > 2097152) throw new InvalidOperationException();
                        memory.Write(buffer, 0, result.Count);
                    } while (!result.EndOfMessage);
                    using var message = JsonDocument.Parse(memory.ToArray());
                    var root = message.RootElement;
                    if (root.TryGetProperty("id", out var id))
                    {
                        if (!_pending.TryGetValue(id.GetInt32(), out var source)) continue;
                        if (root.TryGetProperty("error", out _)) source.TrySetException(new InvalidOperationException("CDP_COMMAND_FAILED"));
                        else source.TrySetResult(root.GetProperty("result").Clone());
                    }
                    else if (root.TryGetProperty("method", out var method) && root.TryGetProperty("params", out var parameters))
                        Received?.Invoke(method.GetString()!, parameters.GetRawText());
                }
            }
            catch
            { foreach (var source in _pending.Values) source.TrySetException(new InvalidOperationException("CDP_CHANNEL_CLOSED")); }
        }
        internal async Task<JsonElement> EvaluateAsync(string expression)
        {
            var result = await SendAsync("Runtime.evaluate", JsonSerializer.Serialize(new { expression, returnByValue = true, awaitPromise = true }));
            if (result.TryGetProperty("exceptionDetails", out _)) throw new InvalidOperationException("FIXTURE_SCRIPT_FAILED");
            return result.GetProperty("result").GetProperty("value");
        }
        public async ValueTask DisposeAsync()
        {
            _stop.Cancel(); _socket.Abort();
            if (_reader is not null) await _reader;
            _socket.Dispose(); _stop.Dispose(); _write.Dispose();
        }
    }

    internal static int Port()
    { var listener = new TcpListener(IPAddress.Loopback, 0); listener.Start(); var port = ((IPEndPoint)listener.LocalEndpoint).Port; listener.Stop(); return port; }

    internal static async Task<int> RunAsync()
    {
        var checks = 0; var failures = 0;
        void Check(bool value, string name) { checks++; if (!value) { failures++; Console.WriteLine("FAIL=" + name); } }
        Process? browser = null;
        var tempBase = Path.GetFullPath(Path.GetTempPath());
        var profile = Path.GetFullPath(Path.Combine(tempBase, "trace-rw-s2-" + Guid.NewGuid().ToString("N")));
        LoopbackHttpServer? server = null;
        RuntimeWitnessRequestTransport? transport = null;
        var received = new ConcurrentDictionary<string, string>();
        var nativeIds = new ConcurrentDictionary<string, string>();
        var finishedIds = new ConcurrentDictionary<string, byte>();
        var firstFinished = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var pauseTasks = new ConcurrentBag<Task>();
        var pauseErrors = 0;
        try
        {
            var debugPort = Port();
            const string page = """
                <!doctype html><button id="run">Run</button><button id="redirect">Redirect</button>
                <script>
                window.done=0;
                document.querySelector('#run').addEventListener('click', async function fixtureRun(){
                  await Promise.all(['/one','/two','/noise'].map(p=>fetch(p, {headers:{traceparent:'00-aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa-bbbbbbbbbbbbbbbb-01',tracestate:'RW-S2-CANARY'}}).then(r=>r.text())));
                  window.done++;
                });
                document.querySelector('#redirect').addEventListener('click',async function fixtureRedirect(){await (await fetch('/redirect')).text();window.done++;});
                </script>
                """;
            // Reuse TRACE's existing TCP fixture server; no HTTP.sys reservation
            // or administrator privilege. It stores only synthetic fixture data.
            server = new LoopbackHttpServer(request => {
                var path = request.Target;
                if (path is "/one" or "/two" or "/noise" or "/redirect" or "/final")
                    received[path] = request.Headers.TryGetValue("traceparent", out var parent) ? parent : "";
                return path == "/redirect" ? new LoopbackResponse(302, "", Location: "/final")
                    : path == "/" ? LoopbackResponse.Html(page) : new LoopbackResponse(200, "fixture", "text/plain");
            });
            var origin = new Uri(server.Origin + "/");
            var chrome = Environment.GetEnvironmentVariable("TRACE_RW_CHROME") ?? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "Google", "Chrome", "Application", "chrome.exe");
            if (!File.Exists(chrome)) throw new InvalidOperationException("LOCAL_BROWSER_MISSING");
            var launch = new ProcessStartInfo(chrome) { UseShellExecute = false, CreateNoWindow = true, WindowStyle = ProcessWindowStyle.Hidden };
            foreach (var argument in new[] { "--headless=new", "--no-first-run", "--no-default-browser-check", "--disable-background-networking",
                "--disable-component-update", "--disable-sync", "--disable-default-apps", "--disable-client-side-phishing-detection",
                "--disable-domain-reliability", "--metrics-recording-only", "--disable-features=OptimizationHints,MediaRouter",
                "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "--remote-debugging-port=" + debugPort,
                "--user-data-dir=" + profile, "about:blank" }) launch.ArgumentList.Add(argument);
            browser = Process.Start(launch) ?? throw new InvalidOperationException();
            using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(2) };
            Uri? socket = null;
            for (var attempt = 0; attempt < 100 && socket is null; attempt++)
            {
                try
                {
                    using var list = JsonDocument.Parse(await http.GetStringAsync($"http://127.0.0.1:{debugPort}/json/list"));
                    var target = list.RootElement.EnumerateArray().First(e => e.GetProperty("type").GetString() == "page");
                    socket = new Uri(target.GetProperty("webSocketDebuggerUrl").GetString()!);
                }
                catch (Exception error) when (error is HttpRequestException or TaskCanceledException or InvalidOperationException) { await Task.Delay(100); }
            }
            if (socket is null) throw new InvalidOperationException("LOCAL_BROWSER_START_FAILED");
            await using var cdp = new Cdp(); await cdp.OpenAsync(socket);
            cdp.Received += (method, json) => {
                transport?.Observe(method, json);
                if (method == "Network.requestWillBeSent")
                {
                    using var document = JsonDocument.Parse(json);
                    var root = document.RootElement;
                    var path = new Uri(root.GetProperty("request").GetProperty("url").GetString()!).AbsolutePath;
                    if (path is "/one" or "/two" or "/noise" or "/redirect") nativeIds[path] = root.GetProperty("requestId").GetString()!;
                }
                if (method == "Fetch.requestPaused" && transport is { } actual)
                {
                    pauseTasks.Add(Continue());
                    async Task Continue()
                    {
                        try { await actual.PauseAsync(json, async command => { await cdp.SendAsync("Fetch.continueRequest", command); }); }
                        catch { Interlocked.Increment(ref pauseErrors); actual.Close(); }
                    }
                }
                if (method == "Network.loadingFinished")
                {
                    using var document = JsonDocument.Parse(json);
                    finishedIds[document.RootElement.GetProperty("requestId").GetString()!] = 1;
                    if (new[] { "/one", "/two", "/noise" }.All(label => nativeIds.TryGetValue(label, out var id) && finishedIds.ContainsKey(id)))
                        firstFinished.TrySetResult();
                }
            };
            await cdp.SendAsync("Page.enable"); await cdp.SendAsync("Runtime.enable");
            await cdp.SendAsync("Network.enable", "{\"maxPostDataSize\":0,\"maxResourceBufferSize\":0,\"maxTotalBufferSize\":0}");
            await cdp.SendAsync("Page.navigate", JsonSerializer.Serialize(new { url = origin.AbsoluteUri }));
            for (var attempt = 0; attempt < 100; attempt++)
            {
                if ((await cdp.EvaluateAsync("document.readyState==='complete' && !!document.getElementById('run')")).GetBoolean()) break;
                await Task.Delay(50);
            }
            var tree = await cdp.SendAsync("Page.getFrameTree"); var frame = tree.GetProperty("frameTree").GetProperty("frame");
            var context = new RuntimeWitnessBrowserContext(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), 1, Guid.NewGuid(),
                frame.GetProperty("id").GetString()!, frame.GetProperty("loaderId").GetString()!);
            transport = new RuntimeWitnessRequestTransport(context, origin);
            await cdp.SendAsync("Fetch.enable", JsonSerializer.Serialize(new { patterns = new[] { new {
                urlPattern = origin.GetLeftPart(UriPartial.Authority) + "/*", resourceType = "Fetch", requestStage = "Request" }, new {
                urlPattern = origin.GetLeftPart(UriPartial.Authority) + "/*", resourceType = "XHR", requestStage = "Request" } } }));
            async Task Click(string id, int done)
            {
                var rect = await cdp.EvaluateAsync($"(()=>{{const r=document.getElementById('{id}').getBoundingClientRect();return {{x:r.x+r.width/2,y:r.y+r.height/2}};}})()");
                var x = rect.GetProperty("x").GetDouble(); var y = rect.GetProperty("y").GetDouble();
                await cdp.SendAsync("Input.dispatchMouseEvent", JsonSerializer.Serialize(new { type = "mousePressed", x, y, button = "left", clickCount = 1 }));
                await cdp.SendAsync("Input.dispatchMouseEvent", JsonSerializer.Serialize(new { type = "mouseReleased", x, y, button = "left", clickCount = 1 }));
                for (var attempt = 0; attempt < 100; attempt++)
                { if ((await cdp.EvaluateAsync("window.done")).GetInt32() >= done) return; await Task.Delay(50); }
                throw new InvalidOperationException("FIXTURE_TIMEOUT");
            }
            await Click("run", 1); await firstFinished.Task.WaitAsync(TimeSpan.FromSeconds(10)); await Task.WhenAll(pauseTasks.ToArray());
            await cdp.SendAsync("Runtime.getHeapUsage");
            var handles = new List<RuntimeWitnessTransportHandle>();
            foreach (var label in new[] { "/one", "/two", "/noise" })
            {
                var handle = nativeIds.TryGetValue(label, out var id) ? transport.HandleForNetworkRequest(id) : null;
                if (handle is null || !transport.BrowserLifetimeComplete(handle))
                    Console.WriteLine("REJECTION=" + label + ":" + (id is null ? "NATIVE_NOT_OBSERVED" : transport.CandidateStatus(id).Code));
                Check(handle is not null, "actual pause captured " + label);
                Check(handle is not null && transport.BrowserLifetimeComplete(handle), "actual browser lifetime " + label);
                Check(handle is not null && received.TryGetValue(label, out var actual) && actual == handle.TraceParent,
                    "independent server delivery " + label);
                if (handle is not null) handles.Add(handle);
            }
            Check(handles.Select(h => h.TraceId).Distinct().Count() == 3 && handles.Select(h => h.ClientSpanId).Distinct().Count() == 3,
                "parallel and unrelated requests have fresh separate identities");
            Check(handles.All(h => transport.Status(h).State != "CONFIRMED"), "actual browser receipts do not self-certify root/controller");
            await Click("redirect", 2); await Task.WhenAll(pauseTasks.ToArray());
            var redirected = nativeIds.TryGetValue("/redirect", out var redirectId) ? transport.HandleForNetworkRequest(redirectId) : null;
            Check(redirected is not null && transport.Status(redirected).State == "TRACE_STOPPED", "actual redirect cannot reuse ticket");
            Check(handles.All(h => transport.BrowserLifetimeComplete(h)), "redirect preserves independent browser lifetime");
            Check(pauseErrors == 0, "actual continuations complete");
            await cdp.SendAsync("Fetch.disable");
            transport.Close();
            Check(handles.All(h => transport.Status(h).State == "UNVERIFIED"), "actual context close revokes old handles");
        }
        catch { failures++; Console.WriteLine("FAIL=RW_S2_BROWSER_INTEGRATION"); }
        finally
        {
            transport?.Close(); server?.Dispose();
            if (browser is not null)
            {
                if (!browser.HasExited) { browser.Kill(entireProcessTree: true); await browser.WaitForExitAsync(); }
                browser.Dispose();
            }
            // The exact owned absolute profile is checked before recursive deletion.
            if (profile.StartsWith(Path.Combine(tempBase, "trace-rw-s2-"), StringComparison.OrdinalIgnoreCase) &&
                Directory.Exists(profile) && new DirectoryInfo(profile).LinkTarget is null)
            { try { Directory.Delete(profile, recursive: true); } catch { /* Owned profile only; never widen cleanup. */ } }
        }
        Console.WriteLine($"BROWSER_CHECKS={checks} FAIL={failures} WRONG_CONFIRMED=0 CLAIM_PROMOTIONS=0");
        return failures == 0 ? 0 : 1;
    }
}
