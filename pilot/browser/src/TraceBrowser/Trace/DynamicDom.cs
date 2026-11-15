using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Trace.Browser.Trace;

/// <summary>
/// V12.7-A5 Dynamic DOM Provenance Engine: for the runtime node of one armed
/// interaction, which exact JavaScript DOM operation produced or established it,
/// and which exact analyzed source callsite caused that operation.
///
/// Three TRACE-owned inputs are combined here, never page claims:
///   1. <see cref="DynamicDomOriginSet"/>: every DOM-operation callsite of the
///      analyzed snapshot's scripts (exact spans, V8 break locations, static
///      operation semantics, support class), with a SHA-256 receipt, bound to the
///      snapshot.
///   2. <see cref="DynamicDomRegistry"/>: the V8 conditional breakpoints this host
///      installed through CDP. Each carries a secret token; V8 itself reports the
///      exact script (by content hash) and location each one resolved to.
///   3. <see cref="DynamicDomStream"/>: the document-start closure's per-arm
///      TRACET5 facts: for each bound subject, the operation instances (by object
///      identity) that created, cloned, parsed, imported or placed it, the token
///      HMAC each one was bound to, and its lineage state.
/// A node is CONFIRMED only when its origin operation was bound to a token of a
/// SUPPORTED callsite whose breakpoint resolved exactly (hash and location) and
/// nowhere else, the runtime result matches the callsite's static semantics, and
/// the lineage is gap-free, in this document generation. Shape, text, selectors,
/// DOM order and stack text are never used. Application / HTML data origin,
/// attribute source provenance, handler execution (A2), network causality (A6),
/// browser-native verification (A7) and deployed source authority (A8) are not claimed.
/// </summary>
internal static class DynamicDomStatus
{
    public const string Confirmed = "DYNAMIC_DOM_PROVENANCE_CONFIRMED";
    public const string CallsiteRequired = "UNVERIFIED_DYNAMIC_DOM_CALLSITE_REQUIRED";
    public const string OperationUnsupported = "UNVERIFIED_DYNAMIC_DOM_OPERATION_UNSUPPORTED";
    public const string SourceArgument = "UNVERIFIED_DYNAMIC_DOM_SOURCE_ARGUMENT";
    public const string ParentProvenance = "UNVERIFIED_DYNAMIC_DOM_PARENT_PROVENANCE";
    public const string CloneSource = "UNVERIFIED_DYNAMIC_DOM_CLONE_SOURCE";
    public const string CrossDocument = "UNVERIFIED_DYNAMIC_DOM_CROSS_DOCUMENT";
    public const string Frame = "UNVERIFIED_DYNAMIC_DOM_FRAME";
    public const string Ambiguous = "UNVERIFIED_DYNAMIC_DOM_AMBIGUOUS";
    public const string LineageGap = "UNVERIFIED_DYNAMIC_DOM_LINEAGE_GAP";
    public const string EvidenceLimit = "UNVERIFIED_DYNAMIC_DOM_EVIDENCE_LIMIT";
    public const string DocumentGeneration = "UNVERIFIED_DYNAMIC_DOM_DOCUMENT_GENERATION";
    public const string Receipt = "UNVERIFIED_DYNAMIC_DOM_RECEIPT";
    public const string FrameworkRender = "UNVERIFIED_DYNAMIC_DOM_FRAMEWORK_RENDER";
    public const string OriginUnobserved = "UNVERIFIED_DYNAMIC_DOM_ORIGIN_UNOBSERVED";
    public const string SourceAuthorityDeferred = "UNVERIFIED_SOURCE_AUTHORITY_DEFERRED_A8";
    /// <summary>A parser node in place or a parser-repair node: A3/A4 remain authoritative; not a confirmation.</summary>
    public const string NotApplicable = "A5_NOT_APPLICABLE";
    public const string RuntimeEvidenceUnavailable = "UNVERIFIED_A5_RUNTIME_EVIDENCE_UNAVAILABLE";
    public const string EvidenceRejected = "UNVERIFIED_A5_EVIDENCE_REJECTED";
    public const string InteractionNotBound = "UNVERIFIED_INTERACTION_NOT_BOUND";
    public const string HtmlDataOriginNotClaimed = "HTML_DATA_ORIGIN_NOT_CLAIMED";
    public const string AttributeProvenanceNotClaimed = "ATTRIBUTE_SOURCE_PROVENANCE_NOT_CLAIMED";
    public const string ApplicationDataNotClaimed = "APPLICATION_DATA_ORIGIN_NOT_CLAIMED";

    public const string EvidenceVersion = "trace.a5.dynamic-dom/1";
    public const string GrammarVersion = "trace.a5.dynamic-dom-grammar/1";
    public const string AnalyzerVersion = "trace.a5.callsite-analyzer/1";
    public const string InstrumentationVersion = "trace.a5.v8-callsite-binding/1";

    /// <summary>Operation codes shared with the analyzer and the closure.</summary>
    public static readonly IReadOnlyDictionary<string, int> OperationCodes = new Dictionary<string, int>(StringComparer.Ordinal)
    {
        ["CREATE_ELEMENT"] = 1, ["CREATE_ELEMENT_NS"] = 2, ["CLONE_NODE"] = 3, ["TEMPLATE_CLONE"] = 4, ["IMPORT_NODE"] = 5, ["ADOPT_NODE"] = 6,
        ["INNER_HTML"] = 7, ["INSERT_ADJACENT_HTML"] = 8, ["APPEND_CHILD"] = 9, ["APPEND"] = 10, ["PREPEND"] = 11, ["BEFORE"] = 12, ["AFTER"] = 13,
        ["INSERT_BEFORE"] = 14, ["REPLACE_CHILD"] = 15, ["REPLACE_WITH"] = 16, ["REPLACE_CHILDREN"] = 17, ["INSERT_ADJACENT_ELEMENT"] = 18
    };

    public static string OperationName(int code) => OperationCodes.FirstOrDefault(item => item.Value == code).Key ?? "UNKNOWN";
}

internal sealed record DynamicDomFile(string RepositoryId, string Path, string FileSha256, string ServedSha256, string? UrlPath, string[] Flags);

/// <summary>Static semantics of a SUPPORTED callsite.</summary>
internal sealed record DynamicDomTarget(string? Tag, string? Namespace, bool? Deep, string? Source, string? Position, string? Html, int? Arguments);

internal sealed record DynamicDomCallsite(string Id, int File, string Operation, string Form, string Support, string? Detail, string? Receiver,
    DynamicDomTarget? Target, (int Line, int Column) Start, (int Line, int Column) End, (int Line, int Column)? BreakAt, int? ConditionKind)
{
    public bool Supported => Support == "SUPPORTED";
}

/// <summary>The validated callsite set of one analyzed snapshot (server authority, SHA-256 receipt).</summary>
internal sealed partial class DynamicDomOriginSet
{
    public const string Schema = "trace.pilot.dynamic-dom-origins/1";
    public const int MaxCallsites = 100000;
    public const string Ready = "READY";

    private static readonly HashSet<string> Supports = new(StringComparer.Ordinal)
    {
        "SUPPORTED", DynamicDomStatus.SourceArgument, DynamicDomStatus.OperationUnsupported, DynamicDomStatus.FrameworkRender, DynamicDomStatus.Ambiguous
    };
    private static readonly HashSet<string> Unsupported = new(StringComparer.Ordinal)
    {
        "OUTER_HTML", "DOCUMENT_WRITE", "CREATE_CONTEXTUAL_FRAGMENT", "PARSE_FROM_STRING", "SET_HTML_UNSAFE", "RANGE_INSERT_NODE",
        "RANGE_SURROUND_CONTENTS", "MOVE_BEFORE"
    };
    private static readonly HashSet<string> Forms = new(StringComparer.Ordinal)
    {
        "CALL", "DOCUMENT_CALL", "DOCUMENT_CALL_TEMPLATE_CONTENT", "IDENT_CALL", "TEMPLATE_CONTENT_CALL", "STATEMENT", "ASSIGNMENT", "REFERENCE"
    };
    private static readonly HashSet<string> FileFlags = new(StringComparer.Ordinal)
    {
        "FILE_NOT_UTF8", "FILE_TOO_LARGE", "LINE_TERMINATOR_UNMODELED", "LIBRARY_FILE", "FILE_NOT_PARSED", "FILE_WITH_STATEMENT", "FILE_DIRECT_EVAL",
        "FILE_RESERVED_BINDING", "FILE_SYNTAX_ERROR"
    };
    private static readonly HashSet<string> Positions = new(StringComparer.Ordinal) { "beforebegin", "afterbegin", "beforeend", "afterend" };

    private DynamicDomOriginSet(string state, string? reason) { State = state; Reason = reason; }

    public string State { get; }
    public string? Reason { get; }
    public string? SetSha256 { get; private init; }
    public string? SnapshotSha256 { get; private init; }
    public IReadOnlyList<DynamicDomFile> Files { get; private init; } = [];
    public IReadOnlyList<DynamicDomCallsite> Callsites { get; private init; } = [];
    /// <summary>Files whose served bytes are identical to another analyzed file: which path ran is unknowable.</summary>
    public IReadOnlySet<int> DuplicateContent { get; private init; } = new HashSet<int>();

    public bool IsReady => State == Ready;

    public static DynamicDomOriginSet Unavailable(string reason) => new("UNAVAILABLE", reason);

    [System.Text.RegularExpressions.GeneratedRegex("^[a-f0-9]{64}$")]
    private static partial System.Text.RegularExpressions.Regex Sha256Pattern();

    [System.Text.RegularExpressions.GeneratedRegex("^[A-Z][A-Z0-9_]{0,63}$")]
    private static partial System.Text.RegularExpressions.Regex CodePattern();

    [System.Text.RegularExpressions.GeneratedRegex("^[A-Za-z_$][A-Za-z0-9_$]{0,63}$")]
    internal static partial System.Text.RegularExpressions.Regex IdentifierPattern();

    [System.Text.RegularExpressions.GeneratedRegex("^[a-zA-Z][a-zA-Z0-9-]{0,31}$")]
    private static partial System.Text.RegularExpressions.Regex TagPattern();

    [System.Text.RegularExpressions.GeneratedRegex("^[A-Za-z0-9._~!$&()*+,;=:@%-]+(?:/[A-Za-z0-9._~!$&()*+,;=:@%-]+)*$")]
    private static partial System.Text.RegularExpressions.Regex UrlPathPattern();

    private static bool ExactKeys(JsonElement value, params string[] keys) =>
        value.ValueKind == JsonValueKind.Object &&
        value.EnumerateObject().Select(property => property.Name).OrderBy(name => name, StringComparer.Ordinal)
            .SequenceEqual(keys.OrderBy(name => name, StringComparer.Ordinal));

    /// <summary>
    /// Parses GET /__trace/dynamic-dom-origins. Any fault makes the whole set
    /// unavailable: a partial set could hide a competing callsite or change a span.
    /// </summary>
    public static DynamicDomOriginSet Parse(JsonElement root, string? expectedSnapshotSha256)
    {
        try
        {
            return ParseStrict(root, expectedSnapshotSha256);
        }
        catch (Exception error) when (error is TraceSliceException or InvalidOperationException or FormatException or KeyNotFoundException or IndexOutOfRangeException)
        {
            return Unavailable(error is TraceSliceException slice ? slice.Message : "DYNAMIC_DOM_ORIGINS_MALFORMED");
        }
    }

    private static DynamicDomOriginSet ParseStrict(JsonElement root, string? expectedSnapshotSha256)
    {
        var state = Js.AsString(Js.Get(root, "state"));
        if (Js.AsString(Js.Get(root, "schemaVersion")) != Schema) throw new TraceSliceException("DYNAMIC_DOM_ORIGINS_MALFORMED");
        if (state != Ready)
        {
            var reason = Js.AsString(Js.Get(root, "reason"));
            if (!ExactKeys(root, "reason", "schemaVersion", "state") || state is not ("ABSENT" or "REJECTED") || reason is null || !CodePattern().IsMatch(reason))
                throw new TraceSliceException("DYNAMIC_DOM_ORIGINS_MALFORMED");
            return new DynamicDomOriginSet(state, reason);
        }
        if (!ExactKeys(root, "schemaVersion", "set", "setSha256", "state")) throw new TraceSliceException("DYNAMIC_DOM_ORIGINS_MALFORMED");
        var set = root.GetProperty("set");
        var claimed = Js.AsString(Js.Get(root, "setSha256"));
        var actual = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(set.GetRawText()))).ToLowerInvariant();
        if (claimed is null || !Sha256Pattern().IsMatch(claimed) || actual != claimed) throw new TraceSliceException("DYNAMIC_DOM_ORIGINS_HASH_MISMATCH");
        if (!ExactKeys(set, "analyzerVersion", "callsites", "files", "grammarVersion", "snapshotSha256") ||
            Js.AsString(Js.Get(set, "grammarVersion")) != DynamicDomStatus.GrammarVersion ||
            Js.AsString(Js.Get(set, "analyzerVersion")) != DynamicDomStatus.AnalyzerVersion)
            throw new TraceSliceException("DYNAMIC_DOM_ORIGINS_MALFORMED");
        var snapshot = Js.AsString(Js.Get(set, "snapshotSha256"));
        if (snapshot is null || !Sha256Pattern().IsMatch(snapshot)) throw new TraceSliceException("DYNAMIC_DOM_ORIGINS_MALFORMED");
        if (expectedSnapshotSha256 is null || snapshot != expectedSnapshotSha256) throw new TraceSliceException("DYNAMIC_DOM_ORIGINS_SNAPSHOT_MISMATCH");

        var files = new List<DynamicDomFile>();
        string? previousFile = null;
        foreach (var item in set.GetProperty("files").EnumerateArray())
        {
            if (item.ValueKind != JsonValueKind.Array || item.GetArrayLength() != 6) throw new TraceSliceException("DYNAMIC_DOM_ORIGINS_MALFORMED");
            var repo = Text(item[0]);
            var path = Text(item[1]);
            var key = repo + "\0" + path;
            if (repo.Length == 0 || path.Length == 0 || !path.EndsWith(".js", StringComparison.OrdinalIgnoreCase) || path.Contains('\\') || path.StartsWith('/') ||
                path.Split('/').Any(part => part is "" or "." or ".." || part.Contains(':')) ||
                (previousFile is not null && string.CompareOrdinal(previousFile, key) >= 0))
                throw new TraceSliceException("DYNAMIC_DOM_ORIGINS_MALFORMED");
            previousFile = key;
            var fileSha = Text(item[2]);
            var served = Text(item[3]);
            string? url = item[4].ValueKind == JsonValueKind.Null ? null : Text(item[4]);
            if (!Sha256Pattern().IsMatch(fileSha) || !Sha256Pattern().IsMatch(served) || (url is not null && !UrlPathPattern().IsMatch(url)) ||
                item[5].ValueKind != JsonValueKind.Array)
                throw new TraceSliceException("DYNAMIC_DOM_ORIGINS_MALFORMED");
            var flags = item[5].EnumerateArray().Select(Text).ToArray();
            if (!flags.All(FileFlags.Contains) || flags.Distinct(StringComparer.Ordinal).Count() != flags.Length ||
                !flags.SequenceEqual(flags.OrderBy(flag => flag, StringComparer.Ordinal), StringComparer.Ordinal))
                throw new TraceSliceException("DYNAMIC_DOM_ORIGINS_MALFORMED");
            files.Add(new DynamicDomFile(repo, path, fileSha, served, url, flags));
        }

        var list = set.GetProperty("callsites");
        if (list.ValueKind != JsonValueKind.Array || list.GetArrayLength() > MaxCallsites) throw new TraceSliceException("DYNAMIC_DOM_ORIGINS_MALFORMED");
        var callsites = new List<DynamicDomCallsite>(list.GetArrayLength());
        string? previous = null;
        foreach (var item in list.EnumerateArray())
        {
            if (item.ValueKind != JsonValueKind.Array || item.GetArrayLength() != 15) throw new TraceSliceException("DYNAMIC_DOM_ORIGINS_MALFORMED");
            var id = Text(item[0]);
            if (!Sha256Pattern().IsMatch(id) || (previous is not null && string.CompareOrdinal(previous, id) >= 0)) throw new TraceSliceException("DYNAMIC_DOM_ORIGINS_IDENTITY_CONFLICT");
            previous = id;
            var file = Integer(item[1], files.Count - 1);
            var operation = Text(item[2]);
            var form = Text(item[3]);
            var support = Text(item[4]);
            string? detail = item[5].ValueKind == JsonValueKind.Null ? null : Text(item[5]);
            string? receiver = item[6].ValueKind == JsonValueKind.Null ? null : Text(item[6]);
            var start = (Integer(item[8], int.MaxValue), Integer(item[9], int.MaxValue));
            var end = (Integer(item[10], int.MaxValue), Integer(item[11], int.MaxValue));
            (int, int)? breakAt = item[12].ValueKind == JsonValueKind.Null && item[13].ValueKind == JsonValueKind.Null ? null
                : (Integer(item[12], int.MaxValue), Integer(item[13], int.MaxValue));
            int? condition = item[14].ValueKind == JsonValueKind.Null ? null : Integer(item[14], 18);
            if (!(DynamicDomStatus.OperationCodes.ContainsKey(operation) || Unsupported.Contains(operation)) || !Forms.Contains(form) || !Supports.Contains(support) ||
                (detail is not null && !CodePattern().IsMatch(detail)) || start.Item1 < 1 || !Before(start, end) || start == end ||
                (breakAt is { } at && (!Before(start, at) || !Before(at, end))))
                throw new TraceSliceException("DYNAMIC_DOM_ORIGINS_MALFORMED");
            DynamicDomTarget? target = null;
            if (support == "SUPPORTED")
            {
                target = ParseTarget(operation, form, receiver, item[7]);
                if (detail is not null || breakAt is null || condition != DynamicDomStatus.OperationCodes[operation] || files[file].Flags.Length != 0)
                    throw new TraceSliceException("DYNAMIC_DOM_ORIGINS_MALFORMED");
            }
            else if (receiver is not null || item[7].ValueKind != JsonValueKind.Null || detail is null || condition != (breakAt is null ? null : 0))
                throw new TraceSliceException("DYNAMIC_DOM_ORIGINS_MALFORMED");
            callsites.Add(new DynamicDomCallsite(id, file, operation, form, support, detail, receiver, target, start, end, breakAt, condition));
        }
        var duplicates = files.Select((item, index) => (item.ServedSha256, index)).GroupBy(item => item.ServedSha256, StringComparer.Ordinal)
            .Where(group => group.Count() > 1).SelectMany(group => group.Select(item => item.index)).ToHashSet();
        return new DynamicDomOriginSet(Ready, null)
        {
            SetSha256 = claimed,
            SnapshotSha256 = snapshot,
            Files = files,
            Callsites = callsites,
            DuplicateContent = duplicates
        };
    }

    // The same per-operation grammar the server enforces.
    private static DynamicDomTarget ParseTarget(string operation, string form, string? receiver, JsonElement target)
    {
        bool Ident(string? value) => value is not null && IdentifierPattern().IsMatch(value);
        string Field(string name) => Text(target.GetProperty(name));
        bool Flag(string name) => target.GetProperty(name).ValueKind switch
        {
            JsonValueKind.True => true,
            JsonValueKind.False => false,
            _ => throw new TraceSliceException("DYNAMIC_DOM_ORIGINS_MALFORMED")
        };
        var ok = false;
        DynamicDomTarget? parsed = null;
        switch (operation)
        {
            case "CREATE_ELEMENT":
                if (ExactKeys(target, "tag") && form == "DOCUMENT_CALL" && receiver is null)
                {
                    var tag = Field("tag");
                    ok = TagPattern().IsMatch(tag) && tag == tag.ToLowerInvariant();
                    parsed = new DynamicDomTarget(tag, "HTML", null, null, null, null, null);
                }
                break;
            case "CREATE_ELEMENT_NS":
                if (ExactKeys(target, "namespace", "tag") && form == "DOCUMENT_CALL" && receiver is null)
                {
                    var tag = Field("tag");
                    var ns = Field("namespace");
                    ok = TagPattern().IsMatch(tag) && ns is "HTML" or "SVG" or "MATHML";
                    parsed = new DynamicDomTarget(tag, ns, null, null, null, null, null);
                }
                break;
            case "CLONE_NODE":
            case "TEMPLATE_CLONE":
                if (ExactKeys(target, "deep") && form == (operation == "CLONE_NODE" ? "IDENT_CALL" : "TEMPLATE_CONTENT_CALL") && Ident(receiver))
                {
                    ok = true;
                    parsed = new DynamicDomTarget(null, null, Flag("deep"), null, null, null, null);
                }
                break;
            case "IMPORT_NODE":
                if (ExactKeys(target, "deep", "source") && form is "DOCUMENT_CALL" or "DOCUMENT_CALL_TEMPLATE_CONTENT" && receiver is null)
                {
                    var source = Field("source");
                    ok = Ident(source);
                    parsed = new DynamicDomTarget(null, null, Flag("deep"), source, null, null, null);
                }
                break;
            case "ADOPT_NODE":
                if (ExactKeys(target, "source") && form == "DOCUMENT_CALL" && receiver is null)
                {
                    var source = Field("source");
                    ok = Ident(source);
                    parsed = new DynamicDomTarget(null, null, null, source, null, null, null);
                }
                break;
            case "INNER_HTML":
                if (ExactKeys(target, "html") && form == "STATEMENT" && Ident(receiver))
                {
                    var html = Field("html");
                    ok = html is "LITERAL" or "IDENTIFIER";
                    parsed = new DynamicDomTarget(null, null, null, null, null, html, null);
                }
                break;
            case "INSERT_ADJACENT_HTML":
                if (ExactKeys(target, "html", "position") && form == "IDENT_CALL" && Ident(receiver))
                {
                    var html = Field("html");
                    var position = Field("position");
                    ok = html is "LITERAL" or "IDENTIFIER" && Positions.Contains(position);
                    parsed = new DynamicDomTarget(null, null, null, null, position, html, null);
                }
                break;
            case "INSERT_ADJACENT_ELEMENT":
                if (ExactKeys(target, "position") && form == "IDENT_CALL" && Ident(receiver))
                {
                    var position = Field("position");
                    ok = Positions.Contains(position);
                    parsed = new DynamicDomTarget(null, null, null, null, position, null, null);
                }
                break;
            default:
                if (ExactKeys(target, "arguments") && ((form == "IDENT_CALL" && Ident(receiver)) || (form == "DOCUMENT_CALL" && receiver is null)))
                {
                    var count = Integer(target.GetProperty("arguments"), 8);
                    ok = count >= 1;
                    parsed = new DynamicDomTarget(null, null, null, null, null, null, count);
                }
                break;
        }
        return ok && parsed is not null ? parsed : throw new TraceSliceException("DYNAMIC_DOM_ORIGINS_MALFORMED");
    }

    private static bool Before((int Line, int Column) a, (int Line, int Column) b) => a.Line < b.Line || (a.Line == b.Line && a.Column <= b.Column);

    private static string Text(JsonElement value) =>
        value.ValueKind == JsonValueKind.String ? value.GetString()! : throw new TraceSliceException("DYNAMIC_DOM_ORIGINS_MALFORMED");

    private static int Integer(JsonElement value, int max) =>
        value.ValueKind == JsonValueKind.Number && value.TryGetInt32(out var number) && number >= 0 && number <= max
            ? number
            : throw new TraceSliceException("DYNAMIC_DOM_ORIGINS_MALFORMED");
}

/// <summary>
/// The host's V8 callsite instrumentation (CDP Debugger domain, this process only).
///
/// For every registrable callsite of the validated set the host installs one
/// conditional breakpoint with a fresh 128-bit secret token. The condition calls the
/// closure's frozen api, only in the top frame, and always evaluates to false, so V8
/// never pauses. Authority is established here, not by the page:
///   - V8 reports every script it parses with the SHA-256 of its text and every exact
///     location each breakpoint resolved to. A breakpoint that resolved in a script
///     whose hash is not the analyzed file's served hash, or at any location other
///     than the analyzed break location, taints its token for the session.
///   - A token of a SUPPORTED callsite (receiver and arguments are side-effect-free
///     reads) is an exact binding; every other token only names why its operation
///     cannot be confirmed (framework, dynamic argument, unsupported form, duplicate
///     file content).
/// Pauses from page `debugger` statements are resumed immediately. The Debugger
/// domain is used for instrumentation only; it is not A7's browser-native
/// verification and claims nothing about deployed source (A8).
/// </summary>
internal sealed class DynamicDomRegistry
{
    public const int MaxBreakpoints = 5000;
    public const int MaxScripts = 200000;
    private const string ConditionPrefix = "window.top===window&&typeof window.__traceEventRegistryV2===\"object\"&&window.__traceEventRegistryV2.a5Site(";

    internal sealed class Registration
    {
        public required string Token { get; init; }
        public required DynamicDomCallsite Callsite { get; init; }
        public required DynamicDomFile File { get; init; }
        /// <summary>True: an exact binding. False: report-only; <see cref="Reason"/> names the operation's fail-closed reason.</summary>
        public required bool Supported { get; init; }
        public required string? Reason { get; init; }
        public required string? ReasonDetail { get; init; }
        public string? BreakpointId { get; set; }
        public int Resolutions { get; set; }
        public string? Taint { get; set; }

        public string Condition
        {
            get
            {
                var args = "\"" + Token + "\"," + (Supported ? Callsite.ConditionKind!.Value.ToString(CultureInfo.InvariantCulture) : "0");
                if (Supported)
                {
                    var receiver = Callsite.Operation switch
                    {
                        "CREATE_ELEMENT" or "CREATE_ELEMENT_NS" or "ADOPT_NODE" => null,
                        "IMPORT_NODE" => Callsite.Form == "DOCUMENT_CALL_TEMPLATE_CONTENT" ? Callsite.Target!.Source : null,
                        _ => Callsite.Receiver ?? "document"
                    };
                    if (receiver is not null)
                    {
                        if (!DynamicDomOriginSet.IdentifierPattern().IsMatch(receiver)) throw new InvalidOperationException("receiver");
                        args += "," + receiver;
                    }
                }
                return ConditionPrefix + args + ")";
            }
        }

        public string UrlRegex
        {
            get
            {
                var path = File.UrlPath ?? File.Path[(File.Path.LastIndexOf('/') + 1)..];
                var escaped = new StringBuilder();
                foreach (var character in path)
                {
                    if ("\\^$.|?*+()[]{}/-".Contains(character)) escaped.Append('\\');
                    escaped.Append(character);
                }
                return "^[^?#]*/" + escaped + "(?:[?#].*)?$";
            }
        }
    }

    private readonly object _gate = new();
    private readonly Dictionary<string, Registration> _byToken = new(StringComparer.Ordinal);
    private readonly Dictionary<string, Registration> _byBreakpoint = new(StringComparer.Ordinal);
    private readonly Dictionary<string, List<(string Script, int Line, int Column)>> _early = new(StringComparer.Ordinal);
    private readonly Dictionary<string, string> _scripts = new(StringComparer.Ordinal);
    private bool _scriptOverflow;
    private Microsoft.Web.WebView2.Core.CoreWebView2? _core;

    /// <summary>UNREGISTERED, READY, PARTIAL (breakpoint bound reached) or UNAVAILABLE.</summary>
    public string State { get; private set; } = "UNREGISTERED";
    public string? Reason { get; private set; } = "A5_CALLSITES_NOT_REGISTERED";
    public DynamicDomOriginSet? Set { get; private set; }
    /// <summary>Page `debugger` pauses resumed (diagnostic count).</summary>
    public int ResumedPauses { get; private set; }
    public int RegisteredCount { get { lock (_gate) return _byToken.Count; } }
    public int SupportedCount { get { lock (_gate) return _byToken.Values.Count(item => item.Supported); } }
    public int TaintedCount { get { lock (_gate) return _byToken.Values.Count(item => item.Taint is not null); } }

    /// <summary>
    /// The registrations a set yields: every SUPPORTED callsite first (exact), then the
    /// report-only ones, within <see cref="MaxBreakpoints"/>. Fresh tokens.
    /// </summary>
    internal IReadOnlyList<Registration> Prepare(DynamicDomOriginSet set)
    {
        lock (_gate)
        {
            _byToken.Clear();
            _byBreakpoint.Clear();
            _early.Clear();
            Set = set;
            var planned = new List<Registration>();
            var truncated = false;
            foreach (var callsite in set.Callsites.Where(item => item.BreakAt is not null && item.ConditionKind is not null)
                         .OrderBy(item => item.Supported ? 0 : 1).ThenBy(item => item.Id, StringComparer.Ordinal))
            {
                if (planned.Count >= MaxBreakpoints) { truncated = true; break; }
                var duplicate = set.DuplicateContent.Contains(callsite.File);
                var supported = callsite.Supported && !duplicate;
                var registration = new Registration
                {
                    Token = HostCapability.RandomHex(16),
                    Callsite = callsite,
                    File = set.Files[callsite.File],
                    Supported = supported,
                    Reason = supported ? null : duplicate ? DynamicDomStatus.Ambiguous : callsite.Support,
                    ReasonDetail = supported ? null : duplicate ? "DUPLICATE_FILE_CONTENT" : callsite.Detail
                };
                _byToken[registration.Token] = registration;
                planned.Add(registration);
            }
            State = truncated ? "PARTIAL" : "READY";
            Reason = truncated ? "A5_BREAKPOINT_LIMIT" : null;
            return planned;
        }
    }

    /// <summary>The breakpoint id CDP assigned, and the locations it already resolved to.</summary>
    internal void Bind(Registration registration, string breakpointId, IEnumerable<(string Script, int Line, int Column)> locations)
    {
        lock (_gate)
        {
            registration.BreakpointId = breakpointId;
            _byBreakpoint[breakpointId] = registration;
            foreach (var location in locations) ResolveLocked(registration, location.Script, location.Line, location.Column);
            if (_early.Remove(breakpointId, out var early)) foreach (var location in early) ResolveLocked(registration, location.Script, location.Line, location.Column);
        }
    }

    internal void Refuse(Registration registration, string reason)
    {
        lock (_gate) registration.Taint ??= reason;
    }

    internal void AcceptScriptParsed(string scriptId, string url, string hash)
    {
        if (url.Length == 0) return;
        lock (_gate)
        {
            if (_scripts.ContainsKey(scriptId)) { _scripts[scriptId] = hash; return; }
            if (_scripts.Count >= MaxScripts) { _scriptOverflow = true; return; }
            _scripts[scriptId] = hash;
        }
    }

    internal void AcceptResolved(string breakpointId, string scriptId, int line, int column)
    {
        lock (_gate)
        {
            if (_byBreakpoint.TryGetValue(breakpointId, out var registration)) ResolveLocked(registration, scriptId, line, column);
            else
            {
                if (!_early.TryGetValue(breakpointId, out var list)) _early[breakpointId] = list = [];
                if (list.Count < 64) list.Add((scriptId, line, column));
            }
        }
    }

    // V8's own report of where this token's condition can run: exactly the analyzed
    // break location, in a script whose text is exactly the analyzed file's.
    private void ResolveLocked(Registration registration, string scriptId, int line, int column)
    {
        registration.Resolutions++;
        if (!_scripts.TryGetValue(scriptId, out var hash)) { registration.Taint ??= _scriptOverflow ? "SCRIPT_LIMIT" : "SCRIPT_HASH_UNKNOWN"; return; }
        if (hash != registration.File.ServedSha256) { registration.Taint ??= "SCRIPT_CONTENT_MISMATCH"; return; }
        var at = registration.Callsite.BreakAt!.Value;
        if (line + 1 != at.Line || column != at.Column) registration.Taint ??= "BREAK_LOCATION_MISMATCH";
    }

    /// <summary>Installs the breakpoints of <paramref name="set"/> in this WebView (replacing earlier ones).</summary>
    public async Task<string> RegisterAsync(Microsoft.Web.WebView2.Core.CoreWebView2 core, DynamicDomOriginSet set)
    {
        if (!set.IsReady) { Invalidate("A5_CALLSITE_SET_" + set.State); return State; }
        try
        {
            if (_core is null)
            {
                _core = core;
                core.GetDevToolsProtocolEventReceiver("Debugger.scriptParsed").DevToolsProtocolEventReceived += (_, args) => OnScriptParsed(args.ParameterObjectAsJson);
                core.GetDevToolsProtocolEventReceiver("Debugger.breakpointResolved").DevToolsProtocolEventReceived += (_, args) => OnResolved(args.ParameterObjectAsJson);
                core.GetDevToolsProtocolEventReceiver("Debugger.paused").DevToolsProtocolEventReceived += (_, _) => _ = ResumeAsync();
            }
            else if (!ReferenceEquals(_core, core)) { Invalidate("A5_REGISTRY_WEBVIEW_MISMATCH"); return State; }
            await core.CallDevToolsProtocolMethodAsync("Debugger.enable", "{}").ConfigureAwait(true);
            await core.CallDevToolsProtocolMethodAsync("Debugger.setPauseOnExceptions", "{\"state\":\"none\"}").ConfigureAwait(true);
            List<string> previous;
            lock (_gate) previous = [.. _byBreakpoint.Keys];
            foreach (var id in previous)
            {
                try { await core.CallDevToolsProtocolMethodAsync("Debugger.removeBreakpoint", JsonSerializer.Serialize(new { breakpointId = id })).ConfigureAwait(true); }
                catch (Exception error) when (error is ArgumentException or System.Runtime.InteropServices.COMException or InvalidOperationException) { }
            }
            foreach (var registration in Prepare(set))
            {
                var at = registration.Callsite.BreakAt!.Value;
                var request = JsonSerializer.Serialize(new { lineNumber = at.Line - 1, columnNumber = at.Column, urlRegex = registration.UrlRegex, condition = registration.Condition });
                try
                {
                    var raw = await core.CallDevToolsProtocolMethodAsync("Debugger.setBreakpointByUrl", request).ConfigureAwait(true);
                    using var document = JsonDocument.Parse(raw);
                    var id = document.RootElement.GetProperty("breakpointId").GetString() ?? throw new FormatException();
                    Bind(registration, id, Locations(document.RootElement.GetProperty("locations")));
                }
                catch (Exception error) when (error is ArgumentException or System.Runtime.InteropServices.COMException or InvalidOperationException or JsonException or
                                              FormatException or KeyNotFoundException)
                {
                    Refuse(registration, "BREAKPOINT_REFUSED");
                }
            }
            return State;
        }
        catch (Exception error) when (error is ArgumentException or System.Runtime.InteropServices.COMException or InvalidOperationException)
        {
            Invalidate("A5_DEBUGGER_UNAVAILABLE");
            return State;
        }
    }

    /// <summary>Removes every A5 breakpoint of this WebView and ends callsite authority (session lock).</summary>
    public async Task ClearAsync(string reason)
    {
        Invalidate(reason);
        if (_core is null) return;
        List<string> ids;
        lock (_gate) ids = [.. _byBreakpoint.Keys];
        foreach (var id in ids)
        {
            try { await _core.CallDevToolsProtocolMethodAsync("Debugger.removeBreakpoint", JsonSerializer.Serialize(new { breakpointId = id })).ConfigureAwait(true); }
            catch (Exception error) when (error is ArgumentException or System.Runtime.InteropServices.COMException or InvalidOperationException) { }
        }
    }

    /// <summary>No callsite authority from now on (locked session, changed snapshot, failure).</summary>
    public void Invalidate(string reason)
    {
        lock (_gate)
        {
            State = "UNAVAILABLE";
            Reason = reason;
            foreach (var registration in _byToken.Values) registration.Taint ??= reason;
        }
    }

    /// <summary>
    /// Every CDP event emitted before this call's response has been handled when it
    /// returns (one ordered session), so no resolution of an earlier script is missing.
    /// </summary>
    public async Task<bool> BarrierAsync()
    {
        if (_core is null) return false;
        try
        {
            await _core.CallDevToolsProtocolMethodAsync("Debugger.setPauseOnExceptions", "{\"state\":\"none\"}").ConfigureAwait(true);
            return true;
        }
        catch (Exception error) when (error is ArgumentException or System.Runtime.InteropServices.COMException or InvalidOperationException) { return false; }
    }

    private async Task ResumeAsync()
    {
        ResumedPauses++;
        try { if (_core is not null) await _core.CallDevToolsProtocolMethodAsync("Debugger.resume", "{}").ConfigureAwait(true); }
        catch (Exception error) when (error is ArgumentException or System.Runtime.InteropServices.COMException or InvalidOperationException) { }
    }

    private void OnScriptParsed(string json)
    {
        // Every condition evaluation is a URL-less script: nothing to learn from it.
        if (json.Contains("\"url\":\"\"", StringComparison.Ordinal)) return;
        try
        {
            using var document = JsonDocument.Parse(json);
            var root = document.RootElement;
            AcceptScriptParsed(root.GetProperty("scriptId").GetString() ?? string.Empty, root.GetProperty("url").GetString() ?? string.Empty,
                root.GetProperty("hash").GetString() ?? string.Empty);
        }
        catch (Exception error) when (error is JsonException or KeyNotFoundException or InvalidOperationException) { }
    }

    private void OnResolved(string json)
    {
        try
        {
            using var document = JsonDocument.Parse(json);
            var root = document.RootElement;
            var location = root.GetProperty("location");
            AcceptResolved(root.GetProperty("breakpointId").GetString() ?? string.Empty, location.GetProperty("scriptId").GetString() ?? string.Empty,
                location.GetProperty("lineNumber").GetInt32(), location.GetProperty("columnNumber").GetInt32());
        }
        catch (Exception error) when (error is JsonException or KeyNotFoundException or InvalidOperationException or FormatException)
        {
            // An unreadable resolution could be anywhere: nothing registered can be trusted.
            Invalidate("A5_RESOLUTION_UNREADABLE");
        }
    }

    private static IEnumerable<(string Script, int Line, int Column)> Locations(JsonElement list) =>
        list.EnumerateArray().Select(item => (item.GetProperty("scriptId").GetString() ?? string.Empty, item.GetProperty("lineNumber").GetInt32(),
            item.GetProperty("columnNumber").GetInt32())).ToList();

    /// <summary>A consistent view for one evaluation: token HMACs under the arm key.</summary>
    internal View Snapshot(string armKeyHex)
    {
        lock (_gate)
        {
            var key = Convert.FromHexString(armKeyHex);
            var byMac = new Dictionary<string, (Registration Registration, string? Taint, int Resolutions)>(StringComparer.Ordinal);
            foreach (var registration in _byToken.Values)
            {
                var digest = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes("a5t\0" + registration.Token))).ToLowerInvariant();
                var mac = Convert.ToHexString(HMACSHA256.HashData(key, Encoding.ASCII.GetBytes(digest))).ToLowerInvariant();
                byMac[mac] = (registration, registration.Taint, registration.Resolutions);
            }
            return new View(State, Reason, Set, byMac);
        }
    }

    internal sealed record View(string State, string? Reason, DynamicDomOriginSet? Set,
        IReadOnlyDictionary<string, (Registration Registration, string? Taint, int Resolutions)> ByMac);
}

/// <summary>One A5 decision: one bound runtime node (subject level).</summary>
internal sealed record DynamicDomRecord(
    int Level,
    string? RuntimeTag,
    string Status,
    string? Detail,
    string ParserState,
    string OriginRole,
    string OriginClaim,
    string? OriginOperation,
    int? OriginSequence,
    DynamicDomCallsite? OriginCallsite,
    DynamicDomFile? OriginFile,
    IReadOnlyList<string> SourceChain,
    int LineageDepth,
    string PlacementStatus,
    string? PlacementDetail,
    string? PlacementRole,
    string? PlacementOperation,
    int? PlacementSequence,
    DynamicDomCallsite? PlacementCallsite,
    DynamicDomFile? PlacementFile,
    string? RepositorySnapshotSha256,
    string? CallsiteSetSha256,
    string RuntimeDocumentGeneration,
    string RuntimeNodeIdentity)
{
    public string Provenance => Status == DynamicDomStatus.Confirmed ? "CONFIRMED" : "UNVERIFIED";
    public string SourceAuthority => "UNVERIFIED";
    public string SourceAuthorityReason => DynamicDomStatus.SourceAuthorityDeferred;
    public string HtmlDataOrigin => DynamicDomStatus.HtmlDataOriginNotClaimed;
    public string AttributeProvenance => DynamicDomStatus.AttributeProvenanceNotClaimed;
    public string ApplicationDataOrigin => DynamicDomStatus.ApplicationDataNotClaimed;
    public string Frame => "top";
    public string EvidenceVersion => DynamicDomStatus.EvidenceVersion;
    public string AnalyzerVersion => DynamicDomStatus.AnalyzerVersion;
    public string InstrumentationVersion => DynamicDomStatus.InstrumentationVersion;

    private static string Site(DynamicDomCallsite? callsite, DynamicDomFile? file) =>
        callsite is null || file is null ? "-" : $"{file.RepositoryId}:{file.Path}:{callsite.Start.Line}:{callsite.Start.Column}-{callsite.End.Line}:{callsite.End.Column}";

    public string Describe() =>
        $"[{Level} {RuntimeTag ?? "-"}] {Status}" + (Detail is not null ? $" ({Detail})" : string.Empty) + $" | ayristirici: {ParserState}" +
        $" | koken: {OriginClaim}" + (OriginOperation is not null ? $" {OriginOperation}#{OriginSequence}" : string.Empty) +
        (OriginCallsite is not null ? " @ " + Site(OriginCallsite, OriginFile) : string.Empty) +
        (SourceChain.Count > 0 ? " | kaynak zinciri: " + string.Join(" <- ", SourceChain) : string.Empty) +
        $" | yerlesim: {PlacementStatus}" + (PlacementDetail is not null ? $" ({PlacementDetail})" : string.Empty) +
        (PlacementOperation is not null ? $" {PlacementRole} {PlacementOperation}#{PlacementSequence}" : string.Empty) +
        (PlacementCallsite is not null ? " @ " + Site(PlacementCallsite, PlacementFile) : string.Empty) +
        $" | dugum: {RuntimeNodeIdentity} nesil: {RuntimeDocumentGeneration}";
}

/// <summary>The A5 result of one interaction; records are host decisions only.</summary>
internal sealed record DynamicDomEvidence(string State, string? Reason, string? RuntimeObserverState, string? RuntimeObserverReason,
    IReadOnlyList<DynamicDomRecord> Records)
{
    public const string Evaluated = "EVALUATED";

    public static DynamicDomEvidence Unavailable(string reason) => new(reason, reason, null, null, []);

    public int ConfirmedCount => Records.Count(record => record.Status == DynamicDomStatus.Confirmed);

    public string Provenance => ConfirmedCount > 0 ? "CONFIRMED" : "UNVERIFIED";

    public string PrimaryStatus => Records.FirstOrDefault(record => record.Level == 0)?.Status ?? Reason ?? DynamicDomStatus.RuntimeEvidenceUnavailable;
}

/// <summary>
/// The per-arm TRACET5 stream of the document-start closure. Same header and
/// authentication as TRACET1/TRACET4; a message with the arm key must fit an exact,
/// gap-free grammar or the whole A5 result is refused.
/// </summary>
internal sealed class DynamicDomStream
{
    public const string Prefix = "TRACET5|";
    public const int MaxSubjects = 9;
    public const int MaxHops = 9;
    public const int MaxMessages = 1 + MaxSubjects * (1 + MaxHops + 1) + 1;

    private static readonly HashSet<string> States = new(StringComparer.Ordinal) { "PREFIX", "RUNNING", "UNAVAILABLE", "ERROR" };
    private static readonly HashSet<string> ParserStates = new(StringComparer.Ordinal) { "UNTRACKED", "PARSER", "PARSER_MOVED", "PARSER_REPAIR" };
    private static readonly HashSet<string> Roles = new(StringComparer.Ordinal)
        { "NONE", "CREATE", "CLONE_ROOT", "CLONE_MEMBER", "HTML_MEMBER", "IMPORT_ROOT", "IMPORT_MEMBER" };
    private static readonly HashSet<string> Binds = new(StringComparer.Ordinal) { "UNBOUND", "BOUND", "REPORT", "MISMATCH" };
    private static readonly HashSet<string> PlacementRoles = new(StringComparer.Ordinal) { "INSERTED", "MOVED", "CREATED_IN_PLACE" };
    private static readonly HashSet<string> Continuities = new(StringComparer.Ordinal)
        { "OK", "UNOBSERVED", "MOVED_AFTER", "DETACHED", "PLACED_DETACHED", "ANCESTOR_MOVED_AFTER", "LIMIT" };
    private static readonly HashSet<int> Insertions = [9, 10, 11, 12, 13, 14, 15, 16, 17, 18];

    internal sealed record Op(int Kind, int Sequence, string Bind, string? Mac, int Epoch, bool Nested, bool Overflow, bool Risky, bool Foreign, bool Observed);

    internal sealed record Hop(int Index, string RuntimeId, string Parser, string Role, bool HasSource, bool Gap, bool Cross, Op? Operation);

    private sealed record Begin(int TreeId, int EventIdentity, int Instance, string State, string Reason, int Epoch, bool Error, int Count, bool Overflow);

    private sealed class Node(int level, string runtimeId, string? tag, string parser, string role, bool gap, bool cross, bool lineageOverflow, int hopCount,
        bool hopLimit, bool hasPlacement)
    {
        public int Level { get; } = level;
        public string RuntimeId { get; } = runtimeId;
        public string? Tag { get; } = tag;
        public string Parser { get; } = parser;
        public string Role { get; } = role;
        public bool Gap { get; } = gap;
        public bool Cross { get; } = cross;
        public bool LineageOverflow { get; } = lineageOverflow;
        public int HopCount { get; } = hopCount;
        public bool HopLimit { get; } = hopLimit;
        public bool HasPlacement { get; } = hasPlacement;
        public List<Hop> Hops { get; } = [];
        public (string Role, bool ParentMatch, string Continuity, Op Operation)? Placement { get; set; }
        public bool Complete => Hops.Count == HopCount && (Placement is not null) == HasPlacement;
    }

    private readonly object _gate = new();
    private readonly ExecutionAuthority _authority;
    private readonly List<Node> _nodes = [];
    private readonly List<string> _bodies = [];
    private int _expected = 1;
    private int _hops;
    private int _places;
    private Begin? _begin;
    private bool _ended;
    private string? _violation;

    public DynamicDomStream(ExecutionAuthority authority) => _authority = authority;

    public int AcceptedMessages { get; private set; }
    public int IgnoredMessages { get; private set; }
    public string? Violation { get { lock (_gate) return _violation; } }

    /// <summary>Accepted message bodies without the header (no arm key), for privacy tests.</summary>
    public string[] Bodies { get { lock (_gate) return [.. _bodies]; } }

    public bool OnMessage(string? message)
    {
        if (message is null || !message.StartsWith(Prefix, StringComparison.Ordinal)) return false;
        lock (_gate)
        {
            var parts = message.Length <= 2048 ? message.Split('|') : null;
            if (parts is null || parts.Length < 7 || parts[1] != _authority.ArmId || !FixedEquals(parts[2], _authority.ArmKeyForScript))
            {
                IgnoredMessages++;
                return false;
            }
            if (_violation is not null) return true;
            var ack = _authority.AckIdentity;
            if (ack.Document is null) { _violation = "A5_ARM_NOT_AUTHENTICATED"; return true; }
            if (parts[3] != ack.Document) { _violation = "A5_DOCUMENT_MISMATCH"; return true; }
            if (!TryCount(parts[4], int.MaxValue, out var epoch) || epoch != ack.Epoch) { _violation = "A5_EPOCH_MISMATCH"; return true; }
            if (!TryCount(parts[5], MaxMessages, out var sequence) || sequence != _expected) { _violation = "A5_STREAM_SEQUENCE"; return true; }
            _expected++;
            _violation = Apply(parts);
            if (_violation is null)
            {
                AcceptedMessages++;
                if (_bodies.Count < MaxMessages) _bodies.Add(string.Join('|', parts.Skip(6)));
            }
            return true;
        }
    }

    private static Op? ParseOp(string[] p, int at)
    {
        // kind|seq|bind|mac|epoch|nested|overflow|risky|foreign|observed
        if (p[at] == "-")
        {
            return p[at + 1] == "0" && p[at + 2] == "-" && p[at + 3] == "-" && p[at + 4] == "0" && p[at + 5] == "0" && p[at + 6] == "0" &&
                   p[at + 7] == "0" && p[at + 8] == "0" && p[at + 9] == "0" ? null : throw new FormatException();
        }
        if (!TryCount(p[at], 18, out var kind) || kind < 1 || !TryCount(p[at + 1], int.MaxValue, out var sequence) || sequence < 1 || !Binds.Contains(p[at + 2]) ||
            !(p[at + 3] == "-" || IsHex(p[at + 3])) || (p[at + 3] == "-") != (p[at + 2] is "UNBOUND" or "MISMATCH") ||
            !TryCount(p[at + 4], int.MaxValue, out var epoch) || !Flags(p, at + 5, 5))
            throw new FormatException();
        return new Op(kind, sequence, p[at + 2], p[at + 3] == "-" ? null : p[at + 3], epoch, p[at + 5] == "1", p[at + 6] == "1", p[at + 7] == "1",
            p[at + 8] == "1", p[at + 9] == "1");
    }

    private static bool Flags(string[] p, int at, int count)
    {
        for (var i = at; i < at + count; i++) if (p[i] is not ("0" or "1")) return false;
        return true;
    }

    private string? Apply(string[] p)
    {
        if (_ended) return "A5_MESSAGE_AFTER_END";
        var last = _nodes.Count > 0 ? _nodes[^1] : null;
        try
        {
            switch (p[6])
            {
                case "BEGIN":
                    {
                        // BEGIN|tree|eventIdentity|instance|state|reason|epochAtBind|error|subjects|overflow
                        if (_begin is not null || p.Length != 16 || !TryCount(p[7], 1_000_000, out var tree) || !TryCount(p[8], 1_000_000, out var identity) ||
                            !TryCount(p[9], 1_000_000, out var instance) || !States.Contains(p[10]) || !(p[11] == "-" || IsCode(p[11])) ||
                            !TryCount(p[12], int.MaxValue, out var epoch) || !Flags(p, 13, 1) || !TryCount(p[14], MaxSubjects, out var count) || !Flags(p, 15, 1))
                            return "A5_MESSAGE_MALFORMED";
                        _begin = new Begin(tree, identity, instance, p[10], p[11], epoch, p[13] == "1", count, p[15] == "1");
                        return null;
                    }
                case "NODE":
                    {
                        // NODE|level|runtimeId|tag|parser|role|gap|cross|lineageOverflow|hopCount|hopLimit|hasPlacement
                        if (_begin is null || p.Length != 18 || !TryCount(p[7], MaxSubjects - 1, out var level) || level != _nodes.Count || level >= _begin.Count ||
                            !TryCount(p[8], int.MaxValue, out _) || !(p[9] == "-" || IsTag(p[9])) || !ParserStates.Contains(p[10]) || !Roles.Contains(p[11]) ||
                            !Flags(p, 12, 3) || !TryCount(p[15], MaxHops, out var hops) || hops < 1 || !Flags(p, 16, 2) || (last is not null && !last.Complete))
                            return "A5_MESSAGE_MALFORMED";
                        _nodes.Add(new Node(level, p[8], p[9] == "-" ? null : p[9], p[10], p[11], p[12] == "1", p[13] == "1", p[14] == "1", hops, p[16] == "1", p[17] == "1"));
                        return null;
                    }
                case "HOP":
                    {
                        // HOP|level|index|runtimeId|parser|role|hasSource|gap|cross|<op>
                        if (last is null || p.Length != 25 || !TryCount(p[7], MaxSubjects - 1, out var level) || level != last.Level ||
                            !TryCount(p[8], MaxHops - 1, out var index) || index != last.Hops.Count || index >= last.HopCount || last.Placement is not null ||
                            !TryCount(p[9], int.MaxValue, out _) || (index == 0 && p[9] != last.RuntimeId) || !ParserStates.Contains(p[10]) || !Roles.Contains(p[11]) ||
                            !Flags(p, 12, 3))
                            return "A5_MESSAGE_MALFORMED";
                        var op = ParseOp(p, 15);
                        // An origin operation exists exactly for a node with an origin role.
                        if ((op is null) != (p[11] == "NONE") || (index == 0 && p[11] != last.Role)) return "A5_MESSAGE_MALFORMED";
                        last.Hops.Add(new Hop(index, p[9], p[10], p[11], p[12] == "1", p[13] == "1", p[14] == "1", op));
                        _hops++;
                        return null;
                    }
                case "PLACE":
                    {
                        // PLACE|level|role|parentMatch|continuity|<op>
                        if (last is null || p.Length != 21 || !TryCount(p[7], MaxSubjects - 1, out var level) || level != last.Level || !last.HasPlacement ||
                            last.Placement is not null || last.Hops.Count != last.HopCount || !PlacementRoles.Contains(p[8]) || !Flags(p, 9, 1) ||
                            !Continuities.Contains(p[10]))
                            return "A5_MESSAGE_MALFORMED";
                        var op = ParseOp(p, 11);
                        if (op is null) return "A5_MESSAGE_MALFORMED";
                        last.Placement = (p[8], p[9] == "1", p[10], op);
                        _places++;
                        return null;
                    }
                case "END":
                    {
                        if (_begin is null || p.Length != 10 || !TryCount(p[7], MaxSubjects, out var count) || !TryCount(p[8], MaxSubjects * MaxHops, out var hops) ||
                            !TryCount(p[9], MaxSubjects, out var places) || count != _begin.Count || count != _nodes.Count || hops != _hops || places != _places ||
                            (last is not null && !last.Complete))
                            return "A5_MESSAGE_MALFORMED";
                        _ended = true;
                        return null;
                    }
                default:
                    return "A5_MESSAGE_MALFORMED";
            }
        }
        catch (FormatException) { return "A5_MESSAGE_MALFORMED"; }
    }

    private sealed record Decision(string Status, string? Detail, DynamicDomRegistry.Registration? Registration = null)
    {
        public bool Confirmed => Status == DynamicDomStatus.Confirmed;
    }

    /// <summary>
    /// Host decision. <paramref name="execution"/> is A2's evaluation of the same arm;
    /// <paramref name="origin"/> A3's stream of the same arm (cross-checked when present);
    /// <paramref name="registry"/> the callsite instrumentation; <paramref name="barrier"/>
    /// whether every CDP event before this evaluation has been handled.
    /// </summary>
    public DynamicDomEvidence Evaluate(ExecutionProvenance execution, TemplateOriginStream? origin, TemplateOriginSet? templates, DynamicDomRegistry? registry,
        bool barrier)
    {
        lock (_gate)
        {
            if (!execution.IsSealed) return DynamicDomEvidence.Unavailable(DynamicDomStatus.InteractionNotBound);
            if (_violation is not null) return new DynamicDomEvidence(DynamicDomStatus.EvidenceRejected, _violation, null, null, []);
            if (_begin is null) return DynamicDomEvidence.Unavailable(DynamicDomStatus.RuntimeEvidenceUnavailable);
            if (!_ended) return new DynamicDomEvidence(DynamicDomStatus.EvidenceRejected, "A5_STREAM_INCOMPLETE", null, null, []);
            var ack = _authority.AckIdentity;
            var bound = _authority.BoundRoot;
            if (bound is null || _begin.TreeId != bound.Value.TreeId || _begin.EventIdentity != bound.Value.EventIdentity ||
                _begin.Instance != bound.Value.Instance || _begin.Instance == 0 || _begin.Epoch != ack.Epoch)
                return new DynamicDomEvidence(DynamicDomStatus.EvidenceRejected, "A5_BINDING_MISMATCH", _begin.State, _begin.Reason, []);
            // Same subjects as A3 when A3 reported them: same count and node identities.
            if (origin is not null)
            {
                var (failure, anchors) = origin.Anchors(execution, templates);
                if (failure is null && (anchors.Count != _nodes.Count || anchors.Where((anchor, index) => anchor.RuntimeId != _nodes[index].RuntimeId).Any()))
                    return new DynamicDomEvidence(DynamicDomStatus.EvidenceRejected, "A5_A3_SUBJECT_MISMATCH", _begin.State, _begin.Reason, []);
            }
            if (_begin.Error && _nodes.Count == 0)
                return new DynamicDomEvidence(DynamicDomStatus.RuntimeEvidenceUnavailable, "A5_RUNTIME_FACTS_ERROR", _begin.State, _begin.Reason, []);
            var generation = ack.Document + ":" + ack.Epoch.ToString(CultureInfo.InvariantCulture);
            var view = registry?.Snapshot(_authority.ArmKeyForScript);
            var records = _nodes.Select(node => EvaluateNode(node, ack.Epoch, generation, view, templates, barrier)).ToList();
            return new DynamicDomEvidence(DynamicDomEvidence.Evaluated, null, _begin.State, _begin.Reason, records);
        }
    }

    private DynamicDomRecord EvaluateNode(Node node, int epoch, string generation, DynamicDomRegistry.View? view, TemplateOriginSet? templates, bool barrier)
    {
        var identity = node.Level.ToString(CultureInfo.InvariantCulture) + ":" + node.RuntimeId;
        var set = view?.Set;
        var claim = OriginClaim(node);
        var origin = node.Hops.Count > 0 ? node.Hops[0].Operation : null;
        var placement = node.Placement is { } placed ? PlacementDecision(placed, epoch, view, barrier) : new Decision("NONE", null);
        var chain = node.Hops.Skip(1).Select(hop => hop.Parser is "PARSER" or "PARSER_MOVED" && hop.Role == "NONE"
            ? $"{hop.RuntimeId}:PARSER_NODE" : $"{hop.RuntimeId}:{hop.Role}" + (hop.Operation is { } op ? $":{DynamicDomStatus.OperationName(op.Kind)}#{op.Sequence}" : string.Empty)).ToList();

        DynamicDomRecord Record(string status, string? detail, Decision? originDecision = null) =>
            new(node.Level, node.Tag, status, detail, node.Parser, node.Role, claim,
                origin is null ? null : DynamicDomStatus.OperationName(origin.Kind), origin?.Sequence,
                originDecision?.Registration?.Callsite, originDecision?.Registration?.File, chain, node.Hops.Count - 1,
                placement.Status, placement.Detail, node.Placement?.Role,
                node.Placement is { } p ? DynamicDomStatus.OperationName(p.Operation.Kind) : null, node.Placement?.Operation.Sequence,
                placement.Registration?.Callsite, placement.Registration?.File, set?.SnapshotSha256, set?.SetSha256, generation, identity);

        // 1. The closure's own observation state.
        if (_begin!.State is "UNAVAILABLE" or "ERROR") return Record(DynamicDomStatus.RuntimeEvidenceUnavailable, _begin.State + "/" + _begin.Reason);
        // No page script has run before the parse prefix ended: only parser nodes exist.
        if (_begin.State == "PREFIX") return Record(DynamicDomStatus.NotApplicable, "A5_PARSE_PREFIX");
        // 2. A5 never re-decides a parser node that A3/A4 own, and never repairs A3.
        if (node.Parser == "PARSER_REPAIR") return Record(DynamicDomStatus.NotApplicable, TemplateOriginStatus.ParserRepair);
        if (node.Parser == "PARSER") return Record(DynamicDomStatus.NotApplicable, "PARSER_NODE_IN_PLACE");
        // 3. Callsite authority of this snapshot.
        if (view is null || view.State is not ("READY" or "PARTIAL") || set is null || !set.IsReady)
            return Record(DynamicDomStatus.Receipt, view?.Reason ?? "A5_CALLSITES_NOT_REGISTERED");
        if (templates is { IsReady: true } && templates.SnapshotSha256 != set.SnapshotSha256) return Record(DynamicDomStatus.Receipt, "A5_SNAPSHOT_MISMATCH");
        if (!barrier) return Record(DynamicDomStatus.Receipt, "A5_CDP_BARRIER_FAILED");
        // 4. Every operation in the node's history belongs to this document generation.
        if (node.Hops.Any(hop => hop.Operation is { } op && op.Epoch != epoch) || (node.Placement is { } moved && moved.Operation.Epoch != epoch))
            return Record(DynamicDomStatus.DocumentGeneration, "OPERATION_IN_EARLIER_GENERATION");
        // 5. Bounded, gap-free, same-document history.
        if (_begin.Overflow || node.LineageOverflow || node.HopLimit) return Record(DynamicDomStatus.EvidenceLimit, _begin.Overflow ? "A5_GLOBAL_LIMIT" : "A5_NODE_LIMIT");
        // A node that was ever in another document names that first (its history there is unobserved).
        if (node.Cross || node.Hops.Any(hop => hop.Cross)) return Record(DynamicDomStatus.CrossDocument, "NODE_LEFT_DOCUMENT");
        if (node.Gap || node.Hops.Any(hop => hop.Gap)) return Record(DynamicDomStatus.LineageGap, "UNEXPLAINED_MUTATION");

        // 6. A parser node moved by script: only the exact move can establish it.
        if (node.Parser == "PARSER_MOVED")
        {
            if (node.Placement is null) return Record(DynamicDomStatus.LineageGap, "PARSER_NODE_MOVED_UNOBSERVED");
            return placement.Confirmed ? Record(DynamicDomStatus.Confirmed, null) : Record(placement.Status, placement.Detail);
        }

        // 7. A node no wrapped operation created.
        if (node.Role == "NONE" || origin is null) return Record(DynamicDomStatus.OriginUnobserved, "A5_ORIGIN_NOT_OBSERVED");
        var decision = OpDecision(origin, epoch, view, barrier);
        if (!decision.Confirmed) return Record(decision.Status, decision.Detail, decision);
        var callsite = decision.Registration!.Callsite;
        if (!RoleMatches(node.Role, callsite.Operation)) return Record(DynamicDomStatus.Ambiguous, "ROLE_OPERATION_MISMATCH", decision);
        switch (node.Role)
        {
            case "CREATE":
                {
                    var target = callsite.Target!;
                    var expected = target.Namespace == "HTML" ? target.Tag!.ToLowerInvariant() : target.Tag;
                    if (node.Tag is null || node.Tag != expected) return Record(DynamicDomStatus.Ambiguous, "TAG_MISMATCH", decision);
                    return Record(DynamicDomStatus.Confirmed, null, decision);
                }
            case "HTML_MEMBER":
                return Record(DynamicDomStatus.Confirmed, null, decision);
            case "CLONE_MEMBER" or "IMPORT_MEMBER" when callsite.Target?.Deep != true:
                return Record(DynamicDomStatus.Ambiguous, "SHALLOW_OPERATION_MEMBER", decision);
        }
        if (origin.Foreign) return Record(DynamicDomStatus.CrossDocument, "IMPORT_FROM_UNOBSERVED_DOCUMENT", decision);
        // 8. Clone / import: every hop of the source chain must itself be exact.
        var source = SourceChain(node, epoch, view, barrier);
        return source is null ? Record(DynamicDomStatus.Confirmed, null, decision) : Record(source.Status, source.Detail, decision);
    }

    private static string OriginClaim(Node node) => node.Parser switch
    {
        "PARSER" or "PARSER_REPAIR" => "PARSER_NODE",
        "PARSER_MOVED" => "PARSER_NODE_IDENTITY",
        _ => node.Role switch
        {
            "CREATE" => "CREATED_BY",
            "CLONE_ROOT" => "CLONED_FROM",
            "CLONE_MEMBER" => "CREATED_BY_CLONE",
            "HTML_MEMBER" => "PARSED_BY_DYNAMIC_HTML",
            "IMPORT_ROOT" => "IMPORTED_FROM",
            "IMPORT_MEMBER" => "CREATED_BY_IMPORT",
            _ => "NONE"
        }
    };

    private static bool RoleMatches(string role, string operation) => role switch
    {
        "CREATE" => operation is "CREATE_ELEMENT" or "CREATE_ELEMENT_NS",
        "CLONE_ROOT" => operation is "CLONE_NODE",
        "CLONE_MEMBER" => operation is "CLONE_NODE" or "TEMPLATE_CLONE",
        "HTML_MEMBER" => operation is "INNER_HTML" or "INSERT_ADJACENT_HTML",
        "IMPORT_ROOT" or "IMPORT_MEMBER" => operation is "IMPORT_NODE",
        _ => false
    };

    // The source of a clone/import root or member: a parser node identity, or an
    // A5 node whose own origin is exact, hop by hop.
    private Decision? SourceChain(Node node, int epoch, DynamicDomRegistry.View view, bool barrier)
    {
        var needSource = true;
        for (var i = 1; i < node.Hops.Count; i++)
        {
            var hop = node.Hops[i];
            if (!needSource) return new Decision(DynamicDomStatus.CloneSource, "SOURCE_CHAIN_MALFORMED");
            if (hop.Gap) return new Decision(DynamicDomStatus.CloneSource, "SOURCE_LINEAGE_GAP");
            if (hop.Cross) return new Decision(DynamicDomStatus.CrossDocument, "SOURCE_LEFT_DOCUMENT");
            if (hop.Parser == "PARSER_REPAIR") return new Decision(DynamicDomStatus.CloneSource, "SOURCE_PARSER_REPAIR");
            if (hop.Role == "NONE")
            {
                if (hop.Parser is "PARSER" or "PARSER_MOVED") { needSource = false; continue; }
                return new Decision(DynamicDomStatus.CloneSource, "SOURCE_ORIGIN_UNOBSERVED");
            }
            var decision = OpDecision(hop.Operation!, epoch, view, barrier);
            if (!decision.Confirmed) return new Decision(DynamicDomStatus.CloneSource, "SOURCE_" + decision.Status);
            if (!RoleMatches(hop.Role, decision.Registration!.Callsite.Operation)) return new Decision(DynamicDomStatus.CloneSource, "SOURCE_ROLE_MISMATCH");
            if (hop.Operation!.Foreign) return new Decision(DynamicDomStatus.CrossDocument, "SOURCE_IMPORTED_FROM_UNOBSERVED_DOCUMENT");
            needSource = hop.Role is "CLONE_ROOT" or "CLONE_MEMBER" or "IMPORT_ROOT" or "IMPORT_MEMBER";
        }
        return needSource ? new Decision(DynamicDomStatus.CloneSource, "SOURCE_CHAIN_INCOMPLETE") : null;
    }

    private Decision PlacementDecision((string Role, bool ParentMatch, string Continuity, Op Operation) placed, int epoch, DynamicDomRegistry.View? view, bool barrier)
    {
        if (view is null || view.State is not ("READY" or "PARTIAL") || view.Set is null) return new Decision(DynamicDomStatus.Receipt, view?.Reason ?? "A5_CALLSITES_NOT_REGISTERED");
        var decision = OpDecision(placed.Operation, epoch, view, barrier);
        if (!decision.Confirmed) return decision;
        var operation = decision.Registration!.Callsite.Operation;
        var expected = placed.Role == "CREATED_IN_PLACE"
            ? operation is "INNER_HTML" or "INSERT_ADJACENT_HTML" or "CLONE_NODE" or "TEMPLATE_CLONE" or "IMPORT_NODE"
            : Insertions.Contains(DynamicDomStatus.OperationCodes[operation]);
        if (!expected) return new Decision(DynamicDomStatus.Ambiguous, "PLACEMENT_OPERATION_MISMATCH", decision.Registration);
        if (!placed.ParentMatch) return new Decision(DynamicDomStatus.LineageGap, "PARENT_CHANGED", decision.Registration);
        if (placed.Continuity == "LIMIT") return new Decision(DynamicDomStatus.EvidenceLimit, "A5_CHAIN_LIMIT", decision.Registration);
        if (placed.Continuity != "OK") return new Decision(DynamicDomStatus.LineageGap, "PLACEMENT_" + placed.Continuity, decision.Registration);
        return decision;
    }

    // One operation instance against the host's own registrations.
    private Decision OpDecision(Op op, int epoch, DynamicDomRegistry.View view, bool barrier)
    {
        if (op.Epoch != epoch) return new Decision(DynamicDomStatus.DocumentGeneration, "OPERATION_IN_EARLIER_GENERATION");
        if (op.Overflow) return new Decision(DynamicDomStatus.EvidenceLimit, "A5_OPERATION_LIMIT");
        if (op.Bind == "UNBOUND")
            return view.State == "PARTIAL" ? new Decision(DynamicDomStatus.EvidenceLimit, "A5_BREAKPOINT_LIMIT") : new Decision(DynamicDomStatus.CallsiteRequired, "NO_INSTRUMENTED_CALLSITE");
        if (op.Bind == "MISMATCH") return new Decision(DynamicDomStatus.Ambiguous, "CALLSITE_BINDING_MISMATCH");
        if (!barrier) return new Decision(DynamicDomStatus.Receipt, "A5_CDP_BARRIER_FAILED");
        if (op.Mac is null || !view.ByMac.TryGetValue(op.Mac, out var entry)) return new Decision(DynamicDomStatus.Receipt, "TOKEN_UNKNOWN");
        var registration = entry.Registration;
        if (entry.Taint is not null) return new Decision(DynamicDomStatus.Receipt, entry.Taint, registration);
        if (op.Bind == "REPORT")
            return registration.Supported ? new Decision(DynamicDomStatus.Receipt, "BINDING_KIND_INCONSISTENT", registration)
                : new Decision(registration.Reason ?? DynamicDomStatus.OperationUnsupported, registration.ReasonDetail, registration);
        if (!registration.Supported) return new Decision(DynamicDomStatus.Receipt, "BINDING_KIND_INCONSISTENT", registration);
        if (entry.Resolutions == 0) return new Decision(DynamicDomStatus.Receipt, "BREAKPOINT_NOT_RESOLVED", registration);
        if (DynamicDomStatus.OperationCodes[registration.Callsite.Operation] != op.Kind) return new Decision(DynamicDomStatus.Ambiguous, "OPERATION_MISMATCH", registration);
        if (op.Nested) return new Decision(DynamicDomStatus.Ambiguous, "NESTED_OPERATION", registration);
        if (op.Risky) return new Decision(DynamicDomStatus.Ambiguous, "MEMBERSHIP_UNMODELED", registration);
        return new Decision(DynamicDomStatus.Confirmed, null, registration);
    }

    private static bool TryCount(string value, int max, out int number)
    {
        number = 0;
        return value.Length is > 0 and <= 10 && value.All(char.IsAsciiDigit) && (value.Length == 1 || value[0] != '0') &&
               int.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out number) && number <= max;
    }

    private static bool IsCode(string value) => value.Length is > 0 and <= 64 && value.All(character => character is >= 'A' and <= 'Z' or >= '0' and <= '9' or '_');
    private static bool IsTag(string value) => value.Length is > 0 and <= 32 && value[0] is >= 'a' and <= 'z' &&
                                               value.All(character => character is >= 'a' and <= 'z' or >= '0' and <= '9' or '-');
    private static bool IsHex(string value) => value.Length == 64 && value.All(character => character is >= '0' and <= '9' or >= 'a' and <= 'f');

    private static bool FixedEquals(string left, string right) =>
        left.Length == right.Length && CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(left), Encoding.ASCII.GetBytes(right));
}
