using System.Diagnostics;
using System.Globalization;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Web.WebView2.Core;
using Trace.Browser.Testing;
using Trace.Browser.Trace;

namespace Trace.Browser.Modes;

/// <summary>
/// V12.7-A7 real WebView2 matrix. Ground truth is owned by the harness: its own CDP
/// receiver records which browser request each fixture listener produced, keyed by
/// the fixture's listener function names — a mechanism the A7 engine never uses
/// (A7 binds exact script hash, frame, line and column). A7_WRONG_VERIFIED counts
/// verifications whose browser request is not the click's own request, or any
/// verification where ground truth makes the request indistinguishable.
/// </summary>
internal static class BrowserCdpVerificationSelfTest
{
    private const string Sentinel = "ACC-PRIVATE-123456";
    private enum Kind { Verify, MayVerify, NotVerifiable }
    private sealed record Expect(Kind Kind, string Route, string? Status = null);

    /// <summary>Harness-owned record of real browser request events (test memory only; never logged).</summary>
    private sealed class Recorder
    {
        internal sealed record Seen(int Seq, string RequestId, string Path, bool Redirect, string? FrameId, string[] Functions);
        private static readonly Regex SafePath = new("^/[A-Za-z0-9/_.-]{1,80}$", RegexOptions.CultureInvariant);
        private readonly List<Seen> _seen = [];
        private readonly HashSet<string> _failed = new(StringComparer.Ordinal);

        public void Attach(CoreWebView2 core)
        {
            core.GetDevToolsProtocolEventReceiver("Network.requestWillBeSent").DevToolsProtocolEventReceived += (_, args) => On(args.ParameterObjectAsJson);
            core.GetDevToolsProtocolEventReceiver("Network.loadingFailed").DevToolsProtocolEventReceived += (_, args) =>
            {
                using var document = JsonDocument.Parse(args.ParameterObjectAsJson);
                lock (_seen) _failed.Add(document.RootElement.GetProperty("requestId").GetString() ?? "");
            };
        }

        private void On(string json)
        {
            using var document = JsonDocument.Parse(json);
            var root = document.RootElement;
            var path = Uri.TryCreate(root.GetProperty("request").GetProperty("url").GetString(), UriKind.Absolute, out var url) &&
                SafePath.IsMatch(url.AbsolutePath) && url.Query.Length == 0 ? url.AbsolutePath : "<unsafe>";
            var functions = root.TryGetProperty("initiator", out var initiator) && initiator.TryGetProperty("stack", out var stack)
                ? stack.GetProperty("callFrames").EnumerateArray().Select(frame => frame.GetProperty("functionName").GetString() ?? "").ToArray() : [];
            lock (_seen) _seen.Add(new Seen(_seen.Count, root.GetProperty("requestId").GetString() ?? "", path,
                root.TryGetProperty("redirectResponse", out var hop) && hop.ValueKind == JsonValueKind.Object,
                root.TryGetProperty("frameId", out var frame) ? frame.GetString() : null, functions));
        }

        public int Mark { get { lock (_seen) return _seen.Count; } }
        public List<Seen> Between(int from, int to) { lock (_seen) return _seen.Where(item => item.Seq >= from && item.Seq < to).ToList(); }
        public bool Failed(string requestId) { lock (_seen) return _failed.Contains(requestId); }

        public async Task<Seen?> WaitAsync(int from, Func<Seen, bool> match)
        {
            for (var attempt = 0; attempt < 150; attempt++)
            {
                lock (_seen) if (_seen.Skip(from).FirstOrDefault(match) is { } found) return found;
                await Task.Delay(20);
            }
            return null;
        }
    }

    public static async Task RunAsync(CoreWebView2 core, CoreWebView2Environment environment, IntPtr hwnd, string origin,
        NextInteractionController controller, SyntheticTraceServer trace, TestLog log)
    {
        log.Section("[V127-A7] real WebView2 browser-native CDP verification of A6 operations");
        var wrongVerified = 0;
        var expectedMissed = 0;
        var verifiedTotal = 0;
        var privacyHits = 0;
        var reports = new List<string>();
        var recorder = new Recorder();
        recorder.Attach(core);

        var verifier = new BrowserCdpVerifier();
        log.Check(await verifier.AttachAsync(core) && verifier.State == "READY", "A7 host receivers attached to this WebView2", verifier.Failure);
        // One registry per WebView (as in production): a second one would duplicate V8
        // breakpoints another suite left on the same scripts, and CDP refuses those.
        var registry = controller.NetworkCausality ?? new NetworkCausalityRegistry();
        controller.NetworkCausality = registry;
        controller.BrowserCdp = verifier;
        using var client = new TraceServerClient(new Uri(origin));
        client.Unlock(SyntheticTraceServer.Token);

        async Task<(UiBindingSet Bindings, NetworkCausalitySet Set)> UseSetAsync(string body)
        {
            trace.NetworkCausalityBody = body;
            using var fixture = JsonDocument.Parse(body);
            var snapshot = fixture.RootElement.GetProperty("set").GetProperty("snapshotSha256").GetString()!;
            trace.UiBindingsBody = SyntheticTraceServer.UiBindings().Replace(SyntheticTraceServer.EvidenceSha256, snapshot, StringComparison.Ordinal);
            var (ready, bindings) = await client.GetUiBindingsAsync();
            var set = await client.GetNetworkCausalityAsync(snapshot);
            log.Check(ready.Outcome == TraceOutcome.Ready && set.IsReady, "A6-format set bound to the fixture snapshot", set.Reason);
            log.Check(await registry.RegisterAsync(core, set) == "READY", "A6 V8 callsites registered", registry.Reason);
            return (bindings, set);
        }
        async Task<string> MainFrameAsync()
        {
            using var tree = JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Page.getFrameTree", "{}"));
            return tree.RootElement.GetProperty("frameTree").GetProperty("frame").GetProperty("id").GetString()!;
        }

        var (bindings, set) = await UseSetAsync(SyntheticTraceServer.A7NetworkCausality());
        await SelfTestMode.NavigateAsync(core, origin + "/v127-a7/a7.html");
        await Task.Delay(200);
        var mainFrame = await MainFrameAsync();

        async Task<(InteractionOutcome? Outcome, int From, int To)> Capture(string id, Func<Task>? beforeClick = null, Func<Task>? afterClick = null)
        {
            var done = new TaskCompletionSource<InteractionOutcome>(TaskCreationOptions.RunContinuationsAsynchronously);
            void Handler(InteractionOutcome value) => done.TrySetResult(value);
            controller.Completed += Handler;
            try
            {
                var from = recorder.Mark;
                var state = await controller.ArmAsync(bindings, requireTrusted: true);
                if (state != ArmState.Armed) { log.Check(false, "A7 arm " + id, state.ToString()); return (null, from, recorder.Mark); }
                if (beforeClick is not null) await beforeClick();
                await TemplateOriginSelfTest.TrustedClickAsync(core, "document.getElementById('" + id + "')");
                if (afterClick is not null) await afterClick();
                var outcome = await TemplateOriginSelfTest.WithTimeout(done.Task, TimeSpan.FromSeconds(20));
                if (outcome is null) controller.Disarm();
                return (outcome, from, recorder.Mark);
            }
            finally { controller.Completed -= Handler; }
        }

        void Judge(string name, (InteractionOutcome? Outcome, int From, int To) run, Func<Recorder.Seen, bool> clickPath, params Expect[] expected)
        {
            var outcome = run.Outcome;
            var operations = outcome?.NetworkCausality?.Operations ?? [];
            var a7 = outcome?.BrowserCdp;
            var byOperation = (a7?.Verifications ?? []).ToDictionary(item => item.OperationId, StringComparer.Ordinal);
            log.Check(a7 is not null && a7.Verifications.Count == operations.Count, name + ": one A7 record per A6 operation, no invented operation");
            foreach (var operation in operations.Where(item => item.Status != NetworkStatus.Confirmed))
            {
                var status = byOperation.GetValueOrDefault(operation.OperationId)?.Status;
                if (status == BrowserCdpStatus.Verified) wrongVerified++;
                log.Check(status == BrowserCdpStatus.A6ClaimRequired, name + ": A6 " + operation.Status + " stays unverified in A7", status);
            }
            var confirmed = operations.Where(item => item.Status == NetworkStatus.Confirmed).OrderBy(item => item.Sequence).ToArray();
            log.Check(confirmed.Length == expected.Length, name + ": A6 confirmed operations as the fixture expects", confirmed.Length.ToString(CultureInfo.InvariantCulture));
            // A positive A6 did not confirm is also a missed A7 verification (never a wrong one).
            expectedMissed += expected.Skip(confirmed.Length).Count(item => item.Kind == Kind.Verify);
            var truth = recorder.Between(run.From, run.To).Where(item => !item.Redirect && item.FrameId == mainFrame && clickPath(item)).ToList();
            for (var i = 0; i < Math.Min(confirmed.Length, expected.Length); i++)
            {
                var want = expected[i];
                var rank = expected.Take(i).Count(item => item.Route == want.Route);
                var own = truth.Where(item => item.Path == want.Route).ElementAtOrDefault(rank);
                var got = byOperation.GetValueOrDefault(confirmed[i].OperationId);
                if (got?.Status == BrowserCdpStatus.Verified)
                {
                    verifiedTotal++;
                    if (want.Kind == Kind.NotVerifiable || own is null || got.BrowserRequest != verifier.IdentityForTest(own.RequestId))
                    {
                        wrongVerified++;
                        log.Check(false, name + ": verified browser request is the click's own request (A7_WRONG_VERIFIED)");
                    }
                }
                else if (want.Kind == Kind.Verify) expectedMissed++;
                if (want.Kind == Kind.Verify) log.Check(got?.Status == BrowserCdpStatus.Verified && own is not null, name + " #" + (i + 1) + " browser-verified", got?.Status);
                if (want.Status is not null) log.Check(got?.Status == want.Status, name + " #" + (i + 1) + " status " + want.Status, got?.Status);
            }
            if (outcome is not null)
            {
                var report = InteractionReport.Describe(outcome);
                reports.Add(report + JsonSerializer.Serialize(outcome.BrowserCdp));
                log.Write("A7:" + name + " a6=[" + string.Join(",", operations.Select(item => item.Status)) + "] a7=[" +
                    string.Join(",", (a7?.Verifications ?? []).Select(item => item.Status)) + "] events=" + (a7?.BrowserRequestEvents ?? 0));
                if (report.Contains(Sentinel, StringComparison.Ordinal)) { privacyHits++; log.Check(false, name + " privacy sentinel absent from report"); }
            }
        }
        Func<Recorder.Seen, bool> Named(string function) => item => item.Functions.Contains(function, StringComparer.Ordinal);
        // Outside an armed window A7 leaves Network/Runtime disabled; the harness enables them itself
        // (Runtime: V8 otherwise captures one initiator frame, hiding the ground-truth function names).
        async Task ObserveOutsideWindowAsync()
        {
            await core.CallDevToolsProtocolMethodAsync("Network.enable", "{}");
            await core.CallDevToolsProtocolMethodAsync("Runtime.enable", "{}");
            await core.CallDevToolsProtocolMethodAsync("Runtime.setMaxCallStackSizeToCapture", "{\"size\":64}");
        }

        // ---------------------------------------------------------------- positives
        Judge("direct GET", await Capture("get"), Named("clickGet"), new Expect(Kind.Verify, "/api/history"));
        var post = await Capture("post");
        Judge("direct POST", post, Named("clickPost"), new Expect(Kind.Verify, "/api/history"));
        Judge("one interaction two unique callsites", await Capture("pair"), Named("clickPair"),
            new Expect(Kind.Verify, "/api/first"), new Expect(Kind.Verify, "/api/second"));
        Judge("same endpoint two callsites", await Capture("same"), Named("clickSame"),
            new Expect(Kind.Verify, "/api/history"), new Expect(Kind.Verify, "/api/history"));
        Judge("A5-created dynamic button", await Capture("created"), Named("clickCreated"), new Expect(Kind.Verify, "/api/created"));
        Judge("shared application wrapper", await Capture("shared"), Named("clickShared"), new Expect(Kind.Verify, "/api/history"));
        var firstArm = await Capture("get");
        var secondArm = await Capture("get");
        Judge("new arm (first)", firstArm, Named("clickGet"), new Expect(Kind.Verify, "/api/history"));
        Judge("new arm (second)", secondArm, Named("clickGet"), new Expect(Kind.Verify, "/api/history"));
        log.Check(firstArm.Outcome?.BrowserCdp?.InteractionId != secondArm.Outcome?.BrowserCdp?.InteractionId &&
            firstArm.Outcome?.BrowserCdp?.Verifications[0].BrowserRequest != secondArm.Outcome?.BrowserCdp?.Verifications[0].BrowserRequest,
            "a new arm has a new interaction and a new browser request identity");
        log.Check(post.Outcome?.NetworkCausality?.Operations.Single().Method == "POST", "A6 still owns the POST causal claim");

        // ---------------------------------------------------------------- background / timing attacks
        Judge("background same endpoint, different callsite (pointerdown)", await Capture("other"), Named("clickOther"), new Expect(Kind.Verify, "/api/history"));
        Judge("background same callsite, pointerdown listener", await Capture("twin"), Named("clickTwin"), new Expect(Kind.MayVerify, "/api/history"));
        Judge("same callsite, nested dispatch inside the root listener", await Capture("nested-twin"), Named("clickNestedTwin"),
            new Expect(Kind.NotVerifiable, "/api/history", BrowserCdpStatus.Ambiguous));
        Judge("same callsite timer and microtask after the listener", await Capture("later"), Named("clickLater"), new Expect(Kind.Verify, "/api/history"));
        await core.ExecuteScriptAsync("window.a7StartPolling()");
        await Task.Delay(50);
        Judge("concurrent background polling, same and different callsite", await Capture("shared"), Named("clickShared"), new Expect(Kind.Verify, "/api/history"));
        await core.ExecuteScriptAsync("window.a7StopPolling()");
        await Task.Delay(50);
        // Request before the interaction, outside the window (exact same callsite and route).
        await ObserveOutsideWindowAsync();
        var beforeMark = recorder.Mark;
        await TemplateOriginSelfTest.TrustedClickAsync(core, "document.getElementById('shared')");
        var before = await recorder.WaitAsync(beforeMark, Named("clickShared").Invoke);
        log.Check(before is not null, "an unarmed same-callsite click request was observed before the interaction");
        var afterBefore = await Capture("shared");
        Judge("request before interaction (outside window)", afterBefore, Named("clickShared"), new Expect(Kind.Verify, "/api/history"));
        log.Check(before is not null && afterBefore.Outcome?.BrowserCdp?.Verifications[0].BrowserRequest != verifier.IdentityForTest(before.RequestId),
            "the earlier identical request never verifies the later operation");
        Judge("request before click inside the window", await Capture("shared", beforeClick: async () =>
        {
            var mark = recorder.Mark;
            await core.ExecuteScriptAsync("window.a7Shared()");
            await recorder.WaitAsync(mark, item => item.Path == "/api/history");
        }), Named("clickShared"), new Expect(Kind.Verify, "/api/history"));
        var afterRun = await Capture("shared");
        var afterMark = recorder.Mark;
        await ObserveOutsideWindowAsync();
        await core.ExecuteScriptAsync("window.a7Shared()");
        await TemplateOriginSelfTest.TrustedClickAsync(core, "document.getElementById('shared')");
        await recorder.WaitAsync(afterMark, Named("clickShared").Invoke);
        Judge("request after interaction", afterRun, Named("clickShared"), new Expect(Kind.Verify, "/api/history"));
        log.Check(recorder.Between(afterMark, recorder.Mark).All(item => verifier.IdentityForTest(item.RequestId) != afterRun.Outcome?.BrowserCdp?.Verifications[0].BrowserRequest),
            "requests after the interaction are never attached to it");

        // ---------------------------------------------------------------- multiplicity and unsupported
        var repeat = await Capture("repeat");
        Judge("same callsite repeated fetches", repeat, Named("clickRepeat"),
            new Expect(Kind.NotVerifiable, "/api/repeat", BrowserCdpStatus.Multiplicity), new Expect(Kind.NotVerifiable, "/api/repeat", BrowserCdpStatus.Multiplicity),
            new Expect(Kind.NotVerifiable, "/api/repeat", BrowserCdpStatus.Multiplicity));
        Judge("async continuation unsupported by A6", await Capture("async"), Named("clickAsync"));
        await core.ExecuteScriptAsync("window.a7Segment='history'; window.a7Method='GET'");
        Judge("dynamic route (browser sees a static-looking GET)", await Capture("dynamic"), Named("clickDynamic"));
        Judge("dynamic method options", await Capture("method"), Named("clickMethod"));
        Judge("fetch monkey patch", await Capture("patched"), Named("clickPatched"));
        Judge("deep stack beyond the capture bound", await Capture("deep"), Named("clickDeep"),
            new Expect(Kind.MayVerify, "/api/deep", BrowserCdpStatus.InitiatorIncomplete));

        // ---------------------------------------------------------------- forgery and bounds
        await core.ExecuteScriptAsync("window.a7Forge()");
        var forgedLocal = await Capture("local", beforeClick: () => core.ExecuteScriptAsync("window.a7Forge()"));
        Judge("page-forged CDP-like JSON, legacy array, console and postMessage", forgedLocal, Named("clickLocal"));
        log.Check(forgedLocal.Outcome?.BrowserCdp?.Reason == BrowserCdpStatus.NoOperation && forgedLocal.Outcome.BrowserCdp.Verifications.Count == 0,
            "forged browser-looking data creates zero A7 evidence");
        Judge("forgery before a real verified click", await Capture("get", beforeClick: () => core.ExecuteScriptAsync("window.a7Forge()")),
            Named("clickGet"), new Expect(Kind.Verify, "/api/history"));
        var overflow = await Capture("get", beforeClick: async () =>
        {
            var mark = recorder.Mark;
            await core.ExecuteScriptAsync("window.a7Noise(" + (BrowserCdpVerifier.MaxRequestEvents + 1).ToString(CultureInfo.InvariantCulture) + ")");
            for (var attempt = 0; attempt < 250 && recorder.Mark - mark <= BrowserCdpVerifier.MaxRequestEvents; attempt++) await Task.Delay(20);
        });
        Judge("collection overflow", overflow, Named("clickGet"), new Expect(Kind.NotVerifiable, "/api/history", BrowserCdpStatus.Limit));
        // The flood queues behind the per-host connection limit; later server-side observations wait for it to drain.
        // (Harness hygiene only: a dropped loopback connection is never retried, so "all arrived" is not required.)
        var drained = false;
        for (int attempt = 0, last = -1, stable = 0; attempt < 1500 && !drained; attempt++)
        {
            await Task.Delay(20);
            var hits = trace.ApiHits.GetValueOrDefault("/api/noise");
            stable = hits == last ? stable + 1 : 0;
            last = hits;
            drained = stable >= 50;
        }
        log.Write("A7_OVERFLOW_NOISE_SERVER_HITS=" + trace.ApiHits.GetValueOrDefault("/api/noise"));
        log.Check(drained, "overflow noise drained (server hit count stable for 1 s) before server-side observations");

        // ---------------------------------------------------------------- frames, redirect, cache, failure
        Judge("iframe request from the same script and callsite", await Capture("shared", beforeClick: async () =>
        {
            var mark = recorder.Mark;
            await core.ExecuteScriptAsync("document.getElementById('same-script-frame').contentWindow.a7Shared()");
            log.Check(await recorder.WaitAsync(mark, item => item.FrameId != mainFrame && item.Path == "/api/history") is not null,
                "real iframe request of the identical script observed during the window");
        }), Named("clickShared"), new Expect(Kind.Verify, "/api/history"));
        var redirectHits = trace.ApiHits.GetValueOrDefault("/api/redirect");
        var redirect = await Capture("redirect");
        Judge("302 redirect: initial initiation only", redirect, Named("clickRedirect"), new Expect(Kind.Verify, "/api/redirect"));
        log.Check(redirect.Outcome?.NetworkCausality?.Operations.Single().Path == "/api/redirect",
            "the reported route is the static initiation route, never the redirect destination");
        // A redirect hop inside the window (same request id, redirectResponse) is not a new initiation.
        var hopped = await Capture("redirect", beforeClick: async () =>
        {
            var mark = recorder.Mark;
            await core.ExecuteScriptAsync("fetch('/api/redirect').catch(()=>{})");
            log.Check(await recorder.WaitAsync(mark, item => item.Redirect) is not null, "real WebView2 reports the redirect hop as requestWillBeSent with redirectResponse");
        });
        Judge("302 redirect with an in-window redirect hop", hopped, Named("clickRedirect"), new Expect(Kind.Verify, "/api/redirect"));
        await Task.Delay(200);
        log.Write("A7_REDIRECT server /api/redirect +" + (trace.ApiHits.GetValueOrDefault("/api/redirect") - redirectHits) +
            " hopObserved=" + recorder.Between(redirect.From, recorder.Mark).Any(item => item.Redirect));
        var cachedFirst = await Capture("cached");
        Judge("cacheable request (first)", cachedFirst, Named("clickCached"), new Expect(Kind.Verify, "/api/cached"));
        await Task.Delay(200);
        var hitsAfterFirst = trace.ApiHits.GetValueOrDefault("/api/cached");
        var cachedSecond = await Capture("cached");
        Judge("cacheable request (second)", cachedSecond, Named("clickCached"), new Expect(Kind.MayVerify, "/api/cached"));
        await Task.Delay(200);
        var hitsAfterSecond = trace.ApiHits.GetValueOrDefault("/api/cached");
        log.Write("A7_CACHE_SERVER_HITS=" + hitsAfterFirst + "->" + hitsAfterSecond + " second=" +
            (cachedSecond.Outcome?.BrowserCdp?.Verifications.FirstOrDefault()?.Status ?? "-"));
        log.Check(hitsAfterFirst >= 1 && hitsAfterSecond == hitsAfterFirst, "the second cacheable request was not received by the server (browser cache)");
        var stop = await Capture("stop");
        Judge("window.stop aborts the verified request", stop, Named("clickStop"), new Expect(Kind.Verify, "/api/stopped"));
        var drop = await Capture("drop");
        Judge("connection dropped by the server", drop, Named("clickDrop"), new Expect(Kind.Verify, "/api/drop"));
        log.Check(InteractionReport.Describe(drop.Outcome!).Contains("RESPONSE_NOT_CLAIMED", StringComparison.Ordinal),
            "a failed load keeps completion and response unclaimed");

        // ---------------------------------------------------------------- service worker
        await core.ExecuteScriptAsync("window.a7SwReady=false; navigator.serviceWorker.register('/v127-a7/a7-sw.js').then(()=>navigator.serviceWorker.ready).then(()=>window.a7SwReady=true)");
        var swReady = false;
        for (var attempt = 0; attempt < 100 && !swReady; attempt++)
        {
            swReady = await core.ExecuteScriptAsync("!!navigator.serviceWorker.controller && window.a7SwReady") == "true";
            if (!swReady) await Task.Delay(50);
        }
        log.Check(swReady, "service worker controls the A7 document");
        var swHitsBefore = trace.ApiHits.GetValueOrDefault("/api/sw");
        var sw = await Capture("sw");
        Judge("service-worker-handled request", sw, Named("clickSw"), new Expect(Kind.MayVerify, "/api/sw"));
        await Task.Delay(200);
        log.Write("A7_SERVICE_WORKER status=" + (sw.Outcome?.BrowserCdp?.Verifications.FirstOrDefault()?.Status ?? "-") +
            " serverHits=" + (trace.ApiHits.GetValueOrDefault("/api/sw") - swHitsBefore));
        log.Check(trace.ApiHits.GetValueOrDefault("/api/sw") == swHitsBefore, "service worker answered: the server never received the request");
        await core.ExecuteScriptAsync("navigator.serviceWorker.getRegistrations().then(rs=>Promise.all(rs.map(r=>r.unregister())))");
        await Task.Delay(100);

        // ---------------------------------------------------------------- navigation / generation
        await ObserveOutsideWindowAsync();
        var oldMark = recorder.Mark;
        await TemplateOriginSelfTest.TrustedClickAsync(core, "document.getElementById('shared')");
        var old = await recorder.WaitAsync(oldMark, Named("clickShared").Invoke);
        await SelfTestMode.NavigateAsync(core, origin + "/v127-a7/a7.html");
        await Task.Delay(200);
        mainFrame = await MainFrameAsync();
        var fresh = await Capture("shared");
        Judge("new document generation", fresh, Named("clickShared"), new Expect(Kind.Verify, "/api/history"));
        log.Check(old is not null && fresh.Outcome?.BrowserCdp?.Verifications[0].BrowserRequest != verifier.IdentityForTest(old.RequestId),
            "a previous-document request never verifies the new generation");
        var navigated = new TaskCompletionSource<InteractionOutcome>(TaskCreationOptions.RunContinuationsAsynchronously);
        void OnNavigated(InteractionOutcome value) => navigated.TrySetResult(value);
        controller.Completed += OnNavigated;
        log.Check(await controller.ArmAsync(bindings, requireTrusted: true) == ArmState.Armed, "armed before a navigation");
        await core.ExecuteScriptAsync("window.a7Shared()");
        await SelfTestMode.NavigateAsync(core, origin + "/v127-a7/a7.html");
        var stopped = await TemplateOriginSelfTest.WithTimeout(navigated.Task, TimeSpan.FromSeconds(10));
        controller.Completed -= OnNavigated;
        log.Check(stopped?.Status == InteractionOutcome.Stopped && stopped.BrowserCdp is null, "navigation cancels the arm; its browser window is never evaluated");
        await Task.Delay(200);
        mainFrame = await MainFrameAsync();

        // ---------------------------------------------------------------- CDP unavailable / wrong WebView
        controller.BrowserCdp = new BrowserCdpVerifier();
        var detached = await Capture("get");
        Judge("CDP observer not attached", detached, Named("clickGet"), new Expect(Kind.NotVerifiable, "/api/history", BrowserCdpStatus.Unavailable));
        var side = await environment.CreateCoreWebView2ControllerAsync(hwnd);
        try
        {
            var other = new BrowserCdpVerifier();
            log.Check(await other.AttachAsync(side.CoreWebView2), "second verifier attached to another WebView2");
            log.Check(!await other.AttachAsync(core) && other.Failure == "BROWSER_CDP_WEBVIEW_MISMATCH", "one verifier refuses a second WebView2 instance");
            controller.BrowserCdp = other;
            Judge("evidence from another WebView2 instance", await Capture("get"), Named("clickGet"),
                new Expect(Kind.NotVerifiable, "/api/history", BrowserCdpStatus.Unavailable));
        }
        finally { side.Close(); controller.BrowserCdp = verifier; }
        Judge("attached observer restored", await Capture("get"), Named("clickGet"), new Expect(Kind.Verify, "/api/history"));

        // ---------------------------------------------------------------- privacy sentinels
        await SelfTestMode.NavigateAsync(core, origin + "/v127-a7/a7.html?acct=" + Sentinel + "#" + Sentinel);
        await Task.Delay(200);
        mainFrame = await MainFrameAsync();
        await core.ExecuteScriptAsync("document.cookie='a7acct=" + Sentinel + "; path=/'; document.body.dataset.account='" + Sentinel + "'; document.getElementById('account').focus()");
        await core.CallDevToolsProtocolMethodAsync("Input.insertText", JsonSerializer.Serialize(new { text = Sentinel }));
        log.Check(await core.ExecuteScriptAsync("document.getElementById('account').value") == "\"" + Sentinel + "\"", "sentinel typed into the input by real input events");
        Judge("privacy sentinels in URL, query, fragment, cookie, header, body, DOM and typed input", await Capture("privacy"), Named("clickPrivacy"),
            new Expect(Kind.Verify, "/api/history"));

        // ---------------------------------------------------------------- A6 fixture page: A6 matrix through A7
        (bindings, set) = await UseSetAsync(SyntheticTraceServer.A6NetworkCausality());
        await SelfTestMode.NavigateAsync(core, origin + "/v127-a6/a6.html");
        await Task.Delay(200);
        mainFrame = await MainFrameAsync();
        Func<Recorder.Seen, bool> A6Click = item => !item.Functions.Any(name => name.Contains("a6Background", StringComparison.Ordinal));
        var a6Background = await Capture("get", beforeClick: () => core.ExecuteScriptAsync("window.__a6Poll = setInterval(window.a6Background, 10)"));
        await core.ExecuteScriptAsync("clearInterval(window.__a6Poll)");
        Judge("A6 page: GET with concurrent different-callsite background", a6Background, A6Click, new Expect(Kind.Verify, "/api/history"));
        Judge("A6 page: POST", await Capture("post"), A6Click, new Expect(Kind.Verify, "/api/history"));
        Judge("A6 page: two requests", await Capture("two"), A6Click, new Expect(Kind.Verify, "/api/first"), new Expect(Kind.Verify, "/api/second"));
        Judge("A6 page: same endpoint two callsites", await Capture("same"), A6Click, new Expect(Kind.Verify, "/api/history"), new Expect(Kind.Verify, "/api/history"));
        Judge("A6 page: synchronous wrapper", await Capture("wrapper"), A6Click, new Expect(Kind.Verify, "/api/wrapper"));
        Judge("A6 page: nested wrapper", await Capture("nested"), A6Click, new Expect(Kind.Verify, "/api/wrapper"));
        Judge("A6 page: two listeners", await Capture("listeners"), A6Click, new Expect(Kind.Verify, "/api/listener-a"), new Expect(Kind.Verify, "/api/listener-b"));
        Judge("A6 page: A5-created button", await Capture("created"), A6Click, new Expect(Kind.Verify, "/api/created"));
        Judge("A6 page: jQuery delegated bank shape", await Capture("delegated"), A6Click, new Expect(Kind.Verify, "/api/wrapper"));
        Judge("A6 page: five same-callsite instances", await Capture("repeat"), A6Click,
            Enumerable.Repeat(new Expect(Kind.NotVerifiable, "/api/repeat", BrowserCdpStatus.Multiplicity), 5).ToArray());
        Judge("A6 page: monkey-patched fetch", await Capture("patched"), A6Click);
        Judge("A6 page: Request object", await Capture("request"), A6Click);
        Judge("A6 page: XHR", await Capture("xhr"), A6Click);
        Judge("A6 page: shadow control", await Capture("shadow"), A6Click, new Expect(Kind.Verify, "/api/history"));
        await core.ExecuteScriptAsync("(()=>{const s=document.createElement('script');s.textContent='let fetch=function(){return Promise.resolve(null)}';document.head.appendChild(s)})()");
        Judge("A6 page: lexically shadowed fetch", await Capture("shadow"), A6Click);

        // ---------------------------------------------------------------- performance (synthetic, loopback)
        (bindings, set) = await UseSetAsync(SyntheticTraceServer.A7NetworkCausality());
        await SelfTestMode.NavigateAsync(core, origin + "/v127-a7/a7.html");
        await Task.Delay(200);
        mainFrame = await MainFrameAsync();
        foreach (var (id, label) in new[] { ("local", "no network"), ("get", "1 request"), ("ten", "10 requests"), ("hundred", "100 requests") })
        {
            foreach (var attached in new[] { false, true })
            {
                controller.BrowserCdp = attached ? verifier : null;
                var times = new List<double>();
                string? reason = null;
                var events = 0;
                GC.Collect();
                var memory = GC.GetTotalMemory(true);
                for (var iteration = 0; iteration < 3; iteration++)
                {
                    var watch = Stopwatch.StartNew();
                    var measured = await Capture(id);
                    watch.Stop();
                    times.Add(watch.Elapsed.TotalMilliseconds);
                    reason = measured.Outcome?.BrowserCdp?.Reason;
                    events = measured.Outcome?.BrowserCdp?.BrowserRequestEvents ?? 0;
                }
                var delta = GC.GetTotalMemory(false) - memory;
                times.Sort();
                log.Write("A7_PERF[" + label + "][" + (attached ? "A7" : "A6-only") + "] medianMs=" + times[1].ToString("F1", CultureInfo.InvariantCulture) +
                    " maxMs=" + times[2].ToString("F1", CultureInfo.InvariantCulture) + " events=" + events + " reason=" + (reason ?? "-") + " managedDeltaBytes=" + delta);
            }
        }
        controller.BrowserCdp = verifier;

        var everything = string.Join("\n", reports) + log.Everything;
        log.Check(!everything.Contains(Sentinel, StringComparison.Ordinal), "A7 privacy sentinel absent from reports, serialized A7 evidence and test output");
        if (everything.Contains(Sentinel, StringComparison.Ordinal)) privacyHits++;
        log.Check(wrongVerified == 0, "A7_WRONG_VERIFIED=0", wrongVerified.ToString(CultureInfo.InvariantCulture));
        log.Check(expectedMissed == 0, "A7_EXPECTED_VERIFICATION_MISSED=0", expectedMissed.ToString(CultureInfo.InvariantCulture));
        log.Write("A7_WRONG_VERIFIED=" + wrongVerified);
        log.Write("A7_EXPECTED_VERIFICATION_MISSED=" + expectedMissed);
        log.Write("A7_VERIFIED=" + verifiedTotal);
        log.Write("A7_PRIVACY_HITS=" + privacyHits);
    }
}
