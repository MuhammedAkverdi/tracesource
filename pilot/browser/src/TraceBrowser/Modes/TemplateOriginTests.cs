using System.Diagnostics;
using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Trace.Browser.Testing;
using Trace.Browser.Trace;

namespace Trace.Browser.Modes;

/// <summary>
/// V12.7-A3 host tests (--test-suite): the template origin set grammar and
/// receipt, the authenticated TRACET1 stream, candidate compatibility and the
/// status precedence. Every stream here is exactly what the genuine closure would
/// post, or a named forgery of it.
/// </summary>
internal static class TemplateOriginTests
{
    private const string Doc = "0123456789abcdef0123456789abcdef";
    private const string Snapshot = "5f1c3a0b2e4d6f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708";

    private static string Sha(string text) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(text))).ToLowerInvariant();

    private sealed record Candidate(string Tag, string Class, (string Name, string? Value, bool Required)[] Attributes, bool Open = false, bool Loop = false,
        string File = "Web/Views/Account/Detail.cshtml", int Line = 7, int Column = 8, string? Id = null);

    /// <summary>The server's browser projection (pilot-interaction-index.mjs), with its receipt.</summary>
    private static string SetBody(IEnumerable<Candidate> candidates, IEnumerable<(string Tag, int Count)>? emitters = null,
        IEnumerable<(string Reason, int Count)>? guards = null, string snapshot = Snapshot)
    {
        var list = candidates.ToList();
        var files = list.Select(item => item.File).Distinct(StringComparer.Ordinal).OrderBy(item => item, StringComparer.Ordinal).ToList();
        var rows = list.Select((item, index) => (Id: item.Id ?? Sha("candidate:" + index + ":" + item.Tag + ":" + item.Line), Item: item))
            .OrderBy(item => item.Id, StringComparer.Ordinal)
            .Select(pair => $"[\"{pair.Id}\",{files.IndexOf(pair.Item.File)},\"{pair.Item.Tag}\",\"{pair.Item.Class}\",{(pair.Item.Open ? 1 : 0)},{(pair.Item.Loop ? 1 : 0)}," +
                $"{pair.Item.Line},{pair.Item.Column},{pair.Item.Line},{pair.Item.Column + 20},null,[" +
                string.Join(',', pair.Item.Attributes.Select(attribute => $"[\"{attribute.Name}\",{(attribute.Value is null ? "null" : "\"" + Sha("a\0" + attribute.Name + "\0" + attribute.Value) + "\"")},{(attribute.Required ? 1 : 0)}]")) + "]]");
        string Pairs(IEnumerable<(string, int)>? items) => string.Join(',', (items ?? []).OrderBy(item => item.Item1, StringComparer.Ordinal).Select(item => $"[\"{item.Item1}\",{item.Item2}]"));
        var set = "{\"candidates\":[" + string.Join(',', rows) + "],\"emissionModelVersion\":\"trace.a3.emission-model/1\",\"emitterTags\":[" + Pairs(emitters) + "]," +
            "\"files\":[" + string.Join(',', files.Select(file => $"[\"bank-web\",\"{file}\",\"{(file.EndsWith(".cshtml", StringComparison.Ordinal) ? "RAZOR" : "HTML")}\",\"{Sha(file)}\"]")) + "]," +
            "\"guards\":[" + Pairs(guards) + "],\"snapshotSha256\":\"" + snapshot + "\"}";
        return "{\"schemaVersion\":\"trace.pilot.template-origins/1\",\"set\":" + set + ",\"setSha256\":\"" + Sha(set) + "\",\"state\":\"READY\"}";
    }

    private static TemplateOriginSet ParseSet(string body, string? expected = Snapshot)
    {
        using var document = JsonDocument.Parse(body);
        return TemplateOriginSet.Parse(document.RootElement, expected);
    }

    private sealed class Arm
    {
        private int _a2;
        private int _a3;
        public required ExecutionAuthority Authority { get; init; }
        public required TemplateOriginStream Stream { get; init; }
        public required int Epoch { get; init; }
        public string Key => Authority.ArmKeyForScript;
        public void A2(string body) => Authority.OnMessage($"TRACEX1|{Authority.ArmId}|{Key}|{Doc}|{Epoch}|{++_a2}|{body}");
        public string A3Message(string body) => $"TRACET1|{Authority.ArmId}|{Key}|{Doc}|{Epoch}|{++_a3}|{body}";
        public void A3(string body) => Stream.OnMessage(A3Message(body));

        /// <summary>The closure's two HMACs of one live attribute.</summary>
        public string Attribute(int level, int index, string name, string value)
        {
            var key = Convert.FromHexString(Key);
            string Mac(string digest) => Convert.ToHexString(HMACSHA256.HashData(key, Encoding.ASCII.GetBytes(digest))).ToLowerInvariant();
            return $"ATTR|{level}|{index}|{Mac(Sha("n\0" + name))}|{Mac(Sha("a\0" + name + "\0" + value))}";
        }
    }

    public static void Run(TestLog log)
    {
        var capability = HostCapability.CreateForTest();

        Arm NewArm(int epoch = 0, bool bind = true, bool seal = true)
        {
            var authority = ExecutionAuthority.Create(capability, true);
            var key = authority.ArmKeyForScript;
            authority.AcceptAck($"ACK|{Doc}|{epoch}|TXCE|{capability.Mac($"ack|{authority.ArmId}|{key}|{Doc}|{epoch}|TXCE")}");
            var arm = new Arm { Authority = authority, Stream = new TemplateOriginStream(authority), Epoch = epoch };
            arm.A2("SENTINEL|1|1|click");
            arm.A2("ROOT|1|1|click|1|0|6|0|ELEMENT|button|1|1|1");
            if (bind) arm.A2("BIND|1|1|click|1|1|1|1");
            arm.A2($"EXEC|1|1|1|7|{epoch}|LINKED_EXACT|1|BUBBLING|ACTIVE|1|1|1");
            if (seal) arm.A2("SEAL|1|" + (bind ? "SEALED|1|1|1|0|0|9" : "NOT_BOUND|0|0|0|0|0|9") + "|APPLICATION_HANDLER_IDENTITY_UNVERIFIED");
            return arm;
        }

        // One runtime node: <tag attrs...> with closure facts.
        TemplateOriginEvidence Evaluate(TemplateOriginSet? set, string tag, (string Name, string Value)[] attributes, string flags = "1110000000",
            string observer = "ENDED", Action<Arm>? tamper = null, Arm? arm = null, int count = 1)
        {
            arm ??= NewArm();
            arm.A3($"BEGIN|1|1|1|{observer}|{(observer == "RUNNING" ? "-" : "A3_SCRIPT_VECTOR")}|{arm.Epoch}|0|{count}");
            // flags: html inDocument tracked repair moved changed limit (7 used, leading positions)
            var f = flags.Select(character => character.ToString()).ToArray();
            arm.A3($"NODE|0|{tag}|{f[0]}|{f[1]}|{f[2]}|{f[3]}|{f[4]}|{f[5]}|{f[6]}|{attributes.Length}|42");
            for (var i = 0; i < attributes.Length; i++) arm.A3(arm.Attribute(0, i, attributes[i].Name, attributes[i].Value));
            tamper?.Invoke(arm);
            if (tamper is null) arm.A3($"END|{count}|{attributes.Length}");
            return arm.Stream.Evaluate(arm.Authority.Evaluate(), set);
        }
        string Status(TemplateOriginEvidence evidence) => evidence.Primary?.Status ?? evidence.State;

        // ------------------------------------------------------------------ set
        log.Section("[V127 A3] template origin set: grammar, receipt and snapshot binding");
        var history = new Candidate("a", "LITERAL", [("class", "history-action", true)]);
        var strong = new Candidate("strong", "LITERAL", [], Line: 8, Column: 12);
        var valid = ParseSet(SetBody([history, strong]));
        log.Check(valid.IsReady && valid.CandidateCount == 2 && valid.ByTag["a"].Length == 1, "valid set parsed and indexed by tag");
        var body = SetBody([history, strong]);
        var shadowSet = ParseSet(SetBody([strong, new Candidate("template", "LITERAL", [("shadowrootmode", "closed", true)])]));
        log.Check(Evaluate(shadowSet, "strong", []).PrimaryStatus == TemplateOriginStatus.DynamicDom,
            "closed declarative shadow source vetoes origin even without an M2 runtime policy");
        var opaqueTemplateSet = ParseSet(SetBody([strong, new Candidate("template", "TRANSFORM", [], Open: true)]));
        log.Check(Evaluate(opaqueTemplateSet, "strong", []).PrimaryStatus == TemplateOriginStatus.DynamicDom,
            "opaque template attributes cannot silently add a closed shadow execution channel");
        var selectedContentSet = ParseSet(SetBody([strong, new Candidate("selectedcontent", "LITERAL", [])]));
        log.Check(Evaluate(selectedContentSet, "strong", []).PrimaryStatus == TemplateOriginStatus.DynamicDom,
            "native selectedcontent clones veto origin even without an M2 runtime policy");
        // Provisional M2 parser facts require the additional host byte gate.
        TemplateOriginEvidence M2(bool verified, string snapshot = Snapshot)
        {
            var arm = NewArm();
            arm.Stream.M2Verified = verified;
            arm.A3("BEGIN|1|1|1|ENDED|A3_PARSE_COMPLETE|0|0|1");
            arm.A3($"M2|{snapshot}|0");
            arm.A3("NODE|0|strong|1|1|1|0|0|0|0|0|42|1");
            arm.A3("END|1|0");
            return arm.Stream.Evaluate(arm.Authority.Evaluate(), valid);
        }
        log.Check(M2(false).PrimaryStatus == TemplateOriginStatus.DynamicDom, "M2 provisional node without live verification is UNVERIFIED");
        log.Check(M2(true).PrimaryStatus == TemplateOriginStatus.Confirmed, "M2 verified profile and source snapshot authorize the static node");
        log.Check(M2(true, new string('a', 64)).PrimaryStatus == TemplateOriginStatus.DynamicDom, "M2 stale source policy cannot authorize another snapshot");
        var badM2 = NewArm();
        badM2.A3("BEGIN|1|1|1|ENDED|A3_PARSE_COMPLETE|0|0|1");
        badM2.A3($"M2|{Snapshot}|1");
        badM2.A3("NODE|0|strong|1|1|1|0|0|0|0|0|42|1");
        log.Check(badM2.Stream.Violation == "A3_MESSAGE_MALFORMED", "M2 missing library record is refused");
        using (var m2Cases = JsonDocument.Parse(SyntheticTraceServer.M2Resource("m2-cases.json")))
        {
            var first = m2Cases.RootElement[0];
            using var policy = JsonDocument.Parse(first.GetProperty("policyBody").GetString()!);
            var policySnapshot = first.GetProperty("snapshot").GetString();
            log.Check(ParseInertPolicy.Parse(policy.RootElement, policySnapshot) is not null, "M2 source policy validates whole receipt");
            log.Check(ParseInertPolicy.Parse(policy.RootElement, new string('0', 64)) is null, "M2 policy snapshot mismatch is refused");
            using var edited = JsonDocument.Parse(first.GetProperty("policyBody").GetString()!.Replace("JQUERY_371_TRANSIENT", "PARSE_INERT", StringComparison.Ordinal));
            log.Check(ParseInertPolicy.Parse(edited.RootElement, policySnapshot) is null, "M2 edited library profile fails its receipt");
        }
        log.Check(ParseSet(body.Replace("\"strong\"", "\"strung\"", StringComparison.Ordinal)).Reason == "TEMPLATE_ORIGINS_HASH_MISMATCH",
            "an edited set fails its receipt");
        var tamperedClass = body.Replace("\"LITERAL\"", "\"TRANSFORM\"", StringComparison.Ordinal);
        log.Check(ParseSet(tamperedClass).Reason == "TEMPLATE_ORIGINS_HASH_MISMATCH", "a class rewritten after the receipt is refused");
        log.Check(ParseSet(body, new string('1', 64)).Reason == "TEMPLATE_ORIGINS_SNAPSHOT_MISMATCH", "stale snapshot: a set for another snapshot is refused");
        log.Check(ParseSet(body, null).Reason == "TEMPLATE_ORIGINS_SNAPSHOT_MISMATCH", "no server snapshot: the set is never trusted");
        log.Check(!ParseSet("{\"reason\":\"TEMPLATE_ORIGIN_INDEX_ABSENT\",\"schemaVersion\":\"trace.pilot.template-origins/1\",\"state\":\"ABSENT\"}").IsReady &&
                  !ParseSet("{\"reason\":\"TEMPLATE_ORIGIN_CANDIDATE_MALFORMED\",\"schemaVersion\":\"trace.pilot.template-origins/1\",\"state\":\"REJECTED\"}").IsReady,
            "ABSENT and REJECTED server states are never a (complete-looking) empty set");
        string Malformed(string name, IEnumerable<Candidate> candidates) { var reason = ParseSet(SetBody(candidates)).Reason; log.Check(reason == "TEMPLATE_ORIGINS_MALFORMED", name, reason); return reason ?? "-"; }
        Malformed("literal candidate without an exact value digest is refused", [new Candidate("a", "LITERAL", [("class", null, true)])]);
        Malformed("open candidate with named attributes is refused", [new Candidate("a", "TRANSFORM", [("class", "x", true)], Open: true)]);
        Malformed("literal candidate cannot be open", [new Candidate("a", "LITERAL", [], Open: true)]);
        Malformed("identity profile cannot rewrite id", [new Candidate("a", "IDENTITY_TRANSFORM", [("id",null,true),("href",null,true)])]);
        Malformed("identity profile excludes input", [new Candidate("input", "IDENTITY_TRANSFORM", [("action",null,false)])]);
        Malformed("identity profile excludes open output", [new Candidate("form", "IDENTITY_TRANSFORM", [], Open:true)]);
        Malformed("identity profile cannot drop class", [new Candidate("form", "IDENTITY_TRANSFORM", [("class","x",false),("action",null,false)])]);
        Malformed("identity profile requires generated route field", [new Candidate("a", "IDENTITY_TRANSFORM", [("id","x",true)])]);
        Malformed("identity anchor cannot drop generated href", [new Candidate("a", "IDENTITY_TRANSFORM", [("id","x",true),("href",null,false)])]);
        Malformed("unknown candidate class is refused", [new Candidate("a", "GUESSED", [])]);
        Malformed("unsafe tag is refused", [new Candidate("A$", "LITERAL", [])]);
        Malformed("absolute source path is refused", [new Candidate("a", "LITERAL", [], File: "C:/Users/bank/Detail.cshtml")]);
        Malformed("path traversal is refused", [new Candidate("a", "LITERAL", [], File: "Web/../../secret.cshtml")]);
        Malformed("duplicate candidate identity is refused", [new Candidate("a", "LITERAL", [], Id: Sha("dup")), new Candidate("b", "LITERAL", [], Id: Sha("dup"))]);
        var extraKey = body.Replace("\"state\":\"READY\"}", "\"state\":\"READY\",\"sourcePath\":\"Web/Views/Account/Detail.cshtml\"}", StringComparison.Ordinal);
        log.Check(ParseSet(extraKey).Reason == "TEMPLATE_ORIGINS_MALFORMED", "an extra response field (page-style source path) is refused");

        // --------------------------------------------------------------- stream
        log.Section("[V127 A3] host authority: only the authenticated TRACET1 stream of the bound root counts");
        var confirmed = Evaluate(valid, "a", [("class", "history-action")]);
        log.Check(confirmed.State == TemplateOriginEvidence.Evaluated && confirmed.Primary is { Status: TemplateOriginStatus.Confirmed, SourcePath: "Web/Views/Account/Detail.cshtml", StartLine: 7, StartColumn: 8 } primary &&
                  primary.AnalyzedSnapshotSha256 == Snapshot && primary.SourceAuthority == "UNVERIFIED" && primary.SourceAuthorityReason == TemplateOriginStatus.SourceAuthorityDeferred &&
                  primary.RuntimeDocumentGeneration == Doc + ":0" && primary.RuntimeNodeIdentity == "0:42",
            "exact literal match: CONFIRMED with span, snapshot, generation and deferred source authority");

        var imitation = NewArm();
        foreach (var forged in new[] { "BEGIN|1|1|1|ENDED|-|0|0|1", "NODE|0|a|1|1|1|0|0|0|0|0|42", "END|1|0" })
            imitation.Stream.OnMessage($"TRACET1|{imitation.Authority.ArmId}|{new string('0', 64)}|{Doc}|0|1|{forged}");
        imitation.Stream.OnMessage("{\"sourcePath\":\"Web/Views/Account/Detail.cshtml\",\"line\":7,\"status\":\"TEMPLATE_ORIGIN_CONFIRMED\"}");
        var imitated = imitation.Stream.Evaluate(imitation.Authority.Evaluate(), valid);
        log.Check(imitation.Stream.IgnoredMessages == 3 && imitated.State == TemplateOriginStatus.RuntimeEvidenceUnavailable && imitated.Subjects.Count == 0,
            "messages without the arm key and page JSON with source fields are ignored");

        void Rejected(string name, Action<Arm> tamper, string expectedViolation)
        {
            var arm = NewArm();
            var result = Evaluate(valid, "a", [("class", "history-action")], tamper: tamper, arm: arm);
            log.Check(result.State == TemplateOriginStatus.EvidenceRejected && arm.Stream.Violation == expectedViolation && result.Subjects.Count == 0,
                name, $"{result.State}/{arm.Stream.Violation}");
        }
        Rejected("message for another document instance is refused", arm => arm.Stream.OnMessage(
            $"TRACET1|{arm.Authority.ArmId}|{arm.Key}|{new string('f', 32)}|0|4|END|1|1"), "A3_DOCUMENT_MISMATCH");
        Rejected("message from a stale document epoch is refused", arm => arm.Stream.OnMessage(
            $"TRACET1|{arm.Authority.ArmId}|{arm.Key}|{Doc}|1|4|END|1|1"), "A3_EPOCH_MISMATCH");
        Rejected("sequence gap is refused", arm => arm.Stream.OnMessage($"TRACET1|{arm.Authority.ArmId}|{arm.Key}|{Doc}|0|9|END|1|1"), "A3_STREAM_SEQUENCE");
        Rejected("candidate-count mismatch in END is refused", arm => arm.A3("END|1|2"), "A3_MESSAGE_MALFORMED");
        Rejected("forged source path/span/template id fields are refused", arm => arm.A3("END|1|1|Web/Views/Account/Detail.cshtml|7|8|template"), "A3_MESSAGE_MALFORMED");
        Rejected("a second node beyond BEGIN's count is refused", arm => arm.A3("NODE|1|div|1|1|1|0|0|0|0|0|43"), "A3_MESSAGE_MALFORMED");
        Rejected("a message after END is refused", arm => { arm.A3("END|1|1"); arm.A3("NODE|1|div|1|1|1|0|0|0|0|0|43"); }, "A3_MESSAGE_AFTER_END");
        Rejected("an unknown message kind is refused", arm => arm.A3("CONFIRM|0|Web/Views/Account/Detail.cshtml"), "A3_MESSAGE_MALFORMED");

        var incomplete = Evaluate(valid, "a", [("class", "history-action")], tamper: _ => { });
        log.Check(incomplete.State == TemplateOriginStatus.EvidenceRejected && incomplete.Reason == "A3_STREAM_INCOMPLETE", "a stream without END is never evaluated");

        var replayed = NewArm();
        var victim = NewArm();
        replayed.A3("BEGIN|1|1|1|ENDED|A3_SCRIPT_VECTOR|0|0|1");
        replayed.A3("NODE|0|a|1|1|1|0|0|0|0|1|42");
        var foreignAttribute = replayed.A3Message(replayed.Attribute(0, 0, "class", "history-action"));
        victim.A3("BEGIN|1|1|1|ENDED|A3_SCRIPT_VECTOR|0|0|1");
        victim.A3("NODE|0|a|1|1|1|0|0|0|0|1|42");
        victim.Stream.OnMessage(foreignAttribute);
        log.Check(victim.Stream.IgnoredMessages == 1, "a message replayed from another arm (other key) is ignored");

        var otherTree = NewArm();
        otherTree.A3("BEGIN|2|1|1|ENDED|A3_SCRIPT_VECTOR|0|0|1");
        otherTree.A3("NODE|0|a|1|1|1|0|0|0|0|1|42");
        otherTree.A3(otherTree.Attribute(0, 0, "class", "history-action"));
        otherTree.A3("END|1|1");
        var otherTreeResult = otherTree.Stream.Evaluate(otherTree.Authority.Evaluate(), valid);
        log.Check(otherTreeResult.State == TemplateOriginStatus.EvidenceRejected && otherTreeResult.Reason == "A3_BINDING_MISMATCH",
            "facts for another root dispatch (replayed node binding) are refused", otherTreeResult.Reason);

        var unbound = Evaluate(valid, "a", [("class", "history-action")], arm: NewArm(bind: false));
        log.Check(unbound.State == TemplateOriginStatus.InteractionNotBound, "no A2 BIND: template binding is never evaluated", unbound.State);
        var unsealed = Evaluate(valid, "a", [("class", "history-action")], arm: NewArm(seal: false));
        log.Check(unsealed.State == TemplateOriginStatus.InteractionNotBound, "no A2 SEAL: template binding is never evaluated", unsealed.State);
        var generation = Evaluate(valid, "a", [("class", "history-action")], arm: NewArm(epoch: 1));
        log.Check(Status(generation) == TemplateOriginStatus.DocumentGeneration, "a later document generation never binds (stale generation)", Status(generation));

        // ----------------------------------------------------------- node facts
        log.Section("[V127 A3] runtime node facts decide before any candidate");
        (string Flags, string Observer, string Expected, string Name)[] facts =
        [
            ("1100000000", "ENDED", TemplateOriginStatus.DynamicDom, "not parser-inserted before the first script vector (A5)"),
            ("1100000000", "OVERFLOW", TemplateOriginStatus.RuntimeEvidenceLimit, "untracked after observer overflow (bounded, fail closed)"),
            ("1111000000", "ENDED", TemplateOriginStatus.ParserRepair, "inserted twice or removed during parsing"),
            ("1110100000", "ENDED", TemplateOriginStatus.DynamicDom, "moved after parsing (A5)"),
            ("1110010000", "ENDED", TemplateOriginStatus.DynamicAttribute, "attributes changed after parsing (A4)"),
            ("1110001000", "ENDED", TemplateOriginStatus.RuntimeEvidenceLimit, "attribute bound exceeded"),
            ("0110000000", "ENDED", TemplateOriginStatus.RuntimeNodeNotStatic, "foreign-namespace node"),
            ("1010000000", "ENDED", TemplateOriginStatus.RuntimeNodeNotStatic, "node outside the document (shadow/detached)")
        ];
        foreach (var (flags, observer, expected, name) in facts)
        {
            var attributes = flags[6] == '1' ? Array.Empty<(string, string)>() : new[] { ("class", "history-action") };
            var result = Evaluate(valid, "a", attributes, flags, observer);
            log.Check(Status(result) == expected, name, Status(result));
        }
        log.Check(Status(Evaluate(null, "a", [("class", "history-action")])) == TemplateOriginStatus.SourceSpanUnavailable &&
                  Status(Evaluate(TemplateOriginSet.Unavailable("TEMPLATE_ORIGINS_NOTFOUND"), "a", [("class", "history-action")])) == TemplateOriginStatus.SourceSpanUnavailable,
            "no ready set: UNVERIFIED_SOURCE_SPAN_UNAVAILABLE");

        // --------------------------------------------------------------- matcher
        log.Section("[V127 A3] exact candidate compatibility and status precedence");
        string Match(IEnumerable<Candidate> candidates, string tag, (string, string)[] attributes, IEnumerable<(string, int)>? emitters = null, IEnumerable<(string, int)>? guards = null) =>
            Status(Evaluate(ParseSet(SetBody(candidates, emitters, guards)), tag, attributes));
        var link = new Candidate("a", "LITERAL", [("class", "history-action", true), ("href", "/x", true)]);
        log.Check(Match([link], "a", [("class", "history-action"), ("href", "/x")]) == TemplateOriginStatus.Confirmed, "all attributes exact: CONFIRMED");
        log.Check(Match([link], "a", [("class", "history-action")]) == TemplateOriginStatus.NotFound, "a required attribute missing at runtime: no candidate");
        log.Check(Match([link], "a", [("class", "history-action"), ("href", "/x"), ("data-x", "1")]) == TemplateOriginStatus.NotFound, "an attribute the start tag never had: no candidate");
        log.Check(Match([link], "a", [("class", "history-actions"), ("href", "/x")]) == TemplateOriginStatus.NotFound, "a different value: no candidate");
        log.Check(Match([link], "b", [("class", "history-action"), ("href", "/x")]) == TemplateOriginStatus.NotFound, "a different tag: no candidate");
        log.Check(Match([link, link with { Line = 20 }], "a", [("class", "history-action"), ("href", "/x")]) == TemplateOriginStatus.Ambiguous, "two identical literals: AMBIGUOUS, never a pick");
        var dynamic = new Candidate("a", "DYNAMIC_ATTRIBUTE", [("class", "history-action", true), ("id", null, false)], Line: 30);
        log.Check(Match([dynamic], "a", [("class", "history-action")]) == TemplateOriginStatus.DynamicAttribute, "a droppable Razor attribute absent at runtime: A4");
        log.Check(Match([dynamic], "a", [("class", "history-action"), ("id", "TR330006100519786457841326")]) == TemplateOriginStatus.DynamicAttribute, "any runtime value of a Razor attribute: A4");
        log.Check(Match([new Candidate("a", "LITERAL", [("class", "history-action", true)]), dynamic], "a", [("class", "history-action")]) == TemplateOriginStatus.DynamicAttribute,
            "one literal plus a compatible dynamic candidate is not unique (A4)");
        var helper = new Candidate("a", "TRANSFORM", [("class", "helper-link", true), ("href", null, true)], Line: 40);
        log.Check(Match([helper], "a", [("class", "helper-link"), ("href", "/Account/History")]) == TemplateOriginStatus.Transform, "anchor tag helper output: TRANSFORM");
        var identity = new Candidate("a", "IDENTITY_TRANSFORM", [("id","identity-link",true),("class","helper-link",true),("href",null,true)],Line:60);
        log.Check(Match([identity],"a",[("id","identity-link"),("class","helper-link"),("href","/generated")])==TemplateOriginStatus.Confirmed,
            "Anchor identity is confirmed independently of generated href value");
        log.Check(Match([identity],"a",[("id","changed"),("class","helper-link"),("href","/generated")])==TemplateOriginStatus.NotFound,
            "built-in identity cannot rewrite id");
        log.Check(Match([identity,identity with {Line=61}],"a",[("id","identity-link"),("class","helper-link"),("href","/generated")])==TemplateOriginStatus.Ambiguous,
            "two identity candidates remain ambiguous");
        log.Check(Match([identity],"a",[("id","identity-link"),("class","helper-link"),("href","/generated")],emitters:[("*",1)])==TemplateOriginStatus.Transform,
            "W4/W6 raw output without a source parse witness still vetoes identity");
        var formIdentity=new Candidate("form","IDENTITY_TRANSFORM",[("id","identity-form",true),("action",null,false)],Line:62);
        log.Check(Match([formIdentity],"form",[("id","identity-form"),("action","/generated")],emitters:[("input",1)])==TemplateOriginStatus.Confirmed,
            "Form identity and antiforgery input output have separate effects");
        log.Check(Match([new Candidate("a", "LITERAL", [("class", "history-action", true)]), helper], "a", [("class", "history-action")]) == TemplateOriginStatus.Confirmed,
            "a tag helper with other literal attributes does not block an exact literal");
        log.Check(Match([new Candidate("a", "LITERAL", [("class", "history-action", true)]), new Candidate("a", "TRANSFORM", [], Open: true, Line: 50)], "a", [("class", "history-action")]) == TemplateOriginStatus.Transform,
            "an open (unmodeled) transform blocks every element of its tag");
        log.Check(Match([new Candidate("a", "LITERAL", [("class", "history-action", true)])], "a", [("class", "history-action")], emitters: [("a", 1)]) == TemplateOriginStatus.Transform,
            "an emitter of the tag (HTML helper) blocks the binding");
        log.Check(Match([new Candidate("a", "LITERAL", [("class", "history-action", true)])], "a", [("class", "history-action")], emitters: [("*", 1)]) == TemplateOriginStatus.Transform,
            "an any-tag emitter (Html.Raw) blocks the binding");
        log.Check(Match([new Candidate("a", "LITERAL", [("class", "history-action", true)])], "a", [("class", "history-action")], emitters: [("input", 1)]) == TemplateOriginStatus.Confirmed,
            "an emitter of another tag does not block");
        log.Check(Match([new Candidate("a", "LITERAL", [("class", "history-action", true)])], "a", [("class", "history-action")], guards: [("CSHARP_RAW_MARKUP_PRODUCER", 1)]) == TemplateOriginStatus.Transform,
            "a snapshot guard blocks every binding");
        var scopedPlain = new Candidate("button", "LITERAL", [("id", "a3thPlain", true)]);
        var scopedTarget = new Candidate("span", "TRANSFORM", [], Open: true, Line: 55);
        log.Check(Match([scopedPlain, scopedTarget], "button", [("id", "a3thPlain")]) == TemplateOriginStatus.Confirmed,
            "A3TH proven non-targeted plain element returns to ordinary A3 matching");
        log.Check(Match([scopedPlain, new Candidate("button", "TRANSFORM", [], Open: true, Line: 56)], "button", [("id", "a3thPlain")]) == TemplateOriginStatus.Transform,
            "A3TH possibly targeted same-tag element remains vetoed");
        log.Check(Match([scopedPlain, scopedTarget], "button", [("id", "a3thPlain")], emitters: [("*", 1)]) == TemplateOriginStatus.Transform,
            "A3TH arbitrary custom-helper output cannot make another-tag literal twin unique");
        log.Check(Match([scopedPlain], "button", [("id", "a3thPlain")], guards: [("CUSTOM_TAG_HELPER_ASSEMBLY", 1)]) == TemplateOriginStatus.Transform,
            "A3TH missing assembly/source closure still globally vetoes plain elements");
        log.Check(Match([new Candidate("b", "PARSER_REPAIR", [("class", "bold", true)])], "b", [("class", "bold")]) == TemplateOriginStatus.ParserRepair, "a formatting element the parser may clone: PARSER_REPAIR");
        log.Check(Match([new Candidate("tbody", "LITERAL", [])], "tbody", []) == TemplateOriginStatus.ParserRepair, "an attribute-less tbody may be parser-implied");
        log.Check(Match([new Candidate("tbody", "LITERAL", [("id", "rows", true)])], "tbody", [("id", "rows")]) == TemplateOriginStatus.Confirmed, "a tbody with its own attributes can bind");
        log.Check(Match([new Candidate("body", "LITERAL", [("class", "page", true)])], "body", [("class", "page")]) == TemplateOriginStatus.ParserRepair, "body is never bound (attribute merge)");
        log.Check(Match([new Candidate("strong", "LITERAL", [])], "strong", []) == TemplateOriginStatus.Confirmed, "an attribute-less element binds only when unique in the snapshot");
        var loop = Evaluate(ParseSet(SetBody([new Candidate("li", "LITERAL", [("class", "row", true)], Loop: true)])), "li", [("class", "row")]);
        log.Check(loop.Primary is { Status: TemplateOriginStatus.Confirmed, RuntimeInstance: TemplateOriginStatus.LoopMultiplicity },
            "loop origin confirmed; runtime instance identity UNVERIFIED_RENDER_LOOP_MULTIPLICITY");

        // HOTFIX-013 (A3-F1): the production fixture set, runtime attributes exactly as the
        // browser tokenizes the served bytes. A literal twin must not become unique.
        log.Section("[V127 A3-F1] unquoted Razor values and tokenizer divergence over the production fixture set");
        var fixtureBody = SyntheticTraceServer.A3TemplateOrigins();
        string fixtureSnapshot;
        using (var fixtureDocument = JsonDocument.Parse(fixtureBody)) fixtureSnapshot = fixtureDocument.RootElement.GetProperty("set").GetProperty("snapshotSha256").GetString()!;
        var fixtureSet = ParseSet(fixtureBody, fixtureSnapshot);
        (string Tag, (string, string)[] Attributes, string Expected, string Name)[] f1 =
        [
            ("mark", [("title", "x"), ("class", "mark-literal")], TemplateOriginStatus.ParserRepair, "title=@Model.T rendered 'x class=mark-literal': not the literal twin"),
            ("kbd", [("id", "kbd-a"), ("class", "kbd-literal")], TemplateOriginStatus.ParserRepair, "id=@Model.Id with an injected class"),
            ("samp", [("title", "class=\"samp-swallowed\"")], TemplateOriginStatus.ParserRepair, "empty unquoted value swallowed the next attribute"),
            ("var", [("data-x", "d"), ("aria-hidden", "true"), ("aria-label", "v")], TemplateOriginStatus.ParserRepair, "data-x=@Model.X with an injected aria-*"),
            ("dfn", [("title", "a\vclass=k")], TemplateOriginStatus.ParserRepair, "VT kept inside an unquoted static value"),
            ("data", [("value", "n id=z")], TemplateOriginStatus.ParserRepair, "NBSP kept inside an unquoted static value"),
            ("span", [("title", "plain"), ("class", "unquoted-safe")], TemplateOriginStatus.Confirmed, "unquoted literal value without Razor stays exact"),
            ("abbr", [("title", "t"), ("class", "tokenizer-safe")], TemplateOriginStatus.Confirmed, "unquoted literal value in static HTML stays exact"),
            ("cite", [("title", "x class=mark-literal"), ("class", "quoted-razor")], TemplateOriginStatus.DynamicAttribute, "double-quoted Razor value stays A4")
        ];
        foreach (var (tag, attributes, expected, name) in f1)
        {
            var result = Status(Evaluate(fixtureSet, tag, attributes));
            log.Check(fixtureSet.IsReady && result == expected, name, result);
        }

        // -------------------------------------------------------------- bounds
        log.Section("[V127 A3] bounds and host performance (synthetic)");
        var many = Enumerable.Range(0, 200000).Select(index => new Candidate("div", "LITERAL", [("class", "row-" + index.ToString(CultureInfo.InvariantCulture), true)], Line: 1 + index % 5000,
            Id: Sha("bulk:" + index))).ToList();
        var bulkBody = SetBody(many);
        many.Clear();
        var before = GC.GetTotalMemory(true);
        var watch = Stopwatch.StartNew();
        var bulk = ParseSet(bulkBody);
        var parseMs = watch.Elapsed.TotalMilliseconds;
        var retained = GC.GetTotalMemory(true) - before;
        watch.Restart();
        var bulkResult = Evaluate(bulk, "div", [("class", "row-199999")]);
        var evaluateMs = watch.Elapsed.TotalMilliseconds;
        log.Write($"A3_HOST_PERF candidates=200000 setBytes={Encoding.UTF8.GetByteCount(bulkBody)} parseMs={parseMs.ToString("F1", CultureInfo.InvariantCulture)} evaluateMs={evaluateMs.ToString("F1", CultureInfo.InvariantCulture)} retainedSetBytes={retained}");
        log.Check(bulk.IsReady && Status(bulkResult) == TemplateOriginStatus.Confirmed, "200,000-candidate set parsed and evaluated exactly");
        var tooMany = SetBody(Enumerable.Range(0, TemplateOriginSet.MaxCandidates + 1).Select(index => new Candidate("i", "LITERAL", [], Line: 1, Id: Sha("over:" + index))));
        log.Check(ParseSet(tooMany).Reason == "TEMPLATE_ORIGINS_MALFORMED", "a set above the candidate bound is refused whole (never truncated)");
    }
}
