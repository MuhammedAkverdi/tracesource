using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Windows;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;

// Feasibility observations only. No product authority, bodies, URLs, names or
// function arguments are persisted. The real twin scripts are read-only.
internal static class Program
{
    private static readonly List<object> Results = [];
    private static int Failures;
    [STAThread] private static int Main()
    {
        var app = new Application();
        var view = new WebView2();
        var window = new Window { Content = view, Width = 500, Height = 300,
            Left = -10000, Top = -10000, ShowActivated = false, ShowInTaskbar = false };
        window.Loaded += async (_, _) => {
            try { await RunAsync(view); }
            catch (Exception e) { Console.WriteLine("PROBE_ERROR=" + e.GetType().Name); Failures++; }
            finally { view.Dispose(); window.Close(); }
        };
        app.Run(window);
        Console.WriteLine(JsonSerializer.Serialize(new { layer = "OBSERVED_NOT_AUTHORITY", failures = Failures, results = Results }));
        return Failures == 0 ? 0 : 1;
    }
    private static string Hash(byte[] bytes) => Convert.ToHexStringLower(SHA256.HashData(bytes));
    private static async Task RunAsync(WebView2 view)
    {
        var twin = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),
            "trace-external", "bank-twin-v3-repo", "src", "Bank.Web", "wwwroot");
        // V3 serves jQuery from the Bank.Core static asset, whose local fixture
        // is checked into the test corpus; Bank.Web has no local jquery file.
        var jquery = File.ReadAllBytes("tests/bank-twin-v3/src-external/Bank.Core/wwwroot/lib/jquery.min.js");
        var bank = File.ReadAllBytes(Path.Combine(twin, "js", "bank-app.js"));
        using var reserve = new TcpListener(IPAddress.Loopback, 0);
        reserve.Start(); var port = ((IPEndPoint)reserve.LocalEndpoint).Port; reserve.Stop();
        var origin = "http://127.0.0.1:" + port;
        using var server = new HttpListener(); server.Prefixes.Add(origin + "/"); server.Start();
        string html = "";
        var serving = Task.Run(async () => {
            try {
                while (true) {
                    var context = await server.GetContextAsync();
                    var path = context.Request.Url!.AbsolutePath;
                    var bytes = path == "/jquery.js" ? jquery : path == "/bank-app.js" ? bank :
                        Encoding.UTF8.GetBytes(path == "/fixture" ? html : "<!doctype html><body>synthetic destination</body>");
                    context.Response.ContentType = path.EndsWith(".js", StringComparison.Ordinal) ? "application/javascript" : "text/html; charset=utf-8";
                    await context.Response.OutputStream.WriteAsync(bytes); context.Response.Close();
                }
            } catch (HttpListenerException) { } catch (ObjectDisposedException) { }
        });
        try {
            var environment = await CoreWebView2Environment.CreateAsync(null, Path.GetFullPath(".trace/nav-jquery-datahref/profile"));
            await view.EnsureCoreWebView2Async(environment); var core = view.CoreWebView2;
            await core.CallDevToolsProtocolMethodAsync("Network.enable", "{}");
            await core.CallDevToolsProtocolMethodAsync("Debugger.enable", "{}");
            await core.AddScriptToExecuteOnDocumentCreatedAsync("window.addEventListener('click',e=>chrome.webview.postMessage(e.isTrusted?'TRUSTED':'SYNTHETIC'),true)");
            foreach (var delegated in new[] { false, true }) {
                html = delegated
                    ? "<!doctype html><body><table><tr id='dash-acc-row-1' class='clickable-account-row' data-href='/accounts/1' style='height:80px'><td style='width:200px'>synthetic row</td></tr></table><script src='/jquery.js'></script><script src='/bank-app.js'></script></body>"
                    : "<!doctype html><body><button id='control' style='width:200px;height:80px' onclick=\"window.location.href='/accounts/1'\">synthetic inline</button></body>";
                var ready = new TaskCompletionSource<bool>();
                EventHandler<CoreWebView2NavigationCompletedEventArgs> completed = (_, e) => ready.TrySetResult(e.IsSuccess);
                core.NavigationCompleted += completed; core.Navigate(origin + "/fixture");
                try { if (!await ready.Task.WaitAsync(TimeSpan.FromSeconds(15))) throw new InvalidOperationException(); }
                finally { core.NavigationCompleted -= completed; }
                await Task.Delay(150);
                var request = new TaskCompletionSource<JsonElement>(); var trusted = false;
                var receiver = core.GetDevToolsProtocolEventReceiver("Network.requestWillBeSent");
                EventHandler<CoreWebView2DevToolsProtocolEventReceivedEventArgs> network = (_, e) => {
                    using var doc = JsonDocument.Parse(e.ParameterObjectAsJson); var value = doc.RootElement;
                    if (value.TryGetProperty("type", out var type) && type.GetString() == "Document" &&
                        value.GetProperty("request").GetProperty("url").GetString() == origin + "/accounts/1") request.TrySetResult(value.Clone());
                };
                EventHandler<CoreWebView2WebMessageReceivedEventArgs> message = (_, e) => {
                    try { if (e.TryGetWebMessageAsString() == "TRUSTED") trusted = true; } catch (ArgumentException) { }
                };
                receiver.DevToolsProtocolEventReceived += network; core.WebMessageReceived += message;
                try {
                    var id = delegated ? "dash-acc-row-1" : "control";
                    using var bounds = JsonDocument.Parse(await core.ExecuteScriptAsync($"(()=>{{const r=document.getElementById('{id}').getBoundingClientRect();return {{x:r.x+r.width/2,y:r.y+r.height/2}}}})()"));
                    var x = bounds.RootElement.GetProperty("x").GetDouble(); var y = bounds.RootElement.GetProperty("y").GetDouble();
                    foreach (var type in new[] { "mousePressed", "mouseReleased" })
                        await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", JsonSerializer.Serialize(new { type, x, y, button = "left", clickCount = 1 }));
                    var observed = await request.Task.WaitAsync(TimeSpan.FromSeconds(15));
                    await Task.Delay(100);
                    var initiator = observed.GetProperty("initiator"); var stack = initiator.GetProperty("stack");
                    var frames = stack.GetProperty("callFrames");
                    var sole = frames.GetArrayLength() == 1 && !stack.TryGetProperty("parent", out _) && !stack.TryGetProperty("parentId", out _);
                    // Same strict stack-shape predicate as the unchanged independent oracle.
                    var passed = trusted && initiator.GetProperty("type").GetString() == "script" && sole;
                    if (!passed) Failures++;
                    Results.Add(new { caseId = delegated ? "BT2-039_SOURCE" : "INLINE_CONTROL", trusted, method = observed.GetProperty("request").GetProperty("method").GetString(),
                        initiatorType = initiator.GetProperty("type").GetString(), frameCount = frames.GetArrayLength(), soleSynchronousFrame = sole,
                        parent = stack.TryGetProperty("parent", out _) || stack.TryGetProperty("parentId", out _),
                        scripts = frames.EnumerateArray().Select(f => new { identity = Hash(Encoding.UTF8.GetBytes("nav-script\0" + f.GetProperty("scriptId").GetString()))[..32],
                            line = f.GetProperty("lineNumber").GetInt32(), column = f.GetProperty("columnNumber").GetInt32() }).ToArray(),
                        sourceSha256 = delegated ? Hash(bank) : null, jquerySha256 = delegated ? Hash(jquery) : null, passed });
                } finally { receiver.DevToolsProtocolEventReceived -= network; core.WebMessageReceived -= message; }
            }
        } finally { server.Stop(); await serving; }
    }
}
