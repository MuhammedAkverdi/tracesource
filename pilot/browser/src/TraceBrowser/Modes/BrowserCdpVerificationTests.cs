using System.Text.Json;
using System.Text.Json.Nodes;
using Trace.Browser.Testing;
using Trace.Browser.Trace;

namespace Trace.Browser.Modes;

/// <summary>
/// V12.7-A7 host tests: the production parser and matcher over synthetic CDP
/// event JSON. They prove the decision rules; real browser events are proven in
/// <see cref="BrowserCdpVerificationSelfTest"/>.
/// </summary>
internal static class BrowserCdpVerificationTests
{
    private const string Origin = "http://127.0.0.1:4000";
    private const string Main = "MAINFRAME";
    private const string Child = "CHILDFRAME";
    private const string Loader = "LOADER-1";
    private const string Sentinel = "ACC-PRIVATE-123456";

    public static void Run(TestLog log)
    {
        log.Section("[V127-A7 host] browser-native verification: parser, matcher, uniqueness, bounds, privacy");
        var injected = EventRegistrationController.InjectedScript();
        var trace = TraceScriptIdentity.From(injected);
        log.Check(trace is not null && trace.Sha256.Length == 64 && trace.ListenerCalls.Count == 2,
            "TRACE document-start script identity is host-known (hash, fetch call, listener invocations)");
        if (trace is null || injected is null) return;
        log.Check(TraceScriptIdentity.From(injected + "\nconst result = apply(nativeFetch, this, arguments);") is null,
            "a non-unique TRACE fetch call location refuses the identity");
        log.Check(TraceScriptIdentity.From(injected.Replace("const value = apply(handler, this, arguments);", "", StringComparison.Ordinal)) is null,
            "a missing TRACE listener invocation refuses the identity");
        var lines = injected.Split('\n');
        log.Check(lines[trace.FetchCall.Line][trace.FetchCall.Column..].StartsWith("apply(nativeFetch", StringComparison.Ordinal),
            "TRACE fetch call location is the callee start (V8 call frame convention)");

        using var fixture = JsonDocument.Parse(SyntheticTraceServer.A7NetworkCausality());
        var snapshot = fixture.RootElement.GetProperty("set").GetProperty("snapshotSha256").GetString()!;
        var set = NetworkCausalitySet.Parse(fixture.RootElement, snapshot);
        log.Check(set.IsReady, "A7 fixture A6-format set parses", set.Reason);
        var source = SyntheticTraceServer.A7Source().Split('\n');
        NetworkCallsite Site(string marker, int index = 0)
        {
            var line = Array.FindIndex(source, text => text.Contains("// @A7:" + marker, StringComparison.Ordinal)) + 1;
            return set.Callsites.Where(item => item.Line == line && item.Support == "SUPPORTED").OrderBy(item => item.Column).ElementAt(index);
        }
        var get = Site("get");
        var shared = Site("shared");
        var background = Site("background");
        var first = Site("pair");
        var second = Site("pair", 1);
        var post = Site("post");

        BrowserCdpVerifier Verifier()
        {
            var verifier = new BrowserCdpVerifier(trace);
            verifier.ScriptParsed("t", trace.Sha256, Main, "");
            verifier.ScriptParsed("tc", trace.Sha256, Child, "");
            verifier.ScriptParsed("a", get.ServedSha256, Main, Origin + "/v127-a7/js/a7.js?v=" + Sentinel);
            verifier.ScriptParsed("ac", get.ServedSha256, Child, Origin + "/v127-a7/js/a7.js");
            verifier.ScriptParsed("p", new string('e', 64), Main, Origin + "/v127-a7/js/page.js");
            verifier.ScriptParsed("x", new string('d', 64), Main, Origin + "/v127-a7/js/a7.js");
            return verifier;
        }
        (string, int, int) Fetch(string script = "t") => (script, trace.FetchCall.Line, trace.FetchCall.Column);
        (string, int, int) Invoke(string script = "t", int which = 0) => (script, trace.ListenerCalls[which].Line, trace.ListenerCalls[which].Column);
        (string, int, int) At(NetworkCallsite site, string script = "a") => (script, site.Line - 1, site.Column);
        (string, int, int) Page(int line) => ("p", line, 3);
        string Event(string id, (string Script, int Line, int Column)[] frames, string path = "/api/history", string method = "GET",
            string frame = Main, string loader = Loader, string type = "Fetch", bool redirect = false, string origin = Origin, string query = "")
        {
            var request = new JsonObject
            {
                ["url"] = origin + path + query, ["method"] = method, ["urlFragment"] = query.Length > 0 ? "#" + Sentinel : null,
                ["headers"] = new JsonObject { ["Authorization"] = Sentinel, ["Referer"] = Origin + "/v127-a7/a7.html?acct=" + Sentinel, ["Cookie"] = "a=" + Sentinel },
                ["postData"] = Sentinel, ["hasPostData"] = true
            };
            var body = new JsonObject
            {
                ["requestId"] = id, ["loaderId"] = loader, ["documentURL"] = Origin + "/v127-a7/a7.html?acct=" + Sentinel, ["request"] = request,
                ["timestamp"] = 1.0, ["wallTime"] = 1.0, ["type"] = type, ["frameId"] = frame, ["hasUserGesture"] = true,
                ["initiator"] = new JsonObject
                {
                    ["type"] = "script",
                    ["stack"] = new JsonObject
                    {
                        ["callFrames"] = new JsonArray(frames.Select(item => (JsonNode)new JsonObject
                        {
                            ["functionName"] = "fn" + Sentinel, ["scriptId"] = item.Script, ["url"] = Origin + "/v127-a7/js/a7.js?k=" + Sentinel,
                            ["lineNumber"] = item.Line, ["columnNumber"] = item.Column
                        }).ToArray())
                    }
                }
            };
            if (redirect) body["redirectResponse"] = new JsonObject { ["url"] = Origin + "/api/redirect", ["status"] = 302 };
            return body.ToJsonString();
        }
        BrowserCdpWindow Window(BrowserCdpVerifier verifier) =>
            new() { MainFrameId = Main, LoaderId = Loader, OriginDigest = verifier.Digest("a7o\0", Origin) };
        NetworkOperation Confirmed(int sequence, NetworkCallsite site) =>
            new("arm:" + sequence, sequence, 1, NetworkStatus.Confirmed, site.Id, site.Method, site.Route);
        BrowserCdpEvidence Run(BrowserCdpVerifier verifier, IEnumerable<string> events, NetworkOperation[] operations, Action<BrowserCdpWindow>? mutate = null)
        {
            var window = Window(verifier);
            foreach (var item in events)
            {
                BrowserRequestEvent? parsed;
                try { parsed = verifier.Parse(item); } catch (Exception error) when (error is JsonException or KeyNotFoundException or InvalidOperationException or FormatException) { parsed = null; }
                verifier.Record(window, parsed);
            }
            window.Closed = true;
            mutate?.Invoke(window);
            return verifier.Evaluate(window, new NetworkCausalityEvidence(operations.Any(item => item.Status == NetworkStatus.Confirmed) ? "CONFIRMED" : "UNVERIFIED",
                NetworkStatus.Confirmed, "arm", "doc:0", operations), set);
        }
        string Status(BrowserCdpEvidence evidence, int index = 0) => evidence.Verifications.ElementAtOrDefault(index)?.Status ?? "-";

        // Positive: the exact R shape observed in real WebView2 (fetch call, callsite, listener invocation).
        var verifier = Verifier();
        var r = Event("r1", [Fetch(), At(get), Invoke()]);
        var positive = Run(verifier, [r], [Confirmed(1, get)]);
        log.Check(Status(positive) == BrowserCdpStatus.Verified && positive.Verifications[0].BrowserRequest == verifier.IdentityForTest("r1"),
            "exact unique browser initiation verifies the A6 operation", Status(positive));
        log.Check(positive.Verifications[0].BrowserRequest is { Length: 32 } opaque && opaque != "r1" && opaque != Verifier().IdentityForTest("r1"),
            "exported browser request identity is an opaque per-process digest, not the CDP requestId");
        log.Check(positive.State == "VERIFIED" && positive.Schema == "trace.a7.browser-cdp-verification/1" && positive.InteractionId == "arm",
            "A7 evidence is versioned and keeps the A6 interaction identity separate");
        log.Check(Status(Run(verifier, [Event("r2", [Fetch(), At(get), Invoke("t", 1)])], [Confirmed(1, get)])) == BrowserCdpStatus.Verified,
            "callback-interface listener invocation is an equally exact bottom frame");
        log.Check(Status(Run(Verifier(), [Event("r3", [Fetch(), At(shared), Page(20), Invoke()], path: "/api/history")], [Confirmed(1, shared)])) == BrowserCdpStatus.Verified,
            "callsite reached through application wrapper frames verifies at the inner callsite");
        log.Check(Status(Run(Verifier(), [Event("r4", [Fetch(), At(post), Invoke()], method: "POST")], [Confirmed(1, post)])) == BrowserCdpStatus.Verified,
            "direct POST initiation verifies");

        // Critical false-positive oracle (task section 44).
        var b1 = Event("b1", [Fetch(), At(background), Page(40)]);
        var b1Listener = Event("b1l", [Fetch(), At(background), Invoke()]);
        var b2 = Event("b2", [Fetch(), At(get), Invoke()]);
        var both = Run(verifier, [b1Listener, b2], [Confirmed(1, get)]);
        log.Check(Status(both) == BrowserCdpStatus.Verified && both.Verifications[0].BrowserRequest == verifier.IdentityForTest("b2"),
            "same route from a different callsite never verifies: only the correct callsite request verifies");
        log.Check(Status(Run(verifier, [b1Listener], [Confirmed(1, get)])) == BrowserCdpStatus.NotObserved,
            "with the correct request removed the different-callsite request does not verify");
        log.Check(Status(Run(verifier, [b2, Event("b3", [Fetch(), At(get), Invoke()])], [Confirmed(1, get)])) == BrowserCdpStatus.Ambiguous,
            "two indistinguishable same-callsite listener initiations fail closed as ambiguous");
        log.Check(Status(Run(verifier, [Event("b4", [Fetch(), At(get), Invoke()]), Event("b4b", [Fetch(), At(get), Page(3), Invoke()])], [Confirmed(1, get)])) == BrowserCdpStatus.Ambiguous,
            "an extra same-callsite listener request with different intermediate frames still competes");
        // Same callsite, background timer: its complete stack does not end in a TRACE listener invocation.
        var timer = Event("t1", [Fetch(), At(shared), Page(55)]);
        var click = Event("c1", [Fetch(), At(shared), Page(18), Invoke()]);
        var timed = Run(verifier, [timer, click, Event("t2", [Fetch(), At(shared)])], [Confirmed(1, shared)]);
        log.Check(Status(timed) == BrowserCdpStatus.Verified && timed.Verifications[0].BrowserRequest == verifier.IdentityForTest("c1"),
            "same-callsite requests whose complete stack is not a listener invocation are excluded by browser-native evidence");
        log.Check(Status(Run(verifier, [timer], [Confirmed(1, shared)])) == BrowserCdpStatus.NotObserved,
            "a same-callsite timer request alone never verifies the click operation");
        log.Check(Status(Run(verifier, [Event("n1", [Fetch(), At(shared), Page(9), Invoke(), Page(21), Invoke()]), click], [Confirmed(1, shared)])) == BrowserCdpStatus.Ambiguous,
            "a nested-dispatch request from the same callsite inside the root listener is indistinguishable and fails closed");

        // Multiplicity: no order-based mapping.
        var many = Run(verifier, [Event("m1", [Fetch(), At(get), Invoke()]), Event("m2", [Fetch(), At(get), Invoke()])], [Confirmed(1, get), Confirmed(2, get)]);
        log.Check(many.Verifications.Count == 2 && many.Verifications.All(item => item.Status == BrowserCdpStatus.Multiplicity && item.BrowserRequest is null),
            "same-callsite operation instances are never mapped to browser requests by order");
        var unique = Run(verifier, [Event("u1", [Fetch(), At(first), Invoke()], path: "/api/first"), Event("u2", [Fetch(), At(second), Invoke()], path: "/api/second")],
            [Confirmed(1, first), Confirmed(2, second)]);
        log.Check(unique.VerifiedCount == 2 && unique.Verifications[0].BrowserRequest == verifier.IdentityForTest("u1") &&
            unique.Verifications[1].BrowserRequest == verifier.IdentityForTest("u2"), "two unique callsites verify independently, no single winner");

        // A6 remains the only causal authority.
        var unverifiedA6 = Run(verifier, [r], [new NetworkOperation("arm:1", 1, 1, NetworkStatus.Callsite, null, null, null)]);
        log.Check(Status(unverifiedA6) == BrowserCdpStatus.A6ClaimRequired && unverifiedA6.VerifiedCount == 0,
            "an A6 UNVERIFIED operation is never upgraded by a real browser request");
        var routeUnverified = Run(verifier, [r], [new NetworkOperation("arm:1", 1, 1, NetworkStatus.Route, null, null, null)]);
        log.Check(Status(routeUnverified) == BrowserCdpStatus.A6ClaimRequired, "A6 dynamic route stays unverified whatever the browser saw");
        var none = Run(verifier, [r], []);
        log.Check(none.Reason == BrowserCdpStatus.NoOperation && none.Verifications.Count == 0 && none.BrowserRequestEvents == 1,
            "a browser request with no A6 operation creates no A7 record");

        // Structural consistency is a check, never identity.
        log.Check(Status(Run(verifier, [Event("k1", [Fetch(), At(get), Invoke()], method: "POST")], [Confirmed(1, get)])) == BrowserCdpStatus.Method, "method disagreement fails closed");
        log.Check(Status(Run(verifier, [Event("k2", [Fetch(), At(get), Invoke()], path: "/api/other")], [Confirmed(1, get)])) == BrowserCdpStatus.Route, "route disagreement fails closed");
        log.Check(Status(Run(verifier, [Event("k3", [Fetch(), At(get), Invoke()], query: "?id=" + Sentinel)], [Confirmed(1, get)])) == BrowserCdpStatus.Route, "a query-bearing URL never matches a static route");
        log.Check(Status(Run(verifier, [Event("k4", [Fetch(), At(get), Invoke()], origin: "http://127.0.0.2:4000")], [Confirmed(1, get)])) == BrowserCdpStatus.Origin, "cross-origin initiation is unsupported");
        log.Check(Status(Run(verifier, [Event("k5", [Fetch(), At(get), Invoke()], type: "XHR")], [Confirmed(1, get)])) == BrowserCdpStatus.Ambiguous, "a non-Fetch resource type touching the callsite is not a candidate");
        log.Check(Status(Run(verifier, [Event("k6", [Fetch(), At(background), Invoke()], path: "/api/history")], [Confirmed(1, get)])) == BrowserCdpStatus.NotObserved,
            "method/path equality alone never verifies");

        // Frames, documents and script identity.
        log.Check(Status(Run(verifier, [Event("f1", [Fetch("tc"), At(get, "ac"), Invoke("tc")], frame: Child), r], [Confirmed(1, get)])) == BrowserCdpStatus.Verified,
            "an iframe request of the same script and callsite is excluded by browser frame identity");
        log.Check(Status(Run(verifier, [Event("f2", [Fetch("tc"), At(get, "ac"), Invoke("tc")], frame: Child)], [Confirmed(1, get)])) == BrowserCdpStatus.NotObserved,
            "an iframe request alone never verifies a top-frame operation");
        log.Check(Status(Run(verifier, [Event("f4", [Fetch(), At(get), Invoke()], frame: Child)], [Confirmed(1, get)])) == BrowserCdpStatus.NotObserved,
            "the browser's request frame identity alone excludes a request attributed to another frame");
        log.Check(Status(Run(verifier, [Event("f5", [Fetch(), At(get), Invoke()], frame: Child), r], [Confirmed(1, get)])) == BrowserCdpStatus.Verified,
            "a foreign-frame request does not compete with the top-frame initiation");
        log.Check(Status(Run(verifier, [Event("f3", [Fetch("tc"), At(get), Invoke("tc")])], [Confirmed(1, get)])) != BrowserCdpStatus.Verified,
            "a TRACE frame of another document's registry is not the host-known wrapper");
        log.Check(Status(Run(verifier, [Event("g1", [Fetch(), At(get), Invoke()], loader: "LOADER-0")], [Confirmed(1, get)])) == BrowserCdpStatus.NotObserved,
            "a previous-document request is excluded by loader identity");
        log.Check(Status(Run(verifier, [r], [Confirmed(1, get)], window => window.LoaderId = "LOADER-2")) == BrowserCdpStatus.NotObserved,
            "a document change leaves prior requests outside the current generation");
        log.Check(Status(Run(verifier, [Event("h1", [Fetch(), ("x", get.Line - 1, get.Column), Invoke()])], [Confirmed(1, get)])) == BrowserCdpStatus.NotObserved,
            "same URL and location in a script with a different hash is not the analyzed callsite");
        log.Check(Status(Run(verifier, [Event("h2", [Fetch(), ("unknown", get.Line - 1, get.Column), Invoke()])], [Confirmed(1, get)])) == BrowserCdpStatus.NotObserved,
            "a frame in an unreported script never matches");
        log.Check(Status(Run(verifier, [Event("h3", [Fetch(), (At(get).Item1, get.Line - 1, get.Column + 1), Invoke()])], [Confirmed(1, get)])) == BrowserCdpStatus.NotObserved,
            "no nearest-column fallback");
        log.Check(Status(Run(verifier, [Event("h4", [At(get), Invoke()])], [Confirmed(1, get)])) == BrowserCdpStatus.Ambiguous,
            "a request without TRACE's fetch call frame competes but never verifies");
        log.Check(Status(Run(verifier, [Event("h6", [Page(7), At(get), Invoke()])], [Confirmed(1, get)])) == BrowserCdpStatus.Ambiguous,
            "a native fetch not entered through TRACE's host-known wrapper frame competes but never verifies");
        log.Check(Status(Run(verifier, [Event("h7", [Fetch("tc"), At(get), Invoke()])], [Confirmed(1, get)])) == BrowserCdpStatus.Ambiguous,
            "a wrapper frame from another frame's TRACE script is not the host-known wrapper");
        log.Check(Status(Run(verifier, [Event("h5", [Fetch(), Page(7), At(get), Invoke()])], [Confirmed(1, get)])) == BrowserCdpStatus.Ambiguous,
            "a page wrapper between TRACE's fetch call and the callsite never verifies");

        // Stack depth bound.
        var deep = Enumerable.Repeat(Page(30), BrowserCdpVerifier.StackCapture - 3).Prepend(At(get)).Prepend(Fetch()).Append(Invoke()).ToArray();
        log.Check(Status(Run(verifier, [Event("d1", deep)], [Confirmed(1, get)])) == BrowserCdpStatus.InitiatorIncomplete,
            "a stack at the capture bound cannot prove its bottom frame (incomplete, never verified)");
        log.Check(Status(Run(verifier, [Event("d2", deep), r], [Confirmed(1, get)])) == BrowserCdpStatus.Ambiguous,
            "an incomplete same-callsite stack competes with the exact candidate");

        // Redirects: only the initial event is an initiation; hops never add candidates.
        var hop = Event("r1", [Fetch(), At(get), Invoke()], redirect: true);
        var redirected = Run(verifier, [r, hop], [Confirmed(1, get)]);
        log.Check(Status(redirected) == BrowserCdpStatus.Verified && redirected.Verifications[0].BrowserRequest == verifier.IdentityForTest("r1"),
            "a redirect hop of the verified request is not a second initiation");
        log.Check(Status(Run(verifier, [Event("z1", [Fetch(), At(get), Invoke()], redirect: true)], [Confirmed(1, get)])) == BrowserCdpStatus.NotObserved,
            "a redirect hop whose initiation is outside the window never verifies");
        log.Check(Status(Run(verifier, [r, Event("r1", [Fetch(), At(background), Invoke()])], [Confirmed(1, get)])) == BrowserCdpStatus.Ambiguous,
            "a conflicting duplicate report of one request id fails closed");

        // Whole candidate set, bounds and lifecycle.
        var flood = Enumerable.Range(0, BrowserCdpVerifier.MaxRequestEvents).Select(index => Event("n" + index, [Fetch(), Page(1), Page(2)], path: "/api/noise")).Append(r).ToArray();
        var overflow = Run(verifier, flood, [Confirmed(1, get)]);
        log.Check(Status(overflow) == BrowserCdpStatus.Limit && overflow.VerifiedCount == 0, "collection overflow is sticky: no verification from a truncated set");
        log.Check(Status(Run(verifier, [r, "{\"requestId\":\"broken\""], [Confirmed(1, get)])) == BrowserCdpStatus.Unavailable,
            "an unreadable browser report fails the whole window closed");
        log.Check(Status(Run(verifier, [r], [Confirmed(1, get)], window => window.Closed = false)) == BrowserCdpStatus.Unavailable,
            "a window without its ordering barrier is never evaluated");
        log.Check(Status(Run(verifier, [r], [Confirmed(1, get)], window => window.Superseded = true)) == BrowserCdpStatus.Unavailable,
            "a window cut short by a newer arm is never evaluated");
        log.Check(Status(Run(verifier, [r], [Confirmed(1, get)], window => window.Failure = BrowserCdpStatus.Frame)) == BrowserCdpStatus.Frame,
            "unreadable main-frame identity fails closed");
        log.Check(Status(verifier.Evaluate(null, new NetworkCausalityEvidence("CONFIRMED", NetworkStatus.Confirmed, "arm", "doc:0", [Confirmed(1, get)]), set)) == BrowserCdpStatus.Unavailable,
            "no CDP window: unavailable, never verified");
        var noTrace = new BrowserCdpVerifier(null);
        log.Check(Status(Run(noTrace, [r], [Confirmed(1, get)])) == BrowserCdpStatus.Unavailable, "unknown TRACE script identity: unavailable");
        var limited = Verifier();
        for (var i = 0; i < BrowserCdpVerifier.MaxScripts + 1; i++) limited.ScriptParsed("s" + i, trace.Sha256, Main, "");
        log.Check(limited.Failure == "BROWSER_CDP_SCRIPT_LIMIT" && Status(Run(limited, [r], [Confirmed(1, get)])) == BrowserCdpStatus.Unavailable,
            "script identity overflow is sticky and fails closed");

        // Initiator naming more than one analyzed callsite.
        var twinSet = TwinSet(fixture.RootElement, get, snapshot);
        log.Check(twinSet.IsReady, "duplicated-file fixture set parses", twinSet.Reason);
        var twinWindow = Window(verifier);
        verifier.Record(twinWindow, verifier.Parse(r));
        twinWindow.Closed = true;
        var twinEvidence = verifier.Evaluate(twinWindow, new NetworkCausalityEvidence("CONFIRMED", NetworkStatus.Confirmed, "arm", "doc:0", [Confirmed(1, get)]), twinSet);
        log.Check(Status(twinEvidence) == BrowserCdpStatus.InitiatorAmbiguous, "an application frame naming two analyzed callsites is ambiguous", Status(twinEvidence));

        // Privacy: nothing raw survives parsing, evidence or report.
        var parsed = verifier.Parse(Event("pv", [Fetch(), At(get), Invoke()], query: "?token=" + Sentinel));
        log.Check(!(parsed.Fingerprint + parsed.RequestId + parsed.Method).Contains(Sentinel, StringComparison.Ordinal) && parsed.RouteDigest is null,
            "parsed browser event keeps no URL, query, fragment, header, cookie, referrer or body");
        var outcome = new InteractionOutcome(InteractionOutcome.Captured, "button", null, null, NetworkCausality:
            new NetworkCausalityEvidence("CONFIRMED", NetworkStatus.Confirmed, "arm", "doc:0", [Confirmed(1, get)]), BrowserCdp: positive);
        var report = InteractionReport.Describe(outcome);
        var serialized = JsonSerializer.Serialize(positive);
        log.Check(report.Contains("BROWSER CDP VERIFICATION (A7): VERIFIED / " + BrowserCdpStatus.Verified, StringComparison.Ordinal) &&
            report.Contains("A6_CAUSALITY_NOT_REPLACED", StringComparison.Ordinal) && report.Contains("SERVER_RECEIPT_NOT_CLAIMED", StringComparison.Ordinal) &&
            report.Contains("BROWSER SOURCE AUTHORITY (A7): UNVERIFIED / " + NetworkStatus.SourceAuthority, StringComparison.Ordinal),
            "report separates the A6 causal claim, the A7 verification and the A8 source boundary");
        log.Check(report.Contains("NETWORK CAUSALITY (A6): UNVERIFIED", StringComparison.Ordinal) == false &&
            InteractionReport.Evaluate(outcome).NetworkCausality == "CONFIRMED", "A7 does not rewrite the A6 status");
        log.Check(!report.Contains("r1", StringComparison.Ordinal) && !report.Contains(Sentinel, StringComparison.Ordinal) &&
            !serialized.Contains(Sentinel, StringComparison.Ordinal) && !serialized.Contains("\"r1\"", StringComparison.Ordinal),
            "report and serialized evidence carry no raw request id or sentinel");
    }

    /// <summary>The fixture set plus an identical copy of the A7 script served at another URL.</summary>
    private static NetworkCausalitySet TwinSet(JsonElement root, NetworkCallsite site, string snapshot)
    {
        var set = JsonNode.Parse(root.GetProperty("set").GetRawText())!.AsObject();
        var files = set["files"]!.AsArray();
        var file = files.First(item => item!["file"]!.GetValue<string>() == site.Path)!.DeepClone().AsObject();
        file["file"] = "Web/wwwroot/a7.js";
        file["urlPath"] = "a7.js";
        files.Add(file);
        var callsites = set["callsites"]!.AsArray();
        var copy = callsites.First(item => item!["callsiteId"]!.GetValue<string>() == site.Id)!.DeepClone().AsObject();
        copy["file"] = "Web/wwwroot/a7.js";
        copy["callsiteId"] = new string('f', 64);
        callsites.Add(copy);
        var text = set.ToJsonString();
        var sha = Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(text)));
        using var document = JsonDocument.Parse("{\"schemaVersion\":\"trace.pilot.network-causality/1\",\"state\":\"READY\",\"setSha256\":\"" + sha + "\",\"set\":" + text + "}");
        return NetworkCausalitySet.Parse(document.RootElement, snapshot);
    }
}
