using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Trace.Browser.Testing;
using Trace.Browser.Trace;

namespace Trace.Browser.Modes;

/// <summary>
/// V12.7-A5 host tests (--test-suite): the dynamic DOM callsite set grammar, receipt
/// and snapshot binding, the V8 callsite registry (token plan, resolution checks,
/// taint), the authenticated TRACET5 stream and the evaluator's fail-closed
/// precedence. Every stream is exactly what the genuine closure would post, or a
/// named forgery of it.
/// </summary>
internal static class DynamicDomTests
{
    private const string Doc = "0123456789abcdef0123456789abcdef";
    private const string Snapshot = "5f1c3a0b2e4d6f8091a2b3c4d5e6f708192a3b4c5d6e7f8091a2b3c4d5e6f708";

    private static string Sha(string text) => Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(text))).ToLowerInvariant();

    private sealed record FileSpec(string Path, string Served, string? Url = null, string[]? Flags = null);

    /// <summary>One callsite tuple exactly as the server projects it.</summary>
    private sealed record Site(string Name, int File, string Operation, string Form, string Support, string? Detail, string? Receiver, string? Target,
        int Line, int Column, int EndColumn, int? BreakColumn, int? Condition)
    {
        public string Id => Sha("site:" + Name);
    }

    private static string SetBody(IEnumerable<Site> sites, IReadOnlyList<FileSpec> files, string snapshot = Snapshot, Func<string, string>? tamper = null,
        bool reversed = false)
    {
        string Key(string? value) => value is null ? "null" : JsonSerializer.Serialize(value);
        var ordered = sites.OrderBy(item => item.Id, StringComparer.Ordinal);
        var rows = (reversed ? ordered.Reverse() : ordered).Select(item =>
            $"[{Key(item.Id)},{item.File},{Key(item.Operation)},{Key(item.Form)},{Key(item.Support)},{Key(item.Detail)},{Key(item.Receiver)},{item.Target ?? "null"}," +
            $"{item.Line},{item.Column},{item.Line},{item.EndColumn}," + (item.BreakColumn is { } b ? $"{item.Line},{b}" : "null,null") + "," +
            (item.Condition is { } c ? c.ToString(CultureInfo.InvariantCulture) : "null") + "]");
        var fileRows = files.Select(item => $"[\"bank-web\",{Key(item.Path)},{Key(Sha("file:" + item.Path))},{Key(item.Served)},{Key(item.Url)},[" +
            string.Join(',', (item.Flags ?? []).Select(Key)) + "]]");
        var set = "{\"analyzerVersion\":\"trace.a5.callsite-analyzer/1\",\"callsites\":[" + string.Join(',', rows) + "],\"files\":[" + string.Join(',', fileRows) +
                  "],\"grammarVersion\":\"trace.a5.dynamic-dom-grammar/1\",\"snapshotSha256\":\"" + snapshot + "\"}";
        if (tamper is not null) set = tamper(set);
        return "{\"schemaVersion\":\"trace.pilot.dynamic-dom-origins/1\",\"set\":" + set + ",\"setSha256\":\"" + Sha(set) + "\",\"state\":\"READY\"}";
    }

    private static DynamicDomOriginSet Parse(string body, string? snapshot = Snapshot)
    {
        using var document = JsonDocument.Parse(body);
        return DynamicDomOriginSet.Parse(document.RootElement, snapshot);
    }

    private sealed class Arm
    {
        private int _a2;
        private int _a5;
        public required ExecutionAuthority Authority { get; init; }
        public required DynamicDomStream Stream { get; init; }
        public required int Epoch { get; init; }
        public string Key => Authority.ArmKeyForScript;
        public void A2(string body) => Authority.OnMessage($"TRACEX1|{Authority.ArmId}|{Key}|{Doc}|{Epoch}|{++_a2}|{body}");
        public string Message(string body) => $"TRACET5|{Authority.ArmId}|{Key}|{Doc}|{Epoch}|{++_a5}|{body}";
        public void A5(string body) => Stream.OnMessage(Message(body));
        public string Mac(string token) =>
            Convert.ToHexString(HMACSHA256.HashData(Convert.FromHexString(Key), Encoding.ASCII.GetBytes(Sha("a5t\0" + token)))).ToLowerInvariant();
    }

    /// <summary>One operation as the closure reports it.</summary>
    private sealed record Op(int Kind, int Sequence, string Bind, string? Token, int Epoch = 0, bool Nested = false, bool Overflow = false, bool Risky = false,
        bool Foreign = false, bool Observed = true);

    private sealed record HopSpec(string RuntimeId, string Parser, string Role, Op? Operation, bool HasSource = false, bool Gap = false, bool Cross = false);

    public static void Run(TestLog log)
    {
        var capability = HostCapability.CreateForTest();

        // ------------------------------------------------------------ fixture set
        var files = new List<FileSpec>
        {
            new("Web/wwwroot/js/app.js", Sha("served:app"), "js/app.js"),
            new("Web/wwwroot/js/dup-a.js", Sha("served:dup")),
            new("Web/wwwroot/js/dup-b.js", Sha("served:dup")),
            new("Web/wwwroot/lib/jquery.min.js", Sha("served:jq"), "lib/jquery.min.js", ["LIBRARY_FILE"])
        };
        var create = new Site("create", 0, "CREATE_ELEMENT", "DOCUMENT_CALL", "SUPPORTED", null, null, "{\"tag\":\"button\"}", 5, 17, 49, 26, 1);
        var append = new Site("append", 0, "APPEND_CHILD", "IDENT_CALL", "SUPPORTED", null, "host", "{\"arguments\":1}", 7, 4, 26, 9, 9);
        var clone = new Site("clone", 0, "CLONE_NODE", "IDENT_CALL", "SUPPORTED", null, "src", "{\"deep\":true}", 9, 14, 34, 18, 3);
        var shallow = new Site("shallow", 0, "CLONE_NODE", "IDENT_CALL", "SUPPORTED", null, "src", "{\"deep\":false}", 10, 14, 35, 18, 3);
        var html = new Site("html", 0, "INNER_HTML", "STATEMENT", "SUPPORTED", null, "box", "{\"html\":\"IDENTIFIER\"}", 11, 4, 24, 4, 7);
        var import = new Site("import", 0, "IMPORT_NODE", "DOCUMENT_CALL", "SUPPORTED", null, null, "{\"deep\":true,\"source\":\"src\"}", 12, 14, 44, 23, 5);
        var dynamic = new Site("dynamic", 0, "CREATE_ELEMENT", "CALL", "UNVERIFIED_DYNAMIC_DOM_SOURCE_ARGUMENT", "DYNAMIC_TAG_NAME", null, null, 13, 14, 40, 23, 0);
        var alias = new Site("alias", 0, "CREATE_ELEMENT", "REFERENCE", "UNVERIFIED_DYNAMIC_DOM_OPERATION_UNSUPPORTED", "OPERATION_ALIAS", null, null, 14, 14, 36, null, null);
        var dupA = new Site("dupA", 1, "CREATE_ELEMENT", "DOCUMENT_CALL", "SUPPORTED", null, null, "{\"tag\":\"button\"}", 3, 14, 46, 23, 1);
        var dupB = new Site("dupB", 2, "CREATE_ELEMENT", "DOCUMENT_CALL", "SUPPORTED", null, null, "{\"tag\":\"button\"}", 3, 14, 46, 23, 1);
        var framework = new Site("framework", 3, "CREATE_ELEMENT", "CALL", "UNVERIFIED_DYNAMIC_DOM_FRAMEWORK_RENDER", "LIBRARY_FILE", null, null, 1, 900, 930, 902, 0);
        var sites = new[] { create, append, clone, shallow, html, import, dynamic, alias, dupA, dupB, framework };
        var body = SetBody(sites, files);
        var set = Parse(body);

        // -------------------------------------------------------------------- set
        log.Section("[V127 A5] dynamic DOM callsite set: grammar, receipt, snapshot binding and whole-set authority");
        log.Check(set.IsReady && set.Callsites.Count == sites.Length && set.DuplicateContent.SetEquals([1, 2]) && set.SnapshotSha256 == Snapshot,
            "valid set parsed: every callsite, receipt, snapshot; identical served files are known duplicates", set.Reason);
        string Refused(string name, string text, string expected, string? snapshot = Snapshot)
        {
            var reason = Parse(text, snapshot).Reason ?? "READY";
            log.Check(reason == expected, name, reason);
            return reason;
        }
        Refused("an edited set fails its receipt", body.Replace("\"button\"", "\"a\"", StringComparison.Ordinal), "DYNAMIC_DOM_ORIGINS_HASH_MISMATCH");
        Refused("another snapshot (stale set)", body, "DYNAMIC_DOM_ORIGINS_SNAPSHOT_MISMATCH", new string('1', 64));
        Refused("no expected snapshot", body, "DYNAMIC_DOM_ORIGINS_SNAPSHOT_MISMATCH", null);
        Refused("records reordered", SetBody(sites, files, reversed: true), "DYNAMIC_DOM_ORIGINS_IDENTITY_CONFLICT");
        Refused("a supported callsite with a reason", SetBody([.. sites.Skip(1), create with { Detail = "GUESSED" }], files), "DYNAMIC_DOM_ORIGINS_MALFORMED");
        Refused("a supported callsite without a break location", SetBody([.. sites.Skip(1), create with { BreakColumn = null }], files), "DYNAMIC_DOM_ORIGINS_MALFORMED");
        Refused("a supported callsite in a library file", SetBody([.. sites, create with { Name = "lib", File = 3 }], files), "DYNAMIC_DOM_ORIGINS_MALFORMED");
        Refused("a supported callsite with another condition kind", SetBody([.. sites.Skip(1), create with { Condition = 9 }], files), "DYNAMIC_DOM_ORIGINS_MALFORMED");
        Refused("an unsupported callsite carrying a receiver", SetBody([.. sites.Where(item => item != dynamic), dynamic with { Receiver = "host" }], files),
            "DYNAMIC_DOM_ORIGINS_MALFORMED");
        Refused("an unsupported callsite claiming an exact condition", SetBody([.. sites.Where(item => item != dynamic), dynamic with { Condition = 1 }], files),
            "DYNAMIC_DOM_ORIGINS_MALFORMED");
        Refused("an upper-case createElement tag", SetBody([.. sites.Skip(1), create with { Target = "{\"tag\":\"Button\"}" }], files), "DYNAMIC_DOM_ORIGINS_MALFORMED");
        Refused("a target field the operation does not have", SetBody([.. sites.Skip(1), create with { Target = "{\"tag\":\"button\",\"deep\":true}" }], files),
            "DYNAMIC_DOM_ORIGINS_MALFORMED");
        Refused("a receiver that is not an identifier", SetBody([.. sites.Where(item => item != append), append with { Receiver = "a.b" }], files), "DYNAMIC_DOM_ORIGINS_MALFORMED");
        Refused("a break location outside the span", SetBody([.. sites.Skip(1), create with { BreakColumn = 60 }], files), "DYNAMIC_DOM_ORIGINS_MALFORMED");
        Refused("an unknown operation", SetBody([.. sites.Skip(1), create with { Operation = "GUESS" }], files), "DYNAMIC_DOM_ORIGINS_MALFORMED");
        Refused("an escaping path", SetBody(sites, [files[0] with { Path = "Web/../../secret.js" }, .. files.Skip(1)]), "DYNAMIC_DOM_ORIGINS_MALFORMED");
        Refused("an unknown file flag", SetBody(sites, [.. files.Take(3), files[3] with { Flags = ["LIBRARY_FILE", "TRUSTED"] }]), "DYNAMIC_DOM_ORIGINS_MALFORMED");
        Refused("a callsite of a file that is not listed", SetBody([.. sites.Skip(1), create with { File = 9 }], files), "DYNAMIC_DOM_ORIGINS_MALFORMED");
        using (var absent = JsonDocument.Parse("{\"reason\":\"DYNAMIC_DOM_ORIGIN_INDEX_ABSENT\",\"schemaVersion\":\"trace.pilot.dynamic-dom-origins/1\",\"state\":\"ABSENT\"}"))
            log.Check(DynamicDomOriginSet.Parse(absent.RootElement, Snapshot) is { IsReady: false, State: "ABSENT" }, "an absent set is explicit, never an empty ready set");

        // --------------------------------------------------------------- registry
        log.Section("[V127 A5] callsite registry: token plan, conditions, V8 resolution checks, taint");
        var registry = new DynamicDomRegistry();
        var plan = registry.Prepare(set);
        DynamicDomRegistry.Registration Reg(Site site) => plan.Single(item => item.Callsite.Id == site.Id);
        log.Check(plan.Count == sites.Count(item => item.BreakColumn is not null) && plan.All(item => item.Token.Length == 32 && item.Token.All(char.IsAsciiHexDigitLower)) &&
                  plan.Select(item => item.Token).Distinct().Count() == plan.Count, "one fresh 128-bit token per registrable callsite; references are not registered");
        log.Check(Reg(create).Supported && !Reg(dynamic).Supported && Reg(dynamic).Reason == DynamicDomStatus.SourceArgument &&
                  Reg(framework).Reason == DynamicDomStatus.FrameworkRender, "supported callsites are exact; the others only name their reason");
        log.Check(!Reg(dupA).Supported && Reg(dupA).Reason == DynamicDomStatus.Ambiguous && Reg(dupA).ReasonDetail == "DUPLICATE_FILE_CONTENT",
            "a callsite in one of two identical files is never exact");
        log.Check(Reg(create).Condition == $"window.top===window&&typeof window.__traceEventRegistryV2===\"object\"&&window.__traceEventRegistryV2.a5Site(\"{Reg(create).Token}\",1)" &&
                  Reg(append).Condition.EndsWith($"a5Site(\"{Reg(append).Token}\",9,host)", StringComparison.Ordinal) &&
                  Reg(dynamic).Condition.EndsWith($"a5Site(\"{Reg(dynamic).Token}\",0)", StringComparison.Ordinal),
            "conditions: top frame only, frozen api, token, kind, and the local receiver identifier only");
        log.Check(Reg(create).UrlRegex == "^[^?#]*/js\\/app\\.js(?:[?#].*)?$" && Reg(dupA).UrlRegex == "^[^?#]*/dup\\-a\\.js(?:[?#].*)?$" &&
                  new System.Text.RegularExpressions.Regex(Reg(create).UrlRegex).IsMatch("http://127.0.0.1:8080/app/js/app.js?v=3") &&
                  !new System.Text.RegularExpressions.Regex(Reg(create).UrlRegex).IsMatch("http://127.0.0.1:8080/js/xapp.js"),
            "breakpoint URL filter: wwwroot URL path (or file name), escaped; the content hash decides", Reg(create).UrlRegex);
        registry.AcceptScriptParsed("11", "http://127.0.0.1:1/js/app.js?v=3", Sha("served:app"));
        registry.AcceptScriptParsed("12", "http://127.0.0.1:1/other/js/app.js", Sha("served:other"));
        registry.AcceptScriptParsed("13", "", Sha("condition"));
        registry.Bind(Reg(create), "bp-create", [("11", 4, 26)]);
        registry.Bind(Reg(append), "bp-append", [("11", 6, 9)]);
        registry.Bind(Reg(clone), "bp-clone", [("11", 8, 18)]);
        registry.Bind(Reg(shallow), "bp-shallow", [("11", 9, 18)]);
        registry.Bind(Reg(html), "bp-html", [("11", 10, 4)]);
        registry.Bind(Reg(import), "bp-import", []);
        registry.AcceptResolved("bp-import", "11", 11, 23);
        registry.AcceptResolved("bp-late", "11", 12, 23);
        registry.Bind(Reg(dynamic), "bp-late", []);
        registry.Bind(Reg(framework), "bp-framework", [("11", 0, 902)]);
        log.Check(Reg(create) is { Resolutions: 1, Taint: null } && Reg(import) is { Resolutions: 1, Taint: null } && Reg(dynamic) is { Resolutions: 1, Taint: null },
            "exact resolutions (also one reported before its breakpoint id was known) keep the token");
        log.Check(Reg(framework).Taint == "SCRIPT_CONTENT_MISMATCH", "a resolution in a script with another hash taints the token", Reg(framework).Taint);
        var moveSet = Parse(body);
        var probe = new DynamicDomRegistry();
        var probePlan = probe.Prepare(moveSet);
        probe.AcceptScriptParsed("21", "http://h/js/app.js", Sha("served:app"));
        var probeCreate = probePlan.Single(item => item.Callsite.Id == create.Id);
        probe.Bind(probeCreate, "bp", [("21", 4, 27)]);
        log.Check(probeCreate.Taint == "BREAK_LOCATION_MISMATCH", "a resolution at another location taints the token", probeCreate.Taint);
        var probeAppend = probePlan.Single(item => item.Callsite.Id == append.Id);
        probe.Bind(probeAppend, "bp2", [("99", 6, 9)]);
        log.Check(probeAppend.Taint == "SCRIPT_HASH_UNKNOWN", "a resolution in a script V8 never reported taints the token", probeAppend.Taint);
        probe.AcceptResolved("bp", "21", 4, 26);
        log.Check(probeCreate.Taint == "BREAK_LOCATION_MISMATCH", "taint is sticky: a later exact resolution does not clear it");
        probe.Invalidate("A5_TEST");
        log.Check(probe.State == "UNAVAILABLE" && probePlan.All(item => item.Taint is not null), "invalidation ends every token's authority");
        var many = Enumerable.Range(0, DynamicDomRegistry.MaxBreakpoints + 1)
            .Select(index => create with { Name = "many" + index.ToString(CultureInfo.InvariantCulture), Line = 20 + index });
        var partial = new DynamicDomRegistry();
        var partialPlan = partial.Prepare(Parse(SetBody(many, files)));
        log.Check(partial.State == "PARTIAL" && partial.Reason == "A5_BREAKPOINT_LIMIT" && partialPlan.Count == DynamicDomRegistry.MaxBreakpoints,
            "over the breakpoint bound: partial registration, stated as an evidence limit", partial.State);

        // ------------------------------------------------------------ evaluation
        Arm NewArm(int epoch = 0, bool seal = true)
        {
            var authority = ExecutionAuthority.Create(capability, true);
            var key = authority.ArmKeyForScript;
            authority.AcceptAck($"ACK|{Doc}|{epoch}|TXCE|{capability.Mac($"ack|{authority.ArmId}|{key}|{Doc}|{epoch}|TXCE")}");
            var arm = new Arm { Authority = authority, Stream = new DynamicDomStream(authority), Epoch = epoch };
            arm.A2("SENTINEL|1|1|click");
            arm.A2("ROOT|1|1|click|1|0|6|0|ELEMENT|button|1|1|1");
            arm.A2("BIND|1|1|click|1|1|1|1");
            arm.A2($"EXEC|1|1|1|7|{epoch}|LINKED_EXACT|1|BUBBLING|ACTIVE|1|1|1");
            if (seal) arm.A2("SEAL|1|SEALED|1|1|1|0|0|9|APPLICATION_HANDLER_IDENTITY_UNVERIFIED");
            return arm;
        }
        string OpText(Arm arm, Op? op) => op is null ? "-|0|-|-|0|0|0|0|0|0"
            : $"{op.Kind}|{op.Sequence}|{op.Bind}|{(op.Token is null ? "-" : arm.Mac(op.Token))}|{op.Epoch}|{(op.Nested ? 1 : 0)}|{(op.Overflow ? 1 : 0)}|" +
              $"{(op.Risky ? 1 : 0)}|{(op.Foreign ? 1 : 0)}|{(op.Observed ? 1 : 0)}";
        // The exact TRACET5 stream of one subject (level 0).
        void Stream(Arm arm, HopSpec[] hops, (string Role, bool ParentMatch, string Continuity, Op Operation)? placement, string state = "RUNNING", int bindEpoch = 0,
            bool gap = false, bool cross = false, bool lineageOverflow = false, bool globalOverflow = false, string tag = "button")
        {
            arm.A5($"BEGIN|1|1|1|{state}|-|{bindEpoch}|0|1|{(globalOverflow ? 1 : 0)}");
            arm.A5($"NODE|0|{hops[0].RuntimeId}|{tag}|{hops[0].Parser}|{hops[0].Role}|{(gap ? 1 : 0)}|{(cross ? 1 : 0)}|{(lineageOverflow ? 1 : 0)}|{hops.Length}|0|{(placement is null ? 0 : 1)}");
            for (var i = 0; i < hops.Length; i++)
                arm.A5($"HOP|0|{i}|{hops[i].RuntimeId}|{hops[i].Parser}|{hops[i].Role}|{(hops[i].HasSource ? 1 : 0)}|{(hops[i].Gap ? 1 : 0)}|{(hops[i].Cross ? 1 : 0)}|{OpText(arm, hops[i].Operation)}");
            if (placement is { } p) arm.A5($"PLACE|0|{p.Role}|{(p.ParentMatch ? 1 : 0)}|{p.Continuity}|{OpText(arm, p.Operation)}");
            arm.A5($"END|1|{hops.Length}|{(placement is null ? 0 : 1)}");
        }
        DynamicDomEvidence Evaluate(HopSpec[] hops, (string, bool, string, Op)? placement = null, DynamicDomRegistry? using_ = null, bool barrier = true,
            int epoch = 0, string state = "RUNNING", bool gap = false, bool cross = false, bool lineageOverflow = false, bool globalOverflow = false, string tag = "button",
            TemplateOriginSet? templates = null)
        {
            var arm = NewArm(epoch);
            Stream(arm, hops, placement, state, epoch, gap, cross, lineageOverflow, globalOverflow, tag);
            return arm.Stream.Evaluate(arm.Authority.Evaluate(), null, templates, using_ ?? registry, barrier);
        }
        string Status(DynamicDomEvidence evidence) => evidence.Records.FirstOrDefault()?.Status ?? evidence.State;
        string Detail(DynamicDomEvidence evidence) => evidence.Records.FirstOrDefault()?.Detail ?? evidence.Reason ?? "-";
        HopSpec Made(Op op, string role = "CREATE", bool hasSource = false) => new("42", "UNTRACKED", role, op, hasSource);
        var tCreate = Reg(create).Token;
        var tAppend = Reg(append).Token;
        var placed = ("INSERTED", true, "OK", new Op(9, 2, "BOUND", tAppend));
        void Expect(string name, DynamicDomEvidence evidence, string status, string? detail = null)
        {
            log.Check(Status(evidence) == status && (detail is null || Detail(evidence) == detail), name, Status(evidence) + " / " + Detail(evidence));
        }

        log.Section("[V127 A5] evaluator: exact creation, insertion and every fail-closed reason");
        var confirmed = Evaluate([Made(new Op(1, 1, "BOUND", tCreate))], placed);
        Expect("createElement bound to an exact token, inserted by an exact appendChild", confirmed, DynamicDomStatus.Confirmed);
        log.Check(confirmed.Records[0] is { OriginClaim: "CREATED_BY", PlacementStatus: DynamicDomStatus.Confirmed, PlacementRole: "INSERTED", SourceAuthority: "UNVERIFIED",
                      HtmlDataOrigin: DynamicDomStatus.HtmlDataOriginNotClaimed, AttributeProvenance: DynamicDomStatus.AttributeProvenanceNotClaimed } record &&
                  record.OriginCallsite?.Id == create.Id && record.PlacementCallsite?.Id == append.Id && record.CallsiteSetSha256 == set.SetSha256,
            "record binds both callsites, the set receipt and no data / attribute / source-authority claim");
        Expect("no binding at all", Evaluate([Made(new Op(1, 1, "UNBOUND", null))]), DynamicDomStatus.CallsiteRequired, "NO_INSTRUMENTED_CALLSITE");
        var partialView = new DynamicDomRegistry();
        var partialTokens = partialView.Prepare(Parse(SetBody(many, files)));
        Expect("no binding while breakpoints were over the bound", Evaluate([Made(new Op(1, 1, "UNBOUND", null))], using_: partialView), DynamicDomStatus.EvidenceLimit,
            "A5_BREAKPOINT_LIMIT");
        Expect("a pending token of another kind or receiver", Evaluate([Made(new Op(1, 1, "MISMATCH", null))]), DynamicDomStatus.Ambiguous, "CALLSITE_BINDING_MISMATCH");
        Expect("a token the host never issued (forged)", Evaluate([Made(new Op(1, 1, "BOUND", "00112233445566778899aabbccddeeff"))]), DynamicDomStatus.Receipt, "TOKEN_UNKNOWN");
        Expect("a token whose breakpoint resolved in other bytes", Evaluate([Made(new Op(1, 1, "REPORT", Reg(framework).Token))]), DynamicDomStatus.Receipt,
            "SCRIPT_CONTENT_MISMATCH");
        Expect("a token whose breakpoint never resolved", Evaluate([Made(new Op(1, 1, "BOUND", Reg(dupB).Token))]), DynamicDomStatus.Receipt, "BINDING_KIND_INCONSISTENT");
        var unresolved = new DynamicDomRegistry();
        var unresolvedPlan = unresolved.Prepare(set);
        Expect("an exact token with no resolution yet", Evaluate([Made(new Op(1, 1, "BOUND", unresolvedPlan.Single(item => item.Callsite.Id == create.Id).Token))],
            using_: unresolved), DynamicDomStatus.Receipt, "BREAKPOINT_NOT_RESOLVED");
        Expect("a report-only token names its reason", Evaluate([Made(new Op(1, 1, "REPORT", Reg(dynamic).Token))]), DynamicDomStatus.SourceArgument, "DYNAMIC_TAG_NAME");
        Expect("an exact token reported as report-only", Evaluate([Made(new Op(1, 1, "REPORT", tCreate))]), DynamicDomStatus.Receipt, "BINDING_KIND_INCONSISTENT");
        Expect("operation kind differs from the callsite's", Evaluate([Made(new Op(2, 1, "BOUND", tCreate))]), DynamicDomStatus.Ambiguous, "OPERATION_MISMATCH");
        Expect("page code ran another wrapped operation inside", Evaluate([Made(new Op(1, 1, "BOUND", tCreate, Nested: true))]), DynamicDomStatus.Ambiguous, "NESTED_OPERATION");
        Expect("operation membership not modeled", Evaluate([Made(new Op(1, 1, "BOUND", tCreate, Risky: true))]), DynamicDomStatus.Ambiguous, "MEMBERSHIP_UNMODELED");
        Expect("operation over its member bound", Evaluate([Made(new Op(1, 1, "BOUND", tCreate, Overflow: true))]), DynamicDomStatus.EvidenceLimit, "A5_OPERATION_LIMIT");
        Expect("operation of an earlier document generation", Evaluate([Made(new Op(1, 1, "BOUND", tCreate, Epoch: 0))], epoch: 1), DynamicDomStatus.DocumentGeneration);
        Expect("created in this generation, placed in an earlier one", Evaluate([Made(new Op(1, 2, "BOUND", tCreate, Epoch: 1))],
            ("INSERTED", true, "OK", new Op(9, 1, "BOUND", tAppend, Epoch: 0)), epoch: 1), DynamicDomStatus.DocumentGeneration);
        Expect("an unexplained mutation touched the node", Evaluate([Made(new Op(1, 1, "BOUND", tCreate))], placed, gap: true), DynamicDomStatus.LineageGap, "UNEXPLAINED_MUTATION");
        Expect("the node left the document", Evaluate([Made(new Op(1, 1, "BOUND", tCreate))], placed, cross: true), DynamicDomStatus.CrossDocument);
        Expect("the node's lineage overflowed", Evaluate([Made(new Op(1, 1, "BOUND", tCreate))], placed, lineageOverflow: true), DynamicDomStatus.EvidenceLimit, "A5_NODE_LIMIT");
        Expect("a global A5 bound was reached (sticky)", Evaluate([Made(new Op(1, 1, "BOUND", tCreate))], placed, globalOverflow: true), DynamicDomStatus.EvidenceLimit,
            "A5_GLOBAL_LIMIT");
        Expect("the created tag is not the callsite's literal", Evaluate([Made(new Op(1, 1, "BOUND", tCreate))], placed, tag: "a"), DynamicDomStatus.Ambiguous, "TAG_MISMATCH");
        Expect("CDP barrier failed", Evaluate([Made(new Op(1, 1, "BOUND", tCreate))], barrier: false), DynamicDomStatus.Receipt, "A5_CDP_BARRIER_FAILED");
        Expect("no callsite registry", Evaluate([Made(new Op(1, 1, "BOUND", tCreate))], using_: new DynamicDomRegistry()), DynamicDomStatus.Receipt, "A5_CALLSITES_NOT_REGISTERED");
        Expect("observer unavailable", Evaluate([Made(new Op(1, 1, "BOUND", tCreate))], state: "UNAVAILABLE"), DynamicDomStatus.RuntimeEvidenceUnavailable);
        Expect("parse prefix: no page script ran", Evaluate([new HopSpec("42", "UNTRACKED", "NONE", null)], state: "PREFIX"), DynamicDomStatus.NotApplicable, "A5_PARSE_PREFIX");
        Expect("never observed created", Evaluate([new HopSpec("42", "UNTRACKED", "NONE", null)]), DynamicDomStatus.OriginUnobserved);

        log.Section("[V127 A5] evaluator: A3 boundary, movement, clone chains, import, dynamic HTML");
        Expect("parser node in place is A3's", Evaluate([new HopSpec("42", "PARSER", "NONE", null)]), DynamicDomStatus.NotApplicable, "PARSER_NODE_IN_PLACE");
        Expect("parser repair is never re-decided", Evaluate([new HopSpec("42", "PARSER_REPAIR", "NONE", null)], placed), DynamicDomStatus.NotApplicable,
            TemplateOriginStatus.ParserRepair);
        var move = Evaluate([new HopSpec("42", "PARSER_MOVED", "NONE", null)], ("MOVED", true, "OK", new Op(9, 3, "BOUND", tAppend)));
        Expect("parser node moved by an exact appendChild", move, DynamicDomStatus.Confirmed);
        log.Check(move.Records[0] is { OriginClaim: "PARSER_NODE_IDENTITY", OriginCallsite: null, PlacementRole: "MOVED" }, "movement claims the move, never a creation");
        Expect("parser node moved without an observed operation", Evaluate([new HopSpec("42", "PARSER_MOVED", "NONE", null)]), DynamicDomStatus.LineageGap,
            "PARSER_NODE_MOVED_UNOBSERVED");
        Expect("parser node moved by an unbound operation", Evaluate([new HopSpec("42", "PARSER_MOVED", "NONE", null)], ("MOVED", true, "OK", new Op(9, 3, "UNBOUND", null))),
            DynamicDomStatus.CallsiteRequired);
        Expect("placement established while detached", Evaluate([new HopSpec("42", "PARSER_MOVED", "NONE", null)], ("MOVED", true, "PLACED_DETACHED", new Op(9, 3, "BOUND", tAppend))),
            DynamicDomStatus.LineageGap, "PLACEMENT_PLACED_DETACHED");
        Expect("parent changed since the placement", Evaluate([new HopSpec("42", "PARSER_MOVED", "NONE", null)], ("MOVED", false, "OK", new Op(9, 3, "BOUND", tAppend))),
            DynamicDomStatus.LineageGap, "PARENT_CHANGED");
        Expect("an ancestor moved after the placement", Evaluate([new HopSpec("42", "PARSER_MOVED", "NONE", null)], ("MOVED", true, "ANCESTOR_MOVED_AFTER", new Op(9, 3, "BOUND", tAppend))),
            DynamicDomStatus.LineageGap, "PLACEMENT_ANCESTOR_MOVED_AFTER");
        var createdOp = new Op(1, 1, "BOUND", tCreate);
        var unobservedPlace = Evaluate([Made(createdOp)], ("INSERTED", true, "UNOBSERVED", new Op(9, 2, "BOUND", tAppend)));
        log.Check(Status(unobservedPlace) == DynamicDomStatus.Confirmed && unobservedPlace.Records[0].PlacementStatus == DynamicDomStatus.LineageGap,
            "creation stays exact when its later placement cannot be proven (reported separately)");
        var tClone = Reg(clone).Token;
        Expect("clone of a parser node", Evaluate([new("42", "UNTRACKED", "CLONE_ROOT", new Op(3, 4, "BOUND", tClone), true), new("7", "PARSER", "NONE", null)]),
            DynamicDomStatus.Confirmed);
        Expect("clone of a clone of a created node", Evaluate([new("42", "UNTRACKED", "CLONE_ROOT", new Op(3, 5, "BOUND", tClone), true),
            new("41", "UNTRACKED", "CLONE_ROOT", new Op(3, 4, "BOUND", tClone), true), new("40", "UNTRACKED", "CREATE", createdOp)]), DynamicDomStatus.Confirmed);
        Expect("clone of an unobserved node", Evaluate([new("42", "UNTRACKED", "CLONE_ROOT", new Op(3, 4, "BOUND", tClone), true), new("7", "UNTRACKED", "NONE", null)]),
            DynamicDomStatus.CloneSource, "SOURCE_ORIGIN_UNOBSERVED");
        Expect("clone whose source has an unbound origin", Evaluate([new("42", "UNTRACKED", "CLONE_ROOT", new Op(3, 4, "BOUND", tClone), true),
            new("7", "UNTRACKED", "CREATE", new Op(1, 3, "UNBOUND", null))]), DynamicDomStatus.CloneSource, "SOURCE_" + DynamicDomStatus.CallsiteRequired);
        Expect("clone of a parser-repair node", Evaluate([new("42", "UNTRACKED", "CLONE_ROOT", new Op(3, 4, "BOUND", tClone), true), new("7", "PARSER_REPAIR", "NONE", null)]),
            DynamicDomStatus.CloneSource, "SOURCE_PARSER_REPAIR");
        Expect("clone whose source had a lineage gap", Evaluate([new("42", "UNTRACKED", "CLONE_ROOT", new Op(3, 4, "BOUND", tClone), true), new("7", "PARSER", "NONE", null, Gap: true)]),
            DynamicDomStatus.LineageGap);
        Expect("clone chain cut short", Evaluate([new("42", "UNTRACKED", "CLONE_ROOT", new Op(3, 5, "BOUND", tClone), true),
            new("41", "UNTRACKED", "CLONE_ROOT", new Op(3, 4, "BOUND", tClone), true)]), DynamicDomStatus.CloneSource, "SOURCE_CHAIN_INCOMPLETE");
        Expect("member of a shallow clone", Evaluate([new("42", "UNTRACKED", "CLONE_MEMBER", new Op(3, 4, "BOUND", Reg(shallow).Token), true),
            new("7", "PARSER", "NONE", null)]), DynamicDomStatus.Ambiguous, "SHALLOW_OPERATION_MEMBER");
        Expect("clone root claimed by a create operation", Evaluate([new("42", "UNTRACKED", "CLONE_ROOT", createdOp, true), new("7", "PARSER", "NONE", null)]),
            DynamicDomStatus.Ambiguous, "ROLE_OPERATION_MISMATCH");
        Expect("import from an unobserved document", Evaluate([new("42", "UNTRACKED", "IMPORT_ROOT", new Op(5, 4, "BOUND", Reg(import).Token, Foreign: true), true),
            new("7", "UNTRACKED", "NONE", null)]), DynamicDomStatus.CrossDocument, "IMPORT_FROM_UNOBSERVED_DOCUMENT");
        Expect("import of a parser node of this document", Evaluate([new("42", "UNTRACKED", "IMPORT_ROOT", new Op(5, 4, "BOUND", Reg(import).Token), true),
            new("7", "PARSER", "NONE", null)]), DynamicDomStatus.Confirmed);
        var member = Evaluate([new("42", "UNTRACKED", "HTML_MEMBER", new Op(7, 6, "BOUND", Reg(html).Token))], ("CREATED_IN_PLACE", true, "OK", new Op(7, 6, "BOUND", Reg(html).Token)));
        Expect("member of an exact innerHTML operation", member, DynamicDomStatus.Confirmed);
        log.Check(member.Records[0] is { OriginClaim: "PARSED_BY_DYNAMIC_HTML", HtmlDataOrigin: DynamicDomStatus.HtmlDataOriginNotClaimed, PlacementRole: "CREATED_IN_PLACE" },
            "dynamic HTML: operation membership only; HTML data origin not claimed");
        Expect("innerHTML with nested page activity", Evaluate([new("42", "UNTRACKED", "HTML_MEMBER", new Op(7, 6, "BOUND", Reg(html).Token, Nested: true))]),
            DynamicDomStatus.Ambiguous, "NESTED_OPERATION");

        log.Section("[V127 A5] TRACET5 stream: authentication, grammar, binding, replay and A3 cross-check");
        var forged = NewArm();
        forged.Stream.OnMessage($"TRACET5|{forged.Authority.ArmId}|{new string('0', 64)}|{Doc}|0|1|BEGIN|1|1|1|RUNNING|-|0|0|1|0");
        forged.Stream.OnMessage($"TRACET5|trace-arm-{new string('0', 32)}|{forged.Key}|{Doc}|0|1|BEGIN|1|1|1|RUNNING|-|0|0|1|0");
        Stream(forged, [Made(createdOp)], placed);
        log.Check(forged.Stream.IgnoredMessages == 2 && Status(forged.Stream.Evaluate(forged.Authority.Evaluate(), null, null, registry, true)) == DynamicDomStatus.Confirmed,
            "messages without the arm key or with another arm id are ignored; the genuine stream decides");
        DynamicDomEvidence Forge(Action<Arm> write, int epoch = 0)
        {
            var arm = NewArm(epoch);
            write(arm);
            return arm.Stream.Evaluate(arm.Authority.Evaluate(), null, null, registry, true);
        }
        void Rejected(string name, DynamicDomEvidence evidence, string reason) =>
            log.Check(evidence.State == DynamicDomStatus.EvidenceRejected && evidence.Reason == reason, name, evidence.State + " / " + evidence.Reason);
        Rejected("another document instance", Forge(arm => arm.Stream.OnMessage($"TRACET5|{arm.Authority.ArmId}|{arm.Key}|{new string('f', 32)}|0|1|BEGIN|1|1|1|RUNNING|-|0|0|1|0")),
            "A5_DOCUMENT_MISMATCH");
        Rejected("another epoch", Forge(arm => arm.Stream.OnMessage($"TRACET5|{arm.Authority.ArmId}|{arm.Key}|{Doc}|3|1|BEGIN|1|1|1|RUNNING|-|0|0|1|0")), "A5_EPOCH_MISMATCH");
        Rejected("a sequence gap", Forge(arm => arm.Stream.OnMessage($"TRACET5|{arm.Authority.ArmId}|{arm.Key}|{Doc}|0|2|BEGIN|1|1|1|RUNNING|-|0|0|1|0")), "A5_STREAM_SEQUENCE");
        Rejected("a node before BEGIN", Forge(arm => arm.A5("NODE|0|42|button|UNTRACKED|CREATE|0|0|0|1|0|0")), "A5_MESSAGE_MALFORMED");
        Rejected("an origin operation on a node without an origin role", Forge(arm =>
        {
            arm.A5("BEGIN|1|1|1|RUNNING|-|0|0|1|0");
            arm.A5("NODE|0|42|button|UNTRACKED|NONE|0|0|0|1|0|0");
            arm.A5($"HOP|0|0|42|UNTRACKED|NONE|0|0|0|{OpText(arm, createdOp)}");
        }), "A5_MESSAGE_MALFORMED");
        Rejected("a bound operation without its token HMAC", Forge(arm =>
        {
            arm.A5("BEGIN|1|1|1|RUNNING|-|0|0|1|0");
            arm.A5("NODE|0|42|button|UNTRACKED|CREATE|0|0|0|1|0|0");
            arm.A5("HOP|0|0|42|UNTRACKED|CREATE|0|0|0|1|1|BOUND|-|0|0|0|0|0|1");
        }), "A5_MESSAGE_MALFORMED");
        Rejected("the first hop names another node", Forge(arm =>
        {
            arm.A5("BEGIN|1|1|1|RUNNING|-|0|0|1|0");
            arm.A5("NODE|0|42|button|UNTRACKED|CREATE|0|0|0|1|0|0");
            arm.A5($"HOP|0|0|43|UNTRACKED|CREATE|0|0|0|{OpText(arm, createdOp)}");
        }), "A5_MESSAGE_MALFORMED");
        Rejected("END counts do not match", Forge(arm =>
        {
            arm.A5("BEGIN|1|1|1|RUNNING|-|0|0|1|0");
            arm.A5("NODE|0|42|button|UNTRACKED|CREATE|0|0|0|1|0|0");
            arm.A5($"HOP|0|0|42|UNTRACKED|CREATE|0|0|0|{OpText(arm, createdOp)}");
            arm.A5("END|1|2|0");
        }), "A5_MESSAGE_MALFORMED");
        Rejected("a message after END", Forge(arm => { Stream(arm, [Made(createdOp)], placed); arm.A5("END|1|1|1"); }), "A5_MESSAGE_AFTER_END");
        Rejected("the facts describe another root event", Forge(arm =>
        {
            arm.A5("BEGIN|9|1|1|RUNNING|-|0|0|1|0");
            arm.A5("NODE|0|42|button|UNTRACKED|CREATE|0|0|0|1|0|0");
            arm.A5($"HOP|0|0|42|UNTRACKED|CREATE|0|0|0|{OpText(arm, createdOp)}");
            arm.A5("END|1|1|0");
        }), "A5_BINDING_MISMATCH");
        var incomplete = NewArm();
        incomplete.A5("BEGIN|1|1|1|RUNNING|-|0|0|1|0");
        log.Check(incomplete.Stream.Evaluate(incomplete.Authority.Evaluate(), null, null, registry, true) is { State: DynamicDomStatus.EvidenceRejected, Reason: "A5_STREAM_INCOMPLETE" },
            "a stream without END is refused whole");
        var unsealed = NewArm(seal: false);
        Stream(unsealed, [Made(createdOp)], placed);
        log.Check(unsealed.Stream.Evaluate(unsealed.Authority.Evaluate(), null, null, registry, true).State == DynamicDomStatus.InteractionNotBound,
            "no A2 seal, no A5 decision");
        var first = NewArm();
        var captured = new List<string>();
        first.Stream.OnMessage(first.Message("BEGIN|1|1|1|RUNNING|-|0|0|1|0"));
        var replay = NewArm();
        var replayed = replay.Stream.OnMessage($"TRACET5|{first.Authority.ArmId}|{first.Key}|{Doc}|0|1|BEGIN|1|1|1|RUNNING|-|0|0|1|0");
        log.Check(replayed == false && replay.Stream.IgnoredMessages == 1, "a stream of an earlier arm is ignored by a later arm (replay)");
        var crossArm = NewArm();
        var a3 = new TemplateOriginStream(crossArm.Authority);
        void A3(string text, int sequence) => a3.OnMessage($"TRACET1|{crossArm.Authority.ArmId}|{crossArm.Key}|{Doc}|0|{sequence}|{text}");
        A3("BEGIN|1|1|1|ENDED|A3_SCRIPT_VECTOR|0|0|1", 1);
        A3("NODE|0|button|1|1|0|0|0|0|0|0|99", 2);
        A3("END|1|0", 3);
        Stream(crossArm, [Made(createdOp)], placed);
        log.Check(crossArm.Stream.Evaluate(crossArm.Authority.Evaluate(), a3, null, registry, true) is { State: DynamicDomStatus.EvidenceRejected, Reason: "A5_A3_SUBJECT_MISMATCH" },
            "A5 and A3 must describe the same runtime nodes");
        var otherSnapshot = ParseTemplates(new string('2', 64));
        Expect("callsite set of another snapshot than A3's", Evaluate([Made(createdOp)], placed, templates: otherSnapshot), DynamicDomStatus.Receipt, "A5_SNAPSHOT_MISMATCH");
        log.Check(confirmed.Records[0].Describe() is { } text && !text.Contains(tCreate, StringComparison.Ordinal) && !text.Contains(tAppend, StringComparison.Ordinal),
            "tokens never appear in records or reports (only their HMACs cross the channel)");
    }

    private static TemplateOriginSet ParseTemplates(string snapshot)
    {
        var set = "{\"candidates\":[],\"emissionModelVersion\":\"trace.a3.emission-model/1\",\"emitterTags\":[],\"files\":[],\"guards\":[],\"snapshotSha256\":\"" + snapshot + "\"}";
        using var document = JsonDocument.Parse("{\"schemaVersion\":\"trace.pilot.template-origins/1\",\"set\":" + set + ",\"setSha256\":\"" + Sha(set) + "\",\"state\":\"READY\"}");
        return TemplateOriginSet.Parse(document.RootElement, snapshot);
    }
}
