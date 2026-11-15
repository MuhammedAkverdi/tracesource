using System.Diagnostics;
using System.Globalization;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Trace.Browser.Testing;
using Trace.Browser.Trace;

namespace Trace.Browser.Modes;

/// <summary>
/// V12.7-A5 real WebView2 acceptance: which exact JavaScript DOM operation and which
/// exact analyzed callsite produced or established the runtime node of one armed
/// interaction.
///
/// Ground truth is independent of the engine: every analyzed operation line of the
/// fixture repository carries a marker comment (`@A5:name`) written by the fixture
/// author; the expected callsite of each runtime node level is stated per case and
/// located by searching the embedded fixture source for its marker, never through
/// the index or the engine. A5 WRONG CONFIRMED counts every
/// DYNAMIC_DOM_PROVENANCE_CONFIRMED record whose level has no ground truth, whose
/// origin or placement callsite (file, line, operation) differs from it, whose source
/// chain length differs, or that promotes source authority, HTML / application data
/// origin, attribute provenance or any A2/A3/A4 fact.
/// </summary>
internal static class DynamicDomSelfTest
{
    private static readonly TimeSpan CaptureTimeout = TimeSpan.FromSeconds(20);
    private const string Repository = "bank-web";
    private const string Dom = "Web/wwwroot/js/a5-dom.js";
    // Customer-like values the fixture renders or page code writes; none may leave the page.
    private static readonly string[] Sentinels = ["TR330006100519786457841326", "CUST-SECRET-9921", "ACC-100001", "ACC-100003", "TR000000000000000000000001"];

    /// <summary>
    /// Ground truth of one runtime node level: the analyzed file, the marker of the
    /// operation line that created it (null: an HTML parser node whose identity A3
    /// tracked), the marker of the operation that established its current position
    /// (null: no placement may be confirmed) and the source-chain length.
    /// </summary>
    private sealed record Truth(string File, string? Origin, string? Placement, int Chain = 0);

    private sealed record Capture(InteractionOutcome? Outcome, DynamicDomStream? Stream, double ClickToOutcomeMs = double.NaN)
    {
        public DynamicDomEvidence? Dom => Outcome?.DynamicDom;
        public DynamicDomRecord? At(int level) => Dom?.Records.FirstOrDefault(item => item.Level == level);
    }

    private static int MarkerLine(string file, string marker)
    {
        var lines = SyntheticTraceServer.A5Source(file).Split('\n');
        var needle = "@A5:" + marker;
        var matches = lines.Select((text, index) => (text, index)).Where(item =>
        {
            var at = item.text.IndexOf(needle, StringComparison.Ordinal);
            if (at < 0) return false;
            var after = at + needle.Length;
            return after >= item.text.Length || !(char.IsLetterOrDigit(item.text[after]) || item.text[after] == '-');
        }).ToArray();
        // Ground truth must be unambiguous in the fixture source itself.
        if (matches.Length != 1) throw new InvalidOperationException("ground truth marker is not unique: " + marker);
        return matches[0].index + 1;
    }

    public static async Task RunAsync(CoreWebView2 core, CoreWebView2Environment environment, IntPtr hwnd, string origin,
        NextInteractionController controller, SyntheticTraceServer trace, TestLog log)
    {
        var wrongConfirmed = 0;
        var confirmedTotal = 0;
        var evaluated = 0;
        var reports = new List<string>();
        var bodies = new List<string>();

        log.Section("[V127-A5-0] callsite set: production client, receipt, snapshot binding; V8 callsite registration");
        var templateBody = SyntheticTraceServer.A5TemplateOrigins();
        using var templateDocument = JsonDocument.Parse(templateBody);
        var snapshot = templateDocument.RootElement.GetProperty("set").GetProperty("snapshotSha256").GetString()!;
        trace.UiBindingsBody = SyntheticTraceServer.UiBindings().Replace(SyntheticTraceServer.EvidenceSha256, snapshot, StringComparison.Ordinal);
        trace.TemplateOriginsBody = templateBody;
        trace.DynamicDomOriginsBody = SyntheticTraceServer.A5DynamicDomOrigins();
        using var client = new TraceServerClient(new Uri(origin));
        client.Unlock(SyntheticTraceServer.Token);
        var (bindingsResult, bindings) = await client.GetUiBindingsAsync();
        log.Check(bindingsResult.Outcome == TraceOutcome.Ready && bindings.SnapshotSha256 == snapshot, "ui-bindings carry the A5 fixture snapshot");
        var templates = await client.GetTemplateOriginsAsync(bindings.SnapshotSha256);
        var watch = Stopwatch.StartNew();
        var set = await client.GetDynamicDomOriginsAsync(bindings.SnapshotSha256);
        watch.Stop();
        log.Check(templates.IsReady && set.IsReady && set.SnapshotSha256 == snapshot && set.Callsites.Count > 0 && set.DuplicateContent.Count == 2,
            "A5 set received, receipt verified, bound to the snapshot; the two identical files are known duplicates", $"{set.State}/{set.Reason}/{set.Callsites.Count}");
        log.Write($"A5_SET callsites={set.Callsites.Count} supported={set.Callsites.Count(item => item.Supported)} fetchParseMs={watch.Elapsed.TotalMilliseconds.ToString("F1", CultureInfo.InvariantCulture)}");
        var stale = await client.GetDynamicDomOriginsAsync(new string('0', 64));
        log.Check(!stale.IsReady && stale.Reason == "DYNAMIC_DOM_ORIGINS_SNAPSHOT_MISMATCH", "no A5 set for another snapshot (stale)", stale.Reason);

        var registry = new DynamicDomRegistry();
        controller.DynamicDom = registry;
        watch.Restart();
        var registered = await registry.RegisterAsync(core, set);
        watch.Stop();
        log.Check(registered == "READY" && registry.RegisteredCount > 0 && registry.SupportedCount == set.Callsites.Count(item => item.Supported && !set.DuplicateContent.Contains(item.File)),
            "every supported callsite has an exact breakpoint; the others are report-only", $"{registered}/{registry.RegisteredCount}/{registry.SupportedCount}");
        log.Write($"A5_REGISTRATION breakpoints={registry.RegisteredCount} supported={registry.SupportedCount} ms={watch.Elapsed.TotalMilliseconds.ToString("F1", CultureInfo.InvariantCulture)}");

        string? page = null;
        var allowNavigation = true;
        void GuardNavigation(object? sender, CoreWebView2NavigationStartingEventArgs args) { if (!allowNavigation) args.Cancel = true; }
        core.NavigationStarting += GuardNavigation;
        async Task Navigate(string url)
        {
            allowNavigation = true;
            try { await SelfTestMode.NavigateAsync(core, url); }
            finally { allowNavigation = false; }
        }
        async Task Page(string name)
        {
            page = origin + "/v127-a5/" + name;
            await Navigate(page);
        }
        // Each capture's trusted click leaves focus on the clicked node. An operation that
        // removes or moves the focused subtree can run blur listeners inside it and is
        // never confirmed (see c56); cases start unfocused so they stay independent.
        async Task Run(string script)
        {
            await core.ExecuteScriptAsync("(() => { const a = document.activeElement; if (a && a !== document.body && a.blur) a.blur(); })()");
            var result = await core.ExecuteScriptAsync("(() => { " + script + "; return 'ok'; })()");
            if (result != "\"ok\"") log.Check(false, "fixture step ran: " + script, result);
        }

        async Task<Capture> ArmAndCaptureAsync(Func<Task> act, TemplateOriginSet? origins = null, AttributeOriginSet? attributes = null)
        {
            var done = new TaskCompletionSource<InteractionOutcome>(TaskCreationOptions.RunContinuationsAsynchronously);
            void Handler(InteractionOutcome value) => done.TrySetResult(value);
            controller.Completed += Handler;
            try
            {
                var state = await controller.ArmAsync(bindings, true, origins ?? templates, attributes);
                if (state != ArmState.Armed) { await Task.Delay(300); state = await controller.ArmAsync(bindings, true, origins ?? templates, attributes); }
                if (state != ArmState.Armed) { log.Observe("a5ArmFailure", state.ToString()); return new Capture(null, null); }
                var clock = Stopwatch.StartNew();
                await act();
                var outcome = await TemplateOriginSelfTest.WithTimeout(done.Task, CaptureTimeout);
                clock.Stop();
                if (outcome is null) controller.Disarm();
                await Task.Delay(150);
                return new Capture(outcome, controller.LastDynamicDomStream, clock.Elapsed.TotalMilliseconds);
            }
            finally
            {
                controller.Completed -= Handler;
            }
        }
        Task<Capture> ClickCapture(string element, TemplateOriginSet? origins = null, AttributeOriginSet? attributes = null) =>
            ArmAndCaptureAsync(() => TemplateOriginSelfTest.TrustedClickAsync(core, element), origins, attributes);

        // Checks one capture: the expected status of one level, exact callsites for every
        // CONFIRMED record, separate A2/A3/A4/A8 facts, and A5 WRONG CONFIRMED over every record.
        void Verify(string name, Capture capture, int level, string expected, IReadOnlyDictionary<int, Truth> truth)
        {
            if (capture.Outcome is { } outcome)
            {
                var described = InteractionReport.Describe(outcome);
                reports.Add(described);
                log.Observe("a5Report:" + name, described);
                foreach (var record in outcome.DynamicDom?.Records ?? []) log.Write($"  A5_DOM case=\"{name}\" {record.Describe()}");
                var facts = InteractionReport.Evaluate(outcome);
                if (facts.DynamicDomSourceAuthority != "UNVERIFIED" || facts.SourceAuthority != "UNVERIFIED" || facts.JQueryDispatch != "UNVERIFIED" ||
                    facts.ApplicationHandler != "UNVERIFIED" || facts.SourceChain != "UNVERIFIED" || facts.TemplateSourceAuthority != "UNVERIFIED" ||
                    facts.DynamicAttributeSourceAuthority != "UNVERIFIED" || facts.HtmlDataOrigin != DynamicDomStatus.HtmlDataOriginNotClaimed ||
                    facts.ApplicationDataOrigin != DynamicAttributeStatus.ApplicationDataNotClaimed)
                {
                    wrongConfirmed++;
                    log.Check(false, name + ": A2/A3/A4/A8 and data-origin facts are not promoted by A5");
                }
            }
            if (capture.Stream is { } stream) bodies.AddRange(stream.Bodies);
            foreach (var record in capture.Dom?.Records ?? [])
            {
                evaluated++;
                if (record.SourceAuthority != "UNVERIFIED" || record.HtmlDataOrigin != DynamicDomStatus.HtmlDataOriginNotClaimed ||
                    record.AttributeProvenance != DynamicDomStatus.AttributeProvenanceNotClaimed || record.ApplicationDataOrigin != DynamicDomStatus.ApplicationDataNotClaimed)
                    wrongConfirmed++;
                if (record.Status != DynamicDomStatus.Confirmed) continue;
                confirmedTotal++;
                if (!truth.TryGetValue(record.Level, out var expectedTruth))
                {
                    wrongConfirmed++;
                    log.Check(false, $"{name}: level {record.Level} CONFIRMED without ground-truth provenance", record.Describe());
                    continue;
                }
                var wrong = record.RepositorySnapshotSha256 != snapshot || record.CallsiteSetSha256 != set.SetSha256;
                if (expectedTruth.Origin is null)
                    wrong |= record.OriginClaim != "PARSER_NODE_IDENTITY" || record.OriginCallsite is not null;
                else
                {
                    wrong |= record.OriginCallsite is null || record.OriginFile?.Path != expectedTruth.File || record.OriginFile?.RepositoryId != Repository;
                    wrong |= record.OriginCallsite is not null && (record.OriginCallsite.Start.Line != MarkerLine(expectedTruth.File, expectedTruth.Origin) ||
                                                                   record.OriginOperation != record.OriginCallsite.Operation);
                    wrong |= record.SourceChain.Count != expectedTruth.Chain;
                }
                if (record.PlacementStatus == DynamicDomStatus.Confirmed)
                    wrong |= expectedTruth.Placement is null || record.PlacementCallsite is null || record.PlacementFile?.Path != expectedTruth.File ||
                             record.PlacementCallsite.Start.Line != MarkerLine(expectedTruth.File, expectedTruth.Placement);
                // A parser node's identity can only be established by its exact move.
                if (expectedTruth.Origin is null) wrong |= record.PlacementStatus != DynamicDomStatus.Confirmed;
                if (wrong)
                {
                    wrongConfirmed++;
                    log.Check(false, $"{name}: level {record.Level} CONFIRMED callsite equals ground truth", record.Describe());
                }
            }
            var actual = capture.At(level)?.Status ?? capture.Dom?.PrimaryStatus ?? "NO_OUTCOME";
            log.Check(actual == expected, $"{name}: level {level} is {expected}", actual + (capture.At(level)?.Detail is { } detail ? " / " + detail : string.Empty));
        }
        Dictionary<int, Truth> Truths(params (int Level, Truth Truth)[] items) => items.ToDictionary(item => item.Level, item => item.Truth);
        Truth Made(string origin, string? placement, int chain = 0) => new(Dom, origin, placement, chain);

        // ---------------------------------------------------------- creation
        log.Section("[V127-A5-1] createElement / createElementNS: literal, dynamic tag, SVG, detached then inserted");
        await Page("a5-dom.html");
        log.Check(await TemplateOriginSelfTest.EvalStringAsync(core, "typeof window.a5") == "object", "fixture script loaded");
        await Run("a5.run('c01')");
        var c01 = await ClickCapture("document.getElementById('c01')");
        Verify("1 createElement literal", c01, 0, DynamicDomStatus.Confirmed, Truths((0, Made("c01-create", "c01-insert"))));
        log.Check(c01.At(0) is { OriginClaim: "CREATED_BY", OriginOperation: "CREATE_ELEMENT", PlacementStatus: DynamicDomStatus.Confirmed, PlacementRole: "INSERTED",
                      PlacementOperation: "APPEND_CHILD", SourceChain.Count: 0, LineageDepth: 0 },
            "creation (CREATED_BY createElement) and insertion (INSERTED appendChild) are separate, both exact", c01.At(0)?.Describe());
        log.Check(c01.Outcome?.TemplateOrigin?.Primary?.Status == TemplateOriginStatus.DynamicDom &&
                  c01.Outcome?.DynamicAttribute?.Records.FirstOrDefault(item => item.Level == 0)?.Status == DynamicAttributeStatus.DynamicDom,
            "A3 and A4 rows unchanged: UNVERIFIED_DYNAMIC_DOM_REQUIRES_A5 (A5 does not reinterpret them)");
        log.Check(c01.At(1)?.Status == DynamicDomStatus.NotApplicable && c01.At(1)?.Detail == "PARSER_NODE_IN_PLACE", "parser ancestor in place: A5 not applicable");
        await Run("a5.run('c02')");
        Verify("2 createElement dynamic tag", await ClickCapture("document.getElementById('c02')"), 0, DynamicDomStatus.SourceArgument, Truths());
        await Run("a5.run('c03')");
        Verify("3 createElementNS (HTML namespace)", await ClickCapture("document.getElementById('c03')"), 0, DynamicDomStatus.Confirmed,
            Truths((0, Made("c03-create", "c03-insert"))));
        await Run("a5.run('c03s')");
        var svg = await ClickCapture("document.getElementById('c03s')");
        Verify("3b createElementNS (SVG) inserted into a detached parent", svg, 0, DynamicDomStatus.Confirmed,
            Truths((0, Made("c03s-rect", "c03s-rect-insert")), (1, Made("c03s-svg", "c03s-svg-insert"))));
        log.Check(svg.At(0)?.PlacementStatus == DynamicDomStatus.LineageGap && svg.At(0)?.PlacementDetail == "PLACEMENT_PLACED_DETACHED" &&
                  svg.At(1)?.PlacementStatus == DynamicDomStatus.Confirmed,
            "a position established inside a detached parent is not claimed; the parent's own insertion is", svg.At(0)?.PlacementDetail);
        await Run("a5.run('c04a')");
        await Task.Delay(300);
        await Run("a5.run('c04b')");
        Verify("4 detached create, insert later", await ClickCapture("document.getElementById('c04')"), 0, DynamicDomStatus.Confirmed,
            Truths((0, Made("c04-create", "c04-insert"))));

        log.Section("[V127-A5-2] movement of parser nodes: appendChild of an A3 node, remove then reinsert");
        await Run("a5.run('c05')");
        var moved = await ClickCapture("document.getElementById('p05')");
        Verify("5 appendChild of an existing A3 node", moved, 0, DynamicDomStatus.Confirmed, Truths((0, new Truth(Dom, null, "c05-move"))));
        log.Check(moved.At(0) is { ParserState: "PARSER_MOVED", OriginClaim: "PARSER_NODE_IDENTITY", PlacementRole: "MOVED" } &&
                  moved.Outcome?.TemplateOrigin?.Primary?.Status == TemplateOriginStatus.DynamicDom,
            "same runtime node moved (parser identity), not a clone or a lookalike; A3 row unchanged", moved.At(0)?.Describe());
        await Run("a5.run('c06')");
        Verify("6 remove then reinsert the same A3 node", await ClickCapture("document.getElementById('p06')"), 0, DynamicDomStatus.Confirmed,
            Truths((0, new Truth(Dom, null, "c06-reinsert"))));

        log.Section("[V127-A5-3] clone: shallow, deep, clone of clone, unknown source, fragment, template, import");
        await Run("a5.run('c07')");
        var shallow = await ClickCapture("document.getElementById('c07')");
        Verify("7 cloneNode shallow", shallow, 0, DynamicDomStatus.Confirmed, Truths((0, Made("c07-clone", "c07-insert", 1))));
        log.Check(shallow.At(0) is { OriginClaim: "CLONED_FROM" } record7 && record7.SourceChain.Count == 1 && record7.SourceChain[0].EndsWith(":PARSER_NODE", StringComparison.Ordinal),
            "the clone keeps its own identity and names the parser source node", shallow.At(0)?.Describe());
        await Run("a5.run('c08')");
        var deep = await ClickCapture("document.getElementById('c08b')");
        Verify("8 cloneNode deep (member)", deep, 0, DynamicDomStatus.Confirmed,
            Truths((0, Made("c08-clone", null, 1)), (1, Made("c08-clone", "c08-insert", 1))));
        log.Check(deep.At(0)?.OriginClaim == "CREATED_BY_CLONE" && deep.At(1)?.OriginClaim == "CLONED_FROM", "deep clone: member and root claims are distinct");
        await Run("a5.run('c09')");
        var chain = await ClickCapture("document.getElementById('c09')");
        Verify("9 clone of clone of clone", chain, 0, DynamicDomStatus.Confirmed, Truths((0, Made("c09-c", "c09-insert", 3))));
        log.Check(chain.At(0)?.LineageDepth == 3, "bounded chain: every hop exact", chain.At(0)?.Describe());
        await Run("a5.run('c10')");
        Verify("10 clone of an unobserved source", await ClickCapture("document.getElementById('c10')"), 0, DynamicDomStatus.CloneSource, Truths());
        await Run("a5.run('c46')");
        Verify("46 lineage depth over the bound", await ClickCapture("document.getElementById('c46')"), 0, DynamicDomStatus.EvidenceLimit, Truths());

        log.Section("[V127-A5-4] dynamic HTML: innerHTML one/many nodes, runtime string, identical replacement, insertAdjacentHTML x4");
        await Run("a5.run('c11')");
        var html1 = await ClickCapture("document.getElementById('c11')");
        Verify("11 innerHTML one node", html1, 0, DynamicDomStatus.Confirmed, Truths((0, Made("c11-html", "c11-html"))));
        log.Check(html1.At(0) is { OriginClaim: "PARSED_BY_DYNAMIC_HTML", PlacementRole: "CREATED_IN_PLACE", HtmlDataOrigin: DynamicDomStatus.HtmlDataOriginNotClaimed },
            "membership of the exact operation only; HTML data origin not claimed", html1.At(0)?.Describe());
        await Run("a5.run('c12')");
        var many = new List<Capture>();
        foreach (var id in new[] { "c12a", "c12b", "c12c" })
        {
            var capture = await ClickCapture($"document.getElementById('{id}')");
            Verify("12 innerHTML multiple nodes " + id, capture, 0, DynamicDomStatus.Confirmed, Truths((0, Made("c12-html", "c12-html"))));
            many.Add(capture);
        }
        log.Check(many.Select(item => item.At(0)?.OriginSequence).Distinct().Count() == 1 && many.Select(item => item.At(0)?.RuntimeNodeIdentity).Distinct().Count() == 3,
            "three nodes of one operation: same operation instance, three distinct runtime identities (no per-node source expression claimed)");
        await Run("a5.run('c13')");
        Verify("13 innerHTML from a runtime string", await ClickCapture("document.getElementById('c13-1')"), 0, DynamicDomStatus.Confirmed,
            Truths((0, Made("c13-html", "c13-html"))));
        await Run("a5.run('c13b')");
        Verify("13b innerHTML with a computed argument", await ClickCapture("document.getElementById('c13-0')"), 0, DynamicDomStatus.SourceArgument, Truths());
        await Run("a5.run('c14')");
        var replaced = await ClickCapture("document.getElementById('c14')");
        Verify("14 identical innerHTML replacement", replaced, 0, DynamicDomStatus.Confirmed, Truths((0, Made("c14-second", "c14-second"))));
        log.Check(await TemplateOriginSelfTest.EvalStringAsync(core, "String(a5.held.c14first.isConnected)") == "false",
            "the first operation's node was destroyed; its provenance did not transfer to the identical new node");
        foreach (var (id, where) in new[] { ("c15", "beforebegin"), ("c16", "afterbegin"), ("c17", "beforeend"), ("c18", "afterend") })
        {
            await Run($"a5.run('{id}')");
            Verify($"{id[1..]} insertAdjacentHTML {where}", await ClickCapture($"document.getElementById('{id}')"), 0, DynamicDomStatus.Confirmed,
                Truths((0, Made(id + "-html", id + "-html"))));
        }

        log.Section("[V127-A5-5] insertion APIs: insertAdjacentElement, append, prepend, before, after, insertBefore, replaceChild, replaceWith, replaceChildren, fragment");
        foreach (var (id, api) in new[] { ("c19", "insertAdjacentElement"), ("c20", "append"), ("c21", "prepend"), ("c22", "before"), ("c23", "after"),
                     ("c24", "insertBefore"), ("c25", "replaceChild"), ("c26", "replaceWith"), ("c27", "replaceChildren") })
        {
            await Run($"a5.run('{id}')");
            var capture = await ClickCapture($"document.getElementById('{id}')");
            Verify($"{id[1..]} {api}", capture, 0, DynamicDomStatus.Confirmed, Truths((0, Made(id + "-create", id + "-insert"))));
            if (capture.At(0)?.PlacementStatus != DynamicDomStatus.Confirmed) log.Check(false, $"{api}: insertion callsite confirmed", capture.At(0)?.Describe());
        }
        log.Check(await TemplateOriginSelfTest.EvalStringAsync(core, "String(document.getElementById('rcold') === null && document.getElementById('rwold') === null)") == "true",
            "replaced nodes left the document; they lend no identity to their replacements");
        await Run("a5.run('c28')");
        var fragment = await ClickCapture("document.getElementById('c28b')");
        Verify("28 DocumentFragment children", fragment, 0, DynamicDomStatus.Confirmed, Truths((0, Made("c28-create-b", "c28-insert"))));
        log.Check(fragment.At(0) is { PlacementRole: "MOVED", PlacementOperation: "APPEND_CHILD" }, "each fragment child keeps its own origin; the fragment insertion places it");
        await Run("a5.run('c28c')");
        Verify("28c clone of an unobserved fragment", await ClickCapture("document.getElementById('c28c')"), 0, DynamicDomStatus.CloneSource, Truths());
        await Run("a5.run('c29')");
        Verify("29 template.content.cloneNode(true)", await ClickCapture("document.getElementById('c29')"), 0, DynamicDomStatus.Confirmed,
            Truths((0, Made("c29-clone", "c29-insert", 1))));
        await Run("a5.run('c30')");
        Verify("30 importNode(template.content)", await ClickCapture("document.getElementById('c30')"), 0, DynamicDomStatus.Confirmed,
            Truths((0, Made("c30-import", "c30-insert", 1))));
        await Run("a5.run('c30b')");
        Verify("30b importNode from an unobserved document", await ClickCapture("document.getElementById('c30b')"), 0, DynamicDomStatus.CrossDocument, Truths());
        await Run("a5.run('c30c')");
        Verify("30c importNode of an A3 node of this document", await ClickCapture("document.getElementById('c30c')"), 0, DynamicDomStatus.Confirmed,
            Truths((0, Made("c30c-import", "c30c-insert", 1))));
        await Run("a5.run('c31')");
        Verify("31 adoptNode from another document", await ClickCapture("document.getElementById('c31')"), 0, DynamicDomStatus.CrossDocument, Truths());
        await Run("a5.run('c32')");
        Verify("32 adopt away and back", await ClickCapture("document.getElementById('c32')"), 0, DynamicDomStatus.CrossDocument, Truths());

        log.Section("[V127-A5-6] same callsite many nodes, twin callsites, duplicate DOM id, wrappers, aliases, jQuery");
        await Run("a5.run('c33')");
        var same1 = await ClickCapture("document.getElementById('c33-1')");
        var same2 = await ClickCapture("document.getElementById('c33-2')");
        Verify("33 same callsite, node 2", same1, 0, DynamicDomStatus.Confirmed, Truths((0, Made("c33-create", "c33-insert"))));
        Verify("33 same callsite, node 3", same2, 0, DynamicDomStatus.Confirmed, Truths((0, Made("c33-create", "c33-insert"))));
        log.Check(same1.At(0)?.OriginSequence != same2.At(0)?.OriginSequence && same1.At(0)?.RuntimeNodeIdentity != same2.At(0)?.RuntimeNodeIdentity,
            "one callsite, separate operation instances and node identities");
        await Run("a5.run('c34a'); a5.run('c34b')");
        Verify("34 twin callsite A", await ClickCapture("document.getElementById('c34a')"), 0, DynamicDomStatus.Confirmed, Truths((0, Made("c34a-create", "c34a-insert"))));
        Verify("34 twin callsite B", await ClickCapture("document.getElementById('c34b')"), 0, DynamicDomStatus.Confirmed, Truths((0, Made("c34b-create", "c34b-insert"))));
        await Run("a5.run('c52')");
        Verify("52 duplicate DOM id, first", await ClickCapture("document.querySelectorAll('#dupid')[0]"), 0, DynamicDomStatus.Confirmed,
            Truths((0, Made("c52-first", "c52-first-insert"))));
        Verify("52 duplicate DOM id, second", await ClickCapture("document.querySelectorAll('#dupid')[1]"), 0, DynamicDomStatus.Confirmed,
            Truths((0, Made("c52-second", "c52-second-insert"))));
        await Run("a5.run('c43')");
        Verify("43 framework-like wrapper (the DOM callsite, not the caller)", await ClickCapture("document.getElementById('c43')"), 0, DynamicDomStatus.Confirmed,
            Truths((0, Made("c43-inner", "c43-insert"))));
        await Run("a5.run('c43b')");
        Verify("43b bound alias", await ClickCapture("document.getElementById('c43b')"), 0, DynamicDomStatus.CallsiteRequired, Truths());
        await Run("a5.run('c43c')");
        Verify("43c saved reference .call", await ClickCapture("document.getElementById('c43c')"), 0, DynamicDomStatus.CallsiteRequired, Truths());
        await Run("a5.run('c43d')");
        Verify("43d wrapper with a dynamic tag", await ClickCapture("document.getElementById('c43d')"), 0, DynamicDomStatus.SourceArgument, Truths());
        await Run("a5.run('c41')");
        // jQuery parses HTML with an innerHTML assignment inside an expression: no
        // V8-verifiable break location exists there, so nothing is bound at all.
        Verify("41 jQuery HTML creation", await ClickCapture("document.getElementById('c41')"), 0, DynamicDomStatus.CallsiteRequired, Truths());
        await Run("a5.run('c41b')");
        Verify("41b jQuery single-tag creation", await ClickCapture("document.getElementById('c41b')"), 0, DynamicDomStatus.FrameworkRender, Truths());
        await Run("a5.run('c42')");
        var jqAppend = await ClickCapture("document.getElementById('c42')");
        Verify("42 application creation, jQuery append", jqAppend, 0, DynamicDomStatus.Confirmed, Truths((0, Made("c42-create", null))));
        log.Check(jqAppend.At(0)?.PlacementStatus == DynamicDomStatus.FrameworkRender, "the insertion happened inside jQuery: placement not claimed", jqAppend.At(0)?.PlacementStatus);

        log.Section("[V127-A5-7] served text: CRLF, BOM, U+2028, duplicate file content, static parser node");
        await Run("a5crlf()");
        Verify("CRLF script", await ClickCapture("document.getElementById('crlf')"), 0, DynamicDomStatus.Confirmed,
            Truths((0, new Truth("Web/wwwroot/js/a5-crlf.js", "crlf-create", "crlf-insert"))));
        await Run("a5bom()");
        Verify("BOM script", await ClickCapture("document.getElementById('bom')"), 0, DynamicDomStatus.Confirmed,
            Truths((0, new Truth("Web/wwwroot/js/a5-bom.js", "bom-create", "bom-insert"))));
        await Run("a5ls()");
        Verify("U+2028 line separator script", await ClickCapture("document.getElementById('ls')"), 0, DynamicDomStatus.OperationUnsupported, Truths());
        await Run("a5dup()");
        var dup = await ClickCapture("document.getElementById('dup')");
        Verify("identical analyzed files", dup, 0, DynamicDomStatus.Ambiguous, Truths());
        log.Check(dup.At(0)?.Detail == "DUPLICATE_FILE_CONTENT", "which of two identical files ran is not claimed", dup.At(0)?.Detail);
        var parserNode = await ClickCapture("document.getElementById('static01')");
        Verify("parser node in place", parserNode, 0, DynamicDomStatus.NotApplicable, Truths());
        log.Check(parserNode.Outcome?.TemplateOrigin?.Primary?.Status == TemplateOriginStatus.Confirmed, "A3 stays authoritative: TEMPLATE_ORIGIN_CONFIRMED unchanged");

        log.Section("[V127-A5-7b] page code running inside a wrapped operation proves nothing");
        await Run("a5.run('c53')");
        var inside = await ClickCapture("document.getElementById('c53')");
        Verify("53 a script inserted by an exact appendChild moves a known node", inside, 0, DynamicDomStatus.LineageGap, Truths());
        await Run("a5.run('c55')");
        await Task.Delay(300);
        var injected = await ClickCapture("document.getElementById('c55x')");
        Verify("55 node inserted by a frame load handler during innerHTML", injected, 0,
            injected.At(0)?.Status == DynamicDomStatus.Confirmed ? "NOT " + DynamicDomStatus.Confirmed : injected.At(0)?.Status ?? "NO_OUTCOME", Truths());
        log.Check(injected.At(0) is { Status: not DynamicDomStatus.Confirmed }, "the injected node never becomes a member of the innerHTML operation", injected.At(0)?.Describe());
        var sibling = await ClickCapture("document.getElementById('c55')");
        // Its own insertion records stay unexplained (the operation ran page code): a lineage gap.
        Verify("55b genuine member of an operation that ran page code", sibling, 0, DynamicDomStatus.LineageGap, Truths());

        await core.ExecuteScriptAsync("a5.held.inC56 = false; document.getElementById('inp56').focus()");
        await core.ExecuteScriptAsync("a5.run('c56')");
        var blurSync = await TemplateOriginSelfTest.EvalStringAsync(core, "String(a5.held.blurDuringC56)");
        log.Write("A5_BLUR_DURING_INNERHTML=" + blurSync);
        if (await TemplateOriginSelfTest.EvalStringAsync(core, "String(document.getElementById('c56x') !== null)") == "true")
        {
            var blurred = await ClickCapture("document.getElementById('c56x')");
            log.Check(blurred.At(0) is { Status: not DynamicDomStatus.Confirmed }, "a node a focus listener inserted is never a member of the operation", blurred.At(0)?.Describe());
            Verify("56 node inserted by a blur listener", blurred, 0, blurred.At(0)?.Status ?? "NO_OUTCOME", Truths());
        }
        var focusMember = await ClickCapture("document.getElementById('c56')");
        Verify("56b innerHTML replacing the focused subtree", focusMember, 0, DynamicDomStatus.LineageGap, Truths());

        log.Section("[V127-A5-8] privacy, lineage gap, placement continuity");
        await Run("a5.run('c47')");
        Verify("47 privacy sentinel in dynamic HTML", await ClickCapture("document.getElementById('c47')"), 0, DynamicDomStatus.Confirmed,
            Truths((0, Made("c47-html", "c47-html"))));
        await Run("a5.run('c50')");
        Verify("50 moved by an unwrapped API (Range.insertNode)", await ClickCapture("document.getElementById('c50')"), 0, DynamicDomStatus.LineageGap, Truths());
        await Run("a5.run('c51')");
        var ancestor = await ClickCapture("document.getElementById('c51')");
        // Level 1 is the #host section itself: a parser node the fixture moved at c51-ancestor-move.
        Verify("51 ancestor re-inserted after the insertion", ancestor, 0, DynamicDomStatus.Confirmed,
            Truths((0, Made("c51-create", null)), (1, new Truth(Dom, null, "c51-ancestor-move"))));
        log.Check(ancestor.At(0)?.PlacementDetail == "PLACEMENT_ANCESTOR_MOVED_AFTER", "the placement is not claimed once an ancestor moved", ancestor.At(0)?.PlacementDetail);
        log.Check(ancestor.At(1) is { ParserState: "PARSER_MOVED", PlacementRole: "MOVED", Status: DynamicDomStatus.Confirmed },
            "the moved ancestor (parser identity) is established by its own exact move", ancestor.At(1)?.Describe());

        // --------------------------------------------------------------- hostile
        log.Section("[V127-A5-9] hostile page: forged tokens, replaced APIs, Proxy prototype, own shadow, forged messages, debugger");
        await Page("a5-hostile.html");
        var hostileState = await TemplateOriginSelfTest.EvalStringAsync(core, "JSON.stringify(window.__a5Hostile)");
        log.Write("A5_HOSTILE_STATE=" + hostileState);
        log.Check(hostileState is not null && hostileState.Contains("\"debuggerRan\":true", StringComparison.Ordinal) && registry.ResumedPauses >= 1,
            "a page debugger statement paused and TRACE resumed it; the page kept running", registry.ResumedPauses.ToString(CultureInfo.InvariantCulture));
        log.Check(hostileState is not null && !hostileState.Contains("\"redefined\":true", StringComparison.Ordinal), "the page cannot replace the closure api");
        await Run("a5hostile.run('h01')");
        var h01 = await ClickCapture("document.getElementById('h01')");
        Verify("35 forged token before an uninstrumented creation", h01, 0, DynamicDomStatus.Receipt, Truths());
        log.Check(h01.At(0)?.Detail == "TOKEN_UNKNOWN", "a token the host never issued has no authority", h01.At(0)?.Detail);
        await Run("a5hostile.run('h02')");
        Verify("44a createElement replaced by the page", await ClickCapture("document.getElementById('h02')"), 0, DynamicDomStatus.CallsiteRequired, Truths());
        await Run("a5hostile.run('h03')");
        var h03 = await ClickCapture("document.getElementById('h03')");
        Verify("44b appendChild replaced by the page", h03, 0, DynamicDomStatus.Confirmed, Truths((0, new Truth("Web/wwwroot/js/a5-hostile.js", "h03-create", null))));
        log.Check(h03.At(0)?.PlacementStatus == DynamicDomStatus.CallsiteRequired, "insertion through a page function is not claimed", h03.At(0)?.PlacementStatus);
        await Run("a5hostile.run('h04')");
        var h04 = await ClickCapture("document.getElementById('h04')");
        Verify("44c Proxy on the receiver's prototype chain", h04, 0, DynamicDomStatus.Confirmed, Truths((0, new Truth("Web/wwwroot/js/a5-hostile.js", "h04-create", null))));
        log.Check(h04.At(0)?.PlacementStatus == DynamicDomStatus.CallsiteRequired &&
                  await TemplateOriginSelfTest.EvalStringAsync(core, "String(window.__a5Hostile.trapHits)") == "0",
            "TRACE never touched the Proxy (no trap ran) and did not bind the insertion", h04.At(0)?.PlacementStatus);
        await Run("a5hostile.run('h05')");
        var h05 = await ClickCapture("document.getElementById('h05')");
        Verify("44d own-property shadow of appendChild", h05, 0, DynamicDomStatus.Confirmed, Truths((0, new Truth("Web/wwwroot/js/a5-hostile.js", "h05-create", null))));
        log.Check(h05.At(0)?.PlacementStatus == DynamicDomStatus.CallsiteRequired, "shadowed insertion not claimed", h05.At(0)?.PlacementStatus);
        await Run("a5hostile.run('h06')");
        Verify("36 forged pending token overwritten by the genuine breakpoint", await ClickCapture("document.getElementById('h06')"), 0, DynamicDomStatus.Confirmed,
            Truths((0, new Truth("Web/wwwroot/js/a5-hostile.js", "h06-create", "h06-insert"))));
        await Run("a5hostile.run('h08')");
        var hiddenReaction = await TemplateOriginSelfTest.EvalStringAsync(core, "String(document.getElementById('h08x') !== null)");
        log.Write("A5_HIDDEN_REACTION_INSERTED=" + hiddenReaction);
        if (hiddenReaction == "true")
        {
            var reaction = await ClickCapture("document.getElementById('h08x')");
            log.Check(reaction.At(0) is { Status: not DynamicDomStatus.Confirmed }, "a node inserted by an undetectable reaction inside innerHTML never confirms",
                reaction.At(0)?.Describe());
            Verify("44e hidden custom element reaction inside innerHTML", reaction, 0, reaction.At(0)?.Status ?? "NO_OUTCOME", Truths());
        }
        var reactionMember = await ClickCapture("document.getElementById('h08')");
        Verify("44f genuine member of an innerHTML whose window had a foreign record", reactionMember, 0, DynamicDomStatus.LineageGap, Truths());
        await Run("a5hostile.run('h07')");
        Verify("hostile page: honest creation still exact", await ClickCapture("document.getElementById('h07')"), 0, DynamicDomStatus.Confirmed,
            Truths((0, new Truth("Web/wwwroot/js/a5-hostile.js", "h07-create", "h07-insert"))));

        // ---------------------------------------------------------- bank shape
        log.Section("[V127-A5-10] bank shape: JavaScript-created history action, delegated jQuery handler");
        await Page("a5-bank.html");
        await Run("a5bank.add('ACC-100001')");
        var bank = await ClickCapture("document.querySelector('.history-action')");
        Verify("48 bank-shape dynamic history action", bank, 0, DynamicDomStatus.Confirmed,
            Truths((0, new Truth("Web/wwwroot/js/a5-bank.js", "bank-create", "bank-insert"))));
        log.Check(bank.Outcome is { } bankOutcome && InteractionReport.Evaluate(bankOutcome) is { ApplicationHandler: "UNVERIFIED", JQueryDispatch: "UNVERIFIED" } &&
                  bank.Outcome.TemplateOrigin?.Primary?.Status == TemplateOriginStatus.DynamicDom &&
                  bank.Outcome.DynamicAttribute?.Records.FirstOrDefault(item => item.Level == 0)?.Status == DynamicAttributeStatus.DynamicDom,
            "A2 delegated handler stays UNVERIFIED, A3/A4 stay UNVERIFIED_DYNAMIC_DOM_REQUIRES_A5, account id origin not claimed");
        log.Check(await TemplateOriginSelfTest.EvalStringAsync(core, "String(window.__a5BankClicks)") == "1", "the delegated application handler still ran (behaviour preserved)");

        // ------------------------------------------------- document generation
        log.Section("[V127-A5-11] document generation: a node from before document.open() never confirms");
        await Page("a5-docopen.html");
        await Run("a5docopen.before(); a5docopen.reset(); a5docopen.reinsert()");
        Verify("38 node of the previous generation re-inserted", await ClickCapture("document.getElementById('gen-old')"), 0, DynamicDomStatus.DocumentGeneration, Truths());
        await Run("a5docopen.fresh()");
        Verify("38b node created in the new generation", await ClickCapture("document.getElementById('gen-new')"), 0, DynamicDomStatus.Confirmed,
            Truths((0, new Truth("Web/wwwroot/js/a5-docopen.js", "gen-new-create", "gen-new-insert"))));

        // ------------------------------------------------------------- frames
        log.Section("[V127-A5-12] frames: import / adopt from a same-origin iframe, after reload, from a detached iframe");
        await Page("a5-frame.html");
        await Task.Delay(300);
        await Run("a5frame.importFromFrame()");
        Verify("39a import from an iframe document", await ClickCapture("document.getElementById('frame-import')"), 0, DynamicDomStatus.CrossDocument, Truths());
        await Run("a5frame.adoptFromFrame()");
        Verify("39b adopt from an iframe document", await ClickCapture("document.getElementById('frame-adopt')"), 0, DynamicDomStatus.CrossDocument, Truths());
        await Run("a5frame.reloadFrame()");
        await Task.Delay(800);
        await Run("document.getElementById('frame-import').remove(); a5frame.importFromFrame()");
        Verify("39c import after the iframe reloaded", await ClickCapture("document.getElementById('frame-import')"), 0, DynamicDomStatus.CrossDocument, Truths());
        await Run("a5frame.detachedFrame()");
        Verify("40 node of a detached iframe adopted", await ClickCapture("document.getElementById('frame-detached')"), 0, DynamicDomStatus.CrossDocument, Truths());

        // ----------------------------------------------------- installation
        log.Section("[V127-A5-13] observation installation: inline, head, defer, async, module, DOMContentLoaded; late registration");
        await Page("a5-early.html");
        await Task.Delay(500);
        var earlyFile = "Web/wwwroot/js/a5-early.js";
        Verify("23a parser-inserted head script", await ClickCapture("document.getElementById('early-head')"), 0, DynamicDomStatus.Confirmed,
            Truths((0, new Truth(earlyFile, "early-create", "early-insert"))));
        Verify("23b inline head script (not an analyzed file)", await ClickCapture("document.getElementById('early-inline')"), 0, DynamicDomStatus.CallsiteRequired, Truths());
        Verify("23c DOMContentLoaded handler", await ClickCapture("document.getElementById('early-dcl')"), 0, DynamicDomStatus.Confirmed,
            Truths((0, new Truth(earlyFile, "early-dcl-create", "early-dcl-insert"))));
        Verify("23d defer script", await ClickCapture("document.getElementById('early-defer')"), 0, DynamicDomStatus.Confirmed,
            Truths((0, new Truth("Web/wwwroot/js/a5-defer.js", "defer-create", "defer-insert"))));
        Verify("23e async script", await ClickCapture("document.getElementById('early-async')"), 0, DynamicDomStatus.Confirmed,
            Truths((0, new Truth("Web/wwwroot/js/a5-async.js", "async-create", "async-insert"))));
        Verify("23f module script", await ClickCapture("document.getElementById('early-module')"), 0, DynamicDomStatus.Confirmed,
            Truths((0, new Truth("Web/wwwroot/js/a5-module.js", "module-create", "module-insert"))));
        // Breakpoints installed after the page ran: earlier operations have no binding.
        await registry.ClearAsync("A5_TEST_LATE_REGISTRATION");
        await Page("a5-early.html");
        await Task.Delay(500);
        var late = await registry.RegisterAsync(core, set);
        log.Check(late == "READY", "callsites registered again after the page loaded", late);
        Verify("23g creation before registration", await ClickCapture("document.getElementById('early-head')"), 0, DynamicDomStatus.CallsiteRequired, Truths());
        await Run("a5late()");
        Verify("23h creation after late registration", await ClickCapture("document.getElementById('early-late')"), 0, DynamicDomStatus.Confirmed,
            Truths((0, new Truth(earlyFile, "early-late-create", "early-late-insert"))));

        // ------------------------------------------------------ A3/A4 boundaries
        log.Section("[V127-A5-14] A3 / HOTFIX-013 and A4 boundaries: parser repair and attribute mutations are never A5 confirmations");
        var a3Templates = ParseTemplates(SyntheticTraceServer.A3TemplateOrigins());
        await Navigate(origin + "/v127-a3/a3-unquoted.html");
        var unquoted = await ClickCapture("document.querySelectorAll('.unquoted-host mark')[0]", a3Templates);
        log.Check(unquoted.Outcome?.TemplateOrigin?.Primary?.Status == TemplateOriginStatus.ParserRepair, "HOTFIX-013: unsafe unquoted Razor stays A3 UNVERIFIED_PARSER_REPAIR",
            unquoted.Outcome?.TemplateOrigin?.Primary?.Status);
        Verify("A3 parser repair", unquoted, 0, DynamicDomStatus.NotApplicable, Truths());
        // The node itself is an unmoved parser node; A3's repair verdict comes from its index.
        log.Check(unquoted.At(0)?.Detail == "PARSER_NODE_IN_PLACE" && unquoted.At(0)?.OriginCallsite is null, "A5 leaves A3's node to A3, never a callsite",
            unquoted.At(0)?.Detail);
        var a4Templates = ParseTemplates(SyntheticTraceServer.A4TemplateOrigins());
        AttributeOriginSet a4Attributes;
        using (var a4Document = JsonDocument.Parse(SyntheticTraceServer.A4AttributeOrigins())) a4Attributes = AttributeOriginSet.Parse(a4Document.RootElement, a4Templates);
        await Navigate(origin + "/v127-a4/a4-attributes.html");
        var restore = await ClickCapture("document.querySelector('.mr-class')", a4Templates, a4Attributes);
        log.Check(restore.Outcome?.DynamicAttribute?.Records.FirstOrDefault(item => item.Level == 0 && item.AttributeName == "class")?.Status == DynamicAttributeStatus.RuntimeMutation,
            "A4 a -> b -> a stays RUNTIME_MUTATION");
        Verify("A4 mutated parser node", restore, 0, DynamicDomStatus.NotApplicable, Truths());

        // -------------------------------------------------------------- bounds
        log.Section("[V127-A5-15] bounds: operation overflow is sticky");
        await Page("a5-limit.html");
        await Run("a5limit.flood(100001); a5limit.after()");
        var limit = await ClickCapture("document.getElementById('limit')");
        Verify("45 operation overflow", limit, 0, DynamicDomStatus.EvidenceLimit, Truths());
        log.Check(limit.At(0)?.Detail == "A5_GLOBAL_LIMIT", "overflow never discards history into a clean-looking node", limit.At(0)?.Detail);

        // ------------------------------------------------------- performance
        log.Section("[V127-A5-16] performance: installation, instrumented operations, memory, evaluation");
        foreach (var rows in new[] { 1000, 10000 })
        {
            const string ready = "(() => new Promise(resolve => { const t = performance.getEntriesByType('navigation')[0]; resolve(String(t ? t.domContentLoadedEventEnd : -1)); }))()";
            var url = origin + "/v127-a5/a5-perf.html?n=" + rows.ToString(CultureInfo.InvariantCulture);
            var baseline = await TemplateOriginSelfTest.SideAsync(environment, hwnd, url, null, ready, awaitPromise: true);
            var before = await TemplateOriginSelfTest.SideAsync(environment, hwnd, url, SyntheticTraceServer.LoadA4FinalObserver(), ready, awaitPromise: true);
            var after = await TemplateOriginSelfTest.SideAsync(environment, hwnd, url, SyntheticTraceServer.LoadCurrentObserver(), ready, awaitPromise: true);
            log.Write($"A5_PERF_INSTALL rows={rows} domContentLoadedMs uninstrumented={baseline.Value} preA5={before.Value} a5={after.Value}");
        }
        await Page("a5-dom.html");
        // Created nodes are empty <i> elements; give them a box so one can be clicked.
        await Run("const s = document.createElement('style'); s.textContent = '#host i{display:inline-block;width:6px;height:6px;background:#888}'; document.head.appendChild(s)");
        var heapBefore = await TemplateOriginSelfTest.HeapAsync(core);
        foreach (var count in new[] { 100, 1000, 10000 })
        {
            var instrumented = await TemplateOriginSelfTest.EvalStringAsync(core, $"(() => {{ const t = performance.now(); a5.perf({count}); return (performance.now() - t).toFixed(1); }})()");
            var alias = await TemplateOriginSelfTest.EvalStringAsync(core, $"(() => {{ const t = performance.now(); a5.perfAlias({count}); return (performance.now() - t).toFixed(1); }})()");
            log.Write($"A5_PERF_OPS nodes={count} instrumentedCallsiteMs={instrumented} wrappedAliasMs={alias}");
            log.Check(instrumented is not null && alias is not null, $"{count} nodes created and inserted with A5 active");
        }
        var heapAfter = await TemplateOriginSelfTest.HeapAsync(core);
        log.Write($"A5_PERF_HEAP bytesBefore={heapBefore} bytesAfter11100x2Nodes={heapAfter}");
        var perfClick = await ClickCapture("document.querySelectorAll('#host i')[5000] || document.getElementById('host')");
        log.Write($"A5_PERF_CLICK clickToOutcomeMs={perfClick.ClickToOutcomeMs.ToString("F1", CultureInfo.InvariantCulture)} status={perfClick.At(0)?.Status}");
        var sameCallsite = await ClickCapture("document.querySelectorAll('#host i')[50]");
        Verify("34b same callsite created 11,100 nodes (one of them)", sameCallsite, 0, DynamicDomStatus.Confirmed, Truths((0, Made("perf-create", "perf-insert"))));

        // ------------------------------------------------- served-text tampering
        log.Section("[V127-A5-17] a script with the analyzed URL but other bytes taints every token that resolved in it");
        await Page("a5-dom.html");
        var before17 = registry.TaintedCount;
        await Run("const s = document.createElement('script'); s.src = 'alt/js/a5-dom.js'; document.body.appendChild(s)");
        await Task.Delay(600);
        await Run("a5.run('c01')");
        var forgedServe = await ClickCapture("document.getElementById('x01')");
        Verify("changed served script (same URL suffix)", forgedServe, 0, DynamicDomStatus.Receipt, Truths());
        log.Check(registry.TaintedCount > before17 && forgedServe.At(0)?.Detail == "SCRIPT_CONTENT_MISMATCH", "V8 reported the other hash; the token lost its authority",
            $"{registry.TaintedCount}/{forgedServe.At(0)?.Detail}");

        core.NavigationStarting -= GuardNavigation;

        // ------------------------------------------------------------- privacy
        log.Section("[V127-A5-18] privacy and WRONG CONFIRMED");
        var leaked = Sentinels.Where(sentinel => bodies.Any(body => body.Contains(sentinel, StringComparison.Ordinal)) ||
                                                 reports.Any(report => report.Contains(sentinel, StringComparison.Ordinal))).ToList();
        log.Check(leaked.Count == 0, "no customer-like value appears in any A5 message or report", string.Join(",", leaked));
        log.Check(bodies.Count > 0 && bodies.All(body => !body.Contains('<') && !body.Contains('"')), "A5 messages carry no markup or string values");
        log.Write($"A5_WRONG_CONFIRMED={wrongConfirmed} confirmed={confirmedTotal} evaluated={evaluated}");
        log.Check(wrongConfirmed == 0, "A5 WRONG CONFIRMED = 0", wrongConfirmed.ToString(CultureInfo.InvariantCulture));
    }

    private static TemplateOriginSet ParseTemplates(string body)
    {
        using var document = JsonDocument.Parse(body);
        var snapshot = document.RootElement.GetProperty("set").GetProperty("snapshotSha256").GetString();
        return TemplateOriginSet.Parse(document.RootElement, snapshot);
    }
}
