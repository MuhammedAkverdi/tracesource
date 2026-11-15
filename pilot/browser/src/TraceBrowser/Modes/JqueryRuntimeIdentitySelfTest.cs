using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Trace.Browser.Testing;
using Trace.Browser.Trace;

namespace Trace.Browser.Modes;

// Real browser/CDP locations; all content is synthetic and served on loopback.
internal static class JqueryRuntimeIdentitySelfTest
{
    public static async Task RunAsync(CoreWebView2 core, TestLog log)
    {
        log.Section("[JQ runtime WebView2] identity only / OBSERVED");
        var jquery = JqueryRuntimeIdentityTests.Resource("jquery-3.7.1.min.js");
        var slim = JqueryRuntimeIdentityTests.Resource("jq-runtime-slim.js");
        var migrate = JqueryRuntimeIdentityTests.Resource("jq-runtime-migrate.js");
        var scripts = new Dictionary<string, string>(StringComparer.Ordinal)
        {
            ["/jq.js"] = jquery,
            ["/slim.js"] = slim,
            ["/ambiguous-slim.js"] = JqueryRuntimeIdentityTests.Resource("jq-runtime-ambiguous-slim.js"),
            ["/migrate.js"] = migrate,
            ["/crlf.js"] = jquery.Replace("\n", "\r\n", StringComparison.Ordinal),
            ["/bom.js"] = "\uFEFF" + jquery,
            ["/changed.js"] = jquery + " ",
            ["/bundle.js"] = jquery + "\nwindow.fixtureApp = true;",
            ["/on.js"] = "jQuery.fn.on = function () { return this; };",
            ["/add.js"] = "jQuery.event.add = function () {};",
            ["/dispatch.js"] = "jQuery.event.dispatch = function () {};",
            ["/accessor.js"] = "Object.defineProperty(jQuery.fn, 'on', {get() { window.getterRan = true; throw Error('fixture'); }});",
            ["/no-conflict.js"] = "window.fixtureSecond = jQuery.noConflict(true);",
            ["/spoof-string.js"] = "jQuery.fn.on = function () {}; jQuery.fn.on.toString = function () { return 'function original(){}'; };"
        };
        var pages = new Dictionary<string, string>(StringComparer.Ordinal);
        string Page(params string[] files) => "<!doctype html><html><head><meta charset=utf-8>" +
            string.Join("", files.Select(f => "<script src='" + f + "'></script>")) +
            "</head><body>PRIVATE_CONTENT_SENTINEL<button id='fixture'>fixture</button></body></html>";
        using var server = new LoopbackHttpServer(request =>
            scripts.TryGetValue(request.Target, out var source) ? new(200, source, "text/javascript; charset=utf-8") :
            pages.TryGetValue(request.Target, out var page) ? LoopbackResponse.Html(page) : LoopbackResponse.NotFound());
        using var identity = new JqueryRuntimeIdentity();
        await identity.AttachAsync(core);
        var wrong = 0;
        var index = 0;
        async Task Judge(string name, string expected, string[] files, bool crlf = false)
        {
            var target = "/case-" + ++index + ".html";
            pages[target] = Page(files);
            await SelfTestMode.NavigateAsync(core, server.Origin + target);
            var observation = await identity.ObserveAsync();
            var json = JsonSerializer.Serialize(observation);
            if (json.Contains("CONFIRMED", StringComparison.Ordinal)) wrong++;
            log.Check(observation.State == expected && observation.Observation == "OBSERVED", name, observation.State);
            log.Check(!json.Contains(server.Origin, StringComparison.Ordinal) && !json.Contains("PRIVATE_CONTENT_SENTINEL", StringComparison.Ordinal) &&
                !json.Contains("scriptId", StringComparison.Ordinal) && !json.Contains("jquery@", StringComparison.Ordinal), name + " privacy");
            if (crlf) log.Check(observation.Scripts.Any(s => s.Match.EndsWith("_CRLF", StringComparison.Ordinal)), "real CRLF enum parity");
        }
        await Judge("M2 exact 3.7.1", "MATCH_OFFICIAL", ["/jq.js"]);
        await Judge("catalog 3.6.4 slim", "MATCH_OFFICIAL", ["/slim.js"]);
        await Judge("same bytes shared by seven catalog ids", "UNKNOWN", ["/ambiguous-slim.js"]);
        await Judge("3.7.1 + migrate 3.0.0", "MATCH_OFFICIAL", ["/jq.js", "/migrate.js"]);
        await Judge("CRLF copy", "MATCH_OFFICIAL", ["/crlf.js"], crlf: true);
        await Judge("UTF8 BOM stripped by V8", "MATCH_OFFICIAL", ["/bom.js"]);
        await Judge("one changed byte", "UNKNOWN", ["/changed.js"]);
        await Judge("jquery + app bundle", "UNKNOWN", ["/bundle.js"]);
        foreach (var member in new[] { "on", "add", "dispatch" })
            await Judge(member + " monkey patch", "PATCHED", ["/jq.js", "/" + member + ".js"]);
        await Judge("accessor is not invoked", "PATCHED", ["/jq.js", "/accessor.js"]);
        log.Check(await core.ExecuteScriptAsync("window.getterRan === true") == "false", "getter side effect absent");
        await Judge("spoofed function string cannot mask patch", "PATCHED", ["/jq.js", "/spoof-string.js"]);
        await Judge("two instances + noConflict", "MULTIPLE_INSTANCES", ["/jq.js", "/slim.js", "/no-conflict.js"]);
        await Judge("same bytes loaded twice", "MULTIPLE_INSTANCES", ["/jq.js", "/jq.js"]);
        var staleEpoch = identity.Epoch;
        await Judge("navigation replaces observations", "MATCH_OFFICIAL", ["/jq.js"]);
        log.Check((await identity.ObserveAsync(staleEpoch)).State == "UNKNOWN", "stale document epoch rejected");
        log.Check(wrong == 0, "JQ_RUNTIME_WRONG_CONFIRMED=0");
    }
}
