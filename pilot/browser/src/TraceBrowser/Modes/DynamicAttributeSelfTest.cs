using System.Diagnostics;
using System.Globalization;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Trace.Browser.Testing;
using Trace.Browser.Trace;

namespace Trace.Browser.Modes;

/// <summary>
/// V12.7-A4 real WebView2 acceptance: which exact source attribute definition
/// produced each attribute of the runtime node of one armed interaction.
///
/// Ground truth is independent of the engine: the fixture author states, per
/// runtime node and attribute name, the source attribute definition that produced
/// it, located by searching the embedded fixture repository text (never through
/// the index). An attribute that page code wrote after render (including a
/// same-value write or a later restore), an attribute of a JS-created or detached
/// node, and an attribute of a later document generation have NO source
/// provenance. A4 WRONG CONFIRMED counts every DYNAMIC_ATTRIBUTE_CONFIRMED record
/// whose (level, attribute) has no ground truth or whose reported span differs.
/// </summary>
internal static class DynamicAttributeSelfTest
{
    private static readonly TimeSpan CaptureTimeout = TimeSpan.FromSeconds(20);
    private const string Repository = "bank-web";
    private const string View = "Web/Views/Account/Attributes.cshtml";
    private const string Layout = "Web/Views/Shared/_Layout.cshtml";
    private const string Badge = "Web/Views/Shared/_Badge.cshtml";
    private const string Outer = "Web/Views/Shared/_Outer.cshtml";
    private const string Inner = "Web/Views/Shared/_Inner.cshtml";
    // Customer-like values the fixture renders or page code writes; none may leave the page.
    private static readonly string[] Sentinels =
    [
        "TR330006100519786457841326", "CUST-SECRET-9921", "ACC-100001", "ACC-100003", "a&b<c>", "typed-by-user", "changed-by-jquery", "Fish & Chips",
        "acct-action-4711", "restore-4711", "TR000000000000000000000001"
    ];

    /// <summary>The source start tag (unique needle in its file) and one of its attribute names.</summary>
    private sealed record Truth(string File, string Tag, string Attribute);

    private sealed record Capture(InteractionOutcome? Outcome, DynamicAttributeStream? Stream, double ClickToOutcomeMs = double.NaN)
    {
        public DynamicAttributeEvidence? Attributes => Outcome?.DynamicAttribute;
        public DynamicAttributeRecord? At(int level, string? attribute) =>
            Attributes?.Records.FirstOrDefault(item => item.Level == level && item.AttributeName == attribute);
        public DynamicAttributeRecord? Node(int level) => Attributes?.Records.FirstOrDefault(item => item.Level == level);
    }

    public static async Task RunAsync(CoreWebView2 core, CoreWebView2Environment environment, IntPtr hwnd, string origin,
        NextInteractionController controller, SyntheticTraceServer trace, TestLog log)
    {
        var wrongConfirmed = 0;
        var confirmedTotal = 0;
        var evaluated = 0;
        var reports = new List<string>();
        var bodies = new List<string>();

        log.Section("[V127-A4-0] attribute origin set: production client, receipt, A3 set and snapshot binding");
        var templateBody = SyntheticTraceServer.A4TemplateOrigins();
        var attributeBody = SyntheticTraceServer.A4AttributeOrigins();
        using var templateDocument = JsonDocument.Parse(templateBody);
        var snapshot = templateDocument.RootElement.GetProperty("set").GetProperty("snapshotSha256").GetString()!;
        trace.UiBindingsBody = SyntheticTraceServer.UiBindings().Replace(SyntheticTraceServer.EvidenceSha256, snapshot, StringComparison.Ordinal);
        trace.TemplateOriginsBody = templateBody;
        trace.AttributeOriginsBody = attributeBody;
        using var client = new TraceServerClient(new Uri(origin));
        client.Unlock(SyntheticTraceServer.Token);
        var (bindingsResult, bindings) = await client.GetUiBindingsAsync();
        log.Check(bindingsResult.Outcome == TraceOutcome.Ready && bindings.SnapshotSha256 == snapshot, "ui-bindings carry the A4 fixture snapshot");
        var templates = await client.GetTemplateOriginsAsync(bindings.SnapshotSha256);
        var watch = Stopwatch.StartNew();
        var set = await client.GetAttributeOriginsAsync(templates);
        watch.Stop();
        log.Check(templates.IsReady && set.IsReady && set.Candidates.Count == templates.CandidateCount && set.DictionaryGuard &&
                  set.InjectionTags.SetEquals(["mark"]), "A4 set received, receipt verified, one record per A3 candidate, injection tag and dictionary guard",
            $"{templates.State}/{set.State}/{set.Reason}/{set.Candidates.Count}");
        log.Write($"A4_SET candidates={set.Candidates.Count} fetchParseMs={watch.Elapsed.TotalMilliseconds.ToString("F1", CultureInfo.InvariantCulture)}");
        var otherTemplates = await client.GetTemplateOriginsAsync(new string('0', 64));
        var refused = await client.GetAttributeOriginsAsync(otherTemplates);
        log.Check(!refused.IsReady, "no A4 set without the exact A3 set (stale snapshot)", refused.Reason);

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
            page = origin + "/v127-a4/" + name;
            await Navigate(page);
        }

        async Task<Capture> ArmAndCaptureAsync(Func<Task> act, AttributeOriginSet? attributes = null)
        {
            if (page is not null && core.Source != page) await Navigate(page);
            var done = new TaskCompletionSource<InteractionOutcome>(TaskCreationOptions.RunContinuationsAsynchronously);
            void Handler(InteractionOutcome value) => done.TrySetResult(value);
            controller.Completed += Handler;
            try
            {
                var state = await controller.ArmAsync(bindings, true, templates, attributes ?? set);
                if (state != ArmState.Armed) { await Task.Delay(300); state = await controller.ArmAsync(bindings, true, templates, attributes ?? set); }
                if (state != ArmState.Armed) { log.Observe("a4ArmFailure", state.ToString()); return new Capture(null, null); }
                var clock = Stopwatch.StartNew();
                await act();
                var outcome = await TemplateOriginSelfTest.WithTimeout(done.Task, CaptureTimeout);
                clock.Stop();
                if (outcome?.DynamicAttribute?.PrimaryStatus == DynamicAttributeStatus.RuntimeEvidenceUnavailable)
                    log.Observe("a4RuntimeUnavailable", $"origin={outcome.TemplateOrigin?.PrimaryStatus}/{outcome.TemplateOrigin?.RuntimeObserverReason}; " +
                        $"a3={controller.LastTemplateOriginStream?.Violation}; a4={controller.LastDynamicAttributeStream?.Violation}; execution={outcome.Execution?.State}");
                if (outcome is null) controller.Disarm();
                await Task.Delay(150);
                return new Capture(outcome, controller.LastDynamicAttributeStream, clock.Elapsed.TotalMilliseconds);
            }
            finally
            {
                controller.Completed -= Handler;
            }
        }

        // Checks one capture: the expected status of one (level, attribute), exact
        // spans for every CONFIRMED record, separate A2/A3/A8 facts, and A4 WRONG
        // CONFIRMED over every reported record.
        void Verify(string name, Capture capture, int level, string? attribute, string expected, IReadOnlyDictionary<(int, string), Truth?> truth)
        {
            if (capture.Outcome is { } outcome)
            {
                var described = InteractionReport.Describe(outcome);
                reports.Add(described);
                log.Observe("a4Report:" + name, described);
                foreach (var record in outcome.DynamicAttribute?.Records ?? []) log.Write($"  A4_ATTRIBUTE case=\"{name}\" {record.Describe()}");
                var facts = InteractionReport.Evaluate(outcome);
                if (facts.DynamicAttributeSourceAuthority != "UNVERIFIED" || facts.SourceAuthority != "UNVERIFIED" || facts.JQueryDispatch != "UNVERIFIED" ||
                    facts.ApplicationHandler != "UNVERIFIED" || facts.SourceChain != "UNVERIFIED" || facts.TemplateSourceAuthority != "UNVERIFIED" ||
                    facts.ApplicationDataOrigin != DynamicAttributeStatus.ApplicationDataNotClaimed)
                {
                    wrongConfirmed++;
                    log.Check(false, name + ": A2/A3/A8 and application-data facts are not promoted by A4");
                }
            }
            if (capture.Stream is { } stream) bodies.AddRange(stream.Bodies);
            foreach (var record in capture.Attributes?.Records ?? [])
            {
                evaluated++;
                if (record.SourceAuthority != "UNVERIFIED" || record.ApplicationDataOrigin != DynamicAttributeStatus.ApplicationDataNotClaimed) wrongConfirmed++;
                if (record.Status != DynamicAttributeStatus.Confirmed) continue;
                confirmedTotal++;
                if (record.AttributeName is null || !truth.TryGetValue((record.Level, record.AttributeName), out var expectedTruth) || expectedTruth is null)
                {
                    wrongConfirmed++;
                    log.Check(false, $"{name}: level {record.Level} {record.AttributeName} CONFIRMED without ground-truth provenance", record.Describe());
                    continue;
                }
                var span = Span(expectedTruth);
                if (record.SourcePath != expectedTruth.File || record.RepositoryId != Repository || record.AnalyzedSnapshotSha256 != snapshot ||
                    record.AttributeStart != span.Start || record.AttributeEnd != span.End ||
                    (record.SyntaxKind == "RAZOR_MEMBER" && (record.ExpressionStart != span.ValueStart || record.ExpressionEnd != span.ValueEnd)) ||
                    (record.SyntaxKind == "RAZOR_MEMBER") != span.Member)
                {
                    wrongConfirmed++;
                    log.Check(false, $"{name}: level {record.Level} {record.AttributeName} CONFIRMED span equals ground truth", record.Describe());
                }
            }
            var actual = attribute is null
                ? capture.Node(level)?.Status ?? capture.Attributes?.PrimaryStatus ?? "NO_OUTCOME"
                : capture.At(level, attribute)?.Status ?? "MISSING/" + (capture.Node(level)?.Status ?? capture.Attributes?.PrimaryStatus ?? "NO_OUTCOME");
            log.Check(actual == expected, $"{name}: level {level} {attribute ?? "(node)"} is {expected}", actual);
        }

        Task Click(string element) => TemplateOriginSelfTest.TrustedClickAsync(core, element);
        Dictionary<(int, string), Truth?> Truths(params (int Level, string Attribute, Truth? Truth)[] items) =>
            items.ToDictionary(item => (item.Level, item.Attribute), item => item.Truth);
        // The untouched literal ancestors every case-grid element shares.
        (int, string, Truth?)[] Grid(int level) =>
        [
            (level, "class", new Truth(View, "<div class=\"case-grid\">", "class")),
            (level + 1, "id", new Truth(View, "<section id=\"attributeDetail\"", "id")),
            (level + 1, "class", new Truth(View, "<section id=\"attributeDetail\"", "class")),
            (level + 2, "id", new Truth(Layout, "<main id=\"layoutMain\"", "id")),
            (level + 2, "role", new Truth(Layout, "<main id=\"layoutMain\"", "role"))
        ];
        Dictionary<(int, string), Truth?> Button(string tag, params (string Attribute, bool Provenance)[] attributes) =>
            Truths([.. attributes.Select(item => (0, item.Attribute, item.Provenance ? new Truth(View, tag, item.Attribute) : null)), .. Grid(1)]);

        // ------------------------------------------------------------ main page
        log.Section("[V127-A4-1] literal, direct Razor member, data-*, id, aria-*, class forms");
        await Page("a4-attributes.html");
        var literal = await ArmAndCaptureAsync(() => Click("document.getElementById('literalButton')"));
        var literalTruth = Button("<button id=\"literalButton\"", ("id", true), ("class", true), ("type", true));
        Verify("1 literal class", literal, 0, "class", DynamicAttributeStatus.Confirmed, literalTruth);
        log.Check(literal.At(0, "class") is { ProvenanceRule: DynamicAttributeStatus.RuleLiteral, SyntaxKind: "LITERAL", RuntimePresence: "PRESENT", RuntimeAttributeDigest.Length: 64 } &&
                  literal.At(0, "id")?.Status == DynamicAttributeStatus.Confirmed, "literal attributes: rule, syntax, presence and privacy-safe digest");
        log.Check(literal.Outcome?.TemplateOrigin?.Primary?.Status == TemplateOriginStatus.Confirmed, "A3 row unchanged: literal element TEMPLATE_ORIGIN_CONFIRMED");

        var dynamicId = await ArmAndCaptureAsync(() => Click("document.querySelector('.dyn-id-action')"));
        Verify("2 direct dynamic id", dynamicId, 0, "id", DynamicAttributeStatus.Confirmed, Button("<button id=\"@Model.ActionId\"", ("id", true), ("class", true), ("type", true)));
        log.Check(dynamicId.At(0, "id") is { ProvenanceRule: DynamicAttributeStatus.RuleMemberConditional, SyntaxKind: "RAZOR_MEMBER", ExpressionStart: not null } &&
                  dynamicId.Outcome?.TemplateOrigin?.Primary?.Status == TemplateOriginStatus.DynamicAttribute,
            "id is a conditional Razor member; A3 row stays UNVERIFIED_DYNAMIC_ATTRIBUTE_REQUIRES_A4 (A4 does not reinterpret A3)");

        var mode = await ArmAndCaptureAsync(() => Click("document.querySelector('.mode-action')"));
        var modeTruth = Button("<button class=\"mode-action\"", ("class", true), ("type", true), ("data-mode", true));
        Verify("3 direct dynamic data-*", mode, 0, "data-mode", DynamicAttributeStatus.Confirmed, modeTruth);
        log.Check(mode.At(0, "data-mode")?.ProvenanceRule == DynamicAttributeStatus.RuleMemberData, "data-* uses the unconditional data rule");

        var ariaText = await ArmAndCaptureAsync(() => Click("document.querySelector('.aria-text')"));
        Verify("4a direct dynamic aria-* (string value)", ariaText, 0, "aria-expanded", DynamicAttributeStatus.Confirmed,
            Button("<button class=\"aria-text\"", ("class", true), ("type", true), ("aria-expanded", true)));
        var ariaBool = await ArmAndCaptureAsync(() => Click("document.querySelector('.aria-bool')"));
        Verify("4b aria-* rendered from boolean true (name form)", ariaBool, 0, "aria-expanded", DynamicAttributeStatus.Boolean,
            Button("<button class=\"aria-bool\"", ("class", true), ("type", true)));

        var fragment = await ArmAndCaptureAsync(() => Click("document.querySelector('.chip-action')"));
        Verify("5 dynamic class fragment", fragment, 0, "class", DynamicAttributeStatus.Unsupported, Button("<button class=\"chip-action", ("type", true), ("data-kind", true)));
        var multi = await ArmAndCaptureAsync(() => Click("document.querySelector('[data-kind=multi]')"));
        Verify("6 multiple dynamic fragments", multi, 0, "class", DynamicAttributeStatus.Unsupported, Button("<button class=\"@Model.Tone @Model.Size\"", ("type", true), ("data-kind", true)));
        var whole = await ArmAndCaptureAsync(() => Click("document.querySelector('[data-kind=whole-class]')"));
        Verify("6b whole class is one Razor member", whole, 0, "class", DynamicAttributeStatus.Confirmed,
            Button("<button class=\"@Model.State\"", ("class", true), ("type", true), ("data-kind", true)));
        var ternary = await ArmAndCaptureAsync(() => Click("document.querySelector('.ternary-action')"));
        Verify("7 unsupported ternary", ternary, 0, "data-mode", DynamicAttributeStatus.Unsupported, Button("<button class=\"ternary-action\"", ("class", true), ("type", true)));
        Verify("7b sibling of a raw-capable expression", ternary, 0, "class", DynamicAttributeStatus.InjectionPossible, Button("<button class=\"ternary-action\"", ("class", true), ("type", true)));

        log.Section("[V127-A4-2] null, empty, boolean true/false, encoding, duplicates");
        var nullValue = await ArmAndCaptureAsync(() => Click("document.querySelector('.null-action')"));
        var nullTruth = Button("<button class=\"null-action\"", ("class", true), ("type", true));
        Verify("8 null value (attribute omitted)", nullValue, 0, "title", DynamicAttributeStatus.Boolean, nullTruth);
        log.Check(nullValue.At(0, "title") is { RuntimePresence: "ABSENT", RuntimeAttributeDigest: null }, "omitted attribute is ABSENT, no runtime digest");
        var empty = await ArmAndCaptureAsync(() => Click("document.querySelector('.empty-action')"));
        var emptyTruth = Button("<button class=\"empty-action\"", ("class", true), ("type", true), ("data-empty", true), ("title", true));
        Verify("9a empty data-* value", empty, 0, "data-empty", DynamicAttributeStatus.Confirmed, emptyTruth);
        Verify("9b empty conditional value", empty, 0, "title", DynamicAttributeStatus.Confirmed, emptyTruth);
        var readOnly = await ArmAndCaptureAsync(() => Click("document.querySelector('.bool-readonly')"));
        Verify("10a boolean true (readonly)", readOnly, 0, "readonly", DynamicAttributeStatus.Boolean, Button("<input class=\"bool-readonly\"", ("class", true), ("type", true)));
        var check = await ArmAndCaptureAsync(() => Click("document.querySelector('.bool-check')"));
        Verify("10b boolean true (checked)", check, 0, "checked", DynamicAttributeStatus.Boolean, Button("<input class=\"bool-check\"", ("class", true), ("type", true)));
        var boolFalse = await ArmAndCaptureAsync(() => Click("document.querySelector('.bool-false')"));
        Verify("11 boolean false (disabled omitted)", boolFalse, 0, "disabled", DynamicAttributeStatus.Boolean, Button("<button class=\"bool-false\"", ("class", true), ("type", true)));
        var encLiteral = await ArmAndCaptureAsync(() => Click("document.querySelector('.enc-literal')"));
        Verify("12a encoded literal", encLiteral, 0, "title", DynamicAttributeStatus.Encoding, Button("<button class=\"enc-literal\"", ("class", true), ("type", true)));
        var encDynamic = await ArmAndCaptureAsync(() => Click("document.querySelector('.enc-dynamic')"));
        Verify("12b encoded runtime value of a Razor member", encDynamic, 0, "data-label", DynamicAttributeStatus.Confirmed,
            Button("<button class=\"enc-dynamic\"", ("class", true), ("type", true), ("data-label", true)));
        var duplicate = await ArmAndCaptureAsync(() => Click("document.querySelector('.dup-action')"));
        Verify("13 duplicate attribute syntax", duplicate, 0, "data-x", DynamicAttributeStatus.Ambiguous, Button("<button class=\"dup-action\"", ("class", true), ("type", true)));

        log.Section("[V127-A4-3] loop, twin spans, partial, layout, nested partial");
        var rowTruth = Truths((0, "class", new Truth(View, "<a class=\"acct-open\"", "class")), (0, "data-kind", new Truth(View, "<a class=\"acct-open\"", "data-kind")),
            (0, "data-account-id", new Truth(View, "<a class=\"acct-open\"", "data-account-id")),
            (1, "class", new Truth(View, "<li class=\"acct-row\">", "class")), (2, "id", new Truth(View, "<ul id=\"accountList\">", "id")),
            (3, "id", new Truth(View, "<section id=\"attributeDetail\"", "id")), (3, "class", new Truth(View, "<section id=\"attributeDetail\"", "class")),
            (4, "id", new Truth(Layout, "<main id=\"layoutMain\"", "id")), (4, "role", new Truth(Layout, "<main id=\"layoutMain\"", "role")));
        var rowFirst = await ArmAndCaptureAsync(() => Click("document.querySelectorAll('.acct-open')[0]"));
        Verify("14a loop instance 1", rowFirst, 0, "data-account-id", DynamicAttributeStatus.Confirmed, rowTruth);
        var rowThird = await ArmAndCaptureAsync(() => Click("document.querySelectorAll('.acct-open')[2]"));
        Verify("14b loop instance 3", rowThird, 0, "data-account-id", DynamicAttributeStatus.Confirmed, rowTruth);
        log.Check(rowFirst.At(0, "data-account-id") is { RuntimeInstance: TemplateOriginStatus.LoopMultiplicity } first &&
                  rowThird.At(0, "data-account-id") is { } third && first.AttributeStart == third.AttributeStart && first.TemplateCandidateId == third.TemplateCandidateId &&
                  first.RuntimeAttributeDigest != third.RuntimeAttributeDigest && first.ApplicationDataOrigin == DynamicAttributeStatus.ApplicationDataNotClaimed,
            "one source expression for different runtime values; no model object or iteration is claimed");
        var twin = await ArmAndCaptureAsync(() => Click("document.querySelectorAll('.twin-link')[0]"));
        Verify("15 two source spans with the same attribute form", twin, 0, null, DynamicAttributeStatus.Ambiguous,
            Truths((1, "class", new Truth(View, "<div class=\"twins\">", "class")),
                (2, "id", new Truth(View, "<section id=\"attributeDetail\"", "id")), (2, "class", new Truth(View, "<section id=\"attributeDetail\"", "class")),
                (3, "id", new Truth(Layout, "<main id=\"layoutMain\"", "id")), (3, "role", new Truth(Layout, "<main id=\"layoutMain\"", "role"))));
        var toneLabel = await ArmAndCaptureAsync(() => Click("document.querySelectorAll('.case-grid label')[0]"));
        Verify("15b label rendered from a single Razor member class", toneLabel, 0, "class", DynamicAttributeStatus.Confirmed,
            Truths([(0, "class", new Truth(View, "<label class=\"@Model.Tone\">", "class")), .. Grid(1)]));
        var plainLabel = await ArmAndCaptureAsync(() => Click("document.querySelector('.label-plain')"));
        Verify("15c literal twin a Razor-valued class could also produce", plainLabel, 0, null, DynamicAttributeStatus.Ambiguous, Truths(Grid(1)));
        log.Check(plainLabel.Outcome?.TemplateOrigin?.Primary?.Status == TemplateOriginStatus.DynamicAttribute,
            "A3 itself leaves the literal twin unbound (a dynamic candidate is compatible)");
        var badge = await ArmAndCaptureAsync(() => Click("document.querySelector('.badge-target')"));
        Verify("16 partial", badge, 0, "data-badge", DynamicAttributeStatus.Confirmed,
            Truths((0, "class", new Truth(Badge, "<span class=\"badge-target\"", "class")), (0, "data-badge", new Truth(Badge, "<span class=\"badge-target\"", "data-badge")),
                (1, "id", new Truth(View, "<section id=\"attributeDetail\"", "id")), (1, "class", new Truth(View, "<section id=\"attributeDetail\"", "class")),
                (2, "id", new Truth(Layout, "<main id=\"layoutMain\"", "id")), (2, "role", new Truth(Layout, "<main id=\"layoutMain\"", "role"))));
        var home = await ArmAndCaptureAsync(() => Click("document.getElementById('layoutHome')"));
        var layoutTruth = Truths((0, "id", new Truth(Layout, "<a id=\"layoutHome\"", "id")), (0, "href", new Truth(Layout, "<a id=\"layoutHome\"", "href")),
            (1, "class", new Truth(Layout, "<nav class=\"layout-nav\"", "class")), (1, "data-section", new Truth(Layout, "<nav class=\"layout-nav\"", "data-section")),
            (2, "id", new Truth(Layout, "<header id=\"layoutHeader\">", "id")));
        Verify("17 layout (Razor member in the layout)", home, 1, "data-section", DynamicAttributeStatus.Confirmed, layoutTruth);
        var inner = await ArmAndCaptureAsync(() => Click("document.querySelector('.inner-target')"));
        Verify("18 nested partial", inner, 0, "data-depth", DynamicAttributeStatus.Confirmed,
            Truths((0, "class", new Truth(Inner, "<em class=\"inner-target\"", "class")), (0, "data-depth", new Truth(Inner, "<em class=\"inner-target\"", "data-depth")),
                (1, "class", new Truth(Outer, "<div class=\"outer-box\">", "class")),
                (2, "id", new Truth(View, "<section id=\"attributeDetail\"", "id")), (2, "class", new Truth(View, "<section id=\"attributeDetail\"", "class")),
                (3, "id", new Truth(Layout, "<main id=\"layoutMain\"", "id")), (3, "role", new Truth(Layout, "<main id=\"layoutMain\"", "role"))));

        log.Section("[V127-A4-4] post-render writes: setAttribute, removeAttribute, classList, dataset, property, restore, same value, jQuery");
        var setAttr = await ArmAndCaptureAsync(() => Click("document.querySelector('.set-attr')"));
        Verify("19 setAttribute (kept)", setAttr, 0, null, DynamicAttributeStatus.RuntimeMutation, Truths(Grid(1)));
        var removeAttr = await ArmAndCaptureAsync(() => Click("document.querySelector('.remove-attr')"));
        Verify("20 removeAttribute (kept)", removeAttr, 0, null, DynamicAttributeStatus.RuntimeMutation, Truths(Grid(1)));
        var classList = await ArmAndCaptureAsync(() => Click("document.querySelector('.class-list')"));
        var classListTruth = Button("<button class=\"class-list\"", ("type", true), ("data-kind", true));
        Verify("21 classList toggled and restored", classList, 0, "class", DynamicAttributeStatus.RuntimeMutation, classListTruth);
        Verify("21b untouched sibling attribute", classList, 0, "data-kind", DynamicAttributeStatus.Confirmed, classListTruth);
        var dataset = await ArmAndCaptureAsync(() => Click("document.querySelector('.dataset-write')"));
        Verify("22 dataset write and restore", dataset, 0, "data-mode", DynamicAttributeStatus.RuntimeMutation,
            Button("<button class=\"dataset-write\"", ("class", true), ("type", true), ("data-kind", true)));
        var property = await ArmAndCaptureAsync(() => Click("document.querySelector('.prop-input')"));
        Verify("23 property-vs-attribute divergence", property, 0, "value", DynamicAttributeStatus.PropertyDivergence, Button("<input class=\"prop-input\"", ("class", true), ("type", true)));
        var clean = await ArmAndCaptureAsync(() => Click("document.querySelector('.prop-clean')"));
        Verify("23b same form without divergence", clean, 0, "value", DynamicAttributeStatus.Confirmed, Button("<input class=\"prop-clean\"", ("class", true), ("type", true), ("value", true)));
        var restoreClass = await ArmAndCaptureAsync(() => Click("document.querySelector('.mr-class')"));
        var restoreClassTruth = Button("<button class=\"mr-class\"", ("type", true), ("data-mr", true));
        Verify("24a class a -> b -> a", restoreClass, 0, "class", DynamicAttributeStatus.RuntimeMutation, restoreClassTruth);
        Verify("24a' never-written sibling", restoreClass, 0, "data-mr", DynamicAttributeStatus.Confirmed, restoreClassTruth);
        log.Check(restoreClass.Outcome?.TemplateOrigin?.Primary?.Status == TemplateOriginStatus.DynamicAttribute,
            "A3 sees the restored attribute set (its own question); A4 lineage still refuses the restored attribute");
        var restoreId = await ArmAndCaptureAsync(() => Click("document.querySelector('.mr-id')"));
        Verify("24b id x -> y -> x", restoreId, 0, "id", DynamicAttributeStatus.RuntimeMutation, Button("<button id=\"@Model.RestoreId\"", ("class", true), ("type", true)));
        var presence = await ArmAndCaptureAsync(() => Click("document.querySelector('.mr-presence')"));
        Verify("24c present -> removed -> present", presence, 0, "data-pr", DynamicAttributeStatus.RuntimeMutation, Button("<button class=\"mr-presence\"", ("class", true), ("type", true)));
        var same = await ArmAndCaptureAsync(() => Click("document.querySelector('.same-write')"));
        Verify("25 same-value write", same, 0, "data-mode", DynamicAttributeStatus.RuntimeMutation, Button("<button class=\"same-write\"", ("class", true), ("type", true)));
        var jqAttr = await ArmAndCaptureAsync(() => Click("document.querySelector('.jq-attr')"));
        Verify("26a jQuery.attr same value", jqAttr, 0, "data-jq", DynamicAttributeStatus.RuntimeMutation, Button("<button class=\"jq-attr\"", ("class", true), ("type", true)));
        var jqClass = await ArmAndCaptureAsync(() => Click("document.querySelector('.jq-class')"));
        Verify("26b jQuery addClass/removeClass", jqClass, 0, "class", DynamicAttributeStatus.RuntimeMutation, Button("<button class=\"jq-class\"", ("type", true), ("data-kind", true)));
        var jqProp = await ArmAndCaptureAsync(() => Click("document.querySelector('.jq-prop')"));
        Verify("26c jQuery.prop (property only)", jqProp, 0, "value", DynamicAttributeStatus.PropertyDivergence,
            Button("<input class=\"jq-prop\"", ("class", true), ("type", true), ("readonly", true)));
        var classAdd = await ArmAndCaptureAsync(() => Click("document.querySelector('.cl-add')"));
        var classAddTruth = Button("<button class=\"cl-add\"", ("type", true), ("data-kind", true));
        Verify("21c classList.add then classList.remove", classAdd, 0, "class", DynamicAttributeStatus.RuntimeMutation, classAddTruth);
        Verify("21c' untouched sibling attribute", classAdd, 0, "data-kind", DynamicAttributeStatus.Confirmed, classAddTruth);
        var classSame = await ArmAndCaptureAsync(() => Click("document.querySelector('.cl-same')"));
        Verify("21d classList.add of a present class (same value)", classSame, 0, "class", DynamicAttributeStatus.RuntimeMutation,
            Button("<button class=\"cl-same\"", ("type", true), ("data-kind", true)));
        var toggle = await ArmAndCaptureAsync(() => Click("document.querySelector('.toggle-attr')"));
        var toggleTruth = Button("<input class=\"toggle-attr\"", ("class", true), ("type", true));
        Verify("21e toggleAttribute off and on", toggle, 0, "readonly", DynamicAttributeStatus.RuntimeMutation, toggleTruth);
        Verify("21e' untouched sibling attribute", toggle, 0, "class", DynamicAttributeStatus.Confirmed, toggleTruth);

        log.Section("[V127-A4-5] A5 boundary: JS-created, cloned, innerHTML and detached nodes");
        var jsGrid = Truths((2, "id", new Truth(View, "<section id=\"attributeDetail\"", "id")), (2, "class", new Truth(View, "<section id=\"attributeDetail\"", "class")),
            (3, "id", new Truth(Layout, "<main id=\"layoutMain\"", "id")), (3, "role", new Truth(Layout, "<main id=\"layoutMain\"", "role")));
        // The trusted click lands on the inner <strong>: level 1 is the JS-created anchor.
        var created = await ArmAndCaptureAsync(() => Click("document.querySelector('#jsBox .history-action')"));
        Verify("27a JS-created identical element", created, 1, null, DynamicAttributeStatus.DynamicDom,
            Truths((3, "id", new Truth(View, "<section id=\"attributeDetail\"", "id")), (3, "class", new Truth(View, "<section id=\"attributeDetail\"", "class")),
                (4, "id", new Truth(Layout, "<main id=\"layoutMain\"", "id")), (4, "role", new Truth(Layout, "<main id=\"layoutMain\"", "role"))));
        var cloned = await ArmAndCaptureAsync(() => Click("document.querySelector('#jsBox .mode-action')"));
        Verify("27b cloneNode copy", cloned, 0, null, DynamicAttributeStatus.DynamicDom, jsGrid);
        var innerHtml = await ArmAndCaptureAsync(() => Click("document.querySelector('#jsInner .badge-target')"));
        Verify("27c innerHTML copy", innerHtml, 0, null, DynamicAttributeStatus.DynamicDom,
            Truths((3, "id", new Truth(View, "<section id=\"attributeDetail\"", "id")), (3, "class", new Truth(View, "<section id=\"attributeDetail\"", "class")),
                (4, "id", new Truth(Layout, "<main id=\"layoutMain\"", "id")), (4, "role", new Truth(Layout, "<main id=\"layoutMain\"", "role"))));
        var detached = await ArmAndCaptureAsync(() => Click("document.querySelector('.detach-target')"));
        Verify("27d written while detached, restored and re-inserted", detached, 0, null, DynamicAttributeStatus.DynamicDom, Truths(Grid(2)));
        log.Check(detached.Node(0)?.Detail == "A4_LINEAGE_MOVED", "detached ancestor ends lineage (A4_LINEAGE_MOVED)", detached.Node(0)?.Detail);
        var adjacent = await ArmAndCaptureAsync(() => Click("document.querySelector('#jsBox .class-list')"));
        Verify("27e insertAdjacentHTML copy of a literal element", adjacent, 0, null, DynamicAttributeStatus.DynamicDom, jsGrid);
        var imported = await ArmAndCaptureAsync(() => Click("document.querySelector('#jsBox .label-plain')"));
        Verify("27f importNode copy of a literal element", imported, 0, null, DynamicAttributeStatus.DynamicDom, jsGrid);
        var templated = await ArmAndCaptureAsync(() => Click("document.querySelector('#jsBox .jq-class')"));
        Verify("27g template content clone of a literal element", templated, 0, null, DynamicAttributeStatus.DynamicDom, jsGrid);
        var adopted = await ArmAndCaptureAsync(() => Click("document.querySelector('.adopt-target')"));
        Verify("27h adoptNode away and back, re-inserted in place", adopted, 0, null, DynamicAttributeStatus.DynamicDom, Truths(Grid(2)));

        log.Section("[V127-A4-6] tag helper, attribute splat, unquoted injection (A3-F1), over-bound history");
        var helper = await ArmAndCaptureAsync(() => Click("document.querySelector('.helper-link')"));
        Verify("28 tag helper transform", helper, 0, null, DynamicAttributeStatus.TagHelper,
            Truths((1, "id", new Truth(View, "<section id=\"attributeDetail\"", "id")), (1, "class", new Truth(View, "<section id=\"attributeDetail\"", "class")),
                (2, "id", new Truth(Layout, "<main id=\"layoutMain\"", "id")), (2, "role", new Truth(Layout, "<main id=\"layoutMain\"", "role"))));
        var spread = await ArmAndCaptureAsync(() => Click("document.querySelector('.spread-aside')"));
        Verify("20b attribute splat", spread, 0, null, DynamicAttributeStatus.Spread,
            Truths((1, "id", new Truth(View, "<section id=\"attributeDetail\"", "id")), (1, "class", new Truth(View, "<section id=\"attributeDetail\"", "class")),
                (2, "id", new Truth(Layout, "<main id=\"layoutMain\"", "id")), (2, "role", new Truth(Layout, "<main id=\"layoutMain\"", "role"))));
        var sectionTruth = Truths((1, "id", new Truth(View, "<section id=\"attributeDetail\"", "id")), (1, "class", new Truth(View, "<section id=\"attributeDetail\"", "class")),
            (2, "id", new Truth(Layout, "<main id=\"layoutMain\"", "id")), (2, "role", new Truth(Layout, "<main id=\"layoutMain\"", "role")));
        // Since HOTFIX-013 (D-030) A3 fails closed for the unquoted tag and its literal twin
        // (open PARSER_REPAIR candidate): A4 has no anchor and reports A3's reason; its own
        // injection guard (D-029) is not reached.
        var injected = await ArmAndCaptureAsync(() => Click("document.querySelectorAll('mark')[0]"));
        Verify("A3-F1 element emitted by an unquoted Razor value", injected, 0, null, DynamicAttributeStatus.A3Required, sectionTruth);
        var injectedA3 = injected.Outcome?.TemplateOrigin?.Primary;
        // Ground truth: this element came from `<mark title=@Model.MarkTitle>` (_Marks.cshtml:1).
        // Before HOTFIX-013 A3 bound it to the literal twin (:2): the A3-F1 finding.
        var a3F1 = injectedA3 is { Status: TemplateOriginStatus.Confirmed };
        log.Write($"A3_F1_REPRODUCED={(a3F1 ? 1 : 0)} a3Status={injectedA3?.Status} a3Span={injectedA3?.SourcePath}:{injectedA3?.StartLine}");
        log.Check(!a3F1 && injectedA3?.Status == TemplateOriginStatus.ParserRepair && injected.Attributes?.Records.Any(item => item.Level == 0 && item.Status == DynamicAttributeStatus.Confirmed) == false &&
                  injected.Attributes?.Records.FirstOrDefault(item => item.Level == 0)?.Detail == TemplateOriginStatus.ParserRepair,
            "A3-F1 after HOTFIX-013: A3 UNVERIFIED_PARSER_REPAIR, A4 cannot CONFIRM without the A3 prerequisite", injectedA3?.Status);
        var literalMark = await ArmAndCaptureAsync(() => Click("document.querySelectorAll('mark')[1]"));
        Verify("A3-F1b literal twin of the injectable tag", literalMark, 0, null, DynamicAttributeStatus.A3Required, sectionTruth);
        log.Check(literalMark.Outcome?.TemplateOrigin?.Primary?.Status == TemplateOriginStatus.ParserRepair &&
                  literalMark.Attributes?.Records.Any(item => item.Level == 0 && item.Status == DynamicAttributeStatus.Confirmed) == false,
            "A3-F1b literal twin: A3 does not select the twin, A4 does not use it as a shortcut", literalMark.Outcome?.TemplateOrigin?.Primary?.Status);
        var overflow = await ArmAndCaptureAsync(() => Click("document.querySelector('.overflow-target')"));
        Verify("34 over-bound attribute history", overflow, 0, null, DynamicAttributeStatus.EvidenceLimit, Truths(Grid(1)));

        log.Section("[V127-A4-35] bank shape: $(document).on('click', '.history-action'), trusted click on <strong>");
        var bank = await ArmAndCaptureAsync(() => Click("document.querySelector('.bank-actions .history-action strong')"));
        var bankTruth = Truths((1, "data-account-id", new Truth(View, "<a class=\"history-action", "data-account-id")),
            (2, "class", new Truth(View, "<div class=\"bank-actions\">", "class")),
            (3, "id", new Truth(View, "<section id=\"attributeDetail\"", "id")), (3, "class", new Truth(View, "<section id=\"attributeDetail\"", "class")),
            (4, "id", new Truth(Layout, "<main id=\"layoutMain\"", "id")), (4, "role", new Truth(Layout, "<main id=\"layoutMain\"", "role")));
        Verify("35 bank-shape data-account-id", bank, 1, "data-account-id", DynamicAttributeStatus.Confirmed, bankTruth);
        Verify("35 bank-shape class fragment", bank, 1, "class", DynamicAttributeStatus.Unsupported, bankTruth);
        log.Check(bank.Outcome?.TemplateOrigin?.Subjects.FirstOrDefault(item => item.Level == 0) is { Status: TemplateOriginStatus.Confirmed } &&
                  bank.Outcome.TemplateOrigin.Subjects.FirstOrDefault(item => item.Level == 1)?.Status == TemplateOriginStatus.DynamicAttribute,
            "A3: <strong> TEMPLATE_ORIGIN_CONFIRMED, <a> stays UNVERIFIED_DYNAMIC_ATTRIBUTE_REQUIRES_A4 in A3's own row");
        log.Check(bank.Outcome?.Execution?.RuntimeHandlerExecution == "CONFIRMED" && bank.Outcome?.Execution?.JQueryDispatch == "UNVERIFIED" &&
                  bank.Outcome?.Execution?.ApplicationHandler == "UNVERIFIED" && bank.Outcome?.Execution?.SourceAuthority == "UNVERIFIED",
            "A2 facts unchanged: native document listener executed; jQuery dispatch, application handler, source authority UNVERIFIED",
            bank.Outcome?.Execution?.RuntimeHandlerExecution);
        log.Check(await TemplateOriginSelfTest.EvalStringAsync(core, "String(window.__a4History)") is { } clicks && clicks != "undefined", "application handler still ran (behaviour preserved)");

        log.Section("[V127-A4-29] document.open generation and stale node");
        await Page("a4-docopen.html");
        var before = await ArmAndCaptureAsync(() => Click("document.querySelector('.mode-action')"));
        Verify("29a first generation", before, 0, "data-mode", DynamicAttributeStatus.Confirmed, modeTruth);
        log.Check(await TemplateOriginSelfTest.EvalStringAsync(core, "String(window.__a4Reset())") == "2", "document reset wrote identical markup and re-inserted the old node");
        await Task.Delay(300);
        var fresh = await ArmAndCaptureAsync(() => Click("document.querySelectorAll('.mode-action')[0]"));
        Verify("29b identical markup in a later generation", fresh, 0, null, DynamicAttributeStatus.DocumentGeneration, Truths());
        var staleNode = await ArmAndCaptureAsync(() => Click("document.querySelectorAll('.mode-action')[1]"));
        Verify("29c stale node of the previous generation", staleNode, 0, null, DynamicAttributeStatus.DocumentGeneration, Truths());

        log.Section("[V127-A4-30] iframe document with identical markup");
        await Page("a4-frame.html");
        await Task.Delay(700);
        var frame = await ArmAndCaptureAsync(async () =>
        {
            var raw = await core.ExecuteScriptAsync("""
                (() => {
                  const frame = document.getElementById('a4Frame');
                  const f = frame.getBoundingClientRect();
                  const r = frame.contentDocument.querySelector('.mode-action').getBoundingClientRect();
                  return (f.left + frame.clientLeft + r.left + r.width / 2) + ',' + (f.top + frame.clientTop + r.top + r.height / 2);
                })()
                """);
            using var document = JsonDocument.Parse(raw);
            var parts = (document.RootElement.GetString() ?? "0,0").Split(',');
            await TemplateOriginSelfTest.ClickAtAsync(core, (TemplateOriginSelfTest.Format(parts[0]), TemplateOriginSelfTest.Format(parts[1])));
        });
        log.Check(frame.Outcome is null || frame.Outcome.DynamicAttribute is null || frame.Outcome.DynamicAttribute.ConfirmedCount == 0,
            "frame click never yields A4 confirmation", frame.Outcome?.Reason);
        Verify("30 iframe node", frame, 0, null, frame.Outcome?.DynamicAttribute?.PrimaryStatus ?? "NO_OUTCOME", Truths());

        log.Section("[V127-A4-31] hostile page: forged mutation state, poisoned APIs, forged TRACET4");
        await Page("a4-hostile.html");
        var hostile = await ArmAndCaptureAsync(() => Click("document.querySelector('.mode-action')"));
        Verify("31 page wrote, then forged 'never written'", hostile, 0, "data-mode", DynamicAttributeStatus.RuntimeMutation, Button("<button class=\"mode-action\"", ("class", true), ("type", true)));
        log.Check(hostile.Stream is { IgnoredMessages: >= 3, Violation: null }, "forged TRACET4 messages without the arm key are ignored", $"{hostile.Stream?.IgnoredMessages}/{hostile.Stream?.Violation}");
        log.Check(await TemplateOriginSelfTest.EvalStringAsync(core, "String(window.__a4HostileClicks)") == "1", "hostile page code ran during the capture");
        var hostileLiteral = await ArmAndCaptureAsync(() => Click("document.getElementById('literalButton')"));
        Verify("32 untouched literal on the hostile page", hostileLiteral, 0, "class", DynamicAttributeStatus.Confirmed, literalTruth);

        log.Section("[V127-A4-33] set unavailable, stale and forged");
        await Page("a4-attributes.html");
        var none = await ArmAndCaptureAsync(() => Click("document.querySelector('.mode-action')"), AttributeOriginSet.Unavailable("ATTRIBUTE_ORIGINS_NOTFOUND"));
        Verify("33a no attribute origin set", none, 0, null, DynamicAttributeStatus.SourceSpanUnavailable, Truths(Grid(1)));
        using (var forged = JsonDocument.Parse(attributeBody.Replace("\"RAZOR_EXPLICIT\"", "\"RAZOR_MEMBER\"", StringComparison.Ordinal)))
        {
            var forgedSet = AttributeOriginSet.Parse(forged.RootElement, templates);
            log.Check(!forgedSet.IsReady && forgedSet.Reason == "ATTRIBUTE_ORIGINS_HASH_MISMATCH", "an unsupported form relabelled after the receipt is refused", forgedSet.Reason);
        }
        using (var stale = JsonDocument.Parse(attributeBody))
        {
            var foreign = AttributeOriginSet.Parse(stale.RootElement, TemplateOriginSet.Parse(JsonDocument.Parse(SyntheticTraceServer.A3TemplateOrigins()).RootElement,
                JsonDocument.Parse(SyntheticTraceServer.A3TemplateOrigins()).RootElement.GetProperty("set").GetProperty("snapshotSha256").GetString()));
            log.Check(!foreign.IsReady && foreign.Reason == "ATTRIBUTE_ORIGINS_TEMPLATE_SET_MISMATCH", "an A4 set bound to another A3 set is refused (stale receipt)", foreign.Reason);
        }

        log.Section("[V127-A4-B] bounds and performance (real WebView2, synthetic, single run)");
        page = null;
        await PerformanceAsync(core, environment, hwnd, origin, log, ArmAndCaptureAsync, Navigate);

        // ------------------------------------------------------------- privacy
        log.Section("[V127-A4-PRIV] privacy of A4 messages and reports");
        var everything = string.Join("\n", reports) + "\n" + string.Join("\n", bodies);
        foreach (var sentinel in Sentinels) log.Check(!everything.Contains(sentinel, StringComparison.Ordinal), "no rendered or written customer value in A4 messages or reports: " + sentinel.Length + " chars");
        log.Check(!string.Join("\n", bodies).Contains("History", StringComparison.Ordinal) && !reports.Any(item => item.Contains("Restore class", StringComparison.Ordinal)),
            "no visible text in A4 messages or reports");
        log.Check(bodies.Count > 0 && bodies.All(body => body.StartsWith("BEGIN|", StringComparison.Ordinal) || body.StartsWith("NODE|", StringComparison.Ordinal) ||
            body.StartsWith("ATTR|", StringComparison.Ordinal) || body.StartsWith("WRITE|", StringComparison.Ordinal) || body.StartsWith("END|", StringComparison.Ordinal)),
            "A4 stream has structural message kinds only");
        log.Check(!everything.Contains(":\\", StringComparison.Ordinal) && !everything.Contains("Users", StringComparison.Ordinal), "no absolute customer path in A4 evidence");

        log.Write($"A4_WRONG_CONFIRMED={wrongConfirmed} confirmed={confirmedTotal} evaluated={evaluated}");
        log.Check(wrongConfirmed == 0, "A4 WRONG CONFIRMED = 0", wrongConfirmed.ToString(CultureInfo.InvariantCulture));
        log.Check(confirmedTotal > 0 && evaluated > confirmedTotal, "the matrix exercised both CONFIRMED and UNVERIFIED attributes");
        core.NavigationStarting -= GuardNavigation;
        trace.TemplateOriginsBody = null;
        trace.AttributeOriginsBody = null;
    }

    private static async Task PerformanceAsync(CoreWebView2 core, CoreWebView2Environment environment, IntPtr hwnd, string origin, TestLog log,
        Func<Func<Task>, AttributeOriginSet?, Task<Capture>> capture, Func<string, Task> navigate)
    {
        const string timing = "(() => { const n = performance.getEntriesByType('navigation')[0]; return String(Math.round((n.domContentLoadedEventEnd - n.responseEnd) * 10) / 10); })()";
        const string writes = "String(Math.round((window.__a4WriteMs || 0) * 10) / 10)";
        // Warm side WebViews: no observer, the exact pre-A4 observer (04c1ba4) and the shipped A4 observer.
        var variants = new (string Name, string? Script)[]
        {
            ("none", null), ("a3-final-04c1ba4", SyntheticTraceServer.LoadA3FinalObserver()), ("a4-current", SyntheticTraceServer.LoadCurrentObserver())
        };
        foreach (var (rows, attributes, count) in new[] { (1000, 10, 0), (10000, 10, 0), (100000, 2, 0), (2000, 60, 0), (10000, 2, 100000) })
        {
            var url = origin + $"/v127-a4/a4-perf.html?n={rows}&a={attributes}&w={count}";
            var line = new System.Text.StringBuilder($"A4_PERF rows={rows} attributesPerRow={attributes} writes={count}");
            foreach (var (name, script) in variants)
            {
                var parse = await TemplateOriginSelfTest.SideAsync(environment, hwnd, url, script, timing);
                var written = count > 0 ? (await TemplateOriginSelfTest.SideAsync(environment, hwnd, url, script, writes)).Value : "-";
                line.Append($" {name}:parseToDomContentLoadedMs={parse.Value ?? "-"},writeLoopMs={written},heapBytes={parse.Heap}");
            }
            await navigate(url);
            var result = await capture(() => TemplateOriginSelfTest.TrustedClickAsync(core, "document.getElementById('perfTarget')"), null);
            line.Append($" clickToOutcomeMs={result.ClickToOutcomeMs.ToString("F1", CultureInfo.InvariantCulture)}");
            log.Write(line.ToString());
            log.Check(result.Attributes is { State: DynamicAttributeEvidence.Evaluated }, $"A4 evaluated on a {rows}x{attributes} parser page with {count} writes");
            // perfTarget has no source candidate in the fixture set: never confirmed.
            log.Check(result.Attributes?.ConfirmedCount == 0, "synthetic perf page confirms nothing");
        }
    }

    // Independent oracle: the exact definition span of `attribute` in the start tag
    // whose unique needle is `Tag`, read from the fixture source text.
    private static ((int Line, int Column) Start, (int Line, int Column) End, (int Line, int Column)? ValueStart, (int Line, int Column)? ValueEnd, bool Member) Span(Truth truth)
    {
        var lines = SyntheticTraceServer.A4Source(truth.File).Split('\n');
        var matches = lines.Select((text, index) => (text, index)).Where(item => item.text.Contains(truth.Tag, StringComparison.Ordinal)).ToArray();
        if (matches.Length != 1) throw new InvalidOperationException("ground truth needle is not unique: " + truth.File + " " + truth.Tag);
        var text = matches[0].text;
        var line = matches[0].index + 1;
        var tagStart = text.IndexOf(truth.Tag, StringComparison.Ordinal);
        var cursor = text.IndexOf('>', tagStart) is var close && close < 0 ? text.Length : close;
        for (var at = text.IndexOf(' ' + truth.Attribute, tagStart, StringComparison.Ordinal); at >= 0 && at < cursor; at = text.IndexOf(' ' + truth.Attribute, at + 1, StringComparison.Ordinal))
        {
            var start = at + 1;
            var after = start + truth.Attribute.Length;
            if (after < text.Length && text[after] == '=')
            {
                var quote = text[after + 1];
                if (quote is not ('"' or '\'')) throw new InvalidOperationException("oracle supports quoted values only");
                var end = text.IndexOf(quote, after + 2);
                var value = text[(after + 2)..end];
                var member = System.Text.RegularExpressions.Regex.IsMatch(value, "^@[A-Za-z_][A-Za-z0-9_]*(?:\\.[A-Za-z_][A-Za-z0-9_]*)*$");
                return ((line, start), (line, end + 1), (line, after + 2), (line, end), member);
            }
            if (after < text.Length && text[after] is ' ' or '>' or '/') return ((line, start), (line, after), null, null, false);
        }
        throw new InvalidOperationException("ground truth attribute not found: " + truth.Tag + " " + truth.Attribute);
    }
}
