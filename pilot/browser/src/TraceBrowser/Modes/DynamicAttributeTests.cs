using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Trace.Browser.Testing;
using Trace.Browser.Trace;

namespace Trace.Browser.Modes;

/// <summary>
/// V12.7-A4 host tests (--test-suite): the attribute origin set grammar, receipt and
/// A3 binding, the authenticated TRACET4 stream, and the evaluator's fail-closed
/// precedence. Every stream is exactly what the genuine closure would post, or a
/// named forgery of it.
/// </summary>
internal static class DynamicAttributeTests
{
    private const string Doc = "0123456789abcdef0123456789abcdef";
    private const string Snapshot = "5f1c3a0b2e4d6f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708";

    private static string Sha(string text) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(text))).ToLowerInvariant();

    /// <summary>One source attribute definition of a candidate (A4 projection) and its A3 view.</summary>
    private sealed record Attr(string Name, string Syntax = "LITERAL", string? Value = null, string Quote = "\"", int Flags = 0, int Occurrences = 1);

    private sealed record Candidate(string Id, string Tag, string Class, Attr[] Attributes, bool Open = false, bool Loop = false, int CandidateFlags = 0,
        string File = "Web/Views/Account/Attributes.cshtml", int Line = 9, int Column = 4);

    private static string SetA3(IEnumerable<Candidate> candidates, IEnumerable<(string Tag, int Count)>? emitters = null, string snapshot = Snapshot)
    {
        var list = candidates.OrderBy(item => item.Id, StringComparer.Ordinal).ToList();
        var files = list.Select(item => item.File).Distinct(StringComparer.Ordinal).OrderBy(item => item, StringComparer.Ordinal).ToList();
        var rows = list.Select(item =>
        {
            // A3 reads the first definition of each name; dynamic values have no digest and are droppable.
            var first = item.Attributes.GroupBy(attribute => attribute.Name).Select(group => group.First());
            var attributes = item.Open ? [] : first.Select(attribute => attribute.Syntax == "LITERAL"
                ? $"[\"{attribute.Name}\",\"{Sha("a\0" + attribute.Name + "\0" + (attribute.Value ?? string.Empty))}\",1]"
                : $"[\"{attribute.Name}\",null,0]");
            return $"[\"{item.Id}\",{files.IndexOf(item.File)},\"{item.Tag}\",\"{item.Class}\",{(item.Open ? 1 : 0)},{(item.Loop ? 1 : 0)},{item.Line},{item.Column},{item.Line},{item.Column + 20},null,[" +
                   string.Join(',', attributes) + "]]";
        });
        var pairs = string.Join(',', (emitters ?? []).OrderBy(item => item.Tag, StringComparer.Ordinal).Select(item => $"[\"{item.Tag}\",{item.Count}]"));
        var set = "{\"candidates\":[" + string.Join(',', rows) + "],\"emissionModelVersion\":\"trace.a3.emission-model/1\",\"emitterTags\":[" + pairs + "]," +
            "\"files\":[" + string.Join(',', files.Select(file => $"[\"bank-web\",\"{file}\",\"{(file.EndsWith(".cshtml", StringComparison.Ordinal) ? "RAZOR" : "HTML")}\",\"{Sha(file)}\"]")) + "],\"guards\":[],\"snapshotSha256\":\"" + snapshot + "\"}";
        return "{\"schemaVersion\":\"trace.pilot.template-origins/1\",\"set\":" + set + ",\"setSha256\":\"" + Sha(set) + "\",\"state\":\"READY\"}";
    }

    private static string AttributeTuple(Candidate candidate, Attr attribute, int index)
    {
        var start = candidate.Column + 1 + index * 3;
        var value = attribute.Quote == "NONE" ? "null,null,null,null" : $"{candidate.Line},{start + 1},{candidate.Line},{start + 1}";
        var quote = attribute.Quote == "\"" ? "\"\\\"\"" : "\"" + attribute.Quote + "\"";
        return $"[\"{attribute.Name}\",{attribute.Occurrences},\"{attribute.Syntax}\",{quote},{attribute.Flags}," +
               $"{candidate.Line},{start},{candidate.Line},{start + 2},{value}]";
    }

    private static string SetA4(IEnumerable<Candidate> candidates, string templateSetSha256, bool dictionary = false, string snapshot = Snapshot,
        Func<string, string>? tamper = null, bool reversed = false)
    {
        var ordered = candidates.OrderBy(item => item.Id, StringComparer.Ordinal);
        var rows = (reversed ? ordered.Reverse() : ordered)
            .Select(item => $"[\"{item.Id}\",{item.CandidateFlags},[" + string.Join(',', item.Attributes.Select((attribute, index) => AttributeTuple(item, attribute, index))) + "]]");
        var set = "{\"attributeGrammar\":\"trace.a4.attribute-grammar/1\",\"candidates\":[" + string.Join(',', rows) + "],\"guards\":[" +
            (dictionary ? "[\"ATTRIBUTE_DICTIONARY_PRODUCER\",1]" : string.Empty) + "],\"snapshotSha256\":\"" + snapshot + "\",\"templateSetSha256\":\"" + templateSetSha256 + "\"}";
        if (tamper is not null) set = tamper(set);
        return "{\"schemaVersion\":\"trace.pilot.attribute-origins/1\",\"set\":" + set + ",\"setSha256\":\"" + Sha(set) + "\",\"state\":\"READY\"}";
    }

    private static TemplateOriginSet ParseA3(string body)
    {
        using var document = JsonDocument.Parse(body);
        return TemplateOriginSet.Parse(document.RootElement, Snapshot);
    }

    private static AttributeOriginSet ParseA4(string body, TemplateOriginSet templates)
    {
        using var document = JsonDocument.Parse(body);
        return AttributeOriginSet.Parse(document.RootElement, templates);
    }

    private sealed class Arm
    {
        private int _a2;
        private int _a3;
        private int _a4;
        public required ExecutionAuthority Authority { get; init; }
        public required TemplateOriginStream A3Stream { get; init; }
        public required DynamicAttributeStream A4Stream { get; init; }
        public required int Epoch { get; init; }
        public string Key => Authority.ArmKeyForScript;
        public void A2(string body) => Authority.OnMessage($"TRACEX1|{Authority.ArmId}|{Key}|{Doc}|{Epoch}|{++_a2}|{body}");
        public void A3(string body) => A3Stream.OnMessage($"TRACET1|{Authority.ArmId}|{Key}|{Doc}|{Epoch}|{++_a3}|{body}");
        public string A4Message(string body) => $"TRACET4|{Authority.ArmId}|{Key}|{Doc}|{Epoch}|{++_a4}|{body}";
        public void A4(string body) => A4Stream.OnMessage(A4Message(body));
        private string Mac(string digest) => Convert.ToHexString(HMACSHA256.HashData(Convert.FromHexString(Key), Encoding.ASCII.GetBytes(digest))).ToLowerInvariant();
        public string NameMac(string name) => Mac(Sha("n\0" + name));
        public string ValueMac(string name, string value) => Mac(Sha("a\0" + name + "\0" + value));
    }

    /// <summary>One runtime node as the closure reports it to A3 and A4.</summary>
    private sealed record Runtime((string Name, string Value)[] Attributes, string Tag = "button", string A3Flags = "1110000", string Lineage = "OK",
        string[]? Written = null, string[]? Divergent = null, bool Overflow = false, string RuntimeId = "42");

    public static void Run(TestLog log)
    {
        var capability = HostCapability.CreateForTest();

        Arm NewArm(int epoch = 0, bool seal = true)
        {
            var authority = ExecutionAuthority.Create(capability, true);
            var key = authority.ArmKeyForScript;
            authority.AcceptAck($"ACK|{Doc}|{epoch}|TXCE|{capability.Mac($"ack|{authority.ArmId}|{key}|{Doc}|{epoch}|TXCE")}");
            var arm = new Arm { Authority = authority, A3Stream = new TemplateOriginStream(authority), A4Stream = new DynamicAttributeStream(authority), Epoch = epoch };
            arm.A2("SENTINEL|1|1|click");
            arm.A2("ROOT|1|1|click|1|0|6|0|ELEMENT|button|1|1|1");
            arm.A2("BIND|1|1|click|1|1|1|1");
            arm.A2($"EXEC|1|1|1|7|{epoch}|LINKED_EXACT|1|BUBBLING|ACTIVE|1|1|1");
            if (seal) arm.A2("SEAL|1|SEALED|1|1|1|0|0|9|APPLICATION_HANDLER_IDENTITY_UNVERIFIED");
            return arm;
        }

        // The exact A3 and A4 streams of one runtime node (level 0).
        void Stream(Arm arm, Runtime node, string state = "RUNNING", string a3Observer = "ENDED", int bindEpoch = 0)
        {
            var f = node.A3Flags.Select(character => character.ToString()).ToArray();
            arm.A3($"BEGIN|1|1|1|{a3Observer}|{(a3Observer == "RUNNING" ? "-" : "A3_SCRIPT_VECTOR")}|{bindEpoch}|0|1");
            arm.A3($"NODE|0|{node.Tag}|{f[0]}|{f[1]}|{f[2]}|{f[3]}|{f[4]}|{f[5]}|{f[6]}|{node.Attributes.Length}|{node.RuntimeId}");
            for (var i = 0; i < node.Attributes.Length; i++) arm.A3($"ATTR|0|{i}|{arm.NameMac(node.Attributes[i].Name)}|{arm.ValueMac(node.Attributes[i].Name, node.Attributes[i].Value)}");
            arm.A3($"END|1|{node.Attributes.Length}");
            var written = node.Written ?? [];
            arm.A4($"BEGIN|1|1|1|{state}|-|{bindEpoch}|0|1");
            arm.A4($"NODE|0|{node.RuntimeId}|{node.Lineage}|{(node.Overflow ? 1 : 0)}|0|{node.Attributes.Length}|{written.Length}");
            for (var i = 0; i < node.Attributes.Length; i++)
                arm.A4($"ATTR|0|{i}|{arm.NameMac(node.Attributes[i].Name)}|{((node.Divergent ?? []).Contains(node.Attributes[i].Name) ? 1 : 0)}");
            for (var i = 0; i < written.Length; i++) arm.A4($"WRITE|0|{i}|{arm.NameMac(written[i])}");
            arm.A4($"END|1|{node.Attributes.Length}|{written.Length}");
        }

        DynamicAttributeEvidence Evaluate(TemplateOriginSet templates, AttributeOriginSet? attributes, Runtime node, string state = "RUNNING", int epoch = 0,
            Arm? arm = null, Action<Arm>? instead = null)
        {
            arm ??= NewArm(epoch);
            if (instead is null) Stream(arm, node, state, bindEpoch: epoch); else instead(arm);
            return arm.A4Stream.Evaluate(arm.Authority.Evaluate(), arm.A3Stream, templates, attributes);
        }
        string Status(DynamicAttributeEvidence evidence, string? attribute) =>
            (attribute is null ? evidence.Records.FirstOrDefault()?.Status : evidence.Records.FirstOrDefault(item => item.AttributeName == attribute)?.Status) ?? evidence.State;

        // Fixture: a DYNAMIC_ATTRIBUTE candidate like the bank anchor, and literal controls.
        var bankAnchor = new Candidate(Sha("bank-a"), "a", "DYNAMIC_ATTRIBUTE",
            [new Attr("class", "RAZOR_MIXED"), new Attr("data-account-id", "RAZOR_MEMBER")]);
        var literalButton = new Candidate(Sha("literal"), "button", "LITERAL", [new Attr("id", Value: "literalButton"), new Attr("class", Value: "literal-action"), new Attr("type", Value: "button")], Line: 10);
        var memberButton = new Candidate(Sha("member"), "button", "DYNAMIC_ATTRIBUTE",
            [new Attr("class", Value: "mode-action"), new Attr("type", Value: "button"), new Attr("data-mode", "RAZOR_MEMBER"), new Attr("title", "RAZOR_MEMBER"),
             new Attr("aria-expanded", "RAZOR_MEMBER"), new Attr("disabled", "RAZOR_MEMBER")], Line: 11);
        var formsButton = new Candidate(Sha("forms"), "button", "DYNAMIC_ATTRIBUTE",
            [new Attr("class", Value: "forms-action"), new Attr("data-a", "RAZOR_EXPLICIT", Flags: SourceAttribute.RawCapable), new Attr("data-b", "RAZOR_MIXED"),
             new Attr("data-c", "RAZOR_OTHER", Flags: SourceAttribute.RawCapable)], Line: 12);
        var encodedButton = new Candidate(Sha("encoded"), "button", "LITERAL",
            [new Attr("class", Value: "enc"), new Attr("title", Value: "Fish & Chips", Flags: SourceAttribute.CharacterReference), new Attr("lang", Value: "tr", Quote: "UNQUOTED"),
             new Attr("hidden", Quote: "NONE", Value: "")], Line: 13);
        var duplicateButton = new Candidate(Sha("duplicate"), "button", "LITERAL",
            [new Attr("class", Value: "dup"), new Attr("data-x", Value: "one", Occurrences: 2), new Attr("data-x", "RAZOR_MEMBER", Occurrences: 2)], Line: 14);
        var loopLink = new Candidate(Sha("loop"), "li", "DYNAMIC_ATTRIBUTE", [new Attr("class", Value: "acct-row"), new Attr("data-account-id", "RAZOR_MEMBER")], Loop: true, Line: 15);
        var input = new Candidate(Sha("input"), "input", "DYNAMIC_ATTRIBUTE", [new Attr("class", Value: "prop"), new Attr("value", "RAZOR_MEMBER")], Line: 16);
        var candidates = new[] { bankAnchor, literalButton, memberButton, formsButton, encodedButton, duplicateButton, loopLink, input };
        var a3Body = SetA3(candidates);
        var templates = ParseA3(a3Body);
        var a4Body = SetA4(candidates, templates.SetSha256!, dictionary: true);
        var set = ParseA4(a4Body, templates);

        // ------------------------------------------------------------------ set
        log.Section("[V127 A4] attribute origin set: grammar, receipt, A3 binding and whole-set authority");
        log.Check(templates.IsReady && set.IsReady && set.Candidates.Count == candidates.Length && set.DictionaryGuard && set.InjectionTags.Count == 0,
            "valid set parsed: one record per A3 candidate, receipt, dictionary guard", set.Reason);
        string Refused(string name, string body, string expected, TemplateOriginSet? against = null)
        {
            var reason = ParseA4(body, against ?? templates).Reason ?? "READY";
            log.Check(reason == expected, name, reason);
            return reason;
        }
        Refused("an edited set fails its receipt", a4Body.Replace("\"RAZOR_EXPLICIT\"", "\"RAZOR_MEMBER\"", StringComparison.Ordinal), "ATTRIBUTE_ORIGINS_HASH_MISMATCH");
        Refused("bound to another A3 set (stale receipt)", SetA4(candidates, Sha("other-a3-set")), "ATTRIBUTE_ORIGINS_TEMPLATE_SET_MISMATCH");
        Refused("another snapshot", SetA4(candidates, templates.SetSha256!, snapshot: new string('1', 64)), "ATTRIBUTE_ORIGINS_SNAPSHOT_MISMATCH");
        Refused("no A3 set, no A4 set", a4Body, "ATTRIBUTE_ORIGINS_TEMPLATE_SET_UNAVAILABLE", TemplateOriginSet.Unavailable("TEMPLATE_ORIGINS_NOTFOUND"));
        Refused("a record removed (could hide an injectable candidate)", SetA4(candidates.Skip(1), templates.SetSha256!), "ATTRIBUTE_ORIGINS_CANDIDATE_SET_MISMATCH");
        Refused("a record for an unknown candidate", SetA4([.. candidates.Skip(1), bankAnchor with { Id = Sha("invented") }], templates.SetSha256!), "ATTRIBUTE_ORIGINS_CANDIDATE_SET_MISMATCH");
        Refused("records out of order (whole records reordered)", SetA4(candidates, templates.SetSha256!, reversed: true), "ATTRIBUTE_ORIGINS_CANDIDATE_SET_MISMATCH");
        Refused("a duplicate twin dropped (count no longer matches)",
            SetA4([.. candidates.Where(item => item != duplicateButton), duplicateButton with { Attributes = duplicateButton.Attributes.Take(2).ToArray() }], templates.SetSha256!),
            "ATTRIBUTE_ORIGINS_MALFORMED");
        Refused("a literal candidate relabelled as Razor", SetA4([.. candidates.Where(item => item != literalButton),
            literalButton with { Attributes = [new Attr("id", "RAZOR_MEMBER"), .. literalButton.Attributes.Skip(1)] }], templates.SetSha256!), "ATTRIBUTE_ORIGINS_MALFORMED");
        Refused("an attribute name A3 does not have", SetA4([.. candidates.Where(item => item != literalButton),
            literalButton with { Attributes = [.. literalButton.Attributes, new Attr("data-extra", Value: "x")] }], templates.SetSha256!), "ATTRIBUTE_ORIGINS_MALFORMED");
        Refused("a span outside the A3 start tag", SetA4(candidates, templates.SetSha256!, tamper: body =>
            body.Replace("[\"data-mode\",1,\"RAZOR_MEMBER\",\"\\\"\",0,11,", "[\"data-mode\",1,\"RAZOR_MEMBER\",\"\\\"\",0,99,", StringComparison.Ordinal)), "ATTRIBUTE_ORIGINS_MALFORMED");
        Refused("an unknown syntax class", SetA4(candidates, templates.SetSha256!, tamper: body => body.Replace("\"RAZOR_OTHER\"", "\"GUESSED\"", StringComparison.Ordinal)), "ATTRIBUTE_ORIGINS_MALFORMED");
        Refused("an unknown candidate flag", SetA4([.. candidates.Where(item => item != input), input with { CandidateFlags = 64 }], templates.SetSha256!), "ATTRIBUTE_ORIGINS_MALFORMED");
        Refused("an extra response field (page-style claim)", a4Body.Replace("\"state\":\"READY\"}", "\"state\":\"READY\",\"status\":\"DYNAMIC_ATTRIBUTE_CONFIRMED\"}", StringComparison.Ordinal),
            "ATTRIBUTE_ORIGINS_MALFORMED");
        log.Check(!ParseA4("{\"reason\":\"ATTRIBUTE_ORIGIN_INDEX_ABSENT\",\"schemaVersion\":\"trace.pilot.attribute-origins/1\",\"state\":\"ABSENT\"}", templates).IsReady &&
                  !ParseA4("{\"reason\":\"ATTRIBUTE_ORIGIN_CANDIDATE_MALFORMED\",\"schemaVersion\":\"trace.pilot.attribute-origins/1\",\"state\":\"REJECTED\"}", templates).IsReady,
            "ABSENT and REJECTED server states are never a (complete-looking) empty set");

        // --------------------------------------------------------------- stream
        log.Section("[V127 A4] host authority: only the authenticated TRACET4 stream of the bound root counts");
        var memberNode = new Runtime([("class", "mode-action"), ("type", "button"), ("data-mode", "view"), ("title", ""), ("aria-expanded", "true")]);
        var confirmed = Evaluate(templates, set, memberNode);
        var dataMode = confirmed.Records.FirstOrDefault(item => item.AttributeName == "data-mode");
        log.Check(confirmed.State == DynamicAttributeEvidence.Evaluated && dataMode is { Status: DynamicAttributeStatus.Confirmed, ProvenanceRule: DynamicAttributeStatus.RuleMemberData,
                      SyntaxKind: "RAZOR_MEMBER", SourcePath: "Web/Views/Account/Attributes.cshtml", RuntimePresence: "PRESENT" } &&
                  dataMode.TemplateCandidateId == memberButton.Id && dataMode.AnalyzedSnapshotSha256 == Snapshot && dataMode.RuntimeDocumentGeneration == Doc + ":0" &&
                  dataMode.RuntimeNodeIdentity == "0:42" && dataMode.SourceAuthority == "UNVERIFIED" && dataMode.SourceAuthorityReason == DynamicAttributeStatus.SourceAuthorityDeferred &&
                  dataMode.ApplicationDataOrigin == DynamicAttributeStatus.ApplicationDataNotClaimed && dataMode.ExpressionStart is not null,
            "unique A3-deferred candidate + unwritten Razor member: CONFIRMED with span, expression, rule, generation; A8 deferred; app data not claimed");
        log.Check(Status(confirmed, "title") == DynamicAttributeStatus.Confirmed && Status(confirmed, "aria-expanded") == DynamicAttributeStatus.Confirmed &&
                  confirmed.Records.First(item => item.AttributeName == "title").ProvenanceRule == DynamicAttributeStatus.RuleMemberConditional,
            "conditional Razor members (empty value, string 'true') CONFIRMED under the conditional rule");
        log.Check(Status(confirmed, "disabled") == DynamicAttributeStatus.Boolean && confirmed.Records.First(item => item.AttributeName == "disabled").RuntimePresence == "ABSENT",
            "omitted conditional attribute (null/false) is UNVERIFIED_BOOLEAN_ATTRIBUTE_SEMANTICS, ABSENT");

        var forged = NewArm();
        forged.A4Stream.OnMessage($"TRACET4|trace-arm-{new string('0', 32)}|{new string('f', 64)}|{Doc}|0|1|BEGIN|1|1|1|RUNNING|-|0|0|1");
        forged.A4Stream.OnMessage($"TRACET4|{forged.Authority.ArmId}|{new string('f', 64)}|{Doc}|0|1|BEGIN|1|1|1|RUNNING|-|0|0|1");
        log.Check(forged.A4Stream.IgnoredMessages == 2 && forged.A4Stream.Violation is null, "messages without the arm key are ignored (no authority, no violation)");
        var forgedEvidence = Evaluate(templates, set, memberNode, arm: forged);
        log.Check(forgedEvidence.State == DynamicAttributeEvidence.Evaluated, "the genuine stream after forged messages still evaluates", forgedEvidence.State);

        DynamicAttributeEvidence Hostile(Action<Arm> post)
        {
            var hostile = NewArm();
            post(hostile);
            return hostile.A4Stream.Evaluate(hostile.Authority.Evaluate(), hostile.A3Stream, templates, set);
        }
        void Rejected(string name, Action<Arm> post, string reason)
        {
            var evidence = Hostile(post);
            log.Check(evidence.State == DynamicAttributeStatus.EvidenceRejected && evidence.Reason == reason && evidence.ConfirmedCount == 0, name, $"{evidence.State}/{evidence.Reason}");
        }
        Rejected("wrong document instance", arm => { arm.A3("BEGIN|1|1|1|ENDED|A3_SCRIPT_VECTOR|0|0|0"); arm.A3("END|0|0"); arm.A4Stream.OnMessage($"TRACET4|{arm.Authority.ArmId}|{arm.Key}|{new string('9', 32)}|0|1|BEGIN|1|1|1|RUNNING|-|0|0|0"); },
            "A4_DOCUMENT_MISMATCH");
        Rejected("sequence gap (replayed or dropped message)", arm => { arm.A4("BEGIN|1|1|1|RUNNING|-|0|0|0"); arm.A4Stream.OnMessage($"TRACET4|{arm.Authority.ArmId}|{arm.Key}|{Doc}|0|5|END|0|0|0"); },
            "A4_STREAM_SEQUENCE");
        Rejected("WRITE before the node's ATTRs are complete", arm =>
        {
            arm.A4("BEGIN|1|1|1|RUNNING|-|0|0|1"); arm.A4("NODE|0|42|OK|0|0|1|1"); arm.A4($"WRITE|0|0|{arm.NameMac("class")}");
        }, "A4_MESSAGE_MALFORMED");
        Rejected("unknown lineage value", arm => { arm.A4("BEGIN|1|1|1|RUNNING|-|0|0|1"); arm.A4("NODE|0|42|CLEAN|0|0|0|0"); }, "A4_MESSAGE_MALFORMED");
        Rejected("END totals do not match", arm => { arm.A4("BEGIN|1|1|1|RUNNING|-|0|0|1"); arm.A4("NODE|0|42|OK|0|0|0|0"); arm.A4("END|1|3|0"); }, "A4_MESSAGE_MALFORMED");
        Rejected("message after END", arm => { arm.A4("BEGIN|1|1|1|RUNNING|-|0|0|0"); arm.A4("END|0|0|0"); arm.A4("END|0|0|0"); }, "A4_MESSAGE_AFTER_END");
        Rejected("raw value smuggled into a MAC field", arm =>
        {
            arm.A4("BEGIN|1|1|1|RUNNING|-|0|0|1"); arm.A4("NODE|0|42|OK|0|0|1|0"); arm.A4("ATTR|0|0|TR330006100519786457841326|0");
        }, "A4_MESSAGE_MALFORMED");

        var otherNode = Evaluate(templates, set, memberNode, instead: arm =>
        {
            arm.A3("BEGIN|1|1|1|ENDED|A3_SCRIPT_VECTOR|0|0|1");
            arm.A3("NODE|0|button|1|1|1|0|0|0|0|1|42");
            arm.A3($"ATTR|0|0|{arm.NameMac("class")}|{arm.ValueMac("class", "mode-action")}");
            arm.A3("END|1|1");
            arm.A4("BEGIN|1|1|1|RUNNING|-|0|0|1");
            arm.A4("NODE|0|43|OK|0|0|1|0");
            arm.A4($"ATTR|0|0|{arm.NameMac("class")}|0");
            arm.A4("END|1|1|0");
        });
        log.Check(otherNode.State == DynamicAttributeStatus.EvidenceRejected && otherNode.Reason == "A4_A3_SUBJECT_MISMATCH", "A4 facts of another node than A3's are refused", otherNode.Reason);
        var otherName = Evaluate(templates, set, memberNode, instead: arm =>
        {
            arm.A3("BEGIN|1|1|1|ENDED|A3_SCRIPT_VECTOR|0|0|1");
            arm.A3("NODE|0|button|1|1|1|0|0|0|0|1|42");
            arm.A3($"ATTR|0|0|{arm.NameMac("class")}|{arm.ValueMac("class", "mode-action")}");
            arm.A3("END|1|1");
            arm.A4("BEGIN|1|1|1|RUNNING|-|0|0|1");
            arm.A4("NODE|0|42|OK|0|0|1|0");
            arm.A4($"ATTR|0|0|{arm.NameMac("id")}|0");
            arm.A4("END|1|1|0");
        });
        log.Check(otherName.State == DynamicAttributeStatus.EvidenceRejected && otherName.Reason == "A4_A3_SUBJECT_MISMATCH", "A4 attribute names that are not A3's are refused", otherName.Reason);
        var unsealed = NewArm(seal: false);
        Stream(unsealed, memberNode);
        log.Check(unsealed.A4Stream.Evaluate(unsealed.Authority.Evaluate(), unsealed.A3Stream, templates, set).State == DynamicAttributeStatus.InteractionNotBound,
            "no sealed A2 binding, no A4 decision");
        var noA3 = NewArm();
        noA3.A4("BEGIN|1|1|1|RUNNING|-|0|0|0");
        noA3.A4("END|0|0|0");
        log.Check(noA3.A4Stream.Evaluate(noA3.Authority.Evaluate(), noA3.A3Stream, templates, set) is { State: DynamicAttributeStatus.A3Required, ConfirmedCount: 0 },
            "without A3 runtime facts A4 never confirms (UNVERIFIED_A3_TEMPLATE_ORIGIN_REQUIRED)");

        // ------------------------------------------------------- lineage/mutation
        log.Section("[V127 A4] mutation lineage: writes, restore, same value, detach, property divergence, bounds");
        log.Check(Status(Evaluate(templates, set, memberNode with { Written = ["data-mode"] }), "data-mode") == DynamicAttributeStatus.RuntimeMutation,
            "a written attribute (any write: change, restore or same value) is UNVERIFIED_DYNAMIC_ATTRIBUTE_RUNTIME_MUTATION");
        var restored = Evaluate(templates, set, memberNode with { Written = ["class"] });
        log.Check(Status(restored, "class") == DynamicAttributeStatus.RuntimeMutation && Status(restored, "data-mode") == DynamicAttributeStatus.Confirmed,
            "per attribute: the restored class is refused, the never-written sibling stays provable");
        log.Check(Status(Evaluate(templates, set, memberNode with { Written = ["disabled"] }), "disabled") == DynamicAttributeStatus.RuntimeMutation,
            "an absent source attribute that page code removed/wrote is RUNTIME_MUTATION, not an omission");
        // A3 NODE flags: html inDocument tracked parserRepair moved changed limit.
        log.Check(Status(Evaluate(templates, set, memberNode with { A3Flags = "1110010" }), null) == DynamicAttributeStatus.RuntimeMutation,
            "A3 saw a changed attribute set: every attribute RUNTIME_MUTATION");
        log.Check(Status(Evaluate(templates, set, memberNode with { Lineage = "MOVED" }), null) == DynamicAttributeStatus.DynamicDom,
            "a detached/re-inserted ancestor ends lineage: UNVERIFIED_DYNAMIC_DOM_REQUIRES_A5");
        log.Check(Status(Evaluate(templates, set, memberNode with { Lineage = "UNTRACKED" }), null) == DynamicAttributeStatus.DynamicDom, "an untracked ancestor ends lineage");
        log.Check(Status(Evaluate(templates, set, memberNode with { A3Flags = "1110100" }), null) == DynamicAttributeStatus.DynamicDom,
            "A3 moved node: UNVERIFIED_DYNAMIC_DOM_REQUIRES_A5 (A4 lineage claim 'OK' does not override A3)");
        log.Check(Status(Evaluate(templates, set, memberNode with { A3Flags = "1100000" }), null) == DynamicAttributeStatus.DynamicDom,
            "node never tracked by the parser observer (JS-created): A5");
        log.Check(Status(Evaluate(templates, set, memberNode with { Lineage = "LIMIT" }), null) == DynamicAttributeStatus.EvidenceLimit &&
                  Status(Evaluate(templates, set, memberNode with { Overflow = true }), null) == DynamicAttributeStatus.EvidenceLimit &&
                  Status(Evaluate(templates, set, memberNode, state: "OVERFLOW"), null) == DynamicAttributeStatus.EvidenceLimit,
            "chain, per-node and global overflow fail closed (UNVERIFIED_ATTRIBUTE_EVIDENCE_LIMIT), never 'unwritten'");
        log.Check(Status(Evaluate(templates, set, memberNode, state: "UNAVAILABLE"), null) == DynamicAttributeStatus.RuntimeEvidenceUnavailable &&
                  Status(Evaluate(templates, set, memberNode, state: "ERROR"), null) == DynamicAttributeStatus.RuntimeEvidenceUnavailable,
            "no lineage observer: UNVERIFIED_A4_RUNTIME_EVIDENCE_UNAVAILABLE");
        log.Check(Status(Evaluate(templates, set, memberNode, state: "PREFIX"), "data-mode") == DynamicAttributeStatus.Confirmed,
            "PREFIX: the A3 parse-prefix observer still runs (no page script yet) and holds the lineage");
        var inputNode = new Runtime([("class", "prop"), ("value", "4711")], Tag: "input");
        log.Check(Status(Evaluate(templates, set, inputNode with { Divergent = ["value"] }), "value") == DynamicAttributeStatus.PropertyDivergence &&
                  Status(Evaluate(templates, set, inputNode), "value") == DynamicAttributeStatus.Confirmed,
            "reflected property diverged from the attribute: UNVERIFIED_ATTRIBUTE_PROPERTY_DIVERGENCE; otherwise CONFIRMED");

        // --------------------------------------------------------- grammar/forms
        log.Section("[V127 A4] supported grammar only: literal and whole-value Razor member");
        var formsNode = new Runtime([("class", "forms-action"), ("data-a", "a"), ("data-b", "x y"), ("data-c", "z")]);
        var forms = Evaluate(templates, set, formsNode);
        log.Check(Status(forms, "data-a") == DynamicAttributeStatus.Unsupported && Status(forms, "data-c") == DynamicAttributeStatus.Unsupported,
            "explicit/ternary and calls/indexers are UNVERIFIED_DYNAMIC_EXPRESSION_UNSUPPORTED");
        log.Check(Status(forms, "class") == DynamicAttributeStatus.InjectionPossible && Status(forms, "data-b") == DynamicAttributeStatus.InjectionPossible &&
                  forms.Records.First(item => item.AttributeName == "class").Detail == "RAW_CAPABLE_EXPRESSION_IN_START_TAG",
            "a raw-capable Razor fragment in the start tag makes every sibling UNVERIFIED_ATTRIBUTE_INJECTION_POSSIBLE (literal class and member-only mixed too)");
        var mixedOnly = Evaluate(templates, set, new Runtime([("class", "history-action blocked"), ("data-account-id", "TR330006100519786457841326")], Tag: "a"));
        log.Check(Status(mixedOnly, "class") == DynamicAttributeStatus.Unsupported, "member-only mixed fragments without a raw sibling: UNVERIFIED_DYNAMIC_EXPRESSION_UNSUPPORTED");
        var unquoted = new Candidate(Sha("unquoted-mark"), "mark", "DYNAMIC_ATTRIBUTE", [new Attr("title", "RAZOR_MEMBER", Quote: "UNQUOTED")],
            CandidateFlags: AttributeCandidate.Injection, Line: 24);
        var unquotedTemplates = ParseA3(SetA3([.. candidates, unquoted]));
        var unquotedSet = ParseA4(SetA4([.. candidates, unquoted], unquotedTemplates.SetSha256!), unquotedTemplates);
        log.Check(Status(Evaluate(unquotedTemplates, unquotedSet, new Runtime([("title", "x")], Tag: "mark")), null) == DynamicAttributeStatus.InjectionPossible,
            "an unquoted Razor member itself: UNVERIFIED_ATTRIBUTE_INJECTION_POSSIBLE for its whole tag");
        var boolNode = memberNode with { Attributes = [("class", "mode-action"), ("type", "button"), ("aria-expanded", "aria-expanded"), ("disabled", "disabled")] };
        var bools = Evaluate(templates, set, boolNode);
        log.Check(Status(bools, "aria-expanded") == DynamicAttributeStatus.Boolean && Status(bools, "disabled") == DynamicAttributeStatus.Boolean,
            "boolean-true name form and HTML boolean attributes: UNVERIFIED_BOOLEAN_ATTRIBUTE_SEMANTICS");
        var encodedNode = new Runtime([("class", "enc"), ("title", "Fish & Chips"), ("lang", "tr"), ("hidden", "")]);
        var encoded = Evaluate(templates, set, encodedNode);
        log.Check(Status(encoded, "title") == DynamicAttributeStatus.Encoding && Status(encoded, "lang") == DynamicAttributeStatus.Normalization &&
                  Status(encoded, "hidden") == DynamicAttributeStatus.Confirmed && encoded.Records.First(item => item.AttributeName == "hidden").ProvenanceRule == DynamicAttributeStatus.RuleLiteral,
            "character reference: ENCODING_TRANSFORM; unquoted literal: NORMALIZATION; valueless literal: CONFIRMED");
        var duplicateNode = new Runtime([("class", "dup"), ("data-x", "one")]);
        log.Check(Status(Evaluate(templates, set, duplicateNode), "data-x") == DynamicAttributeStatus.Ambiguous, "duplicate definitions: UNVERIFIED_ATTRIBUTE_CANDIDATE_AMBIGUOUS");
        var loopNode = new Runtime([("class", "acct-row"), ("data-account-id", "ACC-100001")], Tag: "li");
        var loopRecord = Evaluate(templates, set, loopNode).Records.First(item => item.AttributeName == "data-account-id");
        log.Check(loopRecord is { Status: DynamicAttributeStatus.Confirmed, RuntimeInstance: TemplateOriginStatus.LoopMultiplicity, ApplicationDataOrigin: DynamicAttributeStatus.ApplicationDataNotClaimed },
            "loop: source expression CONFIRMED, iteration and application data NOT claimed");
        var loopOther = Evaluate(templates, set, loopNode with { Attributes = [("class", "acct-row"), ("data-account-id", "ACC-100002")] }).Records.First(item => item.AttributeName == "data-account-id");
        log.Check(loopOther.AttributeStart == loopRecord.AttributeStart && loopOther.RuntimeAttributeDigest != loopRecord.RuntimeAttributeDigest,
            "different runtime values, same source span; digests differ, no value exported");

        log.Section("[V127 A4] template anchor: A3 authority, ambiguity, transforms, injection, generation");
        var bankNode = new Runtime([("class", "history-action blocked"), ("data-account-id", "TR330006100519786457841326")], Tag: "a");
        var bank = Evaluate(templates, set, bankNode);
        log.Check(Status(bank, "data-account-id") == DynamicAttributeStatus.Confirmed && Status(bank, "class") == DynamicAttributeStatus.Unsupported,
            "bank shape: data-account-id CONFIRMED, class fragment UNSUPPORTED");
        var twin = new Candidate(Sha("bank-a-twin"), "a", "DYNAMIC_ATTRIBUTE", bankAnchor.Attributes, Line: 20);
        var twinTemplates = ParseA3(SetA3([.. candidates, twin]));
        var twinSet = ParseA4(SetA4([.. candidates, twin], twinTemplates.SetSha256!), twinTemplates);
        log.Check(Status(Evaluate(twinTemplates, twinSet, bankNode), null) == DynamicAttributeStatus.Ambiguous,
            "two compatible Razor spans: UNVERIFIED_ATTRIBUTE_CANDIDATE_AMBIGUOUS (never a best match)");
        var emitterTemplates = ParseA3(SetA3(candidates, [("a", 1)]));
        var emitterSet = ParseA4(SetA4(candidates, emitterTemplates.SetSha256!), emitterTemplates);
        log.Check(Status(Evaluate(emitterTemplates, emitterSet, bankNode), null) == DynamicAttributeStatus.TagHelper,
            "an opaque emitter of the tag: server transform, UNVERIFIED_TAG_HELPER_TRANSFORM");
        var spread = new Candidate(Sha("spread"), "a", "TRANSFORM", [new Attr("class", Value: "spread")], Open: true, CandidateFlags: AttributeCandidate.SpreadFlag, Line: 21);
        var spreadTemplates = ParseA3(SetA3([.. candidates, spread]));
        var spreadSet = ParseA4(SetA4([.. candidates, spread], spreadTemplates.SetSha256!), spreadTemplates);
        log.Check(Status(Evaluate(spreadTemplates, spreadSet, bankNode), null) == DynamicAttributeStatus.Spread,
            "an attribute splat that could produce the element: UNVERIFIED_ATTRIBUTE_SPREAD_OR_DICTIONARY");
        var injectable = new Candidate(Sha("unquoted"), "a", "DYNAMIC_ATTRIBUTE", [new Attr("title", "RAZOR_MEMBER", Quote: "UNQUOTED")], CandidateFlags: AttributeCandidate.Injection, Line: 22);
        var literalA = new Candidate(Sha("literal-a"), "a", "LITERAL", [new Attr("title", Value: "x"), new Attr("class", Value: "mark-literal")], Line: 23);
        var injectTemplates = ParseA3(SetA3([.. candidates, injectable, literalA]));
        var injectSet = ParseA4(SetA4([.. candidates, injectable, literalA], injectTemplates.SetSha256!), injectTemplates);
        var injectedNode = new Runtime([("title", "x"), ("class", "mark-literal")], Tag: "a");
        var injectedArm = NewArm();
        var injected = Evaluate(injectTemplates, injectSet, injectedNode, arm: injectedArm);
        var a3View = injectedArm.A3Stream.Evaluate(injectedArm.Authority.Evaluate(), injectTemplates).Primary;
        log.Check(Status(injected, null) == DynamicAttributeStatus.InjectionPossible && injected.ConfirmedCount == 0,
            "an unquoted Razor value anywhere for this tag: UNVERIFIED_ATTRIBUTE_INJECTION_POSSIBLE, even for an A3-CONFIRMED literal element");
        log.Write($"A3_F1_HOST_REPRODUCTION a3Status={a3View?.Status} (pre-existing A3 finding: an element injected by `<a title=@x>` is compatible only with the literal twin)");
        log.Check(Status(Evaluate(injectTemplates, injectSet, bankNode), null) == DynamicAttributeStatus.InjectionPossible, "the injection guard covers every element of the tag");

        // Post-HOTFIX-013 shapes (A4 I5 pins them to the production analyzer): an unsafe
        // unquoted Razor tag and a tokenizer-divergent tag are open PARSER_REPAIR candidates.
        // A3 gives no exact candidate, so A4 has no anchor and never confirms by itself.
        log.Section("[V127 A4] A3-F1 after HOTFIX-013: A4 never bypasses A3 UNVERIFIED_PARSER_REPAIR");
        (string? A3, DynamicAttributeEvidence A4) Chain(Candidate[] extra, Runtime node)
        {
            var chainTemplates = ParseA3(SetA3([.. candidates, .. extra]));
            var chainSet = ParseA4(SetA4([.. candidates, .. extra], chainTemplates.SetSha256!), chainTemplates);
            var chainArm = NewArm();
            var evidence = Evaluate(chainTemplates, chainSet, node, arm: chainArm);
            return (chainArm.A3Stream.Evaluate(chainArm.Authority.Evaluate(), chainTemplates).Primary?.Status, evidence);
        }
        bool NoAnchor((string? A3, DynamicAttributeEvidence A4) chain, string a3) =>
            chain.A3 == a3 && chain.A4.ConfirmedCount == 0 && chain.A4.Records.Count == 1 &&
            chain.A4.Records[0] is { Status: DynamicAttributeStatus.A3Required, AttributeName: null } && chain.A4.Records[0].Detail == a3;
        var repairMark = new Candidate(Sha("f1-unquoted"), "mark", "PARSER_REPAIR", [new Attr("title", "RAZOR_MEMBER", Quote: "UNQUOTED")],
            Open: true, CandidateFlags: AttributeCandidate.Injection, File: "Web/Views/Shared/_Marks.cshtml", Line: 1, Column: 0);
        var twinMark = new Candidate(Sha("f1-twin"), "mark", "LITERAL", [new Attr("class", Value: "mark-literal"), new Attr("title", Value: "x")],
            File: "Web/Views/Shared/_Marks.cshtml", Line: 2, Column: 0);
        var injectedMark = new Runtime([("title", "x"), ("class", "mark-literal")], Tag: "mark");
        var a = Chain([repairMark], new Runtime([("title", "x")], Tag: "mark"));
        log.Check(NoAnchor(a, TemplateOriginStatus.ParserRepair),
            "A: unsafe unquoted `title=@Model.T` -> A3 UNVERIFIED_PARSER_REPAIR, A4 UNVERIFIED_A3_TEMPLATE_ORIGIN_REQUIRED, 0 confirmed", a.A3);
        var aInjected = Chain([repairMark], injectedMark);
        log.Check(NoAnchor(aInjected, TemplateOriginStatus.ParserRepair),
            "A: element with injected attributes -> A3 UNVERIFIED_PARSER_REPAIR, A4 no anchor, 0 confirmed", aInjected.A3);
        var c = Chain([repairMark, twinMark], injectedMark);
        log.Check(NoAnchor(c, TemplateOriginStatus.ParserRepair),
            "C: injected element next to its literal twin -> A3 does not select the twin, A4 does not use it (0 confirmed)", c.A3);
        var cTwin = Chain([repairMark, twinMark], new Runtime([("class", "mark-literal"), ("title", "x")], Tag: "mark", RuntimeId: "43"));
        log.Check(NoAnchor(cTwin, TemplateOriginStatus.ParserRepair),
            "C: the genuine literal twin itself is not distinguishable -> no A3 anchor, no A4 shortcut (accepted coverage loss)", cTwin.A3);
        var quotedMark = new Candidate(Sha("f1-quoted"), "mark", "DYNAMIC_ATTRIBUTE", [new Attr("title", "RAZOR_MEMBER")],
            File: "Web/Views/Shared/_Marks.cshtml", Line: 3, Column: 0);
        var b = Chain([quotedMark], new Runtime([("title", "x")], Tag: "mark"));
        log.Check(b.A3 == TemplateOriginStatus.DynamicAttribute && Status(b.A4, "title") == DynamicAttributeStatus.Confirmed &&
                  b.A4.Records.First(item => item.AttributeName == "title").ProvenanceRule == DynamicAttributeStatus.RuleMemberConditional,
            "B: safe quoted `title=\"@Model.T\"` -> A3 UNVERIFIED_DYNAMIC_ATTRIBUTE_REQUIRES_A4, A4 CONFIRMED only by the supported rule A4-R3", b.A3);
        var bWithUnsafe = Chain([quotedMark, repairMark], new Runtime([("title", "x")], Tag: "mark"));
        log.Check(bWithUnsafe.A3 == TemplateOriginStatus.ParserRepair && bWithUnsafe.A4.ConfirmedCount == 0,
            "B+A: a quoted twin cannot be confirmed while an unsafe unquoted tag of the same name exists", bWithUnsafe.A3);
        var tokenizer = new Candidate(Sha("f1-vt"), "mark", "PARSER_REPAIR", [new Attr("title", Value: "a\vclass=k", Quote: "UNQUOTED")], Open: true,
            File: "Web/wwwroot/v.html", Line: 1, Column: 0);
        var d = Chain([tokenizer], new Runtime([("title", "a"), ("class", "k")], Tag: "mark"));
        log.Check(NoAnchor(d, TemplateOriginStatus.ParserRepair),
            "D: VT/NBSP/U+2028 tokenizer-divergent tag -> A3 UNVERIFIED_PARSER_REPAIR, unavailable to A4 authority", d.A3);
        var notFound = Evaluate(templates, set, new Runtime([("class", "unknown")]));
        log.Check(Status(notFound, null) == DynamicAttributeStatus.A3Required && notFound.Records[0].Detail == TemplateOriginStatus.NotFound,
            "no exact A3 candidate: UNVERIFIED_A3_TEMPLATE_ORIGIN_REQUIRED (A4 never rematches with weaker selectors)");
        log.Check(Status(Evaluate(templates, set, memberNode, epoch: 1), null) == DynamicAttributeStatus.DocumentGeneration,
            "later document generation: UNVERIFIED_DOCUMENT_GENERATION");
        log.Check(Status(Evaluate(templates, AttributeOriginSet.Unavailable("ATTRIBUTE_ORIGINS_NOTFOUND"), memberNode), null) == DynamicAttributeStatus.SourceSpanUnavailable &&
                  Status(Evaluate(templates, null, memberNode), null) == DynamicAttributeStatus.SourceSpanUnavailable,
            "no attribute origin set: UNVERIFIED_SOURCE_SPAN_UNAVAILABLE");
        log.Check(Status(Evaluate(TemplateOriginSet.Unavailable("x"), set, memberNode), null) == DynamicAttributeStatus.A3Required,
            "no A3 set: no anchor, no A4 confirmation");

        // --------------------------------------------------------------- privacy
        log.Section("[V127 A4] privacy and digest contract");
        var privacy = Evaluate(templates, set, bankNode);
        var text = string.Join("\n", privacy.Records.Select(item => item.Describe() + "|" + item.RuntimeAttributeDigest));
        log.Check(!text.Contains("TR330006100519786457841326", StringComparison.Ordinal) && !text.Contains("blocked", StringComparison.Ordinal),
            "no runtime attribute value in A4 records");
        var record = privacy.Records.First(item => item.AttributeName == "data-account-id");
        log.Check(record.RuntimeAttributeDigest is { Length: 64 } digest && digest != Sha("a\0data-account-id\0TR330006100519786457841326") &&
                  digest != Sha("TR330006100519786457841326"),
            "runtime digest is domain-separated and keyed by the discarded per-arm key (not a plain value hash)");
        var again = Evaluate(templates, set, bankNode).Records.First(item => item.AttributeName == "data-account-id");
        log.Check(again.RuntimeAttributeDigest != record.RuntimeAttributeDigest, "digests of the same value are unlinkable across arms");
    }
}
