using System.Diagnostics;
using System.Globalization;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Trace.Browser.Testing;
using Trace.Browser.Trace;

namespace Trace.Browser.Modes;

/// <summary>
/// V12.7-A3 real WebView2 acceptance: which source template span produced the
/// runtime node of one armed interaction.
///
/// Ground truth is independent of the engine: it is the fixture author's statement
/// of which source start tag produced each runtime node, located by searching the
/// embedded fixture repository text (never through the index). JS-created nodes,
/// invented nodes and nodes of a later document generation have NO source span.
/// A3 WRONG CONFIRMED counts every TEMPLATE_ORIGIN_CONFIRMED record whose span is
/// not exactly the ground truth of that runtime node, at every reported level.
/// </summary>
internal static class TemplateOriginSelfTest
{
    private static readonly TimeSpan CaptureTimeout = TimeSpan.FromSeconds(20);
    private const string Repository = "bank-web";
    private const string Detail = "Web/Views/Account/Detail.cshtml";
    private const string Layout = "Web/Views/Shared/_Layout.cshtml";
    private const string Summary = "Web/Views/Shared/_Summary.cshtml";
    private const string SummaryInner = "Web/Views/Shared/_SummaryInner.cshtml";
    private const string Chip = "Web/Views/Shared/_Chip.cshtml";
    private const string Repair = "Web/Views/Shared/_Repair.cshtml";
    private const string Help = "Web/wwwroot/help.html";
    // Customer-like values the fixture renders; they must never leave the page.
    private static readonly string[] Sentinels = ["TR330006100519786457841326", "CfDJ8-fixture-antiforgery-value"];

    private sealed record Truth(string File, string Needle);

    private sealed record Capture(InteractionOutcome? Outcome, TemplateOriginStream? Stream, double ClickToOutcomeMs = double.NaN)
    {
        public TemplateOriginEvidence? Origin => Outcome?.TemplateOrigin;
        public TemplateOriginRecord? At(int level) => Origin?.Subjects.FirstOrDefault(item => item.Level == level);
    }

    public static async Task RunAsync(CoreWebView2 core, CoreWebView2Environment environment, IntPtr hwnd, string origin,
        NextInteractionController controller, SyntheticTraceServer trace, TestLog log)
    {
        var wrongConfirmed = 0;
        var confirmedTotal = 0;
        var evaluated = 0;
        var reports = new List<string>();
        var bodies = new List<string>();

        log.Section("[V127-A3-0] template origin set: production client, receipt and snapshot binding");
        var setBody = SyntheticTraceServer.A3TemplateOrigins();
        using var setDocument = JsonDocument.Parse(setBody);
        var snapshot = setDocument.RootElement.GetProperty("set").GetProperty("snapshotSha256").GetString()!;
        trace.UiBindingsBody = SyntheticTraceServer.UiBindings().Replace(SyntheticTraceServer.EvidenceSha256, snapshot, StringComparison.Ordinal);
        using var client = new TraceServerClient(new Uri(origin));
        client.Unlock(SyntheticTraceServer.Token);
        var (bindingsResult, bindings) = await client.GetUiBindingsAsync();
        log.Check(bindingsResult.Outcome == TraceOutcome.Ready && bindings.SnapshotSha256 == snapshot, "ui-bindings carry the server evidence snapshot");
        var setWatch = Stopwatch.StartNew();
        var set = await client.GetTemplateOriginsAsync(bindings.SnapshotSha256);
        setWatch.Stop();
        log.Check(set.IsReady && set.CandidateCount == 91 && set.SnapshotSha256 == snapshot && set.Guards.Count == 0,
            "fixture template origin set received, receipt and snapshot verified", $"{set.State}/{set.Reason}/{set.CandidateCount}");
        log.Write($"A3_SET candidates={set.CandidateCount} fetchParseMs={setWatch.Elapsed.TotalMilliseconds.ToString("F1", CultureInfo.InvariantCulture)}");
        var stale = await client.GetTemplateOriginsAsync(new string('0', 64));
        log.Check(!stale.IsReady && stale.Reason == "TEMPLATE_ORIGINS_SNAPSHOT_MISMATCH", "a set for another snapshot is refused (stale snapshot)", stale.Reason);

        // A clicked link would navigate away after the capture. Only the harness may
        // navigate the main frame; a page-started navigation is cancelled.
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
            page = origin + "/v127-a3/" + name;
            await Navigate(page);
        }

        async Task<Capture> ArmAndCaptureAsync(Func<Task> act, TemplateOriginSet? origins = null)
        {
            if (page is not null && core.Source != page) await Navigate(page);
            var done = new TaskCompletionSource<InteractionOutcome>(TaskCreationOptions.RunContinuationsAsynchronously);
            void Handler(InteractionOutcome value) => done.TrySetResult(value);
            controller.Completed += Handler;
            try
            {
                var state = await controller.ArmAsync(bindings, true, origins ?? set);
                // A cancelled link/form navigation of the previous case can end one arm (PAGE_NAVIGATED).
                if (state != ArmState.Armed) { await Task.Delay(300); state = await controller.ArmAsync(bindings, true, origins ?? set); }
                if (state != ArmState.Armed) { log.Observe("a3ArmFailure", state.ToString()); return new Capture(null, null); }
                var clock = Stopwatch.StartNew();
                await act();
                var outcome = await WithTimeout(done.Task, CaptureTimeout);
                clock.Stop();
                if (outcome is null) controller.Disarm();
                await Task.Delay(150); // let a default action (link, form) reach the navigation guard
                return new Capture(outcome, controller.LastTemplateOriginStream, clock.Elapsed.TotalMilliseconds);
            }
            finally
            {
                controller.Completed -= Handler;
            }
        }

        // Checks one capture: expected level-0 status, exact spans for CONFIRMED,
        // separate A2/A8 facts, and A3 WRONG CONFIRMED over every reported level.
        void Verify(string name, Capture capture, string expected, IReadOnlyDictionary<int, Truth?> truth, int? expectLevel = null)
        {
            if (capture.Outcome is { } outcome)
            {
                var described = InteractionReport.Describe(outcome);
                reports.Add(described);
                log.Observe("a3Report:" + name, described);
                foreach (var subject in outcome.TemplateOrigin?.Subjects ?? []) log.Write($"  A3_ORIGIN case=\"{name}\" {subject.Describe()}");
                if (outcome.TemplateOrigin is { } evidence)
                    log.Write($"  A3_EVIDENCE case=\"{name}\" state={evidence.State} reason={evidence.Reason ?? "-"} observer={evidence.RuntimeObserverState ?? "-"}/{evidence.RuntimeObserverReason ?? "-"}");
                var facts = InteractionReport.Evaluate(outcome);
                if (facts.TemplateSourceAuthority != "UNVERIFIED" || facts.SourceAuthority != "UNVERIFIED" || facts.JQueryDispatch != "UNVERIFIED" ||
                    facts.ApplicationHandler != "UNVERIFIED" || facts.SourceChain != "UNVERIFIED")
                {
                    wrongConfirmed++;
                    log.Check(false, name + ": A2/A8 facts are not promoted by A3");
                }
            }
            if (capture.Stream is { } stream) bodies.AddRange(stream.Bodies);
            foreach (var record in capture.Origin?.Subjects ?? [])
            {
                evaluated++;
                if (record.SourceAuthority != "UNVERIFIED" || record.SourceAuthorityReason != TemplateOriginStatus.SourceAuthorityDeferred) wrongConfirmed++;
                if (record.Status != TemplateOriginStatus.Confirmed) continue;
                confirmedTotal++;
                if (!truth.TryGetValue(record.Level, out var expectedTruth) || expectedTruth is null)
                {
                    wrongConfirmed++;
                    log.Check(false, $"{name}: level {record.Level} CONFIRMED without a ground-truth source span", record.Describe());
                    continue;
                }
                var (line, column) = LineColumn(expectedTruth);
                if (record.SourcePath != expectedTruth.File || record.StartLine != line || record.StartColumn != column || record.RepositoryId != Repository ||
                    record.AnalyzedSnapshotSha256 != snapshot)
                {
                    wrongConfirmed++;
                    log.Check(false, $"{name}: level {record.Level} CONFIRMED span equals ground truth", record.Describe());
                    continue;
                }
                // The reported span is exactly one start tag of the tokenizer's view.
                var text = SyntheticTraceServer.A3Source(expectedTruth.File).Split('\n');
                var tag = text[record.EndLine!.Value - 1][..record.EndColumn!.Value];
                var opening = text[line - 1][column..];
                if (!(opening.StartsWith("<" + record.RuntimeTag, StringComparison.Ordinal) || opening.StartsWith("<!" + record.RuntimeTag, StringComparison.Ordinal)) || !tag.EndsWith('>'))
                {
                    wrongConfirmed++;
                    log.Check(false, $"{name}: level {record.Level} span is the start tag", record.Describe());
                }
            }
            var level = expectLevel ?? 0;
            var actual = capture.At(level)?.Status ?? capture.Origin?.PrimaryStatus ?? "NO_OUTCOME";
            log.Check(actual == expected, $"{name}: level {level} is {expected}", actual);
        }

        Task Click(string element) => TrustedClickAsync(core, element);

        // ------------------------------------------------------------ detail page
        log.Section("[V127-A3-1] server-rendered Razor page: unique, nested, layout, partials, loops, conditionals");
        await Page("a3-detail.html");
        var section = new Truth(Detail, "<section id=\"accountDetail\"");
        var main = new Truth(Layout, "<main id=\"layoutMain\"");
        var actions = new Truth(Detail, "<div class=\"account-actions\">");
        var body = new Truth(Layout, "<body>");
        var html = new Truth(Layout, "<html lang=\"tr\">");
        Dictionary<int, Truth?> Chain(params Truth?[] levels) => levels.Select((item, index) => (item, index)).ToDictionary(pair => pair.index, pair => pair.item);

        await Page("a3-optout.html");
        var optOut = await ArmAndCaptureAsync(() => Click("document.getElementById('a3thOptOut')"));
        Verify("A3TH opt-out bypasses an imported custom helper", optOut, TemplateOriginStatus.Confirmed,
            Chain(new Truth("Web/Views/OptOut.cshtml", "<!button id=\"a3thOptOut\""), null, null));
        log.Check(optOut.At(0)?.TemplateKind == "RAZOR", "A3TH opt-out binds to a Razor source span including '!'");
        await Page("a3-detail.html");

        var unique = await ArmAndCaptureAsync(() => Click("document.getElementById('saveButton')"));
        Verify("1 unique Razor element", unique, TemplateOriginStatus.Confirmed, Chain(new Truth(Detail, "<button id=\"saveButton\""), actions, section, main, body, html));
        log.Check(unique.At(0) is { SourceNodeId.Length: 64, TemplateKind: "RAZOR", RuntimeInstance: TemplateOriginStatus.InstanceNotClaimed } first &&
                  first.RuntimeDocumentGeneration.EndsWith(":0", StringComparison.Ordinal) && first.TemplateBinding == "CONFIRMED",
            "confirmed record carries snapshot, source node id, generation and structural runtime identity");
        log.Check(unique.At(2)?.Status == TemplateOriginStatus.Confirmed && unique.At(3)?.Status == TemplateOriginStatus.Confirmed,
            "ancestors bind independently: view section and layout main");
        log.Check(unique.At(4) is { RuntimeTag: "body", ParserRepairCandidates: >= 1 } bodyRecord && bodyRecord.Status != TemplateOriginStatus.Confirmed &&
                  unique.At(5) is { RuntimeTag: "html", ParserRepairCandidates: >= 1 } htmlRecord && htmlRecord.Status != TemplateOriginStatus.Confirmed,
            "body/html are never bound (parser may create or merge them)");

        var nested = await ArmAndCaptureAsync(() => Click("document.querySelector('.nested-target')"));
        Verify("2 nested element", nested, TemplateOriginStatus.Confirmed,
            Chain(new Truth(Detail, "<em class=\"nested-target\">"), new Truth(Detail, "<span class=\"nested-inner\">"), new Truth(Detail, "<div class=\"nested-outer\">"),
                actions, section, main, body, html));

        var layout = await ArmAndCaptureAsync(() => Click("document.getElementById('layoutHome')"));
        Verify("3 layout element", layout, TemplateOriginStatus.Confirmed,
            Chain(new Truth(Layout, "<a id=\"layoutHome\""), new Truth(Layout, "<nav class=\"layout-nav\">"), new Truth(Layout, "<header id=\"layoutHeader\">"), body, html));

        var partial = await ArmAndCaptureAsync(() => Click("document.querySelector('.summary-label')"));
        Verify("4 partial element (not the invoking view)", partial, TemplateOriginStatus.Confirmed,
            Chain(new Truth(Summary, "<span class=\"summary-label\">"), new Truth(Summary, "<div class=\"summary-box\">"), section, main, body, html));

        var inner = await ArmAndCaptureAsync(() => Click("document.querySelector('.summary-inner-target')"));
        Verify("5 nested partial", inner, TemplateOriginStatus.Confirmed,
            Chain(new Truth(SummaryInner, "<span class=\"summary-inner-target\">"), new Truth(SummaryInner, "<p class=\"summary-inner\">"),
                new Truth(Summary, "<div class=\"summary-box\">"), section, main, body, html));

        var chipTruth = Chain(new Truth(Chip, "<span class=\"chip-target\">"), new Truth(Detail, "<div class=\"chips\">"), section, main, body, html);
        var chipFirst = await ArmAndCaptureAsync(() => Click("document.querySelectorAll('.chip-target')[0]"));
        Verify("6a repeated partial, first invocation", chipFirst, TemplateOriginStatus.Confirmed, chipTruth);
        var chipSecond = await ArmAndCaptureAsync(() => Click("document.querySelectorAll('.chip-target')[1]"));
        Verify("6b repeated partial, second invocation", chipSecond, TemplateOriginStatus.Confirmed, chipTruth);
        log.Check(chipFirst.At(0)?.SourceNodeId == chipSecond.At(0)?.SourceNodeId && chipFirst.At(0)?.RuntimeNodeIdentity != chipSecond.At(0)?.RuntimeNodeIdentity,
            "two runtime instances, one source template span; runtime identities stay distinct");

        var rowTruth = Chain(new Truth(Detail, "<a class=\"tx-open\""), new Truth(Detail, "<li class=\"tx-row\">"), new Truth(Detail, "<ul id=\"txList\">"), section, main, body, html);
        var rowFirst = await ArmAndCaptureAsync(() => Click("document.querySelectorAll('.tx-open')[0]"));
        Verify("7a foreach instance 1", rowFirst, TemplateOriginStatus.Confirmed, rowTruth);
        var rowThird = await ArmAndCaptureAsync(() => Click("document.querySelectorAll('.tx-open')[2]"));
        Verify("7b foreach instance 3", rowThird, TemplateOriginStatus.Confirmed, rowTruth);
        log.Check(rowFirst.At(0)?.RuntimeInstance == TemplateOriginStatus.LoopMultiplicity && rowThird.At(0)?.SourceNodeId == rowFirst.At(0)?.SourceNodeId,
            "loop origin confirmed, runtime instance identity not claimed (no row number is used)");

        var twin = await ArmAndCaptureAsync(() => Click("document.querySelectorAll('.twin-action')[0]"));
        Verify("8 two identical source candidates (two partials)", twin, TemplateOriginStatus.Ambiguous,
            Chain(null, new Truth(Detail, "<div class=\"twins\">"), section, main, body, html));
        log.Check(twin.At(0)?.LiteralCandidates == 2, "ambiguity reports the exact literal candidate count", twin.At(0)?.LiteralCandidates.ToString(CultureInfo.InvariantCulture));

        var approve = await ArmAndCaptureAsync(() => Click("document.querySelector('.approve-action')"));
        Verify("9 conditional unique branch", approve, TemplateOriginStatus.Confirmed, Chain(new Truth(Detail, "<button class=\"approve-action\""), section, main, body, html));

        var branch = await ArmAndCaptureAsync(() => Click("document.querySelector('.branch-action')"));
        Verify("10 ambiguous conditional branches", branch, TemplateOriginStatus.Ambiguous, Chain(null, section, main, body, html));

        var duplicate = await ArmAndCaptureAsync(() => Click("document.querySelectorAll('#duplicateId')[1]"));
        Verify("11 duplicate static id", duplicate, TemplateOriginStatus.Ambiguous, Chain(null, section, main, body, html));

        var dynamicId = await ArmAndCaptureAsync(() => Click("document.querySelector('.dynamic-id-link')"));
        Verify("12 dynamic id", dynamicId, TemplateOriginStatus.DynamicAttribute, Chain(null, section, main, body, html));

        var dynamicClass = await ArmAndCaptureAsync(() => Click("document.getElementById('dynamicClassLink')"));
        Verify("13 dynamic class", dynamicClass, TemplateOriginStatus.DynamicAttribute, Chain(null, section, main, body, html));

        var cell = await ArmAndCaptureAsync(() => Click("document.querySelector('.cell-action')"));
        // <tbody> exists only because the parser inserted it: it has no source span.
        Verify("15 parser-implied tbody (button binds, tbody/tr never)", cell, TemplateOriginStatus.Confirmed,
            Chain(new Truth(Detail, "<button class=\"cell-action\""), new Truth(Detail, "<td>"), new Truth(Detail, "<tr>"), null,
                new Truth(Detail, "<table id=\"txTable\">"), section, main, body, html));
        log.Check(cell.At(3)?.RuntimeTag == "tbody" && cell.At(3)?.Status == TemplateOriginStatus.ParserRepair && cell.At(2)?.Status == TemplateOriginStatus.ParserRepair,
            "implied tbody and attribute-less tr stay UNVERIFIED_PARSER_REPAIR");

        var helper = await ArmAndCaptureAsync(() => Click("document.querySelector('.helper-link')"));
        Verify("16a anchor tag helper preserves source identity", helper, TemplateOriginStatus.Confirmed,
            Chain(new Truth(Detail, "<a class=\"helper-link\""), section, main, body, html));
        var submit = await ArmAndCaptureAsync(() => Click("document.querySelector('.form-submit')"));
        Verify("16b literal child of a form tag helper", submit, TemplateOriginStatus.Confirmed,
            Chain(new Truth(Detail, "<button class=\"form-submit\""), new Truth(Detail, "<form id=\"saveForm\""), section, main, body, html));
        log.Check(submit.At(1)?.Status == TemplateOriginStatus.Confirmed, "form tag helper preserves source identity independently of action");

        var textOnly = await ArmAndCaptureAsync(() => Click("document.querySelector('button[type=button]:not([class]):not([id])')"));
        Verify("source candidate with the same text only", textOnly, TemplateOriginStatus.NotFound, Chain(null, section, main, body, html));
        var textAttr = await ArmAndCaptureAsync(() => Click("document.querySelector('.text-only')"));
        Verify("same text, exact attributes", textAttr, TemplateOriginStatus.Confirmed, Chain(new Truth(Detail, "<button type=\"button\" class=\"text-only\">"), section, main, body, html));

        log.Section("[V127-A3-20] bank shape: $(document).on('click', '.history-action'), trusted click on <strong>");
        var historyTruth = Chain(new Truth(Detail, "<strong>"), new Truth(Detail, "<a class=\"history-action\">"), actions, section, main, body, html);
        var bank = await ArmAndCaptureAsync(() => Click("document.querySelector('.history-action strong')"));
        Verify("20 bank-shape strong", bank, TemplateOriginStatus.Confirmed, historyTruth);
        log.Check(bank.At(1)?.Status == TemplateOriginStatus.Confirmed && bank.At(1)?.RuntimeTag == "a", "containing anchor binds to its own Razor span");
        log.Check(bank.Outcome?.Execution?.RuntimeHandlerExecution == "CONFIRMED" && bank.Outcome?.Execution?.JQueryDispatch == "UNVERIFIED" &&
                  bank.Outcome?.Execution?.ApplicationHandler == "UNVERIFIED" && bank.Outcome?.Execution?.SourceAuthority == "UNVERIFIED",
            "A2 facts unchanged: native document listener executed; jQuery dispatch, application handler, source authority UNVERIFIED",
            bank.Outcome?.Execution?.RuntimeHandlerExecution);
        log.Check(await EvalStringAsync(core, "String(window.__a3History)") is { } clicks && clicks != "undefined", "application handler still ran (behaviour preserved)");

        // --------------------------------------------------------- dynamic page
        log.Section("[V127-A3-14] JS-created, cloned, imported, adopted, template and mutated DOM");
        await Page("a3-detail-dynamic.html");
        var original = await ArmAndCaptureAsync(() => Click("document.querySelector('.history-action strong')"));
        Verify("14a parser node beside JS copies", original, TemplateOriginStatus.Confirmed, historyTruth);
        var jsSection = Chain(null, null, null, section, main, body, html);
        var created = await ArmAndCaptureAsync(() => Click("document.querySelector('#jsCreate .history-action strong')"));
        Verify("14b JS-created identical element", created, TemplateOriginStatus.DynamicDom, jsSection);
        var innerHtml = await ArmAndCaptureAsync(() => Click("document.querySelector('#jsInner .history-action strong')"));
        Verify("14c innerHTML-created duplicate", innerHtml, TemplateOriginStatus.DynamicDom, jsSection);
        var clonedRow = await ArmAndCaptureAsync(() => Click("document.querySelector('#txList .tx-row:last-child .tx-open')"));
        Verify("14d loop copy by cloneNode", clonedRow, TemplateOriginStatus.DynamicDom, Chain(null, null, new Truth(Detail, "<ul id=\"txList\">"), section, main, body, html));
        var imported = await ArmAndCaptureAsync(() => Click("document.querySelector('#jsImport .approve-action')"));
        Verify("14e document.importNode", imported, TemplateOriginStatus.DynamicDom, Chain(null, null, section, main, body, html));
        var adopted = await ArmAndCaptureAsync(() => Click("document.querySelector('#jsAdopt .branch-action')"));
        Verify("14f document.adoptNode", adopted, TemplateOriginStatus.DynamicDom, Chain(null, null, section, main, body, html));
        var templated = await ArmAndCaptureAsync(() => Click("document.querySelector('#jsTemplate .template-chip')"));
        Verify("14g hidden <template> content instantiated", templated, TemplateOriginStatus.DynamicDom, Chain(null, null, section, main, body, html));
        var changed = await ArmAndCaptureAsync(() => Click("document.getElementById('saveButton')"));
        Verify("14h attribute changed after render", changed, TemplateOriginStatus.DynamicAttribute, Chain(new Truth(Detail, "<button id=\"saveButton\""), actions, section, main, body, html));
        var moved = await ArmAndCaptureAsync(() => Click("document.querySelector('#jsMove .chip-target')"));
        Verify("14i parser node moved by script", moved, TemplateOriginStatus.DynamicDom, Chain(new Truth(Chip, "<span class=\"chip-target\">"), null, section, main, body, html));
        var replaced = await ArmAndCaptureAsync(() => Click("document.getElementById('layoutHome')"));
        Verify("14j parser node replaced by its clone", replaced, TemplateOriginStatus.DynamicDom,
            Chain(null, new Truth(Layout, "<nav class=\"layout-nav\">"), new Truth(Layout, "<header id=\"layoutHeader\">"), body, html));

        log.Section("[V127-A3-14k] script before the markup: parser origin not provable");
        await Page("a3-early.html");
        var early = await ArmAndCaptureAsync(() => Click("document.getElementById('earlyButton')"));
        const string earlyLayout = "Web/Views/Shared/_LayoutEarly.cshtml";
        Verify("14k element parsed after a head script", early, TemplateOriginStatus.DynamicDom, Chain(new Truth("Web/Views/Account/Early.cshtml", "<button id=\"earlyButton\""),
            new Truth(earlyLayout, "<div id=\"earlyShell\">"), new Truth(earlyLayout, "<body>"), new Truth(earlyLayout, "<html lang=\"tr\">")));
        log.Check(early.Origin?.RuntimeObserverState == "ENDED" && early.Origin?.RuntimeObserverReason == "A3_SCRIPT_VECTOR",
            "observer ended at the first script vector", early.Origin?.RuntimeObserverReason);

        log.Section("[V127-A3-15b] HTML parser repair (adoption agency clone and move)");
        await Page("a3-repair.html");
        var clone = await ArmAndCaptureAsync(() => Click("document.querySelector('.misnested-paragraph b')"));
        Verify("15b formatting element cloned by the parser", clone, TemplateOriginStatus.ParserRepair,
            Chain(null, new Truth(Repair, "<p class=\"misnested-paragraph\">"), new Truth(Repair, "<div class=\"repair-host\">"), main, body, html));
        log.Check(clone.At(1)?.Status == TemplateOriginStatus.ParserRepair, "paragraph moved by the parser is UNVERIFIED_PARSER_REPAIR", clone.At(1)?.Status);
        log.Check(clone.At(2)?.Status == TemplateOriginStatus.Confirmed, "untouched literal ancestor still binds", clone.At(2)?.Status);

        // HOTFIX-013 (A3-F1): an unquoted Razor value is re-tokenized by the browser. The
        // rendered value keeps spaces and '=' (HtmlEncoder), so it can add attributes or,
        // when empty, swallow the next one; the element then looks like a literal twin.
        log.Section("[V127-A3-F1] unquoted Razor attribute values and start-tag tokenizer divergence");
        foreach (var value in new[] { "x class=mark-literal", "kbd-a class=kbd-literal", "d aria-hidden=true" })
            log.Check(System.Text.Encodings.Web.HtmlEncoder.Default.Encode(value) == value, "Razor's HtmlEncoder leaves the attribute-splitting characters unencoded");
        await Page("a3-unquoted.html");
        const string unquoted = "Web/Views/Shared/_Unquoted.cshtml";
        var unquotedHost = new Truth(unquoted, "<div class=\"unquoted-host\">");
        log.Check(await EvalStringAsync(core, "(() => { const m = document.querySelectorAll('.unquoted-host mark')[0]; return m.getAttributeNames().join(',') + '|' + m.getAttribute('class'); })()") == "title,class|mark-literal",
            "browser tokenizer split the unquoted value into an extra class attribute");
        log.Check(await EvalStringAsync(core, "(() => { const s = document.querySelectorAll('.unquoted-host samp')[0]; return s.getAttributeNames().join(','); })()") == "title",
            "an empty unquoted value swallowed the next attribute");
        (string Name, string Selector, string Needle, string Expected)[] f1 =
        [
            ("F1a title=@Model.T injects class (A3-F1 ground truth)", "document.querySelectorAll('.unquoted-host mark')[0]", "<mark title=@Model.UnquotedTitle>", TemplateOriginStatus.ParserRepair),
            ("F1b literal twin of the injectable tag", "document.querySelectorAll('.unquoted-host mark')[1]", "<mark class=\"mark-literal\" title=\"x\">", TemplateOriginStatus.ParserRepair),
            ("F1c id=@Model.Id injects class", "document.querySelectorAll('.unquoted-host kbd')[0]", "<kbd id=@Model.UnquotedId>", TemplateOriginStatus.ParserRepair),
            ("F1d literal twin of the id injection", "document.querySelectorAll('.unquoted-host kbd')[1]", "<kbd class=\"kbd-literal\" id=\"kbd-a\">", TemplateOriginStatus.ParserRepair),
            ("F1e empty unquoted value swallows the next attribute", "document.querySelectorAll('.unquoted-host samp')[0]", "<samp title=@Model.UnquotedEmpty", TemplateOriginStatus.ParserRepair),
            ("F1f literal twin of the swallowed shape", "document.querySelectorAll('.unquoted-host samp')[1]", "<samp title='class=", TemplateOriginStatus.ParserRepair),
            ("F1g data-x=@Model.X injects aria-hidden", "document.querySelectorAll('.unquoted-host var')[0]", "<var data-x=@Model.UnquotedData", TemplateOriginStatus.ParserRepair),
            ("F1h literal twin of the data-* injection", "document.querySelectorAll('.unquoted-host var')[1]", "<var data-x=\"d\"", TemplateOriginStatus.ParserRepair),
            ("F1i unquoted literal value stays exact", "document.querySelector('.unquoted-safe')", "<span title=plain", TemplateOriginStatus.Confirmed),
            ("F1j double-quoted Razor value stays A4", "document.querySelector('.quoted-razor')", "<cite title=\"@Model.UnquotedTitle\"", TemplateOriginStatus.DynamicAttribute),
            ("F1k single-quoted Razor value stays A4", "document.querySelector('.single-quoted-razor')", "<q title='@Model.UnquotedTitle'", TemplateOriginStatus.DynamicAttribute)
        ];
        foreach (var (name, selector, needle, expected) in f1)
        {
            var captured = await ArmAndCaptureAsync(() => Click(selector));
            Verify(name, captured, expected, Chain(new Truth(unquoted, needle), unquotedHost, main, body, html));
            if (name.StartsWith("F1a", StringComparison.Ordinal))
                log.Write($"A3_F1_WRONG_CONFIRMED={(captured.At(0) is { Status: TemplateOriginStatus.Confirmed } a && (a.SourcePath != unquoted || a.StartLine != LineColumn(new Truth(unquoted, needle)).Line) ? 1 : 0)} " +
                          $"a3Status={captured.At(0)?.Status} a3Span={captured.At(0)?.SourcePath}:{captured.At(0)?.StartLine}");
        }

        // Static HTML (served bytes are the source bytes): characters that are
        // whitespace to the scanner but not to the HTML tokenizer (VT, NBSP).
        await Page("a3-tokenizer.html");
        const string tokenizer = "Web/wwwroot/tokenizer.html";
        var tokenizerRoot = new Truth(tokenizer, "<div id=\"tokenizerRoot\">");
        log.Check(await EvalStringAsync(core, "(() => { const d = document.querySelectorAll('#tokenizerRoot dfn')[0]; return d.getAttributeNames().join(',') + '|' + (d.getAttribute('title') === 'a\\u000bclass=k'); })()") == "title|true",
            "browser keeps VT inside the unquoted value (no class attribute)");
        (string Name, string Selector, string Needle, string Expected)[] tokens =
        [
            ("F1l VT inside an unquoted literal value", "document.querySelectorAll('#tokenizerRoot dfn')[0]", "<dfn title=a\vclass=k>", TemplateOriginStatus.ParserRepair),
            ("F1m literal twin of the VT value", "document.querySelectorAll('#tokenizerRoot dfn')[1]", "<dfn title=\"a&#11;class=k\">", TemplateOriginStatus.ParserRepair),
            ("F1n NBSP inside an unquoted literal value", "document.querySelectorAll('#tokenizerRoot data')[0]", "<data value=n id=z>", TemplateOriginStatus.ParserRepair),
            ("F1o literal twin of the NBSP value", "document.querySelectorAll('#tokenizerRoot data')[1]", "<data value=\"n&#160;id=z\">", TemplateOriginStatus.ParserRepair),
            ("F1p ordinary unquoted literal in static HTML stays exact", "document.querySelector('.tokenizer-safe')", "<abbr title=t", TemplateOriginStatus.Confirmed)
        ];
        foreach (var (name, selector, needle, expected) in tokens)
        {
            var captured = await ArmAndCaptureAsync(() => Click(selector));
            Verify(name, captured, expected, Chain(new Truth(tokenizer, needle), tokenizerRoot, new Truth(tokenizer, "<body class=\"tokenizer-body\">"), new Truth(tokenizer, "<html lang=\"en\">")));
        }

        // The Node matrix (v12-7-a3-template-origin-index.test.js) states the runtime
        // attributes of each served shape; the real browser parser must agree exactly.
        using (var matrix = JsonDocument.Parse(SyntheticTraceServer.A3F1Matrix()))
        {
            var agreed = 0;
            var cases = matrix.RootElement.GetProperty("cases").EnumerateArray().ToList();
            foreach (var item in cases)
            {
                var script = "(() => { const d = new DOMParser().parseFromString('<!DOCTYPE html><body>' + " + JsonSerializer.Serialize(item.GetProperty("served").GetString()) +
                    ", 'text/html'); const e = d.getElementsByTagName(" + JsonSerializer.Serialize(item.GetProperty("tag").GetString()) + ")[" +
                    item.GetProperty("index").GetInt32().ToString(CultureInfo.InvariantCulture) + "]; return e ? JSON.stringify(Array.from(e.attributes, a => [a.name, a.value])) : 'none'; })()";
                var actual = await EvalStringAsync(core, script);
                static string[] Pairs(JsonElement list) => list.EnumerateArray().Select(pair => pair[0].GetString() + "\0" + pair[1].GetString()).ToArray();
                var same = false;
                if (actual is { Length: > 0 } && actual != "none")
                {
                    using var parsed = JsonDocument.Parse(actual);
                    same = Pairs(parsed.RootElement).SequenceEqual(Pairs(item.GetProperty("attributes")), StringComparer.Ordinal);
                }
                if (same) agreed++;
                else log.Check(false, "A3-F1 matrix oracle agrees with the browser parser: " + item.GetProperty("id").GetString(), actual);
            }
            log.Write($"A3_F1_MATRIX_ORACLE agreed={agreed} cases={cases.Count}");
            log.Check(agreed == cases.Count && cases.Count >= 30, "A3-F1 matrix runtime attributes equal the real WebView2 parser", agreed.ToString(CultureInfo.InvariantCulture));
        }

        log.Section("[V127-A3-19] static HTML control");
        await Page("a3-help.html");
        var help = await ArmAndCaptureAsync(() => Click("document.getElementById('helpHome')"));
        Verify("19 static HTML file", help, TemplateOriginStatus.Confirmed,
            Chain(new Truth(Help, "<a id=\"helpHome\""), new Truth(Help, "<div id=\"helpRoot\">"), new Truth(Help, "<body>"), new Truth(Help, "<html>")));
        log.Check(help.At(0)?.TemplateKind == "HTML", "static HTML origin kind is HTML");

        log.Section("[V127-A3-18] iframe document with identical markup");
        await Page("a3-frame.html");
        await Task.Delay(500);
        var frame = await ArmAndCaptureAsync(async () =>
        {
            var point = await FrameCenterAsync(core);
            await ClickAtAsync(core, point);
        });
        log.Check(frame.Outcome is { Status: InteractionOutcome.Stopped } && frame.Origin is null, "frame click is rejected before any template binding",
            frame.Outcome?.Reason);
        Verify("18 iframe node", frame, "NO_OUTCOME", Chain());

        log.Section("[V127-A3-17] document.open generation and stale node");
        await Page("a3-docopen.html");
        var before = await ArmAndCaptureAsync(() => Click("document.getElementById('saveButton')"));
        Verify("17a first generation", before, TemplateOriginStatus.Confirmed,
            Chain(new Truth(Detail, "<button id=\"saveButton\""), actions, section, main, body, html));
        log.Check(await EvalStringAsync(core, "String(window.__a3Reset())") == "2", "document reset wrote identical markup and re-inserted the old node");
        await Task.Delay(300);
        var fresh = await ArmAndCaptureAsync(() => Click("document.querySelectorAll('#saveButton')[0]"));
        Verify("17b identical markup in a later generation", fresh, TemplateOriginStatus.DocumentGeneration, Chain());
        var staleNode = await ArmAndCaptureAsync(() => Click("document.querySelectorAll('#saveButton')[1]"));
        Verify("17c stale node from the previous generation", staleNode, TemplateOriginStatus.DocumentGeneration, Chain());

        log.Section("[V127-A3-P] hostile page: lying structural APIs and forged A3 messages");
        await Page("a3-hostile.html");
        var hostile = await ArmAndCaptureAsync(() => Click("document.getElementById('saveButton')"));
        Verify("P1 host decision ignores page-world lies", hostile, TemplateOriginStatus.Confirmed,
            Chain(new Truth(Detail, "<button id=\"saveButton\""), actions, section, main, body, html));
        log.Check(hostile.Stream is { IgnoredMessages: >= 2, Violation: null }, "forged TRACET1 messages without the arm key are ignored",
            $"{hostile.Stream?.IgnoredMessages}/{hostile.Stream?.Violation}");
        log.Check(await EvalStringAsync(core, "String(window.__a3HostileClicks)") == "1", "hostile page code ran during the capture");
        var hostileBank = await ArmAndCaptureAsync(() => Click("document.querySelector('.history-action strong')"));
        Verify("P2 bank shape on hostile page", hostileBank, TemplateOriginStatus.Confirmed, historyTruth);
        log.Check(await EvalStringAsync(core, "String(window.__traceEventRegistryV2.executionSnapshot('trace-arm-' + '0'.repeat(32), 'f'.repeat(64)))") == "null",
            "page cannot read closure facts without the host authenticator");

        log.Section("[V127-A3-S] set unavailable, refused and forged");
        await Page("a3-detail.html");
        var none = await ArmAndCaptureAsync(() => Click("document.getElementById('saveButton')"), TemplateOriginSet.Unavailable("TEMPLATE_ORIGINS_NOTFOUND"));
        Verify("S1 no template origin set", none, TemplateOriginStatus.SourceSpanUnavailable, Chain());
        var forgedBody = setBody.Replace("\"LITERAL\"", "\"PARSER_REPAIR\"", StringComparison.Ordinal);
        using (var forged = JsonDocument.Parse(forgedBody))
        {
            var forgedSet = TemplateOriginSet.Parse(forged.RootElement, snapshot);
            log.Check(!forgedSet.IsReady && forgedSet.Reason == "TEMPLATE_ORIGINS_HASH_MISMATCH", "a set edited after the receipt is refused", forgedSet.Reason);
        }

        log.Section("[V127-A3-B] bounds and performance (real WebView2, synthetic, single run)");
        page = null; // performance pages navigate themselves
        await PerformanceAsync(core, environment, hwnd, origin, log, ArmAndCaptureAsync, Verify, Chain, Navigate);

        // ------------------------------------------------------------- privacy
        log.Section("[V127-A3-PRIV] privacy of A3 messages and reports");
        var everything = string.Join("\n", reports) + "\n" + string.Join("\n", bodies);
        foreach (var sentinel in Sentinels) log.Check(!everything.Contains(sentinel, StringComparison.Ordinal), "no rendered customer value in A3 messages or reports");
        log.Check(!string.Join("\n", bodies).Contains("History", StringComparison.Ordinal) && !reports.Any(item => item.Contains("Approve", StringComparison.Ordinal)),
            "no visible text in A3 messages or reports");
        log.Check(bodies.Count > 0 && bodies.All(body => body.StartsWith("BEGIN|", StringComparison.Ordinal) || body.StartsWith("NODE|", StringComparison.Ordinal) ||
            body.StartsWith("ATTR|", StringComparison.Ordinal) || body.StartsWith("END|", StringComparison.Ordinal)), "A3 stream has structural message kinds only");
        log.Check(!everything.Contains(":\\", StringComparison.Ordinal) && !everything.Contains("Users", StringComparison.Ordinal),
            "no absolute customer path in A3 evidence");

        log.Write($"A3_WRONG_CONFIRMED={wrongConfirmed} confirmed={confirmedTotal} evaluated={evaluated}");
        log.Check(wrongConfirmed == 0, "A3 WRONG CONFIRMED = 0", wrongConfirmed.ToString(CultureInfo.InvariantCulture));
        log.Check(confirmedTotal > 0 && evaluated > confirmedTotal, "the matrix exercised both CONFIRMED and UNVERIFIED bindings");
        core.NavigationStarting -= GuardNavigation;
    }

    private static async Task PerformanceAsync(CoreWebView2 core, CoreWebView2Environment environment, IntPtr hwnd, string origin, TestLog log,
        Func<Func<Task>, TemplateOriginSet?, Task<Capture>> capture, Action<string, Capture, string, IReadOnlyDictionary<int, Truth?>, int?> verify,
        Func<Truth?[], Dictionary<int, Truth?>> chain, Func<string, Task> navigate)
    {
        const string timing = "(() => { const n = performance.getEntriesByType('navigation')[0]; return String(Math.round((n.domContentLoadedEventEnd - n.responseEnd) * 10) / 10); })()";
        // Same kind of side WebView for each variant, warm (the second load is measured):
        // no observer, the exact pre-A3 observer (84e9e26) and the shipped A3 observer.
        var variants = new (string Name, string? Script)[]
        {
            ("none", null), ("a2-final-84e9e26", SyntheticTraceServer.LoadA2FinalObserver()), ("a3-current", SyntheticTraceServer.LoadCurrentObserver())
        };
        foreach (var rows in new[] { 1000, 10000, 100000 })
        {
            var url = origin + "/v127-a3/a3-perf.html?n=" + rows.ToString(CultureInfo.InvariantCulture);
            var line = new System.Text.StringBuilder($"A3_PERF rows={rows}");
            foreach (var (name, script) in variants)
            {
                var result = await SideAsync(environment, hwnd, url, script, timing);
                line.Append($" {name}:parseToDomContentLoadedMs={result.Value ?? "-"},heapBytes={result.Heap}");
            }
            await navigate(url);
            var result2 = await capture(() => TrustedClickAsync(core, "document.getElementById('perfTarget')"), null);
            // Click dispatch (CDP, incl. 50 ms hover settle) to the host decision: A2 seal + A3 evaluation.
            line.Append($" clickToOutcomeMs={result2.ClickToOutcomeMs.ToString("F1", CultureInfo.InvariantCulture)}");
            log.Write(line.ToString());
            verify("B perf target n=" + rows, result2, TemplateOriginStatus.NotFound, chain([null, null, null, null]), null);
            log.Check(result2.Origin is { State: TemplateOriginEvidence.Evaluated }, $"A3 evaluated on a {rows}-element parser page");
        }
        // Tracking bound: the observer stops at 200,000 tracked elements; nodes past it
        // are never proven (fail closed), never evicted into a false unique.
        await navigate(origin + "/v127-a3/a3-perf.html?n=200001");
        var overflow = await capture(() => TrustedClickAsync(core, "document.getElementById('perfTarget')"), null);
        verify("B tracking overflow", overflow, TemplateOriginStatus.RuntimeEvidenceLimit, chain([null, null, null, null]), null);
        log.Check(overflow.Origin?.RuntimeObserverState == "OVERFLOW", "observer reports OVERFLOW past its bound", overflow.Origin?.RuntimeObserverState);

        // Semantic parity: a page whose first script owns a MutationObserver and mixes
        // mutations with microtasks and timers behaves identically with the A3 observer.
        const string parityLog = "(() => new Promise(resolve => setTimeout(() => resolve(JSON.stringify(window.__a3Log || null)), 200)))()";
        var parityUrl = origin + "/v127-a3/a3-parity.html";
        var baseline = await SideAsync(environment, hwnd, parityUrl, null, parityLog, awaitPromise: true);
        var instrumented = await SideAsync(environment, hwnd, parityUrl, SyntheticTraceServer.LoadCurrentObserver(), parityLog, awaitPromise: true);
        log.Write($"A3_PARITY baseline={baseline.Value} instrumented={instrumented.Value}");
        log.Check(baseline.Value is { Length: > 2 } && baseline.Value == instrumented.Value, "page MutationObserver, microtask and timer order is identical with the A3 observer");
    }

    internal static async Task<(string? Value, long Heap)> SideAsync(CoreWebView2Environment environment, IntPtr hwnd, string url, string? observer, string script,
        bool awaitPromise = false)
    {
        var side = await environment.CreateCoreWebView2ControllerAsync(hwnd);
        try
        {
            side.IsVisible = false;
            if (observer is not null) await side.CoreWebView2.AddScriptToExecuteOnDocumentCreatedAsync(observer);
            string? value = null;
            for (var pass = 0; pass < 2; pass++)
            {
                var done = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
                void Handler(object? sender, CoreWebView2NavigationCompletedEventArgs args) => done.TrySetResult(args.IsSuccess);
                side.CoreWebView2.NavigationCompleted += Handler;
                side.CoreWebView2.Navigate(url + (url.Contains('?', StringComparison.Ordinal) ? "&" : "?") + "pass=" + pass.ToString(CultureInfo.InvariantCulture));
                await Task.WhenAny(done.Task, Task.Delay(TimeSpan.FromSeconds(60)));
                side.CoreWebView2.NavigationCompleted -= Handler;
                value = awaitPromise ? await EvalPromiseAsync(side.CoreWebView2, script) : await EvalStringAsync(side.CoreWebView2, script);
            }
            return (value, await HeapAsync(side.CoreWebView2));
        }
        finally
        {
            side.Close();
        }
    }

    internal static async Task<string?> EvalPromiseAsync(CoreWebView2 core, string script)
    {
        try
        {
            var raw = await core.CallDevToolsProtocolMethodAsync("Runtime.evaluate", JsonSerializer.Serialize(new { expression = script, awaitPromise = true, returnByValue = true }));
            using var document = JsonDocument.Parse(raw);
            return document.RootElement.GetProperty("result").TryGetProperty("value", out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;
        }
        catch (Exception error) when (error is JsonException or InvalidOperationException or KeyNotFoundException or System.Runtime.InteropServices.COMException)
        {
            return null;
        }
    }
    internal static async Task<long> HeapAsync(CoreWebView2 core)
    {
        try
        {
            await core.CallDevToolsProtocolMethodAsync("HeapProfiler.collectGarbage", "{}");
            using var document = JsonDocument.Parse(await core.CallDevToolsProtocolMethodAsync("Runtime.getHeapUsage", "{}"));
            return (long)document.RootElement.GetProperty("usedSize").GetDouble();
        }
        catch (Exception error) when (error is JsonException or InvalidOperationException or System.Runtime.InteropServices.COMException)
        {
            return -1;
        }
    }

    private static (int Line, int Column) LineColumn(Truth truth)
    {
        var lines = SyntheticTraceServer.A3Source(truth.File).Split('\n');
        var matches = lines.Select((text, index) => (text, index)).Where(item => item.text.Contains(truth.Needle, StringComparison.Ordinal)).ToArray();
        // Ground truth must be unambiguous in the fixture source itself.
        if (matches.Length != 1) throw new InvalidOperationException("ground truth needle is not unique: " + truth.File);
        return (matches[0].index + 1, matches[0].text.IndexOf(truth.Needle, StringComparison.Ordinal));
    }

    private static async Task<(string X, string Y)> FrameCenterAsync(CoreWebView2 core)
    {
        var raw = await core.ExecuteScriptAsync("""
            (() => {
              const frame = document.getElementById('a3Frame');
              const f = frame.getBoundingClientRect();
              const r = frame.contentDocument.getElementById('helpHome').getBoundingClientRect();
              return (f.left + frame.clientLeft + r.left + r.width / 2) + ',' + (f.top + frame.clientTop + r.top + r.height / 2);
            })()
            """);
        using var document = JsonDocument.Parse(raw);
        var parts = (document.RootElement.GetString() ?? "0,0").Split(',');
        return (Format(parts[0]), Format(parts[1]));
    }

    internal static string Format(string value) => double.Parse(value, CultureInfo.InvariantCulture).ToString("F1", CultureInfo.InvariantCulture);

    internal static async Task TrustedClickAsync(CoreWebView2 core, string element)
    {
        // Scrolling is not a DOM mutation; the node and its attributes are unchanged.
        var raw = await core.ExecuteScriptAsync($"(() => {{ const e = ({element}); e.scrollIntoView({{ block: 'center', inline: 'center' }}); const r = e.getBoundingClientRect(); return (r.left + r.width / 2) + ',' + (r.top + r.height / 2); }})()");
        using var document = JsonDocument.Parse(raw);
        var parts = (document.RootElement.GetString() ?? "0,0").Split(',');
        await ClickAtAsync(core, (Format(parts[0]), Format(parts[1])));
    }

    internal static async Task ClickAtAsync(CoreWebView2 core, (string X, string Y) point)
    {
        await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", $$"""{"type":"mouseMoved","x":{{point.X}},"y":{{point.Y}}}""");
        await Task.Delay(50);
        await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", $$"""{"type":"mousePressed","x":{{point.X}},"y":{{point.Y}},"button":"left","clickCount":1}""");
        await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", $$"""{"type":"mouseReleased","x":{{point.X}},"y":{{point.Y}},"button":"left","clickCount":1}""");
    }

    internal static async Task<string?> EvalStringAsync(CoreWebView2 core, string script)
    {
        try
        {
            using var document = JsonDocument.Parse(await core.ExecuteScriptAsync(script));
            return document.RootElement.ValueKind == JsonValueKind.String ? document.RootElement.GetString() : null;
        }
        catch (JsonException) { return null; }
    }

    internal static async Task<T?> WithTimeout<T>(Task<T> task, TimeSpan timeout) where T : class
    {
        var completed = await Task.WhenAny(task, Task.Delay(timeout));
        return completed == task ? await task : null;
    }
}
