extern alias G8Host;
using System.Text.Json;
using System.IO;
using System.Windows;
using Microsoft.Web.WebView2.Wpf;
using Trace.Browser;
using Trace.Browser.Trace;

// Real local Razor response and real product A3/GV/G8/card path. No authority
// provider double, caller-issued receipt, source class rewrite or enable switch.
internal static class Program
{
    static string stage = "START";
    [STAThread] static int Main(string[] args)
    {
        if (args is ["--parser-target"]) {
            var parser = G8Host::Trace.ReceivingRequestSpike.NativeParserAuthority.Parser;
            Console.WriteLine(parser.Module.ModuleVersionId.ToString("D") + ":" + parser.MetadataToken.ToString("x8")); return 0;
        }
        bool mvc = args.Length == 4 && args[0] == "--mvc-owned";
        bool owned = args.Length == 4 && (args[0] == "--owned" || mvc);
        if (owned) args = new[] { "http://127.0.0.1/owned", args[1], args[3], args[2] };
        if (args.Length is < 2 or > 4 || !Uri.TryCreate(args[0], UriKind.Absolute, out var uri) ||
            uri.Host != "127.0.0.1" || uri.Scheme != "http") return 1;
        string expected = args.Length >= 3 ? args[2] : "G8";
        if (expected is not ("G8" or "G3_AMBIGUOUS" or "PASS" or "LATER_INSERTION" or "NO_DOCUMENT_TYPE" or "MISSING" or "REVOKED" or "MUTATED" or "EARLY_MUTATED" or "REPLACED" or "MISMATCH" or "SCRIPT" or "CHARSET" or "FOREIGN_CORRELATION" or "OTHER_TICKET" or "OTHER_TARGET" or "OLD_LOADER")) return 1;
        using var input = JsonDocument.Parse(File.ReadAllText(args[1]));
        var snapshot = input.RootElement.GetProperty("set").GetProperty("snapshotSha256").GetString();
        var set = TemplateOriginSet.Parse(input.RootElement, snapshot);
        if (!set.IsReady) return 1;
        int exit = 1;
        var app = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
        var view = new WebView2();
        var window = new Window { Content = view, Width = 600, Height = 400, ShowInTaskbar = false,
            WindowStyle = WindowStyle.None, Left = -32000, Top = -32000 };
        window.Loaded += async (_, _) => {
            OwnedFixture? fixture = null;
            MvcFixture? mvcFixture = null;
            try {
                if (mvc) mvcFixture = await MvcFixture.OpenAsync(Path.GetDirectoryName(Path.GetFullPath(args[1]))!, args[3]);
                else if (owned) fixture = await OwnedFixture.OpenAsync(Path.GetDirectoryName(Path.GetFullPath(args[1]))!, args[3]);
                exit = await Run(view, mvcFixture?.Address ?? fixture?.Address ?? uri, set, snapshot!, expected, fixture, mvcFixture);
            }
            catch (Exception error) { Console.WriteLine(JsonSerializer.Serialize(new { state = "FAILED",
                code = "G8_PRODUCT_FIXTURE_FAILED", stage, failureType = error.GetType().Name })); }
            finally { view.Dispose(); if (fixture != null) await fixture.DisposeAsync(); if (mvcFixture != null) await mvcFixture.DisposeAsync(); window.Close(); app.Shutdown(); }
        };
        app.Run(window); return exit;
    }
    static async Task<int> Run(WebView2 view, Uri uri, TemplateOriginSet set, string snapshot, string expected, OwnedFixture? fixture, MvcFixture? mvcFixture)
    {
        stage = "OWNED_TARGET";
        using var profile = SessionProfile.CreateEphemeral();
        using var target = await RuntimeWitnessOwnedBrowserTarget.CreateAsync(profile);
        await view.EnsureCoreWebView2Async(target.EnvironmentInstance);
        var core = view.CoreWebView2;
        stage = "DOCUMENT_OBSERVER";
        if (expected == "NO_DOCUMENT_TYPE")
            await core.AddScriptToExecuteOnDocumentCreatedAsync("delete window.DocumentType;");
        if (!await target.BindAsync(core) || !await EventRegistrationController.InstallAsync(core)) return 1;
        var live = new LiveSourceVerifier();
        if (!await live.AttachAsync(core)) return 1;
        var provider = mvcFixture != null && expected != "MISSING" ? new UiSourceRazorAuthority(mvcFixture.Source, target, uri,
            Environment.GetEnvironmentVariable("TRACE_G8_MVC_NODE")!, Path.GetFullPath("pilot/runtime-witness/BrowserParserSpike/MvcOpeningInput.mjs")) :
            fixture != null && expected != "MISSING" ? new UiSourceRazorAuthority(fixture.Source, target, uri) : new UiSourceRazorAuthority();
        await provider.AttachAsync(core);
        if (expected == "FOREIGN_CORRELATION") core.WebResourceRequested += (_, args) => {
            if (args.Request.Uri == uri.AbsoluteUri)
                args.Request.Headers.SetHeader("traceparent", "00-" + new string('1', 32) + "-" + new string('2', 16) + "-01");
        };
        await core.AddScriptToExecuteOnDocumentCreatedAsync(
            "window.__g8TrustedClicks=0;window.__g8EarlyMutation=0;addEventListener('click',e=>{if(e.isTrusted)window.__g8TrustedClicks++;},true);" +
            (expected == "EARLY_MUTATED" ? "document.addEventListener('readystatechange',()=>{if(document.readyState==='interactive'){const e=document.getElementById('target');e.setAttribute('data-temporary','changed');e.removeAttribute('data-temporary');window.__g8EarlyMutation++;}},true);" : ""));
        using var controller = new NextInteractionController(core) { LiveSource = live,
            UiSourceAuthority = provider, UiSourceTemplates = () => Task.FromResult(set) };
        var loaded = new TaskCompletionSource();
        core.NavigationCompleted += (_, e) => { if (e.IsSuccess) loaded.TrySetResult(); else loaded.TrySetException(new InvalidOperationException()); };
        core.Navigate(uri.AbsoluteUri); await loaded.Task.WaitAsync(TimeSpan.FromSeconds(15));
        await provider.SynchronizeAsync();
        if (mvcFixture != null && expected == "REVOKED") mvcFixture.Source.Dispose();
        if (mvcFixture != null && expected == "OTHER_TICKET") {
            using var client = new System.Net.Http.HttpClient(); using var duplicate = await client.GetAsync(uri);
            var bytes = await duplicate.Content.ReadAsByteArrayAsync(); Array.Clear(bytes);
        }
        if (mvcFixture != null && expected == "OTHER_TARGET") await core.ExecuteScriptAsync("document.getElementById('target').id='old';document.getElementById('sibling').id='target'");
        if (mvcFixture != null && expected == "OLD_LOADER") {
            var reloaded = new TaskCompletionSource(); core.NavigationCompleted += (_,_) => reloaded.TrySetResult();
            core.Reload(); await reloaded.Task.WaitAsync(TimeSpan.FromSeconds(15)); await provider.SynchronizeAsync();
        }
        if (expected == "REVOKED" && fixture != null) fixture.Source.Dispose();
        if (expected == "MUTATED") await core.ExecuteScriptAsync("(()=>{const e=document.getElementById('target');e.setAttribute('data-temporary','changed');e.removeAttribute('data-temporary');})()");
        if (expected == "LATER_INSERTION") await core.ExecuteScriptAsync("(()=>{const e=document.createElement('i');document.body.append(e);e.remove();})()");
        if (expected == "REPLACED") await core.ExecuteScriptAsync("(()=>{const e=document.getElementById('target');e.replaceWith(e.cloneNode(true));})()");
        int requests = 0; bool networkValid = true;
        core.GetDevToolsProtocolEventReceiver("Network.requestWillBeSent").DevToolsProtocolEventReceived += (_, e) => {
            try { using var row = JsonDocument.Parse(e.ParameterObjectAsJson);
                if (row.RootElement.TryGetProperty("type", out var type) && type.GetString() is "Document" or "XHR" or "Fetch") requests++;
            } catch { networkValid = false; }
        };
        stage = "ARM";
        var done = new TaskCompletionSource<InteractionOutcome>(); controller.Completed += value => done.TrySetResult(value);
        if (await controller.ArmAsync(UiBindingSet.Empty with { SnapshotSha256 = snapshot }, true, set) != ArmState.Armed) return 1;
        stage = "TRUSTED_INPUT";
        using var bounds = JsonDocument.Parse(await core.ExecuteScriptAsync("JSON.stringify((()=>{const r=document.getElementById('target').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2};})())"));
        using var point = JsonDocument.Parse(bounds.RootElement.GetString()!);
        var x = point.RootElement.GetProperty("x").GetDouble(); var y = point.RootElement.GetProperty("y").GetDouble();
        foreach (var type in new[] { "mousePressed", "mouseReleased" })
            await core.CallDevToolsProtocolMethodAsync("Input.dispatchMouseEvent", JsonSerializer.Serialize(new { type, x, y, button = "left", clickCount = 1 }));
        stage = "SOURCE_PUBLICATION";
        var outcome = await done.Task.WaitAsync(TimeSpan.FromSeconds(20));
        stage = "CLICK_ORACLE";
        using var clickOracle = JsonDocument.Parse(await core.ExecuteScriptAsync("window.__g8TrustedClicks"));
        int clicks = clickOracle.RootElement.GetInt32();
        using var earlyOracle = JsonDocument.Parse(await core.ExecuteScriptAsync("window.__g8EarlyMutation"));
        int earlyMutationCount = earlyOracle.RootElement.GetInt32();
        using var documentTypeOracle = JsonDocument.Parse(await core.ExecuteScriptAsync("typeof window.DocumentType === 'function'"));
        bool documentTypeAvailable = documentTypeOracle.RootElement.GetBoolean();
        using var doctypeOracle = JsonDocument.Parse(await core.ExecuteScriptAsync("document.doctype !== null"));
        bool hasDoctype = doctypeOracle.RootElement.GetBoolean();
        stage = "PRODUCT_CARDS";
        // Use exactly the live local-UI product composition, then the real card
        // renderer. A static index or a telemetry flag cannot become a card.
        var result = PilotTraceResultBuilder.BuildCurrent(null, outcome, null, false);
        var cards = EvidenceView.Build(result, outcome.Tag, outcome.TraceId).Cards;
        bool root = outcome.Execution?.RootTrusted == true && outcome.Execution.IsSealed;
        int sourceCards = cards.Count(c => c.Type == "UI_SOURCE" && c.State == "CONFIRMED");
        bool literal = outcome.TemplateOrigin?.Primary?.TemplateKind == "RAZOR" &&
            outcome.TemplateOrigin.TemplateBinding == "CONFIRMED";
        bool typedMvc = mvcFixture != null && outcome.TemplateOrigin?.Primary?.Status == TemplateOriginStatus.Transform &&
            outcome.UiSource?.Confirmed == true && outcome.UiSource.Occurrence > 0 && !string.IsNullOrWhiteSpace(outcome.UiSource.TargetSelector);
        bool expectedGate = mvcFixture != null ? expected is "PASS" or "LATER_INSERTION" ? typedMvc : outcome.UiSource?.Confirmed != true :
            expected is "G8" or "MISSING" or "REVOKED" or "MUTATED" or "MISMATCH" or "FOREIGN_CORRELATION" ? literal && outcome.UiSource?.Gate == "G8" : expected is "SCRIPT" or "REPLACED" or "EARLY_MUTATED" or "CHARSET" ? outcome.UiSource?.Confirmed != true : expected == "PASS" ? literal && outcome.UiSource?.Confirmed == true :
            outcome.UiSource?.Gate == "G3" && outcome.UiSource.Reason == TemplateOriginStatus.Ambiguous;
        bool boundary = root && clicks == 1 && earlyMutationCount == (expected == "EARLY_MUTATED" ? 1 : 0) && sourceCards == (expected is "PASS" or "LATER_INSERTION" ? 1 : 0) && requests == 0 && networkValid && expectedGate &&
            (expected != "NO_DOCUMENT_TYPE" || !documentTypeAvailable && hasDoctype);
        Console.WriteLine(JsonSerializer.Serialize(new { state = boundary ? (expected is "PASS" or "LATER_INSERTION" ? "UI_SOURCE_CONFIRMED" : "BOUNDARY_REJECTED") : "FAILED",
            documentTypeAvailable, hasDoctype,
            diagnostic = provider.Diagnostic,
            mvcBrowserState = provider.MvcBrowserState,
            completionDiagnostic = fixture?.CompletionDiagnostic,
            lifecycle = provider.DiagnosticLifecycle,
            rootTrusted = root, gate = outcome.UiSource?.Gate, code = outcome.UiSource?.Reason,
            templateKind = outcome.TemplateOrigin?.Primary?.TemplateKind,
            literalCandidates = outcome.TemplateOrigin?.Primary?.LiteralCandidates,
            transformCandidates = outcome.TemplateOrigin?.Primary?.TransformCandidates,
            templateBinding = outcome.TemplateOrigin?.TemplateBinding, sourceCards,
            occurrence = outcome.UiSource?.Occurrence, targetSelector = outcome.UiSource?.TargetSelector,
            observedTrustedClicks = clicks, clickObservationValid = true,
            observedParseEndMutationCount = earlyMutationCount,
            observedRequestCount = requests, networkObservationValid = networkValid,
            confirmedClaims = sourceCards, wrongConfirmed = boundary ? 0 : (int?)null,
            trace = new { observed = true, panelLiveInteraction = root ? "CONFIRMED" : "UNVERIFIED",
                expectedInteractionId = outcome.UiSource?.Receipt?.InteractionId,
                uiSource = new { confirmed = outcome.UiSource?.Confirmed, gate = outcome.UiSource?.Gate, reason = outcome.UiSource?.Reason,
                    receipt = outcome.UiSource?.Receipt is { } receipt ? new { subject = receipt.Subject, interactionId = receipt.InteractionId,
                        document = receipt.Document, snapshot = receipt.Snapshot, repositoryId = receipt.RepositoryId, sourcePath = receipt.SourcePath,
                        sourceHash = receipt.SourceHash } : null },
                cards = cards.Select(c => { var row = new Dictionary<string, object?> { ["type"] = c.Type, ["state"] = c.State };
                    if (c.Source is { } anchor) foreach (var property in anchor.EnumerateObject()) row[property.Name] = property.Value;
                    return row; }),
                templateOrigin = new { templateBinding = InteractionReport.Evaluate(outcome).TemplateBinding },
                execution = new { runtimeHandlerExecution = outcome.Execution?.RuntimeHandlerExecution },
                status = outcome.Status, reason = outcome.Reason, panelStopCodes = new[] { outcome.UiSource?.Reason } } }));
        return boundary ? 0 : 1;
    }
}
