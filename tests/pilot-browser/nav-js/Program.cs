using System.Text.Json;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Windows;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.Wpf;

namespace NavJsProbe;
internal static class Program
{
    static int Failures;
    static readonly List<object> Results = [];
    [STAThread] static int Main(string[] args)
    {
        var app = new Application(); var view = new WebView2();
        var window = new Window { Title = "TRACE NAV setter probe", Width = 500, Height = 300,
            Left = -10000, Top = -10000, ShowInTaskbar = false, ShowActivated = false, Content = view };
        window.Loaded += async (_, _) => {
            try { await Run(view); if (args.Contains("--matrix")) await Matrix(view.CoreWebView2); } catch (Exception e) { Console.WriteLine("PROBE_ERROR=" + e.GetType().Name); Failures++; }
            finally { view.Dispose(); window.Close(); }
        };
        app.Run(window);
        Console.WriteLine(JsonSerializer.Serialize(new { failures = Failures, results = Results }));
        return Failures == 0 ? 0 : 1;
    }
    static async Task Run(WebView2 view)
    {
        var env = await CoreWebView2Environment.CreateAsync(null, Path.GetFullPath(".trace/nav-js/probe-profile"));
        await view.EnsureCoreWebView2Async(env); var core = view.CoreWebView2;
        await core.CallDevToolsProtocolMethodAsync("Debugger.enable", "{}");
        int pauses = 0, conditions = 0;
        core.GetDevToolsProtocolEventReceiver("Debugger.paused").DevToolsProtocolEventReceived += async (_, _) => {
            pauses++; await core.CallDevToolsProtocolMethodAsync("Debugger.resume", "{}");
        };
        core.WebMessageReceived += (_, e) => { if (e.TryGetWebMessageAsString() == "NAV_PROBE_HIT") conditions++; };
        var ready = new TaskCompletionSource<bool>();
        core.NavigationCompleted += (_, e) => ready.TrySetResult(e.IsSuccess);
        core.NavigateToString("<!doctype html><body>local setter fixture</body>");
        if (!await ready.Task.WaitAsync(TimeSpan.FromSeconds(15))) throw new InvalidOperationException();
        foreach (var item in new[] {
            ("js-control", "(window.navProbeControl=function(){return 1})", "navProbeControl()"),
            ("href-setter", "Object.getOwnPropertyDescriptor(location,'href').set", "location.href='#href'"),
            ("window-location-setter", "Object.getOwnPropertyDescriptor(window,'location').set", "window.location='#window'"),
            ("assign", "location.assign", "location.assign('#assign')"),
            ("replace", "location.replace", "location.replace('#replace')") })
        {
            string? id = null; string? refusal = null; var before = conditions; var beforePauses = pauses;
            using var evaluated = JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Runtime.evaluate",
                JsonSerializer.Serialize(new { expression = item.Item2, returnByValue = false })));
            var value = evaluated.RootElement.GetProperty("result");
            bool function = value.GetProperty("type").GetString() == "function";
            if (function) try {
                using var bp = JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Debugger.setBreakpointOnFunctionCall",
                    JsonSerializer.Serialize(new { objectId = value.GetProperty("objectId").GetString(),
                        condition = "(chrome.webview.postMessage('NAV_PROBE_HIT'),false)" })));
                id = bp.RootElement.GetProperty("breakpointId").GetString();
            } catch (System.Runtime.InteropServices.COMException) { refusal = "NATIVE_FUNCTION_BREAKPOINT_REFUSED"; }
            await core.ExecuteScriptAsync(item.Item3);
            await Task.Delay(150);
            var hits = conditions - before;
            Results.Add(new { operation = item.Item1, function, registered = id != null, refusal, hits, pauses = pauses - beforePauses });
            if (item.Item1 == "js-control" && hits != 1) Failures++;
            if (id != null) await core.CallDevToolsProtocolMethodAsync("Debugger.removeBreakpoint", JsonSerializer.Serialize(new { breakpointId = id }));
        }
        Console.WriteLine("PROBE_RUNTIME=" + core.Environment.BrowserVersionString);
    }

    // Only feasibility observations. This fixture deliberately has no NAV
    // authority, no CONFIRMED/VERIFIED result and no URL/time matching shortcut.
    static async Task Matrix(CoreWebView2 core)
    {
        using var reserve = new TcpListener(IPAddress.Loopback, 0); reserve.Start();
        var port = ((IPEndPoint)reserve.LocalEndpoint).Port; reserve.Stop();
        var origin = $"http://127.0.0.1:{port}";
        using var server = new HttpListener(); server.Prefixes.Add(origin + "/"); server.Start();
        string html = "";
        var serving = Task.Run(async () => {
            try { while (true) {
                var q = await server.GetContextAsync();
                var body = q.Request.Url!.AbsolutePath == "/fixture" ? html : "<!doctype html><body>local target</body>";
                q.Response.ContentType = "text/html; charset=utf-8";
                await q.Response.OutputStream.WriteAsync(Encoding.UTF8.GetBytes(body)); q.Response.Close();
            } } catch (HttpListenerException) { } catch (ObjectDisposedException) { }
        });
        EventHandler<CoreWebView2NewWindowRequestedEventArgs> popup = (_, e) => e.Handled = true;
        EventHandler<CoreWebView2ScriptDialogOpeningEventArgs> dialog = (_, _) => { }; // beforeunload: leave unaccepted
        core.NewWindowRequested += popup; core.ScriptDialogOpening += dialog;
        core.Settings.AreDefaultScriptDialogsEnabled = false;
        var events = new List<string>(); int hits = 0; bool? trusted = null;
        EventHandler<CoreWebView2WebMessageReceivedEventArgs> message = (_, e) => {
            var m = e.TryGetWebMessageAsString();
            if (m == "NAV_MATRIX_HIT") { hits++; events.Add("SETTER_BREAKPOINT"); }
            else if (m == "NAV_MATRIX_ROOT|1" || m == "NAV_MATRIX_ROOT|0") {
                trusted = m.EndsWith('1'); events.Add(trusted == true ? "TRUSTED_ROOT" : "SYNTHETIC_ROOT");
            }
        };
        var requested = core.GetDevToolsProtocolEventReceiver("Page.frameRequestedNavigation");
        var document = core.GetDevToolsProtocolEventReceiver("Network.requestWillBeSent");
        EventHandler<CoreWebView2DevToolsProtocolEventReceivedEventArgs> reason = (_, e) => {
            using var d = JsonDocument.Parse(e.ParameterObjectAsJson);
            if (d.RootElement.TryGetProperty("reason", out var r)) {
                var text = r.GetString(); if (text is "scriptInitiated" or "reload" or "anchorClick") events.Add("CDP_REASON_" + text);
                else events.Add("CDP_REASON_OTHER");
            }
        };
        EventHandler<CoreWebView2DevToolsProtocolEventReceivedEventArgs> request = (_, e) => {
            using var d = JsonDocument.Parse(e.ParameterObjectAsJson);
            if (d.RootElement.TryGetProperty("type", out var t) && t.GetString() == "Document") {
                var p = d.RootElement.GetProperty("initiator");
                var kind = p.GetProperty("type").GetString();
                var stack = p.TryGetProperty("stack", out var s) && s.TryGetProperty("callFrames", out var f) ? f.GetArrayLength() : 0;
                events.Add("CDP_DOCUMENT_" + (kind is "script" or "other" ? kind : "unknown") + "_STACK_" + stack);
            }
        };
        core.WebMessageReceived += message;
        requested.DevToolsProtocolEventReceived += reason; document.DevToolsProtocolEventReceived += request;
        await core.CallDevToolsProtocolMethodAsync("Page.enable", "{}");
        await core.CallDevToolsProtocolMethodAsync("Network.enable", "{\"maxPostDataSize\":0,\"maxResourceBufferSize\":0,\"maxTotalBufferSize\":0}");
        try {
            var cases = new[] {
                ("literal-href", true, "", "location.href='/target'", "click", "href"),
                ("literal-assign", true, "", "location.assign('/target')", "click", "assign"),
                ("literal-replace", true, "", "location.replace('/target')", "click", "replace"),
                ("select-inline", true, "", "location.href='/target?choice='+this.value", "change", "href"),
                ("delayed-timeout", false, "", "setTimeout(()=>location.href='/target',30)", "click", "href"),
                ("delayed-promise", false, "", "Promise.resolve().then(()=>location.href='/target')", "click", "href"),
                ("second-interaction", false, "other.onclick=()=>location.href='/target'", "other.click()", "click", "href"),
                ("window-open", false, "", "window.open('/target')", "click", "href"),
                ("iframe-location", false, "", "frame.contentWindow.location.href='/target'", "click", "href"),
                ("history-pushstate", false, "", "history.pushState({},'', '/target')", "click", "href"),
                ("history-replacestate", false, "", "history.replaceState({},'', '/target')", "click", "href"),
                ("location-reload", false, "", "location.reload()", "click", "href"),
                ("hash-change", false, "", "location.href='#local'", "click", "href"),
                ("same-url", false, "", "location.href=location.href", "click", "href"),
                ("beforeunload-cancel", false, "onbeforeunload=e=>{e.preventDefault();e.returnValue=''}", "location.href='/target'", "click", "href"),
                ("proxy-location", false, "window.proxyLocation=new Proxy(location,{})", "proxyLocation.href='/target'", "click", "href"),
                ("other-realm-setter", false, "", "Object.getOwnPropertyDescriptor(frame.contentWindow.location,'href').set.call(location,'/target')", "click", "href"),
                ("eval-call", false, "", "eval(\"location.href='/target'\")", "click", "href"),
                ("function-call", false, "", "Function(\"location.href='/target'\")()", "click", "href"),
                ("synthetic-select", false, "", "location.href='/target?choice='+this.value", "synthetic-change", "href"),
                ("synthetic-click", false, "", "location.href='/target'", "synthetic-click", "href")
            };
            foreach (var c in cases) {
                await core.ExecuteScriptAsync("onbeforeunload=null");
                var eventType = c.Item5.Contains("change") ? "change" : "click";
                var element = eventType == "change" ? "select" : "button";
                html = "<!doctype html><body><" + element + " id='button' style='width:180px;height:45px' on" + eventType + "=\"" +
                    WebUtility.HtmlEncode(c.Item4) + "\">" + (element == "select" ? "<option value='one'>one</option><option value='two'>two</option>" : "local action") +
                    "</" + element + "><button id='other'>second</button><iframe id='frame' src='/frame'></iframe><script>" +
                    "document.addEventListener('" + eventType + "',e=>chrome.webview.postMessage('NAV_MATRIX_ROOT|'+(e.isTrusted?'1':'0')),true);" +
                    c.Item3 + ";</script>";
                var ready = new TaskCompletionSource<bool>();
                void Done(object? _, CoreWebView2NavigationCompletedEventArgs e) => ready.TrySetResult(e.IsSuccess);
                core.NavigationCompleted += Done;
                core.Navigate(origin + "/fixture");
                try { if (!await ready.Task.WaitAsync(TimeSpan.FromSeconds(15))) throw new InvalidOperationException(); }
                finally { core.NavigationCompleted -= Done; }
                await Task.Delay(120);
                string? id = null;
                var expression = c.Item6 == "href" ? "Object.getOwnPropertyDescriptor(location,'href').set" : "location." + c.Item6;
                using var evaluated = JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Runtime.evaluate", JsonSerializer.Serialize(new { expression })));
                try {
                    using var bp = JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Debugger.setBreakpointOnFunctionCall", JsonSerializer.Serialize(new {
                        objectId = evaluated.RootElement.GetProperty("result").GetProperty("objectId").GetString(),
                        condition = "(chrome.webview.postMessage('NAV_MATRIX_HIT'),false)" })));
                    id = bp.RootElement.GetProperty("breakpointId").GetString();
                } catch (System.Runtime.InteropServices.COMException) { }
                hits = 0; trusted = null; events.Clear();
                if (c.Item5 == "synthetic-change") await core.ExecuteScriptAsync("button.dispatchEvent(new Event('change',{bubbles:true}))");
                else if (c.Item5 == "synthetic-click") await core.ExecuteScriptAsync("button.click()");
                else if (eventType == "change") {
                    await core.ExecuteScriptAsync("button.focus()");
                    await core.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent", "{\"type\":\"keyDown\",\"key\":\"ArrowDown\",\"code\":\"ArrowDown\",\"windowsVirtualKeyCode\":40}");
                    await core.CallDevToolsProtocolMethodAsync("Input.dispatchKeyEvent", "{\"type\":\"keyUp\",\"key\":\"ArrowDown\",\"code\":\"ArrowDown\",\"windowsVirtualKeyCode\":40}");
                } else {
                    var xy = JsonSerializer.Deserialize<double[]>(await core.ExecuteScriptAsync("(()=>{const r=button.getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()"))!;
                    foreach (var type in new[] { "mousePressed", "mouseReleased" }) await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", JsonSerializer.Serialize(new { type, x=xy[0], y=xy[1], button="left", clickCount=1 }));
                }
                await Task.Delay(300);
                Results.Add(new { operation=c.Item1, layer="NATIVE_FEASIBILITY_OBSERVED", expectedSupported=c.Item2, registered=id!=null, hits, trusted, order=events.ToArray() });
                if (id != null) try { await core.CallDevToolsProtocolMethodAsync("Debugger.removeBreakpoint", JsonSerializer.Serialize(new { breakpointId=id })); } catch (System.Runtime.InteropServices.COMException) { }
            }
        } finally {
            core.WebMessageReceived -= message; requested.DevToolsProtocolEventReceived -= reason; document.DevToolsProtocolEventReceived -= request;
            core.NewWindowRequested -= popup; core.ScriptDialogOpening -= dialog;
            server.Stop(); await serving;
        }
    }
}
