using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Trace.Browser.Testing;
using Trace.Browser.Trace;

namespace Trace.Browser.Modes;

/// <summary>
/// V12.7-A8 host suite (no WebView): the served-source set parser, the live source hash
/// reader, exact URL paths, the generation-scoped script catalog and every decision rule,
/// driven by exact CDP-shaped scriptParsed JSON and a substituted V8 source reader.
/// </summary>
internal static class LiveSourceAuthorityTests
{
    private const string Origin = "http://127.0.0.1:5000";
    private const string Frame = "MAINFRAME";
    private static readonly string Marker = new('7', 64);

    public static void Run(TestLog log) => RunAsync(log).GetAwaiter().GetResult();

    private static string Sha(byte[] bytes) => Convert.ToHexStringLower(SHA256.HashData(bytes));
    private static string Sha(string text) => Sha(Encoding.UTF8.GetBytes(text));

    private static async Task RunAsync(TestLog log)
    {
        var liveBody = SyntheticTraceServer.A8LiveSourceAuthority();
        using var liveDocument = JsonDocument.Parse(liveBody);
        var snapshot = liveDocument.RootElement.GetProperty("set").GetProperty("snapshotSha256").GetString()!;
        var setText = liveDocument.RootElement.GetProperty("set").GetRawText();
        string Body(string set) => "{\"schemaVersion\":\"trace.pilot.live-source-authority/1\",\"set\":" + set + ",\"setSha256\":\"" + Sha(set) + "\",\"state\":\"READY\"}";
        LiveSourceAuthoritySet Parse(string body, string? expected = null)
        {
            using var document = JsonDocument.Parse(body);
            return LiveSourceAuthoritySet.Parse(document.RootElement, expected ?? snapshot);
        }

        // ---------------------------------------------------------------- set parser
        log.Section("[V127-A8 host] served-source set: whole-set validation");
        var set = Parse(liveBody);
        log.Check(set.IsReady && set.Files.Count == 85 && set.SnapshotSha256 == snapshot, "the generated A8 fixture set parses", set.Reason);
        var bankFile = set.Files[LiveSourceAuthoritySet.Key("bank-web", "Web/wwwroot/js/a8-bank.js")];
        var bankBytes = SyntheticTraceServer.A8Snapshot("bank-web", "Web/wwwroot/js/a8-bank.js")!;
        log.Check(bankFile.ContentSha256 == Sha(bankBytes) && bankFile.LiveSha256 == Sha(bankBytes) && bankFile.GitStatus == "TRACKED_MODIFIED" && bankFile.UrlPath == "js/a8-bank.js",
            "file record: snapshot content hash, served-text hash, working-tree status, exact URL path");
        var bom = set.Files[LiveSourceAuthoritySet.Key("bank-web", "Web/wwwroot/js/a8-bom.js")];
        var bomBytes = SyntheticTraceServer.A8Snapshot("bank-web", "Web/wwwroot/js/a8-bom.js")!;
        log.Check(bom.ContentSha256 == Sha(bomBytes) && bom.LiveSha256 == Sha(bomBytes[3..]) && bom.ContentSha256 != bom.LiveSha256,
            "BOM file: content hash covers the BOM, the served-text hash does not (measured V8 transform)");
        var crlf = set.Files[LiveSourceAuthoritySet.Key("bank-web", "Web/wwwroot/js/a8-crlf.js")];
        log.Check(crlf.LiveSha256 == crlf.ContentSha256 && SyntheticTraceServer.A8Snapshot("bank-web", "Web/wwwroot/js/a8-crlf.js")!.Contains((byte)'\r'),
            "CRLF file: no line-ending normalization in the served-text hash");
        var latin = set.Files[LiveSourceAuthoritySet.Key("bank-web", "Web/wwwroot/js/a8-latin1.js")];
        log.Check(latin.LiveSha256 is null && latin.Flags.SequenceEqual(["FILE_NOT_UTF8"]), "invalid UTF-8 file: no served-text identity");
        log.Check(set.Files.Values.Where(item => item.Flags.Contains("URL_PATH_AMBIGUOUS")).Select(item => item.Repository + ":" + item.Path).OrderBy(item => item, StringComparer.Ordinal)
            .SequenceEqual(["bank-admin:Web/wwwroot/js/a8-shared.js", "bank-web:Admin/wwwroot/js/a8-twin.js", "bank-web:Web/wwwroot/js/a8-shared.js", "bank-web:Web/wwwroot/js/a8-twin.js"]),
            "every file whose URL path another file (any repository) can answer is ambiguous");
        void Refused(string name, string body, string reason, string? expected = null)
        {
            var parsed = Parse(body, expected);
            log.Check(!parsed.IsReady && parsed.Reason == reason, "set refused: " + name, parsed.Reason);
        }
        Refused("tampered without hash repair", liveBody.Replace(bankFile.LiveSha256!, new string('a', 64), StringComparison.Ordinal), "LIVE_SOURCE_SET_HASH_MISMATCH");
        Refused("another snapshot", liveBody, "LIVE_SOURCE_SNAPSHOT_MISMATCH", new string('0', 64));
        Refused("wrong schema", liveBody.Replace("trace.pilot.live-source-authority/1", "trace.pilot.live-source-authority/2", StringComparison.Ordinal), "LIVE_SOURCE_SET_MALFORMED");
        Refused("server state", "{\"reason\":\"LIVE_SOURCE_FILE_LIMIT\",\"schemaVersion\":\"trace.pilot.live-source-authority/1\",\"state\":\"LIMIT\"}", "LIVE_SOURCE_FILE_LIMIT");
        Refused("unknown contract", Body(setText.Replace("trace.a8.direct-served-utf8/1", "trace.a8.direct-served-any/1", StringComparison.Ordinal)), "LIVE_SOURCE_SET_MALFORMED");
        Refused("extra set key", Body(setText.Replace("{\"contract\"", "{\"a8Extra\":1,\"contract\"", StringComparison.Ordinal)), "LIVE_SOURCE_SET_MALFORMED");
        var records = liveDocument.RootElement.GetProperty("set").GetProperty("files").EnumerateArray().Select(item => item.GetRawText()).ToArray();
        string WithFiles(IEnumerable<string> files) => Body(setText[..(setText.IndexOf("\"files\":[", StringComparison.Ordinal) + 9)] + string.Join(",", files) +
            setText[setText.IndexOf("],\"snapshotSha256\"", StringComparison.Ordinal)..]);
        log.Check(Parse(WithFiles(records)).IsReady, "set rebuilt from its own records is still valid (test control)");
        Refused("unsorted files", WithFiles(records.Reverse()), "LIVE_SOURCE_FILE_MALFORMED");
        Refused("duplicate file", WithFiles(records.Append(records[^1])), "LIVE_SOURCE_FILE_MALFORMED");
        string Mutate(string record, string from, string to) => WithFiles(records.Select(item => item == record ? item.Replace(from, to, StringComparison.Ordinal) : item));
        var bankRecord = records.First(item => item.Contains("\"Web/wwwroot/js/a8-bank.js\"", StringComparison.Ordinal));
        Refused("unknown git status", Mutate(bankRecord, "TRACKED_MODIFIED", "HEAD_COMMIT"), "LIVE_SOURCE_FILE_MALFORMED");
        Refused("uppercase hash", Mutate(bankRecord, bankFile.ContentSha256, bankFile.ContentSha256.ToUpperInvariant()), "LIVE_SOURCE_FILE_MALFORMED");
        Refused("percent-encoded URL path", Mutate(bankRecord, "js/a8-bank.js\"", "js/a8%2Dbank.js\""), "LIVE_SOURCE_FILE_MALFORMED");
        Refused("dot-segment URL path", Mutate(bankRecord, "\"js/a8-bank.js\"", "\"js/../a8-bank.js\""), "LIVE_SOURCE_FILE_MALFORMED");
        Refused("unknown flag", Mutate(bankRecord, "\"flags\":[]", "\"flags\":[\"TRUSTED\"]"), "LIVE_SOURCE_FILE_MALFORMED");
        Refused("served-text hash on a non-UTF-8 file", WithFiles(records.Select(item => item.Contains("a8-latin1.js", StringComparison.Ordinal)
            ? item.Replace("\"liveSha256\":null", "\"liveSha256\":\"" + new string('c', 64) + "\"", StringComparison.Ordinal) : item)), "LIVE_SOURCE_FILE_MALFORMED");
        Refused("no served-text hash on a UTF-8 file", Mutate(bankRecord, "\"liveSha256\":\"" + bankFile.LiveSha256 + "\"", "\"liveSha256\":null"), "LIVE_SOURCE_FILE_MALFORMED");
        Refused("absolute or escaping source path", Mutate(bankRecord, "\"Web/wwwroot/js/a8-bank.js\"", "\"../Web/wwwroot/js/a8-bank.js\""), "LIVE_SOURCE_FILE_MALFORMED");
        var adminTwin = records.First(item => item.Contains("\"Admin/wwwroot/js/a8-twin.js\"", StringComparison.Ordinal));
        Refused("whole-set deletion: one duplicate owner removed", WithFiles(records.Where(item => item != adminTwin)), "LIVE_SOURCE_FILE_MALFORMED");
        Refused("ambiguity flag dropped from a duplicate owner", WithFiles(records.Select(item => item == adminTwin
            ? item.Replace("\"flags\":[\"URL_PATH_AMBIGUOUS\"]", "\"flags\":[]", StringComparison.Ordinal) : item)), "LIVE_SOURCE_FILE_MALFORMED");
        Refused("spurious ambiguity flag", Mutate(bankRecord, "\"flags\":[]", "\"flags\":[\"URL_PATH_AMBIGUOUS\"]"), "LIVE_SOURCE_FILE_MALFORMED");
        log.Check(LiveSourceAuthoritySet.Stopped("SOURCE_CHANGED_AFTER_SNAPSHOT").State == "TRACE_STOPPED" &&
            LiveSourceAuthoritySet.Stopped("<script>alert(1)</script>").Reason == "TRACE_SERVER_REFUSED", "a server stop keeps only a code-shaped reason");

        // ---------------------------------------------------------------- live source hash reader
        log.Section("[V127-A8 host] live source read: hash only, strict UTF-8, bounded");
        log.Check(LiveSourceVerifier.HashScriptSource("{\"scriptSource\":\"abc\"}") == new LiveSourceRead(null, Sha("abc")), "plain source hashed as UTF-8");
        const string turkish = "İşlem Geçmişini Göster\r\n€\U0001F600";
        log.Check(LiveSourceVerifier.HashScriptSource("{\"scriptSource\":" + JsonSerializer.Serialize(turkish) + "}").Sha256 == Sha(turkish),
            "escaped non-ASCII, CR and astral text hashed as its UTF-8 bytes");
        log.Check(LiveSourceVerifier.HashScriptSource("{\"scriptSource\":\"İş€\"}").Sha256 == Sha("İş€"), "unescaped non-ASCII text hashed as its UTF-8 bytes");
        log.Check(LiveSourceVerifier.HashScriptSource("{\"scriptSource\":\"a\rb\"}").Status == LiveSourceStatus.Transform, "malformed JSON (raw control character) refused");
        log.Check(LiveSourceVerifier.HashScriptSource("{\"bytecode\":\"x\",\"scriptSource\":\"a\\u0130b\"}").Sha256 == Sha("aİb"), "other properties are skipped");
        log.Check(LiveSourceVerifier.HashScriptSource("{\"scriptSource\":\"a\\ud800b\"}").Status == LiveSourceStatus.Transform, "a lone surrogate has no exact UTF-8 identity");
        log.Check(LiveSourceVerifier.HashScriptSource("{\"other\":\"a\"}").Status == LiveSourceStatus.ReadFailed, "missing scriptSource refused");
        log.Check(LiveSourceVerifier.HashScriptSource("{\"scriptSource\":\"a\",\"scriptSource\":\"b\"}").Status == LiveSourceStatus.ReadFailed, "duplicate scriptSource refused");
        log.Check(LiveSourceVerifier.HashScriptSource("{\"scriptSource\":1}").Status == LiveSourceStatus.ReadFailed, "non-string scriptSource refused");
        log.Check(LiveSourceVerifier.HashScriptSource("[\"scriptSource\"]").Status == LiveSourceStatus.ReadFailed, "non-object answer refused");
        log.Check(LiveSourceVerifier.HashScriptSource("{\"scriptSource\":\"" + new string('x', LiveSourceVerifier.MaxSourceBytes + 1) + "\"}").Status == LiveSourceStatus.Limit,
            "source above 8 MiB refused (bounded)");

        // ---------------------------------------------------------------- exact URL paths
        log.Section("[V127-A8 host] exact URL path: raw text, no decoding, no folding");
        log.Check(LiveSourceVerifier.ExactPath(Origin + "/js/a8-bank.js?v=1#x") == "/js/a8-bank.js", "query and fragment dropped");
        log.Check(LiveSourceVerifier.ExactPath(Origin + "/js/a8%2Dbank.js") is null, "percent escape is never decoded");
        log.Check(LiveSourceVerifier.ExactPath("blob:" + Origin + "/0b0c") is null && LiveSourceVerifier.ExactPath("data:text/javascript,1//js/a8-bank.js") is null &&
            LiveSourceVerifier.ExactPath("/js/a8-bank.js") is null, "blob:, data: and relative URLs have no exact path");
        log.Check(LiveSourceVerifier.ExactPath(Origin + "/JS/A8-Bank.js") == "/JS/A8-Bank.js", "case kept exactly");
        log.Check(LiveSourceVerifier.ExactPath(Origin + "?q=/js/a8-bank.js") is null, "a path inside the query is not a path");

        // ---------------------------------------------------------------- decisions
        log.Section("[V127-A8 host] catalog and decisions");
        var a6Body = SyntheticTraceServer.A8NetworkCausality();
        using var a6Document = JsonDocument.Parse(a6Body);
        var a6 = NetworkCausalitySet.Parse(a6Document.RootElement, snapshot);
        log.Check(a6.IsReady, "A6-format fixture set parses", a6.Reason);
        var bankSite = a6.Callsites.First(item => item.Repository == "bank-web" && item.Path == "Web/wwwroot/js/a8-bank.js");
        NetworkCausalityEvidence Network(params NetworkCallsite[] sites) => new("CONFIRMED", NetworkStatus.Confirmed, "arm", "doc:1",
            sites.Select((site, index) => new NetworkOperation("arm:" + (index + 1).ToString(CultureInfo.InvariantCulture), index + 1, 1, NetworkStatus.Confirmed, site.Id, site.Method, site.Route)).ToArray());
        NetworkCallsite Site(string path, string repository = "bank-web") => a6.Callsites.First(item => item.Repository == repository && item.Path == path);

        string Json(string id, string url, string hash, string frame = Frame, int context = 1, bool isDefault = true, bool module = false, bool sourceUrl = false,
            bool liveEdit = false, int line = 0, int column = 0, string? embedder = null, int length = 100) =>
            JsonSerializer.Serialize(new Dictionary<string, object?>
            {
                ["scriptId"] = id, ["url"] = url, ["hash"] = hash, ["executionContextId"] = context, ["startLine"] = line, ["startColumn"] = column,
                ["endLine"] = 1, ["endColumn"] = 0, ["length"] = length, ["isModule"] = module, ["hasSourceURL"] = sourceUrl, ["isLiveEdit"] = liveEdit,
                ["embedderName"] = embedder ?? url, ["sourceMapURL"] = "", ["scriptLanguage"] = "JavaScript", ["buildId"] = "",
                ["executionContextAuxData"] = new Dictionary<string, object?> { ["frameId"] = frame, ["isDefault"] = isDefault, ["type"] = isDefault ? "default" : "isolated" }
            });
        string MarkerJson(string id = "3", string frame = Frame, int context = 1) => Json(id, "", Marker, frame, context, embedder: "");

        var loader = "LOADER-1";
        var reads = new Dictionary<string, LiveSourceRead>(StringComparer.Ordinal);
        var readCount = 0;
        Action<string>? duringRead = null;
        LiveSourceVerifier NewVerifier()
        {
            var verifier = new LiveSourceVerifier(Marker);
            verifier.AttachForTest(Marker);
            verifier.FrameReaderForTest = _ => Task.FromResult<(string, string, string, string)?>((Frame, loader, Origin, Origin + "/a8.html"));
            verifier.ReaderForTest = (_, id) =>
            {
                readCount++;
                duringRead?.Invoke(id);
                return Task.FromResult(reads.TryGetValue(id, out var read) ? read : new LiveSourceRead(LiveSourceStatus.ReadFailed, null));
            };
            return verifier;
        }
        var bankHash = bankFile.LiveSha256!;
        async Task<LiveSourceAuthorityEvidence> Evaluate(LiveSourceVerifier verifier, NetworkCausalityEvidence? network = null, LiveSourceAuthoritySet? authority = null,
            DynamicDomEvidence? dom = null, NetworkCausalitySet? networkSet = null)
        {
            var window = await verifier.OpenAsync(null);
            return await verifier.EvaluateAsync(window, "arm", network ?? Network(bankSite), networkSet ?? a6, dom, authority ?? set);
        }
        async Task Expect(string name, LiveSourceVerifier verifier, string status, NetworkCausalityEvidence? network = null, LiveSourceAuthoritySet? authority = null,
            DynamicDomEvidence? dom = null, NetworkCausalitySet? networkSet = null)
        {
            var evidence = await Evaluate(verifier, network, authority, dom, networkSet);
            log.Check(evidence.Claims.Count > 0 && evidence.Claims.All(item => item.Status == status), name + " -> " + status,
                string.Join(",", evidence.Claims.Select(item => item.Status)) + "/" + evidence.Reason);
        }
        LiveSourceVerifier Bank(Action<LiveSourceVerifier>? more = null, string url = Origin + "/js/a8-bank.js", string? hash = null)
        {
            var verifier = NewVerifier();
            verifier.ScriptParsed(MarkerJson());
            verifier.ScriptParsed(Json("5", url, hash ?? bankHash));
            more?.Invoke(verifier);
            return verifier;
        }
        reads["5"] = new LiveSourceRead(null, bankHash);

        var positive = Bank();
        readCount = 0;
        var verified = await Evaluate(positive);
        log.Check(verified.State == "VERIFIED" && verified.Claims.Single().Status == LiveSourceStatus.Verified && verified.SourceReads == 1 && readCount == 1 &&
            verified.Claims.Single().ContentSha256 == bankFile.ContentSha256 && verified.Claims.Single().GitStatus == "TRACKED_MODIFIED",
            "exact external script with the approved text verifies after one current-source read");
        var identity = verified.Claims.Single().LiveScript;
        log.Check(identity is { Length: 32 } && identity != "5" && identity == positive.IdentityForTest(Frame, "5"), "live script identity is opaque and generation-scoped");
        var serialized = JsonSerializer.Serialize(verified);
        log.Check(!serialized.Contains("127.0.0.1", StringComparison.Ordinal) && !serialized.Contains("http", StringComparison.Ordinal) &&
            !serialized.Contains("\"5\"", StringComparison.Ordinal), "evidence carries no URL and no raw script id (only repository path, hashes, opaque identity)");

        await Expect("parse-time hash differs from the approved text", Bank(hash: new string('d', 64)), LiveSourceStatus.HashMismatch);
        readCount = 0;
        await Expect("parse-time mismatch is decided without reading the source", Bank(hash: new string('d', 64)), LiveSourceStatus.HashMismatch);
        log.Check(readCount == 0, "no live source read for a parse-time mismatch");
        // Live edit: V8 now runs other text than it reported at parse.
        var edited = Bank();
        reads["5"] = new LiveSourceRead(null, new string('e', 64));
        await Expect("current source differs from the parse-time report (live edit)", edited, LiveSourceStatus.LiveEdit);
        reads["5"] = new LiveSourceRead(null, bankHash);
        await Expect("a live-edited script stays tainted after it is restored (sticky)", edited, LiveSourceStatus.LiveEdit);
        await Expect("current source equals the parse report but not the approved text", Bank(hash: new string('d', 64)), LiveSourceStatus.HashMismatch);
        await Expect("isLiveEdit report for the script", Bank(v => v.ScriptParsed(Json("5", Origin + "/js/a8-bank.js", bankHash, liveEdit: true))), LiveSourceStatus.LiveEdit);
        await Expect("conflicting re-report of the same script id", Bank(v => v.ScriptParsed(Json("5", Origin + "/js/a8-bank.js", new string('f', 64)))), LiveSourceStatus.LiveEdit);
        await Expect("identical re-report (replay) is harmless", Bank(v => v.ScriptParsed(Json("5", Origin + "/js/a8-bank.js", bankHash))), LiveSourceStatus.Verified);
        await Expect("two external scripts at the exact path", Bank(v => v.ScriptParsed(Json("6", Origin + "/js/a8-bank.js?v=2", bankHash))), LiveSourceStatus.Ambiguous);
        await Expect("external plus an eval copy with the same sourceURL",
            Bank(v => v.ScriptParsed(Json("6", Origin + "/js/a8-bank.js", bankHash, sourceUrl: true, embedder: ""))), LiveSourceStatus.Ambiguous);
        LiveSourceVerifier Only(string json) { var verifier = NewVerifier(); verifier.ScriptParsed(MarkerJson()); verifier.ScriptParsed(json); return verifier; }
        await Expect("eval with the exact sourceURL only", Only(Json("6", Origin + "/js/a8-bank.js", bankHash, sourceUrl: true, embedder: "")), LiveSourceStatus.Dynamic);
        await Expect("new Function with a relative sourceURL", Only(Json("6", "/js/a8-bank.js", bankHash, sourceUrl: true, embedder: "")), LiveSourceStatus.Dynamic);
        await Expect("module script", Only(Json("6", Origin + "/js/a8-bank.js", bankHash, module: true)), LiveSourceStatus.KindUnsupported);
        await Expect("inline script at the path", Only(Json("6", Origin + "/js/a8-bank.js", bankHash, line: 3, column: 8)), LiveSourceStatus.KindUnsupported);
        await Expect("data: URL ending with the path", Only(Json("6", "data:text/javascript,1//js/a8-bank.js", bankHash)), LiveSourceStatus.KindUnsupported);
        await Expect("blob: URL", Only(Json("6", "blob:" + Origin + "/0b0c-1", bankHash)), LiveSourceStatus.NotObserved);
        await Expect("isolated world script at the path", Only(Json("6", Origin + "/js/a8-bank.js", bankHash, isDefault: false)), LiveSourceStatus.KindUnsupported);
        await Expect("script of another context in the frame", Only(Json("6", Origin + "/js/a8-bank.js", bankHash, context: 9)), LiveSourceStatus.Generation);
        await Expect("another origin", Only(Json("6", "http://localhost:5000/js/a8-bank.js", bankHash)), LiveSourceStatus.UrlMismatch);
        await Expect("path prefix (suffix only)", Only(Json("6", Origin + "/app/js/a8-bank.js", bankHash)), LiveSourceStatus.UrlMismatch);
        await Expect("case variant path", Only(Json("6", Origin + "/JS/A8-Bank.js", bankHash)), LiveSourceStatus.UrlMismatch);
        await Expect("percent-encoded path", Only(Json("6", Origin + "/js/a8%2Dbank.js", bankHash)), LiveSourceStatus.NotObserved);
        var framed = NewVerifier();
        framed.ScriptParsed(MarkerJson());
        framed.ScriptParsed(MarkerJson("40", "CHILDFRAME", 2));
        framed.ScriptParsed(Json("41", Origin + "/js/a8-bank.js", bankHash, "CHILDFRAME", 2));
        await Expect("identical script only in an iframe", framed, LiveSourceStatus.Frame);
        await Expect("nothing touches the path", Only(Json("6", Origin + "/js/other.js", bankHash)), LiveSourceStatus.NotObserved);
        var documentPath = NewVerifier();
        documentPath.FrameReaderForTest = _ => Task.FromResult<(string, string, string, string)?>((Frame, loader, Origin, Origin + "/js/a8-bank.js"));
        documentPath.ScriptParsed(MarkerJson());
        documentPath.ScriptParsed(Json("5", Origin + "/js/a8-bank.js", bankHash));
        await Expect("script at the document's own URL", documentPath, LiveSourceStatus.KindUnsupported);

        // Generation: every TRACE document-start report starts a new document, even with reused ids.
        var swapped = Bank();
        var oldWindow = await swapped.OpenAsync(null);
        swapped.ScriptParsed(MarkerJson());
        swapped.ScriptParsed(Json("5", Origin + "/js/a8-bank.js", bankHash));
        var stale = await swapped.EvaluateAsync(oldWindow, "arm", Network(bankSite), a6, null, set);
        log.Check(stale.Claims.Single().Status == LiveSourceStatus.Generation, "process swap with reused script and context ids: the old window is refused", stale.Reason);
        var fresh = await Evaluate(swapped);
        log.Check(fresh.Claims.Single().Status == LiveSourceStatus.Verified && fresh.Claims.Single().LiveScript != identity,
            "the new document verifies with a new live identity for the same raw id");
        // The window's document is checked before any candidate is chosen: an earlier document
        // without the script is a generation failure, not "script not observed".
        var earlier = NewVerifier();
        earlier.ScriptParsed(MarkerJson());
        var beforeWindow = await earlier.OpenAsync(null);
        earlier.ScriptParsed(MarkerJson());
        earlier.ScriptParsed(Json("5", Origin + "/js/a8-bank.js", bankHash));
        var beforeEvidence = await earlier.EvaluateAsync(beforeWindow, "arm", Network(bankSite), a6, null, set);
        log.Check(beforeEvidence.Claims.Single().Status == LiveSourceStatus.Generation && beforeEvidence.SourceReads == 0,
            "an arm window of an earlier document is refused before any candidate is chosen", beforeEvidence.Reason);
        var early = NewVerifier();
        early.ScriptParsed(Json("5", Origin + "/js/a8-bank.js", bankHash));
        early.ScriptParsed(MarkerJson());
        await Expect("a script reported before the document marker is not in the document", early, LiveSourceStatus.NotObserved);
        await Expect("no document marker: incomplete catalog", NoMarker(), LiveSourceStatus.Unavailable);
        LiveSourceVerifier NoMarker() { var verifier = NewVerifier(); verifier.ScriptParsed(Json("5", Origin + "/js/a8-bank.js", bankHash)); return verifier; }
        var moved = Bank();
        var movedWindow = await moved.OpenAsync(null);
        loader = "LOADER-2";
        var movedEvidence = await moved.EvaluateAsync(movedWindow, "arm", Network(bankSite), a6, null, set);
        loader = "LOADER-1";
        log.Check(movedEvidence.Claims.Single().Status == LiveSourceStatus.Generation, "loader changed between the arm and the read", movedEvidence.Reason);
        var unattached = new LiveSourceVerifier(Marker);
        await Expect("verifier not attached to a WebView", unattached, LiveSourceStatus.Unavailable);

        // Claims and authority.
        await Expect("A6 operation not confirmed", Bank(), LiveSourceStatus.ClaimRequired,
            network: new NetworkCausalityEvidence("UNVERIFIED", NetworkStatus.Receipt, "arm", "doc:1", [new NetworkOperation("arm:1", 1, 1, NetworkStatus.Receipt, null, null, null)]));
        var noClaim = await Evaluate(Bank(), network: new NetworkCausalityEvidence("UNVERIFIED", NetworkStatus.NoObservedOperation, "arm", "doc:1", []));
        log.Check(noClaim.Reason == LiveSourceStatus.NoClaim && noClaim.Claims.Count == 0 && noClaim.SourceReads == 0, "no predecessor claim: no A8 claim, no read");
        var notReady = LiveSourceAuthoritySet.Unavailable("LIVE_SOURCE_AUTHORITY_UNAVAILABLE");
        await Expect("served-source set unavailable", Bank(), LiveSourceStatus.SnapshotRequired, authority: notReady);
        var stoppedEvidence = await Evaluate(Bank(), authority: LiveSourceAuthoritySet.Stopped("SOURCE_CHANGED_AFTER_SNAPSHOT"));
        log.Check(stoppedEvidence.State == "TRACE_STOPPED" && stoppedEvidence.AuthorityReason == "SOURCE_CHANGED_AFTER_SNAPSHOT" &&
            stoppedEvidence.Claims.All(item => item.Status == LiveSourceStatus.SnapshotRequired), "server stop after source drift: TRACE_STOPPED, nothing verified");
        using (var forgedDocument = JsonDocument.Parse(ForgeA6(a6Body, bankFile.ContentSha256, new string('9', 64))))
        {
            var forged = NetworkCausalitySet.Parse(forgedDocument.RootElement, snapshot);
            await Expect("projection file hash forged (set hash repaired)", Bank(), LiveSourceStatus.AnchorMismatch, networkSet: forged,
                network: Network(forged.Callsites.First(item => item.Path == "Web/wwwroot/js/a8-bank.js")));
        }
        using (var otherSnapshot = JsonDocument.Parse(ForgeA6(a6Body, snapshot, new string('8', 64))))
        {
            var moved6 = NetworkCausalitySet.Parse(otherSnapshot.RootElement, new string('8', 64));
            await Expect("projection of another snapshot", Bank(), LiveSourceStatus.AnchorMismatch, networkSet: moved6,
                network: Network(moved6.Callsites.First(item => item.Path == "Web/wwwroot/js/a8-bank.js")));
        }
        await Expect("claim for a file absent from the authority set", Bank(), LiveSourceStatus.AnchorMismatch,
            authority: Parse(WithFiles(records.Where(item => item != bankRecord))));
        await Expect("invalid UTF-8 snapshot file", Only(Json("6", Origin + "/js/a8-latin1.js", new string('0', 64))), LiveSourceStatus.Transform,
            network: Network(Site("Web/wwwroot/js/a8-latin1.js")));
        await Expect("URL path owned by two files", Only(Json("6", Origin + "/js/a8-twin.js", set.Files[LiveSourceAuthoritySet.Key("bank-web", "Web/wwwroot/js/a8-twin.js")].LiveSha256!)),
            LiveSourceStatus.Ambiguous, network: Network(Site("Web/wwwroot/js/a8-twin.js")));
        await Expect("same path and bytes in another repository", Only(Json("6", Origin + "/js/a8-shared.js", new string('0', 64))), LiveSourceStatus.Ambiguous,
            network: Network(Site("Web/wwwroot/js/a8-shared.js", "bank-admin")));

        // A5 claims: origin and placement callsites of a CONFIRMED record only.
        var domBody = SyntheticTraceServer.A8DynamicDomOrigins();
        using var domDocument = JsonDocument.Parse(domBody);
        var domSet = DynamicDomOriginSet.Parse(domDocument.RootElement, snapshot);
        var create = domSet.Callsites.First(item => item.Operation == "CREATE_ELEMENT");
        var insert = domSet.Callsites.First(item => item.Operation == "APPEND_CHILD");
        var domFile = domSet.Files[create.File];
        DynamicDomEvidence Dom(string status, DynamicDomFile? file = null) => new("EVALUATED", null, "OK", null, [new DynamicDomRecord(0, "button", status, null, "NOT_PARSER", "CREATED",
            "CONFIRMED", "CREATE_ELEMENT", 1, create, file ?? domFile, [], 0, "CONFIRMED", null, "INSERTED", "APPEND_CHILD", 2, insert, file ?? domFile, snapshot, domSet.SetSha256,
            "doc:1", "node-1")]);
        var a5 = await Evaluate(Bank(), network: new NetworkCausalityEvidence("UNVERIFIED", NetworkStatus.NoObservedOperation, "arm", "doc:1", []), dom: Dom(DynamicDomStatus.Confirmed));
        log.Check(a5.Claims.Select(item => item.Kind).SequenceEqual(["A5_ORIGIN", "A5_PLACEMENT"]) && a5.Claims.All(item => item.Status == LiveSourceStatus.Verified) && a5.SourceReads == 1,
            "A5 origin and placement callsites verified with one read", string.Join(",", a5.Claims.Select(item => item.Kind + ":" + item.Status)));
        var a5Unverified = await Evaluate(Bank(), network: new NetworkCausalityEvidence("UNVERIFIED", NetworkStatus.NoObservedOperation, "arm", "doc:1", []),
            dom: Dom(DynamicDomStatus.Ambiguous));
        log.Check(a5Unverified.Claims.Count == 0 && a5Unverified.Reason == LiveSourceStatus.NoClaim, "an unconfirmed A5 record gives A8 nothing to check");
        var network = Network(bankSite);
        var before = JsonSerializer.Serialize(network);
        await Evaluate(Bank(), network: network);
        log.Check(JsonSerializer.Serialize(network) == before, "A8 never changes the predecessor evidence it reads");

        // Bounds.
        var sixtyFive = NewVerifier();
        sixtyFive.ScriptParsed(MarkerJson());
        var perfSites = new List<NetworkCallsite>();
        for (var index = 0; index <= LiveSourceVerifier.MaxReadsPerInteraction; index++)
        {
            var path = SyntheticTraceServer.A8PerfPath(index);
            var hash = set.Files[LiveSourceAuthoritySet.Key("bank-web", path)].LiveSha256!;
            sixtyFive.ScriptParsed(Json("p" + index.ToString(CultureInfo.InvariantCulture), Origin + "/" + path["Web/wwwroot/".Length..], hash));
            reads["p" + index.ToString(CultureInfo.InvariantCulture)] = new LiveSourceRead(null, hash);
            perfSites.Add(Site(path));
        }
        readCount = 0;
        var bounded = await Evaluate(sixtyFive, network: Network([.. perfSites]));
        log.Check(bounded.Claims.All(item => item.Status == LiveSourceStatus.Limit) && readCount == 0, "65 distinct scripts in one interaction: all LIMIT, nothing read");
        var sixtyFour = await Evaluate(sixtyFive, network: Network([.. perfSites.Take(LiveSourceVerifier.MaxReadsPerInteraction)]));
        log.Check(sixtyFour.Claims.All(item => item.Status == LiveSourceStatus.Verified) && sixtyFour.SourceReads == 64, "64 distinct scripts: all read and verified");
        await Expect("claims above the claim bound", Bank(), LiveSourceStatus.Limit, network: Network([.. Enumerable.Repeat(bankSite, LiveSourceVerifier.MaxClaims + 1)]));
        await Expect("script length above the read bound", LongScript(), LiveSourceStatus.Limit);
        LiveSourceVerifier LongScript()
        {
            var verifier = NewVerifier();
            verifier.ScriptParsed(MarkerJson());
            verifier.ScriptParsed(Json("5", Origin + "/js/a8-bank.js", bankHash, length: LiveSourceVerifier.MaxSourceBytes + 1));
            return verifier;
        }
        var overflow = NewVerifier();
        overflow.ScriptParsed(MarkerJson());
        for (var index = 0; index <= LiveSourceVerifier.MaxScriptsPerDocument; index++)
            overflow.ScriptParsed(Json("o" + index.ToString(CultureInfo.InvariantCulture), "/overflow/" + index.ToString(CultureInfo.InvariantCulture) + ".js", bankHash, sourceUrl: true, embedder: ""));
        overflow.ScriptParsed(Json("5", Origin + "/js/a8-bank.js", bankHash));
        await Expect("document catalog overflow", overflow, LiveSourceStatus.Limit);
        await Expect("document catalog overflow is sticky", overflow, LiveSourceStatus.Limit);
        overflow.ScriptParsed(MarkerJson("90"));
        overflow.ScriptParsed(Json("91", Origin + "/js/a8-bank.js", bankHash));
        reads["91"] = new LiveSourceRead(null, bankHash);
        await Expect("a new document has a fresh catalog", overflow, LiveSourceStatus.Verified);

        // Read outcomes and the window between the decision and the read.
        reads["5"] = new LiveSourceRead(LiveSourceStatus.ReadFailed, null);
        await Expect("current source unreadable", Bank(), LiveSourceStatus.ReadFailed);
        reads["5"] = new LiveSourceRead(LiveSourceStatus.Transform, null);
        await Expect("current source has no exact UTF-8 identity", Bank(), LiveSourceStatus.Transform);
        reads["5"] = new LiveSourceRead(null, bankHash);
        var racing = Bank();
        duringRead = _ => racing.ScriptParsed(Json("66", Origin + "/js/a8-bank.js", bankHash, sourceUrl: true, embedder: ""));
        await Expect("a competing eval copy appears while the source is read", racing, LiveSourceStatus.Ambiguous);
        var conflicted = Bank();
        duringRead = _ => conflicted.ScriptParsed(Json("5", Origin + "/js/a8-bank.js", new string('f', 64)));
        await Expect("a conflicting report arrives while the source is read", conflicted, LiveSourceStatus.LiveEdit);
        var renavigated = Bank();
        duringRead = _ => renavigated.ScriptParsed(MarkerJson("99"));
        await Expect("a new document starts while the source is read", renavigated, LiveSourceStatus.Generation);
        duringRead = null;
        await Expect("a pre-build source path (TypeScript) is never live source", Bank(), LiveSourceStatus.Transform,
            network: new NetworkCausalityEvidence("UNVERIFIED", NetworkStatus.NoObservedOperation, "arm", "doc:1", []),
            dom: Dom(DynamicDomStatus.Confirmed, domFile with { Path = "Web/src/a8-bank.ts" }));
    }

    /// <summary>Replaces a value throughout the A6-format set and repairs its whole-set hash (projection forgery).</summary>
    private static string ForgeA6(string body, string from, string to)
    {
        using var document = JsonDocument.Parse(body);
        var set = document.RootElement.GetProperty("set").GetRawText().Replace(from, to, StringComparison.Ordinal);
        return "{\"schemaVersion\":\"trace.pilot.network-causality/1\",\"set\":" + set + ",\"setSha256\":\"" + Sha(set) + "\",\"state\":\"READY\"}";
    }
}
