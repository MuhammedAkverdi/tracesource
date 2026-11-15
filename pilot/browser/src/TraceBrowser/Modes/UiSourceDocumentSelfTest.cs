using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Web.WebView2.Core;
using Trace.Browser.Testing;
using Trace.Browser.Trace;

namespace Trace.Browser.Modes;

/// <summary>Actual host response bytes + loader + authenticated native raw-target composition. Loopback only.</summary>
internal static class UiSourceDocumentSelfTest
{
    internal const string Html = "<!DOCTYPE html><html><head></head><body><button id=\"target\"></button></body></html>";
    public static async Task RunAsync(CoreWebView2 core, TestLog log)
    {
        var path = Environment.GetEnvironmentVariable("TRACE_UI_SOURCE_NATIVE_SET_PATH");
        if (path is null) { log.Check(false, "native source set required"); return; }
        using var json = JsonDocument.Parse(File.ReadAllText(path));
        var snapshot = json.RootElement.GetProperty("set").GetProperty("snapshotSha256").GetString();
        var set = TemplateOriginSet.Parse(json.RootElement, snapshot);
        log.Check(set.IsReady && set.Files.Count == 1, "native source set is ready");
        if (!set.IsReady) return;
        var bytesHash = Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(Html)));
        log.Check(set.Files[0].Path == "Web/wwwroot/qualified.html" && set.Files[0].SourceSha256 == bytesHash,
            "native oracle comes from independent exact fixture bytes");
        log.Check(await EventRegistrationController.InstallAsync(core), "native source observer installed before navigation");
        var live = new LiveSourceVerifier();
        log.Check(await live.AttachAsync(core), "native source document lifetime observer attached");
        var provider = new UiSourceDocumentAuthority();
        await provider.AttachAsync(core);
        using var controller = new NextInteractionController(core) { LiveSource = live, UiSourceAuthority = provider, UiSourceTemplates = () => Task.FromResult(set) };
        var bindings = UiBindingSet.Empty with { SnapshotSha256 = snapshot };
        var served = Html;
        var contentType = "text/html; charset=utf-8";
        using var server = new LoopbackHttpServer(request => request.Target.Split('?')[0] == "/qualified.html"
            ? new LoopbackResponse(200, served, contentType) : LoopbackResponse.NotFound());
        async Task<InteractionOutcome?> Capture(string label, bool positive, bool ambiguous = false)
        {
            await SelfTestMode.NavigateAsync(core, server.Origin + "/qualified.html");
            if (ambiguous) await core.ExecuteScriptAsync("fetch(location.href).then(r => r.text())");
            var done = new TaskCompletionSource<InteractionOutcome>(TaskCreationOptions.RunContinuationsAsynchronously);
            void Completed(InteractionOutcome value) => done.TrySetResult(value);
            controller.Completed += Completed;
            try
            {
                var armed = await controller.ArmAsync(bindings, true, set);
                log.Check(armed == ArmState.Armed, label + " arm");
                if (armed != ArmState.Armed) return null;
                await TemplateOriginSelfTest.TrustedClickAsync(core, "document.getElementById('target')");
                InteractionOutcome value;
                try { value = await done.Task.WaitAsync(TimeSpan.FromSeconds(20)); }
                catch (TimeoutException) { log.Check(false, label + " completion"); return null; }
                var view = EvidenceView.Build(PilotTraceResultBuilder.BuildCurrent(null, value, null, false), value.Tag, value.TraceId);
                var cards = view.Cards.Where(c => c.Type == "UI_SOURCE" && c.State == "CONFIRMED").ToArray();
                log.Check(value.Execution?.RootTrusted == true && value.Execution.IsSealed, label + " authenticated sealed root");
                log.Check((cards.Length == 1) == positive, label + " source verdict", value.UiSource?.Reason);
                if (positive)
                {
                    var anchor = cards.Single().Source!.Value;
                    log.Check(anchor.GetProperty("file").GetString() == "Web/wwwroot/qualified.html" &&
                        anchor.GetProperty("line").GetInt32() == 1 && anchor.GetProperty("column").GetInt32() == Html.IndexOf("<button", StringComparison.Ordinal) &&
                        anchor.GetProperty("sourceSha256").GetString() == bytesHash && anchor.GetProperty("scope").GetString() == "TEMPLATE_SPAN_ONLY",
                        label + " exact independent source oracle");
                    log.Check(value.Execution?.RuntimeHandlerExecution == "UNVERIFIED", label + " no handler claim invented");
                }
                else log.Check(value.UiSource?.Gate == "G8", label + " fail-closed at source authority");
                return value;
            }
            finally { controller.Completed -= Completed; controller.Disarm(); }
        }
        var first = await Capture("direct uncompressed UTF8 HTML", true);
        served = Html.Replace("</body>", "<span></span></body>", StringComparison.Ordinal);
        await Capture("different deployed bytes with same button", false);
        if (first is not null)
            log.Check(!first.UiSource!.Confirmed && EvidenceView.Build(PilotTraceResultBuilder.BuildCurrent(null, first, null, false), first.Tag, first.TraceId)
                .Cards.All(c => c.Type != "UI_SOURCE" || c.State != "CONFIRMED"), "superseded loader cannot render an old source card");
        served = Html;
        contentType = "text/html; charset=windows-1252";
        await Capture("unproven encoding", false);
        contentType = "text/html; charset=utf-8";
        await Capture("same URI has another request", false, true);
        await Capture("new document restores narrow source authority", true);
    }
}
