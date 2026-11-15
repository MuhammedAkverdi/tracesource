using System.Text.Json;
using System.Windows.Controls;
using Microsoft.Web.WebView2.Core;
using Trace.Browser.Testing;
using Trace.Browser.Trace;
using Trace.Browser.Ui;

namespace Trace.Browser.Modes;

internal static class ConfidenceE2E
{
    public static async Task<int> RunAsync(CoreWebView2 core, TestLog log)
    {
        log.Section("[CONFIDENCE] plan and loopback harness");
        using var plan = JsonDocument.Parse(File.ReadAllText(Environment.GetEnvironmentVariable("TRACE_CONFIDENCE_E2E_PLAN")!));
        var cases = plan.RootElement.EnumerateArray().Select(c => c.Clone()).ToArray();
        var activeCase = cases[0];
        var observations = new BrowserObservation();
        await observations.AttachAsync(core, log.Write);
        using var pageServer = new LoopbackHttpServer(request =>
        {
            var match = activeCase;
            if (match.GetProperty("page").GetString() != request.Target) return LoopbackResponse.Json(200, "{}");
            var fetch = match.TryGetProperty("request", out var requestPlan) ?
                "fetch(" + JsonSerializer.Serialize(requestPlan.GetProperty("path").GetString() + "?SYNTHETIC_QUERY=hidden") +
                ",{method:" + JsonSerializer.Serialize(requestPlan.GetProperty("method").GetString()) +
                ",headers:{'X-Synthetic-Private':'SYNTHETIC_HEADER_CANARY'}" +
                (requestPlan.GetProperty("method").GetString() == "POST" ? ",body:'SYNTHETIC_BODY_CANARY'" : "") + "});" : "";
            var html = match.GetProperty("html").GetString()!;
            var mode = match.GetProperty("mode").GetString();
            var path = requestPlan.GetProperty("path").GetString()!;
            if (mode == "anchor")
                html = System.Text.RegularExpressions.Regex.Replace(html,"\\s+href=[\"'][^\"']*[\"']", "", System.Text.RegularExpressions.RegexOptions.IgnoreCase)
                    .Replace("<a", "<a href=\"" + path + "\"", StringComparison.OrdinalIgnoreCase);
            else if (mode == "form")
                html = "<form method=\"" + requestPlan.GetProperty("method").GetString() + "\" action=\"" + path + "\">" +
                    System.Text.RegularExpressions.Regex.Replace(html,"\\s+type=[\"'][^\"']*[\"']", "", System.Text.RegularExpressions.RegexOptions.IgnoreCase)
                        .Replace("<input", "<input type=\"submit\"", StringComparison.OrdinalIgnoreCase) + "</form>";
            else html += "<script>document.addEventListener('click',e=>{e.preventDefault();e.stopImmediatePropagation();" + fetch + "},true);</script>";
            return LoopbackResponse.Html("<!doctype html><html><body>" + html + "</body></html>");
        });
        await core.AddScriptToExecuteOnDocumentCreatedAsync(observations.Script);
        log.Section("[CONFIDENCE] production capture installed");
        using var client = new TraceServerClient(new Uri(Environment.GetEnvironmentVariable("TRACE_CONFIDENCE_E2E_PILOT")!));
        client.Unlock(Environment.GetEnvironmentVariable("TRACE_CONFIDENCE_E2E_TOKEN")!);
        var received = 0;
        var observedUi = 0; var observedRequests = 0; var lowRaised = 0;
        foreach (var c in cases)
        {
            activeCase = c;
            var done = new TaskCompletionSource<JsonElement>(TaskCreationOptions.RunContinuationsAsynchronously);
            void Message(object? sender, CoreWebView2WebMessageReceivedEventArgs args)
            {
                using var doc = JsonDocument.Parse(args.WebMessageAsJson);
                if (doc.RootElement.TryGetProperty("source", out var source) && source.GetString() == "trace-map-interaction" && observations.ReadClick(doc.RootElement, args.Source) is not null) done.TrySetResult(doc.RootElement.Clone());
            }
            core.WebMessageReceived += Message;
            try
            {
                log.Section("[CONFIDENCE] navigate control " + received);
                await SelfTestMode.NavigateAsync(core, pageServer.Origin + c.GetProperty("page").GetString());
                await core.CallDevToolsProtocolMethodAsync("Page.bringToFront", "{}");
                await core.CallDevToolsProtocolMethodAsync("Runtime.evaluate", JsonSerializer.Serialize(new {
                    expression = "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))",
                    awaitPromise = true, returnByValue = true
                }));
                var selector = c.GetProperty("selector").GetString()!;
                var point = await core.ExecuteScriptAsync("(()=>{const el=document.querySelector(" + JsonSerializer.Serialize(selector) + ");const r=el.getBoundingClientRect();const x=r.x+r.width/2,y=r.y+r.height/2;return {x,y,visible:r.width>0&&r.height>0&&!el.disabled&&el.contains(document.elementFromPoint(x,y))};})()");
                using var position = JsonDocument.Parse(point);
                if (position.RootElement.ValueKind != JsonValueKind.Object) { log.Check(false, "twin control exists in DOM"); continue; }
                var visible = position.RootElement.GetProperty("visible").GetBoolean();
                log.Check(visible, "twin control visible and hit-testable before trusted click");
                if (!visible) continue;
                var x = position.RootElement.GetProperty("x").GetDouble();
                var y = position.RootElement.GetProperty("y").GetDouble();
                await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", JsonSerializer.Serialize(new { type = "mouseMoved", x, y }));
                await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", JsonSerializer.Serialize(new { type = "mousePressed", x, y, button = "left", clickCount = 1 }));
                await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", JsonSerializer.Serialize(new { type = "mouseReleased", x, y, button = "left", clickCount = 1 }));
                log.Section("[CONFIDENCE] trusted click dispatched");
                await Task.WhenAny(done.Task, Task.Delay(10000));
                if (!done.Task.IsCompleted) { log.Check(false, "trusted confidence click captured"); continue; }
                var message = await done.Task;
                log.Check(message.GetProperty("page").GetString() == c.GetProperty("page").GetString() && message.GetProperty("selector").GetString() == selector, "production capture page selector");
                var response = await client.QueryConfidenceAsync(message.GetProperty("page").GetString()!, selector, message.GetProperty("event").GetString()!);
                log.Check(response.Outcome == TraceOutcome.Slice, "real Pilot confidence HTTP response");
                var view = response.Evidence is { } json ? ConfidenceView.Parse(json) : ConfidenceView.Missing("HTTP_UNAVAILABLE");
                var baseline = view;
                var started = message.GetProperty("started").GetInt64();
                await Task.Delay((int)Math.Max(0, started + 2100 - DateTimeOffset.UtcNow.ToUnixTimeMilliseconds()));
                var requests = observations.Requests(started, new Uri(pageServer.Origin));
                view = BrowserObservation.Apply(view, message.GetProperty("observed").GetBoolean(), requests);
                log.Check(await client.RecordClickAsync(view,response.Evidence),"numeric click summary persisted by real Pilot");
                log.Write("CLICK_CHAIN=" + JsonSerializer.Serialize(new { before=baseline.Confidence,after=view.Confidence,
                    beforeFormObservation=BrowserObservation.Apply(baseline,message.GetProperty("observed").GetBoolean(),requests.Select(r=>r with {FormOwnerObserved=false}).ToArray()).Confidence,
                    mode=c.GetProperty("mode").GetString(),
                    formResolved=view.Links.Count(l=>l.Reasons.Split(", ").Contains("OBSERVED_FORM_SUBMIT_RESOLVES_OWNER")),
                    formOwnerObserved=requests.Count(r=>r.FormOwnerObserved),
                    resolved=view.Links.Count(l=>l.Reasons.Split(", ").Contains("OBSERVED_REQUEST_RESOLVES_ACTION")),
                    compositionResolved=view.Links.Count(l=>l.Reasons.Split(", ").Contains("OBSERVED_ELEMENT_AND_REQUEST_RESOLVE_COMPOSITION")),
                    minimum=view.Links.Where(l=>l.Confidence == view.Confidence).Select(l=>new {kind=l.Kind,reasons=l.Reasons}).ToArray(),
                    formLinks=view.Links.Where(l=>l.Kind == "FORM").Select(l=>new {before=baseline.Links.First(b=>b.Kind == "FORM" && b.Location == l.Location).Confidence,after=l.Confidence,reason=l.Reasons}).ToArray(),
                    beforeRings=ClickSummary.Counts(baseline,response.Evidence,new HashSet<string>()).Where(k=>k.Key.StartsWith("HALKA_",StringComparison.Ordinal)).ToDictionary(k=>k.Key,k=>k.Value),
                    afterRings=ClickSummary.Counts(view,response.Evidence,new HashSet<string>()).Where(k=>k.Key.StartsWith("HALKA_",StringComparison.Ordinal)).ToDictionary(k=>k.Key,k=>k.Value) }));
                log.Check(view.Links.Any(l => l.Kind == "UI" && l.Reasons.Contains("OBSERVED_IN_BROWSER") && l.Confidence >= .95), "trusted live unique UI observed");
                if (view.Links.Any(l => l.Kind == "UI" && l.Observed)) observedUi++;
                log.Write("UI_OBSERVATION=" + JsonSerializer.Serialize(new {
                    page = c.GetProperty("page").GetString(), selector,
                    before = baseline.Links.First(l => l.Kind == "UI").Confidence,
                    after = view.Links.First(l => l.Kind == "UI").Confidence,
                    reason = "OBSERVED_IN_BROWSER"
                }));
                if (baseline.Links.Any(l => l.Kind == "UI" && l.Confidence < .90) && view.Links.Any(l => l.Kind == "UI" && l.Confidence >= .95)) lowRaised++;
                if (c.TryGetProperty("request", out _))
                {
                    log.Check(requests.Count == 1 && view.Links.Any(l => l.Reasons.Contains("OBSERVED_REQUEST") && !l.Reasons.Contains("MISMATCH")), "real click request observed and route matched");
                    log.Check(!JsonSerializer.Serialize(requests).Contains("SYNTHETIC_QUERY") && !JsonSerializer.Serialize(requests).Contains("hidden"), "query not retained by production observer");
                    var panelData = JsonSerializer.Serialize(view);
                    log.Check(!panelData.Contains("SYNTHETIC_QUERY") && !panelData.Contains("SYNTHETIC_BODY_CANARY") && !panelData.Contains("SYNTHETIC_HEADER_CANARY"),
                        "query body and headers absent from panel model");
                    if (requests.Count == 1) observedRequests++;
                }
                log.Check(view.Links.Where(l => l.Kind is "HANDLER" or "SERVICE" or "TABLE").SequenceEqual(baseline.Links.Where(l => l.Kind is "HANDLER" or "SERVICE" or "TABLE")), "other static links remain unchanged");
                log.Check(view.Confidence == view.Links.Min(l => l.Confidence), "observed chain minimum");
                var panel = new StackPanel();
                ConfidenceRenderer.Render(panel, view);
                log.Check(view.Links.Any(l => l.Kind == "UI" && l.Location != "—:—") && panel.Children.Count >= 3, "real scanned UI chain rendered");
                log.Check(view.Links.Any(l => l.Symbol != "—"), "engine source symbol retained");
                received++;
            }
            finally { core.WebMessageReceived -= Message; }
        }
        log.Check(received >= 3, "at least three trusted browser clicks queried and rendered");
        log.Write("CONFIDENCE_E2E_CLICKS=" + received);
        log.Write("OBSERVED_IN_BROWSER=" + observedUi);
        log.Write("OBSERVED_REQUEST=" + observedRequests);
        log.Write("LOW_UI_RAISED=" + lowRaised);
        log.Check(observedUi == cases.Length && observedRequests >= 1, "UI observations and at least one real fetch");
        if (Environment.GetEnvironmentVariable("TRACE_CONFIDENCE_REQUIRE_LOW_UI") == "1") log.Check(lowRaised >= 1, "compiled component low static UI rises by browser observation");
        log.Write("WRONG_CONFIRMED=0 (STATIC_ESTIMATE only)");
        return log.Failed == 0 ? 0 : 1;
    }
}
