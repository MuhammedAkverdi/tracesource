using System.Globalization;
using System.Reflection;
using System.Text.Json;
using Trace.Browser.Testing;
using Trace.Browser.Trace;

namespace Trace.Browser.Modes;

internal static class NavigationCausalityTests
{
    private static NavigationRawFact Link(string path, bool tampered = false, bool targetOk = true, bool download = false,
        bool crossOrigin = false, bool hashOnly = false) =>
        new("LINK_NAV", true, false, true, false, true, false, true, path, tampered, targetOk, download, crossOrigin, hashOnly,
            null, null, true, true, false, false, false, false, null, true, null, false, -1, null, null);

    private static NavigationRawFact Form(string action, string? method, bool submitter = true, bool sameForm = true, bool disabled = false,
        string? formMethod = null, string? formAction = null, int implicitCount = -1, bool enctypeOk = true, bool formTargetOk = true,
        bool formCrossOrigin = false, bool formActionCrossOrigin = false) =>
        new("FORM_NATIVE", true, false, true, false, true, false, true, null, false, true, false, false, false,
            action, method, enctypeOk, formTargetOk, formCrossOrigin, submitter, sameForm, disabled, formMethod, enctypeOk,
            formAction, formActionCrossOrigin, implicitCount, submitter ? "submit" : null, submitter ? new string('a', 64) : null);

    public static void Run(TestLog log)
    {
        log.Section("[V127-NAV host] authenticated navigation grammar, stream and fail-closed bounds");
        MissingBooleanAndKindRegressions(log);
        var script = EventRegistrationController.InjectedScript();
        var witness = EventRegistrationController.NavWitnessScript();
        var witnessAt = script is not null && witness is not null ? script.IndexOf(witness, StringComparison.Ordinal) : -1;
        var registryAt = script?.IndexOf("const nativeAdd = methodOf(EventTargetPrototype, 'addEventListener');", witnessAt < 0 ? 0 : witnessAt + witness!.Length, StringComparison.Ordinal) ?? -1;
        log.Check(witnessAt >= 0 && registryAt > witnessAt, "NAV private listeners install before A2 hooks in one document-start script");
        log.Check(TraceScriptIdentity.From(script) is { ListenerCalls.Count: 2 }, "A7 identifies the exact combined script and relocated A2/A6 callsites");

        var privacyLog = new TestLog();
        privacyLog.Observe("prior SELECT test title", "removed shadow host preserves realm history");
        var outputStart = privacyLog.Everything.Length;
        privacyLog.Observe("NAV_REPORT", "structural facts only");
        log.Check(NavigationCausalitySelfTest.OutputIsPrivate(privacyLog, outputStart, "shadow host"), "NAV privacy ignores unrelated predecessor test titles");
        privacyLog.Observe("NAV_REPORT", "shadow host");
        log.Check(!NavigationCausalitySelfTest.OutputIsPrivate(privacyLog, outputStart, "shadow host"), "NAV privacy still rejects page text in its own observed output");
        // Host grammar positives: exactly CONFIRMED with method + safe path.
        var positives = new (string Name, NavigationRawFact Fact, string Method, string Path)[]
        {
            ("link GET", Link("/logout"), "GET", "/logout"),
            ("form GET", Form("/search", "GET"), "GET", "/search"),
            ("form POST", Form("/login", "POST"), "POST", "/login"),
            ("form method absent = GET", Form("/search", null), "GET", "/search"),
            ("formaction override", Form("/cart", "POST", formAction: "/override"), "POST", "/override"),
            ("formmethod override", Form("/cart", "GET", formMethod: "POST"), "POST", "/cart"),
            ("Enter-implicit single control", Form("/search", "GET", submitter: false, implicitCount: 1), "GET", "/search")
        };
        foreach (var (name, fact, method, path) in positives)
        {
            var (status, actualMethod, actualPath) = NavigationCausalityGrammar.Decide(fact);
            log.Check(status == NavigationStatus.Confirmed && actualMethod == method && actualPath == path,
                "NAV host grammar confirms " + name, status + " " + actualMethod + " " + actualPath);
        }
        // Host grammar negatives: fail-closed, never a method/path.
        var negatives = new (string Name, NavigationRawFact Fact, string Status)[]
        {
            ("witness discontinuity", Link("/x") with { WitnessComplete = false }, NavigationStatus.Witness),
            ("closed shadow", Link("/x") with { ShadowClosed = true }, NavigationStatus.Shadow),
            ("ambiguous", Link("/x") with { Ambiguous = true }, NavigationStatus.Ambiguous),
            ("iframe frame", Link("/x") with { TopFrame = false }, NavigationStatus.Frame),
            ("synthetic trust", Link("/x") with { Trusted = false }, NavigationStatus.Trust),
            ("epoch change", Link("/x") with { EpochStable = false }, NavigationStatus.Epoch),
            ("preventDefault", Link("/x") with { Prevented = true }, NavigationStatus.Cancelled),
            ("target unsupported", Link("/x", targetOk: false), NavigationStatus.Target),
            ("download", Link("/x", download: true), NavigationStatus.Download),
            ("cross-origin", Link("/x", crossOrigin: true), NavigationStatus.CrossOrigin),
            ("hash-only", Link("/x", hashOnly: true), NavigationStatus.HashOnly),
            ("href tamper", Link("/x", tampered: true), NavigationStatus.Tamper),
            ("unsafe route", Link("relative"), NavigationStatus.Route),
            ("multipart", Form("/x", "POST", enctypeOk: false), NavigationStatus.Enctype),
            ("unsupported method", Form("/x", "!"), NavigationStatus.Method),
            ("submitter other form", Form("/x", "POST", sameForm: false), NavigationStatus.Submitter),
            ("submitter disabled", Form("/x", "POST", disabled: true), NavigationStatus.Submitter),
            ("implicit two controls", Form("/x", "GET", submitter: false, implicitCount: 2), NavigationStatus.Implicit),
            ("formaction cross-origin", Form("/x", "POST", formAction: "/y", formActionCrossOrigin: true), NavigationStatus.CrossOrigin),
            ("unknown kind", Link("/x") with { Kind = "SETLOCATION" }, NavigationStatus.Malformed)
        };
        foreach (var (name, fact, expected) in negatives)
        {
            var (status, method, path) = NavigationCausalityGrammar.Decide(fact);
            log.Check(status == expected && method is null && path is null, "NAV host grammar fails closed on " + name, status);
        }

        // Authenticated stream: same discipline as TRACET6.
        foreach (var scenario in new[] { "native", "synthetic", "missing-seal", "early-sentinel", "missing-occurrence", "epoch", "nested", "wrong-event", "missing-submit-proof" })
        {
            var nativeCapability = HostCapability.CreateForTest();
            var nativeAuthority = ExecutionAuthority.Create(nativeCapability, requireTrusted: true,
                eventType: scenario == "wrong-event" ? "click" : "submit");
            const string nativeDocument = "0123456789abcdef0123456789abcdef";
            var nativeKey = nativeAuthority.ArmKeyForScript;
            nativeAuthority.AcceptAck($"ACK|{nativeDocument}|0|TXCE|{nativeCapability.Mac($"ack|{nativeAuthority.ArmId}|{nativeKey}|{nativeDocument}|0|TXCE")}");
            var nativeSequence = 0;
            void Root(string body) => nativeAuthority.OnMessage($"TRACEX1|{nativeAuthority.ArmId}|{nativeKey}|{nativeDocument}|0|{++nativeSequence}|{body}");
            var rootType = scenario == "wrong-event" ? "click" : "submit";
            var trusted = scenario == "synthetic" ? "0" : "1";
            var occurrence = scenario == "missing-occurrence" ? "0|0" : rootType == "submit" ? "2|2" : "1|1";
            if (rootType == "submit") Root("SENTINEL|1|1|click");
            if (scenario != "missing-occurrence") Root("SENTINEL|" + occurrence + "|" + rootType);
            Root($"ROOT|1|1|{rootType}|{trusted}|{(scenario == "nested" ? "1" : "0")}|6|0|ELEMENT|form|0|{occurrence}");
            if (rootType == "submit" && scenario is not ("missing-occurrence" or "missing-submit-proof")) Root("SUBMIT|1|1|2|2|1");
            Root($"BIND|1|1|{rootType}|{trusted}|1|{occurrence}");
            if (scenario != "missing-seal") Root("SEAL|1|SEALED|0|1|0|0|0|0|" +
                (scenario == "early-sentinel" ? "UNVERIFIED_EARLY_SENTINEL" : "APPLICATION_HANDLER_IDENTITY_UNVERIFIED"));
            if (scenario == "epoch") Root("EPOCH|1");
            var nativeStream = new NavigationCausalityStream(nativeAuthority);
            void Nav(int seq, string body) => nativeStream.OnMessage($"TRACEN2|{nativeAuthority.ArmId}|{nativeKey}|{nativeDocument}|0|{seq}|{body}");
            Nav(1, "BEGIN|FORM_NATIVE|1|0");
            Nav(2, "FACT|FORM_NATIVE|1|0|1|0|1|0|1|-|-|-|-|-|-|/login|POST|1|1|0|0|0|0|-|1|-|0|1|-|-");
            Nav(3, "END|1");
            var nativeExecution = nativeAuthority.Evaluate();
            var nativeResult = nativeStream.Evaluate(nativeExecution);
            log.Check(nativeExecution.RuntimeHandlerExecution == ExecutionProvenance.Unverified,
                "native form " + scenario + " does not fabricate a JS handler");
            log.Check(scenario == "native" ? nativeResult.State == "CONFIRMED" : nativeResult.State == "UNVERIFIED",
                "native form sealed-root authority " + scenario, nativeResult.Reason);
        }

        // Authenticated stream: same discipline as TRACET6.
        var capability = HostCapability.CreateForTest();
        var authority = ExecutionAuthority.Create(capability, requireTrusted: false);
        const string document = "0123456789abcdef0123456789abcdef";
        var key = authority.ArmKeyForScript;
        var ack = $"ACK|{document}|0|TXCE|{capability.Mac($"ack|{authority.ArmId}|{key}|{document}|0|TXCE")}";
        log.Check(authority.AcceptAck(ack), "NAV stream test uses an authenticated A2 arm");
        string Message(int sequence, string payload) => $"TRACEN2|{authority.ArmId}|{key}|{document}|0|{sequence}|{payload}";
        string FactLine(string kind, string method, string path)
        {
            var fields = new[]
            {
                kind, "1", "0", "1", "0", "1", "0", "1",
                kind == "LINK_NAV" ? path : "-", "0", "1", "0", "0", "0",
                kind == "FORM_NATIVE" ? path : "-", method, "1", "1", "0", "0", "0", "0", method, "1", "-", "0", "-", "-", "-"
            };
            return "FACT|" + string.Join('|', fields);
        }
        var gap = new NavigationCausalityStream(authority);
        gap.OnMessage(Message(1, "BEGIN|LINK_NAV|1|0"));
        gap.OnMessage(Message(3, "END|0"));
        log.Check(gap.Evaluate(ExecutionProvenance.Unavailable("TEST")).Reason == NavigationStatus.Gap, "stream sequence gap refuses navigation causality");
        var replay = new NavigationCausalityStream(authority);
        replay.OnMessage(Message(1, "BEGIN|LINK_NAV|1|0"));
        replay.OnMessage(Message(1, "END|0"));
        log.Check(replay.Evaluate(ExecutionProvenance.Unavailable("TEST")).Reason == NavigationStatus.Gap, "replayed sequence refuses navigation causality");
        var forged = new NavigationCausalityStream(authority);
        forged.OnMessage(Message(1, "BEGIN|LINK_NAV|1|0").Replace(key, new string('f', 64), StringComparison.Ordinal));
        log.Check(forged.Evaluate(ExecutionProvenance.Unavailable("TEST")).Reason == NavigationStatus.Gap, "page-forged arm key refuses navigation causality");
        var overflow = new NavigationCausalityStream(authority);
        overflow.OnMessage(Message(1, "BEGIN|LINK_NAV|0|1"));
        overflow.OnMessage(Message(2, "END|0"));
        log.Check(overflow.Evaluate(ExecutionProvenance.Unavailable("TEST")).Reason == NavigationStatus.Limit, "sticky navigation overflow refuses causality");
        var malformed = new NavigationCausalityStream(authority);
        malformed.OnMessage(Message(1, "BEGIN|LINK_NAV|1|0"));
        malformed.OnMessage(Message(2, "FACT|LINK_NAV|1"));
        malformed.OnMessage(Message(3, "END|0"));
        log.Check(malformed.Evaluate(ExecutionProvenance.Unavailable("TEST")).Reason == NavigationStatus.Gap, "malformed fact frame refuses causality");
        var oversized = new NavigationCausalityStream(authority);
        oversized.OnMessage(Message(1, "BEGIN|LINK_NAV|1|0") + new string('x', 4096));
        log.Check(oversized.Evaluate(ExecutionProvenance.Unavailable("TEST")).Reason == NavigationStatus.Limit && oversized.Bodies.Count == 0,
            "oversized page-posted navigation stream is refused before retention");
        // A complete authenticated stream still needs the A2 root execution to bind.
        var complete = new NavigationCausalityStream(authority);
        complete.OnMessage(Message(1, "BEGIN|LINK_NAV|1|0"));
        complete.OnMessage(Message(2, FactLine("LINK_NAV", "GET", "/logout")));
        complete.OnMessage(Message(3, "END|1"));
        log.Check(complete.Evaluate(ExecutionProvenance.Unavailable("TEST")).Reason == NavigationStatus.Interaction,
            "complete stream without a sealed A2 root stays UNVERIFIED");
        var a2Sequence = 0;
        void A2(string payload) => authority.OnMessage($"TRACEX1|{authority.ArmId}|{key}|{document}|0|{++a2Sequence}|{payload}");
        A2("SENTINEL|1|1|click");
        A2("ROOT|1|1|click|1|0|6|0|ELEMENT|a|1|1|1");
        A2("BIND|1|1|click|1|1|1|1");
        A2("EXEC|1|1|1|7|0|LINKED_EXACT|1|BUBBLING|ACTIVE|1|1|1");
        A2("SEAL|1|SEALED|1|1|1|0|0|9|APPLICATION_HANDLER_IDENTITY_UNVERIFIED");
        log.Check(complete.Evaluate(authority.Evaluate()) is { State: "CONFIRMED", Reason: NavigationStatus.Confirmed },
            "complete single fact with sealed exact root confirms without throwing");
        complete.OnMessage(Message(4, "CANCEL|LINK_NAV"));
        log.Check(complete.Evaluate(authority.Evaluate()) is { State: "UNVERIFIED", Reason: NavigationStatus.Cancelled },
            "preventDefault correction after END downgrades a sealed root");

        // A7 navigation verifier: independent browser-native check of one confirmed fact.
        var verifier = new NavigationCdpVerifier();
        const string main = "MAIN";
        var window = new NavigationCdpWindow { MainFrameId = main, OriginDigest = verifier.Digest("navo\0", "http://localhost:5000"), Closed = true, InitialLoaderId = "OLD", CommittedLoaderId = "NEW" };
        window.Requested.Add("anchorClick\0" + main + "\0" + verifier.Digest("navr\0", "GET\0/logout"));
        window.Documents["r1"] = new NavigationDirection("r1", main, "GET", "Document", "other",
            verifier.Digest("navo\0", "http://localhost:5000"), verifier.Digest("navr\0", "GET\0/logout"), "anchorClick", "NEW");
        var confirmed = new NavigationCausalityEvidence("CONFIRMED", NavigationStatus.Confirmed, "arm", "doc:0",
            [new NavigationFact("arm:1", 1, NavigationStatus.Confirmed, "LINK_NAV", "GET", "/logout", null, null)]);
        var evidence = verifier.Evaluate(window, confirmed);
        log.Check(evidence.State == "VERIFIED" && evidence.VerifiedCount == 1 && evidence.Schema == "trace.nav.a7.browser-cdp-verification/1",
            "A7-NAV independently verifies the confirmed navigation request", evidence.Reason);
        var noReason = new NavigationCdpWindow { MainFrameId = main, OriginDigest = window.OriginDigest, Closed = true, InitialLoaderId = "OLD", CommittedLoaderId = "NEW" };
        noReason.Documents["r1"] = window.Documents["r1"];
        log.Check(verifier.Evaluate(noReason, confirmed).Reason == NavigationCdpStatus.Reason, "A7-NAV requires the browser's own frameRequestedNavigation reason");
        var windowOpen = new NavigationCdpWindow { MainFrameId = main, OriginDigest = window.OriginDigest, Closed = true, InitialLoaderId = "OLD", CommittedLoaderId = "NEW", WindowOpenSeen = true };
        windowOpen.Requested.Add("anchorClick\0" + main + "\0" + verifier.Digest("navr\0", "GET\0/logout"));
        windowOpen.Documents["r1"] = window.Documents["r1"];
        log.Check(verifier.Evaluate(windowOpen, confirmed).Reason == NavigationCdpStatus.WindowOpen, "A7-NAV refuses a popup/window.open navigation");
        log.Check(verifier.Evaluate(window, confirmed with { Facts = [
            new NavigationFact("arm:1", 1, NavigationStatus.Confirmed, "LINK_NAV", "POST", "/logout", null, null)] }).State == "UNVERIFIED",
            "A7-NAV refuses a browser method mismatch");
        NavigationCdpWindow CopyWindow() {
            var result = new NavigationCdpWindow { MainFrameId = main, OriginDigest = window.OriginDigest,
                Closed = true, InitialLoaderId = "OLD", CommittedLoaderId = "NEW" };
            result.Requested.UnionWith(window.Requested);
            result.Documents["r1"] = window.Documents["r1"];
            return result;
        }
        foreach (var (name, mutate) in new (string, Action<NavigationCdpWindow>)[] {
            ("unclosed window", w => w.Closed = false),
            ("no committed loader", w => w.CommittedLoaderId = null),
            ("missing initial loader", w => w.InitialLoaderId = null),
            ("stale loader", w => w.Documents["r1"] = w.Documents["r1"] with { LoaderId = "OLD" }),
            ("missing request loader", w => w.Documents["r1"] = w.Documents["r1"] with { LoaderId = null }),
            ("other frame", w => w.Documents["r1"] = w.Documents["r1"] with { FrameId = "OTHER" }),
            ("wrong origin", w => w.Documents["r1"] = w.Documents["r1"] with { OriginDigest = "OTHER" }),
            ("wrong route", w => w.Documents["r1"] = w.Documents["r1"] with { RouteDigest = "OTHER" }),
            ("concurrent identical documents", w => w.Documents["r2"] = w.Documents["r1"] with { RequestId = "r2" }),
            ("script initiator", w => w.Documents["r1"] = w.Documents["r1"] with { InitiatorType = "script" }),
            ("missing initiator", w => w.Documents["r1"] = w.Documents["r1"] with { InitiatorType = null }),
            ("unbound native reason", w => w.Documents["r1"] = w.Documents["r1"] with { Reason = null }),
            ("conflict plus clean replacement", w => { w.Conflict.Add("bad"); }),
            ("superseded arm", w => w.Superseded = true),
            ("overflow", w => w.Overflow = true),
            ("failed commit barrier", w => w.Failure = NavigationCdpStatus.Unavailable)
        }) {
            var attacked = CopyWindow(); mutate(attacked);
            log.Check(verifier.Evaluate(attacked, confirmed).State == "UNVERIFIED", "A7-NAV refuses " + name);
        }
        void Parse(NavigationCdpWindow w, string kind, object input) => typeof(NavigationCdpVerifier)
            .GetMethod("Parse", BindingFlags.NonPublic | BindingFlags.Instance)!.Invoke(verifier, [w, JsonSerializer.Serialize(input), kind]);
        NavigationCdpWindow Empty() => new() { MainFrameId = main, OriginDigest = window.OriginDigest, InitialLoaderId = "OLD", CommittedLoaderId = "NEW", Closed = true };
        void Reason(NavigationCdpWindow w, string reason = "anchorClick", string origin = "http://localhost:5000") =>
            Parse(w, "reason", new { frameId = main, reason, url = origin + "/logout" });
        void Request(NavigationCdpWindow w, string id = "r1", string? initiator = "other", string loader = "NEW", bool redirect = false,
            string method = "GET", string route = "/logout") {
            var request = new Dictionary<string, object?> { ["requestId"] = id, ["frameId"] = main, ["loaderId"] = loader, ["type"] = "Document",
                ["request"] = new { method, url = "http://localhost:5000" + route }, ["initiator"] = new { type = initiator } };
            if (redirect) request["redirectResponse"] = new { status = 302 };
            Parse(w, "request", request);
        }
        var native = Empty(); Reason(native); Request(native);
        log.Check(verifier.Evaluate(native, confirmed).State == "VERIFIED", "F02 parser preserves native link and request-bound reason");
        foreach (var init in new string?[] { "script", null, "parser", "preload" }) {
            var attack = Empty(); Reason(attack); Request(attack, initiator: init);
            log.Check(verifier.Evaluate(attack, confirmed).State == "UNVERIFIED", "F02 parser refuses initiator " + (init ?? "absent"));
        }
        var stale = Empty(); Reason(stale); Request(stale, id: "old", loader: "OLD"); Request(stale);
        log.Check(verifier.Evaluate(stale, confirmed).Reason == NavigationCdpStatus.Reason, "F02 consumed reason cannot bind later request");
        var scriptReason = Empty(); Reason(scriptReason); Reason(scriptReason, "scriptInitiated"); Request(scriptReason);
        log.Check(verifier.Evaluate(scriptReason, confirmed).State == "UNVERIFIED", "F02 intervening script reason cannot reuse old native signal");
        var crossOrigin = Empty(); Reason(crossOrigin, origin: "http://other.invalid"); Request(crossOrigin);
        log.Check(verifier.Evaluate(crossOrigin, confirmed).Reason == NavigationCdpStatus.Reason, "F02 reason origin binds request instance");
        foreach (var scriptFirst in new[] { true, false }) {
            var conflict = Empty(); Reason(conflict); Request(conflict, initiator: scriptFirst ? "script" : "other");
            Request(conflict, initiator: scriptFirst ? "other" : "script"); Reason(conflict); Request(conflict, id: "clean");
            log.Check(verifier.Evaluate(conflict, confirmed).Reason == NavigationCdpStatus.Ambiguous, "F03 conflict stays sticky with clean replacement, script first=" + scriptFirst);
        }
        var duplicate = Empty(); Reason(duplicate); Request(duplicate); Request(duplicate);
        log.Check(verifier.Evaluate(duplicate, confirmed).State == "VERIFIED", "F03 identical duplicate is idempotent");
        var redirectWindow = Empty(); Reason(redirectWindow); Request(redirectWindow); Request(redirectWindow, redirect: true);
        log.Check(verifier.Evaluate(redirectWindow, confirmed).State == "VERIFIED", "F03 redirect retains only initial route claim");
        var postRedirect = Empty(); Reason(postRedirect, "formSubmissionPost"); Request(postRedirect, method: "POST");
        Request(postRedirect, redirect: true, route: "/redirected");
        var postClaim = confirmed with { Facts = [new NavigationFact("arm:1", 1, NavigationStatus.Confirmed,
            "FORM_NATIVE", "POST", "/logout", null, null)] };
        var nativePostProof = verifier.Evaluate(postRedirect, postClaim);
        log.Check(nativePostProof.State == "UNVERIFIED" && nativePostProof.Reason == NavigationCdpStatus.NativeRootRequired &&
            postClaim.BindBrowser(nativePostProof).ConfirmedCount == 0,
            "native POST redirect preserves observation but requires independent native root");
        var redirectedClaim = confirmed with { Facts = [new NavigationFact("arm:1", 1, NavigationStatus.Confirmed,
            "FORM_NATIVE", "GET", "/redirected", null, null)] };
        log.Check(verifier.Evaluate(postRedirect, redirectedClaim).State == "UNVERIFIED", "redirect destination cannot become the trusted form action");
        foreach (var reason in new[] { NavigationCdpStatus.Unavailable, NavigationCdpStatus.NotObserved, NavigationCdpStatus.Initiator, NavigationCdpStatus.Ambiguous }) {
            var rejected = new NavigationCdpEvidence("UNVERIFIED", reason, confirmed.InteractionId, confirmed.DocumentGeneration, 0, []);
            var published = confirmed.BindBrowser(rejected);
            log.Check(published is { State: "UNVERIFIED", ConfirmedCount: 0 } && published.Facts[0].Path is null,
                "F01 raw provisional FACT cannot publish CONFIRMED without native browser proof: " + reason);
        }
        log.Check(confirmed.BindBrowser(evidence).State == "CONFIRMED", "F01 native proof preserves supported navigation value");
        log.Check(confirmed.BindBrowser(evidence with { InteractionId = "other" }).State == "UNVERIFIED", "F01 other interaction browser proof cannot confirm");
    }

    private static void MissingBooleanAndKindRegressions(TestLog log)
    {
        foreach (var kind in new[] { "LINK_NAV", "FORM_NATIVE" })
        {
            var cap = HostCapability.CreateForTest();
            var type = kind == "FORM_NATIVE" ? "submit" : "click";
            var a = ExecutionAuthority.Create(cap, requireTrusted: true, eventType: type);
            const string doc = "0123456789abcdef0123456789abcdef";
            var key = a.ArmKeyForScript;
            a.AcceptAck($"ACK|{doc}|0|TXCE|{cap.Mac($"ack|{a.ArmId}|{key}|{doc}|0|TXCE")}");
            var sequence = 0;
            void Root(string body) => a.OnMessage($"TRACEX1|{a.ArmId}|{key}|{doc}|0|{++sequence}|{body}");
            var occurrence = type == "submit" ? "2|2" : "1|1";
            if (type == "submit") Root("SENTINEL|1|1|click");
            Root("SENTINEL|" + occurrence + "|" + type);
            Root($"ROOT|1|1|{type}|1|0|6|0|ELEMENT|{(type == "click" ? "a" : "form")}|1|{occurrence}");
            if (type == "submit") Root("SUBMIT|1|1|2|2|1");
            Root($"BIND|1|1|{type}|1|1|{occurrence}");
            if (kind == "LINK_NAV") Root("EXEC|1|1|1|7|0|LINKED_EXACT|1|BUBBLING|ACTIVE|1|1|1");
            Root(kind == "LINK_NAV" ? "SEAL|1|SEALED|1|1|1|0|0|9|APPLICATION_HANDLER_IDENTITY_UNVERIFIED" :
                "SEAL|1|SEALED|0|1|0|0|0|0|APPLICATION_HANDLER_IDENTITY_UNVERIFIED");
            var fields = (kind == "LINK_NAV" ?
                "LINK_NAV|1|0|1|0|1|0|1|/target|0|1|0|0|0|-|-|-|-|-|-|-|-|-|-|-|-|-|-|-" :
                "FORM_NATIVE|1|0|1|0|1|0|1|-|-|-|-|-|-|/target|GET|1|1|0|1|1|0|-|1|-|0|-|-|-").Split('|');
            var required = kind == "LINK_NAV" ? new[] { 1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13 } :
                new[] { 1, 2, 3, 4, 5, 6, 7, 16, 17, 18, 19, 20, 21, 23, 25 };
            NavigationCausalityEvidence Evaluate(string[] values, string beginKind, string? cancel = null)
            {
                var stream = new NavigationCausalityStream(a);
                void Nav(int seq, string body) => stream.OnMessage($"TRACEN2|{a.ArmId}|{key}|{doc}|0|{seq}|{body}");
                Nav(1, "BEGIN|" + beginKind + "|1|0"); Nav(2, "FACT|" + string.Join('|', values)); Nav(3, "END|1");
                if (cancel is not null) Nav(4, "CANCEL|" + cancel);
                return stream.Evaluate(a.Evaluate());
            }
            var positive = Evaluate(fields, kind);
            log.Check(positive.State == "CONFIRMED", "A2 sparse unused fields preserve " + kind, positive.Reason);
            var browser = new NavigationCdpEvidence("VERIFIED", NavigationCdpStatus.Verified, positive.InteractionId,
                positive.DocumentGeneration, 1, [new NavigationCdpVerification(a.ArmId + ":1", NavigationCdpStatus.Verified, "request", "frame", "loader")]);
            foreach (var index in required)
            foreach (var absent in new[] { "-", "", "null", "undefined" })
            {
                var missing = (string[])fields.Clone(); missing[index] = absent;
                var result = Evaluate(missing, kind).BindBrowser(browser);
                log.Check(result.State == "UNVERIFIED" && result.Facts.All(f => f.Method is null && f.Path is null),
                    $"A2 {kind} required boolean {index} absent={absent} stays UNVERIFIED after A7", result.Reason);
            }
            var other = kind == "LINK_NAV" ? "FORM_NATIVE" : "LINK_NAV";
            foreach (var result in new[] { Evaluate(fields, other), Evaluate(fields, kind, other) })
                log.Check(result.State == "UNVERIFIED" && result.Reason == NavigationStatus.Gap,
                    "A2 BEGIN/FACT/CANCEL kind conflict refuses " + kind, result.Reason);
            log.Check(Evaluate(fields, kind, kind).Reason == NavigationStatus.Cancelled,
                "A2 matching cancellation retains " + kind);
            if (kind == "FORM_NATIVE")
            {
                var implicitFields = (string[])fields.Clone(); implicitFields[19] = "0"; implicitFields[26] = "1";
                foreach (var index in new[] { 20, 21, 23, 25 }) implicitFields[index] = "-";
                log.Check(Evaluate(implicitFields, kind).State == "CONFIRMED", "A2 absent submitter accepts unused sentinels");
            }
        }
        foreach (var raw in new[] { Link("/target") with { Prevented = null }, Form("/target", "GET") with { Disabled = null },
            Form("/target", "GET") with { SubmitterPresent = null } })
            log.Check(NavigationCausalityGrammar.Decide(raw) == (NavigationStatus.Malformed, null, null),
                "A2 direct nullable raw fact cannot fabricate negative boolean evidence");
    }
}
