using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;

namespace Trace.Browser.Trace;

/// <summary>
/// V12.7-A4 Dynamic Attribute Engine: for an attribute of the runtime node of one
/// armed interaction, which exact source attribute definition produced it.
///
/// Authority chain: A2's bound runtime node, then A3's exact template candidate
/// for that node (A3 CONFIRMED, or the unique DYNAMIC_ATTRIBUTE candidate A3
/// deferred to A4 with every A3 runtime gate passed), then the source attribute
/// definition of that candidate named like the runtime attribute. Three TRACE-owned
/// inputs are combined here, never page claims:
///   1. <see cref="AttributeOriginSet"/>: the attribute definitions of every A3
///      candidate (spans, duplicates, quoting, syntax class), bound to the exact A3
///      set bytes and the snapshot, with its own SHA-256 receipt.
///   2. <see cref="TemplateOriginStream"/>: A3's runtime facts and decision.
///   3. <see cref="DynamicAttributeStream"/>: the closure's per-arm TRACET4 facts:
///      every attribute name written after the parse prefix, reflected-property
///      divergence and whether any ancestor was ever detached.
/// The engine proves ATTRIBUTE SOURCE EXPRESSION ORIGIN only. It never evaluates
/// Razor or C#, never compares an expression's value, and never claims which model
/// object or loop iteration supplied the value (APPLICATION DATA ORIGIN) or that the
/// deployed page runs the analyzed source (A8).
/// </summary>
internal static class DynamicAttributeStatus
{
    public const string Confirmed = "DYNAMIC_ATTRIBUTE_CONFIRMED";
    public const string A3Required = "UNVERIFIED_A3_TEMPLATE_ORIGIN_REQUIRED";
    public const string NotPresentInSource = "UNVERIFIED_ATTRIBUTE_NOT_PRESENT_IN_SOURCE";
    public const string Ambiguous = "UNVERIFIED_ATTRIBUTE_CANDIDATE_AMBIGUOUS";
    public const string Unsupported = "UNVERIFIED_DYNAMIC_EXPRESSION_UNSUPPORTED";
    public const string RuntimeMutation = "UNVERIFIED_DYNAMIC_ATTRIBUTE_RUNTIME_MUTATION";
    public const string Normalization = "UNVERIFIED_ATTRIBUTE_NORMALIZATION";
    public const string Boolean = "UNVERIFIED_BOOLEAN_ATTRIBUTE_SEMANTICS";
    public const string Encoding = "UNVERIFIED_ATTRIBUTE_ENCODING_TRANSFORM";
    public const string Spread = "UNVERIFIED_ATTRIBUTE_SPREAD_OR_DICTIONARY";
    public const string TagHelper = "UNVERIFIED_TAG_HELPER_TRANSFORM";
    public const string DynamicDom = "UNVERIFIED_DYNAMIC_DOM_REQUIRES_A5";
    public const string DocumentGeneration = "UNVERIFIED_DOCUMENT_GENERATION";
    public const string SourceAuthorityDeferred = "UNVERIFIED_SOURCE_AUTHORITY_DEFERRED_A8";
    public const string PropertyDivergence = "UNVERIFIED_ATTRIBUTE_PROPERTY_DIVERGENCE";
    public const string InjectionPossible = "UNVERIFIED_ATTRIBUTE_INJECTION_POSSIBLE";
    public const string EvidenceLimit = "UNVERIFIED_ATTRIBUTE_EVIDENCE_LIMIT";
    public const string SourceSpanUnavailable = "UNVERIFIED_SOURCE_SPAN_UNAVAILABLE";
    public const string RuntimeEvidenceUnavailable = "UNVERIFIED_A4_RUNTIME_EVIDENCE_UNAVAILABLE";
    public const string EvidenceRejected = "UNVERIFIED_A4_EVIDENCE_REJECTED";
    public const string InteractionNotBound = "UNVERIFIED_INTERACTION_NOT_BOUND";
    public const string ApplicationDataNotClaimed = "APPLICATION_DATA_ORIGIN_NOT_CLAIMED";
    /// <summary>The evaluated node carries no attribute: there is nothing to attribute (not a confirmation).</summary>
    public const string NoRuntimeAttribute = "A4_NO_RUNTIME_ATTRIBUTE";

    public const string EvidenceVersion = "trace.a4.dynamic-attribute/1";
    public const string GrammarVersion = "trace.a4.attribute-grammar/1";
    public const string DigestVersion = "trace.a4.runtime-attribute/1";

    // Provenance rules (see docs/BANK-V12-7-A4-DYNAMIC-ATTRIBUTE.md).
    public const string RuleLiteral = "A4-R1-LITERAL-UNWRITTEN/1";
    public const string RuleMemberData = "A4-R2-RAZOR-MEMBER-DATA/1";
    public const string RuleMemberConditional = "A4-R3-RAZOR-MEMBER-CONDITIONAL/1";
}

internal sealed record SourceAttribute(string Name, int Occurrences, string Syntax, string Quote, int Flags,
    int StartLine, int StartColumn, int EndLine, int EndColumn, int? ValueStartLine, int? ValueStartColumn, int? ValueEndLine, int? ValueEndColumn)
{
    public const int CharacterReference = 1;
    public const int CarriageReturn = 2;
    public const int UrlResolution = 4;
    /// <summary>A Razor fragment that is not a plain member chain: it may render raw content that closes the value.</summary>
    public const int RawCapable = 8;
    public const int TagHelperAttribute = 16;
}

internal sealed record AttributeCandidate(int Flags, SourceAttribute[] Attributes)
{
    public const int Injection = 1;
    public const int SpreadFlag = 2;
    public const int TagHelper = 4;
    public const int NameUnmodeled = 8;
}

/// <summary>The validated attribute origin set (server authority, SHA-256 receipt, bound to one A3 set).</summary>
internal sealed partial class AttributeOriginSet
{
    public const string Schema = "trace.pilot.attribute-origins/1";
    public const int MaxAttributes = 256;
    public const string Ready = "READY";

    private static readonly HashSet<string> Syntaxes = new(StringComparer.Ordinal) { "LITERAL", "RAZOR_MEMBER", "RAZOR_EXPLICIT", "RAZOR_MIXED", "RAZOR_OTHER" };
    private static readonly HashSet<string> Quotes = new(StringComparer.Ordinal) { "\"", "'", "UNQUOTED", "NONE" };

    private AttributeOriginSet(string state, string? reason) { State = state; Reason = reason; }

    public string State { get; }
    public string? Reason { get; }
    public string? SetSha256 { get; private init; }
    public IReadOnlyDictionary<string, AttributeCandidate> Candidates { get; private init; } = new Dictionary<string, AttributeCandidate>(StringComparer.Ordinal);
    /// <summary>Tags for which some candidate of the complete set can inject attributes.</summary>
    public IReadOnlySet<string> InjectionTags { get; private init; } = new HashSet<string>(StringComparer.Ordinal);
    public bool DictionaryGuard { get; private init; }

    public bool IsReady => State == Ready;

    public static AttributeOriginSet Unavailable(string reason) => new("UNAVAILABLE", reason);

    [System.Text.RegularExpressions.GeneratedRegex("^[a-f0-9]{64}$")]
    private static partial System.Text.RegularExpressions.Regex Sha256Pattern();

    [System.Text.RegularExpressions.GeneratedRegex("^[a-z_:][a-z0-9_:.-]{0,127}$")]
    private static partial System.Text.RegularExpressions.Regex AttributeNamePattern();

    [System.Text.RegularExpressions.GeneratedRegex("^[A-Z][A-Z0-9_]{0,63}$")]
    private static partial System.Text.RegularExpressions.Regex CodePattern();

    private static bool ExactKeys(JsonElement value, params string[] keys) =>
        value.ValueKind == JsonValueKind.Object &&
        value.EnumerateObject().Select(property => property.Name).OrderBy(name => name, StringComparer.Ordinal)
            .SequenceEqual(keys.OrderBy(name => name, StringComparer.Ordinal));

    /// <summary>
    /// Parses GET /__trace/attribute-origins against the validated A3 set it must
    /// describe. Any fault makes the whole set unavailable: a partial set could hide
    /// a duplicate, an injection-capable candidate or a changed syntax class.
    /// </summary>
    public static AttributeOriginSet Parse(JsonElement root, TemplateOriginSet? templates)
    {
        try
        {
            return ParseStrict(root, templates);
        }
        catch (Exception error) when (error is TraceSliceException or InvalidOperationException or FormatException or KeyNotFoundException or IndexOutOfRangeException)
        {
            return Unavailable(error is TraceSliceException slice ? slice.Message : "ATTRIBUTE_ORIGINS_MALFORMED");
        }
    }

    private static AttributeOriginSet ParseStrict(JsonElement root, TemplateOriginSet? templates)
    {
        var state = Js.AsString(Js.Get(root, "state"));
        if (Js.AsString(Js.Get(root, "schemaVersion")) != Schema) throw new TraceSliceException("ATTRIBUTE_ORIGINS_MALFORMED");
        if (state != Ready)
        {
            var reason = Js.AsString(Js.Get(root, "reason"));
            if (!ExactKeys(root, "reason", "schemaVersion", "state") || state is not ("ABSENT" or "REJECTED") || reason is null || !CodePattern().IsMatch(reason))
                throw new TraceSliceException("ATTRIBUTE_ORIGINS_MALFORMED");
            return new AttributeOriginSet(state, reason);
        }
        if (!ExactKeys(root, "schemaVersion", "set", "setSha256", "state")) throw new TraceSliceException("ATTRIBUTE_ORIGINS_MALFORMED");
        var set = root.GetProperty("set");
        var claimed = Js.AsString(Js.Get(root, "setSha256"));
        var actual = Convert.ToHexString(SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(set.GetRawText()))).ToLowerInvariant();
        if (claimed is null || !Sha256Pattern().IsMatch(claimed) || actual != claimed) throw new TraceSliceException("ATTRIBUTE_ORIGINS_HASH_MISMATCH");
        if (!ExactKeys(set, "attributeGrammar", "candidates", "guards", "snapshotSha256", "templateSetSha256") ||
            Js.AsString(Js.Get(set, "attributeGrammar")) != DynamicAttributeStatus.GrammarVersion)
            throw new TraceSliceException("ATTRIBUTE_ORIGINS_MALFORMED");
        // Bound to the exact A3 set (its receipt) and to the same snapshot.
        if (templates is null || !templates.IsReady) throw new TraceSliceException("ATTRIBUTE_ORIGINS_TEMPLATE_SET_UNAVAILABLE");
        if (Js.AsString(Js.Get(set, "templateSetSha256")) != templates.SetSha256) throw new TraceSliceException("ATTRIBUTE_ORIGINS_TEMPLATE_SET_MISMATCH");
        if (Js.AsString(Js.Get(set, "snapshotSha256")) != templates.SnapshotSha256) throw new TraceSliceException("ATTRIBUTE_ORIGINS_SNAPSHOT_MISMATCH");

        var byId = templates.AllCandidates.ToDictionary(candidate => candidate.Id, StringComparer.Ordinal);
        var list = set.GetProperty("candidates");
        // One record per A3 candidate, no more and no fewer.
        if (list.ValueKind != JsonValueKind.Array || list.GetArrayLength() != byId.Count) throw new TraceSliceException("ATTRIBUTE_ORIGINS_CANDIDATE_SET_MISMATCH");
        var names = new Dictionary<string, string>(StringComparer.Ordinal);
        string Intern(string value) { if (!names.TryGetValue(value, out var known)) names[value] = known = value; return known; }
        var candidates = new Dictionary<string, AttributeCandidate>(StringComparer.Ordinal);
        var injection = new HashSet<string>(StringComparer.Ordinal);
        string? previous = null;
        foreach (var item in list.EnumerateArray())
        {
            if (item.ValueKind != JsonValueKind.Array || item.GetArrayLength() != 3) throw new TraceSliceException("ATTRIBUTE_ORIGINS_MALFORMED");
            var id = item[0].ValueKind == JsonValueKind.String ? item[0].GetString()! : string.Empty;
            if (!byId.TryGetValue(id, out var template) || candidates.ContainsKey(id) || (previous is not null && string.CompareOrdinal(previous, id) >= 0))
                throw new TraceSliceException("ATTRIBUTE_ORIGINS_CANDIDATE_SET_MISMATCH");
            previous = id;
            var flags = Integer(item[1], 15);
            var attributes = item[2];
            if (attributes.ValueKind != JsonValueKind.Array || attributes.GetArrayLength() > MaxAttributes) throw new TraceSliceException("ATTRIBUTE_ORIGINS_MALFORMED");
            var parsed = new List<SourceAttribute>();
            foreach (var attribute in attributes.EnumerateArray()) parsed.Add(ParseAttribute(attribute, template, Intern));
            var occurrences = parsed.GroupBy(attribute => attribute.Name, StringComparer.Ordinal).ToDictionary(group => group.Key, group => group.Count(), StringComparer.Ordinal);
            if (parsed.Any(attribute => attribute.Occurrences != occurrences[attribute.Name])) throw new TraceSliceException("ATTRIBUTE_ORIGINS_MALFORMED");
            // Anchorable A3 classes must describe the same attribute names as A3. A3 reads
            // the first definition of each name (the tokenizer keeps the first): for a
            // LITERAL candidate every first definition is literal, for DYNAMIC_ATTRIBUTE one is not.
            if (template.Class is "LITERAL" or "DYNAMIC_ATTRIBUTE")
            {
                var a3Names = template.Attributes.Select(attribute => attribute.Name).OrderBy(name => name, StringComparer.Ordinal);
                var first = parsed.GroupBy(attribute => attribute.Name, StringComparer.Ordinal).Select(group => group.First()).ToList();
                if (!occurrences.Keys.OrderBy(name => name, StringComparer.Ordinal).SequenceEqual(a3Names, StringComparer.Ordinal) ||
                    (template.Class == "LITERAL" && first.Any(attribute => attribute.Syntax != "LITERAL")) ||
                    (template.Class == "DYNAMIC_ATTRIBUTE" && first.All(attribute => attribute.Syntax == "LITERAL")))
                    throw new TraceSliceException("ATTRIBUTE_ORIGINS_MALFORMED");
            }
            if ((flags & AttributeCandidate.Injection) != 0) injection.Add(template.Tag);
            candidates[id] = new AttributeCandidate(flags, [.. parsed]);
        }

        var guards = set.GetProperty("guards");
        if (guards.ValueKind != JsonValueKind.Array || guards.GetArrayLength() > 1) throw new TraceSliceException("ATTRIBUTE_ORIGINS_MALFORMED");
        var dictionary = false;
        foreach (var guard in guards.EnumerateArray())
        {
            if (guard.ValueKind != JsonValueKind.Array || guard.GetArrayLength() != 2 || guard[0].ValueKind != JsonValueKind.String ||
                guard[0].GetString() != "ATTRIBUTE_DICTIONARY_PRODUCER" || Integer(guard[1], int.MaxValue) < 1)
                throw new TraceSliceException("ATTRIBUTE_ORIGINS_MALFORMED");
            dictionary = true;
        }
        return new AttributeOriginSet(Ready, null)
        {
            SetSha256 = claimed,
            Candidates = candidates,
            InjectionTags = injection,
            DictionaryGuard = dictionary
        };
    }

    private static SourceAttribute ParseAttribute(JsonElement value, TemplateCandidate template, Func<string, string> intern)
    {
        if (value.ValueKind != JsonValueKind.Array || value.GetArrayLength() != 13) throw new TraceSliceException("ATTRIBUTE_ORIGINS_MALFORMED");
        var parts = value.EnumerateArray().ToArray();
        var name = parts[0].ValueKind == JsonValueKind.String ? parts[0].GetString()! : string.Empty;
        var syntax = parts[2].ValueKind == JsonValueKind.String ? parts[2].GetString()! : string.Empty;
        var quote = parts[3].ValueKind == JsonValueKind.String ? parts[3].GetString()! : string.Empty;
        var occurrences = Integer(parts[1], MaxAttributes);
        var flags = Integer(parts[4], 31);
        if (!AttributeNamePattern().IsMatch(name) || occurrences < 1 || !Syntaxes.Contains(syntax) || !Quotes.Contains(quote) ||
            (flags & ~(SourceAttribute.CharacterReference | SourceAttribute.CarriageReturn | SourceAttribute.UrlResolution | SourceAttribute.RawCapable |
                       SourceAttribute.TagHelperAttribute)) != 0)
            throw new TraceSliceException("ATTRIBUTE_ORIGINS_MALFORMED");
        var start = (Line: Integer(parts[5], int.MaxValue), Column: Integer(parts[6], int.MaxValue));
        var end = (Line: Integer(parts[7], int.MaxValue), Column: Integer(parts[8], int.MaxValue));
        var valueless = quote == "NONE";
        (int Line, int Column)? valueStart = parts[9].ValueKind == JsonValueKind.Null && parts[10].ValueKind == JsonValueKind.Null ? null
            : (Integer(parts[9], int.MaxValue), Integer(parts[10], int.MaxValue));
        (int Line, int Column)? valueEnd = parts[11].ValueKind == JsonValueKind.Null && parts[12].ValueKind == JsonValueKind.Null ? null
            : (Integer(parts[11], int.MaxValue), Integer(parts[12], int.MaxValue));
        static bool Before((int Line, int Column) a, (int Line, int Column) b) => a.Line < b.Line || (a.Line == b.Line && a.Column <= b.Column);
        var candidateStart = (template.StartLine, template.StartColumn);
        var candidateEnd = (template.EndLine, template.EndColumn);
        // Every definition is a non-empty span inside the A3 candidate's exact start tag.
        if (start.Line < 1 || !Before(start, end) || start == end || !Before(candidateStart, start) || !Before(end, candidateEnd) ||
            valueless != (valueStart is null) || valueless != (valueEnd is null) || (valueless && syntax != "LITERAL") ||
            (!valueless && (!Before(start, valueStart!.Value) || !Before(valueStart.Value, valueEnd!.Value) || !Before(valueEnd.Value, end))))
            throw new TraceSliceException("ATTRIBUTE_ORIGINS_MALFORMED");
        return new SourceAttribute(intern(name), occurrences, intern(syntax), intern(quote), flags, start.Line, start.Column, end.Line, end.Column,
            valueStart?.Line, valueStart?.Column, valueEnd?.Line, valueEnd?.Column);
    }

    private static int Integer(JsonElement value, int max) =>
        value.ValueKind == JsonValueKind.Number && value.TryGetInt32(out var number) && number >= 0 && number <= max
            ? number
            : throw new TraceSliceException("ATTRIBUTE_ORIGINS_MALFORMED");
}

/// <summary>One A4 decision: one attribute of one evaluated runtime node (or the node itself when no attribute can be evaluated).</summary>
internal sealed record DynamicAttributeRecord(
    int Level,
    string? RuntimeTag,
    string Status,
    string? Detail,
    string? AttributeName,
    string RuntimePresence,
    string? RuntimeAttributeDigest,
    string? RepositoryId,
    string? AnalyzedSnapshotSha256,
    string? SourcePath,
    string? TemplateCandidateId,
    (int Line, int Column)? TemplateStart,
    (int Line, int Column)? TemplateEnd,
    (int Line, int Column)? AttributeStart,
    (int Line, int Column)? AttributeEnd,
    string? SyntaxKind,
    (int Line, int Column)? ExpressionStart,
    (int Line, int Column)? ExpressionEnd,
    string? ProvenanceRule,
    string RuntimeDocumentGeneration,
    string RuntimeNodeIdentity,
    string RuntimeInstance)
{
    public string AttributeProvenance => Status == DynamicAttributeStatus.Confirmed ? "CONFIRMED" : "UNVERIFIED";
    public string SourceAuthority => "UNVERIFIED";
    public string SourceAuthorityReason => DynamicAttributeStatus.SourceAuthorityDeferred;
    public string ApplicationDataOrigin => DynamicAttributeStatus.ApplicationDataNotClaimed;
    public string EvidenceVersion => DynamicAttributeStatus.EvidenceVersion;
    public string GrammarVersion => DynamicAttributeStatus.GrammarVersion;

    private static string At((int Line, int Column)? value) => value is { } position ? position.Line + ":" + position.Column : "-";

    public string Describe() =>
        $"[{Level} {RuntimeTag ?? "-"}] {AttributeName ?? "-"} {RuntimePresence} {Status}" + (Detail is not null ? $" ({Detail})" : string.Empty) +
        (SourcePath is not null && AttributeStart is not null
            ? $" | {RepositoryId}:{SourcePath}:{At(AttributeStart)}-{At(AttributeEnd)} {SyntaxKind}" +
              (ExpressionStart is not null ? $" ifade {At(ExpressionStart)}-{At(ExpressionEnd)}" : string.Empty)
            : string.Empty) +
        (Status == DynamicAttributeStatus.Confirmed ? $" | kural {ProvenanceRule} | uygulama verisi: {ApplicationDataOrigin} | ornek: {RuntimeInstance}" : string.Empty);
}

/// <summary>The A4 result of one interaction; records are host decisions only.</summary>
internal sealed record DynamicAttributeEvidence(string State, string? Reason, string? RuntimeObserverState, string? RuntimeObserverReason,
    IReadOnlyList<DynamicAttributeRecord> Records)
{
    public const string Evaluated = "EVALUATED";

    public static DynamicAttributeEvidence Unavailable(string reason) => new(reason, reason, null, null, []);

    public int ConfirmedCount => Records.Count(record => record.Status == DynamicAttributeStatus.Confirmed);

    public string AttributeProvenance => ConfirmedCount > 0 ? "CONFIRMED" : "UNVERIFIED";

    public string PrimaryStatus => Records.FirstOrDefault(record => record.Level == 0)?.Status ?? Reason ??
        (State == Evaluated ? DynamicAttributeStatus.NoRuntimeAttribute : DynamicAttributeStatus.RuntimeEvidenceUnavailable);
}

/// <summary>
/// The per-arm TRACET4 stream of the document-start closure. Same header and
/// authentication as TRACET1; a message with the arm key must fit an exact,
/// gap-free grammar or the whole A4 result is refused.
/// </summary>
internal sealed class DynamicAttributeStream
{
    public const string Prefix = "TRACET4|";
    public const int MaxSubjects = 9;
    public const int MaxAttributes = 64;
    public const int MaxWrites = 64;
    public const int MaxMessages = 1 + MaxSubjects * (1 + MaxAttributes + MaxWrites) + 1;

    private static readonly HashSet<string> States = new(StringComparer.Ordinal) { "PREFIX", "RUNNING", "OVERFLOW", "UNAVAILABLE", "ERROR" };
    private static readonly HashSet<string> Lineages = new(StringComparer.Ordinal) { "OK", "MOVED", "UNTRACKED", "DETACHED", "LIMIT" };
    // HTML boolean attributes: presence is their meaning; Razor renders `true` as the name.
    private static readonly HashSet<string> BooleanAttributes = new(StringComparer.Ordinal)
    {
        "allowfullscreen", "async", "autofocus", "autoplay", "checked", "controls", "default", "defer", "disabled", "formnovalidate", "hidden",
        "inert", "ismap", "itemscope", "loop", "multiple", "muted", "nomodule", "novalidate", "open", "playsinline", "readonly", "required",
        "reversed", "selected", "shadowrootclonable", "shadowrootdelegatesfocus", "shadowrootserializable", "truespeed"
    };

    private sealed record Begin(int TreeId, int EventIdentity, int Instance, string State, string Reason, int Epoch, bool Error, int Count);

    private sealed class Node(int level, string runtimeId, string lineage, bool overflow, bool limit, int count, int written)
    {
        public int Level { get; } = level;
        public string RuntimeId { get; } = runtimeId;
        public string Lineage { get; } = lineage;
        public bool Overflow { get; } = overflow;
        public bool Limit { get; } = limit;
        public int Count { get; } = count;
        public int Written { get; } = written;
        public List<(string NameMac, bool Divergent)> Attributes { get; } = [];
        public HashSet<string> Writes { get; } = new(StringComparer.Ordinal);
        public int WriteMessages { get; set; }
    }

    private readonly object _gate = new();
    private readonly ExecutionAuthority _authority;
    private readonly List<Node> _nodes = [];
    private readonly List<string> _bodies = [];
    private int _expected = 1;
    private int _attributeTotal;
    private int _writeTotal;
    private Begin? _begin;
    private bool _ended;
    private string? _violation;

    public DynamicAttributeStream(ExecutionAuthority authority) => _authority = authority;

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
            if (ack.Document is null) { _violation = "A4_ARM_NOT_AUTHENTICATED"; return true; }
            if (parts[3] != ack.Document) { _violation = "A4_DOCUMENT_MISMATCH"; return true; }
            if (!TryCount(parts[4], int.MaxValue, out var epoch) || epoch != ack.Epoch) { _violation = "A4_EPOCH_MISMATCH"; return true; }
            if (!TryCount(parts[5], MaxMessages, out var sequence) || sequence != _expected) { _violation = "A4_STREAM_SEQUENCE"; return true; }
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
        if (_ended) return "A4_MESSAGE_AFTER_END";
        var last = _nodes.Count > 0 ? _nodes[^1] : null;
        bool Complete(Node? node) => node is null || (node.Attributes.Count == node.Count && node.WriteMessages == node.Written);
        switch (p[6])
        {
            case "BEGIN":
                {
                    // BEGIN|tree|eventIdentity|instance|state|reason|epochAtBind|error|subjects
                    if (_begin is not null || p.Length != 15 || !TryCount(p[7], 1_000_000, out var tree) || !TryCount(p[8], 1_000_000, out var identity) ||
                        !TryCount(p[9], 1_000_000, out var instance) || !States.Contains(p[10]) || !(p[11] == "-" || IsCode(p[11])) ||
                        !TryCount(p[12], int.MaxValue, out var epoch) || p[13] is not ("0" or "1") || !TryCount(p[14], MaxSubjects, out var count))
                        return "A4_MESSAGE_MALFORMED";
                    _begin = new Begin(tree, identity, instance, p[10], p[11], epoch, p[13] == "1", count);
                    return null;
                }
            case "NODE":
                {
                    // NODE|level|runtimeId|lineage|overflow|limit|attributeCount|writtenCount
                    if (_begin is null || p.Length != 14 || !TryCount(p[7], MaxSubjects - 1, out var level) || level != _nodes.Count || level >= _begin.Count ||
                        !TryCount(p[8], int.MaxValue, out _) || !Lineages.Contains(p[9]) || p[10] is not ("0" or "1") || p[11] is not ("0" or "1") ||
                        !TryCount(p[12], MaxAttributes, out var attributes) || !TryCount(p[13], MaxWrites, out var written) ||
                        !Complete(last) || (p[11] == "1" && attributes != 0))
                        return "A4_MESSAGE_MALFORMED";
                    _nodes.Add(new Node(level, p[8], p[9], p[10] == "1", p[11] == "1", attributes, written));
                    return null;
                }
            case "ATTR":
                {
                    // ATTR|level|index|nameMac|divergent (all ATTRs of a node precede its WRITEs)
                    if (last is null || p.Length != 11 || !TryCount(p[7], MaxSubjects - 1, out var level) || level != last.Level ||
                        !TryCount(p[8], MaxAttributes - 1, out var index) || index != last.Attributes.Count || index >= last.Count || last.WriteMessages != 0 ||
                        !IsHex(p[9]) || p[10] is not ("0" or "1") || last.Attributes.Any(item => item.NameMac == p[9]))
                        return "A4_MESSAGE_MALFORMED";
                    last.Attributes.Add((p[9], p[10] == "1"));
                    _attributeTotal++;
                    return null;
                }
            case "WRITE":
                {
                    // WRITE|level|index|nameMac
                    if (last is null || p.Length != 10 || !TryCount(p[7], MaxSubjects - 1, out var level) || level != last.Level ||
                        !TryCount(p[8], MaxWrites - 1, out var index) || index != last.WriteMessages || index >= last.Written ||
                        last.Attributes.Count != last.Count || !IsHex(p[9]) || !last.Writes.Add(p[9]))
                        return "A4_MESSAGE_MALFORMED";
                    last.WriteMessages++;
                    _writeTotal++;
                    return null;
                }
            case "END":
                {
                    if (_begin is null || p.Length != 10 || !TryCount(p[7], MaxSubjects, out var count) || !TryCount(p[8], MaxSubjects * MaxAttributes, out var attributes) ||
                        !TryCount(p[9], MaxSubjects * MaxWrites, out var writes) || count != _begin.Count || count != _nodes.Count ||
                        attributes != _attributeTotal || writes != _writeTotal || !Complete(last))
                        return "A4_MESSAGE_MALFORMED";
                    _ended = true;
                    return null;
                }
            default:
                return "A4_MESSAGE_MALFORMED";
        }
    }

    /// <summary>
    /// Host decision. <paramref name="execution"/> is A2's evaluation of the same arm;
    /// <paramref name="origin"/> is A3's stream of the same arm.
    /// </summary>
    public DynamicAttributeEvidence Evaluate(ExecutionProvenance execution, TemplateOriginStream? origin, TemplateOriginSet? templates, AttributeOriginSet? attributes)
    {
        lock (_gate)
        {
            if (!execution.IsSealed) return DynamicAttributeEvidence.Unavailable(DynamicAttributeStatus.InteractionNotBound);
            if (_violation is not null) return new DynamicAttributeEvidence(DynamicAttributeStatus.EvidenceRejected, _violation, null, null, []);
            if (_begin is null) return DynamicAttributeEvidence.Unavailable(DynamicAttributeStatus.RuntimeEvidenceUnavailable);
            if (!_ended) return new DynamicAttributeEvidence(DynamicAttributeStatus.EvidenceRejected, "A4_STREAM_INCOMPLETE", null, null, []);
            var ack = _authority.AckIdentity;
            var bound = _authority.BoundRoot;
            if (bound is null || _begin.TreeId != bound.Value.TreeId || _begin.EventIdentity != bound.Value.EventIdentity ||
                _begin.Instance != bound.Value.Instance || _begin.Instance == 0 || _begin.Epoch != ack.Epoch)
                return new DynamicAttributeEvidence(DynamicAttributeStatus.EvidenceRejected, "A4_BINDING_MISMATCH", _begin.State, _begin.Reason, []);
            if (origin is null) return new DynamicAttributeEvidence(DynamicAttributeStatus.A3Required, TemplateOriginStatus.RuntimeEvidenceUnavailable, _begin.State, _begin.Reason, []);
            var (failure, anchors) = origin.Anchors(execution, templates);
            if (failure is not null) return new DynamicAttributeEvidence(DynamicAttributeStatus.A3Required, failure, _begin.State, _begin.Reason, []);
            // Both streams describe the same subjects: same count, node identities and attribute names.
            if (anchors.Count != _nodes.Count) return new DynamicAttributeEvidence(DynamicAttributeStatus.EvidenceRejected, "A4_A3_SUBJECT_MISMATCH", _begin.State, _begin.Reason, []);
            for (var i = 0; i < anchors.Count; i++)
            {
                var node = _nodes[i];
                var anchor = anchors[i];
                if (anchor.RuntimeId != node.RuntimeId || (!node.Limit && (anchor.Attributes.Count != node.Count || node.Attributes.Any(item => !anchor.Attributes.ContainsKey(item.NameMac)))))
                    return new DynamicAttributeEvidence(DynamicAttributeStatus.EvidenceRejected, "A4_A3_SUBJECT_MISMATCH", _begin.State, _begin.Reason, []);
            }
            if (_begin.Error && _nodes.Count == 0)
                return new DynamicAttributeEvidence(DynamicAttributeStatus.RuntimeEvidenceUnavailable, "A4_RUNTIME_FACTS_ERROR", _begin.State, _begin.Reason, []);
            var generation = ack.Document + ":" + ack.Epoch.ToString(CultureInfo.InvariantCulture);
            var matcher = new TemplateOriginStream.CandidateMatcher(_authority.ArmKeyForScript, templates);
            var records = new List<DynamicAttributeRecord>();
            for (var i = 0; i < anchors.Count; i++) EvaluateNode(_nodes[i], anchors[i], ack.Epoch, generation, templates, attributes, matcher, records);
            return new DynamicAttributeEvidence(DynamicAttributeEvidence.Evaluated, null, _begin.State, _begin.Reason, records);
        }
    }

    private void EvaluateNode(Node node, TemplateOriginStream.Anchor anchor, int epoch, string generation, TemplateOriginSet? templates,
        AttributeOriginSet? set, TemplateOriginStream.CandidateMatcher matcher, List<DynamicAttributeRecord> records)
    {
        var identity = node.Level.ToString(CultureInfo.InvariantCulture) + ":" + node.RuntimeId;
        void NodeRecord(string status, string? detail) =>
            records.Add(new DynamicAttributeRecord(node.Level, anchor.Tag, status, detail, null, "-", null, null, null, null, null, null, null, null, null, null, null, null,
                null, generation, identity, TemplateOriginStatus.InstanceNotClaimed));

        // 1. Document generation: parser-origin and lineage evidence exist only in generation zero.
        if (epoch != 0 || _begin!.Epoch != 0) { NodeRecord(DynamicAttributeStatus.DocumentGeneration, null); return; }
        // 2. A3 authority: an exact template candidate, never a weaker rematch.
        var candidate = anchor.Candidate;
        if (candidate is null) { NodeRecord(A3Reason(anchor, set), anchor.Record.Status); return; }
        // 3. The attribute definitions of exactly that candidate.
        if (set is null || !set.IsReady || templates is null || !set.Candidates.TryGetValue(candidate.Id, out var source))
        {
            NodeRecord(DynamicAttributeStatus.SourceSpanUnavailable, set?.Reason ?? "ATTRIBUTE_ORIGINS_UNAVAILABLE");
            return;
        }
        // 4. Runtime lineage evidence of this document.
        if (_begin.State == "OVERFLOW") { NodeRecord(DynamicAttributeStatus.EvidenceLimit, _begin.Reason); return; }
        if (_begin.State is not ("PREFIX" or "RUNNING")) { NodeRecord(DynamicAttributeStatus.RuntimeEvidenceUnavailable, _begin.State + "/" + _begin.Reason); return; }
        if (node.Lineage == "LIMIT" || node.Overflow || node.Limit) { NodeRecord(DynamicAttributeStatus.EvidenceLimit, node.Lineage == "LIMIT" ? "A4_CHAIN_LIMIT" : "A4_NODE_LIMIT"); return; }
        if (node.Lineage != "OK") { NodeRecord(DynamicAttributeStatus.DynamicDom, "A4_LINEAGE_" + node.Lineage); return; }
        // 5. An unquoted Razor value anywhere in the snapshot can add attributes to an
        //    element of this tag that no exact candidate declares: the A3 uniqueness this
        //    binding rests on does not hold for attribute provenance.
        if (set.InjectionTags.Contains(candidate.Tag)) { NodeRecord(DynamicAttributeStatus.InjectionPossible, "UNQUOTED_RAZOR_ATTRIBUTE_VALUE"); return; }
        if ((source.Flags & AttributeCandidate.SpreadFlag) != 0) { NodeRecord(DynamicAttributeStatus.Spread, null); return; }
        if ((source.Flags & AttributeCandidate.TagHelper) != 0) { NodeRecord(DynamicAttributeStatus.TagHelper, null); return; }

        var file = templates.Files[candidate.File];
        var byMac = source.Attributes.GroupBy(attribute => attribute.Name, StringComparer.Ordinal)
            .ToDictionary(group => matcher.NameMac(group.Key), group => group.ToArray(), StringComparer.Ordinal);
        var runtimeNames = new HashSet<string>(node.Attributes.Select(item => item.NameMac), StringComparer.Ordinal);
        // A non-member Razor fragment in this start tag may render raw content that
        // closes its value and supplies another attribute: its siblings are not provable.
        var rawSibling = source.Attributes.Any(attribute => (attribute.Flags & SourceAttribute.RawCapable) != 0);
        var instance = candidate.InLoop ? TemplateOriginStatus.LoopMultiplicity : TemplateOriginStatus.InstanceNotClaimed;

        DynamicAttributeRecord Record(string status, string? detail, SourceAttribute? attribute, string presence, string? digest, string? rule) =>
            new(node.Level, anchor.Tag, status, detail, attribute?.Name, presence, digest, file.RepositoryId, templates.SnapshotSha256, file.Path, candidate.Id,
                (candidate.StartLine, candidate.StartColumn), (candidate.EndLine, candidate.EndColumn),
                attribute is null ? null : (attribute.StartLine, attribute.StartColumn), attribute is null ? null : (attribute.EndLine, attribute.EndColumn),
                attribute?.Syntax,
                attribute is { Syntax: "RAZOR_MEMBER" or "RAZOR_EXPLICIT", ValueStartLine: { } sl } ? (sl, attribute.ValueStartColumn!.Value) : null,
                attribute is { Syntax: "RAZOR_MEMBER" or "RAZOR_EXPLICIT", ValueEndLine: { } el } ? (el, attribute.ValueEndColumn!.Value) : null,
                rule, generation, identity, status == DynamicAttributeStatus.Confirmed ? instance : TemplateOriginStatus.InstanceNotClaimed);

        foreach (var (nameMac, divergent) in node.Attributes)
        {
            var valueMac = anchor.Attributes[nameMac];
            var digest = Convert.ToHexString(SHA256.HashData(System.Text.Encoding.UTF8.GetBytes(DynamicAttributeStatus.DigestVersion + "\0" + nameMac + "\0" + valueMac))).ToLowerInvariant();
            if (!byMac.TryGetValue(nameMac, out var definitions)) { records.Add(Record(DynamicAttributeStatus.NotPresentInSource, null, null, "PRESENT", digest, null)); continue; }
            var attribute = definitions[0];
            var (status, detail, rule) = Decide(attribute, definitions.Length, node.Writes.Contains(nameMac), divergent, anchor.Changed, rawSibling, valueMac, candidate, matcher);
            records.Add(Record(status, detail, attribute, "PRESENT", digest, rule));
        }
        // Source definitions without a runtime attribute: Razor omits a conditional
        // attribute for null/false; A4 does not model which value was rendered.
        foreach (var (nameMac, definitions) in byMac)
        {
            if (runtimeNames.Contains(nameMac)) continue;
            var attribute = definitions[0];
            var status = definitions.Length > 1 ? DynamicAttributeStatus.Ambiguous
                : node.Writes.Contains(nameMac) || anchor.Changed ? DynamicAttributeStatus.RuntimeMutation
                : attribute.Syntax == "LITERAL" ? DynamicAttributeStatus.Normalization
                : DynamicAttributeStatus.Boolean;
            records.Add(Record(status, status == DynamicAttributeStatus.Boolean ? "CONDITIONAL_ATTRIBUTE_OMISSION_UNMODELED" : null, attribute, "ABSENT", null, null));
        }
    }

    private static (string Status, string? Detail, string? Rule) Decide(SourceAttribute attribute, int occurrences, bool written, bool divergent, bool changed,
        bool rawSibling, string valueMac, TemplateCandidate candidate, TemplateOriginStream.CandidateMatcher matcher)
    {
        // The tokenizer keeps the first of duplicate names; which definition wins
        // depends on rendered values (a conditional first twin may be omitted).
        if (occurrences > 1) return (DynamicAttributeStatus.Ambiguous, "DUPLICATE_ATTRIBUTE_DEFINITION", null);
        // Any write after the parser created the attribute, including a same-value
        // write or a later restore, ends source provenance.
        if (written || changed) return (DynamicAttributeStatus.RuntimeMutation, written ? "ATTRIBUTE_WRITTEN_AFTER_PARSE" : "A3_ATTRIBUTES_CHANGED", null);
        if (rawSibling && (attribute.Flags & SourceAttribute.RawCapable) == 0)
            return (DynamicAttributeStatus.InjectionPossible, "RAW_CAPABLE_EXPRESSION_IN_START_TAG", null);
        if ((attribute.Flags & (SourceAttribute.TagHelperAttribute | SourceAttribute.UrlResolution)) != 0) return (DynamicAttributeStatus.TagHelper, null, null);
        string? rule;
        switch (attribute.Syntax)
        {
            case "LITERAL":
                if (attribute.Quote == "UNQUOTED") return (DynamicAttributeStatus.Normalization, "UNQUOTED_LITERAL", null);
                if ((attribute.Flags & SourceAttribute.CharacterReference) != 0) return (DynamicAttributeStatus.Encoding, "CHARACTER_REFERENCE", null);
                if ((attribute.Flags & SourceAttribute.CarriageReturn) != 0) return (DynamicAttributeStatus.Normalization, "CARRIAGE_RETURN", null);
                // The exact tokenizer value A3 digested must be the runtime value.
                var a3 = candidate.Attributes.FirstOrDefault(item => item.Name == attribute.Name);
                if (a3?.ValueSha256 is not { } sha || matcher.ValueMac(sha) != valueMac) return (DynamicAttributeStatus.Normalization, "LITERAL_VALUE_MISMATCH", null);
                rule = DynamicAttributeStatus.RuleLiteral;
                break;
            case "RAZOR_MEMBER":
                if (attribute.Quote is not ("\"" or "'")) return (DynamicAttributeStatus.Unsupported, "UNQUOTED_EXPRESSION", null);
                if (BooleanAttributes.Contains(attribute.Name)) return (DynamicAttributeStatus.Boolean, "HTML_BOOLEAN_ATTRIBUTE", null);
                var data = attribute.Name.StartsWith("data-", StringComparison.Ordinal);
                // A conditional attribute renders boolean true as its own name.
                if (!data && matcher.ValueMac(SHA256.HashData(System.Text.Encoding.UTF8.GetBytes("a\0" + attribute.Name + "\0" + attribute.Name))) == valueMac)
                    return (DynamicAttributeStatus.Boolean, "CONDITIONAL_BOOLEAN_TRUE_FORM", null);
                rule = data ? DynamicAttributeStatus.RuleMemberData : DynamicAttributeStatus.RuleMemberConditional;
                break;
            default:
                return (DynamicAttributeStatus.Unsupported, attribute.Syntax, null);
        }
        if (divergent) return (DynamicAttributeStatus.PropertyDivergence, "REFLECTED_PROPERTY_DIVERGED", null);
        return (DynamicAttributeStatus.Confirmed, null, rule);
    }

    // Why A3 gave no exact template candidate, in A4's terms.
    private static string A3Reason(TemplateOriginStream.Anchor anchor, AttributeOriginSet? set)
    {
        var counts = anchor.Counts;
        return anchor.Record.Status switch
        {
            TemplateOriginStatus.DocumentGeneration => DynamicAttributeStatus.DocumentGeneration,
            TemplateOriginStatus.DynamicDom => DynamicAttributeStatus.DynamicDom,
            TemplateOriginStatus.RuntimeEvidenceLimit => DynamicAttributeStatus.EvidenceLimit,
            TemplateOriginStatus.DynamicAttribute when anchor.Changed => DynamicAttributeStatus.RuntimeMutation,
            TemplateOriginStatus.DynamicAttribute or TemplateOriginStatus.Ambiguous when counts is not null && counts.Literal + counts.Dynamic >= 2 => DynamicAttributeStatus.Ambiguous,
            // The named reason of a compatible candidate first; a snapshot-wide
            // dictionary producer only when no compatible candidate explains the transform.
            TemplateOriginStatus.Transform when counts is not null && set is { IsReady: true } &&
                counts.Compatible.Any(item => set.Candidates.TryGetValue(item.Id, out var record) && (record.Flags & AttributeCandidate.SpreadFlag) != 0)
                => DynamicAttributeStatus.Spread,
            TemplateOriginStatus.Transform when counts is not null && set is { IsReady: true } &&
                counts.Compatible.Any(item => set.Candidates.TryGetValue(item.Id, out var record) && (record.Flags & AttributeCandidate.TagHelper) != 0)
                => DynamicAttributeStatus.TagHelper,
            TemplateOriginStatus.Transform when set is { IsReady: true, DictionaryGuard: true } => DynamicAttributeStatus.Spread,
            TemplateOriginStatus.Transform => DynamicAttributeStatus.TagHelper,
            _ => DynamicAttributeStatus.A3Required
        };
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
        left.Length == right.Length && CryptographicOperations.FixedTimeEquals(System.Text.Encoding.ASCII.GetBytes(left), System.Text.Encoding.ASCII.GetBytes(right));
}
