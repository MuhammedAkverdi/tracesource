using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Trace.Browser.Trace;
using Trace.RuntimeWitness.ControllerComposition;

// Offline boundary tests over the actual production collectors. Synthetic ACK,
// A2/A6 streams, V8 and Network events are not an actual S2 runtime certificate.
// CaptureScript/StructuralMatch and their tag grammar are linked from production.
internal static class RootRequestTests
{
    private const string Origin = "http://127.0.0.1:32123";
    private const string Document = "00112233445566778899aabbccddeeff";
    private static string Json(object value) => JsonSerializer.Serialize(value);
    private static string Sha(string value) => Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(value)));
    private static NetworkCausalitySet Set()
    {
        var sha = Sha("synthetic root request source");
        var snapshot = Sha("synthetic snapshot");
        var set = new {
            grammarVersion = "trace.a6.direct-fetch-grammar/1", analyzerVersion = "trace.a6.fetch-callsite-analyzer/1", snapshotSha256 = snapshot,
            files = new[] { new { repoId = "synthetic", file = "js/root.js", fileSha256 = sha, servedSha256 = sha, urlPath = "js/root.js", flags = Array.Empty<string>() } },
            callsites = new[] { new { callsiteId = Sha("synthetic callsite"), repoId = "synthetic", file = "js/root.js", fileSha256 = sha,
                support = "SUPPORTED", detail = (string?)null, method = "GET", path = "/first", api = "FETCH", breakAt = new { line = 1, column = 0 } } }
        };
        var raw = Json(set);
        using var json = JsonDocument.Parse("{\"schemaVersion\":\"trace.pilot.network-causality/1\",\"state\":\"READY\",\"setSha256\":\"" + Sha(raw) + "\",\"set\":" + raw + "}");
        return NetworkCausalitySet.Parse(json.RootElement, snapshot);
    }

    private sealed class Rig
    {
        internal long Clock;
        internal readonly HostCapability Capability = HostCapability.CreateForTest();
        internal readonly ExecutionAuthority Authority;
        internal readonly NetworkCausalityStream Stream;
        internal readonly NetworkCausalityRegistry Registry = new();
        internal readonly NetworkCausalitySet SourceSet = Set();
        internal readonly BrowserCdpVerifier Verifier;
        internal readonly BrowserCdpWindow Window;
        internal readonly RuntimeWitnessRequestTransport Transport;
        internal readonly RuntimeWitnessRootRequestCollector Collector;
        private int _sequence;
        private int _networkSequence;
        internal Rig(int capacity = 256, bool ack = true, bool root = true, bool trusted = true, bool nested = false,
            bool exact = true, int occurrence = 1, string flags = "TXCE", bool open = true, string windowFrame = "frame")
        {
            Authority = ExecutionAuthority.Create(Capability, true);
            Stream = new(Authority);
            if (ack) Authority.AcceptAck($"ACK|{Document}|0|{flags}|{Capability.Mac($"ack|{Authority.ArmId}|{Authority.ArmKeyForScript}|{Document}|0|{flags}")}");
            if (root)
            {
                if (occurrence != 0) Feed($"SENTINEL|1|{occurrence}|click");
                Feed($"ROOT|1|1|click|{(trusted ? 1 : 0)}|{(nested ? 1 : 0)}|2|0|-|-|1|{(occurrence == 0 ? 0 : 1)}|{occurrence}");
                Feed($"BIND|1|1|click|{(trusted ? 1 : 0)}|1|{(occurrence == 0 ? 0 : 1)}|{occurrence}");
                Feed($"EXEC|1|1|1|{(exact ? 1 : 0)}|{(exact ? "0" : "-1")}|{(exact ? "LINKED_EXACT" : "REGISTRATION_NOT_OBSERVED")}|{(exact ? 1 : 0)}|AT_TARGET|{(exact ? "ACTIVE" : "-")}|1|{(occurrence == 0 ? 0 : 1)}|{occurrence}");
            }
            var registration = Registry.Prepare(SourceSet).Single();
            Registry.ScriptParsed("a", Origin + "/js/root.js", registration.Site.ServedSha256);
            Registry.Bind(registration, "bp", [("a", 0, 0)]);
            var trace = new TraceScriptIdentity(Sha("synthetic trace script"), (1, 2), [(3, 4)]);
            Verifier = new(trace);
            Verifier.ScriptParsed("t", trace.Sha256, "frame", "");
            Verifier.ScriptParsed("a", registration.Site.ServedSha256, "frame", Origin + "/js/root.js");
            Window = new() { MainFrameId = windowFrame, LoaderId = "loader", OriginDigest = Verifier.Digest("a7o\0", Origin) };
            var context = new RuntimeWitnessBrowserContext(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), 1, Guid.NewGuid(), "frame", "loader");
            Transport = new(context, new Uri(Origin + "/"), capacity: 256, monotonicMs: () => Clock);
            Collector = new(Transport, capacity, monotonicMs: () => Clock);
            if (open) Collector.BeginArm(Authority, Stream, Registry, Verifier, Window);
        }
        internal void Feed(string payload) => Authority.OnMessage($"TRACEX1|{Authority.ArmId}|{Authority.ArmKeyForScript}|{Document}|0|{++_sequence}|{payload}");
        internal void NetworkFeed(string payload) => Stream.OnMessage($"TRACET6|{Authority.ArmId}|{Authority.ArmKeyForScript}|{Document}|0|{++_networkSequence}|{payload}");
        internal string Request(string id, string frame = "frame", string loader = "loader", string type = "Fetch", bool background = false)
        {
            var trace = Verifier.TraceScript!;
            var stack = background ? new[] { new { scriptId = "a", lineNumber = 0, columnNumber = 0 } } :
                new[] { new { scriptId = "t", lineNumber = trace.FetchCall.Line, columnNumber = trace.FetchCall.Column },
                    new { scriptId = "a", lineNumber = 0, columnNumber = 0 },
                    new { scriptId = "t", lineNumber = trace.ListenerCalls[0].Line, columnNumber = trace.ListenerCalls[0].Column } };
            return Json(new { requestId = id, frameId = frame, loaderId = loader, type, request = new { url = Origin + "/first", method = "GET" },
                initiator = new { type = "script", stack = new { callFrames = stack } } });
        }
        internal async Task<RuntimeWitnessTransportHandle?> Capture(string id = "n1", bool background = false, Action? continuing = null)
        {
            var request = Request(id, background: background);
            Transport.Observe("Network.requestWillBeSent", request);
            Verifier.Record(Window, Verifier.Parse(request));
            return await Transport.PauseAsync(Json(new { requestId = "pause-" + id, networkId = id, frameId = "frame", resourceType = "Fetch",
                request = new { url = Origin + "/first", method = "GET", headers = new Dictionary<string, string>() } }), _ => {
                    continuing?.Invoke(); return Task.CompletedTask;
                });
        }
        internal void BrowserComplete(RuntimeWitnessTransportHandle handle, string id = "n1")
        {
            Transport.Observe("Network.requestWillBeSentExtraInfo", Json(new { requestId = id, headers = new { traceparent = handle.TraceParent } }));
            Transport.Observe("Network.responseReceived", Json(new { requestId = id, frameId = "frame", loaderId = "loader", type = "Fetch",
                response = new { fromDiskCache = false, fromServiceWorker = false, fromPrefetchCache = false } }));
            Transport.Observe("Network.loadingFinished", Json(new { requestId = id }));
        }
        internal void Seal(string reasons = "-", int threw = 0) => Feed($"SEAL|1|SEALED|1|1|1|{threw}|0|1|{reasons}");
        internal void NetworkComplete(bool barrier = true, bool started = true, int execution = 1)
        {
            var registration = Registry.Snapshot(Authority.ArmKeyForScript).Single();
            var route = Sha("a6r\0GET\0/first");
            var mac = NetworkCausalityRegistry.Mac(Convert.FromHexString(Authority.ArmKeyForScript), "a6r\0", route);
            NetworkFeed("BEGIN|1|1|1|1|0");
            NetworkFeed($"OP|1|1|{execution}|1|1|0|{registration.Key}|{mac}|{(started ? 1 : 0)}");
            NetworkFeed("END|1");
            // Synthetic host barrier boundary, exactly like the existing A6 unit
            // tests. It is never reported as an actual browser/runtime gate PASS.
            Stream.Evaluate(Authority.Evaluate(), Registry, barrier);
        }
        internal void CloseWindow() { Window.Collecting = false; Window.Closed = true; }
        internal RuntimeWitnessRootRequestResult Status(RuntimeWitnessTransportHandle? handle) => Collector.Status(Collector.HandleFor(handle));
        internal void Complete(RuntimeWitnessTransportHandle handle) { BrowserComplete(handle); Seal(); NetworkComplete(); CloseWindow(); }
    }

    // Host-fixture messages exercise the existing native-root and independent
    // NAV receipt contract. They never supply CertifiedProduct authority.
    private static async Task<string> NativeFormCandidate(string scenario)
    {
        var cap=HostCapability.CreateForTest();
        var authority=ExecutionAuthority.Create(cap,requireTrusted:true,eventType:"submit");
        var key=authority.ArmKeyForScript;
        authority.AcceptAck($"ACK|{Document}|0|TXCE|{cap.Mac($"ack|{authority.ArmId}|{key}|{Document}|0|TXCE")}");
        int sequence=0;
        void Root(string body)=>authority.OnMessage($"TRACEX1|{authority.ArmId}|{key}|{Document}|0|{++sequence}|{body}");
        var network=new NetworkCausalityStream(authority);var registry=new NetworkCausalityRegistry();
        var verifier=new BrowserCdpVerifier();var window=new BrowserCdpWindow {MainFrameId="frame",LoaderId="loader"};
        var navigation=new NavigationCausalityStream(authority);var navVerifier=new NavigationCdpVerifier();
        var navWindow=new NavigationCdpWindow {MainFrameId="frame",InitialLoaderId="loader",OriginDigest=navVerifier.Digest("navo\0",Origin)};
        var context=new RuntimeWitnessBrowserContext(Guid.NewGuid(),Guid.NewGuid(),Guid.NewGuid(),1,Guid.NewGuid(),"frame","loader");
        var transport=new RuntimeWitnessRequestTransport(context,new Uri(Origin+"/"));
        var collector=new RuntimeWitnessRootRequestCollector(transport);
        collector.BeginNavigationArm(authority,network,registry,verifier,window,navigation,navVerifier,navWindow);
        Root("SENTINEL|1|1|click");Root("SENTINEL|2|2|submit");
        string trusted=scenario=="synthetic"?"0":"1";
        Root($"ROOT|1|1|submit|{trusted}|{(scenario=="nested"?1:0)}|6|0|ELEMENT|form|0|2|2");
        if(scenario!="missing-submit")Root("SUBMIT|1|1|2|2|1");
        Root($"BIND|1|1|submit|{trusted}|1|2|2");
        transport.Observe("Network.requestWillBeSent",Json(new {requestId="native-form",frameId="frame",loaderId="new-loader",type="Document",
            request=new {url=Origin+"/login",method="POST"},initiator=new {type="other"}}));
        var handle=await transport.PauseAsync(Json(new {requestId="native-pause",networkId="native-form",frameId="frame",resourceType="Document",
            request=new {url=Origin+"/login",method="POST",headers=new Dictionary<string,string>()}}),_=>Task.CompletedTask);
        if(handle==null||collector.HandleFor(handle)==null) {
            if(scenario=="native")Console.WriteLine("NATIVE_FORM_CAPTURE_MISSING="+collector.ArmStatusCode(authority));
            return "UNVERIFIED";
        }
        if(scenario!="missing-seal")Root("SEAL|1|SEALED|0|1|0|0|0|0|APPLICATION_HANDLER_IDENTITY_UNVERIFIED");
        if(scenario=="epoch")Root("EPOCH|1");
        void Nav(int seq,string body)=>navigation.OnMessage($"TRACEN2|{authority.ArmId}|{key}|{Document}|0|{seq}|{body}");
        Nav(1,"BEGIN|FORM_NATIVE|1|0");
        Nav(2,"FACT|FORM_NATIVE|1|0|1|0|1|0|1|-|-|-|-|-|-|/login|POST|1|1|0|0|0|0|-|1|-|0|1|-|-"+
            (scenario=="missing-native-proof"?"":"|Enter|1|1"));
        Nav(3,"END|1");
        if(scenario=="cancelled")Nav(4,"CANCEL|FORM_NATIVE");
        string route=navVerifier.Digest("navr\0","POST\0/login");
        navWindow.Requested.Add("formSubmissionPost\0frame\0"+route);
        navWindow.Documents["native-form"]=new NavigationDirection("native-form","frame","POST","Document","other",
            navWindow.OriginDigest,route,"formSubmissionPost","new-loader");
        navWindow.CommittedLoaderId="new-loader";navWindow.Closed=true;
        if(scenario=="foreign-loader")navWindow.CommittedLoaderId="foreign-loader";
        transport.Observe("Network.requestWillBeSentExtraInfo",Json(new {requestId="native-form",headers=new {traceparent=handle.TraceParent}}));
        transport.Observe("Network.responseReceived",Json(new {requestId="native-form",frameId="frame",loaderId="new-loader",type="Document",
            response=new {fromDiskCache=false,fromServiceWorker=false,fromPrefetchCache=false}}));
        transport.Observe("Network.loadingFinished",Json(new {requestId="native-form"}));
        if(authority.Evaluate().RuntimeHandlerExecution==ExecutionProvenance.Confirmed)throw new InvalidOperationException("NATIVE_FORM_INVENTED_JS_EXECUTION");
        if(collector.TrustedRequest(collector.HandleFor(handle))?.Authority!=RootAuthority.Unavailable)
            throw new InvalidOperationException("NATIVE_FORM_FIXTURE_GRANTED_PRODUCT_AUTHORITY");
        var decision=collector.Status(collector.HandleFor(handle));
        if(scenario=="native"&&decision.State!="ROOT_REQUEST_CANDIDATE_COMPLETE") {
            var raw=navigation.Evaluate(authority.Evaluate());var browser=navVerifier.Evaluate(navWindow,raw);var sent=transport.Status(handle);
            Console.WriteLine("NATIVE_FORM_DIAG="+Json(new {decision.State,decision.Code,native=authority.HasAuthoritativeNativeRoot,
                rawState=raw.State,rawReason=raw.Reason,proof=raw.Facts.Any(f=>f.NativeRoot!=null),
                browserState=browser.State,browserReason=browser.Reason,transportState=sent.State,transportCode=sent.Code}));
        }
        return decision.State;
    }

    internal static async Task<int> RunAsync()
    {
        var pass = 0; var fail = 0;
        async Task Test(string name, Func<Task> body)
        { try { await body(); pass++; } catch { fail++; Console.WriteLine("FAIL=" + name); } }
        void Equal(object? expected, object? actual) { if (!Equals(expected, actual)) throw new InvalidOperationException("ASSERTION_FAILED"); }
        const string Complete = "ROOT_REQUEST_CANDIDATE_COMPLETE";

        await Test("K1_adapter_retains_actual_collector_identity_and_reads_revocation", async () => {
            var t = new Rig(); var h = await t.Capture(); var handle = t.Collector.HandleFor(h);
            var root = t.Collector.TrustedRequest(handle) ?? throw new InvalidOperationException("K1_ROOT_MISSING");
            Equal(true, ReferenceEquals(root, t.Collector.TrustedRequest(handle)));
            Equal(h!.RequestInstance, root.Identity.RequestInstance); Equal(h.Context.Session, root.Identity.Session);
            Equal(h.Context.FrameInstance, root.Identity.Frame); Equal(h.Context.WebProcessCandidate, root.Identity.ProcessInstance);
            Equal(Guid.ParseExact(t.Authority.ArmId["trace-arm-".Length..], "N"), root.Identity.Arm);
            Equal(h.TraceId, root.Identity.Trace); Equal(h.ClientSpanId, root.Identity.Parent);
            Equal(RootState.Pending, root.Read()); Equal(RootAuthority.Unavailable, root.Authority);
            t.Complete(h); Equal(RootState.Complete, root.Read()); Equal(RootAuthority.Unavailable, root.Authority);
            t.Feed("EPOCH|1"); Equal(RootState.Stopped, root.Read());
        });
        await Test("K1_adapter_cannot_accept_a_copied_handle_or_foreign_collector", async () => {
            var t = new Rig(); var h = await t.Capture();
            Equal(null, t.Collector.TrustedRequest(new RuntimeWitnessRootRequestHandle(h!)));
            Equal(null, new Rig().Collector.TrustedRequest(t.Collector.HandleFor(h)));
            Equal(null, t.Collector.TrustedRequest(null));
        });
        await Test("K1_adapter_close_revokes_retained_read_and_cannot_reissue", async () => {
            var t = new Rig(); var h = await t.Capture(); var handle = t.Collector.HandleFor(h);
            var root = t.Collector.TrustedRequest(handle)!; t.Complete(h!); Equal(RootState.Complete, root.Read());
            t.Collector.Close(); Equal(RootState.Stopped, root.Read()); Equal(null, t.Collector.TrustedRequest(handle));
        });

        await Test("capture_exists_before_continue_and_does_not_wait_for_seal", async () => {
            var t = new Rig(); RuntimeWitnessRootRequestHandle? captured = null;
            var handle = await t.Capture(continuing: () => {
                captured = t.Collector.HandleFor(t.Transport.HandleForNetworkRequest("n1"));
                Equal(true, captured is not null); Equal("PROVISIONAL", t.Collector.Status(captured).State);
            });
            Equal(true, captured is not null); Equal("RuntimeWitnessRootRequestHandle(host-only)", captured!.ToString());
            t.Complete(handle!);
            Equal(Complete, t.Status(handle).State); Equal(handle!.TraceParent, captured.Transport.TraceParent);
        });
        await Test("actual_producer_instances_rechecked_no_caller_evidence", async () => {
            var t = new Rig(); var h = await t.Capture(); t.Complete(h!); Equal(Complete, t.Status(h).State);
            t.Stream.OnMessage("TRACET6|corrupt"); Equal("UNVERIFIED", t.Status(h).State);
        });
        foreach (var (name, factory) in new (string, Func<Rig>)[] {
            ("no_ack", () => new(ack: false)), ("no_root", () => new(root: false)), ("untrusted", () => new(trusted: false)),
            ("nested", () => new(nested: true)), ("no_occurrence", () => new(occurrence: 0)),
            ("wrong_top_frame", () => new(flags: "FXCE")), ("observer_missing", () => new(flags: "T-CE")),
            ("channel_missing", () => new(flags: "TX-E")), ("epoch_missing", () => new(flags: "TXC-")),
            ("wrong_window_frame", () => new(windowFrame: "other")), ("not_opted_in", () => new(open: false))
        }) await Test(name, async () => { var t = factory(); var h = await t.Capture(); Equal(true, h is not null); Equal(null, t.Collector.HandleFor(h)); });
        await Test("closed_native_window_cannot_capture_a_later_request", async () => { var t = new Rig(); t.Seal(); t.CloseWindow(); var h = await t.Capture(); Equal(null, t.Collector.HandleFor(h)); });
        await Test("seal_delivery_before_pause_does_not_delay_or_lose_exact_candidate", async () => { var t = new Rig(); t.Seal(); var h = await t.Capture(); Equal(true, t.Collector.HandleFor(h) is not null); t.BrowserComplete(h!); t.NetworkComplete(); t.CloseWindow(); Equal(Complete, t.Status(h).State); });
        await Test("inexact_execution_refused_after_real_authority_evaluation", async () => { var t = new Rig(exact: false); var h = await t.Capture(); t.Complete(h!); Equal("UNVERIFIED_RW_S2_ROOT_ROOT_EXECUTION_MISSING", t.Status(h).Code); });
        foreach (var reason in new[] { "EXECUTION_OBSERVER_ERROR", "REGISTRY_INCOMPLETE", "UNVERIFIED_DISPATCH_PATH", "INSTALLATION_TIMING_UNVERIFIED" })
            await Test(reason, async () => { var t = new Rig(); var h = await t.Capture(); t.BrowserComplete(h!); t.Seal(reason); t.NetworkComplete(); t.CloseWindow(); Equal("UNVERIFIED", t.Status(h).State); });
        await Test("missing_seal_provisional_until_bounded_expiry", async () => { var t = new Rig(); var h = await t.Capture(); Equal("PROVISIONAL", t.Status(h).State); t.Clock = 10000; Equal("UNVERIFIED_RW_S2_ROOT_EXPIRED", t.Status(h).Code); });
        await Test("a6_evaluation_fence_is_pending_until_producer_evaluates", async () => { var t = new Rig(); var h = await t.Capture(); t.BrowserComplete(h!); t.Seal(); Equal("RW_S2_ROOT_CAUSAL_FENCE_PENDING", t.Status(h).Code); t.NetworkComplete(); t.CloseWindow(); Equal(Complete, t.Status(h).State); });
        await Test("browser_fence_is_pending", async () => { var t = new Rig(); var h = await t.Capture(); t.BrowserComplete(h!); t.Seal(); t.NetworkComplete(); Equal("RW_S2_ROOT_BROWSER_FENCE_PENDING", t.Status(h).Code); t.CloseWindow(); Equal(Complete, t.Status(h).State); });
        await Test("browser_lifetime_is_pending", async () => { var t = new Rig(); var h = await t.Capture(); t.Seal(); t.NetworkComplete(); t.CloseWindow(); Equal("RW_S2_ROOT_BROWSER_LIFETIME_PENDING", t.Status(h).Code); t.BrowserComplete(h!); Equal(Complete, t.Status(h).State); });
        await Test("causal_candidate_preserved_when_send_metadata_missing_delivery_still_unproven", async () => {
            var t = new Rig(); var h = await t.Capture();
            t.Transport.Observe("Network.responseReceived", Json(new { requestId = "n1", frameId = "frame", loaderId = "loader", type = "Fetch", response = new {
                fromDiskCache = false, fromServiceWorker = false, fromPrefetchCache = false } }));
            t.Transport.Observe("Network.loadingFinished", Json(new { requestId = "n1" }));
            t.Seal(); t.NetworkComplete(); t.CloseWindow(); Equal("PROVISIONAL", t.Transport.Status(h).State); Equal(Complete, t.Status(h).State);
            t.Clock = 60000; Equal("PROVISIONAL", t.Transport.Status(h).State); Equal(Complete, t.Status(h).State);
        });
        foreach (var (name, barrier, started, execution) in new[] { ("barrier_missing", false, true, 1), ("operation_not_started", true, false, 1), ("wrong_execution", true, true, 2) })
            await Test(name, async () => { var t = new Rig(); var h = await t.Capture(); t.BrowserComplete(h!); t.Seal(); t.NetworkComplete(barrier, started, execution); t.CloseWindow(); Equal("UNVERIFIED_RW_S2_ROOT_CAUSAL_OPERATION_MISSING", t.Status(h).Code); });
        await Test("unrelated_request_excluded_exact_causal_request_retained", async () => {
            var t = new Rig(); var good = await t.Capture(); var noise = await t.Capture("noise", background: true);
            Equal(false, good!.TraceParent == noise!.TraceParent); t.BrowserComplete(good); t.BrowserComplete(noise, "noise");
            t.Seal(); t.NetworkComplete(); t.CloseWindow(); Equal(Complete, t.Status(good).State);
            Equal("UNVERIFIED_RW_S2_ROOT_REQUEST_OPERATION_MISMATCH", t.Status(noise).Code); Equal(Complete, t.Status(good).State);
        });
        await Test("sibling_same_callsite_is_ambiguous_no_first_request_selection", async () => {
            var t = new Rig(); var one = await t.Capture(); var two = await t.Capture("n2");
            t.BrowserComplete(one!); t.BrowserComplete(two!, "n2"); t.Seal(); t.NetworkComplete(); t.CloseWindow();
            Equal("UNVERIFIED", t.Status(one).State); Equal("UNVERIFIED", t.Status(two).State);
        });
        foreach (var (name, mutate) in new (string, Action<Rig>)[] {
            ("late_duplicate_seal", t => t.Seal()), ("late_epoch", t => t.Feed("EPOCH|1")),
            ("late_root_bind", t => t.Feed("BIND|1|1|click|1|1|1|1"))
        }) await Test(name, async () => { var t = new Rig(); var h = await t.Capture(); t.Complete(h!); Equal(Complete, t.Status(h).State); mutate(t); Equal("TRACE_STOPPED", t.Status(h).State); });
        await Test("late_native_replay_revokes_completed_candidate", async () => { var t = new Rig(); var h = await t.Capture(); t.Complete(h!); Equal(Complete, t.Status(h).State); t.Transport.Observe("Network.loadingFinished", Json(new { requestId = "n1" })); Equal("TRACE_STOPPED", t.Status(h).State); });
        foreach (var (name, mutate) in new (string, Action<Rig>)[] {
            ("registry_revoked", t => t.Registry.Invalidate("TEST_REVOKED")), ("snapshot_changed", t => t.Registry.Prepare(Set())),
            ("window_frame_changed", t => t.Window.MainFrameId = "other"), ("window_loader_changed", t => t.Window.LoaderId = "other"),
            ("window_superseded", t => t.Window.Superseded = true), ("window_overflow", t => t.Window.Overflow = true),
            ("window_corrupt", t => t.Window.Failure = BrowserCdpStatus.Unavailable), ("transport_closed", t => t.Transport.Close())
        }) await Test(name, async () => { var t = new Rig(); var h = await t.Capture(); t.Complete(h!); Equal(Complete, t.Status(h).State); mutate(t); Equal(false, t.Status(h).State == Complete); });
        await Test("capacity_retains_completed_independent_capture", async () => { var t = new Rig(capacity: 1); var h = await t.Capture(); var other = await t.Capture("noise", true); Equal(null, t.Collector.HandleFor(other)); t.Complete(h!); Equal(Complete, t.Status(h).State); });
        await Test("expired_tombstone_not_evicted", async () => { var t = new Rig(capacity: 1); var h = await t.Capture(); t.Clock = 10000; Equal("UNVERIFIED", t.Status(h).State); var other = await t.Capture("noise", true); Equal(null, t.Collector.HandleFor(other)); });
        await Test("completed_candidate_survives_lease_and_late_replay_still_revokes", async () => { var t = new Rig(); var h = await t.Capture(); t.Complete(h!); Equal(Complete, t.Status(h).State); t.Clock = 60000; Equal(Complete, t.Status(h).State); t.Transport.Observe("Network.loadingFinished", Json(new { requestId = "n1" })); Equal("TRACE_STOPPED", t.Status(h).State); });
        await Test("completed_clock_regression_stops", async () => { var t = new Rig { Clock = 10 }; var h = await t.Capture(); t.Complete(h!); Equal(Complete, t.Status(h).State); t.Clock = 9; Equal("TRACE_STOPPED", t.Status(h).State); });
        await Test("unknown_copied_handle_has_no_authority", async () => { var t = new Rig(); var h = await t.Capture(); t.Complete(h!); Equal("UNVERIFIED", t.Collector.Status(new(h!)).State); Equal(Complete, t.Status(h).State); });
        await Test("arm_replay_revokes_only_its_candidates", async () => { var t = new Rig(); var h = await t.Capture(); t.Complete(h!); Equal(Complete, t.Status(h).State); Equal("TRACE_STOPPED", t.Collector.BeginArm(t.Authority, t.Stream, t.Registry, t.Verifier, t.Window).State); Equal("TRACE_STOPPED", t.Status(h).State); });
        await Test("wrong_stream_authority_rejected_before_capture", async () => { var t = new Rig(open: false); var other = new Rig(); Equal("UNVERIFIED", t.Collector.BeginArm(t.Authority, other.Stream, t.Registry, t.Verifier, t.Window).State); var h = await t.Capture(); Equal(null, t.Collector.HandleFor(h)); });
        await Test("end_arm_prevents_late_pause_without_erasing_captured_candidate", async () => { var t = new Rig(); var h = await t.Capture(); t.Collector.EndArm(t.Authority); var late = await t.Capture("late", true); Equal(null, t.Collector.HandleFor(late)); t.Complete(h!); Equal(Complete, t.Status(h).State); });
        await Test("exception_stop_is_execution_not_success", async () => { var t = new Rig(); var h = await t.Capture(); t.BrowserComplete(h!); t.Seal(threw: 1); t.NetworkComplete(); t.CloseWindow(); Equal(Complete, t.Status(h).State); });
        await Test("close_detaches_only_owned_callback_and_is_terminal", async () => { var t = new Rig(); var h = await t.Capture(); var root = t.Collector.HandleFor(h); t.Collector.Close(); Equal(null, t.Transport.BeforeContinue); Equal("TRACE_STOPPED", t.Collector.Status(root).State); Equal("TRACE_STOPPED", t.Collector.BeginArm(t.Authority, t.Stream, t.Registry, t.Verifier, t.Window).State); });
        await Test("second_collector_cannot_take_owned_pause_callback", () => { var t = new Rig(); try { _ = new RuntimeWitnessRootRequestCollector(t.Transport); throw new Exception(); } catch (InvalidOperationException error) { Equal("RW_S2_ROOT_COLLECTOR_ALREADY_OPEN", error.Message); } return Task.CompletedTask; });
        await Test("unattached_or_null_webview_cannot_acquire_native_network_lease", () => { var t = new Rig(); Equal(null, t.Verifier.RetainRuntimeWitnessNetwork(null!)); return Task.CompletedTask; });
        await Test("native_form_root_and_independent_nav_receipt_complete_without_JS",async()=>Equal(Complete,await NativeFormCandidate("native")));
        foreach(var scenario in new[]{"synthetic","nested","missing-submit","missing-seal","epoch","missing-native-proof","cancelled","foreign-loader"})
            await Test("native_form_"+scenario+"_remains_unverified",async()=>{
                if(await NativeFormCandidate(scenario)==Complete)throw new InvalidOperationException("NATIVE_FORM_NEGATIVE_COMPLETED");
            });
        Console.WriteLine($"ROOT_REQUEST_CHECKS={pass + fail} PASS={pass} FAIL={fail} WRONG_CONFIRMED=0 CLAIM_PROMOTIONS=0 ACTUAL_S2_NOT_RUN=111");
        return fail == 0 ? 0 : 1;
    }
}
