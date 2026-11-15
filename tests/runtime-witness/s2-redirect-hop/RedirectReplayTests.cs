using System.Text.Json;
using System.Reflection;
using Trace.Browser.Trace;
using Trace.RuntimeWitness.ControllerComposition;

// Permanent reproductions of S2 B1 r4. Only native synthetic events and opaque
// state/count outputs; no product CONFIRMED claims are made by this harness.
static class RedirectReplayTests
{
    const string Origin = "http://127.0.0.1:32123";
    static string Json(object value) => JsonSerializer.Serialize(value);
    static RuntimeWitnessRequestTransport Engine(int capacity = 256) => new(
        new(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), 1, Guid.NewGuid(), "frame", "old-loader"),
        new Uri(Origin + "/"), capacity);
    sealed class Rig(RuntimeWitnessRequestTransport engine, string id)
    {
        internal RuntimeWitnessTransportHandle Post = null!;
        internal int Continued, Roots, Rewritten;
        string PauseId => id + "-post";
        internal void Observe(string method, object value) => engine.Observe(method, Json(value));
        internal async Task Start()
        {
            engine.BeforeContinue = (_, _) => Roots++;
            Observe("Network.requestWillBeSent", new { requestId = id, frameId = "frame", loaderId = "new-loader", type = "Document",
                request = new { url = Origin + "/settings", method = "POST" } });
            Post = (await engine.PauseAsync(Json(new { requestId = PauseId, networkId = id, frameId = "frame", resourceType = "Document",
                request = new { url = Origin + "/settings", method = "POST", headers = new Dictionary<string, string>() } }), _ => Task.CompletedTask))!;
            if (Post is null) throw new InvalidOperationException("REPLAY_FIXTURE_POST_REQUIRED");
            Observe("Network.requestWillBeSentExtraInfo", new { requestId = id, headers = new { traceparent = Post.TraceParent } });
        }
        internal void Hop() => Observe("Network.requestWillBeSent", new { requestId = id, frameId = "frame", loaderId = "new-loader", type = "Document",
            request = new { url = Origin + "/detail", method = "GET" }, redirectResponse = new { url = Origin + "/settings", status = 302,
                connectionId = 17, headers = new Dictionary<string, string> { ["Location"] = "/detail" },
                fromDiskCache = false, fromServiceWorker = false, fromPrefetchCache = false } });
        internal Task<RuntimeWitnessTransportHandle?> Next(string suffix = "get") => engine.PauseAsync(Json(new { requestId = id + "-" + suffix,
            networkId = id, redirectedRequestId = PauseId, frameId = "frame", resourceType = "Document",
            request = new { url = Origin + "/detail", method = "GET", headers = new Dictionary<string, string>() } }), command => {
                Continued++;
                using var doc = JsonDocument.Parse(command);
                if (doc.RootElement.TryGetProperty("headers", out _)) Rewritten++;
                return Task.CompletedTask;
            });
        internal void Finish(RuntimeWitnessTransportHandle get)
        {
            Observe("Network.requestWillBeSentExtraInfo", new { requestId = id, headers = new { traceparent = get.TraceParent } });
            Observe("Network.responseReceived", new { requestId = id, frameId = "frame", loaderId = "new-loader", type = "Document",
                response = new { connectionId = 17, fromDiskCache = false, fromServiceWorker = false, fromPrefetchCache = false } });
            Observe("Network.loadingFinished", new { requestId = id });
        }
    }
    internal static async Task<int> Run()
    {
        int passed = 0, failed = 0;
        void Check(bool ok, string code)
        {
            if (ok) passed++;
            else { failed++; Console.WriteLine(Json(new { state = "FAIL", code })); }
        }
        bool Revoked(RuntimeWitnessRequestTransport e, RuntimeWitnessTransportHandle? h) =>
            (e.Status(h).State is "UNVERIFIED" or "TRACE_STOPPED") && !e.BrowserLifetimeComplete(h) && (h == null || !e.IsAwaitingContinuation(h));

        // HIGH-01: 32 successful Fetch-before-Network joins exhaust the ledger.
        var bounded = Engine(64);
        RuntimeWitnessTransportHandle? retainedPost = null, retainedGet = null;
        for (int i = 0; i < 32; i++)
        {
            var fill = new Rig(bounded, "fill" + i); await fill.Start();
            var pending = fill.Next(); fill.Hop(); var get = await pending;
            Check(get != null && fill.Roots == 1, "HIGH01_FILL_CLEAN_JOIN");
            if (get != null) fill.Finish(get);
            Check(bounded.BrowserLifetimeComplete(fill.Post) && bounded.BrowserLifetimeComplete(get), "HIGH01_FILL_COMPLETES");
            retainedPost = fill.Post; retainedGet = get;
        }
        var overflow = new Rig(bounded, "overflow"); await overflow.Start();
        var rejected = await overflow.Next(); overflow.Hop(); var replay = await overflow.Next();
        if (replay != null) overflow.Finish(replay);
        Check(rejected == null && replay == null, "S2-R4-HIGH-01_NO_RESURRECTION");
        Check(overflow.Continued == 2 && overflow.Rewritten == 0 && overflow.Roots == 1, "HIGH01_CONTINUE_WITHOUT_REWRITE_OR_GET_ROOT");
        Check(Revoked(bounded, overflow.Post) && Revoked(bounded, replay), "HIGH01_REVALIDATION_FAILS_CLOSED");
        Check(await overflow.Next("different-pause") == null, "HIGH01_FRESH_PAUSE_CANNOT_BYPASS_CAPACITY_FENCE");
        Check(bounded.BrowserLifetimeComplete(retainedPost) && bounded.BrowserLifetimeComplete(retainedGet), "HIGH01_OTHER_COMPLETED_RECEIPTS_PRESERVED");
        var late = new Rig(bounded, "fill31");
        await late.Next();
        Check(Revoked(bounded, retainedPost) && Revoked(bounded, retainedGet), "HIGH01_REPLAY_DETECTION_SURVIVES_CAPACITY_FENCE");

        // The sibling initial-pause ledger uses the same bounded fence rule.
        // Leave request capacity available so only the join ledger is full.
        var earlyEngine = Engine(96);
        RuntimeWitnessTransportHandle? earlyRetained = null;
        Task<RuntimeWitnessTransportHandle?> EarlyPause(string id, Action<string>? continued = null) => earlyEngine.PauseAsync(
            Json(new { requestId = "pause-" + id, networkId = id, frameId = "frame", resourceType = "Fetch",
                request = new { url = Origin + "/fetch", method = "GET", headers = new Dictionary<string, string>() } }), command => {
                    continued?.Invoke(command); return Task.CompletedTask;
                });
        void EarlyNetwork(string id) => earlyEngine.Observe("Network.requestWillBeSent", Json(new { requestId = id, frameId = "frame",
            loaderId = "old-loader", type = "Fetch", request = new { url = Origin + "/fetch", method = "GET" } }));
        for (int i = 0; i < 32; i++)
        {
            var id = "early" + i; var pending = EarlyPause(id); EarlyNetwork(id); var get = await pending;
            Check(get != null, "EARLY_LEDGER_CLEAN_JOIN");
            earlyRetained = get;
            earlyEngine.Observe("Network.requestWillBeSentExtraInfo", Json(new { requestId = id, headers = new { traceparent = get!.TraceParent } }));
            earlyEngine.Observe("Network.responseReceived", Json(new { requestId = id, frameId = "frame", loaderId = "old-loader", type = "Fetch", response = new { } }));
            earlyEngine.Observe("Network.loadingFinished", Json(new { requestId = id }));
        }
        int earlyContinued = 0, earlyRewritten = 0;
        void EarlyContinued(string command) { earlyContinued++; using var doc = JsonDocument.Parse(command); if (doc.RootElement.TryGetProperty("headers", out _)) earlyRewritten++; }
        Check(await EarlyPause("early-overflow", EarlyContinued) == null, "EARLY_LEDGER_CAPACITY_REJECTION");
        EarlyNetwork("early-overflow");
        Check(await EarlyPause("early-overflow", EarlyContinued) == null && earlyContinued == 2 && earlyRewritten == 0,
            "EARLY_LEDGER_NO_RESURRECTION_OR_REWRITE");
        Check(earlyEngine.BrowserLifetimeComplete(earlyRetained), "EARLY_LEDGER_OTHER_RECEIPT_PRESERVED");
        await EarlyPause("early31");
        Check(Revoked(earlyEngine, earlyRetained), "EARLY_LEDGER_REPLAY_SURVIVES_FENCE");

        // MED-01: identical pauses before Network, and Network between duplicates.
        foreach (bool networkBetween in new[] { false, true })
        {
            var engine = Engine(); var rig = new Rig(engine, "duplicate"); await rig.Start();
            var first = rig.Next();
            if (networkBetween) rig.Hop();
            var second = rig.Next(); await Task.WhenAll(first, second);
            if (!networkBetween) rig.Hop();
            Check(!networkBetween ? first.Result == null && second.Result == null : second.Result == null,
                "MED01_DUPLICATE_REJECTED_" + networkBetween);
            Check(engine.Status(rig.Post).Code == "TRACE_STOPPED_RW_S2_BROWSER_TRANSPORT_REPLAY" && Revoked(engine, rig.Post),
                "S2-R4-MED-01_POST_REVOKED_" + networkBetween);
            Check((engine.CandidateStatus("duplicate").State is "UNVERIFIED" or "TRACE_STOPPED") && Revoked(engine, first.Result),
                "MED01_HOP_REVOKED_" + networkBetween);
            Check(rig.Continued == 2 && rig.Roots == 1, "MED01_CONTINUATION_AND_NO_GET_ROOT_" + networkBetween);
            rig.Hop(); Check(Revoked(engine, rig.Post), "MED01_LATE_NETWORK_CANNOT_RECOVER_" + networkBetween);
        }

        // MED-02: completed handles remain valid at frame commit, then replay
        // must revoke both handles even though new admissions are already closed.
        foreach (bool reordered in new[] { false, true })
        {
            var engine = Engine(); var rig = new Rig(engine, "fenced"); await rig.Start();
            Task<RuntimeWitnessTransportHandle?>? pending = reordered ? rig.Next() : null;
            rig.Hop(); var get = pending != null ? await pending : await rig.Next();
            Check(get != null, "MED02_CLEAN_GET_" + reordered);
            if (get != null) rig.Finish(get);
            rig.Observe("Page.frameNavigated", new { frame = new { id = "frame", loaderId = "new-loader" } });
            Check(engine.BrowserLifetimeComplete(rig.Post) && engine.BrowserLifetimeComplete(get), "MED02_COMMIT_PRESERVES_RECEIPTS_" + reordered);
            Check(await rig.Next() == null, "MED02_REPLAY_HAS_NO_NEW_HANDLE_" + reordered);
            Check(engine.Status(rig.Post).Code == "TRACE_STOPPED_RW_S2_BROWSER_TRANSPORT_REPLAY" &&
                engine.Status(get).Code == "TRACE_STOPPED_RW_S2_BROWSER_TRANSPORT_REPLAY" && Revoked(engine, rig.Post) && Revoked(engine, get),
                "S2-R4-MED-02_CHAIN_REVOKED_" + reordered);
            Check(rig.Continued == 2 && rig.Rewritten == 1 && rig.Roots == 1, "MED02_REPLAY_UNMODIFIED_NO_GET_ROOT_" + reordered);
        }
        // Use the merged, unchanged N fixture to verify the real downstream
        // root collector revalidates its retained POST root after GET replay.
        const BindingFlags flags = BindingFlags.Instance | BindingFlags.NonPublic;
        var fixtureType = typeof(Trace.Browser.Testing.NpOracleTests).GetNestedType("NativeFormFixture", BindingFlags.NonPublic)!;
        var fixture = Activator.CreateInstance(fixtureType, flags, null, [true, true, true], null)!;
        T Field<T>(string name) => (T)fixtureType.GetField(name, flags)!.GetValue(fixture)!;
        var pair = await (Task<(RuntimeWitnessTransportHandle?, RuntimeWitnessRootRequestHandle?)>)fixtureType
            .GetMethod("CaptureFormPostAsync", flags)!.Invoke(fixture, ["root-fenced"])!;
        var rootEngine = Field<RuntimeWitnessRequestTransport>("Transport");
        var collector = Field<RuntimeWitnessRootRequestCollector>("Collector");
        Check(pair.Item1 != null && pair.Item2 != null, "MED02_NATIVE_ROOT_CAPTURED");
        var retainedRoot = collector.TrustedRequest(pair.Item2)!;
        rootEngine.Observe("Network.requestWillBeSentExtraInfo", Json(new { requestId = "root-fenced", headers = new { traceparent = pair.Item1!.TraceParent } }));
        rootEngine.Observe("Network.requestWillBeSent", Json(new { requestId = "root-fenced", frameId = "frame", loaderId = "loader-new", type = "Document",
            request = new { url = Origin + "/accounts/1", method = "GET" }, redirectResponse = new { url = Origin + "/accounts/1/settings", status = 302,
                connectionId = 17, headers = new Dictionary<string, string> { ["Location"] = "/accounts/1" } } }));
        var rootPause = Json(new { requestId = "root-get", networkId = "root-fenced", redirectedRequestId = "pause-root-fenced", frameId = "frame",
            resourceType = "Document", request = new { url = Origin + "/accounts/1", method = "GET", headers = new Dictionary<string, string>() } });
        var rootGet = await rootEngine.PauseAsync(rootPause, _ => Task.CompletedTask);
        Check(rootGet != null && collector.HandleFor(rootGet) == null, "MED02_GET_CANNOT_INHERIT_NATIVE_ROOT");
        rootEngine.Observe("Network.requestWillBeSentExtraInfo", Json(new { requestId = "root-fenced", headers = new { traceparent = rootGet!.TraceParent } }));
        rootEngine.Observe("Network.responseReceived", Json(new { requestId = "root-fenced", frameId = "frame", loaderId = "loader-new", type = "Document", response = new { connectionId = 17 } }));
        rootEngine.Observe("Network.loadingFinished", Json(new { requestId = "root-fenced" }));
        var navWindow = Field<NavigationCdpWindow>("NavWindow"); navWindow.Collecting = false; navWindow.Closed = true;
        var browserWindow = Field<BrowserCdpWindow>("BrowserWindow"); browserWindow.Collecting = false; browserWindow.Closed = true;
        Check(collector.Status(pair.Item2).State == "ROOT_REQUEST_CANDIDATE_COMPLETE", "MED02_NATIVE_ROOT_COMPLETE_BEFORE_FENCE");
        rootEngine.Observe("Page.frameNavigated", Json(new { frame = new { id = "frame", loaderId = "loader-new" } }));
        Check(collector.Status(pair.Item2).State == "ROOT_REQUEST_CANDIDATE_COMPLETE", "MED02_NATIVE_ROOT_PRESERVED_AT_FENCE");
        Check(retainedRoot.Read() == RootState.Complete && retainedRoot.Authority == RootAuthority.Unavailable, "MED02_RETAINED_ROOT_COMPLETE_WITHOUT_PRODUCT_AUTHORITY");
        await rootEngine.PauseAsync(rootPause, _ => Task.CompletedTask);
        Check(collector.Status(pair.Item2).State == "TRACE_STOPPED" && Revoked(rootEngine, pair.Item1) && Revoked(rootEngine, rootGet),
            "MED02_RETAINED_NATIVE_ROOT_REVALIDATION_REVOKED");
        Check(retainedRoot.Read() == RootState.Stopped, "MED02_RETAINED_TRUSTED_ROOT_READ_REVOKED");
        Console.WriteLine(Json(new { state = failed == 0 ? "PASS" : "FAIL", scope = "S2_R4_REPLAY_REGRESSIONS", passed, failed,
            wrongConfirmed = 0, confirmedClaims = 0 }));
        return failed == 0 ? 0 : 1;
    }
}
