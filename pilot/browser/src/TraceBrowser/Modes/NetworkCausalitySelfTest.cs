using System.Diagnostics;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Trace.Browser.Testing;
using Trace.Browser.Trace;

namespace Trace.Browser.Modes;

/// <summary>Real WebView2 A6 ground truth. The fixture owns which listener issues
/// each fetch; no A6 output is used to define the expected operations.</summary>
internal static class NetworkCausalitySelfTest
{
    public static async Task RunAsync(CoreWebView2 core, string origin, NextInteractionController controller,
        SyntheticTraceServer trace, TestLog log)
    {
        log.Section("[V127-A6] real WebView2 synchronous network causality");
        trace.NetworkCausalityBody = SyntheticTraceServer.A6NetworkCausality();
        using var fixture = JsonDocument.Parse(trace.NetworkCausalityBody);
        var snapshot = fixture.RootElement.GetProperty("set").GetProperty("snapshotSha256").GetString()!;
        trace.UiBindingsBody = SyntheticTraceServer.UiBindings().Replace(SyntheticTraceServer.EvidenceSha256, snapshot, StringComparison.Ordinal);
        using var client = new TraceServerClient(new Uri(origin));
        client.Unlock(SyntheticTraceServer.Token);
        var (ready, bindings) = await client.GetUiBindingsAsync();
        log.Check(ready.Outcome == TraceOutcome.Ready && bindings.SnapshotSha256 == snapshot, "A6 fixture snapshot bound");
        var set = await client.GetNetworkCausalityAsync(snapshot);
        log.Check(set.IsReady && set.Callsites.Count > 0, "A6 whole-set receipt accepted", set.Reason);
        var stale = await client.GetNetworkCausalityAsync(new string('0', 64));
        log.Check(!stale.IsReady && stale.Reason == "NETWORK_CAUSALITY_SNAPSHOT_MISMATCH", "stale A6 set refused", stale.Reason);
        var registry = new NetworkCausalityRegistry();
        controller.NetworkCausality = registry;
        log.Check(await registry.RegisterAsync(core, set) == "READY", "A6 V8 breakpoints registered", registry.Reason);
        await SelfTestMode.NavigateAsync(core, origin + "/v127-a6/a6.html");
        await Task.Delay(200);

        var wrongConfirmed = 0;
        var expectedMissed = 0;
        var privacyHits = 0;
        var confirmed = 0;
        var elapsed = new List<double>();
        var streamBodies = new List<string>();
        var memoryBefore = GC.GetTotalMemory(false);
        var sourceLines = SyntheticTraceServer.A6Source().Split('\n');
        var oracleMarkers = new Dictionary<string, string[]>(StringComparer.Ordinal)
        {
            ["direct GET with concurrent background"] = ["get"], ["direct POST"] = ["post"],
            ["two requests one interaction"] = ["two"], ["same callsite five instances"] = ["repeat"],
            ["same endpoint two callsites"] = ["same"], ["safe wrapper"] = ["wrapper"],
            ["nested safe wrapper"] = ["wrapper"], ["ten loopback operations"] = ["ten"],
            ["hundred loopback operations"] = ["hundred"],
            ["two separate listener executions"] = ["listener-a", "listener-b"],
            ["A5-created button"] = ["created"], ["dynamic delegated bank shape"] = ["wrapper"],
            ["new arm same callsite"] = ["get"], ["service worker API initiation only"] = ["get"],
            ["hostile Array.prototype.push"] = ["get"], ["shadow control"] = ["shadow"]
        };
        string? priorHeader = null;
        async Task<InteractionOutcome?> Capture(string id, bool background = false, string? forgedStream = null, string? streamAttack = null)
        {
            var done = new TaskCompletionSource<InteractionOutcome>(TaskCreationOptions.RunContinuationsAsynchronously);
            void Handler(InteractionOutcome value) => done.TrySetResult(value);
            controller.Completed += Handler;
            try
            {
                var state = await controller.ArmAsync(bindings, requireTrusted: true);
                if (state != ArmState.Armed) { log.Check(false, "A6 arm " + id, state.ToString()); return null; }
                if (background) await core.ExecuteScriptAsync("window.a6Background(); window.__a6Poll = setInterval(window.a6Background, 10)");
                if (forgedStream is not null)
                    await core.ExecuteScriptAsync("window.chrome.webview.postMessage(" + JsonSerializer.Serialize(forgedStream) + ")");
                if (streamAttack is not null && controller.StreamingAuthority is { } active)
                {
                    var (activeDocument, activeEpoch) = active.AckIdentity;
                    var header = "TRACET6|" + active.ArmId + "|" + active.ArmKeyForScript + "|" + activeDocument + "|";
                    var injected = streamAttack switch
                    {
                        "generation" => header + (activeEpoch + 1) + "|1|BEGIN|1|1|1|0|0",
                        "gap" => header + activeEpoch + "|3|BEGIN|1|1|1|0|0",
                        "replay" => priorHeader + "1|BEGIN|1|1|1|0|0",
                        _ => throw new InvalidOperationException("Unknown A6 test attack")
                    };
                    await core.ExecuteScriptAsync("window.chrome.webview.postMessage(" + JsonSerializer.Serialize(injected) + ")");
                }
                var watch = Stopwatch.StartNew();
                await TemplateOriginSelfTest.TrustedClickAsync(core, "document.getElementById('" + id + "')");
                if (background) await core.ExecuteScriptAsync("window.a6Background()");
                var outcome = await TemplateOriginSelfTest.WithTimeout(done.Task, TimeSpan.FromSeconds(20));
                if (background) await core.ExecuteScriptAsync("clearInterval(window.__a6Poll)");
                watch.Stop();
                elapsed.Add(watch.Elapsed.TotalMilliseconds);
                log.Write("A6_CLICK_TO_REPORT_MS[" + id + "]=" + watch.Elapsed.TotalMilliseconds.ToString("F1", System.Globalization.CultureInfo.InvariantCulture));
                if (outcome is null) controller.Disarm();
                if (controller.LastNetworkCausalityStream is { } stream) streamBodies.AddRange(stream.Bodies);
                if (controller.LastAuthority is { } completed)
                {
                    var (completedDocument, completedEpoch) = completed.AckIdentity;
                    priorHeader = "TRACET6|" + completed.ArmId + "|" + completed.ArmKeyForScript + "|" + completedDocument + "|" + completedEpoch + "|";
                }
                return outcome;
            }
            finally { controller.Completed -= Handler; }
        }

        void Check(string name, InteractionOutcome? outcome, params string[] expectedRoutes)
        {
            var operations = outcome?.NetworkCausality?.Operations ?? [];
            var actual = operations.Where(item => item.Status == NetworkStatus.Confirmed).Select(item => item.Path ?? "").ToArray();
            var expectedSites = new List<string>();
            foreach (var marker in oracleMarkers.GetValueOrDefault(name, []))
            {
                var line = Array.FindIndex(sourceLines, text => text.Contains("// @A6:" + marker, StringComparison.Ordinal)) + 1;
                expectedSites.AddRange(set.Callsites.Where(site => site.Line == line && site.Support == "SUPPORTED")
                    .OrderBy(site => site.Column).Select(site => site.Id));
            }
            if (expectedSites.Count == 1 && expectedRoutes.Length > 1)
                expectedSites = Enumerable.Repeat(expectedSites[0], expectedRoutes.Length).ToList();
            var confirmedPairs = operations.Where(item => item.Status == NetworkStatus.Confirmed).Select(item => (item.Path ?? "", item.CallsiteId ?? "")).ToArray();
            var exactSites = confirmedPairs.Select(pair => pair.Item2).SequenceEqual(expectedSites);
            confirmed += actual.Length;
            // WRONG CONFIRMED: a CONFIRMED operation that the fixture ground truth does not
            // contain (route/callsite), or ground-truth confirmations in a different order.
            // A missing expected confirmation is a false negative, counted separately.
            var unmatched = expectedRoutes.Length == expectedSites.Count
                ? expectedRoutes.Zip(expectedSites).ToList() : [];
            var wrongHere = 0;
            foreach (var pair in confirmedPairs) if (!unmatched.Remove(pair)) wrongHere++;
            if (wrongHere == 0 && unmatched.Count == 0 && !(actual.SequenceEqual(expectedRoutes) && exactSites)) wrongHere = 1;
            wrongConfirmed += wrongHere;
            expectedMissed += expectedRoutes.Length == expectedSites.Count ? unmatched.Count : expectedRoutes.Length;
            log.Check(actual.SequenceEqual(expectedRoutes), name + " causal routes", string.Join(",", actual));
            log.Check(exactSites, name + " exact fixture source callsites");
            log.Check(outcome?.Execution?.RuntimeHandlerExecution == ExecutionProvenance.Confirmed, name + " A2 root execution sealed");
            if (outcome is not null)
            {
                var report = InteractionReport.Describe(outcome);
                log.Observe("A6:" + name, report);
                if (report.Contains("ACC-PRIVATE-123456", StringComparison.Ordinal)) { privacyHits++; log.Check(false, name + " privacy sentinel absent"); }
            }
        }

        Check("direct GET with concurrent background", await Capture("get", background: true), "/api/history");
        Check("direct POST", await Capture("post"), "/api/history");
        await core.ExecuteScriptAsync("window.a6PushSaved=Array.prototype.push; window.a6Stolen=false; Array.prototype.push=function(v){if(v&&typeof v==='object'&&'token' in v) window.a6Stolen=true; return Reflect.apply(window.a6PushSaved,this,arguments)}");
        Check("hostile Array.prototype.push", await Capture("get"), "/api/history");
        log.Check(await core.ExecuteScriptAsync("window.a6Stolen") == "false", "A6 private operation and V8 token never reach page push override");
        await core.ExecuteScriptAsync("Array.prototype.push=window.a6PushSaved");
        Check("two requests one interaction", await Capture("two"), "/api/first", "/api/second");
        var repeat = await Capture("repeat");
        Check("same callsite five instances", repeat, Enumerable.Repeat("/api/repeat", 5).ToArray());
        log.Check(repeat?.NetworkCausality?.Operations.Select(item => item.Sequence).Distinct().Count() == 5,
            "five operation instances remain distinct");
        var same = await Capture("same");
        Check("same endpoint two callsites", same, "/api/history", "/api/history");
        log.Check(same?.NetworkCausality?.Operations.Select(item => item.CallsiteId).Distinct().Count() == 2,
            "same endpoint does not merge callsites");
        Check("safe wrapper", await Capture("wrapper"), "/api/wrapper");
        Check("nested safe wrapper", await Capture("nested"), "/api/wrapper");
        Check("ten loopback operations", await Capture("ten"), Enumerable.Repeat("/api/ten", 10).ToArray());
        Check("hundred loopback operations", await Capture("hundred"), Enumerable.Repeat("/api/hundred", 100).ToArray());
        Check("two separate listener executions", await Capture("listeners"), "/api/listener-a", "/api/listener-b");
        Check("async continuation unsupported", await Capture("async"));
        Check("await continuation unsupported", await Capture("await"));
        Check("dynamic method unsupported", await Capture("method"));
        Check("AbortController unsupported options", await Capture("abort"));
        Check("no network interaction", await Capture("local"));
        Check("monkey-patched fetch", await Capture("patched"));
        Check("dynamic route", await Capture("dynamic"));
        Check("Request object unsupported", await Capture("request"));
        Check("XHR unsupported", await Capture("xhr"));
        Check("XHR instances and reuse unsupported", await Capture("xhr-reuse"));
        Check("XHR monkey patch unsupported", await Capture("xhr-patch"));
        Check("synthetic Axios interceptor and cancellation unsupported", await Capture("axios"));
        Check("background query continuation unsupported", await Capture("query"));
        Check("native form request unsupported", await Capture("form-submit"));
        Check("anchor navigation request unsupported", await Capture("anchor"));
        Check("location navigation request unsupported", await Capture("location"));
        Check("window open request unsupported", await Capture("popup"));
        var overflow = await Capture("overflow");
        Check("operation overflow refuses all", overflow);
        log.Check(overflow?.NetworkCausality?.Reason == NetworkStatus.Limit, "real operation overflow is sticky");
        Check("private dynamic URL", await Capture("privacy"));
        Check("shadow control", await Capture("shadow"), "/api/history");
        Check("A5-created button", await Capture("created"), "/api/created");
        Check("dynamic delegated bank shape", await Capture("delegated"), "/api/wrapper");
        await core.ExecuteScriptAsync("window.a6ForgedLegacy()");
        Check("forged page-global evidence ignored", await Capture("local"));
        var forgedStream = await Capture("get", forgedStream: "TRACET6|replayed-old-arm|forged");
        Check("page-forged A6 stream refuses confirmation", forgedStream);
        log.Check(forgedStream?.NetworkCausality?.Reason == NetworkStatus.Gap,
            "forged stream leaves a sticky A6 gap");
        foreach (var attack in new[] { "generation", "gap", "replay" })
        {
            var attacked = await Capture("get", streamAttack: attack);
            Check("real stream attack " + attack, attacked);
            log.Check(attacked?.NetworkCausality?.Reason == NetworkStatus.Gap,
                "real stream " + attack + " refuses the entire A6 stream");
        }
        var nextInteraction = await Capture("get");
        Check("new arm same callsite", nextInteraction, "/api/history");
        log.Check(nextInteraction?.NetworkCausality?.InteractionId != repeat?.NetworkCausality?.InteractionId &&
            nextInteraction?.NetworkCausality?.Operations[0].OperationId != repeat?.NetworkCausality?.Operations[0].OperationId,
            "new arm has distinct interaction and operation identity");
        await core.ExecuteScriptAsync("window.a6SwReady=false; navigator.serviceWorker.register('/v127-a6/a6-sw.js').then(()=>navigator.serviceWorker.ready).then(()=>window.a6SwReady=true)");
        var swReady = false;
        for (var attempt = 0; attempt < 100; attempt++)
        {
            if (await core.ExecuteScriptAsync("!!navigator.serviceWorker.controller && window.a6SwReady") == "true") { swReady = true; break; }
            await Task.Delay(50);
        }
        log.Check(swReady, "service worker fixture controls the document");
        await core.ExecuteScriptAsync("window.a6SwIntercepted=false; fetch('/api/history').then(r=>r.text()).then(t=>window.a6SwIntercepted=t==='A6_SW_HANDLED')");
        var intercepted = false;
        for (var attempt = 0; attempt < 100; attempt++)
        {
            if (await core.ExecuteScriptAsync("window.a6SwIntercepted") == "true") { intercepted = true; break; }
            await Task.Delay(50);
        }
        log.Check(intercepted, "service worker fixture handled fetch without server delivery");
        var swOutcome = await Capture("get");
        Check("service worker API initiation only", swOutcome, "/api/history");
        log.Check(swOutcome is not null && InteractionReport.Describe(swOutcome).Contains("request initiations", StringComparison.Ordinal),
            "A6 report limits service-worker case to API initiation");
        await core.ExecuteScriptAsync("navigator.serviceWorker.getRegistrations().then(rs=>Promise.all(rs.map(r=>r.unregister())))");
        // A global lexical binding from a script outside the snapshot shadows the
        // global fetch without changing window.fetch. The static call goes to the
        // fake; a later window.fetch in the same listener must not inherit the
        // site token. Last case: the binding cannot be removed from the document.
        await core.ExecuteScriptAsync("(()=>{const s=document.createElement('script');s.textContent='let fetch=function(){return Promise.resolve(null)}';document.head.appendChild(s)})()");
        log.Check(await core.ExecuteScriptAsync("typeof window.fetch === 'function' && window.fetch !== eval('fetch')") == "true",
            "lexical fetch shadow installed while window.fetch is unchanged");
        Check("lexically shadowed fetch", await Capture("shadow"));
        log.Check(wrongConfirmed == 0, "A6_WRONG_CONFIRMED=0", wrongConfirmed.ToString());
        log.Check(expectedMissed == 0, "A6_EXPECTED_CONFIRMATION_MISSED=0", expectedMissed.ToString());
        log.Check(privacyHits == 0 && streamBodies.All(body => !body.Contains("ACC-PRIVATE-123456", StringComparison.Ordinal)) &&
            !log.Everything.Contains("ACC-PRIVATE-123456", StringComparison.Ordinal), "A6 privacy sentinel absent from stream and test output");
        log.Write("A6_WRONG_CONFIRMED=" + wrongConfirmed);
        log.Write("A6_EXPECTED_CONFIRMATION_MISSED=" + expectedMissed);
        log.Write("A6_CONFIRMED=" + confirmed);
        if (elapsed.Count > 0) log.Write("A6_CLICK_TO_REPORT_MAX_MS=" + elapsed.Max().ToString("F1", System.Globalization.CultureInfo.InvariantCulture));
        log.Write("A6_HOST_MANAGED_MEMORY_DELTA_BYTES=" + (GC.GetTotalMemory(false) - memoryBefore));
    }
}
