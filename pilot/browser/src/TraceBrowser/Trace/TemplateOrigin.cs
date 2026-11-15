using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Trace.Browser.Trace;

/// <summary>
/// V12.7-A3 Template Origin Engine: which source template span produced the
/// runtime UI node of one armed interaction.
///
/// Two independent inputs, both TRACE-owned:
///   1. <see cref="TemplateOriginSet"/>: every construct of the analyzed snapshot
///      that could put an element into a served Razor/HTML page (literal start
///      tags, dynamic attributes, tag-helper transforms, parser-repair forms,
///      opaque emitters and snapshot-wide guards), received from the local TRACE
///      server with a SHA-256 receipt.
///   2. <see cref="TemplateOriginStream"/>: structural facts of the node A2 bound
///      for this arm, posted by the document-start closure with the per-arm key.
///      The closure proves the node was inserted by the HTML parser before any
///      page script could run and has the attributes the parser gave it.
/// The page never names a path, span, candidate or status; the host derives all
/// of them here. A binding is CONFIRMED only when exactly one LITERAL or closed
/// IDENTITY_TRANSFORM candidate is
/// compatible with the node's exact tag and attribute set and no other construct
/// of the complete set could have produced it. Text, CSS, DOM position and
/// nth-child are never used. SOURCE AUTHORITY (deployed = analyzed) is A8's
/// question and stays UNVERIFIED here.
/// </summary>
internal static class TemplateOriginStatus
{
    public const string Confirmed = "TEMPLATE_ORIGIN_CONFIRMED";
    public const string Ambiguous = "UNVERIFIED_TEMPLATE_CANDIDATE_AMBIGUOUS";
    public const string NotFound = "UNVERIFIED_TEMPLATE_CANDIDATE_NOT_FOUND";
    public const string SourceSpanUnavailable = "UNVERIFIED_SOURCE_SPAN_UNAVAILABLE";
    public const string RuntimeNodeNotStatic = "UNVERIFIED_RUNTIME_NODE_NOT_STATIC";
    public const string DynamicAttribute = "UNVERIFIED_DYNAMIC_ATTRIBUTE_REQUIRES_A4";
    public const string DynamicDom = "UNVERIFIED_DYNAMIC_DOM_REQUIRES_A5";
    public const string LoopMultiplicity = "UNVERIFIED_RENDER_LOOP_MULTIPLICITY";
    public const string Transform = "UNVERIFIED_TEMPLATE_TRANSFORM";
    public const string ParserRepair = "UNVERIFIED_PARSER_REPAIR";
    public const string DocumentGeneration = "UNVERIFIED_DOCUMENT_GENERATION";
    public const string SourceAuthorityDeferred = "UNVERIFIED_SOURCE_AUTHORITY_DEFERRED_A8";
    public const string RuntimeEvidenceLimit = "UNVERIFIED_RUNTIME_EVIDENCE_LIMIT";
    public const string InteractionNotBound = "UNVERIFIED_INTERACTION_NOT_BOUND";
    public const string EvidenceRejected = "UNVERIFIED_A3_EVIDENCE_REJECTED";
    public const string RuntimeEvidenceUnavailable = "UNVERIFIED_A3_RUNTIME_EVIDENCE_UNAVAILABLE";
    public const string InstanceNotClaimed = "RUNTIME_INSTANCE_IDENTITY_NOT_CLAIMED";

    public const string EvidenceVersion = "trace.a3.template-origin/1";
}

internal sealed record TemplateFile(string RepositoryId, string Path, string Kind, string SourceSha256);

// Digests are held as bytes and names/tags are interned: a bank-size set stays compact.
internal sealed record TemplateAttribute(string Name, byte[]? ValueSha256, bool Required);

internal sealed record TemplateCandidate(byte[] IdBytes, int File, string Tag, string Class, bool OpenAttributes, bool InLoop,
    int StartLine, int StartColumn, int EndLine, int EndColumn, byte[]? StaticLocatorIdBytes, TemplateAttribute[] Attributes)
{
    public string Id => Convert.ToHexString(IdBytes).ToLowerInvariant();
    public string? StaticLocatorId => StaticLocatorIdBytes is null ? null : Convert.ToHexString(StaticLocatorIdBytes).ToLowerInvariant();
}

/// <summary>The validated candidate set of one analyzed snapshot (server authority, SHA-256 receipt).</summary>
internal sealed partial class TemplateOriginSet
{
    public const string Schema = "trace.pilot.template-origins/1";
    public const string EmissionModel = "trace.a3.emission-model/1";
    public const int MaxCandidates = 250000;
    public const string Ready = "READY";

    private static readonly HashSet<string> Classes = new(StringComparer.Ordinal) { "LITERAL", "IDENTITY_TRANSFORM", "DYNAMIC_ATTRIBUTE", "TRANSFORM", "PARSER_REPAIR" };

    private TemplateOriginSet(string state, string? reason) { State = state; Reason = reason; }

    public string State { get; }
    public string? Reason { get; }
    public string? SetSha256 { get; private init; }
    public string? SnapshotSha256 { get; private init; }
    public IReadOnlyList<TemplateFile> Files { get; private init; } = [];
    public IReadOnlyDictionary<string, TemplateCandidate[]> ByTag { get; private init; } = new Dictionary<string, TemplateCandidate[]>(StringComparer.Ordinal);
    public IReadOnlyDictionary<string, int> EmitterTags { get; private init; } = new Dictionary<string, int>(StringComparer.Ordinal);
    public IReadOnlyDictionary<string, int> Guards { get; private init; } = new Dictionary<string, int>(StringComparer.Ordinal);
    public int CandidateCount { get; private init; }

    /// <summary>V12.7-A4 (read-only): every candidate of the set, by identity.</summary>
    internal IEnumerable<TemplateCandidate> AllCandidates => ByTag.Values.SelectMany(list => list);

    public bool IsReady => State == Ready;
    // Closed declarative roots and native selectedcontent clones lack a light-DOM
    // parser witness. Source presence vetoes origin even without an M2 policy.
    internal bool HasUnobservedParserRoot => ByTag.ContainsKey("selectedcontent") || EmitterTags.GetValueOrDefault("selectedcontent") > 0 ||
        EmitterTags.GetValueOrDefault("template") > 0 ||
        (ByTag.TryGetValue("template", out var templates) && templates.Any(t => t.OpenAttributes || t.Class is "TRANSFORM" or "PARSER_REPAIR" ||
            t.Attributes.Any(a => a.Name.StartsWith("shadowroot", StringComparison.OrdinalIgnoreCase))));

    public static TemplateOriginSet Unavailable(string reason) => new("UNAVAILABLE", reason);

    [System.Text.RegularExpressions.GeneratedRegex("^[a-f0-9]{64}$")]
    private static partial System.Text.RegularExpressions.Regex Sha256Pattern();

    [System.Text.RegularExpressions.GeneratedRegex("^[a-z][a-z0-9-]{0,31}$")]
    private static partial System.Text.RegularExpressions.Regex TagPattern();

    [System.Text.RegularExpressions.GeneratedRegex("^(?:\\*|[a-z][a-z0-9-]{0,31})$")]
    private static partial System.Text.RegularExpressions.Regex EmitterTagPattern();

    [System.Text.RegularExpressions.GeneratedRegex("^[a-z_:][a-z0-9_:.-]{0,127}$")]
    private static partial System.Text.RegularExpressions.Regex AttributeNamePattern();

    [System.Text.RegularExpressions.GeneratedRegex("^[A-Z][A-Z0-9_]{0,63}$")]
    private static partial System.Text.RegularExpressions.Regex CodePattern();

    [System.Text.RegularExpressions.GeneratedRegex("^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")]
    private static partial System.Text.RegularExpressions.Regex RepositoryPattern();

    [System.Text.RegularExpressions.GeneratedRegex("^[A-Za-z0-9_.~@ -]+(?:/[A-Za-z0-9_.~@ -]+){0,31}\\.(?:cshtml|html?)$", System.Text.RegularExpressions.RegexOptions.IgnoreCase)]
    private static partial System.Text.RegularExpressions.Regex PathPattern();

    private static bool ExactKeys(JsonElement value, params string[] keys) =>
        value.ValueKind == JsonValueKind.Object &&
        value.EnumerateObject().Select(property => property.Name).OrderBy(name => name, StringComparer.Ordinal)
            .SequenceEqual(keys.OrderBy(name => name, StringComparer.Ordinal));

    /// <summary>
    /// Parses GET /__trace/template-origins. Any grammar, receipt or snapshot fault
    /// makes the whole set unavailable: a partial set could make a wrong candidate unique.
    /// </summary>
    public static TemplateOriginSet Parse(JsonElement root, string? expectedSnapshotSha256)
    {
        try
        {
            return ParseStrict(root, expectedSnapshotSha256);
        }
        catch (Exception error) when (error is TraceSliceException or InvalidOperationException or FormatException or KeyNotFoundException or IndexOutOfRangeException)
        {
            return Unavailable(error is TraceSliceException slice ? slice.Message : "TEMPLATE_ORIGINS_MALFORMED");
        }
    }

    private static TemplateOriginSet ParseStrict(JsonElement root, string? expectedSnapshotSha256)
    {
        var state = Js.AsString(Js.Get(root, "state"));
        if (Js.AsString(Js.Get(root, "schemaVersion")) != Schema) throw new TraceSliceException("TEMPLATE_ORIGINS_MALFORMED");
        if (state != Ready)
        {
            var reason = Js.AsString(Js.Get(root, "reason"));
            if (!ExactKeys(root, "reason", "schemaVersion", "state") || state is not ("ABSENT" or "REJECTED") || reason is null || !CodePattern().IsMatch(reason))
                throw new TraceSliceException("TEMPLATE_ORIGINS_MALFORMED");
            return new TemplateOriginSet(state, reason);
        }
        if (!ExactKeys(root, "schemaVersion", "set", "setSha256", "state")) throw new TraceSliceException("TEMPLATE_ORIGINS_MALFORMED");
        var set = root.GetProperty("set");
        var claimed = Js.AsString(Js.Get(root, "setSha256"));
        // Receipt: the exact bytes the server sent hash to its claim.
        var actual = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(set.GetRawText()))).ToLowerInvariant();
        if (claimed is null || !Sha256Pattern().IsMatch(claimed) || actual != claimed) throw new TraceSliceException("TEMPLATE_ORIGINS_HASH_MISMATCH");
        if (!ExactKeys(set, "candidates", "emissionModelVersion", "emitterTags", "files", "guards", "snapshotSha256") ||
            Js.AsString(Js.Get(set, "emissionModelVersion")) != EmissionModel)
            throw new TraceSliceException("TEMPLATE_ORIGINS_MALFORMED");
        var snapshot = Js.AsString(Js.Get(set, "snapshotSha256"));
        if (snapshot is null || !Sha256Pattern().IsMatch(snapshot)) throw new TraceSliceException("TEMPLATE_ORIGINS_MALFORMED");
        // A set for another snapshot than the server's current evidence is stale.
        if (expectedSnapshotSha256 is null || snapshot != expectedSnapshotSha256) throw new TraceSliceException("TEMPLATE_ORIGINS_SNAPSHOT_MISMATCH");

        var files = new List<TemplateFile>();
        foreach (var item in set.GetProperty("files").EnumerateArray())
        {
            var parts = StringArray(item, 4);
            if (!RepositoryPattern().IsMatch(parts[0]) || !PathPattern().IsMatch(parts[1]) || parts[1].Split('/').Any(part => part is "." or ".." || part.Trim() != part) ||
                parts[2] is not ("RAZOR" or "HTML") || !Sha256Pattern().IsMatch(parts[3]) ||
                (parts[2] == "RAZOR") != parts[1].EndsWith(".cshtml", StringComparison.OrdinalIgnoreCase))
                throw new TraceSliceException("TEMPLATE_ORIGINS_MALFORMED");
            files.Add(new TemplateFile(parts[0], parts[1], parts[2], parts[3]));
        }

        var candidates = set.GetProperty("candidates");
        if (candidates.ValueKind != JsonValueKind.Array || candidates.GetArrayLength() > MaxCandidates) throw new TraceSliceException("TEMPLATE_ORIGINS_MALFORMED");
        var byTag = new Dictionary<string, List<TemplateCandidate>>(StringComparer.Ordinal);
        var names = new Dictionary<string, string>(StringComparer.Ordinal);
        string Intern(string value) { if (!names.TryGetValue(value, out var known)) names[value] = known = value; return known; }
        var ids = new HashSet<string>(StringComparer.Ordinal);
        string? previous = null;
        foreach (var item in candidates.EnumerateArray())
        {
            if (item.ValueKind != JsonValueKind.Array || item.GetArrayLength() != 12) throw new TraceSliceException("TEMPLATE_ORIGINS_MALFORMED");
            var values = item.EnumerateArray().ToArray();
            var id = values[0].GetString() ?? string.Empty;
            var file = Integer(values[1], files.Count - 1);
            var tag = values[2].GetString() ?? string.Empty;
            var @class = values[3].GetString() ?? string.Empty;
            var open = Integer(values[4], 1) == 1;
            var loop = Integer(values[5], 1) == 1;
            var startLine = Integer(values[6], int.MaxValue);
            var startColumn = Integer(values[7], int.MaxValue);
            var endLine = Integer(values[8], int.MaxValue);
            var endColumn = Integer(values[9], int.MaxValue);
            var locator = values[10].ValueKind == JsonValueKind.Null ? null : values[10].GetString();
            // Sorted, unique identities: a duplicated or reordered record is refused.
            if (!Sha256Pattern().IsMatch(id) || !ids.Add(id) || (previous is not null && string.CompareOrdinal(previous, id) >= 0) ||
                !TagPattern().IsMatch(tag) || !Classes.Contains(@class) || startLine < 1 || endLine < startLine ||
                (endLine == startLine && endColumn <= startColumn) || (locator is not null && !Sha256Pattern().IsMatch(locator)) ||
                values[11].ValueKind != JsonValueKind.Array || values[11].GetArrayLength() > 256)
                throw new TraceSliceException("TEMPLATE_ORIGINS_MALFORMED");
            previous = id;
            var seen = new HashSet<string>(StringComparer.Ordinal);
            var attributes = new List<TemplateAttribute>();
            foreach (var attribute in values[11].EnumerateArray())
            {
                if (attribute.ValueKind != JsonValueKind.Array || attribute.GetArrayLength() != 3) throw new TraceSliceException("TEMPLATE_ORIGINS_MALFORMED");
                var parts = attribute.EnumerateArray().ToArray();
                var name = parts[0].GetString() ?? string.Empty;
                var hash = parts[1].ValueKind == JsonValueKind.Null ? null : parts[1].GetString();
                var required = Integer(parts[2], 1) == 1;
                if (!AttributeNamePattern().IsMatch(name) || !seen.Add(name) || (hash is not null && !Sha256Pattern().IsMatch(hash)) ||
                    (@class == "LITERAL" && (hash is null || !required)))
                    throw new TraceSliceException("TEMPLATE_ORIGINS_MALFORMED");
                attributes.Add(new TemplateAttribute(Intern(name), hash is null ? null : Convert.FromHexString(hash), required));
            }
            if (open && attributes.Count > 0) throw new TraceSliceException("TEMPLATE_ORIGINS_MALFORMED");
            if (@class == "LITERAL" && open) throw new TraceSliceException("TEMPLATE_ORIGINS_MALFORMED");
            if (@class == "IDENTITY_TRANSFORM" && (open || tag is not ("a" or "form") ||
                !attributes.Any(a=>a.Name==(tag=="a"?"href":"action") && a.ValueSha256==null && a.Required==(tag=="a")) ||
                attributes.Any(a=>a.Name!=(tag=="a"?"href":"action") && (a.ValueSha256==null || !a.Required))))
                throw new TraceSliceException("TEMPLATE_ORIGINS_MALFORMED");
            if (!byTag.TryGetValue(tag, out var list)) byTag[tag] = list = [];
            list.Add(new TemplateCandidate(Convert.FromHexString(id), file, Intern(tag), Intern(@class), open, loop, startLine, startColumn, endLine, endColumn,
                locator is null ? null : Convert.FromHexString(locator), [.. attributes]));
        }

        var emitterTags = Counts(set.GetProperty("emitterTags"), EmitterTagPattern());
        var guards = Counts(set.GetProperty("guards"), CodePattern());
        return new TemplateOriginSet(Ready, null)
        {
            SetSha256 = claimed,
            SnapshotSha256 = snapshot,
            Files = files,
            ByTag = byTag.ToDictionary(pair => pair.Key, pair => pair.Value.ToArray(), StringComparer.Ordinal),
            EmitterTags = emitterTags,
            Guards = guards,
            CandidateCount = ids.Count
        };
    }

    private static string[] StringArray(JsonElement value, int length)
    {
        if (value.ValueKind != JsonValueKind.Array || value.GetArrayLength() != length) throw new TraceSliceException("TEMPLATE_ORIGINS_MALFORMED");
        return value.EnumerateArray().Select(item => item.ValueKind == JsonValueKind.String ? item.GetString()! : throw new TraceSliceException("TEMPLATE_ORIGINS_MALFORMED")).ToArray();
    }

    private static int Integer(JsonElement value, int max) =>
        value.ValueKind == JsonValueKind.Number && value.TryGetInt32(out var number) && number >= 0 && number <= max
            ? number
            : throw new TraceSliceException("TEMPLATE_ORIGINS_MALFORMED");

    private static Dictionary<string, int> Counts(JsonElement value, System.Text.RegularExpressions.Regex grammar)
    {
        var counts = new Dictionary<string, int>(StringComparer.Ordinal);
        if (value.ValueKind != JsonValueKind.Array || value.GetArrayLength() > 4096) throw new TraceSliceException("TEMPLATE_ORIGINS_MALFORMED");
        foreach (var item in value.EnumerateArray())
        {
            if (item.ValueKind != JsonValueKind.Array || item.GetArrayLength() != 2) throw new TraceSliceException("TEMPLATE_ORIGINS_MALFORMED");
            var name = item[0].ValueKind == JsonValueKind.String ? item[0].GetString()! : throw new TraceSliceException("TEMPLATE_ORIGINS_MALFORMED");
            var count = Integer(item[1], int.MaxValue);
            if (!grammar.IsMatch(name) || count < 1 || !counts.TryAdd(name, count)) throw new TraceSliceException("TEMPLATE_ORIGINS_MALFORMED");
        }
        return counts;
    }
}

/// <summary>One evaluated runtime node (raw target at level 0, then element ancestors).</summary>
internal sealed record TemplateOriginRecord(
    int Level,
    string? RuntimeTag,
    string Status,
    string? RepositoryId,
    string? AnalyzedSnapshotSha256,
    string? SourcePath,
    string? TemplateKind,
    int? StartLine,
    int? StartColumn,
    int? EndLine,
    int? EndColumn,
    string? SourceNodeId,
    string? StaticLocatorId,
    string RuntimeDocumentGeneration,
    string? RuntimeNodeIdentity,
    string RuntimeInstance,
    int LiteralCandidates,
    int DynamicAttributeCandidates,
    int TransformCandidates,
    int ParserRepairCandidates)
{
    public string TemplateBinding => Status == TemplateOriginStatus.Confirmed ? "CONFIRMED" : "UNVERIFIED";
    public string SourceAuthority => "UNVERIFIED";
    public string SourceAuthorityReason => TemplateOriginStatus.SourceAuthorityDeferred;
    public string EvidenceVersion => TemplateOriginStatus.EvidenceVersion;

    public string Describe() =>
        $"[{Level} {RuntimeTag ?? "-"}] {Status}" +
        (SourcePath is not null ? $" | {RepositoryId}:{SourcePath}:{StartLine}:{StartColumn}-{EndLine}:{EndColumn}" : string.Empty) +
        (Status == TemplateOriginStatus.Confirmed ? $" | calisma zamani ornegi: {RuntimeInstance}" : string.Empty) +
        (LiteralCandidates + DynamicAttributeCandidates + TransformCandidates + ParserRepairCandidates > 0
            ? $" | aday: literal {LiteralCandidates}, dinamik {DynamicAttributeCandidates}, donusum {TransformCandidates}, parser {ParserRepairCandidates}"
            : string.Empty);
}

/// <summary>The A3 result of one interaction; subjects are host decisions only.</summary>
internal sealed record TemplateOriginEvidence(string State, string? Reason, string? RuntimeObserverState, string? RuntimeObserverReason,
    IReadOnlyList<TemplateOriginRecord> Subjects)
{
    public const string Evaluated = "EVALUATED";

    public static TemplateOriginEvidence Unavailable(string reason) => new(reason, reason, null, null, []);

    public TemplateOriginRecord? Primary => Subjects.Count > 0 ? Subjects[0] : null;

    public string TemplateBinding => Primary?.TemplateBinding ?? "UNVERIFIED";

    public string PrimaryStatus => Primary?.Status ?? Reason ?? TemplateOriginStatus.RuntimeEvidenceUnavailable;
}

/// <summary>
/// The per-arm TRACET1 stream of the document-start closure. Like the A2
/// stream, a message without the arm key is ignored; a message with it must fit
/// an exact, gap-free grammar or the whole A3 result is refused.
/// </summary>
internal sealed class TemplateOriginStream
{
    public const string Prefix = "TRACET1|";
    public const int MaxMessages = 1 + 9 * 65 + 1 + 513;
    public const int MaxSubjects = 9;
    public const int MaxAttributes = 64;

    private static readonly HashSet<string> ObserverStates = new(StringComparer.Ordinal) { "RUNNING", "ENDED", "OVERFLOW" };

    private sealed record Begin(int TreeId, int EventIdentity, int Instance, string ObserverState, string ObserverReason, int Epoch, bool Error, int Count);

    private sealed class Node(int level, string? tag, bool html, bool inDocument, bool tracked, bool parserRepair, bool moved, bool changed, bool limit, int count, string runtimeId)
    {
        public int Level { get; } = level;
        public string? Tag { get; } = tag;
        public bool Html { get; } = html;
        public bool InDocument { get; } = inDocument;
        public bool Tracked { get; } = tracked;
        public bool ParserRepair { get; } = parserRepair;
        public bool Moved { get; } = moved;
        public bool Changed { get; } = changed;
        public bool Limit { get; } = limit;
        public int Count { get; } = count;
        public string RuntimeId { get; } = runtimeId;
        public Dictionary<string, string> Attributes { get; } = new(StringComparer.Ordinal);
        public bool M2 { get; init; }
    }

    private readonly object _gate = new();
    private readonly ExecutionAuthority _authority;
    private readonly List<Node> _nodes = [];
    private readonly List<string> _bodies = [];
    private int _expected = 1;
    private int _attributeTotal;
    private Begin? _begin;
    private bool _ended;
    private string? _violation;
    public string? M2Snapshot { get; private set; }
    public Dictionary<string, string> M2Libraries { get; } = new(StringComparer.Ordinal);
    private int _m2LibraryCount;
    internal sealed record SourceTargetPath(string RuntimeId, int[] Path, string StructureHash, bool Touched);
    private SourceTargetPath? _sourcePath;
    internal SourceTargetPath? ReadSourceTarget(ExecutionProvenance execution)
    {
        lock (_gate) {
            var bound = _authority.BoundRoot;
            return execution.IsSealed && _authority.Evaluate().IsSealed && _violation == null && _ended &&
                _begin != null && bound != null && _begin.TreeId == bound.Value.TreeId &&
                _begin.EventIdentity == bound.Value.EventIdentity && _begin.Instance == bound.Value.Instance &&
                _begin.Epoch == _authority.AckIdentity.Epoch && _nodes.Count > 0 &&
                _sourcePath?.RuntimeId == _nodes[0].RuntimeId ? _sourcePath with { Path = _sourcePath.Path.ToArray() } : null;
        }
    }
    internal bool M2Verified { get; set; }
    internal bool RequiresM2 => M2Snapshot is not null;

    public TemplateOriginStream(ExecutionAuthority authority) => _authority = authority;

    internal bool BelongsTo(ExecutionAuthority authority) => ReferenceEquals(_authority, authority);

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
            if (ack.Document is null) { _violation = "A3_ARM_NOT_AUTHENTICATED"; return true; }
            if (parts[3] != ack.Document) { _violation = "A3_DOCUMENT_MISMATCH"; return true; }
            if (!TryCount(parts[4], int.MaxValue, out var epoch) || epoch != ack.Epoch) { _violation = "A3_EPOCH_MISMATCH"; return true; }
            if (!TryCount(parts[5], MaxMessages, out var sequence) || sequence != _expected) { _violation = "A3_STREAM_SEQUENCE"; return true; }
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

    private string? Apply(string[] p)
    {
        if (_ended) return "A3_MESSAGE_AFTER_END";
        switch (p[6])
        {
            case "G8":
                if (_begin == null || _sourcePath != null || _nodes.Count != 0 || p.Length != 11 ||
                    !TryCount(p[7], int.MaxValue, out _) || !IsHex(p[9]) || p[10] is not ("0" or "1")) return "A3_G8_PATH_MALFORMED";
                var pathParts = p[8].Split(',');
                if (pathParts.Length is < 1 or > 128 || pathParts.Any(x => !TryCount(x, 8191, out _))) return "A3_G8_PATH_MALFORMED";
                _sourcePath = new(p[7], pathParts.Select(x => int.Parse(x, CultureInfo.InvariantCulture)).ToArray(), p[9], p[10] == "1");
                return null;
            case "BEGIN":
                {
                    // BEGIN|tree|eventIdentity|instance|observerState|observerReason|epochAtBind|error|subjects
                    if (_begin is not null || p.Length != 15 || !TryCount(p[7], 1_000_000, out var tree) || !TryCount(p[8], 1_000_000, out var identity) ||
                        !TryCount(p[9], 1_000_000, out var instance) || !ObserverStates.Contains(p[10]) || !(p[11] == "-" || IsCode(p[11])) ||
                        !TryCount(p[12], int.MaxValue, out var epoch) || p[13] is not ("0" or "1") || !TryCount(p[14], MaxSubjects, out var count))
                        return "A3_MESSAGE_MALFORMED";
                    _begin = new Begin(tree, identity, instance, p[10], p[11], epoch, p[13] == "1", count);
                    return null;
                }
            case "NODE":
                {
                    // NODE|level|tag|html|inDocument|tracked|parserRepair|moved|changed|limit|attributeCount|runtimeId
                    if (_begin is null || p.Length is not (18 or 19) || (p.Length == 19 && p[18] is not ("0" or "1")) ||
                        (p.Length == 19 && p[18] == "1" && M2Snapshot is null) || M2Libraries.Count != _m2LibraryCount ||
                        !TryCount(p[7], MaxSubjects - 1, out var level) || level != _nodes.Count || level >= _begin.Count ||
                        !(p[8] == "-" || StructuralMatch.SafeTag(p[8]) == p[8]) || p.Skip(9).Take(7).Any(item => item is not ("0" or "1")) ||
                        !TryCount(p[16], MaxAttributes, out var attributes) || !TryCount(p[17], int.MaxValue, out _) ||
                        (_nodes.Count > 0 && _nodes[^1].Attributes.Count != _nodes[^1].Count) || (p[15] == "1" && attributes != 0))
                        return "A3_MESSAGE_MALFORMED";
                    _nodes.Add(new Node(level, p[8] == "-" ? null : p[8], p[9] == "1", p[10] == "1", p[11] == "1", p[12] == "1", p[13] == "1",
                        p[14] == "1", p[15] == "1", attributes, p[17]) { M2 = p.Length == 19 && p[18] == "1" });
                    return null;
                }
            case "M2":
                if (_begin is null || _nodes.Count != 0 || M2Snapshot is not null || p.Length != 9 || !IsHex(p[7]) ||
                    !TryCount(p[8], 512, out _m2LibraryCount)) return "A3_MESSAGE_MALFORMED";
                M2Snapshot = p[7];
                return null;
            case "LIB":
                if (M2Snapshot is null || _nodes.Count != 0 || p.Length != 10 || !TryCount(p[7], 511, out var lib) || lib != M2Libraries.Count ||
                    lib >= _m2LibraryCount || !IsHex(p[8]) || !IsHex(p[9]) || !M2Libraries.TryAdd(p[8], p[9])) return "A3_MESSAGE_MALFORMED";
                return null;
            case "ATTR":
                {
                    // ATTR|level|index|nameMac|valueMac
                    if (_nodes.Count == 0 || p.Length != 11 || !TryCount(p[7], MaxSubjects - 1, out var level) || level != _nodes.Count - 1 ||
                        !TryCount(p[8], MaxAttributes - 1, out var index) || index != _nodes[^1].Attributes.Count || index >= _nodes[^1].Count ||
                        !IsHex(p[9]) || !IsHex(p[10]) || !_nodes[^1].Attributes.TryAdd(p[9], p[10]))
                        return "A3_MESSAGE_MALFORMED";
                    _attributeTotal++;
                    return null;
                }
            case "END":
                {
                    if (_begin is null || p.Length != 9 || !TryCount(p[7], MaxSubjects, out var count) || !TryCount(p[8], MaxSubjects * MaxAttributes, out var total) ||
                        count != _begin.Count || count != _nodes.Count || total != _attributeTotal || M2Libraries.Count != _m2LibraryCount ||
                        (_nodes.Count > 0 && _nodes[^1].Attributes.Count != _nodes[^1].Count))
                        return "A3_MESSAGE_MALFORMED";
                    _ended = true;
                    return null;
                }
            default:
                return "A3_MESSAGE_MALFORMED";
        }
    }

    /// <summary>
    /// Host decision. <paramref name="execution"/> is A2's own evaluation of the same
    /// arm: the node is the raw target of the root event A2 bound and sealed.
    /// </summary>
    public TemplateOriginEvidence Evaluate(ExecutionProvenance execution, TemplateOriginSet? set)
    {
        lock (_gate)
        {
            if (!execution.IsSealed) return TemplateOriginEvidence.Unavailable(TemplateOriginStatus.InteractionNotBound);
            if (_violation is not null) return new TemplateOriginEvidence(TemplateOriginStatus.EvidenceRejected, _violation, null, null, []);
            if (_begin is null) return TemplateOriginEvidence.Unavailable(TemplateOriginStatus.RuntimeEvidenceUnavailable);
            if (!_ended) return new TemplateOriginEvidence(TemplateOriginStatus.EvidenceRejected, "A3_STREAM_INCOMPLETE", null, null, []);
            var ack = _authority.AckIdentity;
            var bound = _authority.BoundRoot;
            // The facts must describe the root event A2 bound in this acknowledged document.
            if (bound is null || _begin.TreeId != bound.Value.TreeId || _begin.EventIdentity != bound.Value.EventIdentity ||
                _begin.Instance != bound.Value.Instance || _begin.Instance == 0 || _begin.Epoch != ack.Epoch)
                return new TemplateOriginEvidence(TemplateOriginStatus.EvidenceRejected, "A3_BINDING_MISMATCH", null, null, []);
            var generation = ack.Document + ":" + ack.Epoch.ToString(CultureInfo.InvariantCulture);
            var records = new List<TemplateOriginRecord>();
            var matcher = new CandidateMatcher(_authority.ArmKeyForScript, set);
            foreach (var node in _nodes)
            {
                records.Add(EvaluateNode(node, set, ack.Epoch, generation, matcher));
            }
            if (_begin.Error && records.Count == 0)
                return new TemplateOriginEvidence(TemplateOriginStatus.RuntimeNodeNotStatic, "A3_RUNTIME_FACTS_ERROR", _begin.ObserverState, _begin.ObserverReason, []);
            if (records.Count == 0)
                return new TemplateOriginEvidence(TemplateOriginStatus.RuntimeNodeNotStatic, "A3_RAW_TARGET_NOT_ELEMENT", _begin.ObserverState, _begin.ObserverReason, []);
            return new TemplateOriginEvidence(TemplateOriginEvidence.Evaluated, null, _begin.ObserverState, _begin.ObserverReason, records);
        }
    }

    /// <summary>V12.7-A4 (read-only): the A3 facts and decision of one reported node.</summary>
    internal sealed record Anchor(int Level, string? Tag, string RuntimeId, bool Changed, IReadOnlyDictionary<string, string> Attributes,
        TemplateOriginRecord Record, CandidateCounts? Counts, TemplateCandidate? Candidate);

    /// <summary>
    /// V12.7-A4: A3's own per-node decision for the same arm, with the exact template
    /// candidate A3 resolved: the unique LITERAL candidate of a CONFIRMED binding, or
    /// the unique DYNAMIC_ATTRIBUTE candidate A3 deferred to A4 (every A3 runtime gate
    /// passed and no other construct of the complete set is compatible). A3 itself is
    /// unchanged: its record stays exactly what <see cref="Evaluate"/> reports.
    /// Returns a failure code instead when A3 has no evaluable node facts.
    /// </summary>
    internal (string? Failure, IReadOnlyList<Anchor> Nodes) Anchors(ExecutionProvenance execution, TemplateOriginSet? set)
    {
        lock (_gate)
        {
            if (!execution.IsSealed) return (TemplateOriginStatus.InteractionNotBound, []);
            if (_violation is not null) return (TemplateOriginStatus.EvidenceRejected, []);
            if (_begin is null) return (TemplateOriginStatus.RuntimeEvidenceUnavailable, []);
            if (!_ended) return (TemplateOriginStatus.EvidenceRejected, []);
            var ack = _authority.AckIdentity;
            var bound = _authority.BoundRoot;
            if (bound is null || _begin.TreeId != bound.Value.TreeId || _begin.EventIdentity != bound.Value.EventIdentity ||
                _begin.Instance != bound.Value.Instance || _begin.Instance == 0 || _begin.Epoch != ack.Epoch)
                return (TemplateOriginStatus.EvidenceRejected, []);
            var generation = ack.Document + ":" + ack.Epoch.ToString(CultureInfo.InvariantCulture);
            var matcher = new CandidateMatcher(_authority.ArmKeyForScript, set);
            var nodes = new List<Anchor>();
            foreach (var node in _nodes)
            {
                var record = EvaluateNode(node, set, ack.Epoch, generation, matcher, out var counts);
                TemplateCandidate? candidate = null;
                if (record.Status == TemplateOriginStatus.Confirmed) candidate = counts?.Single;
                else if (record.Status == TemplateOriginStatus.DynamicAttribute && counts is { Total: 1, Dynamic: 1 }) candidate = counts.DynamicSingle;
                nodes.Add(new Anchor(node.Level, node.Tag, node.RuntimeId, node.Changed, new Dictionary<string, string>(node.Attributes, StringComparer.Ordinal),
                    record, counts, candidate));
            }
            return (null, nodes);
        }
    }

    private TemplateOriginRecord EvaluateNode(Node node, TemplateOriginSet? set, int epoch, string generation, CandidateMatcher matcher) =>
        EvaluateNode(node, set, epoch, generation, matcher, out _);

    private TemplateOriginRecord EvaluateNode(Node node, TemplateOriginSet? set, int epoch, string generation, CandidateMatcher matcher, out CandidateCounts? matched)
    {
        matched = null;
        TemplateOriginRecord Unverified(string status, CandidateCounts? counts = null) =>
            new(node.Level, node.Tag, status, null, null, null, null, null, null, null, null, null, null, generation,
                node.Level.ToString(CultureInfo.InvariantCulture) + ":" + node.RuntimeId, TemplateOriginStatus.InstanceNotClaimed,
                counts?.Literal ?? 0, counts?.Dynamic ?? 0, counts?.Transform ?? 0, counts?.Repair ?? 0);

        if (set is null || !set.IsReady) return Unverified(TemplateOriginStatus.SourceSpanUnavailable);
        if (set.HasUnobservedParserRoot) return Unverified(TemplateOriginStatus.DynamicDom);
        // Parser-origin evidence exists only for the document's first generation.
        if (epoch != 0) return Unverified(TemplateOriginStatus.DocumentGeneration);
        if (!node.InDocument || !node.Html || node.Tag is null) return Unverified(TemplateOriginStatus.RuntimeNodeNotStatic);
        if (node.Limit) return Unverified(TemplateOriginStatus.RuntimeEvidenceLimit);
        if (!node.Tracked) return Unverified(_begin!.ObserverState == "OVERFLOW" ? TemplateOriginStatus.RuntimeEvidenceLimit : TemplateOriginStatus.DynamicDom);
        if (node.M2 && (!M2Verified || M2Snapshot != set.SnapshotSha256)) return Unverified(TemplateOriginStatus.DynamicDom);
        if (node.ParserRepair) return Unverified(TemplateOriginStatus.ParserRepair);
        if (node.Moved) return Unverified(TemplateOriginStatus.DynamicDom);
        if (node.Changed) return Unverified(TemplateOriginStatus.DynamicAttribute);

        var counts = matcher.Match(node.Tag, node.Attributes);
        matched = counts;
        if (counts.Total == 0) return Unverified(TemplateOriginStatus.NotFound, counts);
        if (counts.Literal == 1 && counts.Total == 1)
        {
            var candidate = counts.Single!;
            var file = set.Files[candidate.File];
            return new TemplateOriginRecord(node.Level, node.Tag, TemplateOriginStatus.Confirmed, file.RepositoryId, set.SnapshotSha256, file.Path, file.Kind,
                candidate.StartLine, candidate.StartColumn, candidate.EndLine, candidate.EndColumn, candidate.Id, candidate.StaticLocatorId, generation,
                node.Level.ToString(CultureInfo.InvariantCulture) + ":" + node.RuntimeId,
                candidate.InLoop ? TemplateOriginStatus.LoopMultiplicity : TemplateOriginStatus.InstanceNotClaimed,
                1, 0, 0, 0);
        }
        var status = counts.Literal >= 2 ? TemplateOriginStatus.Ambiguous
            : counts.Transform > 0 ? TemplateOriginStatus.Transform
            : counts.Repair > 0 ? TemplateOriginStatus.ParserRepair
            : TemplateOriginStatus.DynamicAttribute;
        return Unverified(status, counts);
    }

    internal sealed record CandidateCounts(int Literal, int Dynamic, int Transform, int Repair, TemplateCandidate? Single)
    {
        public int Total => Literal + Dynamic + Transform + Repair;

        /// <summary>V12.7-A4: the only compatible DYNAMIC_ATTRIBUTE candidate (null unless exactly one).</summary>
        public TemplateCandidate? DynamicSingle { get; init; }

        /// <summary>V12.7-A4: the compatible candidate records (not emitters or guards), for reason refinement only.</summary>
        public IReadOnlyList<TemplateCandidate> Compatible { get; init; } = [];
    }

    /// <summary>
    /// Exact compatibility of source candidates with one runtime node. The runtime
    /// attribute names and values arrive as HMACs keyed with the per-arm key; the
    /// server's source digests are keyed the same way here.
    /// </summary>
    internal sealed class CandidateMatcher(string armKeyHex, TemplateOriginSet? set)
    {
        // The HTML tree builder creates these without (or merges into) a start tag.
        private static readonly HashSet<string> MergedTags = new(StringComparer.Ordinal) { "html", "head", "body" };
        private static readonly HashSet<string> ImpliedTags = new(StringComparer.Ordinal) { "tbody", "tr", "colgroup", "p", "br" };

        private readonly byte[] _key = Convert.FromHexString(armKeyHex);
        private readonly Dictionary<string, string> _names = new(StringComparer.Ordinal);
        private readonly Dictionary<byte[], string> _values = new(ReferenceEqualityComparer.Instance);

        private string Mac(string hex) => Convert.ToHexString(HMACSHA256.HashData(_key, Encoding.ASCII.GetBytes(hex))).ToLowerInvariant();

        internal string NameMac(string name)
        {
            if (!_names.TryGetValue(name, out var mac))
            {
                var digest = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes("n\0" + name))).ToLowerInvariant();
                _names[name] = mac = Mac(digest);
            }
            return mac;
        }

        internal string ValueMac(byte[] sha256)
        {
            if (!_values.TryGetValue(sha256, out var mac)) _values[sha256] = mac = Mac(Convert.ToHexString(sha256).ToLowerInvariant());
            return mac;
        }

        public bool Compatible(TemplateCandidate candidate, IReadOnlyDictionary<string, string> runtime)
        {
            if (candidate.OpenAttributes) return true;
            var declared = new HashSet<string>(StringComparer.Ordinal);
            foreach (var attribute in candidate.Attributes)
            {
                var name = NameMac(attribute.Name);
                declared.Add(name);
                if (!runtime.TryGetValue(name, out var value))
                {
                    if (attribute.Required) return false;
                    continue;
                }
                if (attribute.ValueSha256 is { } sha && ValueMac(sha) != value) return false;
            }
            // The parser never adds an attribute the start tag did not carry.
            return runtime.Keys.All(declared.Contains);
        }

        public CandidateCounts Match(string tag, IReadOnlyDictionary<string, string> runtime)
        {
            int literal = 0, dynamic = 0, transform = 0, repair = 0;
            TemplateCandidate? single = null;
            TemplateCandidate? dynamicSingle = null;
            var compatible = new List<TemplateCandidate>();
            if (set is not null && set.ByTag.TryGetValue(tag, out var candidates))
            {
                foreach (var candidate in candidates)
                {
                    if (!Compatible(candidate, runtime)) continue;
                    if (compatible.Count < 64) compatible.Add(candidate);
                    switch (candidate.Class)
                    {
                        case "LITERAL": case "IDENTITY_TRANSFORM": literal++; single = candidate; break;
                        case "DYNAMIC_ATTRIBUTE": dynamic++; dynamicSingle = candidate; break;
                        case "TRANSFORM": transform++; break;
                        default: repair++; break;
                    }
                }
            }
            if (MergedTags.Contains(tag) || (ImpliedTags.Contains(tag) && runtime.Count == 0)) repair++;
            if (set is not null && ((set.EmitterTags.TryGetValue(tag, out var tagged) && tagged > 0) || (set.EmitterTags.TryGetValue("*", out var any) && any > 0)))
                transform++;
            if (set is not null && set.Guards.Count > 0) transform++;
            return new CandidateCounts(literal, dynamic, transform, repair, literal == 1 ? single : null)
            {
                DynamicSingle = dynamic == 1 ? dynamicSingle : null,
                Compatible = compatible
            };
        }
    }

    private static bool TryCount(string value, int max, out int number)
    {
        number = 0;
        return value.Length is > 0 and <= 10 && value.All(char.IsAsciiDigit) && (value.Length == 1 || value[0] != '0') &&
               int.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out number) && number <= max;
    }

    private static bool IsCode(string value) => value.Length is > 0 and <= 64 && value.All(character => character is >= 'A' and <= 'Z' or >= '0' and <= '9' or '_');
    private static bool IsHex(string value) => value.Length == 64 && value.All(character => character is >= '0' and <= '9' or >= 'a' and <= 'f');

    private static bool FixedEquals(string left, string right) =>
        left.Length == right.Length && CryptographicOperations.FixedTimeEquals(Encoding.ASCII.GetBytes(left), Encoding.ASCII.GetBytes(right));
}
