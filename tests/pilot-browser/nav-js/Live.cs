using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Windows;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;
using Trace.Browser.Trace;

namespace NavJsReplay;
internal static class Live
{
    static readonly List<object> Results = [];
    internal static int Run()
    {
        int exit = 1;
        var app = new Application(); var view = new WebView2();
        var window = new Window { Content = view, Width = 500, Height = 300, Left = -10000, Top = -10000, ShowActivated = false, ShowInTaskbar = false };
        window.Loaded += async (_, _) => {
            try { await Matrix(view); exit = Results.All(r => JsonSerializer.SerializeToElement(r).GetProperty("passed").GetBoolean()) ? 0 : 1; }
            catch (Exception e) { Console.WriteLine("LIVE_ERROR=" + e.GetType().Name); }
            finally { view.Dispose(); window.Close(); }
        };
        app.Run(window);
        Console.WriteLine(JsonSerializer.Serialize(new { layer = "NATIVE_SOURCE_LINKED_WITNESS", tests = Results.Count,
            wrongConfirmed = Results.Count(r => { var j = JsonSerializer.SerializeToElement(r); return !j.GetProperty("expected").GetBoolean() && j.GetProperty("confirmed").GetBoolean(); }), results = Results }));
        return exit;
    }
    static async Task Matrix(WebView2 view)
    {
        using var reserve = new TcpListener(IPAddress.Loopback, 0); reserve.Start(); var port = ((IPEndPoint)reserve.LocalEndpoint).Port; reserve.Stop();
        var origin = "http://127.0.0.1:" + port;
        using var server = new HttpListener(); server.Prefixes.Add(origin + "/"); server.Start(); string html = "";
        var serving = Task.Run(async () => {
            try { while (true) { var q = await server.GetContextAsync(); var body = q.Request.Url!.AbsolutePath == "/fixture" ? html : "<!doctype html><body>local target</body>";
                q.Response.ContentType = "text/html; charset=utf-8"; await q.Response.OutputStream.WriteAsync(Encoding.UTF8.GetBytes(body)); q.Response.Close(); } }
            catch (HttpListenerException) { } catch (ObjectDisposedException) { }
        });
        var environment = await CoreWebView2Environment.CreateAsync(null, Path.GetFullPath(".trace/nav-js/live-profile"));
        await view.EnsureCoreWebView2Async(environment); var core = view.CoreWebView2;
        var cap = HostCapability.CreateForTest();
        var script = File.ReadAllText("pilot/browser/src/TraceBrowser/Trace/event-registry.js");
        await core.AddScriptToExecuteOnDocumentCreatedAsync(cap.InjectInto(script));
        var verifier = new NavigationCdpVerifier(); await verifier.AttachAsync(core);
        core.NewWindowRequested += (_, e) => e.Handled = true;
        core.Settings.AreDefaultScriptDialogsEnabled = false;
        core.ScriptDialogOpening += (_, _) => { }; // Explicitly leave beforeunload unaccepted.
        ExecutionAuthority? authority = null; NavigationCausalityStream? stream = null;
        core.WebMessageReceived += (_, e) => {
            string? text = null; try { text = e.TryGetWebMessageAsString(); } catch (ArgumentException) { }
            if (text is not null) { authority?.OnMessage(text); stream?.OnMessage(text); }
        };
        var fixtures = new[] {
            ("href", "location.href='/target'", "click", "", true),
            ("window href", "window.location.href='/target'", "click", "", true),
            ("assign", "location.assign('/target')", "click", "", true),
            ("replace", "location.replace('/target')", "click", "", true),
            ("window setter", "window.location='/target'", "click", "", true),
            ("select query", "location.href='/target?type='+this.value", "change", "", true),
            ("same-path query", "location.href='/fixture?type='+this.value", "change", "", true),
            ("timer", "setTimeout(()=>location.href='/target',0)", "click", "", false),
            ("promise", "Promise.resolve().then(()=>location.href='/target')", "click", "", false),
            ("second interaction", "location.href='/target'", "click", "SECOND", false),
            ("popup", "window.open('/target')", "click", "", false),
            ("iframe", "frames[0].location.href='/target'", "click", "FRAME", false),
            ("pushState", "history.pushState(null,'','/target')", "click", "", false),
            ("replaceState", "history.replaceState(null,'','/target')", "click", "", false),
            ("reload", "location.reload()", "click", "", false),
            ("hash", "location.href='#target'", "click", "", false),
            ("same URL", "location.href='/fixture'", "click", "", false),
            ("beforeunload cancelled", "location.href='/target'", "click", "BEFOREUNLOAD", false),
            ("Proxy", "new Proxy(location,{}).href='/target'", "click", "", false),
            ("borrowed realm", "frames[0].location.assign('/target')", "click", "FRAME", false),
            ("eval", "eval(\"location.href='/target'\")", "click", "", false),
            ("Function", "Function(\"location.href='/target'\")()", "click", "", false),
            ("synthetic click", "location.href='/target'", "click", "SYNTHETIC", false),
            ("synthetic select", "location.href='/target?type='+this.value", "change", "SYNTHETIC", false),
            ("manual inline call", "location.href='/target'", "click", "MANUAL", false),
            ("own value getter", "location.href='/target?type='+this.value", "change", "VALUE", false),
            ("replaced handler", "location.href='/target'", "click", "REPLACE", false)
        };
        foreach (var (name, code, type, mode, expected) in fixtures)
        {
            var escaped = WebUtility.HtmlEncode(code);
            var control = type == "change" ? $"<select id='control' onchange=\"{escaped}\"><option>a</option><option>b</option><option>c</option></select>"
                : $"<button id='control' onclick=\"{escaped}\">local control</button>";
            html = "<!doctype html><body>" + control + (mode == "FRAME" ? "<iframe src='/child'></iframe>" : "") + "</body>";
            var ready = new TaskCompletionSource<bool>();
            EventHandler<CoreWebView2NavigationCompletedEventArgs> done = (_, e) => ready.TrySetResult(e.IsSuccess);
            core.NavigationCompleted += done; core.Navigate(origin + "/fixture");
            if (!await ready.Task.WaitAsync(TimeSpan.FromSeconds(15))) throw new InvalidOperationException();
            core.NavigationCompleted -= done;
            authority = ExecutionAuthority.Create(cap, true, type);
            var a = JsonSerializer.Serialize(authority.ArmId); var k = JsonSerializer.Serialize(authority.ArmKeyForScript);
            var ackJson = await core.ExecuteScriptAsync($"(()=>{{const r=window.__traceEventRegistryV2;r.executionStage({a},()=>{{}},()=>false);return r.executionArm({a},{k},{JsonSerializer.Serialize(authority.ArmAuth)},true,{JsonSerializer.Serialize(type)},{JsonSerializer.Serialize(authority.SelectRealmAuth)});}})()");
            if (!authority.AcceptAck(JsonSerializer.Deserialize<string>(ackJson))) throw new InvalidOperationException();
            stream = new NavigationCausalityStream(authority);
            var hash = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(code)));
            await stream.Js.PrepareAsync(core, cap, new HashSet<string> { hash });
            // This native fixture's literal code and element are constructed by
            // the test oracle. Production additionally derives this from A3.
            stream.Js.OriginVerified = true;
            var w = await verifier.OpenAsync(core);
            if (mode == "BEFOREUNLOAD") await core.ExecuteScriptAsync("window.addEventListener('beforeunload',e=>{e.preventDefault();e.returnValue='';})");
            if (mode == "SECOND") await core.ExecuteScriptAsync("window.addEventListener('beforeunload',()=>document.getElementById('control').dispatchEvent(new MouseEvent('click')))");
            if (mode == "MANUAL") await core.ExecuteScriptAsync("document.getElementById('control').addEventListener('click',function(e){this.onclick(e);e.stopImmediatePropagation();},true)");
            if (mode == "VALUE") await core.ExecuteScriptAsync("Object.defineProperty(document.getElementById('control'),'value',{get:()=> 'b'})");
            if (mode == "REPLACE") await core.ExecuteScriptAsync("document.getElementById('control').onclick=()=>location.href='/target'");
            if (mode == "SYNTHETIC") await core.ExecuteScriptAsync(type == "change" ? "document.getElementById('control').dispatchEvent(new Event('change',{bubbles:true}))" : "document.getElementById('control').click()");
            else if (type == "change")
            {
                await core.ExecuteScriptAsync("document.getElementById('control').focus()");
                await core.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent", "{\"type\":\"keyDown\",\"key\":\"ArrowDown\",\"code\":\"ArrowDown\",\"windowsVirtualKeyCode\":40}");
                await core.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent", "{\"type\":\"keyUp\",\"key\":\"ArrowDown\",\"code\":\"ArrowDown\",\"windowsVirtualKeyCode\":40}");
            }
            else
            {
                using var bounds = JsonDocument.Parse(JsonSerializer.Deserialize<string>(await core.ExecuteScriptAsync("(()=>{const r=document.getElementById('control').getBoundingClientRect();return JSON.stringify({x:r.x+r.width/2,y:r.y+r.height/2})})()"))!);
                var x = bounds.RootElement.GetProperty("x").GetDouble(); var y = bounds.RootElement.GetProperty("y").GetDouble();
                foreach (var kind in new[] { "mousePressed", "mouseReleased" }) await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", JsonSerializer.Serialize(new { type = kind, x, y, button = "left", clickCount = 1 }));
            }
            await verifier.CloseAsync(w);
            // A refused/no-nav fixture may still be in this document. This call
            // cannot grant an inline entry; it merely closes the A2 stream.
            try { await core.ExecuteScriptAsync($"window.__traceEventRegistryV2.executionSeal({a},{JsonSerializer.Serialize(authority.SealAuth)})"); } catch (System.Runtime.InteropServices.COMException) { }
            var claim = stream.Evaluate(authority.Evaluate()); var cdp = verifier.Evaluate(w, claim); var final = claim.BindBrowser(cdp);
            var confirmed = final.State == "CONFIRMED";
            Results.Add(new { name, expected, confirmed, passed = expected == confirmed, reason = final.Reason, breakpoints = stream.Js.Sites.Count, cdp = cdp.State });
            await stream.Js.DisposeAsync();
        }
        server.Stop(); await serving;
    }
}
