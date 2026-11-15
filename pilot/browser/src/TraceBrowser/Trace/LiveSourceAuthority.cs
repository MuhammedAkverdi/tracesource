using System.Buffers;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.RegularExpressions;
using Microsoft.Web.WebView2.Core;

namespace Trace.Browser.Trace;

/// <summary>V12.7-A8: live source authority statuses. A8 never changes an A1-A7 status.</summary>
internal static class LiveSourceStatus
{
    public const string Schema = "trace.a8.live-source-authority/1";
    public const string Contract = "trace.a8.direct-served-utf8/1";
    public const string Verified = "LIVE_SOURCE_AUTHORITY_VERIFIED";
    public const string NoClaim = "UNVERIFIED_LIVE_SOURCE_NO_CLAIM";
    public const string ClaimRequired = "UNVERIFIED_LIVE_SOURCE_CLAIM_REQUIRED";
    public const string SnapshotRequired = "UNVERIFIED_LIVE_SOURCE_SNAPSHOT_REQUIRED";
    public const string AnchorMismatch = "UNVERIFIED_LIVE_SOURCE_ANCHOR_MISMATCH";
    public const string NotObserved = "UNVERIFIED_LIVE_SOURCE_SCRIPT_NOT_OBSERVED";
    public const string Ambiguous = "UNVERIFIED_LIVE_SOURCE_SCRIPT_AMBIGUOUS";
    public const string HashMismatch = "UNVERIFIED_LIVE_SOURCE_HASH_MISMATCH";
    public const string UrlMismatch = "UNVERIFIED_LIVE_SOURCE_URL_MISMATCH";
    public const string Frame = "UNVERIFIED_LIVE_SOURCE_FRAME";
    public const string Generation = "UNVERIFIED_LIVE_SOURCE_DOCUMENT_GENERATION";
    public const string Dynamic = "UNVERIFIED_LIVE_SOURCE_DYNAMIC_SCRIPT";
    public const string Transform = "UNVERIFIED_LIVE_SOURCE_TRANSFORM_UNPROVEN";
    public const string KindUnsupported = "UNVERIFIED_LIVE_SOURCE_KIND_UNSUPPORTED";
    public const string Limit = "UNVERIFIED_LIVE_SOURCE_LIMIT";
    public const string Unavailable = "UNVERIFIED_LIVE_SOURCE_CDP_UNAVAILABLE";
    public const string LiveEdit = "UNVERIFIED_LIVE_SOURCE_LIVE_EDIT";
    public const string ReadFailed = "UNVERIFIED_LIVE_SOURCE_READ_FAILED";
    /// <summary>Server-rendered template (A3/A4) source: browser evidence cannot attest the deployed view file.</summary>
    public const string ServerTemplate = "UNVERIFIED_LIVE_SOURCE_SERVER_TEMPLATE_UNSUPPORTED";
    /// <summary>A2 records which native listener ran, not its source location: A8 has no callsite to check.</summary>
    public const string ListenerLocation = "UNVERIFIED_LIVE_SOURCE_A2_LISTENER_LOCATION_UNAVAILABLE";

    public static readonly IReadOnlySet<string> All = new HashSet<string>(StringComparer.Ordinal)
    {
        Verified, NoClaim, ClaimRequired, SnapshotRequired, AnchorMismatch, NotObserved, Ambiguous, HashMismatch, UrlMismatch, Frame,
        Generation, Dynamic, Transform, KindUnsupported, Limit, Unavailable, LiveEdit, ReadFailed
    };
}

internal sealed record LiveSourceFile(string Repository, string Path, string ContentSha256, string GitStatus, string? UrlPath, string? LiveSha256,
    IReadOnlyList<string> Flags);

/// <summary>
/// The server's served-source contract (trace.pilot.live-source-authority/1), built from
/// the pinned LOCAL_WORKTREE_SNAPSHOT manifest and its exact bytes. Validated whole:
/// exact keys, hashes, grammar, order, uniqueness and URL-path ownership.
/// </summary>
internal sealed class LiveSourceAuthoritySet
{
    public const string Schema = "trace.pilot.live-source-authority/1";
    public const int MaxFiles = 20000;
    public const int MaxBytes = 16 * 1024 * 1024 + 1024;
    private static readonly Regex Hex64 = new("^[a-f0-9]{64}$", RegexOptions.CultureInvariant);
    private static readonly Regex Code = new("^[A-Z][A-Z0-9_]{2,63}$", RegexOptions.CultureInvariant);
    private static readonly Regex RepoId = new("^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$", RegexOptions.CultureInvariant);
    private static readonly Regex UrlPathPattern = new("^[A-Za-z0-9_~-][A-Za-z0-9._~-]*(?:/[A-Za-z0-9_~-][A-Za-z0-9._~-]*)*$", RegexOptions.CultureInvariant);
    private static readonly HashSet<string> Flags = new(StringComparer.Ordinal) { "FILE_NOT_UTF8", "FILE_TOO_LARGE", "URL_PATH_AMBIGUOUS", "URL_PATH_UNMODELED" };
    private static readonly HashSet<string> GitStatuses = new(StringComparer.Ordinal) { "TRACKED_CLEAN", "TRACKED_MODIFIED", "TRACKED_STAGED", "UNTRACKED" };

    public string State { get; private init; } = "UNAVAILABLE";
    public string? Reason { get; private init; }
    public string? SnapshotSha256 { get; private init; }
    public string? SetSha256 { get; private init; }
    public IReadOnlyDictionary<string, LiveSourceFile> Files { get; private init; } = new Dictionary<string, LiveSourceFile>(StringComparer.Ordinal);
    public bool IsReady => State == "READY";

    public static string Key(string repository, string path) => repository + "\0" + path;
    public static LiveSourceAuthoritySet Unavailable(string reason) => new() { Reason = reason };
    /// <summary>The server refused with its pinned-authority stop (e.g. SOURCE_CHANGED_AFTER_SNAPSHOT).</summary>
    public static LiveSourceAuthoritySet Stopped(string? reason) =>
        new() { State = "TRACE_STOPPED", Reason = reason is not null && Code.IsMatch(reason) ? reason : "TRACE_SERVER_REFUSED" };

    public static LiveSourceAuthoritySet Parse(JsonElement root, string? expectedSnapshotSha256)
    {
        try
        {
            if (root.ValueKind != JsonValueKind.Object || root.GetProperty("schemaVersion").GetString() != Schema) return Unavailable("LIVE_SOURCE_SET_MALFORMED");
            if (root.GetProperty("state").GetString() != "READY")
                return Unavailable(root.TryGetProperty("reason", out var reason) && reason.GetString() is { } code && Code.IsMatch(code) ? code : "LIVE_SOURCE_SET_MALFORMED");
            if (Keys(root) != "schemaVersion,set,setSha256,state") return Unavailable("LIVE_SOURCE_SET_MALFORMED");
            var set = root.GetProperty("set");
            var claimed = root.GetProperty("setSha256").GetString();
            if (claimed is null || !Hex64.IsMatch(claimed) || claimed != Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(set.GetRawText()))))
                return Unavailable("LIVE_SOURCE_SET_HASH_MISMATCH");
            if (set.ValueKind != JsonValueKind.Object || Keys(set) != "contract,files,snapshotSha256" ||
                set.GetProperty("contract").GetString() != LiveSourceStatus.Contract) return Unavailable("LIVE_SOURCE_SET_MALFORMED");
            var snapshot = set.GetProperty("snapshotSha256").GetString();
            if (snapshot is null || !Hex64.IsMatch(snapshot) || snapshot != expectedSnapshotSha256) return Unavailable("LIVE_SOURCE_SNAPSHOT_MISMATCH");
            var files = set.GetProperty("files");
            if (files.ValueKind != JsonValueKind.Array) return Unavailable("LIVE_SOURCE_SET_MALFORMED");
            if (files.GetArrayLength() > MaxFiles) return Unavailable("LIVE_SOURCE_SET_LIMIT");
            var parsed = new Dictionary<string, LiveSourceFile>(StringComparer.Ordinal);
            var owners = new Dictionary<string, int>(StringComparer.Ordinal);
            string? previous = null;
            foreach (var item in files.EnumerateArray())
            {
                if (item.ValueKind != JsonValueKind.Object || Keys(item) != "contentSha256,file,flags,gitStatus,liveSha256,repoId,urlPath") return Unavailable("LIVE_SOURCE_FILE_MALFORMED");
                var repo = item.GetProperty("repoId").GetString() ?? "";
                var path = item.GetProperty("file").GetString() ?? "";
                var content = item.GetProperty("contentSha256").GetString() ?? "";
                var git = item.GetProperty("gitStatus").GetString() ?? "";
                var url = item.GetProperty("urlPath").ValueKind == JsonValueKind.Null ? null : item.GetProperty("urlPath").GetString();
                var live = item.GetProperty("liveSha256").ValueKind == JsonValueKind.Null ? null : item.GetProperty("liveSha256").GetString();
                var flagsElement = item.GetProperty("flags");
                if (flagsElement.ValueKind != JsonValueKind.Array) return Unavailable("LIVE_SOURCE_FILE_MALFORMED");
                var flags = flagsElement.EnumerateArray().Select(flag => flag.GetString() ?? "").ToArray();
                var key = Key(repo, path);
                if (!RepoId.IsMatch(repo) || !SafePath(path) || !Hex64.IsMatch(content) || !GitStatuses.Contains(git) ||
                    (url is not null && (!UrlPathPattern.IsMatch(url) || url.Split('/').Any(part => part is "." or ".."))) ||
                    (live is not null && !Hex64.IsMatch(live)) || !flags.All(Flags.Contains) || flags.Distinct(StringComparer.Ordinal).Count() != flags.Length ||
                    !flags.SequenceEqual(flags.OrderBy(flag => flag, StringComparer.Ordinal)) ||
                    (live is null) != flags.Contains("FILE_NOT_UTF8") || (url is null && flags.Contains("URL_PATH_AMBIGUOUS")) ||
                    (previous is not null && string.CompareOrdinal(previous, key) >= 0))
                    return Unavailable("LIVE_SOURCE_FILE_MALFORMED");
                previous = key;
                parsed[key] = new LiveSourceFile(repo, path, content, git, url, live, flags);
                if (url is not null) owners[url.ToLowerInvariant()] = owners.GetValueOrDefault(url.ToLowerInvariant()) + 1;
            }
            // Whole-set ownership is re-derived here: a record may not claim a unique URL
            // path that another record of the same authority set can also answer.
            foreach (var file in parsed.Values)
                if (file.UrlPath is { } url && (owners[url.ToLowerInvariant()] > 1) != file.Flags.Contains("URL_PATH_AMBIGUOUS"))
                    return Unavailable("LIVE_SOURCE_FILE_MALFORMED");
            return new LiveSourceAuthoritySet { State = "READY", SnapshotSha256 = snapshot, SetSha256 = claimed, Files = parsed };
        }
        catch (Exception error) when (error is JsonException or InvalidOperationException or KeyNotFoundException or FormatException)
        {
            return Unavailable("LIVE_SOURCE_SET_MALFORMED");
        }
    }

    private static string Keys(JsonElement element) =>
        string.Join(',', element.EnumerateObject().Select(property => property.Name).OrderBy(name => name, StringComparer.Ordinal));

    private static bool SafePath(string path) =>
        path.Length is > 0 and <= 1024 && path.EndsWith(".js", StringComparison.OrdinalIgnoreCase) && !path.StartsWith('/') && !path.Contains('\\') &&
        !path.Contains(':') && path.Split('/').All(part => part.Length > 0 && part is not "." and not "..");
}

/// <summary>One claim A8 checks: the exact source artifact of a predecessor-confirmed callsite.</summary>
internal sealed record LiveSourceClaim(string Kind, string ClaimId, string? CallsiteId, string? Repository, string? Path, string? ContentSha256,
    string? GitStatus, string? LiveSha256, string? LiveScript, string Status);

internal sealed record LiveSourceAuthorityEvidence(string State, string Reason, string? InteractionId, string? DocumentGeneration,
    string? SnapshotSha256, string? AuthorityReason, int SourceReads, IReadOnlyList<LiveSourceClaim> Claims)
{
    public string Schema => LiveSourceStatus.Schema;
    public int VerifiedCount => Claims.Count(item => item.Status == LiveSourceStatus.Verified);
    public static LiveSourceAuthorityEvidence Unavailable(string reason) => new("UNVERIFIED", reason, null, null, null, null, 0, []);
}

/// <summary>Result of one host read of the live V8 source: a hash only, never the text.</summary>
internal readonly record struct LiveSourceRead(string? Status, string? Sha256);

/// <summary>
/// One Debugger.scriptParsed report, reduced at receipt. The URL is never stored:
/// the exact pathname (query dropped) survives only as a keyed digest, the origin as
/// a keyed digest, and every '/'-suffix of the lowercased URL as a keyed digest used
/// to find competing scripts that could also carry an analyzed URL path.
/// </summary>
internal sealed class LiveScript
{
    public required long Sequence { get; init; }
    public required string ScriptId { get; init; }
    public required string? FrameId { get; init; }
    public required int ContextId { get; init; }
    public required bool IsDefault { get; init; }
    public required string Hash { get; init; }
    public required int Length { get; init; }
    /// <summary>EXTERNAL, INLINE, MODULE, DYNAMIC or OTHER (blob:, data: or another scheme).</summary>
    public required string Kind { get; init; }
    public required string? OriginDigest { get; init; }
    public required string? ExactPathDigest { get; init; }
    public required HashSet<string> SuffixDigests { get; init; }
    /// <summary>Sticky: a conflicting re-report, a live-edit report or an observed change of the current source.</summary>
    public string? Taint { get; set; }
}

/// <summary>
/// The scripts of one frame's document, from the TRACE document-start script onward.
/// Every document TRACE can arm receives that host-known script first (A1/A2), so a
/// generation begins exactly at its scriptParsed report. Script and context ids are
/// not generation identities: a cross-process navigation reuses both.
/// </summary>
internal sealed class LiveGeneration
{
    public required long Number { get; init; }
    public required string FrameId { get; init; }
    public required int ContextId { get; init; }
    public required string MarkerScriptId { get; init; }
    public Dictionary<string, LiveScript> Scripts { get; } = new(StringComparer.Ordinal);
    public bool Overflow { get; set; }
}

internal sealed class LiveSourceWindow
{
    internal CoreWebView2? Core { get; init; }
    internal string? Failure { get; set; }
    internal string? MainFrameId { get; set; }
    internal string? LoaderId { get; set; }
    internal string? OriginDigest { get; set; }
    internal string? DocumentPathDigest { get; set; }
    internal LiveGeneration? Generation { get; set; }
}

/// <summary>
/// V12.7-A8 live source authority. For a claim some predecessor CONFIRMED at an exact
/// analyzed callsite, A8 decides whether the live V8 script containing that callsite
/// has exactly the text the pinned snapshot file yields under the served-source
/// contract. Its only browser input is its own host Debugger.scriptParsed receiver and
/// host Debugger.getScriptSource reads; its only source authority is the server's set
/// derived from the pinned snapshot manifest (never an A3-A7 projection's hash).
/// </summary>
internal sealed class LiveSourceVerifier
{
    public const int MaxScriptsPerDocument = 20000;
    public const int MaxScripts = 200000;
    public const int MaxClaims = 4096;
    public const int MaxReadsPerInteraction = 64;
    public const int MaxSourceBytes = 8 * 1024 * 1024;
    public const int MaxSuffixSegments = 32;
    private static readonly Regex Hex64 = new("^[a-f0-9]{64}$", RegexOptions.CultureInvariant);
    private static readonly UTF8Encoding StrictUtf8 = new(encoderShouldEmitUTF8Identifier: false, throwOnInvalidBytes: true);
    private readonly object _gate = new();
    private readonly byte[] _key = RandomNumberGenerator.GetBytes(32);
    private readonly Dictionary<string, LiveGeneration> _current = new(StringComparer.Ordinal);
    private CoreWebView2? _core;
    private string? _failure;
    private long _sequence;
    private long _generations;
    private int _retained;

    public LiveSourceVerifier(string? traceScriptSha256 = null) => TraceScriptSha256 = traceScriptSha256;

    /// <summary>SHA-256 of TRACE's document-start text (V8 hashes the UTF-8 source text).</summary>
    public string? TraceScriptSha256 { get; private set; }
    public string? Failure { get { lock (_gate) return _failure; } }
    public string State { get { lock (_gate) return _failure is null && _core is not null && TraceScriptSha256 is not null ? "READY" : "UNAVAILABLE"; } }

    /// <summary>Host-only source reader; tests substitute the V8 read, never the decision.</summary>
    internal Func<CoreWebView2?, string, Task<LiveSourceRead>>? ReaderForTest { get; set; }
    /// <summary>Host-only frame reader; tests substitute Page.getFrameTree.</summary>
    internal Func<CoreWebView2?, Task<(string Id, string Loader, string Origin, string Url)?>>? FrameReaderForTest { get; set; }

    public async Task<bool> AttachAsync(CoreWebView2 core)
    {
        if (TraceScriptSha256 is null && EventRegistrationController.InjectedScript() is { } injected)
            TraceScriptSha256 = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(injected)));
        lock (_gate)
        {
            if (_core is not null)
            {
                if (ReferenceEquals(_core, core)) return _failure is null;
                _failure ??= "LIVE_SOURCE_WEBVIEW_MISMATCH";
                return false;
            }
            _core = core;
            if (TraceScriptSha256 is null) _failure ??= "LIVE_SOURCE_TRACE_SCRIPT_UNKNOWN";
        }
        try
        {
            core.GetDevToolsProtocolEventReceiver("Debugger.scriptParsed").DevToolsProtocolEventReceived += (_, args) => OnScript(args.ParameterObjectAsJson);
            // Idempotent with the A5/A6/A7 receivers: A8 never disables the Debugger and sets no breakpoint.
            await core.CallDevToolsProtocolMethodAsync("Debugger.enable", "{}").ConfigureAwait(true);
        }
        catch (Exception error) when (error is System.Runtime.InteropServices.COMException or InvalidOperationException or ArgumentException or ObjectDisposedException)
        {
            lock (_gate) _failure ??= "LIVE_SOURCE_ATTACH_FAILED";
        }
        lock (_gate) return _failure is null;
    }

    /// <summary>Test-only attach: binds the verifier to no WebView (host suite).</summary>
    internal void AttachForTest(string traceScriptSha256)
    {
        TraceScriptSha256 = traceScriptSha256;
        lock (_gate) _core = null;
    }

    /// <summary>Records the document this arm belongs to. Being inside the window proves nothing.</summary>
    public async Task<LiveSourceWindow> OpenAsync(CoreWebView2? core)
    {
        var window = new LiveSourceWindow { Core = core };
        lock (_gate)
        {
            if (_failure is not null || TraceScriptSha256 is null) window.Failure = LiveSourceStatus.Unavailable;
            else if (FrameReaderForTest is null && (_core is null || !ReferenceEquals(_core, core)))
            {
                window.Failure = LiveSourceStatus.Unavailable;
                if (_core is not null) _failure ??= "LIVE_SOURCE_WEBVIEW_MISMATCH";
            }
        }
        if (window.Failure is not null) return window;
        var frame = await MainFrameAsync(core).ConfigureAwait(true);
        lock (_gate)
        {
            if (frame is null) { window.Failure = LiveSourceStatus.Unavailable; return window; }
            window.MainFrameId = frame.Value.Id;
            window.LoaderId = frame.Value.Loader;
            window.OriginDigest = Digest("a8o\0", frame.Value.Origin.ToLowerInvariant());
            window.DocumentPathDigest = ExactPath(frame.Value.Url) is { } path ? Digest("a8x\0", path) : null;
            // A document whose TRACE document-start script was never reported (A8 attached
            // after it was parsed) has no complete script catalog: never evaluated.
            window.Generation = _current.GetValueOrDefault(frame.Value.Id);
            if (window.Generation is null) window.Failure = LiveSourceStatus.Unavailable;
        }
        return window;
    }

    private async Task<(string Id, string Loader, string Origin, string Url)?> MainFrameAsync(CoreWebView2? core)
    {
        if (FrameReaderForTest is { } reader) return await reader(core).ConfigureAwait(true);
        if (core is null) return null;
        try
        {
            var raw = await core.CallDevToolsProtocolMethodAsync("Page.getFrameTree", "{}").ConfigureAwait(true);
            using var document = JsonDocument.Parse(raw);
            var frame = document.RootElement.GetProperty("frameTree").GetProperty("frame");
            var id = frame.GetProperty("id").GetString();
            var loader = frame.GetProperty("loaderId").GetString();
            var origin = frame.GetProperty("securityOrigin").GetString();
            var url = frame.GetProperty("url").GetString();
            if (string.IsNullOrEmpty(id) || string.IsNullOrEmpty(loader) || string.IsNullOrEmpty(origin) || url is null) return null;
            return (id, loader, origin, url);
        }
        catch (Exception error) when (error is JsonException or KeyNotFoundException or InvalidOperationException or System.Runtime.InteropServices.COMException or ArgumentException or ObjectDisposedException)
        {
            return null;
        }
    }

    internal string Digest(string prefix, string value) =>
        Convert.ToHexStringLower(HMACSHA256.HashData(_key, Encoding.UTF8.GetBytes(prefix + value)));

    /// <summary>
    /// The exact pathname of an absolute http(s) URL, taken from the URL text itself
    /// (no percent-decoding, no dot-segment or case folding). A path with an escape or
    /// a backslash is not exact: the server could map it to another file.
    /// </summary>
    internal static string? ExactPath(string url)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var parsed) || parsed.Scheme is not ("http" or "https")) return null;
        var authority = url.IndexOf("://", StringComparison.Ordinal);
        if (authority < 0) return null;
        var start = url.IndexOfAny(['/', '?', '#'], authority + 3);
        if (start < 0 || url[start] != '/') return null;
        var end = url.IndexOfAny(['?', '#'], start);
        var path = end < 0 ? url[start..] : url[start..end];
        return path.Contains('%') || path.Contains('\\') ? null : path;
    }

    private void OnScript(string json)
    {
        try { ScriptParsed(json); }
        catch (Exception error) when (error is JsonException or KeyNotFoundException or InvalidOperationException or FormatException)
        {
            lock (_gate) _failure ??= "LIVE_SOURCE_SCRIPT_REPORT_UNREADABLE";
        }
    }

    /// <summary>Reduces one scriptParsed report. Public to the host suite, which feeds exact CDP-shaped JSON.</summary>
    internal void ScriptParsed(string json)
    {
        using var document = JsonDocument.Parse(json);
        var root = document.RootElement;
        var id = root.GetProperty("scriptId").GetString() ?? "";
        var hash = root.GetProperty("hash").GetString() ?? "";
        var url = root.TryGetProperty("url", out var u) && u.ValueKind == JsonValueKind.String ? u.GetString() ?? "" : "";
        var context = root.GetProperty("executionContextId").GetInt32();
        string? frame = null;
        var isDefault = false;
        if (root.TryGetProperty("executionContextAuxData", out var aux) && aux.ValueKind == JsonValueKind.Object)
        {
            if (aux.TryGetProperty("frameId", out var f) && f.ValueKind == JsonValueKind.String) frame = f.GetString();
            isDefault = aux.TryGetProperty("isDefault", out var d) && d.ValueKind == JsonValueKind.True;
        }
        bool Flag(string name) => root.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.True;
        int Int(string name) => root.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.Number ? value.GetInt32() : -1;
        var embedder = root.TryGetProperty("embedderName", out var e) && e.ValueKind == JsonValueKind.String ? e.GetString() ?? "" : "";
        var hasSourceUrl = Flag("hasSourceURL");
        var liveEdit = Flag("isLiveEdit");
        if (id.Length == 0 || id.Length > 64 || !Hex64.IsMatch(hash)) throw new FormatException();
        lock (_gate)
        {
            var sequence = ++_sequence;
            // A new document of a frame begins with TRACE's own document-start script. Every
            // such report starts a new generation, even with the same script and context id:
            // a cross-process navigation reuses both (measured), and Debugger.enable replays
            // only on the session's first enable, so a repeat is never silently merged.
            if (frame is not null && isDefault && url.Length == 0 && !hasSourceUrl && hash == TraceScriptSha256)
            {
                if (_current.TryGetValue(frame, out var existing)) _retained -= existing.Scripts.Count;
                _current[frame] = new LiveGeneration { Number = ++_generations, FrameId = frame, ContextId = context, MarkerScriptId = id };
                return;
            }
            // A script without a URL can carry no analyzed URL path; it is never a candidate or competitor.
            if (url.Length == 0 || frame is null || !_current.TryGetValue(frame, out var generation)) return;
            if (generation.Scripts.TryGetValue(id, out var known))
            {
                // Same id re-reported: identical replay is harmless; anything else taints it for good.
                if (known.Hash != hash || known.ContextId != context || liveEdit) known.Taint ??= "LIVE_SOURCE_SCRIPT_REPORT_CONFLICT";
                return;
            }
            if (generation.Overflow) return;
            if (generation.Scripts.Count >= MaxScriptsPerDocument) { generation.Overflow = true; return; }
            if (_retained >= MaxScripts) { _failure ??= "LIVE_SOURCE_SCRIPT_LIMIT"; return; }
            var exact = ExactPath(url);
            var absolute = Uri.TryCreate(url, UriKind.Absolute, out var parsed);
            var web = absolute && parsed!.Scheme is "http" or "https";
            var kind = liveEdit || hasSourceUrl || embedder.Length == 0 || !absolute ? "DYNAMIC"
                : !web ? "OTHER"
                : Flag("isModule") ? "MODULE"
                : embedder != url || Int("startLine") != 0 || Int("startColumn") != 0 ? "INLINE"
                : "EXTERNAL";
            generation.Scripts[id] = new LiveScript
            {
                Sequence = sequence, ScriptId = id, FrameId = frame, ContextId = context, IsDefault = isDefault, Hash = hash,
                Length = Int("length"), Kind = kind,
                OriginDigest = web ? Digest("a8o\0", parsed!.GetLeftPart(UriPartial.Authority).ToLowerInvariant()) : null,
                ExactPathDigest = web && exact is not null ? Digest("a8x\0", exact) : null,
                SuffixDigests = Suffixes(url), Taint = liveEdit ? "LIVE_SOURCE_LIVE_EDIT_REPORTED" : null
            };
            _retained++;
        }
    }

    /// <summary>Keyed digests of every '/'-suffix of the URL (query/fragment dropped, lowercased), last segments first.</summary>
    private HashSet<string> Suffixes(string url)
    {
        var cut = url.IndexOfAny(['?', '#']);
        var text = (cut < 0 ? url : url[..cut]).ToLowerInvariant();
        var result = new HashSet<string>(StringComparer.Ordinal);
        var end = text.Length;
        for (var count = 0; count < MaxSuffixSegments; count++)
        {
            var slash = text.LastIndexOf('/', end - 1 < 0 ? 0 : end - 1);
            if (slash < 0 || end == 0) break;
            result.Add(Digest("a8p\0", text[slash..])[..32]);
            end = slash;
        }
        return result;
    }

    internal string SuffixDigest(string urlPath) => Digest("a8p\0", "/" + urlPath.ToLowerInvariant())[..32];

    /// <summary>The exported opaque live script identity: generation-scoped, never the raw scriptId.</summary>
    internal string ScriptIdentity(LiveGeneration generation, string scriptId) =>
        Digest("a8s\0", generation.Number.ToString(CultureInfo.InvariantCulture) + "\0" + scriptId)[..32];

    /// <summary>Test oracle only: the exported identity of a raw scriptId in the current document of a frame.</summary>
    internal string? IdentityForTest(string frameId, string scriptId)
    {
        lock (_gate) return _current.TryGetValue(frameId, out var generation) ? ScriptIdentity(generation, scriptId) : null;
    }

    private sealed record ClaimInput(string Kind, string ClaimId, string? CallsiteId, string? Repository, string? Path, string? FileSha256,
        string? SnapshotSha256, bool Confirmed);
    private sealed record Decision(ClaimInput Input, string Status, LiveSourceFile? File, LiveScript? Script);

    /// <summary>
    /// Claims come only from predecessor evidence that names one exact analyzed callsite:
    /// A6 CONFIRMED operations and A5 CONFIRMED records. A2 records the native listener
    /// that ran, not its source location; A3/A4 templates are server-rendered.
    /// </summary>
    private static List<ClaimInput> Claims(NetworkCausalityEvidence? network, NetworkCausalitySet? networkSet, DynamicDomEvidence? dom)
    {
        var claims = new List<ClaimInput>();
        var sites = networkSet?.IsReady == true ? networkSet.Callsites.ToDictionary(item => item.Id, StringComparer.Ordinal) : [];
        foreach (var operation in (network?.Operations ?? []).OrderBy(item => item.Sequence))
        {
            if (operation.Status != NetworkStatus.Confirmed || operation.CallsiteId is null)
            {
                claims.Add(new ClaimInput("A6_OPERATION", operation.OperationId, null, null, null, null, null, false));
                continue;
            }
            var site = sites.GetValueOrDefault(operation.CallsiteId);
            claims.Add(new ClaimInput("A6_OPERATION", operation.OperationId, operation.CallsiteId, site?.Repository, site?.Path, site?.FileSha256,
                networkSet?.SnapshotSha256, true));
        }
        foreach (var record in dom?.Records ?? [])
        {
            if (record.Status != DynamicDomStatus.Confirmed) continue;
            foreach (var (role, callsite, file) in new[] { ("origin", record.OriginCallsite, record.OriginFile), ("placement", record.PlacementCallsite, record.PlacementFile) })
            {
                if (callsite is null) continue;
                claims.Add(new ClaimInput("A5_" + role.ToUpperInvariant(), record.RuntimeNodeIdentity + ":" + role, callsite.Id, file?.RepositoryId, file?.Path,
                    file?.FileSha256, record.RepositorySnapshotSha256, file is not null));
            }
        }
        return claims;
    }

    /// <summary>
    /// Decides every claim of one interaction, near its execution: after the A2 seal and
    /// the A5/A6/A7 decisions, against a set fetched after the interaction (the server
    /// re-proves the pinned snapshot for that request) and the current V8 source.
    /// </summary>
    public async Task<LiveSourceAuthorityEvidence> EvaluateAsync(LiveSourceWindow? window, string? interactionId, NetworkCausalityEvidence? network,
        NetworkCausalitySet? networkSet, DynamicDomEvidence? dom, LiveSourceAuthoritySet? set)
    {
        var inputs = Claims(network, networkSet, dom);
        if (inputs.Count == 0)
            return new LiveSourceAuthorityEvidence("UNVERIFIED", LiveSourceStatus.NoClaim, interactionId, null, set?.SnapshotSha256, null, 0, []);
        string? failure;
        string? generationId = null;
        lock (_gate)
        {
            failure = inputs.Count > MaxClaims ? LiveSourceStatus.Limit
                : window is null || window.Failure is not null || _failure is not null
                    ? (_failure == "LIVE_SOURCE_SCRIPT_LIMIT" ? LiveSourceStatus.Limit : LiveSourceStatus.Unavailable)
                : window.Generation is null || !ReferenceEquals(_current.GetValueOrDefault(window.MainFrameId!), window.Generation) ? LiveSourceStatus.Generation
                : window.Generation.Overflow ? LiveSourceStatus.Limit
                : set is null || !set.IsReady ? LiveSourceStatus.SnapshotRequired : null;
            if (window?.Generation is { } g) generationId = Digest("a8g\0", g.Number.ToString(CultureInfo.InvariantCulture) + "\0" + window.LoaderId)[..32];
        }
        var stopped = set?.State == "TRACE_STOPPED";
        var results = new Decision[inputs.Count];
        var reads = new Dictionary<string, (LiveScript Script, List<int> Claims)>(StringComparer.Ordinal);
        for (var i = 0; i < inputs.Count; i++)
        {
            var input = inputs[i];
            if (!input.Confirmed) { results[i] = new Decision(input, LiveSourceStatus.ClaimRequired, null, null); continue; }
            if (failure is not null) { results[i] = new Decision(input, failure, null, null); continue; }
            var (status, file, script) = Decide(window!, input, set!);
            results[i] = new Decision(input, status, file, script);
            if (status == LiveSourceStatus.Verified)
            {
                if (!reads.TryGetValue(script!.ScriptId, out var entry)) reads[script.ScriptId] = entry = (script, []);
                entry.Claims.Add(i);
            }
        }
        if (reads.Count > MaxReadsPerInteraction)
        {
            foreach (var entry in reads.Values) foreach (var index in entry.Claims) results[index] = results[index] with { Status = LiveSourceStatus.Limit };
            reads.Clear();
        }
        // The current V8 source of each candidate, read once, hashed and discarded.
        foreach (var (script, claims) in reads.Values)
        {
            string status;
            if (script.Length < 0 || script.Length > MaxSourceBytes) status = LiveSourceStatus.Limit;
            else
            {
                var read = ReaderForTest is { } reader ? await reader(window!.Core, script.ScriptId).ConfigureAwait(true)
                    : await ReadSourceAsync(window!.Core, script.ScriptId).ConfigureAwait(true);
                lock (_gate)
                {
                    if (read.Status is not null) status = read.Status;
                    else if (read.Sha256 != script.Hash)
                    {
                        // V8 now runs other text than it reported at parse: never trusted again.
                        script.Taint ??= "LIVE_SOURCE_CURRENT_SOURCE_CHANGED";
                        status = LiveSourceStatus.LiveEdit;
                    }
                    else if (script.Taint is not null) status = LiveSourceStatus.LiveEdit;
                    else status = read.Sha256 == results[claims[0]].File!.LiveSha256 ? LiveSourceStatus.Verified : LiveSourceStatus.HashMismatch;
                }
            }
            foreach (var index in claims) results[index] = results[index] with { Status = status };
        }
        // The document must be the one the arm was bound to, before and after the reads.
        if (reads.Count > 0)
        {
            var frame = await MainFrameAsync(window!.Core).ConfigureAwait(true);
            lock (_gate)
            {
                if (frame is null || frame.Value.Id != window.MainFrameId || frame.Value.Loader != window.LoaderId ||
                    !ReferenceEquals(_current.GetValueOrDefault(window.MainFrameId!), window.Generation) || _failure is not null)
                    for (var i = 0; i < results.Length; i++)
                        if (results[i].Status == LiveSourceStatus.Verified) results[i] = results[i] with { Status = LiveSourceStatus.Generation };
                // A taint raised while reading (a conflicting report) also withdraws the claim.
                for (var i = 0; i < results.Length; i++)
                    if (results[i].Status == LiveSourceStatus.Verified && results[i].Script!.Taint is not null) results[i] = results[i] with { Status = LiveSourceStatus.LiveEdit };
            }
            // The candidate universe may have grown while reading (e.g. an eval copy with the same
            // sourceURL): the exact decision is repeated and must name the same sole script.
            for (var i = 0; i < results.Length; i++)
            {
                if (results[i].Status != LiveSourceStatus.Verified) continue;
                var again = Decide(window!, results[i].Input, set!);
                if (again.Status != LiveSourceStatus.Verified || !ReferenceEquals(again.Script, results[i].Script))
                    results[i] = results[i] with { Status = again.Status == LiveSourceStatus.Verified ? LiveSourceStatus.Ambiguous : again.Status };
            }
        }
        var claimsOut = results.Select(item => new LiveSourceClaim(item.Input.Kind, item.Input.ClaimId, item.Input.CallsiteId,
            item.File?.Repository ?? item.Input.Repository, item.File?.Path ?? item.Input.Path, item.File?.ContentSha256,
            item.File?.GitStatus, item.Status == LiveSourceStatus.Verified ? item.File!.LiveSha256 : null,
            item.Status == LiveSourceStatus.Verified ? ScriptIdentity(window!.Generation!, item.Script!.ScriptId) : null, item.Status)).ToArray();
        var verified = claimsOut.Any(item => item.Status == LiveSourceStatus.Verified);
        return new LiveSourceAuthorityEvidence(stopped ? "TRACE_STOPPED" : verified ? "VERIFIED" : "UNVERIFIED",
            claimsOut.FirstOrDefault(item => item.Status != LiveSourceStatus.Verified)?.Status ?? LiveSourceStatus.Verified,
            interactionId, generationId, set?.IsReady == true ? set.SnapshotSha256 : null, set?.IsReady == true ? null : set?.Reason ?? "LIVE_SOURCE_AUTHORITY_UNAVAILABLE",
            reads.Count, claimsOut);
    }

    /// <summary>
    /// Snapshot authority first (exact anchor), then the one live script that can own
    /// the analyzed URL path in this document. The parse-time hash is a first check
    /// only; the verdict is decided on the current source read afterwards.
    /// </summary>
    private (string Status, LiveSourceFile? File, LiveScript? Script) Decide(LiveSourceWindow window, ClaimInput input, LiveSourceAuthoritySet set)
    {
        // A pre-build source (TypeScript, JSX, ...) is never the text V8 runs: no deterministic build provenance is proven.
        if (input.Path is not null && !input.Path.EndsWith(".js", StringComparison.OrdinalIgnoreCase)) return (LiveSourceStatus.Transform, null, null);
        if (input.Repository is null || input.Path is null || input.FileSha256 is null || input.SnapshotSha256 != set.SnapshotSha256 ||
            !set.Files.TryGetValue(LiveSourceAuthoritySet.Key(input.Repository, input.Path), out var file) || file.ContentSha256 != input.FileSha256)
            return (LiveSourceStatus.AnchorMismatch, null, null);
        if (file.Flags.Contains("FILE_NOT_UTF8") || file.LiveSha256 is null) return (LiveSourceStatus.Transform, file, null);
        if (file.Flags.Contains("FILE_TOO_LARGE")) return (LiveSourceStatus.Limit, file, null);
        if (file.Flags.Contains("URL_PATH_AMBIGUOUS")) return (LiveSourceStatus.Ambiguous, file, null);
        if (file.UrlPath is null) return (file.Flags.Contains("URL_PATH_UNMODELED") ? LiveSourceStatus.UrlMismatch : LiveSourceStatus.KindUnsupported, file, null);
        if (file.UrlPath.Split('/').Length > MaxSuffixSegments) return (LiveSourceStatus.KindUnsupported, file, null);
        var suffix = SuffixDigest(file.UrlPath);
        var exactPath = Digest("a8x\0", "/" + file.UrlPath);
        lock (_gate)
        {
            var generation = window.Generation!;
            var touching = generation.Scripts.Values.Where(script => script.SuffixDigests.Contains(suffix)).OrderBy(script => script.Sequence).ToArray();
            var supported = touching.Where(script => script.Kind == "EXTERNAL" && script.IsDefault && script.ContextId == generation.ContextId &&
                script.OriginDigest == window.OriginDigest && script.ExactPathDigest == exactPath && exactPath != window.DocumentPathDigest).ToArray();
            var others = touching.Length - supported.Length;
            if (supported.Length == 1 && others == 0)
            {
                var script = supported[0];
                if (script.Taint is not null) return (LiveSourceStatus.LiveEdit, file, script);
                if (script.Hash != file.LiveSha256) return (LiveSourceStatus.HashMismatch, file, script);
                return (LiveSourceStatus.Verified, file, script);
            }
            if (supported.Length > 1 || (supported.Length == 1 && others > 0)) return (LiveSourceStatus.Ambiguous, file, null);
            if (touching.Length > 0)
            {
                if (touching.Any(script => script.Kind == "DYNAMIC")) return (LiveSourceStatus.Dynamic, file, null);
                // Another world of this frame (isolated) or another context (an earlier document's script).
                if (touching.Any(script => !script.IsDefault)) return (LiveSourceStatus.KindUnsupported, file, null);
                if (touching.Any(script => script.ContextId != generation.ContextId)) return (LiveSourceStatus.Generation, file, null);
                if (touching.Any(script => script.Kind is "MODULE" or "INLINE" or "OTHER" ||
                    (script.Kind == "EXTERNAL" && script.ExactPathDigest == exactPath && exactPath == window.DocumentPathDigest)))
                    return (LiveSourceStatus.KindUnsupported, file, null);
                return (LiveSourceStatus.UrlMismatch, file, null);
            }
            // Identical script only in another frame's document: never the top frame's source.
            if (_current.Values.Any(other => other != generation && other.Scripts.Values.Any(script => script.SuffixDigests.Contains(suffix))))
                return (LiveSourceStatus.Frame, file, null);
            return (LiveSourceStatus.NotObserved, file, null);
        }
    }

    // M2 reuses A8's generation, unique URL ownership and measured source-byte
    // contract. A3's continuation is provisional until these reads all succeed.
    internal async Task<bool> VerifyM2Async(LiveSourceWindow? window, TemplateOriginStream stream, LiveSourceAuthoritySet set)
    {
        if (!set.IsReady || stream.M2Snapshot != set.SnapshotSha256) return false;
        if (stream.M2Libraries.Count == 0) return true;
        if (window?.Generation is null || window.Failure is not null || stream.M2Libraries.Count > MaxReadsPerInteraction) return false;
        var decisions = new List<(ClaimInput Input, LiveScript Script)>();
        foreach (var pair in stream.M2Libraries)
        {
            var files = set.Files.Values.Where(f => f.UrlPath is not null &&
                Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes("/" + f.UrlPath))) == pair.Key && f.LiveSha256 == pair.Value).ToArray();
            if (files.Length != 1) return false;
            var file = files[0];
            var input = new ClaimInput("A3_M2", pair.Key, null, file.Repository, file.Path, file.ContentSha256, set.SnapshotSha256, true);
            lock (_gate)
            {
                if (_failure is not null || window.Generation.Overflow || !ReferenceEquals(_current.GetValueOrDefault(window.MainFrameId!), window.Generation)) return false;
                var decision = Decide(window, input, set);
                if (decision.Status != LiveSourceStatus.Verified || decision.Script is null || decision.Script.Length > MaxSourceBytes) return false;
                decisions.Add((input, decision.Script));
            }
        }
        foreach (var (input, script) in decisions)
        {
            var read = await (ReaderForTest?.Invoke(window.Core, script.ScriptId) ?? ReadSourceAsync(window.Core, script.ScriptId)).ConfigureAwait(true);
            if (read.Status is not null || read.Sha256 != script.Hash) return false;
        }
        lock (_gate)
        {
            if (_failure is not null || window.Generation.Overflow || !ReferenceEquals(_current.GetValueOrDefault(window.MainFrameId!), window.Generation)) return false;
            foreach (var (input, script) in decisions)
            {
                var again = Decide(window, input, set);
                if (again.Status != LiveSourceStatus.Verified || !ReferenceEquals(again.Script, script)) return false;
            }
        }
        return true;
    }

    private static async Task<LiveSourceRead> ReadSourceAsync(CoreWebView2? core, string scriptId)
    {
        if (core is null) return new LiveSourceRead(LiveSourceStatus.Unavailable, null);
        string raw;
        try
        {
            raw = await core.CallDevToolsProtocolMethodAsync("Debugger.getScriptSource",
                "{\"scriptId\":" + JsonSerializer.Serialize(scriptId) + "}").ConfigureAwait(true);
        }
        catch (Exception error) when (error is System.Runtime.InteropServices.COMException or InvalidOperationException or ArgumentException or ObjectDisposedException)
        {
            return new LiveSourceRead(LiveSourceStatus.ReadFailed, null);
        }
        return HashScriptSource(raw);
    }

    /// <summary>
    /// SHA-256 of the UTF-8 encoding of scriptSource in a Debugger.getScriptSource answer.
    /// The text is only ever in pooled buffers that are cleared on return; it is never
    /// logged, stored, placed in an exception or returned. Invalid UTF-16 (a lone
    /// surrogate) has no exact UTF-8 identity and fails closed.
    /// </summary>
    internal static LiveSourceRead HashScriptSource(string raw)
    {
        if (raw.Length > MaxSourceBytes * 6 + 4096) return new LiveSourceRead(LiveSourceStatus.Limit, null);
        byte[]? json = null, value = null;
        try
        {
            var count = StrictUtf8.GetByteCount(raw);
            json = ArrayPool<byte>.Shared.Rent(count);
            var length = StrictUtf8.GetBytes(raw, 0, raw.Length, json, 0);
            var reader = new Utf8JsonReader(json.AsSpan(0, length));
            if (!reader.Read() || reader.TokenType != JsonTokenType.StartObject) return new LiveSourceRead(LiveSourceStatus.ReadFailed, null);
            string? hash = null;
            var found = 0;
            while (reader.Read() && reader.TokenType == JsonTokenType.PropertyName)
            {
                var isSource = reader.ValueTextEquals("scriptSource"u8);
                if (!reader.Read()) return new LiveSourceRead(LiveSourceStatus.ReadFailed, null);
                if (!isSource) { reader.Skip(); continue; }
                if (reader.TokenType != JsonTokenType.String || ++found > 1) return new LiveSourceRead(LiveSourceStatus.ReadFailed, null);
                ReadOnlySpan<byte> bytes;
                if (reader.ValueIsEscaped)
                {
                    value = ArrayPool<byte>.Shared.Rent(reader.ValueSpan.Length);
                    bytes = value.AsSpan(0, reader.CopyString(value));
                }
                else bytes = reader.ValueSpan;
                if (bytes.Length > MaxSourceBytes) return new LiveSourceRead(LiveSourceStatus.Limit, null);
                // CopyString rejects a lone-surrogate escape; unescaped bytes came from the strict encoder.
                hash = Convert.ToHexStringLower(SHA256.HashData(bytes));
            }
            return hash is null ? new LiveSourceRead(LiveSourceStatus.ReadFailed, null) : new LiveSourceRead(null, hash);
        }
        catch (Exception error) when (error is EncoderFallbackException or JsonException or InvalidOperationException or ArgumentException)
        {
            return new LiveSourceRead(LiveSourceStatus.Transform, null);
        }
        finally
        {
            if (json is not null) ArrayPool<byte>.Shared.Return(json, clearArray: true);
            if (value is not null) ArrayPool<byte>.Shared.Return(value, clearArray: true);
        }
    }

    /// <summary>Test oracle: counts of retained catalog entries (no content).</summary>
    internal int RetainedScriptsForTest { get { lock (_gate) return _retained; } }
}
