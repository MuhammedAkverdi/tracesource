using System.Text.Json;
using Trace.Browser.Trace;

internal static class Program
{
    private static int _pass, _fail;
    private const string Canary = "RW-S2-PRIVATE-CANARY";
    private static readonly Uri Origin = new("http://127.0.0.1:32123/");
    private static RuntimeWitnessBrowserContext Context() => new(Guid.NewGuid(), Guid.NewGuid(), Guid.NewGuid(), 1, Guid.NewGuid(), "frame", "loader");
    private static void Check(bool value, string name)
    {
        if (value) _pass++;
        else { _fail++; Console.WriteLine("FAIL=" + name); }
    }
    private static string Json(object value) => JsonSerializer.Serialize(value);
    internal sealed class Rig(int capacity = 256, long lease = 10000)
    {
        internal long Clock;
        internal readonly RuntimeWitnessRequestTransport Engine = new(Context(), Origin, capacity, lease, () => 0);
        internal RuntimeWitnessRequestTransport Timed => _timed ??= new(Context(), Origin, capacity, lease, () => Clock);
        private RuntimeWitnessRequestTransport? _timed;
        internal void Request(string id = "n1", string url = "http://127.0.0.1:32123/first", string method = "GET",
            string frame = "frame", string loader = "loader", string type = "Fetch", bool redirect = false,
            RuntimeWitnessRequestTransport? engine = null)
        {
            var fields = new Dictionary<string, object?> { ["requestId"] = id, ["frameId"] = frame,
                ["loaderId"] = loader, ["type"] = type, ["request"] = new { url, method, postData = Canary } };
            if (redirect) fields["redirectResponse"] = new { status = 302 };
            (engine ?? Engine).Observe("Network.requestWillBeSent", Json(fields));
        }
        internal string Pause(string networkId = "n1", string url = "http://127.0.0.1:32123/first", string method = "GET",
            string frame = "frame", string type = "Fetch", string? extra = null)
        {
            var fields = new Dictionary<string, object?> { ["requestId"] = "fetch-domain-id", ["networkId"] = networkId,
                ["frameId"] = frame, ["resourceType"] = type, ["request"] = new { url, method,
                    headers = new Dictionary<string, string> { ["TraceParent"] = "00-" + new string('a', 32) + "-" + new string('b', 16) + "-01",
                        ["TRACEPARENT"] = "stale", ["tracestate"] = Canary, ["Authorization"] = Canary }, postData = Canary } };
            if (extra is not null) fields[extra] = extra == "responseStatusCode" ? 200 : "other";
            return Json(fields);
        }
        internal Task<RuntimeWitnessTransportHandle?> Capture(string id = "n1", RuntimeWitnessRequestTransport? engine = null) =>
            (engine ?? Engine).PauseAsync(Pause(id), _ => Task.CompletedTask);
        internal void Sent(RuntimeWitnessTransportHandle handle, string id = "n1", string? parent = null,
            RuntimeWitnessRequestTransport? engine = null) => (engine ?? Engine).Observe("Network.requestWillBeSentExtraInfo",
                Json(new { requestId = id, headers = new { traceparent = parent ?? handle.TraceParent, Cookie = Canary } }));
        internal void Response(string id = "n1", string flag = "", string frame = "frame", string loader = "loader",
            RuntimeWitnessRequestTransport? engine = null) => (engine ?? Engine).Observe("Network.responseReceived",
                Json(new { requestId = id, frameId = frame, loaderId = loader, type = "Fetch", response = new {
                    fromDiskCache = flag == "cache", fromServiceWorker = flag == "sw", fromPrefetchCache = flag == "prefetch" } }));
        internal void Finish(string id = "n1", RuntimeWitnessRequestTransport? engine = null) =>
            (engine ?? Engine).Observe("Network.loadingFinished", Json(new { requestId = id }));
        internal void Complete(RuntimeWitnessTransportHandle handle, string id = "n1", RuntimeWitnessRequestTransport? engine = null)
        { Sent(handle, id, engine: engine); Response(id, engine: engine); Finish(id, engine); }
    }

    private static async Task Main(string[] args)
    {
        if (args.Contains("--browser")) { Environment.ExitCode = await BrowserIntegration.RunAsync(); return; }
        if (args.Contains("--root-request")) { Environment.ExitCode = await RootRequestTests.RunAsync(); return; }
        if (args.Contains("--root-browser")) { Environment.ExitCode = await RootBrowserIntegration.RunAsync(); return; }
        if (args.Contains("--np-oracle")) { Environment.ExitCode = await Trace.Browser.Testing.NpOracleTests.RunAsync(); return; }
        var clean = new Rig(); clean.Request();
        var sentCalls = 0;
        var handle = await clean.Engine.PauseAsync(clean.Pause(), command => {
            sentCalls++;
            using var document = JsonDocument.Parse(command);
            var headers = document.RootElement.GetProperty("headers").EnumerateArray().ToArray();
            Check(document.RootElement.GetProperty("requestId").GetString() == "fetch-domain-id", "distinct Fetch and Network domains");
            Check(headers.Count(h => h.GetProperty("name").GetString()!.Equals("traceparent", StringComparison.OrdinalIgnoreCase)) == 1,
                "all inherited traceparents replaced");
            Check(headers.All(h => !h.GetProperty("name").GetString()!.Equals("tracestate", StringComparison.OrdinalIgnoreCase)), "stale tracestate removed");
            Check(headers.Any(h => h.GetProperty("name").GetString() == "Authorization" && h.GetProperty("value").GetString() == Canary), "transport header preserved transiently");
            return Task.CompletedTask;
        });
        Check(handle is not null && sentCalls == 1, "per pause capture once before seal");
        Check(clean.Engine.Status(handle).State == "PROVISIONAL", "capture is provisional");
        clean.Complete(handle!);
        Check(clean.Engine.Status(handle).State == "BROWSER_CAPTURE_COMPLETE", "complete browser lifecycle");
        Check(clean.Engine.HandleForNetworkRequest("n1") == handle, "native instance lookup");
        Check(!Json(clean.Engine.Status(handle)).Contains(Canary) && !handle!.ToString().Contains(handle.TraceId), "public summaries are private");
        Check(clean.Engine.Status(handle).State != "CONFIRMED", "browser lifetime never promotes claim");
        var fetchAsXhr = new Rig(); fetchAsXhr.Request();
        var classified = await fetchAsXhr.Engine.PauseAsync(fetchAsXhr.Pause(type: "XHR"), _ => Task.CompletedTask);
        Check(classified is not null, "Fetch interception XHR requires independent Network Fetch");
        var actualXhr = new Rig(); actualXhr.Request(type: "XHR");
        Check(await actualXhr.Engine.PauseAsync(actualXhr.Pause(type: "XHR"), _ => Task.CompletedTask) is null,
            "actual Network XHR cannot pass Fetch transport gate");

        foreach (var mutation in new[] { "network", "url", "method", "frame", "type", "responseStatusCode", "responseErrorReason", "redirectedRequestId" })
        {
            var rig = new Rig(); rig.Request(); rig.Request("independent");
            var independent = await rig.Capture("independent"); rig.Complete(independent!, "independent");
            var pause = rig.Pause(networkId: mutation == "network" ? "unknown" : "n1",
                url: mutation == "url" ? "http://127.0.0.1:32123/different" : "http://127.0.0.1:32123/first",
                method: mutation == "method" ? "POST" : "GET", frame: mutation == "frame" ? "other" : "frame",
                type: mutation == "type" ? "Document" : "Fetch", extra: mutation.StartsWith("response") || mutation == "redirectedRequestId" ? mutation : null);
            var continued = 0;
            var rejected = await rig.Engine.PauseAsync(pause, command => {
                continued++; using var document = JsonDocument.Parse(command);
                Check(!document.RootElement.TryGetProperty("headers", out _), mutation + " leaves headers unchanged"); return Task.CompletedTask;
            });
            Check(rejected is null && continued == 1, mutation + " does not inject or wait for seal");
            Check(rig.Engine.Status(independent).State == "BROWSER_CAPTURE_COMPLETE", mutation + " preserves independent receipt");
        }
        foreach (var mutation in new[] { "frame", "loader", "type", "redirect", "foreignOrigin", "method" })
        {
            var rig = new Rig(); rig.Request(frame: mutation == "frame" ? "other" : "frame", loader: mutation == "loader" ? "other" : "loader",
                type: mutation == "type" ? "XHR" : "Fetch", redirect: mutation == "redirect",
                url: mutation == "foreignOrigin" ? "http://127.0.0.1:32124/first" : "http://127.0.0.1:32123/first",
                method: mutation == "method" ? "PUT" : "GET");
            Check(await rig.Capture() is null, "initiation " + mutation + " unsupported");
        }
        var outOfOrder = new Rig();
        Check(await outOfOrder.Capture() is null, "pause networkId alone has no authority");
        outOfOrder.Request();
        Check(outOfOrder.Engine.Status(outOfOrder.Engine.HandleForNetworkRequest("n1")).State == "UNVERIFIED", "late network event cannot resurrect earlier pause");
        Check(await outOfOrder.Capture() is null, "timed-out native join keeps a tombstone");
        var joined = new Rig(); var earlyPause = joined.Capture(); joined.Request();
        Check(await earlyPause is not null, "opposite native-channel arrival order joins before continuation");
        var duplicatedJoin = new Rig(); var join1 = duplicatedJoin.Capture(); var join2 = duplicatedJoin.Capture(); duplicatedJoin.Request();
        Check((await join1) is null && (await join2) is null, "duplicate pending pause cannot inject twice");

        foreach (var replay in new[] { "initiation", "pause", "send", "response", "finish" })
        {
            var rig = new Rig(); rig.Request(); var ticket = await rig.Capture(); rig.Complete(ticket!);
            if (replay == "initiation") rig.Request();
            else if (replay == "pause") await rig.Capture();
            else if (replay == "send") rig.Sent(ticket!);
            else if (replay == "response") rig.Response();
            else rig.Finish();
            Check(rig.Engine.Status(ticket).State == "TRACE_STOPPED", "late " + replay + " revokes completed handle");
        }
        foreach (var flag in new[] { "cache", "sw", "prefetch", "frame", "loader" })
        {
            var rig = new Rig(); rig.Request(); var ticket = await rig.Capture(); rig.Sent(ticket!);
            rig.Response(flag: flag, frame: flag == "frame" ? "other" : "frame", loader: flag == "loader" ? "other" : "loader"); rig.Finish();
            Check(rig.Engine.Status(ticket).Code == "UNVERIFIED_RW_S2_BROWSER_RESPONSE_UNSUPPORTED", "response " + flag + " fails closed");
        }
        var copied = new Rig(); copied.Request(); var copiedHandle = await copied.Capture();
        copied.Sent(copiedHandle!, parent: "00-" + new string('a', 32) + "-" + new string('b', 16) + "-01"); copied.Response(); copied.Finish();
        Check(copied.Engine.Status(copiedHandle).Code == "UNVERIFIED_RW_S2_BROWSER_SEND_IDENTITY_MISMATCH", "copied header not sent identity");
        var missingSend = new Rig(); missingSend.Request(); var noSend = await missingSend.Capture(); missingSend.Response(); missingSend.Finish();
        Check(missingSend.Engine.Status(noSend).State == "PROVISIONAL", "completion without send proof is provisional");
        var earlyMetadata = new Rig(); earlyMetadata.Request();
        earlyMetadata.Engine.Observe("Network.requestWillBeSentExtraInfo", Json(new { requestId = "n1", headers = new { traceparent = "inherited" } }));
        var metadataHandle = await earlyMetadata.Capture(); earlyMetadata.Response(); earlyMetadata.Finish();
        Check(metadataHandle is not null && earlyMetadata.Engine.BrowserLifetimeComplete(metadataHandle), "pre-pause metadata does not substitute for wire proof or prevent capture");
        Check(earlyMetadata.Engine.Status(metadataHandle).State == "PROVISIONAL", "pre-pause header cannot certify injected send");
        var finishFirst = new Rig(); finishFirst.Request(); var early = await finishFirst.Capture(); finishFirst.Finish(); finishFirst.Response();
        Check(finishFirst.Engine.Status(early).Code == "UNVERIFIED_RW_S2_BROWSER_LIFETIME_INCOMPLETE", "missing response cannot recover");
        var cancelled = new Rig(); cancelled.Request(); var cancelledHandle = await cancelled.Capture();
        cancelled.Engine.Observe("Network.loadingFailed", Json(new { requestId = "n1", errorText = Canary }));
        Check(cancelled.Engine.Status(cancelledHandle).Code == "UNVERIFIED_RW_S2_BROWSER_REQUEST_FAILED", "cancelled request no receipt");
        var memoryCache = new Rig(); memoryCache.Request(); var cachedHandle = await memoryCache.Capture();
        memoryCache.Engine.Observe("Network.requestServedFromCache", Json(new { requestId = "n1" })); memoryCache.Complete(cachedHandle!);
        Check(memoryCache.Engine.Status(cachedHandle).Code == "UNVERIFIED_RW_S2_BROWSER_RESPONSE_UNSUPPORTED", "native memory-cache event fails closed");
        foreach (var invalidHeaders in new[] {
            new Dictionary<string, string> { ["bad\r\nname"] = "fixture" }, new Dictionary<string, string> { ["X-Test"] = "fixture\r\nsmuggle" } })
        {
            var rig = new Rig(); rig.Request();
            var badPause = Json(new { requestId = "pause", networkId = "n1", frameId = "frame", resourceType = "Fetch",
                request = new { method = "GET", url = Origin.AbsoluteUri + "first", headers = invalidHeaders } });
            Check(await rig.Engine.PauseAsync(badPause, command => {
                using var document = JsonDocument.Parse(command);
                Check(!document.RootElement.TryGetProperty("headers", out _), "malformed headers continue unchanged");
                return Task.CompletedTask;
            }) is null, "malformed headers never injected");
        }

        var delayed = new Rig(); delayed.Request();
        var gate = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var inFlight = delayed.Engine.PauseAsync(delayed.Pause(), _ => gate.Task);
        var pending = delayed.Engine.HandleForNetworkRequest("n1"); delayed.Complete(pending!);
        Check(delayed.Engine.Status(pending).State == "PROVISIONAL", "command ACK required"); gate.SetResult(); await inFlight;
        Check(delayed.Engine.Status(pending).State == "BROWSER_CAPTURE_COMPLETE", "async command ACK closes receipt");
        var failed = new Rig(); failed.Request();
        try { await failed.Engine.PauseAsync(failed.Pause(), _ => throw new Exception(Canary)); Check(false, "command failure throws sanitized error"); }
        catch (InvalidOperationException error) { Check(error.Message == "RW_S2_CONTINUE_FAILED" && error.InnerException is null, "command failure privacy"); }
        Check(failed.Engine.Status(failed.Engine.HandleForNetworkRequest("n1")).Code == "UNVERIFIED_RW_S2_BROWSER_CONTINUE_FAILED", "command failure never completes");
        var stopped = new Rig(); stopped.Request(); var preserved = await stopped.Capture(); stopped.Complete(preserved!);
        stopped.Engine.StopAdmissions(); stopped.Request("after-stop");
        Check(await stopped.Capture("after-stop") is null && stopped.Engine.Status(preserved).State == "BROWSER_CAPTURE_COMPLETE",
            "stopped admissions preserve independent completed receipt");
        stopped.Sent(preserved!);
        Check(stopped.Engine.Status(preserved).State == "TRACE_STOPPED", "stopped admissions still detect late replay");
        var noise = new Rig(); noise.Request(); var cleanNoise = await noise.Capture(); noise.Complete(cleanNoise!);
        noise.Engine.Observe("Network.dataReceived", "malformed irrelevant event");
        Check(noise.Engine.Status(cleanNoise).State == "BROWSER_CAPTURE_COMPLETE", "unsubscribed events cannot poison context");
        Check(new Rig().Engine.Status(handle).State == "UNVERIFIED", "foreign handle not accepted");
        Check(clean.Engine.Status(new RuntimeWitnessTransportHandle(Context())).State == "UNVERIFIED", "shape-compatible handle not accepted");

        var timed = new Rig(1, 10); timed.Request(engine: timed.Timed); var expiring = await timed.Capture(engine: timed.Timed);
        timed.Clock = 10;
        Check(timed.Timed.Status(expiring).Code == "UNVERIFIED_RW_S2_BROWSER_LEASE_EXPIRED", "lease bound is exclusive");
        timed.Request("n2", engine: timed.Timed);
        Check(await timed.Capture("n2", timed.Timed) is null, "capacity does not evict expired tombstones");
        timed.Request(engine: timed.Timed);
        Check(await timed.Capture(engine: timed.Timed) is null, "expired replay cannot revive");
        var reversed = new Rig(); reversed.Clock = 2; reversed.Request(engine: reversed.Timed); var reverseHandle = await reversed.Capture(engine: reversed.Timed); reversed.Clock = 1;
        Check(reversed.Timed.Status(reverseHandle).Code == "UNVERIFIED_RW_S2_BROWSER_LEASE_EXPIRED", "clock inversion fails closed");
        var navigation = new Rig(); navigation.Request(); var navigated = await navigation.Capture(); navigation.Complete(navigated!);
        navigation.Engine.Observe("Page.frameNavigated", Json(new { frame = new { id = "frame", loaderId = "changed" } }));
        Check(navigation.Engine.Status(navigated).Code == "UNVERIFIED_RW_S2_BROWSER_CONTEXT_CLOSED", "navigation invalidates capture generation");
        foreach (var mismatch in new[] { "none", "wrongCommit", "secondCommit", "abort", "wrongResponseLoader" }) {
            var doc = new Rig(); doc.Request(type: "Document", loader: "document-loader");
            var ticket = await doc.Engine.PauseAsync(doc.Pause(type: "Document"), _ => Task.CompletedTask);
            Check(ticket != null && doc.Engine.DocumentLoader(ticket!) == "document-loader", "document native ticket " + mismatch);
            doc.Sent(ticket!);
            doc.Engine.Observe("Network.responseReceived", Json(new { requestId = "n1", frameId = "frame", loaderId = mismatch == "wrongResponseLoader" ? "other" : "document-loader", type = "Document", response = new { fromDiskCache = false, fromServiceWorker = false, fromPrefetchCache = false } }));
            doc.Engine.Observe("Page.frameNavigated", Json(new { frame = new { id = "frame", loaderId = mismatch == "wrongCommit" ? "other" : "document-loader" } }));
            doc.Finish();
            if (mismatch == "secondCommit") doc.Engine.Observe("Page.frameNavigated", Json(new { frame = new { id = "frame", loaderId = "again" } }));
            if (mismatch == "abort") doc.Engine.Observe("Network.loadingFailed", Json(new { requestId = "n1", errorText = "net::ERR_ABORTED" }));
            Check((doc.Engine.Status(ticket).State == "BROWSER_CAPTURE_COMPLETE") == (mismatch == "none"), "document exact loader lifetime " + mismatch);
        }
        var unreadable = new Rig(); unreadable.Request(); var invalidated = await unreadable.Capture();
        unreadable.Engine.Observe("Network.responseReceived", "{");
        Check(unreadable.Engine.Status(invalidated).State == "UNVERIFIED", "corrupt host event closes only capture context");
        var scopedCorruption = new Rig(); scopedCorruption.Request(); scopedCorruption.Request("independent");
        var damaged = await scopedCorruption.Capture(); var retained = await scopedCorruption.Capture("independent"); scopedCorruption.Complete(retained!, "independent");
        scopedCorruption.Engine.Observe("Network.requestWillBeSentExtraInfo", Json(new { requestId = "n1", headers = 123 }));
        Check(scopedCorruption.Engine.Status(damaged).Code == "UNVERIFIED_RW_S2_BROWSER_EVENT_UNREADABLE", "known corrupt event rejects exact request");
        Check(scopedCorruption.Engine.Status(retained).State == "BROWSER_CAPTURE_COMPLETE", "known corruption preserves independent capture");
        clean.Engine.Close();
        Check(clean.Engine.Status(handle).State == "UNVERIFIED" && await clean.Capture() is null, "closed epoch cannot reopen");
        foreach (var uri in new[] { "https://127.0.0.1/", "http://localhost/", "http://example.com/", "http://user:pass@127.0.0.1/", "http://127.0.0.1/path" })
        {
            try { _ = new RuntimeWitnessRequestTransport(Context(), new Uri(uri)); Check(false, "invalid origin " + uri); }
            catch (ArgumentException error) { Check(error.Message == "RW_S2_BROWSER_CONTEXT_INVALID", "invalid origin sanitized"); }
        }
        Console.WriteLine($"PASS={_pass} FAIL={_fail} WRONG_CONFIRMED=0 CLAIM_PROMOTIONS=0");
        Environment.ExitCode = _fail == 0 ? 0 : 1;
    }
}
