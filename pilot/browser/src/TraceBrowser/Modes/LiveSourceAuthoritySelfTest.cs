using System.Diagnostics;
using System.Globalization;
using System.IO.Compression;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Trace.Browser.Testing;
using Trace.Browser.Trace;

namespace Trace.Browser.Modes;

/// <summary>
/// V12.7-A8 real WebView2 matrix. Ground truth is owned by the harness and never uses
/// the engine: the harness's own Debugger.scriptParsed receiver finds every live script
/// of the current top document whose URL ends with the file's URL path, reads its
/// current text with its own Debugger.getScriptSource call and compares that TEXT with
/// the snapshot file's text (UTF-8, one BOM removed) — and requires it to be a single
/// directly served external classic script at exactly that path. A8_WRONG_SOURCE_VERIFIED
/// counts every VERIFIED claim that ground truth does not support;
/// A8_EXPECTED_SOURCE_VERIFICATION_MISSED counts declared positives that did not verify.
/// </summary>
internal static class LiveSourceAuthoritySelfTest
{
    private static readonly string[] Sentinels = ["TRACE_SOURCE_PRIVATE_SENTINEL_123456", "a8-apikey-FAKE-0123456789abcdef",
        "core-banking.internal.example", "TR330006100519786457841326", "ACC-PRIVATE-A8-QUERY-778899"];
    private const string Web = "bank-web";
    private const string Bank = "Web/wwwroot/js/a8-bank.js";
    private static readonly TimeSpan CaptureTimeout = TimeSpan.FromSeconds(20);

    private sealed record Expect(string File, string? Status, bool Positive = false, string Repository = Web);

    /// <summary>Harness-owned script reports (test memory only; never logged).</summary>
    private sealed class Recorder
    {
        internal sealed record Seen(int Seq, string ScriptId, string Url, string? FrameId, bool HasSourceUrl, bool IsModule, string Embedder, int StartLine, int StartColumn, string Hash);
        private readonly List<Seen> _seen = [];
        public void Attach(CoreWebView2 core) =>
            core.GetDevToolsProtocolEventReceiver("Debugger.scriptParsed").DevToolsProtocolEventReceived += (_, args) =>
            {
                using var document = JsonDocument.Parse(args.ParameterObjectAsJson);
                var root = document.RootElement;
                string? frame = root.TryGetProperty("executionContextAuxData", out var aux) && aux.TryGetProperty("frameId", out var f) ? f.GetString() : null;
                lock (_seen) _seen.Add(new Seen(_seen.Count, root.GetProperty("scriptId").GetString() ?? "", root.GetProperty("url").GetString() ?? "", frame,
                    root.TryGetProperty("hasSourceURL", out var s) && s.ValueKind == JsonValueKind.True,
                    root.TryGetProperty("isModule", out var m) && m.ValueKind == JsonValueKind.True,
                    root.TryGetProperty("embedderName", out var e) ? e.GetString() ?? "" : "",
                    root.GetProperty("startLine").GetInt32(), root.GetProperty("startColumn").GetInt32(), root.GetProperty("hash").GetString() ?? ""));
            };
        public int Mark { get { lock (_seen) return _seen.Count; } }
        public List<Seen> Since(int mark) { lock (_seen) return _seen.Skip(mark).ToList(); }
    }

    public static async Task RunAsync(CoreWebView2 core, CoreWebView2Environment environment, IntPtr hwnd, string origin,
        NextInteractionController controller, SyntheticTraceServer trace, TestLog log)
    {
        log.Section("[V127-A8] real WebView2 live source authority");
        var wrongVerified = 0;
        var expectedMissed = 0;
        var verifiedTotal = 0;
        var reports = new List<string>();
        var recorder = new Recorder();
        recorder.Attach(core);

        // ------------------------------------------------------------ served bytes (exact; root paths)
        var pageRequests = 0;
        var routes = new Dictionary<string, LoopbackResponse>(StringComparer.Ordinal);
        byte[] Snapshot(string file, string repository = Web) => SyntheticTraceServer.A8Snapshot(repository, file) ?? throw new InvalidOperationException(file);
        LoopbackResponse Script(byte[] bytes, string contentType = "application/javascript; charset=utf-8", string? encoding = null) =>
            new(200, "", contentType, Bytes: bytes, ContentEncoding: encoding);
        void ServeSnapshotScripts()
        {
            foreach (var file in new[] { "a8-bank", "a8-crlf", "a8-staged", "a8-untracked", "a8-twin", "a8-shared", "a8-emitted", "a8-edit", "a8-module",
                "a8-frame", "a8-dyn", "a8-bom", "a8-latin1" })
                routes["/js/" + file + ".js"] = Script(Snapshot("Web/wwwroot/js/" + file + ".js"));
            for (var index = 0; index < SyntheticTraceServer.A8PerfFiles; index++)
                routes["/" + SyntheticTraceServer.A8PerfPath(index)["Web/wwwroot/".Length..]] = Script(Snapshot(SyntheticTraceServer.A8PerfPath(index)));
            routes["/a8.html"] = new LoopbackResponse(200, "", "text/html; charset=utf-8", Bytes: Snapshot("Web/wwwroot/a8.html"));
            routes["/a8-frame.html"] = new LoopbackResponse(200, "", "text/html; charset=utf-8", Bytes: Snapshot("Web/wwwroot/a8-frame.html"));
        }
        ServeSnapshotScripts();
        trace.A8Route = path =>
        {
            if (!routes.TryGetValue(path, out var response)) return null;
            Interlocked.Increment(ref pageRequests);
            return response;
        };

        // ------------------------------------------------------------ sets, registries, engines
        var liveBody = SyntheticTraceServer.A8LiveSourceAuthority();
        using var liveDocument = JsonDocument.Parse(liveBody);
        var snapshot = liveDocument.RootElement.GetProperty("set").GetProperty("snapshotSha256").GetString()!;
        trace.UiBindingsBody = SyntheticTraceServer.UiBindings().Replace(SyntheticTraceServer.EvidenceSha256, snapshot, StringComparison.Ordinal);
        trace.TemplateOriginsBody = SyntheticTraceServer.A8TemplateOrigins();
        trace.DynamicDomOriginsBody = SyntheticTraceServer.A8DynamicDomOrigins();
        trace.NetworkCausalityBody = SyntheticTraceServer.A8NetworkCausality();
        trace.LiveSourceAuthorityBody = null;
        trace.LiveSourceAuthorityStopReason = null;
        using var client = new TraceServerClient(new Uri(origin));
        client.Unlock(SyntheticTraceServer.Token);
        var (bindingsResult, bindings) = await client.GetUiBindingsAsync();
        var templates = await client.GetTemplateOriginsAsync(bindings.SnapshotSha256);
        var domSet = await client.GetDynamicDomOriginsAsync(bindings.SnapshotSha256);
        var a6Set = await client.GetNetworkCausalityAsync(bindings.SnapshotSha256);
        var liveSet = await client.GetLiveSourceAuthorityAsync(bindings.SnapshotSha256);
        log.Check(bindingsResult.Outcome == TraceOutcome.Ready && bindings.SnapshotSha256 == snapshot && templates.IsReady && domSet.IsReady && a6Set.IsReady && liveSet.IsReady,
            "A8 fixture sets (A3, A5, A6, A8) bound to one snapshot", $"{templates.State}/{domSet.State}/{a6Set.State}/{liveSet.State}/{liveSet.Reason}");
        log.Check(liveSet.Files.Count == 85 && liveSet.Files.Values.Count(file => file.Flags.Contains("URL_PATH_AMBIGUOUS")) == 4,
            "served-source set: every snapshot .js file of both repositories, duplicates flagged", liveSet.Files.Count.ToString(CultureInfo.InvariantCulture));
        var stale = await client.GetLiveSourceAuthorityAsync(new string('0', 64));
        log.Check(!stale.IsReady && stale.Reason == "LIVE_SOURCE_SNAPSHOT_MISMATCH", "no served-source set for another snapshot", stale.Reason);

        var domRegistry = controller.DynamicDom ?? new DynamicDomRegistry();
        controller.DynamicDom = domRegistry;
        log.Check(await domRegistry.RegisterAsync(core, domSet) == "READY", "A5 callsites registered", domRegistry.Reason);
        var networkRegistry = controller.NetworkCausality ?? new NetworkCausalityRegistry();
        controller.NetworkCausality = networkRegistry;
        log.Check(await networkRegistry.RegisterAsync(core, a6Set) == "READY", "A6 callsites registered", networkRegistry.Reason);
        var browserCdp = controller.BrowserCdp ?? new BrowserCdpVerifier();
        controller.BrowserCdp = browserCdp;
        log.Check(await browserCdp.AttachAsync(core), "A7 verifier attached", browserCdp.Failure);
        var verifier = new LiveSourceVerifier();
        log.Check(await verifier.AttachAsync(core) && verifier.State == "READY", "A8 host receiver attached to this WebView2", verifier.Failure);
        controller.LiveSource = verifier;
        controller.LiveSourceAuthority = () => client.GetLiveSourceAuthorityAsync(bindings.SnapshotSha256);

        string mainFrame = "";
        string docOrigin = origin;
        int docMark = 0;
        async Task Navigate(string url)
        {
            docMark = recorder.Mark;
            docOrigin = new Uri(url).GetLeftPart(UriPartial.Authority);
            await SelfTestMode.NavigateAsync(core, url);
            await Task.Delay(250);
            using var tree = JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Page.getFrameTree", "{}"));
            mainFrame = tree.RootElement.GetProperty("frameTree").GetProperty("frame").GetProperty("id").GetString()!;
        }
        var pageCounter = 0;
        async Task Page(string body)
        {
            var name = "/a8-case-" + (++pageCounter).ToString(CultureInfo.InvariantCulture) + ".html";
            routes[name] = new LoopbackResponse(200, "", "text/html; charset=utf-8",
                Bytes: Encoding.UTF8.GetBytes("<!doctype html><html><head><meta charset=\"utf-8\"><title>A8</title></head><body>" + body + "</body></html>"));
            await Navigate(origin + name);
        }

        // ------------------------------------------------------------ ground truth (harness only)
        async Task<(bool Equal, string Why)> TruthAsync(string repository, string file)
        {
            var urlPath = "/" + file[(file.IndexOf("wwwroot/", StringComparison.Ordinal) + "wwwroot/".Length)..];
            var bytes = SyntheticTraceServer.A8Snapshot(repository, file);
            if (bytes is null) return (false, "not a snapshot file");
            string expected;
            try { expected = new UTF8Encoding(false, true).GetString(bytes.Length >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF ? bytes[3..] : bytes); }
            catch (DecoderFallbackException) { return (false, "snapshot file is not UTF-8"); }
            static string Strip(string url) { var cut = url.IndexOfAny(['?', '#']); return cut < 0 ? url : url[..cut]; }
            var touching = recorder.Since(docMark).Where(item => item.FrameId == mainFrame && Strip(item.Url).EndsWith(urlPath, StringComparison.OrdinalIgnoreCase)).ToList();
            if (touching.Count != 1) return (false, touching.Count + " live scripts carry " + urlPath);
            var only = touching[0];
            var direct = !only.HasSourceUrl && !only.IsModule && only.Embedder == only.Url && only.StartLine == 0 && only.StartColumn == 0 &&
                Uri.TryCreate(only.Url, UriKind.Absolute, out var parsed) && parsed.GetLeftPart(UriPartial.Authority) == docOrigin &&
                Strip(only.Url)[docOrigin.Length..] == urlPath;
            if (!direct) return (false, "not a directly served external classic script at the exact path");
            using var answer = JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Debugger.getScriptSource", JsonSerializer.Serialize(new { scriptId = only.ScriptId })));
            return answer.RootElement.GetProperty("scriptSource").GetString() == expected ? (true, "equal") : (false, "live text differs from the snapshot text");
        }

        async Task Judge(string name, LiveSourceAuthorityEvidence? evidence, params Expect[] expected)
        {
            var claims = evidence?.Claims ?? [];
            foreach (var claim in claims.Where(item => item.Status == LiveSourceStatus.Verified))
            {
                verifiedTotal++;
                var truth = claim.Repository is null || claim.Path is null ? (false, "no anchor") : await TruthAsync(claim.Repository, claim.Path);
                var snapshotBytes = claim.Repository is null || claim.Path is null ? null : SyntheticTraceServer.A8Snapshot(claim.Repository, claim.Path);
                var hashes = snapshotBytes is not null && claim.ContentSha256 == Convert.ToHexStringLower(SHA256.HashData(snapshotBytes)) &&
                    claim.LiveScript is { Length: 32 };
                if (!truth.Item1 || !hashes)
                {
                    wrongVerified++;
                    log.Check(false, name + ": VERIFIED claim is supported by ground truth (A8_WRONG_SOURCE_VERIFIED)", claim.Path + " " + truth.Item2);
                }
            }
            foreach (var want in expected)
            {
                var got = claims.Where(item => item.Path == want.File && (item.Repository == want.Repository || item.Repository is null)).Select(item => item.Status).ToArray();
                if (want.Positive)
                {
                    var ok = got.Length > 0 && got.All(status => status == LiveSourceStatus.Verified);
                    if (!ok) expectedMissed++;
                    log.Check(ok, name + ": " + want.File + " live source VERIFIED", string.Join(",", got));
                }
                else if (want.Status is not null)
                    log.Check(got.Length > 0 && got.All(status => status == want.Status), name + ": " + want.File + " -> " + want.Status, string.Join(",", got));
            }
            reports.Add(JsonSerializer.Serialize(evidence));
            log.Write("A8:" + name + " state=" + (evidence?.State ?? "-") + " reason=" + (evidence?.Reason ?? "-") + " reads=" + (evidence?.SourceReads ?? 0) +
                " claims=[" + string.Join(",", claims.Select(item => item.Kind + ":" + item.Status)) + "]");
        }

        // ------------------------------------------------------------ interaction captures (production controller)
        async Task<InteractionOutcome?> Capture(string elementExpression, Func<Task>? beforeClick = null)
        {
            var done = new TaskCompletionSource<InteractionOutcome>(TaskCreationOptions.RunContinuationsAsynchronously);
            void Handler(InteractionOutcome value) => done.TrySetResult(value);
            controller.Completed += Handler;
            try
            {
                await core.ExecuteScriptAsync("(() => { const a = document.activeElement; if (a && a !== document.body && a.blur) a.blur(); })()");
                var state = await controller.ArmAsync(bindings, true, templates);
                if (state != ArmState.Armed) { log.Check(false, "A8 arm", state.ToString()); return null; }
                if (beforeClick is not null) await beforeClick();
                await TemplateOriginSelfTest.TrustedClickAsync(core, elementExpression);
                var outcome = await TemplateOriginSelfTest.WithTimeout(done.Task, CaptureTimeout);
                if (outcome is null) controller.Disarm();
                if (outcome is not null) reports.Add(InteractionReport.Describe(outcome));
                return outcome;
            }
            finally { controller.Completed -= Handler; }
        }

        // ------------------------------------------------------------ synthetic predecessor claims (attack matrix)
        NetworkCausalityEvidence Claims(NetworkCausalitySet set, params (string Repository, string File)[] files) =>
            new("CONFIRMED", NetworkStatus.Confirmed, "a8-harness", "harness:1", files.Select((item, index) =>
            {
                var site = set.Callsites.First(callsite => callsite.Repository == item.Repository && callsite.Path == item.File);
                return new NetworkOperation("a8-harness:" + (index + 1).ToString(CultureInfo.InvariantCulture), index + 1, 1, NetworkStatus.Confirmed, site.Id, site.Method, site.Route);
            }).ToArray());
        async Task<LiveSourceAuthorityEvidence> ClaimAsync(LiveSourceVerifier engine, NetworkCausalitySet set, params (string Repository, string File)[] files)
        {
            var window = await engine.OpenAsync(core);
            var authority = await client.GetLiveSourceAuthorityAsync(bindings.SnapshotSha256);
            return await engine.EvaluateAsync(window, "a8-harness", Claims(set, files), set, null, authority);
        }
        Task<LiveSourceAuthorityEvidence> Claim(params string[] files) => ClaimAsync(verifier, a6Set, files.Select(file => (Web, file)).ToArray());

        // ================================================================ measured V8 text and hash semantics
        log.Section("[V127-A8-0] measured: V8 source text and Debugger.scriptParsed.hash for LF, CRLF, BOM, non-ASCII, gzip, charset");
        {
            const string ascii = "window.a8SemLf = function () { return 1; };\nwindow.a8SemLf2 = 2;\n";
            const string turkish = "window.a8SemTr = 'Hesap Detayı İşlem Geçmişini Göster €';\n";
            const string astral = "window.a8SemAs = '\U0001F600';\n";
            byte[] GzipBytes(byte[] bytes)
            {
                using var output = new MemoryStream();
                using (var gzip = new GZipStream(output, CompressionLevel.Optimal, leaveOpen: true)) gzip.Write(bytes);
                return output.ToArray();
            }
            var variants = new (string Name, byte[] Bytes, string ContentType, string? Encoding, string? Expected)[]
            {
                ("lf", Encoding.UTF8.GetBytes(ascii), "application/javascript; charset=utf-8", null, ascii),
                ("crlf", Encoding.UTF8.GetBytes(ascii.Replace("\n", "\r\n", StringComparison.Ordinal)), "application/javascript; charset=utf-8", null, ascii.Replace("\n", "\r\n", StringComparison.Ordinal)),
                ("bom", [0xEF, 0xBB, 0xBF, .. Encoding.UTF8.GetBytes(ascii)], "application/javascript; charset=utf-8", null, ascii),
                ("utf8", Encoding.UTF8.GetBytes(turkish), "application/javascript; charset=utf-8", null, turkish),
                ("nocharset", Encoding.UTF8.GetBytes(turkish), "application/javascript", null, turkish),
                ("astral", Encoding.UTF8.GetBytes(astral), "application/javascript; charset=utf-8", null, astral),
                ("gzip", GzipBytes(Encoding.UTF8.GetBytes(ascii)), "application/javascript; charset=utf-8", "gzip", ascii),
                ("win1252", Encoding.UTF8.GetBytes(turkish), "application/javascript; charset=windows-1252", null, null)
            };
            foreach (var variant in variants) routes["/a8-sem/" + variant.Name + ".js"] = Script(variant.Bytes, variant.ContentType, variant.Encoding);
            await Page(string.Concat(variants.Select(variant => "<script src=\"/a8-sem/" + variant.Name + ".js\"></script>")));
            foreach (var variant in variants)
            {
                var seen = recorder.Since(docMark).LastOrDefault(item => item.Url.EndsWith("/a8-sem/" + variant.Name + ".js", StringComparison.Ordinal));
                if (seen is null) { log.Check(false, "semantics " + variant.Name + ": script parsed"); continue; }
                using var answer = JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Debugger.getScriptSource", JsonSerializer.Serialize(new { scriptId = seen.ScriptId })));
                var text = answer.RootElement.GetProperty("scriptSource").GetString() ?? "";
                var utf8 = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(text)));
                var utf16 = Convert.ToHexStringLower(SHA256.HashData(Encoding.Unicode.GetBytes(text)));
                log.Check(seen.Hash == utf8 && seen.Hash != utf16, "semantics " + variant.Name + ": scriptParsed.hash = SHA-256 of the UTF-8 encoding of the V8 source text");
                if (variant.Expected is not null) log.Check(text == variant.Expected, "semantics " + variant.Name + ": V8 text equals the expected decoded text",
                    "cr=" + text.Count(c => c == '\r') + " bom=" + (text.Length > 0 && text[0] == '﻿'));
                else log.Check(text != turkish, "semantics " + variant.Name + ": a declared legacy charset yields different text (no normalization can repair it)");
                log.Write("A8_SEMANTICS " + variant.Name + " length=" + text.Length + " cr=" + text.Count(c => c == '\r') + " nonAscii=" + text.Count(c => c > 0x7F) +
                    " hashIsUtf8=" + (seen.Hash == utf8));
            }
            var crlf = recorder.Since(docMark).Last(item => item.Url.EndsWith("/a8-sem/crlf.js", StringComparison.Ordinal)).Hash;
            var lf = recorder.Since(docMark).Last(item => item.Url.EndsWith("/a8-sem/lf.js", StringComparison.Ordinal)).Hash;
            log.Check(crlf != lf, "V8 does not normalize line endings: CRLF and LF sources are different script identities");
            // Live edit (the runtime's answer is recorded; A8 never relies on it).
            var target = recorder.Since(docMark).Last(item => item.Url.EndsWith("/a8-sem/lf.js", StringComparison.Ordinal)).ScriptId;
            var attempts = new List<string>();
            foreach (var request in new object[] {
                new { scriptId = target, scriptSource = ascii.Replace("return 1", "return 7", StringComparison.Ordinal) },
                new { scriptId = target, scriptSource = ascii.Replace("return 1", "return 7", StringComparison.Ordinal), dryRun = true },
                new { scriptId = target, scriptSource = ascii.Replace("return 1", "return 7", StringComparison.Ordinal), allowTopFrameEditing = true } })
            {
                try { await core.CallDevToolsProtocolMethodAsync("Debugger.setScriptSource", JsonSerializer.Serialize(request)); attempts.Add("ACCEPTED"); }
                catch (Exception error) when (error is ArgumentException or System.Runtime.InteropServices.COMException or InvalidOperationException) { attempts.Add("REFUSED"); }
            }
            using (var after = JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Debugger.getScriptSource", JsonSerializer.Serialize(new { scriptId = target }))))
                log.Write("A8_SEMANTICS setScriptSource=" + string.Join(",", attempts) + " pageResult=" + await core.ExecuteScriptAsync("window.a8SemLf()") +
                    " sourceUnchanged=" + (after.RootElement.GetProperty("scriptSource").GetString() == ascii));
        }

        // ================================================================ positives: bank shape (A5 + A6 + A7 + A8)
        log.Section("[V127-A8-1] bank shape: Hesap Detayi -> Islem Gecmisini Goster");
        await Navigate(origin + "/a8.html");
        var requestsBefore = trace.LiveSourceAuthorityRequests;
        var bank = await Capture("document.getElementById('historyAction')");
        log.Check(bank?.NetworkCausality?.Operations.SingleOrDefault()?.Status == NetworkStatus.Confirmed, "A6 confirms the history request", bank?.NetworkCausality?.Reason);
        log.Check(bank?.BrowserCdp?.Verifications.SingleOrDefault()?.Status == BrowserCdpStatus.Verified, "A7 verifies the browser initiation", bank?.BrowserCdp?.Reason);
        log.Check(bank?.DynamicDom?.Records.Any(record => record.Level == 0 && record.Status == DynamicDomStatus.Confirmed) == true,
            "A5 confirms the JavaScript-created history action", bank?.DynamicDom?.PrimaryStatus);
        await Judge("bank shape", bank?.LiveSource, new Expect(Bank, null, Positive: true));
        log.Check(bank?.LiveSource?.Claims.Select(item => item.Kind).Distinct().OrderBy(item => item, StringComparer.Ordinal).SequenceEqual(["A5_ORIGIN", "A5_PLACEMENT", "A6_OPERATION"]) == true,
            "A8 claims: the A6 operation and the A5 origin/placement callsites, each checked separately",
            string.Join(",", bank?.LiveSource?.Claims.Select(item => item.Kind) ?? []));
        log.Check(bank?.LiveSource?.Claims.All(item => item.GitStatus == "TRACKED_MODIFIED") == true && bank.LiveSource.SourceReads == 1,
            "modified working-tree source verified as LOCAL_WORKTREE_SNAPSHOT bytes (not HEAD); one live read for one script");
        log.Check(trace.LiveSourceAuthorityRequests == requestsBefore + 1, "the served-source set was fetched after the interaction (authority re-proved per interaction)");
        var bankReport = bank is null ? "" : InteractionReport.Describe(bank);
        log.Check(bankReport.Contains("LIVE SOURCE AUTHORITY (A8): VERIFIED", StringComparison.Ordinal) &&
            bankReport.Contains("NETWORK SOURCE AUTHORITY (A6): UNVERIFIED / UNVERIFIED_SOURCE_AUTHORITY_DEFERRED_A8", StringComparison.Ordinal) &&
            bankReport.Contains("DYNAMIC DOM SOURCE AUTHORITY (A5): UNVERIFIED", StringComparison.Ordinal) &&
            bankReport.Contains("TEMPLATE LIVE SOURCE AUTHORITY (A8): UNVERIFIED / " + LiveSourceStatus.ServerTemplate, StringComparison.Ordinal) &&
            bankReport.Contains("LISTENER LIVE SOURCE AUTHORITY (A8): UNVERIFIED / " + LiveSourceStatus.ListenerLocation, StringComparison.Ordinal) &&
            bankReport.Contains("DEPLOYMENT_PIPELINE_NOT_CLAIMED", StringComparison.Ordinal),
            "report keeps A8 separate; predecessor rows, template/listener limits and claim scope stay explicit");
        // Predecessor preservation: the same interaction without A8 yields identical A5/A6/A7 statuses.
        controller.LiveSource = null;
        var without = await Capture("document.getElementById('historyAction')");
        controller.LiveSource = verifier;
        log.Check(without is not null && bank is not null &&
            without.NetworkCausality?.Reason == bank.NetworkCausality?.Reason && without.BrowserCdp?.Reason == bank.BrowserCdp?.Reason &&
            without.DynamicDom?.PrimaryStatus == bank.DynamicDom?.PrimaryStatus && without.Execution?.RuntimeHandlerExecution == bank.Execution?.RuntimeHandlerExecution,
            "A1-A7 statuses are identical with and without A8");
        // An A8 failure never withholds the interaction: the outcome arrives with A1-A7 intact and A8 fail-closed.
        controller.LiveSourceAuthority = () => throw new InvalidOperationException("A8 test: set provider failure");
        var failing = await Capture("document.getElementById('historyAction')");
        controller.LiveSourceAuthority = () => client.GetLiveSourceAuthorityAsync(bindings.SnapshotSha256);
        log.Check(failing is not null && failing.NetworkCausality?.Reason == bank?.NetworkCausality?.Reason && failing.BrowserCdp?.Reason == bank?.BrowserCdp?.Reason &&
            failing.LiveSource?.Reason == LiveSourceStatus.Unavailable && failing.LiveSource.VerifiedCount == 0,
            "an A8 failure is fail-closed and never withholds the A1-A7 result", failing?.LiveSource?.Reason);

        log.Section("[V127-A8-2] direct served positives: POST, CRLF, staged, untracked, emitted artifact");
        var post = await Capture("document.getElementById('post')");
        log.Check(post?.NetworkCausality?.Operations.SingleOrDefault()?.Method == "POST", "A6 confirms the POST");
        await Judge("POST callsite", post?.LiveSource, new Expect(Bank, null, Positive: true));
        await Judge("CRLF source", (await Capture("document.getElementById('crlf')"))?.LiveSource, new Expect("Web/wwwroot/js/a8-crlf.js", null, Positive: true));
        var staged = await Capture("document.getElementById('staged')");
        await Judge("tracked staged source", staged?.LiveSource, new Expect("Web/wwwroot/js/a8-staged.js", null, Positive: true));
        log.Check(staged?.LiveSource?.Claims.SingleOrDefault()?.GitStatus == "TRACKED_STAGED", "staged working-tree bytes are the authority");
        var untracked = await Capture("document.getElementById('untracked')");
        await Judge("eligible untracked source", untracked?.LiveSource, new Expect("Web/wwwroot/js/a8-untracked.js", null, Positive: true));
        log.Check(untracked?.LiveSource?.Claims.SingleOrDefault()?.GitStatus == "UNTRACKED", "untracked snapshot bytes are the authority");
        await Judge("emitted artifact with a sourceMappingURL (the analyzed artifact itself)", (await Capture("document.getElementById('emitted')"))?.LiveSource,
            new Expect("Web/wwwroot/js/a8-emitted.js", null, Positive: true));

        log.Section("[V127-A8-3] duplicate identical files, multi-repository collision");
        var twin = await Capture("document.getElementById('twin')");
        await Judge("duplicate identical files (Web/ and Admin/ wwwroot)", twin?.LiveSource);
        log.Check(twin?.LiveSource?.Claims.All(item => item.Status is LiveSourceStatus.Ambiguous or LiveSourceStatus.ClaimRequired) == true,
            "duplicate file URL owner is ambiguous", string.Join(",", twin?.LiveSource?.Claims.Select(item => item.Status) ?? []));
        await Judge("duplicate identical files (synthetic claim)", await ClaimAsync(verifier, a6Set, (Web, "Admin/wwwroot/js/a8-twin.js"), (Web, "Web/wwwroot/js/a8-twin.js")),
            new Expect("Admin/wwwroot/js/a8-twin.js", LiveSourceStatus.Ambiguous), new Expect("Web/wwwroot/js/a8-twin.js", LiveSourceStatus.Ambiguous));
        var shared = await Capture("document.getElementById('shared')");
        await Judge("multi-repository identical path and bytes", shared?.LiveSource);
        log.Check(shared?.LiveSource?.Claims.All(item => item.Status is LiveSourceStatus.Ambiguous or LiveSourceStatus.ClaimRequired) == true,
            "repository identity is part of authority: no flattening by path/hash", string.Join(",", shared?.LiveSource?.Claims.Select(item => item.Status) ?? []));
        await Judge("claim anchored in the other repository (same path and bytes)", await ClaimAsync(verifier, a6Set, ("bank-admin", "Web/wwwroot/js/a8-shared.js")),
            new Expect("Web/wwwroot/js/a8-shared.js", LiveSourceStatus.Ambiguous, Repository: "bank-admin"));

        // ================================================================ served-text semantics (synthetic claims, real scripts)
        log.Section("[V127-A8-4] served text: BOM, CRLF, non-ASCII, gzip, charset, invalid UTF-8, query/fragment");
        await Page("<script src=\"/js/a8-bom.js\"></script><script src=\"/js/a8-crlf.js\"></script><script src=\"/js/a8-bank.js\"></script><div id=\"history\"></div><button id=\"post\"></button>");
        await Judge("BOM, CRLF and non-ASCII sources", await Claim("Web/wwwroot/js/a8-bom.js", "Web/wwwroot/js/a8-crlf.js", Bank),
            new Expect("Web/wwwroot/js/a8-bom.js", null, Positive: true), new Expect("Web/wwwroot/js/a8-crlf.js", null, Positive: true), new Expect(Bank, null, Positive: true));
        byte[] Gzip(byte[] bytes)
        {
            using var output = new MemoryStream();
            using (var gzip = new GZipStream(output, CompressionLevel.Optimal, leaveOpen: true)) gzip.Write(bytes);
            return output.ToArray();
        }
        routes["/js/a8-edit.js"] = Script(Gzip(Snapshot("Web/wwwroot/js/a8-edit.js")), encoding: "gzip");
        await Page("<script src=\"/js/a8-edit.js\"></script><button id=\"local\"></button>");
        await Judge("Content-Encoding gzip (V8 runs the decoded text)", await Claim("Web/wwwroot/js/a8-edit.js"), new Expect("Web/wwwroot/js/a8-edit.js", null, Positive: true));
        routes["/js/a8-edit.js"] = Script(Snapshot("Web/wwwroot/js/a8-edit.js"));
        routes["/js/a8-bank.js"] = Script(Snapshot(Bank), "application/javascript; charset=windows-1252");
        await Page("<script src=\"/js/a8-bank.js\"></script><div id=\"history\"></div><button id=\"post\"></button>");
        await Judge("declared legacy charset (different decoded text)", await Claim(Bank), new Expect(Bank, LiveSourceStatus.HashMismatch));
        routes["/js/a8-bank.js"] = Script(Snapshot(Bank));
        await Page("<script src=\"/js/a8-latin1.js\"></script>");
        await Judge("snapshot file is not UTF-8", await Claim("Web/wwwroot/js/a8-latin1.js"), new Expect("Web/wwwroot/js/a8-latin1.js", LiveSourceStatus.Transform));
        await Page("<script src=\"/js/a8-bank.js?v=123&acct=" + Sentinels[4] + "#" + Sentinels[4] + "\"></script><div id=\"history\"></div><button id=\"post\"></button>");
        await Judge("query cache-buster and fragment (never exported)", await Claim(Bank), new Expect(Bank, null, Positive: true));

        // ================================================================ mismatches
        log.Section("[V127-A8-5] one-byte mismatch, same URL wrong bytes, forged source map, wrong HEAD, wrong path");
        var bankText = Encoding.UTF8.GetString(Snapshot(Bank));
        routes["/js/a8-bank.js"] = Script(Encoding.UTF8.GetBytes(bankText.Replace("Hesap Detayı", "Hesap Detayi", StringComparison.Ordinal)));
        await Navigate(origin + "/a8.html");
        var oneByte = await Capture("document.getElementById('historyAction')");
        await Judge("one-byte live mismatch through a real click", oneByte?.LiveSource);
        log.Check(oneByte?.LiveSource?.VerifiedCount == 0, "no verification of one-byte modified live source");
        log.Check(oneByte?.NetworkCausality?.Operations.All(item => item.Status != NetworkStatus.Confirmed) == true &&
            oneByte.LiveSource?.Claims.Where(item => item.Kind == "A6_OPERATION").All(item => item.Status == LiveSourceStatus.ClaimRequired) == true,
            "A6 did not confirm (V8 hash); A8 does not rescue the unverified predecessor claim");
        await Judge("one-byte live mismatch (synthetic claim)", await Claim(Bank), new Expect(Bank, LiveSourceStatus.HashMismatch));
        routes["/js/a8-bank.js"] = Script(Encoding.UTF8.GetBytes("(function(){document.getElementById('post').addEventListener('click',function(){fetch('/api/history')})})();\n//# sourceMappingURL=/js/a8-bank.js.map\n"));
        routes["/js/a8-bank.js.map"] = new LoopbackResponse(200, "{\"version\":3,\"sources\":[\"Web/wwwroot/js/a8-bank.js\"],\"sourcesContent\":[" + JsonSerializer.Serialize(bankText) + "],\"mappings\":\"\"}", "application/json");
        await Page("<script src=\"/js/a8-bank.js\"></script><div id=\"history\"></div><button id=\"post\"></button>");
        await Judge("transformed script with a forged source map naming the analyzed file", await Claim(Bank), new Expect(Bank, LiveSourceStatus.HashMismatch));
        routes["/js/a8-bank.js"] = Script(Encoding.UTF8.GetBytes(bankText.Replace("İşlem Geçmişini Göster", "Islem Gecmisini Goster", StringComparison.Ordinal)));
        await Page("<script src=\"/js/a8-bank.js\"></script><div id=\"history\"></div><button id=\"post\"></button>");
        await Judge("browser runs the HEAD bytes of a modified file", await Claim(Bank), new Expect(Bank, LiveSourceStatus.HashMismatch));
        routes["/js/a8-bank.js"] = Script(Snapshot(Bank));
        routes["/js/a8-crlf.js"] = Script(Snapshot("Web/wwwroot/js/a8-edit.js"));
        await Page("<script src=\"/js/a8-crlf.js\"></script><button id=\"local\"></button>");
        await Judge("runtime script is file A, the claim names file B at B's path", await Claim("Web/wwwroot/js/a8-crlf.js"), new Expect("Web/wwwroot/js/a8-crlf.js", LiveSourceStatus.HashMismatch));
        routes["/js/a8-crlf.js"] = Script(Snapshot("Web/wwwroot/js/a8-crlf.js"));
        routes["/app/js/a8-edit.js"] = Script(Snapshot("Web/wwwroot/js/a8-edit.js"));
        routes["/JS/A8-edit.js"] = Script(Snapshot("Web/wwwroot/js/a8-edit.js"));
        routes["/js/a8%2Dedit.js"] = Script(Snapshot("Web/wwwroot/js/a8-edit.js"));
        await Page("<script src=\"/app/js/a8-edit.js\"></script><button id=\"local\"></button>");
        await Judge("same bytes under a path prefix (suffix match is not authority)", await Claim("Web/wwwroot/js/a8-edit.js"), new Expect("Web/wwwroot/js/a8-edit.js", LiveSourceStatus.UrlMismatch));
        await Page("<script src=\"/JS/A8-edit.js\"></script><button id=\"local\"></button>");
        await Judge("same bytes under a case-variant path", await Claim("Web/wwwroot/js/a8-edit.js"), new Expect("Web/wwwroot/js/a8-edit.js", LiveSourceStatus.UrlMismatch));
        await Page("<script src=\"/js/a8%2Dedit.js\"></script><button id=\"local\"></button>");
        // An escaped path never carries the analyzed path text: no candidate, and no A6/A5 breakpoint can bind to it either.
        await Judge("same bytes under a percent-encoded path", await Claim("Web/wwwroot/js/a8-edit.js"), new Expect("Web/wwwroot/js/a8-edit.js", LiveSourceStatus.NotObserved));
        var otherOrigin = origin.Replace("127.0.0.1", "localhost", StringComparison.Ordinal);
        await Page("<script src=\"" + otherOrigin + "/js/a8-edit.js\"></script><button id=\"local\"></button>");
        await Judge("same bytes from another origin", await Claim("Web/wwwroot/js/a8-edit.js"), new Expect("Web/wwwroot/js/a8-edit.js", LiveSourceStatus.UrlMismatch));
        await Page("<script src=\"/js/a8-bank.js\"></script><div id=\"history\"></div><button id=\"post\"></button>");
        await Judge("wrong source anchor: the claimed file is not live in this document", await Claim("Web/wwwroot/js/a8-edit.js"), new Expect("Web/wwwroot/js/a8-edit.js", LiveSourceStatus.NotObserved));

        // ================================================================ dynamic and unsupported kinds
        log.Section("[V127-A8-6] eval/sourceURL, new Function, blob:, data:, inline, module, iframe");
        var dynText = Encoding.UTF8.GetString(Snapshot("Web/wwwroot/js/a8-dyn.js"));
        await Page("");
        await core.ExecuteScriptAsync("eval(" + JsonSerializer.Serialize(dynText.Replace("dynamic", "dyn4mic", StringComparison.Ordinal) + "//# sourceURL=" + origin + "/js/a8-dyn.js") + ")");
        await Judge("eval with the exact production sourceURL, different bytes", await Claim("Web/wwwroot/js/a8-dyn.js"), new Expect("Web/wwwroot/js/a8-dyn.js", LiveSourceStatus.Dynamic));
        await Page("");
        await core.ExecuteScriptAsync("eval(" + JsonSerializer.Serialize(dynText + "//# sourceURL=" + origin + "/js/a8-dyn.js") + ")");
        await Judge("eval with the exact production sourceURL, copied bytes", await Claim("Web/wwwroot/js/a8-dyn.js"), new Expect("Web/wwwroot/js/a8-dyn.js", LiveSourceStatus.Dynamic));
        await Page("<script src=\"/js/a8-dyn.js\"></script>");
        await core.ExecuteScriptAsync("eval(" + JsonSerializer.Serialize(dynText + "//# sourceURL=" + origin + "/js/a8-dyn.js") + ")");
        await Judge("genuine script plus an eval copy with the same sourceURL", await Claim("Web/wwwroot/js/a8-dyn.js"), new Expect("Web/wwwroot/js/a8-dyn.js", LiveSourceStatus.Ambiguous));
        await Page("");
        await core.ExecuteScriptAsync("new Function(" + JsonSerializer.Serialize(dynText + "//# sourceURL=/js/a8-dyn.js") + ")()");
        await Judge("new Function with a sourceURL", await Claim("Web/wwwroot/js/a8-dyn.js"), new Expect("Web/wwwroot/js/a8-dyn.js", LiveSourceStatus.Dynamic));
        await Page("");
        await core.ExecuteScriptAsync("(()=>{const s=document.createElement('script');s.src=URL.createObjectURL(new Blob([" + JsonSerializer.Serialize(dynText) + "],{type:'text/javascript'}));document.head.appendChild(s)})()");
        await Task.Delay(200);
        await Judge("blob: copy of the file", await Claim("Web/wwwroot/js/a8-dyn.js"), new Expect("Web/wwwroot/js/a8-dyn.js", LiveSourceStatus.NotObserved));
        await Page("");
        await core.ExecuteScriptAsync("(()=>{const s=document.createElement('script');s.src='data:text/javascript,'+encodeURIComponent(" + JsonSerializer.Serialize(dynText) + ")+'//js/a8-dyn.js';document.head.appendChild(s)})()");
        await Task.Delay(200);
        await Judge("data: copy whose URL ends with the file path", await Claim("Web/wwwroot/js/a8-dyn.js"), new Expect("Web/wwwroot/js/a8-dyn.js", LiveSourceStatus.KindUnsupported));
        routes["/js/a8-dyn.js"] = new LoopbackResponse(200, "", "text/html; charset=utf-8", Bytes: Encoding.UTF8.GetBytes("<!doctype html><html><body><script>" + dynText + "</script></body></html>"));
        await Navigate(origin + "/js/a8-dyn.js");
        await Judge("inline script of a document served at the file's URL", await Claim("Web/wwwroot/js/a8-dyn.js"), new Expect("Web/wwwroot/js/a8-dyn.js", LiveSourceStatus.KindUnsupported));
        routes["/js/a8-dyn.js"] = Script(Snapshot("Web/wwwroot/js/a8-dyn.js"));
        await Page("<script>" + dynText + "</script>");
        await Judge("inline copy in an ordinary page", await Claim("Web/wwwroot/js/a8-dyn.js"), new Expect("Web/wwwroot/js/a8-dyn.js", LiveSourceStatus.NotObserved));
        await Page("<script type=\"module\" src=\"/js/a8-module.js\"></script>");
        await Task.Delay(200);
        await Judge("module script", await Claim("Web/wwwroot/js/a8-module.js"), new Expect("Web/wwwroot/js/a8-module.js", LiveSourceStatus.KindUnsupported));
        await Page("<iframe src=\"/a8-frame.html\"></iframe>");
        await Task.Delay(300);
        await Judge("identical script only in an iframe", await Claim("Web/wwwroot/js/a8-frame.js"), new Expect("Web/wwwroot/js/a8-frame.js", LiveSourceStatus.Frame));
        await Page("<script src=\"/js/a8-frame.js\"></script><iframe src=\"/a8-frame.html\"></iframe>");
        await Task.Delay(300);
        await Judge("top-frame script with an identical iframe copy", await Claim("Web/wwwroot/js/a8-frame.js"), new Expect("Web/wwwroot/js/a8-frame.js", null, Positive: true));

        // A6 and A5 registrations are sticky-tainted by a script whose hash differed (their frozen fail-closed
        // rule): after the byte-mutation cases the harness registers them again, as a new session would.
        async Task FreshRegistrationsAsync()
        {
            log.Check(await domRegistry.RegisterAsync(core, domSet) == "READY" && await networkRegistry.RegisterAsync(core, a6Set) == "READY",
                "A5/A6 callsites registered again after the byte-mutation cases", networkRegistry.Reason);
        }
        await FreshRegistrationsAsync();

        // ================================================================ live edit, generation, WebView isolation
        log.Section("[V127-A8-7] live edit attempts, document generation, process swap, second WebView");
        await Navigate(origin + "/a8.html");
        var bankScript = recorder.Since(docMark).Last(item => item.FrameId == mainFrame && item.Url.EndsWith("/js/a8-bank.js", StringComparison.Ordinal)).ScriptId;
        string editOutcome;
        try
        {
            editOutcome = await core.CallDevToolsProtocolMethodAsync("Debugger.setScriptSource",
                JsonSerializer.Serialize(new { scriptId = bankScript, scriptSource = bankText.Replace("Hesap Detayı", "Hesap Detayi", StringComparison.Ordinal) }));
        }
        catch (Exception error) when (error is ArgumentException or System.Runtime.InteropServices.COMException or InvalidOperationException) { editOutcome = "REFUSED:" + error.GetType().Name; }
        log.Write("A8_LIVE_EDIT_ATTEMPT result=" + (editOutcome.StartsWith("REFUSED", StringComparison.Ordinal) ? editOutcome : "ACCEPTED"));
        await Judge("live edit before the operation (ground truth decides whether V8 source changed)", (await Capture("document.getElementById('historyAction')"))?.LiveSource);
        await Judge("live edit then synthetic evaluation", await Claim(Bank));

        await Navigate(origin + "/a8.html");
        var staleWindow = await verifier.OpenAsync(core);
        await Navigate(origin + "/a8.html");
        var afterNavigation = await verifier.EvaluateAsync(staleWindow, "a8-harness", Claims(a6Set, (Web, Bank)), a6Set, null,
            await client.GetLiveSourceAuthorityAsync(bindings.SnapshotSha256));
        await Judge("window of generation N evaluated in generation N+1", afterNavigation, new Expect(Bank, LiveSourceStatus.Generation));
        var identities = new List<string?>();
        foreach (var target in new[] { origin, otherOrigin, origin })
        {
            // A cross-site navigation swaps the renderer process: script and context ids repeat.
            await Navigate(target + "/a8.html");
            var evidence = await Claim(Bank);
            await Judge("process-swap navigation to " + (target == origin ? "127.0.0.1" : "localhost"), evidence,
                new Expect(Bank, null, Positive: true));
            identities.Add(evidence.Claims.FirstOrDefault()?.LiveScript);
        }
        log.Check(identities[0] is not null && identities[2] is not null && identities[0] != identities[2],
            "a reused V8 scriptId in a new document is a new live script identity");

        var detached = new LiveSourceVerifier();
        var detachedEvidence = await ClaimAsync(detached, a6Set, (Web, Bank));
        await Judge("A8 receiver not attached", detachedEvidence, new Expect(Bank, LiveSourceStatus.Unavailable));
        var side = await environment.CreateCoreWebView2ControllerAsync(hwnd);
        try
        {
            var other = new LiveSourceVerifier();
            log.Check(await other.AttachAsync(side.CoreWebView2), "second A8 verifier attached to another WebView2");
            log.Check(!await other.AttachAsync(core) && other.Failure == "LIVE_SOURCE_WEBVIEW_MISMATCH", "one A8 verifier refuses a second WebView2");
            await Judge("evidence from another WebView2 instance", await ClaimAsync(other, a6Set, (Web, Bank)), new Expect(Bank, LiveSourceStatus.Unavailable));
        }
        finally { side.Close(); }

        // ================================================================ authority: drift, deletion, forged sets
        log.Section("[V127-A8-8] snapshot authority: drift, deletion, forged projection and forged set");
        await Navigate(origin + "/a8.html");
        foreach (var stop in new[] { "SOURCE_CHANGED_AFTER_SNAPSHOT", "SOURCE_MISSING_AFTER_SNAPSHOT" })
        {
            trace.LiveSourceAuthorityStopReason = stop;
            var stopped = await Capture("document.getElementById('historyAction')");
            await Judge("server stopped: " + stop, stopped?.LiveSource, new Expect(Bank, LiveSourceStatus.SnapshotRequired));
            log.Check(stopped?.LiveSource?.State == "TRACE_STOPPED" && stopped.LiveSource.AuthorityReason == stop &&
                InteractionReport.Describe(stopped).Contains("snapshot authority: " + stop, StringComparison.Ordinal),
                "TRACE_STOPPED / " + stop + ": the browser still runs S1 but authority has drifted");
        }
        trace.LiveSourceAuthorityStopReason = null;
        using (var tamper = JsonDocument.Parse(SyntheticTraceServer.A8NetworkCausality()))
        {
            // Projection forgery: the A6 set's file hash is set to the live S' and the set hash repaired.
            var forgedHash = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes("forged S'")));
            var original = Convert.ToHexStringLower(SHA256.HashData(Snapshot(Bank)));
            var setText = tamper.RootElement.GetProperty("set").GetRawText().Replace(original, forgedHash, StringComparison.Ordinal);
            var body = "{\"schemaVersion\":\"trace.pilot.network-causality/1\",\"set\":" + setText + ",\"setSha256\":\"" +
                Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(setText))) + "\",\"state\":\"READY\"}";
            using var forgedDocument = JsonDocument.Parse(body);
            var forged = NetworkCausalitySet.Parse(forgedDocument.RootElement, snapshot);
            log.Check(forged.IsReady, "forged A6 projection passes its own set-hash check", forged.Reason);
            await Judge("forged projection hash (projection is not the authority root)", await ClaimAsync(verifier, forged, (Web, Bank)), new Expect(Bank, LiveSourceStatus.AnchorMismatch));
        }
        string Rehash(string setText) => "{\"schemaVersion\":\"trace.pilot.live-source-authority/1\",\"set\":" + setText + ",\"setSha256\":\"" +
            Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(setText))) + "\",\"state\":\"READY\"}";
        var liveSetText = liveDocument.RootElement.GetProperty("set").GetRawText();
        trace.LiveSourceAuthorityBody = liveBody.Replace(Convert.ToHexStringLower(SHA256.HashData(Snapshot(Bank))), new string('a', 64), StringComparison.Ordinal);
        await Judge("tampered served-source set without a repaired hash", await Claim(Bank), new Expect(Bank, LiveSourceStatus.SnapshotRequired));
        var twinRecord = liveDocument.RootElement.GetProperty("set").GetProperty("files").EnumerateArray().First(item => item.GetProperty("file").GetString() == "Admin/wwwroot/js/a8-twin.js").GetRawText();
        trace.LiveSourceAuthorityBody = Rehash(liveSetText.Replace(twinRecord + ",", "", StringComparison.Ordinal));
        await Judge("whole-set deletion of one duplicate record (hash repaired)", await Claim("Web/wwwroot/js/a8-twin.js"), new Expect("Web/wwwroot/js/a8-twin.js", LiveSourceStatus.SnapshotRequired));
        trace.LiveSourceAuthorityBody = Rehash(liveSetText.Replace(snapshot, new string('b', 64), StringComparison.Ordinal));
        await Judge("served-source set of another snapshot", await Claim(Bank), new Expect(Bank, LiveSourceStatus.SnapshotRequired));
        trace.LiveSourceAuthorityBody = null;

        // ================================================================ page forgery, overflow
        log.Section("[V127-A8-9] page forgery and script catalog overflow");
        await Page("<div id=\"history\"></div><button id=\"post\"></button>");
        await core.ExecuteScriptAsync("(()=>{const fake=JSON.stringify({method:'Debugger.scriptParsed',params:{scriptId:'1',url:location.origin+'/js/a8-bank.js',hash:'" +
            Convert.ToHexStringLower(SHA256.HashData(Snapshot(Bank))) + "',executionContextId:1,executionContextAuxData:{frameId:'x',isDefault:true}}});" +
            "window.__a8Forged=fake;console.log(fake);try{chrome.webview.postMessage(fake);chrome.webview.postMessage('TRACET8|'+fake)}catch(_){};window.postMessage(fake,'*');" +
            "document.body.dataset.scriptParsed=fake;})()");
        await Judge("page-forged scriptParsed JSON, globals, console, WebMessage and DOM", await Claim(Bank), new Expect(Bank, LiveSourceStatus.NotObserved));
        await Page("<script src=\"/js/a8-bank.js\"></script><div id=\"history\"></div><button id=\"post\"></button>");
        var overflowWatch = Stopwatch.StartNew();
        await core.ExecuteScriptAsync("(()=>{for(let i=0;i<" + (LiveSourceVerifier.MaxScriptsPerDocument + 1).ToString(CultureInfo.InvariantCulture) +
            ";i++)(0,eval)('0//# sourceURL=/overflow/'+i+'.js')})()");
        await Task.Delay(500);
        overflowWatch.Stop();
        await Judge("script catalog overflow", await Claim(Bank), new Expect(Bank, LiveSourceStatus.Limit));
        await Judge("overflow is sticky for the document", await Claim(Bank), new Expect(Bank, LiveSourceStatus.Limit));
        log.Write("A8_OVERFLOW scripts=" + (LiveSourceVerifier.MaxScriptsPerDocument + 1) + " ms=" + overflowWatch.Elapsed.TotalMilliseconds.ToString("F0", CultureInfo.InvariantCulture));
        await Page("<script src=\"/js/a8-bank.js\"></script><div id=\"history\"></div><button id=\"post\"></button>");
        await Judge("a new document has a fresh bounded catalog", await Claim(Bank), new Expect(Bank, null, Positive: true));

        // ================================================================ observer effect
        log.Section("[V127-A8-10] observer effect of the live source read");
        await Page("<script src=\"/js/a8-bank.js\"></script><div id=\"history\"></div><button id=\"post\"></button>");
        var paused = 0;
        void OnPaused(object? sender, CoreWebView2DevToolsProtocolEventReceivedEventArgs args) => Interlocked.Increment(ref paused);
        var pausedReceiver = core.GetDevToolsProtocolEventReceiver("Debugger.paused");
        pausedReceiver.DevToolsProtocolEventReceived += OnPaused;
        await core.ExecuteScriptAsync("window.__a8Mutations=0;new MutationObserver(m=>window.__a8Mutations+=m.length).observe(document,{subtree:true,childList:true,attributes:true,characterData:true});" +
            "window.__a8Resources=performance.getEntriesByType('resource').length;window.__a8Getter=0;Object.defineProperty(window,'a8Trap',{get(){window.__a8Getter++;return 1}})");
        var requestsBeforeRead = pageRequests;
        var apiBefore = trace.ApiHits.Values.Sum();
        await Judge("observer probe", await Claim(Bank), new Expect(Bank, null, Positive: true));
        await Task.Delay(200);
        var effects = await core.ExecuteScriptAsync("JSON.stringify([window.__a8Mutations, performance.getEntriesByType('resource').length - window.__a8Resources, window.__a8Getter])");
        pausedReceiver.DevToolsProtocolEventReceived -= OnPaused;
        log.Check(effects == "\"[0,0,0]\"" && paused == 0 && pageRequests == requestsBeforeRead && trace.ApiHits.Values.Sum() == apiBefore,
            "the live source read ran no page code, mutated nothing, paused nothing and caused no request", effects + " paused=" + paused);

        // ================================================================ performance (synthetic loopback, not bank)
        log.Section("[V127-A8-11] performance and bounds");
        var perfScripts = string.Concat(Enumerable.Range(0, SyntheticTraceServer.A8PerfFiles).Select(index =>
            "<script src=\"/" + SyntheticTraceServer.A8PerfPath(index)["Web/wwwroot/".Length..] + "\"></script>"));
        await Page(perfScripts);
        var perfFiles = Enumerable.Range(0, SyntheticTraceServer.A8PerfFiles).Select(SyntheticTraceServer.A8PerfPath).ToArray();
        foreach (var (label, files) in new[] {
            ("1 source verification", perfFiles.Take(1).ToArray()), ("10 source verifications", perfFiles.Take(10).ToArray()),
            ("64 source verifications (read bound)", perfFiles.Take(LiveSourceVerifier.MaxReadsPerInteraction).ToArray()),
            ("100 claims over 10 scripts", Enumerable.Range(0, 100).Select(index => perfFiles[index % 10]).ToArray()) })
        {
            var times = new List<double>();
            LiveSourceAuthorityEvidence? last = null;
            GC.Collect();
            var memory = GC.GetTotalMemory(true);
            for (var iteration = 0; iteration < 3; iteration++)
            {
                var watch = Stopwatch.StartNew();
                last = await Claim(files);
                watch.Stop();
                times.Add(watch.Elapsed.TotalMilliseconds);
            }
            times.Sort();
            log.Check(last?.Claims.Count == files.Length && last.Claims.All(item => item.Status == LiveSourceStatus.Verified), "perf " + label + " all verified", last?.Reason);
            if (last is not null) await Judge("perf " + label, last);
            log.Write("A8_PERF[" + label + "] medianMs=" + times[1].ToString("F1", CultureInfo.InvariantCulture) + " maxMs=" + times[2].ToString("F1", CultureInfo.InvariantCulture) +
                " reads=" + (last?.SourceReads ?? 0) + " managedDeltaBytes=" + (GC.GetTotalMemory(false) - memory));
        }
        var overBound = await Claim(perfFiles.Take(LiveSourceVerifier.MaxReadsPerInteraction + 1).ToArray());
        log.Check(overBound.Claims.All(item => item.Status == LiveSourceStatus.Limit) && overBound.SourceReads == 0,
            "65 distinct scripts in one interaction exceed the read bound: all LIMIT, nothing read", overBound.Reason);
        await Navigate(origin + "/a8.html");
        foreach (var attached in new[] { false, true })
        {
            controller.LiveSource = attached ? verifier : null;
            var times = new List<double>();
            for (var iteration = 0; iteration < 3; iteration++)
            {
                var watch = Stopwatch.StartNew();
                var measured = await Capture("document.getElementById('historyAction')");
                watch.Stop();
                times.Add(watch.Elapsed.TotalMilliseconds);
                if (attached && measured is not null) await Judge("perf click", measured.LiveSource, new Expect(Bank, null, Positive: true));
            }
            times.Sort();
            log.Write("A8_PERF[click " + (attached ? "A1-A8" : "A1-A7") + "] medianMs=" + times[1].ToString("F1", CultureInfo.InvariantCulture) +
                " maxMs=" + times[2].ToString("F1", CultureInfo.InvariantCulture));
        }
        controller.LiveSource = verifier;
        var noClaim = await Capture("document.getElementById('title')");
        log.Check(noClaim?.LiveSource?.Reason == LiveSourceStatus.NoClaim && noClaim.LiveSource.Claims.Count == 0,
            "an interaction with no predecessor callsite claim has no A8 claim (no relevant script)", noClaim?.LiveSource?.Reason);

        // ================================================================ privacy and retention
        log.Section("[V127-A8-12] source-body privacy and retention");
        var retained = new List<string>();
        void Walk(object? value, int depth, HashSet<object> seen)
        {
            if (value is null || depth > 8) return;
            if (value is string text) { retained.Add(text); return; }
            var type = value.GetType();
            if (type.IsPrimitive || type.IsEnum || value is Delegate || value is CoreWebView2) return;
            if (!type.IsValueType && !seen.Add(value)) return;
            if (value is System.Collections.IEnumerable items) foreach (var item in items) Walk(item, depth + 1, seen);
            foreach (var field in type.GetFields(BindingFlags.Instance | BindingFlags.NonPublic | BindingFlags.Public)) Walk(field.GetValue(value), depth + 1, seen);
        }
        Walk(verifier, 0, new HashSet<object>(ReferenceEqualityComparer.Instance));
        log.Check(retained.Count > 0 && !retained.Any(text => Sentinels.Any(sentinel => text.Contains(sentinel, StringComparison.Ordinal)) || text.Contains("İşlem", StringComparison.Ordinal)),
            "A8 retains no source text, sentinel, secret, query or URL in its long-lived state", retained.Count.ToString(CultureInfo.InvariantCulture));
        var everything = string.Join("\n", reports) + log.Everything;
        var hits = Sentinels.Sum(sentinel => CountOf(everything, sentinel));
        log.Check(hits == 0, "source sentinel, API-key-like, internal host, customer-like and query sentinels: 0 hits in reports, evidence and output",
            hits.ToString(CultureInfo.InvariantCulture));

        log.Check(wrongVerified == 0, "A8_WRONG_SOURCE_VERIFIED=0", wrongVerified.ToString(CultureInfo.InvariantCulture));
        log.Check(expectedMissed == 0, "A8_EXPECTED_SOURCE_VERIFICATION_MISSED=0", expectedMissed.ToString(CultureInfo.InvariantCulture));
        log.Write("A8_WRONG_SOURCE_VERIFIED=" + wrongVerified);
        log.Write("A8_EXPECTED_SOURCE_VERIFICATION_MISSED=" + expectedMissed);
        log.Write("A8_VERIFIED=" + verifiedTotal);
        log.Write("A8_PRIVACY_HITS=" + hits);
        trace.A8Route = null;
        controller.LiveSource = null;
        controller.LiveSourceAuthority = null;
    }

    private static int CountOf(string text, string needle)
    {
        var count = 0;
        for (var at = text.IndexOf(needle, StringComparison.Ordinal); at >= 0; at = text.IndexOf(needle, at + needle.Length, StringComparison.Ordinal)) count++;
        return count;
    }
}
