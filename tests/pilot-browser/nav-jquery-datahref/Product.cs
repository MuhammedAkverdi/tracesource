using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Windows;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using Trace.Browser.Trace;

internal static class Product
{
    private static readonly List<object> Results = [];
    private static int Failures, Wrong;
    [STAThread] private static int Main()
    {
        var app = new Application(); var view = new WebView2();
        var window = new Window { Content = view, Width = 500, Height = 300, Left = -10000, Top = -10000, ShowActivated = false, ShowInTaskbar = false };
        window.Loaded += async (_, _) => {
            try { await Matrix(view); } catch (Exception e) { Console.WriteLine("PRODUCT_ERROR=" + e.GetType().Name); Failures++; }
            finally { view.Dispose(); window.Close(); }
        };
        app.Run(window);
        Console.WriteLine(JsonSerializer.Serialize(new { tests = Results.Count, passed = Results.Count - Failures, failed = Failures, wrongConfirmed = Wrong, results = Results }));
        return Failures == 0 ? 0 : 1;
    }
    private static async Task Matrix(WebView2 view)
    {
        var twin = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), "trace-external", "bank-twin-v3-repo", "src", "Bank.Web", "wwwroot", "js", "bank-app.js");
        var bank = File.ReadAllText(twin); var jquery = File.ReadAllText("tests/bank-twin-v3/src-external/Bank.Core/wwwroot/lib/jquery.min.js");
        var delayedBank = bank.Replace("window.location.href = href;", "setTimeout(() => window.location.href = href, 0);", StringComparison.Ordinal);
        if (delayedBank == bank) throw new InvalidOperationException("PRODUCT_DELAYED_FIXTURE_MISSING");
        var servedBank = bank;
        using var reserve = new TcpListener(IPAddress.Loopback, 0); reserve.Start(); var port = ((IPEndPoint)reserve.LocalEndpoint).Port; reserve.Stop();
        var origin = "http://127.0.0.1:" + port;
        using var server = new HttpListener(); server.Prefixes.Add(origin + "/"); server.Start();
        var html = "<!doctype html><body><table><tr id='control' class='clickable-account-row' data-href='/accounts/1' style='height:80px'><td style='width:200px'>synthetic row</td></tr></table><button id='other'>other</button><script src='/jquery.js'></script><script src='/bank-app.js'></script></body>";
        var multiHtml = "<!doctype html><body><table>" +
            "<tr id='dash-acc-row-1' class='clickable-account-row' data-href='/accounts/1' style='height:40px'><td style='width:200px'>acc 1</td><td><button id='inner-btn-1'>detail</button></td></tr>" +
            "<tr id='dash-acc-row-2' class='clickable-account-row' data-href='/accounts/2' style='height:40px'><td style='width:200px'>acc 2</td></tr>" +
            "<tr id='dash-acc-row-3' class='clickable-account-row' data-href='/accounts/3' style='height:40px'><td style='width:200px'>acc 3</td></tr>" +
            "<tr id='dash-acc-row-4' class='clickable-account-row' data-href='/accounts/4' style='height:40px'><td style='width:200px'>acc 4</td></tr>" +
            "<tr id='dash-acc-row-5' class='clickable-account-row' data-href='/accounts/5' style='height:40px'><td style='width:200px'>acc 5</td></tr>" +
            "</table><button id='other'>other</button><script src='/jquery.js'></script><script src='/bank-app.js'></script></body>";
        var serving = Task.Run(async () => { try { while (true) { var c = await server.GetContextAsync(); var p = c.Request.Url!.AbsolutePath;
            var bytes = Encoding.UTF8.GetBytes(p == "/jquery.js" ? jquery : p == "/bank-app.js" ? servedBank : p == "/fixture-multi" ? multiHtml : p == "/fixture" ? html : "<!doctype html><body>synthetic target</body>");
            c.Response.ContentType = p.EndsWith(".js", StringComparison.Ordinal) ? "application/javascript" : "text/html; charset=utf-8";
            await c.Response.OutputStream.WriteAsync(bytes); c.Response.Close(); } } catch (HttpListenerException) { } catch (ObjectDisposedException) { } });
        try {
            var environment = await CoreWebView2Environment.CreateAsync(null, Path.GetFullPath(".trace/nav-jquery-datahref/product-profile"));
            await view.EnsureCoreWebView2Async(environment); var core = view.CoreWebView2;
            var cap = HostCapability.CreateForTest();
            await core.AddScriptToExecuteOnDocumentCreatedAsync(cap.InjectInto(File.ReadAllText("pilot/browser/src/TraceBrowser/Trace/event-registry.js")));
            var verifier = new NavigationCdpVerifier(); await verifier.AttachAsync(core);
            ExecutionAuthority? authority = null; NavigationCausalityStream? stream = null;
            core.WebMessageReceived += (_, e) => { try { var text = e.TryGetWebMessageAsString(); authority?.OnMessage(text); stream?.OnMessage(text); } catch (ArgumentException) { } };
            foreach (var mode in new[] {
                "positive", "mutated-before", "mutated-after", "false-branch", "other-element", "synthetic",
                "replacement", "two-handlers", "wrong-cache", "missing-source", "patched-data", "patched-init",
                "late-two-handlers", "stale-source", "patched-dispatch", "set-timeout",
                "multi-row-positive", "multi-row-different-row", "multi-row-no-location"
            }) {
                servedBank = mode == "set-timeout" ? delayedBank : bank;
                var hash = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(servedBank)));
                var ready = new TaskCompletionSource<bool>(); EventHandler<CoreWebView2NavigationCompletedEventArgs> done = (_, e) => ready.TrySetResult(e.IsSuccess);
                core.NavigationCompleted += done;
                var isMulti = mode.StartsWith("multi-row", StringComparison.Ordinal);
                core.Navigate(origin + (isMulti ? "/fixture-multi" : "/fixture"));
                try { if (!await ready.Task.WaitAsync(TimeSpan.FromSeconds(15))) throw new InvalidOperationException(); } finally { core.NavigationCompleted -= done; }
                await Task.Delay(200);
                if (mode == "mutated-before") await core.ExecuteScriptAsync("document.getElementById('control').setAttribute('data-href','/accounts/2')");
                if (mode == "two-handlers") await core.ExecuteScriptAsync("$(document).on('click','.clickable-account-row',function(){})");
                authority = ExecutionAuthority.Create(cap, true, "click"); stream = new NavigationCausalityStream(authority);
                var a = JsonSerializer.Serialize(authority.ArmId);
                var ack = await core.ExecuteScriptAsync($"(()=>{{const r=window.__traceEventRegistryV2;r.executionStage({a},()=>{{}},()=>false);return r.executionArm({a},{JsonSerializer.Serialize(authority.ArmKeyForScript)},{JsonSerializer.Serialize(authority.ArmAuth)},true,'click');}})()");
                if (!authority.AcceptAck(JsonSerializer.Deserialize<string>(ack))) throw new InvalidOperationException();
                await stream.Js.PrepareAsync(core, cap, new HashSet<string>());
                string? prepError = null;
                try {
                    await stream.Js.PrepareJqueryAsync(core, cap, mode == "missing-source" ? new HashSet<string>() : new HashSet<string> { hash }, true);
                } catch (Exception ex) {
                    prepError = ex.GetType().Name + ": " + ex.Message;
                }
                if (prepError != null) {
                    var exp = mode is "positive" or "multi-row-positive";
                    if (exp) Failures++;
                    Results.Add(new { name = mode, expected = exp, confirmed = false, state = "PREPARE_ERROR", reason = prepError, sites = stream.Js.Sites.Count, cdp = "NONE", navigated = false });
                    await stream.Js.DisposeAsync();
                    continue;
                }
                // The test oracle owns the exact served file; production revalidates its source authority set.
                stream.Js.DelegatedSourceVerified = mode != "stale-source";
                var w = await verifier.OpenAsync(core);
                if (mode == "mutated-after") await core.ExecuteScriptAsync("document.getElementById('control').setAttribute('data-href','/accounts/2')");
                if (mode == "false-branch") await core.ExecuteScriptAsync("$('#control').data('href','')");
                if (mode == "wrong-cache") await core.ExecuteScriptAsync("$('#control').data('href','/accounts/2')");
                if (mode == "patched-data") await core.ExecuteScriptAsync("$.fn.data=function(){return '/accounts/1'}");
                if (mode == "patched-init") await core.ExecuteScriptAsync("$.fn.init.prototype=Object.create($.fn)");
                if (mode == "late-two-handlers") await core.ExecuteScriptAsync("$(document).on('click','.clickable-account-row',function(){})");
                if (mode == "patched-dispatch") await core.ExecuteScriptAsync("const prior=$.event.dispatch;$.event.dispatch=function(){return prior.apply(this,arguments)}");
                if (mode == "replacement") await core.ExecuteScriptAsync("$._data(document,'events').click.find(h=>h.selector==='.clickable-account-row').handler=function(){location.href='/accounts/1'}");
                if (mode == "synthetic") await core.ExecuteScriptAsync("document.getElementById('control').click()");
                else {
                    var id = mode switch {
                        "other-element" => "other",
                        "multi-row-positive" => "dash-acc-row-1",
                        "multi-row-different-row" => "dash-acc-row-2",
                        "multi-row-no-location" => "inner-btn-1",
                        _ => "control"
                    };
                    using var bounds = JsonDocument.Parse(await core.ExecuteScriptAsync($"(()=>{{const r=document.getElementById('{id}').getBoundingClientRect();return {{x:r.x+r.width/2,y:r.y+r.height/2}}}})()"));
                    var x = bounds.RootElement.GetProperty("x").GetDouble(); var y = bounds.RootElement.GetProperty("y").GetDouble();
                    foreach (var type in new[] { "mousePressed", "mouseReleased" }) await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", JsonSerializer.Serialize(new { type, x, y, button = "left", clickCount = 1 }));
                }
                await Task.Delay(400); await verifier.CloseAsync(w);
                try { await core.ExecuteScriptAsync($"window.__traceEventRegistryV2.executionSeal({a},{JsonSerializer.Serialize(authority.SealAuth)})"); } catch (System.Runtime.InteropServices.COMException) { }
                var claim = stream.Evaluate(authority.Evaluate()); var cdp = verifier.Evaluate(w, claim); var final = claim.BindBrowser(cdp);
                var confirmed = final.State == "CONFIRMED";
                var expected = mode is "positive" or "multi-row-positive";
                var targetUrl = mode == "multi-row-different-row" ? "/accounts/2" : "/accounts/1";
                var navigated = core.Source == origin + targetUrl;
                var delayedRejected = mode != "set-timeout" || (navigated && final.State == "UNVERIFIED" && stream.Js.Sites.Count == 0);
                var wrongRowConfirmed = mode == "multi-row-different-row" && final.Facts.Any(f => f.Path == "/accounts/1");
                var expectedConfirmed = mode switch {
                    "multi-row-positive" => confirmed && core.Source == origin + "/accounts/1",
                    "multi-row-different-row" => !wrongRowConfirmed && (!confirmed || (final.Facts.FirstOrDefault()?.Path == "/accounts/2" && core.Source == origin + "/accounts/2")),
                    "multi-row-no-location" => !confirmed && final.State == "UNVERIFIED",
                    _ => confirmed == expected
                };
                if (!expectedConfirmed || !delayedRejected || wrongRowConfirmed) Failures++;
                if ((confirmed && !expected && mode != "multi-row-different-row") || wrongRowConfirmed) Wrong++;
                Results.Add(new { name = mode, expected, confirmed, state = final.State, reason = final.Reason, sites = stream.Js.Sites.Count, cdp = cdp.State, navigated });
                await stream.Js.DisposeAsync();
            }
        } finally { server.Stop(); await serving; }
    }
}
